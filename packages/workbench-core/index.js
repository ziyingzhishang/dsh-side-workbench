// workbench-core 公共 API：纯状态，无 DSH/DOM/fs 依赖。

export { ERROR_CODES, WorkbenchError } from './errors.js';
export { RECEIPT_PREFIX, makeReceipt, isValidReceipt } from './receipt.js';
export { REVISION_PREFIX, makeRevisionId, isValidRevisionId } from './revision.js';
export { LIMITS, cleanText, buildCitation } from './citation.js';
export { buildSystemPromptText } from './prompt.js';
export { createSessionStore } from './store.js';
export * from './protocol.js';
export * from './m2.js';
