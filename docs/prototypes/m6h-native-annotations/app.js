/* M6h 宿主原生批注体验原型（只读演示，不改生产代码）。
   目标：宿主色板优先；Word 式「高亮—连线—完整批注气泡」；对话只写用户关注的目标与批注。 */

const TARGETS = {
  headline: { quote: '季度增长复盘：把有效的方法留下来' },
  cta: { quote: '查看下季度行动' },
  metric: { quote: '+37%' },
  section: { quote: '增长不是偶然，而是三个动作重复发生。' },
  lede: { quote: '先守住复购，再谈新增渠道。' },
  step1: { quote: '把交付周期从 18 天压到 12 天。' },
  step2: { quote: '把复购拆成可回访的客户名单。' },
  step3: { quote: '每周只复盘一个瓶颈，不改整张表。' },
  risk: { quote: '不要为了追新增，牺牲已成交客户的交付。' },
  footnote: { quote: '本页只讨论方法，不承诺下季度收入。' },
};

const SEED_NOTES = [
  {
    id: 'n1', number: 1, target: 'headline',
    comment: '标题先给出本季度的增长结论，再落到“把有效的方法留下来”，不要让读者读到最后才明白重点。',
    status: 'draft', dirty: false,
  },
  {
    id: 'n2', number: 2, target: 'cta',
    comment: '按钮没说清下一步会发生什么。改成直接表达动作和结果的短语，比如“查看下季度行动清单”。',
    status: 'draft', dirty: false,
  },
];

const CROWD_NOTES = [
  ...SEED_NOTES,
  {
    id: 'n3', number: 3, target: 'metric',
    comment: '口径要写清楚：+37% 是复购增长还是整体营收增长？补统计周期与对比口径。',
    status: 'draft', dirty: false,
  },
  {
    id: 'n4', number: 4, target: 'section',
    comment: '这个小标题太抽象，直接说你希望在下一季度重复的三个动作。',
    status: 'draft', dirty: false,
  },
  {
    id: 'n5', number: 5, target: 'lede',
    comment: '这句是全文的方向，不要藏在中间；提到开头，和标题形成一句因果。',
    status: 'draft', dirty: false,
  },
  {
    id: 'n6', number: 6, target: 'step1',
    comment: '这个数字需要给出来源和时间段，否则读者会以为是承诺。',
    status: 'draft', dirty: false,
  },
  {
    id: 'n7', number: 7, target: 'step2',
    comment: '“客户名单”由谁维护、多久更新一次？写成具体动作更好执行。',
    status: 'draft', dirty: false,
  },
  {
    id: 'n8', number: 8, target: 'step3',
    comment: '可以保留，但请说明“一个瓶颈”如何选，否则大家会各挑各的。',
    status: 'draft', dirty: false,
  },
  {
    id: 'n9', number: 9, target: 'risk',
    comment: '这是整页最重要的边界，请加粗或独立成段，不要放在页尾小字里。',
    status: 'draft', dirty: false,
  },
  {
    id: 'n10', number: 10, target: 'footnote',
    comment: '把“不承诺”改成“以下为方法建议，收入结果另行评估”，语气更专业。',
    status: 'draft', dirty: false,
  },
].map((note) => ({ ...note, included: true }));

const DIRTY_NOTE = '标题先给结论，再补本季度的关键判断；“把有效的方法留下来”可保留，但语气更轻。';
const MANUAL_SUFFIX = '\n\n【补充】按钮先不改，等我确认。';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const SVG_NS = 'http://www.w3.org/2000/svg';
/* 批注多到会把正文拖出大片空白时，不再撑高整页，而是进入多批注布局：
   linked = 正文与批注各自内部滚动、等高双窗 + 双向定位（10 条时的默认）；
   focus  = 保留原「索引 + 当前批注」聚焦模式作对比，正文仍由 workbenchBody 单滚动。 */
const FOCUS_RAIL_THRESHOLD = 4;

const body = document.body;
const hostApp = $('#hostApp');
const hostChat = $('#hostChat');
const chatInput = $('#chatInput');
const workbench = $('#workbench');
const workbenchBody = $('#workbenchBody');
const docViewport = $('#docViewport');
const artifact = $('#artifact');
const artifactExtra = $('#artifactExtra');
const commentRail = $('#commentRail');
const railCanvas = $('#commentRailCanvas');
const connectorLayer = $('#connectorLayer');
const annotationStatus = $('#annotationStatus');
const primaryBtn = $('#primaryBtn');
const toast = $('#toast');
const liveStatus = annotationStatus;

const state = {
  theme: 'dark',
  mode: 'annotate',
  scenario: 'draft',
  crowd: false,
  notes: cloneSeed(false),
  selectedId: 'n1',
  editingId: null,
  editText: '',
  editError: '',
  composer: null,
  nextNumber: 3,
  batch: null,
  inputBaseline: '',
  toastTimer: 0,
  layoutFrame: 0,
  multiLayout: 'linked',
};

function usesMultiRail() {
  return state.notes.length > FOCUS_RAIL_THRESHOLD;
}

function usesLinkedRail() {
  return usesMultiRail() && state.multiLayout === 'linked';
}

function usesFocusRail() {
  return usesMultiRail() && state.multiLayout === 'focus';
}

function railMode() {
  if (usesLinkedRail()) return 'linked';
  if (usesFocusRail()) return 'focus';
  return 'stack';
}

let pendingFocus = null;

function cloneSeed(crowd = state.crowd) {
  const source = crowd ? CROWD_NOTES : SEED_NOTES;
  return source.map((note) => ({ ...note, included: note.included !== false }));
}

function makeEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = text;
  return el;
}

function getNote(id) {
  return state.notes.find((note) => note.id === id) || null;
}

function getAnchor(target) {
  return $(`[data-anchor="${target}"]`, workbench);
}

function sortedByNumber(notes) {
  return [...notes].sort((a, b) => a.number - b.number);
}

/* ── 写入 AI 对话框的可见文本 ────────────────────────────────
   只留：一句有力的意图、编号目标原文、用户自己的批注。
   不放成果文件名、类型标签、内部编号/修订/哈希，也不重复隐藏提示里的行为约束。 */
const chatSegmenter = typeof Intl !== 'undefined' && Intl.Segmenter
  ? new Intl.Segmenter('zh', { granularity: 'word' })
  : null;

function chatUnits(text) {
  return [...String(text)].reduce((sum, ch) => sum + (ch.codePointAt(0) <= 0xff ? 0.55 : 1), 0);
}

/* 以输入框实时的内容宽度决定折行宽度：宽宿主少折一行，1024 窄宿主也不会
   让硬折行再被原生软换行打散。插入时定格，之后调整窗口不改用户已入框文本。 */
function chatLineUnits() {
  const style = getComputedStyle(chatInput);
  const contentWidth = chatInput.clientWidth - parseFloat(style.paddingLeft || '0') - parseFloat(style.paddingRight || '0');
  const fontPx = parseFloat(style.fontSize) || 14;
  return Math.max(16, Math.floor(contentWidth / fontPx) - 2);
}

/* 宿主输入框是原生 textarea：软换行会回到最左边。这里按可见列宽预先折行，
   让每一条批注的续行都保留同一缩进，编号与内容一眼可分；折行后仍是自然语言。 */
function wrapForConversation(text) {
  const wrapped = [];
  const maxUnits = chatLineUnits();
  const closingPunctuation = /^[，。、；：？！）】》」』”’…,.!?;:)]/u;
  for (const paragraph of String(text).split(/\r?\n/)) {
    if (!paragraph.trim()) { wrapped.push(''); continue; }
    const pieces = chatSegmenter
      ? [...chatSegmenter.segment(paragraph)].map((item) => item.segment)
      : [...paragraph];
    let line = '';
    let width = 0;
    for (const piece of pieces) {
      const pieceWidth = chatUnits(piece);
      if (line && width + pieceWidth > maxUnits) {
        /* 不让句号、引号等收尾标点单独掉到下一行；列宽预算里已留了余量。 */
        if (closingPunctuation.test(piece) && width + pieceWidth <= maxUnits + 2.25) {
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

function buildConversationMessage(notes = state.notes) {
  const ordered = sortedByNumber(notes).filter((note) => note.included !== false);
  if (!ordered.length) return '';
  const count = ordered.length;
  const lines = [`《季度增长复盘》要调整这 ${count} 处：`, ''];
  ordered.forEach((note, index) => {
    const target = TARGETS[note.target] || { quote: '未命名位置' };
    lines.push(`${index + 1}. 「${target.quote}」`);
    for (const commentLine of wrapForConversation(note.comment || '')) {
      lines.push(`   ${commentLine}`);
    }
  });
  return lines.join('\n');
}

function statusText(note) {
  if (note.status === 'frozen') return '已冻结 · 只读';
  if (note.status === 'inserted' && note.dirty) {
    return note.included === false ? '已移出 · 待更新' : '已修改 · 待更新';
  }
  if (note.included === false) return '不纳入本批';
  if (note.status === 'inserted') return '已入框 · 未发送';
  return '待添加';
}

function pendingSummary() {
  if (state.batch) {
    let count = 0;
    const batchIds = new Set(state.batch.noteIds);
    const active = state.notes.filter((note) => note.included !== false);
    const activeIds = new Set(active.map((note) => note.id));
    for (const id of batchIds) {
      if (!activeIds.has(id)) count += 1;
    }
    for (const note of active) {
      if (!batchIds.has(note.id) || note.dirty) count += 1;
    }
    return count;
  }
  return state.notes.filter((note) => note.status === 'draft' && note.included !== false).length;
}

function selectionHint() {
  if (state.notes.length < 4) return '';
  const order = sortedByNumber(state.notes);
  const index = order.findIndex((note) => note.id === state.selectedId);
  return index >= 0 ? `第 ${index + 1}/${order.length} 条 · ` : '';
}

function primaryInfo() {
  const notes = state.notes;
  const active = notes.filter((note) => note.included !== false);
  if (state.batch && state.batch.frozen) {
    return {
      label: '已冻结', disabled: true, tone: 'warning',
      summary: `${state.batch.noteIds.length} 条批注已冻结 · 请在对话输入框直接编辑`,
    };
  }
  const pending = pendingSummary();
  if (state.batch && pending > 0) {
    return {
      label: '更新到对话', disabled: false, tone: 'accent',
      summary: `${selectionHint()}${pending} 条修改待更新 · 输入框尚未改动`,
    };
  }
  if (!state.batch && active.some((note) => note.status === 'draft')) {
    const drafts = active.filter((note) => note.status === 'draft').length;
    return {
      label: '添加到对话', disabled: false, tone: 'accent',
      summary: `${selectionHint()}${drafts} 条批注 · 待添加到对话`,
    };
  }
  if (state.batch) {
    const excluded = notes.length - active.length;
    return {
      label: '已添加到对话', disabled: true, tone: 'ready',
      summary: `${state.batch.noteIds.length} 条批注已入框 · 尚未发送，可直接修改${excluded ? ` · ${excluded} 条未纳入` : ''}`,
    };
  }
  if (notes.length > 0 && active.length === 0) {
    return { label: '添加到对话', disabled: true, tone: '', summary: '没有纳入本批的批注' };
  }
  return { label: '添加到对话', disabled: true, tone: '', summary: '还没有批注' };
}

function inferScenario() {
  if (state.notes.some((note) => note.status === 'frozen')) return 'frozen';
  if (state.batch) return pendingSummary() > 0 ? 'dirty' : 'inserted';
  return 'draft';
}

function showToast(text, tone = 'ok') {
  window.clearTimeout(state.toastTimer);
  toast.textContent = text;
  toast.dataset.tone = tone;
  toast.hidden = false;
  state.toastTimer = window.setTimeout(() => { toast.hidden = true; }, 3600);
}

function queueFocus(selector) {
  pendingFocus = selector;
}

function attachTextareaKeys(textarea, { onSave, onCancel, submitOnMeta = true }) {
  textarea.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
    }
    if (submitOnMeta && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      event.stopPropagation();
      onSave();
    }
  });
}

/* ── 批注 Rail：少量时逐条展开；多条时 linked 展示全部卡片，focus 只展开当前批注 ─── */
function renderFocusIndex(notes, mode = railMode()) {
  const index = makeEl('nav', 'comment-index');
  index.setAttribute('aria-label', '批注索引');

  const head = makeEl('div', 'comment-index__head');
  head.append(makeEl('strong', 'comment-index__title', '全部批注'));
  head.append(makeEl('span', 'comment-index__count', `${notes.length} 条`));
  index.append(head);
  index.append(makeEl('p', 'comment-index__hint', mode === 'linked'
    ? '点编号跳转；点批注或原文可双向定位。'
    : '点编号定位原文，下方完整显示当前批注。'));

  const chips = makeEl('div', 'comment-index__chips');
  for (const note of notes) {
    const chip = makeEl('button', 'comment-chip', String(note.number));
    chip.type = 'button';
    chip.dataset.indexNote = note.id;
    chip.dataset.status = note.status;
    chip.dataset.included = note.included === false ? 'false' : 'true';
    chip.classList.toggle('is-selected', note.id === state.selectedId);
    chip.setAttribute('aria-pressed', note.id === state.selectedId ? 'true' : 'false');
    chip.setAttribute('aria-label', `查看批注 ${note.number}，${statusText(note)}`);
    chip.title = `批注 ${note.number} · ${statusText(note)}\n${note.comment}`;
    chip.addEventListener('click', () => selectNote(note.id, { revealAnchor: true, revealCard: mode === 'linked' }));
    chips.append(chip);
  }
  index.append(chips);
  return index;
}

function renderRail() {
  railCanvas.replaceChildren();
  const mode = railMode();
  const focus = usesFocusRail();
  const linked = usesLinkedRail();
  const notes = sortedByNumber(state.notes);
  railCanvas.dataset.railMode = mode;
  commentRail.dataset.railMode = mode;
  workbenchBody.dataset.railMode = mode;
  if ((focus || linked) && !state.composer) {
    if (!state.selectedId || !state.notes.some((note) => note.id === state.selectedId)) {
      state.selectedId = notes[0] ? notes[0].id : null;
    }
  }
  if (focus || linked) railCanvas.append(renderFocusIndex(notes, mode));

  for (const note of notes) {
    if (focus && note.id !== state.selectedId) continue;
    const card = makeEl('article', 'comment-card');
    card.dataset.cardId = note.id;
    card.dataset.noteId = note.id;
    card.dataset.status = note.status;
    card.dataset.included = note.included === false ? 'false' : 'true';
    card.tabIndex = 0;
    card.setAttribute('role', 'group');
    if (note.id === state.selectedId) card.classList.add('is-selected');
    card.setAttribute('aria-label', `批注 ${note.number}：${note.comment}。${statusText(note)}`);
    card.addEventListener('click', (event) => {
      if (event.target.closest('button, textarea')) return;
      selectNote(note.id, { revealAnchor: linked });
    });
    card.addEventListener('keydown', (event) => {
      if (event.target !== card) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        selectNote(note.id, { revealAnchor: linked });
      }
    });

    const head = makeEl('div', 'comment-card__head');
    head.append(makeEl('span', 'comment-number', String(note.number)));
    head.append(makeEl('span', 'comment-status', statusText(note)));
    card.append(head);

    const editing = state.editingId === note.id;
    if (editing) {
      const textarea = makeEl('textarea', 'comment-edit');
      textarea.value = state.editText;
      textarea.rows = 4;
      textarea.maxLength = 2000;
      textarea.placeholder = '写下你的批注…';
      textarea.setAttribute('aria-label', `修改批注 ${note.number}`);
      textarea.setAttribute('aria-invalid', state.editError ? 'true' : 'false');
      if (state.editError) textarea.setAttribute('aria-describedby', `edit-error-${note.id}`);
      textarea.addEventListener('input', () => {
        state.editText = textarea.value;
        if (state.editError) { state.editError = ''; textarea.setAttribute('aria-invalid', 'false'); }
      });
      attachTextareaKeys(textarea, { onSave: () => saveEdit(note.id), onCancel: cancelEdit });
      card.append(textarea);
      if (state.editError) card.append(makeEl('p', 'comment-error', state.editError));
      const actions = makeEl('div', 'comment-card__actions comment-card__actions--edit');
      const cancel = makeEl('button', 'text-btn', '取消');
      cancel.type = 'button';
      cancel.dataset.action = 'cancel-edit';
      cancel.addEventListener('click', cancelEdit);
      const save = makeEl('button', 'text-btn text-btn--primary', '保存修改');
      save.type = 'button';
      save.dataset.action = 'save-edit';
      save.dataset.noteId = note.id;
      save.addEventListener('click', () => saveEdit(note.id));
      actions.append(cancel, save);
      card.append(actions);
    } else {
      const content = makeEl('p', 'comment-card__content', note.comment);
      content.dataset.noteContent = note.id;
      card.append(content);
      if (note.status === 'draft' || note.status === 'inserted') {
        const actions = makeEl('div', 'comment-card__actions');
        const menuId = `note-menu-${note.id}`;
        const more = makeEl('button', 'text-btn text-btn--more', '⋯');
        more.type = 'button';
        more.dataset.action = 'note-menu';
        more.dataset.noteId = note.id;
        more.setAttribute('aria-label', `更多操作：批注 ${note.number}`);
        more.setAttribute('aria-haspopup', 'menu');
        more.setAttribute('aria-controls', menuId);
        more.setAttribute('aria-expanded', 'false');
        more.setAttribute('popovertarget', menuId);
        more.title = '更多操作';
        actions.append(more);
        card.append(actions);

        const menu = makeEl('div', 'note-menu');
        menu.id = menuId;
        menu.setAttribute('popover', 'auto');
        menu.setAttribute('role', 'menu');
        menu.setAttribute('aria-label', `批注 ${note.number} 的更多操作`);
        menu.addEventListener('toggle', (event) => {
          if (!more.isConnected) return;
          more.setAttribute('aria-expanded', event.newState === 'open' ? 'true' : 'false');
        });

        const toggle = makeEl('button', 'note-menu__item', note.included === false ? '纳入本批' : '不纳入本批');
        toggle.type = 'button';
        toggle.dataset.action = 'toggle-included';
        toggle.dataset.noteId = note.id;
        toggle.setAttribute('role', 'menuitem');
        toggle.addEventListener('click', (event) => {
          event.stopPropagation();
          menu.hidePopover();
          toggleIncluded(note.id);
        });
        menu.append(toggle);

        const edit = makeEl('button', 'note-menu__item', '编辑');
        edit.type = 'button';
        edit.dataset.action = 'edit-note';
        edit.dataset.noteId = note.id;
        edit.setAttribute('role', 'menuitem');
        edit.addEventListener('click', (event) => {
          event.stopPropagation();
          menu.hidePopover();
          beginEdit(note.id);
        });
        menu.append(edit);

        const del = makeEl('button', 'note-menu__item note-menu__item--danger', '删除');
        del.type = 'button';
        del.dataset.action = 'delete-note';
        del.dataset.noteId = note.id;
        del.setAttribute('role', 'menuitem');
        del.addEventListener('click', (event) => {
          event.stopPropagation();
          menu.hidePopover();
          deleteNote(note.id);
        });
        menu.append(del);
        card.append(menu);
      }
    }
    railCanvas.append(card);
  }

  if (state.composer) {
    const card = makeEl('article', 'comment-card comment-card--composer is-selected');
    card.dataset.cardId = 'new-comment';
    card.dataset.composer = 'true';
    card.setAttribute('role', 'group');
    card.setAttribute('aria-label', '新批注');
    const head = makeEl('div', 'comment-card__head');
    head.append(makeEl('span', 'comment-number', String(state.nextNumber)));
    head.append(makeEl('span', 'comment-status', '新批注'));
    card.append(head);
    const textarea = makeEl('textarea', 'comment-edit');
    textarea.value = state.composer.text;
    textarea.rows = 4;
    textarea.maxLength = 2000;
    textarea.placeholder = '写下你的批注…';
    textarea.dataset.composerInput = 'true';
    textarea.setAttribute('aria-label', '新批注内容');
    textarea.setAttribute('aria-invalid', state.composer.error ? 'true' : 'false');
    if (state.composer.error) textarea.setAttribute('aria-describedby', 'composer-error');
    textarea.addEventListener('input', () => {
      state.composer.text = textarea.value;
      if (state.composer.error) { state.composer.error = ''; textarea.setAttribute('aria-invalid', 'false'); }
    });
    attachTextareaKeys(textarea, { onSave: saveComposer, onCancel: cancelComposer });
    card.append(textarea);
    if (state.composer.error) {
      const error = makeEl('p', 'comment-error', state.composer.error);
      error.id = 'composer-error';
      error.setAttribute('role', 'alert');
      card.append(error);
    }
    card.append(makeEl('p', 'comment-card__hint', '⌘/Ctrl + Enter 保存 · Esc 取消'));
    const actions = makeEl('div', 'comment-card__actions comment-card__actions--edit');
    const cancel = makeEl('button', 'text-btn', '取消');
    cancel.type = 'button';
    cancel.dataset.action = 'cancel-composer';
    cancel.addEventListener('click', cancelComposer);
    const save = makeEl('button', 'text-btn text-btn--primary', '保存批注');
    save.type = 'button';
    save.dataset.action = 'save-composer';
    save.addEventListener('click', saveComposer);
    actions.append(cancel, save);
    card.append(actions);
    railCanvas.append(card);
  }
}

function renderAnchors() {
  $$('[data-anchor]', workbench).forEach((anchor) => {
    const target = anchor.dataset.anchor;
    const note = state.notes.find((item) => item.target === target);
    const selected = Boolean(note && note.id === state.selectedId);
    anchor.classList.toggle('is-selected', selected);
    anchor.classList.toggle('is-composing', Boolean(state.composer && state.composer.target === target));
    anchor.classList.toggle('is-excluded', Boolean(note && note.included === false));
    if (anchor.dataset.noteId !== undefined) {
      if (note) anchor.dataset.noteId = note.id;
      else delete anchor.dataset.noteId;
    }
    if (anchor.classList.contains('anchor-text')) anchor.setAttribute('aria-pressed', selected ? 'true' : 'false');
  });
}

function renderToolbar() {
  $$('[data-mode-btn]', workbench).forEach((button) => {
    button.setAttribute('aria-pressed', button.dataset.modeBtn === state.mode ? 'true' : 'false');
  });
  workbench.dataset.mode = state.mode;
}

function renderFooter() {
  const info = primaryInfo();
  annotationStatus.textContent = info.summary;
  annotationStatus.dataset.tone = info.tone;
  primaryBtn.textContent = info.label;
  primaryBtn.disabled = info.disabled;
  primaryBtn.dataset.tone = info.tone;
  if (state.batch && state.batch.frozen) primaryBtn.title = '输入框已被手动修改，不会覆盖你的文字；请直接在主窗编辑并发送。';
  else if (info.disabled && state.batch) primaryBtn.title = '内容已在对话输入框中；修改批注后可显式更新。';
  else if (info.disabled) primaryBtn.title = '还没有可添加的批注。';
  else primaryBtn.title = state.batch ? '把修改原地更新到对话输入框，不会自动发送。' : '只把目标与批注写入对话输入框，不会自动发送。';
}

function renderTheme() {
  body.dataset.theme = state.theme;
  hostApp.dataset.theme = state.theme;
  $$('[data-theme-btn]').forEach((button) => {
    button.setAttribute('aria-pressed', button.dataset.themeBtn === state.theme ? 'true' : 'false');
  });
}

function renderDensityButtons() {
  $$('[data-density-btn]').forEach((button) => {
    const active = button.dataset.densityBtn === 'crowd';
    button.setAttribute('aria-pressed', state.crowd === active ? 'true' : 'false');
  });
}

function renderLayoutButtons() {
  const group = $('[data-rail-layout-group]');
  if (group) group.hidden = !usesMultiRail();
  $$('[data-rail-layout-btn]').forEach((button) => {
    button.setAttribute('aria-pressed', button.dataset.railLayoutBtn === state.multiLayout ? 'true' : 'false');
  });
}

function renderScenarioButtons() {
  const active = inferScenario();
  state.scenario = active;
  $$('[data-scenario]').forEach((button) => {
    button.setAttribute('aria-pressed', button.dataset.scenario === active ? 'true' : 'false');
  });
}

function renderAll() {
  const linked = usesLinkedRail();
  const preservedScrollTop = workbenchBody.scrollTop;
  const preservedDocScrollTop = docViewport.scrollTop;
  const preservedRailScrollTop = commentRail.scrollTop;
  const active = document.activeElement;
  const activeIndexNote = active && active.dataset ? active.dataset.indexNote : null;
  const refocusRailCard = Boolean(active && railCanvas.contains(active));
  if (refocusRailCard) active.blur();
  renderTheme();
  renderDensityButtons();
  renderLayoutButtons();
  renderToolbar();
  renderRail();
  renderAnchors();
  renderFooter();
  renderScenarioButtons();
  /* linked 双窗各自滚动：整栏重建后保留两边阅读位置；focus/stack 保持旧行为（右栏回到自身顶部）。 */
  if (linked) {
    if (docViewport.scrollTop !== preservedDocScrollTop) docViewport.scrollTop = preservedDocScrollTop;
    if (commentRail.scrollTop !== preservedRailScrollTop) commentRail.scrollTop = preservedRailScrollTop;
  }
  if (state.layoutFrame) cancelAnimationFrame(state.layoutFrame);
  layoutAnnotations();
  if (workbenchBody.scrollTop !== preservedScrollTop) workbenchBody.scrollTop = preservedScrollTop;
  if (refocusRailCard) {
    if (activeIndexNote) {
      const chip = railCanvas.querySelector(`[data-index-note="${activeIndexNote}"]`);
      if (chip) chip.focus({ preventScroll: true });
    } else {
      const selectedCard = state.selectedId ? railCanvas.querySelector(`[data-card-id="${state.selectedId}"]`) : null;
      if (selectedCard) selectedCard.focus({ preventScroll: true });
    }
  }
  scheduleLayout();
  if (pendingFocus) {
    const selector = pendingFocus;
    pendingFocus = null;
    requestAnimationFrame(() => {
      const target = $(selector);
      if (!target) return;
      target.focus({ preventScroll: true });
      if (target instanceof HTMLTextAreaElement) {
        const end = target.value.length;
        try { target.setSelectionRange(end, end); } catch { /* textarea may be gone */ }
      }
    });
  }
}

/* ── 交互：选择、编辑、删除、新增 ─────────────────────────── */
/* linked 双窗的最小滚动：只把目标移入自己的视窗，不做两边按比例锁滚。
   正文锚点留约 20px 边距；右栏卡片留在 sticky 索引下方并留约 8px 边距。 */
function revealAnchorInDoc(id) {
  const note = getNote(id);
  if (!note) return;
  const anchor = getAnchor(note.target);
  if (!anchor) return;
  const viewport = docViewport.getBoundingClientRect();
  const rect = anchor.getBoundingClientRect();
  const margin = 20;
  if (rect.height >= docViewport.clientHeight - margin * 2) {
    docViewport.scrollTop = Math.max(0, docViewport.scrollTop + rect.top - viewport.top - margin);
    return;
  }
  if (rect.top < viewport.top + margin) {
    docViewport.scrollTop = Math.max(0, docViewport.scrollTop + rect.top - viewport.top - margin);
  } else if (rect.bottom > viewport.bottom - margin) {
    docViewport.scrollTop = docViewport.scrollTop + rect.bottom - viewport.bottom + margin;
  }
}

function revealCardInRail(id) {
  const card = railCanvas.querySelector(`[data-card-id="${id}"]`);
  if (!card) return;
  const railRect = commentRail.getBoundingClientRect();
  const indexRect = railCanvas.querySelector('.comment-index')?.getBoundingClientRect();
  const visibleTop = Math.max(railRect.top, indexRect ? indexRect.bottom : railRect.top);
  const cardRect = card.getBoundingClientRect();
  const margin = 8;
  if (cardRect.top < visibleTop + margin) {
    commentRail.scrollTop = Math.max(0, commentRail.scrollTop + cardRect.top - (visibleTop + margin));
  } else if (cardRect.bottom > railRect.bottom - margin) {
    commentRail.scrollTop = commentRail.scrollTop + cardRect.bottom - (railRect.bottom - margin);
  }
}

function selectNote(id, { revealCard = false, revealAnchor = false } = {}) {
  if (state.editingId && state.editingId !== id) {
    showToast('请先保存或取消当前修改。');
    return;
  }
  if (state.composer) {
    showToast('请先保存或取消正在写的批注。');
    return;
  }
  const note = getNote(id);
  if (!note) return;
  const focus = usesFocusRail();
  const linked = usesLinkedRail();
  state.selectedId = id;
  renderAll();
  if (linked) {
    if (state.layoutFrame) cancelAnimationFrame(state.layoutFrame);
    layoutAnnotations();
    if (revealAnchor) revealAnchorInDoc(id);
    if (revealCard) revealCardInRail(id);
    scheduleLayout();
    return;
  }
  if (revealAnchor) {
    if (state.layoutFrame) cancelAnimationFrame(state.layoutFrame);
    layoutAnnotations();
    const targetNote = getNote(id);
    const anchor = targetNote ? getAnchor(targetNote.target) : null;
    if (anchor) {
      const bodyRect = workbenchBody.getBoundingClientRect();
      const anchorRect = anchor.getBoundingClientRect();
      const top = anchorRect.top - bodyRect.top + workbenchBody.scrollTop;
      const desired = top - Math.max(24, Math.round(workbenchBody.clientHeight * 0.28));
      workbenchBody.scrollTop = Math.max(0, Math.min(
        desired,
        workbenchBody.scrollHeight - workbenchBody.clientHeight,
      ));
    }
    return;
  }
  if (revealCard && !focus) {
    if (state.layoutFrame) cancelAnimationFrame(state.layoutFrame);
    layoutAnnotations();
    const card = railCanvas.querySelector(`[data-card-id="${id}"]`);
    if (card) {
      const bodyRect = workbenchBody.getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      const current = workbenchBody.scrollTop;
      const top = cardRect.top - bodyRect.top + current;
      const bottom = top + cardRect.height;
      const visibleTop = current;
      const visibleBottom = current + workbenchBody.clientHeight;
      if (top < visibleTop + 4) workbenchBody.scrollTop = Math.max(0, top - 4);
      else if (bottom > visibleBottom - 4) workbenchBody.scrollTop = Math.min(workbenchBody.scrollHeight - workbenchBody.clientHeight, bottom - workbenchBody.clientHeight + 4);
    }
  }
}

function beginEdit(id) {
  const note = getNote(id);
  if (!note || note.status === 'frozen') return;
  if (state.composer) { showToast('请先保存或取消正在写的批注。'); return; }
  state.editingId = id;
  state.editText = note.comment;
  state.editError = '';
  state.selectedId = id;
  queueFocus(`[data-card-id="${id}"] .comment-edit`);
  renderAll();
}

function cancelEdit() {
  const id = state.editingId;
  state.editingId = null;
  state.editText = '';
  state.editError = '';
  if (id) queueFocus(`[data-card-id="${id}"]`);
  renderAll();
}

function saveEdit(id) {
  const note = getNote(id);
  if (!note || note.status === 'frozen') return;
  const text = state.editText.trim();
  if (!text) {
    state.editError = '批注不能为空；原文未改动。';
    queueFocus(`[data-card-id="${id}"] .comment-edit`);
    renderAll();
    return;
  }
  note.comment = text;
  if (note.status === 'inserted') note.dirty = true;
  state.editingId = null;
  state.editText = '';
  state.editError = '';
  state.selectedId = id;
  queueFocus(`[data-card-id="${id}"]`);
  renderAll();
  showToast(note.dirty ? '批注已修改。点击「更新到对话」才会替换输入框中的这一批。' : '批注已保存。', 'ok');
}

function deleteNote(id) {
  const note = getNote(id);
  if (!note || note.status === 'frozen') return;
  state.notes = state.notes.filter((item) => item.id !== id);
  if (state.editingId === id) { state.editingId = null; state.editText = ''; state.editError = ''; }
  if (state.selectedId === id) {
    const neighbor = state.notes.find((item) => item.number > note.number) || state.notes[state.notes.length - 1] || null;
    state.selectedId = neighbor ? neighbor.id : null;
  }
  renderAll();
  showToast(note.status === 'inserted'
    ? '已删除批注；输入框未变，点击「更新到对话」后才会同步。'
    : '已删除批注。', 'ok');
}

function toggleIncluded(id) {
  const note = getNote(id);
  if (!note || note.status === 'frozen') return;
  note.included = note.included === false;
  state.selectedId = id;
  renderAll();
  if (note.included) {
    showToast(state.batch
      ? '已纳入本批。点击「更新到对话」后才会写入输入框。'
      : '已纳入本批。可以继续添加或编辑批注。', 'ok');
  } else {
    showToast(state.batch
      ? '已移出本批，气泡与连线保留。点击「更新到对话」后才会从输入框移除。'
      : '已设为不纳入本批，气泡与连线保留，不会写入对话。', 'ok');
  }
}

function handleAnchorClick(anchor) {
  const target = anchor.dataset.anchor;
  if (state.editingId) { showToast('请先保存或取消当前修改。'); return; }
  if (state.composer) {
    if (state.composer.target === target) { queueFocus('[data-composer-input]'); return; }
    showToast('请先保存或取消正在写的批注。');
    return;
  }
  const existing = state.notes.find((note) => note.target === target);
  if (existing) { selectNote(existing.id, { revealCard: !usesFocusRail() }); return; }
  if (state.mode !== 'annotate') { showToast('切到「批注」后可以为这个位置添加批注。'); return; }
  if (state.notes.some((note) => note.status === 'frozen')) {
    showToast('当前批注已冻结；请先在对话输入框处理或发送这一批。', 'warn');
    return;
  }
  state.composer = { target, text: '', error: '' };
  state.selectedId = null;
  queueFocus('[data-composer-input]');
  renderAll();
  if (usesLinkedRail()) revealCardInRail('new-comment');
}

function cancelComposer() {
  state.composer = null;
  queueFocus('[data-mode-btn="annotate"]');
  renderAll();
}

function saveComposer() {
  if (!state.composer) return;
  const text = state.composer.text.trim();
  if (!text) {
    state.composer.error = '写一句批注后再保存。';
    queueFocus('[data-composer-input]');
    renderAll();
    return;
  }
  const number = state.nextNumber;
  const id = `n${number}`;
  state.nextNumber += 1;
  state.notes.push({
    id, number, target: state.composer.target, comment: text,
    status: 'draft', dirty: false, included: true,
  });
  state.notes.sort((a, b) => a.number - b.number);
  state.composer = null;
  state.selectedId = id;
  queueFocus(`[data-card-id="${id}"]`);
  renderAll();
  if (usesLinkedRail()) revealCardInRail(id);
  showToast('新批注已保存；仍可继续编辑，尚未放入对话。', 'ok');
}

/* ── 与 AI 对话框：唯一主写入口；显式更新；手动改动冻结 ────── */
function setChatValue(value, { programmatic = true } = {}) {
  chatInput.value = value;
  autoSizeChat();
  hostChat.classList.toggle('has-draft', Boolean(value.trim()));
  if (programmatic) state.inputBaseline = value;
}

function autoSizeChat() {
  chatInput.style.height = 'auto';
  const next = Math.max(66, Math.min(346, chatInput.scrollHeight));
  chatInput.style.height = `${next}px`;
}

function applyToConversation({ silent = false } = {}) {
  const info = primaryInfo();
  if (info.disabled) return false;
  const message = buildConversationMessage();
  const previous = state.batch ? state.batch.message : '';
  let value = chatInput.value;

  if (state.batch) {
    const index = previous ? value.indexOf(previous) : -1;
    if (index !== -1) {
      value = value.slice(0, index) + message + value.slice(index + previous.length);
    } else if (message) {
      const base = value.trimEnd();
      value = base ? `${base}\n\n${message}` : message;
    }
    if (!message) value = value.replace(previous, '').replace(/\n{3,}/g, '\n\n').trimEnd();
  } else if (message) {
    const existing = value.trimEnd();
    value = existing ? `${existing}\n\n${message}` : message;
  }

  setChatValue(value);
  for (const note of state.notes) {
    if (note.included === false) continue;
    note.status = 'inserted';
    note.dirty = false;
  }
  const includedIds = state.notes.filter((note) => note.included !== false).map((note) => note.id);
  state.batch = message ? { message, noteIds: includedIds, frozen: false } : null;
  state.selectedId = includedIds[0] || (state.notes[0] ? state.notes[0].id : null);
  renderAll();
  if (!silent) {
    showToast(message
      ? '已放入对话输入框，尚未发送。你可以直接补充或修改这段文字。'
      : '本批没有纳入的批注，已从对话输入框移除这一批内容。', 'ok');
  }
  return true;
}

function freezeAfterManualInput() {
  if (!state.batch || state.batch.frozen) return;
  state.batch.frozen = true;
  state.editingId = null;
  state.editText = '';
  state.editError = '';
  state.composer = null;
  for (const note of state.notes) {
    if (note.status === 'inserted') { note.status = 'frozen'; note.dirty = false; }
  }
  renderAll();
  showToast('输入框已被手动修改。批注已冻结，不会覆盖你的文字。', 'warn');
}

function resetForScenario() {
  state.notes = cloneSeed();
  state.selectedId = 'n1';
  state.editingId = null;
  state.editText = '';
  state.editError = '';
  state.composer = null;
  state.nextNumber = state.crowd ? 11 : 3;
  state.batch = null;
  artifactExtra.hidden = !state.crowd;
  setChatValue('');
  workbenchBody.scrollTop = 0;
  docViewport.scrollTop = 0;
  commentRail.scrollTop = 0;
  renderAll();
}

function applyScenario(name, { silent = true } = {}) {
  resetForScenario();
  if (name === 'inserted' || name === 'dirty' || name === 'frozen') {
    applyToConversation({ silent: true });
  }
  if (name === 'dirty') {
    const first = state.notes.find((note) => note.id === 'n1');
    if (first) { first.comment = DIRTY_NOTE; first.dirty = true; }
    state.selectedId = 'n1';
    renderAll();
  }
  if (name === 'frozen') {
    chatInput.value += MANUAL_SUFFIX;
    autoSizeChat();
    hostChat.classList.add('has-draft');
    chatInput.dispatchEvent(new Event('input', { bubbles: true }));
  }
  renderAll();
  scheduleLayout();
  if (!silent) showToast('已切换演示场景。', 'ok');
}

/* ── 连线与边栏位置：锚点右缘 → 预留栏；重叠时气泡向下让位 ─── */
function roundedConnectorPath(sx, sy, laneX, ex, ey) {
  const radius = 5;
  const dy = ey - sy;
  if (Math.abs(dy) < radius * 2) {
    return `M ${sx} ${sy} L ${ex} ${ey}`;
  }
  if (dy > 0) {
    return [
      `M ${sx} ${sy}`,
      `L ${laneX - radius} ${sy}`,
      `Q ${laneX} ${sy} ${laneX} ${sy + radius}`,
      `L ${laneX} ${ey - radius}`,
      `Q ${laneX} ${ey} ${laneX + radius} ${ey}`,
      `L ${ex} ${ey}`,
    ].join(' ');
  }
  return [
    `M ${sx} ${sy}`,
    `L ${laneX - radius} ${sy}`,
    `Q ${laneX} ${sy} ${laneX} ${sy - radius}`,
    `L ${laneX} ${ey + radius}`,
    `Q ${laneX} ${ey} ${laneX + radius} ${ey}`,
    `L ${ex} ${ey}`,
  ].join(' ');
}

function layoutAnnotations() {
  state.layoutFrame = 0;
  connectorLayer.replaceChildren();
  connectorLayer.setAttribute('width', '0');
  connectorLayer.setAttribute('height', '0');
  const focus = usesFocusRail();
  const linked = usesLinkedRail();
  const viewportHeight = `${workbenchBody.clientHeight}px`;
  if (workbenchBody.style.getPropertyValue('--workbench-viewport') !== viewportHeight) {
    workbenchBody.style.setProperty('--workbench-viewport', viewportHeight);
  }
  const bodyRect = workbenchBody.getBoundingClientRect();
  const railRect = commentRail.getBoundingClientRect();
  if (bodyRect.width < 2 || bodyRect.height < 2) return;
  const scrollTop = workbenchBody.scrollTop;

  const layerWidth = workbenchBody.clientWidth;
  /* linked 双窗中正文与批注都在各自容器内滚动，连线图层与整窗等高并随滚动重算；
     stack/focus 仍以 workbenchBody 为滚动容器，图层覆盖完整滚动高度。 */
  const layerHeight = linked
    ? workbenchBody.clientHeight
    : Math.max(workbenchBody.scrollHeight, workbenchBody.clientHeight);
  connectorLayer.setAttribute('viewBox', `0 0 ${layerWidth} ${layerHeight}`);
  connectorLayer.setAttribute('width', String(layerWidth));
  connectorLayer.setAttribute('height', String(layerHeight));

  const cards = $$('.comment-card', railCanvas).filter((card) => card.offsetParent !== null).map((card) => {
    const id = card.dataset.cardId;
    const composer = id === 'new-comment';
    const note = composer ? null : getNote(id);
    const target = composer ? state.composer?.target : note?.target;
    const anchor = target ? getAnchor(target) : null;
    if (!anchor) return null;
    const anchorRects = [...anchor.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
    const anchorRect = anchorRects.length ? anchorRects[anchorRects.length - 1] : anchor.getBoundingClientRect();
    return {
      card, id, composer, note,
      excluded: Boolean(note && note.included === false),
      desiredTop: anchorRect.top - bodyRect.top + scrollTop - 5,
      startX: anchorRect.right - bodyRect.left + 4,
      startY: anchorRect.top - bodyRect.top + scrollTop + anchorRect.height / 2,
      anchorTop: anchorRect.top,
      anchorBottom: anchorRect.bottom,
    };
  }).filter(Boolean).sort((a, b) => a.desiredTop - b.desiredTop || a.startX - b.startX);

  if (!focus && !linked) {
    const gap = 8;
    const railPadTop = 10;
    let previousBottom = railPadTop - gap;
    for (const item of cards) {
      const top = Math.max(railPadTop, item.desiredTop, previousBottom + gap);
      item.top = top;
      item.card.style.top = `${Math.round(top)}px`;
      previousBottom = top + item.card.offsetHeight;
    }
  }

  const laneX = railRect.left - bodyRect.left - 13;
  const orderedForPaint = [...cards].sort((a, b) => {
    const aSel = a.card.classList.contains('is-selected') ? 1 : 0;
    const bSel = b.card.classList.contains('is-selected') ? 1 : 0;
    return aSel - bSel;
  });
  for (const item of orderedForPaint) {
    const cardRect = item.card.getBoundingClientRect();
    const ex = cardRect.left - bodyRect.left;
    const ey = cardRect.top - bodyRect.top + scrollTop + 20;
    const d = roundedConnectorPath(item.startX, item.startY, laneX, ex, ey);
    const selected = Boolean(item.note && item.note.id === state.selectedId && !item.composer);
    /* 联动双窗里两条视窗各自滚动：未选中且任一端已经离开视窗的线先隐藏，
       路径本身仍保留并在任一栏滚动后重算，避免在视窗边缘留下无起点的残线。 */
    const offscreen = linked && !selected && !item.composer && (
      item.anchorBottom <= bodyRect.top + 1
      || item.anchorTop >= bodyRect.bottom - 1
      || cardRect.bottom <= bodyRect.top + 1
      || cardRect.top >= bodyRect.bottom - 1
    );

    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('class', 'connector-path'
      + (item.composer ? ' is-composing' : '')
      + (selected ? ' is-selected' : '')
      + (item.excluded ? ' is-excluded' : '')
      + (item.note && item.note.status === 'frozen' ? ' is-frozen' : '')
      + (offscreen ? ' is-offscreen' : ''));
    path.dataset.connectorFor = item.id;
    connectorLayer.append(path);

    const dot = document.createElementNS(SVG_NS, 'circle');
    dot.setAttribute('cx', String(item.startX));
    dot.setAttribute('cy', String(item.startY));
    dot.setAttribute('r', item.note && item.note.id === state.selectedId ? '3.9' : '2.8');
    dot.setAttribute('class', 'connector-dot'
      + (item.note && item.note.id === state.selectedId ? ' is-selected' : '')
      + (item.composer ? ' is-composing' : '')
      + (item.excluded ? ' is-excluded' : '')
      + (item.note && item.note.status === 'frozen' ? ' is-frozen' : '')
      + (offscreen ? ' is-offscreen' : ''));
    connectorLayer.append(dot);

    if (!item.composer && item.note) {
      const hit = document.createElementNS(SVG_NS, 'path');
      hit.setAttribute('d', d);
      hit.setAttribute('class', 'connector-hit' + (offscreen ? ' is-offscreen' : ''));
      hit.dataset.connectorHit = item.note.id;
      connectorLayer.append(hit);
    }
  }
}

function scheduleLayout() {
  if (state.layoutFrame) cancelAnimationFrame(state.layoutFrame);
  state.layoutFrame = requestAnimationFrame(() => {
    layoutAnnotations();
    state.layoutFrame = requestAnimationFrame(() => {
      layoutAnnotations();
    });
  });
}

/* ── 事件绑定与启动 ───────────────────────────────────────── */
function wireEvents() {
  $$('[data-theme-btn]').forEach((button) => {
    button.addEventListener('click', () => {
      state.theme = button.dataset.themeBtn;
      renderTheme();
      scheduleLayout();
    });
  });
  $$('[data-scenario]').forEach((button) => {
    button.addEventListener('click', () => applyScenario(button.dataset.scenario));
  });
  $$('[data-density-btn]').forEach((button) => {
    button.addEventListener('click', () => {
      state.crowd = !state.crowd;
      applyScenario('draft');
      if (state.crowd) {
        showToast(state.multiLayout === 'linked'
          ? '已切换为 10 条批注：正文与批注各自滚动、双向定位；不会再撑高整页。'
          : '已切换为 10 条批注，右栏改为索引聚焦，不再撑高正文。', 'ok');
      } else {
        showToast('已恢复 2 条批注。', 'ok');
      }
    });
  });
  $$('[data-rail-layout-btn]').forEach((button) => {
    button.addEventListener('click', () => {
      if (!state.crowd || state.multiLayout === button.dataset.railLayoutBtn) return;
      state.multiLayout = button.dataset.railLayoutBtn;
      docViewport.scrollTop = 0;
      commentRail.scrollTop = 0;
      workbenchBody.scrollTop = 0;
      renderAll();
      scheduleLayout();
      showToast(state.multiLayout === 'linked'
        ? '联动双窗：正文与批注各自滚动；点编号、批注或原文锚点可双向定位。'
        : '索引聚焦：正文单栏滚动，右栏只完整展开当前批注。', 'ok');
    });
  });
  $$('[data-mode-btn]', workbench).forEach((button) => {
    button.addEventListener('click', () => {
      state.mode = button.dataset.modeBtn;
      if (state.mode === 'browse' && state.composer) {
        state.composer = null;
        pendingFocus = null;
      }
      renderAll();
      scheduleLayout();
    });
  });
  $$('[data-anchor]', workbench).forEach((anchor) => {
    anchor.addEventListener('click', () => handleAnchorClick(anchor));
    anchor.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      handleAnchorClick(anchor);
    });
  });
  primaryBtn.addEventListener('click', () => applyToConversation());
  connectorLayer.addEventListener('click', (event) => {
    const hit = event.target.closest('[data-connector-hit]');
    if (!hit) return;
    selectNote(hit.dataset.connectorHit);
  });
  chatInput.addEventListener('input', () => {
    autoSizeChat();
    hostChat.classList.toggle('has-draft', Boolean(chatInput.value.trim()));
    if (state.batch && !state.batch.frozen && chatInput.value !== state.inputBaseline) {
      freezeAfterManualInput();
    }
  });
  window.addEventListener('resize', scheduleLayout);
  workbenchBody.addEventListener('scroll', () => {
    if (usesFocusRail()) scheduleLayout();
  }, { passive: true });
  docViewport.addEventListener('scroll', () => {
    if (usesLinkedRail()) scheduleLayout();
  }, { passive: true });
  commentRail.addEventListener('scroll', () => {
    if (usesLinkedRail()) scheduleLayout();
  }, { passive: true });
  workbench.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (state.composer) { event.preventDefault(); cancelComposer(); }
      else if (state.editingId) { event.preventDefault(); cancelEdit(); }
    }
  });
  if ('ResizeObserver' in window) {
    const observer = new ResizeObserver(scheduleLayout);
    observer.observe(artifact);
    observer.observe(docViewport);
    observer.observe(commentRail);
  }
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(scheduleLayout);
}

wireEvents();
applyScenario('draft');
