import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = import.meta.dirname;
const SHOTS = path.join(ROOT, 'screenshots');
const PROFILE = `/tmp/m5-prototype-chrome-${process.pid}`;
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

async function screenshot(name, { clip = null, beyond = false, delay = 300 } = {}) {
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
  await sleep(180);
}

async function mouseClick(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(170);
}

async function clickDom(selector, pause = 150) {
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
    Home: { code: 'Home', vk: 36 },
    End: { code: 'End', vk: 35 },
  };
  const info = table[key] || { code: key, vk: 0 };
  const modifiers = (ctrl ? 2 : 0) | (meta ? 4 : 0);
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown', key, code: info.code, windowsVirtualKeyCode: info.vk, nativeVirtualKeyCode: info.vk, modifiers,
    ...(info.text && modifiers === 0 ? { text: info.text, unmodifiedText: info.text } : {}),
  });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: info.code, windowsVirtualKeyCode: info.vk, nativeVirtualKeyCode: info.vk, modifiers });
  await sleep(130);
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
  await sleep(80);
}

const LAYOUT_EXPR = `(() => {
  const rr = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) };
  };
  const byId = (id) => document.getElementById(id);
  const visible = (el) => Boolean(el) && !el.hidden && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0;
  const stage = document.querySelector('.stage');
  return {
    inner: [innerWidth, innerHeight],
    scrollW: document.documentElement.scrollWidth,
    scrollH: document.documentElement.scrollHeight,
    overflowX: document.documentElement.scrollWidth > innerWidth + 1,
    overflowY: document.documentElement.scrollHeight > innerHeight + 1,
    guideVisible: visible(document.querySelector('.guide')),
    guide: rr(document.querySelector('.guide')),
    stage: rr(stage),
    stageColumns: getComputedStyle(stage).gridTemplateColumns,
    review: rr(byId('reviewWindow')),
    chat: rr(byId('chatWindow')),
    docScroll: rr(byId('docScroll')),
    docContent: rr(byId('docContent')),
    notesRail: rr(document.querySelector('.notes-rail')),
    chatScroll: rr(byId('chatScroll')),
    batchHost: rr(byId('batchHost')),
    bodyScrollTop: document.scrollingElement.scrollTop,
  };
})()`;

const REVIEW_EXPR = `(() => {
  const norm = (text) => String(text ?? '').replace(/\\s+/g, ' ').trim();
  const rr = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) };
  };
  const visible = (el) => Boolean(el) && !el.hidden && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0;
  const font = (selector) => { const el = document.querySelector(selector); return el ? parseFloat(getComputedStyle(el).fontSize) : null; };
  const notes = [...document.querySelectorAll('.note-card')].map((el) => ({
    id: el.dataset.noteId,
    status: el.dataset.status,
    number: norm(el.querySelector('.note-number')?.textContent),
    label: norm(el.querySelector('.note-card__anchor')?.textContent),
    comment: norm(el.querySelector('.note-card__comment')?.textContent),
    selected: el.classList.contains('is-selected'),
    buttons: [...el.querySelectorAll('button')].map((button) => norm(button.textContent)),
    reply: norm(el.querySelector('.note-card__reply')?.textContent || ''),
  }));
  const pins = [...document.querySelectorAll('.pin')].map((pin) => {
    const r = pin.getBoundingClientRect();
    const target = document.querySelector('[data-mark-target="' + pin.dataset.targetId + '"]');
    return {
      id: pin.dataset.noteId,
      target: pin.dataset.targetId,
      status: pin.dataset.status,
      number: norm(pin.textContent),
      pressed: pin.getAttribute('aria-pressed'),
      label: pin.getAttribute('aria-label'),
      cx: r.left + r.width / 2,
      cy: r.top + r.height / 2,
      targetRect: rr(target),
    };
  });
  const composerEl = document.getElementById('composer');
  const textarea = composerEl.querySelector('textarea');
  const composer = {
    hidden: composerEl.hidden,
    visible: visible(composerEl),
    rect: rr(composerEl),
    title: norm(composerEl.querySelector('.inline-composer__title')?.textContent || ''),
    value: textarea?.value ?? null,
    placeholder: textarea?.getAttribute('placeholder') ?? null,
    error: norm(composerEl.querySelector('.inline-composer__error')?.textContent || ''),
    chips: [...composerEl.querySelectorAll('.chip')].map((el) => norm(el.textContent)),
    placement: composerEl.dataset.placement || null,
    active: document.activeElement === textarea,
    insideDoc: (() => {
      const c = composerEl.getBoundingClientRect();
      const s = document.getElementById('docScroll').getBoundingClientRect();
      return c.left >= s.left && c.right <= s.right && c.top >= s.top && c.bottom <= s.bottom;
    })(),
  };
  return {
    counts: { pins: pins.length, notes: notes.length, batch: document.querySelectorAll('.batch-item').length },
    notes, pins, composer,
    railTotal: norm(document.getElementById('railTotal').textContent),
    summary: norm(document.getElementById('railSummary').innerText),
    summaryHidden: document.getElementById('railSummary').hidden,
    targets: [...document.querySelectorAll('.mark-target')].map((el) => ({
      id: el.dataset.markTarget, tag: el.tagName, tabIndex: el.tabIndex, role: el.getAttribute('role'), label: el.getAttribute('aria-label'), text: norm(el.textContent).slice(0, 26),
    })),
    targeted: [...document.querySelectorAll('.mark-target.is-targeted')].map((el) => el.dataset.markTarget),
    scenes: [...document.querySelectorAll('[data-scene-btn]')].map((el) => ({ scene: el.dataset.sceneBtn, pressed: el.getAttribute('aria-pressed') })),
    active: {
      tag: document.activeElement?.tagName || null,
      id: document.activeElement?.id || null,
      markTarget: document.activeElement?.dataset?.markTarget || null,
      noteId: document.activeElement?.dataset?.noteId || null,
      action: document.activeElement?.dataset?.action || null,
      isPin: Boolean(document.activeElement?.classList?.contains('pin')),
      isSceneButton: Boolean(document.activeElement?.dataset?.sceneBtn),
    },
    live: norm(document.getElementById('liveRegion').textContent),
    docScrollTop: Math.round(document.getElementById('docScroll').scrollTop),
    fonts: {
      note: font('.note-card__comment'),
      batch: font('.batch-item__text'),
      message: font('.message-bubble'),
      reply: font('.reply-item p'),
    },
  };
})()`;

const BATCH_EXPR = `(() => {
  const norm = (text) => String(text ?? '').replace(/\\s+/g, ' ').trim();
  const byId = (id) => document.getElementById(id);
  const visible = (el) => Boolean(el) && !el.hidden && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0;
  const card = document.querySelector('.batch-card');
  const items = [...document.querySelectorAll('.batch-item')].map((el) => {
    const checkbox = el.querySelector('.include-check');
    return {
      id: el.dataset.noteId,
      number: norm(el.querySelector('.item-number')?.textContent),
      label: norm(el.querySelector('.batch-item__label')?.textContent),
      text: norm(el.querySelector('.batch-item__text')?.textContent || ''),
      included: checkbox?.checked ?? null,
      excluded: el.classList.contains('is-excluded'),
      state: norm(el.querySelector('.batch-item__state')?.textContent || ''),
      actions: [...el.querySelectorAll('button')].map((button) => norm(button.textContent)),
      hasEdit: Boolean(el.querySelector('#batchEditText')),
    };
  });
  const submit = byId('submitBatch');
  const edit = byId('batchEditText');
  return {
    cardVisible: visible(card),
    items,
    countText: norm(document.querySelector('.batch-count')?.textContent || ''),
    submit: { exists: Boolean(submit), text: norm(submit?.textContent || ''), disabled: submit?.disabled ?? null },
    emptyText: norm(document.querySelector('.batch-empty')?.innerText || ''),
    checkboxes: document.querySelectorAll('.include-check').length,
    checked: document.querySelectorAll('.include-check:checked').length,
    editing: edit ? {
      value: edit.value,
      active: document.activeElement === edit,
      error: norm(document.querySelector('.batch-edit .inline-composer__error')?.textContent || ''),
    } : null,
    activeCheckboxId: document.activeElement?.classList?.contains('include-check') ? document.activeElement.id : null,
    help: norm(document.querySelector('.batch-help')?.textContent || ''),
    pill: norm(document.querySelector('.batch-card__head .status-pill')?.textContent || ''),
    version: norm(document.querySelector('.batch-version')?.textContent || ''),
  };
})()`;

const CHAT_EXPR = `(() => {
  const norm = (text) => String(text ?? '').replace(/\\s+/g, ' ').trim();
  const font = (selector) => { const el = document.querySelector(selector); return el ? parseFloat(getComputedStyle(el).fontSize) : null; };
  const sent = [...document.querySelectorAll('.message--batch')].map((message) => ({
    id: message.dataset.batchId,
    meta: norm(message.querySelector('.message__meta')?.textContent || ''),
    items: [...message.querySelectorAll('.sent-item')].map((el) => ({
      id: el.dataset.noteId,
      number: norm(el.querySelector('.item-number')?.textContent),
      label: norm(el.querySelector('.sent-item__label')?.textContent),
      text: norm(el.querySelector('.sent-item__text')?.textContent),
    })),
    allowsEditing: Boolean(message.querySelector('textarea, input, [contenteditable="true"]')),
    lock: norm(message.querySelector('.status-pill')?.textContent || ''),
  }));
  const replies = [...document.querySelectorAll('.message--reply')].map((message) => ({
    id: message.dataset.replyMessage,
    summary: norm(message.querySelector('.reply-summary')?.textContent || ''),
    pill: norm(message.querySelector('.reply-card__head .status-pill')?.textContent || ''),
    items: [...message.querySelectorAll('.reply-item')].map((el) => ({
      id: el.dataset.noteId,
      status: el.dataset.status,
      label: norm(el.querySelector('.reply-item__head strong')?.textContent || ''),
      pill: norm(el.querySelector('.reply-item__head .status-pill')?.textContent || ''),
      reply: norm(el.querySelector('p')?.textContent || ''),
      buttons: [...el.querySelectorAll('button')].map((button) => ({ text: norm(button.textContent), action: button.dataset.action || '', noteId: button.dataset.noteId || '' })),
    })),
  }));
  const scroll = document.getElementById('chatScroll');
  return {
    baseBubbles: [...document.querySelectorAll('.message-bubble p')].map((el) => norm(el.textContent)),
    sent, replies,
    replyItems: replies.flatMap((reply) => reply.items),
    thinking: Boolean(document.querySelector('.ai-working')),
    scroll: { top: Math.round(scroll.scrollTop), max: Math.round(scroll.scrollHeight - scroll.clientHeight) },
    chatTitle: norm(document.querySelector('.chat-head h2')?.textContent || ''),
    fonts: { sent: font('.sent-item__text'), reply: font('.reply-item p'), message: font('.message-bubble'), summary: font('.reply-summary') },
  };
})()`;

const readReview = () => evaluate(REVIEW_EXPR);
const readBatch = () => evaluate(BATCH_EXPR);
const readChat = () => evaluate(CHAT_EXPR);
const readLayout = () => evaluate(LAYOUT_EXPR);

function safeId(value) {
  return JSON.stringify(value);
}

async function noteButton(noteId, action) {
  await clickDom(`.note-card[data-note-id=${safeId(noteId)}] [data-action=${safeId(action)}]`);
}

async function replyButton(noteId, action) {
  await clickDom(`.reply-item[data-note-id=${safeId(noteId)}] [data-action=${safeId(action)}]`);
}

async function applySceneViaButton(name) {
  await clickDom(`[data-scene-btn=${safeId(name)}]`, 220);
}

async function main() {
  const endpoint = await waitForDevtools();
  const targets = await (await fetch(`http://${endpoint.host}/json/list`)).json();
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
  await viewport(1440, 1000);
  await send('Page.navigate', { url: PAGE_URL });
  await waitFor(`document.readyState === 'complete' && !!document.getElementById('submitBatch')`);
  await sleep(350);

  // ── 1. 默认态：双窗并排，四个批注在三处一一对应 ─────────────────────
  let layout = await readLayout();
  let review = await readReview();
  let batch = await readBatch();
  let chat = await readChat();

  check('1440×1000：导览 + 双窗并排，无横向或页面纵向溢出',
    layout.guideVisible && layout.guide.width >= 270 && layout.review.width >= 660 && layout.chat.width >= 390
      && layout.review.right < layout.chat.left && layout.review.top === layout.chat.top
      && !layout.overflowX && !layout.overflowY,
    { guide: layout.guide, review: layout.review, chat: layout.chat, overflowX: layout.overflowX, overflowY: layout.overflowY });
  check('标题栏分清职责：案台是独立审阅窗，DSH 主窗继续承载会话，两边都有同步提示',
    await evaluate(`document.querySelector('#reviewWindow .chrome__title').innerText.replace(/\\s+/g,' ').trim() === '案台 / 独立审阅窗'
      && document.querySelector('#chatWindow .chrome__title').innerText.replace(/\\s+/g,' ').trim() === 'DSH / 主窗'
      && document.querySelector('#reviewWindow .chrome__sync').innerText.includes('与主窗同步')
      && document.querySelector('.chat-link').innerText.includes('审阅窗同步')`));
  check('默认连续标记态：4 条待发送批注同时出现在画布、批注栏与会话批次',
    review.counts.notes === 4 && review.counts.pins === 4 && review.counts.batch === 4
      && review.notes.every((note) => note.status === 'draft') && review.pins.every((pin) => pin.status === 'draft')
      && review.summary.includes('待发送 4') && batch.items.every((item) => item.included) && batch.checked === 4
      && batch.countText === '4 条将提交' && batch.submit.text === '提交给 AI · 4'
      && review.scenes.find((item) => item.scene === 'batch')?.pressed === 'true',
    { counts: review.counts, summary: review.summary, countText: batch.countText, submit: batch.submit });
  check('三处编号与锚点一一对应：1 标题、2 导语、3 按钮、4 数据',
    review.notes.map((note) => note.number).join(',') === '1,2,3,4'
      && review.pins.map((pin) => pin.number).join(',') === '1,2,3,4'
      && batch.items.map((item) => item.number).join(',') === '1,2,3,4'
      && review.notes.map((note) => note.label).join('|') === ['首屏主标题', '首屏导语', '主行动按钮', '数据指标'].join('|')
      && review.notes.map((note) => note.comment).join('|') === batch.items.map((item) => item.text).join('|'),
    { notes: review.notes.map((note) => `${note.number}:${note.label}`), batch: batch.items.map((item) => item.text) });
  const anchorOk = review.pins.every((pin) => pin.targetRect
    && pin.cx <= pin.targetRect.right + 2 && pin.cx >= pin.targetRect.right - 32
    && pin.cy >= pin.targetRect.top - 26 && pin.cy <= pin.targetRect.top + 29);
  check('画布编号贴在各自元素右上角，不在页面上飘移或叠到别的元素',
    anchorOk, review.pins.map((pin) => ({ n: pin.number, target: pin.target, cx: Math.round(pin.cx), cy: Math.round(pin.cy), right: pin.targetRect?.right, top: pin.targetRect?.top })));
  check('成果的 5 个可批注元素都在 Tab/Enter 可达范围，按钮用真实 button，其他块有 button 语义',
    review.targets.length === 5 && review.targets.every((item) => item.tabIndex >= 0)
      && review.targets.filter((item) => item.tag === 'BUTTON').length === 1
      && review.targets.filter((item) => item.role === 'button').length === 4,
    review.targets);
  check('首轮会话正文、批次文字与批注栏正文达到可读字号（≥11px），批次帮助与发送提示不抢主文',
    review.fonts.message >= 12 && review.fonts.note >= 11 && review.fonts.batch >= 11,
    { message: review.fonts.message, note: review.fonts.note, batch: review.fonts.batch });
  await screenshot('00-overview-1440.png');

  // ── 2. 导览截图：原位批注 ───────────────────────────────────────────
  await applySceneViaButton('mark');
  review = await readReview();
  batch = await readBatch();
  chat = await readChat();
  check('原位批注：点 01 后批注气泡就地展开在标题旁，提示“Esc 取消”，不弹模态层',
    review.composer.visible && review.composer.title.includes('批注 · 首屏主标题')
      && review.composer.value?.startsWith('主标题没有拉开层级')
      && review.composer.chips.length === 3 && review.composer.insideDoc
      && review.targeted.includes('headline') && review.composer.active && !batch.cardVisible && batch.emptyText.includes('批注会在这里汇成一批'),
    { composer: review.composer, summary: review.summary, empty: batch.emptyText });
  check('空画布时批注栏明确引导下一点击，而不是留一片空白', review.counts.notes === 0 && review.counts.pins === 0 && (await evaluate(`document.querySelector('.rail-empty')?.innerText.includes('还没有批注')`)));
  await screenshot('01-inline-note-1440.png');

  await pressKey('Escape');
  review = await readReview();
  check('Esc 只关闭原位气泡，不留下空批注，并把焦点还给首屏标题', !review.composer.visible && review.counts.notes === 0 && review.active.markTarget === 'headline', review.active);
  await pressKey('Enter');
  review = await readReview();
  check('键盘 Enter 可在已聚焦的元素上重新打开批注气泡', review.composer.visible && review.composer.title.includes('首屏主标题') && review.active.tag === 'TEXTAREA', { active: review.active, composer: review.composer.title });
  await pressKey('Escape');

  // ── 3. 导览截图：可改的批次 ─────────────────────────────────────────
  await applySceneViaButton('edit');
  review = await readReview();
  batch = await readBatch();
  check('可改的批次：4 条草稿里 1 条未纳入；第 1 条正在会话批次区就地改字，提交暂缓',
    review.counts.notes === 4 && review.notes[1].status === 'excluded' && review.pins[1].status === 'excluded'
      && batch.items.length === 4 && batch.items[1].included === false && batch.items[1].state === '不提交'
      && batch.editing?.value === '主标题没有拉开层级，和副标题几乎一样重。' && batch.editing.active
      && batch.submit.disabled === true && batch.submit.text === '提交给 AI · 3'
      && batch.countText.includes('3 条将提交') && batch.countText.includes('1 条未纳入'),
    { notes: review.notes.map((note) => note.status), batch: batch.items.map((item) => ({ included: item.included, state: item.state })), count: batch.countText, submit: batch.submit });
  await screenshot('02-batch-edit-1440.png');

  // ── 4. 导览截图：AI 逐条回复 ─────────────────────────────────────────
  await applySceneViaButton('reply');
  review = await readReview();
  batch = await readBatch();
  chat = await readChat();
  check('AI 逐条回复：发送批次锁定原文，4 条回应按同一编号回指各自元素与问题',
    chat.sent.length === 1 && chat.sent[0].items.length === 4 && chat.sent[0].allowsEditing === false && chat.sent[0].lock === '已锁定'
      && chat.replies.length === 1 && chat.replyItems.length === 4
      && chat.replyItems.map((item) => item.id).join(',') === review.notes.map((note) => note.id).join(',')
      && chat.replyItems.map((item) => item.label).join('|') === review.notes.map((note) => note.label).join('|')
      && new Set(chat.replyItems.map((item) => item.reply)).size === 4
      && chat.replyItems.every((item) => item.status === 'waiting' && item.pill === '待你确认' && item.buttons.some((button) => button.text === '确认解决') && item.buttons.some((button) => button.text === '定位画布')),
    { sent: chat.sent[0].items.map((item) => `${item.number}:${item.label}`), replies: chat.replyItems.map((item) => `${item.label}:${item.pill}`), summary: chat.replies[0].summary });
  check('回复完成后，批注栏仍显示原问题并附一句 AI 回应；没有“可直接编辑已发送内容”的入口',
    review.notes.every((note) => note.status === 'waiting' && note.reply.includes('AI '))
      && review.notes.every((note) => !note.buttons.includes('编辑') && note.buttons.includes('确认解决'))
      && review.summary.includes('待你确认 4') && review.pins.every((pin) => pin.status === 'waiting')
      && batch.emptyText.includes('要追加吗'),
    { notes: review.notes.map((note) => note.status), reply: review.notes[0].reply.slice(0, 40), summary: review.summary });
  check('会话正文保持可读：回复正文 11.5px、已发送原文 11.5px、基础气泡 12.2px',
    chat.fonts.reply >= 11.5 && chat.fonts.sent >= 11.5 && chat.fonts.message >= 12,
    chat.fonts);
  check('会话滚到最新回复时底部仍可见最后一条及其“确认解决 / 定位画布”动作，滚动容器可继续滚动',
    chat.scroll.top === chat.scroll.max && chat.replyItems.every((item) => item.buttons.length === 2),
    chat.scroll);
  await screenshot('03-ai-reply-1440.png');

  // ── 5. 导览截图：在画布上确认解决 ───────────────────────────────────
  await applySceneViaButton('resolved');
  review = await readReview();
  chat = await readChat();
  check('确认闭环：1、2、3 号已解决，4 号仍待确认；画布与会话同步显示，不替用户自动勾选',
    review.summary.includes('待你确认 1') && review.summary.includes('已解决 3')
      && review.pins.map((pin) => pin.status).join(',') === 'resolved,resolved,resolved,waiting'
      && review.notes.map((note) => note.status).join(',') === 'resolved,resolved,resolved,waiting'
      && chat.replyItems.map((item) => item.status).join(',') === 'resolved,resolved,resolved,waiting'
      && chat.replies[0].summary.includes('3 条已确认') && chat.replies[0].summary.includes('1 条还待你确认')
      && chat.replyItems.filter((item) => item.status === 'resolved').every((item) => item.buttons.some((button) => button.text === '重新打开')),
    { summary: review.summary, pins: review.pins.map((pin) => pin.status), reply: chat.replies[0]?.summary });
  check('解决状态不只靠颜色：编号页签有勾选形状，批注栏和回复卡都写明“已解决 / 已确认解决”', await evaluate(`(() => {
    const resolvedPin = document.querySelector('.pin[data-status="resolved"]');
    const waitingPin = document.querySelector('.pin[data-status="waiting"]');
    return Boolean(resolvedPin) && Boolean(waitingPin) && getComputedStyle(resolvedPin, '::after').content.includes('✓')
      && [...document.querySelectorAll('.reply-item[data-status="resolved"] .status-pill')].every((el) => el.textContent.includes('已确认解决'));
  })()`));
  await screenshot('04-resolved-1440.png');

  // 组件近照，方便 README 直接看清批注栏和会话区。
  await applySceneViaButton('batch');
  layout = await readLayout();
  await screenshot('05-review-window-closeup.png', { clip: layout.review, delay: 150 });
  await applySceneViaButton('reply');
  layout = await readLayout();
  const replyClip = await evaluate(`(() => {
    const chat = document.getElementById('chatWindow').getBoundingClientRect();
    const reply = document.querySelector('.message--reply').getBoundingClientRect();
    return {
      x: Math.round(chat.left), y: Math.round(Math.max(chat.top, reply.top - 12)),
      width: Math.round(chat.width),
      height: Math.round(Math.min(chat.bottom, reply.bottom + 12) - Math.max(chat.top, reply.top - 12)),
    };
  })()`);
  await screenshot('06-chat-reply-closeup.png', { clip: replyClip, delay: 150 });

  // ── 6. 1024 与 640：缩小时不挤压成横向滚动 ─────────────────────────
  await applySceneViaButton('batch');
  await viewport(1024, 900);
  layout = await readLayout();
  review = await readReview();
  check('1024×900：导览让位，两窗仍并排；内容不横向溢出，两个窗口都在屏内',
    !layout.guideVisible && layout.review.width >= 550 && layout.chat.width >= 330
      && layout.review.right <= layout.chat.left && layout.chat.right <= 1024 && layout.review.left >= 0
      && !layout.overflowX && review.counts.batch === 4,
    { review: layout.review, chat: layout.chat, stageColumns: layout.stageColumns, overflowX: layout.overflowX });
  await screenshot('07-dual-1024.png', { delay: 180 });

  await viewport(640, 1000);
  layout = await readLayout();
  review = await readReview();
  check('640×1000：窗口上下堆叠，审阅窗与批注栏仍不横向溢出，会话在下方可滚动到达',
    !layout.overflowX && layout.review.width >= 590 && layout.review.width === layout.chat.width
      && layout.review.left === layout.chat.left && layout.review.bottom < layout.chat.top
      && layout.scrollH > layout.inner[1] && review.counts.notes === 4,
    { review: layout.review, chat: layout.chat, scrollH: layout.scrollH, inner: layout.inner, overflowX: layout.overflowX });
  const fullHeight = layout.scrollH;
  await screenshot('08-narrow-640.png', { clip: { x: 0, y: 0, width: 640, height: fullHeight }, beyond: true, delay: 200 });

  // 恢复桌面并重新从导览 01 开始，后续全部走真实交互。
  await viewport(1440, 1000);
  await applySceneViaButton('mark');
  await waitFor(`document.getElementById('composerText')?.value.length > 0`);
  review = await readReview();
  check('恢复桌面：01 的原位气泡重新出现并自动聚焦 textarea', review.composer.visible && review.composer.active, review.active);

  // ── 7. 真实交互：空内容校验 → 快捷短语 → 第一条批注 ────────────────
  await setTextarea('#composerText', '   ');
  await clickDom('#composer [data-action="add-note"]', 180);
  review = await readReview();
  check('空批注被拦住：气泡不关闭、出现就地错误提示、不污染批注篮',
    review.composer.visible && review.composer.error === '先写一句具体的问题，再标记。'
      && review.counts.notes === 0 && review.counts.batch === 0,
    { error: review.composer.error, counts: review.counts });
  await clickDom('#composer .chip');
  review = await readReview();
  check('快捷短语会填入当前批注气泡，而不是直接发送', review.composer.value === '层级不够清楚' && review.counts.notes === 0, review.composer.value);
  await setTextarea('#composerText', '主标题层级不够清楚，和副标题拉不开。');
  await clickDom('#composer [data-action="add-note"]', 220);
  review = await readReview();
  batch = await readBatch();
  chat = await readChat();
  check('“标记并继续”：第 1 条草稿立即进画布、批注栏和会话批次，原气泡关闭',
    review.counts.notes === 1 && review.counts.pins === 1 && review.counts.batch === 1
      && review.notes[0].number === '1' && review.notes[0].comment === '主标题层级不够清楚，和副标题拉不开。'
      && batch.items[0].text === review.notes[0].comment && batch.submit.text === '提交给 AI · 1'
      && review.composer.hidden === true && !review.composer.visible && review.active.isPin
      && review.live.includes('批注 1 已加入待发送批次'),
    { counts: review.counts, active: review.active, live: review.live, comment: review.notes[0]?.comment });
  const firstNoteId = review.notes[0].id;

  // ── 8. 连续标记：真实鼠标点第二个元素 → 快捷短语 → Ctrl+Enter ────
  await realClick('[data-mark-target="lead"]', 0.38, 0.55);
  review = await readReview();
  check('真实鼠标点“首屏导语”会重新锚定原位气泡，而不是退回单一输入框', review.composer.visible && review.composer.title.includes('批注 · 首屏导语') && review.composer.value === '', review.composer.title);
  await clickDom('#composer .chip');
  await pressKey('Enter', { ctrl: true });
  await waitFor(`document.querySelectorAll('.note-card').length === 2`);
  review = await readReview();
  batch = await readBatch();
  check('连续标记不打断：快捷短语 + Ctrl+Enter 立刻生成第 2 条，编号 2 自动汇入同一批',
    review.counts.notes === 2 && review.counts.pins === 2 && batch.items.length === 2
      && review.notes[1].number === '2' && review.notes[1].label === '首屏导语' && review.notes[1].comment === '导语太长'
      && batch.items[1].text === '导语太长' && batch.submit.text === '提交给 AI · 2'
      && !review.composer.visible && review.active.isPin,
    { counts: review.counts, note: review.notes[1], submit: batch.submit });
  const secondNoteId = review.notes[1].id;

  // ── 9. Esc 放弃半写批注，再重新打开并提交第 3 条 ───────────────────
  await realClick('[data-mark-target="cta"]');
  review = await readReview();
  check('真实鼠标点主行动按钮：气泡改锚到 CTA，不触发页面跳转', review.composer.visible && review.composer.title.includes('批注 · 主行动按钮'), review.composer.title);
  await setTextarea('#composerText', '主行动按钮和背景太接近，第一眼找不到报名入口。');
  await pressKey('Escape');
  review = await readReview();
  check('Esc 放弃半写：不产生第 3 条，焦点回到按钮，已写 2 条不受影响', !review.composer.visible && review.counts.notes === 2 && review.active.markTarget === 'cta', { counts: review.counts, active: review.active });
  await pressKey('Enter');
  await setTextarea('#composerText', '主行动按钮和背景太接近，第一眼找不到报名入口。');
  await pressKey('Enter', { ctrl: true });
  await waitFor(`document.querySelectorAll('.note-card').length === 3`);
  review = await readReview();
  batch = await readBatch();
  check('重新打开并用 Ctrl+Enter 提交第 3 条；三处同步与焦点回到新编号页签',
    review.counts.notes === 3 && review.counts.pins === 3 && batch.items.length === 3
      && review.notes[2].label === '主行动按钮' && review.notes[2].comment.includes('背景太接近')
      && batch.items[2].text === review.notes[2].comment && review.active.isPin,
    { counts: review.counts, active: review.active, third: review.notes[2] });
  const thirdNoteId = review.notes[2].id;

  // ── 10. 删除与定位：编号与引用不变，画布回指仍可用 ────────────────
  await realClick('[data-mark-target="schedule"]', 0.4, 0.3);
  await setTextarea('#composerText', '时间顺序需要调整。');
  await pressKey('Enter', { ctrl: true });
  await waitFor(`document.querySelectorAll('.note-card').length === 4`);
  review = await readReview();
  const fourthNoteId = review.notes[3].id;
  await clickDom(`.note-card[data-note-id=${safeId(fourthNoteId)}] [data-action="delete-note"]`, 200);
  review = await readReview();
  check('删除草稿只移除该条：第 1、2、3 条编号保持不变，不重排编号也不改别的锚点',
    review.counts.notes === 3 && review.counts.pins === 3 && review.notes.map((note) => note.number).join(',') === '1,2,3'
      && review.notes.map((note) => note.label).join('|') === '首屏主标题|首屏导语|主行动按钮'
      && review.notes.some((note) => note.id === firstNoteId),
    { notes: review.notes.map((note) => `${note.number}:${note.label}`) });

  await clickDom(`.pin[data-note-id=${safeId(secondNoteId)}]`, 180);
  review = await readReview();
  check('点画布编号即可回指：第 2 条被选中、导语元素高亮、批注栏同步选卡', review.active.markTarget === 'lead' && review.targeted.includes('lead') && review.notes.find((note) => note.id === secondNoteId)?.selected === true && review.pins.find((pin) => pin.id === secondNoteId)?.pressed === 'true', { active: review.active, targeted: review.targeted });

  // ── 11. 会话区就地编辑：取消不落盘，保存三处同步 ───────────────────
  await clickDom(`.note-card[data-note-id=${safeId(firstNoteId)}] [data-action="edit-note"]`, 220);
  batch = await readBatch();
  review = await readReview();
  check('会话区“编辑”：第 1 条原地展开 textarea，未保存前不能提交；批注栏的卡片仍可读', batch.editing?.value.startsWith('主标题层级不够清楚') && batch.editing.active && batch.submit.disabled === true && review.counts.batch === 3, { edit: batch.editing, submit: batch.submit });
  await setTextarea('#batchEditText', '临时改一句，然后取消。');
  await clickDom('[data-action="cancel-edit"]', 180);
  batch = await readBatch();
  review = await readReview();
  check('取消编辑：会话与批注栏都回到原句，提交恢复可用', !batch.editing && review.notes[0].comment === '主标题层级不够清楚，和副标题拉不开。' && batch.items[0].text === review.notes[0].comment && batch.submit.disabled === false, { cancel: review.notes[0]?.comment, submit: batch.submit });

  const editedFirst = '主标题层级不够清楚，应该和副标题明显拉开。';
  await clickDom(`.note-card[data-note-id=${safeId(firstNoteId)}] [data-action="edit-note"]`, 220);
  await setTextarea('#batchEditText', editedFirst);
  await clickDom('[data-action="save-edit"]', 200);
  batch = await readBatch();
  review = await readReview();
  check('保存编辑：同一条批注的问题描述同步到批注栏和会话批次，只有一个事实来源',
    review.notes[0].comment === editedFirst && batch.items[0].text === editedFirst && !batch.editing
      && review.notes[0].comment === batch.items[0].text && batch.submit.disabled === false,
    { note: review.notes[0]?.comment, batch: batch.items[0]?.text });
  await clickDom(`.note-card[data-note-id=${safeId(firstNoteId)}] [data-action="edit-note"]`, 220);
  await setTextarea('#batchEditText', '   ');
  await clickDom('[data-action="save-edit"]', 180);
  batch = await readBatch();
  check('空修改被拦住：保留编辑态，不把批注清空', Boolean(batch.editing) && batch.editing.error === '批注不能为空，写一句具体的问题。' && batch.editing.value === '   ', batch.editing);
  await clickDom('[data-action="cancel-edit"]', 180);

  // ── 12. 勾选框：排除不删除，只改变本次是否提交 ────────────────────
  await clickDom(`#include-${secondNoteId}`, 220);
  review = await readReview();
  batch = await readBatch();
  check('取消勾选第 2 条：它还在批注栏和画布上（未纳入），只是不跟这一批发送',
    review.notes.find((note) => note.id === secondNoteId)?.status === 'excluded'
      && review.pins.find((pin) => pin.id === secondNoteId)?.status === 'excluded'
      && batch.items.find((item) => item.id === secondNoteId)?.included === false
      && batch.items.find((item) => item.id === secondNoteId)?.excluded === true
      && batch.items.length === 3 && batch.countText === '2 条将提交 · 1 条未纳入'
      && batch.submit.text === '提交给 AI · 2' && batch.submit.disabled === false
      && batch.activeCheckboxId === `include-${secondNoteId}`,
    { notes: review.notes.map((note) => note.status), count: batch.countText, submit: batch.submit, activeCheckbox: batch.activeCheckboxId });

  // ── 13. 集中提交：已发送 2 条冻结，排除的 1 条留下；AI 逐条回复 ─────
  await clickDom('#submitBatch', 170);
  chat = await readChat();
  review = await readReview();
  batch = await readBatch();
  check('集中提交后立即出现已锁定的发送批次：按编号保留 1、3 两条原文，排除的 2 号没有混进去',
    chat.sent.length === 1 && chat.sent[0].items.map((item) => item.id).join(',') === [firstNoteId, thirdNoteId].join(',')
      && chat.sent[0].items.map((item) => item.number).join(',') === '1,3' && chat.sent[0].lock === '已锁定'
      && chat.sent[0].items[0].text === editedFirst && chat.thinking === true
      && review.notes.find((note) => note.id === firstNoteId)?.status === 'sent'
      && review.notes.find((note) => note.id === thirdNoteId)?.status === 'sent'
      && review.notes.find((note) => note.id === secondNoteId)?.status === 'excluded',
    { sent: chat.sent[0]?.items, thinking: chat.thinking, notes: review.notes.map((note) => `${note.number}:${note.status}`) });
  check('发送后冻结：已发送批注没有“编辑 / 删除”入口，批次里也没有输入框；排除的第 2 条仍留在草稿区',
    review.notes.filter((note) => note.status === 'sent').every((note) => !note.buttons.includes('编辑') && !note.buttons.includes('删除'))
      && chat.sent[0].allowsEditing === false && batch.items.length === 1 && batch.items[0].id === secondNoteId
      && batch.items[0].included === false && batch.submit.disabled === true,
    { sentButtons: review.notes.filter((note) => note.status === 'sent').map((note) => note.buttons), batch: batch.items.map((item) => ({ id: item.id, included: item.included })), submit: batch.submit });

  await waitFor(`document.querySelectorAll('.reply-item').length === 2`, 4000);
  review = await readReview();
  chat = await readChat();
  check('AI 回应按发送批次逐条对应：只剩 1、3 两条回复，编号、标签、原文注释关系正确',
    chat.replies.length === 1 && chat.replyItems.map((item) => item.id).join(',') === [firstNoteId, thirdNoteId].join(',')
      && chat.replyItems.map((item) => item.label).join('|') === '首屏主标题|主行动按钮'
      && chat.replyItems.every((item) => item.status === 'waiting' && item.pill === '待你确认')
      && review.notes.find((note) => note.id === secondNoteId)?.status === 'excluded'
      && review.summary.includes('待你确认 2') && review.summary.includes('未纳入 1'),
    { replyItems: chat.replyItems.map((item) => `${item.id}:${item.label}:${item.status}`), summary: review.summary });
  check('AI 已回复不等于已解决：先停在“待你确认”，不自动替用户确认', review.pins.filter((pin) => pin.id !== secondNoteId).every((pin) => pin.status === 'waiting') && chat.replyItems.every((item) => item.status === 'waiting'), review.pins.map((pin) => `${pin.number}:${pin.status}`));

  // ── 14. 定位、确认、重新打开：状态变化回到同一批注 ────────────────
  await clickDom(`.reply-item[data-note-id=${safeId(thirdNoteId)}] .locate`, 200);
  review = await readReview();
  check('点 AI 回复的“定位画布”：焦点与高亮回到 CTA，对应第 3 条编号被选中', review.active.markTarget === 'cta' && review.targeted.includes('cta') && review.notes.find((note) => note.id === thirdNoteId)?.selected === true, { active: review.active, targeted: review.targeted });

  await replyButton(firstNoteId, 'resolve-note');
  review = await readReview();
  chat = await readChat();
  check('在会话回复卡点“确认解决”：第 1 条在画布、批注栏、回复卡三处同时变为已解决，摘要实时更新',
    review.notes.find((note) => note.id === firstNoteId)?.status === 'resolved'
      && review.pins.find((pin) => pin.id === firstNoteId)?.status === 'resolved'
      && chat.replyItems.find((item) => item.id === firstNoteId)?.status === 'resolved'
      && chat.replyItems.find((item) => item.id === firstNoteId)?.pill === '已确认解决'
      && chat.replies[0].summary.includes('1 条已确认') && chat.replies[0].summary.includes('1 条还待你确认')
      && chat.replyItems.find((item) => item.id === firstNoteId)?.buttons.some((button) => button.action === 'reopen-note'),
    { note: review.notes.find((note) => note.id === firstNoteId)?.status, summary: chat.replies[0]?.summary });

  await replyButton(firstNoteId, 'reopen-note');
  review = await readReview();
  chat = await readChat();
  check('误点确认可“重新打开”：回到待你确认，画布页签由勾选恢复为待确认形状，ID 与编号不变', review.notes.find((note) => note.id === firstNoteId)?.status === 'waiting' && review.pins.find((pin) => pin.id === firstNoteId)?.status === 'waiting' && chat.replyItems.find((item) => item.id === firstNoteId)?.status === 'waiting' && review.notes.find((note) => note.id === firstNoteId)?.number === '1', { status: review.notes.find((note) => note.id === firstNoteId)?.status });

  await noteButton(thirdNoteId, 'resolve-note');
  await noteButton(firstNoteId, 'resolve-note');
  review = await readReview();
  chat = await readChat();
  check('批注栏的“确认解决”走同一条状态迁移；两条都确认后，回复卡显示“全部确认”且两个页签都带勾',
    review.notes.find((note) => note.id === firstNoteId)?.status === 'resolved'
      && review.notes.find((note) => note.id === thirdNoteId)?.status === 'resolved'
      && chat.replies[0].pill === '全部确认' && chat.replies[0].summary.includes('这 2 条批注都已由你确认解决')
      && review.pins.filter((pin) => pin.id !== secondNoteId).every((pin) => pin.status === 'resolved')
      && review.summary.includes('已解决 2') && review.summary.includes('未纳入 1'),
    { summary: review.summary, replySummary: chat.replies[0]?.summary, replyPill: chat.replies[0]?.pill });

  // ── 15. 继续下一批：把之前排除的 2 号重新纳入并提交，编号不重置 ─────
  await clickDom(`#include-${secondNoteId}`, 120);
  batch = await readBatch();
  check('上一批处理完后，之前排除的 2 号仍可重新纳入，并带着原编号进入下一批', batch.submit.disabled === false && batch.submit.text === '提交给 AI · 1' && batch.items[0].number === '2' && batch.items[0].text === '导语太长', { submit: batch.submit, item: batch.items[0] });
  await clickDom('#submitBatch', 150);
  await waitFor(`document.querySelectorAll('.message--batch').length === 2 && document.querySelectorAll('.reply-item').length === 3`, 4000);
  review = await readReview();
  chat = await readChat();
  check('追加下一批：发送批次累计 2 个、回复累计 3 条，新回复仍是 2 号而不是重新编号成 1 号',
    chat.sent.length === 2 && chat.sent[1].items.length === 1 && chat.sent[1].items[0].id === secondNoteId && chat.sent[1].items[0].number === '2'
      && chat.replyItems.length === 3 && chat.replyItems[2].id === secondNoteId && chat.replyItems[2].label === '首屏导语' && chat.replyItems[2].status === 'waiting'
      && review.notes.find((note) => note.id === secondNoteId)?.status === 'waiting'
      && review.pins.map((pin) => pin.status).join(',') === 'resolved,waiting,resolved',
    { sentBatches: chat.sent.map((item) => item.items.map((inner) => inner.number)), replyItems: chat.replyItems.map((item) => `${item.id}:${item.status}`), pins: review.pins.map((pin) => pin.status) });

  // ── 16. 静态无障碍与全程异常 ──────────────────────────────────────
  const a11y = await evaluate(`(() => {
    const norm = (text) => String(text ?? '').replace(/\\s+/g, ' ').trim();
    const unnamedButtons = [...document.querySelectorAll('button')].filter((button) => !norm(button.innerText || button.getAttribute('aria-label') || button.getAttribute('title'))).length;
    const unnamedFields = [...document.querySelectorAll('textarea, input')].filter((field) => !(field.getAttribute('aria-label') || field.labels?.length || field.getAttribute('aria-labelledby'))).length;
    const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
    const duplicateIds = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
    const live = document.getElementById('liveRegion');
    return {
      unnamedButtons, unnamedFields, duplicateIds,
      live: live.getAttribute('aria-live') === 'polite' && live.getAttribute('aria-atomic') === 'true',
      landmarks: { main: document.querySelectorAll('main').length, labelledAsides: [...document.querySelectorAll('aside')].filter((el) => el.hasAttribute('aria-label')).length },
      skipLink: norm(document.querySelector('.skip-link').textContent),
    };
  })()`);
  check('无障碍底座：按钮与输入都有可访问名称、没有重复 ID、live region 与跳转链接存在',
    a11y.unnamedButtons === 0 && a11y.unnamedFields === 0 && a11y.duplicateIds.length === 0 && a11y.live && a11y.landmarks.main === 1 && a11y.landmarks.labelledAsides >= 2 && a11y.skipLink === '跳到审阅窗', a11y);

  check('全程没有页面脚本异常、资源加载错误或未处理的 Promise 拒绝', runtimeErrors.length === 0, runtimeErrors);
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
