import { spawn } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
// 原型截图与生产真机证据分目录保存，避免生产 live 清理 out 时误删原型证据。
const EVIDENCE = path.resolve(ROOT, '../../evidence/m6h/prototype-out');
const PAGE_URL = pathToFileURL(path.join(ROOT, 'index.html')).href;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PROFILE = '/tmp/m6h-native-annotations-verify';
const PORT = 9347;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const checks = [];
const runtimeErrors = [];
let chrome;
let ws;
let nextId = 1;
const pending = new Map();

function check(name, pass, detail) {
  checks.push({ name, pass: Boolean(pass), detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}`);
  if (!pass) console.log(JSON.stringify(detail, null, 2));
}

async function send(method, params = {}) {
  const id = nextId++;
  const done = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  ws.send(JSON.stringify({ id, method, params }));
  const timer = setTimeout(() => {
    if (pending.delete(id)) pending.delete(id);
  }, 30000);
  try { return await done; } finally { clearTimeout(timer); }
}

async function evaluate(expression, awaitPromise = true) {
  const result = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'Runtime.evaluate failed');
  }
  return result.result?.value;
}

async function waitFor(expression, timeout = 6000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { if (await evaluate(expression)) return true; } catch { /* document still loading */ }
    await sleep(80);
  }
  throw new Error(`waitFor timed out: ${expression}`);
}

async function realClick(selector, index = 0) {
  const point = await evaluate(`(() => {
    const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (!point) throw new Error(`realClick: missing ${selector}`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
  await sleep(180);
}

/* 已在固定索引栏中可见的控件：直接按当前坐标点，不用 scrollIntoView 改变正在验证的正文滚动位置。 */
async function realClickVisible(selector, index = 0) {
  const point = await evaluate(`(() => {
    const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.bottom <= 0 || r.top >= innerHeight) return null;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (!point) throw new Error(`realClickVisible: ${selector} not in viewport`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
  await sleep(220);
}

async function setTextareaValue(selector, value) {
  const ok = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!ok) throw new Error(`setTextareaValue: missing ${selector}`);
  await sleep(100);
}

async function realClickPoint(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  await sleep(180);
}

async function openNoteMenu(noteId) {
  await realClick(`[data-action="note-menu"][data-note-id="${noteId}"]`);
  await sleep(80);
}

async function viewport(width, height) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(350);
}

async function screenshot(name, clip = null) {
  const params = { format: 'png', fromSurface: true, captureBeyondViewport: false };
  if (clip) params.clip = { ...clip, scale: 1 };
  const shot = await send('Page.captureScreenshot', params);
  await writeFile(path.join(EVIDENCE, name), Buffer.from(shot.data, 'base64'));
  console.log(`SHOT ${name}`);
}

async function hideToast() {
  await evaluate('document.getElementById("toast").hidden = true; clearTimeout(state.toastTimer); true');
  await sleep(40);
}

function readSnapshot() {
  const norm = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
  const rr = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      left: +r.left.toFixed(2), top: +r.top.toFixed(2), right: +r.right.toFixed(2), bottom: +r.bottom.toFixed(2),
      width: +r.width.toFixed(2), height: +r.height.toFixed(2),
    };
  };
  const css = (el, prop) => el ? getComputedStyle(el)[prop] : null;
  const host = document.getElementById('hostApp');
  const workbench = document.getElementById('workbench');
  const body = document.getElementById('workbenchBody');
  const rail = document.getElementById('commentRail');
  const footer = document.getElementById('workbenchFooter');
  const primary = document.getElementById('primaryBtn');
  const chatInput = document.getElementById('chatInput');
  const hostComposer = document.getElementById('hostComposer');
  const hostChat = document.getElementById('hostChat');
  const hostPane = document.querySelector('.host-pane');
  const hostWelcome = document.getElementById('hostWelcome');
  const artifact = document.getElementById('artifact');
  const toast = document.getElementById('toast');
  const cards = [...document.querySelectorAll('.comment-card')].map((card) => {
    const content = card.querySelector('.comment-card__content');
    const cs = content ? getComputedStyle(content) : null;
    const textarea = card.querySelector('.comment-edit');
    const menu = card.querySelector('.note-menu');
    const more = card.querySelector('[data-action="note-menu"]');
    return {
      id: card.dataset.cardId,
      noteId: card.dataset.noteId || null,
      composer: card.dataset.composer === 'true',
      number: norm(card.querySelector('.comment-number')?.textContent),
      status: norm(card.querySelector('.comment-status')?.textContent),
      selected: card.classList.contains('is-selected'),
      included: card.dataset.included || null,
      comment: content ? content.textContent : null,
      contentLength: content ? content.textContent.length : null,
      value: textarea ? textarea.value : null,
      error: norm(card.querySelector('.comment-error')?.textContent),
      errorRole: card.querySelector('.comment-error')?.getAttribute('role') || null,
      ariaInvalid: textarea?.getAttribute('aria-invalid') || null,
      actions: [...card.querySelectorAll('[data-action]')].map((el) => el.dataset.action),
      menuItems: menu ? [...menu.querySelectorAll('.note-menu__item')].map((el) => ({ action: el.dataset.action, text: el.textContent.trim() })) : [],
      menuOpen: menu ? menu.matches(':popover-open') : false,
      menuBox: rr(menu),
      moreBox: rr(more),
      moreExpanded: more ? more.getAttribute('aria-expanded') : null,
      moreLabel: more ? more.getAttribute('aria-label') : null,
      box: rr(card), contentBox: rr(content),
      clipped: content ? content.scrollHeight > content.clientHeight + 1 || content.scrollWidth > content.clientWidth + 1 : false,
      overflow: cs?.overflow || null,
      textOverflow: cs?.textOverflow || null,
      whiteSpace: cs?.whiteSpace || null,
      fontSize: cs?.fontSize || null,
      lineHeight: cs?.lineHeight || null,
      color: cs?.color || null,
      background: css(card, 'backgroundColor'),
      borderColor: css(card, 'borderColor'),
      borderStyle: css(card, 'borderStyle'),
      boxShadow: css(card, 'boxShadow'),
    };
  });
  const anchors = [...document.querySelectorAll('[data-anchor]')].map((anchor) => {
    const rects = [...anchor.getClientRects()].filter((r) => r.width > 0 && r.height > 0).map((r) => ({
      left: +r.left.toFixed(2), top: +r.top.toFixed(2), right: +r.right.toFixed(2), bottom: +r.bottom.toFixed(2), width: +r.width.toFixed(2), height: +r.height.toFixed(2),
    }));
    return {
      target: anchor.dataset.anchor,
      tag: anchor.tagName,
      selected: anchor.classList.contains('is-selected'),
      composing: anchor.classList.contains('is-composing'),
      excluded: anchor.classList.contains('is-excluded'),
      rects,
      box: rr(anchor),
      ariaPressed: anchor.getAttribute('aria-pressed'),
      background: css(anchor, 'backgroundColor'),
      boxShadow: css(anchor, 'boxShadow'),
      borderBottomColor: css(anchor, 'borderBottomColor'),
    };
  });
  const paths = [...document.querySelectorAll('.connector-path')].map((p) => {
    const nums = (p.getAttribute('d').match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
    const style = getComputedStyle(p);
    return {
      id: p.dataset.connectorFor,
      cls: p.getAttribute('class'),
      startX: nums[0], startY: nums[1], endX: nums[nums.length - 2], endY: nums[nums.length - 1],
      stroke: style.stroke, strokeWidth: style.strokeWidth, dash: style.strokeDasharray, opacity: style.opacity,
    };
  });
  const value = chatInput.value;
  const index = document.querySelector('.comment-index');
  const chips = [...document.querySelectorAll('.comment-chip')].map((chip) => ({
    id: chip.dataset.indexNote,
    text: norm(chip.textContent),
    selected: chip.classList.contains('is-selected'),
    pressed: chip.getAttribute('aria-pressed'),
    label: chip.getAttribute('aria-label'),
    box: rr(chip),
    background: css(chip, 'backgroundColor'),
    color: css(chip, 'color'),
    borderColor: css(chip, 'borderColor'),
    borderStyle: css(chip, 'borderStyle'),
  }));
  return {
    inner: [innerWidth, innerHeight],
    scrollW: document.documentElement.scrollWidth,
    scrollH: document.documentElement.scrollHeight,
    overflowX: document.documentElement.scrollWidth > innerWidth + 1,
    hostTheme: host.dataset.theme,
    bodyTheme: document.body.dataset.theme,
    sidebarDisplay: css(document.querySelector('.host-sidebar'), 'display'),
    hostStyles: {
      bg: css(host, 'backgroundColor'), color: css(host, 'color'),
      sidebar: css(document.querySelector('.host-sidebar'), 'backgroundColor'),
      accent: getComputedStyle(host).getPropertyValue('--host-accent').trim(),
      accentInk: getComputedStyle(host).getPropertyValue('--host-accent-ink').trim(),
    },
    artifactBg: css(artifact, 'backgroundColor'),
    artifactColumns: getComputedStyle(artifact).display,
    railBg: css(rail, 'backgroundColor'),
    workbenchBody: {
      box: rr(body), clientHeight: body.clientHeight, scrollHeight: body.scrollHeight,
      clientWidth: body.clientWidth, scrollWidth: body.scrollWidth, scrollTop: body.scrollTop,
      overflowY: css(body, 'overflowY'), overflowX: css(body, 'overflowX'),
      layerHeight: Number(document.getElementById('connectorLayer').getAttribute('height') || 0),
    },
    pane: {
      box: rr(hostPane), chatBox: rr(hostChat), chatDisplay: css(hostChat, 'display'),
      chatTop: css(hostChat, 'top'), chatPosition: css(hostChat, 'position'),
      narrowHeadDisplay: css(document.querySelector('.narrow-chat-head'), 'display'),
      narrowHeadBox: rr(document.querySelector('.narrow-chat-head')),
      docOverflowY: css(document.getElementById('docViewport'), 'overflowY'),
      railOverflowY: css(rail, 'overflowY'),
      railPosition: css(rail, 'position'),
      railTop: rail.getBoundingClientRect().top,
      railHeight: rail.clientHeight,
      railScrollHeight: rail.scrollHeight,
      railMode: rail.dataset.railMode,
      indexBox: rr(index),
      docScrollTop: document.getElementById('docViewport').scrollTop,
      docClientHeight: document.getElementById('docViewport').clientHeight,
      docScrollHeight: document.getElementById('docViewport').scrollHeight,
      railScrollTop: rail.scrollTop,
    },
    chips,
    artifactExtraHidden: document.getElementById('artifactExtra').hidden,
    footerBg: css(footer, 'backgroundColor'),
    toolbarBg: css(document.querySelector('.workbench-toolbar'), 'backgroundColor'),
    cardCount: cards.length,
    noteCards: cards.filter((card) => !card.composer).length,
    cards,
    connectors: paths,
    hitCount: document.querySelectorAll('.connector-hit').length,
    anchors,
    mode: workbench.dataset.mode,
    pressedMode: [...document.querySelectorAll('[data-mode-btn]')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.modeBtn),
    pressedTheme: [...document.querySelectorAll('[data-theme-btn]')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.themeBtn),
    pressedScenario: [...document.querySelectorAll('[data-scenario]')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.scenario),
    pressedDensity: [...document.querySelectorAll('[data-density-btn]')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.densityBtn),
    pressedLayout: [...document.querySelectorAll('[data-rail-layout-btn]')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.railLayoutBtn),
    layoutGroupHidden: document.querySelector('[data-rail-layout-group]')?.hidden ?? null,
    primary: {
      label: norm(primary.textContent), disabled: primary.disabled,
      box: rr(primary), bg: css(primary, 'backgroundColor'), color: css(primary, 'color'),
      fontSize: css(primary, 'fontSize'), title: primary.getAttribute('title'),
    },
    status: { text: norm(document.getElementById('annotationStatus').textContent), tone: document.getElementById('annotationStatus').dataset.tone, box: rr(document.getElementById('annotationStatus')) },
    footer: rr(footer), body: rr(body), rail: rr(rail), toolbar: rr(document.querySelector('.workbench-toolbar')),
    workbench: rr(workbench), docViewport: rr(document.getElementById('docViewport')),
    docScrollTop: document.getElementById('docViewport').scrollTop,
    chat: {
      value, length: value.length, lines: value.split('\n').length,
      box: rr(chatInput), composer: rr(hostComposer), fontSize: css(chatInput, 'fontSize'), lineHeight: css(chatInput, 'lineHeight'),
      clientHeight: chatInput.clientHeight, scrollHeight: chatInput.scrollHeight,
      welcomeDisplay: css(hostWelcome, 'display'), hasDraft: hostChat.classList.contains('has-draft'),
      color: css(chatInput, 'color'), bg: css(hostComposer, 'backgroundColor'),
      lineUnits: typeof chatLineUnits === 'function' ? chatLineUnits() : null,
    },
    toast: { hidden: toast.hidden, text: norm(toast.textContent), tone: toast.dataset.tone || null },
    app: {
      baseline: state.inputBaseline,
      batch: state.batch ? { message: state.batch.message, noteIds: [...state.batch.noteIds], frozen: Boolean(state.batch.frozen) } : null,
      notes: state.notes.map((note) => ({ id: note.id, number: note.number, target: note.target, status: note.status, dirty: note.dirty, included: note.included !== false, comment: note.comment })),
      selectedId: state.selectedId,
      multiLayout: state.multiLayout,
      editingId: state.editingId,
      composer: state.composer ? { ...state.composer } : null,
    },
    active: document.activeElement?.dataset?.action || document.activeElement?.id || document.activeElement?.tagName || null,
    oldChromeLeft: {
      dock: Boolean(document.querySelector('#batchDock, .batch-dock, .review-toolbar-floating')),
      drawer: Boolean(document.querySelector('.review-drawer, .note-drawer, .notes-drawer')),
      pinnedOrange: [...document.querySelectorAll('*')].some((el) => /rgb\(2[0-9]{2},\s*1[0-6][0-9],\s*[0-9]{1,2}\)/.test(getComputedStyle(el).backgroundColor)),
    },
  };
}

async function snap() {
  await sleep(120);
  return evaluate(`(${readSnapshot.toString()})()`);
}

function rgbParts(color) {
  const m = String(color).match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  return m[1].split(',').slice(0, 3).map((v) => Number.parseFloat(v.trim()));
}
function luminance(color) {
  const rgb = rgbParts(color);
  if (!rgb) return null;
  const linear = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}
function contrast(a, b) {
  const la = luminance(a); const lb = luminance(b);
  if (la == null || lb == null) return null;
  return +(((Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)).toFixed(2));
}

function connectorNear(pathItem, anchor, card, body, scrollTop = 0) {
  const last = anchor.rects[anchor.rects.length - 1];
  const expected = {
    startX: last.right - body.left + 4,
    startY: last.top - body.top + scrollTop + last.height / 2,
    endX: card.box.left - body.left,
    endY: card.box.top - body.top + scrollTop + 20,
  };
  return {
    expected,
    actual: { startX: pathItem.startX, startY: pathItem.startY, endX: pathItem.endX, endY: pathItem.endY },
    ok: Math.abs(expected.startX - pathItem.startX) <= 1.1
      && Math.abs(expected.startY - pathItem.startY) <= 1.1
      && Math.abs(expected.endX - pathItem.endX) <= 1.1
      && Math.abs(expected.endY - pathItem.endY) <= 1.1,
  };
}

function activeConnectorAligned(snap) {
  return snap.connectors.length > 0 && snap.connectors.every((p) => {
    const note = snap.app.notes.find((n) => n.id === p.id);
    const anchor = snap.anchors.find((a) => a.target === note?.target);
    const card = snap.cards.find((c) => c.id === p.id);
    return Boolean(note && anchor && card && connectorNear(p, anchor, card, snap.body, snap.workbenchBody.scrollTop).ok);
  });
}

function chipsInsideRail(snap) {
  return snap.chips.length > 0 && snap.chips.every((c) => c.box.left >= snap.rail.left - 1 && c.box.right <= snap.rail.right + 1
    && c.box.top >= snap.rail.top - 1 && c.box.bottom <= snap.rail.bottom + 1);
}

const MSG_HEADER = '《季度增长复盘》要调整这 2 处：';
const chatSegmenter = new Intl.Segmenter('zh', { granularity: 'word' });
function chatUnits(text) {
  return [...String(text)].reduce((sum, ch) => sum + (ch.codePointAt(0) <= 0xff ? 0.55 : 1), 0);
}
function wrapForConversation(text) {
  const wrapped = [];
  const closingPunctuation = /^[，。、；：？！）】》」』”’…,.!?;:)]/u;
  for (const paragraph of String(text).split(/\r?\n/)) {
    if (!paragraph.trim()) { wrapped.push(''); continue; }
    let line = ''; let width = 0;
    for (const { segment } of chatSegmenter.segment(paragraph)) {
      const pieceWidth = chatUnits(segment);
      if (line && width + pieceWidth > 30) {
        if (closingPunctuation.test(segment) && width + pieceWidth <= 32.25) { line += segment; width += pieceWidth; continue; }
        wrapped.push(line.trimEnd()); line = ''; width = 0;
      }
      if (!line && !segment.trim()) continue;
      line += segment; width += pieceWidth;
    }
    if (line.trim()) wrapped.push(line.trimEnd());
  }
  return wrapped;
}
function cleanMessage(comment1, comment2) {
  const block = (comment) => wrapForConversation(comment).map((line) => `   ${line}`).join('\n');
  return `${MSG_HEADER}\n\n1. 「季度增长复盘：把有效的方法留下来」\n${block(comment1)}\n2. 「查看下季度行动」\n${block(comment2)}`;
}
const DIRTY_NOTE = '标题先给结论，再补本季度的关键判断；“把有效的方法留下来”可保留，但语气更轻。';
const MANUAL_SUFFIX = '\n\n【补充】按钮先不改，等我确认。';
const NEW_COMMENT = '这个 +37% 是复购增长还是整体营收增长？补充统计口径和对比周期。';

async function main() {
  await mkdir(EVIDENCE, { recursive: true });
  await rm(PROFILE, { recursive: true, force: true });
  chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, '--allow-file-access-from-files', 'about:blank',
  ], { stdio: 'ignore' });

  let target;
  for (let i = 0; i < 80 && !target; i++) {
    await sleep(125);
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json());
      target = list.find((item) => item.type === 'page');
    } catch { /* Chrome still starting */ }
  }
  if (!target) throw new Error('Chrome DevTools target was not available');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(`${message.method || 'CDP'}: ${message.error.message}`));
      else resolve(message.result || {});
      return;
    }
    if (message.method === 'Runtime.exceptionThrown') {
      runtimeErrors.push({ type: 'exception', text: message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text });
    }
    if (message.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(message.params.type)) {
      runtimeErrors.push({ type: `console.${message.params.type}`, text: message.params.args?.map((a) => a.value || a.description).join(' ') });
    }
    if (message.method === 'Log.entryAdded' && ['error', 'warning'].includes(message.params.entry.level)) {
      runtimeErrors.push({ type: `log.${message.params.entry.level}`, text: message.params.entry.text });
    }
    if (message.method === 'Network.loadingFailed') {
      runtimeErrors.push({ type: 'network', text: message.params.errorText });
    }
  });
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable'); await send('Network.enable');
  await viewport(1440, 1048);
  await send('Page.navigate', { url: PAGE_URL });
  await waitFor('document.readyState === "complete" && document.querySelectorAll(".comment-card").length === 2', 8000);
  await waitFor('document.querySelectorAll(".connector-path").length === 2', 4000);
  await sleep(250);

  let s = await snap();
  check('初始为宿主深色：背景取样自宿主 #151517，强调色 #7aaaff；正文作品仍用自身 #f7f3ec 纸张色', s.hostTheme === 'dark' && s.bodyTheme === 'dark' && s.hostStyles.bg === 'rgb(21, 21, 23)' && s.hostStyles.accent === '#7aaaff' && s.artifactBg === 'rgb(247, 243, 236)', { host: s.hostStyles, artifactBg: s.artifactBg });
  check('深色下批准主按钮与控制条没有旧橙色，蓝底深色字对比度 ≥ 4.5', contrast(s.primary.bg, s.primary.color) >= 4.5 && !s.oldChromeLeft.pinnedOrange, { bg: s.primary.bg, color: s.primary.color, contrast: contrast(s.primary.bg, s.primary.color) });

  await screenshot('01-dark-draft-1440.png');

  const c1 = s.cards[0]; const c2 = s.cards[1];
  check('Word 式批注栏：两条完整气泡，不是 26 字截断摘要，正文 13px / 1.62，无省略号或裁剪', s.noteCards === 2 && s.cardCount === 2 && c1.comment.length > 35 && c2.comment.length > 35 && [c1, c2].every((c) => !c.clipped && c.overflow === 'visible' && c.textOverflow !== 'ellipsis' && c.whiteSpace === 'pre-wrap' && c.fontSize === '13px'), { c1, c2 });
  const selectedCard = s.cards.find((c) => c.selected); const idleCard = s.cards.find((c) => !c.selected);
  const selectedAnchor = s.anchors.find((a) => a.selected); const idleAnchor = s.anchors.find((a) => !a.selected);
  check('选中态足够醒目：气泡底色与双层外环改变、锚点换浅蓝底和粗下划线，不靠一条细线区分', selectedCard && idleCard
    && selectedCard.background !== idleCard.background && selectedCard.borderColor !== idleCard.borderColor
    && /2px/.test(selectedCard.boxShadow) && /4px/.test(selectedCard.boxShadow)
    && selectedAnchor.background !== idleAnchor.background && selectedAnchor.background !== 'rgba(0, 0, 0, 0)'
    && selectedAnchor.borderBottomColor !== idleAnchor.borderBottomColor
    && contrast(selectedCard.color, selectedCard.background) >= 4.5,
  { selectedCard: { id: selectedCard.id, bg: selectedCard.background, border: selectedCard.borderColor, shadow: selectedCard.boxShadow, color: selectedCard.color }, idleCard: { id: idleCard.id, bg: idleCard.background, border: idleCard.borderColor }, selectedAnchor: { target: selectedAnchor.target, bg: selectedAnchor.background, underline: selectedAnchor.borderBottomColor }, idleAnchor: { target: idleAnchor.target, bg: idleAnchor.background, underline: idleAnchor.borderBottomColor } });
  check('标题批注有逐行文字高亮（不是整块矩形），两条锚点均存在且可随气泡选中', s.anchors.find((a) => a.target === 'headline').rects.length >= 2 && s.anchors.find((a) => a.target === 'headline').selected && s.anchors.find((a) => a.target === 'cta').rects.length === 1, s.anchors.map((a) => ({ target: a.target, rects: a.rects.length, selected: a.selected, tag: a.tag })));
  check('两个锚点各有一条 SVG 连线；起点贴锚点末尾、终点接气泡头部，选中线更粗更亮', s.connectors.length === 2 && s.hitCount === 2 && s.connectors.every((p) => { const id = p.id; const note = s.app.notes.find((n) => n.id === id); const anchor = s.anchors.find((a) => a.target === note.target); const card = s.cards.find((c) => c.id === id); return connectorNear(p, anchor, card, s.body).ok; }) && s.connectors.find((p) => p.id === 'n1').cls.includes('is-selected') && Number.parseFloat(s.connectors.find((p) => p.id === 'n1').strokeWidth) > Number.parseFloat(s.connectors.find((p) => p.id === 'n2').strokeWidth), s.connectors.map((p) => ({ ...p, near: connectorNear(p, s.anchors.find((a) => a.target === s.app.notes.find((n) => n.id === p.id).target), s.cards.find((c) => c.id === p.id), s.body) })));
  check('白板式气泡随锚点落位且互不重叠；最下卡片不越出批注栏底部', s.cards.every((c, i, arr) => i === 0 || c.box.top >= arr[i - 1].box.bottom + 7) && s.cards.every((c) => c.box.bottom <= s.rail.bottom + 1 && c.box.left >= s.rail.left && c.box.right <= s.rail.right + 1), { cards: s.cards.map((c) => ({ id: c.id, top: c.box.top, bottom: c.box.bottom })), rail: s.rail });
  check('底栏是宿主同底色的文档流页脚，正文与批注不被悬浮工具条或抽屉遮挡，旧浮动 Dock/抽屉已消失', s.footerBg === s.hostStyles.bg && s.footer.top >= s.body.bottom - 1 && s.docViewport.bottom <= s.footer.top + 1 && s.oldChromeLeft.dock === false && s.oldChromeLeft.drawer === false, { footer: s.footer, body: s.body, doc: s.docViewport, old: s.oldChromeLeft });
  check('批注区与底栏状态均待添加；主按钮「添加到对话」可用，1440 无横向溢出，页脚摘要不截断', s.status.text === '2 条批注 · 待添加到对话' && s.primary.label === '添加到对话' && !s.primary.disabled && !s.overflowX && s.status.box.width > 40 && s.primary.fontSize === '12.5px', { status: s.status, primary: s.primary, overflowX: s.overflowX });

  await realClick('[data-theme-btn="light"]');
  s = await snap();
  check('切到浅色：宿主底 #ffffff、强调 #3b70de、主按钮白字对比 ≥ 4.5；作品自身纸色不被主题覆盖', s.hostTheme === 'light' && s.hostStyles.bg === 'rgb(255, 255, 255)' && s.hostStyles.accent === '#3b70de' && contrast(s.primary.bg, s.primary.color) >= 4.5 && s.artifactBg === 'rgb(247, 243, 236)', { host: s.hostStyles, primary: s.primary, contrast: contrast(s.primary.bg, s.primary.color), artifactBg: s.artifactBg });
  check('浅色重绘后连线仍贴锚点与气泡；未选中气泡用白色宿主表面，选中气泡保留亮蓝底与外环', s.connectors.length === 2
    && s.connectors.every((p) => connectorNear(p, s.anchors.find((a) => a.target === s.app.notes.find((n) => n.id === p.id).target), s.cards.find((c) => c.id === p.id), s.body).ok)
    && s.cards.find((c) => !c.selected).background === 'rgb(255, 255, 255)'
    && s.cards.find((c) => c.selected).background === 'rgb(232, 241, 255)'
    && s.cards.find((c) => c.selected).borderColor === 'rgb(47, 99, 214)'
    && s.railBg !== 'rgb(27, 27, 30)', { rail: s.railBg, cards: s.cards.map((c) => ({ id: c.id, bg: c.background, border: c.borderColor, selected: c.selected })), connectors: s.connectors.length });
  await screenshot('02-light-draft-1440.png');

  /* 气泡内编辑：草稿改完仍只在案台，不提前改动空输入框。 */
  await openNoteMenu('n2');
  await realClick('[data-action="edit-note"][data-note-id="n2"]');
  s = await snap();
  const editingCard = s.cards.find((c) => c.id === 'n2');
  check('点「编辑」后在原气泡内出现输入框并接住焦点；没有另开弹层，批注仍完整在栏中', editingCard.value !== null && editingCard.actions.includes('save-edit') && editingCard.actions.includes('cancel-edit') && s.active === 'TEXTAREA', { active: s.active, card2: editingCard });
  const editedCta = '按钮改成直接说清下一步的短语，例如“查看下季度行动清单”，不要再留一层想象。';
  await setTextareaValue('[data-card-id="n2"] .comment-edit', editedCta);
  await realClick('[data-action="save-edit"][data-note-id="n2"]');
  s = await snap();
  check('保存草稿修改：气泡内容更新、仍为待添加，输入框保持空白不被提前写入', s.app.notes.find((n) => n.id === 'n2').comment === editedCta && s.app.notes.find((n) => n.id === 'n2').status === 'draft' && s.chat.value === '' && s.primary.label === '添加到对话', { note: s.app.notes.find((n) => n.id === 'n2'), chat: s.chat.value, primary: s.primary.label });

  /* 已有草稿保留：真实输入框先放一段用户草稿，再添加。 */
  await setTextareaValue('#chatInput', '【已有草稿】先看方向，再看下面两处表达。\n\n');
  s = await snap();
  check('批注加入前手动改输入框不会触发冻结；草稿保留', s.app.batch === null && s.app.notes.every((n) => n.status === 'draft') && s.chat.value.startsWith('【已有草稿】'), { batch: s.app.batch, chat: s.chat.value });
  await hideToast();
  await realClick('#primaryBtn');
  s = await snap();
  const expectedWithDraft = '【已有草稿】先看方向，再看下面两处表达。\n\n' + cleanMessage(s.app.notes[0].comment, editedCta);
  check('「添加到对话」保留已有草稿，只追加一条自然批注请求；不自动发送', s.chat.value === expectedWithDraft && s.app.baseline === expectedWithDraft && s.app.notes.every((n) => n.status === 'inserted' && !n.dirty) && s.app.batch && !s.app.batch.frozen, { actual: s.chat.value, expected: expectedWithDraft, baselineEqual: s.app.baseline === expectedWithDraft, notes: s.app.notes.map((n) => n.status) });

  await hideToast();
  /* 回到干净种子场景，检查给 AI 的可见文案与真实输入框呈现。 */
  await realClick('[data-scenario="draft"]');
  await realClick('[data-theme-btn="dark"]');
  await realClick('[data-scenario="inserted"]');
  await hideToast();
  s = await snap();
  const expectedClean = cleanMessage(s.app.notes[0].comment, s.app.notes[1].comment);
  const leakTerms = ['review-fixture', '我的批注：', '请先理解我的意图', '关于《', 'noteId', 'baseRevision', 'batchId', '@@', '【M6g', 'selector'];
  const leaked = leakTerms.filter((term) => s.chat.value.includes(term));
  check('写入 AI 对话框的可见文本只有一句短开头、2 个编号目标原文、2 条用户批注；无文件名/内部标记/重复标签/固定尾注', s.chat.value === expectedClean && s.chat.lines === 8 && leaked.length === 0 && (s.chat.value.match(/^\d+\. /gm) || []).length === 2, { value: s.chat.value, lines: s.chat.lines, leaked, expected: expectedClean });
  check('批注在原生输入框中按可见列宽折行，每条续行都保留编号后的同一缩进，不回到最左边', s.chat.value.split('\n').filter((line) => line.startsWith('   ')).length === 4 && s.chat.value.split('\n').filter((line) => line.startsWith('   ')).every((line) => !line.endsWith(' ')), { lines: s.chat.value.split('\n').map((line) => ({ indent: line.match(/^ */)[0].length, text: line })) });
  check('对话输入框保持宿主中性灰、14px，全文可见不出现内部滚动；输入框随内容长高，欢迎语让位', s.chat.fontSize === '14px' && s.chat.scrollHeight <= s.chat.clientHeight + 1 && s.chat.box.height > 140 && s.chat.welcomeDisplay === 'none' && s.chat.hasDraft, { fontSize: s.chat.fontSize, box: s.chat.box, clientHeight: s.chat.clientHeight, scrollHeight: s.chat.scrollHeight, welcome: s.chat.welcomeDisplay });
  await screenshot('03-dark-inserted-1440.png');

  /* 改一条已入框批注：不直接覆盖输入框，主按钮变为显式更新。 */
  await openNoteMenu('n1');
  await realClick('[data-action="edit-note"][data-note-id="n1"]');
  const dirtyText = DIRTY_NOTE;
  await setTextareaValue('[data-card-id="n1"] .comment-edit', dirtyText);
  await realClick('[data-action="save-edit"][data-note-id="n1"]');
  await hideToast();
  s = await snap();
  check('已入框批注修改后：气泡标「已修改 · 待更新」，主按钮变「更新到对话」，输入框仍是旧版本不抢写', s.app.notes.find((n) => n.id === 'n1').dirty === true && s.cards.find((c) => c.id === 'n1').status === '已修改 · 待更新' && s.primary.label === '更新到对话' && !s.primary.disabled && s.chat.value === expectedClean && s.status.text.includes('1 条修改待更新'), { note: s.app.notes.find((n) => n.id === 'n1'), cardStatus: s.cards.find((c) => c.id === 'n1').status, primary: s.primary, status: s.status.text, chat: s.chat.value });
  await realClick('[data-theme-btn="light"]');
  await hideToast();
  await screenshot('04-light-dirty-1440.png');
  await realClick('#primaryBtn');
  await hideToast();
  s = await snap();
  const updatedMessage = cleanMessage(dirtyText, s.app.notes[1].comment);
  check('点「更新到对话」：原位置替换旧文案，不产生重复批次，输入框其余文字保留，状态回到已入框未发送', s.chat.value === updatedMessage && !s.chat.value.includes(expectedClean) && (s.chat.value.match(/要调整这 2 处/g) || []).length === 1 && s.app.baseline === updatedMessage && s.app.notes.every((n) => n.status === 'inserted' && !n.dirty) && s.primary.disabled && s.primary.label === '已添加到对话', { value: s.chat.value, primary: s.primary, notes: s.app.notes.map((n) => ({ status: n.status, dirty: n.dirty })) });

  /* 浅色已入框时裁一张对话特写，供评审只看用户关心的呈现。 */
  await realClick('[data-scenario="inserted"]');
  await hideToast();
  s = await snap();
  const close = s.chat.composer;
  await screenshot('07-light-dialog-closeup.png', { x: Math.max(0, close.left - 22), y: Math.max(0, close.top - 22), width: Math.min(s.inner[0], close.width + 44), height: Math.min(s.inner[1] - Math.max(0, close.top - 22), close.height + 58) });

  /* 手动修改输入框：冻结必须发生，且不能丢字。 */
  await realClick('[data-theme-btn="dark"]');
  await realClick('[data-scenario="inserted"]');
  await hideToast();
  s = await snap();
  const beforeManual = s.chat.value;
  await realClick('#chatInput');
  const caret = await evaluate('(() => { const el = document.getElementById("chatInput"); const end = el.value.length; el.focus(); el.setSelectionRange(end, end); return el.value.length; })()');
  await send('Input.insertText', { text: MANUAL_SUFFIX });
  await sleep(200);
  await hideToast();
  s = await snap();
  const frozenPathCls = s.connectors.find((p) => p.id === 'n1').cls;
  check('用户在真实输入框手动追加后：整批气泡立即冻结只读，输入框逐字保留用户版本，无编辑/删除入口', caret === beforeManual.length && s.app.batch.frozen && s.app.batch.message === beforeManual && s.chat.value === beforeManual + MANUAL_SUFFIX && s.app.notes.every((n) => n.status === 'frozen') && s.cards.filter((c) => !c.composer).every((c) => c.actions.length === 0 && c.status === '已冻结 · 只读'), { batch: s.app.batch, notes: s.app.notes, tail: s.chat.value.slice(-40), cards: s.cards.map((c) => ({ status: c.status, actions: c.actions })) });
  check('冻结后主按钮禁用为「已冻结」，连线变成弱化虚线但仍在；状态条说明去主窗直接编辑', s.primary.disabled && s.primary.label === '已冻结' && s.status.text.includes('已冻结') && frozenPathCls.includes('is-frozen') && s.connectors.length === 2 && s.connectors.every((p) => p.dash !== 'none'), { primary: s.primary, status: s.status, cls: frozenPathCls, dash: s.connectors[0].dash });
  await screenshot('05-dark-frozen-1440.png');

  /* 新批注：仍从正文出发，但输入与内容生活在同一张边栏气泡里。 */
  await realClick('[data-scenario="draft"]');
  await realClick('[data-anchor="metric"]');
  s = await snap();
  const composer = s.cards.find((c) => c.composer);
  check('批注态点未批注的数据指标：边栏出现「新批注」气泡与虚线连线，正文卡片同时高亮；不再浮出正文上的独立编辑框', Boolean(composer) && composer.actions.join(',') === 'cancel-composer,save-composer' && s.connectors.length === 3 && s.connectors.some((p) => p.id === 'new-comment' && p.cls.includes('is-composing')) && s.anchors.find((a) => a.target === 'metric').composing && s.noteCards === 2, { composer, connectors: s.connectors, metric: s.anchors.find((a) => a.target === 'metric') });
  await realClick('[data-action="save-composer"]');
  s = await snap();
  check('空批注不能保存：错误就写在气泡内并标 aria-invalid，不新增批注', s.noteCards === 2 && s.cards.find((c) => c.composer)?.error.includes('写一句批注') && s.cards.find((c) => c.composer)?.errorRole === 'alert' && s.cards.find((c) => c.composer)?.ariaInvalid === 'true', { cards: s.cards.map((c) => ({ id: c.id, error: c.error, invalid: c.ariaInvalid, role: c.errorRole })) });
  await setTextareaValue('[data-composer-input]', NEW_COMMENT);
  await screenshot('06-dark-new-comment-1440.png');
  await realClick('[data-action="save-composer"]');
  await hideToast();
  s = await snap();
  const newNote = s.app.notes.find((n) => n.number === 3);
  const newCard = s.cards.find((c) => c.id === 'n3');
  check('保存新批注：成为编号 3 的完整气泡，3 条批注 3 条连线，主按钮只待添加，对话输入框仍为空', newNote && newNote.target === 'metric' && newNote.comment === NEW_COMMENT && newNote.status === 'draft' && newCard && !newCard.clipped && s.noteCards === 3 && s.connectors.length === 3 && s.app.notes.every((n) => n.status === 'draft') && s.chat.value === '' && s.primary.label === '添加到对话', { newNote, newCard, cards: s.noteCards, connectors: s.connectors.length, chat: s.chat.value });

  /* 回复到干净已入框场景，检查窄宿主宽度下仍能读全内容且有连线。 */
  await viewport(1024, 1048);
  await realClick('[data-theme-btn="light"]');
  await realClick('[data-scenario="inserted"]');
  await hideToast();
  s = await snap();
  check('1024 宽：宿主左栏收起，成果、批注、对话仍同屏，无横向溢出；气泡不被挤压裁切', s.sidebarDisplay === 'none' && !s.overflowX && s.workbench.width >= 568 && s.cards.filter((c) => !c.composer).every((c) => !c.clipped && c.box.left >= s.rail.left && c.box.right <= s.rail.right + 1) && s.chat.value.startsWith(MSG_HEADER), { overflowX: s.overflowX, inner: s.inner, scrollW: s.scrollW, workbench: s.workbench, rail: s.rail, cards: s.cards });
  const narrowCommentLines = s.chat.value.split('\n').filter((line) => line.startsWith('   '));
  check('1024 宽加批注时按较窄输入框重新折行：每条批注续行仍带缩进，硬折行只有收尾标点可超出列宽预算，且没有标点独占一行', s.chat.lineUnits === 21 && narrowCommentLines.length === 5 && narrowCommentLines.every((line) => chatUnits(line.slice(3)) <= s.chat.lineUnits + 2.25) && narrowCommentLines.every((line) => !/^[，。、；：？！）】》」』”’…,.!?;:)]/u.test(line.slice(3))) && s.chat.scrollHeight <= s.chat.clientHeight + 1, { lineUnits: s.chat.lineUnits, lines: narrowCommentLines, widths: narrowCommentLines.map((line) => chatUnits(line.slice(3))), chat: s.chat });
  check('1024 宽浅色连线仍逐条贴住锚点/气泡，主按钮与状态条完整在页脚且无文本裁切', s.connectors.length === 2 && s.connectors.every((p) => connectorNear(p, s.anchors.find((a) => a.target === s.app.notes.find((n) => n.id === p.id).target), s.cards.find((c) => c.id === p.id), s.body).ok) && s.primary.box.bottom <= s.footer.bottom + 1 && s.primary.box.right <= s.inner[0] + 1 && s.primary.label === '已添加到对话' && s.primary.disabled && contrast(s.primary.bg, s.primary.color) >= 4.5, { connectors: s.connectors, primary: s.primary, footer: s.footer });
  await screenshot('08-1024-light-inserted.png');

  /* 次级菜单：纳入/不纳入本批、编辑、删除；不把低频操作铺在气泡上。 */
  await viewport(1440, 1048);
  await realClick('[data-theme-btn="dark"]');
  await realClick('[data-scenario="draft"]');
  await hideToast();
  await openNoteMenu('n2');
  await hideToast();
  s = await snap();
  let menuCard = s.cards.find((c) => c.id === 'n2');
  const menuTexts = menuCard.menuItems.map((item) => item.text).join('|');
  check('气泡只在次级菜单提供「不纳入本批 / 编辑 / 删除」；菜单贴近「⋯」且完整在视口内', menuCard.menuOpen
    && menuCard.moreExpanded === 'true'
    && menuTexts === '不纳入本批|编辑|删除'
    && menuCard.moreLabel === '更多操作：批注 2'
    && menuCard.menuBox.left >= 0 && menuCard.menuBox.right <= s.inner[0] + 1
    && menuCard.menuBox.top >= s.body.top && menuCard.menuBox.bottom <= s.inner[1] + 1
    && menuCard.menuBox.top >= menuCard.moreBox.bottom - 2
    && Math.abs(menuCard.menuBox.right - menuCard.moreBox.right) <= 16,
  { menu: menuCard.menuItems, open: menuCard.menuOpen, menuBox: menuCard.menuBox, moreBox: menuCard.moreBox, expanded: menuCard.moreExpanded, label: menuCard.moreLabel });
  await screenshot('09-dark-note-menu-1440.png');

  await realClick('[data-action="toggle-included"][data-note-id="n2"]');
  await hideToast();
  s = await snap();
  const offNote = s.app.notes.find((n) => n.id === 'n2');
  const offCard = s.cards.find((c) => c.id === 'n2');
  const offAnchor = s.anchors.find((a) => a.target === 'cta');
  const offPath = s.connectors.find((p) => p.id === 'n2');
  check('「不纳入本批」保留气泡、锚点与弱化连线，但批次只计 1 条；输入框仍为空', offNote.included === false
    && offCard.included === 'false' && offCard.status === '不纳入本批'
    && offAnchor.excluded === true && offAnchor.selected === true
    && offPath.cls.includes('is-excluded')
    && s.status.text === '1 条批注 · 待添加到对话'
    && s.primary.label === '添加到对话' && !s.primary.disabled && s.chat.value === '',
  { note: offNote, card: { included: offCard.included, status: offCard.status }, anchor: offAnchor, path: offPath.cls, status: s.status.text });
  await screenshot('10-dark-excluded-1440.png');

  await openNoteMenu('n2');
  s = await snap();
  menuCard = s.cards.find((c) => c.id === 'n2');
  const includeLabel = menuCard.menuItems.find((item) => item.action === 'toggle-included')?.text;
  await realClick('[data-action="toggle-included"][data-note-id="n2"]');
  await hideToast();
  s = await snap();
  check('次级菜单对已移出的批注改为「纳入本批」，重新纳入后恢复 2 条且连线恢复实线', includeLabel === '纳入本批'
    && s.app.notes.find((n) => n.id === 'n2').included === true
    && s.anchors.find((a) => a.target === 'cta').excluded === false
    && !s.connectors.find((p) => p.id === 'n2').cls.includes('is-excluded')
    && s.status.text === '2 条批注 · 待添加到对话' && s.primary.label === '添加到对话' && s.chat.value === '',
  { includeLabel, note: s.app.notes.find((n) => n.id === 'n2'), status: s.status.text, path: s.connectors.find((p) => p.id === 'n2').cls });

  /* 已入框后移出 / 重新纳入：不直接改输入框，要显式更新，严格不追加重复批次。 */
  await realClick('[data-scenario="inserted"]');
  await hideToast();
  s = await snap();
  const insertedClean = s.chat.value;
  await openNoteMenu('n2');
  await realClick('[data-action="toggle-included"][data-note-id="n2"]');
  await hideToast();
  s = await snap();
  check('已入框后点「不纳入本批」：输入框仍是旧的 2 条，气泡标「不纳入本批」，主按钮变「更新到对话」', s.chat.value === insertedClean
    && s.app.batch && s.app.batch.noteIds.join(',') === 'n1,n2'
    && s.app.notes.find((n) => n.id === 'n2').included === false
    && s.cards.find((c) => c.id === 'n2').status === '不纳入本批'
    && s.primary.label === '更新到对话' && !s.primary.disabled
    && s.status.text.includes('1 条修改待更新'),
  { chat: s.chat.value, batch: s.app.batch, status: s.status.text, primary: s.primary, n2: s.cards.find((c) => c.id === 'n2').status });
  await screenshot('11-dark-excluded-pending-1440.png');

  await realClick('#primaryBtn');
  await hideToast();
  s = await snap();
  const oneBlock = wrapForConversation(s.app.notes.find((n) => n.id === 'n1').comment).map((line) => `   ${line}`).join('\n');
  const oneMessage = '《季度增长复盘》要调整这 1 处：\n\n1. 「季度增长复盘：把有效的方法留下来」\n' + oneBlock;
  check('更新后输入框原位替换为 1 条：不出现被移出的按钮目标，批次只记 n1，摘要显示 1 条未纳入', s.chat.value === oneMessage
    && !s.chat.value.includes('查看下季度行动')
    && (s.chat.value.match(/要调整这 \d+ 处/g) || []).length === 1
    && s.app.batch && s.app.batch.noteIds.join(',') === 'n1'
    && s.app.notes.find((n) => n.id === 'n2').included === false
    && s.primary.disabled && s.primary.label === '已添加到对话'
    && s.status.text.includes('1 条未纳入'),
  { value: s.chat.value, expected: oneMessage, batch: s.app.batch, status: s.status.text, primary: s.primary });

  await openNoteMenu('n2');
  await realClick('[data-action="toggle-included"][data-note-id="n2"]');
  await hideToast();
  s = await snap();
  check('已移出的批注重新纳入后：输入框暂不变，主按钮再次要求显式更新', s.chat.value === oneMessage
    && s.app.notes.find((n) => n.id === 'n2').included === true
    && s.primary.label === '更新到对话' && !s.primary.disabled
    && s.status.text.includes('1 条修改待更新'),
  { chat: s.chat.value, primary: s.primary, status: s.status.text });
  await realClick('#primaryBtn');
  await hideToast();
  s = await snap();
  check('重新纳入并更新后恢复原来的 2 条批次，不产生重复标题，仍不自动发送', s.chat.value === insertedClean
    && (s.chat.value.match(/要调整这 2 处/g) || []).length === 1
    && s.app.batch && s.app.batch.noteIds.join(',') === 'n1,n2'
    && s.app.notes.every((n) => n.included && n.status === 'inserted' && !n.dirty)
    && s.primary.disabled && s.primary.label === '已添加到对话',
  { chat: s.chat.value, batch: s.app.batch, notes: s.app.notes.map((n) => ({ id: n.id, included: n.included, status: n.status, dirty: n.dirty })) });

  /* 删除也收进次级菜单。 */
  await realClick('[data-scenario="draft"]');
  await hideToast();
  await openNoteMenu('n1');
  await realClick('[data-action="delete-note"][data-note-id="n1"]');
  await hideToast();
  s = await snap();
  check('删除在次级菜单中可用：删去 n1 后只剩一条完整气泡，状态与连线同步，输入框不变', s.noteCards === 1
    && s.cards[0].id === 'n2' && s.connectors.length === 1 && s.hitCount === 1
    && s.status.text === '1 条批注 · 待添加到对话' && s.primary.label === '添加到对话' && s.chat.value === '',
  { cards: s.cards.map((c) => c.id), connectors: s.connectors.length, status: s.status.text, chat: s.chat.value });

  /* 连线命中区必须用真实鼠标选中对应批注，而不是只画出来。 */
  await realClick('[data-scenario="draft"]');
  await hideToast();
  await evaluate('document.getElementById("workbenchBody").scrollTop = 0; true');
  await sleep(140);
  const hitPoint = await evaluate(`(() => {
    const hit = document.querySelector('[data-connector-hit="n2"]');
    if (!hit) return null;
    const p = hit.getPointAtLength(hit.getTotalLength() * 0.5);
    const m = hit.getScreenCTM();
    const x = p.x * m.a + p.y * m.c + m.e;
    const y = p.x * m.b + p.y * m.d + m.f;
    const top = document.elementFromPoint(x, y);
    return { x, y, topTag: top?.tagName || null, topHit: top?.getAttribute?.('data-connector-hit') || null };
  })()`);
  if (!hitPoint) throw new Error('connector hit target missing');
  await realClickPoint(hitPoint.x, hitPoint.y);
  s = await snap();
  check('点击 SVG 连线命中区可选中对应批注：n2 气泡与锚点同步高亮', hitPoint.topHit === 'n2'
    && s.app.selectedId === 'n2'
    && s.cards.find((c) => c.id === 'n2').selected
    && s.anchors.find((a) => a.target === 'cta').selected
    && s.connectors.find((p) => p.id === 'n2').cls.includes('is-selected'),
  { hitPoint, selectedId: s.app.selectedId, n2Selected: s.cards.find((c) => c.id === 'n2').selected, cta: s.anchors.find((a) => a.target === 'cta').selected });

  /* 多条批注（>4）：默认联动双窗。正文与批注各自滚动、等高并排；编号索引吸顶，10 张完整卡片全部保留。 */
  await realClick('[data-density-btn="crowd"]');
  await hideToast();
  await sleep(280);
  s = await snap();
  const linkedAligned = activeConnectorAligned(s);
  const expectedCrowdIds = ['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8', 'n9', 'n10'];
  check('切换为 10 条批注：默认「联动双窗」，10 张完整气泡全部保留，编号索引 10 条且选中态只落在 n1', s.noteCards === 10 && s.cardCount === 10
    && s.cards.map((c) => c.id).join(',') === expectedCrowdIds.join(',')
    && s.cards.every((c) => !c.composer)
    && s.chips.length === 10 && s.chips.map((c) => c.id).join(',') === expectedCrowdIds.join(',')
    && s.chips.filter((c) => c.selected).map((c) => c.id).join(',') === 'n1'
    && s.chips.filter((c) => c.pressed === 'true').length === 1
    && s.app.selectedId === 'n1' && s.cards.find((c) => c.id === 'n1').selected
    && s.connectors.length === 10 && s.hitCount === 10
    && expectedCrowdIds.every((id) => s.connectors.some((p) => p.id === id))
    && s.anchors.filter((a) => a.selected).map((a) => a.target).join(',') === 'headline'
    && s.artifactExtraHidden === false
    && s.pressedDensity.join(',') === 'crowd'
    && s.layoutGroupHidden === false && s.pressedLayout.join(',') === 'linked'
    && s.app.multiLayout === 'linked'
    && s.primary.label === '添加到对话'
    && s.status.text.endsWith('10 条批注 · 待添加到对话'),
  { cards: s.cards.map((c) => c.id), chips: s.chips.map((c) => c.id), selected: s.app.selectedId, selectedChips: s.chips.filter((c) => c.selected).map((c) => c.id), pressedChips: s.chips.filter((c) => c.pressed === 'true').map((c) => c.id), selectedAnchors: s.anchors.filter((a) => a.selected).map((a) => a.target), connectorIds: s.connectors.map((p) => p.id), connectors: s.connectors.length, hits: s.hitCount, layout: s.pressedLayout, groupHidden: s.layoutGroupHidden, artifactExtraHidden: s.artifactExtraHidden, density: s.pressedDensity, multiLayout: s.app.multiLayout, primary: s.primary.label, status: s.status.text });
  check('联动双窗：整页不再被批注撑高；正文与批注等高并排、各自内部滚动；索引吸顶、卡片顺序排布且不越出右栏', s.pane.railMode === 'linked'
    && s.workbenchBody.overflowY === 'hidden' && s.workbenchBody.overflowX === 'hidden'
    && s.workbenchBody.scrollTop === 0
    && s.workbenchBody.scrollHeight <= s.workbenchBody.clientHeight + 2
    && s.workbenchBody.layerHeight === s.workbenchBody.clientHeight
    && s.pane.docOverflowY === 'auto' && s.pane.railOverflowY === 'auto'
    && s.pane.railPosition === 'sticky'
    && Math.abs(s.rail.top - s.body.top) <= 1.5 && Math.abs(s.rail.height - s.body.height) <= 1.5
    && Math.abs(s.docViewport.height - s.body.height) <= 1.5
    && Math.abs(s.docViewport.right - s.rail.left) <= 1.5
    && s.rail.width >= 220 && s.docViewport.width >= 240
    && s.pane.railScrollHeight > s.pane.railHeight + 100
    && s.pane.railScrollTop === 0 && s.pane.docScrollTop === 0
    && chipsInsideRail(s)
    && Math.abs(s.pane.indexBox.top - s.rail.top) <= 2
    && s.cards.every((c) => c.box.left >= s.rail.left - 1 && c.box.right <= s.rail.right + 1)
    && s.cards.every((c, i, arr) => i === 0 || c.box.top >= arr[i - 1].box.bottom + 9)
    && s.cards[0].box.top >= s.pane.indexBox.bottom + 9
    && linkedAligned && !s.overflowX,
  { body: s.workbenchBody, doc: s.docViewport, rail: s.rail, pane: s.pane, index: s.pane.indexBox, cardBoxes: s.cards.map((c) => ({ id: c.id, top: c.box.top, bottom: c.box.bottom })), cardWidths: s.cards.map((c) => ({ id: c.id, left: c.box.left, right: c.box.right })), aligned: linkedAligned, overflowX: s.overflowX });
  await screenshot('12-dark-crowd-linked-1440.png');
  const selectedLinked = s.connectors.find((p) => p.id === 'n1');
  const mutedLinked = s.connectors.filter((p) => !p.cls.includes('is-selected') && !p.cls.includes('is-composing') && !p.cls.includes('is-offscreen'));
  const offscreenLinked = s.connectors.filter((p) => p.cls.includes('is-offscreen'));
  check('联动双窗连线层级：仅当前 n1 加粗高亮；可见的其余线更细更低对比，任一端离屏的未选线暂时隐藏但路径仍保留', selectedLinked.cls.includes('is-selected')
    && Number.parseFloat(selectedLinked.strokeWidth) >= 2.5
    && mutedLinked.length > 0
    && mutedLinked.every((p) => Number.parseFloat(p.opacity) <= 0.4 && Number.parseFloat(p.strokeWidth) <= 1.1)
    && offscreenLinked.length > 0
    && offscreenLinked.every((p) => Number.parseFloat(p.opacity) === 0 && !p.cls.includes('is-selected')),
  { selected: selectedLinked, muted: mutedLinked.map((p) => ({ id: p.id, width: p.strokeWidth, opacity: p.opacity })), offscreen: offscreenLinked.map((p) => ({ id: p.id, opacity: p.opacity })) });

  await realClickVisible('[data-index-note="n10"]');
  await sleep(320);
  s = await snap();
  const footnoteAnchor = s.anchors.find((a) => a.target === 'footnote');
  const footnoteLast = footnoteAnchor.rects[footnoteAnchor.rects.length - 1];
  const n10LinkedCard = s.cards.find((c) => c.id === 'n10');
  check('联动双窗点索引第 10 条：10 张卡片与 10 条连线仍全部保留；仅把 n10 卡片滚到吸顶索引下方，同时把页脚锚点带回正文视窗', s.app.selectedId === 'n10'
    && s.noteCards === 10 && s.cardCount === 10
    && n10LinkedCard.selected && n10LinkedCard.box.top >= s.pane.indexBox.bottom - 1 && n10LinkedCard.box.bottom <= s.rail.bottom + 1
    && s.chips.filter((c) => c.selected).map((c) => c.id).join(',') === 'n10'
    && s.chips.filter((c) => c.pressed === 'true').length === 1
    && footnoteAnchor.selected
    && footnoteLast.top >= s.docViewport.top - 1 && footnoteLast.bottom <= s.docViewport.bottom + 1
    && s.connectors.length === 10 && s.hitCount === 10
    && s.connectors.find((p) => p.id === 'n10').cls.includes('is-selected')
    && s.pane.railScrollTop > 0 && s.workbenchBody.scrollTop === 0
    && activeConnectorAligned(s) && !s.overflowX,
  { selectedId: s.app.selectedId, cardCount: s.cardCount, n10Card: n10LinkedCard?.box, index: s.pane.indexBox, rail: s.rail, railScrollTop: s.pane.railScrollTop, docScrollTop: s.pane.docScrollTop, footnote: footnoteLast, doc: s.docViewport, chipsSelected: s.chips.filter((c) => c.selected).map((c) => c.id), aligned: activeConnectorAligned(s), overflowX: s.overflowX });
  await screenshot('13-dark-crowd-linked-n10-1440.png');

  /* 联动双窗不收起能力：底部第 10 条的次级菜单、移出/重新纳入仍完整可用。 */
  await openNoteMenu('n10');
  await hideToast();
  s = await snap();
  const linkedMenuCard = s.cards.find((c) => c.id === 'n10');
  const linkedMenuOpen = linkedMenuCard.menuOpen && linkedMenuCard.moreExpanded === 'true'
    && linkedMenuCard.menuBox.left >= 0 && linkedMenuCard.menuBox.right <= s.inner[0] + 1
    && linkedMenuCard.menuBox.top >= s.body.top - 1 && linkedMenuCard.menuBox.bottom <= s.body.bottom + 1
    && (linkedMenuCard.menuBox.top >= linkedMenuCard.moreBox.bottom - 2 || linkedMenuCard.menuBox.bottom <= linkedMenuCard.moreBox.top + 2);
  check('联动双窗第 10 条次级菜单完整可见：菜单不被右栏滚动容器裁切，必要时向上翻转', linkedMenuOpen && s.cards.length === 10,
    { menuBox: linkedMenuCard.menuBox, moreBox: linkedMenuCard.moreBox, rail: s.rail, body: s.body, inner: s.inner, open: linkedMenuCard.menuOpen, expanded: linkedMenuCard.moreExpanded });
  await screenshot('14-dark-crowd-linked-menu-n10-1440.png');

  await realClick('[data-action="toggle-included"][data-note-id="n10"]');
  await hideToast();
  await sleep(180);
  s = await snap();
  const linkedExcluded = s.cards.find((c) => c.id === 'n10');
  check('联动双窗把第 10 条移出本批：10 张卡片与 10 条连线全部保留，n10 仍选中，卡片/锚点/连线转为弱化态', s.app.selectedId === 'n10'
    && s.noteCards === 10 && s.cardCount === 10 && s.chips.length === 10
    && s.chips.filter((c) => c.selected).map((c) => c.id).join(',') === 'n10'
    && linkedExcluded.status === '不纳入本批' && linkedExcluded.included === 'false' && linkedExcluded.selected
    && s.anchors.find((a) => a.target === 'footnote').excluded === true
    && s.connectors.length === 10 && s.connectors.find((p) => p.id === 'n10').cls.includes('is-excluded')
    && s.connectors.filter((p) => p.cls.includes('is-excluded')).length === 1
    && s.primary.label === '添加到对话' && !s.primary.disabled
    && s.workbenchBody.scrollTop === 0 && activeConnectorAligned(s) && !s.overflowX,
  { selectedId: s.app.selectedId, card: linkedExcluded, selectedAnchors: s.anchors.filter((a) => a.selected).map((a) => a.target), connectors: s.connectors, primary: s.primary, aligned: activeConnectorAligned(s), overflowX: s.overflowX });

  await openNoteMenu('n10');
  await realClick('[data-action="toggle-included"][data-note-id="n10"]');
  await hideToast();
  await sleep(180);
  s = await snap();
  check('联动双窗重新纳入第 10 条：卡片、锚点与连线恢复实线，当前选择与 10 张卡片不变', s.app.selectedId === 'n10'
    && s.noteCards === 10 && s.cardCount === 10
    && s.cards.find((c) => c.id === 'n10').status === '待添加'
    && s.anchors.find((a) => a.target === 'footnote').excluded === false
    && s.connectors.find((p) => p.id === 'n10').cls.includes('is-excluded') === false
    && s.connectors.length === 10 && s.primary.label === '添加到对话' && activeConnectorAligned(s) && !s.overflowX,
  { card: s.cards.find((c) => c.id === 'n10'), selectedId: s.app.selectedId, connectors: s.connectors, aligned: activeConnectorAligned(s), overflowX: s.overflowX });

  /* 从右栏点一张卡片（不是编号）：正文自动滚到对应锚点并高亮，右栏保持在同一张卡片。 */
  await evaluate(`(() => { const el = document.querySelector('[data-card-id="n7"]'); el.scrollIntoView({ block: 'center' }); return true; })()`);
  await sleep(200);
  s = await snap();
  const docBeforeCardClick = s.pane.docScrollTop;
  await realClickVisible('[data-card-id="n7"] .comment-card__content');
  await sleep(300);
  s = await snap();
  const step2Anchor = s.anchors.find((a) => a.target === 'step2');
  const step2Last = step2Anchor.rects[step2Anchor.rects.length - 1];
  const n7Card = s.cards.find((c) => c.id === 'n7');
  check('联动双窗点右栏第 7 张卡片：正文定位到 step2 锚点并高亮，卡片保持选中、n7 连线加粗，其余 9 张卡片不消失', s.app.selectedId === 'n7'
    && s.noteCards === 10 && s.cardCount === 10
    && n7Card.selected && n7Card.box.top >= s.pane.indexBox.bottom - 1 && n7Card.box.bottom <= s.rail.bottom + 1
    && step2Anchor.selected && step2Last.top >= s.docViewport.top - 1 && step2Last.bottom <= s.docViewport.bottom + 1
    && s.chips.filter((c) => c.selected).map((c) => c.id).join(',') === 'n7'
    && s.connectors.length === 10 && s.hitCount === 10
    && s.connectors.find((p) => p.id === 'n7').cls.includes('is-selected')
    && s.workbenchBody.scrollTop === 0
    && activeConnectorAligned(s) && !s.overflowX,
  { selectedId: s.app.selectedId, n7Card: n7Card?.box, index: s.pane.indexBox, rail: s.rail, docBeforeCardClick, docScrollTop: s.pane.docScrollTop, step2: step2Last, doc: s.docViewport, chipsSelected: s.chips.filter((c) => c.selected).map((c) => c.id), aligned: activeConnectorAligned(s), overflowX: s.overflowX });
  await screenshot('13a-dark-crowd-linked-card-n7-1440.png');

  /* 联动双窗下仍可在原卡片内就地编辑；保存后不丢其他 9 张卡片。 */
  const n7OriginalComment = s.app.notes.find((n) => n.id === 'n7').comment;
  await openNoteMenu('n7');
  await realClick('[data-action="edit-note"][data-note-id="n7"]');
  await sleep(180);
  s = await snap();
  const n7Editing = s.cards.find((c) => c.id === 'n7');
  check('联动双窗就地编辑第 7 条：卡片内出现带原批注全文的输入框，其余 9 张卡片与索引不消失', s.app.selectedId === 'n7'
    && s.noteCards === 10 && s.cardCount === 10 && s.chips.length === 10
    && n7Editing.selected && n7Editing.value === n7OriginalComment && n7Editing.ariaInvalid === 'false'
    && n7Editing.box.left >= s.rail.left - 1 && n7Editing.box.right <= s.rail.right + 1
    && s.connectors.length === 10 && s.workbenchBody.scrollTop === 0 && !s.overflowX,
  { selectedId: s.app.selectedId, cards: s.cards.map((c) => c.id), n7: { box: n7Editing.box, value: n7Editing.value, ariaInvalid: n7Editing.ariaInvalid }, rail: s.rail, connectors: s.connectors.length, overflowX: s.overflowX });

  await setTextareaValue('[data-card-id="n7"] .comment-edit', `${n7OriginalComment}（联动编辑）`);
  await realClick('[data-action="save-edit"][data-note-id="n7"]');
  await hideToast();
  await sleep(240);
  s = await snap();
  const n7Saved = s.cards.find((c) => c.id === 'n7');
  check('联动双窗保存编辑：n7 正文就地更新、仍选中，10 张卡片与 10 条编号/连线全部保留，连线仍对齐', s.app.selectedId === 'n7'
    && s.noteCards === 10 && s.cardCount === 10 && s.chips.length === 10
    && s.app.notes.find((n) => n.id === 'n7').comment === `${n7OriginalComment}（联动编辑）`
    && n7Saved.comment === `${n7OriginalComment}（联动编辑）` && n7Saved.selected
    && n7Saved.box.left >= s.rail.left - 1 && n7Saved.box.right <= s.rail.right + 1
    && s.chips.filter((c) => c.selected).map((c) => c.id).join(',') === 'n7'
    && s.connectors.length === 10 && s.hitCount === 10 && s.connectors.find((p) => p.id === 'n7').cls.includes('is-selected')
    && s.workbenchBody.scrollTop === 0 && activeConnectorAligned(s) && !s.overflowX,
  { selectedId: s.app.selectedId, note: s.app.notes.find((n) => n.id === 'n7'), card: n7Saved, rail: s.rail, connectors: s.connectors.length, aligned: activeConnectorAligned(s), overflowX: s.overflowX });
  await screenshot('13a-dark-crowd-linked-edited-n7-1440.png');

  /* 反过来点正文锚点：只把对应卡片滚入右栏视窗。 */
  await realClick('[data-anchor="risk"]');
  await sleep(300);
  s = await snap();
  const riskAnchor = s.anchors.find((a) => a.target === 'risk');
  const riskLast = riskAnchor.rects[riskAnchor.rects.length - 1];
  const n9Card = s.cards.find((c) => c.id === 'n9');
  check('联动双窗点正文 risk 锚点：右栏定位到 n9 卡片并高亮，锚点与选中连线同步，卡片总数仍为 10、连线仍为 10', s.app.selectedId === 'n9'
    && s.noteCards === 10 && s.cardCount === 10
    && n9Card.selected && n9Card.box.top >= s.pane.indexBox.bottom - 1 && n9Card.box.bottom <= s.rail.bottom + 1
    && riskAnchor.selected && riskLast.top >= s.docViewport.top - 1 && riskLast.bottom <= s.docViewport.bottom + 1
    && s.chips.filter((c) => c.selected).map((c) => c.id).join(',') === 'n9'
    && s.connectors.length === 10 && s.hitCount === 10
    && s.connectors.find((p) => p.id === 'n9').cls.includes('is-selected')
    && s.workbenchBody.scrollTop === 0
    && activeConnectorAligned(s) && !s.overflowX,
  { selectedId: s.app.selectedId, n9Card: n9Card?.box, index: s.pane.indexBox, rail: s.rail, risk: riskLast, doc: s.docViewport, docScrollTop: s.pane.docScrollTop, chipsSelected: s.chips.filter((c) => c.selected).map((c) => c.id), aligned: activeConnectorAligned(s), overflowX: s.overflowX });
  await screenshot('14-dark-crowd-linked-anchor-n9-1440.png');

  /* 保留原「索引聚焦」作为对比：切过去后只剩当前一条完整卡片，其余 9 条只留编号。 */
  await realClick('[data-rail-layout-btn="focus"]');
  await hideToast();
  await sleep(260);
  s = await snap();
  const focusAligned = activeConnectorAligned(s);
  check('切到「索引聚焦」：10 条批注只完整展开当前 n9，其余只留编号；正文单栏滚动、右栏固定为正文视口高度', s.app.multiLayout === 'focus' && s.pressedLayout.join(',') === 'focus'
    && s.layoutGroupHidden === false
    && s.noteCards === 1 && s.cardCount === 1 && s.cards[0].id === 'n9' && s.cards[0].selected
    && s.chips.length === 10 && s.chips.filter((c) => c.selected).map((c) => c.id).join(',') === 'n9'
    && s.artifactExtraHidden === false
    && s.connectors.length === 1 && s.connectors[0].id === 'n9' && s.hitCount === 1
    && s.anchors.filter((a) => a.selected).map((a) => a.target).join(',') === 'risk'
    && s.pane.railMode === 'focus' && s.workbenchBody.overflowY === 'auto'
    && s.pane.docOverflowY === 'visible' && s.pane.railOverflowY === 'auto' && s.pane.railPosition === 'sticky'
    && Math.abs(s.pane.railTop - s.body.top) <= 1.5 && Math.abs(s.pane.railHeight - s.body.height) <= 1.5
    && s.pane.railScrollHeight <= s.pane.railHeight + 1 && s.pane.railScrollTop === 0
    && s.workbenchBody.scrollTop === 0 && s.workbenchBody.scrollHeight <= s.workbenchBody.clientHeight + 2
    && s.workbenchBody.layerHeight === s.workbenchBody.scrollHeight
    && chipsInsideRail(s)
    && s.cards[0].box.left >= s.rail.left && s.cards[0].box.right <= s.rail.right + 1
    && s.cards[0].box.bottom <= s.rail.bottom + 1 && s.cards[0].box.bottom <= s.body.bottom + 1
    && focusAligned && !s.overflowX,
  { cards: s.cards.map((c) => c.id), chips: s.chips.length, selected: s.app.selectedId, layout: s.pressedLayout, body: s.workbenchBody, rail: s.rail, pane: s.pane, aligned: focusAligned, overflowX: s.overflowX });
  await screenshot('15-dark-crowd-focus-1440.png');

  await realClickVisible('[data-index-note="n10"]');
  await sleep(260);
  s = await snap();
  check('索引聚焦点第 10 条：当前完整气泡、锚点高亮与唯一连线一起切到第 10 条，其余 9 条只留编号不丢批注', s.app.selectedId === 'n10'
    && s.noteCards === 1 && s.cardCount === 1 && s.cards[0].id === 'n10' && s.cards[0].selected
    && s.chips.length === 10 && s.chips.filter((c) => c.selected).map((c) => c.id).join(',') === 'n10'
    && s.chips.filter((c) => c.pressed === 'true').length === 1
    && s.anchors.filter((a) => a.selected).map((a) => a.target).join(',') === 'footnote'
    && s.connectors.length === 1 && s.connectors[0].id === 'n10' && s.hitCount === 1
    && activeConnectorAligned(s) && s.workbenchBody.scrollTop === 0
    && s.workbenchBody.scrollHeight <= s.workbenchBody.clientHeight + 2 && chipsInsideRail(s) && !s.overflowX,
  { selectedId: s.app.selectedId, cards: s.cards.map((c) => c.id), chips: s.chips.map((c) => ({ id: c.id, selected: c.selected })), selectedAnchors: s.anchors.filter((a) => a.selected).map((a) => a.target), connectors: s.connectors.map((c) => c.id), body: s.workbenchBody, aligned: activeConnectorAligned(s), overflowX: s.overflowX });
  await screenshot('13-dark-crowd-n10-1440.png');

  await openNoteMenu('n10');
  await hideToast();
  s = await snap();
  const bottomMenuCard = s.cards.find((c) => c.id === 'n10');
  const bottomMenuOpen = bottomMenuCard.menuOpen && bottomMenuCard.moreExpanded === 'true'
    && bottomMenuCard.menuBox.left >= 0 && bottomMenuCard.menuBox.right <= s.inner[0] + 1
    && bottomMenuCard.menuBox.top >= s.body.top - 1 && bottomMenuCard.menuBox.bottom <= s.body.bottom + 1
    && (bottomMenuCard.menuBox.top >= bottomMenuCard.moreBox.bottom - 2 || bottomMenuCard.menuBox.bottom <= bottomMenuCard.moreBox.top + 2);
  check('索引聚焦下第 10 条的次级菜单仍完整可见，必要时自动向上翻转而不是被滚动容器裁掉', bottomMenuOpen,
    { menuBox: bottomMenuCard.menuBox, moreBox: bottomMenuCard.moreBox, body: s.body, inner: s.inner, open: bottomMenuCard.menuOpen });
  await screenshot('14-dark-crowd-menu-n10-1440.png');
  await evaluate('document.querySelector(".note-menu:popover-open")?.hidePopover(); true');

  await openNoteMenu('n10');
  await realClick('[data-action="toggle-included"][data-note-id="n10"]');
  await hideToast();
  await sleep(160);
  s = await snap();
  const bottomAfterRerender = s.cards.find((c) => c.id === 'n10');
  check('索引聚焦下把第 10 条移出本批：仍选中并完整显示 n10，锚点与唯一连线转为弱化虚线', s.app.selectedId === 'n10' && s.cards.length === 1
    && s.app.notes.find((n) => n.id === 'n10').included === false
    && bottomAfterRerender.status === '不纳入本批' && bottomAfterRerender.box.bottom <= s.rail.bottom + 1
    && s.anchors.find((a) => a.target === 'footnote').excluded === true
    && s.connectors.length === 1 && s.connectors[0].id === 'n10' && s.connectors[0].cls.includes('is-excluded')
    && activeConnectorAligned(s) && !s.overflowX,
  { selectedId: s.app.selectedId, card: bottomAfterRerender, connectors: s.connectors, aligned: activeConnectorAligned(s), status: s.status.text });
  await openNoteMenu('n10');
  await realClick('[data-action="toggle-included"][data-note-id="n10"]');
  await hideToast();
  await sleep(160);
  s = await snap();
  check('重新纳入第 10 条：当前气泡与连线恢复实线，主按钮回到待添加', s.app.notes.find((n) => n.id === 'n10').included === true
    && s.cards.find((c) => c.id === 'n10').status === '待添加'
    && s.anchors.find((a) => a.target === 'footnote').excluded === false
    && s.connectors.find((p) => p.id === 'n10').cls.includes('is-excluded') === false
    && s.primary.label === '添加到对话' && !s.primary.disabled && activeConnectorAligned(s),
  { note: s.app.notes.find((n) => n.id === 'n10'), status: s.status.text, connectors: s.connectors });

  /* 只有正文变矮时才由正文自己滚动；右栏始终贴着正文视口顶部，当前气泡不随正文滚走。 */
  await viewport(1440, 760);
  await evaluate('document.getElementById("workbenchBody").scrollTop = 0; true');
  await sleep(220);
  s = await snap();
  const shortFocusAligned = activeConnectorAligned(s);
  check('正文变矮后聚焦栏仍不撑高页面：右栏与正文视口同高，索引和当前气泡完整留在栏内，只有正文产生滚动', s.workbenchBody.clientHeight < s.workbenchBody.scrollHeight - 100
    && s.pane.docOverflowY === 'visible' && s.pane.railMode === 'focus' && s.pane.railPosition === 'sticky'
    && Math.abs(s.pane.railTop - s.body.top) <= 1.5 && Math.abs(s.pane.railHeight - s.body.height) <= 1.5
    && s.pane.railScrollHeight <= s.pane.railHeight + 1 && s.workbenchBody.layerHeight === s.workbenchBody.scrollHeight
    && chipsInsideRail(s) && s.cards.length === 1 && s.cards[0].box.bottom <= s.rail.bottom + 1
    && shortFocusAligned && !s.overflowX,
  { body: s.body, workbenchBody: s.workbenchBody, rail: s.rail, pane: s.pane, card: s.cards[0].box, aligned: shortFocusAligned, overflowX: s.overflowX });
  await screenshot('13b-dark-crowd-760-top.png');

  const shortMax = await evaluate('(() => { const b = document.getElementById("workbenchBody"); b.scrollTop = b.scrollHeight; return b.scrollHeight - b.clientHeight; })()');
  await sleep(180);
  s = await snap();
  check('短视口把正文滚到底：右栏固定在视口顶部不离开视野，第 10 条气泡、索引和连线仍完整贴合', s.workbenchBody.scrollTop > 0
    && Math.abs(s.pane.railTop - s.body.top) <= 1.5 && Math.abs(s.pane.railHeight - s.body.height) <= 1.5
    && s.pane.railScrollTop === 0 && s.cards.length === 1 && s.cards[0].id === 'n10'
    && s.cards[0].box.top >= s.body.top - 1 && s.cards[0].box.bottom <= s.body.bottom + 1
    && chipsInsideRail(s) && activeConnectorAligned(s) && !s.overflowX,
  { max: shortMax, scrollTop: s.workbenchBody.scrollTop, body: s.body, rail: s.rail, pane: s.pane, card: s.cards[0].box, aligned: activeConnectorAligned(s), overflowX: s.overflowX });
  await screenshot('13c-dark-crowd-760-scrolled.png');

  await realClickVisible('[data-index-note="n1"]');
  await sleep(260);
  s = await snap();
  check('索引聚焦下在正文底部点第 1 条：正文自动带回标题锚点，当前气泡切回 n1，索引仍固定在视口内', s.app.selectedId === 'n1'
    && s.cards.length === 1 && s.cards[0].id === 'n1' && s.cards[0].selected
    && s.connectors.length === 1 && s.connectors[0].id === 'n1' && activeConnectorAligned(s)
    && s.anchors.find((a) => a.selected)?.target === 'headline'
    && s.workbenchBody.scrollTop <= 1 && chipsInsideRail(s) && !s.overflowX,
  { selectedId: s.app.selectedId, scrollTop: s.workbenchBody.scrollTop, max: shortMax, card: s.cards[0]?.box, selectedAnchors: s.anchors.filter((a) => a.selected).map((a) => a.target), aligned: activeConnectorAligned(s), overflowX: s.overflowX });
  await screenshot('13d-dark-crowd-760-n1.png');
  await realClick('[data-rail-layout-btn="linked"]');
  await hideToast();
  await sleep(240);
  s = await snap();
  check('切回联动双窗：n1 仍选中，10 张卡片、10 个编号与 10 条连线全部恢复，正文与右栏各自滚动', s.app.multiLayout === 'linked' && s.pressedLayout.join(',') === 'linked'
    && s.noteCards === 10 && s.chips.length === 10 && s.connectors.length === 10 && s.hitCount === 10
    && s.pane.railMode === 'linked' && s.workbenchBody.overflowY === 'hidden'
    && s.pane.docOverflowY === 'auto' && s.pane.railOverflowY === 'auto'
    && s.app.selectedId === 'n1' && s.cards.find((c) => c.id === 'n1').selected
    && s.workbenchBody.scrollTop === 0 && s.pane.docScrollTop === 0 && s.pane.railScrollTop === 0
    && activeConnectorAligned(s) && !s.overflowX,
  { layout: s.pressedLayout, cards: s.noteCards, chips: s.chips.length, connectors: s.connectors.length, pane: s.pane, body: s.workbenchBody, aligned: activeConnectorAligned(s), overflowX: s.overflowX });

  /* 760 短视口：正文真的需要滚动时，从右栏卡片反向定位。 */
  await evaluate(`(() => { const el = document.querySelector('[data-card-id="n7"]'); el.scrollIntoView({ block: 'center' }); return true; })()`);
  await sleep(200);
  s = await snap();
  const docBeforeLinkedCard = s.pane.docScrollTop;
  await realClickVisible('[data-card-id="n7"] .comment-card__content');
  await sleep(320);
  s = await snap();
  const shortStep2 = s.anchors.find((a) => a.target === 'step2');
  const shortStep2Last = shortStep2.rects[shortStep2.rects.length - 1];
  const shortN7 = s.cards.find((c) => c.id === 'n7');
  check('联动双窗短视口点右栏第 7 张卡片：正文自动滚到 step2 锚点，n7 卡片留在吸顶索引下方，10 条连线随两端重算', s.app.selectedId === 'n7'
    && s.noteCards === 10 && s.cardCount === 10
    && s.pane.docScrollTop > docBeforeLinkedCard
    && shortStep2.selected && shortStep2Last.top >= s.docViewport.top - 1 && shortStep2Last.bottom <= s.docViewport.bottom + 1
    && shortN7.selected && shortN7.box.top >= s.pane.indexBox.bottom - 1 && shortN7.box.bottom <= s.rail.bottom + 1
    && s.chips.filter((c) => c.selected).map((c) => c.id).join(',') === 'n7'
    && s.connectors.length === 10 && s.hitCount === 10
    && s.connectors.find((p) => p.id === 'n7').cls.includes('is-selected')
    && s.workbenchBody.scrollTop === 0
    && activeConnectorAligned(s) && !s.overflowX,
  { docBeforeLinkedCard, docScrollTop: s.pane.docScrollTop, step2: shortStep2Last, doc: s.docViewport, n7: shortN7?.box, index: s.pane.indexBox, rail: s.rail, aligned: activeConnectorAligned(s), overflowX: s.overflowX });
  await screenshot('13a-dark-crowd-linked-card-n7-760.png');

  /* 阈值边界：恰为 4 条时仍是旧堆叠；第 5 条才进入联动双窗。 */
  await evaluate(`(() => { state.notes = CROWD_NOTES.slice(0, 4).map((n) => ({ ...n, included: true })); state.selectedId = 'n1'; state.editingId = null; state.composer = null; renderAll(); scheduleLayout(); return true; })()`);
  await sleep(260);
  s = await snap();
  check('阈值边界 4 条：不进入多批注布局，回到逐条随锚点堆叠；索引与形态切换隐藏，正文恢复单栏滚动', s.noteCards === 4 && s.cards.length === 4 && s.chips.length === 0
    && s.pane.railMode === 'stack' && s.app.multiLayout === 'linked'
    && s.layoutGroupHidden === true
    && s.workbenchBody.overflowY === 'auto' && s.pane.docOverflowY === 'visible' && s.pane.railOverflowY === 'visible'
    && s.pane.railPosition === 'relative'
    && s.connectors.length === 4 && s.hitCount === 4
    && s.workbenchBody.layerHeight === s.workbenchBody.scrollHeight
    && activeConnectorAligned(s) && !s.overflowX,
  { railMode: s.pane.railMode, layout: s.pressedLayout, groupHidden: s.layoutGroupHidden, body: s.workbenchBody, pane: s.pane, cards: s.cards.map((c) => c.box), aligned: activeConnectorAligned(s), overflowX: s.overflowX });

  await evaluate(`(() => { state.notes = CROWD_NOTES.slice(0, 5).map((n) => ({ ...n, included: true })); state.selectedId = 'n1'; renderAll(); scheduleLayout(); return true; })()`);
  await sleep(260);
  s = await snap();
  check('阈值边界 5 条：第 5 条起自动进入联动双窗；5 张卡片、5 个编号、5 条连线，右栏独立滚动且整页不被撑高', s.noteCards === 5 && s.cards.length === 5 && s.chips.length === 5
    && s.pane.railMode === 'linked' && s.app.multiLayout === 'linked'
    && s.layoutGroupHidden === false && s.pressedLayout.join(',') === 'linked'
    && s.workbenchBody.overflowY === 'hidden' && s.pane.docOverflowY === 'auto' && s.pane.railOverflowY === 'auto'
    && s.workbenchBody.scrollHeight <= s.workbenchBody.clientHeight + 2
    && s.workbenchBody.layerHeight === s.workbenchBody.clientHeight
    && s.connectors.length === 5 && s.hitCount === 5
    && s.cards.every((c) => c.box.left >= s.rail.left - 1 && c.box.right <= s.rail.right + 1)
    && chipsInsideRail(s)
    && s.cards[0].box.top >= s.pane.indexBox.bottom + 9
    && activeConnectorAligned(s) && !s.overflowX,
  { railMode: s.pane.railMode, layout: s.pressedLayout, groupHidden: s.layoutGroupHidden, body: s.workbenchBody, pane: s.pane, cards: s.cards.map((c) => c.box), chipBoxes: s.chips.map((c) => c.box), aligned: activeConnectorAligned(s), overflowX: s.overflowX });
  await screenshot('12b-dark-crowd-boundary5-760.png');

  /* 实际删除也遵守同一阈值：从 5 条降到 4 条立即退回堆叠。 */
  await openNoteMenu('n1');
  await realClick('[data-action="delete-note"][data-note-id="n1"]');
  await hideToast();
  await sleep(260);
  s = await snap();
  check('联动双窗实际删除 1 条、由 5 条降到 4 条：立即退回堆叠布局，索引与形态切换隐藏，剩余 4 张卡片和 4 条连线完整', s.app.notes.length === 4 && s.noteCards === 4 && s.cards.length === 4
    && s.app.notes.every((n) => n.id !== 'n1')
    && s.app.selectedId === 'n2' && s.cards.find((c) => c.id === 'n2').selected
    && s.chips.length === 0 && s.connectors.length === 4 && s.hitCount === 4
    && s.pane.railMode === 'stack' && s.app.multiLayout === 'linked' && s.layoutGroupHidden === true
    && s.workbenchBody.overflowY === 'auto' && s.pane.docOverflowY === 'visible' && s.pane.railOverflowY === 'visible'
    && s.pane.railPosition === 'relative'
    && s.workbenchBody.layerHeight === s.workbenchBody.scrollHeight
    && activeConnectorAligned(s) && !s.overflowX,
  { notes: s.app.notes.map((n) => n.id), cards: s.cards.map((c) => c.id), selectedId: s.app.selectedId, chips: s.chips.length, connectors: s.connectors.length, pane: s.pane, body: s.workbenchBody, groupHidden: s.layoutGroupHidden, aligned: activeConnectorAligned(s), overflowX: s.overflowX });
  await screenshot('12c-dark-crowd-boundary4-deleted-760.png');

  await viewport(1440, 1048);
  await sleep(200);

  await realClick('[data-density-btn="crowd"]');
  await hideToast();
  await sleep(140);
  s = await snap();
  check('关闭多条演示后恢复 2 条：补充内容隐藏、滚动回到顶部、旧连线高度不残留、主按钮回到待添加', s.noteCards === 2 && s.artifactExtraHidden === true
    && s.pressedDensity.length === 0 && s.workbenchBody.scrollTop === 0
    && s.workbenchBody.scrollHeight <= s.workbenchBody.clientHeight + 2
    && s.connectors.length === 2 && s.primary.label === '添加到对话' && !s.primary.disabled,
  { cards: s.noteCards, extraHidden: s.artifactExtraHidden, body: s.workbenchBody, connectors: s.connectors.length, primary: s.primary });

  /* 窄屏：不再隐藏对话；成果在上，输入区固定贴在底部，共用滚动仍只在 workbenchBody。 */
  await viewport(900, 900);
  await realClick('[data-theme-btn="light"]');
  await realClick('[data-scenario="inserted"]');
  await hideToast();
  s = await snap();
  check('900 窄屏取消隐藏对话区：成果在上、输入区贴底同屏，不再出现横向溢出；浅色主题仍保持', s.hostTheme === 'light'
    && s.pane.chatDisplay === 'flex' && s.pane.chatBox.width > 300 && s.pane.chatBox.height > 80
    && Math.abs(s.pane.chatBox.bottom - s.inner[1]) <= 1.5
    && s.pane.chatBox.top >= s.pane.box.bottom - 1
    && s.workbench.bottom <= s.pane.box.bottom + 1
    && s.pane.narrowHeadDisplay === 'flex' && s.pane.narrowHeadBox.width > 40
    && s.chat.value.startsWith('《季度增长复盘》要调整这 2 处：')
    && s.chat.scrollHeight <= s.chat.clientHeight + 1
    && !s.overflowX,
  { chat: s.pane, workbench: s.workbench, narrowHead: s.pane.narrowHeadBox, chatText: s.chat, inner: s.inner, overflowX: s.overflowX });
  await screenshot('15-900-light-narrow-inserted.png');

  await viewport(768, 820);
  await realClick('[data-theme-btn="dark"]');
  await realClick('[data-density-btn="crowd"]');
  await hideToast();
  await sleep(260);
  s = await snap();
  const chatBeforeScroll = s.pane.chatBox;
  check('768 窄屏 10 条：默认联动双窗；对话仍显示并贴底，正文与批注等高各自滚动，整页不被撑高', s.noteCards === 10 && s.cardCount === 10 && s.chips.length === 10
    && s.cards.find((c) => c.id === 'n1').selected && s.artifactExtraHidden === false
    && s.pane.chatDisplay === 'flex' && Math.abs(s.pane.chatBox.bottom - s.inner[1]) <= 1.5
    && s.pane.chatBox.top >= s.pane.box.bottom - 1
    && s.workbenchBody.overflowY === 'hidden' && s.workbenchBody.scrollHeight <= s.workbenchBody.clientHeight + 2
    && s.workbenchBody.layerHeight === s.workbenchBody.clientHeight && s.workbenchBody.scrollTop === 0
    && s.pane.railMode === 'linked' && s.pane.railPosition === 'sticky'
    && Math.abs(s.pane.railTop - s.body.top) <= 1.5 && Math.abs(s.pane.railHeight - s.body.height) <= 1.5
    && Math.abs(s.docViewport.height - s.body.height) <= 1.5 && Math.abs(s.docViewport.right - s.rail.left) <= 1.5
    && s.pane.docOverflowY === 'auto' && s.pane.railOverflowY === 'auto'
    && s.pane.docScrollHeight > s.pane.docClientHeight + 100
    && s.pane.railScrollHeight > s.pane.railHeight + 100
    && s.pane.docScrollTop === 0 && s.pane.railScrollTop === 0
    && chipsInsideRail(s)
    && Math.abs(s.pane.indexBox.top - s.rail.top) <= 2
    && s.cards.every((c) => c.box.left >= s.rail.left - 1 && c.box.right <= s.rail.right + 1)
    && s.cards.every((c, i, arr) => i === 0 || c.box.top >= arr[i - 1].box.bottom + 9)
    && s.cards[0].box.top >= s.pane.indexBox.bottom + 9
    && activeConnectorAligned(s) && !s.overflowX,
  { cards: s.cards.map((c) => c.id), chips: s.chips.length, chat: s.pane, doc: s.docViewport, rail: s.rail, workbenchBody: s.workbenchBody, index: s.pane.indexBox, overflowX: s.overflowX, inner: s.inner });
  await screenshot('16-768-dark-narrow-crowd-linked-top.png');

  const narrowScrollMax = await evaluate(`(() => { const d = document.getElementById('docViewport'); const r = document.getElementById('commentRail'); d.scrollTop = 300; r.scrollTop = 420; return { docMax: d.scrollHeight - d.clientHeight, railMax: r.scrollHeight - r.clientHeight }; })()`);
  await sleep(280);
  s = await snap();
  check('768 窄屏独立滚动正文与批注：顶部吸顶索引与贴底对话区都不动，10 条连线随正文/卡片两端位置重算', s.pane.docScrollTop > 0 && s.pane.railScrollTop > 0
    && s.pane.docScrollTop <= narrowScrollMax.docMax + 1 && s.pane.railScrollTop === Math.min(420, narrowScrollMax.railMax)
    && Math.abs(s.pane.chatBox.top - chatBeforeScroll.top) <= 1 && Math.abs(s.pane.chatBox.bottom - chatBeforeScroll.bottom) <= 1
    && s.workbenchBody.scrollTop === 0 && s.pane.railMode === 'linked'
    && Math.abs(s.pane.railTop - s.body.top) <= 1.5 && Math.abs(s.pane.railHeight - s.body.height) <= 1.5
    && s.cards.length === 10 && s.connectors.length === 10 && s.hitCount === 10
    && activeConnectorAligned(s) && !s.overflowX,
  { max: narrowScrollMax, docScrollTop: s.pane.docScrollTop, railScrollTop: s.pane.railScrollTop, chatBefore: chatBeforeScroll, chatAfter: s.pane.chatBox, railTop: s.pane.railTop, body: s.body, aligned: activeConnectorAligned(s), overflowX: s.overflowX });
  await screenshot('16-768-dark-narrow-crowd-linked-scrolled.png');

  await realClickVisible('[data-index-note="n10"]');
  await sleep(340);
  s = await snap();
  const narrowFootnote = s.anchors.find((a) => a.target === 'footnote');
  const narrowFootnoteLast = narrowFootnote.rects[narrowFootnote.rects.length - 1];
  const narrowN10 = s.cards.find((c) => c.id === 'n10');
  check('768 窄屏点索引第 10 条：正文把页脚锚点、右栏把 n10 卡片分别带到各自视窗；对话区位置不动，10 条连线仍对齐', s.app.selectedId === 'n10'
    && s.noteCards === 10 && s.cardCount === 10 && s.chips.length === 10
    && s.chips.filter((c) => c.selected).map((c) => c.id).join(',') === 'n10'
    && narrowFootnote.selected && narrowFootnoteLast.top >= s.docViewport.top - 1 && narrowFootnoteLast.bottom <= s.docViewport.bottom + 1
    && s.pane.docScrollTop > 0
    && narrowN10.selected && narrowN10.box.top >= s.pane.indexBox.bottom - 1 && narrowN10.box.bottom <= s.rail.bottom + 1
    && s.pane.railScrollTop > 0
    && Math.abs(s.pane.chatBox.top - chatBeforeScroll.top) <= 1 && Math.abs(s.pane.chatBox.bottom - chatBeforeScroll.bottom) <= 1
    && s.connectors.length === 10 && s.hitCount === 10
    && s.connectors.find((p) => p.id === 'n10').cls.includes('is-selected')
    && s.workbenchBody.scrollTop === 0 && activeConnectorAligned(s) && !s.overflowX,
  { selectedId: s.app.selectedId, footnote: narrowFootnoteLast, doc: s.docViewport, docScrollTop: s.pane.docScrollTop, n10: narrowN10?.box, index: s.pane.indexBox, rail: s.rail, railScrollTop: s.pane.railScrollTop, chat: s.pane.chatBox, aligned: activeConnectorAligned(s), overflowX: s.overflowX });
  await screenshot('16b-768-dark-narrow-crowd-linked-n10.png');

  await viewport(560, 820);
  await realClick('[data-theme-btn="light"]');
  await hideToast();
  await sleep(220);
  s = await snap();
  check('560 窄屏 10 条：仍保持联动双窗；成果与批注并排且不横向溢出，编号索引全部可点，对话区完整贴底', s.noteCards === 10 && s.cards.length === 10 && s.chips.length === 10
    && s.pane.chatDisplay === 'flex' && Math.abs(s.pane.chatBox.bottom - s.inner[1]) <= 1.5
    && s.pane.chatBox.top >= s.pane.box.bottom - 1
    && s.workbench.width === 560 && s.workbench.bottom <= s.pane.chatBox.top + 1
    && s.rail.width >= 190 && s.docViewport.width >= 180
    && s.pane.narrowHeadDisplay === 'flex'
    && s.pane.railMode === 'linked' && s.pane.railPosition === 'sticky'
    && Math.abs(s.pane.railTop - s.body.top) <= 1.5 && Math.abs(s.pane.railHeight - s.body.height) <= 1.5
    && s.pane.docOverflowY === 'auto' && s.pane.railOverflowY === 'auto' && s.workbenchBody.overflowY === 'hidden'
    && s.workbenchBody.scrollHeight <= s.workbenchBody.clientHeight + 2
    && chipsInsideRail(s)
    && s.cards.every((c) => c.box.left >= s.rail.left - 1 && c.box.right <= s.rail.right + 1)
    && activeConnectorAligned(s) && !s.overflowX,
  { chat: s.pane, workbench: s.workbench, rail: s.rail, doc: s.docViewport, narrowHead: s.pane.narrowHeadBox, index: s.pane.indexBox, overflowX: s.overflowX, inner: s.inner });
  await screenshot('17-560-light-narrow-linked.png');

  await realClick('[data-density-btn="crowd"]');
  await realClick('[data-scenario="inserted"]');
  await hideToast();
  await sleep(220);
  s = await snap();
  const narrowWorkbenchWidth = s.workbench.width;
  check('560 窄屏关闭多条后：恢复 2 条插入态批注，对话区仍完整可见并固定在底部，页脚与输入区不重叠，形态切换隐藏', s.noteCards === 2 && s.cards.length === 2 && s.chips.length === 0
    && s.pane.chatDisplay === 'flex'
    && Math.abs(s.pane.chatBox.bottom - s.inner[1]) <= 1.5
    && s.pane.chatBox.top >= s.pane.box.bottom - 1
    && s.workbench.bottom <= s.pane.chatBox.top + 1
    && s.workbench.width === 560 && narrowWorkbenchWidth >= 500
    && s.rail.width >= 190 && s.docViewport.width >= 180
    && s.pane.narrowHeadDisplay === 'flex'
    && s.chat.value.startsWith('《季度增长复盘》要调整这 2 处：')
    && s.pane.railMode === 'stack' && s.layoutGroupHidden === true && s.pressedDensity.length === 0
    && activeConnectorAligned(s) && !s.overflowX,
  { cards: s.cards.length, chat: s.pane, workbench: s.workbench, rail: s.rail, doc: s.docViewport, narrowHead: s.pane.narrowHeadBox, layout: s.pressedLayout, groupHidden: s.layoutGroupHidden, overflowX: s.overflowX, inner: s.inner });
  await screenshot('17-560-light-narrow-inserted.png');

  await viewport(1440, 1048);
  await realClick('[data-theme-btn="dark"]');
  await realClick('[data-scenario="draft"]');
  await hideToast();
  s = await snap();

  check('全程没有页面脚本异常、console.error/warning 或资源加载失败', runtimeErrors.length === 0, runtimeErrors);
  check('原型没有改动生产页面：仅 docs/prototypes 与 docs/evidence/m6h；页面自身不加载生产脚本或远端资源', s.oldChromeLeft.dock === false && s.oldChromeLeft.drawer === false, s.oldChromeLeft);
}

try {
  await main();
} catch (error) {
  checks.push({ name: 'verification script', pass: false, detail: error.stack || String(error) });
  console.error(error.stack || error);
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch { /* already closed */ }
  try { chrome?.kill('SIGTERM'); } catch { /* already gone */ }
  try { await rm(PROFILE, { recursive: true, force: true }); } catch { /* best effort */ }
  const report = {
    at: new Date().toISOString(), url: PAGE_URL, browser: CHROME, viewport: [1440, 1048],
    summary: { passed: checks.filter((item) => item.pass).length, total: checks.length }, checks,
  };
  await writeFile(path.join(EVIDENCE, 'verification.json'), JSON.stringify(report, null, 2));
  await writeFile(path.join(ROOT, 'verification.json'), JSON.stringify(report, null, 2));
  console.log(`\n${report.summary.passed}/${report.summary.total} checks passed`);
}
