// 受信任 Host（模拟 DSH 的 Host 所有权确认与最小状态）。
// 只接受受信任壳 iframe 的 origin + source；写回 API 仅由本页的真实按钮触发。
(() => {
  'use strict';
  const hostOrigin = location.origin;
  const shellFrame = document.getElementById('shell-frame');
  const shellUrl = shellFrame.dataset.src;
  const shellOrigin = new URL(shellUrl).origin;
  const artifactUrl = document.querySelector('meta[name="artifact-url"]').content;
  const actionToken = document.querySelector('meta[name="host-action-token"]').content;
  const HOST_CHANNEL = 'wb-poc-host';
  const statusEl = document.getElementById('host-status');
  const confirmBar = document.getElementById('host-confirm');
  const confirmText = document.getElementById('host-confirm-text');
  const confirmButton = document.getElementById('host-confirm-apply');
  const cancelButton = document.getElementById('host-confirm-cancel');
  let noteSeq = 0;

  const state = {
    revision: 'rev-poc-1',
    artifactUrl,
    notes: [],
    applied: [],
    pendingApply: null,
    lastError: null,
  };
  const securityLog = [];
  let shellConnected = false;

  function cloneState() {
    return JSON.parse(JSON.stringify(state));
  }

  function addSecurity(entry) {
    securityLog.push({ at: Date.now(), ...entry });
    if (securityLog.length > 100) securityLog.shift();
  }

  function describeMessage(data) {
    if (!data || typeof data !== 'object') return { type: typeof data };
    return {
      channel: typeof data.channel === 'string' ? data.channel.slice(0, 80) : null,
      type: typeof data.type === 'string' ? data.type.slice(0, 80) : null,
    };
  }

  function normalizeSelection(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const kind = raw.kind;
    if (kind !== 'element' && kind !== 'text') return null;
    const selector = typeof raw.selector === 'string' ? raw.selector.slice(0, 300) : '';
    const text = typeof raw.text === 'string' ? raw.text.slice(0, 1000) : '';
    const tag = typeof raw.tag === 'string' ? raw.tag.slice(0, 32) : null;
    if (!selector || !text) return null;
    return { kind, selector, text, tag };
  }

  function render() {
    if (state.pendingApply) {
      confirmBar.hidden = false;
      confirmText.textContent = `将写入批注 ${state.pendingApply}（入口 HTML，baseRevision ${state.revision}）`;
      statusEl.textContent = '等待 Host 所有权确认';
    } else {
      confirmBar.hidden = true;
      confirmText.textContent = '';
      statusEl.textContent = state.lastError
        ? `写回失败：${state.lastError}`
        : state.notes.length
          ? `已登记 ${state.notes.length} 条批注；等待受信任壳操作`
          : '受信任壳已连接';
    }
  }

  function postState() {
    if (!shellFrame.contentWindow) return;
    shellFrame.contentWindow.postMessage(
      { channel: HOST_CHANNEL, type: 'state', state: cloneState() },
      shellOrigin,
    );
  }

  function handleTrustedMessage(data) {
    if (!data || typeof data !== 'object' || data.channel !== HOST_CHANNEL) {
      addSecurity({ kind: 'unexpected-trusted-channel', ...describeMessage(data), origin: shellOrigin });
      return;
    }
    if (data.type === 'hello') {
      shellConnected = true;
      render();
      postState();
      return;
    }
    if (data.type === 'create-note') {
      const selection = normalizeSelection(data.selection);
      const comment = typeof data.comment === 'string' ? data.comment.trim().slice(0, 2000) : '';
      if (!selection || !comment) {
        addSecurity({ kind: 'invalid-create-note', origin: shellOrigin });
        return;
      }
      noteSeq += 1;
      state.notes.push({
        id: `n${noteSeq}`,
        number: noteSeq,
        selection,
        comment,
        createdAt: new Date().toISOString(),
      });
      state.lastError = null;
      render();
      postState();
      return;
    }
    if (data.type === 'request-apply') {
      const noteId = typeof data.noteId === 'string' ? data.noteId : '';
      const note = state.notes.find((item) => item.id === noteId);
      if (!note) {
        addSecurity({ kind: 'request-apply-unknown-note', noteId, origin: shellOrigin });
        return;
      }
      if (state.applied.includes(noteId)) {
        addSecurity({ kind: 'request-apply-already-applied', noteId, origin: shellOrigin });
        return;
      }
      state.pendingApply = noteId;
      state.lastError = null;
      render();
      postState();
      return;
    }
    addSecurity({ kind: 'unknown-trusted-type', type: String(data.type).slice(0, 80), origin: shellOrigin });
  }

  window.addEventListener('message', (event) => {
    if (event.source !== shellFrame.contentWindow || event.origin !== shellOrigin) {
      addSecurity({
        kind: 'unexpected-source-or-origin',
        origin: event.origin || '(none)',
        ...describeMessage(event.data),
      });
      return;
    }
    handleTrustedMessage(event.data);
  });

  confirmButton.addEventListener('click', async () => {
    if (!state.pendingApply) return;
    const noteId = state.pendingApply;
    confirmButton.disabled = true;
    try {
      const response = await fetch('/api/apply', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-host-token': actionToken,
        },
        body: JSON.stringify({ noteId, baseRevision: state.revision }),
      });
      let payload = null;
      try { payload = await response.json(); } catch { /* ignore non-JSON */ }
      if (!response.ok || !payload || payload.ok !== true) {
        throw new Error((payload && payload.error) || `HTTP ${response.status}`);
      }
      state.applied.push(noteId);
      state.pendingApply = null;
      state.lastError = null;
      if (typeof payload.revision === 'string') state.revision = payload.revision;
    } catch (error) {
      state.lastError = String(error && error.message || error || 'writeback failed');
    } finally {
      confirmButton.disabled = false;
      render();
      postState();
    }
  });

  cancelButton.addEventListener('click', () => {
    state.pendingApply = null;
    render();
    postState();
  });

  shellFrame.addEventListener('load', () => {
    if (!shellConnected) statusEl.textContent = '受信任壳加载中…';
  });

  // 先装 listener，再挂 iframe，避免 shell 的 hello 早于 Host listener。
  shellFrame.src = shellUrl;
  render();

  window.__hostPoc = Object.freeze({
    getState: cloneState,
    getSecurityLog: () => JSON.parse(JSON.stringify(securityLog)),
    origins: Object.freeze({ hostOrigin, shellOrigin, artifactOrigin: new URL(artifactUrl).origin }),
  });
})();
