// R1-3 行为测试用的极简 DOM / 计时器替身：不依赖浏览器或 jsdom。
// 只实现评审壳与视图真实用到的接口，任何未实现的 DOM 查询一律返回空。
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const VIEW_SRC = readFileSync(new URL('../src/view.js', import.meta.url), 'utf8');
const CORE_SRC = readFileSync(new URL('../src/review-shell-core.js', import.meta.url), 'utf8');
const PROTOCOL_SRC = readFileSync(new URL('../src/protocol.mjs', import.meta.url), 'utf8').replace(/^export\s+/gm, '');

export function createElement(tag = 'div') {
  const element = {
    tagName: String(tag).toUpperCase(),
    ownerDocument: null,
    _html: '',
    _text: '',
    style: {},
    dataset: {},
    attributes: {},
    hidden: false,
    disabled: false,
    value: '',
    title: '',
    scrollTop: 0,
    offsetWidth: 0,
    offsetHeight: 0,
    className: '',
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    contentWindow: { postMessage() {} },
    addEventListener() {},
    removeEventListener() {},
    setAttribute(name, value) { this.attributes[name] = String(value); },
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null; },
    removeAttribute(name) { delete this.attributes[name]; },
    hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    contains() { return false; },
    matches() { return false; },
    focus() {},
    blur() {},
    remove() {},
    click() {},
    scrollIntoView() {},
    setSelectionRange() {},
    appendChild(child) { return child; },
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }; },
  };
  Object.defineProperty(element, 'innerHTML', {
    get() { return element._html; },
    set(value) { element._html = String(value); },
  });
  Object.defineProperty(element, 'textContent', {
    get() { return element._text; },
    set(value) { element._text = String(value); },
  });
  return element;
}

function createTimerQueue() {
  const timers = new Map();
  let seq = 0;
  return {
    timers,
    setTimeout(fn, ms) { const id = ++seq; timers.set(id, { fn, ms: Number(ms) || 0 }); return id; },
    clearTimeout(id) { timers.delete(id); },
    /** 只执行不晚于 maxMs 的计时器（反复执行新排入的到期计时器），保留 pending 类的长超时。 */
    flush(maxMs = 100) {
      for (let guard = 0; guard < 1000; guard += 1) {
        const due = [...timers.entries()].filter(([, timer]) => timer.ms <= maxMs);
        if (!due.length) return;
        for (const [id, timer] of due) { timers.delete(id); timer.fn(); }
      }
      throw new Error('timer flush did not settle');
    },
  };
}

/** 运行 src/view.js，返回可调用 createReviewApp 的上下文与按 id 惰性创建的 DOM 替身。 */
export function createViewHarness() {
  const doc = {
    defaultView: null,
    activeElement: null,
    referrer: '',
    documentElement: createElement('html'),
    createElement(tag) { const element = createElement(tag); element.ownerDocument = doc; return element; },
  };
  const timers = createTimerQueue();
  const win = {
    location: { search: '', href: 'https://review.example/review.html' },
    document: doc,
    addEventListener() {},
    removeEventListener() {},
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    requestAnimationFrame() { return 0; },
    cancelAnimationFrame() {},
    getComputedStyle() { return { paddingTop: '0px', rowGap: '8px', gap: '8px' }; },
    innerWidth: 1200,
    innerHeight: 800,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  };
  doc.defaultView = win;
  const root = createElement('div');
  root.ownerDocument = doc;
  const elements = new Map();
  root.querySelector = (selector) => {
    if (!elements.has(selector)) {
      const element = createElement('div');
      element.ownerDocument = doc;
      elements.set(selector, element);
    }
    return elements.get(selector);
  };
  root.querySelectorAll = () => [];
  const context = {
    window: win,
    document: doc,
    body: doc.body,
    URL,
    URLSearchParams,
    console,
    Map,
    Set,
    JSON,
    Date,
    Number,
    String,
    Object,
    Array,
    Math,
    Promise,
    RegExp,
    Error,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  };
  context.globalThis = context;
  vm.createContext(context);
  // 与构建产物一致：协议 helper（isValidBaseRevision / isChangeBasedOnOldRevision）先于视图定义。
  vm.runInContext(`${PROTOCOL_SRC}\n${VIEW_SRC}`, context, { filename: 'view.js' });
  return {
    context,
    doc,
    win,
    root,
    elements,
    byId(id) { return root.querySelector('#' + id); },
    mount(state) {
      const bridge = {
        artifact: { title: '成果标题', entryName: 'index.html' },
        artifactUrl: 'https://artifact.example/artifact.html',
        versionLabel: '当前修订',
        getState: () => state,
        touch() {},
        subscribe() { return () => {}; },
      };
      const app = context.createReviewApp(root, bridge);
      return { app, bridge };
    },
  };
}

/** 运行 review-shell-core.js；createReviewApp 用记录桩替代，从而只观察壳的入站校验与状态机。 */
export function createCoreHarness() {
  const documentElement = createElement('html');
  const root = createElement('div');
  const doc = {
    referrer: 'https://host.example/review-host.html',
    documentElement,
    getElementById(id) { return id === 'reviewRoot' ? root : null; },
  };
  const outbound = [];
  const timers = createTimerQueue();
  const messageListeners = [];
  const win = {
    location: { href: 'https://review.example/review.html' },
    parent: { postMessage(message, origin) { outbound.push({ message, origin }); } },
    addEventListener(type, fn) { if (type === 'message') messageListeners.push(fn); },
    removeEventListener() {},
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  };
  const appCalls = [];
  let capturedBridge = null;
  const createReviewApp = (rootElement, bridge) => {
    capturedBridge = bridge;
    appCalls.push({ op: 'mount', root: rootElement });
    return {
      setRailAnchors(anchors, layout) { appCalls.push({ op: 'rail', anchors, layout }); },
      setArtifactMode(mode) { appCalls.push({ op: 'mode', mode }); },
      applyParentSync(payload) { appCalls.push({ op: 'sync', payload }); },
      focusComposerInput() {},
      selectNote(noteId, options) { appCalls.push({ op: 'select', noteId, options }); },
      focusNoteAction(noteId, action) { appCalls.push({ op: 'focus-action', noteId, action }); },
    };
  };
  const context = {
    window: win,
    document: doc,
    location: { ancestorOrigins: ['https://host.example'], href: 'https://review.example/review.html' },
    URL,
    URLSearchParams,
    createReviewApp,
    console,
    Map,
    Set,
    JSON,
    Date,
    Number,
    String,
    Object,
    Array,
    Math,
    Promise,
    RegExp,
    Error,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  };
  context.globalThis = context;
  vm.createContext(context);
  // 与构建产物一致：协议 helper（buildBatchMessage / isValidBaseRevision 等）先于壳定义。
  vm.runInContext(`${PROTOCOL_SRC}\n${CORE_SRC}`, context, { filename: 'review-shell-core.js' });
  return {
    root,
    documentElement,
    outbound,
    timers,
    appCalls,
    flush(maxMs = 100) { timers.flush(maxMs); },
    send(data, options = {}) {
      const event = {
        data,
        origin: options.origin === undefined ? 'https://host.example' : options.origin,
        source: options.source === undefined ? win.parent : options.source,
      };
      for (const listener of [...messageListeners]) listener(event);
    },
    bridge() { return capturedBridge; },
    shell() { return win.__dshReviewShell; },
    state() { return win.__dshReviewShell ? win.__dshReviewShell.getState() : null; },
    lastOutbound(type) {
      for (let index = outbound.length - 1; index >= 0; index -= 1) {
        if (outbound[index].message.type === type) return outbound[index];
      }
      return null;
    },
  };
}

export const CHANNEL = 'dsh-review-bridge';
export const SESSION = 'r13-session';
export const ARTIFACT = 'wb-r13';

export function initMessage(overrides = {}) {
  return {
    channel: CHANNEL,
    type: 'init',
    sessionId: SESSION,
    artifact: { id: ARTIFACT, title: '成果', entryName: 'index.html', revision: 'rv1', type: 'html' },
    artifactUrl: 'https://artifact.example/artifact.html',
    versionLabel: '当前修订',
    snapshot: { notes: [] },
    theme: 'dark',
    uiMode: 'browse',
    chatLineUnits: 34,
    ...overrides,
  };
}

export function withIds(message) {
  return { channel: CHANNEL, sessionId: SESSION, artifactId: ARTIFACT, ...message };
}

export function safeState(overrides = {}) {
  return {
    schema: 1,
    sessionId: SESSION,
    artifactId: ARTIFACT,
    generation: 1,
    nextNumber: 2,
    notes: [],
    composer: null,
    editingId: null,
    editingText: '',
    editingError: '',
    selectedId: null,
    batchSeq: 0,
    activeBatchId: null,
    batches: [],
    submitting: false,
    notice: '',
    noticeSeq: 0,
    writeback: { canUndo: false, last: null },
    currentRevision: 'rv1',
    ...overrides,
  };
}

export function draftNote(overrides = {}) {
  return {
    id: 'n-1-1',
    number: 1,
    anchor: { selector: '#target', label: '目标元素', kind: 'element', textStart: null, textEnd: null, excerpt: '' },
    targetId: '#target',
    label: '目标元素',
    comment: '这是批注',
    status: 'draft',
    include: true,
    reply: null,
    replyReceivedAt: null,
    resolvedAt: null,
    change: null,
    changeStatus: 'none',
    changeMessage: '',
    appliedRevision: null,
    appliedAt: null,
    writebackId: null,
    ...overrides,
  };
}
