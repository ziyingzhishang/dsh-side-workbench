/* UI 第 3 批原型：离线截图 + 文案/生命周期断言（不启动宿主，不改生产）。 */
import { spawn } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const EVIDENCE = path.resolve(ROOT, '../../evidence/ui-batch3-natural-text/out');
const PAGE_URL = pathToFileURL(path.join(ROOT, 'index.html')).href;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PROFILE = '/tmp/ui-batch3-natural-text-verify';
const PORT = 9357;
const PREFIX = '已有草稿：这部分是用户自己写的，请保留。\n\n';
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
  await sleep(260);
}

async function scene(value) { await click(`[data-scene="${value}"]`); }
async function theme(value) { await click(`[data-theme-btn="${value}"]`); }

async function snapshot() {
  return evaluate(`(() => {
    const rr = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: +r.left.toFixed(1), top: +r.top.toFixed(1), right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1), width: +r.width.toFixed(1), height: +r.height.toFixed(1) };
    };
    const css = (el, prop) => el ? getComputedStyle(el)[prop] : null;
    const luminance = (color) => {
      const parts = String(color || '').match(/[0-9.]+/g)?.map(Number) || [];
      const [r, g, b] = parts;
      return r === undefined ? null : +(0.2126 * r + 0.7152 * g + 0.0722 * b).toFixed(1);
    };
    const contrast = (a, b) => {
      const channel = (value) => {
        const s = value / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      const relative = (color) => {
        const [r, g, b] = String(color || '').match(/[0-9.]+/g)?.map(Number) || [];
        return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
      };
      const l1 = relative(a);
      const l2 = relative(b);
      return +((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2);
    };
    const chat = document.getElementById('chatInput');
    const primary = document.getElementById('primaryBtn');
    const composer = document.getElementById('inlineComposer');
    const composerText = document.getElementById('inlineText');
    const artifact = document.getElementById('artifact');
    const targetBody = document.querySelector('.target[data-target="body"]');
    const noteCards = [...document.querySelectorAll('.note-card')];
    const visibleButtons = [...document.querySelectorAll('button')].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    const compareCurrent = document.getElementById('currentText');
    const compareProposed = document.getElementById('proposedText');
    return {
      theme: document.body.dataset.theme,
      mode: document.getElementById('workbench').dataset.mode,
      phase: document.getElementById('railState').dataset.phase,
      railState: document.getElementById('railState').textContent.trim(),
      railCount: document.getElementById('railCount').textContent.trim(),
      footerText: document.getElementById('footerStatus').textContent.trim(),
      primary: { text: primary.textContent.trim(), disabled: primary.disabled },
      chat: { value: chat.value, box: rr(chat), scrollWidth: chat.scrollWidth, clientWidth: chat.clientWidth },
      current: compareCurrent.textContent,
      proposed: compareProposed.textContent,
      currentCount: document.getElementById('currentCount').textContent.trim(),
      proposedCount: document.getElementById('proposedCount').textContent.trim(),
      delta: document.getElementById('compareDelta').textContent.trim(),
      noteCount: noteCards.length,
      noteTexts: noteCards.map((card) => card.textContent.replace(/\\s+/g, ' ').trim()),
      noteComposerInside: !!document.querySelector('.rail #inlineComposer'),
      railComposer: !!document.getElementById('railComposer'),
      composer: { hidden: composer.hidden, box: rr(composer), label: !!composer.querySelector('label'), error: document.getElementById('inlineError').textContent.trim(), errorHidden: document.getElementById('inlineError').hidden, invalid: composerText.getAttribute('aria-invalid'), focused: document.activeElement === composerText },
      targetBody: { noteNumber: targetBody.dataset.noteNumber || '', selected: targetBody.classList.contains('is-selected') },
      chatFreeze: { hidden: document.getElementById('chatFreeze').hidden, text: document.getElementById('chatFreeze').textContent.trim() },
      editDisabled: [...document.querySelectorAll('[data-edit-note]')].map((b) => b.disabled),
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      bodyScrollWidth: document.body.scrollWidth,
      innerWidth: window.innerWidth,
      visibleButtonCount: visibleButtons.length,
      unnamedButtons: visibleButtons.filter((b) => !(b.getAttribute('aria-label') || b.textContent || '').trim()).length,
      artifact: { box: rr(artifact), bg: css(artifact, 'backgroundColor'), color: css(artifact, 'color'), luminance: luminance(css(artifact, 'backgroundColor')), colorLuminance: luminance(css(artifact, 'color')) },
      selectedTarget: {
        text: document.querySelector('.target.is-selected')?.textContent.trim() || '',
        bg: css(document.querySelector('.target.is-selected'), 'backgroundColor'),
        color: css(document.querySelector('.target.is-selected'), 'color'),
        contrast: contrast(css(document.querySelector('.target.is-selected'), 'backgroundColor'), css(document.querySelector('.target.is-selected'), 'color')),
      },
      workbenchBg: css(document.getElementById('workbench'), 'backgroundColor'),
      noteColor: css(document.querySelector('.note-comment'), 'color'),
      noteColorLuminance: luminance(css(document.querySelector('.note-comment'), 'color')),
      noteCardBg: css(document.querySelector('.note-card'), 'backgroundColor'),
      noteCardBgLuminance: luminance(css(document.querySelector('.note-card'), 'backgroundColor')),
      currentBox: { scrollWidth: compareCurrent.scrollWidth, clientWidth: compareCurrent.clientWidth },
      proposedBox: { scrollWidth: compareProposed.scrollWidth, clientWidth: compareProposed.clientWidth },
      hostPanel: rr(document.querySelector('.host-panel')),
      workbench: rr(document.getElementById('workbench')),
    };
  })()`);
}

const countOf = (haystack, needle) => String(haystack).split(needle).length - 1;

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
  await setViewport(1440, 1100);
  await send('Page.navigate', { url: PAGE_URL });
  await waitFor('document.readyState === "complete" && !!document.querySelector(".note-card")');
  await evaluate('document.fonts.ready.then(() => true)');
  await sleep(300);

  /* ── 1. 初始：文案与折行 ───────────────────────────────── */
  await scene('draft');
  await theme('light');
  let s = await snapshot();
  check('初始场景为待添加，2 条批注，输入框只保留已有草稿', s.phase === 'draft' && s.noteCount === 2 && s.chat.value === PREFIX && s.primary.text === '添加到对话' && !s.primary.disabled, s);
  check('原型开头为《季度增长复盘》要调整这 2 处：，且不含“关于”“我想”', s.proposed.startsWith('《季度增长复盘》要调整这 2 处：') && !s.proposed.includes('关于《') && !s.proposed.includes('我想调整'), { proposed: s.proposed });
  check('原型目标行只保留编号与目标原文，不再带类型标签', s.proposed.includes('1. 「季度增长复盘：把有效的方法留下来」') && s.proposed.includes('2. 「查看下季度行动」') && !/(^|\\n)\\d+\\. (标题|按钮|段落|文字|链接|图片|列表项|元素)「/.test(s.proposed), { proposed: s.proposed });
  check('当前实现仍带旧开头与类型标签，便于对照', s.current.startsWith('关于《季度增长复盘》，我想调整这几处：') && s.current.includes('1. 标题「季度增长复盘：把有效的方法留下来」') && s.current.includes('2. 按钮「查看下季度行动」'), { current: s.current });
  check('两边都不含“我的批注：”与“请先理解我的意图”', !/我的批注：|请先理解我的意图/.test(s.proposed + s.current), { current: s.current, proposed: s.proposed });
  check('批注按 34 列预算预折行，续行保留三位缩进', s.proposed.split('\n').filter((line) => line.startsWith('   ')).length >= 3 && s.proposed.includes('   标题先给出本季度的增长结论'), { proposed: s.proposed });
  check('原型可见字符少于当前实现，并显示减少量', Number(s.proposedCount.replace(/\D/g, '')) < Number(s.currentCount.replace(/\D/g, '')) && s.delta.startsWith('减少 '), { currentCount: s.currentCount, proposedCount: s.proposedCount, delta: s.delta });
  check('原型没有把新批注输入放进右栏', s.railComposer === false && s.noteComposerInside === false, { railComposer: s.railComposer, noteComposerInside: s.noteComposerInside });
  check('1440 页面无横向溢出，所有可见按钮都有名称', s.overflowX <= 0 && s.unnamedButtons === 0, { overflowX: s.overflowX, unnamedButtons: s.unnamedButtons });

  await screenshot('00-light-draft-with-bar-1440.png');
  await evaluate(`(() => { document.querySelector('.proto-bar').style.display = 'none'; return true; })()`);
  await sleep(250);
  await screenshot('01-light-draft-1440.png');

  /* ── 2. 添加到对话：保留已有草稿，不自动发送 ───────────── */
  await click('#primaryBtn');
  s = await snapshot();
  check('点击“添加到对话”后，输入框保留已有草稿并追加一份原型消息', s.phase === 'inserted' && s.chat.value.startsWith(PREFIX) && countOf(s.chat.value, s.proposed) === 1, { chat: s.chat.value, phase: s.phase });
  check('入框后按钮变为“已添加到对话”并禁用，状态为未发送', s.primary.text === '已添加到对话' && s.primary.disabled === true && s.railState === '已入框 · 未发送' && s.footerText.includes('尚未发送'), { primary: s.primary, railState: s.railState, footerText: s.footerText });
  await sleep(500);
  s = await snapshot();
  check('入框 500ms 后输入框仍保留批注消息，没有被原型自动发送或清空', s.chat.value.includes(s.proposed), { chat: s.chat.value });
  await screenshot('02-light-inserted-1440.png');

  /* ── 3. 编辑批注：只标记改动，不覆盖输入框 ─────────────── */
  await click('[data-edit-note="n1"]');
  const editReady = await evaluate('!!document.querySelector("#edit-n1")');
  check('点击“编辑”在右栏原位出现编辑框', editReady, {});
  await evaluate(`(() => {
    const t = document.getElementById('edit-n1');
    t.value = '标题先给结论，再落到“把有效的方法留下来”，不要让读者读到最后才明白重点。';
    t.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await click('[data-save-edit="n1"]');
  s = await snapshot();
  check('保存批注修改后，右栏标记已修改、按钮变为“更新到对话”，输入框仍是旧版本', s.phase === 'dirty' && s.railState === '已修改 · 待更新' && s.primary.text === '更新到对话' && !s.primary.disabled && s.chat.value.includes('标题先给出本季度的增长结论') && !s.chat.value.includes('标题先给结论，再落到'), { phase: s.phase, railState: s.railState, primary: s.primary, chat: s.chat.value });
  check('对照面板的“本批原型”已反映新批注，但输入框没有自动同步', s.proposed.includes('标题先给结论，再落到') && !s.chat.value.includes('标题先给结论，再落到'), { proposed: s.proposed, chat: s.chat.value });
  await screenshot('03-light-dirty-1440.png');

  /* ── 4. 更新到对话：原位替换，不重复追加 ───────────────── */
  await click('#primaryBtn');
  s = await snapshot();
  check('点击“更新到对话”后，输入框原位替换为最新一批，保留前后文且只有一份批次', s.phase === 'inserted' && s.chat.value.startsWith(PREFIX) && countOf(s.chat.value, s.proposed) === 1 && s.chat.value.includes('标题先给结论，再落到') && !s.chat.value.includes('标题先给出本季度的增长结论'), { chat: s.chat.value, phase: s.phase });
  check('更新后没有重复开头，按钮恢复“已添加到对话”并禁用', countOf(s.chat.value, '《季度增长复盘》要调整这 2 处：') === 1 && s.primary.text === '已添加到对话' && s.primary.disabled === true, { chat: s.chat.value, primary: s.primary });

  /* ── 5. 手动改动输入框：整批冻结 ───────────────────────── */
  await scene('inserted');
  await evaluate(`(() => {
    const chat = document.getElementById('chatInput');
    chat.focus();
    chat.value += '\\n\\n用户补充：请优先处理标题。';
    chat.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  s = await snapshot();
  check('输入框被手动改动后，状态变为已冻结、按钮禁用、编辑按钮禁用', s.phase === 'frozen' && s.primary.text === '已冻结' && s.primary.disabled === true && s.editDisabled.every(Boolean) && s.chatFreeze.hidden === false, { phase: s.phase, primary: s.primary, editDisabled: s.editDisabled, chatFreeze: s.chatFreeze });
  check('冻结后输入框保留用户手写内容和原批次', s.chat.value.includes('用户补充：请优先处理标题。') && s.chat.value.includes(s.proposed), { chat: s.chat.value });
  await click('.target[data-target="body"]');
  s = await snapshot();
  check('冻结后点选正文不再打开新批注输入，输入仍不自动发送', s.composer.hidden === true && s.chat.value.includes('用户补充：请优先处理标题。'), { composer: s.composer, chat: s.chat.value });
  await screenshot('04-light-frozen-1440.png');

  /* ── 6. 选区旁就地输入：不进入右栏，空批注就地报错 ───── */
  await scene('draft');
  await evaluate(`(() => { document.querySelector('.target[data-target="body"]').scrollIntoView({ block: 'center' }); return true; })()`);
  await sleep(200);
  await click('.target[data-target="body"]');
  s = await snapshot();
  check('批注模式下点选正文，在选区旁打开就地输入，输入不在右栏', s.composer.hidden === false && s.composer.box && s.composer.box.top >= s.artifact.box.top && s.composer.box.bottom <= s.artifact.box.bottom && s.noteComposerInside === false && s.railComposer === false, { composer: s.composer, artifact: s.artifact });
  check('就地输入打开后焦点在文本框，且带可读标签', s.composer.label === true && s.composer.focused === true, { composer: s.composer });
  await screenshot('05-light-inline-composer-open-1440.png');
  await click('#inlineSave');
  s = await snapshot();
  check('空批注保存时在就地输入内报错，批注数量不变', s.composer.error.includes('请先写下批注') && s.composer.invalid === 'true' && s.composer.errorHidden === false && s.noteCount === 2, { composer: s.composer, noteCount: s.noteCount });
  await evaluate(`(() => {
    const t = document.getElementById('inlineText');
    t.value = '先把复购守住，再谈新增渠道。这句话可以更直接地说出下一步动作。';
    t.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await click('#inlineSave');
  s = await snapshot();
  check('保存新批注后右栏多一条，选区旁输入关闭，正文目标出现第 3 条编号', s.noteCount === 3 && s.composer.hidden === true && s.targetBody.noteNumber === '3', { noteCount: s.noteCount, composer: s.composer, targetBody: s.targetBody });
  check('新批注只保存到右栏，尚未写入主窗输入框', s.chat.value === PREFIX && s.phase === 'draft' && s.primary.text === '添加到对话', { chat: s.chat.value, phase: s.phase, primary: s.primary });
  check('对照面板未带类型标签，并显示 3 处与第 3 条目标原文', s.proposed.startsWith('《季度增长复盘》要调整这 3 处：') && s.proposed.includes('3. 「先把复购守住，再谈新增渠道。」') && !s.proposed.includes('3. 段落「'), { proposed: s.proposed });
  await screenshot('05-light-note-saved-1440.png');

  /* ── 7. 1024 视口：堆叠、无横向溢出、就地输入不越界 ───── */
  await scene('inserted');
  await setViewport(1024, 1000);
  await sleep(300);
  s = await snapshot();
  check('1024 视口：主窗输入框示意堆叠到工作台下方，页面无横向溢出', s.overflowX <= 0 && s.hostPanel.top >= s.workbench.bottom - 1, { overflowX: s.overflowX, hostPanel: s.hostPanel, workbench: s.workbench });
  check('1024 视口：对照文案框没有横向溢出，按钮仍可读', s.currentBox.scrollWidth <= s.currentBox.clientWidth + 1 && s.proposedBox.scrollWidth <= s.proposedBox.clientWidth + 1 && s.unnamedButtons === 0, { currentBox: s.currentBox, proposedBox: s.proposedBox, unnamedButtons: s.unnamedButtons });
  await evaluate(`(() => { document.querySelector('.target[data-target="body"]').scrollIntoView({ block: 'center' }); return true; })()`);
  await sleep(180);
  await click('.target[data-target="body"]');
  s = await snapshot();
  check('1024 视口：选区旁输入仍位于成果正文内，且不超出页面左右边界', s.composer.hidden === false && s.composer.box.left >= 8 && s.composer.box.right <= 1024 - 8, { composer: s.composer, innerWidth: s.innerWidth, overflowX: s.overflowX });
  await screenshot('06-1024-inserted.png');

  /* ── 8. 深色主题 ───────────────────────────────────────── */
  await scene('inserted');
  await setViewport(1440, 1100);
  await sleep(250);
  await theme('dark');
  s = await snapshot();
  check('深色主题应用到宿主与工作台，但成果纸张保持浅底深字，批注文字与卡片仍有对比', s.theme === 'dark' && s.workbenchBg !== 'rgb(255, 255, 255)' && s.artifact.luminance > 180 && s.artifact.colorLuminance < 100 && s.noteColorLuminance > 140 && s.noteCardBgLuminance < 80, { theme: s.theme, workbenchBg: s.workbenchBg, artifact: s.artifact, noteColor: s.noteColor, noteColorLuminance: s.noteColorLuminance, noteCardBg: s.noteCardBg, noteCardBgLuminance: s.noteCardBgLuminance });
  check('深色主题下成果纸张上的选中文字仍有足够对比度', s.selectedTarget.text.length > 0 && s.selectedTarget.contrast >= 4.5, { selectedTarget: s.selectedTarget });
  await screenshot('07-dark-inserted-1440.png');

  await theme('light');
  s = await snapshot();
  check('全部流程无 JS 异常或警告', runtimeErrors.length === 0, { runtimeErrors });

  await writeFile(path.join(EVIDENCE, 'result.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    url: PAGE_URL,
    checks,
    runtimeErrors,
    summary: {
      total: checks.length,
      pass: checks.filter((c) => c.pass).length,
      fail: checks.filter((c) => !c.pass).length,
    },
  }, null, 2));

  console.log(`\n${checks.filter((c) => c.pass).length}/${checks.length} PASS`);
  if (checks.some((c) => !c.pass)) process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch { /* noop */ }
  try { chrome?.kill('SIGTERM'); } catch { /* noop */ }
  await sleep(300);
  try { await rm(PROFILE, { recursive: true, force: true }); } catch { /* Chrome may still be releasing its profile */ }
}
