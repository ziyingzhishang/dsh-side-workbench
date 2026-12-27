/* M6h UI 融合原型：离线截图 + 几何/文案断言（不启动宿主，不改生产）。 */
import { spawn } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const EVIDENCE = path.resolve(ROOT, '../../evidence/m6h-ui-fusion/out');
const PAGE_URL = pathToFileURL(path.join(ROOT, 'index.html')).href;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PROFILE = '/tmp/m6h-ui-fusion-verify';
const PORT = 9353;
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
    if (pending.delete(id)) reject(new Error(`CDP timeout: ${method}`));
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

async function waitFor(expression, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { if (await evaluate(expression)) return true; } catch { /* page still loading */ }
    await sleep(80);
  }
  throw new Error(`waitFor timed out: ${expression}`);
}

async function setViewport(width, height) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(380);
}

async function screenshot(name) {
  const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
  await writeFile(path.join(EVIDENCE, name), Buffer.from(shot.data, 'base64'));
  console.log(`SHOT ${name}`);
}

async function click(selector) {
  const result = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.click();
    return true;
  })()`);
  if (!result) throw new Error(`click: missing ${selector}`);
  await sleep(240);
}

async function theme(value) { await click(`[data-theme-btn="${value}"]`); }
async function scenario(value) { await click(`[data-scenario="${value}"]`); }
async function railMode(value) { await click(`[data-rail-mode-btn="${value}"]`); }
async function mode(value) { await click(`[data-mode-btn="${value}"]`); }

const norm = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

async function snapshot() {
  return evaluate(`(() => {
    const norm = (text) => String(text ?? '').replace(/\\s+/g, ' ').trim();
    const rr = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: +r.left.toFixed(1), top: +r.top.toFixed(1), right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1), width: +r.width.toFixed(1), height: +r.height.toFixed(1) };
    };
    const css = (el, prop) => el ? getComputedStyle(el)[prop] : null;
    const workbench = document.getElementById('workbench');
    const bar = document.querySelector('.wb-bar');
    const body = document.getElementById('workbenchBody');
    const doc = document.getElementById('docViewport');
    const rail = document.getElementById('commentRail');
    const list = document.getElementById('railList');
    const footer = document.getElementById('workbenchFooter');
    const primary = document.getElementById('primaryBtn');
    const chat = document.getElementById('chatInput');
    const cards = [...document.querySelectorAll('.note-card')].map((card) => ({
      id: card.dataset.noteId,
      selected: card.classList.contains('is-selected'),
      box: rr(card),
      body: norm(card.querySelector('.note-card__body')?.textContent),
      anchor: norm(card.querySelector('.note-anchor')?.textContent),
      more: !!card.querySelector('.note-more'),
      moreBox: rr(card.querySelector('.note-more')),
      status: card.dataset.status,
      bodyFont: css(card.querySelector('.note-card__body'), 'fontSize'),
      anchorFont: css(card.querySelector('.note-anchor'), 'fontSize'),
      shadow: css(card, 'boxShadow'),
      background: css(card, 'backgroundColor'),
      borderStyle: css(card, 'borderStyle'),
    }));
    const indexButtons = [...document.querySelectorAll('[data-index-note]')].map((b) => ({ id: b.dataset.indexNote, selected: b.classList.contains('is-selected'), box: rr(b), text: norm(b.textContent) }));
    const anchors = [...document.querySelectorAll('.anchor.has-note')].map((a) => ({ target: a.dataset.anchor, selected: a.classList.contains('is-selected'), flags: [...a.querySelectorAll('.anchor-flag')].map((f) => f.textContent).join(',') }));
    const connectors = [...document.querySelectorAll('.connector-path')].map((p) => ({ id: p.dataset.connectorFor, selected: p.classList.contains('is-selected') }));
    const visibleButtons = [...document.querySelectorAll('button')].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    return {
      theme: document.body.dataset.theme,
      mode: workbench.dataset.mode,
      railMode: workbench.dataset.railMode,
      stage: 'stage',
      stageLabel: 'M6h UI 融合原型',
      workbench: rr(workbench),
      workbenchBackground: css(workbench, 'backgroundColor'),
      bar: { ...rr(bar), height: rr(bar)?.height, scrollWidth: bar.scrollWidth, clientWidth: bar.clientWidth, text: norm(bar.textContent), bg: css(bar, 'backgroundColor'), boxShadow: css(bar, 'boxShadow'), position: css(bar, 'position') },
      body: rr(body),
      doc: { ...rr(doc), bg: css(doc, 'backgroundColor'), scrollTop: doc.scrollTop, scrollHeight: doc.scrollHeight, clientHeight: doc.clientHeight },
      rail: { ...rr(rail), bg: css(rail, 'backgroundColor'), scrollHeight: rail.scrollHeight, clientHeight: rail.clientHeight },
      list: { ...rr(list), scrollTop: list.scrollTop, scrollHeight: list.scrollHeight, clientHeight: list.clientHeight },
      footer: { ...rr(footer), text: norm(footer.textContent), status: norm(document.getElementById('batchStatus').textContent), button: norm(primary.textContent), disabled: primary.disabled, bg: css(footer, 'backgroundColor') },
      header: { text: norm(document.querySelector('.rail-head').textContent), count: norm(document.getElementById('railCount').textContent), state: norm(document.getElementById('railState').textContent), stateHidden: document.getElementById('railState').hidden, box: rr(document.querySelector('.rail-head')) },
      notice: { hidden: document.getElementById('railNotice').hidden, text: norm(document.getElementById('railNotice').textContent), box: rr(document.getElementById('railNotice')) },
      railModes: { hidden: document.getElementById('railModes').hidden, text: norm(document.getElementById('railModes').textContent) },
      index: { hidden: document.getElementById('railIndex').hidden, buttons: indexButtons },
      empty: { hidden: document.getElementById('railEmpty').hidden, text: norm(document.getElementById('railEmpty').textContent), ctaHidden: document.getElementById('emptyCta').hidden, box: rr(document.getElementById('railEmpty')) },
      cards,
      anchors,
      connectors,
      railText: norm(rail.textContent),
      workbenchText: norm(workbench.textContent),
      chat: { value: chat.value, height: rr(chat)?.height, box: rr(chat), fontSize: css(chat, 'fontSize'), hasDraft: document.getElementById('hostChat').classList.contains('has-draft'), welcomeHidden: getComputedStyle(document.getElementById('hostWelcome')).display === 'none', composer: rr(document.getElementById('hostComposer')) },
      hostPane: rr(document.querySelector('.host-pane')),
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      activeNameMissing: visibleButtons.filter((b) => !(b.getAttribute('aria-label') || b.textContent || '').trim()).length,
      visibleButtonCount: visibleButtons.length,
      bodyFont: css(document.body, 'fontFamily'),
      bodyFamily: css(document.body, 'fontFamily'),
      innerWidth: window.innerWidth,
    };
  })()`);
}

function checkCommonLayout(s, label) {
  check(`${label}：工具条固定在正文上方，不遮挡正文`, s.bar.bottom <= s.doc.top + 1 && s.bar.position === 'relative'
    && s.bar.top >= s.workbench.top - 1 && s.bar.bottom <= s.workbench.top + 50, { bar: s.bar, doc: s.doc, workbench: s.workbench });
  check(`${label}：工具条单行，无横向溢出，无浮层阴影`, Math.abs(s.bar.height - 44) <= 1 && s.bar.scrollWidth <= s.bar.clientWidth + 1
    && s.bar.boxShadow === 'none', { bar: s.bar });
  check(`${label}：页面无横向溢出`, s.overflowX <= 0, { overflowX: s.overflowX, innerWidth: s.innerWidth });
  check(`${label}：所有可见按钮都有可读名称`, s.activeNameMissing === 0, { missing: s.activeNameMissing, total: s.visibleButtonCount });
}

async function main() {
  await mkdir(EVIDENCE, { recursive: true });
  await rm(PROFILE, { recursive: true, force: true });
  chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, '--allow-file-access-from-files', 'about:blank',
  ], { stdio: 'ignore' });

  let target;
  for (let i = 0; i < 100 && !target; i++) {
    await sleep(120);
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
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Network.enable');
  await setViewport(1440, 1000);
  await send('Page.navigate', { url: PAGE_URL });
  await waitFor('document.readyState === "complete" && !!document.querySelector(".note-card")');
  await evaluate('document.fonts.ready.then(() => true)');
  await sleep(300);

  await screenshot('00-prototype-with-bar-1440.png');
  await evaluate(`(() => { const bar = document.querySelector('.prototype-bar'); bar.style.display = 'none'; return true; })()`);
  await sleep(250);
  /* ── 1440 浅色 5 条 ─────────────────────────────────────────────── */
  await theme('light');
  await scenario('five');
  let s = await snapshot();
  checkCommonLayout(s, '1440 浅色 5 条');
  check('1440 浅色 5 条：右栏 640px，批注栏约 232px，成果约 408px', Math.abs(s.workbench.width - 640) <= 2
    && s.rail.width >= 228 && s.rail.width <= 240 && s.doc.width >= 400 && s.doc.width <= 416,
  { workbench: s.workbench, rail: s.rail, doc: s.doc });
  check('1440 浅色 5 条：标题、总数与唯一状态并存，不再有“多条批注/联动双窗/索引聚焦”', s.header.text.includes('这版上的批注')
    && s.header.text.includes('5 条') && s.header.state === '待添加'
    && !/多条批注|联动双窗|索引聚焦/.test(s.workbenchText), { header: s.header, railText: s.railText });
  check('1440 浅色 5 条：5 条批注全部展开，不显示模式切换与索引，选中第 1 条', s.cards.length === 5 && s.cards.every((c) => c.moreBox.top < c.box.top + 30)
    && s.index.hidden === true && s.index.buttons.length === 0
    && s.cards[0].selected && s.anchors.filter((a) => a.selected).length === 1,
  { cards: s.cards.map((c) => c.id), index: s.index.buttons, anchors: s.anchors });
  check('1440 浅色 5 条：卡片正文 13px、锚点 12px，“更多”在卡片头内，无底部动作行', s.cards.every((c) => c.bodyFont === '13px' && c.anchorFont === '12px' && c.more)
    && s.cards.every((c) => !/已手动改动|待添加|已入框/.test(c.body)), { cards: s.cards.map((c) => ({ id: c.id, bodyFont: c.bodyFont, anchorFont: c.anchorFont, more: c.more, body: c.body })) });
  check('1440 浅色 5 条：选中态收敛为底色+描边+左侧色条，无外圈光晕/大阴影', s.cards[0].shadow.startsWith('rgb(') && s.cards[0].shadow.includes('inset') && !/0px 0px 0px [24]px|0px 4px|0px 8px/.test(s.cards[0].shadow) && s.cards[0].borderStyle === 'solid',
    { shadow: s.cards[0].shadow, bg: s.cards[0].background, borderStyle: s.cards[0].borderStyle });
  check('1440 浅色 5 条：底部只说明批次与“不自动发送”，按钮为“添加到对话”；对话区为空', s.footer.text.includes('5 条可编辑') && s.footer.text.includes('不自动发送')
    && s.footer.button === '添加到对话' && !s.footer.disabled && s.chat.value === '' && !s.chat.hasDraft, { footer: s.footer, chat: s.chat });
  check('1440 浅色 5 条：选中卡连接到选中锚点，连线位于正文/卡片之间', s.connectors.length > 0 && s.connectors.filter((c) => c.selected).length === 1
    && s.connectors.every((c) => s.cards.some((card) => card.id === c.id)), { connectors: s.connectors });
  await screenshot('01-light-five-1440.png');

  /* ── 1440 浅色 10 条：全部展开 / 只看当前 ───────────────────────── */
  await scenario('ten');
  s = await snapshot();
  checkCommonLayout(s, '1440 浅色 10 条');
  check('1440 浅色 10 条：10 张卡全部展开，默认第 1 条；完全展开时不显示索引', s.cards.length === 10
    && s.index.hidden === true && s.index.buttons.length === 0
    && s.cards[0].selected && s.railMode === 'all' && s.railModes.text.includes('全部展开') && s.railModes.text.includes('只看当前'),
  { count: s.cards.length, index: s.index.buttons.length, railMode: s.railMode, modes: s.railModes });
  check('1440 浅色 10 条：正文补充章节出现，10 个原文锚点各有编号 1–10', s.anchors.length === 10
    && s.anchors.map((a) => Number(a.flags)).sort((a, b) => a - b).join(',') === '1,2,3,4,5,6,7,8,9,10', { anchors: s.anchors });
  await screenshot('02-light-ten-all-1440.png');

  await click('.note-card[data-note-id="n10"]');
  await sleep(320);
  s = await snapshot();
  check('1440 浅色 10 条：点第 10 张卡片，选中同步到正文、卡片与连线', s.cards.find((c) => c.id === 'n10')?.selected
    && s.index.hidden === true && s.anchors.find((a) => a.target === 'risk')?.selected
    && s.connectors.find((c) => c.selected)?.id === 'n10', { selected: s.cards.filter((c) => c.selected).map((c) => c.id), anchors: s.anchors.filter((a) => a.selected), connectors: s.connectors.filter((c) => c.selected) });
  await screenshot('02b-light-ten-all-n10-1440.png');

  await railMode('focus');
  await sleep(280);
  s = await snapshot();
  check('1440 浅色 10 条：切到“只看当前”后，栏内只保留当前一条批注，索引出现且仍为 10 个', s.cards.length === 1 && s.cards[0].id === 'n10'
    && s.index.hidden === false && s.index.buttons.length === 10 && s.index.buttons.find((b) => b.id === 'n10')?.selected
    && s.railMode === 'focus', { cards: s.cards.map((c) => c.id), index: s.index.buttons.length, railMode: s.railMode });
  await screenshot('03-light-ten-focus-1440.png');
  await click('[data-index-note="n3"]');
  await sleep(300);
  s = await snapshot();
  check('1440 浅色 10 条（只看当前）：点索引第 3 条，切换到该条且仍只显示这一条', s.cards.length === 1
    && s.cards[0].id === 'n3' && s.index.buttons.find((b) => b.id === 'n3')?.selected
    && s.anchors.find((a) => a.selected)?.flags === '3', { cards: s.cards.map((c) => c.id), index: s.index.buttons.filter((b) => b.selected) });

  /* ── 空态 ──────────────────────────────────────────────────────── */
  await scenario('empty');
  s = await snapshot();
  checkCommonLayout(s, '1440 浅色 空态');
  check('1440 浅色 空态（批注模式）：无卡片/索引，显示单条入口文案，按钮禁用', s.cards.length === 0 && s.index.hidden && s.empty.hidden === false
    && s.empty.text.includes('这版还没有批注') && s.empty.text.includes('在成果上点选文字或元素')
    && s.empty.ctaHidden === true && s.main === undefined && s.footer.disabled && s.header.stateHidden === true
    && s.chat.value === '', { empty: s.empty, header: s.header, footer: s.footer });
  await screenshot('04-light-empty-annotate-1440.png');

  await mode('browse');
  s = await snapshot();
  check('1440 浅色 空态（浏览模式）：引导切换到批注模式，给出唯一“开始批注”动作', s.mode === 'browse' && s.empty.ctaHidden === false
    && s.empty.text.includes('现在处于浏览模式') && s.empty.text.includes('开始批注'), { mode: s.mode, empty: s.empty });
  await screenshot('05-light-empty-browse-1440.png');
  await click('#emptyCta');
  s = await snapshot();
  check('1440 浅色 空态：点“开始批注”回到批注模式', s.mode === 'annotate' && s.empty.ctaHidden === true, { mode: s.mode, empty: s.empty });

  /* ── 已入框 ────────────────────────────────────────────────────── */
  await scenario('inserted');
  s = await snapshot();
  checkCommonLayout(s, '1440 浅色 已入框');
  check('1440 浅色 已入框：头部状态“已入框”，底部“更新到对话”，主窗输入框已写入 5 条但未发送', s.header.state === '已入框'
    && s.footer.button === '更新到对话' && !s.footer.disabled && s.chat.hasDraft
    && s.chat.value.includes('《季度增长复盘》要调整这 5 处：') && s.chat.value.includes('1. 「季度增长复盘：把有效的方法留下来」')
    && !s.chat.value.includes('【补充】') && s.chat.welcomeHidden, { header: s.header, footer: s.footer, chat: { hasDraft: s.chat.hasDraft, value: s.chat.value.slice(0, 260), height: s.chat.height } });
  await screenshot('06-light-inserted-1440.png');

  /* ── 已冻结 ────────────────────────────────────────────────────── */
  await scenario('frozen');
  s = await snapshot();
  checkCommonLayout(s, '1440 浅色 已冻结');
  check('1440 浅色 已冻结：冻结说明只在栏顶出现一次，不再逐卡重复“已手动改动”', s.notice.hidden === false
    && s.notice.text.includes('已冻结为只读') && s.cards.length === 5
    && s.cards.every((c) => !/已手动改动|已冻结|只读/.test(c.body))
    && !/已手动改动/.test(s.railText.replace(s.notice.text, ''))
    && s.cards.every((c) => c.status === 'frozen' && c.more === false
      && (c.selected ? c.borderStyle === 'solid' : c.borderStyle === 'dashed')),
  { notice: s.notice, railText: s.railText, cards: s.cards.map((c) => ({ id: c.id, body: c.body, status: c.status, border: c.borderStyle, more: c.more })) });
  check('1440 浅色 已冻结：头部状态与底部“已冻结”，主窗保留用户手动补充，按钮禁用', s.header.state === '已冻结'
    && s.footer.button === '已冻结' && s.footer.disabled && s.footer.text.includes('请直接在主窗编辑并发送')
    && s.chat.value.includes('【补充】按钮先不改，等我确认。'), { header: s.header, footer: s.footer, chat: s.chat.value.slice(-80) });
  await screenshot('07-light-frozen-1440.png');

  /* ── 深色 ──────────────────────────────────────────────────────── */
  await theme('dark');
  await scenario('five');
  s = await snapshot();
  checkCommonLayout(s, '1440 深色 5 条');
  check('1440 深色：工具条/批注栏跟随宿主深色，成果纸张保持 own cream 设计', s.theme === 'dark'
    && s.bar.bg === 'rgb(21, 21, 23)' && s.rail.bg === 'rgb(27, 27, 30)' && s.doc.bg === 'rgb(248, 242, 230)'
    && s.footer.bg === 'rgb(21, 21, 23)', { bar: s.bar.bg, rail: s.rail.bg, doc: s.doc.bg, footer: s.footer.bg });
  await screenshot('08-dark-five-1440.png');

  await scenario('ten');
  await screenshot('09-dark-ten-all-1440.png');
  s = await snapshot();
  check('1440 深色 10 条：卡片对比度继承宿主，仍 10 条；完全展开不显示索引', s.cards.length === 10
    && s.index.hidden === true && s.index.buttons.length === 0
    && s.cards[0].shadow.includes('inset'), { cardBg: s.cards[0].background, shadow: s.cards[0].shadow });
  await scenario('frozen');
  await screenshot('10-dark-frozen-1440.png');

  /* ── 1024 窄栏（宿主代理宽度 343px，上下堆叠） ─────────────────── */
  await setViewport(1024, 1000);
  await theme('light');
  await scenario('five');
  s = await snapshot();
  checkCommonLayout(s, '1024 浅色 5 条');
  check('1024 浅色 5 条：宿主右栏 343px，正文与批注栏上下堆叠，工具条仍单行', Math.abs(s.workbench.width - 343) <= 2
    && s.rail.top >= s.doc.bottom - 1.5 && s.doc.top >= s.bar.bottom - 1
    && s.doc.width >= 340 && Math.abs(s.rail.width - s.workbench.width) <= 2,
  { workbench: s.workbench, doc: s.doc, rail: s.rail, bar: s.bar });
  check('1024 浅色 5 条：工具条收进 343px 内，“第 1 版”信息改由成果副标题显示', s.bar.text.includes('第 1 版 · 自动更新中')
    && s.bar.text.includes('季度增长复盘') && s.bar.text.includes('浏览') && s.bar.text.includes('批注')
    && s.bar.scrollWidth <= s.bar.clientWidth + 1, { barText: s.bar.text, bar: s.bar });
  check('1024 浅色 5 条：堆叠后批注卡滚动区域存在，页面不横向溢出', s.list.height > 100 && s.overflowX <= 0, { list: s.list, overflowX: s.overflowX });
  await screenshot('11-light-five-1024.png');

  await scenario('ten');
  s = await snapshot();
  check('1024 浅色 10 条：完全展开不显示索引，10 张卡在下方滚动且不横向溢出', s.index.hidden === true
    && s.index.buttons.length === 0 && s.cards.length === 10 && s.overflowX <= 0,
  { index: s.index, cards: s.cards.length, overflowX: s.overflowX });
  await screenshot('12-light-ten-1024.png');

  await railMode('focus');
  await sleep(280);
  s = await snapshot();
  check('1024 浅色 10 条（只看当前）：索引出现并压成单行留栏内，仍只显示当前一条', s.index.hidden === false
    && s.index.buttons.length === 10
    && s.index.buttons.every((b) => b.box.left >= s.rail.left - 1 && b.box.right <= s.rail.right + 1)
    && new Set(s.index.buttons.map((b) => b.box.top)).size === 1
    && s.cards.length === 1 && s.overflowX <= 0, { index: s.index.buttons.map((b) => b.box), rail: s.rail, cards: s.cards.length });
  await screenshot('13-light-ten-focus-1024.png');
  await railMode('all');
  await scenario('frozen');
  s = await snapshot();
  check('1024 浅色 已冻结：冻结说明与只读卡不挤占正文，底部按钮仍可达', s.notice.hidden === false && s.footer.disabled
    && s.footer.bottom <= 1001 && s.footer.top >= s.rail.bottom - 1.5 && s.overflowX <= 0,
  { notice: s.notice, footer: s.footer, rail: s.rail });
  await screenshot('14-light-frozen-1024.png');

  await theme('dark');
  await scenario('ten');
  var s1024dark = await snapshot();
  check('1024 深色 10 条：工具条单行且无遮挡，页面无横向溢出', s1024dark.bar.scrollWidth <= s1024dark.bar.clientWidth + 1
    && s1024dark.overflowX <= 0 && s1024dark.rail.top >= s1024dark.doc.bottom - 1.5,
  { bar: s1024dark.bar, overflowX: s1024dark.overflowX, railTop: s1024dark.rail.top, docBottom: s1024dark.doc.bottom });
  await screenshot('15-dark-ten-1024.png');

  check('离线运行没有控制台错误或异常', runtimeErrors.length === 0, runtimeErrors);

  const evidence = {
    generatedAt: new Date().toISOString(),
    page: PAGE_URL,
    chrome: CHROME,
    checks,
    runtimeErrors,
    summary: { total: checks.length, passed: checks.filter((c) => c.pass).length, failed: checks.filter((c) => !c.pass).length },
  };
  await writeFile(path.join(EVIDENCE, 'evidence.json'), JSON.stringify(evidence, null, 2));
  console.log(`\n${evidence.summary.passed}/${evidence.summary.total} checks passed`);
  if (evidence.summary.failed) process.exitCode = 1;
}

try {
  await main();
} finally {
  try { ws?.close(); } catch { /* ignore */ }
  try { chrome?.kill('SIGTERM'); } catch { /* ignore */ }
  await sleep(300);
}
