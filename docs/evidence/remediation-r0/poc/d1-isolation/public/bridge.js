// 由产物服务注入的跨源桥。它运行在不可信产物 origin 内，
// 只用受限 schema 把选区/滚动态发往受信任壳，并只接受壳的高亮/滚动指令。
(() => {
  'use strict';
  const script = document.currentScript || document.querySelector('script[data-wb-bridge]');
  const parentOrigin = script && script.dataset.parentOrigin;
  if (!parentOrigin) return;
  const CHANNEL = 'wb-poc-bridge';
  const PARENT = window.parent;

  function post(type, extra) {
    try {
      PARENT.postMessage({ channel: CHANNEL, type, ...extra }, parentOrigin);
    } catch {
      // 壳已卸载；桥本身不保留状态。
    }
  }

  function normalize(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function cssPath(target) {
    if (!target || target.nodeType !== 1) return '';
    if (target.id) return `#${CSS.escape(target.id)}`;
    const parts = [];
    let current = target;
    for (let depth = 0; current && current.nodeType === 1 && depth < 6; depth += 1) {
      let part = current.tagName.toLowerCase();
      if (current.id) {
        parts.unshift(`#${CSS.escape(current.id)}`);
        break;
      }
      const parent = current.parentElement;
      if (parent) {
        const siblings = [...parent.children].filter((child) => child.tagName === current.tagName);
        if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(current) + 1})`;
      }
      parts.unshift(part);
      current = parent;
    }
    return parts.join(' > ').slice(0, 300);
  }

  function safeQuery(selector) {
    if (typeof selector !== 'string' || !selector || selector.length > 300) return null;
    try { return document.querySelector(selector); } catch { return null; }
  }

  function reportElement(target) {
    if (!target || target.nodeType !== 1) return;
    if (target.closest && target.closest('#wb-marks')) return;
    if (target.closest && target.closest('script, style')) return;
    const selector = cssPath(target);
    const text = normalize(target.innerText || target.textContent || '').slice(0, 1000);
    if (!selector || !text) return;
    const rect = target.getBoundingClientRect();
    post('selection', {
      kind: 'element',
      selector,
      tag: target.tagName.toLowerCase(),
      text,
      rect: {
        x: rect.x + window.scrollX,
        y: rect.y + window.scrollY,
        width: rect.width,
        height: rect.height,
      },
      scrollY: window.scrollY,
    });
  }

  function reportTextSelection() {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
    const text = normalize(selection.toString()).slice(0, 1000);
    if (!text) return;
    const range = selection.getRangeAt(0);
    const node = range.commonAncestorContainer;
    const anchor = node.nodeType === 1 ? node : node.parentElement;
    const selector = cssPath(anchor);
    if (!selector) return;
    const rect = range.getBoundingClientRect();
    post('selection', {
      kind: 'text',
      selector,
      tag: anchor ? anchor.tagName.toLowerCase() : null,
      text,
      rect: {
        x: rect.x + window.scrollX,
        y: rect.y + window.scrollY,
        width: rect.width,
        height: rect.height,
      },
      scrollY: window.scrollY,
    });
  }

  let textTimer = null;
  function scheduleText() {
    if (textTimer) clearTimeout(textTimer);
    textTimer = setTimeout(() => { textTimer = null; reportTextSelection(); }, 70);
  }

  document.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim()) return;
    reportElement(target);
  }, true);

  document.addEventListener('mouseup', () => scheduleText(), true);
  document.addEventListener('selectionchange', () => scheduleText());

  let scrollTimer = null;
  window.addEventListener('scroll', () => {
    if (scrollTimer) return;
    scrollTimer = setTimeout(() => {
      scrollTimer = null;
      post('scroll', { scrollY: window.scrollY });
    }, 60);
  }, { passive: true });

  function clearMarks() {
    const existing = document.getElementById('wb-marks');
    if (existing) existing.remove();
  }

  function renderMarks(notes) {
    clearMarks();
    const layer = document.createElement('div');
    layer.id = 'wb-marks';
    layer.setAttribute('aria-hidden', 'true');
    Object.assign(layer.style, {
      position: 'absolute',
      left: '0',
      top: '0',
      width: '0',
      height: '0',
      pointerEvents: 'none',
      zIndex: '2147483000',
    });
    for (const note of Array.isArray(notes) ? notes : []) {
      const element = safeQuery(note.selector);
      if (!element) continue;
      const rect = element.getBoundingClientRect();
      const marker = document.createElement('div');
      marker.dataset.wbMark = String(note.id || '');
      Object.assign(marker.style, {
        position: 'absolute',
        left: `${rect.left + window.scrollX}px`,
        top: `${rect.top + window.scrollY}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
        boxSizing: 'border-box',
        border: '2px solid rgba(37, 99, 235, 0.8)',
        borderRadius: '8px',
        background: 'rgba(37, 99, 235, 0.06)',
      });
      const label = document.createElement('span');
      label.dataset.wbMarkLabel = String(note.number || '');
      label.textContent = `#${note.number || ''}`;
      Object.assign(label.style, {
        position: 'absolute',
        right: '-2px',
        top: '-10px',
        padding: '1px 6px',
        borderRadius: '999px',
        background: '#2563eb',
        color: '#ffffff',
        font: '600 10px/1.5 -apple-system, sans-serif',
      });
      marker.append(label);
      layer.append(marker);
    }
    document.documentElement.append(layer);
    return layer.childElementCount;
  }

  function scrollToAnchor(selector) {
    const element = safeQuery(selector);
    if (!element) return;
    element.scrollIntoView({ block: 'center', inline: 'nearest' });
    post('scroll', { scrollY: window.scrollY });
    setTimeout(() => post('scroll', { scrollY: window.scrollY }), 120);
  }

  window.addEventListener('message', (event) => {
    if (event.source !== PARENT || event.origin !== parentOrigin) return;
    const data = event.data;
    if (!data || typeof data !== 'object' || data.channel !== CHANNEL) return;
    if (data.type === 'highlight') {
      renderMarks(data.notes);
      return;
    }
    if (data.type === 'scroll-to') {
      scrollToAnchor(data.selector);
    }
  });

  post('ready', {});
})();
