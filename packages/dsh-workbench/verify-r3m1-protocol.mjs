// R3-5 跨端契约门禁：协议/上限/修订校验单一来源。
// 覆盖：workbench-core、vendor、主包 review/src、client 内嵌块内容一致；client 块在 vm 中执行后
// 对同一组 fixtures 与权威协议结论一致；CHANGE_LIMITS 只有权威源定义、WRITEBACK_LIMITS 由其派生；
// isValidBaseRevision 严格 64 位、isValidRevisionId 保持历史 8–64 位兼容、历史 m2 记录不被拒。
// 不启动 DSH、不读写真实 profile、不联网。
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import * as protocol from '../workbench-core/protocol.js';
import {
  isValidRevisionId,
  createSessionRecord, createWorkbenchRecord, createArtifactRecord,
  validateSessionRecord, validateArtifactRecord, validateTargetRecord,
  validateHistoryMetadata, validateVersionsMetadata,
} from '../workbench-core/index.js';
import * as vendorCore from './vendor/workbench-core/index.js';
import { WRITEBACK_LIMITS } from './lib/m6-writeback.js';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..');
const read = (rel) => readFileSync(resolve(repo, rel), 'utf8');

let passed = 0;
const failures = [];
function ok(cond, label, detail) {
  if (cond) {
    passed += 1;
    if (process.env.VERBOSE) console.log('✅ ' + label);
    return;
  }
  failures.push(label);
  console.error('❌ ' + label + (detail ? '\n   ' + detail : ''));
}
const serialize = (value) => {
  const text = JSON.stringify(value);
  return text === undefined ? 'undefined' : text;
};
function eq(actual, expected, label) {
  ok(serialize(actual) === serialize(expected), label, `期望 ${serialize(expected)} 实际 ${serialize(actual)}`);
}

const BLOCK_START = '// @protocol-block:start (R3-5: generated from packages/workbench-core/protocol.js by `npm run sync:protocol`; do not edit)';
const BLOCK_END = '// @protocol-block:end';

function extractClientBlock(source) {
  const a = source.indexOf(BLOCK_START);
  const b = source.indexOf(BLOCK_END);
  ok(a >= 0 && b > a, 'client-m2.js 协议块起止标记完整且有序', `start=${a} end=${b}`);
  if (a < 0 || b <= a) return '';
  let bodyStart = a + BLOCK_START.length;
  if (source[bodyStart] === '\n') bodyStart += 1;
  let bodyEnd = b;
  if (source[bodyEnd - 1] === '\n') bodyEnd -= 1;
  return source.slice(bodyStart, bodyEnd);
}

const stripExports = (source) => source.replace(/^export\s+/gm, '');
const stripLeadingComments = (source) => source.replace(/^(?:\s*\/\/[^\n]*\n)+/, '');

// ── 1. 四份副本与权威源一致 ──────────────────────────────────────────────
const canonical = read('packages/workbench-core/protocol.js');
const reviewProtocol = read('packages/dsh-workbench/review/src/protocol.mjs');
const vendorProtocol = read('packages/dsh-workbench/vendor/workbench-core/protocol.js');
const clientSource = read('packages/dsh-workbench/client-m2.js');
const clientBlock = extractClientBlock(clientSource);
const expectedClientBlock = stripExports(canonical).replace(/\n+$/, '');

ok(reviewProtocol === canonical, '主包 review/src/protocol.mjs 与权威 protocol.js 逐字一致');
ok(vendorProtocol.endsWith(canonical), 'vendor protocol.js 以权威 protocol.js 为正文');
ok(stripLeadingComments(vendorProtocol) === stripLeadingComments(canonical),
  'vendor protocol.js 与权威源去掉首部说明后一致');
ok(clientBlock === expectedClientBlock, 'client 内嵌协议块 = 权威源去掉 export 后的完整内容');
ok(!/^\s*export\s/m.test(clientBlock), 'client 内嵌协议块不含 export');
ok(read('packages/dsh-workbench/vendor/workbench-core/index.js').includes("export * from './protocol.js';"),
  'vendor index.js 导出 protocol');
ok(read('packages/workbench-core/index.js').includes("export * from './protocol.js';"),
  'workbench-core index.js 导出 protocol');
ok(JSON.parse(read('packages/workbench-core/package.json')).files.includes('protocol.js'),
  'workbench-core package.json files 含 protocol.js');
ok(JSON.stringify(vendorCore.CHANGE_LIMITS) === JSON.stringify(protocol.CHANGE_LIMITS),
  'vendor 导出的 CHANGE_LIMITS 与权威源一致');
ok(read('packages/dsh-workbench/review-assets/review-shell.js').includes(stripExports(canonical)),
  '已提交 review-shell.js 含当前权威协议内容');

// 所有协议公开名在权威源与 client 块中都存在。
const publicNames = [
  'BATCH_OPEN_PREFIX', 'BATCH_CLOSE', 'REPLY_SCHEMA_HINT', 'CHANGE_LIMITS',
  'isValidBaseRevision', 'isChangeBasedOnOldRevision', 'normalizeChange', 'batchOpen',
  'chatUnits', 'wrapForConversation', 'buildBatchMessage', 'balancedJsonCandidates',
  'parseReplyItems', 'containsBatchMarker',
];
const clientBlockRun = `${clientBlock}\n;globalThis.__protocol = { ${publicNames.join(', ')} };`;
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(clientBlockRun, sandbox, { filename: 'client-m2.js#protocol-block' });
const clientProtocol = sandbox.__protocol;
ok(clientProtocol && typeof clientProtocol.normalizeChange === 'function', 'client 协议块可在 vm 中独立执行');
for (const name of publicNames) {
  ok(typeof clientProtocol?.[name] === typeof protocol[name], `client 块与权威源都导出 ${name}`);
}

// ── 2. 同一组 fixtures：client 执行结果与权威协议一致 ──────────────────────
const RV = 'rv-' + 'a'.repeat(64);
const RV2 = 'rv-' + 'b'.repeat(64);
const shortRv = 'rv-abcdef12'; // 历史短修订（8 位 hex）
const baseInputs = [
  RV, RV2, 'rv-' + 'f'.repeat(64), shortRv, 'rv-' + 'a'.repeat(8),
  'rv-' + 'a'.repeat(63), 'rv-' + 'a'.repeat(65), 'rv-' + 'g'.repeat(64),
  'RV-' + 'a'.repeat(64), 'rv-', null, undefined, 123, '', {}, [],
];
for (const value of baseInputs) {
  eq(clientProtocol.isValidBaseRevision(value), protocol.isValidBaseRevision(value),
    `isValidBaseRevision 两端一致：${String(value).slice(0, 24)}`);
}

const changeCases = [
  [{ baseRevision: RV, edits: [{ oldText: '标题A', newText: '标题B' }, { oldText: '要删掉的字', newText: '' }] }, undefined],
  [{ edits: [{ oldText: 'a', newText: 'b' }] }, RV],
  [{ baseRevision: 'not-a-revision', edits: [{ oldText: 'a', newText: 'b' }] }, RV2],
  [{ baseRevision: shortRv, edits: [{ oldText: 'a', newText: 'b' }] }, undefined],
  [{ baseRevision: shortRv, edits: [{ oldText: 'a', newText: 'b' }] }, RV],
  [{ baseRevision: RV, edits: [] }, undefined],
  [{ baseRevision: RV, edits: Array.from({ length: 9 }, (_, i) => ({ oldText: 'a' + i, newText: 'b' })) }, undefined],
  [{ baseRevision: RV, edits: [{ oldText: 'x'.repeat(64001), newText: 'b' }] }, undefined],
  [{ baseRevision: RV, edits: [{ oldText: 'a', newText: 'x'.repeat(64001) }] }, undefined],
  [{ baseRevision: RV, edits: [
    { oldText: 'x'.repeat(40000), newText: 'y'.repeat(40000) },
    { oldText: 'x'.repeat(40000), newText: 'y'.repeat(40000) },
    { oldText: 'x'.repeat(40000), newText: 'y'.repeat(40000) },
  ] }, undefined],
  [{ baseRevision: RV, edits: [{ oldText: 'same', newText: 'same' }] }, undefined],
  [{ baseRevision: RV, edits: [{ oldText: '', newText: 'b' }] }, undefined],
  [{ baseRevision: RV, edits: [{ oldText: 'a', newText: 1 }] }, undefined],
  [{ baseRevision: RV, edits: 'not-array' }, undefined],
  [{ baseRevision: RV }, undefined],
  [null, undefined], ['x', undefined], [[], undefined],
];
for (const [raw, fallback] of changeCases) {
  eq(clientProtocol.normalizeChange(raw, fallback), protocol.normalizeChange(raw, fallback),
    `normalizeChange 两端一致：${serialize(raw).slice(0, 60)}`);
}

const replyNotes = [
  { id: 'n-1-1', kind: 'element', anchor: { selector: 'body > h1', tag: 'h1', label: 'h1', excerpt: '季度增长复盘' }, comment: '层级不清。' },
  { id: 'n-1-2', kind: 'element', anchor: { selector: '#cta', tag: 'button', label: 'button', excerpt: '查看方案' }, comment: '不够醒目。\n请提高对比。' },
];
const replyCases = [
  ['直接 JSON', '说明\n```json\n' + JSON.stringify({ batchId: 'b-1', items: [
    { noteId: 'n-1-1', reply: ' 已调整。 ', needsConfirmation: true },
    { noteId: 'n-1-999', reply: '不属于本批。' },
    { noteId: 'n-1-2', reply: '已提高对比度。' },
  ] }) + '\n```', 'b-1', ['n-1-1', 'n-1-2'], undefined],
  ['ref 序号映射', JSON.stringify({ items: [
    { ref: 2, reply: '先提高对比度。' }, { ref: 1, reply: '标题改结论句。' },
    { ref: 0, reply: '越界。' }, { ref: 3, reply: '越界。' }, { ref: 1.5, reply: '非整数。' },
  ] }), 'b-7', ['n-1-1', 'n-1-2'], undefined],
  ['旧 noteId/batchId', JSON.stringify({ batchId: 'b-2', items: [{ noteId: 'n-1-1', reply: '另一个批次。' }] }), 'b-1', ['n-1-1'], undefined],
  ['省略 batchId 仅本批', JSON.stringify({ items: [{ noteId: 'n-1-2', reply: '只回应第二条。' }, { noteId: 'n-9-9', reply: '外批。' }] }), 'b-1', ['n-1-1', 'n-1-2'], undefined],
  ['NOTE 行兜底', '[NOTE:n-1-1] 逐行兜底回应。\n[M5D_NOTE: n-1-2] 第二行回应。\n[NOTE:unknown] 忽略。', 'b-1', ['n-1-1', 'n-1-2'], undefined],
  ['无回执', '{坏 JSON', 'b-1', ['n-1-1'], undefined],
  ['change + 兜底修订', JSON.stringify({ batchId: 'b-1', items: [{ noteId: 'n-1-1', reply: '改', change: { edits: [{ oldText: '旧', newText: '新' }] } }] }), 'b-1', ['n-1-1'], { baseRevision: RV }],
  ['change 非法 base + 短兜底', JSON.stringify({ batchId: 'b-1', items: [{ noteId: 'n-1-1', reply: '改', change: { baseRevision: shortRv, edits: [{ oldText: '旧', newText: '新' }] } }] }), 'b-1', ['n-1-1'], { baseRevision: shortRv }],
  ['非法 change 丢弃但保留 reply', JSON.stringify({ batchId: 'b-1', items: [{ noteId: 'n-1-1', reply: '只是回应', change: { baseRevision: 'bad', edits: [{ oldText: '', newText: 'x' }] } }] }), 'b-1', ['n-1-1'], undefined],
];
for (const [label, text, batchId, allowed, opts] of replyCases) {
  eq(clientProtocol.parseReplyItems(text, batchId, allowed, opts), protocol.parseReplyItems(text, batchId, allowed, opts),
    `parseReplyItems 两端一致：${label}`);
}

const builderCases = [
  ['b-7', replyNotes, { title: '落地提案.html', chatLineUnits: 20 }],
  ['b-7', replyNotes, { title: '落地提案.html', chatLineUnits: 60 }],
  ['b-1', [replyNotes[0]], { artifact: { title: '成果标题' } }],
  ['b-1', [{ kind: 'text', anchor: {}, comment: '没有可见文字的长批注，'.repeat(12) }], { chatLineUnits: 18 }],
];
for (const [batchId, notes, options] of builderCases) {
  eq(clientProtocol.buildBatchMessage(batchId, notes, options), protocol.buildBatchMessage(batchId, notes, options),
    `buildBatchMessage 两端一致：${batchId}/${serialize(options).slice(0, 40)}`);
}
for (const [text, batchId] of [
  ['[[M5D_BATCH b-1]]', 'b-1'],
  ['[[M5D_BATCH b-10]]', 'b-1'],
  [protocol.buildBatchMessage('b-1', replyNotes), 'b-1'],
  ['没有批次', 'b-1'],
  [null, 'b-1'],
]) {
  eq(clientProtocol.containsBatchMarker(text, batchId), protocol.containsBatchMarker(text, batchId),
    `containsBatchMarker 两端一致：${String(text).slice(0, 24)}`);
}
for (const text of ['前文 {"a":"} 不是结尾 {","nested":{"x":1}} 中段 {"b":2} 尾 {bad', '{bad', '']) {
  eq(clientProtocol.balancedJsonCandidates(text), protocol.balancedJsonCandidates(text), 'balancedJsonCandidates 两端一致');
  eq(clientProtocol.chatUnits(text), protocol.chatUnits(text), 'chatUnits 两端一致');
  eq(clientProtocol.wrapForConversation(text, 16), protocol.wrapForConversation(text, 16), 'wrapForConversation 两端一致');
}
for (const [name, value] of Object.entries({
  BATCH_OPEN_PREFIX: protocol.BATCH_OPEN_PREFIX,
  BATCH_CLOSE: protocol.BATCH_CLOSE,
  REPLY_SCHEMA_HINT: protocol.REPLY_SCHEMA_HINT,
  CHANGE_LIMITS: protocol.CHANGE_LIMITS,
})) {
  eq(clientProtocol[name], value, `协议常量两端一致：${name}`);
}
const oldReady = { changeStatus: 'ready', change: { baseRevision: RV, edits: [{ oldText: 'a', newText: 'b' }] } };
for (const current of [RV, RV2, shortRv, '', null]) {
  eq(clientProtocol.isChangeBasedOnOldRevision(oldReady, current), protocol.isChangeBasedOnOldRevision(oldReady, current),
    `isChangeBasedOnOldRevision 两端一致：${String(current).slice(0, 24)}`);
}

// ── 3. 上限单一来源与派生 ────────────────────────────────────────────────
ok(protocol.CHANGE_LIMITS.maxEdits === 8 && protocol.CHANGE_LIMITS.maxOldChars === 64000
  && protocol.CHANGE_LIMITS.maxNewChars === 64000 && protocol.CHANGE_LIMITS.maxTotalChars === 192000,
  'CHANGE_LIMITS 保持既定值');
eq(WRITEBACK_LIMITS, { ...protocol.CHANGE_LIMITS, maxEntryBytes: 4 * 1024 * 1024 },
  'WRITEBACK_LIMITS = CHANGE_LIMITS + maxEntryBytes');
ok(WRITEBACK_LIMITS.maxEntryBytes === 4 * 1024 * 1024 && Object.isFrozen(WRITEBACK_LIMITS),
  'WRITEBACK_LIMITS.maxEntryBytes=4MiB 且冻结');
for (const key of Object.keys(protocol.CHANGE_LIMITS)) {
  ok(WRITEBACK_LIMITS[key] === protocol.CHANGE_LIMITS[key], `WRITEBACK_LIMITS.${key} 来自 CHANGE_LIMITS`);
}
const wbSource = read('packages/dsh-workbench/lib/m6-writeback.js');
ok(wbSource.includes("from '../vendor/workbench-core/index.js'") && wbSource.includes('...CHANGE_LIMITS'),
  'm6-writeback.js 从 vendor 导入并展开 CHANGE_LIMITS');
ok(!/maxEdits\s*:\s*8\b/.test(wbSource) && !/\b64000\b/.test(wbSource) && !/\b192000\b/.test(wbSource),
  'm6-writeback.js 不再写死 8/64000/192000');
const reviewCoreSource = read('packages/dsh-workbench/review/src/review-shell-core.js');
ok(reviewCoreSource.includes('CHANGE_LIMITS.maxEdits') && reviewCoreSource.includes('CHANGE_LIMITS.maxOldChars')
  && reviewCoreSource.includes('CHANGE_LIMITS.maxNewChars') && !/\b64000\b/.test(reviewCoreSource),
  '评审壳 normalizeChangeField 的截断上限来自 CHANGE_LIMITS，不再写死 8/64000');

// 遍历运行时源码（排除生成副本、测试/门禁脚本），确认 CHANGE_LIMITS 只有权威源一处定义、
// 严格修订正则只出现在权威 protocol.js。
function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'review-assets' || entry === 'test' || entry === 'tests') continue;
    const full = resolve(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (/\.(?:m?js)$/.test(entry)) out.push(full);
  }
  return out;
}
const generatedOrTest = new Set([
  'packages/dsh-workbench/review/src/protocol.mjs',
  'packages/dsh-workbench/vendor/workbench-core/protocol.js',
  'packages/dsh-workbench/client-m2.js',
  'packages/workbench-core/protocol.js',
]);
const derivedCopies = new Set([
  'packages/dsh-workbench/review/src/protocol.mjs',
  'packages/dsh-workbench/vendor/workbench-core/protocol.js',
  'packages/dsh-workbench/client-m2.js',
]);
const runtimeFiles = walk(resolve(repo, 'packages'))
  .map((full) => relative(repo, full).split(sep).join('/'))
  .filter((rel) => !rel.split('/').some((part) => part.startsWith('verify-')));
const limitDefiners = [];
const strictRegexHolders = [];
for (const rel of runtimeFiles) {
  const source = rel === 'packages/dsh-workbench/client-m2.js'
    ? read(rel).replace(clientBlock, '')
    : read(rel);
  if (!derivedCopies.has(rel) && /CHANGE_LIMITS\s*=(?!=)/.test(source)) limitDefiners.push(rel);
  if (!generatedOrTest.has(rel) && /rv-\[0-9a-f\]\{64\}/.test(source)) strictRegexHolders.push(rel);
}
eq(limitDefiners, ['packages/workbench-core/protocol.js'], 'CHANGE_LIMITS 只在权威 protocol.js 定义（其余均为生成副本）');
eq(strictRegexHolders, [], '运行时源码中严格 64 位修订正则只存在于权威 protocol.js');
ok(read('packages/dsh-workbench/lib/m2-manager.js').includes('isValidBaseRevision(baseRevision)'),
  'Host 写回 baseRevision 校验使用 protocol 的 isValidBaseRevision');
ok(!/isValidRevisionId\(baseRevision\)/.test(read('packages/dsh-workbench/lib/m2-manager.js')),
  'Host 写回 baseRevision 不再用历史宽松 isValidRevisionId');

// ── 4. 严格 baseRevision 与历史修订兼容 ─────────────────────────────────
ok(protocol.isValidBaseRevision(RV) === true && protocol.isValidBaseRevision('rv-' + 'f'.repeat(64)) === true,
  'isValidBaseRevision 接受 rv-<64hex>');
ok(protocol.isValidBaseRevision(shortRv) === false && protocol.isValidBaseRevision('rv-' + 'a'.repeat(8)) === false,
  'isValidBaseRevision 拒绝 8 位历史短修订');
ok(protocol.isValidBaseRevision('rv-' + 'a'.repeat(63)) === false
  && protocol.isValidBaseRevision('rv-' + 'a'.repeat(65)) === false
  && protocol.isValidBaseRevision('rv-' + 'g'.repeat(64)) === false
  && protocol.isValidBaseRevision(null) === false && protocol.isValidBaseRevision(undefined) === false,
  'isValidBaseRevision 严格 64 位小写 hex 且拒绝非字符串');
ok(protocol.isValidBaseRevision('rv-' + 'a'.repeat(8)) === false && isValidRevisionId('rv-' + 'a'.repeat(8)) === true,
  '同一 8 位短修订：baseRevision 拒绝、历史 revision 接受（有意分层）');
for (const value of ['rv-abcd1234', 'rv-' + 'a'.repeat(8), 'rv-' + 'a'.repeat(24), 'rv-' + 'a'.repeat(64)]) {
  ok(vendorCore.isValidRevisionId(value) === true, `isValidRevisionId 保持历史兼容：${value.slice(0, 16)}…`);
}
for (const value of ['rv-', 'rv-aaaa', 'rv-abc', 'rv-' + 'a'.repeat(7), 'rv-' + 'a'.repeat(65), 'rv-' + 'g'.repeat(8), 'RV-abcd1234', null, 123]) {
  ok(vendorCore.isValidRevisionId(value) === false, `isValidRevisionId 拒绝非法值：${String(value).slice(0, 16)}`);
}
ok(vendorCore.CHANGE_LIMITS.maxEdits === protocol.CHANGE_LIMITS.maxEdits, 'vendor 与权威共享同一套上限数值');

// 历史 m2 记录（短修订 rv-abcd1234 / rv-abcdef12，rv- 后 8 位 hex）必须继续通过结构校验。
const workbench = createWorkbenchRecord({
  id: 'wb-abcd', path: '/tmp/h/index.html', entryName: 'index.html',
  type: 'html', adapterId: 'html-direct', viewerId: 'html-iframe', layout: 'sidebar-right', createdAt: 1,
});
const artifact = createArtifactRecord({ workbench, title: '历史成果', revision: 'rv-abcd1234', now: 1 });
artifact.viewedRevision = 'rv-abcdef12';
artifact.target = {
  schemaVersion: 1,
  receipt: 'WB-1234abcd',
  artifactId: 'wb-abcd',
  revision: 'rv-abcd1234',
  locator: { scheme: 'html-dom', version: 1, value: { kind: 'element', selector: '#x', tag: 'p' } },
  label: null, excerpt: null, createdAt: 1, insertedAt: null, stale: false, staleReason: null,
};
function tryValidate(label, fn) {
  let error = null;
  let value;
  try { value = fn(); } catch (err) { error = err; }
  ok(error === null, label, error ? String(error && error.stack ? error.stack : error) : '');
  return value;
}
tryValidate('历史 target 短修订仍通过 validateTargetRecord', () => validateTargetRecord(artifact.target));
tryValidate('历史 artifact（短 revision/viewedRevision/target）仍通过 validateArtifactRecord', () => validateArtifactRecord(artifact));
const session = createSessionRecord('sess-hist', '/tmp');
session.currentId = artifact.id;
session.order = [artifact.id];
session.artifacts = { [artifact.id]: artifact };
tryValidate('历史 session 记录（当前/历史修订为短 rv-）仍通过 validateSessionRecord', () => validateSessionRecord(session));
tryValidate('历史 history 元数据（短修订）仍通过 validateHistoryMetadata', () => validateHistoryMetadata([{
  revision: 'rv-abcd1234', state: 'complete', at: 1, entryName: 'index.html', fileCount: 1, totalBytes: 10, reason: null,
}]));
tryValidate('历史 versions 元数据（短修订）仍通过 validateVersionsMetadata', () => validateVersionsMetadata({
  items: [{ number: 1, id: 'v1', revision: 'rv-abcd1234', committedAt: 1, state: 'complete', entryName: 'index.html', summary: '初始', reason: null }],
  nextNumber: 2,
  currentId: 'v1',
  pending: { revision: 'rv-abcdef12', entryName: 'index.html', since: 1, updatedAt: 1 },
}));
tryValidate('64 位当前修订 artifact 通过校验', () => validateArtifactRecord({ ...artifact, revision: RV, viewedRevision: RV2, target: { ...artifact.target, revision: RV } }));

console.log('\n' + (failures.length === 0
  ? `✅ R3-5 协议单一来源/跨端契约全部通过（${passed} 项）`
  : `❌ R3-5 协议契约 ${failures.length} 项失败（通过 ${passed} 项）`));
process.exit(failures.length === 0 ? 0 : 1);
