/* M5d 隔离插件核心：每 session 一份状态；真实输入区提交；观察聊天 DOM 并映射 AI 回执。 */
const React = require('react');
const h = React.createElement;
const DOCK_ID = 'm5d-workbench-dock';
const TAB_ID = '@local/m5d-workbench/review';
const TAB_KIND = 'm5d-workbench-review';
const WORKBENCH_CSS_STRING = __M5D_CSS__;

const sessions = new Map();
const listeners = new Map();
const actionsBySession = new Map();
const pendingTimers = new Map();
let pluginContext = null;
let chatObserver = null;
let syncTimer = 0;
let observerRetry = 0;

function normalizeSessionId(sessionId) {
  return typeof sessionId === 'string' && sessionId ? sessionId : 'unknown';
}

function getSession(sessionId) {
  const id = normalizeSessionId(sessionId);
  let state = sessions.get(id);
  if (!state) {
    state = {
      sessionId: id,
      version: 0,
      generation: 1,
      nextNumber: 1,
      notes: [],
      composer: null,
      editingId: null,
      editingText: '',
      editingError: '',
      selectedId: null,
      batchSeq: 0,
      activeBatchId: null,
      batches: [],
      submitting: false,
      notice: '',
      noticeSeq: 0,
    };
    sessions.set(id, state);
  }
  return state;
}

function subscribeSession(sessionId, callback) {
  const id = normalizeSessionId(sessionId);
  let bucket = listeners.get(id);
  if (!bucket) { bucket = new Set(); listeners.set(id, bucket); }
  bucket.add(callback);
  return () => {
    const current = listeners.get(id);
    if (!current) return;
    current.delete(callback);
    if (!current.size) listeners.delete(id);
  };
}

function notifySession(sessionId) {
  const bucket = listeners.get(sessionId);
  if (bucket) for (const callback of [...bucket]) {
    try { callback(); } catch (error) { console.error('[m5d-workbench] listener failed', error); }
  }
}

function updateSession(sessionId, mutator) {
  const state = getSession(sessionId);
  const value = mutator(state);
  state.version += 1;
  notifySession(state.sessionId);
  return value;
}

function touchSession(sessionId) {
  updateSession(sessionId, () => {});
}

function rememberActions(sessionId, actions) {
  const id = normalizeSessionId(sessionId);
  if (actions && typeof actions.setDraft === 'function' && typeof actions.submit === 'function') {
    actionsBySession.set(id, actions);
  }
}

function clearPendingTimer(batchId) {
  const timer = pendingTimers.get(batchId);
  if (timer) { clearTimeout(timer); pendingTimers.delete(batchId); }
}

function isVisibleNode(el) {
  if (!el || !el.isConnected) return false;
  if (el.getClientRects && el.getClientRects().length) return true;
  return el.offsetWidth > 0 || el.offsetHeight > 0;
}

function chatFlowNodes() {
  if (typeof document === 'undefined') return [];
  return [...document.querySelectorAll('[data-chat-flow-kind]')].filter(isVisibleNode);
}

function isAssistantFlow(node) {
  const kind = node.getAttribute('data-chat-flow-kind') || '';
  return kind.startsWith('assistant') || kind === 'reply' || kind === 'assistant-message';
}

function cleanErrorText(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 180);
}

/**
 * 在真实聊天 DOM 里观察本批用户消息的回执，以及之后助手回复中的 JSON 回执。
 * 只有与本批 noteId 完全对上的条目才会改变批注状态；无关回复不会误确认。
 */
function syncSessionFromDom(sessionId) {
  const state = getSession(sessionId);
  const latest = state.batches.length ? state.batches[state.batches.length - 1] : null;
  if (!latest) return;
  if (!['sending', 'submitted', 'error-ai'].includes(latest.status)) return;
  const nodes = chatFlowNodes();
  if (!nodes.length) return;
  const marker = batchOpen(latest.id);
  const userIndex = nodes.findIndex((node) => {
    const kind = node.getAttribute('data-chat-flow-kind');
    return kind === 'user' && containsBatchMarker(node.innerText, latest.id);
  });

  if (latest.status === 'sending' && userIndex !== -1) {
    clearPendingTimer(latest.id);
    updateSession(sessionId, (draft) => {
      const batch = draft.batches.find((item) => item.id === latest.id);
      if (!batch || batch.status !== 'sending') return;
      batch.status = 'submitted';
      batch.submittedAt = new Date().toISOString();
      for (const note of draft.notes) {
        if (batch.noteIds.includes(note.id) && note.status === 'sending') note.status = 'sent';
      }
    });
    return;
  }
  if (latest.status === 'sending' || userIndex === -1) return;

  const found = new Map();
  let assistantSawAny = false;
  let turnError = '';
  for (let i = userIndex + 1; i < nodes.length; i += 1) {
    const node = nodes[i];
    const kind = node.getAttribute('data-chat-flow-kind') || '';
    if (kind === 'user') break;
    if (isAssistantFlow(node)) {
      assistantSawAny = true;
      const parsed = parseReplyItems(node.innerText, latest.id, latest.noteIds);
      for (const item of parsed) found.set(item.noteId, item);
    } else if (kind === 'turn-error') {
      turnError = cleanErrorText(node.innerText);
    }
  }

  if (found.size) {
    updateSession(sessionId, (draft) => {
      const batch = draft.batches.find((item) => item.id === latest.id);
      if (!batch) return;
      let changed = false;
      for (const item of found.values()) {
        const note = draft.notes.find((entry) => entry.id === item.noteId);
        if (!note || !batch.noteIds.includes(note.id)) continue;
        const nextStatus = note.status === 'resolved' ? 'resolved' : 'waiting';
        if (note.reply !== item.reply || note.status !== nextStatus) changed = true;
        note.reply = item.reply || 'AI 已回应这条批注，但没有附带文字说明。';
        note.status = nextStatus;
        note.replyReceivedAt = new Date().toISOString();
      }
      batch.replyCount = found.size;
      batch.status = 'replied';
      batch.repliedAt = new Date().toISOString();
      batch.error = '';
      if (changed) draft.selectedId = draft.selectedId || null;
    });
    return;
  }

  if (latest.status === 'submitted' && turnError) {
    updateSession(sessionId, (draft) => {
      const batch = draft.batches.find((item) => item.id === latest.id);
      if (!batch || batch.status !== 'submitted') return;
      batch.status = 'error-ai';
      batch.error = `AI 本轮未回复：${turnError}`;
    });
  }
}

function syncAllSessions() {
  for (const sessionId of sessions.keys()) syncSessionFromDom(sessionId);
}

function scheduleSync(delay) {
  if (typeof window === 'undefined') return;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => {
    syncTimer = 0;
    syncAllSessions();
  }, typeof delay === 'number' ? delay : 180);
}

function ensureObserver() {
  if (typeof document === 'undefined') return;
  if (chatObserver) return;
  if (!document.body) {
    if (observerRetry < 40) {
      observerRetry += 1;
      setTimeout(ensureObserver, 250);
    }
    return;
  }
  chatObserver = new MutationObserver(() => scheduleSync());
  chatObserver.observe(document.body, { subtree: true, childList: true, characterData: true });
  scheduleSync(50);
}

function submitBatch(sessionId) {
  const id = normalizeSessionId(sessionId);
  const state = getSession(id);
  if (state.submitting) return;
  const flight = state.batches.some((batch) => ['sending', 'submitted'].includes(batch.status));
  if (flight) return;
  const selected = state.notes
    .filter((note) => note.status === 'draft' && note.include !== false)
    .sort((a, b) => a.number - b.number);
  if (!selected.length) {
    updateSession(id, (draft) => { draft.notice = '没有勾选的可提交批注。'; draft.noticeSeq += 1; });
    return;
  }
  const actions = actionsBySession.get(id);
  if (!actions || typeof actions.setDraft !== 'function' || typeof actions.submit !== 'function') {
    updateSession(id, (draft) => {
      draft.notice = '当前会话的输入区尚未就绪，请稍后重试。';
      draft.noticeSeq += 1;
    });
    return;
  }
  const nextNumber = state.batchSeq + 1;
  const batchId = `b-${nextNumber}`;
  const message = buildBatchMessage(batchId, selected);
  const noteIds = selected.map((note) => note.id);
  updateSession(id, (draft) => {
    draft.submitting = true;
    draft.batchSeq = nextNumber;
    draft.batches.push({
      id: batchId,
      number: nextNumber,
      noteIds,
      message,
      status: 'sending',
      error: '',
      replyCount: 0,
      createdAt: new Date().toISOString(),
    });
    draft.activeBatchId = batchId;
    for (const note of draft.notes) {
      if (noteIds.includes(note.id)) note.status = 'sending';
    }
  });
  let failure = null;
  try {
    actions.setDraft(message);
    actions.submit();
  } catch (error) {
    failure = String(error && error.message || error);
  }
  updateSession(id, (draft) => {
    draft.submitting = false;
    if (!failure) return;
    const batch = draft.batches.find((item) => item.id === batchId);
    if (batch) { batch.status = 'error'; batch.error = failure; }
    for (const note of draft.notes) {
      if (noteIds.includes(note.id) && note.status === 'sending') note.status = 'draft';
    }
  });
  if (failure) return;
  pendingTimers.set(batchId, setTimeout(() => {
    pendingTimers.delete(batchId);
    const current = getSession(id);
    const batch = current.batches.find((item) => item.id === batchId);
    if (!batch || batch.status !== 'sending') return;
    updateSession(id, (draft) => {
      const target = draft.batches.find((item) => item.id === batchId);
      if (!target || target.status !== 'sending') return;
      target.status = 'error';
      target.error = '未在聊天记录里观察到本批用户消息；草稿可能没有被宿主接受';
      for (const note of draft.notes) {
        if (batch.noteIds.includes(note.id) && note.status === 'sending') note.status = 'draft';
      }
    });
  }, 10000));
  ensureObserver();
  scheduleSync(120);
}

function useSessionVersion(sessionId) {
  const [, forceRender] = React.useReducer((count) => count + 1, 0);
  React.useEffect(() => subscribeSession(sessionId, forceRender), [sessionId]);
  return getSession(sessionId).version;
}

function WorkbenchDock(props) {
  const sessionId = normalizeSessionId(props.sessionId);
  rememberActions(sessionId, props.inputActions);
  useSessionVersion(sessionId);
  const state = getSession(sessionId);
  const drafts = state.notes.filter((note) => note.status === 'draft');
  const included = drafts.filter((note) => note.include !== false);
  const waiting = state.notes.filter((note) => note.status === 'waiting');
  const resolved = state.notes.filter((note) => note.status === 'resolved');
  const sent = state.notes.filter((note) => note.status === 'sent' || note.status === 'sending');
  const latest = state.batches.length ? state.batches[state.batches.length - 1] : null;
  const flight = latest && ['sending', 'submitted'].includes(latest.status);
  const aiFailurePending = latest && latest.status === 'error-ai' && sent.length > 0;
  let statusText = '0 条批注';
  if (flight) statusText = `第 ${latest.number} 批${latest.status === 'submitted' ? '已提交 · 等 AI 回应' : '正在提交…'}`;
  else if (aiFailurePending) statusText = 'AI 本轮未回复' + (drafts.length ? ` · 待发送 ${drafts.length}` : '');
  else if (waiting.length || resolved.length) {
    const parts = [];
    if (waiting.length) parts.push(`回执待确认 ${waiting.length}`);
    if (resolved.length) parts.push(`已解决 ${resolved.length}`);
    if (drafts.length) parts.push(`待发送 ${drafts.length}`);
    statusText = parts.join(' · ');
  } else if (drafts.length) statusText = `待发送 ${drafts.length} · 已纳入 ${included.length}`;
  else if (sent.length) statusText = `已提交 ${sent.length} 条 · 等回应`;

  function openWorkbench() {
    try {
      if (!pluginContext || !pluginContext.sidebarRight) throw new Error('右栏控制器未就绪');
      pluginContext.sidebarRight.openTab(TAB_KIND);
    } catch (error) {
      console.error('[m5d-workbench] open tab failed', error);
    }
  }

  const chipStyle = {
    display: 'inline-flex', alignItems: 'center', gap: '5px', color: '#d9c6b8',
    border: '1px solid rgba(255, 135, 87, .26)', borderRadius: '20px', padding: '1px 7px', fontSize: '10px', whiteSpace: 'nowrap',
  };
  return h('section', {
    'data-m5d-workbench': 'dock',
    'data-m5d-dock-session': sessionId,
    'data-m5d-dock-status': statusText,
    'data-m5d-dock-version': String(state.version),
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
      h('span', { 'data-m5d-dock-counts': 'true', role: 'status', style: chipStyle }, statusText),
      h('span', { style: { color: '#a89586', fontSize: '10px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 } },
        waiting.length ? '回执已回到对应批注卡' : '成果与批注在右栏同页处理'),
    ),
    h('button', {
      type: 'button', 'data-m5d-open-workbench': 'true', onClick: openWorkbench,
      style: {
        flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '5px 10px', borderRadius: '7px',
        border: '1px solid rgba(255, 180, 141, .55)', background: 'rgba(255, 135, 87, .16)', color: '#ffe3d2', fontSize: '11.5px', fontWeight: 600, cursor: 'pointer',
      },
    }, '打开评审工作台', h('span', { 'aria-hidden': 'true' }, '↗')),
  );
}

function WorkbenchTab(props) {
  const sessionId = normalizeSessionId(props.sessionId);
  rememberActions(sessionId, props.inputActions);
  const hostRef = React.useRef(null);
  React.useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const shadow = host.attachShadow({ mode: 'open' });
    const bridge = {
      css: WORKBENCH_CSS_STRING,
      getState: () => getSession(sessionId),
      update: (mutator) => updateSession(sessionId, mutator),
      touch: () => touchSession(sessionId),
      subscribe: (callback) => subscribeSession(sessionId, callback),
      submitBatch: () => submitBatch(sessionId),
    };
    let app = null;
    try {
      app = createWorkbenchApp(shadow, bridge);
    } catch (error) {
      console.error('[m5d-workbench] workbench mount failed', error);
      shadow.innerHTML = '<div style="padding:16px;color:#ffb6a7;font:13px sans-serif">共享案台挂载失败：' + String(error && error.message || error).replace(/[<>&]/g, '') + '</div>';
    }
    ensureObserver();
    return () => {
      if (app) app.destroy();
      try { shadow.innerHTML = ''; } catch { /* ignore */ }
    };
  }, [sessionId]);
  return h('div', {
    ref: hostRef,
    'data-m5d-workbench': 'tab',
    'data-m5d-tab-session': sessionId,
    lang: 'zh-CN',
    style: { display: 'flex', flex: '1 1 0%', alignSelf: 'stretch', width: '100%', height: '100%', minWidth: 0, minHeight: 0, maxHeight: '100%', overflow: 'hidden' },
  });
}

return {
  name: 'm5d-workbench',
  inject: ['slots', 'sidebarRightTabs', 'sidebarRight'],
  apply(ctx) {
    pluginContext = ctx;
    if (typeof window !== 'undefined') {
      window.__m5dWorkbench = {
        tabKind: TAB_KIND,
        getState(sessionId) { return JSON.parse(JSON.stringify(getSession(sessionId))); },
        hasActions(sessionId) { return actionsBySession.has(normalizeSessionId(sessionId)); },
        sessions() { return [...sessions.keys()]; },
        sync: () => { syncAllSessions(); return true; },
      };
    }
    ensureObserver();
    ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register(
      { name: 'conversation.input.dock', id: DOCK_ID, order: 100 }, WorkbenchDock,
    )), 'm5d-workbench: input dock');
    ctx.effect(() => ctx.sidebarRightTabs.register({
      id: TAB_ID, kind: TAB_KIND, title: () => '共享案台评审',
    }), 'm5d-workbench: review tab type');
    ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
      { name: 'sidebar.right.pane.tab', key: TAB_ID }, WorkbenchTab,
    )), 'm5d-workbench: review tab body');
  },
};
