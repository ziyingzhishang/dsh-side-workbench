// 批注回应工具卡通道 · 宿主行为回归（TDD）。
// 通过真实 apply() 捕获工具 / 路由 / 系统提示注册，并对批次仓库、校验、工具与
// 宿主同步 helper 做行为断言；不启动 DSH、不读写用户成果文件。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyReplyBatchRequest,
  createReplyBatchRoute,
  createReplyBatchStore,
  createReplyTool,
  normalizeReplyBatch,
  REPLY_BATCH_ROUTE,
} from '../../lib/reply-channel.js';
import { REPLY_TOOL_NAME } from '../src/protocol.mjs';
import { WorkbenchError } from '../../vendor/workbench-core/index.js';
import { apply, buildM2Prompt } from '../../index.js';
import { M2Manager } from '../../lib/m2-manager.js';
import { M2Server } from '../../lib/m2-server.js';

const BASE_REVISION = 'rv-' + 'a'.repeat(64);
const ARTIFACT = {
  id: 'wb-aaaa', title: '提案.html', entryName: '提案.html', revision: BASE_REVISION,
};
const BATCH = { id: 'b-1', noteIds: ['n-1', 'n-2', 'n-3', 'n-4'], artifactId: 'wb-aaaa', baseRevision: BASE_REVISION };
const ITEMS_4 = [
  { ref: 1, reply: '第一条回应' },
  { ref: 2, reply: '第二条回应', change: { edits: [{ oldText: '旧标题', newText: '新标题' }] } },
  { ref: 3, reply: '第三条回应' },
  { ref: 4, reply: '第四条回应' },
];
const EXEC = (sessionId, cwd = '/tmp') => ({
  agent: { session: { id: sessionId, header: { cwd } } },
});

function makeRequest(body) {
  return { text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) };
}

test('批次规范化：接受完整合法批次并拒绝非法字段', () => {
  assert.deepEqual(normalizeReplyBatch({ ...BATCH }), {
    id: 'b-1', noteIds: ['n-1', 'n-2', 'n-3', 'n-4'], artifactId: 'wb-aaaa', baseRevision: BASE_REVISION,
  });
  const withoutBase = normalizeReplyBatch({ ...BATCH, baseRevision: '' });
  assert.ok(withoutBase && !('baseRevision' in withoutBase), '空 baseRevision 视为未提供');
  const invalid = [
    null,
    [],
    'b-1',
    { ...BATCH, id: '' },
    { ...BATCH, noteIds: 'n-1' },
    { ...BATCH, noteIds: [] },
    { ...BATCH, noteIds: ['n-1', 'n-1'] },
    { ...BATCH, noteIds: ['n-1', ''] },
    { ...BATCH, artifactId: '' },
    { ...BATCH, baseRevision: 'rv-bad' },
    { ...BATCH, extra: true },
  ];
  for (const raw of invalid) assert.equal(normalizeReplyBatch(raw), null, `非法批次应拒绝：${JSON.stringify(raw)}`);
});

test('批次仓库：设置/替换/按 batchId 条件清除/无条件清除且按会话隔离', () => {
  const store = createReplyBatchStore();
  const small = { id: 'b-1', noteIds: ['n-1'], artifactId: 'wb-aaaa' };

  assert.deepEqual(applyReplyBatchRequest(store, { sessionId: 's-1', batch: small }), { ok: true });
  assert.deepEqual(store.get('s-1'), { id: 'b-1', noteIds: ['n-1'], artifactId: 'wb-aaaa' });
  assert.equal(store.get('s-2'), null);

  // 设置另一个会话，不影响 s-1。
  assert.deepEqual(applyReplyBatchRequest(store, { sessionId: 's-2', batch: { ...small, id: 'b-2' } }), { ok: true });
  assert.equal(store.get('s-1').id, 'b-1');
  assert.equal(store.get('s-2').id, 'b-2');

  // 替换同一会话的活跃批次。
  assert.deepEqual(applyReplyBatchRequest(store, { sessionId: 's-1', batch: { ...small, id: 'b-9', noteIds: ['n-9'] } }), { ok: true });
  assert.equal(store.get('s-1').id, 'b-9');

  // 无效 body 不得污染现有批次。
  const invalidBodies = [
    null,
    [],
    { sessionId: 's-1' },
    { sessionId: 's-1', batch: null, extra: 1 },
    { sessionId: 's-1', batch: { ...small, id: 'b-x', noteIds: [] } },
    { sessionId: '', batch: small },
    { sessionId: 's-1', batch: { ...small, id: 'b-y' }, batchId: 'b-9' },
  ];
  for (const body of invalidBodies) {
    const result = applyReplyBatchRequest(store, body);
    assert.equal(result.ok, false, `非法 body 应拒绝：${JSON.stringify(body)}`);
  }
  assert.equal(store.get('s-1').id, 'b-9', '非法请求后仍保留原活跃批次');

  // 迟到的旧 batchId 清除不能清掉新批次。
  assert.deepEqual(applyReplyBatchRequest(store, { sessionId: 's-1', batch: null, batchId: 'b-1' }), { ok: true });
  assert.equal(store.get('s-1').id, 'b-9', '旧 batchId 不清新批次');
  assert.equal(store.get('s-2').id, 'b-2', '其他会话不受影响');

  // 匹配 batchId 才清除。
  assert.deepEqual(applyReplyBatchRequest(store, { sessionId: 's-1', batch: null, batchId: 'b-9' }), { ok: true });
  assert.equal(store.get('s-1'), null);
  assert.equal(store.get('s-2').id, 'b-2');

  // 不带 batchId 时无条件清除该会话。
  assert.deepEqual(applyReplyBatchRequest(store, { sessionId: 's-2', batch: null }), { ok: true });
  assert.equal(store.get('s-2'), null);
});

test('宿主路由处理：设置成功、无效 JSON/超限/缺 session/非法批次均拒绝且不污染', async () => {
  const store = createReplyBatchStore();
  const json = (body, status = 200) => ({ status, body });
  const parseBody = async (request, limit) => {
    const text = await request.text();
    if (Buffer.byteLength(text, 'utf8') > limit) return { error: { code: 'PAYLOAD_TOO_LARGE', message: 'too large' } };
    try { return { body: JSON.parse(text) }; } catch { return { error: { code: 'INVALID_JSON', message: 'bad json' } }; }
  };
  const statusFor = (code) => ({ INVALID_JSON: 400, PAYLOAD_TOO_LARGE: 413 }[code] || 400);
  const needSession = (b) => typeof b.sessionId === 'string' && b.sessionId.length > 0;
  const route = createReplyBatchRoute({ store, json, parseBody, needSession, statusFor, bodyLimit: 512 });

  const okRes = await route(makeRequest({ sessionId: 's-1', batch: BATCH }));
  assert.equal(okRes.status, 200);
  assert.deepEqual(okRes.body, { ok: true });
  assert.equal(store.get('s-1').id, 'b-1');

  const badJson = await route(makeRequest('{'));
  assert.equal(badJson.status, 400);
  assert.equal(badJson.body.error.code, 'INVALID_JSON');

  const tooLarge = await route(makeRequest({ sessionId: 's-1', pad: 'x'.repeat(600) }));
  assert.equal(tooLarge.status, 413);
  assert.equal(tooLarge.body.error.code, 'PAYLOAD_TOO_LARGE');

  const noSession = await route(makeRequest({ batch: BATCH }));
  assert.equal(noSession.status, 400);
  assert.equal(noSession.body.error.code, 'INVALID_ARGUMENT');

  const invalidBatch = await route(makeRequest({ sessionId: 's-1', batch: { ...BATCH, noteIds: [] } }));
  assert.equal(invalidBatch.status, 400);
  assert.equal(store.get('s-1').id, 'b-1', '无效 batch 不清掉现有活跃批次');

  const cleared = await route(makeRequest({ sessionId: 's-1', batch: null, batchId: 'b-1' }));
  assert.equal(cleared.status, 200);
  assert.equal(store.get('s-1'), null);

  // 非法顶层字段也必须拒绝。
  const unknown = await route(makeRequest({ sessionId: 's-1', batch: BATCH, extra: true }));
  assert.equal(unknown.status, 400);
  assert.equal(store.get('s-1'), null);
});

test('workbench_reply 工具 schema：严格对象、必填完整、不发明 description 参数', () => {
  const store = createReplyBatchStore();
  const tool = createReplyTool({ store, sessionInfo: (exec) => ({ sessionId: exec.agent.session.id }) });
  assert.equal(tool.name, REPLY_TOOL_NAME);
  assert.equal(tool.name, 'workbench_reply');
  const schema = tool.parameters;
  assert.equal(schema.type, 'object');
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual([...schema.required].sort(), ['batchId', 'items']);
  assert.equal(schema.properties.batchId.type, 'string');
  assert.equal(schema.properties.items.type, 'array');
  assert.ok(!('description' in schema.properties), '不得发明 description 参数');
  const item = schema.properties.items.items;
  assert.equal(item.type, 'object');
  assert.equal(item.additionalProperties, false);
  assert.deepEqual([...item.required].sort(), ['ref', 'reply']);
  assert.equal(item.properties.ref.type, 'integer');
  assert.equal(item.properties.reply.type, 'string');
  const change = item.properties.change;
  assert.equal(change.type, 'object');
  assert.equal(change.additionalProperties, false);
  assert.deepEqual(change.required, ['edits']);
  const edit = change.properties.edits.items;
  assert.equal(edit.additionalProperties, false);
  assert.deepEqual([...edit.required].sort(), ['newText', 'oldText']);
  assert.equal(tool.output.schema.type, 'object');
  assert.deepEqual([...tool.output.schema.required].sort(), ['batchId', 'count', 'ok']);
  assert.equal(typeof tool.output.render, 'function');
  assert.deepEqual(tool.output.render({}, { ok: true, batchId: 'b-1', count: 4 }), [
    { type: 'text', text: '{"ok":true,"batchId":"b-1","count":4}' },
  ]);
});

test('workbench_reply 执行：成功覆盖 1..N 并清批次；无会话/无批次/错 batchId/缺或重复 ref 拒绝并保留批次', async () => {
  const store = createReplyBatchStore();
  const tool = createReplyTool({ store, sessionInfo: (exec) => ({ sessionId: exec.agent && exec.agent.session && exec.agent.session.id }) });

  // 无会话。
  await assert.rejects(() => tool.execute({ batchId: 'b-1', items: ITEMS_4 }, {}), (err) => err instanceof WorkbenchError);

  // 无活跃批次。
  await assert.rejects(() => tool.execute({ batchId: 'b-1', items: ITEMS_4 }, EXEC('s-1')), (err) => err instanceof WorkbenchError);

  applyReplyBatchRequest(store, { sessionId: 's-1', batch: BATCH });

  // batchId 不匹配。
  await assert.rejects(() => tool.execute({ batchId: 'b-old', items: ITEMS_4 }, EXEC('s-1')), (err) => err instanceof WorkbenchError);
  assert.equal(store.get('s-1').id, 'b-1', '错 batchId 保留活跃批次');

  // 缺 ref（3/4）。
  await assert.rejects(() => tool.execute({ batchId: 'b-1', items: ITEMS_4.slice(0, 3) }, EXEC('s-1')), (err) => err instanceof WorkbenchError);
  assert.equal(store.get('s-1').id, 'b-1', '缺 ref 保留活跃批次');

  // 重复 ref。
  const duplicated = [
    { ref: 1, reply: 'a' }, { ref: 1, reply: 'b' }, { ref: 2, reply: 'c' }, { ref: 3, reply: 'd' },
  ];
  await assert.rejects(() => tool.execute({ batchId: 'b-1', items: duplicated }, EXEC('s-1')), (err) => err instanceof WorkbenchError);
  assert.equal(store.get('s-1').id, 'b-1', '重复 ref 保留活跃批次');

  // ref 越界。
  const outOfRange = [{ ref: 0, reply: 'a' }, { ref: 2, reply: 'b' }, { ref: 3, reply: 'c' }, { ref: 4, reply: 'd' }];
  await assert.rejects(() => tool.execute({ batchId: 'b-1', items: outOfRange }, EXEC('s-1')), (err) => err instanceof WorkbenchError);
  assert.equal(store.get('s-1').id, 'b-1', '越界 ref 保留活跃批次');

  // 其他会话不受影响。
  await assert.rejects(() => tool.execute({ batchId: 'b-1', items: ITEMS_4 }, EXEC('s-2')), (err) => err instanceof WorkbenchError);
  assert.equal(store.get('s-1').id, 'b-1', '其他会话不得清掉 s-1 的批次');

  // 成功 4/4：返回规范值并清批次。
  const result = await tool.execute({ batchId: 'b-1', items: ITEMS_4 }, EXEC('s-1'));
  assert.deepEqual(result, { ok: true, batchId: 'b-1', count: 4 });
  assert.equal(store.get('s-1'), null);
});

test('workbench_reply 不写文件：执行后会话 cwd 目录保持为空', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-reply-no-files-'));
  try {
    const store = createReplyBatchStore();
    const tool = createReplyTool({ store, sessionInfo: (exec) => ({ sessionId: exec.agent.session.id }) });
    applyReplyBatchRequest(store, { sessionId: 's-1', batch: BATCH });
    assert.deepEqual(readdirSync(dir), []);
    await tool.execute({ batchId: 'b-1', items: ITEMS_4 }, EXEC('s-1', dir));
    assert.deepEqual(readdirSync(dir), [], '批注回应通道不得创建/写入任何文件');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildM2Prompt：无活跃批次保留旧 JSON 兜底；有活跃批次给出 batchId/N 并改走 workbench_reply', () => {
  const legacy = buildM2Prompt(ARTIFACT);
  assert.ok(legacy.includes('【共享案台 · 批注请求】'));
  assert.ok(legacy.includes('输出一个 JSON 对象'));
  assert.ok(legacy.includes('"items":[{"ref":1,"reply":"给用户的具体回应或修改说明"'));
  assert.ok(!legacy.includes('workbench_reply'), '无活跃批次时不指示调用工具');
  assert.equal(buildM2Prompt(null), '');

  const active = buildM2Prompt(ARTIFACT, { ...BATCH });
  assert.ok(active.includes('batchId = b-1'));
  assert.ok(active.includes('共 4 条批注'));
  assert.ok(active.includes('workbench_reply'));
  assert.ok(active.includes('1..4'));
  assert.ok(active.includes('《…》要调整这 4 处：'));
  assert.ok(active.includes('重试/继续回应'));
  assert.ok(active.includes('change.edits'));
  assert.ok(active.includes('不要输出 JSON 代码围栏'));
  assert.ok(active.includes('不要重复整批内容'));
  assert.ok(active.includes('不要再调用工具') || active.includes('不要再调工具'));
  assert.ok(active.includes('无关消息'));
  assert.ok(active.includes('不要回填旧批次'));
  assert.ok(!active.includes('输出一个 JSON 对象'), '有活跃批次时不得再要求正文输出 JSON');
  assert.ok(!active.includes('"items":[{"ref":1,'), '有活跃批次时不得保留 JSON 模板');
});

test('buildM2Prompt：活跃批次走工具卡时仍保留评审质量、不直接改文件与改稿范围约束', () => {
  const active = buildM2Prompt(ARTIFACT, { ...BATCH });
  for (const text of [
    '先理解并围绕用户真正想解决的问题',
    '只给必要、具体的修改建议',
    '不顺手做全篇审查或重写',
    '目标或意图不明确时先问清楚，不要猜着改',
    '用户没有要求直接改文件',
    '只能给出可应用的改稿建议',
    '改稿仅限入口 HTML 的文字',
    '不支持 CSS、JS 或资源',
  ]) {
    assert.ok(active.includes(text), `活跃批次提示应保留原约束：${text}`);
  }
  assert.ok(!active.includes('输出一个 JSON 对象'), '仍不得恢复“输出一个 JSON 对象”要求');
  assert.ok(!active.includes('"items":[{"ref":1,'), '仍不得恢复 JSON 模板');
});

test('真实 apply 接线：注册 workbench_reply 路由与提示，按会话隔离并可经路由清批次', async () => {
  const originalListen = M2Server.prototype.listen;
  const originalServerDispose = M2Server.prototype.dispose;
  const originalInit = M2Manager.prototype.init;
  const originalManagerDispose = M2Manager.prototype.dispose;
  const originalCurrentArtifact = M2Manager.prototype.currentArtifact;
  const effects = [];
  const tools = new Map();
  const prompts = [];
  const routes = [];
  const ctx = {
    storageDomain: {},
    sessions: { get() { return undefined; } },
    tools: { register(tool) { tools.set(tool.name, tool); } },
    systemPrompt: { context(def) { prompts.push(def); } },
    connection: { fetch: { register(def) { routes.push(def); return () => {}; } } },
    effect(fn) { const cleanup = fn(); if (typeof cleanup === 'function') effects.push(cleanup); return () => {}; },
    provide() {},
  };
  M2Server.prototype.listen = async function listenStub() { return { port: this.port }; };
  M2Server.prototype.dispose = async function disposeStub() { this._disposed = true; };
  M2Manager.prototype.init = async function initStub() { return true; };
  M2Manager.prototype.dispose = async function disposeStub() { this._disposed = true; };
  M2Manager.prototype.currentArtifact = function artifactStub() { return ARTIFACT; };
  try {
    apply(ctx);
    // 三个工具都应注册；原有 workbench_present / workbench_context 行为未被替换。
    assert.ok(tools.has('workbench_present'));
    assert.ok(tools.has('workbench_context'));
    const replyTool = tools.get('workbench_reply');
    assert.ok(replyTool, 'workbench_reply 必须出现在 ctx.tools.register 列表');

    // 路由：POST /api/dsh-workbench/m2/review/batch，requestBody 缓冲。
    assert.equal(REPLY_BATCH_ROUTE, 'review/batch');
    const route = routes.find((item) => item.path === '/api/dsh-workbench/m2/review/batch');
    assert.ok(route, '必须注册 POST /api/dsh-workbench/m2/review/batch');
    assert.deepEqual(route.methods, ['POST']);
    assert.equal(route.requestBody, 'buffered');

    const prompt = () => prompts[0].text({ session: 's-1' });
    const promptFor = (sessionId) => prompts[0].text({ session: sessionId });
    assert.ok(!prompt().includes('batchId = '), '无活跃批次时提示不给出 batchId');

    // 通过真实路由设置 s-1 的活跃批次。
    const setRes = await route.fetch(makeRequest({ sessionId: 's-1', batch: BATCH }));
    assert.equal(setRes.status, 200);
    assert.ok(prompt().includes('batchId = b-1') && prompt().includes('共 4 条批注'));
    assert.ok(!promptFor('s-2').includes('batchId = b-1'), '活跃批次按会话隔离，不泄漏到其他会话');

    // 其他会话调用工具被拒绝且不影响 s-1。
    await assert.rejects(() => replyTool.execute({ batchId: 'b-1', items: ITEMS_4 }, EXEC('s-2')), (err) => err instanceof WorkbenchError);
    assert.ok(prompt().includes('batchId = b-1'));

    // 无效 body 不污染现有批次。
    const bad = await route.fetch(makeRequest({ sessionId: 's-1', batch: { ...BATCH, noteIds: [] } }));
    assert.equal(bad.status, 400);
    assert.ok(prompt().includes('batchId = b-1'));

    // 旧 batchId 清除是无害空操作。
    const staleClear = await route.fetch(makeRequest({ sessionId: 's-1', batch: null, batchId: 'b-old' }));
    assert.equal(staleClear.status, 200);
    assert.ok(prompt().includes('batchId = b-1'));

    // 成功回应后，宿主批次清空，提示回到旧 JSON 兜底。
    const dir = mkdtempSync(join(tmpdir(), 'wb-reply-apply-'));
    try {
      const result = await replyTool.execute({ batchId: 'b-1', items: ITEMS_4 }, EXEC('s-1', dir));
      assert.deepEqual(result, { ok: true, batchId: 'b-1', count: 4 });
      assert.deepEqual(readdirSync(dir), [], '真实 apply 工具执行不得写文件');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    assert.ok(!prompt().includes('batchId = '), '成功后宿主批次应清空');
    assert.ok(prompt().includes('输出一个 JSON 对象'), '无批次后提示回落到旧 JSON 兜底');

    // 重新设置后，按 batchId 条件清除生效。
    await route.fetch(makeRequest({ sessionId: 's-1', batch: BATCH }));
    assert.ok(prompt().includes('batchId = b-1'));
    const cleared = await route.fetch(makeRequest({ sessionId: 's-1', batch: null, batchId: 'b-1' }));
    assert.equal(cleared.status, 200);
    assert.ok(!prompt().includes('batchId = '));
  } finally {
    for (const cleanup of effects.slice().reverse()) {
      try {
        const result = cleanup();
        if (result && typeof result.then === 'function') await result;
      } catch { /* 清理期忽略 */ }
    }
    M2Server.prototype.listen = originalListen;
    M2Server.prototype.dispose = originalServerDispose;
    M2Manager.prototype.init = originalInit;
    M2Manager.prototype.dispose = originalManagerDispose;
    M2Manager.prototype.currentArtifact = originalCurrentArtifact;
  }
});
