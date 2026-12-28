// @local/workbench-core 的随包快照（vendor 副本）。
// 为了让 `npm pack` 出的 tarball 在干净目录解包后无需 registry 即可导入，
// 这里复制了一份 workbench-core 纯状态核心源码；发布前请与
// packages/workbench-core 保持同步（该目录是权威来源）。
// workbench-core 公共 API：纯状态，无 DSH/DOM/fs 依赖。

export { ERROR_CODES, WorkbenchError } from './errors.js';
export { RECEIPT_PREFIX, makeReceipt, isValidReceipt } from './receipt.js';
export { REVISION_PREFIX, makeRevisionId, isValidRevisionId } from './revision.js';
export { LIMITS, cleanText, buildCitation } from './citation.js';
export { buildSystemPromptText } from './prompt.js';
export { createSessionStore } from './store.js';
export * from './protocol.js';
export * from './m2.js';
