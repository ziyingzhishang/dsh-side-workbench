/* ==========================================================================
 * 共享案台 M1 · Host 半区验证（verify-m1-host.mjs）
 *
 * 覆盖（后端所有权）：
 *   A. WorkbenchManager：present 校验（HTML/cwd/符号链接/空文件）、同路径幂等、
 *      state=null 契约、select/insert/clear/context/applyRevision、
 *      refresh 内容变化推修订 / 读取失败保留旧修订+error、
 *      多轮真实写文件时延（每轮独立 <=3s）
 *   B. M1Server：shell.html 内容哈希 CSP（无 'unsafe-inline'）、artifact 服务、
 *      路径穿越/点文件/非白名单扩展名拒绝
 *   C. defineTool：产出 ToolDefinition 形状 + 真实 execute 闭环 + 非法入参抛错
 *   D. 真实无头 Chrome：加载 shell 无 CSP violation、__workbenchM1Shell 可用、
 *      ready 能发出、内层 artifact 同源
 *
 * 不覆盖：index.js 的 ctx.connection.fetch 路由注册（需真实 DSH ctx，由真机验证）；
 *  本文件直接用 manager/server 实例驱动同等逻辑。
 * ========================================================================== */
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdtemp, readFile, writeFile, rm, mkdir, chmod } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { WorkbenchManager, HOST_CODES } from './lib/workbench-manager.js';
import { M1Server } from './lib/m1-server.js';
import { defineTool, textContent } from './lib/define-tool.js';
import { ERROR_CODES, WorkbenchError } from './vendor/workbench-core/index.js';

let failures = 0;
function check(ok, label, detail) {
  if (!ok) failures += 1;
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail !== undefined && !ok ? `（${detail}）` : ''}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try { const v = await fn(); if (v) return v; } catch (e) { lastError = e; }
    await sleep(80);
  }
  throw new Error(`等待超时：${label}${lastError ? `（${lastError.message || lastError}）` : ''}`);
}

const shellAssetsDir = fileURLToPath(new URL('./m1-assets/', import.meta.url));
const isCode = (err, code) => err instanceof WorkbenchError && err.code === code;

async function mkFixture(files) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-wb-host-'));
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    await mkdir(join(abs, '..'), { recursive: true });
    await writeFile(abs, content);
  }
  return dir;
}

/* ======================================================================
 * A. WorkbenchManager 离线
 * ====================================================================== */
console.log('— A. WorkbenchManager（present/校验/状态机/refresh/时延）—');
{
  const dir = await mkFixture({
    'index.html': '<!doctype html><html><body><h1 id="hero">首页</h1></body></html>',
    'styles.css': 'h1{color:red}',
    'assets/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
  });
  const m = new WorkbenchManager();
  const sid = 'sess-a';
  m.setBaseUrl('http://127.0.0.1:1'); // artifactUrl 依赖 baseUrl，先设占位

  // present 成功
  const p = m.present({ sessionId: sid, cwd: dir, path: 'index.html', title: '首页成果' });
  check(p.ok === true && p.presented === true && p.replaced === false, 'present 成功返回 ok/presented/replaced=false');
  check(p.entry === 'index.html', 'present 返回 entry=入口文件名', p.entry);
  check(p.artifactId.startsWith('wb-') && /^rv-[0-9a-f]{64}$/.test(p.revision), 'present 返回 artifactId 与 revision');

  // state 契约：有成果返回快照 + artifactUrl（含 rev），不暴露 cap/path
  const st = m.state(sid);
  check(st !== null && st.artifact && st.artifact.entryName === 'index.html', 'state 有成果返回快照');
  check(st.artifactUrl && st.artifactUrl.includes(`/shell.html?rev=${encodeURIComponent(p.revision)}`), 'state.artifactUrl 带 rev', st.artifactUrl);
  check(st.artifact.cap === undefined && st.artifact.path === undefined && st.cap === undefined && st.path === undefined, 'state 不暴露 cap/path');
  check(m.state('no-such-session') === null, '无成果/未知会话 state=null（契约 §4）');
  check(m.artifact('no-such-session') === null, 'artifact() 无成果返回 null');

  // 同路径幂等：保留修订/cap
  const p2 = m.present({ sessionId: sid, cwd: dir, path: './index.html', title: '首页(改)' });
  check(p2.refocused === true && p2.replaced === false, '同路径 present refocused=true 且不 replaced');
  check(p2.revision === p.revision, '同路径 present 保留修订', `${p.revision} → ${p2.revision}`);
  check(m.state(sid).artifact.title === '首页(改)', '同路径 present 更新标题');

  // present 校验失败
  let threw = null;
  try { m.present({ sessionId: 's2', cwd: dir, path: 'styles.css' }); } catch (e) { threw = e; }
  check(isCode(threw, HOST_CODES.INVALID_PATH), '非 .html/.htm 拒绝 INVALID_PATH');
  threw = null;
  try { m.present({ sessionId: 's2', cwd: join(dir, 'assets'), path: '../index.html' }); } catch (e) { threw = e; }
  check(isCode(threw, HOST_CODES.OUT_OF_CWD), '真实路径逃逸 cwd 拒绝 OUT_OF_CWD');
  threw = null;
  try { m.present({ sessionId: 's2', cwd: dir, path: 'missing.html' }); } catch (e) { threw = e; }
  check(isCode(threw, HOST_CODES.NOT_FOUND), '不存在的文件拒绝 NOT_FOUND');
  const emptyDir = await mkFixture({ 'empty.html': '' });
  threw = null;
  try { m.present({ sessionId: 's2', cwd: emptyDir, path: 'empty.html' }); } catch (e) { threw = e; }
  check(isCode(threw, HOST_CODES.INVALID_PATH), '空文件拒绝 INVALID_PATH');
  const dotDir = await mkFixture({ '.hidden.html': '<!doctype html><h1>h</h1>' });
  threw = null;
  try { m.present({ sessionId: 's-dot', cwd: dotDir, path: '.hidden.html' }); } catch (e) { threw = e; }
  check(isCode(threw, HOST_CODES.INVALID_PATH), '点开头文件名拒绝 INVALID_PATH');
  check(m.state('s-dot') === null && m.artifact('s-dot') === null, '点文件 present 不留下 artifact/state');

  // select / markInserted / clear / context
  const sel = m.select(sid, { revision: p.revision, kind: 'element', selector: '#hero', tag: 'h1', label: '首页' });
  check(sel.ok && sel.target && sel.target.receipt.startsWith('WB-') && sel.citation.includes(sel.target.receipt), 'select 返回 target+receipt 引用');
  const ins = m.markInserted(sid, sel.target.receipt);
  check(ins.ok && ins.target.insertedAt !== null, 'markInserted 写 insertedAt');
  let ctx = m.context(sid, sel.target.receipt);
  check(ctx.ok && ctx.targetStatus === 'current' && ctx.artifact.entry === 'index.html', 'context 回执匹配 → current', ctx.targetStatus);
  ctx = m.context(sid, 'WB-00000000');
  check(ctx.ok && ctx.targetStatus === 'superseded', 'context 未知回执 → superseded', ctx.targetStatus);
  ctx = m.context(sid, null);
  check(ctx.ok && ctx.targetStatus === 'none' && ctx.artifact !== null, 'context 无回执 → none 且带 artifact');
  m.clearTarget(sid, sel.target.receipt);
  check(m.state(sid).target === null, 'clearTarget 清空 target');

  // refresh：内容变化推新修订
  const before = m.state(sid).artifact.revision;
  await writeFile(join(dir, 'styles.css'), 'h1{color:blue}');
  const rf = m.refresh(sid);
  check(rf.changed === true && rf.revision !== before, 'refresh 内容变化 → 新修订', rf.revision);
  check(rf.revision.startsWith('rv-'), 'refresh 新修订带 rv- 前缀');

  // applyRevision：匹配 ok / 过期 STALE / 无成果 NO_ARTIFACT
  check(m.applyRevision(sid, rf.revision).ok === true, 'applyRevision 匹配修订 → ok');
  threw = null;
  try { m.applyRevision(sid, 'rv-stale'); } catch (e) { threw = e; }
  check(isCode(threw, ERROR_CODES.STALE_REVISION), 'applyRevision 过期修订 → STALE_REVISION');
  threw = null;
  try { m.applyRevision('no-sess', rf.revision); } catch (e) { threw = e; }
  check(isCode(threw, ERROR_CODES.NO_ARTIFACT), 'applyRevision 无成果 → NO_ARTIFACT');

  m.dispose();
  await rm(dir, { recursive: true, force: true });
  await rm(emptyDir, { recursive: true, force: true });
}

/* 读取失败：present 转 READ_FAILED；refresh 保留旧修订 + error（非阻断） */
{
  const dir = await mkFixture({ 'index.html': '<!doctype html><h1>v1</h1>', 'secret.txt': 'x' });
  const m = new WorkbenchManager();
  const sid = 'sess-readfail';
  const rootReal = realpathSync(dir);

  await chmod(join(dir, 'secret.txt'), 0o000); // 去掉读权限
  let threw = null;
  try { m.present({ sessionId: sid, cwd: dir, path: 'index.html' }); } catch (e) { threw = e; }
  check(isCode(threw, HOST_CODES.READ_FAILED), 'present 目录含不可读文件 → READ_FAILED');
  check(threw !== null && !threw.message.includes(dir) && !threw.message.includes(rootReal), 'present READ_FAILED 已脱敏（不含 cwd/root realpath）', threw && threw.message);

  await chmod(join(dir, 'secret.txt'), 0o644);
  const p = m.present({ sessionId: sid, cwd: dir, path: 'index.html' });
  const rv0 = p.revision;
  await chmod(join(dir, 'secret.txt'), 0o000);
  const rf = m.refresh(sid);
  const st = m.state(sid);
  check(rf.changed === false && rf.error !== null, 'refresh 读取失败 → changed=false + error 非空', rf.error);
  check(st.artifact.revision === rv0, 'refresh 读取失败保留旧修订', `${rv0} → ${st.artifact.revision}`);
  check(st.status === 'error' && st.error !== null, 'refresh 读取失败 status=error（非阻断）');
  check(rf.error !== null && !rf.error.includes(dir) && !rf.error.includes(rootReal), 'refresh error 已脱敏（不含 cwd/root realpath）', rf.error);
  check(st.error !== null && !st.error.includes(dir) && !st.error.includes(rootReal), 'state.error 已脱敏（不含 cwd/root realpath）', st.error);
  await chmod(join(dir, 'secret.txt'), 0o644); // 恢复以便清理
  m.dispose();
  await rm(dir, { recursive: true, force: true });
}

/* 内容未变 refresh：status 回 ready，revision 不前进（不卡 updating） */
{
  const dir = await mkFixture({ 'index.html': '<!doctype html><h1>v0</h1>' });
  const m = new WorkbenchManager();
  const sid = 'sess-unchanged';
  m.present({ sessionId: sid, cwd: dir, path: 'index.html' });
  m.dispose(); // 关 watcher，避免其 markFirstSignal 与手动驱动竞争
  const store = m._stores.get(sid); // 白盒：模拟 watcher 首信号
  const rv0 = m.state(sid).artifact.revision;
  store.markFirstSignal();
  check(m.state(sid).status === 'updating', 'markFirstSignal 后 status=updating', m.state(sid).status);
  await writeFile(join(dir, 'index.html'), '<!doctype html><h1>v0</h1>'); // 重写相同字节 → digest 不变
  const rf = m.refresh(sid);
  const st = m.state(sid);
  check(rf.changed === false, '内容未变 refresh → changed=false');
  check(st.status === 'ready', '内容未变 refresh 后 status=ready（不卡 updating）', st.status);
  check(st.artifact.revision === rv0, 'revision 不前进', `${rv0} → ${st.artifact.revision}`);
  m.dispose();
  await rm(dir, { recursive: true, force: true });
}

/* 多轮真实写文件：每轮 lastLatencyMs 独立且 <=3000ms */
{
  const dir = await mkFixture({ 'index.html': '<!doctype html><h1>v0</h1>' });
  const m = new WorkbenchManager();
  const sid = 'sess-lat';
  m.present({ sessionId: sid, cwd: dir, path: 'index.html', title: '时延' });
  m.dispose(); // 关闭 watcher，避免其 markFirstSignal 与手动驱动竞争
  const store = m._stores.get(sid); // 白盒：模拟 watcher 首信号
  let ok = true;
  const latencies = [];
  for (let round = 1; round <= 3; round++) {
    store.markFirstSignal(); // 新一轮首信号（重置上一轮时序）
    await writeFile(join(dir, 'index.html'), `<!doctype html><h1>v${round}</h1>`);
    const r = m.refresh(sid); // 真实重算代次摘要（读真实文件）
    if (!r.changed) { ok = false; break; }
    m.applyRevision(sid, r.revision);
    const t = m.state(sid).timing.lastLatencyMs;
    latencies.push(t);
    if (!(typeof t === 'number' && t >= 0 && t <= 3000)) ok = false;
  }
  check(ok && latencies.length === 3, `3 轮真实写文件每轮 lastLatencyMs 独立且 <=3000ms（实际 [${latencies.map((x) => x + 'ms').join(', ')}]）`);
  m.dispose();
  await rm(dir, { recursive: true, force: true });
}

/* ======================================================================
 * B. M1Server（shell 内容哈希 CSP + artifact 服务 + 拒绝）
 * ====================================================================== */
console.log('— B. M1Server（内容哈希 CSP / artifact / 拒绝）—');
let m1server = null;
let m1manager = null;
let m1dir = null;
let m1base = null;
let m1cap = null;
{
  m1dir = await mkFixture({
    'index.html': '<!doctype html><html><head><title>成果</title></head><body><h1 id="hero">成果标题</h1><p id="para">第一段可拖选文字。</p></body></html>',
    'styles.css': 'body{margin:0}',
    'evil.sh': '#!/bin/sh\necho hi',
  });
  m1manager = new WorkbenchManager();
  m1server = new M1Server({ manager: m1manager, shellAssetsDir });
  const port = await m1server.listen();
  m1base = `http://127.0.0.1:${port}`;
  m1manager.setBaseUrl(m1base);
  const p = m1manager.present({ sessionId: 'sess-srv', cwd: m1dir, path: 'index.html', title: '服务成果' });
  const url = m1manager.state('sess-srv').artifactUrl;
  m1cap = url.match(/\/w\/([0-9a-f]+)\/shell\.html/)[1];

  const shellRes = await fetch(`${m1base}/w/${m1cap}/shell.html`);
  const shellBody = await shellRes.text();
  const csp = shellRes.headers.get('content-security-policy') || '';
  check(shellRes.status === 200 && shellBody.includes('__workbenchM1Shell'), 'shell.html 由 M1Server 正常服务');
  check(csp.includes("'sha256-") && !csp.includes('unsafe-inline'), 'shell CSP 用内容哈希且无 unsafe-inline', csp);
  check(csp.includes('frame-ancestors http://127.0.0.1:*') && csp.includes('img-src') && csp.includes('data:'), 'shell CSP 含 frame-ancestors 与 img-src data:', csp);

  const artRes = await fetch(`${m1base}/w/${m1cap}/artifact/index.html`);
  const artBody = await artRes.text();
  check(artRes.status === 200 && artBody.includes('成果标题'), 'artifact 入口按 entryName 服务（entry query 语义）');
  check((artRes.headers.get('content-security-policy') || '').trim() === "frame-ancestors 'self' http://127.0.0.1:* http://localhost:*", 'artifact CSP 允许 shell 自身与 DSH 本机源（不限制成果自身资源）');

  // 拒绝：路径穿越 / 点文件 / 非白名单 / 未知 cap
  // 注意：fetch 会把 '/artifact/../secret' 规范化成 '/secret'，因此用原始 http.request 发未规范化路径。
  const rawStatus = (rawPath) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: Number(new URL(m1base).port), path: rawPath, method: 'GET' }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
  const trav = await rawStatus(`/w/${m1cap}/artifact/../secret`);
  const dot = await rawStatus(`/w/${m1cap}/artifact/.hidden`);
  const badExt = await rawStatus(`/w/${m1cap}/artifact/evil.sh`);
  const badCap = await rawStatus(`/w/deadbeef/shell.html`);
  check(trav === 403, '路径穿越 403', String(trav));
  check(dot === 403, '点文件 403', String(dot));
  check(badExt === 403, '非白名单扩展名 403', String(badExt));
  check(badCap === 404, '未知 cap 404', String(badCap));
}

/* ======================================================================
 * C. defineTool（形状 + 真实 execute + 非法入参）
 * ====================================================================== */
console.log('— C. defineTool（ToolDefinition 形状 / execute / 校验）—');
{
  const t = defineTool({
    name: 'workbench_present',
    description: '呈报成果',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    output: { schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }, render: (_a, v) => textContent(v) },
    execute: async (args) => ({ ok: true, path: args.path }),
  });
  check(t.name === 'workbench_present' && typeof t.description === 'string', 'defineTool 产出 name/description');
  check(t.parameters.type === 'object' && t.parameters.required.includes('path'), 'defineTool parameters 是标准 JSON Schema');
  check(t.output.schema.type === 'object' && typeof t.output.render === 'function', 'defineTool output 含 schema + render 函数');
  check(typeof t.execute === 'function', 'defineTool 含 execute');
  check(JSON.stringify(textContent({ a: 1 })) === JSON.stringify([{ type: 'text', text: '{"a":1}' }]), 'textContent 投影为文本块');

  // 真实 execute 闭环（用真实 manager）
  const realTool = defineTool({
    name: 'workbench_present',
    description: '呈报',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    output: { schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }, render: (_a, v) => textContent(v) },
    execute: async (args, exec) => m1manager.present({ sessionId: exec.agent.session.id, cwd: exec.agent.session.header.cwd, path: args.path }),
  });
  const out = await realTool.execute({ path: 'index.html' }, { agent: { session: { id: 'sess-srv', header: { cwd: m1dir } } } });
  check(out.ok === true && out.entry === 'index.html' && out.revision, 'execute 经 sessionId/cwd 上下文真实调用 manager.present');

  const bad = [
    () => defineTool({ description: 'x', parameters: {}, output: { schema: {}, render: () => [] }, execute: () => {} }),
    () => defineTool({ name: 'x', description: 'x', parameters: { type: 'string' }, output: { schema: {}, render: () => [] }, execute: () => {} }),
    () => defineTool({ name: 'x', description: 'x', parameters: { type: 'object', properties: {} }, output: { schema: {} }, execute: () => {} }),
    () => defineTool({ name: 'x', description: 'x', parameters: { type: 'object', properties: {} }, output: { schema: {}, render: () => [] } }),
  ];
  let allThrew = true;
  for (const fn of bad) { try { fn(); allThrew = false; } catch { /* 预期 */ } }
  check(allThrew, 'defineTool 非法入参（缺 name/非对象 parameters/缺 schema/缺 execute）全部抛错');
}

/* ======================================================================
 * D. 真实无头 Chrome：shell CSP 无违规 + __workbenchM1Shell + ready
 * ====================================================================== */
console.log('— D. 真实无头 Chrome（CSP / __workbenchM1Shell / ready）—');
{
  const chromePath = findChrome();
  if (!chromePath) {
    check(false, '找到可用 Chrome 用于真实浏览器 CSP 验证', '未找到 Chrome，跳过 D 部分');
  } else {
    const shellUrl = `${m1base}/w/${m1cap}/shell.html?rev=${encodeURIComponent(m1manager.state('sess-srv').artifact.revision)}&entry=index.html`;
    const parentHtml = [
      '<!doctype html><html><head><meta charset="utf-8"></head><body>',
      `<iframe id="shell" src="${shellUrl}" style="width:900px;height:600px;border:0"></iframe>`,
      '<script>',
      'window.__messages = [];',
      'window.addEventListener("message", function (e) {',
      '  if (e.data && e.data.channel === "dsh-workbench-m1") window.__messages.push({ origin: e.origin, type: e.data.type, revision: e.data.revision, selection: e.data.selection });',
      '});',
      '</scr' + 'ipt></body></html>',
    ].join('');
    const parentServer = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(parentHtml);
    });
    await new Promise((resolve, reject) => { parentServer.once('error', reject); parentServer.listen(0, '127.0.0.1', resolve); });
    const parentPort = parentServer.address().port;
    const parentUrl = `http://127.0.0.1:${parentPort}/parent.html`;

    let userDataDir = null;
    let chrome = null;
    let ws = null;
    try {
      const WS = globalThis.WebSocket;
      userDataDir = await mkdtemp(join(tmpdir(), 'dsh-m1-host-chrome-'));
      chrome = spawn(chromePath, [
        '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
        '--disable-background-networking', '--disable-component-update', '--disable-sync',
        '--hide-scrollbars', `--user-data-dir=${userDataDir}`, '--remote-debugging-port=0',
        '--window-size=1200,900', 'about:blank',
      ], { stdio: 'ignore' });
      const debugPort = await waitFor(async () => {
        try {
          const text = await readFile(join(userDataDir, 'DevToolsActivePort'), 'utf8');
          const firstLine = text.split(/\r?\n/)[0];
          return /^\d+$/.test(firstLine) ? Number(firstLine) : null;
        } catch { return null; }
      }, 15000, 'Chrome DevToolsActivePort');
      const target = await waitFor(async () => {
        const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
        return list.find((item) => item.type === 'page' && item.webSocketDebuggerUrl) || null;
      }, 10000, 'Chrome page target');
      ws = new WS(target.webSocketDebuggerUrl);
      await new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve, { once: true });
        ws.addEventListener('error', () => reject(new Error('无法连接 Chrome DevTools')), { once: true });
      });
      let nextId = 0;
      const pending = new Map();
      const contexts = new Map();
      const cspViolations = [];
      ws.addEventListener('message', (event) => {
        const message = JSON.parse(event.data);
        if (message.id && pending.has(message.id)) {
          const { resolve, reject } = pending.get(message.id);
          pending.delete(message.id);
          if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
          return;
        }
        if (message.method === 'Runtime.executionContextCreated') {
          const c = message.params && message.params.context;
          if (c && c.auxData && c.auxData.frameId && c.auxData.isDefault) contexts.set(c.auxData.frameId, c.id);
        }
        if (message.method === 'Log.entryAdded') {
          const entry = message.params && message.params.entry;
          if (entry && (entry.source === 'security' || (entry.text && entry.text.includes('Content Security Policy')))) {
            cspViolations.push(entry.text);
          }
        }
      });
      const cdp = {
        send(method, params = {}, timeoutMs = 20000) {
          const id = ++nextId;
          return new Promise((resolve, reject) => {
            const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, timeoutMs);
            pending.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        async evaluate(expression, contextId) {
          const result = await cdp.send('Runtime.evaluate', { expression, contextId, returnByValue: true, awaitPromise: true });
          if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'evaluate failed');
          return result.result ? result.result.value : undefined;
        },
      };
      async function frameContextIds() {
        const tree = await cdp.send('Page.getFrameTree');
        const out = {};
        (function walk(node) {
          if (node && node.frame) {
            if (node.frame.url.includes('/shell.html')) out.shell = contexts.get(node.frame.id);
            if (node.frame.url.includes('/artifact/')) out.artifact = contexts.get(node.frame.id);
            if (node.frame.url.includes('/parent.html')) out.parent = contexts.get(node.frame.id);
          }
          (node && node.childFrames ? node.childFrames : []).forEach(walk);
        })(tree.frameTree);
        return out;
      }

      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
      await cdp.send('Log.enable');
      await cdp.send('Page.navigate', { url: parentUrl });

      await waitFor(async () => (await cdp.evaluate('window.__messages && window.__messages.length')) >= 1, 15000, 'shell ready 消息');
      const readyMsg = await cdp.evaluate('window.__messages.find(m => m.type === "ready")');
      check(Boolean(readyMsg) && readyMsg.revision.startsWith('rv-'), 'shell 加载后向父级发送 {type:"ready", revision}', JSON.stringify(readyMsg));

      let fctx = null;
      await waitFor(async () => { fctx = await frameContextIds(); return fctx.shell && fctx.artifact; }, 10000, 'shell/artifact 执行上下文');
      const snap = await cdp.evaluate('window.__workbenchM1Shell.snapshot()', fctx.shell);
      check(snap && snap.ready === true, '__workbenchM1Shell 可用且内层 artifact 同源加载成功（ready=true）', snap && snap.artifactOrigin);
      check(snap && snap.artifactOrigin === m1base, '内层 artifact 与 shell 同源（entry=index.html 生效）', snap && snap.artifactOrigin);
      check(cspViolations.length === 0, '加载壳无 CSP violation（内容哈希命中内联脚本/样式）', cspViolations.join(' | ').slice(0, 200));
    } finally {
      try { if (ws) ws.close(); } catch { /* 忽略 */ }
      try { if (chrome) chrome.kill(); } catch { /* 忽略 */ }
      try { if (userDataDir) await rm(userDataDir, { recursive: true, force: true }); } catch { /* 忽略 */ }
      parentServer.close();
    }
  }
}

/* 收尾 */
if (m1server) await m1server.dispose();
if (m1manager) m1manager.dispose();
if (m1dir) await rm(m1dir, { recursive: true, force: true });

console.log(`\n${failures === 0 ? '✅' : '❌'} Host 半区验证${failures === 0 ? '全部通过' : `失败 ${failures} 项`}`);
process.exit(failures === 0 ? 0 : 1);

function findChrome() {
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    process.env.CHROME_PATH,
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || null;
}
