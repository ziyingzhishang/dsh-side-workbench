// R2b 写回/撤销 intent（journal）纯逻辑。单文件 0600 耐久写；同一时刻只允许一个未决 intent。
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  writeJsonDurableSync, unlinkDurableSync, ensureDirSync, isInside,
} from './r2b-internal.js';
import { isValidBlobRef } from './r2b-domain.js';

export const INTENT_CODES = Object.freeze({
  RECOVERY_PENDING: 'WRITEBACK_RECOVERY_PENDING',
  NEEDS_REPAIR: 'WRITEBACK_NEEDS_REPAIR',
  INVALID: 'WRITEBACK_INTENT_INVALID',
});
const OP_RE = /^wbk-[0-9a-f]{24}$/;
const STATES = new Set(['prepared', 'replaced', 'metadata']);

export function newOpId() { return 'wbk-' + randomBytes(12).toString('hex'); }

export function isIntentFile(name) { return OP_RE.test(name.replace(/\.json$/, '')) && name.endsWith('.json'); }

export function validateIntent(intent) {
  if (!intent || typeof intent !== 'object' || Array.isArray(intent)) return 'intent 必须是对象';
  if (intent.schemaVersion !== 1) return 'intent.schemaVersion 必须为 1';
  if (intent.kind !== 'writeback' && intent.kind !== 'undo') return 'intent.kind 非法';
  if (typeof intent.opId !== 'string' || !OP_RE.test(intent.opId)) return 'intent.opId 非法';
  if (typeof intent.artifactId !== 'string' || intent.artifactId === '') return 'intent.artifactId 非法';
  if (typeof intent.sessionId !== 'string' || intent.sessionId === '') return 'intent.sessionId 非法';
  if (typeof intent.entryName !== 'string' || intent.entryName === '') return 'intent.entryName 非法';
  for (const k of ['baseRevision', 'fromRevision', 'toRevision']) {
    if (typeof intent[k] !== 'string' || !/^rv-[0-9a-f]{8,64}$/.test(intent[k])) return `intent.${k} 非法`;
  }
  if (!isValidBlobRef(intent.before)) return 'intent.before 非法';
  if (!isValidBlobRef(intent.expectedAfter)) return 'intent.expectedAfter 非法';
  if (!Number.isInteger(intent.mode) || intent.mode < 0 || intent.mode > 0o777) return 'intent.mode 非法';
  if (typeof intent.createdAt !== 'string') return 'intent.createdAt 非法';
  if (!STATES.has(intent.state)) return 'intent.state 非法';
  return null;
}

export function intentPath(journalDir, opId) {
  const p = join(journalDir, opId + '.json');
  if (!isInside(journalDir, p)) throw new Error('intent 路径越界');
  return p;
}

export function writeIntent(journalDir, intent) {
  const err = validateIntent(intent);
  if (err) { const e = new Error(err); e.code = INTENT_CODES.INVALID; throw e; }
  ensureDirSync(journalDir, 0o700);
  writeJsonDurableSync(intentPath(journalDir, intent.opId), intent, { mode: 0o600 });
  return intent;
}

export function removeIntent(journalDir, opId) {
  try { unlinkDurableSync(intentPath(journalDir, opId)); } catch (e) { if (!e || e.code !== 'ENOENT') throw e; }
}

/** 返回所有未决 intent（含无效/损坏），按文件名排序。 */
export function listPendingIntents(journalDir) {
  let names;
  try { names = readdirSync(journalDir); } catch (e) {
    if (e && e.code === 'ENOENT') return { items: [], count: 0 };
    throw e;
  }
  const items = [];
  for (const name of names.sort()) {
    if (!isIntentFile(name)) continue;
    const file = join(journalDir, name);
    try {
      const intent = JSON.parse(readFileSync(file, 'utf8'));
      const err = validateIntent(intent);
      items.push({ file, intent, valid: !err, error: err || null });
    } catch (e) {
      items.push({ file, intent: null, valid: false, error: 'intent 损坏或不可读' });
    }
  }
  return { items, count: items.length };
}

/** 选择要处理的唯一 intent；多于一个时全部保留并返回 {ok:false, reason:'multiple'}。 */
export function selectPending(journalDir) {
  const pending = listPendingIntents(journalDir);
  if (pending.count === 0) return { ok: true, item: null, count: 0 };
  if (pending.count > 1) return { ok: false, reason: 'multiple', count: pending.count, items: pending.items };
  const item = pending.items[0];
  if (!item.valid) return { ok: false, reason: 'invalid', count: 1, items: pending.items };
  return { ok: true, item, count: 1 };
}
