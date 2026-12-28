#!/usr/bin/env node
// 共享案台 R2b WriterLease 验收（W2-1/W2-2）。
// 独立运行：node packages/dsh-workbench/verify-r2b-lease.mjs
// 不启动 DSH、不访问网络；只使用临时目录与临时子进程，退出前清理。
// 覆盖：字段/权限、busy/other-host、PID 存活（含 EPERM）、死 PID 未过期、TTL 精确边界与时钟回退、
// 过期接管、损坏租约、心跳更新/丢失、release 幂等与非自身 token 保护、公开状态不泄漏、
// 默认参数冒烟、真实定时器短 TTL 冒烟、真实子进程 kill -9 恢复、多进程并发仅一个 writer。

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LEASE_CODES, LEASE_DEFAULTS, LEASE_REASONS, WriterLease } from './lib/r2b-lease.js';
import { ensureDirSync, readJsonIfExists, writeJsonDurableSync } from './lib/r2b-internal.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const LEASE_MODULE_URL = pathToFileURL(join(HERE, 'lib', 'r2b-lease.js')).href;
const TMP_BASE = mkdtempSync(join(os.tmpdir(), 'r2b-lease-verify-'));
const T0 = 1_800_000_000_000;

let passed = 0;
let failed = 0;
const failures = [];
const children = new Set();

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    if (process.env.VERBOSE) console.log('✅ ' + name);
  } catch (err) {
    failed += 1;
    failures.push(name);
    console.error('❌ ' + name + '\n   ' + (err && err.stack ? err.stack.split('\n').slice(0, 4).join('\n   ') : String(err)));
  }
}

function makeRoot() {
  return mkdtempSync(join(TMP_BASE, 'root-'));
}

function makeClock(start = T0) {
  const clock = { t: start, now: () => clock.t };
  return clock;
}

function makeTimers() {
  const state = { created: [], cleared: [], nextId: 1 };
  return {
    state,
    setIntervalFn: (fn, ms) => {
      const handle = {
        id: state.nextId++,
        fn,
        ms,
        unrefCalled: false,
        unref() { handle.unrefCalled = true; },
      };
      state.created.push(handle);
      return handle;
    },
    clearIntervalFn: (handle) => { state.cleared.push(handle); },
  };
}

const leasePath = (root) => join(root, 'writer.lease');
const leaseBytes = (root) => readFileSync(leasePath(root));
const readLease = (root) => readJsonIfExists(leasePath(root));
const writeLease = (root, record) => {
  ensureDirSync(root, 0o700);
  writeJsonDurableSync(leasePath(root), record);
};

/** 属于“某主机 + 某 PID”的合法租约夹具。 */
function fixture({ token, pid, hostname = 'host-a', heartbeatAt = T0, acquiredAt = T0 - 1000 } = {}) {
  return {
    schemaVersion: 1,
    token,
    pid,
    hostname,
    acquiredAt: new Date(acquiredAt).toISOString(),
    heartbeatAt: new Date(heartbeatAt).toISOString(),
  };
}

function spawnIdle() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], { stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => { children.add(child); resolve(child); });
  });
}

function spawnExited() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
    child.once('error', reject);
    child.once('exit', () => resolve(child.pid));
  });
}

function killChild(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      children.delete(child);
      resolve();
      return;
    }
    const done = () => { children.delete(child); resolve(); };
    child.once('exit', done);
    try { child.kill('SIGKILL'); } catch { done(); }
  });
}

/** 读取子进程 stdout 的第一行 JSON（用于跨进程 acquire 结果）。 */
function readFirstLine(child, timeoutMs = 8000, label = '子进程') {
  return new Promise((resolve, reject) => {
    if (!child.stdout) { reject(new Error(`${label} 没有 stdout`)); return; }
    let buf = '';
    let errBuf = '';
    const timer = setTimeout(() => {
      reject(new Error(`${label} 未在 ${timeoutMs}ms 内输出结果；stdout=${buf}`));
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    if (child.stderr) {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (d) => { errBuf += d; });
    }
    child.stdout.on('data', (d) => {
      buf += d;
      const i = buf.indexOf('\n');
      if (i >= 0) {
        clearTimeout(timer);
        resolve(buf.slice(0, i));
      }
    });
    child.once('exit', (code, signal) => {
      if (!buf.includes('\n')) {
        clearTimeout(timer);
        reject(new Error(`${label} 提前退出 code=${code} signal=${signal} stderr=${errBuf.trim()}`));
      }
    });
    child.once('error', (err) => { clearTimeout(timer); reject(err); });
  });
}

async function main() {
  // 1. 获取租约：字段、0600、root 0700
  await test('acquire：写入 schemaVersion:1 全部字段，lease 0600、root 0700', async () => {
    const parent = makeRoot();
    const root = join(parent, 'side-workbench'); // 不存在，由构造/获取创建
    const clock = makeClock();
    const lease = new WriterLease({ root, hostname: 'host-a', pid: 734012345, now: clock.now, ttlMs: 1000, heartbeatMs: 100 });
    const res = await lease.acquire();
    assert.deepEqual(res, { mode: 'writer', reason: 'writer', takeover: false });
    assert.deepEqual(lease.getStatus(), { mode: 'writer', reason: 'writer', writable: true, takeover: false });
    assert.equal(lease.getStatus().writable, true);
    assert.equal(lease.isWritable(), true);
    const rec = readLease(root);
    const iso = new Date(T0).toISOString();
    assert.deepEqual(Object.keys(rec).sort(), ['acquiredAt', 'heartbeatAt', 'hostname', 'pid', 'schemaVersion', 'token']);
    assert.equal(rec.schemaVersion, 1);
    assert.match(rec.token, /^[0-9a-f]{48}$/);
    assert.equal(rec.pid, 734012345);
    assert.equal(rec.hostname, 'host-a');
    assert.equal(rec.acquiredAt, iso);
    assert.equal(rec.heartbeatAt, iso);
    if (process.platform !== 'win32') {
      assert.equal(statSync(leasePath(root)).mode & 0o777, 0o600, 'writer.lease 权限应为 0600');
      assert.equal(statSync(root).mode & 0o777, 0o700, 'root 权限应为 0700');
    }
    await lease.release();
    assert.equal(existsSync(leasePath(root)), false);
  });

  // 2. 第二个实例只读 busy；同进程重复 acquire 幂等；释放后可重新成为 writer
  await test('第二个实例只读 busy 且不写 lease；同进程 token 匹配幂等；同 PID 不同实例 busy', async () => {
    const child = await spawnIdle();
    try {
      const root = makeRoot();
      const clock = makeClock();
      const first = new WriterLease({ root, hostname: 'host-a', pid: child.pid, now: clock.now, ttlMs: 100, heartbeatMs: 50 });
      const second = new WriterLease({ root, hostname: 'host-a', pid: process.pid, now: clock.now, ttlMs: 100, heartbeatMs: 50 });
      assert.deepEqual(await first.acquire(), { mode: 'writer', reason: 'writer', takeover: false });
      const beforeBytes = leaseBytes(root);
      const beforeToken = readLease(root).token;

      // 即使时钟前进远超 TTL，只要同机 PID 存活 → busy，不接管（lease 字节不变）。
      clock.t = T0 + 10_000;
      const res = await second.acquire();
      assert.deepEqual(res, { mode: 'readonly', reason: 'busy', takeover: false });
      assert.equal(second.isWritable(), false);
      assert.deepEqual(second.getStatus(), { mode: 'readonly', reason: 'busy', writable: false, takeover: false });
      assert.deepEqual(leaseBytes(root), beforeBytes, '只读实例不得改写 lease');

      // assertWritable：busy → WRITER_BUSY，用户可读消息带下一步，且不写文件。
      await assert.rejects(
        () => second.assertWritable(),
        (err) => {
          assert.equal(err.code, LEASE_CODES.WRITER_BUSY);
          assert.match(err.message, /等待/);
          assert.match(err.message, /重启/);
          assert.match(err.message, /诊断/);
          assert.equal(err.reason, LEASE_REASONS.BUSY);
          return true;
        },
      );
      assert.deepEqual(leaseBytes(root), beforeBytes, 'assertWritable 不得写文件');

      // 同一实例重复 acquire：token 仍匹配 → 幂等 writer，token/acquiredAt 保持，heartbeatAt 刷新。
      clock.t = T0 + 20_000;
      assert.deepEqual(await first.acquire(), { mode: 'writer', reason: 'writer', takeover: false });
      const after = readLease(root);
      assert.equal(after.token, beforeToken);
      assert.equal(after.acquiredAt, new Date(T0).toISOString());
      assert.equal(after.heartbeatAt, new Date(T0 + 20_000).toISOString());
      assert.equal(first.isWritable(), true);

      // 释放后第二实例重新 acquire 成为 writer。
      assert.equal(await first.release(), true);
      assert.equal(existsSync(leasePath(root)), false);
      assert.deepEqual(await second.acquire(), { mode: 'writer', reason: 'writer', takeover: false });
      assert.equal(readLease(root).pid, process.pid);
      await second.release();

      // 同一进程、相同 PID、不同 token 的两个实例：第二个必须是 busy。
      const rootSame = makeRoot();
      const a = new WriterLease({ root: rootSame, hostname: 'host-a', pid: process.pid, now: clock.now, ttlMs: 1000, heartbeatMs: 100 });
      const b = new WriterLease({ root: rootSame, hostname: 'host-a', pid: process.pid, now: clock.now, ttlMs: 1000, heartbeatMs: 100 });
      assert.deepEqual(await a.acquire(), { mode: 'writer', reason: 'writer', takeover: false });
      assert.deepEqual(await b.acquire(), { mode: 'readonly', reason: 'busy', takeover: false });
      await a.release();
    } finally {
      await killChild(child);
    }
  });

  // 3. 跨主机 other-host（即使过期 + 死 PID 也不接管）
  await test('跨主机 → other-host，即使心跳过期且 PID 不存在也不接管', async () => {
    const dead = await spawnExited();
    const root = makeRoot();
    const clock = makeClock();
    const token0 = '1'.repeat(48);
    writeLease(root, fixture({ token: token0, pid: dead, hostname: 'host-a', heartbeatAt: T0 - 5000, acquiredAt: T0 - 10_000 }));
    const beforeBytes = leaseBytes(root);
    clock.t = T0 + 1_000_000;
    const other = new WriterLease({ root, hostname: 'host-b', pid: process.pid, now: clock.now, ttlMs: 100, heartbeatMs: 50 });
    assert.deepEqual(await other.acquire(), { mode: 'readonly', reason: 'other-host', takeover: false });
    assert.equal(other.isWritable(), false);
    assert.deepEqual(await other.acquire(), { mode: 'readonly', reason: 'other-host', takeover: false }, '重复 acquire 仍为 other-host');
    assert.deepEqual(other.getStatus(), { mode: 'readonly', reason: 'other-host', writable: false, takeover: false });
    assert.deepEqual(leaseBytes(root), beforeBytes, '跨主机不得改写 lease');
    assert.equal(readLease(root).token, token0);
    await assert.rejects(
      () => other.assertWritable(),
      (err) => {
        assert.equal(err.code, LEASE_CODES.WRITER_HELD_OTHER_HOST);
        assert.match(err.message, /等待/);
        assert.match(err.message, /重启/);
        assert.match(err.message, /导出/);
        assert.match(err.message, /诊断/);
        return true;
      },
    );
    assert.deepEqual(leaseBytes(root), beforeBytes);
    assert.equal(JSON.stringify(other.getStatus()).includes('host-a'), false);
    assert.equal(JSON.stringify(other.getStatus()).includes('host-b'), false);
  });

  // 4. 同机 PID 存活不接管（含 EPERM 视为存活）
  await test('同机 PID 存活（EPERM 也视为存活）且心跳过期也不接管：pid 1 → busy', async () => {
    if (process.platform === 'win32') return; // Windows 不保证 pid 1 语义
    const root = makeRoot();
    const clock = makeClock();
    const token0 = '2'.repeat(48);
    writeLease(root, fixture({ token: token0, pid: 1, hostname: 'host-a', heartbeatAt: T0 - 100_000, acquiredAt: T0 - 200_000 }));
    const lease = new WriterLease({ root, hostname: 'host-a', pid: 734012351, now: clock.now, ttlMs: 100, heartbeatMs: 50 });
    assert.deepEqual(await lease.acquire(), { mode: 'readonly', reason: 'busy', takeover: false });
    assert.equal(readLease(root).token, token0, '不得接管存活 PID 的租约');
    assert.equal(lease.isWritable(), false);
    await assert.rejects(() => lease.assertWritable(), (err) => err.code === LEASE_CODES.WRITER_BUSY);
  });

  // 5. 同机 PID 死但未过期不接管；TTL 精确边界；时钟回退；过期接管
  await test('同机死 PID：未过期/恰好 TTL/时钟回退 → busy；TTL+1 → takeover', async () => {
    const dead = await spawnExited();
    const root = makeRoot();
    const token0 = 'b'.repeat(48);
    // heartbeatAt = T0 - 50，ttlMs = 100 → T0 时 age = 50。
    writeLease(root, fixture({ token: token0, pid: dead, hostname: 'host-a', heartbeatAt: T0 - 50, acquiredAt: T0 - 5000 }));
    let nowMs = T0;
    const lease = new WriterLease({ root, hostname: 'host-a', pid: 734012349, now: () => nowMs, ttlMs: 100, heartbeatMs: 50 });
    const assetBusy = (label) => {
      assert.equal(readLease(root).token, token0, label + '：不得改写 lease');
      assert.equal(lease.isWritable(), false);
    };
    assert.deepEqual(await lease.acquire(), { mode: 'readonly', reason: 'busy', takeover: false }, '未过期（age 50 < 100）');
    assetBusy('未过期');

    nowMs = T0 + 50; // age = 100 == ttlMs → 仍未过期
    assert.deepEqual(await lease.acquire(), { mode: 'readonly', reason: 'busy', takeover: false }, '恰好 TTL 边界仍 busy');
    assetBusy('恰好 TTL');

    nowMs = T0 - 1000; // 时钟回退 → age 为负 → 不接管
    assert.deepEqual(await lease.acquire(), { mode: 'readonly', reason: 'busy', takeover: false }, '时钟回退不接管');
    assetBusy('时钟回退');

    nowMs = T0 + 51; // age = 101 > 100 且同机 PID 不存在 → 接管
    const res = await lease.acquire();
    assert.deepEqual(res, { mode: 'writer', reason: 'writer', takeover: true });
    const rec = readLease(root);
    assert.notEqual(rec.token, token0);
    assert.match(rec.token, /^[0-9a-f]{48}$/);
    assert.equal(rec.pid, 734012349);
    assert.equal(rec.hostname, 'host-a');
    assert.equal(rec.acquiredAt, new Date(nowMs).toISOString());
    assert.equal(rec.heartbeatAt, new Date(nowMs).toISOString());
    assert.deepEqual(lease.getStatus(), { mode: 'writer', reason: 'writer', writable: true, takeover: true });
    assert.equal(lease.isWritable(), true);
    assert.equal(await lease.release(), true);
    assert.deepEqual(lease.getStatus(), { mode: null, reason: null, writable: false, takeover: false });
  });

  // 6. lease 不存在/无法解析/字段非法 → 自身为 writer（不标记 takeover）
  await test('lease 不存在/损坏/字段非法 → 写自身租约成为 writer，takeover:false', async () => {
    const valid = fixture({ token: 'e'.repeat(48), pid: 999999, hostname: 'host-a', heartbeatAt: T0, acquiredAt: T0 });
    const cases = [
      ['非法 JSON', '{not json'],
      ['空文件', ''],
      ['schemaVersion 非 1', JSON.stringify({ ...valid, schemaVersion: 2 })],
      ['heartbeatAt 非法', JSON.stringify({ ...valid, heartbeatAt: 'not-a-date' })],
      ['acquiredAt 非法', JSON.stringify({ ...valid, acquiredAt: 12345 })],
      ['token 为空字符串', JSON.stringify({ ...valid, token: '' })],
      ['pid 非法', JSON.stringify({ ...valid, pid: 0 })],
      ['主机字段缺失', JSON.stringify({ schemaVersion: 1, token: 'x', pid: 1, acquiredAt: new Date(T0).toISOString(), heartbeatAt: new Date(T0).toISOString() })],
    ];
    for (const [label, content] of cases) {
      const root = makeRoot();
      ensureDirSync(root, 0o700);
      writeFileSync(leasePath(root), content, { mode: 0o600 });
      const lease = new WriterLease({ root, hostname: 'host-a', pid: 734012350, now: () => T0, ttlMs: 100, heartbeatMs: 50 });
      const res = await lease.acquire();
      assert.deepEqual(res, { mode: 'writer', reason: 'writer', takeover: false }, label);
      const rec = readLease(root);
      assert.match(rec.token, /^[0-9a-f]{48}$/, label + '：应重写为有效租约');
      assert.equal(rec.pid, 734012350, label);
      assert.equal(rec.hostname, 'host-a', label);
      assert.equal(lease.isWritable(), true, label);
      await lease.release();
    }
    // lease 不存在
    const freshRoot = makeRoot();
    const missing = new WriterLease({ root: freshRoot, hostname: 'host-a', pid: 734012350, now: () => T0, ttlMs: 100, heartbeatMs: 50 });
    assert.deepEqual(await missing.acquire(), { mode: 'writer', reason: 'writer', takeover: false });
    assert.equal(readLease(freshRoot).pid, 734012350);
    await missing.release();
  });

  // 7. 心跳更新
  await test('heartbeat：仅更新 heartbeatAt，保留 token/acquiredAt；未持有时返回 false 且不写文件', async () => {
    const root = makeRoot();
    const clock = makeClock();
    const lease = new WriterLease({ root, hostname: 'host-a', pid: 734012346, now: clock.now, ttlMs: 1000, heartbeatMs: 100 });
    assert.equal(await lease.heartbeat(), false, 'acquire 前 heartbeat 应返回 false');
    assert.equal(lease.isWritable(), false);
    assert.equal(existsSync(leasePath(root)), false, 'acquire 前 heartbeat 不得写文件');
    await lease.acquire();
    const before = readLease(root);
    clock.t = T0 + 3000;
    assert.equal(await lease.heartbeat(), true);
    const after = readLease(root);
    assert.equal(after.token, before.token);
    assert.equal(after.acquiredAt, before.acquiredAt);
    assert.equal(after.pid, before.pid);
    assert.equal(after.hostname, before.hostname);
    assert.equal(after.heartbeatAt, new Date(T0 + 3000).toISOString());
    assert.equal(lease.isWritable(), true);
    assert.deepEqual(lease.getStatus(), { mode: 'writer', reason: 'writer', writable: true, takeover: false });
    await lease.release();
  });

  // 8. 心跳丢 token / lease 丢失 → lost、停定时器、isWritable false
  await test('心跳丢 token 或 lease 丢失 → 标记 lost、停止定时器、isWritable 立即 false', async () => {
    const root = makeRoot();
    const clock = makeClock();
    const timers = makeTimers();
    const lease = new WriterLease({
      root, hostname: 'host-a', pid: 734012347, now: clock.now, ttlMs: 1000, heartbeatMs: 100,
      setIntervalFn: timers.setIntervalFn, clearIntervalFn: timers.clearIntervalFn,
    });
    await lease.acquire();
    assert.equal(lease.startHeartbeat(), true);
    assert.equal(timers.state.created.length, 1);
    assert.equal(timers.state.created[0].ms, 100);
    assert.equal(timers.state.created[0].unrefCalled, true, '心跳定时器应 unref');
    assert.equal(lease.startHeartbeat(), true, '重复 start 幂等');
    assert.equal(timers.state.created.length, 1, '重复 start 不重复注册定时器');

    // 模拟 lease 被其他 writer 接管（token 不再属于本实例）。
    const otherToken = 'c'.repeat(48);
    const cur = readLease(root);
    writeJsonDurableSync(leasePath(root), { ...cur, token: otherToken, pid: process.ppid });
    // 触发定时器回调 → heartbeat 校验 token 失败。
    timers.state.created[0].fn();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(lease.isWritable(), false, '心跳失败后 isWritable 立即 false');
    assert.deepEqual(lease.getStatus(), { mode: 'readonly', reason: 'lost', writable: false, takeover: false });
    assert.equal(timers.state.cleared.length, 1, '心跳失败应停止定时器');
    assert.equal(timers.state.cleared[0], timers.state.created[0]);
    assert.equal(lease.startHeartbeat(), false, 'lost 后不得重新启动心跳');
    assert.equal(timers.state.created.length, 1);
    // 非所有者的 release 不得删除他人 lease。
    assert.equal(await lease.release(), false);
    assert.equal(readLease(root).token, otherToken);
    await assert.rejects(
      () => lease.assertWritable(),
      (err) => err.code === LEASE_CODES.READ_ONLY_INSTANCE && /重启/.test(err.message) && /诊断/.test(err.message),
    );

    // lease 被删除（丢失）→ heartbeat false、lost。
    const root2 = makeRoot();
    const lease2 = new WriterLease({ root: root2, hostname: 'host-a', pid: 734012348, now: clock.now, ttlMs: 1000, heartbeatMs: 100 });
    await lease2.acquire();
    rmSync(leasePath(root2));
    assert.equal(await lease2.heartbeat(), false);
    assert.equal(lease2.isWritable(), false);
    assert.deepEqual(lease2.getStatus(), { mode: 'readonly', reason: 'lost', writable: false, takeover: false });
    assert.equal(await lease2.release(), false);
    assert.equal(existsSync(leasePath(root2)), false, '丢失后 release 不得重建 lease');
  });

  // 9. release 幂等、不删非自身 token
  await test('release：仅 token 匹配时删除，重复调用幂等，不删非自身 token；释放后他人可成为 writer', async () => {
    const root = makeRoot();
    const clock = makeClock();
    const a = new WriterLease({ root, hostname: 'host-a', pid: process.pid, now: clock.now, ttlMs: 1000, heartbeatMs: 100 });
    const b = new WriterLease({ root, hostname: 'host-a', pid: process.pid, now: clock.now, ttlMs: 1000, heartbeatMs: 100 });
    await a.acquire();
    const tokenA = readLease(root).token;
    assert.deepEqual(await b.acquire(), { mode: 'readonly', reason: 'busy', takeover: false });
    assert.equal(await b.release(), false, '只读实例 release 不应删除他人 lease');
    assert.equal(readLease(root).token, tokenA);

    // 模拟 token 不匹配（别的写者占用 lease）：a 的 release 不得删除。
    const otherToken = 'd'.repeat(48);
    writeJsonDurableSync(leasePath(root), { ...readLease(root), token: otherToken });
    assert.equal(await a.release(), false);
    assert.equal(readLease(root).token, otherToken, 'token 不匹配不得删除 lease');
    assert.equal(a.isWritable(), false);
    assert.equal(await a.release(), false, '重复 release 幂等');
    assert.equal(readLease(root).token, otherToken);

    // 正常释放：删除自身 lease，重复释放幂等，不重建文件。
    const root2 = makeRoot();
    const c = new WriterLease({ root: root2, hostname: 'host-a', pid: process.pid, now: clock.now, ttlMs: 1000, heartbeatMs: 100 });
    await c.acquire();
    assert.equal(existsSync(leasePath(root2)), true);
    assert.equal(await c.release(), true);
    assert.equal(existsSync(leasePath(root2)), false);
    assert.equal(await c.release(), false);
    assert.equal(existsSync(leasePath(root2)), false);
    assert.deepEqual(c.getStatus(), { mode: null, reason: null, writable: false, takeover: false });
    assert.equal(await c.heartbeat(), false);
    assert.equal(existsSync(leasePath(root2)), false, '释放后 heartbeat 不得重建 lease');
    // 释放后其他实例可成为 writer。
    const d = new WriterLease({ root: root2, hostname: 'host-a', pid: process.pid, now: clock.now, ttlMs: 1000, heartbeatMs: 100 });
    assert.deepEqual(await d.acquire(), { mode: 'writer', reason: 'writer', takeover: false });
    await d.release();
  });

  // 10. 公开状态/错误不泄漏 token、pid、hostname、绝对路径
  await test('公开状态与错误不泄漏 token/pid/hostname/绝对路径', async () => {
    const root = join(makeRoot(), 'secret-root-xyz');
    const HOST = 'host-secret-abc';
    const PID = 734012345;
    const clock = makeClock();
    const lease = new WriterLease({ root, hostname: HOST, pid: PID, now: clock.now, ttlMs: 1000, heartbeatMs: 100 });
    const acq = await lease.acquire();
    const rec = readLease(root);
    const status = lease.getStatus();
    assert.deepEqual(Object.keys(status).sort(), ['mode', 'reason', 'takeover', 'writable']);
    assert.deepEqual(Object.keys(acq).sort(), ['mode', 'reason', 'takeover']);
    const secrets = [rec.token, String(PID), HOST, root, 'writer.lease'];
    const writerBlob = JSON.stringify(status) + JSON.stringify(acq);
    for (const secret of secrets) assert.equal(writerBlob.includes(secret), false, `writer 公开状态泄漏：${secret}`);

    const other = new WriterLease({ root, hostname: HOST, pid: process.pid, now: clock.now, ttlMs: 1000, heartbeatMs: 100 });
    const busy = await other.acquire();
    assert.equal(busy.reason, 'busy');
    const busyBlob = JSON.stringify(busy) + JSON.stringify(other.getStatus());
    for (const secret of secrets) assert.equal(busyBlob.includes(secret), false, `busy 公开状态泄漏：${secret}`);

    let captured = null;
    try {
      await other.assertWritable();
    } catch (err) {
      captured = err;
    }
    assert.ok(captured, 'busy 实例 assertWritable 应抛错');
    assert.equal(captured.code, LEASE_CODES.WRITER_BUSY);
    assert.equal(captured.reason, 'busy');
    assert.deepEqual(Object.keys(captured).sort(), ['code', 'reason'], '错误对象仅带公开字段');
    const errBlob = captured.message + '\n' + JSON.stringify(captured);
    for (const secret of secrets) assert.equal(errBlob.includes(secret), false, `错误信息泄漏：${secret}`);
    assert.equal(String(captured.stack).includes(rec.token), false);
  });

  // 11. 默认参数冒烟（ttl 15000 / 心跳 5000 / 锁等待 500）
  await test('默认参数冒烟：ttlMs=15000、heartbeatMs=5000、lockWaitMs=500，定时器工作', async () => {
    assert.deepEqual(LEASE_DEFAULTS, { ttlMs: 15000, heartbeatMs: 5000, lockWaitMs: 500 });
    const root = makeRoot();
    const clock = makeClock();
    const timers = makeTimers();
    const lease = new WriterLease({
      root, hostname: 'host-a', pid: 734012352, now: clock.now,
      setIntervalFn: timers.setIntervalFn, clearIntervalFn: timers.clearIntervalFn,
    });
    assert.equal(lease.ttlMs, 15000);
    assert.equal(lease.heartbeatMs, 5000);
    assert.equal(lease.lockWaitMs, 500);
    assert.deepEqual(await lease.acquire(), { mode: 'writer', reason: 'writer', takeover: false });
    assert.equal(lease.startHeartbeat(), true);
    assert.equal(timers.state.created.length, 1);
    assert.equal(timers.state.created[0].ms, 5000);
    const t0Rec = readLease(root);
    clock.t = T0 + 5000;
    timers.state.created[0].fn();
    await new Promise((resolve) => setImmediate(resolve));
    const t1Rec = readLease(root);
    assert.equal(t1Rec.token, t0Rec.token);
    assert.equal(t1Rec.acquiredAt, t0Rec.acquiredAt);
    assert.equal(t1Rec.heartbeatAt, new Date(T0 + 5000).toISOString());
    assert.equal(lease.isWritable(), true);
    lease.stopHeartbeat();
    lease.stopHeartbeat();
    assert.equal(timers.state.cleared.length, 1, 'stopHeartbeat 幂等');
    assert.equal(await lease.release(), true);
  });

  // 12. 真实定时器短 TTL/心跳冒烟
  await test('真实定时器短 TTL/心跳冒烟：心跳推进，死 PID 未过期时竞争者 busy', async () => {
    const dead = await spawnExited();
    const root = makeRoot();
    const lease = new WriterLease({ root, hostname: 'host-a', pid: dead, ttlMs: 200, heartbeatMs: 30 });
    assert.deepEqual(await lease.acquire(), { mode: 'writer', reason: 'writer', takeover: false });
    const first = readLease(root);
    assert.equal(lease.startHeartbeat(), true);
    await delay(260);
    const later = readLease(root);
    assert.equal(later.token, first.token);
    assert.equal(later.acquiredAt, first.acquiredAt);
    assert.notEqual(later.heartbeatAt, first.heartbeatAt, '心跳应推进 heartbeatAt');
    assert.ok(Date.parse(later.heartbeatAt) > Date.parse(first.heartbeatAt));
    assert.equal(lease.isWritable(), true);
    // 竞争者：lease 的 PID（dead）不存在，但心跳新鲜（<= ttl 200ms）→ busy，不接管。
    const competitor = new WriterLease({ root, hostname: 'host-a', pid: process.pid, ttlMs: 200, heartbeatMs: 30 });
    assert.deepEqual(await competitor.acquire(), { mode: 'readonly', reason: 'busy', takeover: false });
    lease.stopHeartbeat();
    assert.equal(await lease.heartbeat(), true);
    assert.equal(await lease.release(), true);
  });

  // 13. 真实子进程 kill -9：PID 存活 busy → 刚退出未过期 busy → TTL 过期 takeover
  await test('真实子进程 kill -9：存活时 busy、刚退出未过期 busy、过期后 takeover', async () => {
    const root = makeRoot();
    const childScript = [
      `import { WriterLease } from ${JSON.stringify(LEASE_MODULE_URL)};`,
      "import os from 'node:os';",
      `const lease = new WriterLease({ root: ${JSON.stringify(root)}, hostname: os.hostname(), ttlMs: 800, heartbeatMs: 50 });`,
      'const result = await lease.acquire();',
      "if (!lease.startHeartbeat()) { process.stderr.write('heartbeat start failed\\n'); process.exit(2); }",
      "process.stdout.write(JSON.stringify({ pid: process.pid, result }) + '\\n');",
      'setInterval(() => {}, 1000);',
    ].join('\n');
    const child = spawn(process.execPath, ['--input-type=module', '-e', childScript], { stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(child);
    const line = await readFirstLine(child, 8000, 'writer 子进程');
    const started = JSON.parse(line);
    assert.equal(started.result.mode, 'writer');
    assert.equal(started.pid, child.pid);
    const childLease = readLease(root);
    assert.equal(childLease.pid, child.pid);
    assert.equal(childLease.hostname, os.hostname());
    assert.equal(childLease.token.length, 48);

    const parent = new WriterLease({ root, ttlMs: 800, heartbeatMs: 50 });
    assert.deepEqual(await parent.acquire(), { mode: 'readonly', reason: 'busy', takeover: false }, '子进程存活 → busy');

    // kill -9：真实崩溃（无 release、无清理）。
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGKILL');
    await exited;
    children.delete(child);

    // 刚退出、心跳尚未过期（心跳周期 50ms，TTL 800ms）→ 仍 busy，不提前接管。
    assert.deepEqual(await parent.acquire(), { mode: 'readonly', reason: 'busy', takeover: false }, '刚退出未过期 → busy');
    assert.equal(readLease(root).token, childLease.token);

    // 等到心跳过期（>800ms）→ takeover。
    const deadline = Date.now() + 5000;
    let takeover = null;
    while (Date.now() < deadline) {
      await delay(60);
      const res = await parent.acquire();
      if (res.mode === 'writer') { takeover = res; break; }
      assert.equal(res.reason, 'busy');
      assert.equal(readLease(root).token, childLease.token, '未过期不得改写 lease');
    }
    assert.ok(takeover, '5s 内未能在崩溃进程 TTL 过期后接管');
    assert.deepEqual(takeover, { mode: 'writer', reason: 'writer', takeover: true });
    const nowRec = readLease(root);
    assert.equal(nowRec.pid, process.pid);
    assert.equal(nowRec.hostname, os.hostname());
    assert.notEqual(nowRec.token, childLease.token);
    assert.deepEqual(parent.getStatus(), { mode: 'writer', reason: 'writer', writable: true, takeover: true });
    assert.equal(await parent.release(), true);
  });

  // 14. 多进程并发 acquire：最多一个 writer
  await test('多进程并发 acquire（4 进程）：恰好一个 writer、三个 readonly busy', async () => {
    const root = makeRoot();
    const mkScript = (name) => [
      `import { WriterLease } from ${JSON.stringify(LEASE_MODULE_URL)};`,
      "import os from 'node:os';",
      `const lease = new WriterLease({ root: ${JSON.stringify(root)}, hostname: os.hostname(), ttlMs: 15000, heartbeatMs: 5000, lockWaitMs: 5000 });`,
      'const result = await lease.acquire();',
      `process.stdout.write(JSON.stringify({ name: ${JSON.stringify(name)}, pid: process.pid, result }) + '\\n');`,
      'setInterval(() => {}, 1000);',
    ].join('\n');
    const handles = [0, 1, 2, 3].map((i) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', mkScript('c' + i)], { stdio: ['ignore', 'pipe', 'pipe'] });
      children.add(child);
      return child;
    });
    try {
      const lines = await Promise.all(handles.map((child, i) => readFirstLine(child, 12000, `并发子进程 c${i}`)));
      const results = lines.map((line, i) => ({ ...JSON.parse(line), pid: handles[i].pid }));
      const writers = results.filter((r) => r.result.mode === 'writer');
      const readonly = results.filter((r) => r.result.mode === 'readonly');
      assert.equal(writers.length, 1, '必须恰好一个 writer：' + JSON.stringify(results.map((r) => r.result)));
      assert.equal(readonly.length, 3);
      for (const r of readonly) {
        assert.equal(r.result.reason, 'busy', '竞争失败者应为 readonly busy');
        assert.equal(r.result.takeover, false);
      }
      for (const r of results) {
        assert.equal('token' in r.result, false, '子进程 acquire 公开结果不得含 token');
      }
      const rec = readLease(root);
      assert.equal(rec.pid, writers[0].pid, 'lease 应属于唯一 writer 子进程');
      assert.equal(rec.hostname, os.hostname());
    } finally {
      await Promise.all(handles.map((child) => killChild(child)));
    }
  });
}

try {
  await main();
} catch (err) {
  failed += 1;
  failures.push('验收脚本异常终止');
  console.error('❌ 验收脚本异常终止\n   ' + (err && err.stack ? err.stack.split('\n').slice(0, 6).join('\n   ') : String(err)));
} finally {
  await Promise.all([...children].map((child) => killChild(child)));
  try { rmSync(TMP_BASE, { recursive: true, force: true }); } catch { /* 清理失败不影响结果 */ }
}

if (failures.length > 0) {
  console.error('\n失败项：');
  for (const name of failures) console.error(' - ' + name);
}
console.log(`\n${passed} pass / ${failed} fail`);
if (failed > 0) process.exitCode = 1;
