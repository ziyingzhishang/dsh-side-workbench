// R2b W2-1/W2-2：WriterLease 单写者租约（$DSH_HOME/side-workbench/writer.lease）。
//
// - 读写全部经 r2b-internal 的内部适配器（耐久写：tmp+fsync+rename+dir fsync，0600）。
// - 读改写临界区用 withFileLockSync（<root>/writer.lease.lock，短等待）；只读路径不写文件。
// - 公开状态仅含 mode/reason/writable/takeover，绝不暴露 token、pid、hostname、绝对路径。
// - 获取规则（R2b 契约 §4）：lease 不存在/无法解析 → 自身为 writer；跨主机 → other-host；
//   同机 PID 存活（含 EPERM）→ busy；同机 PID 已退出（ESRCH）但未过 TTL → busy；
//   同机 PID 已退出且心跳过期 → 接管并标记 takeover。
// - 心跳/释放均先核对 token；任何心跳失败立即禁止新写，并要求显式重新 acquire。

import { randomBytes } from 'node:crypto';
import os from 'node:os';
import { join, resolve } from 'node:path';
import {
  ensureDirSync, readJsonIfExists, unlinkDurableSync, withFileLockSync, writeJsonDurableSync,
} from './r2b-internal.js';

/** 公开 reason 取值；同时提供大写常量键与小写别名（`LEASE_REASONS.BUSY === LEASE_REASONS.busy`）。 */
export const LEASE_REASONS = Object.freeze({
  WRITER: 'writer',
  BUSY: 'busy',
  OTHER_HOST: 'other-host',
  UNPARSEABLE: 'unparseable',
  LOST: 'lost',
  NO_MARKER: 'no-marker',
  MIGRATION_IN_PROGRESS: 'migration-in-progress',
  writer: 'writer',
  busy: 'busy',
  'other-host': 'other-host',
  unparseable: 'unparseable',
  lost: 'lost',
  'no-marker': 'no-marker',
  'migration-in-progress': 'migration-in-progress',
});

/** 公开错误码（契约 §4）。 */
export const LEASE_CODES = Object.freeze({
  READ_ONLY_INSTANCE: 'READ_ONLY_INSTANCE',
  STORAGE_MIGRATION_IN_PROGRESS: 'STORAGE_MIGRATION_IN_PROGRESS',
  WRITER_BUSY: 'WRITER_BUSY',
  WRITER_HELD_OTHER_HOST: 'WRITER_HELD_OTHER_HOST',
  STORAGE_MIGRATION_FAILED: 'STORAGE_MIGRATION_FAILED',
});

export const LEASE_DEFAULTS = Object.freeze({
  ttlMs: 15000,
  heartbeatMs: 5000,
  lockWaitMs: 500,
});

const LOCK_TIMEOUT_CODE = 'FILE_LOCK_TIMEOUT';
const LEASE_FILE_NAME = 'writer.lease';
const LEASE_SCHEMA_VERSION = 1;
const TOKEN_BYTES = 24; // 48 位十六进制
const MAX_PID = 2147483647;

const MESSAGES = Object.freeze({
  busy: '只读模式：另一个实例正在写入本工作台，当前实例不会写入任何数据。请等待其完成，或关闭占用写入权的实例后重启本实例；如持续占用，请查看诊断信息。',
  otherHost: '只读模式：写入租约由另一台主机持有，不支持跨主机同时写入。请等待对方释放写入权后重启本实例；如需迁移，请先在持有写入权的主机导出成果，并查看诊断信息。',
  lost: '只读模式：写入租约已丢失（可能已被其他实例接管）。请重启本实例以重新获取写入权，不要重试当前写入；必要时先导出成果并查看诊断信息。',
  migration: '只读模式：存储正在迁移或尚未完成就绪标记，当前实例暂不能写入。请等待持有写入权的实例完成迁移后重启本实例；如长时间未完成，请查看迁移诊断信息，必要时保留备份后再处理。',
  notAcquired: '只读模式：当前实例尚未持有写入租约。请重启本实例以尝试获取写入权；必要时先导出成果并查看诊断信息。',
});

function leaseError(code, message, reason) {
  const err = new Error(message);
  err.code = code;
  if (reason) err.reason = reason;
  return err;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 只接受形状完整的 schemaVersion:1 租约；任何字段缺失/非法都按“无法解析”处理。 */
function isLeaseRecord(value) {
  if (!isPlainObject(value)) return false;
  if (value.schemaVersion !== LEASE_SCHEMA_VERSION) return false;
  if (typeof value.token !== 'string' || value.token === '') return false;
  if (!Number.isInteger(value.pid) || value.pid <= 0 || value.pid > MAX_PID) return false;
  if (typeof value.hostname !== 'string' || value.hostname === '') return false;
  if (typeof value.acquiredAt !== 'string' || !Number.isFinite(Date.parse(value.acquiredAt))) return false;
  if (typeof value.heartbeatAt !== 'string' || !Number.isFinite(Date.parse(value.heartbeatAt))) return false;
  return true;
}

/** PID 存活判定：kill(pid,0) 成功或 EPERM 均算存活；仅 ESRCH 算不存在；其它错误保守按存活处理。 */
function pidIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid > MAX_PID) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = err && err.code;
    if (code === 'ESRCH') return false;
    if (code === 'EPERM') return true;
    return true;
  }
}

export class WriterLease {
  /**
   * @param {object} options
   * @param {string} options.root 内部数据根目录（$DSH_HOME/side-workbench）；租约为 root/writer.lease。
   */
  constructor({
    root,
    hostname = os.hostname(),
    pid = process.pid,
    now = () => Date.now(),
    ttlMs = LEASE_DEFAULTS.ttlMs,
    heartbeatMs = LEASE_DEFAULTS.heartbeatMs,
    lockWaitMs = LEASE_DEFAULTS.lockWaitMs,
    setIntervalFn = setInterval,
    clearIntervalFn = clearInterval,
    hooks = {},
  } = {}) {
    if (typeof root !== 'string' || root === '') throw new TypeError('WriterLease 需要合法的 root 目录');
    if (typeof hostname !== 'string' || hostname === '') throw new TypeError('WriterLease hostname 非法');
    if (!Number.isInteger(pid) || pid <= 0 || pid > MAX_PID) throw new TypeError('WriterLease pid 非法');
    if (typeof now !== 'function') throw new TypeError('WriterLease now 必须是函数');
    if (!Number.isFinite(ttlMs) || ttlMs < 0) throw new TypeError('WriterLease ttlMs 非法');
    if (!Number.isFinite(heartbeatMs) || heartbeatMs <= 0) throw new TypeError('WriterLease heartbeatMs 非法');
    if (!Number.isFinite(lockWaitMs) || lockWaitMs < 0) throw new TypeError('WriterLease lockWaitMs 非法');
    if (typeof setIntervalFn !== 'function' || typeof clearIntervalFn !== 'function') {
      throw new TypeError('WriterLease 定时器函数非法');
    }
    this._root = resolve(root);
    this._leasePath = join(this._root, LEASE_FILE_NAME);
    this._lockPath = `${this._leasePath}.lock`;
    this._hostname = hostname;
    this._pid = pid;
    this._now = now;
    this._setInterval = setIntervalFn;
    this._clearInterval = clearIntervalFn;
    this.hooks = isPlainObject(hooks) ? hooks : {};
    // 公开只读参数（便于诊断/测试；不参与公开状态输出）。
    this.ttlMs = ttlMs;
    this.heartbeatMs = heartbeatMs;
    this.lockWaitMs = lockWaitMs;
    // 私有运行态：token 永不进入公开状态/错误消息。
    this._token = null;
    this._lost = false;
    this._timer = null;
    this._status = { mode: null, reason: null, takeover: false };
    ensureDirSync(this._root, 0o700);
  }

  _writeOptions() {
    return { mode: 0o600, dirMode: 0o700, hooks: this.hooks };
  }

  /** 读 lease 并分类；不存在/损坏/字段非法都不抛出。 */
  _readLease() {
    let record;
    try {
      record = readJsonIfExists(this._leasePath);
    } catch {
      return { state: 'unparseable' };
    }
    if (record === null) return { state: 'missing' };
    if (!isLeaseRecord(record)) return { state: 'unparseable' };
    return { state: 'valid', lease: record };
  }

  _isoNow() {
    return new Date(this._now()).toISOString();
  }

  _becomeReadonly(reason) {
    this.stopHeartbeat();
    this._token = null;
    this._lost = false;
    this._status = { mode: 'readonly', reason, takeover: false };
    return { mode: 'readonly', reason, takeover: false };
  }

  _writeOwnLease(iso, takeover) {
    const token = randomBytes(TOKEN_BYTES).toString('hex');
    const record = {
      schemaVersion: LEASE_SCHEMA_VERSION,
      token,
      pid: this._pid,
      hostname: this._hostname,
      acquiredAt: iso,
      heartbeatAt: iso,
    };
    writeJsonDurableSync(this._leasePath, record, this._writeOptions());
    this._token = token;
    this._lost = false;
    this._status = { mode: 'writer', reason: LEASE_REASONS.WRITER, takeover: takeover === true };
    return { mode: 'writer', reason: LEASE_REASONS.WRITER, takeover: takeover === true };
  }

  _acquireLocked() {
    const nowMs = this._now();
    const iso = new Date(nowMs).toISOString();
    const current = this._readLease();

    // 不存在或无法解析：按无有效租约处理，直接写自身租约成为 writer（不标记 takeover）。
    if (current.state !== 'valid') {
      return this._writeOwnLease(iso, false);
    }

    const lease = current.lease;
    // 跨主机：一律只读，不接管（即使心跳过期、PID 不存在）。
    if (lease.hostname !== this._hostname) {
      return this._becomeReadonly(LEASE_REASONS.OTHER_HOST);
    }
    // 同一进程重复 acquire（token 仍匹配）：幂等返回 writer，仅刷新心跳。
    if (this._token !== null && lease.token === this._token) {
      const next = {
        ...lease,
        schemaVersion: LEASE_SCHEMA_VERSION,
        token: this._token,
        pid: this._pid,
        hostname: this._hostname,
        acquiredAt: lease.acquiredAt || iso,
        heartbeatAt: iso,
      };
      writeJsonDurableSync(this._leasePath, next, this._writeOptions());
      this._lost = false;
      this._status = { mode: 'writer', reason: LEASE_REASONS.WRITER, takeover: false };
      return { mode: 'writer', reason: LEASE_REASONS.WRITER, takeover: false };
    }
    // 同机：PID 存活（含 EPERM）→ busy，不接管（PID 复用按存活处理，安全侧保守）。
    if (pidIsAlive(lease.pid)) {
      return this._becomeReadonly(LEASE_REASONS.BUSY);
    }
    // 同机且 PID 已退出：未过 TTL（含时间回退导致的负 age）→ busy，不提前接管。
    const age = nowMs - Date.parse(lease.heartbeatAt);
    if (age <= this.ttlMs) {
      return this._becomeReadonly(LEASE_REASONS.BUSY);
    }
    // 同机 + PID 不存在（ESRCH）+ 心跳过期：接管。
    return this._writeOwnLease(iso, true);
  }

  /**
   * 获取写入租约（短锁内读改写）。返回公开状态 `{ mode, reason, takeover }`。
   * 短锁等待超时按“当前无法确认/取得写入权”降级为只读 busy（绝不无锁写入）。
   */
  async acquire() {
    try {
      return withFileLockSync(this._lockPath, () => this._acquireLocked(), { waitMs: this.lockWaitMs });
    } catch (err) {
      if (err && err.code === LOCK_TIMEOUT_CODE) {
        return this._becomeReadonly(LEASE_REASONS.BUSY);
      }
      throw err;
    }
  }

  _markLost() {
    this._token = null;
    this._lost = true;
    this._status = { mode: 'readonly', reason: LEASE_REASONS.LOST, takeover: false };
    this.stopHeartbeat();
  }

  /**
   * 续期心跳：短锁内确认 token 仍属于自身才更新 heartbeatAt。
   * 任何失败（token 不匹配、lease 丢失、锁超时、落盘失败）都标记 lost、停止定时器并返回 false。
   */
  async heartbeat() {
    if (this._lost || this._token === null || this._status.mode !== 'writer') {
      this.stopHeartbeat();
      return false;
    }
    const token = this._token;
    let ok = false;
    try {
      ok = withFileLockSync(this._lockPath, () => {
        if (this._lost || this._token !== token) return false;
        const current = this._readLease();
        if (current.state !== 'valid' || current.lease.token !== token) return false;
        const next = { ...current.lease, heartbeatAt: this._isoNow() };
        writeJsonDurableSync(this._leasePath, next, this._writeOptions());
        return true;
      }, { waitMs: this.lockWaitMs });
    } catch {
      ok = false;
    }
    if (!ok) {
      this._markLost();
      return false;
    }
    return true;
  }

  /** 启动周期心跳（未可写时不启动并返回 false；重复调用幂等）。 */
  startHeartbeat() {
    if (!this.isWritable()) {
      this.stopHeartbeat();
      return false;
    }
    if (this._timer !== null) return true;
    let timer;
    try {
      timer = this._setInterval(() => {
        // heartbeat 为 async，但内部不抛错；仍吞掉异常，避免未处理的拒绝。
        Promise.resolve(this.heartbeat()).catch(() => {});
      }, this.heartbeatMs);
    } catch {
      this._markLost();
      return false;
    }
    if (timer === null || timer === undefined) {
      this._markLost();
      return false;
    }
    // 不阻止进程退出：生命周期由 Lead 负责。
    if (typeof timer.unref === 'function') {
      try { timer.unref(); } catch { /* fake 定时器可能无 unref 或抛错，忽略 */ }
    }
    this._timer = timer;
    return true;
  }

  stopHeartbeat() {
    const timer = this._timer;
    this._timer = null;
    if (timer !== null && timer !== undefined) {
      try { this._clearInterval(timer); } catch { /* 停止失败不改变状态 */ }
    }
  }

  /** 是否可写：仅当仍是 writer 且未丢失所有权。 */
  isWritable() {
    return !this._lost && this._status.mode === 'writer' && typeof this._token === 'string' && this._token !== '';
  }

  /** 公开状态（不含 token / pid / hostname / 绝对路径）。 */
  getStatus() {
    return {
      mode: this._status.mode,
      reason: this._status.reason,
      writable: this.isWritable(),
      takeover: this._status.takeover === true,
    };
  }

  /**
   * 释放租约：仅在 token 仍匹配时删除 lease；重复调用幂等。
   * 返回 true 表示本次调用删除了自身 lease；false 表示未删除（非自身/已缺失/已释放/失败）。
   */
  async release() {
    this.stopHeartbeat();
    const token = this._token;
    if (token === null) {
      this._lost = false;
      this._status = { mode: null, reason: null, takeover: false };
      return false;
    }
    let removed = false;
    try {
      removed = withFileLockSync(this._lockPath, () => {
        const current = this._readLease();
        if (current.state !== 'valid' || current.lease.token !== token) return false;
        unlinkDurableSync(this._leasePath, { hooks: this.hooks });
        return true;
      }, { waitMs: this.lockWaitMs });
    } catch {
      // 释放失败：立即禁止写入；保留 token 以便再次 release 重试删除自身租约。
      this._lost = true;
      this._status = { mode: 'readonly', reason: LEASE_REASONS.LOST, takeover: false };
      return false;
    }
    this._token = null;
    this._lost = false;
    this._status = { mode: null, reason: null, takeover: false };
    return removed;
  }

  /**
   * 写入口 gate：非 writer 抛 Error（带公开 code 与可读“下一步”），不写任何文件。
   * busy → WRITER_BUSY；other-host → WRITER_HELD_OTHER_HOST；其余只读 → READ_ONLY_INSTANCE
   * （迁移/就绪标记原因 → STORAGE_MIGRATION_IN_PROGRESS）。
   */
  async assertWritable() {
    if (this.isWritable()) return true;
    const reason = this._status.reason;
    if (reason === LEASE_REASONS.BUSY) {
      throw leaseError(LEASE_CODES.WRITER_BUSY, MESSAGES.busy, reason);
    }
    if (reason === LEASE_REASONS.OTHER_HOST) {
      throw leaseError(LEASE_CODES.WRITER_HELD_OTHER_HOST, MESSAGES.otherHost, reason);
    }
    if (reason === LEASE_REASONS.MIGRATION_IN_PROGRESS || reason === LEASE_REASONS.NO_MARKER) {
      throw leaseError(LEASE_CODES.STORAGE_MIGRATION_IN_PROGRESS, MESSAGES.migration, reason);
    }
    if (reason === LEASE_REASONS.LOST) {
      throw leaseError(LEASE_CODES.READ_ONLY_INSTANCE, MESSAGES.lost, reason);
    }
    throw leaseError(LEASE_CODES.READ_ONLY_INSTANCE, MESSAGES.notAcquired, reason || undefined);
  }
}
