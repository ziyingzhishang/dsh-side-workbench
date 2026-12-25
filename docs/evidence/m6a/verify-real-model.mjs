#!/usr/bin/env node
// M6a 当前模型验收：真实聊天模型回执 → 合法改稿建议 → 逐条写回/冲突/撤销/重启持久化。
// 隔离 DSH_HOME + 临时 DSH + headless Chrome/CDP，加载本仓两个现有包；不触碰真实工作区与成果。
// 隔离 profile 显式使用当前桌面会话的模型路由 foohoo/deepseek-v4-flash（high），凭据来自本机 DSH。
// 与 verify-live.mjs 的关键区别：不向聊天 DOM 注入任何助手回执；只等待并观察真实模型回复。
// 场景：
//   S2 助手回执携带 change（改稿建议）→ 不自动写文件；逐条「应用此建议」按钮；changeStatus=ready。
//   S3 真实点击应用 → 仅入口 HTML 精确写回；applied 保留；版本立即提交；撤销按钮出现；不可重复写回。
//   S4 旧 baseRevision 冲突 → 服务拒绝（WRITEBACK_BASE_STALE），磁盘保持外部内容。
//   S5 撤销 → 字节恢复；status=undone；canUndo=false；二次撤销 WRITEBACK_NO_UNDO；文件权限保持。
//   S6 重启 → writeback 状态与历史/版本持久化；重启后仍可撤销。
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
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
const OUT = process.env.M6A_REAL_OUT || join(HERE, 'out-real-model');
const KEEP = process.argv.includes('--keep');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const checks = [];
const evidence = { startedAt: new Date().toISOString(), suite: 'dsh-review-workbench M6a 当前模型验收（真实回执/写回/撤销/持久化）', ok: false };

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

const env = { runRoot: '', repo: '', workspace: '', home: '', url: '', origin: '', dshPort: 0, debugPort: 0, wbPort: 0, dshLog: '', chromeLog: '', sessionId: '', artifactId: '', shellOrigin: '', shellCdp: null };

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
  // 显式带入当前桌面会话使用的模型路由与提供方，不使用隔离 profile 的空默认配置。
  // 只引用本机已有凭据引用 FOOHOO_API_KEY；凭据文件由 main 以 0600 复制到隔离 home。
  writeFileSync(join(web, 'cordis.patch.yml'), [
    '- id: llm-pi-ai',
    '  name: "@deepseek-ai/dsh-llm-pi-ai"',
    '  config:',
    '    providers:',
    '      foohoo:',
    '        apiKeyEnv: FOOHOO_API_KEY',
    '        api: openai-completions',
    '        baseURL: https://iris.ifoohoo.com:8443/v1',
    '        models:',
    '          - id: deepseek-v4-flash',
    '            name: deepseek-v4-flash',
    '            input:',
    '              - text',
    '              - image',
    '            reasoningEfforts:',
    '              low: low',
    '              medium: medium',
    '              high: high',
    '- id: agent-default-model',
    '  name: "@deepseek-ai/dsh-agent-default-model"',
    '  config:',
    '    provider: foohoo',
    '    model: deepseek-v4-flash',
    '    reasoningEffort: high',
    '',
  ].join('\n'));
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
  const child = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${env.debugPort}`, `--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-background-networking', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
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
      changeCards: [...document.querySelectorAll('.change-card')].map((c) => ({
        noteId: (c.closest('.note-card') || {}).getAttribute('data-note-id'), status: c.getAttribute('data-status'),
        revisionStale: c.getAttribute('data-revision-stale'), staleText: (c.querySelector('.change-card__stale') || {}).innerText || '',
      })),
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

function collectModelEvidence() {
  const sessionsRoot = join(env.home, 'sessions');
  const files = [];
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.zstd')) files.push(full);
    }
  };
  walk(sessionsRoot);
  const routes = new Map();
  const assistantTexts = [];
  for (const file of files) {
    let text = '';
    try { text = execFileSync('zstdcat', [file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); } catch { continue; }
    for (const line of text.split('\n')) {
      // 不同版本/进程写出的 JSON 可能有空格（"type": "x"）或无空格（"type":"x"）。
      if (!line.includes('"request/header"') && !line.includes('"assistant/message"')) continue;
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (row.type === 'request/header') {
        const config = row.data && row.data.header && row.data.header.config;
        if (config) routes.set(JSON.stringify(config), config);
      } else if (row.type === 'assistant/message') {
        const content = (row.data && row.data.message && row.data.message.content) || [];
        const blocks = content.filter((part) => part && part.type === 'text' && typeof part.text === 'string').map((part) => part.text);
        if (blocks.length) assistantTexts.push(blocks.join('\n').slice(0, 30000));
      }
    }
  }
  return { sessionFiles: files.length, requestConfigs: [...routes.values()], assistantTexts };
}

async function main() {
  rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
  if (!existsSync(DSH_APP) || !existsSync(CHROME) || !existsSync(PLUGIN)) throw new Error('missing prerequisite');
  env.runRoot = mkdtempSync(join(tmpdir(), 'dsh-m6a-'));
  env.workspace = join(env.runRoot, 'workspace'); mkdirSync(env.workspace, { recursive: true });
  env.home = join(env.runRoot, 'home'); mkdirSync(env.home, { recursive: true });
  const userCredentials = join(homedir(), '.dsh', '.credentials.yaml');
  if (existsSync(userCredentials)) { cpSync(userCredentials, join(env.home, '.credentials.yaml')); chmodSync(join(env.home, '.credentials.yaml'), 0o600); }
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
  evidence.environment = { dshPort: env.dshPort, wbPort: env.wbPort, workspace: env.workspace, fixture: ARTIFACT_NAME, style: STYLE_NAME, script: SCRIPT_NAME, isolatedHome: env.home };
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
    if (!env.artifactId) { const st = await fileApi(cdp, 'GET', '/api/dsh-workbench/m2/state?session=' + encodeURIComponent(env.sessionId)); env.artifactId = st.body && st.body.state && st.body.state.currentId; evidence.entryState = st.body && st.body.state; }
    if (!env.artifactId) throw new Error('artifact id not resolved');

    await waitFor(async () => {
      const st = await fileApi(cdp, 'GET', '/api/dsh-workbench/m2/state?session=' + encodeURIComponent(env.sessionId));
      const state = st.body && st.body.ok ? st.body.state : null;
      const settled = Boolean(state && state.openSeq === state.ackedOpenSeq);
      const defaultTab = Boolean(await cdp.roomEval(`!!document.querySelector('[data-m2-frame="true"]')`));
      return settled && defaultTab;
    }, 30000, 300, 'M2 auto-open tab settles before opening review tab');
    await sleep(800);
    await waitFor(async () => Boolean(await cdp.roomEval(`!!document.querySelector('[data-dsh-review-dock="true"]')`)), 30000, 250, 'review dock visible');
    const dock = JSON.parse(await cdp.roomEval(`(() => { const el = document.querySelector('[data-dsh-review-dock="true"]'); const r = el.getBoundingClientRect(); return JSON.stringify({ session: el.getAttribute('data-dsh-review-dock-session'), hasActions: !!(window.__dshReviewWorkbench && window.__dshReviewWorkbench.hasActions(${JSON.stringify(env.sessionId)})), w: r.width, h: r.height }); })()`));
    check('A1', '真实 DSH 输入区 dock 挂载并绑定当前会话', dock.session === env.sessionId && dock.w > 80 && dock.h > 20, dock);

    await clickSelector(cdp, '[data-dsh-review-open="true"]', 'open review workbench');
    await waitFor(async () => Boolean(await cdp.roomEval(`!!(window.__dshReviewWorkbench && window.__dshReviewWorkbench.hasActions(${JSON.stringify(env.sessionId)}))`)), 15000, 200, 'review tab mounted');
    await waitFor(async () => { const f = await topFrameRect(cdp); return f.ok && f.src.includes('/__wb_shell__/review.html') && f.right <= f.vw + 1; }, 15000, 200, 'review iframe mounted');
    env.shellOrigin = new URL((await topFrameRect(cdp)).src).origin;
    env.shellCdp = await waitFor(async () => {
      if (env.shellCdp) return env.shellCdp;
      const client = await openShellTarget();
      return client || null;
    }, 30000, 250, 'review shell OOPIF target');
    await waitCtx(env.shellCdp, env.shellOrigin, '/__wb_shell__/review.html', 30000);
    await waitShell(cdp, 'review shell mounted', (u) => !!u.state && u.title.length > 0, 20000);
    const artifactSrc = await shellEval(cdp, `document.getElementById('artifactFrame').src`);
    await waitCtx(env.shellCdp, env.shellOrigin, ARTIFACT_NAME, 30000);
    await waitFor(async () => Boolean(await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `document.readyState === 'complete' && !!document.querySelector('#headline') && document.querySelector('#headline').innerText.includes('季度增长复盘')`)), 20000, 200, 'real artifact rendered');
    const sameOrigin = JSON.parse(await shellEval(cdp, `(() => { try { const f = document.getElementById('artifactFrame'); return JSON.stringify({ href: f.contentWindow.location.href, title: f.contentDocument.title, headline: f.contentDocument.querySelector('#headline').innerText }); } catch (e) { return JSON.stringify({ error: String(e) }); } })()`));
    evidence.sameOrigin = sameOrigin;
    check('B1', '评审壳与真实成果同源并加载了带引用资源的 HTML', sameOrigin.title === 'M6a 真实成果夹具' && sameOrigin.headline.includes('季度增长复盘'), sameOrigin);
    await screenshot(cdp, '00-overview-1440.png');

    // 三条批注（全部纳入本批）
    await clickArtifact(cdp, '#headline');
    await waitShell(cdp, 'composer opens for headline', (u) => !!u.state.composer && u.state.composer.anchor.selector === '#headline');
    await insertText(cdp, '主标题把结论藏在后半句，建议把行动主张提前。');
    await clickShell(cdp, '[data-action="add-note"]');
    await waitShell(cdp, 'note 1 saved', (u) => u.notes.length === 1 && u.notes[0].status === 'draft', 8000);
    await clickArtifact(cdp, '#cta');
    await waitShell(cdp, 'composer opens for cta', (u) => !!u.state.composer && u.state.composer.anchor.selector === '#cta');
    await clickShell(cdp, '#composerText');
    await insertText(cdp, '行动按钮文案不够明确，第一眼不知道点下去发生什么。');
    await pressSubmitShortcut(cdp);
    await waitShell(cdp, 'note 2 saved', (u) => u.notes.length === 2 && u.notes[1].status === 'draft');
    await clickArtifact(cdp, '#metric');
    await waitShell(cdp, 'composer opens for metric', (u) => !!u.state.composer && u.state.composer.anchor.selector === '#metric');
    await clickShell(cdp, '#composerText');
    await insertText(cdp, '增长口径需要说明，避免被误读为整体营收增长。');
    await clickShell(cdp, '[data-action="add-note"]');
    await waitShell(cdp, 'note 3 saved', (u) => u.notes.length === 3);
    check('C1', '三条批注已创建并全部纳入本批', (await shellUi(cdp)).state.notes.every((n) => n.include !== false) && (await shellUi(cdp)).state.notes.length === 3, { notes: (await shellUi(cdp)).stateNotes.map((n) => ({ id: n.id, status: n.status })) });

    // 提交本批
    await clickShell(cdp, '[data-action="submit-batch"]');
    await sleep(900);
    let ps = await waitFor(async () => { const st = await parentState(cdp); return st && st.batches.length === 1 && ['submitted', 'replied', 'error-ai', 'error'].includes(st.batches[0].status) ? st : null; }, 15000, 200, 'batch observed in parent').catch(async () => await parentState(cdp));
    const batch = ps && ps.batches[0];
    if (!batch) throw new Error('no batch observed after submit');
    const baseRevision = typeof batch.baseRevision === 'string' ? batch.baseRevision : '';
    check('F1', '提交本批并捕获当前真实 baseRevision', !!batch && batch.noteIds.length === 3 && /^rv-[0-9a-f]{64}$/.test(baseRevision), { batchId: batch.id, status: batch.status, noteIds: batch.noteIds, baseRevision });
    await screenshot(cdp, '01-submitted-1440.png');

    // S2 真实模型回执：不注入夹具，等待聊天模型自行回复并让现有监听器解析。
    log('  waiting for REAL model reply (no DOM injection)...');
    const chatSnapshot = async () => JSON.parse(await cdp.roomEval(`(() => { const nodes = [...document.querySelectorAll('[data-chat-flow-kind]')]; return JSON.stringify({ nodes: nodes.map((el) => ({ kind: el.getAttribute('data-chat-flow-kind'), text: (el.innerText || '').slice(0, 30000) })), fixtureNodes: document.querySelectorAll('[data-m6a-fixture]').length }); })()`));
    try {
      ps = await waitFor(async () => {
        const st = await parentState(cdp);
        const b = st && st.batches && st.batches[0];
        return b && ['replied', 'error-ai', 'error'].includes(b.status) ? st : null;
      }, 240000, 750, 'real model reply mapped in parent');
    } catch (error) {
      evidence.chatOnTimeout = await chatSnapshot();
      evidence.parentStateOnTimeout = await parentState(cdp).catch(() => null);
      evidence.modelOnTimeout = collectModelEvidence();
      await screenshot(cdp, '01b-real-model-timeout.png').catch(() => {});
      throw error;
    }
    evidence.chatAfterReply = await chatSnapshot();
    evidence.modelAfterReply = collectModelEvidence();
    evidence.batchAfterReply = ps.batches[0];
    evidence.realReplies = ps.notes.map((n) => ({ id: n.id, status: n.status, reply: n.reply, changeStatus: n.changeStatus, change: n.change || null }));
    log('  real model batch status=' + ps.batches[0].status + ' replyCount=' + ps.batches[0].replyCount);
    check('R1', '当前桌面模型 foohoo/deepseek-v4-flash 实际发起并返回真实回复（非夹具）', evidence.modelAfterReply.requestConfigs.some((c) => c.provider === 'foohoo' && c.model === 'deepseek-v4-flash') && evidence.chatAfterReply.fixtureNodes === 0 && ps.batches[0].status === 'replied', { requestConfigs: evidence.modelAfterReply.requestConfigs, fixtureNodes: evidence.chatAfterReply.fixtureNodes, status: ps.batches[0].status, error: ps.batches[0].error || '' });
    if (ps.batches[0].status !== 'replied') { await screenshot(cdp, '01b-real-model-failed.png').catch(() => {}); throw new Error('real model reply did not map: status=' + ps.batches[0].status + ' error=' + (ps.batches[0].error || '') + ' chat=' + JSON.stringify(evidence.chatAfterReply).slice(0, 3000)); }
    const realReplies = ps.notes.map((n) => ({ id: n.id, status: n.status, reply: n.reply, changeStatus: n.changeStatus, hasChange: !!n.change, change: n.change || null }));
    const actionable = ps.notes.filter((n) => n.change && n.changeStatus === 'ready');
    const noChangeNotes = ps.notes.filter((n) => !n.change);
    evidence.actionable = actionable.map((n) => ({ id: n.id, edits: n.change.edits }));
    check('R2', '真实回执按 noteId 映射到全部三条批注且不丢回执', ps.batches[0].status === 'replied' && realReplies.length === 3 && realReplies.every((n) => ['waiting', 'resolved'].includes(n.status) && n.reply && n.reply.length > 0), realReplies.map((n) => ({ id: n.id, status: n.status, reply: n.reply, changeStatus: n.changeStatus, hasChange: n.hasChange, edits: n.change && n.change.edits })));
    check('R3', '真实模型产出至少两条可用的精确改稿建议（供应用、冲突与撤销验证）', actionable.length >= 2 && actionable.every((n) => n.change && n.change.baseRevision === baseRevision && Array.isArray(n.change.edits) && n.change.edits.length > 0), { actionable: actionable.map((n) => ({ id: n.id, edits: n.change.edits })), count: actionable.length });
    const entryAfterReceipt = readEntryBytes().toString('utf8');
    check('S2-1', '真实回执到达后不自动写文件（入口 HTML 字节未变）', entryAfterReceipt === FIXTURE_HTML, { unchanged: entryAfterReceipt === FIXTURE_HTML });
    const ui2 = await waitShell(cdp, 'shell shows real replies', (u) => u.state.batches[0].status === 'replied' && u.notes.length === 3 && u.notes.every((n) => n.reply.trim().length > 0));
    check('S2-2', '仅带合法 change 的批注显示「应用此建议」按钮，无可应用建议的不显示', actionable.every((n) => ui2.applyButtons.includes(n.id)) && noChangeNotes.every((n) => !ui2.applyButtons.includes(n.id)), { applyButtons: ui2.applyButtons, actionable: actionable.map((n) => n.id), noChange: noChangeNotes.map((n) => n.id) });
    const s2Notes = ui2.stateNotes;
    check('S2-3', '可应用建议的 changeStatus=ready；未带合法建议的为 none', actionable.every((n) => s2Notes.find((x) => x.id === n.id).changeStatus === 'ready') && noChangeNotes.every((n) => s2Notes.find((x) => x.id === n.id).changeStatus === 'none'), s2Notes);
    check('S2-4', '回执初到、与当前修订一致时，不显示「基于旧修订」提示', ui2.changeCards.length === 3 && ui2.changeCards.every((c) => c.revisionStale === 'false' && !c.staleText), ui2.changeCards);
    if (actionable.length < 2) { await screenshot(cdp, '01b-real-model-insufficient-suggestions.png'); throw new Error('real model returned fewer than two applicable suggestions: ' + JSON.stringify(realReplies)); }
    await screenshot(cdp, '02-real-model-replies-ready-1440.png');

    // S3 真实点击模型第一条可用建议「应用此建议」：期望内容由真实回执 edits 推导，不预设文案。
    const primary = actionable[0];
    const secondary = actionable[1];
    const primaryId = primary.id;
    const secondaryId = secondary.id;
    const primaryEdits = primary.change.edits;
    evidence.primary = { noteId: primaryId, edits: primaryEdits };
    evidence.secondary = { noteId: secondaryId, edits: secondary.change.edits };
    const versionsBefore = (await m2State(cdp)).artifact.versions.items.length;
    const frameBeforeApply = (await topFrameRect(cdp)).src;
    await clickShell(cdp, `[data-action="apply-change"][data-note-id="${primaryId}"]`);
    const expectedEntry1 = applyEdits(FIXTURE_HTML, primaryEdits);
    evidence.expectedAfterPrimary = expectedEntry1;
    await waitFor(async () => readEntryBytes().toString('utf8') === expectedEntry1, 15000, 200, 'entry file rewritten by apply');
    await sleep(300);
    const stateAfterApply = await m2State(cdp);
    const newRevision = stateAfterApply.artifact.revision;
    const entryAfterApply = readEntryBytes().toString('utf8');
    check('S3-1', '真实点击应用后仅入口 HTML 按模型提供的精确 edits 变更（oldText→newText）', entryAfterApply === expectedEntry1 && entryAfterApply !== FIXTURE_HTML, { revision: newRevision, edits: primaryEdits });
    check('S3-2', '引用资源 style.css / app.js 字节保持不变', readStyleBytes().equals(baseStyle) && readScriptBytes().equals(baseScript), { styleSame: readStyleBytes().equals(baseStyle), scriptSame: readScriptBytes().equals(baseScript) });
    check('S3-3', '写回后 revision 已更新且版本线立即出现新版本（无 pending：末版本修订=当前修订）', newRevision !== baseRevision && stateAfterApply.artifact.versions.items.length > versionsBefore && stateAfterApply.artifact.versions.items.at(-1).revision === newRevision, { baseRevision, newRevision, versions: stateAfterApply.artifact.versions.items.map((v) => v.number + ':' + v.revision.slice(0, 8)) });
    // 应用成功触发 iframe 自动重载（revision 变化），重连 shell target 再断言 UI
    await reacquireShell(cdp, frameBeforeApply);
    let ui3 = await waitShell(cdp, 'shell shows applied', (u) => u.stateNotes.find((n) => n.id === primaryId).changeStatus === 'applied', 10000);
    check('S3-4', 'UI 中该 note changeStatus=applied，另一条真实建议仍 ready', ui3.stateNotes.find((n) => n.id === primaryId).changeStatus === 'applied' && ui3.stateNotes.find((n) => n.id === secondaryId).changeStatus === 'ready', ui3.stateNotes);
    check('S3-4b', '应用成功后，其余同批 ready 建议显示「基于旧修订」提示（权威状态仍 ready）', ui3.changeCards.filter((c) => ui3.stateNotes.find((n) => n.id === c.noteId).changeStatus === 'ready').every((c) => c.revisionStale === 'true' && c.staleText.includes('旧修订')), ui3.changeCards);
    check('S3-5', '顶部出现「撤销最近一次写回」按钮（可见且可点）', ui3.undoBtn && ui3.undoBtn.hidden === false && ui3.undoBtn.disabled === false && ui3.writeback && ui3.writeback.canUndo === true && ui3.writeback.last && ui3.writeback.last.noteId === primaryId, { undoBtn: ui3.undoBtn, writeback: ui3.writeback });
    const writebackId = ui3.writeback.last.id;
    check('S3-6', '已应用按钮消失，不可重复写回', !ui3.applyButtons.includes(primaryId) && ui3.applyButtons.includes(secondaryId), { applyButtons: ui3.applyButtons });
    const repeatApply = await fileApi(cdp, 'POST', '/api/dsh-workbench/m2/writeback/apply', { sessionId: env.sessionId, artifactId: env.artifactId, noteId: primaryId, baseRevision, edits: primaryEdits });
    check('S3-7', '旧 baseRevision 直接重放 apply 被服务拒绝（WRITEBACK_BASE_STALE）', repeatApply.status === 409 && repeatApply.body && repeatApply.body.error && repeatApply.body.error.code === 'WRITEBACK_BASE_STALE', { status: repeatApply.status, error: repeatApply.body && repeatApply.body.error });
    await screenshot(cdp, '03-applied-1440.png');

    // 父端缓存 applied 状态在 iframe 自动重载后保留（reacquireShell 已完成自动重载后的重连）
    const psReload = await parentState(cdp);
    check('S3-8', 'iframe 自动重载后父端 reviewCache 仍保留 applied 与 writeback', psReload.notes.find((n) => n.id === primaryId).changeStatus === 'applied' && psReload.writeback && psReload.writeback.last && psReload.writeback.last.status === 'applied', { note: psReload.notes.find((n) => n.id === primaryId).changeStatus, writeback: psReload.writeback });
    const diagNote = psReload.notes.find((n) => n.id === primaryId);
    log('  (diag) parentState after apply: changeStatus=' + (diagNote && diagNote.changeStatus) + ' appliedRevision=' + (diagNote && diagNote.appliedRevision) + ' writeback.last.status=' + (psReload.writeback && psReload.writeback.last && psReload.writeback.last.status));

    // S4 过期/冲突：外部写入入口为另一合法文本，再点第二条（旧 baseRevision）
    const externalText = FIXTURE_HTML.replace('这不是一份只汇报数字的材料', '这是测试外部写入产生的另一个合法文本');
    const frameBeforeExternal = (await topFrameRect(cdp)).src;
    writeFileSync(fixturePath, externalText);
    await waitFor(async () => { const st = await m2State(cdp); return st && st.artifact.revision !== newRevision; }, 15000, 300, 'watcher observes external write (revision changed)');
    await sleep(400);
    const stateAfterExternal = await m2State(cdp);
    const externalRevision = stateAfterExternal.artifact.revision;
    check('S4-1', '外部写入被 watcher 观测，revision 已变化', externalRevision !== newRevision && externalRevision !== baseRevision, { externalRevision });
    await reacquireShell(cdp, frameBeforeExternal);
    await clickShell(cdp, `[data-action="apply-change"][data-note-id="${secondaryId}"]`);
    let ui4 = await waitShell(cdp, 'second apply shows conflict', (u) => u.stateNotes.find((n) => n.id === secondaryId).changeStatus === 'conflict', 10000);
    check('S4-2', '旧 baseRevision 应用被服务拒绝，UI 显示冲突且不丢批注/真实回执', ui4.stateNotes.find((n) => n.id === secondaryId).changeStatus === 'conflict' && ui4.stateNotes.find((n) => n.id === secondaryId).changeMessage && ui4.notes.find((n) => n.id === secondaryId).reply.trim().length > 0 && ui4.stateNotes.length === 3, ui4.stateNotes.find((n) => n.id === secondaryId));
    check('S4-3', '磁盘保持外部内容，不产生错误写回', readEntryBytes().toString('utf8') === externalText, { diskKeepsExternal: readEntryBytes().toString('utf8') === externalText });
    await screenshot(cdp, '04-conflict-1440.png');

    // 撤销前把入口恢复到第一次写回后（r1）的精确字节，让撤销有合法的 toRevision 可回
    const frameBeforeRestore = (await topFrameRect(cdp)).src;
    writeFileSync(fixturePath, expectedEntry1);
    await waitFor(async () => { const st = await m2State(cdp); return st && st.artifact.revision === newRevision; }, 15000, 300, 'entry restored to r1 (revision back)');
    await sleep(400);
    await reacquireShell(cdp, frameBeforeRestore);

    // S5 撤销
    const frameBeforeUndo = (await topFrameRect(cdp)).src;
    await clickShell(cdp, '#undoWritebackBtn');
    await waitFor(async () => readEntryBytes().toString('utf8') === FIXTURE_HTML, 15000, 200, 'entry restored to base by undo');
    await sleep(300);
    const stateAfterUndo = await m2State(cdp);
    const undoWb = stateAfterUndo.writeback;
    await reacquireShell(cdp, frameBeforeUndo);
    let ui5 = await waitShell(cdp, 'shell shows undone', (u) => u.writeback && u.writeback.last && u.writeback.last.status === 'undone', 10000);
    check('S5-1', '撤销后入口恢复为第一次写回前字节', readEntryBytes().toString('utf8') === FIXTURE_HTML, {});
    check('S5-2', 'state.writeback.last.status==="undone" 且 canUndo=false', undoWb.canUndo === false && undoWb.last && undoWb.last.status === 'undone' && undoWb.last.noteId === primaryId, undoWb);
    check('S5-3', 'UI applied 状态回到 ready 且可重新应用（撤销按钮消失/禁用）', ui5.stateNotes.find((n) => n.id === primaryId).changeStatus === 'ready' && ui5.applyButtons.includes(primaryId) && ui5.undoBtn && (ui5.undoBtn.hidden === true || ui5.undoBtn.disabled === true), { stateNotes: ui5.stateNotes, undoBtn: ui5.undoBtn, applyButtons: ui5.applyButtons });
    check('S5-3b', '撤销后修订回到原值，「基于旧修订」提示消失、建议恢复可应用', ui5.changeCards.filter((c) => ui5.stateNotes.find((n) => n.id === c.noteId).changeStatus === 'ready').every((c) => c.revisionStale === 'false' && !c.staleText), ui5.changeCards);
    const secondUndo = await fileApi(cdp, 'POST', '/api/dsh-workbench/m2/writeback/undo', { sessionId: env.sessionId, artifactId: env.artifactId, writebackId });
    check('S5-4', '第二次直接 POST undo 返回 WRITEBACK_NO_UNDO', secondUndo.status === 409 && secondUndo.body && secondUndo.body.error && secondUndo.body.error.code === 'WRITEBACK_NO_UNDO', { status: secondUndo.status, error: secondUndo.body && secondUndo.body.error });
    check('S5-5', '撤销后文件权限保持不变', entryMode() === baseMode, { mode: entryMode().toString(8), baseMode: baseMode.toString(8) });
    await screenshot(cdp, '05-undone-1440.png');

    // S6 持久化准备：再次成功写回同一条真实建议（撤销后内容已恢复 base，primary 重新可应用），让重启后 canUndo=true
    await clickShell(cdp, `[data-action="apply-change"][data-note-id="${primaryId}"]`);
    await waitFor(async () => readEntryBytes().toString('utf8') === expectedEntry1, 15000, 200, 're-apply writes entry again');
    await sleep(300);
    const stateBeforeRestart = await m2State(cdp);
    const writebackBeforeRestart = stateBeforeRestart.writeback;
    check('S6-1', '重启前完成一次成功写回（canUndo=true，status=applied）', writebackBeforeRestart.canUndo === true && writebackBeforeRestart.last && writebackBeforeRestart.last.status === 'applied' && writebackBeforeRestart.last.noteId === primaryId, writebackBeforeRestart);
    const versionsCountBeforeRestart = stateBeforeRestart.artifact.versions.items.length;
    const historyCountBeforeRestart = stateBeforeRestart.artifact.history.length;
    const writebackIdBeforeRestart = writebackBeforeRestart.last.id;

    // 重启 DSH（保持同一 fixture 与 profile；复用重启前原 sessionId，并显式点击原会话行重新装载进 Host sessions 表）
    await killTree(dsh.child);
    await sleep(800);
    env.dshPort = await freePort();
    dsh = await startDsh(env.home);
    env.url = dsh.url; env.origin = new URL(dsh.url).origin;
    log('DSH restarted at ' + env.origin + ' (port ' + env.dshPort + ')');
    await cdp.navigate(env.url);
    await sleep(900);
    const restartDialog = JSON.parse(await cdp.roomEval(`(() => { const d = document.querySelector('[role=dialog]'); if (!d) return JSON.stringify({ state: 'none' }); const b = [...d.querySelectorAll('button')].find((x) => /关闭|close/i.test((x.getAttribute('aria-label') || '') + ' ' + (x.getAttribute('title') || '') + ' ' + x.innerText)); if (!b) return JSON.stringify({ state: 'no-button', text: d.innerText.slice(0, 160) }); b.click(); return JSON.stringify({ state: 'closed' }); })()`));
    log('  restart dialog: ' + JSON.stringify(restartDialog));
    await sleep(500);
    // 等侧栏出现原会话行（启动只恢复保存的 mainView，未必已装载本会话）
    await waitFor(async () => JSON.parse(await cdp.roomEval(`(() => { const rows = [...document.querySelectorAll('[data-row-key]')]; return JSON.stringify(rows.some((el) => String(el.getAttribute('data-row-key') || '').includes(${JSON.stringify(env.sessionId)}))); })()`)), 20000, 250, 'original session row visible in sidebar');
    // 未选中则 DOM click 重新打开（不模拟系统键）
    const rowInfo = JSON.parse(await cdp.roomEval(`(() => {
      const needle = ${JSON.stringify(env.sessionId)};
      const rows = [...document.querySelectorAll('[data-row-key]')];
      const target = rows.find((el) => String(el.getAttribute('data-row-key') || '').includes(needle));
      const summary = rows.map((el) => ({ key: el.getAttribute('data-row-key'), selected: el.getAttribute('aria-selected'), text: (el.innerText || '').slice(0, 60) })).slice(0, 40);
      if (!target) return JSON.stringify({ ok: false, summary, href: location.href });
      const wasSelected = target.getAttribute('aria-selected') === 'true';
      if (!wasSelected) { target.scrollIntoView({ block: 'center' }); target.click(); }
      return JSON.stringify({ ok: true, wasSelected, summary, href: location.href });
    })()`));
    log('  reopen original session row: ' + JSON.stringify(rowInfo));
    if (!rowInfo.ok) throw new Error('original session row missing after restart: ' + JSON.stringify(rowInfo).slice(0, 600));
    await waitFor(async () => JSON.parse(await cdp.roomEval(`(() => { const rows = [...document.querySelectorAll('[data-row-key]')]; const el = rows.find((r) => String(r.getAttribute('data-row-key') || '').includes(${JSON.stringify(env.sessionId)})); return JSON.stringify(!!(el && el.getAttribute('aria-selected') === 'true')); })()`)), 15000, 300, 'original session row selected after restart');
    await sleep(400);
    log('session after restart (reopened original) ' + env.sessionId);
    // 重新呈报同一入口（仍应 200 且复用同一 artifactId）
    const entry2 = await fileApi(cdp, 'POST', '/api/dsh-workbench/m2/entry', { sessionId: env.sessionId, path: fixturePath });
    if (entry2.status !== 200 || !entry2.body || !entry2.body.ok) {
      const diag = JSON.parse(await cdp.roomEval(`(() => { const rows = [...document.querySelectorAll('[data-row-key]')].map((el) => ({ key: el.getAttribute('data-row-key'), selected: el.getAttribute('aria-selected'), text: (el.innerText || '').slice(0, 60) })); return JSON.stringify({ href: location.href, rows: rows.slice(0, 40) }); })()`));
      throw new Error('re-present after restart failed: ' + JSON.stringify(entry2).slice(0, 600) + ' diag=' + JSON.stringify(diag).slice(0, 1000));
    }
    log('  re-present after restart: ' + JSON.stringify(entry2.body).slice(0, 400));
    const artifactId2 = entry2.body.artifactId || (entry2.body.artifact && entry2.body.artifact.id);
    check('S6-1b', '重启后 re-present 复用同一 artifactId', artifactId2 === env.artifactId, { artifactId: artifactId2, body: entry2.body });
    const stateAfterRestart = await m2State(cdp);
    check('S6-2', '重启后 state.writeback 持久化（canUndo=true，last.status=applied，noteId/修订保留）', stateAfterRestart.writeback.canUndo === true && stateAfterRestart.writeback.last && stateAfterRestart.writeback.last.status === 'applied' && stateAfterRestart.writeback.last.id === writebackIdBeforeRestart && stateAfterRestart.writeback.last.noteId === primaryId, stateAfterRestart.writeback);
    check('S6-3', '重启后历史/版本线保留', stateAfterRestart.artifact.versions.items.length >= versionsCountBeforeRestart && stateAfterRestart.artifact.history.length >= historyCountBeforeRestart && stateAfterRestart.artifact.revision === stateBeforeRestart.artifact.revision, { versions: stateAfterRestart.artifact.versions.items.length, history: stateAfterRestart.artifact.history.length, revision: stateAfterRestart.artifact.revision });

    // 重开原会话后，等 M2 自动打开 settle（与首次启动一致），再点评审
    await waitFor(async () => {
      const st = await fileApi(cdp, 'GET', '/api/dsh-workbench/m2/state?session=' + encodeURIComponent(env.sessionId));
      const state = st.body && st.body.ok ? st.body.state : null;
      const settled = Boolean(state && state.openSeq === state.ackedOpenSeq);
      const defaultTab = Boolean(await cdp.roomEval(`!!document.querySelector('[data-m2-frame="true"]')`));
      return settled && defaultTab;
    }, 30000, 300, 'M2 auto-open tab settles after reopen before review');
    await sleep(800);

    // 重新进入评审工作台，点撤销，验证重启后仍可撤销
    await waitFor(async () => Boolean(await cdp.roomEval(`!!document.querySelector('[data-dsh-review-open="true"]')`)), 30000, 250, 'review dock visible after restart');
    await clickSelector(cdp, '[data-dsh-review-open="true"]', 'open review workbench after restart');
    try {
      await waitFor(async () => { const f = await topFrameRect(cdp); return f.ok && f.src.includes('/__wb_shell__/review.html'); }, 15000, 200, 'review iframe after restart');
    } catch (e) {
      const diag = JSON.parse(await cdp.roomEval(`(() => { const dock = document.querySelector('[data-dsh-review-dock="true"]'); const open = document.querySelector('[data-dsh-review-open="true"]'); const frame = document.querySelector('[data-dsh-review-frame="true"]'); const tabs = [...document.querySelectorAll('[data-m5d-workbench] [aria-selected]')].map((el) => ({ cls: String(el.className), sel: el.getAttribute('aria-selected'), text: (el.innerText || '').slice(0, 40) })); return JSON.stringify({ href: location.href, dock: dock ? { session: dock.getAttribute('data-dsh-review-dock-session') } : null, openBtn: !!open, frame: frame ? frame.src : null, tabs }); })()`));
      await screenshot(cdp, '06b-review-frame-timeout.png');
      throw new Error('review iframe after restart timeout: ' + JSON.stringify(diag).slice(0, 1000));
    }
    env.shellOrigin = new URL((await topFrameRect(cdp)).src).origin;
    try { env.shellCdp?.close(); } catch { /* ignore */ }
    env.shellCdp = await waitFor(async () => { const client = await openShellTarget(); return client || null; }, 30000, 250, 'review shell target after restart');
    await waitCtx(env.shellCdp, env.shellOrigin, '/__wb_shell__/review.html', 30000);
    let ui6 = await waitShell(cdp, 'shell mounted after restart with canUndo', (u) => u.writeback && u.writeback.canUndo === true && u.writeback.last && u.writeback.last.status === 'applied', 20000);
    check('S6-4', '重启后评审工作台呈现可撤销态（canUndo=true + 撤销按钮可见）', ui6.undoBtn && ui6.undoBtn.hidden === false && ui6.undoBtn.disabled === false, { undoBtn: ui6.undoBtn, writeback: ui6.writeback });
    await clickShell(cdp, '#undoWritebackBtn');
    await waitFor(async () => readEntryBytes().toString('utf8') === FIXTURE_HTML, 15000, 200, 'undo after restart restores base');
    await sleep(300);
    const stateAfterRestartUndo = await m2State(cdp);
    check('S6-5', '重启后撤销成功：字节恢复、status=undone、canUndo=false', readEntryBytes().toString('utf8') === FIXTURE_HTML && stateAfterRestartUndo.writeback.canUndo === false && stateAfterRestartUndo.writeback.last.status === 'undone', stateAfterRestartUndo.writeback);
    await screenshot(cdp, '06-restart-undone-1440.png');

    evidence.model = collectModelEvidence();
    evidence.exceptions = cdp.exceptions.slice(-10);
    evidence.consoleErrors = cdp.console.filter((line) => /error|failed|exception/i.test(line)).slice(-10);
    evidence.checks = checks;
    evidence.finishedAt = new Date().toISOString();
    evidence.ok = checks.length > 0 && checks.every((c) => c.pass);
    writeFileSync(join(OUT, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
    const passed = checks.filter((c) => c.pass).length;
    log(`\n${evidence.ok ? '✅' : '❌'} M6a current-model checks: ${passed}/${checks.length}`);
    if (!evidence.ok) process.exitCode = 1;
  } catch (error) {
    try { if (env.home) evidence.model = collectModelEvidence(); } catch { /* ignore */ }
    evidence.error = String(error && error.stack || error);
    evidence.checks = checks; evidence.finishedAt = new Date().toISOString(); evidence.ok = false;
    writeFileSync(join(OUT, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
    console.error('M6a current-model harness failed:', error);
    process.exitCode = 1;
  } finally {
    try { chrome?.cdp?.close(); chrome?.child?.kill('SIGTERM'); } catch { /* ignore */ }
    try { dsh?.child?.kill('SIGTERM'); } catch { /* ignore */ }
    if (!KEEP) { await sleep(600); try { rmSync(env.runRoot, { recursive: true, force: true }); } catch { /* ignore */ } }
  }
}

main().then(async () => {
  // 显式退出：隔离 DSH/Chrome 的孙进程可能仍持有 stdio，证据写完并清理后不等待它们。
  await sleep(150);
  process.exit(process.exitCode || 0);
}, (error) => {
  console.error('M6a current-model verifier crashed:', error);
  process.exit(1);
});
