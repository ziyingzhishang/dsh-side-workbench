// M6d 单一共享画布：无顶部标题行；选区后直接就地编辑批注；批注后案台旁出现入口，批注层按需高度。
// M6b 的单一 store 与同源地址契约继续回归。离线验证不启动 DSH、不读写用户成果。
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
const reviewCore = readFileSync(new URL('src/review-shell-core.js', reviewRoot), 'utf8');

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
// R1-4：默认不再暴露调试全局；本段要断言旧脚本别名，需显式打开研发诊断开关。
ok(!('__dshWorkbenchReview' in sandbox.window) && !('__dshReviewWorkbench' in sandbox.window),
  'M6d 默认未开启调试开关时不暴露诊断全局');
sandbox.window.__DSH_WORKBENCH_DEBUG__ = true;
mod.apply(fakeCtx);
const tabs = registrations.filter((r) => r.type === 'tab');
eq(tabs.length, 1, '右栏只注册一个共享案台产品页签');
eq(tabs[0].kind, 'workbench', '唯一页签仍是共享案台 kind');
eq(tabs[0].title(), '共享案台', '唯一页签标题仍是共享案台');
const docks = registrations.filter((r) => r.type === 'slot' && r.name === 'conversation.input.dock');
eq(docks.length, 0, 'M6c 不再向输入区 dock 插槽注册底部批注入口');
ok(!registrations.some((r) => r.type === 'slot' && String(r.id || '').includes('review')), '评审客户端也不再向其他 DSH 插槽注册第二轮 UI');
ok(!client.includes('conversation.input.dock'), '共享案台客户端不再引用输入区 dock 插槽');
ok(!client.includes('data-dsh-review-dock') && !client.includes('ReviewWorkbenchDock'), '旧底部批注 dock 的组件与标记已移除');
ok(!registrations.some((r) => r.kind === 'dsh-review-workbench-review' || r.id === 'dsh-review-workbench:review'),
  '不再注册第二张「共享案台评审」页签');
ok(sandbox.window.__dshWorkbenchReview && sandbox.window.__dshReviewWorkbench === sandbox.window.__dshWorkbenchReview,
  '对外诊断入口由共享案台提供，旧脚本别名指向同一对象');
eq(sandbox.window.__dshWorkbenchReview.tabKind, 'workbench', '诊断入口打开的是共享案台页签');
for (const dispose of effects) { try { if (typeof dispose === 'function') dispose(); } catch { /* 清理 */ } }
ok(!('__dshWorkbenchReview' in sandbox.window) && !('__dshReviewWorkbench' in sandbox.window),
  'R1-4 dispose 后两个诊断全局均不残留');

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

// 4. M6d：画布无顶部标题行；批注从选区就地开始，列表从案台旁按需展开。
ok(!client.includes('data-m2-mode') && !client.includes('data-m2-modebar'), '共享案台不再渲染阅看/批注模式切换器');
ok(!client.includes('switchWorkbenchMode') && !client.includes('reviewModeRequests'), '旧的跨组件模式请求/切换路径已移除');
ok(!client.includes('ui.mode') && !client.includes('mode: "read"'), '共享案台状态不再保存阅看/批注模式，画布固定只有一套');
ok(!api.requestMode && !api.getModeRequest, '诊断 API 不再暴露模式切换请求');
const shellHtml = readFileSync(new URL('./m2-assets/shell.html', import.meta.url), 'utf8');
const shellJs = readFileSync(new URL('./m2-assets/m3-shell.js', import.meta.url), 'utf8');
const viewJs = readFileSync(new URL('../dsh-review-workbench/review-assets/review-shell.js', reviewRoot), 'utf8');
const viewCss = readFileSync(new URL('../dsh-review-workbench/review-assets/review.css', reviewRoot), 'utf8');
ok(!client.includes('data-m2-topbar') && !client.includes('const modeBar') && !client.includes('data-m2-annotation-toggle') && !client.includes('shortRevision'),
  '删除自建顶部行：不再渲染「共享案台」标题、修订号与顶部「批注 N」按钮');
ok(shellHtml.includes('id="selectionAnnotate"') && shellHtml.includes('id="annotationComposer"') && shellHtml.includes('id="annotationFlags"') && !shellHtml.includes('id="dockLauncher"'),
  '批注输入贴回选区边缘并带编号旗标层，成果壳不再保留折叠把手');
ok(shellJs.includes("sendAction('annotation-create'") && shellJs.includes("sendAction('annotation-open'") && !shellJs.includes("annotation-compose"),
  '共享案台在就近输入框保存批注，并保留打开批注编号的动作；不再把新批注输入转交右栏');
ok(shellJs.includes('function openAnnotationComposer') && shellJs.includes('function maybeAutoOpenAnnotationComposer') && shellJs.includes('L.composerHandledReceipt'),
  '选区确认后只自动打开一次贴边输入；同一回执不反复打开');
ok(shellJs.includes('function positionAnnotationComposer') && shellJs.includes('function selectionAnchorRect') && shellJs.includes('annotationComposer'),
  '成果壳按选区上下边缘定位本地批注编辑器，空间不足时改为贴在选区内可见位置');
ok(shellJs.includes('selectionBar.hidden = !stale;') && shellJs.includes('selectionAnnotate.hidden = true;') && shellJs.includes("if (data.type === 'clear-selection')"),
  '正常选区不再出现底部指认条，只在旧指认失效时出现；保存或取消后由宿主清理选区');
ok(client.includes('annotation-create') && client.includes('createReviewNote(') && client.includes('annotation-open') && client.includes('selectReviewNote('),
  '共享案台客户端把创建/定位批注转交给默认收起的批注层');
ok(client.includes('const [annotationDrawerOpen, setAnnotationDrawerOpen] = React.useState(false)'),
  '默认收起：批注层初始状态为关闭');
ok(shellHtml.includes('id="annotationToolbar"') && shellHtml.includes('id="annotationToolbarAdd"') && !shellHtml.includes('id="annotationTrigger"')
  && !client.includes('"data-m2-annotation-entry"') && client.includes('"data-m2-rail-pane": "true"')
  && client.includes('"data-m6h-add-batch": "true"'),
  'M6h 常驻批注栏与宿主页脚取代右上控制簇、侧栏号码牌或顶部行；旧抽屉不再是可见入口');
ok(client.includes('const [railGeometry, setRailGeometry] = React.useState([])') && client.includes('const [stageSize, setStageSize] = React.useState({ w: 0, h: 0 })')
  && client.includes('onRailGeometry: (cards) => setRailGeometry(cards)'),
  'M6h 常驻批注栏改用阶段尺寸与跨帧几何，不再按内容量设抽屉高度');
ok(client.includes('type: "measure-layer"') && client.includes('data.type !== "measure-layer-result"') && client.includes('event.source !== frame.contentWindow'),
  '父窗不直接读跨 origin 子帧的 DOM，而是校验来源后通过 postMessage 请求自然高度并采用结果');
ok(reviewCore.includes("case 'measure-layer':") && reviewCore.includes("shell.setAttribute('data-measure', 'true')") && reviewCore.includes("type: 'measure-layer-result'") && reviewCore.includes("shell.removeAttribute('data-measure')"),
  '批注子壳只在自身文档内临时 data-measure 量出自然高度并回报，量完即移除标记');
ok(client.includes('window.addEventListener("keydown", onKeyDown)') && client.includes('frameWindow.addEventListener("keydown", onKeyDown)') && client.includes('event.key !== "Escape"'),
  '批注层支持 Escape 关闭：焦点在入口、案台或同源批注列表内都能收起，不丢批注');
ok(client.includes('h(ReviewWorkbenchView, {') && client.includes('ref: annotationFrameRef'),
  '批注层在共享案台内挂载同源批注列表，展开时直接显示已有批注');
ok(client.includes("data.type === 'state'") && client.includes('entry.ready = true') && client.includes('queueReviewCommand('),
  '批注层后台未握手就绪时先排队，state 到达后再交付批注命令');
ok(viewJs.includes("new URLSearchParams(window.location.search).has('wb-drawer')") && viewJs.includes('createNoteFromHost(') && viewJs.includes("case 'create-note':"),
  '同源批注壳以 wb-drawer 模式只显示列表，并接收案台创建的批注');
ok(!viewJs.includes('并点「批注」') && viewJs.includes('就地写下批注'), '批注层提示与新交互一致：选中后就地写批注，不再要求先点「批注」');
ok(viewCss.includes('.m5d-shell.drawer-only .doc-pane { display: none; }') && viewCss.includes('.m5d-shell.drawer-only .review-toolbar { display: none; }'),
  '批注层内旧评审工具栏与文档副本被样式隐藏，只有一套可见成果');
ok(viewCss.includes('.m5d-shell.drawer-only .notes-rail') && viewCss.includes('overflow-y: auto'), '批注层内部可滚动，内容超过页面高度时不会撑破页面');

// 5. 评审壳地址来自同一个已显示成果地址，仍使用同源 shell 路由。
const reviewUrl = api.reviewUrlFor('http://wb-abcd.localhost:45831/token/__wb_shell__/shell.html?rev=rv-a&entry=index.html');
ok(reviewUrl && reviewUrl.includes('/__wb_shell__/review.html?rev=rv-a&entry=index.html&wb-drawer=1'), '批注抽屉从当前显示修订推导同源地址并声明 wb-drawer 模式');
eq(api.reviewUrlFor('https://example.com/evil.html'), null, '不把任意地址改写为评审壳');
const contentUrl = api.artifactContentUrlFor('http://wb-abcd.localhost:45831/token/__wb_shell__/shell.html?rev=rv-a', { entryName: 'index.html' });
ok(contentUrl && contentUrl.includes('/token/index.html?wb-shell=1'), '批注内嵌成果仍指向同源真实入口');

// 6. 一次应用写回后，后续外源状态仍由唯一 store 消费；HTML 中不再出现第二个 tab 注册。
ok(!client.includes("title: () => '共享案台评审'"), '共享案台客户端不再出现「共享案台评审」产品页签标题');
ok(!client.includes('id: REVIEW_TAB_ID'), '评审页签类型不再注册');
ok(!client.includes('REVIEW_TAB_KIND'), '遗留评审页签 kind 不再参与入口');
ok(client.includes(`id: '@local/dsh-review-workbench'` ) === false, '核心客户端不加载第二个评审客户端模块');

if (!process.exitCode) console.log(`✅ M6d 无顶栏、就地批注与按需批注层离线验证通过（${passed} 项）`);
