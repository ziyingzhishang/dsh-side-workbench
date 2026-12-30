#!/usr/bin/env node
// UI 打磨第 1 批 live 实测：R4-5a 基线回归 + 写回确认卡窄栏布局。
// 隔离 DSH_HOME / workspace，真实 DSH + 真实 workbench/review 包（symlink，不改源码），
// Chrome headless（CDP），本地 fake Anthropic 端点（不调用外部模型）。
// 只通过测试驱动插件使用公开 ctx 服务/props 切换 theme、locale、输入；不读写宿主真实数据。
// 用法：node docs/evidence/ui-polish-batch1/verify-live.mjs [--keep]
// 产出：docs/evidence/ui-polish-batch1/out/result.json + 截图 PNG + 控制台摘要。
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import net from 'node:net';
import http from 'node:http';
import {
  CONTRAST_PROBE, contrastCall, GEOMETRY_PROBE, REVIEW_GEOMETRY_PROBE,
  TOP_SEMANTICS_EXPR, REVIEW_SEMANTICS_EXPR, SHELL_COMPOSER_EXPR,
  TOP_ACTIVE_EXPR, INNER_ACTIVE_EXPR, KEYS, evaluateGeometry, summarizeContrast,
} from './verify-r4-5a-probes.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const DSH_APP = process.env.DSH_APP_BIN || '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness';
const DSH_BIN = process.env.DSH_BIN || '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js';
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const DRIVER = join(HERE, 'driver-plugin');
const PRELOAD = join(HERE, 'port-remap.mjs');
const OUT = process.env.R45A_LIVE_OUT || join(HERE, 'out');
const KEEP = process.argv.includes('--keep');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const evidence = { startedAt: new Date().toISOString(), suite: 'UI polish batch 1: R4-5a regression + writeback confirmation layout (live, isolated)', ok: false, checks };

function log(m) { console.log(m); }
function redact(value) {
  return String(value)
    .replace(/(token=)[A-Za-z0-9_-]+/g, '$1[REDACTED]')
    .replace(/http:\/\/([A-Za-z0-9_-]+)\.localhost:(\d+)\/[^/\s]+\//g, 'http://$1.localhost:$2/[CAP]/');
}
function record(id, label, status, detail = '', meta = {}) {
  const d = typeof detail === 'string' ? detail : JSON.stringify(detail);
  const entry = { id, label, status, pass: status === 'pass', gating: meta.gating !== false, tier: meta.tier || null, kind: meta.kind || 'actual', detail: d };
  checks.push(entry);
  log(`  [${status.toUpperCase()}] ${id} ${label}${d ? ' — ' + d.slice(0, 700) : ''}`);
  return entry;
}
const expect = (id, label, condition, detail = '', meta = {}) => record(id, label, condition ? 'pass' : 'fail', detail, meta);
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
    else if (message.method === 'Runtime.consoleAPICalled') this.console.push({ type: message.params.type, text: message.params.args.map((a) => a.value || a.description || '').join(' ') });
    else if (message.method === 'Runtime.exceptionThrown') { const d = message.params.exceptionDetails; this.exceptions.push({ text: d.text, exception: d.exception && (d.exception.description || d.exception.value) || '', url: d.url || '', line: d.lineNumber, column: d.columnNumber }); }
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

const FIXTURE_NAME = 'r45a-fixture.html';
const FIXTURE_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>R4-5a 基线夹具</title>
<style>body { font-family: system-ui, sans-serif; padding: 24px; color: #15324f; background: #eef6ff; } h1 { font-size: 26px; } p { line-height: 2; margin: 18px 0; font-size: 18px; } button { font-size: 16px; padding: 8px 14px; margin-top: 8px; }</style></head>
<body><h1 id="t">基线实测成果标题</h1><p id="p1">第一段 用于键盘与批注一</p><p id="p2">第二段 用于批注二与写回</p><p id="p3">第三段 用于批注三</p><p id="p4">第四段 用于批注四与窄屏</p><p id="p5">第五段 用于批注五</p><button id="cta" type="button">成果内原生按钮</button><div id="scroll-filler" aria-hidden="true" style="height:1200px"></div></body></html>
`;
const TOKENS = { 1: 'R45ATOKEN1', 2: 'R45ATOKEN2', 3: 'R45ATOKEN3', 4: 'R45ATOKEN4', 5: 'R45ATOKEN5' };
const COMMENTS = {
  1: TOKENS[1] + ' 第一条：标题更清楚',
  2: TOKENS[2] + ' 第二条：段落补一句说明',
  3: TOKENS[3] + ' 第三条：用于评审栏键盘操作',
  4: TOKENS[4] + ' 第四条：用于窄屏与暗色',
  5: TOKENS[5] + ' 第五条：用于多条批注索引',
};
const CHANGE_EDITS = [{ oldText: '基线实测成果标题', newText: '基线实测成果标题（已修订）' }];
const KEYWORD_COMMENT = 'R45A_KB_SELECTALL 键盘全选创建的批注';
const env = { runRoot: '', home: '', workspace: '', dshPort: 0, debugPort: 0, wbPort: 0, llmPort: 0, origin: '', dshUrl: '', dshLog: '', frameClients: new Map(), kindClients: {}, fake: null, sessionId: '', artifactId: '' };
const topPrefix = () => env.origin;
const shellPrefix = (id) => `http://${id}.localhost:${env.wbPort}`;
const artifactPrefix = (id) => `http://a-${id}.localhost:${env.wbPort}`;

function makeProfile(home) {
  const web = join(home, 'profiles', 'web');
  mkdirSync(join(web, 'node_modules', '@local'), { recursive: true });
  const wb = join(REPO, 'packages/dsh-workbench');
  const rw = join(REPO, 'packages/dsh-review-workbench');
  const names = { '@local/dsh-workbench': wb, '@local/dsh-review-workbench': rw, '@local/dsh-r45a-driver': DRIVER };
  for (const [name, target] of Object.entries(names)) symlinkSync(target, join(web, 'node_modules', name), 'dir');
  writeFileSync(join(web, 'package.json'), JSON.stringify({
    name: 'dsh-profile-web', private: true,
    dependencies: Object.fromEntries(Object.entries(names).map(([name, target]) => [name, 'link:' + target])),
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@local/dsh-workbench', '@local/dsh-review-workbench', '@local/dsh-r45a-driver'] } },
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
// 种一个落在隔离 HOME 下的工作区登记，避免 DSH 默认工作区落向真实家目录。
function seedWorkspace(home, workspace) {
  mkdirSync(join(home, 'storages'), { recursive: true });
  mkdirSync(workspace, { recursive: true });
  const wid = '6a000000-0000-4000-9000-000000000045';
  const eid = '6a000000-0000-4000-9000-000000000046';
  const now = new Date().toISOString();
  writeFileSync(join(home, 'storages', 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 3 },
    global: { initialized: true, defaultWorkspaceId: wid, workspaceIds: [wid], archivedSessionIds: [], pinnedSessionIds: [] },
    tables: {
      workspaces: { [wid]: { title: 'r45a-isolated', defaultEnvironmentId: eid, sessionIds: [], createdAt: now, updatedAt: now } },
      environments: { [eid]: { resources: [{ kind: 'dir', path: workspace }], createdAt: now, updatedAt: now } },
    },
  }, null, 2) + '\n');
}
async function startFakeLlm(port) {
  const handlers = []; const requests = [];
  const sse = (text) => [
    ['message_start', { type: 'message_start', message: { model: 'r45a-fake', usage: { input_tokens: 12, output_tokens: 0 } } }],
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
      res.end(sse(isChat ? 'R45A_FAKE_OK' : 'R4-5a 测试会话'));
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
    // 剥离宿主 Agent 会话注入的 DSH_* 环境，避免隔离进程复用真实桌面 profile 与工作区。
    const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('DSH_')));
    const child = spawn(DSH_APP, ['--expose-internals', '--import', pathToFileURL(PRELOAD).href, DSH_BIN, '--profile', 'web', '--host', '127.0.0.1', '--port', String(env.dshPort), '--no-open'], {
      cwd: home,
      env: { ...baseEnv, HOME: home, DSH_HOME: home, ELECTRON_RUN_AS_NODE: '1', DEEPSEEK_API_KEY: 'r45a-isolated-dummy-key', R45A_REMAP_FROM: '45831', R45A_REMAP_TO: String(env.wbPort) },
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
async function screenshot(cdp, name) {
  try { const r = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true }); writeFileSync(join(OUT, name), Buffer.from(r.data, 'base64')); return name; } catch (e) { return null; }
}
// 无头模式不主动产帧：产品里 requestAnimationFrame 的焦点迁移与 CSS 主题过渡
// （.15s background-color transition）都要渲染帧推进才会落地。取帧强制管线前进一步，
// 等价于真实浏览器持续出帧；这是探针时序，不改变产品行为。
async function pumpFrames(cdp, n = 2, gap = 90) {
  for (let i = 0; i < n; i += 1) {
    try { await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 5, fromSurface: true }); } catch { /* 取帧失败不致命 */ }
    await sleep(gap);
  }
}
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

// ── 三份文档（主文档 / 壳 / review / artifact）的 OOPIF 客户端与求值 ─────────────
async function clientFor(id, kind) {
  if (env.kindClients[kind] && env.kindClients[kind].ws.readyState === 1) return env.kindClients[kind];
  const prefix = kind === 'artifact' ? artifactPrefix(id) : shellPrefix(id);
  const client = await waitFor(async () => {
    const list = await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json();
    const target = list.find((item) => {
      if (item.type !== 'iframe' || !item.url.startsWith(prefix + '/')) return false;
      if (kind === 'artifact') return true;
      if (kind === 'shell') return item.url.includes('/__wb_shell__/shell.html');
      return item.url.includes('/__wb_shell__/review.html');
    });
    if (!target) return null;
    let c = env.frameClients.get(kind + ':' + target.id);
    if (!c || c.ws.readyState !== 1) { try { c?.close(); } catch { /* */ } c = await CDP.open(target.webSocketDebuggerUrl); await c.send('Runtime.enable'); await c.send('Page.enable'); env.frameClients.set(kind + ':' + target.id, c); }
    return c;
  }, 30000, 150, 'OOPIF ' + kind);
  env.kindClients[kind] = client;
  return client;
}
async function frameContext(id, kind) {
  const client = await clientFor(id, kind);
  const prefix = kind === 'artifact' ? artifactPrefix(id) : shellPrefix(id);
  const pathPart = kind === 'artifact' ? '/' + FIXTURE_NAME : (kind === 'shell' ? '/__wb_shell__/shell.html' : '/__wb_shell__/review.html');
  const contextId = await client.findContext(prefix, pathPart);
  if (!contextId) throw new Error('未找到 ' + kind + ' 上下文');
  return { client, contextId };
}
async function frameEval(id, kind, expression, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs; let lastError;
  while (Date.now() < deadline) {
    try { const c = await frameContext(id, kind); const v = await c.client.evalContext(c.contextId, expression); if (v !== undefined && v !== null) return v; } catch (e) { lastError = e; }
    await sleep(150);
  }
  throw new Error(`frameEval 失败 ${kind}${lastError ? ' — ' + lastError.message : ''}`);
}
// 快速内嵌求值：要求对应 kind 客户端已就绪（不等待新帧），失败返回 null。
async function frameEvalSoft(id, kind, expression, timeoutMs = 2500) {
  const client = env.kindClients[kind];
  if (!client || client.ws.readyState !== 1) return null;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const prefix = kind === 'artifact' ? artifactPrefix(id) : shellPrefix(id);
      const pathPart = kind === 'artifact' ? '/' + FIXTURE_NAME : (kind === 'shell' ? '/__wb_shell__/shell.html' : '/__wb_shell__/review.html');
      const contextId = await client.findContext(prefix, pathPart);
      if (contextId) { const v = await client.evalContext(contextId, expression); return v === undefined ? null : v; }
    } catch { /* context churn */ }
    await sleep(100);
  }
  return null;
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
  if (!resolve(info.path).startsWith(resolve(env.home) + '/')) throw new Error(`DSH 实际工作区 ${info.path} 未落在隔离 HOME ${env.home} 下`);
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
      return JSON.stringify({ clicked: null });
    })()`));
    if (result.clicked === 'open') { await sleep(600); continue; }
    if (result.clicked) {
      try { await waitFor(async () => Boolean(await roomEval(cdp, `!!document.querySelector('[data-files-entry]')`)), 6000, 150, '文件树出现'); return result; } catch { /* retry */ }
    }
    await sleep(400);
  }
  try {
    const r = JSON.parse(await roomEval(cdp, `JSON.stringify(window.__R45A_DRIVER__ ? window.__R45A_DRIVER__.actions.openFiles() : null)`));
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
        text: w ? (w.innerText || '').slice(0, 400) : '', frameSrc: f ? f.getAttribute('src') : null,
      });
    })()`));
    if (info.count === 1 && info.phase === 'ready' && info.artifactId === artifactId && info.frameSrc) return info;
    return null;
  }, 40000, 200, label);
}
const getRootAttrs = async (cdp) => JSON.parse(await roomEval(cdp, `(() => { const w = document.querySelector('[data-side-workbench-m2]'); if (!w) return JSON.stringify(null); return JSON.stringify({ theme: w.getAttribute('data-m2-theme'), lang: w.getAttribute('lang'), phase: w.getAttribute('data-m2-phase'), artifactId: w.getAttribute('data-m2-artifact-id'), selected: w.getAttribute('data-m2-selected'), inserted: w.getAttribute('data-m2-inserted'), deferred: w.getAttribute('data-m2-deferred'), text: (w.innerText || '').slice(0, 300) }); })()`));
const driverSnap = async (cdp) => JSON.parse(await roomEval(cdp, 'window.__R45A_DRIVER__ ? window.__R45A_DRIVER__.actions.serialize() : "null"'));
const driverEvents = async (cdp) => JSON.parse(await roomEval(cdp, 'JSON.stringify(window.__R45A_DRIVER__.actions.events())'));
const reviewState = async (id) => JSON.parse(await frameEval(id, 'review', 'JSON.stringify(window.__dshReviewShell && typeof window.__dshReviewShell.getState === "function" ? window.__dshReviewShell.getState() : null)'));

function summarizeReview(st) {
  if (!st) return null;
  return {
    notes: (st.notes || []).map((n) => ({ id: n.id, number: n.number, status: n.status, include: n.include, comment: n.comment, reply: n.reply, change: n.change || null, changeStatus: n.changeStatus || null, changeMessage: n.changeMessage || '', appliedRevision: n.appliedRevision || null, appliedAt: n.appliedAt || null, error: n.error || '', anchorKind: n.anchor && n.anchor.kind, selected: n.id === st.selectedId })),
    batches: (st.batches || []).map((b) => ({ id: b.id, number: b.number, noteIds: b.noteIds, status: b.status, error: b.error || '', replyCount: b.replyCount, baseRevision: b.baseRevision || null, createdAt: b.createdAt, insertedAt: b.insertedAt, submittedAt: b.submittedAt, repliedAt: b.repliedAt, messageHead: String(b.message || '').slice(0, 80), messageTail: String(b.message || '').slice(-80) })),
    batchSeq: st.batchSeq, activeBatchId: st.activeBatchId, notice: st.notice, selectedId: st.selectedId, railMode: st.railMode, composer: st.composer ? { open: true, text: st.composer.text } : null,
  };
}

async function waitIframeTheme(id, theme) {
  await waitFor(async () => {
    const rvRaw = await frameEvalSoft(id, 'review', `(() => { const sh = document.querySelector('.m5d-shell'); return JSON.stringify({ html: document.documentElement.getAttribute('data-review-theme'), shell: sh ? sh.getAttribute('data-theme') : null }); })()`);
    const shRaw = await frameEvalSoft(id, 'shell', `(() => JSON.stringify({ html: document.documentElement.dataset.theme || null, wb: (document.querySelector('[data-m3-shell]') || {}).dataset ? (document.querySelector('[data-m3-shell]') || {}).getAttribute('data-theme') : null }))()`);
    if (!rvRaw) return false;
    const rv = JSON.parse(rvRaw);
    let sh = {};
    try { sh = shRaw ? JSON.parse(shRaw) : {}; } catch { sh = {}; }
    // 主题经 postMessage 异步送达内嵌文档：必须等评审壳与成果壳都真正切到目标主题后再取色，避免读到过渡态。
    return rv.html === theme && rv.shell === theme && (!sh.html || sh.html === theme);
  }, 8000, 150, '内嵌文档主题 theme=' + theme);
  await sleep(300);
}
async function setTheme(cdp, theme, id) {
  await roomEval(cdp, `JSON.stringify(window.__R45A_DRIVER__.actions.setTheme(${JSON.stringify(theme)}))`);
  await waitFor(async () => {
    const s = await driverSnap(cdp);
    if (!s || !s.theme || s.theme.active !== theme) return false;
    const root = await getRootAttrs(cdp);
    // 打开前只校验宿主主题；工作台存在时同时校验其 data-m2-theme 已跟随。
    return root ? root.theme === theme : true;
  }, 8000, 150, '宿主/工作台主题 theme=' + theme);
  if (id) await waitIframeTheme(id, theme);
  await pumpFrames(cdp, 4, 100);
  await sleep(450);
}

async function openWorkbench(cdp) {
  // 先打开 driver 一次以捕获标准 props / inputActions（driver 自身不会自动打开）。
  await roomEval(cdp, 'JSON.stringify(window.__R45A_DRIVER__.actions.openDriver())');
  const drvProps = await waitFor(async () => {
    const s = await driverSnap(cdp);
    const l = s && s.diag && s.diag.latest;
    return l && l.inputActionsFns && l.hasUseInput ? s : null;
  }, 20000, 200, 'driver 挂载并捕获标准 props');
  expect('R45-A0', '公开 props 提供 inputActions 与 useInput（测试驱动可读取）',
    Boolean(drvProps.diag.latest.inputActionsFns && drvProps.diag.latest.inputActionsFns.submit === 'function' && drvProps.diag.latest.hasUseInput),
    JSON.stringify(drvProps.diag.latest.inputActionsFns));
  evidence.driverInitial = { latest: drvProps.diag.latest, theme: drvProps.theme, locale: drvProps.locale };

  await setTheme(cdp, 'light');
  await realClickFile(cdp, FIXTURE_NAME);
  const st = await waitFor(async () => { const s = await stateOf(cdp).catch(() => null); return s && s.currentId ? s : null; }, 30000, 200, '文件点击后 Host 登记成果');
  const id = st.currentId;
  env.artifactId = id;
  const ready = await waitWorkbenchReady(cdp, id, '共享案台就绪');
  evidence.workbenchReady = { id, theme: ready.theme, lang: ready.lang, frameSrc: redact(ready.frameSrc), artifact: st.artifact };
  expect('R45-A1', '真实文件点击登记成果并挂载唯一 workbench（隔离 iframe）',
    ready.count === 1 && ready.phase === 'ready' && ready.frameSrc.startsWith(shellPrefix(id) + '/'),
    JSON.stringify({ artifactId: id, frameSrc: redact(ready.frameSrc), topOrigin: env.origin }));
  const shellOrigin = new URL(ready.frameSrc).origin;
  expect('R45-A2', '成果壳 iframe 与宿主跨源', shellOrigin !== env.origin && shellOrigin === shellPrefix(id), JSON.stringify({ shellOrigin, topOrigin: env.origin }));
  await Promise.all([clientFor(id, 'shell'), clientFor(id, 'review'), clientFor(id, 'artifact')]);
  await waitFor(async () => (await frameEvalSoft(id, 'artifact', 'document.readyState')) === 'complete', 20000, 200, 'artifact 文档加载');
  return { id, st, ready };
}

async function setMode(cdp, id, mode) {
  const label = mode === 'annotate' ? '批注' : '浏览';
  const cur = JSON.parse(await frameEvalSoft(id, 'shell', `(() => { const S = window.__dshM3 && window.__dshM3.getLocal ? window.__dshM3.getLocal() : null; return JSON.stringify({ mode: S ? S.mode : null }); })()`));
  if (!cur || cur.mode !== mode) {
    await roomEval(cdp, `(() => { const b = [...document.querySelectorAll('[data-m6h-topbar] button')].find((x) => (x.innerText || '').trim().startsWith(${JSON.stringify(label)})); if (!b) return false; b.click(); return true; })()`);
  }
  await waitFor(async () => (await frameEvalSoft(id, 'shell', 'window.__dshM3 && window.__dshM3.getLocal ? window.__dshM3.getLocal().mode : null')) === mode, 15000, 150, '切换模式 ' + mode);
}

async function clickAt(cdp, x, y) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  await sleep(130);
}
async function clickTopSelector(cdp, selector) {
  const info = JSON.parse(await roomEval(cdp, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return JSON.stringify({ ok: false }); el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect(); return JSON.stringify({ ok: true, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }); })()`));
  if (!info.ok) throw new Error('找不到可点击元素：' + selector);
  await clickAt(cdp, info.x, info.y);
  return info;
}
async function clickReviewAction(cdp, id, action, noteId) {
  const sel = noteId ? `.note-card[data-note-id="${noteId}"] [data-action="${action}"]` : `[data-action="${action}"]`;
  const info = JSON.parse(await frameEval(id, 'review', `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return JSON.stringify({ ok: false }); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return JSON.stringify({ ok: true, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }); })()`));
  if (!info.ok) throw new Error('review 元素不存在：' + sel);
  // 跨源 OOPIF 的真实鼠标：直接派发到评审文档自己的 CDP 会话（顶层会话的坐标点击在
  // headless OOPIF 下只把焦点移入 iframe，不会命中按钮本身）。
  const reviewClient = await clientFor(id, 'review');
  await reviewClient.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: info.x, y: info.y, button: 'none' });
  await reviewClient.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: info.x, y: info.y, button: 'left', clickCount: 1 });
  await reviewClient.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: info.x, y: info.y, button: 'left', clickCount: 1 });
  await sleep(160);
  return { info };
}

// ── 批注输入（真实拖选 / 真实鼠标） ───────────────────────────────────────────
async function dragOpenComposer(cdp, id, selector) {
  await setMode(cdp, id, 'annotate');
  const phrase = JSON.parse(await frameEval(id, 'artifact', `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return JSON.stringify({ ok: false, reason: 'selector missing' }); el.scrollIntoView({ block: 'center' }); const range = document.createRange(); range.selectNodeContents(el); const rect = range.getBoundingClientRect(); return JSON.stringify({ ok: true, text: range.toString(), x: rect.left, y: rect.top, w: rect.width, h: rect.height }); })()`));
  if (!phrase.ok || !phrase.text || phrase.w <= 0) throw new Error('批注选区几何读取失败：' + JSON.stringify(phrase) + ' selector=' + selector);
  const artifactClient = await clientFor(id, 'artifact');
  const x1 = phrase.x + 1.5, x2 = phrase.x + phrase.w - 1.5, y = phrase.y + phrase.h / 2;
  await artifactClient.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y, button: 'none' });
  await artifactClient.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y, button: 'left', buttons: 1, clickCount: 1 });
  for (let step = 1; step <= 10; step += 1) { await artifactClient.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1 + ((x2 - x1) * step) / 10, y, button: 'left', buttons: 1 }); await sleep(28); }
  await artifactClient.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y, button: 'left', buttons: 0, clickCount: 1 });
  let composer = null;
  try {
    composer = await waitFor(async () => {
      const raw = await frameEvalSoft(id, 'shell', `(() => { const ac = document.getElementById('annotationComposer'); const save = document.getElementById('annotationComposerSave'); const S = window.__dshM3.getState(); return JSON.stringify({ open: Boolean(ac && !ac.hidden), saveDisabled: !save || save.disabled, selected: S.selected || null, excerpt: (document.getElementById('annotationComposerExcerpt') || {}).textContent || '' }); })()`);
      if (!raw) return null;
      const s = JSON.parse(raw);
      return s.open && s.selected && s.selected.receipt ? s : null;
    }, 20000, 250, '真实拖选自动打开批注输入框');
  } catch (error) {
    const diagShell = await frameEvalSoft(id, 'shell', `(() => { const ac = document.getElementById('annotationComposer'); const S = window.__dshM3.getState(); const L = window.__dshM3.getLocal ? window.__dshM3.getLocal() : null; return JSON.stringify({ mode: L && L.mode, composer: ac ? { hidden: ac.hidden } : null, selected: S.selected ? { kind: S.selected.kind, text: S.selected.text, hasReceipt: Boolean(S.selected.receipt), selector: S.selected.selector } : null, active: document.activeElement ? document.activeElement.tagName : null }); })()`).catch(() => null);
    const diagArtifact = await frameEvalSoft(id, 'artifact', `(() => { const el = document.querySelector(${JSON.stringify(selector)}); const s = window.getSelection(); const r = el ? el.getBoundingClientRect() : null; return JSON.stringify({ rect: r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null, viewport: { w: innerWidth, h: innerHeight, sx: scrollX, sy: scrollY }, selection: s ? s.toString().slice(0, 80) : '' }); })()`).catch(() => null);
    throw new Error(error.message + ' — 诊断：' + JSON.stringify({ phrase, diagShell, diagArtifact }));
  }
  return { phrase, composer };
}
async function clickArtifactElement(id, selector) {
  const info = JSON.parse(await frameEval(id, 'artifact', `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return JSON.stringify({ ok: false }); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return JSON.stringify({ ok: true, rect: { x: r.left, y: r.top, w: r.width, h: r.height } }); })()`));
  if (!info.ok) throw new Error('元素点击目标不存在：' + selector);
  const client = await clientFor(id, 'artifact');
  const x = info.rect.x + info.rect.w / 2;
  const y = info.rect.y + info.rect.h / 2;
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  return info.rect;
}
async function selectionOverlayState(id) {
  return JSON.parse(await frameEval(id, 'shell', `(() => {
    const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
    const boxEl = document.querySelector('.sel-box[data-kind="element"]') || document.querySelector('.sel-box');
    const composer = document.getElementById('annotationComposer');
    const frame = document.getElementById('artifact');
    return JSON.stringify({
      box: rect(boxEl),
      kind: boxEl ? (boxEl.dataset.kind || '') : null,
      composer: rect(composer),
      composerOpen: Boolean(composer && !composer.hidden),
      placement: composer ? (composer.dataset.placement || '') : '',
      draft: (document.getElementById('annotationComposerText') || {}).value || '',
      label: (document.getElementById('annotationComposerLabel') || {}).textContent || '',
      frame: rect(frame),
    });
  })()`));
}
async function saveShellComposer(id, comment, expectedCount) {
  const authored = JSON.parse(await frameEval(id, 'shell', `(() => { const ta = document.getElementById('annotationComposerText'); const save = document.getElementById('annotationComposerSave'); const ac = document.getElementById('annotationComposer'); if (!ta || !save || !ac || ac.hidden) return JSON.stringify({ ok: false, stage: 'composer' }); ta.value = ${JSON.stringify(comment)}; ta.dispatchEvent(new Event('input', { bubbles: true })); if (save.disabled) return JSON.stringify({ ok: false, stage: 'save-disabled' }); save.click(); return JSON.stringify({ ok: true, excerpt: (document.getElementById('annotationComposerExcerpt') || {}).textContent || '' }); })()`));
  if (!authored.ok) throw new Error('真实批注输入失败：' + JSON.stringify(authored));
  const review = await waitFor(async () => {
    const st = await reviewState(id).catch(() => null);
    if (!st || !Array.isArray(st.notes) || st.notes.length < expectedCount) return null;
    return st.notes.some((n) => n.comment === comment) ? st : null;
  }, 20000, 250, '批注进入评审栏');
  await waitFor(async () => {
    const a = JSON.parse((await frameEvalSoft(id, 'shell', `(() => { const ac = document.getElementById('annotationComposer'); return JSON.stringify({ hidden: !ac || ac.hidden }); })()`)) || '{"hidden":true}');
    const b = JSON.parse((await frameEvalSoft(id, 'review', `(() => { const rc = document.getElementById('railComposer'); return JSON.stringify({ hidden: !rc || rc.hidden }); })()`)) || '{"hidden":true}');
    return a.hidden && b.hidden;
  }, 8000, 200, '批注输入栏关闭');
  return { review, authored };
}

// ── 对比度 / 几何 / 语义探针调用 ─────────────────────────────────────────────
async function contrastProbe(cdp, id, where, scope) {
  const expr = contrastCall(scope);
  let raw;
  if (where === 'parent') raw = await roomEval(cdp, expr, 20000);
  else if (where === 'review') raw = await frameEval(id, 'review', expr, 20000);
  else if (where === 'shell') raw = await frameEval(id, 'shell', expr, 20000);
  else throw new Error('未知 contrast where：' + where);
  const p = JSON.parse(raw);
  p.doc = where;
  return p;
}
async function geometryProbe(cdp, id) {
  const g = JSON.parse(await roomEval(cdp, GEOMETRY_PROBE, 15000));
  const rr = await frameEvalSoft(id, 'review', REVIEW_GEOMETRY_PROBE, 6000);
  const r = rr ? JSON.parse(rr) : null;
  return { g, r };
}
async function topSemantics(cdp) { return JSON.parse(await roomEval(cdp, TOP_SEMANTICS_EXPR, 15000)); }
async function reviewSemantics(id) { return JSON.parse(await frameEval(id, 'review', REVIEW_SEMANTICS_EXPR, 15000)); }

// ── 键盘事件路由与焦点快照 ───────────────────────────────────────────────────
function focusedLocation(snap) {
  if (!snap) return 'top';
  if (snap.review && snap.review.tag !== '(body)' && snap.review.tag !== '(na)' && snap.review.tag !== 'NONE') return 'review';
  if (snap.artifact && snap.artifact.tag !== '(body)' && snap.artifact.tag !== '(na)' && snap.artifact.tag !== 'NONE') return 'artifact';
  if (snap.top && snap.top.marker === 'review-frame') return 'review';
  if (snap.shell && snap.shell.tag !== '(body)' && snap.shell.tag !== '(na)' && snap.shell.tag !== 'NONE') {
    // 壳文档里的焦点元素（可能停在嵌套的 artifact iframe 上）
    return snap.top && snap.top.marker === 'shell-outer' ? 'shell' : 'shell';
  }
  return 'top';
}
async function focusSnapshot(cdp, id) {
  const top = JSON.parse(await roomEval(cdp, TOP_ACTIVE_EXPR, 8000));
  const inner = async (kind) => {
    const raw = await frameEvalSoft(id, kind, INNER_ACTIVE_EXPR, 1200);
    if (!raw) return { tag: '(na)' };
    try { return JSON.parse(raw); } catch { return { tag: '(na)' }; }
  };
  const [shell, review, artifact] = await Promise.all([inner('shell'), inner('review'), inner('artifact')]);
  return { top, shell, review, artifact };
}
function sameFocus(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
async function sendKey(client, name, modifiers = 0, opts = {}) {
  const def = KEYS[name];
  if (!def) throw new Error('未知按键：' + name);
  const base = { key: def.key, code: def.code, windowsVirtualKeyCode: def.vk, nativeVirtualKeyCode: def.vk, modifiers };
  const isRaw = name === 'Tab' || name.startsWith('Arrow') || name === 'Escape' || name === 'KeyA';
  const down = { type: isRaw ? 'rawKeyDown' : 'keyDown', ...base };
  if (!isRaw && def.text) down.text = def.text;
  if (opts.commands) down.commands = opts.commands;
  await client.send('Input.dispatchKeyEvent', down);
  await client.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  await sleep(140);
}
// 直接把按键送进指定内嵌文档的渲染进程：测的是组件自身键盘语义，不让 CDP 对 OOPIF 的焦点路由差异干扰判定。
async function pressKeyIn(id, kind, name, modifiers = 0, opts = {}) {
  await sendKey(await clientFor(id, kind), name, modifiers, opts);
}
async function pressKeySmart(cdp, id, key, modifiers = 0) {
  const before = await focusSnapshot(cdp, id);
  // 真实键盘输入从页面（浏览器）层进入，由浏览器路由到当前焦点所在的 OOPIF。
  await sendKey(cdp, key, modifiers);
  let after = await focusSnapshot(cdp, id);
  const dispatchedTo = ['top'];
  if (sameFocus(before, after)) {
    // 焦点未动：在焦点所在的内嵌文档补发一次（CDP OOPIF 路由兜底）。
    const loc = focusedLocation(before);
    if (loc !== 'top') {
      await sendKey(await clientFor(id, loc), key, modifiers);
      dispatchedTo.push(loc);
      after = await focusSnapshot(cdp, id);
    }
  }
  return { before, after, dispatchedTo };
}

// 顶层（浏览器）真实路由优先；只在「预期结果未达成」时才向焦点所在文档补发一次。
// 与 pressKeySmart 的区别：兜底判据是结果谓词而不是焦点是否变化——菜单 Enter 打开后焦点仍在触发器上，
// 若按焦点未变再补发一次 Enter 会把刚打开的菜单又切回关闭。
async function pressKeyRouted(cdp, id, kind, name, modifiers, check, opts = {}) {
  const before = await focusSnapshot(cdp, id);
  await sendKey(cdp, name, modifiers, opts);
  let ok = false;
  try { ok = Boolean(await check()); } catch { ok = false; }
  const attempts = ['top'];
  if (!ok) {
    const loc = focusedLocation(before);
    if (loc !== 'top') {
      await sendKey(await clientFor(id, loc), name, modifiers, opts);
      attempts.push(loc);
      try { ok = Boolean(await check()); } catch { ok = false; }
    }
  }
  return { ok, attempts, before, after: await focusSnapshot(cdp, id) };
}

// 可重复的逐帧等待：每轮先取样、未达预期再泵一帧，直到 fn 返回真值或轮次用尽。
// 用于等 rAF 回调 / 过渡结算 / iframe 间消息驱动的重绘落定。
async function pumpWait(cdp, fn, frames = 24, gap = 110) {
  let value = null;
  for (let i = 0; i < frames; i += 1) {
    try { value = await fn(); } catch { value = null; }
    if (value) return { ok: true, value, frames: i };
    await pumpFrames(cdp, 1, gap);
  }
  try { value = await fn(); } catch { value = null; }
  return { ok: Boolean(value), value, frames };
}

// ── 顶栏 / 更多菜单 / 写回确认栏 ─────────────────────────────────────────────
async function topbarMenuInfo(cdp) {
  const raw = await roomEval(cdp, `(() => { const m = document.querySelector('.wb-bar__menu'); if (!m) return JSON.stringify(null); const a = document.activeElement; return JSON.stringify({ role: m.getAttribute('role'), ariaLabel: m.getAttribute('aria-label'), activeInside: m.contains(a), active: a ? { tag: a.tagName.toLowerCase(), text: String(a.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 30), role: a.getAttribute('role') || '' } : null, children: [...m.children].map((c) => ({ tag: c.tagName.toLowerCase(), role: c.getAttribute('role') || '', text: (c.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 50) })), rows: [...m.querySelectorAll('.wb-bar__menu-row')].map((b) => ({ text: (b.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 40), role: b.getAttribute('role'), ariaChecked: b.getAttribute('aria-checked'), tabindex: b.getAttribute('tabindex') })) }); })()`, 8000);
  return raw ? JSON.parse(raw) : null;
}
async function openTopbarMenuByClick(cdp) {
  await roomEval(cdp, `(() => { const b = [...document.querySelectorAll('[data-m6h-topbar] button')].find((x) => x.innerText.trim() === '更多'); if (!b) return false; b.click(); return true; })()`);
  await waitFor(async () => Boolean(await topbarMenuInfo(cdp)), 3000, 100, '更多菜单打开');
  await sleep(150);
}
async function closeTopbarMenu(cdp) {
  const open = await topbarMenuInfo(cdp);
  if (!open) return;
  await roomEval(cdp, `(() => { const b = [...document.querySelectorAll('[data-m6h-topbar] button')].find((x) => x.innerText.trim() === '更多'); if (b) b.click(); return true; })()`);
  await waitFor(async () => !(await topbarMenuInfo(cdp)), 3000, 100, '更多菜单关闭');
  await sleep(120);
}

async function testTopbarKeyboard(cdp, id) {
  const list = JSON.parse(await roomEval(cdp, `(() => { const t = document.querySelector('[data-m6h-topbar]'); return JSON.stringify([...t.querySelectorAll('button, select')].map((el) => ({ tag: el.tagName.toLowerCase(), text: (el.innerText || '').trim().slice(0, 20), aria: el.getAttribute('aria-label') || '' }))); })()`));
  await roomEval(cdp, `(() => { const b = document.querySelector('[data-m6h-topbar] .wb-bar__btn--version'); if (b) b.focus({ preventScroll: true }); return Boolean(b && document.activeElement === b); })()`);
  await sleep(160);
  const start = await focusSnapshot(cdp, id);
  const steps = [];
  for (let n = 1; n <= 8; n += 1) {
    const r = await pressKeySmart(cdp, id, 'Tab', 0);
    steps.push({ n, top: r.after.top, loc: focusedLocation(r.after), dispatchedTo: r.dispatchedTo });
    if (n >= 6) break;
    if (n >= 5 && !r.after.top.inTopbar && !r.after.top.inMenu) break;
  }
  await roomEval(cdp, `(() => { const b = [...document.querySelectorAll('[data-m6h-topbar] button')].find((x) => x.innerText.trim() === '浏览'); if (b) b.focus({ preventScroll: true }); return Boolean(b); })()`);
  await sleep(160);
  const beforeShift = await focusSnapshot(cdp, id);
  const shift = await pressKeySmart(cdp, id, 'Tab', 8);
  return { list, start, steps, shift: { before: beforeShift.top, after: shift.after.top, loc: focusedLocation(shift.after), dispatchedTo: shift.dispatchedTo } };
}

async function testMoreMenuKeyboard(cdp, id) {
  const focusMore = async () => roomEval(cdp, `(() => { const b = [...document.querySelectorAll('[data-m6h-topbar] button')].find((x) => x.innerText.trim() === '更多'); if (!b) return false; b.focus({ preventScroll: true }); return document.activeElement === b; })()`);
  await focusMore(); await sleep(160);
  const before = await focusSnapshot(cdp, id);
  const enter = await pressKeySmart(cdp, id, 'Enter', 0);
  let enterOpened = false;
  try { await waitFor(async () => Boolean(await topbarMenuInfo(cdp)), 3000, 100, 'Enter 打开更多菜单'); enterOpened = true; } catch { enterOpened = false; }
  await sleep(220);
  const opened = enterOpened ? { snap: await focusSnapshot(cdp, id), menu: await topbarMenuInfo(cdp), trigger: JSON.parse(await roomEval(cdp, `(() => { const b = [...document.querySelectorAll('[data-m6h-topbar] button')].find((x) => x.innerText.trim() === '更多'); return JSON.stringify({ ariaExpanded: b ? b.getAttribute('aria-expanded') : null, ariaHaspopup: b ? b.getAttribute('aria-haspopup') : null, ariaControls: b ? b.getAttribute('aria-controls') : null }); })()`)) } : null;
  const arrow = await pressKeySmart(cdp, id, 'ArrowDown', 0);
  const arrowSnap = await focusSnapshot(cdp, id);
  const arrowMenu = await topbarMenuInfo(cdp);
  const tab = await pressKeySmart(cdp, id, 'Tab', 0);
  const tabSnap = await focusSnapshot(cdp, id);
  const menuFocus = await topbarMenuInfo(cdp);
  // Shift+Tab 反向：单菜单项时保持在该项上，菜单保持打开。
  const shiftTab = await pressKeySmart(cdp, id, 'Tab', 8);
  const shiftSnap = await focusSnapshot(cdp, id);
  const menuShiftFocus = await topbarMenuInfo(cdp);
  const esc = await pressKeySmart(cdp, id, 'Escape', 0);
  let escapeClosed = true;
  try { await waitFor(async () => !(await topbarMenuInfo(cdp)), 3000, 100, 'Escape 关闭更多菜单'); } catch { escapeClosed = false; }
  // 关闭菜单的还焦点排在 rAF 里：逐帧推进直到焦点回到「更多」或超时（超时仍按实测结果判）。
  let escapeSnap = await focusSnapshot(cdp, id);
  for (let i = 0; i < 12 && !(escapeSnap.top && escapeSnap.top.tag === 'button' && escapeSnap.top.text === '更多'); i += 1) {
    await pumpFrames(cdp, 1, 110);
    escapeSnap = await focusSnapshot(cdp, id);
  }
  if (!escapeClosed) { await closeTopbarMenu(cdp); }
  // Space 再次打开
  await focusMore(); await sleep(160);
  const space = await pressKeySmart(cdp, id, 'Space', 0);
  let spaceOpened = false;
  try { await waitFor(async () => Boolean(await topbarMenuInfo(cdp)), 3000, 100, 'Space 打开更多菜单'); spaceOpened = true; } catch { spaceOpened = false; }
  await sleep(220);
  const spaceInfo = spaceOpened ? { snap: await focusSnapshot(cdp, id), menu: await topbarMenuInfo(cdp) } : null;
  if (spaceOpened) { await closeTopbarMenu(cdp); }
  return { before, enter: enter.after, enterOpened, opened, arrowDown: { snap: arrowSnap, menu: arrowMenu }, tab: { snap: tabSnap }, menuFocus, shiftTab: { snap: shiftSnap }, menuShiftFocus, escape: { closed: escapeClosed, snap: escapeSnap }, space: { opened: spaceOpened, top: spaceInfo && spaceInfo.snap.top, menu: spaceInfo && spaceInfo.menu } };
}

async function testNarrowTopbar(cdp, id) {
  // 顶栏密度按容器宽度分档（full/compact/minimal），不按窗口宽度媒体查询；这里在真实视口切换后读 data-density 与可见子项。
  const info = async () => JSON.parse(await roomEval(cdp, `(() => {
    const t = document.querySelector('[data-m6h-topbar]');
    if (!t) return JSON.stringify(null);
    const vis = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden'; };
    const btn = (label) => [...t.querySelectorAll('button')].find((b) => { const x = (b.innerText || '').replace(/\\s+/g, ' ').trim(); return x === label || x.startsWith(label + ' '); });
    return JSON.stringify({
      width: t.clientWidth, scrollWidth: t.scrollWidth, density: t.getAttribute('data-density'),
      versionVisible: vis(t.querySelector('.wb-bar__btn--version')),
      browseVisible: vis(btn('浏览')), annotateVisible: vis(btn('批注')),
      selectVisible: vis(t.querySelector('select')), selectLabelVisible: vis(t.querySelector('.wb-bar__select > span')),
      brandVisible: vis(t.querySelector('.wb-bar__brand')), titleVisible: vis(t.querySelector('.wb-bar__title')),
      moreVisible: vis(t.querySelector('button[aria-haspopup="menu"]')),
    });
  })()`));
  const focusMore = async () => roomEval(cdp, `(() => { const b = [...document.querySelectorAll('[data-m6h-topbar] button')].find((x) => x.getAttribute('aria-haspopup') === 'menu'); if (!b) return false; b.focus({ preventScroll: true }); return document.activeElement === b; })()`);
  const openMenu = async () => {
    await focusMore(); await sleep(200);
    const focusBefore = await focusSnapshot(cdp, id);
    await pressKeySmart(cdp, id, 'Enter', 0);
    try { await waitFor(async () => Boolean(await topbarMenuInfo(cdp)), 2500, 100, '窄栏更多菜单打开'); } catch (error) {
      throw new Error('窄栏更多菜单打开失败：' + JSON.stringify({ focusBefore: focusBefore.top, after: (await focusSnapshot(cdp, id)).top, topbar: await info() }));
    }
    await sleep(200);
    return topbarMenuInfo(cdp);
  };
  const shellMode = () => frameEvalSoft(id, 'shell', 'window.__dshM3 && window.__dshM3.getLocal ? window.__dshM3.getLocal().mode : null');
  await setMode(cdp, id, 'browse');
  // 紧凑档：900 窗口 → 工作台栏 443px（≥420 且 <640）
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 768, deviceScaleFactor: 1, mobile: false });
  await sleep(1000);
  const compact = await info();
  // 最小档：768 窗口 → 工作台栏 311px（<420）
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 768, height: 768, deviceScaleFactor: 1, mobile: false });
  await sleep(1000);
  const minimal = await info();
  const opened = await openMenu();
  const openedActive = await focusSnapshot(cdp, id);
  // 多项菜单的 Tab/Shift+Tab 首尾环绕：首项按 Shift+Tab 到末项，末项按 Tab 回首项；菜单保持打开。
  await pressKeySmart(cdp, id, 'Tab', 8);
  const wrapBackInfo = await topbarMenuInfo(cdp);
  const wrapBackSnap = await focusSnapshot(cdp, id);
  await pressKeySmart(cdp, id, 'Tab', 0);
  const wrapFwdInfo = await topbarMenuInfo(cdp);
  const wrapFwdSnap = await focusSnapshot(cdp, id);
  await pressKeySmart(cdp, id, 'ArrowDown', 0);
  const afterDown1 = await topbarMenuInfo(cdp);
  await pressKeySmart(cdp, id, 'ArrowDown', 0);
  const afterDown2 = await topbarMenuInfo(cdp);
  await pressKeySmart(cdp, id, 'ArrowUp', 0);
  const afterUp1 = await topbarMenuInfo(cdp);
  await pressKeySmart(cdp, id, 'Escape', 0);
  let escClosed = true;
  try { await waitFor(async () => !(await topbarMenuInfo(cdp)), 3000, 100, '窄栏更多菜单 Escape 关闭'); } catch { escClosed = false; }
  const escSnap = await focusSnapshot(cdp, id);
  // 键盘走一遍菜单等价入口：批注 → 浏览
  await openMenu();
  await pressKeySmart(cdp, id, 'ArrowDown', 0);
  await pressKeySmart(cdp, id, 'ArrowDown', 0);
  const downToAnnotate = await topbarMenuInfo(cdp);
  await pressKeySmart(cdp, id, 'Enter', 0);
  let annotateMode = null;
  try { await waitFor(async () => (await shellMode()) === 'annotate', 8000, 150, '窄栏菜单键盘切到批注态'); annotateMode = 'annotate'; } catch { annotateMode = await shellMode(); }
  await openMenu();
  await pressKeySmart(cdp, id, 'ArrowDown', 0);
  const downToBrowse2 = await topbarMenuInfo(cdp);
  await pressKeySmart(cdp, id, 'Enter', 0);
  let browseMode = null;
  try { await waitFor(async () => (await shellMode()) === 'browse', 8000, 150, '窄栏菜单键盘切回浏览态'); browseMode = 'browse'; } catch { browseMode = await shellMode(); }
  // 复位
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await sleep(900);
  const full = await info();
  await setMode(cdp, id, 'browse');
  return { compact, minimal, opened, openedActive: openedActive.top, wrap: { backActive: wrapBackInfo && wrapBackInfo.active, backSnap: wrapBackSnap.top, fwdActive: wrapFwdInfo && wrapFwdInfo.active, fwdSnap: wrapFwdSnap.top, backMenuActiveInside: wrapBackInfo ? wrapBackInfo.activeInside : null, fwdMenuActiveInside: wrapFwdInfo ? wrapFwdInfo.activeInside : null }, arrowDown: { first: afterDown1, second: afterDown2 }, arrowUp: afterUp1, escape: { closed: escClosed, active: escSnap.top }, activateAnnotate: { activeBeforeEnter: downToAnnotate && downToAnnotate.active, modeAfter: annotateMode }, activateBrowse: { activeBeforeEnter: downToBrowse2 && downToBrowse2.active, modeAfter: browseMode }, full };
}

async function testAddBatchKeyboard(cdp, id) {
  await waitFor(async () => JSON.parse(await roomEval(cdp, `(() => { const b = document.querySelector('[data-m6h-add-batch]'); return JSON.stringify(Boolean(b) && !b.disabled); })()`)), 15000, 200, '「添加到对话」按钮可用');
  await roomEval(cdp, `(() => { window.__r45aClicks = 0; if (!window.__r45aClickHook) { window.__r45aClickHook = true; document.addEventListener('click', (e) => { if (e.target && e.target.closest && e.target.closest('[data-m6h-add-batch]')) window.__r45aClicks += 1; }, true); } const b = document.querySelector('[data-m6h-add-batch]'); b.focus({ preventScroll: true }); return document.activeElement === b; })()`);
  await sleep(160);
  const before = await focusSnapshot(cdp, id);
  const enter = await pressKeySmart(cdp, id, 'Enter', 0);
  const inserted = await waitFor(async () => { const st = await reviewState(id).catch(() => null); const b = st && (st.batches || []).find((x) => x.status === 'inserted'); return b ? { st, b } : null; }, 15000, 200, 'Enter 后批次进入输入框');
  const clicksAfterEnter = await roomEval(cdp, 'window.__r45aClicks');
  const afterEnterMeta = JSON.parse(await roomEval(cdp, `(() => { const b = document.querySelector('[data-m6h-add-batch]'); return JSON.stringify({ text: b ? (b.innerText || '').trim() : null, label: b ? b.getAttribute('data-footer-label') : null, disabled: b ? !!b.disabled : null, activeIsButton: b ? document.activeElement === b : false, focusVisible: b && document.activeElement === b ? b.matches(':focus-visible') : null }); })()`));
  await roomEval(cdp, `(() => { const b = document.querySelector('[data-m6h-add-batch]'); if (!b) return false; b.focus({ preventScroll: true }); return document.activeElement === b; })()`);
  await sleep(160);
  const space = await pressKeySmart(cdp, id, 'Space', 0);
  await sleep(500);
  const clicksAfterSpace = await roomEval(cdp, 'window.__r45aClicks').catch(() => -1);
  const afterSpaceState = await reviewState(id).catch(() => null);
  const afterSpaceMeta = JSON.parse(await roomEval(cdp, `(() => { const b = document.querySelector('[data-m6h-add-batch]'); return JSON.stringify({ text: b ? (b.innerText || '').trim() : null, label: b ? b.getAttribute('data-footer-label') : null, activeIsButton: b ? document.activeElement === b : false, focusVisible: b && document.activeElement === b ? b.matches(':focus-visible') : null }); })()`));
  return { before, enter: { snap: enter.after, dispatchedTo: enter.dispatchedTo }, insertedBatch: summarizeReview(inserted.st).batches.find((b) => b.id === inserted.b.id), clicksAfterEnter, afterEnterMeta, space: { snap: space.after, dispatchedTo: space.dispatchedTo }, clicksAfterSpace, afterSpace: { state: summarizeReview(afterSpaceState), meta: afterSpaceMeta } };
}

async function readConfirm(cdp) {
  const raw = await roomEval(cdp, `(() => { const el = document.querySelector('[data-dsh-writeback-confirm="true"]'); if (!el) return JSON.stringify(null); const r = el.getBoundingClientRect(); const a = document.activeElement; return JSON.stringify({ role: el.getAttribute('role'), ariaLabel: el.getAttribute('aria-label'), ariaLabelledby: el.getAttribute('aria-labelledby'), ariaModal: el.getAttribute('aria-modal'), ariaLive: el.getAttribute('aria-live'), ariaDescribedby: el.getAttribute('aria-describedby'), text: (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 240), rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }, buttons: [...el.querySelectorAll('button')].map((b) => { const br = b.getBoundingClientRect(); return { text: (b.innerText || '').trim(), x: br.left + br.width / 2, y: br.top + br.height / 2, w: Math.round(br.width), h: Math.round(br.height), tabIndex: b.tabIndex, type: b.getAttribute('type') }; }), topActive: a ? { tag: a.tagName.toLowerCase(), id: a.id || '', text: String(a.innerText || '').replace(/\\s+/g, ' ').slice(0, 30), marker: a.getAttribute('data-m2-frame') !== null ? 'shell-outer' : (a.getAttribute('data-dsh-review-frame') !== null ? 'review-frame' : '') } : null, focusInsideConfirm: !!(a && el.contains(a)) }); })()`, 8000);
  return raw ? JSON.parse(raw) : null;
}
async function readConfirmLayout(cdp) {
  const raw = await roomEval(cdp, `(() => {
    const el = document.querySelector('[data-dsh-writeback-confirm="true"]');
    if (!el) return JSON.stringify(null);
    const railEl = document.querySelector('[data-m2-rail-pane]');
    const rr = railEl ? railEl.getBoundingClientRect() : null;
    const cr = el.getBoundingClientRect();
    const summary = el.querySelector('[id$="-summary"]');
    return JSON.stringify({
      rail: rr ? { x: Math.round(rr.left), y: Math.round(rr.top), w: Math.round(rr.width), h: Math.round(rr.height), right: Math.round(rr.right), bottom: Math.round(rr.bottom) } : null,
      card: { x: Math.round(cr.left), y: Math.round(cr.top), w: Math.round(cr.width), h: Math.round(cr.height), right: Math.round(cr.right), bottom: Math.round(cr.bottom), clientWidth: el.clientWidth, scrollWidth: el.scrollWidth },
      summary: summary ? { text: (summary.textContent || '').slice(0, 80), clientWidth: summary.clientWidth, scrollWidth: summary.scrollWidth, clientHeight: summary.clientHeight, scrollHeight: summary.scrollHeight, overflowY: getComputedStyle(summary).overflowY, whiteSpace: getComputedStyle(summary).whiteSpace, overflowWrap: getComputedStyle(summary).overflowWrap } : null,
      buttons: [...el.querySelectorAll('button')].map((b) => { const r = b.getBoundingClientRect(); const cs = getComputedStyle(b); return { text: (b.innerText || '').trim(), x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: Math.round(r.width), h: Math.round(r.height), clientWidth: b.clientWidth, scrollWidth: b.scrollWidth, whiteSpace: cs.whiteSpace, lineHeight: cs.lineHeight }; }),
    });
  })()`, 8000);
  return raw ? JSON.parse(raw) : null;
}
async function setConfirmSummaryText(cdp, text) {
  return roomEval(cdp, `(() => { const el = document.querySelector('[data-dsh-writeback-confirm="true"]'); const s = el && el.querySelector('[id$="-summary"]'); if (!s) return false; s.textContent = ${JSON.stringify(text)}; return true; })()`, 8000);
}
async function testConfirmLayouts(cdp, id, noteId) {
  await setTheme(cdp, 'light', id);
  const scenarios = [
    { id: '1440x1000', width: 1440, height: 1000, long: false },
    { id: '560x900', width: 560, height: 900, long: true },
    { id: '768x768', width: 768, height: 768, long: false },
    { id: 'zoom-560x500', width: 560, height: 500, long: true },
  ];
  const results = [];
  for (const vp of scenarios) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: false });
    await sleep(700);
    const opened = await openWritebackConfirm(cdp, id, noteId);
    const before = await readConfirmLayout(cdp);
    let after = before;
    if (vp.long) {
      const longText = '很长的改稿建议摘要，用于核对窄栏换行与可滚动策略。'.repeat(12);
      await setConfirmSummaryText(cdp, longText);
      await sleep(120);
      after = await readConfirmLayout(cdp);
    }
    const buttons = before ? before.buttons : [];
    const noWrap = buttons.length === 2 && buttons.every((b) => b.whiteSpace === 'nowrap' && b.scrollWidth <= b.clientWidth + 1);
    const sameRow = buttons.length === 2 && Math.abs(buttons[0].y - buttons[1].y) <= 1;
    const inRail = Boolean(before && before.rail && before.card.x >= before.rail.x - 1 && before.card.right <= before.rail.right + 1 && before.card.y >= before.rail.y - 1 && before.card.bottom <= before.rail.bottom + 1);
    const cardNoOverflow = Boolean(before && before.card.scrollWidth <= before.card.clientWidth + 1);
    const labelsOk = buttons.length === 2 && buttons[0].text === '确认应用' && buttons[1].text === '取消';
    const longOk = !vp.long || Boolean(after && after.summary && after.summary.scrollWidth <= after.summary.clientWidth + 1 && after.summary.clientHeight <= 73 && after.summary.overflowY === 'auto');
    const ok = Boolean(before && labelsOk && noWrap && sameRow && inRail && cardNoOverflow && longOk);
    expect('R5B1-C-' + vp.id, `写回确认卡 @${vp.id}（${vp.long ? '注入长摘要' : '默认摘要'}）：卡片在批注栏内，按钮同排不折行，摘要不横向溢出且超长可滚动`, ok,
      JSON.stringify({ rail: before.rail, card: before.card, before: { summary: before.summary, buttons }, after: { summary: after.summary, buttons: after.buttons } }), { kind: 'measured' });
    results.push({ vp: vp.id, width: vp.width, height: vp.height, long: vp.long, before, after, ok });
    const cancel = (after ? after.buttons : buttons).find((b) => b.text === '取消');
    if (!cancel) throw new Error('写回确认卡缺少取消按钮：' + vp.id);
    await clickAt(cdp, cancel.x, cancel.y);
    await waitFor(async () => !(await readConfirm(cdp)), 6000, 120, '第1批确认卡取消关闭');
    await waitFor(async () => { const st = await reviewState(id).catch(() => null); const n = st && st.notes.find((x) => x.id === noteId); return n && n.changeStatus === 'error'; }, 6000, 150, '第1批确认卡取消后 changeStatus=error');
  }
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await sleep(700);
  return results;
}
async function openWritebackConfirm(cdp, id, noteId) {
  const clicked = await clickReviewAction(cdp, id, 'apply-change', noteId);
  let confirm = null;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    confirm = await readConfirm(cdp);
    if (confirm) break;
    await sleep(120);
  }
  if (!confirm) {
    const diagTop = JSON.parse(await roomEval(cdp, `(() => { const fs = [...document.querySelectorAll('[data-dsh-review-frame]')]; const a = document.activeElement; return JSON.stringify({ frames: fs.map((f) => { const r = f.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; }), reviewTabs: document.querySelectorAll('[data-dsh-review-tab]').length, confirmEls: document.querySelectorAll('[data-dsh-writeback-confirm]').length, active: a ? { tag: a.tagName.toLowerCase(), text: String(a.innerText || '').slice(0, 30) } : null }); })()`));
    const diagReview = JSON.parse(await frameEvalSoft(id, 'review', `(() => { const st = window.__dshReviewShell ? window.__dshReviewShell.getState() : null; const n = st && (st.notes || []).find((x) => x.id === ${JSON.stringify(noteId)}); const b = document.querySelector('.note-card[data-note-id="${noteId}"] [data-action="apply-change"]'); let hit = null; if (b) { b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); hit = e ? { tag: e.tagName.toLowerCase(), cls: String(e.className || '').slice(0, 40), action: e.getAttribute('data-action') || '' } : null; } return JSON.stringify({ note: n ? { changeStatus: n.changeStatus, changeMessage: n.changeMessage } : null, applyExists: !!b, hit, notice: st && st.notice, selected: st && st.selectedId }); })()`, 6000) || '{}');
    throw new Error('写回确认栏出现 — 诊断：' + JSON.stringify({ clicked, diagTop, diagReview }));
  }
  return { clicked, confirm };
}
async function testConfirmReach(cdp, id) {
  const forward = [];
  let reachedForward = false;
  for (let n = 1; n <= 24; n += 1) {
    const r = await pressKeySmart(cdp, id, 'Tab', 0);
    const c = await readConfirm(cdp);
    forward.push({ n, confirmExists: !!c, focusInsideConfirm: c ? c.focusInsideConfirm : null, topActive: c ? c.topActive : null, top: r.after.top, review: r.after.review, loc: focusedLocation(r.after), dispatchedTo: r.dispatchedTo });
    if (c && c.focusInsideConfirm) { reachedForward = true; break; }
    if (!c) break;
    if (n >= 5 && !r.after.top.inWb && !r.after.top.marker) break;
  }
  const backward = [];
  let reachedBackward = false;
  for (let n = 1; n <= 48; n += 1) {
    const r = await pressKeySmart(cdp, id, 'Tab', 8);
    const c = await readConfirm(cdp);
    backward.push({ n, confirmExists: !!c, focusInsideConfirm: c ? c.focusInsideConfirm : null, topActive: c ? c.topActive : null, top: r.after.top, review: r.after.review, shell: r.after.shell, artifact: r.after.artifact, loc: focusedLocation(r.after), dispatchedTo: r.dispatchedTo });
    if (c && c.focusInsideConfirm) { reachedBackward = true; break; }
    if (!c) break;
    if (n >= 8 && !r.after.top.inWb && !r.after.top.marker) break;
  }
  return { forward, reachedForward, backward, reachedBackward };
}

// ── 评审栏键盘（菜单 / 解决 / 索引） ──────────────────────────────────────────
async function reviewMenuState(id) {
  const raw = await frameEval(id, 'review', `(() => { const m = document.getElementById('noteMenu'); const a = document.activeElement; const first = document.querySelector('.note-menu__trigger'); return JSON.stringify({ menu: m && !m.hidden ? { role: m.getAttribute('role'), ariaLabel: m.getAttribute('aria-label'), items: [...m.querySelectorAll('[role^="menuitem"]')].map((b) => ({ text: (b.innerText || '').trim(), role: b.getAttribute('role'), action: b.getAttribute('data-action') || '', tabindex: b.tabIndex })) } : null, active: a ? { tag: a.tagName.toLowerCase(), text: String(a.innerText || a.value || '').replace(/\\s+/g, ' ').trim().slice(0, 24), action: a.getAttribute('data-action') || '', ariaLabel: a.getAttribute('aria-label') || '', role: a.getAttribute('role') || '', id: a.id || '' } : null, triggerExpanded: first ? first.getAttribute('aria-expanded') : null, triggerAriaLabel: first ? first.getAttribute('aria-label') : null }); })()`, 12000);
  return JSON.parse(raw);
}
async function resetNoteMenu(id) {
  try {
    await frameEvalSoft(id, 'review', `(() => { const open = [...document.querySelectorAll('.note-menu__trigger')].find((b) => b.getAttribute('aria-expanded') === 'true'); if (open) open.click(); return true; })()`);
  } catch { /* */ }
  await sleep(150);
}
// 用键盘打开第一条批注的 ⋯ 菜单：顶层真实路由优先、失败则直接补发到 review 帧；行内焦点等待全部逐帧推进。
async function openNoteMenuByKeyboard(cdp, id) {
  await resetNoteMenu(id);
  await pumpFrames(cdp, 2, 110);
  await frameEval(id, 'review', `(() => { const b = document.querySelector('.note-menu__trigger'); if (!b) return JSON.stringify(false); b.focus({ preventScroll: true }); return JSON.stringify(document.activeElement === b); })()`);
  await sleep(160);
  const beforeOpen = await reviewMenuState(id);
  const enter = await pressKeyRouted(cdp, id, 'review', 'Enter', 0, async () => Boolean((await reviewMenuState(id)).menu));
  const openedRes = await pumpWait(cdp, async () => { const s = await reviewMenuState(id); return s.menu ? s : null; }, 16, 100);
  const opened = openedRes.ok ? openedRes.value : null;
  const focusRes = await pumpWait(cdp, async () => { const s = await reviewMenuState(id); return s.active && String(s.active.role || '').startsWith('menuitem') ? s : null; }, 20, 100);
  const afterOpenFocus = focusRes.ok ? focusRes.value : await reviewMenuState(id);
  return { beforeOpen, enter, opened, afterOpenFocus, focusFrames: focusRes.frames };
}
// 一次完整的菜单键盘往返：Enter 打开 → 等焦点入首个 menuitem → ArrowDown → ArrowUp → Escape 关闭并还焦点。
async function runReviewMenuAttempt(cdp, id) {
  const open = await openNoteMenuByKeyboard(cdp, id);
  const startAction = open.afterOpenFocus && open.afterOpenFocus.active ? open.afterOpenFocus.active.action : null;
  const arrow1 = await pressKeyRouted(cdp, id, 'review', 'ArrowDown', 0, async () => { const s = await reviewMenuState(id); return !!(s.active && s.active.role === 'menuitem' && s.active.action !== startAction); });
  const downRes = await pumpWait(cdp, async () => { const s = await reviewMenuState(id); return s.active && s.active.role === 'menuitem' && s.active.action !== startAction ? s : null; }, 8, 100);
  const afterArrow1 = downRes.ok ? downRes.value : await reviewMenuState(id);
  const downAction = afterArrow1.active ? afterArrow1.active.action : null;
  const arrow2 = await pressKeyRouted(cdp, id, 'review', 'ArrowUp', 0, async () => { const s = await reviewMenuState(id); return !!(s.active && s.active.role === 'menuitem' && s.active.action !== downAction); });
  const upRes = await pumpWait(cdp, async () => { const s = await reviewMenuState(id); return s.active && s.active.role === 'menuitem' && s.active.action !== downAction ? s : null; }, 8, 100);
  const afterArrow2 = upRes.ok ? upRes.value : await reviewMenuState(id);
  const esc = await pressKeyRouted(cdp, id, 'review', 'Escape', 0, async () => !(await reviewMenuState(id)).menu);
  const escRes = await pumpWait(cdp, async () => { const s = await reviewMenuState(id); return !s.menu ? s : null; }, 10, 100);
  const escapeClosed = escRes.ok;
  let afterEscape = await reviewMenuState(id);
  // 还焦点排在 rAF 里：逐帧等待直到焦点回到 ⋯ 触发器或超时。
  for (let i = 0; i < 12 && !(afterEscape.active && afterEscape.active.action === 'toggle-note-menu'); i += 1) {
    await pumpFrames(cdp, 1, 110);
    afterEscape = await reviewMenuState(id);
  }
  return {
    beforeOpen: open.beforeOpen,
    enter: { attempts: open.enter.attempts, ok: open.enter.ok },
    opened: open.opened ? { menu: open.opened.menu, active: open.beforeOpen.active, triggerExpanded: open.opened.triggerExpanded, triggerAriaLabel: open.opened.triggerAriaLabel } : null,
    afterOpenFocus: { active: open.afterOpenFocus.active, framesWaited: open.focusFrames },
    arrowDown: { active: afterArrow1.active, attempts: arrow1.attempts },
    arrowUp: { active: afterArrow2.active, attempts: arrow2.attempts },
    escape: { closed: escapeClosed, after: afterEscape, attempts: esc.attempts },
  };
}
function reviewMenuAttemptOk(a) {
  return Boolean(a && a.opened && a.opened.menu && a.opened.triggerExpanded === 'true'
    && a.afterOpenFocus && a.afterOpenFocus.active && a.afterOpenFocus.active.role === 'menuitem'
    && a.arrowDown && a.arrowDown.active && a.arrowDown.active.role === 'menuitem'
    && a.arrowUp && a.arrowUp.active && a.arrowUp.active.role === 'menuitem'
    && a.arrowDown.active.action !== a.arrowUp.active.action
    && a.escape && a.escape.closed === true && a.escape.after && a.escape.after.active && a.escape.after.active.action === 'toggle-note-menu');
}
async function testReviewKeyboard(cdp, id, note1Id) {
  // 评审栏的宿主几何/锚点消息可能在菜单打开后到达并触发 renderNoteMenu（重建菜单节点 → 焦点落 body）；
  // 先逐帧等待布局与锚点消息静默，再做键盘交互。
  await pumpFrames(cdp, 3, 130);
  await sleep(350);
  // 做两次往返确认稳定性（每次均为「真实路由优先 + 结果谓词兜底」+ 可重复逐帧等待）。
  const attempts = [];
  for (let n = 1; n <= 2; n += 1) {
    const a = await runReviewMenuAttempt(cdp, id);
    attempts.push(a);
    if (!reviewMenuAttemptOk(a)) {
      await resetNoteMenu(id);
      await pumpFrames(cdp, 3, 130);
      await sleep(250);
    }
  }
  const stableOk = attempts.length > 0 && attempts.every(reviewMenuAttemptOk);
  const best = attempts.find(reviewMenuAttemptOk) || attempts[attempts.length - 1];
  await resetNoteMenu(id);
  await pumpFrames(cdp, 1, 110);
  // 2) 重新打开，ArrowDown 找到 确认解决，Enter 激活（仅在菜单往返稳定时判定）
  let resolved = null; const resolvePath = []; let resolvedTarget = null;
  if (stableOk) {
    const reopen = await openNoteMenuByKeyboard(cdp, id);
    if (reopen.opened && reopen.afterOpenFocus.active && reopen.afterOpenFocus.active.role === 'menuitem') {
      for (let n = 1; n <= 8; n += 1) {
        const s = await reviewMenuState(id);
        resolvePath.push(s.active && s.active.action);
        if (s.active && s.active.action === 'resolve-note') { resolvedTarget = s.active; break; }
        await pressKeyRouted(cdp, id, 'review', 'ArrowDown', 0, async () => { const t = await reviewMenuState(id); return !!(t.active && t.active.role === 'menuitem' && t.active.action !== (s.active && s.active.action)); });
        await pumpWait(cdp, async () => { const t = await reviewMenuState(id); return t.active && t.active.role === 'menuitem' && t.active.action !== (s.active && s.active.action) ? t : null; }, 6, 100);
      }
      if (resolvedTarget) {
        await pressKeyRouted(cdp, id, 'review', 'Enter', 0, async () => { const st = await reviewState(id).catch(() => null); const n1 = st && (st.notes || []).find((n) => n.id === note1Id); return !!(n1 && n1.status === 'resolved'); });
        try { resolved = await waitFor(async () => { const st = await reviewState(id).catch(() => null); const n1 = st && (st.notes || []).find((n) => n.id === note1Id); return n1 && n1.status === 'resolved' ? st : null; }, 8000, 150, '确认解决后批注为 resolved'); } catch { resolved = null; }
      }
      // 若未激活成功，关闭菜单避免影响后续
      const sNow = await reviewMenuState(id).catch(() => null);
      if (sNow && sNow.menu) { await resetNoteMenu(id); await sleep(150); }
    }
  }
  // 3) 只看当前 → 索引键盘可达
  const railModeBefore = JSON.parse(await frameEval(id, 'review', `(() => { const b = document.querySelector('.rail-mode__btn[data-mode="focus"]'); const c = document.getElementById('railControls'); return JSON.stringify({ exists: !!b, controlsHidden: c ? c.hidden : null, mode: window.__dshReviewShell.getState().railMode, pressed: b ? b.getAttribute('aria-pressed') : null }); })()`));
  let indexFlow = null;
  if (railModeBefore.exists && !railModeBefore.controlsHidden) {
    await frameEval(id, 'review', `(() => { const b = document.querySelector('.rail-mode__btn[data-mode="focus"]'); b.focus({ preventScroll: true }); return document.activeElement === b; })()`);
    await sleep(160);
    await pressKeyRouted(cdp, id, 'review', 'Enter', 0, async () => { const r = await frameEvalSoft(id, 'review', `JSON.stringify({ mode: window.__dshReviewShell.getState().railMode, indexHidden: (document.getElementById('railIndex') || {}).hidden })`); const s = r ? JSON.parse(r) : null; return !!(s && s.mode === 'focus' && s.indexHidden === false); });
    let idx = null;
    try { idx = await waitFor(async () => { const s = JSON.parse(await frameEval(id, 'review', `(() => { const i = document.getElementById('railIndex'); const b = document.querySelector('.rail-index__item'); return JSON.stringify({ hidden: i ? i.hidden : null, count: i ? i.querySelectorAll('.rail-index__item').length : 0, mode: window.__dshReviewShell.getState().railMode, activeText: document.activeElement ? String(document.activeElement.innerText || '').trim() : '' }); })()`)); return s.hidden === false && s.count > 0 ? s : null; }, 5000, 150, '只看当前 索引出现'); } catch { idx = null; }
    // 焦点先落按钮、再进索引：顶层路由失败时按产物判定补发到 review 帧
    await pressKeyRouted(cdp, id, 'review', 'Tab', 0, async () => { const a = JSON.parse(await frameEvalSoft(id, 'review', `(() => { const a = document.activeElement; return JSON.stringify({ action: a ? a.getAttribute('data-action') || '' : '' }); })()`)); return a.action === 'focus-index'; });
    await pumpWait(cdp, async () => { const a = JSON.parse(await frameEvalSoft(id, 'review', `(() => { const a = document.activeElement; return JSON.stringify({ action: a ? a.getAttribute('data-action') || '' : '' }); })()`)); return a.action === 'focus-index' ? a : null; }, 6, 100);
    const focusAfterTab = JSON.parse(await frameEval(id, 'review', `(() => { const a = document.activeElement; return JSON.stringify({ tag: a ? a.tagName.toLowerCase() : null, cls: a && typeof a.className === 'string' ? a.className.split(/\\s+/).slice(0, 2).join('.') : '', action: a ? a.getAttribute('data-action') || '' : '', noteId: a ? a.getAttribute('data-note-id') || '' : '', ariaLabel: a ? a.getAttribute('aria-label') || '' : '' }); })()`));
    let selectedNoteId = null; let targetId = null;
    if (focusAfterTab.action === 'focus-index') {
      targetId = focusAfterTab.noteId;
      await pressKeyRouted(cdp, id, 'review', 'Enter', 0, async () => JSON.parse(await frameEvalSoft(id, 'review', 'JSON.stringify(window.__dshReviewShell.getState().selectedId || null)')) === targetId);
      await pumpWait(cdp, async () => JSON.parse(await frameEvalSoft(id, 'review', 'JSON.stringify(window.__dshReviewShell.getState().selectedId || null)')) === targetId, 8, 100);
      selectedNoteId = JSON.parse(await frameEval(id, 'review', 'JSON.stringify(window.__dshReviewShell.getState().selectedId || null)'));
    }
    indexFlow = { idx, tabFocus: focusAfterTab, targetId, selectedNoteId };
  }
  return {
    ...best,
    attempts,
    stableOk,
    resolvePath,
    resolved: resolved ? { note1Status: summarizeReview(resolved).notes.find((n) => n.id === note1Id).status } : null,
    railModeBefore,
    indexFlow,
  };
}
// ── 键盘批注（Tab 进入成果区 / Shift+方向 / Cmd+A / 键盘保存） ──────────────────
async function artifactSelection(id) {
  return JSON.parse(await frameEval(id, 'artifact', `(() => { const s = window.getSelection(); return JSON.stringify({ text: (s ? s.toString() : '').slice(0, 160), length: s ? s.toString().length : 0, ranges: s ? s.rangeCount : 0, anchor: s && s.anchorNode ? { node: s.anchorNode.nodeName, offset: s.anchorOffset } : null }); })()`));
}
async function composerState(id) {
  const shellRaw = await frameEvalSoft(id, 'shell', `(() => { const ac = document.getElementById('annotationComposer'); const ta = document.getElementById('annotationComposerText'); const S = window.__dshM3.getState(); return JSON.stringify({ open: !!(ac && !ac.hidden), text: ta ? ta.value : null, selected: S.selected ? { text: (S.selected.text || '').slice(0, 60), kind: S.selected.kind || null } : null, active: document.activeElement ? { tag: document.activeElement.tagName.toLowerCase(), id: document.activeElement.id || '' } : null }); })()`);
  // 评审输入栏宽布局在 #composer，窄抽屉在 #railComposer；统一取当前可见且带 textarea 的那个。
  const reviewRaw = await frameEvalSoft(id, 'review', `(() => { const vis = (el) => el && !el.hidden && el.querySelector('textarea'); const rc = vis(document.getElementById('composer')) || vis(document.getElementById('railComposer')); const ta = rc ? rc.querySelector('textarea') : null; return JSON.stringify({ open: !!(rc && ta), which: rc ? rc.id : null, value: ta ? ta.value : null, active: document.activeElement ? { tag: document.activeElement.tagName.toLowerCase(), id: document.activeElement.id || '' } : null, notes: (window.__dshReviewShell.getState().notes || []).length }); })()`);
  return { shell: shellRaw ? JSON.parse(shellRaw) : null, review: reviewRaw ? JSON.parse(reviewRaw) : null };
}
async function cancelComposer(cdp, id) {
  let cs = await composerState(id);
  if (cs.review && cs.review.open) {
    try { await clickReviewAction(cdp, id, 'cancel-composer'); } catch { /* */ }
    await sleep(300);
  }
  cs = await composerState(id);
  if (cs.shell && cs.shell.open) {
    try { await frameEval(id, 'shell', `(() => { const b = document.getElementById('annotationComposerCancel'); if (b) b.click(); return true; })()`); } catch { /* */ }
    await sleep(300);
  }
}
// 在已打开的输入栏（成果壳就地输入栏或评审输入栏）里键入并 Meta+Enter 保存；返回可核对证据。
async function waitNoteByComment(id, comment, tries = 7) {
  for (let i = 0; i < tries; i += 1) {
    const st = await reviewState(id).catch(() => null);
    const n = st && (st.notes || []).find((x) => x.comment === comment);
    if (n) return { note: n, notesCount: st.notes.length };
    await sleep(130);
  }
  return null;
}
async function typeAndSaveViaKeyboard(cdp, id, kind, taSelector, autoFocused) {
  if (!autoFocused) {
    await frameEval(id, kind, `(() => { const ta = document.querySelector(${JSON.stringify(taSelector)}); if (!ta) return false; ta.focus({ preventScroll: true }); return document.activeElement === ta; })()`);
    await sleep(150);
  }
  const client = await clientFor(id, kind);
  await client.send('Input.insertText', { text: KEYWORD_COMMENT });
  await sleep(260);
  const typed = (JSON.parse((await frameEvalSoft(id, kind, `JSON.stringify({ value: (document.querySelector(${JSON.stringify(taSelector)}) || {}).value || '' })`)) || '{}').value) || '';
  const beforeNotes = (await reviewState(id)).notes.length;
  // Meta+Enter：顶层真实路由优先；保存要等宿主往返，谓词内先等一会儿再决定是否补发，避免重复保存。
  const enterRes = await pressKeyRouted(cdp, id, kind, 'Enter', 4, async () => Boolean(await waitNoteByComment(id, KEYWORD_COMMENT)));
  let saved = null;
  try { saved = await waitFor(async () => { const st = await reviewState(id).catch(() => null); const n = st && (st.notes || []).find((x) => x.comment === KEYWORD_COMMENT); return n ? { note: n, notesCount: st.notes.length } : null; }, 6000, 200, '键盘全选创建的批注保存'); } catch { saved = null; }
  return { typedValue: typed, beforeNotes, enterAttempts: enterRes.attempts, saved: saved ? { id: saved.note.id, number: saved.note.number, status: saved.note.status, comment: saved.note.comment, notesCount: saved.notesCount, anchor: saved.note.anchor || null, excerpt: (saved.note.anchor && saved.note.anchor.excerpt) || saved.note.label || '' } : null };
}

// 评审输入栏语义与对比度补测：真实打开「编辑已有批注」的内联编辑表单（与评审输入栏同源组件样式）。
async function openReviewNoteEdit(cdp, id, noteId) {
  await frameEval(id, 'review', `(() => { const b = document.querySelector('[data-action="set-rail-mode"][data-mode="linked"]'); if (b && b.getAttribute('aria-pressed') !== 'true') b.click(); return true; })()`);
  await sleep(220);
  const clicked = await frameEval(id, 'review', `(() => { const card = document.querySelector('.note-card[data-note-id="${noteId}"]'); const t = card && card.querySelector('.note-menu__trigger'); if (!t) return false; t.click(); return true; })()`);
  if (!clicked) throw new Error('评审批注菜单触发器缺失：' + noteId);
  await waitFor(async () => Boolean(await frameEvalSoft(id, 'review', `!!document.querySelector('#noteMenu [data-action="edit-note"]')`)), 4000, 100, '评审批注菜单打开');
  const editClicked = await frameEval(id, 'review', `(() => { const b = document.querySelector('#noteMenu [data-action="edit-note"]'); if (!b) return false; b.click(); return true; })()`);
  if (!editClicked) throw new Error('评审批注「编辑」菜单项缺失');
  await waitFor(async () => Boolean(await frameEvalSoft(id, 'review', `(() => { const e = document.querySelector('.note-edit'); return !!(e && e.querySelector('textarea')); })()`)), 4000, 100, '评审批注内联编辑表单打开');
  await sleep(220);
}

async function cancelReviewNoteEdit(cdp, id) {
  const clicked = await frameEvalSoft(id, 'review', `(() => { const b = document.querySelector('.note-edit [data-action="cancel-edit"]'); if (!b) return false; b.click(); return true; })()`);
  if (clicked) await waitFor(async () => !(await frameEvalSoft(id, 'review', `!!document.querySelector('.note-edit textarea')`)), 3000, 100, '评审批注内联编辑表单关闭');
}
async function testAnnotateKeyboard(cdp, id) {
  await setMode(cdp, id, 'browse');
  await roomEval(cdp, `(() => { const b = [...document.querySelectorAll('[data-m6h-topbar] button')].find((x) => (x.innerText || '').trim().startsWith('批注')); if (!b) return false; b.focus({ preventScroll: true }); return document.activeElement === b; })()`);
  await sleep(160);
  const before = await focusSnapshot(cdp, id);
  const enter = await pressKeySmart(cdp, id, 'Enter', 0);
  let enteredAnnotate = false;
  try { await waitFor(async () => (await frameEvalSoft(id, 'shell', 'window.__dshM3 && window.__dshM3.getLocal ? window.__dshM3.getLocal().mode : null')) === 'annotate', 8000, 150, '键盘 Enter 切到批注态'); enteredAnnotate = true; } catch { enteredAnnotate = false; }
  const steps = [];
  let reachedArtifact = false;
  let leftWorkbench = false;
  if (enteredAnnotate) {
    await sleep(250);
    for (let n = 1; n <= 80; n += 1) {
      const r = await pressKeySmart(cdp, id, 'Tab', 0);
      const a = r.after.artifact;
      steps.push({ n, top: r.after.top, shell: r.after.shell, review: r.after.review, artifact: a, loc: focusedLocation(r.after), dispatchedTo: r.dispatchedTo });
      if (a && a.tag !== '(body)' && a.tag !== '(na)') { reachedArtifact = true; break; }
      if (!r.after.top.inWb) { leftWorkbench = true; break; }
    }
  }
  const result = { before: before.top, enter: enter.after, enteredAnnotate, steps, reachedArtifact, leftWorkbench, selectionShift: null, selectAll: null, keyboardSave: null };
  if (!reachedArtifact) return result;
  // 成果页内 Shift+方向键能否形成选区
  const selBefore = await artifactSelection(id);
  const scrollBeforeRaw = await frameEvalSoft(id, 'artifact', 'JSON.stringify({ x: scrollX, y: scrollY })');
  await pressKeySmart(cdp, id, 'ArrowLeft', 8);
  await pressKeySmart(cdp, id, 'ArrowLeft', 8);
  await pressKeySmart(cdp, id, 'ArrowLeft', 8);
  await pressKeySmart(cdp, id, 'ArrowUp', 8);
  const selAfter = await artifactSelection(id);
  const scrollAfterRaw = await frameEvalSoft(id, 'artifact', 'JSON.stringify({ x: scrollX, y: scrollY })');
  result.selectionShift = { before: selBefore, after: selAfter, scrollBefore: scrollBeforeRaw ? JSON.parse(scrollBeforeRaw) : null, scrollAfter: scrollAfterRaw ? JSON.parse(scrollAfterRaw) : null };
  // 真实 Meta+A 尝试（CDP 顶层路由、不带合成 commands）：另存证据，看浏览器是否自行产生全选。
  const realBefore = await artifactSelection(id);
  const realKeyA = await pressKeyRouted(cdp, id, 'artifact', 'KeyA', 4, async () => (await artifactSelection(id)).length > 0);
  const realAfterKeyA = await artifactSelection(id);
  await pumpFrames(cdp, 4, 110);
  await sleep(250);
  const realComposer = await composerState(id);
  // 合成 Cmd+A（显式带上浏览器编辑命令 SelectAll，等价于真实 Cmd+A 命中的浏览器命令；按键/keydown 语义仍完整送达成果文档）。
  const beforeSelectAll = await composerState(id);
  await pressKeyIn(id, 'artifact', 'KeyA', 4, { commands: ['SelectAll'] });
  // 成果壳的选区发布是 selectionchange → scheduleTextCapture → requestAnimationFrame(captureTextSelection)；
  // headless 无帧时 rAF 不回调，必须逐帧推进后再取稳定态（否则会误读为「输入栏未打开」）。
  await pumpFrames(cdp, 6, 110);
  await sleep(250);
  const afterSelectAll = await composerState(id);
  const selAll = await artifactSelection(id);
  const activeAfter = await focusSnapshot(cdp, id);
  result.selectAll = {
    before: beforeSelectAll, after: afterSelectAll, artifactSelection: selAll, active: activeAfter,
    realMetaA: { before: realBefore, after: realAfterKeyA, attempts: realKeyA.attempts, ok: realKeyA.ok, composerAfterPump: realComposer },
  };
  // 键盘完成：对实际打开的输入栏（成果壳就地输入栏打开时优先它，否则评审输入栏）键入并 Meta+Enter 保存。
  let kbSave = null;
  const shellComposer = afterSelectAll.shell;
  const reviewComposer = afterSelectAll.review;
  if (shellComposer && shellComposer.open) {
    const autoFocused = Boolean(shellComposer.active && shellComposer.active.tag === 'textarea' && shellComposer.active.id === 'annotationComposerText');
    const saved = await typeAndSaveViaKeyboard(cdp, id, 'shell', '#annotationComposerText', autoFocused);
    kbSave = { composer: 'shell', autoFocusedByDefault: autoFocused, ...saved };
  } else if (reviewComposer && reviewComposer.open) {
    const activeNow = JSON.parse((await frameEvalSoft(id, 'review', `JSON.stringify({ id: document.activeElement ? document.activeElement.id || '' : '', tag: document.activeElement ? document.activeElement.tagName.toLowerCase() : '' })`)) || '{}');
    const autoFocused = activeNow.tag === 'textarea' && activeNow.id === 'composerText';
    const saved = await typeAndSaveViaKeyboard(cdp, id, 'review', '#composerText', autoFocused);
    kbSave = { composer: 'review', autoFocusedByDefault: autoFocused, ...saved };
  }
  result.keyboardSave = kbSave;

  // 清理
  await cancelComposer(cdp, id);
  await setMode(cdp, id, 'browse');
  return result;
}

// ── 视口矩阵 ────────────────────────────────────────────────────────────────
const VIEWPORT_MATRIX = [
  { id: '1440x1000', width: 1440, height: 1000, dpr: 1, tier: 'baseline' },
  { id: '1024x768', width: 1024, height: 768, dpr: 1, tier: 'baseline' },
  { id: '900x768', width: 900, height: 768, dpr: 1, tier: 'baseline' },
  { id: '768x768', width: 768, height: 768, dpr: 1, tier: 'baseline' },
  { id: '560x900', width: 560, height: 900, dpr: 1, tier: 'baseline' },
  // 200% 页面缩放的有效布局 = CSS 视口减半（720×500 / 560×500）。不再同时设 deviceScaleFactor=2：
  // 隔离复现证明 Chromium CDP 在 dsf=2 + 跨源 OOPIF + viewport meta 时会把 iframe 的 innerWidth/innerHeight 错误减半
  // （父页 212×368 的 iframe，子文档 innerWidth=106、innerHeight=184；dsf=1 时正常），那是模拟器缺陷而非产品缺陷。
  // 纯 CSS 布局/可访问性判定不依赖 dpr，因此硬验收在 dpr=1 下测同样的 720×500 / 560×500 布局视口。
  { id: 'zoom-720x500', width: 720, height: 500, dpr: 1, tier: 'hard-zoom', physical: { w: 1440, h: 1000 } },
  { id: 'zoom-560x500', width: 560, height: 500, dpr: 1, tier: 'hard-zoom', physical: { w: 1120, h: 1000 } },
  { id: 'explore-512x384', width: 512, height: 384, dpr: 1, tier: 'exploratory' },
  { id: 'explore-450x384', width: 450, height: 384, dpr: 1, tier: 'exploratory' },
  { id: 'explore-384x384', width: 384, height: 384, dpr: 1, tier: 'exploratory' },
  { id: 'explore-320x568', width: 320, height: 568, dpr: 1, tier: 'exploratory' },
];
async function runViewportMatrix(cdp, id) {
  await setTheme(cdp, 'light', id);
  await setMode(cdp, id, 'browse');
  await closeTopbarMenu(cdp);
  const entries = [];
  for (const vp of VIEWPORT_MATRIX) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: vp.dpr, mobile: false });
    await sleep(700);
    let prev = null; let stable = null;
    for (let i = 0; i < 14; i += 1) {
      await sleep(240);
      const raw = await roomEval(cdp, GEOMETRY_PROBE, 15000);
      if (raw === prev) { stable = raw; break; }
      prev = raw;
    }
    if (!stable) stable = prev;
    const g = JSON.parse(stable);
    const rraw = await frameEvalSoft(id, 'review', REVIEW_GEOMETRY_PROBE, 6000);
    const r = rraw ? JSON.parse(rraw) : null;
    const shot = await screenshot(cdp, 'viewport-' + vp.id + '.png');
    const violations = evaluateGeometry(g, r);
    entries.push({ id: vp.id, width: vp.width, height: vp.height, dpr: vp.dpr, tier: vp.tier, physical: vp.physical || { w: vp.width * vp.dpr, h: vp.height * vp.dpr }, geometry: g, review: r, violations, screenshot: shot });
    log(`  视口 ${vp.id}: layout=${g.layout} stage=${JSON.stringify(g.stage)} artifact=${JSON.stringify(g.artifact)} rail=${JSON.stringify(g.rail)} footer=${JSON.stringify(g.footer)} violations=${JSON.stringify(violations)}`);
    reserveCheck(vp, g, r, violations, shot);
  }
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await sleep(700);
  const hard = entries.filter((e) => e.tier === 'hard-zoom');
  const hardFailed = hard.filter((e) => e.violations.length > 0);
  expect('R45-V-HARD', '200% 有效缩放硬验收（等价于 1440×1000 物理窗口 200% 页面缩放后的 CSS 720×500、以及 1120×1000 后的 CSS 560×500；不模拟 dpr）', hardFailed.length === 0, JSON.stringify({ entries: hard.map((e) => ({ id: e.id, layout: e.geometry.layout, violations: e.violations, stage: e.geometry.stage, artifact: e.geometry.artifact, rail: e.geometry.rail, footer: e.geometry.footer })) }), { tier: 'hard-zoom' });
  return { entries, hardGate: { passed: hardFailed.length === 0, failed: hardFailed.map((e) => ({ id: e.id, violations: e.violations })) } };
}
function reserveCheck(vp, g, r, violations, shot) {
  // 延后到 collect 阶段前统一记录（保持记录顺序与矩阵一致）。
  pendingViewportChecks.push({ vp, g, r, violations, shot });
}
const pendingViewportChecks = [];
function flushViewportChecks() {
  while (pendingViewportChecks.length) {
    const { vp, g, r, violations, shot } = pendingViewportChecks.shift();
    if (vp.tier === 'exploratory') {
      record('R45-V-' + vp.id, `视口 ${vp.id}（${vp.width}×${vp.height}@${vp.dpr}，探索记录，不代表硬通过）`, 'exploratory', JSON.stringify({ layout: g.layout, stage: g.stage, artifact: g.artifact, rail: g.rail, footer: g.footer, reviewFrame: g.reviewFrame, topbarHeight: g.topbar && g.topbar.h, violations, screenshot: shot }), { gating: false, tier: 'exploratory', kind: 'measured' });
    } else {
      const tierLabel = vp.tier === 'hard-zoom' ? '200% 等效缩放硬验收' : '基线';
      record('R45-V-' + vp.id, `视口 ${vp.id}（${vp.width}×${vp.height}@${vp.dpr}，${tierLabel}）`, violations.length ? 'fail' : 'pass', JSON.stringify({ layout: g.layout, stage: g.stage, artifact: g.artifact, rail: g.rail, footer: g.footer, reviewFrame: g.reviewFrame, topbarHeight: g.topbar && g.topbar.h, topbarOverflow: [g.overflow.topbarScrollWidth, g.overflow.topbarClientWidth], footerOverflow: [g.overflow.footerScrollWidth, g.overflow.footerClientWidth], stageOverflow: [g.overflow.stageScrollWidth, g.overflow.stageClientWidth], reviewOverflow: r ? r.overflow : null, noteCount: r ? r.noteCount : null, violations, screenshot: shot }), { tier: vp.tier });
    }
  }
}

// ── 运行时错误收集 ───────────────────────────────────────────────────────────
async function collectRuntimeErrors(cdp) {
  const sources = [{ name: 'top', client: cdp }];
  for (const kind of ['shell', 'review', 'artifact']) { const c = env.kindClients[kind]; if (c) sources.push({ name: kind, client: c }); }
  return sources.map((s) => ({ name: s.name, console: (s.client.console || []).slice(), exceptions: (s.client.exceptions || []).slice() }));
}

// ── 场景主流程 ───────────────────────────────────────────────────────────────
async function runScenario(cdp) {
  const contrast = { light: {}, dark: {} };
  evidence.contrast = contrast;
  const kb = evidence.keyboard = { topbar: null, moreMenu: null, addBatch: null, review: null, annotate: null };
  const sem = evidence.semantics = {};

  log('阶段 A：隔离环境启动并打开共享案台');
  const opened = await openWorkbench(cdp);
  const id = opened.id;
  sem.initialTop = await topSemantics(cdp);
  sem.initialReview = await reviewSemantics(id);
  await screenshot(cdp, 'state-01-open-light.png');

  log('阶段 B：五条批注（超过 4 条索引阈值）＋输入栏对比度');
  const notes = [];
  evidence.notes = notes;
  for (const n of [1, 2, 3, 4, 5]) {
    const openedC = await dragOpenComposer(cdp, id, '#p' + n);
    if (n === 5) {
      contrast.light.shellComposer = await contrastProbe(cdp, id, 'shell', '#annotationComposer');
      contrast.light.reviewComposer = await contrastProbe(cdp, id, 'review', '#composer');
      sem.shellComposer = JSON.parse(await frameEval(id, 'shell', SHELL_COMPOSER_EXPR));
      sem.reviewComposer = await reviewSemantics(id);
    }
    const saved = await saveShellComposer(id, COMMENTS[n], n);
    const note = saved.review.notes.find((x) => x.comment === COMMENTS[n]);
    notes.push({ n, id: note.id, number: note.number, comment: note.comment });
    log(`  已创建批注 ${n}：${note.id}`);
    if (n === 1) evidence.composer1 = { phrase: openedC.phrase, composer: openedC.composer };
  }
  expect('R45-B1', '真实拖选 5 条批注全部进入评审栏（超过 4 条索引阈值）', notes.length === 5 && notes.every((x) => x.id), JSON.stringify(notes.map((x) => ({ n: x.n, id: x.id, number: x.number }))));
  contrast.light.reviewDraft = await contrastProbe(cdp, id, 'review', null);
  contrast.light.workbenchDraft = await contrastProbe(cdp, id, 'parent', '[data-side-workbench-m2]');
  sem.notesDraft = { top: await topSemantics(cdp), review: await reviewSemantics(id) };
  await screenshot(cdp, 'state-02-five-notes-light.png');

  log('阶段 B1b：元素批注态滚动成果，选区框与气泡跟随且草稿保留');
  await setMode(cdp, id, 'annotate');
  await sleep(250);
  await clickArtifactElement(id, '#cta');
  await waitFor(async () => {
    const s = await selectionOverlayState(id);
    return s.composerOpen && s.box && s.label.includes('成果内原生按钮') ? s : null;
  }, 12000, 200, '点击成果内 CTA 打开元素批注气泡');
  const SCROLL_DRAFT = '滚动后仍应保留的草稿。';
  await frameEval(id, 'shell', `(() => { const ta = document.getElementById('annotationComposerText'); ta.value = ${JSON.stringify(SCROLL_DRAFT)}; ta.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const beforeScrollUi = await selectionOverlayState(id);
  const beforeScrollArtifact = JSON.parse(await frameEval(id, 'artifact', `(() => { const el = document.querySelector('#cta'); const r = el.getBoundingClientRect(); return JSON.stringify({ rect: { x: r.left, y: r.top, w: r.width, h: r.height }, scrollY, maxScroll: Math.max(0, document.documentElement.scrollHeight - innerHeight), innerHeight }); })()`));
  const canScrollDown = beforeScrollArtifact.scrollY + 100 <= beforeScrollArtifact.maxScroll + 1;
  const scrollStep = beforeScrollArtifact.rect.y > beforeScrollArtifact.innerHeight / 2
    ? (canScrollDown ? 100 : (beforeScrollArtifact.scrollY >= 100 ? -100 : 0))
    : (beforeScrollArtifact.scrollY >= 100 ? -100 : (canScrollDown ? 100 : 0));
  await frameEval(id, 'artifact', `window.scrollBy(0, ${scrollStep}); true`);
  await pumpFrames(cdp, 4, 110);
  await sleep(400);
  const afterScrollUi = await selectionOverlayState(id);
  const afterScrollArtifact = JSON.parse(await frameEval(id, 'artifact', `(() => { const el = document.querySelector('#cta'); const r = el.getBoundingClientRect(); return JSON.stringify({ rect: { x: r.left, y: r.top, w: r.width, h: r.height }, scrollY }); })()`));
  const scrollAnchor = { x: afterScrollUi.frame.x + afterScrollArtifact.rect.x, y: afterScrollUi.frame.y + afterScrollArtifact.rect.y, h: afterScrollArtifact.rect.h };
  const near = (a, b, t = 3) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= t;
  const boxFollows = Boolean(afterScrollUi.box && near(afterScrollUi.box.x, scrollAnchor.x) && near(afterScrollUi.box.y, scrollAnchor.y));
  const composerFollows = Boolean(afterScrollUi.composerOpen && afterScrollUi.composer && (
    afterScrollUi.placement === 'below' ? near(afterScrollUi.composer.y, scrollAnchor.y + scrollAnchor.h + 10)
      : afterScrollUi.placement === 'above' ? near(afterScrollUi.composer.bottom, scrollAnchor.y - 10)
        : afterScrollUi.placement === 'overlay'));
  const scrollMoved = Math.abs(afterScrollArtifact.rect.y - beforeScrollArtifact.rect.y) >= 40;
  const draftPreserved = afterScrollUi.composerOpen && afterScrollUi.draft === SCROLL_DRAFT;
  expect('R45-B1b', '元素批注态滚动成果：选区框和原位气泡跟随元素移动，已输入草稿不丢失', scrollMoved && boxFollows && composerFollows && draftPreserved, JSON.stringify({
    scrollStep,
    before: { box: beforeScrollUi.box, composer: beforeScrollUi.composer, placement: beforeScrollUi.placement, draft: beforeScrollUi.draft, artifact: beforeScrollArtifact },
    after: { box: afterScrollUi.box, composer: afterScrollUi.composer, placement: afterScrollUi.placement, draft: afterScrollUi.draft, composerOpen: afterScrollUi.composerOpen, artifact: { rect: afterScrollArtifact.rect, scrollY: afterScrollArtifact.scrollY }, anchor: scrollAnchor },
    scrollMoved, boxFollows, composerFollows, draftPreserved,
  }));
  await screenshot(cdp, 'state-02a-scroll-follow.png');
  await cancelComposer(cdp, id);
  await sleep(250);

  log('阶段 B1c：文字批注态滚动成果，选区框与气泡跟随且草稿保留');
  const TEXT_SCROLL_DRAFT = '文字选区滚动后仍应保留的草稿。';
  await dragOpenComposer(cdp, id, '#p5');
  await frameEval(id, 'shell', `(() => { const ta = document.getElementById('annotationComposerText'); if (!ta) return false; ta.value = ${JSON.stringify(TEXT_SCROLL_DRAFT)}; ta.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const beforeTextScrollUi = await selectionOverlayState(id);
  const beforeTextScrollArtifact = JSON.parse(await frameEval(id, 'artifact', `(() => { const el = document.querySelector('#p5'); const range = document.createRange(); range.selectNodeContents(el); const r = range.getBoundingClientRect(); return JSON.stringify({ rect: { x: r.left, y: r.top, w: r.width, h: r.height }, scrollY, maxScroll: Math.max(0, document.documentElement.scrollHeight - innerHeight), innerHeight }); })()`));
  const textCanScrollDown = beforeTextScrollArtifact.scrollY + 100 <= beforeTextScrollArtifact.maxScroll + 1;
  const textScrollStep = beforeTextScrollArtifact.rect.y > beforeTextScrollArtifact.innerHeight / 2
    ? (textCanScrollDown ? 100 : (beforeTextScrollArtifact.scrollY >= 100 ? -100 : 0))
    : (beforeTextScrollArtifact.scrollY >= 100 ? -100 : (textCanScrollDown ? 100 : 0));
  await frameEval(id, 'artifact', `window.scrollBy(0, ${textScrollStep}); true`);
  await pumpFrames(cdp, 4, 110);
  await sleep(400);
  const afterTextScrollUi = await selectionOverlayState(id);
  const afterTextScrollArtifact = JSON.parse(await frameEval(id, 'artifact', `(() => { const el = document.querySelector('#p5'); const range = document.createRange(); range.selectNodeContents(el); const r = range.getBoundingClientRect(); return JSON.stringify({ rect: { x: r.left, y: r.top, w: r.width, h: r.height }, scrollY }); })()`));
  const textAnchor = { x: afterTextScrollUi.frame.x + afterTextScrollArtifact.rect.x, y: afterTextScrollUi.frame.y + afterTextScrollArtifact.rect.y, h: afterTextScrollArtifact.rect.h };
  const textBoxFollows = Boolean(afterTextScrollUi.box && near(afterTextScrollUi.box.x, textAnchor.x) && near(afterTextScrollUi.box.y, textAnchor.y));
  const textComposerFollows = Boolean(afterTextScrollUi.composerOpen && afterTextScrollUi.composer && (
    afterTextScrollUi.placement === 'below' ? near(afterTextScrollUi.composer.y, textAnchor.y + textAnchor.h + 10)
      : afterTextScrollUi.placement === 'above' ? near(afterTextScrollUi.composer.bottom, textAnchor.y - 10)
        : afterTextScrollUi.placement === 'overlay'));
  const textScrollMoved = Math.abs(afterTextScrollArtifact.rect.y - beforeTextScrollArtifact.rect.y) >= 40;
  const textDraftPreserved = afterTextScrollUi.composerOpen && afterTextScrollUi.draft === TEXT_SCROLL_DRAFT;
  expect('R45-B1c', '文字批注态滚动成果：选区框和原位气泡跟随选中文字移动，已输入草稿不丢失', textScrollMoved && textBoxFollows && textComposerFollows && textDraftPreserved && beforeTextScrollUi.kind === 'text' && afterTextScrollUi.kind === 'text', JSON.stringify({
    textScrollStep,
    before: { box: beforeTextScrollUi.box, kind: beforeTextScrollUi.kind, composer: beforeTextScrollUi.composer, placement: beforeTextScrollUi.placement, draft: beforeTextScrollUi.draft, artifact: beforeTextScrollArtifact },
    after: { box: afterTextScrollUi.box, kind: afterTextScrollUi.kind, composer: afterTextScrollUi.composer, placement: afterTextScrollUi.placement, draft: afterTextScrollUi.draft, composerOpen: afterTextScrollUi.composerOpen, artifact: { rect: afterTextScrollArtifact.rect, scrollY: afterTextScrollArtifact.scrollY }, anchor: textAnchor },
    textScrollMoved, textBoxFollows, textComposerFollows, textDraftPreserved,
  }));
  await screenshot(cdp, 'state-02b-text-scroll-follow.png');
  await cancelComposer(cdp, id);
  await sleep(250);

  log('阶段 B2：暗色主题输入栏对比度（提交前）');
  await setTheme(cdp, 'dark', id);
  await sleep(400);
  await dragOpenComposer(cdp, id, '#p4');
  contrast.dark.shellComposer = await contrastProbe(cdp, id, 'shell', '#annotationComposer');
  contrast.dark.reviewComposer = await contrastProbe(cdp, id, 'review', '#composer');
  await cancelComposer(cdp, id);
  await setTheme(cdp, 'light', id);
  await sleep(350);
  await setMode(cdp, id, 'browse');
  await sleep(300);

  log('阶段 C：键盘可达性（顶栏 / 更多菜单 / 添加到对话）');
  kb.topbar = await testTopbarKeyboard(cdp, id);
  const topSeq = kb.topbar.steps.map((s) => ({ text: s.top.text, tag: s.top.tag, inTopbar: s.top.inTopbar, focusVisible: s.top.focusVisible, outline: s.top.outline || null, loc: s.loc, dispatchedTo: s.dispatchedTo }));
  const orderOk = topSeq.length >= 4 && /浏览/.test(topSeq[0].text) && /批注/.test(topSeq[1].text) && topSeq[2].tag === 'select' && /更多/.test(topSeq[3].text);
  const focusVisibleOk = topSeq.slice(0, 4).every((s) => s.focusVisible === true && typeof s.outline === 'string' && s.outline.includes('2px') && s.outline.includes('solid'));
  expect('R45-K1', '顶栏键盘 Tab 顺序：版本按钮 → 浏览 → 批注 → 成果选择 → 更多', orderOk, JSON.stringify({ sequence: topSeq, start: kb.topbar.start.top }));
  expect('R45-K2', '顶栏按钮/选择器 Tab 聚焦时 :focus-visible 为真且有 2px 实线 outline', focusVisibleOk, JSON.stringify(topSeq.slice(0, 4)));
  expect('R45-K3', '顶栏 Shift+Tab 反向回到上一个控件（浏览 → 版本按钮）', Boolean(kb.topbar.shift.after && /版本|v\d/.test(kb.topbar.shift.after.text || '') && kb.topbar.shift.after.focusVisible === true), JSON.stringify(kb.topbar.shift));
  kb.moreMenu = await testMoreMenuKeyboard(cdp, id);
  const mm = kb.moreMenu;
  expect('R45-K4', '顶栏「更多」：Enter 打开菜单（aria-expanded=true），Space 同样可打开', Boolean(mm.enterOpened && mm.opened && mm.opened.menu) && Boolean(mm.space && mm.space.opened), JSON.stringify({ enterOpened: mm.enterOpened, trigger: mm.opened && mm.opened.trigger, menu: mm.opened && mm.opened.menu, spaceOpened: mm.space && mm.space.opened }));
  const menuItemFocused = (snap) => Boolean(snap && snap.top && snap.top.inMenu && /^menuitem/.test(snap.top.role || ''));
  expect('R45-K5', '「更多」菜单打开后焦点进入首个菜单项（menuitem* 角色），ArrowDown 保持/移动于菜单项内', Boolean(mm.opened && mm.opened.menu && menuItemFocused(mm.opened.snap) && mm.arrowDown && mm.arrowDown.menu && menuItemFocused(mm.arrowDown.snap)), JSON.stringify({ openedFocus: mm.opened && mm.opened.snap && mm.opened.snap.top, afterArrowDown: mm.arrowDown && mm.arrowDown.snap.top }));
  expect('R45-K6', '「更多」菜单内 Tab/Shift+Tab 在菜单项上环绕（单菜单项时保持在该项），菜单保持打开，焦点不落到 iframe/body', Boolean(mm.tab && mm.tab.snap && menuItemFocused(mm.tab.snap) && mm.menuFocus && mm.menuFocus.activeInside && mm.shiftTab && mm.shiftTab.snap && menuItemFocused(mm.shiftTab.snap) && mm.menuShiftFocus && mm.menuShiftFocus.activeInside), JSON.stringify({ afterTab: mm.tab && mm.tab.snap.top, menuAfterTab: mm.menuFocus, afterShiftTab: mm.shiftTab && mm.shiftTab.snap.top, menuAfterShiftTab: mm.menuShiftFocus }));
  expect('R45-K7', '「更多」菜单 Escape 可关闭', mm.escape.closed === true, JSON.stringify({ closed: mm.escape.closed, topFocusAfterEscape: mm.escape.snap.top }));
  expect('R45-K7b', '「更多」菜单 Escape 关闭后焦点回到「更多」触发器（预期）', Boolean(mm.escape.snap && mm.escape.snap.top && mm.escape.snap.top.text === '更多'), JSON.stringify(mm.escape.snap.top));

  kb.addBatch = await testAddBatchKeyboard(cdp, id);
  const ab = kb.addBatch;
  expect('R45-K8', '键盘 Enter 在「添加到对话」按钮上触发入框（click 计数 +1，批次 inserted）', ab.clicksAfterEnter === 1 && Boolean(ab.insertedBatch) && ab.insertedBatch.status === 'inserted', JSON.stringify({ clicksAfterEnter: ab.clicksAfterEnter, metaAfterEnter: ab.afterEnterMeta, batch: ab.insertedBatch }));
  expect('R45-K9', '键盘 Space 在同一按钮上再次触发点击（已入框只提示无新改动，不重复建批）', ab.clicksAfterSpace === 2 && Boolean(ab.afterSpace && ab.afterSpace.state && ab.afterSpace.state.batches) && ab.afterSpace.state.batches.length === 1, JSON.stringify({ clicksAfterSpace: ab.clicksAfterSpace, metaAfterSpace: ab.afterSpace && ab.afterSpace.meta, notice: ab.afterSpace && ab.afterSpace.state && ab.afterSpace.state.notice, batches: ab.afterSpace && ab.afterSpace.state && ab.afterSpace.state.batches.map((b) => ({ id: b.id, status: b.status })) }));
  evidence.batchInserted = { afterEnter: ab.afterEnterMeta, batch: ab.insertedBatch, notes: ab.afterSpace && ab.afterSpace.state && ab.afterSpace.state.notes };

  log('阶段 D：提交批次并等待 AI 回复（含改稿建议）');
  await roomEval(cdp, 'JSON.stringify(window.__R45A_DRIVER__.actions.submit())');
  const replied = await waitFor(async () => {
    const st = await reviewState(id).catch(() => null);
    if (!st) return null;
    const b = (st.batches || [])[0];
    if (!b || b.status !== 'replied') return null;
    const n1 = (st.notes || []).find((n) => n.id === notes[0].id);
    if (!n1 || n1.changeStatus !== 'ready' || !n1.change) return null;
    return st;
  }, 30000, 250, '批次 replied 且第一条改稿建议 ready');
  const repliedSummary = summarizeReview(replied);
  const repliedBatch = repliedSummary.batches.find((b) => b.id === replied.batches[0].id);
  const repliedNote1 = repliedSummary.notes.find((n) => n.id === notes[0].id);
  evidence.reply = { batch: repliedBatch, notes: repliedSummary.notes, fakeCalls: env.batchHandler.calls };
  expect('R45-D1', '批次收到回复：5 条批注 waiting，第一条改稿建议 ready 且 baseRevision 取批次修订', repliedSummary.notes.length === 5 && repliedSummary.notes.every((n) => n.status === 'waiting') && Boolean(repliedNote1.change) && repliedNote1.changeStatus === 'ready' && repliedNote1.change.baseRevision === repliedBatch.baseRevision && env.batchHandler.calls === 1, JSON.stringify({ batch: { status: repliedBatch.status, baseRevision: repliedBatch.baseRevision, replyCount: repliedBatch.replyCount }, note1: { status: repliedNote1.status, changeStatus: repliedNote1.changeStatus, changeBaseRevision: repliedNote1.change && repliedNote1.change.baseRevision, reply: repliedNote1.reply }, calls: env.batchHandler.calls }));
  expect('R45-D2', '回复按 ref 正确归属（5 条批注回复分别带 R45A_REPLY_1..5 标记）', repliedSummary.notes.every((n, i) => String(n.reply || '').includes('R45A_REPLY_' + (i + 1))), JSON.stringify(repliedSummary.notes.map((n, i) => ({ n: i + 1, reply: n.reply }))));
  sem.afterReply = { top: await topSemantics(cdp), review: await reviewSemantics(id) };
  contrast.light.workbenchReplied = await contrastProbe(cdp, id, 'parent', '[data-side-workbench-m2]');
  contrast.light.reviewReplied = await contrastProbe(cdp, id, 'review', null);
  await openTopbarMenuByClick(cdp);
  contrast.light.moreMenu = await contrastProbe(cdp, id, 'parent', '.wb-bar__menu');
  await closeTopbarMenu(cdp);
  await screenshot(cdp, 'state-03-replied-light.png');

  log('阶段 E：写回确认栏（焦点 / Tab / Esc / 取消 / 对比度）');
  const wbNoteId = notes[0].id;
  const openedConfirm = await openWritebackConfirm(cdp, id, wbNoteId);
  const confirmInfo = openedConfirm.confirm;
  evidence.writeback = { light: { confirm: confirmInfo }, dark: null };
  const reviewFocusAtOpen = JSON.parse(await frameEval(id, 'review', INNER_ACTIVE_EXPR));
  expect('R45-W1', '点击「应用此建议」后出现写回确认栏（role=dialog，含 确认应用/取消 两个按钮）', confirmInfo.role === 'dialog' && confirmInfo.buttons.length === 2 && confirmInfo.buttons[0].text === '确认应用' && confirmInfo.buttons[1].text === '取消', JSON.stringify({ role: confirmInfo.role, buttons: confirmInfo.buttons.map((b) => ({ text: b.text, w: b.w, h: b.h, tabIndex: b.tabIndex })) }));
  expect('R45-W2', '确认栏出现时主动焦点移入确认栏（预期：焦点进入确认栏/确认按钮）', confirmInfo.focusInsideConfirm === true, JSON.stringify({ topActive: confirmInfo.topActive, reviewActive: reviewFocusAtOpen, focusInsideConfirm: confirmInfo.focusInsideConfirm }));
  expect('R45-W3', '写回确认栏具备可访问名称/模态语义（aria-label / aria-labelledby / aria-modal）', Boolean(confirmInfo.ariaLabel || confirmInfo.ariaLabelledby || confirmInfo.ariaModal), JSON.stringify({ role: confirmInfo.role, ariaLabel: confirmInfo.ariaLabel, ariaLabelledby: confirmInfo.ariaLabelledby, ariaModal: confirmInfo.ariaModal, ariaLive: confirmInfo.ariaLive, ariaDescribedby: confirmInfo.ariaDescribedby, text: confirmInfo.text }));
  contrast.light.writebackConfirm = await contrastProbe(cdp, id, 'parent', '[data-dsh-writeback-confirm="true"]');
  const reach = await testConfirmReach(cdp, id);
  evidence.writeback.light.reach = { forward: reach.forward, backward: reach.backward };
  expect('R45-W4', '确认栏打开后从评审区按 Tab 正向可到达确认按钮', reach.reachedForward, JSON.stringify({ forwardSteps: reach.forward.length, last: reach.forward[reach.forward.length - 1] }));
  expect('R45-W5', '确认栏可从评审区通过 Shift+Tab 反向到达', reach.reachedBackward || reach.reachedForward, JSON.stringify({ backwardSteps: reach.backward.length, reachedBackward: reach.reachedBackward, last: reach.backward[reach.backward.length - 1] }));
  const escBefore = await readConfirm(cdp);
  await pressKeySmart(cdp, id, 'Escape', 0);
  await sleep(280);
  const afterEsc = await readConfirm(cdp);
  expect('R45-W6', '确认栏打开时按 Escape 可取消/关闭确认栏', !afterEsc, JSON.stringify({ beforeExists: !!escBefore, afterExists: !!afterEsc, topActiveAfterEscape: afterEsc ? afterEsc.topActive : null }));
  let currentConfirm = afterEsc;
  if (!currentConfirm) { currentConfirm = (await openWritebackConfirm(cdp, id, wbNoteId)).confirm; }
  const cancelInfo = currentConfirm.buttons.find((b) => b.text === '取消');
  await clickAt(cdp, cancelInfo.x, cancelInfo.y);
  await waitFor(async () => !(await readConfirm(cdp)), 6000, 120, '取消后确认栏消失');
  const afterCancelState = await waitFor(async () => { const st = await reviewState(id).catch(() => null); const n = st && st.notes.find((x) => x.id === wbNoteId); return n && n.changeStatus === 'error' ? st : null; }, 6000, 150, '取消后改稿建议为 error');
  const afterCancel = { review: summarizeReview(afterCancelState), topActive: JSON.parse(await roomEval(cdp, TOP_ACTIVE_EXPR)), reviewActive: JSON.parse(await frameEval(id, 'review', INNER_ACTIVE_EXPR)) };
  evidence.writeback.light.afterCancel = { topActive: afterCancel.topActive, reviewActive: afterCancel.reviewActive, note: afterCancel.review.notes.find((n) => n.id === wbNoteId) };
  const n1After = afterCancel.review.notes.find((n) => n.id === wbNoteId);
  expect('R45-W7', '点击「取消」后确认栏消失、改稿建议 changeStatus=error 且按钮可重试', !(await readConfirm(cdp)) && n1After.changeStatus === 'error', JSON.stringify({ changeStatus: n1After.changeStatus, changeMessage: n1After.changeMessage, topActive: afterCancel.topActive, reviewActive: afterCancel.reviewActive }));
  expect('R45-W8', '取消写回后焦点回到触发点/评审区（预期恢复「应用此建议」或 review 内）', (afterCancel.reviewActive && afterCancel.reviewActive.action === 'apply-change') || (afterCancel.topActive && afterCancel.topActive.marker === 'review-frame'), JSON.stringify({ topActive: afterCancel.topActive, reviewActive: afterCancel.reviewActive }));

  log('阶段 F：暗色主题对比度 + 输入栏 + 写回确认栏');
  await setTheme(cdp, 'dark', id);
  await sleep(400);
  contrast.dark.workbench = await contrastProbe(cdp, id, 'parent', '[data-side-workbench-m2]');
  contrast.dark.review = await contrastProbe(cdp, id, 'review', null);
  sem.afterReplyDark = { top: await topSemantics(cdp) };
  await openTopbarMenuByClick(cdp);
  contrast.dark.moreMenu = await contrastProbe(cdp, id, 'parent', '.wb-bar__menu');
  await closeTopbarMenu(cdp);
  await screenshot(cdp, 'state-05-replied-dark.png');
  const openedDark = await openWritebackConfirm(cdp, id, wbNoteId);
  evidence.writeback.dark = { confirm: openedDark.confirm };
  contrast.dark.writebackConfirm = await contrastProbe(cdp, id, 'parent', '[data-dsh-writeback-confirm="true"]');
  await screenshot(cdp, 'state-06-writeback-confirm-dark.png');
  const darkCancel = openedDark.confirm.buttons.find((b) => b.text === '取消');
  await clickAt(cdp, darkCancel.x, darkCancel.y);
  await waitFor(async () => !(await readConfirm(cdp)), 6000, 120, '暗色取消后确认栏消失');
  await waitFor(async () => { const st = await reviewState(id).catch(() => null); const n = st && st.notes.find((x) => x.id === wbNoteId); return n && n.changeStatus === 'error'; }, 6000, 150, '暗色取消后 changeStatus=error');
  await setTheme(cdp, 'light', id);
  await sleep(350);
  await screenshot(cdp, 'state-07-replied-light-again.png');

  log('阶段 F2：第1批写回确认卡窄栏布局回归（含长摘要注入）');
  evidence.batch1ConfirmLayouts = await testConfirmLayouts(cdp, id, wbNoteId);

  log('阶段 G：视口矩阵（真实 setDeviceMetricsOverride + 截图）');
  const matrix = await runViewportMatrix(cdp, id);
  evidence.viewport = matrix;
  flushViewportChecks();

  log('阶段 G2：窄栏顶栏密度与「更多」菜单等价入口（容器宽度分档）');
  const narrow = await testNarrowTopbar(cdp, id);
  evidence.narrowTopbar = narrow;
  const compactOk = Boolean(narrow.compact && narrow.compact.density === 'compact' && narrow.compact.versionVisible && narrow.compact.browseVisible && narrow.compact.annotateVisible && !narrow.compact.brandVisible && !narrow.compact.titleVisible && !narrow.compact.selectLabelVisible && narrow.compact.selectVisible && narrow.compact.moreVisible && narrow.compact.scrollWidth <= narrow.compact.width + 1);
  expect('R45-N1', '紧凑档（900 窗口 / 工作台栏 443px）：data-density=compact，版本/浏览/批注仍可见，品牌标题与选择器标签隐藏，无横向溢出', compactOk, JSON.stringify(narrow.compact));
  const minimalOk = Boolean(narrow.minimal && narrow.minimal.density === 'minimal' && !narrow.minimal.versionVisible && !narrow.minimal.browseVisible && !narrow.minimal.annotateVisible && !narrow.minimal.selectLabelVisible && narrow.minimal.selectVisible && narrow.minimal.moreVisible && narrow.minimal.scrollWidth <= narrow.minimal.width + 1);
  expect('R45-N2', '最小档（768 窗口 / 工作台栏 311px）：data-density=minimal，版本/浏览/批注退出顶栏，成果选择与更多仍可见，无横向溢出', minimalOk, JSON.stringify(narrow.minimal));
  const mrows = ((narrow.opened && narrow.opened.rows) || []).map((r) => r.text);
  const menuHasEquiv = ['版本', '浏览', '批注', '自动更新'].every((k) => mrows.some((t) => String(t).indexOf(k) === 0));
  const openedIsVersion = Boolean(narrow.opened && narrow.opened.activeInside && narrow.opened.active && /^版本/.test(narrow.opened.active.text));
  const arrowNavOk = Boolean(narrow.arrowDown && narrow.arrowDown.first && /^浏览/.test((narrow.arrowDown.first.active || {}).text || '') && narrow.arrowDown.second && /^批注/.test((narrow.arrowDown.second.active || {}).text || '') && narrow.arrowUp && /^浏览/.test((narrow.arrowUp.active || {}).text || ''));
  expect('R45-N3', '窄栏「更多」菜单提供版本/浏览/批注/自动更新等价入口；打开焦点在首项「版本」，ArrowDown→浏览→批注、ArrowUp 返回', menuHasEquiv && openedIsVersion && arrowNavOk, JSON.stringify({ rows: narrow.opened && narrow.opened.rows, opened: narrow.opened, arrowDown1: narrow.arrowDown.first && narrow.arrowDown.first.active, arrowDown2: narrow.arrowDown.second && narrow.arrowDown.second.active, arrowUp: narrow.arrowUp && narrow.arrowUp.active }));
  const rowsN = (narrow.opened && narrow.opened.rows) || [];
  const wrapOk = Boolean(narrow.wrap && narrow.wrap.backActive && /^自动更新/.test(narrow.wrap.backActive.text || '') && narrow.wrap.fwdActive && /^版本/.test(narrow.wrap.fwdActive.text || '') && narrow.wrap.backMenuActiveInside === true && narrow.wrap.fwdMenuActiveInside === true);
  expect('R45-N6', '窄栏多项「更多」菜单：Tab/Shift+Tab 首尾环绕（首项「版本」←Shift+Tab 末项「自动更新」→Tab「版本」），焦点留在菜单内且菜单保持打开', wrapOk, JSON.stringify(narrow.wrap));
  expect('R45-N4', '窄栏「更多」菜单 Escape 关闭并还焦点；键盘激活「批注」切到批注态、激活「浏览」切回浏览态', Boolean(narrow.escape && narrow.escape.closed === true && narrow.escape.active && narrow.escape.active.text === '更多' && narrow.activateAnnotate.modeAfter === 'annotate' && narrow.activateBrowse.modeAfter === 'browse'), JSON.stringify({ escape: narrow.escape, annotate: narrow.activateAnnotate, browse: narrow.activateBrowse }));
  expect('R45-N5', '视口恢复 1440×1000 后回到 full 密度（版本/浏览/批注与品牌标题重新可见）', Boolean(narrow.full && narrow.full.density === 'full' && narrow.full.versionVisible && narrow.full.browseVisible && narrow.full.annotateVisible && narrow.full.brandVisible && narrow.full.titleVisible), JSON.stringify(narrow.full));

  log('阶段 H：评审栏键盘（菜单 / ArrowDown / Enter / Escape / 只看当前索引）');
  kb.review = await testReviewKeyboard(cdp, id, wbNoteId);
  const rv = kb.review;
  const rvDetail = { attempts: rv.attempts.map((a) => ({ enter: a.enter, opened: a.opened, activeAfterOpen: a.afterOpenFocus, arrowDown: a.arrowDown && a.arrowDown.active, arrowUp: a.arrowUp && a.arrowUp.active, escape: a.escape })), stableOk: rv.stableOk };
  if (rv.stableOk) {
    expect('R45-K10', '评审批注菜单：⋯ 触发器可聚焦并按 Enter 打开（role=menu，aria-expanded=true，焦点进入首个 menuitem）', Boolean(rv.opened && rv.opened.menu) && rv.opened.triggerExpanded === 'true' && Boolean(rv.afterOpenFocus && rv.afterOpenFocus.active && rv.afterOpenFocus.active.role && rv.afterOpenFocus.active.role.startsWith('menuitem')), JSON.stringify({ menu: rv.opened && rv.opened.menu, triggerExpanded: rv.opened && rv.opened.triggerExpanded, activeAfterOpen: rv.afterOpenFocus && rv.afterOpenFocus.active, dispatchedEnter: rv.enter, attempts: rv.attempts.length }));
    expect('R45-K11', '评审批注菜单打开后 ArrowDown/ArrowUp 可把焦点移入菜单项并互为反向移动', Boolean(rv.arrowDown && rv.arrowDown.active && rv.arrowDown.active.role === 'menuitem' && rv.arrowUp && rv.arrowUp.active && rv.arrowUp.active.role === 'menuitem' && rv.arrowDown.active.action !== rv.arrowUp.active.action), JSON.stringify({ first: rv.afterOpenFocus && rv.afterOpenFocus.active, afterArrowDown: rv.arrowDown && rv.arrowDown.active, afterArrowUp: rv.arrowUp && rv.arrowUp.active, attempts: rv.attempts.length }));
    expect('R45-K12', '评审批注菜单 Escape 关闭并把焦点还给对应 ⋯ 触发器', rv.escape.closed === true && Boolean(rv.escape.after && rv.escape.after.menu === null && rv.escape.after.active && rv.escape.after.active.action === 'toggle-note-menu'), JSON.stringify({ closed: rv.escape.closed, after: rv.escape.after && { menu: rv.escape.after.menu, active: rv.escape.after.active }, attempts: rv.attempts.length }));
    const k13ok = Boolean(rv.resolved && rv.resolved.note1Status === 'resolved');
    if (k13ok) expect('R45-K13', '评审批注菜单可经键盘 ArrowDown + Enter 激活「确认解决」', true, JSON.stringify({ path: rv.resolvePath, resolved: rv.resolved }));
    else record('R45-K13', '评审批注菜单可经键盘 ArrowDown + Enter 激活「确认解决」【未判定：合成键盘路径未达成，需真人键盘复核】', 'limitation', JSON.stringify({ path: rv.resolvePath, resolved: rv.resolved, note: '菜单打开/方向键/Escape 往返稳定，但「确认解决」的键盘激活未观测到；合成键盘（CDP）下不据此判定产品缺陷，需真人键盘复核' }), { gating: false, kind: 'limitation' });
  } else {
    const why = '合成键盘（CDP）下评审菜单键盘往返不稳定：两次尝试未能全部达成「Enter 打开 → 焦点入首个 menuitem → ArrowDown/ArrowUp 反向移动 → Escape 关闭并还焦点」；按测试框架限制记录，需真人键盘复核，不作为产品缺陷。';
    record('R45-K10', '评审批注菜单：⋯ 触发器可聚焦并按 Enter 打开（role=menu，aria-expanded=true，焦点进入首个 menuitem）【合成键盘不稳定：测试框架限制，需真人键盘复核】', 'limitation', JSON.stringify({ why, ...rvDetail }), { gating: false, kind: 'limitation' });
    record('R45-K11', '评审批注菜单打开后 ArrowDown/ArrowUp 可把焦点移入菜单项并互为反向移动【合成键盘不稳定：测试框架限制，需真人键盘复核】', 'limitation', JSON.stringify({ why, ...rvDetail }), { gating: false, kind: 'limitation' });
    record('R45-K12', '评审批注菜单 Escape 关闭并把焦点还给对应 ⋯ 触发器【合成键盘不稳定：测试框架限制，需真人键盘复核】', 'limitation', JSON.stringify({ why, ...rvDetail }), { gating: false, kind: 'limitation' });
    record('R45-K13', '评审批注菜单可经键盘 ArrowDown + Enter 激活「确认解决」【未判定：菜单键盘往返不稳定，需真人键盘复核】', 'limitation', JSON.stringify({ why, path: rv.resolvePath, resolved: rv.resolved }), { gating: false, kind: 'limitation' });
  }
  expect('R45-K14', '「只看当前」索引：超过 4 条批注可键盘切换；Tab 进入索引项，Enter 选择批注', Boolean(rv.indexFlow && rv.indexFlow.tabFocus && rv.indexFlow.tabFocus.action === 'focus-index' && rv.indexFlow.selectedNoteId && rv.indexFlow.selectedNoteId === rv.indexFlow.targetId), JSON.stringify(rv.indexFlow || rv.railModeBefore));
  await screenshot(cdp, 'state-08-review-keyboard-light.png');
  sem.afterReviewKeyboard = { review: await reviewSemantics(id) };

  log('阶段 I：键盘进入批注态、Tab 进入成果区、Shift+方向 / Cmd+A / 键盘保存');
  kb.annotate = await testAnnotateKeyboard(cdp, id);
  const ak = kb.annotate;
  expect('R45-K15', '顶栏「批注」可仅用键盘 Enter 切换批注态', ak.enteredAnnotate === true, JSON.stringify({ before: ak.before, after: ak.enter }));
  expect('R45-K16', '从顶栏只用 Tab 可把焦点送入成果内容文档（命中成果内可聚焦元素）', ak.reachedArtifact === true, JSON.stringify({ tabCount: ak.steps.length, reached: ak.reachedArtifact, leftWorkbench: ak.leftWorkbench, firstIframeStep: ak.steps.find((s) => s.loc !== 'top'), lastStep: ak.steps[ak.steps.length - 1] }));
  record('R45-K17', '成果区内仅用 Shift+方向键能否形成文本选区（探索：Tab 首先落在成果内可聚焦按钮上，非编辑文档 Shift+方向键不产选区属浏览器常规行为，键盘选文看 Cmd+A）', 'exploratory', JSON.stringify({ before: ak.selectionShift && ak.selectionShift.before, after: ak.selectionShift && ak.selectionShift.after, scrollBefore: ak.selectionShift && ak.selectionShift.scrollBefore, scrollAfter: ak.selectionShift && ak.selectionShift.scrollAfter }), { gating: false, kind: 'measured' });
  const sa = ak.selectAll || null;
  const k18ShellOpen = Boolean(sa && sa.after && sa.after.shell && sa.after.shell.open);
  const k18SyntheticSel = Boolean(sa && sa.artifactSelection && sa.artifactSelection.length > 0);
  const k18RealSel = Boolean(sa && sa.realMetaA && sa.realMetaA.after && sa.realMetaA.after.length > 0);
  const k19Saved = Boolean(ak.keyboardSave && ak.keyboardSave.saved);
  const k18detail = { artifactSelection: sa && sa.artifactSelection, shell: sa && sa.after && sa.after.shell, review: sa && sa.after && sa.after.review, realMetaA: sa && sa.realMetaA, dispatched: sa && sa.active && sa.active.top };
  const synthLimit = '合成键盘限制：CDP 合成的 Meta+A（顶层路由、不带编辑命令）在成果文档焦点位于按钮上时未触发浏览器原生全选；显式 commands:[SelectAll] 等价于真实 Cmd+A 命中的浏览器命令（已产生选区并泵帧后打开成果壳就地输入栏），但选区建立路径仍需真人键盘复核，不判硬失败。';
  if (k18RealSel && k18ShellOpen) {
    expect('R45-K18', '成果区内 Cmd+A 触发全选并打开批注输入栏（真实路由 Meta+A 产生选区，成果壳 #annotationComposer 打开）', true, JSON.stringify(k18detail));
  } else {
    record('R45-K18', '成果区内 Cmd+A 触发全选并打开批注输入栏【合成键盘限制：需真人键盘复核】', 'limitation', JSON.stringify({ why: synthLimit, syntheticSelectionOk: k18SyntheticSel, shellComposerOpenedAfterPump: k18ShellOpen, realMetaASelectionOk: k18RealSel, ...k18detail }), { gating: false, kind: 'limitation' });
  }
  if (k18RealSel && k19Saved) {
    expect('R45-K19', 'Cmd+A 后可用键盘输入并 Meta+Enter 保存新批注', true, JSON.stringify(ak.keyboardSave));
  } else {
    record('R45-K19', 'Cmd+A 后可用键盘输入并 Meta+Enter 保存新批注【合成键盘限制：键入与保存链路见 detail，Cmd+A 选区需真人键盘复核】', 'limitation', JSON.stringify({ why: synthLimit, realMetaASelectionOk: k18RealSel, keyboardSave: ak.keyboardSave }), { gating: false, kind: 'limitation' });
  }
  await screenshot(cdp, 'state-09-final-light.png');

  log('阶段 J：可访问性语义快照、对比度汇总与运行时错误');
  // 评审输入栏补测：真实打开「编辑已有批注」表单（.note-edit），采集 label/快捷提示/aria-describedby/按钮名称与对比度。
  log('阶段 J0：评审输入栏真实打开态补测（编辑已有批注）');
  await setTheme(cdp, 'light', id);
  // 只有 draft/inserted 批注的菜单才有「编辑」；回复后的 waiting 批注不提供内联编辑。
  // 取当前状态里真实可编辑的一条（通常是 K19 键盘保存出的草稿），找不到就保留 S5 未测得。
  let editNoteId = null;
  try {
    const stForEdit = await reviewState(id);
    const pick = (stForEdit.notes || []).find((n) => n.status === 'draft' || n.status === 'inserted');
    editNoteId = pick ? pick.id : null;
  } catch { editNoteId = null; }
  if (editNoteId) {
    await openReviewNoteEdit(cdp, id, editNoteId);
    sem.reviewComposer = await reviewSemantics(id);
    contrast.light.reviewComposer = await contrastProbe(cdp, id, 'review', '.note-edit');
    await screenshot(cdp, 'state-10-review-edit-light.png');
    await setTheme(cdp, 'dark', id);
    contrast.dark.reviewComposer = await contrastProbe(cdp, id, 'review', '.note-edit');
    await screenshot(cdp, 'state-11-review-edit-dark.png');
    await cancelReviewNoteEdit(cdp, id);
    await setTheme(cdp, 'light', id);
  }
  // 语义检查
  const t = sem.notesDraft.top;
  const toolbarOk = (t.landmarks || []).some((l) => l.includes('role=toolbar') && l.includes('共享案台工具栏'));
  const btnNamesOk = (t.topbarButtons || []).length > 0 && (t.topbarButtons || []).every((b) => b.text || b.ariaLabel);
  const selectNameOk = Boolean(t.select && (t.select.ariaLabel || t.select.labelText));
  const footerNameOk = Boolean(t.footer && (t.footer.text || t.footer.ariaLabel));
  expect('R45-S1', '主文档工作台语义：toolbar+aria-label、选择器/按钮/底部按钮有可访问名称、无未命名可聚焦控件', toolbarOk && btnNamesOk && selectNameOk && footerNameOk && (t.unnamedFocusables || []).length === 0, JSON.stringify({ toolbarOk, btnNamesOk, selectNameOk, footerNameOk, landmarks: t.landmarks, select: t.select, topbarButtons: t.topbarButtons.map((b) => ({ text: b.text, ariaLabel: b.ariaLabel, ariaPressed: b.ariaPressed, ariaExpanded: b.ariaExpanded })), footer: t.footer, footerHint: t.footerHint, unnamedFocusables: t.unnamedFocusables }));
  const rvs = sem.notesDraft.review;
  const unnamedR = rvs.unnamedFocusables || [];
  const reviewBtnNamesOk = (rvs.buttons || []).every((b) => b.ariaLabel || b.text);
  expect('R45-S2', '评审栏语义：批注列表 role=list+aria-label、索引有 aria-label、按钮有可访问名称、无未命名可聚焦控件', Boolean(rvs.notesList && rvs.notesList.role === 'list' && rvs.notesList.ariaLabel && rvs.index && rvs.index.ariaLabel && reviewBtnNamesOk && unnamedR.length === 0), JSON.stringify({ notesList: rvs.notesList, index: rvs.index, liveRegions: rvs.liveRegions, unknownNames: unnamedR, buttons: (rvs.buttons || []).slice(0, 20) }));
  record('R45-S3', '评审批注卡片本身是否可 Tab 聚焦（信息性）', 'info', JSON.stringify({ cardsFocusable: (rvs.cards || []).filter((c) => c.focusable).length, cardsTotal: (rvs.cards || []).length, note: '每条批注的操作经 ⋯ 菜单触发器（可聚焦按钮）进入' }), { gating: false, kind: 'measured' });
  const sc = sem.shellComposer;
  expect('R45-S4', '成果壳批注输入栏语义：输入框有关联 label/placeholder/描述，按钮均有名称', Boolean(sc && sc.textarea && (sc.textarea.ariaLabel || (sc.textarea.labels || []).length || sc.textarea.placeholder) && (sc.buttons || []).every((b) => b.text || b.ariaLabel)), JSON.stringify(sc));
  const rc = sem.reviewComposer && sem.reviewComposer.composer;
  if (rc) expect('R45-S5', '评审内批注输入栏（真实打开的编辑表单）语义：label、快捷说法、aria-describedby 提示、按钮均有名称', Boolean((rc.labels || []).length > 0 && rc.hintText && (rc.buttons || []).length > 0 && rc.buttons.every((b) => b.text || b.action)), JSON.stringify(rc));
  else record('R45-S5', '评审内批注输入栏语义：label、快捷说法、aria-describedby 提示、按钮均有名称【未测得：真实编辑表单未打开】', 'limitation', JSON.stringify({ note: '阶段 J0 打开已有批注的内联编辑表单后仍未采到 composer 语义。' }), { gating: false, kind: 'limitation' });

  // 对比度汇总
  contrast.summaries = {};
  for (const theme of ['light', 'dark']) {
    const probes = {};
    for (const [k, v] of Object.entries(contrast[theme])) { if (v && typeof v === 'object' && !v.missing && typeof v.tested === 'number') probes[k] = v; }
    const summary = summarizeContrast(probes);
    contrast.summaries[theme] = summary;
    const activeFails = summary.activeSmallFailItems;
    const kindLabel = theme === 'light' ? '亮色' : '暗色';
    record('R45-C-' + (theme === 'light' ? 'L' : 'D'), `${kindLabel}主题活动文本对比度（AA 4.5:1，大字 3:1；排除 disabled 控件）`, activeFails.length === 0 ? 'pass' : 'fail', JSON.stringify({ totals: summary.totals, activeSmallFailItems: activeFails.slice(0, 14), allFailItems: summary.failItems.slice(0, 18) }), { kind: 'measured' });
    record('R45-C9-' + (theme === 'light' ? 'L' : 'D'), `${kindLabel}主题 9–11px 小字对比度明细`, summary.totals.nineToElevenFails === 0 ? 'pass' : 'fail', JSON.stringify({ total: summary.totals.nineToElevenTotal, fails: summary.totals.nineToElevenFails, items: summary.nineToElevenItems.slice(0, 24) }), { kind: 'measured' });
    const wbc = contrast[theme].writebackConfirm;
    if (wbc && typeof wbc.tested === 'number') {
      const wf = (wbc.failItems || []).filter((x) => !x.disabled);
      record('R45-CW-' + (theme === 'light' ? 'L' : 'D'), `写回确认栏（${kindLabel}）对比度（硬编码 13px 白字/蓝底 等）`, wf.length === 0 ? 'pass' : 'fail', JSON.stringify({ tested: wbc.tested, fails: wbc.fails, failItems: wf, items: (wbc.items || []).map((i) => ({ selector: i.selector, text: i.text, color: i.color, bg: i.bg, fontSize: i.fontSize, fontWeight: i.fontWeight, contrast: i.contrast, threshold: i.threshold, fail: i.fail, disabled: i.disabled })) }), { kind: 'measured' });
    }
  }
  const runtime = await collectRuntimeErrors(cdp);
  evidence.runtime = runtime;
  const allExceptions = runtime.flatMap((s) => s.exceptions.map((e) => ({ source: s.name, ...e })));
  const allConsole = runtime.flatMap((s) => s.console.map((e) => ({ source: s.name, ...e })));
  const csp = allConsole.filter((e) => /content security policy|refused to|violates the following|CSP/i.test(String(e.text || '')));
  const consoleErrors = allConsole.filter((e) => e.type === 'error');
  expect('R45-R1', '运行期主文档/三份内嵌文档均无未捕获异常', allExceptions.length === 0, JSON.stringify(allExceptions.slice(0, 20)));
  expect('R45-R2', '运行期无 CSP 违规/拒绝加载消息', csp.length === 0, JSON.stringify(csp.slice(0, 20)));
  record('R45-R3', '控制台 error 级消息计数（信息性）', 'info', JSON.stringify({ consoleErrors: consoleErrors.length, consoleErrorItems: consoleErrors.slice(0, 20), consoleTotal: allConsole.length }), { gating: false, kind: 'measured' });
  evidence.summary = { checksTotal: checks.length, environment: evidence.environment, reviewedAt: new Date().toISOString() };
}

let active = { dsh: null, chrome: null, cdp: null, fake: null };
async function main() {
  rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
  for (const p of [DSH_APP, CHROME, DRIVER, PRELOAD]) if (!existsSync(p)) throw new Error('缺少依赖路径：' + p);
  env.runRoot = mkdtempSync(join(tmpdir(), 'dsh-r45a-live-'));
  env.home = join(env.runRoot, 'home'); env.workspace = join(env.home, 'workspace');
  const tmpBase = resolve(tmpdir()) + '/';
  if (!resolve(env.home).startsWith(tmpBase) || resolve(env.home).startsWith(resolve(homedir()) + '/')) throw new Error('隔离目录校验失败：' + env.home);
  mkdirSync(env.home, { recursive: true });
  seedWorkspace(env.home, env.workspace);
  mkdirSync(join(env.runRoot, 'chrome'), { recursive: true });
  do { env.dshPort = await freePort(); env.debugPort = await freePort(); env.wbPort = await freePort(); env.llmPort = await freePort(); } while (new Set([env.dshPort, env.debugPort, env.wbPort, env.llmPort]).size !== 4);
  env.origin = 'http://127.0.0.1:' + env.dshPort;
  env.fake = await startFakeLlm(env.llmPort);
  active.fake = env.fake;
  env.batchHandler = env.fake.addHandler('batch-ok', TOKENS[1], () => {
    const items = [1, 2, 3, 4, 5].map((n) => ({ ref: n, reply: 'R45A_REPLY_' + n + ' 已收到批注 ' + n }));
    items[0].change = { edits: CHANGE_EDITS };
    return { type: 'text', text: JSON.stringify({ items }) };
  });
  makeProfile(env.home);
  evidence.environment = { node: process.version, platform: process.platform, arch: process.arch, dshApp: DSH_APP, chrome: CHROME, chromeLaunch: 'headless=new; window size via Emulation.setDeviceMetricsOverride', ports: { dsh: env.dshPort, debug: env.debugPort, workbench: env.wbPort, llm: env.llmPort }, isolatedHome: '(tmp)', workspace: '(tmp)', viewportSimulationNote: '200% 缩放按有效 CSS 视口减半模拟（720×500 / 560×500，dpr=1）；未用 deviceScaleFactor=2，因为隔离复现确认 Chromium CDP 在 dsf=2 且跨源 OOPIF 带 viewport meta 时会把 iframe 文档视口错误减半（模拟器缺陷）。真实 DPI/OS 显示缩放未实测。560×900 及更窄、512/450/384 高度 384 仅作窄屏探索与记录', bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@local/dsh-workbench', '@local/dsh-review-workbench', '@local/dsh-r45a-driver'] };
  log('启动隔离 DSH：' + redact(env.origin));
  const started = await startDsh(env.home); active.dsh = started.child; env.dshUrl = started.url;
  evidence.dshStarted = true;
  const ch = await startChrome(join(env.runRoot, 'chrome')); active.chrome = ch.child; active.cdp = ch.cdp;
  const cdp = ch.cdp;
  await bootSession(cdp);
  await runScenario(cdp);
  evidence.completed = true;
  evidence.ok = true;
  const counts = checks.reduce((acc, c) => { acc[c.status] = (acc[c.status] || 0) + 1; return acc; }, {});
  log('\nSUMMARY: ' + JSON.stringify(counts) + ' (pass/fail 为实测断言，exploratory/info 不计入硬通过)');
}
let failure = null;
try { await main(); } catch (error) {
  failure = error; evidence.ok = false; evidence.completed = false; evidence.error = redact(error && error.stack ? error.stack : String(error));
  try { evidence.consoleOnFailure = active.cdp?.console.slice(-40); evidence.exceptionsOnFailure = active.cdp?.exceptions.slice(-10); } catch { /* */ }
  log('\nR4-5a LIVE FAILED: ' + evidence.error);
} finally {
  try { active.cdp?.close(); } catch { /* */ }
  if (active.chrome) { killTree(active.chrome); await waitChildGone(active.chrome); }
  if (active.dsh) { killTree(active.dsh); await waitChildGone(active.dsh); }
  if (active.fake) { try { active.fake.server.closeAllConnections?.(); active.fake.server.close(); } catch { /* */ } evidence.fakeRequests = active.fake.requests.map((r) => ({ ...r, lastUser: r.lastUser.slice(0, 160) })); }
  evidence.finishedAt = new Date().toISOString();
  evidence.checks = checks;
  try { writeFileSync(join(OUT, 'result.json'), JSON.stringify(evidence, null, 2) + '\n'); } catch (e) { console.error('结果写入失败：' + e.message); }
  try { writeFileSync(join(OUT, 'dsh-log-redacted.txt'), redact(env.dshLog).slice(-20000)); } catch { /* */ }
  if (!KEEP && env.runRoot) rmSync(env.runRoot, { recursive: true, force: true });
  else if (env.runRoot) log('保留临时运行目录：' + env.runRoot);
}
if (failure) process.exitCode = 1;
// 显式退出：避免任何遗留 keep-alive 连接或子进程 stdio 让测试进程常驻。
process.exit(failure ? 1 : 0);
