import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = import.meta.dirname;
const SHOTS = path.join(ROOT, 'screenshots');
const PROFILE = `/tmp/m4a-prototype-chrome-${process.pid}`;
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
  await sleep(260);
  const result = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  await writeFile(path.join(SHOTS, name), Buffer.from(result.data, 'base64'));
}

async function viewport(width, height) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(180);
}

async function review(key) {
  await evaluate(`document.querySelector('[data-review="${key}"]').click()`);
  await sleep(180);
}

async function openDock() {
  await evaluate(`document.getElementById('dockLauncher').click()`);
  await sleep(160);
}

async function openHistoryFromDock() {
  await openDock();
  await evaluate(`document.getElementById('historyButton').focus(); document.getElementById('historyButton').click()`);
  await sleep(220);
}

async function clickHistoryRow(id) {
  await evaluate(`document.querySelector('#historyList [data-revision-id="${id}"]').click()`);
  await sleep(240);
}

async function mouseMove(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
}

async function mouseClick(x, y) {
  await mouseMove(x, y);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
}

async function pressKey(key, code, windowsVirtualKeyCode) {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode });
}

const checks = [];
function check(name, pass, detail) {
  checks.push({ name, pass: Boolean(pass), detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : '  ' + JSON.stringify(detail)}`);
  if (!pass) process.exitCode = 1;
}

const geom = () => evaluate(`(() => {
  const box = (selector) => {
    const element = typeof selector === 'string' ? document.querySelector(selector) : selector;
    if (!element) return null;
    const r = element.getBoundingClientRect();
    return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) };
  };
  const wb = box('#workbench');
  const vp = box('#viewport');
  const banner = box('#historyBanner');
  const drawer = box('#historyDrawer');
  return {
    inner: [innerWidth, innerHeight],
    wb, vp, banner, drawer,
    overflow: document.documentElement.scrollWidth > innerWidth,
    bannerHidden: document.getElementById('historyBanner').hidden,
    drawerOpen: document.getElementById('historyDrawer').open,
    hostHidden: document.getElementById('historyHost').hidden,
    bannerToViewportGap: banner && !document.getElementById('historyBanner').hidden ? vp.top - banner.bottom : null,
  };
})()`);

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
  await waitFor(`document.readyState === 'complete' && !!document.getElementById('historyDrawer')`);
  await sleep(300);

  // ── 1. 概览与默认态 ────────────────────────────────────────────────
  const overview = await evaluate(`(() => {
    const rail = document.querySelector('.review-rail').getBoundingClientRect();
    const wb = document.getElementById('workbench').getBoundingClientRect();
    return { railWidth: Math.round(rail.width), wbLeft: Math.round(wb.left), wbWidth: Math.round(wb.width), wbRight: Math.round(wb.right), overflow: document.documentElement.scrollWidth > innerWidth };
  })()`);
  check('1440×1000 导览板：左导览 + 640 宽案台都在视口内', overview.railWidth > 300 && overview.wbWidth === 640 && overview.wbLeft > 300 && overview.wbRight <= 1440 && !overview.overflow, overview);
  await screenshot('00-overview-1440.png');

  await viewport(640, 953);
  await waitFor(`innerWidth === 640 && document.querySelector('.review-rail').getBoundingClientRect().width === 0`);
  await review('default');

  const baseline = await evaluate(`(() => {
    const norm = (s) => s.replace(/\\s+/g, ' ').trim();
    const read = (id) => norm(document.querySelector('#artifact ' + id).textContent);
    return {
      title: read('#verdict-title'),
      body: norm(document.querySelector('#artifact .verdict-body').textContent),
      lead: norm(document.querySelector('#artifact .trip-lead').textContent),
      text: norm(document.getElementById('artifact').textContent),
    };
  })()`);

  const defaultGeom = await geom();
  const defaultUi = await evaluate(`({
    artifactHidden: document.getElementById('artifact').hidden,
    art: !!document.querySelector('#artifact'),
    bannerHidden: document.getElementById('historyBanner').hidden,
    hostHidden: document.getElementById('historyHost').hidden,
    drawerOpen: document.getElementById('historyDrawer').open,
    dockHidden: document.getElementById('dock').hidden,
    launcherHidden: document.getElementById('dockLauncher').hidden,
    selectionHidden: document.getElementById('selectionBar').hidden,
    historyMode: document.getElementById('workbench').dataset.history,
    visibleButtons: [...document.querySelectorAll('#workbench button')].filter((b) => {
      if (b.closest('#artifact, #artifactAlt')) return false;
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }).map((b) => b.id || b.getAttribute('aria-label') || b.textContent.trim()),
  })`);
  check('默认态：成果铺满 640×953 案台，没有历史条和弹层', defaultGeom.vp.left === defaultGeom.wb.left && defaultGeom.vp.top === defaultGeom.wb.top && defaultGeom.vp.width === defaultGeom.wb.width && defaultGeom.vp.height === defaultGeom.wb.height && defaultUi.bannerHidden && defaultUi.hostHidden && !defaultUi.drawerOpen, defaultGeom.vp);
  check('默认态：常驻按钮仍只有“案台”把手，没有新增常驻控制', defaultUi.visibleButtons.length === 1 && defaultUi.visibleButtons[0] === 'dockLauncher' && !defaultUi.overflow, defaultUi.visibleButtons);
  check('默认态：成果可见，工具坞、选区条与修订历史均未占用布局', !defaultUi.artifactHidden && defaultUi.selectionHidden && defaultUi.dockHidden && !defaultUi.launcherHidden);
  await screenshot('01-default-640.png');

  // ── 2. 案台工具坞：新增的“修订”入口 ───────────────────────────────
  await openDock();
  const dockState = await evaluate(`(() => {
    const wb = document.getElementById('workbench').getBoundingClientRect();
    const dock = document.getElementById('dock').getBoundingClientRect();
    const button = document.getElementById('historyButton').getBoundingClientRect();
    return {
      dockVisible: !document.getElementById('dock').hidden,
      buttonLabel: document.getElementById('historyButton').textContent.trim(),
      buttonInside: button.left >= dock.left - 1 && button.right <= dock.right + 1 && button.top >= dock.top - 1 && button.bottom <= dock.bottom + 1,
      buttonInsideWorkbench: button.left >= wb.left && button.right <= wb.right,
      dockInsideWorkbench: dock.left >= wb.left - 1 && dock.right <= wb.right + 1,
      dockOverflow: document.getElementById('dock').scrollWidth > document.getElementById('dock').clientWidth + 1,
      expanded: document.getElementById('historyButton').getAttribute('aria-expanded'),
      buttonRole: document.getElementById('historyButton').getAttribute('aria-haspopup'),
    };
  })()`);
  check('工具坞新增“修订”入口，位置在案台内且不撑破工具坞', dockState.dockVisible && dockState.buttonLabel === '修订' && dockState.buttonInside && dockState.buttonInsideWorkbench && dockState.dockInsideWorkbench && !dockState.dockOverflow, dockState);
  check('“修订”入口声明弹出对话框语义，默认未展开', dockState.buttonRole === 'dialog' && !dockState.expanded, dockState);
  await screenshot('02-tools-640.png');

  // ── 3. 修订列表：原生 modal、真实聚焦、排序与状态 ─────────────────
  await evaluate(`document.getElementById('historyButton').focus(); document.getElementById('historyButton').click()`);
  await sleep(240);
  const drawerState = await evaluate(`(() => {
    const drawer = document.getElementById('historyDrawer');
    const r = drawer.getBoundingClientRect();
    const wb = document.getElementById('workbench').getBoundingClientRect();
    const rows = [...document.querySelectorAll('#historyList .history-row')];
    return {
      open: drawer.open,
      modal: drawer.matches(':modal'),
      sheet: drawer.dataset.sheet,
      rect: { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) },
      withinWorkbench: r.left >= wb.left && r.right <= wb.right + 1 && r.top >= wb.top && r.bottom <= wb.bottom + 1,
      activeId: document.activeElement && document.activeElement.id,
      roleDialogNodes: drawer.querySelectorAll('[role="dialog"]').length,
      rows: rows.length,
      states: rows.map((row) => row.dataset.state),
      current: rows.filter((row) => row.getAttribute('aria-current') === 'true').length,
      captured: document.querySelectorAll('#historyList [data-state="captured"]').length,
      missing: document.querySelectorAll('#historyList [data-state="missing"]').length,
      disabled: document.querySelectorAll('#historyList button:disabled').length,
      count: document.getElementById('historyCount').textContent,
      versionsHidden: document.getElementById('historyVersionsPanel').hidden,
      changesHidden: document.getElementById('historyChangesPanel').hidden,
      expanded: document.getElementById('historyButton').getAttribute('aria-expanded'),
      title: document.getElementById('historyDrawerTitle').textContent,
      overflow: document.documentElement.scrollWidth > innerWidth,
      closedby: drawer.getAttribute('closedby'),
    };
  })()`);
  check('点“修订”打开原生模态抽屉，没有手写 role=dialog', drawerState.open && drawerState.modal && drawerState.roleDialogNodes === 0 && drawerState.title === '修订记录', drawerState);
  check('抽屉贴右对齐在案台内，不溢出；初始焦点在关闭按钮', drawerState.withinWorkbench && drawerState.rect.width >= 360 && drawerState.rect.width <= 366 && drawerState.activeId === 'historyClose' && !drawerState.overflow, drawerState.rect);
  check('列表为 1 个当前 + 2 个可回看 + 1 个不完整 + 1 个未捕获；只撤销不可用项的点击', drawerState.rows === 5 && drawerState.states.join('|') === 'current|captured|captured|missing|not-captured' && drawerState.current === 1 && drawerState.captured === 2 && drawerState.missing === 1 && drawerState.disabled === 1 && drawerState.count === '2 个历史版本可回看', drawerState);
  check('默认落在“版本”页，带 aria-expanded 与关闭语义', !drawerState.versionsHidden && drawerState.changesHidden && drawerState.expanded === 'true' && drawerState.closedby === 'any', drawerState);
  await screenshot('03-history-drawer-640.png');

  await evaluate(`document.getElementById('historyTabVersions').focus()`);
  await pressKey('ArrowRight', 'ArrowRight', 39);
  await sleep(120);
  const tabAfterRight = await evaluate(`({ active: document.activeElement.id, versionsSelected: document.getElementById('historyTabVersions').getAttribute('aria-selected'), changesSelected: document.getElementById('historyTabChanges').getAttribute('aria-selected'), versionsHidden: document.getElementById('historyVersionsPanel').hidden, changesHidden: document.getElementById('historyChangesPanel').hidden, text: document.getElementById('historyDiff').textContent.replace(/\\s+/g, ' ').trim() })`);
  check('“版本 / 变化”支持方向键切换；未选旧版时变化页如实说明', tabAfterRight.active === 'historyTabChanges' && tabAfterRight.versionsSelected === 'false' && tabAfterRight.changesSelected === 'true' && tabAfterRight.versionsHidden && !tabAfterRight.changesHidden && tabAfterRight.text.includes('先选择一个历史版本'), tabAfterRight);
  await pressKey('ArrowLeft', 'ArrowLeft', 37);
  await sleep(100);
  check('方向键可切回“版本”，两个 tabpanel 只显示一个', await evaluate(`document.activeElement.id === 'historyTabVersions' && !document.getElementById('historyVersionsPanel').hidden && document.getElementById('historyChangesPanel').hidden`));

  await pressKey('Tab', 'Tab', 9);
  await pressKey('Tab', 'Tab', 9);
  const focusStay = await evaluate(`document.getElementById('historyDrawer').contains(document.activeElement)`);
  check('原生模态把 Tab 焦点留在抽屉内（不逃到被 inert 的成果里）', focusStay === true);
  await evaluate(`document.getElementById('historyClose').focus()`);

  await evaluate(`document.querySelector('#historyList [data-revision-id="pre"]').click()`);
  await sleep(120);
  check('安装前未捕获的条目不可点开，不伪造“旧版”', await evaluate(`document.getElementById('historyDrawer').open && document.getElementById('historyHost').hidden`));

  // 遮罩：点击内部不关闭，点击外部关闭（真实指针）
  const drawerInside = await evaluate(`(() => { const r = document.getElementById('historyDrawer').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 24) }; })()`);
  await mouseClick(drawerInside.x, drawerInside.y);
  await sleep(140);
  check('点在抽屉内部空白处不会误关', await evaluate(`document.getElementById('historyDrawer').open`));
  const outside = await evaluate(`(() => { const r = document.getElementById('historyDrawer').getBoundingClientRect(); return { x: Math.max(12, Math.round(r.left - 80)), y: Math.round(r.top + 180) }; })()`);
  await mouseClick(outside.x, outside.y);
  await sleep(200);
  check('点遮罩外部关闭抽屉，仍留在当前版本', await evaluate(`!document.getElementById('historyDrawer').open && document.getElementById('historyHost').hidden && !document.getElementById('artifact').hidden && document.getElementById('historyButton').getAttribute('aria-expanded') === 'false'`));

  // ── 4. 快照不完整：不冒充旧版 ─────────────────────────────────────
  await evaluate(`document.getElementById('historyButton').focus(); document.getElementById('historyButton').click()`);
  await sleep(220);
  await clickHistoryRow('r0');
  const missingState = await evaluate(`(() => {
    const band = document.getElementById('historyBanner').getBoundingClientRect();
    const host = document.getElementById('historyHost');
    return {
      dialogOpen: document.getElementById('historyDrawer').open,
      bannerVisible: !document.getElementById('historyBanner').hidden,
      eyebrow: document.getElementById('historyBannerEyebrow').textContent,
      title: document.getElementById('historyBannerTitle').textContent,
      detail: document.getElementById('historyBannerDetail').textContent,
      hostClass: host.firstElementChild && host.firstElementChild.className,
      hasOldArtifact: !!host.querySelector('.artifact'),
      reason: host.querySelector('code') && host.querySelector('code').textContent,
      compareHidden: document.getElementById('historyCompare').hidden,
      othersHidden: document.getElementById('historyOthers').hidden,
      backVisible: !document.getElementById('historyBack').hidden,
      activeId: document.activeElement.id,
      viewportTop: Math.round(document.getElementById('viewport').getBoundingClientRect().top),
      bannerBottom: Math.round(band.bottom),
      workbenchHistory: document.getElementById('workbench').dataset.history,
      artifactHidden: document.getElementById('artifact').hidden,
      dockHidden: document.getElementById('dock').hidden,
      launcherHidden: document.getElementById('dockLauncher').hidden,
      selectionBoxes: document.querySelectorAll('#selLayer .sel-box').length,
      containsCurrentCopy: host.textContent.includes(${JSON.stringify(baseline.title)}),
    };
  })()`);
  check('不完整快照：关闭抽屉，显示“无法回看”的独立说明，没有拿当前页代替', !missingState.dialogOpen && missingState.bannerVisible && missingState.eyebrow === '无法回看' && missingState.hostClass === 'history-unavailable' && !missingState.hasOldArtifact && missingState.reason === '缺少样式表 trip.css' && !missingState.containsCurrentCopy, missingState);
  check('不完整快照：只给“查看其他修订 / 返回当前”，不给“查看变化”', missingState.compareHidden && !missingState.othersHidden && missingState.backVisible && missingState.title === '这份修订的快照不完整', missingState);
  check('只读历史态：工具坞与把手都隐藏，焦点在“返回当前”，视口紧接提示条下方', missingState.detail === '原因：缺少样式表 trip.css。没有显示替代内容，当前版本未被更改。' && missingState.activeId === 'historyBack' && missingState.workbenchHistory === 'true' && missingState.artifactHidden && missingState.dockHidden && missingState.launcherHidden && Math.abs(missingState.viewportTop - missingState.bannerBottom) <= 1 && missingState.selectionBoxes === 0, missingState);
  await screenshot('04-missing-640.png');

  await evaluate(`document.getElementById('historyOthers').click()`);
  await sleep(220);
  check('“查看其他修订”重新打开列表，可改选其它修订', await evaluate(`document.getElementById('historyDrawer').open && document.getElementById('historyTabVersions').getAttribute('aria-selected') === 'true' && document.querySelectorAll('#historyList .history-row').length === 5`));
  await pressKey('Escape', 'Escape', 27);
  await sleep(180);
  check('Esc 只关闭抽屉，不退出只读历史视图', await evaluate(`!document.getElementById('historyDrawer').open && !document.getElementById('historyBanner').hidden && document.getElementById('historyHost').firstElementChild.className === 'history-unavailable'`));
  await evaluate(`document.getElementById('historyBack').click()`);
  await sleep(220);
  check('“返回当前”恢复成果、隐藏提示条，焦点回把手', await evaluate(`document.getElementById('historyBanner').hidden && document.getElementById('historyHost').hidden && !document.getElementById('artifact').hidden && document.getElementById('dock').hidden && document.activeElement.id === 'dockLauncher' && document.getElementById('workbench').dataset.history === 'false'`));
  await screenshot('05-returned-current-640.png');

  // ── 5. 从真实选择进入旧版：只读、差异、返回后恢复指认 ──────────────
  await review('default');
  await openDock();
  await evaluate(`document.querySelector('.mode-btn[data-mode="element"]').click()`);
  await sleep(160);
  await evaluate(`document.getElementById('verdict-title').click()`);
  await sleep(240);
  const selectionBefore = await evaluate(`({
    barHidden: document.getElementById('selectionBar').hidden,
    status: document.getElementById('selectionBar').dataset.status,
    title: document.getElementById('selectionTitle').textContent,
    boxes: document.querySelectorAll('#selLayer .sel-box').length,
    activeMode: document.getElementById('dockLauncher').dataset.activeMode,
    label: document.getElementById('launcherLabel').textContent,
    dockHidden: document.getElementById('dock').hidden,
  })`);
  check('前置：在成果里选中结论标题，选区条出现且模式仍是选元素', !selectionBefore.barHidden && selectionBefore.status === 'current' && selectionBefore.title === '结论' && selectionBefore.boxes >= 1 && selectionBefore.activeMode === 'element' && selectionBefore.label === '选元素中' && selectionBefore.dockHidden, selectionBefore);
  await evaluate(`document.getElementById('viewport').scrollTop = 120`);
  await sleep(100);
  const beforeScroll = await evaluate(`document.getElementById('viewport').scrollTop`);

  await openHistoryFromDock();
  await clickHistoryRow('r1');
  const historicalState = await evaluate(`(() => {
    const host = document.getElementById('historyHost');
    const clone = host.querySelector('.artifact--historical');
    const band = document.getElementById('historyBanner').getBoundingClientRect();
    const vp = document.getElementById('viewport').getBoundingClientRect();
    const selector = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const ids = [...document.querySelectorAll('[id]')].map((element) => element.id);
    return {
      drawerOpen: document.getElementById('historyDrawer').open,
      clone: !!clone,
      offlineReadonly: clone ? clone.querySelectorAll(selector).length === 0 : false,
      disabledButtons: clone ? clone.querySelectorAll('button').length : 0,
      duplicateIds: ids.length - new Set(ids).size,
      hostText: host.textContent.replace(/\\s+/g, ' ').trim(),
      oldTitlePresent: host.textContent.includes('湖州：路短人少，预算也更从容。'),
      currentTitleKept: document.querySelector('#artifact #verdict-title').textContent.includes(${JSON.stringify(baseline.title)}),
      originalVisible: !document.getElementById('artifact').hidden,
      originalHidden: document.getElementById('artifact').hidden,
      bannerVisible: !document.getElementById('historyBanner').hidden,
      eyebrow: document.getElementById('historyBannerEyebrow').textContent,
      title: document.getElementById('historyBannerTitle').textContent,
      detail: document.getElementById('historyBannerDetail').textContent,
      activeId: document.activeElement.id,
      viewportTop: Math.round(vp.top),
      bannerBottom: Math.round(band.bottom),
      scrollTop: Math.round(document.getElementById('viewport').scrollTop),
      selectionBarHidden: document.getElementById('selectionBar').hidden,
      selectionBoxes: document.querySelectorAll('#selLayer .sel-box').length,
      dockHidden: document.getElementById('dock').hidden,
      launcherHidden: document.getElementById('dockLauncher').hidden,
      compareHidden: document.getElementById('historyCompare').hidden,
      othersHidden: document.getElementById('historyOthers').hidden,
    };
  })()`);
  check('选 09:51 修订后：抽屉收起，画布切为独立的只读旧版（不是当前 DOM）', !historicalState.drawerOpen && historicalState.clone && historicalState.originalHidden && !historicalState.originalVisible && historicalState.oldTitlePresent && historicalState.currentTitleKept, historicalState);
  check('旧版只读：没有可点控件/可跟随链接/可聚焦字段，无重复 id，原指认框收起', historicalState.offlineReadonly && historicalState.duplicateIds === 0 && historicalState.selectionBarHidden && historicalState.selectionBoxes === 0, historicalState);
  check('旧版有清晰只读提示、修订号与“返回当前”，焦点在返回按钮', historicalState.bannerVisible && historicalState.eyebrow === '历史修订 · 只读' && historicalState.title.includes('09:51') && historicalState.detail.includes('rv-demo-3b76') && !historicalState.compareHidden && historicalState.othersHidden && historicalState.activeId === 'historyBack', historicalState);
  check('旧版不占新布局条：提示条紧接在只读视口上方，工具坞与把手隐藏，从顶部开始阅读', Math.abs(historicalState.viewportTop - historicalState.bannerBottom) <= 1 && historicalState.scrollTop === 0 && historicalState.dockHidden && historicalState.launcherHidden, historicalState);
  await screenshot('06-old-revision-640.png');

  await evaluate(`document.getElementById('historyCompare').focus(); document.getElementById('historyCompare').click()`);
  await sleep(260);
  const diffState = await evaluate(`(() => {
    const drawer = document.getElementById('historyDrawer');
    const cards = [...document.querySelectorAll('#historyDiff .diff-card')];
    const r = drawer.getBoundingClientRect();
    return {
      open: drawer.open,
      activeTab: document.activeElement.id,
      focusInside: drawer.contains(document.activeElement),
      tabSelected: document.getElementById('historyTabChanges').getAttribute('aria-selected'),
      versionsHidden: document.getElementById('historyVersionsPanel').hidden,
      changesHidden: document.getElementById('historyChangesPanel').hidden,
      summary: document.querySelector('#historyDiff .diff-summary').textContent.replace(/\\s+/g, ' ').trim(),
      currentTitle: document.querySelector('#artifact #verdict-title').textContent.replace(/\\s+/g, ' ').trim(),
      labels: cards.map((card) => card.querySelector('.diff-card__label').textContent),
      oldLines: cards.map((card) => card.querySelector('.diff-line--old').textContent.replace(/\\s+/g, ' ').trim()),
      newLines: cards.map((card) => card.querySelector('.diff-line--new').textContent.replace(/\\s+/g, ' ').trim()),
      cards: cards.length,
      bodyOverflow: drawer.scrollWidth > drawer.clientWidth + 1,
      diffOverflow: document.getElementById('historyDiff').scrollWidth > document.getElementById('historyDiff').clientWidth + 1,
    };
  })()`);
  const diffTerms = {
    open: diffState.open,
    focusInside: diffState.focusInside,
    tabSelected: diffState.tabSelected === 'true',
    versionsHidden: diffState.versionsHidden,
    changesHidden: !diffState.changesHidden,
    cards: diffState.cards === 2,
    labels: diffState.labels.join('|') === '结论标题|结论说明',
    summary: diffState.summary.includes('2 处文本变化'),
    oldMatch: diffState.oldLines[0].includes('湖州：路短人少，预算也更从容。'),
    titleMatch: diffState.newLines[0].includes(diffState.currentTitle),
  };
  const diffPass = Object.values(diffTerms).every((value) => value === true);
  check('“查看变化”打开“变化”页：2 处标注文本变化，旧值 → 当前值', diffPass, diffState);
  check('差异数值来自“旧修订 vs 当前”，不是把旧版和当前混在一起；抽屉与卡片无横向溢出', diffState.newLines[1].includes(baseline.body) && diffState.oldLines[1].includes('把车程控制在两小时内') && !diffState.bodyOverflow && !diffState.diffOverflow, { newBody: diffState.newLines[1], oldBody: diffState.oldLines[1] });
  await screenshot('07-diff-640.png');

  await pressKey('Escape', 'Escape', 27);
  await sleep(200);
  check('抽屉 Esc 关闭后仍保留旧版；焦点回到仍可见的“查看变化”按钮', await evaluate(`!document.getElementById('historyDrawer').open && document.querySelector('#historyHost .artifact--historical') !== null && !document.getElementById('historyBanner').hidden && document.activeElement.id === 'historyCompare'`));
  await evaluate(`document.getElementById('historyBack').click()`);
  await sleep(300);
  const restored = await evaluate(`({
    bannerHidden: document.getElementById('historyBanner').hidden,
    hostHidden: document.getElementById('historyHost').hidden,
    artifactVisible: !document.getElementById('artifact').hidden,
    selectionBarHidden: document.getElementById('selectionBar').hidden,
    selectionTitle: document.getElementById('selectionTitle').textContent,
    boxes: document.querySelectorAll('#selLayer .sel-box').length,
    scrollTop: Math.round(document.getElementById('viewport').scrollTop),
    activeMode: document.getElementById('dockLauncher').dataset.activeMode,
    label: document.getElementById('launcherLabel').textContent,
    focusInSelectionBar: document.getElementById('selectionBar').contains(document.activeElement),
    originalTitle: document.querySelector('#artifact #verdict-title').textContent.replace(/\\s+/g, ' ').trim(),
    overflow: document.documentElement.scrollWidth > innerWidth,
  })`);
  check('“返回当前”恢复原成果、原选择与滚动位置，不改写当前内容', !restored.bannerHidden ? false : restored.hostHidden && restored.artifactVisible && !restored.selectionBarHidden && restored.selectionTitle === selectionBefore.title && restored.boxes >= 1 && restored.originalTitle === baseline.title && !restored.overflow, restored);
  check('返回后恢复原有选择模式和指认（不是丢失成浏览态）', restored.activeMode === 'element' && restored.label === '选元素中' && restored.focusInSelectionBar, restored);
  check('进入历史前滚到的位置在返回后还原（不把阅读位置跳回顶部）', beforeScroll > 0 && Math.abs(restored.scrollTop - beforeScroll) <= 2, { beforeScroll, after: restored.scrollTop });
  await screenshot('08-restored-selection-640.png');

  // ── 6. 导览入口与第二份更大差异 ───────────────────────────────────
  await review('history-old');
  check('导览“回看旧版”与真实路径落到同一只读状态', await evaluate(`!document.getElementById('historyBanner').hidden && !!document.querySelector('#historyHost .artifact--historical') && document.getElementById('historyBannerTitle').textContent.includes('09:51')`));
  await review('history-diff');
  const diffR2 = await evaluate(`({ open: document.getElementById('historyDrawer').open, selected: document.getElementById('historyTabChanges').getAttribute('aria-selected'), title: document.getElementById('historyBannerTitle').textContent, labels: [...document.querySelectorAll('#historyDiff .diff-card__label')].map((e) => e.textContent), oldFirst: document.querySelector('#historyDiff .diff-line--old').textContent.replace(/\\s+/g, ' ').trim(), summary: document.querySelector('#historyDiff .diff-summary').textContent.replace(/\\s+/g, ' ').trim() })`);
  check('导览“查看变化”展示较早的 10:18 修订，两个字段与当前不同', diffR2.open && diffR2.selected === 'true' && diffR2.title.includes('10:18') && diffR2.labels.join('|') === '页面导语|结论说明' && diffR2.summary.includes('2 处文本变化') && diffR2.oldFirst.includes('从上海出发，把两天的时间留给路程、住处和一顿不赶的晚饭。'), diffR2);
  await screenshot('09-diff-r2-640.png');
  await pressKey('Escape', 'Escape', 27);
  await sleep(180);
  check('关闭差异抽屉后，10:18 旧版仍在，查看变化可再次打开', await evaluate(`!document.getElementById('historyDrawer').open && document.getElementById('historyBannerTitle').textContent.includes('10:18') && !!document.querySelector('#historyHost .artifact--historical')`));

  await review('history-open');
  check('导览“修订列表”直接打开真实原生抽屉', await evaluate(`document.getElementById('historyDrawer').open && document.getElementById('historyDrawer').matches(':modal') && document.getElementById('historyHost').hidden`));
  await pressKey('Escape', 'Escape', 27);
  await sleep(200);
  check('从导览打开后关闭：回到干净的当前成果，不残留历史态', await evaluate(`!document.getElementById('historyDrawer').open && document.getElementById('historyBanner').hidden && !document.getElementById('artifact').hidden && document.getElementById('historyHost').hidden`));

  await review('history-missing');
  await review('default');
  check('导览“快照不完整”后回 01 会清空只读提示、恢复干净起点', await evaluate(`document.getElementById('historyBanner').hidden && document.getElementById('historyHost').hidden && !document.getElementById('artifact').hidden && document.getElementById('workbench').dataset.history === 'false'`));

  // ── 7. 另一份示例成果没有历史时不冒充旅行成果 ──────────────────────
  await openDock();
  await evaluate(`document.getElementById('artifactTrigger').click()`);
  await sleep(140);
  await evaluate(`document.querySelector('.artifact-pick[data-artifact-id="checklist"]').click()`);
  await sleep(260);
  await openDock();
  await evaluate(`document.getElementById('historyButton').focus(); document.getElementById('historyButton').click()`);
  await sleep(220);
  const checklistHistory = await evaluate(`({ open: document.getElementById('historyDrawer').open, rows: document.querySelectorAll('#historyList .history-row').length, text: document.getElementById('historyList').textContent.replace(/\\s+/g, ' ').trim(), count: document.getElementById('historyCount').textContent })`);
  check('切换成果后（检查清单）历史为空，明确说明没有快照，不误列旅行成果的历史', checklistHistory.open && checklistHistory.rows === 0 && checklistHistory.count === '暂无历史快照' && checklistHistory.text.includes('这份成果还没有已捕获的修订'), checklistHistory);
  await pressKey('Escape', 'Escape', 27);
  await sleep(200);
  await review('default');

  // ── 8. 390px 窄栏：弹出抽屉变底部 sheet，仍有相同规则 ───────────────
  await viewport(390, 844);
  await sleep(180);
  const narrowDefault = await evaluate(`(() => { const wb = document.getElementById('workbench').getBoundingClientRect(); const vp = document.getElementById('viewport').getBoundingClientRect(); return { wbW: Math.round(wb.width), vpW: Math.round(vp.width), vpH: Math.round(vp.height), overflow: document.documentElement.scrollWidth > innerWidth, railWidth: document.querySelector('.review-rail').getBoundingClientRect().width }; })()`);
  check('390×844 默认仍全宽，无横向溢出，导览收走', narrowDefault.wbW === 390 && narrowDefault.vpW === 390 && narrowDefault.vpH === 844 && !narrowDefault.overflow && narrowDefault.railWidth === 0, narrowDefault);
  await screenshot('10-default-390.png');

  await openDock();
  const narrowDock = await evaluate(`(() => { const wb = document.getElementById('workbench').getBoundingClientRect(); const dock = document.getElementById('dock').getBoundingClientRect(); const history = document.getElementById('historyButton').getBoundingClientRect(); return { dockL: Math.round(dock.left), dockR: Math.round(dock.right), wbR: Math.round(wb.right), buttonVisible: history.width > 0 && history.height > 0, buttonInside: history.left >= wb.left && history.right <= wb.right, overflow: document.documentElement.scrollWidth > innerWidth }; })()`);
  check('390 宽工具坞：修订入口仍可见并留在案台范围内', narrowDock.buttonVisible && narrowDock.buttonInside && narrowDock.dockL >= 0 && narrowDock.dockR <= narrowDock.wbR + 1 && !narrowDock.overflow, narrowDock);
  await screenshot('11-tools-390.png');

  await evaluate(`document.getElementById('historyButton').focus(); document.getElementById('historyButton').click()`);
  await sleep(260);
  const narrowDrawer = await evaluate(`(() => {
    const d = document.getElementById('historyDrawer'); const r = d.getBoundingClientRect();
    return { open: d.open, sheet: d.dataset.sheet, left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height), innerH: innerHeight, overflow: document.documentElement.scrollWidth > innerWidth, listOverflow: document.getElementById('historyList').scrollWidth > document.getElementById('historyList').clientWidth + 1, bodyOverflow: d.scrollWidth > d.clientWidth + 1 };
  })()`);
  check('390 宽修订抽屉变为底部 sheet：贴底、占满宽、高度约 80vh、无横向溢出', narrowDrawer.open && narrowDrawer.sheet === 'true' && narrowDrawer.left === 0 && narrowDrawer.right === 390 && narrowDrawer.bottom === narrowDrawer.innerH && Math.abs(narrowDrawer.height - Math.round(narrowDrawer.innerH * 0.8)) <= 2 && !narrowDrawer.overflow && !narrowDrawer.listOverflow && !narrowDrawer.bodyOverflow, narrowDrawer);
  await screenshot('12-drawer-390.png');

  await clickHistoryRow('r1');
  const narrowHistory = await evaluate(`(() => {
    const wb = document.getElementById('workbench').getBoundingClientRect();
    const banner = document.getElementById('historyBanner').getBoundingClientRect();
    const vp = document.getElementById('viewport').getBoundingClientRect();
    const back = document.getElementById('historyBack').getBoundingClientRect();
    const compare = document.getElementById('historyCompare').getBoundingClientRect();
    return { bannerTop: Math.round(banner.top), bannerBottom: Math.round(banner.bottom), bannerLeft: Math.round(banner.left), bannerRight: Math.round(banner.right), wbLeft: Math.round(wb.left), wbRight: Math.round(wb.right), vpTop: Math.round(vp.top), backRight: Math.round(back.right), backVisible: back.width > 0 && back.height > 0, compareVisible: compare.width > 0 && compare.height > 0, overflow: document.documentElement.scrollWidth > innerWidth, activeId: document.activeElement.id, host: !!document.querySelector('#historyHost .artifact--historical') };
  })()`);
  check('390 宽旧版：提示条换行但不溢出，按钮都留在案台内，只读快照可滚动阅读', narrowHistory.bannerLeft >= narrowHistory.wbLeft && narrowHistory.bannerRight <= narrowHistory.wbRight && narrowHistory.backRight <= 390 && narrowHistory.backVisible && narrowHistory.compareVisible && narrowHistory.host && !narrowHistory.overflow && Math.abs(narrowHistory.vpTop - narrowHistory.bannerBottom) <= 1 && narrowHistory.activeId === 'historyBack', narrowHistory);
  await screenshot('13-old-390.png');

  await evaluate(`document.getElementById('historyCompare').focus(); document.getElementById('historyCompare').click()`);
  await sleep(260);
  const narrowDiff = await evaluate(`(() => { const d = document.getElementById('historyDrawer'); const r = d.getBoundingClientRect(); return { open: d.open, sheet: d.dataset.sheet, left: Math.round(r.left), right: Math.round(r.right), bottom: Math.round(r.bottom), diffOverflow: document.getElementById('historyDiff').scrollWidth > document.getElementById('historyDiff').clientWidth + 1, bodyOverflow: d.scrollWidth > d.clientWidth + 1, cards: document.querySelectorAll('#historyDiff .diff-card').length }; })()`);
  check('390 宽变化页也在底部 sheet 内，2 条差异不横向溢出', narrowDiff.open && narrowDiff.sheet === 'true' && narrowDiff.left === 0 && narrowDiff.right === 390 && narrowDiff.bottom === 844 && narrowDiff.cards === 2 && !narrowDiff.bodyOverflow && !narrowDiff.diffOverflow, narrowDiff);
  await screenshot('14-diff-390.png');

  await pressKey('Escape', 'Escape', 27);
  await sleep(190);
  check('390 宽：关闭变化抽屉后仍是旧版历史态', await evaluate(`!document.getElementById('historyDrawer').open && !document.getElementById('historyBanner').hidden && !!document.querySelector('#historyHost .artifact--historical')`));
  await evaluate(`document.getElementById('historyBack').click()`);
  await sleep(260);
  check('390 宽：返回当前后恢复成果，只留原把手且焦点回把手', await evaluate(`document.getElementById('historyBanner').hidden && document.getElementById('historyHost').hidden && !document.getElementById('artifact').hidden && document.getElementById('dock').hidden && document.activeElement.id === 'dockLauncher' && document.documentElement.scrollWidth <= innerWidth`));

  // ── 9. 减少动效 & 全局异常 ─────────────────────────────────────────
  await review('default');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await openDock();
  await evaluate(`document.getElementById('historyButton').focus(); document.getElementById('historyButton').click()`);
  await sleep(180);
  const motion = await evaluate(`({ dialog: parseFloat(getComputedStyle(document.getElementById('historyDrawer')).animationDuration), banner: parseFloat(getComputedStyle(document.getElementById('historyBanner')).animationDuration) })`);
  check('减少动效偏好：抽屉与浮条不使用位移动画', motion.dialog < 0.01 && motion.banner < 0.01, motion);
  await send('Emulation.setEmulatedMedia', { features: [] });
  await pressKey('Escape', 'Escape', 27);
  await sleep(180);

  check('全程无页面脚本异常与资源错误', runtimeErrors.length === 0, runtimeErrors);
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
