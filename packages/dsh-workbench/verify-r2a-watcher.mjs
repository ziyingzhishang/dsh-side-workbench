#!/usr/bin/env node
// 共享案台 R2a 共享 watcher Hub 验收：fake watchImpl 计数 + 一次真实 fs.watch 冒烟。
// 不启动 DSH、不调用模型、不需要 Chrome。独立运行：node verify-r2a-watcher.mjs
// 真实 fs.watch 冒烟可用 R2A_SKIP_REAL_WATCH=1 跳过（仅用于平台不支持递归 watch 的环境）。

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  M2WatchHub, DEFAULT_ALLOW_EXTENSIONS, DEFAULT_DEBOUNCE_MS, DEFAULT_MAX_WATCHERS,
  IGNORED_DIRS, IGNORED_FILES,
} from './lib/m2-watch-hub.js';

let passed = 0;
const ok = (cond, label, detail) => {
  if (!cond) {
    console.error('❌ ' + label + (detail ? '\n   ' + detail : ''));
    throw new Error(label);
  }
  passed += 1;
  if (process.env.VERBOSE) console.log('✅ ' + label);
};
const eq = (a, b, label) => ok(a === b, label, `期望 ${JSON.stringify(b)} 实际 ${JSON.stringify(a)}`);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const waitFor = async (fn, timeoutMs, label, intervalMs = 10) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error('等待超时：' + label);
    await delay(intervalMs);
  }
};
const sorted = (list) => [...list].sort();
const sameList = (a, b, label) => eq(JSON.stringify(sorted(a)), JSON.stringify(sorted(b)), label);

// 不存在的假目录前缀：canonicalRoot 的 realpath 会失败并退回 resolve 值，root 身份稳定。
const FAKE_BASE = join(tmpdir(), 'wb-r2a-watch-fake-never-created');
const fakeRoot = (name) => join(FAKE_BASE, name);

// 等待 Hub 的 timer 清零并且回调数量恰好到达 expected；再多等 5ms 确认没有额外回调。
async function flush(hub, changes, expected, label) {
  await waitFor(() => hub.stats().timers === 0 && changes.length === expected, 2000, label);
  await delay(5);
  eq(changes.length, expected, label + '：回调数恰好');
}

/** 可计数的 fake watchImpl：记录创建/关闭/unref，支持模拟事件、错误与 close 后的旧回调。 */
function createFakeWatch({ failRoots = [] } = {}) {
  const calls = [];
  const failNext = new Set(failRoots);
  const watchImpl = (root, opts) => {
    const record = {
      root, opts, watcher: null, closed: false, closeCount: 0, unrefCalled: 0, errorHandlers: [],
    };
    calls.push(record);
    if (failNext.has(root)) {
      failNext.delete(root);
      const err = new Error('fake watch creation failed');
      err.code = 'EFAKE';
      throw err;
    }
    const watcher = {
      on(event, handler) {
        if (event === 'error') record.errorHandlers.push(handler);
        return watcher;
      },
      off(event, handler) {
        if (event === 'error') {
          const index = record.errorHandlers.indexOf(handler);
          if (index >= 0) record.errorHandlers.splice(index, 1);
        }
        return watcher;
      },
      close() {
        if (!record.closed) { record.closed = true; record.closeCount += 1; }
        return undefined;
      },
      unref() { record.unrefCalled += 1; return watcher; },
      emitError(err) { for (const handler of [...record.errorHandlers]) handler(err); },
    };
    record.watcher = watcher;
    return watcher;
  };
  const byRoot = (root) => calls.filter((record) => record.root === root);
  const active = () => calls.filter((record) => record.watcher && !record.closed);
  const activeRoots = () => [...new Set(active().map((record) => record.root))];
  const latest = (root) => {
    const list = byRoot(root).filter((record) => record.watcher && !record.closed);
    return list.length > 0 ? list[list.length - 1] : null;
  };
  const emit = (root, eventType, filename) => {
    const record = latest(root);
    if (!record) throw new Error('没有可用的 fake watcher：' + root);
    record.opts.onEvent(eventType, filename);
  };
  return { watchImpl, calls, byRoot, active, activeRoots, latest, emit };
}

async function main() {
  // ———————————————————— 1. 导出常量 ————————————————————
  ok(Object.isFrozen(DEFAULT_ALLOW_EXTENSIONS), 'DEFAULT_ALLOW_EXTENSIONS 冻结');
  for (const ext of ['.html', '.htm', '.css', '.js', '.json', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif']) {
    ok(DEFAULT_ALLOW_EXTENSIONS.includes(ext), '默认扩展名包含 ' + ext);
  }
  eq(DEFAULT_DEBOUNCE_MS, 80, '默认 debounceMs=80');
  eq(DEFAULT_MAX_WATCHERS, 64, '默认 maxWatchers=64');
  ok(IGNORED_DIRS.includes('.git') && IGNORED_DIRS.includes('node_modules'), '默认忽略 .git/node_modules');
  ok(IGNORED_FILES.includes('.DS_Store'), '默认忽略 .DS_Store');

  // ———————————————————— 2. 8 成果同目录仅 1 个 watcher + 扇出 ————————————————————
  {
    const fake = createFakeWatch();
    const changes = [];
    const hub = new M2WatchHub({
      watchImpl: fake.watchImpl,
      debounceMs: 20,
      onChange: (artifactId, relPath, sessionId) => changes.push({ artifactId, relPath, sessionId }),
    });
    const root = fakeRoot('fanout');
    const ids = Array.from({ length: 8 }, (_, index) => `wbk-r2a-${index}`);
    for (const id of ids) eq(hub.add({ sessionId: 's1', artifactId: id, root }), true, 'add 8 成果之一：' + id);
    eq(fake.calls.length, 1, '8 成果同目录只创建 1 个 watcher');
    eq(fake.calls[0].opts.recursive, true, 'watchImpl 收到 recursive:true');
    ok(typeof fake.calls[0].opts.onEvent === 'function', 'watchImpl 收到 onEvent 回调');
    eq(fake.calls[0].unrefCalled, 1, 'watcher 创建后 unref，避免独自撑住进程');
    let st = hub.stats();
    eq(st.dirs, 1, '同目录 8 成果 dirs=1');
    eq(st.artifacts, 8, '同目录 8 成果 artifacts=8');
    eq(st.refs, 8, '8 成果同目录 refs=8');
    eq(st.watchers, 1, '8 成果同目录 watchers=1');
    eq(st.timers, 0, '初始 timers=0');
    eq(st.list.length, 1, 'stats.list 只有 1 项');
    eq(st.list[0].refs, 8, 'list[0].refs=8');
    eq(st.list[0].watching, true, 'list[0].watching=true');
    const listJson = JSON.stringify(st.list);
    ok(!listJson.includes(root) && !listJson.includes(FAKE_BASE) && !listJson.includes(tmpdir()), 'stats.list 不含绝对路径');
    fake.emit(root, 'change', 'index.html');
    st = hub.stats();
    eq(st.events, 1, '一次事件 events=1');
    eq(st.processed, 8, '一次事件扇出 processed=8');
    eq(st.skipped, 0, '全部订阅通过过滤');
    eq(st.timers, 8, '8 个成果各自独立计时 timers=8');
    eq(st.deduped, 0, '首轮事件无合并');
    await flush(hub, changes, 8, '8 成果同目录扇出回调');
    eq(new Set(changes.map((c) => c.artifactId)).size, 8, '8 个不同成果各收到一次');
    ok(changes.every((c) => c.relPath === 'index.html' && c.sessionId === 's1'), '回调带 relPath 与 sessionId');
    st = hub.stats();
    eq(st.timers, 0, '回调后 timers 归零');
    eq(st.fired, 8, 'fired=8');
    eq(hub.add({ sessionId: 's1', artifactId: 'wbk-r2a-extra', root: root + '/' }), true, 'root 末尾斜杠仍接受');
    st = hub.stats();
    eq(st.refs, 9, '同一 root 追加订阅 refs=9');
    eq(fake.calls.length, 1, 'root 拼写带末尾斜杠不新建 watcher');
    hub.add({ sessionId: 's1', artifactId: 'wbk-r2a-other', root: fakeRoot('fanout-other') });
    eq(hub.stats().watchers, 2, '第二个目录才创建第二个 watcher');
    eq(fake.calls.length, 2, 'watcher 创建总数 2');
    eq(hub.dispose(), true, 'dispose 返回 true');
    eq(fake.active().length, 0, 'dispose 关闭全部 watcher');
  }

  // ———————————————————— 3. 引用计数 / 部分移除 / 全部释放 ————————————————————
  {
    const fake = createFakeWatch();
    const hub = new M2WatchHub({ watchImpl: fake.watchImpl, debounceMs: 20 });
    const root = fakeRoot('refcount');
    for (const id of ['a1', 'a2', 'a3', 'a4']) hub.add({ sessionId: 's1', artifactId: id, root });
    eq(fake.calls.length, 1, '4 个订阅共享 1 个 watcher');
    const first = fake.calls[0];
    eq(hub.remove('s1', 'a1'), 1, '移除 a1 返回移除数量 1');
    eq(hub.remove('s1', 'a2'), 1, '移除 a2 返回移除数量 1');
    let st = hub.stats();
    eq(st.refs, 2, '部分移除后 refs=2');
    eq(st.watchers, 1, '部分移除后仍只有 1 个 watcher');
    eq(first.closed, false, '引用未清零时旧 watcher 不关闭');
    eq(fake.calls.length, 1, '部分移除不重建 watcher');
    eq(hub.remove('s1', 'a3'), 1, '移除 a3 返回移除数量 1');
    st = hub.stats();
    eq(st.refs, 1, '剩 1 个引用');
    eq(st.watchers, 1, 'watcher 仍共享');
    eq(hub.remove('s1', 'missing'), 0, '移除不存在的订阅返回 0');
    eq(hub.remove('missing-session', 'a4'), 0, 'session 不匹配返回 0');
    eq(hub.remove('s1', 'a4'), 1, '移除最后一个引用返回移除数量 1');
    st = hub.stats();
    eq(st.dirs, 0, '无订阅 dirs=0');
    eq(st.refs, 0, '无订阅 refs=0');
    eq(st.watchers, 0, '最后一个引用移除后 watchers=0');
    eq(st.list.length, 0, '无订阅 list 清空');
    eq(first.closed, true, '最后一个引用移除后 watcher 立即 close');
    eq(first.closeCount, 1, 'watcher 只 close 一次');
    eq(fake.active().length, 0, 'fake 无活跃 watcher');
    hub.add({ sessionId: 's1', artifactId: 'again', root });
    eq(fake.calls.length, 2, '全部释放后重新加入会新建 watcher');
    eq(hub.stats().watchers, 1, '重新加入后 watchers=1');
    hub.dispose();
  }

  // ———————————————————— 4. 同 key 重复 add 幂等 / 换根 ————————————————————
  {
    const fake = createFakeWatch();
    const hub = new M2WatchHub({ watchImpl: fake.watchImpl });
    const rootA = fakeRoot('dup-a');
    const rootB = fakeRoot('dup-b');
    hub.add({ sessionId: 's', artifactId: 'a', root: rootA });
    hub.add({ sessionId: 's', artifactId: 'a', root: rootA });
    hub.add({ sessionId: 's', artifactId: 'a', root: rootA + '/./' });
    let st = hub.stats();
    eq(st.refs, 1, '同 key 重复 add 不增加引用');
    eq(fake.calls.length, 1, '同 key 重复 add 不增加 watcher');
    const first = fake.calls[0];
    eq(first.closed, false, '重复 add 不关旧 watcher');
    hub.add({ sessionId: 's', artifactId: 'a', root: rootB });
    st = hub.stats();
    eq(st.refs, 1, '换根后仍 1 个引用');
    eq(st.dirs, 1, '换根后仍 1 个目录');
    eq(st.watchers, 1, '换根后仍 1 个 watcher');
    eq(first.closed, true, '换根关闭旧 root 的 watcher');
    eq(fake.calls.length, 2, '换根创建新 root 的 watcher');
    sameList(fake.activeRoots(), [rootB], '只有新 root 处于监听');
    eq(hub.add({ sessionId: 's', artifactId: 'a', root: '' }), false, '空 root 被拒绝');
    eq(hub.add({ sessionId: '', artifactId: 'a', root: rootA }), false, '空 sessionId 被拒绝');
    eq(hub.stats().refs, 1, '非法 add 不改变订阅');
    eq(hub.stats().dirs, 1, '非法 add 不改变目录');
    hub.dispose();
  }

  // ———————————————————— 4b. 同一成果多目录：key / subscriptionId / remove 清全部 root ————————————————————
  {
    const fake = createFakeWatch();
    const changes = [];
    const hub = new M2WatchHub({
      watchImpl: fake.watchImpl,
      debounceMs: 20,
      onChange: (artifactId, relPath, sessionId) => changes.push({ artifactId, relPath, sessionId }),
    });
    const rootMain = fakeRoot('multi-main');
    const rootSub = join(rootMain, 'assets');
    const KEY_MAIN = 's1\u0000a1\u0000' + rootMain;
    const KEY_SUB = 's1\u0000a1\u0000' + rootSub;
    eq(hub.add({ key: KEY_MAIN, sessionId: 's1', artifactId: 'a1', root: rootMain }), true, '多目录：add 根目录订阅');
    eq(
      hub.add({ subscriptionId: KEY_SUB, sessionId: 's1', artifactId: 'a1', root: rootSub }),
      true,
      '多目录：add 子目录订阅（subscriptionId 别名）',
    );
    let st = hub.stats();
    eq(st.artifacts, 1, '多目录：同一成果只计 1 个 artifact');
    eq(st.refs, 2, '多目录：refs=2（根目录 + 子目录）');
    eq(st.dirs, 2, '多目录：dirs=2');
    eq(st.watchers, 2, '多目录：同一成果根目录 + 子目录各 1 个 watcher');
    eq(fake.calls.length, 2, '多目录：watchImpl 调用 2 次');
    for (const id of Array.from({ length: 8 }, (_, index) => `wbk-shared-${index}`)) {
      hub.add({ sessionId: 's1', artifactId: id, root: rootMain });
    }
    st = hub.stats();
    eq(st.watchers, 2, '多目录：根目录再挂 8 个成果仍只有 2 个 watcher');
    eq(st.refs, 10, '多目录：8 个共享成果 + a1 两个订阅 → refs=10');
    eq(st.artifacts, 9, '多目录：共 9 个不同成果');
    eq(fake.calls.length, 2, '多目录：8 个共享成果不新增 watcher');
    // 子目录事件只触发子目录订阅（a1 一次）；根目录事件扇出到根目录组内的 9 个订阅。
    fake.emit(rootSub, 'change', 'hero.css');
    st = hub.stats();
    eq(st.events, 1, '多目录：子目录事件 events=1');
    eq(st.processed, 1, '多目录：子目录事件只扇出到 a1 的子目录订阅');
    eq(st.timers, 1, '多目录：子目录事件只产生 1 个 timer');
    await flush(hub, changes, 1, '多目录：子目录事件回调 a1');
    eq(changes[0].artifactId, 'a1', '多目录：子目录回调成果 a1');
    changes.length = 0;
    fake.emit(rootMain, 'change', 'index.html');
    st = hub.stats();
    eq(st.events, 2, '多目录：根目录事件后 events=2');
    eq(st.processed, 10, '多目录：根目录事件扇出到根目录组内的 9 个订阅');
    eq(st.timers, 9, '多目录：根目录事件产生 9 个 timer');
    await flush(hub, changes, 9, '多目录：根目录事件回调 9 个订阅');
    eq(changes.filter((c) => c.artifactId === 'a1').length, 1, '多目录：根目录事件只让 a1 的根目录订阅回调一次');
    eq(new Set(changes.map((c) => c.artifactId)).size, 9, '多目录：根目录事件命中 9 个不同成果');
    // 移除该成果：两个 root 的订阅都释放，只留下 8 个成果共享的根目录 watcher。
    const subWatcher = fake.latest(rootSub);
    const mainWatcher = fake.latest(rootMain);
    eq(hub.remove('s1', 'a1'), 2, '多目录：remove(sessionId, artifactId) 清掉该成果全部 2 个订阅');
    st = hub.stats();
    eq(st.refs, 8, '多目录：移除 a1 后 refs=8');
    eq(st.artifacts, 8, '多目录：移除 a1 后 artifacts=8');
    eq(st.dirs, 1, '多目录：子目录无订阅后被移除 dirs=1');
    eq(st.watchers, 1, '多目录：只剩根目录 watcher');
    eq(subWatcher.closed, true, '多目录：子目录 watcher 关闭');
    eq(mainWatcher.closed, false, '多目录：根目录 watcher 仍被 8 个成果共享');
    eq(st.timers, 0, '多目录：无残留 timer');
    eq(hub.removeSession('s1'), 8, '多目录：removeSession 清掉剩余 8 个成果的订阅');
    st = hub.stats();
    eq(st.watchers, 0, '多目录：全部卸载后 watcher=0');
    eq(st.dirs, 0, '多目录：全部卸载后 dirs=0');
    eq(st.artifacts, 0, '多目录：全部卸载后 artifacts=0');
    eq(mainWatcher.closed, true, '多目录：根目录 watcher 关闭');
    hub.dispose();
  }

  // ———————————————————— 5a. sync 数组对账：新增 / 删除 / 换根 ————————————————————
  {
    const fake = createFakeWatch();
    const hub = new M2WatchHub({ watchImpl: fake.watchImpl });
    const A = fakeRoot('sync-a');
    const B = fakeRoot('sync-b');
    const C = fakeRoot('sync-c');
    eq(hub.sync([
      { sessionId: 's1', artifactId: 'a1', root: A },
      { sessionId: 's1', artifactId: 'a2', root: A },
      { sessionId: 's2', artifactId: 'a3', root: B },
    ]), true, 'sync(数组) 成功');
    let st = hub.stats();
    eq(st.refs, 3, 'sync 首次 refs=3');
    eq(st.dirs, 2, 'sync 首次 dirs=2');
    eq(st.watchers, 2, 'sync 首次 watchers=2');
    sameList(fake.activeRoots(), [A, B], 'sync 首次监听 A/B');
    const watcherA = fake.latest(A);
    const watcherB = fake.latest(B);
    hub.sync([
      { sessionId: 's1', artifactId: 'a1', root: A },
      { sessionId: 's2', artifactId: 'a3', root: C },
      { sessionId: 's1', artifactId: 'a4', root: A },
    ]);
    st = hub.stats();
    eq(st.refs, 3, '对账后 refs=3');
    eq(st.dirs, 2, '对账后 dirs=2（A/C）');
    eq(st.watchers, 2, '对账后 watchers=2');
    sameList(fake.activeRoots(), [A, C], '对账后监听 A/C');
    eq(fake.latest(A), watcherA, 'A 上的既有 watcher 被保留复用');
    eq(watcherA.closed, false, 'A 上旧 watcher 未被关闭');
    eq(watcherB.closed, true, 'B 无订阅后 watcher 关闭');
    eq(fake.byRoot(A).length, 1, 'A 未新建 watcher');
    eq(fake.byRoot(B).length, 1, 'B 只创建过一次');
    eq(fake.byRoot(C).length, 1, 'a3 换根后 C 新建 1 个 watcher');
    eq(hub.sync([{ sessionId: 's1', artifactId: 'a1' }]), false, '非空但全部 entry 非法时 sync 返回 false');
    eq(hub.stats().refs, 3, '全部 entry 非法时现有订阅不变');
    eq(hub.stats().watchers, 2, '全部 entry 非法时现有 watcher 不变');
    hub.sync([]);
    st = hub.stats();
    eq(st.refs, 0, 'sync([]) 清空 refs');
    eq(st.dirs, 0, 'sync([]) dirs=0');
    eq(st.watchers, 0, 'sync([]) watchers=0');
    eq(fake.active().length, 0, 'sync([]) 关闭所有 watcher');
    eq(fake.calls.length, 3, '总创建 watcher 次数 3');
    for (const bad of [null, undefined, 'abc', 42]) eq(hub.sync(bad), false, 'sync 非法输入返回 false：' + String(bad));
    eq(fake.calls.length, 3, '非法 sync 不启动资源');
    eq(hub.stats().refs, 0, '非法 sync 不改动订阅');
    hub.dispose();
  }

  // ———————————————————— 5c. 同一成果多目录 sync：显式 key / Map 复合键 ————————————————————
  {
    const fake = createFakeWatch();
    const hub = new M2WatchHub({ watchImpl: fake.watchImpl });
    const R1 = fakeRoot('multi-sync-root');
    const R2 = join(R1, 'styles');
    const K1 = 's\u0000a\u0000' + R1;
    const K2 = 's\u0000a\u0000' + R2;
    const entries = [
      { key: K1, sessionId: 's', artifactId: 'a', root: R1 },
      { key: K2, sessionId: 's', artifactId: 'a', root: R2, filter: { paths: ['a.css'] } },
    ];
    eq(hub.sync(entries), true, '多目录 sync(数组显式 key) 成功');
    let st = hub.stats();
    eq(st.artifacts, 1, '多目录 sync：1 个成果');
    eq(st.refs, 2, '多目录 sync：2 个订阅');
    eq(st.dirs, 2, '多目录 sync：2 个目录');
    eq(st.watchers, 2, '多目录 sync：2 个 watcher');
    hub.sync(entries);
    eq(fake.calls.length, 2, '多目录 sync 幂等：不重建 watcher');
    // Map 键（复合键）在 entry 缺省 key/subscriptionId 时充当订阅 key，值里带全 id 也不冲突。
    const compositeMap = new Map([
      [K1, { sessionId: 's', artifactId: 'a', root: R1 }],
      [K2, { sessionId: 's', artifactId: 'a', root: R2, filter: { paths: ['a.css'] } }],
    ]);
    eq(hub.sync(compositeMap), true, '多目录 sync(Map 复合键、值带 id) 成功');
    st = hub.stats();
    eq(st.artifacts, 1, '多目录 Map：仍 1 个成果');
    eq(st.refs, 2, '多目录 Map：2 个订阅');
    eq(st.watchers, 2, '多目录 Map：2 个 watcher 不变');
    eq(fake.calls.length, 2, '多目录 Map：Map 键与显式 key 一致，不重建 watcher');
    // Map 复合键 + 省略 entry 的 sessionId/artifactId/key：从前两段解析出 id，Map 键仍是订阅 key。
    const noIdsMap = new Map([
      [K1, { root: R1 }],
      [K2, { root: R2, filter: { paths: ['a.css'] } }],
    ]);
    eq(hub.sync(noIdsMap), true, '多目录 sync(Map 复合键、省略 id) 成功');
    st = hub.stats();
    eq(st.artifacts, 1, '多目录 Map 省略 id：仍 1 个成果');
    eq(st.refs, 2, '多目录 Map 省略 id：2 个订阅');
    eq(st.watchers, 2, '多目录 Map 省略 id：2 个 watcher 不变');
    eq(fake.calls.length, 2, '多目录 Map 省略 id：不重建 watcher');
    // 只保留子目录订阅：根目录 watcher 被关闭，成果仍只有 1 个。
    const mainWatcher = fake.latest(R1);
    hub.sync(new Map([[K2, { root: R2, filter: { paths: ['a.css'] } }]]));
    st = hub.stats();
    eq(st.refs, 1, '多目录 sync 移除一个目录后 refs=1');
    eq(st.dirs, 1, '多目录 sync 移除一个目录后 dirs=1');
    eq(st.watchers, 1, '多目录 sync 移除一个目录后 watchers=1');
    eq(st.artifacts, 1, '多目录 sync 移除一个目录后仍 1 个成果');
    eq(mainWatcher.closed, true, '多目录 sync：被移除目录的 watcher 关闭');
    eq(fake.latest(R2).closed, false, '多目录 sync：保留目录的 watcher 仍开着');
    hub.dispose();
  }

  // ———————————————————— 5b. sync Map 键解析 / 待触发保留 / 换根与 filter 变更 ————————————————————
  {
    const fake = createFakeWatch();
    const changes = [];
    const hub = new M2WatchHub({
      watchImpl: fake.watchImpl,
      debounceMs: 40,
      onChange: (artifactId, relPath, sessionId) => changes.push({ artifactId, relPath, sessionId }),
    });
    const A = fakeRoot('map-a');
    const B = fakeRoot('map-b');
    const m1 = new Map([
      ['s1\u0000a1', { root: A }],
      ['s2\u0000a2', { root: B, filter: { allowExtensions: ['.css'] } }],
    ]);
    eq(hub.sync(m1), true, 'sync(Map) 成功');
    let st = hub.stats();
    eq(st.refs, 2, 'Map 键解析出两个订阅');
    eq(st.watchers, 2, '两个 root 两个 watcher');
    eq(fake.byRoot(A).length, 1, 'A watcher 1 个');
    eq(fake.byRoot(B).length, 1, 'B watcher 1 个');
    fake.emit(A, 'change', 'index.html');
    fake.emit(B, 'change', 'index.html');
    st = hub.stats();
    eq(st.events, 2, 'Map 订阅：events=2');
    eq(st.processed, 1, 'a1 接受 index.html');
    eq(st.skipped, 1, 'a2 的 .css 过滤掉 index.html');
    eq(st.timers, 1, '只有 a1 计时');
    eq(hub.sync(m1), true, '同配置再次 sync');
    st = hub.stats();
    eq(st.timers, 1, '同配置 sync 不重置待触发计时器');
    eq(fake.calls.length, 2, '同配置 sync 不重建 watcher');
    await flush(hub, changes, 1, '同配置 sync 后 a1 仍按时回调');
    eq(changes[0].artifactId, 'a1', 'Map 键解析 artifactId');
    eq(changes[0].relPath, 'index.html', 'a1 relPath');
    eq(changes[0].sessionId, 's1', 'Map 键解析 sessionId');
    fake.emit(B, 'change', 'app.css');
    await flush(hub, changes, 2, 'a2 过滤后接受 css');
    eq(changes[1].artifactId, 'a2', 'a2 收到回调');
    eq(changes[1].sessionId, 's2', 'a2 的 sessionId 由 Map 键解析');
    // a1 从 A 换到 B：旧 root 上的待触发必须清掉，B 的既有 watcher 复用。
    fake.emit(A, 'change', 'index.html');
    eq(hub.stats().timers, 1, '换根前 a1 有待触发');
    const watcherA = fake.latest(A);
    hub.sync(new Map([
      ['s1\u0000a1', { root: B }],
      ['s2\u0000a2', { root: B, filter: { allowExtensions: ['.css'] } }],
    ]));
    st = hub.stats();
    eq(st.timers, 0, '换根清掉旧 root 上的待触发');
    eq(st.refs, 2, '换根后 refs=2');
    eq(st.dirs, 1, '换根后 dirs=1');
    eq(st.watchers, 1, '换根后 watchers=1');
    eq(watcherA.closed, true, 'A 无订阅后关闭');
    eq(fake.calls.length, 2, '换根到已监听 root 不新建 watcher');
    await delay(80);
    eq(changes.length, 2, '换根后旧待触发不再回调');
    // 过滤条件变化：清待触发，并按新过滤生效。
    fake.emit(B, 'change', 'index.html');
    eq(hub.stats().timers, 1, 'filter 变更前 a1 有计时');
    hub.sync(new Map([
      ['s1\u0000a1', { root: B, filter: { allowExtensions: ['.css'] } }],
      ['s2\u0000a2', { root: B, filter: { allowExtensions: ['.css'] } }],
    ]));
    eq(hub.stats().timers, 0, 'filter 变更清待触发');
    await delay(80);
    eq(changes.length, 2, 'filter 变更后旧待触发不回调');
    const beforeSkip = hub.stats().skipped;
    fake.emit(B, 'change', 'index.html');
    eq(hub.stats().timers, 0, '两个订阅都改为只关注 css 后 index.html 不触发');
    eq(hub.stats().skipped - beforeSkip, 2, '两个订阅各记 1 次 skipped');
    fake.emit(B, 'change', 'x.css');
    await flush(hub, changes, 4, 'css 同时触发两个订阅');
    eq(changes.filter((c) => c.artifactId === 'a1').length, 2, 'a1 共两次回调');
    eq(changes.filter((c) => c.artifactId === 'a2').length, 2, 'a2 共两次回调');
    hub.dispose();
  }

  // ———————————————————— 6. 过滤：扩展名 / 关注路径 / 忽略目录与临时文件 ————————————————————
  {
    const fake = createFakeWatch();
    const changes = [];
    const hub = new M2WatchHub({
      watchImpl: fake.watchImpl,
      debounceMs: 15,
      onChange: (artifactId, relPath) => changes.push({ artifactId, relPath }),
    });
    const root = fakeRoot('filter');
    const A = 'wbk-A';
    const B = 'wbk-B';
    const C = 'wbk-C';
    hub.add({ sessionId: 's', artifactId: A, root });
    hub.add({ sessionId: 's', artifactId: B, root, filter: { allowExtensions: ['.css'] } });
    hub.add({ sessionId: 's', artifactId: C, root, filter: { paths: ['index.html', 'styles'] } });
    eq(fake.calls.length, 1, '过滤测试：3 订阅共享 1 个 watcher');
    const steps = [
      ['styles/a.css', 'styles/a.css', [A, B, C]],
      ['scripts/app.js', 'scripts/app.js', [A]],
      ['styles/logo.psd', 'styles/logo.psd', []],
      ['node_modules/pkg/a.css', 'node_modules/pkg/a.css', []],
      ['.git/a.css', '.git/a.css', []],
      ['.DS_Store', '.DS_Store', []],
      ['index.html~', 'index.html~', []],
      ['.hidden.css', '.hidden.css', [A, B]],
      ['index.html', 'index.html', [A, C]],
      ['../outside.css', '../outside.css', []],
      ['styles', 'styles', []],
      ['APP.CSS', 'APP.CSS', [A, B]],
      [Buffer.from('styles/b.css'), 'styles/b.css', [A, B, C]],
      [join(root, 'index.html'), 'index.html', [A, C]],
      ['/etc/passwd.css', null, []],
    ];
    let totalCallbacks = 0;
    let processed = 0;
    let skipped = 0;
    for (const [filename, expectedRel, expectedIds] of steps) {
      const before = hub.stats();
      const beforeCount = changes.length;
      const label = '过滤步骤 ' + (typeof filename === 'string' ? filename : 'Buffer(styles/b.css)');
      fake.emit(root, 'change', filename);
      await flush(hub, changes, beforeCount + expectedIds.length, label);
      const added = changes.slice(beforeCount);
      sameList(added.map((c) => c.artifactId), expectedIds, label + '：命中订阅');
      for (const item of added) eq(item.relPath, expectedRel, label + '：relPath=' + expectedRel);
      const after = hub.stats();
      eq(after.events - before.events, 1, label + '：events+1');
      eq(after.processed - before.processed, expectedIds.length, label + '：processed=' + expectedIds.length);
      eq(after.skipped - before.skipped, 3 - expectedIds.length, label + '：skipped=' + (3 - expectedIds.length));
      eq(after.deduped - before.deduped, 0, label + '：无合并');
      eq(after.fired - before.fired, expectedIds.length, label + '：fired=' + expectedIds.length);
      eq(after.timers, 0, label + '：flush 后无 timer');
      totalCallbacks += expectedIds.length;
      processed += expectedIds.length;
      skipped += 3 - expectedIds.length;
    }
    const st = hub.stats();
    eq(st.events, steps.length, '过滤测试 events=15');
    eq(st.processed, processed, '过滤测试 processed 合计');
    eq(st.skipped, skipped, '过滤测试 skipped 合计');
    eq(st.fired, totalCallbacks, '过滤测试 fired 合计');
    eq(st.events * 3, st.processed + st.skipped, '订阅级计数守恒：events×3=processed+skipped');
    eq(st.processed, 15, '过滤测试 processed=15');
    eq(st.skipped, 30, '过滤测试 skipped=30');
    eq(changes.length, totalCallbacks, '过滤测试回调总数');
    eq(totalCallbacks, 15, '过滤测试回调总数=15');
    hub.dispose();
  }

  // ———————————————————— 6b. 可配置 allowExtensions（Hub 默认与订阅覆盖） ————————————————————
  {
    const fake = createFakeWatch();
    const changes = [];
    const hub = new M2WatchHub({
      watchImpl: fake.watchImpl,
      debounceMs: 15,
      allowExtensions: ['.css'],
      onChange: (id, rel) => changes.push({ id, rel }),
    });
    const root = fakeRoot('filter-config');
    hub.add({ sessionId: 's', artifactId: 'default', root });
    hub.add({ sessionId: 's', artifactId: 'htmlOnly', root, filter: { allowExtensions: ['html'] } });
    hub.add({ sessionId: 's', artifactId: 'psdOnly', root, filter: { allowExtensions: ['.psd'] } });
    fake.emit(root, 'change', 'a.css');
    await flush(hub, changes, 1, 'Hub 默认 allowExtensions 改为 .css 后仅 default 命中');
    eq(changes[0].id, 'default', 'Hub 默认只接受 .css');
    fake.emit(root, 'change', 'a.html');
    await flush(hub, changes, 2, '订阅 filter 覆盖 Hub 默认扩展名：html');
    eq(changes[1].id, 'htmlOnly', '无点扩展名 html 规范成 .html');
    fake.emit(root, 'change', 'a.js');
    await delay(50);
    eq(changes.length, 2, 'js 不在任何 allowExtensions 中不触发');
    fake.emit(root, 'change', 'a.psd');
    await flush(hub, changes, 3, '自定义 psd 扩展名生效');
    eq(changes[2].id, 'psdOnly', '自定义扩展名仅触发对应订阅');
    hub.dispose();
  }

  // ———————————————————— 6c. paths 的绝对/相对与目录前缀 ————————————————————
  {
    const fake = createFakeWatch();
    const changes = [];
    const hub = new M2WatchHub({
      watchImpl: fake.watchImpl,
      debounceMs: 15,
      onChange: (id, rel) => changes.push({ id, rel }),
    });
    const root = fakeRoot('filter-paths-abs');
    hub.add({
      sessionId: 's',
      artifactId: 'absPaths',
      root,
      filter: { paths: [join(root, 'index.html'), join(root, 'styles')] },
    });
    hub.add({ sessionId: 's', artifactId: 'relDir', root, filter: { paths: ['styles/'] } });
    fake.emit(root, 'change', 'index.html');
    await flush(hub, changes, 1, '绝对 paths 的文件项命中');
    eq(changes[0].id, 'absPaths', '绝对路径 index.html 只触发 absPaths');
    fake.emit(root, 'change', 'styles/a.css');
    await flush(hub, changes, 3, '绝对/相对目录前缀都命中');
    sameList(changes.slice(1).map((c) => c.id), ['absPaths', 'relDir'], '目录前缀让两个订阅都命中');
    fake.emit(root, 'change', 'other/a.css');
    await delay(50);
    eq(changes.length, 3, '不在关注路径内的资源不触发');
    hub.dispose();
  }

  // ———————————————————— 7. 防抖合并 / 独立计时 / 空 filename 保守触发 ————————————————————
  {
    const fake = createFakeWatch();
    const changes = [];
    const hub = new M2WatchHub({
      watchImpl: fake.watchImpl,
      debounceMs: 30,
      onChange: (id, rel) => changes.push({ id, rel }),
    });
    const root = fakeRoot('debounce');
    hub.add({ sessionId: 's', artifactId: 'one', root });
    fake.emit(root, 'change', 'a.css');
    fake.emit(root, 'change', 'b.css');
    fake.emit(root, 'change', 'index.html');
    let st = hub.stats();
    eq(st.events, 3, 'burst：events=3');
    eq(st.processed, 3, 'burst：processed=3');
    eq(st.deduped, 2, 'burst：deduped=2');
    eq(st.timers, 1, 'burst：同一成果只有 1 个 timer');
    await flush(hub, changes, 1, 'burst 合并为一次回调');
    eq(changes[0].id, 'one', '回调成果 id');
    eq(changes[0].rel, 'index.html', 'burst 合并取最后一个 relPath');
    st = hub.stats();
    eq(st.fired, 1, 'burst 只到点一次');
    eq(st.timers, 0, 'burst 后无 timer');
    // 第二个成果独立计时
    hub.add({ sessionId: 's', artifactId: 'two', root });
    changes.length = 0;
    fake.emit(root, 'change', 'a.css');
    fake.emit(root, 'change', 'b.css');
    st = hub.stats();
    eq(st.timers, 2, '两个成果各自 1 个 timer');
    eq(st.events, 5, '两成果 burst：events=5');
    eq(st.processed, 7, '两成果 burst：processed=7');
    eq(st.deduped, 4, '两成果 burst：deduped=4');
    await flush(hub, changes, 2, '两个成果分别回调一次');
    sameList(changes.map((c) => c.id), ['one', 'two'], '两个成果都回调');
    ok(changes.every((c) => c.rel === 'b.css'), '各取各自最后一次 relPath');
    // 空文件名（平台不提供）：保守触发全部订阅，不覆盖已有的最后 relPath。
    changes.length = 0;
    fake.emit(root, 'change', 'a.css');
    fake.emit(root, 'change', '');
    st = hub.stats();
    eq(st.events, 7, '空文件名事件也计入 events');
    eq(st.processed, 11, '空文件名扇出到两个订阅');
    eq(st.deduped, 6, '空文件名事件合并进已有计时');
    eq(st.timers, 2, '空文件名事件重置而非新增 timer');
    await flush(hub, changes, 2, '空文件名合并后仍触发两个成果');
    ok(changes.every((c) => c.rel === 'a.css'), '空文件名不覆盖已合并的最后一个 relPath');
    // 平台从头就不给文件名：relPath 为 null。
    changes.length = 0;
    fake.emit(root, 'change', null);
    st = hub.stats();
    eq(st.events, 8, 'filename=null 计入 events');
    eq(st.processed, 13, 'filename=null 扇出到两个订阅');
    eq(st.skipped, 0, 'filename 为空不产生 skipped');
    await flush(hub, changes, 2, 'filename=null 触发全部订阅');
    ok(changes.every((c) => c.rel === null), 'filename 为空时 relPath=null');
    hub.dispose();
  }

  // ———————————————————— 8. 移除后旧事件不回调 / removeSession ————————————————————
  {
    const fake = createFakeWatch();
    const changes = [];
    const hub = new M2WatchHub({
      watchImpl: fake.watchImpl,
      debounceMs: 25,
      onChange: (id, rel) => changes.push({ id, rel }),
    });
    const root1 = fakeRoot('remove-1');
    const root2 = fakeRoot('remove-2');
    hub.add({ sessionId: 's1', artifactId: 'a1', root: root1 });
    hub.add({ sessionId: 's1', artifactId: 'a2', root: root1 });
    hub.add({ sessionId: 's2', artifactId: 'a3', root: root1 });
    hub.add({ sessionId: 's2', artifactId: 'b2', root: root2 });
    eq(hub.stats().watchers, 2, '移除测试：2 个 root 2 个 watcher');
    const watcher2First = fake.latest(root2);
    const watcher1First = fake.byRoot(root1)[0];
    eq(hub.remove('s2', 'b2'), 1, '移除 root2 的唯一订阅');
    eq(watcher2First.closed, true, 'root2 watcher 立即关闭');
    eq(hub.stats().watchers, 1, '只剩 root1 watcher');
    {
      const before = hub.stats();
      watcher2First.opts.onEvent('change', 'index.html'); // 模拟平台在 close 后仍调用旧 onEvent
      const after = hub.stats();
      eq(after.events, before.events, '关闭的 watcher 旧事件不计入 events');
      eq(after.timers, before.timers, '关闭的 watcher 旧事件不产生 timer');
      eq(changes.length, 0, '关闭的 watcher 旧事件不回调');
    }
    fake.emit(root1, 'change', 'index.html');
    eq(hub.stats().timers, 3, 'root1 三个订阅各有 timer');
    eq(hub.remove('s1', 'a1'), 1, 'a1 在回调前移除');
    eq(hub.stats().timers, 2, '移除后 a1 的待触发被清掉');
    await flush(hub, changes, 2, '待触发中被移除的 a1 不回调，a2/a3 正常');
    sameList(changes.map((c) => c.id), ['a2', 'a3'], 'a1 被移除后旧事件不回调');
    changes.length = 0;
    hub.add({ sessionId: 's2', artifactId: 'b2', root: root2 });
    eq(hub.stats().watchers, 2, '重新加入 root2 后 2 个 watcher');
    fake.emit(root1, 'change', 'x.css');
    eq(hub.stats().timers, 2, 'x.css 触发 a2 与 a3');
    eq(hub.removeSession('s2'), 2, 'removeSession(s2) 跨 root 移除 a3 与 b2');
    let st = hub.stats();
    eq(st.timers, 1, 'removeSession 清掉该 session 的待触发，保留 s1 的');
    eq(st.refs, 1, 'removeSession 后 refs=1');
    eq(st.dirs, 1, 'removeSession 后 dirs=1');
    eq(st.watchers, 1, 'removeSession 后只剩 root1 watcher');
    eq(fake.latest(root2), null, 'root2 watcher 已关闭');
    eq(changes.length, 0, 'removeSession 后 a3 不回调');
    await flush(hub, changes, 1, '仍保留的 s1/a2 正常回调');
    eq(changes[0].id, 'a2', '只回调 a2');
    eq(changes[0].rel, 'x.css', 'a2 的 relPath');
    eq(hub.removeSession('s2'), 0, '再次 removeSession 返回 0');
    eq(hub.remove('s1', 'a2'), 1, '移除 root1 最后一个订阅');
    st = hub.stats();
    eq(st.dirs, 0, '全部移除后 dirs=0');
    eq(st.refs, 0, '全部移除后 refs=0');
    eq(st.watchers, 0, '全部移除后 watchers=0');
    eq(watcher1First.closed, true, 'root1 watcher 已关闭');
    {
      const eventsBefore = hub.stats().events;
      watcher1First.opts.onEvent('change', 'index.html');
      eq(hub.stats().events, eventsBefore, '关闭后的旧根 watcher 旧事件被忽略');
      eq(hub.stats().timers, 0, '关闭后的旧根 watcher 不产生 timer');
    }
    hub.dispose();
  }

  // ———————————————————— 9. watcher error：通知 / 清理 / 不重试 / 清空后重试 ————————————————————
  {
    const fake = createFakeWatch();
    const errors = [];
    const changes = [];
    const root = fakeRoot('error-watch');
    const hub = new M2WatchHub({
      watchImpl: fake.watchImpl,
      debounceMs: 20,
      onChange: (id, rel) => changes.push({ id, rel }),
      onError: (err, info) => errors.push({ err, info }),
    });
    hub.add({ sessionId: 's', artifactId: 'e1', root });
    hub.add({ sessionId: 's', artifactId: 'e2', root });
    fake.emit(root, 'change', 'index.html');
    eq(hub.stats().timers, 2, '错误前两个订阅各有一个待触发 timer');
    const record = fake.calls[0];
    const boom = Object.assign(new Error('watch failed at /secret/abs/path'), { code: 'EWATCH' });
    const staleHandlers = [...record.errorHandlers];
    eq(staleHandlers.length, 1, 'watcher 注册了 1 个 error 处理函数');
    record.watcher.emitError(boom);
    eq(errors.length, 1, 'watcher error 通知 onError 一次');
    eq(errors[0].err, boom, 'onError 收到原始错误对象');
    eq(errors[0].info.type, 'watch', 'onError info.type=watch');
    let st = hub.stats();
    eq(typeof errors[0].info.rootId, 'string', 'onError info 带 rootId');
    eq(errors[0].info.rootId, st.list[0].rootId, 'onError rootId 与 list 对齐');
    eq(st.watchers, 0, '出错后 watcher 被清理');
    eq(st.dirs, 1, '订阅保留，dirs 仍为 1');
    eq(st.refs, 2, '订阅保留，refs 仍为 2');
    eq(st.timers, 0, '出错 root 的待触发 timer 被清掉');
    eq(st.errors, 1, 'errors=1');
    eq(st.failed, 1, 'failed=1');
    eq(st.list[0].watching, false, 'list 显示该 root 未被监听');
    eq(st.list[0].failed, true, 'list 显示 failed');
    eq(st.lastError.type, 'watch', 'lastError.type=watch');
    eq(st.lastError.code, 'EWATCH', 'lastError.code=EWATCH');
    eq(st.lastError.rootId, errors[0].info.rootId, 'lastError.rootId 对齐');
    ok(!JSON.stringify(st).includes(root) && !JSON.stringify(st).includes('/secret/abs/path'), 'stats 不泄漏 root 绝对路径或错误消息路径');
    eq(record.closed, true, '出错 watcher 已 close');
    eq(fake.active().length, 0, 'fake 无活跃 watcher');
    for (const handler of staleHandlers) handler(new Error('late error'));
    eq(errors.length, 1, '关闭后的旧 error 回调被忽略');
    eq(hub.stats().errors, 1, '旧 error 不增加 errors');
    await delay(60);
    eq(changes.length, 0, '出错前的待触发刷新不再回调');
    ok(hub.sync([{ sessionId: 's', artifactId: 'e1', root }, { sessionId: 's', artifactId: 'e2', root }]), '失败后 sync 仍成功对账');
    eq(fake.calls.length, 1, 'failed root 不在每次对账时重试创建');
    eq(hub.stats().watchers, 0, 'failed root 仍未监听');
    eq(hub.stats().errors, 1, '不重复报错');
    hub.remove('s', 'e1');
    hub.remove('s', 'e2');
    eq(hub.stats().failed, 0, '订阅清空后 failed 清除');
    ok(hub.add({ sessionId: 's', artifactId: 'e1', root }), '重新 add');
    st = hub.stats();
    eq(st.watchers, 1, '清空后重新加入会重建 watcher');
    eq(st.failed, 0, '重建后 failed=0');
    eq(fake.calls.length, 2, '重试创建 watcher 一次');
    fake.emit(root, 'change', 'index.html');
    await flush(hub, changes, 1, '重建后的 watcher 正常回调');
    hub.dispose();
  }

  // ———————————————————— 10. watcher 创建失败 ————————————————————
  {
    const fake = createFakeWatch({ failRoots: [fakeRoot('create-bad')] });
    const errors = [];
    const hub = new M2WatchHub({
      watchImpl: fake.watchImpl,
      debounceMs: 15,
      onError: (err, info) => errors.push({ err, info }),
    });
    const good = fakeRoot('create-good');
    const bad = fakeRoot('create-bad');
    hub.add({ sessionId: 's', artifactId: 'g1', root: good });
    eq(hub.add({ sessionId: 's', artifactId: 'b1', root: bad }), true, 'watch 创建失败时订阅仍被接受');
    let st = hub.stats();
    eq(fake.calls.length, 2, '坏 root 尝试创建 1 次');
    eq(errors.length, 1, '创建失败通知 onError 一次');
    eq(errors[0].info.type, 'create', 'onError info.type=create');
    eq(errors[0].err.code, 'EFAKE', 'onError 收到创建错误');
    eq(st.refs, 2, '订阅仍在 refs=2');
    eq(st.dirs, 2, 'dirs=2');
    eq(st.watchers, 1, '只有好 root 的 watcher 启动');
    eq(st.failed, 1, 'failed=1');
    eq(st.errors, 1, 'errors=1');
    eq(st.lastError.type, 'create', 'lastError.type=create');
    eq(st.lastError.code, 'EFAKE', 'lastError.code=EFAKE');
    ok(st.list.some((row) => row.failed === true && row.watching === false), 'list 标出 failed root');
    hub.sync([{ sessionId: 's', artifactId: 'g1', root: good }, { sessionId: 's', artifactId: 'b1', root: bad }]);
    eq(fake.calls.length, 2, '失败后 sync 不反复重试坏 root');
    eq(errors.length, 1, '失败后 sync 不重复报错');
    fake.emit(good, 'change', 'index.html');
    await waitFor(() => hub.stats().timers === 0 && hub.stats().fired === 1, 500, '好 root 仍正常工作');
    hub.remove('s', 'b1');
    eq(hub.stats().failed, 0, '坏 root 订阅清空后 failed=0');
    eq(hub.add({ sessionId: 's', artifactId: 'b1', root: bad }), true, '重新加入坏 root');
    st = hub.stats();
    eq(st.watchers, 2, '重新加入后创建成功，watchers=2');
    eq(st.failed, 0, '重建后 failed=0');
    eq(st.errors, 1, '错误计数保留为 1');
    eq(fake.byRoot(bad).length, 2, '坏 root 尝试两次（首次失败一次 + 重试成功一次）');
    hub.dispose();
  }

  // ———————————————————— 11. onError / onChange 自身抛错不破坏生命周期 ————————————————————
  {
    const fake = createFakeWatch();
    const root = fakeRoot('error-onerror');
    const hub = new M2WatchHub({
      watchImpl: fake.watchImpl,
      onError: () => { throw new Error('onError 自己抛错'); },
    });
    hub.add({ sessionId: 's', artifactId: 'x', root });
    let threw = false;
    try {
      fake.calls[0].watcher.emitError(Object.assign(new Error('boom'), { code: 'EWATCH' }));
    } catch {
      threw = true;
    }
    eq(threw, false, 'onError 自身抛错不会打断 watcher 错误清理');
    eq(hub.stats().watchers, 0, 'onError 抛错后 watcher 仍已清理');
    eq(hub.stats().errors, 1, 'onError 抛错不影响错误计数');
    hub.dispose();
  }
  {
    const fake = createFakeWatch();
    const errors = [];
    const root = fakeRoot('error-callback');
    let callbacks = 0;
    const hub = new M2WatchHub({
      watchImpl: fake.watchImpl,
      debounceMs: 15,
      onChange: () => { callbacks += 1; throw new Error('onChange boom'); },
      onError: (err, info) => errors.push({ err, info }),
    });
    hub.add({ sessionId: 's', artifactId: 'c1', root });
    fake.emit(root, 'change', 'index.html');
    await waitFor(() => errors.length === 1, 500, 'onChange 抛错通知 onError');
    eq(callbacks, 1, 'onChange 被调用一次');
    eq(errors[0].info.type, 'callback', 'onError info.type=callback');
    eq(errors[0].info.artifactId, 'c1', 'onError info.artifactId');
    eq(hub.stats().errors, 1, '回调错误计入 errors');
    eq(hub.stats().lastError.type, 'callback', 'lastError.type=callback');
    eq(hub.stats().timers, 0, '回调抛错后 timer 已清理');
    fake.emit(root, 'change', 'index.html');
    await waitFor(() => errors.length === 2, 500, '第二次回调错误');
    hub.dispose();
  }

  // ———————————————————— 12. dispose：幂等 / 清零 / 之后不再启动资源 ————————————————————
  {
    const fake = createFakeWatch();
    const changes = [];
    const root1 = fakeRoot('dispose-1');
    const root2 = fakeRoot('dispose-2');
    const hub = new M2WatchHub({
      watchImpl: fake.watchImpl,
      debounceMs: 30,
      onChange: (id, rel) => changes.push({ id, rel }),
    });
    hub.add({ sessionId: 's', artifactId: 'd1', root: root1 });
    hub.add({ sessionId: 's', artifactId: 'd2', root: root1 });
    hub.add({ sessionId: 's', artifactId: 'd3', root: root2 });
    fake.emit(root1, 'change', 'index.html');
    fake.emit(root2, 'change', 'index.html');
    eq(hub.stats().timers, 3, 'dispose 前有 3 个待触发 timer');
    const records = [...fake.calls];
    eq(hub.dispose(), true, 'dispose 首次返回 true');
    eq(hub.dispose(), false, 'dispose 再次调用返回 false（幂等）');
    let st = hub.stats();
    eq(st.disposed, true, 'stats.disposed=true');
    eq(st.dirs, 0, 'dispose 后 dirs=0');
    eq(st.refs, 0, 'dispose 后 refs=0');
    eq(st.watchers, 0, 'dispose 后 watchers=0');
    eq(st.timers, 0, 'dispose 后 timers=0');
    eq(st.list.length, 0, 'dispose 后 list 为空');
    ok(records.every((r) => r.closed && r.closeCount === 1), 'dispose 关闭全部 watcher 且各一次');
    eq(fake.active().length, 0, 'dispose 后无活跃 watcher');
    await delay(70);
    eq(changes.length, 0, 'dispose 清掉的 timer 不再回调');
    const before = hub.stats();
    eq(hub.add({ sessionId: 's', artifactId: 'late', root: root1 }), false, 'dispose 后 add 返回 false');
    eq(hub.sync([{ sessionId: 's', artifactId: 'late', root: root1 }]), false, 'dispose 后 sync 返回 false');
    eq(hub.remove('s', 'd1'), 0, 'dispose 后 remove 返回 0');
    eq(hub.removeSession('s'), 0, 'dispose 后 removeSession 返回 0');
    eq(fake.calls.length, records.length, 'dispose 后 API 不启动新 watcher');
    for (const record of records) record.opts.onEvent('change', 'index.html');
    st = hub.stats();
    eq(st.events, before.events, 'dispose 后旧 watcher 回调不计入 events');
    eq(st.timers, 0, 'dispose 后旧回调不产生 timer');
    eq(st.watchers, 0, 'dispose 后 watchers 仍为 0');
    await delay(50);
    eq(changes.length, 0, 'dispose 后旧回调不触发 onChange');
  }

  // ———————————————————— 13. maxWatchers：上限 / 优先级 / 等待补位 / 0 ————————————————————
  {
    const fake = createFakeWatch();
    const hub = new M2WatchHub({ watchImpl: fake.watchImpl, maxWatchers: 2, debounceMs: 15 });
    const R1 = fakeRoot('max-1');
    const R2 = fakeRoot('max-2');
    const R3 = fakeRoot('max-3');
    const R4 = fakeRoot('max-4');
    const entries = (order) => order.map(([artifactId, root]) => ({ sessionId: 's', artifactId, root }));
    hub.sync(entries([['1', R3], ['2', R2], ['3', R1]]));
    let st = hub.stats();
    eq(st.limit, 2, 'limit=2');
    eq(st.dirs, 3, '3 个目录有订阅');
    eq(st.watchers, 2, '最多 2 个 watcher');
    sameList(fake.activeRoots(), [R3, R2], '按 desired 优先级启动前两个 root');
    hub.sync(entries([['1', R3], ['2', R2], ['3', R1]]));
    eq(fake.calls.length, 2, '上限之外的 root 不在重复对账时反复尝试');
    hub.sync(entries([['3', R1], ['2', R2], ['1', R3]]));
    st = hub.stats();
    eq(st.watchers, 2, '重排优先级后仍 2 个 watcher');
    sameList(fake.activeRoots(), [R1, R2], '优先级更高的 R1 替换掉 R3');
    eq(fake.latest(R3), null, '被淘汰的 R3 没有活跃 watcher');
    ok(fake.latest(R1) !== null, 'R1 已启动');
    eq(fake.calls.length, 3, 'R1 新建 1 个 watcher');
    eq(hub.remove('s', '3'), 1, '移除 R1 的订阅');
    st = hub.stats();
    eq(st.watchers, 2, '空出的名额由等待中的 R3 补上');
    sameList(fake.activeRoots(), [R2, R3], '等待中的 R3 被启动');
    eq(fake.calls.length, 4, 'R3 重新创建 1 个 watcher');
    hub.add({ sessionId: 's', artifactId: '4', root: R4 });
    eq(hub.stats().watchers, 2, '达到上限时 add 的新 root 暂不监听');
    eq(fake.latest(R4), null, 'R4 没有活跃 watcher');
    eq(hub.stats().refs, 3, 'R4 订阅仍被保留 refs=3');
    eq(fake.calls.length, 4, '超限 add 不调用 watchImpl');
    hub.dispose();
    // 高优先级 root 创建失败不占名额：等待中的后续目录立即补位。
    const fakeFail = createFakeWatch({ failRoots: [fakeRoot('max-fail-1')] });
    const failErrors = [];
    const hubFail = new M2WatchHub({
      watchImpl: fakeFail.watchImpl,
      maxWatchers: 2,
      onError: (err, info) => failErrors.push({ err, info }),
    });
    const F1 = fakeRoot('max-fail-1');
    const F2 = fakeRoot('max-fail-2');
    const F3 = fakeRoot('max-fail-3');
    hubFail.sync([F1, F2, F3].map((root, index) => ({ sessionId: 's', artifactId: 'f' + index, root })));
    st = hubFail.stats();
    eq(st.failed, 1, '上限内优先级最高的 root 创建失败计 failed=1');
    eq(st.watchers, 2, '失败 root 不占名额，后两个 root 补位到 2 个 watcher');
    sameList(fakeFail.activeRoots(), [F2, F3], '实际监听 F2/F3');
    eq(fakeFail.calls.length, 3, 'F1 失败一次 + F2/F3 各成功一次');
    eq(failErrors.length, 1, '失败 root 报错一次');
    hubFail.sync([F1, F2, F3].map((root, index) => ({ sessionId: 's', artifactId: 'f' + index, root })));
    eq(fakeFail.calls.length, 3, '再次对账不重试失败 root，也不新建 watcher');
    eq(hubFail.stats().watchers, 2, '再次对账后 watcher 仍为 2');
    eq(hubFail.stats().failed, 1, '再次对账后 failed 仍为 1');
    hubFail.dispose();
    const fake0 = createFakeWatch();
    const hub0 = new M2WatchHub({ watchImpl: fake0.watchImpl, maxWatchers: 0 });
    eq(hub0.add({ sessionId: 's', artifactId: 'z', root: fakeRoot('max-zero') }), true, 'maxWatchers=0 时订阅仍接受');
    eq(hub0.stats().watchers, 0, 'maxWatchers=0 时 watchers=0');
    eq(fake0.calls.length, 0, 'maxWatchers=0 时不调用 watchImpl');
    eq(hub0.stats().refs, 1, 'maxWatchers=0 时 refs=1');
    hub0.dispose();
  }

  // ———————————————————— 14. 真实 fs.watch 冒烟（可跳过） ————————————————————
  if (process.env.R2A_SKIP_REAL_WATCH !== '1') {
    const dir = mkdtempSync(join(tmpdir(), 'wb-r2a-real-'));
    let realHub = null;
    try {
      const changes = [];
      realHub = new M2WatchHub({ debounceMs: 25, onChange: (id, rel) => changes.push({ id, rel }) });
      eq(realHub.add({ sessionId: 'real', artifactId: 'wbk-real', root: dir }), true, '真实 fs.watch：add 成功');
      eq(realHub.stats().watchers, 1, '真实 fs.watch：1 个 watcher');
      writeFileSync(join(dir, 'index.html'), '<!doctype html><title>r2a</title>\n');
      await waitFor(() => changes.some((item) => item.id === 'wbk-real'), 5000, '真实 fs.watch 事件触发 onChange');
      ok(changes.every((item) => item.rel === null || item.rel === 'index.html'), '真实 fs.watch：回调 relPath 为 index.html 或 null');
      ok(realHub.stats().events >= 1, '真实 fs.watch：收到事件');
      realHub.dispose();
      eq(realHub.stats().watchers, 0, '真实 fs.watch：dispose 后 watchers=0');
    } finally {
      if (realHub) realHub.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  console.log(`\n✅ R2a watcher Hub 验收通过：${passed} 项断言`);
}

main().catch((err) => {
  console.error('❌ R2a watcher 验收失败：' + (err && err.message ? err.message : String(err)));
  process.exitCode = 1;
});
