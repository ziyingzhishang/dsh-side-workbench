/* ==========================================================================
 * 共享案台 M1 · 探针 2：同源外框
 *
 * 外框（本文件）与成果（fixture.html）来自同一个 127.0.0.1 origin。
 * 因此本文件可以：
 *   - 直接读 iframe.contentDocument 与 getSelection()；
 *   - 给内层 document 加捕获监听，而不向内层注入任何脚本或样式；
 *   - 把元素框、文字行框画在外框自己的 overlay 上。
 *
 * 边界：这是探针，不是产品实现。为了给出可复核的「未改写」证据，每次指认
 * 前后会序列化一次内层 outerHTML 做比对；真实工作台不应在大页面上这样做。
 * ========================================================================== */
(() => {
  'use strict';

  const frame = document.getElementById('artifact');
  const overlay = document.getElementById('overlay');
  const stage = document.getElementById('stage');
  const originChip = document.getElementById('origin-chip');
  const originChipText = document.getElementById('origin-chip-text');
  const modeHint = document.getElementById('mode-hint');
  const detailsKicker = document.getElementById('details-kicker');
  const detailsBadge = document.getElementById('details-badge');
  const detailSelector = document.getElementById('detail-selector');
  const detailText = document.getElementById('detail-text');
  const audit = document.getElementById('audit');
  const clearButton = document.getElementById('clear-btn');
  const modeButtons = Array.from(document.querySelectorAll('.mode-btn'));

  const HINTS = {
    element: '点成果中的任一元素；外框只在成果上方描边。',
    text: '在成果里拖选一段文字；松手后描边每一行选区。',
    paused: '已暂停选取：成果恢复原生点击与滚动。',
  };

  const state = {
    ready: false,
    mode: 'element',
    sameOrigin: false,
    selection: null,
    audit: null,
    csp: null,
    initialHtml: null,
    preGestureHtml: null,
    preGestureCsp: null,
  };

  let childDoc = null;
  let childWin = null;
  let overlayRaf = 0;
  let textRaf = 0;

  const normalizeText = (value) => String(value == null ? '' : value)
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const truncate = (value, max = 160) => {
    const text = normalizeText(value);
    return text.length > max ? text.slice(0, max - 1) + '…' : text;
  };

  const readHtml = () => {
    try { return childDoc ? childDoc.documentElement.outerHTML : null; } catch { return null; }
  };

  const readCsp = () => {
    try {
      const meta = childDoc && childDoc.querySelector('meta[http-equiv="Content-Security-Policy"]');
      return meta ? meta.getAttribute('content') || '' : null;
    } catch {
      return null;
    }
  };

  const setAudit = (text, status) => {
    audit.textContent = text;
    audit.dataset.state = status || '';
  };

  const updateOriginUi = () => {
    if (!state.ready) return;
    originChip.dataset.state = 'ok';
    originChipText.textContent = `同源可读 · ${childWin.location.host}`;
  };

  const updateModeUi = () => {
    for (const button of modeButtons) {
      button.setAttribute('aria-pressed', button.dataset.mode === state.mode ? 'true' : 'false');
    }
    modeHint.textContent = HINTS[state.mode];
  };

  const rectOf = (node) => {
    const r = node.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  };

  /** 从元素向上拼唯一、可被 querySelector 复现的路径。优先唯一 id。 */
  const cssPath = (element) => {
    if (!element || element.nodeType !== 1) return '';
    const doc = element.ownerDocument;
    if (element === doc.documentElement) return 'html';
    const parts = [];
    let current = element;
    while (current && current.nodeType === 1) {
      if (current === doc.documentElement) {
        parts.unshift('html');
        break;
      }
      if (current.id) {
        const idSelector = '#' + CSS.escape(current.id);
        let unique = false;
        try { unique = doc.querySelectorAll(idSelector).length === 1; } catch { /* 忽略坏 id */ }
        if (unique) {
          parts.unshift(idSelector);
          break;
        }
      }
      if (current === doc.body) {
        parts.unshift('body');
        break;
      }
      const tag = current.localName;
      let index = 1;
      let sibling = current.previousElementSibling;
      while (sibling) {
        if (sibling.localName === tag) index += 1;
        sibling = sibling.previousElementSibling;
      }
      parts.unshift(`${tag}:nth-of-type(${index})`);
      current = current.parentElement;
    }
    return parts.join(' > ');
  };

  const describeRange = (range) => {
    const startNode = range.startContainer;
    const endNode = range.endContainer;
    const startElement = startNode.nodeType === 1 ? startNode : startNode.parentElement;
    const endElement = endNode.nodeType === 1 ? endNode : endNode.parentElement;
    const selector = cssPath(startElement);
    if (startNode === endNode && startNode.nodeType === 3) {
      return `${selector} · 文字节点 [${range.startOffset}, ${range.endOffset})`;
    }
    if (startElement === endElement) return `${selector} · 跨节点选区`;
    return `${selector} → ${cssPath(endElement)}`;
  };

  const rangeRects = (range) => {
    let rects;
    try { rects = range.getClientRects(); } catch { return []; }
    return Array.from(rects)
      .filter((r) => r.width > 0 && r.height > 0 && Number.isFinite(r.left) && Number.isFinite(r.top))
      .slice(0, 200)
      .map((r) => ({ x: r.left, y: r.top, width: r.width, height: r.height }));
  };

  const drawBoxes = (rects, kind) => {
    const boxes = rects.map((rect) => {
      const box = document.createElement('div');
      box.className = `probe-box probe-box--${kind}`;
      box.style.left = `${rect.x}px`;
      box.style.top = `${rect.y}px`;
      box.style.width = `${rect.width}px`;
      box.style.height = `${rect.height}px`;
      return box;
    });
    overlay.replaceChildren(...boxes);
  };

  const drawOverlay = () => {
    if (!state.ready || !state.selection) {
      overlay.replaceChildren();
      return;
    }
    if (state.selection.kind === 'element') {
      const node = state.selection.node;
      if (!node.isConnected) {
        state.selection = null;
        overlay.replaceChildren();
        renderDetails();
        return;
      }
      drawBoxes([rectOf(node)], 'element');
      return;
    }
    drawBoxes(rangeRects(state.selection.range), 'text');
  };

  const scheduleOverlay = () => {
    if (overlayRaf) return;
    overlayRaf = window.requestAnimationFrame(() => {
      overlayRaf = 0;
      drawOverlay();
    });
  };

  const clearSelection = ({ removeNative = false } = {}) => {
    state.selection = null;
    state.audit = null;
    state.preGestureHtml = null;
    state.preGestureCsp = null;
    overlay.replaceChildren();
    if (removeNative && childWin) {
      try { childWin.getSelection()?.removeAllRanges(); } catch { /* 忽略 */ }
    }
    renderDetails();
  };

  const renderDetails = () => {
    if (!state.ready) return;
    const selection = state.selection;
    if (!selection) {
      detailsKicker.textContent = '尚未指认';
      detailsBadge.textContent = '等待选取';
      detailsBadge.dataset.empty = 'true';
      detailSelector.textContent = '—';
      detailText.textContent = '—';
      if (state.csp) {
        setAudit('同源可读：是 · 成果自带 CSP 仍在生效（外框未注入脚本或样式）', 'ok');
      } else {
        setAudit('同源可读：是 · 成果未声明 CSP', 'ok');
      }
      return;
    }
    detailsBadge.dataset.empty = 'false';
    if (selection.kind === 'element') {
      detailsKicker.textContent = '已指认元素';
      detailsBadge.textContent = `元素 · ${selection.tag}`;
      detailSelector.textContent = selection.selector;
      detailText.textContent = selection.text ? `“${truncate(selection.text)}”` : '（此元素无文字）';
    } else {
      detailsKicker.textContent = '已指认文字';
      detailsBadge.textContent = `文字 · ${selection.text.length} 字`;
      detailSelector.textContent = selection.selector;
      detailText.textContent = `“${truncate(selection.text)}”`;
    }
    const ok = Boolean(state.audit && state.audit.domUnchanged && state.audit.cspUnchanged);
    setAudit(
      `本次指认前后 HTML 未改：${state.audit?.domUnchanged ? '是' : '否'} · ` +
      `成果自带 CSP 未改：${state.audit?.cspUnchanged ? '是' : '否'}`,
      ok ? 'ok' : 'error',
    );
  };

  const selectElement = (element) => {
    if (!element || element.nodeType !== 1) return;
    const beforeHtml = readHtml();
    const beforeCsp = readCsp();
    const rawText = element.innerText || element.textContent || element.getAttribute('aria-label') || element.getAttribute('alt') || '';
    const selection = {
      kind: 'element',
      node: element,
      selector: cssPath(element),
      text: normalizeText(rawText),
      tag: element.localName,
    };
    state.selection = selection;
    state.audit = {
      domUnchanged: beforeHtml !== null && beforeHtml === readHtml(),
      cspUnchanged: beforeCsp === readCsp(),
    };
    drawOverlay();
    renderDetails();
  };

  const captureTextSelection = () => {
    textRaf = 0;
    if (!state.ready || state.mode !== 'text' || !childWin) return;
    const selection = childWin.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      if (state.selection && state.selection.kind === 'text') {
        state.selection = null;
        state.audit = null;
        overlay.replaceChildren();
        renderDetails();
      }
      return;
    }
    const range = selection.getRangeAt(0);
    const text = normalizeText(selection.toString());
    if (!text) return;
    const rects = rangeRects(range);
    if (rects.length === 0) return;
    const beforeHtml = state.preGestureHtml == null ? readHtml() : state.preGestureHtml;
    const beforeCsp = state.preGestureCsp == null ? readCsp() : state.preGestureCsp;
    state.selection = {
      kind: 'text',
      range: range.cloneRange(),
      selector: describeRange(range),
      text,
    };
    state.audit = {
      domUnchanged: beforeHtml !== null && beforeHtml === readHtml(),
      cspUnchanged: beforeCsp === readCsp(),
    };
    drawOverlay();
    renderDetails();
  };

  const scheduleTextCapture = () => {
    if (textRaf) return;
    textRaf = window.requestAnimationFrame(() => {
      textRaf = 0;
      captureTextSelection();
    });
  };

  const onPointerDown = (event) => {
    if (!state.ready || state.mode === 'paused') return;
    state.preGestureHtml = readHtml();
    state.preGestureCsp = readCsp();
    if (state.mode === 'element') {
      // 选取模式不触发成果自己的控件；暂停模式则完全不拦截。
      event.preventDefault();
      return;
    }
    // 文字模式保留浏览器原生选区行为，只在外框上方补描边。
    if (state.selection) {
      state.selection = null;
      state.audit = null;
      overlay.replaceChildren();
      renderDetails();
    }
  };

  const onClickCapture = (event) => {
    if (!state.ready || state.mode === 'paused') return;
    // 选取模式下，点击只用于指认；不让链接、按钮或表单收到这次动作。
    event.preventDefault();
    event.stopImmediatePropagation();
    if (state.mode === 'element' && event.target && event.target.nodeType === 1) {
      selectElement(event.target);
    }
  };

  const onMouseUp = () => {
    if (state.ready && state.mode === 'text') scheduleTextCapture();
  };

  const onSelectionChange = () => {
    if (state.ready && state.mode === 'text') scheduleTextCapture();
  };

  const onViewportChange = () => {
    if (state.ready) scheduleOverlay();
  };

  const setMode = (mode) => {
    if (!Object.prototype.hasOwnProperty.call(HINTS, mode) || mode === state.mode) return;
    clearSelection({ removeNative: true });
    state.mode = mode;
    updateModeUi();
  };

  const failFrame = (error) => {
    state.ready = false;
    state.sameOrigin = false;
    originChip.dataset.state = 'error';
    originChipText.textContent = '未接通成果';
    modeHint.textContent = '外框读不到成果文档；请检查同源服务或刷新页面。';
    setAudit(`同源访问失败：${error && error.name ? error.name : 'Error'}`, 'error');
    overlay.replaceChildren();
  };

  const onFrameLoad = () => {
    let doc;
    let win;
    try {
      doc = frame.contentDocument;
      win = frame.contentWindow;
      if (!doc || !win) throw new Error('contentDocument unavailable');
      if (win.location.origin !== window.location.origin) {
        throw new DOMException('shell and artifact origins differ', 'SecurityError');
      }
    } catch (error) {
      failFrame(error);
      return;
    }

    childDoc = doc;
    childWin = win;
    state.ready = true;
    state.sameOrigin = true;
    state.csp = readCsp();
    state.initialHtml = readHtml();
    state.selection = null;
    state.audit = null;

    doc.addEventListener('pointerdown', onPointerDown, true);
    doc.addEventListener('click', onClickCapture, true);
    doc.addEventListener('mouseup', onMouseUp, true);
    doc.addEventListener('selectionchange', onSelectionChange, false);
    win.addEventListener('scroll', onViewportChange, true);
    win.addEventListener('resize', onViewportChange);

    updateOriginUi();
    updateModeUi();
    renderDetails();
  };

  const snapshot = () => {
    const selection = state.selection;
    let selectedRects = [];
    if (selection) {
      selectedRects = selection.kind === 'element'
        ? (selection.node.isConnected ? [rectOf(selection.node)] : [])
        : rangeRects(selection.range);
    }
    return {
      ready: state.ready,
      mode: state.mode,
      sameOrigin: state.sameOrigin,
      shellOrigin: window.location.origin,
      artifactOrigin: childWin ? childWin.location.origin : null,
      selection: selection ? {
        kind: selection.kind,
        selector: selection.selector,
        text: selection.text,
        tag: selection.tag || null,
        rects: selectedRects,
      } : null,
      overlayCount: overlay.children.length,
      overlayBoxes: Array.from(overlay.children).map((box) => rectOf(box)),
      audit: state.audit,
      csp: readCsp(),
      fixtureScriptReady: Boolean(childWin && childWin.__probe2FixtureReady === true),
      fixtureMutations: childWin && typeof childWin.__probe2Mutations === 'number'
        ? childWin.__probe2Mutations
        : null,
      htmlUnchanged: state.initialHtml !== null ? readHtml() === state.initialHtml : null,
      counterText: childDoc ? childDoc.getElementById('counter')?.textContent || null : null,
      stageRect: rectOf(stage),
      frameRect: rectOf(frame),
      modeHint: modeHint.textContent,
      buttons: modeButtons.map((button) => ({
        mode: button.dataset.mode,
        pressed: button.getAttribute('aria-pressed') === 'true',
      })),
    };
  };

  window.__workbenchProbe2 = { snapshot };

  for (const button of modeButtons) {
    button.addEventListener('click', () => setMode(button.dataset.mode));
  }
  clearButton.addEventListener('click', () => clearSelection({ removeNative: true }));

  frame.addEventListener('load', onFrameLoad);
  frame.addEventListener('error', () => failFrame(new Error('iframe load error')));
  updateOriginUi();
  updateModeUi();
  // 先挂 load 监听，再给 src，避免错过非常快的本地加载。
  frame.src = './fixture.html';
})();
