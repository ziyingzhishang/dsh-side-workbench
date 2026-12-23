import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = import.meta.dirname;
const SHOTS = path.join(ROOT, 'screenshots');
const PROFILE = `/tmp/m3a-prototype-chrome-${process.pid}`;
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
  await sleep(120);
}

async function clickSelector(selector) {
  await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await sleep(80);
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
  await waitFor(`document.readyState === 'complete' && !!document.getElementById('selectionBar')`);
  await sleep(300);

  await screenshot('09-board-1440.png');
  check('板式在 1440×1000 下排布（导览 + 640 宽案台）', await evaluate(`(() => {
    const rail = document.querySelector('.review-rail').getBoundingClientRect();
    const wb = document.getElementById('workbench').getBoundingClientRect();
    return !document.querySelector('.review-rail').hidden && rail.width > 300 && wb.width > 600 && wb.right <= innerWidth && rail.right < wb.left;
  })()`));

  await viewport(640, 953);
  await waitFor(`innerWidth === 640 && document.querySelector('.review-rail').getBoundingClientRect().width === 0`);

  const geometry = await evaluate(`(() => {
    const wb = document.getElementById('workbench').getBoundingClientRect();
    const vp = document.getElementById('viewport').getBoundingClientRect();
    const visibleButtons = [...document.querySelectorAll('#workbench button')].filter((b) => {
      if (b.closest('#artifact, #artifactAlt')) return false;
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }).map((b) => b.id || b.getAttribute('aria-label') || b.textContent.trim());
    return {
      inner: [innerWidth, innerHeight],
      wb: [wb.left, wb.top, wb.width, wb.height],
      vp: [vp.left, vp.top, vp.width, vp.height],
      visibleButtons,
      dockHidden: document.getElementById('dock').hidden,
      selectionHidden: document.getElementById('selectionBar').hidden,
      noticeHidden: document.getElementById('revisionNotice').hidden,
    };
  })()`);
  check('默认态：成果占满 640×953 案台', geometry.vp[0] === geometry.wb[0] && geometry.vp[1] === geometry.wb[1] && Math.abs(geometry.vp[2] - geometry.wb[2]) <= 1 && Math.abs(geometry.vp[3] - geometry.wb[3]) <= 1, geometry.vp);
  check('默认态：常驻操作只剩一个“案台”把手', geometry.visibleButtons.length === 1 && geometry.visibleButtons[0] === 'dockLauncher', geometry.visibleButtons);
  check('默认态：工具坞、选区条、修订提示均不占有布局', geometry.dockHidden && geometry.selectionHidden && geometry.noticeHidden);
  await screenshot('01-default-640.png');

  // Hover opens the dock, moving away closes it.
  const launch = await evaluate(`(() => { const r = document.getElementById('dockLauncher').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await mouseMove(launch.x, launch.y);
  await sleep(300);
  check('鼠标悬停“案台”会展开工具坞', await evaluate(`!document.getElementById('dock').hidden && document.getElementById('dockLauncher').hidden`));
  await mouseMove(320, 500);
  await sleep(850);
  check('鼠标离开工具坞后自动收起（未固定时）', await evaluate(`document.getElementById('dock').hidden && !document.getElementById('dockLauncher').hidden`));

  // Keyboard open and roving toolbar.
  await evaluate(`document.getElementById('dockLauncher').focus(); document.getElementById('dockLauncher').click()`);
  await sleep(150);
  check('打开工具坞后焦点落在当前模式', await evaluate(`document.activeElement && document.activeElement.dataset.mode === 'browse'`));
  await pressKey('ArrowRight', 'ArrowRight', 39);
  await sleep(80);
  check('工具坞支持左右方向键切换按钮', await evaluate(`document.activeElement && document.activeElement.dataset.mode === 'element'`));
  await pressKey('Escape', 'Escape', 27);
  await sleep(100);
  check('Escape 关闭工具坞并把焦点还给把手', await evaluate(`document.getElementById('dock').hidden && document.activeElement.id === 'dockLauncher'`));

  // Tools screenshot.
  await review('tools');
  await screenshot('02-tools-640.png');
  check('工具坞状态展示当前成果、三种模式与更多菜单', await evaluate(`(() => {
    const names = [...document.querySelectorAll('#dock .mode-btn')].map((b) => b.textContent.trim());
    return !document.getElementById('dock').hidden && names.join('|') === '浏览|选元素|选文字' && !!document.getElementById('artifactTrigger');
  })()`));

  // Browse-first: the artifact's own controls work without changing modes.
  await review('default');
  await clickSelector('.filter-chip[data-filter="near"]');
  check('默认浏览时，成果自己的按钮可以直接操作', await evaluate(`[...document.querySelectorAll('.city-card')].filter((c) => !c.hidden).length === 3 && document.getElementById('filter-count').textContent === '3 个方案'`));
  await review('default');

  await clickSelector('.city-save[aria-label="收藏湖州方案"]');
  check('成果自身的收藏按钮无需进入选元素模式', await evaluate(`document.querySelector('.city-save[aria-label="收藏湖州方案"]').getAttribute('aria-pressed') === 'true' && document.querySelector('.city-save[aria-label="收藏湖州方案"] span').textContent === '已收藏'`));
  await clickSelector('.city-save[aria-label="收藏湖州方案"]');
  check('再次点击可取消收藏', await evaluate(`document.querySelector('.city-save[aria-label="收藏湖州方案"]').getAttribute('aria-pressed') === 'false' && document.querySelector('.city-save[aria-label="收藏湖州方案"] span').textContent === '收藏'`));

  // The dock's artifact menu is live: switch to another artifact, then remove one.
  await clickSelector('#dockLauncher');
  await clickSelector('#artifactTrigger');
  check('成果选择器由工具坞按需展开', await evaluate(`!document.getElementById('artifactMenu').hidden && document.querySelectorAll('#artifactRows .artifact-row').length === 2`));
  await clickSelector('.artifact-pick[data-artifact-id="checklist"]');
  await sleep(160);
  check('可切换到另一份成果并收起工具坞', await evaluate(`!document.getElementById('artifactAlt').hidden && document.getElementById('artifact').hidden && document.getElementById('dock').hidden && document.getElementById('viewport').scrollTop === 0`));
  await clickSelector('#dockLauncher');
  await clickSelector('#artifactTrigger');
  await clickSelector('.artifact-pick[data-artifact-id="trip"]');
  await sleep(160);
  check('可切回原成果', await evaluate(`!document.getElementById('artifact').hidden && document.getElementById('artifactAlt').hidden`));
  await clickSelector('#dockLauncher');
  await clickSelector('#artifactTrigger');
  await clickSelector('.artifact-remove[data-remove-artifact="checklist"]');
  await sleep(120);
  check('移除一份成果后仍保留当前可读成果', await evaluate(`document.querySelectorAll('#artifactRows .artifact-row').length === 1 && document.querySelector('.artifact-remove').disabled && !document.getElementById('artifact').hidden`));
  await review('default');
  check('切换导览状态会把示例数据恢复到干净起点', await evaluate(`document.querySelectorAll('#artifactRows .artifact-row').length === 2 && !document.querySelector('.artifact-remove').disabled && document.querySelector('.filter-chip[data-filter="all"]').getAttribute('aria-pressed') === 'true'`));

  // Arm element -> select -> context bar -> insert -> dismiss.
  await review('arm');
  await screenshot('03-arm-640.png');
  check('选元素状态：工具坞保持可见且激活“选元素”', await evaluate(`!document.getElementById('dock').hidden && document.querySelector('.mode-btn[data-mode="element"]').getAttribute('aria-pressed') === 'true'`));
  await clickSelector('#verdict-title');
  await sleep(220);
  const selected = await evaluate(`(() => {
    const wb = document.getElementById('workbench').getBoundingClientRect();
    const vp = document.getElementById('viewport').getBoundingClientRect();
    const bar = document.getElementById('selectionBar').getBoundingClientRect();
    const target = document.getElementById('verdict-title').getBoundingClientRect();
    return {
      barVisible: !document.getElementById('selectionBar').hidden,
      status: document.getElementById('selectionBar').dataset.status,
      title: document.getElementById('selectionTitle').textContent,
      tag: document.getElementById('selectionTag').textContent,
      mode: document.querySelector('.mode-btn[aria-pressed="true"]').dataset.mode,
      dockHidden: document.getElementById('dock').hidden,
      overlayBoxes: document.querySelectorAll('#selLayer .sel-box').length,
      fillsWorkbench: Math.abs(vp.width - wb.width) <= 1 && Math.abs(vp.height - wb.height) <= 1,
      barOverlapsTarget: !(bar.right < target.left || bar.left > target.right || bar.bottom < target.top || bar.top > target.bottom),
      visibleSelectionSummaries: document.querySelectorAll('#workbench [id="selectionBar"]:not([hidden])').length,
      focusInsideBar: document.getElementById('selectionBar').contains(document.activeElement),
    };
  })()`);
  check('点选后：选区条才出现且只保留一份', selected.barVisible && selected.visibleSelectionSummaries === 1 && selected.title === '结论' && selected.tag === 'h2', { title: selected.title, tag: selected.tag });
  check('点选后留在选元素模式并收起工具坞', selected.mode === 'element' && selected.dockHidden);
  const elementHandle = await evaluate(`({ visible: !document.getElementById('dockLauncher').hidden, label: document.getElementById('launcherLabel').textContent, activeMode: document.getElementById('dockLauncher').dataset.activeMode, aria: document.getElementById('dockLauncher').getAttribute('aria-label') })`);
  check('工具坞收起后，把手明确标出仍在选元素模式', elementHandle.visible && elementHandle.label === '选元素中' && elementHandle.activeMode === 'element' && elementHandle.aria.includes('仍在选元素模式'), elementHandle);
  check('选区条不改变成果尺寸，也不遮住所选标题', selected.fillsWorkbench && !selected.barOverlapsTarget && selected.overlayBoxes === 1);
  await screenshot('04-selected-640.png');

  // The bar is an overlay, but the end of the artifact must still be scrollable clear of it.
  await evaluate(`document.getElementById('viewport').scrollTop = document.getElementById('viewport').scrollHeight`);
  await sleep(160);
  const clearance = await evaluate(`(() => {
    const foot = document.querySelector('.trip-footnote').getBoundingClientRect().bottom;
    const bar = document.getElementById('selectionBar').getBoundingClientRect().top;
    return { footBottom: Math.round(foot), barTop: Math.round(bar), clear: foot <= bar - 8 };
  })()`);
  check('选区条出现后，成果末尾仍可滚动到条上方而不被永久遮住', clearance.clear, clearance);
  await evaluate(`document.getElementById('viewport').scrollTop = 0`);
  await sleep(120);

  await clickSelector('#selectionDetailsToggle');
  check('“定位/摘录”与不发送提示默认收起、按需展开', await evaluate(`!document.getElementById('selectionDetails').hidden && document.getElementById('selectionFootnote').textContent.includes('不会自动发送')`));
  await evaluate(`document.getElementById('viewport').scrollTop = document.getElementById('viewport').scrollHeight`);
  await sleep(160);
  const detailsClearance = await evaluate(`(() => {
    const foot = document.querySelector('.trip-footnote').getBoundingClientRect().bottom;
    const bar = document.getElementById('selectionBar').getBoundingClientRect().top;
    return { footBottom: Math.round(foot), barTop: Math.round(bar), clear: foot <= bar - 8 };
  })()`);
  check('展开详情后，选区条变高仍会补足底部留白', detailsClearance.clear, detailsClearance);
  await evaluate(`document.getElementById('viewport').scrollTop = 0`);
  await sleep(120);
  await clickSelector('#selectionPrimary');
  await sleep(150);
  check('带入后：主按钮变为成功确认，未声称自动发送', await evaluate(`document.getElementById('selectionBar').dataset.status === 'inserted' && document.getElementById('selectionPrimary').hidden && !document.getElementById('insertedConfirm').hidden && document.getElementById('insertedConfirm').textContent.includes('未发送')`));
  await screenshot('05-inserted-640.png');
  await clickSelector('#selectionDismiss');
  check('关闭确认后选区与覆盖层一起收起', await evaluate(`document.getElementById('selectionBar').hidden && document.querySelectorAll('#selLayer .sel-box').length === 0 && document.querySelector('.mode-btn[aria-pressed="true"]').dataset.mode === 'element'`));

  // Persistent selection mode: repeat picks replace the single current target.
  await clickSelector('.city-name[data-cite-label="湖州方案"]');
  await sleep(160);
  check('保持选元素模式，可直接再点选另一个元素', await evaluate(`document.getElementById('selectionTitle').textContent === '湖州方案' && document.querySelector('.mode-btn[aria-pressed="true"]').dataset.mode === 'element' && document.getElementById('dock').hidden`));
  await clickSelector('.city-name[data-cite-label="苏州方案"]');
  await sleep(160);
  const replaced = await evaluate(`({ title: document.getElementById('selectionTitle').textContent, boxes: document.querySelectorAll('#selLayer .sel-box').length, summaries: document.querySelectorAll('#workbench [id="selectionBar"]:not([hidden])').length, mode: document.querySelector('.mode-btn[aria-pressed="true"]').dataset.mode, dockHidden: document.getElementById('dock').hidden })`);
  check('连续再选会替换当前唯一指认', replaced.title === '苏州方案' && replaced.boxes === 1 && replaced.summaries === 1 && replaced.mode === 'element' && replaced.dockHidden, replaced);

  await pressKey('Escape', 'Escape', 27);
  await sleep(120);
  const escapedMode = await evaluate(`({ mode: document.querySelector('.mode-btn[aria-pressed="true"]').dataset.mode, barVisible: !document.getElementById('selectionBar').hidden, title: document.getElementById('selectionTitle').textContent, boxes: document.querySelectorAll('#selLayer .sel-box').length, launcherLabel: document.getElementById('launcherLabel').textContent, activeMode: document.getElementById('dockLauncher').dataset.activeMode })`);
  check('Esc 先退出选择模式并保留当前指认', escapedMode.mode === 'browse' && escapedMode.barVisible && escapedMode.title === '苏州方案' && escapedMode.boxes === 1 && escapedMode.launcherLabel === '案台' && escapedMode.activeMode === 'browse', escapedMode);
  await pressKey('Escape', 'Escape', 27);
  await sleep(120);
  check('再按 Esc 才取消指认', await evaluate(`document.getElementById('selectionBar').hidden && document.querySelectorAll('#selLayer .sel-box').length === 0`));

  // Text mode with real mouse drag.
  await review('default');
  await clickSelector('#dockLauncher');
  await clickSelector('.mode-btn[data-mode="text"]');
  const textRect = await evaluate(`(() => { const r = document.querySelector('.verdict-body').getBoundingClientRect(); return { x1: r.left + 4, x2: Math.min(r.right - 6, r.left + 230), y: r.top + 15 }; })()`);
  await mouseMove(textRect.x1, textRect.y);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: textRect.x1, y: textRect.y, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: textRect.x2, y: textRect.y, button: 'left', buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: textRect.x2, y: textRect.y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(350);
  const textSelected = await evaluate(`({ visible: !document.getElementById('selectionBar').hidden, tag: document.getElementById('selectionTag').textContent, title: document.getElementById('selectionTitle').textContent, boxes: document.querySelectorAll('#selLayer .sel-box').length, status: document.getElementById('selectionBar').dataset.status, mode: document.querySelector('.mode-btn[aria-pressed="true"]').dataset.mode, dockHidden: document.getElementById('dock').hidden, launcherLabel: document.getElementById('launcherLabel').textContent, activeMode: document.getElementById('dockLauncher').dataset.activeMode })`);
  check('文字拖选后出现同一份选区条，并画多段文字高亮', textSelected.visible && textSelected.tag === '文字' && textSelected.title === '文本选区' && textSelected.boxes >= 1, textSelected);
  check('文字拖选后留在选文字模式、收起工具坞并标在把手上', textSelected.mode === 'text' && textSelected.dockHidden && textSelected.launcherLabel === '选文字中' && textSelected.activeMode === 'text');

  // Recovery / stale / revision edge states.
  await review('recovered');
  check('恢复指认不伪造页内高亮，但仍可带入', await evaluate(`document.getElementById('selectionBar').dataset.status === 'recovered' && document.querySelectorAll('#selLayer .sel-box').length === 0 && !document.getElementById('selectionPrimary').hidden`));
  await screenshot('06-recovered-640.png');

  await review('revision');
  const revised = await evaluate(`(() => {
    const vp = document.getElementById('viewport').getBoundingClientRect();
    const notice = document.getElementById('revisionNotice').getBoundingClientRect();
    return {
      noticeVisible: !document.getElementById('revisionNotice').hidden,
      barVisible: !document.getElementById('selectionBar').hidden,
      noticeOverlays: notice.top >= vp.top && notice.bottom <= vp.bottom,
      viewportFillHeight: Math.round(vp.height),
    };
  })()`);
  check('新修订提示浮在内容上，不推开成果也不拿走选区', revised.noticeVisible && revised.barVisible && revised.noticeOverlays, revised);
  await screenshot('07-revision-640.png');

  // Updating invalidates the old target instead of quoting a stale anchor.
  await clickSelector('#updateNow');
  await sleep(220);
  const stale = await evaluate(`({ status: document.getElementById('selectionBar').dataset.status, text: document.getElementById('selectionExcerpt').textContent, boxes: document.querySelectorAll('#selLayer .sel-box').length, primary: document.getElementById('selectionPrimaryLabel').textContent, primaryAction: document.getElementById('selectionPrimary').dataset.action })`);
  check('更新后旧指认失效：不高亮、不提供“带入”', stale.status === 'stale' && stale.boxes === 0 && stale.primary === '重新选取' && stale.primaryAction === 'rearm', stale);
  await screenshot('08-stale-640.png');
  await clickSelector('#selectionPrimary');
  await sleep(150);
  check('失效后“重新选取”回到选元素状态', await evaluate(`!document.getElementById('dock').hidden && document.querySelector('.mode-btn[data-mode="element"]').getAttribute('aria-pressed') === 'true' && document.getElementById('selectionBar').hidden`));

  // Connection failure is an on-demand alert, not a persistent status strip.
  await review('error');
  const failed = await evaluate(`(() => {
    const err = document.getElementById('connectionError').getBoundingClientRect();
    const launch = document.getElementById('dockLauncher').getBoundingClientRect();
    const wb = document.getElementById('workbench').getBoundingClientRect();
    return {
      errorVisible: !document.getElementById('connectionError').hidden,
      barHidden: document.getElementById('selectionBar').hidden,
      selectionState: document.body.dataset.review,
      errorText: document.getElementById('connectionError').textContent.replace(/\s+/g, ' ').trim(),
      clearOfLauncher: err.right <= launch.left - 4 && err.left >= wb.left + 8 && err.top >= wb.top + 8,
    };
  })()`);
  check('连接失败只在异常时浮出，不占布局', failed.errorVisible && failed.barHidden && failed.selectionState === 'error' && failed.errorText.includes('重新连接'), failed);
  check('连接失败提示不盖住“案台”把手', failed.clearOfLauncher);
  await screenshot('12-error-640.png');
  await clickSelector('#errorRetry');
  await sleep(200);
  check('重新连接后错误提示收起', await evaluate(`document.getElementById('connectionError').hidden && document.getElementById('toast').textContent.includes('已重新连接')`));

  // Narrow layout at 390 px: default plus open dock.
  await review('default');
  await viewport(390, 844);
  await sleep(200);
  check('390 宽默认态：成果仍占满且无横向溢出', await evaluate(`(() => { const wb = document.getElementById('workbench').getBoundingClientRect(); const vp = document.getElementById('viewport').getBoundingClientRect(); return document.documentElement.scrollWidth <= innerWidth && wb.width === innerWidth && Math.abs(vp.width - wb.width) <= 1 && Math.abs(vp.height - wb.height) <= 1; })()`));
  await screenshot('10-default-390.png');
  await clickSelector('#dockLauncher');
  check('390 宽工具坞不溢出案台', await evaluate(`(() => { const d = document.getElementById('dock').getBoundingClientRect(); const wb = document.getElementById('workbench').getBoundingClientRect(); return d.left >= wb.left && d.right <= wb.right && document.documentElement.scrollWidth <= innerWidth; })()`));
  await screenshot('11-tools-390.png');

  // The same persistent-mode rule at narrow width: handle names the mode and stays inside the canvas.
  await review('selected');
  await sleep(120);
  const narrowActive = await evaluate(`(() => { const b = document.getElementById('dockLauncher').getBoundingClientRect(); const wb = document.getElementById('workbench').getBoundingClientRect(); return { label: document.getElementById('launcherLabel').textContent, activeMode: document.getElementById('dockLauncher').dataset.activeMode, left: Math.round(b.left), right: Math.round(b.right), workbenchRight: Math.round(wb.right), overflow: document.documentElement.scrollWidth > innerWidth, mode: document.querySelector('.mode-btn[aria-pressed="true"]').dataset.mode, dockHidden: document.getElementById('dock').hidden }; })()`);
  check('390 宽选后同样保持模式：把手标注模式且不出界', narrowActive.label === '选元素中' && narrowActive.activeMode === 'element' && narrowActive.mode === 'element' && narrowActive.dockHidden && narrowActive.left >= 0 && narrowActive.right <= narrowActive.workbenchRight && !narrowActive.overflow, narrowActive);

  // Reduced motion.
  await viewport(640, 953);
  await review('selected');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await sleep(80);
  check('减少动效偏好会关闭浮层过渡', await evaluate(`getComputedStyle(document.getElementById('selectionBar')).animationDuration.endsWith('0.001ms') || parseFloat(getComputedStyle(document.getElementById('selectionBar')).animationDuration) < 0.01`));
  await send('Emulation.setEmulatedMedia', { features: [] });

  check('运行中无页面脚本异常', runtimeErrors.length === 0, runtimeErrors);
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
