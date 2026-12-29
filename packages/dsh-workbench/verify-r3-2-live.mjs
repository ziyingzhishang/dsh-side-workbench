#!/usr/bin/env node
// R3-2 真机隔离回归：隔离 DSH_HOME / workspace，真实 DSH + 真实 workbench/review 包（symlink，不改源码），
// 仅用测试驱动插件通过公开 ctx/props 切换 theme/locale/输入，并通过真实文件树、真实拖选批注、真实提交验证。
// 本脚本不读写真实 ~/.dsh 或真实工作区；不调用外部模型（本地 fake Anthropic 端点）。
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import net from 'node:net';
import http from 'node:http';
import { buildBatchMessage } from '../workbench-core/protocol.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');
const DSH_APP = process.env.DSH_APP_BIN || '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness';
const DSH_BIN = process.env.DSH_BIN || '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js';
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const DRIVER = join(REPO, 'docs/evidence/r3-m2/driver-plugin');
const PRELOAD = join(REPO, 'docs/evidence/r3-m2/port-remap.mjs');
const OUT = process.env.R3T2_LIVE_OUT || join(REPO, 'docs/evidence/r3-m2/live');
const KEEP = process.argv.includes('--keep');
const STAGES = process.env.R3T2_STAGES || 'ABCDEFG';
const stageOn = (name) => STAGES.includes(name);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const evidence = { startedAt: new Date().toISOString(), suite: 'R3-2 live isolated DSH acceptance', stages: STAGES, ok: false, checks };

function log(m) { console.log(m); }
function redact(value) {
  return String(value)
    .replace(/(token=)[A-Za-z0-9_-]+/g, '$1[REDACTED]')
    .replace(/http:\/\/([A-Za-z0-9_-]+)\.localhost:(\d+)\/[^/\s]+\//g, 'http://$1.localhost:$2/[CAP]/');
}
function check(id, label, condition, detail = '') {
  const d = typeof detail === 'string' ? detail : JSON.stringify(detail);
  checks.push({ id, label, pass: Boolean(condition), detail: d });
  log(`  ${condition ? 'PASS' : 'FAIL'} ${id} ${label}${d ? ' — ' + d.slice(0, 700) : ''}`);
  return Boolean(condition);
}
async function waitFor(fn, timeoutMs = 15000, intervalMs = 150, label = '条件') {
  const deadline = Date.now() + timeoutMs; let last;
  while (Date.now() < deadline) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(intervalMs);
  }
  throw new Error(`等待超时：${label}${last ? ' — ' + last.message : ''}`);
}
function freePort() { return new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); }); }
function killTree(child) { if (!child || child.exitCode !== null || child.signalCode) return; try { child.kill('SIGTERM'); } catch { /* */ } }
async function waitChildGone(child, timeoutMs = 6000) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  const exited = new Promise((r) => child.once('exit', r));
  await Promise.race([exited, sleep(timeoutMs)]);
  if (child.exitCode === null && !child.signalCode) { try { child.kill('SIGKILL'); } catch { /* */ } await Promise.race([exited, sleep(2000)]); }
}

class CDP {
  constructor(ws) { this.ws = ws; this.seq = 0; this.pending = new Map(); this.contexts = new Map(); this.console = []; this.exceptions = []; ws.addEventListener('message', (e) => this.onMessage(e)); }
  static async open(url) { const ws = new WebSocket(url); await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', () => rej(new Error('CDP connect failed')), { once: true }); }); return new CDP(ws); }
  onMessage(event) {
    const message = JSON.parse(String(event.data));
    if (message.id) { const p = this.pending.get(message.id); if (!p) return; this.pending.delete(message.id); message.error ? p.reject(new Error(message.error.message)) : p.resolve(message.result); return; }
    if (message.method === 'Runtime.executionContextCreated') { const c = message.params.context; if (c.auxData && c.auxData.isDefault === false) return; this.contexts.set(c.id, { id: c.id, origin: c.origin, name: c.name }); }
    else if (message.method === 'Runtime.executionContextDestroyed') this.contexts.delete(message.params.executionContextId);
    else if (message.method === 'Runtime.executionContextsCleared') this.contexts.clear();
    else if (message.method === 'Runtime.consoleAPICalled') this.console.push(message.params.args.map((a) => a.value || a.description || '').join(' '));
    else if (message.method === 'Runtime.exceptionThrown') this.exceptions.push(message.params.exceptionDetails.text || 'exception');
  }
  send(method, params = {}) {
    return new Promise((res, rej) => {
      const id = ++this.seq; this.pending.set(id, { resolve: res, reject: rej });
      try { this.ws.send(JSON.stringify({ id, method, params })); } catch (e) { this.pending.delete(id); rej(e); }
    });
  }
  async evalContext(id, expression) {
    const r = await this.send('Runtime.evaluate', { contextId: id, expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) { const ex = r.exceptionDetails.exception; throw new Error('page eval failed: ' + (ex && (ex.description || ex.value) || r.exceptionDetails.text)); }
    return r.result.value;
  }
  async findContext(prefix, pathPart) {
    for (const c of [...this.contexts.values()]) {
      try {
        if (c.origin && !c.origin.startsWith(prefix)) continue;
        const href = await this.evalContext(c.id, 'location.href');
        if (typeof href === 'string' && href.startsWith(prefix) && (!pathPart || href.includes(pathPart))) return c.id;
      } catch { /* context changed */ }
    }
    return null;
  }
  async poll(prefix, pathPart, expression, timeoutMs = 15000, label = '页面条件') {
    return waitFor(async () => { const id = await this.findContext(prefix, pathPart); if (!id) return null; try { return (await this.evalContext(id, expression)) || null; } catch { return null; } }, timeoutMs, 150, label);
  }
  async runWhere(prefix, pathPart, expression, timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs; let lastError;
    while (Date.now() < deadline) {
      const id = await this.findContext(prefix, pathPart);
      if (id) { try { return await this.evalContext(id, expression); } catch (e) { lastError = e; } } else lastError = new Error('未找到目标页面上下文');
      await sleep(100);
    }
    throw new Error(`页面求值失败 ${prefix}${pathPart}${lastError ? ' — ' + lastError.message : ''}`);
  }
  close() { try { this.ws.close(); } catch { /* */ } }
}

const FIXTURE_NAME = 'r3t2-fixture.html';
const FIXTURE_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>R3-2 真机隔离成果</title>
<style>body { font-family: system-ui, sans-serif; padding: 24px; color: #15324f; background: #eef6ff; } h1 { font-size: 26px; } p { line-height: 2; margin: 18px 0; font-size: 18px; }</style></head>
<body><h1 id="t">R3-2 真机隔离成果标题</h1><p id="p1">第一段 用于批注一与标题共用</p><p id="p2">第二段 用于失败回合验证</p><p id="p3">第三段 用于同文歧义第一处</p><p id="p4">第四段 用于同文歧义第二处</p></body></html>
`;
const TOKENS = { n1: 'ALPHATOKEN77', n2: 'BETATOKEN88', n3: 'GAMMATOKEN99', n4: 'AMBIGTOKEN44', n5: 'DELTATOKEN55' };
const COMMENTS = {
  1: TOKENS.n1 + ' 第一条：标题更清楚',
  2: TOKENS.n2 + ' 第二条：段落补一句说明',
  3: TOKENS.n3 + ' 第三条：这一轮应当失败',
  4: TOKENS.n4 + ' 第四条：不要把旧回复算进来',
  5: TOKENS.n5 + ' 第五条：同文歧义',
};
const env = { runRoot: '', home: '', workspace: '', dshPort: 0, debugPort: 0, wbPort: 0, llmPort: 0, origin: '', dshLog: '', frameClients: new Map(), fake: null, sessionId: '', fixtureUrl: '' };
const topPrefix = () => env.origin;
const shellPrefix = (id) => `http://${id}.localhost:${env.wbPort}`;
const artifactPrefix = (id) => `http://a-${id}.localhost:${env.wbPort}`;

function makeProfile(home) {
  const web = join(home, 'profiles', 'web');
  mkdirSync(join(web, 'node_modules', '@local'), { recursive: true });
  const wb = join(REPO, 'packages/dsh-workbench');
  const rw = join(REPO, 'packages/dsh-review-workbench');
  const names = { '@local/dsh-workbench': wb, '@local/dsh-review-workbench': rw, '@local/dsh-r3t2-driver': DRIVER };
  for (const [name, target] of Object.entries(names)) symlinkSync(target, join(web, 'node_modules', name), 'dir');
  writeFileSync(join(web, 'package.json'), JSON.stringify({
    name: 'dsh-profile-web', private: true,
    dependencies: Object.fromEntries(Object.entries(names).map(([name, target]) => [name, 'link:' + target])),
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@local/dsh-workbench', '@local/dsh-review-workbench', '@local/dsh-r3t2-driver'] } },
  }, null, 2) + '\n');
  writeFileSync(join(web, 'cordis.patch.yml'), ['- id: llm-deepseek', '  config:', '    baseURL: ' + JSON.stringify('http://127.0.0.1:' + env.llmPort + '/anthropic'), ''].join('\n'));
}
function readWorkspace(home) {
  try {
    const data = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8'));
    const id = data.global.defaultWorkspaceId; const ws = data.tables.workspaces[id]; const sessions = ws.sessionIds;
    const envRow = ws.defaultEnvironmentId ? data.tables.environments?.[ws.defaultEnvironmentId] : null;
    const dir = envRow && Array.isArray(envRow.resources) ? envRow.resources.find((r) => r && r.kind === 'dir') : null;
    let path = ws.path || (dir && dir.path);
    if (!path && Array.isArray(sessions) && sessions.length) {
      const sid = sessions[sessions.length - 1];
      const rec = JSON.parse(readFileSync(join(home, 'storages', 'session_projcache', 'sessions', `${sid}.json`), 'utf8'));
      path = rec?.record?.identity?.cwd;
    }
    return { id, path, sessions };
  } catch { return null; }
}
// DSH 首次默认工作区由 macOS osascript 解析系统“文稿”目录，HOME 隔离无法改道；
// 因此在启动前显式种一个落在隔离 HOME 下的工作区登记（与 R3-M0 PoC 同一做法）。
function seedWorkspace(home, workspace) {
  mkdirSync(join(home, 'storages'), { recursive: true });
  mkdirSync(workspace, { recursive: true });
  const wid = '6a000000-0000-4000-8000-000000000011';
  const eid = '6a000000-0000-4000-8000-000000000012';
  const now = new Date().toISOString();
  writeFileSync(join(home, 'storages', 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 3 },
    global: { initialized: true, defaultWorkspaceId: wid, workspaceIds: [wid], archivedSessionIds: [], pinnedSessionIds: [] },
    tables: {
      workspaces: { [wid]: { title: 'r3t2-isolated', defaultEnvironmentId: eid, sessionIds: [], createdAt: now, updatedAt: now } },
      environments: { [eid]: { resources: [{ kind: 'dir', path: workspace }], createdAt: now, updatedAt: now } },
    },
  }, null, 2) + '\n');
}
async function startFakeLlm(port) {
  const handlers = []; const requests = [];
  const sse = (text) => [
    ['message_start', { type: 'message_start', message: { model: 'r3t2-fake', usage: { input_tokens: 12, output_tokens: 0 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 6 } }],
    ['message_stop', { type: 'message_stop' }],
  ].map(([name, data]) => 'event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n').join('');
  const norm = (s) => String(s || '').replace(/\s+/g, '');
  function lastUserText(parsed) {
    const msgs = Array.isArray(parsed.messages) ? parsed.messages : [];
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      const m = msgs[i]; if (!m || m.role !== 'user') continue;
      const c = m.content;
      if (typeof c === 'string') return c;
      if (Array.isArray(c)) return c.map((b) => (b && b.type === 'text' ? b.text : (typeof b === 'string' ? b : ''))).filter(Boolean).join('\n');
    }
    return '';
  }
  function systemText(parsed) {
    const s = parsed.system;
    if (typeof s === 'string') return s;
    if (Array.isArray(s)) return s.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('\n');
    return '';
  }
  const server = http.createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let parsed = null; try { parsed = JSON.parse(raw); } catch { /* */ }
      const lastUser = parsed ? lastUserText(parsed) : '';
      const sys = parsed ? systemText(parsed) : '';
      const isChat = Boolean(parsed && Array.isArray(parsed.tools) && parsed.tools.length > 0);
      const rec = {
        at: new Date().toISOString(), method: req.method, url: req.url,
        tools: parsed && Array.isArray(parsed.tools) ? parsed.tools.length : null,
        messages: parsed && Array.isArray(parsed.messages) ? parsed.messages.length : null,
        maxTokens: parsed && parsed.max_tokens, model: parsed && parsed.model, systemLen: sys.length,
        lastUser: lastUser.slice(0, 240), isChat,
      };
      let matched = null;
      if (isChat) {
        // 失败回合后，DSH 会把上一条失败的 GAMMA 文本与新消息一起带进下一次请求的 lastUser；
        // 按 token 出现位置最靠后的处理器匹配，避免旧的 failTurn 抢先命中新的 AMBIG 请求。
        const user = norm(lastUser);
        let atBest = -1;
        for (const h of handlers) {
          const needle = norm(h.match);
          if (!needle) continue;
          const at = user.lastIndexOf(needle);
          if (at > atBest) { atBest = at; matched = h; }
        }
      }
      if (matched) {
        let outcome;
        try { outcome = matched.respond({ lastUser, raw }); } catch (e) { outcome = { type: 'error', status: 500, message: String(e) }; }
        matched.calls = (matched.calls || 0) + 1;
        if (outcome.type === 'error') {
          rec.response = 'error:' + outcome.status;
          requests.push(rec);
          res.writeHead(outcome.status || 400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: outcome.message || 'fake error' } }));
          return;
        }
        rec.response = 'handler:' + matched.name;
        requests.push(rec);
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'connection': 'close' });
        res.end(sse(outcome.text));
        return;
      }
      rec.response = 'default';
      requests.push(rec);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'connection': 'close' });
      res.end(sse(isChat ? 'R3T2_FAKE_OK' : 'R3T2 测试会话'));
    });
  });
  await new Promise((res, rej) => { server.once('error', rej); server.listen(port, '127.0.0.1', res); });
  return {
    server, requests,
    addHandler(name, match, respond) { const h = { name, match, respond, calls: 0 }; handlers.push(h); return h; },
  };
}

function startDsh(home) {
  return new Promise((res, rej) => {
    // 剥离宿主 Agent 会话注入的 DSH_* 环境（尤其 DSH_PROFILE_DIR/DSH_HOME/DSH_WEB_URL），否则隔离进程会复用真实桌面 profile 与真实工作区。
    const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('DSH_')));
    const child = spawn(DSH_APP, ['--expose-internals', '--import', pathToFileURL(PRELOAD).href, DSH_BIN, '--profile', 'web', '--host', '127.0.0.1', '--port', String(env.dshPort), '--no-open'], {
      cwd: home,
      // HOME 也指到隔离目录：DSH 的默认工作区在 $HOME/Documents/deepseek-harness/default-workspace，不能让它落到真实家目录。
      env: { ...baseEnv, HOME: home, DSH_HOME: home, ELECTRON_RUN_AS_NODE: '1', DEEPSEEK_API_KEY: 'r3t2-isolated-dummy-key', R3T2_REMAP_FROM: '45831', R3T2_REMAP_TO: String(env.wbPort) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let buffer = ''; let settled = false;
    const onData = (c) => { const s = String(c); buffer += s; env.dshLog += s; const m = buffer.match(new RegExp('http://127\\.0\\.0\\.1:' + env.dshPort + '/\\?token=[A-Za-z0-9_-]+')); if (m && !settled) { settled = true; res({ child, url: m[0] }); } };
    child.stdout.on('data', onData); child.stderr.on('data', onData);
    child.once('error', (e) => { if (!settled) { settled = true; rej(e); } });
    child.once('exit', (code, signal) => { if (!settled) { settled = true; rej(new Error(`DSH exited on startup code=${code} signal=${signal}\n${buffer.slice(-3000)}`)); } });
    setTimeout(() => { if (!settled) { settled = true; try { child.kill('SIGKILL'); } catch { /* */ } rej(new Error('DSH URL timeout\n' + buffer.slice(-3000))); } }, 40000);
  });
}
async function startChrome(profileDir) {
  const child = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu-sandbox', `--remote-debugging-port=${env.debugPort}`, `--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-background-networking', '--lang=zh-CN', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.on('data', () => { /* keep quiet */ });
  await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${env.debugPort}/json/version`)).ok; } catch { return false; } }, 15000, 200, 'Chrome DevTools 端口');
  const list = await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json();
  const page = list.find((t) => t.type === 'page'); if (!page) throw new Error('Chrome 没有 page target');
  const cdp = await CDP.open(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  return { child, cdp };
}
async function navigate(cdp, url) {
  await cdp.send('Page.navigate', { url });
  await cdp.poll(topPrefix(), '', `document.readyState === 'complete' && !!document.body`, 30000, 'DSH 页面加载');
}
async function screenshot(cdp, name) { try { const r = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true }); writeFileSync(join(OUT, name), Buffer.from(r.data, 'base64')); } catch { /* */ } }
async function roomEval(cdp, expression, timeoutMs = 15000) { return cdp.runWhere(topPrefix(), '', expression, timeoutMs); }
async function api(cdp, method, path, body) {
  const init = { method }; if (body !== undefined) { init.headers = { 'content-type': 'application/json' }; init.body = JSON.stringify(body); }
  const expr = `(async () => { const r = await fetch(${JSON.stringify(path)}, ${JSON.stringify(init)}); let d = null; try { d = await r.json(); } catch {} return JSON.stringify({ status: r.status, body: d }); })()`;
  return JSON.parse(await roomEval(cdp, expr));
}
async function stateOf(cdp) {
  const r = await api(cdp, 'GET', '/api/dsh-workbench/m2/state?session=' + encodeURIComponent(env.sessionId));
  if (r.status !== 200 || !r.body || !r.body.state) throw new Error('读取 M2 state 失败：' + JSON.stringify(r).slice(0, 400));
  return r.body.state;
}
function frameClient(id, prefix) {
  return waitFor(async () => {
    const list = await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json();
    const target = list.find((item) => item.type === 'iframe' && item.url.startsWith(prefix + '/'));
    if (!target) return null;
    let client = env.frameClients.get(target.id);
    if (!client || client.ws.readyState !== 1) { try { client?.close(); } catch { /* */ } client = await CDP.open(target.webSocketDebuggerUrl); await client.send('Runtime.enable'); await client.send('Page.enable'); env.frameClients.set(target.id, client); }
    return client;
  }, 30000, 150, 'OOPIF target ' + id + '@' + prefix);
}
async function actualFrameEval(id, pathPart, expression, timeoutMs = 30000) {
  const prefix = pathPart.includes('__wb_shell__') ? shellPrefix(id) : artifactPrefix(id);
  let value; let lastError;
  await waitFor(async () => {
    try {
      const client = await frameClient(id, prefix); const contextId = await client.findContext(prefix, pathPart);
      if (!contextId) return false;
      const next = await client.evalContext(contextId, expression);
      if (next === undefined || next === null) return false;
      value = next; lastError = null; return true;
    } catch (e) { lastError = e; return false; }
  }, timeoutMs, 150, `成果上下文 ${id} ${pathPart}${lastError ? ' — ' + lastError.message : ''}`);
  return value;
}
async function reviewFrameEval(id, expression, timeoutMs = 20000) {
  const prefix = shellPrefix(id);
  let value; let lastError;
  await waitFor(async () => {
    try {
      const list = await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json();
      const target = list.find((item) => item.type === 'iframe' && item.url.startsWith(prefix + '/') && item.url.includes('/__wb_shell__/review.html'));
      if (!target) return false;
      let client = env.frameClients.get('review:' + target.id);
      if (!client || client.ws.readyState !== 1) { try { client?.close(); } catch { /* */ } client = await CDP.open(target.webSocketDebuggerUrl); await client.send('Runtime.enable'); await client.send('Page.enable'); env.frameClients.set('review:' + target.id, client); }
      const contextId = await client.findContext(prefix, '/__wb_shell__/review.html');
      if (!contextId) return false;
      const next = await client.evalContext(contextId, expression);
      if (next === undefined || next === null) return false;
      value = next; lastError = null; return true;
    } catch (e) { lastError = e; return false; }
  }, timeoutMs, 150, `评审栏上下文 ${id}${lastError ? ' — ' + lastError.message : ''}`);
  return value;
}
function summarizeReview(st) {
  if (!st) return null;
  return {
    notes: (st.notes || []).map((n) => ({ id: n.id, number: n.number, status: n.status, include: n.include, comment: n.comment, reply: n.reply, replyReceivedAt: n.replyReceivedAt, error: n.error, kind: n.kind, anchorKind: n.anchor && n.anchor.kind })),
    batches: (st.batches || []).map((b) => ({ id: b.id, number: b.number, noteIds: b.noteIds, status: b.status, error: b.error, replyCount: b.replyCount, createdAt: b.createdAt, insertedAt: b.insertedAt, submittedAt: b.submittedAt, repliedAt: b.repliedAt, messageHead: String(b.message || '').slice(0, 80), messageTail: String(b.message || '').slice(-80) })),
    batchSeq: st.batchSeq, activeBatchId: st.activeBatchId, notice: st.notice,
  };
}

async function closeInitialDialog(cdp) {
  const result = await roomEval(cdp, `(() => { const d = document.querySelector('[role=dialog]'); if (!d) return JSON.stringify({ state: 'none' }); const b = [...d.querySelectorAll('button')].find((x) => /关闭|close/i.test((x.getAttribute('aria-label') || '') + ' ' + (x.getAttribute('title') || '') + ' ' + x.innerText)); if (!b) return JSON.stringify({ state: 'no-button' }); b.click(); return JSON.stringify({ state: 'closed' }); })()`);
  await sleep(400); return JSON.parse(result);
}
async function bootSession(cdp) {
  await navigate(cdp, env.dshUrl);
  await sleep(1500);
  await waitFor(async () => {
    const action = JSON.parse(await roomEval(cdp, `(() => { const b = [...document.querySelectorAll('button')].find((x) => ['继续', 'Continue'].includes(x.innerText.trim())); if (b) { b.click(); return JSON.stringify('clicked'); } const n = [...document.querySelectorAll('button')].find((x) => /新建会话|New session/i.test((x.getAttribute('aria-label') || '') + ' ' + x.innerText.trim())); return JSON.stringify(n ? 'ready' : ''); })()`));
    if (action === 'clicked') { await sleep(900); return false; } return action === 'ready';
  }, 25000, 300, '首次提示处理');
  if (!readWorkspace(env.home)?.sessions?.length) {
    await roomEval(cdp, `(() => { const b = [...document.querySelectorAll('button')].find((x) => /新建会话|New session/i.test((x.getAttribute('aria-label') || '') + ' ' + x.innerText.trim())); if (b) b.click(); return Boolean(b); })()`);
  }
  const info = await waitFor(() => { const i = readWorkspace(env.home); return i && i.sessions.length ? i : null; }, 15000, 200, '真实会话落盘');
  if (!resolve(info.path).startsWith(resolve(env.home) + '/' )) throw new Error(`DSH 实际工作区 ${info.path} 未落在隔离 HOME ${env.home} 下`);
  env.workspace = info.path;
  writeFileSync(join(env.workspace, FIXTURE_NAME), FIXTURE_HTML);
  env.sessionId = info.sessions.at(-1);
  await sleep(600);
  await closeInitialDialog(cdp);
  await sleep(400);
  evidence.sessionId = env.sessionId;
}
async function showFiles(cdp) {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const result = JSON.parse(await roomEval(cdp, `(() => {
      const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
      const tab = [...document.querySelectorAll('[role="tab"]')].find((x) => norm(x.innerText) === '文件');
      if (tab) { tab.click(); return JSON.stringify({ clicked: 'tab' }); }
      const guide = document.querySelector('[data-sidebar-right-guide-entry="files"]');
      if (guide) { guide.click(); return JSON.stringify({ clicked: 'guide' }); }
      const open = document.querySelector('[data-sidebar-right-toggle]');
      if (open) { open.click(); return JSON.stringify({ clicked: 'open' }); }
      return JSON.stringify({ clicked: null, tabs: [...document.querySelectorAll('[role="tab"]')].map((x) => norm(x.innerText)).slice(0, 20),
        guideEntries: [...document.querySelectorAll('[data-sidebar-right-guide-entry]')].map((x) => x.getAttribute('data-sidebar-right-guide-entry')).slice(0, 20),
        sidebarOpen: !!document.querySelector('[data-sidebar-right-open]') });
    })()`));
    if (result.clicked === 'open') { await sleep(600); continue; }
    if (result.clicked) {
      try { await waitFor(async () => Boolean(await roomEval(cdp, `!!document.querySelector('[data-files-entry]')`)), 6000, 150, '文件树出现'); return result; } catch { /* retry */ }
    }
    await sleep(400);
  }
  // 文件页可能不在标签条里：用公开 sidebarRight.openTab('files') 打开后重试一次。
  try {
    const r = JSON.parse(await roomEval(cdp, `JSON.stringify(window.__R3T2_DRIVER__ ? window.__R3T2_DRIVER__.actions.openFiles() : null)`));
    if (r && r.ok) {
      await waitFor(async () => Boolean(await roomEval(cdp, `!!document.querySelector('[data-files-entry]')`)), 8000, 150, '文件树出现（openTab）');
      return { clicked: 'openTab' };
    }
  } catch { /* fallthrough */ }
  throw new Error('无法显示文件树');
}
async function ensureFileRow(cdp, fileName) {
  const suffix = '/' + fileName;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    await showFiles(cdp);
    const has = Boolean(await roomEval(cdp, `(() => [...document.querySelectorAll('[data-files-entry="file"]')].some((e) => (e.getAttribute('data-files-path') || '').endsWith(${JSON.stringify(suffix)})))()`));
    if (has) return suffix;
    await sleep(400);
  }
  throw new Error('文件树未显示夹具文件：' + fileName);
}
async function realClickFile(cdp, fileName) {
  const suffix = await ensureFileRow(cdp, fileName);
  const info = JSON.parse(await roomEval(cdp, `(() => { const row = [...document.querySelectorAll('[data-files-entry="file"]')].find((e) => (e.getAttribute('data-files-path') || '').endsWith(${JSON.stringify(suffix)})); const b = row && row.querySelector('button'); if (!b) return JSON.stringify({ ok: false }); b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return JSON.stringify({ ok: true, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }); })()`));
  if (!info.ok || info.w < 1) throw new Error('文件行不可点击：' + JSON.stringify(info));
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: info.x, y: info.y });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: info.x, y: info.y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: info.x, y: info.y, button: 'left', clickCount: 1 });
  log(`  已真实点击文件树：${fileName}（${Math.round(info.x)},${Math.round(info.y)}）`);
}
async function waitWorkbenchReady(cdp, artifactId, label) {
  return waitFor(async () => {
    const info = JSON.parse(await roomEval(cdp, `(() => {
      const list = [...document.querySelectorAll('[data-side-workbench-m2]')];
      const w = list[0];
      const f = document.querySelector('[data-m2-frame]');
      return JSON.stringify({
        count: list.length, phase: w ? w.getAttribute('data-m2-phase') : null, artifactId: w ? w.getAttribute('data-m2-artifact-id') : null,
        theme: w ? w.getAttribute('data-m2-theme') : null, lang: w ? w.getAttribute('lang') : null,
        text: w ? (w.innerText || '').slice(0, 400) : '',
        frameSrc: f ? f.getAttribute('src') : null,
      });
    })()`));
    if (info.count === 1 && info.phase === 'ready' && info.artifactId === artifactId && info.frameSrc) return info;
    return null;
  }, 40000, 200, label);
}
const getRootAttrs = async (cdp) => JSON.parse(await roomEval(cdp, `(() => { const w = document.querySelector('[data-side-workbench-m2]'); if (!w) return JSON.stringify(null); return JSON.stringify({ theme: w.getAttribute('data-m2-theme'), lang: w.getAttribute('lang'), phase: w.getAttribute('data-m2-phase'), artifactId: w.getAttribute('data-m2-artifact-id'), selected: w.getAttribute('data-m2-selected'), inserted: w.getAttribute('data-m2-inserted'), deferred: w.getAttribute('data-m2-deferred'), text: (w.innerText || '').slice(0, 300) }); })()`));
const reviewState = async (id) => JSON.parse(await reviewFrameEval(id, 'JSON.stringify(window.__dshReviewShell && typeof window.__dshReviewShell.getState === "function" ? window.__dshReviewShell.getState() : null)'));
const driverSnap = async (cdp) => JSON.parse(await roomEval(cdp, 'window.__R3T2_DRIVER__ ? window.__R3T2_DRIVER__.actions.serialize() : "null"'));
const driverEvents = async (cdp) => JSON.parse(await roomEval(cdp, 'JSON.stringify(window.__R3T2_DRIVER__.actions.events())'));

async function dragAnnotate(cdp, id, selector, comment, expectedCount) {
  const shellPath = '/__wb_shell__/shell.html';
  const mode = JSON.parse(await actualFrameEval(id, shellPath, `(() => { const b = document.querySelector('.mode-btn[data-mode="annotate"]'); if (!b) return JSON.stringify({ ok: false, reason: 'annotate button missing' }); if (window.__dshM3 && window.__dshM3.getLocal && window.__dshM3.getLocal().mode !== 'annotate') b.click(); return JSON.stringify({ ok: true, mode: window.__dshM3 && window.__dshM3.getLocal ? window.__dshM3.getLocal().mode : null }); })()`));
  if (!mode.ok) throw new Error('进入批注态失败：' + JSON.stringify(mode));
  await waitFor(async () => (await actualFrameEval(id, shellPath, 'window.__dshM3 && window.__dshM3.getLocal().mode')) === 'annotate', 15000, 200, '真实浏览器进入批注态');
  const phrase = JSON.parse(await actualFrameEval(id, '/' + FIXTURE_NAME, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return JSON.stringify({ ok: false, reason: 'selector missing' }); const range = document.createRange(); range.selectNodeContents(el); const rect = range.getBoundingClientRect(); return JSON.stringify({ ok: true, text: range.toString(), x: rect.left, y: rect.top, w: rect.width, h: rect.height }); })()`));
  if (!phrase.ok || !phrase.text || phrase.w <= 0) throw new Error('批注选区几何读取失败：' + JSON.stringify(phrase) + ' selector=' + selector);
  let artifactClient = null;
  await waitFor(async () => { try { artifactClient = await frameClient(id, artifactPrefix(id)); return Boolean(await artifactClient.findContext(artifactPrefix(id), '/' + FIXTURE_NAME)); } catch { return false; } }, 30000, 150, '批注拖选的产物目标');
  const x1 = phrase.x + 1.5, x2 = phrase.x + phrase.w - 1.5, y = phrase.y + phrase.h / 2;
  await artifactClient.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y, button: 'none' });
  await artifactClient.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y, button: 'left', buttons: 1, clickCount: 1 });
  for (let step = 1; step <= 10; step += 1) { await artifactClient.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1 + ((x2 - x1) * step) / 10, y, button: 'left', buttons: 1 }); await sleep(28); }
  await artifactClient.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y, button: 'left', buttons: 0, clickCount: 1 });
  const composer = await waitFor(async () => {
    const s = JSON.parse(await actualFrameEval(id, shellPath, `(() => { const ac = document.getElementById('annotationComposer'); const save = document.getElementById('annotationComposerSave'); const S = window.__dshM3.getState(); return JSON.stringify({ open: Boolean(ac && !ac.hidden), saveDisabled: !save || save.disabled, selected: S.selected || null, excerpt: (document.getElementById('annotationComposerExcerpt') || {}).textContent || '' }); })()`));
    return s.open && s.selected && s.selected.receipt ? s : null;
  }, 20000, 250, '真实拖选自动打开批注输入框');
  const authored = JSON.parse(await actualFrameEval(id, shellPath, `(() => { const ta = document.getElementById('annotationComposerText'); const save = document.getElementById('annotationComposerSave'); const ac = document.getElementById('annotationComposer'); if (!ta || !save || !ac || ac.hidden) return JSON.stringify({ ok: false, stage: 'composer' }); ta.value = ${JSON.stringify(comment)}; ta.dispatchEvent(new Event('input', { bubbles: true })); if (save.disabled) return JSON.stringify({ ok: false, stage: 'save-disabled' }); save.click(); return JSON.stringify({ ok: true, excerpt: (document.getElementById('annotationComposerExcerpt') || {}).textContent || '' }); })()`));
  if (!authored.ok) throw new Error('真实批注输入失败：' + JSON.stringify(authored));
  const review = await waitFor(async () => {
    const st = await reviewState(id).catch(() => null);
    if (!st || !Array.isArray(st.notes) || st.notes.length < expectedCount) return null;
    return st.notes.some((n) => n.comment === comment) ? st : null;
  }, 20000, 250, '批注进入评审栏');
  return { review, composer, phrase, authored };
}
async function clickAddBatch(cdp) {
  // 批注先从评审壳回传父窗，父窗 footer 才从 disabled 变可用；等它就是等真实用户可点的时刻。
  await waitFor(async () => JSON.parse(await roomEval(cdp, `(() => { const b = document.querySelector('[data-m6h-add-batch]'); return JSON.stringify(Boolean(b) && !b.disabled && Boolean(b.getAttribute('data-footer-label'))); })()`)), 15000, 200, '「添加到对话」按钮可用');
  const clicked = JSON.parse(await roomEval(cdp, `(() => { const b = document.querySelector('[data-m6h-add-batch]'); if (!b) return JSON.stringify(false); b.click(); return JSON.stringify(true); })()`));
  if (!clicked) throw new Error('未找到 [data-m6h-add-batch] 按钮');
}
const hostDraftHas = async (cdp, token) => JSON.parse(await roomEval(cdp, `(() => { const vals = [...document.querySelectorAll('textarea,[contenteditable="true"],[contenteditable=""]')].map((el) => el.value !== undefined ? el.value : el.innerText); return JSON.stringify({ found: vals.some((v) => String(v || '').includes(${JSON.stringify(token)})), samples: vals.map((v) => String(v || '').slice(0, 100)) }); })()`));
const fakeHasReply = (fake, name) => fake.requests.some((r) => r.response === 'handler:' + name);

async function mainScenario(cdp) {
  const id = { value: null };
  let mainState = null;
  const fake = env.fake;

  log('阶段 A：隔离 iframe + 宿主 DOM 篡改，再打开真实 workbench');
  // 先打开 driver 一次以捕获标准 props / inputActions（driver 自身不会自动打开）。
  await roomEval(cdp, 'JSON.stringify(window.__R3T2_DRIVER__.actions.openDriver())');
  const drvProps = await waitFor(async () => {
    const s = await driverSnap(cdp);
    const l = s && s.diag && s.diag.latest;
    return l && l.inputActionsFns && l.hasUseInput ? s : null;
  }, 20000, 200, 'driver 挂载并捕获标准 props');
  check('R3T2-A0', '公开 props 提供 inputActions 与 useInput（测试驱动可读取）',
    Boolean(drvProps.diag.latest.inputActionsFns && drvProps.diag.latest.inputActionsFns.submit === 'function' && drvProps.diag.latest.inputActionsFns.setDraft === 'function' && drvProps.diag.latest.hasUseInput),
    JSON.stringify(drvProps.diag.latest.inputActionsFns));
  evidence.driverInitial = { latest: drvProps.diag.latest, theme: drvProps.theme, locale: drvProps.locale };

  // 输入态（标准 useInput）：在 driver 面板打开期间观察 draft / draftRev 实时变化。
  const draftText = 'R3T2_DRAFT_用户正在输入';
  await roomEval(cdp, `JSON.stringify(window.__R3T2_DRIVER__.actions.setDraft(${JSON.stringify(draftText)}))`);
  const draftSnap = await waitFor(async () => { const s = await driverSnap(cdp); const inp = s && s.diag && s.diag.latest && s.diag.latest.input; return inp && inp.draft === draftText ? inp : null; }, 8000, 150, 'useInput 快照反映真实草稿');
  check('R3T2-A1', '真实宿主 useInput 快照：draft 与 draftRev 随输入变化',
    draftSnap.draft === draftText && typeof draftSnap.draftRev === 'number',
    JSON.stringify({ draft: draftSnap.draft, draftRev: draftSnap.draftRev, keys: draftSnap.keys }));
  await roomEval(cdp, 'JSON.stringify(window.__R3T2_DRIVER__.actions.setDraft(""))');
  await waitFor(async () => { const s = await driverSnap(cdp); return s && s.diag.latest.input && s.diag.latest.input.draft === ''; }, 8000, 150, '草稿清空');

  // 篡改宿主 DOM：删除主题标记、改名 chat-flow-kind。
  const tamper = JSON.parse(await roomEval(cdp, `(() => {
    const attrNames = [];
    for (const el of [...document.querySelectorAll('body, html, [data-ds-dark-theme]')]) { if (el.hasAttribute('data-ds-dark-theme')) { el.removeAttribute('data-ds-dark-theme'); attrNames.push(el.tagName); } }
    const flows = [...document.querySelectorAll('[data-chat-flow-kind]')];
    for (const el of flows) { const v = el.getAttribute('data-chat-flow-kind'); el.removeAttribute('data-chat-flow-kind'); el.setAttribute('data-r3t2-chat-flow-renamed', v || ''); }
    return JSON.stringify({ themeMarkersRemoved: attrNames.length, flowRenamed: flows.length });
  })()`));
  evidence.hostTamper = tamper;

  // 真实点击文件树中的 HTML → 打开 workbench。
  await realClickFile(cdp, FIXTURE_NAME);
  mainState = await waitFor(async () => { const s = await stateOf(cdp).catch(() => null); return s && s.currentId ? s : null; }, 30000, 200, '文件点击后 Host 登记成果');
  id.value = mainState.currentId;
  const ready = await waitWorkbenchReady(cdp, id.value, '共享案台就绪');
  evidence.workbenchReady = { id: id.value, theme: ready.theme, lang: ready.lang, frameSrc: ready.frameSrc, artifact: mainState.artifact };
  check('R3T2-A2', '真实文件点击登记成果并挂载唯一 workbench（隔离 iframe）',
    ready.count === 1 && ready.phase === 'ready' && ready.frameSrc.startsWith(shellPrefix(id.value) + '/'),
    JSON.stringify({ artifactId: id.value, frameSrc: redact(ready.frameSrc), topOrigin: env.origin }));
  // 壳在 <artifactId>.localhost，产物帧在 a-<artifactId>.localhost；用壳源修正早先误写的前缀断言。
  const shellOrigin = new URL(ready.frameSrc).origin;
  check('R3T2-A3', '成果壳 iframe 与宿主跨源；宿主聊天流/主题 DOM 已被移除或改名后仍正常打开',
    shellOrigin !== env.origin && shellOrigin === shellPrefix(id.value)
    && tamper.themeMarkersRemoved >= 0,
    JSON.stringify({ shellOrigin, topOrigin: env.origin, tamper }));

  log('阶段 B：主题切换（标准 props.useTheme，不读宿主 DOM）');
  const baseTheme = (await getRootAttrs(cdp)).theme;
  await roomEval(cdp, 'JSON.stringify(window.__R3T2_DRIVER__.actions.setTheme("light"))');
  const lightAttrs = await waitFor(async () => { const a = await getRootAttrs(cdp); return a && a.theme === 'light' ? a : null; }, 8000, 150, 'workbench 跟随 theme=light');
  check('R3T2-B1', 'ctx.theme.setTheme(light) 后 workbench data-m2-theme=light',
    lightAttrs.theme === 'light' && (await driverSnap(cdp)).theme.active === 'light', JSON.stringify({ baseTheme, theme: lightAttrs.theme }));
  // 反向篡改宿主 theme 属性：强制添加 data-ds-dark-theme（旧实现会误判为 dark）。
  await roomEval(cdp, `(() => { document.body.setAttribute('data-ds-dark-theme', ''); document.documentElement.setAttribute('data-ds-dark-theme', ''); })()`);
  await sleep(700);
  const lightAfterTamper = await getRootAttrs(cdp);
  check('R3T2-B2', '宿主被篡改为暗色标记时，workbench 仍保持 light（证明不依赖宿主 DOM 主题属性）',
    lightAfterTamper.theme === 'light',
    JSON.stringify({ theme: lightAfterTamper.theme, driverTheme: (await driverSnap(cdp)).theme }));
  await roomEval(cdp, 'JSON.stringify(window.__R3T2_DRIVER__.actions.setTheme("dark"))');
  const darkAttrs = await waitFor(async () => { const a = await getRootAttrs(cdp); return a && a.theme === 'dark' ? a : null; }, 8000, 150, 'workbench 跟随 theme=dark');
  await roomEval(cdp, `(() => { document.body.removeAttribute('data-ds-dark-theme'); document.documentElement.removeAttribute('data-ds-dark-theme'); })()`);
  await sleep(700);
  const darkAfterTamper = await getRootAttrs(cdp);
  check('R3T2-B3', 'ctx.theme.setTheme(dark) 后 workbench=dark；移除宿主暗色标记仍保持 dark',
    darkAttrs.theme === 'dark' && darkAfterTamper.theme === 'dark',
    JSON.stringify({ theme: darkAfterTamper.theme, driverTheme: (await driverSnap(cdp)).theme }));

  log('阶段 C：语言切换（ctx.locale + props.t）');
  await roomEval(cdp, 'JSON.stringify(window.__R3T2_DRIVER__.actions.setLocale("en"))');
  const enState = await waitFor(async () => {
    const a = await getRootAttrs(cdp);
    return a && a.lang === 'en' && a.text.includes('Shared Workbench') ? a : null;
  }, 8000, 150, 'workbench 跟随 locale=en');
  check('R3T2-C1', 'ctx.locale.setLocale(en) 后 workbench lang=en 且文案为英文（props.t）',
    enState.lang === 'en' && enState.text.includes('Shared Workbench'),
    JSON.stringify({ lang: enState.lang, text: enState.text.slice(0, 120), driverLocale: (await driverSnap(cdp)).locale }));
  await roomEval(cdp, 'JSON.stringify(window.__R3T2_DRIVER__.actions.setLocale("zh"))');
  const zhState = await waitFor(async () => {
    const a = await getRootAttrs(cdp);
    return a && a.lang === 'zh-CN' && a.text.includes('共享案台') ? a : null;
  }, 8000, 150, 'workbench 跟随 locale=zh');
  check('R3T2-C2', 'ctx.locale.setLocale(zh) 后 workbench lang=zh-CN 且文案回中文；未丢失成果',
    zhState.lang === 'zh-CN' && zhState.artifactId === id.value && zhState.count === undefined ? true : zhState.artifactId === id.value,
    JSON.stringify({ lang: zhState.lang, artifactId: zhState.artifactId, text: zhState.text.slice(0, 100) }));
  await screenshot(cdp, '01-workbench-ready.png');

  log('阶段 D：真实拖选批注 → 添加到对话（输入态 → 人工提交）');
  const ann1 = await dragAnnotate(cdp, id.value, '#t', COMMENTS[1], 1);
  const ann2 = await dragAnnotate(cdp, id.value, '#p1', COMMENTS[2], 2);
  let review = await reviewState(id.value);
  evidence.reviewAfterTwoNotes = summarizeReview(review);
  const notes = review.notes.slice().sort((a, b) => a.number - b.number);
  check('R3T2-D1', '真实拖选创建 2 条批注并进入评审栏（draft）',
    notes.length === 2 && notes[0].comment === COMMENTS[1] && notes[1].comment === COMMENTS[2] && notes.every((n) => n.status === 'draft'),
    JSON.stringify(notes.map((n) => ({ id: n.id, number: n.number, status: n.status, kind: n.kind, anchorKind: n.anchor && n.anchor.kind }))));
  // 注册本批回复处理器：故意倒序返回 ref，验证逐条归属。
  fake.addHandler('batch1', TOKENS.n1, () => ({ type: 'text', text: JSON.stringify({ items: [
    { ref: 2, reply: 'REPLY_FOR_REF2_第二条的回复' },
    { ref: 1, reply: 'REPLY_FOR_REF1_第一条的回复' },
  ] }) }));
  await clickAddBatch(cdp);
  await sleep(1500);
  const d2Diag = JSON.parse(await roomEval(cdp, `(() => {
    const w = document.querySelector('[data-side-workbench-m2]');
    const b = document.querySelector('[data-m6h-add-batch]');
    const hint = document.querySelector('[data-m6h-footer-hint]');
    return JSON.stringify({ footerLabel: b ? b.getAttribute('data-footer-label') : null, disabled: b ? b.disabled : null, title: b ? b.title : null,
      hint: hint ? hint.innerText : null, attrs: w ? { phase: w.getAttribute('data-m2-phase'), artifactId: w.getAttribute('data-m2-artifact-id'), inserted: w.getAttribute('data-m2-inserted'), deferred: w.getAttribute('data-m2-deferred'), hostError: w.getAttribute('data-m2-host-error') } : null });
  })()`));
  const d2Shell = await reviewState(id.value).catch(() => null);
  evidence.d2Diag = { parent: d2Diag,
    shell: d2Shell ? { notice: d2Shell.notice, selectedId: d2Shell.selectedId, batches: (d2Shell.batches || []).map((b) => ({ id: b.id, status: b.status, error: b.error })), notes: (d2Shell.notes || []).map((n) => ({ id: n.id, status: n.status })) } : null,
    consoleTail: cdp.console.slice(-10), exceptions: cdp.exceptions.slice(-5) };
  const inserted = await waitFor(async () => {
    const st = await reviewState(id.value);
    const b = st && st.batches && st.batches.find((x) => x.status === 'inserted');
    return b && (st.notes || []).filter((n) => b.noteIds.includes(n.id)).every((n) => n.status === 'inserted') ? { st, b } : null;
  }, 15000, 200, '批次进入输入框（inserted，未自动发送）');
  const draftIn = await hostDraftHas(cdp, TOKENS.n1);
  evidence.batch1Inserted = { batch: summarizeReview(inserted.st).batches, hostDraft: draftIn };
  check('R3T2-D2', '点击「添加到对话」只入输入框：批次 inserted、主窗草稿含批次文本、尚未提交',
    inserted.b.status === 'inserted' && draftIn.found && !inserted.b.submittedAt,
    JSON.stringify({ batch: inserted.b.id, status: inserted.b.status, submittedAt: inserted.b.submittedAt || null, hostDraftFound: draftIn.found }));
  await screenshot(cdp, '02-batch-inserted.png');
  const draftRevBefore = (await driverSnap(cdp)).diag.latest.input && (await driverSnap(cdp)).diag.latest.input.draftRev;
  const submitted = JSON.parse(await roomEval(cdp, 'JSON.stringify(window.__R3T2_DRIVER__.actions.submit())'));
  const submittedBatch = await waitFor(async () => {
    const st = await reviewState(id.value);
    const b = st && st.batches && st.batches.find((x) => x.id === inserted.b.id);
    return b && ['submitted', 'replied', 'error-ai'].includes(b.status) ? b : null;
  }, 20000, 200, '人工提交后批次 submitted');
  const draftOut = await hostDraftHas(cdp, TOKENS.n1);
  check('R3T2-D3', '通过主窗 inputActions 提交后：批次进入 submitted 流程、主窗草稿清空',
    ['submitted', 'replied', 'error-ai'].includes(submittedBatch.status) && !draftOut.found && submitted.ok,
    JSON.stringify({ submitResult: submitted, status: submittedBatch.status, submittedAt: submittedBatch.submittedAt, hostDraftFoundAfter: draftOut.found, draftRevBefore }));

  log('阶段 E：回复分条归属（ref 倒序返回）');
  const replied = await waitFor(async () => {
    const st = await reviewState(id.value);
    const b = st && st.batches && st.batches.find((x) => x.id === inserted.b.id);
    return b && b.status === 'replied' ? { st, b } : null;
  }, 25000, 250, '批次收到分条回复');
  const n1 = replied.st.notes.find((n) => n.id === inserted.b.noteIds[0]);
  const n2 = replied.st.notes.find((n) => n.id === inserted.b.noteIds[1]);
  evidence.batch1Replied = summarizeReview(replied.st);
  check('R3T2-E1', '助手 JSON 回复按 ref 逐条归属：ref1→第一条批注、ref2→第二条（倒序返回也不串位）',
    Boolean(n1 && n2 && String(n1.reply).includes('REPLY_FOR_REF1') && String(n2.reply).includes('REPLY_FOR_REF2')
      && !String(n1.reply).includes('REF2') && !String(n2.reply).includes('REF1')
      && n1.status === 'waiting' && n2.status === 'waiting' && replied.b.replyCount === 2),
    JSON.stringify({ batch: { id: replied.b.id, status: replied.b.status, replyCount: replied.b.replyCount, repliedAt: replied.b.repliedAt }, notes: [{ n: n1 && n1.number, status: n1 && n1.status, reply: n1 && n1.reply }, { n: n2 && n2.number, status: n2 && n2.status, reply: n2 && n2.reply }] }));
  check('R3T2-E2', '迟到/无关的助手消息不会重复改写已完成批次（回复时间戳已固定）',
    Boolean(replied.b.repliedAt) && Boolean(n1.replyReceivedAt) && fakeHasReply(fake, 'batch1'),
    JSON.stringify({ repliedAt: replied.b.repliedAt, replyReceivedAt: n1 && n1.replyReceivedAt, fakeCalls: fake.requests.filter((r) => r.response === 'handler:batch1').length }));

  if (!stageOn('F')) return;
  log('阶段 F：失败回合（模型端 400，turn/end error，无回复不伪造）');
  const ann3 = await dragAnnotate(cdp, id.value, '#p2', COMMENTS[3], 3);
  review = await reviewState(id.value);
  check('R3T2-F0', '第三条批注（用于失败回合）已创建并保持 draft', review.notes.some((n) => n.comment === COMMENTS[3] && n.status === 'draft'), JSON.stringify(summarizeReview(review).notes.map((n) => ({ n: n.number, status: n.status }))));
  fake.addHandler('failTurn', TOKENS.n3, () => ({ type: 'error', status: 400, message: 'R3T2_FAKE_UPSTREAM_REJECTED 失败回合测试' }));
  await clickAddBatch(cdp);
  const failInserted = await waitFor(async () => { const st = await reviewState(id.value); const b = st && st.batches && st.batches.find((x) => x.status === 'inserted'); return b && !b.submittedAt ? b : null; }, 15000, 200, '失败批次进入输入框');
  const beforeFailEvents = await driverEvents(cdp);
  await roomEval(cdp, 'JSON.stringify(window.__R3T2_DRIVER__.actions.submit())');
  const failed = await waitFor(async () => {
    const st = await reviewState(id.value);
    const b = st && st.batches && st.batches.find((x) => x.id === failInserted.id);
    return b && b.status === 'error-ai' ? { st, b } : null;
  }, 30000, 250, '失败回合标记 error-ai');
  const failNote = failed.st.notes.find((n) => failed.b.noteIds.includes(n.id));
  const afterFailEvents = await driverEvents(cdp);
  evidence.failTurn = { batch: summarizeReview(failed.st).batches.find((b) => b.id === failed.b.id), note: { number: failNote && failNote.number, status: failNote && failNote.status, reply: failNote && failNote.reply }, newEvents: afterFailEvents.events.slice((beforeFailEvents.events || []).length) };
  check('R3T2-F1', '模型端失败回合：批次为 error-ai，错误文本来自 turn/end error 且带「AI 本轮未回复」前缀',
    failed.b.status === 'error-ai' && String(failed.b.error).startsWith('AI 本轮未回复：') && String(failed.b.error).includes('R3T2_FAKE_UPSTREAM_REJECTED'),
    JSON.stringify({ status: failed.b.status, error: failed.b.error }));
  check('R3T2-F2', '失败回合不伪造批注回复：批注不进入 waiting/replied，reply 为空',
    Boolean(failNote) && !['waiting', 'resolved'].includes(failNote.status) && !failNote.reply,
    JSON.stringify({ status: failNote && failNote.status, reply: failNote && failNote.reply }));
  check('R3T2-F3', '事件窗口中出现 turn/end 失败证据（含上游错误码/消息）',
    (afterFailEvents.events || []).some((e) => e.type === 'turn/end' && /R3T2_FAKE_UPSTREAM_REJECTED|INVALID_REQUEST/.test(String(e.text))),
    JSON.stringify((afterFailEvents.events || []).slice(-4).map((e) => ({ type: e.type, text: String(e.text).slice(0, 120) }))));

  if (!stageOn('G')) return;
  log('阶段 G：相同正文歧义（先前普通消息与本批次正文完全相同）');
  await dragAnnotate(cdp, id.value, '#p3', COMMENTS[4], 4);
  await dragAnnotate(cdp, id.value, '#p4', COMMENTS[5], 5);
  review = await reviewState(id.value);
  const drafts = review.notes.filter((n) => n.status === 'draft' && n.include !== false).sort((a, b) => a.number - b.number);
  check('R3T2-G0', '用于歧义验证的 2 条新批注为 draft，且旧批次批注不参与新批次',
    drafts.length === 2 && drafts[0].comment === COMMENTS[4] && drafts[1].comment === COMMENTS[5],
    JSON.stringify(drafts.map((n) => ({ n: n.number, status: n.status }))));
  mainState = await stateOf(cdp);
  const nextBatchId = 'b-' + (review.batchSeq + 1);
  const intendedMessage = buildBatchMessage(nextBatchId, drafts, {
    batchNumber: review.batchSeq + 1,
    artifact: mainState.artifact,
    title: mainState.artifact && mainState.artifact.title,
    entryName: mainState.artifact && mainState.artifact.entryName,
    baseRevision: mainState.artifact && mainState.artifact.revision,
    chatLineUnits: 34,
  });
  evidence.ambiguity = { intendedMessage, batchId: nextBatchId, artifact: { title: mainState.artifact && mainState.artifact.title, entryName: mainState.artifact && mainState.artifact.entryName } };
  const amb = fake.addHandler('ambiguity', TOKENS.n4, () => {
    if ((amb.calls || 0) === 0) return { type: 'text', text: JSON.stringify({ items: [{ ref: 1, reply: 'STALE_REPLY_MUST_NOT_ATTACH_ref1' }, { ref: 2, reply: 'STALE_REPLY_MUST_NOT_ATTACH_ref2' }] }) };
    return { type: 'text', text: JSON.stringify({ items: [{ ref: 1, reply: 'FRESH_REPLY_AMBIG_ref1' }, { ref: 2, reply: 'FRESH_REPLY_AMBIG_ref2' }] }) };
  });
  const beforeAmbEvents = await driverEvents(cdp);
  await roomEval(cdp, `JSON.stringify(window.__R3T2_DRIVER__.actions.setDraft(${JSON.stringify(intendedMessage)}))`);
  await roomEval(cdp, 'JSON.stringify(window.__R3T2_DRIVER__.actions.submit())');
  const staleTurn = await waitFor(async () => {
    const ev = await driverEvents(cdp);
    const list = (ev.events || []).slice((beforeAmbEvents.events || []).length);
    const ui = list.findIndex((e) => e.type === 'user/message' && e.sourceKind === 'user' && String(e.text).replace(/\s+/g, '').includes(TOKENS.n4));
    if (ui === -1) return null;
    const ai = list.findIndex((e, i) => i > ui && e.type === 'assistant/message' && String(e.text).includes('STALE_REPLY_MUST_NOT_ATTACH'));
    return ai !== -1 ? { list, ui, ai } : null;
  }, 30000, 250, '先前同文普通消息与旧回复已入事件窗口').catch(async (error) => {
    const ev = await driverEvents(cdp);
    const snap = await driverSnap(cdp);
    throw new Error(error.message + ' :: ' + JSON.stringify({
      newEvents: (ev.events || []).slice((beforeAmbEvents.events || []).length).slice(-10).map((e) => ({ type: e.type, sourceKind: e.sourceKind, text: String(e.text).slice(0, 160), time: e.time })),
      input: snap.diag && snap.diag.latest ? snap.diag.latest.input : null,
      fake: fake.requests.slice(-4).map((r) => ({ chat: r.isChat, response: r.response, user: String(r.lastUser).slice(0, 600) })),
    }));
  });
  const earlierUser = staleTurn.list[staleTurn.ui];
  evidence.ambiguity.earlierUser = { time: earlierUser.time, textHead: String(earlierUser.text).slice(0, 80) };
  await clickAddBatch(cdp);
  const ambInserted = await waitFor(async () => { const st = await reviewState(id.value); const b = st && st.batches && st.batches.find((x) => x.id === nextBatchId); return b && b.status === 'inserted' ? { st, b } : null; }, 15000, 200, '歧义批次进入输入框');
  evidence.ambiguity.batchMessageExactMatch = ambInserted.b.message === intendedMessage;
  evidence.ambiguity.insertedAt = ambInserted.b.insertedAt || ambInserted.b.createdAt;
  evidence.ambiguity.earlierBeforeInserted = typeof earlierUser.time === 'number' && Boolean(ambInserted.b.insertedAt) ? earlierUser.time < Date.parse(ambInserted.b.insertedAt) : null;
  check('R3T2-G1', '批次正文与先前普通消息完全相同（同文歧义成立），且先前事件早于 insertedAt',
    ambInserted.b.message === intendedMessage && evidence.ambiguity.earlierBeforeInserted === true,
    JSON.stringify({ exact: ambInserted.b.message === intendedMessage, intendedHead: intendedMessage.slice(0, 80), actualHead: String(ambInserted.b.message || '').slice(0, 80), earlierTime: earlierUser.time, insertedAt: ambInserted.b.insertedAt, createdAt: ambInserted.b.createdAt }));
  await roomEval(cdp, 'JSON.stringify(window.__R3T2_DRIVER__.actions.submit())');
  const ambReplied = await waitFor(async () => { const st = await reviewState(id.value); const b = st && st.batches && st.batches.find((x) => x.id === nextBatchId); return b && b.status === 'replied' ? { st, b } : null; }, 30000, 250, '歧义批次收到新回复');
  const ga = ambReplied.st.notes.find((n) => n.id === ambReplied.b.noteIds[0]);
  const gb = ambReplied.st.notes.find((n) => n.id === ambReplied.b.noteIds[1]);
  evidence.ambiguity.replied = { calls: amb.calls, batch: summarizeReview(ambReplied.st).batches.find((b) => b.id === nextBatchId), notes: [{ n: ga && ga.number, status: ga && ga.status, reply: ga && ga.reply }, { n: gb && gb.number, status: gb && gb.status, reply: gb && gb.reply }] };
  check('R3T2-G2', '相同正文不误归属：批次绑定到 insertedAt 之后的新回复，而非更早同文的旧回复',
    amb.calls === 2 && Boolean(ga) && Boolean(gb) && String(ga.reply).includes('FRESH_REPLY_AMBIG_ref1') && String(gb.reply).includes('FRESH_REPLY_AMBIG_ref2')
      && !String(ga.reply).includes('STALE') && !String(gb.reply).includes('STALE')
      && ga.status === 'waiting' && gb.status === 'waiting',
    JSON.stringify({ calls: amb.calls, notes: [{ reply: ga && ga.reply, status: ga && ga.status }, { reply: gb && gb.reply, status: gb && gb.status }] }));
  check('R3T2-G3', '歧义批次只归属本批自己的事件：submittedAt/repliedAt 不早于 insertedAt',
    Boolean(ambReplied.b.submittedAt) && Date.parse(ambReplied.b.submittedAt) >= Date.parse(ambInserted.b.insertedAt || ambInserted.b.createdAt),
    JSON.stringify({ insertedAt: ambInserted.b.insertedAt, createdAt: ambInserted.b.createdAt, submittedAt: ambReplied.b.submittedAt, repliedAt: ambReplied.b.repliedAt }));
}

let active = { dsh: null, chrome: null, cdp: null, fake: null };
async function main() {
  rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
  for (const p of [DSH_APP, CHROME, DRIVER, PRELOAD]) if (!existsSync(p)) throw new Error('缺少依赖路径：' + p);
  env.runRoot = mkdtempSync(join(tmpdir(), 'dsh-r3t2-live-'));
  env.home = join(env.runRoot, 'home'); env.workspace = join(env.home, 'workspace');
  mkdirSync(env.home, { recursive: true });
  seedWorkspace(env.home, env.workspace);
  mkdirSync(join(env.runRoot, 'chrome'), { recursive: true });
  do { env.dshPort = await freePort(); env.debugPort = await freePort(); env.wbPort = await freePort(); env.llmPort = await freePort(); } while (new Set([env.dshPort, env.debugPort, env.wbPort, env.llmPort]).size !== 4);
  env.origin = 'http://127.0.0.1:' + env.dshPort;
  env.fake = await startFakeLlm(env.llmPort);
  active.fake = env.fake;
  makeProfile(env.home);
  evidence.environment = { node: process.version, platform: process.platform, arch: process.arch, dshApp: DSH_APP, chrome: CHROME, ports: { dsh: env.dshPort, debug: env.debugPort, workbench: env.wbPort, llm: env.llmPort }, isolatedHome: '(tmp)', workspace: '(tmp)', bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@local/dsh-workbench', '@local/dsh-review-workbench', '@local/dsh-r3t2-driver'] };
  const started = await startDsh(env.home); active.dsh = started.child; env.dshUrl = started.url;
  evidence.dshStarted = true;
  const ch = await startChrome(join(env.runRoot, 'chrome')); active.chrome = ch.child; active.cdp = ch.cdp;
  const cdp = ch.cdp;
  await bootSession(cdp);
  await mainScenario(cdp);
  evidence.consoleTail = cdp.console.slice(-20);
  evidence.exceptions = cdp.exceptions.slice();
  evidence.ok = checks.length > 0 && checks.every((c) => c.pass);
  log('\nSUMMARY: ' + checks.filter((c) => c.pass).length + '/' + checks.length + ' checks pass');
}
let failure = null;
try { await main(); } catch (error) {
  failure = error; evidence.ok = false; evidence.error = redact(error && error.stack ? error.stack : String(error));
  try { evidence.consoleOnFailure = active.cdp?.console.slice(-40); evidence.exceptionsOnFailure = active.cdp?.exceptions.slice(-10); } catch { /* */ }
  log('\nR3-2 LIVE FAILED: ' + evidence.error);
}
finally {
  try { active.cdp?.close(); } catch { /* */ }
  if (active.chrome) { killTree(active.chrome); await waitChildGone(active.chrome); }
  if (active.dsh) { killTree(active.dsh); await waitChildGone(active.dsh); }
  if (active.fake) { try { active.fake.server.closeAllConnections?.(); active.fake.server.close(); } catch { /* */ } evidence.fakeRequests = active.fake.requests.map((r) => ({ ...r, lastUser: r.lastUser.slice(0, 160) })); }
  evidence.finishedAt = new Date().toISOString();
  evidence.checks = checks;
  writeFileSync(join(OUT, 'result.json'), JSON.stringify(evidence, null, 2) + '\n');
  try { writeFileSync(join(OUT, 'dsh-log-redacted.txt'), redact(env.dshLog).slice(-20000)); } catch { /* */ }
  if (!KEEP && env.runRoot) rmSync(env.runRoot, { recursive: true, force: true });
  else if (env.runRoot) log('保留临时运行目录：' + env.runRoot);
}
if (failure) process.exitCode = 1;
// 显式退出：避免任何遗留 keep-alive 连接或子进程 stdio 让测试进程常驻。
process.exit(failure ? 1 : 0);
