// 共享案台 M4b：语义版本线的纯逻辑。
// 版本元数据随 workbench 记录持久化；快照本体继续由 M4a HistoryStore 保存。
// 这里不读任意路径、不返回本机路径，摘要只做可验证的中性描述。

import { extractVisibleText, HISTORY_LIMITS } from './m4-history.js';

export const VERSION_POLICY = Object.freeze({
  maxVersions: 20,
  retentionDays: 30,
  idleMs: 900,
});

// 与 M4a 捕获原因一致的有限集合；'not-captured' 是旧 history 的来源标记。
const SAFE_REASONS = new Set([
  'not-captured', 'not-stored', 'too-many-files', 'too-large',
  'write-failed', 'missing-snapshot', 'invalid-snapshot',
]);

export function normalizeUnavailableReason(reason, fallback = 'missing-snapshot') {
  if (typeof reason === 'string' && SAFE_REASONS.has(reason)) return reason;
  return SAFE_REASONS.has(fallback) ? fallback : 'missing-snapshot';
}

function unavailableReasonForHistory(entry) {
  if (!entry) return 'not-captured';
  return normalizeUnavailableReason(entry.reason, entry.state === 'not-captured' ? 'not-captured' : 'missing-snapshot');
}

/** 旧 M4a：按 history 原顺序一条历史对应一个版本；不假装重新归并，也不补读当前文件。 */
export function migrateHistoryToVersions(history) {
  if (!Array.isArray(history) || history.length === 0) return null;
  const items = history.map((e, index) => {
    const number = index + 1;
    const complete = e.state === 'complete';
    return {
      id: 'v' + number,
      number,
      revision: e.revision,
      committedAt: e.at,
      state: complete ? 'complete' : 'unavailable',
      entryName: e.entryName,
      summary: number === 1 ? '初始版本' : '更新了页面内容',
      reason: complete ? null : unavailableReasonForHistory(e),
    };
  });
  return {
    currentId: items[items.length - 1].id,
    nextNumber: items.length + 1,
    items,
    pending: null,
  };
}

/** 对外只给 currentId 与公开字段；不暴露 pending、路径、文件数或内部原因细节。 */
export function publicVersions(versions) {
  if (!versions) return { currentId: null, items: [] };
  const items = Array.isArray(versions.items) ? versions.items.map((v) => ({
    id: v.id,
    number: v.number,
    revision: v.revision,
    state: v.state,
    committedAt: v.committedAt,
    entryName: v.entryName,
    summary: v.summary,
    reason: v.reason === undefined ? null : v.reason,
  })) : [];
  return { currentId: versions.currentId === undefined ? null : versions.currentId, items };
}

export function publicVersionPolicy(policy) {
  return {
    maxVersions: policy.maxVersions,
    retentionDays: policy.retentionDays,
    idleMs: policy.idleMs,
  };
}

/**
 * 可靠的入口可见文字行级 diff 计数。
 * 用公共前后缀裁剪 + 行级 LCS；返回“变化的文字行数”（删除行 + 新增行 = n + m - 2*lcs）。
 * 超出已有 diff 上限或输入过大时返回 null（无法可靠比较），绝不猜测数字。
 */
export function countChangedTextLines(beforeUnits, afterUnits) {
  const a = Array.isArray(beforeUnits) ? beforeUnits : [];
  const b = Array.isArray(afterUnits) ? afterUnits : [];
  if (a.length > HISTORY_LIMITS.maxDiffUnits || b.length > HISTORY_LIMITS.maxDiffUnits) return null;
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre += 1;
  let suffix = 0;
  while (suffix < a.length - pre && suffix < b.length - pre && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix += 1;
  const n = a.length - pre - suffix;
  const m = b.length - pre - suffix;
  if (n === 0 || m === 0) return n + m;
  // 只保存两行 LCS（n,m ≤ maxDiffUnits），数值 ≤1200，Uint16 足够。
  let prev = new Uint16Array(m + 1);
  let cur = new Uint16Array(m + 1);
  for (let i = 1; i <= n; i += 1) {
    const ai = a[pre + i - 1];
    for (let j = 1; j <= m; j += 1) {
      if (ai === b[pre + j - 1]) cur[j] = prev[j - 1] + 1;
      else cur[j] = prev[j] >= cur[j - 1] ? prev[j] : cur[j - 1];
    }
    const swap = prev; prev = cur; cur = swap;
  }
  const lcs = prev[m];
  return n + m - 2 * lcs;
}

function manifestFileSignature(manifest) {
  if (!manifest || !Array.isArray(manifest.files)) return null;
  const map = new Map();
  for (const f of manifest.files) {
    if (!f || typeof f.path !== 'string' || typeof f.hash !== 'string') return null;
    map.set(f.path, f.hash);
  }
  return map;
}

function manifestsDiffer(beforeManifest, afterManifest) {
  const before = manifestFileSignature(beforeManifest);
  const after = manifestFileSignature(afterManifest);
  if (!before || !after) return null;
  if (before.size !== after.size) return true;
  for (const [path, hash] of before) if (after.get(path) !== hash) return true;
  return false;
}

/**
 * 新版本摘要：只有真正读到两个完整快照时才做文字/文件比较。
 * 返回固定中性文案，不把推断写成事实。
 */
export function summarizeVersionChange({ store, artifactId, previous, current }) {
  if (!previous) return '初始版本';
  if (!store || !current) return '更新了页面内容';
  let resourceChanged = null;
  let changedTextLines = null;
  const beforeManifest = store.readManifest(artifactId, previous.revision);
  const afterManifest = store.readManifest(artifactId, current.revision);
  if (beforeManifest && afterManifest) resourceChanged = manifestsDiffer(beforeManifest, afterManifest);
  if (previous.state === 'complete' && current.state === 'complete'
    && beforeManifest && afterManifest
    && /\.html?$/i.test(previous.entryName) && /\.html?$/i.test(current.entryName)) {
    const beforeText = store.readTextEntry(artifactId, previous.revision, previous.entryName);
    const afterText = store.readTextEntry(artifactId, current.revision, current.entryName);
    if (beforeText && afterText) {
      changedTextLines = countChangedTextLines(extractVisibleText(beforeText.text), extractVisibleText(afterText.text));
    }
  }
  if (changedTextLines !== null && changedTextLines > 0) return `更新了 ${changedTextLines} 处文字`;
  if (resourceChanged === true) return '更新了页面资源';
  return '更新了页面内容';
}
