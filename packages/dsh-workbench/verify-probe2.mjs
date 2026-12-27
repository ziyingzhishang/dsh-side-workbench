/* ==========================================================================
 * 探针 2 的离线验证：真实 Chrome + 真实鼠标输入。
 *
 * 不替代 DSH 真机页面标签验证；它只证明在 Chromium 里：
 *   - 外框与成果同源，外框能读内层 document / selection / Range；
 *   - 真实点击与拖选能被捕获，外框 overlay 的坐标与真实元素/文字行框一致；
 *   - 成果自带严格 CSP 保持生效，外框没有向内层注入脚本或样式；
 *   - 暂停模式能让成果自己的按钮正常响应。
 * ========================================================================== */

import { existsSync } from 'node:fs';
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Probe2Server } from './server.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');
// 默认写入临时目录，避免默认测试污染已跟踪的 docs/evidence；需要归档时显式设置 WB_SHOTS_DIR。
const EVIDENCE = process.env.WB_SHOTS_DIR || join(tmpdir(), 'dsh-probe2-shots');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

let failures = 0;
const check = (condition, message, detail) => {
  console.log((condition ? '✅ ' : '❌ ') + message + (detail ? ` — ${detail}` : ''));
  if (!condition) failures += 1;
};
const sameRect = (a, b, tolerance = 1) =>
  Math.abs(a.x - b.x) <= tolerance &&
  Math.abs(a.y - b.y) <= tolerance &&
  Math.abs(a.width - b.width) <= tolerance &&
  Math.abs(a.height - b.height) <= tolerance;
const rectDiff = (overlay, target) => JSON.stringify({
  overlay: Object.fromEntries(Object.entries(overlay).map(([k, v]) => [k, Math.round(v * 100) / 100])),
  target: Object.fromEntries(Object.entries(target).map(([k, v]) => [k, Math.round(v * 100) / 100])),
});
/** 成果 rect 是 iframe 内坐标；外框 overlay 的 getBoundingClientRect 是 DSH/外框页坐标，差一个 iframe 左上角。 */
const inShellCoordinates = (snap, rect) => ({
  x: rect.x + snap.frameRect.x,
  y: rect.y + snap.frameRect.y,
  width: rect.width,
  height: rect.height,
});

async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(80);
  }
  throw new Error(`等待超时：${label}${lastError ? `（${lastError.message}）` : ''}`);
}

/* --------------------------------------------------------------------------
 * 1. 离线装配：两个页面 kind、两条 slot、Host 路由的注册/卸载
 * ------------------------------------------------------------------------ */
console.log('\n— 离线装配 —');
{
  const src = await readFile(new URL('./client.js', import.meta.url), 'utf8');
  let mod = null;
  globalThis.window = { __ModuleLoader__: { load: (m) => { mod = m; } } };
  new Function(src)();

  const registrations = { types: [], slots: [] };
  const hooks = { stateIndex: 0, effectCalls: 0 };
  const React = {
    createElement: (type, props, ...kids) => ({ type, props, kids }),
    useState: (init) => {
      // apply() 不调用组件的 hooks；这里只给 Probe2Body 的 render 测试按次序挑返回值。
      const values = [0, { phase: 'ready', url: 'http://127.0.0.1:1234/probe2/test/shell.html' }];
      const value = values[hooks.stateIndex++];
      return [value === undefined ? init : value, () => {}];
    },
    useEffect: () => { hooks.effectCalls += 1; },
  };
  const plugin = mod.factory((id) => {
    if (id === 'react') return React;
    throw new Error('unexpected require: ' + id);
  });
  check(typeof plugin.__probe2?.Probe2Body === 'function', 'client 导出探针 2 正文组件');
  const ctx = {
    effect: (fn) => { fn(); return () => {}; },
    sidebarRightTabs: {
      register: (def) => { registrations.types.push(def); return () => {}; },
    },
    slots: {
      inject: (_slot, fn) => { fn(); return () => {}; },
      register: (meta, comp) => { registrations.slots.push({ meta, comp }); return () => {}; },
    },
  };
  plugin.apply(ctx);
  const p2 = plugin.__probe2;
  const type = registrations.types.find((item) => item.kind === 'workbench-probe2');
  check(Boolean(type), 'sidebarRightTabs 注册了探针 2 的 kind');
  check(type?.id === p2.ID && type?.kind === p2.KIND, '探针 2 的 id / kind 独立于探针 1');
  check(typeof type?.title === 'function' && type.title().includes('探针 2'), '探针 2 标题可读');
  check(Array.isArray(type?.guide) && type.guide.length === 1 && type.guide[0].order === 1, '引导页有且仅有一个探针 2 入口，排在探针 1 后');
  const slot = registrations.slots.find((item) => item.meta?.key === p2.ID);
  check(slot?.meta?.name === 'sidebar.right.pane.tab', '探针 2 正文注册到正式页签席位');
  check(typesHaveTwo(registrations.types), '两个页面 kind 共存（探针 1 没有被替换）');

  const vnode = p2.Probe2Body();
  check(vnode?.type === 'iframe' && vnode.props?.src?.includes('/probe2/'), '正文就绪态是 iframe，指向 Host 给的同源外框 URL');
  check(!('sandbox' in (vnode?.props || {})), '外层 iframe 不设 sandbox；由两个真实同源 origin 完成隔离');
}

function typesHaveTwo(types) {
  return types.some((item) => item.kind === 'workbench-probe1') &&
    types.some((item) => item.kind === 'workbench-probe2');
}

{
  const host = await import('./index.js');
  check(Array.isArray(host.inject) && host.inject.includes('connection'), 'Host 显式声明 connection');
  check(host.inject.includes('tools') && host.inject.includes('systemPrompt'), 'Host 显式声明 tools + systemPrompt（M1 工具/提示）');
  let route = null;
  let cleanup = null;
  const ctx = {
    connection: { fetch: { register: (def) => { route = def; return () => { route = null; }; } } },
    tools: { register: () => {} },
    systemPrompt: { context: () => {} },
    effect: (fn) => { cleanup = fn(); },
  };
  host.apply(ctx);
  check(route?.path === '/api/dsh-workbench/probe2/open', 'Host 注册探针 2 打开路由');
  check(route?.methods?.includes('POST') && route?.requestBody === 'buffered', '路由支持带 body 的 POST 约定');
  const response = await route.fetch(new Request('http://dsh.local/api/dsh-workbench/probe2/open', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  }));
  const payload = await response.json();
  check(response.status === 200 && payload.ok === true && /^http:\/\/127\.0\.0\.1:\d+\/probe2\/[a-f0-9]{32}\/shell\.html$/.test(payload.url || ''),
    'Host 返回一次性本地外框 URL', payload.url?.replace(/\/probe2\/[a-f0-9]{32}/, '/probe2/<token>'));
  check(payload.fixtureUrl?.endsWith('/fixture.html') && payload.fixtureUrl.replace(/fixture\.html$/, '') === payload.url.replace(/shell\.html$/, ''),
    '外框 URL 与成果 URL 同 origin + 同 token');
  const before = await fetch(payload.url);
  check(before.status === 200 && (before.headers.get('content-security-policy') || '').includes('frame-ancestors'), '外框响应带受限 frame-ancestors');
  cleanup();
  const after = await fetch(payload.url).then(() => 'open').catch(() => 'closed');
  check(after === 'closed', 'Host effect 卸载时关闭探针服务并摘路由');
}

/* --------------------------------------------------------------------------
 * 2. 服务与夹具的严格 CSP 约束
 * ------------------------------------------------------------------------ */
console.log('\n— 严格 CSP 夹具 —');
const fixtureSourceBefore = await readFile(new URL('./probe2/fixture.html', import.meta.url));
const fixtureHashBefore = createHash('sha256').update(fixtureSourceBefore).digest('hex');
const server = new Probe2Server();
const info = await server.open();
{
  const fixtureResponse = await fetch(info.fixtureUrl);
  const body = await fixtureResponse.text();
  const csp = (body.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/) || [])[1] || '';
  check(csp.includes("default-src 'none'") && csp.includes("script-src 'self'") && csp.includes("style-src 'self'"),
    '成果用自己的 meta CSP：default-src none、脚本/样式仅 self');
  check(!csp.includes("'unsafe-inline'") && !csp.includes("'unsafe-eval'") && !/(^|;\s*)script-src[^;]*\*/.test(csp),
    '成果 CSP 没有 unsafe-inline / unsafe-eval / script-src *');
  const headerCsp = fixtureResponse.headers.get('content-security-policy') || '';
  check(headerCsp.startsWith("frame-ancestors 'self'"), '成果响应头只加 frame-ancestors，不新增 script/style 放行');
  check(!headerCsp.includes('unsafe-'), '成果响应头不含 unsafe-*');

  const shellResponse = await fetch(info.shellUrl);
  const shellCsp = shellResponse.headers.get('content-security-policy') || '';
  check(shellCsp.includes("script-src 'self'") && shellCsp.includes("style-src 'self'") && shellCsp.includes('frame-ancestors'),
    '外框响应自己的紧 CSP：脚本/样式 self + 受限 frame-ancestors');
  const shellHtml = await shellResponse.text();
  check(/<iframe[^>]*id="artifact"/.test(shellHtml) && !/<iframe[^>]*\bsandbox\b/.test(shellHtml),
    '外框的内层 iframe 不加 sandbox（同源 + 同 token 是设计前提）');
  check(!/<style[\s>]|<script(?![^>]*\bsrc=)/.test(shellHtml) && !/<style[\s>]|<script(?![^>]*\bsrc=)/.test(body),
    '外框与成果 HTML 都没有内联 style 或内联 script 依赖');
  check((await fetch(info.shellUrl.replace(/[0-9a-f]{32}/, '0'.repeat(32)))).status === 403, '错 token 取外框返回 403');
  check((await fetch(info.baseUrl + '/health')).status === 200, '服务健康检查可读（不含 token）');
}

/* --------------------------------------------------------------------------
 * 3. 真实 Chrome：元素选取 → 路径复用 → 文字拖选 → 窄宽重排 → 暂停模式
 * ------------------------------------------------------------------------ */
console.log('\n— 真实 Chrome（480×860，模拟右侧栏宽度）—');
const chromePath = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean).find((candidate) => existsSync(candidate));
if (!chromePath) throw new Error('未找到 Chrome。设置 CHROME_PATH 后再运行探针 2 验证。');

const userDataDir = await mkdtemp(join(tmpdir(), 'dsh-probe2-chrome-'));
const chrome = spawn(chromePath, [
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-sync',
  '--disable-extensions',
  '--metrics-recording-only',
  '--password-store=basic',
  '--use-mock-keychain',
  '--remote-debugging-port=0',
  `--user-data-dir=${userDataDir}`,
  '--window-size=1100,900',
  'about:blank',
], { stdio: 'ignore' });

let ws = null;
let cdp = null;
let events = [];
try {
  const debugPort = await waitFor(async () => {
    try {
      const text = await readFile(join(userDataDir, 'DevToolsActivePort'), 'utf8');
      const firstLine = text.split(/\r?\n/)[0];
      return /^\d+$/.test(firstLine) ? Number(firstLine) : null;
    } catch { return null; }
  }, 15000, 'Chrome DevToolsActivePort');

  const target = await waitFor(async () => {
    const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
    return list.find((item) => item.type === 'page' && item.webSocketDebuggerUrl) || null;
  }, 10000, 'Chrome page target');

  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('无法连接 Chrome DevTools')), { once: true });
  });
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject, timer } = pending.get(message.id);
      clearTimeout(timer);
      pending.delete(message.id);
      if (message.error) reject(new Error(`${message.error.message} (${message.error.code})`));
      else resolve(message.result);
    } else if (message.method) {
      events.push(message);
    }
  });
  cdp = {
    send(method, params = {}, timeoutMs = 20000) {
      return new Promise((resolve, reject) => {
        const messageId = ++id;
        const timer = setTimeout(() => {
          pending.delete(messageId);
          reject(new Error(`CDP timeout: ${method}`));
        }, timeoutMs);
        pending.set(messageId, { resolve, reject, timer });
        ws.send(JSON.stringify({ id: messageId, method, params }));
      });
    },
    async evaluate(expression) {
      const response = await cdp.send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (response.exceptionDetails) {
        const detail = response.exceptionDetails.exception?.description || response.exceptionDetails.text;
        throw new Error(`页面内 evaluate 失败：${detail}`);
      }
      return response.result.value;
    },
  };

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 480, height: 860, deviceScaleFactor: 1, mobile: false,
  });
  const nav = await cdp.send('Page.navigate', { url: info.shellUrl });
  if (nav.errorText) throw new Error(`导航失败：${nav.errorText}`);

  const readState = async () => cdp.evaluate('window.__workbenchProbe2 ? window.__workbenchProbe2.snapshot() : null').catch(() => null);
  let snap = await waitFor(async () => {
    const value = await readState();
    return value && value.ready ? value : null;
  }, 20000, '外框与成果就绪');
  await sleep(200);
  snap = await readState();

  console.log(`  外框 origin: ${snap.shellOrigin}  /  成果 origin: ${snap.artifactOrigin}`);
  check(snap.ready === true && snap.sameOrigin === true, '外框能读内层 document（同源）');
  check(snap.shellOrigin === snap.artifactOrigin, '外框与成果的 location.origin 完全相同');
  check(snap.fixtureScriptReady === true, '成果自有外部 ES module 脚本在严格 CSP 下执行');
  check(snap.csp?.includes("default-src 'none'") && snap.csp?.includes("script-src 'self'") && !snap.csp?.includes('unsafe-'),
    '成果 meta CSP 在真机 DOM 中存在且仍严格');
  check(snap.fixtureMutations === 0 && snap.htmlUnchanged === true, '加载完成时成果 HTML 与源文件一致，DOM 变更计数为 0');
  check(snap.mode === 'element' && snap.buttons.find((b) => b.mode === 'element')?.pressed === true, '初始模式为「选取元素」且只有它处于选中态');
  check(snap.overlayCount === 0 && snap.selection === null, '初始没有任何描边或指认');
  check(snap.stageRect.height >= 220 && snap.frameRect.width >= 300, '窄宽下成果舞台与 iframe 有可用尺寸',
    `stage ${Math.round(snap.stageRect.width)}×${Math.round(snap.stageRect.height)}`);

  const pointInShell = async (selector) => cdp.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('missing shell element');
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  const clickAt = async (point) => {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button: 'none', buttons: 0 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', buttons: 1, clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', buttons: 0, clickCount: 1 });
  };
  const clickShell = async (selector) => {
    await clickAt(await pointInShell(selector));
    await sleep(100);
  };
  const scrollFixtureTo = async (selector) => {
    await cdp.evaluate(`(() => {
      const doc = document.getElementById('artifact').contentDocument;
      const el = doc.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('missing fixture element');
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
    })()`);
    await sleep(120);
  };
  const pointInFixture = async (selector) => cdp.evaluate(`(() => {
    const frame = document.getElementById('artifact');
    const doc = frame.contentDocument;
    const el = doc.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('missing fixture element');
    const fr = frame.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return { x: fr.left + r.left + r.width / 2, y: fr.top + r.top + r.height / 2, width: r.width, height: r.height };
  })()`);
  const screenshot = async (name) => {
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    const path = join(EVIDENCE, name);
    await mkdir(EVIDENCE, { recursive: true });
    await writeFile(path, Buffer.from(shot.data, 'base64'));
    return path;
  };

  /* ---- A. 点标题：按 id 的稳定路径 + 元素框 ---- */
  console.log('\n— A. 元素选取：有 id 的标题 —');
  await clickAt(await pointInFixture('#report-title'));
  snap = await waitFor(async () => {
    const value = await readState();
    return value?.selection?.kind === 'element' ? value : null;
  }, 3000, '标题被指认');
  check(snap.selection.selector === '#report-title' && snap.selection.tag === 'h1', '点击 h1 后得到稳定选择器 #report-title', snap.selection.selector);
  check(snap.selection.text.includes('周末复购') && snap.selection.text.includes('这个冬天的增量'), '元素文字快照包含标题内容');
  check(snap.overlayCount === 1, '外框 overlay 中只有 1 个元素框');
  check(sameRect(snap.overlayBoxes[0], inShellCoordinates(snap, snap.selection.rects[0]), 0.75),
    'overlay 元素框坐标与实际 h1 矩形一致（加上 iframe 左上角后）',
    rectDiff(snap.overlayBoxes[0], inShellCoordinates(snap, snap.selection.rects[0])));
  check(snap.audit?.domUnchanged === true && snap.audit?.cspUnchanged === true, '这次点击前后成果 HTML 与 CSP 均未改');
  check(snap.fixtureMutations === 0 && snap.htmlUnchanged === true, '成果自身 observer 的 DOM 变更计数仍为 0；序列化 HTML 与初始一致');
  await screenshot('probe2-element-480.png');

  /* ---- B. 点无 id 的卡片标签：nth-of-type 路径且唯一命中 ---- */
  console.log('\n— B. 元素选取：无 id 的卡片标签 —');
  await clickAt(await pointInFixture('.metric .metric-label'));
  snap = await waitFor(async () => {
    const value = await readState();
    return value?.selection?.kind === 'element' && value.selection.tag === 'p' ? value : null;
  }, 3000, '卡片标签被指认');
  const resolved = await cdp.evaluate(`(() => {
    const doc = document.getElementById('artifact').contentDocument;
    const found = doc.querySelectorAll(${JSON.stringify(snap.selection.selector)});
    return {
      count: found.length,
      tag: found[0]?.localName || null,
      text: found[0]?.innerText.replace(/\\s+/g, ' ').trim() || null,
    };
  })()`);
  check(snap.selection.selector.includes(':nth-of-type(') && snap.selection.selector.startsWith('#report'), '无 id 标签得到从最近唯一 id 出发的结构路径', snap.selection.selector);
  check(resolved.count === 1 && resolved.tag === 'p' && resolved.text === '周末复购率', '该选择器在成果文档中唯一命中同一个 p 标签');
  check(snap.overlayCount === 1 && sameRect(snap.overlayBoxes[0], inShellCoordinates(snap, snap.selection.rects[0]), 0.75),
    '换选后 overlay 仍只有一框且贴合新目标',
    snap.overlayBoxes[0] ? rectDiff(snap.overlayBoxes[0], inShellCoordinates(snap, snap.selection.rects[0])) : 'overlay empty');
  check(snap.audit?.domUnchanged === true && snap.fixtureMutations === 0 && snap.htmlUnchanged === true, '连续两次元素指认仍未改写成果 DOM');

  /* ---- C. 选文字模式 + 真实拖选（会跨行） ---- */
  console.log('\n— C. 文字拖选：原生选区 + 逐行描边 —');
  await clickShell('#mode-text');
  snap = await waitFor(async () => {
    const value = await readState();
    return value?.mode === 'text' ? value : null;
  }, 3000, '切到选择文字模式');
  check(snap.overlayCount === 0 && snap.selection === null, '切模式会清除上一次元素指认');
  check(snap.modeHint.includes('拖选'), '模式提示切换为拖选文字');

  await scrollFixtureTo('#insight');
  const drag = await cdp.evaluate(`(() => {
    const frame = document.getElementById('artifact');
    const doc = frame.contentDocument;
    const p = doc.getElementById('insight');
    const textNode = p.firstChild;
    if (!textNode || textNode.nodeType !== 3) throw new Error('insight 首子节点不是文字节点');
    const range = doc.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, textNode.data.length);
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 1 && r.height > 1);
    if (rects.length < 2) throw new Error('当前宽度下段落没有跨行，无法验证逐行描边');
    const fr = frame.getBoundingClientRect();
    return {
      expected: range.toString(),
      lineCount: rects.length,
      start: { x: fr.left + rects[0].left + 1.2, y: fr.top + rects[0].top + rects[0].height / 2 },
      end: { x: fr.left + rects.at(-1).right - 1.2, y: fr.top + rects.at(-1).top + rects.at(-1).height / 2 },
      rects: rects.map((r) => ({ x: r.left, y: r.top, width: r.width, height: r.height })),
    };
  })()`);
  check(drag.lineCount >= 2, '拖选前确认段落确实跨行', `${drag.lineCount} 行`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: drag.start.x, y: drag.start.y, button: 'none', buttons: 0 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: drag.start.x, y: drag.start.y, button: 'left', buttons: 1, clickCount: 1 });
  for (let step = 1; step <= 24; step += 1) {
    const t = step / 24;
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: drag.start.x + (drag.end.x - drag.start.x) * t,
      y: drag.start.y + (drag.end.y - drag.start.y) * t,
      button: 'left', buttons: 1,
    });
    await sleep(6);
  }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: drag.end.x, y: drag.end.y, button: 'left', buttons: 0, clickCount: 1 });
  snap = await waitFor(async () => {
    const value = await readState();
    return value?.selection?.kind === 'text' ? value : null;
  }, 3000, '原生文字选区被外框读入');
  const normalizedExpected = drag.expected.replace(/\s+/g, ' ').trim();
  check(snap.selection.text === normalizedExpected, '读到的选区文字与真实整段完全一致');
  check(snap.selection.selector.includes('#insight') && snap.selection.selector.includes('文字节点'), '文字选区记录了段落定位与文字节点偏移', snap.selection.selector);
  check(snap.overlayCount === drag.lineCount && snap.overlayCount >= 2, 'overlay 为选区的每一行画了一个框', `${snap.overlayCount} 框 / 原生 ${drag.lineCount} 行`);
  check(snap.overlayBoxes.length === snap.selection.rects.length &&
    snap.overlayBoxes.every((box, i) => sameRect(box, inShellCoordinates(snap, snap.selection.rects[i]), 0.75)),
    '每个文字框都与 Range.getClientRects() 的当前行框一致',
    snap.overlayBoxes.map((box, i) => rectDiff(box, inShellCoordinates(snap, snap.selection.rects[i]))).join(' | '));
  check(snap.audit?.domUnchanged === true && snap.audit?.cspUnchanged === true && snap.fixtureMutations === 0,
    '整段拖选前后成果 HTML 未改、CSP 未改，observer 变更计数为 0');
  check(snap.htmlUnchanged === true, '真实拖选后完整 outerHTML 仍与加载时一致（没有插入任何高亮节点）');
  await screenshot('probe2-text-480.png');

  /* ---- D. 改窄到 380：已有选区的 overlay 跟随重排 ---- */
  console.log('\n— D. 380px 窄宽：已有选区跟随重排 —');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 380, height: 780, deviceScaleFactor: 1, mobile: false,
  });
  await sleep(250);
  const beforeResize = snap;
  snap = await readState();
  check(snap.mode === 'text' && snap.selection?.kind === 'text' && snap.selection.text === beforeResize.selection.text,
    '改窄后文字选区内容保持不变');
  check(snap.overlayCount === snap.selection.rects.length && snap.overlayCount >= 2 &&
    snap.overlayBoxes.every((box, i) => sameRect(box, inShellCoordinates(snap, snap.selection.rects[i]), 0.75)),
    '改窄后 overlay 行框随 Range 新矩形更新，没有留下旧位置描边', `${snap.overlayCount} 框 · ` +
    snap.overlayBoxes.map((box, i) => rectDiff(box, inShellCoordinates(snap, snap.selection.rects[i]))).join(' | '));
  const overflow = await cdp.evaluate(`(() => {
    const frame = document.getElementById('artifact');
    const doc = frame.contentDocument;
    return {
      shell: document.documentElement.scrollWidth - window.innerWidth,
      fixture: doc.documentElement.scrollWidth - doc.documentElement.clientWidth,
    };
  })()`);
  check(overflow.shell <= 1, '外框在 380px 宽没有横向溢出');
  check(overflow.fixture <= 1, '成果在 380px 宽没有横向溢出');
  await screenshot('probe2-text-380.png');

  /* ---- E. 清除 + 暂停模式：成果自己的按钮恢复工作 ---- */
  console.log('\n— E. 清除与暂停模式：让成果自己可点 —');
  await clickShell('#clear-btn');
  snap = await readState();
  check(snap.selection === null && snap.overlayCount === 0 && snap.mode === 'text', '清除只去掉指认与描边，不改变当前模式');

  await clickShell('#mode-paused');
  snap = await waitFor(async () => {
    const value = await readState();
    return value?.mode === 'paused' ? value : null;
  }, 3000, '进入暂停选取模式');
  check(snap.modeHint.includes('暂停'), '界面明确提示当前为暂停模式');
  check(snap.overlayCount === 0 && snap.selection === null, '暂停时没有残留指认描边');

  await scrollFixtureTo('#counter');
  await clickAt(await pointInFixture('#counter'));
  snap = await waitFor(async () => {
    const value = await readState();
    return value?.counterText?.includes('记录一次已读 · 1') ? value : null;
  }, 3000, '暂停模式下成果按钮收到点击');
  check(snap.counterText === '记录一次已读 · 1', '暂停模式后成果自己的按钮计数从 0 变成 1（脚本与点击未被破坏）');
  check((snap.fixtureMutations || 0) >= 1, '这次 DOM 变更是成果自己的按钮触发的（observer 记到变更）');
  check(snap.selection === null && snap.overlayCount === 0, '成果自己交互时外框没有误指认');

  const pageErrors = events
    .filter((event) => event.method === 'Runtime.exceptionThrown')
    .map((event) => event.params.exceptionDetails.exception?.description || event.params.exceptionDetails.text);
  check(pageErrors.length === 0, '整个流程没有未捕获页面异常', pageErrors.join(' | ').slice(0, 180));
  console.log(`\n证据截图：${EVIDENCE}/probe2-element-480.png、probe2-text-480.png、probe2-text-380.png`);
} finally {
  try { if (cdp) await cdp.send('Browser.close', {}, 3000); } catch { /* 关闭失败走杀进程 */ }
  await sleep(250);
  if (chrome.exitCode === null) {
    chrome.kill('SIGTERM');
    await Promise.race([
      new Promise((resolve) => chrome.once('exit', resolve)),
      sleep(2000),
    ]);
  }
  if (chrome.exitCode === null) chrome.kill('SIGKILL');
  try { ws?.close(); } catch { /* 忽略 */ }
  await server.dispose();
  await rm(userDataDir, { recursive: true, force: true });
}

const fixtureSourceAfter = await readFile(new URL('./probe2/fixture.html', import.meta.url));
const fixtureHashAfter = createHash('sha256').update(fixtureSourceAfter).digest('hex');
check(fixtureHashAfter === fixtureHashBefore, '整个浏览器流程后夹具源文件 SHA-256 与流程前一致', fixtureHashAfter.slice(0, 12));

console.log('\n' + (failures === 0
  ? '✅ 探针 2 离线装配、真实 Chrome 交互与未改写审计全部通过（DSH 真机仍待确认）'
  : `❌ ${failures} 项失败`));
process.exit(failures === 0 ? 0 : 1);
