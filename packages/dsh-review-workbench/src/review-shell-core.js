/* 评审壳页面控制器：与 DSH 宿主页面做跨帧握手，保存同一成果的批注快照，
   并把「添加到对话」作为请求交给宿主，由宿主追加进主窗输入区；绝不自动发送。 */
function normalizeChangeField(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const baseRevision = typeof raw.baseRevision === 'string' ? raw.baseRevision : '';
  if (!Array.isArray(raw.edits)) return null;
  const edits = [];
  for (const edit of raw.edits.slice(0, 8)) {
    if (!edit || typeof edit !== 'object') continue;
    if (typeof edit.oldText !== 'string' || typeof edit.newText !== 'string') continue;
    edits.push({ oldText: edit.oldText.slice(0, 64000), newText: edit.newText.slice(0, 64000) });
  }
  if (!edits.length) return null;
  return { baseRevision, edits };
}

function normalizeWriteback(raw) {
  if (!raw || typeof raw !== 'object' || !raw.last || typeof raw.last !== 'object') return { canUndo: false, last: null };
  const last = {
    id: typeof raw.last.id === 'string' ? raw.last.id : '',
    noteId: typeof raw.last.noteId === 'string' ? raw.last.noteId : '',
    createdAt: typeof raw.last.createdAt === 'string' ? raw.last.createdAt : null,
    fromRevision: typeof raw.last.fromRevision === 'string' ? raw.last.fromRevision : null,
    toRevision: typeof raw.last.toRevision === 'string' ? raw.last.toRevision : null,
    status: typeof raw.last.status === 'string' ? raw.last.status : '',
    undoneAt: typeof raw.last.undoneAt === 'string' ? raw.last.undoneAt : null,
  };
  if (!last.id) return { canUndo: false, last: null };
  return { canUndo: raw.canUndo === true, last };
}

// 空 wrapper（无 last 或无 id）视为时间戳 0，永不覆盖非空 wrapper；有 last 时取 undoneAt/createdAt 较大者。
function writebackTimestamp(wb) {
  if (!wb || !wb.last || !wb.last.id) return 0;
  if (typeof wb.last.undoneAt === 'string') {
    const undone = Date.parse(wb.last.undoneAt);
    if (Number.isFinite(undone) && undone > 0) return undone;
  }
  if (typeof wb.last.createdAt === 'string') {
    const created = Date.parse(wb.last.createdAt);
    if (Number.isFinite(created) && created > 0) return created;
  }
  return 1;
}

function pickNewerWriteback(a, b) {
  if (!a) return b;
  if (!b) return a;
  const ta = writebackTimestamp(a);
  const tb = writebackTimestamp(b);
  if (ta <= 0) return b;
  if (tb <= 0) return a;
  return tb > ta ? b : a;
}

// 依据持久化 writeback.last 与服务端当前修订，把 note 的 applied/ready/conflict 收敛到一致状态。
function reconcileWritebackNotes(state, artifactRevision) {
  const wb = state.writeback;
  const last = wb && wb.last && wb.last.id ? wb.last : null;
  const lastNoteId = last ? last.noteId : '';
  for (const note of state.notes) {
    if (!note.change) {
      if (note.changeStatus === 'applied' || note.changeStatus === 'applying') note.changeStatus = 'none';
      note.appliedRevision = null;
      note.appliedAt = null;
      note.writebackId = null;
      continue;
    }
    const isTarget = note.id === lastNoteId;
    if (last && isTarget && last.status === 'applied'
      && artifactRevision === last.toRevision
      && note.change.baseRevision === last.fromRevision) {
      note.changeStatus = 'applied';
      note.appliedRevision = last.toRevision;
      if (!note.appliedAt) note.appliedAt = last.createdAt;
      note.writebackId = last.id;
      note.changeMessage = '已写回入口 HTML。';
      continue;
    }
    if (last && isTarget && last.status === 'undone' && artifactRevision === last.fromRevision) {
      note.changeStatus = 'ready';
      note.changeMessage = '已撤销上次写回，可重新应用。';
      note.appliedRevision = null;
      note.appliedAt = null;
      note.writebackId = null;
      continue;
    }
    // 过期 applied/applying：写回记录与当前修订对不上，不能当成功。
    if (note.changeStatus === 'applied' || note.changeStatus === 'applying') {
      note.changeStatus = 'conflict';
      note.changeMessage = '写回记录与当前修订不一致，请重新载入。';
      note.appliedRevision = null;
      note.appliedAt = null;
      note.writebackId = null;
      continue;
    }
    // 非目标的 ready/error 建议原样保留（其 baseRevision 可能已落后，但由用户实际点击后
    // Host 返回 WRITEBACK_BASE_STALE 时才落 conflict，不在 boot 对账里提前降级）。
  }
}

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
  let chatLineUnits = 34;
  let sessionId = '';
  let artifactId = '';
  let initialized = false;
  let version = 0;
  let postTimer = 0;
  let pending = null;
  const writebackPending = new Map();
  let requestSeq = 0;
  const listeners = new Set();

  function escapeText(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[char]));
  }

  function applyTheme(theme) {
    const resolved = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-review-theme', resolved);
    document.documentElement.style.colorScheme = resolved;
    const shell = root.querySelector('.m5d-shell');
    if (shell) shell.setAttribute('data-theme', resolved);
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
      writeback: { canUndo: false, last: null },
    };
  }

  function normalizeAnchor(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.selector !== 'string' || !raw.selector.trim()) return null;
    const selector = raw.selector.slice(0, 2000);
    const textStart = raw.textStart;
    const textEnd = raw.textEnd;
    const validOffsets = Number.isInteger(textStart) && Number.isInteger(textEnd)
      && textStart >= 0 && textEnd > textStart;
    const kind = raw.kind === 'text' || raw.kind === 'element'
      ? raw.kind : (validOffsets ? 'text' : 'element');
    return {
      selector,
      tag: typeof raw.tag === 'string' ? raw.tag.slice(0, 50) : '',
      label: typeof raw.label === 'string' && raw.label ? raw.label.slice(0, 300) : selector,
      excerpt: typeof raw.excerpt === 'string' ? raw.excerpt.slice(0, 500) : '',
      kind,
      textStart: kind === 'text' && validOffsets ? textStart : null,
      textEnd: kind === 'text' && validOffsets ? textEnd : null,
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
      const status = ['draft', 'sending', 'inserted', 'frozen', 'sent', 'waiting', 'resolved'].includes(item.status) ? item.status : 'draft';
      const change = normalizeChangeField(item.change);
      let changeStatus = ['none', 'ready', 'applying', 'applied', 'conflict', 'error'].includes(item.changeStatus) ? item.changeStatus : 'none';
      if (!change) changeStatus = 'none';
      else if (changeStatus === 'none' || changeStatus === 'applying') changeStatus = 'ready';
      // applying 是瞬态：重载/重进后不保留「正在应用…」文案，交由对账或用户重试决定。
      const changeMessage = item.changeStatus === 'applying' ? '' : (typeof item.changeMessage === 'string' ? item.changeMessage.slice(0, 2000) : '');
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
        change,
        changeStatus,
        changeMessage,
        appliedRevision: typeof item.appliedRevision === 'string' ? item.appliedRevision : null,
        appliedAt: typeof item.appliedAt === 'string' ? item.appliedAt : null,
        writebackId: typeof item.writebackId === 'string' ? item.writebackId : null,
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
        status: ['inserting', 'inserted', 'frozen', 'updating', 'sending', 'submitted', 'replied', 'error', 'error-ai'].includes(item.status) ? item.status : 'error',
        error: typeof item.error === 'string' ? item.error.slice(0, 2000) : '',
        replyCount: Number.isFinite(Number(item.replyCount)) ? Math.max(0, Math.floor(Number(item.replyCount))) : 0,
        createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
        submittedAt: typeof item.submittedAt === 'string' ? item.submittedAt : null,
        insertedAt: typeof item.insertedAt === 'string' ? item.insertedAt : null,
        repliedAt: typeof item.repliedAt === 'string' ? item.repliedAt : null,
        baseRevision: isValidBaseRevision(item.baseRevision) ? item.baseRevision : '',
      });
    }
    const latest = batches.length ? batches[batches.length - 1] : null;
    // M6g：父窗缓存的 inserted 是当前页面里仍未发送的真实批次，可以继续编辑并显式更新；
    // 瞬时态 inserting/sending 没有主机承诺，载入后不能假装仍在进行。
    if (latest && (latest.status === 'sending' || latest.status === 'inserting' || latest.status === 'updating')) {
      latest.status = 'error';
      latest.error = '评审窗重新载入，无法确认上批文字是否仍在输入框；请先查看主窗，若未放入再重新添加。';
      for (const note of notes) {
        if (latest.noteIds.includes(note.id) && ['sending', 'inserted'].includes(note.status)) note.status = 'draft';
      }
    }
    for (const note of notes) {
      if (note.status === 'sending' && !(latest && latest.noteIds.includes(note.id))) note.status = 'draft';
      if (note.status === 'inserted' && !(latest && latest.status === 'inserted' && latest.noteIds.includes(note.id))) note.status = 'draft';
      if (note.status === 'frozen' && !(latest && latest.status === 'frozen' && latest.noteIds.includes(note.id))) note.status = 'draft';
    }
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
      const editing = notes.find((note) => note.id === raw.editingId && (note.status === 'draft' || note.status === 'inserted'));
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
      writeback: normalizeWriteback(raw.writeback),
    };
  }

  function failBatch(batchId, error) {
    if (!state) return;
    const batch = state.batches.find((item) => item.id === batchId);
    if (!batch || !['inserting', 'sending', 'submitted'].includes(batch.status)) return;
    const ids = new Set(batch.noteIds);
    batch.status = 'error';
    const reason = String(error || '未放入输入框');
    batch.error = reason.indexOf('未放入输入框') === 0 ? reason : '未放入输入框：' + reason;
    for (const note of state.notes) {
      if (ids.has(note.id) && ['sending', 'inserted', 'sent'].includes(note.status)) note.status = 'draft';
    }
    state.submitting = false;
    state.notice = batch.error;
    state.noticeSeq += 1;
    notify();
    scheduleStatePost(0);
  }

  function activeInsertedBatch() {
    const batches = state && Array.isArray(state.batches) ? state.batches : [];
    for (let i = batches.length - 1; i >= 0; i -= 1) {
      if (batches[i].status === 'inserted') return batches[i];
    }
    return null;
  }

  function editableNotes() {
    return state.notes
      .filter((note) => note.status === 'draft' || note.status === 'inserted')
      .sort((a, b) => a.number - b.number);
  }

  function desiredMessage(batchId, selected, batchNumber) {
    if (!selected.length) return '';
    return buildBatchMessage(batchId, selected, {
      batchNumber,
      artifact,
      title: artifact && artifact.title,
      entryName: artifact && artifact.entryName,
      baseRevision: artifact && artifact.revision,
      chatLineUnits,
    });
  }

  function addBatchToConversation() {
    if (!state || state.submitting) return;
    if (state.batches.some((batch) => ['inserting', 'sending', 'submitted'].includes(batch.status))) {
      state.notice = '上一批仍在等待回应，请稍后再添加下一批。';
      state.noticeSeq += 1;
      notify();
      return;
    }
    const inserted = activeInsertedBatch();
    if (inserted) {
      // M6g：已入框但未发送的批次始终可继续改动；有差异时显式替换输入框里的旧块。
      const selected = editableNotes().filter((note) => note.include !== false);
      const message = desiredMessage(inserted.id, selected, inserted.number);
      const noteIds = selected.map((note) => note.id);
      const sameIds = noteIds.length === inserted.noteIds.length
        && noteIds.every((id, index) => id === inserted.noteIds[index]);
      if (message === inserted.message && sameIds) {
        state.notice = '这批批注没有新的改动。';
        state.noticeSeq += 1;
        notify();
        return;
      }
      const requestId = `req-${Date.now()}-${++requestSeq}`;
      inserted.status = 'updating';
      inserted.pendingMessage = message;
      inserted.pendingNoteIds = noteIds;
      inserted.error = '';
      state.submitting = true;
      notify();
      postToParent({ type: 'state', sessionId, artifactId, snapshot: JSON.parse(JSON.stringify(state)) });
      pending = {
        requestId,
        batchId: inserted.id,
        operation: 'update',
        timer: window.setTimeout(() => {
          if (!pending || pending.batchId !== inserted.id) return;
          pending = null;
          const current = state.batches.find((item) => item.id === inserted.id);
          if (current && current.status === 'updating') current.status = 'inserted';
          delete current?.pendingMessage;
          delete current?.pendingNoteIds;
          state.submitting = false;
          state.notice = '主窗没有确认这次更新，输入框里的原批次保持不变，可重试。';
          state.noticeSeq += 1;
          notify();
          scheduleStatePost(0);
        }, 8000),
      };
      postToParent({
        type: 'replace-draft', requestId, sessionId, artifactId, batchId: inserted.id,
        message, noteIds, batchNumber: inserted.number,
      });
      return;
    }
    const selected = state.notes
      .filter((note) => note.status === 'draft' && note.include !== false)
      .sort((a, b) => a.number - b.number);
    if (!selected.length) {
      state.notice = '没有勾选的待添加批注。';
      state.noticeSeq += 1;
      notify();
      return;
    }
    const nextNumber = state.batchSeq + 1;
    const batchId = `b-${nextNumber}`;
    const message = buildBatchMessage(batchId, selected, {
      batchNumber: nextNumber,
      artifact,
      title: artifact && artifact.title,
      entryName: artifact && artifact.entryName,
      baseRevision: artifact && artifact.revision,
      chatLineUnits,
    });
    const noteIds = selected.map((note) => note.id);
    const requestId = `req-${Date.now()}-${++requestSeq}`;
    const batch = {
      id: batchId,
      number: nextNumber,
      noteIds,
      message,
      status: 'inserting',
      error: '',
      replyCount: 0,
      createdAt: new Date().toISOString(),
      submittedAt: null,
      insertedAt: null,
      repliedAt: null,
      baseRevision: isValidBaseRevision(artifact && artifact.revision) ? artifact.revision : '',
    };
    state.submitting = true;
    state.batchSeq = nextNumber;
    state.activeBatchId = batchId;
    state.batches.push(batch);
    notify();
    // 宿主会按这份快照核对批次；先送出「添加中」快照，再发添加请求。
    postToParent({ type: 'state', sessionId, artifactId, snapshot: JSON.parse(JSON.stringify(state)) });
    pending = {
      requestId,
      batchId,
      timer: window.setTimeout(() => {
        if (!pending || pending.batchId !== batchId) return;
        pending = null;
        failBatch(batchId, '主窗没有确认文字已放入输入框，草稿已保留，请重试。');
      }, 8000),
    };
    postToParent({
      type: 'insert-draft', requestId, sessionId, artifactId, batchId, message,
    });
  }

  function onInsertResult(message) {
    if (!pending || message.requestId !== pending.requestId) return;
    window.clearTimeout(pending.timer);
    const batchId = pending.batchId;
    const operation = pending.operation || 'insert';
    pending = null;
    if (message.ok) {
      state.submitting = false;
      const batch = state.batches.find((item) => item.id === batchId);
      if (operation === 'update') {
        if (batch && batch.status === 'updating') {
          batch.message = typeof batch.pendingMessage === 'string' ? batch.pendingMessage : batch.message;
          batch.noteIds = Array.isArray(batch.pendingNoteIds) ? batch.pendingNoteIds : batch.noteIds;
          batch.status = 'inserted';
          batch.insertedAt = new Date().toISOString();
          batch.error = '';
          delete batch.pendingMessage;
          delete batch.pendingNoteIds;
          for (const note of state.notes) {
            if (batch.noteIds.includes(note.id) && note.status === 'draft') note.status = 'inserted';
            if (!batch.noteIds.includes(note.id) && note.status === 'inserted') note.status = 'draft';
          }
          state.notice = batch.noteIds.length
            ? `第 ${batch.number} 批已原地更新到输入框，仍未发送；请到主窗确认后手动发送。`
            : `第 ${batch.number} 批已从输入框移除，批注保留在待添加栏。`;
          state.noticeSeq += 1;
        }
        notify();
        scheduleStatePost(0);
        return;
      }
      if (batch && batch.status === 'inserting') {
        batch.status = 'inserted';
        batch.insertedAt = new Date().toISOString();
        batch.error = '';
        for (const note of state.notes) {
          if (batch.noteIds.includes(note.id) && note.status === 'draft') note.status = 'inserted';
        }
        state.notice = `第 ${batch.number} 批已放入输入框，尚未发送；请到主窗确认后手动发送。`;
        state.noticeSeq += 1;
      }
      notify();
      scheduleStatePost(0);
    } else {
      if (operation === 'update') {
        const batch = state.batches.find((item) => item.id === batchId);
        const manual = message.code === 'manual-edit';
        if (batch && batch.status === 'updating') {
          batch.status = manual ? 'frozen' : 'inserted';
          batch.error = message.error || '';
          if (manual) {
            for (const note of state.notes) {
              if (batch.noteIds.includes(note.id) && note.status === 'inserted') note.status = 'frozen';
            }
          }
          delete batch.pendingMessage;
          delete batch.pendingNoteIds;
        }
        state.submitting = false;
        state.notice = manual
          ? '这一批已被手动改动，已冻结为只读。请直接在主窗输入框里编辑并发送。'
          : (message.error || '主窗没有接受本次更新') + '；输入框里的原批次保持不变，可重试。';
        state.noticeSeq += 1;
        notify();
        scheduleStatePost(0);
        return;
      }
      failBatch(batchId, message.error || '宿主没有接受本次添加');
    }
  }

  function requestApply(noteId) {
    if (!state) return;
    const note = state.notes.find((item) => item.id === noteId);
    if (!note || !note.change || note.changeStatus === 'applying') return;
    const requestId = `wb-apply-${Date.now()}-${++requestSeq}`;
    note.changeStatus = 'applying';
    note.changeMessage = '正在应用改稿建议，将只改入口 HTML，可撤销。';
    notify();
    scheduleStatePost(0);
    writebackPending.set(requestId, {
      operation: 'apply',
      noteId,
      timer: window.setTimeout(() => {
        if (!writebackPending.has(requestId)) return;
        writebackPending.delete(requestId);
        const current = state.notes.find((item) => item.id === noteId);
        if (current) { current.changeStatus = 'error'; current.changeMessage = '写回请求超时，请重试。'; }
        notify();
        scheduleStatePost(0);
      }, 15000),
    });
    postToParent({ type: 'writeback-apply', requestId, sessionId, artifactId, noteId });
  }

  function requestUndo() {
    if (!state || !state.writeback || !state.writeback.canUndo || !state.writeback.last) return;
    const writebackId = state.writeback.last.id;
    const noteId = state.writeback.last.noteId;
    const requestId = `wb-undo-${Date.now()}-${++requestSeq}`;
    writebackPending.set(requestId, {
      operation: 'undo',
      noteId,
      timer: window.setTimeout(() => {
        if (!writebackPending.has(requestId)) return;
        writebackPending.delete(requestId);
        state.notice = '撤销请求超时，请重试。';
        state.noticeSeq += 1;
        notify();
        scheduleStatePost(0);
      }, 15000),
    });
    postToParent({ type: 'writeback-undo', requestId, sessionId, artifactId, writebackId });
  }

  function onWritebackResult(message) {
    const requestId = typeof message.requestId === 'string' ? message.requestId : '';
    const pendingReq = writebackPending.get(requestId);
    if (!pendingReq) return;
    window.clearTimeout(pendingReq.timer);
    writebackPending.delete(requestId);
    const noteId = (message.patch && message.patch.noteId) || message.noteId || (pendingReq && pendingReq.noteId) || '';
    const note = noteId ? state.notes.find((item) => item.id === noteId) : null;
    if (message.patch && typeof message.patch === 'object' && note) {
      if (['none', 'ready', 'applying', 'applied', 'conflict', 'error'].includes(message.patch.changeStatus)) note.changeStatus = message.patch.changeStatus;
      if (typeof message.patch.changeMessage === 'string') note.changeMessage = message.patch.changeMessage.slice(0, 2000);
      if (Object.prototype.hasOwnProperty.call(message.patch, 'appliedRevision')) note.appliedRevision = typeof message.patch.appliedRevision === 'string' ? message.patch.appliedRevision : null;
      if (Object.prototype.hasOwnProperty.call(message.patch, 'appliedAt')) note.appliedAt = typeof message.patch.appliedAt === 'string' ? message.patch.appliedAt : null;
      if (Object.prototype.hasOwnProperty.call(message.patch, 'writebackId')) note.writebackId = typeof message.patch.writebackId === 'string' ? message.patch.writebackId : null;
      if (message.patch.change) note.change = normalizeChangeField(message.patch.change);
    } else if (!message.ok && note && pendingReq.operation === 'apply') {
      const code = message.errorCode || '';
      note.changeStatus = (code === 'WRITEBACK_BASE_STALE' || code === 'WRITEBACK_CONFLICT') ? 'conflict' : 'error';
      note.changeMessage = (message.error || '写回失败，请重试。').slice(0, 2000);
    }
    if (message.writeback && typeof message.writeback === 'object') {
      state.writeback = normalizeWriteback(message.writeback);
    }
    if (message.ok) {
      // 记录评审端已知的当前成果修订，供展示层区分「待应用」与「基于旧修订」。
      const last = state.writeback && state.writeback.last;
      if (pendingReq.operation === 'apply') {
        const applied = message.patch && typeof message.patch.appliedRevision === 'string'
          ? message.patch.appliedRevision : (last && last.toRevision);
        if (typeof applied === 'string' && applied) state.currentRevision = applied;
      } else if (pendingReq.operation === 'undo') {
        if (last && typeof last.fromRevision === 'string' && last.fromRevision) state.currentRevision = last.fromRevision;
      }
    }
    if (!message.ok && pendingReq.operation === 'undo') {
      state.notice = (message.error || '撤销失败，未改写回状态。').slice(0, 1000);
      state.noticeSeq += 1;
    }
    notify();
    scheduleStatePost(0);
  }

  function createNoteFromHost(rawAnchor, rawComment) {
    if (!state) return false;
    const anchor = normalizeAnchor(rawAnchor);
    const comment = typeof rawComment === 'string' ? rawComment.trim().slice(0, 20000) : '';
    if (!anchor || !comment) return false;
    const number = state.nextNumber;
    const note = {
      id: `n-${state.generation}-${number}`,
      number,
      anchor: { ...anchor },
      targetId: anchor.selector,
      label: anchor.label,
      comment,
      status: 'draft',
      include: true,
      reply: null,
      replyReceivedAt: null,
    };
    state.nextNumber += 1;
    state.notes.push(note);
    state.composer = null;
    state.selectedId = note.id;
    notify();
    scheduleStatePost(0);
    return true;
  }

  function boot(message) {
    if (initialized) return;
    if (!message || !message.artifact || typeof message.artifactUrl !== 'string' || typeof message.artifactUrl !== 'string') return;
    sessionId = typeof message.sessionId === 'string' ? message.sessionId : '';
    artifactId = message.artifact && typeof message.artifact.id === 'string' ? message.artifact.id : '';
    artifact = message.artifact;
    artifactUrl = message.artifactUrl;
    versionLabel = typeof message.versionLabel === 'string' ? message.versionLabel : '';
    chatLineUnits = Number.isFinite(Number(message.chatLineUnits))
      ? Math.max(16, Math.floor(Number(message.chatLineUnits))) : 34;
    state = normalizeSnapshot(message.snapshot);
    applyTheme(message.theme);
    const artifactRevision = message.artifact && typeof message.artifact.revision === 'string' ? message.artifact.revision : '';
    state.currentRevision = artifactRevision;
    // 对账：父缓存(snapshot) 与 m2 轮询(message.writeback) 任一已更新都不回退；空 wrapper 不覆盖非空。
    const m2Writeback = message.writeback && typeof message.writeback === 'object' ? normalizeWriteback(message.writeback) : null;
    const artifactWriteback = message.artifact && message.artifact.writeback && typeof message.artifact.writeback === 'object' ? normalizeWriteback(message.artifact.writeback) : null;
    let mergedWriteback = state.writeback;
    if (m2Writeback) mergedWriteback = pickNewerWriteback(mergedWriteback, m2Writeback);
    if (artifactWriteback) mergedWriteback = pickNewerWriteback(mergedWriteback, artifactWriteback);
    state.writeback = mergedWriteback;
    reconcileWritebackNotes(state, artifactRevision);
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
      addBatchToConversation,
      requestApply,
      requestUndo,
      /** 把批注栏的「看这一条」请求交给宿主，由宿主定位共享案台里的锚点。 */
      revealAnchor(noteId, selector) {
        postToParent({ type: 'reveal-anchor', sessionId, artifactId, noteId, selector });
      },
      /** 批注栏把当前可见卡片的几何报给宿主，供跨帧连线使用（坐标相对本 iframe）。 */
      reportRailGeometry(cards) {
        postToParent({ type: 'rail-geometry', sessionId, artifactId, cards });
      },
      /** 联动双窗 / 索引聚焦是呈现形态；宿主用它决定连线层级。 */
      reportRailMode(mode) {
        postToParent({ type: 'rail-mode', sessionId, artifactId, mode: mode === 'focus' ? 'focus' : 'linked' });
      },
      /** 空状态「开始批注」：请宿主把成果壳切到批注模式。 */
      enterAnnotate() {
        postToParent({ type: 'enter-annotate', sessionId, artifactId });
      },
      /** 右栏批注输入完成（保存或取消）后通知宿主清理成果壳选区。 */
      composerDone(outcome) {
        postToParent({ type: 'composer-done', sessionId, artifactId, outcome: outcome === 'saved' ? 'saved' : 'cancelled' });
      },
    };
    try {
      app = createReviewApp(root, bridge);
      initialized = true;
      if (app && typeof app.setRailAnchors === 'function') {
        app.setRailAnchors(message.railAnchors, message.railLayout);
      }
      if (app && typeof app.setArtifactMode === 'function') {
        app.setArtifactMode(message.uiMode);
      }
      // 首次 boot 的 applyTheme 发生在 app 挂载前；挂载后立即补写一次 shell[data-theme]，避免初始无批注时属性缺失。
      applyTheme(document.documentElement.getAttribute('data-review-theme'));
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
    if (message.type === 'theme') { applyTheme(message.theme); return; }
    if (message.type === 'ui-mode') {
      if (app && typeof app.setArtifactMode === 'function') app.setArtifactMode(message.uiMode || message.mode);
      return;
    }
    if (message.type === 'rail-anchors') {
      if (app && typeof app.setRailAnchors === 'function') app.setRailAnchors(message.anchors, message.layout);
      return;
    }
    if (message.type === 'open-composer' && message.artifactId === artifactId && message.sessionId === sessionId) {
      if (!state) return;
      const anchor = normalizeAnchor(message.anchor);
      if (!anchor) return;
      const previous = state.composer && typeof state.composer === 'object' ? state.composer : null;
      const previousAnchor = previous && previous.anchor && typeof previous.anchor === 'object' ? previous.anchor : null;
      const sameAnchor = Boolean(previousAnchor)
        && previousAnchor.selector === anchor.selector
        && previousAnchor.kind === anchor.kind
        && previousAnchor.textStart === anchor.textStart
        && previousAnchor.textEnd === anchor.textEnd;
      state.composer = {
        anchor,
        text: sameAnchor && typeof previous.text === 'string' ? previous.text : '',
        error: '',
      };
      state.selectedId = null;
      notify();
      scheduleStatePost(0);
      if (app && typeof app.focusComposerInput === 'function') app.focusComposerInput();
      return;
    }
    if (message.type === 'chat-metrics') {
      chatLineUnits = Number.isFinite(Number(message.chatLineUnits))
        ? Math.max(16, Math.floor(Number(message.chatLineUnits))) : chatLineUnits;
      return;
    }
    if (message.type === 'insert-result') { onInsertResult(message); return; }
    if (message.type === 'writeback-result') { onWritebackResult(message); return; }
    if (message.type === 'create-note' && message.artifactId === artifactId && message.sessionId === sessionId) {
      createNoteFromHost(message.anchor, message.comment);
      return;
    }
    if (message.type === 'select-note' && message.artifactId === artifactId && message.sessionId === sessionId) {
      if (state && state.notes.some((note) => note.id === message.noteId)) {
        state.selectedId = message.noteId;
        notify();
        scheduleStatePost(0);
        if (app && typeof app.selectNote === 'function') app.selectNote(message.noteId, { reveal: message.reveal || '' });
      }
      return;
    }
    // M6d：父窗无法直接读取跨 origin 子帧；由本壳临时解除拉伸量出批注栏自然高度。
    if (message.type === 'measure-layer') {
      const shell = root.querySelector('.m5d-shell.drawer-only');
      const rail = shell ? shell.querySelector('.notes-rail') : null;
      if (!shell || !rail || message.artifactId !== artifactId || message.sessionId !== sessionId) {
        postToParent({ type: 'measure-layer-result', requestId: message.requestId, ok: false, naturalHeight: 0 });
        return;
      }
      shell.setAttribute('data-measure', 'true');
      let naturalHeight = 0;
      try { naturalHeight = rail.getBoundingClientRect().height; }
      finally { shell.removeAttribute('data-measure'); }
      postToParent({ type: 'measure-layer-result', requestId: message.requestId,
        ok: Number.isFinite(naturalHeight) && naturalHeight > 0, naturalHeight });
      return;
    }
    if (message.type === 'add-batch' && message.artifactId === artifactId && message.sessionId === sessionId) {
      // M6g：底部工具条经 M2 转发到这里执行既有 addBatchToConversation；只入框或更新，绝不发送。
      addBatchToConversation();
      return;
    }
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
