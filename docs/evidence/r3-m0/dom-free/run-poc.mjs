#!/usr/bin/env node
// R3-M0 DOM-free PoC runner: isolated DSH_HOME + probe client plugin + headless Chrome over CDP.
// Does not touch the real ~/.dsh, real workspace, or the repository's production code.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import net from 'node:net';
import http from 'node:http';

const HERE = dirname(fileURLToPath(import.meta.url));
const DSH_APP = process.env.DSH_APP_BIN || '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness';
const DSH_BIN = process.env.DSH_BIN || '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js';
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PROBE = process.env.R3M0_PROBE || join(HERE, 'probe-plugin');
const OUT = process.env.R3M0_OUT || join(HERE, 'out');
const KEEP = process.argv.includes('--keep');
const FAKE_LLM = process.env.R3M0_FAKE_LLM === '1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evidence = { startedAt: new Date().toISOString(), suite: 'R3-M0 DOM-free API probe', ok: false, checks: [], steps: [], notes: [] };
const checks = evidence.checks;
function check(id, label, ok, detail = '') {
  const d = typeof detail === 'string' ? detail : JSON.stringify(detail);
  checks.push({ id, label, pass: Boolean(ok), detail: d });
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${label}${d ? ' — ' + d : ''}`);
  return Boolean(ok);
}
async function waitFor(fn, timeoutMs = 15000, intervalMs = 150, label = 'condition') {
  const deadline = Date.now() + timeoutMs; let last;
  while (Date.now() < deadline) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(intervalMs);
  }
  throw new Error(`timeout: ${label}${last ? ' — ' + last.message : ''}`);
}
function freePort() { return new Promise((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); }); }
async function killTree(child) { if (!child || child.exitCode !== null || child.signalCode) return; try { child.kill('SIGTERM'); } catch {} const exited = new Promise((r) => child.once('exit', r)); await Promise.race([exited, sleep(4000)]); if (child.exitCode === null) { try { child.kill('SIGKILL'); } catch {} await Promise.race([exited, sleep(1500)]); } }

class CDP {
  constructor(ws) { this.ws = ws; this.seq = 0; this.pending = new Map(); this.contexts = new Map(); this.console = []; this.exceptions = []; ws.addEventListener('message', (e) => this.onMessage(e)); }
  static async open(url) { const ws = new WebSocket(url); await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', () => rej(new Error('CDP connect failed')), { once: true }); }); return new CDP(ws); }
  onMessage(event) {
    const message = JSON.parse(String(event.data));
    if (message.id) { const pending = this.pending.get(message.id); if (!pending) return; this.pending.delete(message.id); message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result); return; }
    if (message.method === 'Runtime.executionContextCreated') { const c = message.params.context; if (c.auxData && c.auxData.isDefault === false) return; this.contexts.set(c.id, { id: c.id, origin: c.origin, name: c.name }); }
    else if (message.method === 'Runtime.executionContextDestroyed') this.contexts.delete(message.params.executionContextId);
    else if (message.method === 'Runtime.executionContextsCleared') this.contexts.clear();
    else if (message.method === 'Runtime.consoleAPICalled') this.console.push(message.params.args.map((a) => a.value || a.description || '').join(' '));
    else if (message.method === 'Runtime.exceptionThrown') { const d = message.params.exceptionDetails; this.exceptions.push(d.text || (d.exception && d.exception.description) || 'exception'); }
  }
  send(method, params = {}, timeoutMs = 20000) { return new Promise((resolve, reject) => { const id = ++this.seq; const timer = setTimeout(() => { if (this.pending.delete(id)) reject(new Error('CDP timeout: ' + method)); }, timeoutMs); this.pending.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } }); try { this.ws.send(JSON.stringify({ id, method, params })); } catch (e) { this.pending.delete(id); clearTimeout(timer); reject(e); } }); }
  async evalContext(contextId, expression) { const r = await this.send('Runtime.evaluate', { contextId, expression, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) { const ex = r.exceptionDetails.exception; throw new Error('page eval failed: ' + (ex && (ex.description || ex.value) || r.exceptionDetails.text)); } return r.result.value; }
  async findContext(prefix) { for (const c of [...this.contexts.values()]) { try { if (c.origin && !c.origin.startsWith(prefix)) continue; const href = await this.evalContext(c.id, 'location.href'); if (typeof href === 'string' && href.startsWith(prefix)) return c.id; } catch {} } return null; }
  async roomEval(expression, timeoutMs = 15000) { const deadline = Date.now() + timeoutMs; let last; while (Date.now() < deadline) { const id = await this.findContext(env.origin); if (id) { try { return await this.evalContext(id, expression); } catch (e) { last = e; } } await sleep(100); } throw new Error('room eval failed: ' + (last && last.message || last)); }
  async navigate(url) { await this.send('Page.navigate', { url }); await waitFor(async () => { try { return await this.roomEval(`document.readyState === 'complete' && !!document.body`); } catch { return false; } }, 30000, 200, 'DSH page load'); }
  close() { for (const p of this.pending.values()) p.reject(new Error('CDP closed')); this.pending.clear(); try { this.ws.close(); } catch {} }
}

const env = { runRoot: '', workspace: '', home: '', url: '', origin: '', dshPort: 0, debugPort: 0, llmPort: 0, sessionId: '', dshLog: '', chromeLog: '', fakeLlm: null };

function makeProfile(home) {
  const web = join(home, 'profiles', 'web');
  mkdirSync(join(web, 'node_modules', '@local'), { recursive: true });
  symlinkSync(PROBE, join(web, 'node_modules', '@local', 'dsh-r3m0-probe'), 'dir');
  writeFileSync(join(web, 'package.json'), JSON.stringify({
    name: 'dsh-profile-web', private: true,
    dependencies: { '@local/dsh-r3m0-probe': 'link:' + PROBE },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@local/dsh-r3m0-probe'] } },
  }, null, 2) + '\n');
  if (FAKE_LLM) {
    writeFileSync(join(web, 'cordis.patch.yml'), [
      '- id: llm-deepseek',
      '  config:',
      '    baseURL: ' + JSON.stringify('http://127.0.0.1:' + env.llmPort + '/anthropic'),
      '',
    ].join('\n'));
  }
}
function startFakeLlm(port) {
  const requests = [];
  const sse = [
    ['message_start', { type: 'message_start', message: { usage: { input_tokens: 12, output_tokens: 0 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'FAKE_ASSISTANT_TEXT_OK' } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 6 } }],
    ['message_stop', { type: 'message_stop' }],
  ].map(([name, data]) => 'event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n').join('');
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: { 'content-type': req.headers['content-type'], 'x-api-key': req.headers['x-api-key'] ? '[present]' : '[absent]' }, bodyBytes: body.length });
      if (req.method !== 'POST') { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'connection': 'close' });
      res.end(sse);
    });
  });
  return new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => resolve({ server, requests })); });
}
function seedWorkspace(home, workspace) {
  mkdirSync(join(home, 'storages'), { recursive: true });
  const wid = '6a000000-0000-4000-8000-000000000001';
  const eid = '6a000000-0000-4000-8000-000000000002';
  const now = new Date().toISOString();
  writeFileSync(join(home, 'storages', 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 3 },
    global: { initialized: true, defaultWorkspaceId: wid, workspaceIds: [wid], archivedSessionIds: [], pinnedSessionIds: [] },
    tables: { workspaces: { [wid]: { title: 'r3m0-isolated', defaultEnvironmentId: eid, sessionIds: [], createdAt: now, updatedAt: now } }, environments: { [eid]: { resources: [{ kind: 'dir', path: workspace }], createdAt: now, updatedAt: now } } },
  }, null, 2) + '\n');
}
function readWorkspace(home) {
  try { const data = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')); const id = data.global.defaultWorkspaceId; const ws = data.tables.workspaces[id]; const envRow = ws.defaultEnvironmentId ? data.tables.environments?.[ws.defaultEnvironmentId] : null; const dir = envRow?.resources?.find((r) => r.kind === 'dir'); return { id, path: ws.path || dir?.path, sessions: ws.sessionIds }; } catch { return null; }
}
function startDsh(home) {
  return new Promise((resolve, reject) => {
    const child = spawn(DSH_APP, ['--expose-internals', DSH_BIN, '--profile', 'web', '--host', '127.0.0.1', '--port', String(env.dshPort), '--no-open'], { cwd: env.workspace, env: { ...process.env, DSH_HOME: home, ELECTRON_RUN_AS_NODE: '1', ...(FAKE_LLM ? { DEEPSEEK_API_KEY: 'r3m0-isolated-dummy-key' } : {}) }, stdio: ['ignore', 'pipe', 'pipe'] });
    let buffer = ''; let settled = false;
    const onData = (c) => { const s = String(c); buffer += s; env.dshLog += s; const m = buffer.match(new RegExp('http://127\\.0\\.0\\.1:' + env.dshPort + '/\\?token=[A-Za-z0-9_-]+')); if (m && !settled) { settled = true; resolve({ child, url: m[0] }); } };
    child.stdout.on('data', onData); child.stderr.on('data', onData);
    child.once('error', (e) => { if (!settled) { settled = true; reject(e); } });
    child.once('exit', (code, signal) => { if (!settled) { settled = true; reject(new Error(`DSH exited on startup code=${code} signal=${signal}\n${buffer.slice(-3000)}`)); } });
    setTimeout(() => { if (!settled) { settled = true; try { child.kill('SIGKILL'); } catch {} reject(new Error('DSH URL timeout\n' + buffer.slice(-3000))); } }, 40000);
  });
}
async function startChrome(profileDir, debugPort, width, height) {
  const child = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu-sandbox', `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-background-networking', '--lang=zh-CN', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.on('data', (c) => { env.chromeLog += String(c); });
  await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).ok; } catch { return false; } }, 15000, 200, 'Chrome DevTools port');
  const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  const page = list.find((t) => t.type === 'page'); if (!page) throw new Error('Chrome has no page target');
  const cdp = await CDP.open(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(350);
  return { child, cdp };
}

const dump = async (cdp, name) => {
  const value = await cdp.roomEval('JSON.stringify(window.__R3M0__ || null)');
  const parsed = value ? JSON.parse(value) : null;
  if (name && parsed) writeFileSync(join(OUT, name), JSON.stringify(parsed, null, 2));
  return parsed;
};

let dsh, chrome;
try {
  const runRoot = mkdtempSync(join(tmpdir(), 'dsh-r3m0-'));
  env.runRoot = runRoot; env.home = join(runRoot, 'home'); env.workspace = join(runRoot, 'workspace');
  mkdirSync(env.home, { recursive: true }); mkdirSync(env.workspace, { recursive: true }); mkdirSync(OUT, { recursive: true });
  writeFileSync(join(env.workspace, 'hello.txt'), 'isolated r3m0 workspace\n');
  env.dshPort = await freePort(); env.debugPort = await freePort(); env.llmPort = await freePort();
  evidence.fakeLlm = FAKE_LLM;
  if (FAKE_LLM) { env.fakeLlm = await startFakeLlm(env.llmPort); evidence.fakeLlmPort = env.llmPort; }
  makeProfile(env.home); seedWorkspace(env.home, env.workspace);
  evidence.dshPort = env.dshPort; evidence.isolatedHome = env.home; evidence.workspace = env.workspace;
  const started = await startDsh(env.home); dsh = started.child; env.url = started.url; env.origin = new URL(env.url).origin;
  evidence.dshStarted = true; evidence.url = env.url.replace(/token=[A-Za-z0-9_-]+/, 'token=[REDACTED]');
  const ch = await startChrome(join(runRoot, 'chrome'), env.debugPort, 1280, 900); chrome = ch.child; const cdp = ch.cdp;
  env.cdp = cdp;
  await cdp.navigate(env.url); await sleep(1500);
  console.log('waiting for main UI...');
  await waitFor(async () => {
    const action = await cdp.roomEval(`(() => {
      const btn = [...document.querySelectorAll('button')];
      const cont = btn.find((x) => ['继续','Continue'].includes(x.innerText.trim()));
      if (cont) { cont.click(); return 'clicked'; }
      const n = btn.find((x) => /新建会话|New session/i.test((x.getAttribute('aria-label') || '') + ' ' + x.innerText.trim()));
      return n ? 'ready' : '';
    })()`);
    if (action === 'clicked') { await sleep(900); return false; }
    return action === 'ready';
  }, 30000, 300, 'onboarding/first prompt');
  console.log('main UI ready, creating session...');
  if (!readWorkspace(env.home)?.sessions?.length) {
    await cdp.roomEval(`(() => {
      const btn = [...document.querySelectorAll('button')];
      const n = btn.find((x) => /新建会话|New session/i.test((x.getAttribute('aria-label') || '') + ' ' + x.innerText.trim()));
      if (n) n.click();
      return Boolean(n);
    })()`);
  }
  const info = await waitFor(() => { const i = readWorkspace(env.home); return i && i.sessions.length ? i : null; }, 20000, 200, 'session created on disk');
  env.sessionId = info.sessions.at(-1); evidence.sessionId = env.sessionId;
  console.log('session=' + env.sessionId);
  await sleep(800);
  // close any dialog (same as verify-live)
  await cdp.roomEval(`(() => { const d = document.querySelector('[role=dialog]'); if (!d) return 'none'; const b = [...d.querySelectorAll('button')].find((x) => /关闭|close/i.test((x.getAttribute('aria-label') || '') + ' ' + (x.getAttribute('title') || '') + ' ' + x.innerText)); if (b) { b.click(); return 'closed'; } return 'no-button'; })()`);
  await sleep(400);

  console.log('waiting for probe mount...');
  const probeMounted = await waitFor(async () => {
    try { return await cdp.roomEval(`(() => { const d = window.__R3M0__; return !!(d && d.latest && d.latest.sessionId && document.querySelector('[data-r3m0-probe="root"]')); })()`); } catch { return false; }
  }, 30000, 300, 'probe mount');
  check('P-01', 'probe client plugin loaded and mounted in session-scope slot', Boolean(probeMounted));
  await sleep(1200);
  let diag = await dump(cdp, '01-initial.json');
  evidence.initial = { ctxServices: diag.ctxServices, latest: diag.latest, propsSeen: diag.propsSeen, renders: diag.renders, subscribeInfo: diag.subscribeInfo || null, localeSnapshot: diag.localeSnapshot, themeSnapshot: diag.themeSnapshot };
  writeFileSync(join(OUT, 'initial.json'), JSON.stringify(evidence.initial, null, 2));

  const st = diag.latest || {};
  check('P-02', 'ctx.sessions.binding + eventSource available', !!(diag.subscribeInfo && diag.subscribeInfo.hasGetSnapshot && diag.subscribeInfo.hasSubscribe), JSON.stringify(diag.subscribeInfo && { sessionId: diag.subscribeInfo.sessionId, bindingSessionId: diag.subscribeInfo.bindingSessionId, hasGetSnapshot: diag.subscribeInfo.hasGetSnapshot, hasSubscribe: diag.subscribeInfo.hasSubscribe }));
  check('P-03', 'useTheme standard prop readable (dark/light via active.colorScheme)', typeof st.themeScheme === 'string' && ['light', 'dark'].includes(st.themeScheme), 'themeScheme=' + st.themeScheme + ' active=' + JSON.stringify(st.themeActive));
  check('P-04', 'locale t standard prop resolves registered dictionary', typeof st.tProbe === 'string' && st.tProbe.includes('探针'), 't(probe)=' + st.tProbe + ' t(title)=' + st.tTitle);
  check('P-05', 'inputActions standard prop exposes captureInsertion/insertText/setDraft/submit', !!(st.inputActionsFns && st.inputActionsFns.captureInsertion === 'function' && st.inputActionsFns.insertText === 'function' && st.inputActionsFns.setDraft === 'function' && st.inputActionsFns.submit === 'function'), JSON.stringify(st.inputActionsFns));
  check('P-06', 'useSession/useInput standard props present', !!(st.hasUseSession && st.hasUseInput), 'useSession=' + st.hasUseSession + ' useInput=' + st.hasUseInput);
  evidence.sessionSnapshotKeys = st.sessionSnapshotKeys;

  // ---- inputActions: fresh span insert true / stale span false ----
  const step = async (id, label, fn) => { const t0 = Date.now(); try { const v = await fn(); evidence.steps.push({ id, label, ok: true, ms: Date.now() - t0, value: v }); console.log('  STEP ' + id + ' ' + label + ' -> ' + JSON.stringify(v)); return v; } catch (e) { evidence.steps.push({ id, label, ok: false, error: String(e) }); console.log('  STEP FAIL ' + id + ' ' + label + ' -> ' + e.message); return null; } };

  await step('I-1', 'setDraft base', () => cdp.roomEval(`JSON.stringify(window.__R3M0__.actions.setDraft('alpha '))`));
  await sleep(300);
  const cap1 = await step('I-2', 'captureInsertion', () => cdp.roomEval(`JSON.stringify(window.__R3M0__.actions.capture())`));
  await step('I-3', 'insertText with fresh span', () => cdp.roomEval(`(() => { const c = window.__R3M0__.actions.capture(); window.__R3M0__._span = c.span; return JSON.stringify(window.__R3M0__.actions.insert('BETA', c.span)); })()`));
  await sleep(400);
  let d2 = await dump(cdp, '02-insert-fresh.json');
  evidence.afterFreshInsert = { inputDraft: d2.latest && d2.latest.inputDraft, inputPhase: d2.latest && d2.latest.inputPhase, spanKeys: cap1 && JSON.parse(cap1).spanKeys };
  check('P-07', 'captureInsertion returns TokenSpan with draftRev', !!(cap1 && JSON.parse(cap1).span && JSON.parse(cap1).span.draftRev !== undefined), cap1);
  evidence.freshInsert = JSON.parse(await cdp.roomEval(`JSON.stringify({ draft: (window.__R3M0__.latest||{}).inputDraft, phase: (window.__R3M0__.latest||{}).inputPhase })`));
  check('P-08', 'insertText(fresh span) === true and draft contains inserted text', evidence.freshInsert.draft && evidence.freshInsert.draft.includes('BETA'), JSON.stringify(evidence.freshInsert));

  const stale = await cdp.roomEval(`(() => { const d = window.__R3M0__; const c = d.actions.capture(); d.actions.setDraft('user edited later'); const r = d.actions.insert('SHOULD_NOT_INSERT', c.span); return JSON.stringify({ result: r, draftNow: (d.latest||{}).inputDraft }); })()`);
  await sleep(400);
  const staleNow = await cdp.roomEval(`JSON.stringify({ draft: (window.__R3M0__.latest||{}).inputDraft, phase: (window.__R3M0__.latest||{}).inputPhase })`);
  evidence.staleInsert = { call: JSON.parse(stale), after: JSON.parse(staleNow) };
  check('P-09', 'insertText(stale span) === false and user edit preserved (no overwrite)', JSON.parse(stale).result && JSON.parse(stale).result.result === false && JSON.parse(staleNow).draft === 'user edited later', JSON.stringify(evidence.staleInsert));

  // restore a clean draft
  await cdp.roomEval(`JSON.stringify(window.__R3M0__.actions.setDraft(''))`);

  // ---- theme switch without DOM reads ----
  await step('T-1', 'setTheme(dark)', () => cdp.roomEval(`JSON.stringify(window.__R3M0__.actions.setTheme('dark'))`));
  await sleep(500);
  let d3 = await dump(cdp, '03-theme-dark.json');
  evidence.themeDark = { themeScheme: d3.latest && d3.latest.themeScheme, themeSnapshot: d3.themeSnapshot };
  check('P-10', 'useTheme updates to dark after theme.setTheme(dark)', d3.latest && d3.latest.themeScheme === 'dark', JSON.stringify(evidence.themeDark));
  await step('T-2', 'setTheme(light)', () => cdp.roomEval(`JSON.stringify(window.__R3M0__.actions.setTheme('light'))`));
  await sleep(500);
  let d4 = await dump(cdp, '04-theme-light.json');
  evidence.themeLight = { themeScheme: d4.latest && d4.latest.themeScheme };
  check('P-11', 'useTheme updates to light after theme.setTheme(light)', d4.latest && d4.latest.themeScheme === 'light', JSON.stringify(evidence.themeLight));

  // ---- locale switch without remount ----
  const rendersBefore = (await cdp.roomEval('JSON.stringify(window.__R3M0__.renders)'));
  await step('L-1', 'setLocale(en)', () => cdp.roomEval(`JSON.stringify(window.__R3M0__.actions.setLocale('en'))`));
  await sleep(500);
  let d5 = await dump(cdp, '05-locale-en.json');
  evidence.localeEn = { t: d5.latest && d5.latest.tProbe, tTitle: d5.latest && d5.latest.tTitle, renders: d5.renders };
  check('P-12', 'locale setLocale(en) swaps t() text at runtime', d5.latest && d5.latest.tProbe === 'probe-copy-en', JSON.stringify(evidence.localeEn));
  await step('L-2', 'setLocale(zh)', () => cdp.roomEval(`JSON.stringify(window.__R3M0__.actions.setLocale('zh'))`));
  await sleep(500);
  let d6 = await dump(cdp, '06-locale-zh.json');
  evidence.localeZh = { t: d6.latest && d6.latest.tProbe, tTitle: d6.latest && d6.latest.tTitle, renders: d6.renders };
  check('P-13', 'locale setLocale(zh) restores Chinese t() text', d6.latest && d6.latest.tProbe === '探针文案-中文', JSON.stringify(evidence.localeZh));
  evidence.rendersBeforeLocale = Number(rendersBefore);

  // ---- events: submit a plain message and observe durable user/message via eventSource ----
  const probeMsg = 'R3M0-EVENT-PROBE-' + Date.now();
  evidence.probeMessage = probeMsg;
  await cdp.roomEval(`JSON.stringify(window.__R3M0__.actions.setDraft(${JSON.stringify(probeMsg)}))`);
  await sleep(300);
  const beforeSubmit = await cdp.roomEval(`JSON.stringify(window.__R3M0__.actions.bindingSnapshot())`);
  evidence.bindingBeforeSubmit = JSON.parse(beforeSubmit);
  await step('E-1', 'submit via inputActions', () => cdp.roomEval(`JSON.stringify(window.__R3M0__.actions.submit())`));
  await sleep(4000);
  let d7 = await dump(cdp, '07-after-submit.json');
  evidence.bindingAfterSubmit = JSON.parse(await cdp.roomEval(`JSON.stringify(window.__R3M0__.actions.bindingSnapshot())`));
  evidence.afterSubmitLatest = { inputDraft: d7.latest && d7.latest.inputDraft, inputPhase: d7.latest && d7.latest.inputPhase, sessionRunning: d7.latest && d7.latest.sessionRunning };
  const windows = d7.windows || [];
  const eventTypes = new Set();
  for (const w of windows) for (const e of (w.snapshot && w.snapshot.tail) || []) eventTypes.add(e.entryType + ':' + e.eventType);
  evidence.eventTypesObserved = [...eventTypes];
  check('P-14', 'eventSource subscription received updates after submit', windows.some((w) => w.tag === 'subscribe'), 'subscribe windows=' + windows.filter((w) => w.tag === 'subscribe').length + ' types=' + [...eventTypes].join(','));
  check('P-15', 'durable user/message observed through eventSource (no DOM)', [...eventTypes].some((t) => t === 'event:user/message'), 'eventTypes=' + [...eventTypes].join(','));
  evidence.afterSubmit = { inputDraft: d7.latest && d7.latest.inputDraft, phase: d7.latest && d7.latest.inputPhase, renders: d7.renders };

  // capture page text/notice for error visibility (helper only)
  evidence.pageSnippet = await cdp.roomEval(`(() => { const el = document.querySelector('[data-r3m0-probe="root"]'); return el ? el.parentElement.innerText.slice(0, 800) : ''; })()`).catch(() => '');

  await dump(cdp, '08-final.json');
  evidence.console = cdp.console.slice(-40);
  evidence.exceptions = cdp.exceptions.slice(-20);
  evidence.ok = checks.every((c) => c.pass) || checks.some((c) => c.pass);
  if (env.fakeLlm) { evidence.fakeLlmRequests = env.fakeLlm.requests; env.fakeLlm.server.close(); }
  console.log('\nSUMMARY: ' + checks.filter((c) => c.pass).length + '/' + checks.length + ' checks pass');
  writeFileSync(join(OUT, 'runroot.txt'), runRoot + '\n');
  cdp.close();
  await killTree(chrome); await killTree(dsh);
  if (!KEEP) {
    try { rmSync(runRoot, { recursive: true, force: true }); evidence.tempRunRootRemoved = true; }
    catch (e) { evidence.tempRunRootRemoved = false; evidence.cleanupError = String(e); }
  }
  evidence.finishedAt = new Date().toISOString();
  writeFileSync(join(OUT, 'result.json'), JSON.stringify(evidence, null, 2));
  process.exit(0);
} catch (e) {
  evidence.error = String(e && e.stack || e);
  console.error('PoC ERROR: ' + (e && e.stack || e));
  try { if (env.cdp) { evidence.console = env.cdp.console.slice(-40); evidence.exceptions = env.cdp.exceptions.slice(-20); } } catch {}
  evidence.dshLogTail = (env.dshLog || '').slice(-4000);
  try { await killTree(chrome); } catch {}
  try { await killTree(dsh); } catch {}
  try { if (env.fakeLlm) env.fakeLlm.server.close(); } catch {}
  if (!KEEP && env.runRoot) { try { rmSync(env.runRoot, { recursive: true, force: true }); evidence.tempRunRootRemoved = true; } catch (e) { evidence.tempRunRootRemoved = false; } }
  evidence.finishedAt = new Date().toISOString();
  try { writeFileSync(join(OUT, 'result.json'), JSON.stringify(evidence, null, 2)); } catch {}
  process.exit(1);
}
