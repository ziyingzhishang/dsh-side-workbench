// 共享案台 M2b 入口离线验证：真实临时文件 + 内存 storageDomain + 真实 M2Manager。
// 客户端部分只运行无 React DOM 的工厂/动作边界；真 DOM 接缝由入口预检真机证据覆盖。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import vm from 'node:vm';
import * as plugin from './index.js';
import { M2Manager, M2_HOST_CODES } from './lib/m2-manager.js';
import { WorkbenchError } from './vendor/workbench-core/index.js';

let passed = 0;
const ok = (cond, label, detail) => {
  if (!cond) {
    console.error('❌ ' + label + (detail ? '\n   ' + detail : ''));
    process.exitCode = 1;
    throw new Error(label);
  }
  passed += 1;
  if (process.env.VERBOSE) console.log('✅ ' + label);
};
const eq = (a, b, label) => ok(a === b, label, `期望 ${JSON.stringify(b)} 实际 ${JSON.stringify(a)}`);
const rejectsCode = async (fn, code, label) => {
  let err = null;
  try { await fn(); } catch (e) { err = e; }
  ok(err && err.code === code, label, err ? `code=${err.code} msg=${err.message}` : '未抛错');
  return err;
};
const rejectsMessage = async (fn, part, label) => {
  let err = null;
  try { await fn(); } catch (e) { err = e; }
  ok(err && err.message.includes(part), label, err ? `msg=${err.message}` : '未抛错');
  return err;
};
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});

/** 与 verify-m2.mjs 相同的严格内存域；独立一份以免导入整份测试脚本。 */
function createMemoryFacility() {
  const data = { sessions: new Map(), workbenches: new Map() };
  let opened = false;
  return {
    data,
    async open(spec) {
      if (opened) throw Object.assign(new Error('already open'), { code: 'already-open' });
      const tables = {};
      for (const name of Object.keys(spec.tables)) {
        const map = data[name] || (data[name] = new Map());
        const schema = spec.tables[name].valueSchema;
        tables[name] = {
          get(key) { const v = map.get(key); return v === undefined ? undefined : structuredClone(v); },
          entries() { return [...map.entries()].map(([k, v]) => [k, structuredClone(v)])[Symbol.iterator](); },
          keys() { return map.keys(); },
          get size() { return map.size; },
          async put(key, value) { schema.parse(value); map.set(key, structuredClone(value)); },
          async delete(key) { return map.delete(key); },
          async deleteMany(keys) { let n = 0; for (const k of keys) if (map.delete(k)) n += 1; return n; },
          async update(key, fn) {
            if (!map.has(key)) throw new Error('missing-key');
            const next = fn(structuredClone(map.get(key)));
            schema.parse(next);
            map.set(key, structuredClone(next));
            return structuredClone(next);
          },
        };
      }
      opened = true;
      return { name: spec.name, table(name) { return tables[name]; }, async close() { opened = false; } };
    },
  };
}

const root = mkdtempSync(join(tmpdir(), 'wb-m2b-entry-'));
const outsideRoot = mkdtempSync(join(tmpdir(), 'wb-m2b-outside-'));
let manager = null;
try {
  mkdirSync(join(root, 'entry'), { recursive: true });
  writeFileSync(join(root, 'entry', 'one.html'), '<!doctype html><h1 id="hero">One</h1>');
  writeFileSync(join(root, 'entry', 'two.html'), '<!doctype html><h1>Two</h1>');
  writeFileSync(join(root, 'entry', 'legacy.html'), '<!doctype html><h1>Legacy</h1>');
  writeFileSync(join(root, 'entry', 'notes.txt'), 'not html');
  writeFileSync(join(root, 'entry', '.hidden.html'), '<h1>hidden</h1>');
  writeFileSync(join(outsideRoot, 'secret.html'), '<h1>outside</h1>');
  symlinkSync(join(outsideRoot, 'secret.html'), join(root, 'entry', 'escape.html'));

  manager = new M2Manager({ storageFacility: createMemoryFacility(), port: await freePort() });
  eq(await manager.init(), true, '独立内存域初始化成功');
  manager.setServerState({ ok: true });

  const sessions = new Map([
    ['s-a', { id: 's-a', header: { cwd: root } }],
    ['s-b', { id: 's-b', header: { cwd: root } }],
    ['s-no-cwd', { id: 's-no-cwd', header: {} }],
  ]);
  const sessionService = { get(id) { return sessions.get(id); } };
  ok(typeof plugin.resolveM2Entry === 'function', 'Host 导出用户入口的权威解析边界');

  // —— 新入口：只登记用户点的那一份，沿用自己的成果身份 ——
  const onePath = join(root, 'entry', 'one.html');
  const one = await plugin.resolveM2Entry({ manager, sessions: sessionService, sessionId: 's-a', path: onePath });
  ok(one.ok === true && one.presented === true && one.created === true, '首次点击 HTML 创建成果');
  let a = manager.state('s-a');
  eq(a.artifacts.length, 1, '只登记被点击的一份，未扫描同目录 HTML');
  ok(a.artifacts[0].entryName === 'one.html' && a.artifact.id === one.artifactId, '成果身份对应被点击文件');
  const artifactId = one.artifactId;
  const originalOrigin = new URL(a.artifactUrl).origin;
  const originalOrder = a.artifacts.map((x) => x.id);

  // 给成果建立有效指认，后续再点击同一文件必须保留它（不仅是保留同一个 id）。
  const selected = await manager.select('s-a', {
    artifactId, revision: one.revision, kind: 'text', selector: '#hero', excerpt: 'One',
  });
  eq(selected.target.receipt.startsWith('WB-'), true, '点击成果可建立有效指认，用作聚焦保留证据');
  const beforeRefocus = manager.state('s-a');

  const again = await plugin.resolveM2Entry({ manager, sessions: sessionService, sessionId: 's-a', path: onePath });
  ok(again.created === false && again.refocused === true && again.artifactId === artifactId, '再次点击聚焦原成果');
  ok(again.revision === one.revision && again.title === one.title, '聚焦不改已有身份/修订/标题', JSON.stringify(again));
  a = manager.state('s-a');
  eq(a.openSeq, beforeRefocus.openSeq + 1, '聚焦递增打开请求');
  eq(a.artifacts.length, 1, '再次点击不重复登记');
  eq(a.artifacts.map((x) => x.id).join(','), originalOrder.join(','), '聚焦不改变列表顺序');
  eq(new URL(a.artifactUrl).origin, originalOrigin, '聚焦沿用原成果稳定 origin');
  eq(a.target.receipt, selected.target.receipt, '聚焦不清空有效指认回执');
  eq(manager.context('s-a', selected.target.receipt).targetStatus, 'current', '指认在聚焦后仍为 current');

  // —— 非当前成果：切到另一份时保留双方的修订/指认/顺序 ——
  const twoPath = join(root, 'entry', 'two.html');
  const two = await plugin.resolveM2Entry({ manager, sessions: sessionService, sessionId: 's-a', path: twoPath });
  ok(two.created === true && two.artifactId !== artifactId, '点击另一份 HTML 新增成果并聚焦');
  let afterTwo = manager.state('s-a');
  eq(afterTwo.order?.join?.('') ?? afterTwo.artifacts.map((x) => x.id).join(','), [artifactId, two.artifactId].join(','), '新增不改变既有成果顺序');
  const firstBeforeReturn = afterTwo.artifacts.find((x) => x.id === artifactId);
  ok(firstBeforeReturn && firstBeforeReturn.revision === one.revision, '聚焦另一份不改变旧成果修订');
  const back = await plugin.resolveM2Entry({ manager, sessions: sessionService, sessionId: 's-a', path: onePath });
  ok(back.created === false && back.refocused === false && back.artifactId === artifactId, '已有但非当前成果被重新聚焦');
  a = manager.state('s-a');
  eq(a.currentId, artifactId, '点击重新聚焦已有成果为当前');
  eq(a.artifacts.length, 2, '切回不重复登记');
  eq(a.artifacts.map((x) => x.id).join(','), [artifactId, two.artifactId].join(','), '切换聚焦不打乱列表顺序');
  eq(a.target.receipt, selected.target.receipt, '切回已有成果恢复其仍有效的指认');
  eq(manager.context('s-a', selected.target.receipt).targetStatus, 'current', '切回后原指认仍为 current');
  eq(a.artifacts.find((x) => x.id === two.artifactId).revision, two.revision, '切回旧成果不扰动另一份的修订');
  eq(a.openSeq, afterTwo.openSeq + 1, '切回已有成果递增打开请求');

  // —— 已由 AI 呈报的成果也沿用身份、标题与有效指认 ——
  const legacyPath = join(root, 'entry', 'legacy.html');
  const legacy = await manager.present({ sessionId: 's-a', cwd: root, path: 'entry/legacy.html', title: '既有标题' });
  const legacySelected = await manager.select('s-a', {
    artifactId: legacy.artifactId, revision: legacy.revision, kind: 'text', selector: '#hero', excerpt: 'Legacy',
  });
  const legacyClick = await plugin.resolveM2Entry({ manager, sessions: sessionService, sessionId: 's-a', path: legacyPath });
  ok(legacyClick.artifactId === legacy.artifactId && legacyClick.title === '既有标题' && legacyClick.revision === legacy.revision, '点击已呈报成果沿用 id/标题/修订');
  eq(manager.context('s-a', legacySelected.target.receipt).targetStatus, 'current', '点击已呈报成果保留有效指认');
  ok(manager.state('s-a').artifacts.length === 3, '点击已呈报成果不重复登记');

  // —— 同一成果跨会话仍认出同一间案台 ——
  const inB = await plugin.resolveM2Entry({ manager, sessions: sessionService, sessionId: 's-b', path: onePath });
  eq(inB.artifactId, artifactId, '同一文件在新会话沿用全局成果 id');
  eq(new URL(manager.state('s-b').artifactUrl).origin, originalOrigin, '同一成果换会话仍使用同一稳定 origin');
  eq(manager.state('s-b').artifacts.length, 1, '会话 B 只登记被点击的那一份');
  ok(manager.state('s-b').target === null, '新会话不继承会话 A 的指认');
  eq(manager.state('s-a').currentId, legacy.artifactId, '在会话 B 点击不影响会话 A 的当前成果');

  // —— 权威会话与 cwd：客户端提供的 cwd/伪造路径不能扩大范围；失败不留隐藏登记 ——
  const snapshotBefore = JSON.stringify({ a: manager.state('s-a'), b: manager.state('s-b') });
  await rejectsCode(
    () => plugin.resolveM2Entry({ manager, sessions: sessionService, sessionId: 's-missing', path: onePath }),
    plugin.M2_ENTRY_SESSION_UNAVAILABLE, '没有当前会话时入口拒绝',
  );
  await rejectsCode(
    () => plugin.resolveM2Entry({ manager, sessions: sessionService, sessionId: 's-no-cwd', path: onePath }),
    plugin.M2_ENTRY_SESSION_UNAVAILABLE, '会话没有 cwd 时入口拒绝',
  );
  const outsidePath = join(outsideRoot, 'secret.html');
  await rejectsCode(
    () => plugin.resolveM2Entry({ manager, sessions: sessionService, sessionId: 's-a', path: outsidePath, cwd: root }),
    M2_HOST_CODES.OUT_OF_CWD, '请求体自带的 cwd 不覆盖权威会话 cwd，越过 cwd 的路径被拒绝',
  );
  await rejectsCode(
    () => plugin.resolveM2Entry({ manager, sessions: sessionService, sessionId: 's-a', path: join(root, 'entry', 'notes.txt') }),
    M2_HOST_CODES.INVALID_PATH, '非 HTML 文件不进入入口',
  );
  await rejectsCode(
    () => plugin.resolveM2Entry({ manager, sessions: sessionService, sessionId: 's-a', path: join(root, 'entry', '.hidden.html') }),
    M2_HOST_CODES.INVALID_PATH, '点开头 HTML 仍不可登记',
  );
  await rejectsCode(
    () => plugin.resolveM2Entry({ manager, sessions: sessionService, sessionId: 's-a', path: join(root, 'entry', 'escape.html') }),
    M2_HOST_CODES.OUT_OF_CWD, '符号链接逃逸被拒绝',
  );
  await rejectsCode(
    () => plugin.resolveM2Entry({ manager, sessions: sessionService, sessionId: 's-a', path: join(root, 'entry', 'missing.html') }),
    M2_HOST_CODES.NOT_FOUND, '点击不存在/不可读文件给出明确拒绝',
  );
  eq(JSON.stringify({ a: manager.state('s-a'), b: manager.state('s-b') }), snapshotBefore, '入口拒绝不改变会话/成果/openSeq，不留下隐藏登记');

  // —— 入口不新增 AI 工具：三个工具分别是 present / context / 批注回应（后者不用于入口） ——
  const hostSource = readFileSync(new URL('./index.js', import.meta.url), 'utf8');
  eq((hostSource.match(/ctx\.tools\.register\(/g) || []).length, 3, '入口没有新增 AI 工具；工具总数 3（present / context / 批注回应）');
  ok(/export const inject\s*=\s*\[[^\]]*'sessions'/.test(hostSource), 'Host 插件显式注入权威 sessions 服务');
  ok(hostSource.includes("reg('entry', ['POST'], entryHandler)"), '入口只以专用 HTTP POST 路由接入');
  ok(hostSource.includes("throw new WorkbenchError(M2_ENTRY_SESSION_UNAVAILABLE"), '无会话时抛出可见的专用错误');
  ok(plugin.M2_ENTRY_SESSION_UNAVAILABLE === 'SESSION_UNAVAILABLE', '会话不可用错误码明确可读');

  // —— 客户端动作边界：纯函数测试动作顺序与失败不吞 ——
  const clientSource = readFileSync(new URL('./client-m2.js', import.meta.url), 'utf8');
  const sandbox = { window: { __ModuleLoader__: { load(def) { sandbox.def = def; } } } };
  vm.runInNewContext(clientSource, sandbox, { filename: 'client-m2.js' });
  const fakeReact = {
    createElement: (...args) => ({ args }), useRef: (value) => ({ current: value }), useState: (value) => [value, () => {}],
    useCallback: (fn) => fn, useEffect: () => {},
  };
  const mod = sandbox.def.factory((name) => { if (name === 'react') return fakeReact; throw new Error(name); });
  const api = mod.__workbenchM2;
  ok(api && typeof api.isHtmlEntryPath === 'function' && typeof api.openDocumentInWorkbench === 'function' && typeof api.isFreshHtmlNavigation === 'function', '客户端导出入口判定与动作边界');
  ok(api.isHtmlEntryPath('/w/a.html') && api.isHtmlEntryPath('/w/A.HTM'), '入口识别 html/htm（不区分大小写）');
  ok(!api.isHtmlEntryPath('/w/a.xhtml') && !api.isHtmlEntryPath('/w/a.txt') && !api.isHtmlEntryPath(null), '入口不接管 xhtml/txt/无路径');
  const nav = (revision) => ({ revision });
  ok(api.isFreshHtmlNavigation(nav(1), '/w/a.html') && !api.isFreshHtmlNavigation(nav(0), '/w/a.html'), '只有新导航 revision>0 才触发，恢复态 0 不触发');
  ok(!api.isFreshHtmlNavigation(nav(1), '/w/a.png') && !api.isFreshHtmlNavigation(undefined, '/w/a.html'), '非 HTML 或缺失导航不触发');

  const calls = [];
  const goodPost = async (url, body) => { calls.push({ kind: 'post', url, body }); return { ok: true, artifactId: 'wb-1' }; };
  const openTab = (...args) => { calls.push({ kind: 'open', args }); };
  const closeTab = () => { calls.push({ kind: 'close' }); };
  const entered = await api.openDocumentInWorkbench({ sessionId: 's-a', path: onePath, openTab, closeTab, request: goodPost });
  ok(entered.ok === true, '入口动作返回 Host 成功结果');
  eq(calls.length, 3, '成功时登记、打开、再清理旧预览标签（三动作）');
  eq(calls[0].kind, 'post', '先向 Host 登记');
  ok(calls[0].url.endsWith('/entry') && calls[0].body.sessionId === 's-a' && calls[0].body.path === onePath, '入口请求仅带会话与点击文件绝对路径');
  eq(Object.keys(calls[0].body).sort().join(','), 'path,sessionId', '客户端不自行提交 cwd/标题等权限')
  eq(calls[1].kind, 'open', 'Host 成功后才打开案台');
  eq(calls[1].args[0], 'workbench', '打开现有 workbench 类型');
  ok(calls[1].args[1] && calls[1].args[1].replaceTab === true, '原位替换当前 HTML 预览标签');
  eq(calls[2].kind, 'close', '已有案台被聚焦（原预览未替换）时，关闭刚用完的临时预览标签');
  ok(clientSource.includes('tabActions.close') && clientSource.includes('closeTab, request: wbPost'), '组件把当前 tab 的公开 close 动作交给入口动作');

  let noOpened = false;
  const failurePost = async () => { const e = new Error('只接受 .html/.htm'); e.code = 'INVALID_PATH'; throw e; };
  const fail = await rejectsMessage(
    () => api.openDocumentInWorkbench({ sessionId: 's-a', path: onePath, openTab: () => { noOpened = true; }, request: failurePost }),
    '只接受 .html/.htm', 'Host 拒绝时错误原样透出，供可见提示',
  );
  ok(!noOpened, 'Host 拒绝时绝不替换预览/打开案台');

  let posted = 0;
  const countPost = async () => { posted += 1; return { ok: true }; };
  await rejectsMessage(
    () => api.openDocumentInWorkbench({ sessionId: null, path: onePath, openTab: () => {}, request: countPost }),
    '当前会话', '没有会话时给出可见错误而不请求 Host',
  );
  await rejectsMessage(
    () => api.openDocumentInWorkbench({ sessionId: 's-a', path: '/w/x.txt', openTab: () => {}, request: countPost }),
    '.html', '非 HTML 路径在客户端先拒绝',
  );
  await rejectsMessage(
    () => api.openDocumentInWorkbench({ sessionId: 's-a', path: onePath, openTab: null, request: countPost }),
    '当前预览', '预览接缝不支持打开时给出可见错误',
  );
  eq(posted, 0, '本地前置失败不发送入口请求');

  let postCalls = 0;
  let closeAfterOpenFailure = false;
  const postThenOpenThrows = async () => { postCalls += 1; return { ok: true }; };
  await rejectsMessage(
    () => api.openDocumentInWorkbench({ sessionId: 's-a', path: onePath, openTab: () => { throw new Error('boom'); }, closeTab: () => { closeAfterOpenFailure = true; }, request: postThenOpenThrows }),
    '已加入共享案台', '登记成功但打开失败时不谎称未登记，明确提示已加入及手动入口',
  );
  eq(postCalls, 1, '打开失败时登记仅提交一次');
  ok(!closeAfterOpenFailure, '打开失败时保留可重试的原预览标签，不关闭它');

  let closings = 0;
  const closeThrows = () => { closings += 1; throw new Error('close failed'); };
  const stillEntered = await api.openDocumentInWorkbench({ sessionId: 's-a', path: onePath, openTab: () => {}, closeTab: closeThrows, request: goodPost });
  ok(stillEntered.ok === true && closings === 1, '旧标签清理失败不谎报案台打开失败');

  // M6e 后批注批次只追加到输入框，与 M2b 入口共用同一个生产客户端；
  // 仅排除已定位的批次追加桥接，其余入口/阅看/引用代码仍不得出现发送动作。
  const reviewInsertStart = clientSource.indexOf('function handleReviewInsertRequest(');
  const reviewInsertEnd = clientSource.indexOf('const frameStyle =', reviewInsertStart);
  const reviewInsertSource = reviewInsertStart > -1 && reviewInsertEnd > reviewInsertStart
    ? clientSource.slice(reviewInsertStart, reviewInsertEnd)
    : '';
  const nonReviewSource = reviewInsertStart > -1 && reviewInsertEnd > reviewInsertStart
    ? clientSource.slice(0, reviewInsertStart) + clientSource.slice(reviewInsertEnd)
    : clientSource;
  ok(reviewInsertStart > -1 && reviewInsertEnd > reviewInsertStart
    && !/\.submit\s*\(/.test(nonReviewSource) && !reviewInsertSource.includes('.submit('),
    '除已定位的批次追加桥接外，入口/阅看/引用不引入发送动作，仍绝不自动发送');
  ok(clientSource.includes('actions.captureInsertion()') && clientSource.includes('actions.insertText(message')
    && !clientSource.includes('handleReviewSubmitRequest('), '评审批次统一经 insertText 追加，旧提交桥已移除');
  ok(clientSource.includes('sidebar.right.tab.document.action') && clientSource.includes('@deepseek-ai/dsh-client-ui-sidebar-documentpreview/html'), '客户端向内置 HTML 文档渲染器的 keyed 动作槽注册入口（html-live-preview 已下线）');
  ok(clientSource.includes('data-m2-entry-action') && clientSource.includes('role: "alert"'), '入口失败有可见的 alert 界面标记');
  ok(clientSource.includes('replaceTab: true'), '入口替换当前预览标签，而非另开一套简化预览');

  console.log(`\n✅ 共享案台 M2b 入口离线验证通过（${passed} 项）`);
} finally {
  try { if (manager) await manager.dispose(); } catch { /* 忽略 */ }
  try { rmSync(root, { recursive: true, force: true }); } catch { /* 忽略 */ }
  try { rmSync(outsideRoot, { recursive: true, force: true }); } catch { /* 忽略 */ }
}
