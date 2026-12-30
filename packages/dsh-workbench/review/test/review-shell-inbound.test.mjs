import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHANNEL, SESSION, ARTIFACT, initMessage, withIds, createCoreHarness, draftNote,
} from './review-test-helpers.mjs';

// R1-3 行为测试：真实执行 review-shell-core.js，验证 Host -> 评审壳的入站消息
// 必须校验父源、精确会话/成果标识、已知类型与字段形状；任何被拒绝的消息都不得改变状态或触发 UI 副作用。

function booted(snapshot = { notes: [] }) {
  const harness = createCoreHarness();
  harness.send(initMessage({ snapshot }));
  harness.flush();
  return harness;
}

// vm 里创建的对象原型与测试进程不同，深比较前先转成当前 realm 的普通值。
const plain = (value) => JSON.parse(JSON.stringify(value));

test('R1-3 行为：出错前先发 hello，且只向精确父源发送', () => {
  const harness = createCoreHarness();
  const hello = harness.outbound[0];
  assert.equal(hello.message.type, 'hello');
  assert.equal(hello.origin, 'https://host.example');
  assert.equal(harness.shell(), undefined);
});

test('R1-3 行为：合法 init 完成握手并回传带会话/成果标识的 state', () => {
  const harness = booted();
  assert.equal(harness.shell().getSessionId(), SESSION);
  assert.equal(harness.shell().getArtifactId(), ARTIFACT);
  assert.ok(harness.appCalls.some((call) => call.op === 'mount'));
  const stateMessage = harness.lastOutbound('state');
  assert.ok(stateMessage, '缺少 state 消息');
  assert.equal(stateMessage.origin, 'https://host.example');
  assert.equal(stateMessage.message.sessionId, SESSION);
  assert.equal(stateMessage.message.artifactId, ARTIFACT);
  assert.equal(stateMessage.message.snapshot.sessionId, SESSION);
  assert.equal(stateMessage.message.snapshot.artifactId, ARTIFACT);
  assert.equal(harness.documentElement.getAttribute('data-review-theme'), 'dark');
});

test('R1-3 行为：非法 init 全部被拒，且之后仍可正常初始化', () => {
  const invalidInits = [
    ['缺 sessionId', initMessage({ sessionId: undefined })],
    ['空 sessionId', initMessage({ sessionId: '' })],
    ['sessionId 含控制字符', initMessage({ sessionId: 'sess\nion' })],
    ['sessionId 超长', initMessage({ sessionId: 's'.repeat(257) })],
    ['缺 artifact.id', initMessage({ artifact: { title: 'x' } })],
    ['artifact.id 含控制字符', initMessage({ artifact: { id: 'wb\u0000x' } })],
    ['缺 artifact', initMessage({ artifact: undefined })],
    ['顶层 artifactId 与 artifact.id 不一致', initMessage({ artifactId: 'other-artifact' })],
    ['artifactUrl 缺失', initMessage({ artifactUrl: undefined })],
    ['artifactUrl 非法协议', initMessage({ artifactUrl: 'javascript:alert(1)' })],
    ['artifactUrl data:', initMessage({ artifactUrl: 'data:text/html,<script>alert(1)</script>' })],
    ['artifactUrl 非 URL', initMessage({ artifactUrl: 'not a url' })],
    ['artifactUrl 超长', initMessage({ artifactUrl: 'https://artifact.example/' + 'a'.repeat(2049) })],
  ];
  for (const [label, message] of invalidInits) {
    const harness = createCoreHarness();
    harness.send(message);
    harness.flush();
    assert.equal(harness.shell(), undefined, `${label}：不应初始化`);
    assert.equal(harness.lastOutbound('state'), null, `${label}：不应回传 state`);
    assert.equal(harness.appCalls.length, 0, `${label}：不应挂载视图`);
    harness.send(initMessage());
    harness.flush();
    assert.equal(harness.shell().getSessionId(), SESSION, `${label}：拒绝非法 init 后应仍能接受合法 init`);
  }
});

test('R1-3 行为：init 之外的入站消息在初始化前一律忽略', () => {
  const harness = createCoreHarness();
  harness.send(withIds({ type: 'theme', theme: 'light' }));
  harness.send(withIds({ type: 'sync', payload: { notes: [{ noteId: 'n-1-1', status: 'inserted' }] } }));
  harness.send({ channel: CHANNEL, type: 'create-note', sessionId: SESSION, artifactId: ARTIFACT, anchor: { selector: '#x' }, comment: 'x' });
  harness.flush();
  assert.equal(harness.shell(), undefined);
  assert.equal(harness.appCalls.length, 0);
  assert.equal(harness.outbound.length, 1, '只应有 hello');
});

test('R1-3 行为：来自非父源/非父窗/未知类型/非法形状的消息不改变状态', () => {
  const harness = booted();
  const before = JSON.stringify(harness.state());
  // 合法类型但消息外层结构异常。
  harness.send(null);
  harness.send('sync');
  harness.send([withIds({ type: 'sync', payload: { notes: [{ noteId: 'n-1-1', status: 'inserted' }] } })]);
  harness.send({ channel: 'other-channel', type: 'sync', sessionId: SESSION, artifactId: ARTIFACT, payload: { notes: [{ noteId: 'n-1-1', status: 'inserted' }] } });
  harness.send(withIds({ type: 'unknown-type', payload: {} }));
  // 正确的 payload，但来源不是精确父源/父窗。
  harness.send(withIds({ type: 'theme', theme: 'light' }), { origin: 'https://evil.example' });
  harness.send(withIds({ type: 'theme', theme: 'light' }), { source: { postMessage() {} } });
  harness.flush();
  assert.equal(JSON.stringify(harness.state()), before);
  assert.equal(harness.documentElement.getAttribute('data-review-theme'), 'dark');
  assert.ok(!harness.appCalls.some((call) => call.op === 'sync'), '非父源/非法消息不得进入视图');
});

test('R1-3 行为：所有控制消息都要求同时匹配 sessionId 与 artifactId', () => {
  const harness = booted({ notes: [draftNote()] });
  harness.appCalls.length = 0;
  const wrongVariants = [
    { sessionId: undefined },
    { artifactId: undefined },
    { sessionId: 'other-session' },
    { artifactId: 'other-artifact' },
    { sessionId: 'other-session', artifactId: 'other-artifact' },
  ];
  const syncPayload = { notes: [{ noteId: 'n-1-1', status: 'inserted' }] };
  for (const variant of wrongVariants) {
    harness.send({ channel: CHANNEL, type: 'sync', sessionId: SESSION, artifactId: ARTIFACT, ...variant, payload: syncPayload });
    harness.send({ channel: CHANNEL, type: 'theme', sessionId: SESSION, artifactId: ARTIFACT, ...variant, theme: 'light' });
    harness.send({ channel: CHANNEL, type: 'ui-mode', sessionId: SESSION, artifactId: ARTIFACT, ...variant, uiMode: 'annotate' });
    harness.send({ channel: CHANNEL, type: 'rail-anchors', sessionId: SESSION, artifactId: ARTIFACT, ...variant, anchors: [{ id: 'n-1-1', y: 10 }], layout: 'stacked' });
    harness.send({ channel: CHANNEL, type: 'create-note', sessionId: SESSION, artifactId: ARTIFACT, ...variant, anchor: { selector: '#x', label: 'X' }, comment: '非法创建' });
    harness.send({ channel: CHANNEL, type: 'select-note', sessionId: SESSION, artifactId: ARTIFACT, ...variant, noteId: 'n-1-1' });
    harness.send({ channel: CHANNEL, type: 'focus-note-action', sessionId: SESSION, artifactId: ARTIFACT, ...variant, noteId: 'n-1-1', action: 'apply-change' });
    harness.send({ channel: CHANNEL, type: 'measure-layer', sessionId: SESSION, artifactId: ARTIFACT, ...variant, requestId: 'm-1' });
    harness.send({ channel: CHANNEL, type: 'add-batch', sessionId: SESSION, artifactId: ARTIFACT, ...variant });
  }
  harness.flush();
  const state = harness.state();
  assert.equal(state.notes.length, 1, `非法标识不应创建批注（${JSON.stringify(wrongVariants)}）`);
  assert.equal(state.notes[0].status, 'draft');
  assert.equal(state.selectedId, null);
  assert.equal(state.batches.length, 0);
  assert.equal(harness.documentElement.getAttribute('data-review-theme'), 'dark');
  assert.ok(!harness.appCalls.some((call) => call.op === 'sync' || call.op === 'mode' || call.op === 'rail' || call.op === 'select' || call.op === 'focus-action'));
  assert.equal(harness.lastOutbound('measure-layer-result'), null, '标识不匹配时不得执行 measure-layer');
});

test('R1-3 行为：合法控制消息按白名单生效', () => {
  const harness = booted({ notes: [draftNote()] });
  harness.appCalls.length = 0;
  harness.send(withIds({ type: 'theme', theme: 'light' }));
  harness.send(withIds({ type: 'theme', theme: 'evil-theme' }));
  harness.send(withIds({ type: 'ui-mode', uiMode: 'annotate' }));
  harness.send(withIds({ type: 'ui-mode', uiMode: 'hack' }));
  harness.send(withIds({
    type: 'rail-anchors',
    anchors: [{ id: 'n-1-1', y: 10 }, { id: 'bad id', y: 5 }, { id: 'n-1-2', y: 'nan' }, { id: '<img>', y: 1 }],
    layout: 'stacked',
  }));
  harness.flush();
  assert.equal(harness.documentElement.getAttribute('data-review-theme'), 'light');
  assert.deepEqual(harness.appCalls.filter((call) => call.op === 'mode'), [{ op: 'mode', mode: 'annotate' }]);
  const rails = harness.appCalls.filter((call) => call.op === 'rail');
  assert.equal(rails.length, 1);
  assert.deepEqual(plain(rails[0].anchors), [{ id: 'n-1-1', y: 10 }]);
  assert.equal(rails[0].layout, 'stacked');

  // create-note：超长/空批注被拒，合法批注进入快照。
  harness.send(withIds({ type: 'create-note', anchor: { selector: '#x', label: 'X' }, comment: '   ' }));
  harness.send(withIds({ type: 'create-note', anchor: { selector: '#x', label: 'X' }, comment: 'a'.repeat(20001) }));
  harness.send(withIds({ type: 'create-note', anchor: { selector: '#x', label: 'X' }, comment: '合法批注 <img src=x onerror=alert(1)>' }));
  harness.flush();
  assert.equal(harness.state().notes.length, 2);
  assert.equal(harness.state().notes[1].comment, '合法批注 <img src=x onerror=alert(1)>', '批注内容原样保存为数据，由视图负责转义');
  assert.equal(harness.state().selectedId, 'n-1-2');

  // select-note：非法 noteId / reveal 被拒，合法选择同步到视图。
  harness.send(withIds({ type: 'select-note', noteId: '"><img src=x>' }));
  harness.send(withIds({ type: 'select-note', noteId: 'n-1-1', reveal: 'evil' }));
  harness.send(withIds({ type: 'select-note', noteId: 'n-1-1', reveal: 'anchor' }));
  harness.flush();
  const selects = harness.appCalls.filter((call) => call.op === 'select');
  assert.equal(selects.length, 1);
  assert.equal(selects[0].noteId, 'n-1-1');
  assert.equal(plain(selects[0].options).reveal, 'anchor');
  assert.equal(harness.state().selectedId, 'n-1-1');

  // focus-note-action：只接受合法批注 id 与白名单动作，并同步交给视图聚焦。
  harness.send(withIds({ type: 'focus-note-action', noteId: '"><img src=x>', action: 'apply-change' }));
  harness.send(withIds({ type: 'focus-note-action', noteId: 'n-1-1', action: 'evil' }));
  harness.send(withIds({ type: 'focus-note-action', noteId: 'n-1-1', action: 'apply-change' }));
  const focusActions = harness.appCalls.filter((call) => call.op === 'focus-action');
  assert.equal(focusActions.length, 1);
  assert.equal(focusActions[0].noteId, 'n-1-1');
  assert.equal(focusActions[0].action, 'apply-change');

  // measure-layer：合法请求得到结果，requestId 非法则忽略。
  harness.send(withIds({ type: 'measure-layer', requestId: 'm-1' }));
  harness.send(withIds({ type: 'measure-layer', requestId: { bad: true } }));
  const measured = harness.lastOutbound('measure-layer-result');
  assert.ok(measured);
  assert.equal(measured.message.requestId, 'm-1');
});

test('R1-3 行为：sync 载荷逐字段校验，非法或越界则整条丢弃', () => {
  const harness = booted({ notes: [draftNote()] });
  const syncCalls = () => harness.appCalls.filter((call) => call.op === 'sync');
  const sendSync = (payload) => harness.send(withIds({ type: 'sync', payload }));

  sendSync({ notes: [{ noteId: 'n-1-1', status: 'inserted', reply: '好', unknownKey: 'drop-me' }], hack: true });
  assert.equal(syncCalls().length, 1);
  assert.deepEqual(plain(syncCalls()[0].payload), { notes: [{ noteId: 'n-1-1', status: 'inserted', reply: '好' }] }, '只透传白名单字段');

  const rejectedPayloads = [
    { notes: [{ noteId: '"><img src=x>', status: 'inserted' }] },
    { notes: [{ noteId: 'n-1-1', reply: { text: '非字符串' } }] },
    { notes: [{ noteId: 'n-1-1', reply: 'x'.repeat(20001) }] },
    { notes: [{ noteId: 'n-1-1', change: { baseRevision: 'rv1', edits: [{ oldText: 1, newText: 'x' }] } }] },
    { notes: [{ noteId: 'n-1-1', changeStatus: 123 }] },
    { notes: 'not-an-array' },
    { notes: new Array(501).fill({ noteId: 'n-1-1' }) },
    { batch: { id: '<script>', status: 'error' } },
    { batch: { id: 'b-1', error: 123 } },
    { batch: { id: 'b-1', error: 'x'.repeat(2001) } },
    { batch: 'not-an-object' },
    { writeback: 'not-an-object' },
    [],
  ];
  for (const payload of rejectedPayloads) sendSync(payload);
  assert.equal(syncCalls().length, 1, '被拒的 sync 不得进入视图');
  assert.equal(harness.state().notes[0].status, 'draft', 'sync 只转发给视图，壳内状态不变');

  // 合法 batch 补丁与 null reply/change 仍被允许（兼容 Host 现有回执形状）。
  sendSync({ batch: { id: 'b-1', status: 'inserted' }, notes: [{ noteId: 'n-1-1', reply: null, change: null }] });
  assert.equal(syncCalls().length, 2);
  assert.deepEqual(plain(syncCalls()[1].payload), { batch: { id: 'b-1', status: 'inserted' }, notes: [{ noteId: 'n-1-1', change: null }] });
});

test('R1-3 行为：insert-draft 流程只接受当前未决 requestId 的合法回执', () => {
  const harness = booted({ notes: [draftNote()] });
  harness.send(withIds({ type: 'add-batch' }));
  harness.flush();
  const draft = harness.lastOutbound('insert-draft');
  assert.ok(draft, '合法 add-batch 应发出 insert-draft');
  assert.equal(draft.message.sessionId, SESSION);
  assert.equal(draft.message.artifactId, ARTIFACT);
  const requestId = draft.message.requestId;
  assert.equal(harness.shell().hasPendingRequest(), true);
  assert.equal(harness.state().batches[0].status, 'inserting');

  // 错误 requestId / 非法 ok / 只带一个标识 / 标识不匹配：一律忽略，pending 保留。
  harness.send(withIds({ type: 'insert-result', requestId: 'req-unknown', ok: true }));
  harness.send(withIds({ type: 'insert-result', requestId, ok: 'yes' }));
  harness.send({ channel: CHANNEL, type: 'insert-result', requestId, ok: true, sessionId: SESSION });
  harness.send({ channel: CHANNEL, type: 'insert-result', requestId, ok: true, artifactId: ARTIFACT });
  harness.send({ channel: CHANNEL, type: 'insert-result', requestId, ok: true, sessionId: 'other', artifactId: ARTIFACT });
  harness.send({ channel: CHANNEL, type: 'insert-result', requestId, ok: true, sessionId: SESSION, artifactId: 'other' });
  harness.flush();
  assert.equal(harness.shell().hasPendingRequest(), true, '非法回执不得清除 pending');
  assert.equal(harness.state().batches[0].status, 'inserting');

  // 合法回执：完成批次并回传 state。
  harness.send(withIds({ type: 'insert-result', requestId, ok: true, error: '' }));
  harness.flush();
  harness.send(withIds({ type: 'insert-result', requestId, ok: false, error: '迟到回执' }));
  harness.flush();
  assert.equal(harness.shell().hasPendingRequest(), false);
  assert.equal(harness.state().batches[0].status, 'inserted');
  assert.equal(harness.state().notes[0].status, 'inserted');
  const stateMessage = harness.lastOutbound('state');
  assert.equal(stateMessage.message.snapshot.batches[0].status, 'inserted');
  assert.equal(stateMessage.message.sessionId, SESSION);
});

test('R1-3 兼容：当前 Host 的 insert-result / writeback-result 不带标识，仅按未决 requestId 关联', () => {
  // 现有 Host（client-m2.js）发送这两个回执时只有 requestId；壳不允许因此让在途批次无法完成。
  // 一旦发送端带了 sessionId 或 artifactId，仍必须两者齐全且与当前 shell 匹配。
  const harness = booted({ notes: [draftNote()] });
  harness.send(withIds({ type: 'add-batch' }));
  harness.flush();
  const requestId = harness.lastOutbound('insert-draft').message.requestId;
  harness.send({ channel: CHANNEL, type: 'insert-result', requestId, ok: true });
  harness.flush();
  assert.equal(harness.shell().hasPendingRequest(), false);
  assert.equal(harness.state().batches[0].status, 'inserted');
});

test('R1-3 行为：writeback-result 校验标识与字段形状，合法补丁才会落到批注', () => {
  const revision = 'rv-' + 'a'.repeat(64);
  const note = draftNote({
    change: { baseRevision: 'rv-' + 'b'.repeat(64), edits: [{ oldText: 'old', newText: 'new' }] },
    changeStatus: 'ready',
    changeMessage: '待应用',
  });
  const harness2 = createCoreHarness();
  harness2.send(initMessage({
    artifact: { id: ARTIFACT, title: '成果', entryName: 'index.html', revision },
    snapshot: { notes: [note], currentRevision: revision },
  }));
  harness2.flush();
  const bridge = harness2.bridge();
  assert.ok(bridge && typeof bridge.requestApply === 'function');
  bridge.requestApply('n-1-1');
  harness2.flush();
  const applyMessage = harness2.lastOutbound('writeback-apply');
  assert.ok(applyMessage, 'requestApply 应发出 writeback-apply');
  const requestId = applyMessage.message.requestId;
  assert.equal(harness2.shell().getState().notes[0].changeStatus, 'applying');

  const sendResult = (extra) => harness2.send({ channel: CHANNEL, type: 'writeback-result', requestId, ...extra });
  // 非法/不匹配回执：忽略，状态保持 applying。
  sendResult({ ok: true, sessionId: 'other', artifactId: ARTIFACT, noteId: 'n-1-1', patch: { noteId: 'n-1-1', changeStatus: 'applied' } });
  sendResult({ ok: true, sessionId: SESSION, artifactId: 'other', noteId: 'n-1-1', patch: { noteId: 'n-1-1', changeStatus: 'applied' } });
  sendResult({ ok: 'yes', noteId: 'n-1-1', patch: { noteId: 'n-1-1', changeStatus: 'applied' } });
  sendResult({ ok: true, noteId: '"><img src=x>', patch: { noteId: 'n-1-1', changeStatus: 'applied' } });
  sendResult({ ok: true, noteId: 'n-1-1', patch: { noteId: 'n-1-1', changeStatus: 'applied', changeMessage: 123 } });
  sendResult({ ok: true, noteId: 'n-1-1', patch: [], });
  sendResult({ ok: true, noteId: 'n-1-1', patch: { noteId: 'n-1-1', change: { baseRevision: 'rv1', edits: [{ oldText: 1, newText: 2 }] } } });
  sendResult({ ok: true, noteId: 'n-1-1', writeback: 'not-an-object' });
  // 未知 requestId 的合法形状也不得生效。
  harness2.send({ channel: CHANNEL, type: 'writeback-result', requestId: 'wb-unknown', ok: true, noteId: 'n-1-1', patch: { noteId: 'n-1-1', changeStatus: 'applied' } });
  harness2.flush();
  assert.equal(harness2.shell().getState().notes[0].changeStatus, 'applying', '非法回执不得改动批注');

  // 合法回执（旧 Host 形状：不带 sessionId/artifactId）：补丁生效并回传 state。
  sendResult({
    ok: true,
    noteId: 'n-1-1',
    patch: {
      noteId: 'n-1-1', changeStatus: 'applied', changeMessage: '已写回入口 HTML。',
      appliedRevision: revision, appliedAt: '2026-01-01T00:00:00.000Z', writebackId: 'wbk-0123456789abcdef0123456789abcdef',
    },
    writeback: { canUndo: true, last: { id: 'wbk-0123456789abcdef0123456789abcdef', noteId: 'n-1-1', status: 'applied', fromRevision: 'rv-' + 'b'.repeat(64), toRevision: revision } },
  });
  harness2.flush();
  const updated = harness2.shell().getState().notes[0];
  assert.equal(updated.changeStatus, 'applied');
  assert.equal(updated.changeMessage, '已写回入口 HTML。');
  assert.equal(updated.appliedRevision, revision);
  assert.equal(harness2.shell().getState().writeback.canUndo, true);
  assert.equal(harness2.lastOutbound('state').message.sessionId, SESSION);
});

test('R3-2 行为：sync 批次补丁透传 replyCount/repliedAt，非法值整条拒绝', () => {
  const harness = booted({ notes: [draftNote()] });
  const syncCalls = () => harness.appCalls.filter((call) => call.op === 'sync');
  const sendSync = (payload) => harness.send(withIds({ type: 'sync', payload }));
  const repliedAt = '2026-12-29T00:00:00.000Z';

  sendSync({ batch: { id: 'b-1', status: 'replied', replyCount: 2, repliedAt } });
  assert.equal(syncCalls().length, 1);
  assert.deepEqual(plain(syncCalls()[0].payload),
    { batch: { id: 'b-1', status: 'replied', replyCount: 2, repliedAt } },
    '回复计数与完成时间属于批次补丁白名单');

  for (const batch of [
    { id: 'b-1', replyCount: -1 },
    { id: 'b-1', replyCount: 1.5 },
    { id: 'b-1', replyCount: '2' },
    { id: 'b-1', replyCount: 100001 },
    { id: 'b-1', repliedAt: 123 },
    { id: 'b-1', repliedAt: 'x'.repeat(65) },
  ]) sendSync({ batch });
  assert.equal(syncCalls().length, 1, '非法 replyCount/repliedAt 必须拒绝');
});
