// R1-4 离线行为验证：聊天 DOM 观察器 / 防抖计时器 / body 重试计时器 / 调试全局
// 与模块级审查状态必须在 apply→dispose、apply 重入和连续卸载后归零。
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
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

const clientSource = readFileSync(new URL('./client-m2.js', import.meta.url), 'utf8');
const SYNC_MARKER = 'function syncAllReviewSessions() {';
ok(clientSource.includes(SYNC_MARKER), '可定位 syncAllReviewSessions 以注入调用计数器');
// 仅在验证载入的副本里包一层调用计数，不改动真实源码语义。
const instrumentedSource = clientSource.replace(SYNC_MARKER,
  SYNC_MARKER + '\n  if (typeof __r1Metrics !== "undefined") __r1Metrics.syncCalls += 1;');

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
    fireActiveTimeouts() {
      let fired = 0;
      for (const handle of [...active]) {
        if (handle.kind !== 'timeout') continue;
        active.delete(handle);
        handle.fired = true;
        handle.fn();
        fired += 1;
      }
      return fired;
    },
  };
}

function createObservers() {
  const created = [];
  const active = new Set();
  let observeCalls = 0;
  function FakeMutationObserver(callback) {
    this.callback = callback;
    this.target = null;
    this.options = null;
    this.observeCalls = 0;
    this.disconnected = false;
    created.push(this);
  }
  FakeMutationObserver.prototype.observe = function observe(target, options) {
    this.target = target;
    this.options = options;
    this.observeCalls += 1;
    observeCalls += 1;
    active.add(this);
  };
  FakeMutationObserver.prototype.disconnect = function disconnect() {
    this.disconnected = true;
    active.delete(this);
  };
  FakeMutationObserver.prototype.takeRecords = function takeRecords() { return []; };
  FakeMutationObserver.prototype.trigger = function trigger() {
    if (typeof this.callback === 'function') this.callback([], this);
  };
  return { FakeMutationObserver, created, active, totalObserveCalls() { return observeCalls; } };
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
    innerWidth: 1200,
    innerHeight: 800,
    getComputedStyle() { return { display: 'block', visibility: 'visible', opacity: '1' }; },
    getSelection() { return null; },
  };
  const metrics = { syncCalls: 0 };
  const sandbox = {
    window,
    document,
    MutationObserver: observers.FakeMutationObserver,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    localStorage: storage,
    __r1Metrics: metrics,
    console,
    URL,
    Date,
  };
  vm.runInNewContext(instrumentedSource, sandbox, { filename: 'client-m2.js' });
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
  return { mod, window, document, body, timers, observers, storage, metrics, sandbox };
}

function applyTo(mod) {
  const cleanups = [];
  const ctx = {
    sidebarRightTabs: { register() { return () => {}; } },
    slots: {
      inject(_name, fn) { return fn(); },
      register() { return () => {}; },
    },
    sidebarRight: null,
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
    // 模拟插件卸载：逆序执行所有 effect disposer（资源 effect 通常是最后一个被释放的）。
    dispose() {
      while (cleanups.length) {
        const entry = cleanups.pop();
        if (typeof entry.dispose === 'function') entry.dispose();
      }
    },
  };
}

const between = (text, start, end, label) => {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from);
  ok(from > -1 && to > from, '能定位源码区间：' + label);
  return text.slice(from, to);
};

try {
  // ── 1. 默认不暴露调试全局；apply 仅安装 1 个观察器；dispose 全部归零 ──────────
  {
    const env = loadClient();
    const harness = applyTo(env.mod);
    ok(!hasOwn(env.window, '__dshWorkbenchReview'), '默认 apply 后 window.__dshWorkbenchReview 不存在');
    ok(!hasOwn(env.window, '__dshReviewWorkbench'), '默认 apply 后 window.__dshReviewWorkbench 不存在');
    eq(env.window.__dshWorkbenchReview, undefined, '默认调试主入口值为 undefined');
    eq(env.window.__dshReviewWorkbench, undefined, '默认调试兼容入口值为 undefined');
    eq(env.observers.totalObserveCalls(), 1, 'apply 后 observer.observe 恰有 1 次调用');
    eq(env.observers.created.length, 1, 'apply 后只创建 1 个模块级 chat observer');
    eq(env.observers.active.size, 1, 'apply 后恰有 1 个 active observer');
    eq(env.timers.activeCount(), 1, 'apply 后恰有 1 个待触发 DOM 防抖计时器');
    const observer = env.observers.created[0];
    ok(observer.target === env.document.body, 'observer 监听 document.body');
    ok(observer.options && observer.options.subtree === true && observer.options.childList === true
      && observer.options.characterData === true, 'observer 监听选项保持 subtree/childList/characterData');

    harness.dispose();
    ok(observer.disconnected === true && !env.observers.active.has(observer), 'dispose 断开 chat observer 并从 body 摘除');
    eq(env.observers.active.size, 0, 'dispose 后无 active observer');
    eq(env.timers.activeCount(), 0, 'dispose 后无 active timer');
    ok(!hasOwn(env.window, '__dshWorkbenchReview') && !hasOwn(env.window, '__dshReviewWorkbench'), 'dispose 后调试全局无残留');

    // 卸载后旧 DOM 变化（手动触发已 disconnect 的 observer 回调）不得再同步。
    const before = env.metrics.syncCalls;
    observer.trigger();
    eq(env.timers.activeCount(), 0, 'dispose 后旧 observer 回调不再排计时器');
    // 即使环境把已 clear 的旧计时器回调强行执行，也必须因 owner 失效而返回。
    for (const timer of env.timers.all) {
      if (timer.kind === 'timeout') timer.fn();
    }
    eq(env.metrics.syncCalls, before, 'dispose 后旧 observer/计时器回调不调用 syncAllReviewSessions');
    eq(env.timers.activeCount(), 0, '旧回调强制触发后仍无 active timer');
    ok(!hasOwn(env.window, '__dshWorkbenchReview') && !hasOwn(env.window, '__dshReviewWorkbench'), '旧回调触发后调试全局仍无残留');
  }

  // ── 2. 显式窗口开关为真 ──────────────────────────────────────────────────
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
    eq(env.metrics.syncCalls, 0, '正常 dispose 期间不误触发 syncAllReviewSessions');
  }

  // ── 3. dispose 不误删别人后来覆盖的全局值 ─────────────────────────────────
  {
    const env = loadClient();
    env.window.__DSH_WORKBENCH_DEBUG__ = true;
    const harness = applyTo(env.mod);
    const foreign = { mine: true };
    env.window.__dshWorkbenchReview = foreign;
    harness.dispose();
    eq(env.window.__dshWorkbenchReview, foreign, 'dispose 不删除别人覆盖的 __dshWorkbenchReview');
    ok(env.window.__dshWorkbenchReview.mine === true, '外部覆盖值保持原样');
    ok(!hasOwn(env.window, '__dshReviewWorkbench'), '仍指向本代对象的兼容别名被删除');
    delete env.window.__dshWorkbenchReview;
  }

  // ── 4. localStorage 开关（'1' 才启用）与 window 开关严格 === true ────────────
  {
    const env = loadClient();
    env.storage.setItem('dsh-workbench:debug', '1');
    const harness = applyTo(env.mod);
    ok(hasOwn(env.window, '__dshWorkbenchReview') && env.window.__dshReviewWorkbench === env.window.__dshWorkbenchReview,
      'localStorage 开关为 1 时设置调试全局且两别名同对象');
    harness.dispose();
    ok(!hasOwn(env.window, '__dshWorkbenchReview') && !hasOwn(env.window, '__dshReviewWorkbench'), 'localStorage 开关场景 dispose 后删除调试全局');

    const env2 = loadClient();
    env2.storage.setItem('dsh-workbench:debug', 'true');
    const harness2 = applyTo(env2.mod);
    ok(!hasOwn(env2.window, '__dshWorkbenchReview'), 'localStorage 非 "1" 不启用调试全局');
    harness2.dispose();

    const env3 = loadClient();
    env3.window.__DSH_WORKBENCH_DEBUG__ = 'true';
    const harness3 = applyTo(env3.mod);
    ok(!hasOwn(env3.window, '__dshWorkbenchReview'), 'window 调试开关严格要求 === true');
    harness3.dispose();

    // 开关读取失败（属性 getter 抛错）必须按关闭处理，不得让 apply 抛错。
    const env4 = loadClient();
    Object.defineProperty(env4.window, '__DSH_WORKBENCH_DEBUG__', {
      get() { throw new Error('denied'); },
      configurable: true,
    });
    const harness4 = applyTo(env4.mod);
    ok(!hasOwn(env4.window, '__dshWorkbenchReview'), 'window 开关读取抛错时按关闭处理');
    harness4.dispose();
  }

  // ── 5. 连续 5 次 apply→dispose：0 个残留 observer/timer/global ──────────────
  {
    const env = loadClient();
    for (let i = 0; i < 5; i += 1) {
      const harness = applyTo(env.mod);
      eq(env.observers.active.size, 1, `第 ${i + 1} 次 apply 后 active observer=1`);
      eq(env.timers.activeCount(), 1, `第 ${i + 1} 次 apply 后 active timer=1`);
      ok(!hasOwn(env.window, '__dshWorkbenchReview') && !hasOwn(env.window, '__dshReviewWorkbench'),
        `第 ${i + 1} 次 apply 默认无调试全局`);
      harness.dispose();
      eq(env.observers.active.size, 0, `第 ${i + 1} 次 dispose 后 active observer=0`);
      eq(env.timers.activeCount(), 0, `第 ${i + 1} 次 dispose 后 active timer=0`);
      ok(env.observers.created.every((observer) => observer.disconnected === true),
        `第 ${i + 1} 次 dispose 后已创建的 observer 全部断开`);
      ok(!hasOwn(env.window, '__dshWorkbenchReview') && !hasOwn(env.window, '__dshReviewWorkbench'),
        `第 ${i + 1} 次 dispose 后调试全局无残留`);
    }
    eq(env.observers.created.length, 5, '5 次 apply 共创建 5 个 observer（每次一代）');
    for (const observer of env.observers.created) observer.trigger();
    for (const timer of env.timers.all) {
      if (timer.kind === 'timeout') timer.fn();
    }
    eq(env.metrics.syncCalls, 0, '连续 5 次 apply→dispose 后所有旧回调都不触发 sync');
    eq(env.timers.activeCount(), 0, '连续卸载后强制触发旧回调仍无 active timer');
    eq(env.observers.active.size, 0, '连续卸载后仍无 active observer');
  }

  // ── 6. apply 重入（无 dispose）：旧 observer 断开，最多 1 个 active ──────────
  {
    const env = loadClient();
    const h1 = applyTo(env.mod);
    const o1 = env.observers.created[0];
    const timersAfter1 = env.timers.all.slice();
    const h2 = applyTo(env.mod);
    const o2 = env.observers.created[1];
    ok(o1.disconnected === true && !env.observers.active.has(o1), '重入时旧 observer 被 disconnect');
    eq(env.observers.active.size, 1, '重入后最多 1 个 active observer');
    eq(env.timers.activeCount(), 1, '重入后最多 1 个 active timer');
    const h3 = applyTo(env.mod);
    const o3 = env.observers.created[2];
    ok(o1.disconnected === true && o2.disconnected === true
      && !env.observers.active.has(o1) && !env.observers.active.has(o2), '连续重入时此前各代 observer 均断开');
    eq(env.observers.active.size, 1, '连续重入保持最多 1 个 active observer');
    eq(env.timers.activeCount(), 1, '连续重入保持最多 1 个 active timer');
    eq(env.observers.active.has(o3), true, 'active observer 属于最新一代');

    // 旧代 observer 回调与旧代计时器回调都不得为新代排同步或触发 sync。
    o1.trigger();
    o2.trigger();
    eq(env.timers.activeCount(), 1, '旧 observer 回调不额外排计时器');
    for (const timer of timersAfter1) {
      if (timer.kind === 'timeout') timer.fn();
    }
    eq(env.timers.activeCount(), 1, '旧计时器回调不额外排计时器');
    eq(env.metrics.syncCalls, 0, '旧代 observer/计时器回调不触发 sync');

    // 最新一代的正常路径仍工作：计时器到期会真的同步一次。
    eq(env.timers.fireActiveTimeouts(), 1, '最新一代防抖计时器正常到期');
    eq(env.metrics.syncCalls, 1, '最新一代计时器到期后 syncAllReviewSessions 正常执行一次');

    h1.dispose();
    h2.dispose();
    h3.dispose();
    eq(env.observers.active.size, 0, '重入链全部 dispose 后 active observer=0');
    eq(env.timers.activeCount(), 0, '重入链全部 dispose 后 active timer=0');
    ok(!hasOwn(env.window, '__dshWorkbenchReview') && !hasOwn(env.window, '__dshReviewWorkbench'),
      '重入链全部 dispose 后无调试全局');
    const after = env.metrics.syncCalls;
    for (const observer of env.observers.created) observer.trigger();
    for (const timer of env.timers.all) {
      if (timer.kind === 'timeout') timer.fn();
    }
    eq(env.metrics.syncCalls, after, '重入链 dispose 后旧回调不再触发 sync');
  }

  // ── 7. 重入时调试全局换代为最新对象，旧 disposer 不误删新对象 ────────────────
  {
    const env = loadClient();
    env.window.__DSH_WORKBENCH_DEBUG__ = true;
    const h1 = applyTo(env.mod);
    const d1 = env.window.__dshWorkbenchReview;
    const h2 = applyTo(env.mod);
    const d2 = env.window.__dshWorkbenchReview;
    ok(d1 && d2 && d1 !== d2, '重入创建新一代诊断对象');
    ok(env.window.__dshReviewWorkbench === d2, '重入后两个别名都指向最新诊断对象');
    h1.dispose();
    ok(env.window.__dshWorkbenchReview === d2, '旧代 disposer 不删除新代调试全局');
    h2.dispose();
    ok(!hasOwn(env.window, '__dshWorkbenchReview') && !hasOwn(env.window, '__dshReviewWorkbench'),
      '最后一代 dispose 删除调试全局');
  }

  // ── 8. body 尚未出现时的重试计时器也归 owner 管理并会被清理 ──────────────────
  {
    const env = loadClient();
    const realBody = env.document.body;
    env.document.body = null;
    const harness = applyTo(env.mod);
    eq(env.observers.created.length, 0, 'document.body 缺失时不安装 observer');
    eq(env.timers.activeCount(), 1, 'document.body 缺失时排 1 个 body 重试计时器');
    harness.dispose();
    eq(env.timers.activeCount(), 0, 'dispose 清除 body 重试计时器');
    // 强制触发已清除的重试回调也不得再安装 observer。
    for (const timer of env.timers.all) {
      if (timer.kind === 'timeout') timer.fn();
    }
    eq(env.observers.created.length, 0, '旧 body 重试回调不再安装 observer');
    eq(env.timers.activeCount(), 0, '旧 body 重试回调不再排新计时器');
    env.document.body = realBody;
  }

  // ── 9. 源码断言：正常组件 effect 清理未被回退；模块级状态清理齐全 ────────────
  {
    const theme = between(clientSource, 'function useHostTheme()', '// M6h', 'useHostTheme');
    ok(theme.includes('return () => observer.disconnect();'), 'useHostTheme 仍保留 observer.disconnect cleanup');
    const versionHook = between(clientSource, 'function useReviewVersion()', 'function cloneReviewValue', 'useReviewVersion');
    ok(versionHook.includes('reviewListeners.add(listener);') && versionHook.includes('return () => { reviewListeners.delete(listener); };'),
      'useReviewVersion 仍由组件 effect 注册/移除 listener');
    const m2State = between(clientSource, 'function useReviewM2State(sessionId)', '// 批注是共享案台的第二种视图', 'useReviewM2State');
    ok(m2State.includes('return () => {') && m2State.includes('alive = false; clearInterval(timer);'),
      'useReviewM2State 仍清理轮询计时器');
    ok(m2State.includes("window.removeEventListener('focus', onFocus);")
      && m2State.includes("window.removeEventListener('dsh-review-workbench:refresh-m2', onRefresh);"),
      'useReviewM2State 仍移除 focus/refresh 监听器');
    const poll = between(clientSource, 'React.useEffect(() => {\n        let cancelled = false;', '}, [sessionId, applyRevision]);', 'M2Body 轮询 effect');
    ok(poll.includes('return () => { cancelled = true; clearInterval(timer); };'), 'M2Body 轮询 effect 仍 clearInterval');
    const metrics = between(clientSource, "postMetrics();\n    window.addEventListener('resize', postMetrics);", "}, [reviewSrc, sessionId, artifactId]);", '评审指标 effect');
    ok(metrics.includes("window.removeEventListener('resize', postMetrics);")
      && metrics.includes('window.clearInterval(timer);'), '评审指标 effect 仍移除 resize 监听并 clearInterval');
    ok(clientSource.includes('return () => window.removeEventListener(\'message\', handler);'), '评审 message 监听仍成对移除');
    ok(clientSource.includes('return () => window.removeEventListener("message", handler);'), '案台 message 监听仍成对移除');

    const reset = between(clientSource, 'function resetReviewModuleState()', 'function disposeReviewResources(owner)', 'resetReviewModuleState');
    for (const line of [
      'pluginContext = null;',
      'writebackConfirm = null;',
      'writebackConfirmListener = null;',
      'reviewCache.clear();',
      'activeFrames.clear();',
      'reviewPendingCommands.clear();',
      'reviewActionsBySession.clear();',
      'latestInputSnapshots.clear();',
      'insertedBatchBoundaries.clear();',
      'WB_LOCAL_RECEIPTS.clear();',
      'lastInputAt = 0;',
      'reviewVersion = 0;',
    ]) {
      ok(reset.includes(line), 'dispose 清理模块级状态：' + line);
    }
    ok(!reset.includes('reviewListeners.clear()'), 'dispose 不整包清空仍被组件 effect 持有的 reviewListeners');
    ok(!clientSource.includes('if (observerRetry < 40) { observerRetry += 1; setTimeout(ensureReviewChatObserver, 250); }'),
      '旧的不可清理 body 重试计时器写法已移除');
    ok(clientSource.includes('function isReviewDebugEnabled()')
      && clientSource.includes("window.__DSH_WORKBENCH_DEBUG__ === true")
      && clientSource.includes("localStorage.getItem('dsh-workbench:debug') === '1'"),
      '调试开关为显式 window/localStorage 两者且安全读取');

    // 写回确认条出现时，ReviewWorkbenchView 根容器为纵向 flex（overflow:hidden），
    // iframe 必须可伸缩、可收缩到剩余高度；height:'100%' 会连同确认条一起超出并被裁切。
    const frameStyle = between(clientSource, 'const frameStyle =', 'const confirmSummary =', 'ReviewWorkbenchView frameStyle');
    ok(frameStyle.includes("flex: '1 1 0%'") && frameStyle.includes("height: 'auto'") && frameStyle.includes('minHeight: 0'),
      'iframe 样式改为可伸缩子项：flex 1 1 0% + height auto + minHeight 0');
    ok(!/height:\s*['"]100%['"]/.test(frameStyle), 'iframe 样式不再写死 height:100%');
    const reviewRoot = between(clientSource, "'data-dsh-review-tab': 'true'", "writebackConfirm ? h('div'", 'ReviewWorkbenchView root');
    ok(reviewRoot.includes("flexDirection: 'column'") && reviewRoot.includes("overflow: 'hidden'"),
      'ReviewWorkbenchView 根容器仍为纵向 flex 且裁剪溢出');
    const emptyStyle = between(clientSource, "h('div', { 'data-dsh-review-empty': 'true'", "artifact ? '正在等待成果服务就绪…'", 'ReviewWorkbenchView 空态');
    ok(emptyStyle.includes("flex: '1 1 0%'") && emptyStyle.includes("height: 'auto'") && emptyStyle.includes('minHeight: 0'),
      '无成果空态同样可伸缩，确认条出现时不会被 height:100% 撑出容器');
  }

  console.log(`\n✅ R1-4 客户端资源回收与调试全局清理验证通过（${passed} 项）`);
} catch (error) {
  console.error(error && error.stack ? error.stack : error);
  console.error(`\n❌ R1-4 验证失败（已通过 ${passed} 项）`);
  process.exitCode = 1;
}
