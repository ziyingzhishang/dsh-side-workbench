import assert from 'node:assert/strict';
import test from 'node:test';
import {
  REPLY_TOOL_NAME,
  balancedJsonCandidates,
  batchOpen,
  buildBatchMessage,
  chatUnits,
  containsBatchMarker,
  parseReplyItems,
  wrapForConversation,
} from '../src/protocol.mjs';

test('批注回应工具名由协议源单一导出', () => {
  assert.equal(REPLY_TOOL_NAME, 'workbench_reply');
});

const notes = [
  { id: 'n-1-1', kind: 'element', anchor: { selector: 'body > header > h1', tag: 'h1', label: 'h1 · 标题', excerpt: '季度增长复盘' }, comment: '层级不够清楚。' },
  { id: 'n-1-2', kind: 'element', anchor: { selector: '#cta', tag: 'button', label: 'button · 主按钮', excerpt: '查看方案' }, comment: '不够醒目。\n请提高对比。' },
];

test('可见批次消息只含成果、编号目标和用户批注', () => {
  const message = buildBatchMessage('b-7', notes, {
    batchNumber: 3,
    title: '落地提案.html',
    entryName: '落地提案.html',
    baseRevision: 'rv-' + 'a'.repeat(64),
  });
  assert.equal(batchOpen('b-7'), '[[M5D_BATCH b-7]]');
  assert.ok(message.startsWith('《落地提案.html》要调整这 2 处：\n\n'));
  assert.ok(message.includes('1. 「季度增长复盘」\n   层级不够清楚。'));
  assert.ok(message.includes('2. 「查看方案」\n   不够醒目。\n   请提高对比。'));
  assert.ok(!message.includes('标题「') && !message.includes('按钮「'));
  assert.ok(!message.includes('我的批注：'));
  assert.ok(!message.includes('请先理解我的意图'));
  for (const internal of ['[[M5D_BATCH', 'noteId', 'batchId', 'selector', 'anchor=', 'baseRevision', 'rv-', '```json', 'needsConfirmation', 'oldText', 'newText', '第 3 批成果评审', '批注清单']) {
    assert.ok(!message.includes(internal), `可见消息不得包含内部字段 ${internal}`);
  }
});

test('单条批注也写“这 1 处”，目标行不带类型标签', () => {
  const message = buildBatchMessage('b-1', [notes[0]], { title: '落地提案.html' });
  assert.ok(message.startsWith('《落地提案.html》要调整这 1 处：\n\n1. 「季度增长复盘」\n'));
  assert.ok(!message.includes('这一处'));
  assert.ok(!message.includes('标题「'));
  const blank = buildBatchMessage('b-1', [{ kind: 'element', anchor: { selector: '#x' }, comment: '缺文字' }], { title: '落地提案.html' });
  assert.ok(blank.includes('1. （无可见文字）\n   缺文字'));
});

test('旧批次标记 helper 只做完整匹配，新的自然语言消息不伪造旧标记', () => {
  assert.equal(containsBatchMarker('[[M5D_BATCH b-1]]', 'b-1'), true);
  assert.equal(containsBatchMarker('[[M5D_BATCH b-10]]', 'b-1'), false);
  assert.equal(containsBatchMarker(buildBatchMessage('b-1', notes), 'b-1'), false);
  assert.equal(containsBatchMarker('没有批次', 'b-1'), false);
  assert.equal(containsBatchMarker(null, 'b-1'), false);
});

test('长批注按宿主实时列宽预折行，续行保留缩进且不丢字', () => {
  const long = '这一段信息太密了，建议先给出结论，再逐条说明依据，并把真正的行动项单独列出来，方便读者快速抓住重点。';
  const lines = wrapForConversation(long, 16);
  assert.ok(lines.length > 1);
  assert.equal(lines.join(''), long);
  for (const line of lines) assert.ok(chatUnits(line) <= 18.25, line);

  const notes = [{ kind: 'element', anchor: { selector: '#x', excerpt: '结论段' }, comment: long }];
  const narrow = buildBatchMessage('b-1', notes, { title: '提案.html', chatLineUnits: 20 });
  const wide = buildBatchMessage('b-1', notes, { title: '提案.html', chatLineUnits: 60 });
  const narrowComments = narrow.split('\n').filter((line) => line.startsWith('   '));
  const wideComments = wide.split('\n').filter((line) => line.startsWith('   '));
  assert.ok(narrowComments.length > wideComments.length);
  assert.equal(narrowComments.map((line) => line.slice(3)).join(''), long);
  assert.ok(wideComments.every((line) => line.startsWith('   ')));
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

test('新回执只用可见消息的序号 ref，映射回本批 noteId 且拒绝越界序号', () => {
  const replies = JSON.stringify({
    items: [
      { ref: 2, reply: '先提高主按钮对比度。' },
      { ref: 1, reply: '标题改为结论句。' },
      { ref: 0, reply: '越界。' },
      { ref: 3, reply: '越界。' },
      { ref: 1.5, reply: '非整数。' },
    ],
  });
  assert.deepEqual(parseReplyItems(replies, 'b-7', ['n-1-1', 'n-1-2']), [
    { noteId: 'n-1-2', reply: '先提高主按钮对比度。', needsConfirmation: true },
    { noteId: 'n-1-1', reply: '标题改为结论句。', needsConfirmation: true },
  ]);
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
