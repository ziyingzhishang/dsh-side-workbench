// 共享案台 M4a：本机修订快照（只读）。
// 快照落在 side-workbench 自己的目录，不进入 storage JSON；只保留最近若干修订。
// 快照捕获是尽力而为：超过安全上限或写入失败时明确返回 incomplete，绝不用当前版本冒充旧版。

import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, renameSync, rmSync, existsSync } from 'node:fs';
import { join, resolve, relative, sep } from 'node:path';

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
const SAFE_REASON = new Set(['too-many-files', 'too-large', 'write-failed', 'not-stored', 'missing-snapshot', 'invalid-snapshot']);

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

function assertSlots(files) {
  if (!Array.isArray(files) || files.length === 0) return { ok: false, reason: 'write-failed', fileCount: 0, totalBytes: 0 };
  let totalBytes = 0;
  for (const f of files) {
    if (!f || !isSafeSnapshotRel(f.rel) || !Buffer.isBuffer(f.content)) {
      return { ok: false, reason: 'write-failed', fileCount: files.length, totalBytes: 0 };
    }
    totalBytes += f.content.length;
    if (typeof f.hash !== 'string' || !/^[0-9a-f]{64}$/.test(f.hash)) return { ok: false, reason: 'write-failed', fileCount: files.length, totalBytes };
    if (createHash('sha256').update(f.content).digest('hex') !== f.hash) return { ok: false, reason: 'write-failed', fileCount: files.length, totalBytes };
  }
  if (files.length > HISTORY_POLICY.maxFiles) return { ok: false, reason: 'too-many-files', fileCount: files.length, totalBytes };
  if (totalBytes > HISTORY_POLICY.maxSnapshotBytes) return { ok: false, reason: 'too-large', fileCount: files.length, totalBytes };
  return { ok: true, totalBytes, fileCount: files.length };
}

/** 从管理器已读出的文件集合写一份快照。返回可公开的捕获结果，不抛文件系统异常。 */
export class HistoryStore {
  constructor({ root, now = Date.now, policy = HISTORY_POLICY }) {
    if (typeof root !== 'string' || root === '') throw new Error('history root required');
    this.root = resolve(root);
    this._now = now;
    this.policy = policy;
  }

  _dirStats() { return { fileCount: 0, totalBytes: 0 }; }

  capture({ artifactId, revision, entryName, files, at }) {
    const info = assertSlots(files);
    if (!info.ok) return { state: 'incomplete', reason: sanitizeReason(info.reason), fileCount: info.fileCount || 0, totalBytes: info.totalBytes || 0 };
    if (!isSafeSnapshotRel(entryName) || !files.some((f) => f.rel === entryName)) {
      return { state: 'incomplete', reason: 'write-failed', fileCount: info.fileCount, totalBytes: info.totalBytes };
    }
    let dir;
    let temp;
    try {
      dir = revisionDir(this.root, artifactId, revision);
      const parent = pathUnder(this.root, artifactId, 'revisions');
      const tmpParent = pathUnder(this.root, artifactId, 'tmp');
      mkdirSync(parent, { recursive: true, mode: 0o700 });
      mkdirSync(tmpParent, { recursive: true, mode: 0o700 });
      temp = join(tmpParent, `cap-${randomBytes(6).toString('hex')}`);
      mkdirSync(temp, { recursive: true, mode: 0o700 });
      const manifestFiles = [];
      for (const f of files) {
        const blobName = f.hash;
        // 同名内容合并；每个临时目录独立，稍后整体改名，读到的清单和对象总是一起出现。
        writeFileSync(join(temp, blobName), f.content, { mode: 0o600 });
        manifestFiles.push({ path: f.rel, hash: f.hash, size: f.content.length });
      }
      manifestFiles.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      const manifest = {
        schemaVersion: 1, artifactId, revision, entryName,
        capturedAt: typeof at === 'number' && Number.isFinite(at) ? at : this._now(),
        files: manifestFiles, fileCount: manifestFiles.length, totalBytes: info.totalBytes,
      };
      writeFileSync(join(temp, 'manifest.json'), JSON.stringify(manifest), { mode: 0o600 });
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
      renameSync(temp, dir);
      temp = null;
      return { state: 'complete', reason: null, fileCount: info.fileCount, totalBytes: info.totalBytes, capturedAt: manifest.capturedAt };
    } catch {
      return { state: 'incomplete', reason: 'write-failed', fileCount: info.fileCount, totalBytes: info.totalBytes };
    } finally {
      if (temp) { try { rmSync(temp, { recursive: true, force: true }); } catch { /* 清理失败忽略 */ } }
    }
  }

  readManifest(artifactId, revision) {
    let dir;
    try { dir = revisionDir(this.root, artifactId, revision); } catch { return null; }
    let m;
    try { m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')); } catch { return null; }
    if (!m || m.schemaVersion !== 1 || m.artifactId !== artifactId || m.revision !== revision) return null;
    if (!isSafeSnapshotRel(m.entryName)) return null;
    if (!Array.isArray(m.files) || m.files.length === 0 || m.files.length > this.policy.maxFiles) return null;
    if (typeof m.totalBytes !== 'number' || m.totalBytes < 0 || m.totalBytes > this.policy.maxSnapshotBytes) return null;
    let total = 0;
    for (const f of m.files) {
      if (!f || !isSafeSnapshotRel(f.path) || typeof f.hash !== 'string' || !/^[0-9a-f]{64}$/.test(f.hash)) return null;
      if (typeof f.size !== 'number' || !Number.isFinite(f.size) || f.size < 0) return null;
      total += f.size;
    }
    if (total !== m.totalBytes) return null;
    return m;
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
    try {
      const buffer = readFileSync(join(dir, item.hash));
      if (buffer.length !== item.size) return null;
      if (createHash('sha256').update(buffer).digest('hex') !== item.hash) return null;
      return { buffer, path: item.path, manifest };
    } catch { return null; }
  }

  readTextEntry(artifactId, revision, entryName) {
    const m = this.readManifest(artifactId, revision);
    if (!m) return null;
    const entry = this.readEntry(artifactId, revision, entryName === undefined ? m.entryName : entryName);
    if (!entry) return null;
    return { text: entry.buffer.toString('utf8'), manifest: m };
  }

  removeRevision(artifactId, revision) {
    try {
      if (!WB_RE.test(artifactId) || !REV_RE.test(revision)) return;
      rmSync(revisionDir(this.root, artifactId, revision), { recursive: true, force: true });
    } catch { /* 清理失败不影响当前画面，最多留占空间 */ }
  }

  removeArtifact(artifactId) {
    try {
      if (!WB_RE.test(artifactId)) return;
      rmSync(pathUnder(this.root, artifactId), { recursive: true, force: true });
    } catch { /* 同上 */ }
  }

  /** 只读体检用：列出根下实际存在的修订目录名（不解析，不公开路径）。 */
  listRevisionDirs(artifactId) {
    try {
      return readdirSync(pathUnder(this.root, artifactId, 'revisions'), { withFileTypes: true })
        .filter((d) => d.isDirectory() && REV_RE.test(d.name)).map((d) => d.name);
    } catch { return []; }
  }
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
  const mapBefore = new Map(before.files.map((f) => [f.path, f.hash]));
  const mapAfter = new Map(after.files.map((f) => [f.path, f.hash]));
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
