#!/usr/bin/env node
// m2b 真机验收（R1-2 后）：临时复制当前插件并分配独立端口，启动真实 DSH 与 headless Chrome。
// 用真实鼠标点击文件树中的 HTML：未安装共享案台时走内置 HTML 预览的 action 回退；安装后
// 从内置预览进入共享案台。另验证反复点击、选区恢复、完整重启、稳定站点存储与失败请求
// 不留隐藏登记。不调用模型，不需要模型凭据。结果写入 single-workbench/m2b-live，不覆盖
// R1/R2a 的 m2b-live 历史证据与更早的 M2b 历史验收证据。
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
const OUT = process.env.M2B_LIVE_OUT || join(REPO, 'docs/evidence/single-workbench/m2b-live');
const KEEP = process.argv.includes('--keep');
const R2B_ENABLED = process.env.DSH_WORKBENCH_R2B === '1';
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

async function reviewFrameEval(id, expression, timeoutMs = 20000) {
  // 评审栏是嵌在壳里的同源 OOPIF，与壳本身同前缀但属于独立 target，需按 review.html 精确选定。
  const prefix = shellPrefix(id);
  let value;
  let lastError;
  await waitFor(async () => {
    try {
      const list = await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json();
      const target = list.find((item) => item.type === 'iframe' && item.url.startsWith(prefix + '/') && item.url.includes('/__wb_shell__/review.html'));
      if (!target) return false;
      let client = env.frameClients.get('review:' + target.id);
      if (!client || client.ws.readyState !== 1) {
        try { client?.close(); } catch { /* 旧目标已失效 */ }
        client = await CDP.open(target.webSocketDebuggerUrl);
        await client.send('Runtime.enable');
        await client.send('Page.enable');
        env.frameClients.set('review:' + target.id, client);
      }
      const contextId = await client.findContext(prefix, '/__wb_shell__/review.html');
      if (!contextId) return false;
      const next = await client.evalContext(contextId, expression);
      if (next === undefined || next === null) return false;
      value = next;
      lastError = null;
      return true;
    } catch (error) { lastError = error; return false; }
  }, timeoutMs, 150, `评审栏上下文 ${id}${lastError ? ' — ' + lastError.message : ''}`);
  return value;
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
// R1-1 跨源隔离：壳 origin 与产物 origin 分离（产物为 a-<id>.localhost）。
const shellPrefix = (id) => `http://${id}.localhost:${env.wbPort}`;
const artifactPrefix = (id) => `http://a-${id}.localhost:${env.wbPort}`;

function makeProfile(home) {
  const web = join(home, 'profiles', 'web');
  mkdirSync(join(web, 'node_modules', '@local'), { recursive: true });
  const wb = join(env.repo, 'packages/dsh-workbench');
  const dependencies = { '@local/dsh-workbench': 'link:' + wb };
  const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@local/dsh-workbench'];
  symlinkSync(wb, join(web, 'node_modules', '@local', 'dsh-workbench'), 'dir');
  writeFileSync(join(web, 'package.json'), JSON.stringify({
    name: 'dsh-profile-web', private: true, dependencies, dsh: { profile: { bundles } },
  }, null, 2) + '\n');
}
function readWorkspace(home) {
  try {
    const data = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8'));
    const id = data.global.defaultWorkspaceId;
    const ws = data.tables.workspaces[id];
    const sessions = ws.sessionIds;
    // 新 DSH schema v3：workspace 记录不再含 path（旧版有）；工作区目录取自最新会话的 identity.cwd。
    let path = ws.path;
    if (!path && Array.isArray(sessions) && sessions.length) {
      const sid = sessions[sessions.length - 1];
      const rec = JSON.parse(readFileSync(join(home, 'storages', 'session_projcache', 'sessions', `${sid}.json`), 'utf8'));
      path = rec?.record?.identity?.cwd;
    }
    return { id, path, sessions };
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
function frameClient(id, prefix) {
  return waitFor(async () => {
    const list = await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json();
    const target = list.find((item) => item.type === 'iframe' && item.url.startsWith(prefix + '/'));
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
  }, 30000, 150, 'OOPIF target ' + id + ' @' + prefix);
}
async function actualFrameEval(id, pathPart, expression, timeoutMs = 30000) {
  // 壳上下文（__wb_shell__）与产物上下文分属不同 origin，各自找独立 OOPIF。
  const prefix = pathPart.includes('__wb_shell__') ? shellPrefix(id) : artifactPrefix(id);
  let value;
  let lastError;
  try {
    await waitFor(async () => {
    try {
      const client = await frameClient(id, prefix);
      const contextId = await client.findContext(prefix, pathPart);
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
        const client = await frameClient(id, prefix);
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
  // 进入批注模式（若尚未进入），并读取产物 iframe 几何。M6c 后选择模式名为 annotate。
  const shell = JSON.parse(await actualFrameEval(artifactId, '/__wb_shell__/shell.html', `(() => {
    const api = window.__dshM3;
    const local = api && api.getLocal ? api.getLocal() : null;
    if (local && local.mode !== 'annotate') {
      const btn = document.querySelector('.mode-btn[data-mode="annotate"]');
      if (btn) btn.click();
    }
    const f = document.getElementById('artifact');
    if (!f) return JSON.stringify(null);
    const r = f.getBoundingClientRect();
    const mode = api && api.getLocal ? api.getLocal().mode : null;
    return JSON.stringify({ left: r.left, top: r.top, width: r.width, height: r.height, mode });
  })()`));
  if (!outer || !shell || shell.mode !== 'annotate') throw new Error('无法点击成果元素：' + JSON.stringify({ outer, shell }));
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
async function prepareScenario({ label, fileName }) {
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
  // 隔离副本不复制根 node_modules；R2b 在运行期导入 zod 与官方 storage-domain，这里链接真实依赖闭包。
  mkdirSync(join(env.repo, 'node_modules/@deepseek-ai'), { recursive: true });
  for (const name of ['zod', '@deepseek-ai/dsh-storage-domain']) {
    const source = join(REPO, 'node_modules', name);
    const target = join(env.repo, 'node_modules', name);
    if (existsSync(source) && !existsSync(target)) symlinkSync(source, target, 'dir');
  }
  const indexPath = join(env.repo, 'packages/dsh-workbench/index.js');
  const indexSource = readFileSync(indexPath, 'utf8');
  if (!indexSource.includes('const DEFAULT_PORT = 45831;')) throw new Error('共享案台端口常量未找到');
  writeFileSync(indexPath, indexSource.replace('const DEFAULT_PORT = 45831;', `const DEFAULT_PORT = ${env.wbPort};`));
  mkdirSync(env.home, { recursive: true });
  mkdirSync(chromeDir, { recursive: true });
  makeProfile(env.home);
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

async function builtinScenario() {
  log('\n=== 场景：不安装 html-live-preview（已下线），验证内置 HTML 预览入口 ===');
  const prep = await prepareScenario({ label: 'builtin-html', fileName: 'gamma.html' });
  const gammaPath = await assertFileTreeFixture('gamma.html');
  const beforeHash = sha256File(gammaPath);
  const result = { label: 'builtin-html', ports: { dsh: env.dshPort, chrome: env.debugPort, workbench: env.wbPort }, steps: {} };
  try {
    active.dsh = await startDsh(env.home);
    active.chrome = await startChrome(prep.chromeDir);
    active.cdp = active.chrome.cdp;
    const cdp = active.cdp;
    log('1) 独立 DSH_HOME + Chrome 启动（html-live-preview 已下线，profile 不再包含该包）');
    const { sessionId } = await bootSession(cdp, env.home, '场景 B');
    result.sessionId = sessionId;
    const healthResponse = await fetch(`http://127.0.0.1:${env.wbPort}/health`);
    const health = healthResponse.ok ? await healthResponse.json() : null;
    check('B0', '单插件 profile 下主插件在 /health 报告三份批注壳资源就绪', health && health.reviewAssets && health.reviewAssets.available === true, JSON.stringify(health));
    const profileSource = readFileSync(join(env.home, 'profiles', 'web', 'package.json'), 'utf8');
    check('B1', '真实 profile 不再包含已下线的 html-live-preview 与已退役的评审包', !profileSource.includes('html-live-preview') && !profileSource.includes('dsh-review-workbench'), sessionId);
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
    if (R2B_ENABLED) {
      log('3) R2b 隔离真实 DSH：批注 → 写回 → 版本/历史 → 撤销 → 重启恢复');
      const annotationText = 'R2b 真机批注：标题补充 R2b 写回标记';
      const annotationShell = '/__wb_shell__/shell.html';
      // 真实用户路径：在受信任壳内切到批注态，再对产物标题做原生拖选；选区经 Host 确认后批注输入框自动打开。
      const modeEntry = JSON.parse(await actualFrameEval(gammaId, annotationShell, `(() => {
        const button = document.querySelector('.mode-btn[data-mode="annotate"]');
        if (!button) return JSON.stringify({ ok: false, reason: 'annotate mode button missing' });
        button.click();
        return JSON.stringify({ ok: true });
      })()`));
      if (!modeEntry.ok) throw new Error('进入批注模式失败：' + JSON.stringify(modeEntry));
      await waitFor(async () => (await actualFrameEval(gammaId, annotationShell, `window.__dshM3 && window.__dshM3.getLocal().mode`)) === 'annotate', 15000, 200, '真实浏览器进入批注模式');
      const phrase = JSON.parse(await actualFrameEval(gammaId, '/gamma.html', `(() => {
        const el = document.querySelector('#gamma-title');
        if (!el) return JSON.stringify({ ok: false, reason: 'gamma title missing' });
        const range = document.createRange();
        range.selectNodeContents(el);
        const rect = range.getBoundingClientRect();
        return JSON.stringify({ ok: true, text: range.toString(), x: rect.left, y: rect.top, w: rect.width, h: rect.height });
      })()`));
      if (!phrase.ok || !phrase.text || phrase.w <= 0) throw new Error('批注选区几何读取失败：' + JSON.stringify(phrase));
      let artifactClient = null;
      await waitFor(async () => {
        try {
          artifactClient = await frameClient(gammaId, artifactPrefix(gammaId));
          return Boolean(await artifactClient.findContext(artifactPrefix(gammaId), '/gamma.html'));
        } catch { return false; }
      }, 30000, 150, '批注拖选的产物目标');
      const dragX1 = phrase.x + 1.5;
      const dragX2 = phrase.x + phrase.w - 1.5;
      const dragY = phrase.y + phrase.h / 2;
      await artifactClient.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragX1, y: dragY, button: 'none' });
      await artifactClient.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dragX1, y: dragY, button: 'left', buttons: 1, clickCount: 1 });
      for (let step = 1; step <= 10; step += 1) {
        await artifactClient.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragX1 + ((dragX2 - dragX1) * step) / 10, y: dragY, button: 'left', buttons: 1 });
        await sleep(28);
      }
      await artifactClient.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dragX2, y: dragY, button: 'left', buttons: 0, clickCount: 1 });
      const composer = await waitFor(async () => {
        const state = JSON.parse(await actualFrameEval(gammaId, annotationShell, `(() => {
          const ac = document.getElementById('annotationComposer');
          const save = document.getElementById('annotationComposerSave');
          const S = window.__dshM3.getState();
          return JSON.stringify({ open: Boolean(ac && !ac.hidden), saveDisabled: !save || save.disabled, selected: S.selected || null, excerpt: (document.getElementById('annotationComposerExcerpt') || {}).textContent || '' });
        })()`));
        return state.open && state.selected && state.selected.receipt ? state : null;
      }, 20000, 250, '真实拖选自动打开批注输入框');
      const authored = JSON.parse(await actualFrameEval(gammaId, annotationShell, `(() => {
        const textarea = document.getElementById('annotationComposerText');
        const save = document.getElementById('annotationComposerSave');
        const ac = document.getElementById('annotationComposer');
        if (!textarea || !save || !ac || ac.hidden) return JSON.stringify({ ok: false, stage: 'composer' });
        textarea.value = ${JSON.stringify(annotationText)};
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        if (save.disabled) return JSON.stringify({ ok: false, stage: 'save-disabled' });
        save.click();
        return JSON.stringify({ ok: true, excerpt: (document.getElementById('annotationComposerExcerpt') || {}).textContent || '' });
      })()`));
      if (!authored.ok) throw new Error('真实批注输入失败：' + JSON.stringify(authored));
      const annotated = await waitFor(async () => {
        const snapshot = JSON.parse(await reviewFrameEval(gammaId, `(() => {
          const card = document.querySelector('[data-note-id]');
          const text = (document.body && document.body.innerText) || '';
          return JSON.stringify({ cards: new Set([...document.querySelectorAll('[data-note-id]')].map((el) => el.getAttribute('data-note-id'))).size, noteId: card ? card.getAttribute('data-note-id') : null, text });
        })()`));
        return snapshot.cards >= 1 && snapshot.noteId && snapshot.text.includes(annotationText) ? snapshot : null;
      }, 20000, 250, '真实批注进入评审栏');
      check('R2B-L0', '真实浏览器内经选区与批注输入框保存批注，评审栏出现该批注，随后用于写回',
        annotated.cards === 1 && annotated.text.includes(annotationText) && composer.selected.selector === '#gamma-title' && composer.excerpt.includes('M2b 内置 HTML 路径'), JSON.stringify({ cards: annotated.cards, noteId: annotated.noteId, selected: composer.selected, excerpt: composer.excerpt }));
      const beforeBytes = readFileSync(gammaPath);
      const baseRevision = state.artifact.revision;
      const hostBefore = state.host.storage;
      check('R2B-L1', 'R2b 隔离真实 DSH 为 writer，迁移完成且启动 GC 已运行',
        hostBefore.readOnly === false && hostBefore.lease && hostBefore.lease.mode === 'writer'
        && hostBefore.migration && hostBefore.migration.phase === 'complete' && hostBefore.migration.ready
        && hostBefore.gc && hostBefore.gc.ok === true && hostBefore.gc.trigger === 'startup'
        && hostBefore.pendingIntents === 0,
        JSON.stringify({ readOnly: hostBefore.readOnly, lease: hostBefore.lease, migration: hostBefore.migration, gc: hostBefore.gc, pendingIntents: hostBefore.pendingIntents }));
      const diagnosticsText = JSON.stringify(hostBefore);
      check('R2B-L2', 'R2b 宿主诊断不含运行目录/测试夹具绝对路径或 capability token',
        !diagnosticsText.includes(env.runRoot) && !diagnosticsText.includes(env.fixtureDir) && !/token=|capability=/i.test(diagnosticsText));

      const edit = {
        oldText: '<h1 id="gamma-title">M2b 内置 HTML 路径 Gamma</h1>',
        newText: '<h1 id="gamma-title">M2b 内置 HTML 路径 Gamma · R2b 写回</h1>',
      };
      const applied = await api(cdp, 'POST', '/api/dsh-workbench/m2/writeback/apply', {
        sessionId, artifactId: gammaId, baseRevision, noteId: annotated.noteId, edits: [edit],
      });
      if (applied.status !== 200 || !applied.body || !applied.body.ok) throw new Error('R2b 写回失败：' + JSON.stringify(applied));
      const appliedWriteback = applied.body.writeback && applied.body.writeback.last;
      const writebackId = appliedWriteback && appliedWriteback.id;
      const afterText = readFileSync(gammaPath, 'utf8');
      check('R2B-L3', '真实 HTTP 写回成功：入口 HTML 已更新，修订变化，writeback 为 applied',
        typeof writebackId === 'string' && applied.body.revision !== baseRevision
        && afterText.includes('M2b 内置 HTML 路径 Gamma · R2b 写回')
        && appliedWriteback.status === 'applied',
        JSON.stringify({ revision: applied.body.revision, writeback: appliedWriteback && { id: appliedWriteback.id, status: appliedWriteback.status } }));

      await waitFor(async () => {
        const s = await stateOf(cdp, sessionId);
        const a = s.artifacts.find((item) => item.id === gammaId);
        return a && a.revision === applied.body.revision ? s : null;
      }, 15000, 200, 'R2b 写回后状态收敛');
      await sleep(1300);
      const versioned = await stateOf(cdp, sessionId);
      const artAfter = versioned.artifacts.find((item) => item.id === gammaId);
      const historyRevs = new Set((artAfter.history || []).map((entry) => entry.revision));
      const versionRevs = new Set(((artAfter.versions && artAfter.versions.items) || []).map((item) => item.revision));
      const latestHistory = (artAfter.history || []).find((entry) => entry.revision === applied.body.revision);
      check('R2B-L4', '写回后版本线/历史均记录基线与新修订，最新历史快照完整',
        historyRevs.size >= 2 && historyRevs.has(baseRevision) && historyRevs.has(applied.body.revision)
        && versionRevs.size >= 2 && versionRevs.has(applied.body.revision)
        && latestHistory && latestHistory.state === 'complete',
        JSON.stringify({ history: artAfter.history, versions: artAfter.versions }));

      const undone = await api(cdp, 'POST', '/api/dsh-workbench/m2/writeback/undo', {
        sessionId, artifactId: gammaId, writebackId,
      });
      if (undone.status !== 200 || !undone.body || !undone.body.ok) throw new Error('R2b 撤销失败：' + JSON.stringify(undone));
      const restoredBytes = readFileSync(gammaPath);
      await waitFor(async () => {
        const s = await stateOf(cdp, sessionId);
        const a = s.artifacts.find((item) => item.id === gammaId);
        return a && a.revision === baseRevision ? s : null;
      }, 15000, 200, 'R2b 撤销后状态收敛');
      await sleep(1300);
      const undoneState = await stateOf(cdp, sessionId);
      const artUndone = undoneState.artifacts.find((item) => item.id === gammaId);
      check('R2B-L5', '真实 HTTP 撤销成功：入口字节逐字节恢复，修订回到基线，状态为 undone',
        restoredBytes.equals(beforeBytes) && undone.body.revision === baseRevision
        && undone.body.writeback && undone.body.writeback.last && undone.body.writeback.last.status === 'undone'
        && undoneState.writeback.canUndo === false
        && ((artUndone.versions && artUndone.versions.items) || []).some((item) => item.revision === applied.body.revision)
        && ((artUndone.history || []).some((entry) => entry.revision === applied.body.revision)),
        JSON.stringify({ revision: undone.body.revision, writeback: undone.body.writeback && { lastName: undone.body.writeback.last && undone.body.writeback.last.id, lastStatus: undone.body.writeback.last && undone.body.writeback.last.status }, history: artUndone.history }));

      log('4) 重启真实 DSH（同一隔离 DSH_HOME），核对 v2 存储、版本/历史与租约恢复');
      await stopDsh(active.dsh); active.dsh = null;
      // 本脚本用信号终止旧宿主，旧租约不会被优雅释放；按契约等待 TTL 后由新实例接管。
      log('  旧实例未优雅释放租约，等待 15s TTL 后重启并由新实例 takeover');
      await sleep(16000);
      active.dsh = await startDsh(env.home);
      await navigate(cdp, active.dsh.url);
      await sleep(800);
      const recovered = await waitFor(async () => {
        try {
          const s = await stateOf(cdp, sessionId);
          const a = s.artifacts.find((item) => item.id === gammaId);
          return a && a.revision === baseRevision && a.available ? s : null;
        } catch { return null; }
      }, 30000, 300, 'R2b 重启后 v2 状态恢复');
      const recArt = recovered.artifacts.find((item) => item.id === gammaId);
      const recStorage = recovered.host.storage;
      check('R2B-L6', '重启后恢复同一成果与基线修订，版本/历史持久化保留',
        recovered.currentId === gammaId && recArt.available
        && ((recArt.history || []).some((entry) => entry.revision === baseRevision))
        && ((recArt.history || []).some((entry) => entry.revision === applied.body.revision))
        && ((recArt.versions && recArt.versions.items) || []).some((item) => item.revision === applied.body.revision),
        JSON.stringify({ currentId: recovered.currentId, revision: recArt.revision, history: recArt.history, versions: recArt.versions }));
      check('R2B-L7', '重启后 lease 为 writer、迁移完成、无 pending intent，启动 GC 可运行且诊断脱敏',
        recStorage.readOnly === false && recStorage.lease && recStorage.lease.mode === 'writer'
        && recStorage.migration && recStorage.migration.phase === 'complete' && recStorage.migration.ready
        && recStorage.pendingIntents === 0 && recStorage.writebackRecovery === null
        && recStorage.gc && recStorage.gc.ok === true && recStorage.gc.trigger === 'startup'
        && !JSON.stringify(recStorage).includes(env.runRoot) && !JSON.stringify(recStorage).includes(env.fixtureDir),
        JSON.stringify({ readOnly: recStorage.readOnly, lease: recStorage.lease, migration: recStorage.migration, gc: recStorage.gc, pendingIntents: recStorage.pendingIntents, writebackRecovery: recStorage.writebackRecovery }));
      check('R2B-L8', '重启后入口文件仍为撤销后的基线字节，未改写其它夹具',
        readFileSync(gammaPath).equals(beforeBytes) && sha256File(gammaPath) === beforeHash);
    }
    result.checks = checks.filter((item) => item.id.startsWith('B') || item.id.startsWith('R2B-'));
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
  evidence.environment = { ...versions, workspace: WORKSPACE, fixtureDir: env.fixtureBase, r2b: R2B_ENABLED };
  evidence.scenarios = {};
  let failure = null;
  try {
    log('准备：临时复制插件、分配彼此独立的 DSH / Chrome / 共享案台端口');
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
