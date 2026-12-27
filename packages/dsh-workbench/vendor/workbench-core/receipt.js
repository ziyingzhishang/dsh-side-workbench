// 回执 WB-xxxxxxxx：一次指认/引用的相关性标识，仅用于幂等与过期判断。

export const RECEIPT_PREFIX = 'WB-';

const RECEIPT_RE = /^WB-[0-9a-f]{8}$/;

/** 用注入的 randomHex（8 位小写 hex）生成回执。 */
export function makeReceipt(randomHex) {
  return RECEIPT_PREFIX + randomHex();
}

export function isValidReceipt(value) {
  return typeof value === 'string' && RECEIPT_RE.test(value);
}
