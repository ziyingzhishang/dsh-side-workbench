/* ==========================================================================
 * 共享案台 M1 · Host 半区
 *
 * - 探针 2 保留：/api/dsh-workbench/probe2/open（Probe2Server，端口 0 兜底）
 * - M1：WorkbenchManager（每会话状态）+ M1Server（只读成果服务）
 *   路由（§4 冻结 5 条 + §7 追加 /applied 第 6 条）：
 *     GET  /api/dsh-workbench/m1/state?session=…
 *     POST /api/dsh-workbench/m1/select
 *     POST /api/dsh-workbench/m1/target/inserted
 *     POST /api/dsh-workbench/m1/target/clear
 *     POST /api/dsh-workbench/m1/open/ack
 *     POST /api/dsh-workbench/m1/applied      （additive：客户端 ready 回报）
 * - 2 个工具：workbench_present / workbench_context（defineTool，标准 JSON Schema）
 * - 1 条动态提示：dsh-workbench.m1（仅该会话有成果时非空）
 *
 * 不碰 client.js / m1-assets（前端半区）。
 * ========================================================================== */

import { fileURLToPath } from 'node:url';
import { Probe2Server } from './server.js';
import { WorkbenchManager, HOST_CODES } from './lib/workbench-manager.js';
import { M1Server } from './lib/m1-server.js';
import { defineTool, textContent } from './lib/define-tool.js';
import { ERROR_CODES, buildSystemPromptText } from './vendor/workbench-core/index.js';

export const name = 'dsh-workbench';
export const inject = ['tools', 'connection', 'systemPrompt'];

const API = '/api/dsh-workbench/m1';
const PROBE2_ROUTE = '/api/dsh-workbench/probe2/open';
const BODY_LIMIT = 16 * 1024;

const HTTP_BY_CODE = {
  [ERROR_CODES.NO_ARTIFACT]: 404,
  [ERROR_CODES.STALE_REVISION]: 409,
  [ERROR_CODES.TARGET_NOT_CURRENT]: 409,
  [ERROR_CODES.INVALID_SELECT]: 400,
  [ERROR_CODES.INVALID_RECEIPT]: 400,
  [ERROR_CODES.INVALID_ARGUMENT]: 400,
  [HOST_CODES.INVALID_PATH]: 400,
  [HOST_CODES.OUT_OF_CWD]: 403,
  [HOST_CODES.NOT_FOUND]: 404,
  [HOST_CODES.READ_FAILED]: 500,
  PAYLOAD_TOO_LARGE: 413,
  INVALID_JSON: 400,
};

/** exec.agent 的真实形状：session.id + session.header.cwd（非 exec.agent.header.cwd）。 */
const sessionInfo = (exec) => {
  const session = exec && exec.agent && exec.agent.session;
  return {
    sessionId: session && session.id,
    cwd: session && session.header && session.header.cwd,
  };
};

export function apply(ctx) {
  const probe2 = new Probe2Server();
  const manager = new WorkbenchManager();
  const shellAssetsDir = fileURLToPath(new URL('./m1-assets/', import.meta.url));
  const server = new M1Server({ manager, shellAssetsDir });

  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    });

  const errJson = (err) => {
    const code = err && err.code ? err.code : 'INTERNAL';
    return json({ ok: false, error: { code, message: err && err.message ? err.message : String(err) } }, HTTP_BY_CODE[code] || 500);
  };

  const parseBody = async (request) => {
    let text;
    try { text = await request.text(); } catch { return { error: { code: 'INVALID_JSON', message: '请求体必须是 JSON' } }; }
    if (Buffer.byteLength(text, 'utf8') > BODY_LIMIT) return { error: { code: 'PAYLOAD_TOO_LARGE', message: '请求体超过 16KiB' } };
    try { return { body: JSON.parse(text) }; } catch { return { error: { code: 'INVALID_JSON', message: '请求体必须是 JSON' } }; }
  };

  // —— 路由 handlers ——
  const stateHandler = async (request) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const sessionId = url.searchParams.get('session') || '';
    if (!sessionId) return json({ ok: false, error: { code: ERROR_CODES.INVALID_ARGUMENT, message: '缺少 session' } }, 400);
    return json({ ok: true, state: manager.state(sessionId) }, 200);
  };

  const selectHandler = async (request) => {
    const parsed = await parseBody(request);
    if (parsed.error) return json({ ok: false, error: parsed.error }, HTTP_BY_CODE[parsed.error.code] || 400);
    const b = parsed.body || {};
    if (typeof b.sessionId !== 'string' || !b.sessionId) return json({ ok: false, error: { code: ERROR_CODES.INVALID_ARGUMENT, message: '缺少 sessionId' } }, 400);
    try {
      const r = manager.select(b.sessionId, { revision: b.revision, kind: b.kind, selector: b.selector, tag: b.tag, label: b.label, excerpt: b.excerpt });
      return json({ ok: true, target: r.target, citation: r.citation }, 200);
    } catch (err) { return errJson(err); }
  };

  const insertedHandler = async (request) => {
    const parsed = await parseBody(request);
    if (parsed.error) return json({ ok: false, error: parsed.error }, HTTP_BY_CODE[parsed.error.code] || 400);
    const b = parsed.body || {};
    if (typeof b.sessionId !== 'string' || !b.sessionId) return json({ ok: false, error: { code: ERROR_CODES.INVALID_ARGUMENT, message: '缺少 sessionId' } }, 400);
    try {
      const r = manager.markInserted(b.sessionId, b.receipt);
      return json({ ok: true, target: r.target }, 200);
    } catch (err) { return errJson(err); }
  };

  const clearHandler = async (request) => {
    const parsed = await parseBody(request);
    if (parsed.error) return json({ ok: false, error: parsed.error }, HTTP_BY_CODE[parsed.error.code] || 400);
    const b = parsed.body || {};
    if (typeof b.sessionId !== 'string' || !b.sessionId) return json({ ok: false, error: { code: ERROR_CODES.INVALID_ARGUMENT, message: '缺少 sessionId' } }, 400);
    try {
      manager.clearTarget(b.sessionId, b.receipt);
      return json({ ok: true }, 200);
    } catch (err) { return errJson(err); }
  };

  const ackHandler = async (request) => {
    const parsed = await parseBody(request);
    if (parsed.error) return json({ ok: false, error: parsed.error }, HTTP_BY_CODE[parsed.error.code] || 400);
    const b = parsed.body || {};
    if (typeof b.sessionId !== 'string' || !b.sessionId) return json({ ok: false, error: { code: ERROR_CODES.INVALID_ARGUMENT, message: '缺少 sessionId' } }, 400);
    return json({ ok: true, ackedOpenSeq: manager.ackOpen(b.sessionId, b.seq).ackedOpenSeq }, 200);
  };

  const appliedHandler = async (request) => {
    const parsed = await parseBody(request);
    if (parsed.error) return json({ ok: false, error: parsed.error }, HTTP_BY_CODE[parsed.error.code] || 400);
    const b = parsed.body || {};
    if (typeof b.sessionId !== 'string' || !b.sessionId) return json({ ok: false, error: { code: ERROR_CODES.INVALID_ARGUMENT, message: '缺少 sessionId' } }, 400);
    if (typeof b.revision !== 'string' || !b.revision) return json({ ok: false, error: { code: ERROR_CODES.INVALID_ARGUMENT, message: '缺少 revision' } }, 400);
    try {
      manager.applyRevision(b.sessionId, b.revision);
      return json({ ok: true }, 200);
    } catch (err) { return errJson(err); }
  };

  const probe2Open = async () => {
    try {
      const info = await probe2.open();
      return json({ ok: true, url: info.shellUrl, fixtureUrl: info.fixtureUrl, port: info.port }, 200);
    } catch (err) {
      return json({ ok: false, error: err && err.message ? err.message : String(err) }, 500);
    }
  };

  // —— 工具（直接注册，同 ask-user 等内置插件）——
  ctx.tools.register(defineTool({
    name: 'workbench_present',
    description: '把当前工作目录内的 .html/.htm 文件呈报为共享案台成果，返回只读展示地址、条目名与代次修订；同路径再次调用幂等（保留修订与地址）。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '成果入口文件的绝对路径，或相对会话 cwd 的相对路径（仅 .html/.htm）' },
        title: { type: 'string', description: '可选成果标题' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          presented: { type: 'boolean' },
          replaced: { type: 'boolean' },
          refocused: { type: 'boolean' },
          artifactId: { type: 'string' },
          title: { oneOf: [{ type: 'string' }, { type: 'null' }] },
          entry: { type: 'string' },
          revision: { type: 'string' },
        },
        required: ['ok', 'presented', 'artifactId', 'entry', 'revision'],
      },
      render: (_args, value) => textContent(value),
    },
    async execute(args, exec) {
      const { sessionId, cwd } = sessionInfo(exec);
      if (!sessionId || !cwd) throw new Error('缺少会话或工作目录上下文');
      return manager.present({ sessionId, cwd, path: args.path, title: args.title });
    },
  }));

  ctx.tools.register(defineTool({
    name: 'workbench_context',
    description: '按用户引用里的 WB-… 回执核对当前成果与选区状态：过期（修订已变）或未知回执不能当作当前。',
    parameters: {
      type: 'object',
      properties: {
        receipt: { type: 'string', description: '用户引用里出现的 WB-… 回执，可选' },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          artifact: { oneOf: [{ type: 'object' }, { type: 'null' }] },
          target: { oneOf: [{ type: 'object' }, { type: 'null' }] },
          targetStatus: { type: 'string', enum: ['none', 'current', 'stale', 'superseded'] },
        },
        required: ['ok', 'artifact', 'target', 'targetStatus'],
      },
      render: (_args, value) => textContent(value),
    },
    async execute(args, exec) {
      const { sessionId } = sessionInfo(exec);
      if (!sessionId) throw new Error('缺少会话上下文');
      return manager.context(sessionId, args.receipt);
    },
  }));

  // —— 动态提示：仅该会话有成果时非空 ——
  ctx.systemPrompt.context({
    name: 'dsh-workbench.m1',
    order: 3,
    required: true,
    interpolate: false,
    text: (assembleContext) => {
      const session = assembleContext && assembleContext.session;
      const sessionId = session && (typeof session === 'string' ? session : session.id);
      if (!sessionId) return '';
      return buildSystemPromptText(manager.artifact(sessionId));
    },
  });

  // —— 路由 + 服务生命周期（官方约定：register 必须在服务就绪的 effect 内执行）——
  ctx.effect(() => {
    const disposers = [];
    disposers.push(ctx.connection.fetch.register({ path: `${API}/state`, methods: ['GET', 'HEAD'], fetch: stateHandler }));
    disposers.push(ctx.connection.fetch.register({ path: `${API}/select`, methods: ['POST'], requestBody: 'buffered', fetch: selectHandler }));
    disposers.push(ctx.connection.fetch.register({ path: `${API}/target/inserted`, methods: ['POST'], requestBody: 'buffered', fetch: insertedHandler }));
    disposers.push(ctx.connection.fetch.register({ path: `${API}/target/clear`, methods: ['POST'], requestBody: 'buffered', fetch: clearHandler }));
    disposers.push(ctx.connection.fetch.register({ path: `${API}/open/ack`, methods: ['POST'], requestBody: 'buffered', fetch: ackHandler }));
    disposers.push(ctx.connection.fetch.register({ path: `${API}/applied`, methods: ['POST'], requestBody: 'buffered', fetch: appliedHandler }));
    disposers.push(ctx.connection.fetch.register({ path: PROBE2_ROUTE, methods: ['POST', 'GET', 'HEAD'], requestBody: 'buffered', fetch: probe2Open }));

    // 只读成果服务在 127.0.0.1:0 起端口；artifactUrl 依赖它，失败时保持 null（路由仍可用）。
    void (async () => {
      try {
        await server.listen();
        manager.setBaseUrl(server.baseUrl());
      } catch { /* 端口占用等：路由仍可用，artifactUrl 为 null */ }
    })();

    return () => {
      for (const d of disposers) { try { d?.(); } catch { /* 卸载期忽略 */ } }
      void server.dispose();
      void probe2.dispose();
      manager.dispose();
    };
  }, 'dsh-workbench: m1 server lifecycle');
}
