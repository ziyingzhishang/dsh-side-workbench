// @local/workbench-core 的随包快照（vendor 副本）。
// 为了让 `npm pack` 出的 tarball 在干净目录解包后无需 registry 即可导入，
// 这里复制了一份 workbench-core 纯状态核心源码；发布前请与
// packages/workbench-core 保持同步（该目录是权威来源）。
// R3-5：共享案台协议/上限/修订校验的唯一来源（纯状态，无 DSH/DOM/fs 依赖）。
// 修改本文件后，请在仓库根运行 `npm run sync:protocol`，同步生成：
//   - packages/dsh-workbench/review/src/protocol.mjs（逐字副本）
//   - packages/dsh-workbench/client-m2.js 中的内嵌协议块（仅去掉 export）
//   - packages/dsh-workbench/vendor/workbench-core/protocol.js 与 index.js（vendor 副本）
//   - packages/dsh-workbench/review-assets/review-shell.js（经由主包 review/src/build.mjs）
// 不要手动修改生成副本；`node packages/dsh-workbench/verify-r3m1-protocol.mjs` 检查漂移。

// M6f 批次消息：用户看到的是目标、自己的批注与改动意图；回执协议放在会话的隐藏指令中。
// 回执以 1 起始的 ref 对应批注顺序，仍可附加 change（改稿建议），逐条经用户确认后写回入口 HTML。

export const BATCH_OPEN_PREFIX = '[[M5D_BATCH ';
export const BATCH_CLOSE = '[[/M5D_BATCH]]';
export const REPLY_SCHEMA_HINT = '{"items":[{"ref":1,"reply":"对这条批注的回应或改动说明","change":{"edits":[{"oldText":"入口 HTML 中需改写的原文（必须精确唯一匹配）","newText":"改写后的文字"}]}}]}';

/** 改稿建议的硬上限：防止单条回执携带超大或多到失控的改写。 */
export const CHANGE_LIMITS = { maxEdits: 8, maxOldChars: 64000, maxNewChars: 64000, maxTotalChars: 192000 };

/** 当前修订号必须是 sha256 摘要的 rv-<64位hex>；与 Host 的 makeRevisionId 一致。 */
export function isValidBaseRevision(value) {
  return typeof value === 'string' && /^rv-[0-9a-f]{64}$/.test(value);
}

/**
 * 展示层判定：一条「待应用」建议是否基于旧修订。
 * 只影响提示，不改写 changeStatus；服务端 CAS 仍然是最终裁决。
 */
export function isChangeBasedOnOldRevision(note, currentRevision) {
  if (!note || note.changeStatus !== 'ready' || !note.change || typeof note.change !== 'object') return false;
  return isValidBaseRevision(note.change.baseRevision)
    && isValidBaseRevision(currentRevision)
    && note.change.baseRevision !== currentRevision;
}

/**
 * 规范化一条改稿建议。返回 { baseRevision, edits:[{oldText,newText}] }，任一不合法则返回 null。
 * 严格校验：对象/数组/字符串形状、单条与总长度、baseRevision 格式、至少一项实际有变化。
 * 原始 baseRevision 缺失或非法时用 fallbackBaseRevision 补；fallback 也非法则拒绝。
 */
export function normalizeChange(raw, fallbackBaseRevision) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!Array.isArray(raw.edits)) return null;
  if (raw.edits.length === 0 || raw.edits.length > CHANGE_LIMITS.maxEdits) return null;
  const baseRevision = isValidBaseRevision(raw.baseRevision)
    ? raw.baseRevision
    : isValidBaseRevision(fallbackBaseRevision) ? fallbackBaseRevision : null;
  if (!baseRevision) return null;
  const edits = [];
  let total = 0;
  for (const edit of raw.edits) {
    if (!edit || typeof edit !== 'object' || Array.isArray(edit)) return null;
    if (typeof edit.oldText !== 'string' || edit.oldText.length === 0) return null;
    if (edit.oldText.length > CHANGE_LIMITS.maxOldChars) return null;
    if (typeof edit.newText !== 'string') return null;
    if (edit.newText.length > CHANGE_LIMITS.maxNewChars) return null;
    total += edit.oldText.length + edit.newText.length;
    if (total > CHANGE_LIMITS.maxTotalChars) return null;
    edits.push({ oldText: edit.oldText, newText: edit.newText });
  }
  if (!edits.some((edit) => edit.oldText !== edit.newText)) return null;
  return { baseRevision, edits };
}

export function batchOpen(batchId) {
  return BATCH_OPEN_PREFIX + batchId + ']]';
}

function targetKindLabel(note) {
  const anchor = note && note.anchor && typeof note.anchor === 'object' ? note.anchor : {};
  const kind = note.kind || anchor.kind || '';
  if (kind === 'text') return '文字';
  const tag = String(anchor.tag || '').toLowerCase();
  if (/^h[1-6]$/.test(tag)) return '标题';
  if (tag === 'p') return '段落';
  if (tag === 'button') return '按钮';
  if (tag === 'a') return '链接';
  if (tag === 'img') return '图片';
  if (tag === 'li') return '列表项';
  return '元素';
}

function targetText(note) {
  const anchor = note && note.anchor && typeof note.anchor === 'object' ? note.anchor : {};
  const raw = String(anchor.excerpt || anchor.label || note.label || '').replace(/\s+/g, ' ').trim();
  return raw.length > 240 ? raw.slice(0, 239) + '…' : raw;
}

const CHAT_SEGMENTER = typeof Intl !== 'undefined' && Intl.Segmenter
  ? new Intl.Segmenter('zh', { granularity: 'word' })
  : null;

/** 估算文本在输入框里的可见列宽：半角约半列，全角一列。 */
export function chatUnits(text) {
  return [...String(text)].reduce((sum, ch) => sum + (ch.codePointAt(0) <= 0xff ? 0.55 : 1), 0);
}

/**
 * 按输入框实时的内容列宽预先折行。原生 textarea 软换行会回到最左边，
 * 这里让续行保留同样的缩进，编号与批注内容一眼可分。插入时定格。
 */
export function wrapForConversation(text, maxUnits = 34) {
  const budget = Math.max(12, Number.isFinite(maxUnits) ? maxUnits : 34);
  const closingPunctuation = /^[，。、；：？！）】》」』”’…,.!?;:)]/u;
  const wrapped = [];
  for (const paragraph of String(text).split(/\r?\n/)) {
    if (!paragraph.trim()) { wrapped.push(''); continue; }
    const pieces = CHAT_SEGMENTER
      ? [...CHAT_SEGMENTER.segment(paragraph)].map((item) => item.segment)
      : [...paragraph];
    let line = '';
    let width = 0;
    for (const piece of pieces) {
      const pieceWidth = chatUnits(piece);
      if (line && width + pieceWidth > budget) {
        if (closingPunctuation.test(piece) && width + pieceWidth <= budget + 2.25) {
          line += piece;
          width += pieceWidth;
          continue;
        }
        wrapped.push(line.trimEnd());
        line = '';
        width = 0;
      }
      if (!line && !piece.trim()) continue;
      line += piece;
      width += pieceWidth;
    }
    if (line.trim()) wrapped.push(line.trimEnd());
  }
  return wrapped;
}

/**
 * 写入主窗输入框的可见批次消息：只含成果、编号目标、用户批注。
 * 不再附带重复的性格化收尾或内部标记；身份与配对由本地批次记录和文本指纹完成。
 * chatLineUnits 由宿主按主窗输入框实时宽度给出，未给时采用保守的 34 列。
 */
export function buildBatchMessage(batchId, notes, options = {}) {
  const artifact = options.artifact && typeof options.artifact === 'object' ? options.artifact : {};
  const title = options.title || artifact.title || '当前成果';
  const budget = Number.isFinite(options.chatLineUnits)
    ? Math.max(16, Math.floor(options.chatLineUnits)) : 34;
  const lines = [];
  lines.push(`关于《${title}》，我想调整${notes.length > 1 ? '这几处' : '这一处'}：`);
  lines.push('');
  for (let index = 0; index < notes.length; index += 1) {
    const note = notes[index];
    const text = targetText(note);
    const target = targetKindLabel(note) + (text ? `「${text}」` : '（无可见文字）');
    lines.push(`${index + 1}. ${target}`);
    const commentLines = wrapForConversation(note.comment || '', budget - 3.2);
    for (const commentLine of commentLines) lines.push(`   ${commentLine}`);
  }
  return lines.join('\n');
}

/** 返回文本中所有顶层平衡的 JSON 对象文本（按出现顺序）。 */
export function balancedJsonCandidates(text) {
  const source = String(text || '');
  const out = [];
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] !== '{') continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let j = i; j < source.length; j += 1) {
      const ch = source[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) { end = j; break; }
      }
    }
    if (end !== -1) {
      out.push(source.slice(i, end + 1));
      i = end;
    }
  }
  return out;
}

function normalizeItems(items, batchId, allowedNoteIds, fallbackBaseRevision) {
  const result = [];
  if (!Array.isArray(items)) return result;
  const allowed = new Set(allowedNoteIds || []);
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    let noteId = typeof item.noteId === 'string' ? item.noteId.trim() : '';
    const ref = Number.isInteger(item.ref) ? item.ref : null;
    if (!noteId && ref !== null && ref >= 1 && ref <= allowedNoteIds.length) {
      noteId = allowedNoteIds[ref - 1];
    }
    if (!noteId) continue;
    if (allowed.size && !allowed.has(noteId)) continue;
    const reply = typeof item.reply === 'string' ? item.reply.trim() : '';
    const entry = { noteId, reply, needsConfirmation: item.needsConfirmation !== false };
    const change = normalizeChange(item.change, fallbackBaseRevision);
    if (change) entry.change = change;
    result.push(entry);
  }
  return result;
}

/**
 * 从一段助手文本中解析属于 batch 的回执。
 * 主格式：{"items":[{"ref":1,"reply":"...","change":{...}}]}；ref 为批注在用户消息中的序号。
 * 兼容旧 noteId / batchId 回执；也容忍模型把 JSON 放进 Markdown code fence。
 * 第 4 参 opts.baseRevision 作为 change 缺失 baseRevision 时的兜底修订。
 */
export function parseReplyItems(text, batchId, allowedNoteIds = [], opts = {}) {
  const source = String(text || '');
  const fallbackBaseRevision = opts && typeof opts.baseRevision === 'string' ? opts.baseRevision : null;
  const merged = new Map();
  for (const candidate of balancedJsonCandidates(source)) {
    let parsed;
    try { parsed = JSON.parse(candidate); } catch { continue; }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) continue;
    const hasBatch = typeof parsed.batchId === 'string' && parsed.batchId.trim().length > 0;
    if (hasBatch && parsed.batchId.trim() !== batchId) continue;
    const normalized = normalizeItems(parsed.items, batchId, allowedNoteIds, fallbackBaseRevision);
    if (!normalized.length) continue;
    if (!hasBatch && allowedNoteIds && allowedNoteIds.length) {
      const allowed = new Set(allowedNoteIds);
      if (!normalized.every((item) => allowed.has(item.noteId))) continue;
    }
    for (const item of normalized) merged.set(item.noteId, item);
  }
  if (!merged.size) {
    // 兜底：模型没有输出 JSON，而是逐行写 [NOTE:n-1-1] 回应。
    const lineRe = /\[(?:M5D_NOTE|NOTE)[:\s：]+([A-Za-z0-9_-]+)\]\s*([^\n]+)/g;
    let match;
    while ((match = lineRe.exec(source))) {
      const noteId = match[1];
      if (allowedNoteIds && allowedNoteIds.length && !allowedNoteIds.includes(noteId)) continue;
      merged.set(noteId, { noteId, reply: match[2].trim(), needsConfirmation: true });
    }
  }
  return [...merged.values()];
}

/** 在当前批次里，某条用户节点是否包含该批次的唯一标记。 */
export function containsBatchMarker(text, batchId) {
  return String(text || '').includes(batchOpen(batchId));
}
