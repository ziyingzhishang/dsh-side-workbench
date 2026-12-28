// 共享案台 R2-2：成果目录测量（预算 + 异步流式 + 增量缓存）。
// 预算口径来自 ADR-004 §D5（已批准）：
//   - 单个引用文件 ≤ 32 MiB，先 stat，超限不读取内容；
//   - 单成果总量 ≤ 128 MiB、文件数 ≤ 256（含入口）；
//   - 部分可用：能测量的文件保留，skipped[] 逐项给出未测量原因；
//   - 测量不产生可写回的伪造 revision：只要有预算跳过，digest/revision 返回 null，
//     仅给出 partialDigest 供诊断，调用方必须把该成果视为不可用（不得用于写回）。
// 只依赖 Node 内置模块与本地 vendor（makeRevisionId）；无第三方依赖。

import { createHash } from 'node:crypto';
import { createReadStream as nodeCreateReadStream, realpathSync } from 'node:fs';
import { stat as nodeStat } from 'node:fs/promises';
import { dirname, relative, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { makeRevisionId } from '../vendor/workbench-core/revision.js';

const MiB = 1024 * 1024;

/** ADR-004 D5 已批准的测量预算（可被构造参数/调用参数覆盖，便于测试与调参）。 */
export const MEASURE_BUDGET = Object.freeze({
  maxFileBytes: 32 * MiB,
  maxTotalBytes: 128 * MiB,
  maxFiles: 256,
  // 流式读取窗口：ADR D5 要求单次窗口 ≤ 256 KiB。
  chunkBytes: 64 * 1024,
  // 内容缓存（LRU）总字节上限：只缓存预算内已测量文件；跳过/超限文件永不缓存。
  contentCacheBytes: 64 * MiB,
  maxCacheEntries: 4096,
});

export const MEASURE_BUDGET_REASONS = Object.freeze([
  'file-too-large', 'total-budget-exceeded', 'file-count-exceeded',
]);
const BUDGET_REASONS = new Set(MEASURE_BUDGET_REASONS);

/** 合并并校验预算覆盖值；非法/非正数值回退到 ADR 默认。 */
export function resolveMeasureBudget(overrides = {}) {
  const src = overrides && typeof overrides === 'object' ? overrides : {};
  const pick = (key) => {
    const value = Number(src[key]);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : MEASURE_BUDGET[key];
  };
  return {
    maxFileBytes: pick('maxFileBytes'),
    maxTotalBytes: pick('maxTotalBytes'),
    maxFiles: pick('maxFiles'),
    chunkBytes: Math.min(pick('chunkBytes'), 256 * 1024), // 不得超过 D5 窗口上限
    contentCacheBytes: pick('contentCacheBytes'),
    maxEntries: Number.isFinite(Number(src.maxEntries)) && Number(src.maxEntries) > 0
      ? Math.floor(Number(src.maxEntries)) : MEASURE_BUDGET.maxCacheEntries,
  };
}

function identityOf(st) {
  const mtime = st.mtimeNs !== undefined ? String(st.mtimeNs) : `${st.mtimeMs}:${st.ctimeMs}`;
  return `${String(st.dev)}:${String(st.ino)}:${String(st.size)}:${mtime}`;
}

/**
 * 按文件身份（dev/ino/size/高精度 mtimeNs）缓存每个文件的 hash 与解析出的引用。
 * 文件变化（含 mtimeNs 变化）→ 自动失效；watcher 也可显式 invalidate(path)。
 * 内容缓存有独立字节上限并 LRU 淘汰；hash/引用缓存只保留小元数据。
 */
export class MeasurementCache {
  constructor({ contentBytes = MEASURE_BUDGET.contentCacheBytes, maxEntries = MEASURE_BUDGET.maxCacheEntries } = {}) {
    this._maxContentBytes = Number.isFinite(contentBytes) && contentBytes >= 0 ? contentBytes : MEASURE_BUDGET.contentCacheBytes;
    this._maxEntries = Number.isFinite(maxEntries) && maxEntries > 0 ? Math.floor(maxEntries) : MEASURE_BUDGET.maxCacheEntries;
    this._entries = new Map(); // abs -> { identity, hash, refs, content, size }
    this._contentBytes = 0;
    this._tick = 0;
    this.hits = 0;
    this.misses = 0;
  }

  get(abs, identity) {
    const entry = this._entries.get(abs);
    if (!entry) { this.misses += 1; return null; }
    if (entry.identity !== identity) {
      this._drop(abs);
      this.misses += 1;
      return null;
    }
    entry.touchedAt = ++this._tick;
    this._entries.delete(abs);
    this._entries.set(abs, entry);
    this.hits += 1;
    return entry;
  }

  set(abs, { identity, hash, refs, content, size }) {
    const prev = this._entries.get(abs);
    if (prev) this._drop(abs);
    const entry = {
      identity, hash, refs: Array.isArray(refs) ? refs : [], content: null,
      size: Number.isFinite(size) ? size : 0, touchedAt: ++this._tick,
    };
    this._entries.set(abs, entry);
    if (content && content.length > 0) this._attachContent(abs, entry, content);
    while (this._entries.size > this._maxEntries) {
      const oldest = this._entries.keys().next().value;
      if (oldest === undefined) break;
      this._drop(oldest);
    }
    return entry;
  }

  _attachContent(abs, entry, content) {
    if (!Buffer.isBuffer(content) || content.length > this._maxContentBytes) return;
    // 淘汰最久未用的内容（保留 hash/引用条目）。
    if (this._contentBytes + content.length > this._maxContentBytes) {
      for (const [key, e] of this._entries) {
        if (this._contentBytes + content.length <= this._maxContentBytes) break;
        if (key === abs || !e.content) continue;
        this._contentBytes -= e.content.length;
        e.content = null;
      }
    }
    if (this._contentBytes + content.length > this._maxContentBytes) return;
    entry.content = content;
    this._contentBytes += content.length;
  }

  _drop(abs) {
    const entry = this._entries.get(abs);
    if (!entry) return false;
    if (entry.content) this._contentBytes -= entry.content.length;
    this._entries.delete(abs);
    return true;
  }

  /** 显式失效一个路径（接受真实路径或可解析的普通路径）。返回是否命中缓存。 */
  invalidate(path) {
    if (typeof path !== 'string' || path.length === 0) return false;
    let hit = this._drop(path);
    // 调用方可能传入相对/未 realpath 的路径；用 realpath 再试一次。
    try {
      const real = realpathSync(path);
      if (real && real !== path) hit = this._drop(real) || hit;
    } catch { /* 路径不存在时忽略 */ }
    return hit;
  }

  invalidateAll() {
    this._entries.clear();
    this._contentBytes = 0;
  }

  stats() {
    return {
      entries: this._entries.size,
      contentBytes: this._contentBytes,
      contentMaxBytes: this._maxContentBytes,
      hits: this.hits,
      misses: this.misses,
    };
  }
}


/**
 * 读取一个文件并流式计算 sha256，同时强制字节上限。
 * 返回 { exceeded, bytes, content, hash }；超限时立即 destroy 流，不再继续读取。
 */
function readBoundedStream(abs, cap, chunkBytes, streamFactory, signal) {
  return new Promise((resolvePromise, reject) => {
    let stream;
    try {
      stream = streamFactory(abs, { highWaterMark: Math.min(chunkBytes, 256 * 1024) });
    } catch (err) { reject(err); return; }
    const hash = createHash('sha256');
    const chunks = [];
    let bytes = 0;
    let settled = false;
    let exceeded = false;
    const onAbort = () => {
      try { stream.destroy(); } catch { /* 忽略 */ }
      if (!settled) { settled = true; reject(Object.assign(new Error('aborted'), { code: 'ABORT_ERR' })); }
    };
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (signal && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onAbort);
      fn(value);
    };
    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      if (typeof signal.addEventListener === 'function') signal.addEventListener('abort', onAbort, { once: true });
    }
    stream.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buf.length;
      if (bytes > cap) {
        exceeded = true;
        try { stream.destroy(); } catch { /* 忽略 */ }
        finish(resolvePromise, { exceeded: true, bytes, content: null, hash: null });
        return;
      }
      hash.update(buf);
      chunks.push(buf);
    });
    stream.on('error', (err) => {
      if (exceeded) { finish(resolvePromise, { exceeded: true, bytes, content: null, hash: null }); return; }
      finish(reject, err);
    });
    stream.on('end', () => {
      finish(resolvePromise, { exceeded: false, bytes, content: Buffer.concat(chunks, bytes), hash: hash.digest('hex') });
    });
  });
}

/**
 * 测量一个成果入口的引用闭包。
 *
 * @param {string} entryPath 入口真实路径（HTML）
 * @param {object} options
 *   - references(abs, content) => string[]   引用提取钩子（由 manager 提供，保证与旧算法一致）
 *   - resolveReference(root, baseAbs, raw) => string|null   引用解析/安全校验钩子
 *   - budget / cache / maxWalkDepth
 *   - statFn / streamFactory   可注入（测试计数、伪造流）
 *   - onBudget(info)   预算判定（部分可用）提前通知，用于主线程早于最终测量看到状态
 *   - signal   可选 AbortSignal
 *   - withContent  默认 true，files[] 保持旧形状 { rel, hash, content }
 * @returns {Promise<object>} 见文件头；state: 'ok' | 'partial' | 'too-large'
 */
export async function measureArtifact(entryPath, options = {}) {
  const {
    references = null,
    resolveReference = null,
    budget = {},
    cache = null,
    maxWalkDepth = 8,
    statFn = (path) => nodeStat(path, { bigint: true }),
    streamFactory = (path, opts) => nodeCreateReadStream(path, opts),
    onBudget = null,
    signal = null,
    withContent = true,
  } = options;
  const b = resolveMeasureBudget(budget);
  const start = performance.now();
  const root = dirname(entryPath);
  const filesMap = new Map(); // abs -> { rel, hash, content }
  const skipped = [];
  const queue = [{ abs: entryPath, depth: 0 }];
  const queued = new Set([entryPath]);
  let totalBytes = 0;
  let reason = null;
  let entryTooLarge = false;
  let bytesRead = 0;
  let filesRead = 0;
  let cacheHits = 0;
  let cacheMisses = 0;
  let contentCacheHits = 0;
  let contentCacheMisses = 0;
  let budgetNotified = false;

  const notifyBudget = (info) => {
    if (budgetNotified || typeof onBudget !== 'function') return;
    budgetNotified = true;
    try { onBudget(info); } catch { /* 诊断回调失败不影响测量 */ }
  };
  const skip = (rel, why, size) => {
    skipped.push({ rel, reason: why, size: Number.isFinite(size) ? size : null });
    if (BUDGET_REASONS.has(why)) {
      if (reason === null) reason = why;
      notifyBudget({ state: 'partial', reason, skippedCount: skipped.length, rel, why });
    }
  };
  const relOf = (abs) => relative(root, abs).split(sep).join('/');

  while (queue.length > 0) {
    const item = queue.shift();
    const { abs, depth } = item;
    const rel = relOf(abs);
    if (filesMap.has(abs)) continue;
    if (signal && signal.aborted) throw Object.assign(new Error('aborted'), { code: 'ABORT_ERR' });

    let st;
    try { st = await statFn(abs, { bigint: true }); }
    catch (err) {
      if (abs === entryPath) throw err;
      skip(rel, 'stat-unavailable', null);
      continue;
    }
    if (st && typeof st.isFile === 'function' && !st.isFile()) {
      if (abs === entryPath) throw new Error('entry is not a regular file');
      skip(rel, 'not-a-file', null);
      continue;
    }
    const size = Number(st.size);
    const isEntry = abs === entryPath;

    // —— 读取前预算判定（先 stat，不读内容）——
    if (size > b.maxFileBytes) {
      if (isEntry) { entryTooLarge = true; skip(rel, 'file-too-large', size); break; }
      skip(rel, 'file-too-large', size);
      continue;
    }
    if (filesMap.size >= b.maxFiles) { skip(rel, 'file-count-exceeded', size); continue; }
    if (totalBytes + size > b.maxTotalBytes) { skip(rel, 'total-budget-exceeded', size); continue; }

    const identity = identityOf(st);
    const cached = cache ? cache.get(abs, identity) : null;
    let hash = null;
    let refs = null;
    let content = null;
    let needRead = false;
    if (cached) {
      cacheHits += 1;
      hash = cached.hash;
      refs = Array.isArray(cached.refs) ? cached.refs : null;
      if (cached.content) {
        contentCacheHits += 1;
        content = withContent ? cached.content : null;
      } else if (withContent) {
        contentCacheMisses += 1;
        needRead = true; // hash 可复用，但需要内容（快照/写回）时再读一次
      }
    } else {
      cacheMisses += 1;
      needRead = true;
    }
    if (refs === null) needRead = true;

    if (needRead) {
      const cap = Math.max(1, Math.min(b.maxFileBytes, b.maxTotalBytes - totalBytes));
      let read;
      try { read = await readBoundedStream(abs, cap, b.chunkBytes, streamFactory, signal); }
      catch (err) {
        if (isEntry) throw err;
        skip(rel, 'read-unavailable', size);
        continue;
      }
      if (read.exceeded) {
        const why = read.bytes > b.maxFileBytes ? 'file-too-large' : 'total-budget-exceeded';
        if (isEntry) { entryTooLarge = true; skip(rel, why, size); break; }
        skip(rel, why, read.bytes);
        continue;
      }
      bytesRead += read.bytes;
      filesRead += 1;
      const sameAsCache = Boolean(cached && cached.hash === read.hash && refs !== null);
      if (!sameAsCache) {
        hash = read.hash;
        let parsed = [];
        if (typeof references === 'function') {
          try { parsed = references(abs, read.content) || []; } catch { parsed = []; }
        }
        refs = Array.isArray(parsed) ? parsed : [];
      }
      content = withContent ? read.content : null;
      // 只在读到的大小与 stat 一致时缓存，避免把竞态读到的半截内容当作稳定身份。
      if (cache && read.bytes === size) {
        cache.set(abs, { identity, hash, refs, content: withContent ? read.content : null, size });
      }
    }

    filesMap.set(abs, { rel, hash, content });
    totalBytes += size;

    if (depth >= maxWalkDepth) continue;
    const nextRefs = Array.isArray(refs) ? refs : [];
    const targets = [];
    for (const raw of nextRefs) {
      let target = null;
      try { target = typeof resolveReference === 'function' ? resolveReference(root, abs, raw) : null; }
      catch { target = null; }
      if (!target || filesMap.has(target) || queued.has(target)) continue;
      const targetDepth = relative(root, target).split(sep).length - 1;
      if (targetDepth > maxWalkDepth) continue;
      targets.push(target);
    }
    // 入口解析出的直接资源先 stat 一次，使 200 MiB 类超总量夹具的主线程预算判定
    // 在读取任何大资源之前就能通过 onBudget 可见（最终测量仍异步完成）。
    if (depth === 0 && targets.length > 0) {
      let sum = totalBytes;
      let count = filesMap.size;
      let earlyReason = null;
      for (const target of targets) {
        let s2;
        try { s2 = await statFn(target, { bigint: true }); } catch { continue; }
        if (!s2 || (typeof s2.isFile === 'function' && !s2.isFile())) continue;
        const sz = Number(s2.size);
        if (sz > b.maxFileBytes) { earlyReason = 'file-too-large'; break; }
        count += 1;
        if (count > b.maxFiles) { earlyReason = 'file-count-exceeded'; break; }
        if (sum + sz > b.maxTotalBytes) { earlyReason = 'total-budget-exceeded'; break; }
        sum += sz;
      }
      if (earlyReason) notifyBudget({ state: 'partial', reason: earlyReason, skippedCount: skipped.length, phase: 'preflight' });
    }
    for (const target of targets) {
      if (queued.has(target)) continue;
      queued.add(target);
      queue.push({ abs: target, depth: relative(root, target).split(sep).length - 1 });
    }
  }

  const entries = [...filesMap.values()].sort((a, b2) => (a.rel < b2.rel ? -1 : a.rel > b2.rel ? 1 : 0));
  const h = createHash('sha256');
  for (const { rel, hash } of entries) h.update(rel).update('\u0000').update(hash).update('\n');
  const partialDigest = entries.length > 0 ? h.digest('hex') : null;
  const complete = !entryTooLarge && reason === null;
  const state = entryTooLarge ? 'too-large' : (reason ? 'partial' : 'ok');
  const durationMs = performance.now() - start;
  return {
    state,
    reason: reason || null,
    complete,
    // 不完整测量不产生可写回的 revision（避免伪造可信修订）。
    digest: complete ? partialDigest : null,
    revision: complete && partialDigest ? makeRevisionId(partialDigest) : null,
    partialDigest,
    files: entries,
    skipped,
    totalBytes,
    fileCount: entries.length,
    stats: {
      durationMs,
      fileCount: entries.length,
      totalBytes,
      bytesRead,
      filesRead,
      cacheHits,
      cacheMisses,
      contentCacheHits,
      contentCacheMisses,
      skippedCount: skipped.length,
      state,
      reason: reason || null,
    },
  };
}
