// M6b 单一共享案台：一个产品页签、一个客户端评审状态归属、dock 进入批注模式。
// 离线验证只加载真实 client-m2.js 模块工厂，不启动 DSH、不读写用户成果。
import { readFileSync, existsSync } from 'node:fs';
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
function eq(actual, expected, label) {
  ok(actual === expected, label, `期望 ${JSON.stringify(expected)} 实际 ${JSON.stringify(actual)}`);
}

const client = readFileSync(new URL('./client-m2.js', import.meta.url), 'utf8');
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const reviewRoot = new URL('../dsh-review-workbench/', import.meta.url);
const reviewPkg = JSON.parse(readFileSync(new URL('package.json', reviewRoot), 'utf8'));

// 1. 入口只属于共享案台；评审包不再发布 DSH 客户端。
ok(pkg.exports['./client'] === './client-m2.js', '生产客户端入口仍是共享案台 client-m2.js');
ok(!reviewPkg.exports['./client'], '评审包不再导出独立 DSH 客户端');
ok(!reviewPkg.dsh || !reviewPkg.dsh.client, '评审包不再由 DSH 作为客户端插件加载');
ok(!existsSync(new URL('client.js', reviewRoot)), '独立评审客户端构建产物已删除');
ok(!existsSync(new URL('src/client-core.js', reviewRoot)), '独立评审客户端源码已移除');

// 2. 加载真实模块工厂，检查注册和单一状态归属。
const sandbox = {
  window: { __ModuleLoader__: { load(def) { sandbox.def = def; } } },
  console, URL, Date, setTimeout, clearTimeout, setInterval, clearInterval,
};
vm.runInNewContext(client, sandbox, { filename: 'client-m2.js' });
ok(sandbox.def && sandbox.def.id === '@local/dsh-workbench', '客户端仍以共享案台模块 id 加载');
const fakeReact = {
  createElement: () => ({}), useRef: () => ({}), useState: (v) => [v, () => {}],
  useCallback: (f) => f, useEffect: () => {}, useMemo: (f) => f(), useReducer: (r, v) => [v, () => {}],
};
const mod = sandbox.def.factory((name) => {
  if (name === 'react') return fakeReact;
  throw new Error('unexpected require ' + name);
});
const m2 = mod.__workbenchM2;
ok(m2 && m2.review, '共享案台客户端导出评审状态边界');

const registrations = [];
const effects = [];
const fakeCtx = {
  sidebarRightTabs: {
    register(def) { registrations.push({ type: 'tab', ...def }); return () => {}; },
  },
  slots: {
    inject(name, fn) { return fn(); },
    register(sel, component) { registrations.push({ type: 'slot', ...sel, component }); return () => {}; },
  },
  sidebarRight: { mounted: null, openTab() {} },
  effect(fn) { const dispose = fn(); effects.push(dispose); return () => {}; },
};
mod.apply(fakeCtx);
const tabs = registrations.filter((r) => r.type === 'tab');
eq(tabs.length, 1, '右栏只注册一个共享案台产品页签');
eq(tabs[0].kind, 'workbench', '唯一页签仍是共享案台 kind');
eq(tabs[0].title(), '共享案台', '唯一页签标题仍是共享案台');
const docks = registrations.filter((r) => r.type === 'slot' && r.name === 'conversation.input.dock');
eq(docks.length, 1, '输入区只注册一个共享案台批注 dock');
ok(typeof docks[0].component === 'function', '批注 dock 由共享案台客户端提供组件');
ok(docks[0].id.startsWith('dsh-workbench:'), '批注 dock 归属共享案台');
ok(!registrations.some((r) => r.kind === 'dsh-review-workbench-review' || r.id === 'dsh-review-workbench:review'),
  '不再注册第二张「共享案台评审」页签');
ok(sandbox.window.__dshWorkbenchReview && sandbox.window.__dshReviewWorkbench === sandbox.window.__dshWorkbenchReview,
  '对外诊断入口由共享案台提供，旧脚本别名指向同一对象');
eq(sandbox.window.__dshWorkbenchReview.tabKind, 'workbench', '诊断入口打开的是共享案台页签');
for (const dispose of effects) { try { if (typeof dispose === 'function') dispose(); } catch { /* 清理 */ } }

// 3. 评审状态由核心客户端按会话/成果拥有，旧快照不能覆盖已应用权威状态。
const api = m2.review;
ok(api && typeof api.getSnapshot === 'function' && typeof api.acceptSnapshot === 'function', '提供单一 review store 读写边界');
const initial = {
  notes: [{ id: 'n1', changeStatus: 'ready', change: { baseRevision: 'rv-a', edits: [{ oldText: 'a', newText: 'b' }] } }],
  batches: [{ id: 'b1', noteIds: ['n1'], status: 'replied' }],
  writeback: { canUndo: false, last: null },
};
api.acceptSnapshot('s1', 'wb-a', initial);
ok(api.getSnapshot('s1', 'wb-a') && api.getSnapshot('s1', 'wb-a').notes.length === 1, '按会话+成果保存评审快照');
eq(api.getSnapshot('s1', 'wb-b'), null, '不同成果的评审状态不会串用');
eq(api.getSnapshot('s2', 'wb-a'), null, '不同会话的评审状态不会串用');
api.acceptSnapshot('s1', 'wb-a', {
  notes: [{ id: 'n1', changeStatus: 'ready', changeMessage: '旧壳回声' }],
  batches: [],
  writeback: { canUndo: false, last: null },
});
let current = api.getSnapshot('s1', 'wb-a');
eq(current.notes[0].changeStatus, 'ready', '未应用前仍允许最新快照更新批注');
current.notes[0].changeStatus = 'applied';
current.notes[0].appliedRevision = 'rv-b';
current.notes[0].changeMessage = '已写回入口 HTML。';
current.writeback = { canUndo: true, last: { id: 'wr-1', status: 'applied' } };
api.acceptSnapshot('s1', 'wb-a', {
  notes: [{ id: 'n1', changeStatus: 'ready', change: { baseRevision: 'rv-a', edits: [] } }],
  batches: [{ id: 'b1', noteIds: ['n1'], status: 'replied' }],
  writeback: { canUndo: false, last: null },
});
current = api.getSnapshot('s1', 'wb-a');
eq(current.notes[0].changeStatus, 'applied', '旧壳回声不能把已应用批注覆盖回 ready');
eq(current.notes[0].appliedRevision, 'rv-b', '已应用修订由核心状态保留');
eq(current.writeback.last.id, 'wr-1', '已写回凭据由核心状态保留');
ok(current.notes[0] !== initial.notes[0], '写入的是独立快照而非调用方对象引用');

// 4. dock 的「进入批注」是同一案台的模式请求，不是第二张页签。
const shown = [];
const opened = [];
const dockCtx = {
  conversation: null,
};
const seq1 = api.requestMode('s1');
eq(api.getModeRequest('s1'), seq1, 'dock 可请求指定会话进入批注模式');
ok(seq1 > 0, '模式请求带单调序号，重复点击也会触发');
const seq2 = api.requestMode('s1');
ok(seq2 > seq1, '重复进入批注仍产生新请求');
api.clearModeRequest('s1');
eq(api.getModeRequest('s1'), 0, '进入批注后模式请求可消费');
eq(api.getModeRequest('s2'), 0, '一个会话的模式请求不影响其他会话');

// 5. 评审壳地址来自同一个已显示成果地址，仍使用同源 shell 路由。
const reviewUrl = api.reviewUrlFor('http://wb-abcd.localhost:45831/token/__wb_shell__/shell.html?rev=rv-a&entry=index.html');
ok(reviewUrl && reviewUrl.includes('/__wb_shell__/review.html?rev=rv-a&entry=index.html'), '批注模式从当前显示修订推导同源评审壳地址');
eq(api.reviewUrlFor('https://example.com/evil.html'), null, '不把任意地址改写为评审壳');
const contentUrl = api.artifactContentUrlFor('http://wb-abcd.localhost:45831/token/__wb_shell__/shell.html?rev=rv-a', { entryName: 'index.html' });
ok(contentUrl && contentUrl.includes('/token/index.html?wb-shell=1'), '批注内嵌成果仍指向同源真实入口');

// 6. 一次应用写回后，后续外源状态仍由唯一 store 消费；HTML 中不再出现第二个 tab 注册。
ok(!client.includes("title: () => '共享案台评审'"), '共享案台客户端不再出现「共享案台评审」产品页签标题');
ok(!client.includes('id: REVIEW_TAB_ID'), '评审页签类型不再注册');
ok(!client.includes('REVIEW_TAB_KIND'), '遗留评审页签 kind 不再参与入口');
ok(client.includes(`id: '@local/dsh-review-workbench'` ) === false, '核心客户端不加载第二个评审客户端模块');

if (!process.exitCode) console.log(`✅ M6b 单一共享案台离线验证通过（${passed} 项）`);
