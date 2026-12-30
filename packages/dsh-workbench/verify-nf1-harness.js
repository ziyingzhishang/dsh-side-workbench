/* NF-1 / M3 / M6h 浏览器测试 Host fixture（不是产品代码）：
 * 仅提供最小 React 运行时（支持嵌套函数组件），把真实 client-m2.js 的 M2Body 挂载起来，
 * 让真实 ReviewWorkbenchView（M6h 宿主批注栏）与真实 m3-shell/review-shell iframe 一起运行。
 * 运行时只做渲染/事件/hooks；网络、写回、文件变更全部走真实 M2Manager/M2Server 与生产 fetch 路由。
 */
(function () {
  'use strict';
  // 会话 id 通过 harness 页 URL 的查询串传入（宿主页 URL 本身不带 session）。
  var scriptParams = new URL(location.href).searchParams;
  var SESSION = scriptParams.get('session') || '';
  var H = { mounted: false, loaded: false, renderCount: 0, lastRenderAt: 0, reactErrors: [], inserted: [], SESSION: SESSION, input: { draft: '' }, inputListeners: [] };
  window.__nf1Harness = H;
  window.addEventListener('error', function (e) {
    var message = e && e.message ? e.message : String(e);
    // Chrome 在同步布局后可能上报该良性通知；它不是 React/业务错误（R4-5a live 未捕获异常/console error 均为 0）。
    if (/^ResizeObserver loop (completed with undelivered notifications|limit exceeded)/.test(message)) return;
    H.reactErrors.push('window: ' + message);
  });
  window.addEventListener('unhandledrejection', function (e) { H.reactErrors.push('rejection: ' + (e && e.reason && (e.reason.stack || e.reason.message) || String(e))); });

  var HOOKS = { current: null, index: 0 };
  var pendingEffects = [];
  var rendering = false;
  var mounted = false;
  var rootInst = null;
  var rootNode = null;
  var rootContainer = null;
  var scheduled = false;
  var effectDepth = 0;

  function depsChanged(prev, next) {
    if (!prev || !next) return true;
    if (prev.length !== next.length) return true;
    for (var i = 0; i < prev.length; i++) if (!Object.is(prev[i], next[i])) return true;
    return false;
  }
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    Promise.resolve().then(function () { scheduled = false; renderRoot(); });
  }

  function createElement(type, props) {
    var children = [];
    for (var i = 2; i < arguments.length; i++) children.push(arguments[i]);
    var p = props ? Object.assign({}, props) : {};
    if (children.length) p.children = children.length === 1 ? children[0] : children;
    var key = props && props.key !== undefined ? props.key : null;
    return { __v: true, type: type, key: key, props: p };
  }

  function normalize(v) {
    if (v === null || v === undefined || v === false || v === true) return { kind: 'empty' };
    if (typeof v === 'string' || typeof v === 'number') return { kind: 'text', value: String(v) };
    if (Array.isArray(v)) throw new Error('mini-react: array vnode is not a single root');
    if (typeof v === 'object' && v.__v === true) {
      var key = v.key !== undefined && v.key !== null ? v.key : (v.props && v.props.key !== undefined ? v.props.key : null);
      if (typeof v.type === 'function') return { kind: 'comp', type: v.type, key: key, props: v.props || {}, children: null };
      if (typeof v.type !== 'string') throw new Error('mini-react: unsupported vnode type');
      return { kind: 'el', type: v.type, key: key, props: v.props || {}, children: normalizeChildren(v.props ? v.props.children : null) };
    }
    throw new Error('mini-react: unsupported vnode ' + typeof v);
  }
  function normalizeChildren(raw) {
    var out = [];
    (function walk(c) {
      if (c === null || c === undefined || c === false || c === true) { out.push({ kind: 'empty' }); return; }
      if (Array.isArray(c)) { for (var i = 0; i < c.length; i++) walk(c[i]); return; }
      out.push(normalize(c));
    })(raw);
    return out;
  }

  function hookSlot(init) {
    var inst = HOOKS.current;
    var i = HOOKS.index++;
    if (!inst.hooks[i]) inst.hooks[i] = init();
    return inst.hooks[i];
  }
  function useState(initial) {
    var slot = hookSlot(function () { return { kind: 'state', value: typeof initial === 'function' ? initial() : initial }; });
    if (slot.kind !== 'state') throw new Error('hook order changed');
    if (!slot.setter) {
      slot.setter = function (action) {
        var next = typeof action === 'function' ? action(slot.value) : action;
        if (Object.is(next, slot.value)) return;
        slot.value = next;
        schedule();
      };
    }
    return [slot.value, slot.setter];
  }
  function useReducer(reducer, initialArg, init) {
    var slot = hookSlot(function () {
      return { kind: 'reducer', reducer: reducer, value: typeof init === 'function' ? init(initialArg) : initialArg };
    });
    if (slot.kind !== 'reducer') throw new Error('hook order changed');
    slot.reducer = reducer;
    if (!slot.dispatch) {
      slot.dispatch = function (action) {
        var next = slot.reducer(slot.value, action);
        if (Object.is(next, slot.value)) return;
        slot.value = next;
        schedule();
      };
    }
    return [slot.value, slot.dispatch];
  }
  function useRef(initial) {
    return hookSlot(function () { return { kind: 'ref', ref: { current: initial } }; }).ref;
  }
  function useMemo(factory, deps) {
    var inst = HOOKS.current;
    var i = HOOKS.index++;
    var slot = inst.hooks[i];
    if (!slot || slot.kind !== 'memo' || depsChanged(slot.deps, deps)) {
      slot = { kind: 'memo', value: factory(), deps: deps };
      inst.hooks[i] = slot;
    }
    return slot.value;
  }
  function useCallback(fn, deps) {
    var inst = HOOKS.current;
    var i = HOOKS.index++;
    var slot = inst.hooks[i];
    if (!slot || slot.kind !== 'callback' || depsChanged(slot.deps, deps)) {
      slot = { kind: 'callback', value: fn, deps: deps };
      inst.hooks[i] = slot;
    }
    return slot.value;
  }
  function useEffect(fn, deps) {
    var inst = HOOKS.current;
    var i = HOOKS.index++;
    var slot = inst.hooks[i];
    if (!slot || slot.kind !== 'effect') {
      slot = { kind: 'effect', deps: undefined, cleanup: null, pending: false, nextFn: null, nextDeps: undefined };
      inst.hooks[i] = slot;
    }
    if (!slot.pending && depsChanged(slot.deps, deps)) {
      slot.pending = true;
      slot.nextFn = fn;
      slot.nextDeps = deps;
      pendingEffects.push({ inst: inst, slot: slot });
    }
  }
  function runEffect(item) {
    var slot = item.slot;
    if (!slot.pending) return;
    slot.pending = false;
    if (typeof slot.cleanup === 'function') {
      try { slot.cleanup(); } catch (e) { H.reactErrors.push('cleanup: ' + String(e && e.stack || e)); }
    }
    slot.cleanup = null;
    slot.deps = slot.nextDeps;
    try {
      var ret = slot.nextFn();
      if (typeof ret === 'function') slot.cleanup = ret;
    } catch (e) { H.reactErrors.push('effect: ' + String(e && e.stack || e)); }
  }

  function renderComponent(inst, props) {
    var prev = HOOKS.current;
    var prevIndex = HOOKS.index;
    HOOKS.current = inst;
    HOOKS.index = 0;
    inst.props = props;
    var raw;
    try { raw = inst.type(props); }
    finally { HOOKS.current = prev; HOOKS.index = prevIndex; }
    return normalize(raw);
  }

  /* ── DOM props / events ───────────────────────────────────────────── */
  var ATTR_MAP = { className: 'class', htmlFor: 'for', tabIndex: 'tabindex', readOnly: 'readonly', maxLength: 'maxlength', autoComplete: 'autocomplete', colSpan: 'colspan', rowSpan: 'rowspan' };
  function applyProps(el, oldProps, newProps) {
    el.__props = newProps;
    var k;
    for (k in oldProps) {
      if (!(k in newProps)) {
        if (k.slice(0, 2) === 'on') continue;
        if (k === 'style') { el.removeAttribute('style'); continue; }
        el.removeAttribute(ATTR_MAP[k] || k);
      }
    }
    for (k in newProps) {
      if (k === 'key' || k === 'ref' || k === 'children' || k === 'dangerouslySetInnerHTML') continue;
      var v = newProps[k];
      if (k.length > 2 && k.slice(0, 2) === 'on') {
        if (typeof v === 'function' && !el.__evt) el.__evt = {};
        var evtKey = k;
        if (!el.__evt) el.__evt = {};
        if (!el.__evt[evtKey]) {
          el.__evt[evtKey] = true;
          (function (name) {
            var domEvent = name.slice(2).toLowerCase();
            el.addEventListener(domEvent === 'doubleclick' ? 'dblclick' : domEvent, function (ev) {
              if (el.__props && typeof el.__props[name] === 'function') el.__props[name](ev);
            });
          })(k);
        }
        continue;
      }
      if (k === 'style') {
        var style = v && typeof v === 'object' ? v : {};
        for (var sk in style) {
          var sv = style[sk];
          try { el.style[sk] = sv === null || sv === undefined ? '' : String(sv); } catch (e) { /* ignore */ }
        }
        continue;
      }
      if (k === 'value') {
        if (v !== undefined && v !== null && 'value' in el) el.value = String(v);
        continue;
      }
      if (k === 'checked') { el.checked = Boolean(v); continue; }
      var attr = ATTR_MAP[k] || k;
      var oldVal = oldProps && k in oldProps ? oldProps[k] : undefined;
      if (v === false || v === null || v === undefined) { el.removeAttribute(attr); continue; }
      if (v === true) { if (oldVal !== true) el.setAttribute(attr, ''); continue; }
      // 值未变化时不重设属性：iframe/src 等属性重设会触发导航或重载。
      if (oldVal === v) continue;
      el.setAttribute(attr, String(v));
    }
    if (newProps.dangerouslySetInnerHTML && newProps.dangerouslySetInnerHTML.__html !== undefined) {
      el.innerHTML = String(newProps.dangerouslySetInnerHTML.__html);
    }
    if (newProps.ref && typeof newProps.ref === 'object') newProps.ref.current = el;
  }

  /* ── mounted node lifecycle ───────────────────────────────────────── */
  function sameIdentity(a, b) {
    if (!a || !b || a.kind !== b.kind) return false;
    if (a.kind === 'text' || a.kind === 'empty') return true;
    if (a.kind === 'el') return a.type === b.type && a.key === b.key;
    if (a.kind === 'comp') return a.type === b.type && a.key === b.key;
    return false;
  }
  function createNode(v) {
    if (v.kind === 'text') return { kind: 'text', value: v.value, dom: document.createTextNode(v.value) };
    if (v.kind === 'empty') return { kind: 'empty', dom: document.createComment('') };
    if (v.kind === 'el') {
      var el = document.createElement(v.type);
      var node = { kind: 'el', type: v.type, key: v.key, props: v.props, dom: el, children: [] };
      applyProps(el, {}, v.props);
      if (v.children && !v.props.dangerouslySetInnerHTML) {
        for (var i = 0; i < v.children.length; i++) {
          var child = createNode(v.children[i]);
          node.children.push(child);
          el.appendChild(child.dom);
        }
      }
      if (v.props.ref && typeof v.props.ref === 'object') v.props.ref.current = el;
      return node;
    }
    if (v.kind === 'comp') {
      var inst = { type: v.type, props: v.props, key: v.key, hooks: [] };
      var out = renderComponent(inst, v.props);
      var outNode = createNode(out);
      return { kind: 'comp', type: v.type, key: v.key, props: v.props, inst: inst, dom: outNode.dom, children: [outNode] };
    }
    throw new Error('mini-react: bad vnode kind ' + v.kind);
  }

  function unmount(node, removeDom) {
    if (!node) return;
    if (node.kind === 'comp') {
      var hooks = node.inst.hooks || [];
      for (var i = 0; i < hooks.length; i++) {
        var slot = hooks[i];
        if (slot.kind === 'effect' && typeof slot.cleanup === 'function') {
          try { slot.cleanup(); } catch (e) { H.reactErrors.push('unmount cleanup: ' + String(e)); }
          slot.cleanup = null;
        }
      }
      for (var c = 0; c < node.children.length; c++) unmount(node.children[c], false);
    } else if (node.kind === 'el') {
      for (var j = 0; j < node.children.length; j++) unmount(node.children[j], false);
    }
    if (removeDom && node.dom && node.dom.parentNode) node.dom.parentNode.removeChild(node.dom);
  }

  function patchNode(old, v, parentDom) {
    if (!old || !sameIdentity(old, v)) {
      var fresh = createNode(v);
      if (old && old.dom && old.dom.parentNode) old.dom.parentNode.replaceChild(fresh.dom, old.dom);
      else parentDom.appendChild(fresh.dom);
      if (old) unmount(old, false);
      return fresh;
    }
    if (v.kind === 'text') {
      if (old.dom.nodeValue !== v.value) old.dom.nodeValue = v.value;
      old.value = v.value;
      return old;
    }
    if (v.kind === 'empty') return old;
    if (v.kind === 'el') {
      applyProps(old.dom, old.props, v.props);
      old.props = v.props;
      old.key = v.key;
      old.children = patchChildren(old.children, (v.children || []), old.dom, v.props);
      if (v.props.ref && typeof v.props.ref === 'object') v.props.ref.current = old.dom;
      return old;
    }
    if (v.kind === 'comp') {
      old.props = v.props;
      old.key = v.key;
      var out = renderComponent(old.inst, v.props);
      var newChildren = patchChildren(old.children, [out], parentDom, null);
      old.children = newChildren;
      old.dom = newChildren[0] ? newChildren[0].dom : old.dom;
      return old;
    }
    throw new Error('mini-react: bad vnode kind ' + v.kind);
  }

  function patchChildren(oldChildren, newChildren, parentDom, parentProps) {
    if (parentProps && parentProps.dangerouslySetInnerHTML) return [];
    var remaining = oldChildren.slice();
    var result = [];
    for (var i = 0; i < newChildren.length; i++) {
      var nv = newChildren[i];
      var found = -1;
      if (nv.key !== null && nv.key !== undefined) {
        for (var j = 0; j < remaining.length; j++) {
          if (remaining[j] && sameIdentity(remaining[j], nv)) { found = j; break; }
        }
      } else if (i < oldChildren.length) {
        var candidate = oldChildren[i];
        var at = remaining.indexOf(candidate);
        if (at >= 0 && sameIdentity(candidate, nv)) found = at;
      }
      if (found >= 0) {
        var prev = remaining[found];
        remaining[found] = null;
        result.push(patchNode(prev, nv, parentDom));
      } else {
        result.push(createNode(nv));
      }
    }
    for (var r = 0; r < remaining.length; r++) if (remaining[r]) unmount(remaining[r], true);
    for (var n = 0; n < result.length; n++) {
      var dom = result[n].dom;
      var cur = parentDom.childNodes[n] || null;
      if (cur !== dom) parentDom.insertBefore(dom, cur);
    }
    return result;
  }

  function renderRoot() {
    if (!mounted || rendering) return;
    rendering = true;
    var effects = [];
    pendingEffects = effects;
    var next;
    try {
      next = renderComponent(rootInst, rootInst.props);
    } catch (e) {
      rendering = false;
      pendingEffects = [];
      H.reactErrors.push('render: ' + String(e && e.stack || e));
      return;
    }
    try {
      if (!rootNode) {
        rootNode = createNode(next);
        rootContainer.appendChild(rootNode.dom);
      } else {
        rootNode = patchNode(rootNode, next, rootContainer);
      }
    } catch (e) {
      rendering = false;
      pendingEffects = [];
      H.reactErrors.push('commit: ' + String(e && e.stack || e));
      return;
    }
    rendering = false;
    pendingEffects = [];
    H.renderCount++;
    H.lastRenderAt = Date.now();
    for (var i = 0; i < effects.length; i++) runEffect(effects[i]);
  }

  var miniReact = {
    createElement: createElement, useState: useState, useRef: useRef, useReducer: useReducer,
    useMemo: useMemo, useCallback: useCallback, useEffect: useEffect,
  };
  // R3-2：宿主公开输入快照的最小夹具，只读 draft；setDraft 用于离线测试模拟宿主输入态。
  function useInput(selector) {
    var pair = miniReact.useState(function () { return H.input; });
    var setSnapshot = pair[1];
    miniReact.useEffect(function () {
      var listener = function () { setSnapshot(H.input); };
      H.inputListeners.push(listener);
      setSnapshot(H.input);
      return function () {
        var i = H.inputListeners.indexOf(listener);
        if (i >= 0) H.inputListeners.splice(i, 1);
      };
    }, []);
    return typeof selector === 'function' ? selector(pair[0]) : pair[0];
  }

  var actions = {
    insertQuote: function (text, summary) {
      var info = summary && typeof summary === 'object'
        ? { title: summary.title, kind: summary.kind, detail: summary.detail, body: summary.body }
        : summary;
      H.inserted.push({ kind: 'insertQuote', text: String(text), summary: info, at: Date.now() });
      return true;
    },
    insertText: function (text) {
      H.inserted.push({ kind: 'insertText', text: String(text), at: Date.now() });
      return true;
    },
    setDraft: function (text) {
      H.input = Object.assign({}, H.input, { draft: String(text == null ? '' : text) });
      H.inputListeners.slice().forEach(function (listener) { listener(); });
      return true;
    },
    captureInsertion: function () { return { start: 0, end: 0 }; },
  };
  H.actions = actions;
  H.state = function () {
    var frameEl = document.querySelector('iframe[data-dsh-review-frame]');
    var confirmEl = document.querySelector('[data-dsh-writeback-confirm]');
    var rootEl = document.querySelector('[data-side-workbench-m2]');
    return {
      hasRoot: !!rootEl,
      phase: rootEl && rootEl.getAttribute('data-m2-phase'),
      confirm: confirmEl ? confirmEl.textContent : null,
      reviewFrame: frameEl ? frameEl.src : null,
      frameCount: rootEl ? rootEl.querySelectorAll('iframe').length : 0,
      reactErrors: H.reactErrors.slice(),
    };
  };

  window.__ModuleLoader__ = {
    load: function (def) {
      try {
        var exports = def.factory(function (name) {
          if (name === 'react') return miniReact;
          throw new Error('mini-react: unknown module ' + name);
        });
        H.exports = exports;
        var wb = exports && exports.__workbenchM2;
        if (!wb || typeof wb.M2Body !== 'function') throw new Error('M2Body export missing');
        rootContainer = document.getElementById('root');
        rootInst = { type: wb.M2Body, props: { sessionId: SESSION, inputActions: actions, useInput: useInput }, key: null, hooks: [] };
        mounted = true;
        H.mounted = true;
        renderRoot();
        H.loaded = true;
      } catch (e) { H.reactErrors.push('load: ' + String(e && e.stack || e)); }
    },
  };
  var script = document.createElement('script');
  script.src = '/client-m2.js';
  script.onerror = function () { H.reactErrors.push('client-m2.js load failed'); };
  document.head.appendChild(script);
})();
