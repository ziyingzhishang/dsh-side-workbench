import assert from 'node:assert/strict';
import { buildBatchMessage, parseReplyItems, containsBatchMarker } from './src/protocol.mjs';

const notes = [
  { id: 'n-1-1', targetId: 'headline', label: '首屏主标题', comment: '层级不够清楚。' },
  { id: 'n-1-2', targetId: 'cta', label: '主行动按钮', comment: '按钮不够醒目。' },
];
const message = buildBatchMessage('b-1', notes);
assert.ok(containsBatchMarker(message, 'b-1'));
assert.ok(!containsBatchMarker(message, 'b-2'));
assert.ok(message.includes('noteId=n-1-1') && message.includes('noteId=n-1-2'));
assert.ok(message.includes('[[/M5D_BATCH]]'));

const json = '说明文字\n```json\n' + JSON.stringify({ batchId: 'b-1', items: [
  { noteId: 'n-1-1', reply: '已调整层级。', needsConfirmation: true },
  { noteId: 'n-1-2', reply: '已提升对比度。', needsConfirmation: true },
  { noteId: 'n-1-999', reply: '不属于本批。', needsConfirmation: true },
] }) + '\n```\n';
const parsed = parseReplyItems(json, 'b-1', ['n-1-1', 'n-1-2']);
assert.deepEqual(parsed.map((x) => x.noteId), ['n-1-1', 'n-1-2']);
assert.equal(parsed[0].reply, '已调整层级。');

assert.deepEqual(parseReplyItems(json, 'b-2', ['n-1-1', 'n-1-2']), [], 'other batchId must not match');
assert.deepEqual(parseReplyItems(JSON.stringify({ batchId: 'b-1', items: [{ noteId: 'n-9-9', reply: 'x' }] }), 'b-1', ['n-1-1']), [], 'foreign noteId ignored');
const noBatch = JSON.stringify({ items: [{ noteId: 'n-1-2', reply: '只回应第二条。' }] });
assert.equal(parseReplyItems(noBatch, 'b-1', ['n-1-1', 'n-1-2']).length, 1, 'missing batchId accepted only when noteIds belong to this batch');
assert.equal(parseReplyItems(JSON.stringify({ batchId: 'b-1', items: [{ noteId: 'n-1-1', reply: '' }] }), 'b-1', ['n-1-1'])[0].reply, '');
assert.equal(parseReplyItems('[NOTE:n-1-1] 逐行兜底回应。\n[NOTE:unknown] 忽略。', 'b-1', ['n-1-1'])[0].reply, '逐行兜底回应。');
assert.deepEqual(parseReplyItems('没有 JSON 也没有编号，只是一般回答。', 'b-1', ['n-1-1']), []);
console.log('protocol.test.mjs: 11 assertions passed');
