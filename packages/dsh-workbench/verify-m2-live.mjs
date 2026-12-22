#!/usr/bin/env node
// M2a 真实环境验收：真实 DSH 进程 + 真实 headless Chrome + 真实 storageDomain。
// 覆盖 A1（完整重启恢复有效指认并带入输入框）、A2（离线改文件后旧指认失效且不重锚）、
// A3（完整重启后同源 localStorage / IndexedDB 可读）。不调用模型，不需要模型凭据。
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');
const DSH_APP = process.env.DSH_APP_BIN || '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness';
const DSH_BIN = process.env.DSH_BIN || '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js';
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const WORKSPACE = process.env.M2A_LIVE_WORKSPACE || '/Users/xudong/Documents/deepseek-harness/default-workspace';
const OUT = process.env.M2A_LIVE_OUT || join(REPO, 'docs/evidence/m2a-live');
const WB_PORT = 45831; // index.js 的 DEFAULT_PORT；验收时要求它空闲
const KEEP = process.argv.includes('--keep');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const checks = [];
const evidence = { startedAt: new Date().toISOString(), suite: 'dsh-workbench M2a live acceptance', ok: false };

function log(message) { console.log(message); }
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
  if (child.exitCode === null && !child.signalCode) { try { child.kill('SIGKILL'); } catch { /* 已退出 */ } await Promise.race([exited, sleep(2000)]); }
}

class CDP {
  constructor(ws) { this.ws = ws; this.seq = 0; this.pending = new Map(); this.contexts = new Map(); this.lastError = null;
    ws.addEventListener('message', (event) => this.onMessage(event));
  }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((resolveOpen, reject) => { ws.addEventListener('open', resolveOpen, { once: true }); ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')), { once: true }); });
    return new CDP(ws);
  }
  onMessage(event) {
    const message = JSON.parse(String(event.data));
    if (message.id) {
      const pending = this.pending.get(message.id); if (!pending) return;
      this.pending.delete(message.id);
      message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result);
      return;
    }
    if (message.method === 'Runtime.executionContextCreated') {
      const ctx = message.params.context;
      if (ctx.auxData && ctx.auxData.isDefault === false) return;
      this.contexts.set(ctx.id, { id: ctx.id, origin: ctx.origin, name: ctx.name, auxData: ctx.auxData });
    } else if (message.method === 'Runtime.executionContextDestroyed') {
      this.contexts.delete(message.params.executionContextId);
    } else if (message.method === 'Runtime.executionContextsCleared') {
      this.contexts.clear();
    } else if (message.method === 'Runtime.exceptionThrown') {
      this.lastError = message.params.exceptionDetails;
    }
  }
  send(method, params = {}) {
    return new Promise((resolveSend, reject) => {
      const id = ++this.seq; this.pending.set(id, { resolve: resolveSend, reject });
      try { this.ws.send(JSON.stringify({ id, method, params })); } catch (error) { this.pending.delete(id); reject(error); }
    });
  }
  async evalContext(contextId, expression) {
    const result = await this.send('Runtime.evaluate', { contextId, expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) {
      const ex = result.exceptionDetails.exception;
      throw new Error('页面求值失败：' + (ex && (ex.description || ex.value) || result.exceptionDetails.text));
    }
    return result.result.value;
  }
  async evalDefault(expression) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) {
      const ex = result.exceptionDetails.exception;
      throw new Error('成果页面求值失败：' + (ex && (ex.description || ex.value) || result.exceptionDetails.text));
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
  async evaluateWhere(prefix, pathPart, expression, timeoutMs = 10000) {
    let lastError;
    let lastValue;
    await waitFor(async () => {
      const contextId = await this.findContext(prefix, pathPart);
      if (!contextId) return false;
      try {
        lastValue = await this.evalContext(contextId, expression);
        return Boolean(lastValue) || lastValue === 0;
      } catch (error) { lastError = error; return false; }
    }, timeoutMs, 100, '页面上下文 ' + prefix + pathPart);
    return lastValue;
  }
  async poll(prefix, pathPart, expression, timeoutMs = 15000, label = '页面条件') {
    return waitFor(async () => {
      const contextId = await this.findContext(prefix, pathPart);
      if (!contextId) return null;
      try { const value = await this.evalContext(contextId, expression); return value || null; } catch { return null; }
    }, timeoutMs, 150, label);
  }
  close() { try { this.ws.close(); } catch { /* 已关闭 */ } }
}

const fixtures = {
  htmlA: `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>M2a 成果 A</title><link rel="stylesheet" href="style.css"></head>
<body>
<h1 id="report-title">M2a 验收成果 A · 第一修订</h1>
<p id="hint">同一成果，刷新和重启后仍是同一间案台。</p>
<p id="counter">点击次数：0</p>
<button id="bump" type="button" onclick="window.__wbBump()">记一次点击</button>
<pre id="storage-marker"></pre>
<script src="app.js"></script>
</body></html>
`,
  cssA: 'body { font-family: system-ui, sans-serif; padding: 20px; color: #15324f; background: #eef6ff; }\n#report-title { color: #123456; }\n',
  htmlB: `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>M2a 成果 B</title><link rel="stylesheet" href="style.css"></head>
<body>
<h1 id="report-title">M2a 验收成果 B · 运行中第二修订</h1>
<p id="hint">B 有独立站点存储，不应读到 A。</p>
<p id="counter">点击次数：0</p>
<button id="bump" type="button" onclick="window.__wbBump()">记一次点击</button>
<pre id="storage-marker"></pre>
<script src="app.js"></script>
</body></html>
`,
  cssB: 'body { font-family: system-ui, sans-serif; padding: 20px; color: #4a2510; background: #fff4e8; }\n#report-title { color: #a03912; }\n',
  js: `const KEY = 'wb:m2a:marker';
const COUNT = 'wb:m2a:counter';
window.__wbLoadId = Math.random().toString(36).slice(2);
function render() {
  document.getElementById('storage-marker').textContent = 'localStorage=' + (localStorage.getItem(KEY) || '未写入');
  document.getElementById('counter').textContent = '点击次数：' + (localStorage.getItem(COUNT) || '0');
}
window.__wbSetLocal = (v) => { localStorage.setItem(KEY, v); render(); return localStorage.getItem(KEY); };
window.__wbBump = () => { const n = Number(localStorage.getItem(COUNT) || '0') + 1; localStorage.setItem(COUNT, String(n)); render(); return n; };
window.__wbIdbSet = (v) => new Promise((resolve, reject) => {
  const req = indexedDB.open('wb-m2a-store', 1);
  req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv'); };
  req.onerror = () => reject(req.error);
  req.onsuccess = () => { const tx = req.result.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, 'marker'); tx.oncomplete = () => { req.result.close(); resolve(v); }; tx.onerror = () => reject(tx.error); };
});
window.__wbIdbGet = () => new Promise((resolve, reject) => {
  const req = indexedDB.open('wb-m2a-store', 1);
  req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv'); };
  req.onerror = () => reject(req.error);
  req.onsuccess = () => { const tx = req.result.transaction('kv', 'readonly'); const g = tx.objectStore('kv').get('marker'); g.onsuccess = () => { req.result.close(); resolve(g.result ?? null); }; g.onerror = () => reject(g.error); };
});
render();
`,
};

function writeFixtures() {
  for (const [dirName, html, css] of [['m2a-live-a', fixtures.htmlA, fixtures.cssA], ['m2a-live-b', fixtures.htmlB, fixtures.cssB]]) {
    const dir = join(WORKSPACE, dirName);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.html'), html);
    writeFileSync(join(dir, 'style.css'), css);
    writeFileSync(join(dir, 'app.js'), fixtures.js);
  }
}

async function seedWorkbench(home, sessionId, workspacePath) {
  // 在 DSH 停机时，用真实 M2Manager 产生与线上同形的持久登记（不是手写表结构）。
  const { M2Manager, M2_DOMAIN_SPEC } = await import('./lib/m2-manager.js');
  const { M2_SCHEMA_VERSION } = await import('../workbench-core/index.js');
  const data = { sessions: new Map(), workbenches: new Map() };
  const facility = { async open(spec) {
    const tables = {};
    for (const name of Object.keys(spec.tables)) {
      const map = data[name]; const schema = spec.tables[name].valueSchema;
      tables[name] = {
        get(key) { const v = map.get(key); return v === undefined ? undefined : structuredClone(v); },
        entries() { return [...map.entries()].map(([k, v]) => [k, structuredClone(v)])[Symbol.iterator](); },
        keys() { return map.keys(); }, get size() { return map.size; },
        async put(key, value) { schema.parse(value); map.set(key, structuredClone(value)); },
        async delete(key) { return map.delete(key); },
        async deleteMany(keys) { let n = 0; for (const k of keys) if (map.delete(k)) n++; return n; },
        async update(key, fn) { if (!map.has(key)) throw new Error('missing-key'); const next = fn(structuredClone(map.get(key))); schema.parse(next); map.set(key, structuredClone(next)); return structuredClone(next); },
      };
    }
    return { name: spec.name, table(name) { return tables[name]; }, async close() {} };
  } };
  const manager = new M2Manager({ storageFacility: facility, port: WB_PORT });
  if (!(await manager.init())) throw new Error('M2Manager.init 失败：' + JSON.stringify(manager.state('x').host.storage));
  try {
    const a = await manager.present({ sessionId, cwd: workspacePath, path: 'm2a-live-a/index.html', title: 'M2a 验收成果 A' });
    const b = await manager.present({ sessionId, cwd: workspacePath, path: 'm2a-live-b/index.html', title: 'M2a 验收成果 B' });
    await manager.activate(sessionId, a.artifactId);
    const before = manager.state(sessionId);
    const selected = await manager.select(sessionId, {
      artifactId: a.artifactId, revision: before.artifact.revision, kind: 'element',
      selector: '#report-title', tag: 'h1', label: 'A 标题', excerpt: 'M2a 验收成果 A · 第一修订',
    });
    const dump = {
      unit: { name: M2_DOMAIN_SPEC.name, version: M2_SCHEMA_VERSION }, global: null,
      tables: {
        sessions: Object.fromEntries([...data.sessions].map(([k, v]) => [k, structuredClone(v)])),
        workbenches: Object.fromEntries([...data.workbenches].map(([k, v]) => [k, structuredClone(v)])),
      },
    };
    writeFileSync(join(home, 'storages', 'side_workbench.json'), JSON.stringify(dump, null, 2) + '\n');
    return { a, b, receipt: selected.target.receipt, revision: selected.target.revision };
  } finally { await manager.dispose(); }
}

function makeProfile(home) {
  const web = join(home, 'profiles', 'web');
  mkdirSync(join(web, 'node_modules', '@local'), { recursive: true });
  writeFileSync(join(web, 'package.json'), JSON.stringify({
    name: 'dsh-profile-web', private: true,
    dependencies: { '@local/dsh-workbench': 'link:' + HERE },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@local/dsh-workbench'] } },
  }, null, 2) + '\n');
  symlinkSync(HERE, join(web, 'node_modules', '@local', 'dsh-workbench'), 'dir');
}

function readWorkspace(home) {
  try {
    const data = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8'));
    const id = data.global.defaultWorkspaceId; const ws = data.tables.workspaces[id];
    return { id, path: ws.path, sessions: ws.sessionIds };
  } catch { return null; }
}

function findSessionFile(home, sessionId) {
  try {
    const root = join(home, 'sessions');
    for (const directory of readdirSync(root)) {
      const candidate = join(root, directory, sessionId, 'session.v4.jsonl.zstd');
      if (existsSync(candidate)) return candidate;
    }
  } catch { /* 会话尚未落盘 */ }
  return null;
}

function startDsh(home) {
  return new Promise((resolveStart, reject) => {
    const child = spawn(DSH_APP, [
      '--expose-internals', DSH_BIN, '--profile', 'web', '--host', '127.0.0.1', '--port', String(env.dshPort), '--no-open',
    ], { cwd: WORKSPACE, env: { ...process.env, DSH_HOME: home, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let buffer = ''; let settled = false;
    const onData = (chunk) => {
      buffer += String(chunk); env.dshLog += String(chunk);
      const match = buffer.match(new RegExp('http://127\\.0\\.0\\.1:' + env.dshPort + '/\\?token=[A-Za-z0-9_-]+'));
      if (match && !settled) { settled = true; resolveStart({ child, url: match[0] }); }
    };
    child.stdout.on('data', onData); child.stderr.on('data', onData);
    child.once('error', (error) => { if (!settled) { settled = true; reject(error); } });
    child.once('exit', (code, signal) => { if (!settled) { settled = true; reject(new Error(`DSH 启动即退出 code=${code} signal=${signal}\n${buffer.slice(-2000)}`)); } });
    setTimeout(() => { if (!settled) { settled = true; try { child.kill('SIGKILL'); } catch { /* */ } reject(new Error('等待 DSH 启动 URL 超时\n' + buffer.slice(-2000))); } }, 30000);
  });
}

async function stopDsh(state) {
  if (!state) return;
  await waitChildGone(state.child);
  await waitFor(async () => (await portClosed(env.dshPort)) && (await portClosed(WB_PORT)), 8000, 150, 'DSH 端口释放');
}

async function startChrome(debugPort, profileDir) {
  const child = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profileDir}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-background-networking', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let chromeLog = ''; child.stderr.on('data', (chunk) => { chromeLog += String(chunk); });
  await waitFor(async () => {
    try { const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`); return response.ok; } catch { return false; }
  }, 15000, 200, 'Chrome DevTools 端口');
  const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  const page = list.find((target) => target.type === 'page');
  if (!page) throw new Error('Chrome 没有 page target：' + JSON.stringify(list.map((t) => t.type)));
  const cdp = await CDP.open(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  return { child, cdp, log: () => chromeLog };
}

const env = { dshPort: 0, debugPort: 0, dshLog: '', artifactClients: new Map() };
const topPrefix = () => `http://127.0.0.1:${env.dshPort}`;
const artPrefix = (id) => `http://${id}.localhost:${WB_PORT}`;

async function navigate(cdp, url) {
  await cdp.send('Page.navigate', { url });
  await cdp.poll(topPrefix(), '', `document.readyState === 'complete' && !!document.body`, 30000, 'DSH 页面加载');
}
async function screenshot(cdp, name) {
  const result = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  writeFileSync(join(OUT, name), Buffer.from(result.data, 'base64'));
  return 'docs/evidence/m2a-live/' + name;
}
async function api(cdp, method, path, body) {
  const init = { method };
  if (body !== undefined) { init.headers = { 'content-type': 'application/json' }; init.body = JSON.stringify(body); }
  const expression = `(async () => { const response = await fetch(${JSON.stringify(path)}, ${JSON.stringify(init)}); let data = null; try { data = await response.json(); } catch {} return JSON.stringify({ status: response.status, body: data }); })()`;
  return JSON.parse(await cdp.evaluateWhere(topPrefix(), '', expression, 15000));
}
async function stateOf(cdp, sessionId) {
  const response = await api(cdp, 'GET', '/api/dsh-workbench/m2/state?session=' + encodeURIComponent(sessionId));
  if (response.status !== 200 || !response.body || !response.body.state) throw new Error('读取 M2 state 失败：' + JSON.stringify(response));
  return response.body.state;
}
async function artifactContext(cdp, id, expression) {
  // 成果 iframe 是跨站 OOPIF：它有自己的 CDP target，不在顶层的 executionContexts 列表里。
  let lastError; let value;
  await waitFor(async () => {
    try {
      const list = await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json();
      const target = list.find((item) => item.type === 'iframe' && item.url.startsWith(artPrefix(id) + '/'));
      if (!target) return false;
      let client = env.artifactClients.get(target.id);
      if (!client || client.ws.readyState !== 1) {
        try { client?.close(); } catch { /* 旧目标已失效 */ }
        client = await CDP.open(target.webSocketDebuggerUrl);
        await client.send('Runtime.enable'); await client.send('Page.enable');
        env.artifactClients.set(target.id, client);
      }
      // /json/list 的 iframe target 顶端是受信壳 shell.html；成果页面是它内部同源但独立的嵌套执行上下文。
      const contextId = await client.findContext(artPrefix(id), '/index.html');
      if (!contextId) return false;
      const result = await client.evalContext(contextId, expression);
      if (result === undefined || result === null || result === '') return false;
      value = result; return true;
    } catch (error) { lastError = error; return false; }
  }, 30000, 150, '成果页面 ' + id + (lastError ? '' : ''));
  return value;
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  // DSH_BIN 位于 app.asar 内，Node 的 existsSync 看不到归档内部；由 Electron 作为 Node 运行时解析。
  for (const path of [DSH_APP, CHROME]) if (!existsSync(path)) throw new Error('缺少依赖路径：' + path);
  if (!existsSync(WORKSPACE)) throw new Error('缺少 DSH 工作区：' + WORKSPACE);
  if (!(await portClosed(WB_PORT))) throw new Error(`端口 ${WB_PORT} 被占用；M2 真实插件固定使用它，请先停止另一个加载了共享案台的 DSH。`);
  env.dshPort = await freePort();
  const debugPort = await freePort();
  env.debugPort = debugPort;
  const runRoot = mkdtempSync(join(tmpdir(), 'dsh-m2a-live-'));
  const home = join(runRoot, 'home');
  const profileDir = join(runRoot, 'chrome');
  makeProfile(home); mkdirSync(profileDir, { recursive: true });
  env.runRoot = runRoot;
  env.versions = { node: process.version, platform: process.platform, arch: process.arch, dshApp: DSH_APP, chrome: CHROME };

  let dsh = null; let chrome = null; let cdp = null; let result = null;
  try {
    log('1) 准备夹具与空白隔离 DSH_HOME');
    writeFixtures();
    log('2) 启动真实 DSH，创建空白真实会话');
    dsh = await startDsh(home);
    chrome = await startChrome(debugPort, profileDir); cdp = chrome.cdp;
    await navigate(cdp, dsh.url);
    await sleep(1200); // 等 SPA 完成首帧水合；预览版说明弹窗可能比“新会话”文字晚一拍出现。
    // 首次启动会有预览版说明；点继续后创建会话，再打开右侧边栏的共享案台标签。
    await waitFor(async () => {
      const action = await cdp.evaluateWhere(topPrefix(), '', `(() => { const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim() === '继续'); if (b) { b.click(); return 'clicked'; } if (document.body.innerText.includes('预览版说明')) return ''; const n = [...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === '新建会话' || x.innerText.trim().startsWith('新会话')); return n ? 'ready' : ''; })()`, 10000);
      if (action === 'clicked') { await sleep(800); return false; }
      return action === 'ready';
    }, 25000, 300, '关闭首次预览提示');
    if (!readWorkspace(home)?.sessions?.length) {
      await cdp.evaluateWhere(topPrefix(), '', `(() => { const b = [...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === '新建会话' || x.innerText.trim().startsWith('新会话')); if (b) b.click(); return Boolean(b); })()`, 10000);
    }
    const workspaceInfo = await waitFor(() => { const info = readWorkspace(home); return info && info.sessions.length ? info : null; }, 10000, 200, '真实会话落盘');
    if (resolve(workspaceInfo.path) !== resolve(WORKSPACE)) throw new Error(`DSH 实际工作区 ${workspaceInfo.path} 与预期 ${WORKSPACE} 不同`);
    const sessionId = workspaceInfo.sessions.at(-1);
    const sessionFile = findSessionFile(home, sessionId);
    await cdp.evaluateWhere(topPrefix(), '', `(() => { const b = document.querySelector('button[aria-label="打开右侧边栏"]'); if (b) b.click(); return true; })()`, 10000);
    await sleep(600);
    await cdp.poll(topPrefix(), '', `[...document.querySelectorAll('button')].some((b) => b.innerText.trim().startsWith('共享案台'))`, 10000, '共享案台标签入口');
    await cdp.evaluateWhere(topPrefix(), '', `(() => { const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim().startsWith('共享案台')); if (b) b.click(); return Boolean(b); })()`, 10000);
    await cdp.poll(topPrefix(), '', `document.querySelector('[data-side-workbench-m2]')?.getAttribute('data-m2-session') === ${JSON.stringify(sessionId)} && document.querySelector('[data-side-workbench-m2]')?.getAttribute('data-m2-phase') === 'empty'`, 15000, '共享案台绑定真实空白会话');
    check('A0', '全新 DSH_HOME 启动真实 DSH 与 headless Chrome，创建真实会话并打开共享案台', true, sessionId);
    env.sessionId = sessionId;
    evidence.environment = { ...env.versions, dshHome: home, workspace: workspaceInfo.path, sessionId, ports: { dsh: env.dshPort, workbench: WB_PORT } };

    log('3) 停机后用真实 M2Manager 写入持久登记，再重启加载');
    await stopDsh(dsh);
    const seeded = await seedWorkbench(home, sessionId, workspaceInfo.path);
    if (!seeded.a || !seeded.b) throw new Error('种子登记缺少成果');
    const aid = seeded.a.artifactId; const bid = seeded.b.artifactId; const rid = seeded.receipt; const revOld = seeded.revision;
    writeFileSync(join(OUT, 'seeded.json'), JSON.stringify({ aid, bid, rid, revOld }, null, 2) + '\n');
    dsh = await startDsh(home);
    await navigate(cdp, dsh.url);
    await cdp.poll(topPrefix(), '', `(() => { const w = document.querySelector('[data-side-workbench-m2]'); return w && w.getAttribute('data-m2-phase') === 'ready' && w.getAttribute('data-m2-artifact-id') === ${JSON.stringify(aid)}; })()`, 30000, '重启后共享案台恢复 A 为当前成果');
    const stateInitial = await stateOf(cdp, sessionId);
    check('A1-1', '完整重启 DSH 后仍是同一真实会话、同一成果 A 和当前修订', stateInitial.currentId === aid && stateInitial.artifact.revision === revOld && stateInitial.target && stateInitial.target.receipt === rid && stateInitial.target.stale === false, `rev=${revOld}`);
    await artifactContext(cdp, aid, `typeof window.__wbSetLocal === 'function' && document.querySelector('#report-title')?.textContent.includes('第一修订')`);
    const originBefore = await artifactContext(cdp, aid, `JSON.stringify({ origin: location.origin, href: location.href, h1: document.querySelector('#report-title').textContent, bg: getComputedStyle(document.body).backgroundColor, loadId: window.__wbLoadId })`);
    const before = JSON.parse(originBefore);

    log('4) A1：上一有效指认恢复，点击引用只进入真实输入框');
    await cdp.poll(topPrefix(), '', `document.querySelector('[data-side-workbench-m2]')?.getAttribute('data-m2-selected') === 'true' && !!document.querySelector('[data-m2-insert]')`, 10000, '有效指认恢复为可带入选区');
    const a1Before = await screenshot(cdp, 'a1-restored-selection.png');
    const sessionTextBefore = sessionFile && existsSync(sessionFile) ? (spawnSync('zstd', ['-dc', sessionFile], { encoding: 'utf8' }).stdout || '') : '';
    await cdp.evaluateWhere(topPrefix(), '', `(() => { const b = document.querySelector('[data-m2-insert]'); if (!b || b.disabled) return false; b.click(); return true; })()`, 10000);
    // DSH 输入框把引用渲染成引用卡片，界面上可见的是“回执 WB-… · 修订 …”，而非完整原始多行文本。
    await cdp.poll(topPrefix(), '', `document.querySelector('[contenteditable="true"]')?.innerText.includes(${JSON.stringify(rid)})`, 10000, '引用文本进入输入框');
    await cdp.poll(topPrefix(), '', `document.querySelector('[data-side-workbench-m2]')?.getAttribute('data-m2-inserted') === 'true'`, 10000, '输入框引用写入回报');
    const insertedState = await stateOf(cdp, sessionId);
    check('A1-2', '重启后上一有效指认可点击带入，输入框出现旧回执的引用文本', Boolean(insertedState.target && insertedState.target.insertedAt) && insertedState.target.receipt === rid, `receipt=${rid}`);
    const editorInfo = JSON.parse(await cdp.evaluateWhere(topPrefix(), '', `(() => { const ed = document.querySelector('[contenteditable="true"]'); return JSON.stringify({ text: ed.innerText, notice: document.querySelector('[data-m2-notice]')?.innerText || document.querySelector('[data-m2-footer-notice]')?.innerText || '' }); })()`));
    const sessionTextAfter = sessionFile && existsSync(sessionFile) ? (spawnSync('zstd', ['-dc', sessionFile], { encoding: 'utf8' }).stdout || '') : '';
    check('A1-3', '引用只进入输入框，未自动发送会话消息', editorInfo.text.includes(rid) && editorInfo.notice.includes('未发送') && sessionTextAfter === sessionTextBefore && !sessionTextAfter.includes('【共享案台引用】'), `notice=${editorInfo.notice}`);
    const a1After = await screenshot(cdp, 'a1-inserted.png');

    // 用真实 CDP 输入事件清空 React contentEditable，避免旧引用残留在下一次断言中。
    await cdp.evaluateWhere(topPrefix(), '', `(() => { const ed = document.querySelector('[contenteditable="true"]'); ed.focus(); const range = document.createRange(); range.selectNodeContents(ed); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range); return sel.toString().slice(0, 40); })()`);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 51 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 51 });
    await cdp.poll(topPrefix(), '', `document.querySelector('[contenteditable="true"]')?.innerText.trim() === ''`, 8000, '清空引用草稿');

    log('5) A3：A 页面写入 localStorage + IndexedDB，为完整重启留证');
    await artifactContext(cdp, aid, `(async () => { window.__wbSetLocal('A-local-1'); window.__wbBump(); window.__wbBump(); await window.__wbIdbSet('A-idb-1'); return true; })()`);
    const stored = JSON.parse(await artifactContext(cdp, aid, `(async () => JSON.stringify({ origin: location.origin, marker: localStorage.getItem('wb:m2a:marker'), count: localStorage.getItem('wb:m2a:counter'), idb: await window.__wbIdbGet(), loadId: window.__wbLoadId }))()`));
    check('A3-1', '重启前 A 页面已写入 localStorage 标记/计数与 IndexedDB 标记', stored.marker === 'A-local-1' && stored.count === '2' && stored.idb === 'A-idb-1', `origin=${stored.origin}`);
    check('A3-2', 'A 的站点 origin 由稳定成果子域与固定端口组成', stored.origin === `http://${aid}.localhost:${WB_PORT}`, stored.origin);

    log('6) 停机 → 离线修改 A 的 HTML 与 CSS → 完整重启');
    await stopDsh(dsh); dsh = null;
    const indexPath = join(WORKSPACE, 'm2a-live-a', 'index.html');
    const cssPath = join(WORKSPACE, 'm2a-live-a', 'style.css');
    const htmlBefore = readFileSync(indexPath, 'utf8'); const cssBefore = readFileSync(cssPath, 'utf8');
    if (!htmlBefore.includes('第一修订') || !cssBefore.includes('#eef6ff')) throw new Error('离线变更夹具内容不是预期初态');
    writeFileSync(indexPath, htmlBefore.replace('第一修订', '离线更新第三修订'));
    writeFileSync(cssPath, cssBefore.replace('#eef6ff', '#f5f0e1'));
    dsh = await startDsh(home);
    await navigate(cdp, dsh.url);
    await cdp.poll(topPrefix(), '', `(() => { const w = document.querySelector('[data-side-workbench-m2]'); return w && w.getAttribute('data-m2-phase') === 'ready' && w.getAttribute('data-m2-artifact-id') === ${JSON.stringify(aid)}; })()`, 30000, '离线变化后共享案台自动加载最新 A');
    const stateA2 = await stateOf(cdp, sessionId);
    const revNew = stateA2.artifact.revision;
    check('A2-1', '离线改文件并完整重启后显示最新修订', revNew !== revOld && stateA2.target && stateA2.target.revision === revOld, `${revOld.slice(0, 12)} → ${revNew.slice(0, 12)}`);
    await cdp.poll(topPrefix(), '', `!!document.querySelector('[data-m2-stale-target="true"]')`, 12000, '客户端展示失效指认面板');
    const staleUi = JSON.parse(await cdp.evaluateWhere(topPrefix(), '', `(() => { const w = document.querySelector('[data-side-workbench-m2]'); const s = w.querySelector('[data-m2-stale-target="true"]'); return JSON.stringify({ hasStale: w.getAttribute('data-m2-has-stale-target'), selected: w.getAttribute('data-m2-selected'), revision: w.getAttribute('data-m2-revision'), text: s ? s.innerText : '', reason: s?.getAttribute('data-m2-stale-reason'), receipt: s?.getAttribute('data-m2-stale-receipt'), insertCount: w.querySelectorAll('[data-m2-insert]').length, buttons: s ? [...s.querySelectorAll('button')].map((b) => b.innerText) : [] }); })()`));
    check('A2-2', '旧指认在界面明确标为失效并说明原因（文件已更新），展示旧回执', staleUi.hasStale === 'true' && staleUi.reason === 'revision-changed' && staleUi.receipt === rid && staleUi.text.includes('原指认已失效') && staleUi.text.includes('成果文件已更新') && staleUi.text.includes(revNew), staleUi.text.replace(/\n/g, ' | ').slice(0, 220));
    check('A2-3', '失效回执不提供带入入口，不是当前活动选区', staleUi.insertCount === 0 && staleUi.selected === 'false' && stateA2.target.stale === true && stateA2.target.staleReason === 'revision-changed' && stateA2.target.revision === revOld && !stateA2.target.insertedAt);
    const a2Shot = await screenshot(cdp, 'a2-stale.png');
    const badInsert = await api(cdp, 'POST', '/api/dsh-workbench/m2/target/inserted', { sessionId, receipt: rid });
    const badSelect = await api(cdp, 'POST', '/api/dsh-workbench/m2/select', { sessionId, artifactId: aid, revision: revOld, kind: 'element', selector: '#report-title', tag: 'h1', label: 'A 标题（旧修订）' });
    check('A2-4', '旧回执和旧修订在服务端也被拒绝（409）', badInsert.status === 409 && badInsert.body?.error?.code === 'TARGET_NOT_CURRENT' && badSelect.status === 409 && badSelect.body?.error?.code === 'STALE_REVISION', `insert=${badInsert.status}/${badInsert.body?.error?.code} select=${badSelect.status}/${badSelect.body?.error?.code}`);
    const stateAfterReject = await stateOf(cdp, sessionId);
    check('A2-5', '拒绝后仍不静默重新锚定：回执、旧修订与 stale 保持原样', stateAfterReject.target && stateAfterReject.target.receipt === rid && stateAfterReject.target.revision === revOld && stateAfterReject.target.stale === true, `target.revision=${stateAfterReject.target?.revision?.slice(0, 12)}`);

    log('7) A3：完整重启后同源读取站点存储，并核对最新页面内容');
    await artifactContext(cdp, aid, `document.querySelector('#report-title')?.textContent.includes('离线更新第三修订')`);
    const a3 = JSON.parse(await artifactContext(cdp, aid, `(async () => JSON.stringify({ origin: location.origin, port: location.port, h1: document.querySelector('#report-title').textContent, bg: getComputedStyle(document.body).backgroundColor, marker: localStorage.getItem('wb:m2a:marker'), count: localStorage.getItem('wb:m2a:counter'), idb: await window.__wbIdbGet(), loadId: window.__wbLoadId }))()`));
    check('A3-3', '完整重启后 localStorage 标记与计数仍可读', a3.marker === 'A-local-1' && a3.count === '2', `${a3.marker}/${a3.count}`);
    check('A3-4', '完整重启后 IndexedDB 标记仍可读', a3.idb === 'A-idb-1', String(a3.idb));
    check('A3-5', '站点 origin 未变且是重新加载的页面（非旧 DOM 残留）', a3.origin === stored.origin && a3.origin === before.origin && a3.loadId !== before.loadId, `${a3.origin} load ${before.loadId} → ${a3.loadId}`);
    check('A2-6', '最新 HTML 与 CSS 均已生效', a3.h1.includes('离线更新第三修订') && a3.bg === 'rgb(245, 240, 225)', `${a3.h1} / ${a3.bg}`);
    const a3Shot = await screenshot(cdp, 'a3-after-restart.png');

    log('8) 失效指认可清除；清除后可从当前修订重新指认');
    await cdp.evaluateWhere(topPrefix(), '', `(() => { const b = document.querySelector('[data-m2-stale-dismiss]'); if (!b) return false; b.click(); return true; })()`);
    await cdp.poll(topPrefix(), '', `document.querySelector('[data-side-workbench-m2]')?.getAttribute('data-m2-has-stale-target') === 'false' && document.querySelector('[data-m2-footer-notice]')?.innerText.includes('已清除失效指认')`, 10000, '清除失效指认');
    const stateCleared = await stateOf(cdp, sessionId);
    check('A2-7', '可在界面清除失效指认，清除后不再展示旧回执', stateCleared.target === null, 'target=null');
    const freshSelect = await api(cdp, 'POST', '/api/dsh-workbench/m2/select', { sessionId, artifactId: aid, revision: revNew, kind: 'element', selector: '#report-title', tag: 'h1', label: 'A 新修订标题', excerpt: a3.h1 });
    if (freshSelect.status !== 200) throw new Error('当前修订重新指认失败：' + JSON.stringify(freshSelect));
    await cdp.poll(topPrefix(), '', `document.querySelector('[data-side-workbench-m2]')?.getAttribute('data-m2-selected') === 'true' && !document.querySelector('[data-m2-stale-target]')`, 10000, '当前修订新指认生效');
    const stateNew = await stateOf(cdp, sessionId);
    check('A2-8', '当前修订可重新指认为全新回执，旧 stale 不再阻止协作', stateNew.target && stateNew.target.stale === false && stateNew.target.revision === revNew && stateNew.target.receipt !== rid, `new receipt=${stateNew.target.receipt}`);
    const beforeRuntimeShot = await screenshot(cdp, 'a2-reselected.png');

    log('9) R1 回归：有效选区未带入时运行期改文件，修订更新优先，旧回执立即可见失效');
    // 此时新回执已生效但未带入、无草稿。旧实现会把“有未带入选区”当成暂缓理由，
    // 导致画面一直是旧修订、旧回执仍显示可带入。这里用真实文件变动覆盖该路径。
    const htmlAtRuntime = readFileSync(indexPath, 'utf8');
    if (!htmlAtRuntime.includes('离线更新第三修订')) throw new Error('运行期变更夹具内容不是第三修订');
    writeFileSync(indexPath, htmlAtRuntime.replace('离线更新第三修订', '运行期更新第四修订'));
    await cdp.poll(topPrefix(), '', `(() => { const w = document.querySelector('[data-side-workbench-m2]'); return !!w && w.getAttribute('data-m2-revision') !== ${JSON.stringify(revNew)} && w.getAttribute('data-m2-has-stale-target') === 'true'; })()`, 12000, '运行期修订更新并立即展示旧回执失效');
    const runtimeState = await stateOf(cdp, sessionId);
    const runtimeUi = JSON.parse(await cdp.evaluateWhere(topPrefix(), '', `(() => { const w = document.querySelector('[data-side-workbench-m2]'); const s = w.querySelector('[data-m2-stale-target="true"]'); return JSON.stringify({ revision: w.getAttribute('data-m2-revision'), selected: w.getAttribute('data-m2-selected'), deferred: w.getAttribute('data-m2-deferred'), hasStale: w.getAttribute('data-m2-has-stale-target'), reason: s?.getAttribute('data-m2-stale-reason'), receipt: s?.getAttribute('data-m2-stale-receipt'), insertCount: w.querySelectorAll('[data-m2-insert]').length }); })()`));
    const runtimeTitle = await artifactContext(cdp, aid, `document.querySelector('#report-title')?.textContent || ''`);
    const revRuntime = runtimeState.artifact.revision;
    check('R1-1', '运行期改文件后最新修订自动进入画面，不被未带入选区暂缓', revRuntime !== revNew && runtimeUi.revision === revRuntime && runtimeUi.deferred === 'false' && runtimeTitle.includes('运行期更新第四修订'), `${revNew.slice(0, 12)} → ${revRuntime.slice(0, 12)} / title=${runtimeTitle}`);
    check('R1-2', '运行期修订变化立即撤掉可带入入口，原选区不再是活动选区', runtimeUi.selected === 'false' && runtimeUi.insertCount === 0 && runtimeUi.hasStale === 'true' && runtimeUi.reason === 'revision-changed' && runtimeUi.receipt === stateNew.target.receipt, `selected=${runtimeUi.selected} insert=${runtimeUi.insertCount}`);
    check('R1-3', '运行期旧回执在服务端标记 stale、保留旧修订且未误记 insertedAt', runtimeState.target && runtimeState.target.receipt === stateNew.target.receipt && runtimeState.target.stale === true && runtimeState.target.staleReason === 'revision-changed' && runtimeState.target.revision === revNew && !runtimeState.target.insertedAt, `target.revision=${runtimeState.target?.revision?.slice(0, 12)}`);
    const runtimeShot = await screenshot(cdp, 'a2-runtime-stale.png');
    await api(cdp, 'POST', '/api/dsh-workbench/m2/target/clear', { sessionId, receipt: stateNew.target.receipt });
    await cdp.poll(topPrefix(), '', `document.querySelector('[data-side-workbench-m2]')?.getAttribute('data-m2-has-stale-target') === 'false'`, 10000, '清理运行期失效指认');
    // 另一个窗口在同一修订上换了选区：本窗的旧回执也必须同步退出活动选区，而不是只靠点击时 409 兜底。
    const selectWindowA = await api(cdp, 'POST', '/api/dsh-workbench/m2/select', { sessionId, artifactId: aid, revision: revRuntime, kind: 'element', selector: '#report-title', tag: 'h1', label: '窗口 A 选区', excerpt: runtimeTitle });
    if (selectWindowA.status !== 200) throw new Error('窗口 A 运行期选区失败：' + JSON.stringify(selectWindowA));
    await cdp.poll(topPrefix(), '', `document.querySelector('[data-side-workbench-m2]')?.getAttribute('data-m2-selected') === 'true'`, 10000, '窗口 A 选区进入界面');
    const selectWindowB = await api(cdp, 'POST', '/api/dsh-workbench/m2/select', { sessionId, artifactId: aid, revision: revRuntime, kind: 'text', selector: '#report-title', excerpt: '窗口 B 的新选区' });
    if (selectWindowB.status !== 200) throw new Error('窗口 B 替换选区失败：' + JSON.stringify(selectWindowB));
    await cdp.poll(topPrefix(), '', `document.querySelector('[data-side-workbench-m2]')?.getAttribute('data-m2-selected') === 'false' && (document.querySelector('[data-m2-footer-notice]')?.innerText || '').includes('其他窗口')`, 10000, '另一窗口替换选区后本窗同步撤销');
    const stateWindowB = await stateOf(cdp, sessionId);
    const otherWindowUi = JSON.parse(await cdp.evaluateWhere(topPrefix(), '', `(() => { const w = document.querySelector('[data-side-workbench-m2]'); return JSON.stringify({ selected: w.getAttribute('data-m2-selected'), insertCount: w.querySelectorAll('[data-m2-insert]').length, notice: document.querySelector('[data-m2-footer-notice]')?.innerText || '' }); })()`));
    check('R1-4', '另一窗口在同一修订替换选区后，本窗旧选区同步撤销且不提供带入', stateWindowB.target && stateWindowB.target.receipt !== stateNew.target.receipt && stateWindowB.target.revision === revRuntime && otherWindowUi.selected === 'false' && otherWindowUi.insertCount === 0 && otherWindowUi.notice.includes('其他窗口'), `new receipt=${stateWindowB.target?.receipt} / ${otherWindowUi.notice}`);
    const otherWindowShot = await screenshot(cdp, 'a2-other-window-replaced.png');
    await api(cdp, 'POST', '/api/dsh-workbench/m2/target/clear', { sessionId, receipt: stateWindowB.target.receipt });
    const recoveredShot = await screenshot(cdp, 'a2-recovered.png');

    result = {
      A1: { description: '真实重启后有效指认可再次带入，不自动发送', revision: revOld, receipt: rid, insertedAt: insertedState.target.insertedAt, screenshots: [a1Before, a1After] },
      A2: { description: '离线改文件后显示新修订，旧指认标记 stale 且不能带入/重锚', oldRevision: revOld, newRevision: revNew, oldReceipt: rid, staleReason: 'revision-changed', uiText: staleUi.text, backendInsertStatus: badInsert.status, backendSelectStatus: badSelect.status, cleared: stateCleared.target === null, newReceipt: stateNew.target.receipt, screenshots: [a2Shot, beforeRuntimeShot, runtimeShot, recoveredShot] },
      R1: { description: '有效未带入选区遇运行期改文件：不暂缓、立即失效且不可带入；他窗替换选区同步撤销', oldRevision: revNew, runtimeRevision: revRuntime, receipt: stateNew.target.receipt, ui: runtimeUi, title: runtimeTitle, otherWindowTargetReceipt: stateWindowB.target.receipt, otherWindowUi, screenshots: [runtimeShot, otherWindowShot] },
      A3: { description: '完整重启后同源 localStorage 与 IndexedDB 保留', origin: a3.origin, localStorageMarker: a3.marker, localStorageCounter: a3.count, indexedDBMarker: a3.idb, beforeLoadId: before.loadId, afterLoadId: a3.loadId, html: a3.h1, background: a3.bg, screenshot: a3Shot },
    };
    evidence.ok = true;
    log('✅ 真实 DSH M2a 验收通过');
  } catch (error) {
    evidence.error = { message: error.message, stack: error.stack };
    try { if (cdp) evidence.failureScreenshot = await screenshot(cdp, 'failure.png'); } catch { /* 页面已不可用 */ }
    try { if (env.debugPort) evidence.debugTargets = (await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json()).map((t) => ({ type: t.type, url: t.url, id: t.id })); } catch { /* 调试信息不可得 */ }
    try { if (cdp) evidence.debugContexts = [...cdp.contexts.values()].map((c) => ({ origin: c.origin, name: c.name, frameId: c.auxData?.frameId, isDefault: c.auxData?.isDefault })); } catch { /* */ }
    console.error('❌ 真实 DSH M2a 验收失败：' + error.message);
    process.exitCode = 1;
  } finally {
    evidence.checks = checks;
    evidence.result = result;
    evidence.durationMs = Date.now() - new Date(evidence.startedAt).getTime();
    evidence.finishedAt = new Date().toISOString();
    evidence.environment = evidence.environment || { ...env.versions, dshHome: env.runRoot ? join(env.runRoot, 'home') : null };
    if (!evidence.ok) evidence.dshLogTail = env.dshLog.replace(/token=[A-Za-z0-9_-]+/g, 'token=<redacted>').slice(-3000);
    try { writeFileSync(join(OUT, 'result.json'), JSON.stringify(evidence, null, 2) + '\n'); } catch { /* 输出目录不可写时仍要清理子进程 */ }
    for (const client of env.artifactClients.values()) { try { client.close(); } catch { /* */ } }
    try { if (cdp) cdp.close(); } catch { /* */ }
    if (chrome) await waitChildGone(chrome.child);
    if (dsh) await stopDsh(dsh);
    if (!KEEP && env.runRoot) { try { rmSync(env.runRoot, { recursive: true, force: true }); } catch { /* 临时目录清理失败不影响结论 */ } }
    log(`结果：${join(OUT, 'result.json')}${env.runRoot && KEEP ? `（保留临时环境 ${env.runRoot}）` : ''}`);
  }
}

await main();
