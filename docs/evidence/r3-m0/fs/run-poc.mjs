#!/usr/bin/env node
// R3-M0 ctx.fs + sandboxPolicy PoC runner.
// Isolated DSH_HOME (mkdtemp under /tmp) + independent DSH port + headless Chrome/CDP.
// Loads only @deepseek-ai/dsh-base, @deepseek-ai/dsh-web-app and the temporary probe plugin.
// Does NOT load the workbench/review packages, touch real ~/.dsh or the real workspace.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../../..');
const OUT = join(HERE, 'out');
const PLUGIN = join(HERE, 'probe-plugin');
const OUTSIDE = join(HERE, 'outside-sentinel');
const SENTINEL = join(OUTSIDE, 'sentinel.txt');
const OUTSIDE_NEW = join(OUTSIDE, 'never-created.txt');
const DSH_APP = process.env.DSH_APP_BIN || '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness';
const DSH_BIN = process.env.DSH_BIN || '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js';
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const redact = (s) => String(s).replace(/(token=)[A-Za-z0-9_-]+/g, '$1[REDACTED]');

function waitFor(fn, timeoutMs = 20000, intervalMs = 150, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  return (async () => {
    while (Date.now() < deadline) {
      try { const value = await fn(); if (value) return value; } catch (error) { lastError = error; }
      await sleep(intervalMs);
    }
    throw new Error(`timeout: ${label}${lastError ? ' — ' + lastError.message : ''}`);
  })();
}
function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}
async function waitChildGone(child, timeoutMs = 6000) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  const exited = new Promise((resolveExit) => child.once('exit', resolveExit));
  await Promise.race([exited, sleep(timeoutMs)]);
  if (child.exitCode === null && !child.signalCode) {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
    await Promise.race([exited, sleep(2000)]);
  }
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map(); this.contexts = new Map(); this.console = [];
    ws.addEventListener('message', (event) => this.onMessage(event));
  }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((resolveOpen, reject) => {
      ws.addEventListener('open', resolveOpen, { once: true });
      ws.addEventListener('error', () => reject(new Error('CDP ws failed')), { once: true });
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
    }
  }
  send(method, params = {}, timeoutMs = 30000) {
    return new Promise((resolveSend, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error('CDP timeout: ' + method));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolveSend(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      try { this.ws.send(JSON.stringify({ id, method, params })); } catch (error) {
        this.pending.delete(id); clearTimeout(timer); reject(error);
      }
    });
  }
  async evalContext(contextId, expression, timeoutMs = 30000) {
    const result = await this.send('Runtime.evaluate', {
      contextId, expression, awaitPromise: true, returnByValue: true, userGesture: true,
    }, timeoutMs);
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
  async eval(expression, timeoutMs = 20000) {
    return waitFor(async () => {
      const id = await this.findContext(env.origin);
      if (!id) return null;
      try { const value = await this.evalContext(id, expression, timeoutMs); return value === undefined ? null : value; } catch { return null; }
    }, timeoutMs, 150, 'page eval');
  }
  async run(expression, timeoutMs = 20000) {
    const id = await this.findContext(env.origin);
    if (!id) throw new Error('no page context');
    return this.evalContext(id, expression, timeoutMs);
  }
  close() {
    for (const pending of this.pending.values()) pending.reject(new Error('CDP closed'));
    this.pending.clear();
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

const env = { dshPort: 0, debugPort: 0, origin: '', dshLog: '', run: '', home: '', workspace: '' };

function makeProfile(home) {
  const web = join(home, 'profiles', 'web');
  mkdirSync(join(web, 'node_modules', '@local'), { recursive: true });
  symlinkSync(PLUGIN, join(web, 'node_modules', '@local', 'r3m0-fs-poc'), 'dir');
  writeFileSync(join(web, 'package.json'), JSON.stringify({
    name: 'dsh-profile-r3m0', private: true,
    dependencies: { '@local/r3m0-fs-poc': 'link:' + PLUGIN },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@local/r3m0-fs-poc'] } },
  }, null, 2) + '\n');
}
function seedWorkspace(home, workspace) {
  mkdirSync(join(home, 'storages'), { recursive: true });
  const wid = '7a000000-0000-4000-8000-000000000001';
  const eid = '7a000000-0000-4000-8000-000000000002';
  const now = new Date().toISOString();
  writeFileSync(join(home, 'storages', 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 3 },
    global: { initialized: true, defaultWorkspaceId: wid, workspaceIds: [wid], archivedSessionIds: [], pinnedSessionIds: [] },
    tables: {
      workspaces: { [wid]: { title: 'r3m0-fs-poc', defaultEnvironmentId: eid, sessionIds: [], createdAt: now, updatedAt: now } },
      environments: { [eid]: { resources: [{ kind: 'dir', path: workspace }], createdAt: now, updatedAt: now } },
    },
  }, null, 2) + '\n');
}
function readWorkspace(home) {
  try {
    const data = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8'));
    const id = data.global.defaultWorkspaceId;
    const ws = data.tables.workspaces[id];
    return { id, sessions: ws.sessionIds, path: ws.path };
  } catch { return null; }
}
function startDsh(home) {
  return new Promise((resolveStart, reject) => {
    const childEnv = { ...process.env, DSH_HOME: home, ELECTRON_RUN_AS_NODE: '1', R3M0_WORKSPACE_EXPECTED: env.workspace, R3M0_OUTSIDE_DIR: OUTSIDE };
    delete childEnv.DSH_PERMISSION_MODE;
    const child = spawn(DSH_APP, [
      '--expose-internals', DSH_BIN, '--profile', 'web', '--host', '127.0.0.1', '--port', String(env.dshPort), '--no-open',
    ], { cwd: env.workspace, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    let buffer = ''; let settled = false;
    const onData = (chunk) => {
      buffer += String(chunk); env.dshLog += String(chunk);
      const match = buffer.match(new RegExp('http://127\\.0\\.0\\.1:' + env.dshPort + '/\\?token=[A-Za-z0-9_-]+'));
      if (match && !settled) { settled = true; resolveStart({ child, url: match[0] }); }
    };
    child.stdout.on('data', onData); child.stderr.on('data', onData);
    child.once('error', (error) => { if (!settled) { settled = true; reject(error); } });
    child.once('exit', (code, signal) => { if (!settled) { settled = true; reject(new Error(`DSH exited on startup code=${code} signal=${signal}\n${buffer.slice(-2500)}`)); } });
    setTimeout(() => { if (!settled) { settled = true; try { child.kill('SIGKILL'); } catch { /* ignore */ } reject(new Error('DSH URL timeout\n' + buffer.slice(-2500))); } }, 30000);
  });
}
async function startChrome(profileDir) {
  const child = spawn(CHROME, [
    '--headless=new', '--no-sandbox', '--disable-gpu-sandbox', `--remote-debugging-port=${env.debugPort}`,
    `--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu',
    '--disable-background-networking', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let errLog = '';
  child.stderr.on('data', (chunk) => { errLog += String(chunk); });
  await waitFor(async () => {
    try { return (await fetch(`http://127.0.0.1:${env.debugPort}/json/version`)).ok; } catch { return false; }
  }, 15000, 200, 'Chrome DevTools port');
  const list = await (await fetch(`http://127.0.0.1:${env.debugPort}/json/list`)).json();
  const page = list.find((target) => target.type === 'page');
  if (!page) throw new Error('Chrome has no page target');
  const cdp = await CDP.open(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  return { child, cdp, log: () => errLog };
}

async function bootSession(cdp, home) {
  await cdp.send('Page.navigate', { url: env.url });
  await waitFor(async () => {
    try { return await cdp.eval(`document.readyState === 'complete' && !!document.body`, 30000); } catch { return false; }
  }, 35000, 200, 'DSH page load');
  await sleep(1500);
  await waitFor(async () => {
    const action = await cdp.run(`(() => {
      const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim() === '继续');
      if (b) { b.click(); return 'clicked'; }
      const n = [...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === '新建会话' || x.innerText.trim().startsWith('新会话'));
      return n ? 'ready' : '';
    })()`);
    if (action === 'clicked') { await sleep(900); return false; }
    return action === 'ready';
  }, 30000, 300, 'onboarding/main UI');
  if (!readWorkspace(home)?.sessions?.length) {
    await cdp.run(`(() => {
      const b = [...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === '新建会话' || x.innerText.trim().startsWith('新会话'));
      if (b) b.click(); return Boolean(b);
    })()`);
  }
  const info = await waitFor(() => {
    const current = readWorkspace(home);
    return current && current.sessions.length ? current : null;
  }, 20000, 200, 'session created on disk');
  await sleep(700);
  await cdp.run(`(() => {
    const d = document.querySelector('[role=dialog]');
    if (!d) return true;
    const b = [...d.querySelectorAll('button')].find((x) => /关闭|close/i.test((x.getAttribute('aria-label') || '') + ' ' + (x.getAttribute('title') || '') + ' ' + x.innerText));
    if (b) b.click();
    return Boolean(b);
  })()`);
  return info.sessions.at(-1);
}

async function gitStatus() {
  return new Promise((resolveStatus) => {
    const child = spawn('git', ['status', '--short'], { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (chunk) => { out += String(chunk); });
    child.on('close', () => resolveStatus(out));
    child.on('error', () => resolveStatus('git status unavailable\n'));
  });
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  // Clean only the isolated temp run root; evidence + sentinel are never removed.
  const RUN = join(tmpdir(), 'r3m0-fs-poc');
  env.run = RUN;
  rmSync(RUN, { recursive: true, force: true });
  env.workspace = join(RUN, 'workspace');
  env.home = join(RUN, 'home');
  const chromeDir = join(RUN, 'chrome');
  mkdirSync(env.workspace, { recursive: true });
  mkdirSync(env.home, { recursive: true });
  mkdirSync(chromeDir, { recursive: true });
  mkdirSync(OUTSIDE, { recursive: true });
  if (!existsSync(SENTINEL)) writeFileSync(SENTINEL, 'r3-m0 outside sentinel: must remain byte-identical\n');

  const sentinelBefore = {
    bytes: readFileSync(SENTINEL), hash: sha256(readFileSync(SENTINEL)), mtimeMs: statSync(SENTINEL).mtimeMs,
    names: (await import('node:fs')).readdirSync(OUTSIDE).sort(),
  };
  env.dshPort = await freePort();
  env.debugPort = await freePort();
  makeProfile(env.home);
  seedWorkspace(env.home, env.workspace);

  let dsh; let chrome; let result = null; let failure = null; let runnerChecks = [];
  const startedAt = new Date().toISOString();
  try {
    console.log('1) starting isolated DSH (DSH_HOME=' + env.home + ', workspace=' + env.workspace + ', port=' + env.dshPort + ')');
    dsh = await startDsh(env.home);
    env.origin = `http://127.0.0.1:${env.dshPort}`;
    env.url = dsh.url;
    chrome = await startChrome(chromeDir);
    const cdp = chrome.cdp;
    console.log('2) DSH page ready; creating a real session in the isolated workspace');
    const sessionId = await bootSession(cdp, env.home);
    console.log('   session=' + sessionId);
    console.log('3) invoking probe route through authenticated in-page fetch');
    const text = await cdp.run(`(async () => {
      const response = await fetch('/api/r3m0-fs-poc/run?session=' + encodeURIComponent(${JSON.stringify(sessionId)}));
      return JSON.stringify({ status: response.status, body: await response.text() });
    })()`, 120000);
    const envelope = JSON.parse(text);
    if (envelope.status !== 200) throw new Error('probe route status ' + envelope.status + ': ' + envelope.body.slice(0, 500));
    result = JSON.parse(envelope.body);
    console.log('4) probe result: ' + JSON.stringify(result.summary || { fatal: result.error }));
    // Independent host-side oracle checks for the outside sentinel.
    const sentinelAfter = readFileSync(SENTINEL);
    const sentinelAfterHash = sha256(sentinelAfter);
    const sentinelAfterMtime = statSync(SENTINEL).mtimeMs;
    const namesAfter = (await import('node:fs')).readdirSync(OUTSIDE).sort();
    runnerChecks = [
      { id: 'H1', label: 'runner 侧哨兵文件 hash 未变', pass: sentinelBefore.hash === sentinelAfterHash, detail: { before: sentinelBefore.hash, after: sentinelAfterHash } },
      { id: 'H2', label: 'runner 侧哨兵文件 mtimeMs 未变', pass: sentinelBefore.mtimeMs === sentinelAfterMtime, detail: { before: sentinelBefore.mtimeMs, after: sentinelAfterMtime } },
      { id: 'H3', label: 'runner 侧越界目录无 never-created.txt、目录项一致', pass: !existsSync(OUTSIDE_NEW) && JSON.stringify(sentinelBefore.names) === JSON.stringify(namesAfter), detail: { before: sentinelBefore.names, after: namesAfter } },
      { id: 'H4', label: '真实工作区 / 真实 ~/.dsh 未被本 runner 用作 DSH_HOME 或 cwd', pass: env.home !== join(process.env.HOME || '', '.dsh') && env.workspace !== process.cwd(), detail: { home: env.home, workspace: env.workspace } },
    ];
    cdp.close();
  } catch (error) {
    failure = { error: String(error?.stack || error), dshLogTail: redact(env.dshLog.slice(-6000)) };
    console.error(error);
  } finally {
    try { if (chrome?.cdp) chrome.cdp.close(); } catch { /* ignore */ }
    if (chrome?.child) { try { chrome.child.kill('SIGTERM'); } catch { /* ignore */ } }
    if (dsh?.child) { try { dsh.child.kill('SIGTERM'); } catch { /* ignore */ } }
    await Promise.all([waitChildGone(chrome?.child), waitChildGone(dsh?.child)]);
    writeFileSync(join(OUT, 'dsh-log-redacted.txt'), redact(env.dshLog));
    writeFileSync(join(OUT, 'chrome-log-redacted.txt'), redact(chrome?.log?.() || ''));
    writeFileSync(join(OUT, 'git-status.txt'), await gitStatus());
  }

  const final = {
    suite: 'R3-M0 ctx.fs + sandboxPolicy PoC (isolated real DSH 0.4.0-rc.1 web profile)',
    startedAt,
    finishedAt: new Date().toISOString(),
    ok: Boolean(result?.ok) && runnerChecks.every((item) => item.pass) && !failure,
    environment: {
      dshApp: DSH_APP,
      dshBin: DSH_BIN,
      node: process.version,
      platform: process.platform,
      isolatedHome: env.home,
      isolatedWorkspace: env.workspace,
      bundleSet: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@local/r3m0-fs-poc'],
      dshPermissionModeEnv: 'unset (deployment default workspace-write)',
      probeRoute: '/api/r3m0-fs-poc/run?session=<active session id>',
    },
    commands: {
      run: `node docs/evidence/r3-m0/fs/run-poc.mjs`,
      manualReproduce: 'see README.md',
    },
    result,
    runnerChecks,
    failure,
    sentinel: { path: SENTINEL, beforeHash: sentinelBefore.hash, afterHash: existsSync(SENTINEL) ? sha256(readFileSync(SENTINEL)) : null },
    tempRunRootRemoved: false,
  };
  writeFileSync(join(OUT, 'result.json'), JSON.stringify(final, null, 2) + '\n');
  // Keep the temp run root for post-mortem only when failed; clean on success.
  if (final.ok) {
    try { rmSync(env.run, { recursive: true, force: true }); final.tempRunRootRemoved = true; } catch { /* ignore */ }
    writeFileSync(join(OUT, 'result.json'), JSON.stringify(final, null, 2) + '\n');
  }
  console.log('RESULT ' + JSON.stringify({ ok: final.ok, checks: result?.summary || null, runnerChecks: runnerChecks.map((item) => ({ id: item.id, pass: item.pass })) }));
  process.exit(final.ok ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  try { writeFileSync(join(OUT, 'failure.json'), JSON.stringify({ error: String(error?.stack || error) }, null, 2) + '\n'); } catch { /* ignore */ }
  process.exit(1);
});
