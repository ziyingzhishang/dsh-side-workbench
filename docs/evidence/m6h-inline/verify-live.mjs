#!/usr/bin/env node
// M6h 隔离真机验收：主题跟随、紧凑批注、底部工具条、入框后原地更新与手动改动冻结；
// 画布按精确文字范围高亮并显示编号+截断摘要的 callout。覆盖两条部分重叠文字选区、callout 避让、
// 抽屉默认收起、callout 点击打开对应批注、用户手动发送、真实聊天回执对账，以及全程不写回成果。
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

async function main() {
  rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
  if (!existsSync(DSH_APP) || !existsSync(CHROME) || !existsSync(PLUGIN)) throw new Error('missing prerequisite');
  env.runRoot = mkdtempSync(join(tmpdir(), 'dsh-m6h-'));
  env.workspace = join(env.runRoot, 'workspace'); mkdirSync(env.workspace, { recursive: true });
  env.home = join(env.runRoot, 'home'); mkdirSync(env.home, { recursive: true });
  env.repo = join(env.runRoot, 'repo'); cpSync(join(REPO, 'packages'), join(env.repo, 'packages'), { recursive: true });
  env.dshPort = await freePort(); env.debugPort = await freePort(); env.wbPort = await freePort();
  const wbIndex = join(env.repo, 'packages/dsh-workbench/index.js');
  const wbSource = readFileSync(wbIndex, 'utf8');
  if (!wbSource.includes('const DEFAULT_PORT = 45831;')) throw new Error('workbench port constant missing');
  writeFileSync(wbIndex, wbSource.replace('const DEFAULT_PORT = 45831;', `const DEFAULT_PORT = ${env.wbPort};`));
  const fixturePath = join(env.workspace, ARTIFACT_NAME);
  writeFileSync(fixturePath, FIXTURE_HTML);
  writeFileSync(join(env.workspace, STYLE_NAME), STYLE_CSS);
  writeFileSync(join(env.workspace, SCRIPT_NAME), APP_JS);
  const baseStyle = readStyleBytes(); const baseScript = readScriptBytes(); const baseMode = entryMode();
  seedWorkspace(env.home, env.workspace);
  makeProfile(env.home);
  evidence.suite = 'dsh-workbench M6h 隔离真机验收（内联批注 composer 贴边、编号旗标与编辑窗式样修正）';
  evidence.environment = { dshPort: env.dshPort, wbPort: env.wbPort, workspace: env.workspace, fixture: ARTIFACT_NAME, isolatedHome: env.home, realCredentialsCopied: false };
  let dsh, chrome;
  try {
    dsh = await startDsh(env.home);
    env.url = dsh.url; env.origin = new URL(dsh.url).origin; evidence.origin = env.origin;
    log('DSH started at isolated origin ' + env.origin + ' (workbench port ' + env.wbPort + ')');
    chrome = await startChrome(join(env.runRoot, 'chrome'), 1440, 1000);
    const cdp = chrome.cdp;
    env.sessionId = await bootSession(cdp, env.home);
    log('session ' + env.sessionId);
    const entry = await fileApi(cdp, 'POST', '/api/dsh-workbench/m2/entry', { sessionId: env.sessionId, path: fixturePath });
    evidence.entry = entry;
    if (entry.status !== 200 || !entry.body || !entry.body.ok) throw new Error('m2 entry failed: ' + JSON.stringify(entry).slice(0, 800));
    env.artifactId = entry.body.artifact && entry.body.artifact.id ? entry.body.artifact.id : entry.body.artifactId;
    if (!env.artifactId) { const st = await fileApi(cdp, 'GET', '/api/dsh-workbench/m2/state?session=' + encodeURIComponent(env.sessionId)); env.artifactId = st.body && st.body.state && st.body.state.currentId; }
    if (!env.artifactId) throw new Error('artifact id not resolved');
    await waitFor(async () => {
      const state = await m2State(cdp);
      return Boolean(state && state.openSeq === state.ackedOpenSeq && await cdp.roomEval(`!!document.querySelector('[data-m2-frame="true"]')`));
    }, 30000, 300, 'M2 auto-open shared workbench settles');
    await sleep(800);
    const mainInfo0 = await frameRect(cdp, '[data-m2-frame="true"]');
    if (!mainInfo0.ok || !mainInfo0.src.includes('/__wb_shell__/shell.html')) throw new Error('shared workbench iframe missing: ' + JSON.stringify(mainInfo0));
    env.shellOrigin = new URL(mainInfo0.src).origin;
    env.shellCdp = await waitFor(async () => (env.shellCdp ? env.shellCdp : await openFrameTarget('/__wb_shell__/shell.html')), 30000, 250, 'M3 shared workbench frame target');
    await waitCtx(env.shellCdp, env.shellOrigin, '/__wb_shell__/shell.html', 30000);
    await waitCtx(env.shellCdp, env.shellOrigin, ARTIFACT_NAME, 30000);
    await waitFor(async () => Boolean(await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `document.readyState === 'complete' && !!document.querySelector('#headline') && document.querySelector('#headline').innerText.includes('季度增长复盘')`)), 20000, 200, 'real artifact rendered in shared canvas');
    env.reviewCdp = await waitFor(async () => (env.reviewCdp ? env.reviewCdp : await openFrameTarget('/__wb_shell__/review.html')), 30000, 250, 'permanent review rail target');
    await waitCtx(env.reviewCdp, env.shellOrigin, '/__wb_shell__/review.html', 30000);
    const reviewInitial = await waitReviewE(cdp, 'review shell handshake', (u) => u.cards.length === 0, 20000);
    await shellEval(cdp, `new Promise((resolve) => { if (document.readyState === 'complete') resolve(true); else window.addEventListener('load', () => resolve(true), { once: true }); })`);
    await sleep(500);
    const initialShell = await m6hShellUi(cdp);
    const initialHost = await hostUi(cdp);
    const initialReview = await m6hReviewUi(cdp);
    const initialTheme = await themeSnapshot(cdp);
    const initialDarkAttr = await cdp.roomEval(`document.body.getAttribute('data-ds-dark-theme')`);
    const initialThemeName = initialTheme.host.bodyDark ? 'dark' : 'light';
    evidence.initial = { shell: initialShell, host: initialHost, review: initialReview, theme: initialTheme };

    check('M6H-1', '初始只有浏览/批注两种模式；无旧右上批注触发器与旧抽屉；右栏与页脚常驻，无批注时页脚主操作禁用，只有一张共享案台',
      JSON.stringify(initialShell.modeButtons.map((m) => m.mode)) === JSON.stringify(['browse', 'annotate'])
        && initialShell.workbenchMode === 'browse' && initialShell.oldTriggerCount === 0 && initialShell.legacyEntryCount === 0
        && initialHost.rootCount === 1 && initialHost.layerCount === 0 && initialHost.oldCalloutCount === 0 && initialHost.oldToolbarVisible === false
        && initialHost.rail && initialHost.rail.width >= 184 && initialHost.footerVisible
        && initialHost.button && initialHost.button.text === '添加到对话' && initialHost.button.disabled === true
        && initialHost.connectors.length === 0
        && initialReview.ready && initialReview.cards.length === 0 && initialReview.addBatchVisible === false,
      { modeButtons: initialShell.modeButtons, host: initialHost, review: { ready: initialReview.ready, cards: initialReview.cards.length, addBatchVisible: initialReview.addBatchVisible } });
    check('M6H-2', '宿主 body 主题属性、共享案台根 data-m2-theme、m3 工作台与批注评审壳初始主题一致；初始主题来自真实宿主而非写死',
      initialTheme.host.rootTheme === initialThemeName && initialTheme.shell.htmlTheme === initialThemeName && initialTheme.shell.workbenchTheme === initialThemeName
        && initialTheme.review.htmlTheme === initialThemeName && initialTheme.review.shellTheme === initialThemeName
        && initialTheme.shell.colorScheme === initialThemeName && initialTheme.review.colorScheme === initialThemeName,
      initialTheme);
    await screenshot(cdp, '00-initial-m6h-1440.png');

    // 核心流程的视觉断言以浅色为基线；系统主题可能随时间切到深色，因此记录真实初始主题后，显式固定到浅色再开始。
    let lightTheme = initialTheme;
    if (initialThemeName !== 'light') {
      await cdp.roomEval(`document.body.removeAttribute('data-ds-dark-theme')`);
      lightTheme = await waitTheme(cdp, 'light');
      await sleep(250);
    }

    // 主窗已有草稿：后续加入与原地更新都必须保留它。
    const input0 = await mainInputInfo(cdp);
    const picked = pickMainInput(input0);
    if (!picked) throw new Error('main chat input not found: ' + JSON.stringify(input0).slice(0, 1600));
    await cdp.roomEval(`(() => { const els = [...document.querySelectorAll('textarea, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]), [contenteditable="true"]')]; const r = els[${picked.index}].getBoundingClientRect(); const cs = getComputedStyle(els[${picked.index}]); if (!(r.width >= 180 && r.height >= 18 && cs.display !== 'none' && cs.visibility !== 'hidden')) throw new Error('picked input is no longer visible'); els[${picked.index}].setAttribute('data-m6h-main-input', '1'); })()`);
    const focused = await focusMainInput(cdp);
    if (!focused.ok) throw new Error('main input cannot be focused: ' + JSON.stringify(focused));
    await insertText(cdp, SENTINEL);
    const inputDraft = await waitFor(async () => { const i = await mainInputInfo(cdp); return i.candidates.some((c) => c.marked && c.text === SENTINEL) ? i : null; }, 5000, 160, 'existing draft inserted');
    const flowBaseline = inputDraft.flows.length;
    evidence.existingDraft = { picked, after: inputDraft.candidates.filter((c) => c.marked) };
    check('M6H-3', '真实主窗输入框可建立已有草稿基线，聊天流尚未新增消息，后续可核对不覆盖、不自动发送',
      inputDraft.candidates.some((c) => c.marked && c.text === SENTINEL) && flowBaseline === 0,
      { marked: inputDraft.candidates.filter((c) => c.marked), flowBaseline });

    // 进入单一批注模式，保存第一条文字批注。
    await waitFor(async () => { const u = await m6hShellUi(cdp); return u.modeButtons.length === 2; }, 5000, 120, 'two-mode controls ready');
    await clickShellControl(cdp, '.mode-btn[data-mode="annotate"]');
    await sleep(260);
    const enteredShell = await m6hShellUi(cdp);

    // 宿主右栏全屏：成果宽度远大于编辑窗时，独占一行的元素应让编辑窗整体居中，尾巴不能贴到圆角。
    await clickHost(cdp, 'button[aria-label="全屏"]');
    const wideHost = await waitHost(cdp, 'host right panel enters fullscreen', (h) => h.rightPanelFullscreen === true && h.artifact && h.artifact.w >= 900, 8000);
    const wideShell = await waitFor(async () => { const u = await m6hShellUi(cdp); return u.artifactRect.w >= 900 ? u : null; }, 8000, 180, 'shell adapts to fullscreen host panel');
    await sleep(260);
    const wideMetric = JSON.parse(await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `(() => { const el = document.querySelector('#metric'); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return JSON.stringify({ rect: { x: r.left, y: r.top, w: r.width, h: r.height } }); })()`));
    const wideFrameAt = JSON.parse(await m3Eval(cdp, `(() => { const r = document.getElementById('artifact').getBoundingClientRect(); return JSON.stringify({ x: r.left, y: r.top }); })()`));
    await clickAt(env.shellCdp, wideFrameAt.x + wideMetric.rect.x + 12, wideFrameAt.y + wideMetric.rect.y + wideMetric.rect.h - 12);
    const wideDraft = await waitInline(cdp, 'full-row element opens inline composer at wide width', (u) => Boolean(u.composer && u.composer.hidden === false && u.selection && u.selection.status === 'selected' && u.selBoxes.length === 1 && u.selBoxes[0].kind === 'element' && u.selBoxes[0].rect.w >= 600), 10000);
    const wideAnchor = wideDraft.selBoxes.find((b) => b.kind === 'element').rect;
    const wideComposer = wideDraft.composer.rect;
    const wideTail = wideDraft.composerChrome.tail;
    const wideAnchorCenter = wideAnchor.x + wideAnchor.w / 2;
    const wideComposerCenter = wideComposer.x + wideComposer.w / 2;
    const wideTailCenter = wideComposer.x + wideTail.left + wideTail.width / 2;
    check('M6H-P6', '宽屏独占一行的元素：编辑窗整体居中到选区中心，尾巴中心指向选区中心并避开圆角安全区',
      wideDraft.composerPlacement === 'below' && wideAnchor.w >= 600 && wideComposer.w === 360
        && wideComposer.x > wideAnchor.x + 60
        && nearPx(wideComposerCenter, wideAnchorCenter, 2)
        && nearPx(wideTailCenter, wideAnchorCenter, 2)
        && wideTailCenter - wideComposer.x >= 28
        && wideComposer.x + wideComposer.w - wideTailCenter >= 28
        && wideTail.borderTopWidth > 0 && wideTail.borderBottomWidth === 0,
      { host: { fullscreen: wideHost.rightPanelFullscreen, stageW: wideHost.stage.w, artifactW: wideHost.artifact.w }, shellArtifactW: wideShell.artifactRect.w, anchor: wideAnchor, anchorCenter: wideAnchorCenter, composer: wideComposer, composerCenter: wideComposerCenter, tail: wideTail, tailCenter: wideTailCenter, leftInset: wideTailCenter - wideComposer.x, rightInset: wideComposer.x + wideComposer.w - wideTailCenter });
    await screenshot(cdp, '02c-composer-full-row-centered-1440.png');
    await clickM3(cdp, '#annotationComposerCancel');
    await waitShellIdle(cdp, 'cancel clears wide full-row selection');
    await clickHost(cdp, 'button[aria-label="退出全屏"]');
    await waitHost(cdp, 'host right panel leaves fullscreen', (h) => h.rightPanelFullscreen === false && h.artifact && h.artifact.w < 600, 8000);
    await waitFor(async () => { const u = await m6hShellUi(cdp); return u.artifactRect.w < 600; }, 6000, 160, 'shell returns to regular split width');
    await sleep(260);

    const geom1 = await dragPhrase(env.shellCdp, PHRASE1);
    const auto1 = await waitM3(cdp, 'drag opens in-place composer', (u) => Boolean(u.selection && u.selection.status === 'selected' && u.composer && u.composer.hidden === false && u.composer.excerpt.includes(PHRASE1)), 15000);
    await typeComposer(cdp, NOTE1);
    await clickM3(cdp, '#annotationComposerSave');
    const ps1 = await waitParent(cdp, 'first text annotation stored', (st) => st.notes.length === 1 && st.notes[0].status === 'draft');
    const n1 = ps1.notes[0];
    const firstReview = await waitReviewE(cdp, 'permanent rail shows first note', (u) => u.cards.length === 1 && u.cards[0].status === 'draft');
    const firstHost = await waitHost(cdp, 'rail, footer and one connector appear', (h) => Boolean(h.rail && h.rail.width >= 184 && h.footerVisible && h.button && h.button.text === '添加到对话' && !h.button.disabled && h.connectors.length === 1));
    const firstShell = await waitShellUi(cdp, 'one anchor range without old callout', (u) => u.ranges.length === 1 && u.callouts.length === 0);
    check('M6H-4', '在批注态真实拖选并保存文字批注：锚点准确；批注常驻右栏并产生一条跨帧连线；旧 callout 与旧工具条均不存在',
      enteredShell.workbenchMode === 'annotate' && auto1.composer.hidden === false
        && n1.anchor.kind === 'text' && n1.anchor.selector === '#headline' && n1.anchor.textStart === geom1.start && n1.anchor.textEnd === geom1.end
        && firstReview.cards.length === 1 && firstReview.cards[0].id === n1.id && firstReview.addBatchVisible === false
        && firstHost.connectors.length === 1 && firstHost.connectors[0].d && firstHost.connectors[0].d.includes('M') && firstHost.connectors[0].d.includes('L')
        && firstHost.footerHint.includes('1 条可编辑') && firstHost.artifact && Math.abs(firstHost.artifact.right - firstHost.rail.rect.x) <= 2 && Math.abs(firstHost.rail.rect.right - firstHost.stage.right) <= 2
        && firstReview.scrollWidth <= firstReview.clientWidth + 1 && firstReview.cardOverflowRight === 0
        && firstReview.cards[0].background === 'rgb(232, 241, 255)' && firstReview.cards[0].boxShadow.includes('rgb(47, 99, 214)')
        && firstHost.button.background === 'rgb(59, 112, 222)' && firstHost.button.color === 'rgb(255, 255, 255)'
        && firstHost.connectors[0].stroke === '#2f63d6'
        && firstShell.ranges[0].background.includes('59, 112, 222') && firstShell.ranges[0].borderBottomColor === 'rgb(47, 99, 214)'
        && firstHost.layerCount === 0 && firstHost.oldCalloutCount === 0 && firstHost.oldToolbarVisible === false
        && firstShell.callouts.length === 0 && firstShell.oldTriggerCount === 0,
      { anchor: n1.anchor, expected: { start: geom1.start, end: geom1.end }, host: firstHost, review: { cards: firstReview.cards, addBatchVisible: firstReview.addBatchVisible, scrollWidth: firstReview.scrollWidth, clientWidth: firstReview.clientWidth, cardOverflowRight: firstReview.cardOverflowRight }, shell: { ranges: firstShell.ranges, callouts: firstShell.callouts } });
    await screenshot(cdp, '01-first-note-rail-connector-1440.png');
    const firstInline = await waitInline(cdp, 'first saved text note shows a numbered flag on its range', (u) => u.flags.length === 1 && u.flags[0].noteId === n1.id && u.composerHidden);
    const firstRange = firstInline.ranges.find((r) => r.noteId === n1.id);
    check('M6H-I1', '保存文字批注后输入框收起，成果上的文字范围右上缘出现对应编号旗标，旗标位置与锚点精确贴合',
      firstInline.composerHidden === true && firstInline.flags.length === 1
        && firstInline.flags[0].noteId === n1.id && firstInline.flags[0].text === String(n1.number)
        && firstInline.flags[0].status === 'draft' && firstInline.flags[0].background !== 'rgba(0, 0, 0, 0)'
        && flagAttached(firstInline.flags[0], firstRange),
      { flag: firstInline.flags[0], range: firstRange, composerHidden: firstInline.composerHidden });

    // 不切模式直接点 CTA 元素，保存第二条批注。
    const NOTE_ELEMENT = '这个按钮没有说清下一步会发生什么，请把文案改成直接表达动作和结果的短语。';
    const cta = JSON.parse(await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `(() => { const el = document.querySelector('#cta'); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return JSON.stringify({ text: el.innerText, rect: { x: r.left, y: r.top, w: r.width, h: r.height } }); })()`));
    const frameAtCta = JSON.parse(await m3Eval(cdp, `(() => { const r = document.getElementById('artifact').getBoundingClientRect(); return JSON.stringify({ x: r.left, y: r.top }); })()`));
    await clickAt(env.shellCdp, frameAtCta.x + cta.rect.x + cta.rect.w / 2, frameAtCta.y + cta.rect.y + cta.rect.h / 2);
    const autoEl = await waitInline(cdp, 'click element opens composer', (u) => Boolean(u.composer && u.composer.hidden === false && u.selection && u.selection.status === 'selected' && u.composer.label.includes('查看下季度行动') && u.selBoxes.length === 1), 10000);
    const elementAnchor = autoEl.selBoxes.find((b) => b.kind === 'element').rect;
    const composerAttachedToElement = composerAttached(autoEl, elementAnchor);
    const composerNearElement = (() => {
      const comp = autoEl.composer.rect;
      if (autoEl.composerPlacement === 'below') return nearPx(comp.y, elementAnchor.bottom + 10, 2);
      if (autoEl.composerPlacement === 'above') return nearPx(comp.bottom, elementAnchor.y - 10, 2);
      return autoEl.composerPlacement === 'overlay';
    })();
    check('M6H-I2', '在批注态点击元素 CTA：输入框出现在该元素边缘（左缘对齐，优先下方，上方/内收为备选），不再放在右侧批注栏',
      autoEl.composer.hidden === false && autoEl.composerPlacement !== 'floating'
        && autoEl.composer.rect.w > 0 && autoEl.composer.rect.h > 0
        && autoEl.composer.rect.x >= 9 && autoEl.composer.rect.right <= autoEl.composer.artifactRect.right + 1
        && composerAttachedToElement && composerNearElement
        && autoEl.composer.label.includes('查看下季度行动'),
      { placement: autoEl.composerPlacement, composer: autoEl.composer.rect, anchor: elementAnchor, attached: composerAttachedToElement, near: composerNearElement, viewport: autoEl.viewport });
    const ctaChrome = autoEl.composerChrome;
    check('M6H-P1', '元素批注编辑窗不再显示“此元素无文字”：无摘录时隐藏摘录行，仅保留元素标题与输入区',
      ctaChrome.excerptHidden === true && ctaChrome.excerptText === ''
        && !ctaChrome.innerText.includes('此元素无文字'),
      { excerptHidden: ctaChrome.excerptHidden, excerptText: ctaChrome.excerptText, innerText: ctaChrome.innerText.slice(0, 320) });
    check('M6H-P2', '编辑窗收窄至 360px，顶部“批注 · 元素标签”单行显示，短标签完整可见且不换行',
      ctaChrome.width === 360
        && ctaChrome.labelText === '查看下季度行动' && ctaChrome.labelTitle === '查看下季度行动'
        && ctaChrome.labelWhiteSpace === 'nowrap' && ctaChrome.eyebrowWhiteSpace === 'nowrap'
        && ctaChrome.headHeight <= 22 && ctaChrome.eyebrowHeight <= 18
        && ctaChrome.labelScrollWidth <= ctaChrome.labelClientWidth + 1
        && ctaChrome.eyebrowText.replace(/\s+/g, ' ').includes('批注 · 查看下季度行动'),
      { width: ctaChrome.width, headHeight: ctaChrome.headHeight, eyebrowHeight: ctaChrome.eyebrowHeight, labelText: ctaChrome.labelText, labelTitle: ctaChrome.labelTitle, labelScrollWidth: ctaChrome.labelScrollWidth, labelClientWidth: ctaChrome.labelClientWidth, labelWhiteSpace: ctaChrome.labelWhiteSpace, eyebrowWhiteSpace: ctaChrome.eyebrowWhiteSpace, eyebrowText: ctaChrome.eyebrowText });
    check('M6H-P3', '编辑窗下方放置时顶部气泡尾巴向上指向选中元素，尾巴水平中心与选区中心对齐',
      autoEl.composerPlacement === 'below' && tailPointsToAnchor(autoEl, elementAnchor),
      { placement: autoEl.composerPlacement, tail: ctaChrome.tail, tailX: ctaChrome.tailX, anchor: elementAnchor, composer: autoEl.composer.rect });
    await screenshot(cdp, '02a-composer-bubble-1440.png');
    // 上方放置分支：临时降低视口，选择靠下的元素，验证尾巴在底部向下指向选区。
    await clickM3(cdp, '#annotationComposerCancel');
    await waitShellIdle(cdp, 'cancel clears CTA composer selection');
    await setViewport(cdp, 1440, 680);
    const lowerTarget = JSON.parse(await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `(() => { const el = document.querySelector('#metric-note'); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return JSON.stringify({ rect: { x: r.left, y: r.top, w: r.width, h: r.height } }); })()`));
    const frameAtLower = JSON.parse(await m3Eval(cdp, `(() => { const r = document.getElementById('artifact').getBoundingClientRect(); return JSON.stringify({ x: r.left, y: r.top }); })()`));
    await clickAt(env.shellCdp, frameAtLower.x + lowerTarget.rect.x + lowerTarget.rect.w / 2, frameAtLower.y + lowerTarget.rect.y + lowerTarget.rect.h / 2);
    const autoAbove = await waitInline(cdp, 'click lower element opens above composer', (u) => Boolean(u.composer && u.composer.hidden === false && u.composerPlacement === 'above' && u.selBoxes.length === 1 && u.composer.label.includes('来自现有客户的复购增长')), 12000);
    const aboveAnchor = autoAbove.selBoxes.find((b) => b.kind === 'element').rect;
    check('M6H-P4', '编辑窗上方放置时底部气泡尾巴向下指向选中元素，尾巴水平中心跟随选区中心',
      autoAbove.composerPlacement === 'above' && tailPointsToAnchor(autoAbove, aboveAnchor),
      { placement: autoAbove.composerPlacement, tail: autoAbove.composerChrome.tail, tailX: autoAbove.composerChrome.tailX, anchor: aboveAnchor, composer: autoAbove.composer.rect });
    const aboveChrome = autoAbove.composerChrome;
    const aboveLabelFull = '来自现有客户的复购增长，交付周期缩短是主要驱动力。';
    check('M6H-P5', '长元素标签在 360px 编辑窗中仍完整单行显示，顶部标题不换行、不截断',
      aboveChrome.labelText === aboveLabelFull && aboveChrome.labelTitle === aboveLabelFull
        && aboveChrome.labelWhiteSpace === 'nowrap'
        && aboveChrome.headHeight <= 22 && aboveChrome.eyebrowHeight <= 18
        && aboveChrome.labelScrollWidth <= aboveChrome.labelClientWidth + 1
        && aboveChrome.eyebrowText.replace(/\s+/g, ' ').includes('批注 · ' + aboveLabelFull),
      { width: aboveChrome.width, headHeight: aboveChrome.headHeight, eyebrowHeight: aboveChrome.eyebrowHeight, labelText: aboveChrome.labelText, labelTitle: aboveChrome.labelTitle, labelScrollWidth: aboveChrome.labelScrollWidth, labelClientWidth: aboveChrome.labelClientWidth, eyebrowText: aboveChrome.eyebrowText });
    await screenshot(cdp, '02b-composer-bubble-above-1440.png');
    await clickM3(cdp, '#annotationComposerCancel');
    await waitShellIdle(cdp, 'cancel clears above composer selection');
    await setViewport(cdp, 1440, 1000);
    const ctaAgain = JSON.parse(await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `(() => { const el = document.querySelector('#cta'); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return JSON.stringify({ rect: { x: r.left, y: r.top, w: r.width, h: r.height } }); })()`));
    const frameAtCtaAgain = JSON.parse(await m3Eval(cdp, `(() => { const r = document.getElementById('artifact').getBoundingClientRect(); return JSON.stringify({ x: r.left, y: r.top }); })()`));
    await clickAt(env.shellCdp, frameAtCtaAgain.x + ctaAgain.rect.x + ctaAgain.rect.w / 2, frameAtCtaAgain.y + ctaAgain.rect.y + ctaAgain.rect.h / 2);
    await waitInline(cdp, 'CTA composer reopens after above check', (u) => Boolean(u.composer && u.composer.hidden === false && u.composer.label.includes('查看下季度行动') && u.selBoxes.length === 1), 10000);
    await typeComposer(cdp, NOTE_ELEMENT);
    await clickM3(cdp, '#annotationComposerSave');
    const ps2 = await waitParent(cdp, 'second element annotation stored', (st) => st.notes.length === 2 && st.notes.every((n) => n.status === 'draft'));
    const nEl = ps2.notes.find((n) => n.id !== n1.id);
    const secondReview = await waitReviewE(cdp, 'rail lists both notes', (u) => u.cards.length === 2 && u.cards.every((c) => c.status === 'draft'));
    const secondHost = await waitHost(cdp, 'two connectors and footer count', (h) => Boolean(h.connectors.length === 2 && h.button && h.button.text === '添加到对话' && !h.button.disabled));
    const secondShell = await waitShellUi(cdp, 'two ranges without old callouts', (u) => u.ranges.length === 2 && u.callouts.length === 0);
    check('M6H-5', '第二条元素批注与文字批注共存；两条连线分别指向对应锚点，右栏在 ≤4 条时仍为联动态且不显示索引聚焦控件',
      autoEl.composer.hidden === false && nEl.anchor.kind === 'element' && nEl.anchor.selector === '#cta'
        && secondReview.cards.length === 2 && secondReview.controlsHidden === true && secondReview.indexHidden === true && secondReview.indexItems.length === 0
        && secondHost.connectors.length === 2 && new Set(secondHost.connectors.map((c) => c.id)).size === 2
        && secondHost.connectors.every((c) => c.d && c.d.startsWith('M'))
        && secondHost.footerHint.includes('2 条可编辑') && secondShell.ranges.length === 2 && secondShell.callouts.length === 0
        && secondReview.scrollWidth <= secondReview.clientWidth + 1 && secondReview.cardOverflowRight === 0
        && secondReview.cards.find((c) => c.selected).background === 'rgb(232, 241, 255)'
        && secondReview.cards.find((c) => c.selected).boxShadow.includes('rgb(47, 99, 214)')
        && secondShell.ranges.find((r) => r.selected).background.includes('59, 112, 222'),
      { elementAnchor: nEl.anchor, connectors: secondHost.connectors, footer: secondHost.button, footerHint: secondHost.footerHint, review: secondReview });
    await screenshot(cdp, '02-two-notes-rail-connectors-1440.png');
    const secondInline = await waitInline(cdp, 'saved element note shows its numbered flag at the element edge', (u) => u.flags.length === 2 && u.flags.some((f) => f.noteId === nEl.id) && u.composerHidden);
    const elementFlag = secondInline.flags.find((f) => f.noteId === nEl.id);
    const elementFlagRange = secondInline.ranges.find((r) => r.noteId === nEl.id);
    check('M6H-I3', '保存元素批注后输入框收起，右栏新增该批注，元素右上缘出现对应编号旗标；旗标可点击且与元素框贴合',
      secondInline.composerHidden === true && Boolean(elementFlag) && Boolean(elementFlagRange)
        && elementFlag.text === String(nEl.number) && elementFlag.status === 'draft'
        && elementFlag.background !== 'rgba(0, 0, 0, 0)'
        && elementFlagRange.kind === 'element' && flagAttached(elementFlag, elementFlagRange)
        && secondReview.cards.some((c) => c.id === nEl.id && c.number === String(nEl.number)),
      { flag: elementFlag, range: elementFlagRange, composerHidden: secondInline.composerHidden, reviewCard: secondReview.cards.find((c) => c.id === nEl.id) });

    await waitShellIdle(cdp, 'second save clears selection before next note');
    // 再补三条批注，跨过 4 条阈值，验证索引聚焦控件出现。
    const extraNotes = [
      { id: 'lede', selector: '#lede', comment: '这段导语可以再短一些，先交代这份底稿要决定什么。' },
      { id: 'metric-number', selector: '#metric-number', comment: '这个数字应补上统计口径和时间范围。' },
      { id: 'metric-note', selector: '#metric-note', comment: '这里的行动项需要明确负责人和截止时间。' },
    ];
    for (let i = 0; i < extraNotes.length; i += 1) {
      const item = extraNotes[i];
      const target = JSON.parse(await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `(() => { const el = document.querySelector(${JSON.stringify(item.selector)}); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return JSON.stringify({ rect: { x: r.left, y: r.top, w: r.width, h: r.height } }); })()`));
      const frameAt = JSON.parse(await m3Eval(cdp, `(() => { const r = document.getElementById('artifact').getBoundingClientRect(); return JSON.stringify({ x: r.left, y: r.top }); })()`));
      await clickAt(env.shellCdp, frameAt.x + target.rect.x + target.rect.w / 2, frameAt.y + target.rect.y + target.rect.h / 2);
      await waitM3(cdp, 'click extra element opens composer', (u) => Boolean(u.composer && u.composer.hidden === false && u.selection && u.selection.status === 'selected'), 10000);
      await typeComposer(cdp, item.comment);
      await clickM3(cdp, '#annotationComposerSave');
      const expectedCount = 3 + i;
      await waitParent(cdp, 'extra annotation ' + (i + 1) + ' stored', (st) => st.notes.length === expectedCount && st.notes.every((n) => n.status === 'draft'));
      await waitReviewE(cdp, 'rail lists ' + expectedCount + ' notes', (u) => u.cards.length === expectedCount);
    }
    const fiveParent = await waitParent(cdp, 'five annotations stored', (st) => st.notes.length === 5 && st.notes.every((n) => n.status === 'draft'));
    const fiveReview = await waitReviewE(cdp, 'index focus controls appear at five notes', (u) => u.cards.length === 5 && u.controlsHidden === false && u.indexHidden === false && u.indexItems.length === 5 && u.modeButtons.some((b) => b.mode === 'linked' && b.pressed === 'true'));
    const fiveHost = await waitHost(cdp, 'five connectors and rail index', (h) => Boolean(h.connectors.length === 5 && h.button && h.button.text === '添加到对话' && !h.button.disabled && h.footerHint.includes('5 条可编辑')));
    check('M6H-6', '超过 4 条后索引聚焦控件出现：五条批注全部常驻右栏、五条连线、页脚常驻，索引只显示编号，卡片无横向裁切',
      fiveParent.notes.length === 5 && fiveReview.indexItems.length === 5 && fiveReview.indexItems.every((it) => /^\d+$/.test(it.text))
        && fiveReview.scrollWidth <= fiveReview.clientWidth + 1 && fiveReview.cardOverflowRight === 0
        && fiveReview.modeButtons.length === 2 && fiveHost.connectors.length === 5
        && new Set(fiveHost.connectors.map((c) => c.id)).size === 5
        && fiveHost.footerHint.includes('5 条可编辑')
        && fiveReview.summaryChips.length > 0
        && fiveReview.summaryChips.every((c) => c.dot === c.color && c.dotRadius === '50%'),
      { review: { controlsHidden: fiveReview.controlsHidden, indexHidden: fiveReview.indexHidden, indexItems: fiveReview.indexItems, modeButtons: fiveReview.modeButtons, summaryChips: fiveReview.summaryChips }, connectors: fiveHost.connectors, footer: fiveHost.button, footerHint: fiveHost.footerHint });
    await screenshot(cdp, '03-five-notes-index-controls-1440.png');

    // 10 条压力验证：在 5 条基线上再经真实 UI 添加 5 条（元素 + 文字），验证索引/卡片/连线与右栏独立滚动，随后删除回到 5 条基线。
    const knownIds = new Set(fiveParent.notes.map((n) => n.id));
    const tenExtras = [
      { kind: 'element', selector: '#metric', offset: { x: 12, y: -12 }, comment: '这张指标卡需要把口径和时间范围放在同一层级。' },
      { kind: 'text', selector: '#lede', phrase: '下一季度', comment: '这一句要把投入对象说清楚。' },
      { kind: 'text', selector: '#lede', phrase: '这不是一份只汇报数字的材料', comment: '开头的定性可以更直接。' },
      { kind: 'text', selector: '#metric-note', phrase: '交付周期', comment: '这个归因需要有数据支撑。' },
      { kind: 'text', selector: '#metric-note', phrase: '来自现有客户的复购增长', comment: '老客复购的口径需要注明。' },
    ];
    const tenAddedIds = [];
    for (let i = 0; i < tenExtras.length; i += 1) {
      const item = tenExtras[i];
      if (item.kind === 'element') {
        const target = JSON.parse(await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `(() => { const el = document.querySelector(${JSON.stringify(item.selector)}); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return JSON.stringify({ rect: { x: r.left, y: r.top, w: r.width, h: r.height } }); })()`));
        const frameAt = JSON.parse(await m3Eval(cdp, `(() => { const r = document.getElementById('artifact').getBoundingClientRect(); return JSON.stringify({ x: r.left, y: r.top }); })()`));
        const offset = item.offset || { x: 0, y: 0 };
        await clickAt(env.shellCdp, frameAt.x + target.rect.x + target.rect.w / 2 + offset.x, frameAt.y + target.rect.y + target.rect.h / 2 + offset.y);
        await waitM3(cdp, 'ten-note element opens composer', (u) => Boolean(u.composer && u.composer.hidden === false && u.selection && u.selection.status === 'selected'), 10000);
      } else {
        await dragPhrase(env.shellCdp, item.phrase, item.selector);
        await waitM3(cdp, 'ten-note text drag opens composer', (u) => Boolean(u.composer && u.composer.hidden === false && u.selection && u.selection.status === 'selected'), 10000);
      }
      await typeComposer(cdp, item.comment);
      await clickM3(cdp, '#annotationComposerSave');
      const expectedCount = 6 + i;
      const tempParent = await waitParent(cdp, 'ten-note extra ' + (i + 1) + ' stored', (st) => st.notes.length === expectedCount && st.notes.every((n) => n.status === 'draft'));
      const added = tempParent.notes.find((n) => !knownIds.has(n.id));
      if (!added) throw new Error('ten-note extra id not found: ' + JSON.stringify(tempParent.notes.map((n) => n.id)));
      knownIds.add(added.id); tenAddedIds.push(added.id);
      await waitReviewE(cdp, 'rail lists ' + expectedCount + ' ten-note stress notes', (u) => u.cards.length === expectedCount);
    }
    const tenParent = await waitParent(cdp, 'ten annotations stored', (st) => st.notes.length === 10 && st.notes.every((n) => n.status === 'draft'));
    const tenReview = await waitReviewE(cdp, 'ten cards and ten index items', (u) => u.cards.length === 10 && u.indexItems.length === 10 && u.controlsHidden === false && u.indexHidden === false && u.modeButtons.some((b) => b.mode === 'linked' && b.pressed === 'true'));
    const tenHost = await waitHost(cdp, 'ten-note rail and connectors', (h) => Boolean(h.connectors.length > 0 && h.connectors.length <= 10 && h.button && h.button.text === '添加到对话' && !h.button.disabled && h.footerHint.includes('10 条可编辑')));
    const tenShell = await waitShellUi(cdp, 'ten anchors in shared canvas', (u) => u.ranges.length === 10);
    check('M6H-17', '10 条批注仍为联动双窗：索引 10 项、卡片 10 张全部常驻右栏、右栏独立滚动无横向裁切，10 个画布锚点与可见连线对应',
      tenParent.notes.length === 10 && tenReview.cards.length === 10 && tenReview.indexItems.length === 10
        && tenReview.indexItems.every((it) => /^\d+$/.test(it.text))
        && tenReview.cardOverflowRight === 0 && tenReview.scrollWidth <= tenReview.clientWidth + 1
        && tenReview.railList && tenReview.railList.scrollHeight > tenReview.railList.clientHeight
        && tenShell.ranges.length === 10
        && tenHost.connectors.length > 0 && tenHost.connectors.length <= 10
        && new Set(tenHost.connectors.map((c) => c.id)).size === tenHost.connectors.length
        && tenHost.connectors.every((c) => c.d && c.d.startsWith('M') && c.d.includes('L'))
        && tenHost.footerHint.includes('10 条可编辑')
        && tenReview.summaryChips.length > 0 && tenReview.summaryChips.every((c) => c.dot === c.color && c.dotRadius === '50%'),
      { count: tenParent.notes.length, cards: tenReview.cards.length, indexItems: tenReview.indexItems, railList: tenReview.railList, documentScroll: tenReview.documentScroll, connectors: tenHost.connectors, shellRanges: tenShell.ranges.length, footerHint: tenHost.footerHint });
    await screenshot(cdp, '03c-ten-notes-linked-1440.png');

    // 删除新增的 5 条压力批注，恢复后续 M6H-8 所需的 5 条基线。
    for (let i = 0; i < tenAddedIds.length; i += 1) {
      await openNoteMenu(cdp, tenAddedIds[i]);
      await clickReviewControl(cdp, `[data-action="delete-note"][data-note-id="${tenAddedIds[i]}"]`);
      const expected = 9 - i;
      await waitParent(cdp, 'ten-note cleanup ' + expected + ' notes left', (st) => st.notes.length === expected && st.notes.every((n) => n.status === 'draft'));
      await waitReviewE(cdp, 'rail restores ' + expected + ' notes', (u) => u.cards.length === expected && u.indexItems.length === expected);
    }
    const restoredFive = await waitParent(cdp, 'baseline five annotations restored', (st) => st.notes.length === 5 && st.notes.every((n) => n.status === 'draft') && st.batches.length === 0);
    if (restoredFive.notes.length !== 5) throw new Error('ten-note cleanup did not restore five notes');

    // 索引聚焦：切到 focus 只显示一张卡，点索引另一项后卡片与连线选中态同步。
    await clickReviewControl(cdp, '[data-action="set-rail-mode"][data-mode="focus"]');
    const focusUi = await waitReviewE(cdp, 'focus mode shows one card', (u) => u.modeButtons.some((b) => b.mode === 'focus' && b.pressed === 'true') && u.cards.length === 1);
    const focusedId = focusUi.cards[0].id;
    const other = focusUi.indexItems.find((it) => it.noteId !== focusedId);
    if (!other) throw new Error('no second index item to focus: ' + JSON.stringify(focusUi));
    await clickReviewControl(cdp, `[data-action="focus-index"][data-note-id="${other.noteId}"]`);
    const focusUi2 = await waitReviewE(cdp, 'focus index switches selected card', (u) => u.cards.length === 1 && u.cards[0].id === other.noteId && u.indexItems.some((it) => it.noteId === other.noteId && it.selected));
    const focusHost = await waitHost(cdp, 'focused connector selected', (h) => h.connectors.some((c) => c.id === other.noteId && c.selected === 'true') && h.connectors.filter((c) => c.selected === 'true').length === 1);
    const focusShell = await waitShellUi(cdp, 'focused anchor highlighted', (u) => u.ranges.some((r) => r.selected));
    check('M6H-7', '索引聚焦可切换：focus 态仅显示一张批注卡，点索引另一项后卡片、连线选中态与画布锚点高亮同步',
      focusUi.cards.length === 1 && focusUi2.cards[0].id === other.noteId && focusUi2.indexItems.some((it) => it.selected && it.noteId === other.noteId)
        && focusHost.connectors.filter((c) => c.selected === 'true').length === 1 && focusHost.connectors.find((c) => c.id === other.noteId).selected === 'true'
        && focusHost.connectors.find((c) => c.id === other.noteId).width === '1.9'
        && focusShell.ranges.some((r) => r.selected),
      { focusId: focusedId, switchedTo: other.noteId, cards: focusUi2.cards, indexItems: focusUi2.indexItems, connectors: focusHost.connectors, ranges: focusShell.ranges });
    await screenshot(cdp, '04-index-focus-selected-connector-1440.png');

    // 回到联动双窗。
    await clickReviewControl(cdp, '[data-action="set-rail-mode"][data-mode="linked"]');
    await waitReviewE(cdp, 'linked mode restores all cards', (u) => u.modeButtons.some((b) => b.mode === 'linked' && b.pressed === 'true') && u.cards.length === 5);

    // 页脚唯一主操作首次「添加到对话」：只追加输入框、不发送。
    await clickHost(cdp, '[data-m6h-add-batch="true"]');
    const insertedParent = await waitParent(cdp, 'footer adds five notes without sending', (st) => st.batches.length === 1 && st.batches[0].status === 'inserted' && st.notes.length === 5 && st.notes.every((n) => n.status === 'inserted'), 15000);
    const batch0 = insertedParent.batches[0];
    const insertedInfo = await waitFor(async () => { const i = await mainInputInfo(cdp); const c = i.candidates.find((x) => x.marked); return c && c.text.includes(batch0.message) ? i : null; }, 8000, 160, 'natural batch appended to real main input');
    const markedInserted = insertedInfo.candidates.find((c) => c.marked);
    const insertedHost = await waitHost(cdp, 'footer becomes update after insertion', (h) => Boolean(h.button && h.button.text === '更新到对话' && !h.button.disabled));
    const insertedReview = await waitReviewE(cdp, 'rail reflects inserted status', (u) => u.cards.length === 5 && u.cards.every((c) => c.status === 'inserted'));
    check('M6H-8', '页脚「添加到对话」把五条批注作为自然语言追加到真实主窗输入框并保留已有草稿；不自动发送；按钮转为「更新到对话」',
      markedInserted.text.startsWith(SENTINEL) && markedInserted.text.slice(SENTINEL.length).replace(/^\n+/, '') === batch0.message
        && insertedInfo.flows.length === flowBaseline && insertedHost.button.text === '更新到对话'
        && batch0.noteIds.length === 5 && compactText(batch0.message).includes(compactText(NOTE1)) && compactText(batch0.message).includes(compactText(NOTE_ELEMENT)) && compactText(batch0.message).includes(compactText(extraNotes[2].comment))
        && batch0.message.includes('\n') && !batch0.message.includes('[[M5D_BATCH') && !batch0.message.includes('noteId') && !batch0.message.includes('baseRevision')
        && insertedReview.cards.every((c) => c.status === 'inserted')
        && insertedReview.summaryChips.length > 0
        && insertedReview.summaryChips.every((c) => c.dot === c.color && c.dotRadius === '50%'),
      { batchChunk: batch0.message.slice(0, 260), noteCount: batch0.noteIds.length, inputTail: markedInserted.text.slice(SENTINEL.length), flows: insertedInfo.flows.length, footer: insertedHost.button, review: insertedReview.cards, summaryChips: insertedReview.summaryChips });
    await screenshot(cdp, '05-inserted-update-footer-1440.png');

    // 修改已入框批注：仍为已入框但出现差异，需要显式更新。
    const NOTE1_EDITED = '标题开头的结论应直接点明本季度最值得强调的增长判断，删去绕弯的铺垫。';
    const NOTE1_EDITED_2 = '标题开头请直接给出增长结论，不要先铺背景。';
    await openNoteMenu(cdp, n1.id);
    await clickReviewControl(cdp, `[data-action="edit-note"][data-note-id="${n1.id}"]`);
    await waitFor(async () => { const u = await m6hReviewUi(cdp); return u.editor && u.editingId === n1.id; }, 6000, 150, 'edit form opens for inserted note');
    await setReviewTextarea(cdp, NOTE1_EDITED);
    await clickReviewControl(cdp, '[data-action="save-edit"]');
    const editedParent = await waitParent(cdp, 'inserted note comment edited in place', (st) => st.notes.some((n) => n.id === n1.id && n.comment === NOTE1_EDITED && n.status === 'inserted') && st.batches[0].status === 'inserted', 12000);
    const beforeUpdateInput = await mainInputInfo(cdp);
    const beforeUpdateText = beforeUpdateInput.candidates.find((c) => c.marked).text;
    const editedHost = await waitHost(cdp, 'footer still offers explicit update', (h) => Boolean(h.button && h.button.text === '更新到对话' && !h.button.disabled));
    check('M6H-9', '已入框但未发送的批注仍可编辑；保存修改后状态仍为已入框，输入框与聊天流保持原样，页脚主按钮为显式「更新到对话」',
      editedParent.notes.find((n) => n.id === n1.id).status === 'inserted' && editedHost.button.text === '更新到对话'
        && beforeUpdateText.includes(batch0.message) && beforeUpdateInput.flows.length === flowBaseline,
      { notes: editedParent.notes.map((n) => ({ id: n.id, status: n.status })), footer: editedHost.button, inputStillOld: beforeUpdateText.includes(batch0.message), flows: beforeUpdateInput.flows.length });

    // 显式更新：原地替换已入框批次，其他草稿与相邻文字保持不动。
    await clickHost(cdp, '[data-m6h-add-batch="true"]');
    const updatedParent = await waitParent(cdp, 'explicit update replaces batch message with edited comment', (st) => st.batches.length === 1 && st.batches[0].status === 'inserted' && compactText(st.batches[0].message).includes(compactText(NOTE1_EDITED)) && !compactText(st.batches[0].message).includes(compactText(NOTE1)), 15000);
    const batch1 = updatedParent.batches[0];
    const updatedInfo = await waitFor(async () => { const i = await mainInputInfo(cdp); const c = i.candidates.find((x) => x.marked); return c && c.text.includes(batch1.message) ? i : null; }, 8000, 160, 'updated natural batch present in real main input');
    const markedUpdated = updatedInfo.candidates.find((c) => c.marked);
    const updatedTail = markedUpdated.text.slice(SENTINEL.length);
    check('M6H-10', '「更新到对话」只在原位置替换这一批，已有草稿与批次外文字保留；更新后的自然消息含新批注不含旧文字，不发送、不追加重复批次',
      updatedParent.batches.length === 1 && updatedParent.notes.every((n) => n.status === 'inserted')
        && compactText(batch1.message).includes(compactText(NOTE1_EDITED)) && !compactText(batch1.message).includes(compactText(NOTE1))
        && markedUpdated.text.startsWith(SENTINEL) && updatedTail.replace(/^\n+/, '') === batch1.message
        && (markedUpdated.text.match(/关于《/g) || []).length === 1
        && updatedInfo.flows.length === flowBaseline,
      { batchChunk: batch1.message.slice(0, 260), inputTail: updatedTail.slice(0, 260), sentinelPreserved: markedUpdated.text.startsWith(SENTINEL), batchHeaderCount: (markedUpdated.text.match(/关于《/g) || []).length, flows: updatedInfo.flows.length });
    await screenshot(cdp, '06-updated-in-place-1440.png');

    // 再次修改评论文本，然后在真实主窗批次末尾手动键入 → 下一轮更新必须冻结且绝不覆盖。
    await openNoteMenu(cdp, n1.id);
    await clickReviewControl(cdp, `[data-action="edit-note"][data-note-id="${n1.id}"]`);
    await waitFor(async () => { const u = await m6hReviewUi(cdp); return u.editor && u.editingId === n1.id; }, 6000, 150, 'edit form opens again for inserted note');
    await setReviewTextarea(cdp, NOTE1_EDITED_2);
    await clickReviewControl(cdp, '[data-action="save-edit"]');
    await waitParent(cdp, 'inserted note edited again before manual input change', (st) => st.notes.some((n) => n.id === n1.id && n.comment === NOTE1_EDITED_2 && n.status === 'inserted') && st.batches[0].status === 'inserted', 12000);
    const focusManual = await focusMainInput(cdp);
    if (!focusManual.ok) throw new Error('cannot focus main input for manual edit');
    const MANUAL_MARK = '【M6h 用户手动追加】';
    await insertText(cdp, MANUAL_MARK);
    const manualInfo = await waitFor(async () => { const i = await mainInputInfo(cdp); const c = i.candidates.find((x) => x.marked); return c && c.text.includes(batch1.message + MANUAL_MARK) ? i : null; }, 6000, 160, 'manual appended marker in real main input');
    const manualText = manualInfo.candidates.find((c) => c.marked).text;
    evidence.manualEdit = { before: markedUpdated.text, after: manualText, mark: MANUAL_MARK };
    await clickHost(cdp, '[data-m6h-add-batch="true"]');
    const frozenParent = await waitParent(cdp, 'manual edit freezes batch and notes instead of overwriting', (st) => st.batches[0].status === 'frozen' && st.notes.every((n) => n.status === 'frozen'), 15000);
    const frozenInput = await mainInputInfo(cdp);
    const frozenText = frozenInput.candidates.find((c) => c.marked).text;
    const frozenHost = await waitHost(cdp, 'footer shows frozen disabled state', (h) => Boolean(h.button && h.button.text === '已冻结' && h.button.disabled === true && h.footerHint.includes('5 条批注已发送')));
    const frozenReview = await waitFor(async () => { const u = await m6hReviewUi(cdp); return u.cards.length === 5 && u.cards.every((c) => c.status === 'frozen') ? u : null; }, 12000, 160, 'rail cards reflect frozen');
    check('M6H-11', '已入框批次被用户在真实输入框末尾手动追加后，点击「更新到对话」触发 manual-edit：整批与全部批注冻结只读，输入框逐字保持用户手动版本且不被新评论覆盖，不发送',
      frozenParent.batches[0].status === 'frozen' && frozenParent.notes.every((n) => n.status === 'frozen')
        && frozenText === manualText && frozenText.includes(batch1.message + MANUAL_MARK) && !frozenText.includes(NOTE1_EDITED_2)
        && frozenInput.flows.length === flowBaseline
        && frozenReview.cards.every((c) => !c.actions.includes('edit-note') && !c.actions.includes('delete-note') && !c.actions.includes('toggle-include'))
        && frozenHost.button.text === '已冻结' && frozenHost.button.disabled === true,
      { batchStatus: frozenParent.batches[0].status, inputUnchanged: frozenText === manualText, flows: frozenInput.flows.length, footer: frozenHost.button, footerHint: frozenHost.footerHint, cards: frozenReview.cards, expectedNewComment: NOTE1_EDITED_2 });
    await screenshot(cdp, '07-manual-edit-frozen-1440.png');

    // 收尾：不写回成果、无未捕获异常、界面仍是一张案台一套批注 UI。
    const finalState = await parentState(cdp);
    const finalHost = await hostUi(cdp);
    const finalShell = await m6hShellUi(cdp);
    const exceptions = [...cdp.exceptions, ...(env.shellCdp ? env.shellCdp.exceptions : []), ...(env.reviewCdp ? env.reviewCdp.exceptions : [])].slice(-16);
    check('M6H-12', '整条流程不写回成果：入口 HTML、CSS、JS 字节和权限保持原样，没有触发 writeback 凭据',
      readEntryBytes().equals(Buffer.from(FIXTURE_HTML)) && readStyleBytes().equals(baseStyle) && readScriptBytes().equals(baseScript) && entryMode() === baseMode
        && finalState.writeback && !finalState.writeback.last,
      { entryUnchanged: readEntryBytes().equals(Buffer.from(FIXTURE_HTML)), styleUnchanged: readStyleBytes().equals(baseStyle), scriptUnchanged: readScriptBytes().equals(baseScript), modeUnchanged: entryMode() === baseMode, writeback: finalState.writeback });
    check('M6H-13', '整个隔离真机流程无未捕获页面异常；最终仍只有一张共享案台、常驻右栏与页脚，旧 callout/工具条不存在，冻结卡片与连线状态一致',
      exceptions.length === 0 && finalHost.rootCount === 1 && finalHost.layerCount === 0 && finalHost.oldCalloutCount === 0 && finalHost.oldToolbarVisible === false
        && finalHost.rail && finalHost.rail.width >= 184 && finalHost.footerVisible && finalHost.connectors.length >= 4 && finalHost.connectors.every((c) => c.d && c.d.includes('L'))
        && finalShell.callouts.length === 0 && finalShell.ranges.length === 5 && frozenReview.cards.length === 5
        && finalHost.button.text === '已冻结' && finalHost.button.disabled === true,
      { exceptions, host: finalHost, shell: { ranges: finalShell.ranges, callouts: finalShell.callouts }, cards: frozenReview.cards });

    // 桌面 1024px：宿主右栏仅 343px，成果与批注栏上下堆叠（成果约 343px 可用），对话输入与页脚仍在视口内。
    await setViewport(cdp, 1024, 1000);
    await waitHost(cdp, '1024px stacked layout settles', (h) => h.layout === 'stacked' && Boolean(h.artifact && h.artifact.w >= 300) && Boolean(h.rail && h.rail.width >= 300));
    const desktop1024 = await narrowUi(cdp);
    const review1024 = await m6hReviewUi(cdp);
    const shell1024 = await m6hShellUi(cdp);
    evidence.desktop1024 = { ui: desktop1024, review: review1024, shell: shell1024 };
    check('M6H-18', '1024px：右栏窄于 520px 时成果与批注栏上下堆叠，成果约 343px 可用、保留 5 条冻结批注与跨帧连线，无横向溢出，对话输入与页脚在视口内',
      desktop1024.noHorizontalOverflow && desktop1024.host.rootCount === 1 && desktop1024.host.footerVisible
        && desktop1024.artifactInViewport && desktop1024.railInViewport && desktop1024.footerInViewport
        && desktop1024.conversationInputVisible
        && desktop1024.host.layout === 'stacked'
        && desktop1024.host.stage && desktop1024.host.artifact && desktop1024.host.rail
        && desktop1024.host.artifact.w >= 300 && desktop1024.host.artifact.w <= desktop1024.host.stage.w + 1
        && Math.abs(desktop1024.host.rail.width - desktop1024.host.stage.w) <= 2
        && Math.abs(desktop1024.host.artifact.bottom - desktop1024.host.rail.rect.y) <= 2
        && desktop1024.host.rail.rect.x <= desktop1024.host.stage.x + 2
        && Math.abs(desktop1024.host.rail.rect.bottom - desktop1024.host.stage.bottom) <= 2
        && desktop1024.host.connectors.length >= 1 && desktop1024.host.connectorSvg
        && review1024.cards.length === 5 && review1024.cards.every((c) => c.status === 'frozen')
        && review1024.cardOverflowRight === 0 && review1024.scrollWidth <= review1024.clientWidth + 1
        && shell1024.ranges.length >= 4 && shell1024.ranges.length <= 5 && shell1024.callouts.length === 0,
      { viewport: desktop1024.host.viewport, layout: desktop1024.host.layout, stage: desktop1024.host.stage, artifact: desktop1024.host.artifact, rail: desktop1024.host.rail, connectors: desktop1024.host.connectors, input: desktop1024.input, inputHit: desktop1024.inputHit, conversationInputVisible: desktop1024.conversationInputVisible, review: { cards: review1024.cards.length, overflow: review1024.cardOverflowRight, scrollWidth: review1024.scrollWidth, clientWidth: review1024.clientWidth }, ranges: shell1024.ranges.length });
    await screenshot(cdp, '09-1024-desktop.png');
    await setViewport(cdp, 1440, 1000);
    await sleep(700);

    // 真实宿主深浅主题：沿用宿主公开的 body[data-ds-dark-theme] 属性切换，检查插件两壳同步与实际计算色变化。
    const beforeDarkReview = await m6hReviewUi(cdp);
    await cdp.roomEval(`document.body.setAttribute('data-ds-dark-theme', '')`);
    const darkTheme = await waitTheme(cdp, 'dark');
    await sleep(300);
    const darkHost = await hostUi(cdp);
    const darkReview = await m6hReviewUi(cdp);
    const darkShell = await m6hShellUi(cdp);
    const darkUi = await narrowUi(cdp);
    check('M6H-19', '宿主切到深色后：m3 工作台、批注评审壳与 m2 根主题同步为 dark，卡片/工具条实际背景随主题改变，5 条冻结批注与对话输入仍可用',
      darkTheme.host.bodyDark === true && darkTheme.host.rootTheme === 'dark'
        && darkTheme.shell.workbenchTheme === 'dark' && darkTheme.shell.htmlTheme === 'dark' && darkTheme.shell.colorScheme === 'dark'
        && darkTheme.review.shellTheme === 'dark' && darkTheme.review.htmlTheme === 'dark' && darkTheme.review.colorScheme === 'dark'
        && darkTheme.shell.workbenchBg !== lightTheme.shell.workbenchBg
        && darkTheme.review.bodyBg !== lightTheme.review.bodyBg
        && darkReview.cards.length === 5 && darkReview.cards.every((c) => c.status === 'frozen')
        && darkReview.cards[0].background !== beforeDarkReview.cards[0].background
        && darkReview.summaryChips.length > 0 && darkReview.summaryChips.every((c) => c.dot === c.color && c.dotRadius === '50%')
        && darkShell.ranges.length === 5
        && darkHost.rootCount === 1 && darkHost.footerVisible && darkHost.rail && darkHost.rail.width >= 184
        && darkUi.conversationInputVisible && darkUi.noHorizontalOverflow
        && darkHost.artifact && darkHost.artifact.w >= 240,
      { theme: darkTheme, beforeCardBg: beforeDarkReview.cards[0].background, cards: darkReview.cards.map((c) => ({ id: c.id, status: c.status, background: c.background })), summaryChips: darkReview.summaryChips, host: { rail: darkHost.rail, artifact: darkHost.artifact, footer: darkHost.button }, input: darkUi.input, conversationInputVisible: darkUi.conversationInputVisible });
    await screenshot(cdp, '10-dark-1440.png');
    await cdp.roomEval(`document.body.removeAttribute('data-ds-dark-theme')`);
    const restoredLight = await waitTheme(cdp, 'light');
    evidence.darkTheme = { dark: darkTheme, initial: initialThemeName, lightBaseline: lightTheme, restoredLight, beforeCardBg: beforeDarkReview.cards[0].background };

    // 窄屏：真实宿主窗口缩小后，批注栏、成果与页脚仍在视口内。
    // 900/768 下宿主保留主对话区；560 下 DSH 宿主自动将右栏全屏，主对话区被覆盖（宿主行为，记录为边界）。
    evidence.narrow = {};
    evidence.narrowLimitations = [];
    for (const [width, id] of [[900, 'M6H-14'], [768, 'M6H-15'], [560, 'M6H-16']]) {
      await setViewport(cdp, width, 1000);
      const expectedLayout = width === 560 ? 'split' : 'stacked';
      await waitHost(cdp, `${width}px layout settles`, (h) => h.layout === expectedLayout && Boolean(h.stage && h.artifact && h.rail)
        && (expectedLayout === 'stacked'
          ? h.artifact.w >= 280 && Math.abs(h.rail.width - h.stage.w) <= 2
          : h.artifact.w >= 180 && Math.abs(h.rail.rect.x - h.artifact.right) <= 2));
      const narrow = await narrowUi(cdp);
      evidence.narrow[String(width)] = narrow;
      const expectedChat = width > 560;
      const chatOk = expectedChat ? narrow.conversationInputVisible : (narrow.host.rightPanelFullscreen && !narrow.conversationInputVisible);
      const layoutOk = narrow.host.layout === expectedLayout && (expectedLayout === 'split'
        ? Math.abs(narrow.host.rail.rect.x - narrow.host.artifact.right) <= 2
        : narrow.host.artifact.w >= 280 && narrow.host.rail.rect.x <= narrow.host.stage.x + 2
          && Math.abs(narrow.host.rail.width - narrow.host.stage.w) <= 2
          && Math.abs(narrow.host.artifact.bottom - narrow.host.rail.rect.y) <= 2);
      if (width === 560) evidence.narrowLimitations.push('560px：DSH 宿主自动将右栏以 fullscreen 呈现并覆盖主对话区，未实现设计稿的“成果在上、对话固定底部”；插件无法控制宿主主栏布局。');
      check(id, width === 560
        ? '560px 窄屏（宿主全屏右栏边界）：宿主自动全屏右栏并覆盖主对话区；批注台保持左右分栏、满宽可用、页脚与批注栏均在视口内且无横向溢出'
        : `${width}px 窄屏：右栏窄于 520px 时成果与批注栏上下堆叠（成果≥280px），页脚不被挤出、对话输入仍可见且无横向溢出`,
        narrow.noHorizontalOverflow && narrow.host.rootCount === 1 && narrow.host.footerVisible
          && narrow.artifactInViewport && narrow.railInViewport && narrow.footerInViewport
          && chatOk && layoutOk && narrow.host.rail && narrow.host.rail.width >= 184,
        { width, host: narrow.host, layout: narrow.host.layout, input: narrow.input, inputHit: narrow.inputHit, conversationInputVisible: narrow.conversationInputVisible, footerInViewport: narrow.footerInViewport, artifactInViewport: narrow.artifactInViewport, railInViewport: narrow.railInViewport, noHorizontalOverflow: narrow.noHorizontalOverflow });
      await screenshot(cdp, `08-narrow-${width}.png`);
    }
    await setViewport(cdp, 1440, 1000);
    await sleep(500);
    if (initialThemeName === 'dark') {
      await cdp.roomEval(initialDarkAttr === null ? `document.body.removeAttribute('data-ds-dark-theme')` : `document.body.setAttribute('data-ds-dark-theme', ${JSON.stringify(initialDarkAttr)})`);
      await waitTheme(cdp, 'dark');
    }
    evidence.theme = { initial: initialThemeName, lightBaseline: lightTheme };
    evidence.final = { parent: briefState(finalState), host: finalHost, shell: finalShell, review: frozenReview };
    evidence.checks = checks; evidence.finishedAt = new Date().toISOString();
    evidence.ok = checks.length > 0 && checks.every((c) => c.pass);
    writeFileSync(join(OUT, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
    const passed = checks.filter((c) => c.pass).length;
    log(`\n${evidence.ok ? '✅' : '❌'} M6h live checks: ${passed}/${checks.length}`);
    if (!evidence.ok) process.exitCode = 1;
  } catch (error) {
    evidence.error = String(error && error.stack || error);
    try { await screenshot(chrome.cdp, '99-failure-1440.png'); } catch { /* ignore */ }
    try { evidence.failure = { shell: await m3Ui(chrome.cdp), shellM6h: await m6hShellUi(chrome.cdp), host: await hostUi(chrome.cdp), debug: await shellDebug(chrome.cdp), layer: await layerInfo(chrome.cdp), review: await m6hReviewUi(chrome.cdp), parent: briefState(await parentState(chrome.cdp)) }; } catch { /* ignore */ }
    evidence.checks = checks; evidence.finishedAt = new Date().toISOString(); evidence.ok = false;
    try { writeFileSync(join(OUT, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n'); } catch { /* ignore */ }
    console.error('M6h live harness failed:', error);
    process.exitCode = 1;
  } finally {
    try { chrome?.cdp?.close(); chrome?.child?.kill('SIGTERM'); } catch { /* ignore */ }
    try { env.shellCdp?.close(); env.reviewCdp?.close(); } catch { /* ignore */ }
    try { dsh?.child?.kill('SIGTERM'); } catch { /* ignore */ }
    if (!KEEP) { await sleep(600); try { rmSync(env.runRoot, { recursive: true, force: true }); } catch { /* ignore */ } }
    else log('kept run root: ' + env.runRoot);
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
