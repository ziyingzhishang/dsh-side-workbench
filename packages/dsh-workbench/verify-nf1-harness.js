/* NF-1 真实渲染测试 harness：只由 verify-m2.mjs 通过本机 HTTP 提供给 headless Chrome；不是 Node 测试入口。
 * 迷你 React 运行时（createElement/useState/useRef/useCallback/useEffect）复制自 verify-m1-integration.mjs：
 * 用真实 DOM 驱动 client-m2.js 中注册的 M2Body，观察真实渲染出的外层提示；不依赖 DSH 应用。 */
(function () {
  'use strict';
  var params = new URLSearchParams(location.search);
  var SESSION = params.get('session') || '';
  var H = { mounted: false, loaded: false, renderCount: 0, lastRenderAt: 0, reactErrors: [], inserted: [], SESSION: SESSION };
  window.__nf1Harness = H;
  window.addEventListener('error', function (e) { H.reactErrors.push('window: ' + (e && e.message ? e.message : String(e))); });
  var S = { hooks: [], index: 0, scheduled: false, rootEl: null, vnode: null, Comp: null, props: null, mounted: false, rendering: false, pendingEffects: [] };

  function normalizeChild(c, out) {
    if (Array.isArray(c)) { for (var i = 0; i < c.length; i++) normalizeChild(c[i], out); return; }
    if (c === null || c === undefined || c === false || c === true) { out.push(null); return; }
    if (typeof c === 'object' && c.__vnode === true) { out.push(c); return; }
    if (typeof c === 'object') throw new Error('mini-react: unsupported child object');
    out.push({ __vnode: true, type: '#text', key: null, props: { value: String(c) }, children: null });
  }
  function createElement(type, props) {
    var children = [];
    for (var i = 2; i < arguments.length; i++) children.push(arguments[i]);
    var key = props && props.key !== undefined ? props.key : null;
    var norm = [];
    for (var j = 0; j < children.length; j++) normalizeChild(children[j], norm);
    return { __vnode: true, type: type, key: key, props: props || {}, children: norm };
  }

  function attachHandlers(el, props) {
    for (var k in props) {
      if (k.length > 2 && k.slice(0, 2) === 'on' && typeof props[k] === 'function') {
        (function (name) {
          el.addEventListener(name.slice(2).toLowerCase(), function (ev) {
            var fn = el[name];
            if (typeof fn === 'function') fn(ev);
          });
        })(k);
      }
    }
  }
  function patchProps(el, oldProps, newProps) {
    var k;
    for (k in oldProps) {
      if (k === 'key' || k === 'ref' || k === 'style' || k === 'children') continue;
      if (!(k in newProps)) {
        if (k.length > 2 && k.slice(0, 2) === 'on') { el[k] = undefined; }
        else if (k === 'disabled') { el.disabled = false; el.removeAttribute(k); }
        else { el.removeAttribute(k); }
      }
    }
    for (k in newProps) {
      if (k === 'key' || k === 'ref' || k === 'style' || k === 'children') continue;
      var v = newProps[k];
      if (k.length > 2 && k.slice(0, 2) === 'on') { el[k] = typeof v === 'function' ? v : undefined; }
      else if (v === null || v === undefined || v === false) { el.removeAttribute(k); if (k === 'disabled') el.disabled = false; }
      else if (v === true) { el.setAttribute(k, ''); if (k === 'disabled') el.disabled = true; }
      else { var sv = String(v); if (el.getAttribute(k) !== sv) el.setAttribute(k, sv); if (k === 'disabled') el.disabled = true; }
    }
    var os = oldProps.style || {};
    var ns = newProps.style || {};
    if (os !== ns) {
      var sk;
      for (sk in os) { if (!(sk in ns)) el.style[sk] = ''; }
      for (sk in ns) { if (os[sk] !== ns[sk]) el.style[sk] = ns[sk]; }
    }
    if (newProps.ref && typeof newProps.ref === 'object') newProps.ref.current = el;
  }
  function createDom(v) {
    if (v === null) return document.createComment('empty');
    if (v.type === '#text') return document.createTextNode(v.props.value);
    // 迷你运行时只驱动 M2Body；嵌套的函数组件（如跨帧批注列表）用占位节点代替，
    // 不执行其 hooks，避免污染 M2Body 的 hook 槽位。
    if (typeof v.type === 'function') {
      var placeholder = document.createElement('div');
      placeholder.setAttribute('data-mini-component', v.type.name || 'component');
      v.dom = placeholder;
      return placeholder;
    }
    var el = document.createElement(v.type);
    attachHandlers(el, v.props);
    patchProps(el, {}, v.props);
    if (v.children) {
      for (var i = 0; i < v.children.length; i++) {
        var childDom = createDom(v.children[i]);
        el.appendChild(childDom);
        if (v.children[i] !== null) v.children[i].dom = childDom;
      }
    }
    v.dom = el;
    return el;
  }
  function reconcile(oldV, newV, parent, dom) {
    if (newV === null) {
      if (oldV === null || oldV === undefined) return dom;
      var c = document.createComment('empty');
      parent.replaceChild(c, dom);
      return c;
    }
    if (oldV === null || oldV === undefined) {
      var fresh = createDom(newV);
      parent.replaceChild(fresh, dom);
      return fresh;
    }
    if (typeof newV.type === 'function') {
      if (typeof oldV.type === 'function' && oldV.key === newV.key) {
        newV.dom = dom;
        patchProps(dom, oldV.props, newV.props);
        return dom;
      }
      var comp = createDom(newV);
      parent.replaceChild(comp, dom);
      return comp;
    }
    if (oldV.type !== newV.type || oldV.key !== newV.key) {
      var repl = createDom(newV);
      parent.replaceChild(repl, dom);
      return repl;
    }
    if (newV.type === '#text') {
      if (dom.nodeValue !== newV.props.value) dom.nodeValue = newV.props.value;
      newV.dom = dom;
      return dom;
    }
    newV.dom = dom;
    patchProps(dom, oldV.props, newV.props);
    var oldCh = oldV.children || [];
    var newCh = newV.children || [];
    var maxLen = Math.max(oldCh.length, newCh.length);
    for (var i = 0; i < maxLen; i++) {
      if (i < oldCh.length && i < newCh.length) {
        reconcile(oldCh[i], newCh[i], dom, dom.childNodes[i]);
      } else if (i < newCh.length) {
        dom.appendChild(createDom(newCh[i]));
      } else {
        dom.removeChild(dom.childNodes[i]);
      }
    }
    return dom;
  }

  function depsChanged(prev, next) {
    if (!prev || !next) return true;
    if (prev.length !== next.length) return true;
    for (var i = 0; i < prev.length; i++) if (!Object.is(prev[i], next[i])) return true;
    return false;
  }
  function schedule() {
    if (S.scheduled) return;
    S.scheduled = true;
    Promise.resolve().then(function () {
      S.scheduled = false;
      if (!S.mounted) return;
      render();
    });
  }
  function useState(init) {
    var i = S.index++;
    if (!(i in S.hooks)) S.hooks[i] = { kind: 'state', value: typeof init === 'function' ? init() : init };
    var slot = S.hooks[i];
    if (slot.kind !== 'state') throw new Error('hook order changed at ' + i);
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
  function useRef(init) {
    var i = S.index++;
    if (!(i in S.hooks)) S.hooks[i] = { kind: 'ref', ref: { current: init } };
    return S.hooks[i].ref;
  }
  function useReducer(reducer, initialArg, init) {
    var i = S.index++;
    if (!(i in S.hooks)) {
      S.hooks[i] = { kind: 'reducer', reducer: reducer, value: typeof init === 'function' ? init(initialArg) : initialArg };
    }
    var slot = S.hooks[i];
    if (slot.kind !== 'reducer') throw new Error('hook order changed at ' + i);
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
  function useMemo(factory, deps) {
    var i = S.index++;
    var slot = S.hooks[i];
    if (!slot || slot.kind !== 'memo' || depsChanged(slot.deps, deps)) {
      slot = { kind: 'memo', value: factory(), deps: deps };
      S.hooks[i] = slot;
    }
    return slot.value;
  }
  function useCallback(fn, deps) {
    var i = S.index++;
    var slot = S.hooks[i];
    if (!slot || slot.kind !== 'callback') { S.hooks[i] = { kind: 'callback', value: fn, deps: deps }; return fn; }
    if (!depsChanged(slot.deps, deps)) return slot.value;
    slot.value = fn; slot.deps = deps; return fn;
  }
  function useEffect(fn, deps) {
    var i = S.index++;
    var slot = S.hooks[i];
    if (!slot || slot.kind !== 'effect') {
      slot = { kind: 'effect', deps: undefined, cleanup: null, pending: false, nextFn: null, nextDeps: undefined };
      S.hooks[i] = slot;
    }
    if (!slot.pending && depsChanged(slot.deps, deps)) {
      slot.pending = true; slot.nextFn = fn; slot.nextDeps = deps;
      S.pendingEffects.push(slot);
    }
  }
  function runEffect(slot) {
    if (!slot.pending) return;
    slot.pending = false;
    if (typeof slot.cleanup === 'function') {
      try { slot.cleanup(); } catch (e) { H.reactErrors.push('cleanup: ' + String(e)); }
    }
    slot.cleanup = null;
    slot.deps = slot.nextDeps;
    try {
      var ret = slot.nextFn();
      if (typeof ret === 'function') slot.cleanup = ret;
    } catch (e) { H.reactErrors.push('effect: ' + (e && e.stack ? e.stack : String(e))); }
  }
  function render() {
    if (S.rendering || !S.mounted) return;
    S.rendering = true;
    S.index = 0;
    S.pendingEffects = [];
    var tree;
    try { tree = S.Comp(S.props); }
    catch (e) { S.rendering = false; H.reactErrors.push('render: ' + (e && e.stack ? e.stack : String(e))); return; }
    try {
      if (!S.vnode) {
        var d = createDom(tree);
        S.rootEl.appendChild(d);
        S.vnode = tree;
      } else {
        reconcile(S.vnode, tree, S.rootEl, S.vnode.dom);
        S.vnode = tree;
      }
    } catch (e) { S.rendering = false; H.reactErrors.push('commit: ' + (e && e.stack ? e.stack : String(e))); return; }
    S.rendering = false;
    H.renderCount++; H.lastRenderAt = Date.now();
    var toRun = S.pendingEffects;
    S.pendingEffects = [];
    for (var i = 0; i < toRun.length; i++) runEffect(toRun[i]);
  }
  function mount(Comp, props) {
    S.Comp = Comp; S.props = props; S.rootEl = document.getElementById('root');
    S.mounted = true; S.vnode = null; S.hooks = []; S.index = 0;
    H.mounted = true;
    render();
  }

  var miniReact = { createElement: createElement, useState: useState, useRef: useRef, useReducer: useReducer, useMemo: useMemo, useCallback: useCallback, useEffect: useEffect };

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
    captureInsertion: function () { return { start: 0, end: 0 }; }
  };
  H.actions = actions;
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
        mount(wb.M2Body, { sessionId: SESSION, inputActions: actions });
        H.loaded = true;
      } catch (e) { H.reactErrors.push('load: ' + (e && e.stack ? e.stack : String(e))); }
    }
  };
  var script = document.createElement('script');
  script.src = '/client-m2.js';
  script.onerror = function () { H.reactErrors.push('client-m2.js load failed'); };
  document.head.appendChild(script);
})();
