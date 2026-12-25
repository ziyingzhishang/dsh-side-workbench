/* @local/dsh-review-workbench · 同源评审壳脚本（由 src/build.mjs 生成） */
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

/* 生产评审壳（只读成果 iframe + 覆盖层批注 UI）。
   不改动成果源文件；批注对象为 { id, number, anchor, comment, status, ... }。
   通过 bridge 把状态快照和本批消息提交请求交给宿主页面（DSH 插件）执行。 */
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

  const STATUS_LABEL = { draft: '待发送', sending: '提交中', sent: '待回应', waiting: '待确认', resolved: '已解决' };
  const SUMMARY_LABEL = { draft: '待发送', sending: '提交中', sent: '待回应', waiting: '待确认', resolved: '已解决' };
  const CHANGE_STATUS_LABEL = { ready: '待应用', applying: '应用中', applied: '已应用', conflict: '有冲突', error: '应用失败' };

  let announceTimer = 0;
  let state = bridge.getState();
  let destroyed = false;
  let markMode = true;
  let hovered = null;
  let hoverFrame = 0;
  let childDoc = null;
  let childWin = null;
  let childCleanup = [];
  let frameLoadSeen = false;

  const getState = () => bridge.getState();
  const getFrame = () => byId('artifactFrame');
  const getChildDoc = () => {
    const frame = getFrame();
    try { return frame && frame.contentDocument ? frame.contentDocument : null; } catch { return null; }
  };
  const getTarget = (selector) => {
    if (!selector) return null;
    const child = getChildDoc();
    if (!child) return null;
    try { return child.querySelector(selector); } catch { return null; }
  };
  const noteSelector = (note) => (note && ((note.anchor && note.anchor.selector) || note.targetId)) || '';
  const noteLabel = (note) => (note && ((note.anchor && note.anchor.label) || note.label)) || '元素';
  const getNote = (noteId) => bridge.getState().notes.find((note) => note.id === noteId);
  const sortedNotes = () => [...bridge.getState().notes].sort((a, b) => a.number - b.number);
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

  function selectorFor(el) {
    const owner = el.ownerDocument;
    if (!owner || !owner.defaultView) return '';
    const css = owner.defaultView.CSS;
    if (el.id) {
      const direct = '#' + css.escape(el.id);
      try { if (owner.querySelectorAll(direct).length === 1) return direct; } catch { /* fall through */ }
    }
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== owner.body && cur !== owner.documentElement) {
      if (cur.id) {
        parts.unshift('#' + css.escape(cur.id));
        cur = null;
        break;
      }
      let part = cur.tagName.toLowerCase();
      const parent = cur.parentElement;
      if (parent) {
        const same = [...parent.children].filter((child) => child.tagName === cur.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(cur) + 1})`;
      }
      parts.unshift(part);
      cur = parent;
    }
    if (cur === owner.body) parts.unshift('body');
    else if (cur === owner.documentElement) parts.unshift('html');
    return parts.join(' > ');
  }

  function makeAnchor(el) {
    if (!el || el.nodeType !== 1) return null;
    const tag = el.tagName.toLowerCase();
    if (tag === 'html' || tag === 'body') return null;
    const selector = selectorFor(el);
    if (!selector) return null;
    const aria = (el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    const excerpt = (aria || el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const short = excerpt.slice(0, 24);
    return { selector, tag, label: short ? `${tag} · ${short}` : tag, excerpt };
  }

  function targetAt(node) {
    if (!node) return null;
    let el = node.nodeType === 1 ? node : node.parentElement;
    if (!el || !el.isConnected) return null;
    const owner = el.ownerDocument;
    if (el === owner.body || el === owner.documentElement) return null;
    const control = el.closest('button, a, input, textarea, select, summary, label');
    if (control) el = control;
    return el;
  }

  function targetRectInPane(el) {
    const frame = getFrame();
    const pane = byId('docPane');
    if (!el || !el.isConnected || !frame || !pane) return null;
    let frameRect;
    let rect;
    try { frameRect = frame.getBoundingClientRect(); rect = el.getBoundingClientRect(); } catch { return null; }
    if (!(rect.width > 0 && rect.height > 0)) return null;
    const left = frameRect.left + rect.left;
    const top = frameRect.top + rect.top;
    const visible = rect.bottom > 0 && rect.top < frameRect.height && rect.right > 0 && rect.left < frameRect.width;
    return { left, top, width: rect.width, height: rect.height, visible };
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
      const target = note ? getTarget(noteSelector(note)) : null;
      const rect = targetRectInPane(target);
      if (!note || !target || !rect || !rect.visible) { pin.hidden = true; continue; }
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
        const selector = outline.dataset.anchor;
        if (!selector) continue;
        const rect = targetRectInPane(getTarget(selector));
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
        const rect = markMode && !active && hovered ? targetRectInPane(hovered) : null;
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
            </header>
            <div class="rail-summary" id="railSummary"></div>
            <div class="batch-bar" id="batchBar" data-state="draft" role="status" hidden></div>
            <ol class="rail-list" id="notesList" role="list" aria-label="批注列表"></ol>
            <p class="rail-footer">${drawerOnly
              ? '先在案台里选中文字或元素并点「批注」；勾选后「提交本批」会发送到当前会话，回执按编号回到卡片。'
              : '点成果元素写批注；勾选后「提交本批」会发送到当前会话，回执按编号回到对应卡片。关闭批注模式可正常操作成果。'}</p>
          </aside>
        </div>
      </section>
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

  function focusNoteAction(noteId, action) {
    const card = bringCardIntoRail(noteId);
    const button = card ? $(`[data-action="${action}"]`, card) : null;
    if (button) button.focus({ preventScroll: true });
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
    const target = getTarget(selector);
    if (!target) {
      announce('这个元素在当前画面上找不到了，批注文字仍保留在右侧');
      return false;
    }
    try { target.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch { /* ignore */ }
    win.requestAnimationFrame(positionOverlay);
    return true;
  }

  /* ── 成果上的编号 ───────────────────────────────────── */

  function renderPins() {
    const layer = byId('pinsLayer');
    const s = getState();
    layer.innerHTML = sortedNotes().map((note) => {
      const selected = note.id === s.selectedId;
      return `<button type="button" class="pin${selected ? ' is-selected' : ''}" data-action="select-note" data-note-id="${note.id}" data-target-id="${escapeHtml(noteSelector(note))}" data-status="${note.status}" data-focus-key="pin-${note.id}" aria-pressed="${selected}" aria-label="批注 ${note.number}，${escapeHtml(noteLabel(note))}，${statusLabel(note)}。点击在批注栏查看"><span>${note.number}</span></button>`;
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

  function renderComposer() {
    const composer = byId('composer');
    const s = getState();
    if (!s.composer) {
      composer.hidden = true;
      composer.innerHTML = '';
      return;
    }
    const anchor = s.composer.anchor || { label: '元素' };
    const hasError = Boolean(s.composer.error);
    const error = hasError
      ? `<p class="inline-composer__error" id="composerError" role="alert">${escapeHtml(s.composer.error)}</p>`
      : '';
    composer.hidden = false;
    composer.innerHTML = `
      <div class="inline-composer__head">
        <span class="inline-composer__title"><i aria-hidden="true"></i>批注 · ${escapeHtml(anchor.label || '元素')}</span>
        <span class="inline-composer__esc">Esc 取消</span>
      </div>
      <label class="inline-composer__label" for="composerText">写下这个元素的问题，保存后加入右侧批注栏，待随本批发送</label>
      <textarea id="composerText" placeholder="${escapeHtml(PLACEHOLDER)}" aria-describedby="composerHint${hasError ? ' composerError' : ''}"${hasError ? ' aria-invalid="true"' : ''}>${escapeHtml(s.composer.text)}</textarea>
      ${error}
      <div class="inline-composer__chips" aria-label="常用说法">
        ${QUICK.map((quick) => `<button type="button" class="chip" data-quick-text="${escapeHtml(quick)}">${escapeHtml(quick)}</button>`).join('')}
      </div>
      <div class="inline-composer__actions">
        <span class="inline-composer__shortcut" id="composerHint">⌘/Ctrl + Enter</span>
        <button type="button" class="btn btn--quiet" data-action="cancel-composer">取消</button>
        <button type="button" class="btn btn--primary" data-action="add-note">标记并继续</button>
      </div>`;
    win.requestAnimationFrame(positionComposer);
  }

  function positionComposer() {
    if (destroyed) return;
    const composer = byId('composer');
    const s = getState();
    if (!composer || composer.hidden || !s.composer) return;
    const target = getTarget(s.composer.anchor && s.composer.anchor.selector);
    const rect = targetRectInPane(target);
    if (!rect) { composer.hidden = true; return; }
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

  function openComposer(targetId) {
    const target = targetId && typeof targetId === 'object' ? targetId : getTarget(targetId);
    const anchor = target && target.isConnected ? makeAnchor(target) : null;
    if (!anchor) return;
    const s = getState();
    if (s.editingId) {
      const editing = getNote(s.editingId);
      announce(`先保存或取消批注 ${editing ? editing.number : ''} 的修改，再标记新问题`);
      focusEditor();
      return;
    }
    const flight = s.batches.some((batch) => ['sending', 'submitted'].includes(batch.status));
    if (flight) {
      announce('本批正在提交或等待回应，先不要新增批注');
      return;
    }
    bridge.update((draft) => {
      if (draft.composer) { draft.composer.anchor = anchor; draft.composer.error = ''; }
      else draft.composer = { anchor, text: '', error: '' };
      draft.selectedId = null;
    });
    win.requestAnimationFrame(() => focusComposer());
  }

  function closeComposer({ focusTarget = false } = {}) {
    const previous = getState().composer && getState().composer.anchor;
    bridge.update((draft) => { draft.composer = null; });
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
    announce(`批注 ${newNumber} 已加入批注栏，待发送`);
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
        <label class="note-edit__label" for="noteEditText">修改批注 ${note.number}</label>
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
    const actions = [];
    actions.push(`<button type="button" class="btn btn--link btn--small locate" data-action="locate" data-note-id="${note.id}" aria-label="定位批注 ${note.number}">定位</button>`);
    if (note.status === 'draft') {
      actions.push(`<label class="include-toggle"><input type="checkbox" data-action="toggle-include" data-note-id="${note.id}" ${note.include !== false ? 'checked' : ''} aria-label="将批注 ${note.number} 纳入本批">纳入本批</label>`);
      actions.push(`<button type="button" class="btn btn--quiet btn--small" data-action="edit-note" data-note-id="${note.id}" aria-label="编辑批注 ${note.number}">编辑</button>`);
      actions.push(`<button type="button" class="btn btn--danger btn--small" data-action="delete-note" data-note-id="${note.id}" aria-label="删除批注 ${note.number}">删除</button>`);
    } else if (note.status === 'waiting') {
      actions.push('<span class="spacer"></span>');
      actions.push(`<button type="button" class="btn btn--teal btn--small" data-action="resolve-note" data-note-id="${note.id}" aria-label="确认解决批注 ${note.number}">确认解决</button>`);
    } else if (note.status === 'resolved') {
      actions.push('<span class="spacer"></span>');
      actions.push(`<button type="button" class="btn btn--quiet btn--small" data-action="reopen-note" data-note-id="${note.id}" aria-label="重新打开批注 ${note.number}">重新打开</button>`);
    }
    return `<div class="note-card__actions">${actions.join('')}</div>`;
  }

  function replyHtml(note) {
    if (note.reply) {
      return `<div class="note-card__reply"><span class="note-card__reply-label">AI 回应</span><div class="reply-text">${textHtml(note.reply)}</div></div>`;
    }
    if (note.status === 'waiting') return '<div class="note-card__waiting">AI 已回应这条批注，待你确认是否解决。</div>';
    if (note.status === 'sent') return '<div class="note-card__waiting">已随本批提交，等待 AI 回应。</div>';
    if (note.status === 'sending') return '<div class="note-card__waiting">正在写入当前会话并提交…</div>';
    return '';
  }

  function changeHtml(note) {
    if (!note.change) return '';
    const edits = Array.isArray(note.change.edits) ? note.change.edits : [];
    if (!edits.length) return '';
    const status = note.changeStatus || 'ready';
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
      ? `<span class="change-card__rev">已写回 新修订 ${revShort} · 可撤销最近一次</span>`
      : (note.appliedRevision ? `<span class="change-card__rev">已写回 ${escapeHtml(note.appliedRevision)}</span>` : '');
    let actions = '';
    if (status === 'ready') {
      actions = `<button type="button" class="btn btn--primary btn--small" data-action="apply-change" data-note-id="${note.id}" aria-label="应用批注 ${note.number} 的改稿建议">应用此建议</button>`;
    } else if (status === 'applying') {
      actions = `<button type="button" class="btn btn--primary btn--small" disabled aria-label="正在应用改稿建议">应用中…</button>`;
    } else if (status === 'error') {
      actions = `<button type="button" class="btn btn--primary btn--small" data-action="apply-change" data-note-id="${note.id}" aria-label="重试应用批注 ${note.number} 的改稿建议">重试应用此建议</button>`;
    }
    return `<div class="change-card${staleBase ? ' change-card--stale' : ''}" data-status="${status}" data-revision-stale="${staleBase ? 'true' : 'false'}">
      <div class="change-card__head">
        <span class="change-card__title" aria-hidden="true">改稿建议</span>
        <span class="change-status change-status--${status}">${escapeHtml(label)}</span>
      </div>
      ${message}
      ${staleNote}
      <ul class="change-edit-list">${items}</ul>
      ${meta}
      ${actions ? `<div class="change-card__actions">${actions}</div>` : ''}
    </div>`;
  }

  function renderNotes(previousListScroll = 0) {
    const s = getState();
    const notes = sortedNotes();
    const counts = { draft: 0, sending: 0, sent: 0, waiting: 0, resolved: 0 };
    for (const note of notes) counts[note.status] = (counts[note.status] || 0) + 1;
    byId('railTotal').textContent = `${notes.length} 条`;
    byId('railSummary').innerHTML = notes.length
      ? Object.entries(counts).filter(([, count]) => count > 0)
        .map(([status, count]) => `<span class="summary-chip" data-status="${status}"><i aria-hidden="true"></i>${SUMMARY_LABEL[status]} ${count}</span>`).join('')
      : '';
    const list = byId('notesList');
    if (!notes.length) {
      list.innerHTML = '<li class="rail-empty" tabindex="-1"><span class="rail-empty__glyph" aria-hidden="true">＋</span><strong>这版还没有批注</strong><p>在左侧成果上点一个元素，写下第一条；再回本栏提交本批。</p></li>';
      list.scrollTop = 0;
      return;
    }
    list.innerHTML = notes.map((note) => {
      const selected = note.id === s.selectedId;
      const editing = note.id === s.editingId;
      const body = editing ? editorHtml(note)
        : `<p class="note-card__comment">${textHtml(note.comment)}</p>${replyHtml(note)}${changeHtml(note)}${actionsHtml(note)}`;
      return `<li class="note-card${selected ? ' is-selected' : ''}${editing ? ' is-editing' : ''}" data-note-id="${note.id}" data-focus-key="note-${note.id}" data-status="${note.status}" data-number="${note.number}" data-target-id="${note.targetId}" ${selected ? ' aria-current="true"' : ''} tabindex="-1">
        <div class="note-card__head">
          <span class="note-number">${note.number}</span>
          <span class="note-card__anchor">${escapeHtml(note.label)}</span>
          <span class="status-pill" data-status="${note.status}">${statusLabel(note)}</span>
        </div>
        ${body}
      </li>`;
    }).join('');
    list.scrollTop = previousListScroll;
  }

  function renderBatchBar() {
    const s = getState();
    const bar = byId('batchBar');
    const drafts = s.notes.filter((note) => note.status === 'draft');
    const included = drafts.filter((note) => note.include !== false);
    const batches = s.batches || [];
    const latest = batches.length ? batches[batches.length - 1] : null;
    const flight = latest && ['sending', 'submitted'].includes(latest.status) ? latest : null;
    if (!bestBar(s, drafts, included, latest, flight)) { bar.hidden = true; bar.innerHTML = ''; return; }
    const view = bestBar(s, drafts, included, latest, flight);
    bar.hidden = false;
    bar.dataset.state = view.state;
    bar.setAttribute('aria-label', `本批状态：${view.title}`);
    bar.innerHTML = `
      <div class="batch-bar__row">
        <div class="batch-bar__title"><i aria-hidden="true"></i><span>${escapeHtml(view.title)}</span></div>
        ${view.badge ? `<span class="status-pill" data-status="${view.badgeStatus || 'draft'}">${escapeHtml(view.badge)}</span>` : ''}
      </div>
      ${view.hint ? `<p class="batch-bar__hint">${escapeHtml(view.hint)}</p>` : ''}
      ${view.actions || ''}`;
  }

  function bestBar(s, drafts, included, latest, flight) {
    if (flight) {
      const sent = flight.status === 'submitted';
      return {
        state: flight.status,
        title: sent ? `第 ${flight.number} 批已提交 · 等待 AI 回应` : `第 ${flight.number} 批正在提交…`,
        badge: sent ? '已提交' : '提交中',
        badgeStatus: 'sent',
        hint: `${flight.noteIds.length} 条批注已写入当前会话 · 回执会按 noteId 自动匹配`,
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
        title: lastError ? `上一批未发送：恢复 ${drafts.length} 条待发送` : `待发送 ${drafts.length} 条 · 本批纳入 ${included.length} 条`,
        badge: lastError ? '需重试' : '未提交',
        badgeStatus: 'draft',
        hint: lastError
          ? `${lastError}。已恢复为待发送，可修改后重新「提交本批」。`
          : '点「提交本批」会写入主窗输入框并真实发送；未勾选的批注留在草稿里。' + carry,
        actions: `<div class="batch-bar__actions"><span class="batch-bar__count">已勾选 ${included.length} / ${drafts.length}</span><button type="button" class="btn btn--primary btn--small" data-action="submit-batch" ${disabled ? 'disabled' : ''}>${included.length ? '提交本批' : '先勾选批注'}</button></div>`,
      };
    }
    if (latest) {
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
          title: latest.status === 'error-ai' ? `第 ${latest.number} 批未收到 AI 回应` : `第 ${latest.number} 批未发送成功`,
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
    renderBatchBar();
    renderUndo();
    restoreFocus(snapshot);
  }

  /* ── 案台内动作 ─────────────────────────────────────── */

  function selectPin(noteId) {
    const note = getNote(noteId);
    if (!note) return;
    bridge.update((draft) => { draft.selectedId = noteId; });
    win.requestAnimationFrame(() => {
      focusNoteCard(noteId);
      announce(`已选中批注 ${note.number}，批注栏已定位到对应卡片`);
    });
  }

  function locateNote(noteId) {
    const note = getNote(noteId);
    if (!note) return;
    bridge.update((draft) => { draft.selectedId = noteId; });
    win.requestAnimationFrame(() => {
      revealTarget(noteSelector(note));
      announce(`已定位批注 ${note.number}：${noteLabel(note)}`);
    });
  }

  function startEdit(noteId) {
    const note = getNote(noteId);
    if (!note || note.status !== 'draft') return;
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
    if (!note || note.status !== 'draft') return;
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
    win.requestAnimationFrame(() => focusNoteAction(noteId, 'reopen-note'));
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
    win.requestAnimationFrame(() => focusNoteAction(noteId, 'resolve-note'));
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
      case 'cancel-composer': closeComposer({ focusTarget: true }); break;
      case 'add-note': addCurrentNote(); break;
      case 'select-note': if (noteId) selectPin(noteId); break;
      case 'locate': if (noteId) locateNote(noteId); break;
      case 'edit-note': if (noteId) startEdit(noteId); break;
      case 'save-edit': saveEdit(); break;
      case 'cancel-edit': cancelEdit(); break;
      case 'delete-note': if (noteId) deleteNote(noteId); break;
      case 'resolve-note': if (noteId) resolveNote(noteId); break;
      case 'reopen-note': if (noteId) reopenNote(noteId); break;
      case 'apply-change': if (noteId) applyChange(noteId); break;
      case 'undo-writeback': undoWriteback(); break;
      case 'submit-batch': bridge.submitBatch(); break;
      case 'toggle-mark-mode': toggleMarkMode(); break;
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

  function toggleMarkMode() {
    markMode = !markMode;
    hovered = null;
    const toggle = byId('markModeToggle');
    const label = byId('markModeLabel');
    if (toggle) toggle.setAttribute('aria-pressed', String(markMode));
    if (label) label.textContent = markMode ? '批注模式' : '浏览模式';
    positionOverlay();
    announce(markMode
      ? '批注模式已开启：点击成果元素可以写批注'
      : '浏览模式：点击成果元素不再新建批注，可正常操作成果');
  }

  function scheduleOverlay() {
    if (destroyed) return;
    win.cancelAnimationFrame(hoverFrame);
    hoverFrame = win.requestAnimationFrame(() => { hoverFrame = 0; positionOverlay(); });
  }

  function cleanupChild() {
    for (const cleanup of childCleanup) { try { cleanup(); } catch { /* ignore */ } }
    childCleanup = [];
    childDoc = null;
    childWin = null;
  }

  function attachChild() {
    cleanupChild();
    const frame = getFrame();
    let cd = null;
    try { cd = frame.contentDocument; } catch { cd = null; }
    const loading = byId('docLoading');
    if (!cd || !cd.documentElement) {
      if (loading) { loading.hidden = false; loading.textContent = '正在载入成果…'; }
      return;
    }
    childDoc = cd;
    childWin = frame.contentWindow;
    if (loading) { loading.hidden = true; loading.setAttribute('aria-hidden', 'true'); }
    const onChildClick = (event) => {
      const el = event.target && event.target.nodeType === 1 ? event.target : event.target && event.target.parentElement;
      if (!el) return;
      const link = el.closest('a[href]');
      if (link) {
        event.preventDefault();
        if (!markMode) { announce('评审工作台保持当前成果，不打开链接'); return; }
      }
      if (!markMode) return;
      const target = targetAt(el);
      if (!target) return;
      event.preventDefault();
      openComposer(target);
    };
    const onChildMove = (event) => {
      if (!markMode || getState().composer) return;
      const next = targetAt(event.target);
      if (next === hovered) return;
      hovered = next;
      scheduleOverlay();
    };
    const onChildLeave = () => { hovered = null; scheduleOverlay(); };
    childDoc.addEventListener('click', onChildClick, true);
    childDoc.addEventListener('pointermove', onChildMove, true);
    childDoc.addEventListener('pointerleave', onChildLeave, true);
    childDoc.addEventListener('scroll', scheduleOverlay, true);
    if (childWin) {
      childWin.addEventListener('resize', scheduleOverlay);
      childCleanup.push(() => {
        childDoc && childDoc.removeEventListener('click', onChildClick, true);
        childDoc && childDoc.removeEventListener('pointermove', onChildMove, true);
        childDoc && childDoc.removeEventListener('pointerleave', onChildLeave, true);
        childDoc && childDoc.removeEventListener('scroll', scheduleOverlay, true);
        childWin.removeEventListener('resize', scheduleOverlay);
      });
      try {
        const childObserver = new childWin.ResizeObserver(scheduleOverlay);
        childObserver.observe(childDoc.documentElement);
        if (childDoc.body) childObserver.observe(childDoc.body);
        childCleanup.push(() => childObserver.disconnect());
      } catch { /* fall back to scroll/resize events */ }
    }
    scheduleOverlay();
  }

  const frameElement = getFrame();
  const onFrameLoad = () => {
    frameLoadSeen = true;
    attachChild();
    win.setTimeout(() => { if (!destroyed) attachChild(); }, 120);
  };
  frameElement.addEventListener('load', onFrameLoad);
  syncDocIdentity();
  frameElement.src = bridge.artifactUrl;

  /* ── 事件 ───────────────────────────────────────────── */

  const onRootClick = (event) => {
    const actionElement = event.target.closest('[data-action]');
    if (actionElement && actionElement.dataset.action !== 'toggle-include') {
      event.preventDefault();
      handleAction(actionElement.dataset.action, actionElement);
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

  root.addEventListener('change', (event) => {
    const input = event.target.closest('[data-action="toggle-include"]');
    if (!input) return;
    const noteId = input.dataset.noteId;
    bridge.update((draft) => {
      const current = draft.notes.find((item) => item.id === noteId);
      if (current && current.status === 'draft') current.include = !!input.checked;
    });
  });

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
    resizeFrame = win.requestAnimationFrame(() => { positionOverlay(); });
  };
  win.addEventListener('resize', onResize);
  let resizeObserver = null;
  try {
    resizeObserver = new win.ResizeObserver(onResize);
    resizeObserver.observe(byId('docPane'));
    resizeObserver.observe(byId('notesList'));
  } catch { /* older Chromium fallback to window resize */ }
  if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(() => { if (!destroyed) positionOverlay(); }).catch(() => {});

  const unsubscribe = bridge.subscribe(() => {
    if (destroyed) return;
    state = bridge.getState();
    renderAll();
  });

  renderAll();

  return {
    applyParentSync(payload) {
      const s = getState();
      let changed = false;
      if (payload && payload.batch && typeof payload.batch.id === 'string') {
        const batch = s.batches.find((item) => item.id === payload.batch.id);
        if (batch) {
          const allowed = ['sending', 'submitted', 'replied', 'error', 'error-ai'];
          if (allowed.includes(payload.batch.status)) { batch.status = payload.batch.status; changed = true; }
          if (payload.batch.error) { batch.error = String(payload.batch.error); changed = true; }
          if (payload.batch.status === 'submitted') batch.submittedAt = batch.submittedAt || new Date().toISOString();
          if (payload.batch.status === 'replied') batch.repliedAt = batch.repliedAt || new Date().toISOString();
        }
      }
      if (Array.isArray(payload && payload.notes)) {
        for (const patch of payload.notes) {
          const note = s.notes.find((item) => item.id === patch.noteId);
          if (!note) continue;
          if (patch.status && ['sent', 'waiting', 'draft'].includes(patch.status)) {
            if (patch.status === 'draft' && !['sending', 'sent'].includes(note.status)) continue;
            if (patch.status === 'sent' && note.status !== 'sending' && note.status !== 'sent') continue;
            if (patch.status === 'waiting' && note.status !== 'sent' && note.status !== 'waiting') continue;
            note.status = patch.status; changed = true;
          }
          if (typeof patch.reply === 'string' && note.status !== 'draft') {
            note.reply = patch.reply; note.replyReceivedAt = new Date().toISOString(); changed = true;
          }
          if (patch.change) { const ch = normalizeChangeField(patch.change); if (ch) { note.change = ch; changed = true; } }
          if (['none', 'ready', 'applying', 'applied', 'conflict', 'error'].includes(patch.changeStatus)) { note.changeStatus = patch.changeStatus; changed = true; }
          if (typeof patch.changeMessage === 'string') { note.changeMessage = patch.changeMessage.slice(0, 2000); changed = true; }
          if (Object.prototype.hasOwnProperty.call(patch, 'appliedRevision')) { note.appliedRevision = typeof patch.appliedRevision === 'string' ? patch.appliedRevision : null; changed = true; }
          if (Object.prototype.hasOwnProperty.call(patch, 'appliedAt')) { note.appliedAt = typeof patch.appliedAt === 'string' ? patch.appliedAt : null; changed = true; }
          if (Object.prototype.hasOwnProperty.call(patch, 'writebackId')) { note.writebackId = typeof patch.writebackId === 'string' ? patch.writebackId : null; changed = true; }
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
      win.clearTimeout(announceTimer);
      win.cancelAnimationFrame(resizeFrame);
      win.cancelAnimationFrame(hoverFrame);
      win.removeEventListener('resize', onResize);
      root.removeEventListener('click', onRootClick);
      if (resizeObserver) resizeObserver.disconnect();
      frameElement.removeEventListener('load', onFrameLoad);
      cleanupChild();
    },
  };
}

/* 评审壳页面控制器：与 DSH 宿主页面做跨帧握手，保存同一成果的批注快照，
   并把「提交本批」作为请求交给宿主，由宿主写入主窗输入区并显式提交。 */
function normalizeChangeField(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const baseRevision = typeof raw.baseRevision === 'string' ? raw.baseRevision : '';
  if (!Array.isArray(raw.edits)) return null;
  const edits = [];
  for (const edit of raw.edits.slice(0, 8)) {
    if (!edit || typeof edit !== 'object') continue;
    if (typeof edit.oldText !== 'string' || typeof edit.newText !== 'string') continue;
    edits.push({ oldText: edit.oldText.slice(0, 64000), newText: edit.newText.slice(0, 64000) });
  }
  if (!edits.length) return null;
  return { baseRevision, edits };
}

function normalizeWriteback(raw) {
  if (!raw || typeof raw !== 'object' || !raw.last || typeof raw.last !== 'object') return { canUndo: false, last: null };
  const last = {
    id: typeof raw.last.id === 'string' ? raw.last.id : '',
    noteId: typeof raw.last.noteId === 'string' ? raw.last.noteId : '',
    createdAt: typeof raw.last.createdAt === 'string' ? raw.last.createdAt : null,
    fromRevision: typeof raw.last.fromRevision === 'string' ? raw.last.fromRevision : null,
    toRevision: typeof raw.last.toRevision === 'string' ? raw.last.toRevision : null,
    status: typeof raw.last.status === 'string' ? raw.last.status : '',
    undoneAt: typeof raw.last.undoneAt === 'string' ? raw.last.undoneAt : null,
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
  const root = document.getElementById('reviewRoot');
  if (!root || window.__dshReviewBooted) return;
  window.__dshReviewBooted = true;
  let app = null;
  let bridge = null;
  let state = null;
  let artifact = null;
  let artifactUrl = '';
  let versionLabel = '';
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

  function postToParent(message, delay) {
    const send = () => window.parent.postMessage({ channel: CHANNEL, ...message }, '*');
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
    return {
      selector,
      tag: typeof raw.tag === 'string' ? raw.tag.slice(0, 50) : '',
      label: typeof raw.label === 'string' && raw.label ? raw.label.slice(0, 300) : selector,
      excerpt: typeof raw.excerpt === 'string' ? raw.excerpt.slice(0, 500) : '',
    };
  }

  function normalizeSnapshot(raw) {
    const base = emptySnapshot();
    if (!raw || typeof raw !== 'object') return base;
    const seen = new Set();
    const notes = [];
    for (const item of Array.isArray(raw.notes) ? raw.notes.slice(0, 500) : []) {
      if (!item || typeof item !== 'object') continue;
      const id = typeof item.id === 'string' ? item.id : '';
      const number = Number(item.number);
      const comment = typeof item.comment === 'string' ? item.comment.trim() : '';
      const anchor = normalizeAnchor(item.anchor) || normalizeAnchor({ selector: item.targetId, label: item.label });
      if (!id || seen.has(id) || !Number.isFinite(number) || number < 1 || !comment || !anchor) continue;
      seen.add(id);
      const status = ['draft', 'sending', 'sent', 'waiting', 'resolved'].includes(item.status) ? item.status : 'draft';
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
        replyReceivedAt: typeof item.replyReceivedAt === 'string' ? item.replyReceivedAt : null,
        resolvedAt: typeof item.resolvedAt === 'string' ? item.resolvedAt : null,
        change,
        changeStatus,
        changeMessage,
        appliedRevision: typeof item.appliedRevision === 'string' ? item.appliedRevision : null,
        appliedAt: typeof item.appliedAt === 'string' ? item.appliedAt : null,
        writebackId: typeof item.writebackId === 'string' ? item.writebackId : null,
      });
    }
    const noteIds = new Set(notes.map((note) => note.id));
    const batches = [];
    for (const item of Array.isArray(raw.batches) ? raw.batches.slice(0, 200) : []) {
      if (!item || typeof item !== 'object') continue;
      const id = typeof item.id === 'string' ? item.id : '';
      const number = Number(item.number);
      if (!id || !Number.isFinite(number) || number < 1) continue;
      batches.push({
        id,
        number: Math.floor(number),
        noteIds: Array.isArray(item.noteIds) ? item.noteIds.filter((value) => typeof value === 'string' && noteIds.has(value)) : [],
        message: typeof item.message === 'string' ? item.message.slice(0, 40000) : '',
        status: ['sending', 'submitted', 'replied', 'error', 'error-ai'].includes(item.status) ? item.status : 'error',
        error: typeof item.error === 'string' ? item.error.slice(0, 2000) : '',
        replyCount: Number.isFinite(Number(item.replyCount)) ? Math.max(0, Math.floor(Number(item.replyCount))) : 0,
        createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
        submittedAt: typeof item.submittedAt === 'string' ? item.submittedAt : null,
        repliedAt: typeof item.repliedAt === 'string' ? item.repliedAt : null,
        baseRevision: isValidBaseRevision(item.baseRevision) ? item.baseRevision : '',
      });
    }
    const latest = batches.length ? batches[batches.length - 1] : null;
    if (latest && latest.status === 'sending') {
      latest.status = 'error';
      latest.error = '评审窗在确认提交前重新载入；请先查看会话记录，确认尚未发送后再重试。';
      for (const note of notes) if (latest.noteIds.includes(note.id) && note.status === 'sending') note.status = 'draft';
    }
    for (const note of notes) if (note.status === 'sending' && !(latest && latest.noteIds.includes(note.id))) note.status = 'draft';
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
      const editing = notes.find((note) => note.id === raw.editingId && note.status === 'draft');
      if (editing) { editingId = editing.id; editingText = typeof raw.editingText === 'string' ? raw.editingText.slice(0, 20000) : editing.comment; }
    }
    const maxNoteNumber = notes.reduce((max, note) => Math.max(max, note.number), 0);
    return {
      ...base,
      generation: Number.isFinite(Number(raw.generation)) && Number(raw.generation) > 0 ? Math.floor(Number(raw.generation)) : 1,
      nextNumber: Math.max(maxNoteNumber + 1, Number.isFinite(Number(raw.nextNumber)) ? Math.floor(Number(raw.nextNumber)) : 1),
      notes,
      composer,
      editingId,
      editingText,
      editingError: '',
      selectedId,
      batchSeq: Math.max(batches.reduce((max, batch) => Math.max(max, batch.number), 0), Number.isFinite(Number(raw.batchSeq)) ? Math.floor(Number(raw.batchSeq)) : 0),
      activeBatchId: latest ? latest.id : null,
      batches,
      submitting: false,
      notice: typeof raw.notice === 'string' ? raw.notice.slice(0, 1000) : '',
      noticeSeq: Number.isFinite(Number(raw.noticeSeq)) ? Number(raw.noticeSeq) : 0,
      writeback: normalizeWriteback(raw.writeback),
    };
  }

  function failBatch(batchId, error) {
    if (!state) return;
    const batch = state.batches.find((item) => item.id === batchId);
    if (!batch || !['sending', 'submitted'].includes(batch.status)) return;
    const ids = new Set(batch.noteIds);
    batch.status = 'error';
    batch.error = String(error || '提交未完成');
    for (const note of state.notes) {
      if (ids.has(note.id) && ['sending', 'sent'].includes(note.status)) note.status = 'draft';
    }
    state.submitting = false;
    state.notice = batch.error;
    state.noticeSeq += 1;
    notify();
    scheduleStatePost(0);
  }

  function submitBatch() {
    if (!state || state.submitting) return;
    if (state.batches.some((batch) => ['sending', 'submitted'].includes(batch.status))) return;
    const selected = state.notes
      .filter((note) => note.status === 'draft' && note.include !== false)
      .sort((a, b) => a.number - b.number);
    if (!selected.length) {
      state.notice = '没有勾选的可提交批注。';
      state.noticeSeq += 1;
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
    });
    const noteIds = selected.map((note) => note.id);
    const requestId = `req-${Date.now()}-${++requestSeq}`;
    const batch = {
      id: batchId,
      number: nextNumber,
      noteIds,
      message,
      status: 'sending',
      error: '',
      replyCount: 0,
      createdAt: new Date().toISOString(),
      submittedAt: null,
      repliedAt: null,
      baseRevision: isValidBaseRevision(artifact && artifact.revision) ? artifact.revision : '',
    };
    state.submitting = true;
    state.batchSeq = nextNumber;
    state.activeBatchId = batchId;
    state.batches.push(batch);
    for (const note of state.notes) if (noteIds.includes(note.id)) note.status = 'sending';
    notify();
    // The submit request validates against the host-side snapshot: flush the sending snapshot first.
    postToParent({ type: 'state', sessionId, artifactId, snapshot: JSON.parse(JSON.stringify(state)) });
    pending = {
      requestId,
      batchId,
      timer: window.setTimeout(() => {
        if (!pending || pending.batchId !== batchId) return;
        pending = null;
        failBatch(batchId, '未在聊天记录里观察到本批用户消息；草稿可能没有被宿主接受');
      }, 10000),
    };
    postToParent({
      type: 'submit', requestId, sessionId, artifactId, batchId, message,
    });
  }

  function onSubmitResult(message) {
    if (!pending || message.requestId !== pending.requestId) return;
    window.clearTimeout(pending.timer);
    const batchId = pending.batchId;
    pending = null;
    if (message.ok) {
      state.submitting = false;
      notify();
      scheduleStatePost(0);
    } else {
      failBatch(batchId, message.error || '宿主没有接受本次提交');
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

  function boot(message) {
    if (initialized) return;
    if (!message || !message.artifact || typeof message.artifactUrl !== 'string' || typeof message.artifactUrl !== 'string') return;
    sessionId = typeof message.sessionId === 'string' ? message.sessionId : '';
    artifactId = message.artifact && typeof message.artifact.id === 'string' ? message.artifact.id : '';
    artifact = message.artifact;
    artifactUrl = message.artifactUrl;
    versionLabel = typeof message.versionLabel === 'string' ? message.versionLabel : '';
    state = normalizeSnapshot(message.snapshot);
    const artifactRevision = message.artifact && typeof message.artifact.revision === 'string' ? message.artifact.revision : '';
    state.currentRevision = artifactRevision;
    // 对账：父缓存(snapshot) 与 m2 轮询(message.writeback) 任一已更新都不回退；空 wrapper 不覆盖非空。
    const m2Writeback = message.writeback && typeof message.writeback === 'object' ? normalizeWriteback(message.writeback) : null;
    const artifactWriteback = message.artifact && message.artifact.writeback && typeof message.artifact.writeback === 'object' ? normalizeWriteback(message.artifact.writeback) : null;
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
      submitBatch,
      requestApply,
      requestUndo,
    };
    try {
      app = createReviewApp(root, bridge);
      initialized = true;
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
    if (event.source !== window.parent) return;
    const message = event.data;
    if (!message || message.channel !== CHANNEL || typeof message.type !== 'string') return;
    if (message.type === 'init') { boot(message); return; }
    if (!initialized) return;
    if (message.type === 'submit-result') { onSubmitResult(message); return; }
    if (message.type === 'writeback-result') { onWritebackResult(message); return; }
    if (message.type === 'create-note' && message.artifactId === artifactId && message.sessionId === sessionId) {
      createNoteFromHost(message.anchor, message.comment);
      return;
    }
    if (message.type === 'select-note' && message.artifactId === artifactId && message.sessionId === sessionId) {
      if (state && state.notes.some((note) => note.id === message.noteId)) {
        state.selectedId = message.noteId;
        notify();
        scheduleStatePost(0);
      }
      return;
    }
    if (message.type === 'sync' && app && message.artifactId === artifactId && message.sessionId === sessionId) {
      app.applyParentSync(message.payload || message);
    }
  });

  window.addEventListener('pagehide', () => {
    if (pending) window.clearTimeout(pending.timer);
    if (app) { try { app.destroy(); } catch { /* ignore */ } }
  });

  postToParent({ type: 'hello', href: window.location.href });
})();
