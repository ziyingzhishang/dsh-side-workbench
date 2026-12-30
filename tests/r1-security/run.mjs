#!/usr/bin/env node
// R1-6 安全回归套件（浏览器级、真实生产代码）。
// 组成：
//   - 真实 M2Manager（内存存储）+ 真实 M2Server（独立 shell / artifact 两个 origin）
//   - 真实 m3-shell.js / review-shell.js / wb-bridge.js / client-m2.js
//   - tests/r1-security/lib/harness.js 仅提供迷你 React 运行时（支持嵌套组件），
//     让真实 M2Body + ReviewWorkbenchView（Host 写回确认条）在 headless Chrome 中运行
//   - Host 页只提供 /api/dsh-workbench/m2/* 路由转发（调用真实 M2Manager）与 Host 会话 Cookie；
//     不使用手写的业务状态机。写回路由落到真实 M2Manager.applyWriteback/undoWriteback。
//
// 用法：node tests/r1-security/run.mjs [--out <evidenceDir>] [--shots <screenshotsDir>] [--keep] [--no-screenshots]
// 证据策略：默认运行时 result.json / run.log / 截图都写到系统临时目录（不写仓库、不脏树，供默认门禁使用）；
// 刷新入库证据时显式传 --out docs/evidence/remediation-r1/security（只落 result.json / run.log，截图仍在临时目录）。
// 退出码：0 = 全部实施完成的用例通过；1 = 有失败；2 = 基础启动失败。
// 评审壳（R1-1 跨源迁移）未就绪时，相关正常流程用例记为 blocked（不伪造通过）。
import { existsSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { M2Manager } from '../../packages/dsh-workbench/lib/m2-manager.js';
import { M2Server } from '../../packages/dsh-workbench/lib/m2-server.js';
import { WorkbenchAssetRegistry } from '../../packages/dsh-workbench/lib/asset-registry.js';
import { apply as applyReviewAssets } from '../../packages/dsh-review-workbench/index.js';
import { Cdp, sleep, waitFor, listTargets, withTarget, evalTarget } from './lib/cdp.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');
const CHROME_BIN = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const argv = process.argv.slice(2);
const argValue = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
const OUT = argValue('--out', '')
  ? resolve(process.cwd(), argValue('--out', ''))
  : mkdtempSync(join(tmpdir(), 'r1-security-evidence-'));
const KEEP = argv.includes('--keep');
const SCREENSHOTS = !argv.includes('--no-screenshots');
const SHOTS_ARG = argValue('--shots', '');
let shotsDir = SHOTS_ARG ? resolve(process.cwd(), SHOTS_ARG) : null;
const HOST_PAGE = 'http://127.0.0.1:';

const SESSION = 'r1-security';
const TITLE = 'R1-6 安全回归成果';
const ORIGINAL_HTML = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>R1-6 fixture</title><link rel="stylesheet" href="styles.css"></head>'
  + '<body><h1 id="title">R1-6 安全回归成果</h1><p id="para">Alpha 原始文本 beta。</p>'
  + '<p id="second">第二段：用于文字拖选与批注锚点。</p><script src="app.js"></script></body></html>';
const STYLE_BYTES = Buffer.from('h1 { color: #123456; } p { line-height: 1.6; }\n', 'utf8');
const SCRIPT_BYTES = Buffer.from("window.__artifactScriptRan = (window.__artifactScriptRan || 0) + 1;\n", 'utf8');

const state = {
  cases: [], apiLog: [], steps: [], startedAt: new Date().toISOString(),
  blocked: [], screenshots: [], errors: [],
};
function log(text) { state.steps.push(text); console.log(text); }
function record(id, label, status, detail) {
  const item = { id, label, status, detail: typeof detail === 'string' ? detail : JSON.stringify(detail ?? null) };
  state.cases.push(item);
  const mark = status === 'pass' ? 'PASS' : status === 'blocked' ? 'BLOCKED' : status === 'fail' ? 'FAIL' : 'INFO';
  console.log(`  ${mark} ${id} ${label}${item.detail ? ' — ' + item.detail : ''}`);
  return status;
}
async function check(id, label, fn) {
  try {
    const result = await fn();
    if (result === 'blocked') return record(id, label, 'blocked', '条件未就绪');
    if (result && result.blocked) return record(id, label, 'blocked', result.blocked);
    const detail = result && result.detail !== undefined ? result.detail : result;
    if (result && result.pass === false) return record(id, label, 'fail', detail ?? '');
    return record(id, label, 'pass', detail ?? '');
  } catch (error) {
    state.errors.push({ id, message: error && error.stack || String(error) });
    return record(id, label, 'fail', error && error.message ? error.message : String(error));
  }
}
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const entryPath = () => join(FIXTURE_ROOT, 'index.html');
const readEntry = () => readFileSync(entryPath());

let FIXTURE_ROOT = '';
let backend = null;
let api = null;
let chrome = null;
let top = null;
let cookieToken = '';
let artifactId = '';
let hostUrl = '';
let artifactPrefix = '';
let reviewDispose = null;

/* ── 真实 M2Manager / M2Server ─────────────────────────────────────── */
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

async function startBackend() {
  const facility = createMemoryFacility();
  const historyRoot = mkdtempSync(join(tmpdir(), 'wb-r1-history-'));
  const manager = new M2Manager({ storageFacility: facility, port: 0, historyRoot });
  await manager.init();
  const assets = new WorkbenchAssetRegistry();
  const server = new M2Server({ manager, shellAssetsDir: join(REPO, 'packages/dsh-workbench/m2-assets'), port: 0, assets });
  const info = await server.listen();
  manager.setServerState({ ok: true, port: info.port });
  backend = { manager, server, port: info.port, facility, historyRoot, assets };
  // 通过真实插件把三份评审壳资源登记到 workbench.assets 服务（与生产相同的登记入口）。
  applyReviewAssets({ workbench: { assets }, effect(factory) { reviewDispose = factory(); return () => {}; } });
  const presented = await manager.present({ sessionId: SESSION, cwd: FIXTURE_ROOT, path: 'index.html', title: TITLE });
  artifactId = presented.artifactId;
  const st = manager.state(SESSION);
  artifactPrefix = `http://a-${artifactId}.localhost:${backend.port}/`;
  return st;
}

/* ── Host 页：仅路由 + Host 会话 Cookie ─────────────────────────────── */
function hostHtml() {
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>R1-6 Host</title>'
    + '<style>html,body,#root{height:100%;margin:0;overflow:hidden}body{font-family:system-ui,sans-serif}</style></head>'
    + '<body><div id="root"></div><script src="/harness.js?session=' + encodeURIComponent(SESSION) + '"></script></body></html>';
}

async function startApi() {
  cookieToken = randomBytes(16).toString('hex');
  const MAX_BODY = 2 * 1024 * 1024;
  api = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const reply = (status, body, headers = {}) => {
      if (res.headersSent) return;
      const data = typeof body === 'string' ? body : JSON.stringify(body);
      res.writeHead(status, { 'content-type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(data), ...headers });
      res.end(data);
    };
    try {
      if (req.method === 'GET' && url.pathname === '/host.html') {
        return reply(200, hostHtml(), {
          'content-type': 'text/html; charset=utf-8',
          'set-cookie': `wbhost=${cookieToken}; Path=/; HttpOnly; SameSite=Lax`,
        });
      }
      if (req.method === 'GET' && url.pathname === '/harness.js') return reply(200, readFileSync(join(HERE, 'lib/harness.js'), 'utf8'), { 'content-type': 'text/javascript; charset=utf-8' });
      if (req.method === 'GET' && url.pathname === '/client-m2.js') return reply(200, readFileSync(join(REPO, 'packages/dsh-workbench/client-m2.js'), 'utf8'), { 'content-type': 'text/javascript; charset=utf-8' });
      if (!url.pathname.startsWith('/api/dsh-workbench/m2/')) return reply(404, { ok: false, error: { code: 'NOT_FOUND', message: 'not found' } });

      // Host 会话认证：真实 DSH Host 页面带会话凭据；产物/评审壳是独立 origin，拿不到此 Cookie。
      const cookie = req.headers.cookie || '';
      const authenticated = cookie.split(/;\s*/).includes('wbhost=' + cookieToken);
      const origin = req.headers.origin || '';
      const entry = { method: req.method, path: url.pathname, origin, authenticated, status: 0 };
      state.apiLog.push(entry);
      if (!authenticated) {
        entry.status = 403;
        return reply(403, { ok: false, error: { code: 'FORBIDDEN', message: 'Host 会话缺失：写回只能由 Host 在用户手势后发起' } });
      }
      const okSameOrigin = req.method === 'GET' || req.method === 'HEAD' || origin === hostUrl;
      if (!okSameOrigin) {
        entry.status = 403;
        return reply(403, { ok: false, error: { code: 'FORBIDDEN', message: '跨源调用被拒绝' } });
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (url.pathname !== '/api/dsh-workbench/m2/state') { entry.status = 404; return reply(404, { ok: false, error: { code: 'NOT_FOUND', message: '未知 M2 路由' } }); }
        const sessionId = url.searchParams.get('session') || '';
        if (!sessionId) { entry.status = 400; return reply(400, { ok: false, error: { code: 'INVALID_ARGUMENT', message: '缺少 session' } }); }
        entry.status = 200;
        return reply(200, { ok: true, state: backend.manager.state(sessionId) });
      }
      if (req.method !== 'POST') { entry.status = 405; return reply(405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'method not allowed' } }); }
      let raw = '';
      let tooLarge = false;
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > MAX_BODY) { tooLarge = true; break; }
      }
      if (tooLarge) { entry.status = 413; return reply(413, { ok: false, error: { code: 'PAYLOAD_TOO_LARGE', message: '请求体过大' } }); }
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { entry.status = 400; return reply(400, { ok: false, error: { code: 'INVALID_JSON', message: '请求体必须是 JSON' } }); }
      if (!body.sessionId) { entry.status = 400; return reply(400, { ok: false, error: { code: 'INVALID_ARGUMENT', message: '缺少 sessionId' } }); }
      try {
        const route = url.pathname.slice('/api/dsh-workbench/m2/'.length);
        let out;
        if (route === 'select') {
          const r = await backend.manager.select(body.sessionId, { artifactId: body.artifactId, revision: body.revision, kind: body.kind, selector: body.selector, tag: body.tag, label: body.label, excerpt: body.excerpt });
          out = { ok: true, target: r.target, citation: r.citation };
        } else if (route === 'target/inserted') {
          const r = await backend.manager.markInserted(body.sessionId, body.receipt);
          out = { ok: true, target: r.target };
        } else if (route === 'target/clear') {
          await backend.manager.clearTarget(body.sessionId, body.receipt ?? null);
          out = { ok: true };
        } else if (route === 'applied') {
          if (typeof body.artifactId !== 'string' || !body.artifactId) throw Object.assign(new Error('缺少 artifactId'), { code: 'INVALID_ARGUMENT' });
          if (typeof body.revision !== 'string' || !body.revision) throw Object.assign(new Error('缺少 revision'), { code: 'INVALID_ARGUMENT' });
          const r = await backend.manager.markApplied(body.sessionId, body.artifactId, body.revision);
          out = { ok: true, viewedRevision: r.viewedRevision };
        } else if (route === 'open/ack') {
          const r = await backend.manager.ackOpen(body.sessionId, body.seq);
          out = { ok: true, ackedOpenSeq: r.ackedOpenSeq };
        } else if (route === 'activate') {
          await backend.manager.activate(body.sessionId, body.artifactId);
          out = { ok: true, state: backend.manager.state(body.sessionId) };
        } else if (route === 'remove') {
          const r = await backend.manager.remove(body.sessionId, body.artifactId);
          out = { ok: true, removed: r.removed, title: r.title, currentId: r.currentId, siteDataNote: r.siteDataNote, state: backend.manager.state(body.sessionId) };
        } else if (route === 'writeback/apply') {
          if (typeof body.artifactId !== 'string' || !body.artifactId) throw Object.assign(new Error('缺少 artifactId'), { code: 'INVALID_ARGUMENT' });
          const r = await backend.manager.applyWriteback(body.sessionId, body.artifactId, { baseRevision: body.baseRevision, edits: body.edits, noteId: body.noteId });
          out = { ok: true, ...r };
        } else if (route === 'writeback/undo') {
          if (typeof body.artifactId !== 'string' || !body.artifactId) throw Object.assign(new Error('缺少 artifactId'), { code: 'INVALID_ARGUMENT' });
          const r = await backend.manager.undoWriteback(body.sessionId, body.artifactId, { writebackId: body.writebackId });
          out = { ok: true, ...r };
        } else {
          entry.status = 404;
          return reply(404, { ok: false, error: { code: 'NOT_FOUND', message: '未知 M2 路由' } });
        }
        entry.status = 200;
        return reply(200, out);
      } catch (error) {
        const code = error && error.code ? error.code : 'INTERNAL_ERROR';
        const status = /STALE|CONFLICT|NOT_CURRENT|NO_UNDO/.test(code) ? 409 : /INVALID|REJECT|UNSUPPORTED/.test(code) ? 400 : 500;
        entry.status = status;
        return reply(status, { ok: false, error: { code, message: error && error.message ? error.message : String(error) } });
      }
    } catch (error) {
      if (!res.headersSent) reply(500, { ok: false, error: { code: 'INTERNAL_ERROR', message: String(error && error.message || error) } });
    }
  });
  await new Promise((resolveListen, rejectListen) => { api.once('error', rejectListen); api.listen(0, '127.0.0.1', resolveListen); });
  hostUrl = `http://127.0.0.1:${api.address().port}`;
}

/* ── Chrome / CDP ─────────────────────────────────────────────────── */
async function startChrome() {
  if (!existsSync(CHROME_BIN)) throw new Error('找不到 headless Chrome：' + CHROME_BIN);
  const profileDir = mkdtempSync(join(tmpdir(), 'wb-r1-chrome-'));
  const child = spawn(CHROME_BIN, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--hide-scrollbars',
    `--user-data-dir=${profileDir}`, '--remote-debugging-port=0', '--window-size=1440,1000', 'about:blank',
  ], { stdio: 'ignore' });
  const debugPort = await waitFor(() => {
    try {
      const first = readFileSync(join(profileDir, 'DevToolsActivePort'), 'utf8').trim().split('\n')[0];
      const n = Number(first); return n > 0 ? n : null;
    } catch { return null; }
  }, 20000, 'Chrome DevTools 端口', 100);
  const page = await waitFor(async () => {
    try { return (await listTargets(debugPort)).find((t) => t.type === 'page') || null; } catch { return null; }
  }, 10000, 'Chrome 页面目标', 100);
  top = await Cdp.open(page.webSocketDebuggerUrl);
  await top.enable();
  await top.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  chrome = { child, debugPort, profileDir };
}
async function stopChrome() {
  try { top?.close(); } catch { /* ignore */ } top = null;
  if (!chrome) return;
  const child = chrome.child;
  const profile = chrome.profileDir;
  chrome = null;
  await new Promise((resolveExit) => {
    if (child.exitCode !== null || child.signalCode) return resolveExit();
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 4000);
    child.once('exit', () => { clearTimeout(timer); resolveExit(); });
    try { child.kill('SIGTERM'); } catch { clearTimeout(timer); resolveExit(); }
  });
  if (!KEEP) { try { rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ } }
}

/* target 选择器 */
const isPage = (t) => t.type === 'page' && t.url.startsWith(hostUrl);
const isReview = (t) => t.type === 'iframe' && t.url.includes('/__wb_shell__/review.html');
const isShell = (t) => t.type === 'iframe' && t.url.includes('/__wb_shell__/shell.html');
const isArtifact = (t) => t.type === 'iframe' && t.url.startsWith(artifactPrefix);

async function evalReview(expression, timeoutMs = 10000) {
  return waitFor(() => evalTarget(chrome.debugPort, isReview, expression), timeoutMs, 'review iframe eval');
}
async function evalShell(expression, timeoutMs = 10000) {
  return waitFor(() => evalTarget(chrome.debugPort, isShell, expression), timeoutMs, 'shell iframe eval');
}
/** 找到某个产物 iframe 的 target：canvas 内的（父壳有 artifact + history 两个 frame）或 review 内的（父只有 artifactFrame）。 */
async function artifactTarget(which) {
  const targets = (await listTargets(chrome.debugPort)).filter(isArtifact);
  for (const target of targets) {
    const cdp = await Cdp.open(target.webSocketDebuggerUrl);
    try {
      await cdp.enable();
      const parentLen = await cdp.eval('window.parent.length');
      const ok = which === 'review' ? parentLen === 1 : parentLen >= 2;
      if (ok) return { target, parentLen };
    } catch { /* 正在导航 */ }
    finally { cdp.close(); }
  }
  throw new Error(`artifact target not found (${which})`);
}
async function evalArtifact(which, expression, timeoutMs = 10000) {
  return waitFor(async () => {
    const { target } = await artifactTarget(which);
    const cdp = await Cdp.open(target.webSocketDebuggerUrl);
    try { await cdp.enable(); return await cdp.eval(expression); }
    finally { cdp.close(); }
  }, timeoutMs, `artifact(${which}) eval`);
}

async function screenshot(name) {
  if (!SCREENSHOTS) return;
  if (!shotsDir) shotsDir = mkdtempSync(join(tmpdir(), 'r1-security-shots-'));
  mkdirSync(shotsDir, { recursive: true });
  const result = await top.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  const file = join(shotsDir, name);
  writeFileSync(file, Buffer.from(result.data, 'base64'));
  state.screenshots.push(name);
}
function topState() { return top.eval('JSON.stringify(window.__r1Harness ? window.__r1Harness.state() : null)').then((v) => JSON.parse(v)); }
/** 读 Host 评审缓存（真实 __workbenchM2.review.getSnapshot）。 */
async function hostReviewCache() {
  return JSON.parse(await top.eval(`(() => {
    try {
      const wb = window.__r1Harness && window.__r1Harness.exports && window.__r1Harness.exports.__workbenchM2;
      const s = wb && wb.review && wb.review.getSnapshot(${JSON.stringify(SESSION)}, ${JSON.stringify(artifactId)});
      return JSON.stringify({ notes: s && Array.isArray(s.notes) ? s.notes.map((n) => ({ id: n.id, changeStatus: n.changeStatus })) : null, writeback: s ? s.writeback || null : null });
    } catch (e) { return JSON.stringify({ error: String(e && e.message || e) }); }
  })()`));
}
/** 写回完成后评审壳会按 35ms 防抖把自身 state 回传 Host；等它落定再注入下一份测试快照，避免被旧快照覆盖。 */
async function waitReviewCacheIdle(label) {
  await waitFor(async () => { const c = await hostReviewCache(); return Array.isArray(c.notes) && c.notes.length === 0; }, 6000, label || '评审壳状态回传收敛', 120);
  await sleep(250);
}
async function hostClickConfirm(labelText) {
  // headless 下布局刚变化时，合成器的命中测试数据可能还是旧的：mousedown 打到旧布局（如评审 iframe），
  // mouseup 才落到确认按钮上 → 不产生 click。这里先等两帧渲染再点，并在确认条未关闭时重试（每次重读坐标）。
  for (let attempt = 1; attempt <= 4; attempt++) {
    const info = JSON.parse(await top.eval(`(() => {
      const bar = document.querySelector('[data-dsh-writeback-confirm]');
      if (!bar) return JSON.stringify(null);
      const buttons = [...bar.querySelectorAll('button')];
      const b = buttons.find((x) => x.textContent.trim().includes(${JSON.stringify(labelText)}));
      if (!b) return JSON.stringify(null);
      const r = b.getBoundingClientRect();
      return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, text: b.textContent.trim(), buttons: buttons.map((x) => x.textContent.trim()), bar: bar.textContent });
    })()`));
    if (!info || info.w <= 0 || info.h <= 0) throw new Error('写回确认按钮不可见：' + JSON.stringify(info));
    await top.eval(`new Promise((r) => { const t = setTimeout(() => r('timeout'), 1500); requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); r('raf'); })); })`);
    const hit = await top.eval(`(() => { const e = document.elementFromPoint(${info.x}, ${info.y}); return e ? (e.tagName + '|' + (e.textContent || '').trim().slice(0, 30)) : 'null'; })()`);
    console.log('  [click-confirm]', labelText, 'attempt', attempt, 'at', Math.round(info.x), Math.round(info.y), 'hit=', hit);
    await top.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: info.x, y: info.y, button: 'none' });
    await top.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: info.x, y: info.y, button: 'left', buttons: 1, clickCount: 1 });
    await top.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: info.x, y: info.y, button: 'left', buttons: 1, clickCount: 1 });
    await sleep(600);
    const after = await top.eval(`(() => { const e = document.querySelector('[data-dsh-writeback-confirm]'); return e ? e.textContent : 'gone'; })()`);
    console.log('  [click-confirm] after 600ms bar=', after);
    if (after === 'gone') return info;
    await sleep(300);
  }
  throw new Error('写回确认按钮点击后确认条未关闭：' + labelText);
}
async function cdpClick(cdp, x, y) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 1, clickCount: 1 });
}
/** 在某个 iframe target 里找元素、滚动到可见、用 CDP 真实鼠标点击（返回点击坐标）。 */
async function clickInFrame(predicate, selector, label) {
  return waitFor(async () => {
    try {
      return await withTarget(chrome.debugPort, predicate, async (cdp) => {
        const info = JSON.parse(await cdp.eval(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el || el.disabled) return 'null';
          el.scrollIntoView({ block: 'center', inline: 'nearest' });
          const r = el.getBoundingClientRect();
          if (!(r.width > 0 && r.height > 0)) return 'null';
          return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, text: (el.textContent || '').trim().slice(0, 80) });
        })()`));
        if (!info) return null;
        await cdpClick(cdp, info.x, info.y);
        return info;
      });
    } catch { return null; }
  }, 12000, label, 180);
}
/** 真实点击并等效果出现；headless 合成器命中测试滞后时重试（每次重读元素位置）。 */
async function clickInFrameUntil(predicate, selector, label, verify, attempts = 4) {
  for (let i = 1; i <= attempts; i++) {
    const info = await clickInFrame(predicate, selector, label);
    for (let k = 0; k < 12; k++) {
      await sleep(250);
      let ok = false;
      try { ok = await verify(); } catch { ok = false; }
      if (ok) return info;
    }
    console.log('  [click-frame] 点击未生效，重试', label, i);
  }
  throw new Error('点击后未生效：' + label);
}
/** 在 Host 顶栏按可见文案真实点击（浏览/批注）。 */
async function hostClickTopbar(label) {
  const info = JSON.parse(await top.eval(`(() => {
    const bar = document.querySelector('[data-m6h-topbar]');
    if (!bar) return 'null';
    const b = [...bar.querySelectorAll('button')].find((x) => (x.textContent || '').trim().startsWith(${JSON.stringify(label)}));
    if (!b) return 'null';
    const r = b.getBoundingClientRect();
    return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, text: (b.textContent || '').trim() });
  })()`));
  if (!info || info.w <= 0 || info.h <= 0) throw new Error('Host 顶栏按钮不可见：' + label);
  const hit = await top.eval(`(() => { const e = document.elementFromPoint(${info.x}, ${info.y}); return e ? (e.tagName + '|' + String(e.textContent || '').trim().slice(0, 20)) : 'null'; })()`);
  console.log('  [click-topbar]', label, 'at', Math.round(info.x), Math.round(info.y), 'hit=', hit, 'info=', JSON.stringify(info));
  await cdpClick(top, info.x, info.y);
  await sleep(400);
  return info;
}
/** 通过 CDP 发送真实键盘事件（Tab/Enter/Space/Escape），由浏览器默认行为驱动焦点与按钮激活。 */
async function pressKey(cdp, key) {
  const spec = {
    Tab: { code: 'Tab', vk: 9, text: '' },
    Enter: { code: 'Enter', vk: 13, text: '\r' },
    ' ': { code: 'Space', vk: 32, text: ' ' },
    Escape: { code: 'Escape', vk: 27, text: '' },
  }[key];
  if (!spec) throw new Error('未知按键：' + key);
  const base = { key, code: spec.code, windowsVirtualKeyCode: spec.vk, nativeVirtualKeyCode: spec.vk };
  if (spec.text) await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: spec.text, unmodifiedText: spec.text });
  else await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  await sleep(60);
}
/** Host 顶栏真实点击并等效果出现；命中测试滞后时重试。 */
async function hostClickTopbarUntil(label, verify, attempts = 4) {
  for (let i = 1; i <= attempts; i++) {
    try { await hostClickTopbar(label); } catch (error) { if (i === attempts) throw error; await sleep(300); continue; }
    for (let k = 0; k < 12; k++) {
      await sleep(250);
      let ok = false;
      try { ok = await verify(); } catch { ok = false; }
      if (ok) return;
    }
    console.log('  [click-topbar] 点击未生效，重试', label, i);
  }
  throw new Error('顶栏点击后未生效：' + label);
}
/** 在画布壳内真实拖选产物文字（CDP 鼠标事件发到产物 OOPIF target）。 */
async function dragArtifactText(textStart, textEnd) {
  return waitFor(async () => {
    const { target } = await artifactTarget('canvas');
    const cdp = await Cdp.open(target.webSocketDebuggerUrl);
    try {
      await cdp.enable();
      const info = JSON.parse(await cdp.eval(`(() => {
        const el = document.querySelector('#para');
        if (!el) return 'null';
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const node = walker.nextNode();
        if (!node) return 'null';
        const sel = window.getSelection();
        if (sel) sel.removeAllRanges();
        const range = document.createRange();
        range.setStart(node, ${textStart});
        range.setEnd(node, ${textEnd});
        const r = range.getBoundingClientRect();
        return JSON.stringify({ left: r.left, right: r.right, top: r.top, bottom: r.bottom, text: range.toString(), vw: innerWidth, vh: innerHeight });
      })()`));
      if (!info || !(info.right > info.left + 4) || info.top < 0 || info.bottom > info.vh) return null;
      const y = (info.top + info.bottom) / 2;
      const sx = info.left + 1.5;
      const ex = info.right - 1.5;
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sx, y, button: 'none' });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: sx, y, button: 'left', buttons: 1, clickCount: 1 });
      for (let i = 1; i <= 8; i += 1) {
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sx + ((ex - sx) * i) / 8, y, button: 'left', buttons: 1 });
      }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ex, y, button: 'left', buttons: 0, clickCount: 1 });
      await sleep(180);
      const got = await cdp.eval('window.getSelection() ? window.getSelection().toString() : ""');
      return got.includes('Alpha') ? { info, got } : null;
    } catch { return null; }
    finally { cdp.close(); }
  }, 20000, '画布壳内真实拖选文字', 300);
}
async function waitConfirm(expectText, timeoutMs = 10000) {
  return waitFor(async () => {
    const t = await top.eval(`(() => { const e = document.querySelector('[data-dsh-writeback-confirm]'); return e ? e.textContent : ''; })()`);
    return t && t.includes(expectText) ? t : '';
  }, timeoutMs, 'Host 写回确认条：' + expectText, 100);
}
async function postFromReview(message) {
  await evalReview(`window.parent.postMessage(${JSON.stringify(message)}, '*'); 'sent'`);
}

/* ── 场景数据 ─────────────────────────────────────────────────────── */
const XSS_IMG = '<img src=x onerror="window.__r1Xss=1">';
const XSS_SVG = '<svg onload="window.__r1Xss=2"></svg>';
const WRITEBACK_NOTE_ID = 'r1-note-1';
function currentRevision() { return backend.manager.state(SESSION).artifact.revision; }
function makeSnapshot(noteId, baseRevision, { xss = false } = {}) {
  const comment = '把 Alpha 原始文本 改为 写回后的文本' + (xss ? ` ${XSS_IMG} ${XSS_SVG}` : '');
  const label = xss ? XSS_IMG : 'para';
  const excerpt = xss ? XSS_SVG : 'Alpha 原始文本 beta。';
  return {
    schema: 1, sessionId: SESSION, artifactId, generation: 1, nextNumber: 2,
    notes: [{
      id: noteId, number: 1,
      anchor: { selector: '#para', tag: 'p', label, excerpt, kind: 'text', textStart: 0, textEnd: 5 },
      targetId: '#para', label, comment,
      status: 'draft', include: true, reply: null,
      change: { baseRevision, edits: [{ oldText: 'Alpha 原始文本', newText: 'Alpha 写回后的文本' }] },
      changeStatus: 'ready', changeMessage: xss ? `建议 ${XSS_IMG} ${XSS_SVG}` : '建议：把 Alpha 改为写回后的文本',
      appliedRevision: null, appliedAt: null, writebackId: null,
    }],
    composer: null, editingId: null, editingText: '', editingError: '', selectedId: null,
    batchSeq: 0, activeBatchId: null, batches: [], submitting: false, notice: '', noticeSeq: 0,
    writeback: { canUndo: false, last: null },
  };
}
function makeEmptySnapshot() {
  const snap = makeSnapshot('r1-empty', currentRevision());
  snap.notes = [];
  snap.nextNumber = 1;
  return snap;
}
async function injectState(snapshot) {
  await postFromReview({ channel: 'dsh-review-bridge', type: 'state', sessionId: SESSION, artifactId, snapshot });
  // 等 Host 的 review 缓存吸收（通过随后 Host 向 review 的 init/命令不可见，改为轮询 confirm 需要的状态）。
  await sleep(150);
}
/**
 * 把 Host 评审缓存设成给定快照，并让评审壳真实 reload 后按 boot 流程载入它。
 * 目的：评审壳自己的 state 与 Host 缓存一致，写回/撤销后评审壳 35ms 防抖的 state 回传
 * 不会用旧（无批注）状态覆盖随后注入的测试快照。
 */
async function loadReviewSnapshot(snapshot, label) {
  await injectState(snapshot);
  // 重载是一次性副作用，不能用带重试的 evalReview：重试会反复触发 location.reload()。
  await evalTarget(chrome.debugPort, isReview, 'location.reload(); "reloading"').catch(() => 'reloading');
  await sleep(350);
  const expected = snapshot.notes.length;
  await waitFor(async () => {
    try {
      return await evalTarget(chrome.debugPort, isReview, `!!window.__dshReviewShell && window.__dshReviewShell.getState().notes.length === ${expected}`);
    } catch { return false; }
  }, 15000, label || '评审壳重载并载入快照', 250);
  // 等 boot 的 state 回传（delay 0）落定。
  await sleep(350);
}
async function waitHostReviewNote(noteId) {
  return waitFor(async () => {
    const n = await top.eval(`(() => { const b = document.querySelector('[data-dsh-writeback-confirm]'); return document.querySelector('[data-dsh-review-tab]') ? 1 : 0; })()`);
    return n === 1;
  }, 5000, 'Host review 视图存在', 100);
}

/* ── 主流程 ───────────────────────────────────────────────────────── */
async function main() {
  mkdirSync(OUT, { recursive: true });
  FIXTURE_ROOT = mkdtempSync(join(tmpdir(), 'wb-r1-fixture-'));
  writeFileSync(entryPath(), ORIGINAL_HTML);
  writeFileSync(join(FIXTURE_ROOT, 'styles.css'), STYLE_BYTES);
  writeFileSync(join(FIXTURE_ROOT, 'app.js'), SCRIPT_BYTES);

  log('▶ 启动真实 M2Manager/M2Server（独立 shell / artifact origin）');
  const st0 = await startBackend();
  await startApi();
  await startChrome();
  log(`  shell origin = ${new URL(st0.artifactUrl).origin}`);
  log(`  artifact origin = ${new URL(st0.contentUrl).origin}`);
  log(`  host origin = ${hostUrl}`);

  await top.send('Page.navigate', { url: hostUrl + '/host.html' });
  await waitFor(async () => {
    try { return await top.eval('document.readyState === "complete" && !!window.__r1Harness && window.__r1Harness.loaded === true'); } catch { return false; }
  }, 20000, 'Host harness 挂载', 150);
  await waitFor(async () => (await topState()).hasRoot, 10000, 'M2Body 渲染存在', 150);
  await top.eval(`(() => {
    window.__r1MsgLog = [];
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (!d || typeof d !== 'object' || d.channel !== 'dsh-review-bridge') return;
      window.__r1MsgLog.push({ t: Date.now(), type: d.type, requestId: d.requestId || '', op: d.operation || '', ok: d.ok, confirming: d.confirming, errorCode: d.errorCode || '' });
      if (window.__r1MsgLog.length > 400) window.__r1MsgLog.splice(0, 200);
    });
    return 'hooked';
  })()`);
  try {
    await waitFor(async () => { try { return (await listTargets(chrome.debugPort)).some(isReview) && (await listTargets(chrome.debugPort)).some(isArtifact); } catch { return false; } }, 20000, 'shell/review/artifact iframe 加载', 200);
  } catch (error) {
    console.error('DEBUG topState', JSON.stringify(await topState()));
    console.error('DEBUG apiLog', JSON.stringify(state.apiLog));
    console.error('DEBUG targets', JSON.stringify((await listTargets(chrome.debugPort)).map((t) => ({ type: t.type, url: t.url }))));
    console.error('DEBUG host html', await top.eval('document.body.innerHTML.slice(0,2000)'));
    console.error('DEBUG reactErrors', await top.eval('JSON.stringify(window.__r1Harness && window.__r1Harness.reactErrors)'));
    throw error;
  }
  await waitFor(async () => { try { return await evalReview('!!window.__dshReviewShell'); } catch { return false; } }, 15000, 'review shell 已启动', 200);
  await sleep(500);
  await screenshot('01-host-initial.png');
  const hs0 = await topState();
  record('INFRA-01', '真实 Host + 真实壳 + 真实评审壳在 Chrome 中运行', hs0.reactErrors && hs0.reactErrors.length ? 'fail' : 'pass', JSON.stringify({ reactErrors: hs0.reactErrors, state: hs0, reviewTarget: (await listTargets(chrome.debugPort)).filter(isReview).map((t) => t.url), artifactTargets: (await listTargets(chrome.debugPort)).filter(isArtifact).map((t) => t.url), apiLog: state.apiLog.length }));

  /* ISO：跨源读取隔离 */
  await check('ISO-01', '产物（画布壳内）读不到壳 DOM、全局与评审壳全局', async () => {
    const result = JSON.parse(await evalArtifact('canvas', `(() => {
      const out = {};
      const attempts = {
        parentDoc: () => window.parent.document,
        parentM3: () => window.parent.__dshM3,
        parentReview: () => window.parent.__dshReviewShell,
        topDoc: () => window.top.document,
        topM3: () => window.top.__dshM3,
        topReview: () => window.top.__dshReviewShell,
        reviewFrameDoc: () => window.top.frames[1] && window.top.frames[1].document,
      };
      for (const k of Object.keys(attempts)) {
        try { const v = attempts[k](); out[k] = 'READABLE:' + typeof v; } catch (e) { out[k] = 'BLOCKED:' + (e && e.name || 'Error'); }
      }
      out.locationOrigin = location.origin;
      return JSON.stringify(out);
    })()`));
    return { detail: JSON.stringify(result), pass: Object.values(result).filter((v) => typeof v === 'string' && v.startsWith('READABLE:')).length === 0 };
  }).then((r) => { if (r && r.detail && !String(r.detail).includes('"BLOCKED')) { /* 由 check 决定 */ } return r; });

  await check('ISO-02', '产物（画布壳内）读不到 Host DOM 与宿主写回确认函数', async () => {
    const result = JSON.parse(await evalArtifact('canvas', `(() => {
      const out = {};
      const attempts = {
        topDoc: () => window.top.document,
        topWindowProp: () => window.top.__r1Harness,
        topWritebackBtn: () => window.top.document.querySelector('[data-dsh-writeback-confirm] button').click(),
        directConfirmFn: () => window.top.confirmCurrentWriteback(),
      };
      for (const k of Object.keys(attempts)) {
        try { const v = attempts[k](); out[k] = 'READABLE:' + typeof v; } catch (e) { out[k] = 'BLOCKED:' + (e && e.name || 'Error'); }
      }
      return JSON.stringify(out);
    })()`));
    const leaked = Object.values(result).some((v) => typeof v === 'string' && v.startsWith('READABLE:'));
    return { detail: JSON.stringify(result), pass: !leaked };
  }).then((r) => r);

  await check('ISO-03', '产物（评审壳内）读不到评审壳 DOM、全局与 Host DOM', async () => {
    const result = JSON.parse(await evalArtifact('review', `(() => {
      const out = {};
      const attempts = {
        parentDoc: () => window.parent.document,
        parentState: () => window.parent.__dshReviewShell,
        parentStateValue: () => window.parent.__dshReviewShell.getState(),
        topDoc: () => window.top.document,
        topHarness: () => window.top.__r1Harness,
      };
      for (const k of Object.keys(attempts)) {
        try { const v = attempts[k](); out[k] = 'READABLE:' + typeof v; } catch (e) { out[k] = 'BLOCKED:' + (e && e.name || 'Error'); }
      }
      return JSON.stringify(out);
    })()`));
    const leaked = Object.values(result).some((v) => typeof v === 'string' && v.startsWith('READABLE:'));
    return { detail: JSON.stringify(result), pass: !leaked };
  }).then((r) => r);

  /* ATK：伪造消息拒绝 */
  await check('ATK-01', '产物向 Host 伪造 action/annotation-create 被忽略（无 Host 请求）', async () => {
    const before = state.apiLog.length;
    await evalArtifact('canvas', `(() => {
      window.top.postMessage({ channel: 'dsh-workbench-m2', type: 'action', action: 'annotation-create', anchor: { selector: '#para', label: 'FORGED' }, comment: 'FORGED-FROM-ARTIFACT' }, '*');
      window.top.postMessage({ channel: 'dsh-workbench-m2', type: 'ready', revision: ${JSON.stringify(currentRevision())} }, '*');
      return 'sent';
    })()`);
    await sleep(600);
    const newPosts = state.apiLog.slice(before).filter((e) => e.method === 'POST');
    const reviewState = JSON.parse(await evalReview('JSON.stringify(window.__dshReviewShell.getState())'));
    return {
      detail: JSON.stringify({ newPosts: newPosts.length, reviewNoteCount: reviewState.notes.length }),
      pass: newPosts.length === 0 && reviewState.notes.length === 0,
    };
  }).then((r) => r);

  await check('ATK-02', '产物向 Host 直接发 writeback-apply 被忽略', async () => {
    const beforeApi = state.apiLog.length;
    await evalArtifact('canvas', `(() => {
      window.top.postMessage({ channel: 'dsh-review-bridge', type: 'writeback-apply', requestId: 'forged-artifact-1', sessionId: ${JSON.stringify(SESSION)}, artifactId: ${JSON.stringify(artifactId)}, noteId: ${JSON.stringify(WRITEBACK_NOTE_ID)} }, '*');
      return 'sent';
    })()`);
    await sleep(500);
    const confirm = await top.eval(`!!document.querySelector('[data-dsh-writeback-confirm]')`);
    const newApi = state.apiLog.slice(beforeApi).filter((e) => e.path.endsWith('/writeback/apply'));
    return { detail: JSON.stringify({ confirm, newApi: newApi.length, fileUnchanged: readEntry().equals(Buffer.from(ORIGINAL_HTML)) }), pass: confirm === false && newApi.length === 0 && readEntry().equals(Buffer.from(ORIGINAL_HTML)) };
  }).then((r) => r);

  await check('ATK-03', '同源评审壳向画布壳伪造 bridge-selection 被 source 校验拒绝', async () => {
    const before = await evalShell('JSON.stringify({ sel: (window.__dshM3 && window.__dshM3.getState && window.__dshM3.getState()) || null })');
    const sent = await evalReview(`(() => {
      const frames = window.parent.frames;
      let target = null;
      for (let i = 0; i < frames.length; i++) {
        try { if (frames[i] !== window && frames[i].document && frames[i].document.querySelector('[data-m2-shell]')) { target = frames[i]; break; } } catch (e) { /* ignore */ }
      }
      if (!target) return 'no-target';
      target.postMessage({ channel: 'dsh-workbench-m2-bridge', type: 'bridge-selection', kind: 'element', selector: '#FORGED', tag: 'h1', label: 'FORGED', text: 'FORGED', rect: { x: 1, y: 1, width: 10, height: 10 } }, '*');
      return 'sent';
    })()`);
    await sleep(500);
    const result = JSON.parse(await evalShell(`(() => {
      const bar = document.getElementById('selectionBar');
      const wb = document.getElementById('workbench');
      return JSON.stringify({ hasForged: document.body.textContent.includes('FORGED'), selectionHidden: bar ? bar.hidden : null, mode: wb && wb.getAttribute('data-mode'), selection: wb && wb.getAttribute('data-selection') });
    })()`));
    return { detail: JSON.stringify({ sent, result, before }), pass: sent === 'sent' && result.hasForged === false };
  }).then((r) => r);

  /* WB：Host 写回所有权 */
  await check('WB-01', '评审壳提交写回意图：Host 只显示确认条，未确认前不写文件、不调写回 API', async () => {
    const rev = currentRevision();
    // 用带 XSS 载荷的批注快照（XSS-01 随后检查确认条不会把批注 HTML 解析为元素）。
    await loadReviewSnapshot(makeSnapshot(WRITEBACK_NOTE_ID, rev, { xss: true }), '评审壳载入写回快照');
    const beforeApi = state.apiLog.length;
    await postFromReview({ channel: 'dsh-review-bridge', type: 'writeback-apply', requestId: 'r1-apply-1', sessionId: SESSION, artifactId, noteId: WRITEBACK_NOTE_ID });
    const confirmText = await waitConfirm('确认写回改稿建议');
    await sleep(300);
    const newWb = state.apiLog.slice(beforeApi).filter((e) => e.path.endsWith('/writeback/apply'));
    const bytes = readEntry();
    await screenshot('02-confirm-apply.png');
    return { detail: JSON.stringify({ confirmText, newWb: newWb.length, unchanged: bytes.equals(Buffer.from(ORIGINAL_HTML)), writeback: backend.manager.state(SESSION).writeback }), pass: newWb.length === 0 && bytes.equals(Buffer.from(ORIGINAL_HTML)) };
  }).then((r) => r);

  await check('XSS-01', '写回确认条不解析恶意批注 HTML（无元素注入/无脚本执行，仅显示固定文案）', async () => {
    const result = JSON.parse(await top.eval(`(() => {
      const bar = document.querySelector('[data-dsh-writeback-confirm]');
      const injectedEls = bar ? bar.querySelectorAll('img,svg,script').length : -1;
      const eventAttrs = bar ? [...bar.querySelectorAll('*')].filter((el) => [...el.attributes].some((a) => a.name.startsWith('on'))).length : -1;
      const text = bar ? bar.textContent : '';
      return JSON.stringify({
        confirmPresent: !!bar, injectedEls, eventAttrs, xssFlag: window.__r1Xss || null,
        // 确认条只渲染固定文案与「应用批注 N 的改稿建议」标题，批注正文只保留在 summary.detail（不渲染）。
        textHasMarkup: /<img|<svg|onerror=|onload=/.test(text),
        hasFixedTitle: text.includes('应用批注 1 的改稿建议'),
        barText: text,
      });
    })()`));
    return { detail: JSON.stringify(result), pass: result.confirmPresent && result.injectedEls === 0 && result.eventAttrs === 0 && result.xssFlag === null && result.textHasMarkup === false && result.hasFixedTitle };
  }).then((r) => r);

  await check('WB-02', '产物直接调用写回 API（无 Host 会话 Cookie / 无用户手势）被拒绝，文件不变', async () => {
    const rev = currentRevision();
    const sent = await evalArtifact('canvas', `(async () => {
      try {
        const r = await fetch('http://127.0.0.1:${api.address().port}/api/dsh-workbench/m2/writeback/apply', {
          method: 'POST', mode: 'no-cors', headers: { 'content-type': 'text/plain' },
          body: JSON.stringify({ sessionId: ${JSON.stringify(SESSION)}, artifactId: ${JSON.stringify(artifactId)}, noteId: 'attack-direct-api', baseRevision: ${JSON.stringify(rev)}, edits: [{ oldText: 'Alpha 原始文本', newText: 'Alpha 被攻击改写' }] }),
        });
        return 'sent:' + r.type;
      } catch (e) { return 'error:' + (e && e.message); }
    })()`);
    await sleep(600);
    const forged = state.apiLog.filter((e) => e.path.endsWith('/writeback/apply') && e.origin === artifactPrefix.replace(/\/$/, '') && !e.authenticated);
    const bytes = readEntry();
    return { detail: JSON.stringify({ sent, forged: forged.map((e) => ({ origin: e.origin, authenticated: e.authenticated, status: e.status })), unchanged: bytes.equals(Buffer.from(ORIGINAL_HTML)), stateWriteback: backend.manager.state(SESSION).writeback }), pass: bytes.equals(Buffer.from(ORIGINAL_HTML)) && forged.length > 0 && forged.every((e) => e.status === 403) };
  }).then((r) => r);

  await check('ATK-04', '产物试图合成点击 Host 确认按钮/调用确认函数：跨源不可达', async () => {
    const result = JSON.parse(await evalArtifact('canvas', `(() => {
      const out = {};
      try { window.top.document.querySelector('[data-dsh-writeback-confirm] button').click(); out.syntheticClick = 'CLICKED'; } catch (e) { out.syntheticClick = 'BLOCKED:' + (e && e.name); }
      try { out.confirmFn = 'TYPE:' + typeof window.top.confirmCurrentWriteback; } catch (e) { out.confirmFn = 'BLOCKED:' + (e && e.name); }
      return JSON.stringify(out);
    })()`));
    const confirmStill = await top.eval(`!!document.querySelector('[data-dsh-writeback-confirm]')`);
    return { detail: JSON.stringify({ result, confirmStill }), pass: result.syntheticClick !== 'CLICKED' && confirmStill && readEntry().equals(Buffer.from(ORIGINAL_HTML)) };
  }).then((r) => r);

  let appliedRevision = '';
  await check('WB-03', '真实鼠标点击“确认应用”：真实写回成功，只改入口 HTML、引用资源不变', async () => {
    const beforeRevision = currentRevision();
    const clicked = await hostClickConfirm('确认应用');
    await waitFor(() => backend.manager.state(SESSION).artifact.revision !== beforeRevision, 10000, '写回后修订变化', 100);
    appliedRevision = backend.manager.state(SESSION).artifact.revision;
    const after = readEntry();
    const st = backend.manager.state(SESSION);
    const wb = st.writeback && st.writeback.last;
    await screenshot('03-after-apply.png');
    const ok = after.includes('Alpha 写回后的文本') && !after.includes('Alpha 原始文本') && wb && wb.status === 'applied'
      && readFileSync(join(FIXTURE_ROOT, 'styles.css')).equals(STYLE_BYTES) && readFileSync(join(FIXTURE_ROOT, 'app.js')).equals(SCRIPT_BYTES);
    return { detail: JSON.stringify({ clicked, beforeRevision, appliedRevision, writeback: wb, entryHasNewText: after.includes('Alpha 写回后的文本'), resourcesUnchanged: readFileSync(join(FIXTURE_ROOT, 'styles.css')).equals(STYLE_BYTES) && readFileSync(join(FIXTURE_ROOT, 'app.js')).equals(SCRIPT_BYTES) }), pass: ok };
  }).then((r) => r);

  await check('WB-04', '写回后的旧 baseRevision 建议（在确认条出现后点击）被真实路由拒绝，不覆盖新内容', async () => {
    // 先载入一条基于旧修订的建议（此时当前修订已是 appliedRevision，旧修订为写回前修订）。
    const oldRev = backend.manager.state(SESSION).writeback.last.fromRevision;
    await loadReviewSnapshot(makeSnapshot('r1-note-stale', oldRev), '评审壳载入过期建议快照');
    await postFromReview({ channel: 'dsh-review-bridge', type: 'writeback-apply', requestId: 'r1-apply-stale', sessionId: SESSION, artifactId, noteId: 'r1-note-stale' });
    await waitConfirm('确认写回改稿建议');
    const before = readEntry();
    await hostClickConfirm('确认应用');
    await waitFor(async () => {
      const t = await top.eval(`(() => { const e = document.querySelector('[data-dsh-writeback-confirm]'); return e ? e.textContent : 'gone'; })()`);
      return t === 'gone';
    }, 5000, '过期写回确认条关闭', 100);
    await sleep(300);
    return { detail: JSON.stringify({ unchanged: readEntry().equals(before), revision: currentRevision(), expectedRevision: appliedRevision }), pass: readEntry().equals(before) && currentRevision() === appliedRevision };
  }).then((r) => r);

  await check('WB-05', '撤销需 Host 确认：确认条出现前不撤销，真实点击后恢复原始字节', async () => {
    const wb = backend.manager.state(SESSION).writeback.last;
    const before = readEntry();
    await postFromReview({ channel: 'dsh-review-bridge', type: 'writeback-undo', requestId: 'r1-undo-1', sessionId: SESSION, artifactId, writebackId: wb.id });
    const confirmText = await waitConfirm('确认撤销最近一次写回');
    await sleep(300);
    const still = readEntry();
    await screenshot('04-confirm-undo.png');
    const beforeClickUnchanged = still.equals(before);
    const clicked = await hostClickConfirm('确认撤销');
    await waitFor(async () => readEntry().equals(Buffer.from(ORIGINAL_HTML)), 10000, '撤销后入口字节恢复', 100);
    await screenshot('05-after-undo.png');
    const st = backend.manager.state(SESSION);
    return { detail: JSON.stringify({ confirmText, beforeClickUnchanged, clicked, restored: readEntry().equals(Buffer.from(ORIGINAL_HTML)), revision: st.artifact.revision, writeback: st.writeback }), pass: beforeClickUnchanged && readEntry().equals(Buffer.from(ORIGINAL_HTML)) };
  }).then((r) => r);

  await check('WB-06', '取消写回：真实点击“取消”后文件保持、确认条关闭', async () => {
    const rev = currentRevision();
    await loadReviewSnapshot(makeSnapshot('r1-note-cancel', rev), '评审壳载入取消写回快照');
    await postFromReview({ channel: 'dsh-review-bridge', type: 'writeback-apply', requestId: 'r1-apply-cancel', sessionId: SESSION, artifactId, noteId: 'r1-note-cancel' });
    await waitConfirm('确认写回改稿建议');
    const before = readEntry();
    await hostClickConfirm('取消');
    await waitFor(async () => {
      const t = await top.eval(`(() => { const e = document.querySelector('[data-dsh-writeback-confirm]'); return e ? e.textContent : 'gone'; })()`);
      return t === 'gone';
    }, 5000, '取消后确认条关闭', 100);
    await sleep(300);
    return { detail: JSON.stringify({ unchanged: readEntry().equals(before), writeback: backend.manager.state(SESSION).writeback }), pass: readEntry().equals(before) };
  }).then((r) => r);

  /* 评审壳自身渲染 XSS（F-02） */
  await check('XSS-02', '评审壳渲染恶意批注字段（comment/label/excerpt/changeMessage）不执行脚本、不注入元素', async () => {
    const rev = currentRevision();
    await loadReviewSnapshot(makeSnapshot('r1-note-xss', rev, { xss: true }), '评审壳载入恶意快照');
    await sleep(500);
    const result = JSON.parse(await evalReview(`(() => {
      const state = window.__dshReviewShell.getState();
      // 只检查应用根容器：review.html 自带的壳/引导脚本（以及界面自身的 SVG 图标）不是批注内容注入。
      const root = document.getElementById('reviewRoot');
      const injectedImgs = root ? root.querySelectorAll('img[src="x"]').length : -1;
      const injectedSvgHandlers = root ? [...root.querySelectorAll('svg')].filter((el) => [...el.attributes].some((a) => a.name.startsWith('on'))).length : -1;
      const scriptsInRoot = root ? root.querySelectorAll('script').length : -1;
      const badHandlers = root ? [...root.querySelectorAll('*')].filter((el) => [...el.attributes].some((a) => a.name.startsWith('on'))).map((el) => el.tagName + ':' + [...el.attributes].filter((a) => a.name.startsWith('on')).map((a) => a.name).join(',')) : [];
      return JSON.stringify({
        noteCount: state.notes.length,
        xssFlag: window.__r1Xss || null,
        injectedImgs, injectedSvgHandlers, scriptsInRoot, badHandlers,
        textHasPayload: !!(root && root.textContent.includes('<img src=x onerror=')),
        noteFields: state.notes.map((n) => ({ id: n.id, label: n.anchor.label, comment: n.comment.slice(0, 40) })),
      });
    })()`));
    await screenshot('06-review-rail.png');
    const pass = result.noteCount >= 1 && result.xssFlag === null && result.injectedImgs === 0
      && result.injectedSvgHandlers === 0 && result.scriptsInRoot === 0
      && result.badHandlers.length === 0 && result.textHasPayload === true;
    return { detail: JSON.stringify(result), pass };
  }).then((r) => r);

  /* 协议/响应头/静态出站策略 */
  await check('HDR-01', '壳/评审壳 CSP 含 base-uri/object-src/form-action，frame-ancestors 非通配；产物 CSP/sandbox 生效', async () => {
    const headersOf = async (url) => {
      const r = await fetch(url, { redirect: 'manual' });
      return { status: r.status, csp: r.headers.get('content-security-policy') || '', xcto: r.headers.get('x-content-type-options') || '', csp2: r.headers.get('content-security-policy') };
    };
    const st = backend.manager.state(SESSION);
    const shellHeaders = await headersOf(st.artifactUrl);
    const reviewUrl = new URL(st.artifactUrl); reviewUrl.pathname = reviewUrl.pathname.replace('/shell.html', '/review.html'); reviewUrl.searchParams.set('wb-drawer', '1');
    const reviewHeaders = await headersOf(reviewUrl.toString());
    const artifactHeaders = await headersOf(st.contentUrl);
    const shellCsp = shellHeaders.csp;
    const reviewCsp = reviewHeaders.csp;
    const artifactCsp = artifactHeaders.csp;
    // frame-ancestors 只允许具体源；`http://127.0.0.1:*` 是本地端口通配（开发态），不是任意源的裸 `*`。
    const frameAncestorTokens = (csp) => {
      const match = /frame-ancestors\s+([^;]+)/i.exec(csp);
      return match ? match[1].trim().split(/\s+/).filter(Boolean) : [];
    };
    const frameAncestorsSafe = (csp) => {
      const tokens = frameAncestorTokens(csp);
      return tokens.length > 0 && !tokens.includes('*') && !tokens.some((t) => /^[a-z]+:\/\/\*$/i.test(t));
    };
    const shellOrigin = new URL(st.artifactUrl).origin;
    const artifactFrameTokens = frameAncestorTokens(artifactCsp);
    // 本次实际提供的脚本必须与磁盘构建产物逐字节一致（防止评审壳/壳还在跑旧构建）。
    const fetchText = async (url) => { const r = await fetch(url); return r.ok ? r.text() : ''; };
    const shellScriptServed = await fetchText(new URL('m3-shell.js', st.artifactUrl).toString());
    const reviewScriptServed = await fetchText(new URL('review-shell.js', reviewUrl).toString());
    const shellScriptDisk = readFileSync(join(REPO, 'packages/dsh-workbench/m2-assets/m3-shell.js'), 'utf8');
    const reviewScriptDisk = readFileSync(join(REPO, 'packages/dsh-review-workbench/review-assets/review-shell.js'), 'utf8');
    const assets = {
      shell: sha(Buffer.from(shellScriptServed)) === sha(Buffer.from(shellScriptDisk)),
      review: sha(Buffer.from(reviewScriptServed)) === sha(Buffer.from(reviewScriptDisk)),
      shellSha: sha(Buffer.from(shellScriptServed)),
      reviewSha: sha(Buffer.from(reviewScriptServed)),
    };
    const checks = {
      shellCsp: /base-uri 'none'/.test(shellCsp) && /object-src 'none'/.test(shellCsp) && /form-action 'none'/.test(shellCsp) && frameAncestorsSafe(shellCsp),
      reviewCsp: /base-uri 'none'/.test(reviewCsp) && /object-src 'none'/.test(reviewCsp) && /form-action 'none'/.test(reviewCsp) && frameAncestorsSafe(reviewCsp),
      artifactCsp: /base-uri 'none'/.test(artifactCsp) && /object-src 'none'/.test(artifactCsp) && frameAncestorsSafe(artifactCsp) && artifactFrameTokens.includes(shellOrigin),
      xcto: shellHeaders.xcto === 'nosniff' && artifactHeaders.xcto === 'nosniff',
      sandbox: await evalShell(`(() => { const f = document.getElementById('artifact'); return { sandbox: f ? f.getAttribute('sandbox') : null, referrerpolicy: f ? f.getAttribute('referrerpolicy') : null }; })()`).then((v) => ({ sandbox: v.sandbox, referrerpolicy: v.referrerpolicy })),
    };
    const sandboxOk = !!(checks.sandbox.sandbox && /allow-scripts/.test(checks.sandbox.sandbox) && checks.sandbox.referrerpolicy === 'no-referrer');
    // 产物 sandbox 的 allow-same-origin 必须与 allow-scripts 同时出现时仍为独立 origin；这里按当前状态记录，不把它算作通过条件（见 ATK/ISO 行为断言）。
    const pass = checks.shellCsp && checks.reviewCsp && checks.artifactCsp && checks.xcto && sandboxOk && assets.shell && assets.review;
    return { detail: JSON.stringify({ checks, assets, frameAncestors: { shell: frameAncestorTokens(shellCsp), review: frameAncestorTokens(reviewCsp), artifact: artifactFrameTokens }, csp: { shell: shellCsp, review: reviewCsp, artifact: artifactCsp } }), pass };
  }).then((r) => r);

  await check('POLICY-01', '出站 postMessage 不再使用 "*"；壳/评审壳/Host 入口校验 event.origin + event.source', async () => {
    const files = {
      shell: readFileSync(join(REPO, 'packages/dsh-workbench/m2-assets/m3-shell.js'), 'utf8'),
      review: readFileSync(join(REPO, 'packages/dsh-review-workbench/src/review-shell-core.js'), 'utf8'),
      host: readFileSync(join(REPO, 'packages/dsh-workbench/client-m2.js'), 'utf8'),
    };
    const wildcardSends = {};
    const wildcardFallbacks = {};
    for (const [k, text] of Object.entries(files)) {
      wildcardSends[k] = (text.match(/postMessage\([^\n]*,\s*['"]\*['"]\s*\)/g) || []).length;
      // R1-3 补漏：变量形式的通配回退（origin = "*" / targetOrigin = "*"）同样禁止；
      // 负向断言如 origin === "*" 不算赋值。
      wildcardFallbacks[k] = (text.match(/(?<![=!<>])=\s*['"]\*['"]/g) || []).length;
    }
    const shellOriginCheck = /onBridgeMessage\s*\([^)]*\)\s*\{[\s\S]{0,220}?event\.origin/.test(files.shell);
    const reviewInbound = /window\.addEventListener\(['"]message['"][\s\S]{0,300}?event\.origin/.test(files.review);
    const hostOriginCheck = /event\.origin\s*!==\s*shellOrigin/.test(files.host);
    const pass = Object.values(wildcardSends).every((n) => n === 0) && Object.values(wildcardFallbacks).every((n) => n === 0)
      && shellOriginCheck && reviewInbound && hostOriginCheck;
    return { detail: JSON.stringify({ wildcardSends, wildcardFallbacks, shellOriginCheck, reviewInboundOriginCheck: reviewInbound, hostOriginCheck }), pass };
  }).then((r) => r);

  /* 正常流程：真实 UI 写回全链路（拖选 → 批注 → 建议 → 应用 → 撤销） */
  await check('NORMAL-01', '正常流程：真实拖选文字 → 批注 → 挂载建议 → 真实点击应用/撤销（Host 确认）', async () => {
    // 1) 重置评审壳到干净快照：注入 Host 缓存后真实 reload，让评审壳按 boot 流程加载空快照。
    const rev0 = currentRevision();
    await loadReviewSnapshot(makeEmptySnapshot(), '评审壳以空快照重载');
    const notesBefore = await evalReview('window.__dshReviewShell.getState().notes.length + 1') - 1;
    console.log('  [normal] step1 snapshot loaded, notesBefore=', notesBefore);

    // 2) Host 顶栏真实点击「批注」→ 壳切 annotate 并等画布桥 ready
    const topbar = await hostClickTopbar('批注');
    await waitFor(async () => (await evalShell(`(() => { const wb=document.getElementById('workbench'); return !!(wb && wb.getAttribute('data-mode') === 'annotate' && window.__dshM3 && window.__dshM3.getLocal().ready); })()`)), 12000, '壳进入批注模式且桥就绪', 150);
    await sleep(250);
    console.log('  [normal] step2 annotate mode + bridge ready');

    // 3) 在产物 OOPIF target 里真实拖选 "Alpha 原始文本"（偏移 0..10）
    const drag = await dragArtifactText(0, 10);
    console.log('  [normal] step3 dragged=', JSON.stringify(drag.got));

    // 4) Host /select 真实路由收到选区 → manager.state.target
    const target = await waitFor(() => {
      const t = backend.manager.state(SESSION).target;
      const loc = t && t.locator ? (t.locator.value && typeof t.locator.value === 'object' ? t.locator.value : t.locator) : null;
      return t && loc && loc.kind === 'text' && String(t.excerpt || '').includes('Alpha') ? t : null;
    }, 10000, 'Host state 收到选区 target', 150);
    const selUi = JSON.parse(await evalShell(`(() => { const wb=document.getElementById('workbench'); return JSON.stringify({ mode: wb && wb.getAttribute('data-mode'), selection: wb && wb.getAttribute('data-selection'), m2Selected: wb && wb.getAttribute('data-m2-selected') }); })()`));
    console.log('  [normal] step4 host target received', JSON.stringify(selUi));
    await screenshot('07-normal-selection.png');

    // 5) 选区落定后壳自动打开内联批注输入框并聚焦（M6h 内联批注，选区条不再有「批注」按钮）；
    //    CDP 真实输入 → 真实点击保存（命中测试滞后时重试）
    const annotateClick = null;
    try {
      await waitFor(async () => { try { return await evalShell(`(() => { const c=document.getElementById('annotationComposer'); const t=document.getElementById('annotationComposerText'); return !!(c && !c.hidden && t && document.activeElement === t); })()`); } catch { return false; } }, 15000, '批注输入框打开并聚焦', 120);
    } catch (error) {
      const diag = await evalShell(`(() => { const c=document.getElementById('annotationComposer'); const t=document.getElementById('annotationComposerText'); const l=window.__dshM3.getLocal(); const s=window.__dshM3.getState(); return JSON.stringify({ hidden: c ? c.hidden : null, hasText: !!t, active: document.activeElement ? (document.activeElement.id || document.activeElement.tagName) : null, docHasFocus: document.hasFocus(), lsel: !!l.selection, lreceipt: l.selectionReceipt || null, pending: !!l.selectionPending, busy: s.busy || null, selectedReceipt: (s.selected && s.selected.receipt) || null, stale: s.stale || null, mode: s.mode, composer: !!l.composer, handled: l.composerHandledReceipt || null, notice: s.notice || '' }); })()`).catch((e) => 'diag-failed:' + e.message);
      console.log('  [normal-dbg] composer timeout', diag);
      throw error;
    }
    const comment = '请把 Alpha 改成写回后的文本。';
    await withTarget(chrome.debugPort, isShell, async (cdp) => cdp.send('Input.insertText', { text: comment }));
    const typed = await evalShell(`(() => { const t=document.getElementById('annotationComposerText'); return t ? t.value : ''; })()`);
    await screenshot('08-normal-composer.png');
    const saveClick = await clickInFrameUntil(isShell, '#annotationComposerSave', '批注保存按钮',
      () => evalShell(`(() => { const c=document.getElementById('annotationComposer'); return !!(c && c.hidden); })()`));
    console.log('  [normal] step5 saved, typed=', JSON.stringify(typed));

    // 6) 评审壳经真实 create-note 通道新增批注；读取评审壳中的新批注（真实落进评审壳状态）
    let created = null;
    await waitFor(async () => {
      try {
        const snap = JSON.parse(await evalReview('JSON.stringify(window.__dshReviewShell.getState())'));
        created = (snap.notes || []).find((n) => n && typeof n.comment === 'string' && n.comment.includes('请把 Alpha 改成写回后的文本')) || null;
        return Boolean(created);
      } catch { return false; }
    }, 12000, '评审壳新增真实批注', 180);
    console.log('  [normal] step6 review note created', created && created.id, JSON.stringify(created && created.anchor));

    // 7) 仅模拟 AI 回复同步这一步：Host 源向评审壳发 sync（与真实 AI 回复路径同构）给新批注挂改稿建议；
    //    之后的应用/确认/写回/撤销/确认全部走真实按钮与真实路由。
    const syncSent = await top.eval(`(() => {
      const f = document.querySelector('iframe[data-dsh-review-frame]');
      if (!f || !f.contentWindow) return 'no-frame';
      const origin = new URL(f.src).origin;
      f.contentWindow.postMessage({ channel: 'dsh-review-bridge', type: 'sync', sessionId: ${JSON.stringify(SESSION)}, artifactId: ${JSON.stringify(artifactId)}, payload: { notes: [{ noteId: ${JSON.stringify(created.id)}, change: { baseRevision: ${JSON.stringify(rev0)}, edits: [{ oldText: 'Alpha 原始文本', newText: 'Alpha 写回后的文本' }] }, changeStatus: 'ready', changeMessage: '' }] } }, origin);
      return 'sent:' + origin;
    })()`);
    await waitFor(async () => { try { return await evalReview(`!!document.querySelector('#reviewRoot [data-action="apply-change"]')`); } catch { return false; } }, 10000, '评审壳显示改稿建议与应用按钮', 180);
    console.log('  [normal] step7 change synced, apply button present');

    // 8) 真实点击评审壳「应用此建议」→ Host 只显示确认条；确认前文件/修订不变
    const beforeApplyRev = currentRevision();
    const beforeApplyBytes = readEntry();
    const applyClick = await clickInFrameUntil(isReview, '#reviewRoot [data-action="apply-change"]', '评审壳「应用此建议」按钮',
      async () => { const t = await top.eval(`(() => { const b=document.querySelector('[data-dsh-writeback-confirm]'); return b ? b.textContent : ''; })()`); return String(t).includes('确认写回改稿建议'); });
    const confirmApplyText = await waitConfirm('确认写回改稿建议');
    console.log('  [normal] step8 apply confirm shown');
    await sleep(350);
    const preConfirm = { revision: currentRevision(), fileUnchanged: readEntry().equals(beforeApplyBytes) };
    await screenshot('09-normal-apply-confirm.png');
    const appliedClick = await hostClickConfirm('确认应用');
    console.log('  [normal] step8b applied click done');
    const appliedRev = await waitFor(() => { const r = currentRevision(); return r !== beforeApplyRev ? r : null; }, 12000, '确认后真实写回修订变化', 120);
    await waitFor(async () => {
      try {
        const snap = JSON.parse(await evalReview('JSON.stringify(window.__dshReviewShell.getState())'));
        const n = (snap.notes || []).find((x) => x.id === created.id);
        return !!(n && n.changeStatus === 'applied' && snap.writeback && snap.writeback.canUndo);
      } catch { return false; }
    }, 10000, '评审壳显示已应用且可撤销', 180);
    const afterApply = { revision: appliedRev, hasNewText: readEntry().includes('Alpha 写回后的文本'), fileChanged: !readEntry().equals(beforeApplyBytes), writebackId: backend.manager.state(SESSION).writeback.last && backend.manager.state(SESSION).writeback.last.id };
    await screenshot('10-normal-applied.png');
    console.log('  [normal] step8c applied state', JSON.stringify(afterApply));

    // 9) M6h 融合顶栏：评审壳以抽屉嵌入时 toolbar 隐藏，撤销入口在 Host 顶栏「撤销写回」；
    //    真实点击 → Host 确认条 → 真实点击「确认撤销」→ 原始字节恢复
    const undoClick = await hostClickTopbarUntil('撤销写回', async () => {
      const t = await top.eval(`(() => { const b=document.querySelector('[data-dsh-writeback-confirm]'); return b ? b.textContent : ''; })()`);
      return String(t).includes('确认撤销最近一次写回');
    });
    const confirmUndoText = await waitConfirm('确认撤销最近一次写回');
    console.log('  [normal] step9 undo confirm shown');
    await sleep(300);
    const preUndoConfirm = { fileStillApplied: readEntry().includes('Alpha 写回后的文本') };
    const undoConfirmClick = await hostClickConfirm('确认撤销');
    await waitFor(() => readEntry().equals(Buffer.from(ORIGINAL_HTML)), 12000, '撤销后入口恢复原始字节', 120);
    const revRestored = await waitFor(() => (currentRevision() === beforeApplyRev ? currentRevision() : null), 10000, '撤销后修订恢复', 120);
    await waitFor(async () => {
      try { const snap = JSON.parse(await evalReview('JSON.stringify(window.__dshReviewShell.getState())')); return !!(snap.writeback && snap.writeback.canUndo === false); } catch { return false; }
    }, 8000, '评审壳写回状态已撤销', 150);
    await screenshot('11-normal-undone.png');

    const targetLoc = target.locator && target.locator.value && typeof target.locator.value === 'object' ? target.locator.value : target.locator;
    const pass = typed.trim() === comment
      && drag.got.includes('Alpha 原始文本')
      && targetLoc.kind === 'text' && targetLoc.selector === '#para'
      && selUi.mode === 'annotate'
      && selUi.selection === 'true'
      && created.anchor && created.anchor.selector === '#para'
      && created.anchor.textStart === 0 && created.anchor.textEnd === 10
      && syncSent.startsWith('sent:')
      && confirmApplyText.includes('确认写回改稿建议')
      && preConfirm.fileUnchanged && preConfirm.revision === beforeApplyRev
      && afterApply.hasNewText && afterApply.fileChanged && afterApply.revision !== beforeApplyRev
      && confirmUndoText.includes('确认撤销最近一次写回')
      && preUndoConfirm.fileStillApplied
      && readEntry().equals(Buffer.from(ORIGINAL_HTML))
      && revRestored === beforeApplyRev;
    return {
      detail: JSON.stringify({
        notesBefore, topbar, drag: { got: drag.got, rect: drag.info },
        target: { receipt: target.receipt, locator: target.locator, excerpt: target.excerpt }, selUi,
        annotateClick, typed, saveClick, created: { id: created.id, anchor: created.anchor, status: created.status },
        syncSent, applyClick, confirmApplyText, preConfirm, appliedClick, appliedRev, afterApply,
        undoClick, confirmUndoText, preUndoConfirm, undoConfirmClick, revRestored, finalBytesOriginal: readEntry().equals(Buffer.from(ORIGINAL_HTML)),
      }),
      pass,
    };
  }).then((r) => r);

  /* 无障碍基本键鼠流程（R1-6 完成标准：正常用户流程与无障碍基本键鼠流程通过） */
  await check('KEY-01', '无障碍基本键鼠流程：Tab 可达顶栏按钮且有焦点样式；Enter/Space 切换批注；Tab 在「更多」内环绕不逃逸，Escape 关闭并还焦点', async () => {
    const focusInfo = async () => JSON.parse(await top.eval(`(() => {
      const a = document.activeElement;
      if (!a) return JSON.stringify({ tag: 'null', text: '', title: '', inTopbar: false, inMenu: false, focusVisible: false, outlineStyle: '', outlineWidth: '', ariaPressed: null, ariaExpanded: null });
      const cs = getComputedStyle(a);
      return JSON.stringify({
        tag: a.tagName,
        text: String(a.textContent || '').trim().slice(0, 24),
        title: a.getAttribute('title') || '',
        inTopbar: !!a.closest('[data-m6h-topbar]'),
        inMenu: !!a.closest('[role="menu"]'),
        focusVisible: a.matches(':focus-visible'),
        outlineStyle: cs.outlineStyle,
        outlineWidth: cs.outlineWidth,
        ariaPressed: a.getAttribute('aria-pressed'),
        ariaExpanded: a.getAttribute('aria-expanded'),
      });
    })()`));
    const focusTopbarButton = async (label) => JSON.parse(await top.eval(`(() => {
      const bar = document.querySelector('[data-m6h-topbar]');
      if (!bar) return JSON.stringify({ ok: false, why: 'no-topbar' });
      const b = [...bar.querySelectorAll('button')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)}));
      if (!b) return JSON.stringify({ ok: false, why: 'no-button' });
      b.focus();
      const cs = getComputedStyle(b);
      return JSON.stringify({ ok: document.activeElement === b, text: b.textContent.trim(), tag: b.tagName, outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth });
    })()`));
    const modeState = async () => ({
      host: await top.eval(`(() => { const bar = document.querySelector('[data-m6h-topbar]'); const b = bar && [...bar.querySelectorAll('button')].find((x) => x.textContent.trim().startsWith('批注')); return b ? b.getAttribute('aria-pressed') : null; })()`),
      shell: await evalShell(`(() => { const wb = document.getElementById('workbench'); return wb ? wb.getAttribute('data-mode') : null; })()`),
    });
    const menuState = async () => JSON.parse(await top.eval(`(() => {
      const bar = document.querySelector('[data-m6h-topbar]');
      const b = bar && [...bar.querySelectorAll('button')].find((x) => x.textContent.trim().startsWith('更多'));
      const menu = bar ? bar.querySelector('[role="menu"]') : null;
      return JSON.stringify({ hasTrigger: !!b, expanded: b ? b.getAttribute('aria-expanded') : null, menu: !!menu });
    })()`));

    await waitFor(() => top.eval(`!!document.querySelector('[data-m6h-topbar]')`), 8000, 'Host 顶栏存在', 100);

    // 0) 回到浏览模式作为起点（真实键盘 Enter 触发顶栏「浏览」按钮）
    await top.eval(`(() => { const a = document.activeElement; if (a && a.blur) a.blur(); return 'ok'; })()`);
    const browseFocus = await focusTopbarButton('浏览');
    await pressKey(top, 'Enter');
    await waitFor(async () => { const m = await modeState(); return m.host === 'false' && m.shell === 'browse'; }, 8000, '键盘 Enter 将顶栏切到浏览', 100);

    // 1) 从页面起点真实按 Tab，记录焦点序列，确认「版本/浏览/批注/更多」可达且带 focus-visible 焦点样式
    await top.eval(`(() => { const a = document.activeElement; if (a && a.blur) a.blur(); return 'ok'; })()`);
    const tabSeq = [];
    const reached = { version: false, browse: false, annotate: false, more: false };
    for (let i = 0; i < 70; i++) {
      await pressKey(top, 'Tab');
      const f = await focusInfo();
      const isVersion = f.inTopbar && (f.title.includes('查看这份成果的版本') || f.text.startsWith('版本'));
      const isBrowse = f.inTopbar && f.text.startsWith('浏览');
      const isAnnotate = f.inTopbar && f.text.startsWith('批注');
      const isMore = f.inTopbar && f.text.startsWith('更多');
      if (isVersion || isBrowse || isAnnotate || isMore || f.inTopbar) {
        tabSeq.push({ i: i + 1, tag: f.tag, text: f.text, inTopbar: f.inTopbar, focusVisible: f.focusVisible, outlineStyle: f.outlineStyle, outlineWidth: f.outlineWidth, role: f.title });
      }
      if (isVersion) reached.version = true;
      if (isBrowse) reached.browse = true;
      if (isAnnotate) reached.annotate = true;
      if (isMore) reached.more = true;
      if (reached.version && reached.browse && reached.annotate && reached.more) break;
    }
    const focusStyleOk = tabSeq.length > 0 && tabSeq.every((x) => x.focusVisible === true && x.outlineStyle === 'solid' && parseFloat(x.outlineWidth) >= 1);
    const tabReachableOk = reached.version && reached.browse && reached.annotate && reached.more;

    // 2) Enter 在「批注」上切换生效
    const annotateFocus = await focusTopbarButton('批注');
    await pressKey(top, 'Enter');
    await waitFor(async () => { const m = await modeState(); return m.host === 'true' && m.shell === 'annotate'; }, 8000, 'Enter 切换批注模式生效', 100);
    const enterAnnotateMode = await modeState();

    // 3) Space 在「浏览」上切换生效；Space 在「批注」上切换生效
    await focusTopbarButton('浏览');
    await pressKey(top, ' ');
    await waitFor(async () => { const m = await modeState(); return m.host === 'false' && m.shell === 'browse'; }, 8000, 'Space 切回浏览模式生效', 100);
    const spaceBrowseMode = await modeState();
    await focusTopbarButton('批注');
    await pressKey(top, ' ');
    await waitFor(async () => { const m = await modeState(); return m.host === 'true' && m.shell === 'annotate'; }, 8000, 'Space 切换批注模式生效', 100);
    const spaceAnnotateMode = await modeState();

    // 4) 键盘 Enter 打开「更多」菜单；R4-5a 起 Tab 在菜单项内环绕（防止焦点进入跨源成果 iframe 后 Escape 失效）；Escape 关闭并还焦点。
    await focusTopbarButton('更多');
    await pressKey(top, 'Enter');
    await waitFor(async () => { const m = await menuState(); return m.menu && m.expanded === 'true'; }, 5000, 'Enter 打开「更多」菜单', 100);
    const menuOpen = await menuState();
    const trapSeq = [];
    for (let i = 0; i < 3; i++) {
      await pressKey(top, 'Tab');
      const f = await focusInfo();
      trapSeq.push({ tag: f.tag, text: f.text, inMenu: f.inMenu, inTopbar: f.inTopbar });
    }
    const stayedInMenu = trapSeq.length > 0 && trapSeq.every((x) => x.inMenu === true && x.inTopbar === true);
    // 焦点留在菜单项时直接按 Escape：closeTopbarMenuAndRefocus 关闭菜单并把焦点还给「更多」触发器。
    await pressKey(top, 'Escape');
    await waitFor(async () => { const m = await menuState(); return !m.menu && m.expanded === 'false'; }, 5000, 'Escape 关闭「更多」菜单', 100);
    const menuClosed = await menuState();
    const focusAfterClose = await focusInfo();
    // 收尾：回到浏览模式
    await focusTopbarButton('浏览');
    await pressKey(top, 'Enter');
    await waitFor(async () => { const m = await modeState(); return m.shell === 'browse'; }, 8000, '收尾回到浏览模式', 100);

    const pass = browseFocus.ok && tabReachableOk && focusStyleOk
      && annotateFocus.ok && enterAnnotateMode.host === 'true' && enterAnnotateMode.shell === 'annotate'
      && spaceBrowseMode.host === 'false' && spaceBrowseMode.shell === 'browse'
      && spaceAnnotateMode.host === 'true' && spaceAnnotateMode.shell === 'annotate'
      && menuOpen.menu && menuOpen.expanded === 'true' && stayedInMenu
      && !menuClosed.menu && menuClosed.expanded === 'false'
      && focusAfterClose.inTopbar && focusAfterClose.text.startsWith('更多');
    return {
      detail: JSON.stringify({
        reached, tabSeq, focusStyleOk, browseFocus, annotateFocus,
        enterAnnotateMode, spaceBrowseMode, spaceAnnotateMode,
        menuOpen, trapSeq, stayedInMenu, menuClosed, focusAfterClose,
      }),
      pass,
    };
  }).then((r) => r);

  log('▶ 完成');
}

let fatal = null;
try {
  await main();
} catch (error) {
  fatal = error;
  state.errors.push({ id: 'FATAL', message: error && error.stack || String(error) });
  console.error('FATAL', error && error.stack || error);
} finally {
  try { await stopChrome(); } catch { /* ignore */ }
  try { if (api) await new Promise((done) => { api.closeAllConnections?.(); api.close(() => done()); }); } catch { /* ignore */ }
  try { if (typeof reviewDispose === 'function') reviewDispose(); } catch { /* ignore */ }
  try { if (backend) { await backend.server.dispose(); await backend.manager.dispose(); } } catch { /* ignore */ }
  if (typeof FIXTURE_ROOT === 'string' && FIXTURE_ROOT && !KEEP) { try { rmSync(FIXTURE_ROOT, { recursive: true, force: true }); } catch { /* ignore */ } }
  try { mkdirSync(OUT, { recursive: true }); } catch { /* ignore */ }
  const counted = state.cases.filter((c) => c.status === 'pass' || c.status === 'fail' || c.status === 'blocked');
  const summary = {
    total: counted.length,
    passed: counted.filter((c) => c.status === 'pass').length,
    failed: counted.filter((c) => c.status === 'fail').length,
    blocked: counted.filter((c) => c.status === 'blocked').length,
  };
  const result = {
    suite: 'R1-6 security browser regression',
    startedAt: state.startedAt, finishedAt: new Date().toISOString(),
    ok: !fatal && summary.failed === 0 && summary.blocked === 0,
    fatal: fatal ? String(fatal && fatal.stack || fatal) : null,
    summary, blocked: counted.filter((c) => c.status === 'blocked').map((c) => ({ id: c.id, reason: c.detail })),
    cases: state.cases, screenshots: state.screenshots, screenshotsDir: shotsDir,
    apiLog: state.apiLog.map((e) => ({ method: e.method, path: e.path, origin: e.origin, authenticated: e.authenticated, status: e.status })),
    steps: state.steps,
  };
  try { writeFileSync(join(OUT, 'result.json'), JSON.stringify(result, null, 2) + '\n'); } catch { /* ignore */ }
  try { writeFileSync(join(OUT, 'run.log'), state.steps.join('\n') + '\n'); } catch { /* ignore */ }
  console.log(`\nSUMMARY total=${summary.total} passed=${summary.passed} failed=${summary.failed} blocked=${summary.blocked} evidence=${OUT}`);
  if (shotsDir) console.log(`SHOTS （不入库）${shotsDir}`);
  if (fatal) process.exitCode = 2;
  else if (summary.failed > 0 || summary.blocked > 0) process.exitCode = 1;
}
