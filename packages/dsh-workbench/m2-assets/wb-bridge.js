/* 共享案台 · 产物侧受限桥（R1-1）。
   只在产物 origin（http://a-<wb-id>.localhost:<port>）由服务端内存注入到产物 HTML，
   磁盘产物永不包含本文件。桥只做「只读测量 + 受限指令」，不向产物暴露任何壳/Host 能力。

   安全前提：
   - 服务端注入时带 data-parent-origin=<壳 origin>；桥先校验 location.ancestorOrigins[0]
     等于该 origin，否则完全不启用（防止把桥当作通用 postMessage 通道复用）。
   - 所有出站消息使用精确 targetOrigin=<壳 origin>，绝不用 '*'。
   - 只接受来自壳（event.origin === 壳 origin 且 event.source === window.parent）的
     白名单指令；未知指令/字段直接丢弃，不做通用命令通道。 */
(function () {
  'use strict';

  var CHANNEL = 'dsh-workbench-m2-bridge';
  var PROTOCOL = 1;
  var SHELL_ORIGIN = null;

  try {
    var script = document.currentScript;
    if (script && script.getAttribute && script.getAttribute('data-wb-bridge') === '') {
      SHELL_ORIGIN = script.getAttribute('data-parent-origin') || null;
    }
  } catch (e) { SHELL_ORIGIN = null; }

  // 只有被受信任壳嵌入（首祖先 origin 精确匹配注入值）时才启用。
  function ancestorMatches() {
    if (!SHELL_ORIGIN) return false;
    try {
      if (window.parent === window) return false;
      if (location.ancestorOrigins && location.ancestorOrigins.length > 0) {
        return location.ancestorOrigins[0] === SHELL_ORIGIN;
      }
      // 无 ancestorOrigins 的环境：用 try 读取 parent location 兜底，跨源会抛错。
      return window.parent.location.origin === SHELL_ORIGIN;
    } catch (e) {
      return false;
    }
  }

  if (!ancestorMatches()) return;

  var LIMITS = { selector: 300, text: 1000, label: 120, tag: 40 };

  function normalizeText(value) {
    return String(value == null ? '' : value).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function clamp(value, max) {
    var text = normalizeText(value);
    return text.length > max ? text.slice(0, max - 1) + '…' : text;
  }
  function send(message) {
    try { window.parent.postMessage(message, SHELL_ORIGIN); } catch (e) { /* 跨源或目标失效时忽略 */ }
  }
  function post(type, extra) {
    var message = { channel: CHANNEL, type: type };
    if (extra) Object.keys(extra).forEach(function (k) { message[k] = extra[k]; });
    send(message);
  }

  // —— 与 m3-shell 一致的只读测量（不依赖壳 DOM，只在产物内计算）——
  function cssPath(element) {
    if (!element || element.nodeType !== 1) return '';
    var doc = element.ownerDocument || document;
    if (element === doc.documentElement) return 'html';
    var parts = [];
    var current = element;
    while (current && current.nodeType === 1) {
      if (current === doc.documentElement) { parts.unshift('html'); break; }
      if (current.id) {
        var idSelector = '#' + (window.CSS && CSS.escape ? CSS.escape(current.id) : current.id.replace(/[^a-zA-Z0-9_-]/g, '\\$&'));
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
      if (cssPath(el)) return el;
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
  // 文本锚点：以锚点元素内的纯文本偏移为准（不依赖可能变化的文本节点）。
  // 写入时只计算偏移；渲染时用同一套文本节点遍历还原，因此跨段落选区也能精确落位。
  function textOffsetIn(root, node, offset) {
    if (!root || !node) return null;
    try {
      var probe = document.createRange();
      probe.setStart(root, 0);
      probe.setEnd(node, offset);
      return probe.toString().length;
    } catch (e) { return null; }
  }
  function scrollY() {
    return window.scrollY || window.pageYOffset || 0;
  }

  var mode = 'browse';
  var annotations = [];
  var annotationsRevision = null;
  var activeSelection = null;

  // 文本批注必须精确到字符范围：selector 锚点内 textStart/textEnd 之间的文字节点范围。
  function annotationTextRange(note) {
    if (!note || note.kind !== 'text' || !Number.isInteger(note.textStart)
      || !Number.isInteger(note.textEnd) || note.textEnd <= note.textStart) return null;
    var anchor = null;
    try { anchor = document.querySelector(note.selector); } catch (e) { anchor = null; }
    if (!anchor) return null;
    var walker = document.createTreeWalker(anchor, 4, null); // SHOW_TEXT = 4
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
    var range = document.createRange();
    try {
      range.setStart(startNode, startOffset);
      range.setEnd(endNode, endOffset);
    } catch (e) { return null; }
    if (range.collapsed) return null;
    return range;
  }

  // 每条批注计算 rects + anchor（包围盒），坐标=产物视口坐标，交给壳绘制。
  function computeAnnotationGeometry() {
    var results = [];
    annotations.forEach(function (note) {
      if (!note || typeof note.selector !== 'string' || !note.selector) return;
      var node = null;
      try { node = document.querySelector(note.selector); } catch (e) { node = null; }
      if (!node) return;
      var isText = note.kind === 'text';
      var hasOffsets = isText && Number.isInteger(note.textStart)
        && Number.isInteger(note.textEnd) && note.textEnd > note.textStart;
      var range = hasOffsets ? annotationTextRange(note) : null;
      // 文本批注偏移失配时宁可跳过，也不退化为整元素高亮误导指认。
      if (isText && !range) return;
      var rects = range ? rangeRects(range) : [rectOf(node)];
      rects = rects.filter(function (r) { return r.width > 0 && r.height > 0; });
      if (!rects.length) return;
      var left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      rects.forEach(function (r) {
        left = Math.min(left, r.x); top = Math.min(top, r.y);
        right = Math.max(right, r.x + r.width); bottom = Math.max(bottom, r.y + r.height);
      });
      results.push({
        id: note.id,
        rects: rects,
        anchor: { x: left, y: top, width: right - left, height: bottom - top },
      });
    });
    post('bridge-annotation-geometry', { revision: annotationsRevision, annotations: results });
  }
  var geometryRaf = 0;
  function scheduleGeometry() {
    if (geometryRaf) return;
    geometryRaf = window.requestAnimationFrame(function () {
      geometryRaf = 0;
      computeAnnotationGeometry();
    });
  }

  function onPointerHover(event) {
    if (mode !== 'browse' && mode !== 'annotate') return;
    var target = event.target && event.target.nodeType === 1 ? event.target : null;
    if (!target) return;
    var loc = nearestLocatable(target);
    if (!loc) { post('bridge-hover', { hover: null }); return; }
    var r = rectOf(loc);
    post('bridge-hover', {
      selector: clamp(cssPath(loc), LIMITS.selector),
      tag: clamp(loc.localName || '', LIMITS.tag),
      label: clamp(elementText(loc), LIMITS.label),
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      scrollY: scrollY(),
    });
  }

  // —— 交互：与旧 m3-shell 同源监听完全一致的语义（只是跑在产物内）——
  // 单击只在 annotate 态拦截；拖选文字、dblclick 选词优先于元素点选。
  var textPointerDown = false;
  var textPointerMoved = false;
  var pointerX = 0, pointerY = 0;
  var pointerSelection = '';
  var suppressClick = false;
  var textRaf = 0;

  function scheduleTextCapture() {
    if (textRaf) return;
    textRaf = window.requestAnimationFrame(function () { textRaf = 0; captureTextSelection(); });
  }

  function onPointerDown(event) {
    if (mode !== 'annotate') return;
    textPointerDown = true;
    textPointerMoved = false;
    pointerX = event.clientX;
    pointerY = event.clientY;
    var sel = window.getSelection();
    pointerSelection = sel && sel.rangeCount > 0 && !sel.isCollapsed ? normalizeText(sel.toString()) : '';
  }
  function onPointerMove(event) {
    if (mode !== 'annotate') return;
    if (textPointerDown && (Math.abs(event.clientX - pointerX) > 3 || Math.abs(event.clientY - pointerY) > 3)) {
      textPointerMoved = true;
    }
  }
  function onPointerUp(event) {
    if (mode !== 'annotate') return;
    var moved = textPointerMoved || Math.abs(event.clientX - pointerX) > 3 || Math.abs(event.clientY - pointerY) > 3;
    var sel = window.getSelection();
    var selNow = sel && sel.rangeCount > 0 && !sel.isCollapsed ? normalizeText(sel.toString()) : '';
    var selectionChanged = Boolean(selNow) && selNow !== pointerSelection;
    textPointerDown = false;
    textPointerMoved = false;
    if (moved || selectionChanged) {
      // 拖选/双击选词结束浏览器还会派发 click；这次 click 属于文字选择，不是点选元素。
      suppressClick = true;
      window.setTimeout(function () { suppressClick = false; }, 0);
      scheduleTextCapture();
    }
  }
  function onSelectionChange() {
    if (mode !== 'annotate') return;
    // 拖选过程中实时预览交给壳侧本地叠加层；这里只发带 preview 标记的几何，不发布。
    scheduleTextCapture();
  }
  function captureTextSelection() {
    var selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
    var range = selection.getRangeAt(0);
    var text = normalizeText(selection.toString());
    if (!text) return;
    // 锚点取选区公共祖先的最近可定位元素，偏移以它为准，与旧实现一致。
    var anchor = nearestLocatable(range.commonAncestorContainer);
    if (!anchor) return;
    var selector = clamp(cssPath(anchor), LIMITS.selector);
    var textStart = textOffsetIn(anchor, range.startContainer, range.startOffset);
    var textEnd = textOffsetIn(anchor, range.endContainer, range.endOffset);
    if (textStart === null || textEnd === null || textEnd <= textStart) { textStart = null; textEnd = null; }
    var rects = rangeRects(range);
    if (rects.length === 0) return;
    // 实时预览不是最终选区；只记录已发布（或键盘直接产生）的当前选区，供滚动后重算几何。
    if (textPointerDown !== true) {
      activeSelection = { kind: 'text', selector: selector, textStart: textStart, textEnd: textEnd, range: range };
    }
    post('bridge-selection', {
      kind: 'text',
      selector: selector,
      tag: clamp(anchor.localName || '', LIMITS.tag),
      text: clamp(text, LIMITS.text),
      textStart: textStart,
      textEnd: textEnd,
      rects: rects,
      scrollY: scrollY(),
      preview: textPointerDown === true,
    });
  }
  function onElementClick(event) {
    if (mode !== 'annotate') return;
    if (suppressClick) {
      suppressClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    var selection = window.getSelection();
    var selectedText = selection && selection.rangeCount > 0 && !selection.isCollapsed ? normalizeText(selection.toString()) : '';
    // 单击时只采纳本次手势新产生的选区（如双击选词），旧选区残留不能劫持元素点选。
    if (selectedText && (selectedText !== pointerSelection || event.detail > 1)) {
      scheduleTextCapture();
      return;
    }
    var loc = nearestLocatable(event.target);
    if (!loc) return;
    var r = rectOf(loc);
    var selector = clamp(cssPath(loc), LIMITS.selector);
    activeSelection = { kind: 'element', selector: selector, node: loc };
    post('bridge-selection', {
      kind: 'element',
      selector: selector,
      tag: clamp(loc.localName || '', LIMITS.tag),
      label: clamp(elementText(loc), LIMITS.label),
      text: clamp(elementText(loc), LIMITS.text),
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      scrollY: scrollY(),
    });
  }

  function onScroll() {
    scheduleGeometry();
    scheduleSelectionGeometry();
    post('bridge-scroll', { scrollY: scrollY() });
  }
  function onResize() {
    scheduleGeometry();
    scheduleSelectionGeometry();
  }

  // 当前尚未保存的选区：滚动/缩放后由产物侧重新量一次几何。
  // 只发几何更新，不重发 bridge-selection，避免壳重开气泡或重置已输入草稿。
  function refreshActiveSelectionGeometry() {
    if (mode !== 'annotate' || !activeSelection) return;
    if (activeSelection.kind === 'element') {
      var node = activeSelection.node;
      if (!node || !node.isConnected) {
        try { node = document.querySelector(activeSelection.selector); } catch (e) { node = null; }
      }
      if (!node) return;
      var rect = rectOf(node);
      if (!(rect.width > 0 && rect.height > 0)) return;
      post('bridge-selection-geometry', {
        kind: 'element', selector: activeSelection.selector, rect: rect, scrollY: scrollY(),
      });
      return;
    }
    if (activeSelection.kind === 'text') {
      var range = activeSelection.range && activeSelection.range.startContainer
        && activeSelection.range.startContainer.isConnected ? activeSelection.range : null;
      if (!range && Number.isInteger(activeSelection.textStart) && Number.isInteger(activeSelection.textEnd)) {
        range = annotationTextRange({ kind: 'text', selector: activeSelection.selector, textStart: activeSelection.textStart, textEnd: activeSelection.textEnd });
      }
      if (!range) return;
      var rects = rangeRects(range);
      if (!rects.length) return;
      post('bridge-selection-geometry', {
        kind: 'text', selector: activeSelection.selector, textStart: activeSelection.textStart,
        textEnd: activeSelection.textEnd, rects: rects, scrollY: scrollY(),
      });
    }
  }
  var selectionGeometryRaf = 0;
  function scheduleSelectionGeometry() {
    if (selectionGeometryRaf) return;
    selectionGeometryRaf = window.requestAnimationFrame(function () {
      selectionGeometryRaf = 0;
      refreshActiveSelectionGeometry();
    });
  }

  // —— 壳下发指令（白名单）——
  function onParentMessage(event) {
    if (event.source !== window.parent || window.parent === window) return;
    if (event.origin !== SHELL_ORIGIN) return;
    var data = event.data;
    if (!data || typeof data !== 'object' || data.channel !== CHANNEL) return;
    if (data.type === 'bridge-mode') {
      mode = data.mode === 'annotate' ? 'annotate' : 'browse';
      if (mode !== 'annotate') activeSelection = null;
      return;
    }
    if (data.type === 'bridge-annotations') {
      annotationsRevision = (typeof data.revision === 'string' && data.revision) ? data.revision : null;
      annotations = Array.isArray(data.annotations) ? data.annotations.filter(function (n) {
        return n && typeof n === 'object' && typeof n.selector === 'string' && n.selector.length <= LIMITS.selector;
      }).slice(0, 200) : [];
      scheduleGeometry();
      return;
    }
    if (data.type === 'bridge-scroll-to') {
      if (typeof data.selector !== 'string' || !data.selector || data.selector.length > LIMITS.selector) return;
      var node = null;
      try { node = document.querySelector(data.selector); } catch (e) { node = null; }
      if (node) { try { node.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (e) { /* 忽略 */ } }
      scheduleGeometry();
      return;
    }
    if (data.type === 'bridge-clear-selection') {
      activeSelection = null;
      try { window.getSelection().removeAllRanges(); } catch (e) { /* 忽略 */ }
      return;
    }
  }

  // 交互层监听做「只读测量 + annotate 态点击拦截」；browse 态不拦截产物自身行为。
  document.addEventListener('pointerover', onPointerHover, true);
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('pointermove', onPointerMove, true);
  document.addEventListener('pointerup', onPointerUp, true);
  document.addEventListener('click', onElementClick, true);
  document.addEventListener('selectionchange', onSelectionChange, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onResize, true);
  window.addEventListener('message', onParentMessage);

  post('bridge-ready', { protocol: PROTOCOL, scrollY: scrollY() });
  scheduleGeometry();
})();
