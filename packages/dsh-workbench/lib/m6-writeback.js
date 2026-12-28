// 共享案台 M6a：Host 精确写回与可撤销撤销的纯逻辑。
// 不读任意路径、不操作 manager 存储；只做 edits 白名单校验、顺序文本替换、
// 严格 UTF-8 校验、原子替换入口文件与公开凭据形状。
// 所有输入非法都抛带 code 的 TypeError，由 M2Manager 包装成 WorkbenchError。

import { randomBytes } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { openSync, writeSync, fsyncSync, closeSync, renameSync, rmSync } from 'node:fs';
import { CHANGE_LIMITS } from '../vendor/workbench-core/index.js';

// R3-5：写回上限从协议唯一来源派生，只额外保留入口文件字节上限，避免与协议层漂移。
export const WRITEBACK_LIMITS = Object.freeze({
  ...CHANGE_LIMITS,
  maxEntryBytes: 4 * 1024 * 1024,
});

/** M6 写回/撤销的 Host 错误码；叠加在 core 领域码与 M2_HOST_CODES 之上。 */
export const WRITEBACK_CODES = Object.freeze({
  INVALID_EDITS: 'WRITEBACK_INVALID_EDITS',
  BASE_STALE: 'WRITEBACK_BASE_STALE',
  UNSUPPORTED_ENCODING: 'WRITEBACK_UNSUPPORTED_ENCODING',
  BASE_SNAPSHOT_MISSING: 'WRITEBACK_BASE_SNAPSHOT_MISSING',
  NO_UNDO: 'WRITEBACK_NO_UNDO',
  CONFLICT: 'WRITEBACK_CONFLICT',
  IO: 'WRITEBACK_IO',
});

const WBK_ID_RE = /^wbk-[0-9a-f]{12,64}$/;

export function isValidWritebackId(value) {
  return typeof value === 'string' && WBK_ID_RE.test(value);
}

function wbTypeError(code, message) {
  const err = new TypeError(message);
  err.code = code;
  return err;
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * 白名单校验写回 edits：只接受 { oldText, newText }，oldText 非空且恰好出现一次。
 * 返回 { edits }；超限/形状/空 oldText 抛带 code 的 TypeError。
 */
export function normalizeWritebackEdits(raw) {
  if (!Array.isArray(raw)) throw wbTypeError(WRITEBACK_CODES.INVALID_EDITS, 'edits 必须是数组');
  if (raw.length === 0) throw wbTypeError(WRITEBACK_CODES.INVALID_EDITS, 'edits 不能为空');
  if (raw.length > WRITEBACK_LIMITS.maxEdits) throw wbTypeError(WRITEBACK_CODES.INVALID_EDITS, 'edits 超过数量上限');
  const edits = [];
  let totalChars = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const e = raw[i];
    if (!isPlainObject(e)) throw wbTypeError(WRITEBACK_CODES.INVALID_EDITS, `edits[${i}] 必须是对象`);
    if (typeof e.oldText !== 'string' || typeof e.newText !== 'string') {
      throw wbTypeError(WRITEBACK_CODES.INVALID_EDITS, `edits[${i}] 必须含字符串 oldText/newText`);
    }
    if (e.oldText.length === 0) throw wbTypeError(WRITEBACK_CODES.INVALID_EDITS, `edits[${i}] 的 oldText 不能为空`);
    if (e.oldText.length > WRITEBACK_LIMITS.maxOldChars) throw wbTypeError(WRITEBACK_CODES.INVALID_EDITS, `edits[${i}] 的 oldText 过长`);
    if (e.newText.length > WRITEBACK_LIMITS.maxNewChars) throw wbTypeError(WRITEBACK_CODES.INVALID_EDITS, `edits[${i}] 的 newText 过长`);
    totalChars += e.oldText.length + e.newText.length;
    if (totalChars > WRITEBACK_LIMITS.maxTotalChars) throw wbTypeError(WRITEBACK_CODES.INVALID_EDITS, 'edits 总字符数超过上限');
    edits.push({ oldText: e.oldText, newText: e.newText });
  }
  return { edits };
}

/**
 * 按顺序把 edits 应用到 baseText：每个 oldText 必须恰好出现一次（indexOf === lastIndexOf），
 * 找到后 slice 替换；最终结果必须与 baseText 不同，否则抛 NO_CHANGE。
 */
export function applyTextEdits(baseText, edits) {
  let text = String(baseText);
  for (let i = 0; i < edits.length; i += 1) {
    const edit = edits[i];
    const idx = text.indexOf(edit.oldText);
    if (idx === -1) throw wbTypeError(WRITEBACK_CODES.INVALID_EDITS, `edits[${i}] 的 oldText 未在内容中找到`);
    if (idx !== text.lastIndexOf(edit.oldText)) throw wbTypeError(WRITEBACK_CODES.INVALID_EDITS, `edits[${i}] 的 oldText 出现多次，不唯一`);
    text = text.slice(0, idx) + edit.newText + text.slice(idx + edit.oldText.length);
  }
  if (text === baseText) throw wbTypeError(WRITEBACK_CODES.INVALID_EDITS, '编辑后内容无变化');
  return text;
}

/** 严格 UTF-8 校验：往返重编码后必须与原文逐字节相等（BOM 自然保留）。 */
export function encodeUtf8Strict(buffer) {
  if (!Buffer.isBuffer(buffer)) throw wbTypeError(WRITEBACK_CODES.UNSUPPORTED_ENCODING, '入口内容不是 Buffer');
  const roundtrip = Buffer.from(buffer.toString('utf8'), 'utf8');
  if (!roundtrip.equals(buffer)) throw wbTypeError(WRITEBACK_CODES.UNSUPPORTED_ENCODING, '入口内容不是合法 UTF-8');
  return buffer;
}

/**
 * 同目录原子替换入口：写 `.${basename}.wb-<random>.tmp`（openSync 'wx' + write + fsync + close），
 * 再 renameSync 到目标；任何失败清理临时文件并抛原始错误。
 */
export function atomicReplaceEntry(path, bytes, mode) {
  if (typeof path !== 'string' || path === '') throw wbTypeError(WRITEBACK_CODES.IO, '目标路径非法');
  if (!Buffer.isBuffer(bytes)) throw wbTypeError(WRITEBACK_CODES.IO, '写入内容不是 Buffer');
  const dir = dirname(path);
  const tmp = join(dir, `.${basename(path)}.wb-${randomBytes(6).toString('hex')}.tmp`);
  let fd = null;
  try {
    fd = openSync(tmp, 'wx', mode === undefined ? 0o600 : mode);
    try {
      writeSync(fd, bytes, 0, bytes.length, 0);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
      fd = null;
    }
    renameSync(tmp, path);
  } catch (err) {
    if (fd !== null) { try { closeSync(fd); } catch { /* 清理失败忽略 */ } }
    try { rmSync(tmp, { force: true }); } catch { /* 清理失败忽略 */ }
    throw err;
  }
}

/**
 * 公开写回形状：入参为持久化的 workbench.writeback = { schemaVersion, last }，
 * 输出 { canUndo, last } 且只暴露评审端 normalizeWriteback 需要的字段，
 * 不暴露 mode / beforeBytes 等内部字段。
 */
export function publicWriteback(record) {
  const last = isPlainObject(record) && isPlainObject(record.last) ? record.last : null;
  if (!last || typeof last.id !== 'string' || !isValidWritebackId(last.id)) return { canUndo: false, last: null };
  return {
    canUndo: last.status === 'applied',
    last: {
      id: last.id,
      noteId: typeof last.noteId === 'string' ? last.noteId : '',
      createdAt: typeof last.createdAt === 'string' ? last.createdAt : null,
      fromRevision: typeof last.fromRevision === 'string' ? last.fromRevision : null,
      toRevision: typeof last.toRevision === 'string' ? last.toRevision : null,
      status: typeof last.status === 'string' ? last.status : '',
      undoneAt: typeof last.undoneAt === 'string' ? last.undoneAt : null,
    },
  };
}
