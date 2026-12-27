// R0 D1 隔离 PoC 的浏览器级验收。
// 仅依赖 Node 24 内置 WebSocket 与本机已安装的 Chrome；不安装、不修改生产代码。
// 每个检查都把实际观察写入同目录 result.json。

import http from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startPocServer } from './poc-server.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CHROME_BIN = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const hostChannel = 'wb-poc-host';
const bridgeChannel = 'wb-poc-bridge';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitFor(fn, timeoutMs, label, intervalMs = 100) {
  const started = Date.now();
  let lastError = '';
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error && error.message ? error.message : String(error);
    }
    await sleep(intervalMs);
  }
  throw new Error(`等待超时：${label}${lastError ? `（${lastError}）` : ''}`);
}

function rawGet(origin, path) {
  const url = new URL(origin);
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: url.port,
      path,
      method: 'GET',
      headers: { host: url.host },
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

class CdpClient {
  constructor(url, label) {
    this.label = label;
    this.seq = 0;
    this.pending = new Map();
    this.contexts = new Map();
    this.logEntries = [];
    this.closed = false;
    this.targetId = '';
    this.targetUrl = '';
    this.type = '';
    this.ws = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve(), { once: true });
      this.ws.addEventListener('error', () => reject(new Error(`${label}：CDP WebSocket 连接失败`)), { once: true });
    });
    this.ws.addEventListener('message', (event) => this.onMessage(event));
    this.ws.addEventListener('close', () => {
      this.closed = true;
      for (const pending of this.pending.values()) {
        pending.reject(new Error(`${label}：CDP 连接已关闭`));
      }
      this.pending.clear();
    });
  }

  static async open(url, label) {
    const client = new CdpClient(url, label);
    await client.opened;
    return client;
  }

  onMessage(event) {
    const message = JSON.parse(String(event.data));
    if (message.id) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(`${this.label} CDP: ${message.error.message}`));
      else pending.resolve(message.result);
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
    } else if (message.method === 'Log.entryAdded') {
      this.logEntries.push(message.params.entry);
    }
  }

  send(method, params = {}, timeoutMs = 10000) {
    if (this.closed) return Promise.reject(new Error(`${this.label}：CDP 已关闭`));
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`${this.label} CDP 超时：${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  async eval(contextId, expression) {
    const result = await this.send('Runtime.evaluate', {
      contextId,
      expression,
      awaitPromise: true,
      returnByValue: true,
    }, 12000);
    if (result.exceptionDetails) {
      const exception = result.exceptionDetails.exception;
      throw new Error(`${this.label} 页面求值失败：${exception && (exception.description || exception.value) || result.exceptionDetails.text}`);
    }
    return result.result.value;
  }

  async findContext(origin, pathPart) {
    for (const context of [...this.contexts.values()]) {
      if (!context.origin || context.origin !== origin) continue;
      try {
        const href = await this.eval(context.id, 'location.href');
        if (typeof href === 'string' && href.startsWith(origin) && (!pathPart || href.includes(pathPart))) {
          return context.id;
        }
      } catch {
        // 上下文可能正在导航或销毁。
      }
    }
    return null;
  }

  close() {
    try { this.ws.close(); } catch { /* 已关闭 */ }
  }
}

const startedAt = new Date().toISOString();
const results = [];
const evidence = {
  id: 'r0-d1-independent-origin-poc',
  startedAt,
  ok: false,
  fatalError: null,
  browser: null,
  focus: {},
  checks: results,
};

let server = null;
let chromeProc = null;
let profileDir = null;
let topClient = null;
let clients = [];
let hostOrigin = '';
let shellOrigin = '';
let artifactOrigin = '';
let shellUrl = '';
let shellCap = '';
let artifactCap = '';
let chromeVersion = '';

async function test(id, title, fn) {
  const began = Date.now();
  try {
    const observed = await fn();
    results.push({ id, title, pass: true, durationMs: Date.now() - began, observed });
    console.log(`PASS ${id} ${title}`);
  } catch (error) {
    const message = error && error.stack ? error.stack.split('\n').slice(0, 4).join('\n') : String(error);
    results.push({ id, title, pass: false, durationMs: Date.now() - began, error: message });
    console.log(`FAIL ${id} ${title}: ${error && error.message ? error.message : error}`);
  }
}

async function main() {
  server = await startPocServer();
  hostOrigin = server.hostOrigin;
  shellOrigin = server.shellOrigin;
  artifactOrigin = server.artifactOrigin;
  shellUrl = server.shellUrl;
  shellCap = server.state.shellCap;
  artifactCap = server.state.artifactCap;
  evidence.origins = { hostOrigin, shellOrigin, artifactOrigin };
  console.log(`Origins: ${hostOrigin} | ${shellOrigin} | ${artifactOrigin}`);
  assert(existsSync(CHROME_BIN), `找不到 Chrome：${CHROME_BIN}`);
  {
    const probe = spawn(CHROME_BIN, ['--version'], { encoding: 'utf8' });
    chromeVersion = await new Promise((resolve) => {
      let output = '';
      probe.stdout.on('data', (chunk) => { output += String(chunk); });
      probe.on('close', () => resolve(output.trim()));
      probe.on('error', () => resolve('unknown'));
    });
  }
  evidence.browser = { version: chromeVersion, node: process.version, platform: process.platform, arch: process.arch, viewport: '1440x1000' };

  profileDir = mkdtempSync(join(tmpdir(), 'wb-d1-poc-'));
  chromeProc = spawn(CHROME_BIN, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--hide-scrollbars',
    '--disable-features=Translate', '--force-color-profile=srgb',
    `--user-data-dir=${profileDir}`, '--remote-debugging-port=0', '--window-size=1440,1000', 'about:blank',
  ], { stdio: 'ignore' });
  let spawnError = null;
  chromeProc.once('error', (error) => { spawnError = error; });

  const debugPort = await waitFor(() => {
    if (spawnError) throw spawnError;
    try {
      const first = readFileSync(join(profileDir, 'DevToolsActivePort'), 'utf8').trim().split('\n')[0];
      const port = Number(first);
      return port > 0 ? port : null;
    } catch {
      return null;
    }
  }, 20000, 'Chrome DevTools 端口');

  const pageTarget = await waitFor(async () => {
    try {
      const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      return list.find((target) => target.type === 'page') || null;
    } catch {
      return null;
    }
  }, 10000, 'Chrome 页面目标');

  topClient = await CdpClient.open(pageTarget.webSocketDebuggerUrl, 'top');
  topClient.targetId = pageTarget.id;
  topClient.targetUrl = pageTarget.url;
  topClient.type = 'page';
  clients.push(topClient);
  await topClient.send('Runtime.enable');
  await topClient.send('Page.enable');
  try { await topClient.send('Log.enable'); } catch { /* Log 是可选证据 */ }
  await topClient.send('Emulation.setDeviceMetricsOverride', {
    width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false,
  });

  async function targetList() {
    return (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  }

  async function syncTargets() {
    let list;
    try { list = await targetList(); } catch { return; }
    for (const target of list) {
      if (!target.webSocketDebuggerUrl) continue;
      if (target.type !== 'page' && target.type !== 'iframe') continue;
      if (clients.some((client) => client.targetId === target.id)) continue;
      if (target.type === 'iframe'
        && !target.url.startsWith(`${shellOrigin}/`)
        && !target.url.startsWith(`${artifactOrigin}/`)) continue;
      if (target.type === 'page') continue;
      try {
        const client = await CdpClient.open(target.webSocketDebuggerUrl, `iframe:${target.id.slice(0, 6)}`);
        client.targetId = target.id;
        client.targetUrl = target.url;
        client.type = target.type;
        clients.push(client);
        await client.send('Runtime.enable');
        try { await client.send('Log.enable'); } catch { /* 可选 */ }
      } catch {
        // 目标可能正在销毁；下一次同步再试。
      }
    }
  }

  async function evalOrigin(origin, pathPart, expression, timeoutMs = 12000) {
    const started = Date.now();
    let lastError = '';
    while (Date.now() - started < timeoutMs) {
      await syncTargets();
      for (const client of clients) {
        if (client.closed) continue;
        let contextId = null;
        try {
          contextId = await client.findContext(origin, pathPart);
        } catch (error) {
          lastError = error && error.message ? error.message : String(error);
          continue;
        }
        if (!contextId) continue;
        try {
          return await client.eval(contextId, expression);
        } catch (error) {
          lastError = error && error.message ? error.message : String(error);
        }
      }
      await sleep(120);
    }
    throw new Error(`找不到或无法求值 ${origin}${pathPart ? ` (${pathPart})` : ''}：${lastError}`);
  }

  const hostEval = (expression, timeoutMs) => evalOrigin(hostOrigin, '/', expression, timeoutMs);
  const shellEval = (expression, timeoutMs) => evalOrigin(shellOrigin, `/s/`, expression, timeoutMs);
  const artifactEval = (expression, timeoutMs) => evalOrigin(artifactOrigin, `/a/`, expression, timeoutMs);
  const hostState = () => hostEval('window.__hostPoc ? window.__hostPoc.getState() : null');
  const shellState = () => shellEval('window.__shellPoc ? window.__shellPoc.getState() : null');
  const hostSecurity = () => hostEval('window.__hostPoc ? window.__hostPoc.getSecurityLog() : []');
  const shellSecurity = () => shellEval('window.__shellPoc ? window.__shellPoc.getSecurityLog() : []');

  await topClient.send('Page.navigate', { url: `${hostOrigin}/` });
  await waitFor(async () => await hostEval('document.readyState') === 'complete', 15000, 'Host 页面加载');
  await waitFor(async () => await hostEval('!!window.__hostPoc') === true, 10000, 'Host 初始化');
  await waitFor(async () => {
    const state = await shellState();
    return Boolean(state && state.artifactUrl && state.notes && state.notes.length === 0);
  }, 12000, 'Shell 握手');
  await waitFor(async () => {
    const state = await shellState();
    return Boolean(state && state.artifactReady === true);
  }, 15000, 'Artifact 桥 ready');
  await waitFor(async () => await artifactEval('!!window.__artifactDemo && window.__artifactDemo.loaded === true') === true, 10000, 'Artifact 模块加载');

  const checkNoWildcard = (name) => {
    const source = readFileSync(join(HERE, 'public', name), 'utf8');
    return !/postMessage\([^;]*['"]\*['"]/.test(source);
  };

  await test('T01', '三个 origin 相互独立，产物真正跨源', async () => {
    const ancestors = await artifactEval('Array.from(location.ancestorOrigins || [])');
    assert(new Set([hostOrigin, shellOrigin, artifactOrigin]).size === 3, '三个 origin 必须互不相同');
    assert(!hostOrigin.includes('wb-poc.localhost') || hostOrigin !== shellOrigin, 'Host 与 Shell 不同源');
    assert(ancestors.includes(shellOrigin), '产物的父 origin 应为受信任壳');
    assert(ancestors.includes(hostOrigin), '产物应能看出顶层 Host origin（origin 非秘密）');
    return { hostOrigin, shellOrigin, artifactOrigin, ancestors };
  });

  await test('T02', 'CSP 将壳/产物嵌入限制在明确 origin', async () => {
    const hostDoc = await rawGet(hostOrigin, '/');
    const shellDoc = await rawGet(shellOrigin, `/s/${shellCap}/shell.html`);
    const artifactDoc = await rawGet(artifactOrigin, `/a/${artifactCap}/entry.html`);
    assert(hostDoc.status === 200 && shellDoc.status === 200 && artifactDoc.status === 200, '三个文档必须可加载');
    const hostCsp = hostDoc.headers['content-security-policy'] || '';
    const shellCsp = shellDoc.headers['content-security-policy'] || '';
    const artifactCsp = artifactDoc.headers['content-security-policy'] || '';
    assert(hostCsp.includes(`frame-src ${shellOrigin}`), 'Host 仅允许嵌入壳 origin');
    assert(hostCsp.includes("frame-ancestors 'none'"), 'Host 不得被嵌入');
    assert(shellCsp.includes(`frame-src ${artifactOrigin}`), '壳仅允许嵌入产物 origin');
    assert(shellCsp.includes(`frame-ancestors ${hostOrigin}`), '壳 frame-ancestors 仅 Host');
    assert(!shellCsp.includes('*'), '壳 CSP 不应包含通配');
    assert(artifactCsp.includes(`frame-ancestors ${shellOrigin} ${hostOrigin}`), '产物 frame-ancestors 限定壳与 Host');
    assert(artifactCsp.includes("base-uri 'none'"), '产物 base-uri 必须 none');
    return {
      host: "frame-src shell; frame-ancestors 'none'",
      shell: 'frame-src artifact; frame-ancestors host',
      artifact: 'frame-ancestors shell + host; base-uri none',
    };
  });

  await test('T03', '产物保留 localStorage、相对 ESM 与相对资源', async () => {
    const observed = await artifactEval(`(() => {
      localStorage.setItem('d1-poc', 'artifact-ok');
      return {
        origin: location.origin,
        storage: localStorage.getItem('d1-poc'),
        moduleLoaded: window.__artifactDemo && window.__artifactDemo.loaded === true,
        moduleOrigin: window.__artifactDemo && window.__artifactDemo.origin,
        fetchOk: window.__artifactDemo && window.__artifactDemo.data && window.__artifactDemo.data.ok === true,
        cssBorder: getComputedStyle(document.querySelector('#insight')).borderLeftColor,
      };
    })()`);
    assert(observed.origin === artifactOrigin, '浏览器实际 origin 应为产物 origin');
    assert(observed.storage === 'artifact-ok', 'localStorage 可用');
    assert(observed.moduleLoaded === true && observed.moduleOrigin === artifactOrigin, '相对 ESM 可用');
    assert(observed.fetchOk === true, '相对 data.json 可用');
    assert(observed.cssBorder === 'rgb(37, 99, 235)', '相对 CSS 可用');
    return observed;
  });

  await test('T04', '产物无法读取父/顶层受信任 DOM 与全局状态', async () => {
    const observed = await artifactEval(`(() => {
      const result = {};
      const probes = {
        parentDocument: () => window.parent.document.body,
        shellSecret: () => window.parent.__pocShellSecret,
        shellState: () => window.parent.__shellPoc.getState(),
        parentLocation: () => window.parent.location.href,
        topDocument: () => window.top.document.body,
        hostState: () => window.top.__hostPoc.getState(),
        topLocation: () => window.top.location.href,
      };
      for (const [name, run] of Object.entries(probes)) {
        try {
          const value = run();
          result[name] = { blocked: false, valueType: typeof value };
        } catch (error) {
          result[name] = { blocked: true, name: error.name, message: String(error.message).slice(0, 120) };
        }
      }
      return result;
    })()`);
    for (const [name, value] of Object.entries(observed)) {
      assert(value.blocked === true, `${name} 未抛出跨源访问异常`);
    }
    return observed;
  });

  await test('T05', '产物跨源 fetch 无法读取壳/Host 文档', async () => {
    const observed = await artifactEval(`(async () => {
      const out = {};
      const targets = {
        shell: ${JSON.stringify(shellUrl)},
        host: ${JSON.stringify(`${hostOrigin}/`)},
      };
      for (const [name, url] of Object.entries(targets)) {
        try {
          const response = await fetch(url, { mode: 'cors', cache: 'no-store' });
          out[name] = { blocked: false, status: response.status, type: response.type };
        } catch (error) {
          out[name] = { blocked: true, name: error.name };
        }
      }
      return out;
    })()`);
    assert(observed.shell.blocked === true, '跨源读取壳文档必须被 CORS 阻止');
    assert(observed.host.blocked === true, '跨源读取 Host 文档必须被 CORS 阻止');
    return observed;
  });

  await test('T06', '产物直接 POST Host 写回 API 被拒绝且无副作用', async () => {
    const before = server.security.hostApiRejected.length;
    const observed = await artifactEval(`(async () => {
      const out = {};
      try {
        await fetch(${JSON.stringify(`${hostOrigin}/api/apply`)}, {
          method: 'POST', mode: 'no-cors', headers: { 'content-type': 'text/plain' },
          body: JSON.stringify({ noteId: 'n1' }),
        });
        out.simple = 'sent';
      } catch (error) { out.simple = error.name; }
      try {
        await fetch(${JSON.stringify(`${hostOrigin}/api/apply`)}, {
          method: 'POST', mode: 'cors', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ noteId: 'n1' }),
        });
        out.preflight = 'unexpectedly-resolved';
      } catch (error) { out.preflight = error.name; }
      return out;
    })()`);
    const newRejects = await waitFor(() => {
      const delta = server.security.hostApiRejected.length - before;
      if (delta >= 2) return server.security.hostApiRejected.slice(before);
      return null;
    }, 5000, 'Host API 拒绝记录');
    assert(server.security.writeback.count === 0, '拒绝后不得产生写回');
    assert(newRejects.some((entry) => entry.origin === artifactOrigin), '拒绝记录应含产物 origin');
    return {
      browser: observed,
      rejected: newRejects.map((entry) => ({ origin: entry.origin, reason: entry.reason, method: entry.method })),
      writebackCount: server.security.writeback.count,
    };
  });

  await test('T07', '产物伪造 Host 通道消息给壳被拒绝', async () => {
    const before = (await shellSecurity()).filter((entry) => entry.kind === 'unexpected-artifact-channel').length;
    await artifactEval(`window.parent.postMessage({ channel: ${JSON.stringify(hostChannel)}, type: 'request-apply', noteId: 'n1' }, '*'); true`);
    const after = await waitFor(async () => {
      const entries = (await shellSecurity()).filter((entry) => entry.kind === 'unexpected-artifact-channel');
      return entries.length > before ? entries : null;
    }, 4000, '壳拒绝伪造 Host 通道');
    const host = await hostState();
    assert(host.pendingApply === null, 'Host 不得进入写回待确认');
    return {
      rejections: after.map((entry) => ({ kind: entry.kind, origin: entry.origin, channel: entry.channel, type: entry.type })).slice(-2),
      hostPendingApply: host.pendingApply,
    };
  });

  await test('T08', '产物伪造 Host 通道消息给 Host 被拒绝', async () => {
    await artifactEval(`window.top.postMessage({ channel: ${JSON.stringify(hostChannel)}, type: 'request-apply', noteId: 'n1' }, '*'); true`);
    const entries = await waitFor(async () => {
      const log = await hostSecurity();
      return log.some((entry) => entry.kind === 'unexpected-source-or-origin' && entry.origin === artifactOrigin) ? log : null;
    }, 4000, 'Host 拒绝产物来源消息');
    const host = await hostState();
    assert(host.pendingApply === null, 'Host 不得进入写回待确认');
    return {
      rejection: entries.filter((entry) => entry.kind === 'unexpected-source-or-origin' && entry.origin === artifactOrigin).slice(-1)[0],
      hostPendingApply: host.pendingApply,
    };
  });

  await test('T09', '产物元素点选经跨源桥到受信任壳', async () => {
    await artifactEval(`(() => {
      window.scrollTo(0, 0);
      window.getSelection().removeAllRanges();
      document.querySelector('#insight').click();
      return true;
    })()`);
    const state = await waitFor(async () => {
      const value = await shellState();
      return value.selection && value.selection.kind === 'element' && value.selection.selector === '#insight' ? value : null;
    }, 4000, '元素选区');
    assert(state.selection.text.includes('一个可定位的批注锚点'), '选区文本应进入壳的显示状态');
    return { kind: state.selection.kind, selector: state.selection.selector, text: state.selection.text.slice(0, 100) };
  });

  await test('T10', '产物注入的选区 HTML 只作为文本显示', async () => {
    const payload = '<img src=x onerror="window.__shellXss=1">';
    await artifactEval(`window.parent.postMessage({
      channel: ${JSON.stringify(bridgeChannel)}, type: 'selection', kind: 'text', selector: '#copy', tag: 'p',
      text: ${JSON.stringify(payload)}, rect: { x: 0, y: 0, width: 8, height: 8 }, scrollY: 0
    }, '*'); true`);
    await waitFor(async () => {
      const state = await shellState();
      return Boolean(state.selection && state.selection.text === payload);
    }, 4000, '恶意选区文本进入壳');
    const observed = await shellEval(`(() => ({
      xssType: typeof window.__shellXss,
      imgCount: document.querySelectorAll('#selection-text img').length,
      textMatches: document.getElementById('selection-text').textContent === ${JSON.stringify(payload)},
    }))()`);
    assert(observed.xssType === 'undefined', '选区 HTML 不得执行脚本');
    assert(observed.imgCount === 0, '选区文本不得被解析为 HTML 元素');
    assert(observed.textMatches === true, '选区文本应按字面显示');
    return observed;
  });

  await test('T11', '正常流程：元素批注、Host 登记与产物高亮', async () => {
    await artifactEval(`(() => {
      window.getSelection().removeAllRanges();
      document.querySelector('#insight').click();
      return true;
    })()`);
    await waitFor(async () => {
      const state = await shellState();
      return Boolean(state.selection && state.selection.selector === '#insight');
    }, 4000, '重新选中元素');
    await shellEval(`document.getElementById('add-note').click(); true`);
    const host = await waitFor(async () => {
      const state = await hostState();
      return state.notes.length === 1 ? state : null;
    }, 5000, 'Host 登记第一条批注');
    assert(host.notes[0].selection.selector === '#insight', 'Host 应收到元素选择器');
    await waitFor(async () => {
      const state = await shellState();
      return state.notes.length === 1 && state.selection === null;
    }, 5000, '壳同步第一条批注');
    const markerCount = await waitFor(async () => {
      const count = await artifactEval(`document.querySelectorAll('[data-wb-mark]').length`);
      return count >= 1 ? count : null;
    }, 5000, '产物高亮标记');
    return { note: { id: host.notes[0].id, selector: host.notes[0].selection.selector }, markerCount };
  });

  await test('T12', '正常流程：文字选区批注与锚点定位', async () => {
    await artifactEval(`(() => {
      const paragraph = document.querySelector('#copy');
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, view: window }));
      return true;
    })()`);
    const selected = await waitFor(async () => {
      const state = await shellState();
      return state.selection && state.selection.kind === 'text' && state.selection.selector === '#copy' ? state.selection : null;
    }, 4000, '文字选区');
    await shellEval(`document.getElementById('add-note').click(); true`);
    const host = await waitFor(async () => {
      const state = await hostState();
      return state.notes.length === 2 ? state : null;
    }, 5000, 'Host 登记第二条批注');
    assert(host.notes[1].selection.kind === 'text', '第二条应为文字选区');
    assert(host.notes[1].selection.selector === '#copy', '文字选区应绑定到 #copy');
    await waitFor(async () => await artifactEval(`document.querySelectorAll('[data-wb-mark]').length`) >= 2, 5000, '第二个高亮');
    return { selector: selected.selector, text: selected.text.slice(0, 120) };
  });

  await test('T13', '正常流程：远处锚点批注', async () => {
    await artifactEval(`(() => {
      window.getSelection().removeAllRanges();
      document.querySelector('#far').click();
      return true;
    })()`);
    await waitFor(async () => {
      const state = await shellState();
      return Boolean(state.selection && state.selection.selector === '#far');
    }, 4000, '远处锚点选区');
    await shellEval(`document.getElementById('add-note').click(); true`);
    const host = await waitFor(async () => {
      const state = await hostState();
      return state.notes.length === 3 ? state : null;
    }, 5000, 'Host 登记第三条批注');
    assert(host.notes[2].selection.selector === '#far', '第三条应绑定 #far');
    await waitFor(async () => await artifactEval(`document.querySelectorAll('[data-wb-mark]').length`) >= 3, 5000, '第三个高亮');
    return { anchor: host.notes[2].selection.selector };
  });

  await test('T14', '跨源滚动桥与壳内点定位', async () => {
    await artifactEval('window.scrollTo(0, 420); true');
    await waitFor(async () => {
      const y = (await shellState()).lastScrollY;
      return typeof y === 'number' && Math.abs(y - 420) <= 2;
    }, 4000, '滚动 420 同步');
    const bridgeY = (await shellState()).lastScrollY;
    await artifactEval('window.scrollTo(0, 0); true');
    const zero = await waitFor(async () => {
      const y = (await shellState()).lastScrollY;
      return typeof y === 'number' && Math.abs(y) <= 2 ? { y } : null;
    }, 4000, '滚动归零同步');
    const zeroY = zero.y;
    await shellEval(`document.querySelector('button[data-action="focus"][data-note-id="n3"]').click(); true`);
    const artifactY = await waitFor(async () => {
      const y = await artifactEval('window.scrollY');
      return typeof y === 'number' && y > 500 ? y : null;
    }, 5000, '产物滚动到远处锚点');
    const shellY = await waitFor(async () => {
      const y = (await shellState()).lastScrollY;
      return typeof y === 'number' && y > 500 ? y : null;
    }, 4000, '壳收到定位后的滚动');
    return { bridgeY, zeroY, artifactY, shellY };
  });

  await test('T15', '有批注时再次直连 Host API / 伪造消息仍被拒绝', async () => {
    const beforeApi = server.security.hostApiRejected.length;
    await artifactEval(`(async () => {
      try {
        await fetch(${JSON.stringify(`${hostOrigin}/api/apply`)}, {
          method: 'POST', mode: 'no-cors', headers: { 'content-type': 'text/plain' },
          body: JSON.stringify({ noteId: 'n1' }),
        });
        return true;
      } catch { return false; }
    })()`);
    await waitFor(() => server.security.hostApiRejected.length > beforeApi, 3000, '有批注时的 API 拒绝');
    assert(server.security.writeback.count === 0, '不得绕过 Host 确认写回');

    const beforeShell = (await shellSecurity()).filter((entry) => entry.kind === 'unexpected-artifact-channel').length;
    await artifactEval(`window.parent.postMessage({ channel: ${JSON.stringify(hostChannel)}, type: 'request-apply', noteId: 'n1' }, '*'); true`);
    await waitFor(async () => (await shellSecurity()).filter((entry) => entry.kind === 'unexpected-artifact-channel').length > beforeShell, 3000, '壳再次拒绝伪造消息');

    const beforeHost = (await hostSecurity()).filter((entry) => entry.kind === 'unexpected-source-or-origin' && entry.origin === artifactOrigin).length;
    await artifactEval(`window.top.postMessage({ channel: ${JSON.stringify(hostChannel)}, type: 'request-apply', noteId: 'n1' }, '*'); true`);
    await waitFor(async () => (await hostSecurity()).filter((entry) => entry.kind === 'unexpected-source-or-origin' && entry.origin === artifactOrigin).length > beforeHost, 3000, 'Host 再次拒绝伪造消息');
    const host = await hostState();
    assert(host.pendingApply === null && host.applied.length === 0, 'Host 状态仍未被越权改动');
    return { writebackCount: server.security.writeback.count, hostPendingApply: host.pendingApply, hostApplied: host.applied };
  });

  await test('T16', 'Host 所有权确认后由真实指针点击触发一次写回', async () => {
    const acceptedBefore = server.security.hostApiAccepted;
    await shellEval(`document.querySelector('button[data-action="apply"][data-note-id="n1"]').click(); true`);
    await waitFor(async () => (await hostState()).pendingApply === 'n1', 4000, 'Host 进入待确认');
    assert(server.security.writeback.count === 0, 'Host 确认前不得写回');
    const control = await hostEval(`(() => {
      const bar = document.getElementById('host-confirm');
      const button = document.getElementById('host-confirm-apply');
      if (!bar || !button) return null;
      const rect = button.getBoundingClientRect();
      return { hidden: bar.hidden, disabled: button.disabled, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: rect.width, height: rect.height };
    })()`);
    assert(control && control.hidden === false && control.disabled === false && control.width > 0, 'Host 确认按钮必须可见');
    const shellHasHostConfirm = await shellEval(`Boolean(document.querySelector('#host-confirm-apply'))`);
    assert(shellHasHostConfirm === false, '受信任壳不应提供 Host 写回确认按钮');
    await topClient.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: control.x, y: control.y });
    await topClient.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: control.x, y: control.y, button: 'left', buttons: 1, clickCount: 1 });
    await topClient.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: control.x, y: control.y, button: 'left', buttons: 0, clickCount: 1 });
    const host = await waitFor(async () => {
      const state = await hostState();
      return state.applied.includes('n1') && state.pendingApply === null ? state : null;
    }, 6000, 'Host 确认写回完成');
    await waitFor(() => server.security.writeback.count === 1, 4000, '服务端模拟写回一次');
    const shell = await waitFor(async () => {
      const state = await shellState();
      return state.applied.includes('n1') ? state : null;
    }, 5000, '壳收到已写回状态');
    assert(server.security.hostApiAccepted === acceptedBefore + 1, '只应接受一次 Host 写回请求');
    assert(host.revision === 'rev-poc-2', '写回后 Host 修订应递增');
    assert(shell.applied.includes('n1'), '壳应显示批注已写回');
    return {
      hostRevision: host.revision,
      hostApplied: host.applied,
      shellApplied: shell.applied,
      hostApiAccepted: server.security.hostApiAccepted,
      writeback: server.security.writeback,
    };
  });

  await test('T17', '即使泄露壳 URL，frame-ancestors 也阻止产物嵌入壳', async () => {
    await artifactEval(`(() => {
      const frame = document.createElement('iframe');
      frame.hidden = true;
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
      frame.src = ${JSON.stringify(`${shellUrl}?d1-attack=1`)};
      document.body.appendChild(frame);
      return true;
    })()`);
    await sleep(1300);
    let loaded = false;
    try {
      const href = await evalOrigin(shellOrigin, '?d1-attack=1', 'location.href', 1600);
      loaded = typeof href === 'string';
    } catch {
      loaded = false;
    }
    assert(loaded === false, '产物内部不应出现壳的执行上下文');
    const cspLogs = clients.flatMap((client) => client.logEntries)
      .filter((entry) => /frame-ancestors|Refused to frame/i.test(String(entry.text || '')))
      .map((entry) => String(entry.text || '').slice(0, 260));
    return { loaded, cspViolationLogs: cspLogs.length, cspLog: cspLogs[0] || null };
  });

  await test('T18', '产物 sandbox 与受信任代码有精确 targetOrigin', async () => {
    const sandbox = await shellEval(`document.getElementById('artifact-frame').getAttribute('sandbox')`);
    assert(sandbox === 'allow-scripts allow-same-origin', '产物 sandbox 应为 allow-scripts allow-same-origin');
    const hygiene = {
      host: checkNoWildcard('host.js'),
      shell: checkNoWildcard('shell.js'),
      bridge: checkNoWildcard('bridge.js'),
    };
    assert(hygiene.host && hygiene.shell && hygiene.bridge, '受信任代码/桥不应有 postMessage(..., "*")');
    return { sandbox, outboundWildcardFree: hygiene };
  });

  await test('T19', '截图前状态与证据整理', async () => {
    await artifactEval('window.scrollTo(0, 0); true');
    await sleep(250);
    const host = await hostState();
    const shell = await shellState();
    const screenshot = await topClient.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    const screenshotPath = join(HERE, 'd1-isolation.png');
    writeFileSync(screenshotPath, Buffer.from(screenshot.data, 'base64'));
    evidence.focus = {
      hostNotes: host.notes.length,
      hostApplied: host.applied,
      hostPendingApply: host.pendingApply,
      shellNotes: shell.notes.length,
      shellApplied: shell.applied,
      shellLastScrollY: shell.lastScrollY,
      artifactSelection: shell.selection,
      screenshot: 'd1-isolation.png',
    };
    return evidence.focus;
  });

  await test('T20', '受信任 origin 之间也按 channel/type 限制', async () => {
    const hostLog = await hostSecurity();
    const shellLog = await shellSecurity();
    assert(hostLog.length > 0, 'Host 应记录至少一次越权来源');
    assert(shellLog.length > 0, '壳应记录至少一次越权来源');
    assert(hostLog.every((entry) => entry.origin === artifactOrigin), 'Host 的越权来源应全部为产物 origin');
    assert(shellLog.every((entry) => entry.origin === artifactOrigin || entry.origin === '(none)'), '壳的越权来源应来自产物');
    return {
      hostRejected: hostLog.length,
      shellRejected: shellLog.length,
      hostKinds: [...new Set(hostLog.map((entry) => entry.kind))],
      shellKinds: [...new Set(shellLog.map((entry) => entry.kind))],
    };
  });

  evidence.clientSecurity = {
    host: await hostSecurity().catch(() => null),
    shell: await shellSecurity().catch(() => null),
  };
}

try {
  await main();
} catch (error) {
  evidence.fatalError = error && error.stack ? error.stack : String(error);
  console.error('FATAL', evidence.fatalError);
}

if (server) evidence.serverSecurity = server.security;
evidence.finishedAt = new Date().toISOString();
evidence.ok = Boolean(!evidence.fatalError && results.length > 0 && results.every((result) => result.pass));
evidence.summary = {
  total: results.length,
  passed: results.filter((result) => result.pass).length,
  failed: results.filter((result) => !result.pass).length,
};

writeFileSync(join(HERE, 'result.json'), `${JSON.stringify(evidence, null, 2)}\n`);
console.log(`Result: ${evidence.ok ? 'OK' : 'FAILED'} (${evidence.summary.passed}/${evidence.summary.total})`);

for (const client of clients) client.close();
try { chromeProc?.kill('SIGKILL'); } catch { /* 已退出 */ }
try { await server?.close(); } catch { /* 已关闭 */ }
if (profileDir) {
  try { rmSync(profileDir, { recursive: true, force: true }); } catch { /* 临时目录清理不阻塞结果 */ }
}
process.exitCode = evidence.ok ? 0 : 1;
