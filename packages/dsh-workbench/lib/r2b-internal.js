// R2b 内部数据适配器：只用于 $DSH_HOME/side-workbench/** 内插件自有数据。
// 所有写入为同目录临时文件（wx）+ 写满 + fsync + rename + 目录 fsync。
// 用户工作区文件不经过此模块（R2b 仍沿用现有入口写回实现；R3 才迁 ctx.fs）。

import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync,
  renameSync, rmSync, statSync, writeSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

export const R2B_INTERNAL_CODES = Object.freeze({
  CAS_CORRUPT: 'CAS_CORRUPT',
  CAS_TOO_LARGE: 'CAS_TOO_LARGE',
  INTERNAL_FS: 'INTERNAL_FS',
});

function r2bError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

export function internalError(message) {
  return r2bError(R2B_INTERNAL_CODES.INTERNAL_FS, message);
}

export function isInside(root, path) {
  const base = resolve(root);
  const target = resolve(path);
  return target === base || target.startsWith(base + sep);
}

/** 解析并确认路径位于 root 内（避免 `..` / 绝对路径逃逸）；根不存在时按字面判断。 */
export function assertInside(root, path) {
  if (typeof path !== 'string' || path === '') throw internalError('内部路径非法');
  const base = resolve(root);
  const target = resolve(base, path);
  if (!isInside(base, target)) throw internalError('内部路径越界');
  return target;
}

export function ensureDirSync(dir, mode = 0o700) {
  mkdirSync(dir, { recursive: true, mode });
  return dir;
}

export function fsyncDirSync(dir) {
  let fd = null;
  try {
    fd = openSync(dir, 'r');
    try { fsyncSync(fd); } catch (err) {
      // 某些平台/文件系统不支持目录 fsync；只忽略明确的“不支持”，其它错误上抛。
      if (!['EINVAL', 'EBADF', 'ENOTSUP', 'EISDIR'].includes(err && err.code)) throw err;
    }
  } finally {
    if (fd !== null) { try { closeSync(fd); } catch { /* 关闭失败忽略 */ } }
  }
}

export function hookCall(hooks, name, info) {
  const fn = hooks && hooks[name];
  if (typeof fn === 'function') fn(info);
}

/** 循环写满缓冲；返回写入字节数。短写时继续写，写 0 视为失败。 */
export function writeAllSync(fd, buf, position = 0) {
  let off = 0;
  while (off < buf.length) {
    const n = writeSync(fd, buf, off, buf.length - off, position + off);
    if (!Number.isInteger(n) || n <= 0) { const e = new Error('short write'); e.code = 'EIO'; throw e; }
    off += n;
  }
  return off;
}

/**
 * 耐久写文件：父目录 0700，临时 sibling wx 0600，写满→fsync→close→rename→fsync dir。
 * hooks: beforeTempWrite / afterTempWrite / beforeRename / afterRename，用于故障注入。
 */
export function writeFileDurableSync(filePath, data, { mode = 0o600, dirMode = 0o700, hooks = {} } = {}) {
  const dir = dirname(filePath);
  ensureDirSync(dir, dirMode);
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  const tmp = `${filePath}.${randomBytes(6).toString('hex')}.tmp`;
  let fd = null;
  try {
    hookCall(hooks, 'beforeTempWrite', { filePath, tmp, bytes: buf.length });
    fd = openSync(tmp, 'wx', mode);
    try {
      writeAllSync(fd, buf, 0);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
      fd = null;
    }
    if (statSync(tmp).size !== buf.length) { const e = new Error('短写：临时文件大小不符'); e.code = 'EIO'; throw e; }
    hookCall(hooks, 'afterTempWrite', { filePath, tmp, bytes: buf.length });
    hookCall(hooks, 'beforeRename', { filePath, tmp, bytes: buf.length });
    renameSync(tmp, filePath);
    hookCall(hooks, 'afterRename', { filePath, tmp, bytes: buf.length });
    fsyncDirSync(dir);
  } catch (err) {
    if (fd !== null) { try { closeSync(fd); } catch { /* 清理失败忽略 */ } }
    try { rmSync(tmp, { force: true }); } catch { /* 清理失败忽略 */ }
    throw err;
  }
}

export function writeJsonDurableSync(filePath, value, opts = {}) {
  const text = JSON.stringify(value, null, 2) + '\n';
  writeFileDurableSync(filePath, text, opts);
}

export function unlinkDurableSync(filePath, { hooks = {} } = {}) {
  hookCall(hooks, 'beforeUnlink', { filePath });
  try { rmSync(filePath, { force: true }); } catch (err) { throw err; }
  hookCall(hooks, 'afterUnlink', { filePath });
  try { fsyncDirSync(dirname(filePath)); } catch (err) {
    if (!['ENOENT'].includes(err && err.code)) throw err;
  }
}

export function readJsonSync(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

export function readJsonIfExists(filePath) {
  try { return readJsonSync(filePath); } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

/** 仅当记录 PID 的进程已不存在（ESRCH）时视为可回收。 */
function holderExited(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 2147483647 || pid === process.pid) return false;
  try { process.kill(pid, 0); return false; } catch (err) { return err && err.code === 'ESRCH'; }
}

function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  const view = new Int32Array(sab);
  Atomics.wait(view, 0, 0, Math.max(1, ms));
}

function parseLockRecord(text) {
  const m = /^(\d+)(?::[0-9a-f]{8,64})?$/.exec(String(text).trim());
  return m ? { pid: Number(m[1]), raw: String(text).trim() } : null;
}

function readLockRaw(lockPath) {
  try { return readFileSync(lockPath, 'utf8'); } catch { return null; }
}

/**
 * 短临界区互斥（同机、单文件锁）：`<lock>` 由 wx 创建并记录 `pid:token`，等待 ≤waitMs。
 * 释放只在内容仍属于自己时删除。陈旧锁接管经 `<lock>.recover` 守卫串行化：
 * 仅当记录 PID 已退出（ESRCH），或空/畸形锁且 mtime 超过 5s 时回收；守卫文件异常时失败关闭（超时），
 * 宁可等待也不破坏互斥。
 */
export function withFileLockSync(lockPath, fn, { waitMs = 500, pollMs = 20, pid = process.pid } = {}) {
  ensureDirSync(dirname(lockPath), 0o700);
  const token = `${pid}\n`;
  const deadline = Date.now() + Math.max(0, waitMs);
  const recoverPath = lockPath + '.recover';
  let acquired = false;
  for (;;) {
    let fd = null;
    try {
      fd = openSync(lockPath, 'wx', 0o600);
      try {
        const lockBuf = Buffer.from(token, 'utf8');
        writeAllSync(fd, lockBuf, 0);
        fsyncSync(fd);
      } finally { closeSync(fd); fd = null; }
      acquired = true;
      break;
    } catch (err) {
      if (fd !== null) { try { closeSync(fd); } catch { /* ignore */ } }
      if (!err || err.code !== 'EEXIST') {
        // 刚创建但写入失败：只清理仍属于自己的半成品锁。
        if (readLockRaw(lockPath) === '') { try { rmSync(lockPath, { force: true }); } catch { /* ignore */ } }
        throw err;
      }
      const raw = readLockRaw(lockPath);
      const rec = raw === null ? null : parseLockRecord(raw);
      if (raw !== null) {
        let stale = false;
        if (rec) stale = holderExited(rec.pid);
        else {
          try { const st = statSync(lockPath); stale = Date.now() - st.mtimeMs > 5000; } catch { stale = false; }
        }
        if (stale) {
          // 串行化接管：只有拿到 recover 守卫的实例才能重新核对并删除旧锁。
          let rfd = null;
          try {
            rfd = openSync(recoverPath, 'wx', 0o600);
            try { writeAllSync(rfd, Buffer.from(token, 'utf8'), 0); fsyncSync(rfd); } finally { closeSync(rfd); rfd = null; }
            const againRaw = readLockRaw(lockPath);
            const again = againRaw === null ? null : parseLockRecord(againRaw);
            if (againRaw === raw) {
              // 旧持有者已死；守卫保证无其他接管者，正常释放者也不可能删改这把锁。
              let trulyStale = false;
              if (again) trulyStale = holderExited(again.pid);
              else { try { const st = statSync(lockPath); trulyStale = Date.now() - st.mtimeMs > 5000; } catch { trulyStale = false; } }
              if (trulyStale) { try { rmSync(lockPath, { force: true }); } catch { /* 下一轮重试 */ } }
            }
          } catch (rerr) {
            if (!rerr || rerr.code !== 'EEXIST') throw rerr; // 守卫异常则失败关闭
          } finally {
            if (rfd !== null) { try { closeSync(rfd); } catch { /* ignore */ } }
            try { if (readLockRaw(recoverPath) === token) { rmSync(recoverPath, { force: true }); fsyncDirSync(dirname(recoverPath)); } } catch { /* ignore */ }
          }
        }
      }
      if (Date.now() >= deadline) {
        const timeout = r2bError('FILE_LOCK_TIMEOUT', '内部写入锁获取超时');
        timeout.lockPath = lockPath;
        throw timeout;
      }
      sleepSync(pollMs);
    }
  }
  try {
    return fn();
  } finally {
    try { if (readLockRaw(lockPath) === token) { rmSync(lockPath, { force: true }); fsyncDirSync(dirname(lockPath)); } } catch { /* 不掩盖操作结果 */ }
  }
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

/** CAS 对象存储（内容寻址、不可变、无引用计数）。 */
export class CasStore {
  constructor({ root, maxBytes = 4 * 1024 * 1024, hooks = {} } = {}) {
    if (typeof root !== 'string' || root === '') throw internalError('CAS 根目录非法');
    this.root = resolve(root);
    this.maxBytes = maxBytes;
    this.hooks = hooks || {};
    // 根目录按需创建（ensure 时）；只读实例仅构造存储对象时不得在磁盘上留下 v2 目录。
  }

  refForBytes(bytes) {
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    return { sha256: sha256Hex(buf), size: buf.length };
  }

  pathFor(hash) {
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) throw r2bError(R2B_INTERNAL_CODES.CAS_CORRUPT, 'CAS 哈希非法');
    return join(this.root, hash.slice(0, 2), hash);
  }

  _verifyExisting(hash, size) {
    const final = this.pathFor(hash);
    let st;
    try { st = lstatSync(final); } catch (err) {
      if (err && err.code === 'ENOENT') return null;
      throw err;
    }
    if (st.isSymbolicLink() || !st.isFile()) throw r2bError(R2B_INTERNAL_CODES.CAS_CORRUPT, 'CAS 对象不是普通文件');
    let bytes;
    try { bytes = readFileSync(final); } catch (err) { throw r2bError(R2B_INTERNAL_CODES.CAS_CORRUPT, `CAS 对象不可读：${err.code || err.message}`); }
    if (bytes.length !== size || bytes.length !== st.size || sha256Hex(bytes) !== hash) {
      throw r2bError(R2B_INTERNAL_CODES.CAS_CORRUPT, 'CAS 对象哈希/大小不一致');
    }
    return { sha256: hash, size };
  }

  /** 发布对象；已存在时只校验复用，不一致报 CAS_CORRUPT，绝不覆盖。 */
  ensure(bytes, hooks = this.hooks) {
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    if (!Buffer.isBuffer(bytes)) throw r2bError(R2B_INTERNAL_CODES.CAS_CORRUPT, 'CAS 内容必须是 Buffer');
    if (buf.length > this.maxBytes) throw r2bError(R2B_INTERNAL_CODES.CAS_TOO_LARGE, 'CAS 对象超过 4 MiB 上限');
    const hash = sha256Hex(buf);
    const size = buf.length;
    const existing = this._verifyExisting(hash, size);
    if (existing) return existing;
    const final = this.pathFor(hash);
    const dir = dirname(final);
    ensureDirSync(dir, 0o700);
    const tmp = `${final}.${randomBytes(6).toString('hex')}.tmp`;
    let fd = null;
    try {
      hookCall(hooks, 'casBeforeTempWrite', { hash, size, tmp });
      fd = openSync(tmp, 'wx', 0o600);
      try {
        writeAllSync(fd, buf, 0);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
        fd = null;
      }
      hookCall(hooks, 'casAfterTempWrite', { hash, size, tmp });
      // 发布前校验临时文件本身（写满/损坏检测）。
      const written = readFileSync(tmp);
      if (written.length !== size || sha256Hex(written) !== hash) throw r2bError(R2B_INTERNAL_CODES.CAS_CORRUPT, 'CAS 临时文件校验失败');
      hookCall(hooks, 'casBeforeRename', { hash, size, tmp, final });
      // rename 会覆盖已存在对象；发布前再次检查，防并发写者覆盖/损坏。
      const raced = this._verifyExisting(hash, size);
      if (raced) { try { rmSync(tmp, { force: true }); } catch { /* ignore */ } return raced; }
      renameSync(tmp, final);
      hookCall(hooks, 'casAfterRename', { hash, size, tmp, final });
      fsyncDirSync(dir);
      return { sha256: hash, size };
    } catch (err) {
      if (fd !== null) { try { closeSync(fd); } catch { /* ignore */ } }
      try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
      throw err;
    }
  }

  put(bytes, hooks = this.hooks) {
    return this.ensure(bytes, hooks);
  }

  /** 读取并校验；返回 {ok:true,bytes,ref} 或 {ok:false,reason:'missing'|'corrupt'|'too-large'}。 */
  get(ref) {
    const hash = typeof ref === 'string' ? ref : ref && ref.sha256;
    const expectedSize = typeof ref === 'object' && ref ? ref.size : undefined;
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return { ok: false, reason: 'corrupt', error: 'CAS 哈希非法' };
    const final = this.pathFor(hash);
    let st;
    try { st = lstatSync(final); } catch (err) {
      if (err && err.code === 'ENOENT') return { ok: false, reason: 'missing' };
      return { ok: false, reason: 'corrupt', error: `CAS 不可读：${err.code || err.message}` };
    }
    if (st.isSymbolicLink() || !st.isFile()) return { ok: false, reason: 'corrupt', error: 'CAS 对象不是普通文件' };
    if (st.size > this.maxBytes || (expectedSize !== undefined && st.size !== expectedSize)) {
      return { ok: false, reason: 'corrupt', error: 'CAS 对象大小不符' };
    }
    let bytes;
    try { bytes = readFileSync(final); } catch (err) { return { ok: false, reason: 'corrupt', error: `CAS 读取失败：${err.code || err.message}` }; }
    if (bytes.length !== st.size || sha256Hex(bytes) !== hash || (expectedSize !== undefined && bytes.length !== expectedSize)) {
      return { ok: false, reason: 'corrupt', error: 'CAS 对象哈希/大小校验失败' };
    }
    return { ok: true, bytes, ref: { sha256: hash, size: bytes.length } };
  }

  verify(ref) {
    const got = this.get(ref);
    return got.ok ? { ok: true, ref: got.ref } : { ok: false, reason: got.reason, error: got.error };
  }

  /** 列出已发布对象（跳过 .tmp）；GC 用 mtime 判断宽限期。 */
  list() {
    const out = [];
    let dirs;
    try { dirs = readdirSync(this.root, { withFileTypes: true }); } catch { return out; }
    for (const d of dirs) {
      if (!d.isDirectory() || !/^[0-9a-f]{2}$/.test(d.name)) continue;
      const dir = join(this.root, d.name);
      let files;
      try { files = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const f of files) {
        if (!f.isFile() || !/^[0-9a-f]{64}$/.test(f.name) || f.name.slice(0, 2) !== d.name) continue;
        try {
          const st = statSync(join(dir, f.name));
          out.push({ sha256: f.name, size: st.size, mtimeMs: st.mtimeMs });
        } catch { /* 并发删除忽略 */ }
      }
    }
    return out;
  }
}
