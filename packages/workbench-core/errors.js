// workbench-core · 纯状态错误与错误码（无 DSH/DOM/fs 依赖）。

export const ERROR_CODES = Object.freeze({
  NO_ARTIFACT: 'NO_ARTIFACT',
  STALE_REVISION: 'STALE_REVISION',
  TARGET_NOT_CURRENT: 'TARGET_NOT_CURRENT',
  INVALID_SELECT: 'INVALID_SELECT',
  INVALID_RECEIPT: 'INVALID_RECEIPT',
  INVALID_ARGUMENT: 'INVALID_ARGUMENT',
});

/**
 * 状态机抛出的领域错误；Host 把 code 映射到 HTTP 状态码（400/404/409）。
 */
export class WorkbenchError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'WorkbenchError';
    this.code = code;
  }
}
