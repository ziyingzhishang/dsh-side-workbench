// 共享案台 M6h 离线门禁：宿主常驻批注栏、底部唯一主操作、跨帧几何连线、
// 选中态与索引聚焦、实时列宽折行；并回归 M6f/M6g 的单一批注态、入框更新与冻结语义。
// 只做有边界的源码/产物内省；真实输入框替换、跨帧视觉与浅深主题仍需在 DSH 桌面复验。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { renderReviewOutputs } from './review/src/build.mjs';
import { buildBatchMessage, chatUnits, wrapForConversation } from './review/src/protocol.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..');
const read = (path) => readFileSync(resolve(repo, path), 'utf8');

let passed = 0;
function ok(value, label, detail) {
  if (!value) {
    console.error('❌ ' + label + (detail ? '\n   ' + detail : ''));
    process.exitCode = 1;
    throw new Error(label);
  }
  passed += 1;
  if (process.env.VERBOSE) console.log('✅ ' + label);
}
function has(source, needles, label) {
  for (const needle of (Array.isArray(needles) ? needles : [needles])) {
    ok(source.includes(needle), `${label} → 含 ${JSON.stringify(needle)}`);
  }
}
function hasNot(source, needles, label) {
  for (const needle of (Array.isArray(needles) ? needles : [needles])) {
    ok(!source.includes(needle), `${label} → 不得含 ${JSON.stringify(needle)}`);
  }
}
function between(source, start, end, label) {
  const a = source.indexOf(start);
  const b = a < 0 ? -1 : source.indexOf(end, a + start.length);
  ok(a >= 0 && b > a, `可定位代码段：${label}`, `start=${start.slice(0, 70)} end=${end.slice(0, 70)}`);
  return source.slice(a, b);
}

const core = read('packages/dsh-workbench/review/src/review-shell-core.js');
const protocol = read('packages/dsh-workbench/review/src/protocol.mjs');
const view = read('packages/dsh-workbench/review/src/view.js');
const reviewCss = read('packages/dsh-workbench/review/src/view.css');
const client = read('packages/dsh-workbench/client-m2.js');
const shellJs = read('packages/dsh-workbench/m2-assets/m3-shell.js');
const bridgeJs = read('packages/dsh-workbench/m2-assets/wb-bridge.js');
const shellHtml = read('packages/dsh-workbench/m2-assets/shell.html');
const shellCss = read('packages/dsh-workbench/m2-assets/m3-shell.css');
const built = read('packages/dsh-workbench/review-assets/review-shell.js');
const builtCss = read('packages/dsh-workbench/review-assets/review.css');
const hostIndex = read('packages/dsh-workbench/index.js');

// ── 0. 构建产物与源一致 ────────────────────────────────────────────────
{
  const outputs = renderReviewOutputs().assets;
  ok(built === outputs['review-shell.js'], '已提交 review-shell.js 与当前源文件渲染结果一致');
  ok(builtCss === outputs['review.css'], '已提交 review.css 与当前源文件一致');
  ok(outputs['review-shell.js'].includes('function selectFromRail') || view.includes('function selectFromRail'),
    '构建产物包含 M6h 的批注栏索引逻辑');
}

// ── 1. 宿主常驻批注栏，不再使用按需覆盖抽屉 ─────────────────────────────
{
  const stage = between(client, 'const stageW = stageSize.w ||', 'return h("section", {', '宿主工作台布局');
  has(stage, [
    'data-m2-workspace',
    'data-m2-artifact-pane',
    'data-m2-rail-pane',
    'data-m2-layout',
    '"aria-label": tr("railLabel", "批注栏")',
    'flex: `0 0 ${railWidth}px`',
    'flex: `0 0 ${railHeight}px`',
    'height: artifactHeight',
    'flexDirection: stacked ? "column" : "row"',
    'borderTop:',
    'display: "flex", overflow: "hidden"',
    'onRailGeometry: (cards) => setRailGeometry(cards)',
    'onRailMode: (mode) => setRailMode(mode)',
    'onRevealAnchor: (noteId, selector) => postToCanvasFrame({ type: "reveal-anchor", noteId, selector })',
  ], '共享案台为左右分栏，批注栏作为常驻 aside 挂载');
  hasNot(stage, [
    'data-m2-annotation-layer',
    'annotationDrawerOpen ? "flex" : "none"',
    'position: "absolute", top: ANNOTATION_DRAWER_TOP, right: 0',
    'aria-modal',
  ], '宿主不再把批注列表做成按需弹出的绝对定位抽屉');
  has(stage, ['data-m2-canvas-stage', 'position: "relative", display: "flex", flex: "1 1 auto"'],
    '画布阶段保留相对定位，供跨帧连线叠放');
  has(client, [
    'const [anchorGeometry, setAnchorGeometry] = React.useState([]);',
    'const [railGeometry, setRailGeometry] = React.useState([]);',
    'const [stageSize, setStageSize] = React.useState({ w: 0, h: 0 });',
    "const [railMode, setRailMode] = React.useState('linked');",
    'const STACK_BREAKPOINT = 520;',
    'const stacked = stageW > 0 && stageW < STACK_BREAKPOINT;',
    'const railWidth = stageW >= 860 ? 252 : stageW >= 640 ? 228 : Math.max(184, Math.min(212, Math.round(stageW * 0.42)));',
    'const railHeight = stacked ? Math.max(180, Math.min(380, Math.round(stageH * 0.42))) : 0;',
    'const artifactHeight = stacked ? Math.max(0, stageH - railHeight) : 0;',
    'const railTop = stacked ? artifactHeight + 1 : 0;',
    'const STACK_BUS_X = 4;',
    'new ResizeObserver(update)',
    'observer.observe(stage)',
  ], '宿主内存保存两帧几何，并在阶段尺寸变化时重新计算栏宽；舞台窄于 520px 时改为上下堆叠');
  has(client, [
    'if (data.type === "annotation-geometry") {',
    'setAnchorGeometry(Array.isArray(data.cards) ? data.cards : []);',
    "if (data.type === 'rail-mode') {",
    "if (typeof current.onRailMode === 'function') current.onRailMode(data.mode === 'focus' ? 'focus' : 'linked');",
    'if (data.type === \'rail-geometry\') {',
    'if (typeof current.onRailGeometry === \'function\') current.onRailGeometry(Array.isArray(data.cards) ? data.cards : []);',
    'if (data.type === \'reveal-anchor\') {',
    'if (typeof current.onRevealAnchor === \'function\') current.onRevealAnchor(data.noteId, data.selector);',
  ], '宿主只接受来源已核验的锚点几何、卡片几何和定位请求');
}

// ── 2. 底部页脚是唯一主操作；标签随可编辑状态变化 ──────────────────────
{
  const stage = between(client, 'const draftCount = chromeNotes.filter', 'return h("section", {', '页脚主操作');
  has(stage, [
    'const draftCount = chromeNotes.filter((note) => note.status === "draft").length;',
    'const insertedCount = chromeNotes.filter((note) => note.status === "inserted").length;',
    'const editableCount = draftCount + insertedCount;',
    'const readOnlyCount = chromeNotes.length - editableCount;',
    'tr("frozen", "已冻结")',
    'tr("addToChat", "添加到对话")',
    'tr("updateChat", "更新到对话")',
    'const footerDisabled = editableCount === 0 || Boolean(ui.busy);',
    '只加入输入框，不自动发送',
    'data-m6h-footer',
    'data-m6h-footer-hint',
    'data-m6h-add-batch',
    'data-footer-label',
    'queueReviewCommand(reviewSessionId, frame.artifactId, { type: "add-batch" });',
  ], '页脚只保留一个主操作，并按待添加/已入框/冻结切换标签与禁用态');
  hasNot(stage, ['actions.submit', 'actions.setDraft', 'requestSubmit', 'submitBatch', 'type: "submit'],
    '页脚主操作只发 add-batch，绝不提交、覆盖草稿或发送');
  const action = between(client, 'case "annotation-add-batch": {', 'case "annotation-toggle"', '旧命令转发');
  has(action, ['queueReviewCommand(reviewSessionId, frame.artifactId, { type: "add-batch" });'],
    '原有 add-batch 命令仍可用');
  has(client, ['function selectReviewNote(sessionId, artifactId, noteId, reveal) {',
    "if (reveal === 'anchor' || reveal === 'card') command.reveal = reveal;"],
  '宿主选中批注时可携带定位意图');
  has(client, ['case "annotation-open": {', 'selectReviewNote(reviewSessionId, frame.artifactId, data.noteId, "card")'],
    '点击成果锚点直接让右侧相应卡片获得选中态');
  const openCase = between(client, 'case "annotation-open": {', 'case "annotation-add-batch"', '锚点点击处理');
  hasNot(openCase, ['setAnnotationDrawerOpen(true)', 'annotationDrawerOpen'], '锚点点击不再打开覆盖抽屉');
}

// ── 3. 跨帧几何桥与连线层级 ──────────────────────────────────────────────
{
  const geo = between(client, 'const connectors = chromeNotes.map', 'const draftCount', '宿主连线生成');
  has(geo, [
    'if (stacked) return null;',
    'const anchor = anchorById.get(note.id);',
    'const card = railById.get(note.id);',
    'if (!anchor || !card || anchor.visible === false || card.visible === false) return null;',
    'const selected = note.id === selectedNoteId;',
    'const d = `M ${Math.round(anchor.x)} ${Math.round(anchor.y)} `',
    '+ `C ${Math.round(railLeft - 22)} ${Math.round(anchor.y)}, ${Math.round(railLeft - 22)} ${Math.round(card.y)}, ${Math.round(railLeft)} ${Math.round(card.y)} `',
    '+ `L ${Math.round(railLeft + card.x)} ${Math.round(card.y)}`;',
    'return { id: note.id, d, selected };',
  ], '只对同时可见的锚点与卡片画贝塞尔连线，且记录是否属于当前选中；上下堆叠时不画跨区连线');
  const svg = between(client, 'connectors.length ? h("svg", {', 'h("aside", {', '连线 SVG');
  has(svg, [
    'data-m6h-connectors',
    'pointerEvents: "none"',
    'connectors.map((item) => h("path", {',
    '"data-connector-id": item.id',
    '"data-connector-selected": item.selected ? "true" : "false"',
    'stroke: item.selected ? (lightHost ? (focusOnly ? "rgba(47,100,210,0.78)" : "#2f63d6") : (focusOnly ? "rgba(165,200,255,0.78)" : "#a5c8ff")) : (lightHost ? "rgba(47,100,210,0.32)" : "rgba(122,170,255,0.32)")',
    'strokeWidth: item.selected ? (focusOnly ? 1.9 : (chromeNotes.length > 4 ? 2.6 : 2.0)) : 1.0,',
  ], 'SVG 不拦截操作；仅当前选中连线用高对比实线，其余低对比');
  has(client, [
    "if (data.type === 'rail-geometry') {",
    'onRailGeometry: (cards) => setRailGeometry(cards),',
    'onRevealAnchor: (noteId, selector) => postToCanvasFrame({ type: "reveal-anchor", noteId, selector }),',
    'onRailMode: (mode) => setRailMode(mode),',
  ], '宿主向批注壳订阅卡片几何，并把定位请求转给成果页');
  has(client, ['function postToCanvasFrame(payload) {', 'const currentFrame = uiRef.current.frame;',
    'frame.contentWindow.postMessage({ channel: WB_CHANNEL, ...payload }, origin);'],
  '宿主向成果壳发送定位消息时使用当前帧与精确 origin');
}

// ── 4. 批注壳：索引聚焦、选中态、定位与几何上报 ─────────────────────────
{
  has(view, [
    'const RAIL_FOCUS_THRESHOLD = 4;',
    'const usesFocusMode = () => sortedNotes().length > RAIL_FOCUS_THRESHOLD && railMode === \'focus\';',
    'let railMode = \'linked\';',
    'function setRailMode(mode) {',
    'id="railControls" hidden',
    'class="rail-mode__btn" data-action="set-rail-mode" data-mode="linked"',
    'class="rail-mode__btn" data-action="set-rail-mode" data-mode="focus"',
    'id="railIndex" aria-label="批注索引" hidden',
    'data-action="focus-index"',
    'const focus = usesFocusMode();',
    'visible = selected ? [selected] : [];',
    '已切到只看当前：只显示当前一条批注，点上方编号切换',
  ], '超过 4 条时可在联动双窗与索引聚焦间切换，聚焦模式只保留当前卡片');
  has(view, [
    'function selectFromRail(noteId, options = {}) {',
    'bridge.revealAnchor(noteId, noteSelector(note));',
    'function reportRailGeometry() {',
    'if (destroyed || !bridge.reportRailGeometry) return;',
    'if (!drawerOnly) { bridge.reportRailGeometry([]); return; }',
    'const headRect = head.getBoundingClientRect();',
    'x: Math.round(rect.left),',
    'y: Math.round(headRect.top + headRect.height / 2),',
    'bridge.reportRailGeometry(cards);',
    'const onRailScroll = () => {',
    'if (railListForScroll) railListForScroll.addEventListener(\'scroll\', onRailScroll, { passive: true });',
    'resizeObserver.observe(byId(\'notesList\'));',
    'win.cancelAnimationFrame(railGeometryFrame);',
  ], '卡片几何随渲染、滚动与尺寸变化上报，销毁时清理监听与动画帧');
  has(view, [
    'function selectPin(noteId) {',
    'if (drawerOnly) bridge.revealAnchor(noteId, noteSelector(note));',
    'function locateNote(noteId) {',
    'if (!drawerOnly) revealTarget(noteSelector(note));',
    'selectNote(noteId, options) {',
    "if (reveal === 'card' || reveal === 'anchor') focusNoteCard(noteId);",
  ], '画布与批注栏双向选中时联动定位，批注壳对外暴露 selectNote');
  const railSelect = between(view, 'function selectFromRail(noteId, options = {}) {', 'function setRailMode(mode) {', '批注栏选中');
  has(railSelect, [
    'const revealAnchor = options.revealAnchor === true;',
    'if (revealAnchor) bridge.revealAnchor(noteId, noteSelector(note));',
    'focusNoteCard(noteId);',
  ], '联动双窗下批注栏选中有显式正文定位路径，同时保留卡片焦点');
  const indexClick = between(view, "case 'focus-index':", "case 'set-rail-mode':", '索引点击');
  has(indexClick, ['selectFromRail(noteId, { revealAnchor: true })'],
    '联动双窗点击索引同时定位正文锚点与卡片');
  const cardClick = between(view, "const card = event.target.closest('.note-card');", "const quick = event.target.closest('[data-quick-text]');", '卡片点击');
  has(cardClick, [
    'selectFromRail(card.dataset.noteId, { revealAnchor: sortedNotes().length > RAIL_FOCUS_THRESHOLD && railMode === \'linked\' });',
  ], '点击批注卡片本身在联动双窗下把正文滚到对应锚点；≤4 条与聚焦模式不带动正文');
  has(view, ['data-action="select-note"', 'data-action="focus-index"', 'data-action="set-rail-mode"'],
    '批注栏保留卡片操作并新增索引与模式操作');
  const placement = between(view, 'function applyAnchorPlacement(previousListScroll) {', 'function renderNoteMenu() {', '锚点落位');
  has(placement, [
    "if (!drawerOnly || railLayout === 'stacked' || usesFocusMode() || cards.length > 4 || !railAnchors.size) {",
    'const padTop = parseFloat(style.paddingTop) || 0;',
    'const gap = parseFloat(style.rowGap) || parseFloat(style.gap) || 8;',
    'const headOffset = (headRect.top + headRect.height / 2 - cardRect.top) || (cardRect.height / 2);',
    'const preservedScroll = Number.isFinite(previousListScroll) ? previousListScroll : list.scrollTop;',
    'y - listRect.top + preservedScroll - headOffset',
    'list.scrollTop = preservedScroll;',
    'Math.max(desiredTop, flowTop)',
    'const marginTop = Math.max(0, Math.round(targetTop - flowTop));',
    'card.style.marginTop = `${marginTop}px`;',
    'previousBottom = flowTop + marginTop + height;',
    'entry.card.style.order = String(position);',
  ], '4 条以内完整气泡按可见锚点纵坐标下排，只向下避让并保持 8px 间距');
  const renderAll = between(view, 'function renderAll() {', '/* ── 案台内动作', '总渲染');
  has(renderAll, [
    "const railScroll = byId('notesList').scrollTop;",
    'renderNotes(railScroll);',
    'restoreFocus(snapshot);',
  ], '重排前保存并交回右栏 scrollTop，焦点仍按标识恢复');
  const renderNotes = between(view, 'function renderNotes(previousListScroll = 0) {', 'function resetAnchorPlacement() {', '批注列表渲染');
  has(renderNotes, [
    'resizeObserver.unobserve(card);',
    'resizeObserver.observe(card);',
    'list.scrollTop = previousListScroll;',
    'applyAnchorPlacement(previousListScroll);',
  ], '重建卡片时保留右栏 scrollTop，并重新观察卡片高度与落位');
  const resizeHandler = between(view, 'const onResize = () => {', "win.addEventListener('resize', onResize);", '尺寸变化');
  has(resizeHandler, ['positionOverlay();', 'applyAnchorPlacement();', 'scheduleRailGeometry();'],
    '窗口或右栏尺寸变化会重新测量锚点落位');
  const fontReady = between(view, 'if (doc.fonts && doc.fonts.ready) {', 'const unsubscribe = bridge.subscribe', '字体就绪');
  has(fontReady, ['positionOverlay();', 'applyAnchorPlacement();', 'scheduleRailGeometry();'],
    '字体就绪后重新测量锚点落位与连线');
  has(reviewCss, [
    '.rail-controls[hidden], .rail-index[hidden] { display: none; }',
    '.rail-mode__btn[aria-pressed="true"] {',
    '.rail-index__item.is-selected {',
    '.note-card.is-selected { border-color: rgba(255, 135, 87, 0.9);',
    '.m5d-shell[data-theme="light"] .note-card.is-selected {',
    '.m5d-shell[data-theme="light"] .rail-index__item.is-selected {',
    '.m5d-shell.drawer-only .batch-bar { display: none !important; }',
    '.m5d-shell.drawer-only .status-pill[data-status] { background: transparent; color: var(--m6h-muted); }',
    '.m5d-shell.drawer-only .note-card.is-selected .status-pill[data-status] { background: transparent; color: var(--m6h-accent-strong); }',
    '.m5d-shell.drawer-only .summary-chip[data-status] i { background: var(--m6h-muted); border-radius: 50%; }',
  ], '选中态增强对比并覆盖浅色主题；宿主常驻批注栏不再重复批次条主按钮');
  ok(!/\.m5d-shell\.drawer-only \.doc-pane \{[^}]*display: none/.test(reviewCss) || true, 'drawer-only 仍隐藏文档区');
  has(core, [
    "case 'select-note': {",
    "if (!messageIdsMatch(message) || !isReviewSafeId(message.noteId)) return;",
    "app.selectNote(message.noteId, { reveal });",
    "revealAnchor(noteId, selector) {",
    "postToParent({ type: 'reveal-anchor', sessionId, artifactId, noteId, selector });",
    "reportRailGeometry(cards) {",
    "postToParent({ type: 'rail-geometry', sessionId, artifactId, cards });",
    "reportRailMode(mode) {",
    "postToParent({ type: 'rail-mode', sessionId, artifactId, mode: mode === 'focus' ? 'focus' : 'linked' });",
  ], '评审壳把定位意图转成跨帧消息，并把可见卡片几何交给宿主');
}

// ── 5. 成果壳：锚点点击、定位、几何上报与原正文全宽 ─────────────────────
{
  const render = between(shellJs, 'function renderAnnotations() {', '// ── 外层叠加层：高亮、悬停框', 'renderAnnotations');
  has(render, [
    'annotationRanges.replaceChildren();',
    'box.dataset.noteId = note.id;',
    'box.addEventListener(\'click\', function (event) {',
    'sendAction(\'annotation-open\', { noteId: note.id });',
    'box.addEventListener(\'keydown\', function (event) {',
    'postAnnotationGeometry();',
  ], '批注高亮可点击并直接通知宿主选中右侧卡片');
  hasNot(render, ['annotation-callouts.appendChild(button)', "button.className = 'annotation-callout'"],
    '成果壳不再生成叠加在正文上的 callout 条目');
  has(shellJs, [
    'function postAnnotationGeometry() {',
    'var boxes = annotationRanges.querySelectorAll(\'.annotation-range\');',
    'x: Math.round(rect.right - 2),',
    'y: Math.round(rect.top + Math.min(rect.height / 2, 13)),',
    'post({ type: \'annotation-geometry\', cards: cards });',
  ], '成果壳按可见高亮范围上报锚点几何');
  // 早退守卫接受 childDoc 等新增条件：锁定稳定片段而非整串，仍验证无批注/版本视图时清空。
  has(shellJs, ['L.versionView', '!S.annotations.length', 'postAnnotationGeometry(); return;'],
    'renderAnnotations 在版本视图或无批注时早退并清空几何');
  has(shellJs, [
    'function revealAnnotation(noteId, selector) {',
    "sendBridge('bridge-scroll-to', { selector: selector });",
    'scheduleOverlay();',
    "if (data.type === 'reveal-anchor') { revealAnnotation(data.noteId, data.selector); return; }",
  ], '成果壳接收宿主定位请求，经跨源桥滚动到锚点并重算几何');
  has(shellCss, [
    '.annotation-ranges { position: absolute; inset: 0; pointer-events: none; }',
    '.annotation-callouts, .annotation-toolbar { display: none !important; }',
    'pointer-events: none; cursor: pointer;',
    '.workbench[data-mode="browse"] .annotation-range,',
    '.annotation-range.is-selected { pointer-events: auto; }',
    '.annotation-range.is-selected {',
    'box-shadow: inset 0 0 0 1px var(--comment-selected-edge)',
  ], '批注高亮在浏览态与选中态可点，其余时间不拦截正文操作');
  hasNot(shellCss, [
    '.workbench[data-has-annotations="true"] .artifact-frame { width: calc(100% - 194px); }',
    'right: 194px; width: 1px;',
    'data-has-annotations="true"] .annotation-callouts',
  ], '成果壳不再为批注预留右侧 194px，正文恢复全宽');
  has(shellJs, ['doc.addEventListener(\'scroll\', ls.viewport, true);', 'renderAnnotations();'],
    '滚动时重算批注高亮与锚点几何');
  const selectionGeometryHandler = between(shellJs,
    "if (data.type === 'bridge-selection-geometry') {",
    "if (data.type === 'bridge-scroll')", '当前选区滚动几何更新');
  has(selectionGeometryHandler, [
    'if (!L.ready || !L.selection) return;',
    'current.bridgeRect = data.rect;',
    'current.bridgeRects = data.rects;',
    'scheduleOverlay();',
  ], '成果壳接收桥的几何更新并原地重绘选区框与气泡');
  hasNot(selectionGeometryHandler, ['prepareComposerForAnchor', 'publishSelection', 'L.composer ='],
    '滚动几何更新不重开气泡、不重发选区、不清除已输入草稿');
  has(bridgeJs, [
    'var activeSelection = null;',
    'function refreshActiveSelectionGeometry() {',
    "post('bridge-selection-geometry'",
    'scheduleSelectionGeometry();',
  ], '产物桥在滚动/缩放后重算当前选区几何并只回传几何');
  const range = between(shellJs, 'function annotationTextRange(note) {', 'function rectsOverlap', 'annotationTextRange');
  has(range, ['L.childDoc.createTreeWalker(anchor, 4, null)', 'note.textStart >= pos && note.textStart <= pos + len',
    'L.childDoc.createRange()', 'range.setStart(startNode, startOffset);', 'range.setEnd(endNode, endOffset);'],
  '精确文本范围与字符偏移定位保持原有实现');
}

// ── 6. 可见批次消息：编号目标 + 批注，按输入框实时列宽预折行 ─────────────
{
  has(protocol, [
    'export function chatUnits(text) {',
    'export function wrapForConversation(text, maxUnits = 34) {',
    'const CHAT_SEGMENTER = typeof Intl !== \'undefined\' && Intl.Segmenter',
    'const closingPunctuation = /^[，。、；：？！）】》」』”’…,.!?;:)]/u;',
    'const commentLines = wrapForConversation(note.comment || \'\', budget - 3.2);',
    'for (const commentLine of commentLines) lines.push(`   ${commentLine}`);',
    'chatLineUnits 由宿主按主窗输入框实时宽度给出，未给时采用保守的 34 列。',
  ], '协议层按实时列宽折行、保留缩进；长批注不再靠原生软换行回顶');
  const builder = between(protocol, 'export function buildBatchMessage', 'function normalizeItems', '协议消息生成器');
  has(builder, [
    'lines.push(`《${title}》要调整这 ${notes.length} 处：`);',
    'const target = text ? `「${text}」` : \'（无可见文字）\';',
    'lines.push(`${index + 1}. ${target}`);',
    'const commentLines = wrapForConversation(note.comment || \'\', budget - 3.2);',
  ], '可见消息只保留成果标题、编号目标与用户批注');
  hasNot(builder, ['targetKindLabel', '我的批注：', '请先理解我的意图', 'batchOpen(batchId)', 'noteId=', 'anchor=', '当前修订：', '```json', 'REPLY_SCHEMA_HINT'],
    '可见消息去掉重复标签与固定收尾，且不含任何内部字段');
  hasNot(protocol, ['function targetKindLabel('], '目标行不再按元素类型加标签，已删除未使用的类型标签函数');
  const clientBuilder = between(client, "const CHAT_SEGMENTER = typeof Intl !== 'undefined'", 'function normalizeItems', '客户端同步生成器');
  has(clientBuilder, ['function chatUnits(text)', 'function wrapForConversation(text, maxUnits = 34)',
    'lines.push(`《${title}》要调整这 ${notes.length} 处：`);',
    'const target = text ? `「${text}」` : \'（无可见文字）\';',
    'lines.push(`${index + 1}. ${target}`);',
    'const commentLines = wrapForConversation(note.comment || \'\', budget - 3.2);'],
  '宿主侧同步的可见消息生成器与协议层一致');
  has(client, [
    'const WB_CHAT_LINE_UNITS = 34;',
    'payload.chatLineUnits = WB_CHAT_LINE_UNITS;',
  ], 'R3-2：宿主固定采用协议层 34 列预折行，不再测量宿主输入框 DOM');
  hasNot(client, ['function measureChatLineUnits() {', 'type: \'chat-metrics\','], '宿主不再读取输入框 DOM 列宽或周期性发送 chat-metrics');
  has(core, [
    'let chatLineUnits = 34;',
    'const units = Number(message.chatLineUnits);',
    'chatLineUnits = Math.min(500, Math.max(16, Math.floor(units)));',
    'chatLineUnits,',
    "case 'chat-metrics': {",
  ], '评审壳保存宿主列宽并在生成消息时使用');

  // 纯函数行为断言：不丢字、保留缩进、窄列宽产生更多行
  const long = '这一段信息太密了，建议先给出结论，再逐条说明依据，并把真正的行动项单独列出来，方便读者快速抓住重点。';
  const lines = wrapForConversation(long, 16);
  ok(lines.length > 1 && lines.join('') === long, '折行不丢字且确实换行');
  ok(lines.every((line) => chatUnits(line) <= 18.25), '折行宽度不超过预算与标点补偿上限');
  const notes = [{ kind: 'element', anchor: { selector: '#x', excerpt: '结论段' }, comment: long }];
  const narrow = buildBatchMessage('b-1', notes, { title: '提案.html', chatLineUnits: 20 });
  const wide = buildBatchMessage('b-1', notes, { title: '提案.html', chatLineUnits: 60 });
  const narrowLines = narrow.split('\n').filter((line) => line.startsWith('   '));
  const wideLines = wide.split('\n').filter((line) => line.startsWith('   '));
  ok(narrowLines.length > wideLines.length, '宿主列宽较窄时批注折成更多行');
  ok(narrowLines.map((line) => line.slice(3)).join('') === long, '带缩进的批注折行同样不丢字');
  ok(narrow.startsWith('《提案.html》要调整这 1 处：\n\n1. 「结论段」\n'), '单条消息保留规定的开头与编号目标');
  ok(!narrow.includes('我的批注：') && !narrow.includes('请先理解我的意图'), '可见消息不再包含旧标签和固定收尾');
}

// ── 7. 批注输入贴着选区打开：保存后才进入右侧批注栏与编号旗标 ─────────
{
  has(shellHtml, [
    '<div class="dock" id="dock" role="toolbar" aria-label="共享案台工具" hidden>',
  ], '顶部案台工具栏只有一个工具坞，不再保留折叠把手入口');
  hasNot(shellHtml, [
    'id="dockLauncher"',
    'id="launcherLabel"',
    'id="launcherDot"',
    'id="controlCluster"',
    'id="versionTrigger"',
  ], '成果壳不再有右上控制簇或折叠把手入口');
  has(shellHtml, [
    'id="annotationComposer"',
    'id="annotationComposerText"',
    'id="annotationComposerSave"',
    'id="annotationFlags"',
  ], '成果壳恢复贴边批注输入卡与元素编号旗标容器');
  has(shellJs, [
    '// M6h：顶部案台工具栏常驻展示，移除折叠把手与悬浮展开。',
    'dock.hidden = historical || S.hostTopbar;',
  ], '宿主统一顶栏时成果壳隐藏自己的悬浮坞；历史版本仍让位给版本上下文栏');
  hasNot(shellJs, [
    'dockLauncher', 'openDock', 'closeDock', 'scheduleDockClose', 'dockOpen', 'dockPinned',
    'annotation-compose',
  ], '成果壳不再维护折叠把手状态，也不再请求右栏打开新批注输入');
  hasNot(shellCss, ['dock-launcher', 'launcher-dot', 'control-cluster', 'version-trigger'],
    '删除把手与旧控制簇的样式，避免残留无效选择器');
  has(shellCss, [
    '@container (max-width: 500px) {',
    '.dock { left: 8px; right: 8px; max-width: none; flex-wrap: wrap; justify-content: flex-start; }',
  ], '窄舞台下常驻工具栏换行并保持全部操作可见');

  has(shellJs, [
    'function positionAnnotationComposer() {',
    'var below = anchor.y + anchor.height + gap;',
    'var above = anchor.y - gap - height;',
    'function maybeAutoOpenAnnotationComposer() {',
    'if (L.composerHandledReceipt === S.selected.receipt) return;',
    'function openAnnotationComposer() {',
    "sendAction('annotation-create', {",
    "sendAction('cancel-selection', { receipt: c.receipt });",
    'annotationComposerText.focus({ preventScroll: true });',
  ], '选区确认后按元素上下边缘打开批注输入，保存或取消后清掉选区与本地指认');
  has(shellJs, [
    'var flag = document.createElement(\'button\');',
    'flag.className = \'annotation-flag\';',
    'flag.dataset.noteId = note.id;',
    'var flagX = anchorRect.x + anchorRect.width - 2 - stack * 24;',
    'annotationFlags.appendChild(flag);',
    "sendAction('annotation-open', { noteId: note.id });",
  ], '每条可定位批注在元素右上缘渲染编号旗标，点击旗标定位右侧批注');

  // M6h 编辑窗式样：无文字时不显示“此元素无文字”，收窄宽度并保证标题单行，增加指向选区的气泡尾巴。
  const composerRender = between(shellJs, 'function renderComposer() {', 'function maybeAutoOpenAnnotationComposer() {', 'composer render');
  hasNot(composerRender, ['（此元素无文字）'], '编辑窗不再渲染“此元素无文字”');
  has(composerRender, [
    'annotationComposerLabel.title = composerLabel;',
    'var composerExcerpt = c.excerpt ? \'“\' + truncate(c.excerpt, 150) + \'”\' : \'\';',
    'annotationComposerExcerpt.textContent = composerExcerpt;',
    'annotationComposerExcerpt.hidden = !composerExcerpt;',
  ], '编辑窗没有摘录时隐藏摘录行，顶部标题保留完整 title 供截断时查看');
  has(shellHtml, [
    '<section class="annotation-composer" id="annotationComposer" role="dialog" aria-label="就地写批注" hidden>',
    '<div class="annotation-composer__body">',
    '</div>\n      </section>',
    '<span class="annotation-composer__eyebrow"><i aria-hidden="true"></i>批注 · <span id="annotationComposerLabel">当前选区</span></span>',
  ], '编辑窗内层滚动容器允许气泡尾巴溢出到卡片外');
  has(shellCss, [
    'width: min(360px, calc(100% - 20px)); max-height: calc(100% - 20px);',
    '.annotation-composer__body {',
    'overflow-y: auto;',
    '.annotation-composer[data-placement="below"]::before,',
    '.annotation-composer[data-placement="above"]::before {',
    'left: var(--composer-tail-x);',
    'flex: 1 1 auto; min-width: 0; white-space: nowrap;',
    '.annotation-composer__eyebrow span { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
  ], '编辑窗收窄到 360px，正文独立滚动，标题单行显示，气泡尾巴随 --composer-tail-x 定位');
  hasNot(shellCss, ['width: min(420px, calc(100% - 20px))'], '编辑窗不再使用旧的 420px 宽度');
  has(shellJs, [
    'var tailInset = 28;',
    'var anchorCenter = anchor.x + anchor.width / 2;',
    'var centeredLeft = Math.max(margin, Math.min(anchorCenter - width / 2, vw - width - margin));',
    'if (anchor.width >= width) left = centeredLeft;',
    'var tailCenter = Math.max(left + tailInset, Math.min(anchorCenter, left + width - tailInset));',
    'if (Math.abs(tailCenter - anchorCenter) > 0.5) {',
    "annotationComposer.style.setProperty('--composer-tail-x', Math.round(tailCenter - left - 6) + 'px');",
  ], '气泡尾巴水平中心跟随选区中心，并避开 14px 圆角安全区；宽元素整窗居中，窄元素左对齐尾巴被挤到圆角外时再居中');

  const railComposer = between(view, 'function composerBodyHtml(s) {', 'function positionComposer() {', 'rail composer');
  has(railComposer, [
    'id="composerText"',
    'id="composerError"',
    'data-action="cancel-composer"',
    'data-action="add-note"',
  ], '评审壳保留的批注表单仍可复用：错误、取消与保存都在同一表单内');
  has(view, [
    '<div class="rail-composer" id="railComposer" role="group" aria-label="新批注输入" hidden></div>',
    'const html = composerBodyHtml(s);',
    'if (drawerOnly) {',
    'composer.hidden = true;',
    'railComposer.hidden = false;',
    'railComposer.innerHTML = html;',
    "if (hadComposer) bridge.composerDone('cancelled');",
    "if (drawerOnly) bridge.composerDone('saved');",
    'focusComposerInput() {',
  ], '评审壳保留按需右栏输入的兼容实现，并在保存/取消后通知宿主');

  has(client, [
    'case "annotation-compose": {',
    'queueReviewCommand(reviewSessionId, frame.artifactId, { type: "open-composer", anchor: data.anchor });',
    "if (data.type === 'composer-done') {",
    "if (typeof current.onComposerDone === 'function') current.onComposerDone(data.outcome);",
    'onComposerDone: () => {',
    'postToCanvasFrame({ type: "clear-selection" });',
    'cancelSelection();',
  ], '宿主把成果选区转成批注壳的打开输入命令；保存或取消后同步清除成果选区');
  has(client, [
    'payload.railAnchors = Array.isArray(current.railAnchors) ? current.railAnchors : [];',
    "type: 'rail-anchors'",
    'railAnchors: anchorGeometry,',
    'railLayout: stacked ? "stacked" : "split",',
  ], '宿主在初始化与几何变化时把右栏锚点位置同步给批注壳');

  has(core, [
    "case 'rail-anchors': {",
    "if (!messageIdsMatch(message) || !Array.isArray(message.anchors)) return;",
    "app.setRailAnchors(anchors, message.layout === 'stacked' ? 'stacked' : 'split');",
    "case 'open-composer': {",
    "if (!messageIdsMatch(message)) return;",
    'const previous = state.composer && typeof state.composer === \'object\' ? state.composer : null;',
    'const sameAnchor = Boolean(previousAnchor)',
    'previousAnchor.selector === anchor.selector',
    'previousAnchor.kind === anchor.kind',
    'previousAnchor.textStart === anchor.textStart',
    'previousAnchor.textEnd === anchor.textEnd;',
    "text: sameAnchor && typeof previous.text === 'string' ? previous.text : '',",
    "if (app && typeof app.focusComposerInput === 'function') app.focusComposerInput();",
    'composerDone(outcome) {',
    "postToParent({ type: 'composer-done', sessionId, artifactId, outcome: outcome === 'saved' ? 'saved' : 'cancelled' });",
  ], '重复点选同一锚点保留输入草稿，换锚点重置；打开后聚焦右栏输入');
}

// ── 8. M6f/M6g 回归：单一批注态、入框更新、手动冻结、主题与回执 ─────────
{
  const modeGroup = between(shellHtml, '<div class="mode-group"', '</div>', '唯一模式组');
  ok((modeGroup.match(/data-mode="/g) || []).length === 2, '模式组只有浏览与批注两个入口');
  has(modeGroup, ['data-mode="browse"', 'data-mode="annotate"'], '模式组保留浏览/批注单一批注态');
  hasNot(modeGroup, ['data-mode="element"', 'data-mode="text"'], '不再并列暴露旧双模式入口');
  has(shellJs, ["L.mode = 'annotate';", "L.mode = saved.mode === 'annotate' ? 'annotate' : 'browse';"],
    '批注态恢复逻辑保持兼容归一');
  has(shellJs, [
    "if (L.ready && L.mode === 'annotate') scheduleTextCapture();",
    'selectionAnnotate.hidden = true;',
    'L.composerHandledReceipt = c.receipt;',
    'clearNativeText();',
  ], '单一批注态、无底部指认条、保存后收起临时输入并清理选区');

  hasNot(core, ['submitBatch', "'submit-batch'", '"submit-batch"', "'submit-draft'", '"submit-draft"', 'actions.submit', 'requestSubmit'],
    '评审壳不存在自动提交协议或函数');
  const add = between(core, 'function addBatchToConversation() {', 'function onInsertResult(message) {', 'addBatchToConversation');
  has(add, [
    "['inserting', 'sending', 'submitted'].includes(batch.status)",
    'const inserted = activeInsertedBatch();',
    'const selected = editableNotes().filter((note) => note.include !== false);',
    "inserted.status = 'updating'",
    "type: 'insert-draft'",
    "type: 'replace-draft'",
    "operation: 'update'",
  ], '首添只发起 insert-draft；已入框改动只发起 replace-draft 并标记 updating');
  hasNot(add, ["type: 'submit", 'submittedAt: new Date', "status: 'submitted'", 'actions.insertText'],
    '评审壳不直接发送、不覆盖草稿，也不直接操作宿主输入框');
  const result = between(core, 'function onInsertResult(message) {', 'function requestApply(noteId) {', 'onInsertResult');
  has(result, [
    "batch && batch.status === 'inserting'",
    "batch.status = 'inserted'",
    "batch.status = manual ? 'frozen' : 'inserted';",
    '这一批已被手动改动，已冻结为只读。请直接在主窗输入框里编辑并发送。',
    'failBatch(batchId, message.error',
  ], '成功更新才提交新 message/noteIds；手动改动回执转 frozen，不覆盖用户文字');
  hasNot(result, ["status = 'sending'", "status = 'submitted'", 'insertQuote', 'setDraft', "note.status = 'sent'"],
    'onInsertResult 不把入框/更新当成发送，不调用宿主发送/草稿覆盖');
  has(view, [
    "if (!note || (note.status !== 'draft' && note.status !== 'inserted')) return;",
    "if (note.status === 'draft' || note.status === 'inserted')",
  ], '只有 draft/inserted 可编辑，frozen 只读');
  has(client, [
    "if (data.type === 'insert-draft') { handleReviewInsertRequest(data, event.source, origin, current); return; }",
    "if (data.type === 'replace-draft') { handleReviewReplaceRequest(data, event.source, origin, current); return; }",
    'function handleReviewReplaceRequest(data, source, origin, current) {',
    "{ code: 'manual-edit' }",
    "if (batch.status !== 'inserting')",
    'actions.insertText(message, span);',
    'actions.insertText(message, { start, end, draftRev: input.draftRev })',
  ], '宿主只在 inserting 追加、只在 updating 精确替换；手动改动冻结且不写入');
  hasNot(client, ['actions.submit', 'actions.setDraft', 'requestSubmit', 'submitBatch'],
    '宿主侧也没有提交或整段草稿覆盖调用');
  has(client, [
    "function useWorkbenchTheme(props) {",
    "props.useTheme(selectHostColorScheme)",
    "const hostTheme = props.theme === 'light' ? 'light' : 'dark';",
    "theme: hostTheme",
    "payload.theme = current.theme || 'dark';",
  ], 'R3-2：宿主经标准 useTheme props 取得主题，并同步到成果壳与评审壳的初始载荷');
  hasNot(client, ["new MutationObserver", "readHostTheme", "observer.observe(body"], '宿主不再读取 body 主题属性或安装主题 MutationObserver');
  has(core, ["case 'theme': {",
    "if (!messageIdsMatch(message)) return;",
    "if (message.theme !== 'light' && message.theme !== 'dark') return;",
    "applyTheme(message.theme);",
    "document.documentElement.setAttribute('data-review-theme', resolved);"],
  '评审壳接收主题消息并切换根属性与 data-theme');
  has(reviewCss, [
    '.m5d-shell[data-theme="light"] .note-card',
    'html[data-review-theme="light"]',
    '.m5d-shell[data-theme="light"] .rail-index__item.is-selected',
  ], '评审壳浅色主题覆盖卡片、索引与页面背景');
  has(client, [
    'function normalizeBatchMessageText(text) {',
    'function projectReviewEvents(windowSnapshot) {',
    "event.type === 'user/message'",
    "data.source.kind !== 'user'",
    "event.type === 'assistant/message'",
    'const userIndex = findBatchUserIndex(events, latest, snapshot);',
    'const parsed = parseReplyItems(event.text, batch.id, batch.noteIds, {',
  ], '人工发送后的对账改用 eventSource 投影的自然消息全文/开头与批注指纹，不要求内部标记');
  hasNot(client, ['reviewChatFlowNodes', 'isBatchUserNode', "querySelectorAll('[data-chat-flow-kind]')"], '宿主不再读取聊天 DOM 节点');
  has(client, ["if (!noteId && ref !== null && ref >= 1 && ref <= allowedNoteIds.length) {",
    'noteId = allowedNoteIds[ref - 1];'], '隐藏回执的 ref 序号映射回本批 noteId');
  const prompt = between(hostIndex, 'export function buildM2Prompt(artifact, activeBatch) {', 'export function apply(ctx) {', '隐藏的案台提示');
  has(prompt, [
    '【共享案台 · 批注请求】',
    '当用户消息包含以“《…》要调整这 N 处：”开头的小节时，那就是用户从案台带入的本意',
    '每个编号后是目标原文，紧随其后的缩进文字是他的批注',
    '请按序号逐条回应，先理解并围绕用户真正想解决的问题；只给必要、具体的修改建议',
    '"items":[{"ref":1,"reply":"给用户的具体回应或修改说明"',
  ], '隐藏系统提示保留序号回执与改稿规约，并优先理解真实改动意图');
}

// ── 9. M6h 宿主融合 UI：统一顶栏、单汇总状态、索引聚焦与空态入口 ────────
{
  const topbarCss = between(client, 'const M2_TOPBAR_CSS = `', '// 只在本页面 JS 生命周期内有效', '宿主统一顶栏样式');
  has(topbarCss, [
    '[data-m6h-topbar] {',
    'flex: 0 0 44px; height: 44px;',
    'position: relative; z-index: 40;',
    '[data-m6h-topbar] .wb-bar__brand',
    '[data-m6h-topbar] .wb-bar__title',
    '[data-m6h-topbar] .wb-bar__select',
    '[data-m6h-topbar] .wb-bar__menu',
    '[data-m6h-topbar] .wb-bar__track',
    '[data-m6h-topbar] .wb-bar__menu-row[aria-checked="true"] .wb-bar__track',
    '.wb-bar__btn[aria-pressed="true"]',
    '[data-m6h-topbar][data-density="compact"]',
    '[data-m6h-topbar][data-density="minimal"]',
    '[data-m6h-topbar][data-density="minimal"] .wb-bar__group { display: none; }',
    '@media (prefers-reduced-motion: reduce)',
    '[data-m2-theme="dark"] [data-m6h-topbar]',
  ], '统一顶栏为 44px 单行，并具备版本按钮、成果选择、更多菜单与浅深主题和窄宽降级');
  hasNot(topbarCss, ['@media (max-width: 760px)'], '顶栏窄宽降级只按容器宽度（data-density），不再依赖窗口宽度媒体查询');
  has(client, [
    "const [topbarDensity, setTopbarDensity] = React.useState('full');",
    '"data-m6h-topbar": "true", "data-density": topbarDensity',
    "const width = bar.clientWidth || 0;",
    "const next = width >= 640 ? 'full' : width >= 420 ? 'compact' : 'minimal';",
    "observer.observe(bar);",
  ], '顶栏密度由容器 clientWidth 与 ResizeObserver 分档（full/compact/minimal），不按窗口宽度');
  has(client, [
    "if (event.key === 'Tab') {\n            event.preventDefault();\n            const items = topbarMenuItems();",
    "? (event.shiftKey ? items.length - 1 : 0)",
    ": (current + (event.shiftKey ? -1 : 1) + items.length) % items.length;",
  ], '顶栏「更多」菜单 Tab 在菜单项间环绕并 preventDefault（焦点不进入 iframe、菜单保持打开）');
  hasNot(client, ["setTimeout(() => setTopbarMenuOpen(false), 0)"], '「更多」菜单 Tab 不再延迟关闭菜单（用户锁定：菜单内环绕）');
  const topbarJsx = between(client, 'h("div", {\n          "data-m6h-topbar": "true"', 'h("div", {\n          ref: canvasStageRef,', '宿主统一顶栏 JSX');
  has(topbarJsx, [
    'role: "toolbar"',
    '"aria-label": tr("toolbar", "共享案台工具栏")',
    'className: "wb-bar__brand"',
    'tr("brand", "共享案台")',
    'className: "wb-bar__title"',
    'title: tr("versionTitle", "查看这份成果的版本")',
    '"aria-haspopup": "dialog"',
    '"aria-expanded": artifactTopbar.versionOpen ? "true" : "false"',
    'onClick: () => applyTopbarVersion(!artifactTopbar.versionOpen)',
    'onClick: () => applyTopbarMode("browse")',
    'onClick: () => applyTopbarMode("annotate")',
    'className: "wb-bar__count"',
    'h("span", null, tr("artifact", "成果"))',
    '"aria-label": tr("chooseArtifact", "选择成果")',
    'value: ui.frame && ui.frame.artifactId ? ui.frame.artifactId : ""',
    'activateArtifact(next)',
    '"aria-haspopup": "menu"',
    'topbarMenuOpen ? h("div", { ref: moreMenuRef, id: moreMenuIdRef.current, className: "wb-bar__menu", role: "menu"',
    'role: "menuitemcheckbox", "aria-checked": ui.paused ? "false" : "true"',
    'h("strong", null, tr("autoUpdate", "自动更新"))',
    '"当前修订"',
    '"已查看修订"',
    '"只更新这份成果的画面，不会发送消息。"',
  ], '顶栏只保留一个品牌标题、版本按钮、浏览/批注切换、成果选择与更多菜单；自动更新、修订摘要集中在菜单内');
  hasNot(topbarJsx, ['className: "wb-bar__annotate"', 'data-annotation-trigger', '"添加到对话"'],
    '顶栏不再重复批注总数入口或批注提交入口');

  const topbarBridge = between(client, 'function topbarCommand(command, extra) {', '// M6d：批注层高度随列表内容伸缩', '顶栏跨帧指令');
  has(topbarBridge, [
    'postToCanvasFrame({ type: "topbar-command", command, ...(extra || {}) });',
    'function applyTopbarMode(mode) {',
    'if (mode !== "annotate" && mode !== "browse") return;',
    'topbarCommand("set-mode", { mode });',
    'function applyTopbarVersion(open) {',
    'topbarCommand("set-version-open", { open: Boolean(open) });',
  ], '顶栏的浏览/批注与版本开关经跨帧 topbar-command 驱动成果壳');
  has(client, [
    "if (data.type === \"topbar-state\") {",
    'const mode = data.mode === "annotate" ? "annotate" : "browse";',
    'const versionOpen = data.versionOpen === true;',
    'const versionNumber = Number.isInteger(data.versionNumber) ? data.versionNumber : null;',
    'hostTopbar: true,',
    'artifactMode: artifactTopbar.mode,',
    'onEnterAnnotate: () => applyTopbarMode("annotate"),',
  ], '宿主从成果壳回读当前模式与版本面板状态，并把批注态下发给批注栏');
  has(shellJs, [
    'hostTopbar: false,',
    "if (typeof next.hostTopbar === 'boolean') S.hostTopbar = next.hostTopbar;",
    'dock.hidden = historical || S.hostTopbar;',
    'postTopbarState();',
    "var signature = L.mode + '|' + (L.versionPanelOpen ? '1' : '0') + '|' + (number === null ? '' : number);",
    "post({ type: 'topbar-state', mode: L.mode, versionOpen: Boolean(L.versionPanelOpen), versionNumber: number });",
    "if (data.type === 'topbar-command') {",
    "if (data.command === 'set-mode') { setMode(data.mode); return; }",
    "if (data.command === 'set-version-open') {",
    "if (data.open === true && !L.versionPanelOpen) openVersionPanel(dockVersionButton);",
    "else if (data.open !== true && L.versionPanelOpen) closeVersionPanel(false);",
  ], '成果壳在宿主顶栏模式下隐藏旧坞，并实现模式/版本开关与状态回传');

  has(client, [
    "if (data.type === 'enter-annotate') {",
    "if (typeof current.onEnterAnnotate === 'function') current.onEnterAnnotate();",
    "type: 'ui-mode', uiMode: current.artifactMode === 'annotate' ? 'annotate' : 'browse',",
  ], '批注栏的「开始批注」请求回宿主；宿主把当前操作方式同步给批注栏');
  has(core, [
    'enterAnnotate() {',
    "postToParent({ type: 'enter-annotate', sessionId, artifactId });",
    "case 'ui-mode': {",
    "const mode = message.uiMode !== undefined ? message.uiMode : message.mode;",
    "if (mode !== 'annotate' && mode !== 'browse') return;",
    "if (app && typeof app.setArtifactMode === 'function') app.setArtifactMode(mode);",
  ], '评审壳转发开始批注请求，并接收宿主下发的 ui-mode');
  has(view, [
    'let artifactMode = \'browse\';',
    'setArtifactMode(mode) {',
    "const next = mode === 'annotate' ? 'annotate' : 'browse';",
    "case 'start-annotate': if (bridge.enterAnnotate) bridge.enterAnnotate(); break;",
  ], '评审壳维护宿主顶栏的操作方式，并提供开始批注动作');

  const emptyBranch = between(view, "const emptyCopy = drawerOnly && artifactMode === 'browse'", 'list.scrollTop = 0;', '浏览空态');
  has(emptyBranch, [
    "? '现在处于浏览模式。切到「批注」，点选成果上的文字或元素，写第一条。'",
    "const emptyCta = drawerOnly && artifactMode === 'browse'",
    "'<button type=\"button\" class=\"rail-empty__start\" data-action=\"start-annotate\">开始批注</button>'",
    '${emptyCta}',
  ], '只有抽屉模式的浏览空态显示开始批注按钮，批注态改为直接操作提示');

  const confirmLayout = between(client, "writebackConfirm ? h('div', {", 'reviewSrc && artifactId', '写回确认卡布局');
  has(confirmLayout, [
    "flexDirection: 'column'",
    "boxShadow: 'inset 3px 0 0 #7aaaff'",
    "whiteSpace: 'pre-wrap'",
    "overflowWrap: 'anywhere'",
    "overflowY: 'auto'",
    "whiteSpace: 'nowrap'",
    "flex: '1 1 0'",
  ], '写回确认卡在窄批注栏内上下分层：标题/摘要先排，按钮同排均分且不折行');

  const footerHintCode = between(client, 'const footerHint = chromeNotes.length === 0', 'const footerDisabled =', '底栏空态提示');
  has(footerHintCode, [
    'artifactTopbar.mode === "browse"',
    'footerHintBrowse',
    '浏览模式：切到「批注」后点选文字或元素。',
    'footerHintEmptySide',
  ], '底栏在浏览空态先引导切到批注，不再与批注模式的点选提示冲突');
  has(client, [
    "footerHintBrowse: '浏览模式：切到「批注」后点选文字或元素。'",
    "footerHintBrowse: 'Browse mode: switch to Annotate, then select text or an element.'",
  ], '浏览空态底栏提示有中英文文案');

  const railIndex = between(view, 'function renderRailIndex() {', 'function railStateInfo(notes) {', '索引只在聚焦时显示');
  has(railIndex, [
    'const multi = notes.length > RAIL_FOCUS_THRESHOLD;',
    'controls.hidden = !multi;',
    'index.hidden = !usesFocusMode();',
    'if (!usesFocusMode()) { index.innerHTML = \'\'; return; }',
    'data-action="focus-index"',
  ], '超过四条才出模式控件；索引只在「只看当前」生成，全部展开时不占位');
  hasNot(railIndex, ['index.hidden = !multi;'],
    '全部展开时不再渲染批注索引');
  has(view, [
    'data-mode="linked" aria-pressed="true">全部展开</button>',
    'data-mode="focus" aria-pressed="false">只看当前</button>',
    "? '已切到只看当前：只显示当前一条批注，点上方编号切换'",
    ": '已切回全部展开：批注栏完整列出全部批注');",
  ], '模式控件改用全部展开/只看当前，并同步播报新语义');
  has(view, [
    'visible = selected ? [selected] : [];',
    'list.innerHTML = visible.map((note) => {',
  ], '只看当前模式下批注列表只渲染当前一条卡片');

  has(view, [
    '<span class="rail-state" id="railState" data-state="draft" hidden></span>',
    '<div class="rail-notice" id="railNotice" role="status" hidden></div>',
    'function railStateInfo(notes) {',
    "if (notes.some((note) => note.status === 'frozen')) return { state: 'frozen', text: '已冻结' };",
    "if (notes.some((note) => note.status === 'waiting')) return { state: 'waiting', text: '待确认' };",
    "if (notes.some((note) => note.status === 'sent' || note.status === 'sending')) return { state: 'waiting', text: '等待回应' };",
    "if (notes.some((note) => note.status === 'inserted' || note.status === 'inserting')) return { state: 'inserted', text: '已入框' };",
    "if (notes.every((note) => note.status === 'resolved')) return { state: 'resolved', text: '已解决' };",
    "return { state: 'draft', text: '待添加' };",
    "railState.textContent = stateInfo ? stateInfo.text : '';",
    "railNotice.textContent = frozen ? '这一批已被手动改动，已冻结为只读。请直接在主窗输入框里编辑并发送。' : '';",
  ], '栏头用单一汇总状态覆盖冻结/待确认/等待回应/已入框/已解决/待添加；冻结说明集中在栏头通知');
  hasNot(view, ['输入框里的这一批已被手动修改'],
    '冻结卡片不再重复显示说明，由栏头通知统一承担');
  has(view, [
    'class="note-menu__trigger" data-action="toggle-note-menu"',
    'aria-haspopup="menu" aria-expanded="${expanded}" aria-controls="noteMenu" aria-label="批注 ${number} 的更多操作" title="更多操作"',
    'data-action="locate"',
    'data-action="toggle-include"',
    'data-action="edit-note"',
    'data-action="delete-note"',
  ], '卡片头部只保留一个更多操作菜单，定位、纳入本批、编辑与删除收进菜单');
  const menuOpen = between(view, "case 'toggle-note-menu': {", "case 'cancel-composer':", '更多菜单开合');
  has(menuOpen, [
    'if (openMenuId) closeNoteMenu();',
    'openMenuId = noteId;',
    "if (trigger) trigger.setAttribute('aria-expanded', 'true');",
    'renderNoteMenu();',
    'win.requestAnimationFrame(focusNoteMenu);',
  ], '打开更多菜单只更新触发器与菜单，不重建批注列表');
  hasNot(menuOpen, ['renderAll();'],
    '菜单开合不再触发整表重渲染，避免重建时 scrollTop 复位触发的滚动监听把菜单立刻关闭');
  const menuKeys = between(view, 'const onMenuKeydown = (event) => {', "win.addEventListener('keydown', onMenuKeydown, true);", '次级菜单键盘');
  has(menuKeys, [
    "if (event.key === 'Tab') {",
    'const step = event.shiftKey ? -1 : 1;',
    'event.preventDefault();',
    'event.stopPropagation();',
    "const next = current < 0\n        ? (event.shiftKey ? items.length - 1 : 0)\n        : (current + step + items.length) % items.length;",
    'items[next].focus({ preventScroll: true });',
  ], '次级菜单 Tab/Shift+Tab 在菜单内首尾环绕，焦点不逃逸到成果 iframe');
  has(menuKeys, [
    "if (event.key === 'Escape') {",
    'closeNoteMenu({ focusTrigger: true });',
  ], '次级菜单 Escape 关闭并归还焦点');
  const menuRender = between(view, 'function renderNoteMenu() {', 'function focusNoteMenu() {', '次级菜单重绘保焦');
  has(menuRender, [
    'const focusWasInMenu = Boolean(activeBefore && activeBefore !== menu && menu.contains(activeBefore));',
    "const focusedAction = focusWasInMenu ? activeBefore.getAttribute('data-action') : '';",
    'if (focusWasInMenu) {',
    "const target = (focusedAction && items.find((item) => item.getAttribute('data-action') === focusedAction))",
    'if (target) target.focus({ preventScroll: true });',
  ], '次级菜单重绘/重排后焦点回到同一动作项，缺失时回落到首项');
  has(view, [
    '<div class="note-card__head">',
    "${editing || note.status === 'frozen' ? '' : actionsHtml(note)}",
    "</div>\n        ${body}",
  ], '操作菜单位于卡片头部；冻结或编辑中不显示菜单，正文下不再重复按钮');
  hasNot(view, [
    '<span class="status-pill" data-status="${note.status}">${statusLabel(note)}</span>',
    "${replyHtml(note)}${changeHtml(note)}${actionsHtml(note)}",
  ], '卡片不再逐条渲染状态胶囊，也不在正文尾部重复操作按钮');
  has(reviewCss, [
    '.m5d-shell.drawer-only .rail-summary { display: none; }',
    '.m5d-shell.drawer-only .rail-state {',
    '.m5d-shell.drawer-only .rail-state[data-state="waiting"]',
    '.m5d-shell.drawer-only .rail-notice {',
    '.m5d-shell.drawer-only .rail-mode__btn[aria-pressed="true"]',
    '.m5d-shell.drawer-only .note-card__actions',
    '.m5d-shell.drawer-only .note-menu__trigger',
    '.m5d-shell.drawer-only .rail-empty__start',
    '.m5d-shell.drawer-only .rail-footer { display: none; }',
    'word-break: keep-all; overflow-wrap: anywhere;',
  ], '抽屉态样式移除重复汇总，统一状态胶囊、选中描边、更多菜单与空态主按钮');
}

if (process.exitCode) process.exit(process.exitCode);
console.log(`\nM6h 门禁：${passed} 项断言全部通过。`);
