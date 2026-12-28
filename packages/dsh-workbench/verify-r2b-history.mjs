// R2b W3-1/W3-2/W3-3 自测：历史 manifest v2、CAS 内容引用、原子发布/崩溃对账与旧布局只读兼容。
// 全部使用临时目录，不触碰真实 $DSH_HOME。通过时打印 "N pass / 0 fail"，失败非零退出。

import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HistoryStore, HISTORY_POLICY, buildHistoryDiff, publicHistory, isSafeSnapshotRel,
} from './lib/m4-history.js';
import { CasStore } from './lib/r2b-internal.js';

let pass = 0;
let fail = 0;
const failures = [];

function ok(cond, msg) {
  if (cond) { pass += 1; return; }
  fail += 1;
  failures.push(msg);
  console.log('FAIL:', msg);
}
function eq(actual, expected, msg) {
  ok(actual === expected, `${msg} [expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}]`);
}
function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}
function file(rel, text) {
  const content = Buffer.from(text, 'utf8');
  return { rel, content, hash: sha256(content) };
}
function capture(store, artifactId, revision, files, opts = {}) {
  return store.capture({
    artifactId, revision, entryName: opts.entryName || 'index.html', at: opts.at ?? 1000, files,
  });
}
function readJson(p) { return JSON.parse(readFileSync(p, 'utf8')); }
function blobPath(casRoot, hash) { return join(casRoot, hash.slice(0, 2), hash); }

const base = mkdtempSync(join(tmpdir(), 'dsh-r2b-history-'));
let seq = 0;
function makeRoot(name) {
  const dir = join(base, `${seq}-${name}`);
  seq += 1;
  mkdirSync(dir, { recursive: true });
  return { dir, root: join(dir, 'history'), casRoot: join(dir, 'blobs', 'sha256') };
}
function section(name, fn) {
  try { fn(); } catch (err) {
    ok(false, `${name}: 未捕获异常 ${err && err.message ? err.message : String(err)}`);
  }
}

// ———————————————————— 1. 正常 capture / read / rebuild / 公开字段 ————————————————————
section('normal ', () => {
  const t = makeRoot('normal');
  let clock = 5000;
  const store = new HistoryStore({ root: t.root, now: () => clock });
  const id = 'wb-1234abcd';
  const rev1 = 'rv-00000001';
  const p1 = file('index.html', '<!doctype html><html><body><h1>Alpha</h1><p>SECRET_BODY_BYTES_123</p></body></html>');
  const p2 = file('assets/app.js', 'console.log("alpha"); const secret="SECRET_BODY_BYTES_123";');
  const p3 = file('assets/copy.txt', p1.content.toString('utf8'));
  // 故意乱序传入，验证 manifest files 按 path 排序。
  const res = capture(store, id, rev1, [p2, p1, p3], { at: 1234 });
  eq(res.state, 'complete', '正常 capture 返回 complete');
  eq(res.reason, null, '正常 capture reason=null');
  eq(res.fileCount, 3, '正常 capture fileCount');
  eq(res.totalBytes, p1.content.length + p2.content.length + p3.content.length, '正常 capture totalBytes');
  eq(res.capturedAt, 1234, '正常 capture capturedAt 使用传入 at');

  const mpath = join(t.root, id, 'revisions', rev1, 'manifest.json');
  ok(existsSync(mpath), 'manifest v2 已发布到 revision 目录');
  const disk = readJson(mpath);
  eq(disk.schemaVersion, 2, '磁盘 manifest schemaVersion=2');
  eq(disk.artifactId, id, 'manifest artifactId');
  eq(disk.revision, rev1, 'manifest revision');
  eq(disk.entryName, 'index.html', 'manifest entryName');
  eq(disk.capturedAt, 1234, 'manifest capturedAt');
  eq(disk.fileCount, 3, 'manifest fileCount');
  eq(disk.totalBytes, res.totalBytes, 'manifest totalBytes');
  eq(JSON.stringify(Object.keys(disk).sort()),
    JSON.stringify(['artifactId', 'capturedAt', 'entryName', 'fileCount', 'files', 'revision', 'schemaVersion', 'totalBytes']),
    'manifest v2 顶层字段符合契约');
  eq(disk.files.map((f) => f.path).join(','), 'assets/app.js,assets/copy.txt,index.html', 'manifest files 按 path 排序');
  const expectedByPath = new Map([[p1.rel, p1], [p2.rel, p2], [p3.rel, p3]]);
  for (const f of disk.files) {
    eq(Object.keys(f).sort().join(','), 'path,sha256,size', `manifest file 仅 path/sha256/size (${f.path})`);
    eq(f.sha256, expectedByPath.get(f.path).hash, `manifest sha256 正确 (${f.path})`);
    eq(f.size, expectedByPath.get(f.path).content.length, `manifest size 正确 (${f.path})`);
    const bp = blobPath(t.casRoot, f.sha256);
    ok(existsSync(bp), `默认 CAS 路径已有 blob (${f.path})`);
    eq(sha256(readFileSync(bp)), f.sha256, `CAS blob 内容哈希正确 (${f.path})`);
  }
  eq(store.cas.list().length, 2, '相同内容在 CAS 去重（index.html 与 copy.txt 共用 blob）');

  const ins = store.inspectRevision(id, rev1);
  eq(ins.status, 'ok', 'inspectRevision 正常为 ok');
  ok(!('error' in ins), 'ok 状态不带 error');
  eq(ins.manifest.schemaVersion, 2, 'inspect 返回 manifest');
  eq(Object.keys(ins.manifest.files[0]).sort().join(','), 'path,sha256,size', 'inspect manifest files 可枚举字段仍仅三字段');
  eq(ins.manifest.files[0].hash, ins.manifest.files[0].sha256, '非枚举 hash 别名兼容旧调用');
  eq(ins.manifest.files[0].sha256, disk.files[0].sha256, 'inspect 与磁盘内容一致');

  const entry = store.readEntry(id, rev1);
  ok(entry && entry.buffer.equals(p1.content), 'readEntry 默认入口内容一致');
  eq(entry.path, 'index.html', 'readEntry 返回 path');
  eq(entry.manifest.schemaVersion, 2, 'readEntry 附带 manifest');
  const entry2 = store.readEntry(id, rev1, 'assets/app.js');
  ok(entry2 && entry2.buffer.equals(p2.content), 'readEntry 指定 rel 内容一致');
  const text = store.readTextEntry(id, rev1);
  ok(text && text.text === p1.content.toString('utf8'), 'readTextEntry 内容一致');
  const mview = store.readManifest(id, rev1);
  ok(!!mview, 'readManifest 兼容调用返回 manifest');
  eq(mview.files[0].hash, mview.files[0].sha256, 'readManifest 保留 hash 兼容别名');
  eq(store.listRevisionDirs(id).join(','), rev1, 'listRevisionDirs 列出修订且不读内容');

  // 公开投影/状态字段不泄漏原始字节。
  ok(!JSON.stringify(res).includes('SECRET_BODY_BYTES_123'), 'capture 结果不泄漏原始字节');
  ok(!JSON.stringify(ins).includes('SECRET_BODY_BYTES_123') && !JSON.stringify(ins).includes('console.log'), 'inspect 结果不泄漏原始字节');
  ok(!JSON.stringify(mview).includes('SECRET_BODY_BYTES_123'), 'readManifest JSON 不泄漏原始字节');
  ok(!JSON.stringify(store.listRevisionDirs(id)).includes('SECRET_BODY_BYTES_123'), '列表不泄漏原始字节');
  const pub = publicHistory([{
    revision: rev1, state: 'complete', at: 1234, entryName: 'index.html',
    fileCount: 3, totalBytes: res.totalBytes, reason: null, buffer: p1.content, content: p1.content,
  }]);
  eq(Object.keys(pub[0]).sort().join(','),
    'at,entryName,fileCount,reason,revision,state,totalBytes', 'publicHistory 字段白名单不变');
  ok(!JSON.stringify(pub).includes('SECRET_BODY_BYTES_123'), 'publicHistory 不泄漏原始字节');

  // 第二版：buildHistoryDiff 仍可读取两个 v2 快照并比较。
  const q1 = file('index.html', '<!doctype html><html><body><h1>Beta</h1><p>changed</p></body></html>');
  const q2 = file('assets/app.js', 'console.log("beta");');
  const rev2 = 'rv-00000002';
  const res2 = capture(store, id, rev2, [q1, q2], { at: 2345 });
  eq(res2.state, 'complete', '第二版 capture 完整');
  const diff = buildHistoryDiff({
    artifactId: id,
    from: { revision: rev1, at: 1234, entryName: 'index.html' },
    to: { revision: rev2, at: 2345, entryName: 'index.html' },
    before: store.readManifest(id, rev1),
    after: store.readManifest(id, rev2),
    store,
  });
  ok(diff.ok === true, 'buildHistoryDiff 返回 ok');
  ok(diff.files.changed.some((c) => c.path === 'index.html' && c.status === 'modified'), 'diff 识别入口修改');
  ok(diff.files.changed.some((c) => c.path === 'assets/app.js' && c.status === 'modified'), 'diff 识别资源修改');
  ok(diff.files.changed.some((c) => c.path === 'assets/copy.txt' && c.status === 'removed'), 'diff 识别文件移除');
  ok(diff.text && diff.text.available === true && Array.isArray(diff.text.ops), 'diff 文本仍可用（读取 CAS 入口）');
  eq(store.inspectRevision(id, rev1).status, 'ok', 'diff 后旧快照仍可校验');
});

// ———————————————————— 2. 同内容幂等 / 不同内容 conflict 不覆盖 ————————————————————
section('idempotent-conflict ', () => {
  const t = makeRoot('idem');
  const store = new HistoryStore({ root: t.root, now: () => 777 });
  const id = 'wb-0000aaaa';
  const rev = 'rv-11111111';
  const fA = file('index.html', '<html>A</html>');
  const r1 = capture(store, id, rev, [fA], { at: 111 });
  eq(r1.state, 'complete', '幂等夹具首次 capture');
  const mpath = join(t.root, id, 'revisions', rev, 'manifest.json');
  const mBefore = readFileSync(mpath, 'utf8');
  const casBefore = JSON.stringify(store.cas.list());

  const r2 = capture(store, id, rev, [fA], { at: 9999 });
  eq(r2.state, 'complete', '同内容重复 capture 幂等 complete');
  eq(r2.capturedAt, 111, '幂等返回既有 capturedAt');
  eq(readFileSync(mpath, 'utf8'), mBefore, '幂等不重写 manifest');
  eq(JSON.stringify(store.cas.list()), casBefore, '幂等不新增 CAS 对象');

  const fB = file('index.html', '<html>B DIFFERENT</html>');
  const r3 = capture(store, id, rev, [fB], { at: 500 });
  eq(r3.state, 'incomplete', '不同内容同 revision 返回 incomplete');
  eq(r3.reason, 'revision-conflict', '不同内容同 revision 返回 revision-conflict');
  eq(readFileSync(mpath, 'utf8'), mBefore, '冲突不覆盖既有 manifest');
  ok(store.readEntry(id, rev).buffer.equals(fA.content), '冲突后原有内容仍可读');
  const ins = store.inspectRevision(id, rev);
  eq(ins.status, 'revision-conflict', '冲突被 inspectRevision 报告为 revision-conflict');
  eq(ins.manifest.files[0].sha256, fA.hash, '冲突后 manifest 仍指向原内容');
  ok(!store.cas.list().some((b) => b.sha256 === fB.hash), '冲突请求未写入新内容 CAS blob');
  const rec = store.reconcile();
  ok(rec.conflicts.some((c) => c.artifactId === id && c.revision === rev), 'reconcile 报告冲突');
  ok(rec.conflictCount >= 1, 'reconcile conflictCount 准确');
  eq(store.inspectRevision(id, rev).status, 'revision-conflict', 'reconcile 不自动修复冲突');
  ok(!JSON.stringify(rec).includes(t.dir), 'reconcile 报告不泄漏绝对路径');

  // 冲突标记不改变“同内容”幂等语义之外的不覆盖保证：再次请求原内容应 complete，且不重写 manifest。
  const r4 = capture(store, id, rev, [fA], { at: 100 });
  eq(r4.state, 'complete', '冲突后再次请求既有内容仍幂等 complete');
  eq(readFileSync(mpath, 'utf8'), mBefore, '冲突后幂等请求不重写 manifest');
  eq(store.inspectRevision(id, rev).status, 'revision-conflict', '既有冲突标记保留直至修订被删除');
});

// ———————————————————— 3. CAS 缺 blob → missing-blob；blob 篡改 → corrupt ————————————————————
section('missing-corrupt-blob ', () => {
  const t = makeRoot('blobs');
  const store = new HistoryStore({ root: t.root, now: () => 1 });
  const id = 'wb-1234beef';
  const rev1 = 'rv-aaaaaaaa';
  const f1 = file('index.html', '<html>MISSING_TARGET</html>');
  const f2 = file('app.js', 'console.log("APP_OK");');
  eq(capture(store, id, rev1, [f1, f2], { at: 10 }).state, 'complete', '缺块夹具 capture');
  const m1 = store.readManifest(id, rev1);
  const indexHash = m1.files.find((f) => f.path === 'index.html').sha256;
  unlinkSync(blobPath(t.casRoot, indexHash));
  const insMissing = store.inspectRevision(id, rev1);
  eq(insMissing.status, 'missing-blob', 'CAS 缺 blob → missing-blob');
  eq(insMissing.error, 'blob-missing', 'missing-blob 带 error 分类');
  ok(!!insMissing.manifest, 'missing-blob 仍返回 manifest 供报告');
  eq(store.readEntry(id, rev1), null, '缺块 readEntry 返回 null，不伪装空文件');
  eq(store.readTextEntry(id, rev1), null, '缺块 readTextEntry 返回 null');
  ok(!!store.readManifest(id, rev1), 'readManifest 兼容语义仍返回 schema 合法 manifest（缺块由 inspect/readEntry 报告）');
  ok(store.readEntry(id, rev1, 'app.js'), '未缺失的其他文件仍按需可读');

  const rev2 = 'rv-bbbbbbbb';
  const g = file('index.html', '<html>TAMPER_TARGET</html>');
  eq(capture(store, id, rev2, [g], { at: 20 }).state, 'complete', '篡改夹具 capture');
  const m2 = store.readManifest(id, rev2);
  const h2 = m2.files[0].sha256;
  const bp2 = blobPath(t.casRoot, h2);
  const orig = readFileSync(bp2);
  const tampered = Buffer.from(orig);
  tampered[0] ^= 0x01;
  writeFileSync(bp2, tampered);
  const insCorrupt = store.inspectRevision(id, rev2);
  eq(insCorrupt.status, 'corrupt', 'CAS blob 篡改 → corrupt');
  eq(insCorrupt.error, 'blob-corrupt', 'corrupt 带 error 分类');
  ok(!!insCorrupt.manifest, 'corrupt 仍返回 manifest 供报告');
  eq(store.readEntry(id, rev2), null, '损坏 blob readEntry 返回 null');
  // 缺块优先还是损坏优先：同一快照出现损坏时保持 corrupt（更严重者优先）。
  const rev3 = 'rv-bbbbbbbc';
  const h3 = file('index.html', '<html>BOTH</html>');
  const extra = file('x.txt', 'extra');
  eq(capture(store, id, rev3, [h3, extra], { at: 30 }).state, 'complete', '混合夹具 capture');
  const m3 = store.readManifest(id, rev3);
  const idx3 = m3.files.find((f) => f.path === 'index.html').sha256;
  const ext3 = m3.files.find((f) => f.path === 'x.txt').sha256;
  unlinkSync(blobPath(t.casRoot, idx3));
  const b3 = blobPath(t.casRoot, ext3);
  const t3 = Buffer.from(readFileSync(b3));
  t3[0] ^= 0x01;
  writeFileSync(b3, t3);
  eq(store.inspectRevision(id, rev3).status, 'corrupt', '同时缺块与篡改时报告 corrupt');
});

// ———————————————————— 4. manifest 损坏 → corrupt；无 manifest → not-captured ————————————————————
section('manifest-corrupt ', () => {
  const t = makeRoot('manifest');
  const store = new HistoryStore({ root: t.root, now: () => 2 });
  const id = 'wb-1234cafe';
  const rev = 'rv-cccccccc';
  eq(capture(store, id, rev, [file('index.html', '<html>MANIFEST</html>')], { at: 1 }).state, 'complete', 'manifest 损坏夹具 capture');
  const mpath = join(t.root, id, 'revisions', rev, 'manifest.json');

  writeFileSync(mpath, '{not json');
  const ins = store.inspectRevision(id, rev);
  eq(ins.status, 'corrupt', 'manifest JSON 损坏 → corrupt');
  eq(ins.error, 'manifest-unreadable', '损坏 manifest error 分类');
  ok(!('manifest' in ins), '无法解析的 manifest 不返回伪造 manifest');
  eq(store.readManifest(id, rev), null, '损坏 manifest readManifest 返回 null');
  eq(store.readEntry(id, rev), null, '损坏 manifest readEntry 返回 null');
  eq(store.readTextEntry(id, rev), null, '损坏 manifest readTextEntry 返回 null');
  eq(store.legacyStats().total, 0, '无内嵌 blob 的损坏 v2 manifest 不计入旧布局');

  const rev2 = 'rv-cccccccd';
  eq(capture(store, id, rev2, [file('index.html', '<html>TOTALS</html>')], { at: 2 }).state, 'complete', 'manifest 字段篡改夹具 capture');
  const mp2 = join(t.root, id, 'revisions', rev2, 'manifest.json');
  const m2 = readJson(mp2);
  m2.totalBytes += 1;
  writeFileSync(mp2, JSON.stringify(m2));
  const ins2 = store.inspectRevision(id, rev2);
  eq(ins2.status, 'corrupt', 'manifest totalBytes 不一致 → corrupt');
  eq(ins2.error, 'manifest-invalid', 'schema/字段校验失败分类');

  const rev3 = 'rv-ccccccce';
  eq(capture(store, id, rev3, [file('index.html', '<html>SCHEMA</html>')], { at: 3 }).state, 'complete', 'manifest schema 夹具 capture');
  const mp3 = join(t.root, id, 'revisions', rev3, 'manifest.json');
  const m3 = readJson(mp3);
  m3.schemaVersion = 3;
  writeFileSync(mp3, JSON.stringify(m3));
  eq(store.inspectRevision(id, rev3).status, 'corrupt', '未知 manifest schemaVersion → corrupt');

  eq(store.inspectRevision(id, 'rv-dddddddd').status, 'not-captured', '不存在的 revision → not-captured');
  eq(store.readManifest(id, 'rv-dddddddd'), null, '不存在的 revision readManifest=null');
  eq(store.inspectRevision('bad-id', rev).status, 'not-captured', '非法 artifactId → not-captured');
  eq(capture(store, 'bad-id', 'rv-eeeeeeee', [file('index.html', 'x')]).state, 'incomplete', '非法 artifactId capture 拒绝');
  eq(capture(store, id, 'bad-rev', [file('index.html', 'x')]).state, 'incomplete', '非法 revision capture 拒绝');

  // 空目录/半成品：无 manifest → not-captured；reconcile 报告但不删除。
  const rev4 = 'rv-cccccccf';
  const partialDir = join(t.root, id, 'revisions', rev4);
  mkdirSync(partialDir, { recursive: true });
  writeFileSync(join(partialDir, 'manifest.json.dead.tmp'), 'partial');
  eq(store.inspectRevision(id, rev4).status, 'not-captured', '无 manifest 的目录 → not-captured');
  const rec = store.reconcile();
  ok(rec.incomplete.some((x) => x.artifactId === id && x.revision === rev4), 'reconcile 报告无 manifest 半成品');
  ok(existsSync(partialDir), 'reconcile 不删除修订目录/不自动修复半成品');
});

// ———————————————————— 5. 旧布局 v1 夹具 + 混合布局 + legacyStats ————————————————————
function writeLegacy(root, id, rev, files, { entryName = 'index.html', capturedAt = 100, manifestOverride } = {}) {
  const dir = join(root, id, 'revisions', rev);
  mkdirSync(dir, { recursive: true });
  const manifestFiles = files.map((f) => ({ path: f.rel, hash: f.hash, size: f.content.length }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const totalBytes = manifestFiles.reduce((sum, f) => sum + f.size, 0);
  const manifest = manifestOverride || {
    schemaVersion: 1, artifactId: id, revision: rev, entryName, capturedAt,
    files: manifestFiles, fileCount: manifestFiles.length, totalBytes,
  };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
  const seen = new Set();
  for (const f of files) {
    if (seen.has(f.hash)) continue;
    seen.add(f.hash);
    writeFileSync(join(dir, f.hash), f.content);
  }
  return { dir, manifestFiles, totalBytes };
}

section('legacy-mixed ', () => {
  const t = makeRoot('legacy');
  const idOk = 'wb-0000ab01';
  const store = new HistoryStore({ root: t.root, now: () => 3000 });
  const lIndex = file('index.html', '<!doctype html><html><body><h1>Legacy 旧版</h1></body></html>');
  const lApp = file('assets/app.js', 'console.log("legacy");');
  const legacyRevOk = 'rv-0000a001';
  writeLegacy(t.root, idOk, legacyRevOk, [lIndex, lApp], { capturedAt: 100 });

  const insLegacy = store.inspectRevision(idOk, legacyRevOk);
  eq(insLegacy.status, 'ok', '旧布局 v1 快照 inspect 为 ok');
  eq(insLegacy.manifest.schemaVersion, 1, '旧布局 manifest schemaVersion=1');
  ok(store.readEntry(idOk, legacyRevOk).buffer.equals(lIndex.content), '旧布局 v1 readEntry 返回相同内容');
  eq(store.readTextEntry(idOk, legacyRevOk).text, lIndex.content.toString('utf8'), '旧布局 v1 readTextEntry 返回相同文本');
  const legacyApp = store.readEntry(idOk, legacyRevOk, 'assets/app.js');
  ok(legacyApp && legacyApp.buffer.equals(lApp.content), '旧布局 v1 指定资源内容一致');
  const lm = store.readManifest(idOk, legacyRevOk);
  ok(!!lm && lm.files[0].hash === lm.files[0].sha256, '旧布局 v1 readManifest 兼容 hash 且提供 sha256 别名');
  eq(Object.keys(lm.files[0]).sort().join(','), 'hash,path,size', '旧布局 v1 manifest files 原字段保持');
  eq(JSON.stringify(store.listRevisionDirs(idOk)), JSON.stringify([legacyRevOk]), '旧布局 revision 列表可读');

  // 同 artifact 混合：新捕获走 v2/CAS，与旧 v1 共存。
  const newRev = 'rv-0000a002';
  const newEntry = file('index.html', '<html>New v2 mixed</html>');
  const capNew = capture(store, idOk, newRev, [newEntry], { at: 2000 });
  eq(capNew.state, 'complete', '混合布局中新捕获成功');
  eq(store.inspectRevision(idOk, newRev).status, 'ok', '混合布局中新快照 ok');
  eq(store.inspectRevision(idOk, legacyRevOk).status, 'ok', '混合布局中旧快照仍 ok');
  ok(existsSync(join(t.root, idOk, 'revisions', legacyRevOk, lIndex.hash)), '旧布局内嵌 blob 未被删除/换算');
  ok(readJson(join(t.root, idOk, 'revisions', legacyRevOk, 'manifest.json')).schemaVersion === 1, '旧布局 manifest 未被换算/改写');
  const dirs = store.listRevisionDirs(idOk).sort();
  eq(dirs.join(','), [legacyRevOk, newRev].sort().join(','), '混合布局 listRevisionDirs 同时包含新旧修订');

  // 另一 artifact 中的旧布局损坏/缺失夹具。
  const idBad = 'wb-0000ab02';
  const cBlobRev = 'rv-0000b001';
  const cBlob = writeLegacy(t.root, idBad, cBlobRev, [file('index.html', '<html>legacy tampered blob</html>')]);
  const cBlobPath = join(cBlob.dir, cBlob.manifestFiles[0].hash);
  const cBlobBytes = Buffer.from(readFileSync(cBlobPath));
  cBlobBytes[0] ^= 0x01;
  writeFileSync(cBlobPath, cBlobBytes);

  const missRev = 'rv-0000b002';
  const cMiss = writeLegacy(t.root, idBad, missRev, [file('index.html', '<html>legacy missing</html>')]);
  unlinkSync(join(cMiss.dir, cMiss.manifestFiles[0].hash));

  const brokenRev = 'rv-0000b003';
  const cBroken = writeLegacy(t.root, idBad, brokenRev, [file('index.html', '<html>legacy broken json</html>')]);
  writeFileSync(join(cBroken.dir, 'manifest.json'), '{broken json');

  const invalidRev = 'rv-0000b004';
  const cInvalid = writeLegacy(t.root, idBad, invalidRev, [file('index.html', '<html>legacy invalid fields</html>')]);
  const invM = readJson(join(cInvalid.dir, 'manifest.json'));
  invM.totalBytes += 5;
  writeFileSync(join(cInvalid.dir, 'manifest.json'), JSON.stringify(invM));

  const noManifestRev = 'rv-0000b005';
  const noManifestDir = join(t.root, idBad, 'revisions', noManifestRev);
  mkdirSync(noManifestDir, { recursive: true });
  writeFileSync(join(noManifestDir, sha256(Buffer.from('orphan blob'))), Buffer.from('orphan blob'));

  // 同一 artifact 也放一个 v2 修订，legacyStats 不应计入。
  eq(capture(store, idBad, 'rv-0000b006', [file('index.html', '<html>v2 beside legacy</html>')], { at: 2500 }).state,
    'complete', '损坏旧布局旁的新 v2 捕获成功');

  eq(store.inspectRevision(idBad, cBlobRev).status, 'corrupt', '旧布局内嵌 blob 篡改 → corrupt');
  eq(store.inspectRevision(idBad, missRev).status, 'missing-blob', '旧布局内嵌 blob 缺失 → missing-blob');
  eq(store.inspectRevision(idBad, brokenRev).status, 'corrupt', '旧布局 manifest 破坏但存在内嵌 blob → corrupt');
  eq(store.inspectRevision(idBad, invalidRev).status, 'corrupt', '旧布局 manifest 字段非法 → corrupt');
  eq(store.inspectRevision(idBad, noManifestRev).status, 'not-captured', '旧布局无 manifest 目录 → not-captured');

  const stats = store.legacyStats();
  eq(stats.total, 6, 'legacyStats.total 统计旧布局目录（含 1 正常 + 5 损坏/缺失；不含 v2）');
  eq(stats.ok, 1, 'legacyStats.ok 准确');
  eq(stats.corrupt, 4, 'legacyStats.corrupt 准确');
  eq(stats.missing, 1, 'legacyStats.missing 准确');
  eq(stats.damaged, 5, 'legacyStats.damaged = corrupt + missing');

  // 旧布局同内容 capture 幂等（不换算、不覆盖）。
  const legacyManifestBefore = readFileSync(join(t.root, idOk, 'revisions', legacyRevOk, 'manifest.json'), 'utf8');
  const sameLegacy = capture(store, idOk, legacyRevOk, [lIndex, lApp], { at: 999 });
  eq(sameLegacy.state, 'complete', '旧布局同内容 capture 幂等 complete');
  eq(sameLegacy.capturedAt, 100, '旧布局幂等返回既有 capturedAt');
  eq(readFileSync(join(t.root, idOk, 'revisions', legacyRevOk, 'manifest.json'), 'utf8'), legacyManifestBefore,
    '旧布局同内容幂等不改写（不换算 v1→v2）');

  // 旧布局不同内容 capture 冲突，不覆盖旧 manifest/内嵌 blob。
  const diffLegacy = capture(store, idOk, legacyRevOk, [file('index.html', '<html>DIFF</html>')], { at: 1000 });
  eq(diffLegacy.state, 'incomplete', '旧布局不同内容 capture 拒绝');
  eq(diffLegacy.reason, 'revision-conflict', '旧布局冲突返回 revision-conflict');
  eq(readFileSync(join(t.root, idOk, 'revisions', legacyRevOk, 'manifest.json'), 'utf8'), legacyManifestBefore,
    '旧布局冲突不覆盖 manifest');
  ok(existsSync(join(t.root, idOk, 'revisions', legacyRevOk, lIndex.hash)), '旧布局冲突不删除内嵌 blob');
  eq(store.inspectRevision(idOk, legacyRevOk).status, 'revision-conflict', '旧布局冲突可由 inspect 报告');
  eq(store.readEntry(idOk, legacyRevOk).buffer.toString('utf8'), lIndex.content.toString('utf8'), '旧布局冲突后原内容仍可读');
  const statsAfter = store.legacyStats();
  eq(statsAfter.total, 6, '旧布局统计不因冲突标记变化');
  eq(statsAfter.ok, 1, '旧布局统计 ok 仍准确（不把冲突当损坏/修复）');
});

// ———————————————————— 6. 发布失败 hook 注入：不可见 + 可续跑/幂等 ————————————————————
section('publish-failure ', () => {
  const t = makeRoot('fail');
  const id = 'wb-0000f001';
  const hookNames = ['beforeCasRename', 'beforeManifestRename', 'afterManifestRename', 'beforeRevisionRename'];
  for (let i = 0; i < hookNames.length; i += 1) {
    const hookName = hookNames[i];
    let armed = true;
    const hooks = { [hookName]() { if (armed) throw new Error(`injected ${hookName}`); } };
    const store = new HistoryStore({ root: t.root, now: () => 1000 + i, hooks });
    const rev = `rv-${(0x10000000 + i).toString(16).padStart(8, '0')}`;
    const content = file('index.html', `<html>hook ${hookName}</html>`);
    const failed = capture(store, id, rev, [content], { at: 100 + i });
    eq(failed.state, 'incomplete', `${hookName}: 发布失败返回 incomplete`);
    eq(failed.reason, 'write-failed', `${hookName}: 发布失败 reason=write-failed`);
    eq(store.inspectRevision(id, rev).status, 'not-captured', `${hookName}: 失败后 revision 不可见`);
    ok(!existsSync(join(t.root, id, 'revisions', rev)), `${hookName}: 失败后 revision 目录不存在`);
    const tmpDir = join(t.root, id, 'tmp');
    ok(!existsSync(tmpDir) || readdirSync(tmpDir).length === 0, `${hookName}: 失败后 staging 不残留`);

    armed = false;
    const retry = capture(store, id, rev, [content], { at: 100 + i });
    eq(retry.state, 'complete', `${hookName}: 重试 capture 成功`);
    eq(store.inspectRevision(id, rev).status, 'ok', `${hookName}: 重试后 revision 可见且校验通过`);
    eq(store.readEntry(id, rev).buffer.toString('utf8'), content.content.toString('utf8'), `${hookName}: 重试后内容可读`);

    const mpath = join(t.root, id, 'revisions', rev, 'manifest.json');
    const mBefore = readFileSync(mpath, 'utf8');
    const again = capture(store, id, rev, [content], { at: 1 });
    eq(again.state, 'complete', `${hookName}: 成功后再次捕获幂等`);
    eq(readFileSync(mpath, 'utf8'), mBefore, `${hookName}: 成功后幂等不重写 manifest`);
  }
});

// ———————————————————— 7. 删除崩溃 / trash 清理 / reconcile 幂等 ————————————————————
section('delete-reconcile ', () => {
  const t = makeRoot('delete');
  const id = 'wb-0000d001';
  let crashTrash = true;
  const store = new HistoryStore({
    root: t.root, now: () => 5000,
    hooks: { beforeTrashRemove() { if (crashTrash) throw new Error('crash before trash remove'); } },
  });
  const rev1 = 'rv-20000001';
  const rev2 = 'rv-20000002';
  eq(capture(store, id, rev1, [file('index.html', '<html>delete me</html>')], { at: 1 }).state, 'complete', '删除夹具 rev1');
  eq(capture(store, id, rev2, [file('index.html', '<html>keep me</html>')], { at: 2 }).state, 'complete', '删除夹具 rev2');

  store.removeRevision(id, rev1);
  eq(store.inspectRevision(id, rev1).status, 'not-captured', '删除中断后 revision 不可见');
  ok(!existsSync(join(t.root, id, 'revisions', rev1)), '删除 rename 后 revisions 下目录已移除');
  const trashDir = join(t.root, '.trash');
  ok(existsSync(trashDir) && readdirSync(trashDir).length === 1, '删除中断留下 .trash 残留');
  eq(store.readEntry(id, rev1), null, 'trash 中的修订不再可读');
  eq(store.inspectRevision(id, rev2).status, 'ok', '删除单个修订不影响其他修订');
  ok(store.readEntry(id, rev2).buffer.toString('utf8') === '<html>keep me</html>', '其他修订内容仍可读');

  const cleanStore = new HistoryStore({ root: t.root, now: () => 6000 });
  const rec = cleanStore.reconcile();
  eq(rec.ok, true, 'reconcile 返回 ok');
  eq(rec.cleaned.trash, 1, 'reconcile 清理 .trash 残留数准确');
  eq(readdirSync(trashDir).length, 0, 'reconcile 后 .trash 为空');
  eq(cleanStore.inspectRevision(id, rev1).status, 'not-captured', 'reconcile 清理 trash 不恢复修订');
  ok(cleanStore.readEntry(id, rev2).buffer.toString('utf8') === '<html>keep me</html>', 'reconcile 后保留修订可读');
  const recAgain = cleanStore.reconcile();
  eq(recAgain.ok, true, 'reconcile 幂等 ok');
  eq(recAgain.cleaned.trash, 0, '再次 reconcile 无 trash 可清');

  // rename 前中断：revision 仍在原位且完整可读。
  const rev3 = 'rv-20000003';
  eq(capture(cleanStore, id, rev3, [file('index.html', '<html>keep on crash</html>')], { at: 3 }).state, 'complete', '删除前中断夹具 rev3');
  let failRename = true;
  const store3 = new HistoryStore({
    root: t.root, now: () => 7000,
    hooks: { beforeRemoveRename() { if (failRename) throw new Error('crash before rename'); } },
  });
  store3.removeRevision(id, rev3);
  eq(store3.inspectRevision(id, rev3).status, 'ok', 'rename 前中断：revision 仍可见完整');
  ok(store3.readEntry(id, rev3).buffer.toString('utf8') === '<html>keep on crash</html>', 'rename 前中断：内容仍可读');
  store3.reconcile();
  eq(store3.inspectRevision(id, rev3).status, 'ok', 'reconcile 不删除仍可见的修订');

  // 解除注入后正常删除，trash 同步清空。
  failRename = false;
  store3.removeRevision(id, rev3);
  eq(store3.inspectRevision(id, rev3).status, 'not-captured', '解除注入后正常删除完成');
  eq(readdirSync(trashDir).length, 0, '正常删除后 .trash 不留残留');

  // reconcile 清理 tmp 半成品（如历史旧代码中断残留）。
  const tmpDir = join(t.root, id, 'tmp', 'cap-dead');
  mkdirSync(tmpDir, { recursive: true });
  writeFileSync(join(tmpDir, 'manifest.json.tmp'), 'partial');
  const rec4 = store3.reconcile();
  eq(rec4.cleaned.tmp, 1, 'reconcile 清理 artifact/tmp 半成品');
  ok(!existsSync(join(t.root, id, 'tmp')), 'reconcile 后 tmp 目录移除');

  // removeArtifact 中断：artifact 目录不可见，残留 trash 由 reconcile 清理。
  const id2 = 'wb-0000d002';
  let crashArtifactTrash = true;
  const storeArt = new HistoryStore({
    root: t.root, now: () => 8000,
    hooks: { beforeTrashRemove() { if (crashArtifactTrash) throw new Error('crash artifact trash'); } },
  });
  eq(capture(storeArt, id2, 'rv-30000001', [file('index.html', '<html>artifact</html>')], { at: 1 }).state, 'complete', 'artifact 删除夹具');
  storeArt.removeArtifact(id2);
  ok(!existsSync(join(t.root, id2)), 'removeArtifact rename 后 artifact 目录不可见');
  ok(readdirSync(trashDir).length >= 1, 'removeArtifact 中断留下 trash 残留');
  const rec5 = cleanStore.reconcile();
  ok(rec5.cleaned.trash >= 1, 'reconcile 清理 artifact trash 残留');
  eq(readdirSync(trashDir).length, 0, 'artifact trash 清理后为空');
  eq(cleanStore.inspectRevision(id2, 'rv-30000001').status, 'not-captured', 'artifact 删除后其修订不可见');
});

// ———————————————————— 8. 构造选项：cas/casRoot/maxSnapshotBytes 与策略/路径安全 ————————————————————
section('options-policy ', () => {
  const t = makeRoot('options');
  // casRoot 选项
  const customCas = join(t.dir, 'custom-cas');
  const sCustom = new HistoryStore({ root: join(t.dir, 'historyA'), casRoot: customCas, now: () => 8000 });
  const hA = file('index.html', '<html>custom cas root</html>');
  eq(capture(sCustom, 'wb-0000e001', 'rv-50000001', [hA], { at: 1 }).state, 'complete', 'casRoot 选项 capture 成功');
  ok(existsSync(blobPath(customCas, hA.hash)), 'casRoot blob 写入指定目录');
  ok(!existsSync(join(t.dir, 'blobs', 'sha256')), '未使用的默认 CAS 路径不被创建');
  eq(sCustom.inspectRevision('wb-0000e001', 'rv-50000001').status, 'ok', 'casRoot 选项 inspect ok');

  // 注入 CasStore 实例
  const injectedRoot = join(t.dir, 'injected-cas');
  const injected = new CasStore({ root: injectedRoot, hooks: {} });
  const sInj = new HistoryStore({ root: join(t.dir, 'historyB'), cas: injected, now: () => 8100 });
  const hB = file('index.html', '<html>injected cas</html>');
  eq(capture(sInj, 'wb-0000e002', 'rv-50000002', [hB], { at: 1 }).state, 'complete', '注入 CasStore capture 成功');
  ok(existsSync(blobPath(injectedRoot, hB.hash)), '注入 CasStore 被复用（blob 落在其 root）');
  eq(injected.list().length, 1, '注入 CasStore 中对象数正确');
  eq(sInj.inspectRevision('wb-0000e002', 'rv-50000002').status, 'ok', '注入 CasStore inspect ok');
  ok(sInj.cas === injected, 'store.cas 返回注入实例');

  // maxSnapshotBytes 选项
  const sLimit = new HistoryStore({ root: join(t.dir, 'historyC'), maxSnapshotBytes: 32, now: () => 8200 });
  const tooBig = file('index.html', 'x'.repeat(33));
  const rBig = capture(sLimit, 'wb-0000c001', 'rv-50000003', [tooBig], { at: 1 });
  eq(rBig.state, 'incomplete', '超过 maxSnapshotBytes 不捕获');
  eq(rBig.reason, 'too-large', '超过 maxSnapshotBytes reason=too-large');
  ok(!existsSync(join(t.dir, 'historyC', 'wb-0000c001', 'revisions', 'rv-50000003')), 'too-large 不发布 revision');
  const exact = file('index.html', 'y'.repeat(32));
  eq(capture(sLimit, 'wb-0000c001', 'rv-50000004', [exact], { at: 1 }).state, 'complete', '恰好等于 maxSnapshotBytes 允许');
  const rTooLargeExact = capture(sLimit, 'wb-0000c001', 'rv-50000005', [file('index.html', 'z'.repeat(33)), file('a.txt', '')], { at: 1 });
  eq(rTooLargeExact.reason, 'too-large', '多文件总字节超上限 too-large');
  const sOver = new HistoryStore({ root: join(t.dir, 'historyC2'), maxSnapshotBytes: 8 * 1024 * 1024, now: () => 8250 });
  const over = capture(sOver, 'wb-0000c003', 'rv-5000000c', [file('index.html', 'q'.repeat(HISTORY_POLICY.maxSnapshotBytes + 1))], { at: 1 });
  eq(over.state, 'incomplete', '构造参数无法放大冻结的 4 MiB 快照上限');
  eq(over.reason, 'too-large', '放大上限请求仍按契约 4 MiB 拒绝');

  // 默认 200 文件策略不变
  const manyFiles = Array.from({ length: 201 }, (_, i) => file(`f${i}.txt`, String(i)));
  const sMany = new HistoryStore({ root: join(t.dir, 'historyD'), now: () => 8300 });
  const rMany = capture(sMany, 'wb-0000c002', 'rv-50000006', manyFiles, { entryName: 'f0.txt', at: 1 });
  eq(rMany.state, 'incomplete', '超过 200 文件不捕获');
  eq(rMany.reason, 'too-many-files', '超过 200 文件 reason=too-many-files');
  ok(!existsSync(join(t.dir, 'historyD', 'wb-0000c002', 'revisions', 'rv-50000006')), 'too-many-files 不发布 revision');

  // HISTORY_POLICY 默认值不变
  eq(HISTORY_POLICY.maxSnapshotBytes, 4 * 1024 * 1024, 'HISTORY_POLICY.maxSnapshotBytes 保持 4 MiB');
  eq(HISTORY_POLICY.maxFiles, 200, 'HISTORY_POLICY.maxFiles 保持 200');
  eq(HISTORY_POLICY.maxRevisions, 20, 'HISTORY_POLICY.maxRevisions 保持 20');
  eq(HISTORY_POLICY.retentionDays, 30, 'HISTORY_POLICY.retentionDays 保持 30');

  // 路径/入口安全
  const sBad = new HistoryStore({ root: join(t.dir, 'historyE'), now: () => 8400 });
  eq(capture(sBad, 'wb-0000e003', 'rv-50000007', [file('../evil.html', 'x')]).state, 'incomplete', '非法相对路径 capture 拒绝');
  eq(capture(sBad, 'wb-0000e003', 'rv-50000008', [file('index.html', 'x')], { entryName: 'other.html' }).state,
    'incomplete', '入口不在文件列表 capture 拒绝');
  eq(capture(sBad, 'wb-0000e003', 'rv-50000009', [file('index.html', 'x')], { entryName: '../evil.html' }).state,
    'incomplete', '非法入口路径 capture 拒绝');
  eq(isSafeSnapshotRel('a/../b'), false, 'isSafeSnapshotRel 拒绝 ..');
  eq(isSafeSnapshotRel('/abs'), false, 'isSafeSnapshotRel 拒绝绝对路径');
  eq(isSafeSnapshotRel('.hidden/a'), false, 'isSafeSnapshotRel 拒绝隐藏段');
  eq(isSafeSnapshotRel('a//b'), false, 'isSafeSnapshotRel 拒绝空段');
  eq(isSafeSnapshotRel('a\\b'), false, 'isSafeSnapshotRel 拒绝反斜杠');

  // 相同内容幂等后 CAS blob 不重复
  const sDedup = new HistoryStore({ root: join(t.dir, 'historyF'), now: () => 8500 });
  const hD = file('index.html', '<html>dedup</html>');
  eq(capture(sDedup, 'wb-0000e004', 'rv-5000000a', [hD], { at: 1 }).state, 'complete', '去重夹具 rev1');
  const dedupCountAfterFirst = sDedup.cas.list().length;
  eq(capture(sDedup, 'wb-0000e004', 'rv-5000000b', [hD], { at: 2 }).state, 'complete', '去重夹具 rev2');
  eq(sDedup.cas.list().length, dedupCountAfterFirst, '不同 revision 相同内容不新增 CAS blob（共用同一对象）');
  ok(existsSync(blobPath(sDedup.casRoot, hD.hash)), '去重内容对应 blob 存在');
});

// ———————————————————— 汇总 ————————————————————
try { rmSync(base, { recursive: true, force: true }); } catch { /* 临时目录清理失败忽略 */ }
console.log(`${pass} pass / ${fail} fail`);
if (fail > 0) {
  console.log('Failures:');
  for (const f of failures) console.log(' -', f);
  process.exitCode = 1;
}
