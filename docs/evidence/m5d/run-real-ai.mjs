#!/usr/bin/env node
// M5d real-model recheck harness (option B: real send -> real reply -> confirm/reopen).
// - launches DSH with an isolated DSH_HOME and this directory's plugin
// - boots a fresh session in headless Chrome, opens the right-side review workbench with a real click
// - creates/edits/deletes notes with CDP real mouse + keyboard input
// - submits selected notes through the REAL DSH composer (inputActions.setDraft + submit)
// - confirms the user message in the real chat DOM
// - does NOT inject any fixture; waits for the real model's reply, then verifies noteId-based mapping,
//   confirm/resolve and reopen on that real reply. Requires working model access in the launching env
//   (e.g. a usable DEEPSEEK_API_KEY); this script never reads or writes credentials itself.
// - checks 1440 layout, enters native panel fullscreen, checks 1024 and 640 reflow
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = process.env.M5D_PLUGIN || join(HERE, 'plugin');
const DSH_APP = process.env.DSH_APP_BIN || '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness';
const DSH_BIN = process.env.DSH_BIN || '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js';
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUT = process.env.M5D_OUT || join(HERE, 'out-real-ai');
const KEEP = process.argv.includes('--keep');
const REAL_AI = true;
const REAL_WAIT_MS = Number(process.env.M5D_REAL_WAIT_MS || 180000);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const checks = [];
const evidence = { startedAt: new Date().toISOString(), suite: 'dsh-workbench M5d real-model recheck', mode: 'real-ai-no-fixture', ok: false };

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
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      this.pending.set(id, { resolve, reject });
      try { this.ws.send(JSON.stringify({ id, method, params })); } catch (error) { this.pending.delete(id); reject(error); }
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
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

const env = { runRoot: '', workspace: '', home: '', url: '', origin: '', dshPort: 0, debugPort: 0, dshLog: '', chromeLog: '', sessionId: '' };

function makeProfile(home) {
  const web = join(home, 'profiles', 'web');
  mkdirSync(join(web, 'node_modules', '@local'), { recursive: true });
  symlinkSync(PLUGIN, join(web, 'node_modules', '@local', 'm5d-workbench'), 'dir');
  writeFileSync(join(web, 'package.json'), JSON.stringify({
    name: 'dsh-profile-web', private: true,
    dependencies: { '@local/m5d-workbench': 'link:' + PLUGIN },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@local/m5d-workbench'] } },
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

async function main() {
  rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
  if (!existsSync(DSH_APP) || !existsSync(CHROME) || !existsSync(PLUGIN)) throw new Error('missing prerequisite');
  env.runRoot = mkdtempSync(join(tmpdir(), 'dsh-m5d-'));
  env.workspace = join(env.runRoot, 'workspace'); mkdirSync(env.workspace, { recursive: true });
  env.home = join(env.runRoot, 'home'); mkdirSync(env.home, { recursive: true });
  env.dshPort = await freePort(); env.debugPort = await freePort();
  makeProfile(env.home);
  let dsh, chrome;
  try {
    dsh = await startDsh(env.home);
    env.url = dsh.url; env.origin = new URL(dsh.url).origin;
    evidence.origin = env.origin; evidence.port = env.dshPort;
    log('DSH started at isolated origin ' + env.origin);
    chrome = await startChrome(join(env.runRoot, 'chrome'), 1440, 1000);
    const cdp = chrome.cdp;
    env.sessionId = await bootSession(cdp, env.home);
    evidence.sessionId = env.sessionId;
    log('session ' + env.sessionId);

    // A. dock + open workbench
    await waitFor(async () => Boolean(await cdp.roomEval(`!!${DOCK_HOST}`)), 30000, 300, 'M5d dock visible');
    const dock = JSON.parse(await cdp.roomEval(`(() => {
      const el = ${DOCK_HOST}; const r = el.getBoundingClientRect();
      return JSON.stringify({ inBody: el.isConnected, width: r.width, height: r.height, top: r.top, bottom: r.bottom, text: el.innerText, session: el.getAttribute('data-m5d-dock-session'), status: el.getAttribute('data-m5d-dock-status'), hasActions: !!(window.__m5dWorkbench && window.__m5dWorkbench.hasActions(${JSON.stringify(env.sessionId)})), debug: window.__m5dWorkbench ? { tabKind: window.__m5dWorkbench.tabKind, sessions: window.__m5dWorkbench.sessions() } : null });
    })()`));
    evidence.dock = dock;
    check('A1', '主窗 conversation.input.dock 出现 M5d 批次条', dock.inBody && dock.width > 100 && dock.height > 20 && dock.bottom <= 1000, { width: Math.round(dock.width), height: Math.round(dock.height), top: Math.round(dock.top), bottom: Math.round(dock.bottom) });
    check('A2', 'dock 绑定当前 session 且拿到真实 inputActions', dock.session === env.sessionId && dock.hasActions === true && Boolean(dock.debug && dock.debug.tabKind), { session: dock.session, hasActions: dock.hasActions, text: dock.text.slice(0, 160) });
    await clickSelector(cdp, '[data-m5d-open-workbench]', 'dock open review workbench button');
    let ui = await waitUi(cdp, 'workbench host visible', (u) => u.mounted && u.host.w > 150 && u.host.h > 200, 15000);
    // Wait until the native right-sidebar slide-in has fully settled inside the viewport.
    ui = await waitFor(async () => { const u = await getUi(cdp); return u.mounted && u.host.right <= u.viewport.w + 1 && u.host.w > 150 ? u : null; }, 6000, 180, 'right sidebar slide-in settled').catch(() => ui);
    await sleep(350);
    ui = await getUi(cdp);
    const pageTargets = await pageTargetCount();
    evidence.pageTargetCount = pageTargets;
    check('A3', '真实点击「打开评审工作台」打开右栏页签，无新页面目标', pageTargets === 1 && ui.notes.length === 0 && ui.empty.includes('这版还没有批注'), { pageTargets, empty: ui.empty.slice(0, 80) });
    await screenshot(cdp, '00-overview-1440.png');
    evidence.initial = ui;
    const availAt1440 = ui.rail && ui.doc && ui.rail.h > 120 && ui.doc.h > 120 && ui.rail.w > 200;
    check('A4', '1440 右栏常规宽度下工作台填满面板（成果/批注两区可见，已完全滑入视口）', availAt1440 && ui.host.right <= ui.viewport.w + 1 && ui.shellOverflow.scrollW <= ui.shellOverflow.clientW + 1, { host: ui.host, doc: ui.doc, rail: ui.rail, grid: ui.gridColumns, overflow: ui.shellOverflow });
    check('A5', '工作台 Shadow DOM 内 id 全部唯一（无重复 DOM id）', ui.idCount > 0 && ui.duplicateIds.length === 0, { idCount: ui.idCount, duplicateIds: ui.duplicateIds });
    await screenshot(cdp, '00b-workbench-1440-closeup.png', clipFromUi(ui));

    // B. annotation interaction
    await clickWb(cdp, '.mark-target[data-mark-target="headline"]', 'headline target');
    ui = await waitUi(cdp, 'composer opens', (u) => !!u.composer);
    const focus0 = await focusInfo(cdp);
    check('B1', '真实点击首屏主标题后原位气泡出现并聚焦输入', focus0.id === 'composerText' && ui.composer.text === '', focus0);
    await clickWb(cdp, '[data-action="add-note"]', 'empty note save');
    ui = await waitUi(cdp, 'empty-note validation', (u) => u.composer && u.composer.error.length > 0);
    const stateEmpty = await getState(cdp);
    check('B2', '空批注点保存被拦截并显示内联错误，不新增批注', ui.composer.error.includes('先写一句') && stateEmpty.notes.length === 0, { error: ui.composer.error, notes: stateEmpty.notes.length });
    await screenshot(cdp, '01-empty-validation-1440.png');
    await clickWb(cdp, '[data-quick-text="层级不够清楚"]', 'quick phrase');
    ui = await waitUi(cdp, 'quick phrase fills composer', (u) => u.composer && u.composer.text === '层级不够清楚');
    const focusQuick = await focusInfo(cdp);
    await insertText(cdp, '，手机上两行几乎一样大。');
    ui = await waitUi(cdp, 'composer receives appended text', (u) => u.composer && u.composer.text.includes('手机上两行几乎一样大'));
    check('B3', '快捷短语写入气泡并保持焦点，可继续补写', ui.composer.text === '层级不够清楚，手机上两行几乎一样大。' && focusQuick.id === 'composerText', { focus: focusQuick, text: ui.composer.text });
    await pressSubmitShortcut(cdp);
    ui = await waitUi(cdp, 'first draft note added', (u) => u.notes.length === 1 && u.notes[0].status === 'draft');
    await sleep(220);
    const focusAfterAdd = await focusInfo(cdp);
    check('B4', 'Ctrl+Enter 从原位气泡保存第一条批注，编号回到成果', ui.notes[0].id === 'n-1-1' && ui.notes[0].number === '1' && focusAfterAdd.key === 'pin-n-1-1', { note: ui.notes[0].comment, focus: focusAfterAdd });
    await screenshot(cdp, '02-first-note-added-1440.png');

    // edit note 1
    await clickWb(cdp, '[data-action="edit-note"][data-note-id="n-1-1"]', 'edit note 1');
    ui = await waitUi(cdp, 'inline editor opens', (u) => u.notes[0] && u.notes[0].editing);
    // Select the textarea text after a real click opened the inline editor, then replace it with real insertText.
    await cdp.roomEval(`(() => { const t = ${TAB_HOST}.shadowRoot.querySelector('#noteEditText'); if (!t) return false; t.focus(); t.select(); return t.value.length; })()`);
    await insertText(cdp, '主标题层级不够清楚，手机上两行几乎一样大。');
    await clickWb(cdp, '[data-action="save-edit"]', 'save edit note 1');
    ui = await waitUi(cdp, 'edited note saved', (u) => u.notes[0] && !u.notes[0].editing && u.notes[0].comment === '主标题层级不够清楚，手机上两行几乎一样大。');
    check('B5', '栏内编辑保存后只更新批注文字', ui.notes[0].comment === '主标题层级不够清楚，手机上两行几乎一样大。', { comment: ui.notes[0].comment });

    // note 2
    await clickWb(cdp, '.mark-target[data-mark-target="cta"]', 'cta target');
    await waitUi(cdp, 'composer opens for cta', (u) => u.composer && u.composer.text === '');
    await clickWb(cdp, '#composerText', 'composer textarea');
    await insertText(cdp, '按钮和背景太接近，第一眼找不到报名入口。');
    await clickWb(cdp, '[data-action="add-note"]', 'add note 2');
    ui = await waitUi(cdp, 'second note added', (u) => u.notes.length === 2);
    check('B6', '第二条批注从真实输入+保存按钮加入，自动编号为 2', ui.notes[1].id === 'n-1-2' && ui.notes[1].number === '2' && ui.notes[1].comment.startsWith('按钮和背景'), { note: ui.notes[1].comment });

    // note 3
    await clickWb(cdp, '.mark-target[data-mark-target="metric"]', 'metric target');
    await waitUi(cdp, 'composer opens for metric', (u) => u.composer && u.composer.text === '');
    await clickWb(cdp, '#composerText', 'composer textarea');
    await insertText(cdp, '这个数字和报名说明里的口径不一致。');
    await pressSubmitShortcut(cdp);
    ui = await waitUi(cdp, 'third note added', (u) => u.notes.length === 3);
    check('B7', '第三条批注用键盘提交，编号为 3', ui.notes[2].id === 'n-1-3' && ui.notes[2].number === '3', { note: ui.notes[2].comment });

    // note 4: a second note on the same target, then delete it
    await clickWb(cdp, '.mark-target[data-mark-target="headline"]', 'headline target again');
    await waitUi(cdp, 'composer opens for second headline note', (u) => u.composer && u.composer.text === '');
    await clickWb(cdp, '#composerText', 'composer textarea');
    await insertText(cdp, '同一目标再补一条，用来验证同锚编号错开与删除不进入批次。');
    await clickWb(cdp, '[data-action="add-note"]', 'add note 4');
    ui = await waitUi(cdp, 'fourth note added', (u) => u.notes.length === 4);
    await sleep(160);
    ui = await getUi(cdp);
    const headlinePins = ui.pins.filter((p) => ['n-1-1', 'n-1-4'].includes(p.id)).sort((a, b) => Number(a.stackIndex) - Number(b.stackIndex));
    check('B7a', '同一目标可再添一条批注，两条编号在成果上错开显示', headlinePins.length === 2 && headlinePins[0].stackIndex === '0' && headlinePins[1].stackIndex === '1' && headlinePins[0].left !== headlinePins[1].left, { pins: headlinePins });
    await clickWb(cdp, '[data-action="delete-note"][data-note-id="n-1-4"]', 'delete note 4');
    ui = await waitUi(cdp, 'fourth note deleted', (u) => u.notes.length === 3 && !u.notes.some((n) => n.id === 'n-1-4'));
    check('B8', '删除草稿批注后列表与编号不留下幽灵条目', ui.railTotal === '3 条' && ui.pins.length === 3, { railTotal: ui.railTotal, pins: ui.pins });

    // include toggle note 3
    const includeInfo = await clickWb(cdp, 'input[data-action="toggle-include"][data-note-id="n-1-3"]', 'exclude note 3 checkbox');
    ui = await waitUi(cdp, 'note 3 excluded', (u) => u.notes.find((n) => n.id === 'n-1-3').actions.some((a) => a.action === 'toggle-include' && a.checked === false));
    check('B9', '真实点击「纳入本批」复选框排除第 3 条，批次条只计 2 条', ui.batchBar.text.includes('本批纳入 2 条') && ui.notes.find((n) => n.id === 'n-1-3').actions.find((a) => a.action === 'toggle-include').checked === false, { bar: ui.batchBar.text, click: includeInfo });
    await screenshot(cdp, '03-draft-batch-ready-1440.png');

    // select pin ↔ card
    await clickWb(cdp, '.pin[data-note-id="n-1-1"]', 'pin 1');
    ui = await waitUi(cdp, 'pin 1 selects card', (u) => u.notes.find((n) => n.id === 'n-1-1').selected);
    const focusPin = await focusInfo(cdp);
    check('B10', '点成果编号 → 批注栏对应卡片选中并获得焦点（同页双向定位）', ui.notes.find((n) => n.id === 'n-1-1').selected && focusPin.key === 'note-n-1-1' && ui.targets.find((t) => t.id === 'headline').targeted, { focus: focusPin, selected: ui.notes.find((n) => n.id === 'n-1-1').selected });
    await clickWb(cdp, '[data-action="locate"][data-note-id="n-1-2"]', 'locate note 2');
    await sleep(250);
    ui = await getUi(cdp);
    check('B11', '点批注卡「定位」→ 成果对应元素高亮并回到视区', ui.targets.find((t) => t.id === 'cta').targeted && ui.notes.find((n) => n.id === 'n-1-2').selected, ui.targets);
    await clickWb(cdp, '.pin[data-note-id="n-1-1"]', 'pin 1 again to inspect replies later');

    // submit batch
    await clickWb(cdp, '[data-action="submit-batch"]', 'submit batch');
    let state = await waitState(cdp, 'batch leaves sending and user message observed', (s) => s.batches.length === 1 && ['submitted', 'error-ai', 'replied'].includes(s.batches[0].status), 15000);
    evidence.batchAfterSubmit = state.batches[0];
    evidence.notesAfterSubmit = state.notes.map((n) => ({ id: n.id, status: n.status }));
    const chatInfo = JSON.parse(await cdp.roomEval(`(() => {
      const nodes = [...document.querySelectorAll('[data-chat-flow-kind]')];
      const user = nodes.find((el) => el.getAttribute('data-chat-flow-kind') === 'user' && el.innerText.includes('[[M5D_BATCH b-1]]'));
      const errors = nodes.filter((el) => el.getAttribute('data-chat-flow-kind') === 'turn-error').map((el) => el.innerText.slice(0, 500));
      return JSON.stringify({ userFound: !!user, userText: user ? user.innerText.slice(0, 2200) : '', kinds: nodes.map((el) => el.getAttribute('data-chat-flow-kind')), errors: errors.slice(-2), composerValues: [...document.querySelectorAll('[contenteditable="true"], textarea')].map((el) => (el.value !== undefined ? el.value : el.innerText).slice(0, 260)) });
    })()`));
    evidence.chatAfterSubmit = chatInfo;
    check('B12', '「提交本批」经真实 DSH 输入区发送，聊天记录出现本批用户消息', chatInfo.userFound && chatInfo.userText.includes('noteId=n-1-1') && chatInfo.userText.includes('noteId=n-1-2') && !chatInfo.userText.includes('noteId=n-1-3') && !chatInfo.userText.includes('n-1-4'), { userFound: chatInfo.userFound, hasN1: chatInfo.userText.includes('noteId=n-1-1'), hasN2: chatInfo.userText.includes('noteId=n-1-2'), hasN3: chatInfo.userText.includes('noteId=n-1-3') });
    check('B13', '提交后可见状态机不把部分勾选/已删批注写成 sent，用户消息回显后 1/2 为待回应、3 仍待发送', ['sent', 'waiting'].includes(state.notes.find((n) => n.id === 'n-1-1').status) && ['sent', 'waiting'].includes(state.notes.find((n) => n.id === 'n-1-2').status) && state.notes.find((n) => n.id === 'n-1-3').status === 'draft', evidence.notesAfterSubmit);
    await screenshot(cdp, '04-batch-submitted-1440.png');
    const noRealReply = await waitState(cdp, 'wait for REAL model reply and mapping', (s) => s.batches[0].status !== 'submitted', REAL_WAIT_MS).catch(() => null);
    if (noRealReply) evidence.realAiOutcome = { status: noRealReply.batches[0].status, error: noRealReply.batches[0].error || '', replyCount: noRealReply.batches[0].replyCount || 0, repliedAt: noRealReply.batches[0].repliedAt || '' };
    else evidence.realAiOutcome = { status: 'still-submitted-after-' + REAL_WAIT_MS + 'ms', error: '', replyCount: 0, repliedAt: '' };
    const realOutcomeOk = Boolean(noRealReply && noRealReply.batches[0].status === 'replied' && noRealReply.notes.find((n) => n.id === 'n-1-1').reply.length > 0 && noRealReply.notes.find((n) => n.id === 'n-1-2').reply.length > 0);
    check('B14', '真实模型在本轮返回回执并完成同页映射（未注入任何夹具）', realOutcomeOk, evidence.realAiOutcome);
    if (!realOutcomeOk) throw new Error('real model did not produce mapped replies; outcome=' + JSON.stringify(evidence.realAiOutcome));

    // C. Map the reply rendered by DSH itself; no fixture is injected anywhere in this script.
      state = await getState(cdp);
      evidence.realAiState = state.batches.map((b) => ({ id: b.id, status: b.status, replyCount: b.replyCount, repliedAt: b.repliedAt, noteIds: b.noteIds }));
      evidence.realAiNotes = state.notes.map((n) => ({ id: n.id, status: n.status, reply: n.reply, replyReceivedAt: n.replyReceivedAt || '' }));
      evidence.realAiAssistant = JSON.parse(await cdp.roomEval(`(() => {
        const nodes = [...document.querySelectorAll('[data-chat-flow-kind]')];
        const userIndex = nodes.findIndex((el) => (el.getAttribute('data-chat-flow-kind') || '') === 'user' && el.innerText.includes('[[M5D_BATCH b-1]]'));
        const nodesAfter = userIndex === -1 ? [] : nodes.slice(userIndex + 1);
        const assistant = [];
        for (const el of nodesAfter) {
          const kind = el.getAttribute('data-chat-flow-kind') || '';
          if (kind === 'user') break;
          if (kind.startsWith('assistant') || kind === 'reply' || kind === 'assistant-message') assistant.push({ kind, text: el.innerText.slice(0, 6000) });
        }
        return JSON.stringify({ userIndex, kinds: nodes.map((el) => el.getAttribute('data-chat-flow-kind')), assistant, fixtureNodes: document.querySelectorAll('[data-m5d-fixture]').length });
      })()`));
      await sleep(200);
      ui = await getUi(cdp);
      check('C1', '真实模型回执按 batchId/noteId 映射到 1、2 条，未纳入的第 3 条仍为草稿（无夹具节点）', state.batches[0].status === 'replied' && state.batches[0].replyCount === 2 && state.notes.find((n) => n.id === 'n-1-1').status === 'waiting' && state.notes.find((n) => n.id === 'n-1-2').status === 'waiting' && state.notes.find((n) => n.id === 'n-1-1').reply.length > 0 && state.notes.find((n) => n.id === 'n-1-2').reply.length > 0 && state.notes.find((n) => n.id === 'n-1-3').status === 'draft' && state.notes.length === 3 && evidence.realAiAssistant.assistant.length > 0 && evidence.realAiAssistant.fixtureNodes === 0, { batch: state.batches[0], replies: evidence.realAiNotes.map((n) => ({ id: n.id, status: n.status, reply: n.reply.slice(0, 220) })), assistantKinds: evidence.realAiAssistant.assistant.map((a) => a.kind), fixtureNodes: evidence.realAiAssistant.fixtureNodes });
      check('C2', '真实模型回执原地出现在各自批注卡，批次条进入已收到回执态', ui.notes.find((n) => n.id === 'n-1-1').reply === state.notes.find((n) => n.id === 'n-1-1').reply && ui.notes.find((n) => n.id === 'n-1-2').reply === state.notes.find((n) => n.id === 'n-1-2').reply && ui.notes.find((n) => n.id === 'n-1-1').reply.length > 0 && ui.notes.find((n) => n.id === 'n-1-2').reply.length > 0 && ui.batchBar.state === 'replied' && ui.batchBar.text.includes('已收到 AI 回执'), { bar: ui.batchBar.text, reply1: ui.notes.find((n) => n.id === 'n-1-1').reply.slice(0, 120), reply2: ui.notes.find((n) => n.id === 'n-1-2').reply.slice(0, 120) });
      await screenshot(cdp, '05-real-ai-replies-1440.png');
      await screenshot(cdp, '05b-real-ai-replies-closeup.png', clipFromUi(ui));

    const realReply1 = state.notes.find((n) => n.id === 'n-1-1').reply;
    const realReply2 = state.notes.find((n) => n.id === 'n-1-2').reply;
    await clickWb(cdp, '[data-action="resolve-note"][data-note-id="n-1-1"]', 'resolve note 1');
    state = await waitState(cdp, 'note 1 resolved', (s) => s.notes.find((n) => n.id === 'n-1-1').status === 'resolved');
    ui = await getUi(cdp);
    check('C3', '点「确认解决」后第 1 条进入已解决，真实回执文本保留，第 2 条仍待确认', state.notes.find((n) => n.id === 'n-1-1').status === 'resolved' && ui.notes.find((n) => n.id === 'n-1-1').reply === realReply1 && realReply1.length > 0 && ui.notes.find((n) => n.id === 'n-1-2').status === 'waiting' && ui.notes.find((n) => n.id === 'n-1-2').reply === realReply2, { statuses: state.notes.map((n) => `${n.id}:${n.status}`), reply1: realReply1.slice(0, 140) });
    await screenshot(cdp, '06-resolved-1440.png');

    await clickWb(cdp, '[data-action="reopen-note"][data-note-id="n-1-1"]', 'reopen note 1');
    state = await waitState(cdp, 'note 1 reopened', (s) => s.notes.find((n) => n.id === 'n-1-1').status === 'waiting');
    ui = await getUi(cdp);
    check('C4', '「重新打开」回到待确认且不丢真实回执，可再次确认解决', state.notes.find((n) => n.id === 'n-1-1').status === 'waiting' && ui.notes.find((n) => n.id === 'n-1-1').reply === realReply1 && realReply1.length > 0 && ui.notes.find((n) => n.id === 'n-1-1').actions.some((a) => a.action === 'resolve-note'), { reply: ui.notes.find((n) => n.id === 'n-1-1').reply.slice(0, 140) });
    await screenshot(cdp, '07-reopened-1440.png');

    // D. native fullscreen then responsive 1024 / 640
    await clickSelector(cdp, '[data-sidebar-right-mode="fullscreen"]', 'native right-panel fullscreen button');
    await waitFor(async () => {
      const r = JSON.parse(await cdp.roomEval(`(() => { const h = ${TAB_HOST}; if (!h) return JSON.stringify({ ok: false }); const r = h.getBoundingClientRect(); return JSON.stringify({ ok: true, w: r.width, mode: document.querySelector('[data-sidebar-right-mode]')?.getAttribute('data-sidebar-right-mode') }); })()`));
      return r.ok && r.w > 1000;
    }, 5000, 150, 'right panel fills 1440 viewport');
    ui = await getUi(cdp);
    evidence.fullscreen1440 = ui;
    check('D1', '点击 DSH 原生「全屏」后右栏铺满 1440 视口，工作台跟随扩展且双栏并排', ui.host.w > 1000 && ui.host.h > 500 && ui.gridColumns.split(' ').filter(Boolean).length === 2 && ui.shellOverflow.scrollW <= ui.shellOverflow.clientW + 1, { host: ui.host, grid: ui.gridColumns, doc: ui.doc, rail: ui.rail });
    await screenshot(cdp, '08-fullscreen-1440.png');

    await setViewport(cdp, 1024, 1000);
    ui = await waitFor(async () => { const u = await getUi(cdp); return u.mounted && Math.abs(u.host.w - 1024) < 8 ? u : null; }, 4000, 180, 'workbench reflows at 1024').catch(async () => getUi(cdp));
    evidence.viewport1024 = ui;
    check('D2', '1024 视口：成果/批注重排为并排，栏内无横向溢出', Math.abs(ui.host.w - 1024) < 10 && ui.gridColumns.split(' ').filter(Boolean).length === 2 && ui.shellOverflow.scrollW <= ui.shellOverflow.clientW + 1 && ui.notes.length === 3, { host: ui.host, grid: ui.gridColumns, overflow: ui.shellOverflow, viewport: ui.viewport });
    await screenshot(cdp, '09-fullscreen-1024.png');

    await setViewport(cdp, 640, 1000);
    ui = await waitFor(async () => { const u = await getUi(cdp); return u.mounted && u.host.w < 700 ? u : null; }, 4000, 180, 'workbench reflows at 640').catch(async () => getUi(cdp));
    evidence.viewport640 = ui;
    check('D3', '640 视口：右栏页签改为上成果/下批注的纵向布局，两区不重叠、无横向滚动，批注多时仅在清单内部纵向滚动', ui.host.w <= 650 && ui.gridColumns.split(' ').filter(Boolean).length === 1 && ui.shellOverflow.scrollW <= ui.shellOverflow.clientW + 1 && ui.shellOverflow.scrollH <= ui.shellOverflow.clientH + 1 && ui.cardsScroll.scrollH > ui.cardsScroll.clientH && ui.notes.length === 3 && ui.doc && ui.rail && Math.abs(ui.doc.bottom - ui.rail.y) <= 2 && ui.doc.h > 100 && ui.rail.h > 200, { host: ui.host, grid: ui.gridColumns, overflow: ui.shellOverflow, cardsScroll: ui.cardsScroll, doc: ui.doc, rail: ui.rail, viewport: ui.viewport });
    await screenshot(cdp, '10-fullscreen-640.png');
    await screenshot(cdp, '10b-workbench-640-closeup.png', clipFromUi(ui));

    // leave the panel full-screen? restore to prove native toggle back
    await setViewport(cdp, 1440, 1000);
    await sleep(400);
    const backButton = await cdp.roomEval(`(() => { const b = document.querySelector('[data-sidebar-right-mode="push"]'); if (!b) return false; b.click(); return true; })()`);
    await sleep(600);
    ui = await getUi(cdp);
    evidence.afterExitFullscreen = { clicked: backButton, host: ui.host, viewport: ui.viewport };

    evidence.consoleTail = cdp.console.slice(-30).map(redact);
    evidence.exceptions = cdp.exceptions.map(redact);
    check('E1', '运行期间没有未捕获页面异常', cdp.exceptions.length === 0, cdp.exceptions.slice(0, 3));
    evidence.ok = checks.length > 0 && checks.every((c) => c.pass);
  } catch (error) {
    evidence.error = redact(error && error.stack || String(error));
    log('M5D RUN ERROR: ' + evidence.error);
    if (chrome && chrome.cdp && env.origin) {
      try {
        evidence.failureState = JSON.parse(await chrome.cdp.roomEval(`JSON.stringify({
          href: location.href.replace(/token=[^&]+/, 'token=[REDACTED]'), bodyText: document.body.innerText.slice(0, 2400),
          exists: { dock: !!${DOCK_HOST}, tab: !!${TAB_HOST}, shadow: !!(${TAB_HOST} && ${TAB_HOST}.shadowRoot) },
          buttons: [...document.querySelectorAll('button')].slice(0, 60).map((b) => ({ label: b.getAttribute('aria-label'), text: b.innerText.trim().slice(0, 40) })),
        })`));
        await screenshot(chrome.cdp, '99-failure.png');
      } catch (error2) { evidence.failureStateError = redact(String(error2)); }
    }
  } finally {
    if (chrome && chrome.cdp) chrome.cdp.close();
    if (chrome) await killTree(chrome.child);
    if (dsh) await killTree(dsh.child);
    evidence.finishedAt = new Date().toISOString();
    evidence.checks = checks;
    writeFileSync(join(OUT, 'result.json'), JSON.stringify(evidence, null, 2) + '\n');
    writeFileSync(join(OUT, 'dsh-log-redacted.txt'), redact(env.dshLog).slice(-30000));
    writeFileSync(join(OUT, 'chrome-log-redacted.txt'), redact(env.chromeLog).slice(-10000));
    if (!KEEP && env.runRoot) rmSync(env.runRoot, { recursive: true, force: true });
    else if (env.runRoot) log('kept ' + env.runRoot);
  }
  log('\nM5D RESULT ' + (evidence.ok ? 'OK' : 'NOT OK') + ' — ' + checks.filter((c) => c.pass).length + '/' + checks.length + ' checks pass');
  if (!evidence.ok) process.exitCode = 1;
}

main().catch((error) => { console.error(redact(error && error.stack || String(error))); process.exitCode = 1; });
