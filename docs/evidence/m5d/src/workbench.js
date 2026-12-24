/* M5d 单窗右栏评审工作台（Shadow DOM 内的原生 DOM 交互）
   沿用 M5b 的批注对象、原位气泡、编号/批注卡双向定位、同锚多条错开、栏内编辑、
   确认/重开；新增「纳入本批 / 提交本批」以及按 noteId 显示 AI 回执。 */
function createWorkbenchApp(shadowRoot, bridge) {
  const doc = shadowRoot.ownerDocument;
  const win = doc.defaultView;
  const STACK_STEP = 30;
  const STACK_COLUMNS = 3;
  const $ = (selector, root = shadowRoot) => root.querySelector(selector);
  const $$ = (selector, root = shadowRoot) => [...root.querySelectorAll(selector)];
  const byId = (id) => shadowRoot.getElementById(id);
  const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));
  const textHtml = (value) => escapeHtml(value).replace(/\r?\n/g, '<br>');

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

  const STATUS_LABEL = { draft: '待发送', sending: '提交中', sent: '待回应', waiting: '待确认', resolved: '已解决' };
  const SUMMARY_LABEL = { draft: '待发送', sending: '提交中', sent: '待回应', waiting: '待确认', resolved: '已解决' };

  let announceTimer = 0;
  let state = bridge.getState();
  let destroyed = false;

  const getState = () => bridge.getState();
  const getTarget = (targetId) => $(`[data-mark-target="${targetId}"]`);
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

  shadowRoot.innerHTML = `
    <style>${bridge.css}</style>
    <div class="m5d-shell" lang="zh-CN">
      <section class="window review-window" aria-label="共享案台评审工作台">
        <div class="review-toolbar">
          <div class="doc-identity">
            <span class="doc-monogram" aria-hidden="true">青</span>
            <div class="doc-identity__text">
              <strong>青禾社区花园 · 秋季开放日</strong>
              <span>qinghe-garden.html · 隔离原型</span>
            </div>
          </div>
          <div class="review-toolbar__right">
            <span class="version-pill">第 4 版 · 当前</span>
            <span class="mode-pill"><i aria-hidden="true"></i>选元素</span>
          </div>
        </div>

        <div class="review-body">
          <div class="doc-pane" id="docPane">
            <div class="doc-scroll" id="docScroll" tabindex="0" role="region" aria-label="成果阅读区，点击高亮元素可添加批注">
              <div class="doc-content" id="docContent">
                <article class="artifact" id="artifact" aria-label="青禾社区花园秋季开放日页面">
                  <header class="site-head">
                    <div class="site-brand">
                      <span class="site-mark" aria-hidden="true">青</span>
                      <span><strong>青禾社区花园</strong><small>QINGHE GARDEN</small></span>
                    </div>
                    <span class="site-season">2026 · 秋</span>
                  </header>

                  <section class="hero" aria-labelledby="heroTitle">
                    <p class="hero-kicker"><span>10 月 18 日</span>周六 · 10:00—16:00</p>
                    <h1 class="hero-title" id="heroTitle"><button type="button" class="hero-title__button mark-target" data-mark-target="headline" aria-label="首屏主标题：把一小块空地，种成大家的四季花园。点击添加批注">把一小块空地，<br>种成大家的四季花园。</button></h1>
                    <p class="hero-lede mark-target" data-mark-target="lead" tabindex="0" role="button" aria-label="首屏导语，点击添加批注">这个秋天，来和邻居们一起翻土、育苗、做一张属于社区的长椅。带上孩子，也带上你想种下的第一颗种子。</p>
                    <div class="hero-actions">
                      <button type="button" class="primary-cta mark-target" data-mark-target="cta" aria-label="主行动按钮：立即报名，点击添加批注">立即报名</button>
                      <span class="text-link">看看当天安排 <span aria-hidden="true">→</span></span>
                    </div>
                    <div class="hero-leaf hero-leaf--one" aria-hidden="true"></div>
                    <div class="hero-leaf hero-leaf--two" aria-hidden="true"></div>
                  </section>

                  <section class="stats" aria-label="关键信息">
                    <div class="stat mark-target" data-mark-target="metric" tabindex="0" role="button" aria-label="首个数据指标：24 组家庭种植位，点击添加批注">
                      <strong>24 组</strong><span>家庭种植位</span>
                    </div>
                    <div class="stat"><strong>6 场</strong><span>周末工作坊</span></div>
                    <div class="stat"><strong>3 个</strong><span>共享工具柜</span></div>
                  </section>

                  <section class="agenda-section" aria-labelledby="agendaTitle">
                    <div class="section-head"><h2 id="agendaTitle">当天的安排</h2><span>10 月 18 日 · 周六</span></div>
                    <div class="agenda mark-target" data-mark-target="schedule" tabindex="0" role="button" aria-label="开放日安排，点击添加批注">
                      <div class="agenda-row"><time>10:30</time><div><strong>一起搭香草架</strong><span>把旧木条变成阳台上的小菜园。</span></div></div>
                      <div class="agenda-row"><time>13:30</time><div><strong>长椅彩绘与合影</strong><span>把名字写在椅背上，留给下一个秋天。</span></div></div>
                      <div class="agenda-row"><time>15:30</time><div><strong>交换种子与下午茶</strong><span>带一包你想分享的种子来。</span></div></div>
                    </div>
                  </section>

                  <blockquote class="neighbor-quote">
                    <p>“以前这块空地总是堆着东西。现在每天下楼，都想去看看我种的那一排薄荷。”</p>
                    <footer>林阿姨 · 3 号楼</footer>
                  </blockquote>

                  <footer class="site-foot"><span>青禾社区花园 · 把四季种在家门口</span><span>报名截止 10 月 15 日</span></footer>
                </article>

                <div class="pins-layer" id="pinsLayer" role="group" aria-label="成果上的批注编号"></div>
                <div class="inline-composer" id="composer" role="group" aria-label="原位批注编辑器" hidden></div>
              </div>
            </div>
          </div>

          <aside class="notes-rail" aria-label="批注栏">
            <header class="rail-head">
              <div><span class="rail-kicker">REVIEW NOTES · M5d</span><h2>这版上的批注</h2></div>
              <span class="rail-total" id="railTotal">0 条</span>
            </header>
            <div class="rail-summary" id="railSummary"></div>
            <div class="batch-bar" id="batchBar" data-state="draft" role="status" hidden></div>
            <ol class="rail-list" id="notesList" role="list" aria-label="批注列表"></ol>
            <p class="rail-footer">点成果上的编号看批注；点「定位」回到元素。勾选后「提交本批」会真实发送到当前会话，回执按编号回到对应卡片。</p>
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
  }

  /* ── 成果上的编号 ───────────────────────────────────── */

  function renderPins() {
    const layer = byId('pinsLayer');
    const s = getState();
    layer.innerHTML = sortedNotes().map((note) => {
      const selected = note.id === s.selectedId;
      return `<button type="button" class="pin${selected ? ' is-selected' : ''}" data-action="select-note" data-note-id="${note.id}" data-target-id="${note.targetId}" data-status="${note.status}" data-focus-key="pin-${note.id}" aria-pressed="${selected}" aria-label="批注 ${note.number}，${escapeHtml(note.label)}，${statusLabel(note)}。点击在批注栏查看"><span>${note.number}</span></button>`;
    }).join('');

    const activeTargetIds = new Set();
    if (s.composer) activeTargetIds.add(s.composer.targetId);
    if (s.selectedId) {
      const selected = getNote(s.selectedId);
      if (selected) activeTargetIds.add(selected.targetId);
    }
    $$('.mark-target').forEach((target) => {
      target.classList.toggle('is-targeted', activeTargetIds.has(target.dataset.markTarget));
    });
    positionPins();
  }

  function positionPins() {
    if (destroyed) return;
    const layer = byId('pinsLayer');
    const content = byId('docContent');
    if (!layer || !content) return;
    const contentRect = content.getBoundingClientRect();
    const counts = new Map();
    for (const pin of $$('.pin', layer)) {
      const note = getNote(pin.dataset.noteId);
      const target = note ? getTarget(note.targetId) : null;
      if (!note || !target) { pin.hidden = true; continue; }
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

  /* ── 原位批注气泡 ───────────────────────────────────── */

  function renderComposer() {
    const composer = byId('composer');
    const s = getState();
    if (!s.composer) {
      composer.hidden = true;
      composer.innerHTML = '';
      return;
    }
    const target = TARGETS[s.composer.targetId] || { label: '元素', placeholder: '', quick: [] };
    const hasError = Boolean(s.composer.error);
    const error = hasError
      ? `<p class="inline-composer__error" id="composerError" role="alert">${escapeHtml(s.composer.error)}</p>`
      : '';
    composer.hidden = false;
    composer.innerHTML = `
      <div class="inline-composer__head">
        <span class="inline-composer__title"><i aria-hidden="true"></i>批注 · ${escapeHtml(target.label)}</span>
        <span class="inline-composer__esc">Esc 取消</span>
      </div>
      <label class="inline-composer__label" for="composerText">写下这个元素的问题，保存后加入右侧批注栏，待随本批发送</label>
      <textarea id="composerText" placeholder="${escapeHtml(target.placeholder)}" aria-describedby="composerHint${hasError ? ' composerError' : ''}"${hasError ? ' aria-invalid="true"' : ''}>${escapeHtml(s.composer.text)}</textarea>
      ${error}
      <div class="inline-composer__chips" aria-label="常用说法">
        ${target.quick.map((quick) => `<button type="button" class="chip" data-quick-text="${escapeHtml(quick)}">${escapeHtml(quick)}</button>`).join('')}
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
    const target = getTarget(s.composer.targetId);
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
      if (draft.composer) { draft.composer.targetId = targetId; draft.composer.error = ''; }
      else draft.composer = { targetId, text: '', error: '' };
      draft.selectedId = null;
    });
    win.requestAnimationFrame(() => focusComposer());
  }

  function closeComposer({ focusTarget = false } = {}) {
    const previousTarget = getState().composer && getState().composer.targetId;
    bridge.update((draft) => { draft.composer = null; });
    if (focusTarget && previousTarget) getTarget(previousTarget)?.focus({ preventScroll: true });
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
    const targetId = s.composer.targetId;
    const newNumber = s.nextNumber;
    let newId = '';
    bridge.update((draft) => {
      const number = draft.nextNumber;
      draft.nextNumber += 1;
      const note = {
        id: `n-${draft.generation}-${number}`,
        number,
        targetId,
        label: TARGETS[targetId].label,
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
        <textarea id="noteEditText" rows="3" placeholder="${escapeHtml(TARGETS[note.targetId].placeholder)}" aria-describedby="noteEditHint${hasError ? ' noteEditError' : ''}"${hasError ? ' aria-invalid="true"' : ''}>${escapeHtml(s.editingText)}</textarea>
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
      list.innerHTML = '<li class="rail-empty" tabindex="-1"><span class="rail-empty__glyph" aria-hidden="true">＋</span><strong>这版还没有批注</strong><p>点上方成果里带虚线的元素，写下第一条；再回本栏提交本批。</p></li>';
      list.scrollTop = 0;
      return;
    }
    list.innerHTML = notes.map((note) => {
      const selected = note.id === s.selectedId;
      const editing = note.id === s.editingId;
      const body = editing ? editorHtml(note)
        : `<p class="note-card__comment">${textHtml(note.comment)}</p>${replyHtml(note)}${actionsHtml(note)}`;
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
    const active = shadowRoot.activeElement;
    if (!active) return null;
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

  function renderAll() {
    if (destroyed) return;
    const snapshot = captureFocus();
    const railScroll = byId('notesList').scrollTop;
    renderPins();
    renderNotes(railScroll);
    renderComposer();
    renderBatchBar();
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
      revealTarget(note.targetId);
      announce(`已定位批注 ${note.number}：${note.label}`);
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
      case 'submit-batch': bridge.submitBatch(); break;
      default: break;
    }
  }

  /* ── 事件 ───────────────────────────────────────────── */

  shadowRoot.addEventListener('click', (event) => {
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
      composer.text = quick.dataset.quickText;
      composer.error = '';
      bridge.touch();
      win.requestAnimationFrame(() => focusComposer());
      return;
    }
    const target = event.target.closest('[data-mark-target]');
    if (target) openComposer(target.dataset.markTarget);
  });

  shadowRoot.addEventListener('change', (event) => {
    const input = event.target.closest('[data-action="toggle-include"]');
    if (!input) return;
    const noteId = input.dataset.noteId;
    bridge.update((draft) => {
      const current = draft.notes.find((item) => item.id === noteId);
      if (current && current.status === 'draft') current.include = !!input.checked;
    });
  });

  shadowRoot.addEventListener('keydown', (event) => {
    const target = event.target.closest && event.target.closest('[data-mark-target]');
    if (target && target.tagName !== 'BUTTON' && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      openComposer(target.dataset.markTarget);
      return;
    }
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

  shadowRoot.addEventListener('input', (event) => {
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
    }
  });

  let resizeFrame = 0;
  const onResize = () => {
    win.cancelAnimationFrame(resizeFrame);
    resizeFrame = win.requestAnimationFrame(() => { positionPins(); positionComposer(); });
  };
  win.addEventListener('resize', onResize);
  let resizeObserver = null;
  try {
    resizeObserver = new win.ResizeObserver(onResize);
    resizeObserver.observe(byId('docPane'));
    resizeObserver.observe(byId('docContent'));
    resizeObserver.observe(byId('notesList'));
  } catch { /* older Chromium fallback to window resize */ }
  if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(() => { positionPins(); positionComposer(); }).catch(() => {});

  const unsubscribe = bridge.subscribe(() => {
    if (destroyed) return;
    state = bridge.getState();
    renderAll();
  });

  renderAll();

  return {
    destroy() {
      destroyed = true;
      unsubscribe();
      win.clearTimeout(announceTimer);
      win.cancelAnimationFrame(resizeFrame);
      win.removeEventListener('resize', onResize);
      if (resizeObserver) resizeObserver.disconnect();
    },
  };
}
