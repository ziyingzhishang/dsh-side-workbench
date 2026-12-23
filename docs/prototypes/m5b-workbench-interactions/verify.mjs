import { spawn } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/* M5b 仅案台单窗原型验收。真实 Chrome、真实鼠标/键盘事件、逐条断言并保存截图。 */

const ROOT = import.meta.dirname;
const SHOTS = path.join(ROOT, 'screenshots');
const PROFILE = `/tmp/m5b-prototype-chrome-${process.pid}`;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PAGE_URL = pathToFileURL(path.join(ROOT, 'index.html')).href;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

await rm(SHOTS, { recursive: true, force: true });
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
const runtimeErrors = [];
const checks = [];

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = nextId += 1;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) {
    throw new Error('Page evaluation failed: ' + (result.exceptionDetails.exception?.description || result.exceptionDetails.text));
  }
  return result.result.value;
}

async function waitFor(expression, timeout = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await evaluate(expression)) return true;
    await sleep(60);
  }
  throw new Error('Timed out waiting for: ' + expression);
}

function check(name, pass, detail) {
  checks.push({ name, pass: Boolean(pass), detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : '  ' + JSON.stringify(detail)}`);
  if (!pass) process.exitCode = 1;
}

async function screenshot(name, { clip = null, beyond = false, delay = 260 } = {}) {
  // Park the pointer on the page background so viewport changes do not leave
  // a stale hover outline or "可批注" hint in a documentation screenshot.
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1, button: 'none', buttons: 0 });
  await sleep(delay);
  const params = { format: 'png', fromSurface: true };
  if (clip) {
    params.clip = {
      x: clip.x ?? clip.left,
      y: clip.y ?? clip.top,
      width: clip.width,
      height: clip.height,
      scale: 1,
    };
  }
  if (beyond) params.captureBeyondViewport = true;
  const result = await send('Page.captureScreenshot', params);
  await writeFile(path.join(SHOTS, name), Buffer.from(result.data, 'base64'));
}

async function viewport(width, height) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(220);
}

async function mouseClick(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(180);
}

async function clickDom(selector, pause = 160) {
  const found = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`);
  if (!found) throw new Error('clickDom: missing ' + selector);
  await sleep(pause);
}

async function realClick(selector, fx = 0.5, fy = 0.5) {
  const point = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width * ${fx}, y: r.top + r.height * ${fy} };
  })()`);
  if (!point) throw new Error('realClick: missing ' + selector);
  await mouseClick(point.x, point.y);
}

async function pressKey(key, { ctrl = false, meta = false } = {}) {
  const table = {
    Enter: { code: 'Enter', vk: 13, text: '\r' },
    Escape: { code: 'Escape', vk: 27 },
    Tab: { code: 'Tab', vk: 9 },
  };
  const info = table[key] || { code: key, vk: 0 };
  const modifiers = (ctrl ? 2 : 0) | (meta ? 4 : 0);
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown', key, code: info.code, windowsVirtualKeyCode: info.vk, nativeVirtualKeyCode: info.vk, modifiers,
    ...(info.text && modifiers === 0 ? { text: info.text, unmodifiedText: info.text } : {}),
  });
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp', key, code: info.code, windowsVirtualKeyCode: info.vk, nativeVirtualKeyCode: info.vk, modifiers,
  });
  await sleep(150);
}

async function setTextarea(selector, value) {
  const found = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!found) throw new Error('setTextarea: missing ' + selector);
  await sleep(90);
}

/* ── 页面只读快照 ─────────────────────────────────────────── */

const LAYOUT_EXPR = `(() => {
  const norm = (text) => String(text ?? '').replace(/\\s+/g, ' ').trim();
  const rr = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) };
  };
  const byId = (id) => document.getElementById(id);
  const visible = (el) => Boolean(el) && !el.hidden && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0;
  const stage = document.querySelector('.stage');
  const body = document.querySelector('.review-body');
  const docScroll = byId('docScroll');
  return {
    inner: [innerWidth, innerHeight],
    scrollW: document.documentElement.scrollWidth,
    scrollH: document.documentElement.scrollHeight,
    overflowX: document.documentElement.scrollWidth > innerWidth + 1,
    overflowY: document.documentElement.scrollHeight > innerHeight + 1,
    bodyScene: document.body.dataset.scene,
    guideVisible: visible(document.querySelector('.guide')),
    guide: rr(document.querySelector('.guide')),
    stage: rr(stage),
    stageColumns: getComputedStyle(stage).gridTemplateColumns,
    windowCount: document.querySelectorAll('.window').length,
    review: rr(byId('reviewWindow')),
    docScroll: rr(docScroll),
    docContent: rr(byId('docContent')),
    notesRail: rr(document.querySelector('.notes-rail')),
    reviewBodyColumns: getComputedStyle(body).gridTemplateColumns,
    docScrollPosition: getComputedStyle(docScroll).position,
    railMaxHeight: getComputedStyle(document.querySelector('.notes-rail')).maxHeight,
    pageScrollTop: Math.round(document.scrollingElement.scrollTop),
    docScrollTop: Math.round(docScroll.scrollTop),
    activeElement: document.activeElement?.id || document.activeElement?.tagName || null,
    mainLandmarks: document.querySelectorAll('main').length,
    namedAsides: [...document.querySelectorAll('aside')].filter((el) => el.hasAttribute('aria-label')).length,
    appWindowTitle: norm(document.querySelector('.review-window .chrome__title')?.textContent),
    noMainWindowDom: {
      chat: Boolean(document.querySelector('#chatWindow, .chat-window')),
      batch: Boolean(document.querySelector('#batchHost, .batch-dock, .batch-card, #submitBatch, [data-action="submit-batch"], [data-action="exclude-note"], [data-action="include-note"]')),
      windowCount: document.querySelectorAll('.window').length,
    },
  };
})()`;

const STATE_EXPR = `(() => {
  const norm = (text) => String(text ?? '').replace(/\\s+/g, ' ').trim();
  const rr = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) };
  };
  const byId = (id) => document.getElementById(id);
  const list = byId('notesList');
  const active = document.activeElement;
  const activeCard = active?.closest?.('.note-card') || null;
  const activeAction = active?.closest?.('[data-action]') || null;
  const activePin = active?.classList?.contains('pin') ? active : null;
  const composerEl = byId('composer');
  const composerVisible = Boolean(composerEl) && !composerEl.hidden && getComputedStyle(composerEl).display !== 'none';
  const composerText = byId('composerText');
  const editorEl = byId('noteEditText');
  const cards = [...document.querySelectorAll('.note-card')].map((card) => ({
    id: card.dataset.noteId,
    number: norm(card.querySelector('.note-number')?.textContent),
    label: norm(card.querySelector('.note-card__anchor')?.textContent),
    status: card.dataset.status,
    statusText: norm(card.querySelector('.status-pill')?.textContent),
    comment: card.querySelector('.note-card__comment') ? norm(card.querySelector('.note-card__comment').textContent) : null,
    reply: card.querySelector('.note-card__reply') ? norm(card.querySelector('.note-card__reply').textContent) : null,
    actions: [...card.querySelectorAll('[data-action]')].map((el) => el.dataset.action),
    selected: card.classList.contains('is-selected'),
    editing: card.classList.contains('is-editing'),
    ariaCurrent: card.getAttribute('aria-current'),
    box: rr(card),
  }));
  const pins = [...document.querySelectorAll('.pin')].map((pin) => ({
    id: pin.dataset.noteId,
    number: norm(pin.textContent),
    target: pin.dataset.targetId,
    status: pin.dataset.status,
    stackIndex: pin.dataset.stackIndex ?? null,
    selected: pin.getAttribute('aria-pressed') === 'true',
    box: rr(pin),
    hidden: pin.hidden,
  }));
  const selectedCard = document.querySelector('.note-card.is-selected');
  const editingCard = document.querySelector('.note-card.is-editing');
  return {
    bodyScene: document.body.dataset.scene,
    pressedScenes: [...document.querySelectorAll('[data-scene-btn]')].filter((el) => el.getAttribute('aria-pressed') === 'true').map((el) => el.dataset.sceneBtn),
    total: norm(byId('railTotal')?.textContent),
    summary: [...(byId('railSummary')?.children || [])].map((el) => norm(el.textContent)),
    emptyState: Boolean(document.querySelector('.rail-empty')),
    emptyStateText: norm(document.querySelector('.rail-empty')?.textContent),
    cards,
    pins,
    selectedCardId: selectedCard?.dataset.noteId || null,
    editingCardId: editingCard?.dataset.noteId || null,
    targeted: [...document.querySelectorAll('.mark-target.is-targeted')].map((el) => el.dataset.markTarget),
    composer: composerVisible ? {
      visible: true,
      title: norm(composerEl.querySelector('.inline-composer__title')?.textContent),
      value: composerText?.value ?? '',
      error: norm(composerEl.querySelector('.inline-composer__error')?.textContent),
      errorRole: composerEl.querySelector('.inline-composer__error')?.getAttribute('role') || null,
      ariaInvalid: composerText?.getAttribute('aria-invalid') || null,
      describedBy: composerText?.getAttribute('aria-describedby') || '',
      focused: active?.id === 'composerText',
      placement: composerEl.dataset.placement || null,
      box: rr(composerEl),
      textBox: rr(composerText),
    } : { visible: false },
    editor: editorEl ? {
      visible: true,
      cardId: editorEl.closest('.note-card')?.dataset.noteId || null,
      inRail: Boolean(editorEl.closest('.notes-rail')),
      value: editorEl.value,
      error: norm(editorEl.closest('.note-card')?.querySelector('.note-edit__error')?.textContent),
      errorRole: editorEl.closest('.note-card')?.querySelector('.note-edit__error')?.getAttribute('role') || null,
      ariaInvalid: editorEl.getAttribute('aria-invalid') || null,
      describedBy: editorEl.getAttribute('aria-describedby') || '',
      labelled: Boolean(editorEl.labels?.length),
      focused: active?.id === 'noteEditText',
      box: rr(editorEl),
      cardBox: rr(editorEl.closest('.note-card')),
    } : { visible: false },
    focus: {
      tag: active?.tagName || null,
      id: active?.id || null,
      action: activeAction?.dataset.action || null,
      activeActionNoteId: activeCard?.dataset.noteId || null,
      activeCardId: activeCard?.dataset.noteId || null,
      isCard: Boolean(activeCard) && active === activeCard,
      activePinId: activePin?.dataset.noteId || null,
      targetId: active?.getAttribute?.('data-mark-target') || null,
    },
    list: {
      box: rr(list),
      scrollTop: Math.round(list.scrollTop),
      scrollHeight: list.scrollHeight,
      clientHeight: list.clientHeight,
    },
    docScroll: rr(byId('docScroll')),
    docScrollTop: Math.round(byId('docScroll').scrollTop),
    pageScrollTop: Math.round(document.scrollingElement.scrollTop),
    targetRects: Object.fromEntries([...document.querySelectorAll('[data-mark-target]')].map((el) => [el.dataset.markTarget, rr(el)])),
    docContent: { box: rr(byId('docContent')), scrollHeight: byId('docContent').scrollHeight },
    live: norm(byId('liveRegion')?.textContent),
    activeElement: active?.id || active?.tagName || null,
  };
})()`;

async function readLayout() { return evaluate(LAYOUT_EXPR); }
async function readState() { return evaluate(STATE_EXPR); }

async function a11ySnapshot() {
  return evaluate(`(() => {
    const norm = (text) => String(text ?? '').replace(/\\s+/g, ' ').trim();
    const buttons = [...document.querySelectorAll('button')].filter((b) => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(b).visibility !== 'hidden';
    });
    const unnamedButtons = buttons.filter((b) => !norm(b.innerText || b.getAttribute('aria-label') || b.getAttribute('title'))).length;
    const fields = [...document.querySelectorAll('textarea, input')];
    const unnamedFields = fields.filter((f) => !(f.labels?.length || f.getAttribute('aria-label') || f.getAttribute('aria-labelledby'))).length;
    const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
    const duplicateIds = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
    const live = document.getElementById('liveRegion');
    const heroHeading = document.querySelector('h1.hero-title');
    const heroButton = heroHeading?.querySelector('[data-mark-target="headline"]');
    return {
      lang: document.documentElement.lang,
      unnamedButtons,
      unnamedFields,
      fieldCount: fields.length,
      duplicateIds,
      live: live?.getAttribute('aria-live') === 'polite' && live?.getAttribute('aria-atomic') === 'true',
      main: document.querySelectorAll('main').length,
      namedAsides: [...document.querySelectorAll('aside')].filter((el) => el.hasAttribute('aria-label')).length,
      skipLink: norm(document.querySelector('.skip-link')?.textContent),
      skipHref: document.querySelector('.skip-link')?.getAttribute('href'),
      markCount: document.querySelectorAll('[data-mark-target]').length,
      markInTabOrder: [...document.querySelectorAll('[data-mark-target]')].filter((el) => el.tabIndex >= 0).length,
      heroHeadingTag: heroHeading?.tagName || null,
      heroHeadingRole: heroHeading?.getAttribute('role') || null,
      heroHeadingText: norm(heroHeading?.innerText),
      heroButtonTag: heroButton?.tagName || null,
      heroButtonName: norm(heroButton?.getAttribute('aria-label') || ''),
    };
  })()`);
}

function within(inner, outer, margin = 0) {
  if (!inner || !outer) return false;
  return inner.left >= outer.left + margin
    && inner.top >= outer.top + margin
    && inner.right <= outer.right - margin
    && inner.bottom <= outer.bottom - margin;
}

function overlaps(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function idsForTarget(state, target) {
  return state.cards.filter((card) => card.label === target).map((card) => card.id);
}

function noteByNumber(state, number) {
  return state.cards.find((card) => card.number === String(number));
}

function pinByNoteId(state, id) {
  return state.pins.find((pin) => pin.id === id);
}

async function main() {
  const endpoint = await waitForDevtools();
  const targets = await (await fetch(`http://${endpoint.host}/json/list`)).json();
  const target = targets.find((item) => item.type === 'page');
  if (!target) throw new Error('No page target');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });

  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const item = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) item.reject(new Error(JSON.stringify(message.error)));
      else item.resolve(message.result);
      return;
    }
    if (message.method === 'Runtime.exceptionThrown') {
      runtimeErrors.push(message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text || 'exception');
    } else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      runtimeErrors.push(message.params.args?.map((arg) => arg.value || arg.description || '').join(' ') || 'console.error');
    } else if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
      runtimeErrors.push(message.params.entry.text || 'log error');
    } else if (message.method === 'Network.loadingFailed' && !message.params.canceled) {
      runtimeErrors.push('Request failed: ' + (message.params.errorText || 'unknown'));
    }
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Network.enable');
  await viewport(1440, 1000);
  await send('Page.navigate', { url: PAGE_URL });
  await waitFor(`document.readyState === 'complete' && document.querySelectorAll('.note-card').length === 4`, 8000);
  await evaluate(`document.fonts.ready.then(() => true)`);
  await sleep(300);

  /* ── 1. 基线：只案台一窗、4 条草稿、4 个编号 ───────── */
  let layout = await readLayout();
  let state = await readState();
  check('初始为「连续标记」导览：4 条待发送草稿，编号 1–4、4 个编号页签，卡与编号一一对应',
    state.bodyScene === 'annotate' && state.pressedScenes.join(',') === 'annotate'
      && state.cards.length === 4 && state.pins.length === 4
      && state.cards.every((card) => card.status === 'draft' && card.statusText === '待发送')
      && state.cards.map((card) => card.number).join(',') === '1,2,3,4'
      && state.cards.every((card, index) => state.pins.some((pin) => pin.id === card.id && pin.number === card.number && pin.target === ['headline', 'lead', 'cta', 'metric'][index]))
      && state.cards.map((card) => card.label).join(',') === '首屏主标题,首屏导语,主行动按钮,数据指标',
    { scene: state.bodyScene, labels: state.cards.map((card) => card.label), numbers: state.cards.map((card) => card.number) });

  check('仅案台单窗：页面只有 reviewWindow 一个窗；不存在主窗会话、批次编辑器、提交或排除相关 DOM',
    layout.noMainWindowDom.windowCount === 1 && layout.windowCount === 1
      && !layout.noMainWindowDom.chat && !layout.noMainWindowDom.batch
      && layout.appWindowTitle.includes('案台'),
    layout.noMainWindowDom);

  check('1440×1000：导览与案台并排；案台内「成果 + 批注栏」两列；页面无横向或纵向溢出',
    layout.guideVisible && layout.guide && layout.review
      && layout.guide.right <= layout.review.left && layout.review.right <= 1416
      && layout.review.height > 900 && layout.docScroll.width > 700 && layout.notesRail.width === 326
      && Math.abs(layout.docScroll.height - layout.notesRail.height) <= 1
      && !layout.overflowX && !layout.overflowY
      && layout.reviewBodyColumns.split(' ').length === 2,
    { guide: layout.guide, review: layout.review, doc: layout.docScroll, rail: layout.notesRail, columns: layout.reviewBodyColumns });

  check('批注栏汇总与总数：显示「4 条」「待发送 4」，没有空态提示',
    state.total === '4 条' && state.summary.join('|') === '待发送 4' && !state.emptyState,
    { total: state.total, summary: state.summary });

  const pinPairs = [];
  for (let i = 0; i < state.pins.length; i += 1) {
    for (let j = i + 1; j < state.pins.length; j += 1) pinPairs.push([state.pins[i], state.pins[j]]);
  }
  check('初始 4 个编号都在成果阅读区内可见、互不重叠',
    state.pins.every((pin) => !pin.hidden && pin.box && pin.box.width > 20
      && within(pin.box, layout.docScroll, 2) && pin.box.bottom <= layout.docScroll.bottom)
      && pinPairs.every(([a, b]) => !overlaps(a.box, b.box)),
    { boxes: state.pins.map((pin) => ({ n: pin.number, box: pin.box })) });

  const a11y0 = await a11ySnapshot();
  check('静态无障碍底座：按钮与字段都有可访问名称、无重复 ID、live region、跳转链接和有说明的 aside 齐全',
    a11y0.unnamedButtons === 0 && a11y0.duplicateIds.length === 0 && a11y0.live
      && a11y0.main === 1 && a11y0.namedAsides === 2
      && a11y0.skipLink === '跳到成果阅读区' && a11y0.skipHref === '#docScroll'
      && a11y0.markCount === 5 && a11y0.markInTabOrder === 5 && a11y0.lang === 'zh-CN',
    a11y0);
  check('主标题仍保留 h1 标题语义：批注按钮由标题内的原生 button 承载，按钮名包含可见标题文字',
    a11y0.heroHeadingTag === 'H1' && a11y0.heroHeadingRole === null
      && a11y0.heroButtonTag === 'BUTTON'
      && a11y0.heroButtonName.replaceAll(' ', '').includes(a11y0.heroHeadingText.replaceAll(' ', '')),
    { heading: a11y0.heroHeadingTag, role: a11y0.heroHeadingRole, button: a11y0.heroButtonTag, name: a11y0.heroButtonName });

  await screenshot('00-overview.png');

  /* ── 2. 编号 → 批注卡：点编号，焦点与选中落入卡片 ───── */
  const metricNote = state.cards.find((card) => card.label === '数据指标');
  if (!metricNote) throw new Error('metrics note missing');
  await realClick(`.pin[data-note-id="${metricNote.id}"]`);
  state = await readState();
  check('点编号 4：编号页签进入按下态，对应批注卡选中并接住焦点，元素 4 被高亮，未新建或删除批注',
    state.selectedCardId === metricNote.id && state.focus.isCard && state.focus.activeCardId === metricNote.id
      && pinByNoteId(state, metricNote.id)?.selected === true
      && state.targeted.join(',') === 'metric'
      && state.cards.length === 4 && state.pins.length === 4,
    { focus: state.focus, selected: state.selectedCardId, targeted: state.targeted });

  /* ── 3. 01 原位批注：打开、校验、快捷短语、⌘Enter、Esc ── */
  await realClick('[data-scene-btn="mark"]');
  state = await readState();
  check('导览 01：切到原位批注后左栏清空，气泡贴着首屏主标题打开并自动聚焦；0 条时空态出现',
    state.bodyScene === 'mark' && state.pressedScenes.join(',') === 'mark'
      && state.cards.length === 0 && state.pins.length === 0 && state.emptyState
      && state.total === '0 条' && state.summary.length === 0
      && state.composer.visible && state.composer.title === '批注 · 首屏主标题'
      && state.composer.value === '主标题没有拉开层级，和副标题几乎一样重。'
      && state.composer.focused && state.targeted.join(',') === 'headline',
    { scene: state.bodyScene, composer: state.composer, targeted: state.targeted, total: state.total });

  const markTargetBox = state.targetRects.headline;
  check('原位气泡完整落在成果内容内，紧贴首屏主标题下方，不被阅读区裁切',
    state.composer.box && state.composer.placement === 'below'
      && within(state.composer.box, state.docContent.box, 4)
      && state.composer.box.top >= markTargetBox.bottom
      && state.composer.box.top - markTargetBox.bottom <= 24,
    { placement: state.composer.placement, composer: state.composer.box, target: markTargetBox, content: state.docContent.box });

  await screenshot('01-mark.png');

  await setTextarea('#composerText', '');
  await realClick('[data-action="add-note"]');
  state = await readState();
  check('空白提交被拦下：出现 role=alert 的就地错误并被 aria-describedby 关联，批注仍为 0，焦点回到输入框',
    state.cards.length === 0 && state.composer.visible && state.composer.errorRole === 'alert'
      && state.composer.error === '先写一句具体的问题，再标记。'
      && state.composer.ariaInvalid === 'true'
      && state.composer.describedBy.includes('composerError') && state.composer.describedBy.includes('composerHint')
      && state.composer.focused && state.composer.value === '',
    { composer: state.composer });

  await screenshot('02-mark-validation.png');

  await realClick('.inline-composer .chip');
  state = await readState();
  check('快捷短语只填入、不提交：错误提示与 aria-invalid 清除，气泡仍在且焦点留在输入框，仍为 0 条',
    state.cards.length === 0 && state.composer.visible && state.composer.value === '层级不够清楚'
      && state.composer.error === '' && !state.composer.errorRole
      && !state.composer.ariaInvalid && state.composer.describedBy === 'composerHint'
      && state.composer.focused,
    { composer: state.composer });

  await pressKey('Enter', { meta: true });
  state = await readState();
  const firstNote = state.cards[0];
  check('⌘Enter 提交原位批注：生成 1 号待发送卡，气泡关闭，焦点落到新编号，右侧滚动到新卡可见',
    state.cards.length === 1 && state.pins.length === 1 && !state.composer.visible
      && firstNote?.number === '1' && firstNote.status === 'draft'
      && firstNote.comment === '层级不够清楚' && firstNote.label === '首屏主标题'
      && state.focus.activePinId === firstNote.id
      && state.selectedCardId === firstNote.id
      && state.total === '1 条' && state.summary.join('|') === '待发送 1'
      && within(firstNote.box, state.list.box, 0),
    { note: firstNote, focus: state.focus, list: state.list });

  await realClick('[data-mark-target="lead"]');
  state = await readState();
  check('接着点另一个元素：新气泡改锚到首屏导语并自动聚焦，上一条 1 号仍在；新输入为空不影响旧批注',
    state.cards.length === 1 && state.composer.visible && state.composer.title === '批注 · 首屏导语'
      && state.composer.value === '' && state.composer.focused
      && state.targeted.join(',') === 'lead' && state.selectedCardId === null,
    { composer: state.composer, targeted: state.targeted, selected: state.selectedCardId });

  await setTextarea('#composerText', '活动时间看不清，请把时间放到第一句。');
  await realClick('[data-action="add-note"]');
  state = await readState();
  const secondNote = state.cards[1];
  check('再标一条：编号递增为 2、与 1 号共存（独立原文），新编号接住焦点，汇总变为「2 条 / 待发送 2」',
    state.cards.length === 2 && state.pins.length === 2
      && state.cards.map((card) => card.number).join(',') === '1,2'
      && secondNote?.label === '首屏导语' && secondNote.comment === '活动时间看不清，请把时间放到第一句。'
      && state.total === '2 条' && state.summary.join('|') === '待发送 2'
      && state.focus.activePinId === secondNote.id && state.focus.action === 'select-note'
      && !state.composer.visible,
    { notes: state.cards.map((card) => ({ id: card.id, n: card.number, l: card.label, c: card.comment })), focus: state.focus, pins: state.pins.length, total: state.total, summary: state.summary, composerVisible: state.composer.visible, secondId: secondNote?.id });

  await realClick('[data-mark-target="cta"]', 0.5, 0.35);
  await setTextarea('#composerText', '这条不要保存');
  await pressKey('Escape');
  state = await readState();
  check('Esc 放弃未保存的原位批注：不新增第 3 条，气泡关闭，焦点归还主行动按钮',
    state.cards.length === 2 && !state.composer.visible
      && state.focus.targetId === 'cta' && state.targeted.length === 0,
    { cards: state.cards.length, focus: state.focus, targeted: state.targeted });

  /* ── 4. 03 栏内编辑：校验、保存、取消、Esc ─────────────── */
  await realClick('[data-scene-btn="edit"]');
  state = await readState();
  const editNote = noteByNumber(state, 2);
  const originalLead = '首段三行太长，手机首屏看不到活动时间。';
  check('导览 03：4 条草稿不变；2 号卡在同一窗的批注栏内展开编辑框，textarea 自动聚焦，锚点元素保持高亮',
    state.bodyScene === 'edit' && state.pressedScenes.join(',') === 'edit'
      && state.cards.length === 4 && state.pins.length === 4
      && state.editor.visible && state.editor.cardId === editNote?.id && state.editor.inRail
      && state.editor.value === originalLead && state.editor.focused && state.editor.labelled
      && state.editingCardId === editNote.id && state.selectedCardId === editNote.id
      && state.targeted.join(',') === 'lead',
    { editor: state.editor, focus: state.focus, editing: state.editingCardId });

  await screenshot('03-edit.png');

  const a11yEdit = await a11ySnapshot();
  check('编辑表单也有可访问名称且没有重复 ID（label 关联 textarea；同一时间只有一个编辑框）',
    a11yEdit.unnamedButtons === 0 && a11yEdit.unnamedFields === 0 && a11yEdit.fieldCount === 1 && a11yEdit.duplicateIds.length === 0,
    a11yEdit);

  await realClick('[data-mark-target="headline"]', 0.5, 0.55);
  state = await readState();
  check('正在编辑 2 号时点别的元素不会丢稿：不打开新气泡、不改变编辑对象，焦点回到 2 号编辑框',
    !state.composer.visible && state.editor.visible && state.editor.cardId === editNote.id
      && state.editor.focused && state.editor.value === originalLead && state.cards.length === 4,
    { composer: state.composer.visible, editor: state.editor, focus: state.focus });

  await setTextarea('#noteEditText', '   ');
  await realClick('[data-action="save-edit"]');
  state = await readState();
  check('空白保存被拦下：不退出编辑、不改原文，error 为 role=alert 且 textarea 标记 aria-invalid',
    state.editor.visible && state.editor.cardId === editNote.id
      && state.editor.errorRole === 'alert' && state.editor.error === '批注不能为空，写一句具体的问题。'
      && state.editor.ariaInvalid === 'true'
      && state.editor.describedBy.includes('noteEditError') && state.editor.describedBy.includes('noteEditHint')
      && state.editor.focused && state.cards.length === 4,
    { editor: state.editor });

  await screenshot('04-edit-validation.png');

  await pressKey('Escape');
  state = await readState();
  check('从校验失败状态按 Esc：取消修改回到原句（源批注未被改坏），编辑框关闭，焦点落回 2 号卡',
    !state.editor.visible && !state.composer.visible
      && noteByNumber(state, 2)?.comment === originalLead
      && state.focus.isCard && state.focus.activeCardId === editNote.id
      && state.focus.action === null,
    { comment: noteByNumber(state, 2)?.comment, focus: state.focus, editorVisible: state.editor.visible, composerVisible: state.composer.visible, targetNoteId: editNote.id, comments: state.cards.map((card) => `${card.number}:${card.comment}`) });

  await realClick(`.note-card[data-note-id="${editNote.id}"] [data-action="edit-note"]`);
  await setTextarea('#noteEditText', '首段太长，把活动时间挪到第一句。');
  state = await readState();
  check('重新编辑并输入后：错误与 aria-invalid 原地清除，describedby 恢复为仅提示，值已更新在输入框中',
    state.editor.visible && state.editor.value === '首段太长，把活动时间挪到第一句。'
      && state.editor.error === '' && !state.editor.errorRole && !state.editor.ariaInvalid
      && state.editor.describedBy === 'noteEditHint' && state.editor.focused,
    { editor: state.editor });

  await pressKey('Enter', { meta: true });
  state = await readState();
  const savedText = '首段太长，把活动时间挪到第一句。';
  check('⌘Enter 保存修改：2 号卡原文更新；编辑框关闭、焦点回到卡片；4 条数量与锚点、编号未变',
    !state.editor.visible && state.cards.length === 4 && state.pins.length === 4
      && noteByNumber(state, 2)?.comment === savedText
      && noteByNumber(state, 2)?.status === 'draft'
      && pinByNoteId(state, editNote.id)?.target === 'lead'
      && pinByNoteId(state, editNote.id)?.number === '2'
      && state.focus.isCard && state.focus.activeCardId === editNote.id
      && state.selectedCardId === editNote.id,
    { comment: noteByNumber(state, 2)?.comment, focus: state.focus, pins: state.pins.map((pin) => `${pin.number}:${pin.target}`) });

  await realClick(`.note-card[data-note-id="${editNote.id}"] [data-action="edit-note"]`);
  await setTextarea('#noteEditText', '这次按 Esc 不保存');
  await pressKey('Escape');
  state = await readState();
  check('再次编辑后按 Esc：草稿保留刚保存的句子，编辑框关闭，焦点落回 2 号卡',
    !state.editor.visible && noteByNumber(state, 2)?.comment === savedText
      && state.focus.isCard && state.focus.activeCardId === editNote.id,
    { comment: noteByNumber(state, 2)?.comment, focus: state.focus });

  await realClick(`.note-card[data-note-id="${editNote.id}"] [data-action="edit-note"]`);
  await setTextarea('#noteEditText', '这次点取消也不保存');
  await realClick('[data-action="cancel-edit"]');
  state = await readState();
  check('点「取消」：同样不保存，草稿保留已保存句子，焦点落回 2 号卡',
    !state.editor.visible && noteByNumber(state, 2)?.comment === savedText
      && state.focus.isCard && state.focus.activeCardId === editNote.id,
    { comment: noteByNumber(state, 2)?.comment, focus: state.focus });

  /* ── 5. 删除草稿：焦点与选中落到相邻卡，编号不重排 ───── */
  await realClick('[data-scene-btn="annotate"]');
  state = await readState();
  const third = noteByNumber(state, 3);
  const fourth = noteByNumber(state, 4);
  await realClick(`.pin[data-note-id="${third.id}"]`);
  await realClick(`.note-card[data-note-id="${third.id}"] [data-action="delete-note"]`);
  state = await readState();
  check('删除选中的 3 号草稿：剩 3 条，编号保留 1/2/4 不重排；选中与焦点落到相邻的 4 号卡，背景元素改为数据指标',
    state.cards.length === 3 && state.pins.length === 3
      && state.cards.map((card) => card.number).join(',') === '1,2,4'
      && !state.cards.some((card) => card.id === third.id)
      && state.selectedCardId === fourth.id
      && state.focus.isCard && state.focus.activeCardId === fourth.id
      && pinByNoteId(state, fourth.id)?.selected === true
      && state.targeted.join(',') === 'metric' && state.total === '3 条' && state.summary.join('|') === '待发送 3',
    { numbers: state.cards.map((card) => card.number), focus: state.focus, selected: state.selectedCardId, targeted: state.targeted });

  /* ── 6. 04 同锚多条：同一元素 4 条、错位不重叠、定位 ───── */
  await realClick('[data-scene-btn="stack"]');
  state = await readState();
  layout = await readLayout();
  const leadNotes = state.cards.filter((card) => card.label === '首屏导语');
  const leadPins = state.pins.filter((pin) => pin.target === 'lead');
  check('导览 04：首屏导语同一个锚点挂 4 条不同原文，编号 1–4，全部待发送；另有主行动按钮与安排各 1 条',
    state.cards.length === 6 && state.pins.length === 6 && state.summary.join('|') === '待发送 6'
      && leadNotes.length === 4 && leadPins.length === 4
      && leadNotes.map((card) => card.number).join(',') === '1,2,3,4'
      && new Set(leadNotes.map((card) => card.comment)).size === 4
      && state.cards.some((card) => card.label === '主行动按钮' && card.number === '5')
      && state.cards.some((card) => card.label === '开放日安排' && card.number === '6'),
    { notes: state.cards.map((card) => `${card.number}:${card.label}`), leadPins: leadPins.map((pin) => `${pin.number}@${pin.stackIndex}`) });

  const leadPairs = [];
  for (let i = 0; i < leadPins.length; i += 1) {
    for (let j = i + 1; j < leadPins.length; j += 1) leadPairs.push([leadPins[i], leadPins[j]]);
  }
  check('同锚 4 个编号错位排布（3 列换行），矩形互不相交；同元素的 3 个编号同一行、第 4 个落在第二行',
    leadPins.map((pin) => pin.stackIndex).join(',') === '0,1,2,3'
      && leadPairs.every(([a, b]) => !overlaps(a.box, b.box))
      && Math.abs(leadPins[0].box.top - leadPins[1].box.top) < 2
      && Math.abs(leadPins[1].box.top - leadPins[2].box.top) < 2
      && leadPins[3].box.top > leadPins[0].box.top + 20
      && leadPins.every((pin) => within(pin.box, layout.docScroll, 0)),
    { boxes: leadPins.map((pin) => ({ n: pin.number, i: pin.stackIndex, x: pin.box.left, y: pin.box.top })) });

  await screenshot('05-stack.png');

  await viewport(1440, 620);
  await evaluate(`(() => { document.getElementById('docScroll').scrollTop = 0; window.scrollTo(0, 0); return true; })()`);
  await sleep(120);
  const sixth = noteByNumber(await readState(), 6);
  await realClick(`.pin[data-note-id="${sixth.id}"]`);
  state = await readState();
  check('短视口点第 6 个编号：批注栏自动滚动到 6 号卡（scrollTop > 0），卡片落在列表可见区并接住焦点，成果区仍在顶部',
    state.focus.isCard && state.focus.activeCardId === sixth.id
      && state.selectedCardId === sixth.id
      && state.list.scrollTop > 0
      && within(state.cards.find((card) => card.id === sixth.id).box, state.list.box, 0)
      && state.docScrollTop === 0,
    { list: state.list, cardBox: state.cards.find((card) => card.id === sixth.id).box, focus: state.focus, docScrollTop: state.docScrollTop });

  await realClick(`.note-card[data-note-id="${sixth.id}"] [data-action="locate"]`);
  state = await readState();
  const scheduleBox = state.targetRects.schedule;
  check('再点 6 号卡的「定位」：成果阅读区真的滚动（scrollTop > 0），开放日安排元素接住焦点并完整进入阅读区；编号仍选中',
    state.focus.targetId === 'schedule' && state.docScrollTop > 0
      && within(scheduleBox, state.docScroll, 4)
      && state.selectedCardId === sixth.id && pinByNoteId(state, sixth.id)?.selected === true,
    { docScrollTop: state.docScrollTop, schedule: scheduleBox, docScroll: state.docScroll, focus: state.focus });

  await viewport(1440, 1000);
  await evaluate('window.scrollTo(0, 0); document.querySelector(".guide").scrollTop = 0; true');
  await sleep(180);
  await screenshot('06-locate.png');

  /* ── 7. 05 待确认/已解决：确认与重新打开 ─────────────── */
  await realClick('[data-scene-btn="review"]');
  state = await readState();
  const reviewStatus = state.cards.map((card) => `${card.number}:${card.status}`);
  check('导览 05：4 条都带着演示回应；待确认 2、已解决 2，摘要、卡片与编号状态一致；已解决/待确认都没有编辑、删除入口',
    state.bodyScene === 'review' && reviewStatus.join(',') === '1:resolved,2:waiting,3:waiting,4:resolved'
      && state.cards.every((card) => Boolean(card.reply) && card.reply.includes('演示回应'))
      && state.pins.every((pin, index) => pin.status === state.cards[index].status)
      && state.summary.join('|') === '待确认 2|已解决 2'
      && state.cards.every((card) => !card.actions.includes('edit-note') && !card.actions.includes('delete-note'))
      && state.cards.filter((card) => card.status === 'waiting').every((card) => card.actions.includes('resolve-note'))
      && state.cards.filter((card) => card.status === 'resolved').every((card) => card.actions.includes('reopen-note')),
    { statuses: reviewStatus, summary: state.summary, pins: state.pins.map((pin) => pin.status), actions: state.cards.map((card) => card.actions) });

  await screenshot('07-review.png');

  const waitingLead = state.cards.find((card) => card.label === '首屏导语');
  const waitingReply = waitingLead.reply;
  await realClick(`.note-card[data-note-id="${waitingLead.id}"] [data-action="resolve-note"]`);
  state = await readState();
  check('确认解决：2 号卡与编号立即从待确认变已解决，摘要由「待确认 2 / 已解决 2」变「待确认 1 / 已解决 3」，焦点落到可逆的「重新打开」',
    noteByNumber(state, 2)?.status === 'resolved'
      && pinByNoteId(state, waitingLead.id)?.status === 'resolved'
      && state.summary.join('|') === '待确认 1|已解决 3'
      && state.focus.action === 'reopen-note' && state.focus.activeCardId === waitingLead.id
      && noteByNumber(state, 2)?.reply === waitingReply,
    { status: noteByNumber(state, 2)?.status, summary: state.summary, focus: state.focus });

  await screenshot('08-resolved.png');

  await realClick(`.note-card[data-note-id="${waitingLead.id}"] [data-action="reopen-note"]`);
  state = await readState();
  check('重新打开：2 号回到待确认，摘要恢复 2/2；编号、原文与演示回应不变，焦点落到「确认解决」',
    noteByNumber(state, 2)?.status === 'waiting'
      && pinByNoteId(state, waitingLead.id)?.status === 'waiting'
      && state.summary.join('|') === '待确认 2|已解决 2'
      && noteByNumber(state, 2)?.comment === '首段三行太长，手机首屏看不到活动时间。'
      && noteByNumber(state, 2)?.reply === waitingReply
      && state.focus.action === 'resolve-note' && state.focus.activeCardId === waitingLead.id,
    { status: noteByNumber(state, 2)?.status, summary: state.summary, focus: state.focus });

  /* ── 8. 响应式：1024 两列继续，640 上下堆叠 ───────────── */
  await realClick('[data-scene-btn="annotate"]');
  await viewport(1024, 900);
  await evaluate('window.scrollTo(0, 0); true');
  await sleep(120);
  layout = await readLayout();
  check('1024×900：导览让位，仍是单窗内「成果 + 批注栏」两列（批注栏 310px），不横向溢出',
    !layout.guideVisible && layout.windowCount === 1
      && layout.reviewBodyColumns.split(' ').length === 2
      && layout.docScroll.width > 600 && layout.notesRail.width === 310
      && Math.abs(layout.docScroll.height - layout.notesRail.height) <= 1
      && !layout.overflowX && layout.docScroll.left >= 12,
    { columns: layout.reviewBodyColumns, doc: layout.docScroll, rail: layout.notesRail, scrollW: layout.scrollW, inner: layout.inner });

  await screenshot('09-1024.png');

  await viewport(640, 1000);
  await evaluate('window.scrollTo(0, 0); true');
  await sleep(120);
  layout = await readLayout();
  check('640×1000：导览隐藏，成果在上、批注栏在下上下堆叠（成果高 560），整页可纵向滚动、不横向溢出',
    !layout.guideVisible && layout.windowCount === 1
      && layout.reviewBodyColumns.split(' ').length === 1
      && layout.docScrollPosition === 'relative' && layout.docScroll.height === 560
      && layout.notesRail.top >= layout.docScroll.bottom - 1
      && Math.abs(layout.notesRail.width - layout.docScroll.width) <= 1
      && layout.overflowX === false && layout.overflowY && layout.scrollH > layout.inner[1] + 10,
    { columns: layout.reviewBodyColumns, doc: layout.docScroll, rail: layout.notesRail, scrollH: layout.scrollH, scrollW: layout.scrollW, inner: layout.inner });

  await screenshot('10-640.png', { clip: { x: 0, y: 0, width: 640, height: layout.scrollH }, beyond: true });

  await viewport(640, 700);
  await evaluate('window.scrollTo(0, 0); true');
  await sleep(160);
  state = await readState();
  const narrowNote = state.cards.find((card) => card.label === '数据指标');
  await realClick(`.pin[data-note-id="${narrowNote.id}"]`);
  state = await readState();
  const narrowCard = state.cards.find((card) => card.id === narrowNote.id);
  check('640×700 短视口点编号 4：页面滚动到下方批注栏，4 号卡进入视口并接住焦点；选中态与元素高亮同步',
    state.pageScrollTop > 0 && state.focus.isCard && state.focus.activeCardId === narrowNote.id
      && state.selectedCardId === narrowNote.id
      && within(narrowCard.box, { left: 0, top: 0, right: 640, bottom: 700 }, 0)
      && state.targeted.join(',') === 'metric',
    { pageScrollTop: state.pageScrollTop, cardBox: narrowCard.box, focus: state.focus, targeted: state.targeted });

  await realClick(`.note-card[data-note-id="${narrowNote.id}"] [data-action="locate"]`);
  state = await readState();
  check('640×700 再点「定位」：页面回到成果，数据指标元素完整进入视口并接住焦点；4 号编号仍选中',
    state.focus.targetId === 'metric'
      && within(state.targetRects.metric, { left: 0, top: 0, right: 640, bottom: 700 }, 4)
      && state.selectedCardId === narrowNote.id
      && pinByNoteId(state, narrowNote.id)?.selected === true,
    { pageScrollTop: state.pageScrollTop, target: state.targetRects.metric, focus: state.focus });

  /* ── 9. 全程异常 ──────────────────────────────────────── */
  check('全程没有页面脚本异常、console.error、资源加载失败或未处理的 Promise 拒绝', runtimeErrors.length === 0, runtimeErrors);
}

try {
  await main();
} catch (error) {
  checks.push({ name: 'verification script', pass: false, detail: error.stack || String(error) });
  console.error(error.stack || error);
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch {}
  chrome.kill('SIGTERM');
  try { await rm(PROFILE, { recursive: true, force: true }); } catch {}
}

await writeFile(path.join(ROOT, 'verification.json'), JSON.stringify({
  at: new Date().toISOString(),
  url: PAGE_URL,
  browser: CHROME,
  viewport: [1440, 1000],
  summary: { passed: checks.filter((item) => item.pass).length, total: checks.length },
  checks,
}, null, 2));
console.log(`\n${checks.filter((item) => item.pass).length}/${checks.length} checks passed`);
