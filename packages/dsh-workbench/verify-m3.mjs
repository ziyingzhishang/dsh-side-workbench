#!/usr/bin/env node
// 共享案台 M3 + M4a/M4b 验收：真实 M2Manager/M2Server + 真 chrome 中的 m3-shell.js + client-m2.js。
// 不启动 DSH 应用、不调用模型：用 verify-nf1-harness.js 的迷你 React 挂载真实 M2Body，
// 由真实 DOM 点击、真实文件修订、真实 localStorage-free 内存存储驱动。
// 验证核心承诺：新摘要可以先到；旧画面上的指认在真正切帧前仍有效；切帧后才失效。
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { M2Manager, M2_DOMAIN_SPEC } from './lib/m2-manager.js';
import { M2Server } from './lib/m2-server.js';
import { WorkbenchAssetRegistry } from './lib/asset-registry.js';
import { registerReviewAssets } from './lib/review-assets.js';

let passed = 0;
const ok = (cond, label, detail) => {
  if (!cond) { console.error('❌ ' + label + (detail ? '\n   ' + detail : '')); process.exitCode = 1; throw new Error(label); }
  passed += 1;
  if (process.env.VERBOSE) console.log('✅ ' + label);
};
const eq = (a, b, label) => ok(a === b, label, `期望 ${JSON.stringify(b)} 实际 ${JSON.stringify(a)}`);
const waitFor = async (fn, timeoutMs, label, intervalMs = 80) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let value;
    try { value = await fn(); } catch { value = null; }
    if (value) return value;
    if (Date.now() >= deadline) throw new Error('等待超时：' + label);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
};

// 与 verify-m2.mjs 相同的严格存储 fake（M3 不改变存储契约）。
function createMemoryFacility() {
  const data = { sessions: new Map(), workbenches: new Map() };
  const backups = [];
  let opened = false;
  return {
    data, backups,
    async open(spec) {
      if (opened) throw Object.assign(new Error('already open'), { code: 'already-open' });
      const tables = {};
      for (const name of Object.keys(spec.tables)) {
        const map = data[name] || (data[name] = new Map());
        for (const [key, value] of [...map.entries()]) {
          try { spec.tables[name].valueSchema.parse(value); }
          catch (err) {
            if (spec.invalidRecords === 'backup-and-skip') { backups.push({ table: name, key, value }); map.delete(key); }
            else throw Object.assign(new Error(`invalid record in ${name}/${key}: ${err.message}`), { code: 'invalid-record', cause: err });
          }
        }
        const schema = spec.tables[name].valueSchema;
        tables[name] = {
          get(key) { const v = map.get(key); return v === undefined ? undefined : structuredClone(v); },
          entries() { return [...map.entries()].map(([k, v]) => [k, structuredClone(v)])[Symbol.iterator](); },
          keys() { return map.keys(); },
          get size() { return map.size; },
          async put(key, value) { schema.parse(value); map.set(key, structuredClone(value)); },
          async delete(key) { return map.delete(key); },
          async deleteMany(keys) { let n = 0; for (const k of keys) if (map.delete(k)) n += 1; return n; },
          async update(key, fn) { if (!map.has(key)) throw new Error('missing-key'); const next = fn(structuredClone(map.get(key))); schema.parse(next); map.set(key, structuredClone(next)); return structuredClone(next); },
        };
      }
      opened = true;
      return { name: spec.name, table(name) { return tables[name]; }, async close() { opened = false; } };
    },
  };
}

class Cdp {
  constructor(ws, tag) {
    this.ws = ws; this.tag = tag || 'M3'; this.seq = 0; this.pending = new Map(); this.contexts = new Map();
    ws.addEventListener('message', (event) => this.onMessage(event));
  }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((resolveOpen, rejectOpen) => {
      ws.addEventListener('open', resolveOpen, { once: true });
      ws.addEventListener('error', () => rejectOpen(new Error('M3：CDP WebSocket 连接失败')), { once: true });
    });
    return new Cdp(ws, 'M3');
  }
  onMessage(event) {
    const message = JSON.parse(String(event.data));
    if (message.id) {
      const pending = this.pending.get(message.id); if (!pending) return;
      this.pending.delete(message.id);
      message.error ? pending.reject(new Error('M3 CDP: ' + message.error.message)) : pending.resolve(message.result);
      return;
    }
    if (message.method === 'Runtime.executionContextCreated') {
      const ctx = message.params.context;
      if (ctx.auxData && ctx.auxData.isDefault === false) return;
      this.contexts.set(ctx.id, { id: ctx.id, origin: ctx.origin, name: ctx.name });
    } else if (message.method === 'Runtime.executionContextDestroyed') {
      this.contexts.delete(message.params.executionContextId);
    } else if (message.method === 'Runtime.executionContextsCleared') {
      this.contexts.clear();
    }
  }
  send(method, params = {}) {
    return new Promise((resolveSend, rejectSend) => {
      const id = ++this.seq;
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) rejectSend(new Error('M3 CDP 超时：' + method));
      }, 4000);
      this.pending.set(id, { resolve: (value) => { clearTimeout(timer); resolveSend(value); }, reject: (error) => { clearTimeout(timer); rejectSend(error); } });
      try { this.ws.send(JSON.stringify({ id, method, params })); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); rejectSend(error); }
    });
  }
  async evalContext(contextId, expression) {
    const result = await this.send('Runtime.evaluate', { contextId, expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) {
      const ex = result.exceptionDetails.exception;
      throw new Error('M3 页面求值失败：' + (ex && (ex.description || ex.value) || result.exceptionDetails.text));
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
    let lastValue;
    await waitFor(async () => {
      const contextId = await this.findContext(prefix, pathPart);
      if (!contextId) return false;
      try { lastValue = await this.evalContext(contextId, expression); return Boolean(lastValue) || lastValue === 0; }
      catch { return false; }
    }, timeoutMs, 'M3 页面上下文 ' + pathPart, 100);
    return lastValue;
  }
  async poll(prefix, pathPart, expression, timeoutMs = 15000, label = 'M3 页面条件') {
    return waitFor(async () => {
      const contextId = await this.findContext(prefix, pathPart);
      if (!contextId) return null;
      try { const value = await this.evalContext(contextId, expression); return value || null; } catch { return null; }
    }, timeoutMs, label, 100);
  }
  close() { try { this.ws.close(); } catch { /* 已关闭 */ } }
}

const CHROME_BIN = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (!existsSync(CHROME_BIN)) {
  console.error('❌ 找不到 headless Chrome：' + CHROME_BIN);
  process.exit(1);
}

const root = mkdtempSync(join(tmpdir(), 'wb-m3-'));
const historyRoot = mkdtempSync(join(tmpdir(), 'wb-m4-history-'));
const SESSION = 'm3-browser';
const V = (title) => '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>M3 验收成果</title></head>'
  + `<body><h1 id="subject">${title}</h1><p id="other">另一窗口同步文字</p><p id="para">用于文字指认的正文段落</p></body></html>`;
writeFileSync(join(root, 'index.html'), V('第一修订标题'));

let api = null;
let backend = null;
let chrome = null;
let pageCdp = null;
// M6h：壳 iframe 与评审 iframe（宿主批注栏）都在壳 origin 下，需要按 target 分别保存 CDP 会话。
const ifClients = new Map();
let chromeSeq = 0;
let artifactId = '';
let topPrefix = '';
let firstRevision = '';
const revisionTitles = new Map();
let title = 'M3 A 全画布验收成果';
let reviewDispose = null;

const stateNow = () => backend.manager.state(SESSION);
const artPrefix = () => `http://${artifactId}.localhost:${backend.port}`;

function startBackend() {
  return (async () => {
    // M6h：宿主批注栏（ReviewWorkbenchView）是生产渲染的一部分，评审壳资源必须同源注册。
    const assets = new WorkbenchAssetRegistry();
    reviewDispose = registerReviewAssets(assets);
    const facility = createMemoryFacility();
    const manager = new M2Manager({ storageFacility: facility, port: 0, historyRoot });
    ok(await manager.init(), 'M3：打开持久域');
    const server = new M2Server({ manager, shellAssetsDir: new URL('./m2-assets/', import.meta.url).pathname, port: 0, assets });
    const info = await server.listen();
    manager.setServerState({ ok: true, port: info.port });
    backend = { manager, server, port: info.port, facility };
    return backend;
  })();
}
async function stopBackend() {
  const b = backend; backend = null;
  if (!b) return;
  try { if (typeof reviewDispose === 'function') reviewDispose(); } catch { /* 已卸载 */ }
  reviewDispose = null;
  try { await b.server.dispose(); } catch { /* 已停 */ }
  try { await b.manager.dispose(); } catch { /* 已停 */ }
}

async function openChrome() {
  const profileDir = join(root, 'chrome-profile-' + (++chromeSeq));
  mkdirSync(profileDir, { recursive: true });
  const child = spawn(CHROME_BIN, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--hide-scrollbars',
    `--user-data-dir=${profileDir}`, '--remote-debugging-port=0', '--window-size=1440,1000', 'about:blank',
  ], { stdio: 'ignore' });
  let spawnError = null;
  child.once('error', (error) => { spawnError = error; });
  let debugPort = 0;
  try {
    debugPort = await waitFor(() => {
      if (spawnError) return null;
      try {
        const first = readFileSync(join(profileDir, 'DevToolsActivePort'), 'utf8').trim().split('\n')[0];
        const n = Number(first); return n > 0 ? n : null;
      } catch { return null; }
    }, 20000, 'M3 Chrome DevTools 端口', 100);
    if (!debugPort) throw spawnError || new Error('M3：Chrome 未写出 DevToolsActivePort');
    const list = await waitFor(async () => {
      try { const r = await fetch(`http://127.0.0.1:${debugPort}/json/list`); const l = await r.json(); return l.find((t) => t.type === 'page') || null; }
      catch { return null; }
    }, 10000, 'M3 Chrome 页面目标', 100);
    pageCdp = await Cdp.open(list.webSocketDebuggerUrl);
    await pageCdp.send('Runtime.enable');
    await pageCdp.send('Page.enable');
    await pageCdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  } catch (error) {
    try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
    throw error;
  }
  chrome = { child, debugPort };
  closeIfClients();
}
async function closeChrome() {
  try { pageCdp?.close(); } catch { /* 已关 */ } pageCdp = null;
  closeIfClients();
  const child = chrome && chrome.child; chrome = null;
  if (!child) return;
  await new Promise((resolveExit) => {
    if (child.exitCode !== null || child.signalCode) return resolveExit();
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* 已退出 */ } }, 4000);
    child.once('exit', () => { clearTimeout(timer); resolveExit(); });
    try { child.kill('SIGTERM'); } catch { clearTimeout(timer); resolveExit(); }
  });
}

const pollTop = (conditionJs, label, timeoutMs = 30000) => pageCdp.poll(topPrefix, '/m3-harness.html', conditionJs, timeoutMs, label);
const topState = async () => JSON.parse(await pageCdp.evaluateWhere(topPrefix, '/m3-harness.html', `JSON.stringify((() => {
  const w = document.querySelector('[data-side-workbench-m2]');
  const H = window.__nf1Harness || {};
  const iframe = w && w.querySelector('iframe[data-m2-frame]');
  const bar = w && w.querySelector('[data-m6h-topbar]');
  const barButtons = bar ? Array.from(bar.querySelectorAll('button')) : [];
  const barButton = (prefix) => barButtons.find((b) => (b.textContent || '').trim().startsWith(prefix)) || null;
  const footer = w && w.querySelector('[data-m6h-add-batch]');
  return {
    hasRoot: !!w,
    phase: w && w.getAttribute('data-m2-phase'),
    selected: w && w.getAttribute('data-m2-selected'),
    inserted: w && w.getAttribute('data-m2-inserted'),
    hasStale: w && w.getAttribute('data-m2-has-stale-target'),
    revision: w && w.getAttribute('data-m2-revision'),
    paused: w && w.getAttribute('data-m2-paused'),
    deferred: w && w.getAttribute('data-m2-deferred'),
    hostError: w && w.getAttribute('data-m2-host-error'),
    nonblockingError: w && w.getAttribute('data-m2-nonblocking-error'),
    childCount: w ? w.children.length : 0,
    frameCount: w ? w.querySelectorAll('iframe').length : 0,
    iframeSrc: iframe ? iframe.src : null,
    legacyArtifactList: !!(w && w.querySelector('[data-m2-artifact-list]')),
    legacySelectionPanel: !!(w && w.querySelector('[data-m2-selection-panel]')),
    insertedCount: (H.inserted || []).length,
    lastInserted: (H.inserted || [])[(H.inserted || []).length - 1] || null,
    reactErrors: H.reactErrors || [],
    harnessLoaded: !!H.loaded,
    topbarExists: !!bar,
    topbarVersion: bar && bar.querySelector('.wb-bar__btn--version') ? bar.querySelector('.wb-bar__btn--version').textContent : null,
    topbarVersionExpanded: bar && bar.querySelector('.wb-bar__btn--version') ? bar.querySelector('.wb-bar__btn--version').getAttribute('aria-expanded') : null,
    topbarVersionVisible: (() => { const b = bar && bar.querySelector('.wb-bar__btn--version'); return !!(b && b.getClientRects().length > 0 && getComputedStyle(b).display !== 'none'); })(),
    topbarVersionTitle: bar && bar.querySelector('.wb-bar__btn--version') ? bar.querySelector('.wb-bar__btn--version').getAttribute('title') : null,
    windowWidth: window.innerWidth,
    browsePressed: barButton('浏览') ? barButton('浏览').getAttribute('aria-pressed') : null,
    annotatePressed: barButton('批注') ? barButton('批注').getAttribute('aria-pressed') : null,
    moreExpanded: barButton('更多') ? barButton('更多').getAttribute('aria-expanded') : null,
    menuOpen: !!(bar && bar.querySelector('[role="menu"]')),
    menuAutoUpdateChecked: bar && bar.querySelector('[role="menuitemcheckbox"]') ? bar.querySelector('[role="menuitemcheckbox"]').getAttribute('aria-checked') : null,
    footerExists: !!footer,
    footerLabel: footer ? footer.getAttribute('data-footer-label') : null,
    footerDisabled: footer ? footer.disabled : null,
  };
})())`, 30000));

const topEval = (expression, timeoutMs = 8000) => pageCdp.evaluateWhere(topPrefix, '/m3-harness.html', expression, timeoutMs);
const topDo = (expression) => topEval(`(() => { ${expression}; return true; })()`);
const topClickBarButton = (prefix) => topDo(`(() => {
  const bar = document.querySelector('[data-m6h-topbar]');
  if (!bar) return false;
  const b = Array.from(bar.querySelectorAll('button')).find((x) => (x.textContent || '').trim().startsWith(${JSON.stringify(prefix)}));
  if (!b || b.disabled) return false;
  b.click(); return true;
})()`);
async function toggleAutoUpdateViaHost() {
  let t = await topState();
  if (!t.menuOpen) {
    await topClickBarButton('更多');
    t = await waitFor(async () => { const x = await topState(); return x.menuOpen ? x : null; }, 6000, 'M3：宿主顶栏“更多”菜单展开');
  }
  await topDo("document.querySelector('[data-m6h-topbar] [role=\"menuitemcheckbox\"]').click()");
}
async function closeHostMenu() {
  const t = await topState();
  if (!t.menuOpen) return;
  await topClickBarButton('更多');
  await waitFor(async () => !(await topState()).menuOpen, 6000, 'M3：宿主顶栏“更多”菜单收起');
}

function resetIf() {
  closeIfClients();
}
function closeIfClients() {
  for (const entry of ifClients.values()) { try { entry.client.close(); } catch { /* 已关 */ } }
  ifClients.clear();
}
async function ensureIfClient(target, label) {
  const existing = ifClients.get(target.id);
  if (existing && existing.url === target.url && existing.client.ws.readyState === 1) return existing.client;
  if (existing) { try { existing.client.close(); } catch { /* 已关 */ } ifClients.delete(target.id); }
  const client = await Cdp.open(target.webSocketDebuggerUrl);
  await client.send('Runtime.enable');
  await client.send('Page.enable');
  ifClients.set(target.id, { client, url: target.url });
  return client;
}
// 一旦某次求值超时被外层放弃，它可能仍在重连；串行化可防止僵尸尝试改写全局 ifClient。
let ifGate = Promise.resolve();
function withIfGate(fn) {
  const previous = ifGate;
  let release;
  ifGate = new Promise((resolveGate) => { release = resolveGate; });
  return previous.then(fn).finally(release);
}
async function ifEvalAttempt(pathPart, expression) {
  if (!chrome) throw new Error('M3：Chrome 已关闭');
  const list = await (await fetch(`http://127.0.0.1:${chrome.debugPort}/json/list`)).json();
  const iframeTargets = list.filter((t) => t.type === 'iframe' && t.url.startsWith(artPrefix()));
  const matching = pathPart ? iframeTargets.filter((t) => t.url.includes(pathPart)) : iframeTargets;
  // 修订切换时父级会重建 shell iframe；旧目标可能短暂留在 CDP 列表里且尺寸为 0。
  // 优先选 URL 的 rev 对应当前已提交修订的 shell，避免读/操作已卸载的旧壳。
  const target = matching.find((t) => t.url.includes('rev=' + stateNow().artifact.revision)) || matching[0] || null;
  if (!target) throw new Error('M3：iframe target 尚未出现（' + (pathPart || '任意') + '）');
  try {
    // shell 所在 iframe 换 rev 会导航；即使 target.id 不变，旧 CDP 连接/上下文也不能复用。
    const client = await ensureIfClient(target, pathPart);
    const contextId = await client.findContext(artPrefix(), pathPart);
    if (!contextId) throw new Error('M3：iframe 执行上下文尚未就绪（' + (pathPart || '任意') + '）');
    return await client.evalContext(contextId, expression);
  } catch (error) {
    ifClients.delete(target.id);
    throw error;
  }
}
async function ifEval(pathPart, expression, timeoutMs = 8000, label = 'M3 iframe 求值') {
  return waitFor(async () => {
    try {
      const value = await withIfGate(() => ifEvalAttempt(pathPart, expression));
      return value || null;
    } catch { return null; }
  }, timeoutMs, label, 120);
}
const shellEval = (expression, timeoutMs = 8000, label = 'M3 shell 求值') => ifEval('__wb_shell__/shell.html', expression, timeoutMs, label);
const reviewEval = (expression, timeoutMs = 8000, label = 'M3 review 求值') => ifEval('__wb_shell__/review.html', expression, timeoutMs, label);
// 动作表达式常返回 undefined；ifEval 只等待真值，因此统一用显式 true 哨兵。
const shellDo = (expression, timeoutMs = 8000, label = 'M3 shell 动作') => {
  if (process.env.TRACE_M3) console.log('  shellDo: ' + expression.slice(0, 130));
  return shellEval(`(() => { ${expression}; return true; })()`, timeoutMs, label);
};
const shellJson = async (expression, timeoutMs = 8000, label = 'M3 shell JSON') => JSON.parse(await shellEval(expression, timeoutMs, label));
const reviewDo = (expression, timeoutMs = 8000, label = 'M3 review 动作') =>
  reviewEval(`(() => { ${expression}; return true; })()`, timeoutMs, label);
const noteMenuState = async () => JSON.parse(await reviewEval(`JSON.stringify((() => {
  const menu = document.getElementById('noteMenu');
  const active = document.activeElement;
  return {
    open: Boolean(menu && !menu.hidden),
    items: menu ? [...menu.querySelectorAll('[role^="menuitem"]')].map((el) => el.getAttribute('data-action')) : [],
    activeAction: active && active.getAttribute ? active.getAttribute('data-action') : null,
    activeRole: active && active.getAttribute ? active.getAttribute('role') : null,
    activeInside: Boolean(menu && active && menu.contains(active)),
  };
})())`, 4000, 'M3 次级菜单状态'));
const sendReviewKey = async (key, code, vk, modifiers = 0) => {
  await pageCdp.send('Page.bringToFront');
  const list = await (await fetch(`http://127.0.0.1:${chrome.debugPort}/json/list`)).json();
  const currentRev = stateNow().artifact.revision;
  const targets = list.filter((t) => t.type === 'iframe' && t.url.includes('__wb_shell__/review.html'));
  const target = targets.find((t) => t.url.includes('rev=' + currentRev)) || targets[0];
  if (!target) throw new Error('M3：review iframe target 尚未出现');
  const targetClient = await ensureIfClient(target, '__wb_shell__/review.html');
  for (const type of ['rawKeyDown', 'keyUp']) {
    await targetClient.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
  }
};

// —— 产物 OOPIF CDP 读取（R1-1 三域隔离后产物位于 a-<id>.localhost，与壳跨源）——
const artifactPrefix = () => `http://a-${artifactId}.localhost:${backend.port}`;
let artifactClient = null;
let artifactTargetId = null;
let artifactTargetUrl = null;
function resetArtifactIf() {
  try { artifactClient?.close(); } catch { /* 已关 */ }
  artifactClient = null; artifactTargetId = null; artifactTargetUrl = null;
}
let artifactGate = Promise.resolve();
function withArtifactGate(fn) {
  const previous = artifactGate;
  let release;
  artifactGate = new Promise((resolveGate) => { release = resolveGate; });
  return previous.then(fn).finally(release);
}
async function artifactEvalAttempt(pathPart, expression) {
  if (!chrome) throw new Error('M3：Chrome 已关闭');
  const list = await (await fetch(`http://127.0.0.1:${chrome.debugPort}/json/list`)).json();
  const targets = list.filter((t) => t.type === 'iframe' && t.url.startsWith(artifactPrefix()));
  const target = targets[0] || null;
  if (!target) throw new Error('M3：artifact iframe target 尚未出现');
  try {
    if (!artifactClient || artifactTargetId !== target.id || artifactTargetUrl !== target.url || artifactClient.ws.readyState !== 1) {
      resetArtifactIf();
      artifactClient = await Cdp.open(target.webSocketDebuggerUrl);
      artifactTargetId = target.id;
      artifactTargetUrl = target.url;
      await artifactClient.send('Runtime.enable');
      await artifactClient.send('Page.enable');
    }
    const contextId = await artifactClient.findContext(artifactPrefix(), pathPart);
    if (!contextId) throw new Error('M3：artifact 执行上下文尚未就绪');
    return await artifactClient.evalContext(contextId, expression);
  } catch (error) {
    resetArtifactIf();
    throw error;
  }
}
async function artifactEval(pathPart, expression, timeoutMs = 8000, label = 'M3 artifact 求值') {
  return waitFor(async () => {
    try {
      const value = await withArtifactGate(() => artifactEvalAttempt(pathPart, expression));
      return value || null;
    } catch { return null; }
  }, timeoutMs, label, 120);
}
const artifactDo = (expression, timeoutMs = 8000, label = 'M3 artifact 动作') => artifactEval('', `(() => { ${expression}; return true; })()`, timeoutMs, label);
const artifactSubjectText = async () => {
  try { return (await artifactEvalAttempt('', "document.getElementById('subject') ? document.getElementById('subject').textContent : null")) || null; } catch { return null; }
};
const artifactScrollYNow = async () => {
  try { const y = await artifactEvalAttempt('', 'window.scrollY || 0'); return (typeof y === 'number') ? y : null; } catch { return null; }
};

const shellSnapshotExpr = `JSON.stringify((() => {
  const api = window.__dshM3;
  const s = api ? api.getState() : {};
  const l = api ? api.getLocal() : {};
  const artifact = document.getElementById('artifact');
  const status = document.getElementById('selectionStatus');
  return {
    ready: Boolean(l.ready), artifactId: s.artifactId || '', revision: s.revision || '',
    selected: s.selected || null, stale: s.stale || null, busy: s.busy || null, paused: Boolean(s.paused),
    pendingUpdate: s.pendingUpdate || null, connection: s.connection || null, artifacts: s.artifacts || [],
    notice: s.notice || '', localSelection: Boolean(l.selection), mode: l.mode || '',
    overlayCount: document.getElementById('selLayer').childElementCount,
    selectionBarHidden: document.getElementById('selectionBar').hidden,
    statusText: status.textContent, recoveryNote: status.dataset.m2RecoveryNote || null,
    recoveryHidden: status.hidden,
    revisionNoticeHidden: document.getElementById('revisionNotice').hidden,
    revisionDetail: document.getElementById('revisionDetail').textContent,
    dockHidden: document.getElementById('dock').hidden,
    dockArtifactName: document.getElementById('dockArtifactName').textContent,
    selectionPrimaryText: document.getElementById('selectionPrimary').textContent,
    dockVersionLabel: document.getElementById('dockVersionLabel').textContent,
    composerOpen: !document.getElementById('annotationComposer').hidden,
    composerText: document.getElementById('annotationComposerText').value,
    composerErrorHidden: document.getElementById('annotationComposerError').hidden,
    annotationBarHidden: document.getElementById('annotationToolbar') ? document.getElementById('annotationToolbar').hidden : null,
    annotationAddDisabled: document.getElementById('annotationToolbarAdd') ? document.getElementById('annotationToolbarAdd').disabled : null,
    frameSrc: artifact ? artifact.src : '',
    iframeCount: document.querySelectorAll('iframe').length,
    viewportWidth: window.innerWidth, viewportHeight: window.innerHeight,
  };
})())`;
async function shellState() {
  const s = await shellJson(shellSnapshotExpr, 8000);
  s.childText = await artifactSubjectText();
  return s;
}

async function waitShell(rev, text, label) {
  return waitFor(async () => {
    const s = await shellState();
    return s.ready && s.revision === rev && (!text || s.childText === text) ? s : null;
  }, 30000, label || `M3 shell 到 r ${rev} · ${text || '任一画面'}`);
}
async function waitBackend(predicate, label, timeoutMs = 20000) {
  return waitFor(async () => {
    const s = stateNow();
    return predicate(s) ? s : null;
  }, timeoutMs, label);
}
async function openElementMode() {
  // M6h：操作方式由宿主顶栏的「批注」按钮切换；M6c 后元素/文字指认统一在该模式下点击/拖选完成。
  await topClickBarButton('批注');
  await waitFor(async () => (await shellState()).mode === 'annotate', 15000, 'M3 进入批注模式');
}
async function enterBrowseMode() {
  const t = await topState();
  if (t.browsePressed === 'true') return;
  await topClickBarButton('浏览');
  await waitFor(async () => (await shellState()).mode === 'browse', 15000, 'M3 回到浏览模式');
}
async function clickSubject() {
  await artifactDo("document.getElementById('subject').click()");
}
async function selectSubject() {
  await openElementMode();
  await clickSubject();
  await waitFor(async () => {
    const s = await shellState();
    return s.ready && s.selected && s.selected.kind === 'element' ? s : null;
  }, 25000, 'M3 点选 #subject 后 shell 收到有效指认');
}
async function refreshTo(content, label) {
  writeFileSync(join(root, 'index.html'), V(content));
  const r = await backend.manager.refreshArtifact(SESSION, artifactId);
  ok(r && r.changed === true, `M3：${label} 文件已写入且 manager 发现新修订`);
  revisionTitles.set(r.revision, content);
  return r.revision;
}
async function clearSelectionByShell() {
  const s = await shellState();
  // 正常选中态自动打开就地批注框：用「取消」关闭并清掉选区；stale 等无 composer 的状态用旧「放弃」按钮。
  if (s.composerOpen) await shellDo("document.getElementById('annotationComposerCancel').click()");
  else await shellDo("document.getElementById('selectionDismiss').click()");
  await waitBackend((s) => !s.target, 'M3：取消指认后后端 target 清空');
  await waitFor(async () => !(await shellState()).selected, 10000, 'M3：取消指认后 shell 选区清空');
}
// 真实写批注路径（NORMAL-01）：批注模式下点选元素 → 自动打开就地 composer → 输入批注 → 保存。
async function writeAnnotation(comment) {
  await waitFor(async () => (await shellState()).composerOpen === true, 12000, 'M3：点选后自动打开就地批注框');
  await shellDo(`(() => {
    const ta = document.getElementById('annotationComposerText');
    ta.value = ${JSON.stringify(comment)};
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await shellDo("document.getElementById('annotationComposerSave').click()");
  await waitFor(async () => (await shellState()).composerOpen === false, 12000, 'M3：保存批注后就地批注框关闭');
}

let apiClientErrors = [];
const stage = (label) => console.log('▶ ' + label);
try {
  stage('启动后端与浏览器');
  await startBackend();
  const presented = await backend.manager.present({ sessionId: SESSION, cwd: root, path: 'index.html', title });
  artifactId = presented.artifactId;
  firstRevision = presented.revision;
  revisionTitles.set(firstRevision, '第一修订标题');
  ok(Boolean(artifactId && firstRevision), 'M3：初始成果已呈报并取得修订');

  // 本地 HTTP：真实 client-m2.js + 真实 M3 壳资源 + 迷你 React harness + 最小 state API。
  api = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const reply = (status, body, type = 'application/json; charset=utf-8') => {
      if (res.headersSent) return;
      const data = typeof body === 'string' ? body : JSON.stringify(body);
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'content-length': Buffer.byteLength(data) });
      res.end(data);
    };
    try {
      if (req.method === 'GET' && url.pathname === '/m3-harness.html') {
        return reply(200, '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>M3 harness</title>'
          + '<style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div>'
          + '<script src="/nf1-harness.js"></script></body></html>', 'text/html; charset=utf-8');
      }
      if (req.method === 'GET' && url.pathname === '/nf1-harness.js') {
        return reply(200, readFileSync(new URL('./verify-nf1-harness.js', import.meta.url), 'utf8'), 'text/javascript; charset=utf-8');
      }
      if (req.method === 'GET' && url.pathname === '/client-m2.js') {
        return reply(200, readFileSync(new URL('./client-m2.js', import.meta.url), 'utf8'), 'text/javascript; charset=utf-8');
      }
      if (req.method === 'GET' && url.pathname === '/api/dsh-workbench/m2/state') {
        return reply(200, { ok: true, state: backend.manager.state(url.searchParams.get('session') || '') });
      }
      if (req.method === 'POST' && url.pathname.startsWith('/api/dsh-workbench/m2/')) {
        let raw = '';
        for await (const chunk of req) {
          raw += chunk;
          if (raw.length > 16384) return reply(413, { ok: false, error: { code: 'PAYLOAD_TOO_LARGE', message: '请求体过大' } });
        }
        let body = {};
        try { body = raw ? JSON.parse(raw) : {}; } catch { return reply(400, { ok: false, error: { code: 'INVALID_JSON', message: '请求体必须是 JSON' } }); }
        const sessionId = body.sessionId;
        if (!sessionId) return reply(400, { ok: false, error: { code: 'INVALID_ARGUMENT', message: '缺少 sessionId' } });
        try {
          if (process.env.TRACE_M3) console.log('  API POST ' + url.pathname.replace('/api/dsh-workbench/m2/', '') + (body.receipt ? ' ' + body.receipt : ''));
          if (url.pathname === '/api/dsh-workbench/m2/select') {
            const r = await backend.manager.select(sessionId, {
              artifactId: body.artifactId, revision: body.revision, kind: body.kind, selector: body.selector,
              tag: body.tag, label: body.label, excerpt: body.excerpt,
            });
            return reply(200, { ok: true, target: r.target, citation: r.citation });
          }
          if (url.pathname === '/api/dsh-workbench/m2/target/inserted') {
            const r = await backend.manager.markInserted(sessionId, body.receipt);
            return reply(200, { ok: true, target: r.target });
          }
          if (url.pathname === '/api/dsh-workbench/m2/target/clear') {
            await backend.manager.clearTarget(sessionId, body.receipt ?? null);
            return reply(200, { ok: true });
          }
          if (url.pathname === '/api/dsh-workbench/m2/applied') {
            const r = await backend.manager.markApplied(sessionId, body.artifactId, body.revision);
            return reply(200, { ok: true, viewedRevision: r.viewedRevision });
          }
        } catch (error) {
          const code = error && error.code ? error.code : 'INTERNAL_ERROR';
          const status = (code === 'TARGET_NOT_CURRENT' || code === 'STALE_REVISION') ? 409
            : (code === 'INVALID_SELECT' || code === 'INVALID_ARGUMENT' || code === 'INVALID_RECEIPT') ? 400 : 500;
          apiClientErrors.push(code);
          return reply(status, { ok: false, error: { code, message: error && error.message ? error.message : String(error) } });
        }
        return reply(404, { ok: false, error: { code: 'NOT_FOUND', message: '未知 M2 路由' } });
      }
      return reply(404, { ok: false, error: { code: 'NOT_FOUND', message: 'not found' } });
    } catch (error) {
      try { reply(500, { ok: false, error: { code: 'INTERNAL_ERROR', message: String(error && error.message || error) } }); } catch { /* 已断 */ }
    }
  });
  await new Promise((resolveListen, rejectListen) => { api.once('error', rejectListen); api.listen(0, '127.0.0.1', resolveListen); });
  topPrefix = `http://127.0.0.1:${api.address().port}`;
  await openChrome();
  const harnessUrl = `${topPrefix}/m3-harness.html?session=${encodeURIComponent(SESSION)}`;
  await pageCdp.send('Page.navigate', { url: harnessUrl });
  await pollTop("document.readyState === 'complete' && !!window.__nf1Harness && window.__nf1Harness.loaded && !!document.querySelector('[data-side-workbench-m2]')", 'M3：外层 harness 已挂载');
  let s = await waitShell(firstRevision, '第一修订标题', 'M3：初始壳加载到 r1');
  ok(s.overlayCount === 0 && s.selectionBarHidden === true && s.frameSrc.includes('index.html?wb-shell=1'),
    'M3：初始为全画布单一壳，无扩展工具区且选区条隐藏', JSON.stringify({ overlayCount: s.overlayCount, selectionBarHidden: s.selectionBarHidden, frameSrc: s.frameSrc }));
  let t = await topState();
  ok(t.phase === 'ready' && t.hasRoot && t.frameCount === 2 && t.childCount === 1 && !t.legacyArtifactList && !t.legacySelectionPanel
      && t.topbarExists && t.footerExists && /^v\d+当前$/.test(t.topbarVersion || '') && t.annotatePressed === 'false' && t.browsePressed === 'true',
    'M3：M6h 外层为单个成果 iframe + 宿主批注栏 iframe、宿主顶栏与底栏；不再渲染旧成果列表/旧选区面板', JSON.stringify({ frameCount: t.frameCount, childCount: t.childCount, topbarVersion: t.topbarVersion, footerExists: t.footerExists }));
  ok(t.iframeSrc.includes('__wb_shell__/shell.html?rev=' + encodeURIComponent(firstRevision)), 'M3：外层只加载带 rev 的受信 M3 壳地址', t.iframeSrc);
  ok(t.reactErrors.length === 0, 'M3：外层 React 渲染无错误', JSON.stringify(t.reactErrors));
  await waitBackend((x) => x.artifact.viewedRevision === firstRevision && x.artifact.hasUpdate === false, 'M3：壳 ready 后 reportApplied 记录 viewedRevision');
  ok(!stateNow().target && s.selected === null, 'M3：初始无选区，无自动插入');
  s = await shellState();
  ok(s.dockArtifactName.includes(title) && s.dockHidden === true, 'M3：M6h 宿主顶栏接管，壳坞隐藏但成果标题仍写入壳坞名', JSON.stringify({ dockArtifactName: s.dockArtifactName, dockHidden: s.dockHidden }));

  // ① 批注模式点选 → 就地 composer → 保存为批注 → 宿主底栏「添加到对话」→ 真实 insertText，且不自动发送。
  stage('① 点选→写批注→添加到对话（不自动发送）');
  await selectSubject();
  let sel = (await shellState()).selected;
  ok(sel && sel.selector === '#subject' && sel.kind === 'element' && sel.origin === 'local' && sel.inserted === false,
    'M3：DOM 点选 #subject 经真实 select 路由建立本地指认', JSON.stringify(sel));
  let bs = await waitBackend((x) => x.target && x.target.receipt === sel.receipt, 'M3：后端保存指认');
  ok(bs.target.revision === firstRevision && bs.target.stale === false && backend.manager.context(SESSION, sel.receipt).targetStatus === 'current', 'M3：新指认对当前查看修订有效');
  t = await topState();
  ok(t.selected === 'true' && t.lastInserted === null && t.reactErrors.length === 0 && t.annotatePressed === 'true' && t.browsePressed === 'false',
    'M3：外层根标记选中、顶栏批注模式按下且未写入输入框', JSON.stringify({ selected: t.selected, annotatePressed: t.annotatePressed, insertedCount: t.insertedCount }));
  s = await waitFor(async () => { const x = await shellState(); return x.composerOpen ? x : null; }, 15000, 'M3：点选元素后自动打开就地批注框');
  ok(s.selectionBarHidden === true && s.composerOpen === true,
    'M3：M6f 正常选中态不再显示底部指认条，改由就地批注框承接', JSON.stringify({ selectionBarHidden: s.selectionBarHidden }));
  const COMMENT = '请把标题改得更明确。';
  await writeAnnotation(COMMENT);
  await waitBackend((x) => !x.target, 'M3：保存批注后服务端临时选区被清空');
  const reviewNote = await waitFor(async () => {
    try {
      const r = JSON.parse(await reviewEval("JSON.stringify(window.__dshReviewShell ? window.__dshReviewShell.getState() : null)", 4000));
      return r && r.notes && r.notes.length === 1 ? r : null;
    } catch { return null; }
  }, 15000, 'M3：宿主批注栏收到 1 条批注');
  ok(reviewNote.notes[0].status === 'draft' && reviewNote.notes[0].comment === COMMENT && reviewNote.notes[0].anchor && reviewNote.notes[0].anchor.selector === '#subject',
    'M3：就地批注保存为批注栏待添加草稿，锚点 #subject 与批注文字一致', JSON.stringify(reviewNote.notes[0]));
  // 次级菜单键盘：打开后焦点入首项，Tab/Shift+Tab 在菜单内首尾环绕，重绘保焦，Escape 还焦点。
  await reviewDo("document.querySelector('.note-menu__trigger').click()");
  let nm = await waitFor(async () => {
    const x = await noteMenuState();
    return x.open && x.activeInside && x.activeRole && x.activeRole.startsWith('menuitem') ? x : null;
  }, 10000, 'M3：次级菜单打开且焦点进入菜单项');
  ok(nm.items.length >= 2 && nm.activeAction === nm.items[0],
    'M3：批注次级菜单打开后焦点进入首项', JSON.stringify(nm));
  await sendReviewKey('Tab', 'Tab', 9);
  nm = await waitFor(async () => {
    const x = await noteMenuState();
    return x.activeAction === nm.items[1] ? x : null;
  }, 4000, 'M3：Tab 移到下一个菜单项');
  ok(nm.open && nm.activeInside && nm.activeAction === nm.items[1],
    'M3：次级菜单内 Tab 移到下一项且不逃逸到成果 iframe', JSON.stringify(nm));
  await sendReviewKey('Tab', 'Tab', 9, 8);
  nm = await waitFor(async () => {
    const x = await noteMenuState();
    return x.activeAction === nm.items[0] ? x : null;
  }, 4000, 'M3：Shift+Tab 回到上一个菜单项');
  ok(nm.open && nm.activeInside && nm.activeAction === nm.items[0],
    'M3：次级菜单内 Shift+Tab 回到上一项', JSON.stringify(nm));
  await sendReviewKey('Tab', 'Tab', 9, 8);
  nm = await waitFor(async () => {
    const x = await noteMenuState();
    return x.activeAction === nm.items[nm.items.length - 1] ? x : null;
  }, 4000, 'M3：Shift+Tab 从首项环绕到末项');
  ok(nm.open && nm.activeInside && nm.activeAction === nm.items[nm.items.length - 1],
    'M3：Shift+Tab 在首项环绕到末项，菜单保持打开', JSON.stringify(nm));
  await sendReviewKey('Tab', 'Tab', 9);
  nm = await waitFor(async () => {
    const x = await noteMenuState();
    return x.activeAction === nm.items[0] ? x : null;
  }, 4000, 'M3：Tab 从末项环绕回首项');
  ok(nm.open && nm.activeInside && nm.activeAction === nm.items[0],
    'M3：Tab 在末项环绕回首项，菜单保持打开', JSON.stringify(nm));
  await reviewDo("document.querySelectorAll('#noteMenu [role^=\"menuitem\"]')[1].focus()");
  nm = await noteMenuState();
  const menuActionBeforeResize = nm.activeAction;
  ok(Boolean(menuActionBeforeResize) && nm.activeInside,
    'M3：重排测试前焦点位于第二个菜单项', JSON.stringify(nm));
  await reviewDo("window.dispatchEvent(new Event('resize'))");
  nm = await waitFor(async () => {
    const x = await noteMenuState();
    return x.open && x.activeInside && x.activeAction === menuActionBeforeResize ? x : null;
  }, 5000, 'M3：右栏尺寸变化重绘菜单后焦点留在同一动作');
  ok(nm.activeAction === menuActionBeforeResize,
    'M3：次级菜单重绘/重排后焦点回到同一动作项', JSON.stringify(nm));
  await sendReviewKey('Escape', 'Escape', 27);
  nm = await waitFor(async () => {
    const x = await noteMenuState();
    return !x.open && x.activeAction === 'toggle-note-menu' ? x : null;
  }, 5000, 'M3：Escape 关闭次级菜单并归还焦点');
  ok(!nm.open && nm.activeAction === 'toggle-note-menu',
    'M3：Escape 关闭次级菜单并把焦点还给触发按钮', JSON.stringify(nm));
  t = await waitFor(async () => { const x = await topState(); return x.footerLabel === '添加到对话' && x.footerDisabled === false ? x : null; }, 12000, 'M3：宿主底栏出现可用的“添加到对话”');
  ok(t.insertedCount === 0, 'M3：保存批注只创建草稿，不自动写入后续对话输入框');
  await topDo("document.querySelector('[data-m6h-add-batch]').click()");
  t = await waitFor(async () => { const x = await topState(); return x.insertedCount === 1 ? x : null; }, 15000, 'M3：宿主底栏添加后命中真实 insertText');
  ok(t.lastInserted.kind === 'insertText' && t.lastInserted.text.includes('《' + title + '》要调整这 1 处：')
      && t.lastInserted.text.includes('「第一修订标题」') && !t.lastInserted.text.includes('标题「第一修订标题」')
      && t.lastInserted.text.includes(COMMENT),
    'M3：批注以 insertText 文本（成果标题、编号目标原文与批注说明）加入主窗输入框，不自动发送', JSON.stringify(t.lastInserted));
  const reviewAfter = await waitFor(async () => {
    try {
      const r = JSON.parse(await reviewEval("JSON.stringify(window.__dshReviewShell ? window.__dshReviewShell.getState() : null)", 4000));
      return r && r.batches && r.batches.length === 1 && r.batches[0].status === 'inserted' ? r : null;
    } catch { return null; }
  }, 12000, 'M3：批注栏批次标记 inserted（尚未发送）');
  ok(reviewAfter.notes[0].status === 'inserted' && reviewAfter.batches[0].message.includes(COMMENT),
    'M3：批注栏记录批次已放入输入框且未发送', JSON.stringify({ status: reviewAfter.batches[0].status, notice: reviewAfter.notice }));
  ok(!apiClientErrors.includes('TARGET_NOT_CURRENT'), 'M3：保存/清选区未触发后端回执拒绝');
  await enterBrowseMode();
  t = await topState();
  ok(t.selected === 'false' && t.paused === 'false', 'M3：切回浏览并清理后外层选区状态复位');

  // ② 新摘要先到：有指认时提示，不切画面；稍后只是暂缓提示，取消指认后自动补上。
  stage('② 有指认时新修订只提示/稍后/取消后自动补上');
  await selectSubject();
  sel = (await shellState()).selected;
  const receiptR1 = sel.receipt;
  const rev2 = await refreshTo('第二修订标题', '有旧指认时');
  s = await waitFor(async () => {
    const x = await shellState();
    return x.pendingUpdate === rev2 && x.revision === firstRevision ? x : null;
  }, 15000, 'M3：有指认时收到 r2 → 仅提示 pendingUpdate');
  ok(s.revision === firstRevision && s.childText === '第一修订标题' && s.revisionNoticeHidden === false && s.revisionDetail === '当前指认暂不打断',
    'M3：新修订到达不打断旧画面/指认；提示“当前指认暂不打断”', JSON.stringify(s));
  ok(s.selected && s.selected.receipt === receiptR1 && s.selected.inserted === false && s.localSelection === true && s.overlayCount > 0,
    'M3：旧画面上的选区与高亮保持有效');
  bs = stateNow();
  ok(bs.artifact.hasUpdate === true && bs.artifact.viewedRevision === firstRevision && backend.manager.context(SESSION, receiptR1).targetStatus === 'current' && bs.target.stale === false,
    'M3：后端以 viewedRevision 判定旧指认仍 current（hasUpdate=true）');
  let pendingRevisionRejected = false;
  try {
    await backend.manager.select(SESSION, {
      artifactId, revision: rev2, kind: 'element', selector: '#other', tag: 'p', label: '尚未应用的修订', excerpt: '尚未应用的修订',
    });
  } catch (error) { pendingRevisionRejected = error.code === 'STALE_REVISION'; }
  ok(pendingRevisionRejected, 'M3：画面尚未应用的修订不能提前成为新指认对象', JSON.stringify(stateNow().target && stateNow().target.revision));
  await shellDo("document.getElementById('updateLater').click()");
  s = await waitFor(async () => {
    const x = await shellState();
    return x.pendingUpdate === null && x.revision === firstRevision ? x : null;
  }, 10000, 'M3：点“稍后”后提示收起');
  ok(s.revisionNoticeHidden === true && s.selected && s.selected.receipt === receiptR1 && s.childText === '第一修订标题',
    'M3：稍后不切换画面，也仍保留当前指认');
  t = await topState();
  ok(t.deferred === 'true' && t.selected === 'true', 'M3：外层保留 deferred 与有效选区，待阻挡解除后自动应用');
  await clearSelectionByShell();
  s = await waitShell(rev2, '第二修订标题', 'M3：取消指认后自动应用待处理的 r2');
  ok(s.selected === null && s.stale === null && s.revisionNoticeHidden === true, 'M3：自动补上后无残留旧选区/失效条');
  await waitBackend((x) => x.artifact.viewedRevision === rev2 && x.artifact.hasUpdate === false, 'M3：r2 画面 ready 后回报 viewedRevision');
  ok(apiClientErrors.filter((c) => c === 'STALE_REVISION').length === 0, 'M3：未向 old 修订错误回报 applied 导致 409', JSON.stringify(apiClientErrors));

  // ③ 无阻挡自动更新：无需用户点击即可切到新修订。
  stage('③ 无阻挡自动更新');
  const rev3 = await refreshTo('第三修订标题', '无阻挡');
  await waitShell(rev3, '第三修订标题', 'M3：无阻挡时自动切到 r3');
  await waitBackend((x) => x.artifact.viewedRevision === rev3 && x.artifact.hasUpdate === false, 'M3：r3 回报 viewedRevision');
  t = await topState();
  ok(t.deferred === 'false' && t.selected === 'false', 'M3：自动更新完成后外层 deferred 清空');

  // ④ 暂停：新修订只提示；用户按立即更新才切帧。
  stage('④ 暂停/立即更新/恢复');
  // M6h：自动更新开关迁到宿主顶栏“更多”菜单；壳旧坞隐藏，不再点击不可见的 #autoUpdateSwitch。
  await toggleAutoUpdateViaHost();
  await waitFor(async () => (await shellState()).paused === true, 15000, 'M3：宿主顶栏菜单把自动更新暂停');
  t = await topState();
  ok(t.paused === 'true' && t.menuAutoUpdateChecked === 'false', 'M3：外层根状态同步 paused=true，菜单 aria-checked=false', JSON.stringify({ paused: t.paused, checked: t.menuAutoUpdateChecked }));
  await closeHostMenu();
  const rev4 = await refreshTo('第四修订标题', '已暂停');
  s = await waitFor(async () => {
    const x = await shellState();
    return x.pendingUpdate === rev4 && x.revision === rev3 ? x : null;
  }, 15000, 'M3：暂停时 r4 只提示');
  ok(s.revisionNoticeHidden === false && s.revisionDetail === '自动更新已暂停' && s.childText === '第三修订标题' && s.selected === null,
    'M3：暂停时不切画面，提示原因“自动更新已暂停”', JSON.stringify(s));
  await shellDo("document.getElementById('updateNow').click()");
  await waitShell(rev4, '第四修订标题', 'M3：暂停中按立即更新切到 r4');
  await waitBackend((x) => x.artifact.viewedRevision === rev4, 'M3：r4 回报 viewedRevision');
  s = await shellState();
  ok(s.paused === true && s.pendingUpdate === null, 'M3：立即更新不应偷偷恢复自动更新开关');
  await toggleAutoUpdateViaHost();
  await waitFor(async () => (await shellState()).paused === false, 15000, 'M3：恢复自动更新');
  t = await topState();
  ok(t.paused === 'false', 'M3：外层 paused 恢复 false');
  await closeHostMenu();

  // ⑤ 有指认时按“立即更新”：切帧后旧指认失效、不能带入；重新选取建立新指认。
  stage('⑤ 立即更新后旧指认失效与重新选取');
  await selectSubject();
  sel = (await shellState()).selected;
  const receiptR4 = sel.receipt;
  const rev5 = await refreshTo('第五修订标题', '立即更新前有指认');
  s = await waitFor(async () => {
    const x = await shellState();
    return x.pendingUpdate === rev5 && x.revision === rev4 ? x : null;
  }, 15000, 'M3：r5 到达时旧画面/指认仍有效');
  const insertedBeforeStale = (await topState()).insertedCount;
  ok(insertedBeforeStale === 1, 'M3：失效测试前只有第一次有效引用写入');
  await shellDo("document.getElementById('updateNow').click()");
  s = await waitShell(rev5, '第五修订标题', 'M3：立即更新切到 r5');
  s = await waitFor(async () => {
    const x = await shellState();
    return x.stale && x.stale.receipt === receiptR4 ? x : null;
  }, 15000, 'M3：新画面出现原指认失效条');
  ok(s.selected === null && s.stale.reason === 'revision-changed' && s.stale.kind === 'element' && s.stale.selector === '#subject',
    'M3：切帧后原指认失效（revision-changed），不再是可选区', JSON.stringify(s));
  ok(s.selectionBarHidden === false && s.selectionPrimaryText.includes('重新选取') && s.statusText === '已失效' && s.overlayCount === 0,
    'M3：失效条出现，主按钮为重新选取，旧高亮已清除');
  t = await topState();
  ok(t.hasStale === 'true' && t.selected === 'false' && t.inserted === 'false', 'M3：外层根状态显示 stale 且不再有可引用选区');
  bs = await waitBackend((x) => x.target && x.target.stale === true, 'M3：新画面 ready 回报后后端把旧目标标 stale');
  ok(bs.target.staleReason === 'revision-changed' && backend.manager.context(SESSION, receiptR4).targetStatus === 'stale', 'M3：后端旧回执已 stale(revision-changed)');
  let staleErr = null;
  try { await backend.manager.markInserted(SESSION, receiptR4); } catch (e) { staleErr = e; }
  ok(staleErr && staleErr.code === 'TARGET_NOT_CURRENT', 'M3：失效回执被后端拒绝，绝不写入输入框');
  t = await topState();
  ok(t.insertedCount === insertedBeforeStale, 'M3：失效后没有新的 inputActions 插入');
  await shellDo("document.getElementById('selectionPrimary').click()");
  await waitBackend((x) => !x.target, 'M3：点“重新选取”清掉失效回执');
  await waitFor(async () => !(await shellState()).stale, 10000, 'M3：失效条消失');
  await clickSubject();
  s = await waitFor(async () => {
    const x = await shellState();
    return x.selected && x.selected.selector === '#subject' && x.selected.receipt !== receiptR4 ? x : null;
  }, 20000, 'M3：重新点选建立新指认');
  bs = stateNow();
  ok(bs.target.receipt === s.selected.receipt && bs.target.revision === rev5 && backend.manager.context(SESSION, s.selected.receipt).targetStatus === 'current' && bs.target.stale === false,
    'M3：新指认指向新修订 r5 且后端 current');
  await clearSelectionByShell();

  // ⑥ 草稿阻挡：宿主输入快照含非空草稿时仅提示；草稿清空后自动应用（R3-2：不检查宿主 DOM/焦点）。
  stage('⑥ 草稿阻挡与自动补上');
  await topDo("window.__nf1Harness.actions.setDraft('正在编写的草稿')");
  const rev6 = await refreshTo('第六修订标题', '有未发送草稿');
  s = await waitFor(async () => {
    const x = await shellState();
    return x.pendingUpdate === rev6 && x.revision === rev5 ? x : null;
  }, 15000, 'M3：有草稿时 r6 只提示');
  ok(s.revisionNoticeHidden === false && s.revisionDetail === '当前草稿未发送，暂不切换画面' && s.childText === '第五修订标题' && s.selected === null,
    'M3：真实草稿阻挡切帧并给出正确提示', JSON.stringify(s));
  await topDo("window.__nf1Harness.actions.setDraft('')");
  await waitShell(rev6, '第六修订标题', 'M3：清空草稿后自动切到 r6');
  await waitBackend((x) => x.artifact.viewedRevision === rev6, 'M3：r6 回报 viewedRevision');

  // ⑦ 页面完整重载：有效指认只恢复外层概要，不伪造页内高亮、不自动插入。
  stage('⑦ 页面重载恢复');
  await selectSubject();
  sel = (await shellState()).selected;
  const receiptR6 = sel.receipt;
  await waitBackend((x) => x.target && x.target.receipt === receiptR6 && x.target.revision === rev6, 'M3：恢复前的指认在后端有效');
  await pageCdp.send('Page.navigate', { url: harnessUrl });
  await pollTop("document.readyState === 'complete' && !!window.__nf1Harness && window.__nf1Harness.loaded && !!document.querySelector('[data-side-workbench-m2]')", 'M3：重载后的外层 harness 已挂载');
  s = await waitFor(async () => {
    const x = await shellState();
    return x.ready && x.revision === rev6 && x.selected && x.selected.receipt === receiptR6 ? x : null;
  }, 30000, 'M3：重载后恢复同一有效指认');
  ok(s.selected.origin === 'reloaded' && s.recoveryNote === 'reloaded' && s.recoveryHidden === false && s.statusText.includes('已恢复'),
    'M3：重载恢复标为 reloaded，并显示“仅外层可见”', JSON.stringify(s));
  ok(s.localSelection === false && s.overlayCount === 0, 'M3：重载后不伪造页内选区/高亮');
  ok(s.composerOpen === false, 'M3：重载恢复不自动打开就地批注框（无页内选区可锚定）');
  t = await topState();
  ok(t.selected === 'true' && t.insertedCount === 0 && t.reactErrors.length === 0, 'M3：重载恢复不自动写入输入框');
  // M6f/M6h：“带入下一句”已不存在；重载恢复的外层概要不能直接插入，必须在批注模式重新点选后才能写批注。
  await openElementMode();
  await clickSubject();
  s = await waitFor(async () => {
    const x = await shellState();
    return x.selected && x.selected.receipt !== receiptR6 && x.selected.origin === 'local' && x.composerOpen ? x : null;
  }, 20000, 'M3：重载后需在批注模式重新点选才打开就地面板');
  ok(s.selected.selector === '#subject' && s.revision === rev6, 'M3：重新点选建立对当前修订的新指认，重载概要未被当作可批注选区');
  t = await topState();
  ok(t.insertedCount === 0 && t.lastInserted === null, 'M3：重载恢复与重新点选全程不自动写入输入框');
  await clearSelectionByShell();
  await enterBrowseMode();

  // ⑧ 其他窗口更新：本窗不建页内高亮，但同步外层有效指认与“仅外层可见”说明。
  stage('⑧ 另一窗口更新同步');
  const other = await backend.manager.select(SESSION, {
    artifactId, revision: rev6, kind: 'element', selector: '#other', tag: 'p', label: '另一窗口同步文字', excerpt: '另一窗口同步文字',
  });
  ok(other && other.target && other.target.receipt && other.target.revision === rev6, 'M3：直接经 manager 模拟另一窗口建立指认');
  s = await waitFor(async () => {
    const x = await shellState();
    return x.selected && x.selected.receipt === other.target.receipt ? x : null;
  }, 15000, 'M3：本窗轮询同步另一窗口的指认');
  ok(s.selected.origin === 'other-window' && s.recoveryNote === 'other-window' && s.statusText.includes('已同步') && s.selected.selector === '#other',
    'M3：他窗指认标为 other-window，文案“已同步 · 仅外层可见”', JSON.stringify(s));
  ok(s.localSelection === false && s.overlayCount === 0, 'M3：他窗指认不伪造本窗页内高亮');
  t = await topState();
  ok(t.selected === 'true' && t.insertedCount === 0, 'M3：他窗同步后不自动写入输入框');
  await clearSelectionByShell();

  // ⑨ M4b 版本线：真实 Manager/Server + Chrome，覆盖归并、旧版只读、差异、不可用、门控与窄栏。
  stage('⑨ M4b 版本线生产接线');
  await shellDo("window.__m4bErrors = []; window.addEventListener('error', function (e) { window.__m4bErrors.push(String(e.message || e.error)); });");
  const m4bUiRaw = () => shellJson(`JSON.stringify((() => {
    const api = window.__dshM3;
    const l = api.getLocal();
    const s = api.getState();
    const pop = document.getElementById('versionPopover');
    const frame = document.getElementById('historyFrame');
    const artifact = document.getElementById('artifact');
    const ctx = document.getElementById('versionContext');
    const sb = document.getElementById('selectionBar');
    let doc = null;
    try { doc = frame.contentDocument; } catch (error) {}
    const subject = doc && doc.getElementById ? doc.getElementById('subject') : null;
    const focusEl = document.activeElement;
    const rectOf = (node) => { const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
    return {
      ready: l.ready, revision: s.revision, pendingUpdate: s.pendingUpdate || null, mode: l.mode,
      selected: s.selected || null, stale: s.stale || null,
      versions: s.versions || null, versionPolicy: s.versionPolicy || null,
      versionView: l.versionView || null, panelOpen: Boolean(l.versionPanelOpen), dockOpen: Boolean(l.dockOpen),
      dockHidden: document.getElementById('dock').hidden,
      // M6h 已从壳 DOM 移除旧折叠控制簇/自带版本触发器；这些字段仅为兼容旧断言，改为安全空值。
      clusterHidden: true, launcherLabel: '',
      triggerLabel: '', triggerAria: '', triggerExpanded: '',
      dockVersionLabel: document.getElementById('dockVersionLabel').textContent,
      dockVersionExpanded: document.getElementById('dockVersionButton').getAttribute('aria-expanded'),
      contextHidden: ctx.hidden, contextTone: ctx.dataset.tone || '',
      contextEyebrow: document.getElementById('versionContextEyebrow').textContent,
      contextTitle: document.getElementById('versionContextTitle').textContent,
      contextDetail: document.getElementById('versionContextDetail').textContent,
      contextTriggerAria: document.getElementById('versionContextTrigger').getAttribute('aria-label'),
      contextRect: rectOf(ctx),
      compareHidden: document.getElementById('versionCompare').hidden,
      compareText: document.getElementById('versionCompare').textContent,
      backDisabled: document.getElementById('versionBack').disabled,
      panelOpenAttr: Boolean(pop.matches(':popover-open')),
      panelTitle: document.getElementById('versionPopoverTitle').textContent,
      panelNote: document.getElementById('versionSaveNote').textContent,
      retention: document.getElementById('versionRetention').textContent,
      panelRect: rectOf(pop),
      rows: Array.from(document.querySelectorAll('#versionList button[data-version-id]')).map((b) => ({
        id: b.dataset.versionId, state: b.dataset.state, current: b.dataset.current,
        tail: b.querySelector('.version-item__tail') ? b.querySelector('.version-item__tail').textContent : '',
        text: b.textContent || '', aria: b.getAttribute('aria-label') || '', ariaCurrent: b.getAttribute('aria-current'),
      })),
      focusId: focusEl ? (focusEl.id || (focusEl.dataset && focusEl.dataset.versionId) || '') : '',
      focusVersion: focusEl && focusEl.dataset ? (focusEl.dataset.versionId || null) : null,
      historyHostHidden: document.getElementById('historyHost').hidden,
      historyFrameHidden: frame.hidden,
      historyFrameSandbox: frame.getAttribute('sandbox') || '',
      historyFrameType: doc ? doc.contentType : null,
      snapshotTitle: subject ? subject.textContent : null,
      snapshotScrollY: (() => { try { return frame.contentWindow.scrollY || 0; } catch (error) { return null; } })(),
      historyLoadingHidden: document.getElementById('historyLoading').hidden,
      historyUnavailableHidden: document.getElementById('historyUnavailable').hidden,
      historyUnavailableReason: document.getElementById('historyUnavailableReason').textContent,
      unavailableTitle: document.getElementById('versionUnavailableTitle').textContent,
      unavailableText: document.getElementById('historyUnavailable').textContent,
      diffHidden: document.getElementById('versionDiff').hidden,
      diffText: document.getElementById('versionDiff').textContent,
      diffLineCount: document.querySelectorAll('#versionDiff .change-line').length,
      diffOld: Array.from(document.querySelectorAll('#versionDiff .change-line--old .change-text')).map((x) => x.textContent),
      diffNew: Array.from(document.querySelectorAll('#versionDiff .change-line--new .change-text')).map((x) => x.textContent),
      artifactHidden: artifact.hidden,
      selectionBarHidden: sb.hidden || getComputedStyle(sb).display === 'none' || sb.getClientRects().length === 0, selectionBarRect: rectOf(sb),
      overlayCount: document.getElementById('selLayer').childElementCount,
      workbenchHistory: document.getElementById('workbench').dataset.history || '',
      viewportWidth: window.innerWidth, viewportHeight: window.innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      hasControls: Boolean(doc && doc.getElementById && doc.getElementById('oldButton')),
      linkHref: doc && doc.getElementById && doc.getElementById('oldLink') ? doc.getElementById('oldLink').getAttribute('href') : null,
      buttonDisabled: Boolean(doc && doc.getElementById && doc.getElementById('oldButton') && doc.getElementById('oldButton').disabled),
      inputDisabled: Boolean(doc && doc.getElementById && doc.getElementById('oldInput') && doc.getElementById('oldInput').disabled),
      submitBlocked: (() => {
        const form = doc && doc.getElementById ? doc.getElementById('oldForm') : null;
        if (!form) return null;
        const event = new Event('submit', { bubbles: true, cancelable: true });
        form.dispatchEvent(event);
        return event.defaultPrevented;
      })(),
      frameLocation: (() => { try { return frame.contentWindow.location.href; } catch (error) { return null; } })(),
      scriptErrors: Array.isArray(window.__m4bErrors) ? window.__m4bErrors.slice() : [],
    };
  })())`);
  let m4bFrontAt = 0;
  const m4bUi = async () => {
    // 长流程中 headless Chrome 会把后台化的 OOPIF 报为 hidden/0×0；交互前保证顶层页在前台。
  if (Date.now() - m4bFrontAt > 500) {
    await pageCdp.send('Page.bringToFront');
    m4bFrontAt = Date.now();
  }
  const ui = await m4bUiRaw();
  ui.artifactScrollY = await artifactScrollYNow();
  return ui;
};
  // M6h：壳是独立 OOPIF（与宿主、成果跨源）；键盘/视口模拟必须送到壳目标本身，
  // 宿主页面的 Input.dispatchKeyEvent / Emulation 不会穿透进子帧。
  const shellTargetClient = async () => {
    const list = await (await fetch(`http://127.0.0.1:${chrome.debugPort}/json/list`)).json();
    const currentRev = stateNow().artifact.revision;
    const targets = list.filter((t) => t.type === 'iframe' && t.url.includes('__wb_shell__/shell.html'));
    const target = targets.find((t) => t.url.includes('rev=' + currentRev)) || targets[0];
    if (!target) throw new Error('M4b：壳 iframe target 尚未出现');
    return ensureIfClient(target, '__wb_shell__/shell.html');
  };
  const sendShellKey = async (key, code, vk) => {
    await pageCdp.send('Page.bringToFront');
    m4bFrontAt = Date.now();
    const targetClient = await shellTargetClient();
    for (const type of ['rawKeyDown', 'keyUp']) {
      await targetClient.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    }
  };
  const sendEscapeToShell = () => sendShellKey('Escape', 'Escape', 27);
  const storedVersions = () => backend.facility.data.workbenches.get(artifactId).versions;
  const versionsNow = () => stateNow().artifact.versions;
  const shotsDir = process.env.M4B_SHOTS_DIR || '';
  const shot = async (name) => {
    if (!shotsDir) return;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 350));
    const data = await pageCdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    writeFileSync(join(shotsDir, name), Buffer.from(data.data, 'base64'));
  };
  const waitVersionCount = (count, label) => waitFor(() => {
    const line = versionsNow();
    return line && line.items.length === count ? line : null;
  }, 7000, label, 60);
  const commitVersion = async (html, expectTitle, label) => {
    const before = versionsNow().items.length;
    writeFileSync(join(root, 'index.html'), html);
    const result = await backend.manager.refreshArtifact(SESSION, artifactId);
    ok(result && result.changed === true, `M4b：${label} 文件生效并产生新修订`);
    if (expectTitle) revisionTitles.set(result.revision, expectTitle);
    if (expectTitle) await waitShell(result.revision, expectTitle, `M4b：${label} 壳自动显示新当前修订`);
    const line = await waitVersionCount(before + 1, `M4b：${label} 稳定后只提交一个新版本`);
    const version = line.items[line.items.length - 1];
    return { revision: result.revision, version, line };
  };
  // M6h：顶栏模式下壳自带的版本身份/坞已隐藏；宽档在宿主顶栏直接呈现版本入口，最小档收进「更多」菜单的版本项（跨帧驱动同一壳面板）。
  const openVersionPanelFromHost = async () => {
    const t = await topState();
    const m = /^v(\d+)/.exec((t.topbarVersion || '').trim());
    if (!m) throw new Error('M4b：宿主顶栏版本入口尚未呈现当前版身份：' + t.topbarVersion);
    if (t.topbarVersionVisible) {
      await topClickBarButton('v' + m[1]);
    } else {
      if (!t.menuOpen) {
        await topClickBarButton('更多');
        await waitFor(async () => (await topState()).menuOpen, 6000, 'M4b：最小档「更多」菜单展开以访问版本入口');
      }
      const clicked = await topEval(`(() => {
        const row = Array.from(document.querySelectorAll('[data-m6h-topbar] .wb-bar__menu-row'))
          .find((x) => /^版本/.test((((x.querySelector('strong') || {}).textContent || '').trim())));
        if (!row) return false;
        row.click();
        return true;
      })()`);
      if (!clicked) throw new Error('M4b：最小档「更多」菜单缺少版本入口');
    }
    try {
      await waitFor(async () => {
        const x = await m4bUi();
        const y = await topState();
        return x.panelOpenAttr && y.topbarVersionExpanded === 'true' ? x : null;
      }, 6000, 'M4b：宿主顶栏版本按钮打开壳版本面板且 aria-expanded 同步');
    } catch (error) {
      const x = await m4bUi().catch(() => null);
      const y = await topState().catch(() => null);
      console.error('DEBUG openVersionPanel: ' + JSON.stringify({ expanded: y && y.topbarVersionExpanded, version: y && y.topbarVersion, panelOpenAttr: x && x.panelOpenAttr, panelOpen: x && x.panelOpen, mode: x && x.mode, view: x && x.versionView }));
      throw error;
    }
  };
  const waitHostPanelClosed = (label) => waitFor(async () => {
    const x = await m4bUi();
    const y = await topState();
    return !x.panelOpenAttr && y.topbarVersionExpanded === 'false' ? x : null;
  }, 5000, label);

  // 等 M3 的快速连续修订归并后的版本线稳定，记录相对基线。
  const stableLine = await waitFor(() => {
    const line = versionsNow();
    return line && line.items.length > 0 && line.items[line.items.length - 1].revision === rev6
      && storedVersions().pending === null ? line : null;
  }, 7000, 'M4b：M3 归并后的版本线已提交稳定');
  const baseCount = stableLine.items.length;
  const baseVersion = stableLine.items[stableLine.items.length - 1];
  ok(stableLine.currentId === baseVersion.id && stableLine.items.every((v, i) => v.number === i + 1)
      && stableLine.items.every((v) => v.state === 'complete' && v.entryName === 'index.html'),
    'M4b：初始已有连续编号版本，currentId 指向线尾且初始/归并版本完整', JSON.stringify(stableLine));
  const policy = stateNow().versionPolicy;
  ok(policy && policy.maxVersions === 20 && policy.retentionDays === 30 && policy.idleMs === 900,
    'M4b：state.versionPolicy 公开 20 版/30 天/900ms 去抖', JSON.stringify(policy));
  let mu = await m4bUi();
  t = await topState();
  ok(mu.versions && mu.versionPolicy && t.topbarVersion === `v${baseVersion.number}当前` && t.browsePressed === 'true'
      && mu.contextHidden && mu.dockHidden && mu.workbenchHistory === 'false',
    'M4b：壳收到真实 versions/versionPolicy；M6h 宿主统一顶栏呈现版本身份（vN当前）与浏览/批注，旧悬浮坞隐藏',
    JSON.stringify({ versions: mu.versions, policy: mu.versionPolicy, hostVersion: t.topbarVersion, browse: t.browsePressed, dockHidden: mu.dockHidden }));

  // 版本面板：由新到旧、焦点在当前/正在看行、说明与保留策略；真实键盘切换与 Esc 归还焦点。
  await openVersionPanelFromHost();
  mu = await waitFor(async () => { const x = await m4bUi(); return x.panelOpenAttr && x.panelOpen && x.focusVersion ? x : null; }, 5000, 'M4b：点版本身份打开原生非模态版本面板');
  ok(mu.panelTitle === `第 ${baseVersion.number} 版 · 当前` && mu.panelNote.includes('归并为一个版本') && mu.panelNote.includes('内容没有变化，不新增版本')
      && mu.retention === '最近 20 个版本 / 30 天', 'M4b：版本面板如实说明自动保存归并、无变化不新增与保留策略', JSON.stringify({ title: mu.panelTitle, note: mu.panelNote, retention: mu.retention }));
  ok(mu.rows.length === baseCount && mu.rows.map((r) => r.id).join(',') === stableLine.items.slice().reverse().map((v) => v.id).join(',')
      && mu.focusVersion === baseVersion.id && mu.rows[0].current === 'true' && mu.rows[0].tail === '当前',
    'M4b：面板按新到旧一一列出真实版本，仅当前版标“当前”，打开焦点在当前行', JSON.stringify(mu.rows));
  await shot('m4b-panel.png');
  await sendShellKey('ArrowDown', 'ArrowDown', 40);
  mu = await waitFor(async () => { const x = await m4bUi(); return x.focusVersion !== baseVersion.id ? x : null; }, 3000, 'M4b：↓ 在版本行间移动焦点');
  const secondId = stableLine.items[stableLine.items.length - 2] ? stableLine.items[stableLine.items.length - 2].id : null;
  ok(secondId ? mu.focusVersion === secondId : mu.focusVersion === baseVersion.id, 'M4b：↓ 移到下一行（当前行没有更旧版时循环）', JSON.stringify({ focus: mu.focusVersion }));
  await sendShellKey('End', 'End', 35);
  mu = await waitFor(async () => { const x = await m4bUi(); return x.focusVersion === stableLine.items[0].id ? x : null; }, 3000, 'M4b：End 跳到最旧版本');
  await sendShellKey('Home', 'Home', 36);
  mu = await waitFor(async () => { const x = await m4bUi(); return x.focusVersion === baseVersion.id ? x : null; }, 3000, 'M4b：Home 回到最新版本');
  await sendEscapeToShell();
  mu = await waitHostPanelClosed('M4b：Esc 关闭宿主顶栏打开的版本面板，宿主 aria-expanded 回 false');
  ok(!mu.versionView && mu.panelOpen === false && mu.contextHidden && versionsNow().currentId === baseVersion.id,
    'M4b：关闭面板仍停留在当前版、没有进入只读视图，也未改 currentId', JSON.stringify({ view: mu.versionView, versionView: mu.versionView, current: versionsNow().currentId }));
  // M6h 后壳自带坞在顶栏模式隐藏，面板与坞互斥不再有可见入口；改为验证宿主顶栏入口的幂等开关：
  // 再点一次宿主按钮重开、再点一次关闭，期间当前版本与模式不变。
  await openVersionPanelFromHost();
  await topClickBarButton('v' + baseVersion.number);
  mu = await waitHostPanelClosed('M4b：再次点击宿主顶栏版本按钮收起同一面板');
  ok(!mu.versionView && mu.mode === 'browse' && versionsNow().currentId === baseVersion.id,
    'M4b：宿主顶栏版本按钮可重复开关面板，不改变当前版本与浏览模式', JSON.stringify({ mode: mu.mode, current: versionsNow().currentId }));

  // 归并规则：真正变化只加一版；无变化保存不新增；同一归并窗内改回当前内容不新增。
  const vThird = await commitVersion(V('第三版标题'), '第三版标题', '第三版');
  ok(vThird.version.number === baseVersion.number + 1 && vThird.version.id === 'v' + vThird.version.number
      && vThird.version.summary === '更新了 2 处文字' && vThird.version.state === 'complete'
      && vThird.line.currentId === vThird.version.id,
    'M4b：一次稳定新内容生成下一连续编号，摘要如实写“更新了 2 处文字”（删除行+新增行）', JSON.stringify(vThird.version));
  let mu3 = await waitFor(async () => {
    const x = await m4bUi(); const y = await topState();
    return y.topbarVersion === `v${vThird.version.number}当前` && x.versions && x.versions.currentId === vThird.version.id ? x : null;
  }, 5000, 'M4b：新版本提交后宿主顶栏版本身份同步（不换当前修订）');
  ok(mu3.revision === vThird.revision && mu3.versions.currentId === vThird.version.id, 'M4b：版本提交只更新版本线状态，当前画面保持该修订');

  writeFileSync(join(root, 'index.html'), V('第三版标题'));
  const sameSave = await backend.manager.refreshArtifact(SESSION, artifactId);
  ok(sameSave && sameSave.changed === false, 'M4b：相同内容保存不产生新修订');
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 1100));
  ok(versionsNow().items.length === baseCount + 1 && storedVersions().pending === null,
    'M4b：相同内容保存等待超过去抖时间也不新增版本、无 pending', JSON.stringify({ count: versionsNow().items.length, pending: storedVersions().pending }));

  writeFileSync(join(root, 'index.html'), V('归并窗内的临时改动'));
  const tempChange = await backend.manager.refreshArtifact(SESSION, artifactId);
  ok(tempChange && tempChange.changed === true, 'M4b：归并测试的临时摘要已测量');
  writeFileSync(join(root, 'index.html'), V('第三版标题'));
  const backToV3 = await backend.manager.refreshArtifact(SESSION, artifactId);
  ok(backToV3 && backToV3.changed === true && backToV3.revision === vThird.revision,
    'M4b：在归并窗口内改回当前版内容，摘要回到当前版本');
  await waitShell(backToV3.revision, '第三版标题', 'M4b：壳仍显示第三版内容');
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 1150));
  ok(versionsNow().items.length === baseCount + 1 && storedVersions().pending === null
      && versionsNow().currentId === vThird.version.id,
    'M4b：改回当前内容不新增版本、不占编号，pending 被清空', JSON.stringify({ count: versionsNow().items.length, pending: storedVersions().pending }));

  const vOlder = await commitVersion(V('第二修订标题'), '第二修订标题', '改回更早内容');
  ok(vOlder.version.number === vThird.version.number + 1 && vOlder.revision === rev2
      && vOlder.version.revision === rev2 && vOlder.version.summary === '更新了 2 处文字',
    'M4b：改回更早版本的内容仍按当前版产生新序号（不复用旧版号）', JSON.stringify({ id: vOlder.version.id, revision: vOlder.revision, oldRev2: rev2 }));

  const interactiveTitle = '交互控件旧修订';
  const interactiveHtml = V(interactiveTitle).replace('</body>',
    '<a id="oldLink" href="/__wb_shell__/shell.html">旧链接</a>'
    + '<button id="oldButton" type="button">旧按钮</button>'
    + '<form id="oldForm" action="/__wb_history__/diff"><input id="oldInput" value="旧输入"><button id="oldSubmit" type="submit">提交</button></form>'
    + '<div style="height:1400px" aria-hidden="true"></div><p id="tail">旧版底部</p></body>');
  const vInteractive = await commitVersion(interactiveHtml, interactiveTitle, '交互控件旧修订');
  ok(vInteractive.version.number === vOlder.version.number + 1 && vInteractive.version.state === 'complete'
      && vInteractive.version.revision === vInteractive.revision,
    'M4b：带链接/按钮/表单的修订也按自动保存归并为一个版本', JSON.stringify(vInteractive.version));

  const tallTitle = '滚动保留标题';
  const tallHtml = V(tallTitle).replace('</body>', '<div style="height:1900px" aria-hidden="true"></div><p id="tail">页面底部</p></body>');
  const vTall = await commitVersion(tallHtml, tallTitle, '带滚动空间的当前版');
  ok(vTall.version.number === vInteractive.version.number + 1, 'M4b：长页面当前内容继续形成新版本');

  // 入口页可见文字完全没变、只有资源（这里为入口 HTML 的不可见标记）变化：不编造文字差异。
  const textNeutralHtml = tallHtml.replace('</body>', '<!-- 仅不可见标记变化 --></body>');
  const vNoText = await commitVersion(textNeutralHtml, tallTitle, '仅不可见资源变化且可见文字未变的版本');
  ok(vNoText.version.number === vTall.version.number + 1
      && vNoText.version.revision !== vTall.version.revision
      && vNoText.version.summary === '更新了页面资源',
    'M4b：可见文字未变但入口资源变化时仍新增版本，摘要如实写“更新了页面资源”', JSON.stringify(vNoText.version));
  await waitFor(async () => {
    const x = await m4bUi();
    const y = await topState();
    return y.topbarVersion === `v${vNoText.version.number}当前` ? x : null;
  }, 5000, 'M4b：资源变化新版本的版本身份已同步到壳');
  await openVersionPanelFromHost();
  await waitFor(async () => {
    const x = await m4bUi();
    return x.panelOpenAttr && x.focusVersion === vNoText.version.id ? x : null;
  }, 5000, 'M4b：为无文字变化对照打开版本面板并聚焦当前版');
  await shellDo(`document.querySelector('#versionList button[data-version-id="${vTall.version.id}"]').click()`);
  mu = await waitFor(async () => {
    const x = await m4bUi();
    return x.versionView && x.versionView.kind === 'revision' && x.snapshotTitle === tallTitle
      && x.historyLoadingHidden && !x.historyFrameHidden ? x : null;
  }, 12000, 'M4b：无文字变化对照的旧版快照载入');
  await shellDo("document.getElementById('versionCompare').click()");
  mu = await waitFor(async () => {
    const x = await m4bUi();
    return x.versionView && x.versionView.kind === 'diff' && x.diffHidden === false
      && x.diffText.includes('入口页可见文字没有变化。') ? x : null;
  }, 12000, 'M4b：可见文字未变时变化视图如实显示没有文字变化');
  ok(mu.diffLineCount === 0 && mu.diffText.includes('入口页可见文字没有变化。')
      && mu.diffText.includes('页面资源有变化') && mu.diffText.includes('index.html')
      && mu.contextTitle === `第 ${vTall.version.number} 版 → 第 ${vNoText.version.number} 版`,
    'M4b：无文字变化时不编造改动块，说明页面资源变化并列出文件，不用相邻版本替代对照',
    JSON.stringify({ lines: mu.diffLineCount, title: mu.contextTitle, text: mu.diffText.slice(0, 400) }));
  await shellDo("document.getElementById('versionBack').click()");
  mu = await waitFor(async () => {
    const x = await m4bUi();
    return !x.versionView && x.contextHidden && x.artifactHidden === false
      && x.revision === vNoText.revision ? x : null;
  }, 10000, 'M4b：无文字变化对照后回到当前并恢复资源变化后的最新画面');
  t = await topState();
  ok(t.topbarVersion === `v${vNoText.version.number}当前`, 'M4b：无文字变化对照只读，返回后宿主顶栏版本身份仍是当前最新版', JSON.stringify(t.topbarVersion));

  await pageCdp.send('Page.bringToFront');
  await artifactDo("window.scrollTo(0, 900)");
  const scrollBefore = await waitFor(async () => {
    const x = await m4bUi();
    return x.artifactScrollY !== null && x.artifactScrollY >= 700 ? x : null;
  }, 5000, 'M4b：真实当前画布已滚动到中段');
  ok(scrollBefore.artifactScrollY >= 700, 'M4b：已存在可验证的当前阅读位置', JSON.stringify({ y: scrollBefore.artifactScrollY }));

  // 捕获失败（无快照存储）时仍提交不可用占位，保留编号/时间/原因，不拿当前或相邻版冒充。
  const heldHistoryStore = backend.manager._historyStore;
  backend.manager._historyStore = null;
  let vMissingCapture;
  try {
    vMissingCapture = await commitVersion(V('没有快照的版本'), '没有快照的版本', '无快照存储占位');
  } finally {
    backend.manager._historyStore = heldHistoryStore;
  }
  ok(vMissingCapture.version.state === 'unavailable' && vMissingCapture.version.reason === 'not-stored'
      && vMissingCapture.version.entryName === 'index.html' && vMissingCapture.version.summary === '更新了页面内容'
      && !existsSync(join(historyRoot, artifactId, 'revisions', vMissingCapture.revision)),
    'M4b：捕获失败仍提交不可用占位，保留编号/时间/统一原因，不伪造文字摘要或快照', JSON.stringify(vMissingCapture.version));

  const vCurrent = await commitVersion(tallHtml, tallTitle, '无快照占位之后的当前完整版');
  ok(vCurrent.version.number === vMissingCapture.version.number + 1 && vCurrent.version.state === 'complete'
      && vCurrent.version.revision === vTall.version.revision && vCurrent.revision === vTall.revision,
    'M4b：随后完整内容继续递增编号并复用同内容快照，currentId 指向最新完整版', JSON.stringify(vCurrent.version));
  await artifactDo("window.scrollTo(0, 900)");
  await waitFor(async () => { const x = await m4bUi(); return x.artifactScrollY !== null && x.artifactScrollY >= 700; }, 5000, 'M4b：新当前版重新滚动到中段');
  const allVersions = versionsNow();
  const expectedCount = baseCount + 7;
  ok(allVersions.items.length === expectedCount && allVersions.items.every((v, i) => v.number === i + 1)
      && allVersions.currentId === vCurrent.version.id && allVersions.items.at(-1).id === vCurrent.version.id,
    'M4b：六次受控提交形成连续版本线（含不可用占位），currentId 始终是线尾', JSON.stringify({ count: allVersions.items.length, ids: allVersions.items.map((v) => v.id) }));

  // 面板显示完整版本线、不可用行与原因；重新读取并继续真实键盘行为。
  await openVersionPanelFromHost();
  mu = await waitFor(async () => { const x = await m4bUi(); return x.panelOpenAttr && x.rows.length === expectedCount ? x : null; }, 5000, 'M4b：版本面板显示全部版本');
  const rowMissing = mu.rows.find((r) => r.id === vMissingCapture.version.id);
  ok(rowMissing && rowMissing.state === 'unavailable' && rowMissing.tail === '不可用'
      && rowMissing.text.includes('原因：本机快照存储不可用') && !rowMissing.text.includes('正在看')
      && mu.rows[0].current === 'true' && mu.rows[0].id === vCurrent.version.id,
    'M4b：面板对不可用占位标“不可用”并显示原因，当前版仍只有当前行', JSON.stringify(rowMissing));
  await shot('m4b-panel-unavailable-row.png');
  await sendEscapeToShell();
  await waitHostPanelClosed('M4b：关闭完整版本面板');

  // 已选元素（M6f）：就地批注框承接选区，旧底部条隐藏；打开版本面板不取消指认/模式，也不丢未保存批注。
  let selectedNow = (await shellState()).selected;
  if (selectedNow) { await clearSelectionByShell(); }
  await selectSubject();
  let shellSel = await shellState();
  const keepReceipt = shellSel.selected.receipt;
  let bsNow = await waitBackend((x) => x.target && x.target.receipt === keepReceipt && x.target.stale === false, 'M4b：选元素后真实后端保存有效指认');
  ok(bsNow.target.revision === vCurrent.revision && backend.manager.context(SESSION, keepReceipt).targetStatus === 'current',
    'M4b：当前指认对最新当前修订有效');
  mu = await m4bUi();
  let ssNow = await shellState();
  ok(mu.mode === 'annotate' && mu.selected && mu.selected.receipt === keepReceipt && mu.selectionBarHidden === true
      && mu.overlayCount > 0 && mu.dockHidden && ssNow.composerOpen === true,
    'M4b：M6f 选中后自动打开就地批注框承接选区，旧底部选区条与 M6h 旧悬浮坞均隐藏', JSON.stringify({ mode: mu.mode, overlay: mu.overlayCount, bar: mu.selectionBarHidden, composer: ssNow.composerOpen, dock: mu.dockHidden }));
  await shellDo("(() => { const ta = document.getElementById('annotationComposerText'); ta.value = '未保存的批注草稿'; ta.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
  await openVersionPanelFromHost();
  mu = await waitFor(async () => { const x = await m4bUi(); return x.panelOpenAttr && x.focusVersion ? x : null; }, 5000, 'M4b：已选元素时打开版本面板');
  ssNow = await shellState();
  ok(mu.mode === 'annotate' && mu.selected && mu.selected.receipt === keepReceipt
      && mu.panelRect.left >= 0 && mu.panelRect.right <= mu.viewportWidth && mu.panelRect.top >= 0 && mu.panelRect.bottom <= mu.viewportHeight
      && mu.focusVersion === vCurrent.version.id && ssNow.composerOpen === true && ssNow.composerText === '未保存的批注草稿',
    'M4b：打开版本面板不取消指认/模式、不丢未保存批注草稿，面板完整落在视口内并聚焦当前行', JSON.stringify({ mode: mu.mode, panelRect: mu.panelRect, composer: ssNow.composerOpen, draft: ssNow.composerText }));
  await sendEscapeToShell();
  mu = await waitHostPanelClosed('M4b：已选状态下 Esc 只关面板');
  ssNow = await shellState();
  ok(mu.mode === 'annotate' && mu.selected && mu.selected.receipt === keepReceipt && mu.overlayCount > 0
      && ssNow.composerOpen === true && ssNow.composerText === '未保存的批注草稿',
    'M4b：Esc 关面板后仍处于批注模式、保留同一指认与未保存草稿',
    JSON.stringify({ mode: mu.mode, receipt: mu.selected && mu.selected.receipt, wanted: keepReceipt, composer: ssNow.composerOpen, draft: ssNow.composerText }));

  // 进入旧版：一条只读上下文条；真实快照不执行脚本、控件被中和；选择/阅读位置先保存。
  await openVersionPanelFromHost();
  await waitFor(async () => (await m4bUi()).panelOpenAttr, 5000, 'M4b：为查看旧版重新打开面板');
  await shellDo(`document.querySelector('#versionList button[data-version-id="${vInteractive.version.id}"]').click()`);
  mu = await waitFor(async () => {
    const x = await m4bUi();
    return x.versionView && x.versionView.kind === 'revision' && x.versionView.versionId === vInteractive.version.id
      && x.snapshotTitle === interactiveTitle && !x.historyFrameHidden && x.historyLoadingHidden && x.historyUnavailableHidden === true ? x : null;
  }, 15000, 'M4b：所选旧版真实快照在只读上下文内载入');
  ok(mu.contextHidden === false && mu.contextTone === 'read' && mu.contextEyebrow.includes('只读')
      && mu.contextTitle === `第 ${vInteractive.version.number} 版` && mu.contextDetail.includes(`当前第 ${vCurrent.version.number} 版`)
      && mu.contextDetail.includes('不改写当前成果') && mu.compareText === '看变化' && mu.compareHidden === false,
    'M4b：旧版只留一条只读上下文条，标出所选版与当前版，可看变化/回到当前', JSON.stringify({ title: mu.contextTitle, detail: mu.contextDetail, compare: mu.compareText }));
  ok(mu.artifactHidden && mu.historyHostHidden === false && mu.frameLocation && mu.historyFrameSandbox === 'allow-same-origin'
      && String(mu.historyFrameType).includes('text/html') && mu.snapshotTitle === interactiveTitle && mu.snapshotTitle !== tallTitle,
    'M4b：阅读区展示所选旧版真实快照而非当前页；快照 iframe 仍 sandbox=allow-same-origin 且为 HTML', JSON.stringify({ sandbox: mu.historyFrameSandbox, type: mu.historyFrameType, title: mu.snapshotTitle }));
  ok(mu.hasControls && mu.linkHref === null && mu.buttonDisabled && mu.inputDisabled && mu.submitBlocked === true,
    'M4b：旧版链接已去 href、按钮/输入禁用、表单提交被阻止', JSON.stringify({ has: mu.hasControls, href: mu.linkHref, button: mu.buttonDisabled, input: mu.inputDisabled, submit: mu.submitBlocked }));
  let oldShell = await shellState();
  ok(mu.mode === 'browse' && mu.selectionBarHidden === true && oldShell.composerOpen === false
      && mu.dockHidden === true && mu.workbenchHistory === 'true' && mu.panelOpen === false
      && mu.selected && mu.selected.receipt === keepReceipt,
    'M4b：旧版视图暂退选择模式、收起就地批注框/旧坞/选区条，但有效指认仍保留在状态中', JSON.stringify({ mode: mu.mode, bar: mu.selectionBarHidden, selected: Boolean(mu.selected), composer: oldShell.composerOpen, dock: mu.dockHidden }));
  await shot('m4b-old-version.png');
  const oldFrameLocation = mu.frameLocation;
  await shellDo("document.getElementById('historyFrame').contentWindow.scrollTo(0, 500)");
  mu = await waitFor(async () => { const x = await m4bUi(); return x.snapshotScrollY !== null && x.snapshotScrollY >= 400 ? x : null; }, 5000, 'M4b：旧版快照可独立只读滚动');
  ok(mu.snapshotScrollY >= 400, 'M4b：旧版滚动位置独立于当前页', JSON.stringify({ y: mu.snapshotScrollY }));
  await shellDo("(() => { const d = document.getElementById('historyFrame').contentDocument; d.getElementById('oldLink').click(); d.getElementById('oldButton').click(); return true; })()", 8000, 'M4b：尝试点击旧快照中的链接和按钮');
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 300));
  mu = await m4bUi();
  ok(mu.versionView && mu.versionView.kind === 'revision' && mu.versionView.versionId === vInteractive.version.id
      && mu.snapshotTitle === interactiveTitle && mu.frameLocation === oldFrameLocation && mu.artifactHidden
      && readFileSync(join(root, 'index.html'), 'utf8').includes(tallTitle) && stateNow().artifact.revision === vCurrent.revision,
    'M4b：点旧控件不导航、不换离只读视图、不改当前源文件/当前修订', JSON.stringify({ title: mu.snapshotTitle, view: mu.versionView && mu.versionView.kind }));
  ok(JSON.stringify(mu.scriptErrors) === '[]', 'M4b：旧版与面板交互没有未处理的页面脚本错误', JSON.stringify(mu.scriptErrors));

  // 旧版上下文的版本入口也标出当前/正在看，焦点在当前正在看的行；Esc 只关面板。
  await shellDo("document.getElementById('versionContextTrigger').click()");
  mu = await waitFor(async () => { const x = await m4bUi(); return x.panelOpenAttr && x.focusVersion === vInteractive.version.id ? x : null; }, 5000, 'M4b：旧版里从上下文条打开版本面板并聚焦正在看的行');
  const rowViewing = mu.rows.find((r) => r.id === vInteractive.version.id);
  const rowCurrent = mu.rows.find((r) => r.id === vCurrent.version.id);
  ok(rowViewing && rowViewing.tail === '正在看' && rowViewing.current === 'false'
      && rowCurrent && rowCurrent.current === 'true' && rowCurrent.tail === '当前'
      && mu.versionView && mu.versionView.versionId === vInteractive.version.id,
    'M4b：正在看的旧版标“正在看”，当前版仍只有一处“当前”，看旧版不改 currentId', JSON.stringify({ viewing: rowViewing, current: rowCurrent }));
  await sendEscapeToShell();
  mu = await waitFor(async () => { const x = await m4bUi(); return !x.panelOpenAttr && x.focusId === 'versionContextTrigger' ? x : null; }, 5000, 'M4b：旧版里 Esc 只关版本面板并回焦上下文版本入口');
  ok(mu.versionView && mu.versionView.versionId === vInteractive.version.id && mu.artifactHidden,
    'M4b：Esc 关面板没有误退出旧版只读视图');

  // 看变化：固定所选旧版 → 当前版，文字 LCS 差异真实呈现，可返回旧版并恢复旧版滚动。
  await shellDo("document.getElementById('versionCompare').click()");
  mu = await waitFor(async () => {
    const x = await m4bUi();
    return x.versionView && x.versionView.kind === 'diff' && x.diffHidden === false && x.diffLineCount > 0 ? x : null;
  }, 12000, 'M4b：从旧版进入变化，真实快照差异显示文字变化');
  ok(mu.contextTitle === `第 ${vInteractive.version.number} 版 → 第 ${vCurrent.version.number} 版`
      && mu.compareText === '返回旧版' && mu.historyFrameHidden && mu.artifactHidden && mu.diffHidden === false,
    'M4b：变化固定对照所选旧版→当前版，旧版上下文条切换为变化对照', JSON.stringify({ title: mu.contextTitle, compare: mu.compareText }));
  ok(mu.diffOld.some((line) => line.includes(interactiveTitle)) && mu.diffNew.some((line) => line.includes(tallTitle))
      && mu.diffText.includes('文字已改') && mu.diffText.includes(`第 ${vInteractive.version.number} 版 → 第 ${vCurrent.version.number} 版`)
      && mu.diffLineCount > 0,
    'M4b：变化块显示旧文（暖色）与当前文（绿色）的真实文字差异', JSON.stringify({ old: mu.diffOld, new: mu.diffNew, lines: mu.diffLineCount }));
  await shot('m4b-diff.png');
  await shellDo("document.getElementById('versionCompare').click()");
  mu = await waitFor(async () => {
    const x = await m4bUi();
    return x.versionView && x.versionView.kind === 'revision' && x.versionView.versionId === vInteractive.version.id
      && x.snapshotTitle === interactiveTitle && x.diffHidden && x.snapshotScrollY >= 400 ? x : null;
  }, 10000, 'M4b：从变化返回旧版并恢复旧版滚动位置');
  ok(mu.snapshotScrollY >= 400 && mu.contextTitle === `第 ${vInteractive.version.number} 版`, 'M4b：返回旧版恢复原只读快照与滚动位置', JSON.stringify({ y: mu.snapshotScrollY }));

  // 返回当前：恢复模式/指认/滚动位置与控制簇，不丢有效选区。
  await shellDo("document.getElementById('versionBack').click()");
  mu = await waitFor(async () => {
    const x = await m4bUi();
    return !x.versionView && x.contextHidden && x.artifactHidden === false
      && x.mode === 'annotate' && x.selectionBarHidden === true && x.artifactScrollY !== null
      && Math.abs(x.artifactScrollY - scrollBefore.artifactScrollY) <= 2 ? x : null;
  }, 10000, 'M4b：回到当前并恢复阅读位置与批注模式');
  t = await topState();
  let backShell = await shellState();
  ok(t.topbarVersion === `v${vCurrent.version.number}当前` && mu.dockHidden === true
      && mu.overlayCount > 0 && mu.selected && mu.selected.receipt === keepReceipt && backShell.composerOpen === true
      && mu.workbenchHistory === 'false' && versionsNow().currentId === vCurrent.version.id,
    'M4b：返回当前恢复同一有效指认、批注模式/就地批注框与阅读位置；宿主顶栏版本身份同步且版本未变',
    JSON.stringify({ mode: mu.mode, selected: mu.selected && mu.selected.receipt, hostVersion: t.topbarVersion, composer: backShell.composerOpen, y: mu.artifactScrollY }));
  bsNow = stateNow();
  ok(bsNow.artifact.revision === vCurrent.revision && backend.manager.context(SESSION, keepReceipt).targetStatus === 'current',
    'M4b：只读回看及变化全程不改当前修订，返回后原指认仍 current');

  // 清掉指认，退出选择模式，为“旧版期间当前推进”做准备。
  await clearSelectionByShell();
  await enterBrowseMode();
  await waitFor(async () => (await m4bUi()).mode === 'browse', 8000, 'M4b：宿主顶栏「浏览」退出批注模式');

  // 旧版期间当前推进：父级不换帧，只记待更新；面板/上下文“当前”随已提交版本更新；返回后才应用。
  await openVersionPanelFromHost();
  await waitFor(async () => (await m4bUi()).panelOpenAttr, 5000, 'M4b：为门控测试打开版本面板');
  await shellDo(`document.querySelector('#versionList button[data-version-id="${vInteractive.version.id}"]').click()`);
  await waitFor(async () => {
    const x = await m4bUi();
    return x.versionView && x.versionView.kind === 'revision' && x.snapshotTitle === interactiveTitle && x.historyLoadingHidden ? x : null;
  }, 12000, 'M4b：再次进入交互控件旧版');
  const revNew = await refreshTo('历史期间新修订标题', '旧版查看期间产生新修订');
  const lineAfterNew = await waitFor(() => {
    const line = versionsNow();
    return line && line.items.length === expectedCount + 1 && line.items[line.items.length - 1].revision === revNew
      && storedVersions().pending === null ? line : null;
  }, 7000, 'M4b：旧版查看期间新修订仍按时提交为新版本');
  const vNew = lineAfterNew.items[lineAfterNew.items.length - 1];
  ok(vNew.number === vCurrent.version.number + 1 && vNew.state === 'complete' && lineAfterNew.currentId === vNew.id,
    'M4b：旧版期间当前版号推进到下一版并保留旧快照', JSON.stringify(vNew));
  mu = await waitFor(async () => {
    const x = await m4bUi();
    return x.pendingUpdate === revNew && x.contextDetail.includes(`当前第 ${vNew.number} 版`) ? x : null;
  }, 15000, 'M4b：父级把新修订记为 pending，旧版上下文条的“当前”更新');
  ok(mu.versionView && mu.versionView.versionId === vInteractive.version.id && mu.snapshotTitle === interactiveTitle
      && mu.revision === vCurrent.revision && mu.pendingUpdate === revNew
      && stateNow().artifact.viewedRevision === vCurrent.revision && stateNow().artifact.hasUpdate === true
      && mu.contextTitle === `第 ${vInteractive.version.number} 版`,
    'M4b：看旧版时自动更新被门控，不换只读快照；上下文条“当前”已随版本提交更新',
    JSON.stringify({ view: mu.versionView && mu.versionView.versionId, revision: mu.revision, pending: mu.pendingUpdate, detail: mu.contextDetail }));
  await shellDo("document.getElementById('versionContextTrigger').click()");
  mu = await waitFor(async () => { const x = await m4bUi(); return x.panelOpenAttr && x.rows.some((r) => r.id === vNew.id) ? x : null; }, 5000, 'M4b：旧版期间打开面板看到最新当前版');
  ok(mu.rows[0].id === vNew.id && mu.rows[0].current === 'true' && mu.rows[0].tail === '当前'
      && mu.rows.find((r) => r.id === vInteractive.version.id).tail === '正在看'
      && mu.focusVersion === vInteractive.version.id,
    'M4b：旧版期间版本面板的最新行标当前，正在看的旧行标正在看且保持焦点', JSON.stringify(mu.rows.slice(0, 3)));
  await sendEscapeToShell();
  await waitFor(async () => { const x = await m4bUi(); return !x.panelOpenAttr && x.focusId === 'versionContextTrigger'; }, 5000, 'M4b：门控测试关闭面板仍停在旧版');
  await sendEscapeToShell();
  await waitFor(async () => {
    const x = await m4bUi();
    const y = await topState();
    return !x.versionView && x.revision === revNew && x.contextHidden === true
      && y.topbarVersion === `v${vNew.number}当前` && x.artifactHidden === false ? x : null;
  }, 15000, 'M4b：返回当前后才应用旧版期间到达的新修订');
  let curShell = await shellState();
  ok(curShell.revision === revNew && curShell.childText === '历史期间新修订标题' && curShell.pendingUpdate === null
      && curShell.mode === 'browse' && curShell.selected === null,
    'M4b：退出旧版后自动补上 pending 新修订，当前画面/版本号一致且无残留选区', JSON.stringify({ revision: curShell.revision, text: curShell.childText, pending: curShell.pendingUpdate }));
  await waitBackend((x) => x.artifact.viewedRevision === revNew && x.artifact.hasUpdate === false, 'M4b：应用新修订后回报 viewedRevision');
  const vCurrentFinal = vNew;

  // 不可用占位：提示卡说明版号/时间/原因，不给内容、不给“看变化”，不冒充相邻版；仍能从同一面板切换/回当前。
  await openVersionPanelFromHost();
  await waitFor(async () => (await m4bUi()).panelOpenAttr, 5000, 'M4b：为不可用占位测试打开版本面板');
  await shellDo(`document.querySelector('#versionList button[data-version-id="${vMissingCapture.version.id}"]').click()`);
  mu = await waitFor(async () => { const x = await m4bUi(); return x.versionView && x.versionView.kind === 'unavailable' ? x : null; }, 8000, 'M4b：选择不可用占位进入说明视图');
  ok(mu.contextTone === 'warn' && mu.contextTitle === `第 ${vMissingCapture.version.number} 版 · 不可用`
      && mu.contextDetail.includes('这一版没有可回看的内容') && mu.compareHidden === true
      && mu.historyUnavailableHidden === false && mu.unavailableTitle === `第 ${vMissingCapture.version.number} 版 无法回看`
      && mu.historyUnavailableReason.includes('本机快照存储不可用') && mu.historyFrameHidden && mu.historyLoadingHidden
      && mu.artifactHidden && mu.selectionBarHidden && mu.workbenchHistory === 'true',
    'M4b：不可用占位只显示版号/原因说明，无内容、无“看变化”，收起当前控制簇与选区条', JSON.stringify({ title: mu.unavailableTitle, reason: mu.historyUnavailableReason, compareHidden: mu.compareHidden }));
  ok(!mu.unavailableText.includes('历史期间新修订标题') && !mu.unavailableText.includes(tallTitle) && !mu.unavailableText.includes(interactiveTitle),
    'M4b：不可用时没有用当前页或相邻版本内容冒充旧版');
  await shot('m4b-unavailable.png');
  await shellDo("document.getElementById('versionUnavailableOpen').click()");
  mu = await waitFor(async () => { const x = await m4bUi(); return x.panelOpenAttr && x.focusVersion === vMissingCapture.version.id ? x : null; }, 5000, 'M4b：不可用说明里的“查看其他版本”打开同一版本面板并聚焦本行');
  ok(mu.versionView && mu.versionView.kind === 'unavailable' && mu.rows.find((r) => r.id === vMissingCapture.version.id).tail === '正在看',
    'M4b：不可用行在面板中仍标“正在看”，未伪造为可回看');
  await sendEscapeToShell();
  await waitFor(async () => { const x = await m4bUi(); return !x.panelOpenAttr && x.focusId === 'versionContextTrigger' ? x : null; }, 5000, 'M4b：不可用视图关闭面板后仍停留说明');
  await shellDo("document.getElementById('versionBack').click()");
  await waitFor(async () => { const x = await m4bUi(); const y = await topState(); return !x.versionView && x.contextHidden && !x.artifactHidden && y.topbarVersion === `v${vCurrentFinal.number}当前` ? x : null; }, 8000, 'M4b：从不可用说明回到当前版');

  // 记录仍 complete 但快照对象实际缺失：诚实降级为不可用，不显示 404 或当前内容。
  const missingRev = vOlder.version.revision;
  const missingVersionDir = join(historyRoot, artifactId, 'revisions', missingRev);
  ok(existsSync(missingVersionDir), 'M4b：缺失快照测试前旧版快照目录确实存在');
  rmSync(missingVersionDir, { recursive: true, force: true });
  await openVersionPanelFromHost();
  await waitFor(async () => (await m4bUi()).panelOpenAttr, 5000, 'M4b：为缺失快照测试打开版本面板');
  await shellDo(`document.querySelector('#versionList button[data-version-id="${vOlder.version.id}"]').click()`);
  mu = await waitFor(async () => {
    const x = await m4bUi();
    return x.versionView && x.versionView.versionId === vOlder.version.id && x.versionView.kind === 'unavailable' ? x : null;
  }, 12000, 'M4b：记录完整但快照缺失的旧版降级为不可用说明');
  ok(mu.historyUnavailableReason.includes('只读快照页面载入失败') && mu.historyFrameHidden && mu.historyLoadingHidden
      && mu.artifactHidden && mu.compareHidden === true
      && !mu.unavailableText.includes(tallTitle) && !mu.unavailableText.includes('历史期间新修订标题')
      && !mu.unavailableText.includes('第二修订标题') && versionsNow().items.find((v) => v.id === vOlder.version.id).state === 'complete',
    'M4b：快照对象缺失时不把 404 或当前/相邻内容当旧版；原因具体且记录状态仍如实保留', JSON.stringify({ reason: mu.historyUnavailableReason, recordState: versionsNow().items.find((v) => v.id === vOlder.version.id).state }));
  await shot('m4b-snapshot-missing.png');
  await shellDo("document.getElementById('versionUnavailableBack').click()");
  await waitFor(async () => { const x = await m4bUi(); const y = await topState(); return !x.versionView && x.contextHidden && !x.artifactHidden && y.topbarVersion === `v${vCurrentFinal.number}当前` ? x : null; }, 8000, 'M4b：从缺失快照说明回到当前');
  curShell = await shellState();
  ok(curShell.ready && curShell.revision === revNew && curShell.childText === '历史期间新修订标题',
    'M4b：缺失快照降级退出后当前画面完好无损', JSON.stringify({ rev: curShell.revision, text: curShell.childText }));

  // 窄栏：390 宽不新增顶栏、不横向溢出，版本身份不消失，面板/旧版上下文可用。
  await pageCdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 900, deviceScaleFactor: 1, mobile: false });
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 600));
  // M6h：壳是跨源 OOPIF（且 CDP 的 Emulation 命令只允许顶层 target）；宿主在 390 宽下还会让出批注栏宽度，
  // 因此壳的实际可视宽度由父页布局决定。这里记录真实父页/壳帧几何，后续断言贴近实际视口，不再硬编码 390。
  const narrowProbe = {
    top: JSON.parse(await topEval('JSON.stringify({ w: window.innerWidth, h: window.innerHeight, frame: (() => { const f = document.querySelector("iframe[data-m2-frame]"); const r = f.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })() })')),
    shell: JSON.parse(await shellEval('JSON.stringify({ w: window.innerWidth, h: window.innerHeight, docW: document.documentElement.clientWidth, scrollW: document.documentElement.scrollWidth })')),
  };
  console.error('DEBUG narrow: ' + JSON.stringify({
    top: narrowProbe.top, frameBox: narrowProbe.top.frame, shell: narrowProbe.shell,
  }));
  ok(narrowProbe.top.w === 390 && narrowProbe.top.frame.w > 0 && narrowProbe.top.frame.w <= 390
      && narrowProbe.shell.w === narrowProbe.top.frame.w, 'M4b：真实宿主视口切到 390 宽，跨源壳帧随父布局取实际可视宽度', JSON.stringify(narrowProbe));
  mu = await waitFor(async () => { const x = await m4bUi(); return x.viewportWidth === narrowProbe.shell.w ? x : null; }, 5000, 'M4b：真实视口切到宿主 390 宽（壳取实际帧宽）');
  t = await topState();
  let narrowVersionEntry = t.topbarVersionVisible === true;
  if (!narrowVersionEntry) {
    await topClickBarButton('更多');
    await waitFor(async () => (await topState()).menuOpen, 6000, 'M4b：最小档「更多」菜单展开以核对版本入口');
    narrowVersionEntry = await topEval(`(() => Array.from(document.querySelectorAll('[data-m6h-topbar] .wb-bar__menu-row'))
      .some((x) => /^版本/.test((((x.querySelector('strong') || {}).textContent || '').trim()))))()`);
    await closeHostMenu();
  }
  ok(mu.scrollWidth <= mu.viewportWidth && t.topbarVersion.includes(`v${vCurrentFinal.number}`)
      && t.topbarVersion.includes('当前') && String(t.topbarVersionTitle || '').includes('版本') && narrowVersionEntry,
    'M4b：宿主 390 宽下壳无横向溢出，版本身份保留并在最小档收进「更多」菜单入口', JSON.stringify({ width: mu.viewportWidth, scroll: mu.scrollWidth, hostVersion: t.topbarVersion, visible: t.topbarVersionVisible, versionEntry: narrowVersionEntry, title: t.topbarVersionTitle }));
  await openVersionPanelFromHost();
  mu = await waitFor(async () => { const x = await m4bUi(); return x.panelOpenAttr && x.panelRect.width > 0 ? x : null; }, 5000, 'M4b：窄栏打开版本面板');
  ok(mu.panelRect.left >= 0 && mu.panelRect.right <= mu.viewportWidth && mu.panelRect.top >= 0 && mu.panelRect.bottom <= mu.viewportHeight
      && mu.scrollWidth <= mu.viewportWidth && mu.focusVersion === vCurrentFinal.id,
    'M4b：宿主 390 宽下版本面板完整落在壳的实际视口内且可聚焦当前行', JSON.stringify({ rect: mu.panelRect, viewport: { w: mu.viewportWidth, h: mu.viewportHeight }, scroll: mu.scrollWidth }));
  await shot('m4b-narrow-panel.png');
  await sendEscapeToShell();
  await waitFor(async () => !(await m4bUi()).panelOpenAttr, 5000, 'M4b：窄栏关闭版本面板');
  await openVersionPanelFromHost();
  await waitFor(async () => (await m4bUi()).panelOpenAttr, 5000, 'M4b：窄栏再开面板进入旧版');
  await shellDo(`document.querySelector('#versionList button[data-version-id="${vInteractive.version.id}"]').click()`);
  mu = await waitFor(async () => {
    const x = await m4bUi();
    return x.versionView && x.versionView.kind === 'revision' && x.snapshotTitle === interactiveTitle && x.historyLoadingHidden && !x.historyFrameHidden ? x : null;
  }, 12000, 'M4b：390 宽下旧版只读上下文仍可载入');
  ok(mu.scrollWidth <= mu.viewportWidth && mu.contextRect.left >= 0 && mu.contextRect.right <= mu.viewportWidth
      && mu.contextTitle === `第 ${vInteractive.version.number} 版` && mu.compareHidden === false && mu.backDisabled === false,
    'M4b：宿主 390 宽下旧版上下文条/按钮不横向溢出，版本入口与回当前仍可用', JSON.stringify({ width: mu.viewportWidth, scroll: mu.scrollWidth, ctx: mu.contextRect }));
  await shot('m4b-narrow-old.png');
  await shellDo("document.getElementById('versionBack').click()");
  await waitFor(async () => { const x = await m4bUi(); return !x.versionView && x.contextHidden && !x.artifactHidden; }, 8000, 'M4b：窄栏旧版返回当前');
  await pageCdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await waitFor(async () => {
    const x = await m4bUi();
    const wide = JSON.parse(await topEval('JSON.stringify({ w: window.innerWidth, fw: Math.round(document.querySelector("iframe[data-m2-frame]").getBoundingClientRect().width) })'));
    return wide.w === 1440 && wide.fw > 600 && x.viewportWidth === wide.fw ? x : null;
  }, 6000, 'M4b：恢复 1440 宽真实视口（壳帧回到与父布局一致的宽屏宽）');
  curShell = await shellState();
  ok(curShell.ready && curShell.revision === revNew && curShell.childText === '历史期间新修订标题'
      && versionsNow().currentId === vCurrentFinal.id,
    'M4b：窄栏/旧版/变化/不可用往返之后当前修订与版本线均未被改写', JSON.stringify({ rev: curShell.revision, currentVersion: versionsNow().currentId }));

  mu = await m4bUi();
  ok(JSON.stringify(mu.scriptErrors) === '[]', 'M4b：整轮真实浏览器版本线交互没有未处理的脚本错误', JSON.stringify(mu.scriptErrors));

  ok(apiClientErrors.length === 0, 'M3：整轮真浏览器点击没有未预期的 API 拒绝', JSON.stringify(apiClientErrors));
  console.log(`\n✅ 共享案台 M3 + M4a/M4b 只读历史与版本线真实 Chrome 验收通过（${passed} 项）`);
} catch (error) {
  try { console.error('DEBUG top: ' + JSON.stringify(await topState())); } catch { /* 已关 */ }
  try { console.error('DEBUG shell: ' + JSON.stringify(await shellState())); } catch { /* 已关 */ }
  try {
    const st = stateNow();
    console.error('DEBUG backend: ' + JSON.stringify({
      revision: st.artifact && st.artifact.revision, viewedRevision: st.artifact && st.artifact.viewedRevision,
      hasUpdate: st.artifact && st.artifact.hasUpdate, target: st.target, seq: st.seq, status: st.status,
      error: st.error, artifactUrl: st.artifactUrl,
    }));
  } catch { /* 已关 */ }
  throw error;
} finally {
  try { await closeChrome(); } catch { /* 忽略 */ }
  try { await stopBackend(); } catch { /* 忽略 */ }
  if (api) { try { await new Promise((resolveClose) => api.close(resolveClose)); } catch { /* 已关 */ } }
  try { rmSync(root, { recursive: true, force: true }); } catch { /* 已删 */ }
  try { rmSync(historyRoot, { recursive: true, force: true }); } catch { /* 已删 */ }
}
