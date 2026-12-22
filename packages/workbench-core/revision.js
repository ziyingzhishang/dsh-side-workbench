// 修订 rv-<摘要>：Host 在源码写稳定后生成的代次标识。

export const REVISION_PREFIX = 'rv-';

const REVISION_RE = /^rv-[0-9a-f]{8,64}$/;

export function makeRevisionId(digestHex) {
  return REVISION_PREFIX + digestHex;
}

export function isValidRevisionId(value) {
  return typeof value === 'string' && REVISION_RE.test(value);
}
