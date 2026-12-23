import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = import.meta.dirname;
const SHOTS = path.join(ROOT, 'screenshots');
const PROFILE = `/tmp/m4b-prototype-chrome-${process.pid}`;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PAGE_URL = pathToFileURL(path.join(ROOT, 'index.html')).href;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

await mkdir(SHOTS, { recursive: true });

const chrome = spawn(CHROME, [
  '--headless=new',
  '--remote-debugging-port=0',
  `--user-data-dir=${PROFILE}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-gpu',
  '--disable-background-networking',
  '--disable-component-update',
  '--hide-crash-restore-bubble',
  'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });

let stderr = '';
chrome.stderr.on('data', (chunk) => { stderr += chunk; });

async function waitForDevtools() {
  for (let i = 0; i < 100; i += 1) {
    const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
    if (match) return new URL(match[1]);
    await sleep(100);
  }
  throw new Error('Chrome DevTools endpoint did not appear. stderr: ' + stderr.slice(-800));
}

let ws;
let nextId = 0;
const pending = new Map();
const events = new Map();
const runtimeErrors = [];

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = nextId += 1;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

function once(method, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for ' + method)), timeout);
    const list = events.get(method) || [];
    list.push((payload) => { clearTimeout(timer); resolve(payload); });
    events.set(method, list);
  });
}

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) {
    throw new Error('Page evaluation failed: ' + (result.exceptionDetails.exception?.description || result.exceptionDetails.text));
  }
  return result.result.value;
}

async function waitFor(expression, timeout = 4000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await evaluate(expression)) return true;
    await sleep(50);
  }
  throw new Error('Timed out waiting for: ' + expression);
}

async function screenshot(name) {
  await sleep(240);
  const result = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  await writeFile(path.join(SHOTS, name), Buffer.from(result.data, 'base64'));
}

async function viewport(width, height) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(180);
}

async function pressKey(key, code, windowsVirtualKeyCode) {
  const text = key === 'Enter' ? '\r' : undefined;
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode, ...(text === undefined ? {} : { text, unmodifiedText: text }) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode });
  await sleep(80);
}

async function mouseClick(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(180);
}

const checks = [];
function check(name, pass, detail) {
  checks.push({ name, pass: Boolean(pass), detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : '  ' + JSON.stringify(detail)}`);
  if (!pass) process.exitCode = 1;
}

const UI_EXPR = `(() => {
  const norm = (text) => String(text).replace(/\\s+/g, ' ').trim();
  const byId = (id) => document.getElementById(id);
  const rectOf = (target) => {
    const element = typeof target === 'string' ? document.querySelector(target) : target;
    if (!element) return null;
    const r = element.getBoundingClientRect();
    return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) };
  };
  const active = document.activeElement;
  const viewport = byId('viewport');
  const fields = (name) => norm(document.querySelector('#artifact [data-field="' + name + '"]').textContent);
  return {
    inner: [innerWidth, innerHeight],
    rail: rectOf('.review-rail'),
    workbench: rectOf('#workbench'),
    bar: rectOf('#versionBar'),
    viewport: rectOf('#viewport'),
    overflow: document.documentElement.scrollWidth > innerWidth,
    barOverflow: byId('versionBar').scrollWidth > byId('versionBar').clientWidth + 1,
    docName: norm(byId('docName').textContent),
    panelTitle: norm(byId('versionPopoverTitle').textContent),
    triggerText: norm(byId('versionTriggerLabel').textContent),
    triggerView: byId('versionTrigger').dataset.view,
    triggerExpanded: byId('versionTrigger').getAttribute('aria-expanded'),
    prevDisabled: byId('prevVersion').disabled,
    nextDisabled: byId('nextVersion').disabled,
    contextHidden: byId('versionContext').hidden,
    contextBadge: norm(byId('contextBadge').textContent),
    contextText: norm(byId('contextText').textContent),
    compareText: norm(byId('compareToggle').textContent),
    comparePressed: byId('compareToggle').getAttribute('aria-pressed'),
    artifactHidden: byId('artifact').hidden,
    diffHidden: byId('diffPanel').hidden,
    missingHidden: byId('missingPanel').hidden,
    title: fields('title'),
    lead: fields('lead'),
    verdictTitle: fields('verdictTitle'),
    verdictBody: fields('verdictBody'),
    stat1: fields('stat1'),
    stat2: fields('stat2'),
    stat3: fields('stat3'),
    diffTitle: norm(byId('diffTitle').textContent),
    diffSummary: norm(byId('diffSummary').textContent),
    diffCards: [...document.querySelectorAll('#diffList .change-card')].map((card) => ({
      field: card.dataset.field,
      old: norm(card.querySelector('.change-line--old .change-text').textContent),
      new: norm(card.querySelector('.change-line--new .change-text').textContent),
    })),
    diffOverflow: byId('diffPanel').scrollWidth > byId('diffPanel').clientWidth + 1,
    missingOverflow: byId('missingPanel').scrollWidth > byId('missingPanel').clientWidth + 1,
    missingEyebrow: norm(byId('missingEyebrow').textContent),
    missingReason: norm(byId('missingReason').textContent),
    missingText: norm(byId('missingPanel').textContent),
    popoverOpen: byId('versionPopover').matches(':popover-open'),
    active: active ? (active.id || active.dataset.version || active.tagName) : null,
    scrollTop: viewport.scrollTop,
    scrollMax: viewport.scrollHeight - viewport.clientHeight,
    innerText: norm(document.body.innerText),
  };
})()`;

const ui = () => evaluate(UI_EXPR);

const POPOVER_EXPR = `(() => {
  const norm = (text) => String(text).replace(/\\s+/g, ' ').trim();
  const pop = document.getElementById('versionPopover');
  const trigger = document.getElementById('versionTrigger');
  const pr = pop.getBoundingClientRect();
  const tr = trigger.getBoundingClientRect();
  const rows = [...document.querySelectorAll('#versionList .version-item')];
  return {
    open: pop.matches(':popover-open'),
    role: pop.getAttribute('role'),
    labelledBy: pop.getAttribute('aria-labelledby'),
    expanded: trigger.getAttribute('aria-expanded'),
    rect: { left: Math.round(pr.left), top: Math.round(pr.top), right: Math.round(pr.right), bottom: Math.round(pr.bottom), width: Math.round(pr.width), height: Math.round(pr.height) },
    triggerBottom: Math.round(tr.bottom),
    inner: [innerWidth, innerHeight],
    belowTrigger: pr.top >= tr.bottom,
    insideViewport: pr.left >= 0 && pr.right <= innerWidth && pr.top >= 0 && pr.bottom <= innerHeight + 1,
    bodyOverflow: pop.scrollWidth > pop.clientWidth + 1,
    rows: rows.map((row) => ({
      version: row.dataset.version,
      current: row.getAttribute('aria-current'),
      missing: row.classList.contains('is-missing'),
      isCurrent: row.classList.contains('is-current'),
      isViewed: row.classList.contains('is-viewed'),
      label: row.getAttribute('aria-label'),
      text: norm(row.textContent),
      flag: row.querySelector('.version-flag') ? norm(row.querySelector('.version-flag').textContent) : null,
      tail: norm(row.querySelector('.version-item__tail').textContent),
    })),
    title: norm(document.getElementById('versionPopoverTitle').textContent),
    saveNote: norm(document.getElementById('versionPopoverNote').textContent),
    active: document.activeElement && (document.activeElement.dataset.version || document.activeElement.id),
    popoverCount: document.querySelectorAll('[popover]').length,
  };
})()`;

const popover = () => evaluate(POPOVER_EXPR);

async function openPopoverByClick() {
  await evaluate(`document.getElementById('versionTrigger').focus(); document.getElementById('versionTrigger').click()`);
  await waitFor(`document.getElementById('versionPopover').matches(':popover-open')`);
  await sleep(180);
}

async function chooseVersion(id) {
  await evaluate(`document.querySelector('#versionList [data-version="${id}"]').click()`);
  await sleep(180);
}

async function clickReview(key) {
  await evaluate(`document.querySelector('[data-review="${key}"]').click()`);
  await sleep(160);
}

try {
  const wsEndpoint = await waitForDevtools();
  const httpBase = `http://${wsEndpoint.host}`;
  const targets = await (await fetch(new URL('/json/list', httpBase))).json();
  const target = targets.find((item) => item.type === 'page');
  if (!target) throw new Error('No page target found');

  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      if (!waiter) return;
      if (message.error) waiter.reject(new Error(message.error.message));
      else waiter.resolve(message.result);
      return;
    }
    const list = events.get(message.method);
    if (list && list.length) {
      events.set(message.method, []);
      list.forEach((resolve) => resolve(message.params));
    }
    if (message.method === 'Runtime.exceptionThrown') {
      runtimeErrors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    }
    if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
      runtimeErrors.push(message.params.entry.text);
    }
  });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  const loaded = once('Page.loadEventFired');
  await send('Page.navigate', { url: PAGE_URL });
  await loaded;
  await waitFor(`document.readyState === 'complete' && !!document.getElementById('versionTrigger')`);
  await sleep(250);

  // ── 1. 概览与默认态：入口在成果文档栏里 ─────────────────────────────
  const overview = await ui();
  check('1440×1000 导览板：左导览 + 640 宽案台，无横向溢出',
    overview.rail && overview.rail.width > 300 && overview.workbench.width === 640 && !overview.overflow,
    overview.rail && { railWidth: overview.rail.width, workbench: overview.workbench, overflow: overview.overflow });
  await screenshot('00-overview-1440.png');

  await viewport(640, 953);
  await waitFor(`innerWidth === 640 && document.querySelector('.review-rail').getBoundingClientRect().width === 0`);
  await clickReview('default');
  let state = await ui();
  check('默认态：版本入口属于成果栏；旧版/差异/不可用都不显示',
    state.triggerText === '第 5 版 · 当前' && state.triggerView === 'current'
      && !state.artifactHidden && state.diffHidden && state.missingHidden && state.contextHidden
      && state.active !== 'versionTrigger' && !state.barOverflow && !state.overflow,
    state);
  check('默认态：入口在文档栏内，阅读区紧接其下，不占额外工具层',
    state.workbench.left === 0 && state.workbench.width === 640 && state.workbench.height === 953
      && state.viewport.top === state.bar.bottom && state.viewport.left === state.bar.left
      && state.viewport.right === state.bar.right && state.prevDisabled === false && state.nextDisabled === true,
    { wb: state.workbench, bar: state.bar, vp: state.viewport });
  check('同一份成果：只有一个成果名，并在版本面板复用',
    state.docName === '周末出行比选.html' && state.panelTitle === state.docName
      && await evaluate(`document.querySelectorAll('.artifact').length === 1`),
    { docName: state.docName, panelTitle: state.panelTitle });
  check('当前内容为第 5 版；文案中不再出现“修订”或修订哈希',
    state.title === '四城比选， 周末只选一座' && state.verdictTitle.includes('把周末过慢一点')
      && !state.innerText.includes('修订') && !/rv-[0-9a-f]{6}/.test(state.innerText),
    { title: state.title, verdict: state.verdictTitle });
  await screenshot('01-default-640.png');

  // ── 2. 版本面板：原生 popover、锚在版本号下、由新到旧、键盘 ──────────
  await openPopoverByClick();
  let panel = await popover();
  check('点版本号展开原生 popover：焦点进入当前版本，aria-expanded 为真',
    panel.open && panel.role === 'dialog' && panel.expanded === 'true' && panel.active === 'v5' && panel.popoverCount === 1,
    { open: panel.open, role: panel.role, expanded: panel.expanded, active: panel.active });
  check('版本面板紧贴触发按钮下方、在视口内，不另起模态遮罩',
    panel.belowTrigger && panel.insideViewport && panel.rect.left >= 0 && panel.rect.right <= 640 && !panel.bodyOverflow,
    { rect: panel.rect, triggerBottom: panel.triggerBottom });
  check('面板只列这一份成果的 5 个版本：由新到旧、当前/不可用标记清晰',
    panel.rows.map((row) => row.version).join(',') === 'v5,v4,v3,v2,v1'
      && panel.rows.filter((row) => row.current === 'true').length === 1
      && panel.rows[0].current === 'true' && panel.rows[0].flag === '当前'
      && panel.rows[3].missing && panel.rows[3].flag === '不可用' && panel.rows[3].text.includes('补上两天一夜行程与预算'),
    panel.rows);
  check('面板先讲清版本怎么来：9 次自动保存归并为 5 个版本，未变内容不新增',
    panel.title === '周末出行比选.html'
      && panel.saveNote.includes('9 次自动保存，归并为 5 个版本')
      && panel.saveNote.includes('内容没有变化，不新增版本'),
    panel.saveNote);
  await screenshot('02-versions-640.png');

  await pressKey('ArrowDown', 'ArrowDown', 40);
  check('版本列表支持 ↓：从当前行移到上一版', await evaluate(`document.activeElement.dataset.version === 'v4'`));
  await pressKey('End', 'End', 35);
  check('版本列表支持 End：直接到最早一版', await evaluate(`document.activeElement.dataset.version === 'v1'`));
  await pressKey('Home', 'Home', 36);
  check('版本列表支持 Home：回到当前版本', await evaluate(`document.activeElement.dataset.version === 'v5'`));
  await pressKey('Escape', 'Escape', 27);
  await waitFor(`!document.getElementById('versionPopover').matches(':popover-open')`);
  await sleep(120);
  state = await ui();
  check('Esc 关闭版本面板，焦点回到版本号，仍停留在当前成果',
    !state.popoverOpen && state.active === 'versionTrigger' && state.triggerExpanded === 'false'
      && !state.artifactHidden && state.verdictTitle.includes('把周末过慢一点'),
    { active: state.active, expanded: state.triggerExpanded, trigger: state.triggerText });

  // ── 3. 看旧版：用同一阅读区，只读标记与返回 ──────────────────────────
  await openPopoverByClick();
  await pressKey('ArrowDown', 'ArrowDown', 40);
  await pressKey('Enter', 'Enter', 13);
  await waitFor(`!document.getElementById('versionPopover').matches(':popover-open')`);
  await sleep(200);
  state = await ui();
  check('用键盘选第 4 版：入口变为“第 4 版 · 只读”，画面切到旧版内容',
    state.triggerText === '第 4 版 · 只读' && state.triggerView === 'old'
      && state.verdictTitle.includes('路程最短，住得松') && !state.verdictTitle.includes('把周末过慢一点')
      && state.lead === '从上海出发，把路程、预算和想怎么过这个周末，放在同一张桌上。',
    { trigger: state.triggerText, verdict: state.verdictTitle });
  check('旧版回看不换界面：同一成果栏 + 同一条上下文提示，动作就在旁边',
    !state.artifactHidden && state.diffHidden && state.missingHidden && !state.contextHidden
      && state.contextBadge === '只读' && state.contextText === '正在看第 4 版 · 当前是第 5 版'
      && state.compareText === '看变化' && state.comparePressed === 'false'
      && state.prevDisabled === false && state.nextDisabled === false,
    { context: state.contextText, compare: state.compareText });
  check('键盘选择后焦点回到版本号，不丢在已关闭的面板里', state.active === 'versionTrigger', state.active);
  await screenshot('03-old-640.png');

  await openPopoverByClick();
  panel = await popover();
  check('回看第 4 版时，面板把“当前”仍标在第 5 版、把“正在看”落在第 4 版',
    panel.rows.filter((row) => row.current === 'true').map((row) => row.version).join(',') === 'v4'
      && panel.rows.find((row) => row.version === 'v5').isCurrent
      && panel.rows.find((row) => row.version === 'v4').isViewed,
    panel.rows);
  await evaluate(`document.getElementById('versionClose').click()`);
  await waitFor(`!document.getElementById('versionPopover').matches(':popover-open')`);
  await sleep(120);
  state = await ui();
  check('面板的关闭按钮也回到版本号；旧版状态不被关闭动作改变',
    state.active === 'versionTrigger' && state.triggerText === '第 4 版 · 只读' && state.verdictTitle.includes('路程最短，住得松'),
    { active: state.active, trigger: state.triggerText });

  // 上一版 / 下一版与回到当前
  await evaluate(`document.getElementById('prevVersion').click()`);
  await sleep(140);
  state = await ui();
  check('← 按钮直接看第 3 版，旧版内容保持同一文档外壳',
    state.triggerText === '第 3 版 · 只读' && state.verdictTitle.includes('苏州：路程最短') && state.contextText === '正在看第 3 版 · 当前是第 5 版',
    { trigger: state.triggerText, verdict: state.verdictTitle });
  await evaluate(`document.getElementById('nextVersion').click()`);
  await sleep(100);
  await evaluate(`document.getElementById('nextVersion').click()`);
  await sleep(140);
  state = await ui();
  check('→ 按钮逐版走到第 5 版即回当前，旧版上下文消失，下一步禁用且焦点回入口',
    state.triggerText === '第 5 版 · 当前' && state.triggerView === 'current'
      && state.contextHidden && !state.artifactHidden && state.verdictTitle.includes('把周末过慢一点')
      && state.nextDisabled && state.active === 'versionTrigger',
    { trigger: state.triggerText, active: state.active });

  // 阅读位置：旧版与当前来回都回到同一位置
  const scrollSetup = await evaluate(`(() => { const v = document.getElementById('viewport'); v.scrollTop = 99999; const m = v.scrollTop; v.scrollTop = Math.min(30, m); return { max: m, target: v.scrollTop }; })()`);
  await sleep(120);
  await openPopoverByClick();
  await chooseVersion('v4');
  await waitFor(`!document.getElementById('versionPopover').matches(':popover-open')`);
  state = await ui();
  const oldScroll = state.scrollTop;
  check('从滚动中的当前版本切到旧版，不会把阅读位置甩回文首', scrollSetup.max >= 20 && oldScroll === scrollSetup.target, { setup: scrollSetup, oldScroll });
  await evaluate(`document.getElementById('returnCurrent').click()`);
  await sleep(180);
  state = await ui();
  check('“回到当前”回到原阅读位置，焦点也在版本号上',
    state.triggerText === '第 5 版 · 当前' && state.contextHidden && state.verdictTitle.includes('把周末过慢一点')
      && state.scrollTop === scrollSetup.target && state.active === 'versionTrigger',
    { scrollTop: state.scrollTop, expected: scrollSetup.target, active: state.active });

  // ── 4. 看变化：同一阅读区，旧→当前，旧版不被回写 ───────────────────
  await evaluate(`document.getElementById('prevVersion').click()`);
  await sleep(80);
  await evaluate(`document.getElementById('prevVersion').click()`);
  await sleep(140);
  await evaluate(`document.getElementById('viewport').scrollTop = 60`);
  await evaluate(`document.getElementById('compareToggle').focus(); document.getElementById('compareToggle').click()`);
  await sleep(200);
  state = await ui();
  check('第 3 版点“看变化”：仍在原阅读区，提示变为“第 3 版 → 当前（第 5 版）”',
    state.triggerText === '第 3 版 · 只读' && !state.contextHidden && state.contextBadge === '对照'
      && state.contextText === '正在比较：第 3 版 → 当前（第 5 版）'
      && state.compareText === '返回旧版' && state.comparePressed === 'true' && state.active === 'compareToggle',
    { context: state.contextText, active: state.active });
  check('变化视图替代旧版阅读区，不回写当前，也不另起模态层',
    state.artifactHidden && !state.diffHidden && state.missingHidden
      && state.diffTitle === '第 3 版 → 当前' && state.diffSummary.includes('5 处文字不同') && state.diffSummary.includes('当前是第 5 版'),
    { diffTitle: state.diffTitle, summary: state.diffSummary });
  check('差异只列真正变了的 5 个文字字段：结论标题、结论说明、三项预算指标',
    state.diffCards.map((card) => card.field).join(',') === 'verdictTitle,verdictBody,stat1,stat2,stat3'
      && state.diffCards[0].old.includes('苏州：路程最短') && state.diffCards[0].new.includes('把周末过慢一点')
      && state.diffCards[4].old === '约 ¥520' && state.diffCards[4].new === '约 ¥720'
      && state.diffCards.every((card) => card.old !== card.new),
    state.diffCards.map((card) => card.field));
  check('差异视图不横向溢出，阅读区从文首开始', !state.diffOverflow && !state.overflow && state.scrollTop === 0, { scrollTop: state.scrollTop });
  await screenshot('04-diff-640.png');

  await evaluate(`document.getElementById('compareToggle').click()`);
  await sleep(160);
  state = await ui();
  check('“返回旧版”回到第 3 版原画面与进入差异前的滚动位置，不回到当前',
    !state.artifactHidden && state.diffHidden && state.triggerText === '第 3 版 · 只读'
      && state.verdictTitle.includes('苏州：路程最短') && state.compareText === '看变化'
      && state.scrollTop === 60 && state.active === 'compareToggle',
    { scrollTop: state.scrollTop, verdict: state.verdictTitle, active: state.active });

  // ── 5. 不可用版本：留在同一条版本线里，不冒充 ────────────────────────
  await evaluate(`document.getElementById('prevVersion').click()`);
  await sleep(160);
  state = await ui();
  check('第 2 版保留版本位但明确不可用，不显示当前或相邻版本内容',
    state.triggerText === '第 2 版 · 不可用' && state.triggerView === 'unavailable'
      && state.artifactHidden && state.diffHidden && !state.missingHidden && state.contextHidden
      && state.missingEyebrow === '第 2 版 · 不可用' && state.missingReason.includes('自动保存中断')
      && !state.missingText.includes('把周末过慢一点') && !state.missingText.includes('苏州：路程最短')
      && state.prevDisabled === false && state.nextDisabled === false,
    { trigger: state.triggerText, eyebrow: state.missingEyebrow, reason: state.missingReason });
  await screenshot('05-missing-640.png');

  await evaluate(`document.getElementById('missingVersions').focus(); document.getElementById('missingVersions').click()`);
  await waitFor(`document.getElementById('versionPopover').matches(':popover-open')`);
  await sleep(150);
  panel = await popover();
  check('从不可用页“查看其他版本”打开同一版本面板，焦点落在第 2 版且标出无法回看',
    panel.open && panel.active === 'v2' && panel.rows.find((row) => row.version === 'v2').current === 'true'
      && panel.rows.find((row) => row.version === 'v2').tail === '无法回看',
    { active: panel.active, v2: panel.rows.find((row) => row.version === 'v2') });
  await pressKey('Escape', 'Escape', 27);
  await waitFor(`!document.getElementById('versionPopover').matches(':popover-open')`);
  state = await ui();
  check('Esc 只关版本面板，留在第 2 版不可用说明，焦点回版本号', state.active === 'versionTrigger' && state.triggerText === '第 2 版 · 不可用' && !state.missingHidden, { active: state.active, trigger: state.triggerText });

  await evaluate(`document.getElementById('missingCurrent').click()`);
  await sleep(180);
  state = await ui();
  check('不可用页的“回到当前”恢复第 5 版并清理只读提示，焦点回版本号',
    state.triggerText === '第 5 版 · 当前' && !state.artifactHidden && state.missingHidden && state.contextHidden
      && state.active === 'versionTrigger',
    { trigger: state.triggerText, active: state.active });

  // ── 6. 390 宽：仍是同一入口、同一阅读区，面板在视口内 ────────────────
  await viewport(390, 844);
  await waitFor(`innerWidth === 390 && document.querySelector('.review-rail').getBoundingClientRect().width === 0`);
  await evaluate(`document.getElementById('viewport').scrollTop = 0`);
  await clickReview('default');
  state = await ui();
  check('390×844：文档栏和阅读区占满宽度，无横向溢出，版本号仍可点',
    state.workbench.width === 390 && state.workbench.height === 844 && state.bar.left === 0 && state.bar.right === 390
      && !state.barOverflow && !state.overflow && state.triggerText === '第 5 版 · 当前',
    { wb: state.workbench, bar: state.bar, overflow: state.overflow });
  const narrowHit = await evaluate(`(() => {
    const r = document.getElementById('versionTrigger').getBoundingClientRect();
    const id = document.querySelector('.doc-id').getBoundingClientRect();
    const nav = document.querySelector('.version-nav').getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), docRight: Math.round(id.right), navLeft: Math.round(nav.left), trigger: { left: Math.round(r.left), right: Math.round(r.right) } };
  })()`);
  check('390 宽：成果名与版本导航不重叠，版本号完整在屏内', narrowHit.docRight <= narrowHit.navLeft && narrowHit.trigger.left >= 0 && narrowHit.trigger.right <= 390, narrowHit);
  await evaluate(`document.activeElement.blur()`);
  await screenshot('06-default-390.png');

  await mouseClick(narrowHit.x, narrowHit.y);
  await waitFor(`document.getElementById('versionPopover').matches(':popover-open')`);
  await sleep(160);
  panel = await popover();
  check('390 宽：真实鼠标点版本号展开面板，面板落在视口内且不需横向滚动',
    panel.open && panel.insideViewport && panel.rect.left >= 12 && panel.rect.right <= 378 && panel.belowTrigger && !panel.bodyOverflow,
    panel.rect);
  await screenshot('07-versions-390.png');
  await chooseVersion('v4');
  await waitFor(`!document.getElementById('versionPopover').matches(':popover-open')`);
  state = await ui();
  check('390 宽：选第 4 版后只读提示与动作换行但仍不溢出，旧版内容可见',
    state.triggerText === '第 4 版 · 只读' && !state.artifactHidden && !state.contextHidden && !state.overflow && !state.barOverflow
      && state.verdictTitle.includes('路程最短，住得松'),
    { trigger: state.triggerText, context: state.contextText });
  await screenshot('08-old-390.png');

  await evaluate(`document.getElementById('viewport').scrollTop = 70`);
  await evaluate(`document.getElementById('compareToggle').focus(); document.getElementById('compareToggle').click()`);
  await sleep(180);
  state = await ui();
  check('390 宽：差异视图仍在同一阅读区，第 4 版到当前的 2 张文字对照卡片无横向溢出',
    !state.diffHidden && state.artifactHidden && state.diffCards.length === 2 && state.diffCards.every((card) => card.old !== card.new) && !state.diffOverflow && !state.overflow
      && state.contextBadge === '对照',
    { cards: state.diffCards.length, overflow: state.diffOverflow });
  await screenshot('09-diff-390.png');
  await evaluate(`document.getElementById('compareToggle').click()`);
  await sleep(120);
  state = await ui();
  check('390 宽：“返回旧版”恢复第 4 版与滚动位置，之后的上一版可继续走到不可用',
    !state.artifactHidden && state.triggerText === '第 4 版 · 只读' && state.scrollTop === 70,
    { scrollTop: state.scrollTop, trigger: state.triggerText });
  await evaluate(`document.getElementById('prevVersion').click()`);
  await sleep(90);
  await evaluate(`document.getElementById('prevVersion').click()`);
  await sleep(140);
  state = await ui();
  check('390 宽：第 2 版不可用页没有溢出，回到当前后恢复 390 宽正常阅读',
    state.triggerText === '第 2 版 · 不可用' && !state.missingHidden && !state.missingOverflow && !state.overflow,
    { trigger: state.triggerText });
  await screenshot('10-missing-390.png');
  await evaluate(`document.getElementById('missingCurrent').click()`);
  await sleep(160);
  state = await ui();
  check('390 宽：回到第 5 版后仍是同一份成果，无残留提示或弹层',
    state.triggerText === '第 5 版 · 当前' && !state.artifactHidden && state.contextHidden && state.missingHidden && !state.popoverOpen && !state.overflow,
    { trigger: state.triggerText, overflow: state.overflow });

  check('全程没有页面脚本异常或资源错误', runtimeErrors.length === 0, runtimeErrors);
} catch (error) {
  checks.push({ name: 'verification script', pass: false, detail: error.stack || String(error) });
  console.error(error.stack || error);
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch {}
  chrome.kill('SIGTERM');
}

await writeFile(path.join(ROOT, 'verification.json'), JSON.stringify({ at: new Date().toISOString(), url: PAGE_URL, checks }, null, 2));
console.log(`\n${checks.filter((item) => item.pass).length}/${checks.length} checks passed`);
