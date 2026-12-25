/* 共享案台 M3：全画布 + 按需工具坞 + 驻留指认条。
   本壳不读取或改写成果内容；所有修改都经父级白名单 API 完成。 */
(function () {
  'use strict';

  var CHANNEL = 'dsh-workbench-m2';
  var params = new URLSearchParams(window.location.search);
  var REV = params.get('rev') || '';
  var ENTRY = params.get('entry') || '';
  var $ = function (id) { return document.getElementById(id); };

  var workbench = $('workbench');
  var frame = $('artifact');
  var loadingCard = $('loadingCard');
  var launcher = $('dockLauncher');
  var launcherLabel = $('launcherLabel');
  var launcherDot = $('launcherDot');
  var dock = $('dock');
  var controlCluster = $('controlCluster');
  var versionTrigger = $('versionTrigger');
  var versionTriggerLabel = $('versionTriggerLabel');
  var dockVersionButton = $('dockVersionButton');
  var dockVersionLabel = $('dockVersionLabel');
  var versionPopover = $('versionPopover');
  var versionPopoverTitle = $('versionPopoverTitle');
  var versionClose = $('versionClose');
  var versionList = $('versionList');
  var versionSaveNote = $('versionSaveNote');
  var versionRetention = $('versionRetention');
  var versionContext = $('versionContext');
  var versionContextTrigger = $('versionContextTrigger');
  var versionContextEyebrow = $('versionContextEyebrow');
  var versionContextTitle = $('versionContextTitle');
  var versionContextDetail = $('versionContextDetail');
  var versionCompare = $('versionCompare');
  var versionBack = $('versionBack');
  var versionDiff = $('versionDiff');
  var versionUnavailableOpen = $('versionUnavailableOpen');
  var versionUnavailableBack = $('versionUnavailableBack');
  var versionUnavailableTitle = $('versionUnavailableTitle');
  var versionUnavailableCopy = $('versionUnavailableCopy');
  var artifactTrigger = $('artifactTrigger');
  var dockArtifactName = $('dockArtifactName');
  var dockArtifactMeta = $('dockArtifactMeta');
  var artifactMenu = $('artifactMenu');
  var artifactRows = $('artifactRows');
  var artifactCount = $('artifactCount');
  var moreTrigger = $('moreTrigger');
  var moreMenu = $('moreMenu');
  var autoUpdateSwitch = $('autoUpdateSwitch');
  var menuRevision = $('menuRevision');
  var menuViewedRevision = $('menuViewedRevision');
  var menuNote = $('menuNote');
  var revisionNotice = $('revisionNotice');
  var revisionDetail = $('revisionDetail');
  var updateLater = $('updateLater');
  var updateNow = $('updateNow');
  var selectionBar = $('selectionBar');
  var selectionTag = $('selectionTag');
  var selectionTitle = $('selectionTitle');
  var selectionStatus = $('selectionStatus');
  var selectionExcerpt = $('selectionExcerpt');
  var selectionPrimary = $('selectionPrimary');
  var selectionPrimaryLabel = $('selectionPrimaryLabel');
  var insertedConfirm = $('insertedConfirm');
  var selectionDismiss = $('selectionDismiss');
  var selectionDetailsToggle = $('selectionDetailsToggle');
  var selectionDetails = $('selectionDetails');
  var selectionSelector = $('selectionSelector');
  var selectionFullExcerpt = $('selectionFullExcerpt');
  var selectionFootnote = $('selectionFootnote');
  var selectionAnnotate = $('selectionAnnotate');
  var annotationPins = $('annotationPins');
  var annotationComposer = $('annotationComposer');
  var annotationComposerLabel = $('annotationComposerLabel');
  var annotationComposerExcerpt = $('annotationComposerExcerpt');
  var annotationComposerText = $('annotationComposerText');
  var annotationComposerError = $('annotationComposerError');
  var annotationComposerSave = $('annotationComposerSave');
  var annotationComposerCancel = $('annotationComposerCancel');
  var connectionError = $('connectionError');
  var connectionTitle = $('connectionTitle');
  var connectionCopy = $('connectionCopy');
  var errorRetry = $('errorRetry');
  var errorRepair = $('errorRepair');
  var errorDismiss = $('errorDismiss');
  var toast = $('toast');
  var toastText = $('toastText');
  var live = $('live');
  var hoverBox = $('hoverBox');
  var hoverLabel = $('hoverLabel');
  var selLayer = $('selLayer');
  var modeButtons = Array.prototype.slice.call(document.querySelectorAll('.mode-btn'));
  var historyHost = $('historyHost');
  var historyFrame = $('historyFrame');
  var historyLoading = $('historyLoading');
  var historyUnavailable = $('historyUnavailable');
  var historyUnavailableReason = $('historyUnavailableReason');

  var S = {
    artifactId: '', revision: REV, viewedRevision: REV, entryName: ENTRY,
    artifacts: [], paused: false, busy: null, pendingUpdate: null,
    selected: null, stale: null, notice: '', connection: null,
    versions: null, versionPolicy: null, annotations: [],
  };
  var L = {
    ready: false, mode: 'browse', selection: null, selectionReceipt: null,
    selectionPending: false, preSelectionReceipt: null, detailsOpen: false, dockOpen: false, dockPinned: false,
    menu: null, confirmRemoveId: null, dismissedStale: null, connectionDismissed: '',
    hoverTarget: null, lastNotice: '', toastTimer: 0, dockTimer: 0, overlayRaf: 0, textRaf: 0,
    childDoc: null, childWin: null, listeningDoc: null, listeners: null, parentSeen: false,
    versionView: null, versionPanelOpen: false, versionPanelOpener: null, versionPanelTrigger: null,
    currentReturn: null, versionOldScroll: null, versionListSignature: '',
    versionRequest: 0, versionDiffActiveKey: '', versionDiffCache: {}, versionFocusAfter: null,
    composer: null,
  };

  function normalizeText(value) {
    return String(value == null ? '' : value).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function truncate(value, max) {
    var text = normalizeText(value || '');
    return text.length > max ? text.slice(0, max - 1) + '…' : text;
  }
  function shortRev(value) { return value ? String(value).slice(0, 13) : '—'; }
  function setLive(text) { live.textContent = text; }
  function post(payload) {
    if (window.parent === window) return;
    payload.channel = CHANNEL;
    window.parent.postMessage(payload, '*');
  }
  function sendAction(action, extra) {
    var message = { type: 'action', action: action };
    if (extra) Object.keys(extra).forEach(function (key) { message[key] = extra[key]; });
    post(message);
  }
  function isConnectionBlocking() { return Boolean(S.connection); }

  // ── 与成果的 DOM 交互（只读测量；不改写成果内容）──────────────────
  function cssPath(element) {
    if (!element || element.nodeType !== 1) return '';
    var doc = element.ownerDocument;
    if (element === doc.documentElement) return 'html';
    var parts = [];
    var current = element;
    while (current && current.nodeType === 1) {
      if (current === doc.documentElement) { parts.unshift('html'); break; }
      if (current.id) {
        var idSelector = '#' + CSS.escape(current.id);
        var unique = false;
        try { unique = doc.querySelectorAll(idSelector).length === 1; } catch (e) { unique = false; }
        if (unique) { parts.unshift(idSelector); break; }
      }
      if (current === doc.body) { parts.unshift('body'); break; }
      var tag = current.localName;
      var index = 1;
      var sibling = current.previousElementSibling;
      while (sibling) {
        if (sibling.localName === tag) index += 1;
        sibling = sibling.previousElementSibling;
      }
      parts.unshift(tag + ':nth-of-type(' + index + ')');
      current = current.parentElement;
    }
    return parts.join(' > ');
  }
  function elementText(element) {
    try {
      return element.getAttribute('aria-label') || element.getAttribute('alt')
        || (element.innerText != null ? element.innerText : element.textContent) || '';
    } catch (e) { return ''; }
  }
  function nearestLocatable(node) {
    var el = node && node.nodeType === 1 ? node : (node && node.parentElement);
    while (el && el.nodeType === 1) {
      var selector = cssPath(el);
      if (selector) return el;
      el = el.parentElement;
    }
    return null;
  }
  function rectOf(node) {
    var r = node.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  }
  function rangeRects(range) {
    var rects;
    try { rects = range.getClientRects(); } catch (e) { return []; }
    return Array.prototype.slice.call(rects).filter(function (r) {
      return r.width > 0 && r.height > 0 && isFinite(r.left) && isFinite(r.top);
    }).slice(0, 200).map(function (r) { return { x: r.left, y: r.top, width: r.width, height: r.height }; });
  }
  function clearLocalSelection(removeNative) {
    L.selection = null;
    L.selectionReceipt = null;
    L.selectionPending = false;
    L.preSelectionReceipt = null;
    L.detailsOpen = false;
    if (removeNative && L.childWin) {
      try { L.childWin.getSelection().removeAllRanges(); } catch (e) { /* 忽略 */ }
    }
    drawOverlay();
    renderSelection();
  }
  function publicSelection() {
    var s = L.selection;
    if (!s) return null;
    return {
      kind: s.kind,
      selector: truncate(s.selector, 300),
      tag: s.kind === 'element' ? s.tag : null,
      label: truncate(s.label || '', 120) || null,
      excerpt: truncate(s.excerpt || '', 600) || null,
    };
  }
  function publishSelection() {
    var sel = publicSelection();
    if (!sel) return;
    L.selectionPending = true;
    L.preSelectionReceipt = S.selected ? S.selected.receipt : null;
    L.selectionReceipt = null;
    post({ type: 'selection', selection: sel });
  }
  function selectElement(element) {
    if (!element || element.nodeType !== 1) return;
    var raw = elementText(element);
    L.selection = {
      kind: 'element', node: element, selector: cssPath(element), tag: element.localName,
      label: truncate(raw, 120), excerpt: truncate(raw, 600),
    };
    L.selectionPending = true;
    L.preSelectionReceipt = S.selected ? S.selected.receipt : null;
    L.selectionReceipt = null;
    L.detailsOpen = false;
    L.hoverTarget = null;
    L.dockOpen = false; L.dockPinned = false; L.menu = null;
    drawOverlay(); renderAll(); publishSelection();
  }
  function captureTextSelection() {
    L.textRaf = 0;
    if (!L.ready || L.mode !== 'text' || !L.childWin) return;
    var selection = L.childWin.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
    var range = selection.getRangeAt(0);
    var text = normalizeText(selection.toString());
    if (!text) return;
    if (rangeRects(range).length === 0) return;
    var anchor = nearestLocatable(range.startContainer);
    L.selection = {
      kind: 'text', range: range.cloneRange(), selector: anchor ? cssPath(anchor) : '',
      tag: anchor ? anchor.localName : null, label: truncate(text, 120), excerpt: truncate(text, 600),
    };
    L.selectionPending = true;
    L.preSelectionReceipt = S.selected ? S.selected.receipt : null;
    L.selectionReceipt = null;
    L.detailsOpen = false;
    L.dockOpen = false; L.dockPinned = false; L.menu = null;
    drawOverlay(); renderAll(); publishSelection();
  }
  function scheduleTextCapture() {
    if (L.textRaf) return;
    L.textRaf = window.requestAnimationFrame(function () { L.textRaf = 0; captureTextSelection(); });
  }

  // ── M6c：批注复用案台选区；编辑器贴着画布，不由抽屉或另一套模式触发 ──
  function openAnnotationComposer() {
    if (!S.selected || S.busy || isConnectionBlocking() || S.stale) return;
    if (L.composer && L.composer.receipt === S.selected.receipt) {
      annotationComposerText.focus({ preventScroll: true });
      return;
    }
    var selected = S.selected;
    L.composer = {
      receipt: selected.receipt, selector: selected.selector, kind: selected.kind,
      tag: selected.tag || '', label: selected.label || '', excerpt: selected.excerpt || '', text: '',
    };
    annotationComposerError.hidden = true;
    renderComposer();
    annotationComposerText.focus({ preventScroll: true });
    setLive('批注编辑框已打开。写下批注后保存；不会自动发送。');
  }
  function closeAnnotationComposer(focusSelection) {
    if (!L.composer) return;
    L.composer = null;
    annotationComposerError.hidden = true;
    renderComposer();
    if (focusSelection) selectionBar.focus({ preventScroll: true });
  }
  function saveAnnotation() {
    var c = L.composer;
    if (!c) return;
    var comment = annotationComposerText.value.replace(/\s+/g, ' ').trim();
    if (!comment) {
      annotationComposerError.hidden = false;
      annotationComposerText.focus({ preventScroll: true });
      setLive('批注还是空的，请先写一句具体的内容。');
      return;
    }
    sendAction('annotation-create', {
      anchor: {
        selector: c.selector,
        tag: c.tag || '',
        label: c.label || (c.kind === 'text' ? '选中的文字' : (c.tag || '元素')),
        excerpt: c.excerpt || '',
      },
      comment: comment.slice(0, 20000),
    });
    L.composer = null;
    annotationComposerError.hidden = true;
    renderComposer();
    setLive('批注已保存到右侧批注列表。');
  }
  function renderComposer() {
    if (!annotationComposer) return;
    var c = L.composer;
    if (!c) { annotationComposer.hidden = true; return; }
    annotationComposer.hidden = false;
    annotationComposerLabel.textContent = c.kind === 'text'
      ? '选中的文字' : (c.label || c.tag || '元素');
    annotationComposerExcerpt.textContent = c.excerpt ? '“' + truncate(c.excerpt, 150) + '”' : '（此元素无文字）';
    if (annotationComposerText.value !== c.text) annotationComposerText.value = c.text;
  }
  function renderAnnotationPins() {
    if (!annotationPins) return;
    annotationPins.replaceChildren();
    if (!L.ready || !L.childDoc || L.versionView || !S.annotations.length) return;
    S.annotations.forEach(function (note) {
      if (!note || typeof note.selector !== 'string' || !note.selector) return;
      var node = null;
      try { node = L.childDoc.querySelector(note.selector); } catch (e) { node = null; }
      if (!node) return;
      var r = rectOf(node);
      if (!(r.width > 0) || !(r.height > 0)) return;
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'annotation-pin';
      button.dataset.noteId = note.id;
      button.dataset.status = note.status || 'draft';
      button.textContent = String(note.number || '');
      button.title = '批注 ' + (note.number || '') + (note.label ? ' · ' + truncate(note.label, 48) : '');
      button.setAttribute('aria-label', '在批注列表中查看批注 ' + (note.number || '') + (note.label ? '：' + truncate(note.label, 40) : ''));
      button.style.left = Math.max(2, Math.min(window.innerWidth - 24, r.x + r.width - 12)) + 'px';
      button.style.top = Math.max(2, Math.min(window.innerHeight - 24, r.y + 2)) + 'px';
      button.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        sendAction('annotation-open', { noteId: note.id });
      });
      annotationPins.appendChild(button);
    });
  }

  // ── 外层叠加层：高亮、悬停框 ─────────────────────────────────────
  function drawOverlay() {
    if (!L.ready || !L.selection) { selLayer.replaceChildren(); return; }
    var selected = S.selected && !S.stale;
    var variant = selected && S.selected.inserted ? 'inserted' : '';
    var s = L.selection;
    var rects = [];
    if (s.kind === 'element') {
      if (!s.node || !s.node.isConnected) {
        L.selection = null; L.selectionReceipt = null; L.selectionPending = false; L.preSelectionReceipt = null;
        selLayer.replaceChildren(); renderSelection(); return;
      }
      rects = [rectOf(s.node)];
    } else {
      rects = rangeRects(s.range);
    }
    var boxes = rects.filter(function (r) { return r.width > 0 && r.height > 0; }).map(function (r) {
      var box = document.createElement('div');
      box.className = 'sel-box';
      box.dataset.kind = s.kind;
      if (variant) box.dataset.variant = variant;
      box.style.left = r.x + 'px';
      box.style.top = r.y + 'px';
      box.style.width = r.width + 'px';
      box.style.height = r.height + 'px';
      return box;
    });
    selLayer.replaceChildren.apply(selLayer, boxes);
  }
  function scheduleOverlay() {
    if (L.overlayRaf) return;
    L.overlayRaf = window.requestAnimationFrame(function () { L.overlayRaf = 0; drawOverlay(); renderAnnotationPins(); });
  }
  function hideHover() {
    L.hoverTarget = null;
    hoverBox.hidden = true;
  }
  function drawHover(target) {
    if (!target || target.nodeType !== 1 || L.mode !== 'element' || !L.ready) { hideHover(); return; }
    L.hoverTarget = target;
    var r = rectOf(target);
    if (r.width <= 0 || r.height <= 0) { hideHover(); return; }
    hoverBox.hidden = false;
    hoverBox.style.left = r.x + 'px';
    hoverBox.style.top = r.y + 'px';
    hoverBox.style.width = r.width + 'px';
    hoverBox.style.height = r.height + 'px';
    hoverBox.dataset.placement = r.y < 34 ? 'inside' : 'above';
    var label = target.localName + (target.id ? '#' + target.id : '');
    if (!target.id && target.classList && target.classList.length) label += '.' + target.classList[0];
    hoverLabel.textContent = truncate(label, 48);
  }

  // ── 子文档事件 ───────────────────────────────────────────────────
  function detachChild() {
    if (L.listeningDoc && L.listeners) {
      var d = L.listeningDoc;
      var ls = L.listeners;
      d.removeEventListener('pointerdown', ls.pointerdown, true);
      d.removeEventListener('click', ls.click, true);
      d.removeEventListener('mouseup', ls.mouseup, true);
      d.removeEventListener('selectionchange', ls.selectionchange, true);
      d.removeEventListener('pointermove', ls.pointermove, true);
      d.removeEventListener('keydown', ls.keydown, true);
      d.removeEventListener('scroll', ls.viewport, true);
      try { d.documentElement.removeEventListener('pointerleave', ls.leave); } catch (e) { /* 忽略 */ }
      try { L.childWin.removeEventListener('resize', ls.viewport); } catch (e) { /* 忽略 */ }
    }
    L.listeningDoc = null; L.listeners = null;
  }
  function attachChild() {
    detachChild();
    var doc = L.childDoc, win = L.childWin;
    if (!doc || !win) return;
    var ls = {
      pointerdown: function (event) {
        if (!L.ready) return;
        if (L.mode === 'browse') return;
        // 菜单/坞打开时，先点击成果应只是收起它们（避免误选）。
        if (L.menu || L.dockOpen) { L.menu = null; if (!L.dockPinned) L.dockOpen = false; renderAll(); }
        if (L.mode === 'element') event.preventDefault();
      },
      click: function (event) {
        if (!L.ready || L.mode === 'browse') return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (L.mode === 'element' && event.target && event.target.nodeType === 1) selectElement(event.target);
      },
      mouseup: function () { if (L.ready && L.mode === 'text') scheduleTextCapture(); },
      selectionchange: function () { if (L.ready && L.mode === 'text') scheduleTextCapture(); },
      pointermove: function (event) {
        if (!L.ready || L.mode !== 'element' || !event.target || event.target.nodeType !== 1) { hideHover(); return; }
        drawHover(event.target);
      },
      keydown: function (event) { if (event.key === 'Escape') { event.preventDefault(); handleEscape(); } },
      viewport: function () { if (L.ready) { scheduleOverlay(); hideHover(); } },
      leave: function () { hideHover(); },
    };
    doc.addEventListener('pointerdown', ls.pointerdown, true);
    doc.addEventListener('click', ls.click, true);
    doc.addEventListener('mouseup', ls.mouseup, true);
    doc.addEventListener('selectionchange', ls.selectionchange, true);
    doc.addEventListener('pointermove', ls.pointermove, true);
    doc.addEventListener('keydown', ls.keydown, true);
    doc.addEventListener('scroll', ls.viewport, true);
    try { doc.documentElement.addEventListener('pointerleave', ls.leave); } catch (e) { /* 忽略 */ }
    try { win.addEventListener('resize', ls.viewport); } catch (e) { /* 忽略 */ }
    L.listeningDoc = doc; L.listeners = ls;
  }
  function updateSelectionSpace() {
    if (!L.childDoc) return;
    var id = '__dsh_wb_m3_space__';
    var style = L.childDoc.getElementById(id);
    var visible = Boolean(S.selected || S.stale) && !(S.stale && L.dismissedStale === S.stale.receipt);
    if (!visible) { if (style) style.remove(); return; }
    if (!style) {
      style = L.childDoc.createElement('style');
      style.id = id;
      (L.childDoc.head || L.childDoc.documentElement).appendChild(style);
    }
    // 只补“可滚过选区条”的末尾余量；不改成果已有样式。
    style.textContent = 'html{scroll-padding-bottom:126px !important}body{padding-bottom:126px !important;box-sizing:border-box}';
  }
  function clearNativeText() {
    if (!L.childWin) return;
    try { L.childWin.getSelection().removeAllRanges(); } catch (e) { /* 忽略 */ }
  }

  // ── 父级状态 ─────────────────────────────────────────────────────
  function applyState(next) {
    if (!next || typeof next !== 'object') return;
    var entering = S.artifactId !== (next.artifactId || '');
    if (entering) {
      if (L.versionView || L.versionPanelOpen) resetVersionState(false);
      L.selection = null; L.selectionReceipt = null; L.selectionPending = false;
      L.preSelectionReceipt = null;
      L.detailsOpen = false; L.confirmRemoveId = null; L.dismissedStale = null;
      L.composer = null;
      L.mode = 'browse';
    }
    S.artifactId = next.artifactId || '';
    S.revision = next.revision || REV;
    S.viewedRevision = next.revision || S.revision;
    S.entryName = next.entryName || S.entryName;
    S.artifacts = Array.isArray(next.artifacts) ? next.artifacts : [];
    S.paused = Boolean(next.paused);
    S.busy = next.busy || null;
    S.pendingUpdate = next.pendingUpdate || null;
    S.selected = next.selected && typeof next.selected === 'object' ? next.selected : null;
    S.stale = next.stale && typeof next.stale === 'object' ? next.stale : null;
    S.connection = next.connection && typeof next.connection === 'object' ? next.connection : null;
    S.notice = next.notice || '';
    var artifactState = next.artifact && typeof next.artifact === 'object' ? next.artifact : null;
    var versions = artifactState && artifactState.versions && typeof artifactState.versions === 'object'
      ? artifactState.versions
      : (next.versions && typeof next.versions === 'object' ? next.versions : null);
    S.versions = versions && Array.isArray(versions.items) ? versions : null;
    S.versionPolicy = next.versionPolicy && typeof next.versionPolicy === 'object' ? next.versionPolicy : null;
    S.annotations = Array.isArray(next.annotations) ? next.annotations : [];

    if (S.stale && L.dismissedStale && L.dismissedStale !== S.stale.receipt) L.dismissedStale = null;
    if (!S.stale) L.dismissedStale = null;

    // 把后端的当前状态与页内高亮对齐，但不在选择请求飞行中抢先清掉刚画的框。
    if (L.selection) {
      if (S.stale) {
        clearLocalSelection(false);
      } else if (L.selectionPending) {
        if (!S.busy || S.busy === 'selecting') {
          if (S.selected && S.selected.receipt && S.selected.receipt !== L.preSelectionReceipt) {
            L.selectionReceipt = S.selected.receipt;
            L.selectionPending = false;
            L.preSelectionReceipt = null;
            L.detailsOpen = false;
            selectionBar.focus({ preventScroll: true });
          } else if (!S.selected && S.busy !== 'selecting') {
            clearLocalSelection(false);
          }
        }
      } else if (S.selected && S.selected.receipt && L.selectionReceipt && S.selected.receipt !== L.selectionReceipt) {
        clearLocalSelection(false);
      } else if (!S.selected) {
        clearLocalSelection(false);
      }
    }
    if (L.composer && (!S.selected || S.stale || S.selected.receipt !== L.composer.receipt)) L.composer = null;

    if (S.notice && S.notice !== L.lastNotice) {
      L.lastNotice = S.notice;
      showToast(S.notice, /失败|错误|无法|未能|过期|无效|中断|不存在/.test(S.notice) ? 'warn' : 'ok');
    }
    if (entering) {
      var current = S.artifacts.filter(function (a) { return a.current; })[0];
      if (current && current.title) frame.title = '成果：' + current.title;
    }
    renderAll();
    drawOverlay();
    updateSelectionSpace();
    if (L.versionView && L.versionView.kind === 'diff') {
      var latest = currentVersion();
      var latestKey = L.versionView.revision + '|' + (latest ? latest.revision : '');
      if (latestKey !== L.versionDiffActiveKey) loadVersionDiff();
    }
  }

  function showToast(text, tone) {
    window.clearTimeout(L.toastTimer);
    toastText.textContent = text;
    toast.dataset.tone = tone || 'ok';
    toast.hidden = false;
    L.toastTimer = window.setTimeout(function () { toast.hidden = true; }, tone === 'warn' ? 5200 : 3600);
  }

  // ── 渲染 ─────────────────────────────────────────────────────────
  function updateModeUi() {
    modeButtons.forEach(function (button) {
      var active = button.dataset.mode === L.mode;
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
      button.disabled = isConnectionBlocking() || Boolean(S.busy && S.busy !== 'selecting' && S.busy !== 'inserting');
    });
    workbench.dataset.mode = L.mode;
    workbench.dataset.m2Mode = L.mode;
  }
  function renderDock() {
    var historical = Boolean(L.versionView);
    var open = L.dockOpen && !L.menu && !historical;
    dock.hidden = !open;
    controlCluster.hidden = open || historical;
    launcher.setAttribute('aria-expanded', open ? 'true' : 'false');
    var label = L.mode === 'element' ? '选元素中' : L.mode === 'text' ? '选文字中' : '案台';
    launcherLabel.textContent = label;
    launcherDot.dataset.state = S.connection ? 'paused' : S.pendingUpdate ? 'pending' : S.paused ? 'paused' : 'live';
    launcher.dataset.activeMode = L.mode;
    launcher.setAttribute('aria-label', '打开案台工具，当前' + label);
    launcher.title = '打开案台工具';
    var current = S.artifacts.filter(function (a) { return a.current; })[0];
    var title = current && current.title ? current.title : (S.entryName || '共享案台');
    dockArtifactName.textContent = title;
    var stateText = S.connection ? '连接中断' : S.pendingUpdate ? '有新修订' : S.paused ? '已暂停' : '自动更新中';
    dockArtifactMeta.textContent = S.artifacts.length + ' 份成果 · ' + stateText;
    artifactTrigger.disabled = isConnectionBlocking() || Boolean(S.busy && S.busy !== 'selecting');
    artifactTrigger.setAttribute('aria-expanded', L.menu === 'artifact' ? 'true' : 'false');
    moreTrigger.setAttribute('aria-expanded', L.menu === 'more' ? 'true' : 'false');
    moreTrigger.disabled = isConnectionBlocking();
    updateModeUi();
  }
  function makeButton(className, text, attrs) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = text;
    if (attrs) Object.keys(attrs).forEach(function (key) { button.setAttribute(key, attrs[key]); });
    return button;
  }
  function renderArtifactMenu() {
    artifactRows.replaceChildren();
    artifactCount.textContent = ' · ' + S.artifacts.length;
    S.artifacts.forEach(function (item) {
      var row = document.createElement('div');
      row.className = 'artifact-row';
      row.dataset.artifactRow = item.id;
      if (item.current) row.dataset.active = 'true';
      var confirming = L.confirmRemoveId === item.id;
      var pick = makeButton('artifact-pick', '', {
        'aria-label': '切换到 ' + (item.title || item.id), 'data-artifact-id': item.id,
      });
      pick.disabled = isConnectionBlocking() || Boolean(S.busy);
      var copy = document.createElement('span'); copy.className = 'artifact-row-copy';
      var name = document.createElement('strong'); name.textContent = item.title || item.id;
      var meta = document.createElement('small');
      meta.textContent = item.current
        ? '当前 · 查看 ' + shortRev(S.revision) + (item.hasUpdate ? ' · 有新修订' : '')
        : item.hasUpdate ? '有新修订可用' : item.available === false ? '不可用' : '查看 ' + shortRev(item.revision);
      copy.appendChild(name); copy.appendChild(meta); pick.appendChild(copy);
      pick.addEventListener('click', function () {
        if (isConnectionBlocking() || S.busy || confirming) return;
        closeMenus();
        if (item.current) return;
        sendAction('activate', { artifactId: item.id });
      });
      row.appendChild(pick);

      var remove = makeButton('artifact-remove', confirming ? '确认移除' : '移除', {
        'aria-label': confirming ? '确认移除 ' + (item.title || item.id) : '从案台移除 ' + (item.title || item.id),
      });
      remove.disabled = isConnectionBlocking() || Boolean(S.busy);
      remove.addEventListener('click', function (event) {
        event.stopPropagation();
        if (isConnectionBlocking() || S.busy) return;
        if (!confirming) { L.confirmRemoveId = item.id; renderArtifactMenu(); return; }
        L.confirmRemoveId = null;
        sendAction('remove', { artifactId: item.id });
      });
      row.appendChild(remove);
      if (confirming) {
        var keep = makeButton('artifact-remove', '保留', { 'aria-label': '保留 ' + (item.title || item.id) });
        keep.disabled = Boolean(S.busy);
        keep.addEventListener('click', function () { L.confirmRemoveId = null; renderArtifactMenu(); });
        row.appendChild(keep);
      }
      artifactRows.appendChild(row);
    });
  }
  function renderMenus() {
    artifactMenu.hidden = L.menu !== 'artifact';
    moreMenu.hidden = L.menu !== 'more';
    artifactTrigger.setAttribute('aria-expanded', L.menu === 'artifact' ? 'true' : 'false');
    moreTrigger.setAttribute('aria-expanded', L.menu === 'more' ? 'true' : 'false');
    if (L.menu === 'artifact') renderArtifactMenu();
    if (L.menu === 'more') {
      autoUpdateSwitch.setAttribute('aria-checked', S.paused ? 'false' : 'true');
      autoUpdateSwitch.disabled = isConnectionBlocking() || Boolean(S.busy);
      var current = S.artifacts.filter(function (a) { return a.current; })[0];
      menuRevision.textContent = shortRev(current && current.revision ? current.revision : S.revision);
      menuViewedRevision.textContent = shortRev(S.viewedRevision);
      menuNote.textContent = S.paused
        ? '自动更新已暂停；新修订到达时只提示，不会自行切换画面。'
        : '新修订到达时自动应用；当前指认或未发送草稿会先让路。';
    }
  }
  function renderNotice() {
    var pending = S.pendingUpdate;
    revisionNotice.hidden = !pending || isConnectionBlocking();
    if (!pending) return;
    revisionDetail.textContent = S.selected ? '当前指认暂不打断' : S.paused ? '自动更新已暂停' : '当前草稿未发送，暂不切换画面';
    updateLater.disabled = Boolean(S.busy);
    updateNow.disabled = isConnectionBlocking() || Boolean(S.busy);
  }
  function setTagForKind(kind) {
    selectionTag.textContent = kind === 'text' ? '文字' : kind === 'element' ? '元素' : '原指认';
  }
  function renderSelection() {
    var stale = S.stale && L.dismissedStale !== S.stale.receipt ? S.stale : null;
    var selected = !stale && !isConnectionBlocking() ? S.selected : null;
    selectionBar.hidden = !stale && !selected;
    workbench.dataset.selection = selected || stale ? 'true' : 'false';
    workbench.dataset.m2Selected = selected ? 'true' : 'false';
    workbench.dataset.m2Inserted = selected && selected.inserted ? 'true' : 'false';
    workbench.dataset.m2HasStaleTarget = stale ? 'true' : 'false';
    if (!stale && !selected) {
      selectionDetails.hidden = true;
      selectionDetailsToggle.setAttribute('aria-expanded', 'false');
      return;
    }
    selectionDetails.hidden = !L.detailsOpen;
    selectionDetailsToggle.setAttribute('aria-expanded', L.detailsOpen ? 'true' : 'false');
    selectionDetailsToggle.disabled = Boolean(stale);
    if (stale) {
      selectionBar.dataset.stale = 'true';
      selectionBar.dataset.status = 'stale';
      setTagForKind(stale.kind);
      selectionTitle.textContent = '原指认已失效';
      selectionStatus.hidden = true;
      var reason = stale.reason === 'revision-changed' ? '成果已换为新的修订画面，原指认不再指向当前内容。'
        : stale.reason === 'unavailable' ? '成果暂时不可用，原指认已失效。' : '原指认已失效。';
      selectionExcerpt.textContent = (stale.excerpt ? '“' + truncate(stale.excerpt, 80) + '” · ' : '') + reason;
      selectionPrimaryLabel.textContent = '重新选取';
      selectionPrimary.hidden = false;
      selectionAnnotate.hidden = true;
      insertedConfirm.hidden = true;
      selectionPrimary.disabled = isConnectionBlocking() || Boolean(S.busy);
      selectionDismiss.disabled = Boolean(S.busy);
      selectionDetailsToggle.setAttribute('aria-label', '失效指认无定位详情');
      selectionBar.dataset.staleReason = stale.reason || '';
      selectionBar.dataset.receipt = stale.receipt || '';
      selectionStatus.hidden = false;
      selectionStatus.textContent = '已失效';
      return;
    }
    delete selectionBar.dataset.stale;
    delete selectionBar.dataset.staleReason;
    selectionBar.dataset.receipt = selected.receipt || '';
    selectionBar.dataset.status = selected.inserted ? 'inserted' : 'selected';
    setTagForKind(selected.kind);
    selectionTitle.textContent = selected.kind === 'element'
      ? (selected.label || selected.tag || '已选元素')
      : (selected.excerpt ? truncate(selected.excerpt, 48) : '已选文字');
    selectionExcerpt.textContent = selected.kind === 'element'
      ? (selected.excerpt ? '“' + truncate(selected.excerpt, 110) + '”' : '（此元素无文字）')
      : '已选文字 · ' + (selected.excerpt ? selected.excerpt.length : 0) + ' 字';
    var recovery = selected.origin === 'reloaded' ? '已恢复 · 仅外层可见'
      : selected.origin === 'other-window' ? '已同步 · 仅外层可见' : '';
    selectionStatus.hidden = !recovery;
    selectionStatus.textContent = recovery;
    if (recovery) selectionStatus.dataset.m2RecoveryNote = selected.origin;
    else delete selectionStatus.dataset.m2RecoveryNote;
    selectionSelector.textContent = selected.selector || '—';
    selectionFullExcerpt.textContent = selected.excerpt ? '“' + truncate(selected.excerpt, 240) + '”' : (selected.kind === 'element' ? '（此元素无文字）' : '—');
    selectionFootnote.textContent = recovery
      ? '页面已重新载入或由另一窗口更新，页内高亮未恢复；外层仍保留这条有效指认。'
      : '可以带入下一句，或为这条选区写批注；都不会自动发送。';
    selectionPrimaryLabel.textContent = '带入下一句';
    selectionPrimary.hidden = Boolean(selected.inserted);
    selectionAnnotate.hidden = false;
    selectionAnnotate.disabled = isConnectionBlocking() || Boolean(S.busy);
    insertedConfirm.hidden = !selected.inserted;
    selectionPrimary.disabled = isConnectionBlocking() || Boolean(S.busy);
    selectionDismiss.disabled = Boolean(S.busy);
    selectionDetailsToggle.setAttribute('aria-label', L.detailsOpen ? '收起指认详情' : '展开指认详情');
  }
  function renderConnection() {
    var conn = S.connection;
    connectionError.hidden = !conn || L.connectionDismissed === JSON.stringify(conn);
    if (!conn) return;
    connectionTitle.textContent = conn.title || '暂时无法连接共享案台';
    connectionCopy.textContent = conn.copy || '成果仍在本地，可继续浏览；选元素、选文字与带入暂不可用。';
    errorRepair.hidden = !conn.canRepair;
    errorRetry.disabled = Boolean(S.busy);
    errorRepair.disabled = Boolean(S.busy);
  }

  // ── M4b：一条线性版本线 ─────────────────────────────────────────────
  // 版本是界面的语义层；底层完整快照仍由只读 HistoryStore 托管。
  function makeEl(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  function pad2(n) { return n < 10 ? '0' + n : String(n); }
  function versionWhen(version) {
    var at = version && typeof version.committedAt === 'number' ? version.committedAt : 0;
    var date = new Date(at);
    if (!at || isNaN(date.getTime())) return '未知时间';
    var time = pad2(date.getHours()) + ':' + pad2(date.getMinutes());
    var now = new Date();
    var sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
    return sameDay ? time : pad2(date.getMonth() + 1) + '-' + pad2(date.getDate()) + ' ' + time;
  }
  function versionNumberLabel(number) { return '第 ' + number + ' 版'; }
  function versionLine() {
    var line = S.versions;
    return line && typeof line === 'object' && Array.isArray(line.items) ? line : null;
  }
  function versionEntries() {
    var line = versionLine();
    if (!line) return [];
    return line.items.filter(function (item) {
      return item && typeof item.id === 'string' && item.id !== ''
        && isFinite(Number(item.number)) && typeof item.revision === 'string' && item.revision !== '';
    }).slice().sort(function (a, b) {
      var byNumber = Number(b.number) - Number(a.number);
      if (byNumber !== 0) return byNumber;
      return (Number(b.committedAt) || 0) - (Number(a.committedAt) || 0);
    });
  }
  function findVersion(id) {
    var entries = versionEntries();
    for (var i = 0; i < entries.length; i += 1) {
      if (entries[i].id === id) return entries[i];
    }
    return null;
  }
  function currentVersion() {
    var line = versionLine();
    if (!line) return null;
    var entries = versionEntries();
    for (var i = 0; i < entries.length; i += 1) {
      if (entries[i].id === line.currentId) return entries[i];
    }
    // 状态在途时 currentId 可能短暂不在 items 里；只读列表末尾兜底，不新建版本。
    return entries.length ? entries[0] : null;
  }
  function versionReason(version, overrideCode) {
    var code = overrideCode || (version && version.reason) || '';
    var labels = {
      'too-many-files': '文件数量超出本机快照上限',
      'too-large': '快照超出本机存储上限',
      'write-failed': '快照写入失败',
      'not-stored': '本机快照存储不可用',
      'missing-snapshot': '快照文件缺失',
      'invalid-snapshot': '快照内容不完整',
      'not-captured': '当时没有捕获到完整快照',
      'snapshot-load-failed': '只读快照页面载入失败',
      'unavailable': '这一版没有可用的完整快照',
    };
    if (labels[code]) return labels[code];
    if (code) return '快照不完整（' + String(code) + '）';
    return '这一版没有可用的完整快照';
  }
  function versionSummary(version) {
    var text = version && typeof version.summary === 'string' ? version.summary.trim() : '';
    return text || '更新了页面内容';
  }
  function versionSnapshotUrl(version) {
    var rel = String(version.entryName || S.entryName || '').split('/').filter(Boolean).map(encodeURIComponent).join('/');
    return '../__wb_history__/snapshot/' + encodeURIComponent(version.revision) + '/' + rel;
  }
  function captureWindowScroll(win) {
    var scroll = { x: 0, y: 0 };
    try {
      scroll.x = win.scrollX || win.pageXOffset || 0;
      scroll.y = win.scrollY || win.pageYOffset || 0;
    } catch (error) { /* 跨源旧画面无法读取滚动时保持 0，不猜测位置 */ }
    return scroll;
  }
  function restoreWindowScroll(win, saved) {
    if (!saved || !saved.scroll) return;
    var x = saved.scroll.x || 0;
    var y = saved.scroll.y || 0;
    var apply = function () {
      try { win.scrollTo(x, y); } catch (error) { /* 页面已不可用时不再尝试 */ }
    };
    apply();
    window.setTimeout(apply, 0);
  }
  function visibleVersionEntry() { return L.versionView ? versionContextTrigger : versionTrigger; }
  function syncVersionOffset() {
    if (!L.versionView || versionContext.hidden) return;
    var height = Math.ceil(versionContext.getBoundingClientRect().height);
    if (height > 0) workbench.style.setProperty('--history-offset', height + 'px');
  }

  // ── 渲染：版本身份、单条只读上下文、版本面板 ───────────────────────
  function renderVersionTriggers() {
    var current = currentVersion();
    var number = current ? current.number : null;
    versionTriggerLabel.textContent = number !== null ? versionNumberLabel(number) + ' · 当前' : '版本';
    versionTrigger.setAttribute('aria-label', number !== null
      ? '第 ' + number + ' 版，当前。打开版本列表'
      : '当前版本尚未就绪。打开版本列表');
    versionTrigger.title = number !== null ? '第 ' + number + ' 版 · 当前 · 查看版本' : '查看版本';
    versionTrigger.dataset.view = L.versionView ? (L.versionView.kind === 'unavailable' ? 'unavailable' : 'old') : 'current';
    dockVersionLabel.textContent = number !== null ? versionNumberLabel(number) : '版本';
    dockVersionButton.setAttribute('aria-label', number !== null
      ? '第 ' + number + ' 版。打开版本列表'
      : '当前版本尚未就绪。打开版本列表');
    dockVersionButton.title = '查看这份成果的版本';
    var expanded = L.versionPanelOpen ? 'true' : 'false';
    versionTrigger.setAttribute('aria-expanded', expanded);
    dockVersionButton.setAttribute('aria-expanded', expanded);
    versionContextTrigger.setAttribute('aria-expanded', expanded);
    versionContextTrigger.setAttribute('aria-label', L.versionView
      ? versionNumberLabel(L.versionView.number) + '，' + (L.versionView.kind === 'diff' ? '变化对照' : '只读') + '。打开版本列表'
      : '打开版本列表');
  }
  function renderVersionContext() {
    var view = L.versionView;
    var active = Boolean(view);
    workbench.dataset.history = active ? 'true' : 'false';
    versionContext.hidden = !active;
    if (!active) {
      historyHost.hidden = true;
      versionDiff.hidden = true;
      workbench.style.removeProperty('--history-offset');
      return;
    }
    historyHost.hidden = false;
    var current = currentVersion();
    var currentLabel = current ? versionNumberLabel(current.number) : '版本状态更新中';
    var viewingLabel = versionNumberLabel(view.number);
    if (view.kind === 'revision') {
      versionContext.dataset.tone = 'read';
      versionContextEyebrow.textContent = '只读 · 旧版';
      versionContextTitle.textContent = viewingLabel;
      versionContextDetail.textContent = '当前' + currentLabel + ' · 只读回看，不改写当前成果';
      versionCompare.hidden = false;
      versionCompare.textContent = '看变化';
      versionCompare.disabled = false;
    } else if (view.kind === 'diff') {
      versionContext.dataset.tone = 'diff';
      versionContextEyebrow.textContent = '变化对照 · 只读';
      versionContextTitle.textContent = viewingLabel + ' → ' + currentLabel;
      versionContextDetail.textContent = '旧文暖色 · 当前文绿色 · 只列真正变化的文字';
      versionCompare.hidden = false;
      versionCompare.textContent = '返回旧版';
      versionCompare.disabled = false;
    } else {
      versionContext.dataset.tone = 'warn';
      versionContextEyebrow.textContent = '不可用 · 只读上下文';
      versionContextTitle.textContent = viewingLabel + ' · 不可用';
      versionContextDetail.textContent = '当前' + currentLabel + ' · 这一版没有可回看的内容';
      versionCompare.hidden = true;
      versionCompare.disabled = false;
    }
    versionBack.disabled = false;
    syncVersionOffset();
  }
  function versionListSignature(entries, view, current) {
    var policy = S.versionPolicy;
    return JSON.stringify({
      items: entries.map(function (v) {
        return [v.id, v.number, v.revision, v.state, v.committedAt, v.entryName || '', versionSummary(v), v.reason || ''];
      }),
      current: current ? current.id : null,
      view: view ? [view.versionId, view.kind, view.reasonText || ''] : null,
      policy: policy ? [policy.maxVersions, policy.retentionDays] : null,
    });
  }
  function renderVersionPopover() {
    var entries = versionEntries();
    var current = currentVersion();
    var view = L.versionView;
    var signature = versionListSignature(entries, view, current);
    if (signature === L.versionListSignature) return;
    var focusedVersionId = null;
    if (document.activeElement && document.activeElement.closest) {
      var focusedRow = document.activeElement.closest('button.version-item');
      if (focusedRow) focusedVersionId = focusedRow.dataset.versionId || null;
    }
    L.versionListSignature = signature;
    versionPopoverTitle.textContent = current ? versionNumberLabel(current.number) + ' · 当前' : '版本';
    versionSaveNote.textContent = '连续自动保存只留最后的内容，归并为一个版本；内容没有变化，不新增版本。';
    if (S.versionPolicy && isFinite(Number(S.versionPolicy.maxVersions)) && isFinite(Number(S.versionPolicy.retentionDays))) {
      versionRetention.textContent = '最近 ' + Number(S.versionPolicy.maxVersions) + ' 个版本 / ' + Number(S.versionPolicy.retentionDays) + ' 天';
    } else {
      versionRetention.textContent = '保留策略随本机设置';
    }
    versionList.replaceChildren();
    if (!entries.length) {
      var empty = makeEl('div', 'version-empty');
      empty.append(makeEl('strong', null, '版本线尚未建立'));
      empty.append(document.createTextNode('下一次内容变化并保存后，这里会出现值得回看的版本。没有内容变化的保存不会新增版本。'));
      versionList.append(empty);
      return;
    }
    entries.forEach(function (version) {
      var complete = version.state === 'complete';
      var isCurrent = current ? version.id === current.id : version.id === (versionLine() && versionLine().currentId);
      var viewing = Boolean(view && view.versionId === version.id);
      var rowState = complete ? 'complete' : 'unavailable';
      var button = makeEl('button', 'version-item');
      button.type = 'button';
      button.dataset.versionId = version.id;
      button.dataset.state = rowState;
      button.dataset.current = String(isCurrent);
      if (viewing || (!view && isCurrent)) button.setAttribute('aria-current', 'true');
      var rail = makeEl('span', 'version-item__rail');
      rail.setAttribute('aria-hidden', 'true');
      var copy = makeEl('span', 'version-item__copy');
      var top = makeEl('span', 'version-item__top');
      top.append(makeEl('span', 'version-item__number', versionNumberLabel(version.number)));
      top.append(makeEl('span', 'version-item__time', versionWhen(version)));
      copy.append(top);
      copy.append(makeEl('span', 'version-item__summary', versionSummary(version)));
      if (!complete) copy.append(makeEl('span', 'version-item__reason', '原因：' + versionReason(version)));
      var tailText = viewing ? '正在看' : isCurrent ? '当前' : complete ? '查看' : '不可用';
      var tail = makeEl('span', 'version-item__tail', tailText);
      button.append(rail, copy, tail);
      var stateText = isCurrent ? '当前版' : complete ? '可只读回看' : '不可用，' + versionReason(version);
      var actionText = isCurrent
        ? (view ? '点击回到当前版' : '当前正在看的版本')
        : complete
          ? (viewing ? '当前正在看的旧版' : '点击查看只读版本')
          : (viewing ? '当前正在看不可用说明' : '点击查看不可用原因');
      button.setAttribute('aria-label', versionNumberLabel(version.number) + '，' + versionWhen(version)
        + '，' + versionSummary(version) + '，' + stateText
        + (viewing && !isCurrent ? '，正在看' : '') + '。' + actionText + '。');
      versionList.append(button);
    });
    if (L.versionPanelOpen && focusedVersionId) {
      var rows = Array.prototype.slice.call(versionList.querySelectorAll('button.version-item'));
      var found = null;
      rows.forEach(function (row) { if (row.dataset.versionId === focusedVersionId) found = row; });
      if (found) found.focus({ preventScroll: true });
      else focusVersionPanelRow();
    }
  }

  // ── 版本面板：原生非模态 popover，显式处理焦点与开关 ────────────────
  function focusVersionPanelRow() {
    var rows = Array.prototype.slice.call(versionList.querySelectorAll('button.version-item'));
    var activeId = L.versionView ? L.versionView.versionId : (currentVersion() && currentVersion().id);
    var target = null;
    rows.forEach(function (row) { if (row.dataset.versionId === activeId) target = row; });
    if (!target) target = rows[0] || versionClose;
    if (target) target.focus({ preventScroll: true });
  }
  function popoverIsOpen() {
    try {
      if (typeof versionPopover.matches === 'function') return versionPopover.matches(':popover-open');
    } catch (error) { /* 旧浏览器无 :popover-open */ }
    return versionPopover.classList.contains('is-open');
  }
  function openVersionPanel(opener) {
    clearDockTimer();
    if (L.dockOpen || L.dockPinned || L.menu) {
      L.dockOpen = false; L.dockPinned = false;
      L.menu = null; L.confirmRemoveId = null;
    }
    L.versionPanelOpen = true;
    L.versionPanelOpener = opener || null;
    L.versionPanelTrigger = visibleVersionEntry();
    renderAll();
    if (typeof versionPopover.showPopover === 'function') {
      try {
        if (!popoverIsOpen()) versionPopover.showPopover();
      } catch (error) { versionPopover.classList.add('is-open'); }
    } else {
      versionPopover.classList.add('is-open');
    }
    layoutVersionPopover();
    focusVersionPanelRow();
    setLive('已打开版本面板。↑↓ 选择版本，Home/End 到首尾，Esc 关闭。');
  }
  function closeVersionPanel(restoreFocus) {
    if (!L.versionPanelOpen) return;
    L.versionPanelOpen = false;
    try {
      if (typeof versionPopover.hidePopover === 'function' && popoverIsOpen()) versionPopover.hidePopover();
    } catch (error) { /* 已关闭 */ }
    versionPopover.classList.remove('is-open');
    var target = L.versionPanelTrigger;
    L.versionPanelOpener = null;
    L.versionPanelTrigger = null;
    renderAll();
    if (restoreFocus) {
      if (!target || target.hidden) target = visibleVersionEntry();
      if (target && !target.hidden && typeof target.focus === 'function') target.focus({ preventScroll: true });
    }
  }
  function toggleVersionPanel(opener) {
    if (L.versionPanelOpen) {
      if (opener === L.versionPanelOpener || opener === L.versionPanelTrigger) {
        closeVersionPanel(true);
        return;
      }
      closeVersionPanel(false);
    }
    openVersionPanel(opener);
  }
  function layoutVersionPopover() {
    if (!L.versionPanelOpen) return;
    var widthViewport = window.innerWidth;
    var heightViewport = window.innerHeight;
    var margin = 8;
    var gap = 8;
    var width = Math.min(360, widthViewport - margin * 2);
    var anchor = visibleVersionEntry();
    var rect = anchor && !anchor.hidden ? anchor.getBoundingClientRect() : null;
    if (!rect || (!rect.width && !rect.height)) {
      rect = { right: widthViewport - 10, left: widthViewport - 44, top: 10, bottom: 44 };
    }
    var left = Math.min(Math.max(margin, rect.right - width), widthViewport - width - margin);
    var bottomLimit = heightViewport - margin;
    if (!selectionBar.hidden) {
      var selectionRect = selectionBar.getBoundingClientRect();
      if (selectionRect.height > 0) bottomLimit = Math.min(bottomLimit, Math.floor(selectionRect.top) - gap);
    }
    var below = bottomLimit - (rect.bottom + gap);
    var above = (rect.top - gap) - margin;
    var maxPreferred = 620;
    var openBelow = below >= Math.min(260, maxPreferred) || below >= above;
    var available = openBelow ? below : above;
    var height = Math.max(150, Math.min(maxPreferred, available));
    if (openBelow) {
      if (rect.bottom + gap + height > bottomLimit) height = Math.max(120, bottomLimit - (rect.bottom + gap));
    } else if (height > rect.top - gap - margin) {
      height = Math.max(120, rect.top - gap - margin);
    }
    var top = openBelow ? rect.bottom + gap : Math.min(Math.max(margin, rect.top - gap - height), Math.max(margin, bottomLimit - height));
    versionPopover.style.left = Math.round(left) + 'px';
    versionPopover.style.top = Math.round(top) + 'px';
    versionPopover.style.width = Math.round(width) + 'px';
    versionPopover.style.maxHeight = Math.round(height) + 'px';
  }

  // ── 阅读状态：旧版 / 变化 / 不可用共用同一条上下文与同一阅读区 ──────
  function saveCurrentReturn() {
    if (L.versionView) return;
    L.currentReturn = {
      mode: L.mode,
      detailsOpen: L.detailsOpen,
      scroll: captureWindowScroll(frame.contentWindow),
    };
  }
  function prepareReadCanvas() {
    clearDockTimer();
    window.clearTimeout(L.toastTimer);
    toast.hidden = true;
    clearNativeText();
    hideHover();
    L.dockOpen = false; L.dockPinned = false;
    L.menu = null; L.confirmRemoveId = null;
    L.mode = 'browse'; L.hoverTarget = null; L.detailsOpen = false;
  }
  function setUnavailableCard(view) {
    versionUnavailableTitle.textContent = versionNumberLabel(view.number) + ' 无法回看';
    versionUnavailableCopy.textContent = '这一版没有可用的完整快照。我们不会用当前版本、相邻版本或猜测的内容替代它，也不会改动当前版本。';
    historyUnavailableReason.textContent = '原因：' + (view.reasonText || '这一版没有可用的完整快照');
  }
  function enterVersionRevision(version, focus) {
    if (!version || version.state !== 'complete') return;
    saveCurrentReturn();
    if (L.versionPanelOpen) closeVersionPanel(false);
    prepareReadCanvas();
    L.versionRequest += 1;
    L.versionDiffActiveKey = '';
    L.versionOldScroll = null;
    L.versionView = { kind: 'revision', versionId: version.id, number: version.number, revision: version.revision, version: version, reasonCode: null, reasonText: null };
    versionDiff.hidden = true;
    versionDiff.replaceChildren();
    historyUnavailable.hidden = true;
    historyLoading.hidden = false;
    historyFrame.hidden = true;
    historyFrame.src = versionSnapshotUrl(version);
    artifact.hidden = true;
    post({ type: 'history-state', active: true });
    renderAll();
    syncVersionOffset();
    if (focus !== false) versionContextTrigger.focus({ preventScroll: true });
    setLive('正在只读查看' + versionNumberLabel(version.number) + '。当前版本未被替换。按回到当前回到现在的成果。');
  }
  function enterVersionUnavailable(version) {
    if (!version) return;
    saveCurrentReturn();
    if (L.versionPanelOpen) closeVersionPanel(false);
    prepareReadCanvas();
    L.versionRequest += 1;
    L.versionDiffActiveKey = '';
    L.versionOldScroll = null;
    var code = version.reason || version.state || 'unavailable';
    L.versionView = { kind: 'unavailable', versionId: version.id, number: version.number, revision: version.revision, version: version, reasonCode: code, reasonText: versionReason(version) };
    if (historyFrame.src && historyFrame.getAttribute('src') !== 'about:blank') historyFrame.src = 'about:blank';
    historyFrame.hidden = true;
    historyLoading.hidden = true;
    historyUnavailable.hidden = false;
    versionDiff.hidden = true;
    versionDiff.replaceChildren();
    setUnavailableCard(L.versionView);
    artifact.hidden = true;
    post({ type: 'history-state', active: true });
    renderAll();
    syncVersionOffset();
    versionContextTrigger.focus({ preventScroll: true });
    setLive(versionNumberLabel(version.number) + ' 没有可用的完整快照，无法回看。当前版本未被更改。');
  }
  function versionSnapshotFailed() {
    var view = L.versionView;
    if (!view || view.kind !== 'revision') return;
    view.kind = 'unavailable';
    view.reasonCode = 'snapshot-load-failed';
    view.reasonText = versionReason(view.version || {}, 'snapshot-load-failed');
    if (historyFrame.src && historyFrame.getAttribute('src') !== 'about:blank') historyFrame.src = 'about:blank';
    historyFrame.hidden = true;
    historyLoading.hidden = true;
    historyUnavailable.hidden = false;
    versionDiff.hidden = true;
    setUnavailableCard(view);
    renderAll();
    syncVersionOffset();
    versionContextTrigger.focus({ preventScroll: true });
    setLive('快照页面载入失败，无法回看。当前版本未被更改。');
  }
  function returnToCurrent(options) {
    if (!L.versionView) return;
    options = options || {};
    var focus = options.focus !== false;
    var silent = options.silent === true;
    var saved = L.currentReturn;
    if (L.versionPanelOpen) closeVersionPanel(false);
    L.versionView = null;
    L.versionRequest += 1;
    L.versionDiffActiveKey = '';
    L.versionOldScroll = null;
    L.currentReturn = null;
    historyHost.hidden = true;
    historyFrame.hidden = true;
    historyFrame.src = 'about:blank';
    historyUnavailable.hidden = true;
    historyLoading.hidden = true;
    versionDiff.hidden = true;
    versionDiff.replaceChildren();
    artifact.hidden = false;
    workbench.dataset.history = 'false';
    workbench.style.removeProperty('--history-offset');
    if (saved) { L.mode = saved.mode; L.detailsOpen = saved.detailsOpen; }
    L.dockOpen = false; L.dockPinned = false; L.menu = null; L.confirmRemoveId = null;
    post({ type: 'history-state', active: false });
    renderAll();
    drawOverlay();
    updateSelectionSpace();
    restoreWindowScroll(frame.contentWindow, saved && saved.scroll);
    if (focus) versionTrigger.focus({ preventScroll: true });
    if (!silent) setLive('已回到当前版本。');
  }
  function returnToOldVersion(focus) {
    var view = L.versionView;
    if (!view || view.kind !== 'diff') return;
    L.versionRequest += 1;
    L.versionDiffActiveKey = '';
    L.versionView = { kind: 'revision', versionId: view.versionId, number: view.number, revision: view.revision, version: view.version, reasonCode: null, reasonText: null };
    versionDiff.hidden = true;
    versionDiff.replaceChildren();
    historyLoading.hidden = true;
    historyUnavailable.hidden = true;
    historyFrame.hidden = false;
    renderAll();
    restoreWindowScroll(historyFrame.contentWindow, L.versionOldScroll);
    if (focus) versionCompare.focus({ preventScroll: true });
    setLive('已返回' + versionNumberLabel(view.number) + '只读旧版。');
  }
  function resetVersionState(notify) {
    L.versionPanelOpen = false;
    try {
      if (typeof versionPopover.hidePopover === 'function' && popoverIsOpen()) versionPopover.hidePopover();
    } catch (error) { /* 已关闭 */ }
    versionPopover.classList.remove('is-open');
    L.versionPanelOpener = null;
    L.versionPanelTrigger = null;
    L.versionView = null;
    L.currentReturn = null;
    L.versionOldScroll = null;
    L.versionRequest += 1;
    L.versionDiffActiveKey = '';
    historyHost.hidden = true;
    historyFrame.hidden = true;
    if (historyFrame.getAttribute('src') !== 'about:blank') historyFrame.src = 'about:blank';
    historyUnavailable.hidden = true;
    historyLoading.hidden = true;
    versionDiff.hidden = true;
    versionDiff.replaceChildren();
    versionContext.hidden = true;
    artifact.hidden = false;
    workbench.dataset.history = 'false';
    workbench.style.removeProperty('--history-offset');
    if (notify) post({ type: 'history-state', active: false });
  }
  function chooseVersion(versionId) {
    var version = findVersion(versionId);
    if (!version) return;
    var current = currentVersion();
    var view = L.versionView;
    if (current && version.id === current.id) {
      if (view) returnToCurrent({ focus: true });
      else closeVersionPanel(true);
      return;
    }
    if (view && view.versionId === version.id) {
      if (version.state === 'complete' && view.kind !== 'revision') {
        if (L.versionPanelOpen) closeVersionPanel(false);
        enterVersionRevision(version, true);
        return;
      }
      if (L.versionPanelOpen) closeVersionPanel(false);
      versionContextTrigger.focus({ preventScroll: true });
      return;
    }
    if (version.state === 'complete') enterVersionRevision(version, true);
    else enterVersionUnavailable(version);
  }
  function neutralizeHistoryDocument(doc) {
    doc.addEventListener('click', function (event) {
      var target = event.target;
      if (target && target.closest && target.closest('a[href], area[href]')) event.preventDefault();
    }, true);
    doc.addEventListener('submit', function (event) { event.preventDefault(); }, true);
    Array.prototype.forEach.call(doc.querySelectorAll('a[href], area[href]'), function (node) { node.removeAttribute('href'); });
    Array.prototype.forEach.call(doc.querySelectorAll('button, input, select, textarea'), function (node) {
      node.disabled = true;
      node.setAttribute('aria-disabled', 'true');
      node.tabIndex = -1;
    });
    Array.prototype.forEach.call(doc.querySelectorAll('[contenteditable]'), function (node) { node.removeAttribute('contenteditable'); });
    Array.prototype.forEach.call(doc.querySelectorAll('[autofocus]'), function (node) { node.removeAttribute('autofocus'); });
  }
  function onHistoryFrameLoad() {
    var view = L.versionView;
    if (!view || view.kind !== 'revision') return;
    var raw = historyFrame.getAttribute('src') || '';
    if (!raw || raw.indexOf('about:') === 0 || raw.indexOf('__wb_history__') < 0) return;
    try {
      var doc = historyFrame.contentDocument;
      if (!doc || !doc.documentElement) throw new Error('version snapshot unavailable');
      // 缺失的入口文件会由服务端以 text/plain 404 回答；iframe 仍会触发 load，
      // 所以必须核对文档类型，不能把 “Not Found” 当成一页旧版成果。
      if (String(doc.contentType || '').toLowerCase().indexOf('html') < 0) throw new Error('version snapshot is not an HTML document');
      neutralizeHistoryDocument(doc);
      historyFrame.hidden = false;
      historyLoading.hidden = true;
      historyUnavailable.hidden = true;
    } catch (error) {
      versionSnapshotFailed();
    }
  }
  function onHistoryFrameError() { versionSnapshotFailed(); }

  // ── 变化：所选旧版 → 当前版，仅列真正变化的文字块 ──────────────────
  function renderVersionDiffMessage(title, body) {
    versionDiff.replaceChildren();
    var inner = makeEl('div', 'version-diff__inner');
    var empty = makeEl('div', 'version-diff__empty');
    empty.append(makeEl('strong', null, title));
    empty.append(document.createTextNode(body));
    inner.append(empty);
    versionDiff.append(inner);
  }
  function appendDiffLine(card, kind, text, version) {
    var line = makeEl('div', 'change-line change-line--' + (kind === 'old' ? 'old' : 'new'));
    var tag = kind === 'old' ? '旧 · ' + versionNumberLabel(version.number) : '当前 · ' + versionNumberLabel(version.number);
    line.append(makeEl('span', 'change-tag', tag));
    line.append(makeEl('span', 'change-text', text));
    card.append(line);
  }
  function renderVersionDiffResult(result, fromVersion, toVersion) {
    versionDiff.replaceChildren();
    var inner = makeEl('div', 'version-diff__inner');
    inner.append(makeEl('p', 'version-diff__eyebrow', '文字变化 · 只读对照'));
    inner.append(makeEl('h2', 'version-diff__title', versionNumberLabel(fromVersion.number) + ' → ' + versionNumberLabel(toVersion.number)));
    var files = result && result.files && typeof result.files === 'object' ? result.files : {};
    var changed = Array.isArray(files.changed) ? files.changed.filter(function (item) { return item && item.path; }) : [];
    var text = result && result.text && typeof result.text === 'object'
      ? result.text
      : { available: false, reason: 'missing-snapshot', ops: [] };
    var ops = Array.isArray(text.ops) ? text.ops : [];
    var groups = [];
    var group = null;
    ops.forEach(function (op) {
      if (!op) return;
      if (op.op === 'del' || op.op === 'add') {
        if (!group) { group = { del: [], add: [] }; groups.push(group); }
        group[op.op === 'del' ? 'del' : 'add'].push(typeof op.text === 'string' ? op.text : String(op.text == null ? '' : op.text));
      } else {
        group = null;
      }
    });
    if (text.available) {
      if (!groups.length) {
        var empty = makeEl('div', 'version-diff__empty');
        empty.append(makeEl('strong', null, '入口页可见文字没有变化。'));
        empty.append(document.createTextNode(changed.length
          ? '页面资源有变化，可在下方文件清单中查看；不会用相邻版本替代对照。'
          : '文件清单也没有变化；没有把同一段文字当成改动。'));
        inner.append(empty);
      } else {
        inner.append(makeEl('p', 'version-diff__summary',
          '从第 ' + fromVersion.number + ' 版到当前第 ' + toVersion.number + ' 版，发现 ' + groups.length
          + ' 处文字变化。旧文用暖色标出，当前文用绿色标出；只列真正变化的内容。'));
        groups.forEach(function (item, index) {
          var card = makeEl('section', 'change-card');
          var label = makeEl('h3', 'change-label');
          var kind = item.del.length && item.add.length ? '文字已改' : item.add.length ? '文字新增' : '文字移除';
          label.append(makeEl('span', null, kind));
          label.append(makeEl('span', 'change-kind', '第 ' + (index + 1) + ' 处'));
          card.append(label);
          item.del.forEach(function (line) { appendDiffLine(card, 'old', line, fromVersion); });
          item.add.forEach(function (line) { appendDiffLine(card, 'new', line, toVersion); });
          inner.append(card);
        });
      }
    } else {
      var unavailable = makeEl('div', 'version-diff__empty');
      unavailable.append(makeEl('strong', null, '入口页可见文字无法比较。'));
      unavailable.append(document.createTextNode(text.reason === 'non-html-entry'
        ? '入口不是 HTML 文档，这一版没有可比较的入口页文字。'
        : '入口快照缺失或无法读取，不能比较文字；不会用当前页或相邻版本替代。'));
      inner.append(unavailable);
    }
    if (changed.length) {
      var details = makeEl('details', 'version-diff__files');
      var summary = makeEl('summary', null, '页面资源变化（' + changed.length + ' 个文件）');
      details.append(summary);
      var list = makeEl('ul', null);
      changed.forEach(function (item) {
        var li = makeEl('li', null);
        li.append(makeEl('em', null, item.status === 'added' ? '新增 ' : item.status === 'removed' ? '移除 ' : '修改 '));
        var code = makeEl('code', null, item.path);
        li.append(code);
        list.append(li);
      });
      details.append(list);
      if (text.available && !groups.length) details.open = true;
      inner.append(details);
    }
    var notes = [];
    if (text.truncated) notes.push('差异较多，只显示了变化附近的一部分上下文。');
    if (text.available === false && text.reason) notes.push('文字不可用原因：' + text.reason);
    if (result && result.note) notes.push(result.note);
    if (notes.length) inner.append(makeEl('p', 'version-diff__note', notes.join(' ')));
    versionDiff.append(inner);
    versionDiff.scrollTop = 0;
  }
  function loadVersionDiff() {
    var view = L.versionView;
    if (!view || view.kind !== 'diff') return;
    var current = currentVersion();
    if (!current) {
      renderVersionDiffMessage('当前版本状态尚未就绪', '稍后将按最新已提交版本重新对照；不会拿相邻版本替代。');
      return;
    }
    if (current.revision === view.revision) {
      renderVersionDiffMessage('这一版就是当前版。', '当前版已在上方只读旧版中显示，没有可以对照的另一版内容。');
      return;
    }
    var fromVersion = findVersion(view.versionId) || view.version;
    if (!fromVersion) {
      renderVersionDiffMessage('这一版的信息已经不在版本线中。', '不会用其他版本来替代比较。');
      return;
    }
    var key = view.revision + '|' + current.revision;
    L.versionDiffActiveKey = key;
    if (Object.prototype.hasOwnProperty.call(L.versionDiffCache, key)) {
      renderVersionDiffResult(L.versionDiffCache[key], fromVersion, current);
      return;
    }
    var requestId = (L.versionRequest || 0) + 1;
    L.versionRequest = requestId;
    renderVersionDiffMessage('正在读取这一版与当前版的文字…', '只比较已经保存的两个完整快照，不读取当前源文件。');
    var url = '../__wb_history__/diff?from=' + encodeURIComponent(view.revision) + '&to=' + encodeURIComponent(current.revision);
    fetch(url, { method: 'GET', cache: 'no-store', credentials: 'same-origin' }).then(function (response) {
      return response.json().catch(function () { return null; }).then(function (data) {
        if (!response.ok || !data || data.ok !== true) {
          throw new Error(data && data.error && data.error.message ? data.error.message : '读取版本差异失败');
        }
        return data;
      });
    }).then(function (data) {
      L.versionDiffCache[key] = data;
      var nowView = L.versionView;
      var nowCurrent = currentVersion();
      if (L.versionRequest === requestId && nowView && nowView.kind === 'diff'
        && nowView.revision === view.revision && nowCurrent && nowCurrent.revision === current.revision) {
        renderVersionDiffResult(data, fromVersion, current);
      }
    }).catch(function (error) {
      var nowView = L.versionView;
      var nowCurrent = currentVersion();
      if (L.versionRequest !== requestId || !nowView || nowView.kind !== 'diff'
        || nowView.revision !== view.revision || !nowCurrent || nowCurrent.revision !== current.revision) return;
      renderVersionDiffMessage('变化暂时不可用', error && error.message ? error.message : '读取版本差异失败');
    });
  }
  function enterVersionDiff() {
    var view = L.versionView;
    if (!view || view.kind !== 'revision') return;
    var current = currentVersion();
    if (!current) { setLive('当前版本状态尚未就绪，暂时不能查看变化。'); return; }
    if (current.revision === view.revision) { setLive('这一版就是当前版，没有可以对照的变化。'); return; }
    L.versionOldScroll = captureWindowScroll(historyFrame.contentWindow);
    L.versionView = { kind: 'diff', versionId: view.versionId, number: view.number, revision: view.revision, version: view.version, reasonCode: null, reasonText: null };
    historyLoading.hidden = true;
    historyUnavailable.hidden = true;
    historyFrame.hidden = true;
    versionDiff.hidden = false;
    L.versionDiffActiveKey = '';
    renderAll();
    layoutVersionPopover();
    loadVersionDiff();
    setLive('正在只读对照' + versionNumberLabel(view.number) + '与当前' + versionNumberLabel(current.number) + '的文字变化。');
  }

  function renderAll() {
    updateModeUi();
    renderDock();
    renderMenus();
    renderNotice();
    renderSelection();
    renderConnection();
    renderVersionContext();
    renderVersionPopover();
    renderVersionTriggers();
    renderAnnotationPins();
    renderComposer();
  }

  // ── 坞、菜单、键盘与按钮 ─────────────────────────────────────────
  function clearDockTimer() { window.clearTimeout(L.dockTimer); }
  function closeMenus() {
    if (!L.menu) return;
    L.menu = null;
    L.confirmRemoveId = null;
    renderAll();
  }
  function openDock(pin, focus) {
    if (isConnectionBlocking()) return;
    if (L.versionPanelOpen) closeVersionPanel(false);
    clearDockTimer();
    L.dockOpen = true;
    if (pin) L.dockPinned = true;
    renderAll();
    if (focus) {
      var active = dock.querySelector('.mode-btn[aria-pressed="true"]') || artifactTrigger;
      if (active) active.focus({ preventScroll: true });
    }
  }
  function closeDock(focusLauncher) {
    if (!L.dockOpen) return;
    closeMenus();
    L.dockOpen = false; L.dockPinned = false;
    renderAll();
    if (focusLauncher) launcher.focus({ preventScroll: true });
  }
  function scheduleDockClose(delay) {
    clearDockTimer();
    L.dockTimer = window.setTimeout(function () {
      if (!L.dockOpen || L.dockPinned || L.mode !== 'browse' || L.menu) return;
      if (dock.contains(document.activeElement)) return;
      closeDock(false);
    }, delay || 520);
  }
  function openMenu(which) {
    if (L.versionPanelOpen) closeVersionPanel(false);
    clearDockTimer();
    L.menu = L.menu === which ? null : which;
    L.confirmRemoveId = null;
    renderAll();
    if (L.menu === 'artifact') artifactTrigger.focus({ preventScroll: true });
    if (L.menu === 'more') moreTrigger.focus({ preventScroll: true });
  }
  function setMode(mode) {
    if (['browse', 'element', 'text'].indexOf(mode) < 0 || mode === L.mode) return;
    if (isConnectionBlocking() && mode !== 'browse') {
      showToast('连接中断：先重新连接共享案台', 'warn');
      return;
    }
    L.mode = mode;
    hideHover();
    if (mode === 'browse' && L.selection) {
      // Esc / 浏览 只退出模式，保留指认；原生蓝选区不再干扰。
      clearNativeText();
    }
    if (mode === 'text' && L.selection) clearNativeText();
    renderAll();
    drawOverlay();
    if (mode === 'element') { setLive('已进入选元素模式。点选成果中的一个元素；按 Esc 退出。'); selectionBar.focus({ preventScroll: true }); }
    else if (mode === 'text') { setLive('已进入选文字模式。在成果中拖选一段文字；按 Esc 退出。'); selectionBar.focus({ preventScroll: true }); }
    else setLive('已回到浏览，成果页面可以操作。');
  }
  function handleEscape() {
    if (L.composer) { closeAnnotationComposer(true); return; }
    if (L.versionPanelOpen) { closeVersionPanel(true); return; }
    if (L.versionView) { returnToCurrent(); return; }
    if (L.menu) { closeMenus(); return; }
    if (L.mode !== 'browse') { setMode('browse'); return; }
    if (L.dockOpen) { closeDock(true); return; }
    if (S.stale && L.dismissedStale !== S.stale.receipt) dismissStale();
  }
  function dismissStale() {
    if (!S.stale || S.busy) return;
    var receipt = S.stale.receipt;
    L.dismissedStale = receipt;
    sendAction('stale-dismiss', { receipt: receipt });
    renderAll(); updateSelectionSpace();
  }
  function reselectStale() {
    if (!S.stale || S.busy) return;
    var receipt = S.stale.receipt;
    L.dismissedStale = receipt;
    L.mode = 'element';
    sendAction('stale-reselect', { receipt: receipt });
    renderAll(); updateSelectionSpace();
    selectionBar.focus({ preventScroll: true });
    setLive('已进入选元素模式。请重新点选成果中的元素。');
  }
  function insertSelected() {
    if (!S.selected || S.busy || isConnectionBlocking() || S.stale) return;
    sendAction('insert', { receipt: S.selected.receipt });
  }
  function cancelSelected() {
    if (!S.selected || S.busy) return;
    sendAction('cancel-selection', { receipt: S.selected.receipt });
  }

  launcher.addEventListener('pointerenter', function (event) {
    if (event.pointerType !== 'mouse' || isConnectionBlocking()) return;
    clearDockTimer();
    L.dockTimer = window.setTimeout(function () { if (!L.dockOpen && !L.menu && !L.versionPanelOpen) openDock(false, false); }, 80);
  });
  launcher.addEventListener('pointerleave', clearDockTimer);
  launcher.addEventListener('click', function () {
    if (isConnectionBlocking()) { showToast('连接中断：先重新连接共享案台', 'warn'); return; }
    openDock(true, true);
  });
  dock.addEventListener('pointerenter', clearDockTimer);
  dock.addEventListener('pointerleave', function (event) { if (event.pointerType === 'mouse') scheduleDockClose(520); });
  dock.addEventListener('focusout', function () {
    window.setTimeout(function () {
      if (!L.dockOpen || L.dockPinned || L.mode !== 'browse' || L.menu) return;
      if (!dock.contains(document.activeElement)) scheduleDockClose(450);
    }, 0);
  });
  dock.addEventListener('keydown', function (event) {
    var buttons = Array.prototype.slice.call(dock.querySelectorAll('button:not([disabled])'));
    var index = buttons.indexOf(document.activeElement);
    if (index < 0) return;
    var next = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % buttons.length;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + buttons.length) % buttons.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = buttons.length - 1;
    if (next === null) return;
    event.preventDefault();
    buttons[next].focus({ preventScroll: true });
  });
  document.addEventListener('pointermove', function (event) {
    if (!L.dockOpen || L.dockPinned || L.mode !== 'browse' || L.menu) return;
    if (dock.contains(event.target) || launcher.contains(event.target)) { clearDockTimer(); return; }
    scheduleDockClose(520);
  });
  document.addEventListener('pointerdown', function (event) {
    if (!L.menu) return;
    if (artifactMenu.contains(event.target) || moreMenu.contains(event.target)
      || artifactTrigger.contains(event.target) || moreTrigger.contains(event.target)) return;
    closeMenus();
  });
  document.addEventListener('pointerdown', function (event) {
    if (!L.versionPanelOpen) return;
    if (versionPopover.contains(event.target)) return;
    if (versionTrigger.contains(event.target) || dockVersionButton.contains(event.target)
      || versionContextTrigger.contains(event.target) || versionUnavailableOpen.contains(event.target)) return;
    closeVersionPanel(false);
  }, true);
  window.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return;
    if (L.versionPanelOpen) { event.preventDefault(); closeVersionPanel(true); return; }
    handleEscape();
  });
  window.addEventListener('resize', function () {
    hideHover();
    scheduleOverlay();
    if (L.versionPanelOpen) layoutVersionPopover();
    if (L.versionView) syncVersionOffset();
  });
  if (typeof window.ResizeObserver === 'function') {
    var versionResizeObserver = new window.ResizeObserver(function () {
      if (L.versionView) syncVersionOffset();
      if (L.versionPanelOpen) layoutVersionPopover();
    });
    versionResizeObserver.observe(versionContext);
  }

  modeButtons.forEach(function (button) {
    button.addEventListener('click', function () {
      var mode = button.dataset.mode;
      if (L.mode === mode) { if (mode === 'browse') scheduleDockClose(10); return; }
      setMode(mode);
      if (mode === 'browse') scheduleDockClose(600);
    });
  });
  artifactTrigger.addEventListener('click', function () { if (!isConnectionBlocking()) openMenu('artifact'); });
  moreTrigger.addEventListener('click', function () { if (!isConnectionBlocking()) openMenu('more'); });
  autoUpdateSwitch.addEventListener('click', function () {
    if (S.busy || isConnectionBlocking()) return;
    sendAction('toggle-paused');
  });
  updateLater.addEventListener('click', function () {
    if (S.busy) return;
    sendAction('update-later');
  });
  updateNow.addEventListener('click', function () {
    if (S.busy || isConnectionBlocking()) return;
    sendAction('update-now');
  });
  // ── M4b：版本入口、原生 popover 与原地只读读法 ─────────────────────
  versionTrigger.addEventListener('click', function () { toggleVersionPanel(versionTrigger); });
  dockVersionButton.addEventListener('click', function () { toggleVersionPanel(dockVersionButton); });
  versionContextTrigger.addEventListener('click', function () { toggleVersionPanel(versionContextTrigger); });
  versionUnavailableOpen.addEventListener('click', function () { toggleVersionPanel(versionUnavailableOpen); });
  versionClose.addEventListener('click', function () { closeVersionPanel(true); });
  versionList.addEventListener('click', function (event) {
    var button = event.target && event.target.closest ? event.target.closest('button[data-version-id]') : null;
    if (!button || button.disabled) return;
    chooseVersion(button.dataset.versionId);
  });
  versionPopover.addEventListener('keydown', function (event) {
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].indexOf(event.key) < 0) return;
    var buttons = Array.prototype.slice.call(versionList.querySelectorAll('button.version-item'));
    if (!buttons.length) return;
    var index = buttons.indexOf(document.activeElement);
    var next = null;
    if (event.key === 'ArrowDown') next = index < 0 ? 0 : (index + 1) % buttons.length;
    else if (event.key === 'ArrowUp') next = index < 0 ? buttons.length - 1 : (index - 1 + buttons.length) % buttons.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = buttons.length - 1;
    if (next === null) return;
    event.preventDefault();
    buttons[next].focus({ preventScroll: true });
  });
  versionCompare.addEventListener('click', function () {
    if (L.versionView && L.versionView.kind === 'diff') returnToOldVersion(true);
    else enterVersionDiff();
  });
  versionBack.addEventListener('click', function () { returnToCurrent(); });
  versionUnavailableBack.addEventListener('click', function () { returnToCurrent(); });
  selectionPrimary.addEventListener('click', function () {
    if (S.stale) reselectStale(); else insertSelected();
  });
  selectionDismiss.addEventListener('click', function () {
    if (S.stale) dismissStale(); else cancelSelected();
  });
  selectionAnnotate.addEventListener('click', function () { openAnnotationComposer(); });
  annotationComposerCancel.addEventListener('click', function () { closeAnnotationComposer(true); });
  annotationComposerSave.addEventListener('click', function () { saveAnnotation(); });
  annotationComposerText.addEventListener('input', function () {
    if (!L.composer) return;
    L.composer.text = annotationComposerText.value;
    annotationComposerError.hidden = true;
  });
  annotationComposerText.addEventListener('keydown', function (event) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      saveAnnotation();
    }
  });
  selectionDetailsToggle.addEventListener('click', function () {
    if (S.stale) return;
    L.detailsOpen = !L.detailsOpen;
    renderSelection();
    selectionBar.focus({ preventScroll: true });
  });
  errorRetry.addEventListener('click', function () { if (!S.busy) sendAction('host-retry'); });
  errorRepair.addEventListener('click', function () { if (!S.busy) sendAction('host-repair'); });
  errorDismiss.addEventListener('click', function () {
    if (!S.connection) return;
    L.connectionDismissed = JSON.stringify(S.connection);
    renderConnection();
  });

  // ── 加载成果、握手 ───────────────────────────────────────────────
  function onFrameLoad() {
    try {
      var doc = frame.contentDocument;
      var win = frame.contentWindow;
      if (!doc || !win || !doc.documentElement) throw new Error('same-origin document unavailable');
      L.childDoc = doc; L.childWin = win;
      L.ready = true;
      loadingCard.hidden = true;
      attachChild();
      updateSelectionSpace();
      drawOverlay();
      post({ type: 'ready', revision: REV });
      setLive('成果已载入。');
    } catch (error) {
      L.ready = false;
      loadingCard.textContent = '成果文档暂时无法载入';
      L.connectionDismissed = '';
      S.connection = { title: '成果文档暂时无法载入', copy: '请从共享案台重新打开，或稍后重试。', canRepair: false };
      renderAll();
    }
  }
  frame.addEventListener('load', onFrameLoad);
  frame.addEventListener('error', function () {
    L.ready = false;
    loadingCard.hidden = false;
    loadingCard.textContent = '成果文档暂时无法载入';
  });
  historyFrame.addEventListener('load', onHistoryFrameLoad);
  historyFrame.addEventListener('error', onHistoryFrameError);
  if (!ENTRY) {
    loadingCard.textContent = '缺少成果入口';
  } else {
    var safePath = ENTRY.split('/').filter(Boolean).map(encodeURIComponent).join('/');
    frame.src = '../' + safePath + '?wb-shell=1';
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent || window.parent === window) return;
    var data = event.data;
    if (!data || data.channel !== CHANNEL || data.type !== 'state' || !data.state) return;
    L.parentSeen = true;
    applyState(data.state);
  });

  // 初始壳立即可显示；等父级 state 到来再更新内容。
  renderAll();
  window.__dshM3 = {
    getState: function () { return S; },
    getLocal: function () { return L; },
    post: post,
  };
})();
