// R2b v1→v2 存储迁移（专用、可重入）与最小降级导出。
// 旧单文件只读；v2 域通过注入的 openDomain 回调打开（由真实 Storage 域或测试夹具提供）。

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  validateSessionRecord, validateWorkbenchRecord, M2_SCHEMA_VERSION,
} from '../vendor/workbench-core/index.js';
import { CasStore, writeJsonDurableSync, writeFileDurableSync, readJsonIfExists, ensureDirSync, fsyncDirSync } from './r2b-internal.js';
import { writebackMetadataError, strictBase64Size, isValidBlobRef, validateSessionRecordV1V2, validateWorkbenchRecordV1V2 } from './r2b-domain.js';

const KEY_RE = /^[A-Za-z0-9_-]+$/;
const MAX_ENTRY_BYTES = 4 * 1024 * 1024;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

export class MigrationError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'MigrationError';
    this.code = code;
    this.publicMessage = message;
    if (detail !== undefined) this.detail = detail;
  }
}

function sortKeys(obj) {
  const out = {};
  for (const k of Object.keys(obj).sort()) out[k] = obj[k];
  return out;
}

function isV1Session(rec) { return isObj(rec) && rec.schemaVersion === 1; }

/** 读取并校验旧单文件；不修改。返回 {ok, errors, sourceBytes, doc, counts}。 */
export function inspectLegacyFile(legacyPath) {
  const errors = [];
  let sourceBytes = null;
  let doc = null;
  try {
    sourceBytes = readFileSync(legacyPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      const empty = {
        unit: { name: 'side_workbench', version: 1 },
        global: null,
        tables: { sessions: {}, workbenches: {} },
      };
      return { ok: true, missing: true, errors: [], sourceBytes: Buffer.from(JSON.stringify(empty, null, 2) + '\n'), doc: empty, counts: { sessions: 0, workbenches: 0, blobs: 0 } };
    }
    return { ok: false, missing: false, errors: [`旧文件不可读：${err.code || 'IO'}`], sourceBytes: null, doc: null, counts: { sessions: 0, workbenches: 0, blobs: 0 } };
  }
  try { doc = JSON.parse(sourceBytes.toString('utf8')); } catch (err) {
    errors.push('旧文件不是合法 JSON');
    return { ok: false, missing: false, errors, sourceBytes, doc: null, counts: { sessions: 0, workbenches: 0, blobs: 0 } };
  }
  if (!isObj(doc)) {
    errors.push('旧文件必须是对象');
    return { ok: false, missing: false, errors, sourceBytes, doc: null, counts: { sessions: 0, workbenches: 0, blobs: 0 } };
  }
  if (!isObj(doc.unit) || doc.unit.name !== 'side_workbench' || doc.unit.version !== 1) errors.push('unit name/version 必须为 side_workbench/1');
  if (doc.global !== null && doc.global !== undefined) errors.push('global 必须为空（不迁移 global）');
  if (!isObj(doc.tables)) errors.push('tables 缺失或不是对象');
  else {
    const extra = Object.keys(doc.tables).filter((t) => t !== 'sessions' && t !== 'workbenches');
    if (extra.length) errors.push('tables 含未知表');
    for (const t of ['sessions', 'workbenches']) {
      if (!isObj(doc.tables[t])) { errors.push(`tables.${t} 缺失或不是对象`); continue; }
      for (const [key, rec] of Object.entries(doc.tables[t])) {
        if (!KEY_RE.test(key)) { errors.push(`${t} 键名非法：${key.slice(0, 80)}`); continue; }
        if (t === 'sessions') {
          if (!isObj(rec)) { errors.push(`sessions.${key} 不是对象`); continue; }
          if (rec.sessionId !== key) errors.push(`sessions.${key} 的 sessionId 与键不一致`);
          if (rec.schemaVersion !== 1) errors.push(`sessions.${key} 的 schemaVersion 必须为 1`);
          try { validateSessionRecord(rec); } catch (err) { errors.push(`sessions.${key} 非法：${err.message}`); }
        } else {
          if (!isObj(rec)) { errors.push(`workbenches.${key} 不是对象`); continue; }
          if (rec.id !== key) errors.push(`workbenches.${key} 的 id 与键不一致`);
          if (rec.schemaVersion !== 1) errors.push(`workbenches.${key} 的 schemaVersion 必须为 1`);
          try { validateWorkbenchRecord(rec); } catch (err) { errors.push(`workbenches.${key} 非法：${err.message}`); }
          const wbErr = writebackMetadataError(1, rec);
          if (wbErr) errors.push(`workbenches.${key} 写回非法：${wbErr}`);
        }
      }
    }
  }
  const tables = isObj(doc.tables) ? doc.tables : {};
  return {
    ok: errors.length === 0, missing: false, errors, sourceBytes, doc,
    counts: {
      sessions: isObj(tables.sessions) ? Object.keys(tables.sessions).length : 0,
      workbenches: isObj(tables.workbenches) ? Object.keys(tables.workbenches).length : 0,
      blobs: 0,
    },
  };
}

function keysHashOf(doc) {
  const canonical = {
    sessions: Object.keys((doc.tables && doc.tables.sessions) || {}).sort(),
    workbenches: Object.keys((doc.tables && doc.tables.workbenches) || {}).sort(),
  };
  return sha256(Buffer.from(JSON.stringify(canonical), 'utf8'));
}

function expectedV2Projection(record, kind, beforeRef) {
  const out = { ...record, schemaVersion: 2 };
  if (kind === 'workbenches' && isObj(out.writeback)) {
    out.writeback = { ...out.writeback, schemaVersion: 2 };
    if (isObj(out.writeback.last)) {
      const last = { ...out.writeback.last };
      delete last.beforeBytes;
      last.before = beforeRef;
      out.writeback.last = last;
    }
  }
  return out;
}

export class StorageMigrator {
  constructor({ home, dataRoot = null, storageRoot = null, now = () => Date.now(), cas = null, hooks = {} } = {}) {
    if (typeof home !== 'string' || home === '') throw new MigrationError('MIGRATION_INVALID_ROOT', '迁移根目录非法');
    this.home = resolve(home);
    this.dataRoot = resolve(dataRoot || join(this.home, 'side-workbench'));
    this.storageRoot = resolve(storageRoot || join(this.home, 'storages'));
    this.legacyPath = join(this.storageRoot, 'side_workbench.json');
    this.migrationsRoot = join(this.dataRoot, 'migrations', 'v2');
    this.statePath = join(this.migrationsRoot, 'state.json');
    this.completePath = join(this.migrationsRoot, 'complete.json');
    this.backupsRoot = join(this.dataRoot, 'backups');
    this.cas = cas || new CasStore({ root: join(this.dataRoot, 'blobs', 'sha256'), hooks });
    this._now = now;
    this.hooks = hooks || {};
  }

  iso(ms = this._now()) { return new Date(ms).toISOString(); }

  _setState(phase, fields = {}) {
    const prev = readJsonIfExists(this.statePath) || {};
    const next = {
      schemaVersion: 1,
      phase,
      startedAt: prev.startedAt || this.iso(),
      updatedAt: this.iso(),
      backup: prev.backup || null,
      counts: { sessions: prev.counts?.sessions || 0, workbenches: prev.counts?.workbenches || 0, converted: prev.counts?.converted || 0 },
      ...fields,
    };
    if (!next.error) delete next.error;
    writeJsonDurableSync(this.statePath, next, { hooks: this.hooks });
    return next;
  }

  _fail(err, state = {}) {
    try { this._setState('failed', { ...state, error: { code: err.code || 'MIGRATION_FAILED', message: String(err.publicMessage || err.message || '迁移失败').slice(0, 300) } }); } catch { /* 状态写失败不掩盖原错误 */ }
    if (err instanceof MigrationError) return err;
    return new MigrationError(err.code || 'MIGRATION_FAILED', `迁移失败：${err.message || err}`, err);
  }

  readComplete() {
    try {
      const c = readJsonIfExists(this.completePath);
      if (!c) return null;
      if (!isObj(c) || c.schemaVersion !== 1 || typeof c.completedAt !== 'string' || !isObj(c.backup)
        || typeof c.backup.path !== 'string' || typeof c.backup.sha256 !== 'string' || !Number.isInteger(c.backup.bytes)
        || typeof c.keysHash !== 'string' || !isObj(c.counts) || c.algorithmVersion !== 1 || !Array.isArray(c.warnings)) {
        return null;
      }
      return c;
    } catch { return null; }
  }

  /** 预检：只读旧文件；任何失败都不建 v2 表目录。 */
  precheck() {
    const legacy = inspectLegacyFile(this.legacyPath);
    const state = readJsonIfExists(this.statePath);
    let complete = null;
    try { complete = readJsonIfExists(this.completePath); } catch { complete = { corrupt: true }; }
    return {
      ok: legacy.ok,
      errors: legacy.errors,
      legacyMissing: legacy.missing,
      counts: legacy.counts,
      keysHash: legacy.ok ? keysHashOf(legacy.doc) : null,
      statePhase: state && state.phase ? state.phase : null,
      completePresent: existsSync(this.completePath),
      complete: complete && !complete.corrupt ? complete : null,
      _legacy: legacy,
    };
  }

  /**
   * 运行（或续跑）迁移。openDomain 必须是 async () => 已打开的 v2 域句柄。
   * 成功返回 { ok:true, domain, complete }（domain 保持打开）；失败抛 MigrationError 并写 state.failed。
   */
  async run({ openDomain } = {}) {
    if (typeof openDomain !== 'function') throw new MigrationError('MIGRATION_NO_DOMAIN', '缺少 v2 Domain 打开回调');
    const pre = this.precheck();
    const legacy = pre._legacy;
    if (!pre.ok) {
      const err = new MigrationError('MIGRATION_PRECHECK_FAILED', `旧数据预检失败（${pre.errors.length} 项）：${pre.errors[0] || '未知'}`, pre.errors);
      this._fail(err);
      throw err;
    }
    // 已有完成标记：检查完整性与备份，不重新迁移。
    if (pre.completePresent) {
      const comp = this.readComplete();
      if (!comp) {
        const err = new MigrationError('MIGRATION_COMPLETE_CORRUPT', '完成标记损坏，需修复；不自动迁移或覆盖');
        this._fail(err);
        throw err;
      }
      this._verifyBackupLight(comp);
      return { ok: true, alreadyComplete: true, complete: comp };
    }

    let domain = null;
    let backup = null;
    try {
      const prevState = readJsonIfExists(this.statePath) || {};
      // 备份：已有 state.backup 且文件字节与当前旧文件一致则复用；否则新建备份目录。
      const sourceHash = sha256(legacy.sourceBytes);
      if (prevState.backup && typeof prevState.backup.path === 'string') {
        const oldPath = resolve(this.dataRoot, prevState.backup.path);
        try {
          const b = readFileSync(oldPath);
          if (prevState.backup.sha256 === sourceHash && sha256(b) === sourceHash && b.length === prevState.backup.bytes) backup = prevState.backup;
        } catch { /* 重新备份 */ }
      }
      this._setState('precheck', { backup, counts: { ...pre.counts, converted: 0 } });
      if (!backup) {
        const stamp = this.iso().replace(/[:.]/g, '-');
        const dirRel = join('backups', `v2-${stamp}`);
        const dir = join(this.dataRoot, dirRel);
        const fileRel = join(dirRel, 'side_workbench.v1.json');
        const file = join(this.dataRoot, fileRel);
        ensureDirSync(dir, 0o700);
        writeFileDurableSync(file, legacy.sourceBytes, { hooks: this.hooks });
        const manifestRel = join(dirRel, 'manifest.json');
        writeJsonDurableSync(join(this.dataRoot, manifestRel), {
          schemaVersion: 1,
          createdAt: this.iso(),
          source: { path: 'storages/side_workbench.json', sha256: sourceHash, bytes: legacy.sourceBytes.length },
          backup: { path: fileRel, sha256: sourceHash, bytes: legacy.sourceBytes.length },
          counts: { sessions: pre.counts.sessions, workbenches: pre.counts.workbenches },
          version: { from: 1, to: 2 },
        }, { hooks: this.hooks });
        // 读回核对备份字节与哈希。
        const written = readFileSync(file);
        if (sha256(written) !== sourceHash || written.length !== legacy.sourceBytes.length) throw new MigrationError('MIGRATION_BACKUP_VERIFY', '备份字节/哈希核对失败');
        backup = { path: fileRel, sha256: sourceHash, bytes: legacy.sourceBytes.length };
        this.hooks?.onPhase?.('backup');
      }
      this._setState('backup', { backup, counts: { ...pre.counts, converted: 0 } });

      // 打开 v2 域（官方 backend 触发 bootstrap）。只在备份成功后才允许打开。
      this._setState('bootstrap', { backup, counts: { ...pre.counts, converted: 0 } });
      domain = await openDomain();
      if (!domain || !domain.table) throw new MigrationError('MIGRATION_OPEN_FAILED', 'v2 域未能打开');
      this.hooks?.onPhase?.('bootstrap');

      // 核对 bootstrap 的 key 集合与旧文件一致。
      const sTable = domain.table('sessions');
      const wTable = domain.table('workbenches');
      const sKeys = sTable.keys ? [...sTable.keys()].sort() : Object.keys((sTable.toJSON ? sTable.toJSON() : {})).sort();
      const wKeys = wTable.keys ? [...wTable.keys()].sort() : Object.keys((wTable.toJSON ? wTable.toJSON() : {})).sort();
      const wantS = Object.keys(legacy.doc.tables.sessions).sort();
      const wantW = Object.keys(legacy.doc.tables.workbenches).sort();
      if (JSON.stringify(sKeys) !== JSON.stringify(wantS) || JSON.stringify(wKeys) !== JSON.stringify(wantW)) {
        throw new MigrationError('MIGRATION_BOOTSTRAP_MISMATCH', 'v2 域 bootstrap 后的 key 集合与旧文件不一致');
      }

      // 逐条转换（可重入）。
      this._setState('convert', { backup, counts: { ...pre.counts, converted: 0 } });
      let converted = 0;
      for (const key of wantS) {
        const src = legacy.doc.tables.sessions[key];
        const cur = sTable.get(key);
        if (cur && cur.schemaVersion === 2) { if (!deepEqual(cur, { ...src, schemaVersion: 2 })) throw new MigrationError('MIGRATION_PROJECTION_MISMATCH', `session ${key} 的既有 v2 记录与旧文件投影不一致`); continue; }
        const next = { ...src, schemaVersion: 2 };
        validateSessionRecordV1V2(next);
        this.hooks?.beforeConvertRecord?.({ table: 'sessions', key });
        await sTable.put(key, next);
        converted += 1;
        this._setState('convert', { backup, counts: { ...pre.counts, converted } });
      }
      for (const key of wantW) {
        const src = legacy.doc.tables.workbenches[key];
        const cur = wTable.get(key);
        if (cur && cur.schemaVersion === 2) {
          const expected = this._expectedWorkbench(src, key);
          if (!deepEqual(cur, expected)) throw new MigrationError('MIGRATION_PROJECTION_MISMATCH', `workbench ${key} 的既有 v2 记录与旧文件投影不一致`);
          continue;
        }
        const next = await this._convertWorkbench(src);
        validateWorkbenchRecordV1V2(next);
        this.hooks?.beforeConvertRecord?.({ table: 'workbenches', key });
        await wTable.put(key, next);
        converted += 1;
        this._setState('convert', { backup, counts: { ...pre.counts, converted } });
      }

      // 重新打开并做全量核对。
      await this._close(domain);
      domain = await openDomain();
      this._setState('verify', { backup, counts: { ...pre.counts, converted } });
      this.hooks?.onPhase?.('verify');
      const verified = await this.verifyOpenDomain(domain, legacy.doc, { pre });
      if (!verified.ok) throw new MigrationError('MIGRATION_VERIFY_FAILED', `迁移核对失败（${verified.errors.length} 项）：${verified.errors[0] || ''}`, verified.errors);

      const complete = {
        schemaVersion: 1,
        completedAt: this.iso(),
        backup,
        keysHash: keysHashOf(legacy.doc),
        counts: { sessions: pre.counts.sessions, workbenches: pre.counts.workbenches, blobs: verified.counts.blobs },
        algorithmVersion: 1,
        warnings: legacy.missing ? ['legacy-missing'] : [],
      };
      writeJsonDurableSync(this.completePath, complete, { hooks: this.hooks });
      this._setState('complete', { backup, counts: { ...pre.counts, converted } });
      this.hooks?.onPhase?.('complete');
      return { ok: true, domain, complete, alreadyComplete: false };
    } catch (err) {
      if (domain) { try { await this._close(domain); } catch { /* ignore */ } }
      throw this._fail(err);
    }
  }

  async _close(domain) {
    if (domain && typeof domain.close === 'function') await domain.close();
  }

  async _convertWorkbench(src) {
    const next = { ...src, schemaVersion: 2 };
    if (isObj(next.writeback)) {
      const wbOut = { ...next.writeback, schemaVersion: 2 };
      if (isObj(wbOut.last)) {
        const last = { ...wbOut.last };
        if (typeof last.beforeBytes !== 'string') throw new MigrationError('MIGRATION_BEFORE_MISSING', `workbench ${src.id} 的写回缺少 beforeBytes`);
        const bytes = Buffer.from(last.beforeBytes, 'base64');
        if (strictBase64Size(last.beforeBytes) !== bytes.length) throw new MigrationError('MIGRATION_BAD_BASE64', `workbench ${src.id} 的 beforeBytes 非法`);
        if (bytes.length > MAX_ENTRY_BYTES) throw new MigrationError('MIGRATION_BEFORE_TOO_LARGE', `workbench ${src.id} 的 beforeBytes 超过 4 MiB`);
        const ref = this.cas.ensure(bytes);
        delete last.beforeBytes;
        last.before = { sha256: ref.sha256, size: ref.size };
        wbOut.last = last;
      }
      next.writeback = wbOut;
    }
    return next;
  }

  _expectedWorkbench(src, key) {
    if (!isObj(src.writeback) || !isObj(src.writeback.last) || typeof src.writeback.last.beforeBytes !== 'string') {
      return expectedV2Projection(src, 'workbenches', null);
    }
    const bytes = Buffer.from(src.writeback.last.beforeBytes, 'base64');
    const ref = { sha256: sha256(bytes), size: bytes.length };
    return expectedV2Projection(src, 'workbenches', ref);
  }

  /** 全量核对已打开的 v2 域：key 集合、每条投影、CAS 引用；返回脱敏错误列表。 */
  async verifyOpenDomain(domain, legacyDoc, { pre = null } = {}) {
    const errors = [];
    const sTable = domain.table('sessions');
    const wTable = domain.table('workbenches');
    const sKeys = sTable.keys ? [...sTable.keys()].sort() : [];
    const wKeys = wTable.keys ? [...wTable.keys()].sort() : [];
    const wantS = Object.keys((legacyDoc.tables && legacyDoc.tables.sessions) || {}).sort();
    const wantW = Object.keys((legacyDoc.tables && legacyDoc.tables.workbenches) || {}).sort();
    if (JSON.stringify(sKeys) !== JSON.stringify(wantS)) errors.push('sessions key 集合与旧文件不一致');
    if (JSON.stringify(wKeys) !== JSON.stringify(wantW)) errors.push('workbenches key 集合与旧文件不一致');
    let blobs = 0;
    for (const key of wantS) {
      try {
        const rec = sTable.get(key);
        validateSessionRecordV1V2(rec);
        if (!deepEqual(rec, { ...legacyDoc.tables.sessions[key], schemaVersion: 2 })) errors.push(`session ${key} 投影不一致`);
      } catch (err) { errors.push(`session ${key} 校验失败：${err.message}`); }
    }
    for (const key of wantW) {
      try {
        const rec = wTable.get(key);
        validateWorkbenchRecordV1V2(rec);
        const expected = this._expectedWorkbench(legacyDoc.tables.workbenches[key], key);
        if (!deepEqual(rec, expected)) errors.push(`workbench ${key} 投影不一致`);
        const ref = rec.writeback && rec.writeback.last && rec.writeback.last.before;
        if (ref) {
          if (!isValidBlobRef(ref)) errors.push(`workbench ${key} 的 before 引用非法`);
          else {
            const got = this.cas.verify(ref);
            if (!got.ok) errors.push(`workbench ${key} 的 before 快照校验失败：${got.reason}`);
            else blobs += 1;
          }
        }
      } catch (err) { errors.push(`workbench ${key} 校验失败：${err.message}`); }
    }
    return { ok: errors.length === 0, errors, counts: { sessions: sKeys.length, workbenches: wKeys.length, blobs } };
  }

  _verifyBackupLight(complete) {
    const backupPath = resolve(this.dataRoot, complete.backup.path);
    let bytes;
    try { bytes = readFileSync(backupPath); } catch (err) {
      throw new MigrationError('MIGRATION_BACKUP_MISSING', '完成标记指向的备份缺失，需修复');
    }
    if (bytes.length !== complete.backup.bytes || sha256(bytes) !== complete.backup.sha256) {
      throw new MigrationError('MIGRATION_BACKUP_CORRUPT', '备份文件哈希/字节数与完成标记不符，需修复');
    }
    // 旧文件若仍存在，必须与备份逐字节一致；已被用户移走不算损坏。
    if (existsSync(this.legacyPath)) {
      let legacy;
      try { legacy = readFileSync(this.legacyPath); } catch { legacy = null; }
      if (legacy && (legacy.length !== bytes.length || !legacy.equals(bytes))) {
        throw new MigrationError('MIGRATION_LEGACY_CHANGED', '旧单文件在迁移后发生变化，需修复或重新导出');
      }
    }
    return true;
  }

  /** 启动轻量核对：完成标记、备份、旧文件对应。 */
  verifyCompleteLight() {
    const comp = this.readComplete();
    if (!comp) return { ok: false, code: 'MIGRATION_COMPLETE_CORRUPT', message: 'v2 完成标记缺失或损坏，需修复' };
    try { this._verifyBackupLight(comp); } catch (err) { return { ok: false, code: err.code, message: err.publicMessage || err.message }; }
    return { ok: true, complete: comp };
  }

  /**
   * 最小降级导出：v2 域 → 新的 v1 单文件。成功后才 rename 发布；返回 {ok, path, counts, warnings}。
   * 任何 v2 无法表示的字段/缺失 blob/非法记录都抛 MigrationError，不产出半成品。
   */
  async exportV1(domain, outPath) {
    if (!domain || !domain.table) throw new MigrationError('MIGRATION_EXPORT_NO_DOMAIN', '缺少 v2 域');
    if (typeof outPath !== 'string' || outPath === '') throw new MigrationError('MIGRATION_EXPORT_PATH', '导出路径非法');
    const outResolved = resolve(outPath);
    if (outResolved === this.legacyPath) throw new MigrationError('MIGRATION_EXPORT_OVERWRITE', '拒绝覆盖旧单文件；请导出到新路径');
    const sTable = domain.table('sessions');
    const wTable = domain.table('workbenches');
    const sessions = {};
    const workbenches = {};
    for (const key of [...sTable.keys()].sort()) {
      const rec = sTable.get(key);
      if (!isObj(rec) || rec.schemaVersion !== 1 && rec.schemaVersion !== 2) throw new MigrationError('MIGRATION_EXPORT_RECORD', `session ${key} 版本无法导出为 v1`);
      sessions[key] = { ...rec, schemaVersion: 1 };
      try { validateSessionRecord(sessions[key]); } catch (err) { throw new MigrationError('MIGRATION_EXPORT_RECORD', `session ${key} 无法降级为 v1：${err.message}`); }
    }
    for (const key of [...wTable.keys()].sort()) {
      const rec = wTable.get(key);
      if (!isObj(rec) || rec.schemaVersion !== 1 && rec.schemaVersion !== 2) throw new MigrationError('MIGRATION_EXPORT_RECORD', `workbench ${key} 版本无法导出为 v1`);
      const out = { ...rec, schemaVersion: 1 };
      if (isObj(out.writeback)) {
        const wbOut = { ...out.writeback, schemaVersion: 1 };
        if (isObj(wbOut.last)) {
          const last = { ...wbOut.last };
          if (isObj(last.before)) {
            const got = this.cas.get(last.before);
            if (!got.ok) throw new MigrationError(got.reason === 'missing' ? 'BASE_SNAPSHOT_MISSING' : 'CAS_CORRUPT', `workbench ${key} 的 before 快照不可用：${got.reason}`);
            if (got.bytes.length > MAX_ENTRY_BYTES) throw new MigrationError('MIGRATION_EXPORT_RECORD', `workbench ${key} 的 before 超过 4 MiB`);
            delete last.before;
            last.beforeBytes = got.bytes.toString('base64');
          }
          wbOut.last = last;
        }
        out.writeback = wbOut;
      }
      workbenches[key] = out;
      try { validateWorkbenchRecord(out); } catch (err) { throw new MigrationError('MIGRATION_EXPORT_RECORD', `workbench ${key} 无法降级为 v1：${err.message}`); }
      const wbErr = writebackMetadataError(1, out);
      if (wbErr) throw new MigrationError('MIGRATION_EXPORT_RECORD', `workbench ${key} 无法降级为 v1：${wbErr}`);
    }
    const doc = { unit: { name: 'side_workbench', version: 1 }, global: null, tables: { sessions, workbenches } };
    const text = JSON.stringify(doc, null, 2) + '\n';
    // 发布前再用 v1 校验器读回核对。
    const roundtrip = JSON.parse(text);
    for (const [key, rec] of Object.entries(roundtrip.tables.sessions)) { validateSessionRecord(rec); if (rec.sessionId !== key || rec.schemaVersion !== 1) throw new MigrationError('MIGRATION_EXPORT_RECORD', '导出回读校验失败'); }
    for (const [key, rec] of Object.entries(roundtrip.tables.workbenches)) {
      validateWorkbenchRecord(rec);
      if (rec.id !== key || rec.schemaVersion !== 1) throw new MigrationError('MIGRATION_EXPORT_RECORD', '导出回读校验失败');
      const wbErr = writebackMetadataError(1, rec);
      if (wbErr) throw new MigrationError('MIGRATION_EXPORT_RECORD', `导出回读校验失败：${wbErr}`);
    }
    ensureDirSync(dirname(outResolved), 0o700);
    writeFileDurableSync(outResolved, Buffer.from(text, 'utf8'), { hooks: this.hooks });
    return { ok: true, path: outResolved, counts: { sessions: Object.keys(sessions).length, workbenches: Object.keys(workbenches).length }, warnings: [] };
  }
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  if (typeof a === 'object') {
    const ak = Object.keys(a).sort(); const bk = Object.keys(b).sort();
    if (ak.length !== bk.length) return false;
    for (let i = 0; i < ak.length; i += 1) if (ak[i] !== bk[i] || !deepEqual(a[ak[i]], b[bk[i]])) return false;
    return true;
  }
  return false;
}

export function listV1Backups(backupsRoot) {
  try { return readdirSync(backupsRoot).filter((n) => n.startsWith('v2-')).sort(); } catch { return []; }
}
