// M5d 批次消息协议：与 DOM/React 无关的纯函数，可单独在 Node 中做单测。
// 用户消息包含 [[M5D_BATCH b-1]] … [[/M5D_BATCH]]，回复约定为一个带 batchId/items 的 JSON 对象。
// M6a：回执可附加 change（改稿建议），逐条经用户确认后写回入口 HTML；见 normalizeChange。

export const BATCH_OPEN_PREFIX = '[[M5D_BATCH ';
export const BATCH_CLOSE = '[[/M5D_BATCH]]';
export const REPLY_SCHEMA_HINT = '{"batchId":"b-1","items":[{"noteId":"n-1-1","reply":"对这条批注的回应或改动说明","needsConfirmation":true,"change":{"baseRevision":"rv-<64位hex>","edits":[{"oldText":"入口 HTML 中需改写的原文（必须精确唯一匹配）","newText":"改写后的文字"}]}}]}';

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

export function buildBatchMessage(batchId, notes, options = {}) {
  const batchNumber = Number.isFinite(options.batchNumber) && options.batchNumber > 0 ? options.batchNumber : 1;
  const artifact = options.artifact && typeof options.artifact === 'object' ? options.artifact : {};
  const title = options.title || artifact.title || '当前成果';
  const entryName = options.entryName || artifact.entryName || '';
  const baseRevision = isValidBaseRevision(options.baseRevision) ? options.baseRevision : null;
  const lines = [];
  lines.push(batchOpen(batchId));
  lines.push(`共享案台 · 第 ${batchNumber} 批成果评审，共 ${notes.length} 条批注。请逐条处理，不要遗漏 noteId。`);
  lines.push(`成果：${title}${entryName ? `（${entryName}）` : ''}`);
  if (baseRevision) lines.push(`当前修订：${baseRevision}（改写建议仅针对此修订的入口 HTML）`);
  lines.push('');
  lines.push('批注清单：');
  for (const note of notes) {
    const anchor = (note.anchor && note.anchor.selector) || note.targetId || 'unknown';
    const label = (note.anchor && note.anchor.label) || note.label || '元素';
    lines.push(`- noteId=${note.id} | anchor=${anchor}（${label}）`);
    lines.push(`  批注：${String(note.comment).replace(/\r?\n/g, '\n  ')}`);
  }
  lines.push(BATCH_CLOSE);
  lines.push('');
  lines.push('请仅输出一个 JSON 代码块，不要输出其他文字。格式：');
  lines.push('```json');
  let schemaHint = REPLY_SCHEMA_HINT.replace('b-1', batchId).replace('n-1-1', notes[0] ? notes[0].id : 'n-1-1');
  if (baseRevision) schemaHint = schemaHint.replace('rv-<64位hex>', baseRevision);
  lines.push(schemaHint);
  lines.push('```');
  lines.push('要求：每个 noteId 必须原样返回；未处理或无法处理的批注也请给出 reply 并说明；needsConfirmation 固定为 true，由我在案台里确认。若某条批注确实需要改稿，才在对应 item 里加 change：baseRevision 固定为上面的当前修订；edits 中的 oldText 必须与入口 HTML 中的原文精确且唯一匹配，newText 为改写后的文字；仅建议必要改稿，不得直接修改任何文件，只支持改写入口 HTML（不支持 CSS/JS/资源），无改稿则省略 change 字段，应用前由用户逐条确认。');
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
    const noteId = typeof item.noteId === 'string' ? item.noteId.trim() : '';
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
 * 主格式：{"batchId":"b-1","items":[{"noteId":"n-1-1","reply":"...","change":{...}}]}
 * 容错：模型省略 batchId，但 items 中 noteId 全属于本批；或模型把 JSON 放进 Markdown code fence。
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
