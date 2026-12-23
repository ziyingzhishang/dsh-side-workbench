'use strict';

/* M5 评审式案台原型 — 纯前端演示状态
   一条批注只有一份事实来源：画布标记、审阅窗批注栏、会话批次都从 state.notes 派生。
   批注编号一旦分配就不复用；提交时把当时的文字快照进批次，发送后不可改。 */

const TARGETS = {
  headline: {
    label: '首屏主标题',
    placeholder: '例如：主标题和副标题层级太接近，手机上分不出重点。',
    quick: ['层级不够清楚', '手机上换行太散', '主标题太抽象'],
  },
  lead: {
    label: '首屏导语',
    placeholder: '例如：第一段太长，手机首屏看不到活动时间。',
    quick: ['导语太长', '时间不够醒目', '句子有点绕'],
  },
  cta: {
    label: '主行动按钮',
    placeholder: '例如：按钮和背景太接近，第一眼找不到报名入口。',
    quick: ['按钮不够醒目', '点击区太小', '按钮文案太弱'],
  },
  metric: {
    label: '数据指标',
    placeholder: '例如：这个数字和报名说明里的口径不一致。',
    quick: ['数字口径不一致', '缺少统计口径', '单位不清晰'],
  },
  schedule: {
    label: '开放日安排',
    placeholder: '例如：时间顺序反了，先读活动名才看到几点开始。',
    quick: ['时间顺序反了', '信息太密', '结束时间没写'],
  },
};

const SEED = {
  headline: '主标题没有拉开层级，和副标题几乎一样重。',
  lead: '首段三行太长，手机首屏看不到活动时间。',
  cta: '「立即报名」和背景对比不够，第一眼找不到入口。',
  metric: '写的是 24 组，但报名说明里是 20 组，先核对口径。',
  schedule: '时间卡把开始时间放在最右边，先读活动名才看到时间。',
};

const AI_REPLIES = {
  headline: '已把主标题的字号和字重再提一档，副标题降为说明文字；层级现在一眼可分。',
  lead: '已压成两句，并把活动时间挪到首行；手机首屏可以直接读到。',
  cta: '已换成深色实底按钮、米白字，并保留了 44px 的点击高度。',
  metric: '核对后：24 组是开放日体验位，20 组是长期种植位。已把文案改为「24 组开放日体验位」，请确认这个口径。',
  schedule: '已调整时间与活动名的顺序，并补上每项结束时间。',
};

const SCENE_NAMES = ['mark', 'batch', 'edit', 'reply', 'resolved'];

const state = {
  generation: 0,
  scene: 'batch',
  nextNumber: 1,
  notes: [],
  composer: null,
  editingId: null,
  editingText: '',
  editingError: '',
  selectedId: null,
  batches: [],
};
let batchSequence = 0;
let pendingComposerFocus = false;

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const byId = (id) => document.getElementById(id);
const getTarget = (targetId) => document.querySelector(`[data-mark-target="${targetId}"]`);
const getNote = (noteId) => state.notes.find((note) => note.id === noteId);
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));
const textHtml = (value) => escapeHtml(value).replace(/\r?\n/g, '<br>');
const trimTo = (value, max) => (value.length > max ? `${value.slice(0, max)}…` : value);

const STATUS_LABEL = {
  draft: '待发送',
  excluded: '未纳入',
  sent: '已提交',
  waiting: '待你确认',
  resolved: '已解决',
};

function noteStatus(note) {
  if (note.status === 'draft') return note.included ? 'draft' : 'excluded';
  return note.status;
}

function statusLabel(note) {
  return STATUS_LABEL[noteStatus(note)];
}

function announce(message) {
  const region = byId('liveRegion');
  region.textContent = '';
  window.setTimeout(() => { region.textContent = message; }, 15);
}

function createSeedNote(targetId) {
  const number = state.nextNumber;
  state.nextNumber += 1;
  const note = {
    id: `n-${state.generation}-${number}`,
    number,
    targetId,
    label: TARGETS[targetId].label,
    comment: SEED[targetId],
    included: true,
    status: 'draft',
    reply: null,
  };
  state.notes.push(note);
  return note;
}

function makeBatch(notes, replyReady = false) {
  batchSequence += 1;
  return {
    id: `b-${state.generation}-${batchSequence}`,
    version: '第 4 版',
    replyReady,
    items: notes.map((note) => ({
      noteId: note.id,
      number: note.number,
      targetId: note.targetId,
      label: note.label,
      comment: note.comment,
      reply: AI_REPLIES[note.targetId],
    })),
  };
}

function resetForScene(name) {
  state.generation += 1;
  state.scene = name;
  state.nextNumber = 1;
  state.notes = [];
  state.composer = null;
  state.editingId = null;
  state.editingText = '';
  state.editingError = '';
  state.selectedId = null;
  state.batches = [];
  batchSequence = 0;
  pendingComposerFocus = false;
}

function applyScene(name) {
  if (!SCENE_NAMES.includes(name)) return;
  resetForScene(name);

  if (name === 'mark') {
    state.composer = { targetId: 'headline', text: SEED.headline, error: '' };
    pendingComposerFocus = true;
  } else {
    const seeded = ['headline', 'lead', 'cta', 'metric'].map(createSeedNote);
    if (name === 'edit') {
      seeded[1].included = false;
      state.editingId = seeded[0].id;
      state.editingText = seeded[0].comment;
    }
    if (name === 'reply' || name === 'resolved') {
      const batch = makeBatch(seeded, true);
      const resolvedIds = name === 'resolved'
        ? new Set(['headline', 'lead', 'cta'])
        : new Set();
      for (const note of seeded) {
        note.status = resolvedIds.has(note.targetId) ? 'resolved' : 'waiting';
        note.reply = AI_REPLIES[note.targetId];
      }
      state.batches.push(batch);
    }
  }

  byId('docScroll').scrollTop = 0;
  renderAll({ stick: true });
  announce(`已切换到导览状态：${sceneLabel(name)}`);
  if (pendingComposerFocus) {
    requestAnimationFrame(() => {
      const textarea = byId('composerText');
      if (textarea) {
        textarea.focus({ preventScroll: true });
        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
      }
    });
    pendingComposerFocus = false;
  }
}

function sceneLabel(name) {
  return {
    mark: '原位批注',
    batch: '连续标记',
    edit: '可改的批次',
    reply: 'AI 逐条回复',
    resolved: '在画布上确认解决',
  }[name] || '';
}

/* ── 渲染：画布上的编号页签 ────────────────────────────── */
function renderPins() {
  const layer = byId('pinsLayer');
  const sorted = [...state.notes].sort((a, b) => a.number - b.number);
  layer.innerHTML = sorted.map((note) => {
    const status = noteStatus(note);
    const selected = note.id === state.selectedId;
    return `<button type="button" class="pin" data-action="select-note" data-note-id="${note.id}" data-target-id="${note.targetId}" data-status="${status}" aria-pressed="${selected}" aria-label="批注 ${note.number}，${escapeHtml(note.label)}，${statusLabel(note)}。点击查看" title="批注 ${note.number} · ${escapeHtml(note.label)} · ${statusLabel(note)}"><span>${note.number}</span></button>`;
  }).join('');

  const activeTargetIds = new Set();
  if (state.composer) activeTargetIds.add(state.composer.targetId);
  if (state.selectedId) {
    const selected = getNote(state.selectedId);
    if (selected) activeTargetIds.add(selected.targetId);
  }
  $$('.mark-target').forEach((target) => {
    target.classList.toggle('is-targeted', activeTargetIds.has(target.dataset.markTarget));
  });
  requestAnimationFrame(positionPins);
}

function positionPins() {
  const layer = byId('pinsLayer');
  const content = byId('docContent');
  if (!layer || !content) return;
  const contentRect = content.getBoundingClientRect();
  const counts = new Map();

  for (const pin of $$('.pin', layer)) {
    const note = getNote(pin.dataset.noteId);
    const target = note ? getTarget(note.targetId) : null;
    if (!note || !target) {
      pin.hidden = true;
      continue;
    }
    pin.hidden = false;
    const targetRect = target.getBoundingClientRect();
    const index = counts.get(note.targetId) || 0;
    counts.set(note.targetId, index + 1);
    const x = targetRect.right - contentRect.left - 3 - (index % 3) * 27;
    const y = targetRect.top - contentRect.top + 1 + Math.floor(index / 3) * 27;
    pin.style.left = `${Math.round(x)}px`;
    pin.style.top = `${Math.round(y)}px`;
  }
}

/* ── 渲染：原位批注气泡 ────────────────────────────────── */
function renderComposer() {
  const composer = byId('composer');
  if (!state.composer) {
    composer.hidden = true;
    composer.innerHTML = '';
    return;
  }
  const target = TARGETS[state.composer.targetId] || { label: '元素', placeholder: '', quick: [] };
  const error = state.composer.error
    ? `<p class="inline-composer__error" role="alert">${escapeHtml(state.composer.error)}</p>`
    : '';
  composer.hidden = false;
  composer.innerHTML = `
    <div class="inline-composer__head">
      <span class="inline-composer__title"><i aria-hidden="true"></i>批注 · ${escapeHtml(target.label)}</span>
      <span class="inline-composer__esc">Esc 取消</span>
    </div>
    <label class="inline-composer__label" for="composerText">写下这个元素的问题，编号会自动带入会话</label>
    <textarea id="composerText" placeholder="${escapeHtml(target.placeholder)}" aria-describedby="composerHint">${escapeHtml(state.composer.text)}</textarea>
    ${error}
    <div class="inline-composer__chips" aria-label="常用说法">
      ${target.quick.map((quick) => `<button type="button" class="chip" data-quick-text="${escapeHtml(quick)}">${escapeHtml(quick)}</button>`).join('')}
    </div>
    <div class="inline-composer__actions">
      <span class="inline-composer__shortcut" id="composerHint">⌘/Ctrl + Enter</span>
      <button type="button" class="btn btn--quiet" data-action="cancel-composer">取消</button>
      <button type="button" class="btn btn--primary" data-action="add-note">标记并继续</button>
    </div>`;
  requestAnimationFrame(positionComposer);
}

function positionComposer() {
  const composer = byId('composer');
  if (!composer || composer.hidden || !state.composer) return;
  const target = getTarget(state.composer.targetId);
  if (!target) return;
  const content = byId('docContent');
  const contentRect = content.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const width = composer.offsetWidth;
  const height = composer.offsetHeight;
  const left = Math.max(10, Math.min(targetRect.left - contentRect.left, contentRect.width - width - 10));
  const gap = 10;
  const below = targetRect.bottom - contentRect.top + gap;
  const above = targetRect.top - contentRect.top - height - gap;
  const useAbove = above >= 6 && below + height > content.scrollHeight - 8;
  const top = useAbove ? above : below;
  composer.style.left = `${Math.round(left)}px`;
  composer.style.top = `${Math.round(top)}px`;
  composer.dataset.placement = useAbove ? 'above' : 'below';
  composer.style.setProperty('--arrow-left', `${Math.max(18, Math.min(width - 26, targetRect.left - contentRect.left - left + 16))}px`);
}

function openComposer(targetId) {
  if (!TARGETS[targetId]) return;
  if (state.composer) {
    state.composer.targetId = targetId;
    state.composer.error = '';
  } else {
    state.composer = { targetId, text: '', error: '' };
  }
  state.selectedId = null;
  renderAll({ stick: false });
  requestAnimationFrame(() => {
    const textarea = byId('composerText');
    if (textarea) {
      textarea.focus({ preventScroll: true });
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
      positionComposer();
    }
  });
}

function closeComposer({ focusTarget = false } = {}) {
  const previousTarget = state.composer?.targetId;
  state.composer = null;
  renderAll({ stick: false });
  if (focusTarget && previousTarget) getTarget(previousTarget)?.focus({ preventScroll: true });
}

function addCurrentNote() {
  if (!state.composer) return;
  const comment = state.composer.text.trim();
  if (!comment) {
    state.composer.error = '先写一句具体的问题，再标记。';
    renderComposer();
    requestAnimationFrame(() => byId('composerText')?.focus({ preventScroll: true }));
    return;
  }
  const targetId = state.composer.targetId;
  const number = state.nextNumber;
  state.nextNumber += 1;
  const note = {
    id: `n-${state.generation}-${number}`,
    number,
    targetId,
    label: TARGETS[targetId].label,
    comment,
    included: true,
    status: 'draft',
    reply: null,
  };
  state.notes.push(note);
  state.composer = null;
  state.selectedId = note.id;
  state.scene = '';
  renderAll({ stick: true });
  const card = $('.batch-card');
  if (card) {
    card.classList.add('is-arrived');
    window.setTimeout(() => card.classList.remove('is-arrived'), 650);
  }
  announce(`批注 ${note.number} 已加入待发送批次，共 ${state.notes.filter((item) => noteStatus(item) === 'draft').length} 条草稿`);
  requestAnimationFrame(() => {
    layerNoteFocus(note.id);
  });
  void targetId;
}

function layerNoteFocus(noteId) {
  const pin = $(`.pin[data-note-id="${noteId}"]`);
  if (pin) pin.focus({ preventScroll: true });
}

/* ── 渲染：审阅窗批注栏 ────────────────────────────────── */
function renderNotes() {
  const notes = [...state.notes].sort((a, b) => a.number - b.number);
  const list = byId('notesList');
  const counts = { draft: 0, excluded: 0, sent: 0, waiting: 0, resolved: 0 };
  for (const note of notes) counts[noteStatus(note)] += 1;

  byId('railTotal').textContent = `${notes.length} 条`;
  const summaryParts = [];
  if (counts.draft) summaryParts.push(['draft', `待发送 ${counts.draft}`]);
  if (counts.excluded) summaryParts.push(['excluded', `未纳入 ${counts.excluded}`]);
  if (counts.sent) summaryParts.push(['sent', `AI 处理中 ${counts.sent}`]);
  if (counts.waiting) summaryParts.push(['waiting', `待你确认 ${counts.waiting}`]);
  if (counts.resolved) summaryParts.push(['resolved', `已解决 ${counts.resolved}`]);
  byId('railSummary').innerHTML = summaryParts
    .map(([status, text]) => `<span class="summary-chip" data-status="${status}"><i aria-hidden="true"></i>${text}</span>`)
    .join('');
  byId('railSummary').hidden = summaryParts.length === 0;

  if (!notes.length) {
    list.innerHTML = `
      <div class="rail-empty">
        <span class="rail-empty__glyph" aria-hidden="true">＋</span>
        <strong>还没有批注</strong>
        <p>点左边页面的任一高亮元素，就能在原位写下它的问题。写完一条，可以直接接着标下一处。</p>
      </div>`;
    return;
  }

  list.innerHTML = notes.map((note) => {
    const status = noteStatus(note);
    const selected = note.id === state.selectedId;
    const actions = [];
    actions.push(`<button type="button" class="btn btn--link btn--small" data-action="locate" data-note-id="${note.id}">定位</button>`);
    if (status === 'draft' || status === 'excluded') {
      actions.push(`<button type="button" class="btn btn--link btn--small" data-action="edit-note" data-note-id="${note.id}">编辑</button>`);
      actions.push(`<button type="button" class="btn btn--link btn--small" data-action="delete-note" data-note-id="${note.id}">删除</button>`);
    } else if (status === 'waiting') {
      actions.push('<span class="spacer"></span>');
      actions.push(`<button type="button" class="btn btn--teal btn--small" data-action="resolve-note" data-note-id="${note.id}">确认解决</button>`);
    } else if (status === 'resolved') {
      actions.push('<span class="spacer"></span>');
      actions.push(`<button type="button" class="btn btn--quiet btn--small" data-action="reopen-note" data-note-id="${note.id}">重新打开</button>`);
    }

    let replyBlock = '';
    if (note.status === 'waiting' && note.reply) {
      replyBlock = `<p class="note-card__reply"><strong>AI</strong> ${escapeHtml(trimTo(note.reply, 70))}</p>`;
    }

    return `
      <article class="note-card${selected ? ' is-selected' : ''}" data-note-id="${note.id}" data-status="${status}" aria-label="批注 ${note.number}：${escapeHtml(note.label)}，${statusLabel(note)}">
        <header class="note-card__head">
          <span class="note-number">${note.number}</span>
          <span class="note-card__anchor">${escapeHtml(note.label)}</span>
          <span class="status-pill" data-status="${status}">${statusLabel(note)}</span>
        </header>
        <p class="note-card__comment">${textHtml(note.comment)}</p>
        ${replyBlock}
        <div class="note-card__actions">${actions.join('')}</div>
      </article>`;
  }).join('');
}

/* ── 渲染：DSH 会话与批次气泡 ───────────────────────────── */
function renderChat({ stick = false } = {}) {
  const transcript = byId('chatTranscript');
  const baseMessages = `
    <article class="message message--user">
      <div class="message__meta"><span>你</span><span>· 刚刚</span></div>
      <div class="message-bubble"><p>先帮我看看社区花园开放日这个页面，重点看首屏、报名入口和关键数字。</p></div>
    </article>
    <article class="message message--ai">
      <div class="message__meta"><span class="ai-mark">AI</span><strong>DeepSeek</strong><span>· 当前会话</span></div>
      <div class="message-bubble"><p>第 4 版已准备好。你可以在左侧案台直接点选元素，把问题写下来；我会按编号逐条回应这一批批注。</p></div>
    </article>`;

  const batchMessages = state.batches.map((batch) => {
    const sentItems = batch.items.map((item) => `
      <li class="sent-item" data-sent-item data-note-id="${item.noteId}">
        <span class="item-number">${item.number}</span>
        <div class="sent-item__body">
          <span class="sent-item__label">${escapeHtml(item.label)}</span>
          <p class="sent-item__text">${textHtml(item.comment)}</p>
        </div>
      </li>`).join('');
    const sent = `
      <article class="message message--user message--batch" data-batch-id="${batch.id}">
        <div class="message__meta"><span>你</span><span>已发送</span><span>${batch.items.length} 条批注</span></div>
        <div class="sent-card">
          <div class="sent-card__head">
            <span class="card-eyebrow"><i aria-hidden="true"></i>已发送批次</span>
            <span class="status-pill" data-status="sent">已锁定</span>
          </div>
          <ol class="sent-list">${sentItems}</ol>
        </div>
      </article>`;

    if (!batch.replyReady) {
      return `${sent}
        <div class="message message--ai">
          <div class="ai-working"><span class="thinking-dots" aria-hidden="true"><i></i><i></i><i></i></span>AI 正在按批注逐条处理…</div>
        </div>`;
    }

    const currentNotes = batch.items.map((item) => getNote(item.noteId)).filter(Boolean);
    const waitingCount = currentNotes.filter((note) => note.status === 'waiting').length;
    const resolvedCount = currentNotes.filter((note) => note.status === 'resolved').length;
    let summary = `已逐条回应 ${batch.items.length} 条批注。请对照画布上的修改，确认是否解决。`;
    if (resolvedCount === batch.items.length) {
      summary = `这 ${batch.items.length} 条批注都已由你确认解决。`;
    } else if (resolvedCount > 0) {
      summary = `已逐条回应 ${batch.items.length} 条批注：${resolvedCount} 条已确认，${waitingCount} 条还待你确认。`;
    }

    const replyItems = batch.items.map((item) => {
      const current = getNote(item.noteId);
      const status = current?.status === 'resolved' ? 'resolved' : 'waiting';
      return `
        <li class="reply-item" data-reply-item data-note-id="${item.noteId}" data-status="${status}">
          <div class="reply-item__head">
            <span class="item-number">${item.number}</span>
            <strong>${escapeHtml(item.label)}</strong>
            <span class="status-pill" data-status="${status}">${status === 'resolved' ? '已确认解决' : '待你确认'}</span>
          </div>
          <p>${textHtml(item.reply)}</p>
          <div class="reply-item__actions">
            <button type="button" class="btn btn--link locate" data-action="locate" data-note-id="${item.noteId}">定位画布</button>
            ${status === 'resolved'
              ? `<button type="button" class="btn btn--quiet" data-action="reopen-note" data-note-id="${item.noteId}">重新打开</button>`
              : `<button type="button" class="btn btn--teal" data-action="resolve-note" data-note-id="${item.noteId}">确认解决</button>`}
          </div>
        </li>`;
    }).join('');

    return `${sent}
      <article class="message message--ai message--reply" data-reply-message="${batch.id}">
        <div class="message__meta"><span class="ai-mark">AI</span><strong>DeepSeek</strong><span>· 逐条回应</span></div>
        <div class="reply-card">
          <div class="reply-card__head">
            <span class="card-eyebrow"><i aria-hidden="true"></i>逐条回应</span>
            <span class="status-pill" data-status="${waitingCount ? 'waiting' : 'resolved'}">${waitingCount ? `${waitingCount} 条待确认` : '全部确认'}</span>
          </div>
          <p class="reply-summary">${summary}</p>
          <ol class="reply-list">${replyItems}</ol>
        </div>
      </article>`;
  }).join('');

  transcript.innerHTML = baseMessages + batchMessages;

  if (stick) {
    requestAnimationFrame(() => {
      const scroll = byId('chatScroll');
      scroll.scrollTop = scroll.scrollHeight;
    });
  }
}

function renderBatch({ stick = false } = {}) {
  const host = byId('batchHost');
  const drafts = state.notes
    .filter((note) => note.status === 'draft')
    .sort((a, b) => a.number - b.number);
  const included = drafts.filter((note) => note.included);
  const excluded = drafts.filter((note) => !note.included);
  const inFlight = state.batches.some((batch) => !batch.replyReady);

  if (!drafts.length) {
    let title = '批注会在这里汇成一批';
    let body = '在左侧点选元素、写下问题；每条批注都会自动进入这里。你决定改到满意，再一次提交。';
    if (inFlight) {
      title = '已提交，等 AI 回应';
      body = 'AI 会按编号逐条回应；你也可以继续在左侧标记下一处，新批注会汇成下一批。';
    } else if (state.batches.length) {
      title = '要追加吗？继续在左侧标记';
      body = '逐条回应在上方；新批注会自动汇入下一批，改好后再提交。';
    }
    host.innerHTML = `
      <div class="batch-empty">
        <span class="batch-empty__glyph" aria-hidden="true">＋</span>
        <div><strong>${title}</strong><p>${body}</p></div>
      </div>`;
    return;
  }

  const editing = state.editingId;
  const items = drafts.map((note) => {
    const isIncluded = note.included;
    const isEditing = editing === note.id;
    const editBody = isEditing
      ? `<div class="batch-edit">
          <label class="sr-only" for="batchEditText">修改批注 ${note.number} 的内容</label>
          <textarea id="batchEditText" placeholder="把问题写得更具体些…">${escapeHtml(state.editingText)}</textarea>
          ${state.editingError ? `<p class="inline-composer__error" role="alert">${escapeHtml(state.editingError)}</p>` : ''}
          <div class="batch-edit__actions">
            <button type="button" class="btn btn--quiet" data-action="cancel-edit">取消</button>
            <button type="button" class="btn btn--primary" data-action="save-edit">保存修改</button>
          </div>
        </div>`
      : `<p class="batch-item__text">${textHtml(note.comment)}</p>
         <div class="batch-item__actions">
           <button type="button" class="btn btn--link" data-action="edit-note" data-note-id="${note.id}">编辑</button>
           <button type="button" class="btn btn--link" data-action="delete-note" data-note-id="${note.id}">删除</button>
         </div>`;

    return `
      <li class="batch-item${isIncluded ? '' : ' is-excluded'}" data-note-id="${note.id}">
        <input type="checkbox" class="include-check" id="include-${note.id}" data-note-id="${note.id}" ${isIncluded ? 'checked' : ''} aria-label="将批注 ${note.number} 纳入本次提交">
        <span class="item-number">${note.number}</span>
        <div class="batch-item__body">
          <div class="batch-item__top">
            <label class="batch-item__label" for="include-${note.id}">${escapeHtml(note.label)}</label>
            <span class="batch-item__state">${isIncluded ? '纳入本次' : '不提交'}</span>
          </div>
          ${editBody}
        </div>
      </li>`;
  }).join('');

  const countText = included.length
    ? `<strong>${included.length}</strong> 条将提交${excluded.length ? ` · ${excluded.length} 条未纳入` : ''}`
    : `还没有勾选 · ${excluded.length} 条未纳入`;
  const disabled = included.length === 0 || inFlight || Boolean(editing);
  const submitText = inFlight ? 'AI 正在处理…' : (included.length ? `提交给 AI · ${included.length}` : '提交给 AI');

  host.innerHTML = `
    <section class="batch-card" aria-label="待发送的评审批次">
      <div class="batch-card__head">
        <div class="batch-title-wrap">
          <span class="batch-title">评审批次</span>
          <span class="batch-version">第 4 版 · ${drafts.length} 条草稿</span>
        </div>
        <span class="status-pill" data-status="draft">待发送</span>
      </div>
      <p class="batch-help">自动汇入 · 发送前可改 · 提交后保留当时的原样</p>
      <ol class="batch-list">${items}</ol>
      <div class="batch-card__foot">
        <span class="batch-count">${countText}</span>
        <button type="button" class="btn btn--primary" id="submitBatch" data-action="submit-batch" ${disabled ? 'disabled' : ''}>${submitText}</button>
      </div>
    </section>`;

  if (state.editingId) {
    requestAnimationFrame(() => {
      const textarea = byId('batchEditText');
      if (textarea) {
        textarea.focus({ preventScroll: true });
        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
      }
    });
  }
}

function renderSceneButtons() {
  for (const button of $$('[data-scene-btn]')) {
    const active = button.dataset.sceneBtn === state.scene;
    button.setAttribute('aria-pressed', String(active));
  }
}

function renderAll({ stick = false } = {}) {
  renderPins();
  renderComposer();
  renderNotes();
  renderChat({ stick });
  renderBatch({ stick });
  renderSceneButtons();
  requestAnimationFrame(() => {
    positionPins();
    positionComposer();
  });
}

/* ── 状态迁移 ──────────────────────────────────────────── */
function saveEdit() {
  if (!state.editingId) return;
  const note = getNote(state.editingId);
  if (!note) return;
  const comment = state.editingText.trim();
  if (!comment) {
    state.editingError = '批注不能为空，写一句具体的问题。';
    renderBatch({ stick: false });
    requestAnimationFrame(() => byId('batchEditText')?.focus({ preventScroll: true }));
    return;
  }
  note.comment = comment;
  state.editingId = null;
  state.editingText = '';
  state.editingError = '';
  state.scene = '';
  renderAll({ stick: false });
  announce(`批注 ${note.number} 已修改，画布与会话批次保持一致`);
}

function cancelEdit() {
  state.editingId = null;
  state.editingText = '';
  state.editingError = '';
  renderAll({ stick: false });
}

function deleteNote(noteId) {
  const note = getNote(noteId);
  if (!note || note.status !== 'draft') return;
  state.notes = state.notes.filter((item) => item.id !== noteId);
  if (state.selectedId === noteId) state.selectedId = null;
  if (state.editingId === noteId) {
    state.editingId = null;
    state.editingText = '';
    state.editingError = '';
  }
  state.scene = '';
  renderAll({ stick: false });
  announce(`批注 ${note.number} 已删除`);
}

function locateNote(noteId) {
  const note = getNote(noteId);
  if (!note) return;
  state.selectedId = noteId;
  renderAll({ stick: false });
  requestAnimationFrame(() => revealTarget(note.targetId));
}

function revealTarget(targetId) {
  const target = getTarget(targetId);
  const scroll = byId('docScroll');
  if (!target || !scroll) return;
  const targetRect = target.getBoundingClientRect();
  const scrollRect = scroll.getBoundingClientRect();
  if (targetRect.top < scrollRect.top + 18 || targetRect.bottom > scrollRect.bottom - 18) {
    scroll.scrollTop += targetRect.top - scrollRect.top - 90;
  }
  target.focus({ preventScroll: true });
}

function resolveNote(noteId) {
  const note = getNote(noteId);
  if (!note || (note.status !== 'waiting' && note.status !== 'sent')) return;
  state.scene = '';
  note.status = 'resolved';
  renderAll({ stick: false });
  announce(`批注 ${note.number} 已确认解决`);
}

function reopenNote(noteId) {
  const note = getNote(noteId);
  if (!note || note.status !== 'resolved') return;
  state.scene = '';
  note.status = 'waiting';
  renderAll({ stick: false });
  announce(`批注 ${note.number} 已重新打开，回到待你确认`);
}

function submitBatch() {
  if (state.editingId || state.batches.some((batch) => !batch.replyReady)) return;
  const included = state.notes
    .filter((note) => note.status === 'draft' && note.included)
    .sort((a, b) => a.number - b.number);
  if (!included.length) return;

  state.scene = '';
  const batch = makeBatch(included, false);
  state.batches.push(batch);
  for (const note of included) note.status = 'sent';
  renderAll({ stick: true });
  announce(`已提交 ${included.length} 条批注，等待 AI 回应`);

  const generation = state.generation;
  window.setTimeout(() => {
    if (state.generation !== generation) return;
    const current = state.batches.find((item) => item.id === batch.id);
    if (!current) return;
    current.replyReady = true;
    for (const item of current.items) {
      const note = getNote(item.noteId);
      if (note && note.status === 'sent') {
        note.status = 'waiting';
        note.reply = item.reply;
      }
    }
    renderAll({ stick: true });
    announce('AI 已逐条回复，请对照画布确认是否解决');
  }, 1050);
}

function handleAction(action, element) {
  const noteId = element.dataset.noteId;
  switch (action) {
    case 'cancel-composer':
      closeComposer({ focusTarget: true });
      break;
    case 'add-note':
      addCurrentNote();
      break;
    case 'select-note':
      if (noteId) locateNote(noteId);
      break;
    case 'locate':
      if (noteId) locateNote(noteId);
      break;
    case 'edit-note': {
      const note = getNote(noteId);
      if (!note || note.status !== 'draft') break;
      state.editingId = note.id;
      state.editingText = note.comment;
      state.editingError = '';
      state.selectedId = note.id;
      state.scene = '';
      renderAll({ stick: false });
      requestAnimationFrame(() => byId('batchHost')?.scrollIntoView({ block: 'nearest' }));
      break;
    }
    case 'save-edit':
      saveEdit();
      break;
    case 'cancel-edit':
      cancelEdit();
      break;
    case 'delete-note':
      deleteNote(noteId);
      break;
    case 'resolve-note':
      resolveNote(noteId);
      break;
    case 'reopen-note':
      reopenNote(noteId);
      break;
    case 'submit-batch':
      submitBatch();
      break;
    default:
      break;
  }
}

/* ── 事件 ──────────────────────────────────────────────── */
document.addEventListener('click', (event) => {
  const sceneButton = event.target.closest('[data-scene-btn]');
  if (sceneButton) {
    applyScene(sceneButton.dataset.sceneBtn);
    return;
  }

  const actionElement = event.target.closest('[data-action]');
  if (actionElement) {
    handleAction(actionElement.dataset.action, actionElement);
    return;
  }

  const quick = event.target.closest('[data-quick-text]');
  if (quick && state.composer) {
    state.composer.text = quick.dataset.quickText;
    state.composer.error = '';
    renderComposer();
    requestAnimationFrame(() => {
      const textarea = byId('composerText');
      if (textarea) {
        textarea.focus({ preventScroll: true });
        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
      }
    });
    return;
  }

  const target = event.target.closest('[data-mark-target]');
  if (target) {
    openComposer(target.dataset.markTarget);
  }
});

document.addEventListener('keydown', (event) => {
  const target = event.target.closest?.('[data-mark-target]');
  if (target && target.tagName !== 'BUTTON' && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault();
    openComposer(target.dataset.markTarget);
    return;
  }

  if (event.key === 'Escape') {
    if (state.composer) {
      event.preventDefault();
      closeComposer({ focusTarget: true });
    } else if (state.editingId) {
      event.preventDefault();
      cancelEdit();
      announce('已取消修改');
    }
    return;
  }

  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    if (state.composer && event.target.id === 'composerText') {
      event.preventDefault();
      addCurrentNote();
    } else if (state.editingId && event.target.id === 'batchEditText') {
      event.preventDefault();
      saveEdit();
    }
  }
});

document.addEventListener('input', (event) => {
  if (event.target.id === 'composerText' && state.composer) {
    state.composer.text = event.target.value;
    if (state.composer.error) {
      state.composer.error = '';
      const errorNode = $('.inline-composer__error', byId('composer'));
      if (errorNode) errorNode.remove();
    }
  } else if (event.target.id === 'batchEditText') {
    state.editingText = event.target.value;
    if (state.editingError) {
      state.editingError = '';
      const errorNode = $('.inline-composer__error', byId('batchHost'));
      if (errorNode) errorNode.remove();
    }
  }
});

document.addEventListener('change', (event) => {
  const checkbox = event.target.closest?.('.include-check');
  if (!checkbox) return;
  const note = getNote(checkbox.dataset.noteId);
  if (!note || note.status !== 'draft') return;
  note.included = checkbox.checked;
  state.scene = '';
  renderAll({ stick: false });
  requestAnimationFrame(() => {
    const replacement = byId(`include-${note.id}`);
    if (replacement) replacement.focus({ preventScroll: true });
  });
  announce(checkbox.checked
    ? `批注 ${note.number} 已纳入本次提交`
    : `批注 ${note.number} 不纳入本次提交，仍保留在案台`);
});

let resizeFrame = 0;
window.addEventListener('resize', () => {
  cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(() => {
    positionPins();
    positionComposer();
  });
});

/* 字体就绪后，成果元素的尺寸可能变化，重算一次标记位置。 */
if (document.fonts?.ready) {
  document.fonts.ready.then(() => {
    positionPins();
    positionComposer();
  });
}

applyScene('batch');
