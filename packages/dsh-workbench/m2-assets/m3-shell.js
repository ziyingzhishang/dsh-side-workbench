/* 共享案台 M3：全画布 + 按需工具坞 + 驻留指认条。
   本壳不读取或改写成果内容；所有修改都经父级白名单 API 完成。 */
(function () {
  'use strict';

  var CHANNEL = 'dsh-workbench-m2';
  var BRIDGE_CHANNEL = 'dsh-workbench-m2-bridge';
  var BRIDGE_PROTOCOL = 1;
  var params = new URLSearchParams(window.location.search);
  var REV = params.get('rev') || '';
  var ENTRY = params.get('entry') || '';
  var $ = function (id) { return document.getElementById(id); };

  var workbench = $('workbench');
  var frame = $('artifact');
  var loadingCard = $('loadingCard');
  var dock = $('dock');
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
  var selectionDismiss = $('selectionDismiss');
  var selectionDetailsToggle = $('selectionDetailsToggle');
  var selectionDetails = $('selectionDetails');
  var selectionSelector = $('selectionSelector');
  var selectionFullExcerpt = $('selectionFullExcerpt');
  var selectionFootnote = $('selectionFootnote');
  var selectionAnnotate = $('selectionAnnotate');
  var annotationLayer = $('annotationLayer');
  var annotationRanges = $('annotationRanges');
  var annotationCallouts = $('annotationCallouts');
  var annotationFlags = $('annotationFlags');
  var annotationComposer = $('annotationComposer');
  var annotationComposerLabel = $('annotationComposerLabel');
  var annotationComposerExcerpt = $('annotationComposerExcerpt');
  var annotationComposerText = $('annotationComposerText');
  var annotationComposerError = $('annotationComposerError');
  var annotationComposerSave = $('annotationComposerSave');
  var annotationComposerCancel = $('annotationComposerCancel');
  var annotationTrigger = $('annotationTrigger');
  var annotationTriggerCount = $('annotationTriggerCount');
  var annotationTriggerSep = $('annotationTriggerSep');
  var annotationToolbar = $('annotationToolbar');
  var annotationToolbarList = $('annotationToolbarList');
  var annotationToolbarCount = $('annotationToolbarCount');
  var annotationToolbarSummary = $('annotationToolbarSummary');
  var annotationToolbarAdd = $('annotationToolbarAdd');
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
    artifactId: '', revision: REV, viewedRevision: REV, entryName: ENTRY, contentUrl: '',
    artifacts: [], paused: false, busy: null, pendingUpdate: null,
    selected: null, stale: null, notice: '', connection: null,
    versions: null, versionPolicy: null, annotations: [], annotationDrawerOpen: false,
    hostTopbar: false,
    theme: 'dark', annotationSelectedId: null,
  };
  var L = {
    ready: false, mode: 'browse', textPointerDown: false, textPointerMoved: false, pointerX: 0, pointerY: 0, pointerSelection: '',
    suppressClick: false, selection: null, selectionReceipt: null,
    selectionPending: false, preSelectionReceipt: null, detailsOpen: false, dockHoverSuppressed: false,
    menu: null, confirmRemoveId: null, dismissedStale: null, connectionDismissed: '',
    hoverTarget: null, lastNotice: '', toastTimer: 0, dockTimer: 0, overlayRaf: 0, textRaf: 0,
    annotationGeometry: {}, bridgeReadyTimer: 0,
    childDoc: null, childWin: null, listeningDoc: null, listeners: null, parentSeen: false,
    versionView: null, versionPanelOpen: false, versionPanelOpener: null, versionPanelTrigger: null,
    currentReturn: null, versionOldScroll: null, versionListSignature: '',
    versionRequest: 0, versionDiffActiveKey: '', versionDiffCache: {}, versionFocusAfter: null,
    topbarSignature: '',
    composer: null, composerHandledReceipt: null,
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
  // R1-1：父（Host）origin 由 location.ancestorOrigins[0] 推导，回退 document.referrer；
  // 拿不到可信父 origin 时 fail-closed（不广播、不收单）。
  function parentOrigin() {
    try {
      if (window.parent !== window && location.ancestorOrigins && location.ancestorOrigins.length > 0) {
        return location.ancestorOrigins[0];
      }
    } catch (e) { /* 忽略 */ }
    try {
      if (document.referrer) return new URL(document.referrer).origin;
    } catch (e) { /* 忽略 */ }
    return null;
  }
  function post(payload) {
    if (window.parent === window) return;
    var origin = parentOrigin();
    if (!origin) return;
    payload.channel = CHANNEL;
    window.parent.postMessage(payload, origin);
  }
  function sendAction(action, extra) {
    var message = { type: 'action', action: action };
    if (extra) Object.keys(extra).forEach(function (key) { message[key] = extra[key]; });
    post(message);
  }
  // R1-1：产物 origin 由 contentUrl 解析，用于跨源桥的精确 targetOrigin 与入站 origin 校验。
  function artifactOrigin() {
    if (typeof S.contentUrl !== 'string' || !S.contentUrl) return null;
    try { return new URL(S.contentUrl).origin; } catch (e) { return null; }
  }
  // 同步给桥的批注白名单字段（桥据此计算字符级几何并回传）；带 revision 绑定，旧修订几何作废。
  function currentAnnotationPayload() {
    return {
      revision: S.revision,
      annotations: S.annotations.map(function (a) {
        return { id: a.id, number: a.number, selector: a.selector, kind: a.kind, textStart: a.textStart, textEnd: a.textEnd, status: a.status };
      }),
    };
  }
  // M6h：右侧批注索引/卡片选中时，宿主转来定位请求，把成果滚到对应锚点。
  function revealAnnotation(noteId, selector) {
    if (!L.ready || typeof selector !== 'string' || !selector) return;
    sendBridge('bridge-scroll-to', { selector: selector });
    // 滚动后桥会重发几何，这里再补一次重绘兜底。
    scheduleOverlay();
    window.setTimeout(function () { if (L.ready) scheduleOverlay(); }, 160);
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
  // 文本锚点：以选区锚点元素内的纯文本偏移为准（不依赖可能变化的文本节点）。
  // 写入时只计算偏移；渲染时用同一套文本节点遍历还原，因此跨段落选区也能精确落位。
  function textOffsetIn(root, node, offset) {
    if (!root || !node || !L.childDoc) return null;
    try {
      var probe = L.childDoc.createRange();
      probe.setStart(root, 0);
      probe.setEnd(node, offset);
      return probe.toString().length;
    } catch (e) { return null; }
  }
  function clearLocalSelection(removeNative) {
    L.selection = null;
    L.selectionReceipt = null;
    L.selectionPending = false;
    L.preSelectionReceipt = null;
    L.detailsOpen = false;
    if (removeNative) {
      sendBridge('bridge-clear-selection', {});
      if (L.childWin) {
        try { L.childWin.getSelection().removeAllRanges(); } catch (e) { /* 忽略 */ }
      }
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
  function annotationAnchorKey(anchor) {
    if (!anchor) return '';
    return [anchor.kind || '', anchor.selector || '',
      Number.isInteger(anchor.textStart) ? anchor.textStart : '',
      Number.isInteger(anchor.textEnd) ? anchor.textEnd : ''].join('|');
  }
  function prepareComposerForAnchor(next) {
    var key = annotationAnchorKey(next);
    // 点选同一锚点时保留未保存文字；换锚点才丢弃上一处未保存草稿。
    if (L.composer && L.composer.key !== key) {
      L.composer = null;
      annotationComposerError.hidden = true;
    }
    return key;
  }
  function selectElement(element) {
    if (!element || element.nodeType !== 1) return;
    var raw = elementText(element);
    var next = {
      kind: 'element', node: element, selector: cssPath(element), tag: element.localName,
      label: truncate(raw, 120), excerpt: truncate(raw, 600),
    };
    prepareComposerForAnchor(next);
    L.selection = next;
    L.selectionPending = true;
    L.preSelectionReceipt = S.selected ? S.selected.receipt : null;
    L.selectionReceipt = null;
    L.detailsOpen = false;
    L.hoverTarget = null;
    L.menu = null;
    drawOverlay(); renderAll(); publishSelection();
  }
  function captureTextSelection() {
    L.textRaf = 0;
    if (!L.ready || L.mode !== 'annotate' || !L.childWin) return;
    var selection = L.childWin.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
    var range = selection.getRangeAt(0);
    var text = normalizeText(selection.toString());
    if (!text) return;
    if (rangeRects(range).length === 0) return;
    var anchor = nearestLocatable(range.commonAncestorContainer);
    var textStart = anchor ? textOffsetIn(anchor, range.startContainer, range.startOffset) : null;
    var textEnd = anchor ? textOffsetIn(anchor, range.endContainer, range.endOffset) : null;
    if (textStart === null || textEnd === null || textEnd <= textStart) { textStart = null; textEnd = null; }
    var next = {
      kind: 'text', range: range.cloneRange(), selector: anchor ? cssPath(anchor) : '',
      tag: anchor ? anchor.localName : null, label: truncate(text, 120), excerpt: truncate(text, 600),
      textStart: textStart, textEnd: textEnd,
    };
    prepareComposerForAnchor(next);
    L.selection = next;
    L.selectionPending = true;
    L.preSelectionReceipt = S.selected ? S.selected.receipt : null;
    L.selectionReceipt = null;
    L.detailsOpen = false;
    L.menu = null;
    drawOverlay(); renderAll();
    // 拖选过程中每个 selectionchange 只更新本地预览；松开鼠标后再发布最终选区，
    // 避免多个中间选区请求并发返回、旧回执把最终选区清掉的竞态。
    if (!L.textPointerDown) publishSelection();
  }
  function scheduleTextCapture() {
    if (L.textRaf) return;
    L.textRaf = window.requestAnimationFrame(function () { L.textRaf = 0; captureTextSelection(); });
  }

  // ── 批注输入：贴着当前选区打开，保存后才进入右侧批注栏 ─────────────
  function annotationComposePayload() {
    var selected = S.selected;
    if (!selected) return null;
    var local = L.selection && L.selectionReceipt === selected.receipt ? L.selection : null;
    return {
      selector: selected.selector,
      tag: selected.tag || '',
      label: selected.label || (selected.kind === 'text' ? '选中的文字' : (selected.tag || '元素')),
      excerpt: selected.excerpt || '',
      kind: selected.kind,
      textStart: selected.kind === 'text' && local ? local.textStart : null,
      textEnd: selected.kind === 'text' && local ? local.textEnd : null,
    };
  }
  function selectionAnchorRect() {
    var rects = [];
    if (L.selection) {
      if (L.selection.kind === 'element') {
        if (L.selection.node && L.selection.node.isConnected) rects = [rectOf(L.selection.node)];
        else if (L.selection.bridgeRect && L.selection.bridgeRect.width > 0) rects = [L.selection.bridgeRect];
      } else {
        if (L.selection.range) rects = rangeRects(L.selection.range);
        else if (Array.isArray(L.selection.bridgeRects) && L.selection.bridgeRects.length) rects = L.selection.bridgeRects;
      }
    } else if (S.selected && L.childDoc && S.selected.selector) {
      var node = null;
      try { node = L.childDoc.querySelector(S.selected.selector); } catch (e) { node = null; }
      if (!node) return null;
      rects = [rectOf(node)];
    }
    rects = rects.filter(function (r) {
      return r.width > 0 && r.height > 0 && r.x < window.innerWidth && r.y < window.innerHeight
        && r.x + r.width > 0 && r.y + r.height > 0;
    });
    if (!rects.length) return null;
    var left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    rects.forEach(function (r) {
      left = Math.min(left, r.x); top = Math.min(top, r.y);
      right = Math.max(right, r.x + r.width); bottom = Math.max(bottom, r.y + r.height);
    });
    left = Math.max(0, left); top = Math.max(0, top);
    right = Math.min(window.innerWidth, right); bottom = Math.min(window.innerHeight, bottom);
    if (right <= left || bottom <= top) return null;
    return { x: left, y: top, width: right - left, height: bottom - top };
  }
  function positionAnnotationComposer() {
    if (!annotationComposer || annotationComposer.hidden) return;
    var vw = window.innerWidth, vh = window.innerHeight;
    var width = annotationComposer.offsetWidth;
    var height = annotationComposer.offsetHeight;
    var margin = 10, gap = 10;
    var anchor = selectionAnchorRect();
    var left, top, placement;
    if (!anchor) {
      left = Math.max(margin, Math.round((vw - width) / 2));
      top = Math.max(margin, vh - height - 112);
      placement = 'floating';
    } else {
      // 贴着元素左缘；右侧放不下时向内收，放在元素下方或上方。
      left = Math.max(margin, Math.min(anchor.x, vw - width - margin));
      var below = anchor.y + anchor.height + gap;
      var above = anchor.y - gap - height;
      if (below + height <= vh - margin) {
        top = below; placement = 'below';
      } else if (above >= margin) {
        top = above; placement = 'above';
      } else {
        top = Math.max(margin, Math.min(below, vh - height - margin));
        placement = 'overlay';
      }
    }
    annotationComposer.dataset.placement = placement;
    if (anchor) {
      // 气泡尾巴的水平中心跟随选区中心。14px 圆角 + 12px 旋转尾巴的半对角线还需要留白。
      // 宽元素（独占一行）让整窗居中到选区中心；窄元素保持左对齐，仅在尾巴会被挤到圆角安全区外时再尝试居中。
      var tailInset = 28;
      var anchorCenter = anchor.x + anchor.width / 2;
      var centeredLeft = Math.max(margin, Math.min(anchorCenter - width / 2, vw - width - margin));
      if (anchor.width >= width) left = centeredLeft;
      var tailCenter = Math.max(left + tailInset, Math.min(anchorCenter, left + width - tailInset));
      if (Math.abs(tailCenter - anchorCenter) > 0.5) {
        var centeredTail = Math.max(centeredLeft + tailInset, Math.min(anchorCenter, centeredLeft + width - tailInset));
        if (Math.abs(centeredTail - anchorCenter) < Math.abs(tailCenter - anchorCenter)) {
          left = centeredLeft;
          tailCenter = centeredTail;
        }
      }
      annotationComposer.style.setProperty('--composer-tail-x', Math.round(tailCenter - left - 6) + 'px');
    }
    annotationComposer.style.left = Math.round(left) + 'px';
    annotationComposer.style.top = Math.round(top) + 'px';
  }
  function renderComposer() {
    if (!annotationComposer) return;
    var c = L.composer;
    if (!c || L.versionView || S.stale) { annotationComposer.hidden = true; return; }
    annotationComposer.hidden = false;
    var composerLabel = c.kind === 'text'
      ? '选中的文字' : (c.label || c.tag || '元素');
    annotationComposerLabel.textContent = composerLabel;
    annotationComposerLabel.title = composerLabel;
    var composerExcerpt = c.excerpt ? '“' + truncate(c.excerpt, 150) + '”' : '';
    annotationComposerExcerpt.textContent = composerExcerpt;
    annotationComposerExcerpt.hidden = !composerExcerpt;
    if (annotationComposerText.value !== c.text) annotationComposerText.value = c.text;
    var current = S.selected && S.selected.receipt === c.receipt ? S.selected : null;
    annotationComposerSave.disabled = !current || isConnectionBlocking() || Boolean(S.busy);
    positionAnnotationComposer();
  }
  function maybeAutoOpenAnnotationComposer() {
    if (!S.selected || S.stale || isConnectionBlocking() || !L.selection) return;
    if (L.selectionReceipt !== S.selected.receipt) return;
    if (L.composer && L.composer.receipt === S.selected.receipt) return;
    if (L.composerHandledReceipt === S.selected.receipt) return;
    openAnnotationComposer();
  }
  function openAnnotationComposer() {
    if (!S.selected || S.busy || isConnectionBlocking() || S.stale) return;
    var anchor = annotationComposePayload();
    if (!anchor) return;
    var key = annotationAnchorKey(anchor);
    var same = Boolean(L.composer && L.composer.key === key);
    if (same) {
      // 同一锚点的新回执只刷新回执和标签，不重置输入框里的文字。
      L.composer.receipt = S.selected.receipt;
      L.composer.selector = anchor.selector;
      L.composer.kind = anchor.kind;
      L.composer.tag = anchor.tag || '';
      L.composer.label = anchor.label || '';
      L.composer.excerpt = anchor.excerpt || '';
      L.composer.textStart = anchor.textStart;
      L.composer.textEnd = anchor.textEnd;
    } else {
      L.composer = {
        receipt: S.selected.receipt, key: key, selector: anchor.selector, kind: anchor.kind,
        tag: anchor.tag || '', label: anchor.label || '', excerpt: anchor.excerpt || '', text: '',
        textStart: anchor.textStart, textEnd: anchor.textEnd,
      };
    }
    L.composerHandledReceipt = S.selected.receipt;
    annotationComposerError.hidden = true;
    renderComposer();
    annotationComposerText.focus({ preventScroll: true });
    setLive(same
      ? '已回到原选区的批注输入框，已保留刚写的文字；⌘/Ctrl + Enter 保存。'
      : '已在选区旁打开批注输入框；⌘/Ctrl + Enter 保存，不会自动发送。');
  }
  function closeAnnotationComposer(focusSelection) {
    if (!L.composer) return;
    var receipt = L.composer.receipt;
    L.composerHandledReceipt = receipt;
    L.composer = null;
    annotationComposerError.hidden = true;
    if (receipt && S.selected && S.selected.receipt === receipt) {
      sendAction('cancel-selection', { receipt: receipt });
    }
    clearLocalSelection(true);
    renderAll();
    if (focusSelection) {
      var target = $('viewport');
      if (target) target.focus({ preventScroll: true });
    }
  }
  function saveAnnotation() {
    var c = L.composer;
    if (!c) return;
    if (!S.selected || S.selected.receipt !== c.receipt || isConnectionBlocking() || Boolean(S.busy)) {
      setLive('当前选区还在确认，请稍候再保存。');
      return;
    }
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
        kind: c.kind,
        textStart: c.kind === 'text' && Number.isInteger(c.textStart) ? c.textStart : null,
        textEnd: c.kind === 'text' && Number.isInteger(c.textEnd) ? c.textEnd : null,
      },
      comment: comment.slice(0, 20000),
    });
    // 保存只创建批注，不发送；同时清掉服务端临时选区，避免下一次操作沿用旧回执。
    sendAction('cancel-selection', { receipt: c.receipt });
    L.composerHandledReceipt = c.receipt;
    L.composer = null;
    annotationComposerError.hidden = true;
    clearNativeText();
    clearLocalSelection(false);
    renderAll();
    setLive('批注已保存；右侧批注栏会出现这条批注，成果元素上会出现编号旗标。');
  }
  // M6e：批注在成果上呈现为「精确文字范围/元素框 + 紧跟其后的 callout」。
  // 偏移锚点命中失败时不退化为整块高亮，避免把批注指到错误的内容上。
  function annotationTextRange(note) {
    if (!note || note.kind !== 'text' || !Number.isInteger(note.textStart)
      || !Number.isInteger(note.textEnd) || note.textEnd <= note.textStart) return null;
    var anchor = null;
    try { anchor = L.childDoc.querySelector(note.selector); } catch (e) { anchor = null; }
    if (!anchor) return null;
    var walker = L.childDoc.createTreeWalker(anchor, 4, null);
    var pos = 0;
    var startNode = null, startOffset = 0, endNode = null, endOffset = 0;
    var node = null;
    while ((node = walker.nextNode())) {
      var len = node.nodeValue ? node.nodeValue.length : 0;
      if (!startNode && note.textStart >= pos && note.textStart <= pos + len) {
        startNode = node; startOffset = note.textStart - pos;
      }
      if (note.textEnd >= pos && note.textEnd <= pos + len) {
        endNode = node; endOffset = note.textEnd - pos; break;
      }
      pos += len;
    }
    if (!startNode || !endNode) return null;
    var range = L.childDoc.createRange();
    try {
      range.setStart(startNode, startOffset);
      range.setEnd(endNode, endOffset);
    } catch (e) { return null; }
    if (range.collapsed) return null;
    return range;
  }
  function rectsOverlap(a, b, gap) {
    var g = gap == null ? 4 : gap;
    return !(a.x + a.width + g <= b.x || b.x + b.width + g <= a.x
      || a.y + a.height + g <= b.y || b.y + b.height + g <= a.y);
  }
  function renderAnnotations() {
    if (!annotationLayer || !annotationRanges || !annotationCallouts) return;
    annotationRanges.replaceChildren();
    annotationCallouts.replaceChildren();
    if (annotationFlags) annotationFlags.replaceChildren();
    if (!L.ready || L.versionView || !S.annotations.length) { postAnnotationGeometry(); return; }
    var flagStacks = {};
    S.annotations.forEach(function (note) {
      if (!note || typeof note.selector !== 'string' || !note.selector) return;
      // R1-1：批注几何由产物侧桥按「字符范围/元素 rect」回传，壳只消费 geometry，不再读产物 DOM。
      var geometry = L.annotationGeometry ? L.annotationGeometry[note.id] : null;
      if (!geometry || !Array.isArray(geometry.rects) || !geometry.rects.length) return;
      var isText = note.kind === 'text';
      var rects = geometry.rects.filter(function (r) {
        return r.width > 0 && r.height > 0 && r.x < window.innerWidth && r.y < window.innerHeight
          && r.x + r.width > 0 && r.y + r.height > 0;
      });
      if (!rects.length) return;
      rects.forEach(function (r) {
        var box = document.createElement('div');
        box.className = 'annotation-range';
        box.dataset.status = note.status || 'draft';
        box.dataset.kind = isText ? 'text' : 'element';
        box.dataset.noteId = note.id;
        if (note.id === S.annotationSelectedId) box.classList.add('is-selected');
        box.style.left = r.x + 'px';
        box.style.top = r.y + 'px';
        box.style.width = r.width + 'px';
        box.style.height = r.height + 'px';
        box.setAttribute('role', 'button');
        box.setAttribute('tabindex', '0');
        box.setAttribute('aria-label', '查看批注 ' + (note.number || '')
          + (note.label ? '：' + truncate(note.label, 40) : ''));
        box.addEventListener('click', function (event) {
          event.preventDefault();
          event.stopPropagation();
          sendAction('annotation-open', { noteId: note.id });
        });
        box.addEventListener('keydown', function (event) {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          event.stopPropagation();
          sendAction('annotation-open', { noteId: note.id });
        });
        annotationRanges.appendChild(box);
      });
      if (annotationFlags) {
        // 每条批注在锚点右上缘放一个编号旗标；同一锚点的多条批注沿上缘逐个向左让位。
        var flagKey = [note.selector || '', note.kind || '', note.textStart == null ? '' : note.textStart,
          note.textEnd == null ? '' : note.textEnd].join('|');
        var stack = flagStacks[flagKey] || 0;
        flagStacks[flagKey] = stack + 1;
        var anchorRect = geometry.anchor || rects[0];
        var flag = document.createElement('button');
        flag.type = 'button';
        flag.className = 'annotation-flag';
        flag.dataset.noteId = note.id;
        flag.dataset.status = note.status || 'draft';
        if (note.id === S.annotationSelectedId) flag.classList.add('is-selected');
        var flagX = anchorRect.x + anchorRect.width - 2 - stack * 24;
        var flagY = anchorRect.y + Math.min(12, anchorRect.height / 2);
        flag.style.left = Math.max(8, Math.min(flagX, window.innerWidth - 8)) + 'px';
        flag.style.top = Math.max(10, Math.min(flagY, window.innerHeight - 10)) + 'px';
        flag.setAttribute('aria-label', '查看批注 ' + (note.number || '')
          + (note.label ? '：' + truncate(note.label, 40) : ''));
        flag.title = '查看批注 ' + (note.number || '') + (note.label ? '：' + truncate(note.label, 40) : '');
        var flagText = document.createElement('span');
        flagText.textContent = note.number == null ? '•' : String(note.number);
        flag.appendChild(flagText);
        flag.addEventListener('click', function (event) {
          event.preventDefault();
          event.stopPropagation();
          sendAction('annotation-open', { noteId: note.id });
        });
        flag.addEventListener('keydown', function (event) {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          event.stopPropagation();
          sendAction('annotation-open', { noteId: note.id });
        });
        annotationFlags.appendChild(flag);
      }
    });
    postAnnotationGeometry();
  }

  // M6h：把当前可见批注锚点的坐标交给宿主，用于与右侧常驻批注栏连线。
  function postAnnotationGeometry() {
    var cards = [];
    if (L.ready && !L.versionView && S.annotations.length && annotationRanges) {
      var boxes = annotationRanges.querySelectorAll('.annotation-range');
      var first = {};
      for (var i = 0; i < boxes.length; i += 1) {
        var box = boxes[i];
        var id = box.dataset.noteId;
        if (!id || first[id] || box.hidden) continue;
        var rect = box.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        first[id] = {
          id: id,
          x: Math.round(rect.right - 2),
          y: Math.round(rect.top + Math.min(rect.height / 2, 13)),
          visible: true,
        };
      }
      for (var noteId in first) {
        if (Object.prototype.hasOwnProperty.call(first, noteId)) cards.push(first[noteId]);
      }
    }
    post({ type: 'annotation-geometry', cards: cards });
  }

  // ── 外层叠加层：高亮、悬停框 ─────────────────────────────────────
  function drawOverlay() {
    if (!L.ready || !L.selection) { selLayer.replaceChildren(); return; }
    var s = L.selection;
    var rects = [];
    if (s.kind === 'element') {
      if (s.node && s.node.isConnected) rects = [rectOf(s.node)];
      else if (s.bridgeRect && s.bridgeRect.width > 0) rects = [s.bridgeRect];
      else {
        L.selection = null; L.selectionReceipt = null; L.selectionPending = false; L.preSelectionReceipt = null;
        L.composer = null; annotationComposerError.hidden = true;
        selLayer.replaceChildren(); renderSelection(); return;
      }
    } else {
      if (s.range) rects = rangeRects(s.range);
      else if (Array.isArray(s.bridgeRects) && s.bridgeRects.length) rects = s.bridgeRects;
      else rects = [];
    }
    var boxes = rects.filter(function (r) { return r.width > 0 && r.height > 0; }).map(function (r) {
      var box = document.createElement('div');
      box.className = 'sel-box';
      box.dataset.kind = s.kind;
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
    L.overlayRaf = window.requestAnimationFrame(function () {
      L.overlayRaf = 0;
      drawOverlay();
      renderAnnotations();
      positionAnnotationComposer();
    });
  }
  function hideHover() {
    L.hoverTarget = null;
    hoverBox.hidden = true;
  }
  function drawHover(target) {
    if (!target || target.nodeType !== 1 || L.mode !== 'annotate' || !L.ready) { hideHover(); return; }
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
    L.textPointerDown = false;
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
        // 菜单/坞打开时，先点击成果只收起它们，不立即指认。
        if (L.menu) {
          L.menu = null;
          L.suppressClick = true;
          window.setTimeout(function () { L.suppressClick = false; }, 0);
          renderAll();
          return;
        }
        if (event.button !== 0) return;
        // 单一批注态：不拦截 pointerdown，让按住拖选与单击点选都由浏览器自然产生。
        L.textPointerDown = true;
        L.textPointerMoved = false;
        L.pointerX = event.clientX;
        L.pointerY = event.clientY;
        var startSelection = L.childWin ? L.childWin.getSelection() : null;
        L.pointerSelection = startSelection && startSelection.rangeCount > 0 && !startSelection.isCollapsed
          ? normalizeText(startSelection.toString()) : '';
        hideHover();
      },
      click: function (event) {
        if (!L.ready || L.mode === 'browse') return;
        if (L.suppressClick) {
          L.suppressClick = false;
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        var selection = L.childWin ? L.childWin.getSelection() : null;
        var selectedText = selection && selection.rangeCount > 0 && !selection.isCollapsed ? normalizeText(selection.toString()) : '';
        // 单击时只采纳本次手势新产生的选区（如双击选词），旧选区残留不能劫持元素点选。
        if (selectedText && (selectedText !== L.pointerSelection || event.detail > 1)) {
          scheduleTextCapture();
          return;
        }
        if (event.target && event.target.nodeType === 1) selectElement(event.target);
      },
      mouseup: function (event) {
        if (L.mode !== 'annotate' || !L.textPointerDown) return;
        L.textPointerDown = false;
        var moved = L.textPointerMoved || Math.abs(event.clientX - L.pointerX) > 3 || Math.abs(event.clientY - L.pointerY) > 3;
        L.textPointerMoved = false;
        if (moved) {
          // 拖选结束时浏览器还会派发 click；这次 click 属于文字选择，不是点选元素。
          L.suppressClick = true;
          window.setTimeout(function () { L.suppressClick = false; }, 0);
          if (L.ready) scheduleTextCapture();
        }
      },
      selectionchange: function () { if (L.ready && L.mode === 'annotate') scheduleTextCapture(); },
      pointermove: function (event) {
        if (!L.ready || L.mode !== 'annotate') { hideHover(); return; }
        if (L.textPointerDown) {
          if (Math.abs(event.clientX - L.pointerX) > 3 || Math.abs(event.clientY - L.pointerY) > 3) L.textPointerMoved = true;
          if (L.textPointerMoved) hideHover();
          return;
        }
        if (!event.target || event.target.nodeType !== 1) { hideHover(); return; }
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
    sendBridge('bridge-clear-selection', {});
    if (!L.childWin) return;
    try { L.childWin.getSelection().removeAllRanges(); } catch (e) { /* 忽略 */ }
  }

  // ── 父级状态 ─────────────────────────────────────────────────────
  function applyState(next) {
    if (!next || typeof next !== 'object') return;
    var entering = S.artifactId !== (next.artifactId || '');
    if (entering) {
      if (L.versionView || L.versionPanelOpen) resetVersionState(false);
      L.textPointerDown = false;
      L.selection = null; L.selectionReceipt = null; L.selectionPending = false;
      L.preSelectionReceipt = null;
      L.detailsOpen = false; L.confirmRemoveId = null; L.dismissedStale = null;
      L.composer = null; L.composerHandledReceipt = null;
      annotationComposerError.hidden = true;
      L.mode = 'browse';
    }
    S.artifactId = next.artifactId || '';
    S.revision = next.revision || REV;
    S.viewedRevision = next.revision || S.revision;
    S.entryName = next.entryName || S.entryName;
    // R1-1：产物独立 origin（contentUrl），跨源加载；仅在首次或切换成果/换 cap 时改 src，避免打断交互。
    var contentUrl = typeof next.contentUrl === 'string' && next.contentUrl ? next.contentUrl : '';
    if (contentUrl && contentUrl !== S.contentUrl) {
      S.contentUrl = contentUrl;
      // 换产物（新 cap/新 origin）：旧桥状态与旧几何全部作废，重新等待桥握手。
      L.ready = false;
      L.annotationGeometry = {};
      L.childDoc = null; L.childWin = null;
      if (L.selection) clearLocalSelection(false);
      window.clearTimeout(L.bridgeReadyTimer);
      try {
        var nextUrl = new URL(contentUrl);
        var curSrc = frame.getAttribute('src');
        if (curSrc !== nextUrl.href) frame.src = nextUrl.href;
      } catch (e) { /* 非法 contentUrl 忽略，沿用当前帧 */ }
    }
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
    sendBridge('bridge-annotations', currentAnnotationPayload());
    S.annotationDrawerOpen = Boolean(next.annotationDrawerOpen);
    S.theme = next.theme === 'light' ? 'light' : 'dark';
    S.annotationSelectedId = typeof next.annotationSelectedId === 'string' ? next.annotationSelectedId : null;
    if (typeof next.hostTopbar === 'boolean') S.hostTopbar = next.hostTopbar;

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
    if (L.composer && !L.selection) {
      L.composer = null;
      annotationComposerError.hidden = true;
    }
    maybeAutoOpenAnnotationComposer();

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
    // M6h：顶部案台工具栏常驻展示，移除折叠把手与悬浮展开。
    // M6h 生产：由宿主绘制统一顶栏时，成果壳不再渲染自己的悬浮坞。
    dock.hidden = historical || S.hostTopbar;
    // M6g：主题跟随宿主；底部批注工具条显示总数与「添加到对话」，顶部不再保留重复入口。
    workbench.dataset.theme = S.theme;
    if (document.documentElement) { document.documentElement.dataset.theme = S.theme; document.documentElement.style.colorScheme = S.theme; }
    workbench.dataset.annotationDrawer = S.annotationDrawerOpen ? 'true' : 'false';
    var annotationCount = S.annotations.length;
    workbench.dataset.hasAnnotations = annotationCount > 0 ? 'true' : 'false';
    var editableNotes = S.annotations.filter(function (note) {
      return note && (note.status === 'draft' || note.status === 'inserted');
    });
    var insertedCount = editableNotes.filter(function (note) { return note.status === 'inserted'; }).length;
    var draftCount = editableNotes.length - insertedCount;
    var frozenCount = S.annotations.filter(function (note) { return note && note.status === 'frozen'; }).length;
    var allFrozen = editableNotes.length === 0 && frozenCount > 0;
    if (annotationToolbar) {
      annotationToolbar.hidden = annotationCount === 0;
      annotationToolbar.dataset.open = S.annotationDrawerOpen ? 'true' : 'false';
      annotationToolbarCount.textContent = String(annotationCount);
      if (annotationToolbarList) {
        annotationToolbarList.setAttribute('aria-expanded', S.annotationDrawerOpen ? 'true' : 'false');
        annotationToolbarList.title = S.annotationDrawerOpen ? '收起批注列表' : '查看批注列表';
        annotationToolbarList.setAttribute('aria-label', (S.annotationDrawerOpen ? '收起批注列表，' : '查看批注列表，') + annotationCount + ' 条批注');
      }
      if (annotationToolbarSummary) {
        annotationToolbarSummary.textContent = allFrozen
          ? '已冻结 ' + frozenCount + ' 条 · 请到主窗编辑'
          : insertedCount > 0 && draftCount > 0
            ? '已入框 ' + insertedCount + ' · 待添加 ' + draftCount
            : insertedCount > 0 ? '已入框 ' + insertedCount + ' · 未发送' : '待添加 ' + draftCount;
      }
      if (annotationToolbarAdd) {
        var addDisabled = editableNotes.length === 0 || isConnectionBlocking() || Boolean(S.busy);
        annotationToolbarAdd.disabled = addDisabled;
        annotationToolbarAdd.textContent = allFrozen ? '已冻结' : (insertedCount > 0 && draftCount === 0 ? '更新到对话' : '添加到对话');
        annotationToolbarAdd.title = addDisabled
          ? (allFrozen ? '输入框里的批次已被手动修改，不再自动更新；请直接在主窗编辑并发送' : (editableNotes.length === 0 ? '当前没有可添加到对话的批注' : '正在处理上一批，请稍候'))
          : (insertedCount > 0 && draftCount === 0
            ? '修改后可把新文字原地更新到主窗输入框，不会自动发送'
            : '将待添加与已修改的批注放入主窗输入框，不会自动发送');
      }
    }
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
    // M6f：能用的选区直接在成果上就地写批注，不再常驻底部指认条；它只在旧指认失效时出现。
    selectionBar.hidden = !stale;
    workbench.dataset.selection = selected || stale ? 'true' : 'false';
    workbench.dataset.m2Selected = selected ? 'true' : 'false';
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
      selectionPrimary.hidden = false;
      selectionAnnotate.hidden = true;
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
    selectionBar.dataset.status = 'selected';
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
      : '为这条选区写批注，保存后会显示在成果上的对应位置；不会自动发送，也不会改动成果。';
    selectionPrimary.hidden = true;
    selectionAnnotate.hidden = true;
    selectionAnnotate.disabled = isConnectionBlocking() || Boolean(S.busy);
    selectionDismiss.disabled = Boolean(S.busy);
    selectionDetailsToggle.setAttribute('aria-label', L.detailsOpen ? '收起指认详情' : '展开指认详情');
  }
  function renderConnection() {
    var conn = S.connection;
    connectionError.hidden = !conn || L.connectionDismissed === JSON.stringify(conn);
    if (!conn) return;
    connectionTitle.textContent = conn.title || '暂时无法连接共享案台';
    connectionCopy.textContent = conn.copy || '成果仍在本地，可继续浏览；批注与带入暂不可用。';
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
  function visibleVersionEntry() { return L.versionView ? versionContextTrigger : dockVersionButton; }
  function syncVersionOffset() {
    if (!L.versionView || versionContext.hidden) return;
    var height = Math.ceil(versionContext.getBoundingClientRect().height);
    if (height > 0) workbench.style.setProperty('--history-offset', height + 'px');
  }

  // ── 渲染：版本身份、单条只读上下文、版本面板 ───────────────────────
  function renderVersionTriggers() {
    var current = currentVersion();
    var number = current ? current.number : null;
    dockVersionLabel.textContent = number !== null ? versionNumberLabel(number) : '版本';
    dockVersionButton.setAttribute('aria-label', number !== null
      ? '第 ' + number + ' 版。打开版本列表'
      : '当前版本尚未就绪。打开版本列表');
    dockVersionButton.title = '查看这份成果的版本';
    var expanded = L.versionPanelOpen ? 'true' : 'false';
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
    if (L.menu) {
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
    // 宿主常驻批注栏会把成果壳压到很矮（窄窗/堆叠布局），上面为 120px 最小高度兜底时可能超出视口。
    // 这里再按视口钳制一次：宁可面板变矮并在内部滚动（覆盖入口方向），也不让面板溢出可视区被裁掉。
    height = Math.max(0, Math.min(height, heightViewport - margin * 2));
    top = Math.min(Math.max(margin, top), Math.max(margin, heightViewport - margin - height));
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
    if (saved) {
      L.mode = saved.mode === 'annotate' ? 'annotate' : 'browse';
      L.detailsOpen = saved.detailsOpen;
      // 旧版回看期间桥在另一份只读快照上；回到当前页后把恢复的模式重新同步给桥，
      // 否则恢复的批注模式只在壳本地生效，点选/拖选不会回传。
      sendBridge('bridge-mode', { mode: L.mode });
    }
    L.menu = null; L.confirmRemoveId = null;
    post({ type: 'history-state', active: false });
    renderAll();
    drawOverlay();
    updateSelectionSpace();
    restoreWindowScroll(frame.contentWindow, saved && saved.scroll);
    if (focus) dockVersionButton.focus({ preventScroll: true });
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
    renderAnnotations();
    renderComposer();
    postTopbarState();
  }

  function postTopbarState() {
    if (window.parent === window) return;
    var current = currentVersion();
    var number = current ? current.number : null;
    var signature = L.mode + '|' + (L.versionPanelOpen ? '1' : '0') + '|' + (number === null ? '' : number);
    if (signature === L.topbarSignature) return;
    L.topbarSignature = signature;
    post({ type: 'topbar-state', mode: L.mode, versionOpen: Boolean(L.versionPanelOpen), versionNumber: number });
  }

  // ── 坞、菜单、键盘与按钮 ─────────────────────────────────────────
  function clearDockTimer() { window.clearTimeout(L.dockTimer); }
  function closeMenus() {
    if (!L.menu) return;
    L.menu = null;
    L.confirmRemoveId = null;
    renderAll();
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
    if (['browse', 'annotate'].indexOf(mode) < 0 || mode === L.mode) return;
    if (isConnectionBlocking() && mode !== 'browse') {
      showToast('连接中断：先重新连接共享案台', 'warn');
      return;
    }
    L.mode = mode;
    L.textPointerDown = false;
    L.suppressClick = false;
    hideHover();
    sendBridge('bridge-mode', { mode: mode });
    if (mode === 'browse') {
      // Esc / 浏览 只退出批注，保留已保存的批注与当前选区。
      if (L.composer) { closeAnnotationComposer(false); return; }
      if (L.selection) clearNativeText();
    }
    if (mode === 'annotate' && L.selection) clearNativeText();
    renderAll();
    drawOverlay();
    if (mode === 'annotate') setLive('已进入批注模式。点选一个元素，或拖选一段文字，松手后会在选中元素旁打开批注输入框；按 Esc 退出。');
    else setLive('已回到浏览，成果页面可以操作。');
  }
  function handleEscape() {
    if (L.composer) { closeAnnotationComposer(true); return; }
    if (L.versionPanelOpen) { closeVersionPanel(true); return; }
    if (L.versionView) { returnToCurrent(); return; }
    if (L.menu) { closeMenus(); return; }
    if (L.mode !== 'browse') { setMode('browse'); return; }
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
    L.mode = 'annotate';
    // 产物已跨源加载（wb-bridge 接管点选）：直接切本地模式时也必须把模式同步给桥，
    // 否则“重新选取”后的第一次点选会被仍处于 browse 的桥丢弃。
    sendBridge('bridge-mode', { mode: 'annotate' });
    sendAction('stale-reselect', { receipt: receipt });
    renderAll(); updateSelectionSpace();
    setLive('已进入批注模式。请重新点选元素或拖选文字；按 Esc 可退出。');
  }
  function cancelSelected() {
    if (!S.selected || S.busy) return;
    sendAction('cancel-selection', { receipt: S.selected.receipt });
  }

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
  document.addEventListener('pointerdown', function (event) {
    if (!L.menu) return;
    if (artifactMenu.contains(event.target) || moreMenu.contains(event.target)
      || artifactTrigger.contains(event.target) || moreTrigger.contains(event.target)) return;
    closeMenus();
  });
  document.addEventListener('pointerdown', function (event) {
    if (!L.versionPanelOpen) return;
    if (versionPopover.contains(event.target)) return;
    if (dockVersionButton.contains(event.target)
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
      if (L.mode === mode) return;
      setMode(mode);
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
    if (S.stale) reselectStale();
  });
  selectionDismiss.addEventListener('click', function () {
    if (S.stale) dismissStale(); else cancelSelected();
  });
  selectionAnnotate.addEventListener('click', function () { openAnnotationComposer(); });
  if (annotationTrigger) annotationTrigger.addEventListener('click', function () {
    if (L.versionPanelOpen) closeVersionPanel(false);
    clearDockTimer();
    sendAction('annotation-toggle');
  });
  if (annotationToolbarList) annotationToolbarList.addEventListener('click', function () {
    if (L.versionPanelOpen) closeVersionPanel(false);
    clearDockTimer();
    if (S.annotationDrawerOpen) sendAction('annotation-close');
    else sendAction('annotation-open');
  });
  if (annotationToolbarAdd) annotationToolbarAdd.addEventListener('click', function () {
    if (!L.ready || Boolean(S.busy) || isConnectionBlocking()) return;
    if (L.versionPanelOpen) closeVersionPanel(false);
    clearDockTimer();
    sendAction('annotation-add-batch');
  });
  annotationComposerText.addEventListener('input', function () {
    if (L.composer) L.composer.text = annotationComposerText.value;
    annotationComposerError.hidden = true;
  });
  annotationComposerText.addEventListener('keydown', function (event) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      saveAnnotation();
    }
  });
  annotationComposerSave.addEventListener('click', function () { saveAnnotation(); });
  annotationComposerCancel.addEventListener('click', function () { closeAnnotationComposer(true); });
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
  // R1-1：产物在独立 origin，ready 一律由 bridge-ready 握手确认，不能靠 frame load 事件
  // 或同源 contentDocument 判定（占位页/404/跨源都触发 load）。桥就绪后同步 mode 与批注，
  // 桥据此回传字符级几何。同源分支仅作旧部署兼容，且不把 ready 置真。
  function markArtifactReady() {
    if (L.ready) return;
    L.ready = true;
    window.clearTimeout(L.bridgeReadyTimer);
    loadingCard.hidden = true;
    sendBridge('bridge-mode', { mode: L.mode });
    sendBridge('bridge-annotations', currentAnnotationPayload());
    scheduleOverlay();
    post({ type: 'ready', revision: REV });
    setLive('成果已载入。');
  }
  function waitForBridgeReady() {
    L.ready = false;
    L.childDoc = null; L.childWin = null;
    L.annotationGeometry = {};
    loadingCard.hidden = false;
    loadingCard.textContent = '正在与成果页面建立安全连接…';
    window.clearTimeout(L.bridgeReadyTimer);
    L.bridgeReadyTimer = window.setTimeout(function () {
      if (!L.ready) {
        loadingCard.hidden = false;
        loadingCard.textContent = '成果页面未能建立安全连接，请点击重试。';
        setLive('成果页面未能建立连接，请点击重试。');
      }
    }, 8000);
  }
  function onFrameLoad() {
    try {
      var doc = frame.contentDocument;
      var win = frame.contentWindow;
      var loc = win && win.location;
      var href = loc && loc.href ? loc.href : '';
      var isHttp = href.indexOf('http://') === 0 || href.indexOf('https://') === 0;
      var isHtml = doc && doc.contentType && String(doc.contentType).toLowerCase().indexOf('html') >= 0;
      if (doc && win && doc.documentElement && isHtml && isHttp) {
        // 同源旧部署兼容（产物仍嵌在壳 origin，未注入桥）：走旧 DOM 监听。
        L.childDoc = doc; L.childWin = win;
        attachChild();
        updateSelectionSpace();
        drawOverlay();
        markArtifactReady();
        return;
      }
    } catch (error) { /* 跨源：contentDocument 抛 SecurityError，走桥握手 */ }
    // R1-1：桥在解析阶段（load 事件之前）就回 bridge-ready 并已置 ready=true；
    // load 事件后到，不得再用 waitForBridgeReady 把 ready 重置回 false。
    if (L.ready) return;
    waitForBridgeReady();
  }
  function sendBridge(type, extra) {
    if (!frame || !frame.contentWindow) return;
    var origin = artifactOrigin();
    if (!origin) return;
    var message = { channel: BRIDGE_CHANNEL, type: type };
    if (extra) Object.keys(extra).forEach(function (k) { message[k] = extra[k]; });
    try { frame.contentWindow.postMessage(message, origin); } catch (e) { /* 跨源/未就绪时忽略 */ }
  }
  function onBridgeMessage(event) {
    // 出站用精确 artifactOrigin，入站同样先验 origin（拒绝 'null'/'*' 与未知源），再验 source/channel。
    var origin = artifactOrigin();
    if (!origin || event.origin !== origin) return;
    if (event.source !== frame.contentWindow || frame.contentWindow === window) return;
    var data = event.data;
    if (!data || data.channel !== BRIDGE_CHANNEL) return;
    if (data.type === 'bridge-ready') {
      if (data.protocol !== BRIDGE_PROTOCOL) return;
      markArtifactReady();
      return;
    }
    if (data.type === 'bridge-annotation-geometry') {
      // 旧修订回传的几何直接丢弃，避免把过期高亮画到新画面上。
      if (typeof data.revision === 'string' && data.revision && data.revision !== S.revision) return;
      var geo = {};
      if (Array.isArray(data.annotations)) {
        data.annotations.forEach(function (item) {
          if (item && typeof item.id === 'string' && Array.isArray(item.rects)) {
            geo[item.id] = { rects: item.rects, anchor: item.anchor || null };
          }
        });
      }
      L.annotationGeometry = geo;
      if (L.ready) scheduleOverlay();
      return;
    }
    if (data.type === 'bridge-selection-geometry') {
      if (!L.ready || !L.selection) return;
      var current = L.selection;
      if (data.kind === 'element' && current.kind === 'element' && data.selector === current.selector) {
        if (!data.rect || !(data.rect.width > 0 && data.rect.height > 0)) return;
        current.bridgeRect = data.rect;
      } else if (data.kind === 'text' && current.kind === 'text' && data.selector === current.selector
        && data.textStart === current.textStart && data.textEnd === current.textEnd) {
        if (!Array.isArray(data.rects) || !data.rects.length) return;
        current.bridgeRects = data.rects;
      } else return;
      // 只更新几何：不重开/重置输入栏，草稿与焦点保持原样。
      scheduleOverlay();
      return;
    }
    if (data.type === 'bridge-scroll') { if (L.ready) { scheduleOverlay(); hideHover(); } return; }
    if (data.type === 'bridge-hover') {
      if (!L.ready || L.mode !== 'annotate') { hideHover(); return; }
      if (!data.selector) { hideHover(); return; }
      L.hoverTarget = data.selector;
      var hr = data.rect;
      if (hr && hr.width > 0 && hr.height > 0) {
        hoverBox.hidden = false;
        hoverBox.style.left = hr.x + 'px';
        hoverBox.style.top = hr.y + 'px';
        hoverBox.style.width = hr.width + 'px';
        hoverBox.style.height = hr.height + 'px';
        hoverBox.dataset.placement = hr.y < 34 ? 'inside' : 'above';
        hoverLabel.textContent = truncate(data.tag || '', 48);
      } else hideHover();
      return;
    }
    if (data.type === 'bridge-selection') {
      onBridgeSelection(data);
      return;
    }
  }
  function onBridgeSelection(data) {
    if (!L.ready || L.mode !== 'annotate') return;
    if (data.kind === 'element') {
      var next = {
        kind: 'element', selector: data.selector || '', tag: data.tag || '',
        label: truncate(data.label || '', 120), excerpt: truncate(data.text || data.label || '', 600),
        bridgeRect: data.rect || null,
      };
      if (!next.selector) return;
      prepareComposerForAnchor(next);
      L.selection = next;
      L.selectionPending = true;
      L.preSelectionReceipt = S.selected ? S.selected.receipt : null;
      L.selectionReceipt = null;
      L.detailsOpen = false;
      L.hoverTarget = null;
      L.menu = null;
      drawOverlay(); renderAll(); publishSelection();
      return;
    }
    if (data.kind === 'text') {
      var text = normalizeText(data.text || '');
      if (!text) return;
      // 桥回传精确 textStart/textEnd（产物内字符偏移），不再由壳按 normalizeText 长度推算。
      var start = Number.isInteger(data.textStart) ? data.textStart : null;
      var end = Number.isInteger(data.textEnd) ? data.textEnd : null;
      var nextText = {
        kind: 'text', selector: data.selector || '', tag: data.tag || null,
        label: truncate(text, 120), excerpt: truncate(text, 600),
        textStart: start, textEnd: end, bridgeRects: Array.isArray(data.rects) ? data.rects : [],
      };
      if (!nextText.selector) return;
      prepareComposerForAnchor(nextText);
      L.selection = nextText;
      L.detailsOpen = false;
      L.menu = null;
      if (data.preview) {
        // 拖选实时预览：只更新叠加层，不发布、不自动打开输入框，避免中间选区竞态。
        drawOverlay();
        return;
      }
      L.selectionPending = true;
      L.preSelectionReceipt = S.selected ? S.selected.receipt : null;
      L.selectionReceipt = null;
      L.hoverTarget = null;
      drawOverlay(); renderAll();
      publishSelection();
      return;
    }
  }
  frame.addEventListener('load', onFrameLoad);
  frame.addEventListener('error', function () {
    L.ready = false;
    L.annotationGeometry = {};
    window.clearTimeout(L.bridgeReadyTimer);
    loadingCard.hidden = false;
    loadingCard.textContent = '成果文档暂时无法载入';
  });
  window.addEventListener('message', onBridgeMessage);
  historyFrame.addEventListener('load', onHistoryFrameLoad);
  historyFrame.addEventListener('error', onHistoryFrameError);
  if (!ENTRY) {
    loadingCard.textContent = '缺少成果入口';
  } else {
    // R1-1：真实产物地址由父级 state 的 contentUrl（独立产物 origin）注入；收到前不预载相对路径，
    // 避免在壳 origin 上请求已被隔离拒绝的产物路径（会得到 404/占位页并被误判为已载入）。
    loadingCard.textContent = '正在载入成果…';
  }

  window.addEventListener('message', function (event) {
    // 入站同样先验 origin（拒绝 'null'/'*'/未知源），再验 source/channel。
    var origin = parentOrigin();
    if (!origin || event.origin !== origin) return;
    if (event.source !== window.parent || window.parent === window) return;
    var data = event.data;
    if (!data || data.channel !== CHANNEL) return;
    if (data.type === 'topbar-command') {
      if (data.command === 'set-mode') { setMode(data.mode); return; }
      if (data.command === 'set-version-open') {
        if (data.open === true && !L.versionPanelOpen) openVersionPanel(dockVersionButton);
        else if (data.open !== true && L.versionPanelOpen) closeVersionPanel(false);
        return;
      }
      return;
    }
    if (data.type === 'reveal-anchor') { revealAnnotation(data.noteId, data.selector); return; }
    if (data.type === 'clear-selection') {
      L.composer = null;
      L.composerHandledReceipt = null;
      annotationComposerError.hidden = true;
      clearLocalSelection(true);
      renderAll();
      setLive('当前选区已清除');
      return;
    }
    if (data.type !== 'state' || !data.state) return;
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
