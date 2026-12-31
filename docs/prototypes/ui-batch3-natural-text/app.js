/* UI 第 3 批只读原型：写给 AI 的自然文本。
 * 只演示可见文案、入框/更新/冻结生命周期与选区旁就地输入。
 * 不是生产实现；不连接网络、不读写存储、不调用真实发送。
 */
'use strict';

const TITLE = '季度增长复盘';
const PREFIX = '已有草稿：这部分是用户自己写的，请保留。\n\n';
const PHASE_LABEL = {
  draft: '待添加',
  inserted: '已入框 · 未发送',
  dirty: '已修改 · 待更新',
  frozen: '已冻结 · 只读',
};

const TARGETS = {
  headline: { text: '季度增长复盘：把有效的方法留下来', kind: '标题' },
  cta: { text: '查看下季度行动', kind: '按钮' },
  body: { text: '先把复购守住，再谈新增渠道。', kind: '段落' },
};

const INITIAL_NOTES = [
  {
    id: 'n1',
    number: 1,
    target: 'headline',
    comment: '标题先给出本季度的增长结论，再落到“把有效的方法留下来”，不要让读者读到最后才明白重点。',
  },
  {
    id: 'n2',
    number: 2,
    target: 'cta',
    comment: '按钮没说清下一步会发生什么。改成直接表达动作和结果的短语，比如“查看下季度行动清单”。',
  },
];

const DIRTY_NOTE_COMMENT = '标题先给结论，再落到“把有效的方法留下来”，不要让读者读到最后才明白重点。';

const state = {
  scene: 'draft',
  mode: 'annotate',
  phase: 'draft',
  notes: clone(INITIAL_NOTES),
  selectedNoteId: 'n1',
  baseline: '',
  editingNoteId: null,
  editDraft: '',
  editError: '',
  composerTarget: null,
  composerDraft: '',
  composerError: '',
  focusComposer: false,
  manualEdit: false,
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const workbench = $('#workbench');
const artifact = $('#artifact');
const railList = $('#railList');
const inlineComposer = $('#inlineComposer');
const inlineText = $('#inlineText');
const inlineError = $('#inlineError');
const chatInput = $('#chatInput');
const currentText = $('#currentText');
const proposedText = $('#proposedText');

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function targetText(note) {
  return targetInfo(note).text || '（无可见文字）';
}

function targetKind(note) {
  return targetInfo(note).kind || '元素';
}

function targetInfo(note) {
  return TARGETS[note && note.target] || { text: '', kind: '元素' };
}

/* ── 与生产协议同形的折行与消息生成 ─────────────────────────── */
const CHAT_SEGMENTER = typeof Intl !== 'undefined' && Intl.Segmenter
  ? new Intl.Segmenter('zh', { granularity: 'word' })
  : null;

function chatUnits(text) {
  return [...String(text)].reduce((sum, ch) => sum + (ch.codePointAt(0) <= 0xff ? 0.55 : 1), 0);
}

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

function header(mode, count) {
  if (mode === 'current') return `关于《${TITLE}》，我想调整${count > 1 ? '这几处' : '这一处'}：`;
  return `《${TITLE}》要调整这 ${count} 处：`;
}

function buildMessage(notes, mode = 'proposed') {
  const lines = [header(mode, notes.length), ''];
  notes.forEach((note, index) => {
    const text = targetText(note);
    const target = mode === 'current'
      ? `${targetKind(note)}${text === '（无可见文字）' ? text : `「${text}」`}`
      : (text === '（无可见文字）' ? text : `「${text}」`);
    lines.push(`${index + 1}. ${target}`);
    const comment = wrapForConversation(note.comment || '', 34 - 3.2);
    for (const line of comment) lines.push(`   ${line}`);
  });
  return lines.join('\n');
}

function visibleChars(text) {
  return String(text).replace(/\s/g, '').length;
}

/* ── 渲染 ───────────────────────────────────────────────────── */
function renderAll() {
  renderTargets();
  renderNotes();
  renderInlineComposer();
  renderStatus();
  renderCompare();
  renderControls();
  workbench.dataset.mode = state.mode;
}

function renderTargets() {
  for (const target of $$('.target')) {
    const name = target.dataset.target;
    const notes = state.notes.filter((note) => note.target === name).sort((a, b) => a.number - b.number);
    if (notes.length) target.dataset.noteNumber = notes.map((note) => note.number).join('·');
    else delete target.dataset.noteNumber;
    target.classList.toggle('is-selected', notes.some((note) => note.id === state.selectedNoteId));
  }
}

function renderNotes() {
  const count = state.notes.length;
  $('#railCount').textContent = `${count} 条`;
  const railState = $('#railState');
  railState.dataset.phase = state.phase;
  railState.textContent = PHASE_LABEL[state.phase];
  railList.innerHTML = state.notes
    .slice()
    .sort((a, b) => a.number - b.number)
    .map((note) => {
      const selected = note.id === state.selectedNoteId;
      if (note.id === state.editingNoteId) {
        const error = state.editError
          ? `<p class="note-edit__error" role="alert">${escapeHtml(state.editError)}</p>`
          : '';
        return `<li class="note-card is-selected" data-note-id="${escapeHtml(note.id)}">
          <div class="note-edit">
            <textarea id="edit-${escapeHtml(note.id)}" aria-label="编辑批注 ${note.number}" aria-invalid="${state.editError ? 'true' : 'false'}" spellcheck="false">${escapeHtml(state.editDraft)}</textarea>
            ${error}
            <div class="note-edit__actions">
              <button type="button" class="btn btn--quiet" data-cancel-edit="${escapeHtml(note.id)}">取消</button>
              <button type="button" class="btn btn--primary" data-save-edit="${escapeHtml(note.id)}">保存修改</button>
            </div>
          </div>
        </li>`;
      }
      return `<li class="note-card ${selected ? 'is-selected' : ''}" data-note-id="${escapeHtml(note.id)}">
        <button type="button" class="note-card__pick" data-pick-note="${escapeHtml(note.id)}" aria-label="定位批注 ${note.number}">
          <span class="note-card__head">
            <span class="note-num">${note.number}</span>
            <span class="note-target">目标「${escapeHtml(targetText(note))}」</span>
          </span>
          <span class="note-comment">${escapeHtml(note.comment)}</span>
        </button>
        <div class="note-actions">
          <button type="button" data-edit-note="${escapeHtml(note.id)}" ${state.phase === 'frozen' ? 'disabled' : ''}>编辑</button>
        </div>
      </li>`;
    })
    .join('');
}

function renderInlineComposer() {
  const open = Boolean(state.composerTarget) && state.phase !== 'frozen';
  inlineComposer.hidden = !open;
  if (!open) return;
  inlineText.value = state.composerDraft;
  inlineText.setAttribute('aria-invalid', state.composerError ? 'true' : 'false');
  inlineError.hidden = !state.composerError;
  inlineError.textContent = state.composerError;
  positionInlineComposer();
  if (state.focusComposer) {
    state.focusComposer = false;
    inlineText.focus();
    inlineText.setSelectionRange(inlineText.value.length, inlineText.value.length);
  }
}

function positionInlineComposer() {
  if (!state.composerTarget) return;
  const target = $(`.target[data-target="${state.composerTarget}"]`);
  if (!target) return;
  const targetRect = target.getBoundingClientRect();
  const artifactRect = artifact.getBoundingClientRect();
  const width = inlineComposer.offsetWidth || 292;
  const height = inlineComposer.offsetHeight || 200;
  const leftBase = targetRect.left - (artifactRect.left + artifact.clientLeft) + artifact.scrollLeft;
  const below = targetRect.bottom - (artifactRect.top + artifact.clientTop) + artifact.scrollTop + 8;
  const above = targetRect.top - (artifactRect.top + artifact.clientTop) + artifact.scrollTop - height - 8;
  const maxLeft = Math.max(12, artifact.scrollWidth - width - 12);
  const left = Math.min(Math.max(12, leftBase), maxLeft);
  const maxTop = Math.max(12, artifact.scrollHeight - height - 12);
  const fitsBelow = below + height <= artifact.scrollTop + artifact.clientHeight - 12;
  const top = Math.min(Math.max(12, fitsBelow ? below : above), maxTop);
  inlineComposer.style.left = `${left}px`;
  inlineComposer.style.top = `${top}px`;
}

function renderStatus() {
  $('#footerStatus').textContent = footerStatus();
  const primary = $('#primaryBtn');
  primary.textContent = primaryLabel();
  primary.disabled = state.phase === 'inserted' || state.phase === 'frozen';
  $('#draftBadge').textContent = draftBadge();
  const freeze = $('#chatFreeze');
  freeze.hidden = state.phase !== 'frozen';
  $('#chatHint').textContent = chatHint();
  $('#sendBtn').onclick = () => announce('原型不会发送；真实宿主仍需你手动发送。');
}

function renderCompare() {
  const current = buildMessage(state.notes, 'current');
  const proposed = buildMessage(state.notes, 'proposed');
  currentText.textContent = current;
  proposedText.textContent = proposed;
  currentText.dataset.message = current;
  proposedText.dataset.message = proposed;
  const currentCount = visibleChars(current);
  const proposedCount = visibleChars(proposed);
  $('#currentCount').textContent = `${currentCount} 字`;
  $('#proposedCount').textContent = `${proposedCount} 字`;
  const diff = currentCount - proposedCount;
  if (diff > 0) {
    const pct = Math.round((diff / currentCount) * 100);
    $('#compareDelta').textContent = `减少 ${diff} 字（约 ${pct}%）`;
  } else {
    $('#compareDelta').textContent = '字数持平';
  }
}

function renderControls() {
  for (const button of $$('[data-scene]')) {
    button.setAttribute('aria-pressed', String(button.dataset.scene === state.scene));
  }
  for (const button of $$('button[data-mode]')) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === state.mode));
  }
}

function footerStatus() {
  const n = state.notes.length;
  if (state.phase === 'draft') return `${n} 条批注 · 只加入输入框，不自动发送`;
  if (state.phase === 'inserted') return `${n} 条批注已放入输入框 · 尚未发送`;
  if (state.phase === 'dirty') return '批注已修改 · 输入框仍是旧版本';
  return '输入框已被手动改动 · 这一批已冻结';
}

function primaryLabel() {
  if (state.phase === 'draft') return '添加到对话';
  if (state.phase === 'dirty') return '更新到对话';
  if (state.phase === 'frozen') return '已冻结';
  return '已添加到对话';
}

function draftBadge() {
  if (state.phase === 'draft') return '草稿保留';
  if (state.phase === 'dirty') return '待更新';
  if (state.phase === 'frozen') return '已冻结';
  return '已入框';
}

function chatHint() {
  if (state.phase === 'dirty') return '输入框仍是旧版本，点“更新到对话”原位替换';
  if (state.phase === 'frozen') return '已冻结：请直接在主窗编辑并发送';
  return '只写入输入框，不自动发送';
}

function announce(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.hidden = false;
  window.clearTimeout(announce.timer);
  announce.timer = window.setTimeout(() => { toast.hidden = true; }, 2800);
}

/* ── 场景与生命周期 ─────────────────────────────────────────── */
function resetScene(scene) {
  state.scene = scene;
  state.mode = 'annotate';
  state.notes = clone(INITIAL_NOTES);
  state.selectedNoteId = 'n1';
  state.editingNoteId = null;
  state.editDraft = '';
  state.editError = '';
  state.composerTarget = null;
  state.composerDraft = '';
  state.composerError = '';
  state.focusComposer = false;
  state.manualEdit = false;
  state.phase = 'draft';
  state.baseline = '';

  let value = PREFIX;
  if (scene === 'inserted') {
    state.phase = 'inserted';
    state.baseline = buildMessage(state.notes, 'proposed');
    value = PREFIX + state.baseline;
  } else if (scene === 'dirty') {
    state.notes[0].comment = DIRTY_NOTE_COMMENT;
    state.phase = 'dirty';
    state.baseline = buildMessage(INITIAL_NOTES, 'proposed');
    value = PREFIX + state.baseline;
  } else if (scene === 'frozen') {
    state.phase = 'frozen';
    state.baseline = buildMessage(state.notes, 'proposed');
    value = PREFIX + state.baseline + '\n\n用户补充：请优先处理标题。';
  }
  chatInput.value = value;
  renderAll();
  announce(scene === 'draft' ? '回到待添加：输入框里只保留已有草稿。'
    : scene === 'inserted' ? '已入框：只写入输入框，尚未发送。'
      : scene === 'dirty' ? '已修改：输入框仍是旧版本，等待更新。'
        : '已冻结：主窗输入框已被手动改动，这一批只读。');
}

function setMode(mode) {
  state.mode = mode;
  state.composerTarget = null;
  state.composerDraft = '';
  state.composerError = '';
  state.focusComposer = false;
  renderAll();
}

function selectNote(id, options = {}) {
  if (!state.notes.some((note) => note.id === id)) return;
  state.selectedNoteId = id;
  state.composerTarget = null;
  state.composerDraft = '';
  state.composerError = '';
  state.focusComposer = false;
  renderAll();
  const pick = railList.querySelector(`[data-pick-note="${id}"]`);
  if (pick) {
    pick.scrollIntoView({ block: 'nearest' });
    if (options.focus) pick.focus({ preventScroll: true });
  }
}

function openInlineComposer(targetName) {
  if (state.phase === 'frozen') {
    const existing = state.notes.find((note) => note.target === targetName);
    if (existing) selectNote(existing.id);
    return;
  }
  const sameTarget = state.composerTarget === targetName;
  state.composerTarget = targetName;
  if (!sameTarget) {
    state.composerDraft = '';
    state.composerError = '';
  }
  const existing = state.notes.find((note) => note.target === targetName);
  if (existing) state.selectedNoteId = existing.id;
  state.focusComposer = true;
  renderAll();
}

function closeInlineComposer(options = {}) {
  const targetName = state.composerTarget;
  state.composerTarget = null;
  state.composerDraft = '';
  state.composerError = '';
  state.focusComposer = false;
  renderAll();
  if (options.focusTarget && targetName) {
    $(`.target[data-target="${targetName}"]`)?.focus();
  }
}

function saveInlineNote() {
  if (state.phase === 'frozen' || !state.composerTarget) return;
  const comment = state.composerDraft.trim();
  if (!comment) {
    state.composerError = '请先写下批注，再保存。';
    state.focusComposer = true;
    renderAll();
    return;
  }
  const number = Math.max(0, ...state.notes.map((note) => note.number)) + 1;
  const note = {
    id: `n${number}`,
    number,
    target: state.composerTarget,
    comment,
  };
  state.notes.push(note);
  state.selectedNoteId = note.id;
  if (state.phase === 'inserted' || state.phase === 'dirty') state.phase = 'dirty';
  state.composerTarget = null;
  state.composerDraft = '';
  state.composerError = '';
  state.focusComposer = false;
  renderAll();
  announce(`批注 ${number} 已保存到右栏；还没有写入主窗输入框。`);
}

function handleTargetClick(targetName) {
  if (state.phase === 'frozen') {
    const existing = state.notes.find((note) => note.target === targetName);
    if (existing) selectNote(existing.id);
    return;
  }
  if (state.mode === 'browse') {
    const existing = state.notes.find((note) => note.target === targetName);
    if (existing) selectNote(existing.id);
    return;
  }
  openInlineComposer(targetName);
}

function editNote(id) {
  if (state.phase === 'frozen') return;
  const note = state.notes.find((item) => item.id === id);
  if (!note) return;
  state.editingNoteId = id;
  state.editDraft = note.comment;
  state.editError = '';
  renderAll();
  const textarea = railList.querySelector(`#edit-${CSS.escape(id)}`);
  if (textarea) {
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }
}

function cancelEdit(id) {
  state.editingNoteId = null;
  state.editDraft = '';
  state.editError = '';
  renderAll();
  const pick = railList.querySelector(`[data-pick-note="${id}"]`);
  if (pick) pick.focus({ preventScroll: true });
}

function saveEdit(id) {
  if (state.phase === 'frozen') return;
  const note = state.notes.find((item) => item.id === id);
  if (!note) return;
  const value = state.editDraft.trim();
  if (!value) {
    state.editError = '批注不能为空。';
    renderAll();
    const textarea = railList.querySelector(`#edit-${CSS.escape(id)}`);
    if (textarea) textarea.focus();
    return;
  }
  note.comment = value;
  state.editingNoteId = null;
  state.editDraft = '';
  state.editError = '';
  if (state.phase === 'inserted' || state.phase === 'dirty') state.phase = 'dirty';
  renderAll();
  const editButton = railList.querySelector(`[data-edit-note="${id}"]`);
  if (editButton) editButton.focus({ preventScroll: true });
}

function insertDraft() {
  const message = buildMessage(state.notes, 'proposed');
  const current = chatInput.value;
  let separator = '';
  if (current.trim()) {
    if (current.endsWith('\n\n')) separator = '';
    else if (current.endsWith('\n')) separator = '\n';
    else separator = '\n\n';
  }
  chatInput.value = current + separator + message;
  state.baseline = message;
  state.phase = 'inserted';
  state.manualEdit = false;
  renderAll();
  announce('已把这一批写入主窗输入框；没有发送。');
}

function updateBatch() {
  const old = state.baseline;
  const next = buildMessage(state.notes, 'proposed');
  const current = chatInput.value;
  const first = current.indexOf(old);
  const second = first >= 0 ? current.indexOf(old, first + old.length) : -1;
  if (!old || first < 0 || second !== -1) {
    freezeBatch('输入框里的原批次已不是完整一份，已冻结为只读。');
    return;
  }
  chatInput.value = current.slice(0, first) + next + current.slice(first + old.length);
  state.baseline = next;
  state.phase = 'inserted';
  state.manualEdit = false;
  renderAll();
  announce('已在输入框原位更新这一批，没有重复追加。');
}

function freezeBatch(message) {
  state.phase = 'frozen';
  state.manualEdit = true;
  state.editingNoteId = null;
  state.editDraft = '';
  state.editError = '';
  state.composerTarget = null;
  state.composerDraft = '';
  state.composerError = '';
  state.focusComposer = false;
  renderAll();
  announce(message);
}

function handlePrimary() {
  if (state.phase === 'draft') insertDraft();
  else if (state.phase === 'dirty') updateBatch();
}

/* ── 事件绑定 ───────────────────────────────────────────────── */
for (const target of $$('.target')) {
  target.addEventListener('click', () => handleTargetClick(target.dataset.target));
}

for (const button of $$('[data-scene]')) {
  button.addEventListener('click', () => resetScene(button.dataset.scene));
}

for (const button of $$('button[data-mode]')) {
  button.addEventListener('click', () => setMode(button.dataset.mode));
}

for (const button of $$('[data-theme-btn]')) {
  button.addEventListener('click', () => {
    document.body.dataset.theme = button.dataset.themeBtn;
    for (const other of $$('[data-theme-btn]')) {
      other.setAttribute('aria-pressed', String(other === button));
    }
  });
}

railList.addEventListener('click', (event) => {
  const pick = event.target.closest('[data-pick-note]');
  if (pick) { selectNote(pick.dataset.pickNote, { focus: true }); return; }
  const edit = event.target.closest('[data-edit-note]');
  if (edit) { editNote(edit.dataset.editNote); return; }
  const save = event.target.closest('[data-save-edit]');
  if (save) { saveEdit(save.dataset.saveEdit); return; }
  const cancel = event.target.closest('[data-cancel-edit]');
  if (cancel) { cancelEdit(cancel.dataset.cancelEdit); return; }
});

railList.addEventListener('input', (event) => {
  const textarea = event.target.closest('.note-edit textarea');
  if (!textarea) return;
  state.editDraft = textarea.value;
  if (state.editError) {
    state.editError = '';
    textarea.setAttribute('aria-invalid', 'false');
    const error = textarea.parentElement.querySelector('.note-edit__error');
    if (error) error.remove();
  }
});

railList.addEventListener('keydown', (event) => {
  const textarea = event.target.closest('.note-edit textarea');
  if (!textarea) return;
  const id = state.editingNoteId;
  if (event.key === 'Escape') {
    event.preventDefault();
    if (id) cancelEdit(id);
  } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    if (id) saveEdit(id);
  }
});

inlineText.addEventListener('input', () => {
  state.composerDraft = inlineText.value;
  if (state.composerError) {
    state.composerError = '';
    inlineText.setAttribute('aria-invalid', 'false');
    inlineError.hidden = true;
  }
});

inlineText.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault();
    closeInlineComposer({ focusTarget: true });
  } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    saveInlineNote();
  }
});

$('#inlineCancel').addEventListener('click', () => closeInlineComposer({ focusTarget: true }));
$('#inlineSave').addEventListener('click', () => saveInlineNote());
$('#primaryBtn').addEventListener('click', () => handlePrimary());

chatInput.addEventListener('input', () => {
  if (state.phase === 'inserted' || state.phase === 'dirty') {
    freezeBatch('输入框被手动改动，这一批已冻结为只读。');
  }
});

window.addEventListener('resize', () => positionInlineComposer());

/* 首屏：草稿态。 */
resetScene('draft');
