// 修订 rv-<摘要>：Host 在源码写稳定后生成的代次标识。
// 历史兼容：记录/快照里的修订号仍允许 rv- 后 8–64 位 hex（旧数据/旧测试使用短修订）。
// 当前写回/回执的 baseRevision 严格契约（恰好 64 位）由 protocol.js 的 isValidBaseRevision 负责。

export const REVISION_PREFIX = 'rv-';

const REVISION_RE = /^rv-[0-9a-f]{8,64}$/;

export function makeRevisionId(digestHex) {
  return REVISION_PREFIX + digestHex;
}

export function isValidRevisionId(value) {
  return typeof value === 'string' && REVISION_RE.test(value);
}
