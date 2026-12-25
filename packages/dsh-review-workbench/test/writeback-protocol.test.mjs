import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHANGE_LIMITS,
  normalizeChange,
  isValidBaseRevision,
  parseReplyItems,
  buildBatchMessage,
  isChangeBasedOnOldRevision,
} from '../src/protocol.mjs';

const RV = 'rv-' + 'a'.repeat(64);
const RV2 = 'rv-' + 'b'.repeat(64);

test('CHANGE_LIMITS 常量与合法 baseRevision 判定', () => {
  assert.deepEqual(CHANGE_LIMITS, { maxEdits: 8, maxOldChars: 64000, maxNewChars: 64000, maxTotalChars: 192000 });
  assert.equal(isValidBaseRevision(RV), true);
  assert.equal(isValidBaseRevision('rv-' + 'f'.repeat(64)), true);
  assert.equal(isValidBaseRevision('rv-short'), false);
  assert.equal(isValidBaseRevision('rv-' + 'a'.repeat(63)), false);
  assert.equal(isValidBaseRevision('rv-' + 'g'.repeat(64)), false);
  assert.equal(isValidBaseRevision(null), false);
  assert.equal(isValidBaseRevision(undefined), false);
});

test('isChangeBasedOnOldRevision 只在 ready 且 baseRevision 落后于当前修订时为真', () => {
  const ready = { changeStatus: 'ready', change: { baseRevision: RV, edits: [{ oldText: 'a', newText: 'b' }] } };
  assert.equal(isChangeBasedOnOldRevision(ready, RV), false);
  assert.equal(isChangeBasedOnOldRevision(ready, RV2), true);
  // 撤销后 currentRevision 回到原值，提示应自动消失。
  assert.equal(isChangeBasedOnOldRevision(ready, RV), false);
  // 已应用、冲突、失败或没有 change 的批注不显示「基于旧修订」提示。
  for (const status of ['applied', 'conflict', 'error', 'applying', 'none']) {
    assert.equal(isChangeBasedOnOldRevision({ ...ready, changeStatus: status }, RV2), false, status);
  }
  assert.equal(isChangeBasedOnOldRevision({ changeStatus: 'ready', change: null }, RV2), false);
  // 当前修订缺失或非法时宁可不出提示，也不能误报。
  assert.equal(isChangeBasedOnOldRevision(ready, ''), false);
  assert.equal(isChangeBasedOnOldRevision(ready, 'rv-short'), false);
});

test('normalizeChange 规范化合法 {baseRevision,edits}', () => {
  const raw = {
    baseRevision: RV,
    edits: [
      { oldText: '标题A', newText: '标题B' },
      { oldText: '要删掉的字', newText: '' },
    ],
  };
  assert.deepEqual(normalizeChange(raw), {
    baseRevision: RV,
    edits: [
      { oldText: '标题A', newText: '标题B' },
      { oldText: '要删掉的字', newText: '' },
    ],
  });
});

test('normalizeChange 省略或非法 baseRevision 用 fallback 补或拒绝', () => {
  assert.deepEqual(
    normalizeChange({ edits: [{ oldText: 'a', newText: 'b' }] }, RV),
    { baseRevision: RV, edits: [{ oldText: 'a', newText: 'b' }] },
  );
  // 非法 raw baseRevision + 合法 fallback → 用 fallback
  assert.deepEqual(
    normalizeChange({ baseRevision: 'not-a-revision', edits: [{ oldText: 'a', newText: 'b' }] }, RV2),
    { baseRevision: RV2, edits: [{ oldText: 'a', newText: 'b' }] },
  );
  // 无合法 fallback → 拒绝
  assert.equal(normalizeChange({ edits: [{ oldText: 'a', newText: 'b' }] }, null), null);
  assert.equal(normalizeChange({ baseRevision: 'rv-short', edits: [{ oldText: 'a', newText: 'b' }] }), null);
});

test('normalizeChange 对非法结构逐一拒绝', () => {
  assert.equal(normalizeChange(null), null);
  assert.equal(normalizeChange('x'), null);
  assert.equal(normalizeChange([]), null);
  assert.equal(normalizeChange({ baseRevision: RV }), null);
  assert.equal(normalizeChange({ baseRevision: RV, edits: 'not-array' }), null);
  assert.equal(normalizeChange({ baseRevision: RV, edits: [] }), null);
  const nine = Array.from({ length: 9 }, (_, i) => ({ oldText: 'a' + i, newText: 'b' }));
  assert.equal(normalizeChange({ baseRevision: RV, edits: nine }), null);
  assert.equal(normalizeChange({ baseRevision: RV, edits: [{ oldText: '', newText: 'b' }] }), null);
  assert.equal(normalizeChange({ baseRevision: RV, edits: [{ oldText: 'a', newText: 1 }] }), null);
  assert.equal(normalizeChange({ baseRevision: RV, edits: [{ oldText: 'x'.repeat(64001), newText: 'b' }] }), null);
  assert.equal(normalizeChange({ baseRevision: RV, edits: [{ oldText: 'a', newText: 'x'.repeat(64001) }] }), null);
  // 三项各自合法，但总长 3 * 80000 = 240000 > 192000
  const totalOver = {
    baseRevision: RV,
    edits: [
      { oldText: 'x'.repeat(40000), newText: 'y'.repeat(40000) },
      { oldText: 'x'.repeat(40000), newText: 'y'.repeat(40000) },
      { oldText: 'x'.repeat(40000), newText: 'y'.repeat(40000) },
    ],
  };
  assert.equal(normalizeChange(totalOver), null);
  // 至少一项实际有变化，否则丢弃
  assert.equal(normalizeChange({ baseRevision: RV, edits: [{ oldText: 'same', newText: 'same' }] }), null);
});

test('parseReplyItems 返回合法 note.change', () => {
  const change = { baseRevision: RV, edits: [{ oldText: '旧', newText: '新' }] };
  const text = JSON.stringify({
    batchId: 'b-1',
    items: [{ noteId: 'n-1-1', reply: '改一下', needsConfirmation: true, change }],
  });
  assert.deepEqual(parseReplyItems(text, 'b-1', ['n-1-1']), [
    { noteId: 'n-1-1', reply: '改一下', needsConfirmation: true, change: { baseRevision: RV, edits: [{ oldText: '旧', newText: '新' }] } },
  ]);
});

test('parseReplyItems 丢弃非法 change 但保留 reply', () => {
  const text = JSON.stringify({
    batchId: 'b-1',
    items: [{ noteId: 'n-1-1', reply: '只是回应', needsConfirmation: true, change: { baseRevision: 'bad', edits: [{ oldText: '', newText: 'x' }] } }],
  });
  assert.deepEqual(parseReplyItems(text, 'b-1', ['n-1-1']), [
    { noteId: 'n-1-1', reply: '只是回应', needsConfirmation: true },
  ]);
});

test('旧回执（无 change 字段）不注入 change 属性，供下游保持 changeStatus=none', () => {
  const text = JSON.stringify({
    batchId: 'b-1',
    items: [{ noteId: 'n-1-1', reply: '已收到', needsConfirmation: true }],
  });
  const parsed = parseReplyItems(text, 'b-1', ['n-1-1'], { baseRevision: RV });
  assert.deepEqual(parsed, [{ noteId: 'n-1-1', reply: '已收到', needsConfirmation: true }]);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed[0], 'change'), false);
});

test('parseReplyItems 用 opts.baseRevision 作为 change 的兜底修订', () => {
  const text = JSON.stringify({
    batchId: 'b-1',
    items: [{ noteId: 'n-1-1', reply: '改', change: { edits: [{ oldText: '旧', newText: '新' }] } }],
  });
  assert.deepEqual(parseReplyItems(text, 'b-1', ['n-1-1'], { baseRevision: RV }), [
    { noteId: 'n-1-1', reply: '改', needsConfirmation: true, change: { baseRevision: RV, edits: [{ oldText: '旧', newText: '新' }] } },
  ]);
  // 无兜底修订时，缺失 baseRevision 的 change 被丢弃
  assert.deepEqual(parseReplyItems(text, 'b-1', ['n-1-1']), [
    { noteId: 'n-1-1', reply: '改', needsConfirmation: true },
  ]);
});

test('buildBatchMessage 含当前修订与改稿协议，且不诱导改写正文', () => {
  const notes = [{ id: 'n-1-1', anchor: { selector: 'body > h1', label: 'h1' }, comment: '层级不清。' }];
  const message = buildBatchMessage('b-1', notes, { batchNumber: 1, baseRevision: RV });
  assert.ok(message.includes('当前修订：' + RV));
  assert.ok(message.includes('change'));
  assert.ok(message.includes('oldText'));
  assert.ok(message.includes('newText'));
  assert.ok(message.includes('仅建议必要改稿'));
  assert.ok(message.includes('不得直接修改'));
  assert.ok(message.includes('应用前由用户逐条确认'));
  assert.ok(message.includes('入口 HTML'));
  assert.ok(!/修改正文|改写正文/.test(message));
});
