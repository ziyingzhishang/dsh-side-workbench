// 共享案台 R2a 诊断验证：受控诊断只暴露计数/状态/脱敏原因，不泄露 token 或绝对路径；
// 端口错误带 code、超预算错误带可执行恢复提示；watcher 创建失败后不自动重试风暴。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, openSync, ftruncateSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { M2Manager, M2_HOST_CODES } from './lib/m2-manager.js';

const MiB = 1024 * 1024;
let passed = 0;
const ok = (cond, label, detail) => {
  if (!cond) { console.error('❌ ' + label + (detail ? '\n   ' + detail : '')); process.exitCode = 1; throw new Error(label); }
  passed += 1;
  if (process.env.VERBOSE) console.log('✅ ' + label);
};
const eq = (a, b, label) => ok(a === b, label, `期望 ${JSON.stringify(b)} 实际 ${JSON.stringify(a)}`);
const waitFor = async (fn, timeoutMs, label) => {
  const started = Date.now();
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error('等待超时：' + label);
    await new Promise((r) => setTimeout(r, 25));
  }
};

function memoryFacility() {
  const data = { sessions: new Map(), workbenches: new Map() };
  return {
    data,
    async open(spec) {
      const tables = {};
      for (const name of Object.keys(spec.tables)) {
        const map = data[name] || (data[name] = new Map());
        tables[name] = {
          get(k) { return map.get(k); },
          entries() { return [...map.entries()][Symbol.iterator](); },
          keys() { return map.keys(); },
          get size() { return map.size; },
          async put(k, v) { map.set(k, structuredClone(v)); },
          async delete(k) { return map.delete(k); },
          async deleteMany(ks) { let n = 0; for (const k of ks) if (map.delete(k)) n += 1; return n; },
          async update(k, fn) { const next = fn(structuredClone(map.get(k))); map.set(k, structuredClone(next)); return next; },
        };
      }
      return { name: spec.name, table(name) { return tables[name]; }, async close() {} };
    },
  };
}

function sparse(path, size) {
  const fd = openSync(path, 'w');
  try { ftruncateSync(fd, size); } finally { closeSync(fd); }
}

const base = realpathSync(mkdtempSync(join(tmpdir(), 'wb-r2a-diag-')));
const root = join(base, 'diag-project');
mkdirSync(join(root, 'assets'), { recursive: true });
const SECRET_TOKEN = 'cap-secret-should-never-appear-in-diagnostics';
const managers = [];
try {
  for (let i = 1; i <= 8; i += 1) {
    const extra = i === 1
      ? `<a href="./data.txt">data</a><script src="./assets/app.js"></script>`
      : '';
    writeFileSync(join(root, `page-${i}.html`), `<!doctype html><h1 id="p${i}">Page ${i}</h1>${extra}`);
  }
  writeFileSync(join(root, 'data.txt'), 'note-v1');
  writeFileSync(join(root, 'assets', 'app.js'), 'window.__diag = 1;');

  // ============ 1. 8 个同目录成果：共享 watcher 诊断可读且不含路径/token ============
  const manager = new M2Manager({ storageFacility: memoryFacility(), port: 45999, debounceMs: 40 });
  managers.push(manager);
  eq(await manager.init(), true, '诊断用 Manager 打开成功');
  manager.setServerState({ ok: true, port: 45999 });
  for (let i = 1; i <= 8; i += 1) {
    const r = await manager.present({ sessionId: 'diag-s', cwd: base, path: `diag-project/page-${i}.html`, title: `诊断页 ${i}` });
    ok(Boolean(r.artifactId), `诊断页 ${i} 呈报成功`);
  }
  const st = manager.state('diag-s');
  eq(st.host.watchers.active, 1, '8 个同目录成果只保留 1 个共享 watcher');
  eq(st.host.watchers.dirs, 1, '诊断 dirs 为共享目录数 1');
  eq(st.host.watchers.refs, 8, '诊断 refs 为 8 个成果订阅');
  eq(st.host.watchers.artifacts, 8, '诊断 artifacts 为 8');
  eq(st.host.watchers.limit, 8, '诊断保留 watcher 上限 8');
  eq(st.host.watchers.debounceMs, 40, '诊断暴露 manager 侧防抖 40ms');
  ok(['events', 'processed', 'deduped', 'skipped', 'fired', 'errors', 'failed', 'timers'].every((k) => typeof st.host.watchers[k] === 'number'),
    'watcher 诊断包含事件/处理/去重/错误等轻量计数');
  ok(st.host.watchers.lastError === null, '无 watcher 错误时 lastError 为 null');
  eq(st.host.server.code, null, 'server 正常时 code 为 null');
  eq(st.host.storage.status, 'ready', '存储诊断状态 ready');
  const tokenMatch = /^http:\/\/[^/]+\/([^/]+)\//.exec(st.artifactUrl || '');
  ok(tokenMatch && tokenMatch[1].length >= 32, '当前成果 URL 带 capability（正常访问所需，不属于 host 诊断）');
  const hostJson = JSON.stringify(st.host);
  ok(!hostJson.includes(base), 'host 诊断不含工作区绝对路径');
  ok(!hostJson.includes(root), 'host 诊断不含成果目录绝对路径');
  ok(!hostJson.includes(tokenMatch[1]), 'host 诊断不含 capability token');
  ok(!hostJson.includes(SECRET_TOKEN), 'host 诊断不含测试秘密串');
  ok(!/[0-9a-f]{48}/.test(hostJson), 'host 诊断不含 48 位十六进制 capability 形态');
  eq(JSON.stringify(Object.keys(st.host).sort()), JSON.stringify(['measure', 'port', 'server', 'storage', 'watchers']),
    'host 诊断只包含受控白名单字段');
  ok(st.host.measure && st.host.measure.budget && st.host.measure.last && typeof st.host.measure.last.stats.durationMs === 'number',
    '测量诊断含预算/耗时/字节计数');
  ok(st.host.measure.last.skipped.every((s) => !String(s.rel).startsWith('/') && !String(s.rel).includes(base)),
    '测量 skipped 只含相对路径');
  eq(st.status, 'ready', '诊断不改变当前成果 ready 状态');

  // 扩展名过滤接线：非默认扩展名的真实依赖（.txt）被闭包跟踪后仍能触发自动刷新。
  const beforeRev = manager.state('diag-s').artifacts.find((a) => a.entryName === 'page-1.html').revision;
  writeFileSync(join(root, 'data.txt'), 'note-v2');
  const updated = await waitFor(() => {
    const a = manager.state('diag-s').artifacts.find((x) => x.entryName === 'page-1.html');
    return a && a.revision !== beforeRev ? a : null;
  }, 5000, '非默认扩展名依赖 .txt 的自动刷新');
  ok(updated.revision !== beforeRev, '测量闭包中的 .txt 依赖能触发共享 watcher 刷新');
  eq(updated.hasUpdate, true, '后台更新只标 hasUpdate，不直接替换当前画面');

  // ============ 2. 超预算：可读错误 + 恢复提示 + 诊断不泄漏绝对路径 ============
  writeFileSync(join(root, 'big.bin'), '');
  sparse(join(root, 'big.bin'), 33 * MiB);
  writeFileSync(join(root, 'too-big.html'), '<!doctype html><h1>too big</h1><img src="./big.bin">');
  let budgetErr = null;
  try {
    await manager.present({ sessionId: 'diag-s', cwd: base, path: 'diag-project/too-big.html', title: '超预算' });
  } catch (err) { budgetErr = err; }
  ok(budgetErr && budgetErr.code === M2_HOST_CODES.READ_FAILED, '超预算返回统一 READ_FAILED 错误码');
  ok(String(budgetErr.message).includes('超出测量预算') && String(budgetErr.message).includes('请减少引用资源或文件数后重试'),
    '超预算错误消息包含原因与可执行恢复提示');
  const overState = manager.state('diag-s');
  ok(overState.host.measure.last && overState.host.measure.last.state === 'partial',
    '超预算后诊断 last.state=partial');
  ok(overState.host.measure.early && overState.host.measure.early.reason === 'file-too-large',
    '超预算后诊断保留提前判定原因');
  const overHostJson = JSON.stringify(overState.host);
  ok(!overHostJson.includes(base), '超预算诊断不含工作区绝对路径');
  ok(overState.host.measure.last.skipped.some((s) => s.rel === 'big.bin' && s.reason === 'file-too-large'),
    '超预算诊断列出相对文件名 big.bin 及原因');
  eq(overState.host.watchers.active, 1, '超预算失败不破坏已有成果的共享 watcher');

  // ============ 3. 端口冲突：host.server 带 code 与可读消息 ============
  manager.setServerState({ ok: false, error: '固定端口 45999 已被占用', code: 'EADDRINUSE', port: 45999 });
  const conflict = manager.state('diag-s');
  eq(conflict.status, 'error', '端口冲突使 state.status=error');
  eq(conflict.host.server.code, 'EADDRINUSE', '端口冲突诊断暴露 EADDRINUSE');
  eq(conflict.host.server.error, '固定端口 45999 已被占用', '端口冲突消息可读（不暴露底层 errno 细节）');
  ok(!JSON.stringify(conflict.host).includes(base), '端口冲突诊断不含绝对路径');
  manager.setServerState({ ok: true, port: 45999 });
  eq(manager.state('diag-s').host.server.code, null, '端口恢复后 server.code 清空');

  // ============ 4. watcher 创建失败：错误脱敏、不自动重试风暴 ============
  const failingRoot = join(base, 'failing-project');
  mkdirSync(failingRoot, { recursive: true });
  writeFileSync(join(failingRoot, 'index.html'), '<!doctype html><h1 id="fail">Watcher fail</h1>');
  let attempts = 0;
  const failing = new M2Manager({
    storageFacility: memoryFacility(), port: 45998, debounceMs: 10,
    watchImpl: () => {
      attempts += 1;
      const err = new Error(`EACCES: permission denied, watch '${failingRoot}/secret.txt'`);
      err.code = 'EACCES';
      throw err;
    },
  });
  managers.push(failing);
  eq(await failing.init(), true, 'watcher 失败场景 Manager 仍可打开');
  failing.setServerState({ ok: true, port: 45998 });
  const fp = await failing.present({ sessionId: 'fail-s', cwd: base, path: 'failing-project/index.html', title: 'Watcher fail' });
  ok(Boolean(fp.artifactId), 'watcher 创建失败不阻塞成果呈报');
  const fst = failing.state('fail-s');
  eq(fst.host.watchers.active, 0, 'watcher 创建失败时 active=0');
  eq(fst.host.watchers.failed, 1, 'watcher 创建失败时 failed=1');
  eq(fst.host.watchers.refs, 1, '失败 root 的订阅仍被记录（等待移除/重建）');
  ok(fst.host.watchers.lastError && fst.host.watchers.lastError.type === 'create' && fst.host.watchers.lastError.code === 'EACCES',
    'watcher 失败诊断只暴露 type/code/at');
  ok(!JSON.stringify(fst.host).includes('secret.txt') && !JSON.stringify(fst.host).includes(failingRoot),
    'watcher 失败诊断不回显底层路径');
  eq(attempts, 1, 'watcher 创建失败只尝试一次');
  await new Promise((r) => setTimeout(r, 250));
  eq(attempts, 1, '失败后不自动重试，未形成重试风暴');
  eq(failing.state('fail-s').host.watchers.failed, 1, '等待后 failed 状态保持可见');
  eq(failing.state('fail-s').artifact.available, true, 'watcher 不可用不把可用成果误标为不可用');

  console.log(`✅ R2a 错误与受控诊断验证通过（${passed} 项）`);
} finally {
  for (const m of managers) { try { await m.dispose(); } catch { /* 忽略 */ } }
  rmSync(base, { recursive: true, force: true });
}
