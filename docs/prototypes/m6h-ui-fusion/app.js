/* M6h UI 宿主融合原型（只读演示，不改动生产代码/数据）。
   交互范围：主题、场景、批注选中、栏内显示方式、浏览/批注、空态入口与“添加到对话”演示。 */

(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  const TARGETS = {
    headline: '季度增长复盘：把有效的方法留下来',
    cta: '查看下季度行动',
    lede: '这不是一份只汇报数字的材料，而是一份决定下一季度如何投入的行动底稿。',
    metricValue: '+37%',
    metricDesc: '来自现有客户的复购增长，交付周期缩短是主要驱动力。',
    section: '增长不是偶然，而是三个动作重复发生。',
    step1: '把交付周期从 18 天压到 12 天。',
    step2: '把复购拆成可回访的客户名单。',
    step3: '每周只复盘一个瓶颈，不改整张表。',
    risk: '不要为了追新增，牺牲已成交客户的交付。',
  };

  const BASE_NOTES = [
    { id: 'n1', number: 1, target: 'headline', comment: '标题开头请直接给出增长结论，不要先铺背景。' },
    { id: 'n2', number: 2, target: 'cta', comment: '这个按钮没有说清下一步会发生什么，请把文案改成直接表达动作和结果的短语。' },
    { id: 'n3', number: 3, target: 'lede', comment: '这段导语可以再短一些，先交代这份底稿要决定什么。' },
    { id: 'n4', number: 4, target: 'metricValue', comment: '这个数字应补上统计口径和时间范围。' },
    { id: 'n5', number: 5, target: 'metricDesc', comment: '这里的行动项需要明确负责人和截止时间。' },
  ];

  const CROWD_NOTES = [
    ...BASE_NOTES,
    { id: 'n6', number: 6, target: 'section', comment: '这个小标题太抽象，直接说下一季度要重复的三个动作。' },
    { id: 'n7', number: 7, target: 'step1', comment: '“18 天压到 12 天”要有来源和时间段，否则读者会当成承诺。' },
    { id: 'n8', number: 8, target: 'step2', comment: '“客户名单”由谁维护、多久更新一次？写成具体动作。' },
    { id: 'n9', number: 9, target: 'step3', comment: '“一个瓶颈”如何选？补一句选择标准。' },
    { id: 'n10', number: 10, target: 'risk', comment: '这是整页最重要的边界，请加粗或独立成段，不要放在页尾小字里。' },
  ];

  const FROZEN_SUFFIX = '\n\n【补充】按钮先不改，等我确认。';

  const state = {
    theme: 'light',
    mode: 'annotate',
    preset: 'five',
    phase: 'draft', // draft | inserted | frozen
    notes: [],
    selectedId: 'n1',
    railMode: 'all', // all | focus
    toastTimer: 0,
    connectorFrame: 0,
  };

  const body = document.body;
  const hostApp = $('#hostApp');
  const hostChat = $('#hostChat');
  const hostWelcome = $('#hostWelcome');
  const chatInput = $('#chatInput');
  const workbench = $('#workbench');
  const workbenchBody = $('#workbenchBody');
  const docViewport = $('#docViewport');
  const artifact = $('#artifact');
  const artifactExtra = $('#artifactExtra');
  const rail = $('#commentRail');
  const railCount = $('#railCount');
  const railState = $('#railState');
  const railNotice = $('#railNotice');
  const railModes = $('#railModes');
  const railIndex = $('#railIndex');
  const railList = $('#railList');
  const railEmpty = $('#railEmpty');
  const emptyCopy = $('#emptyCopy');
  const emptyCta = $('#emptyCta');
  const connectorLayer = $('#connectorLayer');
  const batchStatus = $('#batchStatus');
  const primaryBtn = $('#primaryBtn');
  const toast = $('#toast');
  const versionButton = $('#versionButton');
  const artifactButton = $('#artifactButton');
  const moreButton = $('#moreButton');

  const cloneNotes = (source) => source.map((note) => ({ ...note }));
  const sorted = () => [...state.notes].sort((a, b) => a.number - b.number);
  const getNote = (id) => state.notes.find((note) => note.id === id) || null;
  const isStacked = () => rail.getBoundingClientRect().top >= docViewport.getBoundingClientRect().bottom - 1;
  const usesMultiLayout = () => state.notes.length > 4;
  const visibleNotes = () => state.railMode === 'focus' ? state.notes.filter((note) => note.id === state.selectedId) : sorted();

  function setPreset(preset) {
    state.preset = preset;
    state.mode = 'annotate';
    state.railMode = 'all';
    if (preset === 'empty') {
      state.notes = [];
      state.phase = 'draft';
    } else if (preset === 'ten') {
      state.notes = cloneNotes(CROWD_NOTES);
      state.phase = 'draft';
    } else {
      state.notes = cloneNotes(BASE_NOTES);
      state.phase = preset === 'inserted' ? 'inserted' : preset === 'frozen' ? 'frozen' : 'draft';
    }
    state.selectedId = state.notes[0]?.id || null;
    $$('[data-scenario]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.scenario === preset)));
    render({ resetScroll: true });
  }

  function setMode(mode) {
    state.mode = mode;
    render({ keepScroll: true });
  }

  function setTheme(theme) {
    state.theme = theme;
    body.dataset.theme = theme;
    hostApp.dataset.theme = theme;
    $$('[data-theme-btn]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.themeBtn === theme)));
    scheduleConnectors();
  }

  function selectNote(id, { scrollDoc = true, scrollRail = true, preserveRailScroll = false } = {}) {
    if (!getNote(id)) return;
    state.selectedId = id;
    render({ keepScroll: preserveRailScroll });
    requestAnimationFrame(() => {
      if (scrollRail) {
        const card = railList.querySelector(`.note-card[data-note-id="${id}"]`);
        card?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      if (scrollDoc) {
        const anchor = artifact.querySelector(`.anchor[data-anchor="${getNote(id).target}"]`);
        anchor?.scrollIntoView({ block: 'center', inline: 'nearest' });
      }
      scheduleConnectors();
    });
  }

  function railStateText() {
    if (state.phase === 'inserted') return '已入框';
    if (state.phase === 'frozen') return '已冻结';
    return '待添加';
  }

  function cardHTML(note) {
    const label = TARGETS[note.target] || '未命名位置';
    const frozen = state.phase === 'frozen';
    const selected = note.id === state.selectedId;
    return `
      <article class="note-card${selected ? ' is-selected' : ''}" data-note-id="${note.id}" data-status="${frozen ? 'frozen' : state.phase}" role="listitem" tabindex="0" aria-label="批注 ${note.number}：${escapeHTML(label)}" aria-current="${selected ? 'true' : 'false'}">
        <header class="note-card__head">
          <span class="note-number" aria-hidden="true">${note.number}</span>
          <span class="note-anchor" title="${escapeHTML(label)}">${escapeHTML(label)}</span>
          ${frozen ? '' : `<button type="button" class="note-more" data-note-menu="${note.id}" aria-label="更多操作：批注 ${note.number}" aria-haspopup="menu" aria-expanded="false">⋯</button>`}
        </header>
        <p class="note-card__body">${escapeHTML(note.comment)}</p>
      </article>`;
  }

  function escapeHTML(value) {
    return String(value)
      .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
  }

  function paintAnchors() {
    $$('.anchor', artifact).forEach((anchor) => {
      anchor.classList.remove('has-note', 'is-selected');
      anchor.querySelectorAll('.anchor-flag').forEach((flag) => flag.remove());
      anchor.removeAttribute('aria-label');
      anchor.removeAttribute('aria-current');
    });
    sorted().forEach((note) => {
      const anchor = artifact.querySelector(`.anchor[data-anchor="${note.target}"]`);
      if (!anchor) return;
      anchor.classList.add('has-note');
      anchor.classList.toggle('is-selected', note.id === state.selectedId);
      anchor.setAttribute('aria-label', `批注 ${note.number}：${TARGETS[note.target] || ''}`);
      if (note.id === state.selectedId) anchor.setAttribute('aria-current', 'true');
      const flag = document.createElement('span');
      flag.className = 'anchor-flag';
      flag.setAttribute('aria-hidden', 'true');
      flag.textContent = String(note.number);
      anchor.appendChild(flag);
    });
  }

  function renderRail() {
    const count = state.notes.length;
    const multi = usesMultiLayout();
    railCount.textContent = `${count} 条`;
    railState.hidden = count === 0;
    railState.dataset.state = state.phase;
    railState.textContent = railStateText();

    railNotice.hidden = !(state.phase === 'frozen' && count > 0);
    railNotice.textContent = '这一批已被手动改动，已冻结为只读。请直接在主窗输入框里编辑并发送。';

    railModes.hidden = !multi;
    // 用户确认：完全展开时索引不是必要元素；索引仅在「只看当前」出现，用来切换当前批注。
    const showIndex = multi && state.railMode === 'focus';
    railIndex.hidden = !showIndex;
    railList.hidden = count === 0;
    railEmpty.hidden = count > 0;

    if (count > 0 && state.railMode === 'focus' && !state.notes.some((note) => note.id === state.selectedId)) {
      state.selectedId = state.notes[0].id;
    }

    $$('[data-rail-mode-btn]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.railModeBtn === state.railMode));
    });

    railIndex.innerHTML = showIndex ? sorted().map((note) => `
      <li><button type="button" class="${note.id === state.selectedId ? 'is-selected' : ''}" data-index-note="${note.id}" aria-label="定位批注 ${note.number}" aria-current="${note.id === state.selectedId ? 'true' : 'false'}">${note.number}</button></li>
    `).join('') : '';

    const visible = visibleNotes();
    railList.innerHTML = visible.map(cardHTML).join('');

    if (count === 0) {
      if (state.mode === 'browse') {
        emptyCopy.textContent = '现在处于浏览模式。切到「批注」，在成果上点选文字或元素来写第一条。';
        emptyCta.hidden = false;
      } else {
        emptyCopy.textContent = '在成果上点选文字或元素，写下第一条批注。';
        emptyCta.hidden = true;
      }
    }
  }

  function footerCopy() {
    const count = state.notes.length;
    if (count === 0) return { text: '写一条批注后，可加入对话', label: '添加到对话', disabled: true };
    if (state.phase === 'frozen') return { text: `已冻结 · ${count} 条只读，请直接在主窗编辑并发送`, label: '已冻结', disabled: true };
    if (state.phase === 'inserted') return { text: `已在输入框，可继续修改 · 不会自动发送`, label: '更新到对话', disabled: false };
    return { text: `${count} 条可编辑 · 只加入输入框，不自动发送`, label: '添加到对话', disabled: false };
  }

  function renderFooter() {
    const copy = footerCopy();
    batchStatus.textContent = copy.text;
    primaryBtn.textContent = copy.label;
    primaryBtn.disabled = copy.disabled;
  }

  /* 对话区：只在“已入框 / 已冻结”时出现一份真实可编辑的文本，绝不自动发送。 */
  function wrapConversationLine(text, maxUnits = 25) {
    const units = (value) => [...value].reduce((sum, ch) => sum + (ch.codePointAt(0) <= 0xff ? 0.55 : 1), 0);
    const closing = /^[，。、；：？！）】》」』”’…,.!?;:)]/u;
    const chars = [...String(text).replace(/\s+/g, ' ').trim()];
    const lines = [];
    let line = '';
    let width = 0;
    for (const ch of chars) {
      const chWidth = units(ch);
      if (line && width + chWidth > maxUnits) {
        if (closing.test(ch) && width + chWidth <= maxUnits + 1.6) {
          line += ch;
          width += chWidth;
          continue;
        }
        lines.push(line.trimEnd());
        line = '';
        width = 0;
      }
      line += ch;
      width += chWidth;
    }
    if (line.trim()) lines.push(line.trimEnd());
    return lines.length ? lines : [''];
  }

  function buildConversation(notes) {
    const ordered = [...notes].sort((a, b) => a.number - b.number);
    const lines = [`《季度增长复盘》要调整这 ${ordered.length} 处：`, ''];
    ordered.forEach((note, index) => {
      lines.push(`${index + 1}. 「${TARGETS[note.target] || '未命名位置'}」`);
      wrapConversationLine(note.comment).forEach((line) => lines.push(`   ${line}`));
    });
    return lines.join('\n');
  }

  function renderChat() {
    const hasDraft = (state.phase === 'inserted' || state.phase === 'frozen') && state.notes.length > 0;
    hostChat.classList.toggle('has-draft', hasDraft);
    hostChat.classList.toggle('no-draft', !hasDraft);
    if (hasDraft) {
      let message = buildConversation(state.notes);
      if (state.phase === 'frozen') message += FROZEN_SUFFIX;
      chatInput.value = message;
    } else {
      chatInput.value = '';
    }
    chatInput.style.height = 'auto';
    const max = 430;
    const next = hasDraft ? Math.min(chatInput.scrollHeight, max) : 28;
    chatInput.style.height = `${next}px`;
    if (hasDraft) chatInput.scrollTop = 0;
    const send = $('#hostSend');
    send.style.opacity = chatInput.value.trim() ? '1' : '.45';
  }

  function renderToolbar() {
    $$('[data-mode-btn]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.modeBtn === state.mode));
    });
    workbench.dataset.mode = state.mode;
    workbench.dataset.railMode = state.railMode;
    workbenchBody.dataset.railMode = state.railMode;
  }

  function render({ resetScroll = false, keepScroll = false } = {}) {
    const previousDocScroll = docViewport.scrollTop;
    const previousRailScroll = railList.scrollTop;
    if (!usesMultiLayout()) state.railMode = 'all';
    artifactExtra.hidden = !state.notes.some((note) => ['section', 'step1', 'step2', 'step3', 'risk'].includes(note.target));
    paintAnchors();
    renderToolbar();
    renderRail();
    renderFooter();
    renderChat();
    if (resetScroll) {
      docViewport.scrollTop = 0;
      railList.scrollTop = 0;
    } else if (keepScroll) {
      docViewport.scrollTop = previousDocScroll;
      railList.scrollTop = previousRailScroll;
    }
    scheduleConnectors();
  }

  function scheduleConnectors() {
    cancelAnimationFrame(state.connectorFrame);
    state.connectorFrame = requestAnimationFrame(drawConnectors);
  }

  function drawConnectors() {
    connectorLayer.replaceChildren();
    if (!state.notes.length || isStacked()) return;
    const layerRect = workbenchBody.getBoundingClientRect();
    const railRect = rail.getBoundingClientRect();
    const docRect = docViewport.getBoundingClientRect();
    const listRect = railList.getBoundingClientRect();
    const visible = visibleNotes();
    const frag = document.createDocumentFragment();

    for (const note of visible) {
      const anchor = artifact.querySelector(`.anchor[data-anchor="${note.target}"]`);
      const card = railList.querySelector(`.note-card[data-note-id="${note.id}"]`);
      if (!anchor || !card) continue;
      const rects = [...anchor.getClientRects()].filter((rect) => rect.width > 1 && rect.height > 1);
      const anchorRect = rects[rects.length - 1];
      if (!anchorRect) continue;
      const cardRect = card.getBoundingClientRect();
      if (anchorRect.bottom < docRect.top || anchorRect.top > docRect.bottom) continue;
      if (cardRect.bottom < listRect.top || cardRect.top > listRect.bottom) continue;
      if (cardRect.left < railRect.left || cardRect.right > railRect.right) continue;

      const x1 = anchorRect.right - layerRect.left + 1;
      const y1 = anchorRect.top - layerRect.top + anchorRect.height / 2;
      const x2 = cardRect.left - layerRect.left;
      const y2 = clamp(cardRect.top - layerRect.top + 16, listRect.top - layerRect.top + 6, listRect.bottom - layerRect.top - 6);
      const laneX = Math.max(x1 + 14, railRect.left - layerRect.left - 10);
      const d = `M ${x1.toFixed(2)} ${y1.toFixed(2)} C ${(x1 + 34).toFixed(2)} ${y1.toFixed(2)}, ${laneX.toFixed(2)} ${y2.toFixed(2)}, ${x2.toFixed(2)} ${y2.toFixed(2)}`;
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d);
      path.setAttribute('class', `connector-path${note.id === state.selectedId ? ' is-selected' : ''}`);
      path.setAttribute('data-connector-for', note.id);
      frag.appendChild(path);
    }
    connectorLayer.appendChild(frag);
  }

  function showToast(message) {
    clearTimeout(state.toastTimer);
    toast.textContent = message;
    toast.hidden = false;
    state.toastTimer = setTimeout(() => { toast.hidden = true; }, 2200);
  }

  function closeNoteMenu() {
    $$('.note-menu').forEach((menu) => menu.remove());
    $$('[data-note-menu]').forEach((button) => button.setAttribute('aria-expanded', 'false'));
  }

  function openNoteMenu(noteId, trigger) {
    const existing = $('.note-menu');
    const wasOpenForSame = existing?.dataset.menuFor === noteId;
    closeNoteMenu();
    if (wasOpenForSame) return;
    const menu = document.createElement('div');
    menu.className = 'note-menu';
    menu.dataset.menuFor = noteId;
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', '批注操作');
    menu.innerHTML = `
      <button type="button" role="menuitem" data-menu-action="edit">编辑批注</button>
      <button type="button" role="menuitem" data-menu-action="exclude">不纳入本批</button>
      <button type="button" role="menuitem" data-menu-action="delete" class="danger">删除批注</button>`;
    document.body.appendChild(menu);
    const rect = trigger.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const left = clamp(rect.right - menuRect.width, 8, window.innerWidth - menuRect.width - 8);
    let top = rect.bottom + 4;
    if (top + menuRect.height > window.innerHeight - 8) top = rect.top - menuRect.height - 4;
    menu.style.left = `${left}px`;
    menu.style.top = `${Math.max(8, top)}px`;
    trigger.setAttribute('aria-expanded', 'true');
    menu.addEventListener('click', (event) => {
      const item = event.target.closest('[data-menu-action]');
      if (!item) return;
      closeNoteMenu();
      showToast('原型演示：更多批注操作沿用现有生产交互');
    });
  }

  /* 事件：原型控制 */
  $$('[data-theme-btn]').forEach((button) => button.addEventListener('click', () => setTheme(button.dataset.themeBtn)));
  $$('[data-scenario]').forEach((button) => button.addEventListener('click', () => setPreset(button.dataset.scenario)));

  /* 事件：工作台 */
  $$('[data-mode-btn]').forEach((button) => button.addEventListener('click', () => setMode(button.dataset.modeBtn)));
  $$('[data-rail-mode-btn]').forEach((button) => button.addEventListener('click', () => {
    state.railMode = button.dataset.railModeBtn;
    render({ keepScroll: true });
    requestAnimationFrame(() => {
      if (state.selectedId) railList.querySelector('.note-card.is-selected')?.scrollIntoView({ block: 'nearest' });
      scheduleConnectors();
    });
  }));

  railIndex.addEventListener('click', (event) => {
    const button = event.target.closest('[data-index-note]');
    if (button) selectNote(button.dataset.indexNote);
  });
  railList.addEventListener('click', (event) => {
    const more = event.target.closest('[data-note-menu]');
    if (more) {
      event.stopPropagation();
      openNoteMenu(more.dataset.noteMenu, more);
      return;
    }
    const card = event.target.closest('.note-card');
    if (card) selectNote(card.dataset.noteId, { preserveRailScroll: true });
  });
  railList.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const card = event.target.closest('.note-card');
    if (!card || event.target.closest('button')) return;
    event.preventDefault();
    selectNote(card.dataset.noteId, { preserveRailScroll: true });
  });

  artifact.addEventListener('click', (event) => {
    const anchor = event.target.closest('.anchor.has-note');
    if (!anchor) return;
    const note = state.notes.find((item) => item.target === anchor.dataset.anchor);
    if (note) selectNote(note.id, { scrollDoc: false, preserveRailScroll: true });
  });
  artifact.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const anchor = event.target.closest('.anchor.has-note');
    if (!anchor) return;
    event.preventDefault();
    const note = state.notes.find((item) => item.target === anchor.dataset.anchor);
    if (note) selectNote(note.id, { scrollDoc: false, preserveRailScroll: true });
  });

  emptyCta.addEventListener('click', () => setMode('annotate'));
  primaryBtn.addEventListener('click', () => {
    if (primaryBtn.disabled) return;
    if (state.phase === 'draft') {
      state.phase = 'inserted';
      render({ keepScroll: true });
      showToast('已写入输入框，尚未发送（原型演示）');
    } else if (state.phase === 'inserted') {
      showToast('已更新到对话（原型演示，不会自动发送）');
    }
  });

  versionButton.addEventListener('click', () => {
    versionButton.setAttribute('aria-expanded', 'true');
    showToast('版本面板沿用现有生产实现（原型不展开）');
    setTimeout(() => versionButton.setAttribute('aria-expanded', 'false'), 900);
  });
  artifactButton.addEventListener('click', () => {
    artifactButton.setAttribute('aria-expanded', 'true');
    showToast('成果切换沿用现有生产实现（原型不展开）');
    setTimeout(() => artifactButton.setAttribute('aria-expanded', 'false'), 900);
  });
  moreButton.addEventListener('click', () => {
    moreButton.setAttribute('aria-expanded', 'true');
    showToast('更多操作沿用现有生产实现（原型不展开）');
    setTimeout(() => moreButton.setAttribute('aria-expanded', 'false'), 900);
  });
  $('#hostSend').addEventListener('click', () => {
    if (chatInput.value.trim()) showToast('原型只演示批注界面，不会真正发送');
  });

  document.addEventListener('click', (event) => {
    if (!event.target.closest('.note-menu') && !event.target.closest('[data-note-menu]')) closeNoteMenu();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeNoteMenu();
  });
  docViewport.addEventListener('scroll', scheduleConnectors, { passive: true });
  railList.addEventListener('scroll', scheduleConnectors, { passive: true });
  window.addEventListener('resize', scheduleConnectors);

  setTheme('light');
  setPreset('five');
})();
