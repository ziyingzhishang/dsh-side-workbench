// 批注回应工具卡通道 · 客户端行为回归（Node VM 加载真实 client-m2.js）。
// 覆盖：只投影 workbench_reply 调用/结果、工具成功回填、插话容忍、失败/无结果/
// 错 batchId 不填、旧 JSON 兜底、工具优先不混用、宿主批次同步请求体与清除时序。
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const client = readFileSync(new URL('../../client-m2.js', import.meta.url), 'utf8');
const BASE_REVISION = 'rv-' + 'b'.repeat(64);

let fetchCalls = [];
let fetchMode = 'ok';
const deferredFetches = [];
const sandbox = {
  window: {
    __ModuleLoader__: { load(def) { sandbox.def = def; } },
    addEventListener() {},
    removeEventListener() {},
  },
  console, URL, Date, setTimeout, clearTimeout, setInterval, clearInterval,
  fetch: async (url, options) => {
    fetchCalls.push({ url, options });
    if (fetchMode === 'reject') throw new Error('network down');
    if (fetchMode === 'not-ok') return { ok: false, status: 500, json: async () => ({ ok: false }) };
    if (fetchMode === 'manual') return new Promise((resolve, reject) => { deferredFetches.push({ resolve, reject }); });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  },
};
vm.runInNewContext(client, sandbox, { filename: 'client-m2.js' });

let pendingEffects = [];
const fakeReact = {
  createElement: () => ({}), useRef: (value) => ({ current: value }), useState: (v) => [v, () => {}],
  useCallback: (f) => f, useEffect: (fn) => { pendingEffects.push(fn); }, useMemo: (f) => f(),
  useReducer: (r, v) => [v, () => {}],
};
const mod = sandbox.def.factory((name) => {
  if (name === 'react') return fakeReact;
  throw new Error('unexpected require ' + name);
});
const api = mod.__workbenchM2;
const review = api && api.review;

// 最小 React 挂载：真实执行组件 render 与 effect，用于验证评审窗卸载时的 cleanup。
function mountReviewView(props) {
  pendingEffects = [];
  const node = api.ReviewWorkbenchView(props);
  const effects = pendingEffects;
  pendingEffects = [];
  const entries = effects.map((fn) => ({ fn, cleanup: fn() }));
  return {
    node,
    entries,
    unmount() {
      for (const { cleanup } of entries) {
        if (typeof cleanup === 'function') cleanup();
      }
    },
  };
}

function makeBatch(overrides = {}) {
  return {
    id: 'b-1',
    noteIds: ['n-1', 'n-2', 'n-3', 'n-4'],
    baseRevision: BASE_REVISION,
    ...overrides,
  };
}
function flush() { return new Promise((resolve) => setTimeout(resolve, 0)); }
const ITEMS_4 = [
  { ref: 1, reply: '回应 1' },
  { ref: 2, reply: '回应 2', change: { edits: [{ oldText: '旧说', newText: '新说' }] } },
  { ref: 3, reply: '回应 3' },
  { ref: 4, reply: '回应 4' },
];
function ev(type, data, time) {
  return { type: 'event', event: { type, data, time } };
}
function toolCall(callId, name, args, time) {
  return ev('tool/call', { callId, name, arguments: args }, time);
}
function toolResult(callId, { isError = false } = {}, time, viaSourceOnly = false) {
  const message = viaSourceOnly
    ? { source: { callId }, ...(isError ? { isError: true } : {}) }
    : { toolCallId: callId, isError, source: { callId } };
  return ev('tool/result', { message }, time);
}

test('projectReviewEvents 只投影 workbench_reply 的调用与结果，并规范化 argsRaw', () => {
  const args = { batchId: 'b-1', items: [{ ref: 1, reply: 'x' }] };
  const events = api.projectReviewEvents({
    entries: [
      ev('user/message', { source: { kind: 'user' }, content: '《提案》要调整这 1 处：' }, 1),
      ev('turn/start', { turn: 7 }, 2),
      toolCall('c1', 'workbench_reply', args, 3),
      toolCall('c2', 'workbench_reply', JSON.stringify(args), 4),
      toolCall('c3', 'workbench_context', '{"receipt":"WB-1"}', 5),
      toolResult('c1', {}, 6),
      toolResult('c2', {}, 7, true),
      toolResult('c3', {}, 8),
    ],
  });
  assert.equal(events[0].kind, 'user');
  const calls = events.filter((item) => item.kind === 'tool-call');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].callId, 'c1');
  assert.equal(calls[0].name, 'workbench_reply');
  assert.equal(calls[0].argsRaw, JSON.stringify(args), '对象 arguments 规范化为 JSON 字符串');
  assert.equal(calls[0].turn, 7);
  assert.equal(calls[1].argsRaw, JSON.stringify(args), '字符串 arguments 原样保留');
  const results = events.filter((item) => item.kind === 'tool-result');
  assert.equal(results.length, 2);
  assert.deepEqual(Array.from(results, (item) => [item.callId, item.isError]), [['c1', false], ['c2', false]]);
  assert.ok(!events.some((item) => item.callId === 'c3'), '其他工具不投影');
  assert.ok(!events.some((item) => item.kind === 'assistant'), '无正文消息时不留空助手项');
});

test('projectReviewEvents 判定失败的工具结果（isError 或 data.error）', () => {
  const events = api.projectReviewEvents({
    entries: [
      toolCall('c1', 'workbench_reply', '{}', 1),
      toolCall('c2', 'workbench_reply', '{}', 2),
      toolResult('c1', { isError: true }, 3),
      ev('tool/result', { message: { toolCallId: 'c2', source: { callId: 'c2' } }, error: 'boom' }, 4),
    ],
  });
  const results = events.filter((item) => item.kind === 'tool-result');
  assert.deepEqual(Array.from(results, (item) => item.isError), [true, true]);
});

test('reviewToolReply：工具成功回填 4/4、改稿规范化并填 baseRevision', () => {
  const batch = makeBatch();
  const events = [
    { kind: 'user', text: '《提案》要调整这 4 处：' },
    { kind: 'tool-call', callId: 'c1', name: 'workbench_reply', argsRaw: JSON.stringify({ batchId: 'b-1', items: ITEMS_4 }) },
    { kind: 'tool-result', callId: 'c1', isError: false },
  ];
  const found = review.reviewToolReply(events, 0, batch);
  assert.equal(found.size, 4);
  assert.deepEqual([...found.keys()], ['n-1', 'n-2', 'n-3', 'n-4']);
  assert.equal(found.get('n-1').reply, '回应 1');
  assert.equal(found.get('n-4').reply, '回应 4');
  assert.ok(found.get('n-2').change, '改稿建议应被规范化为 change');
  assert.deepEqual(JSON.parse(JSON.stringify(found.get('n-2').change.edits)), [{ oldText: '旧说', newText: '新说' }]);
  assert.equal(found.get('n-2').change.baseRevision, BASE_REVISION, '缺失 baseRevision 用批次兜底');
  assert.equal(found.get('n-3').change, undefined, '没有 change 的条目不得臆造改稿');

  const selected = review.reviewReplyForBatch(events, 0, batch);
  assert.equal(selected.size, 4);
  assert.equal(selected.get('n-1').reply, '回应 1');
});

test('reviewToolReply：用户插话不关闭工具配对（消息前或调用/结果之间均可）', () => {
  const batch = makeBatch();
  const argsRaw = JSON.stringify({ batchId: 'b-1', items: ITEMS_4 });
  const before = [
    { kind: 'user', text: '批次' },
    { kind: 'user', text: '插话' },
    { kind: 'tool-call', callId: 'c1', name: 'workbench_reply', argsRaw },
    { kind: 'tool-result', callId: 'c1', isError: false },
  ];
  assert.equal(review.reviewToolReply(before, 0, batch).size, 4, '批次消息与工具调用之间插话仍可回填');

  const middle = [
    { kind: 'user', text: '批次' },
    { kind: 'tool-call', callId: 'c1', name: 'workbench_reply', argsRaw },
    { kind: 'user', text: '插话' },
    { kind: 'tool-result', callId: 'c1', isError: false },
  ];
  assert.equal(review.reviewToolReply(middle, 0, batch).size, 4, '工具调用与结果之间插话仍可回填');
});

test('reviewToolReply：失败/无结果/错 batchId/其他工具都不填', () => {
  const batch = makeBatch();
  const argsRaw = JSON.stringify({ batchId: 'b-1', items: ITEMS_4 });
  const base = [{ kind: 'user', text: '批次' }, { kind: 'tool-call', callId: 'c1', name: 'workbench_reply', argsRaw }];
  assert.equal(review.reviewToolReply([...base, { kind: 'tool-result', callId: 'c1', isError: true }], 0, batch).size, 0, '失败结果不填');
  assert.equal(review.reviewToolReply([...base], 0, batch).size, 0, '无结果不填');
  const wrongBatch = [
    { kind: 'user', text: '批次' },
    { kind: 'tool-call', callId: 'c1', name: 'workbench_reply', argsRaw: JSON.stringify({ batchId: 'b-old', items: ITEMS_4 }) },
    { kind: 'tool-result', callId: 'c1', isError: false },
  ];
  assert.equal(review.reviewToolReply(wrongBatch, 0, batch).size, 0, '其他 batchId 不填');
  const otherTool = [
    { kind: 'user', text: '批次' },
    { kind: 'tool-call', callId: 'c1', name: 'workbench_context', argsRaw },
    { kind: 'tool-result', callId: 'c1', isError: false },
  ];
  assert.equal(review.reviewToolReply(otherTool, 0, batch).size, 0, '其他工具不认');
  const unpaired = [...base, { kind: 'tool-result', callId: 'c-other', isError: false }];
  assert.equal(review.reviewToolReply(unpaired, 0, batch).size, 0, '结果 callId 不配对不填');
});

test('reviewToolReply：同批多个成功调用，后一个按 noteId 覆盖前一个', () => {
  const batch = makeBatch();
  const first = ITEMS_4.map((item) => ({ ...item, reply: '旧 ' + item.ref }));
  const second = ITEMS_4.map((item) => ({ ...item, reply: '新 ' + item.ref }));
  const events = [
    { kind: 'user', text: '批次' },
    { kind: 'tool-call', callId: 'c1', name: 'workbench_reply', argsRaw: JSON.stringify({ batchId: 'b-1', items: first }) },
    { kind: 'tool-result', callId: 'c1', isError: false },
    { kind: 'tool-call', callId: 'c2', name: 'workbench_reply', argsRaw: JSON.stringify({ batchId: 'b-1', items: second }) },
    { kind: 'tool-result', callId: 'c2', isError: false },
  ];
  const found = review.reviewToolReply(events, 0, batch);
  assert.equal(found.size, 4);
  assert.equal(found.get('n-1').reply, '新 1');
  assert.equal(found.get('n-4').reply, '新 4');
});

test('reviewReplyForBatch：工具优先、不与正文 JSON 混用；无工具成功时回落旧 JSON', () => {
  const batch = makeBatch();
  const jsonText = '```json\n' + JSON.stringify({
    items: ITEMS_4.map((item) => ({ ref: item.ref, reply: 'JSON ' + item.ref })),
  }) + '\n```';

  // 工具成功只回 1 条，正文 JSON 还有全部 4 条：只认工具结果，不混合。
  const toolPartial = [
    { kind: 'user', text: '批次' },
    { kind: 'tool-call', callId: 'c1', name: 'workbench_reply', argsRaw: JSON.stringify({ batchId: 'b-1', items: [{ ref: 1, reply: '工具 1' }] }) },
    { kind: 'tool-result', callId: 'c1', isError: false },
    { kind: 'assistant', text: jsonText },
  ];
  const selected = review.reviewReplyForBatch(toolPartial, 0, batch);
  assert.equal(selected.size, 1, '工具成功后不得再用 JSON 补齐');
  assert.equal(selected.get('n-1').reply, '工具 1');

  // 没有工具调用：回落旧 JSON 正文配对。
  const jsonOnly = [
    { kind: 'user', text: '批次' },
    { kind: 'assistant', text: jsonText },
  ];
  const legacy = review.reviewReplyForBatch(jsonOnly, 0, batch);
  assert.equal(legacy.size, 4);
  assert.equal(legacy.get('n-1').reply, 'JSON 1');

  // 工具失败：回落旧 JSON。
  const toolFailed = [
    { kind: 'user', text: '批次' },
    { kind: 'tool-call', callId: 'c1', name: 'workbench_reply', argsRaw: JSON.stringify({ batchId: 'b-1', items: ITEMS_4 }) },
    { kind: 'tool-result', callId: 'c1', isError: true },
    { kind: 'assistant', text: jsonText },
  ];
  assert.equal(review.reviewReplyForBatch(toolFailed, 0, batch).size, 4, '工具失败时旧 JSON 仍可回填');

  // 工具成功但 batchId 不匹配：回落旧 JSON。
  const toolWrongBatch = [
    { kind: 'user', text: '批次' },
    { kind: 'tool-call', callId: 'c1', name: 'workbench_reply', argsRaw: JSON.stringify({ batchId: 'b-old', items: ITEMS_4 }) },
    { kind: 'tool-result', callId: 'c1', isError: false },
    { kind: 'assistant', text: jsonText },
  ];
  assert.equal(review.reviewReplyForBatch(toolWrongBatch, 0, batch).size, 4, '错 batchId 的结果不算工具回填');

  // 工具成功且正文也有 JSON：工具优先，不混合。
  const both = [
    { kind: 'user', text: '批次' },
    { kind: 'tool-call', callId: 'c1', name: 'workbench_reply', argsRaw: JSON.stringify({ batchId: 'b-1', items: ITEMS_4 }) },
    { kind: 'tool-result', callId: 'c1', isError: false },
    { kind: 'assistant', text: jsonText },
  ];
  const picked = review.reviewReplyForBatch(both, 0, batch);
  assert.equal(picked.size, 4);
  assert.equal(picked.get('n-1').reply, '回应 1', '工具结果优先于 JSON');
});

test('端到端（投影）：tool/call 参数为对象时仍按 batchId 回填 4/4；插话后仍回填', () => {
  const batch = makeBatch();
  const entries = [
    ev('turn/start', { turn: 3 }, 1),
    ev('user/message', { source: { kind: 'user' }, content: '《提案》要调整这 4 处：\n\n1. 「A」\n   批注' }, 2),
    toolCall('c1', 'workbench_reply', { batchId: 'b-1', items: ITEMS_4 }, 3),
    ev('user/message', { source: { kind: 'user' }, content: '先等等，我插一句' }, 4),
    toolResult('c1', {}, 5),
  ];
  const events = api.projectReviewEvents({ entries });
  const userIndex = events.findIndex((item) => item.kind === 'user');
  const found = review.reviewReplyForBatch(events, userIndex, batch);
  assert.equal(found.size, 4);
  assert.equal(found.get('n-2').reply, '回应 2');
});

test('宿主批次同步 helper：请求体、签名去重、按 batchId 清除与顺序', async () => {
  review.hostBatch.reset();
  fetchCalls = [];
  fetchMode = 'ok';
  const batch = makeBatch();
  review.hostBatch.syncActive('s-1', 'wb-a', batch);
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, '/api/dsh-workbench/m2/review/batch');
  assert.equal(fetchCalls[0].options.method, 'POST');
  assert.equal(fetchCalls[0].options.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(fetchCalls[0].options.body), {
    sessionId: 's-1',
    batch: { id: 'b-1', noteIds: ['n-1', 'n-2', 'n-3', 'n-4'], artifactId: 'wb-a', baseRevision: BASE_REVISION },
  });

  // 同一批次重复同步不重复发请求。
  await flush();
  review.hostBatch.syncActive('s-1', 'wb-a', batch);
  assert.equal(fetchCalls.length, 1);

  // 按 batchId 条件清除：请求体明确携带 batchId 与 batch:null。
  review.hostBatch.clear('s-1', 'b-1');
  assert.equal(fetchCalls.length, 2);
  assert.deepEqual(JSON.parse(fetchCalls[1].options.body), { sessionId: 's-1', batch: null, batchId: 'b-1' });
  await flush();
  review.hostBatch.clear('s-1', 'b-1');
  assert.equal(fetchCalls.length, 2, '同一清除重复不发');

  // 新批次先同步、迟到旧批次再清除：两条请求都会发出，由宿主按 batchId 条件裁决。
  review.hostBatch.syncActive('s-1', 'wb-a', makeBatch({ id: 'b-2' }));
  assert.equal(fetchCalls.length, 3);
  await flush();
  review.hostBatch.clear('s-1', 'b-1');
  assert.equal(fetchCalls.length, 4);
  assert.deepEqual(JSON.parse(fetchCalls[3].options.body), { sessionId: 's-1', batch: null, batchId: 'b-1' });
  await flush();

  // 空 baseRevision 不发送该字段。
  review.hostBatch.syncActive('s-2', 'wb-a', { id: 'b-9', noteIds: ['n-1'], baseRevision: '' });
  const plain = JSON.parse(fetchCalls[4].options.body);
  assert.equal(fetchCalls.length, 5);
  assert.ok(!('baseRevision' in plain.batch));

  // 缺少必要字段时不发请求。
  const before = fetchCalls.length;
  review.hostBatch.syncActive('s-3', 'wb-a', { id: '', noteIds: ['n-1'] });
  review.hostBatch.syncActive('s-3', 'wb-a', { id: 'b-3', noteIds: [] });
  review.hostBatch.clear('s-3', '');
  assert.equal(fetchCalls.length, before);
});

test('宿主批次同步失败静默（网络失败不抛出、不弹错）', async () => {
  review.hostBatch.reset();
  fetchCalls = [];
  fetchMode = 'reject';
  review.hostBatch.syncActive('s-err', 'wb-a', makeBatch({ id: 'b-err' }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  fetchMode = 'ok';
  assert.equal(fetchCalls.length, 1, '请求已尝试且失败被静默吞掉');
});

test('宿主批次同步：网络失败不记录签名、同签名可重试，成功后仍去重', async () => {
  const batch = makeBatch({ id: 'b-retry', noteIds: ['n-1'] });
  review.hostBatch.reset();
  fetchCalls = [];
  fetchMode = 'reject';
  review.hostBatch.syncActive('s-retry-set', 'wb-a', batch);
  await flush();
  assert.equal(fetchCalls.length, 1);
  fetchMode = 'ok';
  review.hostBatch.syncActive('s-retry-set', 'wb-a', batch);
  assert.equal(fetchCalls.length, 2, '网络失败后同签名应重试');
  await flush();
  review.hostBatch.syncActive('s-retry-set', 'wb-a', batch);
  assert.equal(fetchCalls.length, 2, '重试成功后恢复去重');
});

test('宿主批次同步：response.ok===false 视为失败，同签名可重试', async () => {
  const batch = makeBatch({ id: 'b-retry-ok', noteIds: ['n-1'] });
  review.hostBatch.reset();
  fetchCalls = [];
  fetchMode = 'not-ok';
  review.hostBatch.syncActive('s-retry-ok', 'wb-a', batch);
  await flush();
  assert.equal(fetchCalls.length, 1);
  fetchMode = 'ok';
  review.hostBatch.syncActive('s-retry-ok', 'wb-a', batch);
  assert.equal(fetchCalls.length, 2, 'response.ok === false 同样视为失败并允许重试');
  await flush();
  review.hostBatch.syncActive('s-retry-ok', 'wb-a', batch);
  assert.equal(fetchCalls.length, 2, '成功后才记录签名，之后去重');
});

test('宿主批次清除：失败后可重试，成功后仍去重', async () => {
  review.hostBatch.reset();
  fetchCalls = [];
  fetchMode = 'reject';
  review.hostBatch.clear('s-retry-clear', 'b-1');
  await flush();
  assert.equal(fetchCalls.length, 1);
  fetchMode = 'ok';
  review.hostBatch.clear('s-retry-clear', 'b-1');
  assert.equal(fetchCalls.length, 2, '清除失败后同签名应重试');
  await flush();
  review.hostBatch.clear('s-retry-clear', 'b-1');
  assert.equal(fetchCalls.length, 2, '清除成功后恢复去重');
});

test('宿主批次同步：旧请求迟到成功不覆盖新签名', async () => {
  review.hostBatch.reset();
  fetchCalls = [];
  deferredFetches.length = 0;
  fetchMode = 'manual';
  const oldBatch = makeBatch({ id: 'b-old', noteIds: ['n-1'] });
  const newBatch = makeBatch({ id: 'b-new', noteIds: ['n-1'] });
  review.hostBatch.syncActive('s-late', 'wb-a', oldBatch);
  review.hostBatch.syncActive('s-late', 'wb-a', newBatch);
  assert.equal(fetchCalls.length, 2);
  assert.equal(deferredFetches.length, 2);
  deferredFetches[1].resolve({ ok: true, status: 200 });
  await flush();
  deferredFetches[0].resolve({ ok: true, status: 200 });
  await flush();
  review.hostBatch.syncActive('s-late', 'wb-a', newBatch);
  assert.equal(fetchCalls.length, 2, '新签名仍保持去重');
  review.hostBatch.syncActive('s-late', 'wb-a', oldBatch);
  assert.equal(fetchCalls.length, 3, '迟到旧成功不应把旧签名重新记为当前');
  deferredFetches[2].resolve({ ok: true, status: 200 });
  await flush();
  fetchMode = 'ok';
});

test('更新批次后宿主同步：发送新 noteIds（过滤空值、去重），清空选择按 batchId 清除', () => {
  review.hostBatch.reset();
  fetchCalls = [];
  fetchMode = 'ok';
  const batch = makeBatch({ id: 'b-replace', noteIds: ['n-1', 'n-2', 'n-3', 'n-4'] });
  review.hostBatch.syncAfterReplace('s-replace', 'wb-a', batch, ['n-2', '', null, 'n-2', 'n-3', 7]);
  assert.equal(fetchCalls.length, 1);
  const body = JSON.parse(fetchCalls[0].options.body);
  assert.equal(body.sessionId, 's-replace');
  assert.deepEqual(body.batch, {
    id: 'b-replace', noteIds: ['n-2', 'n-3'], artifactId: 'wb-a', baseRevision: BASE_REVISION,
  });
  assert.notDeepEqual(body.batch.noteIds, batch.noteIds, '不得继续发送更新前的旧 noteIds');

  fetchCalls = [];
  review.hostBatch.syncAfterReplace('s-replace', 'wb-a', batch, []);
  assert.equal(fetchCalls.length, 1);
  assert.deepEqual(JSON.parse(fetchCalls[0].options.body), {
    sessionId: 's-replace', batch: null, batchId: 'b-replace',
  });
});

test('更新到对话接线：仅在替换成功后调用新的宿主同步 helper，不再发送旧快照', () => {
  const start = client.indexOf('function handleReviewReplaceRequest');
  const end = client.indexOf('const frameBackground =', start);
  assert.ok(start >= 0 && end > start, '应能定位 handleReviewReplaceRequest');
  const handler = client.slice(start, end);
  assert.ok(!/syncReviewHostBatch\(/.test(handler), '更新 handler 不得再用旧 batch 快照直接同步');
  const callAt = handler.indexOf('syncReviewHostBatchAfterReplace(');
  assert.ok(callAt > 0, '替换成功后应调用按新 noteIds 同步的 helper');
  assert.ok(callAt > handler.indexOf('insertedBatchBoundaries.set('), '必须在输入区接受替换后才同步');
  assert.ok(callAt < handler.indexOf('reply(true)'), '先更新宿主批次，再回报替换成功');
  assert.ok(handler.indexOf('catch (error)') > callAt, '同步位于 try 成功路径，失败路径不会发送');
});

test('离开/卸载批注窗不清宿主活跃批次（真实组件 effect cleanup）', () => {
  review.hostBatch.reset();
  fetchMode = 'ok';
  review.acceptSnapshot('s-leave', 'wb-a', {
    notes: [{ id: 'n-1', number: 1, status: 'inserted', comment: '批注' }],
    batches: [{ id: 'b-leave', status: 'inserted', noteIds: ['n-1'], message: '《提案》要调整这 1 处：' }],
  });
  const mounted = mountReviewView({
    sessionId: 's-leave',
    artifact: { id: 'wb-a', title: '提案', entryName: '提案.html', revision: BASE_REVISION, type: 'html' },
    artifactUrl: 'http://127.0.0.1:4500/__wb_shell__/shell.html',
    inputActions: { insertText() { return true; }, captureInsertion() { return null; } },
    theme: 'dark',
  });
  const lifecycle = mounted.entries.find((entry) => String(entry.fn).includes('activeFrames.set(sessionId, entry)'));
  assert.ok(lifecycle, '组件挂载应运行维护 activeFrames 的生命周期 effect');
  assert.equal(typeof lifecycle.cleanup, 'function');
  fetchCalls = [];
  mounted.unmount();
  const clears = fetchCalls.filter((call) => {
    try { return JSON.parse(call.options.body).batch === null; } catch { return false; }
  });
  assert.equal(clears.length, 0, '离开评审窗不得清除宿主活跃批次（之后在主窗发送仍需 workbench_reply）');
});

test('全批回应回填后仍按 batchId 条件清除宿主活跃批次（源码锚点，防止卸载清理误删该路径）', () => {
  const start = client.indexOf('function syncReviewFrameFromEvents');
  const end = client.indexOf('\nfunction ', start + 10);
  assert.ok(start >= 0 && end > start);
  const body = client.slice(start, end);
  assert.ok(body.includes("latest.status = 'replied'"));
  const allAt = body.indexOf('if (allReplied)');
  assert.ok(allAt > 0);
  const clearAt = body.indexOf('clearReviewHostBatch(sessionId, latest.id)', allAt);
  const notifyAt = body.indexOf('reviewNotify()', allAt);
  assert.ok(clearAt > allAt && clearAt < notifyAt, '全部回应后必须继续按 batchId 清除宿主批次');
});

test('模块重置（客户端卸载）清理同步签名：同一批次可重新发送', async () => {
  review.hostBatch.reset();
  fetchCalls = [];
  fetchMode = 'ok';
  const batch = makeBatch({ id: 'b-reset' });
  review.hostBatch.syncActive('s-reset', 'wb-a', batch);
  assert.equal(fetchCalls.length, 1);
  await flush();

  const effects = [];
  const fakeCtx = {
    sidebarRightTabs: { register() { return () => {}; } },
    slots: { inject(_name, fn) { return fn(); }, register() { return () => {}; } },
    sidebarRight: { mounted: null, openTab() {} },
    effect(fn) { const dispose = fn(); effects.push(dispose); return () => {}; },
  };
  mod.apply(fakeCtx);
  for (const dispose of effects) {
    try { if (typeof dispose === 'function') dispose(); } catch { /* 清理 */ }
  }

  review.hostBatch.syncActive('s-reset', 'wb-a', batch);
  assert.equal(fetchCalls.length, 2, '重置模块状态后签名应被清空，允许重新同步');
});
