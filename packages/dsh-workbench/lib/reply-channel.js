// 批注回应的工具卡通道（WI-435，第 1 步）。
//
// 宿主在同一进程内按会话维护「活跃批注批次」：
//   - 客户端在批次进入输入框 / 原地更新 / 首次检测到提交时，把批次 POST 到 review/batch；
//   - 模型的隐藏提示带出 batchId 与条数 N，要求用 workbench_reply 工具逐条回填；
//   - 一批全部回填成功后客户端按 batchId 条件清除，迟到的旧批次不会清掉新批次。
// 本模块只做内存状态、参数校验与工具/路由处理；不读写任何成果或用户文件、不自动重试。
import { ERROR_CODES, REPLY_TOOL_NAME, WorkbenchError, isValidBaseRevision, parseReplyItems } from '../vendor/workbench-core/index.js';
import { defineTool, textContent } from './define-tool.js';

export const REPLY_BATCH_ROUTE = 'review/batch';

const SAFE_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_NOTE_IDS = 500;
const BATCH_KEYS = new Set(['id', 'noteIds', 'artifactId', 'baseRevision']);
const BODY_KEYS = new Set(['sessionId', 'batch', 'batchId']);

const invalid = (message) => ({ ok: false, code: ERROR_CODES.INVALID_ARGUMENT, message });

/**
 * 校验并规范化客户端同步来的批次；不合法返回 null（调用方不得改现有活跃批次）。
 * 空 baseRevision 视为未提供；其余字段严格校验，未知字段一律拒绝。
 */
export function normalizeReplyBatch(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  for (const key of Object.keys(raw)) if (!BATCH_KEYS.has(key)) return null;
  if (typeof raw.id !== 'string' || !SAFE_ID_RE.test(raw.id)) return null;
  if (!Array.isArray(raw.noteIds) || raw.noteIds.length === 0 || raw.noteIds.length > MAX_NOTE_IDS) return null;
  const noteIds = [];
  const seen = new Set();
  for (const value of raw.noteIds) {
    if (typeof value !== 'string' || !SAFE_ID_RE.test(value) || seen.has(value)) return null;
    seen.add(value);
    noteIds.push(value);
  }
  if (typeof raw.artifactId !== 'string' || !SAFE_ID_RE.test(raw.artifactId)) return null;
  const batch = { id: raw.id, noteIds, artifactId: raw.artifactId };
  if (raw.baseRevision !== undefined && raw.baseRevision !== null && raw.baseRevision !== '') {
    if (!isValidBaseRevision(raw.baseRevision)) return null;
    batch.baseRevision = raw.baseRevision;
  }
  return batch;
}

/** 每个 apply 一份的会话级批次仓库（内存，随插件卸载丢弃）。 */
export function createReplyBatchStore() {
  const active = new Map();
  return {
    get(sessionId) { return active.get(sessionId) || null; },
    set(sessionId, batch) { active.set(sessionId, batch); },
    /** 带 batchId 时只在当前活跃批次 id 匹配时清除，避免迟到的旧批次清掉新批次。 */
    clear(sessionId, batchId) {
      const current = active.get(sessionId);
      if (!current) return false;
      if (typeof batchId === 'string' && batchId && current.id !== batchId) return false;
      active.delete(sessionId);
      return true;
    },
    get size() { return active.size; },
  };
}

/**
 * 处理 POST /api/dsh-workbench/m2/review/batch 的 body：
 *   {sessionId, batch:{id,noteIds,artifactId,baseRevision?}}  设置/替换
 *   {sessionId, batch:null, batchId?}                         清除（带 batchId 时条件清除）
 * 无效请求返回 {ok:false} 且不改动现有活跃批次。
 */
export function applyReplyBatchRequest(store, body) {
  if (!store || typeof store.get !== 'function' || typeof store.set !== 'function' || typeof store.clear !== 'function') {
    throw new TypeError('applyReplyBatchRequest: 需要批次仓库');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return invalid('请求体必须是对象');
  for (const key of Object.keys(body)) if (!BODY_KEYS.has(key)) return invalid(`请求体含未知字段：${key}`);
  const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
  if (!sessionId || sessionId.length > 256) return invalid('缺少 sessionId 或 sessionId 不合法');
  if (!Object.prototype.hasOwnProperty.call(body, 'batch')) return invalid('缺少 batch');
  if (body.batch === null) {
    if (body.batchId !== undefined) {
      if (typeof body.batchId !== 'string' || !body.batchId || body.batchId.length > 128) return invalid('batchId 不合法');
    }
    store.clear(sessionId, body.batchId);
    return { ok: true };
  }
  if (body.batchId !== undefined) return invalid('设置批次时不应携带 batchId');
  const batch = normalizeReplyBatch(body.batch);
  if (!batch) return invalid('批注批次字段不合法');
  store.set(sessionId, batch);
  return { ok: true };
}

/**
 * 路由处理工厂：复用宿主现有的 parseBody / json / needSession / 状态码映射，
 * 便于在不启动 server 的情况下做行为测试。实际运行路径使用同一工厂。
 */
export function createReplyBatchRoute({ store, json, parseBody, needSession, statusFor, bodyLimit }) {
  if (typeof parseBody !== 'function' || typeof json !== 'function' || typeof needSession !== 'function') {
    throw new TypeError('createReplyBatchRoute: 需要 parseBody / json / needSession');
  }
  return async (request) => {
    const parsed = await parseBody(request, bodyLimit);
    if (parsed.error) {
      const status = typeof statusFor === 'function' ? statusFor(parsed.error.code) : 400;
      return json({ ok: false, error: parsed.error }, status);
    }
    const body = parsed.body && typeof parsed.body === 'object' ? parsed.body : {};
    if (!needSession(body)) return json({ ok: false, error: { code: ERROR_CODES.INVALID_ARGUMENT, message: '缺少 sessionId' } }, 400);
    const result = applyReplyBatchRequest(store, body);
    if (!result.ok) return json({ ok: false, error: { code: result.code, message: result.message } }, 400);
    return json({ ok: true }, 200);
  };
}

/** workbench_reply 工具：一次交回本批全部批注回应，成功后清掉宿主活跃批次。 */
export function createReplyTool({ store, sessionInfo }) {
  if (!store || typeof store.get !== 'function' || typeof store.clear !== 'function') {
    throw new TypeError('createReplyTool: 需要批次仓库');
  }
  if (typeof sessionInfo !== 'function') throw new TypeError('createReplyTool: 需要 sessionInfo');
  return defineTool({
    name: REPLY_TOOL_NAME,
    description: '把本批批注的逐条回应交回共享案台：仅当本轮用户消息就是从案台带入的批注请求（或用户明确要求重试/继续回应）时调用一次。items 必须覆盖 1..N 全部批注；有改稿建议才附 change.edits。成功后不要在正文输出 JSON 或重复参数。',
    parameters: {
      type: 'object',
      properties: {
        batchId: { type: 'string', description: '当前活跃批注批次的 ID（来自共享案台隐藏提示）' },
        items: {
          type: 'array',
          description: '逐条回应，至少 1 项；必须覆盖本批 1..N 全部批注，不得重复或遗漏',
          items: {
            type: 'object',
            properties: {
              ref: { type: 'integer', description: '批注序号（从 1 开始）' },
              reply: { type: 'string', description: '给用户的回应或修改说明' },
              change: {
                type: 'object',
                description: '可选：可应用的改稿建议；没有实际改动时省略',
                properties: {
                  edits: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        oldText: { type: 'string', description: '入口 HTML 中需精确且唯一匹配的原文' },
                        newText: { type: 'string', description: '改写后的文字' },
                      },
                      required: ['oldText', 'newText'],
                      additionalProperties: false,
                    },
                  },
                },
                required: ['edits'],
                additionalProperties: false,
              },
            },
            required: ['ref', 'reply'],
            additionalProperties: false,
          },
        },
      },
      required: ['batchId', 'items'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          batchId: { type: 'string' },
          count: { type: 'integer' },
        },
        required: ['ok', 'batchId', 'count'],
        additionalProperties: false,
      },
      render: (_args, value) => textContent(value),
    },
    async execute(args, exec) {
      const info = sessionInfo(exec) || {};
      const sessionId = info.sessionId;
      if (!sessionId) throw new WorkbenchError(ERROR_CODES.INVALID_ARGUMENT, '缺少会话上下文，无法回填批注回应。');
      const active = store.get(sessionId);
      if (!active) {
        throw new WorkbenchError(ERROR_CODES.INVALID_ARGUMENT, '当前会话没有待回应的批注批次；请等用户从案台带入批注请求后再调用 workbench_reply。');
      }
      const batchId = args && typeof args.batchId === 'string' ? args.batchId : '';
      if (batchId !== active.id) {
        throw new WorkbenchError(ERROR_CODES.INVALID_ARGUMENT, `batchId 与当前活跃批注批次不一致（当前为 ${active.id}），已拒绝回填。`);
      }
      const items = args && Array.isArray(args.items) ? args.items : [];
      if (items.length === 0) throw new WorkbenchError(ERROR_CODES.INVALID_ARGUMENT, 'items 至少要有 1 项，逐条覆盖本批全部批注。');
      for (const item of items) {
        if (!item || typeof item !== 'object' || Array.isArray(item)
          || !Number.isInteger(item.ref) || typeof item.reply !== 'string') {
          throw new WorkbenchError(ERROR_CODES.INVALID_ARGUMENT, '每个 item 需要整数 ref 与字符串 reply。');
        }
      }
      const n = active.noteIds.length;
      const refs = items.map((item) => item.ref);
      const seen = new Set(refs);
      if (items.length !== n || seen.size !== n || refs.some((ref) => ref < 1 || ref > n)) {
        throw new WorkbenchError(ERROR_CODES.INVALID_ARGUMENT, `items 必须恰好覆盖 1..${n} 全部批注，不重复、不遗漏；已拒绝回填并保留本批。`);
      }
      const parsed = parseReplyItems(JSON.stringify(args), active.id, active.noteIds, {
        baseRevision: active.baseRevision || null,
      });
      if (parsed.length !== n) {
        throw new WorkbenchError(ERROR_CODES.INVALID_ARGUMENT, `回应校验未覆盖 1..${n} 全部批注；已拒绝回填并保留本批。`);
      }
      store.clear(sessionId, active.id);
      return { ok: true, batchId: active.id, count: parsed.length };
    },
  });
}
