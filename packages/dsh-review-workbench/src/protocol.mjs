// M5d 批次消息协议：与 DOM/React 无关的纯函数，可单独在 Node 中做单测。
// 用户消息包含 [[M5D_BATCH b-1]] … [[/M5D_BATCH]]，回复约定为一个带 batchId/items 的 JSON 对象。

export const BATCH_OPEN_PREFIX = '[[M5D_BATCH ';
export const BATCH_CLOSE = '[[/M5D_BATCH]]';
export const REPLY_SCHEMA_HINT = '{"batchId":"b-1","items":[{"noteId":"n-1-1","reply":"对这条批注的回应或改动说明","needsConfirmation":true}]}';

export function batchOpen(batchId) {
  return BATCH_OPEN_PREFIX + batchId + ']]';
}

export function buildBatchMessage(batchId, notes, options = {}) {
  const batchNumber = Number.isFinite(options.batchNumber) && options.batchNumber > 0 ? options.batchNumber : 1;
  const artifact = options.artifact && typeof options.artifact === 'object' ? options.artifact : {};
  const title = options.title || artifact.title || '当前成果';
  const entryName = options.entryName || artifact.entryName || '';
  const lines = [];
  lines.push(batchOpen(batchId));
  lines.push(`共享案台 · 第 ${batchNumber} 批成果评审，共 ${notes.length} 条批注。请逐条处理，不要遗漏 noteId。`);
  lines.push(`成果：${title}${entryName ? `（${entryName}）` : ''}`);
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
  lines.push(REPLY_SCHEMA_HINT.replace('b-1', batchId).replace('n-1-1', notes[0] ? notes[0].id : 'n-1-1'));
  lines.push('```');
  lines.push('要求：每个 noteId 必须原样返回；未处理或无法处理的批注也请给出 reply 并说明；needsConfirmation 固定为 true，由我在案台里确认。');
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

function normalizeItems(items, batchId, allowedNoteIds) {
  const result = [];
  if (!Array.isArray(items)) return result;
  const allowed = new Set(allowedNoteIds || []);
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const noteId = typeof item.noteId === 'string' ? item.noteId.trim() : '';
    if (!noteId) continue;
    if (allowed.size && !allowed.has(noteId)) continue;
    const reply = typeof item.reply === 'string' ? item.reply.trim() : '';
    result.push({ noteId, reply, needsConfirmation: item.needsConfirmation !== false });
  }
  return result;
}

/**
 * 从一段助手文本中解析属于 batch 的回执。
 * 主格式：{"batchId":"b-1","items":[{"noteId":"n-1-1","reply":"..."}]}
 * 容错：模型省略 batchId，但 items 中 noteId 全属于本批；或模型把 JSON 放进 Markdown code fence。
 */
export function parseReplyItems(text, batchId, allowedNoteIds = []) {
  const source = String(text || '');
  const merged = new Map();
  for (const candidate of balancedJsonCandidates(source)) {
    let parsed;
    try { parsed = JSON.parse(candidate); } catch { continue; }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) continue;
    const hasBatch = typeof parsed.batchId === 'string' && parsed.batchId.trim().length > 0;
    if (hasBatch && parsed.batchId.trim() !== batchId) continue;
    const normalized = normalizeItems(parsed.items, batchId, allowedNoteIds);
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
