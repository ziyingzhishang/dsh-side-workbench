#!/usr/bin/env node
// 共享案台 M4b 核心验收：真实 M2Manager + 临时 storage fake + 真 HistoryStore。
// 不启动 DSH、不调用模型、不需要 Chrome。验证版本线、归并、迁移、回收与只读快照。
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { M2Manager } from './lib/m2-manager.js';
import { HistoryStore } from './lib/m4-history.js';
import {
  createWorkbenchRecord, validateWorkbenchRecord, validateVersionsMetadata,
} from './vendor/workbench-core/index.js';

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
const eq = (a, b, label) => ok(a === b, label, `期望 ${JSON.stringify(b)} 实际 ${JSON.stringify(a)}`);
const throws = (fn, label) => {
  let err = null;
  try { fn(); } catch (e) { err = e; }
  ok(Boolean(err), label, '期望抛错但没有');
};
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const waitFor = async (fn, timeoutMs, label, intervalMs = 20) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error('等待超时：' + label);
    await delay(intervalMs);
  }
};

// 与 verify-m2 / verify-m3 相同的严格存储 fake（M4b 不改变存储契约）。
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

const ROOT = mkdtempSync(join(tmpdir(), 'wb-m4b-core-'));
const SESSION = 'm4b-core';
const DAY = 24 * 60 * 60 * 1000;
const envs = [];

function makeEnv({ history = true } = {}) {
  const dir = mkdtempSync(join(ROOT, 'case-'));
  const env = {
    dir,
    historyRoot: history ? join(dir, 'history') : null,
    facility: createMemoryFacility(),
    managers: [],
  };
  envs.push(env);
  return env;
}

async function startManager(env, { versionIdleMs = 45, now } = {}) {
  const manager = new M2Manager({
    storageFacility: env.facility, port: 0, historyRoot: env.historyRoot, versionIdleMs,
    ...(now ? { now } : {}),
  });
  await manager.init();
  env.managers.push(manager);
  return manager;
}

function page(title) {
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>M4b 核心验收</title>'
    + '<link rel="stylesheet" href="app.css"></head><body>'
    + `<h1>${title}</h1><p>第一段</p><p>第二段</p></body></html>`;
}
function writePage(env, { title = '标题 A', css = 'body{color:black;}' } = {}) {
  writeFileSync(join(env.dir, 'app.css'), css);
  writeFileSync(join(env.dir, 'index.html'), page(title));
}

async function boot({ versionIdleMs = 45, now, history = true } = {}) {
  const env = makeEnv({ history });
  writePage(env);
  const manager = await startManager(env, { versionIdleMs, now });
  const presented = await manager.present({
    sessionId: SESSION, cwd: env.dir, path: join(env.dir, 'index.html'), title: 'M4b 核心验收',
  });
  const h = { env, manager, versionIdleMs, artifactId: presented.artifactId };
  h.state = () => h.manager.state(SESSION);
  h.record = () => h.env.facility.data.workbenches.get(h.artifactId);
  h.versions = () => h.state().artifact.versions;
  return h;
}

function captureText(store, artifactId, revision, entryName, text, at) {
  const content = Buffer.from(text, 'utf8');
  const hash = createHash('sha256').update(content).digest('hex');
  return store.capture({ artifactId, revision, entryName, at, files: [{ rel: entryName, content, hash }] });
}

function seedLegacyWorkbench(env, { id, history, now }) {
  const wb = createWorkbenchRecord({
    id, path: join(env.dir, 'index.html'), entryName: 'index.html',
    type: 'html', adapterId: 'html-direct', viewerId: 'html-iframe', layout: 'sidebar-right', createdAt: now - 5000,
  });
  wb.schemaVersion = 1; // 夹具模拟旧版 v1 存量记录（共享工厂已默认生成 v2 形状）。
  wb.history = history;
  env.facility.data.workbenches.set(id, structuredClone(wb));
  return wb;
}

// ———————————————————— 1. 首版/归并/稳定边界/摘要/改回 ————————————————————
async function testVersionLineAndDebounce() {
  const h = await boot({ versionIdleMs: 200 });
  const { manager, env, artifactId: id } = h;

  let s = h.state();
  eq(s.versionPolicy.maxVersions, 20, 'versionPolicy.maxVersions = 20');
  eq(s.versionPolicy.retentionDays, 30, 'versionPolicy.retentionDays = 30');
  eq(s.versionPolicy.idleMs, 200, 'versionPolicy.idleMs 来自构造参数');
  ok(Array.isArray(s.artifact.history), '旧 history 字段仍保留');
  let v = s.artifact.versions;
  eq(v.items.length, 1, '首次测量立即建立 v1');
  eq(v.currentId, 'v1', '首版 currentId');
  eq(v.items[0].id, 'v1', '首版 id');
  eq(v.items[0].number, 1, '首版 number');
  eq(v.items[0].revision, s.artifact.revision, 'v1 指向当前测量修订');
  eq(v.items[0].state, 'complete', 'v1 使用完整快照');
  eq(v.items[0].reason, null, '完整版本 reason 为 null');
  eq(v.items[0].entryName, 'index.html', 'v1 entryName');
  eq(v.items[0].summary, '初始版本', 'v1 summary = 初始版本');
  ok(typeof v.items[0].committedAt === 'number', 'v1 committedAt 是数字');
  ok(!('pending' in v.items[0]) && !('path' in v.items[0]), '公开版本元数据不含路径/内部字段');
  eq(h.record().versions.nextNumber, 2, '首版后 nextNumber = 2');
  eq(h.record().versions.pending, null, '首版无 pending');
  const firstSnap = manager.historySnapshotFile(id, v.items[0].revision);
  ok(firstSnap && firstSnap.buffer.toString('utf8') === readFileSync(join(env.dir, 'index.html'), 'utf8'), 'v1 快照可读');
  const diff0 = manager.historyDiff(id, v.items[0].revision, v.items[0].revision);
  ok(diff0.ok === true && diff0.text.available === true, '已有只读差异接口可用于版本引用的修订');

  // 改内容：稳定边界前只能是 pending（不是新版本，也不占号）。
  writePage(env, { title: '标题 B' });
  let r = await manager.refreshArtifact(SESSION, id);
  ok(r.changed === true, '编辑后 refresh 报告 changed');
  s = h.state();
  eq(s.artifact.versions.items.length, 1, '到稳定边界前不新增版本');
  const revB = s.artifact.revision;
  let rec = h.record();
  ok(rec.versions.pending && rec.versions.pending.revision === revB, '第一次发现新摘要只建立 pending');
  eq(rec.versions.pending.entryName, 'index.html', 'pending entryName');
  ok(Number.isFinite(rec.versions.pending.since) && Number.isFinite(rec.versions.pending.updatedAt), 'pending 有时间戳');
  const seqB = manager._versionTimers.get(id)?.seq;
  ok(Number.isInteger(seqB), 'pending 建立后排了空闲计时器');
  const pendingBefore = structuredClone(rec.versions.pending);

  // 没有新摘要的重复测量：不重置计时，也不改 since/updatedAt。
  r = await manager.refreshArtifact(SESSION, id);
  ok(r.changed === false, '同摘要重复测量 changed=false');
  eq(manager._versionTimers.get(id)?.seq, seqB, '同摘要重复测量不重置计时器');
  eq(h.record().versions.pending.updatedAt, pendingBefore.updatedAt, '同摘要重复测量不改 pending.updatedAt');

  // 连续新摘要：替换 pending，重置计时，仍不新增版本。
  writePage(env, { title: '标题 C' });
  await manager.refreshArtifact(SESSION, id);
  s = h.state();
  eq(s.artifact.versions.items.length, 1, '连续新摘要尚未到边界仍只有一版');
  const revC = s.artifact.revision;
  const seqC = manager._versionTimers.get(id)?.seq;
  ok(seqC > seqB, '连续新摘要替换 pending 并重置计时');
  eq(h.record().versions.pending.revision, revC, 'pending 已被 C 替换');

  await waitFor(() => h.versions().items.length === 2, 3000, '稳定边界提交 v2', 10);
  s = h.state(); v = s.artifact.versions;
  eq(v.items[1].id, 'v2', '第一段稳定间隔后新增 v2');
  eq(v.items[1].number, 2, 'v2 number = 2');
  eq(v.items[1].revision, revC, 'v2 指向最后稳定摘要 C');
  eq(v.items[1].state, 'complete', 'v2 有完整快照');
  eq(v.items[1].summary, '更新了 2 处文字', 'v1→C 的可靠文字 diff 摘要为 2 处（删除+新增行）');
  eq(v.currentId, 'v2', 'currentId 移到 v2');
  eq(h.record().versions.pending, null, '提交后 pending 清空');
  ok(!v.items.some((x) => x.revision === revB), '中间摘要 B 不占版本号');
  ok(!s.artifact.history.some((e) => e.revision === revB), 'history 清理被替换的中间摘要');
  ok(!existsSync(join(env.historyRoot, id, 'revisions', revB)), '被替换中间摘要的快照已回收');

  // 第二段稳定间隔产生 v3。
  writePage(env, { title: '标题 D' });
  await manager.refreshArtifact(SESSION, id);
  await waitFor(() => h.versions().items.length === 3, 3000, '第二段稳定间隔提交 v3', 10);
  s = h.state(); v = s.artifact.versions;
  eq(v.items[2].id, 'v3', '两段稳定间隔产生 v2/v3 两版');
  eq(v.items[2].number, 3, 'v3 number = 3');
  eq(v.items[2].summary, '更新了 2 处文字', 'C→D 文字 diff 摘要');

  // 再测同摘要：不建版。
  await manager.refreshArtifact(SESSION, id);
  eq(h.versions().items.length, 3, '同摘要重复测量不建版');

  // 改回更早版本的内容：仍分配新号，不复用旧号。
  writePage(env, { title: '标题 A' });
  await manager.refreshArtifact(SESSION, id);
  await waitFor(() => h.versions().items.length === 4, 3000, '回到更早内容提交 v4', 10);
  s = h.state(); v = s.artifact.versions;
  eq(v.items[3].id, 'v4', '内容回到更早版本仍产生新版本 v4');
  eq(v.items[3].number, 4, 'v4 number = 4');
  eq(v.items[3].revision, v.items[0].revision, 'v4 revision 回到 v1 的旧内容');
  eq(v.items[3].summary, '更新了 2 处文字', 'v3→v4 文字 diff 摘要');
  eq(v.currentId, 'v4', 'currentId 移到 v4');
  eq(h.record().versions.nextNumber, 5, 'nextNumber 只增');
  ok(manager.historySnapshotFile(id, v.items[0].revision)?.buffer.toString('utf8').includes('标题 A'), '回到旧内容后旧版快照仍可读');
  ok(manager.historySnapshotFile(id, v.items[1].revision)?.buffer.toString('utf8').includes('标题 C'), 'v2 快照仍可读');
  const diff12 = manager.historyDiff(id, v.items[0].revision, v.items[1].revision);
  ok(diff12.ok === true && diff12.text.available === true, '版本引用修订间只读差异可读');
  ok(diff12.text.ops.some((op) => op.op !== 'equal' && op.op !== 'skip'), '版本差异里确有文字变化');

  // 改回当前版：pending 被清掉，不建版，也不留下快照。
  writePage(env, { title: '标题 E' });
  await manager.refreshArtifact(SESSION, id);
  rec = h.record();
  ok(rec.versions.pending && rec.versions.pending.revision === h.state().artifact.revision, '改回当前前先有 E 的 pending');
  const revE = h.state().artifact.revision;
  ok(manager._versionTimers.has(id), 'E pending 有计时器');
  writePage(env, { title: '标题 A' });
  await manager.refreshArtifact(SESSION, id);
  s = h.state();
  eq(h.record().versions.pending, null, '改回当前版内容后清除 pending');
  eq(s.artifact.versions.items.length, 4, '改回当前版不建版');
  ok(!manager._versionTimers.has(id), '改回当前版清掉计时器');
  await delay(300);
  eq(h.state().artifact.versions.items.length, 4, '等待超过 idle 后仍不建版');
  ok(!h.state().artifact.history.some((e) => e.revision === revE), '改回当前版后 E 的 history 条目回收');
  ok(!existsSync(join(env.historyRoot, id, 'revisions', revE)), '改回当前版后 E 的快照回收');

  await manager.dispose();
}

// ———————————————————— 2. 无 history store：unavailable 占位与中性回退 ————————————————————
async function testNoStore() {
  const h = await boot({ history: false, versionIdleMs: 30 });
  const { manager, artifactId: id } = h;
  let v = h.versions();
  eq(v.items.length, 1, '无快照存储仍建 v1 占位');
  eq(v.items[0].state, 'unavailable', '无快照存储 v1 为 unavailable');
  eq(v.items[0].reason, 'not-stored', '无快照存储 v1 reason = not-stored');
  eq(v.items[0].summary, '初始版本', '无快照存储 v1 summary 仍是初始版本');
  eq(h.state().artifact.history[0].state, 'incomplete', '旧 history 兼容字段诚实记录 incomplete');

  writePage(h.env, { title: '无快照 B' });
  await manager.refreshArtifact(SESSION, id);
  await waitFor(() => h.versions().items.length === 2, 2000, '无快照存储也提交 v2', 10);
  v = h.versions();
  eq(v.items[1].state, 'unavailable', '无快照存储 v2 为 unavailable');
  eq(v.items[1].reason, 'not-stored', '无快照存储 v2 reason 安全');
  eq(v.items[1].summary, '更新了页面内容', '无法比较文字时退回中性页面内容摘要');
  eq(v.items[1].entryName, 'index.html', 'unavailable 版本仍保留 entryName');
  eq(manager.historySnapshotFile(id, v.items[0].revision), null, '无快照存储读取返回 null');
  await manager.dispose();
}

// ———————————————————— 3. 切换 flush（activate + present）与移除清计时器 ————————————————————
async function testSwitchFlush() {
  const h = await boot({ versionIdleMs: 10000 });
  const { manager, env, artifactId: id } = h;
  writeFileSync(join(env.dir, 'other.html'), page('另一成果'));
  const other = await manager.present({
    sessionId: SESSION, cwd: env.dir, path: join(env.dir, 'other.html'), title: '另一成果',
  });
  const otherId = other.artifactId;
  eq(h.state().currentId, otherId, 'present 第二成果后切到它');

  await manager.activate(SESSION, id);
  eq(h.state().currentId, id, 'activate 切回第一成果');
  writePage(env, { title: '切换 B' });
  await manager.refreshArtifact(SESSION, id);
  ok(h.record().versions.pending, 'activate 切走前有 pending');
  await manager.activate(SESSION, otherId);
  let s = h.state();
  eq(s.currentId, otherId, 'activate 切到第二成果');
  eq(s.artifacts.find((a) => a.id === id).versions.items.length, 2, 'activate 切走前 flush 上一成果 pending，提交 v2');
  eq(h.record().versions.pending, null, 'activate 切走后旧成果 pending 清空');
  ok(!manager._versionTimers.has(id), 'activate 切走后旧成果计时器清除');

  await manager.activate(SESSION, id);
  eq(h.state().artifact.versions.items.length, 2, '切回第一成果重新测量不新增版本');
  writePage(env, { title: 'present 切换 B' });
  await manager.refreshArtifact(SESSION, id);
  ok(h.record().versions.pending, 'present 切走前有 pending');
  await manager.present({
    sessionId: SESSION, cwd: env.dir, path: join(env.dir, 'other.html'), title: '另一成果',
  });
  s = h.state();
  eq(s.currentId, otherId, 'present 切到第二成果');
  eq(s.artifacts.find((a) => a.id === id).versions.items.length, 3, 'present 切走前 flush 上一成果 pending，提交 v3');
  eq(h.record().versions.pending, null, 'present 切走后旧成果 pending 清空');
  ok(!manager._versionTimers.has(id), 'present 切走后旧成果计时器清除');

  // 非当前成果也可以被 watch/refresh 出 pending；remove 时应清掉它的计时器。
  writePage(env, { title: '移除前 E' });
  await manager.refreshArtifact(SESSION, id);
  ok(h.record().versions.pending, '非当前成果 refresh 也建立 pending');
  ok(manager._versionTimers.has(id), '非当前成果 pending 有计时器');
  await manager.remove(SESSION, id);
  ok(!manager._versionTimers.has(id), 'remove 清掉被移除成果的版本计时器');
  ok(!env.facility.data.workbenches.has(id), 'remove 已从存储删除该成果记录');
  await manager.dispose();
}

// ———————————————————— 4. 启动恢复先提交遗留 pending ————————————————————
async function testStartupRecovery() {
  const h = await boot({ versionIdleMs: 10000 });
  const { env, artifactId: id } = h;
  writePage(env, { title: '启动恢复 B' });
  await h.manager.refreshArtifact(SESSION, id);
  const pending = h.record().versions.pending;
  ok(pending && typeof pending.revision === 'string', '退出前 pending 已随 workbench 落盘');
  await h.manager.dispose();
  ok(!h.manager._versionTimers.has(id), 'dispose 清掉版本计时器');
  ok(h.record().versions.pending && h.record().versions.pending.revision === pending.revision, 'dispose 不清 pending 数据');

  const manager2 = await startManager(env, { versionIdleMs: 10000 });
  h.manager = manager2;
  const s = manager2.state(SESSION);
  eq(s.artifact.versions.items.length, 2, '下次启动 init 先提交遗留 pending');
  eq(s.artifact.versions.items[1].revision, pending.revision, '恢复提交的版本指向 pending 修订');
  eq(s.artifact.versions.currentId, 'v2', '恢复提交后 currentId = v2');
  eq(h.record().versions.pending, null, '恢复提交后 pending 清空');
  eq(h.record().versions.nextNumber, 3, '恢复提交后 nextNumber 只增');
  eq(s.artifact.revision, pending.revision, '启动恢复重新测量仍指向该修订，不重复建版');
  await manager2.dispose();
}

// ———————————————————— 5. 旧 M4a migration：状态映射、保留与持久化 ————————————————————
async function testMigrationMapping() {
  const env = makeEnv();
  const id = 'wb-1234abcd';
  const store = new HistoryStore({ root: env.historyRoot });
  const base = Date.now();
  const revs = ['rv-00000001', 'rv-00000002', 'rv-00000003', 'rv-00000004'];
  const text1 = '<!doctype html><html><body><h1>旧版一</h1></body></html>';
  const text4 = '<!doctype html><html><body><h1>旧版四</h1></body></html>';
  const cap1 = captureText(store, id, revs[0], 'index.html', text1, base - 4000);
  const cap4 = captureText(store, id, revs[3], 'index.html', text4, base - 1000);
  eq(cap1.state, 'complete', '旧 M4a 夹具：第一条快照完整');
  eq(cap4.state, 'complete', '旧 M4a 夹具：最后一条快照完整');
  const history = [
    { revision: revs[0], state: 'complete', at: base - 4000, entryName: 'index.html', fileCount: cap1.fileCount, totalBytes: cap1.totalBytes, reason: null },
    { revision: revs[1], state: 'not-captured', at: base - 3000, entryName: 'index.html', fileCount: 0, totalBytes: 0, reason: null },
    { revision: revs[2], state: 'incomplete', at: base - 2000, entryName: 'legacy.html', fileCount: 0, totalBytes: 0, reason: 'too-large' },
    { revision: revs[3], state: 'complete', at: base - 1000, entryName: 'index.html', fileCount: cap4.fileCount, totalBytes: cap4.totalBytes, reason: null },
  ];
  seedLegacyWorkbench(env, { id, history, now: base });

  const manager = await startManager(env);
  const rec = env.facility.data.workbenches.get(id);
  ok(rec.versions, '旧 M4a 记录打开后生成 versions 并持久化');
  eq(rec.versions.items.length, 4, '每条旧 history 对应一个版本，保持顺序');
  eq(rec.versions.currentId, 'v4', '迁移后 currentId 指最后一项');
  eq(rec.versions.nextNumber, 5, '迁移后 nextNumber 为历史条数+1');
  eq(rec.versions.pending, null, '迁移后无 pending');
  for (let i = 0; i < 4; i += 1) {
    eq(rec.versions.items[i].id, 'v' + (i + 1), `迁移版本 ${i + 1} id`);
    eq(rec.versions.items[i].number, i + 1, `迁移版本 ${i + 1} number`);
    eq(rec.versions.items[i].revision, revs[i], `迁移版本 ${i + 1} revision`);
    eq(rec.versions.items[i].committedAt, history[i].at, `迁移版本 ${i + 1} 保留 at`);
    eq(rec.versions.items[i].entryName, history[i].entryName, `迁移版本 ${i + 1} 保留 entryName`);
  }
  eq(rec.versions.items[0].state, 'complete', '旧 complete 仍为 complete');
  eq(rec.versions.items[0].reason, null, '旧 complete reason=null');
  eq(rec.versions.items[0].summary, '初始版本', '迁移首版 summary = 初始版本');
  eq(rec.versions.items[1].state, 'unavailable', '旧 not-captured 映射为 unavailable');
  eq(rec.versions.items[1].reason, 'not-captured', '旧 not-captured 带安全 reason');
  eq(rec.versions.items[1].summary, '更新了页面内容', '迁移非首版用中性摘要');
  eq(rec.versions.items[2].state, 'unavailable', '旧 incomplete 映射为 unavailable');
  eq(rec.versions.items[2].reason, 'too-large', '旧 incomplete reason 保留');
  eq(rec.versions.items[3].state, 'complete', '旧最后一条 complete');
  validateVersionsMetadata(rec.versions);
  ok(manager.historySnapshotFile(id, revs[0])?.buffer.toString('utf8') === text1, '旧 complete 版本继续指向原快照');
  ok(manager.historySnapshotFile(id, revs[3])?.buffer.toString('utf8') === text4, '旧最后 complete 版本快照可读');
  eq(manager.historySnapshotFile(id, revs[1]), null, 'not-captured 版本读取为 null');
  eq(rec.history.length, 4, '迁移保留被版本引用的 history 条目');

  const snapshot = JSON.stringify(rec.versions);
  await manager.dispose();
  const manager2 = await startManager(env);
  const rec2 = env.facility.data.workbenches.get(id);
  eq(JSON.stringify(rec2.versions), snapshot, '再次启动不重复迁移、版本线不变');
  eq(rec2.history.length, 4, '再次启动不重复追加历史');
  ok(manager2.historySnapshotFile(id, revs[0])?.buffer.toString('utf8') === text1, '重启后旧 complete 快照仍可读');
  await manager2.dispose();
}

// ———————————————————— 6. 迁移后的保留策略：20 版/30 天、不重排、回收 ————————————————————
async function testMigrationRetention() {
  const env = makeEnv();
  const id = 'wb-1234abce';
  const store = new HistoryStore({ root: env.historyRoot });
  const base = Date.now();
  const revs = [];
  const history = [];
  for (let i = 1; i <= 22; i += 1) {
    const rev = 'rv-' + i.toString(16).padStart(8, '0');
    const text = `<!doctype html><html><body><h1>旧版 ${i}</h1></body></html>`;
    const at = i <= 2 ? base - 40 * DAY - (3 - i) * 60000 : base - (22 - i) * 60000;
    const cap = captureText(store, id, rev, 'index.html', text, at);
    eq(cap.state, 'complete', `迁移夹具 #${i} 快照完整`);
    history.push({
      revision: rev, state: cap.state, at, entryName: 'index.html',
      fileCount: cap.fileCount, totalBytes: cap.totalBytes, reason: null,
    });
    revs.push(rev);
  }
  seedLegacyWorkbench(env, { id, history, now: base });

  const manager = await startManager(env);
  const rec = env.facility.data.workbenches.get(id);
  eq(rec.versions.items.length, 20, '迁移后按 20 版保留策略裁剪');
  eq(rec.versions.items[0].number, 3, '迁移裁剪后不重排余下版本号（首个保留 number=3）');
  eq(rec.versions.items[0].id, 'v3', '迁移裁剪后 id 仍为 v3');
  eq(rec.versions.items[19].number, 22, '最后保留 number=22');
  eq(rec.versions.nextNumber, 23, 'nextNumber 不因裁剪回退');
  eq(rec.versions.currentId, 'v22', '裁剪后 currentId 仍指向最后一项');
  eq(rec.history.length, 20, 'history 只保留被保留版本引用的条目');
  ok(!rec.history.some((e) => e.revision === revs[0] || e.revision === revs[1]), '被裁版本 history 条目已清理');
  ok(!existsSync(join(env.historyRoot, id, 'revisions', revs[0])), '被裁版本快照已回收');
  ok(!existsSync(join(env.historyRoot, id, 'revisions', revs[1])), '第二个被裁版本快照已回收');
  ok(existsSync(join(env.historyRoot, id, 'revisions', revs[2])), '保留版本快照还在');
  ok(manager.historySnapshotFile(id, revs[2])?.buffer.toString('utf8').includes('旧版 3'), '保留版本快照仍可读');
  eq(manager.historySnapshotFile(id, revs[0]), null, '被裁版本快照读取为 null');
  await manager.dispose();
  const manager2 = await startManager(env);
  eq(env.facility.data.workbenches.get(id).versions.nextNumber, 23, '重启后 nextNumber 不回退');
  eq(env.facility.data.workbenches.get(id).versions.items.length, 20, '重启后版本数量仍为 20');
  await manager2.dispose();
}

// ———————————————————— 7. 稳定运行：最多 20 版、版本号不复用、快照/历史回收 ————————————————————
async function testLiveRetention() {
  const h = await boot({ versionIdleMs: 20 });
  const { manager, env, artifactId: id } = h;
  const firstRevision = h.versions().items[0].revision;
  for (let n = 2; n <= 21; n += 1) {
    writePage(env, { title: '标题 ' + n });
    const r = await manager.refreshArtifact(SESSION, id);
    ok(r.changed === true, `live 第 ${n} 版 refresh 报告 changed`);
    await waitFor(() => h.versions().items.at(-1)?.number === n, 3000, `live 等待第 ${n} 版提交`, 5);
  }
  let s = h.state();
  let v = s.artifact.versions;
  eq(v.items.length, 20, '稳定运行后最多保留 20 版');
  eq(v.items[0].number, 2, '裁掉最旧 v1 后首个保留 number=2（不重排）');
  eq(v.items[19].number, 21, '最后保留 number=21');
  eq(v.currentId, 'v21', 'currentId = v21');
  eq(h.record().versions.nextNumber, 22, '淘汰后 nextNumber 保持 22');
  ok(!v.items.some((x) => x.revision === firstRevision), '被裁的第一版不再在公开版本线');
  ok(!s.artifact.history.some((e) => e.revision === firstRevision), '被裁版本的 history 条目清理');
  ok(!existsSync(join(env.historyRoot, id, 'revisions', firstRevision)), '被裁版本快照清理');
  eq(s.artifact.history.length, 20, 'history 只留 20 条版本引用');
  ok(s.artifact.history.length <= 100, 'history 不超过 100');

  writePage(env, { title: '标题 22' });
  await manager.refreshArtifact(SESSION, id);
  await waitFor(() => h.versions().items.at(-1)?.number === 22, 3000, 'live 等待第 22 版提交', 5);
  v = h.versions();
  eq(v.items.length, 20, '第 22 版后仍保留 20 版');
  eq(v.items[0].number, 3, '第 22 版后首个保留 number=3');
  eq(v.items.at(-1).number, 22, '第 22 版 number=22（不复用 v1）');
  eq(v.items.at(-1).id, 'v22', '第 22 版 id=v22');
  eq(h.record().versions.nextNumber, 23, '第 22 版后 nextNumber=23');
  await manager.dispose();
}

// ———————————————————— 8. 30 天保留：live 时间推进后过期裁剪，版本号不回退 ————————————————————
async function testLiveTimeRetention() {
  let clock = Date.now();
  const h = await boot({ versionIdleMs: 20, now: () => clock });
  const { manager, env, artifactId: id } = h;
  writePage(env, { title: '时间 B' });
  await manager.refreshArtifact(SESSION, id);
  await waitFor(() => h.versions().items.at(-1)?.number === 2, 2000, '时间测试 v2', 5);
  writePage(env, { title: '时间 C' });
  await manager.refreshArtifact(SESSION, id);
  await waitFor(() => h.versions().items.at(-1)?.number === 3, 2000, '时间测试 v3', 5);
  const old = h.versions();
  eq(old.items.length, 3, '时间测试先有 3 版');
  eq(h.record().versions.nextNumber, 4, '时间测试 nextNumber=4');
  clock += 31 * DAY;
  // 同一摘要的测量也会触发按时间裁剪；current 永远保留。
  await manager.refreshArtifact(SESSION, id);
  let v = h.versions();
  eq(v.items.length, 1, '31 天后旧版本过期，只保留当前版');
  eq(v.items[0].id, 'v3', '当前版 v3 仍保留');
  eq(h.record().versions.nextNumber, 4, '过期裁剪后 nextNumber 不回退');
  ok(!h.state().artifact.history.some((e) => e.revision === old.items[0].revision), '过期版本 history 条目回收');
  ok(!existsSync(join(env.historyRoot, id, 'revisions', old.items[0].revision)), '过期版本快照回收');

  writePage(env, { title: '时间 D' });
  await manager.refreshArtifact(SESSION, id);
  await waitFor(() => h.versions().items.at(-1)?.number === 4, 2000, '时间测试 v4', 5);
  v = h.versions();
  eq(v.items.at(-1).id, 'v4', '过期后新版本使用下一个编号 v4，不复用');
  eq(v.items.at(-1).number, 4, '过期后新版本 number=4');
  eq(h.record().versions.nextNumber, 5, '过期后 nextNumber=5');
  eq(v.items.length, 1, '更早的 v3 已超过 30 天且非当前，被裁掉');
  await manager.dispose();
}

// ———————————————————— 9. 快照文件缺失时安全失败，不回退到当前页 ————————————————————
async function testMissingSnapshot() {
  const h = await boot({ versionIdleMs: 30 });
  const { manager, env, artifactId: id } = h;
  const rev1 = h.versions().items[0].revision;
  writePage(env, { title: '缺失测试 B' });
  await manager.refreshArtifact(SESSION, id);
  await waitFor(() => h.versions().items.length === 2, 2000, '缺失测试 v2', 10);
  const rev2 = h.versions().items[1].revision;
  ok(manager.historySnapshotFile(id, rev1)?.buffer.toString('utf8').includes('标题 A'), '删除前 v1 快照可读');
  rmSync(join(env.historyRoot, id, 'revisions', rev1), { recursive: true, force: true });
  eq(manager.historySnapshotFile(id, rev1), null, '快照被删后读取返回 null（不冒充当前页）');
  const diff = manager.historyDiff(id, rev1, rev2);
  ok(diff.ok === false && diff.error?.code === 'SNAPSHOT_UNAVAILABLE', '快照被删后差异接口安全失败');
  ok(manager.historySnapshotFile(id, rev2)?.buffer.toString('utf8').includes('缺失测试 B'), '当前版快照仍可读');
  await manager.dispose();
}

// ———————————————————— 10. versions 元数据校验 ————————————————————
function testValidation() {
  const valid = {
    currentId: 'v1', nextNumber: 2, pending: null,
    items: [{ id: 'v1', number: 1, revision: 'rv-00000001', committedAt: 1, state: 'complete', entryName: 'index.html', summary: '初始版本', reason: null }],
  };
  validateVersionsMetadata(valid);
  ok(true, '合法 versions 通过校验');
  validateVersionsMetadata({ ...valid, items: [{ ...valid.items[0], state: 'unavailable', reason: 'not-captured' }] });
  ok(true, '带 reason 的 unavailable versions 通过校验');
  throws(() => validateVersionsMetadata({ ...valid, currentId: 'v9' }), 'currentId 必须指向最后一项');
  throws(() => validateVersionsMetadata({ ...valid, nextNumber: 1 }), 'nextNumber 必须大于现有 number');
  throws(() => validateVersionsMetadata({ ...valid, items: [{ ...valid.items[0], state: 'unavailable', reason: null }] }), 'unavailable 必须带安全 reason');
  throws(() => validateVersionsMetadata({ ...valid, items: [{ ...valid.items[0], reason: '不该有' }] }), 'complete 版本不能带 reason');
  throws(() => validateVersionsMetadata({ ...valid, pending: { revision: valid.items[0].revision, entryName: '', since: 1, updatedAt: 1 } }), 'pending.entryName 必须有效');
  // 可选字段：没有 versions 的旧 workbench 记录仍然合法。
  const old = createWorkbenchRecord({
    id: 'wb-1234abcd', path: '/tmp/index.html', entryName: 'index.html',
    type: 'html', adapterId: 'html-direct', viewerId: 'html-iframe', layout: 'sidebar-right', createdAt: 1,
  });
  ok(validateWorkbenchRecord(old) === old, '没有 versions 的旧记录仍能通过 workbench 校验');
}

async function main() {
  await testVersionLineAndDebounce();
  await testNoStore();
  await testSwitchFlush();
  await testStartupRecovery();
  await testMigrationMapping();
  await testMigrationRetention();
  await testLiveRetention();
  await testLiveTimeRetention();
  await testMissingSnapshot();
  testValidation();
}

try {
  await main();
  if (process.exitCode) {
    console.error('❌ M4b 核心验收失败');
  } else {
    console.log(`✅ M4b 核心验收通过（${passed} 项断言）`);
  }
} catch (error) {
  console.error('❌ M4b 核心验收中断：' + (error && error.message));
  if (process.env.VERBOSE || !(error && error.message && /^[^：]+$/.test(error.message))) console.error(error && error.stack);
  process.exitCode = 1;
} finally {
  for (const env of envs) for (const manager of env.managers) { try { await manager.dispose(); } catch { /* 已停 */ } }
  try { rmSync(ROOT, { recursive: true, force: true }); } catch { /* 清理失败忽略 */ }
}
