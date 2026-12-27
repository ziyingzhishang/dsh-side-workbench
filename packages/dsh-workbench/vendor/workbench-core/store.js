// 单会话纯状态机：artifact / target / openSeq / seq / timing 的全部不变量。
// 不 import 任何 node 内置模块或 DSH 依赖；随机数与时钟由 Host 注入以便测试。

import { makeReceipt, isValidReceipt } from './receipt.js';
import { buildCitation, cleanText, LIMITS } from './citation.js';
import { WorkbenchError, ERROR_CODES } from './errors.js';

const DEFAULT_RANDOM_HEX = () => {
  let s = '';
  for (let i = 0; i < 8; i++) s += Math.floor(Math.random() * 16).toString(16);
  return s;
};
const DEFAULT_NOW = () => Date.now();

/**
 * @param {string} sessionId
 * @param {{ randomHex?: () => string, now?: () => number }} options
 */
export function createSessionStore(sessionId, options = {}) {
  const randomHex = options.randomHex || DEFAULT_RANDOM_HEX;
  const now = options.now || DEFAULT_NOW;

  // 内部字段：cap 与 path 仅 Host 可读（getCap/getArtifactPath），不进 snapshot。
  let artifact = null; // { id, title, entryName, revision, presentSeq, revisionChangedAt, cap, path }
  let target = null;   // { receipt, kind, selector, tag, label, excerpt, revision, createdAt, insertedAt, stale }
  let seq = 0;
  let openSeq = 0;
  let ackedOpenSeq = 0;
  let status = 'idle';
  let error = null;
  let timing = { firstSignalAt: null, stableAt: null, appliedAt: null, lastLatencyMs: null };

  const bump = () => { seq += 1; };

  const publicArtifact = () => {
    if (!artifact) return null;
    return {
      id: artifact.id,
      title: artifact.title,
      entryName: artifact.entryName,
      revision: artifact.revision,
      presentSeq: artifact.presentSeq,
      revisionChangedAt: artifact.revisionChangedAt,
    };
  };

  const publicTarget = () => {
    if (!target) return null;
    return {
      receipt: target.receipt,
      kind: target.kind,
      selector: target.selector,
      tag: target.tag,
      label: target.label,
      excerpt: target.excerpt,
      revision: target.revision,
      createdAt: target.createdAt,
      insertedAt: target.insertedAt,
      stale: target.stale,
    };
  };

  return {
    getSessionId: () => sessionId,
    hasArtifact: () => artifact !== null,

    /** UI 状态 JSON：不暴露 cap / 绝对路径。 */
    snapshot() {
      return {
        sessionId,
        seq,
        artifact: publicArtifact(),
        target: publicTarget(),
        status,
        error,
        openSeq,
        ackedOpenSeq,
        timing: { ...timing },
      };
    },

    // —— 以下为 Host 专用内部访问器，snapshot 永不包含 ——
    getCap: () => (artifact ? artifact.cap : null),
    getArtifactPath: () => (artifact ? artifact.path : null),
    getArtifact: () => publicArtifact(),
    getTarget: () => publicTarget(),
    getCurrentRevision: () => (artifact ? artifact.revision : null),

    /**
     * 呈报成果。
     * - 同路径：幂等，保留当前修订与 cap，仅重聚焦（openSeq++）。
     * - 换路径：替换成果、吊销旧 cap、取消旧 target、重置 timing。
     */
    present({ id, title, entryName, revision, cap, path }) {
      if (artifact && artifact.path === path) {
        if (title !== undefined) artifact.title = title;
        if (entryName !== undefined) artifact.entryName = entryName;
        openSeq += 1;
        bump();
        return { replaced: false, refocused: true };
      }
      const replaced = artifact !== null;
      artifact = {
        id,
        title,
        entryName,
        revision,
        presentSeq: replaced ? artifact.presentSeq + 1 : 1,
        revisionChangedAt: now(),
        cap,
        path,
      };
      target = null;
      timing = { firstSignalAt: null, stableAt: null, appliedAt: null, lastLatencyMs: null };
      status = 'ready';
      error = null;
      openSeq += 1;
      bump();
      return { replaced, refocused: false };
    },

    /** 写入稳定后推送新修订；内容变化才生效，并使旧 target 过期。 */
    setRevision(newRevision) {
      if (!artifact) return { changed: false };
      if (newRevision === artifact.revision) {
        // digest 未变：不前进修订，但必须结束 updating（否则内容未变/仅元数据事件会把
        // status 永久卡在 updating），并清掉上一轮非阻断 error。
        if (status === 'updating') { status = 'ready'; error = null; bump(); }
        return { changed: false };
      }
      artifact.revision = newRevision;
      artifact.revisionChangedAt = now();
      if (target && !target.stale) target.stale = true;
      status = 'ready';
      error = null;
      bump();
      return { changed: true };
    },

    setStatus(next) { if (status !== next) { status = next; bump(); } },

    /** 非阻断错误：不改变修订与画面。 */
    setError(message) {
      const msg = message == null ? null : String(message);
      if (error !== msg || status !== 'error') { error = msg; status = 'error'; bump(); }
    },
    clearError() {
      if (error !== null || status === 'error') { error = null; status = artifact ? 'ready' : 'idle'; bump(); }
    },

    /** 指认：校验修订一致 + 形状，生成回执与引用文本。 */
    select({ revision, kind, selector, tag, label, excerpt }) {
      if (!artifact) throw new WorkbenchError(ERROR_CODES.NO_ARTIFACT, '当前会话没有已呈报的成果');
      if (revision !== artifact.revision) throw new WorkbenchError(ERROR_CODES.STALE_REVISION, '修订已过期，请重新指认');
      if (kind !== 'element' && kind !== 'text') throw new WorkbenchError(ERROR_CODES.INVALID_SELECT, 'kind 必须是 element 或 text');
      const sel = cleanText(selector, LIMITS.selector);
      if (!sel) throw new WorkbenchError(ERROR_CODES.INVALID_SELECT, 'selector 不能为空');
      const exc = kind === 'text' ? cleanText(excerpt, LIMITS.excerpt) : '';
      if (kind === 'text' && !exc) throw new WorkbenchError(ERROR_CODES.INVALID_SELECT, 'text 选区必须携带 excerpt');
      target = {
        receipt: makeReceipt(randomHex),
        kind,
        selector: sel,
        tag: tag == null ? null : cleanText(tag, LIMITS.tag),
        label: label == null ? null : cleanText(label, LIMITS.label),
        excerpt: exc || null,
        revision,
        createdAt: now(),
        insertedAt: null,
        stale: false,
      };
      bump();
      return { target: publicTarget(), citation: buildCitation(target, publicArtifact()) };
    },

    /** 引用已进入输入框：只接受与当前 target 一致且未过期的回执。 */
    markInserted(receipt) {
      if (!isValidReceipt(receipt)) throw new WorkbenchError(ERROR_CODES.INVALID_RECEIPT, '回执格式不正确');
      if (!target || target.receipt !== receipt || target.stale) {
        throw new WorkbenchError(ERROR_CODES.TARGET_NOT_CURRENT, '回执不是当前选区或已过期');
      }
      target.insertedAt = now();
      bump();
      return { target: publicTarget() };
    },

    /** 清空选区；带 receipt 时做幂等校验。 */
    clearTarget(receipt) {
      if (receipt != null) {
        if (!target || target.receipt !== receipt) {
          throw new WorkbenchError(ERROR_CODES.TARGET_NOT_CURRENT, '回执不是当前选区');
        }
      }
      if (target !== null) { target = null; bump(); }
      return {};
    },

    /** 客户端已按 openSeq 聚焦，回报 ack。 */
    ackOpen(seqValue) {
      const n = Number(seqValue);
      if (Number.isFinite(n) && n >= 0 && n <= openSeq && n > ackedOpenSeq) {
        ackedOpenSeq = n;
        bump();
      }
      return { ackedOpenSeq };
    },

    // —— 更新时延时序（Host 观察文件事件后回填）——
    markFirstSignal() {
      // 上一轮已 applied：新信号开启新一轮，重置全部时序（上一轮保留到此刻才被覆盖）。
      if (timing.appliedAt !== null) {
        timing = { firstSignalAt: null, stableAt: null, appliedAt: null, lastLatencyMs: null };
      }
      if (timing.firstSignalAt === null) timing.firstSignalAt = now();
      if (artifact && status !== 'updating') status = 'updating';
      bump();
    },
    markStable() { timing.stableAt = now(); bump(); },
    markApplied() {
      if (timing.appliedAt !== null) return; // 幂等：本轮已 applied，忽略重复回报
      timing.appliedAt = now();
      if (timing.firstSignalAt !== null) {
        timing.lastLatencyMs = timing.appliedAt - timing.firstSignalAt;
      }
      if (artifact) status = 'ready';
      bump();
    },
  };
}
