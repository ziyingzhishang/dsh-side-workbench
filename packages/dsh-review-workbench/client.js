/* @local/dsh-review-workbench · DSH 客户端（由 src/build.mjs 生成） */
window.__ModuleLoader__.load({
  id: "@local/dsh-review-workbench",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
// M5d 批次消息协议：与 DOM/React 无关的纯函数，可单独在 Node 中做单测。
// 用户消息包含 [[M5D_BATCH b-1]] … [[/M5D_BATCH]]，回复约定为一个带 batchId/items 的 JSON 对象。
// M6a：回执可附加 change（改稿建议），逐条经用户确认后写回入口 HTML；见 normalizeChange。

const BATCH_OPEN_PREFIX = '[[M5D_BATCH ';
const BATCH_CLOSE = '[[/M5D_BATCH]]';
const REPLY_SCHEMA_HINT = '{"batchId":"b-1","items":[{"noteId":"n-1-1","reply":"对这条批注的回应或改动说明","needsConfirmation":true,"change":{"baseRevision":"rv-<64位hex>","edits":[{"oldText":"入口 HTML 中需改写的原文（必须精确唯一匹配）","newText":"改写后的文字"}]}}]}';

/** 改稿建议的硬上限：防止单条回执携带超大或多到失控的改写。 */
const CHANGE_LIMITS = { maxEdits: 8, maxOldChars: 64000, maxNewChars: 64000, maxTotalChars: 192000 };

/** 当前修订号必须是 sha256 摘要的 rv-<64位hex>；与 Host 的 makeRevisionId 一致。 */
function isValidBaseRevision(value) {
  return typeof value === 'string' && /^rv-[0-9a-f]{64}$/.test(value);
}

/**
 * 展示层判定：一条「待应用」建议是否基于旧修订。
 * 只影响提示，不改写 changeStatus；服务端 CAS 仍然是最终裁决。
 */
function isChangeBasedOnOldRevision(note, currentRevision) {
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
function normalizeChange(raw, fallbackBaseRevision) {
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

function batchOpen(batchId) {
  return BATCH_OPEN_PREFIX + batchId + ']]';
}

function buildBatchMessage(batchId, notes, options = {}) {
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
function balancedJsonCandidates(text) {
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
function parseReplyItems(text, batchId, allowedNoteIds = [], opts = {}) {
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
function containsBatchMarker(text, batchId) {
  return String(text || '').includes(batchOpen(batchId));
}

/* DSH 生产插件客户端：输入区 dock + 右栏审阅页 + 跨帧桥 + 主窗 DOM 回执同步。 */
const REVIEW_CHANNEL = 'dsh-review-bridge';
const REVIEW_TAB_KIND = 'dsh-review-workbench-review';
const REVIEW_TAB_ID = 'dsh-review-workbench:review';
const REVIEW_DOCK_ID = 'dsh-review-workbench:input-dock';
const reviewCache = new Map();
const activeFrames = new Map();
const reviewListeners = new Set();
const reviewBatchTimers = new Map();
let reviewVersion = 0;
let chatObserver = null;
let domSyncTimer = 0;
let observerRetry = 0;
let pluginContext = null;

function normalizeReviewSessionId(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : 'default';
}
function reviewKey(sessionId, artifactId) { return sessionId + '\u0000' + artifactId; }
function reviewNotify() {
  reviewVersion += 1;
  for (const listener of [...reviewListeners]) {
    try { listener(); } catch (error) { console.error('[dsh-review-workbench] listener failed', error); }
  }
}
function useReviewVersion() {
  const [, setTick] = React.useReducer((value) => value + 1, 0);
  React.useEffect(() => {
    const listener = () => setTick((value) => value + 1);
    reviewListeners.add(listener);
    return () => { reviewListeners.delete(listener); };
  }, []);
  return reviewVersion;
}
function cloneReviewValue(value) { return JSON.parse(JSON.stringify(value)); }
const reviewActionsBySession = new Map();
function rememberReviewActions(sessionId, actions) {
  const sid = normalizeReviewSessionId(sessionId);
  if (sid && actions && typeof actions.setDraft === 'function' && typeof actions.submit === 'function') {
    reviewActionsBySession.set(sid, actions);
  }
}
function getReviewActions(sessionId) {
  return reviewActionsBySession.get(normalizeReviewSessionId(sessionId)) || null;
}
function getReviewSnapshot(sessionId, artifactId) {
  if (!artifactId) return null;
  return reviewCache.get(reviewKey(sessionId, artifactId)) || null;
}
function reviewUrlFor(artifactUrl) {
  if (typeof artifactUrl !== 'string' || !artifactUrl) return null;
  try {
    const url = new URL(artifactUrl);
    if (!url.pathname.includes('/__wb_shell__/shell.html')) return null;
    url.pathname = url.pathname.replace('/__wb_shell__/shell.html', '/__wb_shell__/review.html');
    return url.toString();
  } catch { return null; }
}
function artifactContentUrlFor(artifactUrl, artifact) {
  if (typeof artifactUrl !== 'string' || !artifactUrl || !artifact || typeof artifact.entryName !== 'string') return null;
  try {
    const url = new URL(artifactUrl);
    if (!url.pathname.endsWith('/__wb_shell__/shell.html')) return null;
    const parts = artifact.entryName.split('/');
    if (!parts.length || parts.some((part) => !part || part === '.' || part === '..')) return null;
    const safe = parts.map((part) => encodeURIComponent(part)).join('/');
    return new URL('../' + safe + '?wb-shell=1', url).toString();
  } catch { return null; }
}
function reviewVersionLabel(artifact) {
  if (!artifact) return '';
  const title = artifact.title || artifact.entryName || artifact.id || '当前成果';
  const revision = typeof artifact.revision === 'string' ? artifact.revision.replace(/^rv-/, '').slice(0, 8) : '';
  return revision ? title + ' · ' + revision : title;
}
function acceptReviewSnapshot(sessionId, artifactId, raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.notes) || !Array.isArray(raw.batches)) return;
  const snapshot = cloneReviewValue(raw);
  // 父窗在写回成功后是 changeStatus/appliedRevision/writeback 的权威来源；旧 iframe 的
  // 状态回传不能把已应用状态覆盖回 ready（防旧修订覆盖竞态）。
  const existing = reviewCache.get(reviewKey(sessionId, artifactId));
  if (existing && Array.isArray(existing.notes)) {
    const prevById = new Map(existing.notes.filter((n) => n && n.id).map((n) => [n.id, n]));
    snapshot.notes = snapshot.notes.map((incoming) => {
      if (!incoming || typeof incoming !== 'object') return incoming;
      const prev = prevById.get(incoming.id);
      if (prev && prev.changeStatus === 'applied' && prev.appliedRevision && incoming.changeStatus !== 'applied') {
        return {
          ...incoming,
          change: prev.change,
          changeStatus: prev.changeStatus,
          changeMessage: prev.changeMessage,
          appliedRevision: prev.appliedRevision,
          appliedAt: prev.appliedAt,
          writebackId: prev.writebackId,
        };
      }
      return incoming;
    });
    if (existing.writeback && existing.writeback.last && existing.writeback.last.id
      && (!snapshot.writeback || !snapshot.writeback.last || !snapshot.writeback.last.id)) {
      snapshot.writeback = existing.writeback;
    }
  }
  snapshot.sessionId = sessionId;
  snapshot.artifactId = artifactId;
  reviewCache.set(reviewKey(sessionId, artifactId), snapshot);
  reviewNotify();
}
function postReviewSync(sessionId, artifactId, payload) {
  const entry = activeFrames.get(sessionId);
  if (!entry || entry.artifactId !== artifactId) return;
  const frame = entry.getFrame();
  if (!frame || !frame.contentWindow) return;
  try {
    frame.contentWindow.postMessage({ channel: REVIEW_CHANNEL, type: 'sync', sessionId, artifactId, payload }, entry.origin);
  } catch (error) { console.error('[dsh-review-workbench] sync post failed', error); }
}
function clearReviewBatchTimer(batchId) {
  const timer = reviewBatchTimers.get(batchId);
  if (timer) { clearTimeout(timer); reviewBatchTimers.delete(batchId); }
}
function scheduleReviewSubmitTimeout(sessionId, artifactId, batchId) {
  clearReviewBatchTimer(batchId);
  const timer = setTimeout(() => {
    reviewBatchTimers.delete(batchId);
    const snapshot = getReviewSnapshot(sessionId, artifactId);
    const batch = snapshot && snapshot.batches.find((item) => item.id === batchId);
    if (!batch || batch.status !== 'sending') return;
    batch.status = 'error';
    batch.error = '未在聊天记录里观察到本批用户消息；草稿可能没有被宿主接受';
    for (const note of snapshot.notes) {
      if (batch.noteIds.includes(note.id) && note.status === 'sending') note.status = 'draft';
    }
    reviewNotify();
    postReviewSync(sessionId, artifactId, {
      batch: { id: batchId, status: 'error', error: batch.error },
      notes: batch.noteIds.map((noteId) => ({ noteId, status: 'draft' })),
    });
  }, 8000);
  reviewBatchTimers.set(batchId, timer);
}
function markReviewSubmitFailed(sessionId, artifactId, batchId, error) {
  clearReviewBatchTimer(batchId);
  const snapshot = getReviewSnapshot(sessionId, artifactId);
  const batch = snapshot && snapshot.batches.find((item) => item.id === batchId);
  if (!batch) return;
  batch.status = 'error';
  batch.error = String(error || '提交未完成');
  for (const note of snapshot.notes) {
    if (batch.noteIds.includes(note.id) && ['sending', 'sent'].includes(note.status)) note.status = 'draft';
  }
  reviewNotify();
}

async function reviewWritebackPost(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok || !data || data.ok !== true) {
    const error = data && data.error ? data.error : null;
    const code = error && error.code ? error.code : '';
    const message = error && error.message ? error.message : ('写回失败（HTTP ' + response.status + '）');
    return { ok: false, error: message, errorCode: code };
  }
  return { ok: true, data };
}

function reviewM2Refresh() {
  if (typeof window !== 'undefined') {
    try { window.dispatchEvent(new CustomEvent('dsh-review-workbench:refresh-m2')); } catch { /* ignore */ }
  }
}

async function handleReviewWritebackApply(data, source, origin, current) {
  const requestId = typeof data.requestId === 'string' ? data.requestId : '';
  const noteId = typeof data.noteId === 'string' ? data.noteId : '';
  const reply = (payload) => {
    try { source.postMessage({ channel: REVIEW_CHANNEL, type: 'writeback-result', requestId, ...payload }, origin); }
    catch (error) { console.error('[dsh-review-workbench] writeback-result post failed', error); }
  };
  if (!requestId || !noteId) { reply({ operation: 'apply', ok: false, noteId, error: '写回请求内容不完整' }); return; }
  const snapshot = getReviewSnapshot(current.sessionId, current.artifactId);
  const note = snapshot && snapshot.notes.find((item) => item.id === noteId);
  if (!snapshot || !note || !note.change || !Array.isArray(note.change.edits) || !note.change.edits.length) {
    reply({ operation: 'apply', ok: false, noteId, error: '该批注没有可应用的改稿建议，请重新载入' }); return;
  }
  const baseRevision = note.change.baseRevision;
  const edits = note.change.edits;
  try {
    const result = await reviewWritebackPost('/api/dsh-workbench/m2/writeback/apply', {
      sessionId: current.sessionId, artifactId: current.artifactId, noteId, baseRevision, edits,
    });
    if (!result.ok) {
      const code = result.errorCode || '';
      const changeStatus = (code === 'WRITEBACK_BASE_STALE' || code === 'WRITEBACK_CONFLICT') ? 'conflict' : 'error';
      note.changeStatus = changeStatus;
      note.changeMessage = result.error;
      reviewNotify();
      const patch = { noteId, changeStatus, changeMessage: note.changeMessage };
      reply({ operation: 'apply', ok: false, noteId, error: result.error, errorCode: result.errorCode });
      postReviewSync(current.sessionId, current.artifactId, { notes: [patch], writeback: snapshot.writeback });
      return;
    }
    const revision = result.data && result.data.revision;
    const writeback = result.data && result.data.writeback;
    note.changeStatus = 'applied';
    if (typeof revision === 'string') note.appliedRevision = revision;
    note.appliedAt = new Date().toISOString();
    note.writebackId = writeback && writeback.last ? writeback.last.id : null;
    note.changeMessage = '已写回入口 HTML。';
    if (writeback && typeof writeback === 'object') snapshot.writeback = writeback;
    reviewNotify();
    const patch = {
      changeStatus: note.changeStatus,
      changeMessage: note.changeMessage,
      appliedRevision: note.appliedRevision,
      appliedAt: note.appliedAt,
      writebackId: note.writebackId,
    };
    reply({ operation: 'apply', ok: true, noteId, writeback, patch });
    postReviewSync(current.sessionId, current.artifactId, { notes: [{ noteId, ...patch }], writeback: snapshot.writeback });
    reviewM2Refresh();
  } catch (error) {
    const reason = String(error && error.message || error || '写回网络异常');
    reply({ operation: 'apply', ok: false, noteId, error: reason, errorCode: '' });
  }
}

async function handleReviewWritebackUndo(data, source, origin, current) {
  const requestId = typeof data.requestId === 'string' ? data.requestId : '';
  const writebackId = typeof data.writebackId === 'string' ? data.writebackId : '';
  const reply = (payload) => {
    try { source.postMessage({ channel: REVIEW_CHANNEL, type: 'writeback-result', requestId, ...payload }, origin); }
    catch (error) { console.error('[dsh-review-workbench] writeback-result post failed', error); }
  };
  if (!requestId || !writebackId) { reply({ operation: 'undo', ok: false, writebackId, error: '撤销请求内容不完整' }); return; }
  const snapshot = getReviewSnapshot(current.sessionId, current.artifactId);
  const wb = snapshot && snapshot.writeback;
  if (!wb || !wb.last || wb.last.id !== writebackId) {
    reply({ operation: 'undo', ok: false, writebackId, error: '没有可撤销的写回，可能已过期' }); return;
  }
  try {
    const result = await reviewWritebackPost('/api/dsh-workbench/m2/writeback/undo', {
      sessionId: current.sessionId, artifactId: current.artifactId, writebackId,
    });
    if (!result.ok) {
      reply({ operation: 'undo', ok: false, writebackId, error: result.error, errorCode: result.errorCode });
      return;
    }
    const writeback = result.data && result.data.writeback;
    const noteId = wb.last.noteId;
    const note = snapshot.notes.find((item) => item.id === noteId);
    if (note) {
      note.changeStatus = 'ready';
      note.changeMessage = '已撤销上次写回，可重新应用。';
      note.appliedRevision = null;
      note.appliedAt = null;
      note.writebackId = null;
    }
    if (writeback && typeof writeback === 'object') snapshot.writeback = writeback;
    reviewNotify();
    const patch = note ? {
      noteId,
      changeStatus: 'ready',
      changeMessage: note.changeMessage,
      appliedRevision: null,
      appliedAt: null,
      writebackId: null,
    } : null;
    reply({ operation: 'undo', ok: true, writebackId, writeback, patch });
    if (patch) postReviewSync(current.sessionId, current.artifactId, { notes: [patch], writeback: snapshot.writeback });
    reviewM2Refresh();
  } catch (error) {
    const reason = String(error && error.message || error || '撤销网络异常');
    reply({ operation: 'undo', ok: false, writebackId, error: reason, errorCode: '' });
  }
}

function isVisibleReviewNode(element) {
  if (!element || !element.isConnected) return false;
  if (element.getClientRects && element.getClientRects().length) return true;
  return element.offsetWidth > 0 || element.offsetHeight > 0;
}
function reviewChatFlowNodes() {
  if (typeof document === 'undefined') return [];
  return [...document.querySelectorAll('[data-chat-flow-kind]')].filter(isVisibleReviewNode);
}
function isReviewAssistantFlow(node) {
  const kind = node.getAttribute('data-chat-flow-kind') || '';
  return kind.startsWith('assistant') || kind === 'reply' || kind === 'assistant-message';
}
function cleanReviewErrorText(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 180);
}
function reviewTurnError(nodes, userIndex) {
  for (let i = userIndex + 1; i < nodes.length; i += 1) {
    const node = nodes[i];
    const kind = node.getAttribute('data-chat-flow-kind') || '';
    if (kind === 'user') break;
    if (kind === 'turn-error') return cleanReviewErrorText(node.innerText);
  }
  return '';
}
function reviewAssistantReply(nodes, userIndex, batch) {
  const found = new Map();
  for (let i = userIndex + 1; i < nodes.length; i += 1) {
    const node = nodes[i];
    const kind = node.getAttribute('data-chat-flow-kind') || '';
    if (kind === 'user') break;
    if (!isReviewAssistantFlow(node) && kind !== 'turn-error') continue;
    const parsed = parseReplyItems(node.innerText, batch.id, batch.noteIds);
    for (const item of parsed) found.set(item.noteId, item);
  }
  return found;
}
function syncReviewFrameFromDom(entry) {
  const sessionId = entry.sessionId;
  const artifactId = entry.artifactId;
  const snapshot = getReviewSnapshot(sessionId, artifactId);
  if (!snapshot || !snapshot.batches.length) return;
  const latest = snapshot.batches[snapshot.batches.length - 1];
  if (!['sending', 'submitted', 'error-ai'].includes(latest.status)) return;
  const nodes = reviewChatFlowNodes();
  if (!nodes.length) return;
  const userIndex = nodes.findIndex((node) => {
    const kind = node.getAttribute('data-chat-flow-kind');
    return kind === 'user' && containsBatchMarker(node.innerText, latest.id);
  });
  if (latest.status === 'sending' && userIndex !== -1) {
    clearReviewBatchTimer(latest.id);
    latest.status = 'submitted';
    latest.submittedAt = new Date().toISOString();
    const patches = [];
    for (const note of snapshot.notes) {
      if (latest.noteIds.includes(note.id) && note.status === 'sending') {
        note.status = 'sent';
        patches.push({ noteId: note.id, status: 'sent' });
      }
    }
    reviewNotify();
    postReviewSync(sessionId, artifactId, {
      batch: { id: latest.id, status: 'submitted', submittedAt: latest.submittedAt },
      notes: patches,
    });
    return;
  }
  if (latest.status === 'sending' || userIndex === -1) return;
  const found = reviewAssistantReply(nodes, userIndex, latest);
  if (found.size) {
    const patches = [];
    for (const item of found.values()) {
      const note = snapshot.notes.find((entryNote) => entryNote.id === item.noteId);
      if (!note || !latest.noteIds.includes(note.id)) continue;
      const nextStatus = note.status === 'resolved' ? 'resolved' : 'waiting';
      note.reply = item.reply || 'AI 已回应这条批注，但没有附带文字说明。';
      note.status = nextStatus;
      note.replyReceivedAt = new Date().toISOString();
      const patch = { noteId: note.id, status: 'waiting', reply: note.reply, replyReceivedAt: note.replyReceivedAt };
      if (item.change) {
        note.change = item.change;
        note.changeStatus = 'ready';
        note.changeMessage = '';
        note.appliedRevision = null;
        note.appliedAt = null;
        note.writebackId = null;
        patch.change = note.change;
        patch.changeStatus = 'ready';
        patch.changeMessage = '';
        patch.appliedRevision = null;
        patch.appliedAt = null;
        patch.writebackId = null;
      } else if (!note.change) {
        note.changeStatus = 'none';
        patch.changeStatus = 'none';
      }
      patches.push(patch);
    }
    latest.replyCount = found.size;
    const allReplied = latest.noteIds.every((noteId) => {
      const note = snapshot.notes.find((entryNote) => entryNote.id === noteId);
      return note && ['waiting', 'resolved'].includes(note.status);
    });
    if (allReplied) {
      latest.status = 'replied';
      latest.repliedAt = new Date().toISOString();
      latest.error = '';
    }
    reviewNotify();
    postReviewSync(sessionId, artifactId, {
      batch: {
        id: latest.id, status: latest.status, replyCount: latest.replyCount,
        repliedAt: latest.repliedAt || null, error: latest.error || '',
      },
      notes: patches,
    });
    return;
  }
  if (latest.status === 'submitted') {
    const turnError = reviewTurnError(nodes, userIndex);
    if (turnError) {
      latest.status = 'error-ai';
      latest.error = 'AI 本轮未回复：' + turnError;
      reviewNotify();
      postReviewSync(sessionId, artifactId, {
        batch: { id: latest.id, status: 'error-ai', error: latest.error },
      });
    }
  }
}
function syncAllReviewSessions() {
  for (const entry of activeFrames.values()) {
    try { syncReviewFrameFromDom(entry); } catch (error) { console.error('[dsh-review-workbench] DOM sync failed', error); }
  }
}
function scheduleReviewDomSync(delay) {
  if (typeof window === 'undefined') return;
  if (domSyncTimer) clearTimeout(domSyncTimer);
  domSyncTimer = setTimeout(() => { domSyncTimer = 0; syncAllReviewSessions(); }, typeof delay === 'number' ? delay : 160);
}
function ensureReviewChatObserver() {
  if (typeof document === 'undefined' || chatObserver) return;
  if (!document.body) {
    if (observerRetry < 40) { observerRetry += 1; setTimeout(ensureReviewChatObserver, 250); }
    return;
  }
  chatObserver = new MutationObserver(() => scheduleReviewDomSync());
  chatObserver.observe(document.body, { subtree: true, childList: true, characterData: true });
  scheduleReviewDomSync(60);
}

/* DSH 的通用插槽只给 sessionId/inputActions，不直接给“当前成果”。成果与同源 URL
   由 dsh-workbench Host 的会话状态提供；这里按会话轻量轮询并在切换/新修订时更新，
   让评审页和输入区 dock 始终对着当前成果，而不是假设插槽 magically 传入 artifact。 */
function useReviewM2State(sessionId) {
  const [m2, setM2] = React.useState(null);
  React.useEffect(() => {
    if (!sessionId) return undefined;
    let alive = true;
    let timer = 0;
    let latestKey = '';
    const load = async () => {
      try {
        const response = await fetch('/api/dsh-workbench/m2/state?session=' + encodeURIComponent(sessionId), { cache: 'no-store' });
        if (!response.ok) return;
        const data = await response.json();
        const state = data && data.ok && data.state ? data.state : null;
        if (!state) return;
        const artifact = state.artifact || null;
        const wb = state.writeback || null;
        const wbKey = wb && wb.last ? [wb.last.id, wb.last.status, wb.canUndo].join('\u0000') : '';
        const key = [artifact && artifact.id, artifact && artifact.revision, state.artifactUrl || '', state.currentId || '', wbKey].join('\u0000');
        if (!alive || key === latestKey) return;
        latestKey = key;
        setM2({ artifact, artifactUrl: typeof state.artifactUrl === 'string' ? state.artifactUrl : null, writeback: wb });
      } catch { /* 下一轮再试；无成果时保持空态 */ }
    };
    void load();
    timer = setInterval(load, 700);
    const onFocus = () => { void load(); };
    const onRefresh = () => { void load(); };
    window.addEventListener('focus', onFocus);
    window.addEventListener('dsh-review-workbench:refresh-m2', onRefresh);
    return () => {
      alive = false; clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('dsh-review-workbench:refresh-m2', onRefresh);
    };
  }, [sessionId]);
  return m2;
}

function ReviewWorkbenchTab(props) {
  const sessionId = normalizeReviewSessionId(props.sessionId);
  rememberReviewActions(sessionId, props.inputActions);
  const m2 = useReviewM2State(props.sessionId);
  const artifact = (m2 && m2.artifact) || props.artifact || null;
  const artifactUrl = (m2 && m2.artifactUrl) || (typeof props.artifactUrl === 'string' ? props.artifactUrl : null);
  const writeback = (m2 && m2.writeback) || null;
  const reviewSrc = React.useMemo(() => reviewUrlFor(artifactUrl), [artifactUrl]);
  const artifactId = artifact && typeof artifact.id === 'string' ? artifact.id : '';
  const frameRef = React.useRef(null);
  const [loadCount, setLoadCount] = React.useState(0);
  const activeRef = React.useRef({ sessionId, artifact, artifactUrl, reviewSrc, artifactId, writeback });
  activeRef.current = { sessionId, artifact, artifactUrl, reviewSrc, artifactId, writeback, inputActions: props.inputActions };
  useReviewVersion();

  React.useEffect(() => {
    ensureReviewChatObserver();
    if (!artifactId || !reviewSrc) return undefined;
    let origin;
    try { origin = new URL(reviewSrc).origin; } catch { return undefined; }
    const entry = {
      sessionId, artifactId, origin,
      getFrame: () => frameRef.current,
      getActions: () => (activeRef.current ? activeRef.current.inputActions : null),
    };
    activeFrames.set(sessionId, entry);
    reviewNotify();
    return () => {
      if (activeFrames.get(sessionId) === entry) { activeFrames.delete(sessionId); reviewNotify(); }
    };
  }, [sessionId, artifactId, reviewSrc]);

  React.useEffect(() => {
    const handler = (event) => {
      const current = activeRef.current;
      if (!current.reviewSrc || !current.artifactId) return;
      const frame = frameRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      let origin;
      try { origin = new URL(current.reviewSrc).origin; } catch { return; }
      if (event.origin !== origin) return;
      const data = event.data;
      if (!data || typeof data !== 'object' || data.channel !== REVIEW_CHANNEL) return;
      if (data.type === 'hello') { sendReviewInit(); return; }
      if (data.type === 'state') {
        if (data.sessionId !== current.sessionId || data.artifactId !== current.artifactId) return;
        acceptReviewSnapshot(current.sessionId, current.artifactId, data.snapshot);
        return;
      }
      if (data.type === 'submit') { handleReviewSubmitRequest(data, event.source, origin, current); return; }
      if (data.type === 'writeback-apply') { handleReviewWritebackApply(data, event.source, origin, current); return; }
      if (data.type === 'writeback-undo') { handleReviewWritebackUndo(data, event.source, origin, current); return; }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, []);

  function sendReviewInit() {
    const current = activeRef.current;
    const frame = frameRef.current;
    if (!current.reviewSrc || !frame || !frame.contentWindow) return false;
    let origin;
    try { origin = new URL(current.reviewSrc).origin; } catch { return false; }
    const { sessionId: sid, artifact: art, artifactUrl: aurl, artifactId: aid } = current;
    if (!art || !aurl) return false;
    const contentUrl = artifactContentUrlFor(aurl, art);
    if (!contentUrl) return false;
    const snapshot = getReviewSnapshot(sid, aid);
    const payload = {
      channel: REVIEW_CHANNEL, type: 'init', sessionId: sid,
      artifact: { id: art.id, title: art.title, entryName: art.entryName, revision: art.revision, type: art.type },
      artifactUrl: contentUrl, versionLabel: reviewVersionLabel(art), snapshot,
    };
    if (current.writeback && typeof current.writeback === 'object') payload.writeback = current.writeback;
    frame.contentWindow.postMessage(payload, origin);
    return true;
  }

  function reportReviewApplied() {
    // 仅当 iframe 真正加载完成并成功收到 init 后回报已应用修订；
    // 从 activeRef 同步取当前 revision/artifactId，避免旧异步回报覆盖当前状态。
    const current = activeRef.current;
    const { sessionId: sid, artifact: art, artifactId: aid } = current;
    const revision = art && typeof art.revision === 'string' ? art.revision : '';
    if (!sid || !aid || !revision) return;
    fetch('/api/dsh-workbench/m2/applied', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: sid, artifactId: aid, revision }),
    }).catch((error) => {
      console.warn('[dsh-review-workbench] applied 回报失败（静默，不阻断查看）', error);
    });
  }

  function handleReviewSubmitRequest(data, source, origin, current) {
    const requestId = typeof data.requestId === 'string' ? data.requestId : '';
    const batchId = typeof data.batchId === 'string' ? data.batchId : '';
    const message = typeof data.message === 'string' ? data.message : '';
    const reply = (ok, error) => {
      try { source.postMessage({ channel: REVIEW_CHANNEL, type: 'submit-result', requestId, ok, error: error || '' }, origin); }
      catch (errorPost) { console.error('[dsh-review-workbench] submit-result post failed', errorPost); }
    };
    if (!requestId || !batchId || !message.trim()) { reply(false, '提交请求内容不完整'); return; }
    const snapshot = getReviewSnapshot(current.sessionId, current.artifactId);
    const batch = snapshot && snapshot.batches.find((item) => item.id === batchId);
    if (!batch || batch.message !== message) { reply(false, '评审窗的待提交批次已过期，请重新载入'); return; }
    const actions = getReviewActions(current.sessionId) || current.inputActions;
    if (!actions || typeof actions.setDraft !== 'function' || typeof actions.submit !== 'function') {
      reply(false, '当前会话的输入区尚未就绪，请稍后重试'); return;
    }
    Promise.resolve().then(async () => {
      try {
        const draftResult = actions.setDraft(message);
        if (draftResult && typeof draftResult.then === 'function') await draftResult;
        const submitResult = actions.submit();
        if (submitResult && typeof submitResult.then === 'function') await submitResult;
        scheduleReviewSubmitTimeout(current.sessionId, current.artifactId, batchId);
        reply(true);
      } catch (error) {
        const reason = String(error && error.message || error || '主窗输入区提交失败');
        markReviewSubmitFailed(current.sessionId, current.artifactId, batchId, reason);
        reply(false, reason);
      }
    });
  }

  const frameStyle = { display: 'block', width: '100%', height: '100%', border: 0, background: '#151f29' };
  return h('div', {
    'data-dsh-review-tab': 'true', 'data-dsh-review-tab-session': sessionId,
    'data-dsh-review-tab-artifact': artifactId || '', lang: 'zh-CN',
    style: { display: 'flex', flex: '1 1 0%', alignSelf: 'stretch', width: '100%', height: '100%', minWidth: 0, minHeight: 0, maxHeight: '100%', overflow: 'hidden', background: '#151f29' },
  },
    reviewSrc && artifactId
      ? h('iframe', {
          ref: frameRef, key: reviewSrc + ':' + loadCount, src: reviewSrc, title: '评审工作台',
          'data-dsh-review-frame': 'true', 'data-dsh-review-artifact-id': artifactId,
          onLoad: () => { if (sendReviewInit()) reportReviewApplied(); },
          style: frameStyle,
        })
      : h('div', { 'data-dsh-review-empty': 'true', style: { display: 'flex', flex: '1 1 auto', alignItems: 'center', justifyContent: 'center', width: '100%', height: '100%', padding: '20px', color: '#a8b1be', fontSize: '12px', textAlign: 'center' } },
          artifact ? '正在等待成果服务就绪…' : '本会话还没有当前成果。请先用 workbench_present 呈报一份 HTML 成果。')
  );
}

function ReviewWorkbenchDock(props) {
  const sessionId = normalizeReviewSessionId(props.sessionId);
  rememberReviewActions(sessionId, props.inputActions);
  useReviewVersion();
  const m2 = useReviewM2State(props.sessionId);
  const artifact = (m2 && m2.artifact) || props.artifact || null;
  const artifactId = artifact && artifact.id;
  const snapshot = artifactId ? getReviewSnapshot(sessionId, artifactId) : null;
  const notes = snapshot && Array.isArray(snapshot.notes) ? snapshot.notes : [];
  const batches = snapshot && Array.isArray(snapshot.batches) ? snapshot.batches : [];
  const latest = batches.length ? batches[batches.length - 1] : null;
  const drafts = notes.filter((note) => ['draft', 'sending'].includes(note.status));
  const waiting = notes.filter((note) => note.status === 'waiting');
  const resolved = notes.filter((note) => note.status === 'resolved');
  const sent = notes.filter((note) => note.status === 'sent');
  const flight = latest && ['sending', 'submitted'].includes(latest.status);
  const aiFailurePending = latest && latest.status === 'error-ai' && sent.length > 0;
  let statusText = notes.length ? '0 条待发送' : '尚无批注';
  if (flight) statusText = `第 ${latest.number} 批${latest.status === 'submitted' ? '已提交 · 等 AI 回应' : '正在提交…'}`;
  else if (aiFailurePending) statusText = 'AI 本轮未回复' + (drafts.length ? ` · 待发送 ${drafts.length}` : '');
  else if (waiting.length || resolved.length || drafts.length) {
    const parts = [];
    if (waiting.length) parts.push(`回执待确认 ${waiting.length}`);
    if (resolved.length) parts.push(`已解决 ${resolved.length}`);
    if (drafts.length) parts.push(`待发送 ${drafts.length}`);
    if (!parts.length) parts.push('尚无批注');
    statusText = parts.join(' · ');
  } else if (sent.length) statusText = `已提交 ${sent.length} 条 · 等回应`;
  else if (notes.length) statusText = `共 ${notes.length} 条批注`;

  function openWorkbench() {
    try {
      if (!pluginContext || !pluginContext.sidebarRight) throw new Error('右栏控制器未就绪');
      pluginContext.sidebarRight.openTab(REVIEW_TAB_KIND);
    } catch (error) {
      console.error('[dsh-review-workbench] open tab failed', error);
    }
  }
  const chipStyle = {
    display: 'inline-flex', alignItems: 'center', gap: '5px', color: '#d9c6b8',
    border: '1px solid rgba(255, 135, 87, .26)', borderRadius: '20px', padding: '1px 7px', fontSize: '10px', whiteSpace: 'nowrap',
  };
  return h('section', {
    'data-dsh-review-dock': 'true', 'data-dsh-review-dock-session': sessionId,
    'data-dsh-review-dock-status': statusText,
    'data-dsh-review-dock-drafts': String(drafts.length),
    'data-dsh-review-dock-waiting': String(waiting.length),
    'data-dsh-review-dock-resolved': String(resolved.length),
    lang: 'zh-CN',
    style: {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px 12px', flexWrap: 'wrap',
      width: '100%', maxWidth: '820px', boxSizing: 'border-box', margin: '0 auto 8px', padding: '7px 10px 7px 12px',
      border: '1px solid rgba(180, 139, 110, .34)', borderRadius: '11px', background: 'rgba(36, 29, 25, .72)', color: '#f1e4da', fontSize: '12px',
    },
  },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: '1 1 260px', flexWrap: 'wrap' } },
      h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontWeight: 650, whiteSpace: 'nowrap' } },
        h('i', { 'aria-hidden': 'true', style: { display: 'inline-block', width: '7px', height: '7px', borderRadius: '50%', background: '#ff8757', boxShadow: '0 0 0 3px rgba(255,135,87,.13)' } }),
        '共享案台 · 批注'),
      h('span', { 'data-dsh-review-dock-counts': 'true', role: 'status', style: chipStyle }, statusText),
      h('span', { style: { color: '#a89586', fontSize: '10px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 } },
        waiting.length ? '回执已回到对应批注卡，待确认或重开' : '成果与批注在右栏同页处理'),
    ),
    h('button', {
      type: 'button', 'data-dsh-review-open': 'true', onClick: openWorkbench,
      style: {
        flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '5px 10px', borderRadius: '7px',
        border: '1px solid rgba(255, 180, 141, .55)', background: 'rgba(255, 135, 87, .16)', color: '#ffe3d2', fontSize: '11.5px', fontWeight: 600, cursor: 'pointer',
      },
    }, '打开评审工作台', h('span', { 'aria-hidden': 'true' }, '↗')),
  );
}

return {
  name: 'dsh-review-workbench',
  inject: ['slots', 'sidebarRightTabs', 'sidebarRight'],
  apply(ctx) {
    pluginContext = ctx;
    if (typeof window !== 'undefined') {
      window.__dshReviewWorkbench = {
        tabKind: REVIEW_TAB_KIND,
        getCache(sessionId, artifactId) {
          const snapshot = getReviewSnapshot(normalizeReviewSessionId(sessionId), artifactId);
          return snapshot ? cloneReviewValue(snapshot) : null;
        },
        sessions() { return [...activeFrames.keys()]; },
        activeEntries() {
          return [...activeFrames.values()].map((entry) => ({ sessionId: entry.sessionId, artifactId: entry.artifactId, origin: entry.origin }));
        },
        sync() { syncAllReviewSessions(); return true; },
        hasActions(sessionId) {
          const entry = activeFrames.get(normalizeReviewSessionId(sessionId));
          const actions = getReviewActions(sessionId) || (entry && entry.getActions && entry.getActions());
          return Boolean(actions && typeof actions.setDraft === 'function' && typeof actions.submit === 'function');
        },
      };
    }
    ensureReviewChatObserver();
    ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register(
      { name: 'conversation.input.dock', id: REVIEW_DOCK_ID, order: 100 }, ReviewWorkbenchDock,
    )), 'dsh-review-workbench: input dock');
    ctx.effect(() => ctx.sidebarRightTabs.register({
      id: REVIEW_TAB_ID, kind: REVIEW_TAB_KIND, title: () => '共享案台评审',
    }), 'dsh-review-workbench: review tab type');
    ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
      { name: 'sidebar.right.pane.tab', key: REVIEW_TAB_ID }, ReviewWorkbenchTab,
    )), 'dsh-review-workbench: review tab body');
  },
};

  },
});
