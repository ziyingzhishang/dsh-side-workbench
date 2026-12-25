/* 评审壳页面控制器：与 DSH 宿主页面做跨帧握手，保存同一成果的批注快照，
   并把「提交本批」作为请求交给宿主，由宿主写入主窗输入区并显式提交。 */
(function bootReviewShell() {
  const CHANNEL = 'dsh-review-bridge';
  const root = document.getElementById('reviewRoot');
  if (!root || window.__dshReviewBooted) return;
  window.__dshReviewBooted = true;
  let app = null;
  let bridge = null;
  let state = null;
  let artifact = null;
  let artifactUrl = '';
  let versionLabel = '';
  let sessionId = '';
  let artifactId = '';
  let initialized = false;
  let version = 0;
  let postTimer = 0;
  let pending = null;
  let requestSeq = 0;
  const listeners = new Set();

  function escapeText(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[char]));
  }

  function postToParent(message, delay) {
    const send = () => window.parent.postMessage({ channel: CHANNEL, ...message }, '*');
    if (typeof delay !== 'number') { send(); return; }
    window.clearTimeout(postTimer);
    postTimer = window.setTimeout(() => { postTimer = 0; send(); }, delay);
  }

  function notify() {
    version += 1;
    for (const listener of [...listeners]) {
      try { listener(); } catch (error) { console.error('[dsh-review-workbench] listener failed', error); }
    }
  }

  function scheduleStatePost(delay) {
    if (!initialized) return;
    window.clearTimeout(postTimer);
    postTimer = window.setTimeout(() => {
      postTimer = 0;
      if (!initialized || !state) return;
      postToParent({ type: 'state', sessionId, artifactId, snapshot: JSON.parse(JSON.stringify(state)) });
    }, typeof delay === 'number' ? delay : 35);
  }

  function emptySnapshot() {
    return {
      schema: 1,
      sessionId,
      artifactId,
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
  }

  function normalizeAnchor(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.selector !== 'string' || !raw.selector.trim()) return null;
    const selector = raw.selector.slice(0, 2000);
    return {
      selector,
      tag: typeof raw.tag === 'string' ? raw.tag.slice(0, 50) : '',
      label: typeof raw.label === 'string' && raw.label ? raw.label.slice(0, 300) : selector,
      excerpt: typeof raw.excerpt === 'string' ? raw.excerpt.slice(0, 500) : '',
    };
  }

  function normalizeSnapshot(raw) {
    const base = emptySnapshot();
    if (!raw || typeof raw !== 'object') return base;
    const seen = new Set();
    const notes = [];
    for (const item of Array.isArray(raw.notes) ? raw.notes.slice(0, 500) : []) {
      if (!item || typeof item !== 'object') continue;
      const id = typeof item.id === 'string' ? item.id : '';
      const number = Number(item.number);
      const comment = typeof item.comment === 'string' ? item.comment.trim() : '';
      const anchor = normalizeAnchor(item.anchor) || normalizeAnchor({ selector: item.targetId, label: item.label });
      if (!id || seen.has(id) || !Number.isFinite(number) || number < 1 || !comment || !anchor) continue;
      seen.add(id);
      const status = ['draft', 'sending', 'sent', 'waiting', 'resolved'].includes(item.status) ? item.status : 'draft';
      notes.push({
        id,
        number: Math.floor(number),
        anchor,
        targetId: anchor.selector,
        label: anchor.label,
        comment: comment.slice(0, 20000),
        status,
        include: item.include !== false,
        reply: typeof item.reply === 'string' ? item.reply.slice(0, 20000) : null,
        replyReceivedAt: typeof item.replyReceivedAt === 'string' ? item.replyReceivedAt : null,
        resolvedAt: typeof item.resolvedAt === 'string' ? item.resolvedAt : null,
      });
    }
    const noteIds = new Set(notes.map((note) => note.id));
    const batches = [];
    for (const item of Array.isArray(raw.batches) ? raw.batches.slice(0, 200) : []) {
      if (!item || typeof item !== 'object') continue;
      const id = typeof item.id === 'string' ? item.id : '';
      const number = Number(item.number);
      if (!id || !Number.isFinite(number) || number < 1) continue;
      batches.push({
        id,
        number: Math.floor(number),
        noteIds: Array.isArray(item.noteIds) ? item.noteIds.filter((value) => typeof value === 'string' && noteIds.has(value)) : [],
        message: typeof item.message === 'string' ? item.message.slice(0, 40000) : '',
        status: ['sending', 'submitted', 'replied', 'error', 'error-ai'].includes(item.status) ? item.status : 'error',
        error: typeof item.error === 'string' ? item.error.slice(0, 2000) : '',
        replyCount: Number.isFinite(Number(item.replyCount)) ? Math.max(0, Math.floor(Number(item.replyCount))) : 0,
        createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
        submittedAt: typeof item.submittedAt === 'string' ? item.submittedAt : null,
        repliedAt: typeof item.repliedAt === 'string' ? item.repliedAt : null,
      });
    }
    const latest = batches.length ? batches[batches.length - 1] : null;
    if (latest && latest.status === 'sending') {
      latest.status = 'error';
      latest.error = '评审窗在确认提交前重新载入；请先查看会话记录，确认尚未发送后再重试。';
      for (const note of notes) if (latest.noteIds.includes(note.id) && note.status === 'sending') note.status = 'draft';
    }
    for (const note of notes) if (note.status === 'sending' && !(latest && latest.noteIds.includes(note.id))) note.status = 'draft';
    const selectedId = typeof raw.selectedId === 'string' && noteIds.has(raw.selectedId) ? raw.selectedId : null;
    let composer = null;
    if (raw.composer && typeof raw.composer === 'object') {
      const anchor = normalizeAnchor(raw.composer.anchor);
      if (anchor) {
        composer = {
          anchor,
          text: typeof raw.composer.text === 'string' ? raw.composer.text.slice(0, 20000) : '',
          error: typeof raw.composer.error === 'string' ? raw.composer.error.slice(0, 1000) : '',
        };
      }
    }
    let editingId = null;
    let editingText = '';
    if (typeof raw.editingId === 'string') {
      const editing = notes.find((note) => note.id === raw.editingId && note.status === 'draft');
      if (editing) { editingId = editing.id; editingText = typeof raw.editingText === 'string' ? raw.editingText.slice(0, 20000) : editing.comment; }
    }
    const maxNoteNumber = notes.reduce((max, note) => Math.max(max, note.number), 0);
    return {
      ...base,
      generation: Number.isFinite(Number(raw.generation)) && Number(raw.generation) > 0 ? Math.floor(Number(raw.generation)) : 1,
      nextNumber: Math.max(maxNoteNumber + 1, Number.isFinite(Number(raw.nextNumber)) ? Math.floor(Number(raw.nextNumber)) : 1),
      notes,
      composer,
      editingId,
      editingText,
      editingError: '',
      selectedId,
      batchSeq: Math.max(batches.reduce((max, batch) => Math.max(max, batch.number), 0), Number.isFinite(Number(raw.batchSeq)) ? Math.floor(Number(raw.batchSeq)) : 0),
      activeBatchId: latest ? latest.id : null,
      batches,
      submitting: false,
      notice: typeof raw.notice === 'string' ? raw.notice.slice(0, 1000) : '',
      noticeSeq: Number.isFinite(Number(raw.noticeSeq)) ? Number(raw.noticeSeq) : 0,
    };
  }

  function failBatch(batchId, error) {
    if (!state) return;
    const batch = state.batches.find((item) => item.id === batchId);
    if (!batch || !['sending', 'submitted'].includes(batch.status)) return;
    const ids = new Set(batch.noteIds);
    batch.status = 'error';
    batch.error = String(error || '提交未完成');
    for (const note of state.notes) {
      if (ids.has(note.id) && ['sending', 'sent'].includes(note.status)) note.status = 'draft';
    }
    state.submitting = false;
    state.notice = batch.error;
    state.noticeSeq += 1;
    notify();
    scheduleStatePost(0);
  }

  function submitBatch() {
    if (!state || state.submitting) return;
    if (state.batches.some((batch) => ['sending', 'submitted'].includes(batch.status))) return;
    const selected = state.notes
      .filter((note) => note.status === 'draft' && note.include !== false)
      .sort((a, b) => a.number - b.number);
    if (!selected.length) {
      state.notice = '没有勾选的可提交批注。';
      state.noticeSeq += 1;
      return;
    }
    const nextNumber = state.batchSeq + 1;
    const batchId = `b-${nextNumber}`;
    const message = buildBatchMessage(batchId, selected, {
      batchNumber: nextNumber,
      artifact,
      title: artifact && artifact.title,
      entryName: artifact && artifact.entryName,
    });
    const noteIds = selected.map((note) => note.id);
    const requestId = `req-${Date.now()}-${++requestSeq}`;
    const batch = {
      id: batchId,
      number: nextNumber,
      noteIds,
      message,
      status: 'sending',
      error: '',
      replyCount: 0,
      createdAt: new Date().toISOString(),
      submittedAt: null,
      repliedAt: null,
    };
    state.submitting = true;
    state.batchSeq = nextNumber;
    state.activeBatchId = batchId;
    state.batches.push(batch);
    for (const note of state.notes) if (noteIds.includes(note.id)) note.status = 'sending';
    notify();
    // The submit request validates against the host-side snapshot: flush the sending snapshot first.
    postToParent({ type: 'state', sessionId, artifactId, snapshot: JSON.parse(JSON.stringify(state)) });
    pending = {
      requestId,
      batchId,
      timer: window.setTimeout(() => {
        if (!pending || pending.batchId !== batchId) return;
        pending = null;
        failBatch(batchId, '未在聊天记录里观察到本批用户消息；草稿可能没有被宿主接受');
      }, 10000),
    };
    postToParent({
      type: 'submit', requestId, sessionId, artifactId, batchId, message,
    });
  }

  function onSubmitResult(message) {
    if (!pending || message.requestId !== pending.requestId) return;
    window.clearTimeout(pending.timer);
    const batchId = pending.batchId;
    pending = null;
    if (message.ok) {
      state.submitting = false;
      notify();
      scheduleStatePost(0);
    } else {
      failBatch(batchId, message.error || '宿主没有接受本次提交');
    }
  }

  function boot(message) {
    if (initialized) return;
    if (!message || !message.artifact || typeof message.artifactUrl !== 'string' || typeof message.artifactUrl !== 'string') return;
    sessionId = typeof message.sessionId === 'string' ? message.sessionId : '';
    artifactId = message.artifact && typeof message.artifact.id === 'string' ? message.artifact.id : '';
    artifact = message.artifact;
    artifactUrl = message.artifactUrl;
    versionLabel = typeof message.versionLabel === 'string' ? message.versionLabel : '';
    state = normalizeSnapshot(message.snapshot);
    bridge = {
      artifact,
      artifactUrl,
      versionLabel,
      getState: () => state,
      update(mutator) {
        const result = mutator(state);
        notify();
        scheduleStatePost();
        return result;
      },
      touch() {
        notify();
        scheduleStatePost();
      },
      subscribe(callback) {
        listeners.add(callback);
        return () => listeners.delete(callback);
      },
      submitBatch,
    };
    try {
      app = createReviewApp(root, bridge);
      initialized = true;
      window.__dshReviewShell = {
        getState: () => JSON.parse(JSON.stringify(state)),
        getVersion: () => version,
        hasPendingRequest: () => Boolean(pending),
        getArtifactId: () => artifactId,
        getSessionId: () => sessionId,
      };
      scheduleStatePost(0);
    } catch (error) {
      console.error('[dsh-review-workbench] review shell failed to mount', error);
      root.innerHTML = '<div style="height:100%;display:grid;place-items:center;padding:20px;background:#151f29;color:#ffb6a7;font:13px sans-serif">评审工作台挂载失败：'
        + escapeText(error && error.message || error) + '</div>';
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent) return;
    const message = event.data;
    if (!message || message.channel !== CHANNEL || typeof message.type !== 'string') return;
    if (message.type === 'init') { boot(message); return; }
    if (!initialized) return;
    if (message.type === 'submit-result') { onSubmitResult(message); return; }
    if (message.type === 'sync' && app && message.artifactId === artifactId && message.sessionId === sessionId) {
      app.applyParentSync(message.payload || message);
    }
  });

  window.addEventListener('pagehide', () => {
    if (pending) window.clearTimeout(pending.timer);
    if (app) { try { app.destroy(); } catch { /* ignore */ } }
  });

  postToParent({ type: 'hello', href: window.location.href });
})();
