/* 批注回应通道审校原型：离线截图 + 交互断言（不启动宿主、不接真实会话、不发送消息）。 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const EVIDENCE = path.resolve(ROOT, '../../evidence/review-reply-channel/out');
const SOURCE = path.join(ROOT, 'index.html');
const PRESENTATION = '/Users/xudong/Documents/04_AI_Space/AI 统一/批注回应通道_交互原型.html';
const PAGE_URL = pathToFileURL(PRESENTATION).href;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PROFILE = '/tmp/review-reply-channel-verify';
const PORT = 9362;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const EXPECTED_NOTES = [
  {
    ref: 1,
    target: '季度增长复盘：把有效的方法留下来',
    note: '标题先给结论，现在像文章标题。',
    reply: '建议改为「季度增长复盘：先守住复购」；标题更短，结论更靠前。',
    change: { edits: [{ oldText: '季度增长复盘：把有效的方法留下来', newText: '季度增长复盘：先守住复购' }] }
  },
  {
    ref: 2,
    target: '查看下季度行动',
    note: '按钮不像行动入口，读起来更像跳转链接。',
    reply: '建议改为「查看下季度行动清单」；把『清单』这个交付物说清楚。',
    change: { edits: [{ oldText: '查看下季度行动', newText: '查看下季度行动清单' }] }
  },
  {
    ref: 3,
    target: '先把复购守住，再谈新增渠道。',
    note: '这是全篇最重要的判断，应该单独成段。',
    reply: '同意。建议把这句话单独成段，保持原句，不改写。'
  },
  {
    ref: 4,
    target: '每周只复盘一个瓶颈，不改整张表。',
    note: '少了时间范围，读起来像永远不改。',
    reply: '建议改为「每周只复盘一个瓶颈，季度内不改整张表。」补上时间范围。',
    change: { edits: [{ oldText: '每周只复盘一个瓶颈，不改整张表。', newText: '每周只复盘一个瓶颈，季度内不改整张表。' }] }
  }
];
const EXPECTED_REPLIES = EXPECTED_NOTES.map((note) => {
  const item = { ref: note.ref, reply: note.reply };
  if (note.change) item.change = { edits: note.change.edits.map((edit) => ({ oldText: edit.oldText, newText: edit.newText })) };
  return item;
});
const EXPECTED_BODY_JSON = JSON.stringify(EXPECTED_REPLIES, null, 2);
const EXPECTED_REPLY_PARAMS = { batchId: 'R-7', items: EXPECTED_REPLIES };
const SHORT_REQUEST = '请处理共享案台里的这 4 条批注（批次 R-7）。';
const INTERRUPTION = '补充一句：第 2 条按钮就按你的建议改。';

const checks = [];
const runtimeErrors = [];
const screenshots = [];
let chrome;
let ws;
let nextId = 1;
const pending = new Map();

function check(name, pass, detail) {
  checks.push({ name, pass: Boolean(pass) });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}`);
  if (!pass) {
    const entry = checks[checks.length - 1];
    entry.detail = detail ?? null;
    console.log(JSON.stringify(detail, null, 2));
  }
}

async function send(method, params = {}) {
  const id = nextId++;
  const done = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  ws.send(JSON.stringify({ id, method, params }));
  const timer = setTimeout(() => {
    if (pending.delete(id)) reject(new Error(`CDP timeout: ${method}`));
  }, 30000);
  try {
    return await done;
  } finally {
    clearTimeout(timer);
  }
}

async function evaluate(expression, awaitPromise = true) {
  const result = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'Runtime.evaluate failed');
  }
  return result.result?.value;
}

async function waitFor(expression, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      if (await evaluate(expression)) return true;
    } catch {
      /* page still loading */
    }
    await sleep(80);
  }
  throw new Error(`waitFor timed out: ${expression}`);
}

async function setViewport(width, height) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(220);
}

async function click(selector) {
  const result = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.click();
    return true;
  })()`);
  if (!result) throw new Error(`click: missing ${selector}`);
  await sleep(260);
}

async function setState({ channel, batch, scene, theme }) {
  if (channel) await click(`[data-channel-btn="${channel}"]`);
  if (batch && channel !== 'current') await click(`[data-batch-btn="${batch}"]`);
  if (scene) await click(`[data-scene-btn="${scene}"]`);
  if (theme) await click(`[data-theme-btn="${theme}"]`);
  await evaluate('window.scrollTo(0, 0); true');
}

async function screenshot(name) {
  await evaluate('window.scrollTo(0, 0); true');
  await sleep(160);
  const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
  await writeFile(path.join(EVIDENCE, name), Buffer.from(shot.data, 'base64'));
  screenshots.push(name);
  console.log(`SHOT ${name}`);
}

async function snapshot() {
  return evaluate(`(() => {
    const $ = (sel, root = document) => root.querySelector(sel);
    const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
    const normalize = (value) => String(value ?? '').replace(/\\s+/g, ' ').trim();
    const text = (el) => el ? normalize(el.textContent) : '';
    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: +r.left.toFixed(1), top: +r.top.toFixed(1), right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1), width: +r.width.toFixed(1), height: +r.height.toFixed(1) };
    };
    const visible = (el) => {
      if (!el) return false;
      if (el.closest('[hidden]')) return false;
      let detailsAncestor = el.parentElement;
      while (detailsAncestor) {
        if (detailsAncestor.tagName === 'DETAILS' && !detailsAncestor.open) {
          const summary = detailsAncestor.querySelector(':scope > summary');
          if (!summary || !summary.contains(el)) return false;
        }
        detailsAncestor = detailsAncestor.parentElement;
      }
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
    };
    const parseColor = (value) => (String(value || '').match(/[0-9.]+/g) || []).map(Number);
    const channel = (value) => {
      const s = value / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    const lum = (value) => {
      const [r, g, b] = parseColor(value);
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const contrast = (a, b) => {
      const l1 = lum(a);
      const l2 = lum(b);
      return Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2));
    };
    const backgroundOf = (el) => {
      let node = el;
      while (node) {
        const bg = getComputedStyle(node).backgroundColor;
        const parts = parseColor(bg);
        if (bg !== 'transparent' && !(parts.length === 4 && parts[3] === 0)) return bg;
        node = node.parentElement;
      }
      return 'rgb(255, 255, 255)';
    };
    const audit = (name, el) => el ? { name, ratio: contrast(getComputedStyle(el).color, backgroundOf(el)) } : { name, ratio: null };
    const cards = $$('.note-card');
    return {
      datasets: { ...document.body.dataset },
      title: text($('.proto-bar__heading h1')),
      protoTag: text($('.proto-tag')),
      disclaimer: text($('.proto-disclaimer')),
      protoNote: text($('.proto-bar__heading p')),
      pageText: normalize(document.body.innerText),
      controls: {
        channel: Object.fromEntries($$('[data-channel-btn]').map((b) => [b.dataset.channelBtn, { pressed: b.getAttribute('aria-pressed'), disabled: b.disabled }])),
        batch: Object.fromEntries($$('[data-batch-btn]').map((b) => [b.dataset.batchBtn, { pressed: b.getAttribute('aria-pressed'), disabled: b.disabled }])),
        scene: Object.fromEntries($$('[data-scene-btn]').map((b) => [b.dataset.sceneBtn, { pressed: b.getAttribute('aria-pressed') }])),
        theme: Object.fromEntries($$('[data-theme-btn]').map((b) => [b.dataset.themeBtn, { pressed: b.getAttribute('aria-pressed') }])),
        batchLockHint: text($('#batchLockHint')),
        batchLockHidden: $('#batchLockHint').hidden
      },
      signal: {
        tone: $('#signal').dataset.tone,
        title: text($('#signalTitle')),
        scene: text($('#signalScene')),
        sub: text($('#signalSub')),
        visible: text($('#signalVisible')),
        pair: text($('#signalPair')),
        interrupt: text($('#signalInterrupt')),
        visibleCellWarn: $('#signalVisibleCell').classList.contains('is-warn'),
        visibleCellOk: $('#signalVisibleCell').classList.contains('is-ok'),
        interruptCellWarn: $('#signalInterruptCell').classList.contains('is-warn'),
        interruptCellOk: $('#signalInterruptCell').classList.contains('is-ok')
      },
      rail: {
        count: text($('#railCount')),
        state: text($('#railState')),
        stateWarn: $('#railState').classList.contains('is-warn'),
        source: text($('#railSource')),
        noticeHidden: $('#railNotice').hidden,
        notice: $('#railNotice').hidden ? null : text($('#railNotice')),
        noticeClass: $('#railNotice').className
      },
      cards: cards.map((card) => ({
        ref: Number(card.dataset.ref),
        active: card.classList.contains('is-active'),
        current: card.getAttribute('aria-current'),
        target: text($('.note-target', card)),
        note: text($('.note-block--user .note-block__text', card)),
        reply: text($('.note-block--reply .note-block__text', card)),
        hasNoReply: !!$('.note-noreply', card),
        pair: text($('.note-pair', card)),
        source: text($('.note-source', card)),
        sourceWait: $('.note-source').classList.contains('note-source--wait'),
        hasDiff: !!$('.note-diff', card),
        diffText: text($('.note-diff', card)),
        box: rect(card)
      })),
      targets: $$('.target').map((target) => ({
        ref: Number(target.dataset.ref),
        active: target.classList.contains('is-active'),
        current: target.getAttribute('aria-current'),
        label: target.getAttribute('aria-label'),
        text: text(target),
        box: rect(target)
      })),
      toolCards: $$('.tool-card').map((card) => {
        const details = $('.tool-params', card);
        const pre = $('[data-tool-params]', card);
        return {
          tool: card.dataset.tool,
          title: text($('.tool-card__title', card)),
          meta: text($('.tool-card__meta', card)),
          status: text($('.tool-state', card)),
          detailsOpen: details ? details.open : null,
          summary: text($('.tool-params > summary', card)),
          params: pre?.textContent ?? null,
          paramsInsideDetails: !!pre?.closest('details'),
          paramsVisible: pre ? visible(pre) : false
        };
      }),
      codeFence: {
        present: !!$('.code-fence'),
        visible: visible($('.code-fence')),
        text: $('.code-fence__body')?.textContent ?? null,
        insideDetails: !!$('.code-fence')?.closest('details'),
        bodyOverflowY: $('.code-fence__body') ? getComputedStyle($('.code-fence__body')).overflowY : null
      },
      chat: {
        innerText: normalize($('#chatScroll').innerText),
        annotationCount: $$('.proto-annot').length,
        annotations: $$('.proto-annot').map((item) => text(item)),
        annotationTags: $$('.proto-annot__tag').map((item) => text(item)),
        annotationNums: $$('.proto-annot__num').map((item) => text(item)),
        userMessages: $$('.msg--user [data-user-message]').map((item) => normalize(item.textContent)),
        assistantSummaries: $$('.msg--assistant .msg__summary').map((item) => text(item)),
        assistantText: normalize($('.msg--assistant .msg__bubble')?.innerText || ''),
        assistantHasTool: !!$('.msg--assistant .tool-card'),
        assistantHasPre: !!$('.msg--assistant pre'),
        assistantHasCode: !!$('.msg--assistant .code-fence'),
        batchScroll: (() => {
          const el = $('.batch-text');
          return el ? { overflowY: getComputedStyle(el).overflowY, tabIndex: el.tabIndex } : null;
        })()
      },
      review: {
        title: text($('#reviewTitle')),
        explain: text($('#reviewExplain')),
        bullets: $$('#reviewBullets li').map((item) => text(item)),
        boundary: text($('#reviewBoundary')),
        askCount: $$('.asks li').length,
        asks: $$('.asks li').map((item) => text(item)),
        tags: $$('.ask-tag').map((item) => text(item)),
        keys: $$('.ask-key').map((item) => text(item)),
        reco: text($('.review-reco'))
      },
      compare: {
        headers: $$('thead th').map((item) => text(item)),
        rows: $$('tbody tr').map((row) => ({ label: text($('th', row)), cells: $$('td', row).map((cell) => text(cell)) })),
        retryNote: text($('.retry-note'))
      },
      footer: {
        disclaimer: text($('.page-foot p')),
        second: normalize($('.page-foot p:last-child').textContent)
      },
      artifacts: {
        paperBg: getComputedStyle($('#artifact')).backgroundColor,
        paperColor: getComputedStyle($('#artifact')).color,
        paperLum: +lum(getComputedStyle($('#artifact')).backgroundColor).toFixed(3),
        paperInkLum: +lum(getComputedStyle($('#artifact')).color).toFixed(3),
        paperActiveBg: getComputedStyle($('.target.is-active')).backgroundColor,
        paperActiveColor: getComputedStyle($('.target.is-active')).color,
        paperActiveContrast: contrast(getComputedStyle($('.target.is-active')).color, getComputedStyle($('.target.is-active')).backgroundColor)
      },
      theme: {
        surface: getComputedStyle($('.panel--chat')).backgroundColor,
        surfaceLum: +lum(getComputedStyle($('.panel--chat')).backgroundColor).toFixed(3),
        bodyBg: getComputedStyle(document.body).backgroundColor,
        bodyLum: +lum(getComputedStyle(document.body).backgroundColor).toFixed(3)
      },
      contrast: [
        audit('review-explain', $('.review-explain')),
        audit('review-boundary', $('.review-boundary')),
        audit('ask-q', $('.ask-q')),
        audit('ask-hint', $('.ask-hint')),
        audit('note-target', $('.note-target')),
        audit('note-block-text', $('.note-block__text')),
        audit('note-source', $('.note-source')),
        audit('signal-cell', $('.signal__cell strong')),
        audit('proto-note', $('.proto-bar__heading p')),
        audit('proto-tag', $('.proto-tag')),
        audit('review-title', $('#reviewTitle')),
        audit('summary', $('.msg__summary')),
        audit('batch-text', $('.batch-text')),
        audit('review-reco', $('.review-reco'))
      ].filter((item) => item.ratio !== null),
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      visibleButtons: $$('button').filter(visible).length,
      unnamedButtons: $$('button').filter(visible).filter((b) => !(b.getAttribute('aria-label') || b.textContent || '').trim()).length,
      boxes: {
        protoBar: rect($('.proto-bar')),
        workspace: rect($('.workspace')),
        chat: rect($('.panel--chat')),
        workbench: rect($('.panel--workbench')),
        review: rect($('.panel--review')),
        reviewExplain: rect($('.review-explain')),
        paper: rect($('#artifact')),
        rail: rect($('.rail')),
        compare: rect($('.compare')),
        signal: rect($('.signal'))
      },
      getProto: {
        batchId: window.__PROTO__.batchId,
        bodyJson: window.__PROTO__.bodyJson,
        replyParamsJson: JSON.stringify(window.__PROTO__.replyParams, null, 2),
        readParamsJson: JSON.stringify(window.__PROTO__.readParams, null, 2),
        shortRequest: window.__PROTO__.shortRequest,
        interruption: window.__PROTO__.interruption,
        fullBatch: window.__PROTO__.fullBatch
      }
    };
  })()`);
}

function cardContentOk(cards, source, paired = true) {
  if (!Array.isArray(cards) || cards.length !== EXPECTED_NOTES.length) return false;
  return EXPECTED_NOTES.every((note, index) => {
    const card = cards[index];
    if (card.ref !== note.ref || card.target !== note.target || card.note !== note.note) return false;
    if (card.pair !== (paired ? '已配对' : '未配对')) return false;
    if (card.source !== (paired ? source : '状态：等待回执 · 未配对')) return false;
    if (card.sourceWait !== !paired) return false;
    if (paired) {
      if (card.reply !== note.reply || card.hasNoReply) return false;
      if (card.hasDiff !== Boolean(note.change)) return false;
      if (note.change) {
        const edit = note.change.edits[0];
        if (!card.diffText.includes(edit.oldText) || !card.diffText.includes(edit.newText)) return false;
      }
    } else {
      if (!card.hasNoReply || !card.reply.includes('尚无回应')) return false;
      if (card.hasDiff) return false;
    }
    return true;
  });
}

function minContrast(snapshot) {
  const ratios = snapshot.contrast.map((item) => item.ratio).filter((value) => typeof value === 'number');
  return ratios.length ? Math.min(...ratios) : 0;
}

async function main() {
  await mkdir(EVIDENCE, { recursive: true });
  await rm(EVIDENCE, { recursive: true, force: true });
  await mkdir(EVIDENCE, { recursive: true });
  await mkdir(ROOT, { recursive: true });

  const sourceBuffer = await readFile(SOURCE);
  const presentationBuffer = await readFile(PRESENTATION).catch(() => null);
  if (!presentationBuffer) throw new Error(`呈报文件不存在：${PRESENTATION}`);
  const sourceHash = createHash('sha256').update(sourceBuffer).digest('hex');
  const presentationHash = createHash('sha256').update(presentationBuffer).digest('hex');
  check(
    '根目录呈报文件与仓库 index.html 字节一致',
    Buffer.compare(sourceBuffer, presentationBuffer) === 0,
    { sourceHash, presentationHash, sourceBytes: sourceBuffer.length, presentationBytes: presentationBuffer.length }
  );

  const sourceHtml = sourceBuffer.toString('utf8');
  const externalPatterns = [
    ['外部样式表', /<link[^>]+rel=["']?stylesheet/i],
    ['外部脚本', /<script[^>]+\bsrc\s*=/i],
    ['@import', /@import\b/i],
    ['http(s) 链接', /\bhttps?:\/\//i],
    ['图片标签', /<img\b/i],
    ['iframe', /<iframe\b/i],
    ['CSS url(http)', /url\(\s*["']?https?:/i]
  ];
  const externalFound = externalPatterns.filter(([, pattern]) => pattern.test(sourceHtml)).map(([name]) => name);
  check(
    '原型为单文件自包含（无外部 CSS/JS/字体/图片引用）',
    externalFound.length === 0
      && !/href=["'][^"']*\.css/i.test(sourceHtml)
      && !/src=["'][^"']*\.js/i.test(sourceHtml)
      && !/<script[^>]+type=["']module/i.test(sourceHtml),
    { externalFound }
  );
  check(
    '原型使用内联经典脚本与内联样式，可直接 file:// 打开',
    (sourceHtml.match(/<script(?:\s[^>]*)?>/g) || []).length === 1
      && (sourceHtml.match(/<style>/g) || []).length === 1
      && !/<script[^>]+type=["']module/i.test(sourceHtml),
    { scripts: (sourceHtml.match(/<script(?:\s[^>]*)?>/g) || []).length, styles: (sourceHtml.match(/<style>/g) || []).length }
  );

  await rm(PROFILE, { recursive: true, force: true });
  chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, '--allow-file-access-from-files', 'about:blank'
  ], { stdio: 'ignore' });

  let target;
  for (let i = 0; i < 120 && !target; i++) {
    await sleep(120);
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json`).then((response) => response.json());
      target = list.find((item) => item.type === 'page');
    } catch {
      /* Chrome still starting */
    }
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
      runtimeErrors.push({ type: `console.${message.params.type}`, text: message.params.args?.map((arg) => arg.value || arg.description).join(' ') });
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
  await setViewport(1440, 1100);
  await send('Page.navigate', { url: PAGE_URL });
  await waitFor('document.readyState === "complete" && !!document.querySelector(".note-card") && !!window.__PROTO__');
  await evaluate('document.fonts.ready.then(() => true)');
  await sleep(350);

  /* ── 1. 初始：建议 / 完整批次 / 正常 / 浅色 ─────────────── */
  let s = await snapshot();
  check(
    '初始状态为建议 / 完整批次 / 正常回合 / 浅色',
    s.datasets.channel === 'proposal' && s.datasets.batch === 'full' && s.datasets.scene === 'normal' && s.datasets.theme === 'light',
    s.datasets
  );
  check(
    '初始分段控件选中建议 / 完整批次 / 正常 / 浅色，aria-pressed 同步',
    s.controls.channel.proposal.pressed === 'true'
      && s.controls.batch.full.pressed === 'true'
      && s.controls.scene.normal.pressed === 'true'
      && s.controls.theme.light.pressed === 'true',
    s.controls
  );
  check(
    '顶部品牌、标题与演示边界文字正确',
    s.protoTag === '交互原型 · 待审校'
      && s.title === '批注回应：从对话正文移到工具通道'
      && s.disclaimer === '演示控制，不属于产品界面'
      && s.protoNote.includes('演示数据，不连接真实会话、不发送消息。'),
    { protoTag: s.protoTag, title: s.title, disclaimer: s.disclaimer, protoNote: s.protoNote }
  );
  check(
    '页脚写全“演示数据，不连接真实会话、不发送消息、不修改成果”',
    s.footer.disclaimer.includes('演示数据，不连接真实会话、不发送消息、不修改成果'),
    s.footer
  );
  check(
    '页面不出现“已确认”“已批准”“已上线”“已通过”等暗示机制已经通过的字样',
    !/已确认|已批准|已上线|已通过/.test(s.pageText),
    s.pageText.match(/已确认|已批准|已上线|已通过/g)
  );
  check(
    '成果页有四个带编号的批注目标，目标文字与数据源一致',
    s.targets.length === 4
      && s.targets.every((target, index) => target.ref === index + 1 && target.label === `批注目标 ${index + 1}：${EXPECTED_NOTES[index].target}`),
    s.targets
  );
  check('初始批注栏标题为“4 条 · 批次 R-7”，配对状态为已回填 4/4', s.rail.count === '4 条 · 批次 R-7' && s.rail.state === '已回填 4/4', s.rail);
  check(
    '建议正常：四张批注卡的目标、用户批注、AI 回应、来源与改稿建议均来自数据源',
    cardContentOk(s.cards, '来源：工具调用 / R-7', true),
    s.cards
  );
  check(
    '建议正常：reply 工具卡可见，标题 / 副标 / 状态正确',
    s.toolCards.length === 1
      && s.toolCards[0].tool === 'reply'
      && s.toolCards[0].title === '回填批注回应'
      && s.toolCards[0].meta === '4 条 · 批次 R-7'
      && s.toolCards[0].status === '已完成',
    s.toolCards
  );
  check(
    '建议正常：主对话不出现 JSON 代码围栏与 read 工具卡',
    s.codeFence.present === false && !s.toolCards.some((tool) => tool.tool === 'read'),
    { codeFence: s.codeFence, tools: s.toolCards.map((tool) => tool.tool) }
  );
  check(
    '建议正常：reply 工具参数默认折叠在“查看参数”的 details 中',
    s.toolCards[0].detailsOpen === false
      && s.toolCards[0].summary === '查看参数'
      && s.toolCards[0].paramsInsideDetails === true
      && s.toolCards[0].paramsVisible === false,
    s.toolCards[0]
  );
  check(
    '建议正常：收起时正文可见文本不含工具参数 JSON',
    !s.chat.innerText.includes('"items"') && !s.chat.innerText.includes('"oldText"') && !s.chat.innerText.includes('"batchId"'),
    s.chat.innerText.slice(0, 520)
  );
  check(
    '建议正常：工具参数与正文 JSON 同源（items 完全一致，batchId=R-7）',
    s.toolCards[0].params === JSON.stringify(EXPECTED_REPLY_PARAMS, null, 2)
      && s.getProto.bodyJson === EXPECTED_BODY_JSON
      && s.getProto.replyParamsJson === JSON.stringify(EXPECTED_REPLY_PARAMS, null, 2)
      && s.getProto.batchId === 'R-7',
    { params: s.toolCards[0].params, bodyJson: s.getProto.bodyJson }
  );
  check(
    '建议正常：主对话有两条“原型标注”小条，带①②编号，指向工具卡与折叠参数',
    s.chat.annotationCount === 2
      && s.chat.annotationTags.length === 2
      && s.chat.annotationTags.every((tag) => tag === '原型标注')
      && s.chat.annotationNums.join('') === '①②'
      && s.chat.annotations.join(' ').includes('reply 工具卡')
      && s.chat.annotations.join(' ').includes('默认折叠'),
    { annotations: s.chat.annotations, nums: s.chat.annotationNums }
  );
  check(
    '审校说明标题随通道与状态动态变化（建议 / 正常回合 / 完整批次）',
    s.review.title === '建议：工具卡 · 正常回合 · 完整批次（第 1 步）',
    s.review.title
  );
  check(
    '审校说明含 3 条“请看这里”和 1 句“边界/代价”',
    s.review.bullets.length === 3 && s.review.bullets.every((bullet) => bullet.length > 6) && s.review.boundary.startsWith('边界/代价'),
    s.review
  );
  check(
    '审校说明边界诚实指出工具卡仍会出现、不是完全无痕',
    s.review.boundary.includes('工具卡') && (s.review.boundary.includes('不是完全无痕') || s.review.boundary.includes('宿主')),
    s.review.boundary
  );
  check(
    '四条待拍板问题 A–D 齐全，每项标记“需要你拍板”',
    s.review.keys.join('') === 'ABCD'
      && s.review.askCount === 4
      && s.review.tags.length === 4
      && s.review.tags.every((tag) => tag === '需要你拍板'),
    { keys: s.review.keys, tags: s.review.tags, asks: s.review.asks }
  );
  check(
    '审校问题覆盖：工具卡取舍 / 参数折叠 / 短句+读取 / 重试语义',
    s.review.asks[0].includes('保留一张工具卡') && s.review.asks[0].includes('完全无痕')
      && s.review.asks[1].includes('工具参数默认折叠')
      && s.review.asks[2].includes('短句') && s.review.asks[2].includes('读取工具') && s.review.asks[2].includes('完整自然语言批次')
      && s.review.asks[3].includes('由用户点击带入') && s.review.asks[3].includes('不自动向 AI 发请求') && s.review.asks[3].includes('batchId'),
    s.review.asks
  );
  check(
    '审校说明给出建议：近期先做工具卡通道，终态作为宿主能力单独立项',
    s.review.reco.includes('近期先做工具卡通道；终态作为宿主能力单独立项。'),
    s.review.reco
  );
  check(
    '对比表列出现状 / 建议 / 终态三列，行覆盖五项必需内容',
    ['现状：JSON 在对话', '建议：工具卡', '终态：宿主侧通道'].every((header) => s.compare.headers.includes(header))
      && ['主对话可见内容', '回应配对依据', '用户插话后', '重试', '需要的改动'].every((label) => s.compare.rows.some((row) => row.label === label)),
    s.compare
  );
  check(
    '对比表重试语义包含用户点击带入、不自动发送、补发一句请求、按 batchId 回填',
    s.compare.retryNote.includes('由用户点击带入')
      && s.compare.retryNote.includes('原型不自动向 AI 发送请求')
      && s.compare.retryNote.includes('重新带入整批')
      && s.compare.retryNote.includes('补发一句请求')
      && s.compare.retryNote.includes('按 batchId 回填'),
    s.compare.retryNote
  );
  check(
    '关键差异横条一眼说明：建议通道主对话可见工具卡、按 batchId 配对、插话后仍可回填',
    s.signal.tone === 'proposal'
      && s.signal.visible.includes('工具卡')
      && s.signal.pair.includes('batchId')
      && s.signal.interrupt.startsWith('能'),
    s.signal
  );
  check(
    '1440 首屏无横向溢出，所有可见按钮都有可读名称',
    s.overflowX <= 0 && s.unnamedButtons === 0,
    { overflowX: s.overflowX, unnamedButtons: s.unnamedButtons, visibleButtons: s.visibleButtons }
  );
  check(
    '1440 首屏同时可见主对话 / 共享案台 / 审校说明',
    s.boxes.chat.top < s.innerHeight
      && s.boxes.workbench.top < s.innerHeight
      && s.boxes.review.top < s.innerHeight
      && s.boxes.reviewExplain.top < s.innerHeight
      && s.boxes.chat.width > 300
      && s.boxes.workbench.width > 500
      && s.boxes.review.width > 250,
    s.boxes
  );
  check('浅色主题关键文字对比度全部 ≥ 4.5', s.contrast.length >= 10 && minContrast(s) >= 4.5, s.contrast);
  check(
    '初始目标与批注卡联动：第 1 条为 active',
    s.targets.filter((target) => target.active).map((target) => target.ref).join(',') === '1'
      && s.cards.filter((card) => card.active).map((card) => card.ref).join(',') === '1',
    { targets: s.targets.map((target) => ({ ref: target.ref, active: target.active })), cards: s.cards.map((card) => ({ ref: card.ref, active: card.active })) }
  );
  await screenshot('00-proposal-full-normal-1440.png');

  /* ── 2. 工具详情默认关闭，点击后展开 ───────────────────── */
  await click('.tool-card[data-tool="reply"] .tool-params > summary');
  await sleep(200);
  s = await snapshot();
  const openReply = s.toolCards.find((tool) => tool.tool === 'reply');
  check(
    '点击“查看参数”后工具详情展开，结构化参数可见且可解析',
    openReply.detailsOpen === true
      && openReply.paramsVisible === true
      && JSON.stringify(JSON.parse(openReply.params)) === JSON.stringify(EXPECTED_REPLY_PARAMS),
    openReply
  );
  check(
    '工具详情展开后主对话仍无 JSON 代码围栏，批注栏仍 4/4',
    s.codeFence.present === false && s.rail.state === '已回填 4/4' && s.chat.innerText.includes('"items"'),
    { codeFence: s.codeFence, rail: s.rail, hasItems: s.chat.innerText.includes('"items"') }
  );
  await evaluate('document.querySelector(\'[data-tool-params="reply"]\').scrollIntoView({ block: "nearest" }); true');
  await sleep(150);
  await screenshot('01-proposal-tool-params-open-1440.png');
  await click('.tool-card[data-tool="reply"] .tool-params > summary');
  await sleep(160);
  s = await snapshot();
  check(
    '再次点击“查看参数”可收起，参数内容不再算正文可见',
    s.toolCards[0].detailsOpen === false && s.toolCards[0].paramsVisible === false && !s.chat.innerText.includes('"items"'),
    s.toolCards[0]
  );

  /* ── 3. 现状：JSON 在对话 · 正常回合 ───────────────────── */
  await setState({ channel: 'current' });
  s = await snapshot();
  check(
    '现状正常：主对话出现 JSON 代码围栏，无工具卡',
    s.codeFence.present === true
      && s.codeFence.visible === true
      && s.toolCards.length === 0
      && s.codeFence.insideDetails === false,
    { codeFence: s.codeFence, toolCards: s.toolCards }
  );
  check(
    '现状正常：正文 JSON 由 JSON.stringify(replies, null, 2) 生成，内容与数据源一致',
    s.codeFence.text === EXPECTED_BODY_JSON && s.getProto.bodyJson === EXPECTED_BODY_JSON,
    { body: s.codeFence.text }
  );
  check(
    '现状正常：JSON 代码围栏可内部滚动、不可折叠',
    s.codeFence.bodyOverflowY === 'auto',
    { overflowY: s.codeFence.bodyOverflowY }
  );
  check(
    '现状正常：批注栏 4/4，来源标签写明“从正文 JSON 解析”',
    s.rail.state === '已回填 4/4'
      && s.rail.source === '来源：从正文 JSON 解析'
      && cardContentOk(s.cards, '来源：从正文 JSON 解析', true),
    { rail: s.rail, cards: s.cards }
  );
  check(
    '现状正常：4 张卡均显示 AI 回应，改稿建议仅出现在有 change 的三条',
    s.cards.every((card) => card.reply.length > 0 && !card.hasNoReply)
      && s.cards.filter((card) => card.hasDiff).map((card) => card.ref).join(',') === '1,2,4',
    s.cards
  );
  check(
    '现状正常：批次呈现控件禁用并固定为完整批次',
    s.controls.batch.full.pressed === 'true'
      && s.controls.batch.full.disabled === true
      && s.controls.batch.short.disabled === true
      && s.controls.batchLockHidden === false
      && s.controls.batchLockHint === '现状固定完整批次',
    s.controls
  );
  check(
    '现状正常：用户消息为完整自然语言批次（标题 + 4 条目标 + 缩进批注）',
    s.chat.userMessages.length === 1
      && s.chat.userMessages[0].startsWith('《季度增长复盘》要调整这 4 处：')
      && s.chat.userMessages[0].includes('1. 「季度增长复盘：把有效的方法留下来」 标题先给结论，现在像文章标题。')
      && s.chat.userMessages[0].includes('4. 「每周只复盘一个瓶颈，不改整张表。」 少了时间范围，读起来像永远不改。'),
    s.chat.userMessages
  );
  check(
    '现状正常：原型标注指出 JSON 占据正文、配对依赖消息窗口',
    s.chat.annotationCount === 2
      && s.chat.annotations.join(' ').includes('JSON 代码围栏')
      && s.chat.annotations.join(' ').includes('助手消息窗口'),
    s.chat.annotations
  );
  check(
    '现状正常：审校标题切换到“现状：JSON 在对话”',
    s.review.title === '现状：JSON 在对话 · 正常回合 · 完整批次（现状固定）',
    s.review.title
  );
  check(
    '现状正常：关键差异横条强调 JSON 在正文、插话会关闭窗口',
    s.signal.tone === 'current'
      && s.signal.visible.includes('整段 JSON')
      && s.signal.interrupt.startsWith('不能')
      && s.signal.visibleCellWarn === true
      && s.signal.interruptCellWarn === true,
    s.signal
  );
  check('浅色现状正常：关键文字对比度全部 ≥ 4.5', minContrast(s) >= 4.5, s.contrast);
  await screenshot('02-current-full-normal-1440.png');

  await evaluate('document.querySelector(\'[data-batch-btn="short"]\').click(); true');
  await sleep(120);
  s = await snapshot();
  check(
    '现状：点击禁用的短句按钮不会改变批次（仍为完整批次）',
    s.datasets.batch === 'full'
      && s.chat.userMessages.length === 1
      && s.chat.userMessages[0].startsWith('《季度增长复盘》要调整这 4 处：'),
    { batch: s.datasets.batch, userMessages: s.chat.userMessages }
  );

  /* ── 4. 现状：中途插话 → 未配对 ───────────────────────── */
  await setState({ scene: 'interrupt' });
  s = await snapshot();
  check(
    '现状插话：主对话仍有可见 JSON，无工具卡',
    s.codeFence.present === true && s.codeFence.visible === true && s.toolCards.length === 0,
    { codeFence: s.codeFence, toolCards: s.toolCards }
  );
  check(
    '现状插话：批注栏“未配对 · 等待回执”，四条都显示“尚无回应”',
    s.rail.state === '未配对 · 等待回执'
      && s.rail.stateWarn === true
      && s.cards.length === 4
      && s.cards.every((card) => card.pair === '未配对' && card.reply.includes('尚无回应') && card.hasNoReply && !card.hasDiff),
    { rail: s.rail, cards: s.cards }
  );
  check(
    '现状插话：四条批注仍保留目标与用户批注，只是没有 AI 回应',
    s.cards.every((card, index) => card.ref === index + 1 && card.target === EXPECTED_NOTES[index].target && card.note === EXPECTED_NOTES[index].note),
    s.cards
  );
  check(
    '现状插话：批注栏显示简短 notice，说明 JSON 不会被认领',
    s.rail.noticeHidden === false
      && s.rail.notice.includes('配对窗口已关闭')
      && s.rail.notice.includes('不会被认领')
      && s.rail.noticeClass.includes('is-warn'),
    s.rail
  );
  check(
    '现状插话：用户批次后紧跟插话，AI 回应在其后（含 JSON）',
    s.chat.userMessages.length === 2
      && s.chat.userMessages[0].startsWith('《季度增长复盘》要调整这 4 处：')
      && s.chat.userMessages[1] === INTERRUPTION
      && s.chat.assistantSummaries.length === 1
      && s.codeFence.present === true,
    { userMessages: s.chat.userMessages, summaries: s.chat.assistantSummaries }
  );
  check(
    '现状插话：原型标注说明新用户消息关闭匹配窗口',
    s.chat.annotationCount === 2
      && s.chat.annotations.join(' ').includes('关闭')
      && s.chat.annotations.join(' ').includes('不会被认领'),
    s.chat.annotations
  );
  check(
    '现状插话：审校标题与说明切到中途插话，边界指出需要重新带入整批',
    s.review.title === '现状：JSON 在对话 · 中途插话 · 完整批次（现状固定）'
      && s.review.explain.includes('新的用户消息')
      && s.review.explain.includes('不会被认领')
      && s.review.boundary.includes('重新带入整批'),
    s.review
  );
  await screenshot('05-current-full-interrupt-1440.png');

  /* ── 5. 建议：中途插话 → 仍 4/4 ──────────────────────── */
  await setState({ channel: 'proposal' });
  s = await snapshot();
  check(
    '建议插话：AI 回合仍带 reply 工具卡，主对话无 JSON 代码围栏',
    s.toolCards.length === 1
      && s.toolCards[0].tool === 'reply'
      && s.toolCards[0].detailsOpen === false
      && s.codeFence.present === false,
    { toolCards: s.toolCards, codeFence: s.codeFence }
  );
  check(
    '建议插话：批注栏仍已回填 4/4，来源强调按批次 ID 回填',
    s.rail.state === '已回填 4/4'
      && s.rail.source.includes('工具调用 / R-7')
      && s.rail.source.includes('按批次 ID 回填')
      && s.rail.noticeHidden === false
      && s.rail.notice.includes('batchId=R-7')
      && s.rail.notice.includes('不依赖正文窗口')
      && cardContentOk(s.cards, '来源：工具调用 / R-7 · 按批次 ID 回填', true),
    { rail: s.rail, cards: s.cards }
  );
  check(
    '建议插话：四条回应与改稿建议全部回填（含第 2 条按钮建议）',
    s.cards[1].reply.includes('查看下季度行动清单')
      && s.cards[1].diffText.includes('查看下季度行动清单')
      && s.cards.every((card) => !card.hasNoReply),
    s.cards
  );
  check(
    '建议插话：原型标注指出 batchId 配对、插话仍回填',
    s.chat.annotations.join(' ').includes('batchId=R-7')
      && s.chat.annotations.join(' ').includes('不依赖正文窗口')
      && s.chat.annotations.join(' ').includes('仍是 4/4'),
    s.chat.annotations
  );
  check(
    '建议插话：关键差异横条给出“能 · 按 batchId 回填”',
    s.signal.tone === 'proposal' && s.signal.interrupt.startsWith('能') && s.signal.interrupt.includes('batchId'),
    s.signal
  );
  check(
    '建议插话：审校说明对比现状 0/4，指出工具卡仍会出现',
    s.review.title === '建议：工具卡 · 中途插话 · 完整批次（第 1 步）'
      && s.review.bullets.join(' ').includes('0/4')
      && s.review.boundary.includes('工具卡仍会出现在对话中'),
    s.review
  );
  await screenshot('04-proposal-full-interrupt-1440.png');

  /* ── 6. 终态：宿主侧通道 · 正常回合 ───────────────────── */
  await setState({ channel: 'endgame', scene: 'normal' });
  s = await snapshot();
  check(
    '终态正常：主对话没有任何工具卡、JSON 代码围栏或读取卡',
    s.toolCards.length === 0
      && s.codeFence.present === false
      && s.chat.assistantHasTool === false
      && s.chat.assistantHasPre === false
      && s.chat.assistantHasCode === false,
    { toolCards: s.toolCards, codeFence: s.codeFence, assistant: s.chat.assistantText, hasPre: s.chat.assistantHasPre }
  );
  check(
    '终态正常：批注栏仍已回填 4/4，来源标签为“宿主侧通道”',
    s.rail.state === '已回填 4/4'
      && s.rail.source === '来源：宿主侧通道'
      && cardContentOk(s.cards, '来源：宿主侧通道', true),
    { rail: s.rail, cards: s.cards }
  );
  check(
    '终态正常：AI 只保留自然语言摘要，用户批次仍在',
    s.chat.assistantSummaries.length === 1
      && s.chat.assistantSummaries[0].includes('已写入案台')
      && s.chat.userMessages.length === 1
      && s.chat.userMessages[0].startsWith('《季度增长复盘》要调整这 4 处：'),
    { summary: s.chat.assistantSummaries, userMessages: s.chat.userMessages }
  );
  check(
    '终态正常：原型标注明确指出“没有工具卡、没有 JSON、没有读取卡”与宿主依赖',
    s.chat.annotations.join(' ').includes('没有工具卡')
      && s.chat.annotations.join(' ').includes('没有 JSON')
      && s.chat.annotations.join(' ').includes('DSH'),
    s.chat.annotations
  );
  check(
    '终态正常：审校说明明确这是理想终态、普通插件不能隐藏工具卡、需 DSH 支持',
    s.review.title === '终态：宿主侧通道 · 正常回合 · 完整批次（第 1 步）'
      && s.review.explain.includes('理想终态')
      && s.review.bullets.join(' ').includes('普通案台插件当前做不到隐藏工具卡')
      && s.review.boundary.includes('DSH'),
    s.review
  );
  check(
    '终态正常：关键差异横条给出“看不到 · 主对话无痕”，插话后仍回填',
    s.signal.tone === 'endgame'
      && s.signal.visible.startsWith('看不到')
      && s.signal.interrupt.startsWith('能')
      && s.signal.visibleCellOk === true,
    s.signal
  );
  await screenshot('03-endgame-full-normal-1440.png');

  /* ── 7. 终态：短句 + 读取（宿主侧直接取详情） ─────────── */
  await setState({ batch: 'short' });
  s = await snapshot();
  check(
    '终态短句：主对话仍无工具卡 / 读取卡 / JSON，用户消息为短句',
    s.toolCards.length === 0
      && s.codeFence.present === false
      && s.chat.userMessages.length === 1
      && s.chat.userMessages[0] === SHORT_REQUEST
      && s.rail.state === '已回填 4/4'
      && s.rail.source === '来源：宿主侧通道',
    { userMessages: s.chat.userMessages, toolbar: s.toolCards, rail: s.rail }
  );
  check(
    '终态短句：完整四条详情仍在批注栏，审校说明解释“没有读取卡”',
    s.cards.every((card, index) => card.target === EXPECTED_NOTES[index].target && card.note === EXPECTED_NOTES[index].note && card.reply === EXPECTED_NOTES[index].reply)
      && s.review.title === '终态：宿主侧通道 · 正常回合 · 短句 + 读取（第 2 步）'
      && s.review.explain.includes('没有任何读取或回填卡片'),
    { review: s.review, cards: s.cards }
  );

  await setState({ scene: 'interrupt' });
  s = await snapshot();
  check(
    '终态短句 + 插话：用户短句后插话，仍无工具卡 / JSON，批注栏仍 4/4',
    s.chat.userMessages.length === 2
      && s.chat.userMessages[0] === SHORT_REQUEST
      && s.chat.userMessages[1] === INTERRUPTION
      && s.toolCards.length === 0
      && s.codeFence.present === false
      && s.rail.state === '已回填 4/4'
      && s.rail.source === '来源：宿主侧通道'
      && cardContentOk(s.cards, '来源：宿主侧通道', true),
    { userMessages: s.chat.userMessages, tools: s.toolCards, rail: s.rail }
  );
  check(
    '终态短句 + 插话：原型标注与审校说明点出宿主侧通道独立于正文窗口',
    s.chat.annotations.join(' ').includes('插话不会关闭宿主侧通道')
      && s.review.title === '终态：宿主侧通道 · 中途插话 · 短句 + 读取（第 2 步）'
      && s.review.explain.includes('宿主侧协议消息独立于正文窗口')
      && s.signal.interrupt.includes('宿主侧'),
    { annotations: s.chat.annotations, review: s.review, signal: s.signal }
  );

  await setState({ batch: 'full' });
  s = await snapshot();
  check(
    '终态完整 + 插话：用户批次后插话仍回填 4/4，主对话没有任何协议载体',
    s.chat.userMessages.length === 2
      && s.chat.userMessages[0].startsWith('《季度增长复盘》要调整这 4 处：')
      && s.chat.userMessages[1] === INTERRUPTION
      && s.toolCards.length === 0
      && s.codeFence.present === false
      && s.chat.assistantHasPre === false
      && s.rail.state === '已回填 4/4'
      && s.rail.source === '来源：宿主侧通道',
    { userMessages: s.chat.userMessages, tools: s.toolCards, rail: s.rail }
  );
  check(
    '终态完整 + 插话：审校标题与说明切到中途插话，并承认这是相对现状的改善',
    s.review.title === '终态：宿主侧通道 · 中途插话 · 完整批次（第 1 步）'
      && s.review.explain.includes('根本改善')
      && s.review.bullets.join(' ').includes('0/4')
      && s.chat.annotations.join(' ').includes('插话不会关闭宿主侧通道'),
    { review: s.review, annotations: s.chat.annotations }
  );

  /* ── 8. 建议：短句 + 读取（read + reply 两张卡） ──────── */
  await setState({ channel: 'proposal', batch: 'short', scene: 'normal' });
  s = await snapshot();
  const toolOrder = s.toolCards.map((tool) => tool.tool).join('>');
  check(
    '建议短句：依次出现 read 与 reply 两张工具卡，标题 / 副标 / 状态正确',
    toolOrder === 'read>reply'
      && s.toolCards[0].title === '读取批注批次'
      && s.toolCards[1].title === '回填批注回应'
      && s.toolCards.every((tool) => tool.meta === '4 条 · 批次 R-7' && tool.status === '已完成')
      && s.toolCards.every((tool) => tool.detailsOpen === false && tool.summary === '查看参数'),
    s.toolCards
  );
  check(
    '建议短句：主对话无 JSON 代码围栏；两张卡参数同源且默认折叠',
    s.codeFence.present === false
      && JSON.stringify(JSON.parse(s.toolCards[0].params)) === JSON.stringify({ batchId: 'R-7' })
      && JSON.stringify(JSON.parse(s.toolCards[1].params)) === JSON.stringify(EXPECTED_REPLY_PARAMS)
      && s.toolCards.every((tool) => tool.paramsVisible === false),
    s.toolCards
  );
  check(
    '建议短句：用户消息只有短句，不含完整四条全文；详情只在批注栏',
    s.chat.userMessages.length === 1
      && s.chat.userMessages[0] === SHORT_REQUEST
      && !s.chat.innerText.includes(EXPECTED_NOTES[0].target)
      && !s.chat.innerText.includes(EXPECTED_NOTES[2].target)
      && !s.chat.innerText.includes('逐条批注清单'),
    { userMessages: s.chat.userMessages, chatText: s.chat.innerText.slice(0, 520) }
  );
  check(
    '建议短句：批注栏仍完整显示四条（目标、用户批注、AI 回应、改稿建议）',
    s.rail.count === '4 条 · 批次 R-7'
      && s.rail.state === '已回填 4/4'
      && s.rail.source === '来源：工具调用 / R-7'
      && cardContentOk(s.cards, '来源：工具调用 / R-7', true),
    { rail: s.rail, cards: s.cards }
  );
  check(
    '建议短句：原型标注说明 read 取详情、四条不再进入对话',
    s.chat.annotations.join(' ').includes('read 工具')
      && s.chat.annotations.join(' ').includes('不再进入对话'),
    s.chat.annotations
  );
  check(
    '建议短句：审校标题切到短句 + 读取，关键差异横条给出两张工具卡',
    s.review.title === '建议：工具卡 · 正常回合 · 短句 + 读取（第 2 步）'
      && s.signal.visible.includes('read + reply')
      && s.signal.interrupt.startsWith('能'),
    { reviewTitle: s.review.title, signal: s.signal }
  );
  await screenshot('06-proposal-short-normal-1440.png');

  /* ── 9. 建议：短句 + 中途插话 → read + reply 仍在插话后 ─ */
  await setState({ scene: 'interrupt' });
  s = await snapshot();
  check(
    '建议短句 + 插话：用户短句后插话，AI 回合仍带 read + reply 两张卡',
    s.chat.userMessages.length === 2
      && s.chat.userMessages[0] === SHORT_REQUEST
      && s.chat.userMessages[1] === INTERRUPTION
      && s.toolCards.map((tool) => tool.tool).join('>') === 'read>reply'
      && s.codeFence.present === false,
    { userMessages: s.chat.userMessages, tools: s.toolCards.map((tool) => tool.tool) }
  );
  check(
    '建议短句 + 插话：仍需回填 4/4，来源强调按批次 ID、不依赖正文窗口',
    s.rail.state === '已回填 4/4'
      && s.rail.source.includes('按批次 ID 回填')
      && s.rail.noticeHidden === false
      && s.rail.notice.includes('不依赖正文窗口')
      && cardContentOk(s.cards, '来源：工具调用 / R-7 · 按批次 ID 回填', true),
    { rail: s.rail, cards: s.cards }
  );
  check(
    '建议短句 + 插话：审校说明对比现状 0/4，原型标注说明插话后仍回填',
    s.review.title === '建议：工具卡 · 中途插话 · 短句 + 读取（第 2 步）'
      && s.review.bullets.join(' ').includes('0/4')
      && s.chat.annotations.join(' ').includes('仍依次带 read 与 reply 工具卡'),
    s.review
  );
  await screenshot('07-proposal-short-interrupt-1440.png');

  /* ── 10. 批注目标与批注卡双向 active 联动 ────────────── */
  await setState({ channel: 'proposal', batch: 'full', scene: 'normal' });
  await click('.target[data-ref="2"]');
  s = await snapshot();
  check(
    '点击成果目标 2：目标与第 2 张批注卡同时 active，其他目标/卡片取消 active',
    s.targets.filter((target) => target.active).map((target) => target.ref).join(',') === '2'
      && s.cards.filter((card) => card.active).map((card) => card.ref).join(',') === '2'
      && s.targets.find((target) => target.ref === 2).current === 'true'
      && s.cards.find((card) => card.ref === 2).current === 'true',
    { targets: s.targets.map((target) => ({ ref: target.ref, active: target.active, current: target.current })), cards: s.cards.map((card) => ({ ref: card.ref, active: card.active, current: card.current })) }
  );
  await click('.note-card[data-ref="4"]');
  s = await snapshot();
  check(
    '点击第 4 张批注卡：目标 4 与第 4 张卡同时 active（双向联动）',
    s.targets.filter((target) => target.active).map((target) => target.ref).join(',') === '4'
      && s.cards.filter((card) => card.active).map((card) => card.ref).join(',') === '4'
      && s.targets.find((target) => target.ref === 4).current === 'true',
    { targets: s.targets.map((target) => ({ ref: target.ref, active: target.active })), cards: s.cards.map((card) => ({ ref: card.ref, active: card.active })) }
  );
  await click('.target[data-ref="1"]');

  /* ── 11. 1024 宽：两栏 + 审校说明下移，不横向溢出 ─────── */
  await setState({ channel: 'proposal', batch: 'full', scene: 'normal', theme: 'light' });
  await setViewport(1024, 1100);
  await evaluate('window.scrollTo(0, 0); true');
  s = await snapshot();
  check(
    '1024 宽页面无横向溢出，所有可见按钮仍有可读名称',
    s.overflowX <= 0 && s.unnamedButtons === 0 && s.innerWidth === 1024,
    { overflowX: s.overflowX, innerWidth: s.innerWidth, unnamedButtons: s.unnamedButtons }
  );
  check(
    '1024 宽：审校说明移到下方，仍完整显示在页面内',
    s.boxes.review.top >= Math.max(s.boxes.chat.bottom, s.boxes.workbench.bottom) - 1.5
      && s.boxes.review.left >= 0
      && s.boxes.review.right <= s.innerWidth + 0.5
      && s.boxes.workbench.right <= s.innerWidth + 0.5,
    s.boxes
  );
  check(
    '1024 宽：主对话与共享案台并排两栏，案台内部纵向堆叠',
    s.boxes.chat.left < s.boxes.workbench.left
      && Math.abs(s.boxes.chat.top - s.boxes.workbench.top) < 2
      && s.boxes.chat.width > 300
      && s.boxes.workbench.width > 300,
    s.boxes
  );
  check('1024 宽：无横向溢出且关键文字对比度仍 ≥ 4.5', s.overflowX <= 0 && minContrast(s) >= 4.5, s.contrast);
  await screenshot('08-proposal-full-normal-1024.png');
  await setViewport(1440, 1100);

  /* ── 12. 深色主题：shell 深色，成果纸张保持浅底深字 ───── */
  await setState({ channel: 'proposal', batch: 'full', scene: 'normal', theme: 'dark' });
  s = await snapshot();
  check(
    '深色主题应用到 shell，成果纸张仍保持浅底深字',
    s.datasets.theme === 'dark'
      && s.theme.surfaceLum < 0.12
      && s.theme.bodyLum < 0.08
      && s.artifacts.paperLum > 0.8
      && s.artifacts.paperInkLum < 0.12,
    { theme: s.theme, artifacts: s.artifacts }
  );
  check(
    '深色主题关键文字对比度全部 ≥ 4.5，active 目标文字仍可读',
    minContrast(s) >= 4.5 && s.artifacts.paperActiveContrast >= 4.5,
    { contrast: s.contrast, activeContrast: s.artifacts.paperActiveContrast }
  );
  check(
    '深色主题下工具卡、批注、审校说明与关键差异横条仍正常渲染',
    s.toolCards.length === 1
      && s.toolCards[0].title === '回填批注回应'
      && s.rail.state === '已回填 4/4'
      && s.review.title.length > 0
      && s.signal.tone === 'proposal'
      && s.overflowX <= 0,
    { toolCards: s.toolCards, signal: s.signal, overflowX: s.overflowX }
  );
  await screenshot('09-dark-proposal-full-normal-1440.png');

  await setState({ channel: 'current', scene: 'interrupt' });
  s = await snapshot();
  check(
    '深色主题下现状 + 插话仍清晰：JSON 可见、批注栏未配对、无工具卡',
    s.codeFence.present === true
      && s.codeFence.visible === true
      && s.toolCards.length === 0
      && s.rail.state === '未配对 · 等待回执'
      && s.chat.innerText.includes('"ref"'),
    { codeFence: s.codeFence, rail: s.rail, toolCards: s.toolCards }
  );
  await screenshot('10-dark-current-full-interrupt-1440.png');
  await setState({ channel: 'proposal', batch: 'full', scene: 'normal', theme: 'light' });

  check('全部流程无 JS 异常、console 错误或警告', runtimeErrors.length === 0, runtimeErrors);
  check(
    '截图至少 8 张，且覆盖建议/现状/终态、插话、短句、1024、深色',
    screenshots.length >= 8
      && ['00-proposal-full-normal-1440.png', '02-current-full-normal-1440.png', '03-endgame-full-normal-1440.png',
        '04-proposal-full-interrupt-1440.png', '05-current-full-interrupt-1440.png', '06-proposal-short-normal-1440.png',
        '08-proposal-full-normal-1024.png', '09-dark-proposal-full-normal-1440.png'].every((name) => screenshots.includes(name)),
    { screenshots }
  );

  await writeFile(path.join(EVIDENCE, 'result.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    presentation: PRESENTATION,
    source: SOURCE,
    pageUrl: PAGE_URL,
    screenshots,
    checks,
    runtimeErrors,
    summary: {
      total: checks.length,
      pass: checks.filter((item) => item.pass).length,
      fail: checks.filter((item) => !item.pass).length,
      screenshots: screenshots.length
    }
  }, null, 2));

  console.log(`\n${checks.filter((item) => item.pass).length}/${checks.length} PASS · ${screenshots.length} screenshots`);
  if (checks.some((item) => !item.pass)) process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  try {
    ws?.close();
  } catch {
    /* noop */
  }
  try {
    chrome?.kill('SIGTERM');
  } catch {
    /* noop */
  }
  await sleep(300);
  try {
    await rm(PROFILE, { recursive: true, force: true });
  } catch {
    /* Chrome may still be releasing its profile */
  }
}
