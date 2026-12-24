#!/usr/bin/env node
// M5c feasibility probe: isolated DSH_HOME + headless Chrome.
// Verifies (1) a custom component in conversation.input.dock is visible in the main window,
// (2) inputActions.insertText can write a draft, (3) sidebarRight.openTab() docks a custom review
// tab in the main window, and (4) sidebarRight.float() moves that tab to an in-window floating pane.
// The session-panel section is registered but only observed (blank session has no Chat aside).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = process.env.M5C_PROBE_PLUGIN || join(HERE, 'plugin');
const DSH_APP = process.env.DSH_APP_BIN || '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness';
const DSH_BIN = process.env.DSH_BIN || '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js';
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUT = process.env.M5C_PROBE_OUT || join(HERE, 'out');
const KEEP = process.argv.includes('--keep');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const evidence = { startedAt: new Date().toISOString(), suite: 'dsh-workbench M5c main-window feasibility probe', ok: false };

function log(s) { console.log(s); }
function redact(s) {
  return String(s)
    .replace(/(token=)[A-Za-z0-9_-]+/g, '$1[REDACTED]')
    .replace(/(?<![A-Za-z0-9])(m5c-probe-draft-)[a-z0-9]+/g, '$1[MARK]');
}
function check(id, label, ok, detail = '') {
  checks.push({ id, label, pass: Boolean(ok), detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
  log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${label}${detail ? ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`);
  return Boolean(ok);
}
async function waitFor(fn, timeoutMs = 15000, intervalMs = 150, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try { const v = await fn(); if (v) return v; } catch (e) { lastError = e; }
    await sleep(intervalMs);
  }
  throw new Error(`timeout: ${label}${lastError ? ' — ' + lastError.message : ''}`);
}
function freePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
  });
}
async function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  try { child.kill('SIGTERM'); } catch {}
  const exited = new Promise((r) => child.once('exit', r));
  await Promise.race([exited, sleep(5000)]);
  if (child.exitCode === null) { try { child.kill('SIGKILL'); } catch {} await Promise.race([exited, sleep(1500)]); }
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map(); this.contexts = new Map(); this.console = []; this.exceptions = [];
    ws.addEventListener('message', (e) => this.onMessage(e));
  }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', () => rej(new Error('CDP connect failed')), { once: true });
    });
    return new CDP(ws);
  }
  onMessage(event) {
    const m = JSON.parse(String(event.data));
    if (m.id) {
      const p = this.pending.get(m.id); if (!p) return; this.pending.delete(m.id);
      m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); return;
    }
    if (m.method === 'Runtime.executionContextCreated') {
      const c = m.params.context;
      if (c.auxData && c.auxData.isDefault === false) return;
      this.contexts.set(c.id, { id: c.id, origin: c.origin, name: c.name });
    } else if (m.method === 'Runtime.executionContextDestroyed') {
      this.contexts.delete(m.params.executionContextId);
    } else if (m.method === 'Runtime.executionContextsCleared') {
      this.contexts.clear();
    } else if (m.method === 'Runtime.consoleAPICalled') {
      this.console.push(m.params.args.map((a) => a.value || a.description || '').join(' '));
    } else if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      this.exceptions.push(d.text || (d.exception && d.exception.description) || 'exception');
    }
  }
  send(method, params = {}) {
    return new Promise((res, rej) => {
      const id = ++this.seq; this.pending.set(id, { resolve: res, reject: rej });
      try { this.ws.send(JSON.stringify({ id, method, params })); } catch (e) { this.pending.delete(id); rej(e); }
    });
  }
  async evalContext(contextId, expression) {
    const r = await this.send('Runtime.evaluate', { contextId, expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) {
      const ex = r.exceptionDetails.exception;
      throw new Error('page eval failed: ' + (ex && (ex.description || ex.value) || r.exceptionDetails.text));
    }
    return r.result.value;
  }
  async findContext(prefix) {
    for (const c of [...this.contexts.values()]) {
      try {
        if (c.origin && !c.origin.startsWith(prefix)) continue;
        const href = await this.evalContext(c.id, 'location.href');
        if (typeof href === 'string' && href.startsWith(prefix)) return c.id;
      } catch {}
    }
    return null;
  }
  async roomEval(expression, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs; let last;
    while (Date.now() < deadline) {
      const contextId = await this.findContext(env.origin);
      if (contextId) {
        try { return await this.evalContext(contextId, expression); } catch (e) { last = e; }
      }
      await sleep(100);
    }
    throw new Error('room eval failed: ' + (last && last.message || last));
  }
  async navigate(url) {
    await this.send('Page.navigate', { url });
    await waitFor(async () => {
      try { return await this.roomEval(`document.readyState === 'complete' && !!document.body`); } catch { return false; }
    }, 30000, 200, 'DSH page load');
  }
  close() { try { this.ws.close(); } catch {} }
}

const env = { runRoot: '', workspace: '', home: '', dshPort: 0, debugPort: 0, origin: '', dshLog: '', chromeLog: '' };

function makeProfile(home) {
  const web = join(home, 'profiles', 'web');
  mkdirSync(join(web, 'node_modules', '@local'), { recursive: true });
  symlinkSync(PLUGIN, join(web, 'node_modules', '@local', 'm5c-probe'), 'dir');
  writeFileSync(join(web, 'package.json'), JSON.stringify({
    name: 'dsh-profile-web', private: true,
    dependencies: { '@local/m5c-probe': 'link:' + PLUGIN },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@local/m5c-probe'] } },
  }, null, 2) + '\n');
}

function readWorkspace(home) {
  try {
    const data = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8'));
    const id = data.global.defaultWorkspaceId; const ws = data.tables.workspaces[id];
    // DSH persists the workspace cwd under environments[].resources[] rather than on the workspace row.
    const envRow = ws.defaultEnvironmentId ? data.tables.environments?.[ws.defaultEnvironmentId] : null;
    const dir = envRow?.resources?.find((r) => r.kind === 'dir');
    return { id, path: ws.path || dir?.path, sessions: ws.sessionIds };
  } catch { return null; }
}

function startDsh(home) {
  return new Promise((res, rej) => {
    const child = spawn(DSH_APP, ['--expose-internals', DSH_BIN, '--profile', 'web', '--host', '127.0.0.1', '--port', String(env.dshPort), '--no-open'], {
      cwd: env.workspace, env: { ...process.env, DSH_HOME: home, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let buffer = ''; let settled = false;
    const onData = (chunk) => {
      buffer += String(chunk); env.dshLog += String(chunk);
      const m = buffer.match(new RegExp('http://127\\.0\\.0\\.1:' + env.dshPort + '/\\?token=[A-Za-z0-9_-]+'));
      if (m && !settled) { settled = true; res({ child, url: m[0] }); }
    };
    child.stdout.on('data', onData); child.stderr.on('data', onData);
    child.once('error', (e) => { if (!settled) { settled = true; rej(e); } });
    child.once('exit', (code, signal) => { if (!settled) { settled = true; rej(new Error(`DSH exited on startup code=${code} signal=${signal}\n${buffer.slice(-2000)}`)); } });
    setTimeout(() => { if (!settled) { settled = true; try { child.kill('SIGKILL'); } catch {} rej(new Error('DSH URL timeout\n' + buffer.slice(-2000))); } }, 30000);
  });
}

async function startChrome(profileDir) {
  const child = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${env.debugPort}`, `--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-background-networking', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.on('data', (c) => { env.chromeLog += String(c); });
  await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${env.debugPort}/json/version`)).ok; } catch { return false; } }, 15000, 200, 'Chrome DevTools port');
  const list = await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json();
  const page = list.find((t) => t.type === 'page');
  if (!page) throw new Error('Chrome has no page target');
  const cdp = await CDP.open(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  return { child, cdp };
}

async function screenshot(cdp, name) {
  const r = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  writeFileSync(join(OUT, name), Buffer.from(r.data, 'base64'));
  return name;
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
  // geometry is collected after scrollIntoView in the same evaluation, so layout is current
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: info.x, y: info.y, button: 'none' });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: info.x, y: info.y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: info.x, y: info.y, button: 'left', clickCount: 1 });
  return info;
}

async function clickExpression(cdp, elementExpression, label) {
  const info = JSON.parse(await cdp.roomEval(`(() => {
    const el = ${elementExpression};
    if (!el) return JSON.stringify({ ok: false });
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return JSON.stringify({ ok: true, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, disabled: !!el.disabled });
  })()`));
  if (!info.ok) throw new Error('click target missing: ' + label);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: info.x, y: info.y, button: 'none' });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: info.x, y: info.y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: info.x, y: info.y, button: 'left', clickCount: 1 });
  return info;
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
  await sleep(600);
  // Dismiss any dialog, e.g. preview notice.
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

async function main() {
  rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
  // DSH_BIN lives inside app.asar, invisible to plain Node existsSync; the Electron binary loads it.
  if (!existsSync(DSH_APP) || !existsSync(CHROME) || !existsSync(PLUGIN)) throw new Error('missing prerequisite');
  env.runRoot = mkdtempSync(join(tmpdir(), 'dsh-m5c-probe-'));
  env.workspace = join(env.runRoot, 'workspace'); mkdirSync(env.workspace, { recursive: true });
  env.home = join(env.runRoot, 'home'); mkdirSync(env.home, { recursive: true });
  env.dshPort = await freePort(); env.debugPort = await freePort();
  makeProfile(env.home);
  let dsh, chrome;
  try {
    dsh = await startDsh(env.home);
    env.url = dsh.url;
    env.origin = new URL(dsh.url).origin;
    evidence.origin = env.origin; evidence.port = env.dshPort;
    log('DSH started at isolated origin ' + env.origin);
    chrome = await startChrome(join(env.runRoot, 'chrome'));
    const cdp = chrome.cdp;
    const sessionId = await bootSession(cdp, env.home);
    evidence.sessionId = sessionId;
    log('session ' + sessionId);
    let dockInfo = null;
    try {
      await waitFor(async () => Boolean(await cdp.roomEval(`!!document.querySelector('[data-m5c-probe="dock"]')`)), 30000, 300, 'probe dock visible');
      dockInfo = JSON.parse(await cdp.roomEval(`(() => {
        const el = document.querySelector('[data-m5c-probe="dock"]');
        const r = el.getBoundingClientRect();
        const comp = el.closest('[data-composer-card]') || document.querySelector('[data-composer-card]');
        const cr = comp ? comp.getBoundingClientRect() : null;
        const style = getComputedStyle(el);
        return JSON.stringify({
          inBody: el.isConnected, width: r.width, height: r.height, top: r.top, bottom: r.bottom,
          display: style.display, visibility: style.visibility, opacity: style.opacity,
          sessionAttr: el.getAttribute('data-m5c-probe-session'),
          text: el.innerText,
          parentTag: el.parentElement && el.parentElement.tagName,
          parentClass: el.parentElement && el.parentElement.className,
          composerFound: !!comp, composerRect: cr ? { top: cr.top, bottom: cr.bottom, height: cr.height } : null,
          contentEditables: [...document.querySelectorAll('[contenteditable="true"]')].map((x) => ({ tag: x.tagName, cls: x.className, text: x.innerText.slice(0, 120) })),
          textareas: [...document.querySelectorAll('textarea')].map((x) => ({ cls: x.className, value: x.value.slice(0, 120) })),
          debug: window.__m5cProbeDockDebug || null,
        });
      })()`));
      evidence.dock = dockInfo;
      check('P1', 'conversation.input.dock 自定义组件出现在真实主窗', dockInfo.inBody && dockInfo.width > 100 && dockInfo.height > 10 && dockInfo.visibility !== 'hidden' && dockInfo.display !== 'none', { width: Math.round(dockInfo.width), height: Math.round(dockInfo.height), parent: dockInfo.parentTag, parentClass: String(dockInfo.parentClass).slice(0, 80) });
      check('P2', '广告槽的 props 带有正确 sessionId', dockInfo.sessionAttr === sessionId, { prop: dockInfo.sessionAttr, expected: sessionId });
      check('P3', '广告槽的 props 带有 inputActions', Boolean(dockInfo.debug && dockInfo.debug.actionMethods && dockInfo.debug.actionMethods.length), { methods: dockInfo.debug && dockInfo.debug.actionMethods, keys: dockInfo.debug && dockInfo.debug.keys });
      check('P4', '探针位于主窗常规 DOM（非 iframe），并在输入区上方可见', dockInfo.parentTag && dockInfo.parentTag !== 'IFRAME' && dockInfo.top >= 0 && dockInfo.bottom <= 1000, { top: Math.round(dockInfo.top), bottom: Math.round(dockInfo.bottom) });
      await screenshot(cdp, '01-main-window-dock.png');
    } catch (e) {
      evidence.dockError = redact(e && e.stack || String(e));
      check('P1', 'conversation.input.dock 自定义组件出现在真实主窗', false, String(e.message || e));
      await screenshot(cdp, '01-main-window-dock-FAILED.png').catch(() => {});
    }

    // 2) real mouse click -> composer draft
    try {
      const clickInfo = await clickSelector(cdp, '[data-m5c-probe-insert]', 'probe insert button');
      log('  clicked probe insert at ' + JSON.stringify(clickInfo));
      await waitFor(async () => Boolean(await cdp.roomEval(`window.__m5cProbeInsert`)), 8000, 100, 'probe handler');
      const insert = JSON.parse(await cdp.roomEval(`JSON.stringify(window.__m5cProbeInsert)`));
      evidence.insert = insert;
      check('P5', '点击探针按钮后 inputActions.insertText(marker, captureInsertion()) 返回 true', insert.inserted === true, insert);
      const draft = await waitFor(async () => {
        const v = JSON.parse(await cdp.roomEval(`(() => {
          const marker = (window.__m5cProbeInsert || {}).marker || '';
          if (!marker) return JSON.stringify({ found: false });
          const candidates = [...document.querySelectorAll('[contenteditable="true"], textarea, input')].filter((x) => x !== document.querySelector('[data-m5c-probe]'));
          const hit = candidates.find((x) => ((x.value !== undefined ? x.value : x.innerText) || '').includes(marker));
          return JSON.stringify({ found: !!hit, tag: hit && hit.tagName, cls: hit && hit.className, value: hit ? String(hit.value !== undefined ? hit.value : hit.innerText).slice(0, 200) : null, candidateCount: candidates.length,
            lastCandidates: candidates.map((x) => ({ tag: x.tagName, cls: String(x.className).slice(0, 80), text: String(x.value !== undefined ? x.value : x.innerText).slice(0, 80) })).slice(-5) });
        })()`));
        return v.found ? v : null;
      }, 7000, 150, 'draft marker in composer');
      evidence.draft = draft;
      check('P6', '标记确实写入主窗输入框草稿（不只在探针自报状态里）', draft.found === true, { tag: draft.tag, cls: String(draft.cls).slice(0, 80), candidateCount: draft.candidateCount });
      await screenshot(cdp, '02-draft-inserted.png');
    } catch (e) {
      evidence.insertError = redact(e && e.stack || String(e));
      check('P5', '点击探针按钮后 inputActions.insertText 生效', false, String(e.message || e));
      evidence.domAfterInsert = JSON.parse(await cdp.roomEval(`JSON.stringify({ inputs: [...document.querySelectorAll('[contenteditable="true"], textarea, input')].map((x) => ({ tag: x.tagName, cls: String(x.className).slice(0, 80), text: String(x.value !== undefined ? x.value : x.innerText).slice(0, 160) })), probe: !!document.querySelector('[data-m5c-probe="dock"]'), debug: window.__m5cProbeDockDebug || null })`)).catch(() => null);
      await screenshot(cdp, '02-draft-inserted-FAILED.png').catch(() => {});
    }

    // 3) docked sidebar tab via sidebarRight.openTab()
    try {
      const clickInfo = await clickSelector(cdp, '[data-m5c-probe-open]', 'probe open docked button');
      log('  clicked probe open at ' + JSON.stringify(clickInfo));
      await waitFor(async () => Boolean(await cdp.roomEval(`window.__m5cProbeDockTab`)), 8000, 100, 'docked tab handler');
      const dockTabAction = JSON.parse(await cdp.roomEval(`JSON.stringify(window.__m5cProbeDockTab)`));
      evidence.dockTabAction = dockTabAction;
      const dockedTab = await waitFor(async () => {
        const s = await cdp.roomEval(`(() => {
          const el = document.querySelector('[data-m5c-probe-tab]');
          return el ? JSON.stringify({ kind: el.getAttribute('data-m5c-probe-tab'), text: el.innerText, rect: (() => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })() }) : '';
        })()`);
        return s && JSON.parse(s).kind === 'docked' ? s : null;
      }, 8000, 150, 'docked tab body');
      evidence.dockedTab = JSON.parse(dockedTab);
      // The right sidebar slides in; wait until the tab body is actually inside the 1440px viewport.
      await sleep(900);
      const settledTab = await waitFor(async () => {
        const s = await cdp.roomEval(`(() => {
          const el = document.querySelector('[data-m5c-probe-tab]');
          if (!el) return '';
          const r = el.getBoundingClientRect();
          return JSON.stringify({ kind: el.getAttribute('data-m5c-probe-tab'), text: el.innerText, insideViewport: r.right > 0 && r.left < innerWidth && r.width > 100, rect: { x: r.left, y: r.top, w: r.width, h: r.height }, innerWidth });
        })()`);
        return s && JSON.parse(s).insideViewport ? s : null;
      }, 5000, 150, 'docked tab settled inside viewport');
      evidence.dockedTabSettled = JSON.parse(settledTab);
      const listDocked = await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json();
      evidence.pageTargetCountAfterDocked = listDocked.filter((t) => t.type === 'page').length;
      check('P7', 'sidebarRight.openTab 把自定义页签放进主窗停靠右侧栏（isFloating=false）', Boolean(dockTabAction && dockTabAction.active && dockTabAction.floated === false) && evidence.dockedTab.kind === 'docked', { action: dockTabAction, tab: evidence.dockedTab });
      check('P8', '停靠页签出现后仍然只有一个页面目标', evidence.pageTargetCountAfterDocked === 1, { pageTargetCount: evidence.pageTargetCountAfterDocked });
      await screenshot(cdp, '03-docked-review-tab.png');
    } catch (e) {
      evidence.dockTabError = redact(e && e.stack || String(e));
      check('P7', 'sidebarRight.openTab 停靠页签', false, String(e.message || e));
      await screenshot(cdp, '03-docked-review-tab-FAILED.png').catch(() => {});
    }

    // 4) move the active tab into a same-window floating pane via sidebarRight.float()
    try {
      const clickInfo = await clickSelector(cdp, '[data-m5c-probe-float]', 'probe float button');
      log('  clicked probe float at ' + JSON.stringify(clickInfo));
      await waitFor(async () => Boolean(await cdp.roomEval(`window.__m5cProbeFloat`)), 8000, 100, 'float handler');
      const floatInfo = JSON.parse(await cdp.roomEval(`JSON.stringify(window.__m5cProbeFloat)`));
      evidence.floatAction = floatInfo;
      const tabInfo = await waitFor(async () => {
        const s = await cdp.roomEval(`(() => {
          const el = document.querySelector('[data-m5c-probe-tab]');
          return el ? JSON.stringify({ kind: el.getAttribute('data-m5c-probe-tab'), text: el.innerText, rect: (() => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })() }) : '';
        })()`);
        return s && JSON.parse(s).kind === 'float' ? s : null;
      }, 8000, 150, 'floating tab body');
      evidence.floatTab = JSON.parse(tabInfo);
      check('P9', 'sidebarRight.float 未抛错，探针页签以同窗浮动呈现（isFloating=true）', Boolean(floatInfo && floatInfo.floated) && evidence.floatTab.kind === 'float', { action: floatInfo, tab: evidence.floatTab });
      await screenshot(cdp, '04-floating-review-pane.png');
      const listAfterFloat = await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json();
      evidence.targets = listAfterFloat.map((t) => ({ type: t.type, url: redact(t.url).slice(0, 160), title: t.title }));
      evidence.pageTargetCount = listAfterFloat.filter((t) => t.type === 'page').length;
      check('P10', '打开页签、再浮动后，仍然只有一个页面目标（没有创建新的 OS 窗口）', evidence.pageTargetCount === 1, { pageTargetCount: evidence.pageTargetCount });
    } catch (e) {
      evidence.floatError = redact(e && e.stack || String(e));
      check('P9', 'sidebarRight.float 同窗浮动', false, String(e.message || e));
      await screenshot(cdp, '04-floating-review-pane-FAILED.png').catch(() => {});
    }

    // 5) session panel availability observation (not a pass/fail check).
    // Official docs expose conversation.session.panel.section, but a blank new session is in the
    // Hero state and has no mounted session header / Chat aside. We only record what is observable here.
    try {
      const panelButtons = JSON.parse(await cdp.roomEval(`JSON.stringify([...document.querySelectorAll('button')]
        .map((b) => ({ label: b.getAttribute('aria-label'), title: b.getAttribute('title') }))
        .filter((b) => /会话面板|Session panel/i.test((b.label || '') + ' ' + (b.title || ''))))`));
      evidence.sessionPanelObservation = {
        runtimeAvailableOnBlankSession: panelButtons.length > 0,
        toggleCandidates: panelButtons,
        note: '空白新会话处于 Hero 态：未挂载会话标题栏工具区与 Chat aside，因此本轮没有运行时验证 conversation.session.panel.section；该候选仅基于 0.4.0-alpha.1 源码与 README 核对。',
      };
    } catch (e) {
      evidence.sessionPanelObservationError = redact(String(e));
    }
    evidence.consoleTail = cdp.console.slice(-20).map(redact);
    evidence.exceptions = cdp.exceptions.map(redact);
    evidence.ok = checks.length > 0 && checks.every((c) => c.pass);
  } catch (e) {
    evidence.error = redact(e && e.stack || String(e));
    log('PROBE ERROR: ' + evidence.error);
    if (chrome && chrome.cdp && env.origin) {
      try {
        evidence.failureState = JSON.parse(await chrome.cdp.roomEval(`JSON.stringify({
          href: location.href.replace(/token=[^&]+/, 'token=[REDACTED]'),
          bodyText: document.body.innerText.slice(0, 2000),
          buttons: [...document.querySelectorAll('button')].slice(0, 40).map((b) => ({ label: b.getAttribute('aria-label'), text: b.innerText.trim().slice(0, 40) })),
        })`));
        await screenshot(chrome.cdp, '00-failure.png');
      } catch (e2) { evidence.failureStateError = redact(String(e2)); }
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
  log('\nM5C PROBE ' + (evidence.ok ? 'OK' : 'NOT OK') + ' — ' + checks.filter((c) => c.pass).length + '/' + checks.length + ' checks pass');
  if (!evidence.ok) process.exitCode = 1;
}

main().catch((e) => { console.error(redact(e && e.stack || String(e))); process.exitCode = 1; });
