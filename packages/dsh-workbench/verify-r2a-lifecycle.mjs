// R2-1 生命周期离线验证：真实 M2Manager/M2Server + 可控 fake storage/网络。
// 不启动 DSH、不读写真实用户 profile、不占用固定端口 45831：
//   - 引擎单元用例全部用 port=0；
//   - Host apply 用例只在测试进程内把 45831 映射到 0（可恢复的测试桩），DSH_HOME 指向临时目录。
// 覆盖：listen 前 dispose、listen 进行中 dispose、init 进行中 dispose、重复 dispose、
//       排队写盘期间 dispose、端口冲突错误可见与重试、连续 20 次 start/dispose 无残留。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import { M2Manager } from './lib/m2-manager.js';
import { M2Server } from './lib/m2-server.js';
import { apply } from './index.js';

let passed = 0;
const ok = (cond, label, detail) => {
  if (!cond) {
    console.error('❌ ' + label + (detail ? '\n   ' + detail : ''));
    process.exitCode = 1;
    throw new Error(label);
  }
  passed += 1;
  if (process.env.VERBOSE) console.log('✅ ' + label);
};
const eq = (actual, expected, label) => ok(actual === expected, label, `期望 ${JSON.stringify(expected)} 实际 ${JSON.stringify(actual)}`);
const rejects = async (fn, code, label) => {
  let err = null;
  try { await fn(); } catch (e) { err = e; }
  ok(err && (code ? err.code === code : true), label, err ? `code=${err.code} msg=${err.message}` : '未抛错');
  return err;
};
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// R2-3 可能把逐成果 `_watchers` 换成目录共享 `_watchHub`（M2WatchHub）。这里不依赖旧内部字段：
// 优先读 hub 的实际活动 watcher 统计，其次读公开 state.host.watchers.active，最后才兼容旧 `_watchers`。
function watcherCount(manager, sessionId = 'x') {
  const hub = manager._watchHub;
  if (hub && typeof hub.stats === 'function') {
    try {
      const stats = hub.stats();
      if (stats && typeof stats.watchers === 'number') return stats.watchers;
    } catch { /* 退回公开 state */ }
  }
  if (typeof manager.state === 'function') {
    const active = manager.state(sessionId)?.host?.watchers?.active;
    if (typeof active === 'number') return active;
  }
  if (manager._watchers && typeof manager._watchers.size === 'number') return manager._watchers.size;
  return null;
}
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
async function waitFor(fn, timeoutMs, label, intervalMs = 10) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error('等待超时：' + label);
    await delay(intervalMs);
  }
}
async function withTimeout(promise, timeoutMs, label) {
  let timer = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('操作超时：' + label)), timeoutMs); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
const canBind = (port) => new Promise((resolve) => {
  const s = net.createServer();
  s.once('error', () => resolve(false));
  s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
});

function createTrackedFacility() {
  const data = { sessions: new Map(), workbenches: new Map() };
  const stats = {
    opens: 0, closes: 0, doubleClose: 0, writes: 0, deletes: 0, writeAfterClose: 0, tableAfterClose: 0,
    active: new Set(), domains: [], closeLog: [], events: [],
  };
  let opened = false;
  const facility = {
    data, stats,
    onOpen: null, onPut: null, onClose: null,
    async open(spec) {
      if (opened) throw Object.assign(new Error('already open'), { code: 'already-open' });
      opened = true;
      stats.opens += 1;
      const seq = stats.opens;
      try {
        if (facility.onOpen) await facility.onOpen(seq);
        const tables = {};
        const domain = { seq, name: spec.name, closed: false };
        for (const name of Object.keys(spec.tables)) {
          const map = data[name] || (data[name] = new Map());
          const schema = spec.tables[name].valueSchema;
          for (const [key, value] of [...map.entries()]) {
            try { schema.parse(value); }
            catch (err) {
              if (spec.invalidRecords === 'backup-and-skip') map.delete(key);
              else throw Object.assign(new Error(`invalid record in ${name}/${key}: ${err.message}`), { code: 'invalid-record' });
            }
          }
          tables[name] = {
            get(key) {
              if (domain.closed) stats.tableAfterClose += 1;
              const v = map.get(key);
              return v === undefined ? undefined : structuredClone(v);
            },
            entries() { return [...map.entries()].map(([k, v]) => [k, structuredClone(v)])[Symbol.iterator](); },
            keys() { return map.keys(); },
            get size() { return map.size; },
            async put(key, value) {
              if (domain.closed) { stats.writeAfterClose += 1; throw new Error('write-after-close'); }
              schema.parse(value);
              if (facility.onPut) await facility.onPut({ name, key, seq });
              if (domain.closed) { stats.writeAfterClose += 1; throw new Error('write-after-close'); }
              map.set(key, structuredClone(value));
              stats.writes += 1;
              stats.events.push(`put:${name}`);
            },
            async delete(key) {
              if (domain.closed) { stats.writeAfterClose += 1; throw new Error('write-after-close'); }
              if (facility.onPut) await facility.onPut({ name, key, seq, kind: 'delete' });
              if (domain.closed) { stats.writeAfterClose += 1; throw new Error('write-after-close'); }
              const removed = map.delete(key);
              if (removed) stats.deletes += 1;
              return removed;
            },
            async deleteMany(keys) {
              let n = 0;
              for (const k of keys) {
                if (domain.closed) { stats.writeAfterClose += 1; throw new Error('write-after-close'); }
                if (map.delete(k)) n += 1;
              }
              stats.deletes += n;
              return n;
            },
            async update(key, fn) {
              if (domain.closed) { stats.writeAfterClose += 1; throw new Error('write-after-close'); }
              if (!map.has(key)) throw new Error('missing-key');
              const next = fn(structuredClone(map.get(key)));
              schema.parse(next);
              if (facility.onPut) await facility.onPut({ name, key, seq, kind: 'update' });
              if (domain.closed) { stats.writeAfterClose += 1; throw new Error('write-after-close'); }
              map.set(key, structuredClone(next));
              stats.writes += 1;
              stats.events.push(`put:${name}`);
            },
          };
        }
        domain.table = (name) => {
          if (domain.closed) stats.tableAfterClose += 1;
          return tables[name];
        };
        domain.close = async () => {
          if (domain.closed) { stats.doubleClose += 1; return; }
          domain.closed = true;
          opened = false;
          stats.active.delete(domain);
          stats.closes += 1;
          stats.closeLog.push(seq);
          stats.events.push(`close:${seq}`);
          if (facility.onClose) await facility.onClose(domain);
        };
        stats.domains.push(domain);
        stats.active.add(domain);
        return domain;
      } catch (err) {
        opened = false;
        throw err;
      }
    },
  };
  return facility;
}

function createApplyHarness(facility) {
  const observed = {
    routes: new Map(), registered: [], removed: [], tools: [], prompts: [], disposer: null, label: null,
  };
  const ctx = {
    storageDomain: facility,
    sessions: { get() { return undefined; } },
    connection: {
      fetch: {
        register(entry) {
          if (observed.routes.has(entry.path)) throw new Error('重复注册路由：' + entry.path);
          observed.routes.set(entry.path, entry);
          observed.registered.push(entry.path);
          let removed = false;
          return () => {
            if (removed) return undefined;
            removed = true;
            observed.removed.push(entry.path);
            observed.routes.delete(entry.path);
          };
        },
      },
    },
    tools: { register(tool) { observed.tools.push(tool && tool.name); return () => {}; } },
    systemPrompt: { context(entry) { observed.prompts.push(entry && entry.name); return () => {}; } },
    effect(fn, label) { observed.label = label; observed.disposer = fn(); return () => observed.disposer?.(); },
  };
  return { ctx, observed };
}

const tmpRoot = mkdtempSync(join(tmpdir(), 'wb-r2a-lifecycle-'));
const workDir = join(tmpRoot, 'work');
const homeDir = join(tmpRoot, 'dsh-home');
mkdirSync(workDir, { recursive: true });
mkdirSync(homeDir, { recursive: true });
writeFileSync(join(workDir, 'index.html'), '<!doctype html><h1 id="v1">R2a lifecycle v1</h1>');
const assetsDir = fileURLToPath(new URL('./m2-assets/', import.meta.url));
const prevDshHome = process.env.DSH_HOME;
process.env.DSH_HOME = homeDir;

const trackedManagers = new Set();
const trackedServers = new Set();
const trackedNetServers = new Set();
const trackedSockets = new Set();
const newManager = (opts) => { const m = new M2Manager(opts); trackedManagers.add(m); return m; };
const newServer = (manager, port = 0) => {
  const s = new M2Server({ manager, shellAssetsDir: assetsDir, port });
  trackedServers.add(s);
  return s;
};
// apply 内部自己 new 管理器/服务；M2Server.prototype.listen 的测试桩会把服务登记进 trackedServers，
// 这里用“调用前后差集”找到本次 apply 创建的实例，再取它持有的 manager。
function applyWithCapture(harness) {
  const before = new Set(trackedServers);
  apply(harness.ctx);
  let server = null;
  for (const s of trackedServers) if (!before.has(s)) { server = s; break; }
  ok(server, 'apply 创建真实 M2Server');
  const manager = server._manager;
  trackedManagers.add(manager);
  return { server, manager };
}

async function main() {
  // ———————————————— 1. M2Server：listen 前 dispose、listen 进行中 dispose、重复 listen ————————————————
  {
    console.log('— M2Server: listen 前 dispose / 重复调用');
    const manager = newManager({ storageFacility: createTrackedFacility(), port: 0 });
    const server = newServer(manager, 0);
    const d1 = server.dispose();
    const d2 = server.dispose();
    ok(d1 === d2, 'dispose 重复调用返回同一个 Promise');
    await withTimeout(d1, 2000, 'listen 前 dispose');
    eq(server.server, null, 'listen 前 dispose 不留下可监听句柄');
    eq(server._listening, false, 'listen 前 dispose 后 _listening=false');
    eq(server._disposed, true, 'dispose 置 _disposed');
    await rejects(() => server.listen(), 'DISPOSED', 'listen 前 dispose 后 listen 被拒绝');
    eq(server.server, null, '被拒绝的 listen 不留下 server');
    await manager.dispose();

    console.log('— M2Server: listen 进行中 dispose');
    const manager2 = newManager({ storageFacility: createTrackedFacility(), port: 0 });
    const server2 = newServer(manager2, 0);
    const p1 = server2.listen();
    const p2 = server2.listen();
    ok(p1 === p2, 'listen 进行中重复调用共享同一个 Promise（不会创建第二个监听）');
    const disposePromise = server2.dispose();
    ok(server2.server === null, 'dispose 时 listening 回调尚未落定（确为 listen 进行中）');
    eq(server2._disposed, true, 'dispose 同步置 _disposed');
    const [info] = await Promise.all([p1, withTimeout(disposePromise, 3000, 'listen 进行中 dispose')]);
    ok(info.port > 0, '在途 listen 最终落定并返回端口');
    eq(server2.server, null, 'dispose 完成后 server 句柄为空');
    eq(server2._listening, false, 'dispose 完成后非监听');
    ok(await canBind(info.port), 'listen 进行中 dispose 后端口已释放（无端口泄漏）');
    await rejects(() => server2.listen(), 'DISPOSED', 'dispose 完成后再次 listen 被拒绝');
    await manager2.dispose();
  }

  // ———————————————— 2. M2Server：挂起连接不阻塞 dispose ————————————————
  {
    console.log('— M2Server: 销毁挂起连接');
    const manager = newManager({ storageFacility: createTrackedFacility(), port: 0 });
    const server = newServer(manager, 0);
    const { port } = await server.listen();
    const socket = net.connect({ host: '127.0.0.1', port });
    trackedSockets.add(socket);
    socket.on('error', () => {});
    await withTimeout(once(socket, 'connect'), 2000, 'TCP 连接建立');
    let socketClosed = false;
    socket.once('close', () => { socketClosed = true; });
    // 只发请求头前半段，不发结束空行：连接会一直挂起。
    socket.write(`GET /health HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n`);
    await waitFor(() => server._sockets.size === 1, 2000, '服务端跟踪到挂起连接');
    const startedAt = Date.now();
    await withTimeout(server.dispose(), 2000, 'dispose 关闭挂起连接并等到 close 回调');
    ok(Date.now() - startedAt < 2000, '挂起连接未拖住 dispose');
    await waitFor(() => socketClosed, 1000, '客户端 socket 收到关闭');
    ok(await canBind(port), '销毁挂起连接后端口已释放');
    await manager.dispose();
  }

  // ———————————————— 3. M2Server：端口冲突仍可见 + 释放后可重试 ————————————————
  {
    console.log('— M2Server: 端口冲突可见与重试');
    const blocker = net.createServer();
    trackedNetServers.add(blocker);
    await new Promise((resolve, reject) => { blocker.once('error', reject); blocker.listen(0, '127.0.0.1', resolve); });
    const port = blocker.address().port;
    const manager = newManager({ storageFacility: createTrackedFacility(), port });
    eq(await manager.init(), true, '端口冲突场景：manager.init 成功');
    const server = newServer(manager, port);
    let listenError = null;
    try { await server.listen(); } catch (err) { listenError = err; }
    ok(listenError && listenError.code === 'EADDRINUSE', '端口已被占用时 listen 报 EADDRINUSE');
    eq(listenError && listenError.message, `固定端口 ${port} 已被占用`, '错误消息仍是“固定端口 … 已被占用”（恢复动作可见）');
    manager.setServerState({ ok: false, error: listenError.message, code: listenError.code });
    let st = manager.state('port-conflict');
    ok(st.host.server.ok === false && st.host.server.error === listenError.message && st.status === 'error',
      '端口错误进入 state.host.server 并使状态为 error');
    eq(st.host.port, port, 'state 保留固定端口信息');
    // 释放占用后重试（等价于 UI 的“重试”恢复动作）。
    await new Promise((resolve) => blocker.close(resolve));
    trackedNetServers.delete(blocker);
    const info = await server.listen();
    eq(info.port, port, '释放端口后重试 listen 成功并监听原固定端口');
    const info2 = await server.listen();
    eq(info2.port, port, '已在监听时重复 listen 返回同一端口');
    manager.setServerState({ ok: true, port: info.port });
    st = manager.state('port-conflict');
    ok(st.host.server.ok === true && st.host.server.error === null, '重试成功后 host.server 错误清除');
    await server.dispose();
    await manager.dispose();
  }

  // ———————————————— 4. M2Manager：预 dispose 后不再 init/repair/retry ————————————————
  {
    console.log('— M2Manager: 预 dispose 后禁止一切重开');
    const facility = createTrackedFacility();
    const manager = newManager({ storageFacility: facility });
    const d1 = manager.dispose();
    const d2 = manager.dispose();
    ok(d1 === d2, 'manager.dispose 重复调用返回同一个 Promise');
    await withTimeout(d1, 2000, 'manager 预 dispose');
    ok(manager._disposed === true && manager.stopped === true, 'dispose 置 _disposed/stopped');
    eq(await manager.init(), false, 'dispose 后 init 返回 false');
    eq(await manager.repairStorage(), false, 'dispose 后 repairStorage 返回 false');
    eq(await manager.retryStorage(), false, 'dispose 后 retryStorage 返回 false');
    eq(facility.stats.opens, 0, 'dispose 后不打开 domain');
    eq(facility.stats.writes, 0, 'dispose 后不写状态');
    eq(manager._storage.status, 'closed', 'storage 状态为 closed');
    eq(manager.state('x').host.storage.status, 'closed', 'state.host.storage 显示 closed');
  }

  // ———————————————— 5. M2Manager：init 进行中 dispose ————————————————
  {
    console.log('— M2Manager: init 进行中 dispose');
    const facility = createTrackedFacility();
    const gate = deferred();
    const openStarted = deferred();
    facility.onOpen = async () => { openStarted.resolve(); await gate.promise; };
    const manager = newManager({ storageFacility: facility });
    const initPromise = manager.init();
    await withTimeout(openStarted.promise, 2000, 'init 进入 storage.open');
    eq(manager._storage.status, 'opening', 'init 进行中 storage 为 opening');
    const d1 = manager.dispose();
    const d2 = manager.dispose();
    ok(d1 === d2, 'init 进行中 dispose 重复调用返回同一 Promise');
    ok(facility.stats.domains.length === 0, 'open 尚未返回时没有残留 domain');
    gate.resolve();
    const [initResult] = await Promise.all([
      withTimeout(initPromise, 3000, 'init 收尾'),
      withTimeout(d1, 3000, 'dispose 收尾'),
    ]);
    eq(initResult, false, 'dispose 期间完成的 init 返回 false');
    eq(facility.stats.opens, 1, '只打开一次 domain');
    eq(facility.stats.closes, 1, '停止后关闭已打开的 domain');
    eq(facility.stats.doubleClose, 0, '无双重关闭');
    eq(facility.stats.active.size, 0, '无活动 domain 残留');
    eq(facility.stats.writes, 0, '停止后不写状态');
    eq(manager._domain, null, 'domain 未挂上 manager');
    eq(manager.state('x').host.storage.status, 'closed', 'state 显示 closed');
    eq(await manager.init(), false, '停止后不能再次 init');
    eq(facility.stats.opens, 1, '停止后不再打开新 domain');
  }

  // ———————————————— 6. M2Manager：repairStorage 进行中 dispose ————————————————
  {
    console.log('— M2Manager: repairStorage 进行中 dispose');
    const facility = createTrackedFacility();
    const gate = deferred();
    const openStarted = deferred();
    facility.onOpen = async () => { openStarted.resolve(); await gate.promise; };
    const manager = newManager({ storageFacility: facility });
    const repairPromise = manager.repairStorage();
    await withTimeout(openStarted.promise, 2000, 'repair 进入 storage.open');
    eq(manager._storage.status, 'repairing', 'repair 进行中 storage 为 repairing');
    const d1 = manager.dispose();
    gate.resolve();
    const [repairResult] = await Promise.all([
      withTimeout(repairPromise, 3000, 'repair 收尾'),
      withTimeout(d1, 3000, 'dispose 收尾'),
    ]);
    eq(repairResult, false, 'dispose 期间完成的 repairStorage 返回 false');
    eq(facility.stats.opens, 1, 'repair 只打开一次 domain');
    eq(facility.stats.closes, 1, 'repair 停止后关闭已打开的 domain');
    eq(facility.stats.doubleClose, 0, 'repair 无双重关闭');
    eq(facility.stats.active.size, 0, 'repair 无活动 domain 残留');
    eq(facility.stats.writes, 0, 'repair 停止后不写状态');
    eq(manager._domain, null, 'repair domain 未挂上 manager');
    eq(manager._storageRepaired, false, '停止后未标记已修复');
  }

  // ———————————————— 7. M2Manager：dispose 排空队列、清 watcher/timer ————————————————
  {
    console.log('— M2Manager: dispose 排空队列并清理 watcher/timer');
    const facility = createTrackedFacility();
    writeFileSync(join(workDir, 'queue.html'), '<!doctype html><h1 id="q1">queue v1</h1>');
    const manager = newManager({ storageFacility: facility });
    eq(await manager.init(), true, '队列排空场景：init 成功');
    const p = await manager.present({ sessionId: 'queue', cwd: workDir, path: 'queue.html' });
    ok(watcherCount(manager, 'queue') >= 1, 'present 后建立 watcher（用于验证清理）');
    const putStarted = deferred();
    const putGate = deferred();
    facility.onPut = async () => { putStarted.resolve(); await putGate.promise; };
    writeFileSync(join(workDir, 'queue.html'), '<!doctype html><h1 id="q2">queue v2</h1>');
    const refreshPromise = manager.refreshArtifact('queue', p.artifactId);
    await withTimeout(putStarted.promise, 3000, 'refresh 写盘开始');
    let disposeSettled = false;
    const disposePromise = manager.dispose();
    disposePromise.then(() => { disposeSettled = true; });
    await delay(30);
    eq(disposeSettled, false, 'dispose 等待队列中的写盘完成（未提前关闭 domain）');
    eq(facility.stats.active.size, 1, '等待期间 domain 仍打开');
    putGate.resolve();
    await withTimeout(refreshPromise, 5000, 'refresh 完成');
    await withTimeout(disposePromise, 5000, 'dispose 完成');
    eq(facility.stats.writeAfterClose, 0, '关闭后无写入');
    eq(facility.stats.doubleClose, 0, '无双重关闭');
    eq(watcherCount(manager, 'queue'), 0, 'dispose 清除 watcher');
    eq(manager._versionTimers.size, 0, 'dispose 清除版本计时器');
    eq(manager._domain, null, 'dispose 置空 domain');
    eq(facility.stats.active.size, 0, '无活动 domain 残留');
    const closeIdx = facility.stats.events.findIndex((e) => e.startsWith('close:'));
    const lastPutIdx = facility.stats.events.map((e) => e.startsWith('put:')).lastIndexOf(true);
    ok(lastPutIdx >= 0 && closeIdx > lastPutIdx, '队列中的写盘先完成，domain 后关闭');
    ok(manager.dispose() === disposePromise, '排空后重复 dispose 返回同一 Promise');
  }

  // ———————————————— 8. Host apply：listen 进行中卸载、路由同步摘除、async disposer ————————————————
  {
    console.log('— Host apply: listen 进行中 dispose（真实 M2Manager/M2Server + fake ctx）');
    const facility = createTrackedFacility();
    const harness = createApplyHarness(facility);
    const { server, manager } = applyWithCapture(harness);
    ok(manager && manager.stopped === false, 'apply 创建真实 M2Manager 并启动');
    ok(typeof harness.observed.disposer === 'function', 'ctx.effect 返回 disposer');
    ok(harness.observed.registered.length > 0, '路由已注册');
    const p1 = harness.observed.disposer();
    ok(typeof p1.then === 'function', 'Host disposer 为 async（返回 Promise）');
    eq(harness.observed.routes.size, 0, 'disposer 同步阶段先摘除全部路由');
    eq(harness.observed.removed.length, harness.observed.registered.length, '所有路由均已摘除');
    ok(server.server === null && server._listenPromise !== null, '调用时 listen 仍在进行中（尚未收到 listening 回调）');
    const p2 = harness.observed.disposer();
    await withTimeout(Promise.all([p1, p2]), 5000, 'Host dispose 收尾');
    ok(server._disposed === true && server.server === null && server._listening === false, 'listen 进行中卸载后 server 已关闭');
    eq(manager._disposed, true, 'manager 已停止');
    eq(manager.stopped, true, 'manager.stopped 置位');
    eq(facility.stats.opens, 0, '启动被 stopped 标志拦下：未打开 storage domain');
    eq(facility.stats.writes, 0, '卸载后无写入');
    eq(manager._server.ok, false, '卸载后未上报 server 成功（stopped 后不再进入成功分支）');
    await withTimeout(harness.observed.disposer(), 2000, '重复调用 disposer 幂等');
    eq(facility.stats.closes, 0, '未打开过 domain，无关闭动作');
  }

  // ———————————————— 9. Host apply：init 进行中卸载 ————————————————
  {
    console.log('— Host apply: init 进行中 dispose（等待 domain 自查关闭）');
    const facility = createTrackedFacility();
    const gate = deferred();
    const openStarted = deferred();
    facility.onOpen = async () => { openStarted.resolve(); await gate.promise; };
    const harness = createApplyHarness(facility);
    const { server, manager } = applyWithCapture(harness);
    await withTimeout(openStarted.promise, 3000, 'apply 启动进入 manager.init');
    eq(server._listening, true, 'listen 已完成，init 进行中');
    eq(manager._storage.status, 'opening', 'storage 正在打开');
    const dPromise = harness.observed.disposer();
    eq(harness.observed.routes.size, 0, 'dispose 先摘除路由（同步阶段）');
    let disposeSettled = false;
    dPromise.then(() => { disposeSettled = true; });
    await delay(30);
    eq(disposeSettled, false, 'disposer 等待在途 init/domain 收尾');
    gate.resolve();
    await withTimeout(dPromise, 5000, 'Host dispose 在 init 打开后收尾');
    eq(manager._disposed, true, 'manager 已停止');
    eq(facility.stats.opens, 1, 'open 调用 1 次');
    eq(facility.stats.closes, 1, '停止期间打开的 domain 被关闭');
    eq(facility.stats.doubleClose, 0, '无双重关闭');
    eq(facility.stats.writes, 0, 'init 停止后不写状态');
    eq(facility.stats.active.size, 0, '无旧 domain 残留');
    eq(manager._domain, null, 'manager domain 置空');
    eq(manager._storage.status, 'closed', 'storage 状态 closed');
    eq(server.server, null, 'server 句柄为空');
    eq(server._listening, false, 'server 非监听');
    await withTimeout(harness.observed.disposer(), 2000, '重复调用 disposer 幂等');
    eq(facility.stats.closes, 1, '重复 dispose 不再关闭/重开');
  }

  // ———————————————— 10. Host apply：连续 20 次 start/present/dispose ————————————————
  {
    console.log('— Host apply: 连续 20 次 start/dispose（真实管理器/服务 + 同一 facility 单开检查）');
    const facility = createTrackedFacility();
    const sessionId = 'apply-cycle';
    for (let i = 1; i <= 20; i += 1) {
      const beforeOpens = facility.stats.opens;
      const harness = createApplyHarness(facility);
      const { server, manager } = applyWithCapture(harness);
      await waitFor(() => {
        if (manager._server.ok === false && manager._server.error) throw new Error('监听失败：' + manager._server.error);
        return manager._domain && manager._server.ok && manager._storage.status === 'ready';
      }, 5000, `第 ${i} 轮服务就绪`);
      eq(facility.stats.opens, beforeOpens + 1, `第 ${i} 轮：新打开一次 domain（无旧域冲突）`);
      eq(facility.stats.active.size, 1, `第 ${i} 轮：仅 1 个活动 domain`);
      const presented = await manager.present({ sessionId, cwd: workDir, path: 'index.html', title: `cycle ${i}` });
      ok(presented.ok === true, `第 ${i} 轮：present 成功`);
      ok(watcherCount(manager, sessionId) >= 1, `第 ${i} 轮：watcher 已建立`);
      const p1 = harness.observed.disposer();
      ok(typeof p1.then === 'function', `第 ${i} 轮：disposer 为 async`);
      await withTimeout(p1, 5000, `第 ${i} 轮：dispose 完成`);
      eq(harness.observed.routes.size, 0, `第 ${i} 轮：路由清零`);
      eq(harness.observed.removed.length, harness.observed.registered.length, `第 ${i} 轮：全部路由摘除`);
      eq(server.server, null, `第 ${i} 轮：server 句柄清空`);
      eq(server._listening, false, `第 ${i} 轮：server 非监听`);
      eq(server._disposed, true, `第 ${i} 轮：server 已停止`);
      eq(manager._disposed, true, `第 ${i} 轮：manager 已停止`);
      eq(manager._domain, null, `第 ${i} 轮：旧 domain 已摘除`);
      eq(watcherCount(manager, sessionId), 0, `第 ${i} 轮：无 watcher 残留`);
      eq(manager._versionTimers.size, 0, `第 ${i} 轮：无版本计时器残留`);
      eq(facility.stats.active.size, 0, `第 ${i} 轮：facility 活动 domain=0`);
      eq(facility.stats.doubleClose, 0, `第 ${i} 轮：domain 未双重关闭`);
      await withTimeout(harness.observed.disposer(), 2000, `第 ${i} 轮：重复 dispose 幂等`);
      eq(facility.stats.closes, i, `第 ${i} 轮：domain 仅关闭一次`);
    }
    eq(facility.stats.opens, 20, '20 轮共打开 20 个 domain');
    eq(facility.stats.closes, 20, '20 轮共关闭 20 个 domain');
    eq(facility.stats.doubleClose, 0, '20 轮无双重关闭');
    eq(facility.stats.writeAfterClose, 0, '20 轮无关闭后写入');
    const allManagers = [...trackedManagers];
    const allServers = [...trackedServers];
    ok(allManagers.every((m) => watcherCount(m, sessionId) === 0 && m._versionTimers.size === 0 && m._domain === null),
      '20 轮所有 manager 无 watcher/timer/domain 残留');
    ok(allServers.every((s) => s.server === null && s._listening === false),
      '20 轮所有 server 已关闭（无 EADDRINUSE 残留）');
  }
}

// Host apply 用例的测试桩：仅在本进程内把固定端口 45831 映射为 0，并把 apply 创建的
// 管理器/服务纳入清理。真实 DSH 的 45831 不受影响（测试进程内才改编排）。
const proto = http.Server.prototype;
const hadOwnListen = Object.prototype.hasOwnProperty.call(proto, 'listen');
const originalOwnListen = proto.listen;
const originalServerListen = M2Server.prototype.listen;
proto.listen = function (...args) {
  if (args[0] === 45831) args[0] = 0;
  return originalOwnListen.apply(this, args);
};
M2Server.prototype.listen = function (...args) {
  trackedServers.add(this);
  return originalServerListen.apply(this, args);
};

try {
  await main();
  console.log(`\n✅ R2-1 生命周期验证通过（${passed} 项）`);
} catch (error) {
  console.error(error && error.stack ? error.stack : error);
  console.error(`\n❌ R2-1 生命周期验证失败（已通过 ${passed} 项）`);
  process.exitCode = 1;
} finally {
  if (hadOwnListen) proto.listen = originalOwnListen;
  else delete proto.listen;
  M2Server.prototype.listen = originalServerListen;
  if (prevDshHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = prevDshHome;
  for (const s of trackedSockets) { try { s.destroy(); } catch { /* 忽略 */ } }
  for (const s of trackedNetServers) { try { await new Promise((resolve) => s.close(resolve)); } catch { /* 忽略 */ } }
  for (const s of trackedServers) { try { await s.dispose(); } catch { /* 忽略 */ } }
  for (const m of trackedManagers) { try { await m.dispose(); } catch { /* 忽略 */ } }
  try { rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* 忽略 */ }
}
