// R1-4 / R3-2 离线验证：插件资源 owner、调试全局与模块级状态清理；
// 同时锁定 R3-2 的 DOM-free 约束：主题/输入/语言走标准 props，聊天回执走 eventSource 投影。
// 不启动 DSH、不联网：用 vm 载入真实 client-m2.js，真实调用工厂与 module.apply(fakeCtx)。
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let passed = 0;
function ok(cond, label, detail) {
  if (!cond) {
    console.error('❌ ' + label + (detail ? '\n   ' + detail : ''));
    process.exitCode = 1;
    throw new Error(label);
  }
  passed += 1;
}
const eq = (actual, expected, label) => ok(actual === expected, label,
  `期望 ${JSON.stringify(expected)} 实际 ${JSON.stringify(actual)}`);
const has = (source, needle, label) => ok(source.includes(needle), label + ' → 含 ' + JSON.stringify(needle));
const hasNot = (source, needle, label) => ok(!source.includes(needle), label + ' → 不得含 ' + JSON.stringify(needle));
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

const clientSource = readFileSync(new URL('./client-m2.js', import.meta.url), 'utf8');

function createStorage() {
  const map = new Map();
  return {
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); },
    removeItem(key) { map.delete(key); },
    clear() { map.clear(); },
  };
}

function createTimers() {
  let nextId = 1;
  const all = [];
  const active = new Set();
  const schedule = (kind) => (fn, delay) => {
    const handle = { id: nextId++, kind, fn, delay, cleared: false, fired: false };
    all.push(handle);
    active.add(handle);
    return handle.id;
  };
  const cancel = (kind) => (id) => {
    const handle = all.find((item) => item.id === id && item.kind === kind);
    if (!handle) return;
    handle.cleared = true;
    active.delete(handle);
  };
  return {
    all,
    active,
    setTimeout: schedule('timeout'),
    clearTimeout: cancel('timeout'),
    setInterval: schedule('interval'),
    clearInterval: cancel('interval'),
    activeCount() { return active.size; },
  };
}

function createObservers() {
  const created = [];
  function FakeMutationObserver(callback) {
    this.callback = callback;
    this.disconnected = false;
    created.push(this);
  }
  FakeMutationObserver.prototype.observe = function observe() {};
  FakeMutationObserver.prototype.disconnect = function disconnect() { this.disconnected = true; };
  FakeMutationObserver.prototype.takeRecords = function takeRecords() { return []; };
  return { FakeMutationObserver, created };
}

function loadClient() {
  const timers = createTimers();
  const observers = createObservers();
  const storage = createStorage();
  const moduleDef = { value: null };
  const body = { nodeType: 1, tagName: 'BODY' };
  const document = {
    body,
    activeElement: null,
    visibilityState: 'visible',
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll() { return []; },
    querySelector() { return null; },
  };
  const window = {
    __ModuleLoader__: { load(def) { moduleDef.value = def; } },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return false; },
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
  };
  const sandbox = {
    window,
    document,
    MutationObserver: observers.FakeMutationObserver,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    localStorage: storage,
    console,
    URL,
    Date,
  };
  vm.runInNewContext(clientSource, sandbox, { filename: 'client-m2.js' });
  ok(moduleDef.value && moduleDef.value.id === '@local/dsh-workbench', '客户端仍经 DSH 模块加载器注册');
  const fakeReact = {
    createElement: (...args) => ({ args }),
    useRef: (initial) => ({ current: initial }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useReducer: (reducer, initial) => [initial, () => {}],
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useEffect: () => {},
    useLayoutEffect: () => {},
  };
  const mod = moduleDef.value.factory((name) => {
    if (name === 'react') return fakeReact;
    throw new Error('unexpected require: ' + name);
  });
  return { mod, window, document, body, timers, observers, storage, sandbox };
}

function applyTo(mod, extraCtx = {}) {
  const cleanups = [];
  const ctx = {
    sidebarRightTabs: { register() { return () => {}; } },
    slots: {
      inject(_name, fn) { return fn(); },
      register() { return () => {}; },
    },
    sidebarRight: null,
    ...extraCtx,
    effect(fn, label) {
      const dispose = fn();
      cleanups.push({ label, dispose });
      return () => { if (typeof dispose === 'function') dispose(); };
    },
  };
  mod.apply(ctx);
  return {
    ctx,
    cleanups,
    dispose() {
      while (cleanups.length) {
        const entry = cleanups.pop();
        if (typeof entry.dispose === 'function') entry.dispose();
      }
    },
  };
}

try {
  // ── 1. 源码约束：宿主 DOM 业务依赖已移除，标准 props 与 eventSource 已接管 ──────
  {
    const removed = [
      ['new MutationObserver', '不再安装任何 MutationObserver'],
      ['function measureChatLineUnits()', '不再测量宿主输入框列宽'],
      ['function useHostTheme()', '不再从 document.body 读取主题'],
      ['function detectActiveDraft()', '不再检查宿主 activeElement / 选区'],
      ["document.querySelectorAll('[data-chat-flow-kind]')", '不再读取聊天流 DOM 节点'],
      ['window.getComputedStyle', '不再读取宿主计算样式'],
      ['function markInput()', '不再安装输入事件记录用户活动'],
      ['chatObserver =', '不再持有聊天 DOM 观察器'],
      ['scheduleReviewDomSync', '不再有 DOM 同步防抖计时器'],
    ];
    for (const [needle, label] of removed) hasNot(clientSource, needle, label);

    has(clientSource, 'function useWorkbenchTheme(props) {', '主题改为标准 props 函数');
    has(clientSource, 'props.useTheme(selectHostColorScheme)', '主题来自 props.useTheme 的 ThemeSnapshot');
    has(clientSource, 'props.useInput((snapshot) => snapshot)', '输入态来自 props.useInput 的 InputState');
    has(clientSource, 'hasPendingInputWork(hostInputRef.current)', '自动更新让路改用标准输入快照判断');
    has(clientSource, 'function projectReviewEvents(windowSnapshot) {', '聊天回执改由事件窗口投影');
    has(clientSource, "event.type === 'user/message'", '投影消费 user/message');
    has(clientSource, "data.source.kind !== 'user'", '投影过滤 runtime-context 等非用户事件');
    has(clientSource, "event.type === 'assistant/message'", '投影消费 assistant/message');
    has(clientSource, 'source.subscribe(update)', '订阅当前会话 eventSource');
    has(clientSource, 'const source = reviewEventSourceFor(sessionId);', '订阅前从 ctx.sessions.binding 借用事件源');
    has(clientSource, 'const WB_CHAT_LINE_UNITS = 34;', '折行列宽固定为协议层保守 34 列');
    has(clientSource, 'payload.chatLineUnits = WB_CHAT_LINE_UNITS;', '初始化载荷发送固定列宽');
    // 资源清理与标准 props 注册仍完整。
    has(clientSource, "return () => window.removeEventListener('message', handler);", '评审消息监听成对移除');
    has(clientSource, 'return () => window.removeEventListener("message", handler);', '案台消息监听成对移除');
    has(clientSource, 'return () => { cancelled = true; release(); };', '共享状态订阅由 effect 释放');
    has(clientSource, 'return () => { reviewListeners.delete(listener); };', 'useReviewVersion 仍注销 listener');
    has(clientSource, 'if (unsubscribe) { try { unsubscribe(); } catch { /* 已退订 */ } }', 'eventSource 订阅在组件卸载时退订');
    has(clientSource, 'const eventSourceTimer = setInterval(ensureEventSource, 1000);', '绑定身份由效应自有计时器定期核对，可重建被收回的绑定');
    has(clientSource, 'clearInterval(eventSourceTimer);', 'effect 卸载时清除 eventSource 绑定核对计时器');
    has(clientSource, 'ctx.locale.register(WB_LOCALE_NS, WB_LOCALE_MESSAGES)', '语言字典经 ctx.locale 注册');
    has(clientSource, '{ name: SLOT, key: WB_ID, locale: WB_LOCALE_NS }', '插槽显式声明 locale 命名空间');
    has(clientSource, 'const lang = localeTagFromContext(pluginContext);', 'lang 来自宿主 locale，而非硬编码');
    has(clientSource, 'inject: ["slots", "sidebarRightTabs", "sidebarRight", "sessions", "theme", "locale"]',
      '插件注入声明包含 sessions / theme / locale 三个公开服务');
    hasNot(clientSource, 'lang: "zh-CN", style: baseStyle', 'M2Body 不再硬编码 lang="zh-CN"');
  }

  // ── 2. apply 不安装 DOM 观察器/定时器；调试全局默认不暴露；dispose 归零 ──────
  {
    const env = loadClient();
    const harness = applyTo(env.mod);
    eq(env.observers.created.length, 0, 'apply 后不创建任何 MutationObserver');
    eq(env.timers.activeCount(), 0, 'apply 后不排 DOM 同步/重试计时器');
    ok(!hasOwn(env.window, '__dshWorkbenchReview'), '默认 apply 后 window.__dshWorkbenchReview 不存在');
    ok(!hasOwn(env.window, '__dshReviewWorkbench'), '默认 apply 后 window.__dshReviewWorkbench 不存在');
    harness.dispose();
    eq(env.timers.activeCount(), 0, 'dispose 后无 active timer');
    eq(env.observers.created.length, 0, 'dispose 后仍无 observer');
    ok(!hasOwn(env.window, '__dshWorkbenchReview') && !hasOwn(env.window, '__dshReviewWorkbench'), 'dispose 后调试全局无残留');
  }

  // ── 3. 显式 window 开关：两个别名同对象，dispose 删除并清空审查缓存 ───────────
  {
    const env = loadClient();
    env.window.__DSH_WORKBENCH_DEBUG__ = true;
    const harness = applyTo(env.mod);
    ok(hasOwn(env.window, '__dshWorkbenchReview') && hasOwn(env.window, '__dshReviewWorkbench'), '显式 window 开关为真时设置两个调试全局');
    ok(env.window.__dshWorkbenchReview === env.window.__dshReviewWorkbench, '两个调试别名指向同一对象');
    eq(env.window.__dshWorkbenchReview.tabKind, 'workbench', '调试对象保留既有 tabKind 诊断信息');
    const diag = env.window.__dshWorkbenchReview;
    env.mod.__workbenchM2.review.acceptSnapshot('s1', 'a1', { notes: [], batches: [] });
    eq(diag.sessions().length, 1, '调试诊断可读取 reviewCache');
    harness.dispose();
    ok(!hasOwn(env.window, '__dshWorkbenchReview') && !hasOwn(env.window, '__dshReviewWorkbench'), 'dispose 删除两个调试全局');
    eq(diag.sessions().length, 0, 'dispose 清空 reviewCache');
    eq(diag.getCache('s1', 'a1'), null, 'dispose 后旧诊断对象读不到缓存');
  }

  // ── 4. dispose 不误删别人后来覆盖的全局值；localStorage 开关严格 '1' ─────────
  {
    const env = loadClient();
    env.window.__DSH_WORKBENCH_DEBUG__ = true;
    const harness = applyTo(env.mod);
    const foreign = { mine: true };
    env.window.__dshWorkbenchReview = foreign;
    harness.dispose();
    eq(env.window.__dshWorkbenchReview, foreign, 'dispose 不删除别人覆盖的 __dshWorkbenchReview');
    ok(!hasOwn(env.window, '__dshReviewWorkbench'), '仍指向本代对象的兼容别名被删除');
    delete env.window.__dshWorkbenchReview;

    const env2 = loadClient();
    env2.storage.setItem('dsh-workbench:debug', '1');
    const harness2 = applyTo(env2.mod);
    ok(hasOwn(env2.window, '__dshWorkbenchReview'), 'localStorage 开关为 1 时设置调试全局');
    harness2.dispose();
    ok(!hasOwn(env2.window, '__dshWorkbenchReview'), 'localStorage 开关场景 dispose 后删除调试全局');

    const env3 = loadClient();
    env3.storage.setItem('dsh-workbench:debug', 'true');
    const harness3 = applyTo(env3.mod);
    ok(!hasOwn(env3.window, '__dshWorkbenchReview'), 'localStorage 非 "1" 不启用调试全局');
    harness3.dispose();
  }

  // ── 5. 连续 5 次 apply→dispose 与重入换代：无资源残留、旧 disposer 不误删新对象 ─
  {
    const env = loadClient();
    for (let i = 0; i < 5; i += 1) {
      const harness = applyTo(env.mod);
      eq(env.observers.created.length, 0, `第 ${i + 1} 次 apply 仍不创建 observer`);
      eq(env.timers.activeCount(), 0, `第 ${i + 1} 次 apply 仍不排 timer`);
      harvestAndAssertOwned(`第 ${i + 1} 次 apply 不泄漏全局`, env.window);
      harness.dispose();
      eq(env.timers.activeCount(), 0, `第 ${i + 1} 次 dispose 后 timer=0`);
    }

    const env2 = loadClient();
    env2.window.__DSH_WORKBENCH_DEBUG__ = true;
    const h1 = applyTo(env2.mod);
    const d1 = env2.window.__dshWorkbenchReview;
    const h2 = applyTo(env2.mod);
    const d2 = env2.window.__dshWorkbenchReview;
    ok(d1 && d2 && d1 !== d2, '重入创建新一代诊断对象');
    ok(env2.window.__dshReviewWorkbench === d2, '重入后两个别名都指向最新诊断对象');
    h1.dispose();
    ok(env2.window.__dshWorkbenchReview === d2, '旧代 disposer 不删除新代调试全局');
    h2.dispose();
    ok(!hasOwn(env2.window, '__dshWorkbenchReview') && !hasOwn(env2.window, '__dshReviewWorkbench'),
      '最后一代 dispose 删除调试全局');
  }

  // ── 6. 事件窗口投影：过滤运行时上下文、只取 durable event、保留 turn 与错误文本 ──
  {
    const env = loadClient();
    const api = env.mod.__workbenchM2;
    const windowSnapshot = {
      entries: [
        { type: 'event', event: { type: 'turn/start', data: { turn: 3 }, time: 1000 } },
        { type: 'event', event: { type: 'user/message', data: { source: { kind: 'runtime-context' }, content: '系统上下文' }, time: 1001 } },
        { type: 'event', event: { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '关于《提案》，这是第一条' }] }, time: 2000 } },
        { type: 'transient', event: { type: 'assistant/message', data: { turn: 3, message: { content: [{ type: 'text', text: '流式片段' }] } }, time: 2050 } },
        { type: 'event', event: { type: 'assistant/message', data: { turn: 3, message: { content: [
          { type: 'reasoning', text: '内部思考' }, { type: 'text', text: '1. 已理解。' },
        ] } }, time: 2100 } },
        { type: 'event', event: { type: 'turn/end', data: { turn: 3, reason: { kind: 'error', error: { message: '连接中断' } } }, time: 2200 } },
      ],
    };
    const projected = api.projectReviewEvents(windowSnapshot);
    eq(projected.length, 3, '投影只输出用户消息、助手消息与错误三类事件');
    eq(projected[0].kind, 'user', '第一条是用户消息');
    eq(projected[0].text, '关于《提案》，这是第一条', '用户消息只取 text 内容块');
    eq(projected[0].turn, 3, '用户消息继承当前 turn');
    eq(projected[0].time, 2000, '用户消息保留事件时间，供插入时间下界过滤');
    eq(projected[1].kind, 'assistant', '第二条是助手 durable 消息');
    eq(projected[1].text, '1. 已理解。', '助手消息忽略 reasoning 块');
    eq(projected[2].kind, 'error', '错误回执来自 turn/end reason=error');
    eq(projected[2].text, '连接中断', '错误文本截取 error.message');
    eq(api.projectReviewEvents({ entries: [] }).length, 0, '空事件窗口投影为空数组');
    eq(api.projectReviewEvents(null).length, 0, '无效窗口安全降级为空数组');

    ok(api.hasPendingInputWork({ draft: '草稿', queue: [], attachmentIds: [] }), '非空 draft 视为有未发送输入');
    ok(api.hasPendingInputWork({ draft: '', queue: [{ id: 1 }], attachmentIds: [] }), '队列非空视为有未发送输入');
    ok(api.hasPendingInputWork({ draft: '', queue: [], attachmentIds: ['a1'] }), '引用附件非空视为有未发送输入');
    ok(!api.hasPendingInputWork({ draft: '   ', queue: [], attachmentIds: [] }), '纯空白 draft 不阻塞自动更新');
    ok(!api.hasPendingInputWork(null), 'useInput 缺失时安全降级为无输入');
    eq(api.CHAT_LINE_UNITS, 34, '导出固定折行列宽 34');
    eq(api.LOCALE_NAMESPACE, 'dsh-workbench', 'locale 命名空间稳定');
    ok(api.LOCALE_MESSAGES.zh && api.LOCALE_MESSAGES.en, '中英字典同时注册');
    eq(api.localeTagFromContext({ locale: { getSnapshot: () => ({ active: 'en-US' }) } }), 'en', 'locale=英文时 lang 为 en');
    eq(api.localeTagFromContext({ locale: { getSnapshot: () => ({ active: 'zh-CN' }) } }), 'zh-CN', 'locale=中文时 lang 为 zh-CN');
    eq(api.localeTagFromContext(null), 'zh-CN', '缺 locale 时回退中文');
    eq(api.localeText((key) => key === 'brand' ? 'Shared Workbench' : key, 'brand', '共享案台'), 'Shared Workbench', 't(key) 命中时使用宿主译文');
    eq(api.localeText((key) => key, 'brand', '共享案台'), '共享案台', 't(key) 未命中时保留中文兜底');
    eq(api.localeText(null, 'x', '{n} 条可编辑{readonly}', { n: 2, readonly: ' · 1 条只读' }), '2 条可编辑 · 1 条只读', '占位符替换正确');
  }

  console.log(`\n✅ R1-4/R3-2 资源回收、DOM-free 与事件投影验证通过（${passed} 项）`);
} catch (error) {
  console.error(error && error.stack ? error.stack : error);
  console.error(`\n❌ R1-4/R3-2 验证失败（已通过 ${passed} 项）`);
  process.exitCode = 1;
}

function harvestAndAssertOwned(label, window) {
  ok(!hasOwn(window, '__dshWorkbenchReview') && !hasOwn(window, '__dshReviewWorkbench'), label);
}
