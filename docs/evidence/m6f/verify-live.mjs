#!/usr/bin/env node
// M6f 隔离真机验收：批注只追加到主窗输入框、不自动发送；批次级唯一「添加到对话」入口移入控制簇；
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
const OUT = process.env.M6F_OUT || join(HERE, 'out');
const KEEP = process.argv.includes('--keep');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const checks = [];
const evidence = { startedAt: new Date().toISOString(), suite: 'dsh-workbench M6f 隔离真机验收（仅入框 + 控制簇入口 + 文字范围 callout）', ok: false };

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


// ── M6f helpers ───────────────────────────────────────────────────────────────
const NOTE1 = '标题开头的结论应该再明确一些，让读者一眼就知道这一季度真正要强调的增长判断，而不是读完标题后才慢慢理解。';
const NOTE2 = '这半句建议压缩为具体动作，避免抽象表述占用标题最醒目的位置。';
const PHRASE1 = '季度增长复盘';
const PHRASE2 = '增长复盘：把有效';
const SENTINEL = '【M6f 隔离真机：用户已有草稿】';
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
      ranges: [...document.querySelectorAll('#annotationRanges .annotation-range')].map((el) => ({ status: el.dataset.status || '', selected: el.classList.contains('is-selected'), rect: rect(el) })),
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
  try { await waitFor(async () => { last = await reviewUiE(cdp); return last.ready && predicate(last); }, timeoutMs, 160, label); }
  catch (error) { throw new Error(error.message + ' last=' + String(JSON.stringify(last)).slice(0, 1600)); }
  return last;
}

async function phraseGeometry(cdp, phrase) {
  const artifact = JSON.parse(await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `(() => {
    const el = document.querySelector('#headline');
    if (!el) return JSON.stringify({ ok: false, reason: 'headline missing' });
    el.scrollIntoView({ block: 'center' });
    const text = el.textContent || '';
    const start = text.indexOf(${JSON.stringify(phrase)});
    if (start < 0) return JSON.stringify({ ok: false, reason: 'phrase not in headline' });
    const node = el.firstChild;
    if (!node || node.nodeType !== 3) return JSON.stringify({ ok: false, reason: 'headline text node missing' });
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
  return text.length > 32 ? text.slice(0, 31) + '…' : text;
}

async function dragPhrase(cdp, phrase) {
  const g = await phraseGeometry(cdp, phrase);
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
    window.__m6fTrace = [];
    const rec = (kind, el) => window.__m6fTrace.push({ t: Date.now(), kind, id: el && el.id || '', cls: el && typeof el.className === 'string' ? el.className : '', hidden: el && el.hidden, placement: el && el.dataset ? el.dataset.placement || '' : '', text: (el && (el.innerText || '').slice(0, 50)) || '' });
    const ac = document.getElementById('annotationComposer');
    const sb = document.getElementById('selectionBar');
    if (ac && !ac.__m6fObs) { ac.__m6fObs = true; new MutationObserver(() => rec('composer-mut', ac)).observe(ac, { attributes: true, attributeFilter: ['hidden', 'data-placement'], childList: true }); }
    if (sb && !sb.__m6fObs) { sb.__m6fObs = true; new MutationObserver(() => rec('selection-mut', sb)).observe(sb, { attributes: true, attributeFilter: ['hidden', 'data-status', 'data-stale', 'data-receipt'], childList: true }); }
    if (!window.__m6fClickTrace) { window.__m6fClickTrace = true; document.addEventListener('click', (e) => { const el = e.target && e.target.closest ? e.target.closest('button') : null; if (el) rec('click:' + (el.id || ''), el); }, true); }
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

async function mainInputInfo(cdp) {
  return JSON.parse(await cdp.roomEval(`(() => {
    const visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden'; };
    const norm = (v) => String(v || '').replace(/\\s+/g, ' ').trim();
    const els = [...document.querySelectorAll('textarea, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]), [contenteditable="true"]')].filter(visible);
    const active = document.activeElement;
    return JSON.stringify({
      candidates: els.map((el, index) => { const r = el.getBoundingClientRect(); return { index, tag: el.tagName, id: el.id || '', role: el.getAttribute('role') || '', aria: el.getAttribute('aria-label') || '', placeholder: el.getAttribute('placeholder') || '', marked: el.hasAttribute('data-m6f-main-input'), text: ('value' in el ? el.value : el.innerText || el.textContent || ''), rect: { x: r.left, y: r.top, w: r.width, h: r.height, bottom: r.bottom } }; }),
      active: active ? { tag: active.tagName, id: active.id || '', role: active.getAttribute('role') || '', contentEditable: active.getAttribute('contenteditable') || '' } : null,
      flows: [...document.querySelectorAll('[data-chat-flow-kind]')].map((el) => ({ kind: el.getAttribute('data-chat-flow-kind') || '', text: norm(el.innerText).slice(0, 160) })),
    });
  })()`));
}

function pickMainInput(info) {
  const usable = info.candidates.filter((c) => c.rect.w >= 180 && c.rect.h >= 18 && !String(c.text).includes('M6f 隔离助手回执夹具'));
  usable.sort((a, b) => b.rect.bottom - a.rect.bottom || b.rect.h - a.rect.h);
  return usable[0] || null;
}

async function focusMainInput(cdp) {
  return JSON.parse(await cdp.roomEval(`(() => {
    const el = document.querySelector('[data-m6f-main-input]');
    if (!el) return JSON.stringify({ ok: false });
    el.focus({ preventScroll: true });
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') { try { el.setSelectionRange(el.value.length, el.value.length); } catch (e) { /* ignore */ } }
    else { try { const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } catch (e) { /* ignore */ } }
    const active = document.activeElement;
    return JSON.stringify({ ok: active === el, tag: el.tagName, text: ('value' in el ? el.value : el.innerText || el.textContent || '') });
  })()`));
}

async function main() {
  rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
  if (!existsSync(DSH_APP) || !existsSync(CHROME) || !existsSync(PLUGIN)) throw new Error('missing prerequisite');
  env.runRoot = mkdtempSync(join(tmpdir(), 'dsh-m6f-'));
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
  evidence.suite = 'dsh-workbench M6f 隔离真机验收（单一批注模式 + 文字/元素/文字连续混用 + 可见消息去噪 + 隐藏回执）';
  evidence.environment = { dshPort: env.dshPort, wbPort: env.wbPort, workspace: env.workspace, fixture: ARTIFACT_NAME, isolatedHome: env.home, realCredentialsCopied: false };
  const NOTE_ELEMENT = '这个按钮没有说清下一步会发生什么，请把文案改成直接表达动作和结果的短语。';
  const NOTE_TEXT_3 = '这半句建议压缩为具体动作，避免抽象表述占用标题最醒目的位置。';
  const REPLY3 = '已收到第三条：这两段文字会合并成更直接的动作表述。';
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
    env.reviewCdp = await waitFor(async () => (env.reviewCdp ? env.reviewCdp : await openFrameTarget('/__wb_shell__/review.html')), 30000, 250, 'hidden review drawer target');
    await waitCtx(env.reviewCdp, env.shellOrigin, '/__wb_shell__/review.html', 30000);
    const reviewInitial = await waitReviewE(cdp, 'review shell handshake', (u) => u.notes.length === 0, 20000);
    await shellEval(cdp, `new Promise((resolve) => { if (document.readyState === 'complete') resolve(true); else window.addEventListener('load', () => resolve(true), { once: true }); })`);
    await sleep(500);
    const before = await shellUi(cdp);
    const layerBefore = await layerInfo(cdp);
    evidence.initial = { shell: before, layer: layerBefore };

    check('M6F-1', '初始只有浏览/批注两个模式入口，不暴露旧的选元素/选文字入口；底部指认条隐藏，无旧带入按钮/pin，抽屉默认收起',
      JSON.stringify(before.modeButtons.map((m) => m.mode)) === JSON.stringify(['browse', 'annotate'])
        && before.workbenchMode === 'browse' && before.trigger.hidden === true && before.trigger.inCluster === true
        && before.selectionBar.hidden === true
        && before.legacyEntryCount === 0 && before.legacyPinCount === 0
        && layerBefore.state === 'closed' && layerBefore.rootCount === 1
        && reviewInitial.ready && reviewInitial.notes.length === 0,
      { modeButtons: before.modeButtons, workbenchMode: before.workbenchMode, trigger: before.trigger, selectionBar: before.selectionBar, selectionAnnotate: before.selectionAnnotate, layer: { state: layerBefore.state, rootCount: layerBefore.rootCount } });
    await screenshot(cdp, '00-initial-two-modes-1440.png');

    // 主窗已有草稿：后续「添加到对话」只能追加，不能覆盖。
    const input0 = await mainInputInfo(cdp);
    const picked = pickMainInput(input0);
    if (!picked) throw new Error('main chat input not found: ' + JSON.stringify(input0).slice(0, 1600));
    await cdp.roomEval(`(() => { const els = [...document.querySelectorAll('textarea, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]), [contenteditable="true"]')]; const r = els[${picked.index}].getBoundingClientRect(); const cs = getComputedStyle(els[${picked.index}]); if (!(r.width >= 180 && r.height >= 18 && cs.display !== 'none' && cs.visibility !== 'hidden')) throw new Error('picked input is no longer visible'); els[${picked.index}].setAttribute('data-m6f-main-input', '1'); })()`);
    const focused = await focusMainInput(cdp);
    if (!focused.ok) throw new Error('main input cannot be focused: ' + JSON.stringify(focused));
    await insertText(cdp, SENTINEL);
    const inputDraft = await waitFor(async () => { const i = await mainInputInfo(cdp); return i.candidates.some((c) => c.marked && c.text === SENTINEL) ? i : null; }, 5000, 160, 'existing draft inserted');
    const flowBaseline = inputDraft.flows.length;
    evidence.existingDraft = { picked, focused: { ok: focused.ok, tag: focused.tag }, after: inputDraft.candidates.filter((c) => c.marked) };
    check('M6F-2', '主窗已有草稿可在真实输入框内建立，作为后续「只追加不覆盖、不自动发送」的基线',
      inputDraft.candidates.some((c) => c.marked && c.text === SENTINEL) && flowBaseline === input0.flows.length && flowBaseline === 0,
      { marked: inputDraft.candidates.filter((c) => c.marked), flowBaseline, picked: { tag: picked.tag, rect: picked.rect } });

    // 从浏览进入唯一「批注」模式；点完立即收起 dock，第一次拖选不再被菜单拦截。
    await clickShellControl(cdp, '#dockLauncher');
    await waitFor(async () => { const u = await shellUi(cdp); return u.dockOpen === true && u.modeButtons.length === 2; }, 5000, 120, 'two-mode dock opens');
    const dockModes = await shellUi(cdp);
    await clickShellControl(cdp, '.mode-btn[data-mode="annotate"]');
    await sleep(260);
    const entered = await shellUi(cdp);
    const enteredDebug = await shellDebug(cdp);
    check('M6F-3', '浏览态点击「批注」进入单一批注态：模式组仅两项、dock 自动收起，不要求用户先选元素或选文字；页面不出现第三态',
      JSON.stringify(dockModes.modeButtons.map((m) => m.mode)) === JSON.stringify(['browse', 'annotate'])
        && dockModes.modeButtons.length === 2 && entered.workbenchMode === 'annotate'
        && entered.dockOpen === false && enteredDebug.L && enteredDebug.L.mode === 'annotate'
        && entered.selectionBar.hidden === true
        && entered.modeButtons.every((m) => m.mode === 'browse' || m.mode === 'annotate'),
      { dockModes: dockModes.modeButtons, entered: { workbenchMode: entered.workbenchMode, dockOpen: entered.dockOpen, selectionBar: entered.selectionBar, selectionAnnotate: entered.selectionAnnotate }, localMode: enteredDebug.L && enteredDebug.L.mode });
    await installComposerTrace(env.shellCdp);

    // ① 同一批注态内先真实拖选标题文字。
    const geom1 = await dragPhrase(env.shellCdp, PHRASE1);
    let sel1 = '';
    await waitFor(async () => { sel1 = String(await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `window.getSelection().toString()`)); return sel1 === PHRASE1; }, 3000, 100, 'native drag selects first phrase');
    const auto1 = await waitM3(cdp, 'drag opens in-place composer without mode switch', (u) => Boolean(u.selection && u.selection.status === 'selected' && u.composer && u.composer.hidden === false && u.composer.excerpt.includes(PHRASE1)), 15000);
    const debug1 = await shellDebug(cdp);
    const uiAtDrag = await shellUi(cdp);
    check('M6F-4', '在批注态直接拖选第一段文字：浏览器自然选区被识别为 text，原地自动打开同一张批注卡；底部指认条与旧的「批注」二次按钮全程隐藏',
      sel1 === PHRASE1 && debug1.L.mode === 'annotate' && debug1.L.selection && debug1.L.selection.kind === 'text'
        && auto1.composer.hidden === false && auto1.composer.label && auto1.composer.excerpt.includes(PHRASE1)
        && uiAtDrag.workbenchMode === 'annotate' && uiAtDrag.selectionBar.hidden === true && !uiAtDrag.visibleButtons.includes('批注')
        && uiAtDrag.composer.rect.w > 0 && uiAtDrag.composer.rect.h > 40 && uiAtDrag.composer.rect.x >= uiAtDrag.artifactRect.x - 1 && uiAtDrag.composer.rect.right <= uiAtDrag.artifactRect.right + 1,
      { selected: sel1, composer: auto1.composer, local: debug1.L.selection && { kind: debug1.L.selection.kind, label: debug1.L.selection.label, excerpt: debug1.L.selection.excerpt }, selectionBar: uiAtDrag.selectionBar, selectionAnnotate: uiAtDrag.selectionAnnotate });
    await screenshot(cdp, '01-text-drag-composer-single-mode-1440.png');
    await typeComposer(cdp, NOTE1);
    await clickM3(cdp, '#annotationComposerSave');
    const ps1 = await waitParent(cdp, 'first text annotation stored', (st) => st.notes.length === 1 && st.notes[0].status === 'draft');
    const n1 = ps1.notes[0];
    const calloutUi1 = await waitFor(async () => { const u = await shellUi(cdp); return u.callouts.length === 1 ? u : null; }, 12000, 160, 'first text callout rendered');
    const c1 = calloutUi1.callouts[0];
    check('M6F-5', '第一段文字保存为文字批注（首个标题范围偏移准确），画布只高亮该范围并显示编号与截断摘要；保存后仍留在批注态',
      n1.anchor.kind === 'text' && n1.anchor.selector === '#headline' && n1.anchor.textStart === geom1.start && n1.anchor.textEnd === geom1.end
        && c1.noteId === n1.id && c1.number === '1' && c1.summary === expectedSummary(NOTE1) && c1.title.includes(NOTE1)
        && calloutUi1.trigger.text === '批注 1' && (await shellDebug(cdp)).L.mode === 'annotate'
        && calloutUi1.selectionBar.hidden === true,
      { anchor: n1.anchor, expected: { start: geom1.start, end: geom1.end }, callout: c1, mode: (await shellDebug(cdp)).L.mode, selectionBar: calloutUi1.selectionBar });
    await screenshot(cdp, '02-text-note-and-callout-1440.png');

    // ② 不切模式：直接单击 CTA 元素。旧的文字批注保留，新的元素选择替换同一张批注卡。
    const cta = JSON.parse(await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `(() => { const el = document.querySelector('#cta'); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return JSON.stringify({ text: el.innerText, rect: { x: r.left, y: r.top, w: r.width, h: r.height } }); })()`));
    const frameAtCta = JSON.parse(await m3Eval(cdp, `(() => { const r = document.getElementById('artifact').getBoundingClientRect(); return JSON.stringify({ x: r.left, y: r.top }); })()`));
    await clickAt(env.shellCdp, frameAtCta.x + cta.rect.x + cta.rect.w / 2, frameAtCta.y + cta.rect.y + cta.rect.h / 2);
    const autoElement = await waitM3(cdp, 'click element opens same composer', (u) => Boolean(u.composer && u.composer.hidden === false && u.selection && u.selection.status === 'selected' && u.composer.label.includes('查看下季度行动')), 10000);
    const debugEl = await shellDebug(cdp);
    check('M6F-6', '不离开批注态、不点击额外入口，直接单击 CTA 元素即可选中：旧文字选区的批注卡被元素批注卡替换，当前本地目标为 element 而非 text',
      debugEl.L.mode === 'annotate' && debugEl.L.selection && debugEl.L.selection.kind === 'element'
        && autoElement.composer.hidden === false && autoElement.composer.label.includes('查看下季度行动')
        && autoElement.selection.hidden === true,
      { local: debugEl.L.selection && { kind: debugEl.L.selection.kind, label: debugEl.L.selection.label, excerpt: debugEl.L.selection.excerpt }, composer: autoElement.composer, selectionAnnotate: autoElement.annotate, selectionBar: autoElement.selection });
    await screenshot(cdp, '03-point-element-same-mode-composer-1440.png');
    await typeComposer(cdp, NOTE_ELEMENT);
    await clickM3(cdp, '#annotationComposerSave');
    const ps2 = await waitParent(cdp, 'element annotation stored beside text note', (st) => st.notes.length === 2 && st.notes.every((n) => n.status === 'draft'));
    const nEl = ps2.notes.find((n) => n.id !== n1.id);
    const calloutUi2 = await waitFor(async () => { const u = await shellUi(cdp); return u.callouts.length === 2 ? u : null; }, 12000, 160, 'mixed notes and callouts rendered');
    check('M6F-7', '单击元素保存为 element 批注（#cta 与可见文字），同一批注集合同时容纳前一条 text 批注；两条 callout 共存且仍处于批注态',
      nEl.anchor.kind === 'element' && nEl.anchor.selector === '#cta' && nEl.anchor.label.includes('查看下季度行动')
        && ps2.notes.filter((n) => n.anchor.kind === 'text').length === 1 && ps2.notes.filter((n) => n.anchor.kind === 'element').length === 1
        && calloutUi2.callouts.some((c) => c.noteId === n1.id) && calloutUi2.callouts.some((c) => c.noteId === nEl.id)
        && (await shellDebug(cdp)).L.mode === 'annotate' && calloutUi2.selectionBar.hidden === true,
      { elementAnchor: nEl.anchor, noteKinds: ps2.notes.map((n) => ({ id: n.id, kind: n.anchor.kind, number: n.number })), callouts: calloutUi2.callouts, mode: (await shellDebug(cdp)).L.mode });
    await screenshot(cdp, '04-mixed-text-element-notes-1440.png');

    // ③ 仍在同一批注态：再拖选与第一条部分重叠的标题文字，验证反向切换也不打架。
    const geom3 = await dragPhrase(env.shellCdp, PHRASE2);
    let sel3 = '';
    await waitFor(async () => { sel3 = String(await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `window.getSelection().toString()`)); return sel3 === PHRASE2; }, 3000, 100, 'second native drag selects overlapping phrase');
    const auto3 = await waitM3(cdp, 'second text drag opens composer again', (u) => Boolean(u.selection && u.selection.status === 'selected' && u.composer && u.composer.hidden === false && u.composer.excerpt.includes(PHRASE2)), 15000);
    const debug3 = await shellDebug(cdp);
    check('M6F-8', '元素批注之后不切模式，再次拖选部分重叠文字仍立即打开文字批注卡：文字→元素→文字连续混用成功，当前目标回到 text',
      sel3 === PHRASE2 && debug3.L.mode === 'annotate' && debug3.L.selection && debug3.L.selection.kind === 'text'
        && auto3.composer.hidden === false && auto3.composer.excerpt.includes(PHRASE2)
        && auto3.selection.hidden === true,
      { selected: sel3, local: debug3.L.selection && { kind: debug3.L.selection.kind, label: debug3.L.selection.label, excerpt: debug3.L.selection.excerpt }, composer: auto3.composer, selectionBar: auto3.selection });
    await typeComposer(cdp, NOTE_TEXT_3);
    await clickM3(cdp, '#annotationComposerSave');
    const ps3 = await waitParent(cdp, 'third annotation stored', (st) => st.notes.length === 3 && st.notes.every((n) => n.status === 'draft'));
    const n3 = ps3.notes.find((n) => n.id !== n1.id && n.id !== nEl.id);
    const calloutUi3 = await waitFor(async () => { const u = await shellUi(cdp); return u.callouts.length === 3 && u.ranges.length >= 1 ? u : null; }, 12000, 160, 'three mixed callouts rendered');
    check('M6F-9', '第三次拖选保存为独立的 text 批注，偏移与重叠选区均准确；最终三条批注 = 文字 + 元素 + 文字，全部保持 draft，模式与唯一 UI 未分叉',
      n3.anchor.kind === 'text' && n3.anchor.selector === '#headline' && n3.anchor.textStart === geom3.start && n3.anchor.textEnd === geom3.end
        && ps3.notes.length === 3 && ps3.notes.filter((n) => n.anchor.kind === 'text').length === 2 && ps3.notes.filter((n) => n.anchor.kind === 'element').length === 1
        && calloutUi3.callouts.length === 3 && calloutUi3.trigger.text === '批注 3'
        && (await shellDebug(cdp)).L.mode === 'annotate'
        && calloutUi3.modeButtons.length === 2 && calloutUi3.legacyEntryCount === 0,
      { thirdAnchor: n3.anchor, expected: { start: geom3.start, end: geom3.end }, notes: ps3.notes.map((n) => ({ id: n.id, kind: n.anchor.kind, selector: n.anchor.selector, status: n.status })), callouts: calloutUi3.callouts, mode: (await shellDebug(cdp)).L.mode });
    await screenshot(cdp, '05-three-mixed-notes-final-1440.png');

    // 打开默认收起的抽屉：三条批注只有唯一批次级「添加到对话」。
    await clickShellControl(cdp, '#annotationTrigger');
    const opened = await waitDrawer(cdp, true);
    const reviewOpen = await waitReviewE(cdp, 'review drawer shows all three mixed notes', (u) => u.notes.length === 3 && u.cards.length === 3 && u.addButton && !u.addButton.disabled, 12000);
    check('M6F-10', '点击右上控制簇「批注 3」打开默认收起的抽屉：三条批注均列出并勾选，唯一批次级主按钮仍只有「添加到对话」，没有逐条/底部重复批注入口',
      opened.state === 'open' && reviewOpen.addButtonCount === 1 && reviewOpen.addButton.text === '添加到对话' && reviewOpen.addButton.disabled === false
        && reviewOpen.cards.length === 3 && reviewOpen.cards.every((card) => card.status === 'draft' && card.includeChecked === true)
        && (await shellUi(cdp)).legacyEntryCount === 0,
      { drawer: { state: opened.state, h: opened.rect.h }, addButton: reviewOpen.addButton, addButtonCount: reviewOpen.addButtonCount, cards: reviewOpen.cards.map((c) => ({ id: c.id, number: c.number, status: c.status, include: c.includeChecked })) });
    await screenshot(cdp, '06-drawer-three-mixed-notes-1440.png');

    // 添加到对话：只追加自然语言消息，不发送；核实真实输入框没有内部协议噪声。
    const beforeAddInput = await mainInputInfo(cdp);
    await clickReviewControl(cdp, '[data-action="add-batch"]');
    const insertedParent = await waitParent(cdp, 'batch and three notes become inserted', (st) => st.batches.length === 1 && st.batches[0].status === 'inserted' && st.notes.every((n) => n.status === 'inserted'), 12000);
    const batch = insertedParent.batches[0];
    const insertedInput = await waitFor(async () => { const i = await mainInputInfo(cdp); const c = i.candidates.find((x) => x.marked); return c && c.text.includes(batch.message) ? i : null; }, 8000, 160, 'natural batch message appended into real main input');
    const reviewInserted = await waitReviewE(cdp, 'review shows inserted-not-sent natural batch', (u) => u.batches[0] && u.batches[0].status === 'inserted' && u.batchBar && u.batchBar.state === 'inserted', 8000);
    const markedAfterInsert = insertedInput.candidates.find((c) => c.marked);
    const appended = markedAfterInsert.text.slice(SENTINEL.length);
    const internalTokens = ['[[M5D_BATCH', batch.id, n1.id, nEl.id, n3.id, 'noteId', 'batchId', 'baseRevision', 'rv-', 'anchor=', 'selector', '```', 'oldText', 'newText', 'needsConfirmation'];
    const leaked = internalTokens.filter((token) => batch.message.includes(token));
    const contentLength = NOTE1.length + NOTE_ELEMENT.length + NOTE_TEXT_3.length;
    const messageLines = batch.message.split('\n').filter((line) => line.trim());
    const numbersShown = messageLines.filter((line) => /^\d+\. /.test(line)).map((line) => line.split('.')[0]);
    const preservedDraft = markedAfterInsert.text.startsWith(SENTINEL) && appended.replace(/^\n+/, '') === batch.message;
    await sleep(1300);
    const afterWaitInput = await mainInputInfo(cdp);
    const afterWaitParent = await parentState(cdp);
    check('M6F-11', '「添加到对话」只保留改动意图、三条编号目标与用户原批注：消息含三段「我的批注」而不含批次标记、noteId、选择器、修订号、JSON/改稿字段；可见文字显著短于协议版，只追加到输入框并保留草稿',
      batch.status === 'inserted' && batch.noteIds.length === 3 && preservedDraft && leaked.length === 0
        && batch.message.includes('关于《') && batch.message.includes('我想调整这几处')
        && numbersShown.join(',') === '1,2,3'
        && messageLines.filter((line) => line.trim().startsWith('我的批注：')).length === 3
        && batch.message.includes(NOTE1) && batch.message.includes(NOTE_ELEMENT) && batch.message.includes(NOTE_TEXT_3)
        && /请先理解我的意图/.test(batch.message) && !/\bchange\b/.test(batch.message)
        && batch.message.length < contentLength + 260 && batch.message.length < 560
        && messageLines.length <= 9
        && insertedInput.flows.length === flowBaseline && afterWaitInput.flows.length === flowBaseline && afterWaitParent.batches[0].status === 'inserted'
        && reviewInserted.addButton === null && reviewInserted.batchBar.text.includes('尚未发送'),
      { message: batch.message, messageLength: batch.message.length, contentLength, lineCount: batch.message.split('\n').length, leaked, numbersShown, preservedDraft, inputTail: appended, flowBaseline, afterWaitFlows: afterWaitInput.flows.length, afterWaitStatus: afterWaitParent.batches[0].status, reviewInserted: { addButton: reviewInserted.addButton, batchBar: reviewInserted.batchBar } });
    await screenshot(cdp, '07-natural-message-in-input-only-1440.png');

    // 用户手动发送：真实聊天流只出现自然消息，不含内部协议字串。
    const focusBeforeSend = await focusMainInput(cdp);
    if (!focusBeforeSend.ok) throw new Error('cannot focus main input before manual send');
    await pressSubmitShortcut(cdp);
    const sentParent = await waitParent(cdp, 'manual send turns batch submitted and notes sent', (st) => st.batches[0].status === 'submitted' && st.notes.every((n) => n.status === 'sent'), 15000);
    const sentInput = await mainInputInfo(cdp);
    const sentBubble = JSON.parse(await cdp.roomEval(`(() => { const norm = (s) => String(s || '').replace(/\\s+/g, ''); const want = norm(${JSON.stringify(batch.message)}); const nodes = [...document.querySelectorAll('[data-chat-flow-kind="user"]')]; const hit = nodes.find((el) => norm(el.innerText).includes(want)); return JSON.stringify({ count: nodes.length, matched: !!hit, text: hit ? hit.innerText : nodes.at(-1)?.innerText || '' }); })()`));
    const sentLeaked = internalTokens.filter((token) => sentBubble.text.includes(token));
    check('M6F-12', '用户手动发送后，真实聊天流新增的自然消息完整包含三条目标与用户批注、不含任何内部标记/字段；批次对账为 submitted、三条批注 sent，输入框不再保留未发送批次',
      sentParent.batches[0].status === 'submitted' && sentParent.notes.every((n) => n.status === 'sent')
        && sentInput.flows.length > flowBaseline && sentBubble.matched && sentLeaked.length === 0
        && sentBubble.text.includes('关于《') && sentBubble.text.includes('我的批注：')
        && !String((sentInput.candidates.find((c) => c.marked) || {}).text || '').includes('请先理解我的意图'),
      { batchStatus: sentParent.batches[0].status, notes: sentParent.notes.map((n) => ({ id: n.id, status: n.status })), flowBaseline, afterFlowCount: sentInput.flows.length, sentBubble: { matched: sentBubble.matched, count: sentBubble.count, length: sentBubble.text.length, tail: sentBubble.text.slice(-240) }, sentLeaked, inputAfterSend: String((sentInput.candidates.find((c) => c.marked) || {}).text || '') });

    // 确定性助手回执夹具（不是真实模型输出）：只用可见序号 ref 1..3，验证隐藏映射仍归位到各自 noteId。
    const replyPayload = { items: [{ ref: 1, reply: REPLY1 }, { ref: 2, reply: REPLY2 }, { ref: 3, reply: REPLY3 }] };
    const replyPayloadText = JSON.stringify(replyPayload);
    const fixture = JSON.parse(await cdp.roomEval(`(() => { const norm = (s) => String(s || '').replace(/\\s+/g, ''); const want = norm(${JSON.stringify(batch.message)}); const nodes = [...document.querySelectorAll('[data-chat-flow-kind]')]; const user = nodes.find((el) => el.getAttribute('data-chat-flow-kind') === 'user' && norm(el.innerText).includes(want)); if (!user) return JSON.stringify({ ok: false }); const el = document.createElement('div'); el.setAttribute('data-chat-flow-kind', 'assistant-step'); el.setAttribute('data-m6f-fixture', 'reply'); el.style.cssText = 'display:block;width:100%;height:2px;overflow:hidden;opacity:.02;font-size:1px;'; el.textContent = 'M6f 隔离助手回执夹具（不是真实模型回复）\\n\\n' + '\\u0060\\u0060\\u0060json\\n' + ${JSON.stringify(replyPayloadText)} + '\\n' + '\\u0060\\u0060\\u0060'; user.insertAdjacentElement('afterend', el); return JSON.stringify({ ok: true }); })()`));
    evidence.replyFixture = { injected: fixture.ok, batchId: batch.id, noteIds: [n1.id, nEl.id, n3.id], payload: replyPayload, source: 'hidden DOM fixture, refs only, not a real model reply' };
    if (!fixture.ok) throw new Error('could not inject assistant reply fixture');
    const repliedParent = await waitParent(cdp, 'ref-only reply fixture maps to three notes', (st) => st.notes.length === 3 && st.notes.every((n) => n.status === 'waiting' && n.reply) && st.batches[0].status === 'replied', 15000);
    const reviewReplied = await waitReviewE(cdp, 'review cards show three mapped replies', (u) => u.notes.every((n) => n.status === 'waiting' && n.reply) && u.cards.length === 3 && u.cards.every((card) => card.reply), 12000);
    const waitingUi = await waitFor(async () => { const u = await shellUi(cdp); return u.callouts.length === 3 && u.callouts.every((c) => c.status === 'waiting') ? u : null; }, 12000, 160, 'callouts reflect waiting status');
    const replyOf = (id) => repliedParent.notes.find((n) => n.id === id);
    check('M6F-13', '隐藏回执只用可见消息序号 ref（1/2/3）返回，仍按顺序映射回文字/元素/文字三条 noteId：父状态批次 replied、批注 waiting，抽屉与画布 callout 逐条显示待确认',
      repliedParent.batches[0].status === 'replied'
        && replyOf(n1.id).reply === REPLY1 && replyOf(nEl.id).reply === REPLY2 && replyOf(n3.id).reply === REPLY3
        && reviewReplied.cards.find((c) => c.id === n1.id).reply.includes(REPLY1)
        && reviewReplied.cards.find((c) => c.id === nEl.id).reply.includes(REPLY2)
        && reviewReplied.cards.find((c) => c.id === n3.id).reply.includes(REPLY3)
        && waitingUi.callouts.find((c) => c.noteId === n1.id).summary === expectedSummary(NOTE1)
        && waitingUi.callouts.find((c) => c.noteId === nEl.id).summary === expectedSummary(NOTE_ELEMENT)
        && waitingUi.callouts.find((c) => c.noteId === n3.id).summary === expectedSummary(NOTE_TEXT_3),
      { batchStatus: repliedParent.batches[0].status, notes: repliedParent.notes.map((n) => ({ id: n.id, kind: n.anchor.kind, status: n.status, reply: n.reply })), cards: reviewReplied.cards.map((c) => ({ id: c.id, status: c.status, reply: c.reply })), callouts: waitingUi.callouts.map((c) => ({ noteId: c.noteId, status: c.status, summary: c.summary })) });
    await screenshot(cdp, '08-sent-replies-ref-only-waiting-1440.png');

    const finalState = await parentState(cdp);
    check('M6F-14', '整条 M6f 流程不写回成果：入口 HTML、CSS、JS 字节与入口权限保持原样，没有触发 writeback 凭据',
      readEntryBytes().equals(Buffer.from(FIXTURE_HTML)) && readStyleBytes().equals(baseStyle) && readScriptBytes().equals(baseScript) && entryMode() === baseMode
        && finalState.writeback && !finalState.writeback.last,
      { entryUnchanged: readEntryBytes().equals(Buffer.from(FIXTURE_HTML)), styleUnchanged: readStyleBytes().equals(baseStyle), scriptUnchanged: readScriptBytes().equals(baseScript), modeUnchanged: entryMode() === baseMode, writeback: finalState.writeback });
    const exceptions = [...cdp.exceptions, ...(env.shellCdp ? env.shellCdp.exceptions : []), ...(env.reviewCdp ? env.reviewCdp.exceptions : [])].slice(-12);
    const finalUi = await shellUi(cdp);
    const finalLayer = await layerInfo(cdp);
    check('M6F-15', '整个隔离真机流程没有未捕获页面异常；最终仍只有一张共享案台、同一套批注 UI 与右栏抽屉，三条摘要 callout 与抽屉状态一致',
      exceptions.length === 0 && finalLayer.rootCount === 1 && finalUi.callouts.length === 3 && finalUi.trigger.inCluster === true
        && finalUi.legacyEntryCount === 0 && finalLayer.reviewFrameRect && finalLayer.reviewFrameRect.w > 0
        && finalUi.modeButtons.length === 2,
      { exceptions, rootCount: finalLayer.rootCount, modeButtons: finalUi.modeButtons, callouts: finalUi.callouts.map((c) => ({ noteId: c.noteId, status: c.status, number: c.number })), trigger: finalUi.trigger, legacyEntryCount: finalUi.legacyEntryCount, layer: { state: finalLayer.state, rect: finalLayer.rect } });
    evidence.final = { parent: briefState(finalState), shell: finalUi, layer: finalLayer };
    evidence.checks = checks; evidence.finishedAt = new Date().toISOString();
    evidence.ok = checks.length > 0 && checks.every((c) => c.pass);
    writeFileSync(join(OUT, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
    const passed = checks.filter((c) => c.pass).length;
    log(`\n${evidence.ok ? '✅' : '❌'} M6f live checks: ${passed}/${checks.length}`);
    if (!evidence.ok) process.exitCode = 1;
  } catch (error) {
    evidence.error = String(error && error.stack || error);
    try { await screenshot(chrome.cdp, '99-failure-1440.png'); } catch { /* ignore */ }
    try { evidence.failure = { shell: await m3Ui(chrome.cdp), debug: await shellDebug(chrome.cdp), layer: await layerInfo(chrome.cdp), trace: await shellEval(chrome.cdp, `window.__m6fTrace || []`), parent: briefState(await parentState(chrome.cdp)) }; } catch { /* ignore */ }
    evidence.checks = checks; evidence.finishedAt = new Date().toISOString(); evidence.ok = false;
    try { writeFileSync(join(OUT, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n'); } catch { /* ignore */ }
    console.error('M6f live harness failed:', error);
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
