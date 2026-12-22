/* ==========================================================================
 * 共享案台 M1 · 前端验证（verify-m1-ui.mjs）
 *
 * 覆盖范围（前端所有权）：
 *   A. 装配：__workbench 公开入口、第四页标签/正文注册、自动打开 effect 边界
 *   B. 渲染树：M1Body 各相位（loading/error/empty/ready/deferred/selection）静态判读
 *   C. 纯函数：sanitizeM1Selection / buildM1Citation / normalizeM1Text 边界
 *   D. 真实无头浏览器：shell.html 跨源父级下的同源加载 + ready/selection 消息
 *
 * 不覆盖（属于集成验证 verify-m1-integration.mjs 与真机）：
 *   - 真实 DSH React 渲染 M1Body 后的 fetch/message 闭环
 *   - 后端 workbench_present / 路由状态机
 * ========================================================================== */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

let failures = 0;
function check(ok, label, detail) {
  if (!ok) failures += 1;
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail && !ok ? `（${detail}）` : ''}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(80);
  }
  throw new Error(`等待超时：${label}${lastError ? `（${lastError.message || lastError}）` : ''}`);
}

const here = fileURLToPath(new URL('.', import.meta.url));
const clientSource = await readFile(new URL('./client.js', import.meta.url), 'utf8');

console.log('— A. 装配、公开入口与输入动作边界 —');
let clientModule = null;
globalThis.window = {
  __ModuleLoader__: { load(module) { clientModule = module; } },
};
new Function(clientSource)();
check(clientModule?.id === '@local/dsh-workbench', 'client.js 仍经 DSH 模块加载器注册', clientModule?.id);

function makePlugin(React) {
  return clientModule.factory((id) => {
    if (id === 'react') return React;
    throw new Error('unexpected require: ' + id);
  });
}

const quietReact = {
  createElement: (type, props, ...kids) => ({ type, props, kids }),
  useState: (init) => [init, () => {}],
  useRef: (init) => ({ current: init }),
  useEffect: () => {},
  useCallback: (fn) => fn,
};

const wb = makePlugin(quietReact).__workbench;
check(Boolean(wb) && wb.KIND === 'workbench' && wb.ID === '@local/dsh-workbench/m1' && typeof wb.M1Body === 'function',
  'M1 正式案台的组件与稳定标识从 __workbench 导出');
check(wb.CHANNEL === 'dsh-workbench-m1', '消息通道名固定为 dsh-workbench-m1');
check(Boolean(wb.ROUTES) && Object.keys(wb.ROUTES).length >= 5
  && wb.ROUTES.state && wb.ROUTES.select && wb.ROUTES.inserted && wb.ROUTES.clear && wb.ROUTES.ack,
  '后端路由常量集中声明（state/select/inserted/clear/ack）');
check(Boolean(wb.LIMITS) && wb.LIMITS.selector === 300 && wb.LIMITS.excerpt === 600 && wb.LIMITS.label === 120,
  '选区上限 selector 300 / excerpt 600 / label 120 与设计一致');
check(typeof wb.sanitizeSelection === 'function' && typeof wb.buildCitation === 'function'
  && typeof wb.normalizeText === 'function' && typeof wb.detectActiveDraft === 'function',
  '清洗 / 引用 / 归一 / 草稿检测四个纯函数公开');

{
  // 无 sidebarRight 的降级环境：自动打开 effect 必须安全返回 undefined，不抛错。
  const types = [];
  const slots = [];
  const effects = [];
  const ctx = {
    slots: {
      register(meta, component) { slots.push({ meta, component }); return () => {}; },
      inject(name, callback) { return callback(); },
    },
    effect(fn, label) {
      const cleanup = fn();
      effects.push({ label, cleanup });
      return cleanup;
    },
    sidebarRightTabs: {
      register(type) { types.push(type); return () => {}; },
    },
    // 无 sidebarRight
  };
  makePlugin(quietReact).apply(ctx);
  const kinds = types.map((t) => t.kind);
  check(types.length === 4 && new Set(kinds).size === 4, '四个页面标签同时注册（探针 1/2/3 + 案台），旧探针未移除', kinds.join(','));
  const ordered = types.slice().sort((a, b) => (a.guide?.[0]?.order ?? 99) - (b.guide?.[0]?.order ?? 99));
  check(ordered.map((t) => t.guide?.[0]?.order).join(',') === '0,1,2,3', '引导页顺序保持 探针 1 → 探针 2 → 探针 3 → 案台');
  const m1 = types.find((t) => t.kind === 'workbench');
  check(Boolean(m1) && m1.id === wb.ID, '第四类是正式 kind=workbench，未覆盖旧探针');
  check(typeof m1?.title === 'function' && m1.title().includes('共享案台'), '第四类标签标题为「共享案台」');
  check(slots.length === 4 && slots.filter((s) => s.meta?.name === wb.SLOT).length === 4, '四个正文 body 都注册到同一右侧栏 slot');
  check(slots.some((s) => s.meta?.key === wb.ID), '案台 body 以独立 key 注册');
  const autoOpen = effects.find((e) => e.label === 'dsh-workbench: m1 auto-open');
  check(Boolean(autoOpen), '自动打开轮询 effect 以独立标签注册');
  check(autoOpen && autoOpen.cleanup === undefined, '无 sidebarRight 环境自动打开安全降级（返回 undefined）');
  effects.forEach((e) => e.cleanup && typeof e.cleanup === 'function' && e.cleanup());
}

{
  // 正向：有 sidebarRight 且 state 有新 openSeq 时，openTab(workbench) 并 ack。
  const opened = [];
  const fetchCalls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    fetchCalls.push({ url: u, method: opts && opts.method });
    return {
      ok: true,
      status: 200,
      json: async () => (u.includes('/state') ? { ok: true, state: { openSeq: 2, ackedOpenSeq: 1 } } : { ok: true }),
    };
  };
  let cleanupFn = null;
  const ctx = {
    slots: {
      register(meta, component) { return () => {}; },
      inject(name, callback) { return callback(); },
    },
    effect(fn, label) {
      if (label === 'dsh-workbench: m1 auto-open') cleanupFn = fn();
      else fn();
      return () => {};
    },
    sidebarRightTabs: { register() { return () => {}; } },
    sidebarRight: {
      mounted: { getSnapshot: () => 'session-auto-open-test' },
      openTab: (kind) => { opened.push(kind); },
    },
  };
  makePlugin(quietReact).apply(ctx);
  check(typeof cleanupFn === 'function', '自动打开 effect 返回清理函数（清除轮询定时器）');
  await sleep(1150);
  check(opened.length >= 1 && opened[0] === 'workbench', '呈报后自动 openTab(workbench) 聚焦案台', opened.join(','));
  const ack = fetchCalls.find((c) => c.url.includes('/open/ack'));
  check(Boolean(ack) && ack.method === 'POST', '打开后 POST /open/ack 回报');
  const stateCall = fetchCalls.find((c) => c.url.includes('/state'));
  check(Boolean(stateCall) && stateCall.url.includes('session=session-auto-open-test'), '轮询器按当前会话查询 state');
  if (cleanupFn) cleanupFn();
  globalThis.fetch = origFetch;
}

check(!/\b(inputActions|actions)\s*\.\s*submit\s*\(/.test(clientSource),
  'client.js 不调用 inputActions/actions 的 submit（引用绝不自动发送）');
check(/insertQuote\s*\(\s*citation\.text\s*,\s*citation\.summary\s*\)/.test(clientSource),
  '引用使用公开的 insertQuote(text, summary)');

console.log('\n— B. 渲染树（不含 effect 的静态读法） —');
function renderM1(states, props = {}) {
  const effects = [];
  let index = 0;
  const React = {
    createElement: (type, props2, ...children) => ({ type, props: props2 || {}, children }),
    useState: (init) => {
      const at = index;
      index += 1;
      return [at < states.length ? states[at] : init, () => {}];
    },
    useRef: (init) => ({ current: init }),
    useEffect: (fn, deps) => { effects.push({ fn, deps }); },
    useCallback: (fn) => fn,
  };
  const p = makePlugin(React).__workbench;
  return { vnode: p.M1Body({ sessionId: 'session-m1-test', inputActions: {}, ...props }), effects };
}

function findNode(node, predicate) {
  if (!node || typeof node !== 'object') return null;
  if (predicate(node)) return node;
  const kids = node.children || node.kids;
  if (Array.isArray(kids)) {
    for (const kid of kids) {
      const hit = findNode(kid, predicate);
      if (hit) return hit;
    }
  }
  return null;
}
const prop = (node, key) => node && node.props ? node.props[key] : undefined;
const hasProp = (node, key, value) => node && node.props && node.props[key] === value;

function mkUi(overrides = {}) {
  return {
    snapshot: null, frame: null, deferred: null, paused: false,
    selection: null, inserted: false, busy: null, notice: '', entryError: null,
    ...overrides,
  };
}
const EMPTY_STATE = {};

{
  const { vnode } = renderM1([mkUi()]);
  check(hasProp(vnode, 'data-m1-phase', 'loading'), '初始无快照时相位为 loading');
  check(Boolean(findNode(vnode, (n) => hasProp(n, 'data-m1-loading', 'true'))), 'loading 态渲染提示节点');
  check(!findNode(vnode, (n) => hasProp(n, 'data-m1-frame', 'true')), 'loading 态没有 iframe');
}
{
  const { vnode } = renderM1([mkUi({ snapshot: { state: null, error: 'HTTP 500' } })]);
  check(hasProp(vnode, 'data-m1-phase', 'error'), '错误且无 frame 时相位为 error');
  check(Boolean(findNode(vnode, (n) => hasProp(n, 'data-m1-error', 'true'))), 'error 态渲染错误提示');
}
{
  // 非阻断错误：后端 state.status==='error' 且 error 非空，保留旧 iframe/旧修订，渲染非阻断错误条。
  const ui = mkUi({
    snapshot: { state: { status: 'error', error: '刷新失败：目录不可读', artifact: { id: 'a1', revision: 'rv9', entryName: 'index.html' }, artifactUrl: 'http://127.0.0.1:1/w/cap' }, error: null },
    frame: { src: 'http://127.0.0.1:1/w/cap?entry=index.html', key: 1, artifactId: 'a1', revision: 'rv9' },
  });
  const { vnode } = renderM1([ui]);
  check(hasProp(vnode, 'data-m1-phase', 'ready'), '非阻断错误且已有 frame 时相位仍为 ready（不丢旧画面）');
  check(Boolean(findNode(vnode, (n) => hasProp(n, 'data-m1-frame', 'true'))), '非阻断错误保留旧 iframe');
  check(Boolean(findNode(vnode, (n) => hasProp(n, 'data-m1-nonblocking-error', 'true'))), '非阻断错误渲染错误条（data-m1-nonblocking-error）');
  check(!findNode(vnode, (n) => hasProp(n, 'data-m1-error', 'true')), '非阻断错误不渲染阻断 error 页');
}
{
  // 阻断 error：snapshot.error 为对象 {code,message} 时显示 .message，不显示 [object Object]。
  const { vnode } = renderM1([mkUi({ snapshot: { state: null, error: { code: 'TEMPORARILY_UNAVAILABLE', message: '模拟状态暂时不可用' } } })]);
  check(hasProp(vnode, 'data-m1-phase', 'error'), '对象错误且无 frame 时相位为 error');
  const dump = JSON.stringify(vnode);
  check(dump.includes('模拟状态暂时不可用'), '阻断 error 页显示对象 .message');
  check(!dump.includes('[object Object]'), '阻断 error 页不含 [object Object]');
}
{
  // 非阻断：HTTP 500 JSON {ok:false,error:{code,message}} 且已有旧 frame，显示 message 错误条并保留旧画面。
  const ui = mkUi({
    snapshot: { state: { status: 'ready', error: null, artifact: { id: 'a1', revision: 'rv8', entryName: 'index.html' }, artifactUrl: 'http://127.0.0.1:1/w/cap' }, error: { code: 'TEMPORARILY_UNAVAILABLE', message: '模拟状态暂时不可用' } },
    frame: { src: 'http://127.0.0.1:1/w/cap?entry=index.html', key: 1, artifactId: 'a1', revision: 'rv8' },
  });
  const { vnode } = renderM1([ui]);
  check(hasProp(vnode, 'data-m1-phase', 'ready'), 'HTTP 500 对象错误且已有 frame 时相位仍为 ready');
  check(Boolean(findNode(vnode, (n) => hasProp(n, 'data-m1-frame', 'true'))), 'HTTP 500 对象错误仍渲染旧 frame');
  check(hasProp(vnode, 'data-m1-revision', 'rv8'), 'HTTP 500 对象错误保留 pre-rev（rv8）');
  check(Boolean(findNode(vnode, (n) => hasProp(n, 'data-m1-nonblocking-error', 'true'))), 'HTTP 500 对象错误渲染非阻断错误条');
  const dump = JSON.stringify(vnode);
  check(dump.includes('模拟状态暂时不可用'), '非阻断错误条含对象 .message');
  check(!dump.includes('[object Object]'), '非阻断错误条不含 [object Object]');
}
{
  // 非阻断：后端 state.status==='error' 且 state.error 为对象，同样归一为 .message。
  const ui = mkUi({
    snapshot: { state: { status: 'error', error: { code: 'DIR_UNREADABLE', message: '刷新失败：目录不可读' }, artifact: { id: 'a1', revision: 'rv9', entryName: 'index.html' }, artifactUrl: 'http://127.0.0.1:1/w/cap' }, error: null },
    frame: { src: 'http://127.0.0.1:1/w/cap?entry=index.html', key: 1, artifactId: 'a1', revision: 'rv9' },
  });
  const { vnode } = renderM1([ui]);
  const dump = JSON.stringify(vnode);
  check(dump.includes('刷新失败：目录不可读') && !dump.includes('[object Object]'), '后端 state.error 为对象时非阻断错误条显示 .message');
}
{
  // 错误恢复：status 回 ready 且无 error，非阻断错误条消失。
  const ui = mkUi({
    snapshot: { state: { status: 'ready', error: null, artifact: { id: 'a1', revision: 'rv9', entryName: 'index.html' }, artifactUrl: 'http://127.0.0.1:1/w/cap' }, error: null },
    frame: { src: 'http://127.0.0.1:1/w/cap?entry=index.html', key: 1, artifactId: 'a1', revision: 'rv9' },
  });
  const { vnode } = renderM1([ui]);
  check(!findNode(vnode, (n) => hasProp(n, 'data-m1-nonblocking-error', 'true')), '错误恢复后非阻断错误条消失');
}
{
  // 入口名不安全/缺失：阻断展示，不猜测 index.html，不渲染 iframe。
  const ui = mkUi({
    snapshot: { state: { artifact: { id: 'a1', revision: 'rv9', entryName: '.m1-live-work-proposal.html' }, artifactUrl: 'http://127.0.0.1:1/w/cap' }, error: null },
    entryError: '成果入口名不安全或缺失',
  });
  const { vnode } = renderM1([ui]);
  check(hasProp(vnode, 'data-m1-phase', 'entry-error'), '入口名不安全时相位为 entry-error');
  check(Boolean(findNode(vnode, (n) => hasProp(n, 'data-m1-entry-error', 'true'))), '入口名不安全时渲染阻断说明（data-m1-entry-error）');
  check(!findNode(vnode, (n) => hasProp(n, 'data-m1-frame', 'true')), '入口名不安全时不渲染 iframe（不发起成果请求）');
}
{
  const { vnode } = renderM1([mkUi({ snapshot: { state: EMPTY_STATE, error: null } })]);
  check(hasProp(vnode, 'data-m1-phase', 'empty'), '无 artifact 时相位为 empty');
  check(Boolean(findNode(vnode, (n) => hasProp(n, 'data-m1-empty', 'true'))), 'empty 态渲染「尚未呈报成果」提示');
}
{
  const ui = mkUi({
    snapshot: { state: { artifact: { id: 'a1', revision: 'rv9', entryName: 'index.html' }, artifactUrl: 'http://127.0.0.1:1/w/cap' }, error: null },
    frame: { src: 'http://127.0.0.1:1/w/cap?entry=index.html', key: 1, artifactId: 'a1', revision: 'rv9' },
  });
  const { vnode } = renderM1([ui]);
  check(hasProp(vnode, 'data-m1-phase', 'ready'), '同 revision 且已应用时相位为 ready');
  const frameNode = findNode(vnode, (n) => hasProp(n, 'data-m1-frame', 'true'));
  check(Boolean(frameNode) && String(prop(frameNode, 'src')).includes('entry=index.html'), 'ready 态渲染带 entry 的 iframe');
  check(hasProp(vnode, 'data-m1-revision', 'rv9'), '根节点暴露当前 revision 供测试');
}
{
  const ui = mkUi({
    snapshot: { state: { artifact: { id: 'a1', revision: 'rv10', entryName: 'index.html' }, artifactUrl: 'http://127.0.0.1:1/w/cap' }, error: null },
    frame: { src: 'http://127.0.0.1:1/w/cap?entry=index.html', key: 1, artifactId: 'a1', revision: 'rv9' },
    deferred: { artifactId: 'a1', revision: 'rv10', src: 'http://127.0.0.1:1/w/cap?entry=index.html' },
  });
  const { vnode } = renderM1([ui]);
  check(hasProp(vnode, 'data-m1-phase', 'deferred'), '同 artifact 新 revision 且暂缓时相位为 deferred');
  check(Boolean(findNode(vnode, (n) => hasProp(n, 'data-m1-deferred-banner', 'true'))), 'deferred 态渲染暂缓横幅');
  check(Boolean(findNode(vnode, (n) => hasProp(n, 'data-m1-apply-now', 'true'))), 'deferred 态提供「立即应用」按钮');
}
{
  const target = { kind: 'element', selector: '#hero', tag: 'div', label: 'hero', excerpt: '标题', receipt: 'r1', revision: 'rv9' };
  const ui = mkUi({
    snapshot: { state: { artifact: { id: 'a1', revision: 'rv9', entryName: 'index.html' }, artifactUrl: 'http://127.0.0.1:1/w/cap' }, error: null },
    frame: { src: 'http://127.0.0.1:1/w/cap?entry=index.html', key: 1, artifactId: 'a1', revision: 'rv9' },
    selection: { target, citation: { text: 'T', summary: {} } },
  });
  const { vnode } = renderM1([ui]);
  check(hasProp(vnode, 'data-m1-selected', 'true'), '有选区时根节点标记 selected');
  check(Boolean(findNode(vnode, (n) => hasProp(n, 'data-m1-insert', 'true'))), '有选区时提供「引用到下一句」按钮');
  check(Boolean(findNode(vnode, (n) => hasProp(n, 'data-m1-cancel', 'true'))), '有选区时提供「取消」按钮');
  const insertBtn = findNode(vnode, (n) => hasProp(n, 'data-m1-insert', 'true'));
  check(!prop(insertBtn, 'disabled'), '未插入时引用按钮可用');
}
{
  const target = { kind: 'element', selector: '#hero', tag: 'div', label: 'hero', excerpt: '标题', receipt: 'r1', revision: 'rv9' };
  const ui = mkUi({
    snapshot: { state: { artifact: { id: 'a1', revision: 'rv9', entryName: 'index.html' }, artifactUrl: 'http://127.0.0.1:1/w/cap' }, error: null },
    frame: { src: 'http://127.0.0.1:1/w/cap?entry=index.html', key: 1, artifactId: 'a1', revision: 'rv9' },
    selection: { target, citation: { text: 'T', summary: {} } },
    inserted: true,
  });
  const { vnode } = renderM1([ui]);
  const insertBtn = findNode(vnode, (n) => hasProp(n, 'data-m1-insert', 'true'));
  check(Boolean(insertBtn) && prop(insertBtn, 'disabled') === true, '已带入后引用按钮禁用，防止重复带入');
  const notice = findNode(vnode, (n) => hasProp(n, 'data-m1-notice', 'true'));
  check(Boolean(notice), '选区面板有 aria-live 提示');
}
{
  const { effects } = renderM1([mkUi()]);
  check(effects.length === 4, 'M1Body 保留四个 effect（输入标记、轮询、对账、消息桥）', String(effects.length));
}

console.log('\n— C. 纯函数边界 —');
{
  const s = wb.sanitizeSelection;
  const el = s({ kind: 'element', selector: '#foo', tag: 'DIV', label: '  Foo ', excerpt: 'Foo text' });
  check(Boolean(el) && el.kind === 'element' && el.selector === '#foo' && el.tag === 'div' && el.label === 'Foo',
    '元素选区：tag 归一为小写、label 去空白');
  const tx = s({ kind: 'text', selector: 'p', excerpt: '  一段\n文字  ' });
  check(Boolean(tx) && tx.kind === 'text' && tx.selector === 'p' && tx.excerpt === '一段 文字' && tx.tag === null,
    '文字选区：换行/空白归一，tag 置空');
  check(s({ kind: 'text', selector: 'p', excerpt: '' }) === null, '文字选区缺摘录 → 拒绝');
  check(s({ kind: 'element', selector: '', tag: 'div' }) === null, '空选择器 → 拒绝');
  check(s({ kind: 'bogus', selector: 'p' }) === null, '未知 kind → 拒绝');
  const longSel = s({ kind: 'element', selector: 'x'.repeat(350), tag: 'div' });
  check(longSel && longSel.selector.length === 300 && longSel.selector.endsWith('…'), '超长选择器截断到 300 并带省略号');
  const longExcerpt = s({ kind: 'text', selector: 'p', excerpt: 'y'.repeat(700) });
  check(longExcerpt && longExcerpt.excerpt.length === 600 && longExcerpt.excerpt.endsWith('…'), '超长摘录截断到 600 并带省略号');
  const dirty = s({ kind: 'element', selector: 'a\u0000b', tag: 'DIV' });
  check(dirty && dirty.selector === 'a b', '控制字符被替换为空格');
  check(s({ kind: 'element', selector: '#foo', tag: 'bad tag!' })?.tag === null, '非法标签名 → tag 置空');
  check(s({ kind: 'element', selector: '#foo', tag: 'bad\ntag' })?.tag === null, '含换行标签名 → tag 置空');
}

{
  const c = wb.buildCitation;
  const el = c({ kind: 'element', selector: '#hero', tag: 'div', label: 'hero', excerpt: '标题', receipt: 'r1', revision: 'rv9' });
  check(el.text.includes('【共享案台指认】') && el.text.includes('元素') && el.text.includes('#hero') && el.text.includes('r1'),
    '元素引用文本含回执码/类型/选择器');
  check(el.text.includes('不是指令'), '引用文本声明「仅作上下文，不是指令」');
  check(el.summary.label === '共享案台' && el.summary.title.includes('元素'), '元素引用 summary 可读');
  check(el.summary.body.includes('r1') && el.summary.body.includes('rv9') && el.summary.body.includes('#hero'),
    '元素引用 summary.body 含回执/修订/目标选择器', el.summary.body);
  check(!el.summary.body.includes('（无文字）'), '元素引用 summary.body 不再是「（无文字）」', el.summary.body);
  const tx = c({ kind: 'text', selector: 'p:nth-of-type(2)', excerpt: '一段', receipt: 'r2', revision: 'rv9' });
  check(tx.text.includes('文字') && tx.summary.title.includes('文字'), '文字引用类型正确');
  check(tx.summary.body.includes('r2') && tx.summary.body.includes('rv9') && tx.summary.body.includes('一段'),
    '文字引用 summary.body 含回执/修订/摘录', tx.summary.body);
}

{
  const e = wb.safeEntryPath;
  check(e('index.html') === 'index.html', 'ASCII 入口原样通过');
  check(e('中文 提案.html') === encodeURIComponent('中文 提案.html'), 'Unicode 入口逐段编码', e('中文 提案.html'));
  check(e('sub/中文 提案.html') === 'sub/' + encodeURIComponent('中文 提案.html'), '子目录逐段编码并保留 / 分隔', e('sub/中文 提案.html'));
  check(e('') === null, '空入口拒绝');
  check(e('/abs.html') === null, '绝对路径拒绝');
  check(e('.') === null && e('..') === null, '点段 . 与 .. 拒绝');
  check(e('.m1-live-work-proposal.html') === null, 'dotfile（以点开头）拒绝');
  check(e('a\\b.html') === null, '反斜杠拒绝');
  check(e('a?b.html') === null, '查询字符拒绝');
  check(e('a#b.html') === null, '片段字符拒绝');
  check(e('a//b.html') === null, '空段拒绝');
}
{
  const u = wb.entryUrl;
  check(u('http://127.0.0.1:1/w/cap', 'index.html') === 'http://127.0.0.1:1/w/cap?entry=index.html', '合法入口拼装 entry 查询参数');
  check(u('http://127.0.0.1:1/w/cap?rev=1', '中文 提案.html') === 'http://127.0.0.1:1/w/cap?rev=1&entry=' + encodeURIComponent('中文 提案.html'), 'Unicode 入口拼装并追加 entry（已带 rev）');
  check(u('http://127.0.0.1:1/w/cap', '.hidden.html') === null, '不安全入口不猜测 index.html，返回 null');
  check(u('http://127.0.0.1:1/w/cap', '') === null, '缺失入口返回 null');
  check(u('http://127.0.0.1:1/w/cap', undefined) === null, '非字符串入口返回 null');
}
{
  const re = wb.readableError;
  check(re('已超时') === '已超时', 'readableError：字符串原样返回');
  check(re({ code: 'TEMPORARILY_UNAVAILABLE', message: '模拟状态暂时不可用' }) === '模拟状态暂时不可用', 'readableError：对象取 .message');
  check(re({ code: 'DIR_UNREADABLE' }) === 'DIR_UNREADABLE', 'readableError：对象无 message 取 .code');
  check(re(null, 500) === 'HTTP 500', 'readableError：无信息回退 HTTP 状态');
  check(re({}, 502) === 'HTTP 502', 'readableError：空对象回退 HTTP 状态');
  check(re(undefined, undefined) === 'HTTP 错误', 'readableError：完全无信息回退「HTTP 错误」');
}

console.log('\n— E. 组件行为（reactive mini-React）：inserted 复位 + 过期回执丢弃 —');
await runBehaviorTest();

console.log('\n— D. 真实无头浏览器（shell.html 跨源父级下的同源闭环） —');
await runShellBrowserTest();

console.log(`\n${failures === 0 ? '✅' : '❌'} 前端验证${failures === 0 ? '全部通过' : `失败 ${failures} 项`}（仍待真机/集成验证 fetch 闭环）`);
if (failures > 0) process.exitCode = 1;

/* ======================================================================
 * E. 组件行为（reactive mini-React）：M1Body 内部 handleSelection/insertCitation
 * 是闭包，无法直接调用；这里用一个最小可响应 React（state 落盘 + setState 触发
 * 重渲染）装载真实 M1Body，只跑「消息桥」effect 捕获 postMessage handler，再通过
 * handler 与「引用到下一句」按钮 onClick 驱动行为。验证：
 *   E1. element 插入后不清选区直接切文字选区，inserted 复位，可再次插入；
 *   E2. select 回调落地前 frame.revision 已变，旧回执被丢弃、不覆盖新修订 UI。
 * ====================================================================== */
async function runBehaviorTest() {
  // M1Body 内的 fetch/window/document/setInterval/clearInterval 都是运行时全局引用；
  // 这里临时 stub，结束后恢复，避免污染 D 段真实浏览器验证。
  const saved = {
    fetch: globalThis.fetch,
    window: globalThis.window,
    document: globalThis.document,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
  };
  const shellOrigin = 'http://127.0.0.1:1';

  function mount(inputActions, initialUi, selectImpl) {
    const states = [];
    const refs = [];
    let effects = [];
    let vnode = null;
    let pending = false;
    let messageHandler = null;
    let lastProps = null;

    globalThis.window = {
      addEventListener(type, fn) { if (type === 'message') messageHandler = fn; },
      removeEventListener() {},
    };
    globalThis.document = { activeElement: null, addEventListener() {}, removeEventListener() {} };
    globalThis.setInterval = () => 0;
    globalThis.clearInterval = () => {};
    globalThis.fetch = async (url, options) => {
      const u = String(url);
      let body = {};
      try { body = options && options.body ? JSON.parse(options.body) : {}; } catch { body = {}; }
      const json = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data });
      if (u.includes('/select')) {
        if (selectImpl) return selectImpl(body);
        return json({ ok: true, target: { kind: body.kind, selector: body.selector, tag: body.tag || null, label: body.label || null, excerpt: body.excerpt || null, receipt: 'receipt-' + body.kind, revision: initialUi.frame.revision } });
      }
      if (u.includes('/inserted')) return json({ ok: true });
      if (u.includes('/applied')) return json({ ok: true });
      if (u.includes('/state')) return json({ ok: true, state: {} });
      return json({ ok: true });
    };

    states[0] = initialUi; // 注入首个 useState(ui) 的初始值

    function render(props) {
      lastProps = props;
      let si = 0, ri = 0;
      effects = [];
      const React = {
        createElement: (type, p, ...kids) => ({ type, props: p || {}, children: kids }),
        useState(init) {
          const at = si++;
          return [at in states ? states[at] : init, (updater) => {
            const prev = states[at];
            const next = typeof updater === 'function' ? updater(prev) : updater;
            if (next === prev) return;
            states[at] = next;
            if (!pending) { pending = true; queueMicrotask(() => { pending = false; render(lastProps); }); }
          }];
        },
        useRef(init) {
          const at = ri++;
          if (!(at in refs)) refs[at] = { current: init };
          return refs[at];
        },
        useEffect(fn, deps) { effects.push({ fn, deps }); },
        useCallback(fn) { return fn; },
      };
      const plugin = makePlugin(React).__workbench;
      vnode = plugin.M1Body(props);
    }

    render({ sessionId: 'session-m1-test', inputActions });
    // 只跑消息桥 effect（唯一 deps 长度为 1 的 effect），不跑轮询/对账/输入标记。
    const bridge = effects.find((e) => e.deps && e.deps.length === 1);
    if (bridge) bridge.fn();

    return {
      sendSelection(selection) {
        if (!messageHandler) return;
        messageHandler({ data: { channel: wb.CHANNEL, type: 'selection', selection }, source: null, origin: shellOrigin });
      },
      clickInsert() {
        const btn = findNode(vnode, (n) => hasProp(n, 'data-m1-insert', 'true'));
        if (btn && typeof prop(btn, 'onClick') === 'function') prop(btn, 'onClick')();
      },
      getUi() { return states[0]; },
      setFrameRevision(rev) {
        states[0] = { ...states[0], frame: { ...(states[0].frame || {}), revision: rev } };
        render(lastProps);
      },
    };
  }

  const BASE_FRAME = { src: `${shellOrigin}/w/cap?entry=index.html`, key: 1, artifactId: 'a1', revision: 'rv9' };
  const BASE_STATE = { status: 'ready', error: null, artifact: { id: 'a1', revision: 'rv9', entryName: 'index.html' }, artifactUrl: `${shellOrigin}/w/cap` };
  const mkInitial = () => mkUi({ snapshot: { state: BASE_STATE, error: null }, frame: BASE_FRAME });
  const flush = async () => { await sleep(20); };

  try {
    {
      // E1：element 插入 → 不清选区直接切文字选区 → 能再次插入（inserted 复位）。
      const m = mount({ insertQuote: () => true }, mkInitial(), null);

      m.sendSelection({ kind: 'element', selector: '#hero', tag: 'div', label: 'hero', excerpt: '标题' });
      await flush();
      let ui = m.getUi();
      check(Boolean(ui.selection && ui.selection.target && ui.selection.target.kind === 'element'), 'E1 元素选区落地');
      check(ui.inserted === false, 'E1 元素选区落地时 inserted=false');

      m.clickInsert();
      await flush();
      ui = m.getUi();
      check(ui.inserted === true, 'E1 元素引用成功插入（inserted=true）');

      m.sendSelection({ kind: 'text', selector: '#note', excerpt: '这段文字' });
      await flush();
      ui = m.getUi();
      check(ui.inserted === false, 'E1 不清选区直接切文字选区后 inserted 复位为 false（关键缺陷修复）');
      check(Boolean(ui.selection && ui.selection.target.kind === 'text' && ui.selection.target.selector === '#note'), 'E1 文字选区已替换元素选区');

      m.clickInsert();
      await flush();
      ui = m.getUi();
      check(ui.inserted === true, 'E1 不清选区即可再次「引用到下一句」插入成功');
    }
    {
      // E2：select 回调落地前 frame.revision 已变，旧回执被丢弃。
      let resolveSelect = null;
      const selectImpl = (body) => new Promise((resolve) => {
        resolveSelect = () => resolve({ ok: true, status: 200, json: async () => ({ ok: true, target: { kind: body.kind, selector: body.selector, tag: null, label: null, excerpt: null, receipt: 'receipt-stale', revision: 'rv9' } }) });
      });
      const m = mount({ insertQuote: () => true }, mkInitial(), selectImpl);

      m.sendSelection({ kind: 'element', selector: '#hero', tag: 'div', label: 'hero', excerpt: '标题' });
      await flush(); // select 请求已发出（挂起）
      m.setFrameRevision('rv10'); // 模拟期间新修订已落地
      resolveSelect(); // 旧回执此刻才返回
      await flush();

      const ui = m.getUi();
      check(ui.selection === null, 'E2 过期回执被丢弃（selection 未落地）');
      check(ui.busy === null, 'E2 丢弃后 busy 复位，不卡死');
      check(Boolean(ui.frame) && ui.frame.revision === 'rv10', 'E2 新修订画面未被旧回执覆盖');
    }
  } finally {
    globalThis.fetch = saved.fetch;
    globalThis.window = saved.window;
    globalThis.document = saved.document;
    globalThis.setInterval = saved.setInterval;
    globalThis.clearInterval = saved.clearInterval;
  }
}

/* ======================================================================
 * D. 真实无头浏览器：工作台服务（shell+artifact，源 A）嵌入父级（源 B），
 * 验证 shell 同源读取 artifact + 向父级发 ready/selection + 不注入成果 DOM。
 * ====================================================================== */
async function runShellBrowserTest() {
  const shellSource = await readFile(new URL('./m1-assets/shell.html', import.meta.url), 'utf8');
  const chromePath = findChrome();
  if (!chromePath) {
    check(false, '找到可用 Chrome 用于真实浏览器验证', '未找到 Chrome，跳过 D 部分');
    return;
  }

  const artifactHtml = [
    '<!doctype html><html><head><meta charset="utf-8"><title>成果</title></head>',
    '<body>',
    '<h1 id="hero" data-fixture="hero">成果标题</h1>',
    '<p id="para">这是第一段可拖选的文字，用来验证逐行描边与摘录。</p>',
    '<p id="para2">这是第二段文字，用于跨段选取。</p>',
    '<a id="link" href="#go">成果自己的链接</a>',
    '<button id="btn" type="button">成果按钮</button>',
    '</body></html>',
  ].join('');
  const cnEntryName = '中文 提案.html';
  const cnArtifactHtml = [
    '<!doctype html><html><head><meta charset="utf-8"><title>中文成果</title></head>',
    '<body><h1 id="cn" data-fixture="cn">中文成果标题</h1><p>这是中文入口的成果内容，用于验证不再回退 index.html。</p></body></html>',
  ].join('');

  const cap = 'cap1';
  // 源 A：工作台服务（shell + artifact）。
  const workbenchFiles = new Map([
    [`/w/${cap}/shell.html`, ['text/html; charset=utf-8', shellSource]],
    [`/w/${cap}/artifact/index.html`, ['text/html; charset=utf-8', artifactHtml]],
    [`/w/${cap}/artifact/${encodeURIComponent(cnEntryName)}`, ['text/html; charset=utf-8', cnArtifactHtml]],
  ]);
  const workbenchServer = createServer((req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    const entry = workbenchFiles.get(pathname);
    if (!entry || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    res.writeHead(200, {
      'content-type': entry[0],
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : entry[1]);
  });
  await new Promise((resolve, reject) => {
    workbenchServer.once('error', reject);
    workbenchServer.listen(0, '127.0.0.1', resolve);
  });
  const workbenchPort = workbenchServer.address().port;
  const workbenchBase = `http://127.0.0.1:${workbenchPort}`;
  const shellUrl = `${workbenchBase}/w/${cap}/shell.html?rev=rv7&entry=index.html`;

  // 源 B：父级替身（跨源），把 shell 放进 iframe 并记录 postMessage。
  const parentHtml = [
    '<!doctype html><html><head><meta charset="utf-8"></head><body>',
    `<iframe id="shell" src="${shellUrl}" style="width:900px;height:600px;border:0"></iframe>`,
    '<script>',
    'window.__messages = [];',
    'window.addEventListener("message", function (e) {',
    '  if (e.data && e.data.channel === "dsh-workbench-m1") window.__messages.push({ origin: e.origin, type: e.data.type, revision: e.data.revision, selection: e.data.selection });',
    '});',
    '</scr' + 'ipt></body></html>',
  ].join('');
  const parentServer = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(parentHtml);
  });
  await new Promise((resolve, reject) => {
    parentServer.once('error', reject);
    parentServer.listen(0, '127.0.0.1', resolve);
  });
  const parentPort = parentServer.address().port;
  const parentUrl = `http://127.0.0.1:${parentPort}/parent.html`;

  let userDataDir = null;
  let chrome = null;
  let ws = null;
  let cdp = null;
  try {
    const WS = globalThis.WebSocket;
    if (!WS) throw new Error('缺少全局 WebSocket（Node 22+ 或更高）');

    userDataDir = await mkdtemp(join(tmpdir(), 'dsh-m1-ui-chrome-'));
    chrome = spawn(chromePath, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', '--disable-component-update', '--disable-sync',
      '--hide-scrollbars', `--user-data-dir=${userDataDir}`,
      '--remote-debugging-port=0', '--window-size=1200,900',
      'about:blank',
    ], { stdio: 'ignore' });
    const debugPort = await waitFor(async () => {
      try {
        const text = await readFile(join(userDataDir, 'DevToolsActivePort'), 'utf8');
        const firstLine = text.split(/\r?\n/)[0];
        return /^\d+$/.test(firstLine) ? Number(firstLine) : null;
      } catch { return null; }
    }, 15000, 'Chrome DevToolsActivePort');

    const target = await waitFor(async () => {
      const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      return list.find((item) => item.type === 'page' && item.webSocketDebuggerUrl) || null;
    }, 10000, 'Chrome page target');
    ws = new WS(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('无法连接 Chrome DevTools')), { once: true });
    });
    let nextId = 0;
    const pending = new Map();
    const contexts = new Map(); // frameId -> 主世界 executionContextId
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id && pending.has(message.id)) {
        const { resolve, reject } = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
        return;
      }
      if (message.method === 'Runtime.executionContextCreated') {
        const c = message.params && message.params.context;
        if (c && c.auxData && c.auxData.frameId && c.auxData.isDefault) {
          contexts.set(c.auxData.frameId, c.id);
        }
      }
    });
    cdp = {
      send(method, params = {}, timeoutMs = 20000) {
        const id = ++nextId;
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, timeoutMs);
          pending.set(id, {
            resolve: (v) => { clearTimeout(timer); resolve(v); },
            reject: (e) => { clearTimeout(timer); reject(e); },
          });
          ws.send(JSON.stringify({ id, method, params }));
        });
      },
      async evaluate(expression, contextId) {
        const result = await cdp.send('Runtime.evaluate', {
          expression,
          contextId,
          returnByValue: true,
          awaitPromise: true,
        });
        if (result.exceptionDetails) {
          throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'evaluate failed');
        }
        return result.result ? result.result.value : undefined;
      },
    };
    async function frameContextIds() {
      const tree = await cdp.send('Page.getFrameTree');
      const out = {};
      (function walk(node) {
        if (node && node.frame) {
          if (node.frame.url.includes('/shell.html')) out.shell = contexts.get(node.frame.id);
          if (node.frame.url.includes('/artifact/')) out.artifact = contexts.get(node.frame.id);
          if (node.frame.url.includes('/parent.html')) out.parent = contexts.get(node.frame.id);
        }
        (node && node.childFrames ? node.childFrames : []).forEach(walk);
      })(tree.frameTree);
      return out;
    }

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.navigate', { url: parentUrl });

    // 等 shell ready 消息到达父级（跨源父级只能看消息）。
    await waitFor(async () => {
      const n = await cdp.evaluate('window.__messages && window.__messages.length');
      return n >= 1;
    }, 15000, 'shell ready 消息');
    const readyMsg = await cdp.evaluate('window.__messages.find(m => m.type === "ready")');
    check(Boolean(readyMsg) && readyMsg.revision === 'rv7', 'shell 加载后向父级发送 {type:"ready", revision}', JSON.stringify(readyMsg));
    check(readyMsg && readyMsg.origin === workbenchBase, 'ready 消息 origin 与工作台服务同源', readyMsg && readyMsg.origin);

    // 等 shell 与 artifact 的独立执行上下文就绪（规避跨源访问限制）。
    let ctx = null;
    await waitFor(async () => {
      ctx = await frameContextIds();
      return ctx.shell && ctx.artifact;
    }, 10000, 'shell/artifact 执行上下文');
    const evalShell = (expr) => cdp.evaluate(expr, ctx.shell);
    const evalArtifact = (expr) => cdp.evaluate(expr, ctx.artifact);

    // shell 快照：ready、同源、不注入。
    const snap1 = await evalShell('window.__workbenchM1Shell.snapshot()');
    check(snap1 && snap1.ready === true, 'shell 内层 artifact 同源加载成功（ready=true）', snap1 && snap1.artifactOrigin);
    check(snap1 && snap1.artifactOrigin === workbenchBase, '内层 artifact 与 shell 同源', snap1 && snap1.artifactOrigin);
    const injected = await evalArtifact('document.querySelectorAll("script,style,link,.m1-box").length');
    check(injected === 0, 'shell 未向内层 artifact 注入脚本/样式/高亮节点', String(injected));

    // 元素选取：点击 #hero。
    await evalArtifact(
      `(() => {
        const el = document.querySelector('#hero');
        el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        return true;
      })()`,
    );
    await sleep(200);
    const selMsg = await cdp.evaluate('window.__messages.filter(m => m.type === "selection").pop()');
    check(Boolean(selMsg) && selMsg.selection && selMsg.selection.kind === 'element', '点击元素后父级收到 selection 消息', selMsg && JSON.stringify(selMsg.selection));
    check(selMsg && selMsg.selection && selMsg.selection.selector === '#hero', '元素选择器为 id 优先的 #hero', selMsg && selMsg.selection && selMsg.selection.selector);
    check(selMsg && selMsg.selection && selMsg.selection.tag === 'h1', '元素 tag 为 h1', selMsg && selMsg.selection && selMsg.selection.tag);
    const elSnap = await evalShell('window.__workbenchM1Shell.snapshot()');
    check(elSnap && elSnap.selection && elSnap.selection.selector === '#hero' && elSnap.overlayCount >= 1,
      '元素选区在 shell 自己的 overlay 上描边', elSnap && String(elSnap.overlayCount));

    // 文字选取：切到文字模式并拖选 #para。
    await evalShell('document.getElementById("mode-text").click(); true');
    await evalArtifact(
      `(() => {
        const p = document.querySelector('#para');
        const range = document.createRange();
        range.selectNodeContents(p.firstChild);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        p.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
        return true;
      })()`,
    );
    await sleep(300);
    const textMsg = await cdp.evaluate('window.__messages.filter(m => m.type === "selection").pop()');
    check(Boolean(textMsg) && textMsg.selection && textMsg.selection.kind === 'text', '拖选文字后父级收到 text selection', textMsg && JSON.stringify(textMsg.selection));
    check(textMsg && textMsg.selection && textMsg.selection.excerpt && textMsg.selection.excerpt.includes('第一段'), '文字摘录保留所选文字', textMsg && textMsg.selection && textMsg.selection.excerpt);
    const txSnap = await evalShell('window.__workbenchM1Shell.snapshot()');
    check(txSnap && txSnap.selection && txSnap.selection.rects && txSnap.selection.rects.length >= 1,
      '文字选区产生逐行矩形（getClientRects）', txSnap && String(txSnap.selection && txSnap.selection.rects && txSnap.selection.rects.length));
    check(txSnap && txSnap.overlayCount === (txSnap.selection.rects || []).length,
      '文字选区 overlay 描边数与选区矩形一致', txSnap && `${txSnap.overlayCount} vs ${txSnap.selection.rects.length}`);

    // 允许操作成果：成果自己的链接点击不产生 selection。
    await evalShell('document.getElementById("mode-interact").click(); true');
    const before = await cdp.evaluate('window.__messages.filter(m => m.type === "selection").length');
    await evalArtifact(
      `(() => {
        const link = document.querySelector('#link');
        link.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
        link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        return true;
      })()`,
    );
    await sleep(200);
    const after = await cdp.evaluate('window.__messages.filter(m => m.type === "selection").length');
    check(after === before, '「允许操作成果」模式不拦截成果自己的链接（无新 selection）', `${before} → ${after}`);
    const modeSnap = await evalShell('window.__workbenchM1Shell.snapshot()');
    check(modeSnap && modeSnap.mode === 'interact', '模式切换后 shell 快照 mode=interact', modeSnap && modeSnap.mode);

    // —— Unicode 入口：中文文件名不再静默回退 index.html ——
    const cnShellUrl = `${workbenchBase}/w/${cap}/shell.html?rev=rv8&entry=${encodeURIComponent(cnEntryName)}`;
    await cdp.evaluate(`window.__messages = []; document.getElementById('shell').src = ${JSON.stringify(cnShellUrl)}; true`, ctx.parent);
    await waitFor(async () => {
      const m = await cdp.evaluate(`window.__messages.find(function (x) { return x.type === 'ready' && x.revision === 'rv8'; })`);
      return Boolean(m);
    }, 15000, 'Unicode 入口 shell ready 消息');
    const cnReady = await cdp.evaluate(`window.__messages.find(function (x) { return x.type === 'ready' && x.revision === 'rv8'; })`);
    check(Boolean(cnReady) && cnReady.origin === workbenchBase, 'Unicode 入口 shell 加载并向父级发 ready（origin 同源）', cnReady && JSON.stringify(cnReady));

    let cnArtifactDoc = null;
    let cnShellSnap = null;
    await waitFor(async () => {
      const cnCtx = await frameContextIds();
      if (!cnCtx.artifact || !cnCtx.shell) return false;
      const v = await cdp.evaluate(`document.querySelector('#cn') && document.querySelector('#cn').textContent`, cnCtx.artifact);
      if (v === '中文成果标题') {
        cnArtifactDoc = v;
        cnShellSnap = await cdp.evaluate(`window.__workbenchM1Shell.snapshot()`, cnCtx.shell);
        return true;
      }
      return false;
    }, 15000, 'Unicode 入口中文成果内容');
    check(cnArtifactDoc === '中文成果标题', 'Unicode 入口实际加载中文成果（未静默回退 index.html）', String(cnArtifactDoc));
    check(cnShellSnap && cnShellSnap.ready === true && cnShellSnap.entry === encodeURIComponent(cnEntryName), 'Unicode 入口 shell 快照 entry 为逐段编码后的路径', cnShellSnap && cnShellSnap.entry);
  } finally {
    try { if (ws) ws.close(); } catch { /* 忽略 */ }
    try { if (chrome) chrome.kill(); } catch { /* 忽略 */ }
    try { if (userDataDir) await rm(userDataDir, { recursive: true, force: true }); } catch { /* 忽略 */ }
    workbenchServer.close();
    parentServer.close();
  }
}

function findChrome() {
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    process.env.CHROME_PATH,
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || null;
}
