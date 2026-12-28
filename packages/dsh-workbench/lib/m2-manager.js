// 共享案台 M2a 管理器：持久的多成果、恢复/过期、稳定 origin 的 capability 生命周期、
// 按需文件监听。纯 Node；存储域由真实 DSH 注入，也可用内存 fake 离线测试。

import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, statSync, lstatSync, realpathSync, existsSync, openSync, writeSync, fsyncSync, closeSync, fchmodSync, renameSync, rmSync, readdirSync } from 'node:fs';
import { basename, dirname, extname, join, resolve, sep, relative } from 'node:path';
import {
  ERROR_CODES, WorkbenchError, makeRevisionId, isValidRevisionId, isValidReceipt, cleanText, LIMITS,
  createSessionRecord, createWorkbenchRecord, createArtifactRecord, validateSessionRecord,
  validateWorkbenchRecord, makeTarget, newReceipt, buildM2Citation, publicTarget,
  M2_SCHEMA_VERSION, M2_MAX_WATCHERS, HTML_TYPE, HTML_ADAPTER_ID, HTML_VIEWER_ID, HTML_LAYOUT,
} from '../vendor/workbench-core/index.js';
import { HistoryStore, HISTORY_POLICY, buildHistoryDiff, publicHistory, collectGarbage } from './m4-history.js';
export { M2_DOMAIN_SPEC, M2_REPAIR_SPEC, M2_LEGACY_DOMAIN_SPEC, M2_LEGACY_REPAIR_SPEC } from './r2b-domain.js';
import {
  VERSION_POLICY, publicVersions, publicVersionPolicy, migrateHistoryToVersions,
  normalizeUnavailableReason, summarizeVersionChange,
} from './m4-versions.js';
import {
  WRITEBACK_CODES, WRITEBACK_LIMITS, normalizeWritebackEdits, applyTextEdits,
  encodeUtf8Strict, atomicReplaceEntry, publicWriteback, isValidWritebackId,
} from './m6-writeback.js';
import { measureArtifact, MeasurementCache, resolveMeasureBudget } from './m2-measure.js';
import { M2WatchHub, DEFAULT_ALLOW_EXTENSIONS } from './m2-watch-hub.js';
import {
  M2_DOMAIN_SPEC, M2_REPAIR_SPEC, M2_LEGACY_DOMAIN_SPEC, M2_LEGACY_REPAIR_SPEC,
  validateSessionRecordV1V2, validateWorkbenchRecordV1V2, writebackMetadataError, isValidBlobRef,
} from './r2b-domain.js';
import { CasStore, ensureDirSync, fsyncDirSync, hookCall, writeAllSync, readJsonIfExists } from './r2b-internal.js';
import { WriterLease } from './r2b-lease.js';
import { StorageMigrator, MigrationError } from './r2b-migration.js';
import {
  writeIntent, removeIntent, selectPending, newOpId, validateIntent, intentPath, listPendingIntents,
} from './r2b-intent.js';

const HTML_EXT = new Set(['.html', '.htm']);
const MAX_WALK_DEPTH = 8;
const MAX_WALK_FILES = 1000;
const SKIP_DIRS = new Set(['node_modules', '.git', '.hg', '.svn']);
const STORAGE_DOMAIN_NAME = 'side_workbench';

// M3：文件修订可以先到，但用户画面仍可能停在上一修订（尤其在“稍后”处理更新提示时）。
// 指认是否有效要对着“实际已应用/正在查看的修订”判断，而不是一发现新文件摘要就判死。
// reportApplied 之前的旧数据可能没有 viewedRevision；此时退回当前摘要，保持 M2 语义。
function viewedRevisionOf(artifact) {
  return artifact.viewedRevision || artifact.revision;
}

function targetIsUsable(artifact, target, available = true) {
  return Boolean(available && target && !target.stale
    && target.revision === viewedRevisionOf(artifact));
}

// 修订范围 = 入口 + 它自己（含传递）引用的资源。只做静态相对路径扫描：不解析运行时才拼出的
// 地址、不跟随绝对 URL；另一个 HTML 入口是独立成果边界，永远不算依赖。这样同目录注册多少
// 兄弟成果都不改变一件成果的修订，兄弟的入口/私有资源也不泄露进来。
const HTML_REF_ATTR = /\b(?:src|href|poster|data)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
const SRCSET_ATTR = /\bsrcset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
const CSS_URL_REF = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)/gi;
const CSS_IMPORT_REF = /@import\s+(?:url\(\s*)?(?:"([^"]*)"|'([^']*)')/gi;
const SCRIPT_BODY = /<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi;
const STYLE_BODY = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
const STYLE_ATTR = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
// JS 先经 maskJsSource：注释变空白、字符串/模板字面量变 §n§ 占位，再匹配 import/export。
// 这样多行 import { ... } from / export { ... } from、跨行 import(...) 都能识别，而注释、
// 字符串正文或普通语句里出现的 “from "./x"” 文本不会被当成依赖。
const JS_FROM_MASKED = /\b(?:import|export)\b[^;]*?\bfrom\s*\u00a7(\d+)\u00a7/g;
const JS_SIDE_EFFECT_MASKED = /\bimport\s*\u00a7(\d+)\u00a7/g;
const JS_DYNAMIC_MASKED = /\bimport\s*\(\s*\u00a7(\d+)\u00a7\s*\)/g;

function collectRefs(re, text, out) {
  for (const m of text.matchAll(re)) {
    const value = m[1] ?? m[2] ?? m[3];
    if (typeof value === 'string') out.push(value);
  }
}

/** 只在真正的样式来源上调用：去掉 CSS 注释后收集 url()/@import 候选。 */
function collectCssRefs(css, out) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
  collectRefs(CSS_URL_REF, clean, out);
  collectRefs(CSS_IMPORT_REF, clean, out);
}

/** JS 词法近似：去掉注释（保留换行），把字符串/模板字面量换成 §n§ 占位符并记回原值。 */
function maskJsSource(source) {
  const strings = [];
  let out = '';
  let i = 0;
  const n = source.length;
  const mask = (value) => { strings.push(value); out += '\u00a7' + (strings.length - 1) + '\u00a7'; };
  function skipQuoted(start, quote) {
    let j = start + 1;
    while (j < n) {
      const ch = source[j];
      if (ch === '\\') { j += 2; continue; }
      if (ch === quote) return j + 1;
      if (ch === '\n') return j;
      j += 1;
    }
    return j;
  }
  function skipTemplateExpr(start) {
    let j = start;
    let depth = 1;
    while (j < n) {
      const ch = source[j];
      if (ch === '\\') { j += 2; continue; }
      if (ch === '"' || ch === "'") { j = skipQuoted(j, ch); continue; }
      if (ch === '`') { j = skipTemplate(j); continue; }
      if (ch === '/' && source[j + 1] === '/') { j += 2; while (j < n && source[j] !== '\n') j += 1; continue; }
      if (ch === '/' && source[j + 1] === '*') {
        j += 2;
        while (j < n && !(source[j] === '*' && source[j + 1] === '/')) j += 1;
        j = Math.min(n, j + 2);
        continue;
      }
      if (ch === '{') depth += 1;
      else if (ch === '}') { depth -= 1; if (depth === 0) return j + 1; }
      j += 1;
    }
    return j;
  }
  function skipTemplate(start) {
    let j = start + 1;
    while (j < n) {
      const ch = source[j];
      if (ch === '\\') { j += 2; continue; }
      if (ch === '`') return j + 1;
      if (ch === '$' && source[j + 1] === '{') { j = skipTemplateExpr(j + 2); continue; }
      j += 1;
    }
    return j;
  }
  while (i < n) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i += 1;
      out += ' ';
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      i = Math.min(n, i + 2);
      out += ' ';
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = skipQuoted(i, ch);
      mask(source.slice(i + 1, end > i + 1 && source[end - 1] === ch ? end - 1 : end));
      i = end;
      continue;
    }
    if (ch === '`') {
      const end = skipTemplate(i);
      mask(source.slice(i + 1, Math.max(i + 1, end - 1)));
      i = end;
      continue;
    }
    out += ch;
    i += 1;
  }
  return { code: out, strings };
}

/** 提取 JS 模块中的相对 import/export-from/dynamic import 说明符（多行与空白均允许）。 */
function collectJsRefs(source, out) {
  const { code, strings } = maskJsSource(source);
  const take = (m) => {
    const value = strings[Number(m[1])];
    if (typeof value === 'string' && value.startsWith('.')) out.push(value);
  };
  for (const m of code.matchAll(JS_FROM_MASKED)) take(m);
  for (const m of code.matchAll(JS_SIDE_EFFECT_MASKED)) take(m);
  for (const m of code.matchAll(JS_DYNAMIC_MASKED)) take(m);
}

/** M2 宿主机错误码；叠加在 core 领域码之上。 */
export const M2_HOST_CODES = Object.freeze({
  STORAGE_UNAVAILABLE: 'STORAGE_UNAVAILABLE',
  STORAGE_WRITE: 'STORAGE_WRITE',
  HOST_UNAVAILABLE: 'HOST_UNAVAILABLE',
  INVALID_PATH: 'INVALID_PATH',
  OUT_OF_CWD: 'OUT_OF_CWD',
  NOT_FOUND: 'NOT_FOUND',
  READ_FAILED: 'READ_FAILED',
  INVALID_ARGUMENT: 'INVALID_ARGUMENT',
});

// v2/v1 Domain 描述符见 r2b-domain.js；本文件不再自行声明 Storage spec。

function measurementMatchesBlob(measured, entryName, bytes) {
  const entry = measured && Array.isArray(measured.files) ? measured.files.find((f) => f.rel === entryName) : null;
  return Boolean(entry && entry.content && entry.content.equals(bytes));
}

function initError(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function mapInitErrorCode(raw) {
  if (!raw) return '';
  if (raw === 'MIGRATION_PRECHECK_FAILED' || raw === 'MIGRATION_BACKUP_VERIFY' || raw === 'MIGRATION_BOOTSTRAP_MISMATCH'
    || raw === 'MIGRATION_VERIFY_FAILED' || raw === 'MIGRATION_BACKUP_MISSING' || raw === 'MIGRATION_BACKUP_CORRUPT'
    || raw === 'MIGRATION_LEGACY_CHANGED' || raw === 'MIGRATION_COMPLETE_CORRUPT' || raw === 'MIGRATION_PROJECTION_MISMATCH'
    || raw === 'MIGRATION_OPEN_FAILED' || raw === 'MIGRATION_NO_DOMAIN' || raw === 'MIGRATION_INVALID_ROOT'
    || raw === 'MIGRATION_FAILED' || raw === 'MIGRATION_BEFORE_MISSING' || raw === 'MIGRATION_BAD_BASE64'
    || raw === 'MIGRATION_BEFORE_TOO_LARGE') return 'STORAGE_MIGRATION_FAILED';
  if (raw === 'WRITER_BUSY' || raw === 'WRITER_HELD_OTHER_HOST' || raw === 'READ_ONLY_INSTANCE'
    || raw === 'STORAGE_MIGRATION_IN_PROGRESS' || raw === 'FILE_LOCK_TIMEOUT') return raw === 'FILE_LOCK_TIMEOUT' ? 'WRITER_BUSY' : raw;
  return raw;
}

function httpSafeMessage(err) {
  if (!err) return '未知错误';
  if (typeof err === 'string') return err.slice(0, 400);
  const code = err.code ? `${err.code}: ` : '';
  return (code + (err.message || err.name || '操作失败')).slice(0, 400);
}

export class M2Manager {
  constructor({ now, randomHex, debounceMs = 100, versionIdleMs = VERSION_POLICY.idleMs, storageFacility = null, port = 45831, historyRoot = null, measureBudget = null, measureCache = null, watchImpl = null, dataRoot = null, storageRoot = null, leaseOptions = {}, migrationOptions = {}, gcOptions = {} } = {}) {
    this._now = now || (() => Date.now());
    this._randomHex = randomHex || (() => randomBytes(4).toString('hex'));
    this._debounceMs = debounceMs;
    this.port = port;
    this._facility = storageFacility;
    this._domain = null;
    this._storage = { ok: false, status: storageFacility ? 'closed' : 'error', error: storageFacility ? null : '宿主未提供 storageDomain', canRepair: false, repaired: false };
    this._server = { ok: false, error: null, code: null };
    this._sessions = new Map();
    this._workbenches = new Map();
    this._caps = new Map(); // token -> { sessionId, artifactId }
    this._runtime = new Map(); // sessionId -> { seq, status, error, timing, availability: Map, cap: {token, artifactId}|null }
    // R2-3：同目录共享一个递归 watcher；防抖仍在 manager 侧按成果尾沿合并，
    // 以保留既有 timing.firstSignalAt（原始信号）语义。Hub 自身负责过滤/去重/上限/释放。
    this._watchHub = new M2WatchHub({
      debounceMs: 0,
      maxWatchers: M2_MAX_WATCHERS,
      ...(watchImpl ? { watchImpl } : {}),
      onChange: (artifactId, _relPath, sessionId) => this._onWatchEvent(sessionId, artifactId),
    });
    this._watchTimers = new Map(); // sessionId\0artifactId -> timer
    this._watchExts = new Map(); // artifactId -> Set<ext>（来自最近一次完整测量的闭包）
    this._queue = Promise.resolve();
    this._disposed = false;
    this.stopped = false;
    this._disposePromise = null;
    this._storageRepaired = false;
    this._historyPolicy = { maxRevisions: HISTORY_POLICY.maxRevisions, retentionDays: HISTORY_POLICY.retentionDays, maxFiles: HISTORY_POLICY.maxFiles, maxSnapshotBytes: HISTORY_POLICY.maxSnapshotBytes };
    this._historyStore = null;
    this._versionIdleMs = Number.isFinite(versionIdleMs) && versionIdleMs > 0 ? versionIdleMs : VERSION_POLICY.idleMs;
    this._versionPolicy = {
      maxVersions: VERSION_POLICY.maxVersions,
      retentionDays: VERSION_POLICY.retentionDays,
      idleMs: this._versionIdleMs,
    };
    this._versionTimers = new Map(); // artifactId -> { timer, seq }
    this._versionTimerSeq = 0;
    // R2-2：测量预算/缓存使用独立字段，避免与 watcher/生命周期改造冲突。
    this._measureBudget = resolveMeasureBudget(measureBudget || {});
    this._measureCache = measureCache || new MeasurementCache({
      contentBytes: this._measureBudget.contentCacheBytes,
      maxEntries: this._measureBudget.maxEntries,
    });
    this._lastMeasure = null;
    this._lastBudgetNotice = null;
    // R2b：只有显式传入 dataRoot 才进入 v2 模式；生产默认仍为 v1，避免隐式 bootstrap/迁移真实 profile。
    this._mode = dataRoot ? 'v2' : 'v1';
    this._dataRoot = dataRoot ? resolve(dataRoot) : null;
    this._storageRoot = storageRoot ? resolve(storageRoot) : (this._dataRoot ? resolve(this._dataRoot, '..', 'storages') : null);
    this._cas = null;
    this._challenge = null;
    this._lease = null;
    this._migrator = null;
    this._journalDir = null;
    this._gcOptions = gcOptions || {};
    this._hooks = (migrationOptions && migrationOptions.hooks) || {};
    this._isWritable = this._mode !== 'v2';
    this._leaseStatus = { mode: this._mode === 'v2' ? null : 'writer', reason: this._mode === 'v2' ? null : 'legacy', writable: this._isWritable, takeover: false };
    this._needsRepair = [];
    this._pendingIntentCount = 0;
    this._lastGc = null;
    if (this._mode === 'v2') {
      this._cas = new CasStore({ root: join(this._dataRoot, 'blobs', 'sha256'), hooks: migrationOptions.hooks || {} });
      this._journalDir = join(this._dataRoot, 'journal');
      this._lease = new WriterLease({ root: this._dataRoot, now: this._now, ...leaseOptions });
      this._migrator = new StorageMigrator({
        home: dirname(this._dataRoot), dataRoot: this._dataRoot, storageRoot: this._storageRoot,
        now: this._now, cas: this._cas, hooks: migrationOptions.hooks || {},
      });
    }
    if (historyRoot) {
      try {
        this._historyStore = new HistoryStore({
          root: historyRoot, now: this._now,
          ...(this._cas ? { cas: this._cas, hooks: migrationOptions.hooks || {} } : {}),
        });
      } catch { this._historyStore = null; }
    }
  }

  // ———————————————————— 持久层 ————————————————————

  /** 打开持久域；真实 DSH 和离线 fake 都从同一入口过。失败保留可见状态，不建新记录覆盖旧状态。 */
  async init() {
    // dispose 之后不得再打开域或写入状态；retry/repair 同样走这条门。
    if (this._disposed || this.stopped) return false;
    if (this._domain) return true;
    if (!this._facility) {
      this._storage = { ok: false, status: 'error', error: '宿主未提供 storageDomain', canRepair: false, repaired: false };
      return false;
    }
    this._storage = { ok: true, status: 'opening', error: null, canRepair: false, repaired: false };
    let openedDomain = null;
    try {
      let domain = null;
      if (this._mode === 'v2') {
        const lease = await this._lease.acquire();
        this._leaseStatus = lease;
        if (lease.mode === 'writer') {
          this._isWritable = true;
          this._lease.startHeartbeat();
          const light = this._migrator.verifyCompleteLight();
          if (light.ok) {
            domain = await this._facility.open(M2_DOMAIN_SPEC);
          } else if (!existsSync(join(this._dataRoot, 'migrations', 'v2', 'complete.json'))) {
            // 无完成标记：仅 Writer 迁移；迁移失败不完成/不打开表目录给只读实例。
            const res = await this._migrator.run({ openDomain: () => this._facility.open(M2_DOMAIN_SPEC) });
            if (res.domain) domain = res.domain;
            else if (res.alreadyComplete) domain = await this._facility.open(M2_DOMAIN_SPEC);
          } else {
            throw initError(light.code || 'MIGRATION_COMPLETE_CORRUPT', light.message || 'v2 完成标记损坏');
          }
        } else {
          this._isWritable = false;
          const light = this._migrator.verifyCompleteLight();
          if (!light.ok) {
            const noMarker = !existsSync(join(this._dataRoot, 'migrations', 'v2', 'complete.json'));
            throw initError(noMarker ? 'STORAGE_MIGRATION_IN_PROGRESS' : (light.code || 'MIGRATION_COMPLETE_CORRUPT'), noMarker ? '存储正在迁移，当前实例只读；请等待迁移完成并重启，或查看诊断/导出备份' : (light.message || 'v2 完成标记损坏，需修复'));
          }
          domain = await this._facility.open(M2_DOMAIN_SPEC);
        }
      } else {
        domain = await this._facility.open(M2_LEGACY_DOMAIN_SPEC);
      }
      openedDomain = domain;
      // 等待 open 期间 dispose 已开始：立即关闭刚打开的域，不进入 _afterDomainOpen、不写状态。
      if (this._disposed || this.stopped) {
        openedDomain = null;
        this._storage = { ok: false, status: 'closed', error: null, canRepair: false, repaired: false };
        if (domain && typeof domain.close === 'function') {
          try { await domain.close(); } catch { /* 停止后关闭尽力而为 */ }
        }
        return false;
      }
      await this._afterDomainOpen(domain);
      // dispose 可能在 _afterDomainOpen 的队列执行期间接管关闭；此时 init 不算成功。
      if (this._disposed || this.stopped) return false;
      return true;
    } catch (err) {
      // 只有仍由本次 init 持有的域才在这里关闭；dispose 已接管的域由 dispose 关闭。
      const owned = openedDomain && this._domain === openedDomain;
      if (owned) this._domain = null;
      this._resetInMemoryState();
      if (owned && typeof openedDomain.close === 'function') {
        try { await openedDomain.close(); } catch { /* 打开失败后的关闭尽力而为 */ }
      }
      if (this._disposed || this.stopped) {
        this._storage = { ok: false, status: 'closed', error: null, canRepair: false, repaired: false };
        return false;
      }
      const rawCode = err && err.code ? String(err.code) : '';
      const code = mapInitErrorCode(rawCode);
      this._storage = {
        ok: false, status: 'error', code: code || null, error: httpSafeMessage(err),
        canRepair: rawCode === 'invalid-record' || /invalid-record|invalid record/i.test(String(err && err.message)),
        repaired: false,
      };
      if (this._mode === 'v2' && this._lease) {
        try { this._lease.stopHeartbeat(); } catch { /* ignore */ }
        try { if (this._leaseStatus.mode === 'writer') await this._lease.release(); } catch { /* ignore */ }
        this._isWritable = false;
      }
      return false;
    }
  }

  /** 用户在可见失败上选择“移除损坏记录并重试”：宿主 backup-and-skip，另存坏记录后打开空域。 */
  async repairStorage() {
    if (this._disposed || this.stopped) return false;
    if (this._domain) return true;
    if (!this._facility) return false;
    if (this._mode === 'v2') {
      const lease = await this._lease.acquire();
      this._leaseStatus = lease;
      if (lease.mode !== 'writer') {
        this._isWritable = false;
        const code = lease.reason === 'other-host' ? 'WRITER_HELD_OTHER_HOST' : 'WRITER_BUSY';
        this._storage = { ok: false, status: 'error', code, error: '当前实例只读，不能修复存储；请关闭其它实例或重启', canRepair: false, repaired: false };
        return false;
      }
      this._isWritable = true;
      this._lease.startHeartbeat();
      const light = this._migrator.verifyCompleteLight();
      if (!light.ok) {
        this._storage = { ok: false, status: 'error', code: 'STORAGE_MIGRATION_FAILED', error: light.message || 'v2 完成标记损坏，需修复', canRepair: false, repaired: false };
        try { this._lease.stopHeartbeat(); await this._lease.release(); } catch { /* ignore */ }
        this._isWritable = false;
        return false;
      }
    }
    this._storage = { ok: true, status: 'repairing', error: null, canRepair: false, repaired: false };
    let openedDomain = null;
    try {
      const domain = await this._facility.open(this._mode === 'v2' ? M2_REPAIR_SPEC : M2_LEGACY_REPAIR_SPEC);
      openedDomain = domain;
      if (this._disposed || this.stopped) {
        openedDomain = null;
        this._storage = { ok: false, status: 'closed', error: null, canRepair: false, repaired: false };
        if (domain && typeof domain.close === 'function') {
          try { await domain.close(); } catch { /* 停止后关闭尽力而为 */ }
        }
        return false;
      }
      this._storageRepaired = true;
      await this._afterDomainOpen(domain);
      if (this._disposed || this.stopped) return false;
      this._storage = { ...this._storage, repaired: true };
      return true;
    } catch (err) {
      const owned = openedDomain && this._domain === openedDomain;
      if (owned) this._domain = null;
      this._resetInMemoryState();
      if (owned && typeof openedDomain.close === 'function') {
        try { await openedDomain.close(); } catch { /* 修复失败后的关闭尽力而为 */ }
      }
      if (this._disposed || this.stopped) {
        this._storage = { ok: false, status: 'closed', error: null, canRepair: false, repaired: false };
        return false;
      }
      this._storage = { ok: false, status: 'error', error: httpSafeMessage(err), canRepair: false, repaired: false };
      if (this._mode === 'v2' && this._lease) {
        try { this._lease.stopHeartbeat(); await this._lease.release(); } catch { /* ignore */ }
        this._isWritable = false;
      }
      return false;
    }
  }

  /** W4-2：只暴露迁移阶段与就绪布尔值；不泄露路径、备份哈希或错误原文。 */
  _migrationDiagnostics() {
    if (this._mode !== 'v2' || !this._dataRoot) return { phase: null, ready: true };
    let phase = null;
    try {
      const st = readJsonIfExists(join(this._dataRoot, 'migrations', 'v2', 'state.json'));
      if (st && typeof st.phase === 'string') phase = st.phase;
    } catch { /* 诊断读取失败不改变写入门禁 */ }
    if (!phase) {
      try { if (existsSync(join(this._dataRoot, 'migrations', 'v2', 'complete.json'))) phase = 'complete'; }
      catch { /* ignore */ }
    }
    const ready = Boolean(this._storage && this._storage.ok && this._storage.status === 'ready');
    return { phase, ready };
  }

  /** 域打开失败时不能留下半套内存记录或 watcher，避免 state/context 把旧数据当成当前。 */
  _resetInMemoryState() {
    this._stopWatchers();
    this._watchHub.sync(new Map());
    this._watchExts.clear();
    for (const entry of this._versionTimers.values()) clearTimeout(entry.timer);
    this._versionTimers.clear();
    this._sessions.clear();
    this._workbenches.clear();
    this._runtime.clear();
    this._caps.clear();
  }

  async retryStorage() {
    if (this._domain) {
      this._storage = { ...this._storage, ok: true, status: 'ready', error: null };
      return true;
    }
    return this.init();
  }

  async _afterDomainOpen(domain) {
    this._domain = domain;
    this._sessions.clear();
    this._workbenches.clear();
    const sessions = domain.table('sessions');
    const workbenches = domain.table('workbenches');
    for (const [, rec] of workbenches.entries()) {
      validateWorkbenchRecord(rec);
      const loaded = structuredClone(rec);
      if (!Array.isArray(loaded.history)) loaded.history = [];
      this._workbenches.set(rec.id, loaded);
    }
    for (const [, rec] of sessions.entries()) {
      validateSessionRecord(rec);
      this._sessions.set(rec.sessionId, structuredClone(rec));
      this._runtime.delete(rec.sessionId);
    }
    this._storage = { ok: true, status: 'ready', error: null, canRepair: false, repaired: this._storageRepaired };
    // W4-2：旧布局 manifest 的既有损坏计数一次；v2 损坏由读取/GC 审计发现，不在每次 state 中全量扫盘。
    this._historyCorrupt = 0;
    if (this._historyStore && this._mode !== 'v2') {
      try { this._historyCorrupt = this._historyStore.legacyStats().damaged || 0; } catch { this._historyCorrupt = 0; }
    }
    // 恢复时必须重新做 realpath/存在性/摘要校验，不能相信落盘时的旧摘要。
    await this._run(async () => {
      if (this._mode === 'v2') {
        if (this._isWritable) await this._recoverPendingIntents();
        else { const sel = selectPending(this._journalDir); this._pendingIntentCount = sel.count; }
      }
      const historyDirty = new Set();
      // M4b：先把旧 M4a 的 history 迁移成版本线，并把上次未到期的 pending
      // 在重新测量之前提交；迁移/提交结果落盘，后续启动不重复迁移。
      for (const [id, wb] of [...this._workbenches]) {
        let dirty = false;
        if (!wb.versions && Array.isArray(wb.history) && wb.history.length > 0) {
          wb.versions = migrateHistoryToVersions(wb.history);
          dirty = true;
        }
        if (wb.versions) {
          if (wb.versions.pending && this._commitPendingVersion(wb, this._now())) dirty = true;
          if (this._pruneVersionLine(wb, this._now())) dirty = true;
          const before = Array.isArray(wb.history) ? wb.history : [];
          const pruned = this._pruneHistory(wb, before, null, this._now());
          if (pruned.length !== before.length) dirty = true;
          wb.history = pruned;
        }
        if (dirty && (this._mode !== 'v2' || this._isWritable)) {
          validateWorkbenchRecord(wb);
          await this._put('workbenches', id, wb);
        }
      }
      for (const sessionId of [...this._sessions.keys()]) {
        const changed = await this._recoverSession(sessionId, historyDirty);
        if (changed && (this._mode !== 'v2' || this._isWritable)) {
          const next = this._sessions.get(sessionId);
          validateSessionRecord(next);
          await this._put('sessions', sessionId, next);
        }
      }
      for (const id of historyDirty) {
        const wb = this._workbenches.get(id);
        if (!wb || (this._mode === 'v2' && !this._isWritable)) continue;
        validateWorkbenchRecord(wb);
        await this._put('workbenches', id, wb);
      }
    });
    // R2b W3-4：启动时（仅写者、对账完成后）做一次有界标记-清扫；不设后台定时器。
    // GC 失败不阻断启动：错误保留在 _lastGc/审计中，当前数据仍可读，写回路径不受影响。
    if (this._mode === 'v2' && this._isWritable) {
      try { this._runGc('startup'); } catch { /* 启动 GC 失败不覆盖可见状态 */ }
    }
    this._syncWatchers();
  }

  /** R2b W3-4：未决 intent 的 before/expectedAfter 也属于 GC 根集合。 */
  _gcExtraRoots() {
    const roots = [];
    let pending;
    try { pending = listPendingIntents(this._journalDir); } catch { pending = { items: [] }; }
    for (const item of pending.items || []) {
      if (!item || !item.valid || !item.intent) continue;
      if (item.intent.before) roots.push(item.intent.before);
      if (item.intent.expectedAfter) roots.push(item.intent.expectedAfter);
    }
    return roots;
  }

  _publicGcSummary(summary) {
    if (!summary || typeof summary !== 'object') return null;
    return {
      ok: Boolean(summary.ok), at: summary.at,
      scanned: summary.scanned, referenced: summary.referenced,
      deleted: summary.deleted, deletedBytes: summary.deletedBytes,
      skippedYoung: summary.skippedYoung, skippedUnsafe: summary.skippedUnsafe, skippedV1: summary.skippedV1,
      manifestCount: summary.manifestCount, aborted: Boolean(summary.aborted), reason: summary.reason || null,
      errors: Array.isArray(summary.errors)
        ? summary.errors.slice(0, 8).map((e) => ({
          code: String((e && e.code) || 'gc-error'),
          message: httpSafeMessage(e && e.message ? e.message : 'GC 失败'),
        }))
        : [],
    };
  }

  /** 单次、同步、有界 GC；只可在写者且 v2 域已打开时调用（启动路径/显式维护路径共用）。 */
  _runGc(reason, overrides = {}) {
    if (this._mode !== 'v2' || !this._isWritable || !this._dataRoot || !this._cas) return null;
    const gc = this._gcOptions || {};
    const historyRoot = this._historyStore && this._historyStore.root
      ? this._historyStore.root : join(this._dataRoot, 'history');
    const auditPath = overrides.auditPath !== undefined ? overrides.auditPath
      : (gc.auditPath !== undefined ? gc.auditPath : join(this._dataRoot, 'gc', 'audit.json'));
    let summary;
    try {
      summary = collectGarbage({
        historyRoot,
        casRoot: this._cas.root,
        workbenches: this._workbenches,
        extraRoots: [...(Array.isArray(gc.extraRoots) ? gc.extraRoots : []), ...this._gcExtraRoots()],
        ...(overrides.graceMs !== undefined ? { graceMs: overrides.graceMs }
          : (gc.graceMs !== undefined ? { graceMs: gc.graceMs } : {})),
        ...(overrides.maxEntries !== undefined ? { maxEntries: overrides.maxEntries }
          : (gc.maxEntries !== undefined ? { maxEntries: gc.maxEntries } : {})),
        now: overrides.now !== undefined ? overrides.now : this._now(),
        auditPath,
      });
    } catch {
      summary = {
        ok: false, at: this._now(), scanned: 0, referenced: 0, deleted: 0, deletedBytes: 0,
        skippedYoung: 0, skippedUnsafe: 0, skippedV1: 0, manifestCount: 0,
        aborted: true, reason: 'gc-exception', errors: [{ code: 'gc-exception', message: 'GC 执行失败' }],
      };
    }
    this._lastGc = { ...this._publicGcSummary(summary), trigger: reason || null };
    return this._lastGc;
  }

  /** 显式维护入口：单次标记-清扫；只读实例拒绝，不启动定时任务。 */
  async runGc(options = {}) {
    if (this._disposed || this.stopped) {
      throw new WorkbenchError('GC_UNAVAILABLE', '当前实例不可执行 GC：请重启或重试');
    }
    if (this._mode !== 'v2') {
      throw new WorkbenchError('GC_UNAVAILABLE', '当前存储布局不支持 GC');
    }
    return this._run(async () => {
      this._requireWritable();
      this._requireDomain();
      return this._runGc('maintenance', options || {});
    });
  }

  /** R2b：启动时处理唯一未决 intent；只按磁盘字节与完成态恢复，不猜。 */
  async _recoverPendingIntents() {
    const sel = selectPending(this._journalDir);
    this._pendingIntentCount = sel.count;
    this._intentBlock = null;
    if (sel.count === 0) return;
    if (!sel.ok) {
      this._intentBlock = sel.reason === 'multiple' ? 'WRITEBACK_RECOVERY_PENDING' : 'WRITEBACK_NEEDS_REPAIR';
      return;
    }
    const intent = sel.item.intent;
    const wb = this._workbenches.get(intent.artifactId);
    const session = this._sessions.get(intent.sessionId);
    const artifact = session && session.artifacts ? session.artifacts[intent.artifactId] : null;
    if (!wb || !session || !artifact) { this._intentBlock = 'WRITEBACK_NEEDS_REPAIR'; return; }
    const beforeBlob = this._cas.get(intent.before);
    const afterBlob = this._cas.get(intent.expectedAfter);
    if (!beforeBlob.ok || !afterBlob.ok) { this._intentBlock = 'WRITEBACK_NEEDS_REPAIR'; return; }
    let pathReal;
    try { pathReal = this._checkArtifact(session, artifact).pathReal; } catch { this._intentBlock = 'WRITEBACK_NEEDS_REPAIR'; return; }
    if (basename(pathReal) !== intent.entryName) { this._intentBlock = 'WRITEBACK_NEEDS_REPAIR'; return; }
    let entryRead;
    try { entryRead = this._readEntryForWriteback(pathReal, intent.entryName); } catch { this._intentBlock = 'WRITEBACK_NEEDS_REPAIR'; return; }
    let replaced;
    if (entryRead.bytes.equals(afterBlob.bytes)) replaced = true;
    else if (entryRead.bytes.equals(beforeBlob.bytes)) replaced = false;
    else { this._intentBlock = 'WRITEBACK_NEEDS_REPAIR'; return; }
    if (!replaced) {
      // 未替换：清理崩溃前可能遗留的同目录临时入口，再删除 intent，避免孤儿临时文件污染后续修订。
      try {
        const dir = dirname(pathReal);
        const prefix = '.' + intent.entryName + '.r2b-';
        for (const name of readdirSync(dir)) {
          if (!name.startsWith(prefix) || !name.endsWith('.tmp')) continue;
          try { rmSync(join(dir, name), { force: true }); } catch { /* ignore */ }
        }
      } catch { /* 清理失败不阻塞恢复；后续测量/启动仍可发现 */ }
      removeIntent(this._journalDir, intent.opId); this._pendingIntentCount = 0; return;
    }

    const last = wb.writeback && wb.writeback.last ? wb.writeback.last : null;
    const already = intent.kind === 'writeback'
      ? (last && last.id === intent.opId && last.status === 'applied')
      : (last && last.id === intent.targetWritebackId && last.status === 'undone');
    if (already && artifact.revision === intent.toRevision) {
      removeIntent(this._journalDir, intent.opId); this._pendingIntentCount = 0; return;
    }
    if (artifact.revision !== intent.fromRevision && artifact.revision !== intent.toRevision) {
      this._intentBlock = 'WRITEBACK_NEEDS_REPAIR'; return;
    }
    let measured;
    try { measured = await this._measureRevisionAsync(pathReal); }
    catch { this._intentBlock = 'WRITEBACK_NEEDS_REPAIR'; return; }
    measured = this._requireCompleteMeasurement(measured, '恢复写回');
    if (measurementMatchesBlob(measured, intent.entryName, afterBlob.bytes) === false) { this._intentBlock = 'WRITEBACK_NEEDS_REPAIR'; return; }
    if (measured.revision !== intent.toRevision) {
      intent.toRevision = measured.revision;
      writeIntent(this._journalDir, intent);
    }
    intent.state = 'metadata';
    writeIntent(this._journalDir, intent);
    try {
      await this._applyV2Metadata(intent, measured, this._now());
    } catch (err) {
      throw new WorkbenchError('WRITEBACK_RECOVERY_PENDING', '写回恢复尚未完成，请重启重试：' + httpSafeMessage(err));
    }
    removeIntent(this._journalDir, intent.opId);
    this._pendingIntentCount = 0;
  }

  async _applyV2Metadata(intent, measured, now) {
    const oldSession = this._sessions.get(intent.sessionId);
    const wbOriginal = this._workbenches.get(intent.artifactId);
    if (!oldSession || !wbOriginal) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '恢复记录缺失');
    const session = structuredClone(oldSession);
    const wb = structuredClone(wbOriginal);
    const artifact = session.artifacts[intent.artifactId];
    if (!artifact) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '恢复成果缺失');
    const wbLast = wb.writeback && wb.writeback.last ? wb.writeback.last : null;
    const wbAlreadyApplied = intent.kind === 'writeback'
      ? Boolean(wbLast && wbLast.id === intent.opId && wbLast.status === 'applied')
      : Boolean(wbLast && wbLast.id === intent.targetWritebackId && wbLast.status === 'undone');
    if (artifact.revision !== intent.toRevision) {
      const previousRevision = artifact.revision;
      const previousEntryName = artifact.entryName;
      const previousAt = artifact.revisionChangedAt;
      artifact.revision = intent.toRevision;
      artifact.revisionChangedAt = previousAt;
      if (!wbAlreadyApplied) {
        this._updateHistoryAndVersions(wb, {
          previousRevision, previousEntryName, previousAt, revision: intent.toRevision,
          entryName: intent.entryName, files: measured.files, now,
        });
        this._commitWorkbenchPending(wb, now);
      }
    }
    const iso = new Date(now).toISOString();
    if (intent.kind === 'writeback') {
      wb.writeback = {
        schemaVersion: 2,
        last: {
          id: intent.opId, noteId: intent.noteId, status: 'applied',
          fromRevision: intent.fromRevision, toRevision: intent.toRevision,
          createdAt: iso, undoneAt: null, entryName: intent.entryName,
          mode: intent.mode, before: intent.before,
        },
      };
    } else {
      const last = wb.writeback && wb.writeback.last ? wb.writeback.last : null;
      if (!last || last.id !== intent.targetWritebackId) throw new WorkbenchError('WRITEBACK_NEEDS_REPAIR', '撤销元数据与当前写回不匹配');
      wb.writeback = { schemaVersion: 2, last: { ...last, status: 'undone', undoneAt: iso } };
    }
    validateSessionRecord(session);
    validateWorkbenchRecord(wb);
    await this._put('workbenches', intent.artifactId, wb);
    await this._put('sessions', intent.sessionId, session);
    this._sessions.set(intent.sessionId, session);
    this._workbenches.set(intent.artifactId, wb);
  }

  _writeTempEntry(pathReal, entryName, bytes, mode) {
    const dir = dirname(pathReal);
    const tmp = join(dir, `.${entryName}.r2b-${randomBytes(8).toString('hex')}.tmp`);
    let fd = null;
    try {
      fd = openSync(tmp, 'wx', mode);
      writeAllSync(fd, bytes, 0);
      fchmodSync(fd, mode);
      fsyncSync(fd);
      closeSync(fd); fd = null;
      return tmp;
    } catch (err) {
      if (fd !== null) { try { closeSync(fd); } catch { /* ignore */ } }
      try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
      throw err;
    }
  }

  _predictRevision(measured, entryName, newBytes) {
    const entries = [];
    let used = false;
    for (const f of measured.files) {
      if (f.rel.endsWith('.tmp') || f.rel.startsWith('.' + entryName + '.r2b-') || f.rel === basename(f.rel) && /\.tmp$/.test(f.rel)) {
        if (f.content && f.content.length === newBytes.length) { /* candidate temp */ }
      }
      let rel = f.rel;
      let hash = f.hash;
      if (/\.r2b-[0-9a-f]+\.tmp$/.test(rel)) {
        rel = entryName;
        hash = createHash('sha256').update(newBytes).digest('hex');
        used = true;
      }
      entries.push({ rel, hash });
    }
    if (!used) return null;
    entries.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
    const h = createHash('sha256');
    for (const { rel, hash } of entries) h.update(rel).update('\u0000').update(hash).update('\n');
    return makeRevisionId(h.digest('hex'));
  }

  _assertIntentReady() {
    if (this._mode !== 'v2') return;
    const sel = selectPending(this._journalDir);
    this._pendingIntentCount = sel.count;
    if (sel.count === 0) { this._intentBlock = null; return; }
    const code = sel.ok ? (this._intentBlock || 'WRITEBACK_RECOVERY_PENDING') : (sel.reason === 'multiple' ? 'WRITEBACK_RECOVERY_PENDING' : 'WRITEBACK_NEEDS_REPAIR');
    throw new WorkbenchError(code, code === 'WRITEBACK_NEEDS_REPAIR'
      ? '上次写回处于无法自动判定的状态，需要人工修复；请查看诊断并导出备份'
      : '上次写回尚未完成恢复，当前禁止新的写入；请重启实例或查看诊断');
  }

  _stamp(record) {
    if (!record) return record;
    if (this._mode === 'v1') record.schemaVersion = 1;
    return record;
  }

  _requireWritable() {
    if (this._mode !== 'v2') return;
    if (!this._isWritable) {
      const reason = this._leaseStatus && this._leaseStatus.reason;
      const code = reason === 'busy' ? 'WRITER_BUSY' : reason === 'other-host' ? 'WRITER_HELD_OTHER_HOST' : 'READ_ONLY_INSTANCE';
      const err = new WorkbenchError(code, code === 'WRITER_BUSY' ? '另一个实例正在写入，当前实例只读；请等待其结束或重启' : '当前实例只读，无法修改；请重启或查看诊断/导出备份');
      err.reason = reason || null;
      throw err;
    }
  }

  _run(fn) {
    const next = this._queue.then(fn, fn);
    this._queue = next.then(() => undefined, () => undefined);
    return next;
  }

  _requireDomain() {
    if (!this._domain) throw new WorkbenchError(M2_HOST_CODES.STORAGE_UNAVAILABLE, this._storage.error || '成果状态存储尚不可用');
  }

  async _put(tableName, key, value) {
    this._requireWritable();
    this._requireDomain();
    try {
      await this._domain.table(tableName).put(key, value);
      this._storage = { ...this._storage, ok: true, status: 'ready', error: null };
    } catch (err) {
      this._storage = { ...this._storage, ok: false, status: 'write-error', error: httpSafeMessage(err), canRepair: false };
      throw new WorkbenchError(M2_HOST_CODES.STORAGE_WRITE, '成果状态写入失败：' + httpSafeMessage(err));
    }
  }

  async _delete(tableName, key) {
    this._requireWritable();
    this._requireDomain();
    try {
      await this._domain.table(tableName).delete(key);
      this._storage = { ...this._storage, ok: true, status: 'ready', error: null };
    } catch (err) {
      this._storage = { ...this._storage, ok: false, status: 'write-error', error: httpSafeMessage(err), canRepair: false };
      throw new WorkbenchError(M2_HOST_CODES.STORAGE_WRITE, '成果状态删除失败：' + httpSafeMessage(err));
    }
  }

  // ———————————————————— 路径与修订 ————————————————————

  _validatePresent({ cwd, path }) {
    if (typeof cwd !== 'string' || cwd.length === 0) throw new WorkbenchError(M2_HOST_CODES.INVALID_PATH, '缺少会话工作目录');
    if (typeof path !== 'string' || path.length === 0) throw new WorkbenchError(M2_HOST_CODES.INVALID_PATH, '缺少 path');
    const absPath = resolve(cwd, path);
    if (!HTML_EXT.has(extname(absPath).toLowerCase())) throw new WorkbenchError(M2_HOST_CODES.INVALID_PATH, '只接受 .html/.htm');
    let cwdReal, pathReal;
    try { cwdReal = realpathSync(cwd); pathReal = realpathSync(absPath); } catch { throw new WorkbenchError(M2_HOST_CODES.NOT_FOUND, '路径不存在或不可读'); }
    if (pathReal !== cwdReal && !pathReal.startsWith(cwdReal + sep)) throw new WorkbenchError(M2_HOST_CODES.OUT_OF_CWD, '真实路径超出会话 cwd（符号链接逃逸拒绝）');
    if (basename(pathReal).startsWith('.')) throw new WorkbenchError(M2_HOST_CODES.INVALID_PATH, '点开头文件名不能作为成果入口');
    let st;
    try { st = statSync(pathReal); } catch { throw new WorkbenchError(M2_HOST_CODES.NOT_FOUND, '文件不可读'); }
    if (!st.isFile()) throw new WorkbenchError(M2_HOST_CODES.INVALID_PATH, '目标不是普通文件');
    if (st.size === 0) throw new WorkbenchError(M2_HOST_CODES.INVALID_PATH, '空文件拒绝');
    return { cwdReal, pathReal, root: dirname(pathReal), entryName: basename(pathReal) };
  }

  /** 从一个文件里提取候选相对引用；返回原始字符串，解析与安全校验交给 _resolveReference。 */
  _references(abs, content) {
    const ext = extname(abs).toLowerCase();
    const refs = [];
    const htmlLike = ext === '.html' || ext === '.htm' || ext === '.svg';
    if (htmlLike) {
      const text = content.toString('utf8');
      // 注释不是引用。脚本正文单独走 JS 扫描；其余标记才作为属性来源。
      const markup = text.replace(/<!--[\s\S]*?-->/g, ' ');
      for (const m of markup.matchAll(SCRIPT_BODY)) collectJsRefs(m[1], refs);
      // 去掉脚本正文后再找 <style>：JS 字符串里的 "<style>url(...)</style>" 不是样式来源。
      const withoutScripts = markup.replace(/(<script\b[^>]*>)[\s\S]*?(<\/script\s*>)/gi, '$1$2');
      for (const m of withoutScripts.matchAll(STYLE_BODY)) collectCssRefs(m[1], refs);
      // 去掉样式正文后再扫属性：CSS 正文里的 "src=..." 文本不是 HTML 属性。
      const tags = withoutScripts.replace(/(<style\b[^>]*>)[\s\S]*?(<\/style\s*>)/gi, '$1$2');
      collectRefs(HTML_REF_ATTR, tags, refs);
      for (const m of tags.matchAll(SRCSET_ATTR)) {
        const value = m[1] ?? m[2] ?? m[3] ?? '';
        for (const part of value.split(',')) {
          const url = part.trim().split(/\s+/)[0];
          if (url) refs.push(url);
        }
      }
      // 只有 style 属性（含 SVG 的 style 属性）才跑 CSS 扫描；其他属性、正文、脚本正文都不跑。
      for (const m of tags.matchAll(STYLE_ATTR)) collectCssRefs(m[1] ?? m[2] ?? m[3] ?? '', refs);
    } else if (ext === '.css') {
      collectCssRefs(content.toString('utf8'), refs);
    } else if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
      collectJsRefs(content.toString('utf8'), refs);
    }
    // JS 说明符只接受相对路径（collectJsRefs 已过滤）；HTML/CSS 里的裸文件名按所在目录相对解析。
    return refs;
  }

  /** 相对引用 → 根内的普通文件真实路径；越界、符号链接、其他 HTML 入口与非法路径都返回 null。 */
  _resolveReference(root, baseFile, raw) {
    let s = typeof raw === 'string' ? raw.trim() : '';
    if (!s || s.startsWith('#')) return null;
    if (/^[a-z][a-z0-9+.-]*:/i.test(s) || s.startsWith('//')) return null;
    s = s.split(/[?#]/, 1)[0];
    if (!s) return null;
    try { s = decodeURIComponent(s); } catch { /* 保留原样按字面解析 */ }
    if (!s || s.startsWith('/') || s.includes('\0')) return null;
    const abs = resolve(dirname(baseFile), s);
    if (abs !== root && !abs.startsWith(root + sep)) return null;
    const rel = relative(root, abs);
    if (rel.split(sep).some((seg) => seg.startsWith('.') || SKIP_DIRS.has(seg))) return null;
    if (HTML_EXT.has(extname(abs).toLowerCase())) return null;
    let real;
    try { real = realpathSync(abs); } catch { return null; }
    if (real !== root && !real.startsWith(root + sep)) return null;
    // 路径任一级是符号链接（即使指向根内）都跳过：不跟随符号链接资源，只解析根内普通文件。
    let cursor = root; let st = null;
    for (const seg of rel.split(sep)) {
      cursor = join(cursor, seg);
      try { st = lstatSync(cursor); } catch { return null; }
      if (st.isSymbolicLink()) return null;
    }
    if (!st || !st.isFile()) return null;
    return real;
  }

  /**
   * R0 历史基准（docs/evidence/remediation-r0/research/bench-storage-fs.mjs）同步调用的私有兼容入口。
   * 保持旧的整文件同步读取语义用于复跑历史数字；生产路径（present/refresh/activate/writeback/…）
   * 全部走下方带预算、异步流式与缓存的新实现 `_measureRevisionAsync`。不要在新代码里调用本方法。
   */
  _measureRevision(entryPath) {
    const root = dirname(entryPath);
    const list = new Map(); // abs -> { rel, hash, content }
    const queue = [{ abs: entryPath, depth: 0 }];
    while (queue.length > 0 && list.size < MAX_WALK_FILES) {
      const { abs, depth } = queue.shift();
      if (list.has(abs)) continue;
      let content;
      try { content = readFileSync(abs); }
      catch (err) { if (abs === entryPath) throw err; continue; }
      list.set(abs, { rel: relative(root, abs).split(sep).join('/'), hash: createHash('sha256').update(content).digest('hex'), content });
      if (depth >= MAX_WALK_DEPTH) continue;
      let refs;
      try { refs = this._references(abs, content); } catch { continue; }
      for (const ref of refs) {
        const target = this._resolveReference(root, abs, ref);
        if (!target || list.has(target)) continue;
        const targetDepth = relative(root, target).split(sep).length - 1;
        if (targetDepth > MAX_WALK_DEPTH) continue;
        queue.push({ abs: target, depth: targetDepth });
      }
    }
    const entries = [...list.values()].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
    const h = createHash('sha256');
    for (const { rel, hash } of entries) h.update(rel).update('\u0000').update(hash).update('\n');
    const digest = h.digest('hex');
    return { digest, revision: makeRevisionId(digest), files: entries };
  }

  _digest(entryPath) { return this._measureRevision(entryPath).digest; }

  /**
   * R2-2 生产测量：先 stat 做预算判定，再异步流式计算 sha256（窗口 ≤64 KiB），
   * 按文件身份+size+mtimeNs 复用缓存；预算超限返回结构化 partial/too-large，
   * 不返回可写回的 revision（digest/revision 为 null，partialDigest 仅诊断）。
   */
  async _measureRevisionAsync(entryPath) {
    this._lastBudgetNotice = null;
    const measured = await measureArtifact(entryPath, {
      references: (abs, content) => this._references(abs, content),
      resolveReference: (root, base, raw) => this._resolveReference(root, base, raw),
      budget: this._measureBudget,
      cache: this._measureCache,
      maxWalkDepth: MAX_WALK_DEPTH,
      onBudget: (info) => {
        this._lastBudgetNotice = {
          at: this._now(), entryName: basename(entryPath),
          state: info.state, reason: info.reason || null,
          skippedCount: info.skippedCount || 0, phase: info.phase || 'measure',
        };
      },
    });
    this._lastMeasure = {
      at: this._now(), entryName: basename(entryPath),
      state: measured.state, reason: measured.reason || null,
      fileCount: measured.fileCount, totalBytes: measured.totalBytes,
      skipped: measured.skipped.slice(0, 100), skippedTotal: measured.skipped.length,
      stats: measured.stats,
    };
    return measured;
  }

  /** 超预算 → 抛出带结构化 measure 的 WorkbenchError；完整测量原样返回。 */
  _requireCompleteMeasurement(measured, action = '测量成果') {
    if (measured && measured.state === 'ok') return measured;
    const reason = measured && measured.reason ? measured.reason : 'budget-exceeded';
    const b = this._measureBudget;
    const reasonText = {
      'file-too-large': `单文件超过 ${Math.floor(b.maxFileBytes / (1024 * 1024))} MiB`,
      'total-budget-exceeded': `总大小超过 ${Math.floor(b.maxTotalBytes / (1024 * 1024))} MiB`,
      'file-count-exceeded': `文件数超过 ${b.maxFiles}`,
    }[reason] || reason;
    const skippedCount = measured && Array.isArray(measured.skipped) ? measured.skipped.length : 0;
    const err = new WorkbenchError(
      M2_HOST_CODES.READ_FAILED,
      `${action}超出测量预算：${reasonText}${skippedCount ? `（跳过 ${skippedCount} 个文件）` : ''}。请减少引用资源或文件数后重试。`,
    );
    err.measure = measured;
    throw err;
  }

  /** 供 R2-3/watcher 与新调用方显式失效缓存；文件变化时也会按 stat 身份自动失效。 */
  invalidateMeasureCache(path) { return this._measureCache.invalidate(path); }

  measureCacheStats() { return this._measureCache.stats(); }

  // ———————————————————— M4a 只读修订历史 ————————————————————

  _pruneHistory(workbench, history, currentRevision, now) {
    const versions = workbench && workbench.versions;
    if (versions && Array.isArray(versions.items)) {
      // M4b：history 只保留版本线仍引用（含 pending 与本次测量）的快照条目；
      // 被版本保留策略删掉的旧版本，其 history 条目与快照一起回收。
      const referenced = new Set();
      for (const item of versions.items) referenced.add(item.revision);
      if (versions.pending) referenced.add(versions.pending.revision);
      if (typeof currentRevision === 'string') referenced.add(currentRevision);
      const kept = [];
      const keptRevisions = new Set();
      for (const e of history) {
        if (!referenced.has(e.revision) || keptRevisions.has(e.revision)) continue;
        kept.push(e);
        keptRevisions.add(e.revision);
      }
      if (this._historyStore && !(this._mode === 'v2' && !this._isWritable)) {
        for (const e of history) {
          if (!keptRevisions.has(e.revision)) this._historyStore.removeRevision(workbench.id, e.revision);
        }
      }
      return kept;
    }
    // 兼容尚无 versions 的旧记录：沿用 M4a 的 20 条/30 天裁剪。
    const maxRevisions = Math.max(1, this._historyPolicy.maxRevisions);
    const cutoff = now - this._historyPolicy.retentionDays * 24 * 60 * 60 * 1000;
    let keep = history.filter((e) => e.revision === currentRevision || e.at >= cutoff);
    if (keep.length > maxRevisions) {
      const current = keep.find((e) => e.revision === currentRevision);
      const others = keep.filter((e) => e.revision !== currentRevision).sort((a, b) => b.at - a.at);
      keep = [...(current ? [current] : []), ...others.slice(0, Math.max(0, maxRevisions - (current ? 1 : 0)))];
    }
    const kept = new Set(keep.map((e) => e.revision));
    for (const e of history) {
      if (!kept.has(e.revision) && this._historyStore) this._historyStore.removeRevision(workbench.id, e.revision);
    }
    return keep.slice().sort((a, b) => (a.at - b.at) || (a.revision < b.revision ? -1 : a.revision > b.revision ? 1 : 0));
  }

  /**
   * 确保本次测量的修订进入历史：旧当前若从未被捕获则诚实记 not-captured，新修订尽力捕获。
   * 只有真正的元数据变化才返回 true；调用方负责把 workbench 记录持久化。
   */
  _updateHistoryForMeasurement(workbench, { previousRevision, previousEntryName, previousAt, revision, entryName, files, now }) {
    if (!workbench) return false;
    let history = Array.isArray(workbench.history) ? workbench.history : [];
    let dirty = false;
    if (previousRevision && previousRevision !== revision && !history.some((e) => e.revision === previousRevision)) {
      history = [...history, {
        revision: previousRevision, state: 'not-captured', at: Number.isFinite(previousAt) && previousAt > 0 ? previousAt : now,
        entryName: previousEntryName || workbench.entryName, fileCount: 0, totalBytes: 0, reason: null,
      }];
      dirty = true;
    }
    if (!history.some((e) => e.revision === revision)) {
      const totalBytes = (files || []).reduce((sum, f) => sum + (f && f.content ? f.content.length : 0), 0);
      const captured = this._historyStore
        ? this._historyStore.capture({ artifactId: workbench.id, revision, entryName, files: files || [], at: now })
        : { state: 'incomplete', reason: 'not-stored', fileCount: (files || []).length, totalBytes };
      history = [...history, {
        revision, state: captured.state, at: now, entryName,
        fileCount: captured.fileCount || 0, totalBytes: captured.totalBytes || 0,
        reason: captured.state === 'complete' ? null : (captured.reason || 'write-failed'),
      }];
      dirty = true;
    }
    if (!dirty) return false;
    workbench.history = this._pruneHistory(workbench, history, revision, now);
    return true;
  }

  // ———————————————————— M4b 版本线（归并提交） ————————————————————

  _clearVersionTimer(artifactId) {
    const entry = this._versionTimers.get(artifactId);
    if (!entry) return;
    clearTimeout(entry.timer);
    this._versionTimers.delete(artifactId);
  }

  /** pending 变化或建立时重置空闲计时；相同摘要的重复测量不走这里。 */
  _scheduleVersionTimer(artifactId) {
    this._clearVersionTimer(artifactId);
    const seq = ++this._versionTimerSeq;
    const timer = setTimeout(() => {
      const cur = this._versionTimers.get(artifactId);
      if (!cur || cur.timer !== timer || cur.seq !== seq) return;
      this._flushPendingVersion(artifactId, seq).catch(() => { /* state/storage 可见 */ });
    }, this._versionIdleMs);
    if (typeof timer.unref === 'function') timer.unref();
    this._versionTimers.set(artifactId, { timer, seq });
  }

  /** 稳定边界：提交当前 pending。seq 非空时若期间又排了新的计时器则放弃，交给新边界。 */
  async _flushPendingVersion(artifactId, seq = null) {
    if (!this._domain) return false;
    return this._run(async () => {
      if (!this._domain) return false;
      if (seq !== null) {
        const cur = this._versionTimers.get(artifactId);
        // 计时器对象在回调后仍留在 map 中，直到真正轮到本次提交：
        // 期间相同摘要的重复测量看到它就不会重置计时；若摘要被替换/改回当前版，
        // 调度逻辑会删掉/换掉它，这里发现 seq 或对象不再匹配就直接交给新边界。
        if (!cur || cur.seq !== seq) return false;
        this._versionTimers.delete(artifactId);
      }
      const wb = this._workbenches.get(artifactId);
      if (!wb || !wb.versions || !wb.versions.pending) return false;
      if (!this._commitPendingVersion(wb, this._now())) return false;
      const now = this._now();
      this._pruneVersionLine(wb, now);
      const before = Array.isArray(wb.history) ? wb.history : [];
      const pruned = this._pruneHistory(wb, before, null, now);
      if (pruned.length !== before.length) wb.history = pruned;
      validateWorkbenchRecord(wb);
      await this._put('workbenches', artifactId, wb);
      for (const [sessionId, s] of this._sessions) if (s.artifacts[artifactId]) this._bump(sessionId);
      return true;
    });
  }

  /** 强制提交一件成果的 pending（切换/离开/启动恢复）。已无 pending 时返回 false。 */
  _commitWorkbenchPending(workbench, now) {
    if (!workbench || !workbench.versions || !workbench.versions.pending) return false;
    const pendingRevision = workbench.versions.pending.revision;
    const dirty = this._commitPendingVersion(workbench, now);
    this._clearVersionTimer(workbench.id);
    if (!dirty) return false;
    this._pruneVersionLine(workbench, now);
    const before = Array.isArray(workbench.history) ? workbench.history : [];
    const pruned = this._pruneHistory(workbench, before, pendingRevision, now);
    if (pruned.length !== before.length) workbench.history = pruned;
    return true;
  }

  /**
   * 把 pending 与当前版比较后提交：同摘要直接丢弃，否则分配下一个只增的编号。
   * 捕获状态来自 history 条目；没有快照存储/捕获失败时提交 unavailable 占位。
   */
  _commitPendingVersion(workbench, now) {
    const versions = workbench && workbench.versions;
    if (!versions || !versions.pending || !Array.isArray(versions.items)) return false;
    const pending = versions.pending;
    const items = versions.items;
    const current = items.length > 0 ? items[items.length - 1] : null;
    if (current && current.revision === pending.revision) {
      versions.pending = null;
      this._clearVersionTimer(workbench.id);
      return true;
    }
    const entry = (Array.isArray(workbench.history) ? workbench.history : []).find((e) => e.revision === pending.revision) || null;
    const complete = Boolean(entry && entry.state === 'complete');
    const number = Number.isInteger(versions.nextNumber) && versions.nextNumber > 0 ? versions.nextNumber : (current ? current.number + 1 : 1);
    const next = {
      id: 'v' + number,
      number,
      revision: pending.revision,
      committedAt: now,
      state: complete ? 'complete' : 'unavailable',
      entryName: entry && entry.entryName ? entry.entryName : pending.entryName,
      summary: '更新了页面内容',
      reason: complete ? null : normalizeUnavailableReason(entry && entry.reason, entry && entry.state === 'not-captured' ? 'not-captured' : (entry ? 'missing-snapshot' : 'not-captured')),
    };
    next.summary = summarizeVersionChange({ store: this._historyStore, artifactId: workbench.id, previous: current, current: next });
    items.push(next);
    versions.currentId = next.id;
    versions.nextNumber = number + 1;
    versions.pending = null;
    this._clearVersionTimer(workbench.id);
    return true;
  }

  /** 最多 20 版 / 30 天；当前版始终保留；nextNumber 只增不减。 */
  _pruneVersionLine(workbench, now) {
    const versions = workbench && workbench.versions;
    if (!versions || !Array.isArray(versions.items) || versions.items.length === 0) return false;
    const items = versions.items;
    const current = items.find((v) => v.id === versions.currentId) || items[items.length - 1];
    if (!current) return false;
    const cutoff = now - this._versionPolicy.retentionDays * 24 * 60 * 60 * 1000;
    let kept = items.filter((v) => v.id === current.id || v.committedAt >= cutoff);
    const maxVersions = Math.max(1, this._versionPolicy.maxVersions);
    if (kept.length > maxVersions) kept = kept.slice(kept.length - maxVersions);
    if (kept.length === items.length) return false;
    versions.items = kept;
    const last = kept[kept.length - 1];
    if (last && versions.currentId !== last.id) versions.currentId = last.id;
    return true;
  }

  /** 首次测量：不用迁移假装历史，直接用本次测量的快照状态建立 v1（初始版）。 */
  _initVersionLine(workbench, { revision, entryName, now }) {
    const entry = (Array.isArray(workbench.history) ? workbench.history : []).find((e) => e.revision === revision) || null;
    const complete = Boolean(entry && entry.state === 'complete');
    const old = workbench.versions;
    const number = old && Number.isInteger(old.nextNumber) && old.nextNumber > 1 ? old.nextNumber : 1;
    const item = {
      id: 'v' + number,
      number,
      revision,
      committedAt: now,
      state: complete ? 'complete' : 'unavailable',
      entryName: entry && entry.entryName ? entry.entryName : entryName,
      summary: '初始版本',
      reason: complete ? null : normalizeUnavailableReason(entry && entry.reason, entry && entry.state === 'not-captured' ? 'not-captured' : (entry ? 'missing-snapshot' : 'not-captured')),
    };
    workbench.versions = {
      currentId: item.id,
      nextNumber: number + 1,
      items: [item],
      pending: null,
    };
    this._clearVersionTimer(workbench.id);
    return true;
  }

  /**
   * 把一次测量接到版本线：与当前版相同则丢弃 pending；否则替换 pending 并重置计时。
   * 相同 pending 的重复测量不改 since/updatedAt，也不重置计时。
   */
  _noteMeasuredRevision(workbench, { revision, entryName, now }) {
    const versions = workbench.versions;
    const items = versions.items;
    const current = items.find((v) => v.id === versions.currentId) || items[items.length - 1];
    if (!current) return false;
    if (revision === current.revision) {
      if (versions.pending) {
        versions.pending = null;
        this._clearVersionTimer(workbench.id);
        return true;
      }
      if (this._versionTimers.has(workbench.id)) this._clearVersionTimer(workbench.id);
      return false;
    }
    const pending = versions.pending;
    if (pending && pending.revision === revision) {
      // 没有新摘要：不更新 updatedAt、不重置计时；计时器意外缺失时才补一个。
      if (!this._versionTimers.has(workbench.id)) this._scheduleVersionTimer(workbench.id);
      return false;
    }
    versions.pending = {
      revision,
      entryName: entryName || workbench.entryName,
      since: now,
      updatedAt: now,
    };
    this._scheduleVersionTimer(workbench.id);
    return true;
  }

  /**
   * 测量后的统一入口：捕获 history → 维护版本线 → 裁剪版本与 history → 持久化由调用方负责。
   * 返回 workbench 元数据是否变化。
   */
  _updateHistoryAndVersions(workbench, args) {
    if (!workbench) return false;
    const { revision, entryName, now } = args;
    let dirty = this._updateHistoryForMeasurement(workbench, args);
    const versions = workbench.versions;
    if (!versions || !Array.isArray(versions.items) || versions.items.length === 0) {
      if (this._initVersionLine(workbench, { revision, entryName, now })) dirty = true;
    } else if (this._noteMeasuredRevision(workbench, { revision, entryName, now })) {
      dirty = true;
    }
    if (this._pruneVersionLine(workbench, now)) dirty = true;
    const before = Array.isArray(workbench.history) ? workbench.history : [];
    const pruned = this._pruneHistory(workbench, before, revision, now);
    if (pruned.length !== before.length) dirty = true;
    workbench.history = pruned;
    return dirty;
  }

  _historyOf(artifactId) {
    const wb = this._workbenches.get(artifactId);
    return wb && Array.isArray(wb.history) ? wb.history : [];
  }

  _historyEntry(artifactId, revision) {
    return this._historyOf(artifactId).find((e) => e.revision === revision) || null;
  }

  /** 只读快照文件：仅完整且确实存在于历史中的修订可读；调用方限制扩展名/CSP。 */
  historySnapshotFile(artifactId, revision, rel) {
    if (!this._historyStore || !this._historyEntry(artifactId, revision)) return null;
    const entry = this._historyEntry(artifactId, revision);
    if (!entry || entry.state !== 'complete') return null;
    return this._historyStore.readEntry(artifactId, revision, rel);
  }

  /** 历史文本差异：只比较两个已经保存在本机的完整快照，不读取当前文件。 */
  historyDiff(artifactId, fromRevision, toRevision) {
    if (!this._historyStore) return { ok: false, error: { code: 'SNAPSHOT_UNAVAILABLE', message: '本机快照存储不可用' } };
    if (typeof fromRevision !== 'string' || typeof toRevision !== 'string') return { ok: false, error: { code: 'INVALID_ARGUMENT', message: '缺少修订参数' } };
    const from = this._historyEntry(artifactId, fromRevision);
    const to = this._historyEntry(artifactId, toRevision);
    if (!from || !to || from.state !== 'complete' || to.state !== 'complete') return { ok: false, error: { code: 'SNAPSHOT_UNAVAILABLE', message: '所选修订没有可用快照' } };
    const before = this._historyStore.readManifest(artifactId, fromRevision);
    const after = this._historyStore.readManifest(artifactId, toRevision);
    if (!before || !after) return { ok: false, error: { code: 'SNAPSHOT_UNAVAILABLE', message: '快照文件缺失或不完整' } };
    try {
      return buildHistoryDiff({ artifactId, from, to, before, after, store: this._historyStore });
    } catch {
      return { ok: false, error: { code: 'SNAPSHOT_UNAVAILABLE', message: '读取快照差异失败' } };
    }
  }

  _sanitizeFsError(err) {
    const code = err && err.code ? String(err.code) : 'UNKNOWN';
    const errno = err && typeof err.errno === 'number' ? ` errno ${err.errno}` : '';
    const name = err && typeof err.path === 'string' ? basename(err.path) : '';
    return `${code}${errno}${name ? ` · ${name}` : ''}`;
  }

  /** 计算某个已登记成果的最新真实路径状态；失败时抛出带原因分类的错误。 */
  _checkArtifact(session, artifact) {
    let cwdReal;
    try { cwdReal = realpathSync(session.cwd); } catch { throw new WorkbenchError(M2_HOST_CODES.NOT_FOUND, '会话工作目录不可用'); }
    let pathReal;
    try { pathReal = realpathSync(artifact.path); } catch { throw new WorkbenchError(M2_HOST_CODES.NOT_FOUND, '成果文件缺失或不可读'); }
    if (pathReal !== artifact.path) throw new WorkbenchError(M2_HOST_CODES.OUT_OF_CWD, '成果路径解析已改变（符号链接或替换），拒绝换一份文件顶替');
    if (pathReal !== cwdReal && !pathReal.startsWith(cwdReal + sep)) throw new WorkbenchError(M2_HOST_CODES.OUT_OF_CWD, '成果已超出会话 cwd 授权范围');
    if (!HTML_EXT.has(extname(pathReal).toLowerCase())) throw new WorkbenchError(M2_HOST_CODES.INVALID_PATH, '成果入口不再是 .html/.htm');
    let st;
    try { st = statSync(pathReal); } catch { throw new WorkbenchError(M2_HOST_CODES.NOT_FOUND, '成果文件不可读'); }
    if (!st.isFile() || st.size === 0) throw new WorkbenchError(M2_HOST_CODES.INVALID_PATH, '成果入口不是非空普通文件');
    return { pathReal, cwdReal };
  }

  _availability(sessionId, artifactId) {
    const rt = this._runtime.get(sessionId);
    return (rt && rt.availability.get(artifactId)) || { available: true, reason: null, code: null };
  }

  _setAvailability(sessionId, artifactId, available, reason, code) {
    const rt = this._ensureRuntime(sessionId);
    rt.availability.set(artifactId, { available, reason: available ? null : (reason || '文件不可用'), code: available ? null : (code || M2_HOST_CODES.NOT_FOUND) });
  }

  _ensureRuntime(sessionId) {
    let rt = this._runtime.get(sessionId);
    if (!rt) {
      rt = {
        seq: 0, status: 'idle', error: null,
        timing: { firstSignalAt: null, stableAt: null, appliedAt: null, lastLatencyMs: null },
        availability: new Map(), cap: null,
      };
      this._runtime.set(sessionId, rt);
    }
    return rt;
  }

  _bump(sessionId) { this._ensureRuntime(sessionId).seq += 1; }

  /** 启动/重开域后的恢复：重算每个成果摘要；离线变化标旧指认过期，文件缺失标不可用。 */
  async _recoverSession(sessionId, historyDirty) {
    const session = this._sessions.get(sessionId);
    if (!session) return false;
    let changed = false;
    const rt = this._ensureRuntime(sessionId);
    rt.availability = new Map();
    for (const id of session.order) {
      const artifact = session.artifacts[id];
      try {
        const { pathReal } = this._checkArtifact(session, artifact);
        const measured = this._requireCompleteMeasurement(
          await this._measureRevisionAsync(pathReal), '恢复成果',
        );
        this._rememberWatchExts(id, measured);
        const revision = measured.revision;
        const previousRevision = artifact.revision;
        const previousEntryName = artifact.entryName;
        const previousAt = artifact.revisionChangedAt;
        if (revision !== artifact.revision) { artifact.revision = revision; artifact.revisionChangedAt = this._now(); changed = true; }
        const wb = this._workbenches.get(id);
        // v2 只读实例不得捕获/裁剪历史（写入 CAS/history）；仅更新内存可见修订，等待写者下次启动落盘。
        if (!(this._mode === 'v2' && !this._isWritable)) {
          if (this._updateHistoryAndVersions(wb, {
            previousRevision, previousEntryName, previousAt, revision, entryName: artifact.entryName,
            files: measured.files, now: this._now(),
          }) && historyDirty) historyDirty.add(id);
        }
        this._setAvailability(sessionId, id, true, null, null);
      } catch (err) {
        this._setAvailability(sessionId, id, false, httpSafeMessage(err), err.code || null);
        if (artifact.target && !artifact.target.stale) {
          artifact.target.stale = true;
          artifact.target.staleReason = 'unavailable';
          changed = true;
        }
      }
      if (artifact.target) {
        // 「已带入输入框」不是重启后的既成事实；有效指认可再次带入。
        if (artifact.target.insertedAt !== null) { artifact.target.insertedAt = null; changed = true; }
        if (!artifact.target.stale && artifact.target.revision !== artifact.revision) {
          artifact.target.stale = true; artifact.target.staleReason = 'revision-changed'; changed = true;
        }
      }
    }
    return changed;
  }

  // ———————————————— 公共操作（工具 / 路由共用） ————————————————

  async present({ sessionId, cwd, path, title }) {
    this._requireWritable();
    this._assertIntentReady();
    this._requireDomain();
    const v = this._validatePresent({ cwd, path });
    let measured;
    try { measured = await this._measureRevisionAsync(v.pathReal); }
    catch (err) { throw new WorkbenchError(M2_HOST_CODES.READ_FAILED, '读取成果目录失败：' + this._sanitizeFsError(err)); }
    measured = this._requireCompleteMeasurement(measured, '呈报成果');
    const revision = measured.revision;
    const result = await this._run(async () => {
      this._requireDomain();
      const existingSession = this._sessions.get(sessionId);
      const session = existingSession ? structuredClone(existingSession) : this._stamp(this._mode === 'v2' ? createSessionRecord(sessionId, v.cwdReal) : createSessionRecord(sessionId, v.cwdReal));
      session.cwd = v.cwdReal;
      let wb = [...this._workbenches.values()].find((w) => w.path === v.pathReal) || null;
      let wbChanged = false;
      const byPath = Object.values(session.artifacts).find((a) => a.path === v.pathReal) || null;
      if ((!wb || wb.id !== byPath?.id) && byPath) {
        // 同一会话已有这份成果但全局登记缺失：沿用原持久 id，不重复登记。
        wb = this._stamp(createWorkbenchRecord({
          id: byPath.id, path: byPath.path, entryName: byPath.entryName,
          type: byPath.type, adapterId: byPath.adapterId, viewerId: byPath.viewerId, layout: byPath.layout,
          createdAt: this._now(),
        }));
        wbChanged = true;
      }
      const existingArtifact = wb ? (session.artifacts[wb.id] || null) : null;
      const previousRevision = existingArtifact ? existingArtifact.revision : null;
      const previousEntryName = existingArtifact ? existingArtifact.entryName : null;
      const previousAt = existingArtifact ? existingArtifact.revisionChangedAt : null;
      if (!wb) {
        let id;
        do { id = 'wb-' + this._randomHex(); } while (this._workbenches.has(id) || session.artifacts[id]);
        wb = this._stamp(createWorkbenchRecord({
          id, path: v.pathReal, entryName: v.entryName, type: HTML_TYPE, adapterId: HTML_ADAPTER_ID,
          viewerId: HTML_VIEWER_ID, layout: HTML_LAYOUT, createdAt: this._now(),
        }));
        wbChanged = true;
      }
      if (!wbChanged) {
        if (wb.entryName !== v.entryName || wb.path !== v.pathReal) wbChanged = true;
      }
      let artifact = session.artifacts[wb.id];
      let created = false;
      const cleanTitle = title == null || title === '' ? null : cleanText(title, LIMITS.title);
      if (!artifact) {
        artifact = createArtifactRecord({ workbench: wb, title: cleanTitle, revision, now: this._now() });
        session.artifacts[wb.id] = artifact; session.order.push(wb.id); created = true;
      } else {
        if (cleanTitle && artifact.title !== cleanTitle) artifact.title = cleanTitle;
        if (artifact.revision !== revision) {
          artifact.revision = revision; artifact.revisionChangedAt = this._now();
          // 新摘要不等于新画面：M3 允许旧画面在有效指认存在时先提示、稍后再更新。
          // 旧指认在 reportApplied(新修订) 或重启恢复时失效。
        }
        artifact.path = v.pathReal; artifact.entryName = v.entryName;
      }
      this._rememberWatchExts(wb.id, measured);
      if (this._updateHistoryAndVersions(wb, {
        previousRevision, previousEntryName, previousAt, revision, entryName: v.entryName,
        files: measured.files, now: this._now(),
      })) wbChanged = true;
      const previousCurrent = session.currentId;
      // 切到别的成果前，先把离开成果的 pending 归并提交（不让等待中的编辑丢在切换后）。
      if (previousCurrent && previousCurrent !== wb.id) {
        const oldWb = this._workbenches.get(previousCurrent);
        if (oldWb && this._commitWorkbenchPending(oldWb, this._now())) {
          validateWorkbenchRecord(oldWb);
          await this._put('workbenches', oldWb.id, oldWb);
        }
      }
      const refocused = !created && previousCurrent === wb.id;
      if (previousCurrent !== wb.id) { this._revokeSessionCaps(sessionId); session.currentId = wb.id; }
      const revisionChanged = created || existingArtifact?.revision !== revision;
      // 再次呈报已有成果：聚焦它并保留自己的状态；只递增 openSeq 让侧栏打开。
      session.openSeq += 1;
      validateSessionRecord(session);
      if (wbChanged) { await this._put('workbenches', wb.id, wb); this._workbenches.set(wb.id, wb); }
      await this._put('sessions', sessionId, session);
      this._sessions.set(sessionId, session);
      this._setAvailability(sessionId, wb.id, true, null, null);
      const rt = this._ensureRuntime(sessionId);
      if (previousCurrent !== wb.id || created) rt.timing = { firstSignalAt: null, stableAt: null, appliedAt: null, lastLatencyMs: null };
      rt.status = 'ready'; rt.error = null; rt.cap = null;
      this._bump(sessionId);
      return { created, refocused, artifact, revisionChanged };
    });
    this._syncWatchers();
    return {
      ok: true, presented: true,
      replaced: false,
      refocused: result.refocused,
      created: result.created,
      artifactId: result.artifact.id,
      title: result.artifact.title,
      entry: result.artifact.entryName,
      revision: result.artifact.revision,
      type: result.artifact.type,
      adapterId: result.artifact.adapterId,
      viewerId: result.artifact.viewerId,
      layout: result.artifact.layout,
      revisionChanged: result.revisionChanged,
    };
  }

  /** 切换当前成果：先主动重算摘要（不能把“没收到事件”当无变化），再切换并撤销旧访问。 */
  async activate(sessionId, artifactId) {
    this._requireWritable();
    this._assertIntentReady();
    this._requireDomain();
    await this._run(async () => {
      this._requireDomain();
      const old = this._sessions.get(sessionId);
      if (!old) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '没有已呈报的成果');
      if (!old.artifacts[artifactId]) throw new WorkbenchError(M2_HOST_CODES.INVALID_ARGUMENT, '未知成果');
      const session = structuredClone(old);
      const artifact = session.artifacts[artifactId];
      const rt = this._ensureRuntime(sessionId);
      const switching = old.currentId !== artifactId;
      // 切换成果时先提交上一成果的 pending（稳定边界被切换动作提前）。
      if (switching && old.currentId) {
        const oldWb = this._workbenches.get(old.currentId);
        if (oldWb && this._commitWorkbenchPending(oldWb, this._now())) {
          validateWorkbenchRecord(oldWb);
          await this._put('workbenches', oldWb.id, oldWb);
        }
      }
      let changed = false;
      let historyDirty = false;
      try {
        const { pathReal } = this._checkArtifact(session, artifact);
        const measured = this._requireCompleteMeasurement(
          await this._measureRevisionAsync(pathReal), '切换成果前测量',
        );
        this._rememberWatchExts(artifactId, measured);
        const revision = measured.revision;
        const previousRevision = artifact.revision;
        const previousEntryName = artifact.entryName;
        const previousAt = artifact.revisionChangedAt;
        if (revision !== artifact.revision) {
          artifact.revision = revision; artifact.revisionChangedAt = this._now(); changed = true;
          // 同 present：保留指认，等新修订真正应用到画面后再失效。
        }
        const wb = this._workbenches.get(artifactId);
        historyDirty = this._updateHistoryAndVersions(wb, {
          previousRevision, previousEntryName, previousAt, revision, entryName: artifact.entryName,
          files: measured.files, now: this._now(),
        });
        this._setAvailability(sessionId, artifactId, true, null, null);
      } catch (err) {
        this._setAvailability(sessionId, artifactId, false, httpSafeMessage(err), err.code || null);
        if (artifact.target && !artifact.target.stale) { artifact.target.stale = true; artifact.target.staleReason = 'unavailable'; changed = true; }
      }
      if (switching) {
        this._revokeSessionCaps(sessionId);
        session.currentId = artifactId;
        rt.cap = null;
        rt.timing = { firstSignalAt: null, stableAt: null, appliedAt: null, lastLatencyMs: null };
      }
      rt.status = 'ready'; rt.error = null;
      if (historyDirty) {
        const wb = this._workbenches.get(artifactId);
        if (wb) { validateWorkbenchRecord(wb); await this._put('workbenches', artifactId, wb); }
      }
      if (changed || switching) {
        validateSessionRecord(session);
        await this._put('sessions', sessionId, session);
        this._sessions.set(sessionId, session);
        this._bump(sessionId);
      } else if (historyDirty) {
        this._bump(sessionId);
      }
    });
    this._syncWatchers();
    return { ok: true };
  }

  async remove(sessionId, artifactId) {
    this._requireWritable();
    this._assertIntentReady();
    this._requireDomain();
    const result = await this._run(async () => {
      this._requireDomain();
      const old = this._sessions.get(sessionId);
      if (!old) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '没有已呈报的成果');
      if (!old.artifacts[artifactId]) throw new WorkbenchError(M2_HOST_CODES.INVALID_ARGUMENT, '未知成果');
      const session = structuredClone(old);
      const wasCurrent = session.currentId === artifactId;
      const title = session.artifacts[artifactId].title;
      // 离开/移除时：提交该成果的 pending（若别处仍在使用则落盘）并清掉它的版本计时器。
      const removedWb = this._workbenches.get(artifactId) || null;
      const removedPendingDirty = removedWb ? this._commitWorkbenchPending(removedWb, this._now()) : false;
      this._clearVersionTimer(artifactId);
      delete session.artifacts[artifactId];
      session.order = session.order.filter((id) => id !== artifactId);
      let nextHistoryDirty = false;
      if (wasCurrent) {
        this._revokeSessionCaps(sessionId);
        session.currentId = session.order[0] || null;
        const rt = this._ensureRuntime(sessionId);
        rt.cap = null;
        rt.timing = { firstSignalAt: null, stableAt: null, appliedAt: null, lastLatencyMs: null };
        rt.status = session.currentId ? 'ready' : 'idle'; rt.error = null;
        if (session.currentId) {
          // 切到下一成果前必须重新校验它当前的修订与可用性；不能用其旧摘要直接当 current。
          const next = session.artifacts[session.currentId];
          try {
            const { pathReal } = this._checkArtifact(session, next);
            const measured = this._requireCompleteMeasurement(
              await this._measureRevisionAsync(pathReal), '切换成果前测量',
            );
            this._rememberWatchExts(next.id, measured);
            const revision = measured.revision;
            const previousRevision = next.revision;
            const previousEntryName = next.entryName;
            const previousAt = next.revisionChangedAt;
            if (revision !== next.revision) {
              next.revision = revision; next.revisionChangedAt = this._now();
              // 切换后的画面加载完成后会 reportApplied；不要仅因摘要不同先判死。
            }
            nextHistoryDirty = this._updateHistoryAndVersions(this._workbenches.get(next.id), {
              previousRevision, previousEntryName, previousAt, revision, entryName: next.entryName,
              files: measured.files, now: this._now(),
            });
            this._setAvailability(sessionId, next.id, true, null, null);
          } catch (err) {
            this._setAvailability(sessionId, next.id, false, httpSafeMessage(err), err.code || null);
            if (next.target && !next.target.stale) { next.target.stale = true; next.target.staleReason = 'unavailable'; }
            rt.status = 'error'; rt.error = httpSafeMessage(err);
          }
        }
      }
      const stillUsed = [...this._sessions.values()].some((s) => s.sessionId !== sessionId && s.artifacts[artifactId]);
      if (removedPendingDirty && stillUsed && removedWb) {
        validateWorkbenchRecord(removedWb);
        await this._put('workbenches', artifactId, removedWb);
      }
      validateSessionRecord(session);
      await this._put('sessions', sessionId, session);
      this._sessions.set(sessionId, session);
      if (nextHistoryDirty) {
        const nextWb = session.currentId ? this._workbenches.get(session.currentId) : null;
        if (nextWb) { validateWorkbenchRecord(nextWb); await this._put('workbenches', nextWb.id, nextWb); }
      }
      const availability = this._runtime.get(sessionId)?.availability;
      if (availability) availability.delete(artifactId);
      if (!stillUsed) {
        await this._delete('workbenches', artifactId);
        this._workbenches.delete(artifactId);
        if (this._historyStore) this._historyStore.removeArtifact(artifactId);
      }
      this._bump(sessionId);
      return { title, currentId: session.currentId };
    });
    this._syncWatchers();
    return {
      ok: true, removed: true, title: result.title, currentId: result.currentId,
      siteDataNote: '已从案台移除并撤销访问；浏览器内该 origin 的站点数据（localStorage/IndexedDB）没有被清理。',
    };
  }

  async select(sessionId, input) {
    this._requireWritable();
    this._assertIntentReady();
    this._requireDomain();
    return this._run(async () => {
      this._requireDomain();
      const old = this._sessions.get(sessionId);
      if (!old || !old.currentId) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '当前会话没有已呈报的成果');
      const session = structuredClone(old);
      const artifact = session.artifacts[session.currentId];
      if (!artifact) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '当前会话没有已呈报的成果');
      if (input.artifactId !== artifact.id) throw new WorkbenchError(ERROR_CODES.TARGET_NOT_CURRENT, '只能指认当前成果');
      if (!this._availability(sessionId, artifact.id).available) throw new WorkbenchError(ERROR_CODES.TARGET_NOT_CURRENT, '当前成果不可用，无法指认');
      // 只允许对画面实际停留的修订指认；artifact.revision 可能已先行更新为尚未应用的摘要。
      if (input.revision !== viewedRevisionOf(artifact)) {
        throw new WorkbenchError(ERROR_CODES.STALE_REVISION, '修订已过期，请重新指认');
      }
      const target = makeTarget({
        receipt: newReceipt(this._randomHex), artifactId: artifact.id, revision: input.revision,
        kind: input.kind, selector: input.selector, tag: input.tag, label: input.label, excerpt: input.excerpt,
      }, this._now());
      artifact.target = target;
      validateSessionRecord(session);
      await this._put('sessions', sessionId, session);
      this._sessions.set(sessionId, session);
      this._bump(sessionId);
      return { ok: true, target: publicTarget(target), citation: buildM2Citation(target, artifact) };
    });
  }

  async markInserted(sessionId, receipt) {
    this._requireWritable();
    this._assertIntentReady();
    this._requireDomain();
    return this._run(async () => {
      this._requireDomain();
      const old = this._sessions.get(sessionId);
      const artifact = old?.currentId ? old.artifacts[old.currentId] : null;
      if (!old || !artifact) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '当前会话没有已呈报的成果');
      if (!isValidReceipt(receipt) || !artifact.target || artifact.target.receipt !== receipt || artifact.target.stale
        || artifact.target.revision !== viewedRevisionOf(artifact)
        || !this._availability(sessionId, artifact.id).available) {
        throw new WorkbenchError(ERROR_CODES.TARGET_NOT_CURRENT, '回执不是当前有效选区或已过期');
      }
      const session = structuredClone(old);
      session.artifacts[session.currentId].target.insertedAt = this._now();
      await this._put('sessions', sessionId, session);
      this._sessions.set(sessionId, session);
      this._bump(sessionId);
      return { ok: true, target: publicTarget(session.artifacts[session.currentId].target) };
    });
  }

  async clearTarget(sessionId, receipt) {
    this._requireWritable();
    this._assertIntentReady();
    this._requireDomain();
    return this._run(async () => {
      this._requireDomain();
      const old = this._sessions.get(sessionId);
      if (!old) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '当前会话没有已呈报的成果');
      const session = structuredClone(old);
      const artifact = session.currentId ? session.artifacts[session.currentId] : null;
      if (receipt != null) {
        if (!artifact || !artifact.target || artifact.target.receipt !== receipt) throw new WorkbenchError(ERROR_CODES.TARGET_NOT_CURRENT, '回执不是当前选区');
      }
      if (artifact && artifact.target) {
        artifact.target = null;
        await this._put('sessions', sessionId, session);
        this._sessions.set(sessionId, session);
        this._bump(sessionId);
      }
      return { ok: true };
    });
  }

  async ackOpen(sessionId, seqValue) {
    this._requireWritable();
    this._assertIntentReady();
    this._requireDomain();
    const n = Number(seqValue);
    if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) return { ok: true, ackedOpenSeq: this._sessions.get(sessionId)?.ackedOpenSeq || 0 };
    await this._run(async () => {
      this._requireDomain();
      const old = this._sessions.get(sessionId);
      if (!old || n > old.openSeq || n <= old.ackedOpenSeq) return;
      const session = structuredClone(old);
      session.ackedOpenSeq = n;
      await this._put('sessions', sessionId, session);
      this._sessions.set(sessionId, session);
      this._bump(sessionId);
    });
    return { ok: true, ackedOpenSeq: this._sessions.get(sessionId)?.ackedOpenSeq || 0 };
  }

  async markApplied(sessionId, artifactId, revision) {
    this._requireWritable();
    this._assertIntentReady();
    this._requireDomain();
    return this._run(async () => {
      this._requireDomain();
      const old = this._sessions.get(sessionId);
      if (!old || !old.currentId) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '当前会话没有已呈报的成果');
      const artifact = old.artifacts[old.currentId];
      if (artifactId !== old.currentId) throw new WorkbenchError(ERROR_CODES.TARGET_NOT_CURRENT, '该成果不是当前成果');
      if (revision !== artifact.revision) throw new WorkbenchError(ERROR_CODES.STALE_REVISION, '修订已过期，忽略 applied 回报');
      if (artifactId !== artifact.id) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '未知成果');
      const session = structuredClone(old);
      const target = session.artifacts[old.currentId];
      target.viewedRevision = revision;
      if (target.target && !target.target.stale && target.target.revision !== revision) {
        // 新修订已经成为画面；旧画面上的指认此刻起真正失效。
        target.target.stale = true;
        target.target.staleReason = 'revision-changed';
      }
      validateSessionRecord(session);
      await this._put('sessions', sessionId, session);
      this._sessions.set(sessionId, session);
      const rt = this._ensureRuntime(sessionId);
      rt.status = 'ready'; rt.error = null;
      if (rt.timing.appliedAt === null) {
        rt.timing.appliedAt = this._now();
        if (rt.timing.firstSignalAt !== null) rt.timing.lastLatencyMs = rt.timing.appliedAt - rt.timing.firstSignalAt;
      } else if (rt.timing.appliedAt !== this._now()) {
        // 已是同一轮：幂等；不同修订的 applied 仅在上面的 revision 校验通过后才可能到达。
        rt.timing.appliedAt = this._now();
        if (rt.timing.firstSignalAt !== null) rt.timing.lastLatencyMs = rt.timing.appliedAt - rt.timing.firstSignalAt;
      }
      this._bump(sessionId);
      return { ok: true, artifactId, viewedRevision: revision };
    });
  }

  // ———————————————————— M6a 写回 / 撤销 ————————————————————

  /** 读一次入口（bytes + mode），供写回前后复检与凭据捕获复用。 */
  _readEntryForWriteback(pathReal, entryName) {
    let st;
    try { st = statSync(pathReal); } catch (err) { throw new WorkbenchError(M2_HOST_CODES.READ_FAILED, '读取入口权限失败：' + this._sanitizeFsError(err)); }
    if (!st.isFile() || st.size === 0) throw new WorkbenchError(M2_HOST_CODES.INVALID_PATH, '入口不是非空普通文件');
    let bytes;
    try { bytes = readFileSync(pathReal); } catch (err) { throw new WorkbenchError(M2_HOST_CODES.READ_FAILED, '读取入口失败：' + this._sanitizeFsError(err)); }
    return { bytes, mode: st.mode & 0o7777, entryName };
  }

  /**
   * best-effort 回滚：把入口恢复为指定字节，并校验入口字节与目录修订是否回到 expectedRevision。
   * 任一步失败都返回 false（不抛错），由调用方决定是否标记为「补偿失败」。
   */
  async _restoreEntryBestEffort(pathReal, entryName, bytes, mode, expectedRevision) {
    try { atomicReplaceEntry(pathReal, bytes, mode); }
    catch { return false; }
    try {
      const entry = this._readEntryForWriteback(pathReal, entryName);
      if (!entry.bytes.equals(bytes)) return false;
      const measured = await this._measureRevisionAsync(pathReal);
      return measured.state === 'ok' && measured.revision === expectedRevision;
    } catch { return false; }
  }

  /**
   * 精确写回当前成果入口：只改入口字节，不修改引用资源。
   * 拒绝路径不改文件、不落凭据、不动共享 workbench（版本线/凭据）；
   * 所有 workbench 变更都在写成功之后、在 structuredClone 上暂存，持久化成功后才注入内存。
   */
  async applyWriteback(sessionId, artifactId, input) {
    this._requireDomain();
    if (this._mode === 'v2') {
      this._requireWritable();
      this._assertIntentReady();
      return this._run(async () => this._applyWritebackV2(sessionId, artifactId, input));
    }
    return this._run(async () => {
      this._requireDomain();
      const old = this._sessions.get(sessionId);
      if (!old || !old.currentId) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '当前会话没有已呈报的成果');
      if (artifactId !== old.currentId) throw new WorkbenchError(ERROR_CODES.TARGET_NOT_CURRENT, '只能对当前成果写回');
      const session = structuredClone(old);
      const artifact = session.artifacts[artifactId];
      if (!artifact) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '未知成果');
      const baseRevision = input && input.baseRevision;
      if (typeof baseRevision !== 'string' || !isValidRevisionId(baseRevision)) {
        throw new WorkbenchError(WRITEBACK_CODES.BASE_STALE, '缺少或非法的 baseRevision');
      }
      const noteId = input && input.noteId;
      if (typeof noteId !== 'string' || noteId.length === 0 || noteId.length > 128) {
        throw new WorkbenchError(ERROR_CODES.INVALID_ARGUMENT, '缺少或非法的 noteId（1..128 字符）');
      }
      let edits;
      try { edits = normalizeWritebackEdits(input && input.edits).edits; }
      catch (err) { throw new WorkbenchError(err.code || WRITEBACK_CODES.INVALID_EDITS, err.message || 'edits 非法'); }
      if (artifact.revision !== baseRevision) throw new WorkbenchError(WRITEBACK_CODES.BASE_STALE, 'baseRevision 与当前成果修订不符');
      const { pathReal } = this._checkArtifact(session, artifact);
      let measured;
      try { measured = await this._measureRevisionAsync(pathReal); }
      catch (err) { throw new WorkbenchError(M2_HOST_CODES.READ_FAILED, '读取成果目录失败：' + this._sanitizeFsError(err)); }
      measured = this._requireCompleteMeasurement(measured, '写回前测量');
      if (measured.revision !== baseRevision) throw new WorkbenchError(WRITEBACK_CODES.BASE_STALE, '成果文件已变化，baseRevision 过期');
      const entryName = artifact.entryName;
      const entry = measured.files.find((f) => f.rel === entryName) || null;
      if (!entry) throw new WorkbenchError(WRITEBACK_CODES.IO, '未找到入口文件');
      const beforeBytes = entry.content;
      if (!Buffer.isBuffer(beforeBytes) || beforeBytes.length === 0 || beforeBytes.length > WRITEBACK_LIMITS.maxEntryBytes) {
        throw new WorkbenchError(WRITEBACK_CODES.INVALID_EDITS, '入口文件超过写回上限');
      }
      try { encodeUtf8Strict(beforeBytes); }
      catch (err) { throw new WorkbenchError(err.code || WRITEBACK_CODES.UNSUPPORTED_ENCODING, err.message || '入口内容不是合法 UTF-8'); }
      let newText;
      try { newText = applyTextEdits(beforeBytes.toString('utf8'), edits); }
      catch (err) { throw new WorkbenchError(err.code || WRITEBACK_CODES.INVALID_EDITS, err.message || '编辑应用失败'); }
      const newBytes = Buffer.from(newText, 'utf8');

      const now = this._now();
      const previousRevision = artifact.revision;
      const previousEntryName = artifact.entryName;
      const previousAt = artifact.revisionChangedAt;

      // 写前二次复检：base 仍未变才允许写。
      let recheck;
      try { recheck = await this._measureRevisionAsync(pathReal); }
      catch (err) { throw new WorkbenchError(M2_HOST_CODES.READ_FAILED, '写回前复检失败：' + this._sanitizeFsError(err)); }
      recheck = this._requireCompleteMeasurement(recheck, '写回前复检');
      if (recheck.revision !== baseRevision) throw new WorkbenchError(WRITEBACK_CODES.BASE_STALE, '写回前成果文件再次变化，拒绝写入');

      // 复检后、写入前再读一次入口，逐字节比对 beforeBytes，缩小 TOCTOU 窗口。
      const entryRead = this._readEntryForWriteback(pathReal, entryName);
      if (!entryRead.bytes.equals(beforeBytes)) throw new WorkbenchError(WRITEBACK_CODES.BASE_STALE, '写回前入口字节与快照不符，拒绝写入');
      try { atomicReplaceEntry(pathReal, newBytes, entryRead.mode); }
      catch (err) { throw new WorkbenchError(WRITEBACK_CODES.IO, '写回失败：' + this._sanitizeFsError(err)); }

      let newMeasured;
      try { newMeasured = await this._measureRevisionAsync(pathReal); }
      catch (err) { throw new WorkbenchError(WRITEBACK_CODES.IO, '写回后读取失败：' + this._sanitizeFsError(err)); }
      newMeasured = this._requireCompleteMeasurement(newMeasured, '写回后测量');
      this._rememberWatchExts(artifactId, newMeasured);
      const newRevision = newMeasured.revision;
      const newEntry = newMeasured.files.find((f) => f.rel === entryName) || null;
      if (!newEntry || !newEntry.content.equals(newBytes)) throw new WorkbenchError(WRITEBACK_CODES.IO, '写回后入口字节与预期不符');
      if (newRevision === baseRevision) throw new WorkbenchError(WRITEBACK_CODES.INVALID_EDITS, '写回未产生修订变化');

      artifact.revision = newRevision;
      artifact.revisionChangedAt = now;

      // 写成功之后才改 workbench：在克隆上暂存，持久化成功后再注入内存；失败不改共享 wb。
      const wbOriginal = this._workbenches.get(artifactId);
      const wb = wbOriginal ? structuredClone(wbOriginal) : null;
      if (wb && this._updateHistoryAndVersions(wb, {
        previousRevision, previousEntryName, previousAt, revision: newRevision, entryName, files: newMeasured.files, now,
      })) { /* 版本线变更在克隆上暂存 */ }
      if (wb && this._commitWorkbenchPending(wb, now)) { /* pending 立即提交 */ }

      const writeback = {
        id: 'wbk-' + randomBytes(12).toString('hex'),
        noteId,
        status: 'applied',
        fromRevision: baseRevision,
        toRevision: newRevision,
        createdAt: new Date(now).toISOString(),
        undoneAt: null,
        entryName,
        mode: entryRead.mode,
        beforeBytes: beforeBytes.toString('base64'),
      };
      if (wb) { wb.writeback = { schemaVersion: 1, last: writeback }; }

      validateSessionRecord(session);
      if (wb) validateWorkbenchRecord(wb);

      // 持久化阶段（入口已原子替换成功）：任一 _put 失败触发 best-effort 回滚，使磁盘回到写前一致状态。
      let wbPut = false;
      try {
        if (wb) { await this._put('workbenches', artifactId, wb); wbPut = true; }
        await this._put('sessions', sessionId, session);
      } catch (persistErr) {
        const entryRestored = await this._restoreEntryBestEffort(pathReal, entryName, beforeBytes, entryRead.mode, baseRevision);
        let wbRestored = !wbPut;
        if (wbPut && wb) {
          try { await this._put('workbenches', artifactId, structuredClone(wbOriginal)); wbRestored = true; }
          catch { wbRestored = false; }
        }
        if (entryRestored && wbRestored) throw persistErr;
        const why = [];
        if (!entryRestored) why.push('入口未能恢复到写前字节/修订');
        if (!wbRestored) why.push('workbenches 未能写回原值');
        throw new WorkbenchError(
          persistErr.code || M2_HOST_CODES.STORAGE_WRITE,
          '写回入口已变更但补偿失败：' + why.join('；') + '（原始错误：' + (persistErr.message || httpSafeMessage(persistErr)) + '）',
        );
      }

      this._sessions.set(sessionId, session);
      if (wb) this._workbenches.set(artifactId, wb);
      this._setAvailability(sessionId, artifactId, true, null, null);
      const rt = this._ensureRuntime(sessionId);
      rt.status = 'updating'; rt.error = null;
      if (session.currentId === artifactId) rt.timing.stableAt = now;
      this._bump(sessionId);
      this._syncWatchers();
      return { ok: true, artifactId, revision: newRevision, writeback: publicWriteback(wb ? wb.writeback : null) };
    });
  }

  /** 撤销最近一次成功的写回：恢复 before 字节；只改入口文件，不修改引用资源。 */
  async undoWriteback(sessionId, artifactId, input) {
    this._requireDomain();
    if (this._mode === 'v2') {
      this._requireWritable();
      this._assertIntentReady();
      return this._run(async () => this._undoWritebackV2(sessionId, artifactId, input));
    }
    return this._run(async () => {
      this._requireDomain();
      const old = this._sessions.get(sessionId);
      if (!old || !old.currentId) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '当前会话没有已呈报的成果');
      if (artifactId !== old.currentId) throw new WorkbenchError(ERROR_CODES.TARGET_NOT_CURRENT, '只能撤销当前成果的写回');
      const session = structuredClone(old);
      const artifact = session.artifacts[artifactId];
      if (!artifact) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '未知成果');
      const wbOriginal = this._workbenches.get(artifactId);
      const last = wbOriginal && wbOriginal.writeback && wbOriginal.writeback.last ? wbOriginal.writeback.last : null;
      if (!last || last.status !== 'applied') throw new WorkbenchError(WRITEBACK_CODES.NO_UNDO, '没有可撤销的写回');
      const writebackId = input && input.writebackId;
      if (typeof writebackId !== 'string' || !isValidWritebackId(writebackId)) {
        throw new WorkbenchError(WRITEBACK_CODES.NO_UNDO, '缺少或非法的 writebackId');
      }
      if (last.id !== writebackId) throw new WorkbenchError(WRITEBACK_CODES.NO_UNDO, 'writebackId 不匹配当前写回');
      if (artifact.revision !== last.toRevision) throw new WorkbenchError(WRITEBACK_CODES.CONFLICT, '成果已变化，无法撤销');
      const { pathReal } = this._checkArtifact(session, artifact);
      let measured;
      try { measured = await this._measureRevisionAsync(pathReal); }
      catch (err) { throw new WorkbenchError(M2_HOST_CODES.READ_FAILED, '读取成果目录失败：' + this._sanitizeFsError(err)); }
      measured = this._requireCompleteMeasurement(measured, '撤销前测量');
      if (measured.revision !== last.toRevision) throw new WorkbenchError(WRITEBACK_CODES.CONFLICT, '成果文件已变化，撤销中止');
      if (typeof last.beforeBytes !== 'string' || last.beforeBytes === '') {
        throw new WorkbenchError(WRITEBACK_CODES.BASE_SNAPSHOT_MISSING, '写回前快照缺失，无法撤销');
      }
      const beforeBytes = Buffer.from(last.beforeBytes, 'base64');
      // 撤销前二次复检：仍为 toRevision 才允许回写。
      let recheck;
      try { recheck = await this._measureRevisionAsync(pathReal); }
      catch (err) { throw new WorkbenchError(M2_HOST_CODES.READ_FAILED, '撤销前复检失败：' + this._sanitizeFsError(err)); }
      recheck = this._requireCompleteMeasurement(recheck, '撤销前复检');
      if (recheck.revision !== last.toRevision) throw new WorkbenchError(WRITEBACK_CODES.CONFLICT, '撤销前成果文件再次变化，拒绝撤销');

      // 复检后、回写前再读一次入口，逐字节比对 toRevision 快照，缩小 TOCTOU 窗口。
      const toRevisionEntry = recheck.files.find((f) => f.rel === last.entryName) || null;
      const entryRead = this._readEntryForWriteback(pathReal, last.entryName);
      if (!toRevisionEntry || !entryRead.bytes.equals(toRevisionEntry.content)) {
        throw new WorkbenchError(WRITEBACK_CODES.CONFLICT, '撤销前入口字节与 toRevision 快照不符，拒绝撤销');
      }
      try { atomicReplaceEntry(pathReal, beforeBytes, entryRead.mode); }
      catch (err) { throw new WorkbenchError(WRITEBACK_CODES.IO, '撤销写回失败：' + this._sanitizeFsError(err)); }

      let undoMeasured;
      try { undoMeasured = await this._measureRevisionAsync(pathReal); }
      catch (err) { throw new WorkbenchError(WRITEBACK_CODES.IO, '撤销后读取失败：' + this._sanitizeFsError(err)); }
      undoMeasured = this._requireCompleteMeasurement(undoMeasured, '撤销后测量');
      this._rememberWatchExts(artifactId, undoMeasured);
      if (undoMeasured.revision !== last.fromRevision) throw new WorkbenchError(WRITEBACK_CODES.CONFLICT, '撤销后修订与写回前不一致');

      const now = this._now();
      const previousRevision = artifact.revision;
      const previousEntryName = artifact.entryName;
      const previousAt = artifact.revisionChangedAt;
      artifact.revision = last.fromRevision;
      artifact.revisionChangedAt = now;

      const wb = wbOriginal ? structuredClone(wbOriginal) : null;
      if (wb && this._updateHistoryAndVersions(wb, {
        previousRevision, previousEntryName, previousAt, revision: last.fromRevision, entryName: last.entryName, files: undoMeasured.files, now,
      })) { /* 版本线变更在克隆上暂存 */ }
      if (wb && this._commitWorkbenchPending(wb, now)) { /* pending 立即提交 */ }
      if (wb) { wb.writeback = { schemaVersion: 1, last: { ...last, status: 'undone', undoneAt: new Date(now).toISOString() } }; }

      validateSessionRecord(session);
      if (wb) validateWorkbenchRecord(wb);

      // 持久化阶段（入口已恢复成功）：任一 _put 失败触发 best-effort 回滚，把入口恢复到 toRevision 内容。
      const toRevisionBytes = toRevisionEntry.content;
      let wbPut = false;
      try {
        if (wb) { await this._put('workbenches', artifactId, wb); wbPut = true; }
        await this._put('sessions', sessionId, session);
      } catch (persistErr) {
        const entryRestored = await this._restoreEntryBestEffort(pathReal, last.entryName, toRevisionBytes, entryRead.mode, last.toRevision);
        let wbRestored = !wbPut;
        if (wbPut && wb) {
          try { await this._put('workbenches', artifactId, structuredClone(wbOriginal)); wbRestored = true; }
          catch { wbRestored = false; }
        }
        if (entryRestored && wbRestored) throw persistErr;
        const why = [];
        if (!entryRestored) why.push('入口未能恢复到 toRevision 字节/修订');
        if (!wbRestored) why.push('workbenches 未能写回原值');
        throw new WorkbenchError(
          persistErr.code || M2_HOST_CODES.STORAGE_WRITE,
          '撤销入口已变更但补偿失败：' + why.join('；') + '（原始错误：' + (persistErr.message || httpSafeMessage(persistErr)) + '）',
        );
      }

      this._sessions.set(sessionId, session);
      if (wb) this._workbenches.set(artifactId, wb);
      this._setAvailability(sessionId, artifactId, true, null, null);
      const rt = this._ensureRuntime(sessionId);
      rt.status = 'updating'; rt.error = null;
      if (session.currentId === artifactId) rt.timing.stableAt = now;
      this._bump(sessionId);
      this._syncWatchers();
      return { ok: true, artifactId, revision: last.fromRevision, writeback: publicWriteback(wb ? wb.writeback : null) };
    });
  }

  async _applyWritebackV2(sessionId, artifactId, input) {
    this._requireDomain();
    const old = this._sessions.get(sessionId);
    if (!old || !old.currentId) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '当前会话没有已呈报的成果');
    if (artifactId !== old.currentId) throw new WorkbenchError(ERROR_CODES.TARGET_NOT_CURRENT, '只能对当前成果写回');
    const session = structuredClone(old);
    const artifact = session.artifacts[artifactId];
    if (!artifact) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '未知成果');
    const baseRevision = input && input.baseRevision;
    if (typeof baseRevision !== 'string' || !isValidRevisionId(baseRevision)) throw new WorkbenchError(WRITEBACK_CODES.BASE_STALE, '缺少或非法的 baseRevision');
    const noteId = input && input.noteId;
    if (typeof noteId !== 'string' || noteId.length === 0 || noteId.length > 128) throw new WorkbenchError(ERROR_CODES.INVALID_ARGUMENT, '缺少或非法的 noteId（1..128 字符）');
    let edits;
    try { edits = normalizeWritebackEdits(input && input.edits).edits; }
    catch (err) { throw new WorkbenchError(err.code || WRITEBACK_CODES.INVALID_EDITS, err.message || 'edits 非法'); }
    if (artifact.revision !== baseRevision) throw new WorkbenchError(WRITEBACK_CODES.BASE_STALE, 'baseRevision 与当前成果修订不符');
    const { pathReal } = this._checkArtifact(session, artifact);
    let measured;
    try { measured = await this._measureRevisionAsync(pathReal); }
    catch (err) { throw new WorkbenchError(M2_HOST_CODES.READ_FAILED, '读取成果目录失败：' + this._sanitizeFsError(err)); }
    measured = this._requireCompleteMeasurement(measured, '写回前测量');
    if (measured.revision !== baseRevision) throw new WorkbenchError(WRITEBACK_CODES.BASE_STALE, '成果文件已变化，baseRevision 过期');
    const entryName = artifact.entryName;
    const entry = measured.files.find((f) => f.rel === entryName) || null;
    if (!entry) throw new WorkbenchError(WRITEBACK_CODES.IO, '未找到入口文件');
    const beforeBytes = entry.content;
    if (!Buffer.isBuffer(beforeBytes) || beforeBytes.length === 0 || beforeBytes.length > WRITEBACK_LIMITS.maxEntryBytes) throw new WorkbenchError(WRITEBACK_CODES.INVALID_EDITS, '入口文件超过写回上限');
    try { encodeUtf8Strict(beforeBytes); } catch (err) { throw new WorkbenchError(err.code || WRITEBACK_CODES.UNSUPPORTED_ENCODING, err.message || '入口内容不是合法 UTF-8'); }
    let newText;
    try { newText = applyTextEdits(beforeBytes.toString('utf8'), edits); }
    catch (err) { throw new WorkbenchError(err.code || WRITEBACK_CODES.INVALID_EDITS, err.message || '编辑应用失败'); }
    const newBytes = Buffer.from(newText, 'utf8');
    const now = this._now();
    const refBefore = this._cas.ensure(beforeBytes, this._hooks);
    const refAfter = this._cas.ensure(newBytes, this._hooks);

    let recheck;
    try { recheck = await this._measureRevisionAsync(pathReal); }
    catch (err) { throw new WorkbenchError(M2_HOST_CODES.READ_FAILED, '写回前复检失败：' + this._sanitizeFsError(err)); }
    recheck = this._requireCompleteMeasurement(recheck, '写回前复检');
    if (recheck.revision !== baseRevision) throw new WorkbenchError(WRITEBACK_CODES.BASE_STALE, '写回前成果文件再次变化，拒绝写入');
    const entryRead = this._readEntryForWriteback(pathReal, entryName);
    if (!entryRead.bytes.equals(beforeBytes)) throw new WorkbenchError(WRITEBACK_CODES.BASE_STALE, '写回前入口字节与快照不符，拒绝写入');

    // 先在同目录准备临时入口（未引用文件不进入修订），用真实测量预测替换后的修订。
    let tmp = null; let predicted = null;
    try {
      tmp = this._writeTempEntry(pathReal, entryName, newBytes, entryRead.mode);
      let tmpMeasured;
      try { tmpMeasured = await this._measureRevisionAsync(tmp); }
      catch { tmpMeasured = null; }
      if (!tmpMeasured || tmpMeasured.state !== 'ok') throw new WorkbenchError(WRITEBACK_CODES.IO, '无法预测写回后的修订');
      predicted = this._predictRevision(tmpMeasured, entryName, newBytes);
      if (!predicted) throw new WorkbenchError(WRITEBACK_CODES.IO, '无法预测写回后的修订');
    } catch (err) {
      if (tmp) { try { rmSync(tmp, { force: true }); } catch { /* ignore */ } }
      if (err instanceof WorkbenchError) throw err;
      throw new WorkbenchError(WRITEBACK_CODES.IO, '写回准备失败：' + this._sanitizeFsError(err));
    }

    const opId = newOpId();
    const intent = {
      schemaVersion: 1, kind: 'writeback', opId, artifactId, sessionId, entryName,
      baseRevision, fromRevision: baseRevision, toRevision: predicted,
      before: refBefore, expectedAfter: refAfter, mode: entryRead.mode,
      createdAt: new Date(now).toISOString(), state: 'prepared', noteId,
    };
    this._assertIntentReady();
    writeIntent(this._journalDir, intent);
    let renamed = false;
    try {
      // 记录 intent 后、rename 前再做一次最终复检。
      let finalRecheck;
      try { finalRecheck = await this._measureRevisionAsync(pathReal); }
      catch (err) { throw new WorkbenchError(M2_HOST_CODES.READ_FAILED, '写回前最终复检失败：' + this._sanitizeFsError(err)); }
      finalRecheck = this._requireCompleteMeasurement(finalRecheck, '写回前最终复检');
      const finalRead = this._readEntryForWriteback(pathReal, entryName);
      if (finalRecheck.revision !== baseRevision || !finalRead.bytes.equals(beforeBytes)) {
        throw new WorkbenchError(WRITEBACK_CODES.BASE_STALE, '写回前入口再次变化，已中止并清理 intent');
      }
      hookCall(this._hooks, 'writebackBeforeRename', { opId, artifactId, entryName, fromRevision: baseRevision, toRevision: predicted });
      try { renameSync(tmp, pathReal); } catch (err) { throw new WorkbenchError(WRITEBACK_CODES.IO, '写回失败：' + this._sanitizeFsError(err)); }
      renamed = true;
      try { fsyncDirSync(dirname(pathReal)); } catch { /* 目录 fsync 不支持时忽略 */ }
      hookCall(this._hooks, 'writebackAfterRename', { opId, artifactId, entryName, fromRevision: baseRevision, toRevision: predicted });
    } catch (err) {
      if (!renamed) {
        try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
        try { removeIntent(this._journalDir, opId); } catch { /* ignore */ }
      }
      throw err;
    }

    let newMeasured;
    try { newMeasured = await this._measureRevisionAsync(pathReal); }
    catch (err) { throw new WorkbenchError(WRITEBACK_CODES.IO, '写回后读取失败：' + this._sanitizeFsError(err)); }
    newMeasured = this._requireCompleteMeasurement(newMeasured, '写回后测量');
    this._rememberWatchExts(artifactId, newMeasured);
    const newRevision = newMeasured.revision;
    const newEntry = newMeasured.files.find((f) => f.rel === entryName) || null;
    if (!newEntry || !newEntry.content.equals(newBytes)) throw new WorkbenchError(WRITEBACK_CODES.IO, '写回后入口字节与预期不符');
    if (newRevision === baseRevision) throw new WorkbenchError(WRITEBACK_CODES.INVALID_EDITS, '写回未产生修订变化');
    intent.toRevision = newRevision;
    intent.state = 'replaced';
    writeIntent(this._journalDir, intent);
    await this._applyV2Metadata(intent, newMeasured, now);
    removeIntent(this._journalDir, opId);
    this._pendingIntentCount = 0; this._intentBlock = null;

    this._setAvailability(sessionId, artifactId, true, null, null);
    const rt = this._ensureRuntime(sessionId);
    rt.status = 'updating'; rt.error = null;
    if (session.currentId === artifactId) rt.timing.stableAt = now;
    this._bump(sessionId);
    this._syncWatchers();
    const wb = this._workbenches.get(artifactId);
    return { ok: true, artifactId, revision: newRevision, writeback: publicWriteback(wb ? wb.writeback : null) };
  }

  async _undoWritebackV2(sessionId, artifactId, input) {
    this._requireDomain();
    const old = this._sessions.get(sessionId);
    if (!old || !old.currentId) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '当前会话没有已呈报的成果');
    if (artifactId !== old.currentId) throw new WorkbenchError(ERROR_CODES.TARGET_NOT_CURRENT, '只能撤销当前成果的写回');
    const session = structuredClone(old);
    const artifact = session.artifacts[artifactId];
    if (!artifact) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '未知成果');
    const wbOriginal = this._workbenches.get(artifactId);
    const last = wbOriginal && wbOriginal.writeback && wbOriginal.writeback.last ? wbOriginal.writeback.last : null;
    if (!last || last.status !== 'applied') throw new WorkbenchError(WRITEBACK_CODES.NO_UNDO, '没有可撤销的写回');
    const writebackId = input && input.writebackId;
    if (typeof writebackId !== 'string' || !isValidWritebackId(writebackId)) throw new WorkbenchError(WRITEBACK_CODES.NO_UNDO, '缺少或非法的 writebackId');
    if (last.id !== writebackId) throw new WorkbenchError(WRITEBACK_CODES.NO_UNDO, 'writebackId 不匹配当前写回');
    if (artifact.revision !== last.toRevision) throw new WorkbenchError(WRITEBACK_CODES.CONFLICT, '成果已变化，无法撤销');
    const { pathReal } = this._checkArtifact(session, artifact);
    let measured;
    try { measured = await this._measureRevisionAsync(pathReal); }
    catch (err) { throw new WorkbenchError(M2_HOST_CODES.READ_FAILED, '读取成果目录失败：' + this._sanitizeFsError(err)); }
    measured = this._requireCompleteMeasurement(measured, '撤销前测量');
    if (measured.revision !== last.toRevision) throw new WorkbenchError(WRITEBACK_CODES.CONFLICT, '成果文件已变化，撤销中止');
    if (!last.before || !isValidBlobRef(last.before)) throw new WorkbenchError(WRITEBACK_CODES.BASE_SNAPSHOT_MISSING, '写回前快照缺失，无法撤销');
    const beforeBlob = this._cas.get(last.before);
    if (!beforeBlob.ok) throw new WorkbenchError(WRITEBACK_CODES.BASE_SNAPSHOT_MISSING, '写回前快照缺失或损坏，无法撤销');
    const restoreBytes = beforeBlob.bytes;
    const entryName = last.entryName;
    const entryRead = this._readEntryForWriteback(pathReal, entryName);
    const currentEntry = measured.files.find((f) => f.rel === entryName) || null;
    if (!currentEntry || !entryRead.bytes.equals(currentEntry.content)) throw new WorkbenchError(WRITEBACK_CODES.CONFLICT, '撤销前入口字节与 toRevision 快照不符，拒绝撤销');
    const refCurrent = this._cas.ensure(entryRead.bytes, this._hooks);
    const refRestore = this._cas.ensure(restoreBytes, this._hooks);

    let tmp = null; let predicted = null;
    try {
      tmp = this._writeTempEntry(pathReal, entryName, restoreBytes, entryRead.mode);
      let tmpMeasured;
      try { tmpMeasured = await this._measureRevisionAsync(tmp); }
      catch { tmpMeasured = null; }
      if (!tmpMeasured || tmpMeasured.state !== 'ok') throw new WorkbenchError(WRITEBACK_CODES.IO, '无法预测撤销后的修订');
      predicted = this._predictRevision(tmpMeasured, entryName, restoreBytes);
      if (!predicted) throw new WorkbenchError(WRITEBACK_CODES.IO, '无法预测撤销后的修订');
      if (predicted !== last.fromRevision) throw new WorkbenchError(WRITEBACK_CODES.CONFLICT, '撤销后修订与写回前不一致');
    } catch (err) {
      if (tmp) { try { rmSync(tmp, { force: true }); } catch { /* ignore */ } }
      if (err instanceof WorkbenchError) throw err;
      throw new WorkbenchError(WRITEBACK_CODES.IO, '撤销准备失败：' + this._sanitizeFsError(err));
    }

    const now = this._now();
    const opId = newOpId();
    const intent = {
      schemaVersion: 1, kind: 'undo', opId, artifactId, sessionId, entryName,
      baseRevision: last.toRevision, fromRevision: last.toRevision, toRevision: predicted,
      before: refCurrent, expectedAfter: refRestore, mode: entryRead.mode,
      createdAt: new Date(now).toISOString(), state: 'prepared', targetWritebackId: last.id,
    };
    this._assertIntentReady();
    writeIntent(this._journalDir, intent);
    let renamed = false;
    try {
      let finalRecheck;
      try { finalRecheck = await this._measureRevisionAsync(pathReal); }
      catch (err) { throw new WorkbenchError(M2_HOST_CODES.READ_FAILED, '撤销前最终复检失败：' + this._sanitizeFsError(err)); }
      finalRecheck = this._requireCompleteMeasurement(finalRecheck, '撤销前最终复检');
      const finalRead = this._readEntryForWriteback(pathReal, entryName);
      if (finalRecheck.revision !== last.toRevision || !finalRead.bytes.equals(entryRead.bytes)) {
        throw new WorkbenchError(WRITEBACK_CODES.CONFLICT, '撤销前入口再次变化，已中止并清理 intent');
      }
      hookCall(this._hooks, 'writebackBeforeRename', { opId, artifactId, entryName, fromRevision: last.toRevision, toRevision: predicted, undo: true });
      try { renameSync(tmp, pathReal); } catch (err) { throw new WorkbenchError(WRITEBACK_CODES.IO, '撤销写回失败：' + this._sanitizeFsError(err)); }
      renamed = true;
      try { fsyncDirSync(dirname(pathReal)); } catch { /* ignore */ }
      hookCall(this._hooks, 'writebackAfterRename', { opId, artifactId, entryName, fromRevision: last.toRevision, toRevision: predicted, undo: true });
    } catch (err) {
      if (!renamed) {
        try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
        try { removeIntent(this._journalDir, opId); } catch { /* ignore */ }
      }
      throw err;
    }

    let undoMeasured;
    try { undoMeasured = await this._measureRevisionAsync(pathReal); }
    catch (err) { throw new WorkbenchError(WRITEBACK_CODES.IO, '撤销后读取失败：' + this._sanitizeFsError(err)); }
    undoMeasured = this._requireCompleteMeasurement(undoMeasured, '撤销后测量');
    this._rememberWatchExts(artifactId, undoMeasured);
    if (undoMeasured.revision !== last.fromRevision) throw new WorkbenchError(WRITEBACK_CODES.CONFLICT, '撤销后修订与写回前不一致');
    intent.toRevision = undoMeasured.revision;
    intent.state = 'replaced';
    writeIntent(this._journalDir, intent);
    await this._applyV2Metadata(intent, undoMeasured, now);
    removeIntent(this._journalDir, opId);
    this._pendingIntentCount = 0; this._intentBlock = null;

    this._setAvailability(sessionId, artifactId, true, null, null);
    const rt = this._ensureRuntime(sessionId);
    rt.status = 'updating'; rt.error = null;
    if (session.currentId === artifactId) rt.timing.stableAt = now;
    this._bump(sessionId);
    this._syncWatchers();
    const wb = this._workbenches.get(artifactId);
    return { ok: true, artifactId, revision: last.fromRevision, writeback: publicWriteback(wb ? wb.writeback : null) };
  }

  // ———————————————————— 监听与主动重算 ————————————————————

  _syncWatchers() {
    if (this._disposed || !this._domain) return;
    if (this._mode === 'v2' && !this._isWritable) { this._watchHub.sync(new Map()); return; }
    const desired = new Map();
    const add = (session, id) => {
      const artifact = session.artifacts[id];
      if (!artifact) return;
      if (!this._availability(session.sessionId, id).available) return;
      const key = `${session.sessionId}\u0000${id}`;
      const exts = this._watchExts.get(id);
      const filter = exts && exts.size
        ? { allowExtensions: new Set([...DEFAULT_ALLOW_EXTENSIONS, ...exts]) }
        : undefined;
      desired.set(key, {
        sessionId: session.sessionId, artifactId: id, root: dirname(artifact.path),
        ...(filter ? { filter } : {}),
      });
    };
    // 当前成果永远排在最前：再多的非当前成果也不能把当前画面的更新挤掉。
    for (const session of this._sessions.values()) {
      if (session.currentId) add(session, session.currentId);
    }
    for (const session of this._sessions.values()) {
      for (const id of session.order) if (id !== session.currentId) add(session, id);
    }
    // 被移除的成果/会话连同其待触发 timer 一起回收；hub 按 root 引用计数关闭空闲 watcher。
    const desiredKeys = new Set(desired.keys());
    for (const key of [...this._watchTimers.keys()]) {
      if (!desiredKeys.has(key)) { clearTimeout(this._watchTimers.get(key)); this._watchTimers.delete(key); }
    }
    this._watchHub.sync(desired);
  }

  /** 记录一件成果完整测量闭包中的扩展名；自动监听在默认 Web 资源集合之外也覆盖其真实依赖。 */
  _rememberWatchExts(artifactId, measured) {
    if (!artifactId || !measured || !Array.isArray(measured.files)) return;
    const exts = new Set();
    for (const file of measured.files) {
      const ext = extname(String(file && file.rel ? file.rel : '')).toLowerCase();
      if (ext && ext.length > 1) exts.add(ext);
    }
    this._watchExts.set(artifactId, exts);
  }

  _stopWatchers() {
    for (const timer of this._watchTimers.values()) clearTimeout(timer);
    this._watchTimers.clear();
  }

  _onWatchEvent(sessionId, artifactId) {
    const key = `${sessionId}\u0000${artifactId}`;
    const old = this._sessions.get(sessionId);
    if (!old || !old.artifacts[artifactId]) return;
    if (old.currentId === artifactId) {
      const rt = this._ensureRuntime(sessionId);
      if (rt.timing.appliedAt !== null) rt.timing = { firstSignalAt: null, stableAt: null, appliedAt: null, lastLatencyMs: null };
      if (rt.timing.firstSignalAt === null) rt.timing.firstSignalAt = this._now();
      rt.status = 'updating';
      this._bump(sessionId);
    }
    const previous = this._watchTimers.get(key);
    if (previous) clearTimeout(previous);
    const timer = setTimeout(() => {
      this._watchTimers.delete(key);
      this.refreshArtifact(sessionId, artifactId, { signal: true }).catch(() => { /* 结果在 state.host 可见 */ });
    }, this._debounceMs);
    this._watchTimers.set(key, timer);
    if (typeof timer.unref === 'function') timer.unref();
  }

  /** 重算一件成果摘要并落盘。供 watch、切换前后与测试用。 */
  async refreshArtifact(sessionId, artifactId, { signal = false } = {}) {
    this._requireWritable();
    this._assertIntentReady();
    if (!this._domain) return { changed: false, error: this._storage.error };
    const result = await this._run(async () => {
      if (!this._domain) return { changed: false, error: this._storage.error };
      const old = this._sessions.get(sessionId);
      if (!old || !old.artifacts[artifactId]) return { changed: false, error: null };
      const oldArt = old.artifacts[artifactId];
      const rt = this._ensureRuntime(sessionId);
      let revision;
      let measured = null;
      try {
        const { pathReal } = this._checkArtifact(old, oldArt);
        measured = this._requireCompleteMeasurement(
          await this._measureRevisionAsync(pathReal), '刷新成果',
        );
        this._rememberWatchExts(artifactId, measured);
        revision = measured.revision;
      } catch (err) {
        const msg = httpSafeMessage(err);
        this._setAvailability(sessionId, artifactId, false, msg, err.code || null);
        let marked = false;
        if (oldArt.target && !oldArt.target.stale) {
          const failed = structuredClone(old);
          const failedArtifact = failed.artifacts[artifactId];
          failedArtifact.target.stale = true; failedArtifact.target.staleReason = 'unavailable';
          validateSessionRecord(failed);
          await this._put('sessions', sessionId, failed);
          this._sessions.set(sessionId, failed);
          marked = true;
        }
        if (old.currentId === artifactId) { rt.status = 'error'; rt.error = msg; }
        this._bump(sessionId);
        return { changed: marked, error: msg, unavailable: true };
      }
      const session = structuredClone(old);
      const artifact = session.artifacts[artifactId];
      const changed = revision !== artifact.revision;
      const previousRevision = artifact.revision;
      const previousEntryName = artifact.entryName;
      const previousAt = artifact.revisionChangedAt;
      if (changed) {
        artifact.revision = revision;
        artifact.revisionChangedAt = this._now();
      }
      const wb = this._workbenches.get(artifactId);
      const historyDirty = this._updateHistoryAndVersions(wb, {
        previousRevision, previousEntryName, previousAt, revision, entryName: artifact.entryName,
        files: measured.files, now: this._now(),
      });
      if (historyDirty && wb) { validateWorkbenchRecord(wb); await this._put('workbenches', artifactId, wb); }
      if (!changed) {
        // 测量恢复成功且内容回到记录修订：解除“不可用”并恢复可用性（不改 revision）。
        this._setAvailability(sessionId, artifactId, true, null, null);
        let recoveredTarget = false;
        if (artifact.target && artifact.target.stale && artifact.target.staleReason === 'unavailable') {
          artifact.target.stale = false;
          artifact.target.staleReason = null;
          recoveredTarget = true;
          validateSessionRecord(session);
          await this._put('sessions', sessionId, session);
          this._sessions.set(sessionId, session);
        }
        if (old.currentId === artifactId) {
          rt.timing.stableAt = this._now();
          if (rt.status === 'updating') rt.status = 'ready';
          rt.error = null;
        }
        if (historyDirty || recoveredTarget) this._bump(sessionId);
        return { changed: false, error: null, revision };
      }
      // 发现新摘要时保留“正在查看旧修订”的指认；reportApplied 新修订后才失效。
      this._setAvailability(sessionId, artifactId, true, null, null);
      validateSessionRecord(session);
      await this._put('sessions', sessionId, session);
      this._sessions.set(sessionId, session);
      if (session.currentId === artifactId) {
        rt.timing.stableAt = this._now();
        rt.status = 'updating'; rt.error = null;
      }
      this._bump(sessionId);
      return { changed: true, error: null, revision };
    });
    if (signal && !result.error && result.revision) {
      const rt = this._runtime.get(sessionId);
      if (rt && this._sessions.get(sessionId)?.currentId === artifactId) rt.timing.stableAt = this._now();
    }
    // 不可用成果要撤下监听；成功测量后扩展名集合可能变化，也需重同步过滤条件。
    if (result.unavailable || result.revision) this._syncWatchers();
    return result;
  }

  // ———————————————————— Capability ————————————————————

  _revokeSessionCaps(sessionId) {
    for (const [token, info] of [...this._caps]) if (info.sessionId === sessionId) this._caps.delete(token);
    const rt = this._runtime.get(sessionId);
    if (rt) rt.cap = null;
  }

  _ensureCap(sessionId, artifact) {
    const rt = this._ensureRuntime(sessionId);
    if (rt.cap && rt.cap.artifactId === artifact.id) {
      const info = this._caps.get(rt.cap.token);
      if (info) return rt.cap.token;
    }
    this._revokeSessionCaps(sessionId);
    const token = randomBytes(24).toString('hex');
    this._caps.set(token, { sessionId, artifactId: artifact.id });
    rt.cap = { token, artifactId: artifact.id };
    return token;
  }

  /** 只读服务按 URL 路径里的 capability 取当前允许访问的成果；旧/换成果后立即失效。 */
  resolveCap(token) {
    if (typeof token !== 'string' || token.length < 16) return null;
    const info = this._caps.get(token);
    if (!info) return null;
    const session = this._sessions.get(info.sessionId);
    if (!session || session.currentId !== info.artifactId) return null;
    const artifact = session.artifacts[info.artifactId];
    if (!artifact) return null;
    if (!this._availability(info.sessionId, info.artifactId).available) return null;
    return { sessionId: info.sessionId, artifactId: info.artifactId, cwd: session.cwd, root: dirname(artifact.path), entryName: artifact.entryName, path: artifact.path };
  }

  // ———————————————————— 对外快照与工具上下文 ————————————————————

  _artifactSummary(session, artifact) {
    const av = this._availability(session.sessionId, artifact.id);
    return {
      id: artifact.id, type: artifact.type, adapterId: artifact.adapterId, viewerId: artifact.viewerId, layout: artifact.layout,
      title: artifact.title, entryName: artifact.entryName, revision: artifact.revision,
      viewedRevision: artifact.viewedRevision, revisionChangedAt: artifact.revisionChangedAt,
      current: session.currentId === artifact.id, hasUpdate: artifact.revision !== artifact.viewedRevision,
      history: publicHistory(this._historyOf(artifact.id)),
      versions: publicVersions(this._workbenches.get(artifact.id)?.versions),
      available: av.available, unavailableReason: av.available ? null : av.reason,
    };
  }

  state(sessionId) {
    const session = this._sessions.get(sessionId);
    const rt = this._runtime.get(sessionId);
    const storageUp = Boolean(this._domain) && this._storage.status !== 'error' && this._storage.status !== 'closed';
    let status = session ? (rt ? rt.status : 'idle') : 'idle';
    let error = session && rt ? rt.error : null;
    if (!storageUp) { status = 'error'; error = this._storage.error || '成果状态存储尚不可用'; }
    else if (!this._server.ok && this._server.error) { status = 'error'; error = this._server.error; }
    const watchStats = this._watchHub.stats();
    const base = {
      sessionId, artifacts: [], currentId: null, artifact: null, target: null, artifactUrl: null, contentUrl: null,
      openSeq: 0, ackedOpenSeq: 0, seq: rt?.seq || 0, status, error,
      writeback: { canUndo: false, last: null },
      historyPolicy: { ...this._historyPolicy },
      versionPolicy: publicVersionPolicy(this._versionPolicy),
      timing: rt?.timing ? { ...rt.timing } : null,
      host: {
        port: this.port,
        server: { ok: this._server.ok, error: this._server.error || null, code: this._server.code || null },
        storage: {
          ok: this._storage.ok, status: this._storage.status, error: this._storage.error || null,
          code: this._storage.code || null,
          canRepair: Boolean(this._storage.canRepair), repaired: Boolean(this._storage.repaired),
          readOnly: this._mode === 'v2' && !this._isWritable,
          lease: this._lease ? this._lease.getStatus() : { mode: 'writer', reason: 'legacy', writable: true, takeover: false },
          pendingWriteback: this._pendingIntentCount || 0,
          pendingIntents: this._pendingIntentCount || 0,
          writebackRecovery: this._intentBlock || null,
          migration: this._migrationDiagnostics(),
          gc: this._lastGc ? { ...this._lastGc } : null,
          corrupt: { history: this._historyCorrupt || 0 },
        },
        // R2-3：只暴露计数与脱敏错误，不含绝对路径/文件名；dirs 是实际 watcher 数，refs 是订阅的成果引用数。
        watchers: {
          active: watchStats.watchers, limit: watchStats.limit, dirs: watchStats.dirs, refs: watchStats.refs,
          artifacts: watchStats.artifacts,
          timers: watchStats.timers, events: watchStats.events, processed: watchStats.processed,
          deduped: watchStats.deduped, skipped: watchStats.skipped, fired: watchStats.fired,
          errors: watchStats.errors, failed: watchStats.failed, debounceMs: this._debounceMs,
          lastError: watchStats.lastError
            ? { type: watchStats.lastError.type || null, code: watchStats.lastError.code || null, at: watchStats.lastError.at || null }
            : null,
        },
        // R2-2：测量预算/耗时/跳过原因/缓存诊断（预算超限不抛到用户可读 error，见 accessibility 与 last）。
        measure: {
          budget: {
            maxFileBytes: this._measureBudget.maxFileBytes,
            maxTotalBytes: this._measureBudget.maxTotalBytes,
            maxFiles: this._measureBudget.maxFiles,
            chunkBytes: this._measureBudget.chunkBytes,
          },
          cache: this._measureCache.stats(),
          early: this._lastBudgetNotice ? { ...this._lastBudgetNotice } : null,
          last: this._lastMeasure
            ? {
                ...this._lastMeasure,
                // 诊断只展示文件名与原因，不回显目录层级/绝对路径。
                skipped: this._lastMeasure.skipped.map((s) => ({ rel: basename(String(s.rel || '')), reason: s.reason, size: s.size })),
                stats: { ...this._lastMeasure.stats },
              }
            : null,
        },
      },
    };
    if (!session) return base;
    const artifacts = session.order.map((id) => this._artifactSummary(session, session.artifacts[id]));
    const current = session.currentId ? session.artifacts[session.currentId] : null;
    base.artifacts = artifacts;
    base.currentId = session.currentId;
    base.openSeq = session.openSeq;
    base.ackedOpenSeq = session.ackedOpenSeq;
    if (current) {
      const av = this._availability(sessionId, current.id);
      base.artifact = this._artifactSummary(session, current);
      base.target = publicTarget(current.target);
      if (base.target && !base.target.stale && base.target.revision !== viewedRevisionOf(current)) {
        // 兼容尚未经过 reportApplied 的旧会话：此时没有可信的已查看修订，不把旧回执当有效。
        base.target.stale = true;
        base.target.staleReason = 'revision-changed';
      }
      if (av.available && this._server.ok && this._domain) {
        const token = this._ensureCap(sessionId, current);
        base.artifactUrl = `http://${current.id}.localhost:${this.port}/${token}/__wb_shell__/shell.html?rev=${encodeURIComponent(current.revision)}&entry=${encodeURIComponent(current.entryName)}`;
        // R1-1：产物独立 origin（a-<id>.localhost），与壳跨源；只读服务校验 Host + cap + artifactId。
        const entryPath = String(current.entryName || 'index.html').split('/').filter(Boolean).map((p) => encodeURIComponent(p)).join('/');
        base.contentUrl = `http://a-${current.id}.localhost:${this.port}/${token}/${entryPath}?wb-shell=1`;
      } else {
        this._revokeSessionCaps(sessionId);
      }
      base.writeback = publicWriteback(this._workbenches.get(current.id)?.writeback);
    }
    return base;
  }

  /** 兼容 M1 形状的当前成果摘要（不含 cap/path）；系统提示与工具用。 */
  currentArtifact(sessionId) {
    if (!this._domain) return null;
    const s = this._sessions.get(sessionId);
    if (!s || !s.currentId) return null;
    const a = s.artifacts[s.currentId];
    return { id: a.id, title: a.title, entryName: a.entryName, revision: a.revision };
  }

  /** workbench_context：按回执核对指认是否仍有效；未知/过期不当作当前。 */
  context(sessionId, receipt) {
    if (!this._domain) return { ok: false, artifact: null, target: null, targetStatus: 'none' };
    const s = this._sessions.get(sessionId);
    if (!s) return { ok: true, artifact: null, target: null, targetStatus: 'none' };
    const av = (id) => this._availability(sessionId, id);
    if (receipt == null || receipt === '') {
      const a = s.currentId ? s.artifacts[s.currentId] : null;
      return { ok: true, artifact: a ? { artifactId: a.id, title: a.title, entry: a.entryName, revision: a.revision, current: true } : null, target: null, targetStatus: 'none' };
    }
    if (!isValidReceipt(receipt)) {
      const a = s.currentId ? s.artifacts[s.currentId] : null;
      return { ok: true, artifact: a ? { artifactId: a.id, title: a.title, entry: a.entryName, revision: a.revision, current: true } : null, target: null, targetStatus: 'superseded' };
    }
    for (const id of s.order) {
      const a = s.artifacts[id];
      if (!a.target || a.target.receipt !== receipt) continue;
      const usable = targetIsUsable(a, a.target, av(id).available);
      return {
        ok: true,
        artifact: { artifactId: a.id, title: a.title, entry: a.entryName, revision: a.revision, current: s.currentId === id },
        target: (() => {
          const target = publicTarget(a.target);
          if (target && !target.stale && target.revision !== viewedRevisionOf(a)) {
            target.stale = true; target.staleReason = 'revision-changed';
          }
          return target;
        })(),
        targetStatus: usable ? 'current' : 'stale',
      };
    }
    const a = s.currentId ? s.artifacts[s.currentId] : null;
    return { ok: true, artifact: a ? { artifactId: a.id, title: a.title, entry: a.entryName, revision: a.revision, current: true } : null, target: null, targetStatus: 'superseded' };
  }

  /** 供 M2 服务或测试用：当前修订/可用性（不暴露 cap）。 */
  availability(sessionId, artifactId) { return this._availability(sessionId, artifactId); }

  // ———————————————————— 生命周期 ————————————————————

  setServerState({ ok, error = null, code = null, port = this.port }) {
    this._server = { ok: Boolean(ok), error: error || null, code: code || null };
    if (port) this.port = port;
    for (const sessionId of this._runtime.keys()) this._bump(sessionId);
  }

  dispose() {
    if (this._disposePromise) return this._disposePromise;
    this._disposed = true;
    this.stopped = true;
    this._disposePromise = (async () => {
      // 停止后不再创建/保留 watcher：先取消 manager 侧防抖 timer，再释放共享 hub。
      this._stopWatchers();
      this._watchHub.dispose();
      // dispose 只清计时器；未到期的 pending 已随 workbench 落盘，下次 init 时提交。
      for (const entry of this._versionTimers.values()) clearTimeout(entry.timer);
      this._versionTimers.clear();
      // 排空队列；等待期间新入队的任务也要等，避免关域后仍有在途写入。
      for (;;) {
        const tail = this._queue;
        await tail.catch(() => undefined);
        if (tail === this._queue) break;
      }
      const domain = this._domain;
      this._domain = null;
      this._storage = { ok: false, status: 'closed', error: null, canRepair: false, repaired: false };
      if (domain && typeof domain.close === 'function') {
        try { await domain.close(); } catch { /* 关闭期忽略 */ }
      }
      if (this._lease) {
        try { this._lease.stopHeartbeat(); } catch { /* ignore */ }
        try { await this._lease.release(); } catch { /* ignore */ }
      }
    })();
    return this._disposePromise;
  }
}
