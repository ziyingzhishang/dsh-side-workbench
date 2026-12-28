// R2b v2 Storage Domain 描述符与记录门面。业务字段校验仍复用 workbench-core/m2.js；
// zod 负责外壳形状、v1/v2 分支与写回元数据自洽，未知顶层字段 passthrough 保留。

import { z } from 'zod';
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import {
  validateSessionRecord, validateWorkbenchRecord, isValidRevisionId,
} from '../vendor/workbench-core/index.js';
import { WRITEBACK_LIMITS, isValidWritebackId } from './m6-writeback.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const HASH_RE = /^[0-9a-f]{64}$/;
const MAX_SNAPSHOT_BYTES = WRITEBACK_LIMITS.maxEntryBytes; // 4 MiB

export class DomainValidationError extends Error {
  constructor(message) { super(message); this.name = 'DomainValidationError'; this.code = 'DOMAIN_INVALID_RECORD'; }
}

function fail(msg) { throw new DomainValidationError(msg); }

export function isValidBlobRef(ref) {
  return isObj(ref) && typeof ref.sha256 === 'string' && HASH_RE.test(ref.sha256)
    && Number.isInteger(ref.size) && ref.size >= 0 && ref.size <= MAX_SNAPSHOT_BYTES;
}

/** 严格 base64（往返重编码一致），返回字节数或 -1。 */
export function strictBase64Size(text) {
  if (typeof text !== 'string') return -1;
  if (text.length === 0) return 0;
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return -1;
  const buf = Buffer.from(text, 'base64');
  if (buf.toString('base64') !== text) return -1;
  return buf.length;
}

/** 校验 workbench.writeback（与顶层 schemaVersion 分支绑定）。返回错误消息或 null。 */
export function writebackMetadataError(recordVersion, wb) {
  if (!isObj(wb)) return 'workbench 记录必须是对象';
  if (wb.writeback === undefined) return null;
  const w = wb.writeback;
  if (!isObj(w)) return 'writeback 必须是对象';
  if (w.schemaVersion !== (recordVersion === 2 ? 2 : 1)) return `writeback.schemaVersion 必须为 ${recordVersion === 2 ? 2 : 1}`;
  if (w.last === null) return null;
  if (!isObj(w.last)) return 'writeback.last 必须是对象或 null';
  const last = w.last;
  if (!isValidWritebackId(last.id)) return 'writeback.last.id 非法';
  if (typeof last.noteId !== 'string') return 'writeback.last.noteId 非法';
  if (last.status !== 'applied' && last.status !== 'undone') return 'writeback.last.status 非法';
  if (typeof last.fromRevision !== 'string' || !isValidRevisionId(last.fromRevision)) return 'writeback.last.fromRevision 非法';
  if (typeof last.toRevision !== 'string' || !isValidRevisionId(last.toRevision)) return 'writeback.last.toRevision 非法';
  if (typeof last.entryName !== 'string' || last.entryName === '') return 'writeback.last.entryName 非法';
  if (last.createdAt !== null && typeof last.createdAt !== 'string') return 'writeback.last.createdAt 非法';
  if (last.undoneAt !== null && last.undoneAt !== undefined && typeof last.undoneAt !== 'string') return 'writeback.last.undoneAt 非法';
  if (last.mode !== undefined && (!Number.isInteger(last.mode) || last.mode < 0 || last.mode > 0o777)) return 'writeback.last.mode 非法';
  const hasBefore = Object.prototype.hasOwnProperty.call(last, 'before');
  const hasBytes = Object.prototype.hasOwnProperty.call(last, 'beforeBytes');
  if (hasBefore && hasBytes) return 'writeback.last 不得同时含 before 与 beforeBytes';
  if (recordVersion === 2) {
    if (hasBytes) return 'v2 记录的 writeback.last 不得含 beforeBytes';
    if (!hasBefore || !isValidBlobRef(last.before)) return 'v2 记录的 writeback.last.before 必须是合法 CAS 引用';
  } else {
    if (hasBefore) return 'v1 记录的 writeback.last 不得含 before';
    if (!hasBytes) return 'v1 记录的 writeback.last 缺少 beforeBytes';
    const bytes = strictBase64Size(last.beforeBytes);
    if (bytes < 0) return 'writeback.last.beforeBytes 不是严格 base64';
    if (bytes > MAX_SNAPSHOT_BYTES) return 'writeback.last.beforeBytes 超过 4 MiB';
  }
  if (last.status === 'applied' && !hasBefore && !hasBytes) return 'applied 写回缺少 before 快照';
  return null;
}

export function validateSessionRecordV1V2(record) {
  if (!isObj(record)) fail('session 记录必须是对象');
  if (record.schemaVersion !== 1 && record.schemaVersion !== 2) fail('session.schemaVersion 仅支持 1/2');
  try { validateSessionRecord(record); } catch (err) { fail(`session 记录非法：${err.message}`); }
  return record;
}

export function validateWorkbenchRecordV1V2(record) {
  if (!isObj(record)) fail('workbench 记录必须是对象');
  if (record.schemaVersion !== 1 && record.schemaVersion !== 2) fail('workbench.schemaVersion 仅支持 1/2');
  try { validateWorkbenchRecord(record); } catch (err) { fail(`workbench 记录非法：${err.message}`); }
  const wbErr = writebackMetadataError(record.schemaVersion, record);
  if (wbErr) fail(wbErr);
  return record;
}

const versionLiteral = z.union([z.literal(1), z.literal(2)]);

const sessionShape = z.object({
  schemaVersion: versionLiteral,
  sessionId: z.string().min(1),
  cwd: z.string().min(1),
  currentId: z.string().nullable(),
  order: z.array(z.string()),
  artifacts: z.record(z.string(), z.unknown()),
  openSeq: z.number().int().nonnegative(),
  ackedOpenSeq: z.number().int().nonnegative(),
}).passthrough();

const workbenchShape = z.object({
  schemaVersion: versionLiteral,
  id: z.string().regex(/^wb-[0-9a-f]{4,32}$/),
  type: z.literal('html'),
  adapterId: z.literal('html-direct'),
  viewerId: z.literal('html-iframe'),
  layout: z.literal('sidebar-right'),
  path: z.string().min(1),
  entryName: z.string().min(1),
  createdAt: z.number().finite(),
  writeback: z.unknown().optional(),
}).passthrough();

export const sessionRecordSchema = sessionShape.superRefine((value, ctx) => {
  try { validateSessionRecord(value); } catch (err) { ctx.addIssue({ code: 'custom', message: err.message }); }
});

export const workbenchRecordSchema = workbenchShape.superRefine((value, ctx) => {
  try { validateWorkbenchRecord(value); } catch (err) { ctx.addIssue({ code: 'custom', message: err.message }); return; }
  const wbErr = writebackMetadataError(value.schemaVersion, value);
  if (wbErr) ctx.addIssue({ code: 'custom', message: wbErr });
});

const sessionV1Shape = sessionShape.extend({ schemaVersion: z.literal(1) });
const workbenchV1Shape = workbenchShape.extend({ schemaVersion: z.literal(1) });
export const sessionRecordV1Schema = sessionV1Shape.superRefine((value, ctx) => {
  try { validateSessionRecord(value); } catch (err) { ctx.addIssue({ code: 'custom', message: err.message }); }
});
export const workbenchRecordV1Schema = workbenchV1Shape.superRefine((value, ctx) => {
  try { validateWorkbenchRecord(value); } catch (err) { ctx.addIssue({ code: 'custom', message: err.message }); return; }
  const wbErr = writebackMetadataError(1, value);
  if (wbErr) ctx.addIssue({ code: 'custom', message: wbErr });
});

/** 未启用 R2b 时的生产默认：v1 单文件域原样保留，避免隐式 bootstrap 真实 profile。 */
export const M2_LEGACY_DOMAIN_SPEC = defineDomain({
  name: 'side_workbench',
  version: 1,
  tables: {
    sessions: domainTable(sessionRecordV1Schema),
    workbenches: domainTable(workbenchRecordV1Schema),
  },
});
export const M2_LEGACY_REPAIR_SPEC = defineDomain({
  name: 'side_workbench',
  version: 1,
  invalidRecords: 'backup-and-skip',
  tables: {
    sessions: domainTable(sessionRecordV1Schema),
    workbenches: domainTable(workbenchRecordV1Schema),
  },
});

export const M2_DOMAIN_SPEC = defineDomain({
  name: 'side_workbench',
  version: 2,
  layout: 'per-record',
  compatibleVersions: [1],
  tables: {
    sessions: domainTable(sessionRecordSchema),
    workbenches: domainTable(workbenchRecordSchema),
  },
});

/** 仅在用户显式选择“移除损坏记录并重试”时使用；保留 0700/0600 与 backup-and-skip 语义。 */
export const M2_REPAIR_SPEC = defineDomain({
  name: 'side_workbench',
  version: 2,
  layout: 'per-record',
  compatibleVersions: [1],
  invalidRecords: 'backup-and-skip',
  tables: {
    sessions: domainTable(sessionRecordSchema),
    workbenches: domainTable(workbenchRecordSchema),
  },
});
