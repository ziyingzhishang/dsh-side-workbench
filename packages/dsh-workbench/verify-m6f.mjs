// 共享案台 M6f 离线门禁：单一批注态、文字/元素连续混用、可见消息去噪与内部协议隐藏；并回归 M6e 的入框不发送与画布 callout。
// 这里做的是有明确边界的内省断言；真实输入框与跨窗行为仍需在 DSH 桌面中复验。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { renderReviewOutputs } from '../dsh-review-workbench/src/build.mjs';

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

const core = read('packages/dsh-review-workbench/src/review-shell-core.js');
const view = read('packages/dsh-review-workbench/src/view.js');
const reviewCss = read('packages/dsh-review-workbench/src/view.css');
const client = read('packages/dsh-workbench/client-m2.js');
const shellJs = read('packages/dsh-workbench/m2-assets/m3-shell.js');
const shellHtml = read('packages/dsh-workbench/m2-assets/shell.html');
const shellCss = read('packages/dsh-workbench/m2-assets/m3-shell.css');
const historyCss = read('packages/dsh-workbench/m2-assets/m4-history.css');
const built = read('packages/dsh-review-workbench/review-assets/review-shell.js');
const builtCss = read('packages/dsh-review-workbench/review-assets/review.css');
const builtHtml = read('packages/dsh-review-workbench/review-assets/review.html');
const hostIndex = read('packages/dsh-workbench/index.js');

// ── 1. 构建产物与源一致，避免门禁只验证了旧构建 ───────────────────────────
{
  const outputs = renderReviewOutputs().assets;
  ok(built === outputs['review-shell.js'], '已提交 review-shell.js 与当前源文件渲染结果一致');
  ok(builtCss === outputs['review.css'], '已提交 review.css 与当前源文件一致');
  ok(builtHtml === outputs['review.html'], '已提交 review.html 与当前源文件一致');
}

// ── 2. 评审壳核心：只有「添加到对话」，回执必须由用户手动发送产生 ────────────
{
  hasNot(core, ['submitBatch', "'submit-batch'", '"submit-batch"', "'submit-draft'", '"submit-draft"', 'actions.submit', 'requestSubmit'],
    '评审壳不存在自动提交协议或函数');
  const add = between(core, 'function addBatchToConversation() {', 'function onInsertResult(message) {', 'addBatchToConversation');
  has(add, [
    "['inserting', 'sending', 'submitted'].includes(batch.status)",
    "batch.status === 'inserted'",
    '上一批已在输入框里，尚未发送。请先到主窗发送它，再添加下一批。',
    "note.status === 'draft' && note.include !== false",
    "status: 'inserting'",
    'postToParent({ type: \'state\', sessionId, artifactId, snapshot: JSON.parse(JSON.stringify(state)) })',
    "type: 'insert-draft', requestId, sessionId, artifactId, batchId, message",
  ], '添加批次只发起 insert-draft 并拦截重入');
  hasNot(add, ["type: 'submit", 'submittedAt: new Date', "status: 'inserted'", "status: 'submitted'", 'setDraft', 'requestSend'],
    '添加批次不直接记已发送，也不提前记已入框或覆盖草稿');
  ok(add.indexOf("postToParent({ type: 'state'") < add.indexOf("type: 'insert-draft'"),
    '先送 inserting 快照，再发 insert-draft（宿主可验证状态）');
  has(add, ['8000', '主窗没有确认文字已放入输入框，草稿已保留，请重试。'],
    '确认超时会退回草稿并给出可重试提示');

  const result = between(core, 'function onInsertResult(message) {', 'function requestApply(noteId) {', 'onInsertResult');
  has(result, [
    "batch && batch.status === 'inserting'",
    "batch.status = 'inserted'",
    "batch.insertedAt = new Date().toISOString()",
    "note.status === 'draft'",
    "note.status = 'inserted'",
    '已放入输入框，尚未发送；请到主窗确认后手动发送。',
    'failBatch(batchId, message.error',
  ], 'ok 只进入 inserted 并提示尚未发送，失败保留草稿');
  hasNot(result, ["status = 'sending'", "status = 'submitted'", 'submitTo', 'insertQuote', 'setDraft', "note.status = 'sent'"],
    'onInsertResult 不把入框当成发送，不调用宿主发送/草稿覆盖');

  const fail = between(core, 'function failBatch(batchId, error) {', 'function addBatchToConversation() {', 'failBatch');
  has(fail, ["['inserting', 'sending', 'submitted'].includes(batch.status)", "batch.status = 'error'", "['sending', 'inserted', 'sent'].includes(note.status)", 'note.status = \'draft\''],
    '放入失败时未确认的插入/发送状态回落草稿');

  const load = between(core, 'const latest = batches.length ? batches[batches.length - 1] : null;', 'const selectedId = typeof raw.selectedId', '重载归一化');
  has(load, [
    "latest.status === 'sending' || latest.status === 'inserting' || latest.status === 'inserted'",
    "latest.status = 'error'",
    '评审窗重新载入，无法确认上批文字是否仍在输入框；请先查看主窗，若未放入再重新添加。',
    "['sending', 'inserted'].includes(note.status)",
    "note.status = 'draft'",
  ], '重载不猜测已发送：inserting/inserted 退回可重试草稿');
  hasNot(load, ["latest.status = 'submitted'", "latest.status = 'inserted'", "latest.status = 'sending'"],
    '重载不凭旧批次自行升级为已入框/已发送');
}

// ── 3. 宿主接缝：协议身份核对、一次插入、失败不改状态、人工发送才回填 ────────
{
  const admission = between(client, 'const handler = (event) => {', "if (data.type === 'hello')", '评审窗消息来源核对');
  has(admission, [
    "if (!frame || event.source !== frame.contentWindow) return;",
    "if (event.origin !== origin) return;",
    "if (!data || typeof data !== 'object' || data.channel !== REVIEW_CHANNEL) return;",
  ], '评审窗消息先核对当前 frame、精确 origin 与通道');
  has(client, ["if (data.type === 'insert-draft') { handleReviewInsertRequest(data, event.source, origin, current); return; }"],
    'insert-draft 仅在来源核对之后进入处理函数');

  const handler = between(client, 'function handleReviewInsertRequest(data, source, origin, current) {', 'const frameStyle = {', 'handleReviewInsertRequest');
  has(handler, [
    "if (!requestId || !batchId || !message.trim())",
    'const batch = snapshot && snapshot.batches.find((item) => item.id === batchId);',
    "if (!batch || batch.message !== message)",
    "if (batch.status !== 'inserting')",
    '这一批已经处理过，不会重复放入输入框',
    'actions.insertText',
    'actions.captureInsertion',
    'const span = actions.captureInsertion();',
    'let inserted = actions.insertText(message, span);',
    'if (inserted && typeof inserted.then === \'function\') inserted = await inserted;',
    "if (inserted !== true) throw new Error(",
    "reply(true);",
    'reply(false, reason);',
  ], '宿主只在 inserting 时用捕获的插入区间 insertText，并等待真实结果');
  hasNot(handler, ['actions.submit', 'actions.setDraft', 'actions.insertQuote', 'requestSubmit', '.submit(', '/api/', 'fetch('],
    '宿主插入路径绝不调用发送、覆盖草稿或走网络');
  ok(handler.indexOf('const span = actions.captureInsertion();') < handler.indexOf('actions.insertText(message, span)'),
    '先捕获已有输入区范围，再追加批次（不覆盖已有草稿）');

  const domSync = between(client, 'function syncReviewFrameFromDom(entry) {', 'function syncAllReviewSessions() {', 'DOM 回执同步');
  has(domSync, [
    "const userIndex = nodes.findIndex((node) => isBatchUserNode(node, latest, snapshot));",
    "latest.status === 'inserted' || latest.status === 'sending'",
    "latest.status = 'submitted'",
    "['inserted', 'sending'].includes(note.status)",
  ], '只有主窗出现与本地批次文本匹配的用户消息，才记 submitted');
  hasNot(domSync, ["status.indexOf('insert-draft')", "type === 'insert-draft'", 'onInsertResult'],
    'DOM 同步不把添加成功当作发送成功');
  has(client, [
    'chatObserver = new MutationObserver(() => scheduleReviewDomSync());',
    'chatObserver.observe(document.body, { subtree: true, childList: true, characterData: true });',
  ],
    '主窗 DOM 观察器持续同步人工发送/回应');
}

// ── 4. 批注栏 UI：统一文案、固定提示、单一添加动作、按需抽屉 ─────────────────
{
  has(view, [
    "draft: '待添加', inserting: '添加中', inserted: '已入框'",
    '只会把文字追加到主窗输入框，不会自动发送。请到主窗确认并手动发送，回执再按编号回到卡片。',
    '上一批已入框或在等待回应，请先到主窗处理，再新增批注',
    '上一批已入框或在等待回应',
    '已放入主窗输入框，尚未发送；请确认后手动发送。',
    '不会发送。',
    '尚未发送',
    '草稿已保留，可修改后重新「添加到对话」。',
    'data-action="add-batch"',
  ], '批注栏文案明确待添加/添加中/已入框，并提示不会自动发送');
  has(view, [
    "title: `第 ${flight.number} 批已放入输入框 · 尚未发送`",
    "badge: '添加中'",
  ], '添加中与已入框均有独立批次条');
  const actions = [...view.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1]);
  ok(actions.includes('add-batch'), '存在批次级 add-batch 动作');
  ok(!actions.some((action) => /^(submit|send|insert)/.test(action)),
    '不存在自动发送或单条插入动作', JSON.stringify(actions));
  const batchRegion = between(view, "function bestBar(s, drafts, included, latest, flight) {", "function captureFocus() {", '批次条渲染');
  has(batchRegion, ["data-action=\"add-batch\"", '添加到对话'],
    '唯一批次带入按钮文案为「添加到对话」');
  hasNot(batchRegion, ['提交本批', '发送本批', '立即发送'],
    '批次条不含提交/发送按钮或误导文案');
  has(batchRegion, ['不会自动发送'], '批次固定提示明确不会自动发送');
  const addCase = between(view, "case 'add-batch'", "case 'toggle-mark-mode'", 'add-batch 事件分发');
  has(addCase, ['bridge.addBatchToConversation()'], 'add-batch 只调用 addBatchToConversation');
  hasNot(addCase, ['bridge.submit', 'bridge.send', 'window.fetch', 'requestSend'], 'add-batch 不调用发送接口');
  has(reviewCss, [
    '.status-pill[data-status="inserted"], .status-pill[data-status="inserting"]',
    '.m5d-shell .status-pill[data-status="inserted"], .m5d-shell .status-pill[data-status="inserting"]',
    '.m5d-shell .batch-bar[data-state="inserting"], .m5d-shell .batch-bar[data-state="inserted"]',
  ], 'inserting/inserted 在浅色与评审壳暗色主题均有状态样式');
  has(reviewCss, ['.m5d-shell .summary-chip[data-status="inserted"] i, .m5d-shell .summary-chip[data-status="inserting"] i'],
    '暗色批注摘要芯片覆盖已入框/添加中');
}

// ── 5. 批注入口收拢：右上角控制簇、按需抽屉、互斥与隐藏规则 ─────────────────
{
  const cluster = between(shellHtml, '<div class="control-cluster" id="controlCluster">', '<div class="dock"', 'shell.html 控制簇');
  has(cluster, ['id="versionTrigger"', 'id="annotationTrigger"', 'id="annotationTriggerCount"', 'id="dockLauncher"'],
    '批注按钮位于版本与案台按钮所在右上控制簇');
  has(cluster, ['aria-controls="annotationLayer"', 'aria-expanded="false"', 'annotation-trigger__count', 'hidden'],
    '批注按钮带展开态、计数与默认隐藏');
  const beforeCluster = shellHtml.slice(0, shellHtml.indexOf('<div class="control-cluster"'));
  ok(!/id="annotationPins"|class="annotation-pin|id="selectionAnnotate"/.test(beforeCluster),
    '旧画布号码牌/常驻单行入口不在控制簇之外另起一份');
  hasNot(shellJs, ['annotationPins', "className = 'annotation-pin'", 'annotation-pin '], '画布不再创建旧号码牌');
  hasNot(shellCss, ['annotation-pins', 'annotation-pin '], 'CSS 不再保留旧号码牌层');
  has(historyCss, ['.annotation-trigger {', '.annotation-trigger[hidden], #annotationTriggerSep[hidden] { display: none !important; }'],
    '新入口样式与 hidden 规则位于已加载的右侧栏样式');

  has(shellJs, [
    'var annotationCount = S.annotations.length;',
    'annotationTrigger.hidden = annotationCount === 0;',
    'annotationTriggerCount.textContent = String(annotationCount);',
    "annotationTrigger.dataset.open = S.annotationDrawerOpen ? 'true' : 'false';",
    "annotationTrigger.setAttribute('aria-expanded', S.annotationDrawerOpen ? 'true' : 'false');",
    "sendAction('annotation-toggle');",
  ], '入口显示批注计数、同步展开态并控制抽屉开关');
  has(client, [
    'const [annotationDrawerOpen, setAnnotationDrawerOpen] = React.useState(false);',
    'if (annotationCount === 0 && annotationDrawerOpen) setAnnotationDrawerOpen(false);',
    'case "annotation-open": {',
    'case "annotation-close": setAnnotationDrawerOpen(false); break;',
    'case "annotation-toggle": setAnnotationDrawerOpen((open) => !open); break;',
    'const [annotationLayerHeight, setAnnotationLayerHeight] = React.useState(null);',
    'if (!annotationDrawerOpen) setAnnotationLayerHeight(null);',
  ], '抽屉默认关闭、零批注自动关闭，按内容量高并在关闭时释放高度');
  has(client, ['"data-m2-annotation-layer": annotationDrawerOpen ? "open" : "closed"', '"aria-hidden": annotationDrawerOpen ? "false" : "true"'],
    '抽屉同步 open/aria-hidden 状态');
  const openCase = between(client, 'case "annotation-open": {', 'case "annotation-close"', 'annotation-open 分发');
  has(openCase, ['setAnnotationDrawerOpen(true)', 'selectReviewNote(reviewSessionId, frame.artifactId, data.noteId)'],
    '点击画布 callout 会打开抽屉并定位到同一条批注');
  const openDock = between(shellJs, 'function openDock(pin, focus) {', 'function closeDock(focusLauncher) {', 'openDock');
  has(openDock, ["if (S.annotationDrawerOpen) sendAction('annotation-close');"],
    '打开案台工具坞前先关闭批注抽屉，避免层叠');
  has(client, ['const ANNOTATION_DRAWER_TOP', 'maxHeight: "calc(100% - 118px)"', 'min(372px, calc(100% - 46px))'],
    '抽屉位于右上控制簇下方并给选区条预留空间');
  const cite = shellJs.match(/function [A-Za-z0-9_]*[Cc]ite[A-Za-z0-9_]*\(/);
  ok(!cite, '原有的单条选区“引用到对话”入口已移除', cite && cite[0]);
  ok(!/sendAction\('selection-insert'|data-action="selection-insert"/.test(shellJs + client),
    '选区条不再提供单条直接插入动作');
}

// ── 6. 画布 callout：精确范围、带摘要、碰撞避让、不拦截普通操作 ──────────────
{
  const render = between(shellJs, 'function renderAnnotations() {', '// ── 外层叠加层：高亮、悬停框', 'renderAnnotations');
  has(render, [
    "var isText = note.kind === 'text';",
    'Number.isInteger(note.textStart)',
    'Number.isInteger(note.textEnd) && note.textEnd > note.textStart',
    'var range = hasOffsets ? annotationTextRange(note) : null;',
    'if (isText && !range) return;',
    "var rects = range ? rangeRects(range) : [rectOf(node)];",
    "box.className = 'annotation-range';",
    "button.className = 'annotation-callout';",
    'String(note.number || \'\')',
    "var summary = note.comment ? note.comment : (note.label || '批注');",
    'copy.textContent = truncate(summary, 32);',
    "sendAction('annotation-open', { noteId: noteId });",
    "button.dataset.placement = placed.y < top ? 'above' : placed.y > bottom ? 'below' : 'inline';",
  ], '批注渲染精确文本范围、编号与摘要，点击回到同一批注');
  hasNot(render, ['innerHTML', 'eval(', 'annotationPins'], 'callout 摘要用 textContent，不注入 HTML');
  const range = between(shellJs, 'function annotationTextRange(note) {', 'function rectsOverlap', 'annotationTextRange');
  has(range, [
    'L.childDoc.createTreeWalker(anchor, 4, null)',
    'node.nodeValue',
    'note.textStart >= pos && note.textStart <= pos + len',
    'note.textEnd >= pos && note.textEnd <= pos + len',
    'L.childDoc.createRange()',
    'range.setStart(startNode, startOffset);',
    'range.setEnd(endNode, endOffset);',
    'if (range.collapsed) return null;',
  ], '字符偏移映射回原文本节点，跨节点仍可高亮');
  has(shellJs, ['function rectsOverlap(a, b, gap)', 'rectsOverlap(box, other, 4)',
    'Math.max(margin, Math.min(maxX, left))', 'Math.max(margin, Math.min(maxY, candidate.y))',
    'for (var y = margin; y <= maxY && !placed; y += bh + 6)'],
    'callout 在可用宽度内夹取并避让其他 callout，放不下仍在安全区兜底');
  has(render, ['{ x: leftX, y: top - bh - gap }', '{ x: leftX, y: bottom + gap }',
    'if (S.annotationDrawerOpen) availableWidth = Math.max(150, availableWidth - Math.min(372, window.innerWidth - 46) - 8);'],
    '默认优先锚点上方/下方，抽屉打开时缩窄可用区域');
  has(shellJs, ['doc.addEventListener(\'scroll\', ls.viewport, true);', 'scheduleOverlay();', 'renderAnnotations();'],
    '滚动/缩放后重算高亮与 callout 位置');
  has(shellCss, [
    '.annotation-layer { position: absolute; inset: 0; z-index: 5; overflow: hidden; pointer-events: none; }',
    '.annotation-ranges, .annotation-callouts { position: absolute; inset: 0; pointer-events: none; }',
    '.annotation-range {', 'position: absolute; box-sizing: border-box;',
    '.annotation-callout {', 'position: absolute; display: flex; align-items: center; gap: 7px; box-sizing: border-box;',
    'height: 30px; max-width: 236px;', 'text-overflow: ellipsis; white-space: nowrap;',
    'pointer-events: auto;', 'cursor: pointer;',
    '.annotation-callout:focus-visible { outline: 2px solid rgba(255, 153, 110, 0.85); outline-offset: 2px; }',
  ], 'callout 样式：锚点覆盖层不挡交互、气泡可点且有焦点环、摘要单行省略');
  has(shellCss, [
    '.annotation-composer {', 'position: absolute; z-index: 35; left: 12px; top: 12px;',
    'width: min(420px, calc(100% - 20px)); max-height: calc(100% - 20px); overflow-y: auto;',
    '.annotation-composer[data-placement="above"]',
    '@keyframes composer-in { from { opacity: 0; translate: 0 4px; } to { opacity: 1; translate: 0 0; } }',
  ], '批注编辑器固定在成果左上，按需滚动且不挤压内容');
  has(client, [
    'kind: note.anchor.kind || (note.anchor.tag ? "element" : "text"),',
    'textStart: Number.isInteger(note.anchor.textStart) ? note.anchor.textStart : null,',
    'textEnd: Number.isInteger(note.anchor.textEnd) ? note.anchor.textEnd : null,',
  ], '宿主向成果页传递批注 kind 与字符偏移');
  const offsets = between(shellJs, 'function textOffsetIn(root, node, offset) {', 'function clearLocalSelection(', 'M6e 文本偏移锚点');
  has(offsets, [
    'probe.setStart(root, 0);',
    'probe.setEnd(node, offset);',
    'return probe.toString().length;',
  ], '元素内纯文本偏移由 Range.toString 的长度计算');
  const capture = between(shellJs, 'function captureTextSelection() {', 'function scheduleTextCapture() {', 'captureTextSelection');
  has(capture, [
    'var anchor = nearestLocatable(range.commonAncestorContainer);',
    'var textStart = anchor ? textOffsetIn(anchor, range.startContainer, range.startOffset) : null;',
    'var textEnd = anchor ? textOffsetIn(anchor, range.endContainer, range.endOffset) : null;',
    'if (textStart === null || textEnd === null || textEnd <= textStart) { textStart = null; textEnd = null; }',
    'kind: \'text\', range: range.cloneRange(), selector: anchor ? cssPath(anchor) : \'\',',
    'textStart: textStart, textEnd: textEnd,',
  ], '选区记录元素内纯文本起止偏移，偏移无效时不伪造范围');
  const dragPublish = between(shellJs, 'function captureTextSelection() {', 'function scheduleTextCapture() {', 'captureTextSelection');
  has(dragPublish, [
    "if (!L.textPointerDown) publishSelection();",
  ], '拖选期间只更新本地预览，松开鼠标后才发布最终选区');
  has(shellJs, [
    "if (L.mode === 'browse') return;",
    "if (event.button !== 0) return;",
    'L.textPointerDown = true;',
    'L.textPointerMoved = false;',
    "mouseup: function (event) {",
    "if (L.mode !== 'annotate' || !L.textPointerDown) return;",
    'if (moved) {',
    'L.textPointerDown = false;',
  ], '单一批注态的指针按下/移动/松开维护拖选发布门闩，区分点选与拖选');
  has(shellJs, [
    'kind: c.kind,',
    'textStart: c.kind === \'text\' && Number.isInteger(c.textStart) ? c.textStart : null,',
    'textEnd: c.kind === \'text\' && Number.isInteger(c.textEnd) ? c.textEnd : null,',
  ], '批注创建请求携带 kind 与有效文本偏移');
  has(core, [
    'const validOffsets = Number.isInteger(textStart) && Number.isInteger(textEnd)',
    '&& textStart >= 0 && textEnd > textStart;',
    'textStart: kind === \'text\' && validOffsets ? textStart : null,',
    'textEnd: kind === \'text\' && validOffsets ? textEnd : null,',
  ], '评审壳 normalizeAnchor 只保留有效的文本偏移');
}

// ── 7. M6f：单一批注态、点选/拖选不打架、可见消息去噪、内部协议隐藏 ─────────────
{
  const modeGroup = between(shellHtml, '<div class="mode-group"', '</div>', '唯一模式组');
  ok((modeGroup.match(/data-mode="/g) || []).length === 2, '模式组只有浏览与批注两个入口');
  has(modeGroup, ['data-mode="browse"', 'data-mode="annotate"', '<span>浏览</span>', '<span>批注</span>',
    'title="进入批注：点选元素，或拖选文字"'], '进入批注后同时接受元素与文字两种目标');
  hasNot(modeGroup, ['data-mode="element"', 'data-mode="text"', '<span>选元素</span>', '<span>选文字</span>'],
    '不再并列暴露选元素/选文字两个争抢入口');
  hasNot(shellJs, ["L.mode === 'element'", "L.mode === 'text'", "L.mode = 'element'", "L.mode = 'text'",
    "['browse', 'element', 'text']", "'选元素中'", "'选文字中'"], '脚本不再保留旧双模式的判断或标签');
  has(shellJs, ['L.mode = \'annotate\';', "L.mode = saved.mode === 'annotate' ? 'annotate' : 'browse';",
    "var label = L.mode === 'annotate' ? '批注中' : '案台';"], '旧元素/文字态收敛为 annotate，恢复时兼容归一');
  has(shellJs, [
    "if (L.mode === 'browse') return;",
    '// 单一批注态：不拦截 pointerdown，让按住拖选与单击点选都由浏览器自然产生。',
    'L.textPointerMoved = false;',
    'L.pointerX = event.clientX;',
    'L.pointerY = event.clientY;',
  ], '批注态不再对 pointerdown 调用 preventDefault，浏览器可自然拖选文字');
  const pointer = between(shellJs, 'pointerdown: function (event) {', 'keydown: function (event) {', '批注态指针处理');
  has(pointer, [
    'L.textPointerDown = true;',
    'L.textPointerMoved = false;',
    'L.pointerX = event.clientX;',
    'L.pointerY = event.clientY;',
    'var startSelection = L.childWin ? L.childWin.getSelection() : null;',
    'L.pointerSelection = startSelection && startSelection.rangeCount > 0 && !startSelection.isCollapsed',
    "? normalizeText(startSelection.toString()) : '';",
  ], '指针按下时记录手势开始前的原生选区，供单击判定是否是新选区');
  has(pointer, [
    'if (L.textPointerDown) {',
    'Math.abs(event.clientX - L.pointerX) > 3 || Math.abs(event.clientY - L.pointerY) > 3',
    'if (L.textPointerMoved) hideHover();',
    'drawHover(event.target);',
  ], '同一指针处理器：拖动时收起元素悬停，未拖动才显示悬停框');
  has(pointer, [
    'L.suppressClick = true;',
    'if (L.textPointerDown) {',
    'if (moved) {',
    'scheduleTextCapture();',
  ], '拖选结束把随后那次 click 归还给文字选择，不误选元素');
  has(pointer, [
    "var selectedText = selection && selection.rangeCount > 0 && !selection.isCollapsed ? normalizeText(selection.toString()) : '';",
    '// 单击时只采纳本次手势新产生的选区（如双击选词），旧选区残留不能劫持元素点选。',
    'if (selectedText && (selectedText !== L.pointerSelection || event.detail > 1)) {',
    'scheduleTextCapture();',
    'return;',
    'if (event.target && event.target.nodeType === 1) selectElement(event.target);',
  ], '单击只采纳本次手势新产生的文字选区；旧选区残留不会劫持元素点选，两条路径共用同一张批注卡');
  const saveAnnotation = between(shellJs, 'function saveAnnotation() {', 'function selectionAnchorRect() {', 'saveAnnotation');
  has(saveAnnotation, [
    '// 保存后清掉本次临时文字选区，避免下一次单击元素时被上一段原生选区误判为继续选字。',
    'clearNativeText();',
    'L.selection = null; L.selectionReceipt = null; L.selectionPending = false; L.preSelectionReceipt = null;',
    'drawOverlay();',
    'renderSelection();',
  ], '保存文字批注后清理临时原生选区与本地选择，下一次点选元素不被旧选区劫持');
  has(shellJs, [
    'dockHoverSuppressed: false',
    "if (event.pointerType !== 'mouse' || isConnectionBlocking() || L.dockHoverSuppressed) return;",
    'L.dockHoverSuppressed = false;',
    'if (L.dockHoverSuppressed) L.dockHoverSuppressed = false;',
    'else { L.dockHoverSuppressed = true; closeDock(false); }',
  ], '点「批注」收起 dock 后屏蔽原地 hover 重开，直到指针真实移动或显式点击 launcher');
  has(shellJs, [
    "if (L.ready && L.mode === 'annotate') scheduleTextCapture();",
    'selectionBar.hidden = !stale;',
    'selectionAnnotate.hidden = true;',
  ], '选中文字自动识别；正常选区不再显示底部指认条，也不保留第二套写批注按钮');
  has(shellJs, [
    "L.composer = null;",
    'L.composerHandledReceipt = null;',
    'annotationComposerError.hidden = true;',
  ], '点选或拖选新目标都会替换旧编辑态');
  has(shellJs, [
    "if (mode === 'browse') {",
    'if (L.composer) { closeAnnotationComposer(false); return; }',
    "if (mode === 'annotate' && L.selection) clearNativeText();",
    "if (mode === 'annotate') setLive('已进入批注模式。点选一个元素，或拖选一段文字，松手后会在原处打开同一张批注卡；按 Esc 退出。');",
  ], '浏览/批注二态切换有清晰收尾，不会留下旧模式编辑卡或原生蓝选区');
  has(shellHtml, [
    '写下问题或修改意图，保存后会显示在成果上',
    'placeholder="例如：把标题前半句改得更具体，直接说清本季度增长来自哪里。"',
  ], '批注卡文案引导用户写问题或修改意图，而非技术标签');

  const syncedBuilder = between(client, 'function buildBatchMessage(batchId, notes, options = {}) {', 'function normalizeItems(', '客户端同步的自然消息生成器');
  has(syncedBuilder, [
    '关于《${title}》，我想调整${notes.length > 1 ? \'这几处\' : \'这一处\'}：',
    '我的批注：',
    '请先理解我的意图，只围绕这些位置给出必要的修改建议；不确定时先问我，不要直接改文件。',
  ], '可见消息只保留成果、编号目标、用户批注与改动意图');
  hasNot(syncedBuilder, ['batchOpen(batchId)', 'noteId=', 'anchor=', '当前修订：', '```json', 'REPLY_SCHEMA_HINT', 'oldText', 'needsConfirmation'],
    '可见消息不出现批次标记、noteId、选择器、修订号、JSON 模板或内部字段');
  has(client, [
    'function normalizeBatchMessageText(text) {',
    'function isBatchUserNode(node, batch, snapshot) {',
    "if (!node || node.getAttribute('data-chat-flow-kind') !== 'user') return false;",
    'if (desired && (actual === desired || actual.includes(desired))) return true;',
    'const opening = normalizeBatchMessageText(lines[0] || \'\');',
    'comments.every((comment) => actual.includes(comment))',
    'const userIndex = nodes.findIndex((node) => isBatchUserNode(node, latest, snapshot));',
  ], '人工发送后的对账使用自然消息全文/开头与批注指纹，不要求输入或消息里出现内部标记');
  has(client, [
    'const parsed = parseReplyItems(node.innerText, batch.id, batch.noteIds, {',
    'baseRevision: batch.baseRevision,',
  ], '回执按批注序号解析，并以本地批次修订作为改稿兜底');
  has(client, ['if (!noteId && ref !== null && ref >= 1 && ref <= allowedNoteIds.length) {',
    'noteId = allowedNoteIds[ref - 1];'], '隐藏回执的 ref 序号映射回本批 noteId');
  hasNot(syncedBuilder, ['containsBatchMarker'], '新消息生成器不依赖旧标记');

  const prompt = between(hostIndex, 'export function buildM2Prompt(artifact) {', 'export function apply(ctx) {', '隐藏的案台提示');
  has(prompt, [
    '【共享案台 · 批注请求】',
    '当用户消息包含以“关于《…》，我想调整这一处/这几处：”开头的小节时，那就是用户从案台带入的本意',
    '请按序号逐条回应，先理解并围绕用户真正想解决的问题；只给必要、具体的修改建议，不顺手做全篇审查或重写',
    '目标或意图不明确时先问清楚，不要猜着改',
    '"items":[{"ref":1,"reply":"给用户的具体回应或修改说明","change":{"edits":[{"oldText":"入口 HTML 中需精确且唯一匹配的原文","newText":"改写后的文字"}]}}]',
    'ref 是用户消息里的序号，不得遗漏；没有可应用改动时省略 change；不需要填 batchId、noteId、baseRevision 或 needsConfirmation',
  ], '隐藏系统提示保留序号回执与改稿规约，并把理解真实改动意图放在首位');
}

if (process.exitCode) process.exit(process.exitCode);
console.log(`\nM6f 门禁：${passed} 项断言全部通过。`);
