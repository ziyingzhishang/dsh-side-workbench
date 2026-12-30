// R3-2 语言迁移离线门禁：不启动 DSH、不联网。
// 用 Node 侧 fake React 渲染真实 client-m2.js 的组件，锁定英文快照，并核对 P1 点名的
// 写回确认栏、空态/加载、entry 提示、notice 文案都走 tr()/contextLocaleText()。
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const clientSource = readFileSync(new URL('./client-m2.js', import.meta.url), 'utf8');
const snapshotPath = resolve(here, 'verify-r3m2-i18n.snapshot.txt');

let passed = 0;
function ok(cond, label, detail) {
  if (!cond) {
    console.error('❌ ' + label + (detail ? '\n   ' + detail : ''));
    process.exitCode = 1;
    throw new Error(label);
  }
  passed += 1;
}
function eq(actual, expected, label) {
  ok(actual === expected, label, `期望 ${JSON.stringify(expected)} 实际 ${JSON.stringify(actual)}`);
}
function has(source, needle, label) {
  ok(source.includes(needle), label + ' → 含 ' + JSON.stringify(needle));
}

function depsChanged(prev, next) {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

// 迷你 React：static 模式只取初始 state（用于无副作用首屏快照）；
// stateful 模式支持 useState/useReducer/useRef/useEffect，足以驱动确认栏与 entry 异步错误态。
function createFakeReact(mode) {
  const state = { root: null, hooks: null, index: 0, dirty: false, pending: [] };

  function slot() {
    const index = state.index;
    state.index += 1;
    return index;
  }

  const hooks = {
    useRef(initial) {
      if (mode === 'static') return { current: initial };
      const index = slot();
      if (!(index in state.hooks)) state.hooks[index] = { current: initial };
      return state.hooks[index];
    },
    useState(initial) {
      if (mode === 'static') return [typeof initial === 'function' ? initial() : initial, () => {}];
      const index = slot();
      if (!(index in state.hooks)) state.hooks[index] = typeof initial === 'function' ? initial() : initial;
      const setState = (value) => {
        state.hooks[index] = typeof value === 'function' ? value(state.hooks[index]) : value;
        state.dirty = true;
      };
      return [state.hooks[index], setState];
    },
    useReducer(reducer, initial) {
      if (mode === 'static') return [initial, () => {}];
      const index = slot();
      if (!(index in state.hooks)) state.hooks[index] = initial;
      const dispatch = (action) => {
        state.hooks[index] = reducer(state.hooks[index], action);
        state.dirty = true;
      };
      return [state.hooks[index], dispatch];
    },
    useCallback(fn, deps) {
      if (mode === 'static') return fn;
      const index = slot();
      const prev = state.hooks[index];
      if (!prev || depsChanged(prev[1], deps)) state.hooks[index] = [fn, deps];
      return state.hooks[index][0];
    },
    useMemo(fn, deps) {
      if (mode === 'static') return fn();
      const index = slot();
      const prev = state.hooks[index];
      if (!prev || depsChanged(prev[1], deps)) state.hooks[index] = [fn(), deps];
      return state.hooks[index][0];
    },
    useEffect(fn, deps) {
      if (mode === 'static') return;
      const index = slot();
      const prev = state.hooks[index];
      if (!prev) {
        const effect = { deps, fn, cleanup: null };
        state.hooks[index] = effect;
        state.pending.push(effect);
      } else if (depsChanged(prev.deps, deps)) {
        prev.deps = deps;
        prev.fn = fn;
        state.pending.push(prev);
      }
    },
  };

  function runPending() {
    const pending = state.pending;
    state.pending = [];
    for (const effect of pending) {
      if (typeof effect.cleanup === 'function') {
        try { effect.cleanup(); } catch { /* 清理失败不阻断渲染 */ }
        effect.cleanup = null;
      }
      const cleanup = effect.fn();
      effect.cleanup = typeof cleanup === 'function' ? cleanup : null;
    }
  }

  function render(Component, props) {
    if (!state.root) state.root = { hooks: [], Component, props };
    else { state.root.Component = Component; state.root.props = props; }
    for (let pass = 0; pass < 30; pass += 1) {
      state.hooks = state.root.hooks;
      state.index = 0;
      state.dirty = false;
      state.pending = [];
      const tree = state.root.Component(state.root.props);
      runPending();
      if (!state.dirty) return tree;
    }
    throw new Error('fake React render did not settle');
  }

  const React = {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children: children.flat(Infinity) };
    },
    useRef: hooks.useRef,
    useState: hooks.useState,
    useReducer: hooks.useReducer,
    useCallback: hooks.useCallback,
    useMemo: hooks.useMemo,
    useEffect: hooks.useEffect,
    __render: render,
  };
  return React;
}

function loadClient(mode) {
  const moduleDef = { value: null };
  const window = {
    __ModuleLoader__: { load(def) { moduleDef.value = def; } },
    addEventListener() {},
    removeEventListener() {},
    setTimeout, clearTimeout, setInterval, clearInterval,
  };
  const sandbox = {
    window,
    document: {
      body: { nodeType: 1, tagName: 'BODY' },
      documentElement: { getAttribute() { return null; }, setAttribute() {} },
      visibilityState: 'visible',
      addEventListener() {},
      removeEventListener() {},
      querySelectorAll() { return []; },
      querySelector() { return null; },
    },
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {}, clear() {} },
    console, URL, Date, fetch, setTimeout, clearTimeout, setInterval, clearInterval,
  };
  vm.runInNewContext(clientSource, sandbox, { filename: 'client-m2.js' });
  const fakeReact = createFakeReact(mode);
  const mod = moduleDef.value.factory((name) => {
    if (name === 'react') return fakeReact;
    throw new Error('unexpected require: ' + name);
  });
  const ctx = {
    sidebarRightTabs: { register() { return () => {}; } },
    slots: { inject(_name, fn) { return fn(); }, register() { return () => {}; } },
    sidebarRight: null,
    locale: { getSnapshot() { return { active: 'en-US' }; }, register() { return () => {}; } },
    effect(fn) { const dispose = fn(); return () => { if (typeof dispose === 'function') dispose(); }; },
  };
  mod.apply(ctx);
  return { mod, api: mod.__workbenchM2, renderer: fakeReact, window };
}

function textOf(node, out = []) {
  if (node === null || node === undefined || node === false || node === true) return out;
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out; }
  if (Array.isArray(node)) { for (const item of node) textOf(item, out); return out; }
  if (typeof node === 'object' && 'type' in node) {
    if (typeof node.type === 'function') { textOf(node.type(node.props || {}), out); return out; }
    for (const child of node.children || []) textOf(child, out);
  }
  return out;
}
function texts(tree) { return textOf(tree, []); }
function text(tree) { return texts(tree).join(' '); }
function hasCjk(value) { return /[\u4e00-\u9fff]/.test(value); }

const ATTRS = new Set(['lang', 'role', 'title', 'aria-label']);
function dumpTree(node, out, depth = 0) {
  const pad = '  '.repeat(depth);
  if (node === null || node === undefined || node === false || node === true) return;
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(pad + 'text: ' + JSON.stringify(String(node)));
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) dumpTree(item, out, depth);
    return;
  }
  if (typeof node !== 'object' || !('type' in node)) return;
  if (typeof node.type === 'function') {
    dumpTree(node.type(node.props || {}), out, depth);
    return;
  }
  const attrs = [];
  for (const [key, value] of Object.entries(node.props || {})) {
    if (key === 'children') continue;
    if (!ATTRS.has(key) && !key.startsWith('data-')) continue;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      attrs.push(key + '=' + JSON.stringify(String(value)));
    }
  }
  out.push(pad + '<' + node.type + (attrs.length ? ' ' + attrs.join(' ') : '') + '>');
  for (const child of node.children || []) dumpTree(child, out, depth + 1);
}

function findButtonByText(node, label) {
  if (node === null || node === undefined || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findButtonByText(item, label);
      if (found) return found;
    }
    return null;
  }
  if (node.type === 'button' && text(node) === label) return node;
  for (const child of node.children || []) {
    const found = findButtonByText(child, label);
    if (found) return found;
  }
  return null;
}

const P1_KEYS = [
  'writebackConfirmApplyTitle', 'writebackConfirmUndoTitle', 'writebackConfirmApply', 'writebackConfirmUndo',
  'writebackConfirmCancel', 'writebackCancelled', 'writebackUndoSummary', 'writebackApplySummary',
  'entryOpening', 'entryErrorPrefix', 'entryRetry', 'entryClose', 'entryNoSession', 'entryNotHtml',
  'entryNoOpenTab', 'entryRegisterFailed', 'entryNotOpened',
  'insertBatchHandled', 'replaceManualEdit', 'replaceDraftChanged',
  'noticeInvalidSelection', 'noticeFrameChanged', 'noticeInserted', 'noticeUpdateLater',
  'noticeSelectFailed', 'noticeCancelFailed', 'noticeRemoveFailed',
  'connectionHostTitle', 'connectionUpdateTitle', 'loading', 'emptyTitle', 'emptyDesc',
  'reviewEmptyNone', 'reviewEmptyWaiting', 'brand', 'currentArtifact',
  'reviewUnavailableTitle', 'reviewUnavailableBody',
];

const snapParts = [];
function snapshot(label, tree) {
  const lines = [];
  dumpTree(tree, lines, 0);
  snapParts.push('## ' + label + '\n' + lines.join('\n'));
  return tree;
}

try {
  // ── 1. 字典完整与 P1 文案全部走 tr/contextLocaleText ─────────────────────
  {
    const { api } = loadClient('static');
    const messages = api.LOCALE_MESSAGES;
    for (const key of P1_KEYS) {
      ok(Object.prototype.hasOwnProperty.call(messages.zh, key), `中文词典含 ${key}`);
      ok(Object.prototype.hasOwnProperty.call(messages.en, key), `英文词典含 ${key}`);
      ok(typeof messages.en[key] === 'string' && messages.en[key].trim() !== '', `英文译文非空：${key}`);
    }
    eq(Object.keys(messages.zh).sort().join(','), Object.keys(messages.en).sort().join(','), '中英词典键集合一致');
    const cjkKeys = Object.keys(messages.en).filter((key) => hasCjk(messages.en[key]));
    eq(cjkKeys.join(','), '', '英文词典不含中文残留');

    const patterns = [
      "tr('writebackConfirmApplyTitle', '确认写回改稿建议？')",
      "tr('writebackConfirmUndoTitle', '确认撤销最近一次写回？')",
      "tr('writebackConfirmApply', '确认应用')",
      "tr('writebackConfirmUndo', '确认撤销')",
      "tr('writebackConfirmCancel', '取消')",
      "tr('writebackCancelled', '已取消写回')",
      'tr("connectionHostTitle", "共享案台连接异常")',
      'tr("connectionUpdateTitle", "成果更新遇到问题，仍显示上一修订")',
      'tr("noticeUpdateLater", "稍后提醒；当前画面保持不动。")',
      'tr("noticeInserted", "已放入输入框（未发送）。请补充要求后手动发送。")',
      'tr("entryOpening", "正在打开共享案台…")',
      'tr("entryErrorPrefix", "无法打开共享案台：")',
      'tr("entryRetry", "重试")',
      'tr("entryClose", "关闭")',
      "contextLocaleText('insertBatchHandled', '这一批已经处理过，不会重复放入输入框')",
      "contextLocaleText('replaceManualEdit', '输入框里的这一批已被手动修改，已冻结；不会再覆盖你的文字')",
      "contextLocaleText('replaceDraftChanged', '输入框刚刚发生变化，请再点一次「更新到对话」')",
    ];
    for (const pattern of patterns) has(clientSource, pattern, 'R3-2 语言迁移使用统一翻译入口');
    has(clientSource, 'const tr = (key, fallback) => localeText(props.t, key, contextText(pluginContext, key, fallback));',
      'DocumentEntryAction 的 tr 在无 props.t 时回退当前宿主 locale 字典');
  }

  // ── 2. M2Body 首屏（静态 fake React）：英文加载态 + 根节点 lang ────────────
  {
    const { api, renderer } = loadClient('static');
    const enT = (key) => (Object.prototype.hasOwnProperty.call(api.LOCALE_MESSAGES.en, key) ? api.LOCALE_MESSAGES.en[key] : key);
    eq(api.readableError(undefined, undefined), 'HTTP Unknown error', '无状态码的兜底错误在英文下走 unknownError 翻译');
    const tree = renderer.__render(api.M2Body, {
      sessionId: 's1', useTheme: () => 'dark', useInput: () => null, inputActions: {}, t: enT,
    });
    snapshot('M2Body loading (en)', tree);
    eq(tree.props.lang, 'en', 'M2Body 根节点 lang 随宿主 locale 为 en');
    eq(tree.props['data-m2-phase'], 'loading', 'M2Body 首屏进入 loading');
    const visible = text(tree);
    has(visible, 'Connecting to artifact…', 'M2Body 英文加载提示');
    ok(!hasCjk(visible), 'M2Body 英文首屏无中文文案', visible);
  }

  // ── 3. ReviewWorkbenchView：英文空态、写回确认栏（撤销/应用）与摘要 ────────
  {
    const { api, renderer } = loadClient('stateful');
    const enT = (key) => (Object.prototype.hasOwnProperty.call(api.LOCALE_MESSAGES.en, key) ? api.LOCALE_MESSAGES.en[key] : key);
    const props = { sessionId: 's1', theme: 'dark', t: enT, artifact: null, m2: null };
    let tree = renderer.__render(api.ReviewWorkbenchView, props);
    snapshot('ReviewWorkbenchView empty (en)', tree);
    eq(tree.props.lang, 'en', 'ReviewWorkbenchView 根节点 lang 为 en');
    let visible = text(tree);
    has(visible, 'No artifact in this session yet.', 'ReviewWorkbenchView 英文空态');
    ok(!hasCjk(visible), 'ReviewWorkbenchView 英文空态无中文文案', visible);

    // 批注壳资源未登记：明确提示缺件，不再加载 iframe 显示服务端 404 文本。
    tree = renderer.__render(api.ReviewWorkbenchView, {
      ...props,
      artifact: { id: 'a1', title: 'Proposal', entryName: 'proposal.html' },
      m2: { artifact: { id: 'a1', title: 'Proposal', entryName: 'proposal.html' }, reviewReady: false },
    });
    snapshot('ReviewWorkbenchView unavailable (en)', tree);
    visible = text(tree);
    has(visible, 'Annotation component not loaded', 'ReviewWorkbenchView 英文缺件提示');
    ok(!hasCjk(visible), 'ReviewWorkbenchView 英文缺件提示无中文文案', visible);
    ok(!JSON.stringify(tree).includes('data-dsh-review-frame'), '批注资源未就绪时不加载批注 iframe');

    // 撤销确认栏
    api.review.acceptSnapshot('s1', 'a1', { notes: [], batches: [], writeback: { canUndo: true, last: { id: 'w1', noteId: 'n1' } } });
    api.requestHostUndoWriteback('s1', 'a1');
    const withArtifact = { ...props, artifact: { id: 'a1', title: 'Proposal', entryName: 'proposal.html' } };
    tree = renderer.__render(api.ReviewWorkbenchView, withArtifact);
    snapshot('ReviewWorkbenchView undo confirm (en)', tree);
    visible = text(tree);
    has(visible, 'Undo the latest writeback?', '撤销确认栏标题翻译');
    ok(texts(tree).includes('Undo the latest writeback'), '撤销确认栏摘要翻译');
    ok(Boolean(findButtonByText(tree, 'Undo')) && Boolean(findButtonByText(tree, 'Cancel')), '撤销确认栏按钮为 Undo / Cancel');
    ok(!hasCjk(visible), '撤销确认栏无中文残留', visible);
    findButtonByText(tree, 'Cancel').props.onClick();
    tree = renderer.__render(api.ReviewWorkbenchView, withArtifact);
    ok(!text(tree).includes('Undo the latest writeback?'), '取消后确认栏关闭');

    // 应用确认栏
    api.review.acceptSnapshot('s1', 'a1', {
      notes: [{ id: 'n1', number: 3, comment: 'Clarify', change: { baseRevision: 1, edits: [{ oldText: 'a', newText: 'b' }] } }],
      batches: [],
    });
    const replies = [];
    const source = { postMessage(payload) { replies.push(payload); } };
    await api.handleReviewWritebackApply(
      { requestId: 'r1', noteId: 'n1', operation: 'apply' }, source, 'http://review.test', { sessionId: 's1', artifactId: 'a1' },
    );
    tree = renderer.__render(api.ReviewWorkbenchView, withArtifact);
    snapshot('ReviewWorkbenchView apply confirm (en)', tree);
    visible = text(tree);
    has(visible, 'Apply the suggested edits?', '应用确认栏标题翻译');
    has(visible, 'Apply the suggested edits from annotation 3', '应用确认栏摘要翻译');
    ok(Boolean(findButtonByText(tree, 'Apply')) && Boolean(findButtonByText(tree, 'Cancel')), '应用确认栏按钮为 Apply / Cancel');
    ok(replies.some((item) => item.confirming === true), '写回请求先回执等待确认');
    ok(!hasCjk(visible), '应用确认栏无中文残留', visible);
    findButtonByText(tree, 'Cancel').props.onClick();
    ok(replies.some((item) => item.errorCode === 'WRITEBACK_CANCELLED' && item.error === 'Writeback cancelled'),
      '英文下取消写回回执同样使用英文');
  }

  // ── 4. DocumentEntryAction：打开中与无会话错误英文文案、重试/关闭按钮 ──────
  {
    const { api, renderer } = loadClient('stateful');
    const enT = (key) => (Object.prototype.hasOwnProperty.call(api.LOCALE_MESSAGES.en, key) ? api.LOCALE_MESSAGES.en[key] : key);
    const props = {
      t: enT, sessionId: '',
      useTabInfo: () => ({ tab: { id: 't1', contentId: 'c1', navigation: { revision: 1 }, actions: {} } }),
      useResource: () => ({ value: { absolutePath: '/w/proposal.html' } }),
    };
    let tree = renderer.__render(api.DocumentEntryAction, props);
    snapshot('DocumentEntryAction opening (en)', tree);
    has(text(tree), 'Opening Shared Workbench…', 'entry 打开中提示为英文');
    await new Promise((resolveTick) => setTimeout(resolveTick, 0));
    tree = renderer.__render(api.DocumentEntryAction, props);
    snapshot('DocumentEntryAction no-session error (en)', tree);
    const visible = text(tree);
    has(visible, 'Cannot open Shared Workbench: The current session is unavailable', 'entry 错误前缀与原因均为英文');
    ok(Boolean(findButtonByText(tree, 'Retry')) && Boolean(findButtonByText(tree, 'Close')), 'entry 错误按钮为 Retry / Close');
    ok(!hasCjk(visible), 'entry 错误提示无中文残留', visible);
  }

  // ── 5. 英文快照基线对比 ─────────────────────────────────────────────────
  const snapshotText = snapParts.join('\n\n') + '\n';
  const update = process.argv.includes('--update');
  if (update) {
    writeFileSync(snapshotPath, snapshotText);
    console.log('已更新英文快照基线：' + snapshotPath);
  } else {
    ok(existsSync(snapshotPath), '英文快照基线存在（首次请运行 node verify-r3m2-i18n.mjs --update）');
    eq(readFileSync(snapshotPath, 'utf8'), snapshotText, '英文界面快照与基线一致');
  }

  console.log(`\n✅ R3-2 语言迁移英文快照验证通过（${passed} 项）`);
} catch (error) {
  console.error(error && error.stack ? error.stack : error);
  console.error(`\n❌ R3-2 语言迁移英文快照验证失败（已通过 ${passed} 项）`);
  process.exitCode = 1;
}
