// R2a 离线行为验证：共享状态轮询器（client-m2.js 的模块级 WBStatePoller）。
// 不启动 DSH、不联网：用 vm 载入真实 client-m2.js，注入可控的时钟 / fetch / document / window，
// 断言可见性、单飞、trailing、事件触发、会话切换、释放后零残留与 auto-open 共享读取。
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

function createClock() {
  let now = 0;
  let nextId = 1;
  const tasks = new Map();
  const all = [];
  function schedule(kind, fn, delay) {
    const task = { id: nextId++, kind, fn, ms: Number(delay) || 0, next: now + (Number(delay) || 0), cleared: false };
    tasks.set(task.id, task);
    all.push(task);
    return task.id;
  }
  function cancel(id) {
    const task = tasks.get(id);
    if (task) { task.cleared = true; tasks.delete(id); }
  }
  function advance(ms) {
    const target = now + ms;
    for (;;) {
      let due = null;
      for (const task of tasks.values()) {
        if (task.next <= target && (!due || task.next < due.next || (task.next === due.next && task.id < due.id))) due = task;
      }
      if (!due) break;
      now = due.next;
      if (due.kind === 'interval') due.next = now + Math.max(1, due.ms);
      else tasks.delete(due.id);
      due.fn();
    }
    now = target;
  }
  return {
    get now() { return now; },
    setInterval(fn, ms) { return schedule('interval', fn, ms); },
    clearInterval: cancel,
    setTimeout(fn, ms) { return schedule('timeout', fn, ms); },
    clearTimeout: cancel,
    advance,
    activeCount() { return tasks.size; },
    all,
  };
}

function createObservers() {
  const created = [];
  const active = new Set();
  function FakeMutationObserver(callback) {
    this.callback = callback;
    this.disconnected = false;
    created.push(this);
  }
  FakeMutationObserver.prototype.observe = function observe() { active.add(this); };
  FakeMutationObserver.prototype.disconnect = function disconnect() { this.disconnected = true; active.delete(this); };
  FakeMutationObserver.prototype.takeRecords = function takeRecords() { return []; };
  return { FakeMutationObserver, created, active };
}

function createFetch(clock) {
  const calls = [];
  const makeResponse = (spec) => {
    const status = spec.status === undefined ? 200 : spec.status;
    const body = spec.body === undefined ? { ok: true } : spec.body;
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  function fetchImpl(url, options = {}) {
    const method = String(options.method || 'GET').toUpperCase();
    const call = { url: String(url), options, method, at: clock.now, settled: false, signal: options.signal || null };
    calls.push(call);
    if (method !== 'GET') {
      call.settled = true;
      return Promise.resolve(makeResponse({ status: 200, body: { ok: true } }));
    }
    return new Promise((resolve, reject) => {
      call.resolve = (spec) => {
        if (call.settled) return;
        call.settled = true;
        resolve(makeResponse(spec || {}));
      };
      call.reject = (error) => {
        if (call.settled) return;
        call.settled = true;
        reject(error);
      };
      if (call.signal) {
        call.signal.addEventListener('abort', () => {
          call.aborted = true;
          call.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        });
      }
    });
  }
  return {
    fetch: fetchImpl,
    calls,
    stateCalls() { return calls.filter((call) => call.url.includes('/api/dsh-workbench/m2/state')); },
    posts() { return calls.filter((call) => call.method !== 'GET'); },
  };
}

function loadClient() {
  const clock = createClock();
  const observers = createObservers();
  const storage = createStorage();
  const fetchRecorder = createFetch(clock);
  const moduleDef = { value: null };
  const windowListeners = new Map();
  const documentListeners = new Map();
  const add = (map, type, fn) => { if (!map.has(type)) map.set(type, new Set()); map.get(type).add(fn); };
  const remove = (map, type, fn) => { const set = map.get(type); if (set) set.delete(fn); };
  const count = (map) => { let n = 0; for (const set of map.values()) n += set.size; return n; };
  const body = { nodeType: 1, tagName: 'BODY' };
  const document = {
    body,
    activeElement: null,
    visibilityState: 'visible',
    hidden: false,
    addEventListener(type, fn) { add(documentListeners, type, fn); },
    removeEventListener(type, fn) { remove(documentListeners, type, fn); },
    querySelectorAll() { return []; },
    querySelector() { return null; },
  };
  const window = {
    __ModuleLoader__: { load(def) { moduleDef.value = def; } },
    addEventListener(type, fn) { add(windowListeners, type, fn); },
    removeEventListener(type, fn) { remove(windowListeners, type, fn); },
    dispatchEvent(event) {
      const set = windowListeners.get(event.type);
      if (set) for (const fn of [...set]) fn(event);
      return true;
    },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
    innerWidth: 1200,
    innerHeight: 800,
  };
  class FakeCustomEvent {
    constructor(type, init) { this.type = type; this.detail = init && init.detail; }
  }
  const sandbox = {
    window,
    document,
    MutationObserver: observers.FakeMutationObserver,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
    localStorage: storage,
    console,
    URL,
    Date,
    CustomEvent: FakeCustomEvent,
    AbortController,
    fetch: fetchRecorder.fetch,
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
  return {
    mod, window, document, body, clock, observers, storage, fetchRecorder,
    windowListeners, documentListeners,
    windowListenerCount() { return count(windowListeners); },
    documentListenerCount() { return count(documentListeners); },
    dispatchWindow(type, detail) {
      const event = new FakeCustomEvent(type, { detail });
      return window.dispatchEvent(event);
    },
    setVisibility(hidden) {
      document.visibilityState = hidden ? 'hidden' : 'visible';
      document.hidden = hidden;
      const set = documentListeners.get('visibilitychange');
      if (set) for (const fn of [...set]) fn({ type: 'visibilitychange' });
    },
  };
}

function applyTo(mod, sidebarRight) {
  const cleanups = [];
  const ctx = {
    sidebarRightTabs: { register() { return () => {}; } },
    slots: {
      inject(_name, fn) { return fn(); },
      register() { return () => {}; },
    },
    sidebarRight: sidebarRight || null,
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

const flush = async () => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};
const stateOf = (seq, extra) => ({ artifact: { id: 'a1', revision: 'r1' }, artifactUrl: '/w/a.html', contentUrl: null, currentId: 'a1', seq, ...extra });
const answer = (call, state, status) => call.resolve({ status: status === undefined ? 200 : status, body: { ok: true, state } });

try {
  // ── 1. 可见 700ms 节奏、立即首刷、最后一个订阅者释放后清零 ─────────────────
  {
    const env = loadClient();
    const api = env.mod.__workbenchM2;
    const hub = api.stateHub;
    eq(hub.POLL_MS, 700, '共享轮询器固定周期 700ms');
    eq(api.POLL_MS, 700, '导出常量同步为 700ms');
    const seen = [];
    const release = hub.subscribe('s1', (result) => seen.push(result));
    const stateCalls = env.fetchRecorder.stateCalls();
    eq(stateCalls.length, 1, '订阅后立即发起一次状态请求');
    let stats = api.pollStats();
    eq(stats.activeSessions, 1, '可见订阅创建 1 个活跃会话');
    eq(stats.subscribers, 1, '可见订阅登记 1 个订阅者');
    eq(stats.timers, 1, '可见订阅恰有 1 个会话 interval');
    eq(stats.inFlight, 1, '首个请求在途');
    eq(stats.listeners, 4, '全局监听器仅在活跃时绑定（visibilitychange/focus/两个 refresh）');
    eq(env.windowListenerCount(), 3, 'window 上有 3 个轮询器监听');
    eq(env.documentListenerCount(), 1, 'document 上有 1 个 visibilitychange 监听');
    ok(!Object.prototype.hasOwnProperty.call(env.window, 'pollStats')
      && !Object.prototype.hasOwnProperty.call(env.window, 'stateHub')
      && !Object.prototype.hasOwnProperty.call(env.window, '__workbenchM2'), '轮询器不新增 window 全局');

    env.clock.advance(699);
    eq(env.fetchRecorder.stateCalls().length, 1, '699ms 尚未到第二个周期');
    answer(stateCalls[0], stateOf(1));
    await flush();
    eq(seen.length, 1, '成功响应分发给订阅者');
    eq(seen[0].ok, true, '成功结果 ok=true');
    eq(seen[0].sessionId, 's1', '结果携带 sessionId');
    eq(seen[0].state.artifact.id, 'a1', '结果携带 state');
    eq(api.pollStats().inFlight, 0, '响应后回到无在途');

    env.clock.advance(1);
    eq(env.fetchRecorder.stateCalls().length, 2, '到 700ms 触发下一次轮询');
    answer(env.fetchRecorder.stateCalls()[1], stateOf(2));
    await flush();
    eq(seen.length, 2, '第二个结果送达');
    env.clock.advance(699);
    eq(env.fetchRecorder.stateCalls().length, 2, '第二轮 699ms 边界仍不刷新');
    env.clock.advance(1);
    eq(env.fetchRecorder.stateCalls().length, 3, '第二轮 700ms 边界刷新');
    const pending = env.fetchRecorder.stateCalls()[2];
    release();
    eq(pending.signal.aborted, true, '释放时在途请求被 abort');
    stats = api.pollStats();
    eq(stats.activeSessions, 0, '释放后无活跃会话');
    eq(stats.subscribers, 0, '释放后无订阅者');
    eq(stats.timers, 0, '释放后无 interval');
    eq(stats.listeners, 0, '释放后全局监听器全部解绑');
    eq(stats.inFlight, 0, '释放后无在途');
    eq(env.windowListenerCount(), 0, 'window 监听器清零');
    eq(env.documentListenerCount(), 0, 'document 监听器清零');
    await flush();
    eq(seen.length, 2, '已释放订阅者收不到在途结果');
    env.clock.advance(5000);
    eq(env.fetchRecorder.stateCalls().length, 3, '释放后时钟推进不再发请求');
    release();
    eq(api.pollStats().timers, 0, '重复 release 幂等且不破坏统计');
  }

  // ── 2. 隐藏时不发请求、不持 timer；在途 abort 不算错误；恢复可见立即刷新 ──
  {
    const env = loadClient();
    const api = env.mod.__workbenchM2;
    const hub = api.stateHub;
    const seen = [];
    env.setVisibility(true);
    const release = hub.subscribe('s1', (result) => seen.push(result));
    eq(env.fetchRecorder.stateCalls().length, 0, '隐藏状态订阅不发请求');
    let stats = api.pollStats();
    eq(stats.hidden, true, '统计反映 hidden');
    eq(stats.timers, 0, '隐藏时不创建 interval');
    eq(stats.inFlight, 0, '隐藏时无在途');
    eq(stats.activeSessions, 1, '隐藏时仍保留订阅登记');
    eq(stats.listeners, 4, '隐藏期间保留监听器以便恢复');
    env.clock.advance(5000);
    eq(env.fetchRecorder.stateCalls().length, 0, '隐藏期间时钟推进不发请求');

    env.setVisibility(false);
    eq(env.fetchRecorder.stateCalls().length, 1, '恢复可见立即刷新');
    stats = api.pollStats();
    eq(stats.timers, 1, '恢复可见后重建会话 interval');
    answer(env.fetchRecorder.stateCalls()[0], stateOf(10));
    await flush();
    eq(seen.length, 1, '恢复后的结果送达');
    env.clock.advance(699);
    eq(env.fetchRecorder.stateCalls().length, 1, '恢复后仍守 700ms 边界');
    env.clock.advance(1);
    eq(env.fetchRecorder.stateCalls().length, 2, '恢复后到点刷新');
    answer(env.fetchRecorder.stateCalls()[1], stateOf(11));
    await flush();
    eq(seen.length, 2, '恢复后的第二轮结果送达');

    // 在途时隐藏：abort、不计错误、不发新请求。
    env.clock.advance(700);
    const inFlight = env.fetchRecorder.stateCalls()[2];
    eq(inFlight.signal.aborted, false, '隐藏前请求未中止');
    env.setVisibility(true);
    eq(inFlight.signal.aborted, true, '隐藏时中止在途请求');
    stats = api.pollStats();
    eq(stats.timers, 0, '隐藏时清掉 interval');
    eq(stats.inFlight, 0, '隐藏时在途计数归零');
    eq(stats.trailing, 0, '隐藏时丢弃 trailing 标记');
    await flush();
    eq(seen.length, 2, '被 abort 的请求不回调');
    env.clock.advance(5000);
    eq(env.fetchRecorder.stateCalls().length, 3, '隐藏期间不再发请求');

    env.setVisibility(false);
    eq(env.fetchRecorder.stateCalls().length, 4, '再次恢复可见立即补一次请求');
    answer(env.fetchRecorder.stateCalls()[3], stateOf(12));
    await flush();
    eq(seen.length, 3, '恢复后的结果送达');
    release();
    eq(api.pollStats().listeners, 0, '释放后监听器清零');
    eq(api.pollStats().timers, 0, '释放后 interval 清零');
  }

  // ── 3. 多订阅者共享同一在途请求；refresh 期间只记一次 trailing ─────────────
  {
    const env = loadClient();
    const api = env.mod.__workbenchM2;
    const hub = api.stateHub;
    const seenA = [];
    const seenB = [];
    const releaseA = hub.subscribe('s1', (result) => seenA.push(result));
    const releaseB = hub.subscribe('s1', (result) => seenB.push(result));
    eq(env.fetchRecorder.stateCalls().length, 1, '第二个订阅者复用同一在途请求（不重复 fetch）');
    let stats = api.pollStats();
    eq(stats.subscribers, 2, '两个订阅者登记在同一会话');
    eq(stats.timers, 1, '同一会话仅 1 个 interval');
    eq(stats.inFlight, 1, '同一会话仅 1 个在途');

    hub.refresh('s1');
    hub.refresh('s1');
    hub.refreshAll();
    stats = api.pollStats();
    eq(env.fetchRecorder.stateCalls().length, 1, '在途期间的多次 refresh 不发起并发请求');
    eq(stats.trailing, 1, '在途期间的多次 refresh 只记一次 trailing');
    answer(env.fetchRecorder.stateCalls()[0], stateOf(20));
    await flush();
    eq(seenA.length, 1, '两个订阅者都收到首个结果 A');
    eq(seenB.length, 1, '两个订阅者都收到首个结果 B');
    eq(seenA[0].state.seq, 20, 'A 收到正确状态');
    eq(seenB[0].state.seq, 20, 'B 收到正确状态');
    eq(env.fetchRecorder.stateCalls().length, 2, 'trailing 在首个响应后立即补一次请求');
    stats = api.pollStats();
    eq(stats.trailing, 0, '补请求后 trailing 清零');
    eq(stats.inFlight, 1, '补请求在途');
    answer(env.fetchRecorder.stateCalls()[1], stateOf(21));
    await flush();
    eq(seenA.length, 2, 'trailing 结果送达 A');
    eq(seenB.length, 2, 'trailing 结果送达 B');
    eq(env.fetchRecorder.stateCalls().length, 2, 'trailing 补一次后不继续补');

    releaseA();
    stats = api.pollStats();
    eq(stats.subscribers, 1, '释放 A 后仅剩 B');
    eq(stats.timers, 1, '仍有订阅者时 interval 保留');
    eq(stats.activeSessions, 1, '仍有订阅者时会话保留');
    env.clock.advance(700);
    eq(env.fetchRecorder.stateCalls().length, 3, '剩余订阅者继续按 700ms 轮询');
    answer(env.fetchRecorder.stateCalls()[2], stateOf(22));
    await flush();
    eq(seenA.length, 2, '已释放的 A 不再收到结果');
    eq(seenB.length, 3, 'B 收到后续结果');
    releaseB();
    stats = api.pollStats();
    eq(stats.activeSessions, 0, '最后一个订阅者释放后会话删除');
    eq(stats.timers, 0, '最后一个订阅者释放后 interval 清零');
    eq(stats.listeners, 0, '最后一个订阅者释放后监听器清零');
  }

  // ── 4. 事件触发立即刷新：refresh-m2 / refresh / focus；在途期间事件只 trailing 一次 ──
  {
    const env = loadClient();
    const api = env.mod.__workbenchM2;
    const hub = api.stateHub;
    const seen = [];
    const release = hub.subscribe('s1', (result) => seen.push(result));
    answer(env.fetchRecorder.stateCalls()[0], stateOf(30));
    await flush();
    const baseline = env.fetchRecorder.stateCalls().length;
    env.dispatchWindow('dsh-workbench:refresh');
    eq(env.fetchRecorder.stateCalls().length, baseline + 1, 'dsh-workbench:refresh 立即触发刷新');
    answer(env.fetchRecorder.stateCalls()[baseline], stateOf(31));
    await flush();
    eq(seen.length, 2, 'refresh 结果送达');
    env.dispatchWindow('dsh-review-workbench:refresh-m2');
    eq(env.fetchRecorder.stateCalls().length, baseline + 2, '旧 refresh-m2 事件也被共享轮询器接住');
    answer(env.fetchRecorder.stateCalls()[baseline + 1], stateOf(32));
    await flush();
    eq(seen.length, 3, 'refresh-m2 结果送达');
    env.dispatchWindow('focus');
    eq(env.fetchRecorder.stateCalls().length, baseline + 3, 'focus 立即触发刷新');
    answer(env.fetchRecorder.stateCalls()[baseline + 2], stateOf(33));
    await flush();
    eq(seen.length, 4, 'focus 结果送达');

    env.dispatchWindow('dsh-workbench:refresh');
    env.dispatchWindow('dsh-workbench:refresh');
    env.dispatchWindow('focus');
    let stats = api.pollStats();
    eq(env.fetchRecorder.stateCalls().length, baseline + 4, '事件在途期间不并发 fetch');
    eq(stats.trailing, 1, '事件在途期间只记一次 trailing');
    answer(env.fetchRecorder.stateCalls()[baseline + 3], stateOf(34));
    await flush();
    eq(env.fetchRecorder.stateCalls().length, baseline + 5, '事件 trailing 在响应后补一次');
    eq(seen.length, 5, '事件 trailing 结果送达一次');
    answer(env.fetchRecorder.stateCalls()[baseline + 4], stateOf(35));
    await flush();
    eq(seen.length, 6, '补请求结果再送达一次');
    eq(env.fetchRecorder.stateCalls().length, baseline + 5, '没有多补请求');
    release();
    eq(api.pollStats().listeners, 0, '事件测试释放后监听器清零');
  }

  // ── 5. 隐藏期间的 refresh 事件不触发请求 ─────────────────────────────────
  {
    const env = loadClient();
    const api = env.mod.__workbenchM2;
    const hub = api.stateHub;
    const release = hub.subscribe('s1', () => {});
    answer(env.fetchRecorder.stateCalls()[0], stateOf(40));
    await flush();
    env.setVisibility(true);
    const before = env.fetchRecorder.stateCalls().length;
    env.dispatchWindow('dsh-workbench:refresh');
    env.dispatchWindow('focus');
    hub.refresh('s1');
    eq(env.fetchRecorder.stateCalls().length, before, '隐藏期间 refresh/focus/refresh() 均不发请求');
    env.setVisibility(false);
    eq(env.fetchRecorder.stateCalls().length, before + 1, '恢复可见时才补一次请求');
    answer(env.fetchRecorder.stateCalls()[before], stateOf(41));
    await flush();
    release();
  }

  // ── 6. 错误结果仍交给读者：HTTP 失败与网络失败区分 networkError ─────────────
  {
    const env = loadClient();
    const api = env.mod.__workbenchM2;
    const hub = api.stateHub;
    const seen = [];
    const release = hub.subscribe('s1', (result) => seen.push(result));
    env.fetchRecorder.stateCalls()[0].resolve({ status: 503, body: { ok: false, error: 'upstream down' } });
    await flush();
    eq(seen.length, 1, 'HTTP 失败仍分发一次结果');
    eq(seen[0].ok, false, 'HTTP 失败 ok=false');
    eq(seen[0].status, 503, 'HTTP 失败携带 status');
    eq(seen[0].error, 'upstream down', 'HTTP 失败携带后端 error');
    eq(seen[0].networkError, undefined, 'HTTP 失败不归类为网络错误');
    env.clock.advance(700);
    env.fetchRecorder.stateCalls()[1].reject(new Error('offline'));
    await flush();
    eq(seen.length, 2, '网络失败仍分发一次结果');
    eq(seen[1].ok, false, '网络失败 ok=false');
    eq(seen[1].networkError instanceof Error, true, '网络失败携带 networkError');
    eq(seen[1].status, undefined, '网络失败无 HTTP status');
    release();
  }

  // ── 7. openDocumentInWorkbench 成功后立即触发共享刷新 ──────────────────────
  {
    const env = loadClient();
    const api = env.mod.__workbenchM2;
    const hub = api.stateHub;
    const seen = [];
    const release = hub.subscribe('s2', (result) => seen.push(result));
    answer(env.fetchRecorder.stateCalls()[0], stateOf(50));
    await flush();
    const before = env.fetchRecorder.stateCalls().length;
    let opened = 0;
    let closed = 0;
    const data = await api.openDocumentInWorkbench({
      sessionId: 's2', path: '/w/notes.html',
      openTab: async () => { opened += 1; },
      closeTab: async () => { closed += 1; },
      request: async () => ({ ok: true }),
    });
    eq(data.ok, true, '登记成功返回');
    eq(opened, 1, '登记成功后打开案台页签');
    eq(closed, 1, '替换后关闭旧预览');
    eq(env.fetchRecorder.stateCalls().length, before + 1, '登记成功立即触发一次共享状态刷新');
    eq(api.pollStats().inFlight, 1, '共享刷新已发出且在途');
    answer(env.fetchRecorder.stateCalls()[before], stateOf(51));
    await flush();
    eq(seen.length, 2, '登记成功后的立即刷新结果送达订阅者');
    eq(seen[1].state.seq, 51, '立即刷新拿到新状态');

    // 失败登记不触发刷新。
    const beforeFail = env.fetchRecorder.stateCalls().length;
    let failed = false;
    try {
      await api.openDocumentInWorkbench({
        sessionId: 's2', path: '/w/notes.html',
        openTab: async () => {}, closeTab: async () => {},
        request: async () => ({ ok: false }),
      });
    } catch { failed = true; }
    eq(failed, true, '登记失败按约定报错');
    eq(env.fetchRecorder.stateCalls().length, beforeFail, '登记失败不触发状态刷新');
    release();
  }

  // ── 8. apply 的 auto-open 复用共享轮询：700ms 单请求、会话切换迁移、dispose 清零 ──
  {
    const env = loadClient();
    const api = env.mod.__workbenchM2;
    const opened = [];
    let currentSession = 's-auto';
    const sb = {
      mounted: { getSnapshot() { return currentSession; } },
      openTab(kind) { opened.push(kind); },
    };
    const harness = applyTo(env.mod, sb);
    eq(env.fetchRecorder.stateCalls().length, 1, 'auto-open 通过共享 hub 立即读一次状态');
    let stats = api.pollStats();
    eq(stats.dynamicSubscribers, 1, 'auto-open 注册为动态当前会话订阅');
    eq(stats.activeSessions, 1, '动态订阅解析出当前会话');
    eq(stats.subscribers, 1, '当前会话获得 1 个订阅者');
    eq(stats.sessionTimers, 1, '当前会话有 1 个 interval');
    eq(stats.resolverTimer, true, '动态会话解析定时器存在');
    eq(stats.timers, 2, 'auto-open 总计 2 个 interval（解析器 + 当前会话）');
    eq(stats.listeners, 4, 'auto-open 绑定 4 个全局监听');
    eq(stats.inFlight, 1, 'auto-open 首请求在途');
    ok(!Object.prototype.hasOwnProperty.call(env.window, '__dshWorkbenchReview')
      && !Object.prototype.hasOwnProperty.call(env.window, '__dshReviewWorkbench'), 'apply 后不暴露调试全局');

    answer(env.fetchRecorder.stateCalls()[0], stateOf(60, { openSeq: 0, ackedOpenSeq: 0 }));
    await flush();
    eq(opened.length, 0, 'openSeq 不大于 ackedOpenSeq 不自动开页签');

    env.clock.advance(699);
    eq(env.fetchRecorder.stateCalls().length, 1, 'auto-open 699ms 不额外刷新');
    env.clock.advance(1);
    eq(env.fetchRecorder.stateCalls().length, 2, 'auto-open 700ms 恰有 1 次共享刷新（非旧的 1000ms 独立轮询）');
    answer(env.fetchRecorder.stateCalls()[1], stateOf(61, { openSeq: 2, ackedOpenSeq: 0 }));
    await flush();
    eq(opened.length, 1, 'openSeq > ackedOpenSeq 时自动打开案台页签');
    eq(opened[0], 'workbench', '自动打开共享案台页签');
    const ack = env.fetchRecorder.calls.find((call) => call.method === 'POST' && call.url.includes('/open/ack'));
    ok(ack !== undefined, '自动打开后回报 ack');
    eq(JSON.parse(ack.options.body).sessionId, 's-auto', 'ack 指向当前会话');
    eq(JSON.parse(ack.options.body).seq, 2, 'ack 携带 openSeq');

    env.clock.advance(700);
    eq(env.fetchRecorder.stateCalls().length, 3, 'auto-open 下一周期仍只 1 次状态请求');
    answer(env.fetchRecorder.stateCalls()[2], stateOf(62, { openSeq: 2, ackedOpenSeq: 2 }));
    await flush();
    eq(opened.length, 1, '已确认的 openSeq 不重复打开页签');

    // 会话切换：由动态解析器迁移订阅，旧会话无订阅即释放。
    const oldSessionCalls = env.fetchRecorder.stateCalls().filter((call) => call.url.includes('session=s-auto')).length;
    currentSession = 's-next';
    env.clock.advance(700);
    const stateCallsAfterSwitch = env.fetchRecorder.stateCalls();
    eq(stateCallsAfterSwitch.length, 4, '会话切换后的下一个周期请求新会话');
    ok(stateCallsAfterSwitch[3].url.includes('session=s-next'), '请求指向新的当前会话');
    stats = api.pollStats();
    eq(stats.activeSessions, 1, '切换后仅保留新会话条目');
    eq(stats.subscribers, 1, '切换后订阅者迁移到新会话');
    eq(stats.sessionTimers, 1, '切换后旧会话 interval 释放、新会话 interval 建立');
    eq(stats.timers, 2, '解析器 + 新会话 interval 共 2 个');
    answer(stateCallsAfterSwitch[3], stateOf(63, { openSeq: 3, ackedOpenSeq: 2 }));
    await flush();
    eq(opened.length, 2, '新会话的 openSeq 触发自动打开');
    const ack2 = env.fetchRecorder.calls.filter((call) => call.method === 'POST' && call.url.includes('/open/ack')).pop();
    eq(JSON.parse(ack2.options.body).sessionId, 's-next', '新会话 ack 指向新会话');
    env.clock.advance(1400);
    const sAutoCallsAfter = env.fetchRecorder.stateCalls().filter((call) => call.url.includes('session=s-auto')).length;
    eq(sAutoCallsAfter, oldSessionCalls, '迁移后不再请求旧会话');

    // dispose：一个待决请求被 abort；所有 timer/listener/observer 归零；强制推进时钟无请求。
    const pendingBeforeDispose = env.fetchRecorder.stateCalls()[env.fetchRecorder.stateCalls().length - 1];
    const seenAfterDispose = [];
    // 用已释放订阅的对照：动态订阅的回调由 auto-open 内部持有，这里用 opened 计数观察不再动作。
    harness.dispose();
    eq(pendingBeforeDispose.signal.aborted, true, 'dispose 中止在途请求');
    stats = api.pollStats();
    eq(stats.timers, 0, 'dispose 后共享轮询 interval 归零');
    eq(stats.listeners, 0, 'dispose 后全局监听归零');
    eq(stats.activeSessions, 0, 'dispose 后无会话条目');
    eq(stats.subscribers, 0, 'dispose 后无订阅者');
    eq(stats.dynamicSubscribers, 0, 'dispose 后无动态订阅');
    eq(stats.inFlight, 0, 'dispose 后无在途');
    eq(env.observers.active.size, 0, 'dispose 后聊观察器断开');
    eq(env.clock.activeCount(), 0, 'dispose 后宿主计时器（含 DOM 防抖）全部清零');
    const opensBefore = opened.length;
    const stateBefore = env.fetchRecorder.stateCalls().length;
    env.clock.advance(5000);
    await flush();
    eq(env.fetchRecorder.stateCalls().length, stateBefore, 'dispose 后时钟推进不再发起状态请求');
    eq(opened.length, opensBefore, 'dispose 后不再自动打开页签');
    eq(seenAfterDispose.length, 0, '对照数组为空（无残留回调观察点）');
  }

  // ── 9. subscribeCurrent 独立验证：空会话 → 有会话 → 空会话；隐藏初始不轮询 ──
  {
    const env = loadClient();
    const api = env.mod.__workbenchM2;
    const hub = api.stateHub;
    const seen = [];
    let current = '';
    const release = hub.subscribeCurrent(() => current, (result) => seen.push(result));
    let stats = api.pollStats();
    eq(stats.dynamicSubscribers, 1, '动态订阅登记 1 个');
    eq(stats.resolverTimer, true, '动态解析定时器立即建立');
    eq(stats.timers, 1, '空当前会话仅 1 个解析器 timer');
    eq(stats.subscribers, 0, '空当前会话不计会话订阅者');
    eq(env.fetchRecorder.stateCalls().length, 0, '空当前会话不发请求');
    env.clock.advance(1400);
    eq(env.fetchRecorder.stateCalls().length, 0, '空当前会话推进时钟不发请求');

    current = 's9';
    env.clock.advance(699);
    eq(env.fetchRecorder.stateCalls().length, 0, '解析器按 700ms 周期工作（699ms 尚未解析）');
    env.clock.advance(1);
    eq(env.fetchRecorder.stateCalls().length, 1, '解析到当前会话后立即发状态请求');
    stats = api.pollStats();
    eq(stats.activeSessions, 1, '当前会话挂上条目');
    eq(stats.subscribers, 1, '当前会话有 1 个动态订阅者');
    eq(stats.sessionTimers, 1, '当前会话 interval 建立');
    eq(stats.timers, 2, '解析器 + 当前会话 timer 共 2 个');
    answer(env.fetchRecorder.stateCalls()[0], stateOf(70));
    await flush();
    eq(seen.length, 1, '动态订阅者收到状态');
    env.clock.advance(700);
    eq(env.fetchRecorder.stateCalls().length, 2, '当前会话按 700ms 继续共享轮询');
    answer(env.fetchRecorder.stateCalls()[1], stateOf(71));
    await flush();
    eq(seen.length, 2, '动态订阅者持续收到状态');

    current = '';
    env.clock.advance(700);
    stats = api.pollStats();
    eq(stats.activeSessions, 0, '当前会话清空后旧条目释放');
    eq(stats.subscribers, 0, '当前会话清空后无会话订阅者');
    eq(stats.sessionTimers, 0, '当前会话清空后旧 interval 清理');
    eq(stats.timers, 1, '仅保留解析器 timer');
    eq(stats.inFlight, 0, '旧会话无在途');
    const afterEmpty = env.fetchRecorder.stateCalls().length;
    env.clock.advance(3000);
    eq(env.fetchRecorder.stateCalls().length, afterEmpty, '当前会话为空期间不请求旧会话');
    release();
    stats = api.pollStats();
    eq(stats.timers, 0, '动态订阅释放后解析器 timer 清零');
    eq(stats.listeners, 0, '动态订阅释放后监听器清零');
    eq(stats.dynamicSubscribers, 0, '动态订阅释放后登记清零');
  }

  // ── 10. 初始隐藏的动态订阅：零 timer/零请求，恢复可见后立即挂接并刷新 ──────
  {
    const env = loadClient();
    const api = env.mod.__workbenchM2;
    const hub = api.stateHub;
    const seen = [];
    env.setVisibility(true);
    let current = 's-hidden';
    const release = hub.subscribeCurrent(() => current, (result) => seen.push(result));
    let stats = api.pollStats();
    eq(stats.hidden, true, '初始隐藏');
    eq(stats.dynamicSubscribers, 1, '隐藏时仍登记动态订阅');
    eq(stats.timers, 0, '隐藏时不建立任何 interval（含解析器）');
    eq(stats.listeners, 4, '隐藏时保留监听器用于恢复');
    eq(stats.activeSessions, 1, '隐藏时当前会话的订阅条目仍登记');
    eq(stats.subscribers, 1, '隐藏时当前会话订阅者仍登记');
    eq(stats.inFlight, 0, '隐藏时无在途');
    env.clock.advance(5000);
    eq(env.fetchRecorder.stateCalls().length, 0, '隐藏期间不发请求');

    current = 's-hidden-2';
    env.clock.advance(5000);
    eq(env.fetchRecorder.stateCalls().length, 0, '隐藏期间会话变化也不发请求');
    env.setVisibility(false);
    eq(env.fetchRecorder.stateCalls().length, 1, '恢复可见立即按最新当前会话刷新');
    ok(env.fetchRecorder.stateCalls()[0].url.includes('session=s-hidden-2'), '恢复可见后读取最新当前会话');
    stats = api.pollStats();
    eq(stats.timers, 2, '恢复可见后解析器 + 当前会话 timer 建立');
    eq(stats.activeSessions, 1, '恢复后仅保留最新会话');
    answer(env.fetchRecorder.stateCalls()[0], stateOf(80));
    await flush();
    eq(seen.length, 1, '恢复可见后的结果送达动态订阅者');
    release();
    stats = api.pollStats();
    eq(stats.timers, 0, '释放后 timer 清零');
    eq(stats.listeners, 0, '释放后监听器清零');
    eq(stats.activeSessions, 0, '释放后会话清零');
  }

  // ── 11. 释放后旧 session 的响应/错误都不得回调旧读者 ───────────────────────
  {
    const env = loadClient();
    const api = env.mod.__workbenchM2;
    const hub = api.stateHub;
    const seen = [];
    const release = hub.subscribe('s-old', (result) => seen.push(result));
    const first = env.fetchRecorder.stateCalls()[0];
    release();
    await flush();
    eq(seen.length, 0, '释放后未决请求不回调');
    eq(first.settled, true, '释放时未决请求被 abort 结算');

    const release2 = hub.subscribe('s-old', (result) => seen.push(result));
    env.fetchRecorder.stateCalls()[1].reject(new Error('late error'));
    await flush();
    eq(seen.length, 1, '新的订阅正常收到网络错误结果');
    eq(seen[0].ok, false, '网络错误结果 ok=false');
    release2();
    eq(api.pollStats().listeners, 0, '回归结束后监听器清零');
    eq(api.pollStats().timers, 0, '回归结束后 timer 清零');
  }

  console.log('✅ verify-r2a-poll：' + passed + ' 项断言全部通过');
} catch (error) {
  console.error('verify-r2a-poll 失败：' + (error && error.message ? error.message : String(error)));
  process.exit(1);
}
