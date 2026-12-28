#!/usr/bin/env node
// R2b W3-4 自测：CAS 历史 GC（标记-清扫、宽限期、根集合保护、fail-closed、审计脱敏）。
// 全部使用临时目录，不触碰真实 $DSH_HOME。通过时打印 "N pass / 0 fail"，失败非零退出。

import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync,
  symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HistoryStore, collectGarbage } from './lib/m4-history.js';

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
function readJson(p) { return JSON.parse(readFileSync(p, 'utf8')); }

const NOW = 1_700_000_000_000;
const GRACE = 60_000;
const OLD = NOW - GRACE - 60_000;
const YOUNG = NOW - GRACE + 60_000;

const base = mkdtempSync(join(tmpdir(), 'dsh-r2b-gc-'));
let seq = 0;
function makeRoot(name) {
  const dir = join(base, `${seq}-${name}`);
  seq += 1;
  const historyRoot = join(dir, 'history');
  const casRoot = join(dir, 'blobs', 'sha256');
  mkdirSync(historyRoot, { recursive: true });
  mkdirSync(casRoot, { recursive: true });
  return { dir, historyRoot, casRoot };
}
function section(name, fn) {
  try { fn(); } catch (err) {
    ok(false, `${name}: 未捕获异常 ${err && err.message ? err.message : String(err)}`);
  }
}
function blobPath(casRoot, hash) { return join(casRoot, hash.slice(0, 2), hash); }
function writeCasBlob(casRoot, text, mtimeMs) {
  const buf = Buffer.from(text, 'utf8');
  const hash = sha256(buf);
  const dir = join(casRoot, hash.slice(0, 2));
  mkdirSync(dir, { recursive: true });
  const path = join(dir, hash);
  writeFileSync(path, buf);
  if (mtimeMs !== undefined) utimesSync(path, new Date(mtimeMs), new Date(mtimeMs));
  return { hash, size: buf.length, path, buf };
}
function workbenchRecord(before) {
  return { id: 'wb-0000abcd', writeback: { schemaVersion: 2, last: { status: 'applied', before } } };
}
function v2Fixtures(t, { artifactId, revision, files }) {
  const store = new HistoryStore({ root: t.historyRoot, casRoot: t.casRoot, now: () => NOW });
  const items = files.map((text) => {
    const content = Buffer.from(text, 'utf8');
    return { rel: 'index.html', content, hash: sha256(content) };
  });
  const res = store.capture({
    artifactId, revision, entryName: 'index.html', at: NOW, files: items,
  });
  return { store, res, items };
}
function writeLegacyV1(historyRoot, id, rev, text) {
  const buf = Buffer.from(text, 'utf8');
  const hash = sha256(buf);
  const dir = join(historyRoot, id, 'revisions', rev);
  mkdirSync(dir, { recursive: true });
  const manifest = {
    schemaVersion: 1, artifactId: id, revision: rev, entryName: 'index.html', capturedAt: 100,
    files: [{ path: 'index.html', hash, size: buf.length }], fileCount: 1, totalBytes: buf.length,
  };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
  writeFileSync(join(dir, hash), buf);
  return { dir, hash, buf };
}

// ———————————————————— 1. 当前 workbench before 引用保留（数组/Map/manager 兼容） ————————————————————
section('workbench-before ', () => {
  // 数组形式
  {
    const t = makeRoot('wb-array');
    const b = writeCasBlob(t.casRoot, 'workbench before array', OLD);
    const wk = [
      { id: 'wb-1', writeback: { schemaVersion: 2, last: { status: 'applied', before: { sha256: b.hash, size: b.size } } } },
      { id: 'wb-2', writeback: { schemaVersion: 1, last: { status: 'applied', beforeBytes: 'eA==' } } },
      { id: 'wb-3' },
      null,
    ];
    const gc = collectGarbage({
      historyRoot: t.historyRoot, casRoot: t.casRoot, workbenches: wk, graceMs: GRACE, now: NOW,
    });
    ok(gc.ok === true, 'workbench 数组：GC ok');
    eq(gc.deleted, 0, 'workbench before 引用不被删除');
    eq(gc.referenced, 1, 'workbench before 计入 referenced');
    ok(existsSync(b.path), 'workbench before 对应 blob 仍在');
    eq(gc.scanned, 1, 'workbench 夹具 scanned');
    eq(gc.manifestCount, 0, '无历史 manifest');
    eq(gc.skippedV1, 0, '无 v1 manifest');
    ok(Array.isArray(gc.errors) && gc.errors.length === 0, '成功时 errors 为空数组');
    eq(gc.aborted, false, '成功时 aborted=false');
  }
  // Map 形式（id -> wb）
  {
    const t = makeRoot('wb-map');
    const b = writeCasBlob(t.casRoot, 'workbench before map', OLD);
    const wk = new Map([['wb-0000abcd', workbenchRecord({ sha256: b.hash, size: b.size })]]);
    const gc = collectGarbage({
      historyRoot: t.historyRoot, casRoot: t.casRoot, workbenches: wk, graceMs: GRACE, now: NOW,
    });
    eq(gc.referenced, 1, 'workbench Map 形式保留 before');
    ok(existsSync(b.path), 'workbench Map 形式 blob 仍在');
  }
  // manager 的 workbenches Map 也可兼容
  {
    const t = makeRoot('wb-manager');
    const b = writeCasBlob(t.casRoot, 'workbench before manager', OLD);
    const manager = { _workbenches: new Map([['wb-0000abcd', workbenchRecord({ sha256: b.hash, size: b.size })]]), workbenches: new Map() };
    const gc = collectGarbage({
      historyRoot: t.historyRoot, casRoot: t.casRoot, workbenches: manager, graceMs: GRACE, now: NOW,
    });
    eq(gc.referenced, 1, 'manager 的 _workbenches Map 兼容');
    ok(existsSync(b.path), 'manager Map 中 before blob 仍在');
  }
  // [id, wb] 条目迭代形式
  {
    const t = makeRoot('wb-entries');
    const b = writeCasBlob(t.casRoot, 'workbench before entries', OLD);
    const entries = [[
      'wb-0000abcd', workbenchRecord({ sha256: b.hash, size: b.size }),
    ]];
    const gc = collectGarbage({
      historyRoot: t.historyRoot, casRoot: t.casRoot, workbenches: entries, graceMs: GRACE, now: NOW,
    });
    eq(gc.referenced, 1, '[id, wb] 迭代形式兼容');
    ok(existsSync(b.path), '[id, wb] 的 before blob 仍在');
  }
});

// ———————————————————— 2. v2 history manifest 引用保留，无引用旧 blob 删除 ————————————————————
section('v2-history ', () => {
  const t = makeRoot('v2');
  const id = 'wb-1234abcd';
  const rev = 'rv-00000001';
  const f1 = 'index.html';
  const f2 = 'assets/app.js';
  const store = new HistoryStore({ root: t.historyRoot, casRoot: t.casRoot, now: () => NOW });
  const c1 = Buffer.from('<html>v2 root entry</html>', 'utf8');
  const c2 = Buffer.from('console.log("v2 root asset");', 'utf8');
  const res = store.capture({
    artifactId: id, revision: rev, entryName: f1, at: NOW,
    files: [
      { rel: f1, content: c1, hash: sha256(c1) },
      { rel: f2, content: c2, hash: sha256(c2) },
    ],
  });
  eq(res.state, 'complete', 'v2 history 夹具 capture 成功');
  const h1 = sha256(c1);
  const h2 = sha256(c2);
  utimesSync(blobPath(t.casRoot, h1), new Date(OLD), new Date(OLD));
  utimesSync(blobPath(t.casRoot, h2), new Date(OLD), new Date(OLD));
  const orphan = writeCasBlob(t.casRoot, 'orphan old blob', OLD);
  const young = writeCasBlob(t.casRoot, 'orphan young blob', YOUNG);

  const gc = collectGarbage({
    historyRoot: t.historyRoot, casRoot: t.casRoot, workbenches: [], graceMs: GRACE, now: NOW,
  });
  ok(gc.ok === true, 'v2 history GC ok');
  eq(gc.manifestCount, 1, 'v2 manifest 计数');
  eq(gc.referenced, 2, 'v2 manifest 两个文件引用均保留');
  ok(existsSync(blobPath(t.casRoot, h1)), 'v2 manifest 入口 blob 保留');
  ok(existsSync(blobPath(t.casRoot, h2)), 'v2 manifest 资源 blob 保留');
  ok(!existsSync(orphan.path), '无引用且过宽限期的 blob 被删除');
  ok(existsSync(young.path), '无引用但未过宽限期的 blob 保留');
  eq(gc.deleted, 1, '仅删除 1 个旧 orphan');
  eq(gc.deletedBytes, orphan.size, 'deletedBytes 等于被删 blob 大小');
  eq(gc.skippedYoung, 1, 'young blob 计入 skippedYoung');
  eq(gc.scanned, 4, 'scanned = 4 个 CAS 候选对象');
  eq(gc.skippedV1, 0, '混合夹具无 v1');
  ok(store.inspectRevision(id, rev).status === 'ok', 'GC 后历史仍可校验读取');
  const entry = store.readEntry(id, rev);
  ok(entry && entry.buffer.equals(c1), 'GC 后历史入口内容仍可读');
});

// ———————————————————— 3. 宽限期：旧删新留（含默认 24h） ————————————————————
section('grace ', () => {
  const t = makeRoot('grace');
  const old = writeCasBlob(t.casRoot, 'old beyond grace', OLD);
  const young = writeCasBlob(t.casRoot, 'young within grace', YOUNG);
  const gc = collectGarbage({
    historyRoot: t.historyRoot, casRoot: t.casRoot, graceMs: GRACE, now: NOW,
  });
  ok(gc.ok === true, '宽限期 GC ok');
  eq(gc.deleted, 1, '旧 blob 被删');
  ok(!existsSync(old.path), 'old blob 不存在');
  ok(existsSync(young.path), 'young blob 保留');
  eq(gc.skippedYoung, 1, 'young 计入 skippedYoung');
  eq(gc.deletedBytes, old.size, 'deletedBytes 正确');

  // 默认 graceMs = 24h（不传 graceMs，仅注入假 now）。
  const t2 = makeRoot('grace-default');
  const day = 24 * 60 * 60 * 1000;
  const old24 = writeCasBlob(t2.casRoot, 'old 25h', NOW - day - 60_000);
  const young24 = writeCasBlob(t2.casRoot, 'young 23h', NOW - day + 60_000);
  const gc2 = collectGarbage({
    historyRoot: t2.historyRoot, casRoot: t2.casRoot, now: NOW,
  });
  eq(gc2.deleted, 1, '默认宽限期 24h：25h 旧 blob 被删');
  ok(!existsSync(old24.path), '25h blob 不存在');
  ok(existsSync(young24.path), '默认宽限期 24h：23h blob 保留');
  eq(gc2.skippedYoung, 1, '默认宽限期下 23h 计入 skippedYoung');
});

// ———————————————————— 4. extraRoots（字符串 / {sha256}）保留 ————————————————————
section('extraRoots ', () => {
  const t = makeRoot('extra');
  const a = writeCasBlob(t.casRoot, 'extra root as string', OLD);
  const b = writeCasBlob(t.casRoot, 'extra root as object', OLD);
  const c = writeCasBlob(t.casRoot, 'not an extra root', OLD);
  const gc = collectGarbage({
    historyRoot: t.historyRoot, casRoot: t.casRoot,
    extraRoots: [a.hash, { sha256: b.hash, size: b.size }],
    graceMs: GRACE, now: NOW,
  });
  ok(gc.ok === true, 'extraRoots GC ok');
  eq(gc.referenced, 2, 'extraRoots 两个引用保留');
  ok(existsSync(a.path), 'extraRoots 字符串 sha 保留');
  ok(existsSync(b.path), 'extraRoots {sha256} 保留');
  ok(!existsSync(c.path), '非 extraRoots 旧 blob 删除');
  eq(gc.deleted, 1, 'extraRoots 场景仅删 1 个');
  // 单字符串 / 单个 {sha256} 也应兼容
  const t2 = makeRoot('extra-single');
  const d = writeCasBlob(t2.casRoot, 'extra root single string', OLD);
  const gc2 = collectGarbage({
    historyRoot: t2.historyRoot, casRoot: t2.casRoot, extraRoots: d.hash, graceMs: GRACE, now: NOW,
  });
  eq(gc2.referenced, 1, 'extraRoots 单个字符串兼容');
  ok(existsSync(d.path), '单个 extraRoots 字符串对应 blob 保留');
  const t3 = makeRoot('extra-single-obj');
  const e = writeCasBlob(t3.casRoot, 'extra root single object', OLD);
  const gc3 = collectGarbage({
    historyRoot: t3.historyRoot, casRoot: t3.casRoot, extraRoots: { sha256: e.hash }, graceMs: GRACE, now: NOW,
  });
  eq(gc3.referenced, 1, 'extraRoots 单个对象兼容');
  ok(existsSync(e.path), '单个 extraRoots 对象对应 blob 保留');
});

// ———————————————————— 5. v1 旧布局目录、备份目录、tmp 不被扫描删除 ————————————————————
section('legacy-backup-tmp ', () => {
  const t = makeRoot('legacy');
  const legacy = writeLegacyV1(t.historyRoot, 'wb-0000ab01', 'rv-0000a001', '<html>legacy v1</html>');
  // 备份目录（与 history/cas 同级的 side-workbench/backups）
  const backupDir = join(t.dir, 'backups', 'v2-backup');
  mkdirSync(backupDir, { recursive: true });
  const backupHash = sha256(Buffer.from('backup blob'));
  const backupFile = join(backupDir, backupHash);
  writeFileSync(backupFile, 'backup blob');
  utimesSync(backupFile, new Date(OLD), new Date(OLD));
  // CAS 分片内的 tmp 文件（非 64 位 hex 名称）
  const tmpName = `${'a'.repeat(64)}.tmp`;
  const tmpDir = join(t.casRoot, 'aa');
  mkdirSync(tmpDir, { recursive: true });
  const tmpFile = join(tmpDir, tmpName);
  writeFileSync(tmpFile, 'tmp bytes');
  utimesSync(tmpFile, new Date(OLD), new Date(OLD));
  // .tmp 名字且为 64hex 分片下的非 hex 文件
  const orphan = writeCasBlob(t.casRoot, 'orphan beside legacy', OLD);

  const gc = collectGarbage({
    historyRoot: t.historyRoot, casRoot: t.casRoot, graceMs: GRACE, now: NOW,
  });
  ok(gc.ok === true, '旧布局/备份/ tmp 场景 GC ok');
  eq(gc.skippedV1, 1, 'v1 manifest 计入 skippedV1');
  eq(gc.manifestCount, 0, 'v1 manifest 不计入 manifestCount');
  eq(gc.deleted, 1, '只删除 CAS 中的旧无引用 blob');
  ok(!existsSync(orphan.path), 'CAS 旧 orphan 被删');
  ok(existsSync(join(legacy.dir, 'manifest.json')), 'v1 manifest 未被删除/改写');
  ok(existsSync(join(legacy.dir, legacy.hash)), 'v1 内嵌 blob 未被删除');
  ok(existsSync(backupFile), '备份目录中的 64hex 文件未被扫描删除');
  ok(existsSync(tmpFile), 'CAS 分片内 tmp 文件未被删除');
  // 历史目录下的隐藏目录也不参与清理
  ok(!existsSync(join(t.casRoot, '.tmp')), 'GC 不创建 CAS tmp 目录');
});

// ———————————————————— 6. 损坏/非法 manifest fail-closed，不删任何 blob ————————————————————
section('manifest-corrupt ', () => {
  // 无效 JSON
  {
    const t = makeRoot('corrupt-json');
    const old = writeCasBlob(t.casRoot, 'must survive corrupt manifest', OLD);
    const revDir = join(t.historyRoot, 'wb-0000c001', 'revisions', 'rv-0000c001');
    mkdirSync(revDir, { recursive: true });
    writeFileSync(join(revDir, 'manifest.json'), '{broken json');
    const auditPath = join(t.dir, 'audit', 'gc-audit.json');
    const gc = collectGarbage({
      historyRoot: t.historyRoot, casRoot: t.casRoot, graceMs: GRACE, now: NOW, auditPath,
    });
    eq(gc.ok, false, '损坏 manifest：ok=false');
    eq(gc.aborted, true, '损坏 manifest：aborted=true');
    eq(gc.reason, 'manifest-corrupt', '损坏 manifest：reason=manifest-corrupt');
    eq(gc.deleted, 0, '损坏 manifest：不删除任何 blob');
    eq(gc.deletedBytes, 0, '损坏 manifest：deletedBytes=0');
    ok(existsSync(old.path), '损坏 manifest：旧 blob 仍在');
    ok(gc.errors.length >= 1, '损坏 manifest：errors 非空');
    eq(gc.errors[0].code, 'manifest-corrupt', '损坏 manifest：错误码脱敏');
    ok(!JSON.stringify(gc).includes(t.dir), '损坏 manifest：摘要不含绝对路径');
    ok(existsSync(auditPath), '损坏 manifest：审计仍落盘');
    const audit = readJson(auditPath);
    eq(audit.schemaVersion, 1, '损坏 manifest：审计 schemaVersion=1');
    eq(audit.aborted, true, '损坏 manifest：审计 aborted=true');
    eq(audit.reason, 'manifest-corrupt', '损坏 manifest：审计 reason');
    eq(audit.deleted, 0, '损坏 manifest：审计 deleted=0');
    ok(!readFileSync(auditPath, 'utf8').includes(t.dir), '损坏 manifest：审计文件不含绝对路径');
  }
  // JSON 可解析但 v2 形状非法（files 非数组）
  {
    const t = makeRoot('corrupt-shape');
    const old = writeCasBlob(t.casRoot, 'must survive invalid shape manifest', OLD);
    const revDir = join(t.historyRoot, 'wb-0000c002', 'revisions', 'rv-0000c002');
    mkdirSync(revDir, { recursive: true });
    writeFileSync(join(revDir, 'manifest.json'), JSON.stringify({
      schemaVersion: 2, artifactId: 'wb-0000c002', revision: 'rv-0000c002',
      entryName: 'index.html', capturedAt: NOW, files: 'not-an-array', fileCount: 0, totalBytes: 0,
    }));
    const gc = collectGarbage({
      historyRoot: t.historyRoot, casRoot: t.casRoot, graceMs: GRACE, now: NOW,
    });
    eq(gc.ok, false, '非法 v2 manifest：ok=false');
    eq(gc.aborted, true, '非法 v2 manifest：aborted=true');
    eq(gc.reason, 'manifest-corrupt', '非法 v2 manifest：reason=manifest-corrupt');
    eq(gc.deleted, 0, '非法 v2 manifest：不删除任何 blob');
    ok(existsSync(old.path), '非法 v2 manifest：旧 blob 仍在');
  }
  // 未来版本 schemaVersion 同样 fail-closed
  {
    const t = makeRoot('corrupt-version');
    const old = writeCasBlob(t.casRoot, 'must survive unknown version manifest', OLD);
    const revDir = join(t.historyRoot, 'wb-0000c003', 'revisions', 'rv-0000c003');
    mkdirSync(revDir, { recursive: true });
    writeFileSync(join(revDir, 'manifest.json'), JSON.stringify({ schemaVersion: 99 }));
    const gc = collectGarbage({
      historyRoot: t.historyRoot, casRoot: t.casRoot, graceMs: GRACE, now: NOW,
    });
    eq(gc.reason, 'manifest-corrupt', '未知 manifest 版本 fail-closed');
    eq(gc.deleted, 0, '未知 manifest 版本不删 blob');
    ok(existsSync(old.path), '未知 manifest 版本旧 blob 仍在');
  }
});

// ———————————————————— 7. 无 manifest 半成品不阻塞（无 CAS 引用） ————————————————————
section('incomplete-no-manifest ', () => {
  const t = makeRoot('no-manifest');
  const old = writeCasBlob(t.casRoot, 'orphan beside incomplete revision', OLD);
  const revDir = join(t.historyRoot, 'wb-0000d001', 'revisions', 'rv-0000d001');
  mkdirSync(revDir, { recursive: true });
  const gc = collectGarbage({
    historyRoot: t.historyRoot, casRoot: t.casRoot, graceMs: GRACE, now: NOW,
  });
  ok(gc.ok === true, '无 manifest 半成品不阻塞 GC');
  eq(gc.manifestCount, 0, '无 manifest 不计入 manifestCount');
  eq(gc.deleted, 1, '无引用旧 orphan 正常回收');
  ok(!existsSync(old.path), '无 manifest 场景 orphan 已删');
  ok(existsSync(revDir), '历史半成品目录未被删除');
});

// ———————————————————— 8. 符号链接/非普通文件不删，计入 skippedUnsafe ————————————————————
section('unsafe-entries ', () => {
  const t = makeRoot('unsafe');
  const old = writeCasBlob(t.casRoot, 'regular orphan to delete', OLD);
  const outside = join(t.dir, 'outside-target.txt');
  writeFileSync(outside, 'outside target');
  const linkHash = sha256(Buffer.from('symlink name'));
  const shardDir = join(t.casRoot, linkHash.slice(0, 2));
  mkdirSync(shardDir, { recursive: true });
  const linkPath = join(shardDir, linkHash);
  symlinkSync(outside, linkPath);
  const gc = collectGarbage({
    historyRoot: t.historyRoot, casRoot: t.casRoot, graceMs: GRACE, now: NOW,
  });
  ok(gc.ok === true, '符号链接场景 GC ok');
  eq(gc.skippedUnsafe, 1, '符号链接计入 skippedUnsafe');
  ok(existsSync(linkPath), '符号链接本身未被删除');
  ok(existsSync(outside), '符号链接目标未被触碰');
  eq(gc.deleted, 1, '普通 orphan 仍按规则删除');
  ok(!existsSync(old.path), '普通 orphan 已删除');
});

// ———————————————————— 9. 有界单次扫描：超过 maxEntries 时 fail-closed ————————————————————
section('maxEntries ', () => {
  const t = makeRoot('limit');
  const blobs = [];
  for (let i = 0; i < 3; i += 1) blobs.push(writeCasBlob(t.casRoot, `limit blob ${i}`, OLD));
  const auditPath = join(t.dir, 'audit-limit.json');
  const gc = collectGarbage({
    historyRoot: t.historyRoot, casRoot: t.casRoot, graceMs: GRACE, now: NOW,
    maxEntries: 2, auditPath,
  });
  eq(gc.ok, false, '超 maxEntries：ok=false');
  eq(gc.aborted, true, '超 maxEntries：aborted=true');
  eq(gc.reason, 'entry-limit', '超 maxEntries：reason=entry-limit');
  eq(gc.deleted, 0, '超 maxEntries：不删除任何 blob');
  for (const b of blobs) ok(existsSync(b.path), `超 maxEntries：blob 仍在 (${b.hash.slice(0, 8)})`);
  const audit = readJson(auditPath);
  eq(audit.aborted, true, '超 maxEntries：审计记录 aborted');
  eq(audit.deleted, 0, '超 maxEntries：审计 deleted=0');
  // 放宽上限后可正常回收
  const gc2 = collectGarbage({
    historyRoot: t.historyRoot, casRoot: t.casRoot, graceMs: GRACE, now: NOW, maxEntries: 10,
  });
  ok(gc2.ok === true, '放宽 maxEntries 后 GC ok');
  eq(gc2.deleted, 3, '放宽上限后 3 个旧 blob 均被回收');
  for (const b of blobs) ok(!existsSync(b.path), '放宽上限后 blob 已删');
});

// ———————————————————— 10. 审计文件：schemaVersion 1、字段稳定、脱敏且原子落盘 ————————————————————
section('audit ', () => {
  const t = makeRoot('audit');
  const old = writeCasBlob(t.casRoot, 'audit orphan', OLD);
  const keep = writeCasBlob(t.casRoot, 'audit referenced', OLD);
  const auditPath = join(t.dir, 'nested', 'audit', 'gc.json');
  const gc = collectGarbage({
    historyRoot: t.historyRoot, casRoot: t.casRoot, graceMs: GRACE, now: NOW, auditPath,
    extraRoots: [{ sha256: keep.hash, size: keep.size }],
    workbenches: [workbenchRecord({ sha256: keep.hash, size: keep.size })],
  });
  ok(gc.ok === true, '审计场景 GC ok');
  ok(existsSync(auditPath), '审计文件已写入');
  const rawText = readFileSync(auditPath, 'utf8');
  const audit = JSON.parse(rawText);
  eq(audit.schemaVersion, 1, '审计 schemaVersion=1');
  eq(audit.kind, 'side-workbench-gc-audit', '审计 kind 稳定');
  eq(audit.ok, true, '审计 ok');
  eq(audit.at, NOW, '审计 at');
  eq(audit.deleted, 1, '审计 deleted');
  eq(audit.deletedBytes, old.size, '审计 deletedBytes');
  eq(audit.referenced, 1, '审计 referenced');
  eq(audit.scanned, 2, '审计 scanned');
  eq(audit.skippedYoung, 0, '审计 skippedYoung');
  eq(audit.skippedUnsafe, 0, '审计 skippedUnsafe');
  eq(audit.skippedV1, 0, '审计 skippedV1');
  eq(audit.manifestCount, 0, '审计 manifestCount');
  eq(audit.graceMs, GRACE, '审计记录 graceMs');
  eq(audit.maxEntries, 100000, '审计记录 maxEntries');
  ok(Array.isArray(audit.errors) && audit.errors.length === 0, '审计 errors 为数组');
  ok(!rawText.includes(t.dir), '审计文件不含绝对路径');
  ok(!rawText.includes(base), '审计文件不含临时根绝对路径');
  ok(!rawText.includes('audit orphan'), '审计不含原始文件内容');
  // 权限 0600 与无临时残留
  eq(statSync(auditPath).mode & 0o777, 0o600, '审计文件权限 0600');
  const leftovers = readdirSync(join(t.dir, 'nested', 'audit')).filter((n) => n !== 'gc.json');
  eq(leftovers.length, 0, '审计目录无 tmp 残留');
  // 摘要字段稳定（仅允许约定字段）
  const keys = Object.keys(gc).sort().join(',');
  eq(keys, 'aborted,at,deleted,deletedBytes,errors,manifestCount,ok,reason,referenced,scanned,skippedUnsafe,skippedV1,skippedYoung',
    '摘要字段稳定且可 JSON 序列化');
});

// ———————————————————— 汇总 ————————————————————
try { rmSync(base, { recursive: true, force: true }); } catch { /* 临时目录清理失败忽略 */ }
console.log(`${pass} pass / ${fail} fail`);
if (fail > 0) {
  console.log('Failures:');
  for (const f of failures) console.log(' -', f);
  process.exitCode = 1;
}
