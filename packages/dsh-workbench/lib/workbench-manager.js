// 共享案台 M1 · WorkbenchManager：每会话一个 workbench-core store，
// 负责 present/select/markInserted/clearTarget/ackOpen/applyRevision/context、
// cap 索引、代次摘要（修订）与 fs.watch 监听。纯 Node，可在离线测试直接实例化。

import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, statSync, realpathSync, watch } from 'node:fs';
import { dirname, basename, extname, resolve, sep, relative } from 'node:path';
import {
  ERROR_CODES, WorkbenchError, makeRevisionId, isValidReceipt, createSessionStore,
} from '../vendor/workbench-core/index.js';

const HTML_EXT = new Set(['.html', '.htm']);
const SKIP_DIRS = new Set(['node_modules', '.git']);
const MAX_WALK_DEPTH = 8;
const MAX_WALK_FILES = 1000;

/** Host 层错误码（路径校验等），叠加在 core 的 ERROR_CODES 之上。 */
export const HOST_CODES = Object.freeze({
  INVALID_PATH: 'INVALID_PATH',
  OUT_OF_CWD: 'OUT_OF_CWD',
  NOT_FOUND: 'NOT_FOUND',
  READ_FAILED: 'READ_FAILED',
});

export class WorkbenchManager {
  constructor({ now, randomHex, debounceMs = 120 } = {}) {
    this._now = now || (() => Date.now());
    this._randomHex = randomHex || (() => randomBytes(4).toString('hex'));
    this._debounceMs = debounceMs;
    this._stores = new Map();       // sessionId -> store
    this._caps = new Map();         // cap -> { sessionId, root, entryName }
    this._watchers = new Map();     // sessionId -> { root, watcher, timer }
    this._baseUrl = null;
  }

  setBaseUrl(url) { this._baseUrl = url; }

  _store(sessionId) {
    let st = this._stores.get(sessionId);
    if (!st) {
      st = createSessionStore(sessionId, { now: this._now, randomHex: this._randomHex });
      this._stores.set(sessionId, st);
    }
    return st;
  }

  // —— 路径校验：HTML、在 cwd 内、文件、非空、无符号链接逃逸 ——
  _validatePresent({ cwd, path }) {
    if (typeof cwd !== 'string' || cwd.length === 0) throw new WorkbenchError(HOST_CODES.INVALID_PATH, '缺少会话工作目录');
    if (typeof path !== 'string' || path.length === 0) throw new WorkbenchError(HOST_CODES.INVALID_PATH, '缺少 path');
    const absPath = resolve(cwd, path);
    const ext = extname(absPath).toLowerCase();
    if (!HTML_EXT.has(ext)) throw new WorkbenchError(HOST_CODES.INVALID_PATH, '只接受 .html/.htm');
    let cwdReal, pathReal;
    try {
      cwdReal = realpathSync(cwd);
      pathReal = realpathSync(absPath);
    } catch {
      throw new WorkbenchError(HOST_CODES.NOT_FOUND, '路径不存在或不可读');
    }
    if (pathReal !== cwdReal && !pathReal.startsWith(cwdReal + sep)) {
      throw new WorkbenchError(HOST_CODES.OUT_OF_CWD, '真实路径超出会话 cwd（符号链接逃逸拒绝）');
    }
    if (basename(pathReal).startsWith('.')) {
      throw new WorkbenchError(HOST_CODES.INVALID_PATH, '点开头文件名不能作为成果入口');
    }
    let st;
    try { st = statSync(pathReal); } catch { throw new WorkbenchError(HOST_CODES.NOT_FOUND, '文件不可读'); }
    if (!st.isFile()) throw new WorkbenchError(HOST_CODES.INVALID_PATH, '目标不是普通文件');
    if (st.size === 0) throw new WorkbenchError(HOST_CODES.INVALID_PATH, '空文件拒绝');
    return { realPath: pathReal, root: dirname(pathReal), entryName: basename(pathReal) };
  }

  // —— 代次摘要：遍历 root（限深限量），每个常规文件算 sha256，排序后整体哈希 ——
  _walk(root, list) {
    const walkDir = (dir, depth) => {
      if (depth > MAX_WALK_DEPTH || list.length > MAX_WALK_FILES) return;
      // 遍历/读取失败直接抛出（不静默忽略），由 present 转 READ_FAILED、refresh 转 setError 保留旧修订。
      const entries = readdirSync(dir, { withFileTypes: true });
      for (const e of entries) {
        if (e.isSymbolicLink()) continue;           // 符号链接不计入
        if (e.name.startsWith('.')) continue;        // 点文件不计入
        const abs = resolve(dir, e.name);
        if (e.isDirectory()) {
          if (SKIP_DIRS.has(e.name)) continue;
          walkDir(abs, depth + 1);
        } else if (e.isFile()) {
          const content = readFileSync(abs);
          list.push({
            rel: relative(root, abs).split(sep).join('/'),
            hash: createHash('sha256').update(content).digest('hex'),
          });
        }
      }
    };
    walkDir(root, 0);
  }

  _digest(root) {
    const list = [];
    this._walk(root, list);
    list.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
    const h = createHash('sha256');
    for (const { rel, hash } of list) h.update(rel).update('\u0000').update(hash).update('\n');
    return h.digest('hex');
  }

  /** 将 fs 错误脱敏为「code[ errno N] · 文件名」：绝不包含绝对路径/cwd/临时目录。 */
  _sanitizeFsError(err) {
    const code = err && err.code ? String(err.code) : 'UNKNOWN';
    const errno = err && typeof err.errno === 'number' ? ` errno ${err.errno}` : '';
    const name = err && typeof err.path === 'string' ? basename(err.path) : '';
    return `${code}${errno}${name ? ` · ${name}` : ''}`;
  }

  /** 呈报成果；校验失败抛 WorkbenchError。 */
  present({ sessionId, cwd, path, title }) {
    const v = this._validatePresent({ cwd, path });
    const store = this._store(sessionId);
    let revision;
    try {
      revision = makeRevisionId(this._digest(v.root));
    } catch (err) {
      throw new WorkbenchError(HOST_CODES.READ_FAILED, '读取成果目录失败：' + this._sanitizeFsError(err));
    }
    const artifactId = 'wb-' + this._randomHex();

    const oldCap = this._capsKey(sessionId);
    const oldInfo = oldCap ? this._caps.get(oldCap) : undefined;
    const samePath = oldInfo && oldInfo.root === v.root && oldInfo.entryName === v.entryName;

    let cap;
    if (samePath) {
      cap = oldCap;
    } else {
      cap = randomBytes(16).toString('hex');
      if (oldCap) this._caps.delete(oldCap);
      this._caps.set(cap, { sessionId, root: v.root, entryName: v.entryName });
    }

    const result = store.present({
      id: artifactId,
      title: title == null ? null : title,
      entryName: v.entryName,
      revision,
      cap,
      path: v.realPath,
    });
    this._startWatch(sessionId, v.root);

    const artifact = store.getArtifact();
    return {
      ok: true,
      presented: true,
      replaced: result.replaced,
      refocused: result.refocused,
      artifactId: artifact.id,
      title: artifact.title,
      entry: artifact.entryName,
      revision: artifact.revision,
    };
  }

  /** 会话 cap（内部反向索引）。 */
  _capsKey(sessionId) {
    for (const [cap, info] of this._caps) {
      if (info.sessionId === sessionId) return cap;
    }
    return undefined;
  }

  /** 状态快照 + artifactUrl（带 rev），不暴露 cap/path；无成果时返回 null（契约 §4）。 */
  state(sessionId) {
    const store = this._stores.get(sessionId);
    if (!store || !store.hasArtifact()) return null;
    const snap = store.snapshot();
    const cap = store.getCap();
    const url = cap && this._baseUrl
      ? `${this._baseUrl}/w/${cap}/shell.html?rev=${encodeURIComponent(snap.artifact.revision)}`
      : null;
    return { ...snap, artifactUrl: url };
  }

  /** 仅当前成果（供系统提示），无成果返回 null。 */
  artifact(sessionId) {
    const store = this._stores.get(sessionId);
    return store ? store.getArtifact() : null;
  }

  select(sessionId, { revision, kind, selector, tag, label, excerpt }) {
    const store = this._store(sessionId);
    const r = store.select({ revision, kind, selector, tag, label, excerpt });
    return { ok: true, target: r.target, citation: r.citation };
  }

  markInserted(sessionId, receipt) {
    const store = this._store(sessionId);
    return { ok: true, target: store.markInserted(receipt).target };
  }

  clearTarget(sessionId, receipt) {
    const store = this._store(sessionId);
    store.clearTarget(receipt);
    return { ok: true };
  }

  ackOpen(sessionId, seq) {
    const store = this._store(sessionId);
    return { ok: true, ackedOpenSeq: store.ackOpen(seq).ackedOpenSeq };
  }

  /** 客户端 ready 回报（设计 §7）：revision 必须等于当前修订，否则 409/404。 */
  applyRevision(sessionId, revision) {
    const store = this._stores.get(sessionId);
    if (!store || !store.hasArtifact()) {
      throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '未知会话或没有已呈报的成果');
    }
    if (revision !== store.getCurrentRevision()) {
      throw new WorkbenchError(ERROR_CODES.STALE_REVISION, '修订已过期，忽略 applied 回报');
    }
    store.markApplied();
    return { ok: true };
  }

  /** workbench_context 工具用；按回执核对目标与修订，不抛领域错误。 */
  context(sessionId, receipt) {
    const store = this._stores.get(sessionId);
    const artifact = store ? store.getArtifact() : null;
    if (!artifact) return { ok: true, artifact: null, target: null, targetStatus: 'none' };
    const view = {
      artifactId: artifact.id,
      title: artifact.title,
      entry: artifact.entryName,
      revision: artifact.revision,
    };
    if (receipt == null || receipt === '') return { ok: true, artifact: view, target: null, targetStatus: 'none' };
    if (!isValidReceipt(receipt)) return { ok: true, artifact: view, target: null, targetStatus: 'superseded' };
    const target = store.getTarget();
    if (!target || target.receipt !== receipt) return { ok: true, artifact: view, target: null, targetStatus: 'superseded' };
    if (target.stale) return { ok: true, artifact: view, target, targetStatus: 'stale' };
    return { ok: true, artifact: view, target, targetStatus: 'current' };
  }

  /** cap → { sessionId, root, entryName }（M1Server 用），旧/未知返回 null。 */
  resolveCap(cap) {
    return this._caps.get(cap) || null;
  }

  /** 重算代次摘要并推送修订；读取失败保留旧修订、记 error。离线测试与 watcher 共用。 */
  refresh(sessionId) {
    const store = this._stores.get(sessionId);
    if (!store) return { changed: false, error: null };
    const cap = this._capsKey(sessionId);
    const info = cap ? this._caps.get(cap) : undefined;
    if (!info) return { changed: false, error: null };
    try {
      const digest = this._digest(info.root);
      store.markStable();
      const r = store.setRevision(makeRevisionId(digest));
      if (r.changed) return { changed: true, error: null, revision: store.getCurrentRevision() };
      store.clearError();
      return { changed: false, error: null };
    } catch (err) {
      const msg = this._sanitizeFsError(err);
      store.setError(msg);
      return { changed: false, error: msg };
    }
  }

  _startWatch(sessionId, root) {
    const existing = this._watchers.get(sessionId);
    if (existing && existing.root === root) return;
    if (existing) {
      if (existing.timer) clearTimeout(existing.timer);
      try { existing.watcher?.close(); } catch { /* 忽略 */ }
    }
    const store = this._stores.get(sessionId);
    const state = { root, watcher: null, timer: null };
    try {
      state.watcher = watch(root, { recursive: true }, () => {
        store.markFirstSignal();
        if (state.timer) clearTimeout(state.timer);
        state.timer = setTimeout(() => { this.refresh(sessionId); }, this._debounceMs);
      });
      state.watcher.on('error', () => { /* 忽略监视错误，靠下次 present/refresh 兜底 */ });
    } catch {
      state.watcher = null; // 平台不支持递归 watch 时降级为仅手动 refresh
    }
    this._watchers.set(sessionId, state);
  }

  dispose() {
    for (const { watcher, timer } of this._watchers.values()) {
      if (timer) clearTimeout(timer);
      try { watcher?.close(); } catch { /* 忽略 */ }
    }
    this._watchers.clear();
  }
}
