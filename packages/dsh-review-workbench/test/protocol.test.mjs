import assert from 'node:assert/strict';
import test from 'node:test';
import {
  balancedJsonCandidates,
  batchOpen,
  buildBatchMessage,
  containsBatchMarker,
  parseReplyItems,
} from '../src/protocol.mjs';

const notes = [
  { id: 'n-1-1', anchor: { selector: 'body > header > h1', label: 'h1 · 标题' }, comment: '层级不够清楚。' },
  { id: 'n-1-2', anchor: { selector: '#cta', label: 'button · 主按钮' }, comment: '不够醒目。\n请提高对比。' },
];

test('批次消息包含准确标记、成果身份、锚点和每条批注', () => {
  const message = buildBatchMessage('b-7', notes, {
    batchNumber: 3,
    title: '落地提案.html',
    entryName: '落地提案.html',
  });
  assert.equal(batchOpen('b-7'), '[[M5D_BATCH b-7]]');
  assert.ok(message.startsWith('[[M5D_BATCH b-7]]\n'));
  assert.ok(message.includes('共享案台 · 第 3 批成果评审，共 2 条批注。'));
  assert.ok(message.includes('成果：落地提案.html（落地提案.html）'));
  assert.ok(message.includes('- noteId=n-1-1 | anchor=body > header > h1（h1 · 标题）'));
  assert.ok(message.includes('- noteId=n-1-2 | anchor=#cta（button · 主按钮）'));
  assert.ok(message.includes('  批注：不够醒目。\n  请提高对比。'));
  assert.ok(message.includes('```json\n{"batchId":"b-7","items":[{"noteId":"n-1-1","reply":"对这条批注的回应或改动说明","needsConfirmation":true,"change":'));
  assert.ok(message.includes('"oldText":"入口 HTML 中需改写的原文（必须精确唯一匹配）"'));
  assert.ok(message.includes('"newText":"改写后的文字"'));
  assert.ok(message.includes('要求：每个 noteId 必须原样返回'));
  assert.ok(message.includes('needsConfirmation 固定为 true'));
});

test('批次标记按完整批次号匹配，不把 b-1 命中到 b-10', () => {
  assert.equal(containsBatchMarker(buildBatchMessage('b-1', notes), 'b-1'), true);
  assert.equal(containsBatchMarker(buildBatchMessage('b-10', notes), 'b-1'), false);
  assert.equal(containsBatchMarker('没有批次', 'b-1'), false);
  assert.equal(containsBatchMarker(null, 'b-1'), false);
});

test('平衡 JSON 候选能跳过字符串内花括号并返回多个对象', () => {
  const text = '前文 {"a":"} 不是结尾 {","nested":{"x":1}} 中段 {"b":2} 尾 {bad';
  assert.deepEqual(balancedJsonCandidates(text), [
    '{"a":"} 不是结尾 {","nested":{"x":1}}',
    '{"b":2}',
  ]);
  assert.deepEqual(balancedJsonCandidates('{bad'), []);
  assert.deepEqual(balancedJsonCandidates(''), []);
});

test('真实回执 JSON 可位于说明文字和代码围栏中，只保留本批 noteId', () => {
  const text = '说明文字\n```json\n' + JSON.stringify({
    batchId: 'b-1',
    items: [
      { noteId: 'n-1-1', reply: ' 已调整层级。 ', needsConfirmation: true },
      { noteId: 'n-1-999', reply: '不属于本批。', needsConfirmation: true },
      { noteId: 'n-1-2', reply: '已提高对比度。', needsConfirmation: true },
    ],
  }) + '\n```\n';
  assert.deepEqual(parseReplyItems(text, 'b-1', ['n-1-1', 'n-1-2']), [
    { noteId: 'n-1-1', reply: '已调整层级。', needsConfirmation: true },
    { noteId: 'n-1-2', reply: '已提高对比度。', needsConfirmation: true },
  ]);
});

test('其他批次、未知 noteId 和普通回答不会伪造回执', () => {
  const json = JSON.stringify({
    batchId: 'b-2',
    items: [{ noteId: 'n-1-1', reply: '另一个批次。', needsConfirmation: true }],
  });
  assert.deepEqual(parseReplyItems(json, 'b-1', ['n-1-1']), []);
  assert.deepEqual(parseReplyItems(
    JSON.stringify({ batchId: 'b-1', items: [{ noteId: 'n-9-9', reply: 'x' }] }),
    'b-1',
    ['n-1-1'],
  ), []);
  assert.deepEqual(parseReplyItems('没有 JSON 也没有编号，只是一般回答。', 'b-1', ['n-1-1']), []);
  assert.deepEqual(parseReplyItems('{坏 JSON', 'b-1', ['n-1-1']), []);
});

test('省略 batchId 时，只接受 noteId 全属于本批的回执', () => {
  const scoped = JSON.stringify({ items: [{ noteId: 'n-1-2', reply: '只回应第二条。' }] });
  assert.deepEqual(parseReplyItems(scoped, 'b-1', ['n-1-1', 'n-1-2']), [
    { noteId: 'n-1-2', reply: '只回应第二条。', needsConfirmation: true },
  ]);
  const foreign = JSON.stringify({ items: [{ noteId: 'n-9-9', reply: '不是本批。' }] });
  assert.deepEqual(parseReplyItems(foreign, 'b-1', ['n-1-1', 'n-1-2']), []);
});

test('同一 noteId 的重复回执以后出现的为准，未知结构项被忽略', () => {
  const text = JSON.stringify({
    batchId: 'b-1',
    items: [
      null,
      { noteId: '', reply: '空 id' },
      { noteId: 'n-1-1', reply: '旧回执' },
      { noteId: 'n-1-1', reply: '新回执', needsConfirmation: false },
      { noteId: 'n-1-2' },
    ],
  });
  assert.deepEqual(parseReplyItems(text, 'b-1', ['n-1-1', 'n-1-2']), [
    { noteId: 'n-1-1', reply: '新回执', needsConfirmation: false },
    { noteId: 'n-1-2', reply: '', needsConfirmation: true },
  ]);
});

test('没有 JSON 时支持逐行 NOTE 兜底并忽略未知编号', () => {
  assert.deepEqual(
    parseReplyItems('[NOTE:n-1-1] 逐行兜底回应。\n[M5D_NOTE: n-1-2] 第二行回应。\n[NOTE:unknown] 忽略。', 'b-1', ['n-1-1', 'n-1-2']),
    [
      { noteId: 'n-1-1', reply: '逐行兜底回应。', needsConfirmation: true },
      { noteId: 'n-1-2', reply: '第二行回应。', needsConfirmation: true },
    ],
  );
});
