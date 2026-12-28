#!/usr/bin/env node
// 共享案台 R2b 内部数据适配器独立验收：lib/r2b-internal.js（耐久 fs + CasStore + 文件锁 + 路径闸）。
// 不启动 DSH、不调用模型、不需要 Chrome。独立运行：node verify-r2b-cas.mjs
// 所有数据都在系统临时目录内创建，结束后整体删除。

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  R2B_INTERNAL_CODES, assertInside, isInside, writeFileDurableSync, writeJsonDurableSync,
  withFileLockSync, CasStore,
} from './lib/r2b-internal.js';

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

const TMP_ROOT = mkdtempSync(join(tmpdir(), 'wb-r2b-cas-'));
let caseSeq = 0;
const freshDir = (name = 'case') => {
  const dir = join(TMP_ROOT, `${String(++caseSeq).padStart(3, '0')}-${name}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const catchErr = (fn) => {
  try { fn(); } catch (err) { return err; }
  assert.fail('预期抛出错误，但函数正常返回');
};
const modeOf = (p) => statSync(p).mode & 0o777;
/** 递归列出目录下所有文件（含 .tmp、含符号链接），相对路径排序。 */
const listAll = (dir) => {
  const out = [];
  const walk = (cur, prefix) => {
    let entries;
    try { entries = readdirSync(cur, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const p = join(cur, entry.name);
      const r = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(p, r);
      else out.push(r);
    }
  };
  walk(dir, '');
  return out.sort();
};
const tmpFiles = (root) => listAll(root).filter((p) => p.endsWith('.tmp'));
const lockPathIn = (dir) => join(dir, 'state.lock');
/** 获取一个确定已退出（ESRCH）的 PID。 */
const spawnDeadPid = () => {
  const res = spawnSync(process.execPath, ['-e', ''], { encoding: 'utf8' });
  assert.equal(res.status, 0, '死 PID 探测子进程应正常退出');
  assert.ok(res.pid > 0, '子进程应返回 pid');
  assert.throws(() => process.kill(res.pid, 0), (err) => err && err.code === 'ESRCH');
  return res.pid;
};
const children = [];
const spawnSleeper = async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  children.push(child);
  await once(child, 'spawn');
  return child;
};
const killChild = async (child) => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGKILL');
  await once(child, 'exit');
};

// ---------------------------------------------------------------------------
// writeFileDurableSync
// ---------------------------------------------------------------------------

test('writeFileDurableSync：正常写入内容、文件 0600、新建父目录链 0700', () => {
  const root = freshDir();
  const file = join(root, 'a', 'b', 'state.json');
  writeFileDurableSync(file, '{"v":1}\n');
  assert.equal(readFileSync(file, 'utf8'), '{"v":1}\n');
  assert.equal(modeOf(file), 0o600, '文件应为 0600');
  assert.equal(modeOf(dirname(file)), 0o700, '直接父目录应为 0700');
  assert.equal(modeOf(join(root, 'a')), 0o700, '父级目录也应为 0700');
  assert.deepEqual(listAll(root), ['a/b/state.json'], '目录内不应残留临时文件');
});

test('writeFileDurableSync：Buffer 与更短覆盖写（不留旧内容尾巴）、无 tmp 残留', () => {
  const root = freshDir();
  const bin = join(root, 'bin.dat');
  const bytes = Buffer.from([0x00, 0x01, 0x02, 0xff, 0x10]);
  writeFileDurableSync(bin, bytes);
  assert.deepEqual(readFileSync(bin), bytes);
  assert.equal(modeOf(bin), 0o600);

  const text = join(root, 'text.txt');
  writeFileDurableSync(text, 'a-very-long-original-value');
  writeFileDurableSync(text, 'short');
  assert.equal(readFileSync(text, 'utf8'), 'short', '覆盖写应为完整新内容，无旧尾巴');
  assert.equal(existsSync(`${text}.tmp`), false);
  assert.deepEqual(listAll(root), ['bin.dat', 'text.txt']);

  // writeJsonDurableSync 复用同一耐久通路
  const json = join(root, 'nested', 'value.json');
  writeJsonDurableSync(json, { ok: true });
  assert.deepEqual(JSON.parse(readFileSync(json, 'utf8')), { ok: true });
  assert.equal(modeOf(json), 0o600);
  assert.equal(modeOf(dirname(json)), 0o700);
});

test('writeFileDurableSync：原子替换——rename 前目标仍是旧内容、临时文件已是新内容', () => {
  const dir = freshDir();
  const file = join(dir, 'target.txt');
  writeFileDurableSync(file, 'OLD');
  const oldIno = statSync(file).ino;
  let sawTemp = false;
  writeFileDurableSync(file, 'NEW-CONTENT', {
    hooks: {
      afterTempWrite: ({ tmp, filePath }) => {
        assert.equal(readFileSync(filePath, 'utf8'), 'OLD', 'afterTempWrite 时目标仍是旧内容');
        assert.equal(readFileSync(tmp, 'utf8'), 'NEW-CONTENT', '临时文件已写满新内容');
        assert.equal(modeOf(tmp), 0o600);
        sawTemp = true;
      },
      beforeRename: ({ tmp, filePath }) => {
        assert.equal(readFileSync(filePath, 'utf8'), 'OLD', 'beforeRename 时目标仍是旧内容');
        assert.equal(readFileSync(tmp, 'utf8'), 'NEW-CONTENT');
      },
    },
  });
  assert.equal(sawTemp, true);
  assert.equal(readFileSync(file, 'utf8'), 'NEW-CONTENT');
  assert.notEqual(statSync(file).ino, oldIno, '替换应经过 rename（新 inode）');
  assert.deepEqual(readdirSync(dir), ['target.txt'], '不应残留 tmp');
});

test('writeFileDurableSync：beforeTempWrite/afterTempWrite/beforeRename 抛错——目标不变、无 tmp 残留', () => {
  for (const hookName of ['beforeTempWrite', 'afterTempWrite', 'beforeRename']) {
    // 已有目标：旧内容必须原样保留
    const dir = freshDir();
    const file = join(dir, 'target.txt');
    writeFileDurableSync(file, 'OLD');
    const oldIno = statSync(file).ino;
    const boom = new Error(`inject:${hookName}`);
    const err = catchErr(() => writeFileDurableSync(file, 'NEW', {
      hooks: { [hookName]: () => { throw boom; } },
    }));
    assert.equal(err, boom, `${hookName}：原错误对象应原样上抛`);
    assert.equal(readFileSync(file, 'utf8'), 'OLD', `${hookName}：目标应保持旧内容`);
    assert.equal(statSync(file).ino, oldIno, `${hookName}：目标不应被替换`);
    assert.deepEqual(readdirSync(dir), ['target.txt'], `${hookName}：不应残留 tmp`);

    // 目标不存在：失败后目标仍不存在，目录为空
    const dir2 = freshDir();
    const file2 = join(dir2, 'fresh.txt');
    const err2 = catchErr(() => writeFileDurableSync(file2, 'NEW', {
      hooks: { [hookName]: () => { throw boom; } },
    }));
    assert.equal(err2, boom);
    assert.equal(existsSync(file2), false, `${hookName}：新目标不应出现`);
    assert.deepEqual(readdirSync(dir2), [], `${hookName}：新目录不应残留 tmp`);
  }
});

test('writeFileDurableSync：afterRename 抛错——语义为已发布，文件完整且无 tmp 残留', () => {
  // 语义：afterRename 时 rename 已完成，目标已可见；hook 抛错会向上冒泡，但目标保持完整新内容。
  const dir = freshDir();
  const file = join(dir, 'target.txt');
  writeFileDurableSync(file, 'OLD');
  const boom = new Error('inject:afterRename');
  const err = catchErr(() => writeFileDurableSync(file, 'NEW-COMPLETE-DATA', {
    hooks: { afterRename: () => { throw boom; } },
  }));
  assert.equal(err, boom, 'afterRename 的错误应上抛（尽管文件已发布）');
  assert.equal(readFileSync(file, 'utf8'), 'NEW-COMPLETE-DATA', '目标已发布且内容完整');
  assert.deepEqual(readdirSync(dir), ['target.txt'], '不应残留 tmp');
});

test('writeFileDurableSync：rename 目标为目录时失败——不留下 tmp，目录不被破坏', () => {
  const dir = freshDir();
  const target = join(dir, 'as-dir');
  mkdirSync(target);
  const err = catchErr(() => writeFileDurableSync(target, 'data'));
  assert.ok(err && err.code, '应抛出带错误码的系统错误');
  assert.deepEqual(listAll(dir), [], '临时文件应被清理，目录仍为空');
  assert.equal(statSync(target).isDirectory(), true);
});

// ---------------------------------------------------------------------------
// assertInside / isInside
// ---------------------------------------------------------------------------

test('assertInside：允许 root 内相对/绝对路径与 root 本身', () => {
  const root = join(freshDir(), 'root');
  assert.equal(assertInside(root, 'a/b/c'), join(root, 'a/b/c'));
  assert.equal(assertInside(root, '.'), root);
  assert.equal(assertInside(root, root), root);
  assert.equal(assertInside(root, join(root, 'x')), join(root, 'x'));
  assert.equal(assertInside(root, 'a/../b'), join(root, 'b'));
});

test('assertInside：拒绝 .. 逃逸、绝对路径越界与同前缀兄弟目录', () => {
  const root = join(freshDir(), 'root');
  const badPaths = [
    '../escape',
    'a/../../escape',
    'a/b/../../../escape',
    '/etc/passwd',
    `${root}-sibling/x`,
    join(root, '..', 'root-sibling', 'x'),
  ];
  for (const bad of badPaths) {
    const err = catchErr(() => assertInside(root, bad));
    assert.equal(err && err.code, R2B_INTERNAL_CODES.INTERNAL_FS, `应拒绝：${bad}`);
  }
  assert.equal(isInside(root, root), true);
  assert.equal(isInside(root, join(root, 'x')), true);
  assert.equal(isInside(root, `${root}2`), false);
  assert.equal(isInside(root, `${root}-sibling/x`), false);
  assert.equal(isInside(root, dirname(root)), false);
  assert.equal(isInside(root, join(root, '..', 'x')), false);
});

test('assertInside：拒绝空串与非字符串路径（错误码 INTERNAL_FS）', () => {
  const root = join(freshDir(), 'root');
  for (const bad of ['', null, undefined, 42, {}, [], true]) {
    const err = catchErr(() => assertInside(root, bad));
    assert.equal(err && err.code, R2B_INTERNAL_CODES.INTERNAL_FS);
  }
});

// ---------------------------------------------------------------------------
// CasStore：正常路径
// ---------------------------------------------------------------------------

test('CasStore.ensure：哈希/大小正确，写入 <hash前2位>/<hash>，文件 0600、分片目录/根目录 0700', () => {
  const root = join(freshDir(), 'cas');
  const store = new CasStore({ root });
  assert.equal(existsSync(root), false, '构造 CasStore 不得创建根目录（只读实例零落盘）');
  const data = Buffer.from('hello cas', 'utf8');
  const ref = store.ensure(data);
  assert.equal(modeOf(root), 0o700, '首次写入后 CAS 根目录应为 0700');
  assert.deepEqual(ref, { sha256: sha256(data), size: data.length });
  const final = join(root, ref.sha256.slice(0, 2), ref.sha256);
  assert.equal(readFileSync(final, 'utf8'), 'hello cas');
  assert.equal(modeOf(final), 0o600, '对象文件应为 0600');
  assert.equal(modeOf(dirname(final)), 0o700, '分片目录应为 0700');
  assert.deepEqual(readdirSync(dirname(final)), [ref.sha256]);
  assert.deepEqual(listAll(root), [`${ref.sha256.slice(0, 2)}/${ref.sha256}`]);

  // 空对象也是合法对象
  const empty = store.ensure(Buffer.alloc(0));
  assert.deepEqual(empty, { sha256: sha256(Buffer.alloc(0)), size: 0 });
  assert.equal(readFileSync(join(root, empty.sha256.slice(0, 2), empty.sha256)).length, 0);

  const got = store.get(ref);
  assert.equal(got.ok, true);
  assert.deepEqual(got.bytes, data);
  assert.deepEqual(got.ref, ref);
  assert.deepEqual(store.verify(ref), { ok: true, ref });
  assert.deepEqual(store.refForBytes(data), ref);
  assert.equal(store.refForBytes('hello cas').sha256, sha256(Buffer.from('hello cas')));
});

test('CasStore.ensure：同内容复用——不重写、mtime/inode 不变，且 hooks 不会被触发', () => {
  const root = join(freshDir(), 'cas');
  const store = new CasStore({ root });
  const data = Buffer.from('reuse-me');
  const ref = store.ensure(data);
  const final = join(root, ref.sha256.slice(0, 2), ref.sha256);
  const fixed = new Date('2020-01-02T03:04:05.000Z');
  utimesSync(final, fixed, fixed);
  const before = statSync(final);
  let hookCalled = false;
  const ref2 = store.ensure(data, {
    casBeforeTempWrite: () => { hookCalled = true; },
    casAfterTempWrite: () => { hookCalled = true; },
    casBeforeRename: () => { hookCalled = true; },
    casAfterRename: () => { hookCalled = true; },
  });
  const after = statSync(final);
  assert.deepEqual(ref2, ref);
  assert.equal(after.mtimeMs, before.mtimeMs, '复用不应改变 mtime');
  assert.equal(after.ino, before.ino, '复用不应替换文件');
  assert.equal(hookCalled, false, '复用路径不应进入写入/发布 hooks');
  assert.deepEqual(tmpFiles(root), []);
});

test('CasStore.ensure：不同内容生成不同对象，list 返回二者及大小/mtime', () => {
  const root = join(freshDir(), 'cas');
  const store = new CasStore({ root });
  const a = Buffer.from('alpha');
  const b = Buffer.from('beta');
  const ra = store.ensure(a);
  const rb = store.ensure(b);
  assert.notEqual(ra.sha256, rb.sha256);
  assert.notEqual(join(root, ra.sha256.slice(0, 2), ra.sha256), join(root, rb.sha256.slice(0, 2), rb.sha256));
  const items = store.list();
  assert.equal(items.length, 2);
  const byHash = new Map(items.map((item) => [item.sha256, item]));
  assert.equal(byHash.get(ra.sha256).size, a.length);
  assert.equal(byHash.get(rb.sha256).size, b.length);
  assert.equal(typeof byHash.get(ra.sha256).mtimeMs, 'number');
  assert.deepEqual(store.get(rb).bytes, b);
});

test('CasStore.ensure：只接受 Buffer（字符串/Uint8Array 报 CAS_CORRUPT；其余非法输入同样被拒绝）', () => {
  const store = new CasStore({ root: join(freshDir(), 'cas') });
  for (const bad of ['text', new Uint8Array([1, 2, 3])]) {
    const err = catchErr(() => store.ensure(bad));
    assert.equal(err && err.code, R2B_INTERNAL_CODES.CAS_CORRUPT, '可转 Buffer 的非 Buffer 输入应报 CAS_CORRUPT');
  }
  // 记录（非硬性失败）：当前实现先 Buffer.from 再校验，null/undefined/数字/对象 抛原生
  // TypeError(ERR_INVALID_ARG_TYPE) 而非 CAS_CORRUPT；错误码不统一，见验收报告“次要发现”。
  for (const bad of [null, undefined, {}, 42]) {
    const err = catchErr(() => store.ensure(bad));
    assert.ok(err, '非法输入应抛错');
  }
  assert.deepEqual(store.list(), [], '被拒绝的输入不应产生任何对象');
});

// ---------------------------------------------------------------------------
// CasStore：损坏 / 不可变 / 边界
// ---------------------------------------------------------------------------

test('CasStore.ensure：已存在但内容被篡改（同长度）→ CAS_CORRUPT，且原坏文件不被覆盖', () => {
  const root = join(freshDir(), 'cas');
  const store = new CasStore({ root });
  const data = Buffer.from('original-payload');
  const ref = store.ensure(data);
  const final = join(root, ref.sha256.slice(0, 2), ref.sha256);
  const tampered = Buffer.from(data);
  tampered[0] ^= 0x01;
  assert.equal(tampered.length, data.length, '篡改保持同长度以覆盖纯哈希校验分支');
  writeFileSync(final, tampered);
  const tamperedStat = statSync(final);

  const err = catchErr(() => store.ensure(data));
  assert.equal(err && err.code, R2B_INTERNAL_CODES.CAS_CORRUPT, 'ensure 应拒绝覆盖已损坏对象');
  assert.deepEqual(readFileSync(final), tampered, '原坏文件应原样保留、不被覆盖');
  const afterStat = statSync(final);
  assert.equal(afterStat.ino, tamperedStat.ino, '不应 rename 替换坏文件');
  assert.equal(afterStat.mtimeMs, tamperedStat.mtimeMs, '不应重写坏文件');
  assert.deepEqual(tmpFiles(root), [], '应清理本次临时文件');

  // 追加字节导致长度不符，同样拒绝且不覆盖
  writeFileSync(final, Buffer.concat([tampered, Buffer.from('xx')]));
  const appended = readFileSync(final);
  const err2 = catchErr(() => store.ensure(data));
  assert.equal(err2 && err2.code, R2B_INTERNAL_CODES.CAS_CORRUPT);
  assert.deepEqual(readFileSync(final), appended, '长度不符的坏对象也应原样保留');
  assert.deepEqual(tmpFiles(root), []);
});

test('CasStore.ensure：失败后仍可正常写入其它内容（错误不污染 store）', () => {
  const root = join(freshDir(), 'cas');
  const store = new CasStore({ root });
  const a = Buffer.from('first');
  const ref = store.ensure(a);
  const final = join(root, ref.sha256.slice(0, 2), ref.sha256);
  writeFileSync(final, Buffer.from('XXXXX'));
  assert.equal(catchErr(() => store.ensure(a)).code, R2B_INTERNAL_CODES.CAS_CORRUPT);
  const b = Buffer.from('second');
  const rb = store.ensure(b);
  assert.deepEqual(store.get(rb).bytes, b);
  assert.equal(store.list().length, 2);
});

test('CasStore：残留 tmp 不发布、不 list、get 视为 missing；ensure 仍能发布正式对象', () => {
  const root = join(freshDir(), 'cas');
  const store = new CasStore({ root });
  const data = Buffer.from('crash-left-tmp');
  const hash = sha256(data);
  const shard = join(root, hash.slice(0, 2));
  mkdirSync(shard, { recursive: true, mode: 0o700 });
  const leftover = join(shard, `${hash}.0123456789ab.tmp`);
  writeFileSync(leftover, data, { mode: 0o600 });
  const rootTmp = join(root, `${hash}.abcdefabcdef.tmp`);
  writeFileSync(rootTmp, data, { mode: 0o600 });

  assert.deepEqual(store.get(hash), { ok: false, reason: 'missing' }, 'tmp 残留不能当正式对象读出');
  assert.deepEqual(store.list(), [], 'list 必须跳过 tmp');
  assert.equal(existsSync(join(shard, hash)), false);

  const ref = store.ensure(data);
  assert.deepEqual(ref, { sha256: hash, size: data.length });
  assert.equal(readFileSync(join(shard, hash), 'utf8'), 'crash-left-tmp');
  assert.equal(store.get(hash).ok, true);
  assert.deepEqual(store.list().map((item) => item.sha256), [hash]);
  assert.equal(existsSync(leftover), true, '不相关的历史 tmp 不属于本次写入，不应被误删');
  assert.equal(existsSync(rootTmp), true);
});

test('CasStore.ensure：casBeforeTempWrite / casAfterTempWrite / casBeforeRename 抛错——正式对象不存在、tmp 清理、旧对象不变', () => {
  for (const hookName of ['casBeforeTempWrite', 'casAfterTempWrite', 'casBeforeRename']) {
    const root = join(freshDir(), 'cas');
    const store = new CasStore({ root });
    // 预先存在的旧对象（不同 hash）用于验证“旧对象不变”
    const keep = Buffer.from('keep-existing-object');
    const keepRef = store.ensure(keep);
    const keepPath = join(root, keepRef.sha256.slice(0, 2), keepRef.sha256);
    const keepStat = statSync(keepPath);

    const data = Buffer.from(`fault-injected:${hookName}`);
    const hash = sha256(data);
    const shard = join(root, hash.slice(0, 2));
    const final = join(shard, hash);
    const boom = new Error(`inject:${hookName}`);
    let seesTmp = null;
    const err = catchErr(() => store.ensure(data, {
      [hookName]: (info) => {
        if (info.tmp) seesTmp = info.tmp;
        if (hookName === 'casAfterTempWrite' || hookName === 'casBeforeRename') {
          assert.equal(readFileSync(info.tmp, 'utf8'), data.toString(), `${hookName}：临时文件已写满`);
          assert.equal(existsSync(final), false, `${hookName}：正式对象尚未发布`);
        }
        throw boom;
      },
    }));
    assert.equal(err, boom, `${hookName}：原错误对象应原样上抛`);
    assert.ok(seesTmp, `${hookName}：应把 tmp 路径交给 hook`);
    assert.equal(existsSync(final), false, `${hookName}：正式对象不应存在`);
    assert.equal(store.get(hash).reason, 'missing', `${hookName}：正式对象读取应为 missing`);
    assert.deepEqual(tmpFiles(root), [], `${hookName}：tmp 必须清理完毕（含分片目录）`);

    // 旧对象内容 / inode / mtime 均不变
    assert.deepEqual(readFileSync(keepPath), keep);
    const keepAfter = statSync(keepPath);
    assert.equal(keepAfter.ino, keepStat.ino);
    assert.equal(keepAfter.mtimeMs, keepStat.mtimeMs);
    assert.deepEqual(store.list().map((item) => item.sha256), [keepRef.sha256]);

    // 失败后同一内容可正常发布
    const ref = store.ensure(data);
    assert.deepEqual(ref, { sha256: hash, size: data.length });
    assert.deepEqual(store.get(ref).bytes, data);
    assert.deepEqual(store.list().map((item) => item.sha256).sort(), [keepRef.sha256, hash].sort());
  }
});

test('CasStore.ensure：casAfterRename 抛错——语义为已发布，对象完整可读且无 tmp 残留', () => {
  const root = join(freshDir(), 'cas');
  const store = new CasStore({ root });
  const data = Buffer.from('after-rename-data');
  const hash = sha256(data);
  const boom = new Error('inject:casAfterRename');
  let sawFinal = false;
  const err = catchErr(() => store.ensure(data, {
    casAfterRename: ({ final }) => {
      sawFinal = existsSync(final);
      throw boom;
    },
  }));
  assert.equal(err, boom, 'casAfterRename 的错误应上抛（尽管对象已发布）');
  assert.equal(sawFinal, true);
  const got = store.get(hash);
  assert.equal(got.ok, true, '对象应完整发布并可读');
  assert.deepEqual(got.bytes, data);
  assert.deepEqual(store.list().map((item) => item.sha256), [hash]);
  assert.deepEqual(tmpFiles(root), []);
  // 已存在且完整：再次 ensure 走复用直接成功，不再触发 hooks
  let again = false;
  store.ensure(data, { casAfterRename: () => { again = true; } });
  assert.equal(again, false);
});

test('CasStore.ensure：超过 maxBytes → CAS_TOO_LARGE，不创建任何对象/分片', () => {
  const root = join(freshDir(), 'cas');
  const store = new CasStore({ root, maxBytes: 4 });
  const okRef = store.ensure(Buffer.from('abcd'));
  assert.deepEqual(okRef, { sha256: sha256(Buffer.from('abcd')), size: 4 });
  const tooBig = Buffer.from('abcde');
  const err = catchErr(() => store.ensure(tooBig));
  assert.equal(err && err.code, R2B_INTERNAL_CODES.CAS_TOO_LARGE);
  assert.equal(existsSync(join(root, sha256(tooBig).slice(0, 2), sha256(tooBig))), false);
  assert.deepEqual(store.list().map((item) => item.sha256), [okRef.sha256]);
  assert.deepEqual(tmpFiles(root), []);

  // 空 store 上超限：连分片目录都不应创建
  const root2 = join(freshDir(), 'cas');
  const store2 = new CasStore({ root: root2, maxBytes: 2 });
  assert.equal(catchErr(() => store2.ensure(Buffer.from('abc'))).code, R2B_INTERNAL_CODES.CAS_TOO_LARGE);
  assert.deepEqual(listAll(root2), []);
});

test('CasStore.get：非法 hash → corrupt；合法但缺失 → missing', () => {
  const store = new CasStore({ root: join(freshDir(), 'cas') });
  const badRefs = [
    '', 'abc', 'z'.repeat(64), 'A'.repeat(64), `${'0'.repeat(63)}g`, `${'0'.repeat(65)}`,
    '../etc/passwd', '0'.repeat(64) + '\n', null, undefined, 123, {}, { sha256: 'zz' },
    { size: 3 }, { sha256: 123 },
  ];
  for (const bad of badRefs) {
    const got = store.get(bad);
    assert.equal(got.ok, false, `非法 ref 应 corrupt：${String(bad)}`);
    assert.equal(got.reason, 'corrupt', `非法 ref 应 corrupt：${String(bad)}`);
    if (bad !== undefined) assert.equal(store.verify(bad).ok, false);
  }
  const missingHash = sha256(Buffer.from('never-stored'));
  assert.deepEqual(store.get(missingHash), { ok: false, reason: 'missing' });
  assert.deepEqual(store.get({ sha256: missingHash, size: 12 }), { ok: false, reason: 'missing' });
  assert.deepEqual(store.verify(missingHash), { ok: false, reason: 'missing', error: undefined });
});

test('CasStore.get：对象字节被篡改 → corrupt（get 与 verify 一致）', () => {
  const root = join(freshDir(), 'cas');
  const store = new CasStore({ root });
  const data = Buffer.from('payload-12345678');
  const ref = store.ensure(data);
  const final = join(root, ref.sha256.slice(0, 2), ref.sha256);
  const tampered = Buffer.from(data);
  tampered[3] ^= 0x01;
  writeFileSync(final, tampered);

  const got = store.get(ref);
  assert.equal(got.ok, false);
  assert.equal(got.reason, 'corrupt');
  assert.equal(got.bytes, undefined, '损坏时不应返回 bytes');
  assert.equal(typeof got.error, 'string');
  const verified = store.verify(ref);
  assert.equal(verified.ok, false);
  assert.equal(verified.reason, 'corrupt');

  assert.equal(catchErr(() => store.ensure(data)).code, R2B_INTERNAL_CODES.CAS_CORRUPT);
  assert.deepEqual(readFileSync(final), tampered, 'ensure 不应覆盖已损坏对象');
});

test('CasStore.get：ref.size 不匹配 → corrupt（即使文件哈希正确）', () => {
  const root = join(freshDir(), 'cas');
  const store = new CasStore({ root });
  const data = Buffer.from('size-check');
  const ref = store.ensure(data);
  for (const size of [ref.size + 1, ref.size - 1, 0, String(ref.size), null]) {
    const got = store.get({ sha256: ref.sha256, size });
    assert.equal(got.ok, false, `size=${String(size)} 应 corrupt`);
    assert.equal(got.reason, 'corrupt', `size=${String(size)} 应 corrupt`);
  }
  assert.equal(store.get(ref).ok, true, '正确 size 应可读');
  assert.equal(store.get({ sha256: ref.sha256 }).ok, true, '省略 size 时仅按哈希/内容校验');
});

test('CasStore.get：对象超过 store.maxBytes → corrupt', () => {
  const root = join(freshDir(), 'cas');
  const small = new CasStore({ root, maxBytes: 8 });
  const big = Buffer.from('0123456789');
  const hash = sha256(big);
  mkdirSync(join(root, hash.slice(0, 2)), { recursive: true, mode: 0o700 });
  writeFileSync(join(root, hash.slice(0, 2), hash), big, { mode: 0o600 });
  const got = small.get(hash);
  assert.equal(got.ok, false);
  assert.equal(got.reason, 'corrupt');
});

test('CasStore：symlink 对象被拒绝（get → corrupt、ensure → CAS_CORRUPT），且不跟随/不覆盖', () => {
  const root = join(freshDir(), 'cas');
  const store = new CasStore({ root });
  const data = Buffer.from('symlink-victim');
  const hash = sha256(data);
  const shard = join(root, hash.slice(0, 2));
  mkdirSync(shard, { recursive: true, mode: 0o700 });
  const victimDir = freshDir('victim');
  const victim = join(victimDir, 'victim.txt');
  writeFileSync(victim, data);
  const linkPath = join(shard, hash);
  try {
    symlinkSync(victim, linkPath);
  } catch (err) {
    if (err && (err.code === 'EPERM' || err.code === 'EACCES' || err.code === 'ENOSYS')) {
      console.log('  [skip] 当前环境不允许创建 symlink，跳过 symlink 对象用例');
      return;
    }
    throw err;
  }
  assert.equal(lstatSync(linkPath).isSymbolicLink(), true);

  const got = store.get(hash);
  assert.equal(got.ok, false, '指向合法内容的 symlink 也必须被拒绝');
  assert.equal(got.reason, 'corrupt');
  assert.equal(store.verify(hash).ok, false);

  const err = catchErr(() => store.ensure(data));
  assert.equal(err && err.code, R2B_INTERNAL_CODES.CAS_CORRUPT, 'ensure 应拒绝 symlink 对象');
  assert.equal(lstatSync(linkPath).isSymbolicLink(), true, 'symlink 不应被替换');
  assert.deepEqual(readFileSync(victim), data, 'symlink 指向的目标不应被改写');
  assert.deepEqual(store.list(), [], 'list 不应把 symlink 当作对象');
  assert.deepEqual(tmpFiles(root), []);
});

test('CasStore.list：跳过 tmp、非对象文件名、symlink、非 2 位十六进制目录、前缀不符的文件', () => {
  const root = join(freshDir(), 'cas');
  const store = new CasStore({ root });
  const data = Buffer.from('listed-object');
  const ref = store.ensure(data);
  const shard = join(root, ref.sha256.slice(0, 2));

  writeFileSync(join(shard, `${ref.sha256}.abcdef012345.tmp`), 'tmp', { mode: 0o600 });
  writeFileSync(join(shard, 'README'), 'x');
  const otherPrefix = ref.sha256.slice(0, 2) === '00' ? '11' : '00';
  writeFileSync(join(shard, `${otherPrefix}${ref.sha256.slice(2)}`), 'wrong-prefix', { mode: 0o600 });
  mkdirSync(join(shard, 'a'.repeat(64)));
  const linkPrefix = ref.sha256.slice(0, 2) === 'bb' ? 'cc' : 'bb';
  const linkName = `${linkPrefix}${ref.sha256.slice(2)}`;
  symlinkSync(join(shard, ref.sha256), join(shard, linkName));

  // 根目录散落文件、错误目录名、错误前缀目录
  writeFileSync(join(root, 'stray'), 'x');
  writeFileSync(join(root, 'c'.repeat(64)), 'x');
  mkdirSync(join(root, 'zzz'));
  writeFileSync(join(root, 'zzz', '0'.repeat(64)), 'x');
  mkdirSync(join(root, 'zz'));
  writeFileSync(join(root, 'zz', '0'.repeat(64)), 'x');
  mkdirSync(join(root, '00'), { recursive: true });
  writeFileSync(join(root, '00', ref.sha256.slice(2)), 'prefix-mismatch');

  const items = store.list();
  assert.equal(items.length, 1, '只应列出正式对象');
  assert.equal(items[0].sha256, ref.sha256);
  assert.equal(items[0].size, data.length);
  assert.equal(typeof items[0].mtimeMs, 'number');
  assert.equal(items[0].sha256, sha256(data));
});

// ---------------------------------------------------------------------------
// withFileLockSync
// ---------------------------------------------------------------------------
// 已知缺陷（本次独立验收发现并上报 Lead，不在本脚本里做成会失败的用例，以免常驻套件抖动）：
// 陈旧锁接管是「读记录→判死→rmSync→重新 wx」的非原子序列。多个等待者同时接管同一死 PID 锁时，
// 后执行 rmSync 的一方可能删掉另一方刚创建的新锁，导致两个进程同时进入临界区（并在释放阶段
// 连环误删）。独立复现：8 个进程同时争抢一条死 PID 锁，120 轮中 19 轮出现临界区重叠；
// 用当前仓库版本复测 80 轮中 8 轮复现。修复需要原子接管（或改用 flock / 目录锁 + 令牌校验）。

test('withFileLockSync：获取后持锁内容为本进程 PID、锁文件 0600、目录 0700；返回 fn 结果并释放', () => {
  const dir = freshDir();
  const lockPath = lockPathIn(join(dir, 'nested'));
  let observed = null;
  const ret = withFileLockSync(lockPath, () => {
    observed = {
      content: readFileSync(lockPath, 'utf8'),
      mode: modeOf(lockPath),
    };
    return 'fn-result';
  });
  assert.equal(ret, 'fn-result');
  assert.deepEqual(observed, { content: `${process.pid}\n`, mode: 0o600 });
  assert.equal(existsSync(lockPath), false, '释放后锁文件应被删除');
  assert.equal(modeOf(dirname(lockPath)), 0o700, '锁目录应为 0700');
  assert.deepEqual(readdirSync(dirname(lockPath)), []);
});

test('withFileLockSync：释放后可重新获取；fn 抛错也会释放并原样上抛', () => {
  const dir = freshDir();
  const lockPath = lockPathIn(dir);
  assert.equal(withFileLockSync(lockPath, () => 'first'), 'first');
  assert.equal(existsSync(lockPath), false);
  assert.equal(withFileLockSync(lockPath, () => 'second'), 'second');
  assert.equal(existsSync(lockPath), false);
  const boom = new Error('fn-failed');
  const err = catchErr(() => withFileLockSync(lockPath, () => { throw boom; }));
  assert.equal(err, boom);
  assert.equal(existsSync(lockPath), false, 'fn 抛错后锁也应释放');
  assert.equal(withFileLockSync(lockPath, () => 'third'), 'third');
});

test('withFileLockSync：锁记录为本进程存活 PID → 等待至 FILE_LOCK_TIMEOUT，fn 不执行、锁不被误删', () => {
  const dir = freshDir();
  const lockPath = lockPathIn(dir);
  const record = `${process.pid}\n`;
  writeFileSync(lockPath, record, { mode: 0o600 });
  let called = false;
  const started = Date.now();
  const err = catchErr(() => withFileLockSync(lockPath, () => { called = true; }, { waitMs: 150, pollMs: 10 }));
  const elapsed = Date.now() - started;
  assert.equal(err && err.code, 'FILE_LOCK_TIMEOUT', '应报 FILE_LOCK_TIMEOUT');
  assert.equal(err.lockPath, lockPath);
  assert.equal(called, false, '未拿到锁时 fn 不应执行');
  assert.equal(readFileSync(lockPath, 'utf8'), record, '活 PID 锁应原样保留');
  assert.ok(elapsed >= 120, `应实际等待到超时（实测 ${elapsed}ms）`);
  assert.equal(existsSync(lockPath), true, '超时后不应删除活 PID 锁');
});

test('withFileLockSync：锁记录为其它存活进程 PID → 超时且不删除锁；该进程退出后锁可被接管', async () => {
  const dir = freshDir();
  const lockPath = lockPathIn(dir);
  const child = await spawnSleeper();
  const record = `${child.pid}\n`;
  try {
    writeFileSync(lockPath, record, { mode: 0o600 });
    let called = false;
    const err = catchErr(() => withFileLockSync(lockPath, () => { called = true; }, { waitMs: 100, pollMs: 10 }));
    assert.equal(err && err.code, 'FILE_LOCK_TIMEOUT');
    assert.equal(called, false);
    assert.equal(readFileSync(lockPath, 'utf8'), record, '其它进程的活 PID 锁不应被删除');
    assert.equal(existsSync(lockPath), true);
  } finally {
    // 子进程退出后，同一条锁记录应被视为陈旧并可接管（实际子进程已死）
    await killChild(child);
  }
  assert.throws(() => process.kill(child.pid, 0), (err) => err && err.code === 'ESRCH');
  let inside = null;
  const ret = withFileLockSync(lockPath, () => {
    inside = readFileSync(lockPath, 'utf8');
    return 'taken-over-after-exit';
  }, { waitMs: 200, pollMs: 10 });
  assert.equal(ret, 'taken-over-after-exit');
  assert.equal(inside, `${process.pid}\n`, '接管后锁记录应改写为本进程 PID');
  assert.equal(existsSync(lockPath), false, '接管并完成后应释放');
});

test('withFileLockSync：死 PID 记录可被接管，锁内容改写为本进程 PID，完成后释放', () => {
  const dead = spawnDeadPid();
  const dir = freshDir();
  const lockPath = lockPathIn(dir);
  writeFileSync(lockPath, `${dead}\n`, { mode: 0o600 });
  let inside = null;
  const ret = withFileLockSync(lockPath, () => {
    inside = readFileSync(lockPath, 'utf8');
    return 'dead-pid-taken';
  }, { waitMs: 100, pollMs: 5 });
  assert.equal(ret, 'dead-pid-taken');
  assert.equal(inside, `${process.pid}\n`, '接管后应写入本进程 PID');
  assert.equal(existsSync(lockPath), false);
  assert.deepEqual(readdirSync(dir), []);
});

test('withFileLockSync：空文件/畸形锁记录不被擅自删除（保守等待超时）', () => {
  // 注意：这也是崩溃/写入失败窗口的现状——进程在 openSync 之后、写满 PID 记录之前死掉，
  // 或 writeSync/fsyncSync 抛错，会留下一条永远无法接管的锁（每次调用都等到超时）。
  // 见验收报告“发现的问题”，不在本脚本里断言期望行为。
  const records = ['', 'not-a-pid\n', '123abc\n', `${process.pid}`, '0\n', '-5\n', '00\n', `${'9'.repeat(12)}\n`];
  for (const record of records) {
    const dir = freshDir();
    const lockPath = lockPathIn(dir);
    writeFileSync(lockPath, record, { mode: 0o600 });
    let called = false;
    const err = catchErr(() => withFileLockSync(lockPath, () => { called = true; }, { waitMs: 40, pollMs: 5 }));
    assert.equal(err && err.code, 'FILE_LOCK_TIMEOUT', `畸形记录应保守超时：${JSON.stringify(record)}`);
    assert.equal(called, false);
    assert.equal(readFileSync(lockPath, 'utf8'), record, `畸形记录应原样保留：${JSON.stringify(record)}`);
  }
});

test('withFileLockSync：waitMs: 0 遇活锁立即超时（不阻塞 sleep）', () => {
  const dir = freshDir();
  const lockPath = lockPathIn(dir);
  writeFileSync(lockPath, `${process.pid}\n`, { mode: 0o600 });
  const started = Date.now();
  const err = catchErr(() => withFileLockSync(lockPath, () => {}, { waitMs: 0 }));
  const elapsed = Date.now() - started;
  assert.equal(err && err.code, 'FILE_LOCK_TIMEOUT');
  assert.ok(elapsed < 100, `waitMs: 0 应立即超时（实测 ${elapsed}ms）`);
  assert.equal(readFileSync(lockPath, 'utf8'), `${process.pid}\n`);
});

// ---------------------------------------------------------------------------
// 综合故障注入：任何失败点都不留半写对象 / tmp
// ---------------------------------------------------------------------------

test('故障注入：各阶段抛错后目录中无半写/临时文件；最终重试发布唯一完整对象', () => {
  const root = join(freshDir(), 'cas');
  const store = new CasStore({ root });
  const data = Buffer.from('fault-sequence-object');
  const hash = sha256(data);
  const final = join(root, hash.slice(0, 2), hash);

  for (const hookName of ['casBeforeTempWrite', 'casAfterTempWrite', 'casBeforeRename']) {
    const boom = new Error(`seq:${hookName}`);
    assert.equal(catchErr(() => store.ensure(data, { [hookName]: () => { throw boom; } })), boom);
    assert.deepEqual(tmpFiles(root), [], `${hookName} 后不应有 tmp`);
    assert.equal(existsSync(final), false, `${hookName} 后不应有正式对象`);
    assert.deepEqual(store.list(), []);
  }
  const ref = store.ensure(data);
  assert.deepEqual(ref, { sha256: hash, size: data.length });
  assert.deepEqual(listAll(root), [`${hash.slice(0, 2)}/${hash}`], '成功发布后只有唯一正式对象文件');
  assert.deepEqual(store.get(ref).bytes, data);
});

test('故障注入（CAS hook 交替失败后成功）：写入只产生完整、可按哈希校验的对象', () => {
  const root = join(freshDir(), 'cas');
  const store = new CasStore({ root });
  const objects = [Buffer.from('one'), Buffer.from('two-two'), Buffer.from('three-three-three')];
  let round = 0;
  for (const data of objects) {
    const hookName = ['casAfterTempWrite', 'casBeforeRename', 'casBeforeTempWrite'][round % 3];
    round += 1;
    const boom = new Error(`fail-${round}`);
    assert.equal(catchErr(() => store.ensure(data, { [hookName]: () => { throw boom; } })), boom);
    const ref = store.ensure(data);
    assert.equal(ref.sha256, sha256(data));
    assert.equal(ref.size, data.length);
    const got = store.get(ref);
    assert.equal(got.ok, true);
    assert.deepEqual(got.bytes, data);
  }
  assert.equal(store.list().length, objects.length);
  for (const item of store.list()) {
    const got = store.get(item.sha256);
    assert.equal(got.ok, true);
    assert.equal(got.ref.size, item.size);
  }
  assert.deepEqual(tmpFiles(root), [], '最终不应残留任何 tmp');
});

// ---------------------------------------------------------------------------
// runner
// ---------------------------------------------------------------------------

async function main() {
  let passed = 0;
  let failed = 0;
  try {
    for (const { name, fn } of tests) {
      try {
        await fn();
        passed += 1;
        console.log(`ok - ${name}`);
      } catch (err) {
        failed += 1;
        console.error(`FAIL - ${name}`);
        console.error(err && err.stack ? err.stack : String(err));
      }
    }
  } finally {
    for (const child of children) {
      try { await killChild(child); } catch { /* ignore */ }
    }
    try { rmSync(TMP_ROOT, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  console.log(`\n${passed} pass / ${failed} fail`);
  if (failed > 0) process.exitCode = 1;
}

await main();
