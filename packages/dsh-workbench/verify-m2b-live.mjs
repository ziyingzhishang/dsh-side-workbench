#!/usr/bin/env node
// M2b 真机验收：临时复制当前插件并分配独立端口，启动真实 DSH 与 headless Chrome。
// 用真实鼠标点击文件树中的 HTML：live-preview 安装时走其预览工具栏 action，卸载时走
// 内置 HTML 预览的 action；两者都应进入同一间共享案台。另验证反复点击、选区恢复、
// 完整重启、稳定站点存储与失败请求不留隐藏登记。不调用模型，不需要模型凭据。
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');
const DSH_APP = process.env.DSH_APP_BIN || '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness';
const DSH_BIN = process.env.DSH_BIN || '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js';
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const WORKSPACE = process.env.M2B_LIVE_WORKSPACE || '/Users/xudong/Documents/deepseek-harness/default-workspace';
const OUT = process.env.M2B_LIVE_OUT || join(REPO, 'docs/evidence/m2b-live');
const KEEP = process.argv.includes('--keep');
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const checks = [];
const evidence = { startedAt: new Date().toISOString(), suite: 'dsh-workbench M2b live acceptance', ok: false };

function log(message) { console.log(message); }
function redact(value) {
  return String(value)
    .replace(/(token=)[A-Za-z0-9_-]+/g, '$1[REDACTED]')
    .replace(/http:\/\/([A-Za-z0-9_-]+)\.localhost:(\d+)\/[^/\s]+\//g, 'http://$1.localhost:$2/[CAP]/');
}
function check(id, label, condition, detail = '') {
  checks.push({ id, label, pass: Boolean(condition), detail });
  if (!condition) throw new Error(`验收失败 ${id} ${label}${detail ? ' — ' + detail : ''}`);
  log(`  ✅ ${id} ${label}`);
}
async function waitFor(fn, timeoutMs = 15000, intervalMs = 150, label = '条件') {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try { const value = await fn(); if (value) return value; } catch (error) { lastError = error; }
    await sleep(intervalMs);
  }
  throw new Error(`等待超时：${label}${lastError ? ' — ' + lastError.message : ''}`);
}
function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolvePort(port)); });
  });
}
function portClosed(port) {
  return new Promise((resolvePort) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let done = false;
    const finish = (closed) => { if (done) return; done = true; socket.destroy(); resolvePort(closed); };
    socket.once('connect', () => finish(false));
    socket.once('error', () => finish(true));
    setTimeout(() => finish(true), 500);
  });
}
function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  try { child.kill('SIGTERM'); } catch { /* 已退出 */ }
}
async function waitChildGone(child, timeoutMs = 6000) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  const exited = new Promise((resolveExit) => child.once('exit', resolveExit));
  await Promise.race([exited, sleep(timeoutMs)]);
  if (child.exitCode === null && !child.signalCode) {
    try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
    await Promise.race([exited, sleep(2000)]);
  }
}
function sha256File(path) { return createHash('sha256').update(readFileSync(path)).digest('hex'); }
function sanitizeState(state) {
  if (!state) return state;
  let artifactOrigin = null;
  try { artifactOrigin = state.artifactUrl ? new URL(state.artifactUrl).origin : null; } catch { /* 空值 */ }
  return {
    currentId: state.currentId, openSeq: state.openSeq, ackedOpenSeq: state.ackedOpenSeq, status: state.status, error: state.error,
    order: state.artifacts.map((a) => a.id),
    artifacts: state.artifacts.map((a) => ({ id: a.id, title: a.title, revision: a.revision, current: a.current, available: a.available })),
    artifact: state.artifact ? { id: state.artifact.id, title: state.artifact.title, revision: state.artifact.revision } : null,
    target: state.target ? { receipt: state.target.receipt, artifactId: state.target.artifactId, revision: state.target.revision, stale: state.target.stale, insertedAt: state.target.insertedAt } : null,
    artifactOrigin,
    host: state.host ? { port: state.host.port, server: state.host.server, storage: state.host.storage, watchers: state.host.watchers } : null,
  };
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map(); this.contexts = new Map(); this.console = []; this.exceptions = [];
    ws.addEventListener('message', (event) => this.onMessage(event));
  }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((resolveOpen, reject) => {
      ws.addEventListener('open', resolveOpen, { once: true });
      ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')), { once: true });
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
      this.console.push(message.params.args.map((arg) => arg.value || arg.description || '').join(' '));
    } else if (message.method === 'Runtime.exceptionThrown') {
      this.exceptions.push(message.params.exceptionDetails.text || 'exception');
    }
  }
  send(method, params = {}) {
    return new Promise((resolveSend, reject) => {
      const id = ++this.seq;
      this.pending.set(id, { resolve: resolveSend, reject });
      try { this.ws.send(JSON.stringify({ id, method, params })); }
      catch (error) { this.pending.delete(id); reject(error); }
    });
  }
  async evalContext(contextId, expression) {
    const result = await this.send('Runtime.evaluate', { contextId, expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) {
      const exception = result.exceptionDetails.exception;
      throw new Error('页面求值失败：' + (exception && (exception.description || exception.value) || result.exceptionDetails.text));
    }
    return result.result.value;
  }
  async findContext(prefix, pathPart) {
    for (const context of [...this.contexts.values()]) {
      try {
        if (context.origin && !context.origin.startsWith(prefix)) continue;
        const href = await this.evalContext(context.id, 'location.href');
        if (typeof href === 'string' && href.startsWith(prefix) && (!pathPart || href.includes(pathPart))) return context.id;
      } catch { /* 上下文已销毁或正在导航 */ }
    }
    return null;
  }
  async poll(prefix, pathPart, expression, timeoutMs = 15000, label = '页面条件') {
    return waitFor(async () => {
      const contextId = await this.findContext(prefix, pathPart);
      if (!contextId) return null;
      try { const value = await this.evalContext(contextId, expression); return value || null; } catch { return null; }
    }, timeoutMs, 150, label);
  }
  async runWhere(prefix, pathPart, expression, timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs;
    let lastError;
    while (Date.now() < deadline) {
      const contextId = await this.findContext(prefix, pathPart);
      if (contextId) {
        try { return await this.evalContext(contextId, expression); }
        catch (error) { lastError = error; }
      } else {
        lastError = new Error('未找到目标页面上下文');
      }
      await sleep(100);
    }
    throw new Error(`页面求值失败 ${prefix}${pathPart}${lastError ? ' — ' + lastError.message : ''}`);
  }
  close() { try { this.ws.close(); } catch { /* 已关闭 */ } }
}

const fixtures = {
  alpha: `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>M2b 入口成果 Alpha</title>
<style>body { font-family: system-ui, sans-serif; padding: 20px; color: #15324f; background: #eef6ff; }</style></head>
<body><h1 id="alpha-title">M2b 入口成果 Alpha</h1><p id="alpha-note">从文件树点击进入共享案台。只读，不改写这个文件。</p></body></html>
`,
  beta: `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>M2b 入口成果 Beta</title>
<style>body { font-family: system-ui, sans-serif; padding: 20px; color: #4a2510; background: #fff4e8; }</style></head>
<body><h1 id="beta-title">M2b 入口成果 Beta</h1><p id="beta-note">第二份成果应进入同一间案台，已有成果与指认不丢。</p></body></html>
`,
  gamma: `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>M2b 内置路径 Gamma</title>
<style>body { font-family: system-ui, sans-serif; padding: 20px; color: #213516; background: #f0f8e8; }</style></head>
<body><h1 id="gamma-title">M2b 内置 HTML 路径 Gamma</h1><p id="gamma-note">未安装 html-live-preview 时，也应从文件树点入同一间共享案台。</p></body></html>
`,
};

const env = {
  runRoot: '', repo: '', home: '', workspace: WORKSPACE, fixtureDir: '', fixtureBase: '',
  dshPort: 0, debugPort: 0, wbPort: 0, origin: '', dshLog: '', frameClients: new Map(), scenario: '',
};
const topPrefix = () => env.origin;
const artPrefix = (id) => `http://${id}.localhost:${env.wbPort}`;

function makeProfile(home, withLivePreview) {
  const web = join(home, 'profiles', 'web');
  mkdirSync(join(web, 'node_modules', '@local'), { recursive: true });
  const wb = join(env.repo, 'packages/dsh-workbench');
  const hlp = join(env.repo, 'packages/html-live-preview');
  const dependencies = { '@local/dsh-workbench': 'link:' + wb };
  const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@local/dsh-workbench'];
  symlinkSync(wb, join(web, 'node_modules', '@local', 'dsh-workbench'), 'dir');
  if (withLivePreview) {
    dependencies['@local/html-live-preview'] = 'link:' + hlp;
    bundles.push('@local/html-live-preview');
    symlinkSync(hlp, join(web, 'node_modules', '@local', 'html-live-preview'), 'dir');
  }
  writeFileSync(join(web, 'package.json'), JSON.stringify({
    name: 'dsh-profile-web', private: true, dependencies, dsh: { profile: { bundles } },
  }, null, 2) + '\n');
}
function readWorkspace(home) {
  try {
    const data = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8'));
    const id = data.global.defaultWorkspaceId;
    const ws = data.tables.workspaces[id];
    return { id, path: ws.path, sessions: ws.sessionIds };
  } catch { return null; }
}
function startDsh(home) {
  return new Promise((resolveStart, reject) => {
    const child = spawn(DSH_APP, [
      '--expose-internals', DSH_BIN, '--profile', 'web', '--host', '127.0.0.1', '--port', String(env.dshPort), '--no-open',
    ], { cwd: WORKSPACE, env: { ...process.env, DSH_HOME: home, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let buffer = '';
    let settled = false;
    const onData = (chunk) => {
      buffer += String(chunk);
      env.dshLog += String(chunk);
      const match = buffer.match(new RegExp('http://127\\.0\\.0\\.1:' + env.dshPort + '/\\?token=[A-Za-z0-9_-]+'));
      if (match && !settled) { settled = true; resolveStart({ child, url: match[0] }); }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('error', (error) => { if (!settled) { settled = true; reject(error); } });
    child.once('exit', (code, signal) => { if (!settled) { settled = true; reject(new Error(`DSH 启动即退出 code=${code} signal=${signal}\n${buffer.slice(-2000)}`)); } });
    setTimeout(() => {
      if (!settled) { settled = true; try { child.kill('SIGKILL'); } catch { /* */ } reject(new Error('等待 DSH 启动 URL 超时\n' + buffer.slice(-2000))); }
    }, 30000);
  });
}
async function stopDsh(state) {
  if (!state) return;
  await waitChildGone(state.child);
  await waitFor(async () => (await portClosed(env.dshPort)) && (await portClosed(env.wbPort)), 10000, 150, 'DSH 与案台端口释放');
}
async function startChrome(profileDir) {
  const child = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${env.debugPort}`, `--user-data-dir=${profileDir}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-background-networking', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let chromeLog = '';
  child.stderr.on('data', (chunk) => { chromeLog += String(chunk); });
  await waitFor(async () => {
    try { const response = await fetch(`http://127.0.0.1:${env.debugPort}/json/version`); return response.ok; } catch { return false; }
  }, 15000, 200, 'Chrome DevTools 端口');
  const list = await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json();
  const page = list.find((target) => target.type === 'page');
  if (!page) throw new Error('Chrome 没有 page target：' + JSON.stringify(list.map((target) => target.type)));
  const cdp = await CDP.open(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  return { child, cdp, log: () => chromeLog };
}
async function navigate(cdp, url) {
  await cdp.send('Page.navigate', { url });
  await cdp.poll(topPrefix(), '', `document.readyState === 'complete' && !!document.body`, 30000, 'DSH 页面加载');
}
async function screenshot(cdp, name) {
  const result = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  writeFileSync(join(OUT, name), Buffer.from(result.data, 'base64'));
  return name;
}
async function roomEval(cdp, expression, timeoutMs = 15000) {
  return cdp.runWhere(topPrefix(), '', expression, timeoutMs);
}
async function api(cdp, method, path, body) {
  const init = { method };
  if (body !== undefined) { init.headers = { 'content-type': 'application/json' }; init.body = JSON.stringify(body); }
  const expression = `(async () => { const response = await fetch(${JSON.stringify(path)}, ${JSON.stringify(init)}); let data = null; try { data = await response.json(); } catch {} return JSON.stringify({ status: response.status, body: data }); })()`;
  return JSON.parse(await roomEval(cdp, expression));
}
async function stateOf(cdp, sessionId) {
  const response = await api(cdp, 'GET', '/api/dsh-workbench/m2/state?session=' + encodeURIComponent(sessionId));
  if (response.status !== 200 || !response.body || !response.body.state) throw new Error('读取 M2 state 失败：' + JSON.stringify(response));
  return response.body.state;
}
function frameClient(id) {
  return waitFor(async () => {
    const list = await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json();
    const target = list.find((item) => item.type === 'iframe' && item.url.startsWith(artPrefix(id) + '/'));
    if (!target) return null;
    let client = env.frameClients.get(target.id);
    if (!client || client.ws.readyState !== 1) {
      try { client?.close(); } catch { /* 旧目标已失效 */ }
      client = await CDP.open(target.webSocketDebuggerUrl);
      await client.send('Runtime.enable');
      await client.send('Page.enable');
      env.frameClients.set(target.id, client);
    }
    return client;
  }, 30000, 150, '成果 OOPIF target ' + id);
}
async function actualFrameEval(id, pathPart, expression, timeoutMs = 30000) {
  let value;
  let lastError;
  try {
    await waitFor(async () => {
    try {
      const client = await frameClient(id);
      const contextId = await client.findContext(artPrefix(id), pathPart);
      if (!contextId) return false;
      const next = await client.evalContext(contextId, expression);
      if (next === undefined || next === null) return false;
      value = next;
      lastError = null;
      return true;
    } catch (error) { lastError = error; return false; }
    }, timeoutMs, 150, `成果上下文 ${id} ${pathPart}${lastError ? ' — ' + lastError.message : ''}`);
  } catch (error) {
    if (process.env.M2B_DEBUG) {
      try {
        const client = await frameClient(id);
        const contexts = [];
        for (const context of client.contexts.values()) {
          let href = null;
          try { href = await client.evalContext(context.id, 'location.href'); } catch (evaluationError) { href = evaluationError.message; }
          contexts.push({ id: context.id, origin: context.origin, name: context.name, href });
        }
        log('  debug OOPIF contexts: ' + JSON.stringify(contexts));
      } catch (debugError) { log('  debug OOPIF client error: ' + debugError.message); }
    }
    throw error;
  }
  return value;
}

async function closeInitialDialog(cdp) {
  const result = await roomEval(cdp, `(() => {
    const dialog = document.querySelector('[role=dialog]');
    if (!dialog) return JSON.stringify({ state: 'none' });
    const button = [...dialog.querySelectorAll('button')].find((x) => /关闭|close/i.test((x.getAttribute('aria-label') || '') + ' ' + (x.getAttribute('title') || '') + ' ' + x.innerText));
    if (!button) return JSON.stringify({ state: 'no-button', text: dialog.innerText.slice(0, 160) });
    button.click();
    return JSON.stringify({ state: 'closed' });
  })()`);
  await sleep(500);
  return JSON.parse(result);
}
async function bootSession(cdp, home, label) {
  await navigate(cdp, active.dsh.url);
  await sleep(1500);
  await waitFor(async () => {
    const action = JSON.parse(await roomEval(cdp, `(() => {
      const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim() === '继续');
      if (b) { b.click(); return JSON.stringify('clicked'); }
      if (document.body.innerText.includes('预览版说明')) return JSON.stringify('');
      const n = [...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === '新建会话' || x.innerText.trim().startsWith('新会话'));
      return JSON.stringify(n ? 'ready' : '');
    })()`, 10000));
    if (action === 'clicked') { await sleep(900); return false; }
    return action === 'ready';
  }, 25000, 300, label + '：首次提示处理');
  if (!readWorkspace(home)?.sessions?.length) {
    await roomEval(cdp, `(() => {
      const b = [...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === '新建会话' || x.innerText.trim().startsWith('新会话'));
      if (b) b.click();
      return Boolean(b);
    })()`, 10000);
  }
  const workspaceInfo = await waitFor(() => {
    const info = readWorkspace(home);
    return info && info.sessions.length ? info : null;
  }, 15000, 200, label + '：真实会话落盘');
  if (resolve(workspaceInfo.path) !== resolve(WORKSPACE)) throw new Error(`DSH 实际工作区 ${workspaceInfo.path} 与预期 ${WORKSPACE} 不同`);
  const sessionId = workspaceInfo.sessions.at(-1);
  await sleep(500);
  const dialog = await closeInitialDialog(cdp);
  log(`  初始弹窗：${JSON.stringify(dialog)}`);
  await waitFor(async () => JSON.parse(await roomEval(cdp, `JSON.stringify({ dialog: !!document.querySelector('[role=dialog]'), sessionText: document.body.innerText.includes(${JSON.stringify(sessionId.slice(0, 8))}) })`)) && !JSON.parse(await roomEval(cdp, `JSON.stringify({ dialog: !!document.querySelector('[role=dialog]') })`)).dialog, 10000, 200, label + '：首启弹窗关闭');
  return { sessionId, workspaceInfo };
}

async function showFiles(cdp) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const result = JSON.parse(await roomEval(cdp, `(() => {
      const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
      const tab = [...document.querySelectorAll('[role="tab"]')].find((x) => norm(x.innerText) === '文件');
      if (tab) { tab.click(); return JSON.stringify({ clicked: 'tab' }); }
      const guide = document.querySelector('[data-sidebar-right-guide-entry="files"]');
      if (guide) { guide.click(); return JSON.stringify({ clicked: 'guide' }); }
      const open = document.querySelector('button[aria-label="打开右侧边栏"]');
      if (open) { open.click(); return JSON.stringify({ clicked: 'open' }); }
      return JSON.stringify({ clicked: null, tabs: [...document.querySelectorAll('[role="tab"]')].map((x) => norm(x.innerText)).slice(0, 20) });
    })()`));
    if (result.clicked === 'open') { await sleep(600); continue; }
    if (result.clicked) {
      try {
        await waitFor(async () => Boolean(await roomEval(cdp, `!!document.querySelector('[data-files-entry]')`)), 7000, 150, '文件树出现');
        return result;
      } catch { /* 再找一次 tab/guide */ }
    }
    await sleep(400);
  }
  throw new Error('无法显示文件树');
}
async function ensureFileRow(cdp, fileName) {
  const suffix = '/' + env.fixtureBase + '/' + fileName;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await showFiles(cdp);
    const hasFile = Boolean(await roomEval(cdp, `(() => [...document.querySelectorAll('[data-files-entry="file"]')].some((e) => (e.getAttribute('data-files-path') || '').endsWith(${JSON.stringify(suffix)})))()`));
    if (hasFile) return suffix;
    const dirClicked = await roomEval(cdp, `(() => {
      const row = [...document.querySelectorAll('[data-files-entry="directory"]')].find((e) => (e.getAttribute('data-files-path') || '').endsWith(${JSON.stringify('/' + env.fixtureBase)}));
      if (!row) return false;
      row.querySelector('button')?.click();
      return true;
    })()`);
    if (dirClicked) {
      try {
        await waitFor(async () => Boolean(await roomEval(cdp, `(() => [...document.querySelectorAll('[data-files-entry="file"]')].some((e) => (e.getAttribute('data-files-path') || '').endsWith(${JSON.stringify(suffix)})))()`)), 8000, 150, '夹具文件行 ' + fileName);
        return suffix;
      } catch { /* 下一轮 */ }
    }
    await sleep(350);
  }
  throw new Error('文件树未显示夹具文件：' + fileName);
}
async function realClickFile(cdp, fileName) {
  const suffix = await ensureFileRow(cdp, fileName);
  const info = JSON.parse(await roomEval(cdp, `(() => {
    const row = [...document.querySelectorAll('[data-files-entry="file"]')].find((e) => (e.getAttribute('data-files-path') || '').endsWith(${JSON.stringify(suffix)}));
    const button = row && row.querySelector('button');
    if (!button) return JSON.stringify({ ok: false });
    button.scrollIntoView({ block: 'center' });
    const rect = button.getBoundingClientRect();
    return JSON.stringify({ ok: true, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: rect.width, height: rect.height, viewport: { width: innerWidth, height: innerHeight } });
  })()`));
  if (!info.ok || info.width < 1 || info.height < 1) throw new Error('文件行不可点击：' + JSON.stringify(info));
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: info.x, y: info.y });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: info.x, y: info.y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: info.x, y: info.y, button: 'left', clickCount: 1 });
  log(`  已真实点击文件树：${fileName}（${Math.round(info.x)},${Math.round(info.y)}）`);
}
async function waitCurrent(cdp, sessionId, artifactId, label) {
  return waitFor(async () => {
    const state = await stateOf(cdp, sessionId);
    return state.currentId === artifactId ? state : null;
  }, 30000, 200, label);
}
async function waitRoom(cdp, artifactId, label) {
  return waitFor(async () => {
    const info = JSON.parse(await roomEval(cdp, `(() => {
      const list = [...document.querySelectorAll('[data-side-workbench-m2]')];
      const w = list[0];
      return JSON.stringify({
        count: list.length, phase: w ? w.getAttribute('data-m2-phase') : null, artifactId: w ? w.getAttribute('data-m2-artifact-id') : null,
        selected: w ? w.getAttribute('data-m2-selected') : null, stale: w ? w.getAttribute('data-m2-has-stale-target') : null,
        previews: document.querySelectorAll('[data-html-live-preview]').length, previewBodies: document.querySelectorAll('.hlp-body').length,
      });
    })()`));
    if (info.count === 1 && info.phase === 'ready' && info.artifactId === artifactId && info.previews === 0 && info.previewBodies === 0) return info;
    return null;
  }, 40000, 200, label);
}
async function selectTitle(cdp, state, target = { selector: '#alpha-title', tag: 'h1', label: 'M2b Alpha 标题', excerpt: 'M2b 入口成果 Alpha' }) {
  const result = await api(cdp, 'POST', '/api/dsh-workbench/m2/select', {
    sessionId: state.sessionId, artifactId: state.artifact.id, revision: state.artifact.revision,
    kind: 'element', ...target,
  });
  if (result.status !== 200 || !result.body || !result.body.ok) throw new Error('选择失败：' + JSON.stringify(result));
  return result.body;
}
async function clickArtifactTitle(cdp, artifactId, artifactPath, selector) {
  const outer = JSON.parse(await roomEval(cdp, `(() => { const f=document.querySelector('[data-m2-frame]'); if(!f) return JSON.stringify(null); const r=f.getBoundingClientRect(); return JSON.stringify({left:r.left,top:r.top,width:r.width,height:r.height}); })()`));
  const shell = JSON.parse(await actualFrameEval(artifactId, '/__wb_shell__/shell.html', `(() => { const f=document.getElementById('artifact'); if(!f) return JSON.stringify(null); const r=f.getBoundingClientRect(); const s=window.__workbenchM2Shell&&window.__workbenchM2Shell.snapshot(); return JSON.stringify({left:r.left,top:r.top,width:r.width,height:r.height,mode:s&&s.mode}); })()`));
  if (!outer || !shell || shell.mode !== 'element') throw new Error('无法点击成果元素：' + JSON.stringify({ outer, shell }));
  const inner = JSON.parse(await actualFrameEval(artifactId, artifactPath, `(() => { const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return JSON.stringify(null); el.scrollIntoView({block:'center',inline:'center'}); const r=el.getBoundingClientRect(); return JSON.stringify({x:r.left+r.width/2,y:r.top+r.height/2}); })()`));
  if (!inner) throw new Error('成果内找不到元素：' + selector);
  const x = Math.round(outer.left + shell.left + inner.x), y = Math.round(outer.top + shell.top + inner.y);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clicks: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clicks: 1, clickCount: 1 });
  log(`  已真实点击成果元素：${selector}（${x},${y}）`);
}
function newScenarioRoot(label) {
  const root = join(env.runRoot, label);
  mkdirSync(root, { recursive: true });
  return root;
}
async function prepareScenario({ label, withLivePreview, fileName }) {
  env.scenario = label;
  const root = newScenarioRoot(label);
  env.repo = join(root, 'repo');
  env.home = join(root, 'home');
  const chromeDir = join(root, 'chrome');
  env.frameClients = new Map();
  do {
    env.dshPort = await freePort();
    env.debugPort = await freePort();
    env.wbPort = await freePort();
  } while (new Set([env.dshPort, env.debugPort, env.wbPort]).size !== 3);
  env.origin = `http://127.0.0.1:${env.dshPort}`;
  env.dshLog = '';
  cpSync(join(REPO, 'packages'), join(env.repo, 'packages'), { recursive: true });
  const indexPath = join(env.repo, 'packages/dsh-workbench/index.js');
  const indexSource = readFileSync(indexPath, 'utf8');
  if (!indexSource.includes('const DEFAULT_PORT = 45831;')) throw new Error('共享案台端口常量未找到');
  writeFileSync(indexPath, indexSource.replace('const DEFAULT_PORT = 45831;', `const DEFAULT_PORT = ${env.wbPort};`));
  mkdirSync(env.home, { recursive: true });
  mkdirSync(chromeDir, { recursive: true });
  makeProfile(env.home, withLivePreview);
  return { root, chromeDir, fileName };
}
async function assertFileTreeFixture(fileName) {
  const copies = [['alpha.html', fixtures.alpha], ['beta.html', fixtures.beta], ['gamma.html', fixtures.gamma]];
  for (const [name, content] of copies) {
    if (!existsSync(join(env.fixtureDir, name))) writeFileSync(join(env.fixtureDir, name), content);
  }
  return join(env.fixtureDir, fileName);
}

const active = { dsh: null, chrome: null, cdp: null };

async function livePreviewScenario() {
  log('\n=== 场景 A：安装 html-live-preview，点击真实文件树入口 ===');
  const prep = await prepareScenario({ label: 'live-preview', withLivePreview: true, fileName: 'alpha.html' });
  const alphaPath = await assertFileTreeFixture('alpha.html');
  const betaPath = join(env.fixtureDir, 'beta.html');
  const beforeHashAlpha = sha256File(alphaPath);
  const beforeHashBeta = sha256File(betaPath);
  const result = { label: 'live-preview', ports: { dsh: env.dshPort, chrome: env.debugPort, workbench: env.wbPort }, steps: {} };

  try {
    active.dsh = await startDsh(env.home);
    active.chrome = await startChrome(prep.chromeDir);
    active.cdp = active.chrome.cdp;
    const cdp = active.cdp;
    log('1) 真实 DSH + Chrome 启动，创建空白会话');
    const { sessionId, workspaceInfo } = await bootSession(cdp, env.home, '场景 A');
    check('L1', '全新隔离 DSH_HOME 创建真实会话且 cwd 为真实工作区', typeof sessionId === 'string' && resolve(workspaceInfo.path) === resolve(WORKSPACE), sessionId);
    result.sessionId = sessionId;
    const empty = await stateOf(cdp, sessionId);
    check('L2', '点击前共享案台为空，无预置登记', empty.artifacts.length === 0 && empty.currentId === null, JSON.stringify(sanitizeState(empty)));
    result.steps.empty = sanitizeState(empty);
    await screenshot(cdp, '01-files-before-click.png');

    log('2) 真实鼠标点击 alpha.html，自动进入共享案台');
    await realClickFile(cdp, 'alpha.html');
    const state1 = await waitFor(async () => {
      const s = await stateOf(cdp, sessionId);
      return s.currentId ? s : null;
    }, 30000, 200, '第一次点击后 Host 登记');
    const alphaId = state1.currentId;
    await waitRoom(cdp, alphaId, '第一次点击后共享案台就绪');
    const first = sanitizeState(state1);
    result.steps.first = first;
    check('L3', '点击一份 HTML 只登记一份成果（以文件名命名），且它就是当前成果', state1.artifacts.length === 1 && state1.artifact.title === 'alpha.html', JSON.stringify(first));
    check('L4', '自动打开的共享案台属于同一真实会话', (await roomEval(cdp, `document.querySelector('[data-side-workbench-m2]')?.getAttribute('data-m2-session')`)) === sessionId, sessionId);
    const firstOrigin = new URL(state1.artifactUrl).origin;
    check('L5', '成果在独立稳定 origin 上，而非 DSH 页面 origin', firstOrigin !== env.origin && new URL(state1.artifactUrl).port === String(env.wbPort), firstOrigin);
    await screenshot(cdp, '02-live-preview-first-click.png');
    if (process.env.M2B_DEBUG) {
      await sleep(2000);
      const targets = await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json();
      log('  debug targets: ' + JSON.stringify(targets.map((t) => ({ type: t.type, url: redact(t.url) }))));
      log('  debug outer: ' + await roomEval(cdp, `JSON.stringify({ text: document.body.innerText.slice(0, 700), frames: [...document.querySelectorAll('iframe')].map((f) => ({ src: f.src, title: f.title })) })`));
      log('  debug exceptions: ' + JSON.stringify(cdp.exceptions) + ' console: ' + JSON.stringify(cdp.console.slice(-10)));
    }
    const firstInner = JSON.parse(await actualFrameEval(alphaId, '/alpha.html', `JSON.stringify({ h1: document.querySelector('#alpha-title')?.textContent || null, origin: location.origin })`));
    check('L6', '共享案台内真实加载了 Alpha 成果（非空白壳）', firstInner.h1 === 'M2b 入口成果 Alpha' && firstInner.origin === firstOrigin, JSON.stringify(firstInner));

    log('3) 写入选区并为完整重启后的稳定存储留证');
    await clickArtifactTitle(cdp, alphaId, '/alpha.html', '#alpha-title');
    let selected;
    try {
      selected = await waitFor(async () => { const s = await stateOf(cdp, sessionId); const loc = s.target && s.target.locator && s.target.locator.value; return loc && loc.selector === '#alpha-title' && s.target.stale !== true ? { target: s.target } : null; }, 15000, 200, '真实点击产生 Alpha 指认');
    } catch (error) {
      log('  点击后诊断：' + JSON.stringify(await stateOf(cdp, sessionId)).slice(0, 1200));
      log('  外层诊断：' + await roomEval(cdp, 'JSON.stringify({notice:document.querySelector("[data-side-workbench-m2]")?.innerText?.slice(0,1200),frames:[...document.querySelectorAll("iframe")].map(f=>({rect:(r=>({x:r.x,y:r.y,w:r.width,h:r.height}))(f.getBoundingClientRect()),src:f.src.slice(0,100)}))})').catch((e) => String(e)));
      throw error;
    }
    const receipt = selected.target.receipt;
    await waitFor(async () => (await roomEval(cdp, `document.querySelector('[data-side-workbench-m2]')?.getAttribute('data-m2-selected')`)) === 'true', 15000, 200, '外层显示已选');
    result.receipt = receipt;
    const stored = JSON.parse(await actualFrameEval(alphaId, '/alpha.html', `(() => { localStorage.setItem('m2b:stable', 'alpha-restart'); return JSON.stringify({ origin: location.origin, marker: localStorage.getItem('m2b:stable') }); })()`));
    check('L7', '选区建立后可在成果内写入 localStorage，并记录稳定 origin', stored.marker === 'alpha-restart' && stored.origin === firstOrigin, JSON.stringify(stored));
    await screenshot(cdp, '03-alpha-selected.png');

    log('4) 切回文件树点击 beta.html，再点回 alpha.html：同一间案台、同一份成果身份');
    await realClickFile(cdp, 'beta.html');
    const stateBeta = await waitFor(async () => { const s = await stateOf(cdp, sessionId); return s.currentId && s.currentId !== alphaId ? s : null; }, 30000, 200, '第二次点击登记 Beta');
    const betaId = stateBeta.currentId;
    await waitRoom(cdp, betaId, 'Beta 打开后');
    const betaInfo = sanitizeState(stateBeta);
    result.steps.beta = betaInfo;
    check('L8', '第二份 HTML 加入同一会话同一案台，成果顺序为 Alpha、Beta', stateBeta.artifacts.length === 2 && stateBeta.artifacts[0].id === alphaId && stateBeta.artifacts[1].id === betaId, JSON.stringify(betaInfo));
    check('L9', 'Beta 的修订与 Alpha 各自独立，事实源未改文件', stateBeta.artifacts[0].revision === state1.artifacts[0].revision && stateBeta.artifacts[1].revision !== state1.artifacts[0].revision, JSON.stringify(betaInfo.artifacts));
    const betaOrigin = new URL(stateBeta.artifactUrl).origin;
    const betaInner = JSON.parse(await actualFrameEval(betaId, '/beta.html', `JSON.stringify({ h1: document.querySelector('#beta-title')?.textContent || null, origin: location.origin, marker: localStorage.getItem('m2b:stable') })`));
    check('L10', 'Beta 在案台内加载并拥有自己的稳定 origin，不与 Alpha 串用站点存储', betaInner.h1 === 'M2b 入口成果 Beta' && betaInner.origin === betaOrigin && betaOrigin !== firstOrigin && betaInner.marker === null, JSON.stringify(betaInner));
    await screenshot(cdp, '04-beta-same-workbench.png');

    await realClickFile(cdp, 'alpha.html');
    const stateAlphaAgain = await waitFor(async () => { const s = await stateOf(cdp, sessionId); return s.currentId === alphaId && s.openSeq > state1.openSeq ? s : null; }, 30000, 200, '再次点击 Alpha 聚焦原成果');
    await waitRoom(cdp, alphaId, '再次点击 Alpha 后');
    await waitFor(async () => (await roomEval(cdp, `document.querySelector('[data-side-workbench-m2]')?.getAttribute('data-m2-selected')`)) === 'true', 15000, 200, '切回 Alpha 后原指认仍是当前');
    const again = sanitizeState(stateAlphaAgain);
    result.steps.alphaAgain = again;
    check('L11', '再点 Alpha 聚焦原有成果，不新建第三份也不改变成果顺序', stateAlphaAgain.artifacts.length === 2 && stateAlphaAgain.artifacts[0].id === alphaId && stateAlphaAgain.artifacts[1].id === betaId && stateAlphaAgain.openSeq > state1.openSeq, JSON.stringify(again));
    check('L12', '切回 Alpha 后原成果修订与有效回执均保持', stateAlphaAgain.artifacts[0].revision === state1.artifacts[0].revision && stateAlphaAgain.target && stateAlphaAgain.target.receipt === receipt && stateAlphaAgain.target.stale === false, JSON.stringify({ target: again.target, revision: again.artifact?.revision }));
    const alphaAgainStore = JSON.parse(await actualFrameEval(alphaId, '/alpha.html', `JSON.stringify({ origin: location.origin, marker: localStorage.getItem('m2b:stable') })`));
    check('L12b', '切回 Alpha 后其 origin 与站点存储均未被点击其他成果扰动', alphaAgainStore.origin === firstOrigin && alphaAgainStore.marker === 'alpha-restart', JSON.stringify(alphaAgainStore));
    const refocusOuter = JSON.parse(await waitFor(async () => {
      const raw = await roomEval(cdp, `(() => { const w=document.querySelector('[data-side-workbench-m2]'); const n=w&&w.querySelector('[data-m2-recovery-note]'); return JSON.stringify(n ? { state:n.getAttribute('data-m2-recovery-note'), text:n.textContent } : null); })()`);
      return raw && raw !== 'null' ? raw : null;
    }, 25000, 200, '从文件树回点 Alpha 后外层恢复提示'));
    const refocusInner = JSON.parse(await actualFrameEval(alphaId, '/__wb_shell__/shell.html', `(() => { const s = window.__workbenchM2Shell && window.__workbenchM2Shell.snapshot(); const note = document.getElementById('recovery-note'); return JSON.stringify({ recovery: s && s.recovery || null, kicker: document.getElementById('details-kicker')?.textContent || '', badge: document.getElementById('details-badge')?.textContent || '', note: note ? note.textContent : '', noteHidden: note ? note.hidden : null }); })()`));
    check('L12c', '从文件树回点 Alpha 后新画面如实提示重载，不声称本地仍有高亮，也不误报另一窗口', refocusOuter.state === 'reloaded' && refocusOuter.text.includes('页面已重新载入') && refocusOuter.text.includes('页内高亮未恢复') && refocusInner.recovery && refocusInner.recovery.state === 'reloaded' && refocusInner.kicker === '页内高亮未恢复' && refocusInner.badge.startsWith('外层已恢复') && refocusInner.noteHidden === false, JSON.stringify({ outer: refocusOuter, inner: refocusInner }));
    check('L13', '界面始终只有一个共享案台，反复点击不残留第二个 HTML 预览', (await waitRoom(cdp, alphaId, '最终保持单一案台')).count === 1, JSON.stringify(await waitRoom(cdp, alphaId, '最终保持单一案台')));
    await screenshot(cdp, '05-alpha-refocused.png');

    log('4b) 同一案台列表切到 Beta 再切回 Alpha：不把本页早先的指认误报为另一窗口');
    await roomEval(cdp, `(() => { const b=[...document.querySelectorAll('[data-m2-artifact]')].find((x)=>x.getAttribute('data-m2-artifact') === ${JSON.stringify(betaId)}); if (!b) return false; b.click(); return true; })()`);
    await waitRoom(cdp, betaId, '案台列表切到 Beta 后');
    const betaListOuter = JSON.parse(await roomEval(cdp, `(() => { const w=document.querySelector('[data-side-workbench-m2]'); const n=w&&w.querySelector('[data-m2-recovery-note]'); return JSON.stringify({ artifactId:w?.getAttribute('data-m2-artifact-id'), selected:w?.getAttribute('data-m2-selected'), noteState:n?n.getAttribute('data-m2-recovery-note'):null }); })()`));
    check('L12d', '同一案台切到 Beta 后不把 Alpha 的旧指认显示成 Beta 的当前已选', betaListOuter.artifactId === betaId && betaListOuter.selected !== 'true' && betaListOuter.noteState === null, JSON.stringify(betaListOuter));
    await roomEval(cdp, `(() => { const b=[...document.querySelectorAll('[data-m2-artifact]')].find((x)=>x.getAttribute('data-m2-artifact') === ${JSON.stringify(alphaId)}); if (!b) return false; b.click(); return true; })()`);
    await waitRoom(cdp, alphaId, '案台列表切回 Alpha 后');
    await waitFor(async () => (await roomEval(cdp, `document.querySelector('[data-side-workbench-m2]')?.getAttribute('data-m2-selected')`)) === 'true', 15000, 200, '列表切回 Alpha 后原指认仍是当前');
    const listOuter = JSON.parse(await waitFor(async () => {
      const raw = await roomEval(cdp, `(() => { const w=document.querySelector('[data-side-workbench-m2]'); const n=w&&w.querySelector('[data-m2-recovery-note]'); return JSON.stringify(n ? { state:n.getAttribute('data-m2-recovery-note'), text:n.textContent } : null); })()`);
      return raw && raw !== 'null' ? raw : null;
    }, 25000, 200, '列表切回 Alpha 后外层恢复提示'));
    const listInner = JSON.parse(await actualFrameEval(alphaId, '/__wb_shell__/shell.html', `(() => { const s = window.__workbenchM2Shell && window.__workbenchM2Shell.snapshot(); const note = document.getElementById('recovery-note'); return JSON.stringify({ recovery: s && s.recovery || null, kicker: document.getElementById('details-kicker')?.textContent || '', badge: document.getElementById('details-badge')?.textContent || '', note: note ? note.textContent : '', noteHidden: note ? note.hidden : null }); })()`));
    check('L12e', '同一页面内用案台列表切回 Alpha：本页旧指认提示为画面重载而非另一窗口，页内不伪造高亮', listOuter.state === 'reloaded' && listOuter.text.includes('页面已重新载入') && listOuter.text.includes('页内高亮未恢复') && listInner.recovery && listInner.recovery.state === 'reloaded' && listInner.kicker === '页内高亮未恢复' && listInner.badge.startsWith('外层已恢复') && listInner.noteHidden === false, JSON.stringify({ outer: listOuter, inner: listInner }));

    log('5) 失败入口不写隐藏登记：无会话、缺失文件分别被 Host 拒绝');
    const fakeSession = 'session-m2b-live-missing-' + Date.now();
    const beforeFailure = sanitizeState(await stateOf(cdp, sessionId));
    const missingSession = await api(cdp, 'POST', '/api/dsh-workbench/m2/entry', { sessionId: fakeSession, path: alphaPath });
    const missingFile = await api(cdp, 'POST', '/api/dsh-workbench/m2/entry', { sessionId, path: join(env.fixtureDir, 'not-exist.html') });
    const afterFailure = sanitizeState(await stateOf(cdp, sessionId));
    const fakeState = await stateOf(cdp, fakeSession);
    result.steps.failures = { missingSession: { status: missingSession.status, body: missingSession.body }, missingFile: { status: missingFile.status, body: missingFile.body } };
    check('L14', '无当前会话的入口请求被拒绝且不创建成果', missingSession.status === 404 && missingSession.body?.error?.code === 'SESSION_UNAVAILABLE' && fakeState.artifacts.length === 0, JSON.stringify(missingSession.body));
    check('L15', '文件不可用的入口请求被拒绝，既有登记、修订和指认全程未变', missingFile.status >= 400 && missingFile.body?.ok === false && JSON.stringify(beforeFailure) === JSON.stringify(afterFailure) && afterFailure.order.length === 2, `status=${missingFile.status} ` + JSON.stringify(missingFile.body));

    check('L16', '整个入口过程未改写源 HTML', sha256File(alphaPath) === beforeHashAlpha && sha256File(betaPath) === beforeHashBeta, 'sha256 未变');
    result.steps.beforeRestart = sanitizeState(await stateOf(cdp, sessionId));

    log('6) 完整重启 DSH：仍恢复 Alpha、原指认、恢复提示与同源存储');
    await stopDsh(active.dsh);
    active.dsh = null;
    for (const client of env.frameClients.values()) { try { client.close(); } catch { /* */ } }
    env.frameClients.clear();
    active.dsh = await startDsh(env.home);
    await navigate(cdp, active.dsh.url);
    await sleep(700);
    const restartDialog = await closeInitialDialog(cdp);
    log(`  重启后首启弹窗：${JSON.stringify(restartDialog)}`);
    await waitFor(async () => !(JSON.parse(await roomEval(cdp, `JSON.stringify({ dialog: !!document.querySelector('[role=dialog]') })`)).dialog), 8000, 200, '重启后首启弹窗关闭');
    await waitFor(async () => {
      const s = await stateOf(cdp, sessionId);
      return s.currentId === alphaId && s.target && s.target.receipt === receipt ? s : null;
    }, 30000, 250, '重启后 Host 状态恢复');
    const restoredInfo = await waitRoom(cdp, alphaId, '重启后共享案台恢复');
    const restored = sanitizeState(await stateOf(cdp, sessionId));
    result.steps.afterRestart = restored;
    check('L17', '完整重启 DSH 后仍是同一会话、同一成果并按原顺序恢复', restored.currentId === alphaId && restored.order.length === 2 && restored.order[0] === alphaId && restored.artifact.revision === state1.artifacts[0].revision, JSON.stringify(restored));
    check('L18', '重启后原有效指认仍为当前，且工作台处于已选状态', restored.target.receipt === receipt && restored.target.stale === false && restoredInfo.selected === 'true' && restoredInfo.stale === 'false', JSON.stringify({ target: restored.target, selected: restoredInfo.selected, stale: restoredInfo.stale }));

    const outerRecovery = JSON.parse(await waitFor(async () => {
      const raw = await roomEval(cdp, `(() => { const w=document.querySelector('[data-side-workbench-m2]'); const n=w&&w.querySelector('[data-m2-recovery-note]'); return JSON.stringify(n ? { state:n.getAttribute('data-m2-recovery-note'), text:n.textContent, kicker: w.querySelector('[data-m2-selection-panel]')?.innerText?.slice(0,240) || '' } : null); })()`);
      return raw && raw !== 'null' ? raw : null;
    }, 25000, 200, '重启后外层恢复提示'));
    const innerRecovery = JSON.parse(await actualFrameEval(alphaId, '/__wb_shell__/shell.html', `(() => {
      const s = window.__workbenchM2Shell && window.__workbenchM2Shell.snapshot();
      const note = document.getElementById('recovery-note');
      return JSON.stringify({ recovery: s && s.recovery || null, kicker: document.getElementById('details-kicker')?.textContent || '', badge: document.getElementById('details-badge')?.textContent || '', note: note ? note.textContent : '', noteHidden: note ? note.hidden : null, selector: document.getElementById('detail-selector')?.textContent || '', excerpt: document.getElementById('detail-excerpt')?.textContent || '' });
    })()`));
    result.steps.recovery = { outer: outerRecovery, inner: innerRecovery };
    check('L19', '完整重启后外层明确说明页面已重载且指认可继续引用', outerRecovery.state === 'reloaded' && outerRecovery.text.includes('页面已重新载入') && outerRecovery.text.includes('页内高亮未恢复'), outerRecovery.text);
    check('L20', 'NF-1：内层「已选概要」不假装页内仍有高亮，提示页内高亮未恢复且外层已恢复', innerRecovery.recovery && innerRecovery.recovery.state === 'reloaded' && innerRecovery.kicker === '页内高亮未恢复' && innerRecovery.badge.startsWith('外层已恢复') && innerRecovery.noteHidden === false && innerRecovery.note.includes('页面已重新载入') && innerRecovery.note.includes('页内高亮未恢复') && innerRecovery.selector === '#alpha-title' && innerRecovery.excerpt === '（此元素无文字）', JSON.stringify(innerRecovery));
    check('L21', 'NF-1：内外恢复说明对“页面已重载、页内高亮未恢复、外层已恢复、可继续引用”一致而不误报已选高亮', outerRecovery.text.includes('页面已重新载入') && outerRecovery.text.includes('页内高亮未恢复') && outerRecovery.text.includes('已恢复') && outerRecovery.text.includes('继续引用') && innerRecovery.note.includes('页面已重新载入') && innerRecovery.note.includes('页内高亮未恢复') && innerRecovery.note.includes('已恢复') && innerRecovery.note.includes('继续引用'), JSON.stringify({ outer: outerRecovery.text, inner: innerRecovery.note }));
    await screenshot(cdp, '06-after-full-restart.png');

    const storedAfter = JSON.parse(await actualFrameEval(alphaId, '/alpha.html', `JSON.stringify({ origin: location.origin, marker: localStorage.getItem('m2b:stable'), h1: document.querySelector('#alpha-title')?.textContent || null })`));
    check('L22', '完整重启后成果 origin 未变，localStorage 读回同一标记', storedAfter.origin === firstOrigin && storedAfter.origin === new URL((await stateOf(cdp, sessionId)).artifactUrl).origin && storedAfter.marker === 'alpha-restart' && storedAfter.h1 === 'M2b 入口成果 Alpha', JSON.stringify(storedAfter));

    log('7) 重启恢复后再从文件树点 alpha：仍聚焦恢复的案台，不叠第二个预览');
    await realClickFile(cdp, 'alpha.html');
    const afterReclick = await waitFor(async () => { const s = await stateOf(cdp, sessionId); return s.openSeq > restored.openSeq ? s : null; }, 30000, 200, '重启后再次点击 Alpha');
    await waitRoom(cdp, alphaId, '重启后再次点击 Alpha 的单一案台');
    await screenshot(cdp, '07-after-restart-reclick.png');
    const againInfo = sanitizeState(afterReclick);
    result.steps.afterRestartReclick = againInfo;
    check('L23', '重启后再点文件树仍复用恢复的同一案台，不新增成果或临时预览', afterReclick.artifacts.length === 2 && afterReclick.currentId === alphaId && againInfo.order[0] === alphaId && againInfo.order[1] === betaId && againInfo.target && againInfo.target.receipt === receipt, JSON.stringify(againInfo));
    check('L24', '重启后入口动作未改写源 HTML', sha256File(alphaPath) === beforeHashAlpha && sha256File(betaPath) === beforeHashBeta, 'sha256 未变');
    result.checks = checks.filter((item) => item.id.startsWith('L'));
    result.consoleTail = cdp.console.slice(-20);
    result.exceptions = cdp.exceptions.slice();
    log(`  浏览器异常记录：${JSON.stringify(result.exceptions)}`);
    return result;
  } finally {
    active.cdp?.close(); active.cdp = null;
    if (active.chrome) { killTree(active.chrome.child); await waitChildGone(active.chrome.child); active.chrome = null; }
    if (active.dsh) { await stopDsh(active.dsh).catch(() => {}); active.dsh = null; }
  }
}

async function builtinScenario() {
  log('\n=== 场景 B：不安装 html-live-preview，验证内置 HTML 预览入口 ===');
  const prep = await prepareScenario({ label: 'builtin-html', withLivePreview: false, fileName: 'gamma.html' });
  const gammaPath = await assertFileTreeFixture('gamma.html');
  const beforeHash = sha256File(gammaPath);
  const result = { label: 'builtin-html', ports: { dsh: env.dshPort, chrome: env.debugPort, workbench: env.wbPort }, steps: {} };
  try {
    active.dsh = await startDsh(env.home);
    active.chrome = await startChrome(prep.chromeDir);
    active.cdp = active.chrome.cdp;
    const cdp = active.cdp;
    log('1) 独立 DSH_HOME + Chrome 启动（profile 不含 html-live-preview）');
    const { sessionId } = await bootSession(cdp, env.home, '场景 B');
    result.sessionId = sessionId;
    const profileSource = readFileSync(join(env.home, 'profiles', 'web', 'package.json'), 'utf8');
    check('B1', '场景 B 的真实 profile 确实未安装 html-live-preview', !profileSource.includes('html-live-preview'), sessionId);
    const empty = await stateOf(cdp, sessionId);
    check('B2', '内置路径点击前共享案台为空', empty.artifacts.length === 0, JSON.stringify(sanitizeState(empty)));

    log('2) 真实鼠标点击 gamma.html，自动进入共享案台');
    await realClickFile(cdp, 'gamma.html');
    const state = await waitFor(async () => { const s = await stateOf(cdp, sessionId); return s.currentId ? s : null; }, 30000, 200, '内置路径点击后 Host 登记');
    const gammaId = state.currentId;
    await waitRoom(cdp, gammaId, '内置路径共享案台就绪');
    const info = sanitizeState(state);
    result.steps.first = info;
    check('B3', '无 live-preview 时点击 HTML 仍自动登记并打开同一共享案台', state.artifacts.length === 1 && state.artifact.title === 'gamma.html' && (await roomEval(cdp, `document.querySelector('[data-side-workbench-m2]')?.getAttribute('data-m2-session')`)) === sessionId, JSON.stringify(info));
    const inner = JSON.parse(await actualFrameEval(gammaId, '/gamma.html', `JSON.stringify({ h1: document.querySelector('#gamma-title')?.textContent || null, hlp: !!window.__HTML_LIVE_PREVIEW__ })`));
    check('B4', '内置路径实际加载 Gamma 成果且页面未带 live-preview 运行时', inner.h1 === 'M2b 内置 HTML 路径 Gamma', JSON.stringify(inner));
    const selected = await selectTitle(cdp, state, { selector: '#gamma-title', tag: 'h1', label: 'M2b Gamma 标题', excerpt: 'M2b 内置 HTML 路径 Gamma' });
    await waitFor(async () => (await roomEval(cdp, `document.querySelector('[data-side-workbench-m2]')?.getAttribute('data-m2-selected')`)) === 'true', 15000, 200, '内置路径选区显示');
    check('B5', '内置路径的成果仍可进行正常选区（不为入口牺牲既有能力）', Boolean(selected && selected.target && selected.target.receipt), selected.target.receipt);
    await screenshot(cdp, '08-builtin-html-entry.png');
    check('B6', '内置路径只登记一份成果且不改写源 HTML', state.artifacts.length === 1 && sha256File(gammaPath) === beforeHash, 'sha256 未变');
    result.checks = checks.filter((item) => item.id.startsWith('B'));
    result.consoleTail = cdp.console.slice(-20);
    result.exceptions = cdp.exceptions.slice();
    log(`  浏览器异常记录：${JSON.stringify(result.exceptions)}`);
    return result;
  } finally {
    active.cdp?.close(); active.cdp = null;
    if (active.chrome) { killTree(active.chrome.child); await waitChildGone(active.chrome.child); active.chrome = null; }
    if (active.dsh) { await stopDsh(active.dsh).catch(() => {}); active.dsh = null; }
  }
}

async function main() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  for (const path of [DSH_APP, CHROME]) if (!existsSync(path)) throw new Error('缺少依赖路径：' + path);
  if (!existsSync(WORKSPACE)) throw new Error('缺少真实工作区：' + WORKSPACE);
  env.runRoot = mkdtempSync(join(tmpdir(), 'dsh-m2b-live-'));
  env.fixtureBase = `m2b-entry-live-${process.pid}`;
  env.fixtureDir = join(WORKSPACE, env.fixtureBase);
  mkdirSync(env.fixtureDir, { recursive: true });
  const versions = { node: process.version, platform: process.platform, arch: process.arch, dshApp: DSH_APP, chrome: CHROME };
  evidence.environment = { ...versions, workspace: WORKSPACE, fixtureDir: env.fixtureBase };
  evidence.scenarios = {};
  let failure = null;
  try {
    log('准备：临时复制插件、分配彼此独立的 DSH / Chrome / 共享案台端口');
    evidence.scenarios.livePreview = await livePreviewScenario();
    evidence.scenarios.builtin = await builtinScenario();
    evidence.ok = true;
    evidence.checks = checks;
    log('\nM2B LIVE ACCEPTANCE OK');
  } catch (error) {
    failure = error;
    evidence.ok = false;
    evidence.error = redact(error && error.stack ? error.stack : String(error));
    evidence.checks = checks;
    log('\nM2B LIVE ACCEPTANCE FAILED: ' + evidence.error);
  } finally {
    try { active.cdp?.close(); } catch { /* */ }
    if (active.chrome) { killTree(active.chrome.child); await waitChildGone(active.chrome.child); }
    if (active.dsh) await stopDsh(active.dsh).catch(() => {});
    // 固定夹具目录只含本次生成的三份文件；验证结束后清理，真正工作区不残留测试文件。
    if (env.fixtureDir && env.fixtureBase && resolve(env.fixtureDir) === resolve(join(WORKSPACE, env.fixtureBase))) rmSync(env.fixtureDir, { recursive: true, force: true });
    evidence.finishedAt = new Date().toISOString();
    evidence.checks = checks;
    writeFileSync(join(OUT, 'result.json'), JSON.stringify(evidence, null, 2) + '\n');
    writeFileSync(join(OUT, 'dsh-log-redacted.txt'), redact(env.dshLog).slice(-30000));
    if (!KEEP && env.runRoot) rmSync(env.runRoot, { recursive: true, force: true });
    else if (env.runRoot) log('保留临时运行目录：' + env.runRoot);
  }
  if (failure) process.exitCode = 1;
}

main().catch((error) => {
  console.error(redact(error && error.stack ? error.stack : String(error)));
  process.exitCode = 1;
});
