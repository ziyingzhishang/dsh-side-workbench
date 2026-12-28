// R2b W4/W5：M2Manager × 官方 Storage JSON v2 集成验证（隔离临时 DSH_HOME；不触碰真实默认 profile）。
// 依赖 W0 探针安装的官方包；可用 R2B_DSH_ROOT 覆盖，默认 /tmp/r2b-probe。
import { mkdtemp, mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import { existsSync, readFileSync, readdirSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { M2Manager } from './lib/m2-manager.js';
import { WriterLease } from './lib/r2b-lease.js';
import { newOpId, writeIntent, removeIntent, selectPending } from './lib/r2b-intent.js';

// 优先使用仓库 devDependencies 中的精确版本官方包；可用 R2B_DSH_ROOT 指向 W0 探针目录，最后回退 /tmp/r2b-probe。
async function loadOfficial() {
  const explicit = process.env.R2B_DSH_ROOT;
  if (!explicit) {
    try {
      const [json, domain] = await Promise.all([
        import('@deepseek-ai/dsh-storage-json'), import('@deepseek-ai/dsh-storage-domain'),
      ]);
      return { JsonStorageBackend: json.JsonStorageBackend, DomainFacility: domain.DomainFacility, domain };
    } catch { /* 回退到 W0 探针目录 */ }
  }
  const dshRoot = explicit || '/tmp/r2b-probe';
  const json = await import(pathToFileURL(join(dshRoot, 'node_modules/@deepseek-ai/dsh-storage-json/lib/index.js')).href);
  const domain = await import(pathToFileURL(join(dshRoot, 'node_modules/@deepseek-ai/dsh-storage-domain/lib/index.js')).href);
  return { JsonStorageBackend: json.JsonStorageBackend, DomainFacility: domain.DomainFacility, domain };
}
const official = await loadOfficial();
const { JsonStorageBackend, DomainFacility } = official;

let pass = 0; let fail = 0;
function check(name, cond, detail) {
  if (cond) { pass += 1; } else { fail += 1; console.error('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 800)); }
}
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const bases = [];
async function tempBase() {
  const base = await mkdtemp(join(tmpdir(), 'r2b-manager-'));
  bases.push(base);
  return base;
}
async function writeHtml(base, text) {
  const work = join(base, 'work');
  await mkdir(work, { recursive: true });
  const file = join(work, 'index.html');
  await writeFile(file, text, { mode: 0o644 });
  return { work, file };
}
function paths(base) {
  const storageRoot = join(base, 'storages');
  const dataRoot = join(base, 'side-workbench');
  return { storageRoot, dataRoot, historyRoot: join(dataRoot, 'history'), journalDir: join(dataRoot, 'journal'), casRoot: join(dataRoot, 'blobs', 'sha256') };
}
function makeManager(base, { hooks = {}, gcOptions = {}, leaseOptions = {} } = {}) {
  const p = paths(base);
  const backend = new JsonStorageBackend(p.storageRoot);
  const registry = new Map([['json', backend]]);
  const ctx = { storage: { backend: { get: (n) => registry.get(n) } }, logger: { warn() {}, error() {} }, emit() {} };
  const facility = new DomainFacility(ctx, { backend: 'json', routes: {} });
  return new M2Manager({
    storageFacility: facility, port: 0, historyRoot: p.historyRoot, dataRoot: p.dataRoot, storageRoot: p.storageRoot,
    migrationOptions: { hooks }, gcOptions, leaseOptions,
  });
}
const S = 's';
const readHtml = (h) => readFile(h.file, 'utf8');

// ———— 1. 全新 profile：迁移→present→writeback→undo→重启持久化，记录/诊断约束 ————
{
  const base = await tempBase();
  await mkdir(paths(base).storageRoot, { recursive: true });
  const h = await writeHtml(base, '<!doctype html><p>alpha</p>');
  const m = makeManager(base);
  check('fresh init 成功', await m.init() === true);
  const s0 = m.state(S);
  check('fresh 迁移完成', s0.host.storage.migration.phase === 'complete' && s0.host.storage.migration.ready === true, s0.host.storage.migration);
  check('fresh 完成标记存在', existsSync(join(paths(base).dataRoot, 'migrations', 'v2', 'complete.json')));
  const p = await m.present({ sessionId: S, cwd: h.work, path: h.file, title: 'R2b' });
  check('present 返回 artifactId/revision', typeof p.artifactId === 'string' && /^rv-[0-9a-f]{64}$/.test(p.revision), p);
  await m.activate(S, p.artifactId);
  const w = await m.applyWriteback(S, p.artifactId, {
    baseRevision: p.revision, noteId: 'n-1', edits: [{ oldText: 'alpha', newText: 'beta' }],
  });
  check('writeback 成功', w.ok === true && w.revision !== p.revision, w);
  check('入口内容已替换', (await readHtml(h)).includes('beta'));
  const wbRec = m._workbenches.get(p.artifactId);
  check('v2 workbench schemaVersion=2', wbRec.schemaVersion === 2, wbRec.schemaVersion);
  check('v2 writeback 不再内联 beforeBytes', wbRec.writeback && wbRec.writeback.last && wbRec.writeback.last.beforeBytes === undefined && wbRec.writeback.last.before && /^[0-9a-f]{64}$/.test(wbRec.writeback.last.before.sha256), wbRec.writeback);
  const recBytes = Buffer.byteLength(JSON.stringify(wbRec), 'utf8');
  check('v2 单记录 ≤64 KiB', recBytes <= 64 * 1024, recBytes);
  const beforeBlob = m._cas.get(wbRec.writeback.last.before);
  check('before CAS blob 可读且字节一致', beforeBlob.ok === true && beforeBlob.bytes.equals(Buffer.from('<!doctype html><p>alpha</p>')));
  const hist = m._historyOf(p.artifactId);
  check('历史同时包含初始与写回后修订', hist.length >= 2 && hist.every((e) => e.state === 'complete'), hist.map((e) => e.state));
  const manifests = [];
  for (const e of hist) {
    const mf = JSON.parse(readFileSync(join(paths(base).historyRoot, p.artifactId, 'revisions', e.revision, 'manifest.json'), 'utf8'));
    manifests.push(mf);
    check('历史 manifest v2 形状', mf.schemaVersion === 2 && mf.revision === e.revision && Array.isArray(mf.files) && mf.files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256) && f.path === 'index.html'), mf);
  }
  check('写回后新修订已捕获', manifests.some((mf) => mf.revision === w.revision));
  // 诊断脱敏：host 对象不含临时根路径、token/能力串、真实文件名。
  const hostJson = JSON.stringify(m.state(S).host);
  check('host 诊断不含临时根路径', !hostJson.includes(base));
  check('host 诊断不含 capability/token 字段', !/"token"|"capability"/.test(hostJson));
  check('host 诊断 lease 为 writer 且无显隐字段', m.state(S).host.storage.lease.mode === 'writer' && m.state(S).host.storage.lease.writable === true);
  check('host 诊断含 pendingIntents/gc/corrupt 白名单', 'pendingIntents' in m.state(S).host.storage && 'gc' in m.state(S).host.storage && 'corrupt' in m.state(S).host.storage, m.state(S).host.storage);
  await m.dispose();

  // 重启：重新 init 后写回凭据、历史、版本仍在；撤销可恢复旧字节。
  const m2 = makeManager(base);
  check('reopen init 成功', await m2.init() === true);
  const s1 = m2.state(S);
  check('reopen 保留写回凭据', s1.writeback.canUndo === true && s1.writeback.last.id === w.writeback.last.id && s1.writeback.last.toRevision === w.revision, s1.writeback);
  check('reopen 历史/版本完整', s1.artifact.history.length >= 2 && s1.artifact.versions.items.length >= 2);
  const u = await m2.undoWriteback(S, p.artifactId, { writebackId: w.writeback.last.id });
  check('undo 成功并恢复 before 字节', u.ok === true && (await readHtml(h)) === '<!doctype html><p>alpha</p>' && u.revision === p.revision, u);
  check('undo 后凭据 status=undone', m2.state(S).writeback.last.status === 'undone');
  await m2.dispose();
}

// ———— 2. 双实例：第二个实例只读、写入口全部拒绝、启动不写历史 ————
{
  const base = await tempBase();
  await mkdir(paths(base).storageRoot, { recursive: true });
  const h = await writeHtml(base, '<!doctype html><p>one</p>');
  const a = makeManager(base);
  await a.init();
  const p = await a.present({ sessionId: S, cwd: h.work, path: h.file, title: 'A' });
  await a.activate(S, p.artifactId);
  const b = makeManager(base);
  check('第二实例 init 成功（只读）', await b.init() === true);
  const sb = b.state(S);
  check('第二实例 lease=readonly/busy', sb.host.storage.lease.mode === 'readonly' && sb.host.storage.lease.reason === 'busy' && sb.host.storage.lease.writable === false, sb.host.storage.lease);
  check('第二实例 readOnly=true', sb.host.storage.readOnly === true);
  check('第二实例能读已有成果', sb.artifacts.length === 1 && sb.artifact && sb.artifact.revision === p.revision, sb.artifacts);
  const histBefore = readdirSync(join(paths(base).historyRoot, p.artifactId, 'revisions')).sort().join(',');
  for (const [name, fn] of [
    ['present', () => b.present({ sessionId: 's2', cwd: h.work, path: h.file, title: 'B' })],
    ['activate', () => b.activate(S, p.artifactId)],
    ['select', () => b.select(S, { artifactId: p.artifactId })],
    ['markInserted', () => b.markInserted(S, { receipt: 'WB-x' })],
    ['clearTarget', () => b.clearTarget(S, { receipt: 'WB-x' })],
    ['ackOpen', () => b.ackOpen(S, 999)],
    ['markApplied', () => b.markApplied(S, p.artifactId, p.revision)],
    ['applyWriteback', () => b.applyWriteback(S, p.artifactId, { baseRevision: p.revision, noteId: 'n', edits: [{ oldText: 'one', newText: 'two' }] })],
    ['undoWriteback', () => b.undoWriteback(S, p.artifactId, { writebackId: 'wbk-' + 'ab'.repeat(12) })],
    ['refreshArtifact', () => b.refreshArtifact(S, p.artifactId)],
    ['remove', () => b.remove(S, p.artifactId)],
    ['runGc', () => b.runGc()],
  ]) {
    let code = null;
    try { await fn(); } catch (e) { code = e && e.code; }
    check(`只读实例拒绝 ${name}`, code === 'WRITER_BUSY', { code });
  }
  check('只读入口未被修改', (await readHtml(h)) === '<!doctype html><p>one</p>');
  check('只读启动未捕获新历史', readdirSync(join(paths(base).historyRoot, p.artifactId, 'revisions')).sort().join(',') === histBefore);
  check('只读实例仍可写 state 诊断且不泄漏 token', !/"token"|"capability"/.test(JSON.stringify(sb.host)) && sb.host.storage.pendingWriteback === 0);
  await b.dispose(); await a.dispose();
}

// ———— 3. 写者持有租约且无完成标记：只读实例返回 STORAGE_MIGRATION_IN_PROGRESS 且不建 v2 表 ————
{
  const base = await tempBase();
  await mkdir(paths(base).storageRoot, { recursive: true });
  const lease = new WriterLease({ root: paths(base).dataRoot });
  const acq = await lease.acquire();
  check('夹具租约取得 writer', acq.mode === 'writer', acq);
  const b = makeManager(base);
  const okInit = await b.init();
  check('迁移中 init 返回 false', okInit === false);
  const code = b.state(S).host.storage.code || b._storage.code;
  check('迁移中错误码 STORAGE_MIGRATION_IN_PROGRESS', code === 'STORAGE_MIGRATION_IN_PROGRESS', { code, storage: b._storage });
  check('迁移中不创建 complete.json', !existsSync(join(paths(base).dataRoot, 'migrations', 'v2', 'complete.json')));
  check('迁移中不触发表目录/历史', !existsSync(paths(base).historyRoot) && !existsSync(join(paths(base).dataRoot, 'blobs')) && !existsSync(join(paths(base).dataRoot, 'migrations', 'v2', 'state.json')), { data: readdirSync(paths(base).dataRoot), storages: readdirSync(paths(base).storageRoot) });
  await lease.release();
  check('租约释放成功', lease.getStatus().mode === 'readonly' || lease.getStatus().mode === null, lease.getStatus());
  await b.dispose();
}

// ———— 4. 崩溃注入：rename 后、元数据前崩溃，重启对账补齐写回元数据 ————
{
  const base = await tempBase();
  await mkdir(paths(base).storageRoot, { recursive: true });
  const h = await writeHtml(base, '<!doctype html><p>before</p>');
  let crashOnce = true;
  const a = makeManager(base, { hooks: { writebackAfterRename() { if (crashOnce) { crashOnce = false; throw new Error('simulated crash after rename'); } } } });
  await a.init();
  const p = await a.present({ sessionId: S, cwd: h.work, path: h.file, title: 'Crash' });
  await a.activate(S, p.artifactId);
  let threw = false;
  try { await a.applyWriteback(S, p.artifactId, { baseRevision: p.revision, noteId: 'n-crash', edits: [{ oldText: 'before', newText: 'after' }] }); }
  catch { threw = true; }
  check('注入崩溃使写回返回失败', threw === true);
  check('rename 后入口已是 after', (await readHtml(h)).includes('after'));
  check('崩溃后 journal 留下唯一 intent', selectPending(paths(base).journalDir).count === 1);
  await a.dispose();
  const b = makeManager(base);
  check('重启 init 成功并恢复 intent', await b.init() === true);
  check('恢复后 journal 清空', selectPending(paths(base).journalDir).count === 0);
  const sb = b.state(S);
  check('恢复后写回元数据 applied 且可撤销', sb.writeback.canUndo === true && sb.writeback.last.status === 'applied' && sb.writeback.last.noteId === 'n-crash', sb.writeback);
  check('恢复后 artifact 修订等于文件实测', sb.artifact.revision === sb.writeback.last.toRevision);
  check('恢复后历史包含写回后修订', sb.artifact.history.some((e) => e.revision === sb.writeback.last.toRevision && e.state === 'complete'));
  await b.dispose();
}

// ———— 5. 崩溃注入：rename 前（intent 已写、临时文件在、入口未替换），重启丢弃 intent 并清理临时文件 ————
{
  const base = await tempBase();
  await mkdir(paths(base).storageRoot, { recursive: true });
  const h = await writeHtml(base, '<!doctype html><p>keep</p>');
  const a = makeManager(base);
  await a.init();
  const p = await a.present({ sessionId: S, cwd: h.work, path: h.file, title: 'PreRename' });
  const beforeBytes = await readFile(h.file);
  const afterBytes = Buffer.from('<!doctype html><p>never</p>');
  const beforeRef = a._cas.ensure(beforeBytes);
  const afterRef = a._cas.ensure(afterBytes);
  const tmpName = '.index.html.r2b-deadbeef.tmp';
  await writeFile(join(h.work, tmpName), afterBytes, { mode: 0o644 });
  const opId = newOpId();
  writeIntent(paths(base).journalDir, {
    schemaVersion: 1, kind: 'writeback', opId, artifactId: p.artifactId, sessionId: S, entryName: 'index.html',
    baseRevision: p.revision, fromRevision: p.revision, toRevision: 'rv-' + '00'.repeat(32),
    before: beforeRef, expectedAfter: afterRef, mode: 0o644, createdAt: new Date().toISOString(), state: 'prepared', noteId: 'n-never',
  });
  await a.dispose();
  const b = makeManager(base);
  check('rename 前恢复 init 成功', await b.init() === true);
  check('rename 前恢复清空 intent', selectPending(paths(base).journalDir).count === 0);
  check('rename 前恢复清理孤儿临时文件', !existsSync(join(h.work, tmpName)));
  check('rename 前恢复不改入口', (await readHtml(h)) === '<!doctype html><p>keep</p>');
  check('rename 前恢复不产生写回记录', b.state(S).writeback.canUndo === false);
  await b.dispose();
}


// ———— 6. GC 集成：启动触发、显式维护、根集合（当前写回 before / 历史 manifest / 未决 intent）、宽限期与审计 ————
{
  const base = await tempBase();
  await mkdir(paths(base).storageRoot, { recursive: true });
  const h = await writeHtml(base, '<!doctype html><p>gc-root</p>');
  const m = makeManager(base);
  await m.init();
  const p = await m.present({ sessionId: S, cwd: h.work, path: h.file, title: 'GC' });
  await m.activate(S, p.artifactId);
  const w = await m.applyWriteback(S, p.artifactId, { baseRevision: p.revision, noteId: 'n-gc', edits: [{ oldText: 'gc-root', newText: 'gc-next' }] });
  const beforeRef = m._workbenches.get(p.artifactId).writeback.last.before;
  const oldMs = Date.now() - 25 * 60 * 60 * 1000;
  const orphanOld = m._cas.ensure(Buffer.from('orphan-old'));
  const orphanYoung = m._cas.ensure(Buffer.from('orphan-young'));
  const intentOld = m._cas.ensure(Buffer.from('intent-old'));
  const intentYoung = m._cas.ensure(Buffer.from('intent-young'));
  const pathOf = (ref) => join(paths(base).casRoot, ref.sha256.slice(0, 2), ref.sha256);
  utimesSync(pathOf(orphanOld), oldMs / 1000, oldMs / 1000);
  utimesSync(pathOf(orphanYoung), Date.now() / 1000, Date.now() / 1000);
  utimesSync(pathOf(beforeRef), oldMs / 1000, oldMs / 1000);
  utimesSync(pathOf(intentOld), oldMs / 1000, oldMs / 1000);
  utimesSync(pathOf(intentYoung), Date.now() / 1000, Date.now() / 1000);
  // 历史 manifest 引用的当前/历史入口对象也应是根。
  const histRefs = new Set();
  for (const e of m._historyOf(p.artifactId)) {
    const mf = JSON.parse(readFileSync(join(paths(base).historyRoot, p.artifactId, 'revisions', e.revision, 'manifest.json'), 'utf8'));
    for (const f of mf.files) histRefs.add(f.sha256);
  }
  check('GC 夹具：历史引用包含写回后入口', histRefs.size >= 2);
  // 未决 intent：随机 opId + 合法字段，两个 CAS 引用都必须保留，直到 intent 删除。
  const opId = newOpId();
  writeIntent(paths(base).journalDir, {
    schemaVersion: 1, kind: 'writeback', opId, artifactId: p.artifactId, sessionId: S, entryName: 'index.html',
    baseRevision: p.revision, fromRevision: p.revision, toRevision: w.revision,
    before: intentOld, expectedAfter: intentYoung, mode: 0o644, createdAt: new Date().toISOString(), state: 'prepared', noteId: 'n-gc',
  });
  const s1 = await m.runGc({ graceMs: 60 * 1000 });
  check('显式 GC 成功', s1.ok === true && s1.aborted === false, s1);
  check('GC 删除无引用旧孤儿', existsSync(pathOf(orphanOld)) === false);
  check('GC 保留宽限期内新孤儿', existsSync(pathOf(orphanYoung)) === true && s1.skippedYoung >= 1, s1);
  check('GC 保留当前写回 before 根', existsSync(pathOf(beforeRef)) === true);
  check('GC 保留历史 manifest 引用', [...histRefs].every((sha) => existsSync(join(paths(base).casRoot, sha.slice(0, 2), sha))));
  check('GC 保留未决 intent 的 before/expectedAfter 根', existsSync(pathOf(intentOld)) === true && existsSync(pathOf(intentYoung)) === true);
  check('GC 审计文件落盘且不含路径', existsSync(join(paths(base).dataRoot, 'gc', 'audit.json')) && !readFileSync(join(paths(base).dataRoot, 'gc', 'audit.json'), 'utf8').includes(base));
  const sg = m.state(S).host.storage.gc;
  check('host 诊断暴露 GC 摘要', sg && sg.ok === true && typeof sg.deleted === 'number' && typeof sg.skippedYoung === 'number', sg);
  check('host 诊断 GC 不含路径/文件名', !JSON.stringify(sg).includes(base) && !JSON.stringify(sg).includes('orphan'));
  // 删除 intent 后，原 intent 引用转为无引用；宽限期 0 可清理，仍保留有根对象。
  removeIntent(paths(base).journalDir, opId);
  const s2 = await m.runGc({ graceMs: 0 });
  check('GC（宽限期 0）删除无引用对象', s2.ok === true && existsSync(pathOf(intentOld)) === false && existsSync(pathOf(intentYoung)) === false && existsSync(pathOf(orphanYoung)) === false, s2);
  check('GC（宽限期 0）仍保留当前写回 before 根', existsSync(pathOf(beforeRef)) === true);
  check('GC 不删除 history 目录', existsSync(paths(base).historyRoot) && readdirSync(join(paths(base).historyRoot, p.artifactId, 'revisions')).length >= 2);
  await m.dispose();

  // 启动触发：放一个 super-old 孤儿，重启后启动 GC 自动回收并写入 _lastGc。
  const orphanBoot = m._cas.ensure(Buffer.from('orphan-boot'));
  utimesSync(pathOf(orphanBoot), oldMs / 1000, oldMs / 1000);
  const m2 = makeManager(base);
  check('GC 启动触发 init 成功', await m2.init() === true);
  check('启动 GC 回收超宽限期孤儿', existsSync(pathOf(orphanBoot)) === false);
  const sgb = m2.state(S).host.storage.gc;
  check('启动 GC 写入 host gc 摘要', sgb && sgb.ok === true && sgb.deleted >= 1, sgb);
  check('启动 GC 后当前写回 before/历史仍可读', m2._cas.get(beforeRef).ok === true && Boolean(m2._historyStore.readEntry(p.artifactId, w.revision, 'index.html')));
  await m2.dispose();
}

// ———— 4 MiB 写回：元数据记录保持 ≤64 KiB、不内联 base64，且不重写其它记录/既有 CAS blob ————
{
  const base = await tempBase();
  await mkdir(paths(base).storageRoot, { recursive: true });
  const prefix = '<!doctype html><p>';
  const suffix = ' LARGE-OLD</p>';
  const pad = 'a'.repeat(4 * 1024 * 1024 - Buffer.byteLength(prefix) - Buffer.byteLength(suffix));
  const original = prefix + pad + suffix;
  check('4 MiB 夹具入口恰为 4 MiB', Buffer.byteLength(original) === 4 * 1024 * 1024);
  const h = await writeHtml(base, original);
  const otherWork = join(h.work, 'other');
  await mkdir(otherWork, { recursive: true });
  const otherFile = join(otherWork, 'index.html');
  await writeFile(otherFile, '<!doctype html><p>other</p>');
  const m = makeManager(base);
  check('4 MiB init 成功', await m.init() === true);
  const p = await m.present({ sessionId: S, cwd: h.work, path: h.file, title: 'R2b 4MiB' });
  const p2 = await m.present({ sessionId: S, cwd: h.work, path: otherFile, title: 'R2b 其它成果' });
  await m.activate(S, p.artifactId);
  const wbDir = join(paths(base).storageRoot, 'side_workbench/workbenches');
  const targetRecordPath = join(wbDir, p.artifactId + '.json');
  const otherRecordPath = join(wbDir, p2.artifactId + '.json');
  const sessionRecordPath = join(paths(base).storageRoot, 'side_workbench/sessions', S + '.json');
  const snapshot = (root) => {
    const out = new Map();
    const walk = (dir) => {
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, ent.name);
        if (ent.isDirectory()) walk(full);
        else if (ent.isFile()) out.set(full, { bytes: readFileSync(full), mtimeMs: statSync(full).mtimeMs });
      }
    };
    walk(root);
    return out;
  };
  const storageBefore = snapshot(paths(base).storageRoot);
  const casBefore = snapshot(paths(base).casRoot);
  const w = await m.applyWriteback(S, p.artifactId, {
    baseRevision: p.revision, noteId: 'n-1', edits: [{ oldText: 'LARGE-OLD', newText: 'LARGE-NEW' }],
  });
  check('4 MiB 写回成功且入口已更新', w.ok === true && (await readHtml(h)).includes('LARGE-NEW'), w);
  const wbRec = m._workbenches.get(p.artifactId);
  const recBytes = Buffer.byteLength(JSON.stringify(wbRec), 'utf8');
  check('4 MiB 写回记录对象 ≤64 KiB', recBytes <= 64 * 1024, recBytes);
  const recordOnDisk = readFileSync(targetRecordPath);
  check('4 MiB 写回记录落盘文件 ≤64 KiB', recordOnDisk.length <= 64 * 1024, recordOnDisk.length);
  check('4 MiB 写回记录不内联 base64/beforeBytes', !recordOnDisk.toString('utf8').includes('beforeBytes') && wbRec.writeback.last.beforeBytes === undefined);
  const beforeRef = wbRec.writeback.last.before;
  check('4 MiB before 引用指向 4 MiB CAS blob', beforeRef.size === 4 * 1024 * 1024 && m._cas.get(beforeRef).ok === true && m._cas.get(beforeRef).bytes.equals(Buffer.from(original)));
  const otherAfter = readFileSync(otherRecordPath);
  check('写回不重写其它成果记录', otherAfter.equals(storageBefore.get(otherRecordPath).bytes) && statSync(otherRecordPath).mtimeMs === storageBefore.get(otherRecordPath).mtimeMs);
  const changedStorage = [];
  for (const [file, before] of storageBefore) {
    // 目标成果所在的 session 聚合记录需要随修订更新（currentId/制品修订），不属于“其它记录”。
    if (file === targetRecordPath || file === sessionRecordPath) continue;
    if (!existsSync(file) || !readFileSync(file).equals(before.bytes) || statSync(file).mtimeMs !== before.mtimeMs) changedStorage.push(file);
  }
  check('除目标会话聚合记录外写回不重写其它存储记录', changedStorage.length === 0, changedStorage);
  let untouchedCas = true;
  for (const [file, before] of casBefore) {
    if (!existsSync(file) || !readFileSync(file).equals(before.bytes) || statSync(file).mtimeMs !== before.mtimeMs) { untouchedCas = false; break; }
  }
  check('写回不重写既有 CAS blob', untouchedCas);
  const u = await m.undoWriteback(S, p.artifactId, { writebackId: w.writeback.last.id });
  const wbUndo = m._workbenches.get(p.artifactId);
  check('4 MiB 撤销成功并逐字节恢复', u.ok === true && (await readHtml(h)) === original, u.ok);
  check('4 MiB 撤销后记录仍 ≤64 KiB', Buffer.byteLength(JSON.stringify(wbUndo), 'utf8') <= 64 * 1024);
  await m.dispose();
}

// ———— 清理 ————
for (const base of bases) { try { await (await import('node:fs/promises')).rm(base, { recursive: true, force: true }); } catch { /* ignore */ } }
console.log(`R2b manager verify: ${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
