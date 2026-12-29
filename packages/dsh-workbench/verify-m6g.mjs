// 共享案台 M6g 离线门禁：已入框可原地更新、手动改动后冻结、右侧 Rail 与宿主主题/事件同步。
// M6h 已用常驻批注栏与统一顶栏取代 M6d/M6e 的覆盖抽屉和旧画布 UI 断言，那部分只保留在 verify-m6h.mjs；
// 这里保留仍在使用的评审壳接缝与 R3-2 去 DOM 断言。真实输入框局部替换、跨窗与主题仍需在 DSH 桌面复验。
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

// ── 2. 评审壳核心：首添只 insert-draft；已入框可编辑并显式 replace-draft；手动改动冻结 ──
{
  hasNot(core, ['submitBatch', "'submit-batch'", '"submit-batch"', "'submit-draft'", '"submit-draft"', 'actions.submit', 'requestSubmit'],
    '评审壳不存在自动提交协议或函数');
  has(core, [
    "case 'add-batch': {",
    'if (!messageIdsMatch(message)) return;',
    'addBatchToConversation();',
  ], '评审壳接收底部工具条经 M2 转发的 add-batch 并执行既有入框/更新函数（M6g 真机发现缺失，已补回归）');
  has(core, [
    'applyTheme(document.documentElement.getAttribute(\'data-review-theme\'));',
  ], 'app 初次挂载后立即把已解析主题写到 .m5d-shell，修复无批注初始状态缺 data-theme 的问题');
  const add = between(core, 'function addBatchToConversation() {', 'function onInsertResult(message) {', 'addBatchToConversation');
  has(add, [
    "['inserting', 'sending', 'submitted'].includes(batch.status)",
    'const inserted = activeInsertedBatch();',
    'const selected = editableNotes().filter((note) => note.include !== false);',
    'if (message === inserted.message && sameIds)',
    "inserted.status = 'updating'",
    "postToParent({ type: 'state', sessionId, artifactId, snapshot: JSON.parse(JSON.stringify(state)) })",
    "type: 'insert-draft', requestId, sessionId, artifactId, batchId, message",
    "type: 'replace-draft', requestId, sessionId, artifactId, batchId: inserted.id,",
    "operation: 'update'",
    'message, noteIds, batchNumber: inserted.number,',
  ], '首添只发起 insert-draft；已入框改动只发起 replace-draft 并显式标记 updating');
  has(add, [
    "note.status === 'draft' && note.include !== false",
    "status: 'inserting'",
    '8000', '主窗没有确认文字已放入输入框，草稿已保留，请重试。',
  ], '首添保留原草稿与确认超时回退');
  hasNot(add, ["type: 'submit", 'submittedAt: new Date', "status: 'submitted'", 'setDraft', 'requestSend', 'actions.insertText'],
    '评审壳不直接发送、不覆盖草稿，也不直接操作宿主输入框');
  ok(add.indexOf("postToParent({ type: 'state'") < add.indexOf("type: 'insert-draft'"),
    '先送 inserting 快照，再发 insert-draft（宿主可验证状态）');

  const result = between(core, 'function onInsertResult(message) {', 'function requestApply(noteId) {', 'onInsertResult');
  has(result, [
    "batch && batch.status === 'inserting'",
    "batch.status = 'inserted'",
    "operation === 'update'",
    "batch.message = typeof batch.pendingMessage === 'string' ? batch.pendingMessage : batch.message;",
    "batch.status = manual ? 'frozen' : 'inserted';",
    "state.notice = manual",
    '这一批已被手动改动，已冻结为只读。请直接在主窗输入框里编辑并发送。',
    '已放入输入框，尚未发送；请到主窗确认后手动发送。',
    'failBatch(batchId, message.error',
  ], '成功更新才提交新 message/noteIds；手动改动回执转 frozen，不覆盖用户文字');
  hasNot(result, ["status = 'sending'", "status = 'submitted'", 'submitTo', 'insertQuote', 'setDraft', "note.status = 'sent'"],
    'onInsertResult 不把入框/更新当成发送，不调用宿主发送/草稿覆盖');

  const fail = between(core, 'function failBatch(batchId, error) {', 'function addBatchToConversation() {', 'failBatch');
  has(fail, ["['inserting', 'sending', 'submitted'].includes(batch.status)", "batch.status = 'error'", "['sending', 'inserted', 'sent'].includes(note.status)", "note.status = 'draft'"],
    '放入失败时未确认的插入/发送状态回落草稿');

  const load = between(core, 'const latest = batches.length ? batches[batches.length - 1] : null;', 'const selectedId = typeof raw.selectedId', '重载归一化');
  has(load, [
    "latest.status === 'sending' || latest.status === 'inserting' || latest.status === 'updating'",
    "latest.status = 'error'",
    "latest.status === 'inserted' && latest.noteIds.includes(note.id)",
    "latest.status === 'frozen' && latest.noteIds.includes(note.id)",
  ], '重载保留父窗确认的 inserted/frozen，瞬时 updating 退回可重试');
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
    "contextLocaleText('insertBatchHandled', '这一批已经处理过，不会重复放入输入框')",
    'actions.insertText',
    'actions.captureInsertion',
    'const span = actions.captureInsertion();',
    'let inserted = actions.insertText(message, span);',
    'if (inserted && typeof inserted.then === \'function\') inserted = await inserted;',
    "if (inserted !== true) throw new Error(",
    "reply(true);",
    'reply(false, reason);',
    'insertedBatchBoundaries.set(insertedBatchKey(current.sessionId, current.artifactId, batchId), {',
    'message, suffixPreview: suffix.slice(0, 24), suffixAtEnd: suffix.length === 0,',
    "if (input && Number.isFinite(input.draftRev) && span.draftRev !== input.draftRev) {",
  ], '宿主只在 inserting 时用捕获的插入区间 insertText，等待真实结果并记下紧邻边界上下文');
  hasNot(handler, ['actions.submit', 'actions.setDraft', 'actions.insertQuote', 'requestSubmit', '.submit(', '/api/', 'fetch('],
    '宿主插入路径绝不调用发送、覆盖草稿或走网络');
  ok(handler.indexOf('const span = actions.captureInsertion();') < handler.indexOf('actions.insertText(message, span)'),
    '先捕获已有输入区范围，再追加批次（不覆盖已有草稿）');

  const replace = between(client, 'function handleReviewReplaceRequest(data, source, origin, current) {', 'const frameBackground = hostTheme', '替换已入框批次');
  has(replace, [
    "if (!batch || batch.status !== 'updating' || batch.pendingMessage !== message)",
    "const caret = actions.captureInsertion();",
    "if (caret.draftRev !== input.draftRev) throw new Error(contextLocaleText('replaceDraftChanged', '输入框刚刚发生变化，请再点一次「更新到对话」'));",
    "const first = draft.indexOf(oldMessage);",
    "const second = first >= 0 ? draft.indexOf(oldMessage, first + 1) : -1;",
    "const boundary = insertedBatchBoundaries.get(insertedBatchKey(current.sessionId, current.artifactId, batchId));",
    "const boundaryIntact = Boolean(boundary && boundary.message === oldMessage)",
    "(boundary.suffixAtEnd ? endOfOld === draft.length : draft.slice(endOfOld, endOfOld + boundary.suffixPreview.length) === boundary.suffixPreview);",
    "if (first < 0 || second >= 0 || !boundaryIntact) {",
    "{ code: 'manual-edit' }",
    'const start = clipboardOffsetToDetect(input, first);',
    'const end = clipboardOffsetToDetect(input, first + oldMessage.length);',
    'actions.insertText(message, { start, end, draftRev: input.draftRev })',
    "reply(false, contextLocaleText('replaceManualEdit', '输入框里的这一批已被手动修改，已冻结；不会再覆盖你的文字'), { code: 'manual-edit' });",
  ], '替换只接受当前 updating 且原文仍唯一存在的批次，手动改动回传 manual-edit 且不写入');
  hasNot(replace, ['actions.setDraft', 'actions.submit', 'actions.insertQuote', 'fetch(', "code: 'manual-edit' }); reply(true)"],
    '替换路径不覆盖整段草稿、不发送、不引用、不走网络');
  has(client, [
    'function clipboardOffsetToDetect(snapshot, offset) {',
    'const occurrences = snapshot && Array.isArray(snapshot.occurrences) ? snapshot.occurrences.slice() : [];',
    'if (start + length <= offset) { shift += length - 1; continue; }',
    'return offset - shift;',
    'function detectOffsetToClipboard(snapshot, detectOffset) {',
    'if (detectOffset <= start) return detectOffset + shift;',
    'if (!Number.isFinite(start) || !Number.isFinite(end) || end - start !== oldMessage.length) {',
    'const hostInput = typeof props.useInput === "function" ? props.useInput((snapshot) => snapshot) : null;',
    'if (hostInput && typeof hostInput.draft === "string") latestInputSnapshots.set(normalizeReviewSessionId(sessionId), hostInput);',
  ], '宿主用最新 useInput 快照核对 draftRev，并把公开 draft 坐标按引用 chip 换算成 detect 坐标');
  const m2Head = client.slice(client.indexOf('function M2Body(props) {'), client.indexOf('function M2Body(props) {') + 600);
  has(m2Head, ['const hostTheme = useWorkbenchTheme(props);'], 'R3-2：M2Body 在渲染时经标准 useTheme props 取得主题');
  has(client, [
    'function useWorkbenchTheme(props) {',
    "props.useTheme(selectHostColorScheme)",
    "payload.theme = current.theme || 'dark';",
  ], 'R3-2：宿主主题来自标准 props 并同步到成果壳与评审壳的初始载荷');
  hasNot(client, ["new MutationObserver", 'readHostTheme'], '宿主不再读取 body 主题属性或安装主题 MutationObserver');
  has(core, ["case 'theme': {", 'if (!messageIdsMatch(message)) return;', "applyTheme(message.theme);", "document.documentElement.setAttribute('data-review-theme', resolved);"], '评审壳接收主题消息并切换根属性与 data-theme');

  const domSync = between(client, 'function syncReviewFrameFromEvents(entry) {', 'function syncAllReviewSessions() {', '事件回执同步');
  has(domSync, [
    'const userIndex = findBatchUserIndex(events, latest, snapshot);',
    "latest.status === 'inserted' || latest.status === 'sending'",
    "latest.status = 'submitted'",
    "['inserted', 'sending'].includes(note.status)",
  ], '只有 eventSource 出现与本地批次文本匹配的用户消息，才记 submitted');
  hasNot(domSync, ["status.indexOf('insert-draft')", "type === 'insert-draft'", 'onInsertResult'],
    '事件同步不把添加成功当作发送成功');
  has(client, [
    'function projectReviewEvents(windowSnapshot) {',
    "event.type === 'user/message'",
    "data.source.kind !== 'user'",
    'source.subscribe(update)',
  ], 'R3-2：宿主改由当前会话 eventSource 订阅事件投影人工发送/回应');
  hasNot(client, ['new MutationObserver', 'chatObserver =', 'scheduleReviewDomSync'], '宿主不再安装聊天 DOM 观察器或 DOM 防抖计时器');
}

// ── 4. 批注栏 UI：已入框可编辑、冻结只读、文案与状态样式 ─────────────────────
{
  has(view, [
    "draft: '待添加', inserting: '添加中', inserted: '已入框', frozen: '已手动改动'",
    '只会把文字追加到主窗输入框，不会自动发送。请到主窗确认并手动发送，回执再按编号回到卡片。',
    '上一批正在处理或在等待回应，请稍后再新增批注',
    '已放入主窗输入框，尚未发送；可继续编辑、删除或调整选区，再用底部「更新到对话」同步。',
    '这一批已被手动改动，已冻结为只读。请直接在主窗输入框里编辑并发送。',
    '尚未发送',
    '草稿已保留，可修改后重新「添加到对话」。',
    '用画布底部的「添加到对话」',
  ], '批注栏文案明确待添加/添加中/已入框/已手动改动，并提示不会自动发送，主按钮只在底部工具条');
  has(view, [
    "function startEdit(noteId) {",
    "if (!note || (note.status !== 'draft' && note.status !== 'inserted')) return;",
    "function deleteNote(noteId) {",
    "if (note.status === 'draft' || note.status === 'inserted')",
    "if (current && (current.status === 'draft' || current.status === 'inserted')) current.include = !!input.checked;",
  ], '只有 draft/inserted 可编辑、删除与调整纳入；frozen 只读');
  has(view, [
    "title: `第 ${flight.number} 批已放入输入框 · 尚未发送`",
    "flight.status === 'updating' ? `第 ${flight.number} 批正在更新到输入框…`",
    "badge: flight.status === 'updating' ? '更新中' : '添加中'",
    "if (latest.status === 'frozen')",
    "title: `第 ${latest.number} 批已手动改动 · 已冻结`",
  ], '添加中、已入框、更新中与冻结态均有独立批次条');
  const actions = [...view.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1]);
  ok(!actions.includes('add-batch'), '抽屉与批注卡不再重复渲染 add-batch 按钮；唯一主操作由 m3 底部工具条承担');
  ok(!actions.some((action) => /^(submit|send|insert)/.test(action)),
    '不存在自动发送或单条插入动作', JSON.stringify(actions));
  const batchRegion = between(view, "function bestBar(s, drafts, included, latest, flight) {", "function captureFocus() {", '批次条渲染');
  has(batchRegion, ['用画布底部的「添加到对话」'],
    '抽屉批次条仅保留说明/状态，不保留与底部工具条重复的主按钮');
  hasNot(batchRegion, ['data-action="add-batch"'],
    '主操作已移到 m3 底部工具条，不在抽屉里另起一份');
  hasNot(batchRegion, ['提交本批', '发送本批', '立即发送'],
    '批次条不含提交/发送按钮或误导文案');
  has(batchRegion, ['不会自动发送'], '批次固定提示明确不会自动发送');
  const addCase = between(view, "case 'add-batch'", "case 'toggle-mark-mode'", 'add-batch 事件分发');
  has(addCase, ['bridge.addBatchToConversation()'], 'add-batch 只调用 addBatchToConversation');
  hasNot(addCase, ['bridge.submit', 'bridge.send', 'window.fetch', 'requestSend'], 'add-batch 不调用发送接口');
  has(view, ["const allowed = ['inserting', 'inserted', 'frozen', 'updating', 'sending', 'submitted', 'replied', 'error', 'error-ai'];",
    "if (patch.status && ['inserted', 'frozen', 'sent', 'waiting', 'draft'].includes(patch.status)) {"],
    '同步白名单接受 updating/frozen，避免冻结状态被旧载荷抹掉');
  has(reviewCss, [
    '.status-pill[data-status="frozen"]',
    '.note-card[data-status="frozen"] .note-number',
    '.m5d-shell[data-theme="light"] .note-card',
    '.m5d-shell[data-theme="light"] .batch-bar',
    'html[data-review-theme="light"]',
  ], '冻结态有独立样式；评审壳浅色主题覆盖卡片、批次条与页面背景');
}

// ── 5. 批注入口：右上只留版本/案台，底部工具条含总数与添加到对话；抽屉按需 ─────────────
{
  has(shellHtml, ['<div class="dock" id="dock"', 'id="dockVersionButton"', 'id="artifactTrigger"'], '成果壳保留统一的版本/成果/模式 dock');
  hasNot(shellHtml, ['id="annotationTrigger"', 'annotation-trigger__count', 'class="control-cluster"'], '批注入口不再占用右上控制簇');
  const toolbarHtml = between(shellHtml, '<!-- M6g：批注工具条固定在底部', '<div class="dock"', 'shell.html 底部批注工具条');
  has(toolbarHtml, ['class="annotation-toolbar"', 'id="annotationToolbar"', 'role="region"', 'aria-label="批注工具条"', 'hidden',
    'id="annotationToolbarList"', 'id="annotationToolbarCount"', 'id="annotationToolbarSummary"', 'id="annotationToolbarAdd"',
    '添加到对话', 'aria-controls="annotationLayer"', 'aria-expanded="false"'], '底部工具条默认隐藏，含批注总数/列表开关/摘要/添加到对话');
  hasNot(shellHtml, ['id="annotationPins"', 'class="annotation-pin'], '旧画布号码牌层已移除');
  hasNot(shellJs, ['annotationPins', "className = 'annotation-pin'", 'annotation-pin '], '画布不再创建旧号码牌');
  hasNot(shellCss, ['annotation-pins', 'annotation-pin '], 'CSS 不再保留旧号码牌层');

  has(shellJs, [
    'var annotationCount = S.annotations.length;',
    'var editableNotes = S.annotations.filter(function (note) {',
    "return note && (note.status === 'draft' || note.status === 'inserted');",
    'annotationToolbar.hidden = annotationCount === 0;',
    'annotationToolbarCount.textContent = String(annotationCount);',
    "annotationToolbarList.setAttribute('aria-expanded', S.annotationDrawerOpen ? 'true' : 'false');",
    "var allFrozen = editableNotes.length === 0 && frozenCount > 0;",
    "annotationToolbarAdd.textContent = allFrozen ? '已冻结' : (insertedCount > 0 && draftCount === 0 ? '更新到对话' : '添加到对话');",
    "'已冻结 ' + frozenCount + ' 条 · 请到主窗编辑'",
    "annotationToolbarAdd.disabled = addDisabled;",
    "annotationToolbarList.addEventListener('click'",
    "if (S.annotationDrawerOpen) sendAction('annotation-close');",
    "else sendAction('annotation-open');",
    "if (annotationToolbarAdd) annotationToolbarAdd.addEventListener('click'",
    "sendAction('annotation-add-batch');",
  ], '底部工具条显示总数、可编辑计数与「添加/更新到对话」主操作并发送现有命令');
  has(client, [
    "case \"annotation-add-batch\": {",
    'queueReviewCommand(reviewSessionId, frame.artifactId, { type: "add-batch" });',
    'case "annotation-open": {',
    'data-m2-rail-pane',
    'selectReviewNote(reviewSessionId, frame.artifactId, data.noteId, "card")',
  ], 'M6h 起批注栏常驻 right pane，点击画布 callout 定位到同一条批注；add-batch 复用原有通道');
  hasNot(client, ['data-m2-annotation-layer', 'setAnnotationDrawerOpen(true)'], '旧覆盖抽屉已移除，不再与常驻批注栏并存');
  const cite = shellJs.match(/function [A-Za-z0-9_]*[Cc]ite[A-Za-z0-9_]*\(/);
  ok(!cite, '原有的单条选区“引用到对话”入口已移除', cite && cite[0]);
  ok(!/sendAction\('selection-insert'|data-action="selection-insert"/.test(shellJs + client),
    '选区条不再提供单条直接插入动作');
}


if (process.exitCode) process.exit(process.exitCode);
console.log(`\nM6g 门禁：${passed} 项断言全部通过。`);
