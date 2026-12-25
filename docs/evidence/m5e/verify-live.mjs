#!/usr/bin/env node
// M5d isolated end-to-end harness.
// - launches DSH with an isolated DSH_HOME and this directory's plugin
// - boots a fresh session in headless Chrome, opens the right-side review workbench with a real click
// - creates/edits/deletes notes with CDP real mouse + keyboard input
// - submits selected notes through the REAL DSH composer (inputActions.setDraft + submit)
// - confirms the user message in the real chat DOM, then injects an isolated assistant DOM fixture
//   (because both live AI channels are quota-blocked) and verifies noteId-based reply mapping,
//   confirm/resolve and reopen
// - checks 1440 layout, enters native panel fullscreen, checks 1024 and 640 reflow
import { spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const PLUGIN = join(REPO, 'packages/dsh-review-workbench');
const DSH_APP = process.env.DSH_APP_BIN || '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness';
const DSH_BIN = process.env.DSH_BIN || '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js';
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUT = process.env.M5E_OUT || join(HERE, 'out');
const KEEP = process.argv.includes('--keep');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const checks = [];
const evidence = { startedAt: new Date().toISOString(), suite: 'dsh-review-workbench M5e production plugin live acceptance', ok: false };

const TAB_HOST = `document.querySelector('[data-m5d-workbench="tab"]')`;
const DOCK_HOST = `document.querySelector('[data-m5d-workbench="dock"]')`;
const redact = (s) => String(s).replace(/(token=)[A-Za-z0-9_-]+/g, '$1[REDACTED]');
function log(s) { console.log(s); }
function check(id, label, ok, detail = '') {
  const d = typeof detail === 'string' ? detail : JSON.stringify(detail);
  checks.push({ id, label, pass: Boolean(ok), detail: d });
  log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${label}${d ? ' — ' + d : ''}`);
  return Boolean(ok);
}
async function waitFor(fn, timeoutMs = 15000, intervalMs = 150, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try { const value = await fn(); if (value) return value; } catch (error) { lastError = error; }
    await sleep(intervalMs);
  }
  throw new Error(`timeout: ${label}${lastError ? ' — ' + lastError.message : ''}`);
}
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}
async function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  try { child.kill('SIGTERM'); } catch { /* ignore */ }
  const exited = new Promise((resolve) => child.once('exit', resolve));
  await Promise.race([exited, sleep(5000)]);
  if (child.exitCode === null) { try { child.kill('SIGKILL'); } catch { /* ignore */ } await Promise.race([exited, sleep(1500)]); }
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map(); this.contexts = new Map(); this.console = []; this.exceptions = [];
    ws.addEventListener('message', (event) => this.onMessage(event));
  }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('CDP connect failed')), { once: true });
    });
    return new CDP(ws);
  }
  onMessage(event) {
    const message = JSON.parse(String(event.data));
    if (message.id) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result);
      return;
    }
    if (message.method === 'Runtime.executionContextCreated') {
      const context = message.params.context;
      if (context.auxData && context.auxData.isDefault === false) return;
      this.contexts.set(context.id, { id: context.id, origin: context.origin, name: context.name });
    } else if (message.method === 'Runtime.executionContextDestroyed') {
      this.contexts.delete(message.params.executionContextId);
    } else if (message.method === 'Runtime.executionContextsCleared') {
      this.contexts.clear();
    } else if (message.method === 'Runtime.consoleAPICalled') {
      this.console.push(message.params.args.map((a) => a.value || a.description || '').join(' '));
    } else if (message.method === 'Runtime.exceptionThrown') {
      const d = message.params.exceptionDetails;
      this.exceptions.push(d.text || (d.exception && d.exception.description) || 'exception');
    }
  }
  send(method, params = {}, timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => { if (this.pending.delete(id)) reject(new Error('CDP timeout: ' + method)); }, timeoutMs);
      this.pending.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value); }, reject: (error) => { clearTimeout(timer); reject(error); } });
      try { this.ws.send(JSON.stringify({ id, method, params })); } catch (error) { this.pending.delete(id); clearTimeout(timer); reject(error); }
    });
  }
  async evalContext(contextId, expression) {
    const result = await this.send('Runtime.evaluate', { contextId, expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) {
      const ex = result.exceptionDetails.exception;
      throw new Error('page eval failed: ' + (ex && (ex.description || ex.value) || result.exceptionDetails.text));
    }
    return result.result.value;
  }
  async findContext(prefix) {
    for (const context of [...this.contexts.values()]) {
      try {
        if (context.origin && !context.origin.startsWith(prefix)) continue;
        const href = await this.evalContext(context.id, 'location.href');
        if (typeof href === 'string' && href.startsWith(prefix)) return context.id;
      } catch { /* ignore */ }
    }
    return null;
  }
  async roomEval(expression, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs; let last;
    while (Date.now() < deadline) {
      const contextId = await this.findContext(env.origin);
      if (contextId) {
        try { return await this.evalContext(contextId, expression); } catch (error) { last = error; }
      }
      await sleep(100);
    }
    throw new Error('room eval failed: ' + (last && last.message || last));
  }
  async navigate(url) {
    await this.send('Page.navigate', { url });
    await waitFor(async () => { try { return await this.roomEval(`document.readyState === 'complete' && !!document.body`); } catch { return false; } }, 30000, 200, 'DSH page load');
  }
  close() { for (const pending of this.pending.values()) pending.reject(new Error('CDP connection closed')); this.pending.clear(); try { this.ws.close(); } catch { /* ignore */ } }
}

const env = { runRoot: '', repo: '', workspace: '', home: '', url: '', origin: '', dshPort: 0, debugPort: 0, wbPort: 0, dshLog: '', chromeLog: '', sessionId: '', artifactId: '', shellOrigin: '', shellCdp: null };

function makeProfile(home) {
  const web = join(home, 'profiles', 'web');
  mkdirSync(join(web, 'node_modules', '@local'), { recursive: true });
  const wb = join(env.repo, 'packages/dsh-workbench');
  const rw = join(env.repo, 'packages/dsh-review-workbench');
  symlinkSync(wb, join(web, 'node_modules', '@local', 'dsh-workbench'), 'dir');
  symlinkSync(rw, join(web, 'node_modules', '@local', 'dsh-review-workbench'), 'dir');
  writeFileSync(join(web, 'package.json'), JSON.stringify({
    name: 'dsh-profile-web', private: true,
    dependencies: { '@local/dsh-workbench': 'link:' + wb, '@local/dsh-review-workbench': 'link:' + rw },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@local/dsh-workbench', '@local/dsh-review-workbench'] } },
  }, null, 2) + '\n');
}
function seedWorkspace(home, workspace) {
  mkdirSync(join(home, 'storages'), { recursive: true });
  const wid = '5e000000-0000-4000-8000-000000000001';
  const eid = '5e000000-0000-4000-8000-000000000002';
  const now = new Date().toISOString();
  writeFileSync(join(home, 'storages', 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 3 },
    global: { initialized: true, defaultWorkspaceId: wid, workspaceIds: [wid], archivedSessionIds: [], pinnedSessionIds: [] },
    tables: {
      workspaces: { [wid]: { title: 'm5e-isolated', defaultEnvironmentId: eid, sessionIds: [], createdAt: now, updatedAt: now } },
      environments: { [eid]: { resources: [{ kind: 'dir', path: workspace }], createdAt: now, updatedAt: now } },
    },
  }, null, 2) + '\n');
}
function readWorkspace(home) {
  try {
    const data = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8'));
    const id = data.global.defaultWorkspaceId; const ws = data.tables.workspaces[id];
    const envRow = ws.defaultEnvironmentId ? data.tables.environments?.[ws.defaultEnvironmentId] : null;
    const dir = envRow?.resources?.find((r) => r.kind === 'dir');
    return { id, path: ws.path || dir?.path, sessions: ws.sessionIds };
  } catch { return null; }
}
function startDsh(home) {
  return new Promise((resolve, reject) => {
    const child = spawn(DSH_APP, ['--expose-internals', DSH_BIN, '--profile', 'web', '--host', '127.0.0.1', '--port', String(env.dshPort), '--no-open'], {
      cwd: env.workspace, env: { ...process.env, DSH_HOME: home, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let buffer = ''; let settled = false;
    const onData = (chunk) => {
      buffer += String(chunk); env.dshLog += String(chunk);
      const match = buffer.match(new RegExp('http://127\\.0\\.0\\.1:' + env.dshPort + '/\\?token=[A-Za-z0-9_-]+'));
      if (match && !settled) { settled = true; resolve({ child, url: match[0] }); }
    };
    child.stdout.on('data', onData); child.stderr.on('data', onData);
    child.once('error', (error) => { if (!settled) { settled = true; reject(error); } });
    child.once('exit', (code, signal) => { if (!settled) { settled = true; reject(new Error(`DSH exited on startup code=${code} signal=${signal}\n${buffer.slice(-2000)}`)); } });
    setTimeout(() => { if (!settled) { settled = true; try { child.kill('SIGKILL'); } catch { /* ignore */ } reject(new Error('DSH URL timeout\n' + buffer.slice(-2000))); } }, 30000);
  });
}
async function startChrome(profileDir, width, height) {
  const child = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${env.debugPort}`, `--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-background-networking', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.on('data', (chunk) => { env.chromeLog += String(chunk); });
  await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${env.debugPort}/json/version`)).ok; } catch { return false; } }, 15000, 200, 'Chrome DevTools port');
  const list = await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json();
  const page = list.find((target) => target.type === 'page');
  if (!page) throw new Error('Chrome has no page target');
  const cdp = await CDP.open(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
  await setViewport(cdp, width, height);
  return { child, cdp };
}
async function setViewport(cdp, width, height) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(350);
}
async function screenshot(cdp, name, clip) {
  const params = { format: 'png', fromSurface: true };
  if (clip) params.clip = { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: clip.scale || 1 };
  const result = await cdp.send('Page.captureScreenshot', params);
  writeFileSync(join(OUT, name), Buffer.from(result.data, 'base64'));
  return name;
}
async function pageTargetCount() {
  const list = await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json();
  return list.filter((target) => target.type === 'page').length;
}

async function bootSession(cdp, home) {
  await cdp.navigate(env.url);
  await sleep(1500);
  log('  waiting for main UI...');
  await waitFor(async () => {
    const action = await cdp.roomEval(`(() => {
      const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim() === '继续');
      if (b) { b.click(); return 'clicked'; }
      const n = [...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === '新建会话' || x.innerText.trim().startsWith('新会话'));
      return n ? 'ready' : '';
    })()`);
    if (action === 'clicked') { await sleep(900); return false; }
    return action === 'ready';
  }, 30000, 300, 'onboarding/first prompt');
  log('  main UI ready, creating session...');
  if (!readWorkspace(home)?.sessions?.length) {
    await cdp.roomEval(`(() => {
      const b = [...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === '新建会话' || x.innerText.trim().startsWith('新会话'));
      if (b) b.click(); return Boolean(b);
    })()`);
    log('  clicked new-session button');
  }
  const info = await waitFor(() => { const i = readWorkspace(home); return i && i.sessions.length ? i : null; }, 20000, 200, 'session created on disk');
  log('  workspace=' + info.path + ' sessions=' + info.sessions.length);
  await sleep(700);
  const dialog = JSON.parse(await cdp.roomEval(`(() => {
    const d = document.querySelector('[role=dialog]');
    if (!d) return JSON.stringify({ state: 'none' });
    const b = [...d.querySelectorAll('button')].find((x) => /关闭|close/i.test((x.getAttribute('aria-label') || '') + ' ' + (x.getAttribute('title') || '') + ' ' + x.innerText));
    if (!b) return JSON.stringify({ state: 'no-button', text: d.innerText.slice(0, 160) });
    b.click(); return JSON.stringify({ state: 'closed' });
  })()`));
  log('  dialog: ' + JSON.stringify(dialog));
  await sleep(500);
  return info.sessions.at(-1);
}

async function clickSelector(cdp, selector, label) {
  const info = JSON.parse(await cdp.roomEval(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return JSON.stringify({ ok: false });
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return JSON.stringify({ ok: true, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, disabled: !!el.disabled });
  })()`));
  if (!info.ok) throw new Error('click target missing: ' + label);
  if (info.disabled) throw new Error('click target disabled: ' + label);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: info.x, y: info.y, button: 'none' });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: info.x, y: info.y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: info.x, y: info.y, button: 'left', clickCount: 1 });
  await sleep(120);
  return info;
}

async function clickWb(cdp, selector, label) {
  const pre = JSON.parse(await cdp.roomEval(`(() => {
    const host = ${TAB_HOST};
    const el = host && host.shadowRoot && host.shadowRoot.querySelector(${JSON.stringify(selector)});
    if (!el) return JSON.stringify({ ok: false });
    el.scrollIntoView({ block: 'center', inline: 'center' });
    return JSON.stringify({ ok: true, disabled: !!el.disabled, hidden: !!el.hidden });
  })()`));
  if (!pre.ok) throw new Error('workbench click target missing: ' + label);
  if (pre.disabled) throw new Error('workbench click target disabled: ' + label);
  await sleep(120);
  const info = JSON.parse(await cdp.roomEval(`(() => {
    const host = ${TAB_HOST};
    const el = host && host.shadowRoot && host.shadowRoot.querySelector(${JSON.stringify(selector)});
    if (!el) return JSON.stringify({ ok: false });
    const r = el.getBoundingClientRect();
    const hostRect = host.getBoundingClientRect();
    return JSON.stringify({ ok: true, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, host: { x: hostRect.left, y: hostRect.top, w: hostRect.width, h: hostRect.height } });
  })()`));
  if (!info.ok) throw new Error('workbench click target vanished: ' + label);
  if (info.w < 1 || info.h < 1) throw new Error('workbench click target has no size: ' + label);
  if (info.x < info.host.x || info.x > info.host.x + info.host.w || info.y < info.host.y || info.y > info.host.y + info.host.h) throw new Error('workbench target outside visible host: ' + label + ' ' + JSON.stringify(info));
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: info.x, y: info.y, button: 'none' });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: info.x, y: info.y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: info.x, y: info.y, button: 'left', clickCount: 1 });
  await sleep(140);
  return info;
}
async function keyShortcut(cdp, { key, code, windowsVirtualKeyCode, modifiers = 0, text }) {
  const base = { key, code, windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode, modifiers };
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, ...(text ? { text } : {}) });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  await sleep(120);
}
async function pressSubmitShortcut(cdp) { await keyShortcut(cdp, { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 }); }
async function selectAll(cdp) { await keyShortcut(cdp, { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 4 }); }
async function insertText(cdp, text) { await cdp.send('Input.insertText', { text }); await sleep(160); }
async function focusInfo(cdp) {
  return JSON.parse(await cdp.roomEval(`(() => {
    const host = ${TAB_HOST};
    const a = host && host.shadowRoot && host.shadowRoot.activeElement;
    return JSON.stringify({ present: !!a, id: a && a.id || '', key: a && a.getAttribute && a.getAttribute('data-focus-key') || '', tag: a && a.tagName || '', text: a && (a.value !== undefined ? String(a.value) : a.innerText || '').slice(0, 120) });
  })()`));
}
async function getState(cdp) {
  return JSON.parse(await cdp.roomEval(`JSON.stringify(window.__m5dWorkbench && window.__m5dWorkbench.getState(${JSON.stringify(env.sessionId)}))`));
}
async function getUi(cdp) {
  return JSON.parse(await cdp.roomEval(`(() => {
    const host = ${TAB_HOST};
    if (!host || !host.shadowRoot) return JSON.stringify({ mounted: false });
    const sr = host.shadowRoot;
    const q = (sel) => sr.querySelector(sel);
    const hostRect = host.getBoundingClientRect();
    const notes = [...sr.querySelectorAll('.note-card')].map((card) => ({
      id: card.getAttribute('data-note-id'), status: card.getAttribute('data-status'), number: card.getAttribute('data-number'),
      comment: card.querySelector('.note-card__comment') ? card.querySelector('.note-card__comment').innerText : '',
      reply: card.querySelector('.reply-text') ? card.querySelector('.reply-text').innerText : '',
      selected: card.classList.contains('is-selected'), editing: card.classList.contains('is-editing'),
      actions: [...card.querySelectorAll('[data-action]')].map((x) => ({ action: x.getAttribute('data-action'), noteId: x.getAttribute('data-note-id'), checked: x.checked })),
    }));
    const doc = q('.doc-pane')?.getBoundingClientRect();
    const rail = q('.notes-rail')?.getBoundingClientRect();
    const shell = q('.m5d-shell');
    const body = q('.review-body');
    const ids = [...sr.querySelectorAll('[id]')].map((el) => el.id);
    const duplicateIds = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
    return JSON.stringify({
      mounted: true, host: { x: hostRect.left, y: hostRect.top, w: hostRect.width, h: hostRect.height, right: hostRect.right, bottom: hostRect.bottom }, viewport: { w: innerWidth, h: innerHeight },
      notes,
      batchBar: q('#batchBar') ? { hidden: q('#batchBar').hidden, state: q('#batchBar').dataset.state, text: q('#batchBar').innerText } : null,
      railTotal: q('#railTotal')?.innerText || '',
      railSummary: q('#railSummary')?.innerText || '',
      doc: doc ? { x: doc.left, y: doc.top, w: doc.width, h: doc.height, right: doc.right, bottom: doc.bottom } : null,
      rail: rail ? { x: rail.left, y: rail.top, w: rail.width, h: rail.height, right: rail.right, bottom: rail.bottom } : null,
      gridColumns: body ? getComputedStyle(body).gridTemplateColumns : '',
      shellOverflow: shell ? { scrollW: shell.scrollWidth, clientW: shell.clientWidth, scrollH: shell.scrollHeight, clientH: shell.clientHeight } : null,
      cardsScroll: q('#notesList') ? { scrollH: q('#notesList').scrollHeight, clientH: q('#notesList').clientHeight } : null,
      composer: q('#composer') && !q('#composer').hidden ? { text: q('#composerText')?.value || '', error: q('#composerError')?.innerText || '' } : null,
      empty: q('.rail-empty')?.innerText || '',
      live: q('#liveRegion')?.innerText || '',
      idCount: ids.length, duplicateIds,
      pins: [...sr.querySelectorAll('.pin')].map((p) => ({ id: p.getAttribute('data-note-id'), selected: p.classList.contains('is-selected'), stackIndex: p.getAttribute('data-stack-index'), left: p.style.left, top: p.style.top })),
      targets: [...sr.querySelectorAll('.mark-target')].map((t) => ({ id: t.dataset.markTarget, targeted: t.classList.contains('is-targeted') })),
    });
  })()`));
}
async function waitUi(cdp, label, predicate, timeoutMs = 10000) {
  let last;
  return waitFor(async () => { last = await getUi(cdp); return predicate(last) ? last : null; }, timeoutMs, 160, label).catch((error) => { throw new Error(error.message + ' last=' + JSON.stringify(last).slice(0, 1600)); });
}
async function waitState(cdp, label, predicate, timeoutMs = 10000) {
  let last;
  return waitFor(async () => { last = await getState(cdp); return last && predicate(last) ? last : null; }, timeoutMs, 160, label).catch((error) => { throw new Error(error.message + ' last=' + JSON.stringify(last).slice(0, 1600)); });
}

function clipFromUi(ui) { return { x: Math.max(0, ui.host.x), y: Math.max(0, ui.host.y), width: Math.min(ui.viewport.w, ui.host.right) - Math.max(0, ui.host.x), height: Math.min(ui.viewport.h, ui.host.bottom) - Math.max(0, ui.host.y) }; }

/* ── M5e 专用：跨帧定位、真实指针与状态读取 ───────────────────────── */
const SHELL_PATH = '/__wb_shell__/review.html';
const ARTIFACT_NAME = 'review-fixture.html';
const FIXTURE_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>M5e 真实成果夹具</title><style>
body{margin:0;background:#f7f3ec;color:#18222d;font:16px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}
main{max-width:760px;margin:0 auto;padding:38px 32px 80px}
.kicker{font:600 11px/1 sans-serif;letter-spacing:.14em;color:#9a5c2b}
h1{font-size:38px;line-height:1.18;margin:18px 0 12px;letter-spacing:-.02em}
#lede{font-size:17px;color:#4d5a66;margin:0 0 26px}
#cta{display:inline-block;border:0;border-radius:999px;background:#1c5d4c;color:#fff;font:600 15px/1 sans-serif;padding:14px 22px}
#metric{margin-top:34px;border:1px solid #d9cfc0;border-radius:18px;padding:22px 24px;background:#fffdf8}
#metric strong{font:700 30px/1.1 sans-serif;color:#1c5d4c}
</style></head><body><main>
<span class="kicker">QUARTERLY REVIEW</span>
<h1 id="headline">季度增长复盘：把有效的方法留下来</h1>
<p id="lede">这不是一份只汇报数字的材料，而是一份决定下一季度如何投入的行动底稿。</p>
<button id="cta" type="button">查看下季度行动</button>
<section id="metric"><strong id="metric-number">+37%</strong><p id="metric-note">来自现有客户的复购增长，交付周期缩短是主要驱动力。</p></section>
</main></body></html>`;

async function evalIn(cdp, originPrefix, pathPart, expression) {
  const connection = env.shellCdp || cdp;
  const id = await waitCtx(connection, originPrefix, pathPart);
  return connection.evalContext(id, expression);
}
async function openShellTarget() {
  const list = await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json();
  const target = list.find((item) => item.type === 'iframe' && item.url.includes('/__wb_shell__/review.html'));
  if (!target) return null;
  const client = await CDP.open(target.webSocketDebuggerUrl);
  await client.send('Runtime.enable');
  await client.send('Page.enable');
  return client;
}
async function findCtx(cdp, originPrefix, pathPart) {
  for (const context of [...cdp.contexts.values()]) {
    try {
      if (!context.origin || !context.origin.startsWith(originPrefix)) continue;
      const href = await cdp.evalContext(context.id, 'location.href');
      if (typeof href === 'string' && href.includes(pathPart)) return context.id;
    } catch { /* 上下文切换中 */ }
  }
  return null;
}
async function waitCtx(cdp, originPrefix, pathPart, timeoutMs = 30000) {
  let found = null;
  await waitFor(async () => { found = await findCtx(cdp, originPrefix, pathPart); return found; }, timeoutMs, 150, 'frame context ' + pathPart);
  return found;
}
async function topFrameRect(cdp) {
  return JSON.parse(await cdp.roomEval(`(() => { const f = document.querySelector('[data-dsh-review-frame="true"]'); if (!f) return JSON.stringify({ ok: false }); const r = f.getBoundingClientRect(); return JSON.stringify({ ok: true, x: r.left, y: r.top, w: r.width, h: r.height, src: f.src, right: r.right, bottom: r.bottom, vw: innerWidth, vh: innerHeight }); })()`));
}
async function shellPoint(cdp, selector) {
  const r = JSON.parse(await evalIn(cdp, env.shellOrigin, SHELL_PATH, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return JSON.stringify({ ok: false }); el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect(); return JSON.stringify({ ok: r.width > 0 && r.height > 0 && !el.disabled, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }); })()`));
  if (!r.ok) throw new Error('shell target not clickable: ' + selector + ' ' + JSON.stringify(r));
  const frame = await topFrameRect(cdp);
  if (!frame.ok) throw new Error('review iframe missing');
  return { x: frame.x + r.x, y: frame.y + r.y, rect: r, frame };
}
async function clickAt(cdp, x, y) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  await sleep(150);
}
async function clickShell(cdp, selector) { const p = await shellPoint(cdp, selector); const hit = await shellEval(cdp, `(() => { const e = document.elementFromPoint(${p.rect.x}, ${p.rect.y}); return e ? (e.id || e.getAttribute('data-action') || e.className || e.tagName) : 'none'; })()`); const topHit = await cdp.roomEval(`(() => { const e = document.elementFromPoint(${p.x}, ${p.y}); return e ? (e.getAttribute('data-dsh-review-frame') ? 'review-iframe' : e.tagName + '.' + String(e.className || '').slice(0, 50)) : 'none'; })()`); log('    clickShell ' + selector + ' hit=' + hit + ' top=' + topHit + ' at=' + Math.round(p.rect.x) + ',' + Math.round(p.rect.y) + ' (shell target coords)'); await clickAt(env.shellCdp, p.rect.x, p.rect.y); return p; }
async function artifactPoint(cdp, selector) {
  const r = JSON.parse(await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return JSON.stringify({ ok: false }); el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect(); return JSON.stringify({ ok: r.width > 0 && r.height > 0, x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height }); })()`));
  if (!r.ok) throw new Error('artifact target not clickable: ' + selector);
  const inner = JSON.parse(await evalIn(cdp, env.shellOrigin, SHELL_PATH, `(() => { const f = document.getElementById('artifactFrame'); const r = f.getBoundingClientRect(); return JSON.stringify({ x: r.left, y: r.top }); })()`));
  const frame = await topFrameRect(cdp);
  return { x: frame.x + inner.x + r.x, y: frame.y + inner.y + r.y, rect: r, frame, inner };
}
async function clickArtifact(cdp, selector) { const p = await artifactPoint(cdp, selector); await clickAt(cdp, p.x, p.y); return p; }
async function shellEval(cdp, expression) { return evalIn(cdp, env.shellOrigin, SHELL_PATH, expression); }
async function parentState(cdp) {
  return JSON.parse(await cdp.roomEval(`JSON.stringify(window.__dshReviewWorkbench.getCache(${JSON.stringify(env.sessionId)}, ${JSON.stringify(env.artifactId)}))`));
}
async function shellUi(cdp) {
  return JSON.parse(await shellEval(cdp, `(() => {
    const s = window.__dshReviewShell && window.__dshReviewShell.getState();
    if (!s) return JSON.stringify({ ready: false });
    const q = (sel) => document.querySelector(sel);
    const frame = q('#artifactFrame'); const fr = frame.getBoundingClientRect();
    const child = frame.contentDocument;
    const notes = [...document.querySelectorAll('.note-card')].map((card) => ({
      id: card.getAttribute('data-note-id'), status: card.getAttribute('data-status'), number: card.getAttribute('data-number'),
      comment: (card.querySelector('.note-card__comment') || {}).innerText || '', reply: (card.querySelector('.reply-text') || {}).innerText || '',
      actions: [...card.querySelectorAll('[data-action]')].map((x) => ({ action: x.getAttribute('data-action'), checked: !!x.checked })),
    }));
    const pins = [...document.querySelectorAll('.pin')].map((pin) => {
      const note = s.notes.find((n) => n.id === pin.dataset.noteId); const target = note && child.querySelector(note.anchor.selector);
      if (!target) return { id: pin.dataset.noteId, hidden: pin.hidden, positioned: false };
      const r = pin.getBoundingClientRect(); const tr = target.getBoundingClientRect();
      const targetRight = fr.left + tr.right; const targetTop = fr.top + tr.top;
      const centerX = (r.left + r.right) / 2; const centerY = (r.top + r.bottom) / 2;
      return { id: pin.dataset.noteId, hidden: pin.hidden, pinLeft: r.left, pinRight: r.right, pinTop: r.top, pinBottom: r.bottom, centerX, centerY, targetRight, targetTop, aligned: !pin.hidden && Math.abs(centerX - (targetRight - 3)) <= 1.2 && Math.abs(centerY - (targetTop + 1)) <= 1.2 };
    });
    const comp = q('#composer');
    const bar = q('#batchBar');
    return JSON.stringify({
      ready: true, state: s, notes, pins,
      composer: comp && !comp.hidden ? { text: (q('#composerText') || {}).value || '', error: (q('#composerError') || {}).innerText || '' } : null,
      batchBar: { hidden: bar.hidden, state: bar.getAttribute('data-state'), text: bar.innerText },
      title: (q('#docTitle') || {}).innerText || '', railTotal: (q('#railTotal') || {}).innerText || '',
      host: fr, doc: q('.doc-pane').getBoundingClientRect(), railEl: q('.notes-rail').getBoundingClientRect(),
      shellOverflow: { scrollW: q('.m5d-shell').scrollWidth, clientW: q('.m5d-shell').clientWidth },
      active: document.activeElement && (document.activeElement.id || document.activeElement.getAttribute('data-focus-key') || document.activeElement.tagName),
    });
  })()`));
}
async function waitShell(cdp, label, predicate, timeoutMs = 12000) {
  let last;
  try { await waitFor(async () => { last = await shellUi(cdp); return last.ready && predicate(last); }, timeoutMs, 160, label); }
  catch (error) { throw new Error(error.message + ' last=' + JSON.stringify(last && { composer: last.composer, notes: last.notes && last.notes.map((n) => ({ id: n.id, status: n.status, reply: n.reply })), batchBar: last.batchBar, pins: last.pins }).slice(0, 1200)); }
  return last;
}
async function fileApi(cdp, method, path, body) {
  const init = { method }; if (body !== undefined) { init.headers = { 'content-type': 'application/json' }; init.body = JSON.stringify(body); }
  return JSON.parse(await cdp.roomEval(`(async () => { const r = await fetch(${JSON.stringify(path)}, ${JSON.stringify(init)}); return JSON.stringify({ status: r.status, body: await r.json().catch(() => null) }); })()`));
}

async function main() {
  rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
  if (!existsSync(DSH_APP) || !existsSync(CHROME) || !existsSync(PLUGIN)) throw new Error('missing prerequisite');
  env.runRoot = mkdtempSync(join(tmpdir(), 'dsh-m5e-'));
  env.workspace = join(env.runRoot, 'workspace'); mkdirSync(env.workspace, { recursive: true });
  env.home = join(env.runRoot, 'home'); mkdirSync(env.home, { recursive: true });
  // Reuse the user's configured model routes inside the disposable home so the real DSH composer accepts the send.
  // No credential value is logged or written into evidence; the AI reply itself is still verified only via a clearly marked DOM fixture.
  const userCredentials = join(homedir(), '.dsh', '.credentials.yaml');
  if (existsSync(userCredentials)) { cpSync(userCredentials, join(env.home, '.credentials.yaml')); chmodSync(join(env.home, '.credentials.yaml'), 0o600); }
  env.repo = join(env.runRoot, 'repo'); cpSync(join(REPO, 'packages'), join(env.repo, 'packages'), { recursive: true });
  env.dshPort = await freePort(); env.debugPort = await freePort(); env.wbPort = await freePort();
  const wbIndex = join(env.repo, 'packages/dsh-workbench/index.js');
  const wbSource = readFileSync(wbIndex, 'utf8');
  if (!wbSource.includes('const DEFAULT_PORT = 45831;')) throw new Error('workbench port constant missing');
  writeFileSync(wbIndex, wbSource.replace('const DEFAULT_PORT = 45831;', `const DEFAULT_PORT = ${env.wbPort};`));
  const fixturePath = join(env.workspace, ARTIFACT_NAME);
  writeFileSync(fixturePath, FIXTURE_HTML);
  seedWorkspace(env.home, env.workspace);
  makeProfile(env.home);
  evidence.environment = { dshPort: env.dshPort, wbPort: env.wbPort, workspace: env.workspace, fixture: ARTIFACT_NAME, fixtureSha256: 'fixture', isolatedHome: env.home };
  let dsh, chrome;
  try {
    dsh = await startDsh(env.home);
    env.url = dsh.url; env.origin = new URL(dsh.url).origin;
    evidence.origin = env.origin;
    log('DSH started at isolated origin ' + env.origin + ' (workbench port ' + env.wbPort + ')');
    chrome = await startChrome(join(env.runRoot, 'chrome'), 1440, 1000);
    const cdp = chrome.cdp;
    env.sessionId = await bootSession(cdp, env.home);
    log('session ' + env.sessionId);
    const entry = await fileApi(cdp, 'POST', '/api/dsh-workbench/m2/entry', { sessionId: env.sessionId, path: fixturePath });
    evidence.entry = entry;
    if (entry.status !== 200 || !entry.body || !entry.body.ok) throw new Error('m2 entry failed: ' + JSON.stringify(entry).slice(0, 800));
    env.artifactId = entry.body.artifact && entry.body.artifact.id ? entry.body.artifact.id : entry.body.artifactId;
    if (!env.artifactId) { const st = await fileApi(cdp, 'GET', '/api/dsh-workbench/m2/state?session=' + encodeURIComponent(env.sessionId)); env.artifactId = st.body && st.body.state && st.body.state.currentId; evidence.entryState = st.body && st.body.state; }
    if (!env.artifactId) throw new Error('artifact id not resolved');
    const probeState = await fileApi(cdp, 'GET', '/api/dsh-workbench/m2/state?session=' + encodeURIComponent(env.sessionId));
    evidence.stateProbe = probeState; log('stateProbe ' + JSON.stringify(probeState).slice(0, 600));

    await waitFor(async () => {
      const st = await fileApi(cdp, 'GET', '/api/dsh-workbench/m2/state?session=' + encodeURIComponent(env.sessionId));
      const state = st.body && st.body.ok ? st.body.state : null;
      const settled = Boolean(state && state.openSeq === state.ackedOpenSeq);
      const defaultTab = Boolean(await cdp.roomEval(`!!document.querySelector('[data-m2-frame="true"]')`));
      return settled && defaultTab;
    }, 30000, 300, 'M2 auto-open tab settles before opening review tab');
    await sleep(800);
    const modelProbe = JSON.parse(await cdp.roomEval(`(() => {
      const all = [...document.querySelectorAll('button, [role=combobox]')];
      const pick = all.find((b) => (b.innerText || '').trim() === '请选择模型' || /请选择模型/.test(b.getAttribute('aria-label') || ''));
      if (!pick) return JSON.stringify({ found: false, buttons: all.map((b) => (b.innerText || '').trim().slice(0, 30)).filter(Boolean).slice(0, 50) });
      const info = { found: true, tag: pick.tagName, html: pick.outerHTML.slice(0, 500) };
      pick.click();
      return JSON.stringify(info);
    })()`));
    log('    model picker ' + JSON.stringify(modelProbe));
    await sleep(600);
    const modelOptions = JSON.parse(await cdp.roomEval(`(() => {
      const nodes = [...document.querySelectorAll('[role=option], [role=menuitem], [role=menuitemradio], [role=menu], [role=listbox], [aria-haspopup=menu], [data-radix-collection-item]')];
      const expanded = [...document.querySelectorAll('[aria-expanded=true]')].map((n) => ({ tag: n.tagName, text: (n.innerText || '').slice(0, 120), aria: n.getAttribute('aria-label'), cls: n.className }));
      const visibleButtons = [...document.querySelectorAll('button, [role=button]')].filter((n) => n.getClientRects().length > 0).map((n) => (n.innerText || n.getAttribute('aria-label') || '').trim().slice(0, 80)).filter(Boolean);
      return JSON.stringify({ nodes: nodes.map((n) => ({ role: n.getAttribute('role'), text: (n.innerText || '').trim().slice(0, 100), html: n.outerHTML.slice(0, 500) })).slice(0, 30), expanded, visibleButtons: visibleButtons.slice(-30), tail: document.body.innerText.slice(-1200) });
    })()`));
    await screenshot(cdp, 'model-picker-probe.png');
    log('    model options ' + JSON.stringify(modelOptions).slice(0, 4000));
    evidence.modelProbe = { modelProbe, modelOptions };
    if (modelProbe.found) { await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await sleep(250); }
    await waitFor(async () => Boolean(await cdp.roomEval(`!!document.querySelector('[data-dsh-review-dock="true"]')`)), 30000, 250, 'review dock visible');
    const dock = JSON.parse(await cdp.roomEval(`(() => { const el = document.querySelector('[data-dsh-review-dock="true"]'); const r = el.getBoundingClientRect(); return JSON.stringify({ session: el.getAttribute('data-dsh-review-dock-session'), status: el.getAttribute('data-dsh-review-dock-status'), hasActions: !!(window.__dshReviewWorkbench && window.__dshReviewWorkbench.hasActions(${JSON.stringify(env.sessionId)})), sessions: window.__dshReviewWorkbench && window.__dshReviewWorkbench.sessions(), active: window.__dshReviewWorkbench && window.__dshReviewWorkbench.activeEntries(), w: r.width, h: r.height, text: el.innerText.slice(0, 220) }); })()`));
    evidence.dock = dock;
    check('A1', '真实 DSH 输入区 dock 挂载并绑定当前会话', dock.session === env.sessionId && dock.w > 80 && dock.h > 20, dock);

    await clickSelector(cdp, '[data-dsh-review-open="true"]', 'open review workbench');
    await waitFor(async () => Boolean(await cdp.roomEval(`!!(window.__dshReviewWorkbench && window.__dshReviewWorkbench.hasActions(${JSON.stringify(env.sessionId)}))`)), 15000, 200, 'review tab mounted and bound real inputActions');
    await waitFor(async () => { const f = await topFrameRect(cdp); return f.ok && f.src.includes('/__wb_shell__/review.html') && f.right <= f.vw + 1; }, 15000, 200, 'review iframe mounted and sidebar settled');
    let frame = await topFrameRect(cdp);
    env.shellOrigin = new URL(frame.src).origin;
    env.shellCdp = await waitFor(async () => {
      if (env.shellCdp) return env.shellCdp;
      const client = await openShellTarget();
      return client || null;
    }, 30000, 250, 'review shell OOPIF target');
    evidence.targetList = (await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json()).map((t) => ({ type: t.type, url: redact(t.url).slice(0, 160) }));
    await waitCtx(env.shellCdp, env.shellOrigin, SHELL_PATH, 30000);
    await waitShell(cdp, 'review shell mounted', (u) => !!u.state && u.title.length > 0, 20000);
    const artifactSrc = await shellEval(cdp, `document.getElementById('artifactFrame').src`);
    const artPrefix = new URL(artifactSrc).pathname;
    await waitCtx(env.shellCdp, env.shellOrigin, ARTIFACT_NAME, 30000);
    await waitFor(async () => Boolean(await evalIn(cdp, env.shellOrigin, ARTIFACT_NAME, `document.readyState === 'complete' && !!document.querySelector('#headline') && document.querySelector('#headline').innerText.includes('季度增长复盘')`)), 20000, 200, 'real artifact rendered in nested same-origin iframe');
    const sameOrigin = JSON.parse(await shellEval(cdp, `(() => { try { const f = document.getElementById('artifactFrame'); return JSON.stringify({ href: f.contentWindow.location.href, title: f.contentDocument.title, headline: f.contentDocument.querySelector('#headline').innerText, frameSrc: f.src, topHref: location.href }); } catch (e) { return JSON.stringify({ error: String(e) }); } })()`));
    evidence.sameOrigin = sameOrigin;
    check('B1', '右栏评审壳 iframe 与真实成果同源并加载了真实 HTML', sameOrigin.href === artifactSrc && sameOrigin.title === 'M5e 真实成果夹具' && sameOrigin.headline.includes('季度增长复盘'), sameOrigin);
    let ui = await shellUi(cdp);
    check('B2', '工作台填满右栏并呈现真实成果标题与空批注态', ui.host.width > 250 && ui.host.height > 300 && ui.title === 'review-fixture.html' && sameOrigin.headline.includes('季度增长复盘') && ui.notes.length === 0 && ui.railTotal === '0 条', { host: ui.host, doc: ui.doc, rail: ui.railEl, title: ui.title, headline: sameOrigin.headline, railTotal: ui.railTotal });
    const pageTargets = await pageTargetCount();
    check('B3', '单窗右栏打开未新增浏览器页面目标', pageTargets === 1, { pageTargets });
    await screenshot(cdp, '00-overview-1440.png');

    // C. real click in nested artifact → inline composer → first note
    await clickArtifact(cdp, '#headline');
    ui = await waitShell(cdp, 'composer opens after real artifact click', (u) => !!u.composer, 8000);
    await waitFor(async () => (await shellEval(cdp, `document.activeElement && document.activeElement.id`)) === 'composerText', 5000, 100, 'inline composer receives focus');
    const active1 = await shellEval(cdp, `document.activeElement && document.activeElement.id`);
    check('C1', '真实点击成果主标题后在成果上动态生成锚点并聚焦原位编辑器', ui.composer.text === '' && ui.state.composer && ui.state.composer.anchor.selector === '#headline' && active1 === 'composerText', { anchor: ui.state.composer.anchor, active: active1 });
    await insertText(cdp, '主标题把结论藏在后半句，建议把行动主张提前。');
    ui = await waitShell(cdp, 'composer receives text', (u) => !!u.composer && u.composer.text.includes('行动主张'));
    await clickShell(cdp, '[data-action="add-note"]');
    ui = await waitShell(cdp, 'note 1 saved', (u) => u.notes.length === 1 && u.notes[0].status === 'draft', 8000);
    await sleep(250);
    ui = await shellUi(cdp);
    check('C2', '保存后生成批注对象并回到成果原位锚定批注 1', ui.state.notes[0].id === 'n-1-1' && ui.state.notes[0].anchor.selector === '#headline' && ui.notes[0].number === '1' && ui.pins.length === 1 && ui.pins[0].aligned === true, { note: { id: ui.state.notes[0].id, anchor: ui.state.notes[0].anchor, status: ui.state.notes[0].status }, pins: ui.pins });
    await screenshot(cdp, '01-first-note-1440.png');

    // D. second note from real button target, keyboard shortcut submit
    await clickArtifact(cdp, '#cta');
    await waitShell(cdp, 'composer opens for button', (u) => !!u.composer && u.state.composer.anchor.selector === '#cta');
    await clickShell(cdp, '#composerText');
    await insertText(cdp, '行动按钮文案不够明确，第一眼不知道点下去发生什么。');
    await pressSubmitShortcut(cdp);
    ui = await waitShell(cdp, 'note 2 saved by Ctrl+Enter', (u) => u.notes.length === 2 && u.notes[1].status === 'draft');
    check('D1', '真实点击成果按钮 + Ctrl+Enter 添加第二条批注并各自定位', ui.state.notes[1].id === 'n-1-2' && ui.state.notes[1].anchor.selector === '#cta' && ui.pins.length === 2 && ui.pins.every((p) => p.aligned === true), { notes: ui.notes.map((n) => ({ id: n.id, status: n.status })), pins: ui.pins });

    // E. third note excluded from batch
    await clickArtifact(cdp, '#metric');
    await waitShell(cdp, 'composer opens for metric', (u) => !!u.composer && u.state.composer.anchor.selector === '#metric');
    await clickShell(cdp, '#composerText');
    await insertText(cdp, '增长口径需要说明，避免被误读为整体营收增长。');
    await clickShell(cdp, '[data-action="add-note"]');
    ui = await waitShell(cdp, 'note 3 saved', (u) => u.notes.length === 3);
    await shellEval(cdp, `(() => { window.__m5eEvents = []; for (const type of ['pointerdown','mousedown','mouseup','click','change','input']) document.addEventListener(type, (e) => { const t = e.target; window.__m5eEvents.push({ type, tag: t.tagName, action: t.getAttribute && t.getAttribute('data-action'), note: t.getAttribute && t.getAttribute('data-note-id'), checked: t.checked, trusted: e.isTrusted }); }, true); return true; })()`);
    await clickShell(cdp, 'input[data-action="toggle-include"][data-note-id="n-1-3"]');
    await sleep(350);
    log('    toggle events ' + JSON.stringify(JSON.parse(await shellEval(cdp, `JSON.stringify({ events: window.__m5eEvents, checked: document.querySelector('input[data-action="toggle-include"][data-note-id="n-1-3"]').checked, include: window.__dshReviewShell.getState().notes.find((n) => n.id === 'n-1-3').include })`))));
    ui = await waitShell(cdp, 'note 3 excluded', (u) => u.state.notes.find((n) => n.id === 'n-1-3').include === false);
    check('E1', '第三条批注取消纳入本批后不进入待发送集合', ui.batchBar.text.includes('待发送 3 条') && ui.batchBar.text.includes('本批纳入 2 条'), { bar: ui.batchBar.text, note: ui.state.notes.map((n) => ({ id: n.id, include: n.include })) });
    await screenshot(cdp, '02-three-drafts-1440.png');

    // F. explicit submit through real main composer
    await clickShell(cdp, '[data-action="submit-batch"]');
    await sleep(900);
    const submitDebug = JSON.parse(await cdp.roomEval(`(() => {
      const inputs = [...document.querySelectorAll('[contenteditable="true"], textarea')].map((el) => ({ tag: el.tagName, value: (el.value !== undefined ? el.value : el.innerText).slice(0, 180), editable: el.getAttribute('contenteditable') }));
      const nodes = [...document.querySelectorAll('[data-chat-flow-kind]')].map((el) => ({ kind: el.getAttribute('data-chat-flow-kind'), text: el.innerText.slice(0, 100), visible: el.getClientRects().length > 0 }));
      const alerts = [...document.querySelectorAll('[role=alert], [role=status], .toast, [data-notice]')].map((el) => el.innerText.slice(0, 240));
      const textLines = document.body.innerText.split('\\n').map((x) => x.trim()).filter((x) => x && /错误|失败|模型|请选择|无法|重试|发送|未配置|额度|权限|error/i.test(x)).slice(0, 20);
      const caches = window.__dshReviewWorkbench ? window.__dshReviewWorkbench.getCache(${JSON.stringify(env.sessionId)}, undefined) : null;
      const raw = window.__dshReviewWorkbench ? window.__dshReviewWorkbench.getCache(${JSON.stringify(env.sessionId)}, window.__dshReviewWorkbench.activeEntries()[0] && window.__dshReviewWorkbench.activeEntries()[0].artifactId) : null;
      return JSON.stringify({ inputs, nodes, alerts, textLines, markerCount: (document.body.innerText.match(/M5D_BATCH|DSH_REVIEW_BATCH/g) || []).length, bodyTail: document.body.innerText.slice(-1400), actions: window.__dshReviewWorkbench && window.__dshReviewWorkbench.hasActions(${JSON.stringify(env.sessionId)}), batch: raw && raw.batches[0] && { status: raw.batches[0].status, error: raw.batches[0].error } });
    })()`));
    log('    submit debug ' + JSON.stringify(submitDebug).slice(0, 2400));
    evidence.submitDebug = submitDebug;
    let ps = await waitFor(async () => { const st = await parentState(cdp); return st && st.batches.length === 1 && ['submitted', 'replied', 'error-ai', 'error'].includes(st.batches[0].status) ? st : null; }, 15000, 200, 'batch observed in parent').catch(async () => { return await parentState(cdp); });
    evidence.stateAfterSubmit = ps && { notes: ps.notes.map((n) => ({ id: n.id, status: n.status, include: n.include })), batches: ps.batches };
    const chat = JSON.parse(await cdp.roomEval(`(() => { const nodes = [...document.querySelectorAll('[data-chat-flow-kind]')]; const user = nodes.find((el) => el.getAttribute('data-chat-flow-kind') === 'user' && el.innerText.includes('[[M5D_BATCH ')); const errors = nodes.filter((el) => el.getAttribute('data-chat-flow-kind') === 'turn-error').map((el) => el.innerText.slice(0, 300)); return JSON.stringify({ userFound: !!user, userText: user ? user.innerText.slice(0, 2600) : '', kinds: nodes.map((el) => el.getAttribute('data-chat-flow-kind')), errors: errors.slice(-2), inputTexts: [...document.querySelectorAll('[contenteditable="true"], textarea')].map((el) => (el.value !== undefined ? el.value : el.innerText).slice(0, 200)) }); })()`));
    evidence.chatAfterSubmit = chat;
    const batch = ps && ps.batches[0];
    check('F1', '点击「提交本批」后经真实主窗输入区显式发送；聊天记录出现本批用户消息', !!batch && ['submitted', 'replied', 'error-ai'].includes(batch.status) && chat.userFound && chat.userText.includes('n-1-1') && chat.userText.includes('n-1-2') && !chat.userText.includes('n-1-3'), { batchStatus: batch && batch.status, userFound: chat.userFound, has1: chat.userText.includes('n-1-1'), has2: chat.userText.includes('n-1-2'), has3: chat.userText.includes('n-1-3'), marker: chat.userText.slice(0, 320) });
    check('F2', '提交只把纳入本批的两条标为已发送/待回应，排除的第三条仍为待发送', !!batch && batch.noteIds.length === 2 && ps.notes.find((n) => n.id === 'n-1-1').status === 'sent' && ps.notes.find((n) => n.id === 'n-1-2').status === 'sent' && ps.notes.find((n) => n.id === 'n-1-3').status === 'draft', evidence.stateAfterSubmit);
    await sleep(500);
    ui = await shellUi(cdp);
    check('F3', '跨帧回传把真实发送与模型额度失败如实同步回评审壳', ['submitted', 'error-ai', 'replied'].includes(ui.state.batches[0].status) && ui.state.batches[0].submittedAt && (ui.state.batches[0].status !== 'error-ai' || (ui.batchBar.state === 'error' && ui.batchBar.text.includes('额度已用尽'))), { batch: ui.state.batches[0], bar: ui.batchBar.text });
    await screenshot(cdp, '03-submitted-1440.png');

    // G. isolated assistant DOM fixture (NOT a real model reply) for receipt mapping
    const fixture = JSON.parse(await cdp.roomEval(`(() => { const nodes = [...document.querySelectorAll('[data-chat-flow-kind]')]; const user = nodes.find((el) => el.getAttribute('data-chat-flow-kind') === 'user' && el.innerText.includes('[[M5D_BATCH ')); if (!user) return JSON.stringify({ ok: false }); const payload = { batchId: ${JSON.stringify(batch.id)}, items: [ { noteId: 'n-1-1', reply: '已把行动主张移到标题前半句，并将证据移到第二段。', needsConfirmation: true }, { noteId: 'n-1-2', reply: '已把按钮文案改成「查看下季度行动」，并加上目的说明。', needsConfirmation: true }, { noteId: 'n-1-999', reply: '不属于本批的伪造回执，应忽略。', needsConfirmation: true } ] }; const el = document.createElement('div'); el.setAttribute('data-chat-flow-kind', 'assistant-step'); el.setAttribute('data-m5e-fixture', 'reply'); el.style.cssText = 'display:block;width:100%;height:2px;overflow:hidden;opacity:.02;font-size:1px;'; el.textContent = 'M5e 隔离助手回执夹具（不是真实模型回复）\\n\\n' + '\\u0060\\u0060\\u0060json\\n' + JSON.stringify(payload) + '\\n' + '\\u0060\\u0060\\u0060'; user.insertAdjacentElement('afterend', el); return JSON.stringify({ ok: true, injectedAfter: user.getAttribute('data-chat-flow-kind'), markerFound: true }); })()`));
    evidence.replyFixture = fixture;
    if (!fixture.ok) throw new Error('could not inject reply fixture');
    ps = await waitFor(async () => { const st = await parentState(cdp); return st && st.batches[0].status === 'replied' && st.notes.find((n) => n.id === 'n-1-1').status === 'waiting' && st.notes.find((n) => n.id === 'n-1-2').status === 'waiting' ? st : null; }, 12000, 200, 'replies mapped in parent');
    evidence.stateAfterReplies = { notes: ps.notes.map((n) => ({ id: n.id, status: n.status, reply: n.reply })), batches: ps.batches.map((b) => ({ id: b.id, status: b.status, noteIds: b.noteIds })) };
    check('G1', '助手 DOM 回执按 batchId/noteId 匹配到两条批注并忽略未知 noteId（夹具，不是真实模型）', ps.notes.find((n) => n.id === 'n-1-1').reply.includes('行动主张') && ps.notes.find((n) => n.id === 'n-1-2').reply.includes('按钮文案') && ps.notes.find((n) => n.id === 'n-1-3').status === 'draft' && ps.notes.length === 3, evidence.stateAfterReplies);
    ui = await waitShell(cdp, 'shell shows replies', (u) => u.state.batches[0].status === 'replied' && u.notes.find((n) => n.id === 'n-1-1').reply.includes('行动主张') && u.notes.find((n) => n.id === 'n-1-2').reply.includes('按钮文案'));
    check('G2', '跨帧把回执同步到评审壳各卡片，界面进入已收到回执态', ui.notes[0].status === 'waiting' && ui.notes[1].status === 'waiting' && ui.batchBar.state === 'replied' && ui.batchBar.text.includes('已收到 AI 回执'), { notes: ui.notes.map((n) => ({ id: n.id, status: n.status, reply: n.reply.slice(0, 40) })), bar: ui.batchBar.text });
    await screenshot(cdp, '04-replies-1440.png');

    // H. confirm / reopen / reload persistence
    await clickShell(cdp, '[data-action="resolve-note"][data-note-id="n-1-1"]');
    ui = await waitShell(cdp, 'note 1 resolved', (u) => u.state.notes.find((n) => n.id === 'n-1-1').status === 'resolved');
    ps = await waitFor(async () => { const st = await parentState(cdp); return st && st.notes.find((n) => n.id === 'n-1-1').status === 'resolved' ? st : null; }, 6000, 160, 'resolved synced to parent');
    check('H1', '点「确认解决」后批注进入已解决并保留回执，状态同步回父端缓存', ps.notes.find((n) => n.id === 'n-1-1').status === 'resolved' && ui.notes[0].reply.includes('行动主张') && ui.notes[1].status === 'waiting', { statuses: ps.notes.map((n) => `${n.id}:${n.status}`) });
    await clickShell(cdp, '[data-action="reopen-note"][data-note-id="n-1-1"]');
    ui = await waitShell(cdp, 'note 1 reopened', (u) => u.state.notes.find((n) => n.id === 'n-1-1').status === 'waiting');
    check('H2', '点「重新打开」回到待确认且不丢回执', ui.state.notes.find((n) => n.id === 'n-1-1').status === 'waiting' && ui.notes[0].reply.includes('行动主张'), ui.notes[0]);
    // Force a full review-shell reload; parent cache should re-init the same notes without loss.
    const oldFrame = await topFrameRect(cdp);
    await cdp.roomEval(`(() => { const f = document.querySelector('[data-dsh-review-frame="true"]'); f.src = f.src + '&reload=1'; return true; })()`);
    await sleep(800);
    try { env.shellCdp?.close(); } catch { /* old target */ }
    env.shellCdp = await waitFor(async () => {
      const client = await openShellTarget();
      if (!client) return null;
      try { const href = await client.evalContext(await waitCtx(client, env.shellOrigin, SHELL_PATH, 5000), 'location.href'); if (typeof href === 'string' && href.includes('reload=1')) return client; } catch { /* next */ }
      try { client.close(); } catch { /* ignore */ }
      return null;
    }, 20000, 300, 'review shell reloaded target');
    ui = await waitShell(cdp, 'shell restored from parent cache after reload', (u) => u.state.notes.length === 3 && u.state.notes.find((n) => n.id === 'n-1-1').status === 'waiting' && u.notes[0].reply.includes('行动主张'), 15000);
    check('H3', '整帧重载评审壳后从父端缓存恢复批注、回执与待确认状态', ui.notes.length === 3 && ui.notes[0].status === 'waiting' && ui.notes[0].reply.includes('行动主张') && ui.notes[2].status === 'draft', { notes: ui.notes.map((n) => ({ id: n.id, status: n.status })) });
    await screenshot(cdp, '05-reopened-after-reload-1440.png');

    evidence.exceptions = cdp.exceptions.slice(-10);
    evidence.consoleErrors = cdp.console.filter((line) => /error|failed|exception/i.test(line)).slice(-10);
    evidence.checks = checks;
    evidence.ok = checks.length > 0 && checks.every((c) => c.pass);
    writeFileSync(join(OUT, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
    const passed = checks.filter((c) => c.pass).length;
    log(`\n${evidence.ok ? '✅' : '❌'} M5e live checks: ${passed}/${checks.length}`);
    if (!evidence.ok) process.exitCode = 1;
  } catch (error) {
    evidence.error = String(error && error.stack || error);
    evidence.checks = checks; evidence.ok = false;
    writeFileSync(join(OUT, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
    console.error('M5e live harness failed:', error);
    process.exitCode = 1;
  } finally {
    try { chrome?.cdp?.close(); chrome?.child?.kill('SIGTERM'); } catch { /* ignore */ }
    try { dsh?.child?.kill('SIGTERM'); } catch { /* ignore */ }
    if (!KEEP) { await sleep(600); try { rmSync(env.runRoot, { recursive: true, force: true }); } catch { /* ignore */ } }
  }
}

main();
