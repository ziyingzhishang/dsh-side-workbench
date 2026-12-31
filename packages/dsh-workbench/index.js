/* ==========================================================================
 * 共享案台 M2a · Host 半区
 *
 * 持久化多成果 + 恢复/过期 + 稳定 origin 的按需只读服务。
 *  - storageDomain 可用：M2Manager + M2Server（固定 loopback 端口 45831）
 *  - 无 storageDomain（旧离线集成/vitest 假上下文）：回退 M1 原实现，不静默丢持久性
 *
 * 路由：/api/dsh-workbench/m2/{state,entry,select,activate,remove,target/inserted,
 *       target/clear,open/ack,applied,retry,repair,writeback/apply,writeback/undo}
 * 工具：workbench_present / workbench_context
 * ========================================================================== */

import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { M2Manager, M2_HOST_CODES } from './lib/m2-manager.js';
import { M2Server } from './lib/m2-server.js';
import { WorkbenchAssetRegistry } from './lib/asset-registry.js';
import { registerReviewAssets } from './lib/review-assets.js';
import { defineTool, textContent } from './lib/define-tool.js';
import { ERROR_CODES, WorkbenchError } from './vendor/workbench-core/index.js';
import { WRITEBACK_CODES } from './lib/m6-writeback.js';
import {
  createReplyBatchRoute,
  createReplyBatchStore,
  createReplyTool,
  REPLY_BATCH_ROUTE,
} from './lib/reply-channel.js';
import * as m1 from './index-m1.js';

export const name = 'dsh-workbench';
export const inject = ['tools', 'connection', 'systemPrompt', 'storageDomain', 'sessions'];

const API = '/api/dsh-workbench/m2';
const BODY_LIMIT = 16 * 1024;
// 写回 edits 上限 192k 字符（UTF-8 下可能 3 字节/字符），单独放宽到 1MiB 且只对 writeback/apply 生效。
const WRITEBACK_BODY_LIMIT = 1024 * 1024;
const DEFAULT_PORT = 45831;
export const M2_ENTRY_SESSION_UNAVAILABLE = 'SESSION_UNAVAILABLE';

const HTTP_BY_CODE = {
  [ERROR_CODES.NO_ARTIFACT]: 404,
  [ERROR_CODES.STALE_REVISION]: 409,
  [ERROR_CODES.TARGET_NOT_CURRENT]: 409,
  [ERROR_CODES.INVALID_SELECT]: 400,
  [ERROR_CODES.INVALID_RECEIPT]: 400,
  [ERROR_CODES.INVALID_ARGUMENT]: 400,
  [M2_HOST_CODES.INVALID_PATH]: 400,
  [M2_HOST_CODES.OUT_OF_CWD]: 403,
  [M2_HOST_CODES.NOT_FOUND]: 404,
  [M2_HOST_CODES.READ_FAILED]: 500,
  [M2_HOST_CODES.STORAGE_UNAVAILABLE]: 503,
  [M2_HOST_CODES.STORAGE_WRITE]: 500,
  [M2_HOST_CODES.HOST_UNAVAILABLE]: 503,
  [WRITEBACK_CODES.INVALID_EDITS]: 400,
  [WRITEBACK_CODES.BASE_STALE]: 409,
  [WRITEBACK_CODES.UNSUPPORTED_ENCODING]: 415,
  [WRITEBACK_CODES.BASE_SNAPSHOT_MISSING]: 409,
  [WRITEBACK_CODES.NO_UNDO]: 409,
  [WRITEBACK_CODES.CONFLICT]: 409,
  [WRITEBACK_CODES.IO]: 500,
  [M2_ENTRY_SESSION_UNAVAILABLE]: 404,
  WRITER_BUSY: 409,
  WRITER_HELD_OTHER_HOST: 409,
  READ_ONLY_INSTANCE: 423,
  STORAGE_MIGRATION_IN_PROGRESS: 503,
  STORAGE_MIGRATION_FAILED: 500,
  WRITEBACK_RECOVERY_PENDING: 409,
  WRITEBACK_NEEDS_REPAIR: 409,
  WRITEBACK_INTENT_INVALID: 409,
  PAYLOAD_TOO_LARGE: 413,
  INVALID_JSON: 400,
};

const sessionInfo = (exec) => {
  const session = exec && exec.agent && exec.agent.session;
  return { sessionId: session && session.id, cwd: session && session.header && session.header.cwd };
};

/**
 * 工作区用户点击 HTML 的权威入口解析。
 *
 * 会话与 cwd 只取 Host 的会话表，不接受请求体里的 cwd；路径是否在 cwd 内、
 * 是否为可读的 .html/.htm 仍交给 manager.present 的同一套校验。这里不是工具，
 * 仅由 apply 挂到专用 HTTP 路由上，AI 的工具清单不会因此多出任何登记方法。
 */
export async function resolveM2Entry({ manager, sessions, sessionId, path }) {
  const session = sessions && typeof sessions.get === 'function' && typeof sessionId === 'string' && sessionId
    ? sessions.get(sessionId)
    : undefined;
  const cwd = session && session.header && session.header.cwd;
  if (!session || (session.id !== undefined && session.id !== sessionId) || typeof cwd !== 'string' || cwd === '') {
    throw new WorkbenchError(M2_ENTRY_SESSION_UNAVAILABLE, '当前会话不可用，无法打开共享案台。');
  }
  return manager.present({ sessionId, cwd, path });
}

/**
 * 动态提示只含已登记成果与使用约定；不发 capability、不展开本机路径。
 * activeBatch 可选：有活跃批次时要求走 workbench_reply 工具；无批次时保留旧 JSON 兜底。
 */
export function buildM2Prompt(artifact, activeBatch) {
  if (!artifact) return '';
  const title = artifact.title ? `《${artifact.title}》` : artifact.entryName;
  const lines = [
    '【共享案台 · 当前成果】',
    `用户已呈报成果 ${title}（${artifact.entryName}），当前修订 ${artifact.revision}，成果 ID ${artifact.id}。成果可能随时间更新；用户在输入框引用的 WB-… 回执仅在对应修订仍有效时代表真实指认。`,
    '当用户引用回执、指认元素/文字，或要确认当前成果与选区是否过期时，调用 workbench_context。只有 targetStatus=current 的 target 才可作为当前指认；stale（文件已改/不可用）或 superseded（已被替换/未知）必须诚实说明，不得当作当前。用户可在侧栏切换成果；以工具返回的当前成果为准。',
    '【共享案台 · 批注请求】',
  ];
  const batchId = activeBatch && typeof activeBatch.id === 'string' ? activeBatch.id : '';
  const batchCount = activeBatch && Array.isArray(activeBatch.noteIds) ? activeBatch.noteIds.length : 0;
  if (batchId && batchCount > 0) {
    lines.push(
      `当前有待回应的批注批次：batchId = ${batchId}，共 ${batchCount} 条批注。`,
      `只有当本轮用户消息就是“《…》要调整这 ${batchCount} 处：”那批批注请求（或用户明确要求重试/继续回应）时，才调用 workbench_reply：batchId 用 ${batchId}，items 必须覆盖 1..${batchCount} 全部批注且不重复、不遗漏；ref 是用户消息里的序号，reply 写具体回应，只有确有改稿时才给 change.edits。`,
      '即使改走工具卡，评审口径不变：先理解并围绕用户真正想解决的问题；只给必要、具体的修改建议，不顺手做全篇审查或重写。目标或意图不明确时先问清楚，不要猜着改。',
      '用户没有要求直接改文件；你只能给出可应用的改稿建议，由用户在案台里逐条确认。改稿仅限入口 HTML 的文字，不支持 CSS、JS 或资源。工具卡只替代回应参数的承载位置，不改变这些约束。',
      '调用成功后不要输出 JSON 代码围栏，不要重复整批内容，也不要再调用工具；如果本轮是无关消息，不要回填旧批次，也不要调用 workbench_reply。',
      '逐条回应与改稿参数由宿主工具卡默认折叠展示，不要在正文里重复打印参数。',
    );
    return lines.join('\n');
  }
  lines.push(
    '当用户消息包含以“《…》要调整这 N 处：”开头的小节时，那就是用户从案台带入的本意；每个编号后是目标原文，紧随其后的缩进文字是他的批注。请按序号逐条回应，先理解并围绕用户真正想解决的问题；只给必要、具体的修改建议，不顺手做全篇审查或重写。目标或意图不明确时先问清楚，不要猜着改。',
    '用户没有要求直接改文件；你只能给出可应用的改稿建议，由用户在案台里逐条确认。回应时输出一个 JSON 对象（可放进代码围栏）：{"items":[{"ref":1,"reply":"给用户的具体回应或修改说明","change":{"edits":[{"oldText":"入口 HTML 中需精确且唯一匹配的原文","newText":"改写后的文字"}]}}]}。ref 是用户消息里的序号，不得遗漏；没有可应用改动时省略 change；不需要填 batchId、noteId、baseRevision 或 needsConfirmation。改稿仅限入口 HTML 的文字，不支持 CSS、JS 或资源。',
  );
  return lines.join('\n');
}

export function apply(ctx) {
  if (!ctx.storageDomain) { return m1.apply(ctx); }

  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh');
  const historyRoot = join(dshHome, 'side-workbench', 'history');
  // R2b 默认不在真实 profile 上自动启用：只有显式开关才进入 v2（CAS/租约/迁移）；否则保持 v1 域原样。
  const r2bEnabled = process.env.DSH_WORKBENCH_R2B === '1';
  const dataRoot = r2bEnabled ? join(dshHome, 'side-workbench') : null;
  const storageRoot = r2bEnabled ? join(dshHome, 'storages') : null;
  const manager = new M2Manager({ port: DEFAULT_PORT, storageFacility: ctx.storageDomain, historyRoot, dataRoot, storageRoot });
  const shellAssetsDir = fileURLToPath(new URL('./m2-assets/', import.meta.url));
  const assets = new WorkbenchAssetRegistry();
  // 批注壳资源由主插件自带并自行登记；原独立评审包已整体并入本包。
  const disposeReviewAssets = registerReviewAssets(assets, { owner: name });
  try {
    ctx.effect(() => disposeReviewAssets, 'dsh-workbench: same-origin review assets');
  } catch (error) {
    disposeReviewAssets();
    throw error;
  }
  // R3-4：受信壳资产服务保留给同进程受信扩展；本插件的批注壳已经登记。
  // provider 服务随本插件 fiber 自动注销；旧离线假上下文没有 provide 时跳过（不写 globalThis）。
  if (typeof ctx.provide === 'function') ctx.provide('workbench', Object.freeze({ assets }));
  const server = new M2Server({ manager, shellAssetsDir, port: DEFAULT_PORT, assets });
  // 批注壳资源由主插件自行登记。把“是否三份齐全”作为只读
  // 诊断随 state/host 返回，客户端据此给出明确缺件提示，不再加载 iframe 显示裸 404。
  const withReviewAssets = (state) => ({
    ...state,
    host: {
      ...(state && state.host && typeof state.host === 'object' ? state.host : {}),
      reviewAssets: { available: server.reviewAssetsReady() },
    },
  });

  const json = (body, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
  const errJson = (err) => {
    const code = err && err.code ? err.code : 'INTERNAL';
    return json({ ok: false, error: { code, message: err && err.message ? err.message : String(err) } }, HTTP_BY_CODE[code] || 500);
  };
  const parseBody = async (request, limit = BODY_LIMIT) => {
    let text;
    try { text = await request.text(); } catch { return { error: { code: 'INVALID_JSON', message: '请求体必须是 JSON' } }; }
    if (Buffer.byteLength(text, 'utf8') > limit) return { error: { code: 'PAYLOAD_TOO_LARGE', message: `请求体超过 ${Math.floor(limit / 1024)}KiB` } };
    try { return { body: JSON.parse(text) }; } catch { return { error: { code: 'INVALID_JSON', message: '请求体必须是 JSON' } }; }
  };
  const needSession = (b) => typeof b.sessionId === 'string' && b.sessionId.length > 0;
  // 批注回应工具卡通道：会话级活跃批次只保存在本 apply 内，不跨会话共享。
  const replyBatches = createReplyBatchStore();
  const replyBatchHandler = createReplyBatchRoute({
    store: replyBatches,
    json,
    parseBody,
    needSession,
    statusFor: (code) => HTTP_BY_CODE[code] || 400,
    bodyLimit: BODY_LIMIT,
  });

  const stateHandler = async (request) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const sessionId = url.searchParams.get('session') || '';
    if (!sessionId) return json({ ok: false, error: { code: ERROR_CODES.INVALID_ARGUMENT, message: '缺少 session' } }, 400);
    return json({ ok: true, state: withReviewAssets(manager.state(sessionId)) }, 200);
  };

  const post = (handler, limit = BODY_LIMIT) => async (request) => {
    const parsed = await parseBody(request, limit);
    if (parsed.error) return json({ ok: false, error: parsed.error }, HTTP_BY_CODE[parsed.error.code] || 400);
    const b = parsed.body && typeof parsed.body === 'object' ? parsed.body : {};
    if (!needSession(b)) return json({ ok: false, error: { code: ERROR_CODES.INVALID_ARGUMENT, message: '缺少 sessionId' } }, 400);
    try { return await handler(b); } catch (err) { return errJson(err); }
  };

  const selectHandler = post(async (b) => {
    const r = await manager.select(b.sessionId, {
      revision: b.revision, artifactId: b.artifactId, kind: b.kind, selector: b.selector, tag: b.tag, label: b.label, excerpt: b.excerpt,
    });
    return json({ ok: true, target: r.target, citation: r.citation }, 200);
  });
  const insertedHandler = post(async (b) => {
    const r = await manager.markInserted(b.sessionId, b.receipt);
    return json({ ok: true, target: r.target }, 200);
  });
  const clearHandler = post(async (b) => {
    await manager.clearTarget(b.sessionId, b.receipt ?? null);
    return json({ ok: true }, 200);
  });
  const ackHandler = post(async (b) => {
    const r = await manager.ackOpen(b.sessionId, b.seq);
    return json({ ok: true, ackedOpenSeq: r.ackedOpenSeq }, 200);
  });
  const appliedHandler = post(async (b) => {
    if (typeof b.artifactId !== 'string' || !b.artifactId) return json({ ok: false, error: { code: ERROR_CODES.INVALID_ARGUMENT, message: '缺少 artifactId' } }, 400);
    if (typeof b.revision !== 'string' || !b.revision) return json({ ok: false, error: { code: ERROR_CODES.INVALID_ARGUMENT, message: '缺少 revision' } }, 400);
    const r = await manager.markApplied(b.sessionId, b.artifactId, b.revision);
    return json({ ok: true, viewedRevision: r.viewedRevision }, 200);
  });
  const activateHandler = post(async (b) => {
    if (typeof b.artifactId !== 'string' || !b.artifactId) return json({ ok: false, error: { code: ERROR_CODES.INVALID_ARGUMENT, message: '缺少 artifactId' } }, 400);
    await manager.activate(b.sessionId, b.artifactId);
    return json({ ok: true, state: withReviewAssets(manager.state(b.sessionId)) }, 200);
  });
  const entryHandler = post(async (b) => {
    const result = await resolveM2Entry({ manager, sessions: ctx.sessions, sessionId: b.sessionId, path: b.path });
    return json({ ok: true, ...result }, 200);
  });
  const removeHandler = post(async (b) => {
    if (typeof b.artifactId !== 'string' || !b.artifactId) return json({ ok: false, error: { code: ERROR_CODES.INVALID_ARGUMENT, message: '缺少 artifactId' } }, 400);
    const r = await manager.remove(b.sessionId, b.artifactId);
    return json({ ok: true, removed: r.removed, title: r.title, currentId: r.currentId, siteDataNote: r.siteDataNote, state: withReviewAssets(manager.state(b.sessionId)) }, 200);
  });
  const retryHandler = post(async (b) => {
    try {
      if (!server.server) {
        try {
          await server.listen();
          manager.setServerState({ ok: true, port: server.port });
        } catch (err) {
          manager.setServerState({ ok: false, error: err && err.message ? err.message : String(err), code: err && err.code });
        }
      }
      if (!manager._domain) await manager.retryStorage();
    } catch { /* 失败状态仍由 state 返回 */ }
    return json({ ok: true, state: withReviewAssets(manager.state(b.sessionId)) }, 200);
  });
  const repairHandler = post(async (b) => {
    await manager.repairStorage();
    return json({ ok: true, state: withReviewAssets(manager.state(b.sessionId)) }, 200);
  });
  const applyWritebackHandler = post(async (b) => {
    if (typeof b.artifactId !== 'string' || !b.artifactId) return json({ ok: false, error: { code: ERROR_CODES.INVALID_ARGUMENT, message: '缺少 artifactId' } }, 400);
    const r = await manager.applyWriteback(b.sessionId, b.artifactId, { baseRevision: b.baseRevision, edits: b.edits, noteId: b.noteId });
    return json({ ok: true, ...r }, 200);
  }, WRITEBACK_BODY_LIMIT);
  const undoWritebackHandler = post(async (b) => {
    if (typeof b.artifactId !== 'string' || !b.artifactId) return json({ ok: false, error: { code: ERROR_CODES.INVALID_ARGUMENT, message: '缺少 artifactId' } }, 400);
    const r = await manager.undoWriteback(b.sessionId, b.artifactId, { writebackId: b.writebackId });
    return json({ ok: true, ...r }, 200);
  });

  ctx.tools.register(defineTool({
    name: 'workbench_present',
    description: '把当前工作目录内的 .html/.htm 文件呈报为共享案台成果，返回只读展示地址、条目名与代次修订；同路径再次调用会重新聚焦并保留该成果的指认（修订变化时自动标旧）。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '成果入口文件的绝对路径，或相对会话 cwd 的相对路径（仅 .html/.htm）' },
        title: { type: 'string', description: '可选成果标题' },
      },
      required: ['path'], additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' }, presented: { type: 'boolean' }, replaced: { type: 'boolean' }, refocused: { type: 'boolean' },
          artifactId: { type: 'string' }, title: { oneOf: [{ type: 'string' }, { type: 'null' }] }, entry: { type: 'string' },
          revision: { type: 'string' }, type: { type: 'string' }, adapterId: { type: 'string' }, viewerId: { type: 'string' },
          layout: { type: 'string' }, revisionChanged: { type: 'boolean' },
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
    description: '按用户引用里的 WB-… 回执核对当前成果与选区状态：过期（修订已变/不可用）或未知回执不能当作当前。',
    parameters: { type: 'object', properties: { receipt: { type: 'string', description: '用户引用里出现的 WB-… 回执，可选' } }, additionalProperties: false },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' }, artifact: { oneOf: [{ type: 'object' }, { type: 'null' }] },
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

  // 批注回应的工具通道：由隐藏提示给出 batchId，模型用工具逐条回填；不写文件、不自动重试。
  ctx.tools.register(createReplyTool({ store: replyBatches, sessionInfo }));

  ctx.systemPrompt.context({
    name: 'dsh-workbench.m2', order: 3, required: true, interpolate: false,
    text: (assembleContext) => {
      const session = assembleContext && assembleContext.session;
      const sessionId = session && (typeof session === 'string' ? session : session.id);
      if (!sessionId) return '';
      return buildM2Prompt(manager.currentArtifact(sessionId), replyBatches.get(sessionId));
    },
  });

  ctx.effect(() => {
    const disposers = [];
    const reg = (route, methods, handler) => disposers.push(ctx.connection.fetch.register({
      path: `${API}/${route}`, methods,
      ...(methods.includes('POST') ? { requestBody: 'buffered' } : {}),
      fetch: handler,
    }));
    reg('state', ['GET', 'HEAD'], stateHandler);
    reg('select', ['POST'], selectHandler);
    reg('target/inserted', ['POST'], insertedHandler);
    reg('target/clear', ['POST'], clearHandler);
    reg('open/ack', ['POST'], ackHandler);
    reg('applied', ['POST'], appliedHandler);
    reg('activate', ['POST'], activateHandler);
    reg('entry', ['POST'], entryHandler);
    reg('remove', ['POST'], removeHandler);
    reg('retry', ['POST'], retryHandler);
    reg('repair', ['POST'], repairHandler);
    reg('writeback/apply', ['POST'], applyWritebackHandler);
    reg('writeback/undo', ['POST'], undoWritebackHandler);
    reg(REPLY_BATCH_ROUTE, ['POST'], replyBatchHandler);

    // 启动只此一处：listen → 上报端口 → init。与 disposer 的 stopped 标志配合，
    // 卸载开始后不再上报成功、不再进入 init；listen 在途由 server.dispose 等待并关闭。
    let stopped = false;
    let disposePromise = null;
    const startPromise = (async () => {
      try {
        await server.listen();
        if (stopped) return;
        manager.setServerState({ ok: true, port: server.port });
      } catch (err) {
        if (stopped) return;
        manager.setServerState({ ok: false, error: err && err.message ? err.message : String(err), code: err && err.code });
      }
      // 端口失败时仍初始化存储，让 state.host 同时看到 server/storage 状态并可重试。
      if (stopped) return;
      await manager.init();
    })().catch(() => { /* 状态由 manager 的 host 错误呈现 */ });

    return async () => {
      if (disposePromise) return disposePromise;
      // 必须先置 stopped：在途启动任务在 listen/init 返回后据此停止，不再产生新监听或状态。
      stopped = true;
      disposePromise = (async () => {
        // 1) 按注册顺序摘除所有路由/注册；返回 Promise 的注册也在这里等待摘净，再关服务。
        const removals = [];
        for (const d of disposers) {
          try {
            const result = d?.();
            if (result && typeof result.then === 'function') removals.push(result);
          } catch { /* 卸载期忽略 */ }
        }
        if (removals.length) await Promise.allSettled(removals);
        // 2) 关服务：等待 close 回调并结束挂起连接；listen 在途由 server.dispose 等待落定后关闭。
        try { await server.dispose(); } catch { /* 卸载期尽力而为 */ }
        // 3) 关存储域：排空队列、关闭 domain；init 在途时由 _disposed 守卫关闭刚打开的域。
        try { await manager.dispose(); } catch { /* 卸载期尽力而为 */ }
        // 4) 等启动任务收尾（含 dispose 期间才打开的 domain 自查关闭），确保卸载后无残留监听/域。
        try { await startPromise; } catch { /* 启动失败已进入 host 错误 */ }
      })();
      return disposePromise;
    };
  }, 'dsh-workbench: m2 server lifecycle');
}
