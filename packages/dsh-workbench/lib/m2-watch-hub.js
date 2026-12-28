// 共享案台 R2a：目录级共享文件监听 Hub（纯 Node、无第三方依赖）。
//
// 目标（R2-3）：同一目录只保留一个递归 watcher，多个成果按引用计数共享；
// 事件按订阅的扩展名 / 关注路径过滤，再按 (目录, 成果) 做尾沿防抖合并；
// 没有订阅的目录立即关闭 watcher；dispose 后所有 watcher / timer 清零且不再启动资源。
//
// 约定：
// - 一个“订阅”由 key 唯一标识（entry.key || entry.subscriptionId）。缺省
//   key = sessionId + "\0" + artifactId；同一成果要同时监听多个目录时，每个目录传各自唯一的 key，
//   推荐 key = sessionId + "\0" + artifactId + "\0" + rootKey（或任意不冲突的 subscriptionId）。
//   同一 key 重复 add / sync 是幂等更新（root 变了就迁移监听）。
// - remove(sessionId, artifactId) 与 removeSession(sessionId) 按成果 / 会话清掉其全部订阅（跨 root）。
// - sync 的 desired 若为 Map，键（在 entry 没有显式 key/subscriptionId 时）即订阅 key；
//   键形如 sessionId\0artifactId\0... 时，值里省略 sessionId/artifactId 也能解析出来。
//   数组/可迭代输入没有 Map 键，缺省 key = sessionId\0artifactId，多目录时必须给每项显式 key。
//   sync([]) / 空 Map 表示撤掉全部订阅；非空但全部 entry 非法时返回 false 且不改变现状。
// - maxWatchers（默认 64，0 表示不创建任何 watcher）：按 desired 顺序（add 的先后为补充）
//   优先启动靠前的 root，超限时关闭优先级最低的 watcher；创建失败不占名额，后续目录立即补位。
// - root 以 realpath 后的绝对路径作为去重键（目录尚不存在时退回 resolve 值）；不暴露在 stats 中。
// - filter 形状：{ allowExtensions?: string[]|Set<string>, paths?: string[]|Set<string> }。
//   allowExtensions 缺省或为空时用 Hub 默认集合（构造时可用 allowExtensions 覆盖默认值）；
//   paths 是 root 下的相对文件或目录（目录按前缀匹配），缺省或为空表示不限制路径；
//   两者同时给出时必须同时满足。扩展名按小写匹配。
// - 硬忽略：路径任一段为 .git/.hg/.svn/node_modules，以及 .DS_Store/Thumbs.db/desktop.ini。
//   隐藏文件不整体排除（成果的子资源可能是隐藏文件），只看扩展名与 paths。
// - 事件计数语义（stats）：
//   events    原始 watcher 回调数（每个回调计 1，失效/关闭后的旧回调不计）；
//   processed 通过过滤并进入防抖的“订阅级”事件数（一次事件可扇出到多个订阅）；
//   deduped   processed 中因已有待触发计时器而被合并的订阅级事件数；
//   skipped   被过滤丢弃的订阅级事件数（硬忽略 / 扩展名或 paths 不匹配）；
//   fired     防抖计时器到点次数；errors 累计错误数。
//   因此同一时刻有订阅的目录上，events × 该 root 订阅数 = processed + skipped。
// - filename 为空（平台不提供）时保守触发该 root 的全部订阅，relPath 传 null。
// - watcher 创建失败或运行中 error：关闭该 root 的 watcher、清掉该 root 的待触发 timer，
//   把 root 标记为 failed 并回调 onError；该 root 的订阅保留但对账不再自动重建，
//   直到该 root 的订阅被清空后重新加入（或重建 Hub）。错误只回调一次。
// - onChange(artifactId, relPath, sessionId)：第三个参数是便于接线使用的附加上下文。
// - 所有公开 API 在 dispose 后不再启动资源：add/sync 返回 false，remove 返回 0，
//   removeSession 返回 0，dispose 幂等。

import { createHash } from 'node:crypto';
import { watch as fsWatch, realpathSync } from 'node:fs';
import { isAbsolute, posix as pathPosix, relative, resolve, sep } from 'node:path';

/** 默认关注的成果资源扩展名（小写，含点）。 */
export const DEFAULT_ALLOW_EXTENSIONS = Object.freeze([
  '.html', '.htm', '.css', '.js', '.mjs', '.cjs', '.json', '.map',
  '.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.ico', '.bmp',
  '.woff', '.woff2', '.ttf', '.otf', '.eot', '.wasm',
]);

/** 默认尾沿防抖窗口（毫秒）。 */
export const DEFAULT_DEBOUNCE_MS = 80;

/** 默认最多同时保留的目录 watcher 数。 */
export const DEFAULT_MAX_WATCHERS = 64;

/** 路径任一段命中即忽略的目录名（大小写不敏感）。 */
export const IGNORED_DIRS = Object.freeze(['.git', '.hg', '.svn', 'node_modules']);

/** 文件名命中即忽略的系统垃圾文件（大小写不敏感）。 */
export const IGNORED_FILES = Object.freeze(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

const KEY_SEP = '\u0000';
const IGNORED_DIR_SET = new Set(IGNORED_DIRS.map((name) => name.toLowerCase()));
const IGNORED_FILE_SET = new Set(IGNORED_FILES.map((name) => name.toLowerCase()));

function subKey(sessionId, artifactId) {
  return sessionId + KEY_SEP + artifactId;
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

function byPriority(a, b) {
  return (a.rank - b.rank) || (a.seq - b.seq);
}

/** root → { rootKey, rawRoot }；rootKey 取 realpath，目录尚不存在时退回 resolve 值。 */
function canonicalRoot(root) {
  if (!nonEmptyString(root)) return null;
  let rawRoot;
  try { rawRoot = resolve(root); } catch { return null; }
  let rootKey = rawRoot;
  try { rootKey = realpathSync(rawRoot); } catch { /* 目录不存在或不可读：按 resolve 值对账，watch 失败走错误路径 */ }
  return { rootKey, rawRoot };
}

/** 把外部传入的相对路径文本规范成 POSIX 分隔、无前导 ./ 与首尾 / 的形式。 */
function normalizeRelText(value) {
  let s = String(value).replace(/\\/g, '/').trim();
  while (s.startsWith('./')) s = s.slice(2);
  s = s.replace(/\/+/g, '/');
  s = s.replace(/^\/+/, '');
  if (s.length > 1) s = s.replace(/\/+$/, '');
  // 去掉路径中间的 "." 段（".." 保留，交给调用方判断是否越界）。
  if (s.includes('/.')) s = s.split('/').filter((seg) => seg !== '.').join('/');
  if (s === '.' || s === '/') return '';
  return s === '/' ? '' : s;
}

/** 平台 relative() 的结果是否跑到 root 之外（保留 .. 开头但仍在 root 内的文件名）。 */
function isOutsideRelative(rel) {
  return rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel);
}

function isHardIgnored(relPath) {
  const parts = relPath.split('/');
  for (let i = 0; i < parts.length; i += 1) {
    const seg = parts[i].toLowerCase();
    if (IGNORED_DIR_SET.has(seg)) return true;
    if (i === parts.length - 1 && IGNORED_FILE_SET.has(seg)) return true;
  }
  return false;
}

function normalizeExtensions(input, fallback) {
  const raw = input == null ? fallback : input;
  const list = typeof raw === 'string' ? [raw] : raw;
  const set = new Set();
  if (list && typeof list[Symbol.iterator] === 'function') {
    for (const item of list) {
      if (typeof item !== 'string') continue;
      let ext = item.trim().toLowerCase();
      if (!ext) continue;
      if (!ext.startsWith('.')) ext = '.' + ext;
      if (ext.length < 2) continue;
      set.add(ext);
    }
  }
  if (set.size === 0) {
    // 非法的空集合退回默认值，避免“静默什么都不过滤”或“静默什么都不触发”。
    if (fallback && typeof fallback[Symbol.iterator] === 'function' && fallback !== input) {
      return normalizeExtensions(fallback, DEFAULT_ALLOW_EXTENSIONS);
    }
    return new Set(DEFAULT_ALLOW_EXTENSIONS);
  }
  return set;
}

function filenameToText(filename) {
  if (filename === null || filename === undefined) return null;
  if (typeof filename === 'string') return filename.length > 0 ? filename : null;
  if (filename instanceof Uint8Array) {
    const text = Buffer.from(filename.buffer, filename.byteOffset, filename.byteLength).toString('utf8');
    return text.length > 0 ? text : null;
  }
  return null;
}

/** 默认监听实现：把 node:fs.watch 的回调适配成 Hub 约定的 onEvent。 */
function defaultWatchImpl(root, { recursive, onEvent }) {
  return fsWatch(root, { recursive, persistent: true }, (eventType, filename) => onEvent(eventType, filename));
}

/**
 * 校验并取出 desired entry 的字段。
 * key 优先级：entry.key → entry.subscriptionId → Map 键（Map 输入时）→ sessionId\0artifactId。
 * 值里省略 sessionId/artifactId 时从 Map 键的前两段解析（兼容 sessionId\0artifactId\0root 形式的键）。
 */
function normalizeDesired(entry, mapKey) {
  if (!entry || typeof entry !== 'object') return null;
  let { sessionId, artifactId } = entry;
  if ((!nonEmptyString(sessionId) || !nonEmptyString(artifactId)) && typeof mapKey === 'string') {
    const parts = mapKey.split(KEY_SEP);
    if (!nonEmptyString(sessionId)) sessionId = parts[0];
    if (!nonEmptyString(artifactId)) artifactId = parts[1];
  }
  if (!nonEmptyString(sessionId) || !nonEmptyString(artifactId) || !nonEmptyString(entry.root)) return null;
  let key = null;
  if (nonEmptyString(entry.key)) key = entry.key;
  else if (nonEmptyString(entry.subscriptionId)) key = entry.subscriptionId;
  else if (nonEmptyString(mapKey)) key = mapKey;
  else key = subKey(sessionId, artifactId);
  return { key, sessionId, artifactId, root: entry.root, filter: entry.filter };
}

export class M2WatchHub {
  /**
   * @param {object} [options]
   * @param {(root: string, opts: { recursive: true, onEvent: (eventType: string, filename?: string|null) => void }) => { on?: Function, off?: Function, close?: Function, unref?: Function }} [options.watchImpl]
   * @param {number} [options.debounceMs=80] 尾沿防抖窗口；非法值退回默认值，0 合法。
   * @param {(artifactId: string, relPath: string|null, sessionId?: string) => void} [options.onChange]
   * @param {(error: Error, info: { type: 'watch'|'create'|'callback', rootId: string|null, artifactId?: string }) => void} [options.onError]
   * @param {number} [options.maxWatchers=64] watcher 上限；0 表示不启动 watcher；非法值退回默认值。
   * @param {Iterable<string>} [options.allowExtensions] 覆盖默认扩展名集合（按订阅 filter 可再覆盖）。
   */
  constructor(options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    this._watchImpl = typeof opts.watchImpl === 'function' ? opts.watchImpl : defaultWatchImpl;
    this._debounceMs = Number.isFinite(opts.debounceMs) && opts.debounceMs >= 0
      ? opts.debounceMs
      : DEFAULT_DEBOUNCE_MS;
    this._onChange = typeof opts.onChange === 'function' ? opts.onChange : null;
    this._onError = typeof opts.onError === 'function' ? opts.onError : null;
    this._maxWatchers = Number.isInteger(opts.maxWatchers) && opts.maxWatchers >= 0
      ? opts.maxWatchers
      : DEFAULT_MAX_WATCHERS;
    this._defaultExtensions = normalizeExtensions(opts.allowExtensions, DEFAULT_ALLOW_EXTENSIONS);
    /** @type {Map<string, { key: string, root: string, rawRoot: string, id: string, subs: Set<object>, rank: number, seq: number, watcher: object|null, failed: boolean }>} */
    this._roots = new Map();
    /** @type {Map<string, { key: string, sessionId: string, artifactId: string, rootKey: string, group: object|null, filter: object|null, pending: { timer: any, relPath: string|null }|null }>} */
    this._subs = new Map();
    this._disposed = false;
    this._rankSeq = 0;
    this._seq = 0;
    this._rebalancing = false;
    this._rebalanceDirty = false;
    this._counters = { events: 0, processed: 0, deduped: 0, skipped: 0, fired: 0, errors: 0 };
    this._lastError = null;
  }

  // ———————————————————— 公开 API ————————————————————

  /**
   * 新增或更新一个订阅；返回订阅是否被接受（不表示 OS watcher 一定创建成功，失败经 onError / stats 体现）。
   * entry = { key?, subscriptionId?, sessionId, artifactId, root, filter? }；key 缺省为 sessionId\0artifactId。
   * 同一成果多目录：每个目录一个订阅，传不同的 key（推荐 sessionId\0artifactId\0rootKey）。
   * 同一 key 再次 add 时：root 改变会迁移监听并清掉旧待触发；filter 改变会清掉待触发。
   */
  add(entry) {
    if (this._disposed) return false;
    const want = normalizeDesired(entry, undefined);
    if (!want) return false;
    const rootInfo = canonicalRoot(want.root);
    if (!rootInfo) return false;
    this._upsert(want, rootInfo);
    this._rebalance();
    return true;
  }

  /**
   * 移除该 session + artifact 的“全部订阅”（跨 root）；返回移除的订阅数量（0 表示没有匹配）。
   * 某 root 没有剩余订阅时立即关闭 watcher。
   */
  remove(sessionId, artifactId) {
    if (this._disposed) return 0;
    if (!nonEmptyString(sessionId) || !nonEmptyString(artifactId)) return 0;
    let removed = 0;
    for (const key of [...this._subs.keys()]) {
      const sub = this._subs.get(key);
      if (!sub || sub.sessionId !== sessionId || sub.artifactId !== artifactId) continue;
      if (this._removeSub(key, false)) removed += 1;
    }
    if (removed > 0) this._rebalance();
    return removed;
  }

  /** 移除某 session 的全部订阅，返回移除数量；空出来的 watcher 立即回收。 */
  removeSession(sessionId) {
    if (this._disposed || !nonEmptyString(sessionId)) return 0;
    let removed = 0;
    for (const key of [...this._subs.keys()]) {
      const sub = this._subs.get(key);
      if (!sub || sub.sessionId !== sessionId) continue;
      if (this._removeSub(key, false)) removed += 1;
    }
    if (removed > 0) this._rebalance();
    return removed;
  }

  /**
   * 整体对账：desired 可为 Map（键建议为 sessionId\0artifactId，值可省略 id）、数组/其他可迭代对象、
   * 或 { [键]: entry } 普通对象。不在 desired 里的订阅被移除，新 key 被加入，已有 key 更新 root/filter。
   * 订阅 key 取 entry.key → entry.subscriptionId → Map 键 → sessionId\0artifactId。
   * 同一成果多目录时，数组输入必须给每项不同的 key；Map 输入可用带 root 后缀的键避免冲突。
   * 优先级按 desired 的迭代顺序（越靠前越优先），用于 maxWatchers 上限时的淘汰与启动顺序。
   * 非法输入（null、字符串等）不改变现状并返回 false；dispose 后也返回 false。
   */
  sync(desiredEntries) {
    if (this._disposed) return false;
    const desired = this._collectDesired(desiredEntries);
    if (!desired) return false;
    // 1) 先删除不再需要或 root 非法的订阅，并更新仍在 desired 中的订阅。
    for (const key of [...this._subs.keys()]) {
      const want = desired.get(key);
      if (!want) { this._removeSub(key, false); continue; }
      this._upsert(want, want.rootInfo);
    }
    // 2) 再加入新订阅。
    for (const [key, want] of desired) {
      if (this._subs.has(key)) continue;
      this._upsert(want, want.rootInfo);
    }
    // 3) 按 desired 顺序给 root 排名（越靠前越优先）；desired 外的 root 已在上面删除。
    const ranks = new Map();
    let index = 0;
    for (const want of desired.values()) {
      if (!ranks.has(want.rootInfo.rootKey)) ranks.set(want.rootInfo.rootKey, index);
      index += 1;
    }
    for (const group of this._roots.values()) {
      if (ranks.has(group.key)) group.rank = ranks.get(group.key);
    }
    this._rankSeq = desired.size;
    this._rebalance();
    return true;
  }

  /** 运行状态快照；list 中只有 rootId 哈希与计数，不含任何绝对路径。 */
  stats() {
    const list = [];
    const artifactSet = new Set();
    let watchers = 0;
    let timers = 0;
    let failed = 0;
    const groups = [...this._roots.values()].sort(byPriority);
    for (const sub of this._subs.values()) artifactSet.add(subKey(sub.sessionId, sub.artifactId));
    for (const group of groups) {
      let pending = 0;
      for (const sub of group.subs) if (sub.pending) pending += 1;
      timers += pending;
      const watching = Boolean(group.watcher && group.watcher.active);
      if (watching) watchers += 1;
      if (group.failed) failed += 1;
      list.push({ rootId: group.id, refs: group.subs.size, watching, pending, failed: group.failed });
    }
    return {
      dirs: groups.length,
      artifacts: artifactSet.size,
      refs: this._subs.size,
      watchers,
      timers,
      events: this._counters.events,
      processed: this._counters.processed,
      deduped: this._counters.deduped,
      skipped: this._counters.skipped,
      fired: this._counters.fired,
      errors: this._counters.errors,
      failed,
      limit: this._maxWatchers,
      debounceMs: this._debounceMs,
      disposed: this._disposed,
      list,
      lastError: this._lastError ? { ...this._lastError } : null,
    };
  }

  /**
   * 关闭全部 watcher、清空全部待触发 timer 与订阅；幂等。
   * 首次调用返回 true，之后返回 false。计数器保留作诊断，但 dirs/refs/watchers/timers 归零。
   */
  dispose() {
    if (this._disposed) return false;
    this._disposed = true;
    for (const sub of this._subs.values()) this._clearPending(sub);
    for (const group of this._roots.values()) this._closeWatcher(group);
    this._subs.clear();
    this._roots.clear();
    return true;
  }

  // ———————————————————— 对账与订阅维护 ————————————————————

  _collectDesired(entries) {
    const desired = new Map();
    let seen = 0;
    const add = (value, mapKey) => {
      seen += 1;
      const want = normalizeDesired(value, mapKey);
      if (!want) return;
      const rootInfo = canonicalRoot(want.root);
      if (!rootInfo) return;
      desired.set(want.key, { ...want, rootInfo });
    };
    if (entries instanceof Map) {
      for (const [key, value] of entries) add(value, key);
      return this._finishDesired(desired, seen);
    }
    if (Array.isArray(entries)) {
      for (const entry of entries) add(entry, undefined);
      return this._finishDesired(desired, seen);
    }
    if (!entries || typeof entries !== 'object') return null;
    if (typeof entries[Symbol.iterator] === 'function') {
      for (const entry of entries) add(entry, undefined);
      return this._finishDesired(desired, seen);
    }
    for (const [key, value] of Object.entries(entries)) add(value, key);
    return this._finishDesired(desired, seen);
  }

  /** 非空输入里没有任何一条合法 entry 时视为输入异常（false / 不改变现状），避免误清空现有订阅。 */
  _finishDesired(desired, seen) {
    if (seen > 0 && desired.size === 0) return null;
    return desired;
  }

  _upsert(want, rootInfo) {
    const key = want.key;
    let sub = this._subs.get(key);
    if (!sub) {
      const group = this._ensureGroup(rootInfo);
      sub = {
        key,
        sessionId: want.sessionId,
        artifactId: want.artifactId,
        rootKey: rootInfo.rootKey,
        group,
        filter: null,
        pending: null,
      };
      this._subs.set(key, sub);
      group.subs.add(sub);
      sub.filter = this._filterFor(want.filter, group);
      return;
    }
    if (sub.rootKey !== rootInfo.rootKey) {
      // 换根：旧根上不再有这个订阅的待触发刷新；旧根没有订阅时 _detachFromGroup 会关闭 watcher。
      this._clearPending(sub);
      this._detachFromGroup(sub);
      const group = this._ensureGroup(rootInfo);
      sub.rootKey = rootInfo.rootKey;
      sub.group = group;
      group.subs.add(sub);
    }
    const filter = this._filterFor(want.filter, sub.group);
    if (!sub.filter || filter.signature !== sub.filter.signature) {
      sub.filter = filter;
      // 过滤条件变了，旧事件是否仍匹配已无法判断，丢掉待触发更安全。
      this._clearPending(sub);
    }
  }

  _removeSub(key, rebalance) {
    const sub = this._subs.get(key);
    if (!sub) return false;
    this._subs.delete(key);
    this._clearPending(sub);
    this._detachFromGroup(sub);
    if (rebalance) this._rebalance();
    return true;
  }

  _ensureGroup(rootInfo) {
    let group = this._roots.get(rootInfo.rootKey);
    if (group) return group;
    group = {
      key: rootInfo.rootKey,
      root: rootInfo.rootKey,
      rawRoot: rootInfo.rawRoot,
      id: createHash('sha256').update(rootInfo.rootKey).digest('hex').slice(0, 12),
      subs: new Set(),
      rank: this._rankSeq,
      seq: this._seq,
      watcher: null,
      failed: false,
    };
    this._rankSeq += 1;
    this._seq += 1;
    this._roots.set(group.key, group);
    return group;
  }

  /** 把订阅从它当前的 root 组摘掉；root 组空了就关闭 watcher。 */
  _detachFromGroup(sub) {
    const group = sub.group;
    sub.group = null;
    if (!group) return;
    group.subs.delete(sub);
    if (group.subs.size === 0) {
      this._closeWatcher(group);
      this._roots.delete(group.key);
    }
  }

  // ———————————————————— 过滤 ————————————————————

  _filterFor(rawFilter, group) {
    try {
      return this._buildFilter(rawFilter, group);
    } catch {
      // 过滤配置本身异常（例如迭代器抛错）时退回默认过滤，不让订阅失效。
      return this._buildFilter(null, group);
    }
  }

  _buildFilter(rawFilter, group) {
    const f = rawFilter && typeof rawFilter === 'object' ? rawFilter : {};
    const allowExtensions = normalizeExtensions(f.allowExtensions, this._defaultExtensions);
    const paths = new Set();
    const rawPaths = typeof f.paths === 'string' ? [f.paths] : f.paths;
    if (rawPaths && typeof rawPaths[Symbol.iterator] === 'function') {
      for (const item of rawPaths) {
        if (typeof item !== 'string') continue;
        const text = item.trim();
        if (!text) continue;
        let rel = null;
        if (isAbsolute(text)) {
          // 绝对路径只接受位于 root 内的（先按原样根比较，再按真实路径比较）；root 外一律忽略。
          const abs = resolve(text);
          const bases = group.rawRoot && group.rawRoot !== group.root ? [group.root, group.rawRoot] : [group.root];
          for (const base of bases) {
            const candidate = relative(base, abs);
            if (candidate === '') { rel = ''; break; }
            if (!isOutsideRelative(candidate)) { rel = normalizeRelText(candidate); break; }
          }
          if (rel === null) {
            try {
              const real = realpathSync(abs);
              const candidate = relative(group.root, real);
              if (candidate === '') rel = '';
              else if (!isOutsideRelative(candidate)) rel = normalizeRelText(candidate);
            } catch { /* root 外的绝对路径忽略 */ }
          }
          if (rel === null) continue;
        } else {
          rel = normalizeRelText(text);
        }
        paths.add(rel);
      }
    }
    const signature = [...allowExtensions].sort().join(',') + '|' + [...paths].sort().join(',');
    return {
      extensions: allowExtensions,
      paths,
      signature,
      match(relPath) {
        const ext = pathPosix.extname(relPath).toLowerCase();
        // 目录事件与无扩展名文件不触发；隐藏文件不整体排除，交给扩展名白名单判断。
        if (!ext || !allowExtensions.has(ext)) return false;
        if (paths.size === 0) return true;
        for (const p of paths) {
          if (p === '' || relPath === p || relPath.startsWith(p + '/')) return true;
        }
        return false;
      },
    };
  }

  // ———————————————————— watcher 生命周期 ————————————————————

  /**
   * 让实际 watcher 数量与上限、优先级、失败状态对齐。
   * onError / onChange 可以重入 Hub（例如回调里再次 sync）；重入时的对账请求用 dirty 标记，
   * 等当前一轮结束后再按最新状态补跑，避免递归与陈旧分组。
   */
  _rebalance() {
    if (this._disposed) return;
    if (this._rebalancing) { this._rebalanceDirty = true; return; }
    this._rebalancing = true;
    try {
      do {
        this._rebalanceDirty = false;
        this._rebalanceOnce();
      } while (this._rebalanceDirty && !this._disposed);
    } finally {
      this._rebalancing = false;
    }
  }

  _rebalanceOnce() {
    // 优先级在前的目录优先保有 watcher；failed 的目录不参与（不自动重试）。
    const eligible = [...this._roots.values()]
      .filter((group) => group.subs.size > 0 && !group.failed)
      .sort(byPriority);
    const top = new Set(eligible.slice(0, this._maxWatchers));
    // 先关闭落选（含重入期间被移除/失败）的 watcher；低优先级先关。
    const watched = [...this._roots.values()].filter((group) => group.watcher).sort(byPriority);
    for (const group of watched) {
      if (!top.has(group)) this._closeWatcher(group);
    }
    // 再按优先级在名额内启动：创建失败不会占名额，后面更高优先级的等待目录可立即补位。
    let active = 0;
    for (const group of this._roots.values()) if (group.watcher) active += 1;
    for (const group of eligible) {
      if (this._disposed || active >= this._maxWatchers) break;
      if (this._roots.get(group.key) !== group || group.failed || group.subs.size === 0) continue;
      if (group.watcher) continue;
      if (this._startWatcher(group)) active += 1;
    }
  }

  /** 为一个 root 创建 watcher；失败时记录错误、标记 failed 并返回 false。 */
  _startWatcher(group) {
    let watcher = null;
    const entry = { rootKey: group.key, watcher: null, active: false, onError: null };
    try {
      watcher = this._watchImpl(group.root, {
        recursive: true,
        onEvent: (eventType, filename) => this._handleEvent(group, entry, eventType, filename),
      });
      if (!watcher || typeof watcher !== 'object') throw new Error('watchImpl 未返回可用的 watcher');
      entry.watcher = watcher;
      if (typeof watcher.on === 'function') {
        entry.onError = (err) => this._handleWatcherError(group, entry, err);
        watcher.on('error', entry.onError);
      }
      if (typeof watcher.unref === 'function') watcher.unref();
    } catch (err) {
      // 创建失败也把半成品 watcher 关掉，避免遗留句柄。
      if (watcher && typeof watcher.close === 'function') {
        try { watcher.close(); } catch { /* 忽略 */ }
      }
      entry.active = false;
      entry.watcher = null;
      group.failed = true;
      this._recordError('create', err, group);
      this._notifyError(err, { type: 'create', rootId: group.id });
      return false;
    }
    group.watcher = entry;
    entry.active = true;
    return true;
  }

  _closeWatcher(group) {
    const entry = group.watcher;
    if (!entry) return;
    // 先置空引用并标记失效，再 close：close 期间或关闭后的旧回调全部忽略。
    group.watcher = null;
    entry.active = false;
    const watcher = entry.watcher;
    entry.watcher = null;
    if (watcher && typeof watcher.off === 'function' && entry.onError) {
      try { watcher.off('error', entry.onError); } catch { /* 忽略 */ }
    }
    if (watcher && typeof watcher.close === 'function') {
      try { watcher.close(); } catch { /* 忽略 */ }
    }
  }

  _handleWatcherError(group, entry, err) {
    if (this._disposed || !entry.active || group.watcher !== entry) return;
    const error = err instanceof Error ? err : new Error('文件监听器报错');
    group.watcher = null;
    entry.active = false;
    const watcher = entry.watcher;
    entry.watcher = null;
    if (watcher && typeof watcher.off === 'function' && entry.onError) {
      try { watcher.off('error', entry.onError); } catch { /* 忽略 */ }
    }
    if (watcher && typeof watcher.close === 'function') {
      try { watcher.close(); } catch { /* 忽略 */ }
    }
    group.failed = true;
    // 该 root 上已经收到但还没到点的刷新不再触发：失败后由上层主动重算兜底。
    this._clearPendingForGroup(group);
    this._recordError('watch', error, group);
    this._notifyError(error, { type: 'watch', rootId: group.id });
    // 空出的 watcher 名额可以给等待中的其它 root；failed 的 root 自身不会重试。
    this._rebalance();
  }

  // ———————————————————— 事件 → 过滤 → 防抖 ————————————————————

  _handleEvent(group, entry, _eventType, filename) {
    // 关闭 / 换 watcher / dispose 之后的旧回调一律忽略，连计数都不增加。
    if (this._disposed || !entry.active || group.watcher !== entry) return;
    if (!this._roots.has(group.key)) return;
    const subs = [...group.subs];
    if (subs.length === 0) return;
    this._counters.events += 1;
    const rawName = filenameToText(filename);
    if (rawName === null) {
      // 平台不提供文件名：保守触发该 root 的全部订阅，绝不漏刷新。
      for (const sub of subs) this._trigger(sub, null);
      return;
    }
    const relPath = this._eventRelPath(group, rawName);
    if (relPath === null || relPath === '' || relPath === '..' || relPath.startsWith('../') || isHardIgnored(relPath)) {
      this._counters.skipped += subs.length;
      return;
    }
    for (const sub of subs) {
      if (sub.filter && sub.filter.match(relPath)) this._trigger(sub, relPath);
      else this._counters.skipped += 1;
    }
  }

  /** 把 watcher 给出的文件名换算成 root 内相对路径（POSIX 分隔）；root 外的绝对路径返回 null。 */
  _eventRelPath(group, rawName) {
    const text = String(rawName).replace(/\u0000/g, '');
    if (!text) return null;
    if (text.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(text)) {
      try {
        const abs = resolve(text);
        const bases = group.rawRoot && group.rawRoot !== group.root ? [group.root, group.rawRoot] : [group.root];
        for (const base of bases) {
          const rel = relative(base, abs);
          if (rel === '') return '';
          if (!isOutsideRelative(rel)) return normalizeRelText(rel);
        }
      } catch { /* 忽略 */ }
      return null;
    }
    return normalizeRelText(text.replace(/\\/g, '/'));
  }

  /** 订阅级事件进入防抖：没有待触发则开计时器；已有则合并并重置尾沿计时器。 */
  _trigger(sub, relPath) {
    this._counters.processed += 1;
    let pending = sub.pending;
    if (pending) {
      this._counters.deduped += 1;
      if (pending.timer) clearTimeout(pending.timer);
      // 合并多次事件时 relPath 取最后一个非空值（首个值先保留，避免被空值覆盖）。
      if (relPath) pending.relPath = relPath;
    } else {
      pending = { timer: null, relPath: relPath || null };
      sub.pending = pending;
    }
    this._armTimer(sub, pending);
  }

  _armTimer(sub, pending) {
    const timer = setTimeout(() => {
      if (this._disposed || sub.pending !== pending) return;
      sub.pending = null;
      pending.timer = null;
      this._counters.fired += 1;
      if (!this._onChange) return;
      try {
        this._onChange(sub.artifactId, pending.relPath, sub.sessionId);
      } catch (err) {
        const error = err instanceof Error ? err : new Error('onChange 回调报错');
        this._recordError('callback', error, sub.group);
        this._notifyError(error, {
          type: 'callback',
          rootId: sub.group ? sub.group.id : null,
          artifactId: sub.artifactId,
        });
      }
    }, this._debounceMs);
    if (typeof timer.unref === 'function') timer.unref();
    pending.timer = timer;
  }

  _clearPending(sub) {
    const pending = sub.pending;
    if (!pending) return;
    sub.pending = null;
    if (pending.timer) {
      clearTimeout(pending.timer);
      pending.timer = null;
    }
  }

  _clearPendingForGroup(group) {
    for (const sub of group.subs) this._clearPending(sub);
  }

  // ———————————————————— 错误记录 ————————————————————

  _recordError(type, err, group) {
    this._counters.errors += 1;
    let code = null;
    if (err && (typeof err.code === 'string' || typeof err.code === 'number')) code = String(err.code);
    // 只留类型、错误码、rootId 哈希与时间：stats 可能进入 UI / 日志，绝不携带绝对路径。
    this._lastError = { type, code, rootId: group && group.id ? group.id : null, at: Date.now() };
  }

  _notifyError(err, info) {
    if (!this._onError) return;
    try {
      this._onError(err, info);
    } catch { /* onError 自身出错不再抛出，避免打断 watcher 生命周期 */ }
  }
}
