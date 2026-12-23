/* M5b 仅案台单窗原型
   本轮只保留案台：原位批注、批注栏内联编辑、编号与元素双向定位、
   同元素多条批注，以及待确认/已解决的重开。没有主窗、批次或提交。 */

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

/* 待确认场景的预设回应只用于展示状态，本轮不连接模型、不生成回应。 */
const DEMO_REPLIES = {
  headline: '已把主标题的字号和字重再提一档，副标题降为说明文字；层级现在一眼可分。',
  lead: '已压成两句，并把活动时间挪到首行；手机首屏可以直接读到。',
  cta: '已换成深色实底按钮、米白字，并保留了 44px 的点击高度。',
  metric: '核对后：24 组是开放日体验位，20 组是长期种植位。已把文案改为「24 组开放日体验位」，请确认这个口径。',
  schedule: '已调整时间与活动名的顺序，并补上每项结束时间。',
};

const SCENE_NAMES = ['mark', 'annotate', 'edit', 'stack', 'review'];
const SCENE_LABELS = {
  mark: '原位批注',
  annotate: '连续标记',
  edit: '栏内编辑',
  stack: '同处多条',
  review: '待确认与重开',
};
const STATUS_LABEL = { draft: '待发送', waiting: '待你确认', resolved: '已解决' };
const SUMMARY_LABEL = { draft: '待发送', waiting: '待确认', resolved: '已解决' };
const STACK_STEP = 30;
const STACK_COLUMNS = 3;

const state = {
  generation: 0,
  scene: 'annotate',
  nextNumber: 1,
  notes: [],
  composer: null,
  editingId: null,
  editingText: '',
  editingError: '',
  selectedId: null,
};

let announceTimer = 0;

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const byId = (id) => document.getElementById(id);
const getTarget = (targetId) => document.querySelector(`[data-mark-target="${targetId}"]`);
const getNote = (noteId) => state.notes.find((note) => note.id === noteId);
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));
const textHtml = (value) => escapeHtml(value).replace(/\r?\n/g, '<br>');

function statusLabel(note) {
  return STATUS_LABEL[note.status] || STATUS_LABEL.draft;
}

function announce(message) {
  const region = byId('liveRegion');
  if (!region) return;
  window.clearTimeout(announceTimer);
  region.textContent = '';
  announceTimer = window.setTimeout(() => { region.textContent = message; }, 20);
}

function sortedNotes() {
  return [...state.notes].sort((a, b) => a.number - b.number);
}

function addNote(targetId, comment = SEED[targetId], status = 'draft') {
  const number = state.nextNumber;
  state.nextNumber += 1;
  const note = {
    id: `n-${state.generation}-${number}`,
    number,
    targetId,
    label: TARGETS[targetId].label,
    comment,
    status,
    reply: status === 'draft' ? null : DEMO_REPLIES[targetId] || null,
  };
  state.notes.push(note);
  return note;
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
}

function applyScene(name) {
  if (!SCENE_NAMES.includes(name)) return;
  resetForScene(name);

  if (name === 'mark') {
    state.composer = { targetId: 'headline', text: SEED.headline, error: '' };
  } else if (name === 'edit') {
    const seeded = ['headline', 'lead', 'cta', 'metric'].map((targetId) => addNote(targetId));
    state.editingId = seeded[1].id;
    state.editingText = seeded[1].comment;
    state.selectedId = seeded[1].id;
  } else if (name === 'stack') {
    [
      '首段三行太长，手机首屏看不到活动时间。',
      '活动时间夹在第二句，扫读时容易漏掉。',
      '“带上孩子”后面没有说适合几岁，家长不好判断。',
      '“第一颗种子”很动人，但和报名有什么关系？',
    ].forEach((comment) => addNote('lead', comment));
    addNote('cta', SEED.cta);
    addNote('schedule', SEED.schedule);
  } else if (name === 'review') {
    const seeded = ['headline', 'lead', 'cta', 'metric'].map((targetId) => addNote(targetId));
    for (const note of seeded) {
      note.status = ['headline', 'metric'].includes(note.targetId) ? 'resolved' : 'waiting';
      note.reply = DEMO_REPLIES[note.targetId];
    }
  } else {
    ['headline', 'lead', 'cta', 'metric'].forEach((targetId) => addNote(targetId));
  }

  byId('docScroll').scrollTop = 0;
  byId('notesList').scrollTop = 0;
  renderAll();
  announce(`已切换到导览状态：${SCENE_LABELS[name]}`);

  if (name === 'mark') {
    requestAnimationFrame(() => focusComposer());
  } else if (name === 'edit') {
    requestAnimationFrame(() => focusEditor());
  }
}

/* ── 焦点与滚动：所有动作都以「改动后焦点仍有着落」为准 ─── */

function bringCardIntoRail(noteId) {
  const list = byId('notesList');
  const card = list ? $(`[data-note-id="${noteId}"]`, list) : null;
  if (!list || !card) return null;
  const listRect = list.getBoundingClientRect();
  const cardRect = card.getBoundingClientRect();
  const padding = 4;
  if (cardRect.top < listRect.top + padding) {
    list.scrollTop -= listRect.top + padding - cardRect.top;
  } else if (cardRect.bottom > listRect.bottom - padding) {
    list.scrollTop += cardRect.bottom - listRect.bottom + padding;
  }
  return card;
}

function focusNoteCard(noteId, { showOnPage = true } = {}) {
  const card = bringCardIntoRail(noteId);
  if (!card) return;
  card.focus({ preventScroll: true });
  if (showOnPage) {
    const rect = card.getBoundingClientRect();
    if (rect.top < 8 || rect.bottom > innerHeight - 8) {
      card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }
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
  if (state.editingId) bringCardIntoRail(state.editingId);
  textarea.focus({ preventScroll: true });
  textarea.setSelectionRange(textarea.value.length, textarea.value.length);
}

/* 将目标滚进成果阅读区；窄屏上下堆叠时，也把页面带回成果处。 */
function revealTarget(targetId) {
  const target = getTarget(targetId);
  const scroll = byId('docScroll');
  if (!target || !scroll) return;
  const before = target.getBoundingClientRect();
  const scrollRect = scroll.getBoundingClientRect();
  const padding = 18;
  if (before.top < scrollRect.top + padding || before.bottom > scrollRect.bottom - padding) {
    const desiredOffset = Math.max(padding, (scroll.clientHeight - before.height) / 2);
    const delta = before.top - scrollRect.top - desiredOffset;
    scroll.scrollTop = Math.max(0, Math.min(scroll.scrollHeight - scroll.clientHeight, scroll.scrollTop + delta));
  }
  target.focus({ preventScroll: true });
  const after = target.getBoundingClientRect();
  if (after.top < 8 || after.bottom > innerHeight - 8) {
    target.scrollIntoView({ block: 'center', inline: 'nearest' });
  }
}

/* ── 渲染：成果上的编号页签 ───────────────────────────── */

function renderPins() {
  const layer = byId('pinsLayer');
  layer.innerHTML = sortedNotes().map((note) => {
    const selected = note.id === state.selectedId;
    return `<button type="button" class="pin${selected ? ' is-selected' : ''}" data-action="select-note" data-note-id="${note.id}" data-target-id="${note.targetId}" data-status="${note.status}" aria-pressed="${selected}" aria-label="批注 ${note.number}，${escapeHtml(note.label)}，${statusLabel(note)}。点击在批注栏查看"><span>${note.number}</span></button>`;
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
  positionPins();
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
    pin.dataset.stackIndex = String(index);
    const x = targetRect.right - contentRect.left - 3 - (index % STACK_COLUMNS) * STACK_STEP;
    const y = targetRect.top - contentRect.top + 1 + Math.floor(index / STACK_COLUMNS) * STACK_STEP;
    pin.style.left = `${Math.round(x)}px`;
    pin.style.top = `${Math.round(y)}px`;
  }
}

/* ── 渲染：原位批注气泡（沿用 M5，文案只面向案台） ────── */

function renderComposer() {
  const composer = byId('composer');
  if (!state.composer) {
    composer.hidden = true;
    composer.innerHTML = '';
    return;
  }
  const target = TARGETS[state.composer.targetId] || { label: '元素', placeholder: '', quick: [] };
  const hasError = Boolean(state.composer.error);
  const error = hasError
    ? `<p class="inline-composer__error" id="composerError" role="alert">${escapeHtml(state.composer.error)}</p>`
    : '';
  composer.hidden = false;
  composer.innerHTML = `
    <div class="inline-composer__head">
      <span class="inline-composer__title"><i aria-hidden="true"></i>批注 · ${escapeHtml(target.label)}</span>
      <span class="inline-composer__esc">Esc 取消</span>
    </div>
    <label class="inline-composer__label" for="composerText">写下这个元素的问题，保存后会加入右侧批注栏</label>
    <textarea id="composerText" placeholder="${escapeHtml(target.placeholder)}" aria-describedby="composerHint${hasError ? ' composerError' : ''}"${hasError ? ' aria-invalid="true"' : ''}>${escapeHtml(state.composer.text)}</textarea>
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
  if (state.editingId) {
    const editing = getNote(state.editingId);
    announce(`先保存或取消批注 ${editing.number} 的修改，再标记新问题`);
    focusEditor();
    return;
  }
  if (state.composer) {
    state.composer.targetId = targetId;
    state.composer.error = '';
  } else {
    state.composer = { targetId, text: '', error: '' };
  }
  state.selectedId = null;
  state.scene = '';
  renderAll();
  requestAnimationFrame(() => focusComposer());
}

function closeComposer({ focusTarget = false } = {}) {
  const previousTarget = state.composer?.targetId;
  state.composer = null;
  state.scene = '';
  renderAll();
  if (focusTarget && previousTarget) getTarget(previousTarget)?.focus({ preventScroll: true });
}

function addCurrentNote() {
  if (!state.composer) return;
  const comment = state.composer.text.trim();
  if (!comment) {
    state.composer.error = '先写一句具体的问题，再标记。';
    renderComposer();
    requestAnimationFrame(() => focusComposer());
    announce('批注还是空的，请先写一句具体的问题');
    return;
  }
  const targetId = state.composer.targetId;
  const note = addNote(targetId, comment);
  state.composer = null;
  state.selectedId = note.id;
  state.scene = '';
  renderAll();
  requestAnimationFrame(() => {
    bringCardIntoRail(note.id);
    const pin = $(`.pin[data-note-id="${note.id}"]`);
    if (pin) pin.focus({ preventScroll: true });
  });
  announce(`批注 ${note.number} 已加入批注栏，待发送`);
}

/* ── 渲染：批注栏与内联编辑 ─────────────────────────────── */

function editorHtml(note) {
  const hasError = Boolean(state.editingError);
  const error = hasError
    ? `<p class="note-edit__error" id="noteEditError" role="alert">${escapeHtml(state.editingError)}</p>`
    : '';
  return `
    <div class="note-edit">
      <label class="note-edit__label" for="noteEditText">修改批注 ${note.number}</label>
      <textarea id="noteEditText" rows="3" placeholder="${escapeHtml(TARGETS[note.targetId].placeholder)}" aria-describedby="noteEditHint${hasError ? ' noteEditError' : ''}"${hasError ? ' aria-invalid="true"' : ''}>${escapeHtml(state.editingText)}</textarea>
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
    actions.push('<span class="spacer"></span>');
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

function renderNotes(previousListScroll = 0) {
  const notes = sortedNotes();
  const counts = { draft: 0, waiting: 0, resolved: 0 };
  for (const note of notes) counts[note.status] += 1;

  byId('railTotal').textContent = `${notes.length} 条`;
  byId('railSummary').innerHTML = notes.length
    ? Object.entries(counts)
      .filter(([, count]) => count > 0)
      .map(([status, count]) => `<span class="summary-chip" data-status="${status}"><i aria-hidden="true"></i>${SUMMARY_LABEL[status]} ${count}</span>`)
      .join('')
    : '';

  const list = byId('notesList');
  if (!notes.length) {
    list.innerHTML = '<li class="rail-empty" tabindex="-1"><span class="rail-empty__glyph" aria-hidden="true">＋</span><strong>这版还没有批注</strong><p>点左侧成果里带虚线的元素，写下第一条。</p></li>';
    list.scrollTop = 0;
    return;
  }

  list.innerHTML = notes.map((note) => {
    const selected = note.id === state.selectedId;
    const editing = note.id === state.editingId;
    const reply = note.status !== 'draft' && note.reply
      ? `<div class="note-card__reply"><strong>演示回应 · </strong>${textHtml(note.reply)}</div>`
      : '';
    const body = editing
      ? editorHtml(note)
      : `<p class="note-card__comment">${textHtml(note.comment)}</p>
         ${reply}
         ${actionsHtml(note)}`;
    return `<li class="note-card${selected ? ' is-selected' : ''}${editing ? ' is-editing' : ''}" data-note-id="${note.id}" data-status="${note.status}"${selected ? ' aria-current="true"' : ''} tabindex="-1">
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

function renderAll() {
  const railScroll = byId('notesList').scrollTop;
  renderPins();
  renderNotes(railScroll);
  renderComposer();
  document.body.dataset.scene = state.scene || 'free';

  $$('[data-scene-btn]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.sceneBtn === state.scene));
  });
}

/* ── 案台内动作 ───────────────────────────────────────── */

function selectPin(noteId) {
  const note = getNote(noteId);
  if (!note) return;
  state.selectedId = noteId;
  state.scene = '';
  renderAll();
  requestAnimationFrame(() => {
    focusNoteCard(noteId);
    announce(`已选中批注 ${note.number}，批注栏已定位到对应卡片`);
  });
}

function locateNote(noteId) {
  const note = getNote(noteId);
  if (!note) return;
  state.selectedId = noteId;
  state.scene = '';
  renderAll();
  requestAnimationFrame(() => {
    revealTarget(note.targetId);
    announce(`已定位批注 ${note.number}：${note.label}`);
  });
}

function startEdit(noteId) {
  const note = getNote(noteId);
  if (!note || note.status !== 'draft') return;
  if (state.composer) {
    announce('先完成或取消正在写的批注，再修改已有批注');
    focusComposer();
    return;
  }
  if (state.editingId) {
    if (state.editingId === noteId) {
      focusEditor();
      return;
    }
    state.editingError = '先保存或取消当前修改，再编辑下一条。';
    renderAll();
    requestAnimationFrame(() => focusEditor());
    announce('先保存或取消当前修改，再编辑下一条');
    return;
  }
  state.editingId = note.id;
  state.editingText = note.comment;
  state.editingError = '';
  state.selectedId = note.id;
  state.scene = '';
  renderAll();
  requestAnimationFrame(() => focusEditor());
}

function saveEdit() {
  if (!state.editingId) return;
  const note = getNote(state.editingId);
  if (!note) return;
  const comment = state.editingText.trim();
  if (!comment) {
    state.editingError = '批注不能为空，写一句具体的问题。';
    renderAll();
    requestAnimationFrame(() => focusEditor());
    announce('批注不能为空，还没有保存');
    return;
  }
  note.comment = comment;
  const noteId = note.id;
  const number = note.number;
  state.editingId = null;
  state.editingText = '';
  state.editingError = '';
  state.scene = '';
  renderAll();
  requestAnimationFrame(() => focusNoteCard(noteId));
  announce(`批注 ${number} 已保存修改`);
}

function cancelEdit() {
  if (!state.editingId) return;
  const note = getNote(state.editingId);
  const noteId = state.editingId;
  state.editingId = null;
  state.editingText = '';
  state.editingError = '';
  renderAll();
  requestAnimationFrame(() => focusNoteCard(noteId));
  announce(note ? `已取消批注 ${note.number} 的修改` : '已取消修改');
}

function deleteNote(noteId) {
  const note = getNote(noteId);
  if (!note || note.status !== 'draft') return;
  const ordered = sortedNotes();
  const index = ordered.findIndex((item) => item.id === noteId);
  const remaining = ordered.filter((item) => item.id !== noteId);
  const nearest = remaining[index] || remaining[index - 1] || null;
  const selectedWasDeleted = state.selectedId === noteId;
  const editedWasDeleted = state.editingId === noteId;

  state.notes = state.notes.filter((item) => item.id !== noteId);
  if (editedWasDeleted) {
    state.editingId = null;
    state.editingText = '';
    state.editingError = '';
  }
  if (selectedWasDeleted) state.selectedId = nearest ? nearest.id : null;
  state.scene = '';
  renderAll();

  requestAnimationFrame(() => {
    if (state.editingId) {
      focusEditor();
    } else if (remaining.length) {
      focusNoteCard((state.selectedId || nearest.id));
    } else {
      $('.rail-empty')?.focus({ preventScroll: true });
    }
  });
  announce(`批注 ${note.number} 已删除，还剩 ${remaining.length} 条`);
}

function resolveNote(noteId) {
  const note = getNote(noteId);
  if (!note || note.status !== 'waiting') return;
  state.selectedId = noteId;
  state.scene = '';
  note.status = 'resolved';
  renderAll();
  requestAnimationFrame(() => focusNoteAction(noteId, 'reopen-note'));
  announce(`批注 ${note.number} 已确认解决，可在此卡重新打开`);
}

function reopenNote(noteId) {
  const note = getNote(noteId);
  if (!note || note.status !== 'resolved') return;
  state.selectedId = noteId;
  state.scene = '';
  note.status = 'waiting';
  renderAll();
  requestAnimationFrame(() => focusNoteAction(noteId, 'resolve-note'));
  announce(`批注 ${note.number} 已重新打开，回到待你确认`);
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
      if (noteId) selectPin(noteId);
      break;
    case 'locate':
      if (noteId) locateNote(noteId);
      break;
    case 'edit-note':
      if (noteId) startEdit(noteId);
      break;
    case 'save-edit':
      saveEdit();
      break;
    case 'cancel-edit':
      cancelEdit();
      break;
    case 'delete-note':
      if (noteId) deleteNote(noteId);
      break;
    case 'resolve-note':
      if (noteId) resolveNote(noteId);
      break;
    case 'reopen-note':
      if (noteId) reopenNote(noteId);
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
    requestAnimationFrame(() => focusComposer());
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
    }
    return;
  }

  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    if (event.isComposing) return;
    if (state.composer && event.target.id === 'composerText') {
      event.preventDefault();
      addCurrentNote();
    } else if (state.editingId && event.target.id === 'noteEditText') {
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
      byId('composerError')?.remove();
      event.target.removeAttribute('aria-invalid');
      event.target.setAttribute('aria-describedby', 'composerHint');
      requestAnimationFrame(positionComposer);
    }
  } else if (event.target.id === 'noteEditText') {
    state.editingText = event.target.value;
    if (state.editingError) {
      state.editingError = '';
      byId('noteEditError')?.remove();
      event.target.removeAttribute('aria-invalid');
      event.target.setAttribute('aria-describedby', 'noteEditHint');
    }
  }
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

applyScene('annotate');
