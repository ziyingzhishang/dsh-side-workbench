#!/usr/bin/env node
// M6d 隔离真机验收：无顶部标题行、选区后直接就地批注、保存后不弹抽屉、案台旁批注入口与按需高度批注层。
// 复用隔离 DSH_HOME、独立临时 DSH、headless Chrome/CDP 的基线设施，所有断言针对 M6d 正交验收。
// 基座复用 M5e verify-live.mjs：隔离 DSH_HOME（mkdtempSync）+ 独立临时 DSH + headless Chrome/CDP，
// 加载本仓 packages/dsh-workbench 与 packages/dsh-review-workbench 链接。不触碰真实 ~/.dsh。
// 场景：
//   S2 助手回执携带 change（改稿建议）→ 不自动写文件；逐条「应用此建议」按钮；changeStatus=ready。
//   S3 真实点击应用 → 仅入口 HTML 精确写回；applied 保留；版本立即提交；撤销按钮出现；不可重复写回。
//   S4 旧 baseRevision 冲突 → 服务拒绝（WRITEBACK_BASE_STALE），磁盘保持外部内容。
//   S5 撤销 → 字节恢复；status=undone；canUndo=false；二次撤销 WRITEBACK_NO_UNDO；文件权限保持。
//   S6 重启 → writeback 状态与历史/版本持久化；重启后仍可撤销。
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
const OUT = process.env.M6D_OUT || join(HERE, 'out');
const KEEP = process.argv.includes('--keep');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const checks = [];
const evidence = { startedAt: new Date().toISOString(), suite: 'dsh-workbench M6d 隔离真机验收（无顶栏 + 就地批注 + 按需高度批注层）', ok: false };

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
async function shellEval(cdp, expression) { return evalIn(cdp, env.shellOrigin, '/__wb_shell__/review.html', expression); }
async function parentState(cdp) {
  return JSON.parse(await cdp.roomEval(`JSON.stringify(window.__dshReviewWorkbench.getCache(${JSON.stringify(env.sessionId)}, ${JSON.stringify(env.artifactId)}))`));
}
async function shellUi(cdp) {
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


// ── M6c helpers ─────────────────────────────────────────────────────────────────────────────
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
async function m3Ui(cdp) {
  return JSON.parse(await m3Eval(cdp, `(() => {
    const sb = document.getElementById('selectionBar');
    const ac = document.getElementById('annotationComposer');
    const btn = document.getElementById('selectionAnnotate');
    const pins = [...document.querySelectorAll('.annotation-pin')].map((p) => ({ id: p.dataset.noteId, text: (p.textContent || '').trim(), status: p.dataset.status || '', left: p.style.left, top: p.style.top }));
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
      pins,
      artifactTitle: (document.getElementById('docTitle') || {}).innerText || '',
      hasModeBar: !!document.querySelector('[data-m2-modebar]'),
    });
  })()`));
}
async function reviewUi(cdp) {
  return JSON.parse(await reviewEval(cdp, `(() => {
    const s = window.__dshReviewShell && window.__dshReviewShell.getState();
    if (!s) return JSON.stringify({ ready: false });
    const q = (sel) => document.querySelector(sel);
    const shell = q('.m5d-shell');
    const rail = q('.notes-rail');
    const docPane = q('.doc-pane');
    return JSON.stringify({
      ready: true, state: s,
      shellClass: shell ? shell.className : '',
      toolbarDisplay: q('.review-toolbar') ? getComputedStyle(q('.review-toolbar')).display : null,
      docPaneDisplay: docPane ? getComputedStyle(docPane).display : null,
      railRect: rail ? { w: rail.getBoundingClientRect().width, h: rail.getBoundingClientRect().height } : null,
      cards: [...document.querySelectorAll('.note-card')].map((card) => ({
        id: card.getAttribute('data-note-id'), status: card.getAttribute('data-status'), number: card.getAttribute('data-number'),
        comment: ((card.querySelector('.note-card__comment') || {}).innerText || '').trim(),
      })),
      applyButtons: [...document.querySelectorAll('[data-action="apply-change"]')].map((b) => b.getAttribute('data-note-id')),
      undoButton: q('#undoWritebackBtn') ? { hidden: q('#undoWritebackBtn').hidden, disabled: q('#undoWritebackBtn').disabled } : null,
      title: (q('#docTitle') || {}).innerText || '',
    });
  })()`));
}
async function annotationShellInfo(cdp) {
  return JSON.parse(await cdp.roomEval(`(() => {
    const root = document.querySelector('[data-side-workbench-m2="true"]');
    const tabs = [...document.querySelectorAll('[role="tab"]')].map((el) => ({ text: (el.innerText || '').trim().replace(/\\s+/g, ' '), title: el.getAttribute('title') || '', selected: el.getAttribute('aria-selected') === 'true' }));
    const labels = tabs.map((t) => t.text).filter((text) => /共享案台|评审工作台/.test(text));
    const layer = document.querySelector('[data-m2-annotation-layer]');
    const entry = document.querySelector('[data-m2-annotation-entry]');
    const review = document.querySelector('[data-dsh-review-frame="true"]');
    const stage = document.querySelector('[data-m2-canvas-stage]');
    const lr = layer ? layer.getBoundingClientRect() : null;
    const sr = stage ? stage.getBoundingClientRect() : null;
    const rr = review ? review.getBoundingClientRect() : null;
    const er = entry ? entry.getBoundingClientRect() : null;
    return JSON.stringify({
      hasModeAttribute: root ? root.hasAttribute('data-m2-mode') : null,
      revision: root ? root.getAttribute('data-m2-revision') : null,
      phase: root ? root.getAttribute('data-m2-phase') : null,
      viewport: { w: innerWidth, h: innerHeight },
      topbarCount: document.querySelectorAll('[data-m2-topbar]').length,
      headerInWorkbench: root ? root.querySelectorAll('header').length : 0,
      sharedTitleText: root ? root.innerText.includes('共享案台') : false,
      topTitleCount: root ? [...root.querySelectorAll('div,span,h1,h2,strong')].filter((el) => el.children.length === 0 && el.textContent.trim() === '共享案台').length : 0,
      readFrame: !!document.querySelector('[data-m2-frame="true"]'),
      reviewFrame: !!review,
      reviewSrc: review ? review.src : null,
      reviewFrameRect: rr ? { w: rr.width, h: rr.height } : null,
      stageRect: sr ? { x: sr.left, y: sr.top, w: sr.width, h: sr.height, right: sr.right, bottom: sr.bottom } : null,
      layerState: layer ? layer.getAttribute('data-m2-annotation-layer') : null,
      layerMeasured: layer ? layer.getAttribute('data-m2-annotation-measured') : null,
      layerDisplay: layer ? getComputedStyle(layer).display : null,
      layerVisibleWidth: lr ? lr.width : 0,
      layerVisibleHeight: lr ? lr.height : 0,
      layerRect: lr ? { x: lr.left, y: lr.top, w: lr.width, h: lr.height, right: lr.right, bottom: lr.bottom } : null,
      layerOverflowY: layer ? getComputedStyle(layer).overflowY : null,
      layerAriaHidden: layer ? layer.getAttribute('aria-hidden') : null,
      layerRole: layer ? layer.getAttribute('role') : null,
      layerAriaModal: layer ? layer.getAttribute('aria-modal') : null,
      entry: entry ? {
        expanded: entry.getAttribute('aria-expanded'), text: (entry.innerText || '').replace(/\\s+/g, ' ').trim(),
        disabled: entry.disabled, rect: er ? { x: er.left, y: er.top, w: er.width, h: er.height, right: er.right, bottom: er.bottom } : null,
      } : null,
      dockCount: document.querySelectorAll('[data-dsh-review-dock="true"]').length,
      openDockCount: document.querySelectorAll('[data-dsh-review-open="true"]').length,
      workbenchRootCount: document.querySelectorAll('[data-side-workbench-m2="true"]').length,
      reviewTabCount: tabs.filter((t) => /评审工作台/.test(t.text + ' ' + t.title)).length,
      tabLabels: labels,
      modeTabCount: tabs.filter((t) => /^(阅看|批注)$/.test(t.text)).length,
      oldTabCount: [...document.querySelectorAll('[data-dsh-review-tab="true"]')].filter((el) => !el.closest('[data-m2-annotation-layer]')).length,
    });
  })()`));
}
async function m3Point(cdp, selector) {
  const r = JSON.parse(await m3Eval(cdp, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return JSON.stringify({ ok: false }); el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect(); return JSON.stringify({ ok: r.width > 0 && r.height > 0, x: r.left + r.width / 2, y: r.top + r.height / 2 }); })()`));
  if (!r.ok) throw new Error('M3 target not clickable: ' + selector + ' ' + JSON.stringify(r));
  return r;
}
async function clickM3(cdp, selector) { const p = await m3Point(cdp, selector); await clickAt(env.shellCdp, p.x, p.y); return p; }
async function m3ArtifactPoint(cdp, selector) {
  const r = JSON.parse(await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return JSON.stringify({ ok: false }); el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect(); return JSON.stringify({ ok: r.width > 0 && r.height > 0, x: r.left + Math.max(8, Math.min(r.width / 2, 120)), y: r.top + r.height / 2, w: r.width, h: r.height }); })()`));
  if (!r.ok) throw new Error('artifact target not clickable: ' + selector);
  const inner = JSON.parse(await m3Eval(cdp, `(() => { const f = document.getElementById('artifact'); const r = f.getBoundingClientRect(); return JSON.stringify({ x: r.left, y: r.top, w: r.width, h: r.height }); })()`));
  return { x: inner.x + r.x, y: inner.y + r.y, rect: r, inner };
}
async function clickM3Artifact(cdp, selector) { const p = await m3ArtifactPoint(cdp, selector); await clickAt(env.shellCdp, p.x, p.y); return p; }
async function armElementSelection(cdp) {
  await clickM3(cdp, '#dockLauncher');
  await waitFor(async () => { try { const r = await m3Point(cdp, '.mode-btn[data-mode="element"]'); return r; } catch { return false; } }, 5000, 120, 'workbench selection menu opens');
  await clickM3(cdp, '.mode-btn[data-mode="element"]');
  await sleep(220);
}
async function reviewPoint(cdp, selector) {
  const r = JSON.parse(await reviewEval(cdp, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return JSON.stringify({ ok: false }); el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect(); return JSON.stringify({ ok: r.width > 0 && r.height > 0 && !el.disabled, x: r.left + r.width / 2, y: r.top + r.height / 2 }); })()`));
  if (!r.ok) throw new Error('review drawer target not clickable: ' + selector + ' ' + JSON.stringify(r));
  return r;
}
async function clickReview(cdp, selector) { const p = await reviewPoint(cdp, selector); await clickAt(env.reviewCdp, p.x, p.y); return p; }
async function typeComposer(cdp, text) {
  await m3Eval(cdp, `(() => { const ta = document.getElementById('annotationComposerText'); ta.value = ${JSON.stringify(text)}; ta.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
}
async function waitM3(cdp, label, predicate, timeoutMs = 12000) {
  let last;
  await waitFor(async () => { last = await m3Ui(cdp); return predicate(last); }, timeoutMs, 160, label);
  return last;
}
async function waitReview(cdp, label, predicate, timeoutMs = 12000) {
  let last;
  await waitFor(async () => { last = await reviewUi(cdp); return last.ready && predicate(last); }, timeoutMs, 160, label);
  return last;
}

async function layerMetrics(cdp) {
  return JSON.parse(await reviewEval(cdp, `(() => {
    const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
    const shell = document.querySelector('.m5d-shell.drawer-only');
    const rail = document.querySelector('.notes-rail');
    const list = document.querySelector('.rail-list');
    const footer = document.querySelector('.rail-footer');
    const head = document.querySelector('.rail-head');
    return JSON.stringify({
      shellHasMeasure: shell ? shell.hasAttribute('data-measure') : null,
      shellRect: rect(shell), railRect: rect(rail), headRect: rect(head), listRect: rect(list), footerRect: rect(footer),
      railClientHeight: rail ? rail.clientHeight : 0, railScrollHeight: rail ? rail.scrollHeight : 0,
      listClientHeight: list ? list.clientHeight : 0, listScrollHeight: list ? list.scrollHeight : 0,
      listOverflowY: list ? getComputedStyle(list).overflowY : null,
      viewport: { w: innerWidth, h: innerHeight },
      bodyScrollHeight: document.body.scrollHeight,
      documentElementClientHeight: document.documentElement.clientHeight,
    });
  })()`));
}

async function waitLayerOpen(cdp, timeoutMs = 12000) {
  let last = null;
  await waitFor(async () => {
    const info = await annotationShellInfo(cdp);
    if (info.layerState !== 'open' || info.layerDisplay === 'none' || info.layerVisibleHeight <= 0) return false;
    let metrics;
    try { metrics = await layerMetrics(cdp); } catch { return false; }
    if (info.layerMeasured !== 'true' || !metrics.shellRect || metrics.shellHasMeasure) return false;
    last = { info, metrics };
    return true;
  }, timeoutMs, 160, 'annotation layer opens and completes measurement');
  await sleep(350);
  return { info: await annotationShellInfo(cdp), metrics: await layerMetrics(cdp) };
}

async function waitLayerClosed(cdp, timeoutMs = 6000) {
  let last = null;
  await waitFor(async () => {
    last = await annotationShellInfo(cdp);
    return last.layerState === 'closed' && last.layerDisplay === 'none' && last.layerVisibleHeight === 0;
  }, timeoutMs, 160, 'annotation layer closes');
  return last;
}

async function main() {
  rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
  if (!existsSync(DSH_APP) || !existsSync(CHROME) || !existsSync(PLUGIN)) throw new Error('missing prerequisite');
  env.runRoot = mkdtempSync(join(tmpdir(), 'dsh-m6d-'));
  env.workspace = join(env.runRoot, 'workspace'); mkdirSync(env.workspace, { recursive: true });
  env.home = join(env.runRoot, 'home'); mkdirSync(env.home, { recursive: true });
  // 隔离 HOME 不复制真实凭据：本轮只验证 UI/状态接线，不向真实模型发送任何内容。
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
  evidence.environment = { dshPort: env.dshPort, wbPort: env.wbPort, workspace: env.workspace, fixture: ARTIFACT_NAME, style: STYLE_NAME, script: SCRIPT_NAME, isolatedHome: env.home, realCredentialsCopied: false };
  let dsh, chrome;
  try {
    dsh = await startDsh(env.home);
    env.url = dsh.url; env.origin = new URL(dsh.url).origin;
    evidence.origin = env.origin;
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
    let lastAutoOpen = null;
    try {
      await waitFor(async () => {
        const state = await m2State(cdp);
        const settled = Boolean(state && state.openSeq === state.ackedOpenSeq);
        const defaultTab = Boolean(await cdp.roomEval(`!!document.querySelector('[data-m2-frame="true"]')`));
        lastAutoOpen = { openSeq: state && state.openSeq, ackedOpenSeq: state && state.ackedOpenSeq, defaultTab };
        return settled && defaultTab;
      }, 30000, 300, 'M2 auto-open shared workbench settles');
    } catch (error) {
      evidence.autoOpenDebug = {
        last: lastAutoOpen,
        exceptions: [...cdp.exceptions],
        page: await cdp.roomEval(`(() => ({ bodyText: (document.body.innerText || '').slice(0, 1200), frames: [...document.querySelectorAll('iframe')].map((f) => ({ src: f.src, markers: { m2: f.hasAttribute('data-m2-frame'), review: f.hasAttribute('data-dsh-review-frame') } })), tabs: [...document.querySelectorAll('[role="tab"]')].map((t) => t.innerText.trim()) }))()`),
      };
      console.error('AUTO OPEN DEBUG ' + JSON.stringify(evidence.autoOpenDebug).slice(0, 4000));
      throw error;
    }
    await sleep(800);

    const mainInfo = await frameRect(cdp, '[data-m2-frame="true"]');
    if (!mainInfo.ok || !mainInfo.src.includes('/__wb_shell__/shell.html')) throw new Error('shared workbench iframe missing: ' + JSON.stringify(mainInfo));
    env.shellOrigin = new URL(mainInfo.src).origin;
    env.shellCdp = await waitFor(async () => (env.shellCdp ? env.shellCdp : await openFrameTarget('/__wb_shell__/shell.html')), 30000, 250, 'M3 shared workbench frame target');
    await waitCtx(env.shellCdp, env.shellOrigin, '/__wb_shell__/shell.html', 30000);
    await waitCtx(env.shellCdp, env.shellOrigin, ARTIFACT_NAME, 30000);
    await waitFor(async () => Boolean(await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `document.readyState === 'complete' && !!document.querySelector('#headline') && document.querySelector('#headline').innerText.includes('季度增长复盘')`)), 20000, 200, 'real artifact rendered in shared canvas');
    env.reviewCdp = await waitFor(async () => (env.reviewCdp ? env.reviewCdp : await openFrameTarget('/__wb_shell__/review.html')), 30000, 250, 'hidden review drawer target');
    await waitCtx(env.reviewCdp, env.shellOrigin, '/__wb_shell__/review.html', 30000);
    const reviewInitial = await waitReview(cdp, 'drawer shell handshake state', (u) => Array.isArray(u.state.notes) && u.state.notes.length === 0, 20000);
    const before = await annotationShellInfo(cdp);
    evidence.initial = before;

    check('M6d-1', '共享案台仍是右栏唯一成果页签：没有独立评审页签、没有阅看/批注模式属性、没有底部 dock 或旧打开入口',
      before.tabLabels.length === 1 && before.tabLabels[0].includes('共享案台') && before.reviewTabCount === 0 && before.workbenchRootCount === 1
        && before.hasModeAttribute === false && before.modeTabCount === 0 && before.dockCount === 0 && before.openDockCount === 0 && before.oldTabCount === 0,
      before);
    check('M6d-2', '共享案台自建顶部标题行已删除：没有 topbar、没有页内 header/「共享案台」标题，真实成果仍正常占满画布',
      before.topbarCount === 0 && before.headerInWorkbench === 0 && before.sharedTitleText === false && before.topTitleCount === 0
        && before.readFrame === true && before.phase === 'ready' && before.stageRect && before.stageRect.h > 200,
      { topbarCount: before.topbarCount, headerInWorkbench: before.headerInWorkbench, sharedTitleText: before.sharedTitleText, topTitleCount: before.topTitleCount, stageRect: before.stageRect });
    check('M6d-3', '批注 0 时案台旁没有批注入口，批注层默认收起；同源批注列表仍在后台完成握手，没有第二套可见画布',
      before.layerState === 'closed' && before.layerDisplay === 'none' && before.layerVisibleWidth === 0 && before.layerVisibleHeight === 0
        && before.layerAriaHidden === 'true' && before.entry === null && before.reviewFrame === true
        && String(before.reviewSrc).includes('wb-drawer=1') && reviewInitial.shellClass.includes('drawer-only')
        && reviewInitial.toolbarDisplay === 'none' && reviewInitial.docPaneDisplay === 'none' && reviewInitial.cards.length === 0,
      { layer: { state: before.layerState, display: before.layerDisplay, entry: before.entry }, reviewInitial: { shellClass: reviewInitial.shellClass, toolbarDisplay: reviewInitial.toolbarDisplay, docPaneDisplay: reviewInitial.docPaneDisplay, cards: reviewInitial.cards.length } });
    await screenshot(cdp, '00-initial-no-topbar-no-entry-1440.png');

    // ── 第一条批注：点成果元素 → 选区确认后直接就地打开批注编辑器（未点任何底部入口） ──
    const NOTE1 = '主标题把结论藏在后半句，建议把行动主张提前。';
    const NOTE2 = '行动按钮文案不够明确，第一眼不知道点下去会发生什么。';
    await armElementSelection(cdp);
    await clickM3Artifact(cdp, '#headline');
    const auto1 = await waitM3(cdp, 'selection auto-opens in-place annotation composer', (u) => u.selection && u.selection.status === 'selected' && u.selection.stale === '' && u.composer && u.composer.hidden === false, 15000);
    const cr1 = auto1.composer.rect;
    const ar1 = auto1.composer.artifactRect;
    const insideCanvas1 = cr1.w > 0 && cr1.h > 0 && cr1.x >= ar1.x - 1 && cr1.right <= ar1.right + 1 && cr1.y >= ar1.y - 1 && cr1.bottom <= ar1.bottom + 1;
    check('M6d-4', '真实点选成果元素后，不点选区条按钮也自动打开就地批注编辑器；编辑器贴着选区翻转定位并夹在画布内，底部选区条隐藏避免重复入口',
      auto1.selection.status === 'selected' && auto1.selection.hidden === true && auto1.composer.hidden === false
        && ['above', 'below'].includes(auto1.composer.placement) && insideCanvas1 && auto1.annotate && auto1.annotate.hidden === false,
      { selection: auto1.selection, annotate: auto1.annotate, composer: { placement: auto1.composer.placement, label: auto1.composer.label, excerpt: auto1.composer.excerpt, rect: cr1, artifactRect: ar1 } });
    await screenshot(cdp, 'cursor-01-first-selection-auto-composer-1440.png');
    await typeComposer(cdp, NOTE1);
    await clickM3(cdp, '#annotationComposerSave');
    const ps1 = await waitFor(async () => {
      const st = await parentState(cdp);
      return st && st.notes.length === 1 && st.notes[0].status === 'draft' ? st : null;
    }, 12000, 160, 'first note stored in parent review cache');
    const afterSave1 = await waitFor(async () => {
      const info = await annotationShellInfo(cdp);
      return info.entry ? info : null;
    }, 6000, 160, 'annotation entry appears next to canvas after first note');
    await sleep(650);
    const stable1 = await annotationShellInfo(cdp);
    const review1 = await waitReview(cdp, 'first note card appears in hidden layer', (u) => u.cards.length === 1 && u.cards[0].comment === NOTE1 && u.cards[0].status === 'draft', 10000);
    const m3After1 = await waitM3(cdp, 'first annotation pin appears in artifact', (u) => u.pins.length === 1 && u.pins[0].text === '1', 10000);
    const entryRight1 = Math.abs(stable1.entry.rect.right - stable1.stageRect.right) <= 1;
    check('M6d-5', '保存后批注进入唯一 store（draft）并出现编号 1 标记；案台右侧才出现批注入口「批注 1」，批注层保持关闭、不自动弹出',
      ps1.notes[0].comment === NOTE1 && ps1.notes[0].number === 1 && review1.cards.length === 1 && review1.cards[0].number === '1'
        && m3After1.pins.length === 1 && m3After1.pins[0].id === ps1.notes[0].id
        && stable1.layerState === 'closed' && stable1.layerDisplay === 'none' && stable1.layerVisibleWidth === 0 && stable1.layerVisibleHeight === 0
        && stable1.entry && stable1.entry.expanded === 'false' && stable1.entry.text === '批注 1' && entryRight1,
      { parentNote: { id: ps1.notes[0].id, number: ps1.notes[0].number, comment: ps1.notes[0].comment, status: ps1.notes[0].status }, pin: m3After1.pins[0], entry: stable1.entry, stageRight: stable1.stageRect.right, layerState: stable1.layerState });
    await screenshot(cdp, '01-first-note-layer-stays-closed-1440.png');

    // ── 点案台旁的批注入口：层按内容自然高度展开（短内容不占满），再点收起 ──
    await clickSelector(cdp, '[data-m2-annotation-entry]', 'open annotation layer after first note');
    const opened1 = await waitLayerOpen(cdp);
    const reviewOpen1 = await waitReview(cdp, 'first note card visible when layer opens', (u) => u.cards.length === 1 && u.cards[0].comment === NOTE1, 8000);
    const stage1 = opened1.info.stageRect;
    const avail1 = Math.floor(stage1.h) - 20;
    const natural1 = opened1.info.layerVisibleHeight;
    const insideLayer1 = opened1.info.layerRect.y >= stage1.y + 9 && opened1.info.layerRect.bottom <= stage1.bottom - 9;
    const layerRight1 = Math.abs(opened1.info.layerRect.right - stage1.right) <= 1;
    const adjacent1 = opened1.info.entry && opened1.info.entry.expanded === 'true'
      && opened1.info.entry.rect.right <= opened1.info.layerRect.x + 1 && opened1.info.entry.rect.right >= opened1.info.layerRect.x - 2;
    const fits1 = opened1.metrics.listScrollHeight <= opened1.metrics.listClientHeight + 1;
    check('M6d-6', '点案台旁的「批注 1」入口后，批注层以 role=dialog、aria-modal=false 打开并紧贴画布右侧；当前短列表按内容自然高度展开，不占满页面、无需滚动',
      opened1.info.layerState === 'open' && opened1.info.layerDisplay !== 'none' && opened1.info.layerAriaHidden === 'false'
        && opened1.info.layerRole === 'dialog' && opened1.info.layerAriaModal === 'false'
        && natural1 > 120 && natural1 < avail1 - 20 && insideLayer1 && layerRight1 && adjacent1 && fits1
        && reviewOpen1.cards.length === 1 && reviewOpen1.cards[0].comment === NOTE1
        && opened1.info.entry.text === '收起批注 1',
      { layerRect: opened1.info.layerRect, stageRect: stage1, avail: avail1, naturalHeight: natural1, entry: opened1.info.entry,
        list: { scrollHeight: opened1.metrics.listScrollHeight, clientHeight: opened1.metrics.listClientHeight, overflowY: opened1.metrics.listOverflowY },
        insideLayer1, layerRight1, adjacent1 });
    await screenshot(cdp, '02-first-note-layer-natural-height-1440.png');

    await clickSelector(cdp, '[data-m2-annotation-entry]', 'collapse layer after first note');
    const closed1 = await waitLayerClosed(cdp);
    const closedEntryRight1 = Math.abs(closed1.entry.rect.right - closed1.stageRect.right) <= 1;
    check('M6d-7', '再次点入口可收起批注层并回到画布右缘：aria-hidden=true、display none、无可见高度；成果与批注 1 保留，收起不丢内容',
      closed1.layerAriaHidden === 'true' && closed1.layerState === 'closed' && closed1.entry.expanded === 'false'
        && closed1.entry.text === '批注 1' && closedEntryRight1 && closed1.readFrame === true && closed1.phase === 'ready'
        && (await parentState(cdp)).notes.length === 1,
      { entry: closed1.entry, layer: { state: closed1.layerState, display: closed1.layerDisplay, ariaHidden: closed1.layerAriaHidden }, stageRight: closed1.stageRect.right });
    await screenshot(cdp, '03-first-note-layer-collapsed-again-1440.png');

    // ── 第二条批注：层收起时仍可选区并自动打开编辑器；保存后不自动弹出，入口计数与按需高度增长 ──
    await armElementSelection(cdp);
    await clickM3Artifact(cdp, '#cta');
    const auto2 = await waitM3(cdp, 'second selection auto-opens composer while layer closed', (u) => u.selection && u.selection.status === 'selected' && u.selection.stale === '' && u.composer && u.composer.hidden === false, 15000);
    await typeComposer(cdp, NOTE2);
    await clickM3(cdp, '#annotationComposerSave');
    const ps2 = await waitFor(async () => {
      const st = await parentState(cdp);
      return st && st.notes.length === 2 ? st : null;
    }, 12000, 160, 'second note stored');
    await sleep(650);
    const stable2 = await waitFor(async () => {
      const info = await annotationShellInfo(cdp);
      return info.entry && info.entry.text === '批注 2' ? info : null;
    }, 6000, 160, 'annotation entry updates to two notes');
    const review2 = await waitReview(cdp, 'second note card stored', (u) => u.cards.length === 2 && u.cards.some((c) => c.number === '2' && c.comment === NOTE2), 10000);
    const m3After2 = await waitM3(cdp, 'two pins appear', (u) => u.pins.length === 2 && u.pins.some((p) => p.text === '2'), 10000);
    check('M6d-8', '第二条批注仍在层收起时从真实选区就地创建成功；两条 draft 编号 1/2，入口变「批注 2」并保持关闭，画布与编号标记未被遮挡',
      auto2.composer.hidden === false && ps2.notes.length === 2 && ps2.notes.every((n) => n.status === 'draft') && ps2.notes.map((n) => n.number).join(',') === '1,2'
        && review2.cards.length === 2 && m3After2.pins.map((p) => p.text).sort().join(',') === '1,2'
        && stable2.layerState === 'closed' && stable2.layerDisplay === 'none' && stable2.entry.expanded === 'false'
        && stable2.workbenchRootCount === 1 && stable2.reviewTabCount === 0,
      { notes: ps2.notes.map((n) => ({ id: n.id, number: n.number, status: n.status, comment: n.comment })), cards: review2.cards, pins: m3After2.pins, entry: stable2.entry, layerState: stable2.layerState });
    await screenshot(cdp, '04-two-notes-layer-still-closed-1440.png');

    await clickSelector(cdp, '[data-m2-annotation-entry]', 'open annotation layer after second note');
    const opened2 = await waitLayerOpen(cdp);
    const reviewOpen2 = await waitReview(cdp, 'two cards present in open layer', (u) => u.cards.length === 2, 8000);
    const natural2 = opened2.info.layerVisibleHeight;
    const fits2 = opened2.metrics.listScrollHeight <= opened2.metrics.listClientHeight + 1;
    const stage2 = opened2.info.stageRect;
    const avail2 = Math.floor(stage2.h) - 20;
    check('M6d-9', '重新打开批注层时两条批注都在；层高随内容从 1 条到 2 条自然增长且仍低于页面可用高度，不写死全高也不截断内容',
      opened2.info.layerState === 'open' && opened2.info.entry.expanded === 'true' && opened2.info.entry.text === '收起批注 2'
        && reviewOpen2.cards.length === 2 && natural2 > natural1 && natural2 < avail2 - 20 && fits2
        && opened2.info.layerRect.y >= stage2.y + 9 && opened2.info.layerRect.bottom <= stage2.bottom - 9,
      { oneNoteHeight: natural1, twoNoteHeight: natural2, avail: avail2, list: { scrollHeight: opened2.metrics.listScrollHeight, clientHeight: opened2.metrics.listClientHeight }, fits2 });
    await screenshot(cdp, '05-two-notes-layer-grown-with-content-1440.png');

    await clickSelector(cdp, '[data-m2-annotation-entry]', 'collapse layer before more annotations');
    await waitLayerClosed(cdp);

    // ── 超过页面高度的长列表：继续用同一真实交互追加到 10 条，层高应被封顶且内部可滚动 ──
    const LONG_NOTE = '这条批注用来检查批注层的自然高度与页面可用高度之间的关系，内容足够长以触发多行换行，并确认超出只在层内滚动而不会撑破页面。';
    const targets = ['#metric', '#headline', '#cta'];
    for (let i = 3; i <= 10; i += 1) {
      await armElementSelection(cdp);
      await clickM3Artifact(cdp, targets[(i - 3) % targets.length]);
      await waitM3(cdp, 'selection auto-opens composer for note ' + i, (u) => u.selection && u.selection.status === 'selected' && u.composer && u.composer.hidden === false, 15000);
      await typeComposer(cdp, '第 ' + i + ' 条：' + LONG_NOTE + LONG_NOTE);
      await clickM3(cdp, '#annotationComposerSave');
      await waitFor(async () => {
        const st = await parentState(cdp);
        return st && st.notes.length === i ? st : null;
      }, 12000, 160, 'note ' + i + ' stored');
      await waitM3(cdp, 'note ' + i + ' saved and pin shown', (u) => u.composer && u.composer.hidden === true && u.pins.length === i, 12000);
    }
    await sleep(700);
    const ps10 = await parentState(cdp);
    const stable10 = await waitFor(async () => {
      const info = await annotationShellInfo(cdp);
      return info.entry && info.entry.text === '批注 10' ? info : null;
    }, 6000, 160, 'annotation entry counts ten notes');
    const m3After10 = await m3Ui(cdp);
    const review10 = await waitReview(cdp, 'all ten notes retained in unique store', (u) => u.cards.length === 10, 10000);
    check('M6d-10', '追加到 10 条长批注期间，层始终不自动弹出；入口更新为「批注 10」，同一 review store 保留 10 条 draft 与 1–10 连续编号，成果上标记齐全',
      ps10.notes.length === 10 && ps10.notes.every((n) => n.status === 'draft') && ps10.notes.map((n) => n.number).join(',') === '1,2,3,4,5,6,7,8,9,10'
        && review10.cards.length === 10 && m3After10.pins.length === 10 && stable10.layerState === 'closed' && stable10.layerDisplay === 'none'
        && stable10.entry.expanded === 'false' && stable10.entry.text === '批注 10',
      { count: ps10.notes.length, numbers: ps10.notes.map((n) => n.number), cards: review10.cards.length, pins: m3After10.pins.length, entry: stable10.entry, layerState: stable10.layerState });
    await screenshot(cdp, '06-ten-notes-entry-with-layer-closed-1440.png');

    await clickSelector(cdp, '[data-m2-annotation-entry]', 'open annotation layer with overflowing list');
    const openedFull = await waitLayerOpen(cdp);
    const reviewFull = await waitReview(cdp, 'ten cards present in capped layer', (u) => u.cards.length === 10, 8000);
    const stageFull = openedFull.info.stageRect;
    const availFull = Math.floor(stageFull.h) - 20;
    const cappedHeight = openedFull.info.layerVisibleHeight;
    const fm = openedFull.metrics;
    const listScrolls = fm.listOverflowY === 'auto' && fm.listScrollHeight > fm.listClientHeight + 20;
    const footerVisible = fm.footerRect && fm.footerRect.bottom <= fm.railRect.bottom + 1 && fm.footerRect.y >= fm.railRect.y && fm.footerRect.h > 0;
    const noPageOverflow = openedFull.info.layerRect.bottom <= openedFull.info.viewport.h + 0.5
      && fm.documentElementClientHeight <= openedFull.info.viewport.h && fm.bodyScrollHeight <= openedFull.info.viewport.h + 1;
    check('M6d-11', '10 条长批注使自然内容超过页面时，批注层高度被封顶在案台可用高度（不超页面），底部页脚仍可见，超出内容只在层内纵向滚动',
      openedFull.info.layerState === 'open' && Math.abs(cappedHeight - availFull) <= 1 && cappedHeight > natural2
        && openedFull.info.layerRect.y >= stageFull.y + 9 && openedFull.info.layerRect.bottom <= stageFull.bottom - 9
        && listScrolls && footerVisible && noPageOverflow && reviewFull.cards.length === 10,
      { cappedHeight, availFull, natural2, layerRect: openedFull.info.layerRect, stageRect: stageFull, viewport: openedFull.info.viewport,
        list: { scrollHeight: fm.listScrollHeight, clientHeight: fm.listClientHeight, overflowY: fm.listOverflowY }, footerRect: fm.footerRect, railRect: fm.railRect,
        bodyScrollHeight: fm.bodyScrollHeight, documentElementClientHeight: fm.documentElementClientHeight, listScrolls, footerVisible, noPageOverflow });
    await screenshot(cdp, '07-ten-notes-layer-capped-inner-scroll-1440.png');

    // ── Escape 关闭层：不丢 10 条批注，入口回到画布右缘 ──
    await keyShortcut(cdp, { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    const closedEsc = await waitLayerClosed(cdp);
    const postEsc = await parentState(cdp);
    check('M6d-12', '焦点在案台旁入口时按 Escape 可关闭批注层：aria-hidden=true、入口回画布右缘，10 条批注与文案编号完整保留',
      closedEsc.layerAriaHidden === 'true' && closedEsc.entry.expanded === 'false' && closedEsc.entry.text === '批注 10'
        && closedEsc.readFrame === true && postEsc.notes.length === 10 && Math.abs(closedEsc.entry.rect.right - closedEsc.stageRect.right) <= 1,
      { layerState: closedEsc.layerState, ariaHidden: closedEsc.layerAriaHidden, entry: closedEsc.entry, notes: postEsc.notes.length });
    await screenshot(cdp, '08-escape-closed-layer-ten-notes-preserved-1440.png');

    // ── 真实成果保持只读：批注 UI 没有改动或写回成果文件 ──
    const finalState = await parentState(cdp);
    check('M6d-13', '全程批注交互不改写入口 HTML 与引用资源（字节与权限不变），未触发任何自动写回',
      readEntryBytes().equals(Buffer.from(FIXTURE_HTML)) && readStyleBytes().equals(baseStyle) && readScriptBytes().equals(baseScript) && entryMode() === baseMode
        && finalState.writeback && !finalState.writeback.last,
      { entryUnchanged: readEntryBytes().equals(Buffer.from(FIXTURE_HTML)), styleUnchanged: readStyleBytes().equals(baseStyle), scriptUnchanged: readScriptBytes().equals(baseScript), modeUnchanged: entryMode() === baseMode, writeback: finalState.writeback });
    const exceptions = [...cdp.exceptions, ...(env.shellCdp ? env.shellCdp.exceptions : []), ...(env.reviewCdp ? env.reviewCdp.exceptions : [])].slice(-12);
    const finalInfo = await annotationShellInfo(cdp);
    check('M6d-14', '整个真机流程没有未捕获页面异常；主窗始终只有共享案台与它内嵌的同源就地批注 UI，没有出现第二套可见成果画布',
      exceptions.length === 0 && finalInfo.workbenchRootCount === 1 && finalInfo.reviewTabCount === 0 && finalInfo.topbarCount === 0,
      { exceptions, workbenchRootCount: finalInfo.workbenchRootCount, reviewTabCount: finalInfo.reviewTabCount, topbarCount: finalInfo.topbarCount });
    evidence.finalInfo = finalInfo;
    evidence.finalCards = (await reviewUi(cdp)).cards.map((c) => ({ number: c.number, status: c.status, commentLength: c.comment.length }));
    evidence.checks = checks; evidence.finishedAt = new Date().toISOString();
    evidence.ok = checks.length > 0 && checks.every((c) => c.pass);
    writeFileSync(join(OUT, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
    const passed = checks.filter((c) => c.pass).length;
    log(`\n${evidence.ok ? '✅' : '❌'} M6d live checks: ${passed}/${checks.length}`);
    if (!evidence.ok) process.exitCode = 1;
  } catch (error) {
    evidence.error = String(error && error.stack || error);
    evidence.checks = checks; evidence.finishedAt = new Date().toISOString(); evidence.ok = false;
    writeFileSync(join(OUT, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
    console.error('M6d live harness failed:', error);
    process.exitCode = 1;
  } finally {
    try { chrome?.cdp?.close(); chrome?.child?.kill('SIGTERM'); } catch { /* ignore */ }
    try { env.shellCdp?.close(); env.reviewCdp?.close(); } catch { /* ignore */ }
    try { dsh?.child?.kill('SIGTERM'); } catch { /* ignore */ }
    if (!KEEP) { await sleep(600); try { rmSync(env.runRoot, { recursive: true, force: true }); } catch { /* ignore */ } }
    else log('kept run root: ' + env.runRoot);
  }
}

main();
