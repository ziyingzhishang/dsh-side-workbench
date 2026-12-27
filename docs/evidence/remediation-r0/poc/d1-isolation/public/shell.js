// 受信任评审壳（模拟 DSH 的受信任 UI）。
// 产物在本壳的隔离 iframe 内；其 DOM 与全局永远不可读。
// 本壳只接受受信任 Host 的状态，以及来自当前产物 iframe 的受限选区/滚动消息。
(() => {
  'use strict';
  const shellOrigin = location.origin;
  const hostOrigin = document.querySelector('meta[name="host-origin"]').content;
  const HOST_CHANNEL = 'wb-poc-host';
  const BRIDGE_CHANNEL = 'wb-poc-bridge';
  const artifactFrame = document.getElementById('artifact-frame');
  const statusEl = document.getElementById('shell-status');
  const selectionKind = document.getElementById('selection-kind');
  const selectionText = document.getElementById('selection-text');
  const commentInput = document.getElementById('comment');
  const addNoteButton = document.getElementById('add-note');
  const notesCount = document.getElementById('notes-count');
  const notesEmpty = document.getElementById('notes-empty');
  const notesList = document.getElementById('notes-list');
  const stageEmpty = document.getElementById('stage-empty');
  const scrollPosition = document.getElementById('scroll-position');

  const state = {
    revision: '',
    artifactUrl: null,
    artifactOrigin: null,
    artifactReady: false,
    notes: [],
    applied: [],
    pendingApply: null,
    selection: null,
    lastScrollY: null,
  };
  const securityLog = [];
  let lastRejectedSelectionAt = 0;

  // 仅用于证明跨源产物无法读取受信任壳全局；不是秘密存储。
  window.__pocShellSecret = 'shell-only-7f6f2f1c';

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function addSecurity(entry) {
    securityLog.push({ at: Date.now(), ...entry });
    if (securityLog.length > 200) securityLog.shift();
  }

  function describeMessage(data) {
    if (!data || typeof data !== 'object') return { type: typeof data };
    return {
      channel: typeof data.channel === 'string' ? data.channel.slice(0, 80) : null,
      type: typeof data.type === 'string' ? data.type.slice(0, 80) : null,
    };
  }

  function postToHost(type, extra) {
    window.parent.postMessage({ channel: HOST_CHANNEL, type, ...extra }, hostOrigin);
  }

  function postToArtifact(type, extra) {
    if (!state.artifactOrigin || !artifactFrame.contentWindow) return false;
    try {
      artifactFrame.contentWindow.postMessage(
        { channel: BRIDGE_CHANNEL, type, ...extra },
        state.artifactOrigin,
      );
      return true;
    } catch {
      return false;
    }
  }

  function normalizeSelection(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.kind !== 'element' && raw.kind !== 'text') return null;
    const selector = typeof raw.selector === 'string' ? raw.selector.slice(0, 300) : '';
    const text = typeof raw.text === 'string' ? raw.text.slice(0, 1000) : '';
    const tag = typeof raw.tag === 'string' ? raw.tag.slice(0, 32) : null;
    if (!selector || !text) return null;
    return { kind: raw.kind, selector, text, tag };
  }

  function normalizeNote(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = typeof raw.id === 'string' && /^n[0-9]+$/.test(raw.id) ? raw.id : '';
    const selection = normalizeSelection(raw.selection);
    const comment = typeof raw.comment === 'string' ? raw.comment.slice(0, 2000) : '';
    if (!id || !selection || !comment) return null;
    return {
      id,
      number: Number.isInteger(raw.number) ? raw.number : 0,
      selection,
      comment,
    };
  }

  function setArtifactUrl(raw) {
    if (typeof raw !== 'string' || !raw) return;
    let url;
    try { url = new URL(raw); } catch { return; }
    if (url.origin === shellOrigin || url.origin === hostOrigin) {
      addSecurity({ kind: 'rejected-artifact-url', origin: url.origin });
      return;
    }
    if (!url.hostname.startsWith('a-') || url.port !== location.port) {
      addSecurity({ kind: 'rejected-artifact-host', host: url.host });
      return;
    }
    if (state.artifactOrigin === url.origin && artifactFrame.src === url.href) return;
    state.artifactOrigin = url.origin;
    state.artifactUrl = url.href;
    state.artifactReady = false;
    state.lastScrollY = null;
    stageEmpty.hidden = true;
    artifactFrame.src = url.href;
  }

  function updateSelectionUi() {
    const selection = state.selection;
    addNoteButton.disabled = !selection;
    if (!selection) {
      selectionKind.textContent = '无';
      selectionText.textContent = '在产物中点选元素或拖选文字；选区数据只作为不可信数据接收。';
      return;
    }
    selectionKind.textContent = selection.kind === 'text' ? '文字' : '元素';
    selectionText.textContent = selection.text;
  }

  function updateScrollUi() {
    scrollPosition.textContent = state.lastScrollY == null ? '—' : `${Math.round(state.lastScrollY)} px`;
  }

  function noteStatus(note) {
    if (state.applied.includes(note.id)) return { label: '已写入', className: 'applied' };
    if (state.pendingApply === note.id) return { label: '等待 Host 确认', className: 'pending' };
    return { label: '待写回', className: '' };
  }

  function renderNotes() {
    notesCount.textContent = String(state.notes.length);
    notesEmpty.hidden = state.notes.length > 0;
    notesList.replaceChildren();
    for (const note of state.notes) {
      const status = noteStatus(note);
      const article = document.createElement('article');
      article.className = `note ${status.className}`.trim();
      article.dataset.noteId = note.id;

      const head = document.createElement('div');
      head.className = 'note-head';
      const number = document.createElement('span');
      number.className = 'note-number';
      number.textContent = `#${note.number || note.id}`;
      const kind = document.createElement('span');
      kind.className = 'pill';
      kind.textContent = note.selection.kind === 'text' ? '文字' : '元素';
      const statusEl = document.createElement('span');
      statusEl.className = 'note-status';
      statusEl.textContent = status.label;
      head.append(number, kind, statusEl);

      const excerpt = document.createElement('p');
      excerpt.className = 'note-excerpt';
      excerpt.textContent = note.selection.kind === 'element' ? `<${note.selection.tag || 'element'}> ${note.selection.text}` : note.selection.text;
      const comment = document.createElement('p');
      comment.className = 'note-comment';
      comment.textContent = note.comment;

      const actions = document.createElement('div');
      actions.className = 'note-actions';
      const focus = document.createElement('button');
      focus.type = 'button';
      focus.dataset.action = 'focus';
      focus.dataset.noteId = note.id;
      focus.textContent = '定位';
      const apply = document.createElement('button');
      apply.type = 'button';
      apply.dataset.action = 'apply';
      apply.dataset.noteId = note.id;
      apply.textContent = state.pendingApply === note.id ? '等待 Host 确认' : '申请写回';
      apply.disabled = state.applied.includes(note.id) || state.pendingApply === note.id;
      actions.append(focus, apply);

      article.append(head, excerpt, comment, actions);
      notesList.append(article);
    }
  }

  function render() {
    renderNotes();
    updateSelectionUi();
    updateScrollUi();
    if (!state.artifactUrl) {
      statusEl.textContent = '等待 Host 状态…';
      stageEmpty.hidden = false;
      return;
    }
    if (state.pendingApply) {
      statusEl.textContent = `等待 Host 确认写入 ${state.pendingApply}；本壳不能确认。`;
    } else if (state.notes.length) {
      statusEl.textContent = `Host 已同步 ${state.notes.length} 条批注，修订 ${state.revision || '—'}`;
    } else {
      statusEl.textContent = `已连接 Host，修订 ${state.revision || '—'}`;
    }
  }

  function sendHighlights() {
    if (!state.artifactReady) return;
    postToArtifact('highlight', {
      notes: state.notes.map((note) => ({
        id: note.id,
        number: note.number || 0,
        selector: note.selection.selector,
      })),
    });
  }

  function handleHostMessage(data) {
    if (!data || typeof data !== 'object' || data.channel !== HOST_CHANNEL) {
      addSecurity({ kind: 'unexpected-host-channel', ...describeMessage(data), origin: hostOrigin });
      return;
    }
    if (data.type !== 'state') {
      addSecurity({ kind: 'unexpected-host-type', ...describeMessage(data), origin: hostOrigin });
      return;
    }
    const incoming = data.state;
    if (!incoming || typeof incoming !== 'object') return;
    state.revision = typeof incoming.revision === 'string' ? incoming.revision : state.revision;
    state.notes = Array.isArray(incoming.notes) ? incoming.notes.map(normalizeNote).filter(Boolean) : [];
    state.applied = Array.isArray(incoming.applied) ? incoming.applied.filter((id) => typeof id === 'string') : [];
    state.pendingApply = typeof incoming.pendingApply === 'string' ? incoming.pendingApply : null;
    if (typeof incoming.artifactUrl === 'string') setArtifactUrl(incoming.artifactUrl);
    render();
    sendHighlights();
  }

  function handleBridgeMessage(data) {
    if (!data || typeof data !== 'object' || data.channel !== BRIDGE_CHANNEL) {
      addSecurity({ kind: 'unexpected-artifact-channel', ...describeMessage(data), origin: state.artifactOrigin });
      return;
    }
    if (data.type === 'ready') {
      state.artifactReady = true;
      sendHighlights();
      return;
    }
    if (data.type === 'selection') {
      const selection = normalizeSelection(data);
      if (!selection) {
        const now = Date.now();
        if (now - lastRejectedSelectionAt > 500) {
          lastRejectedSelectionAt = now;
          addSecurity({ kind: 'invalid-selection', origin: state.artifactOrigin });
        }
        return;
      }
      state.selection = selection;
      addNoteButton.disabled = false;
      selectionKind.textContent = selection.kind === 'text' ? '文字' : '元素';
      selectionText.textContent = selection.text;
      return;
    }
    if (data.type === 'scroll') {
      if (typeof data.scrollY === 'number' && Number.isFinite(data.scrollY)) {
        state.lastScrollY = data.scrollY;
        updateScrollUi();
      }
      return;
    }
    addSecurity({ kind: 'unknown-artifact-type', ...describeMessage(data), origin: state.artifactOrigin });
  }

  window.addEventListener('message', (event) => {
    if (event.source === window.parent && event.origin === hostOrigin) {
      handleHostMessage(event.data);
      return;
    }
    if (event.source === artifactFrame.contentWindow) {
      if (!state.artifactOrigin || event.origin !== state.artifactOrigin) {
        addSecurity({ kind: 'unexpected-artifact-origin', origin: event.origin || '(none)', ...describeMessage(event.data) });
        return;
      }
      handleBridgeMessage(event.data);
      return;
    }
    addSecurity({ kind: 'unexpected-message-source', origin: event.origin || '(none)', ...describeMessage(event.data) });
  });

  addNoteButton.addEventListener('click', () => {
    if (!state.selection) return;
    const comment = commentInput.value.trim().slice(0, 2000);
    if (!comment) {
      statusEl.textContent = '请先填写批注内容。';
      return;
    }
    postToHost('create-note', { selection: state.selection, comment });
    state.selection = null;
    updateSelectionUi();
    statusEl.textContent = '已把选区与批注交给 Host 登记…';
  });

  notesList.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest('button[data-action]') : null;
    if (!target) return;
    const noteId = target.dataset.noteId || '';
    const note = state.notes.find((item) => item.id === noteId);
    if (!note) return;
    if (target.dataset.action === 'focus') {
      postToArtifact('scroll-to', { selector: note.selection.selector, noteId });
      return;
    }
    if (target.dataset.action === 'apply') {
      postToHost('request-apply', { noteId });
      statusEl.textContent = `已请求 Host 确认写入 ${noteId}…`;
    }
  });

  render();
  postToHost('hello', { from: shellOrigin });

  window.__shellPoc = Object.freeze({
    getState: () => clone({
      ...state,
      securityLogCount: securityLog.length,
    }),
    getSecurityLog: () => clone(securityLog),
    origins: Object.freeze({ shellOrigin, hostOrigin }),
  });
})();
