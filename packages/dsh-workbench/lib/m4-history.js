// 共享案台 M4a + R2b W3：本机修订快照（只读兼容 + manifest v2 / CAS）。
// 快照落在 side-workbench 自己的目录，不进入 storage JSON；只保留最近若干修订。
// 新捕获先写共享 CAS（内容先于 manifest），再原子发布不可变 manifest v2；
// 旧布局（v1 manifest + revision 目录内嵌 blob）只读兼容，不自动修复/删除/换算。
// 快照捕获是尽力而为：超过安全上限或写入失败时明确返回 incomplete，绝不用当前版本冒充旧版。

import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve, relative, sep } from 'node:path';
import {
  CasStore, fsyncDirSync, hookCall, withFileLockSync, writeFileDurableSync, writeJsonDurableSync,
} from './r2b-internal.js';

export const HISTORY_POLICY = Object.freeze({
  maxRevisions: 20,
  retentionDays: 30,
  maxFiles: 200,
  maxSnapshotBytes: 4 * 1024 * 1024,
});

export const HISTORY_LIMITS = Object.freeze({
  maxDiffUnits: 1200,
  maxDiffOps: 90,
  maxTextUnitChars: 400,
});

const WB_RE = /^wb-[0-9a-f]{4,32}$/;
const REV_RE = /^rv-[0-9a-f]{8,64}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const SAFE_REASON = new Set(['too-many-files', 'too-large', 'write-failed', 'not-stored', 'missing-snapshot', 'invalid-snapshot', 'revision-conflict']);
const TRASH_DIR = '.trash';
const CONFLICT_DIR = '.conflicts';
const LOCK_DIR = '.locks';

export function isSafeSnapshotRel(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 600) return false;
  if (value.includes('\\') || value.includes('\u0000')) return false;
  const segs = value.split('/');
  if (segs.some((s) => !s || s === '.' || s === '..' || s.startsWith('.'))) return false;
  return true;
}

function pathUnder(root, ...parts) {
  const abs = resolve(root, ...parts);
  const rel = relative(root, abs);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || rel.includes('..' + sep)) throw new Error('snapshot path escapes root');
  return abs;
}

function sanitizeReason(reason) {
  return SAFE_REASON.has(reason) ? reason : 'write-failed';
}

function revisionDir(root, artifactId, revision) {
  if (!WB_RE.test(String(artifactId))) throw new Error('invalid artifact id for snapshot');
  if (!REV_RE.test(String(revision))) throw new Error('invalid revision for snapshot');
  return pathUnder(root, artifactId, 'revisions', revision);
}

function lstatOrNull(path) {
  try { return lstatSync(path); } catch (err) { if (err && err.code === 'ENOENT') return null; throw err; }
}

function safeLstatOrNull(path) {
  try { return lstatOrNull(path); } catch { return null; }
}

function isPlainDirStat(st) {
  return !!st && st.isDirectory() && !st.isSymbolicLink();
}

function isPlainFileStat(st) {
  return !!st && st.isFile() && !st.isSymbolicLink();
}

function assertSlots(files, policy = HISTORY_POLICY) {
  if (!Array.isArray(files) || files.length === 0) return { ok: false, reason: 'write-failed', fileCount: 0, totalBytes: 0 };
  let totalBytes = 0;
  const seen = new Set();
  for (const f of files) {
    if (!f || !isSafeSnapshotRel(f.rel) || !Buffer.isBuffer(f.content)) {
      return { ok: false, reason: 'write-failed', fileCount: files.length, totalBytes: 0 };
    }
    if (seen.has(f.rel)) return { ok: false, reason: 'write-failed', fileCount: files.length, totalBytes };
    seen.add(f.rel);
    totalBytes += f.content.length;
    if (typeof f.hash !== 'string' || !HASH_RE.test(f.hash)) return { ok: false, reason: 'write-failed', fileCount: files.length, totalBytes };
    if (createHash('sha256').update(f.content).digest('hex') !== f.hash) return { ok: false, reason: 'write-failed', fileCount: files.length, totalBytes };
  }
  if (files.length > policy.maxFiles) return { ok: false, reason: 'too-many-files', fileCount: files.length, totalBytes };
  if (totalBytes > policy.maxSnapshotBytes) return { ok: false, reason: 'too-large', fileCount: files.length, totalBytes };
  return { ok: true, totalBytes, fileCount: files.length };
}

/**
 * 对外 manifest 视图：保留磁盘原始字段（v2 仅 path/sha256/size），
 * 另用不可枚举别名保留旧调用读取的 `hash`（v1 也可读 `sha256`），
 * 这样 JSON.stringify / Object.keys 不会多出字段。
 */
function manifestView(m) {
  const files = m.files.map((f) => {
    if (m.schemaVersion === 2) {
      const out = { path: f.path, sha256: f.sha256, size: f.size };
      Object.defineProperty(out, 'hash', { value: f.sha256, enumerable: false, configurable: true });
      return out;
    }
    const out = { path: f.path, hash: f.hash, size: f.size };
    Object.defineProperty(out, 'sha256', { value: f.hash, enumerable: false, configurable: true });
    return out;
  });
  return { ...m, files };
}

function manifestContentSignature(m) {
  if (!m || !Array.isArray(m.files)) return null;
  const files = m.files.map((f) => {
    const hash = m.schemaVersion === 2 ? f.sha256 : f.hash;
    return { path: f.path, sha256: hash, size: f.size };
  }).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { entryName: m.entryName, fileCount: files.length, totalBytes: m.totalBytes, files };
}

/** 判断已有快照与本次请求是否“内容相同”（忽略 capturedAt 与 schemaVersion 布局差异）。 */
function sameCaptureContent(existingManifest, desiredManifest) {
  const a = manifestContentSignature(existingManifest);
  const b = manifestContentSignature(desiredManifest);
  if (!a || !b) return false;
  if (a.entryName !== b.entryName || a.fileCount !== b.fileCount || a.totalBytes !== b.totalBytes) return false;
  for (let i = 0; i < a.files.length; i += 1) {
    if (a.files[i].path !== b.files[i].path || a.files[i].sha256 !== b.files[i].sha256 || a.files[i].size !== b.files[i].size) return false;
  }
  return true;
}

/**
 * 从管理器已读出的文件集合写一份快照。返回可公开的捕获结果，不抛文件系统异常。
 * 新捕获只会写 manifest v2 + CAS；旧布局目录存在时仅做同内容幂等或冲突拒绝，绝不覆盖。
 */
export class HistoryStore {
  constructor({ root, now = Date.now, policy = HISTORY_POLICY, cas = null, casRoot = null, maxSnapshotBytes, hooks = {} } = {}) {
    if (typeof root !== 'string' || root === '') throw new Error('history root required');
    this.root = resolve(root);
    this._now = now;
    const mergedPolicy = { ...HISTORY_POLICY, ...(policy && typeof policy === 'object' ? policy : {}) };
    if (typeof maxSnapshotBytes === 'number' && Number.isFinite(maxSnapshotBytes) && maxSnapshotBytes >= 0) {
      mergedPolicy.maxSnapshotBytes = maxSnapshotBytes;
    }
    // 单对象 4 MiB 上限是冻结契约的一部分：可注入更小值做测试/收紧，但不能放大。
    mergedPolicy.maxSnapshotBytes = Math.min(mergedPolicy.maxSnapshotBytes, HISTORY_POLICY.maxSnapshotBytes);
    this.policy = mergedPolicy;
    this.hooks = hooks && typeof hooks === 'object' ? hooks : {};
    this._cas = cas || null;
    this.casRoot = cas && typeof cas.root === 'string' ? resolve(cas.root) : resolve(casRoot || join(dirname(this.root), 'blobs', 'sha256'));
    this._casMaxBytes = HISTORY_POLICY.maxSnapshotBytes;
  }

  get cas() { return this._casStore(); }

  _casStore() {
    if (!this._cas) {
      this._cas = new CasStore({ root: this.casRoot, maxBytes: this._casMaxBytes, hooks: {} });
    }
    return this._cas;
  }

  /** 把历史层 hooks 映射到 CasStore 约定的事件名，同时兼容短名 beforeCasRename 等。 */
  _casHooksFor(cas) {
    const base = cas && cas.hooks && typeof cas.hooks === 'object' ? cas.hooks : {};
    const h = this.hooks;
    return {
      casBeforeTempWrite: (info) => {
        hookCall(base, 'casBeforeTempWrite', info);
        hookCall(h, 'casBeforeTempWrite', info);
        hookCall(h, 'beforeCasTempWrite', info);
      },
      casAfterTempWrite: (info) => {
        hookCall(base, 'casAfterTempWrite', info);
        hookCall(h, 'casAfterTempWrite', info);
        hookCall(h, 'afterCasTempWrite', info);
      },
      casBeforeRename: (info) => {
        hookCall(base, 'casBeforeRename', info);
        hookCall(h, 'casBeforeRename', info);
        hookCall(h, 'beforeCasRename', info);
      },
      casAfterRename: (info) => {
        hookCall(base, 'casAfterRename', info);
        hookCall(h, 'casAfterRename', info);
        hookCall(h, 'afterCasRename', info);
      },
    };
  }

  _withArtifactLock(artifactId, fn) {
    const lockPath = pathUnder(this.root, LOCK_DIR, `${artifactId}.lock`);
    return withFileLockSync(lockPath, fn, { waitMs: 500 });
  }

  _dirStats() { return { fileCount: 0, totalBytes: 0 }; }

  capture({ artifactId, revision, entryName, files, at } = {}) {
    const info = assertSlots(files, this.policy);
    if (!info.ok) return { state: 'incomplete', reason: sanitizeReason(info.reason), fileCount: info.fileCount || 0, totalBytes: info.totalBytes || 0 };
    if (!isSafeSnapshotRel(entryName) || !files.some((f) => f.rel === entryName)) {
      return { state: 'incomplete', reason: 'write-failed', fileCount: info.fileCount, totalBytes: info.totalBytes };
    }
    try { revisionDir(this.root, artifactId, revision); } catch {
      return { state: 'incomplete', reason: 'write-failed', fileCount: info.fileCount, totalBytes: info.totalBytes };
    }
    try {
      return this._withArtifactLock(artifactId, () => this._captureLocked({ artifactId, revision, entryName, files, at, info }));
    } catch {
      return { state: 'incomplete', reason: 'write-failed', fileCount: info.fileCount, totalBytes: info.totalBytes };
    }
  }

  _captureLocked({ artifactId, revision, entryName, files, at, info }) {
    const capturedAt = typeof at === 'number' && Number.isFinite(at) ? at : this._now();
    const sorted = files.slice().sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
    const manifest = {
      schemaVersion: 2,
      artifactId,
      revision,
      entryName,
      capturedAt,
      files: sorted.map((f) => ({ path: f.rel, sha256: f.hash, size: f.content.length })),
      fileCount: sorted.length,
      totalBytes: info.totalBytes,
    };
    let dir;
    try { dir = revisionDir(this.root, artifactId, revision); } catch {
      return { state: 'incomplete', reason: 'write-failed', fileCount: info.fileCount, totalBytes: info.totalBytes };
    }

    const completeWith = (existingCapturedAt) => ({
      state: 'complete', reason: null, fileCount: info.fileCount, totalBytes: info.totalBytes,
      capturedAt: Number.isFinite(existingCapturedAt) ? existingCapturedAt : capturedAt,
    });
    const conflictOutcome = { state: 'incomplete', reason: 'revision-conflict', fileCount: info.fileCount, totalBytes: info.totalBytes };

    // revision 目录已存在：永不覆盖。可证明内容相同则幂等返回，否则冲突（不改 manifest/数据）。
    if (safeLstatOrNull(dir)) {
      const existing = this._inspectRevisionUnsafe(artifactId, revision);
      if ((existing.status === 'ok' || existing.status === 'revision-conflict')
        && existing.manifest && sameCaptureContent(existing.manifest, manifest)) {
        return completeWith(existing.manifest.capturedAt);
      }
      if (existing.status === 'ok' || existing.status === 'revision-conflict') {
        this._writeConflictMarker(artifactId, revision, 'different-content');
      }
      return conflictOutcome;
    }

    // 内容先于 manifest：全部 blob 先 ensure 到 CAS（已存在只校验复用，不覆盖）。
    let cas;
    try { cas = this._casStore(); } catch {
      return { state: 'incomplete', reason: 'write-failed', fileCount: info.fileCount, totalBytes: info.totalBytes };
    }
    const casHooks = this._casHooksFor(cas);
    for (const f of sorted) {
      try { cas.ensure(f.content, casHooks); } catch (err) {
        const reason = err && err.code === 'CAS_TOO_LARGE' ? 'too-large' : 'write-failed';
        return { state: 'incomplete', reason, fileCount: info.fileCount, totalBytes: info.totalBytes };
      }
    }

    const parent = pathUnder(this.root, artifactId, 'revisions');
    const tmpParent = pathUnder(this.root, artifactId, 'tmp');
    let stage = null;
    let published = false;
    let outcome = null;
    try {
      mkdirSync(parent, { recursive: true, mode: 0o700 });
      mkdirSync(tmpParent, { recursive: true, mode: 0o700 });
      stage = join(tmpParent, `cap-${randomBytes(6).toString('hex')}`);
      mkdirSync(stage, { recursive: true, mode: 0o700 });
      const hookWraps = {
        beforeTempWrite: (x) => hookCall(this.hooks, 'beforeManifestTempWrite', { ...x, artifactId, revision }),
        afterTempWrite: (x) => hookCall(this.hooks, 'afterManifestTempWrite', { ...x, artifactId, revision }),
        beforeRename: (x) => hookCall(this.hooks, 'beforeManifestRename', { ...x, artifactId, revision }),
        afterRename: (x) => hookCall(this.hooks, 'afterManifestRename', { ...x, artifactId, revision }),
      };
      writeFileDurableSync(join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600, dirMode: 0o700, hooks: hookWraps });
      hookCall(this.hooks, 'beforeRevisionRename', { artifactId, revision });
      hookCall(this.hooks, 'beforeRevisionPublish', { artifactId, revision });

      const racedEntry = safeLstatOrNull(dir);
      let racedOutcome = null;
      if (racedEntry) {
        const raced = this._inspectRevisionUnsafe(artifactId, revision);
        if ((raced.status === 'ok' || raced.status === 'revision-conflict')
          && raced.manifest && sameCaptureContent(raced.manifest, manifest)) {
          racedOutcome = completeWith(raced.manifest.capturedAt);
        } else {
          if (raced.status === 'ok' || raced.status === 'revision-conflict') this._writeConflictMarker(artifactId, revision, 'different-content');
          racedOutcome = conflictOutcome;
        }
      } else {
        try {
          renameSync(stage, dir);
          stage = null;
          published = true;
        } catch (err) {
          if (err && (err.code === 'EEXIST' || err.code === 'ENOTEMPTY' || err.code === 'EPERM' || err.code === 'EISDIR')) {
            const raced = this._inspectRevisionUnsafe(artifactId, revision);
            if ((raced.status === 'ok' || raced.status === 'revision-conflict')
              && raced.manifest && sameCaptureContent(raced.manifest, manifest)) {
              racedOutcome = completeWith(raced.manifest.capturedAt);
            } else {
              if (raced.status === 'ok' || raced.status === 'revision-conflict') this._writeConflictMarker(artifactId, revision, 'different-content');
              racedOutcome = conflictOutcome;
            }
          } else {
            throw err;
          }
        }
      }
      if (racedOutcome) {
        outcome = racedOutcome;
        return outcome;
      }
      if (published) {
        try { fsyncDirSync(parent); } catch (err) { if (!err || err.code !== 'ENOENT') throw err; }
        hookCall(this.hooks, 'afterRevisionRename', { artifactId, revision });
        hookCall(this.hooks, 'afterRevisionPublish', { artifactId, revision });
        outcome = completeWith(capturedAt);
        return outcome;
      }
      return outcome || conflictOutcome;
    } catch {
      // rename 之后 hook 抛错时 revision 已完整发布，不能再谎报失败。
      if (published) {
        outcome = completeWith(capturedAt);
        return outcome;
      }
      return { state: 'incomplete', reason: 'write-failed', fileCount: info.fileCount, totalBytes: info.totalBytes };
    } finally {
      if (stage) { try { rmSync(stage, { recursive: true, force: true }); } catch { /* 清理失败由 reconcile 兜底 */ } }
    }
  }

  _validV1(m, artifactId, revision) {
    if (!m || m.schemaVersion !== 1 || m.artifactId !== artifactId || m.revision !== revision) return false;
    if (!isSafeSnapshotRel(m.entryName)) return false;
    if (!Array.isArray(m.files) || m.files.length === 0 || m.files.length > this.policy.maxFiles) return false;
    if (typeof m.totalBytes !== 'number' || !Number.isFinite(m.totalBytes) || m.totalBytes < 0 || m.totalBytes > this.policy.maxSnapshotBytes) return false;
    let total = 0;
    for (const f of m.files) {
      if (!f || !isSafeSnapshotRel(f.path) || typeof f.hash !== 'string' || !HASH_RE.test(f.hash)) return false;
      if (typeof f.size !== 'number' || !Number.isFinite(f.size) || f.size < 0) return false;
      total += f.size;
    }
    return total === m.totalBytes;
  }

  _validV2(m, artifactId, revision) {
    if (!m || m.schemaVersion !== 2 || m.artifactId !== artifactId || m.revision !== revision) return false;
    if (!isSafeSnapshotRel(m.entryName)) return false;
    if (typeof m.capturedAt !== 'number' || !Number.isFinite(m.capturedAt)) return false;
    if (!Array.isArray(m.files) || m.files.length === 0 || m.files.length > this.policy.maxFiles) return false;
    if (m.fileCount !== m.files.length) return false;
    if (typeof m.totalBytes !== 'number' || !Number.isFinite(m.totalBytes) || m.totalBytes < 0 || m.totalBytes > this.policy.maxSnapshotBytes) return false;
    let total = 0;
    let prev = null;
    let entryFound = false;
    for (const f of m.files) {
      if (!f || !isSafeSnapshotRel(f.path)) return false;
      if (typeof f.sha256 !== 'string' || !HASH_RE.test(f.sha256)) return false;
      if (!Number.isInteger(f.size) || f.size < 0) return false;
      if (prev !== null && !(prev < f.path)) return false;
      prev = f.path;
      if (f.path === m.entryName) entryFound = true;
      total += f.size;
    }
    if (!entryFound) return false;
    return total === m.totalBytes;
  }

  /** 校验旧布局内嵌 blob（只读，不修复）。返回 'ok' | 'corrupt' | 'missing'；corrupt 优先。 */
  _verifyLegacyBlobs(dir, manifest) {
    let missing = false;
    let corrupt = false;
    for (const f of manifest.files) {
      const hash = f.hash;
      const blobPath = join(dir, hash);
      let st;
      try { st = lstatSync(blobPath); } catch (err) {
        if (err && err.code === 'ENOENT') { missing = true; continue; }
        corrupt = true; continue;
      }
      if (!isPlainFileStat(st)) { corrupt = true; continue; }
      let buffer;
      try { buffer = readFileSync(blobPath); } catch { corrupt = true; continue; }
      if (buffer.length !== f.size || createHash('sha256').update(buffer).digest('hex') !== hash) corrupt = true;
    }
    if (corrupt) return 'corrupt';
    if (missing) return 'missing';
    return 'ok';
  }

  _hasConflictMarker(artifactId, revision) {
    try {
      const st = safeLstatOrNull(pathUnder(this.root, CONFLICT_DIR, artifactId, `${revision}.json`));
      return isPlainFileStat(st);
    } catch { return false; }
  }

  _writeConflictMarker(artifactId, revision, existingStatus) {
    try {
      const markerPath = pathUnder(this.root, CONFLICT_DIR, artifactId, `${revision}.json`);
      writeJsonDurableSync(markerPath, {
        schemaVersion: 1, artifactId, revision, at: this._now(), existingStatus,
      }, { mode: 0o600, dirMode: 0o700 });
    } catch { /* 冲突已通过返回值报告；标记失败不改变“不覆盖”结果 */ }
  }

  _removeConflictMarker(artifactId, revision) {
    try {
      const markerPath = pathUnder(this.root, CONFLICT_DIR, artifactId, `${revision}.json`);
      if (!safeLstatOrNull(markerPath)) return;
      rmSync(markerPath, { force: true });
      try { fsyncDirSync(dirname(markerPath)); } catch { /* 忽略目录 fsync 不支持 */ }
    } catch { /* 清理失败忽略 */ }
  }

  _inspectRevisionUnsafe(artifactId, revision) {
    let dir;
    try { dir = revisionDir(this.root, artifactId, revision); } catch { return { status: 'not-captured' }; }
    let dst;
    try { dst = lstatSync(dir); } catch (err) {
      if (err && err.code === 'ENOENT') return { status: 'not-captured' };
      return { status: 'corrupt', error: 'revision-unreadable' };
    }
    if (!isPlainDirStat(dst)) return { status: 'corrupt', error: 'revision-dir-invalid' };
    const manifestPath = join(dir, 'manifest.json');
    let mst;
    try { mst = lstatSync(manifestPath); } catch (err) {
      if (err && err.code === 'ENOENT') return { status: 'not-captured' };
      return { status: 'corrupt', error: 'manifest-unreadable' };
    }
    if (!isPlainFileStat(mst)) return { status: 'corrupt', error: 'manifest-unreadable' };
    let raw;
    try { raw = JSON.parse(readFileSync(manifestPath, 'utf8')); } catch { return { status: 'corrupt', error: 'manifest-unreadable' }; }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { status: 'corrupt', error: 'manifest-invalid' };

    if (raw.schemaVersion === 1) {
      if (!this._validV1(raw, artifactId, revision)) return { status: 'corrupt', error: 'manifest-invalid' };
      const manifest = manifestView(raw);
      const blobs = this._verifyLegacyBlobs(dir, manifest);
      if (blobs === 'corrupt') return { status: 'corrupt', manifest, error: 'blob-corrupt' };
      if (blobs === 'missing') return { status: 'missing-blob', manifest, error: 'blob-missing' };
      if (this._hasConflictMarker(artifactId, revision)) return { status: 'revision-conflict', manifest, error: 'capture-conflict' };
      return { status: 'ok', manifest };
    }
    if (raw.schemaVersion === 2) {
      if (!this._validV2(raw, artifactId, revision)) return { status: 'corrupt', error: 'manifest-invalid' };
      const manifest = manifestView(raw);
      let cas;
      try { cas = this._casStore(); } catch { return { status: 'corrupt', manifest, error: 'cas-unavailable' }; }
      let missing = false;
      let corrupt = false;
      for (const f of manifest.files) {
        let got;
        try { got = cas.get({ sha256: f.sha256, size: f.size }); } catch { corrupt = true; continue; }
        if (!got || !got.ok) {
          if (got && got.reason === 'missing') missing = true;
          else corrupt = true;
        }
      }
      if (corrupt) return { status: 'corrupt', manifest, error: 'blob-corrupt' };
      if (missing) return { status: 'missing-blob', manifest, error: 'blob-missing' };
      if (this._hasConflictMarker(artifactId, revision)) return { status: 'revision-conflict', manifest, error: 'capture-conflict' };
      return { status: 'ok', manifest };
    }
    return { status: 'corrupt', error: 'manifest-invalid' };
  }

  /**
   * 明确状态读取：ok | not-captured | corrupt | missing-blob | revision-conflict。
   * 详情读取会按需校验 manifest 引用的全部 CAS/内嵌 blob 的哈希与大小；列表 API 不读内容。
   */
  inspectRevision(artifactId, revision) {
    try { return this._inspectRevisionUnsafe(artifactId, revision); }
    catch { return { status: 'corrupt', error: 'inspect-failed' }; }
  }

  /** 兼容旧调用：manifest 损坏返回 null（不伪装成空快照）；CAS 缺块由 inspect/readEntry 报告。 */
  readManifest(artifactId, revision) {
    let dir;
    try { dir = revisionDir(this.root, artifactId, revision); } catch { return null; }
    let dst;
    try { dst = lstatSync(dir); } catch { return null; }
    if (!isPlainDirStat(dst)) return null;
    const manifestPath = join(dir, 'manifest.json');
    let mst;
    try { mst = lstatSync(manifestPath); } catch { return null; }
    if (!isPlainFileStat(mst)) return null;
    let raw;
    try { raw = JSON.parse(readFileSync(manifestPath, 'utf8')); } catch { return null; }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (raw.schemaVersion === 1) return this._validV1(raw, artifactId, revision) ? manifestView(raw) : null;
    if (raw.schemaVersion === 2) return this._validV2(raw, artifactId, revision) ? manifestView(raw) : null;
    return null;
  }

  readEntry(artifactId, revision, rel) {
    let dir;
    try { dir = revisionDir(this.root, artifactId, revision); } catch { return null; }
    const manifest = this.readManifest(artifactId, revision);
    if (!manifest) return null;
    const target = rel === undefined || rel === null || rel === '' ? manifest.entryName : rel;
    if (!isSafeSnapshotRel(target)) return null;
    const item = manifest.files.find((f) => f.path === target);
    if (!item) return null;
    if (manifest.schemaVersion === 2) {
      let got;
      try { got = this._casStore().get({ sha256: item.sha256, size: item.size }); } catch { return null; }
      if (!got || !got.ok) return null;
      return { buffer: got.bytes, path: item.path, manifest };
    }
    const hash = item.hash;
    const blobPath = join(dir, hash);
    let st;
    try { st = lstatSync(blobPath); } catch { return null; }
    if (!isPlainFileStat(st)) return null;
    let buffer;
    try { buffer = readFileSync(blobPath); } catch { return null; }
    if (buffer.length !== item.size) return null;
    if (createHash('sha256').update(buffer).digest('hex') !== hash) return null;
    return { buffer, path: item.path, manifest };
  }

  readTextEntry(artifactId, revision, entryName) {
    const m = this.readManifest(artifactId, revision);
    if (!m) return null;
    const entry = this.readEntry(artifactId, revision, entryName === undefined ? m.entryName : entryName);
    if (!entry) return null;
    return { text: entry.buffer.toString('utf8'), manifest: m };
  }

  /** 崩溃安全删除：rename 到 history/.trash 后递归删；中断残留由 reconcile() 清理。 */
  removeRevision(artifactId, revision) {
    try {
      if (!WB_RE.test(String(artifactId)) || !REV_RE.test(String(revision))) return;
      const dir = revisionDir(this.root, artifactId, revision);
      this._withArtifactLock(artifactId, () => {
        const st = safeLstatOrNull(dir);
        if (st) {
          const trashDir = pathUnder(this.root, TRASH_DIR);
          mkdirSync(trashDir, { recursive: true, mode: 0o700 });
          const trashPath = join(trashDir, `rev-${artifactId}-${revision}-${randomBytes(6).toString('hex')}`);
          try {
            hookCall(this.hooks, 'beforeRemoveRename', { artifactId, revision });
            hookCall(this.hooks, 'beforeTrashRename', { artifactId, revision });
            renameSync(dir, trashPath);
          } catch {
            return; // rename 失败或注入中断：revision 仍在原位，保持可见状态
          }
          try { fsyncDirSync(pathUnder(this.root, artifactId, 'revisions')); } catch { /* 忽略 */ }
          try { fsyncDirSync(trashDir); } catch { /* 忽略 */ }
          try {
            hookCall(this.hooks, 'afterRemoveRename', { artifactId, revision });
            hookCall(this.hooks, 'afterTrashRename', { artifactId, revision });
          } catch { /* rename 已生效；目录已不可见，继续尝试清理垃圾 */ }
          try {
            hookCall(this.hooks, 'beforeTrashCleanup', {});
            hookCall(this.hooks, 'beforeTrashRemove', {});
            rmSync(trashPath, { recursive: true, force: true });
            try { fsyncDirSync(trashDir); } catch { /* 忽略 */ }
            hookCall(this.hooks, 'afterTrashRemove', {});
          } catch { /* 崩溃注入/清理失败：残留留在 .trash，由 reconcile() 清理 */ }
        }
        if (!safeLstatOrNull(dir)) this._removeConflictMarker(artifactId, revision);
      });
    } catch { /* 清理失败不影响当前画面，最多留占空间 */ }
  }

  removeArtifact(artifactId) {
    try {
      if (!WB_RE.test(String(artifactId))) return;
      const artDir = pathUnder(this.root, artifactId);
      this._withArtifactLock(artifactId, () => {
        const trashDir = pathUnder(this.root, TRASH_DIR);
        if (safeLstatOrNull(artDir)) {
          mkdirSync(trashDir, { recursive: true, mode: 0o700 });
          const trashPath = join(trashDir, `artifact-${artifactId}-${randomBytes(6).toString('hex')}`);
          try {
            hookCall(this.hooks, 'beforeRemoveArtifactRename', { artifactId });
            hookCall(this.hooks, 'beforeTrashRename', { artifactId });
            renameSync(artDir, trashPath);
          } catch {
            return; // 同理：目录仍在原位
          }
          try { fsyncDirSync(this.root); } catch { /* 忽略 */ }
          try { fsyncDirSync(trashDir); } catch { /* 忽略 */ }
          try {
            hookCall(this.hooks, 'afterRemoveArtifactRename', { artifactId });
            hookCall(this.hooks, 'afterTrashRename', { artifactId });
          } catch { /* 忽略 */ }
          try {
            hookCall(this.hooks, 'beforeTrashCleanup', {});
            hookCall(this.hooks, 'beforeTrashRemove', {});
            rmSync(trashPath, { recursive: true, force: true });
            try { fsyncDirSync(trashDir); } catch { /* 忽略 */ }
            hookCall(this.hooks, 'afterTrashRemove', {});
          } catch { /* reconcile() 清理 */ }
        }
        if (!safeLstatOrNull(artDir)) {
          try {
            const confDir = pathUnder(this.root, CONFLICT_DIR, artifactId);
            if (safeLstatOrNull(confDir)) {
              mkdirSync(trashDir, { recursive: true, mode: 0o700 });
              const trashConf = join(trashDir, `conflicts-${artifactId}-${randomBytes(6).toString('hex')}`);
              let moved = false;
              try { renameSync(confDir, trashConf); moved = true; } catch { /* 回退到直接清理派生标记 */ }
              try { rmSync(moved ? trashConf : confDir, { recursive: true, force: true }); } catch { /* 忽略 */ }
              try { fsyncDirSync(pathUnder(this.root, CONFLICT_DIR)); } catch { /* 忽略 */ }
            }
          } catch { /* 忽略 */ }
        }
      });
    } catch { /* 同上 */ }
  }

  /** 只读体检用：列出根下实际存在的修订目录名（不解析 manifest、不读 CAS 内容、不公开路径）。 */
  listRevisionDirs(artifactId) {
    try {
      return readdirSync(pathUnder(this.root, artifactId, 'revisions'), { withFileTypes: true })
        .filter((d) => d.isDirectory() && REV_RE.test(d.name)).map((d) => d.name);
    } catch { return []; }
  }

  _legacyStatus(dir, artifactId, revision) {
    let dst;
    try { dst = lstatSync(dir); } catch { return null; }
    if (!isPlainDirStat(dst)) return null;
    const manifestPath = join(dir, 'manifest.json');
    let mst = null;
    try { mst = lstatSync(manifestPath); } catch { mst = null; }
    let raw = null;
    let parsed = false;
    if (isPlainFileStat(mst)) {
      try { raw = JSON.parse(readFileSync(manifestPath, 'utf8')); parsed = true; } catch { parsed = false; }
    }
    if (parsed && raw && typeof raw === 'object' && !Array.isArray(raw)) {
      if (raw.schemaVersion === 2) return null;
      if (raw.schemaVersion === 1) {
        if (!this._validV1(raw, artifactId, revision)) return 'corrupt';
        return this._verifyLegacyBlobs(dir, manifestView(raw));
      }
    }
    // schemaVersion 非 1/2 或 manifest 不可解析：若目录内仍有内嵌 hash blob，按损坏旧布局计数。
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return null; }
    const hasEmbedded = entries.some((e) => e.isFile() && HASH_RE.test(e.name));
    return hasEmbedded ? 'corrupt' : null;
  }

  /**
   * 只读统计旧布局（v1 manifest/内嵌文件）：数量与既有损坏/缺失，不修复、不删除、不换算。
   * 返回 { total, ok, corrupt, missing, damaged }（damaged = corrupt + missing）。
   */
  legacyStats() {
    const stats = { total: 0, ok: 0, corrupt: 0, missing: 0, damaged: 0 };
    let artifacts;
    try { artifacts = readdirSync(this.root, { withFileTypes: true }); } catch { return stats; }
    for (const d of artifacts) {
      if (!d.isDirectory() || d.isSymbolicLink() || !WB_RE.test(d.name)) continue;
      let revs;
      try { revs = readdirSync(pathUnder(this.root, d.name, 'revisions'), { withFileTypes: true }); } catch { continue; }
      for (const r of revs) {
        if (!r.isDirectory() || r.isSymbolicLink() || !REV_RE.test(r.name)) continue;
        const status = this._legacyStatus(pathUnder(this.root, d.name, 'revisions', r.name), d.name, r.name);
        if (!status) continue;
        stats.total += 1;
        stats[status] += 1;
      }
    }
    stats.damaged = stats.corrupt + stats.missing;
    return stats;
  }

  /**
   * 启动对账（幂等）：清理 artifact/tmp 半成品与 .trash 残留；报告冲突标记与无 manifest 的未完成修订。
   * 不修改任何不可变 manifest，不删除可见修订，不碰旧布局/备份。
   */
  reconcile() {
    const result = {
      ok: true,
      cleaned: { tmp: 0, trash: 0, staleConflicts: 0 },
      conflicts: [],
      conflictCount: 0,
      incomplete: [],
      incompleteCount: 0,
    };
    let rootStat;
    try { rootStat = lstatSync(this.root); } catch { return result; }
    if (!isPlainDirStat(rootStat)) return result;

    let artifacts = [];
    try { artifacts = readdirSync(this.root, { withFileTypes: true }); } catch { artifacts = []; }
    for (const d of artifacts) {
      if (!d.isDirectory() || d.isSymbolicLink() || !WB_RE.test(d.name)) continue;
      const tmpDir = pathUnder(this.root, d.name, 'tmp');
      try {
        if (isPlainDirStat(lstatSync(tmpDir))) {
          rmSync(tmpDir, { recursive: true, force: true });
          result.cleaned.tmp += 1;
        }
      } catch { /* 目录不存在或不可清理：不阻断其它对账 */ }
      let revs = [];
      try { revs = readdirSync(pathUnder(this.root, d.name, 'revisions'), { withFileTypes: true }); } catch { revs = []; }
      for (const r of revs) {
        if (!r.isDirectory() || r.isSymbolicLink() || !REV_RE.test(r.name)) continue;
        const revDir = pathUnder(this.root, d.name, 'revisions', r.name);
        let mst = null;
        try { mst = lstatSync(join(revDir, 'manifest.json')); } catch { mst = null; }
        if (!isPlainFileStat(mst)) result.incomplete.push({ artifactId: d.name, revision: r.name });
      }
    }

    const trashDir = pathUnder(this.root, TRASH_DIR);
    try {
      if (isPlainDirStat(lstatSync(trashDir))) {
        let entries = [];
        try { entries = readdirSync(trashDir); } catch { entries = []; }
        for (const name of entries) {
          try {
            rmSync(join(trashDir, name), { recursive: true, force: true });
            result.cleaned.trash += 1;
          } catch { /* 单条清理失败留待下次对账 */ }
        }
        try { fsyncDirSync(trashDir); } catch { /* 忽略 */ }
      }
    } catch { /* .trash 不存在：无需清理 */ }

    const confRoot = pathUnder(this.root, CONFLICT_DIR);
    try {
      if (isPlainDirStat(lstatSync(confRoot))) {
        let artDirs = [];
        try { artDirs = readdirSync(confRoot, { withFileTypes: true }); } catch { artDirs = []; }
        for (const a of artDirs) {
          if (!a.isDirectory() || a.isSymbolicLink() || !WB_RE.test(a.name)) continue;
          const artConf = join(confRoot, a.name);
          let files = [];
          try { files = readdirSync(artConf, { withFileTypes: true }); } catch { files = []; }
          for (const f of files) {
            if (!f.isFile() || f.isSymbolicLink() || !f.name.endsWith('.json')) continue;
            const rev = f.name.slice(0, -5);
            if (!REV_RE.test(rev)) continue;
            const markerPath = join(artConf, f.name);
            let marker = null;
            try { marker = JSON.parse(readFileSync(markerPath, 'utf8')); } catch { marker = null; }
            const revDir = pathUnder(this.root, a.name, 'revisions', rev);
            const revExists = !!safeLstatOrNull(revDir);
            const validMarker = marker && typeof marker === 'object' && marker.artifactId === a.name && marker.revision === rev;
            if (!validMarker || !revExists) {
              try {
                rmSync(markerPath, { force: true });
                result.cleaned.staleConflicts += 1;
              } catch { /* 忽略 */ }
              continue;
            }
            result.conflicts.push({
              artifactId: a.name, revision: rev,
              at: typeof marker.at === 'number' && Number.isFinite(marker.at) ? marker.at : null,
            });
          }
          try { if (readdirSync(artConf).length === 0) rmSync(artConf, { recursive: true, force: true }); } catch { /* 忽略 */ }
        }
      }
    } catch { /* .conflicts 不存在：无冲突记录 */ }

    const byId = (x, y) => (x.artifactId < y.artifactId ? -1 : x.artifactId > y.artifactId ? 1
      : x.revision < y.revision ? -1 : x.revision > y.revision ? 1 : 0);
    result.conflicts.sort(byId);
    result.incomplete.sort(byId);
    result.conflictCount = result.conflicts.length;
    result.incompleteCount = result.incomplete.length;
    return result;
  }
}

// ———————————————————— R2b W3-4：CAS 历史 GC（标记-清扫） ————————————————————
// 单次、有界、无后台定时器。根集合 = 当前 workbench writeback.last.before
// + historyRoot 下全部 v2 manifest 的 files[].sha256 + extraRoots（未决 intent 引用）。
// 只清扫 casRoot 下两字符分片目录中的 64 位 hex 对象；旧布局目录、备份、tmp 不在范围内。

const GC_DEFAULT_GRACE_MS = 24 * 60 * 60 * 1000;
const GC_DEFAULT_MAX_ENTRIES = 100000;
const GC_AUDIT_SCHEMA_VERSION = 1;
const GC_AUDIT_KIND = 'side-workbench-gc-audit';

function gcError(code, message) {
  return { code, message };
}

function gcSummary(now) {
  return {
    ok: true,
    at: now,
    scanned: 0,
    referenced: 0,
    deleted: 0,
    deletedBytes: 0,
    skippedYoung: 0,
    skippedUnsafe: 0,
    skippedV1: 0,
    manifestCount: 0,
    errors: [],
    aborted: false,
    reason: null,
  };
}

function addBlobRoot(roots, ref) {
  if (typeof ref === 'string') {
    if (HASH_RE.test(ref)) roots.add(ref);
    return;
  }
  if (ref && typeof ref === 'object' && !Array.isArray(ref)
    && typeof ref.sha256 === 'string' && HASH_RE.test(ref.sha256)) {
    roots.add(ref.sha256);
  }
}

/** 归一化 workbenches 入参：数组/迭代器/Map/[id, wb] 条目/manager(_workbenches Map)。 */
function* gcWorkbenchList(input) {
  if (input === null || input === undefined || typeof input === 'string') return;
  if (input instanceof Map) {
    for (const value of input.values()) yield* gcWorkbenchValues(value);
    return;
  }
  if (typeof input === 'object' || typeof input === 'function') {
    const map = input._workbenches instanceof Map ? input._workbenches
      : input.workbenches instanceof Map ? input.workbenches : null;
    if (map) {
      for (const value of map.values()) yield* gcWorkbenchValues(value);
      return;
    }
  }
  if (typeof input[Symbol.iterator] === 'function') {
    for (const item of input) yield* gcWorkbenchValues(item);
    return;
  }
  yield* gcWorkbenchValues(input);
}

function* gcWorkbenchValues(value) {
  if (value === null || value === undefined) return;
  if (Array.isArray(value)) {
    if (value.length === 2 && typeof value[0] === 'string' && value[1] && typeof value[1] === 'object') yield value[1];
    return;
  }
  if (typeof value === 'object') yield value;
}

/**
 * 扫描全部历史 artifact/revision 的 manifest：
 * - schemaVersion 1：旧布局兼容窗口，不是 CAS 引用，计入 skippedV1，不失败；
 * - schemaVersion 2：形状校验失败即 fail-closed；
 * - manifest 缺失（未发布半成品）不视为引用，也不阻塞 GC；
 * - manifest 不可读/损坏/形状非法：返回中止信息，调用方不得删除任何 blob。
 */
function gcScanHistory(historyRoot, validator, roots, summary, state) {
  const abort = (reason, code, message) => ({ aborted: true, reason, error: gcError(code, message) });
  let rootStat;
  try { rootStat = lstatSync(historyRoot); } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    return abort('history-unreadable', 'history-unreadable', `历史根目录不可读：${err && err.code ? err.code : '未知错误'}`);
  }
  if (!isPlainDirStat(rootStat)) return abort('history-unreadable', 'history-unreadable', '历史根目录不是普通目录');
  let artifacts;
  try { artifacts = readdirSync(historyRoot, { withFileTypes: true }); } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    return abort('history-unreadable', 'history-unreadable', `历史根目录不可读：${err && err.code ? err.code : '未知错误'}`);
  }
  for (const art of artifacts) {
    if (art.name.startsWith('.')) continue;
    const artDir = join(historyRoot, art.name);
    let ast;
    try { ast = lstatSync(artDir); } catch (err) {
      if (err && err.code === 'ENOENT') continue;
      return abort('history-unreadable', 'history-unreadable', `历史 artifact 不可读：${err && err.code ? err.code : '未知错误'}`);
    }
    if (ast.isSymbolicLink()) return abort('manifest-corrupt', 'manifest-corrupt', '历史 artifact 目录为符号链接');
    if (!isPlainDirStat(ast)) continue; // 根下的普通散落文件不属于历史布局，忽略
    const revsDir = join(artDir, 'revisions');
    let rst;
    try { rst = lstatSync(revsDir); } catch (err) {
      if (err && err.code === 'ENOENT') continue;
      return abort('history-unreadable', 'history-unreadable', `历史 revisions 目录不可读：${err && err.code ? err.code : '未知错误'}`);
    }
    if (!isPlainDirStat(rst)) return abort('manifest-corrupt', 'manifest-corrupt', '历史 revisions 不是普通目录');
    let revs;
    try { revs = readdirSync(revsDir, { withFileTypes: true }); } catch (err) {
      if (err && err.code === 'ENOENT') continue;
      return abort('history-unreadable', 'history-unreadable', `历史 revisions 目录不可读：${err && err.code ? err.code : '未知错误'}`);
    }
    for (const rev of revs) {
      if (rev.name.startsWith('.')) continue;
      const revDir = join(revsDir, rev.name);
      let vst;
      try { vst = lstatSync(revDir); } catch (err) {
        if (err && err.code === 'ENOENT') continue;
        return abort('history-unreadable', 'history-unreadable', `历史 revision 不可读：${err && err.code ? err.code : '未知错误'}`);
      }
      if (vst.isSymbolicLink()) return abort('manifest-corrupt', 'manifest-corrupt', '历史 revision 目录为符号链接');
      if (!isPlainDirStat(vst)) continue;
      state.entries += 1;
      if (state.entries > state.maxEntries) {
        return abort('entry-limit', 'entry-limit', '历史 manifest 扫描超过条目上限');
      }
      const manifestPath = join(revDir, 'manifest.json');
      let mst;
      try { mst = lstatSync(manifestPath); } catch (err) {
        if (err && err.code === 'ENOENT') continue; // 未发布 manifest 的半成品：不构成 CAS 引用
        return abort('manifest-corrupt', 'manifest-corrupt', `历史 manifest 不可读：${err && err.code ? err.code : '未知错误'}`);
      }
      if (!isPlainFileStat(mst)) return abort('manifest-corrupt', 'manifest-corrupt', '历史 manifest 不是普通文件');
      let raw;
      try { raw = JSON.parse(readFileSync(manifestPath, 'utf8')); } catch {
        return abort('manifest-corrupt', 'manifest-corrupt', '历史 manifest 损坏或不可读');
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return abort('manifest-corrupt', 'manifest-corrupt', '历史 manifest 形状非法');
      }
      if (raw.schemaVersion === 1) {
        // 旧布局（内嵌文件）只读兼容，不视为 CAS 引用，也不因此失败。
        summary.skippedV1 += 1;
        continue;
      }
      if (raw.schemaVersion !== 2) {
        return abort('manifest-corrupt', 'manifest-corrupt', '历史 manifest 版本非法');
      }
      if (!validator._validV2(raw, art.name, rev.name)) {
        return abort('manifest-corrupt', 'manifest-corrupt', '历史 manifest 形状非法');
      }
      summary.manifestCount += 1;
      for (const f of raw.files) roots.add(f.sha256);
    }
  }
  return null;
}

/** 枚举 CAS 候选对象；超过条目上限时 fail-closed（此时尚未删除任何对象）。 */
function gcScanCas(casRoot, state) {
  const abort = (reason, code, message) => ({ aborted: true, reason, error: gcError(code, message) });
  let rootStat;
  try { rootStat = lstatSync(casRoot); } catch (err) {
    if (err && err.code === 'ENOENT') return { aborted: false, candidates: [], scanned: 0 };
    return abort('cas-unreadable', 'cas-unreadable', `CAS 根目录不可读：${err && err.code ? err.code : '未知错误'}`);
  }
  if (!isPlainDirStat(rootStat)) return abort('cas-unreadable', 'cas-unreadable', 'CAS 根目录不是普通目录');
  let shards;
  try { shards = readdirSync(casRoot, { withFileTypes: true }); } catch (err) {
    if (err && err.code === 'ENOENT') return { aborted: false, candidates: [], scanned: 0 };
    return abort('cas-unreadable', 'cas-unreadable', `CAS 根目录不可读：${err && err.code ? err.code : '未知错误'}`);
  }
  const candidates = [];
  let scanned = 0;
  for (const shard of shards) {
    if (!/^[0-9a-f]{2}$/.test(shard.name)) continue;
    const shardDir = join(casRoot, shard.name);
    let sst;
    try { sst = lstatSync(shardDir); } catch (err) {
      if (err && err.code === 'ENOENT') continue;
      return abort('cas-unreadable', 'cas-unreadable', `CAS 分片不可读：${err && err.code ? err.code : '未知错误'}`);
    }
    if (!isPlainDirStat(sst)) continue; // 符号链接/非目录分片不跟随，也不清理
    let entries;
    try { entries = readdirSync(shardDir, { withFileTypes: true }); } catch (err) {
      if (err && err.code === 'ENOENT') continue;
      return abort('cas-unreadable', 'cas-unreadable', `CAS 分片不可读：${err && err.code ? err.code : '未知错误'}`);
    }
    for (const entry of entries) {
      state.entries += 1;
      if (state.entries > state.maxEntries) {
        return abort('entry-limit', 'entry-limit', 'CAS 扫描超过条目上限');
      }
      if (!HASH_RE.test(entry.name) || entry.name.slice(0, 2) !== shard.name) continue;
      scanned += 1;
      const full = join(shardDir, entry.name);
      let st;
      try { st = lstatSync(full); } catch (err) {
        if (err && err.code === 'ENOENT') continue; // 并发删除
        return abort('cas-unreadable', 'cas-unreadable', `CAS 对象不可读：${err && err.code ? err.code : '未知错误'}`);
      }
      if (!isPlainFileStat(st)) {
        candidates.push({ sha256: entry.name, path: full, unsafe: true, size: 0, mtimeMs: 0 });
        continue;
      }
      candidates.push({ sha256: entry.name, path: full, unsafe: false, size: st.size, mtimeMs: st.mtimeMs });
    }
  }
  return { aborted: false, candidates, scanned };
}

function gcSweep(candidates, roots, summary, cutoff) {
  const touchedDirs = new Set();
  for (const c of candidates) {
    if (c.unsafe) { summary.skippedUnsafe += 1; continue; }
    if (roots.has(c.sha256)) { summary.referenced += 1; continue; }
    if (!(c.mtimeMs < cutoff)) { summary.skippedYoung += 1; continue; }
    // 删除前再次确认：仍非根、仍是普通文件、仍早于宽限期。
    if (roots.has(c.sha256)) { summary.referenced += 1; continue; }
    let st;
    try { st = lstatSync(c.path); } catch (err) {
      if (err && err.code === 'ENOENT') continue;
      summary.errors.push(gcError('delete-recheck-failed', `删除前复核 CAS 对象失败：${err && err.code ? err.code : '未知错误'}`));
      continue;
    }
    if (!isPlainFileStat(st)) { summary.skippedUnsafe += 1; continue; }
    if (!(st.mtimeMs < cutoff)) { summary.skippedYoung += 1; continue; }
    try {
      unlinkSync(c.path);
    } catch (err) {
      if (err && err.code === 'ENOENT') continue;
      summary.errors.push(gcError('delete-failed', `删除 CAS 对象失败：${err && err.code ? err.code : '未知错误'}`));
      continue;
    }
    summary.deleted += 1;
    summary.deletedBytes += st.size;
    touchedDirs.add(dirname(c.path));
  }
  for (const dir of touchedDirs) {
    try { fsyncDirSync(dir); } catch (err) {
      summary.errors.push(gcError('fsync-failed', `CAS 分片目录同步失败：${err && err.code ? err.code : '未知错误'}`));
    }
  }
}

/**
 * R2b W3-4：CAS 历史 GC（单次有界标记-清扫，无后台定时器）。
 *
 * @param {object} options
 * @param {string} options.historyRoot 历史根目录（只读扫描 manifest；旧布局目录不删除）
 * @param {string} options.casRoot CAS 根目录（只清扫两字符分片中的 64 位 hex 普通文件）
 * @param {Iterable|Map|object} [options.workbenches] workbench 记录集合/Map/manager；读取 `.writeback.last.before`
 * @param {Iterable|string|object} [options.extraRoots] 额外根引用：sha256 字符串或 {sha256}
 * @param {number} [options.graceMs=86400000] 宽限期毫秒；只删 mtime 严格早于 now-graceMs 的无引用对象
 * @param {number} [options.now=Date.now()] 当前时间（可注入假时钟）
 * @param {number} [options.maxEntries=100000] 单次扫描条目上限（manifests + CAS 目录条目）；超限 fail-closed
 * @param {string|null} [options.auditPath=null] 审计 JSON 路径；原子写入、脱敏、不含绝对路径
 * @returns {object} 摘要：{ ok, at, scanned, referenced, deleted, deletedBytes, skippedYoung,
 *   skippedUnsafe, skippedV1, manifestCount, errors, aborted, reason }
 */
export function collectGarbage({
  historyRoot,
  casRoot,
  workbenches = [],
  extraRoots = [],
  graceMs = GC_DEFAULT_GRACE_MS,
  now = Date.now(),
  maxEntries = GC_DEFAULT_MAX_ENTRIES,
  auditPath = null,
} = {}) {
  const at = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  const summary = gcSummary(at);
  const finalize = () => {
    summary.ok = !summary.aborted && summary.errors.length === 0;
    if (typeof auditPath === 'string' && auditPath !== '') {
      try {
        writeJsonDurableSync(auditPath, {
          schemaVersion: GC_AUDIT_SCHEMA_VERSION,
          kind: GC_AUDIT_KIND,
          ok: summary.ok,
          aborted: summary.aborted,
          reason: summary.reason,
          at: summary.at,
          scanned: summary.scanned,
          referenced: summary.referenced,
          deleted: summary.deleted,
          deletedBytes: summary.deletedBytes,
          skippedYoung: summary.skippedYoung,
          skippedUnsafe: summary.skippedUnsafe,
          skippedV1: summary.skippedV1,
          manifestCount: summary.manifestCount,
          graceMs,
          maxEntries,
          errors: summary.errors.map((e) => ({ code: e.code, message: e.message })),
        }, { mode: 0o600, dirMode: 0o700 });
      } catch (err) {
        summary.errors.push(gcError('audit-write-failed', `GC 审计写入失败：${err && err.code ? err.code : '未知错误'}`));
        summary.ok = false;
      }
    }
    return summary;
  };
  const fail = (reason, code, message) => {
    summary.aborted = true;
    summary.reason = reason;
    summary.errors.push(gcError(code, message));
    return finalize();
  };

  if (typeof historyRoot !== 'string' || historyRoot === '') {
    return fail('invalid-argument', 'invalid-argument', 'historyRoot 必须是目录路径');
  }
  if (typeof casRoot !== 'string' || casRoot === '') {
    return fail('invalid-argument', 'invalid-argument', 'casRoot 必须是目录路径');
  }
  if (typeof graceMs !== 'number' || !Number.isFinite(graceMs) || graceMs < 0) {
    return fail('invalid-argument', 'invalid-argument', 'graceMs 必须是非负有限数字');
  }
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    return fail('invalid-argument', 'invalid-argument', 'maxEntries 必须是正整数');
  }

  const roots = new Set();
  try {
    for (const wb of gcWorkbenchList(workbenches)) {
      const last = wb && wb.writeback && wb.writeback.last;
      if (last && typeof last === 'object') addBlobRoot(roots, last.before);
    }
    if (typeof extraRoots === 'string'
      || (extraRoots && typeof extraRoots === 'object' && !Array.isArray(extraRoots)
        && typeof extraRoots[Symbol.iterator] !== 'function')) {
      addBlobRoot(roots, extraRoots);
    } else if (extraRoots && typeof extraRoots[Symbol.iterator] === 'function') {
      for (const item of extraRoots) addBlobRoot(roots, item);
    }
  } catch {
    return fail('invalid-argument', 'invalid-argument', 'GC 根引用不可枚举');
  }

  const state = { entries: 0, maxEntries };
  let validator;
  try {
    validator = new HistoryStore({ root: historyRoot });
  } catch {
    return fail('invalid-argument', 'invalid-argument', 'historyRoot 非法');
  }
  let historyAbort;
  try {
    historyAbort = gcScanHistory(resolve(historyRoot), validator, roots, summary, state);
  } catch {
    historyAbort = { aborted: true, reason: 'manifest-corrupt', error: gcError('manifest-corrupt', '历史 manifest 扫描失败') };
  }
  if (historyAbort) return fail(historyAbort.reason, historyAbort.error.code, historyAbort.error.message);

  let scan;
  try {
    scan = gcScanCas(resolve(casRoot), state);
  } catch {
    scan = { aborted: true, reason: 'cas-unreadable', error: gcError('cas-unreadable', 'CAS 扫描失败') };
  }
  summary.scanned = scan.scanned || 0;
  if (scan.aborted) return fail(scan.reason, scan.error.code, scan.error.message);

  gcSweep(scan.candidates, roots, summary, at - graceMs);
  return finalize();
}

const TAG_BLOCK = /<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/i;
const BLOCK_TAG = /<\/?(?:p|div|section|article|header|footer|main|nav|aside|h[1-6]|li|ul|ol|dl|dt|dd|tr|td|th|table|thead|tbody|tfoot|blockquote|pre|figure|figcaption|form|fieldset|legend|details|summary|br|hr)\b[^>]*>/i;
const ANY_TAG = /<[^>]*>/g;
const ENTITY_MAP = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', mdash: '—', ndash: '–', hellip: '…', middot: '·', laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', times: '×', divide: '÷', yen: '¥' };

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (m, code) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      if (!Number.isFinite(n) || n <= 0 || n > 0x10ffff) return m;
      try { return String.fromCodePoint(n); } catch { return m; }
    }
    return Object.prototype.hasOwnProperty.call(ENTITY_MAP, code.toLowerCase()) ? ENTITY_MAP[code.toLowerCase()] : m;
  });
}

/** 入口 HTML 的可见文本近似抽取：去脚本/样式/模板/SVG，块级标签换行，压缩空白。这不是浏览器渲染。 */
export function extractVisibleText(html) {
  let s = String(html || '');
  // 多轮去除嵌套块，去掉注释与 doctype。
  s = s.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<!doctype[^>]*>/gi, ' ');
  for (let i = 0; i < 4 && TAG_BLOCK.test(s); i += 1) s = s.replace(new RegExp(TAG_BLOCK.source, 'gi'), ' ');
  s = s.replace(BLOCK_TAG, '\n').replace(ANY_TAG, ' ').replace(/<[^>]*$/g, ' ');
  s = decodeEntities(s).replace(/\r\n?/g, '\n');
  const out = [];
  for (const raw of s.split('\n')) {
    const line = raw.replace(/[\t\f\v\u00a0 ]+/g, ' ').trim();
    if (line) out.push(line.length > HISTORY_LIMITS.maxTextUnitChars ? line.slice(0, HISTORY_LIMITS.maxTextUnitChars) + '…' : line);
  }
  return out;
}

export function diffTextUnits(beforeUnits, afterUnits) {
  const a = Array.isArray(beforeUnits) ? beforeUnits : [];
  const b = Array.isArray(afterUnits) ? afterUnits : [];
  if (a.length > HISTORY_LIMITS.maxDiffUnits || b.length > HISTORY_LIMITS.maxDiffUnits) return { ops: [], truncated: true, reason: 'too-many-units' };
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre += 1;
  let suffix = 0;
  while (suffix < a.length - pre && suffix < b.length - pre && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix += 1;
  const am = a.slice(pre, a.length - suffix);
  const bm = b.slice(pre, b.length - suffix);
  const n = am.length;
  const m = bm.length;
  let ops = [];
  if (n === 0 && m === 0) {
    ops = [];
  } else if (n === 0) {
    ops = bm.map((text) => ({ op: 'add', text }));
  } else if (m === 0) {
    ops = am.map((text) => ({ op: 'del', text }));
  } else {
    // 行级 LCS，n*m 受 maxDiffUnits^2 保护；每格 2 bit 方向，避免大数组对象化。
    const width = m + 1;
    const dir = new Uint8Array((n + 1) * width);
    const dp = new Uint32Array(width);
    for (let i = 1; i <= n; i += 1) {
      let diag = 0;
      for (let j = 1; j <= m; j += 1) {
        const up = dp[j];
        let best = up;
        let d = 1;
        const left = dp[j - 1];
        if (left > best) { best = left; d = 2; }
        if (am[i - 1] === bm[j - 1]) {
          const cand = diag + 1;
          if (cand >= best) { best = cand; d = 3; }
        }
        diag = up;
        dp[j] = best;
        dir[i * width + j] = d;
      }
      dp[0] = 0;
    }
    const rev = [];
    let i = n;
    let j = m;
    while (i > 0 || j > 0) {
      if (i === 0) { rev.push({ op: 'add', text: bm[j - 1] }); j -= 1; continue; }
      if (j === 0) { rev.push({ op: 'del', text: am[i - 1] }); i -= 1; continue; }
      const d = dir[i * width + j];
      if (d === 3) { rev.push({ op: 'equal', text: am[i - 1] }); i -= 1; j -= 1; }
      else if (d === 1) { rev.push({ op: 'del', text: am[i - 1] }); i -= 1; }
      else { rev.push({ op: 'add', text: bm[j - 1] }); j -= 1; }
    }
    rev.reverse();
    ops = rev;
  }
  if (pre > 0) ops.unshift({ op: 'equal', text: a[pre - 1] });
  if (suffix > 0) ops.push({ op: 'equal', text: a[a.length - suffix] });
  // 只保留变化附近的上下文；中间未变化的段落用 skip 标记。
  const marks = [];
  ops.forEach((o, idx) => { if (o.op !== 'equal') marks.push(idx); });
  if (marks.length === 0) return { ops: [], truncated: false, reason: null };
  const ranges = [];
  for (const idx of marks) {
    const start = Math.max(0, idx - 1);
    const end = Math.min(ops.length - 1, idx + 1);
    const last = ranges[ranges.length - 1];
    if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else ranges.push([start, end]);
  }
  const out = [];
  let truncated = false;
  let pendingSkip = false;
  for (let r = 0; r < ranges.length; r += 1) {
    const [start, end] = ranges[r];
    if (out.length > 0 && start > ranges[r - 1][1] + 1) pendingSkip = true;
    for (let idx = start; idx <= end; idx += 1) {
      if (pendingSkip) { out.push({ op: 'skip', text: '…' }); pendingSkip = false; }
      if (out.length >= HISTORY_LIMITS.maxDiffOps) { truncated = true; break; }
      out.push(ops[idx]);
    }
    if (truncated) break;
  }
  return { ops: out, truncated, reason: truncated ? 'op-limit' : null };
}

export function buildHistoryDiff({ artifactId, from, to, before, after, store }) {
  const beforeEntry = before.entryName;
  const afterEntry = after.entryName;
  const contentHash = (f) => (typeof f.hash === 'string' ? f.hash : f.sha256);
  const mapBefore = new Map(before.files.map((f) => [f.path, contentHash(f)]));
  const mapAfter = new Map(after.files.map((f) => [f.path, contentHash(f)]));
  const changed = [];
  let added = 0;
  let removed = 0;
  for (const [path, hash] of mapAfter) {
    if (!mapBefore.has(path)) { added += 1; changed.push({ path, status: 'added' }); }
    else if (mapBefore.get(path) !== hash) changed.push({ path, status: 'modified' });
  }
  for (const path of mapBefore.keys()) if (!mapAfter.has(path)) { removed += 1; changed.push({ path, status: 'removed' }); }
  changed.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
  let text = null;
  const beforeText = store.readTextEntry(artifactId, from.revision, beforeEntry);
  const afterText = store.readTextEntry(artifactId, to.revision, afterEntry);
  if (!beforeText || !afterText) {
    text = { available: false, reason: 'missing-snapshot', ops: [], truncated: false };
  } else if (!/\.html?$/i.test(beforeEntry) || !/\.html?$/i.test(afterEntry)) {
    text = { available: false, reason: 'non-html-entry', ops: [], truncated: false };
  } else {
    const a = extractVisibleText(beforeText.text);
    const b = extractVisibleText(afterText.text);
    const d = diffTextUnits(a, b);
    text = { available: true, reason: null, ops: d.ops, truncated: d.truncated, reasonDetail: d.reason || null,
      addedLines: a.length, removedLines: b.length };
  }
  return {
    ok: true,
    artifactId, from: { revision: from.revision, at: from.at, entryName: from.entryName },
    to: { revision: to.revision, at: to.at, entryName: to.entryName },
    files: { changed, added, removed, truncated: false },
    text,
    note: '仅比较本机保存的两个快照：文件清单按内容哈希，文本按入口页可见文字近似抽取与行级 LCS。不是浏览器渲染、视觉或行为对比。',
  };
}

export function publicHistory(items) {
  if (!Array.isArray(items)) return [];
  return items.map((e) => ({ revision: e.revision, state: e.state, at: e.at, entryName: e.entryName, fileCount: e.fileCount || 0, totalBytes: e.totalBytes || 0, reason: e.reason || null }));
}
