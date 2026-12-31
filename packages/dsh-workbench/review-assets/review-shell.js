/* @local/dsh-workbench · 同源批注壳脚本（由 review/src/build.mjs 生成） */
// R3-5：共享案台协议/上限/修订校验的唯一来源（纯状态，无 DSH/DOM/fs 依赖）。
// 修改本文件后，请在仓库根运行 `npm run sync:protocol`，同步生成：
//   - packages/dsh-workbench/review/src/protocol.mjs（逐字副本）
//   - packages/dsh-workbench/client-m2.js 中的内嵌协议块（仅去掉 export）
//   - packages/dsh-workbench/vendor/workbench-core/protocol.js 与 index.js（vendor 副本）
//   - packages/dsh-workbench/review-assets/review-shell.js（经由主包 review/src/build.mjs）
// 不要手动修改生成副本；`node packages/dsh-workbench/verify-r3m1-protocol.mjs` 检查漂移。

// M6f 批次消息：用户看到的是目标、自己的批注与改动意图；回执协议放在会话的隐藏指令中。
// 回执以 1 起始的 ref 对应批注顺序，仍可附加 change（改稿建议），逐条经用户确认后写回入口 HTML。

const BATCH_OPEN_PREFIX = '[[M5D_BATCH ';
const BATCH_CLOSE = '[[/M5D_BATCH]]';
const REPLY_SCHEMA_HINT = '{"items":[{"ref":1,"reply":"对这条批注的回应或改动说明","change":{"edits":[{"oldText":"入口 HTML 中需改写的原文（必须精确唯一匹配）","newText":"改写后的文字"}]}}]}';

// 批注回应的工具通道名：第 1 步把逐条回应交给工具卡，主窗不再出现 JSON 正文。
const REPLY_TOOL_NAME = 'workbench_reply';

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

function targetText(note) {
  const anchor = note && note.anchor && typeof note.anchor === 'object' ? note.anchor : {};
  const raw = String(anchor.excerpt || anchor.label || note.label || '').replace(/\s+/g, ' ').trim();
  return raw.length > 240 ? raw.slice(0, 239) + '…' : raw;
}

const CHAT_SEGMENTER = typeof Intl !== 'undefined' && Intl.Segmenter
  ? new Intl.Segmenter('zh', { granularity: 'word' })
  : null;

/** 估算文本在输入框里的可见列宽：半角约半列，全角一列。 */
function chatUnits(text) {
  return [...String(text)].reduce((sum, ch) => sum + (ch.codePointAt(0) <= 0xff ? 0.55 : 1), 0);
}

/**
 * 按输入框实时的内容列宽预先折行。原生 textarea 软换行会回到最左边，
 * 这里让续行保留同样的缩进，编号与批注内容一眼可分。插入时定格。
 */
function wrapForConversation(text, maxUnits = 34) {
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
function buildBatchMessage(batchId, notes, options = {}) {
  const artifact = options.artifact && typeof options.artifact === 'object' ? options.artifact : {};
  const title = options.title || artifact.title || '当前成果';
  const budget = Number.isFinite(options.chatLineUnits)
    ? Math.max(16, Math.floor(options.chatLineUnits)) : 34;
  const lines = [];
  lines.push(`《${title}》要调整这 ${notes.length} 处：`);
  lines.push('');
  for (let index = 0; index < notes.length; index += 1) {
    const note = notes[index];
    const text = targetText(note);
    const target = text ? `「${text}」` : '（无可见文字）';
    lines.push(`${index + 1}. ${target}`);
    const commentLines = wrapForConversation(note.comment || '', budget - 3.2);
    for (const commentLine of commentLines) lines.push(`   ${commentLine}`);
  }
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

/* 生产评审壳（只读成果 iframe + 覆盖层批注 UI）。
   不改动成果源文件；批注对象为 { id, number, anchor, comment, status, ... }。
   通过 bridge 把状态快照和「添加到对话」请求交给宿主页面（DSH 插件）执行；
   宿主只会把批次文字追加到主窗输入框，发送始终由用户手动完成。 */
function createReviewApp(root, bridge) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const STACK_STEP = 30;
  const STACK_COLUMNS = 3;
  const $ = (selector, base = root) => base.querySelector(selector);
  const $$ = (selector, base = root) => [...base.querySelectorAll(selector)];
  const byId = (id) => root.querySelector('#' + id);
  const QUICK = ['表达不清楚', '重点不够突出', '信息太密'];
  const PLACEHOLDER = '例如：这一段读起来不清楚，建议把结论提前，再补一句依据。';
  const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));
  const textHtml = (value) => escapeHtml(value).replace(/\r?\n/g, '<br>');

  const STATUS_LABEL = { draft: '待添加', inserting: '添加中', inserted: '已入框', frozen: '已手动改动', sending: '提交中', sent: '待回应', waiting: '待确认', resolved: '已解决' };
  const SUMMARY_LABEL = { draft: '待添加', inserting: '添加中', inserted: '已入框', frozen: '已手动改动', sending: '提交中', sent: '待回应', waiting: '待确认', resolved: '已解决' };
  const CHANGE_STATUS_LABEL = { ready: '待应用', applying: '应用中', applied: '已应用', conflict: '有冲突', error: '应用失败' };

  let announceTimer = 0;
  let state = bridge.getState();
  let destroyed = false;
  let markMode = true;
  let hovered = null;
  let hoverFrame = 0;
  // M6h：批注超过 4 条时，默认仍是「联动双窗」；用户可切到只留当前一条的「索引聚焦」。
  let railMode = 'linked';
  let railGeometryFrame = 0;
  let railAnchors = new Map();
  let railLayout = 'split';
  // 宿主统一顶栏的操作方式；浏览空态才显示「开始批注」。
  let artifactMode = 'browse';
  let artifactModeSynced = false;
  let openMenuId = null;
  // R1-1：成果 iframe 已迁到独立产物 origin，与评审壳跨源。
  // 一切测量、悬停、选择与批注几何都经受限 postMessage 桥（dsh-workbench-m2-bridge）回传。
  const BRIDGE_CHANNEL = 'dsh-workbench-m2-bridge';
  const LOAD_TIMEOUT_MS = 10000;
  let artifactOrigin = '';
  try { artifactOrigin = bridge.artifactUrl ? new URL(bridge.artifactUrl).origin : ''; } catch { artifactOrigin = ''; }
  let bridgeReady = false;
  let loadTimer = 0;
  let retryTimer = 0;
  // noteId -> { rects:[{x,y,width,height}], anchor:{x,y,width,height}|null }（产物视口坐标）。
  let noteGeometry = new Map();
  // 尚未存为批注的桥选区（composer 打开期间 / 文本选区）的几何，key 为 selector。
  let selectionGeometry = new Map();
  let lastAnnotationsSent = '';

  const getState = () => bridge.getState();
  const getFrame = () => byId('artifactFrame');

  /* ── 跨源桥（R1-1）──────────────────────────────────── */

  /** 只向产物精确 origin 发消息；桥未就绪时丢弃而不是缓存乱序旧指令。 */
  function sendBridge(type, extra) {
    if (!bridgeReady) return false;
    const frame = getFrame();
    if (!frame || !frame.contentWindow || !artifactOrigin) return false;
    const message = { channel: BRIDGE_CHANNEL, type };
    if (extra) Object.assign(message, extra);
    try { frame.contentWindow.postMessage(message, artifactOrigin); return true; } catch { return false; }
  }

  function syncBridgeMode() {
    return sendBridge('bridge-mode', { mode: markMode ? 'annotate' : 'browse' });
  }

  function bridgeAnnotations() {
    const annotations = [];
    for (const note of sortedNotes()) {
      const selector = noteSelector(note);
      if (!selector) continue;
      const anchor = note.anchor || {};
      annotations.push({
        id: note.id,
        number: note.number,
        selector,
        kind: anchor.kind === 'text' || anchor.kind === 'element' ? anchor.kind : 'element',
        textStart: Number.isInteger(anchor.textStart) ? anchor.textStart : null,
        textEnd: Number.isInteger(anchor.textEnd) ? anchor.textEnd : null,
        status: note.status,
      });
    }
    return annotations;
  }

  function syncBridgeAnnotations(force = false) {
    if (!bridgeReady) return;
    const annotations = bridgeAnnotations();
    const signature = JSON.stringify(annotations);
    if (!force && signature === lastAnnotationsSent) return;
    lastAnnotationsSent = signature;
    sendBridge('bridge-annotations', { annotations });
  }

  function boxOf(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const x = Number(raw.x); const y = Number(raw.y);
    const width = Number(raw.width); const height = Number(raw.height);
    if (![x, y, width, height].every(Number.isFinite)) return null;
    if (!(width > 0 && height > 0)) return null;
    return { x, y, width, height };
  }

  function unionBoxes(rects) {
    if (!Array.isArray(rects) || !rects.length) return null;
    let left = Infinity; let top = Infinity; let right = -Infinity; let bottom = -Infinity;
    for (const rect of rects) {
      left = Math.min(left, rect.x); top = Math.min(top, rect.y);
      right = Math.max(right, rect.x + rect.width); bottom = Math.max(bottom, rect.y + rect.height);
    }
    if (![left, top, right, bottom].every(Number.isFinite)) return null;
    return { x: left, y: top, width: right - left, height: bottom - top };
  }

  function geometryEntry(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null;
    const rects = Array.isArray(raw.rects) ? raw.rects.map(boxOf).filter(Boolean) : [];
    const anchor = boxOf(raw.anchor) || unionBoxes(rects);
    return { rects, anchor };
  }

  const noteSelector = (note) => (note && ((note.anchor && note.anchor.selector) || note.targetId)) || '';
  const noteLabel = (note) => (note && ((note.anchor && note.anchor.label) || note.label)) || '元素';
  const getNote = (noteId) => bridge.getState().notes.find((note) => note.id === noteId);
  const sortedNotes = () => [...bridge.getState().notes].sort((a, b) => a.number - b.number);

  /** 当前批注的几何（桥回传）；同一 selector 优先取有 geometry 的批注。 */
  function geometryForSelector(selector) {
    if (!selector) return null;
    for (const note of getState().notes) {
      if (noteSelector(note) !== selector) continue;
      const geo = noteGeometry.get(note.id);
      if (geo && geo.anchor) return geo.anchor;
    }
    const pending = selectionGeometry.get(selector);
    return pending && pending.anchor ? pending.anchor : null;
  }

  /** pin 的锚点：优先桥回传的官方 geometry，其次刚选择、尚未存批注的桥选区。 */
  function noteAnchorRect(note) {
    if (!note) return null;
    const geo = noteGeometry.get(note.id);
    if (geo && geo.anchor) return geo.anchor;
    const pending = selectionGeometry.get(noteSelector(note));
    return pending && pending.anchor ? pending.anchor : null;
  }

  /** 产物视口坐标 -> 评审壳视口坐标；visible 按产物 iframe 视口裁剪。 */
  function rectInPane(box) {
    const rect = boxOf(box);
    const frame = getFrame();
    const pane = byId('docPane');
    if (!rect || !frame || !pane) return null;
    let frameRect; let paneRect;
    try {
      frameRect = frame.getBoundingClientRect();
      paneRect = pane.getBoundingClientRect();
    } catch { return null; }
    const left = frameRect.left + rect.x;
    const top = frameRect.top + rect.y;
    const visible = rect.x + rect.width > 0 && rect.x < frameRect.width
      && rect.y + rect.height > 0 && rect.y < frameRect.height;
    return { left, top, width: rect.width, height: rect.height, visible };
  }
  const RAIL_FOCUS_THRESHOLD = 4;
  const usesFocusMode = () => sortedNotes().length > RAIL_FOCUS_THRESHOLD && railMode === 'focus';
  const statusLabel = (note) => STATUS_LABEL[note.status] || STATUS_LABEL.draft;

  function announce(message) {
    const region = byId('liveRegion');
    if (!region) return;
    win.clearTimeout(announceTimer);
    region.textContent = '';
    announceTimer = win.setTimeout(() => { if (!destroyed) region.textContent = message; }, 20);
  }

  function touch() {
    bridge.touch();
  }

  function positionOverlay() {
    if (destroyed) return;
    const pane = byId('docPane');
    const layer = byId('pinsLayer');
    if (!pane || !layer) return;
    const paneRect = pane.getBoundingClientRect();
    const counts = new Map();
    for (const pin of $$('.pin', layer)) {
      const note = getNote(pin.dataset.noteId);
      const rect = note ? rectInPane(noteAnchorRect(note)) : null;
      if (!note || !rect || !rect.visible) { pin.hidden = true; continue; }
      pin.hidden = false;
      const selector = noteSelector(note);
      const index = counts.get(selector) || 0;
      counts.set(selector, index + 1);
      pin.dataset.stackIndex = String(index);
      const x = rect.left - paneRect.left + rect.width - 3 - (index % STACK_COLUMNS) * STACK_STEP;
      const y = rect.top - paneRect.top + 1 + Math.floor(index / STACK_COLUMNS) * STACK_STEP;
      pin.style.left = `${Math.round(x)}px`;
      pin.style.top = `${Math.round(y)}px`;
    }
    const targetLayer = byId('targetLayer');
    if (targetLayer) {
      for (const outline of $$('.target-outline', targetLayer)) {
        if (outline.id === 'hoverOutline') continue;
        const selector = outline.dataset.anchor;
        if (!selector) continue;
        const rect = rectInPane(geometryForSelector(selector));
        if (!rect || !rect.visible) { outline.hidden = true; continue; }
        outline.hidden = false;
        outline.style.left = `${Math.round(rect.left - paneRect.left)}px`;
        outline.style.top = `${Math.round(rect.top - paneRect.top)}px`;
        outline.style.width = `${Math.round(rect.width)}px`;
        outline.style.height = `${Math.round(rect.height)}px`;
      }
      const hover = byId('hoverOutline');
      if (hover) {
        const active = getState().composer;
        const rect = markMode && !active && hovered ? rectInPane(hovered.rect) : null;
        if (!rect || !rect.visible) hover.hidden = true;
        else {
          hover.hidden = false;
          hover.style.left = `${Math.round(rect.left - paneRect.left)}px`;
          hover.style.top = `${Math.round(rect.top - paneRect.top)}px`;
          hover.style.width = `${Math.round(rect.width)}px`;
          hover.style.height = `${Math.round(rect.height)}px`;
        }
      }
    }
    positionComposer();
  }

  const drawerOnly = new URLSearchParams(window.location.search).has('wb-drawer');
  if (drawerOnly) document.documentElement.classList.add('m5d-embed');
  root.innerHTML = `
    <div class="m5d-shell${drawerOnly ? ' drawer-only' : ''}" lang="zh-CN">
      <section class="window review-window" aria-label="共享案台评审工作台">
        <div class="review-toolbar">
          <div class="doc-identity">
            <span class="doc-monogram" id="docMonogram" aria-hidden="true">文</span>
            <div class="doc-identity__text">
              <strong id="docTitle">正在载入成果…</strong>
              <span id="docMeta">只读评审</span>
            </div>
          </div>
          <div class="review-toolbar__right">
            <span class="version-pill" id="versionPill">当前修订</span>
            <button type="button" class="mode-pill" id="undoWritebackBtn" data-action="undo-writeback" hidden title="撤销最近一次写回，恢复原入口 HTML"><i aria-hidden="true"></i><span>撤销最近一次写回</span></button>
            <button type="button" class="mode-pill" id="markModeToggle" data-action="toggle-mark-mode" aria-pressed="true" title="开启时点击成果元素会创建批注；关闭后可正常操作成果"><i aria-hidden="true"></i><span id="markModeLabel">批注模式</span></button>
          </div>
        </div>

        <div class="review-body">
          <div class="doc-pane" id="docPane">
            <div class="doc-scroll" id="docScroll" tabindex="-1" role="region" aria-label="成果阅读区">
              <iframe class="artifact-frame" id="artifactFrame" title="成果文档" referrerpolicy="no-referrer"></iframe>
              <div class="doc-loading" id="docLoading" role="status">正在载入成果…</div>
              <div class="doc-overlay" id="docOverlay">
                <div class="target-layer" id="targetLayer" aria-hidden="true"></div>
                <div class="pins-layer" id="pinsLayer" role="group" aria-label="成果上的批注编号"></div>
                <div class="inline-composer" id="composer" role="group" aria-label="原位批注编辑器" hidden></div>
              </div>
            </div>
          </div>

          <aside class="notes-rail" aria-label="批注栏">
            <header class="rail-head">
              <div><span class="rail-kicker">REVIEW NOTES</span><h2>这版上的批注</h2></div>
              <span class="rail-total" id="railTotal">0 条</span>
              <span class="rail-state" id="railState" data-state="draft" hidden></span>
            </header>
            <div class="rail-notice" id="railNotice" role="status" hidden></div>
            <div class="rail-summary" id="railSummary"></div>
            <div class="rail-controls" id="railControls" hidden>
              <span class="rail-controls__label">多条批注</span>
              <div class="rail-mode" role="group" aria-label="批注形态">
                <button type="button" class="rail-mode__btn" data-action="set-rail-mode" data-mode="linked" aria-pressed="true">全部展开</button>
                <button type="button" class="rail-mode__btn" data-action="set-rail-mode" data-mode="focus" aria-pressed="false">只看当前</button>
              </div>
            </div>
            <ol class="rail-index" id="railIndex" aria-label="批注索引" hidden></ol>
            <div class="rail-composer" id="railComposer" role="group" aria-label="新批注输入" hidden></div>
            <div class="batch-bar" id="batchBar" data-state="draft" role="status" hidden></div>
            <ol class="rail-list" id="notesList" role="list" aria-label="批注列表"></ol>
            <p class="rail-footer">${drawerOnly
              ? '在案台选中文字或元素后就地写下批注；勾选后点「添加到对话」，只会把文字追加到主窗输入框，不会自动发送。请到主窗确认并手动发送，回执再按编号回到卡片。'
              : '点成果元素写批注；勾选后点「添加到对话」，只会把文字追加到主窗输入框，不会自动发送。请到主窗确认并手动发送。关闭批注模式可正常操作成果。'}</p>
          </aside>
        </div>
      </section>
      <div class="note-menu" id="noteMenu" role="menu" aria-label="批注操作" hidden></div>
      <div class="sr-only" id="liveRegion" aria-live="polite" aria-atomic="true"></div>
    </div>`;

  /* ── 焦点与滚动 ─────────────────────────────────────── */

  function bringCardIntoRail(noteId) {
    const list = byId('notesList');
    const card = list ? $(`[data-note-id="${noteId}"]`, list) : null;
    if (!list || !card) return null;
    const listRect = list.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const padding = 4;
    if (cardRect.top < listRect.top + padding) list.scrollTop -= listRect.top + padding - cardRect.top;
    else if (cardRect.bottom > listRect.bottom - padding) list.scrollTop += cardRect.bottom - listRect.bottom + padding;
    return card;
  }

  function focusNoteCard(noteId) {
    const card = bringCardIntoRail(noteId);
    if (!card) return;
    card.focus({ preventScroll: true });
  }

  /** 同步聚焦批注卡上的操作按钮；按钮暂不存在时回退到卡片本身。返回 'button' | 'card' | 'missing'。 */
  function focusNoteActionSync(noteId, action) {
    const card = bringCardIntoRail(noteId);
    if (!card) return 'missing';
    const button = action ? $(`[data-action="${action}"]`, card) : null;
    (button || card).focus({ preventScroll: true });
    return button ? 'button' : 'card';
  }

  function focusComposer() {
    const textarea = byId('composerText');
    if (!textarea) return;
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    positionComposer();
  }

  function focusEditor() {
    const textarea = byId('noteEditText');
    if (!textarea) return;
    if (getState().editingId) bringCardIntoRail(getState().editingId);
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }

  function revealTarget(selector) {
    const value = typeof selector === 'string' ? selector.trim() : '';
    if (!value || !sendBridge('bridge-scroll-to', { selector: value })) {
      announce('这个元素在当前画面上找不到了，批注文字仍保留在右侧');
      return false;
    }
    // 真正滚动由产物侧桥完成；它随后回传 bridge-scroll / geometry，这里先按需重绘。
    scheduleOverlay();
    return true;
  }

  /* ── 成果上的编号 ───────────────────────────────────── */

  function renderPins() {
    const layer = byId('pinsLayer');
    const s = getState();
    layer.innerHTML = sortedNotes().map((note) => {
      const selected = note.id === s.selectedId;
      const id = escapeHtml(note.id);
      const status = escapeHtml(note.status);
      const number = escapeHtml(note.number);
      return `<button type="button" class="pin${selected ? ' is-selected' : ''}" data-action="select-note" data-note-id="${id}" data-target-id="${escapeHtml(noteSelector(note))}" data-status="${status}" data-focus-key="pin-${id}" aria-pressed="${selected}" aria-label="批注 ${number}，${escapeHtml(noteLabel(note))}，${escapeHtml(statusLabel(note))}。点击在批注栏查看"><span>${number}</span></button>`;
    }).join('');

    const activeSelectors = new Set();
    if (s.composer && s.composer.anchor) activeSelectors.add(s.composer.anchor.selector);
    if (s.selectedId) {
      const selected = getNote(s.selectedId);
      if (selected) activeSelectors.add(noteSelector(selected));
    }
    const targetLayer = byId('targetLayer');
    if (targetLayer) {
      targetLayer.innerHTML = [...activeSelectors].filter(Boolean)
        .map((selector) => `<div class="target-outline" data-anchor="${escapeHtml(selector)}" hidden></div>`).join('')
        + '<div class="target-outline target-outline--hover" id="hoverOutline" hidden></div>';
    }
    positionPins();
  }

  function positionPins() {
    positionOverlay();
  }

  /* ── 原位批注气泡 ───────────────────────────────────── */

  function composerBodyHtml(s) {
    const anchor = s.composer.anchor || { label: '元素' };
    const hasError = Boolean(s.composer.error);
    const error = hasError
      ? `<p class="inline-composer__error" id="composerError" role="alert">${escapeHtml(s.composer.error)}</p>`
      : '';
    const excerpt = anchor.excerpt
      ? `<p class="inline-composer__excerpt">“${escapeHtml(String(anchor.excerpt).slice(0, 160))}”</p>`
      : '';
    return `
      <div class="inline-composer__head">
        <span class="inline-composer__title"><i aria-hidden="true"></i>新批注 · ${escapeHtml(anchor.label || '元素')}</span>
        <span class="inline-composer__esc">Esc 取消</span>
      </div>
      ${excerpt}
      <label class="inline-composer__label" for="composerText">写下你的批注，保存后进入批注栏，待随本批添加到对话</label>
      <textarea id="composerText" placeholder="${escapeHtml(PLACEHOLDER)}" aria-describedby="composerHint${hasError ? ' composerError' : ''}"${hasError ? ' aria-invalid="true"' : ''}>${escapeHtml(s.composer.text)}</textarea>
      ${error}
      <div class="inline-composer__chips" aria-label="常用说法">
        ${QUICK.map((quick) => `<button type="button" class="chip" data-quick-text="${escapeHtml(quick)}">${escapeHtml(quick)}</button>`).join('')}
      </div>
      <div class="inline-composer__actions">
        <span class="inline-composer__shortcut" id="composerHint">⌘/Ctrl + Enter</span>
        <button type="button" class="btn btn--quiet" data-action="cancel-composer">取消</button>
        <button type="button" class="btn btn--primary" data-action="add-note">保存批注</button>
      </div>`;
  }

  function renderComposer() {
    const composer = byId('composer');
    const railComposer = byId('railComposer');
    const s = getState();
    if (!s.composer) {
      composer.hidden = true;
      composer.innerHTML = '';
      if (railComposer) { railComposer.hidden = true; railComposer.innerHTML = ''; }
      return;
    }
    const html = composerBodyHtml(s);
    if (drawerOnly) {
      composer.hidden = true;
      composer.innerHTML = '';
      if (railComposer) {
        railComposer.hidden = false;
        railComposer.innerHTML = html;
      }
      return;
    }
    if (railComposer) { railComposer.hidden = true; railComposer.innerHTML = ''; }
    composer.hidden = false;
    composer.innerHTML = html;
    win.requestAnimationFrame(positionComposer);
  }

  function positionComposer() {
    if (destroyed) return;
    if (drawerOnly) return;
    const composer = byId('composer');
    const s = getState();
    if (!composer || !s.composer) return;
    const rect = rectInPane(geometryForSelector(s.composer.anchor && s.composer.anchor.selector));
    if (!rect || !rect.visible) { composer.hidden = true; return; }
    composer.hidden = false;
    const pane = byId('docPane');
    if (!pane) return;
    const paneRect = pane.getBoundingClientRect();
    const targetLeft = rect.left - paneRect.left;
    const targetTop = rect.top - paneRect.top;
    const width = composer.offsetWidth;
    const height = composer.offsetHeight;
    const left = Math.max(10, Math.min(targetLeft, paneRect.width - width - 10));
    const gap = 10;
    const below = targetTop + rect.height + gap;
    const above = targetTop - height - gap;
    const useAbove = above >= 6 && below + height > paneRect.height - 8;
    const top = Math.max(8, useAbove ? above : Math.min(below, paneRect.height - height - 8));
    composer.style.left = `${Math.round(left)}px`;
    composer.style.top = `${Math.round(top)}px`;
    composer.dataset.placement = useAbove ? 'above' : 'below';
    composer.style.setProperty('--arrow-left', `${Math.max(18, Math.min(width - 26, targetLeft - left + Math.min(16, rect.width / 2)))}px`);
  }

  /** 把桥选择（或已构造的 anchor）规范为 { selector, tag, label, excerpt }，与 Host/review-core 兼容。 */
  function makeComposerAnchor(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const selector = typeof raw.selector === 'string' ? raw.selector.trim() : '';
    if (!selector) return null;
    const tag = typeof raw.tag === 'string' ? raw.tag.slice(0, 40) : '';
    const rawLabel = typeof raw.label === 'string' ? raw.label.replace(/\s+/g, ' ').trim() : '';
    const rawExcerpt = typeof raw.excerpt === 'string'
      ? raw.excerpt
      : (typeof raw.text === 'string' ? raw.text : rawLabel);
    const excerpt = rawExcerpt.replace(/\s+/g, ' ').trim().slice(0, 120);
    const short = excerpt.slice(0, 24);
    const label = rawLabel || (short ? `${tag || 'element'} · ${short}` : (tag || '元素'));
    return { selector: selector.slice(0, 2000), tag, label: label.slice(0, 300), excerpt };
  }

  /** 桥的 element selection -> { selector, tag, label, excerpt }；与旧同源 makeAnchor 的展示格式一致。 */
  function anchorFromBridgeSelection(message) {
    if (!message || typeof message !== 'object' || typeof message.selector !== 'string' || !message.selector.trim()) return null;
    const tag = typeof message.tag === 'string' ? message.tag.slice(0, 40) : '';
    const rawText = typeof message.text === 'string' && message.text
      ? message.text
      : (typeof message.label === 'string' ? message.label : '');
    const excerpt = rawText.replace(/\s+/g, ' ').trim().slice(0, 120);
    const short = excerpt.slice(0, 24);
    return makeComposerAnchor({
      selector: message.selector,
      tag,
      label: short ? `${tag || 'element'} · ${short}` : (tag || '元素'),
      excerpt,
    });
  }

  function openComposer(anchorInput) {
    const anchor = makeComposerAnchor(anchorInput);
    if (!anchor) return;
    const s = getState();
    if (s.editingId) {
      const editing = getNote(s.editingId);
      announce(`先保存或取消批注 ${editing ? editing.number : ''} 的修改，再标记新问题`);
      focusEditor();
      return;
    }
    const flight = s.batches.some((batch) => ['inserting', 'updating', 'sending', 'submitted'].includes(batch.status));
    if (flight) {
      announce('上一批正在处理或在等待回应，请稍后再新增批注');
      return;
    }
    hovered = null;
    bridge.update((draft) => {
      if (draft.composer) { draft.composer.anchor = anchor; draft.composer.error = ''; }
      else draft.composer = { anchor, text: '', error: '' };
      draft.selectedId = null;
    });
    win.requestAnimationFrame(() => focusComposer());
  }

  function closeComposer({ focusTarget = false } = {}) {
    const hadComposer = Boolean(getState().composer);
    const previous = getState().composer && getState().composer.anchor;
    bridge.update((draft) => { draft.composer = null; });
    if (drawerOnly) {
      if (hadComposer) bridge.composerDone('cancelled');
      return;
    }
    if (focusTarget && previous) revealTarget(previous.selector);
  }

  function addCurrentNote() {
    const s = getState();
    if (!s.composer) return;
    const comment = s.composer.text.trim();
    if (!comment) {
      bridge.update((draft) => {
        if (draft.composer) draft.composer.error = '先写一句具体的问题，再标记。';
      });
      win.requestAnimationFrame(() => focusComposer());
      announce('批注还是空的，请先写一句具体的问题');
      return;
    }
    const anchor = s.composer.anchor;
    const newNumber = s.nextNumber;
    let newId = '';
    bridge.update((draft) => {
      const number = draft.nextNumber;
      draft.nextNumber += 1;
      const note = {
        id: `n-${draft.generation}-${number}`,
        number,
        anchor: { ...anchor },
        targetId: anchor.selector,
        label: anchor.label,
        comment,
        status: 'draft',
        include: true,
        reply: null,
        replyReceivedAt: null,
      };
      draft.notes.push(note);
      draft.composer = null;
      draft.selectedId = note.id;
      newId = note.id;
    });
    win.requestAnimationFrame(() => {
      bringCardIntoRail(newId);
      const pin = $(`.pin[data-note-id="${newId}"]`);
      if (pin) pin.focus({ preventScroll: true });
    });
    if (drawerOnly) bridge.composerDone('saved');
    announce(`批注 ${newNumber} 已加入批注栏，待添加到对话`);
  }

  /* ── 批注栏与内联编辑 ───────────────────────────────── */

  function editorHtml(note) {
    const s = getState();
    const hasError = Boolean(s.editingError);
    const error = hasError
      ? `<p class="note-edit__error" id="noteEditError" role="alert">${escapeHtml(s.editingError)}</p>`
      : '';
    return `
      <div class="note-edit">
        <label class="note-edit__label" for="noteEditText">修改批注 ${escapeHtml(note.number)}</label>
        <textarea id="noteEditText" rows="3" placeholder="${escapeHtml(PLACEHOLDER)}" aria-describedby="noteEditHint${hasError ? ' noteEditError' : ''}"${hasError ? ' aria-invalid="true"' : ''}>${escapeHtml(s.editingText)}</textarea>
        <p class="note-edit__hint" id="noteEditHint">⌘/Ctrl + Enter 保存，Esc 取消。只改文字，不改元素。</p>
        ${error}
        <div class="note-edit__actions">
          <button type="button" class="btn btn--quiet" data-action="cancel-edit">取消</button>
          <button type="button" class="btn btn--primary" data-action="save-edit">保存修改</button>
        </div>
      </div>`;
  }

  function actionsHtml(note) {
    const expanded = openMenuId === note.id;
    const id = escapeHtml(note.id);
    const number = escapeHtml(note.number);
    return `<div class="note-card__actions">
      <button type="button" class="note-menu__trigger" data-action="toggle-note-menu" data-note-id="${id}" data-focus-key="menu-${id}" aria-haspopup="menu" aria-expanded="${expanded}" aria-controls="noteMenu" aria-label="批注 ${number} 的更多操作" title="更多操作"><span aria-hidden="true">⋯</span></button>
    </div>`;
  }

  function noteMenuItems(note) {
    const id = escapeHtml(note.id);
    const items = [`<button type="button" class="note-menu__item" role="menuitem" data-action="locate" data-note-id="${id}">定位到成果</button>`];
    if (note.status === 'draft' || note.status === 'inserted') {
      const included = note.include !== false;
      items.push(`<button type="button" class="note-menu__item" role="menuitemcheckbox" aria-checked="${included}" data-action="toggle-include" data-note-id="${id}">${included ? '移出本批' : '纳入本批'}</button>`);
      items.push(`<button type="button" class="note-menu__item" role="menuitem" data-action="edit-note" data-note-id="${id}">编辑</button>`);
      items.push(`<button type="button" class="note-menu__item note-menu__item--danger" role="menuitem" data-action="delete-note" data-note-id="${id}">删除</button>`);
    } else if (note.status === 'waiting') {
      items.push(`<button type="button" class="note-menu__item" role="menuitem" data-action="resolve-note" data-note-id="${id}">确认解决</button>`);
    } else if (note.status === 'resolved') {
      items.push(`<button type="button" class="note-menu__item" role="menuitem" data-action="reopen-note" data-note-id="${id}">重新打开</button>`);
    }
    return items.join('');
  }

  function replyHtml(note) {
    if (note.reply) {
      return `<div class="note-card__reply"><span class="note-card__reply-label">AI 回应</span><div class="reply-text">${textHtml(note.reply)}</div></div>`;
    }
    if (note.status === 'waiting') return '<div class="note-card__waiting">AI 已回应这条批注，待你确认是否解决。</div>';
    if (note.status === 'inserted') return '<div class="note-card__waiting">已放入主窗输入框，尚未发送；可继续编辑、删除或调整选区，再用底部「更新到对话」同步。</div>';
    if (note.status === 'sent') return '<div class="note-card__waiting">已发送，等待 AI 回应。</div>';
    if (note.status === 'sending') return '<div class="note-card__waiting">正在随这批添加到主窗输入框…</div>';
    return '';
  }

  function changeHtml(note) {
    if (!note.change) return '';
    const edits = Array.isArray(note.change.edits) ? note.change.edits : [];
    if (!edits.length) return '';
    const status = note.changeStatus || 'ready';
    const statusAttr = escapeHtml(status);
    const label = CHANGE_STATUS_LABEL[status] || CHANGE_STATUS_LABEL.ready;
    // 仅作展示层的「基于旧修订」提示，不改写权威 changeStatus，也不放宽服务端 CAS。
    // 应用成功后，其它同批 suggestion 的 baseRevision 已落后；撤销后 currentRevision 回到旧值，提示自动消失。
    const staleBase = isChangeBasedOnOldRevision(note, getState().currentRevision);
    const staleNote = staleBase
      ? '<p class="change-card__stale" role="status">此建议基于旧修订：成果已更新，应用可能因版本冲突被拒绝。可撤销最近一次写回后重试，或重新提交批注获取新建议。</p>'
      : '';
    const items = edits.map((edit) => {
      const oldText = escapeHtml(typeof edit.oldText === 'string' ? edit.oldText : '');
      const newText = escapeHtml(typeof edit.newText === 'string' ? edit.newText : '');
      return `<li class="change-edit"><span class="change-edit__old">${oldText}</span><span class="change-edit__arrow" aria-hidden="true">→</span><span class="change-edit__new">${newText}</span></li>`;
    }).join('');
    const message = note.changeMessage ? `<p class="change-card__message" role="status">${escapeHtml(note.changeMessage)}</p>` : '';
    const revShort = note.appliedRevision ? note.appliedRevision.replace(/^rv-/, '').slice(0, 8) : '';
    const meta = status === 'applied'
      ? `<span class="change-card__rev">已写回 新修订 ${escapeHtml(revShort)} · 可撤销最近一次</span>`
      : (note.appliedRevision ? `<span class="change-card__rev">已写回 ${escapeHtml(note.appliedRevision)}</span>` : '');
    let actions = '';
    const id = escapeHtml(note.id);
    const number = escapeHtml(note.number);
    if (status === 'ready') {
      actions = `<button type="button" class="btn btn--primary btn--small" data-action="apply-change" data-note-id="${id}" aria-label="应用批注 ${number} 的改稿建议">应用此建议</button>`;
    } else if (status === 'applying') {
      actions = `<button type="button" class="btn btn--primary btn--small" disabled aria-label="正在应用改稿建议">应用中…</button>`;
    } else if (status === 'error') {
      actions = `<button type="button" class="btn btn--primary btn--small" data-action="apply-change" data-note-id="${id}" aria-label="重试应用批注 ${number} 的改稿建议">重试应用此建议</button>`;
    }
    return `<div class="change-card${staleBase ? ' change-card--stale' : ''}" data-status="${statusAttr}" data-revision-stale="${staleBase ? 'true' : 'false'}">
      <div class="change-card__head">
        <span class="change-card__title" aria-hidden="true">改稿建议</span>
        <span class="change-status change-status--${statusAttr}">${escapeHtml(label)}</span>
      </div>
      ${message}
      ${staleNote}
      <ul class="change-edit-list">${items}</ul>
      ${meta}
      ${actions ? `<div class="change-card__actions">${actions}</div>` : ''}
    </div>`;
  }

  function renderRailIndex() {
    const notes = sortedNotes();
    const multi = notes.length > RAIL_FOCUS_THRESHOLD;
    const controls = byId('railControls');
    const index = byId('railIndex');
    if (!controls || !index) return;
    controls.hidden = !multi;
    // M6h：完全展开时不显示索引；索引只在「只看当前」出现。
    index.hidden = !usesFocusMode();
    if (!usesFocusMode()) { index.innerHTML = ''; return; }
    const s = getState();
    const active = usesFocusMode() && s.selectedId && notes.some((note) => note.id === s.selectedId)
      ? s.selectedId : (usesFocusMode() ? notes[0].id : s.selectedId);
    index.innerHTML = notes.map((note) => {
      const id = escapeHtml(note.id);
      const status = escapeHtml(note.status);
      const number = escapeHtml(note.number);
      return `<li>
      <button type="button" class="rail-index__item${note.id === active ? ' is-selected' : ''}" data-action="focus-index" data-note-id="${id}" data-focus-key="index-${id}" data-status="${status}" title="${escapeHtml(note.label)}" aria-label="定位批注 ${number}：${escapeHtml(note.label)}${note.id === active ? '，当前' : ''}"${note.id === active ? ' aria-current="true"' : ''}>
        <span class="rail-index__num">${number}</span>
      </button>
    </li>`;
    }).join('');
    for (const button of $$('.rail-mode__btn', controls)) {
      button.setAttribute('aria-pressed', String(button.dataset.mode === railMode));
    }
  }

  /** 栏头只保留一个汇总状态；细粒度状态仍在各卡操作与地栏说明里。 */
  function railStateInfo(notes) {
    if (!notes.length) return null;
    if (notes.some((note) => note.status === 'frozen')) return { state: 'frozen', text: '已冻结' };
    if (notes.some((note) => note.status === 'waiting')) return { state: 'waiting', text: '待确认' };
    if (notes.some((note) => note.status === 'sent' || note.status === 'sending')) return { state: 'waiting', text: '等待回应' };
    if (notes.some((note) => note.status === 'inserted' || note.status === 'inserting')) return { state: 'inserted', text: '已入框' };
    if (notes.every((note) => note.status === 'resolved')) return { state: 'resolved', text: '已解决' };
    return { state: 'draft', text: '待添加' };
  }

  function renderNotes(previousListScroll = 0) {
    const s = getState();
    const notes = sortedNotes();
    const counts = { draft: 0, inserting: 0, inserted: 0, frozen: 0, sending: 0, sent: 0, waiting: 0, resolved: 0 };
    for (const note of notes) counts[note.status] = (counts[note.status] || 0) + 1;
    byId('railTotal').textContent = `${notes.length} 条`;
    const railState = byId('railState');
    const stateInfo = railStateInfo(notes);
    if (railState) {
      railState.hidden = !stateInfo;
      railState.textContent = stateInfo ? stateInfo.text : '';
      if (stateInfo) railState.dataset.state = stateInfo.state;
    }
    const railNotice = byId('railNotice');
    if (railNotice) {
      const frozen = notes.some((note) => note.status === 'frozen');
      railNotice.hidden = !frozen;
      railNotice.textContent = frozen ? '这一批已被手动改动，已冻结为只读。请直接在主窗输入框里编辑并发送。' : '';
    }
    byId('railSummary').innerHTML = notes.length
      ? Object.entries(counts).filter(([, count]) => count > 0)
        .map(([status, count]) => `<span class="summary-chip" data-status="${status}"><i aria-hidden="true"></i>${SUMMARY_LABEL[status]} ${count}</span>`).join('')
      : '';
    renderRailIndex();
    const list = byId('notesList');
    if (!notes.length) {
      if (resizeObserver) for (const card of $$('.note-card', list)) resizeObserver.unobserve(card);
      const emptyCopy = drawerOnly && artifactMode === 'browse'
        ? '现在处于浏览模式。切到「批注」，点选成果上的文字或元素，写第一条。'
        : '在左侧成果上点一个元素，写下第一条；再回本栏添加到对话。';
      const emptyCta = drawerOnly && artifactMode === 'browse'
        ? '<button type="button" class="rail-empty__start" data-action="start-annotate">开始批注</button>'
        : '';
      list.innerHTML = `<li class="rail-empty" tabindex="-1"><span class="rail-empty__glyph" aria-hidden="true">＋</span><strong>这版还没有批注</strong><p>${emptyCopy}</p>${emptyCta}</li>`;
      list.scrollTop = 0;
      resetAnchorPlacement();
      return;
    }
    const focus = usesFocusMode();
    let visible = notes;
    if (focus) {
      const selected = notes.find((note) => note.id === s.selectedId) || notes[0];
      visible = selected ? [selected] : [];
    }
    if (resizeObserver) for (const card of $$('.note-card', list)) resizeObserver.unobserve(card);
    list.innerHTML = visible.map((note) => {
      const selected = note.id === s.selectedId;
      const editing = note.id === s.editingId;
      const id = escapeHtml(note.id);
      const status = escapeHtml(note.status);
      const number = escapeHtml(note.number);
      const targetId = escapeHtml(note.targetId);
      const body = editing ? editorHtml(note)
        : `<p class="note-card__comment">${textHtml(note.comment)}</p>${replyHtml(note)}${changeHtml(note)}`;
      return `<li class="note-card${selected ? ' is-selected' : ''}${editing ? ' is-editing' : ''}" data-note-id="${id}" data-focus-key="note-${id}" data-status="${status}" data-number="${number}" data-target-id="${targetId}" ${selected ? ' aria-current="true"' : ''} tabindex="-1">
        <div class="note-card__head">
          <span class="note-number">${number}</span>
          <span class="note-card__anchor">${escapeHtml(note.label)}</span>
          ${editing || note.status === 'frozen' ? '' : actionsHtml(note)}
        </div>
        ${body}
      </li>`;
    }).join('');
    if (resizeObserver) for (const card of $$('.note-card', list)) resizeObserver.observe(card);
    list.scrollTop = previousListScroll;
    applyAnchorPlacement(previousListScroll);
  }

  function resetAnchorPlacement() {
    const list = byId('notesList');
    if (!list) return;
    for (const card of $$('.note-card', list)) {
      card.style.order = '';
      card.style.marginTop = '';
    }
  }

  /**
   * M6h：四条以内时把卡片头部的纵向中心对齐到成果上可见锚点。
   * 只向下避让（保持从上到下的阅读顺序），不回推，避免卡片叠压；
   * 窄屏堆叠、索引聚焦、超过四条或锚点均不可见时回落为普通列表。
   */
  function applyAnchorPlacement(previousListScroll) {
    const list = byId('notesList');
    if (!list) return;
    const cards = $$('.note-card', list);
    if (!drawerOnly || railLayout === 'stacked' || usesFocusMode() || cards.length > 4 || !railAnchors.size) {
      resetAnchorPlacement();
      return;
    }
    const style = win.getComputedStyle(list);
    const padTop = parseFloat(style.paddingTop) || 0;
    const gap = parseFloat(style.rowGap) || parseFloat(style.gap) || 8;
    const entries = cards.map((card) => ({
      card,
      y: railAnchors.has(card.dataset.noteId) ? railAnchors.get(card.dataset.noteId) : null,
    }));
    if (!entries.some((entry) => Number.isFinite(entry.y))) {
      resetAnchorPlacement();
      return;
    }
    // 重排时临时清空外边距会缩短内容高度；用重渲染前保存的值，避免浏览器在中间
    // 布局把 scrollTop 夹到 0 后再被当作物证，最后按原位置计算落位并显式恢复。
    const preservedScroll = Number.isFinite(previousListScroll) ? previousListScroll : list.scrollTop;
    for (const entry of entries) { entry.card.style.order = ''; entry.card.style.marginTop = ''; }
    entries.sort((a, b) => {
      const ay = Number.isFinite(a.y) ? a.y : Infinity;
      const by = Number.isFinite(b.y) ? b.y : Infinity;
      return ay - by;
    });
    entries.forEach((entry, position) => { entry.card.style.order = String(position); });
    const listRect = list.getBoundingClientRect();
    let previousBottom = padTop - gap;
    for (const entry of entries) {
      const { card, y } = entry;
      const head = $('.note-card__head', card) || card;
      const headRect = head.getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      // 头部中心相对卡片顶边的偏移（含卡片内边距与边框），保证对齐的是头部中心而不是高度数字。
      const headOffset = (headRect.top + headRect.height / 2 - cardRect.top) || (cardRect.height / 2);
      const flowTop = previousBottom + gap;
      const desiredTop = Number.isFinite(y)
        ? Math.max(padTop, y - listRect.top + preservedScroll - headOffset)
        : null;
      const targetTop = desiredTop === null ? flowTop : Math.max(desiredTop, flowTop);
      const height = card.offsetHeight;
      const marginTop = Math.max(0, Math.round(targetTop - flowTop));
      card.style.marginTop = `${marginTop}px`;
      // 用实际写入的整数边距推进下一条的 flowTop，保证相邻卡片间距精确为 8px。
      previousBottom = flowTop + marginTop + height;
    }
    list.scrollTop = preservedScroll;
  }

  function renderNoteMenu() {
    const menu = byId('noteMenu');
    if (!menu) return;
    const activeBefore = doc.activeElement;
    const focusWasInMenu = Boolean(activeBefore && activeBefore !== menu && menu.contains(activeBefore));
    const focusedAction = focusWasInMenu ? activeBefore.getAttribute('data-action') : '';
    const note = openMenuId ? getNote(openMenuId) : null;
    const trigger = openMenuId
      ? $$('.note-menu__trigger').find((el) => el.dataset.noteId === openMenuId)
      : null;
    if (!note || !trigger) {
      menu.hidden = true;
      menu.innerHTML = '';
      openMenuId = null;
      return;
    }
    menu.innerHTML = noteMenuItems(note);
    menu.hidden = false;
    const triggerRect = trigger.getBoundingClientRect();
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    const left = Math.max(8, Math.min(triggerRect.right - width, win.innerWidth - width - 8));
    let top = triggerRect.bottom + 6;
    if (top + height > win.innerHeight - 8) top = Math.max(8, triggerRect.top - height - 6);
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
    // 重绘（renderAll / 尺寸变化 / 宿主推送 railAnchors）期间若焦点仍在菜单内，
    // 把焦点还给同一个 data-action；动作项已不存在时落到首个菜单项，而不是丢到 body。
    // 菜单由触发器打开时焦点还在触发器上，这里不主动抢焦点（首次聚焦由 focusNoteMenu 负责）。
    if (focusWasInMenu) {
      const items = $$('[role^="menuitem"]', menu);
      const target = (focusedAction && items.find((item) => item.getAttribute('data-action') === focusedAction))
        || items[0];
      if (target) target.focus({ preventScroll: true });
    }
  }

  function focusNoteMenu() {
    const first = $('#noteMenu [role^="menuitem"]');
    if (first) first.focus({ preventScroll: true });
  }

  function closeNoteMenu({ focusTrigger = false } = {}) {
    const previous = openMenuId;
    openMenuId = null;
    for (const trigger of $$('.note-menu__trigger')) trigger.setAttribute('aria-expanded', 'false');
    const menu = byId('noteMenu');
    if (menu) { menu.hidden = true; menu.innerHTML = ''; }
    if (focusTrigger && previous) {
      const trigger = $$('.note-menu__trigger').find((el) => el.dataset.noteId === previous);
      if (trigger) trigger.focus({ preventScroll: true });
      else win.requestAnimationFrame(() => {
        const retry = $$('.note-menu__trigger').find((el) => el.dataset.noteId === previous);
        if (retry) retry.focus({ preventScroll: true });
      });
    }
  }

  function renderBatchBar() {
    const s = getState();
    const bar = byId('batchBar');
    const drafts = s.notes.filter((note) => note.status === 'draft');
    const included = drafts.filter((note) => note.include !== false);
    const batches = s.batches || [];
    const latest = batches.length ? batches[batches.length - 1] : null;
    const flight = latest && ['inserting', 'inserted', 'updating', 'sending', 'submitted'].includes(latest.status) ? latest : null;
    if (!bestBar(s, drafts, included, latest, flight)) { bar.hidden = true; bar.innerHTML = ''; return; }
    const view = bestBar(s, drafts, included, latest, flight);
    bar.hidden = false;
    bar.dataset.state = view.state;
    bar.setAttribute('aria-label', `本批状态：${view.title}`);
    bar.innerHTML = `
      <div class="batch-bar__row">
        <div class="batch-bar__title"><i aria-hidden="true"></i><span>${escapeHtml(view.title)}</span></div>
        ${view.badge ? `<span class="status-pill" data-status="${escapeHtml(view.badgeStatus || 'draft')}">${escapeHtml(view.badge)}</span>` : ''}
      </div>
      ${view.hint ? `<p class="batch-bar__hint">${escapeHtml(view.hint)}</p>` : ''}
      ${view.actions || ''}`;
  }

  function bestBar(s, drafts, included, latest, flight) {
    if (flight) {
      if (flight.status === 'inserting' || flight.status === 'updating' || flight.status === 'sending') {
        return {
          state: 'inserting',
          title: flight.status === 'updating' ? `第 ${flight.number} 批正在更新到输入框…` : `第 ${flight.number} 批正在添加到输入框…`,
          badge: flight.status === 'updating' ? '更新中' : '添加中',
          badgeStatus: 'inserting',
          hint: `${flight.noteIds.length} 条批注只会追加到主窗输入区，不会发送。`,
          actions: '',
        };
      }
      if (flight.status === 'inserted') {
        return {
          state: 'inserted',
          title: `第 ${flight.number} 批已放入输入框 · 尚未发送`,
          badge: '未发送',
          badgeStatus: 'inserted',
          hint: `${flight.noteIds.length} 条批注已在主窗输入区，仍未发送。可继续编辑、删除或调整「纳入本批」；有改动后在底部点「更新到对话」。`,
          actions: '<div class="batch-bar__actions"><span class="batch-bar__count">待你确认并发送，不会自动提交</span></div>',
        };
      }
      return {
        state: flight.status,
        title: `第 ${flight.number} 批已发送 · 等待 AI 回应`,
        badge: '已发送',
        badgeStatus: 'sent',
        hint: `${flight.noteIds.length} 条批注已发送并等待回应 · 回执会按 noteId 自动匹配`,
        actions: '',
      };
    }
    const pendingReplies = s.notes.some((note) => note.status === 'waiting');
    const aiFailurePending = latest && latest.status === 'error-ai'
      && s.notes.some((note) => latest.noteIds.includes(note.id) && note.status === 'sent');
    // A ready (included) next draft takes precedence. An excluded leftover alone must not hide
    // returned replies or a failed AI turn: those need the reviewer's attention first.
    if (drafts.length && (included.length > 0 || (!pendingReplies && !aiFailurePending))) {
      const lastError = latest && latest.status === 'error' ? latest.error : '';
      const disabled = !included.length || s.submitting;
      const carry = pendingReplies ? ` 另有 ${s.notes.filter((note) => note.status === 'waiting').length} 条回执待你确认。` : '';
      return {
        state: lastError ? 'error' : 'draft',
        title: lastError ? `上一批未放入：恢复 ${drafts.length} 条待添加` : `待添加 ${drafts.length} 条 · 本批纳入 ${included.length} 条`,
        badge: lastError ? '需重试' : '未提交',
        badgeStatus: 'draft',
        hint: lastError
          ? `${lastError} 草稿已保留，可修改后重新「添加到对话」。`
          : '点「添加到对话」只会把文字追加到主窗输入框，不会自动发送；请到主窗确认后手动发送。未勾选的批注留在草稿里。' + carry,
        actions: `<div class="batch-bar__actions"><span class="batch-bar__count">已勾选 ${included.length} / ${drafts.length} · 用画布底部的「添加到对话」</span></div>`,
      };
    }
    if (latest) {
      if (latest.status === 'frozen') {
        return {
          state: 'frozen',
          title: `第 ${latest.number} 批已手动改动 · 已冻结`,
          badge: '不再同步',
          badgeStatus: 'draft',
          hint: '输入框里的原文已被你手动修改；本批转为只读，不会再自动更新或覆盖，请直接在主窗编辑并发送。',
          actions: '',
        };
      }
      if (latest.status === 'replied') {
        const replied = s.notes.filter((note) => note.status === 'waiting' || note.status === 'resolved').length;
        return {
          state: 'replied',
          title: `第 ${latest.number} 批已收到 AI 回执 · ${replied} 条待确认或已解决`,
          badge: '待你确认',
          badgeStatus: 'waiting',
          hint: '回执已按 noteId 回到对应批注卡；逐条确认解决，或随时重新打开。'
            + (drafts.length ? ` 还有 ${drafts.length} 条草稿未纳入下一批。` : ''),
          actions: '',
        };
      }
      if (latest.status === 'error-ai' || latest.status === 'error') {
        return {
          state: 'error',
          title: latest.status === 'error-ai' ? `第 ${latest.number} 批未收到 AI 回应` : `第 ${latest.number} 批未添加到对话`,
          badge: '出错',
          badgeStatus: 'draft',
          hint: latest.error || '当前没有可展示的回执。',
          actions: '',
        };
      }
    }
    return null;
  }

  function captureFocus() {
    const active = doc.activeElement;
    if (!active || !root.contains(active)) return null;
    const id = active.id || '';
    const key = active.getAttribute && active.getAttribute('data-focus-key');
    let start;
    let end;
    try {
      if (typeof active.selectionStart === 'number') { start = active.selectionStart; end = active.selectionEnd; }
    } catch { /* ignore */ }
    return { id, key, start, end };
  }

  function restoreFocus(snapshot) {
    if (!snapshot) return;
    let el = snapshot.id ? byId(snapshot.id) : null;
    if (!el && snapshot.key) el = $(`[data-focus-key="${snapshot.key}"]`);
    if (!el) return;
    try {
      el.focus({ preventScroll: true });
      if (typeof snapshot.start === 'number' && typeof el.setSelectionRange === 'function' && snapshot.start <= el.value.length) {
        el.setSelectionRange(snapshot.start, Math.min(snapshot.end, el.value.length));
      }
    } catch { /* ignore */ }
  }

  function renderUndo() {
    const btn = byId('undoWritebackBtn');
    if (!btn) return;
    const wb = getState().writeback;
    const can = Boolean(wb && wb.canUndo && wb.last && wb.last.id);
    btn.hidden = !can;
    btn.disabled = !can;
    if (can) btn.setAttribute('aria-label', '撤销最近一次写回，恢复原入口 HTML');
  }

  function renderAll() {
    if (destroyed) return;
    const snapshot = captureFocus();
    const railScroll = byId('notesList').scrollTop;
    renderPins();
    renderNotes(railScroll);
    renderComposer();
    renderNoteMenu();
    renderBatchBar();
    renderUndo();
    restoreFocus(snapshot);
    // 批注集合/状态变化后把 anchors 同步给产物桥；桥回传 geometry 后重绘浮层。
    syncBridgeAnnotations();
    scheduleRailGeometry();
    if (bridge.reportRailMode) bridge.reportRailMode(railMode);
  }

  /* ── 案台内动作 ─────────────────────────────────────── */

  function selectPin(noteId) {
    const note = getNote(noteId);
    if (!note) return;
    bridge.update((draft) => { draft.selectedId = noteId; });
    win.requestAnimationFrame(() => {
      focusNoteCard(noteId);
      scheduleRailGeometry();
      announce(`已选中批注 ${note.number}，可在批注栏查看或使用更多操作`);
    });
  }

  function locateNote(noteId) {
    const note = getNote(noteId);
    if (!note) return;
    bridge.update((draft) => { draft.selectedId = noteId; });
    if (bridge.reportRailMode) bridge.reportRailMode(railMode);
    bridge.revealAnchor(noteId, noteSelector(note));
    win.requestAnimationFrame(() => {
      if (!drawerOnly) revealTarget(noteSelector(note));
      focusNoteCard(noteId);
      scheduleRailGeometry();
      announce(`已定位批注 ${note.number}：${noteLabel(note)}`);
    });
  }

  // 批注栏索引或卡片被选中：选中卡片；联动双窗下索引定位两端、卡片把成果滚到对应锚点。
  function selectFromRail(noteId, options = {}) {
    const note = getNote(noteId);
    if (!note) return;
    const revealAnchor = options.revealAnchor === true;
    if (getState().selectedId !== noteId) bridge.update((draft) => { draft.selectedId = noteId; });
    if (bridge.reportRailMode) bridge.reportRailMode(railMode);
    win.requestAnimationFrame(() => {
      if (revealAnchor) bridge.revealAnchor(noteId, noteSelector(note));
      focusNoteCard(noteId);
      scheduleRailGeometry();
      if (revealAnchor) announce(`已定位批注 ${note.number}：${noteLabel(note)}`);
      else announce(`已选中批注 ${note.number}，可在批注栏查看或使用更多操作`);
    });
  }

  function setRailMode(mode) {
    const next = mode === 'focus' ? 'focus' : 'linked';
    if (railMode === next) return;
    railMode = next;
    if (bridge.reportRailMode) bridge.reportRailMode(railMode);
    if (next === 'focus') {
      const notes = sortedNotes();
      const s = getState();
      if (notes.length && !notes.some((note) => note.id === s.selectedId)) {
        bridge.update((draft) => { draft.selectedId = notes[0].id; });
      }
    }
    renderAll();
    scheduleRailGeometry();
    announce(next === 'focus'
      ? '已切到只看当前：只显示当前一条批注，点上方编号切换'
      : '已切回全部展开：批注栏完整列出全部批注');
  }

  function startEdit(noteId) {
    const note = getNote(noteId);
    if (!note || (note.status !== 'draft' && note.status !== 'inserted')) return;
    const s = getState();
    if (s.composer) {
      announce('先完成或取消正在写的批注，再修改已有批注');
      focusComposer();
      return;
    }
    if (s.editingId) {
      if (s.editingId === noteId) { focusEditor(); return; }
      bridge.update((draft) => { draft.editingError = '先保存或取消当前修改，再编辑下一条。'; });
      win.requestAnimationFrame(() => focusEditor());
      announce('先保存或取消当前修改，再编辑下一条');
      return;
    }
    bridge.update((draft) => {
      draft.editingId = note.id; draft.editingText = note.comment; draft.editingError = ''; draft.selectedId = note.id;
    });
    win.requestAnimationFrame(() => focusEditor());
  }

  function saveEdit() {
    const s = getState();
    if (!s.editingId) return;
    const note = getNote(s.editingId);
    if (!note) return;
    const comment = s.editingText.trim();
    if (!comment) {
      bridge.update((draft) => { draft.editingError = '批注不能为空，写一句具体的问题。'; });
      win.requestAnimationFrame(() => focusEditor());
      announce('批注不能为空，还没有保存');
      return;
    }
    const noteId = note.id;
    const number = note.number;
    bridge.update((draft) => {
      const current = draft.notes.find((item) => item.id === noteId);
      if (current) current.comment = comment;
      draft.editingId = null; draft.editingText = ''; draft.editingError = '';
    });
    win.requestAnimationFrame(() => focusNoteCard(noteId));
    announce(`批注 ${number} 已保存修改`);
  }

  function cancelEdit() {
    const s = getState();
    if (!s.editingId) return;
    const noteId = s.editingId;
    const note = getNote(noteId);
    bridge.update((draft) => { draft.editingId = null; draft.editingText = ''; draft.editingError = ''; });
    win.requestAnimationFrame(() => focusNoteCard(noteId));
    announce(note ? `已取消批注 ${note.number} 的修改` : '已取消修改');
  }

  function deleteNote(noteId) {
    const s = getState();
    const note = getNote(noteId);
    if (!note || (note.status !== 'draft' && note.status !== 'inserted')) return;
    const ordered = sortedNotes();
    const index = ordered.findIndex((item) => item.id === noteId);
    const remaining = ordered.filter((item) => item.id !== noteId);
    const nearest = remaining[index] || remaining[index - 1] || null;
    bridge.update((draft) => {
      draft.notes = draft.notes.filter((item) => item.id !== noteId);
      if (draft.editingId === noteId) { draft.editingId = null; draft.editingText = ''; draft.editingError = ''; }
      if (draft.selectedId === noteId) draft.selectedId = nearest ? nearest.id : null;
    });
    win.requestAnimationFrame(() => {
      if (remaining.length) focusNoteCard(getState().selectedId || nearest.id);
      else $('.rail-empty')?.focus({ preventScroll: true });
    });
    announce(`批注 ${note.number} 已删除，还剩 ${remaining.length} 条`);
  }

  function resolveNote(noteId) {
    const s = getState();
    const note = getNote(noteId);
    if (!note || note.status !== 'waiting') return;
    bridge.update((draft) => {
      const current = draft.notes.find((item) => item.id === noteId);
      if (current) { current.status = 'resolved'; current.resolvedAt = new Date().toISOString(); }
      draft.selectedId = noteId;
    });
    win.requestAnimationFrame(() => focusNoteActionSync(noteId, 'reopen-note'));
    announce(`批注 ${note.number} 已确认解决，可在此卡重新打开`);
  }

  function reopenNote(noteId) {
    const s = getState();
    const note = getNote(noteId);
    if (!note || note.status !== 'resolved') return;
    bridge.update((draft) => {
      const current = draft.notes.find((item) => item.id === noteId);
      if (current) { current.status = 'waiting'; current.resolvedAt = null; }
      draft.selectedId = noteId;
    });
    win.requestAnimationFrame(() => focusNoteActionSync(noteId, 'resolve-note'));
    announce(`批注 ${note.number} 已重新打开，回到待你确认`);
  }

  function applyChange(noteId) {
    const note = getNote(noteId);
    if (!note || !note.change || note.changeStatus === 'applying') return;
    bridge.requestApply(noteId);
    announce(`批注 ${note.number} 的改稿建议已提交，将只改入口 HTML，可撤销`);
  }

  function undoWriteback() {
    const wb = getState().writeback;
    if (!wb || !wb.canUndo || !wb.last || !wb.last.id) return;
    bridge.requestUndo();
    announce('已请求撤销最近一次写回，将恢复原入口 HTML');
  }

  function handleAction(action, element) {
    const noteId = element.dataset.noteId;
    switch (action) {
      case 'toggle-note-menu': {
        if (!noteId) break;
        if (openMenuId === noteId) { closeNoteMenu({ focusTrigger: true }); break; }
        if (openMenuId) closeNoteMenu();
        openMenuId = noteId;
        // 打开菜单只改触发器与菜单本身，不重建批注列表；否则重建期间的
        // scrollTop 复位会触发 onRailScroll 把刚打开的菜单立刻关掉。
        const trigger = $$('.note-menu__trigger').find((el) => el.dataset.noteId === noteId);
        if (trigger) trigger.setAttribute('aria-expanded', 'true');
        renderNoteMenu();
        win.requestAnimationFrame(focusNoteMenu);
        break;
      }
      case 'cancel-composer': closeComposer({ focusTarget: true }); break;
      case 'add-note': addCurrentNote(); break;
      case 'select-note': if (noteId) selectPin(noteId); break;
      case 'start-annotate': if (bridge.enterAnnotate) bridge.enterAnnotate(); break;
      case 'focus-index': if (noteId) selectFromRail(noteId, { revealAnchor: true }); break;
      case 'set-rail-mode': setRailMode(element.dataset.mode); break;
      case 'toggle-include': {
        if (!noteId) break;
        const note = getNote(noteId);
        if (!note || (note.status !== 'draft' && note.status !== 'inserted')) break;
        const next = note.include === false;
        bridge.update((draft) => {
          const current = draft.notes.find((item) => item.id === noteId);
          if (current) current.include = next;
        });
        closeNoteMenu();
        announce(next ? `批注 ${note.number} 已纳入本批` : `批注 ${note.number} 已移出本批`);
        break;
      }
      case 'locate': if (noteId) locateNote(noteId); break;
      case 'edit-note': if (noteId) startEdit(noteId); break;
      case 'save-edit': saveEdit(); break;
      case 'cancel-edit': cancelEdit(); break;
      case 'delete-note': if (noteId) deleteNote(noteId); break;
      case 'resolve-note': if (noteId) resolveNote(noteId); break;
      case 'reopen-note': if (noteId) reopenNote(noteId); break;
      case 'apply-change': if (noteId) applyChange(noteId); break;
      case 'undo-writeback': undoWriteback(); break;
      case 'add-batch': bridge.addBatchToConversation(); break;
      case 'toggle-mark-mode': toggleMarkMode(); break;
      case 'retry-artifact-load': retryArtifactLoad(); break;
      default: break;
    }
  }

  /* ── 批注模式与成果 iframe 生命周期 ───────────────── */

  function syncDocIdentity() {
    const artifact = bridge.artifact || {};
    const title = artifact.title || artifact.entryName || '共享案台成果';
    const monogram = byId('docMonogram');
    const titleEl = byId('docTitle');
    const metaEl = byId('docMeta');
    const versionEl = byId('versionPill');
    if (monogram) monogram.textContent = [...title.trim()][0] || '文';
    if (titleEl) titleEl.textContent = title;
    if (metaEl) metaEl.textContent = `${artifact.entryName || '成果文档'} · 只读评审`;
    if (versionEl) versionEl.textContent = bridge.versionLabel || '当前修订';
    const frame = getFrame();
    if (frame) frame.title = `成果文档：${title}`;
    const toggle = byId('markModeToggle');
    if (toggle) toggle.setAttribute('aria-pressed', String(markMode));
  }

  /** markMode 同时驱动评审壳内浮层与产物侧桥的交互模式（Host uiMode 是唯一外部来源）。 */
  function setMarkMode(next) {
    const value = typeof next === 'boolean' ? next : next === 'annotate';
    if (markMode === value) return;
    markMode = value;
    hovered = null;
    const toggle = byId('markModeToggle');
    const label = byId('markModeLabel');
    if (toggle) toggle.setAttribute('aria-pressed', String(markMode));
    if (label) label.textContent = markMode ? '批注模式' : '浏览模式';
    syncBridgeMode();
    positionOverlay();
  }

  function toggleMarkMode() {
    setMarkMode(!markMode);
    announce(markMode
      ? '批注模式已开启：点击成果元素可以写批注'
      : '浏览模式：点击成果元素不再新建批注，可正常操作成果');
  }

  function scheduleOverlay() {
    if (destroyed) return;
    win.cancelAnimationFrame(hoverFrame);
    hoverFrame = win.requestAnimationFrame(() => { hoverFrame = 0; positionOverlay(); });
  }

  /* ── M6h：把当前可见卡片的几何交给宿主画跨帧连线 ───────── */
  function reportRailGeometry() {
    if (destroyed || !bridge.reportRailGeometry) return;
    if (!drawerOnly) { bridge.reportRailGeometry([]); return; }
    const list = byId('notesList');
    if (!list) { bridge.reportRailGeometry([]); return; }
    const listRect = list.getBoundingClientRect();
    const cards = [];
    for (const card of $$('.note-card', list)) {
      const rect = card.getBoundingClientRect();
      const head = $('.note-card__head', card) || card;
      const headRect = head.getBoundingClientRect();
      const visible = rect.bottom > listRect.top + 1 && rect.top < listRect.bottom - 1;
      if (!visible) continue;
      cards.push({
        id: card.dataset.noteId,
        x: Math.round(rect.left),
        y: Math.round(headRect.top + headRect.height / 2),
        top: Math.round(rect.top),
        bottom: Math.round(rect.bottom),
        visible: true,
      });
    }
    bridge.reportRailGeometry(cards);
  }

  function scheduleRailGeometry() {
    if (destroyed) return;
    win.cancelAnimationFrame(railGeometryFrame);
    railGeometryFrame = win.requestAnimationFrame(() => {
      railGeometryFrame = 0;
      reportRailGeometry();
    });
  }

  /* ── R1-1 跨源握手 / 桥消息 ─────────────────────────── */

  function showLoading() {
    const loading = byId('docLoading');
    if (!loading) return;
    loading.hidden = false;
    loading.removeAttribute('aria-hidden');
    loading.textContent = '正在载入成果…';
  }

  function hideLoading() {
    const loading = byId('docLoading');
    if (!loading) return;
    loading.hidden = true;
    loading.setAttribute('aria-hidden', 'true');
  }

  function showLoadFailure() {
    const loading = byId('docLoading');
    if (!loading) return;
    loading.hidden = false;
    loading.removeAttribute('aria-hidden');
    loading.innerHTML = '<div><p style="margin:0 0 10px">成果载入超时，暂时无法显示。请确认成果服务已就绪后重试。</p>'
      + '<button type="button" data-action="retry-artifact-load" style="border:1px solid rgba(52,61,52,0.35);border-radius:6px;padding:6px 12px;background:transparent;color:#26342c;font:inherit;cursor:pointer">重新载入</button></div>';
  }

  /** 开始/重启一次桥握手；成功只以产物 iframe 的 bridge-ready 为准，超时给出可重试提示。 */
  function beginBridgeHandshake() {
    win.clearTimeout(loadTimer);
    bridgeReady = false;
    hovered = null;
    noteGeometry = new Map();
    selectionGeometry = new Map();
    lastAnnotationsSent = '';
    showLoading();
    loadTimer = win.setTimeout(() => {
      loadTimer = 0;
      if (destroyed || bridgeReady) return;
      showLoadFailure();
    }, LOAD_TIMEOUT_MS);
  }

  function retryArtifactLoad() {
    if (destroyed) return;
    const frame = getFrame();
    if (!frame || !artifactOrigin || !bridge.artifactUrl) { showLoadFailure(); return; }
    beginBridgeHandshake();
    win.clearTimeout(retryTimer);
    try {
      // 同一 URL 再赋值不一定触发重新导航；先落到空页，下一拍再回到产物地址。
      frame.src = 'about:blank';
      retryTimer = win.setTimeout(() => {
        retryTimer = 0;
        if (destroyed) return;
        const again = getFrame();
        if (again) again.src = bridge.artifactUrl;
      }, 30);
    } catch { showLoadFailure(); }
  }

  function onBridgeReady() {
    if (destroyed) return;
    bridgeReady = true;
    win.clearTimeout(loadTimer);
    loadTimer = 0;
    hideLoading();
    hovered = null;
    noteGeometry = new Map();
    selectionGeometry = new Map();
    lastAnnotationsSent = '';
    syncBridgeMode();
    syncBridgeAnnotations(true);
    scheduleOverlay();
  }

  function applyBridgeGeometry(message) {
    const list = Array.isArray(message.annotations) ? message.annotations : [];
    const next = new Map();
    for (const raw of list) {
      const entry = geometryEntry(raw);
      if (entry) next.set(raw.id, entry);
    }
    noteGeometry = next;
    scheduleOverlay();
  }

  function recordBridgeSelectionGeometry(message) {
    const selector = typeof message.selector === 'string' ? message.selector.trim() : '';
    if (!selector) return;
    if (message.kind === 'text') {
      const rects = Array.isArray(message.rects) ? message.rects.map(boxOf).filter(Boolean) : [];
      const anchor = unionBoxes(rects);
      if (anchor) selectionGeometry.set(selector, { rects, anchor });
      return;
    }
    const rect = boxOf(message.rect);
    if (rect) selectionGeometry.set(selector, { rects: [rect], anchor: rect });
  }

  function consumeBridgeSelection(message) {
    if (!message || typeof message !== 'object') return;
    recordBridgeSelectionGeometry(message);
    if (message.kind === 'element') {
      // 桥只在批注模式发 selection；若消息自带 mode 也以 bridge 的语义为准。
      if (!markMode || message.mode === 'browse') { scheduleOverlay(); return; }
      const anchor = anchorFromBridgeSelection(message);
      if (!anchor) return;
      hovered = null;
      openComposer(anchor);
    }
    scheduleOverlay();
  }

  function onBridgeMessage(event) {
    if (destroyed) return;
    const frame = getFrame();
    if (!frame || !frame.contentWindow || event.source !== frame.contentWindow) return;
    if (!artifactOrigin || event.origin !== artifactOrigin) return;
    const message = event.data;
    if (!message || typeof message !== 'object' || message.channel !== BRIDGE_CHANNEL || typeof message.type !== 'string') return;
    switch (message.type) {
      case 'bridge-ready':
        onBridgeReady();
        return;
      case 'bridge-hover': {
        if (!bridgeReady) return;
        const rect = boxOf(message.rect);
        const active = getState().composer;
        if (!markMode || active || typeof message.selector !== 'string' || !message.selector || !rect) {
          if (hovered) { hovered = null; scheduleOverlay(); }
          return;
        }
        hovered = {
          selector: message.selector,
          tag: typeof message.tag === 'string' ? message.tag : '',
          label: typeof message.label === 'string' ? message.label : '',
          rect,
        };
        scheduleOverlay();
        return;
      }
      case 'bridge-scroll':
        hovered = null;
        scheduleOverlay();
        return;
      case 'bridge-selection':
        if (!bridgeReady) return;
        consumeBridgeSelection(message);
        return;
      case 'bridge-annotation-geometry':
        if (!bridgeReady) return;
        applyBridgeGeometry(message);
        return;
      default:
        return;
    }
  }

  const frameElement = getFrame();
  syncDocIdentity();
  win.addEventListener('message', onBridgeMessage);
  if (artifactOrigin && bridge.artifactUrl) {
    frameElement.src = bridge.artifactUrl;
    beginBridgeHandshake();
  } else {
    // 非法/缺失的产物地址没有可等待的桥，直接给出失败提示。
    showLoadFailure();
  }

  /* ── 事件 ───────────────────────────────────────────── */

  const onRootClick = (event) => {
    const actionElement = event.target.closest('[data-action]');
    if (actionElement) {
      const action = actionElement.dataset.action;
      if (action !== 'toggle-note-menu' && openMenuId) closeNoteMenu();
      event.preventDefault();
      handleAction(action, actionElement);
      return;
    }
    if (openMenuId) closeNoteMenu();
    const card = event.target.closest('.note-card');
    if (card && !event.target.closest('button, input, textarea, a, label, summary')) {
      event.preventDefault();
      selectFromRail(card.dataset.noteId, { revealAnchor: sortedNotes().length > RAIL_FOCUS_THRESHOLD && railMode === 'linked' });
      return;
    }
    const quick = event.target.closest('[data-quick-text]');
    if (quick) {
      const composer = getState().composer;
      if (!composer) return;
      bridge.update((draft) => { if (draft.composer) { draft.composer.text = quick.dataset.quickText; draft.composer.error = ''; } });
      win.requestAnimationFrame(() => focusComposer());
    }
  };
  root.addEventListener('click', onRootClick);
  const onRailScroll = () => {
    if (openMenuId) closeNoteMenu();
    scheduleRailGeometry();
  };
  const railListForScroll = byId('notesList');
  if (railListForScroll) railListForScroll.addEventListener('scroll', onRailScroll, { passive: true });

  root.addEventListener('change', (event) => {
    const input = event.target.closest('[data-action="toggle-include"]');
    if (!input) return;
    const noteId = input.dataset.noteId;
    bridge.update((draft) => {
      const current = draft.notes.find((item) => item.id === noteId);
      if (current && (current.status === 'draft' || current.status === 'inserted')) current.include = !!input.checked;
    });
  });

  // 菜单键盘管理挂在 window 捕获阶段：即使菜单打开期间焦点被抛到 body，
  // 方向键/Escape 仍然生效；capture 先于 root 的冒泡监听处理并阻断它，避免双重处理。
  const onMenuKeydown = (event) => {
    if (!openMenuId || event.defaultPrevented) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeNoteMenu({ focusTrigger: true });
      return;
    }
    if (event.key === 'Tab') {
      const items = $$('#noteMenu [role^="menuitem"]');
      if (!items.length) return;
      event.preventDefault();
      event.stopPropagation();
      const current = items.indexOf(doc.activeElement);
      const step = event.shiftKey ? -1 : 1;
      const next = current < 0
        ? (event.shiftKey ? items.length - 1 : 0)
        : (current + step + items.length) % items.length;
      items[next].focus({ preventScroll: true });
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
    const items = $$('#noteMenu [role^="menuitem"]');
    if (!items.length) return;
    event.preventDefault();
    event.stopPropagation();
    const current = items.indexOf(doc.activeElement);
    let next;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % items.length;
    else next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
    items[next].focus({ preventScroll: true });
  };
  win.addEventListener('keydown', onMenuKeydown, true);

  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      const s = getState();
      if (s.composer) { event.preventDefault(); closeComposer({ focusTarget: true }); }
      else if (s.editingId) { event.preventDefault(); cancelEdit(); }
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      if (event.isComposing) return;
      const s = getState();
      if (s.composer && event.target.id === 'composerText') { event.preventDefault(); addCurrentNote(); }
      else if (s.editingId && event.target.id === 'noteEditText') { event.preventDefault(); saveEdit(); }
    }
  });

  root.addEventListener('input', (event) => {
    const s = getState();
    if (event.target.id === 'composerText' && s.composer) {
      s.composer.text = event.target.value;
      if (s.composer.error) {
        s.composer.error = '';
        byId('composerError')?.remove();
        event.target.removeAttribute('aria-invalid');
        event.target.setAttribute('aria-describedby', 'composerHint');
        win.requestAnimationFrame(positionComposer);
      }
    } else if (event.target.id === 'noteEditText') {
      s.editingText = event.target.value;
      if (s.editingError) {
        s.editingError = '';
        byId('noteEditError')?.remove();
        event.target.removeAttribute('aria-invalid');
        event.target.setAttribute('aria-describedby', 'noteEditHint');
      }
    } else {
      return;
    }
    bridge.touch();
  });

  let resizeFrame = 0;
  const onResize = () => {
    win.cancelAnimationFrame(resizeFrame);
    resizeFrame = win.requestAnimationFrame(() => {
      positionOverlay();
      applyAnchorPlacement();
      if (openMenuId) renderNoteMenu();
      scheduleRailGeometry();
    });
  };
  win.addEventListener('resize', onResize);
  const onWindowBlur = () => { if (openMenuId) closeNoteMenu(); };
  win.addEventListener('blur', onWindowBlur);
  let resizeObserver = null;
  try {
    resizeObserver = new win.ResizeObserver(onResize);
    resizeObserver.observe(byId('docPane'));
    resizeObserver.observe(byId('notesList'));
  } catch { /* older Chromium fallback to window resize */ }
  if (doc.fonts && doc.fonts.ready) {
    doc.fonts.ready.then(() => {
      if (destroyed) return;
      positionOverlay();
      applyAnchorPlacement();
      scheduleRailGeometry();
    }).catch(() => {});
  }

  const unsubscribe = bridge.subscribe(() => {
    if (destroyed) return;
    state = bridge.getState();
    renderAll();
  });

  renderAll();

  return {
    /** 宿主顶栏切换浏览/批注后同步到批注栏，用于空态入口。 */
    setArtifactMode(mode) {
      const next = mode === 'annotate' ? 'annotate' : 'browse';
      if (artifactMode === next && artifactModeSynced) return;
      artifactMode = next;
      artifactModeSynced = true;
      if (destroyed) return;
      // R1-1：Host 的 uiMode 同时是产物桥的交互模式来源（批注/浏览）。
      setMarkMode(next === 'annotate');
      renderNotes(byId('notesList').scrollTop);
    },
    /** 宿主同步成果正文中当前可见锚点的纵坐标，用于四条以内的纵向落位。 */
    setRailAnchors(anchors, layout) {
      railLayout = layout === 'stacked' ? 'stacked' : 'split';
      railAnchors = new Map();
      if (Array.isArray(anchors)) {
        for (const anchor of anchors.slice(0, 1000)) {
          const y = Number(anchor && anchor.y);
          if (anchor && typeof anchor.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(anchor.id) && Number.isFinite(y)) railAnchors.set(anchor.id, y);
        }
      }
      if (destroyed) return;
      applyAnchorPlacement();
      if (openMenuId) renderNoteMenu();
      scheduleRailGeometry();
    },
    focusComposerInput() {
      win.requestAnimationFrame(() => focusComposer());
    },
    /** 宿主把焦点还回批注卡操作按钮（如写回确认栏取消/失败后的「应用此建议」）。
        同步聚焦，不依赖 requestAnimationFrame；卡片/按钮尚未渲染时在 0ms、60ms 后重试。 */
    focusNoteAction(noteId, action) {
      if (destroyed) return false;
      const wanted = typeof action === 'string' ? action : '';
      const first = focusNoteActionSync(noteId, wanted);
      if (first === 'button') return true;
      const retry = () => {
        if (destroyed) return;
        focusNoteActionSync(noteId, wanted);
      };
      win.setTimeout(retry, 0);
      win.setTimeout(retry, 60);
      return first !== 'missing';
    },
    /** 宿主/M3 选中一条批注时调用；reveal 可为 'anchor' 或 'card'。 */
    selectNote(noteId, options) {
      const note = getNote(noteId);
      if (!note) return false;
      if (getState().selectedId !== noteId) bridge.update((draft) => { draft.selectedId = noteId; });
      const reveal = options && options.reveal;
      win.requestAnimationFrame(() => {
        if (reveal === 'anchor') {
          if (drawerOnly) bridge.revealAnchor(noteId, noteSelector(note));
          else revealTarget(noteSelector(note));
        }
        if (reveal === 'card' || reveal === 'anchor') focusNoteCard(noteId);
        scheduleRailGeometry();
      });
      return true;
    },
    applyParentSync(payload) {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
      const s = getState();
      let changed = false;
      if (payload && payload.batch && typeof payload.batch.id === 'string') {
        const batch = s.batches.find((item) => item.id === payload.batch.id);
        if (batch) {
          const allowed = ['inserting', 'inserted', 'frozen', 'updating', 'sending', 'submitted', 'replied', 'error', 'error-ai'];
          if (allowed.includes(payload.batch.status)) { batch.status = payload.batch.status; changed = true; }
          if (payload.batch.error) { batch.error = String(payload.batch.error).slice(0, 1000); changed = true; }
          if (payload.batch.status === 'submitted') batch.submittedAt = batch.submittedAt || new Date().toISOString();
          if (payload.batch.status === 'inserted') batch.insertedAt = batch.insertedAt || new Date().toISOString();
          if (payload.batch.status === 'replied') batch.repliedAt = batch.repliedAt || new Date().toISOString();
          if (payload.batch.replyCount !== undefined) {
            const nextCount = Math.min(100000, Math.max(0, Math.floor(Number(payload.batch.replyCount))));
            if (Number.isFinite(nextCount) && batch.replyCount !== nextCount) { batch.replyCount = nextCount; changed = true; }
          }
          if (typeof payload.batch.repliedAt === 'string' && payload.batch.repliedAt && batch.repliedAt !== payload.batch.repliedAt) {
            batch.repliedAt = payload.batch.repliedAt.slice(0, 64); changed = true;
          }
        }
      }
      if (Array.isArray(payload && payload.notes)) {
        for (const patch of payload.notes.slice(0, 500)) {
          if (!patch || typeof patch !== 'object' || typeof patch.noteId !== 'string') continue;
          const note = s.notes.find((item) => item.id === patch.noteId);
          if (!note) continue;
          if (patch.status && ['inserted', 'frozen', 'sent', 'waiting', 'draft'].includes(patch.status)) {
            if (patch.status === 'draft' && !['inserting', 'inserted', 'sending', 'sent'].includes(note.status)) continue;
            if (patch.status === 'inserted' && note.status !== 'draft' && note.status !== 'inserted') continue;
            if (patch.status === 'frozen' && note.status !== 'inserted') continue;
            if (patch.status === 'sent' && !['inserted', 'sending', 'sent'].includes(note.status)) continue;
            if (patch.status === 'waiting' && !['inserted', 'sending', 'sent', 'waiting'].includes(note.status)) continue;
            note.status = patch.status; changed = true;
          }
          if (typeof patch.reply === 'string' && note.status !== 'draft') {
            note.reply = patch.reply.slice(0, 20000); note.replyReceivedAt = new Date().toISOString(); changed = true;
          }
          if (patch.change) { const ch = normalizeChangeField(patch.change); if (ch) { note.change = ch; changed = true; } }
          if (['none', 'ready', 'applying', 'applied', 'conflict', 'error'].includes(patch.changeStatus)) { note.changeStatus = patch.changeStatus; changed = true; }
          if (typeof patch.changeMessage === 'string') { note.changeMessage = patch.changeMessage.slice(0, 2000); changed = true; }
          if (Object.prototype.hasOwnProperty.call(patch, 'appliedRevision')) { note.appliedRevision = typeof patch.appliedRevision === 'string' ? patch.appliedRevision.slice(0, 128) : null; changed = true; }
          if (Object.prototype.hasOwnProperty.call(patch, 'appliedAt')) { note.appliedAt = typeof patch.appliedAt === 'string' ? patch.appliedAt.slice(0, 64) : null; changed = true; }
          if (Object.prototype.hasOwnProperty.call(patch, 'writebackId')) { note.writebackId = typeof patch.writebackId === 'string' ? patch.writebackId.slice(0, 64) : null; changed = true; }
        }
      }
      if (payload && payload.writeback && typeof payload.writeback === 'object') {
        s.writeback = normalizeWriteback(payload.writeback);
        changed = true;
      }
      if (changed) { s.submitting = false; bridge.touch(); }
    },
    destroy() {
      destroyed = true;
      unsubscribe();
      win.cancelAnimationFrame(railGeometryFrame);
      win.clearTimeout(announceTimer);
      win.cancelAnimationFrame(resizeFrame);
      win.cancelAnimationFrame(hoverFrame);
      win.clearTimeout(loadTimer);
      win.clearTimeout(retryTimer);
      win.removeEventListener('resize', onResize);
      win.removeEventListener('blur', onWindowBlur);
      win.removeEventListener('message', onBridgeMessage);
      win.removeEventListener('keydown', onMenuKeydown, true);
      root.removeEventListener('click', onRootClick);
      if (railListForScroll) railListForScroll.removeEventListener('scroll', onRailScroll);
      if (resizeObserver) resizeObserver.disconnect();
    },
  };
}

/* 评审壳页面控制器：与 DSH 宿主页面做跨帧握手，保存同一成果的批注快照，
   并把「添加到对话」作为请求交给宿主，由宿主追加进主窗输入区；绝不自动发送。 */
// R1-3：边界上的保守标识/数值上限。合法批注 id 形如 n-<gen>-<number>，批次 id 形如 b-<number>。
const REVIEW_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const REVIEW_WRITEBACK_ID_RE = /^wbk-[0-9a-f]{12,64}$/;
const REVIEW_MAX_NOTE_NUMBER = 9999;
const REVIEW_MAX_BATCH_NUMBER = 9999;
const REVIEW_MAX_GENERATION = 9999;
const REVIEW_MAX_SESSION_ID = 256;
const REVIEW_MAX_ARTIFACT_ID = 128;
function isReviewSafeId(value) {
  return typeof value === 'string' && REVIEW_ID_RE.test(value);
}

function normalizeChangeField(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const baseRevision = typeof raw.baseRevision === 'string' ? raw.baseRevision.slice(0, 128) : '';
  if (!Array.isArray(raw.edits)) return null;
  const edits = [];
  for (const edit of raw.edits.slice(0, CHANGE_LIMITS.maxEdits)) {
    if (!edit || typeof edit !== 'object') continue;
    if (typeof edit.oldText !== 'string' || typeof edit.newText !== 'string') continue;
    edits.push({
      oldText: edit.oldText.slice(0, CHANGE_LIMITS.maxOldChars),
      newText: edit.newText.slice(0, CHANGE_LIMITS.maxNewChars),
    });
  }
  if (!edits.length) return null;
  return { baseRevision, edits };
}

function normalizeWriteback(raw) {
  if (!raw || typeof raw !== 'object' || !raw.last || typeof raw.last !== 'object') return { canUndo: false, last: null };
  const last = {
    id: typeof raw.last.id === 'string' && REVIEW_WRITEBACK_ID_RE.test(raw.last.id) ? raw.last.id : '',
    noteId: isReviewSafeId(raw.last.noteId) ? raw.last.noteId : '',
    createdAt: typeof raw.last.createdAt === 'string' ? raw.last.createdAt.slice(0, 64) : null,
    fromRevision: typeof raw.last.fromRevision === 'string' ? raw.last.fromRevision.slice(0, 128) : null,
    toRevision: typeof raw.last.toRevision === 'string' ? raw.last.toRevision.slice(0, 128) : null,
    status: typeof raw.last.status === 'string' ? raw.last.status.slice(0, 32) : '',
    undoneAt: typeof raw.last.undoneAt === 'string' ? raw.last.undoneAt.slice(0, 64) : null,
  };
  if (!last.id) return { canUndo: false, last: null };
  return { canUndo: raw.canUndo === true, last };
}

// 空 wrapper（无 last 或无 id）视为时间戳 0，永不覆盖非空 wrapper；有 last 时取 undoneAt/createdAt 较大者。
function writebackTimestamp(wb) {
  if (!wb || !wb.last || !wb.last.id) return 0;
  if (typeof wb.last.undoneAt === 'string') {
    const undone = Date.parse(wb.last.undoneAt);
    if (Number.isFinite(undone) && undone > 0) return undone;
  }
  if (typeof wb.last.createdAt === 'string') {
    const created = Date.parse(wb.last.createdAt);
    if (Number.isFinite(created) && created > 0) return created;
  }
  return 1;
}

function pickNewerWriteback(a, b) {
  if (!a) return b;
  if (!b) return a;
  const ta = writebackTimestamp(a);
  const tb = writebackTimestamp(b);
  if (ta <= 0) return b;
  if (tb <= 0) return a;
  return tb > ta ? b : a;
}

// 依据持久化 writeback.last 与服务端当前修订，把 note 的 applied/ready/conflict 收敛到一致状态。
function reconcileWritebackNotes(state, artifactRevision) {
  const wb = state.writeback;
  const last = wb && wb.last && wb.last.id ? wb.last : null;
  const lastNoteId = last ? last.noteId : '';
  for (const note of state.notes) {
    if (!note.change) {
      if (note.changeStatus === 'applied' || note.changeStatus === 'applying') note.changeStatus = 'none';
      note.appliedRevision = null;
      note.appliedAt = null;
      note.writebackId = null;
      continue;
    }
    const isTarget = note.id === lastNoteId;
    if (last && isTarget && last.status === 'applied'
      && artifactRevision === last.toRevision
      && note.change.baseRevision === last.fromRevision) {
      note.changeStatus = 'applied';
      note.appliedRevision = last.toRevision;
      if (!note.appliedAt) note.appliedAt = last.createdAt;
      note.writebackId = last.id;
      note.changeMessage = '已写回入口 HTML。';
      continue;
    }
    if (last && isTarget && last.status === 'undone' && artifactRevision === last.fromRevision) {
      note.changeStatus = 'ready';
      note.changeMessage = '已撤销上次写回，可重新应用。';
      note.appliedRevision = null;
      note.appliedAt = null;
      note.writebackId = null;
      continue;
    }
    // 过期 applied/applying：写回记录与当前修订对不上，不能当成功。
    if (note.changeStatus === 'applied' || note.changeStatus === 'applying') {
      note.changeStatus = 'conflict';
      note.changeMessage = '写回记录与当前修订不一致，请重新载入。';
      note.appliedRevision = null;
      note.appliedAt = null;
      note.writebackId = null;
      continue;
    }
    // 非目标的 ready/error 建议原样保留（其 baseRevision 可能已落后，但由用户实际点击后
    // Host 返回 WRITEBACK_BASE_STALE 时才落 conflict，不在 boot 对账里提前降级）。
  }
}

(function bootReviewShell() {
  const CHANNEL = 'dsh-review-bridge';
  // R1-3：评审壳只与精确父源（Host 页面 origin）通信。优先取 location.ancestorOrigins[0]
  // （Chrome 中为直接父窗 origin），回退 document.referrer 的 origin；都取不到时 fail-closed：
  // 不发送任何消息、也不响应任何 Host 消息（包括 init），宁可保持未初始化也不放宽到 '*'。
  function resolveParentOrigin() {
    try {
      if (location.ancestorOrigins && location.ancestorOrigins.length > 0) {
        const first = location.ancestorOrigins[0];
        if (typeof first === 'string' && first && first !== 'null') return first;
      }
    } catch { /* 继续回退 */ }
    try {
      if (document.referrer) {
        const origin = new URL(document.referrer).origin;
        if (origin && origin !== 'null') return origin;
      }
    } catch { /* 继续回退 */ }
    return '';
  }
  const PARENT_ORIGIN = resolveParentOrigin();
  const root = document.getElementById('reviewRoot');
  if (!root || window.__dshReviewBooted) return;
  window.__dshReviewBooted = true;
  let app = null;
  let bridge = null;
  let state = null;
  let artifact = null;
  let artifactUrl = '';
  let versionLabel = '';
  let chatLineUnits = 34;
  let sessionId = '';
  let artifactId = '';
  let initialized = false;
  let version = 0;
  let postTimer = 0;
  let pending = null;
  const writebackPending = new Map();
  let requestSeq = 0;
  const listeners = new Set();

  function escapeText(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[char]));
  }

  function applyTheme(theme) {
    const resolved = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-review-theme', resolved);
    document.documentElement.style.colorScheme = resolved;
    const shell = root.querySelector('.m5d-shell');
    if (shell) shell.setAttribute('data-theme', resolved);
  }

  function postToParent(message, delay) {
    const send = () => {
      if (!PARENT_ORIGIN) return;
      try { window.parent.postMessage({ channel: CHANNEL, ...message }, PARENT_ORIGIN); } catch { /* 父源失效时丢弃 */ }
    };
    if (typeof delay !== 'number') { send(); return; }
    window.clearTimeout(postTimer);
    postTimer = window.setTimeout(() => { postTimer = 0; send(); }, delay);
  }

  function notify() {
    version += 1;
    for (const listener of [...listeners]) {
      try { listener(); } catch (error) { console.error('[dsh-review-workbench] listener failed', error); }
    }
  }

  function scheduleStatePost(delay) {
    if (!initialized) return;
    window.clearTimeout(postTimer);
    postTimer = window.setTimeout(() => {
      postTimer = 0;
      if (!initialized || !state) return;
      postToParent({ type: 'state', sessionId, artifactId, snapshot: JSON.parse(JSON.stringify(state)) });
    }, typeof delay === 'number' ? delay : 35);
  }

  function emptySnapshot() {
    return {
      schema: 1,
      sessionId,
      artifactId,
      generation: 1,
      nextNumber: 1,
      notes: [],
      composer: null,
      editingId: null,
      editingText: '',
      editingError: '',
      selectedId: null,
      batchSeq: 0,
      activeBatchId: null,
      batches: [],
      submitting: false,
      notice: '',
      noticeSeq: 0,
      writeback: { canUndo: false, last: null },
    };
  }

  function normalizeAnchor(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.selector !== 'string' || !raw.selector.trim()) return null;
    const selector = raw.selector.slice(0, 2000);
    const textStart = raw.textStart;
    const textEnd = raw.textEnd;
    const validOffsets = Number.isInteger(textStart) && Number.isInteger(textEnd)
      && textStart >= 0 && textEnd > textStart;
    const kind = raw.kind === 'text' || raw.kind === 'element'
      ? raw.kind : (validOffsets ? 'text' : 'element');
    return {
      selector,
      tag: typeof raw.tag === 'string' ? raw.tag.slice(0, 50) : '',
      label: typeof raw.label === 'string' && raw.label ? raw.label.slice(0, 300) : selector,
      excerpt: typeof raw.excerpt === 'string' ? raw.excerpt.slice(0, 500) : '',
      kind,
      textStart: kind === 'text' && validOffsets ? textStart : null,
      textEnd: kind === 'text' && validOffsets ? textEnd : null,
    };
  }

  function normalizeSnapshot(raw) {
    const base = emptySnapshot();
    if (!raw || typeof raw !== 'object') return base;
    const seen = new Set();
    const notes = [];
    for (const item of Array.isArray(raw.notes) ? raw.notes.slice(0, 500) : []) {
      if (!item || typeof item !== 'object') continue;
      const id = isReviewSafeId(item.id) ? item.id : '';
      const number = Math.floor(Number(item.number));
      const comment = typeof item.comment === 'string' ? item.comment.trim() : '';
      const anchor = normalizeAnchor(item.anchor) || normalizeAnchor({ selector: item.targetId, label: item.label });
      if (!id || seen.has(id) || !Number.isFinite(number) || number < 1 || number > REVIEW_MAX_NOTE_NUMBER || !comment || !anchor) continue;
      seen.add(id);
      const status = ['draft', 'sending', 'inserted', 'frozen', 'sent', 'waiting', 'resolved'].includes(item.status) ? item.status : 'draft';
      const change = normalizeChangeField(item.change);
      let changeStatus = ['none', 'ready', 'applying', 'applied', 'conflict', 'error'].includes(item.changeStatus) ? item.changeStatus : 'none';
      if (!change) changeStatus = 'none';
      else if (changeStatus === 'none' || changeStatus === 'applying') changeStatus = 'ready';
      // applying 是瞬态：重载/重进后不保留「正在应用…」文案，交由对账或用户重试决定。
      const changeMessage = item.changeStatus === 'applying' ? '' : (typeof item.changeMessage === 'string' ? item.changeMessage.slice(0, 2000) : '');
      notes.push({
        id,
        number: Math.floor(number),
        anchor,
        targetId: anchor.selector,
        label: anchor.label,
        comment: comment.slice(0, 20000),
        status,
        include: item.include !== false,
        reply: typeof item.reply === 'string' ? item.reply.slice(0, 20000) : null,
        replyReceivedAt: typeof item.replyReceivedAt === 'string' ? item.replyReceivedAt.slice(0, 64) : null,
        resolvedAt: typeof item.resolvedAt === 'string' ? item.resolvedAt.slice(0, 64) : null,
        change,
        changeStatus,
        changeMessage,
        appliedRevision: typeof item.appliedRevision === 'string' ? item.appliedRevision.slice(0, 128) : null,
        appliedAt: typeof item.appliedAt === 'string' ? item.appliedAt.slice(0, 64) : null,
        writebackId: typeof item.writebackId === 'string' ? item.writebackId.slice(0, 128) : null,
      });
    }
    const noteIds = new Set(notes.map((note) => note.id));
    const batches = [];
    for (const item of Array.isArray(raw.batches) ? raw.batches.slice(0, 200) : []) {
      if (!item || typeof item !== 'object') continue;
      const id = isReviewSafeId(item.id) ? item.id : '';
      const number = Math.floor(Number(item.number));
      if (!id || !Number.isFinite(number) || number < 1 || number > REVIEW_MAX_BATCH_NUMBER) continue;
      batches.push({
        id,
        number: Math.floor(number),
        noteIds: Array.isArray(item.noteIds) ? item.noteIds.filter((value) => typeof value === 'string' && noteIds.has(value)) : [],
        message: typeof item.message === 'string' ? item.message.slice(0, 40000) : '',
        status: ['inserting', 'inserted', 'frozen', 'updating', 'sending', 'submitted', 'replied', 'error', 'error-ai'].includes(item.status) ? item.status : 'error',
        error: typeof item.error === 'string' ? item.error.slice(0, 2000) : '',
        replyCount: Number.isFinite(Number(item.replyCount)) ? Math.min(100000, Math.max(0, Math.floor(Number(item.replyCount)))) : 0,
        createdAt: typeof item.createdAt === 'string' ? item.createdAt.slice(0, 64) : new Date().toISOString(),
        submittedAt: typeof item.submittedAt === 'string' ? item.submittedAt.slice(0, 64) : null,
        insertedAt: typeof item.insertedAt === 'string' ? item.insertedAt.slice(0, 64) : null,
        repliedAt: typeof item.repliedAt === 'string' ? item.repliedAt.slice(0, 64) : null,
        baseRevision: isValidBaseRevision(item.baseRevision) ? item.baseRevision : '',
      });
    }
    const latest = batches.length ? batches[batches.length - 1] : null;
    // M6g：父窗缓存的 inserted 是当前页面里仍未发送的真实批次，可以继续编辑并显式更新；
    // 瞬时态 inserting/sending 没有主机承诺，载入后不能假装仍在进行。
    if (latest && (latest.status === 'sending' || latest.status === 'inserting' || latest.status === 'updating')) {
      latest.status = 'error';
      latest.error = '评审窗重新载入，无法确认上批文字是否仍在输入框；请先查看主窗，若未放入再重新添加。';
      for (const note of notes) {
        if (latest.noteIds.includes(note.id) && ['sending', 'inserted'].includes(note.status)) note.status = 'draft';
      }
    }
    for (const note of notes) {
      if (note.status === 'sending' && !(latest && latest.noteIds.includes(note.id))) note.status = 'draft';
      if (note.status === 'inserted' && !(latest && latest.status === 'inserted' && latest.noteIds.includes(note.id))) note.status = 'draft';
      if (note.status === 'frozen' && !(latest && latest.status === 'frozen' && latest.noteIds.includes(note.id))) note.status = 'draft';
    }
    const selectedId = typeof raw.selectedId === 'string' && noteIds.has(raw.selectedId) ? raw.selectedId : null;
    let composer = null;
    if (raw.composer && typeof raw.composer === 'object') {
      const anchor = normalizeAnchor(raw.composer.anchor);
      if (anchor) {
        composer = {
          anchor,
          text: typeof raw.composer.text === 'string' ? raw.composer.text.slice(0, 20000) : '',
          error: typeof raw.composer.error === 'string' ? raw.composer.error.slice(0, 1000) : '',
        };
      }
    }
    let editingId = null;
    let editingText = '';
    if (typeof raw.editingId === 'string') {
      const editing = notes.find((note) => note.id === raw.editingId && (note.status === 'draft' || note.status === 'inserted'));
      if (editing) { editingId = editing.id; editingText = typeof raw.editingText === 'string' ? raw.editingText.slice(0, 20000) : editing.comment; }
    }
    const maxNoteNumber = notes.reduce((max, note) => Math.max(max, note.number), 0);
    const rawGeneration = Math.floor(Number(raw.generation));
    const rawNextNumber = Math.floor(Number(raw.nextNumber));
    const rawBatchSeq = Math.floor(Number(raw.batchSeq));
    const rawNoticeSeq = Math.floor(Number(raw.noticeSeq));
    return {
      ...base,
      generation: Number.isFinite(rawGeneration) && rawGeneration > 0 ? Math.min(REVIEW_MAX_GENERATION, rawGeneration) : 1,
      nextNumber: Math.min(REVIEW_MAX_NOTE_NUMBER + 1, Math.max(maxNoteNumber + 1, Number.isFinite(rawNextNumber) ? rawNextNumber : 1)),
      notes,
      composer,
      editingId,
      editingText,
      editingError: '',
      selectedId,
      batchSeq: Math.min(REVIEW_MAX_BATCH_NUMBER, Math.max(batches.reduce((max, batch) => Math.max(max, batch.number), 0), Number.isFinite(rawBatchSeq) ? rawBatchSeq : 0)),
      activeBatchId: latest ? latest.id : null,
      batches,
      submitting: false,
      notice: typeof raw.notice === 'string' ? raw.notice.slice(0, 1000) : '',
      noticeSeq: Number.isFinite(rawNoticeSeq) && rawNoticeSeq >= 0 ? rawNoticeSeq : 0,
      writeback: normalizeWriteback(raw.writeback),
    };
  }

  function failBatch(batchId, error) {
    if (!state) return;
    const batch = state.batches.find((item) => item.id === batchId);
    if (!batch || !['inserting', 'sending', 'submitted'].includes(batch.status)) return;
    const ids = new Set(batch.noteIds);
    batch.status = 'error';
    const reason = String(error || '未放入输入框');
    batch.error = reason.indexOf('未放入输入框') === 0 ? reason : '未放入输入框：' + reason;
    for (const note of state.notes) {
      if (ids.has(note.id) && ['sending', 'inserted', 'sent'].includes(note.status)) note.status = 'draft';
    }
    state.submitting = false;
    state.notice = batch.error;
    state.noticeSeq += 1;
    notify();
    scheduleStatePost(0);
  }

  function activeInsertedBatch() {
    const batches = state && Array.isArray(state.batches) ? state.batches : [];
    for (let i = batches.length - 1; i >= 0; i -= 1) {
      if (batches[i].status === 'inserted') return batches[i];
    }
    return null;
  }

  function editableNotes() {
    return state.notes
      .filter((note) => note.status === 'draft' || note.status === 'inserted')
      .sort((a, b) => a.number - b.number);
  }

  function desiredMessage(batchId, selected, batchNumber) {
    if (!selected.length) return '';
    return buildBatchMessage(batchId, selected, {
      batchNumber,
      artifact,
      title: artifact && artifact.title,
      entryName: artifact && artifact.entryName,
      baseRevision: artifact && artifact.revision,
      chatLineUnits,
    });
  }

  function addBatchToConversation() {
    if (!state || state.submitting) return;
    if (state.batches.some((batch) => ['inserting', 'sending', 'submitted'].includes(batch.status))) {
      state.notice = '上一批仍在等待回应，请稍后再添加下一批。';
      state.noticeSeq += 1;
      notify();
      return;
    }
    const inserted = activeInsertedBatch();
    if (inserted) {
      // M6g：已入框但未发送的批次始终可继续改动；有差异时显式替换输入框里的旧块。
      const selected = editableNotes().filter((note) => note.include !== false);
      const message = desiredMessage(inserted.id, selected, inserted.number);
      const noteIds = selected.map((note) => note.id);
      const sameIds = noteIds.length === inserted.noteIds.length
        && noteIds.every((id, index) => id === inserted.noteIds[index]);
      if (message === inserted.message && sameIds) {
        state.notice = '这批批注没有新的改动。';
        state.noticeSeq += 1;
        notify();
        return;
      }
      const requestId = `req-${Date.now()}-${++requestSeq}`;
      inserted.status = 'updating';
      inserted.pendingMessage = message;
      inserted.pendingNoteIds = noteIds;
      inserted.error = '';
      state.submitting = true;
      notify();
      postToParent({ type: 'state', sessionId, artifactId, snapshot: JSON.parse(JSON.stringify(state)) });
      pending = {
        requestId,
        batchId: inserted.id,
        operation: 'update',
        timer: window.setTimeout(() => {
          if (!pending || pending.batchId !== inserted.id) return;
          pending = null;
          const current = state.batches.find((item) => item.id === inserted.id);
          if (current && current.status === 'updating') current.status = 'inserted';
          delete current?.pendingMessage;
          delete current?.pendingNoteIds;
          state.submitting = false;
          state.notice = '主窗没有确认这次更新，输入框里的原批次保持不变，可重试。';
          state.noticeSeq += 1;
          notify();
          scheduleStatePost(0);
        }, 8000),
      };
      postToParent({
        type: 'replace-draft', requestId, sessionId, artifactId, batchId: inserted.id,
        message, noteIds, batchNumber: inserted.number,
      });
      return;
    }
    const selected = state.notes
      .filter((note) => note.status === 'draft' && note.include !== false)
      .sort((a, b) => a.number - b.number);
    if (!selected.length) {
      state.notice = '没有勾选的待添加批注。';
      state.noticeSeq += 1;
      notify();
      return;
    }
    const nextNumber = state.batchSeq + 1;
    const batchId = `b-${nextNumber}`;
    const message = buildBatchMessage(batchId, selected, {
      batchNumber: nextNumber,
      artifact,
      title: artifact && artifact.title,
      entryName: artifact && artifact.entryName,
      baseRevision: artifact && artifact.revision,
      chatLineUnits,
    });
    const noteIds = selected.map((note) => note.id);
    const requestId = `req-${Date.now()}-${++requestSeq}`;
    const batch = {
      id: batchId,
      number: nextNumber,
      noteIds,
      message,
      status: 'inserting',
      error: '',
      replyCount: 0,
      createdAt: new Date().toISOString(),
      submittedAt: null,
      insertedAt: null,
      repliedAt: null,
      baseRevision: isValidBaseRevision(artifact && artifact.revision) ? artifact.revision : '',
    };
    state.submitting = true;
    state.batchSeq = nextNumber;
    state.activeBatchId = batchId;
    state.batches.push(batch);
    notify();
    // 宿主会按这份快照核对批次；先送出「添加中」快照，再发添加请求。
    postToParent({ type: 'state', sessionId, artifactId, snapshot: JSON.parse(JSON.stringify(state)) });
    pending = {
      requestId,
      batchId,
      timer: window.setTimeout(() => {
        if (!pending || pending.batchId !== batchId) return;
        pending = null;
        failBatch(batchId, '主窗没有确认文字已放入输入框，草稿已保留，请重试。');
      }, 8000),
    };
    postToParent({
      type: 'insert-draft', requestId, sessionId, artifactId, batchId, message,
    });
  }

  function onInsertResult(message) {
    if (!pending || message.requestId !== pending.requestId) return;
    window.clearTimeout(pending.timer);
    const batchId = pending.batchId;
    const operation = pending.operation || 'insert';
    pending = null;
    if (message.ok) {
      state.submitting = false;
      const batch = state.batches.find((item) => item.id === batchId);
      if (operation === 'update') {
        if (batch && batch.status === 'updating') {
          batch.message = typeof batch.pendingMessage === 'string' ? batch.pendingMessage : batch.message;
          batch.noteIds = Array.isArray(batch.pendingNoteIds) ? batch.pendingNoteIds : batch.noteIds;
          batch.status = 'inserted';
          batch.insertedAt = new Date().toISOString();
          batch.error = '';
          delete batch.pendingMessage;
          delete batch.pendingNoteIds;
          for (const note of state.notes) {
            if (batch.noteIds.includes(note.id) && note.status === 'draft') note.status = 'inserted';
            if (!batch.noteIds.includes(note.id) && note.status === 'inserted') note.status = 'draft';
          }
          state.notice = batch.noteIds.length
            ? `第 ${batch.number} 批已原地更新到输入框，仍未发送；请到主窗确认后手动发送。`
            : `第 ${batch.number} 批已从输入框移除，批注保留在待添加栏。`;
          state.noticeSeq += 1;
        }
        notify();
        scheduleStatePost(0);
        return;
      }
      if (batch && batch.status === 'inserting') {
        batch.status = 'inserted';
        batch.insertedAt = new Date().toISOString();
        batch.error = '';
        for (const note of state.notes) {
          if (batch.noteIds.includes(note.id) && note.status === 'draft') note.status = 'inserted';
        }
        state.notice = `第 ${batch.number} 批已放入输入框，尚未发送；请到主窗确认后手动发送。`;
        state.noticeSeq += 1;
      }
      notify();
      scheduleStatePost(0);
    } else {
      if (operation === 'update') {
        const batch = state.batches.find((item) => item.id === batchId);
        const manual = message.code === 'manual-edit';
        if (batch && batch.status === 'updating') {
          batch.status = manual ? 'frozen' : 'inserted';
          batch.error = message.error || '';
          if (manual) {
            for (const note of state.notes) {
              if (batch.noteIds.includes(note.id) && note.status === 'inserted') note.status = 'frozen';
            }
          }
          delete batch.pendingMessage;
          delete batch.pendingNoteIds;
        }
        state.submitting = false;
        state.notice = manual
          ? '这一批已被手动改动，已冻结为只读。请直接在主窗输入框里编辑并发送。'
          : (message.error || '主窗没有接受本次更新') + '；输入框里的原批次保持不变，可重试。';
        state.noticeSeq += 1;
        notify();
        scheduleStatePost(0);
        return;
      }
      failBatch(batchId, message.error || '宿主没有接受本次添加');
    }
  }

  function requestApply(noteId) {
    if (!state) return;
    const note = state.notes.find((item) => item.id === noteId);
    if (!note || !note.change || note.changeStatus === 'applying') return;
    const requestId = `wb-apply-${Date.now()}-${++requestSeq}`;
    note.changeStatus = 'applying';
    note.changeMessage = '正在应用改稿建议，将只改入口 HTML，可撤销。';
    notify();
    scheduleStatePost(0);
    writebackPending.set(requestId, {
      operation: 'apply',
      noteId,
      timer: window.setTimeout(() => {
        if (!writebackPending.has(requestId)) return;
        writebackPending.delete(requestId);
        const current = state.notes.find((item) => item.id === noteId);
        if (current) { current.changeStatus = 'error'; current.changeMessage = '写回请求超时，请重试。'; }
        notify();
        scheduleStatePost(0);
      }, 15000),
    });
    postToParent({ type: 'writeback-apply', requestId, sessionId, artifactId, noteId });
  }

  function requestUndo() {
    if (!state || !state.writeback || !state.writeback.canUndo || !state.writeback.last) return;
    const writebackId = state.writeback.last.id;
    const noteId = state.writeback.last.noteId;
    const requestId = `wb-undo-${Date.now()}-${++requestSeq}`;
    writebackPending.set(requestId, {
      operation: 'undo',
      noteId,
      timer: window.setTimeout(() => {
        if (!writebackPending.has(requestId)) return;
        writebackPending.delete(requestId);
        state.notice = '撤销请求超时，请重试。';
        state.noticeSeq += 1;
        notify();
        scheduleStatePost(0);
      }, 15000),
    });
    postToParent({ type: 'writeback-undo', requestId, sessionId, artifactId, writebackId });
  }

  function onWritebackResult(message) {
    const requestId = typeof message.requestId === 'string' ? message.requestId : '';
    const pendingReq = writebackPending.get(requestId);
    if (!pendingReq) return;
    // 确认阶段（R1-1）：Host 已收到写回意图并在自己的页内展示确认条，等待用户真实点击。
    // 这里清除 15s 超时、进入「等待确认」，最终结果由用户确认/取消后由 Host 再回一次。
    if (message.confirming) {
      window.clearTimeout(pendingReq.timer);
      pendingReq.timer = null;
      pendingReq.confirming = true;
      const confirmingNoteId = message.noteId || pendingReq.noteId || '';
      const confirmingNote = confirmingNoteId ? state.notes.find((item) => item.id === confirmingNoteId) : null;
      if (confirmingNote) {
        confirmingNote.changeStatus = 'applying';
        confirmingNote.changeMessage = pendingReq.operation === 'apply' ? '等待确认写回…' : '等待确认撤销…';
      }
      notify();
      scheduleStatePost(0);
      return;
    }
    window.clearTimeout(pendingReq.timer);
    writebackPending.delete(requestId);
    const noteId = (message.patch && message.patch.noteId) || message.noteId || (pendingReq && pendingReq.noteId) || '';
    const note = noteId ? state.notes.find((item) => item.id === noteId) : null;
    if (message.patch && typeof message.patch === 'object' && note) {
      if (['none', 'ready', 'applying', 'applied', 'conflict', 'error'].includes(message.patch.changeStatus)) note.changeStatus = message.patch.changeStatus;
      if (typeof message.patch.changeMessage === 'string') note.changeMessage = message.patch.changeMessage.slice(0, 2000);
      if (Object.prototype.hasOwnProperty.call(message.patch, 'appliedRevision')) note.appliedRevision = typeof message.patch.appliedRevision === 'string' ? message.patch.appliedRevision : null;
      if (Object.prototype.hasOwnProperty.call(message.patch, 'appliedAt')) note.appliedAt = typeof message.patch.appliedAt === 'string' ? message.patch.appliedAt : null;
      if (Object.prototype.hasOwnProperty.call(message.patch, 'writebackId')) note.writebackId = typeof message.patch.writebackId === 'string' ? message.patch.writebackId : null;
      if (message.patch.change) note.change = normalizeChangeField(message.patch.change);
    } else if (!message.ok && note && pendingReq.operation === 'apply') {
      const code = message.errorCode || '';
      note.changeStatus = (code === 'WRITEBACK_BASE_STALE' || code === 'WRITEBACK_CONFLICT') ? 'conflict' : 'error';
      note.changeMessage = (message.error || '写回失败，请重试。').slice(0, 2000);
    }
    if (message.writeback && typeof message.writeback === 'object') {
      state.writeback = normalizeWriteback(message.writeback);
    }
    if (message.ok) {
      // 记录评审端已知的当前成果修订，供展示层区分「待应用」与「基于旧修订」。
      const last = state.writeback && state.writeback.last;
      if (pendingReq.operation === 'apply') {
        const applied = message.patch && typeof message.patch.appliedRevision === 'string'
          ? message.patch.appliedRevision : (last && last.toRevision);
        if (typeof applied === 'string' && applied) state.currentRevision = applied;
      } else if (pendingReq.operation === 'undo') {
        if (last && typeof last.fromRevision === 'string' && last.fromRevision) state.currentRevision = last.fromRevision;
      }
    }
    if (!message.ok && pendingReq.operation === 'undo') {
      state.notice = (message.error || '撤销失败，未改写回状态。').slice(0, 1000);
      state.noticeSeq += 1;
    }
    notify();
    scheduleStatePost(0);
  }

  function createNoteFromHost(rawAnchor, rawComment) {
    if (!state) return false;
    const anchor = normalizeAnchor(rawAnchor);
    const comment = typeof rawComment === 'string' ? rawComment.trim().slice(0, 20000) : '';
    if (!anchor || !comment) return false;
    const number = state.nextNumber;
    const note = {
      id: `n-${state.generation}-${number}`,
      number,
      anchor: { ...anchor },
      targetId: anchor.selector,
      label: anchor.label,
      comment,
      status: 'draft',
      include: true,
      reply: null,
      replyReceivedAt: null,
    };
    state.nextNumber += 1;
    state.notes.push(note);
    state.composer = null;
    state.selectedId = note.id;
    notify();
    scheduleStatePost(0);
    return true;
  }

  // R1-3：入站消息的身份/形状校验。未知类型一律丢弃；除 Host 回执外都必须带匹配的会话/成果标识。
  function messageIdsMatch(message) {
    return typeof message.sessionId === 'string' && message.sessionId === sessionId
      && typeof message.artifactId === 'string' && message.artifactId === artifactId;
  }

  // 旧 Host 的 insert-result / writeback-result 不带 sessionId/artifactId；这两个回执只与本壳发出、
  // 尚未结束的 requestId 关联。若发送端带了任一标识，则必须两者齐全且匹配。
  function replyIdsAcceptable(message) {
    if (message.sessionId !== undefined || message.artifactId !== undefined) return messageIdsMatch(message);
    return true;
  }

  function optionalText(value, maxLength) {
    return value === undefined || value === null || (typeof value === 'string' && value.length <= maxLength);
  }

  function validateInsertResult(message) {
    if (!replyIdsAcceptable(message)) return false;
    if (!pending || typeof message.requestId !== 'string' || message.requestId !== pending.requestId) return false;
    if (typeof message.ok !== 'boolean') return false;
    if (!optionalText(message.error, 2000) || !optionalText(message.code, 64)) return false;
    return true;
  }

  function validateWritebackResult(message) {
    if (!replyIdsAcceptable(message)) return false;
    if (typeof message.requestId !== 'string' || !writebackPending.has(message.requestId)) return false;
    if (message.confirming !== undefined && typeof message.confirming !== 'boolean') return false;
    if (message.ok !== undefined && typeof message.ok !== 'boolean') return false;
    if (!optionalText(message.error, 2000) || !optionalText(message.errorCode, 64)) return false;
    if (message.noteId !== undefined && message.noteId !== '' && !isReviewSafeId(message.noteId)) return false;
    if (message.patch !== undefined && message.patch !== null) {
      const patch = message.patch;
      if (typeof patch !== 'object' || Array.isArray(patch)) return false;
      if (patch.noteId !== undefined && !isReviewSafeId(patch.noteId)) return false;
      if (patch.changeStatus !== undefined && typeof patch.changeStatus !== 'string') return false;
      if (!optionalText(patch.changeMessage, 2000)) return false;
      if (!optionalText(patch.appliedRevision, 128) || !optionalText(patch.appliedAt, 64) || !optionalText(patch.writebackId, 128)) return false;
      if (patch.change !== undefined && patch.change !== null && normalizeChangeField(patch.change) === null) return false;
    }
    if (message.writeback !== undefined && message.writeback !== null
      && (typeof message.writeback !== 'object' || Array.isArray(message.writeback))) return false;
    return true;
  }

  // 只保留视图认识的字段；任一字段类型/长度越界即整条丢弃，不把半截补丁写进状态。
  function sanitizeSyncPayload(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out = {};
    if (raw.batch !== undefined) {
      const batch = raw.batch;
      if (!batch || typeof batch !== 'object' || Array.isArray(batch)) return null;
      const clean = {};
      if (batch.id !== undefined) {
        if (!isReviewSafeId(batch.id)) return null;
        clean.id = batch.id;
      }
      if (batch.status !== undefined) {
        if (typeof batch.status !== 'string' || batch.status.length > 32) return null;
        clean.status = batch.status;
      }
      if (batch.error !== undefined) {
        if (typeof batch.error !== 'string' || batch.error.length > 2000) return null;
        clean.error = batch.error;
      }
      if (batch.replyCount !== undefined) {
        if (!Number.isInteger(batch.replyCount) || batch.replyCount < 0 || batch.replyCount > 100000) return null;
        clean.replyCount = batch.replyCount;
      }
      if (batch.repliedAt !== undefined) {
        if (!optionalText(batch.repliedAt, 64)) return null;
        clean.repliedAt = batch.repliedAt;
      }
      out.batch = clean;
    }
    if (raw.notes !== undefined) {
      if (!Array.isArray(raw.notes) || raw.notes.length > 500) return null;
      const notes = [];
      for (const item of raw.notes) {
        if (!item || typeof item !== 'object' || Array.isArray(item) || !isReviewSafeId(item.noteId)) return null;
        if (item.status !== undefined && (typeof item.status !== 'string' || item.status.length > 32)) return null;
        if (!optionalText(item.reply, 20000)) return null;
        if (item.change !== undefined && item.change !== null && normalizeChangeField(item.change) === null) return null;
        if (item.changeStatus !== undefined && (typeof item.changeStatus !== 'string' || item.changeStatus.length > 32)) return null;
        if (!optionalText(item.changeMessage, 2000) || !optionalText(item.appliedRevision, 128)
          || !optionalText(item.appliedAt, 64) || !optionalText(item.writebackId, 128)) return null;
        const clean = { noteId: item.noteId };
        if (item.status !== undefined) clean.status = item.status;
        if (typeof item.reply === 'string') clean.reply = item.reply;
        if (item.change !== undefined) clean.change = item.change === null ? null : normalizeChangeField(item.change);
        if (item.changeStatus !== undefined) clean.changeStatus = item.changeStatus;
        if (item.changeMessage !== undefined) clean.changeMessage = item.changeMessage;
        if (Object.prototype.hasOwnProperty.call(item, 'appliedRevision')) clean.appliedRevision = item.appliedRevision;
        if (Object.prototype.hasOwnProperty.call(item, 'appliedAt')) clean.appliedAt = item.appliedAt;
        if (Object.prototype.hasOwnProperty.call(item, 'writebackId')) clean.writebackId = item.writebackId;
        notes.push(clean);
      }
      out.notes = notes;
    }
    if (raw.writeback !== undefined) {
      if (!raw.writeback || typeof raw.writeback !== 'object' || Array.isArray(raw.writeback)) return null;
      out.writeback = raw.writeback;
    }
    return out;
  }

  function boot(message) {
    if (initialized) return;
    if (!message || !message.artifact || typeof message.artifact !== 'object' || Array.isArray(message.artifact)) return;
    if (typeof message.sessionId !== 'string' || !message.sessionId || message.sessionId.length > REVIEW_MAX_SESSION_ID
      || /[\u0000-\u001f\u007f]/.test(message.sessionId)) return;
    const rawArtifact = message.artifact;
    const incomingArtifactId = typeof rawArtifact.id === 'string' ? rawArtifact.id : '';
    if (!incomingArtifactId || incomingArtifactId.length > REVIEW_MAX_ARTIFACT_ID
      || /[\u0000-\u001f\u007f]/.test(incomingArtifactId)) return;
    if (message.artifactId !== undefined && message.artifactId !== incomingArtifactId) return;
    if (typeof message.artifactUrl !== 'string') return;
    let parsedArtifactUrl = null;
    try { parsedArtifactUrl = new URL(message.artifactUrl); } catch { parsedArtifactUrl = null; }
    if (!parsedArtifactUrl || (parsedArtifactUrl.protocol !== 'http:' && parsedArtifactUrl.protocol !== 'https:')
      || message.artifactUrl.length > 2048) return;
    sessionId = message.sessionId;
    artifactId = incomingArtifactId;
    artifact = {
      id: incomingArtifactId,
      title: typeof rawArtifact.title === 'string' ? rawArtifact.title.slice(0, 500) : '',
      entryName: typeof rawArtifact.entryName === 'string' ? rawArtifact.entryName.slice(0, 500) : '',
      revision: typeof rawArtifact.revision === 'string' ? rawArtifact.revision.slice(0, 128) : '',
      type: typeof rawArtifact.type === 'string' ? rawArtifact.type.slice(0, 32) : '',
    };
    artifactUrl = message.artifactUrl;
    versionLabel = typeof message.versionLabel === 'string' ? message.versionLabel.slice(0, 300) : '';
    chatLineUnits = Number.isFinite(Number(message.chatLineUnits))
      ? Math.min(500, Math.max(16, Math.floor(Number(message.chatLineUnits)))) : 34;
    state = normalizeSnapshot(message.snapshot);
    applyTheme(message.theme);
    const artifactRevision = artifact.revision;
    state.currentRevision = artifactRevision;
    // 对账：父缓存(snapshot) 与 m2 轮询(message.writeback) 任一已更新都不回退；空 wrapper 不覆盖非空。
    const m2Writeback = message.writeback && typeof message.writeback === 'object' ? normalizeWriteback(message.writeback) : null;
    const artifactWriteback = rawArtifact.writeback && typeof rawArtifact.writeback === 'object' ? normalizeWriteback(rawArtifact.writeback) : null;
    let mergedWriteback = state.writeback;
    if (m2Writeback) mergedWriteback = pickNewerWriteback(mergedWriteback, m2Writeback);
    if (artifactWriteback) mergedWriteback = pickNewerWriteback(mergedWriteback, artifactWriteback);
    state.writeback = mergedWriteback;
    reconcileWritebackNotes(state, artifactRevision);
    bridge = {
      artifact,
      artifactUrl,
      versionLabel,
      getState: () => state,
      update(mutator) {
        const result = mutator(state);
        notify();
        scheduleStatePost();
        return result;
      },
      touch() {
        notify();
        scheduleStatePost();
      },
      subscribe(callback) {
        listeners.add(callback);
        return () => listeners.delete(callback);
      },
      addBatchToConversation,
      requestApply,
      requestUndo,
      /** 把批注栏的「看这一条」请求交给宿主，由宿主定位共享案台里的锚点。 */
      revealAnchor(noteId, selector) {
        postToParent({ type: 'reveal-anchor', sessionId, artifactId, noteId, selector });
      },
      /** 批注栏把当前可见卡片的几何报给宿主，供跨帧连线使用（坐标相对本 iframe）。 */
      reportRailGeometry(cards) {
        postToParent({ type: 'rail-geometry', sessionId, artifactId, cards });
      },
      /** 联动双窗 / 索引聚焦是呈现形态；宿主用它决定连线层级。 */
      reportRailMode(mode) {
        postToParent({ type: 'rail-mode', sessionId, artifactId, mode: mode === 'focus' ? 'focus' : 'linked' });
      },
      /** 空状态「开始批注」：请宿主把成果壳切到批注模式。 */
      enterAnnotate() {
        postToParent({ type: 'enter-annotate', sessionId, artifactId });
      },
      /** 右栏批注输入完成（保存或取消）后通知宿主清理成果壳选区。 */
      composerDone(outcome) {
        postToParent({ type: 'composer-done', sessionId, artifactId, outcome: outcome === 'saved' ? 'saved' : 'cancelled' });
      },
    };
    try {
      app = createReviewApp(root, bridge);
      initialized = true;
      if (app && typeof app.setRailAnchors === 'function') {
        app.setRailAnchors(message.railAnchors, message.railLayout);
      }
      if (app && typeof app.setArtifactMode === 'function') {
        app.setArtifactMode(message.uiMode);
      }
      // 首次 boot 的 applyTheme 发生在 app 挂载前；挂载后立即补写一次 shell[data-theme]，避免初始无批注时属性缺失。
      applyTheme(document.documentElement.getAttribute('data-review-theme'));
      window.__dshReviewShell = {
        getState: () => JSON.parse(JSON.stringify(state)),
        getVersion: () => version,
        hasPendingRequest: () => Boolean(pending),
        getArtifactId: () => artifactId,
        getSessionId: () => sessionId,
      };
      scheduleStatePost(0);
    } catch (error) {
      console.error('[dsh-review-workbench] review shell failed to mount', error);
      root.innerHTML = '<div style="height:100%;display:grid;place-items:center;padding:20px;background:#151f29;color:#ffb6a7;font:13px sans-serif">评审工作台挂载失败：'
        + escapeText(error && error.message || error) + '</div>';
    }
  }

  window.addEventListener('message', (event) => {
    if (!PARENT_ORIGIN) return;
    if (event.origin !== PARENT_ORIGIN) return;
    if (event.source !== window.parent) return;
    const message = event.data;
    if (!message || typeof message !== 'object' || Array.isArray(message)
      || message.channel !== CHANNEL || typeof message.type !== 'string') return;
    if (message.type === 'init') { boot(message); return; }
    if (!initialized || !state) return;
    switch (message.type) {
      case 'theme': {
        if (!messageIdsMatch(message)) return;
        if (message.theme !== 'light' && message.theme !== 'dark') return;
        applyTheme(message.theme);
        return;
      }
      case 'ui-mode': {
        if (!messageIdsMatch(message)) return;
        const mode = message.uiMode !== undefined ? message.uiMode : message.mode;
        if (mode !== 'annotate' && mode !== 'browse') return;
        if (app && typeof app.setArtifactMode === 'function') app.setArtifactMode(mode);
        return;
      }
      case 'rail-anchors': {
        if (!messageIdsMatch(message) || !Array.isArray(message.anchors)) return;
        const anchors = [];
        for (const raw of message.anchors.slice(0, 1000)) {
          if (!raw || typeof raw !== 'object' || !isReviewSafeId(raw.id)) continue;
          const y = Number(raw.y);
          if (!Number.isFinite(y)) continue;
          anchors.push({ id: raw.id, y });
        }
        if (app && typeof app.setRailAnchors === 'function') {
          app.setRailAnchors(anchors, message.layout === 'stacked' ? 'stacked' : 'split');
        }
        return;
      }
      case 'open-composer': {
        if (!messageIdsMatch(message)) return;
        const anchor = normalizeAnchor(message.anchor);
        if (!anchor) return;
        const previous = state.composer && typeof state.composer === 'object' ? state.composer : null;
        const previousAnchor = previous && previous.anchor && typeof previous.anchor === 'object' ? previous.anchor : null;
        const sameAnchor = Boolean(previousAnchor)
          && previousAnchor.selector === anchor.selector
          && previousAnchor.kind === anchor.kind
          && previousAnchor.textStart === anchor.textStart
          && previousAnchor.textEnd === anchor.textEnd;
        state.composer = {
          anchor,
          text: sameAnchor && typeof previous.text === 'string' ? previous.text : '',
          error: '',
        };
        state.selectedId = null;
        notify();
        scheduleStatePost(0);
        if (app && typeof app.focusComposerInput === 'function') app.focusComposerInput();
        return;
      }
      case 'chat-metrics': {
        if (!messageIdsMatch(message)) return;
        const units = Number(message.chatLineUnits);
        if (!Number.isFinite(units)) return;
        chatLineUnits = Math.min(500, Math.max(16, Math.floor(units)));
        return;
      }
      case 'insert-result': {
        if (!validateInsertResult(message)) return;
        onInsertResult(message);
        return;
      }
      case 'writeback-result': {
        if (!validateWritebackResult(message)) return;
        onWritebackResult(message);
        return;
      }
      case 'create-note': {
        if (!messageIdsMatch(message)) return;
        if (!message.anchor || typeof message.anchor !== 'object' || Array.isArray(message.anchor)) return;
        if (typeof message.comment !== 'string' || !message.comment.trim() || message.comment.length > 20000) return;
        createNoteFromHost(message.anchor, message.comment);
        return;
      }
      case 'select-note': {
        if (!messageIdsMatch(message) || !isReviewSafeId(message.noteId)) return;
        const reveal = message.reveal === undefined || message.reveal === '' ? '' : message.reveal;
        if (reveal !== '' && reveal !== 'anchor' && reveal !== 'card') return;
        if (state.notes.some((note) => note.id === message.noteId)) {
          state.selectedId = message.noteId;
          notify();
          scheduleStatePost(0);
          if (app && typeof app.selectNote === 'function') app.selectNote(message.noteId, { reveal });
        }
        return;
      }
      case 'focus-note-action': {
        if (!messageIdsMatch(message) || !isReviewSafeId(message.noteId)) return;
        if (!['apply-change', 'resolve-note', 'reopen-note'].includes(message.action)) return;
        // 同步聚焦（不依赖 rAF）；app 内部对暂未渲染的卡片做 0/60ms 重试。
        if (app && typeof app.focusNoteAction === 'function') app.focusNoteAction(message.noteId, message.action);
        return;
      }
      case 'measure-layer': {
        // M6d：父窗无法直接读取跨 origin 子帧；由本壳临时解除拉伸量出批注栏自然高度。
        if (!messageIdsMatch(message) || typeof message.requestId !== 'string' || !message.requestId || message.requestId.length > 128) return;
        const shell = root.querySelector('.m5d-shell.drawer-only');
        const rail = shell ? shell.querySelector('.notes-rail') : null;
        if (!shell || !rail) {
          postToParent({ type: 'measure-layer-result', requestId: message.requestId, ok: false, naturalHeight: 0 });
          return;
        }
        shell.setAttribute('data-measure', 'true');
        let naturalHeight = 0;
        try { naturalHeight = rail.getBoundingClientRect().height; }
        finally { shell.removeAttribute('data-measure'); }
        postToParent({ type: 'measure-layer-result', requestId: message.requestId,
          ok: Number.isFinite(naturalHeight) && naturalHeight > 0, naturalHeight });
        return;
      }
      case 'add-batch': {
        if (!messageIdsMatch(message)) return;
        // M6g：底部工具条经 M2 转发到这里执行既有 addBatchToConversation；只入框或更新，绝不发送。
        addBatchToConversation();
        return;
      }
      case 'sync': {
        if (!messageIdsMatch(message)) return;
        const payload = sanitizeSyncPayload(message.payload !== undefined ? message.payload : message);
        if (!payload || !app || typeof app.applyParentSync !== 'function') return;
        app.applyParentSync(payload);
        return;
      }
      default:
        // 未知 type 一律忽略（入站白名单）。
        return;
    }
  });

  window.addEventListener('pagehide', () => {
    if (pending) window.clearTimeout(pending.timer);
    if (app) { try { app.destroy(); } catch { /* ignore */ } }
  });

  postToParent({ type: 'hello', href: window.location.href });
})();
