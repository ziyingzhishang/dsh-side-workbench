#!/usr/bin/env node
// M6h 宿主融合 UI 与锚点栈隔离真机验收：宿主统一顶栏（版本/成果/浏览批注/更多）、浏览空态入口联动、
// 栏头单汇总与卡片 ⋯ 菜单、四条以内锚点落位/避让/重渲染滚动与焦点保持，以及超过四条的
// 完全展开/只看当前（索引仅聚焦显示、点击索引切换当前卡片并定位正文）。
// 基座复用 M6d verify-live.mjs：隔离 DSH_HOME（mkdtempSync）+ 独立临时 DSH + headless Chrome/CDP，
// 加载本仓 packages/dsh-workbench 与 packages/dsh-review-workbench 链接。不触碰真实 ~/.dsh。
import { spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const PLUGIN = join(REPO, 'packages/dsh-review-workbench');
const DSH_APP = process.env.DSH_APP_BIN || '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness';
const DSH_BIN = process.env.DSH_BIN || '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js';
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUT = process.env.M6H_OUT || join(HERE, 'out');
const KEEP = process.argv.includes('--keep');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const checks = [];
const evidence = { startedAt: new Date().toISOString(), suite: 'dsh-workbench M6h 隔离真机验收（内联批注 composer + 元素编号旗标）', ok: false };

const TAB_HOST = `document.querySelector('[data-m5d-workbench="tab"]')`;
const redact = (s) => String(s).replace(/(token=)[A-Za-z0-9_-]+/g, '$1[REDACTED]');
function log(s) { console.log(s); }
function check(id, label, ok, detail = '') {
  const d = typeof detail === 'string' ? detail : JSON.stringify(detail);
  checks.push({ id, label, pass: Boolean(ok), detail: d });
  log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${label}${d ? ' — ' + d : ''}`);
  return Boolean(ok);
}
async function waitFor(fn, timeoutMs = 15000, intervalMs = 150, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try { const value = await fn(); if (value) return value; } catch (error) { lastError = error; }
    await sleep(intervalMs);
  }
  throw new Error(`timeout: ${label}${lastError ? ' — ' + lastError.message : ''}`);
}
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}
async function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  try { child.kill('SIGTERM'); } catch { /* ignore */ }
  const exited = new Promise((resolve) => child.once('exit', resolve));
  await Promise.race([exited, sleep(5000)]);
  if (child.exitCode === null) { try { child.kill('SIGKILL'); } catch { /* ignore */ } await Promise.race([exited, sleep(1500)]); }
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map(); this.contexts = new Map(); this.console = []; this.exceptions = [];
    ws.addEventListener('message', (event) => this.onMessage(event));
  }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('CDP connect failed')), { once: true });
    });
    return new CDP(ws);
  }
  onMessage(event) {
    const message = JSON.parse(String(event.data));
    if (message.id) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result);
      return;
    }
    if (message.method === 'Runtime.executionContextCreated') {
      const context = message.params.context;
      if (context.auxData && context.auxData.isDefault === false) return;
      this.contexts.set(context.id, { id: context.id, origin: context.origin, name: context.name });
    } else if (message.method === 'Runtime.executionContextDestroyed') {
      this.contexts.delete(message.params.executionContextId);
    } else if (message.method === 'Runtime.executionContextsCleared') {
      this.contexts.clear();
    } else if (message.method === 'Runtime.consoleAPICalled') {
      this.console.push(message.params.args.map((a) => a.value || a.description || '').join(' '));
    } else if (message.method === 'Runtime.exceptionThrown') {
      const d = message.params.exceptionDetails;
      this.exceptions.push(d.text || (d.exception && d.exception.description) || 'exception');
    }
  }
  send(method, params = {}, timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => { if (this.pending.delete(id)) reject(new Error('CDP timeout: ' + method)); }, timeoutMs);
      this.pending.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value); }, reject: (error) => { clearTimeout(timer); reject(error); } });
      try { this.ws.send(JSON.stringify({ id, method, params })); } catch (error) { this.pending.delete(id); clearTimeout(timer); reject(error); }
    });
  }
  async evalContext(contextId, expression) {
    const result = await this.send('Runtime.evaluate', { contextId, expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) {
      const ex = result.exceptionDetails.exception;
      throw new Error('page eval failed: ' + (ex && (ex.description || ex.value) || result.exceptionDetails.text));
    }
    return result.result.value;
  }
  async findContext(prefix) {
    for (const context of [...this.contexts.values()]) {
      try {
        if (context.origin && !context.origin.startsWith(prefix)) continue;
        const href = await this.evalContext(context.id, 'location.href');
        if (typeof href === 'string' && href.startsWith(prefix)) return context.id;
      } catch { /* ignore */ }
    }
    return null;
  }
  async roomEval(expression, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs; let last;
    while (Date.now() < deadline) {
      const contextId = await this.findContext(env.origin);
      if (contextId) {
        try { return await this.evalContext(contextId, expression); } catch (error) { last = error; }
      }
      await sleep(100);
    }
    throw new Error('room eval failed: ' + (last && last.message || last));
  }
  async navigate(url) {
    await this.send('Page.navigate', { url });
    await waitFor(async () => { try { return await this.roomEval(`document.readyState === 'complete' && !!document.body`); } catch { return false; } }, 30000, 200, 'DSH page load');
  }
  close() { for (const pending of this.pending.values()) pending.reject(new Error('CDP connection closed')); this.pending.clear(); try { this.ws.close(); } catch { /* ignore */ } }
}

const env = { runRoot: '', repo: '', workspace: '', home: '', url: '', origin: '', dshPort: 0, debugPort: 0, wbPort: 0, dshLog: '', chromeLog: '', sessionId: '', artifactId: '', shellOrigin: '', shellCdp: null, reviewCdp: null };

function makeProfile(home) {
  const web = join(home, 'profiles', 'web');
  mkdirSync(join(web, 'node_modules', '@local'), { recursive: true });
  const wb = join(env.repo, 'packages/dsh-workbench');
  const rw = join(env.repo, 'packages/dsh-review-workbench');
  symlinkSync(wb, join(web, 'node_modules', '@local', 'dsh-workbench'), 'dir');
  symlinkSync(rw, join(web, 'node_modules', '@local', 'dsh-review-workbench'), 'dir');
  writeFileSync(join(web, 'package.json'), JSON.stringify({
    name: 'dsh-profile-web', private: true,
    dependencies: { '@local/dsh-workbench': 'link:' + wb, '@local/dsh-review-workbench': 'link:' + rw },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@local/dsh-workbench', '@local/dsh-review-workbench'] } },
  }, null, 2) + '\n');
}
function seedWorkspace(home, workspace) {
  mkdirSync(join(home, 'storages'), { recursive: true });
  const wid = '6a000000-0000-4000-8000-000000000001';
  const eid = '6a000000-0000-4000-8000-000000000002';
  const now = new Date().toISOString();
  writeFileSync(join(home, 'storages', 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 3 },
    global: { initialized: true, defaultWorkspaceId: wid, workspaceIds: [wid], archivedSessionIds: [], pinnedSessionIds: [] },
    tables: {
      workspaces: { [wid]: { title: 'm6a-isolated', defaultEnvironmentId: eid, sessionIds: [], createdAt: now, updatedAt: now } },
      environments: { [eid]: { resources: [{ kind: 'dir', path: workspace }], createdAt: now, updatedAt: now } },
    },
  }, null, 2) + '\n');
}
function readWorkspace(home) {
  try {
    const data = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8'));
    const id = data.global.defaultWorkspaceId; const ws = data.tables.workspaces[id];
    const envRow = ws.defaultEnvironmentId ? data.tables.environments?.[ws.defaultEnvironmentId] : null;
    const dir = envRow?.resources?.find((r) => r.kind === 'dir');
    return { id, path: ws.path || dir?.path, sessions: ws.sessionIds };
  } catch { return null; }
}
function startDsh(home) {
  return new Promise((resolve, reject) => {
    const child = spawn(DSH_APP, ['--expose-internals', DSH_BIN, '--profile', 'web', '--host', '127.0.0.1', '--port', String(env.dshPort), '--no-open'], {
      cwd: env.workspace, env: { ...process.env, DSH_HOME: home, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let buffer = ''; let settled = false;
    const onData = (chunk) => {
      buffer += String(chunk); env.dshLog += String(chunk);
      const match = buffer.match(new RegExp('http://127\\.0\\.0\\.1:' + env.dshPort + '/\\?token=[A-Za-z0-9_-]+'));
      if (match && !settled) { settled = true; resolve({ child, url: match[0] }); }
    };
    child.stdout.on('data', onData); child.stderr.on('data', onData);
    child.once('error', (error) => { if (!settled) { settled = true; reject(error); } });
    child.once('exit', (code, signal) => { if (!settled) { settled = true; reject(new Error(`DSH exited on startup code=${code} signal=${signal}\n${buffer.slice(-2000)}`)); } });
    setTimeout(() => { if (!settled) { settled = true; try { child.kill('SIGKILL'); } catch { /* ignore */ } reject(new Error('DSH URL timeout\n' + buffer.slice(-2000))); } }, 30000);
  });
}
async function startChrome(profileDir, width, height) {
  const child = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu-sandbox', `--remote-debugging-port=${env.debugPort}`, `--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-background-networking', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.on('data', (chunk) => { env.chromeLog += String(chunk); });
  await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${env.debugPort}/json/version`)).ok; } catch { return false; } }, 15000, 200, 'Chrome DevTools port');
  const list = await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json();
  const page = list.find((target) => target.type === 'page');
  if (!page) throw new Error('Chrome has no page target');
  const cdp = await CDP.open(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
  await setViewport(cdp, width, height);
  return { child, cdp };
}
async function setViewport(cdp, width, height) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(350);
}
async function screenshot(cdp, name, clip) {
  const params = { format: 'png', fromSurface: true };
  if (clip) params.clip = { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: clip.scale || 1 };
  const result = await cdp.send('Page.captureScreenshot', params);
  writeFileSync(join(OUT, name), Buffer.from(result.data, 'base64'));
  return name;
}

async function bootSession(cdp, home) {
  await cdp.navigate(env.url);
  await sleep(1500);
  log('  waiting for main UI...');
  await waitFor(async () => {
    const action = await cdp.roomEval(`(() => {
      const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim() === '继续');
      if (b) { b.click(); return 'clicked'; }
      const n = [...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === '新建会话' || x.innerText.trim().startsWith('新会话'));
      return n ? 'ready' : '';
    })()`);
    if (action === 'clicked') { await sleep(900); return false; }
    return action === 'ready';
  }, 30000, 300, 'onboarding/first prompt');
  log('  main UI ready, creating session...');
  if (!readWorkspace(home)?.sessions?.length) {
    await cdp.roomEval(`(() => {
      const b = [...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === '新建会话' || x.innerText.trim().startsWith('新会话'));
      if (b) b.click(); return Boolean(b);
    })()`);
    log('  clicked new-session button');
  }
  const info = await waitFor(() => { const i = readWorkspace(home); return i && i.sessions.length ? i : null; }, 20000, 200, 'session created on disk');
  log('  workspace=' + info.path + ' sessions=' + info.sessions.length);
  await sleep(700);
  const dialog = JSON.parse(await cdp.roomEval(`(() => {
    const d = document.querySelector('[role=dialog]');
    if (!d) return JSON.stringify({ state: 'none' });
    const b = [...d.querySelectorAll('button')].find((x) => /关闭|close/i.test((x.getAttribute('aria-label') || '') + ' ' + (x.getAttribute('title') || '') + ' ' + x.innerText));
    if (!b) return JSON.stringify({ state: 'no-button', text: d.innerText.slice(0, 160) });
    b.click(); return JSON.stringify({ state: 'closed' });
  })()`));
  log('  dialog: ' + JSON.stringify(dialog));
  await sleep(500);
  return info.sessions.at(-1);
}

async function clickSelector(cdp, selector, label) {
  const info = JSON.parse(await cdp.roomEval(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return JSON.stringify({ ok: false });
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return JSON.stringify({ ok: true, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, disabled: !!el.disabled });
  })()`));
  if (!info.ok) throw new Error('click target missing: ' + label);
  if (info.disabled) throw new Error('click target disabled: ' + label);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: info.x, y: info.y, button: 'none' });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: info.x, y: info.y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: info.x, y: info.y, button: 'left', clickCount: 1 });
  await sleep(120);
  return info;
}

async function keyShortcut(cdp, { key, code, windowsVirtualKeyCode, modifiers = 0, text }) {
  const base = { key, code, windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode, modifiers };
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, ...(text ? { text } : {}) });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  await sleep(120);
}
async function pressSubmitShortcut(cdp) { await keyShortcut(cdp, { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 }); }
async function insertText(cdp, text) { await cdp.send('Input.insertText', { text }); await sleep(160); }

async function getState(cdp) {
  return JSON.parse(await cdp.roomEval(`JSON.stringify(window.__dshReviewWorkbench && window.__dshReviewWorkbench.getCache(${JSON.stringify(env.sessionId)}, ${JSON.stringify(env.artifactId)}))`));
}

// M6a 夹具：入口 HTML 引用 style.css / app.js，用于断言“只写入口、引用资源不变”。
const ARTIFACT_NAME = 'review-fixture.html';
const STYLE_NAME = 'm6a-style.css';
const SCRIPT_NAME = 'm6a-app.js';
const FIXTURE_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>M6a 真实成果夹具</title><link rel="stylesheet" href="./m6a-style.css"></head><body><main>
<span class="kicker">QUARTERLY REVIEW</span>
<h1 id="headline">季度增长复盘：把有效的方法留下来</h1>
<p id="lede">这不是一份只汇报数字的材料，而是一份决定下一季度如何投入的行动底稿。</p>
<button id="cta" type="button">查看下季度行动</button>
<section id="metric"><strong id="metric-number">+37%</strong><p id="metric-note">来自现有客户的复购增长，交付周期缩短是主要驱动力。</p></section>
</main><script src="./m6a-app.js"></script></body></html>`;
const STYLE_CSS = `body{margin:0;background:#f7f3ec;color:#18222d;font:16px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}
main{max-width:760px;margin:0 auto;padding:38px 32px 80px}
.kicker{font:600 11px/1 sans-serif;letter-spacing:.14em;color:#9a5c2b}
h1{font-size:38px;line-height:1.18;margin:18px 0 12px;letter-spacing:-.02em}
#lede{font-size:17px;color:#4d5a66;margin:0 0 26px}
#cta{display:inline-block;border:0;border-radius:999px;background:#1c5d4c;color:#fff;font:600 15px/1 sans-serif;padding:14px 22px}
#metric{margin-top:34px;border:1px solid #d9cfc0;border-radius:18px;padding:22px 24px;background:#fffdf8}
#metric strong{font:700 30px/1.1 sans-serif;color:#1c5d4c}
`;
const APP_JS = `// M6a fixture script: entry-only writeback must not touch this file.\nconsole.log('m6a fixture app script loaded');\n`;

// 两条改稿建议（oldText 在入口 HTML 中唯一出现）。
const EDIT1 = { oldText: '季度增长复盘：把有效的方法留下来', newText: '季度增长复盘：锁定有效打法' };
const EDIT2 = { oldText: '查看下季度行动', newText: '查看下季度行动计划' };
function applyEdits(base, edits) {
  let text = String(base);
  for (const e of edits) {
    const idx = text.indexOf(e.oldText);
    if (idx === -1) throw new Error('oldText not found: ' + e.oldText);
    text = text.slice(0, idx) + e.newText + text.slice(idx + e.oldText.length);
  }
  return text;
}

async function evalIn(cdp, originPrefix, pathPart, expression) {
  const connection = env.shellCdp || cdp;
  const id = await waitCtx(connection, originPrefix, pathPart);
  return connection.evalContext(id, expression);
}
async function openShellTarget(expectSrc) {
  const list = await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json();
  const candidates = list.filter((item) => item.type === 'iframe' && item.url.includes('/__wb_shell__/review.html'));
  if (!candidates.length) return null;
  // 自动重载后旧 target 可能仍短暂停留在 /json/list，优先按父页当前 iframe src 精确匹配新 target；
  // 未提供 src 时退回列表末尾（新 target 通常追加在后）。
  let target = candidates[candidates.length - 1];
  if (typeof expectSrc === 'string' && expectSrc.length) {
    const match = candidates.find((item) => item.url === expectSrc);
    if (match) target = match;
  }
  const client = await CDP.open(target.webSocketDebuggerUrl);
  await client.send('Runtime.enable');
  await client.send('Page.enable');
  return client;
}
async function findCtx(cdp, originPrefix, pathPart) {
  for (const context of [...cdp.contexts.values()]) {
    try {
      if (!context.origin || !context.origin.startsWith(originPrefix)) continue;
      const href = await cdp.evalContext(context.id, 'location.href');
      if (typeof href === 'string' && href.includes(pathPart)) return context.id;
    } catch { /* 上下文切换中 */ }
  }
  return null;
}
async function waitCtx(cdp, originPrefix, pathPart, timeoutMs = 30000) {
  let found = null;
  await waitFor(async () => { found = await findCtx(cdp, originPrefix, pathPart); return found; }, timeoutMs, 150, 'frame context ' + pathPart);
  return found;
}
async function topFrameRect(cdp) {
  return JSON.parse(await cdp.roomEval(`(() => { const f = document.querySelector('[data-dsh-review-frame="true"]'); if (!f) return JSON.stringify({ ok: false }); const r = f.getBoundingClientRect(); return JSON.stringify({ ok: true, x: r.left, y: r.top, w: r.width, h: r.height, src: f.src, right: r.right, bottom: r.bottom, vw: innerWidth, vh: innerHeight }); })()`));
}
async function shellPoint(cdp, selector) {
  const r = JSON.parse(await evalIn(cdp, env.shellOrigin, '/__wb_shell__/review.html', `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return JSON.stringify({ ok: false }); el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect(); return JSON.stringify({ ok: r.width > 0 && r.height > 0 && !el.disabled, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }); })()`));
  if (!r.ok) throw new Error('shell target not clickable: ' + selector + ' ' + JSON.stringify(r));
  const frame = await topFrameRect(cdp);
  if (!frame.ok) throw new Error('review iframe missing');
  return { x: frame.x + r.x, y: frame.y + r.y, rect: r, frame };
}
async function clickAt(cdp, x, y) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  await sleep(150);
}
async function clickShell(cdp, selector) {
  const p = await shellPoint(cdp, selector);
  await clickAt(env.shellCdp, p.rect.x, p.rect.y);
  return p;
}
async function artifactPoint(cdp, selector) {
  const r = JSON.parse(await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return JSON.stringify({ ok: false }); el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect(); return JSON.stringify({ ok: r.width > 0 && r.height > 0, x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height }); })()`));
  if (!r.ok) throw new Error('artifact target not clickable: ' + selector);
  const inner = JSON.parse(await evalIn(cdp, env.shellOrigin, '/__wb_shell__/review.html', `(() => { const f = document.getElementById('artifactFrame'); const r = f.getBoundingClientRect(); return JSON.stringify({ x: r.left, y: r.top }); })()`));
  const frame = await topFrameRect(cdp);
  return { x: frame.x + inner.x + r.x, y: frame.y + inner.y + r.y, rect: r, frame, inner };
}
async function clickArtifact(cdp, selector) { const p = await artifactPoint(cdp, selector); await clickAt(cdp, p.x, p.y); return p; }
async function legacyReviewShellEval(cdp, expression) { return evalIn(cdp, env.shellOrigin, '/__wb_shell__/review.html', expression); }
async function parentState(cdp) {
  return JSON.parse(await cdp.roomEval(`JSON.stringify(window.__dshReviewWorkbench.getCache(${JSON.stringify(env.sessionId)}, ${JSON.stringify(env.artifactId)}))`));
}
async function legacyShellUi(cdp) {
  return JSON.parse(await shellEval(cdp, `(() => {
    const s = window.__dshReviewShell && window.__dshReviewShell.getState();
    if (!s) return JSON.stringify({ ready: false });
    const q = (sel) => document.querySelector(sel);
    const notes = [...document.querySelectorAll('.note-card')].map((card) => ({
      id: card.getAttribute('data-note-id'), status: card.getAttribute('data-status'), number: card.getAttribute('data-number'),
      comment: (card.querySelector('.note-card__comment') || {}).innerText || '', reply: (card.querySelector('.reply-text') || {}).innerText || '',
      actions: [...card.querySelectorAll('[data-action]')].map((x) => x.getAttribute('data-action')),
    }));
    const stateNotes = (s.notes || []).map((n) => ({
      id: n.id, status: n.status, changeStatus: n.changeStatus, hasChange: !!n.change,
      baseRevision: n.change && n.change.baseRevision, appliedRevision: n.appliedRevision, changeMessage: n.changeMessage,
    }));
    const undoBtn = q('#undoWritebackBtn');
    return JSON.stringify({
      ready: true, state: s, notes, stateNotes,
      writeback: s.writeback,
      undoBtn: undoBtn ? { hidden: undoBtn.hidden, disabled: undoBtn.disabled } : null,
      versionPill: (q('#versionPill') || {}).innerText || '',
      applyButtons: [...document.querySelectorAll('[data-action="apply-change"]')].map((b) => b.getAttribute('data-note-id')),
      changeCards: [...document.querySelectorAll('.change-card')].map((c) => ({ noteId: (c.closest('.note-card') || {}).getAttribute('data-note-id'), status: c.getAttribute('data-status') })),
      batchBar: q('#batchBar') ? { hidden: q('#batchBar').hidden, state: q('#batchBar').getAttribute('data-state'), text: q('#batchBar').innerText } : null,
      title: (q('#docTitle') || {}).innerText || '',
    });
  })()`));
}
async function waitShell(cdp, label, predicate, timeoutMs = 12000) {
  let last;
  try { await waitFor(async () => { last = await shellUi(cdp); return last.ready && predicate(last); }, timeoutMs, 160, label); }
  catch (error) {
    const snapshot = last ? { stateNotes: last.stateNotes, writeback: last.writeback, applyButtons: last.applyButtons, batchBar: last.batchBar } : null;
    throw new Error(error.message + ' last=' + JSON.stringify(snapshot).slice(0, 1600));
  }
  return last;
}

// revision 变化（apply / 外部写 / 撤销 / 重应用）会触发 iframe 自动重载，旧 shell OOPIF target 失效。
// 先等待 iframe src 变化（用父页 roomEval，不依赖 shell target），再重新连接新 target 并等上下文就绪。
async function reacquireShell(cdp, oldFrameSrc) {
  // 等待父页 iframe src 变化（React 用新 key 重挂 iframe），拿到新 src 以便精确定位新 target
  let newSrc = null;
  if (oldFrameSrc) {
    newSrc = await waitFor(async () => {
      const f = await topFrameRect(cdp);
      return f.ok && typeof f.src === 'string' && f.src !== oldFrameSrc ? f.src : null;
    }, 15000, 250, 'review iframe auto-reload (src changed)').catch(() => null);
    if (!newSrc) log('  (warn) iframe src did not change; continuing');
    await sleep(400);
  }
  try { env.shellCdp?.close(); } catch { /* ignore */ }
  env.shellCdp = await waitFor(async () => {
    const client = await openShellTarget(newSrc);
    if (!client) return null;
    try {
      const ctxId = await waitCtx(client, env.shellOrigin, '/__wb_shell__/review.html', 4000);
      const href = await client.evalContext(ctxId, 'location.href');
      if (typeof href === 'string' && href.includes('/__wb_shell__/review.html') && (!newSrc || href === newSrc)) return client;
    } catch { /* target not ready yet */ }
    try { client.close(); } catch { /* ignore */ }
    return null;
  }, 40000, 300, 'review shell target after reload');
  await waitCtx(env.shellCdp, env.shellOrigin, '/__wb_shell__/review.html', 30000);
  return env.shellCdp;
}
// M6b：从「批注」切到「阅看」会卸载评审 iframe，切回会挂载一个新 target。旧连接不能复用。
async function reclaimReviewShellAfterModeSwitch(cdp) {
  try { env.shellCdp?.close(); } catch { /* ignore */ }
  env.shellCdp = null;
  env.shellCdp = await waitFor(async () => {
    const client = await openShellTarget();
    if (!client) return null;
    await sleep(250);
    const ctx = await findCtx(client, env.shellOrigin, '/__wb_shell__/review.html');
    if (!ctx) { try { client.close(); } catch { /* ignore */ } return null; }
    return client;
  }, 30000, 300, 'review shell target after mode roundtrip');
  await waitCtx(env.shellCdp, env.shellOrigin, '/__wb_shell__/review.html', 30000);
  return env.shellCdp;
}
async function workbenchModeInfo(cdp) {
  return JSON.parse(await cdp.roomEval(`(() => {
    const root = document.querySelector('[data-side-workbench-m2="true"]');
    const tabs = [...document.querySelectorAll('[role="tab"]')].map((el) => ({
      text: (el.innerText || '').trim().replace(/\\s+/g, ' '), title: el.getAttribute('title') || '', selected: el.getAttribute('aria-selected') === 'true',
    }));
    const labels = tabs.map((t) => t.text).filter((text) => /共享案台|评审工作台/.test(text));
    return JSON.stringify({
      mode: root ? root.getAttribute('data-m2-mode') : null,
      revision: root ? root.getAttribute('data-m2-revision') : null,
      phase: root ? root.getAttribute('data-m2-phase') : null,
      readFrame: !!document.querySelector('[data-m2-frame="true"]'),
      reviewFrame: !!document.querySelector('[data-dsh-review-frame="true"]'),
      reviewDockCount: document.querySelectorAll('[data-dsh-review-dock="true"]').length,
      workbenchRootCount: document.querySelectorAll('[data-side-workbench-m2="true"]').length,
      tabLabels: labels,
      reviewTabCount: tabs.filter((t) => /评审工作台/.test(t.text + ' ' + t.title)).length,
      modeTabs: tabs.filter((t) => /^(阅看|批注)$/.test(t.text)).map((t) => ({ text: t.text, selected: t.selected })),
    });
  })()`));
}
async function fileApi(cdp, method, path, body) {
  const init = { method }; if (body !== undefined) { init.headers = { 'content-type': 'application/json' }; init.body = JSON.stringify(body); }
  return JSON.parse(await cdp.roomEval(`(async () => { const r = await fetch(${JSON.stringify(path)}, ${JSON.stringify(init)}); return JSON.stringify({ status: r.status, body: await r.json().catch(() => null) }); })()`));
}
async function m2State(cdp) {
  const r = await fileApi(cdp, 'GET', '/api/dsh-workbench/m2/state?session=' + encodeURIComponent(env.sessionId));
  return (r.body && r.body.ok) ? r.body.state : null;
}

function readEntryBytes() { return readFileSync(join(env.workspace, ARTIFACT_NAME)); }
function readStyleBytes() { return readFileSync(join(env.workspace, STYLE_NAME)); }
function readScriptBytes() { return readFileSync(join(env.workspace, SCRIPT_NAME)); }
function entryMode() { return statSync(join(env.workspace, ARTIFACT_NAME)).mode & 0o7777; }


// ── M6h helpers ───────────────────────────────────────────────────────────────
const NOTE1 = '标题开头的结论应该再明确一些，让读者一眼就知道这一季度真正要强调的增长判断，而不是读完标题后才慢慢理解。';
const NOTE2 = '这半句建议压缩为具体动作，避免抽象表述占用标题最醒目的位置。';
const PHRASE1 = '季度增长';
const PHRASE2 = '增长复盘：把有效';
const SENTINEL = '【M6h 隔离真机：用户已有草稿】';
const compactText = (s) => String(s || '').replace(/\s+/g, '');
const REPLY1 = '已收到第一条：标题结论会更明确。';
const REPLY2 = '已收到第二条：标题后半句会改成具体动作。';

async function frameRect(cdp, selector) {
  return JSON.parse(await cdp.roomEval(`(() => { const f = document.querySelector(${JSON.stringify(selector)}); if (!f) return JSON.stringify({ ok: false }); const r = f.getBoundingClientRect(); return JSON.stringify({ ok: true, x: r.left, y: r.top, w: r.width, h: r.height, src: f.src, hidden: f.hidden, display: getComputedStyle(f).display }); })()`));
}
async function openFrameTarget(pathPart) {
  const list = await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json();
  const target = list.filter((item) => item.type === 'iframe' && item.url.includes(pathPart)).at(-1);
  if (!target) return null;
  const client = await CDP.open(target.webSocketDebuggerUrl);
  await client.send('Runtime.enable'); await client.send('Page.enable');
  return client;
}
async function m3Eval(cdp, expression) {
  return evalIn(cdp, env.shellOrigin, '/__wb_shell__/shell.html', expression);
}
async function reviewEval(cdp, expression) {
  const id = await waitCtx(env.reviewCdp, env.shellOrigin, '/__wb_shell__/review.html');
  return env.reviewCdp.evalContext(id, expression);
}
async function shellEval(cdp, expression) {
  return m3Eval(cdp, expression);
}
async function m3Ui(cdp) {
  return JSON.parse(await m3Eval(cdp, `(() => {
    const sb = document.getElementById('selectionBar');
    const ac = document.getElementById('annotationComposer');
    const btn = document.getElementById('selectionAnnotate');
    return JSON.stringify({
      selection: sb ? { hidden: sb.hidden, status: sb.dataset.status || '', stale: sb.dataset.stale || '', text: (sb.innerText || '').replace(/\\s+/g, ' ').slice(0, 220) } : null,
      annotate: btn ? { hidden: btn.hidden, disabled: btn.disabled } : null,
      composer: ac ? {
        hidden: ac.hidden, text: (document.getElementById('annotationComposerText') || {}).value || '',
        placement: ac.dataset.placement || '',
        label: (document.getElementById('annotationComposerLabel') || {}).innerText || '',
        excerpt: (document.getElementById('annotationComposerExcerpt') || {}).innerText || '',
        rect: (() => { const r = ac.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; })(),
        artifactRect: (() => { const f = document.getElementById('artifact'); const r = f.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; })(),
      } : null,
    });
  })()`));
}
async function waitM3(cdp, label, predicate, timeoutMs = 12000) {
  let last;
  try { await waitFor(async () => { last = await m3Ui(cdp); return predicate(last); }, timeoutMs, 160, label); }
  catch (error) { throw new Error(error.message + ' last=' + String(JSON.stringify(last)).slice(0, 1600)); }
  return last;
}
async function inlineUi(cdp) {
  const ui = await m3Ui(cdp);
  const extra = JSON.parse(await m3Eval(cdp, `(() => {
    const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
    const composer = document.getElementById('annotationComposer');
    const composerLabel = document.getElementById('annotationComposerLabel');
    const composerExcerpt = document.getElementById('annotationComposerExcerpt');
    const composerHead = composer ? composer.querySelector('.annotation-composer__head') : null;
    const composerEyebrow = composer ? composer.querySelector('.annotation-composer__eyebrow') : null;
    const composerTail = composer ? getComputedStyle(composer, '::before') : null;
    const px = (value) => { const n = parseFloat(value); return Number.isFinite(n) ? n : null; };
    const dbgState = window.__dshM3 ? window.__dshM3.getState() : null;
    const dbgLocal = window.__dshM3 ? window.__dshM3.getLocal() : null;
    return JSON.stringify({
      composerHidden: document.getElementById('annotationComposer').hidden,
      composerText: document.getElementById('annotationComposerText').value,
      composerPlacement: document.getElementById('annotationComposer').dataset.placement || '',
      composerChrome: composer ? {
        width: rect(composer).w,
        labelText: composerLabel ? (composerLabel.innerText || '') : '',
        labelTitle: composerLabel ? (composerLabel.getAttribute('title') || '') : '',
        labelRect: rect(composerLabel),
        labelScrollWidth: composerLabel ? composerLabel.scrollWidth : 0,
        labelClientWidth: composerLabel ? composerLabel.clientWidth : 0,
        labelWhiteSpace: composerLabel ? getComputedStyle(composerLabel).whiteSpace : '',
        headHeight: composerHead ? composerHead.getBoundingClientRect().height : 0,
        eyebrowHeight: composerEyebrow ? composerEyebrow.getBoundingClientRect().height : 0,
        eyebrowText: composerEyebrow ? (composerEyebrow.innerText || '') : '',
        eyebrowWhiteSpace: composerEyebrow ? getComputedStyle(composerEyebrow).whiteSpace : '',
        excerptHidden: composerExcerpt ? composerExcerpt.hidden : true,
        excerptText: composerExcerpt ? (composerExcerpt.textContent || '') : '',
        innerText: composer.innerText || '',
        tailX: composer.style.getPropertyValue('--composer-tail-x'),
        tail: composerTail ? {
          content: composerTail.content,
          width: px(composerTail.width),
          height: px(composerTail.height),
          left: px(composerTail.left),
          top: px(composerTail.top),
          bottom: px(composerTail.bottom),
          transform: composerTail.transform,
          backgroundColor: composerTail.backgroundColor,
          borderTopWidth: px(composerTail.borderTopWidth),
          borderBottomWidth: px(composerTail.borderBottomWidth),
          borderLeftWidth: px(composerTail.borderLeftWidth),
          borderRightWidth: px(composerTail.borderRightWidth),
          borderTopColor: composerTail.borderTopColor,
          borderBottomColor: composerTail.borderBottomColor,
        } : null,
      } : null,
      selBoxes: [...document.querySelectorAll('.sel-box')].map((el) => ({ kind: el.dataset.kind || '', rect: rect(el) })),
      flags: [...document.querySelectorAll('#annotationFlags .annotation-flag')].map((el) => ({ noteId: el.dataset.noteId || '', number: el.dataset.number || '', text: (el.innerText || '').trim(), status: el.dataset.status || '', selected: el.classList.contains('is-selected'), rect: rect(el), background: getComputedStyle(el).backgroundColor })),
      ranges: [...document.querySelectorAll('#annotationRanges .annotation-range')].map((el) => ({ noteId: el.dataset.noteId || '', kind: el.dataset.kind || '', rect: rect(el) })),
      viewport: { w: innerWidth, h: innerHeight },
      debug: dbgState && dbgLocal ? {
        busy: dbgState.busy || null,
        connection: dbgState.connection ? (dbgState.connection.title || 'connected-warning') : null,
        selectedReceipt: dbgState.selected && dbgState.selected.receipt || null,
        selectedOrigin: dbgState.selected && dbgState.selected.origin || null,
        stale: Boolean(dbgState.stale),
        composerReceipt: dbgLocal.composer && dbgLocal.composer.receipt || null,
        handledReceipt: dbgLocal.composerHandledReceipt || null,
        selectionReceipt: dbgLocal.selectionReceipt || null,
        selectionPending: Boolean(dbgLocal.selectionPending),
        localSelection: Boolean(dbgLocal.selection),
      } : null,
    });
  })()`));
  return { ...ui, ...extra };
}
async function waitInline(cdp, label, predicate, timeoutMs = 12000) {
  let last;
  try { await waitFor(async () => { last = await inlineUi(cdp); return predicate(last); }, timeoutMs, 160, label); }
  catch (error) { throw new Error(error.message + ' last=' + String(JSON.stringify(last)).slice(0, 2000)); }
  return last;
}
async function waitShellIdle(cdp, label, timeoutMs = 10000) {
  return waitInline(cdp, label, (u) => Boolean(u.debug) && !u.debug.busy && !u.debug.connection && u.debug.selectedReceipt === null && u.debug.stale === false, timeoutMs);
}
const nearPx = (actual, expected, tolerance = 4) => Math.abs(Number(actual) - Number(expected)) <= tolerance;
function composerAttached(ui, anchor) {
  const comp = ui.composer && ui.composer.rect;
  const frame = ui.composer && ui.composer.artifactRect;
  if (!comp || !frame || ui.composer.hidden) return false;
  const expectedLeft = Math.max(10, Math.min(anchor.x, frame.w - comp.w - 10));
  if (!nearPx(comp.x, expectedLeft, 2)) return false;
  if (ui.composerPlacement === 'below') return nearPx(comp.y, anchor.bottom + 10, 2);
  if (ui.composerPlacement === 'above') return nearPx(comp.bottom, anchor.y - 10, 2);
  return ui.composerPlacement === 'overlay'
    && comp.y >= 9 && comp.bottom <= frame.h - 9;
}
function tailPointsToAnchor(ui, anchor) {
  const comp = ui.composer && ui.composer.rect;
  const tail = ui.composerChrome && ui.composerChrome.tail;
  if (!comp || !tail || tail.content === 'none' || !tail.width || !tail.height) return false;
  if (ui.composerPlacement !== 'below' && ui.composerPlacement !== 'above') return false;
  const inset = 28;
  const target = Math.max(comp.x + inset, Math.min(anchor.x + anchor.w / 2, comp.x + comp.w - inset));
  const tailCenter = comp.x + tail.left + tail.width / 2;
  const vertical = ui.composerPlacement === 'below'
    ? tail.top !== null && tail.top < 0 && tail.borderTopWidth > 0 && tail.borderBottomWidth === 0
    : tail.bottom !== null && tail.bottom < 0 && tail.borderBottomWidth > 0 && tail.borderTopWidth === 0;
  return nearPx(tailCenter, target, 2) && vertical && tail.backgroundColor !== 'rgba(0, 0, 0, 0)';
}
function flagAttached(flag, range) {
  if (!flag || !range || !flag.rect || !range.rect) return false;
  const cx = flag.rect.x + flag.rect.w / 2;
  const cy = flag.rect.y + flag.rect.h / 2;
  return flag.rect.w > 0 && flag.rect.h > 0
    && nearPx(cx, range.rect.right - 2, 4)
    && nearPx(cy, range.rect.y + Math.min(12, range.rect.h / 2), 4);
}
async function m3Point(cdp, selector) {
  const r = JSON.parse(await m3Eval(cdp, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return JSON.stringify({ ok: false }); el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect(); return JSON.stringify({ ok: r.width > 0 && r.height > 0, x: r.left + r.width / 2, y: r.top + r.height / 2 }); })()`));
  if (!r.ok) throw new Error('M3 target not clickable: ' + selector + ' ' + JSON.stringify(r));
  return r;
}
async function clickM3(cdp, selector) { const p = await m3Point(cdp, selector); await clickAt(env.shellCdp, p.x, p.y); return p; }
async function typeComposer(cdp, text) {
  await m3Eval(cdp, `(() => { const ta = document.getElementById('annotationComposerText'); ta.value = ${JSON.stringify(text)}; ta.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
}

function briefState(st) {
  if (!st) return null;
  return {
    notes: (st.notes || []).map((n) => ({ id: n.id, number: n.number, status: n.status, include: n.include, comment: n.comment, reply: n.reply, anchor: n.anchor, selected: n.selected })),
    batches: (st.batches || []).map((b) => ({ id: b.id, number: b.number, status: b.status, noteIds: b.noteIds, messageLength: (b.message || '').length, message: b.message, error: b.error })),
    selectedId: st.selectedId || null,
    annotationDrawerOpen: st.annotationDrawerOpen,
    writeback: st.writeback || null,
  };
}

async function waitParent(cdp, label, predicate, timeoutMs = 12000) {
  let last;
  try { await waitFor(async () => { last = await parentState(cdp); return Boolean(last && predicate(last)); }, timeoutMs, 160, label); }
  catch (error) { throw new Error(error.message + ' last=' + JSON.stringify(briefState(last)).slice(0, 1800)); }
  return last;
}

async function shellUi(cdp) {
  return JSON.parse(await shellEval(cdp, `(() => {
    const q = (selector) => document.querySelector(selector);
    const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
    const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const trigger = q('#annotationTrigger');
    const cluster = q('#controlCluster');
    const composer = q('#annotationComposer');
    const selectionBar = q('#selectionBar');
    const artifact = q('#artifact');
    return JSON.stringify({
      viewport: { w: innerWidth, h: innerHeight },
      workbenchMode: q('#workbench') ? q('#workbench').getAttribute('data-mode') : null,
      workbenchSelection: q('#workbench') ? q('#workbench').getAttribute('data-selection') : null,
      artifactRect: rect(artifact),
      clusterRect: rect(cluster),
      clusterHidden: cluster ? cluster.hidden : null,
      trigger: trigger ? {
        hidden: trigger.hidden, expanded: trigger.getAttribute('aria-expanded'), text: norm(trigger.innerText),
        countText: norm((q('#annotationTriggerCount') || {}).textContent), inCluster: cluster ? cluster.contains(trigger) : false,
        rect: rect(trigger), display: getComputedStyle(trigger).display, visibility: getComputedStyle(trigger).visibility,
      } : null,
      triggerSepHidden: q('#annotationTriggerSep') ? q('#annotationTriggerSep').hidden : null,
      legacyEntryCount: document.querySelectorAll('[data-m2-annotation-entry]').length,
      legacyPinCount: document.querySelectorAll('.annotation-pin').length,
      selectionBar: selectionBar ? { hidden: selectionBar.hidden, text: norm(selectionBar.innerText).slice(0, 200) } : null,
      selectionAnnotate: q('#selectionAnnotate') ? { hidden: q('#selectionAnnotate').hidden, text: norm(q('#selectionAnnotate').innerText) } : null,
      composer: composer ? { hidden: composer.hidden, placement: composer.dataset.placement || '', label: norm((q('#annotationComposerLabel') || {}).innerText), excerpt: norm((q('#annotationComposerExcerpt') || {}).innerText), rect: rect(composer) } : null,
      composerText: (q('#annotationComposerText') || {}).value || '',
      ranges: [...document.querySelectorAll('#annotationRanges .annotation-range')].map((el) => { const cs = getComputedStyle(el); return { status: el.dataset.status || '', kind: el.dataset.kind || '', selected: el.classList.contains('is-selected'), rect: rect(el), background: cs.backgroundColor, borderBottomColor: cs.borderBottomColor, boxShadow: cs.boxShadow }; }),
      callouts: [...document.querySelectorAll('.annotation-callout')].map((el) => ({ noteId: el.dataset.noteId || '', status: el.dataset.status || '', placement: el.dataset.placement || '', number: norm((el.querySelector('.annotation-callout__num') || {}).textContent), summary: (el.querySelector('.annotation-callout__copy') || {}).textContent || '', title: el.title || '', ariaLabel: el.getAttribute('aria-label') || '', selected: el.classList.contains('is-selected'), rect: rect(el) })),
      dockOpen: q('#dock') ? !q('#dock').hidden : null,
      modeButtons: [...document.querySelectorAll('.mode-btn')].map((b) => ({ mode: b.dataset.mode || '', pressed: b.getAttribute('aria-pressed') })),
      visibleButtons: [...document.querySelectorAll('button')].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(b).visibility !== 'hidden'; }).map((b) => norm(b.innerText)).filter(Boolean).slice(0, 40),
    });
  })()`));
}

async function layerInfo(cdp) {
  return JSON.parse(await cdp.roomEval(`(() => {
    const q = (selector) => document.querySelector(selector);
    const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
    const layer = q('[data-m2-annotation-layer]');
    const f = q('[data-dsh-review-frame="true"]');
    const cs = layer ? getComputedStyle(layer) : null;
    return JSON.stringify({
      state: layer ? layer.getAttribute('data-m2-annotation-layer') : null,
      measured: layer ? layer.getAttribute('data-m2-annotation-measured') : null,
      ariaHidden: layer ? layer.getAttribute('aria-hidden') : null,
      role: layer ? layer.getAttribute('role') : null,
      ariaModal: layer ? layer.getAttribute('aria-modal') : null,
      display: cs ? cs.display : null, visibility: cs ? cs.visibility : null, overflowY: cs ? cs.overflowY : null,
      rect: rect(layer), viewport: { w: innerWidth, h: innerHeight },
      reviewFrameRect: rect(f), reviewSrc: f ? f.src : null,
      rootCount: document.querySelectorAll('[data-side-workbench-m2="true"]').length,
      stageRect: rect(q('[data-m2-canvas-stage]')),
      bodyScrollHeight: document.body.scrollHeight, docClientHeight: document.documentElement.clientHeight,
    });
  })()`));
}

async function waitDrawer(cdp, open, timeoutMs = 12000) {
  return waitFor(async () => {
    const i = await layerInfo(cdp);
    const ok = open
      ? i.state === 'open' && i.ariaHidden === 'false' && i.display !== 'none' && i.rect && i.rect.w > 0 && i.rect.h > 0 && i.measured === 'true'
      : i.state === 'closed' && i.ariaHidden === 'true' && i.display === 'none' && (!i.rect || i.rect.w === 0 || i.rect.h === 0);
    return ok ? i : null;
  }, timeoutMs, 160, open ? 'annotation drawer opens and measures' : 'annotation drawer closes');
}

async function reviewUiE(cdp) {
  return JSON.parse(await reviewEval(cdp, `(() => {
    const q = (selector) => document.querySelector(selector);
    const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
    const s = window.__dshReviewShell && window.__dshReviewShell.getState();
    if (!s) return JSON.stringify({ ready: false });
    const add = q('[data-action="add-batch"]');
    const bar = q('#batchBar');
    const norm = (v) => String(v || '').replace(/\\s+/g, ' ').trim();
    return JSON.stringify({
      ready: true, selectedId: s.selectedId || null,
      notes: (s.notes || []).map((n) => ({ id: n.id, number: n.number, status: n.status, include: n.include, comment: n.comment, reply: n.reply, anchor: n.anchor })),
      batches: (s.batches || []).map((b) => ({ id: b.id, number: b.number, status: b.status, noteIds: b.noteIds, error: b.error, message: b.message })),
      cards: [...document.querySelectorAll('.note-card')].map((card) => ({ id: card.dataset.noteId, number: card.dataset.number, status: card.dataset.status, selected: card.classList.contains('is-selected'), comment: ((card.querySelector('.note-card__comment') || {}).innerText || '').trim(), reply: ((card.querySelector('.reply-text') || {}).innerText || '').trim(), includeChecked: card.querySelector('[data-action="toggle-include"]') ? card.querySelector('[data-action="toggle-include"]').checked : null })),
      addButton: add ? { text: norm(add.innerText), disabled: add.disabled, rect: rect(add) } : null,
      addButtonCount: document.querySelectorAll('button').length ? [...document.querySelectorAll('button')].filter((b) => norm(b.innerText).includes('添加到对话')).length : 0,
      batchBar: bar ? { hidden: bar.hidden, state: bar.dataset.state || '', text: norm(bar.innerText), rect: rect(bar) } : null,
    });
  })()`));
}

async function waitReviewE(cdp, label, predicate, timeoutMs = 12000) {
  let last;
  try { await waitFor(async () => { last = await m6hReviewUi(cdp); return last.ready && predicate(last); }, timeoutMs, 160, label); }
  catch (error) { throw new Error(error.message + ' last=' + String(JSON.stringify(last)).slice(0, 1600)); }
  return last;
}

async function phraseGeometry(cdp, phrase, selector = '#headline') {
  const artifact = JSON.parse(await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return JSON.stringify({ ok: false, reason: 'phrase target missing' });
    el.scrollIntoView({ block: 'center' });
    const text = el.textContent || '';
    const start = text.indexOf(${JSON.stringify(phrase)});
    if (start < 0) return JSON.stringify({ ok: false, reason: 'phrase not in target' });
    const node = el.firstChild;
    if (!node || node.nodeType !== 3) return JSON.stringify({ ok: false, reason: 'target text node missing' });
    const range = document.createRange();
    range.setStart(node, start); range.setEnd(node, start + ${JSON.stringify(phrase)}.length);
    const r = range.getBoundingClientRect();
    return JSON.stringify({ ok: true, start, end: start + ${JSON.stringify(phrase)}.length, actual: range.toString(), rects: [...range.getClientRects()].map((q) => ({ x: q.left, y: q.top, w: q.width, h: q.height })), rect: { x: r.left, y: r.top, w: r.width, h: r.height } });
  })()`));
  if (!artifact.ok) throw new Error('phrase geometry failed: ' + JSON.stringify(artifact));
  const frame = JSON.parse(await m3Eval(cdp, `(() => { const f = document.getElementById('artifact'); const r = f.getBoundingClientRect(); return JSON.stringify({ x: r.left, y: r.top, w: r.width, h: r.height }); })()`));
  return { ...artifact, frame };
}

function rectsIntersect(a, b) {
  return !(a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y);
}
function approxRect(a, b, tol = 1.5) {
  return Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol && Math.abs(a.w - b.w) <= tol && Math.abs(a.h - b.h) <= tol;
}
function expectedSummary(comment) {
  const text = String(comment).replace(/\s+/g, ' ').trim();
  return text.length > 26 ? text.slice(0, 25) + '…' : text;
}

async function dragPhrase(cdp, phrase, selector = '#headline') {
  const g = await phraseGeometry(cdp, phrase, selector);
  if (g.rects.length !== 1) throw new Error('fixture phrase must fit one line: ' + JSON.stringify(g.rects));
  if (g.actual !== phrase) throw new Error('range text mismatch ' + g.actual);
  const x1 = g.frame.x + g.rect.x + 1.5;
  const x2 = g.frame.x + g.rect.x + g.rect.w - 1.5;
  const y = g.frame.y + g.rect.y + g.rect.h / 2;
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y, button: 'none' });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y, button: 'left', buttons: 1, clickCount: 1 });
  const steps = 10;
  for (let i = 1; i <= steps; i += 1) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1 + ((x2 - x1) * i) / steps, y, button: 'left', buttons: 1 });
    await sleep(28);
  }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(220);
  return g;
}

async function clearNativeTextByClick(cdp) {
  const x = 8;
  const y = 420;
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(260);
  const selected = String(await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `window.getSelection().toString()`));
  if (selected !== '') throw new Error('click did not clear the previous native text selection: ' + JSON.stringify(selected));
}

async function installComposerTrace(cdp) {
  await shellEval(cdp, `(() => {
    window.__m6hTrace = [];
    const rec = (kind, el) => window.__m6hTrace.push({ t: Date.now(), kind, id: el && el.id || '', cls: el && typeof el.className === 'string' ? el.className : '', hidden: el && el.hidden, placement: el && el.dataset ? el.dataset.placement || '' : '', text: (el && (el.innerText || '').slice(0, 50)) || '' });
    const ac = document.getElementById('annotationComposer');
    const sb = document.getElementById('selectionBar');
    if (ac && !ac.__m6hObs) { ac.__m6hObs = true; new MutationObserver(() => rec('composer-mut', ac)).observe(ac, { attributes: true, attributeFilter: ['hidden', 'data-placement'], childList: true }); }
    if (sb && !sb.__m6hObs) { sb.__m6hObs = true; new MutationObserver(() => rec('selection-mut', sb)).observe(sb, { attributes: true, attributeFilter: ['hidden', 'data-status', 'data-stale', 'data-receipt'], childList: true }); }
    if (!window.__m6hClickTrace) { window.__m6hClickTrace = true; document.addEventListener('click', (e) => { const el = e.target && e.target.closest ? e.target.closest('button') : null; if (el) rec('click:' + (el.id || ''), el); }, true); }
    rec('trace-installed', ac);
    return true;
  })()`);
}

async function clickShellControl(cdp, selector) {
  const r = JSON.parse(await shellEval(cdp, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return JSON.stringify({ ok: false }); el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return JSON.stringify({ ok: r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && !el.disabled, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }); })()`));
  if (!r.ok) throw new Error('shell control not clickable: ' + selector + ' ' + JSON.stringify(r));
  await clickAt(env.shellCdp, r.x, r.y);
  return r;
}

async function shellDebug(cdp) {
  return JSON.parse(await shellEval(cdp, `(() => {
    const m = window.__dshM3 && window.__dshM3.getState && window.__dshM3.getLocal ? { S: window.__dshM3.getState(), L: window.__dshM3.getLocal() } : null;
    if (!m) return JSON.stringify({ ready: false });
    const S = m.S, L = m.L;
    return JSON.stringify({
      S: { selected: S.selected || null, busy: S.busy || null, connection: S.connection || null, stale: S.stale || null, notice: S.notice || '', mode: S.mode, selectedId: S.selectedId || null, annotationDrawerOpen: S.annotationDrawerOpen, noteCount: (S.notes || []).length, batchCount: (S.batches || []).length },
      L: { mode: L.mode, ready: L.ready, composer: L.composer || null, composerHandledReceipt: L.composerHandledReceipt || null, selectionReceipt: L.selectionReceipt || null, selectionPending: L.selectionPending, preSelectionReceipt: L.preSelectionReceipt || null, selection: L.selection ? { kind: L.selection.kind, label: L.selection.label, excerpt: L.selection.excerpt, textStart: L.selection.textStart, textEnd: L.selection.textEnd, rects: (L.selection.range ? Array.from(L.selection.range.getClientRects()).map(r => [r.x, r.y, r.width, r.height]) : []) } : null },
    });
  })()`));
}

async function clickCallout(cdp, noteId) {
  const ui = await shellUi(cdp);
  const c = ui.callouts.find((item) => item.noteId === noteId);
  if (!c || !c.rect || c.rect.w <= 0 || c.rect.h <= 0) throw new Error('callout not clickable: ' + noteId);
  await clickAt(env.shellCdp, c.rect.x + c.rect.w / 2, c.rect.y + c.rect.h / 2);
  return c;
}

async function clickReviewControl(cdp, selector) {
  const r = JSON.parse(await reviewEval(cdp, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return JSON.stringify({ ok: false }); el.scrollIntoView({ block: 'center', inline: 'nearest' }); const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return JSON.stringify({ ok: r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && !el.disabled, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }); })()`));
  if (!r.ok) throw new Error('review control not clickable: ' + selector + ' ' + JSON.stringify(r));
  await clickAt(env.reviewCdp, r.x, r.y);
  return r;
}
async function openNoteMenu(cdp, noteId) {
  await clickReviewControl(cdp, `[data-action="toggle-note-menu"][data-note-id="${noteId}"]`);
  await waitFor(async () => JSON.parse(await reviewEval(cdp, `(() => { const el = document.querySelector('[data-action="delete-note"][data-note-id="${noteId}"]'); if (!el) return JSON.stringify({ ok: false }); const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return JSON.stringify({ ok: r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' }); })()`)).ok, 4000, 120, 'note menu opens for ' + noteId);
}

async function mainInputInfo(cdp) {
  return JSON.parse(await cdp.roomEval(`(() => {
    const visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden'; };
    const norm = (v) => String(v || '').replace(/\\s+/g, ' ').trim();
    const els = [...document.querySelectorAll('textarea, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]), [contenteditable="true"]')].filter(visible);
    const active = document.activeElement;
    return JSON.stringify({
      candidates: els.map((el, index) => { const r = el.getBoundingClientRect(); return { index, tag: el.tagName, id: el.id || '', role: el.getAttribute('role') || '', aria: el.getAttribute('aria-label') || '', placeholder: el.getAttribute('placeholder') || '', marked: el.hasAttribute('data-m6h-main-input'), text: ('value' in el ? el.value : el.innerText || el.textContent || ''), rect: { x: r.left, y: r.top, w: r.width, h: r.height, bottom: r.bottom } }; }),
      active: active ? { tag: active.tagName, id: active.id || '', role: active.getAttribute('role') || '', contentEditable: active.getAttribute('contenteditable') || '' } : null,
      flows: [...document.querySelectorAll('[data-chat-flow-kind]')].map((el) => ({ kind: el.getAttribute('data-chat-flow-kind') || '', text: norm(el.innerText).slice(0, 160) })),
    });
  })()`));
}

function pickMainInput(info) {
  const usable = info.candidates.filter((c) => c.rect.w >= 180 && c.rect.h >= 18 && !String(c.text).includes('M6h 隔离助手回执夹具'));
  usable.sort((a, b) => b.rect.bottom - a.rect.bottom || b.rect.h - a.rect.h);
  return usable[0] || null;
}

async function narrowUi(cdp) {
  const host = await hostUi(cdp);
  const input = await mainInputInfo(cdp);
  const inputHit = JSON.parse(await cdp.roomEval(`(() => {
    const el = document.querySelector('[data-m6h-main-input]');
    if (!el) return JSON.stringify({ ok: false });
    const r = el.getBoundingClientRect();
    const x = Math.min(window.innerWidth - 2, Math.max(2, r.left + r.width / 2));
    const y = Math.min(window.innerHeight - 2, Math.max(2, r.top + r.height / 2));
    const hit = document.elementFromPoint(x, y);
    return JSON.stringify({ ok: true, hitInside: Boolean(hit && (hit === el || el.contains(hit) || hit.contains(el))), hit: hit ? hit.tagName + (hit.id ? '#' + hit.id : '') : null, x, y });
  })()`));
  const inViewport = (rect) => {
    if (!rect) return false;
    const right = rect.right === undefined ? rect.x + rect.w : rect.right;
    const bottom = rect.bottom === undefined ? rect.y + rect.h : rect.bottom;
    return rect.x >= -1 && rect.y >= -1 && right <= host.viewport.w + 1 && bottom <= host.viewport.h + 1;
  };
  return {
    host,
    input: input.candidates.find((c) => c.marked) || pickMainInput(input),
    inputHit,
    conversationInputVisible: Boolean(inputHit.ok && inputHit.hitInside && inViewport((input.candidates.find((c) => c.marked) || pickMainInput(input) || {}).rect)),
    footerInViewport: inViewport(host.button && host.button.rect),
    artifactInViewport: inViewport(host.artifact),
    railInViewport: inViewport(host.rail && host.rail.rect),
    noHorizontalOverflow: host.docScrollWidth <= host.docClientWidth + 1 && host.bodyScrollWidth <= host.viewport.w + 1,
  };
}

async function focusMainInput(cdp) {
  return JSON.parse(await cdp.roomEval(`(() => {
    const el = document.querySelector('[data-m6h-main-input]');
    if (!el) return JSON.stringify({ ok: false });
    el.focus({ preventScroll: true });
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') { try { el.setSelectionRange(el.value.length, el.value.length); } catch (e) { /* ignore */ } }
    else { try { const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } catch (e) { /* ignore */ } }
    const active = document.activeElement;
    return JSON.stringify({ ok: active === el, tag: el.tagName, text: ('value' in el ? el.value : el.innerText || el.textContent || '') });
  })()`));
}


async function m6hShellUi(cdp) {
  return JSON.parse(await m3Eval(cdp, `(() => {
    const q = (selector) => document.querySelector(selector);
    const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
    const norm = (v) => String(v || '').replace(/\\s+/g, ' ').trim();
    const workbench = q('#workbench');
    const toolbar = q('#annotationToolbar');
    const add = q('#annotationToolbarAdd');
    const artifact = q('#artifact');
    return JSON.stringify({
      modeButtons: [...document.querySelectorAll('.mode-btn')].map((b) => ({ mode: b.dataset.mode || '', pressed: b.getAttribute('aria-pressed') })),
      workbenchMode: workbench ? workbench.dataset.mode : null,
      theme: workbench ? workbench.dataset.theme : null,
      htmlTheme: document.documentElement.dataset.theme || null,
      hasAnnotations: workbench ? workbench.dataset.hasAnnotations : null,
      oldTriggerCount: document.querySelectorAll('#annotationTrigger').length,
      legacyEntryCount: document.querySelectorAll('[data-m2-annotation-entry]').length,
      toolbar: toolbar ? { hidden: toolbar.hidden, open: toolbar.dataset.open || '', rect: rect(toolbar), count: norm((q('#annotationToolbarCount') || {}).textContent), summary: norm((q('#annotationToolbarSummary') || {}).textContent), addText: norm(add ? add.textContent : ''), addDisabled: add ? add.disabled : null, addTitle: add ? add.title : '', addRect: rect(add), listLabel: q('#annotationToolbarList') ? q('#annotationToolbarList').getAttribute('aria-label') : '' } : null,
      addButtonCount: [...document.querySelectorAll('button')].filter((b) => norm(b.innerText).includes('添加到对话')).length,
      dockOpen: q('#dock') ? !q('#dock').hidden : null,
      controlClusterHidden: q('#controlCluster') ? q('#controlCluster').hidden : null,
      artifactRect: rect(artifact),
      callouts: [...document.querySelectorAll('.annotation-callout')].map((el) => { const copy = el.querySelector('.annotation-callout__copy'); const cs = getComputedStyle(el); const ccs = copy ? getComputedStyle(copy) : null; return { noteId: el.dataset.noteId || '', status: el.dataset.status || '', placement: el.dataset.placement || '', number: norm((el.querySelector('.annotation-callout__num') || {}).textContent), summary: copy ? copy.textContent || '' : '', selected: el.classList.contains('is-selected'), rect: rect(el), title: el.title || '', ariaLabel: el.getAttribute('aria-label') || '', whiteSpace: ccs ? ccs.whiteSpace : '', textOverflow: ccs ? ccs.textOverflow : '', overflow: cs.overflow }; }),
      ranges: [...document.querySelectorAll('#annotationRanges .annotation-range')].map((el) => { const cs = getComputedStyle(el); return { status: el.dataset.status || '', kind: el.dataset.kind || '', selected: el.classList.contains('is-selected'), rect: rect(el), background: cs.backgroundColor, borderBottomColor: cs.borderBottomColor, boxShadow: cs.boxShadow }; }),
      composer: q('#annotationComposer') ? { hidden: q('#annotationComposer').hidden } : null,
    });
  })()`));
}
async function m6hReviewUi(cdp) {
  return JSON.parse(await reviewEval(cdp, `(() => {
    const q = (selector) => document.querySelector(selector);
    const norm = (v) => String(v || '').replace(/\\s+/g, ' ').trim();
    const s = window.__dshReviewShell && window.__dshReviewShell.getState();
    if (!s) return JSON.stringify({ ready: false });
    return JSON.stringify({
      ready: true,
      selectedId: s.selectedId || null,
      notices: s.notice || '',
      editingId: s.editingId || null,
      cards: [...document.querySelectorAll('.note-card')].map((card) => { const cs = getComputedStyle(card); const cr = card.getBoundingClientRect(); return { id: card.dataset.noteId || '', number: card.dataset.number || '', status: card.dataset.status || '', comment: norm((card.querySelector('.note-card__comment') || {}).innerText || ''), selected: card.classList.contains('is-selected'), actions: [...card.querySelectorAll('[data-action]')].map((a) => a.dataset.action || ''), waiting: norm((card.querySelector('.note-card__waiting') || {}).innerText || ''), rect: { x: cr.left, y: cr.top, w: cr.width, h: cr.height, right: cr.right, bottom: cr.bottom }, background: cs.backgroundColor, borderColor: cs.borderTopColor, boxShadow: cs.boxShadow }; }),
      summaryChips: [...document.querySelectorAll('.summary-chip')].map((chip) => { const cs = getComputedStyle(chip); const dot = chip.querySelector('i'); const ds = dot ? getComputedStyle(dot) : null; return { text: norm(chip.textContent), color: cs.color, dot: ds ? ds.backgroundColor : '', dotRadius: ds ? ds.borderRadius : '' }; }),
      cardOverflowRight: Math.max(0, ...[...document.querySelectorAll('.note-card')].map((card) => card.getBoundingClientRect().right - window.innerWidth)),
      scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth,
      editor: q('#noteEditText') ? { value: q('#noteEditText').value } : null,
      batches: (s.batches || []).map((b) => ({ id: b.id, number: b.number, status: b.status, noteIds: b.noteIds, message: b.message, error: b.error || '', pendingMessage: b.pendingMessage || '' })),
      addBatchVisible: [...document.querySelectorAll('[data-action="add-batch"]')].some((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; }),
      addBatchText: norm((q('[data-action="add-batch"]') || {}).innerText || ''),
      controlsHidden: q('#railControls') ? q('#railControls').hidden : null,
      indexHidden: q('#railIndex') ? q('#railIndex').hidden : null,
      indexItems: [...document.querySelectorAll('.rail-index__item')].map((b) => ({ noteId: b.dataset.noteId || '', selected: b.classList.contains('is-selected'), text: norm(b.innerText || '') })),
      modeButtons: [...document.querySelectorAll('.rail-mode__btn')].map((b) => ({ mode: b.dataset.mode || '', pressed: b.getAttribute('aria-pressed') })),
      railList: (() => { const l = q('.rail-list'); return l ? { scrollHeight: l.scrollHeight, clientHeight: l.clientHeight, scrollTop: l.scrollTop } : null; })(),
      documentScroll: { scrollHeight: document.documentElement.scrollHeight, clientHeight: document.documentElement.clientHeight },
      theme: q('.m5d-shell') ? q('.m5d-shell').getAttribute('data-theme') : null,
      htmlTheme: document.documentElement.getAttribute('data-review-theme'),
    });
  })()`));
}
async function waitShellUi(cdp, label, predicate, timeoutMs = 12000) {
  let last;
  try { await waitFor(async () => { last = await m6hShellUi(cdp); return predicate(last); }, timeoutMs, 160, label); }
  catch (error) { throw new Error(error.message + ' last=' + String(JSON.stringify(last)).slice(0, 1800)); }
  return last;
}
async function hostUi(cdp) {
  return JSON.parse(await cdp.roomEval(`(() => {
    const q = (selector) => document.querySelector(selector);
    const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
    const norm = (v) => String(v || '').replace(/\\s+/g, ' ').trim();
    const root = q('[data-side-workbench-m2="true"]');
    const footer = q('[data-m6h-footer="true"]');
    const btn = q('[data-m6h-add-batch="true"]');
    const rail = q('[data-m2-rail-pane="true"]');
    const stage = q('[data-m2-canvas-stage="true"]');
    const artifact = q('[data-m2-frame="true"]');
    const reviewFrame = q('[data-dsh-review-frame="true"]');
    return JSON.stringify({
      rootCount: document.querySelectorAll('[data-side-workbench-m2="true"]').length,
      theme: root ? root.getAttribute('data-m2-theme') : null,
      footerVisible: Boolean(footer && footer.getBoundingClientRect().width > 0 && footer.getBoundingClientRect().height > 0),
      footerHint: norm((q('[data-m6h-footer-hint="true"]') || {}).textContent),
      button: btn ? { text: norm(btn.textContent), label: btn.getAttribute('data-footer-label') || '', disabled: Boolean(btn.disabled), title: btn.title || '', rect: rect(btn), background: getComputedStyle(btn).backgroundColor, color: getComputedStyle(btn).color } : null,
      rail: rail ? { rect: rect(rail), width: Math.round(rail.getBoundingClientRect().width) } : null,
      stage: rect(stage),
      layout: stage ? stage.getAttribute('data-m2-layout') : null,
      artifact: rect(artifact),
      reviewFrame: rect(reviewFrame),
      connectors: [...document.querySelectorAll('[data-m6h-connectors="true"] path[data-connector-id]')].map((p) => ({ id: p.getAttribute('data-connector-id'), selected: p.getAttribute('data-connector-selected'), d: p.getAttribute('d'), stroke: p.getAttribute('stroke'), width: p.getAttribute('stroke-width') })),
      connectorSvg: Boolean(q('[data-m6h-connectors="true"]')),
      layerCount: document.querySelectorAll('[data-m2-annotation-layer]').length,
      oldCalloutCount: document.querySelectorAll('.annotation-callout').length,
      oldToolbarVisible: (() => { const tb = q('#annotationToolbar'); return Boolean(tb && tb.getBoundingClientRect().width > 0 && tb.getBoundingClientRect().height > 0); })(),
      viewport: { w: innerWidth, h: innerHeight },
      docScrollWidth: document.documentElement.scrollWidth,
      docClientWidth: document.documentElement.clientWidth,
      bodyScrollWidth: document.body.scrollWidth,
      rightPanelFullscreen: Boolean(q('[data-sidebar-right-panel="fullscreen"]')),
      rightPanelMode: (() => { const p = q('[data-sidebar-right-panel]'); return p ? p.getAttribute('data-sidebar-right-panel') || '' : ''; })(),
    });
  })()`));
}
async function waitHost(cdp, label, predicate, timeoutMs = 12000) {
  let last;
  try { await waitFor(async () => { last = await hostUi(cdp); return Boolean(predicate(last)); }, timeoutMs, 160, label); }
  catch (error) { throw new Error(error.message + ' last=' + String(JSON.stringify(last)).slice(0, 1800)); }
  return last;
}

async function topbarUi(cdp) {
  return JSON.parse(await cdp.roomEval(`(() => {
    const norm = (v) => String(v || '').replace(/\\s+/g, ' ').trim();
    const bars = [...document.querySelectorAll('[data-m6h-topbar="true"]')];
    const bar = bars[0];
    const rect = bar ? bar.getBoundingClientRect() : null;
    const stage = document.querySelector('[data-m2-canvas-stage="true"]');
    const stageRect = stage ? stage.getBoundingClientRect() : null;
    const buttons = bar ? [...bar.querySelectorAll('button')].map((b) => ({
      text: norm(b.textContent), label: b.getAttribute('aria-label') || '', pressed: b.getAttribute('aria-pressed'),
      expanded: b.getAttribute('aria-expanded'), disabled: Boolean(b.disabled),
    })) : [];
    const select = bar ? bar.querySelector('select') : null;
    const menu = bar ? bar.querySelector('.wb-bar__menu') : null;
    return JSON.stringify({
      count: bars.length, rect: rect ? { x: rect.left, y: rect.top, w: rect.width, h: rect.height, bottom: rect.bottom } : null,
      stageTop: stageRect ? stageRect.top : null, buttons,
      select: select ? { value: select.value, options: [...select.options].map((o) => ({ value: o.value, text: norm(o.textContent), disabled: o.disabled })) } : null,
      menu: menu ? { hidden: menu.hidden, text: norm(menu.textContent), rows: [...menu.querySelectorAll('button')].map((b) => ({ text: norm(b.textContent), checked: b.getAttribute('aria-checked') })) } : null,
    });
  })()`));
}

async function m3TopbarUi(cdp) {
  return JSON.parse(await m3Eval(cdp, `(() => {
    const dock = document.querySelector('#dock');
    const modeButtons = [...document.querySelectorAll('.mode-btn')];
    const local = window.__dshM3 && window.__dshM3.getLocal ? window.__dshM3.getLocal() : null;
    return JSON.stringify({
      mode: local ? local.mode : null, versionPanelOpen: Boolean(local && local.versionPanelOpen),
      dockHidden: dock ? dock.hidden : null, dockVisible: Boolean(dock && dock.getBoundingClientRect().height > 0),
      modeButtonsVisible: modeButtons.filter((b) => b.getBoundingClientRect().height > 0 && b.getBoundingClientRect().width > 0).length,
    });
  })()`));
}
async function clickHost(cdp, selector) {
  const info = JSON.parse(await cdp.roomEval(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return JSON.stringify({ ok: false });
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return JSON.stringify({ ok: r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && !el.disabled, x: r.left + r.width / 2, y: r.top + r.height / 2 });
  })()`));
  if (!info.ok) throw new Error('host control not clickable: ' + selector + ' ' + JSON.stringify(info));
  await clickAt(cdp, info.x, info.y);
  return info;
}
async function themeSnapshot(cdp) {
  const host = JSON.parse(await cdp.roomEval(`(() => {
    const root = document.querySelector('[data-side-workbench-m2="true"]');
    const body = document.body;
    const cs = getComputedStyle(body);
    return JSON.stringify({ bodyDark: body.hasAttribute('data-ds-dark-theme'), bodyBg: cs.backgroundColor, bodyColor: cs.color, rootTheme: root ? root.getAttribute('data-m2-theme') : null });
  })()`));
  const shell = JSON.parse(await m3Eval(cdp, `(() => {
    const root = document.getElementById('workbench') || document.querySelector('.workbench');
    const tb = document.getElementById('annotationToolbar');
    return JSON.stringify({
      htmlTheme: document.documentElement.dataset.theme || null,
      workbenchTheme: root ? root.dataset.theme : null,
      workbenchBg: root ? getComputedStyle(root).backgroundColor : null,
      toolbarBg: tb ? getComputedStyle(tb).backgroundColor : null,
      composerColor: root ? getComputedStyle(root).color : null,
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
    });
  })()`));
  const review = JSON.parse(await reviewEval(cdp, `(() => {
    const shell = document.querySelector('.m5d-shell');
    const card = document.querySelector('.note-card');
    return JSON.stringify({
      htmlTheme: document.documentElement.getAttribute('data-review-theme'),
      shellTheme: shell ? shell.getAttribute('data-theme') : null,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      shellBg: shell ? getComputedStyle(shell).backgroundColor : null,
      cardBg: card ? getComputedStyle(card).backgroundColor : null,
      cardColor: card ? getComputedStyle(card).color : null,
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
    });
  })()`));
  return { host, shell, review };
}
async function waitTheme(cdp, expected, timeoutMs = 8000) {
  let last;
  try {
    await waitFor(async () => {
      last = await themeSnapshot(cdp);
      return last.host.rootTheme === expected && last.shell.workbenchTheme === expected && last.shell.htmlTheme === expected && last.review.htmlTheme === expected && last.review.shellTheme === expected;
    }, timeoutMs, 180, 'theme=' + expected + ' propagates to host root, workbench and review shell');
  } catch (error) { throw new Error(error.message + ' last=' + JSON.stringify(last)); }
  // 主题切换时卡片与工具栏有 150–160ms 的背景过渡；等过渡完成后再采样实际颜色，避免记到上一套主题的中间值。
  await sleep(220);
  return await themeSnapshot(cdp);
}
async function setReviewTextarea(cdp, text) {
  await reviewEval(cdp, `(() => { const ta = document.getElementById('noteEditText'); if (!ta) throw new Error('note editor missing'); ta.value = ${JSON.stringify(text)}; ta.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await sleep(120);
}

// ── M6h 锚点栈真机夹具：足够高的正文 + 可滚动右栏 ─────────────────────────────
const TALL_COMMENT = '这是一段用于真机验收的批注，故意写得长一些，让批注卡片在右栏里真正占满多行，从而既能验证四条以内的纵向落位与只向下避让，也能验证右栏滚动后重排不会把读者带回顶部。请保留这段说明在验收夹具中，便于后续重复运行。';
const TALL_FIXTURE_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>M6h 锚点栈真机夹具</title><link rel="stylesheet" href="./m6a-style.css"></head><body><main>
<h1 id="title">锚点栈验收夹具</h1>
<div class="slot"><button id="t1" class="anchor" type="button">锚点一 · 标题判断</button></div>
<div class="slot"><button id="t2" class="anchor" type="button">锚点二 · 增长来源</button></div>
<div class="slot"><button id="t3" class="anchor" type="button">锚点三 · 交付周期</button></div>
<div class="slot"><button id="t4" class="anchor" type="button">锚点四 · 下季行动</button></div>
<div class="spacer"></div>
<div class="slot slot--far"><button id="t5" class="anchor" type="button">锚点五 · 复购结构</button></div>
<div class="slot slot--far"><button id="t6" class="anchor" type="button">锚点六 · 客户分层</button></div>
<div class="slot slot--far"><button id="t7" class="anchor" type="button">锚点七 · 交付节奏</button></div>
<div class="slot slot--far"><button id="t8" class="anchor" type="button">锚点八 · 投入优先级</button></div>
</main><script src="./m6a-app.js"></script></body></html>`;
const TALL_STYLE_CSS = `body{margin:0;background:#f7f3ec;color:#18222d;font:16px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}
main{max-width:760px;margin:0 auto;padding:220px 32px 1000px}
#title{font-size:30px;line-height:1.2;margin:0 0 40px}
.slot{height:90px}
.slot--far{height:200px}
.spacer{height:420px}
.anchor{display:inline-block;border:1px solid #d9cfc0;border-radius:10px;background:#fffdf8;color:#18222d;font:600 15px/1.2 sans-serif;padding:10px 16px}
`;

async function collectAnchorSnapshot(cdp) {
  const host = await hostUi(cdp);
  const art = JSON.parse(await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `(() => { const se = document.scrollingElement || document.documentElement; return JSON.stringify({ scrollY: window.scrollY, scrollHeight: se.scrollHeight, clientHeight: se.clientHeight, innerHeight: window.innerHeight, innerWidth: window.innerWidth }); })()`));
  const shell = JSON.parse(await m3Eval(cdp, `(() => {
    const out = {};
    for (const box of document.querySelectorAll('.annotation-range')) {
      const id = box.dataset.noteId; if (!id || out[id]) continue;
      const r = box.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) out[id] = { top: r.top, bottom: r.bottom, y: r.top + Math.min(r.height / 2, 13) };
    }
    const f = document.getElementById('artifact').getBoundingClientRect();
    return JSON.stringify({ anchors: out, artifactTop: f.top, artifactHeight: f.height, artifactWidth: f.width });
  })()`));
  const review = JSON.parse(await reviewEval(cdp, `(() => {
    const s = window.__dshReviewShell && window.__dshReviewShell.getState();
    const list = document.querySelector('.rail-list');
    const cs = list ? getComputedStyle(list) : null;
    const cards = [...document.querySelectorAll('.note-card')].map((card) => {
      const r = card.getBoundingClientRect();
      const h = (card.querySelector('.note-card__head') || card).getBoundingClientRect();
      return { id: card.dataset.noteId || '', top: r.top, bottom: r.bottom, height: r.height, headHeight: h.height, headCenter: h.top + h.height / 2, marginTop: card.style.marginTop || '', order: card.style.order || '', selected: card.classList.contains('is-selected') };
    });
    const active = document.activeElement;
    return JSON.stringify({
      ready: !!s, selectedId: s && s.selectedId || null, editingId: s && s.editingId || null,
      notes: (s && s.notes || []).map((n) => ({ id: n.id, number: n.number, selector: n.anchor && n.anchor.selector, include: n.include })),
      cards,
      list: list ? { scrollTop: list.scrollTop, scrollHeight: list.scrollHeight, clientHeight: list.clientHeight, rect: { top: list.getBoundingClientRect().top, bottom: list.getBoundingClientRect().bottom }, padTop: parseFloat(cs.paddingTop) || 0, gap: parseFloat(cs.rowGap) || parseFloat(cs.gap) || 8 } : null,
      drawerOnly: document.documentElement.classList.contains('m5d-embed'),
      modeButtons: [...document.querySelectorAll('.rail-mode__btn')].map((b) => ({ mode: b.dataset.mode, pressed: b.getAttribute('aria-pressed') })),
      controlsHidden: document.querySelector('#railControls') ? document.querySelector('#railControls').hidden : null,
      indexHidden: document.querySelector('#railIndex') ? document.querySelector('#railIndex').hidden : null,
      active: active ? { key: active.getAttribute('data-focus-key'), tag: active.tagName, action: active.getAttribute('data-action'), id: active.id } : null,
    });
  })()`));
  return { host, art, shell, review };
}

function anchorIds(snap) {
  const bySelector = new Map(snap.review.notes.map((note) => [note.selector, note.id]));
  const map = {};
  for (let i = 1; i <= 8; i += 1) {
    const selector = '#t' + i;
    if (bySelector.has(selector)) map['t' + i] = bySelector.get(selector);
  }
  return map;
}

function expectedStack(snap, ids4) {
  const offset = snap.host.artifact.y + snap.shell.artifactTop - snap.host.reviewFrame.y;
  const cards = new Map(snap.review.cards.map((card) => [card.id, card]));
  const entries = ['t1', 't2', 't3', 't4'].map((selector) => {
    const id = ids4[selector];
    const card = cards.get(id);
    const anchor = snap.shell.anchors[id];
    if (!card || !anchor) return { selector, id, missing: true };
    const desiredTop = Math.max(snap.review.list.padTop, anchor.y + offset - snap.review.list.rect.top + snap.review.list.scrollTop - (card.headCenter - card.top));
    return { selector, id, card, anchorY: anchor.y + offset, desiredTop };
  }).filter((entry) => !entry.missing);
  entries.sort((a, b) => a.anchorY - b.anchorY);
  let prevBottom = snap.review.list.padTop - snap.review.list.gap;
  const gap = snap.review.list.gap;
  for (const entry of entries) {
    const flowTop = prevBottom + gap;
    const targetTop = Math.max(entry.desiredTop, flowTop);
    entry.margin = Math.max(0, Math.round(targetTop - flowTop));
    entry.flowTop = flowTop;
    entry.actualTop = flowTop + entry.margin;
    entry.viewportTop = snap.review.list.rect.top - snap.review.list.scrollTop + entry.actualTop;
    entry.pushed = entry.actualTop > entry.desiredTop + 0.6;
    prevBottom = entry.actualTop + entry.card.height;
  }
  return { offset, entries, orderedCards: entries.map((entry) => entry.card) };
}

async function createTallNote(cdp, selector, label, comment) {
  const payload = { channel: 'dsh-workbench-m2', type: 'action', action: 'annotation-create', anchor: { selector, kind: 'element', label, tag: 'button' }, comment };
  await m3Eval(cdp, `(() => { window.parent.postMessage(${JSON.stringify(payload)}, '*'); return true; })()`);
  await sleep(160);
}

async function waitCards(cdp, count, label) {
  return waitFor(async () => {
    const snap = await collectAnchorSnapshot(cdp);
    if (snap.review.cards.length !== count) return null;
    if (snap.review.notes.length !== count) return null;
    return snap;
  }, 12000, 160, label);
}

// 不经过真实点击，避免 openNoteMenu 里的 scrollIntoView 改变右栏 scrollTop，干扰补偿断言。
async function openNoteMenuQuiet(cdp, noteId) {
  await reviewEval(cdp, `(() => { const b = document.querySelector('.note-card[data-note-id="${noteId}"] [data-action="toggle-note-menu"]'); if (!b) throw new Error('menu trigger missing'); b.click(); return true; })()`);
  await waitFor(async () => JSON.parse(await reviewEval(cdp, `(() => { const el = document.querySelector('#noteMenu [data-action="edit-note"][data-note-id="${noteId}"]'); if (!el) return JSON.stringify({ ok: false }); const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return JSON.stringify({ ok: r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' }); })()`)), 5000, 100, 'note menu open for ' + noteId);
  await sleep(160);
}

async function triggerNoteAction(cdp, noteId, action) {
  const result = await reviewEval(cdp, `(() => {
    const trigger = document.querySelector('.note-card[data-note-id="${noteId}"] [data-action="toggle-note-menu"]');
    if (!trigger) return 'menu-trigger-missing';
    trigger.click();
    const item = document.querySelector('#noteMenu [data-action="${action}"][data-note-id="${noteId}"]')
      || document.querySelector('#noteMenu [data-action="${action}"]');
    if (!item) return 'menu-item-missing';
    item.click();
    return 'ok';
  })()`);
  if (result !== 'ok') throw new Error('note action failed: ' + action + ' → ' + result);
  await sleep(120);
}

async function clickOpenNoteAction(cdp, noteId, action) {
  const result = await reviewEval(cdp, `(() => {
    const item = document.querySelector('#noteMenu [data-action="${action}"][data-note-id="${noteId}"]')
      || document.querySelector('#noteMenu [data-action="${action}"]');
    if (!item) return 'menu-item-missing';
    item.click();
    return 'ok';
  })()`);
  if (result !== 'ok') throw new Error('open note action failed: ' + action + ' → ' + result);
  await sleep(120);
}

async function main() {
  rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
  if (!existsSync(DSH_APP) || !existsSync(CHROME) || !existsSync(PLUGIN)) throw new Error('missing prerequisite');
  env.runRoot = mkdtempSync(join(tmpdir(), 'dsh-m6h-anchor-'));
  env.workspace = join(env.runRoot, 'workspace'); mkdirSync(env.workspace, { recursive: true });
  env.home = join(env.runRoot, 'home'); mkdirSync(env.home, { recursive: true });
  env.repo = join(env.runRoot, 'repo'); cpSync(join(REPO, 'packages'), join(env.repo, 'packages'), { recursive: true });
  env.dshPort = await freePort(); env.debugPort = await freePort(); env.wbPort = await freePort();
  const wbIndex = join(env.repo, 'packages/dsh-workbench/index.js');
  const wbSource = readFileSync(wbIndex, 'utf8');
  if (!wbSource.includes('const DEFAULT_PORT = 45831;')) throw new Error('workbench port constant missing');
  writeFileSync(wbIndex, wbSource.replace('const DEFAULT_PORT = 45831;', `const DEFAULT_PORT = ${env.wbPort};`));
  const fixturePath = join(env.workspace, ARTIFACT_NAME);
  writeFileSync(fixturePath, TALL_FIXTURE_HTML);
  writeFileSync(join(env.workspace, STYLE_NAME), TALL_STYLE_CSS);
  writeFileSync(join(env.workspace, SCRIPT_NAME), APP_JS);
  seedWorkspace(env.home, env.workspace);
  makeProfile(env.home);
  evidence.suite = 'dsh-workbench M6h 锚点栈隔离真机验收（≤4 落位/避让/滚动补偿，>4 联动双窗双向定位）';
  evidence.environment = { dshPort: env.dshPort, wbPort: env.wbPort, workspace: env.workspace, fixture: ARTIFACT_NAME, isolatedHome: env.home, realCredentialsCopied: false };
  let dsh, chrome;
  let exitCode = 0;
  try {
    dsh = await startDsh(env.home);
    env.url = dsh.url; env.origin = new URL(dsh.url).origin; evidence.origin = env.origin;
    chrome = await startChrome(join(env.runRoot, 'chrome'), 1440, 1000);
    const cdp = chrome.cdp;
    env.sessionId = await bootSession(cdp, env.home);
    const entry = await fileApi(cdp, 'POST', '/api/dsh-workbench/m2/entry', { sessionId: env.sessionId, path: fixturePath });
    if (entry.status !== 200 || !entry.body || !entry.body.ok) throw new Error('m2 entry failed: ' + JSON.stringify(entry).slice(0, 800));
    env.artifactId = entry.body.artifact && entry.body.artifact.id ? entry.body.artifact.id : entry.body.artifactId;
    if (!env.artifactId) { const st = await fileApi(cdp, 'GET', '/api/dsh-workbench/m2/state?session=' + encodeURIComponent(env.sessionId)); env.artifactId = st.body && st.body.state && st.body.state.currentId; }
    await waitFor(async () => {
      const state = await m2State(cdp);
      return Boolean(state && state.openSeq === state.ackedOpenSeq && await cdp.roomEval(`!!document.querySelector('[data-m2-frame="true"]')`));
    }, 30000, 300, 'M2 auto-open shared workbench settles');
    const mainInfo0 = await frameRect(cdp, '[data-m2-frame="true"]');
    if (!mainInfo0.ok || !mainInfo0.src.includes('/__wb_shell__/shell.html')) throw new Error('shared workbench iframe missing: ' + JSON.stringify(mainInfo0));
    env.shellOrigin = new URL(mainInfo0.src).origin;
    env.shellCdp = await waitFor(async () => (env.shellCdp ? env.shellCdp : await openFrameTarget('/__wb_shell__/shell.html')), 30000, 250, 'M3 shared workbench frame target');
    await waitCtx(env.shellCdp, env.shellOrigin, '/__wb_shell__/shell.html', 30000);
    await waitCtx(env.shellCdp, env.shellOrigin, ARTIFACT_NAME, 30000);
    await waitFor(async () => Boolean(await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `document.readyState === 'complete' && !!document.querySelector('#t1') && document.querySelector('#t3').innerText.includes('交付周期')`)), 20000, 200, 'tall artifact rendered in shared canvas');
    env.reviewCdp = await waitFor(async () => (env.reviewCdp ? env.reviewCdp : await openFrameTarget('/__wb_shell__/review.html')), 30000, 250, 'permanent review rail target');
    await waitCtx(env.reviewCdp, env.shellOrigin, '/__wb_shell__/review.html', 30000);
    await waitReviewE(cdp, 'review shell handshake', (u) => u.cards.length === 0, 20000);
    await sleep(400);

    // M6h 宿主融合：统一顶栏在宿主页；成果壳旧坞隐藏；浏览空态提供「开始批注」。
    const topbar0 = await topbarUi(cdp);
    const m3Topbar0 = await m3TopbarUi(cdp);
    const empty0 = JSON.parse(await reviewEval(cdp, `(() => {
      const start = document.querySelector('.rail-empty__start');
      const empty = document.querySelector('.rail-empty');
      return JSON.stringify({ start: start ? start.textContent.trim() : null, copy: empty ? empty.textContent.replace(/\\s+/g, ' ').trim() : '', startVisible: Boolean(start && start.getBoundingClientRect().height > 0) });
    })()`));
    const topbarBrowse = topbar0.buttons.find((b) => b.text === '浏览');
    const topbarAnnotate = topbar0.buttons.find((b) => b.text === '批注');
    check('UI-0', '宿主页绘制唯一的 44px 统一顶栏，成果壳旧坞及模式按钮隐藏；首次进入为浏览空态并显示开始批注入口',
      topbar0.count === 1 && topbar0.rect && Math.abs(topbar0.rect.h - 44) <= 1 && topbar0.stageTop !== null && Math.abs(topbar0.rect.bottom - topbar0.stageTop) <= 1
        && topbarBrowse && topbarBrowse.pressed === 'true' && topbarAnnotate && topbarAnnotate.pressed === 'false'
        && topbar0.buttons.some((b) => b.text === '更多') && topbar0.buttons.some((b) => /当前/.test(b.text))
        && topbar0.select && topbar0.select.options.length >= 1 && topbar0.select.options.some((o) => o.value === env.artifactId)
        && m3Topbar0.dockHidden === true && m3Topbar0.dockVisible === false && m3Topbar0.modeButtonsVisible === 0 && m3Topbar0.mode === 'browse'
        && empty0.start === '开始批注' && empty0.startVisible === true && empty0.copy.includes('浏览模式'),
      { topbar: topbar0, m3: m3Topbar0, empty: empty0 });
    await screenshot(cdp, 'ui-00-browse-empty.png');

    // 顶栏入口：版本面板、更多菜单开合均经跨帧指令驱动成果壳。
    await cdp.roomEval(`(() => { const b = [...document.querySelectorAll('[data-m6h-topbar] button')].find((x) => /当前/.test(x.textContent)); b.click(); return true; })()`);
    await waitFor(async () => { const m = await m3TopbarUi(cdp); const t = await topbarUi(cdp); return m.versionPanelOpen === true && t.buttons.some((b) => /当前/.test(b.text) && b.expanded === 'true'); }, 5000, 120, 'host topbar opens version panel');
    const versionOpen = { m3: await m3TopbarUi(cdp), topbar: await topbarUi(cdp) };
    await sleep(240);
    await screenshot(cdp, 'ui-01-version-panel.png');
    await cdp.roomEval(`(() => { const b = [...document.querySelectorAll('[data-m6h-topbar] button')].find((x) => /当前/.test(x.textContent)); b.click(); return true; })()`);
    await waitFor(async () => { const m = await m3TopbarUi(cdp); const t = await topbarUi(cdp); return m.versionPanelOpen === false && t.buttons.some((b) => /当前/.test(b.text) && b.expanded === 'false'); }, 5000, 120, 'host topbar closes version panel');
    await cdp.roomEval(`(() => { const b = [...document.querySelectorAll('[data-m6h-topbar] button')].find((x) => x.textContent.trim() === '更多'); b.click(); return true; })()`);
    await waitFor(async () => Boolean((await topbarUi(cdp)).menu), 3000, 100, 'host topbar opens more menu');
    const moreOpen = await topbarUi(cdp);
    await screenshot(cdp, 'ui-02-more-menu.png');
    await cdp.roomEval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); true`);
    await waitFor(async () => !(await topbarUi(cdp)).menu, 3000, 100, 'Escape closes more menu');
    check('UI-1', '宿主顶栏的版本入口驱动成果壳版本面板开合并回传 aria-expanded；更多菜单展示自动更新开关与当前/已查看修订',
      versionOpen.m3.versionPanelOpen === true && versionOpen.m3.dockHidden === true
        && moreOpen.menu && moreOpen.menu.rows.some((row) => row.text.includes('自动更新') && row.checked === 'true')
        && moreOpen.menu.text.includes('当前修订') && moreOpen.menu.text.includes('已查看修订')
        && moreOpen.menu.text.includes('只更新这份成果的画面，不会发送消息。'),
      { versionOpen, moreOpen });

    // 浏览空态 CTA → 顶栏批注态；再用顶栏切回浏览，验证双向联动。
    await reviewEval(cdp, `(() => { const b = document.querySelector('.rail-empty__start'); if (!b) throw new Error('start annotate missing'); b.click(); return true; })()`);
    await waitFor(async () => { const t = await topbarUi(cdp); const m = await m3TopbarUi(cdp); return t.buttons.some((b) => b.text === '批注' && b.pressed === 'true') && m.mode === 'annotate'; }, 5000, 120, 'start annotate switches host topbar to annotate');
    const emptyAfter = JSON.parse(await reviewEval(cdp, `(() => { const start = document.querySelector('.rail-empty__start'); const empty = document.querySelector('.rail-empty'); return JSON.stringify({ startVisible: Boolean(start && start.getBoundingClientRect().height > 0), copy: empty ? empty.textContent.replace(/\\s+/g, ' ').trim() : '' }); })()`));
    await cdp.roomEval(`(() => { const b = [...document.querySelectorAll('[data-m6h-topbar] button')].find((x) => x.textContent.trim() === '浏览'); b.click(); return true; })()`);
    await waitFor(async () => { const t = await topbarUi(cdp); const m = await m3TopbarUi(cdp); return t.buttons.some((b) => b.text === '浏览' && b.pressed === 'true') && m.mode === 'browse'; }, 5000, 120, 'topbar browse switches shell mode');
    const emptyBack = JSON.parse(await reviewEval(cdp, `(() => { const start = document.querySelector('.rail-empty__start'); return JSON.stringify({ startVisible: Boolean(start && start.getBoundingClientRect().height > 0) }); })()`));
    await cdp.roomEval(`(() => { const b = [...document.querySelectorAll('[data-m6h-topbar] button')].find((x) => x.textContent.trim() === '批注'); b.click(); return true; })()`);
    await waitFor(async () => { const t = await topbarUi(cdp); const m = await m3TopbarUi(cdp); return t.buttons.some((b) => b.text === '批注' && b.pressed === 'true') && m.mode === 'annotate'; }, 5000, 120, 'topbar annotate switches shell mode');
    check('UI-2', '批注栏浏览空态的「开始批注」与宿主顶栏双向联动：切批注后入口收起，切回浏览后入口恢复',
      emptyAfter.startVisible === false && emptyAfter.copy.includes('在左侧成果上点一个元素') && emptyBack.startVisible === true,
      { emptyAfter, emptyBack });

    // 四条以内：锚点分散在正文可见区，四张长卡片足以让右栏滚动。
    const labels = ['标题判断', '增长来源', '交付周期', '下季行动', '复购结构', '客户分层', '交付节奏', '投入优先级'];
    for (let i = 0; i < 4; i += 1) await createTallNote(cdp, '#t' + (i + 1), labels[i], TALL_COMMENT);
    let snap = await waitCards(cdp, 4, 'four notes created');
    const ids = anchorIds(snap);
    await waitFor(async () => {
      const s = await collectAnchorSnapshot(cdp);
      return s.review.cards.length === 4 && ['t1', 't2', 't3', 't4'].every((key) => s.shell.anchors[ids[key]]);
    }, 10000, 150, 'four anchors visible');
    snap = await collectAnchorSnapshot(cdp);
    const offset = snap.host.artifact.y + snap.shell.artifactTop - snap.host.reviewFrame.y;
    const topbar4 = await topbarUi(cdp);
    const rail4 = JSON.parse(await reviewEval(cdp, `(() => {
      const state = document.getElementById('railState');
      const total = document.getElementById('railTotal');
      const summary = document.querySelector('.rail-summary');
      return JSON.stringify({
        stateText: state ? state.textContent.trim() : null, stateHidden: state ? state.hidden : null,
        total: total ? total.textContent.trim() : null,
        statusPills: document.querySelectorAll('.note-card__head .status-pill, .note-card .status-pill').length,
        menuTriggers: document.querySelectorAll('.note-card__head .note-menu__trigger').length,
        summaryDisplay: summary ? getComputedStyle(summary).display : null,
      });
    })()`));
    const annotate4 = topbar4.buttons.find((b) => /^批注/.test(b.text));
    check('UI-3', '批注加入后宿主顶栏批注数与批注栏条数同步；栏头只保留一个汇总状态，逐卡状态胶囊与重复汇总均已移除',
      annotate4 && annotate4.pressed === 'true' && /^批注4$/.test(annotate4.text)
        && rail4.stateHidden === false && rail4.stateText === '待添加' && rail4.total === '4 条'
        && rail4.statusPills === 0 && rail4.menuTriggers === 4 && rail4.summaryDisplay === 'none',
      { topbar: topbar4, rail: rail4 });
    check('STACK-0', '真机右栏以抽屉模式挂载、与成果顶边对齐，四条批注与四个可见锚点就绪',
      snap.review.drawerOnly === true && Math.abs(offset) <= 1 && snap.review.cards.length === 4 && ['t1', 't2', 't3', 't4'].every((key) => snap.shell.anchors[ids[key]]),
      { offset, drawer: snap.review.drawerOnly, artifact: { top: snap.host.artifact.y, w: snap.host.artifact.w, h: snap.host.artifact.h }, reviewTop: snap.host.reviewFrame.y, list: snap.review.list, art: snap.art });

    // STACK-1：四条以内按锚点纵向落位，只向下避让、不叠压，卡片顺序与锚点顺序一致。
    let stack = expectedStack(snap, ids);
    const cardById = new Map(snap.review.cards.map((card) => [card.id, card]));
    const orderRespected = stack.orderedCards.every((card, index) => card.order === String(index));
    const alignedOk = stack.entries.every((entry) => {
      const card = cardById.get(entry.id);
      return Math.abs(card.top - entry.viewportTop) <= 1.6 && Math.abs(parseFloat(card.marginTop || '0') - entry.margin) <= 1.01;
    });
    const gapsOk = stack.entries.every((entry, index) => index === 0 || cardById.get(entry.id).top >= cardById.get(stack.entries[index - 1].id).bottom + snap.review.list.gap - 1.2);
    const firstEntry = stack.entries[0];
    const firstCard = cardById.get(firstEntry.id);
    const firstCentered = Math.abs(firstCard.headCenter - firstEntry.anchorY) <= 2;
    const pushedCount = stack.entries.filter((entry) => entry.pushed).length;
    check('STACK-1', '四条以内卡片按可见锚点落位；首条头部对齐锚点，后续只向下避让，相邻间距不小于 8px 且顺序一致',
      orderRespected && alignedOk && gapsOk && firstCentered && pushedCount > 0,
      { firstCentered, pushedCount, offset, orderRespected, alignedOk, gapsOk, entries: stack.entries.map((entry) => ({ selector: entry.selector, anchorY: entry.anchorY, desiredTop: entry.desiredTop, actualTop: entry.actualTop, margin: entry.margin, card: { top: cardById.get(entry.id).top, bottom: cardById.get(entry.id).bottom, headCenter: cardById.get(entry.id).headCenter, height: cardById.get(entry.id).height, marginTop: cardById.get(entry.id).marginTop, order: cardById.get(entry.id).order } })) });
    await screenshot(cdp, 'stack-01-four-notes.png');

    // STACK-2：正文滚动改变可见锚点后重新落位，但右栏 scrollTop 与焦点不被带回。
    await reviewEval(cdp, `(() => { const card = document.querySelector('.note-card[data-note-id="${ids.t2}"]'); if (card) card.focus({ preventScroll: true }); const l = document.querySelector('.rail-list'); l.scrollTop = 140; return l.scrollTop; })()`);
    await sleep(220);
    const beforeScrollSnap = await collectAnchorSnapshot(cdp);
    const beforeCard2 = beforeScrollSnap.review.cards.find((card) => card.id === ids.t2);
    await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `window.scrollTo(0, 120)`);
    await waitFor(async () => {
      const s = await collectAnchorSnapshot(cdp);
      const s2 = expectedStack(s, ids);
      const s2entry = s2.entries.find((entry) => entry.selector === 't1');
      const s2card = s.review.cards.find((card) => card.id === ids.t1);
      return s2entry && s2card && Math.abs(s2card.top - s2entry.viewportTop) <= 1.6 && Math.abs(s.art.scrollY - 120) <= 1;
    }, 8000, 180, 'anchor geometry updates after document scroll');
    await sleep(260);
    const afterScrollSnap = await collectAnchorSnapshot(cdp);
    const afterScrollStack = expectedStack(afterScrollSnap, ids);
    const afterCard1 = afterScrollSnap.review.cards.find((card) => card.id === ids.t1);
    const beforeCard1 = beforeScrollSnap.review.cards.find((card) => card.id === ids.t1);
    check('STACK-2', '四条以内正文滚动后卡片按新锚点重新落位，右栏 scrollTop 保持且焦点仍在原卡片',
      Math.abs(afterScrollSnap.review.list.scrollTop - beforeScrollSnap.review.list.scrollTop) <= 1
        && afterScrollSnap.review.active && afterScrollSnap.review.active.key === 'note-' + ids.t2
        && beforeScrollSnap.review.list.scrollTop > 100
        && Math.abs(afterCard1.top - beforeCard1.top) > 20
        && afterScrollStack.entries.every((entry) => {
          const card = afterScrollSnap.review.cards.find((item) => item.id === entry.id);
          return Math.abs(card.top - entry.viewportTop) <= 1.6;
        }),
      { before: { scrollTop: beforeScrollSnap.review.list.scrollTop, card2Top: beforeCard2.top, card2Key: beforeScrollSnap.review.active }, after: { scrollTop: afterScrollSnap.review.list.scrollTop, card2Top: afterScrollSnap.review.cards.find((card) => card.id === ids.t2).top, card1TopBefore: beforeCard1.top, card1TopAfter: afterCard1.top, active: afterScrollSnap.review.active, artScrollY: afterScrollSnap.art.scrollY } });

    // STACK-3：编辑中拉高卡片后，后续卡片立即重新避让；列表与焦点不跳。
    await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `window.scrollTo(0, 0)`);
    await sleep(260);
    await triggerNoteAction(cdp, ids.t1, 'edit-note');
    await waitFor(async () => Boolean(await reviewEval(cdp, `!!document.getElementById('noteEditText')`)), 5000, 120, 'edit textarea open');
    await sleep(220);
    await reviewEval(cdp, `(() => { const l = document.querySelector('.rail-list'); l.scrollTop = 70; const ta = document.getElementById('noteEditText'); ta.focus({ preventScroll: true }); return { scrollTop: l.scrollTop, active: document.activeElement && document.activeElement.id }; })()`);
    // 正文滚动会驱动一次锚点重算；先把右栏滚动到 70 后的落位稳定下来，再比较“拉高前/后”。
    await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `window.scrollTo(0, 1)`);
    await sleep(280);
    await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `window.scrollTo(0, 0)`);
    await sleep(320);
    const beforeEdit = await collectAnchorSnapshot(cdp);
    const beforeEditCard1 = beforeEdit.review.cards.find((card) => card.id === ids.t1);
    const beforeEditCard2 = beforeEdit.review.cards.find((card) => card.id === ids.t2);
    await reviewEval(cdp, `(() => { const ta = document.getElementById('noteEditText'); ta.style.height = '360px'; return ta.style.height; })()`);
    await sleep(800);
    const afterEdit = await collectAnchorSnapshot(cdp);
    const afterEditCard1 = afterEdit.review.cards.find((card) => card.id === ids.t1);
    const afterEditCard2 = afterEdit.review.cards.find((card) => card.id === ids.t2);
    const afterEditStack = expectedStack(afterEdit, ids);
    check('STACK-3', '编辑中拉高卡片会触发重新测量：后续卡片向下让位且不叠压，右栏 scrollTop 与文本框焦点均保持',
      afterEditCard1.height >= beforeEditCard1.height + 180
        && afterEditCard2.top >= beforeEditCard2.top + 160
        && afterEditCard2.top - afterEditCard1.bottom >= afterEdit.review.list.gap - 1.2
        && Math.abs(afterEditCard2.top - afterEditStack.entries.find((entry) => entry.selector === 't2').viewportTop) <= 1.6
        && Math.abs(afterEdit.review.list.scrollTop - beforeEdit.review.list.scrollTop) <= 1
        && afterEdit.review.active && afterEdit.review.active.id === 'noteEditText'
        && Math.abs(afterEdit.art.scrollY - 0) <= 1,
      { before: { card1Height: beforeEditCard1.height, card2Top: beforeEditCard2.top, scrollTop: beforeEdit.review.list.scrollTop }, after: { card1Height: afterEditCard1.height, card2Top: afterEditCard2.top, card2Gap: afterEditCard2.top - afterEditCard1.bottom, scrollTop: afterEdit.review.list.scrollTop, active: afterEdit.review.active, artScrollY: afterEdit.art.scrollY } });
    await screenshot(cdp, 'stack-02-edit-reflow.png');
    await reviewEval(cdp, `(() => { const b = document.querySelector('[data-action="cancel-edit"]'); if (b) b.click(); return true; })()`);
    await sleep(300);

    // STACK-4：一次完整重渲染（纳入/移出本批）后，右栏 scrollTop 与卡片焦点仍保持。
    await reviewEval(cdp, `(() => { const l = document.querySelector('.rail-list'); l.scrollTop = 110; return l.scrollTop; })()`);
    await sleep(220);
    await reviewEval(cdp, `(() => { const card = document.querySelector('.note-card[data-note-id="${ids.t2}"]'); card.focus({ preventScroll: true }); return document.activeElement && document.activeElement.getAttribute('data-focus-key'); })()`);
    await sleep(160);
    await openNoteMenuQuiet(cdp, ids.t2);
    // 菜单自动聚焦首个菜单项；先把焦点放回卡片，验证动作触发的完整重渲染仍恢复卡片焦点。
    await reviewEval(cdp, `(() => { const card = document.querySelector('.note-card[data-note-id="${ids.t2}"]'); card.focus({ preventScroll: true }); return document.activeElement && document.activeElement.getAttribute('data-focus-key'); })()`);
    await sleep(80);
    const beforeRerender = await collectAnchorSnapshot(cdp);
    await clickOpenNoteAction(cdp, ids.t2, 'toggle-include');
    await waitFor(async () => {
      const s = await collectAnchorSnapshot(cdp);
      return s.review.notes.some((note) => note.id === ids.t2 && note.include === false) && s.review.active && s.review.active.key === 'note-' + ids.t2;
    }, 5000, 120, 'include toggle rerender settles');
    await sleep(220);
    const afterRerender = await collectAnchorSnapshot(cdp);
    check('STACK-4', '完整重渲染后恢复右栏 scrollTop 与卡片焦点，正文滚动位置不变',
      Math.abs(afterRerender.review.list.scrollTop - beforeRerender.review.list.scrollTop) <= 1
        && Math.abs(afterRerender.review.list.scrollTop - 110) <= 1
        && afterRerender.review.active && afterRerender.review.active.key === 'note-' + ids.t2
        && Math.abs(afterRerender.art.scrollY - beforeRerender.art.scrollY) <= 1,
      { before: { scrollTop: beforeRerender.review.list.scrollTop, active: beforeRerender.review.active }, after: { scrollTop: afterRerender.review.list.scrollTop, active: afterRerender.review.active, artScrollY: afterRerender.art.scrollY } });

    // 超过四条：加入另外四条，恢复普通列表与模式控件；完全展开时不显示索引。
    for (let i = 4; i < 8; i += 1) await createTallNote(cdp, '#t' + (i + 1), labels[i], TALL_COMMENT);
    await waitFor(async () => {
      const s = await collectAnchorSnapshot(cdp);
      return s.review.cards.length === 8 && s.review.cards.every((card) => card.marginTop === '' && card.order === '') && s.review.controlsHidden === false && s.review.indexHidden === true && s.review.modeButtons.length === 2;
    }, 10000, 160, 'eight notes reset stacked placement');
    snap = await collectAnchorSnapshot(cdp);
    const modeLinked = snap.review.modeButtons.find((button) => button.mode === 'linked');
    if (!modeLinked || modeLinked.pressed !== 'true') await reviewEval(cdp, `(() => { const b = document.querySelector('.rail-mode__btn[data-mode="linked"]'); if (b) b.click(); return true; })()`);
    await sleep(400);
    // 确保正文回到顶部、右栏可滚动且处于联动模式。
    await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `window.scrollTo(0, 0)`);
    await reviewEval(cdp, `(() => { const l = document.querySelector('.rail-list'); l.scrollTop = 0; return l.scrollTop; })()`);
    await sleep(500);
    let linkSnap = await collectAnchorSnapshot(cdp);
    const allIds = anchorIds(linkSnap);
    check('LINK-1', '超过四条时取消锚点落位与卡片重排，恢复普通列表与模式控件；完全展开时不显示索引',
      linkSnap.review.cards.length === 8 && linkSnap.review.cards.every((card) => card.marginTop === '' && card.order === '') && linkSnap.review.controlsHidden === false && linkSnap.review.indexHidden === true && linkSnap.review.modeButtons.some((button) => button.mode === 'linked' && button.pressed === 'true'),
      { cards: linkSnap.review.cards.map((card) => ({ id: card.id, marginTop: card.marginTop, order: card.order })), modeButtons: linkSnap.review.modeButtons, controlsHidden: linkSnap.review.controlsHidden, indexHidden: linkSnap.review.indexHidden, list: linkSnap.review.list });

    // LINK-2：双窗各自滚动互不带动。
    const railMax = linkSnap.review.list.scrollHeight - linkSnap.review.list.clientHeight;
    await reviewEval(cdp, `(() => { const l = document.querySelector('.rail-list'); l.scrollTop = 260; return l.scrollTop; })()`);
    await sleep(400);
    const scrollRailSnap = await collectAnchorSnapshot(cdp);
    await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `window.scrollTo(0, 760)`);
    await sleep(500);
    const scrollDocSnap = await collectAnchorSnapshot(cdp);
    const scrollArtSnap = await collectAnchorSnapshot(cdp);
    check('LINK-2', '联动双窗的正文与右栏各自滚动，互不改变对方的 scrollTop',
      Math.abs(scrollRailSnap.art.scrollY - 0) <= 1 && Math.abs(scrollDocSnap.review.list.scrollTop - 260) <= 1 && Math.abs(scrollDocSnap.art.scrollY - 760) <= 1 && Math.abs(scrollArtSnap.review.list.scrollTop - 260) <= 1 && railMax > 260,
      { railMax, afterRailScroll: { artScrollY: scrollRailSnap.art.scrollY, railScrollTop: scrollRailSnap.review.list.scrollTop }, afterDocScroll: { artScrollY: scrollDocSnap.art.scrollY, railScrollTop: scrollDocSnap.review.list.scrollTop } });

    // LINK-3：点击右栏卡片把正文滚到该卡片的锚点，右栏滚动不变。
    await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `window.scrollTo(0, 0)`);
    await reviewEval(cdp, `(() => { const l = document.querySelector('.rail-list'); l.scrollTop = l.scrollHeight; return l.scrollTop; })()`);
    await sleep(500);
    const beforeCardClick = await collectAnchorSnapshot(cdp);
    const id8 = allIds.t8;
    const commentPoint = JSON.parse(await reviewEval(cdp, `(() => { const c = document.querySelector('.note-card[data-note-id="${id8}"] .note-card__comment'); if (!c) return JSON.stringify({ ok: false }); const r = c.getBoundingClientRect(); return JSON.stringify({ ok: r.width > 0 && r.height > 0, x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 24), rect: { top: r.top, bottom: r.bottom } }); })()`));
    if (!commentPoint.ok) throw new Error('note 8 comment not clickable: ' + JSON.stringify(commentPoint));
    await clickAt(env.reviewCdp, commentPoint.x, commentPoint.y);
    await waitFor(async () => {
      const s = await collectAnchorSnapshot(cdp);
      return s.review.selectedId === id8 && s.art.scrollY > 700 && s.shell.anchors[id8];
    }, 8000, 160, 'card click reveals offscreen anchor');
    await sleep(350);
    const afterCardClick = await collectAnchorSnapshot(cdp);
    const card8 = afterCardClick.review.cards.find((card) => card.id === id8);
    check('LINK-3', '联动双窗点击卡片：右栏选中该卡片，正文滚到对应锚点并使其可见，右栏 scrollTop 不变',
      afterCardClick.review.selectedId === id8 && afterCardClick.art.scrollY > 700 && Boolean(afterCardClick.shell.anchors[id8]) && card8 && card8.selected
        && Math.abs(afterCardClick.review.list.scrollTop - beforeCardClick.review.list.scrollTop) <= 1,
      { before: { artScrollY: beforeCardClick.art.scrollY, railScrollTop: beforeCardClick.review.list.scrollTop }, after: { artScrollY: afterCardClick.art.scrollY, railScrollTop: afterCardClick.review.list.scrollTop, selectedId: afterCardClick.review.selectedId, anchorVisible: Boolean(afterCardClick.shell.anchors[id8]) } });
    await screenshot(cdp, 'link-01-card-reveals-anchor.png');

    // LINK-4：点击正文锚点旗标把右栏滚到对应卡片，正文滚动不变。
    await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `window.scrollTo(0, 0)`);
    await reviewEval(cdp, `(() => { const l = document.querySelector('.rail-list'); l.scrollTop = l.scrollHeight; return l.scrollTop; })()`);
    await sleep(500);
    const beforeFlagClick = await collectAnchorSnapshot(cdp);
    await waitFor(async () => {
      const s = await collectAnchorSnapshot(cdp);
      return Boolean(s.shell.anchors[allIds.t1]) && s.review.list.scrollTop > 300;
    }, 8000, 160, 't1 anchor visible while rail at bottom');
    const readFlagPoint = async () => JSON.parse(await m3Eval(cdp, `(() => {
      const f = document.querySelector('.annotation-flag[data-note-id="${allIds.t1}"]');
      if (!f) return JSON.stringify({ ok: false });
      const r = f.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      return JSON.stringify({ ok: r.width > 0 && r.height > 0, x, y, hitFlag: Boolean(hit && hit.closest && hit.closest('.annotation-flag') === f) });
    })()`));
    // 正文滚动后的标注叠加层由一个 rAF 重画；等旗标命中点连续两次采样一致再点击，避免点到重画中的旧坐标。
    let flagPoint = null;
    let flagStable = false;
    for (let sample = 0; sample < 15 && !flagStable; sample += 1) {
      const nextPoint = await readFlagPoint();
      if (!nextPoint.ok) throw new Error('t1 flag missing: ' + JSON.stringify(nextPoint));
      if (nextPoint.hitFlag && flagPoint && Math.abs(nextPoint.x - flagPoint.x) <= 0.5 && Math.abs(nextPoint.y - flagPoint.y) <= 0.5) flagStable = true;
      flagPoint = nextPoint;
      if (!flagStable) await sleep(120);
    }
    if (!flagStable || !flagPoint.hitFlag) throw new Error('t1 flag not stable/clickable: ' + JSON.stringify(flagPoint));
    let flagClickPassed = false;
    for (let attempt = 1; attempt <= 2 && !flagClickPassed; attempt += 1) {
      if (attempt > 1) {
        flagPoint = await readFlagPoint();
        if (!flagPoint.ok || !flagPoint.hitFlag) throw new Error('t1 flag retry unavailable: ' + JSON.stringify(flagPoint));
        await sleep(300);
      }
      await clickAt(env.shellCdp, flagPoint.x, flagPoint.y);
      try {
        await waitFor(async () => {
          const s = await collectAnchorSnapshot(cdp);
          const c = s.review.cards.find((card) => card.id === allIds.t1);
          const listRect = s.review.list.rect;
          return s.review.selectedId === allIds.t1 && c && c.top >= listRect.top - 1 && c.top < listRect.bottom - 20 && s.review.list.scrollTop < beforeFlagClick.review.list.scrollTop - 50;
        }, attempt === 1 ? 2500 : 6000, 150, 'flag click scrolls rail to card');
        flagClickPassed = true;
      } catch (error) {
        if (attempt === 2) {
          const s = await collectAnchorSnapshot(cdp);
          throw new Error(error.message + ' state=' + JSON.stringify({ selectedId: s.review.selectedId, scrollTop: s.review.list.scrollTop, cards: s.review.cards.map((card) => ({ id: card.id, top: card.top })) }));
        }
        console.log('  RETRY LINK-4 flag click at ' + JSON.stringify(flagPoint));
        await sleep(300);
      }
    }
    await sleep(300);
    const afterFlagClick = await collectAnchorSnapshot(cdp);
    const card1 = afterFlagClick.review.cards.find((card) => card.id === allIds.t1);
    check('LINK-4', '联动双窗点击正文锚点：右栏滚到对应卡片并选中，正文 scrollTop 不变',
      afterFlagClick.review.selectedId === allIds.t1 && card1 && card1.top >= afterFlagClick.review.list.rect.top - 1 && card1.top < afterFlagClick.review.list.rect.bottom - 20
        && afterFlagClick.review.list.scrollTop < beforeFlagClick.review.list.scrollTop - 50
        && Math.abs(afterFlagClick.art.scrollY - beforeFlagClick.art.scrollY) <= 1,
      { before: { artScrollY: beforeFlagClick.art.scrollY, railScrollTop: beforeFlagClick.review.list.scrollTop, anchorVisible: Boolean(beforeFlagClick.shell.anchors[allIds.t1]) }, after: { artScrollY: afterFlagClick.art.scrollY, railScrollTop: afterFlagClick.review.list.scrollTop, selectedId: afterFlagClick.review.selectedId, card1Top: card1 && card1.top, listTop: afterFlagClick.review.list.rect.top } });
    await screenshot(cdp, 'link-02-flag-reveals-card.png');

    // LINK-5：切到「只看当前」才显示索引；点索引切换当前批注并定位正文锚点。
    await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `window.scrollTo(0, 0)`);
    await reviewEval(cdp, `(() => { const b = document.querySelector('.rail-mode__btn[data-mode="focus"]'); if (!b) throw new Error('focus mode button missing'); b.click(); return true; })()`);
    await sleep(500);
    const beforeIndexClick = await collectAnchorSnapshot(cdp);
    // 选第 5 条：正文在顶部时它的锚点在视口外，索引必须把当前批注切到第 5 条并带正文过去。
    const indexId = allIds.t5;
    const indexPoint = JSON.parse(await reviewEval(cdp, `(() => { const b = document.querySelector('.rail-index__item[data-note-id="${indexId}"]'); if (!b) return JSON.stringify({ ok: false }); b.scrollIntoView({ block: 'nearest', inline: 'nearest' }); const r = b.getBoundingClientRect(); const box = b.closest('.rail-index').getBoundingClientRect(); return JSON.stringify({ ok: r.width > 0 && r.height > 0 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1, x: r.left + r.width / 2, y: r.top + r.height / 2, rect: { top: r.top, bottom: r.bottom }, box: { top: box.top, bottom: box.bottom } }); })()`));
    if (!indexPoint.ok) throw new Error('index item 5 not clickable: ' + JSON.stringify(indexPoint));
    await clickAt(env.reviewCdp, indexPoint.x, indexPoint.y);
    await waitFor(async () => {
      const s = await collectAnchorSnapshot(cdp);
      const c = s.review.cards.find((card) => card.id === indexId);
      return s.review.selectedId === indexId && s.art.scrollY > 300 && s.shell.anchors[indexId] && s.review.cards.length === 1 && c;
    }, 8000, 160, 'index click switches current note and reveals anchor');
    await sleep(350);
    const afterIndexClick = await collectAnchorSnapshot(cdp);
    const indexCard = afterIndexClick.review.cards.find((card) => card.id === indexId);
    const indexSelected = JSON.parse(await reviewEval(cdp, `(() => { const b = document.querySelector('.rail-index__item[data-note-id="${indexId}"]'); return JSON.stringify({ selected: b ? b.classList.contains('is-selected') : false, current: b ? b.getAttribute('aria-current') : null, count: document.querySelectorAll('.rail-index__item').length }); })()`));
    check('LINK-5', '切到只看当前才显示索引；点索引切换当前批注、只保留当前卡片并把正文带到对应锚点',
      beforeIndexClick.review.indexHidden === false && beforeIndexClick.review.cards.length === 1
        && afterIndexClick.review.selectedId === indexId && afterIndexClick.art.scrollY > 300 && Boolean(afterIndexClick.shell.anchors[indexId])
        && afterIndexClick.review.cards.length === 1 && indexCard
        && indexSelected.selected && indexSelected.count === 8,
      { target: indexId, before: { artScrollY: beforeIndexClick.art.scrollY, indexHidden: beforeIndexClick.review.indexHidden, cards: beforeIndexClick.review.cards.length, anchorVisible: Boolean(beforeIndexClick.shell.anchors[indexId]) }, after: { artScrollY: afterIndexClick.art.scrollY, selectedId: afterIndexClick.review.selectedId, cards: afterIndexClick.review.cards.length, card: indexCard && { top: indexCard.top, bottom: indexCard.bottom }, indexSelected } });
    await screenshot(cdp, 'link-03-index-switches-current.png');

    evidence.finishedAt = new Date().toISOString();
    evidence.checks = checks;
    evidence.ok = checks.every((checkItem) => checkItem.pass);
    const failed = checks.filter((checkItem) => !checkItem.pass);
    log(`\n${evidence.suite}: ${checks.length - failed.length}/${checks.length} passed`);
    if (failed.length) { exitCode = 1; log('FAILED: ' + failed.map((item) => item.id).join(', ')); }
  } catch (error) {
    exitCode = 1;
    evidence.error = String(error && error.stack || error);
    log('ERROR: ' + evidence.error);
  } finally {
    try { writeFileSync(join(OUT, 'result.json'), JSON.stringify(evidence, null, 2) + '\n'); } catch { /* ignore */ }
    try { if (env.shellCdp) env.shellCdp.close(); } catch { /* ignore */ }
    try { if (env.reviewCdp) env.reviewCdp.close(); } catch { /* ignore */ }
    try { if (chrome) { chrome.cdp.close(); await killTree(chrome.child); } } catch { /* ignore */ }
    try { if (dsh && dsh.child) await killTree(dsh.child); } catch { /* ignore */ }
    if (!KEEP && env.runRoot) { try { rmSync(env.runRoot, { recursive: true, force: true }); } catch { /* ignore */ } }
  }
  process.exit(exitCode);
}

main().catch((error) => { console.error(error); process.exit(1); });
