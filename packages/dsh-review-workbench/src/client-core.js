/* DSH 生产插件客户端：输入区 dock + 右栏审阅页 + 跨帧桥 + 主窗 DOM 回执同步。 */
const REVIEW_CHANNEL = 'dsh-review-bridge';
const REVIEW_TAB_KIND = 'dsh-review-workbench-review';
const REVIEW_TAB_ID = 'dsh-review-workbench:review';
const REVIEW_DOCK_ID = 'dsh-review-workbench:input-dock';
const reviewCache = new Map();
const activeFrames = new Map();
const reviewListeners = new Set();
const reviewBatchTimers = new Map();
let reviewVersion = 0;
let chatObserver = null;
let domSyncTimer = 0;
let observerRetry = 0;
let pluginContext = null;

function normalizeReviewSessionId(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : 'default';
}
function reviewKey(sessionId, artifactId) { return sessionId + '\u0000' + artifactId; }
function reviewNotify() {
  reviewVersion += 1;
  for (const listener of [...reviewListeners]) {
    try { listener(); } catch (error) { console.error('[dsh-review-workbench] listener failed', error); }
  }
}
function useReviewVersion() {
  const [, setTick] = React.useReducer((value) => value + 1, 0);
  React.useEffect(() => {
    const listener = () => setTick((value) => value + 1);
    reviewListeners.add(listener);
    return () => { reviewListeners.delete(listener); };
  }, []);
  return reviewVersion;
}
function cloneReviewValue(value) { return JSON.parse(JSON.stringify(value)); }
const reviewActionsBySession = new Map();
function rememberReviewActions(sessionId, actions) {
  const sid = normalizeReviewSessionId(sessionId);
  if (sid && actions && typeof actions.setDraft === 'function' && typeof actions.submit === 'function') {
    reviewActionsBySession.set(sid, actions);
  }
}
function getReviewActions(sessionId) {
  return reviewActionsBySession.get(normalizeReviewSessionId(sessionId)) || null;
}
function getReviewSnapshot(sessionId, artifactId) {
  if (!artifactId) return null;
  return reviewCache.get(reviewKey(sessionId, artifactId)) || null;
}
function reviewUrlFor(artifactUrl) {
  if (typeof artifactUrl !== 'string' || !artifactUrl) return null;
  try {
    const url = new URL(artifactUrl);
    if (!url.pathname.includes('/__wb_shell__/shell.html')) return null;
    url.pathname = url.pathname.replace('/__wb_shell__/shell.html', '/__wb_shell__/review.html');
    return url.toString();
  } catch { return null; }
}
function artifactContentUrlFor(artifactUrl, artifact) {
  if (typeof artifactUrl !== 'string' || !artifactUrl || !artifact || typeof artifact.entryName !== 'string') return null;
  try {
    const url = new URL(artifactUrl);
    if (!url.pathname.endsWith('/__wb_shell__/shell.html')) return null;
    const parts = artifact.entryName.split('/');
    if (!parts.length || parts.some((part) => !part || part === '.' || part === '..')) return null;
    const safe = parts.map((part) => encodeURIComponent(part)).join('/');
    return new URL('../' + safe + '?wb-shell=1', url).toString();
  } catch { return null; }
}
function reviewVersionLabel(artifact) {
  if (!artifact) return '';
  const title = artifact.title || artifact.entryName || artifact.id || '当前成果';
  const revision = typeof artifact.revision === 'string' ? artifact.revision.replace(/^rv-/, '').slice(0, 8) : '';
  return revision ? title + ' · ' + revision : title;
}
function acceptReviewSnapshot(sessionId, artifactId, raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.notes) || !Array.isArray(raw.batches)) return;
  const snapshot = cloneReviewValue(raw);
  // 父窗在写回成功后是 changeStatus/appliedRevision/writeback 的权威来源；旧 iframe 的
  // 状态回传不能把已应用状态覆盖回 ready（防旧修订覆盖竞态）。
  const existing = reviewCache.get(reviewKey(sessionId, artifactId));
  if (existing && Array.isArray(existing.notes)) {
    const prevById = new Map(existing.notes.filter((n) => n && n.id).map((n) => [n.id, n]));
    snapshot.notes = snapshot.notes.map((incoming) => {
      if (!incoming || typeof incoming !== 'object') return incoming;
      const prev = prevById.get(incoming.id);
      if (prev && prev.changeStatus === 'applied' && prev.appliedRevision && incoming.changeStatus !== 'applied') {
        return {
          ...incoming,
          change: prev.change,
          changeStatus: prev.changeStatus,
          changeMessage: prev.changeMessage,
          appliedRevision: prev.appliedRevision,
          appliedAt: prev.appliedAt,
          writebackId: prev.writebackId,
        };
      }
      return incoming;
    });
    if (existing.writeback && existing.writeback.last && existing.writeback.last.id
      && (!snapshot.writeback || !snapshot.writeback.last || !snapshot.writeback.last.id)) {
      snapshot.writeback = existing.writeback;
    }
  }
  snapshot.sessionId = sessionId;
  snapshot.artifactId = artifactId;
  reviewCache.set(reviewKey(sessionId, artifactId), snapshot);
  reviewNotify();
}
function postReviewSync(sessionId, artifactId, payload) {
  const entry = activeFrames.get(sessionId);
  if (!entry || entry.artifactId !== artifactId) return;
  const frame = entry.getFrame();
  if (!frame || !frame.contentWindow) return;
  try {
    frame.contentWindow.postMessage({ channel: REVIEW_CHANNEL, type: 'sync', sessionId, artifactId, payload }, entry.origin);
  } catch (error) { console.error('[dsh-review-workbench] sync post failed', error); }
}
function clearReviewBatchTimer(batchId) {
  const timer = reviewBatchTimers.get(batchId);
  if (timer) { clearTimeout(timer); reviewBatchTimers.delete(batchId); }
}
function scheduleReviewSubmitTimeout(sessionId, artifactId, batchId) {
  clearReviewBatchTimer(batchId);
  const timer = setTimeout(() => {
    reviewBatchTimers.delete(batchId);
    const snapshot = getReviewSnapshot(sessionId, artifactId);
    const batch = snapshot && snapshot.batches.find((item) => item.id === batchId);
    if (!batch || batch.status !== 'sending') return;
    batch.status = 'error';
    batch.error = '未在聊天记录里观察到本批用户消息；草稿可能没有被宿主接受';
    for (const note of snapshot.notes) {
      if (batch.noteIds.includes(note.id) && note.status === 'sending') note.status = 'draft';
    }
    reviewNotify();
    postReviewSync(sessionId, artifactId, {
      batch: { id: batchId, status: 'error', error: batch.error },
      notes: batch.noteIds.map((noteId) => ({ noteId, status: 'draft' })),
    });
  }, 8000);
  reviewBatchTimers.set(batchId, timer);
}
function markReviewSubmitFailed(sessionId, artifactId, batchId, error) {
  clearReviewBatchTimer(batchId);
  const snapshot = getReviewSnapshot(sessionId, artifactId);
  const batch = snapshot && snapshot.batches.find((item) => item.id === batchId);
  if (!batch) return;
  batch.status = 'error';
  batch.error = String(error || '提交未完成');
  for (const note of snapshot.notes) {
    if (batch.noteIds.includes(note.id) && ['sending', 'sent'].includes(note.status)) note.status = 'draft';
  }
  reviewNotify();
}

async function reviewWritebackPost(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok || !data || data.ok !== true) {
    const error = data && data.error ? data.error : null;
    const code = error && error.code ? error.code : '';
    const message = error && error.message ? error.message : ('写回失败（HTTP ' + response.status + '）');
    return { ok: false, error: message, errorCode: code };
  }
  return { ok: true, data };
}

function reviewM2Refresh() {
  if (typeof window !== 'undefined') {
    try { window.dispatchEvent(new CustomEvent('dsh-review-workbench:refresh-m2')); } catch { /* ignore */ }
  }
}

async function handleReviewWritebackApply(data, source, origin, current) {
  const requestId = typeof data.requestId === 'string' ? data.requestId : '';
  const noteId = typeof data.noteId === 'string' ? data.noteId : '';
  const reply = (payload) => {
    try { source.postMessage({ channel: REVIEW_CHANNEL, type: 'writeback-result', requestId, ...payload }, origin); }
    catch (error) { console.error('[dsh-review-workbench] writeback-result post failed', error); }
  };
  if (!requestId || !noteId) { reply({ operation: 'apply', ok: false, noteId, error: '写回请求内容不完整' }); return; }
  const snapshot = getReviewSnapshot(current.sessionId, current.artifactId);
  const note = snapshot && snapshot.notes.find((item) => item.id === noteId);
  if (!snapshot || !note || !note.change || !Array.isArray(note.change.edits) || !note.change.edits.length) {
    reply({ operation: 'apply', ok: false, noteId, error: '该批注没有可应用的改稿建议，请重新载入' }); return;
  }
  const baseRevision = note.change.baseRevision;
  const edits = note.change.edits;
  try {
    const result = await reviewWritebackPost('/api/dsh-workbench/m2/writeback/apply', {
      sessionId: current.sessionId, artifactId: current.artifactId, noteId, baseRevision, edits,
    });
    if (!result.ok) {
      const code = result.errorCode || '';
      const changeStatus = (code === 'WRITEBACK_BASE_STALE' || code === 'WRITEBACK_CONFLICT') ? 'conflict' : 'error';
      note.changeStatus = changeStatus;
      note.changeMessage = result.error;
      reviewNotify();
      const patch = { noteId, changeStatus, changeMessage: note.changeMessage };
      reply({ operation: 'apply', ok: false, noteId, error: result.error, errorCode: result.errorCode });
      postReviewSync(current.sessionId, current.artifactId, { notes: [patch], writeback: snapshot.writeback });
      return;
    }
    const revision = result.data && result.data.revision;
    const writeback = result.data && result.data.writeback;
    note.changeStatus = 'applied';
    if (typeof revision === 'string') note.appliedRevision = revision;
    note.appliedAt = new Date().toISOString();
    note.writebackId = writeback && writeback.last ? writeback.last.id : null;
    note.changeMessage = '已写回入口 HTML。';
    if (writeback && typeof writeback === 'object') snapshot.writeback = writeback;
    reviewNotify();
    const patch = {
      changeStatus: note.changeStatus,
      changeMessage: note.changeMessage,
      appliedRevision: note.appliedRevision,
      appliedAt: note.appliedAt,
      writebackId: note.writebackId,
    };
    reply({ operation: 'apply', ok: true, noteId, writeback, patch });
    postReviewSync(current.sessionId, current.artifactId, { notes: [{ noteId, ...patch }], writeback: snapshot.writeback });
    reviewM2Refresh();
  } catch (error) {
    const reason = String(error && error.message || error || '写回网络异常');
    reply({ operation: 'apply', ok: false, noteId, error: reason, errorCode: '' });
  }
}

async function handleReviewWritebackUndo(data, source, origin, current) {
  const requestId = typeof data.requestId === 'string' ? data.requestId : '';
  const writebackId = typeof data.writebackId === 'string' ? data.writebackId : '';
  const reply = (payload) => {
    try { source.postMessage({ channel: REVIEW_CHANNEL, type: 'writeback-result', requestId, ...payload }, origin); }
    catch (error) { console.error('[dsh-review-workbench] writeback-result post failed', error); }
  };
  if (!requestId || !writebackId) { reply({ operation: 'undo', ok: false, writebackId, error: '撤销请求内容不完整' }); return; }
  const snapshot = getReviewSnapshot(current.sessionId, current.artifactId);
  const wb = snapshot && snapshot.writeback;
  if (!wb || !wb.last || wb.last.id !== writebackId) {
    reply({ operation: 'undo', ok: false, writebackId, error: '没有可撤销的写回，可能已过期' }); return;
  }
  try {
    const result = await reviewWritebackPost('/api/dsh-workbench/m2/writeback/undo', {
      sessionId: current.sessionId, artifactId: current.artifactId, writebackId,
    });
    if (!result.ok) {
      reply({ operation: 'undo', ok: false, writebackId, error: result.error, errorCode: result.errorCode });
      return;
    }
    const writeback = result.data && result.data.writeback;
    const noteId = wb.last.noteId;
    const note = snapshot.notes.find((item) => item.id === noteId);
    if (note) {
      note.changeStatus = 'ready';
      note.changeMessage = '已撤销上次写回，可重新应用。';
      note.appliedRevision = null;
      note.appliedAt = null;
      note.writebackId = null;
    }
    if (writeback && typeof writeback === 'object') snapshot.writeback = writeback;
    reviewNotify();
    const patch = note ? {
      noteId,
      changeStatus: 'ready',
      changeMessage: note.changeMessage,
      appliedRevision: null,
      appliedAt: null,
      writebackId: null,
    } : null;
    reply({ operation: 'undo', ok: true, writebackId, writeback, patch });
    if (patch) postReviewSync(current.sessionId, current.artifactId, { notes: [patch], writeback: snapshot.writeback });
    reviewM2Refresh();
  } catch (error) {
    const reason = String(error && error.message || error || '撤销网络异常');
    reply({ operation: 'undo', ok: false, writebackId, error: reason, errorCode: '' });
  }
}

function isVisibleReviewNode(element) {
  if (!element || !element.isConnected) return false;
  if (element.getClientRects && element.getClientRects().length) return true;
  return element.offsetWidth > 0 || element.offsetHeight > 0;
}
function reviewChatFlowNodes() {
  if (typeof document === 'undefined') return [];
  return [...document.querySelectorAll('[data-chat-flow-kind]')].filter(isVisibleReviewNode);
}
function isReviewAssistantFlow(node) {
  const kind = node.getAttribute('data-chat-flow-kind') || '';
  return kind.startsWith('assistant') || kind === 'reply' || kind === 'assistant-message';
}
function cleanReviewErrorText(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 180);
}
function reviewTurnError(nodes, userIndex) {
  for (let i = userIndex + 1; i < nodes.length; i += 1) {
    const node = nodes[i];
    const kind = node.getAttribute('data-chat-flow-kind') || '';
    if (kind === 'user') break;
    if (kind === 'turn-error') return cleanReviewErrorText(node.innerText);
  }
  return '';
}
function reviewAssistantReply(nodes, userIndex, batch) {
  const found = new Map();
  for (let i = userIndex + 1; i < nodes.length; i += 1) {
    const node = nodes[i];
    const kind = node.getAttribute('data-chat-flow-kind') || '';
    if (kind === 'user') break;
    if (!isReviewAssistantFlow(node) && kind !== 'turn-error') continue;
    const parsed = parseReplyItems(node.innerText, batch.id, batch.noteIds);
    for (const item of parsed) found.set(item.noteId, item);
  }
  return found;
}
function syncReviewFrameFromDom(entry) {
  const sessionId = entry.sessionId;
  const artifactId = entry.artifactId;
  const snapshot = getReviewSnapshot(sessionId, artifactId);
  if (!snapshot || !snapshot.batches.length) return;
  const latest = snapshot.batches[snapshot.batches.length - 1];
  if (!['sending', 'submitted', 'error-ai'].includes(latest.status)) return;
  const nodes = reviewChatFlowNodes();
  if (!nodes.length) return;
  const userIndex = nodes.findIndex((node) => {
    const kind = node.getAttribute('data-chat-flow-kind');
    return kind === 'user' && containsBatchMarker(node.innerText, latest.id);
  });
  if (latest.status === 'sending' && userIndex !== -1) {
    clearReviewBatchTimer(latest.id);
    latest.status = 'submitted';
    latest.submittedAt = new Date().toISOString();
    const patches = [];
    for (const note of snapshot.notes) {
      if (latest.noteIds.includes(note.id) && note.status === 'sending') {
        note.status = 'sent';
        patches.push({ noteId: note.id, status: 'sent' });
      }
    }
    reviewNotify();
    postReviewSync(sessionId, artifactId, {
      batch: { id: latest.id, status: 'submitted', submittedAt: latest.submittedAt },
      notes: patches,
    });
    return;
  }
  if (latest.status === 'sending' || userIndex === -1) return;
  const found = reviewAssistantReply(nodes, userIndex, latest);
  if (found.size) {
    const patches = [];
    for (const item of found.values()) {
      const note = snapshot.notes.find((entryNote) => entryNote.id === item.noteId);
      if (!note || !latest.noteIds.includes(note.id)) continue;
      const nextStatus = note.status === 'resolved' ? 'resolved' : 'waiting';
      note.reply = item.reply || 'AI 已回应这条批注，但没有附带文字说明。';
      note.status = nextStatus;
      note.replyReceivedAt = new Date().toISOString();
      const patch = { noteId: note.id, status: 'waiting', reply: note.reply, replyReceivedAt: note.replyReceivedAt };
      if (item.change) {
        note.change = item.change;
        note.changeStatus = 'ready';
        note.changeMessage = '';
        note.appliedRevision = null;
        note.appliedAt = null;
        note.writebackId = null;
        patch.change = note.change;
        patch.changeStatus = 'ready';
        patch.changeMessage = '';
        patch.appliedRevision = null;
        patch.appliedAt = null;
        patch.writebackId = null;
      } else if (!note.change) {
        note.changeStatus = 'none';
        patch.changeStatus = 'none';
      }
      patches.push(patch);
    }
    latest.replyCount = found.size;
    const allReplied = latest.noteIds.every((noteId) => {
      const note = snapshot.notes.find((entryNote) => entryNote.id === noteId);
      return note && ['waiting', 'resolved'].includes(note.status);
    });
    if (allReplied) {
      latest.status = 'replied';
      latest.repliedAt = new Date().toISOString();
      latest.error = '';
    }
    reviewNotify();
    postReviewSync(sessionId, artifactId, {
      batch: {
        id: latest.id, status: latest.status, replyCount: latest.replyCount,
        repliedAt: latest.repliedAt || null, error: latest.error || '',
      },
      notes: patches,
    });
    return;
  }
  if (latest.status === 'submitted') {
    const turnError = reviewTurnError(nodes, userIndex);
    if (turnError) {
      latest.status = 'error-ai';
      latest.error = 'AI 本轮未回复：' + turnError;
      reviewNotify();
      postReviewSync(sessionId, artifactId, {
        batch: { id: latest.id, status: 'error-ai', error: latest.error },
      });
    }
  }
}
function syncAllReviewSessions() {
  for (const entry of activeFrames.values()) {
    try { syncReviewFrameFromDom(entry); } catch (error) { console.error('[dsh-review-workbench] DOM sync failed', error); }
  }
}
function scheduleReviewDomSync(delay) {
  if (typeof window === 'undefined') return;
  if (domSyncTimer) clearTimeout(domSyncTimer);
  domSyncTimer = setTimeout(() => { domSyncTimer = 0; syncAllReviewSessions(); }, typeof delay === 'number' ? delay : 160);
}
function ensureReviewChatObserver() {
  if (typeof document === 'undefined' || chatObserver) return;
  if (!document.body) {
    if (observerRetry < 40) { observerRetry += 1; setTimeout(ensureReviewChatObserver, 250); }
    return;
  }
  chatObserver = new MutationObserver(() => scheduleReviewDomSync());
  chatObserver.observe(document.body, { subtree: true, childList: true, characterData: true });
  scheduleReviewDomSync(60);
}

/* DSH 的通用插槽只给 sessionId/inputActions，不直接给“当前成果”。成果与同源 URL
   由 dsh-workbench Host 的会话状态提供；这里按会话轻量轮询并在切换/新修订时更新，
   让评审页和输入区 dock 始终对着当前成果，而不是假设插槽 magically 传入 artifact。 */
function useReviewM2State(sessionId) {
  const [m2, setM2] = React.useState(null);
  React.useEffect(() => {
    if (!sessionId) return undefined;
    let alive = true;
    let timer = 0;
    let latestKey = '';
    const load = async () => {
      try {
        const response = await fetch('/api/dsh-workbench/m2/state?session=' + encodeURIComponent(sessionId), { cache: 'no-store' });
        if (!response.ok) return;
        const data = await response.json();
        const state = data && data.ok && data.state ? data.state : null;
        if (!state) return;
        const artifact = state.artifact || null;
        const wb = state.writeback || null;
        const wbKey = wb && wb.last ? [wb.last.id, wb.last.status, wb.canUndo].join('\u0000') : '';
        const key = [artifact && artifact.id, artifact && artifact.revision, state.artifactUrl || '', state.currentId || '', wbKey].join('\u0000');
        if (!alive || key === latestKey) return;
        latestKey = key;
        setM2({ artifact, artifactUrl: typeof state.artifactUrl === 'string' ? state.artifactUrl : null, writeback: wb });
      } catch { /* 下一轮再试；无成果时保持空态 */ }
    };
    void load();
    timer = setInterval(load, 700);
    const onFocus = () => { void load(); };
    const onRefresh = () => { void load(); };
    window.addEventListener('focus', onFocus);
    window.addEventListener('dsh-review-workbench:refresh-m2', onRefresh);
    return () => {
      alive = false; clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('dsh-review-workbench:refresh-m2', onRefresh);
    };
  }, [sessionId]);
  return m2;
}

function ReviewWorkbenchTab(props) {
  const sessionId = normalizeReviewSessionId(props.sessionId);
  rememberReviewActions(sessionId, props.inputActions);
  const m2 = useReviewM2State(props.sessionId);
  const artifact = (m2 && m2.artifact) || props.artifact || null;
  const artifactUrl = (m2 && m2.artifactUrl) || (typeof props.artifactUrl === 'string' ? props.artifactUrl : null);
  const writeback = (m2 && m2.writeback) || null;
  const reviewSrc = React.useMemo(() => reviewUrlFor(artifactUrl), [artifactUrl]);
  const artifactId = artifact && typeof artifact.id === 'string' ? artifact.id : '';
  const frameRef = React.useRef(null);
  const [loadCount, setLoadCount] = React.useState(0);
  const activeRef = React.useRef({ sessionId, artifact, artifactUrl, reviewSrc, artifactId, writeback });
  activeRef.current = { sessionId, artifact, artifactUrl, reviewSrc, artifactId, writeback, inputActions: props.inputActions };
  useReviewVersion();

  React.useEffect(() => {
    ensureReviewChatObserver();
    if (!artifactId || !reviewSrc) return undefined;
    let origin;
    try { origin = new URL(reviewSrc).origin; } catch { return undefined; }
    const entry = {
      sessionId, artifactId, origin,
      getFrame: () => frameRef.current,
      getActions: () => (activeRef.current ? activeRef.current.inputActions : null),
    };
    activeFrames.set(sessionId, entry);
    reviewNotify();
    return () => {
      if (activeFrames.get(sessionId) === entry) { activeFrames.delete(sessionId); reviewNotify(); }
    };
  }, [sessionId, artifactId, reviewSrc]);

  React.useEffect(() => {
    const handler = (event) => {
      const current = activeRef.current;
      if (!current.reviewSrc || !current.artifactId) return;
      const frame = frameRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      let origin;
      try { origin = new URL(current.reviewSrc).origin; } catch { return; }
      if (event.origin !== origin) return;
      const data = event.data;
      if (!data || typeof data !== 'object' || data.channel !== REVIEW_CHANNEL) return;
      if (data.type === 'hello') { sendReviewInit(); return; }
      if (data.type === 'state') {
        if (data.sessionId !== current.sessionId || data.artifactId !== current.artifactId) return;
        acceptReviewSnapshot(current.sessionId, current.artifactId, data.snapshot);
        return;
      }
      if (data.type === 'submit') { handleReviewSubmitRequest(data, event.source, origin, current); return; }
      if (data.type === 'writeback-apply') { handleReviewWritebackApply(data, event.source, origin, current); return; }
      if (data.type === 'writeback-undo') { handleReviewWritebackUndo(data, event.source, origin, current); return; }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, []);

  function sendReviewInit() {
    const current = activeRef.current;
    const frame = frameRef.current;
    if (!current.reviewSrc || !frame || !frame.contentWindow) return false;
    let origin;
    try { origin = new URL(current.reviewSrc).origin; } catch { return false; }
    const { sessionId: sid, artifact: art, artifactUrl: aurl, artifactId: aid } = current;
    if (!art || !aurl) return false;
    const contentUrl = artifactContentUrlFor(aurl, art);
    if (!contentUrl) return false;
    const snapshot = getReviewSnapshot(sid, aid);
    const payload = {
      channel: REVIEW_CHANNEL, type: 'init', sessionId: sid,
      artifact: { id: art.id, title: art.title, entryName: art.entryName, revision: art.revision, type: art.type },
      artifactUrl: contentUrl, versionLabel: reviewVersionLabel(art), snapshot,
    };
    if (current.writeback && typeof current.writeback === 'object') payload.writeback = current.writeback;
    frame.contentWindow.postMessage(payload, origin);
    return true;
  }

  function reportReviewApplied() {
    // 仅当 iframe 真正加载完成并成功收到 init 后回报已应用修订；
    // 从 activeRef 同步取当前 revision/artifactId，避免旧异步回报覆盖当前状态。
    const current = activeRef.current;
    const { sessionId: sid, artifact: art, artifactId: aid } = current;
    const revision = art && typeof art.revision === 'string' ? art.revision : '';
    if (!sid || !aid || !revision) return;
    fetch('/api/dsh-workbench/m2/applied', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: sid, artifactId: aid, revision }),
    }).catch((error) => {
      console.warn('[dsh-review-workbench] applied 回报失败（静默，不阻断查看）', error);
    });
  }

  function handleReviewSubmitRequest(data, source, origin, current) {
    const requestId = typeof data.requestId === 'string' ? data.requestId : '';
    const batchId = typeof data.batchId === 'string' ? data.batchId : '';
    const message = typeof data.message === 'string' ? data.message : '';
    const reply = (ok, error) => {
      try { source.postMessage({ channel: REVIEW_CHANNEL, type: 'submit-result', requestId, ok, error: error || '' }, origin); }
      catch (errorPost) { console.error('[dsh-review-workbench] submit-result post failed', errorPost); }
    };
    if (!requestId || !batchId || !message.trim()) { reply(false, '提交请求内容不完整'); return; }
    const snapshot = getReviewSnapshot(current.sessionId, current.artifactId);
    const batch = snapshot && snapshot.batches.find((item) => item.id === batchId);
    if (!batch || batch.message !== message) { reply(false, '评审窗的待提交批次已过期，请重新载入'); return; }
    const actions = getReviewActions(current.sessionId) || current.inputActions;
    if (!actions || typeof actions.setDraft !== 'function' || typeof actions.submit !== 'function') {
      reply(false, '当前会话的输入区尚未就绪，请稍后重试'); return;
    }
    Promise.resolve().then(async () => {
      try {
        const draftResult = actions.setDraft(message);
        if (draftResult && typeof draftResult.then === 'function') await draftResult;
        const submitResult = actions.submit();
        if (submitResult && typeof submitResult.then === 'function') await submitResult;
        scheduleReviewSubmitTimeout(current.sessionId, current.artifactId, batchId);
        reply(true);
      } catch (error) {
        const reason = String(error && error.message || error || '主窗输入区提交失败');
        markReviewSubmitFailed(current.sessionId, current.artifactId, batchId, reason);
        reply(false, reason);
      }
    });
  }

  const frameStyle = { display: 'block', width: '100%', height: '100%', border: 0, background: '#151f29' };
  return h('div', {
    'data-dsh-review-tab': 'true', 'data-dsh-review-tab-session': sessionId,
    'data-dsh-review-tab-artifact': artifactId || '', lang: 'zh-CN',
    style: { display: 'flex', flex: '1 1 0%', alignSelf: 'stretch', width: '100%', height: '100%', minWidth: 0, minHeight: 0, maxHeight: '100%', overflow: 'hidden', background: '#151f29' },
  },
    reviewSrc && artifactId
      ? h('iframe', {
          ref: frameRef, key: reviewSrc + ':' + loadCount, src: reviewSrc, title: '评审工作台',
          'data-dsh-review-frame': 'true', 'data-dsh-review-artifact-id': artifactId,
          onLoad: () => { if (sendReviewInit()) reportReviewApplied(); },
          style: frameStyle,
        })
      : h('div', { 'data-dsh-review-empty': 'true', style: { display: 'flex', flex: '1 1 auto', alignItems: 'center', justifyContent: 'center', width: '100%', height: '100%', padding: '20px', color: '#a8b1be', fontSize: '12px', textAlign: 'center' } },
          artifact ? '正在等待成果服务就绪…' : '本会话还没有当前成果。请先用 workbench_present 呈报一份 HTML 成果。')
  );
}

function ReviewWorkbenchDock(props) {
  const sessionId = normalizeReviewSessionId(props.sessionId);
  rememberReviewActions(sessionId, props.inputActions);
  useReviewVersion();
  const m2 = useReviewM2State(props.sessionId);
  const artifact = (m2 && m2.artifact) || props.artifact || null;
  const artifactId = artifact && artifact.id;
  const snapshot = artifactId ? getReviewSnapshot(sessionId, artifactId) : null;
  const notes = snapshot && Array.isArray(snapshot.notes) ? snapshot.notes : [];
  const batches = snapshot && Array.isArray(snapshot.batches) ? snapshot.batches : [];
  const latest = batches.length ? batches[batches.length - 1] : null;
  const drafts = notes.filter((note) => ['draft', 'sending'].includes(note.status));
  const waiting = notes.filter((note) => note.status === 'waiting');
  const resolved = notes.filter((note) => note.status === 'resolved');
  const sent = notes.filter((note) => note.status === 'sent');
  const flight = latest && ['sending', 'submitted'].includes(latest.status);
  const aiFailurePending = latest && latest.status === 'error-ai' && sent.length > 0;
  let statusText = notes.length ? '0 条待发送' : '尚无批注';
  if (flight) statusText = `第 ${latest.number} 批${latest.status === 'submitted' ? '已提交 · 等 AI 回应' : '正在提交…'}`;
  else if (aiFailurePending) statusText = 'AI 本轮未回复' + (drafts.length ? ` · 待发送 ${drafts.length}` : '');
  else if (waiting.length || resolved.length || drafts.length) {
    const parts = [];
    if (waiting.length) parts.push(`回执待确认 ${waiting.length}`);
    if (resolved.length) parts.push(`已解决 ${resolved.length}`);
    if (drafts.length) parts.push(`待发送 ${drafts.length}`);
    if (!parts.length) parts.push('尚无批注');
    statusText = parts.join(' · ');
  } else if (sent.length) statusText = `已提交 ${sent.length} 条 · 等回应`;
  else if (notes.length) statusText = `共 ${notes.length} 条批注`;

  function openWorkbench() {
    try {
      if (!pluginContext || !pluginContext.sidebarRight) throw new Error('右栏控制器未就绪');
      pluginContext.sidebarRight.openTab(REVIEW_TAB_KIND);
    } catch (error) {
      console.error('[dsh-review-workbench] open tab failed', error);
    }
  }
  const chipStyle = {
    display: 'inline-flex', alignItems: 'center', gap: '5px', color: '#d9c6b8',
    border: '1px solid rgba(255, 135, 87, .26)', borderRadius: '20px', padding: '1px 7px', fontSize: '10px', whiteSpace: 'nowrap',
  };
  return h('section', {
    'data-dsh-review-dock': 'true', 'data-dsh-review-dock-session': sessionId,
    'data-dsh-review-dock-status': statusText,
    'data-dsh-review-dock-drafts': String(drafts.length),
    'data-dsh-review-dock-waiting': String(waiting.length),
    'data-dsh-review-dock-resolved': String(resolved.length),
    lang: 'zh-CN',
    style: {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px 12px', flexWrap: 'wrap',
      width: '100%', maxWidth: '820px', boxSizing: 'border-box', margin: '0 auto 8px', padding: '7px 10px 7px 12px',
      border: '1px solid rgba(180, 139, 110, .34)', borderRadius: '11px', background: 'rgba(36, 29, 25, .72)', color: '#f1e4da', fontSize: '12px',
    },
  },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: '1 1 260px', flexWrap: 'wrap' } },
      h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontWeight: 650, whiteSpace: 'nowrap' } },
        h('i', { 'aria-hidden': 'true', style: { display: 'inline-block', width: '7px', height: '7px', borderRadius: '50%', background: '#ff8757', boxShadow: '0 0 0 3px rgba(255,135,87,.13)' } }),
        '共享案台 · 批注'),
      h('span', { 'data-dsh-review-dock-counts': 'true', role: 'status', style: chipStyle }, statusText),
      h('span', { style: { color: '#a89586', fontSize: '10px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 } },
        waiting.length ? '回执已回到对应批注卡，待确认或重开' : '成果与批注在右栏同页处理'),
    ),
    h('button', {
      type: 'button', 'data-dsh-review-open': 'true', onClick: openWorkbench,
      style: {
        flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '5px 10px', borderRadius: '7px',
        border: '1px solid rgba(255, 180, 141, .55)', background: 'rgba(255, 135, 87, .16)', color: '#ffe3d2', fontSize: '11.5px', fontWeight: 600, cursor: 'pointer',
      },
    }, '打开评审工作台', h('span', { 'aria-hidden': 'true' }, '↗')),
  );
}

return {
  name: 'dsh-review-workbench',
  inject: ['slots', 'sidebarRightTabs', 'sidebarRight'],
  apply(ctx) {
    pluginContext = ctx;
    if (typeof window !== 'undefined') {
      window.__dshReviewWorkbench = {
        tabKind: REVIEW_TAB_KIND,
        getCache(sessionId, artifactId) {
          const snapshot = getReviewSnapshot(normalizeReviewSessionId(sessionId), artifactId);
          return snapshot ? cloneReviewValue(snapshot) : null;
        },
        sessions() { return [...activeFrames.keys()]; },
        activeEntries() {
          return [...activeFrames.values()].map((entry) => ({ sessionId: entry.sessionId, artifactId: entry.artifactId, origin: entry.origin }));
        },
        sync() { syncAllReviewSessions(); return true; },
        hasActions(sessionId) {
          const entry = activeFrames.get(normalizeReviewSessionId(sessionId));
          const actions = getReviewActions(sessionId) || (entry && entry.getActions && entry.getActions());
          return Boolean(actions && typeof actions.setDraft === 'function' && typeof actions.submit === 'function');
        },
      };
    }
    ensureReviewChatObserver();
    ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register(
      { name: 'conversation.input.dock', id: REVIEW_DOCK_ID, order: 100 }, ReviewWorkbenchDock,
    )), 'dsh-review-workbench: input dock');
    ctx.effect(() => ctx.sidebarRightTabs.register({
      id: REVIEW_TAB_ID, kind: REVIEW_TAB_KIND, title: () => '共享案台评审',
    }), 'dsh-review-workbench: review tab type');
    ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
      { name: 'sidebar.right.pane.tab', key: REVIEW_TAB_ID }, ReviewWorkbenchTab,
    )), 'dsh-review-workbench: review tab body');
  },
};
