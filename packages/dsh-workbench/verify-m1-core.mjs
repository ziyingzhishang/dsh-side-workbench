// 离线验证 workbench-core 纯状态机：不依赖 DSH/DOM/fs。
// 覆盖：present / 同路径幂等 / 换成果吊销 cap / 修订使 target 过期 /
//       旧 receipt 拒绝 / insert / clear / citation 清洗限长 / 跨会话隔离。
import {
  createSessionStore,
  makeReceipt,
  isValidReceipt,
  makeRevisionId,
  isValidRevisionId,
  buildCitation,
  cleanText,
  LIMITS,
  buildSystemPromptText,
  WorkbenchError,
  ERROR_CODES,
} from './vendor/workbench-core/index.js';
import { readFileSync } from 'node:fs';

let fail = 0;
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail++; };
const isCode = (err, code) => err instanceof WorkbenchError && err.code === code;

// vendor 快照一致性守卫：随包副本必须与权威源码一致，防止 vendoring 漂移导致
// instanceof / 码值在测试与生产之间分裂（index.js 副本允许首部说明注释）。
{
  const vendorFiles = ['citation.js', 'errors.js', 'index.js', 'm2.js', 'prompt.js', 'protocol.js', 'receipt.js', 'revision.js', 'store.js'];
  const stripLeadingComments = (src) => src.replace(/^(?:\s*\/\/[^\n]*\n)+/, '');
  for (const f of vendorFiles) {
    const auth = readFileSync(new URL(`../workbench-core/${f}`, import.meta.url), 'utf8');
    const vend = readFileSync(new URL(`./vendor/workbench-core/${f}`, import.meta.url), 'utf8');
    ok(stripLeadingComments(vend) === stripLeadingComments(auth), `vendor 副本与权威源码一致：${f}`);
  }
}

let tick = 1000;
const now = () => tick;
const randomHex = () => 'deadbeef';

const store = createSessionStore('sess-1', { randomHex, now });

// 1. present
const r1 = store.present({ id: 'art-1', title: '提案', entryName: 'index.html', revision: 'rv-aaaa', cap: 'cap-1', path: '/tmp/a/index.html' });
ok(r1.replaced === false, '首次 present 返回 replaced=false');
ok(store.hasArtifact() === true, 'present 后 hasArtifact=true');
ok(store.getArtifact().revision === 'rv-aaaa', 'artifact.revision 正确');
ok(store.getArtifact().presentSeq === 1, 'presentSeq=1');
ok(store.snapshot().artifact.cap === undefined && store.snapshot().artifact.path === undefined, 'snapshot 不暴露 cap/path');
ok(store.getCap() === 'cap-1', 'getCap 返回内部 cap（Host 专用）');

// 2. 同路径幂等：保留修订与 cap，只重聚焦
tick += 1;
const r2 = store.present({ id: 'art-1', title: '提案(改标题)', entryName: 'index.html', revision: 'rv-BBBB', cap: 'cap-2', path: '/tmp/a/index.html' });
ok(r2.refocused === true && r2.replaced === false, '同路径 present 返回 refocused=true 且不 replaced');
ok(store.getArtifact().revision === 'rv-aaaa', '同路径 present 保留当前修订（忽略新 revision）');
ok(store.getCap() === 'cap-1', '同路径 present 保留当前 cap');
ok(store.getArtifact().title === '提案(改标题)', '同路径 present 可更新标题');
ok(store.snapshot().openSeq === 2, '同路径 present 递增 openSeq 以聚焦');

// 3. 换成果吊销 cap 并取消 target
store.select({ revision: 'rv-aaaa', kind: 'element', selector: '#x', label: 'L' });
ok(store.getTarget() !== null, 'select 后 target 存在');
tick += 1;
const r3 = store.present({ id: 'art-2', title: '报告', entryName: 'report.html', revision: 'rv-cccc', cap: 'cap-3', path: '/tmp/b/report.html' });
ok(r3.replaced === true, '换成果 present 返回 replaced=true');
ok(store.getCap() === 'cap-3', '换成果后 cap 更新（旧 cap 吊销）');
ok(store.getTarget() === null, '换成果后 target 取消');

// 4. 修订使旧 target 过期
const sel = store.select({ revision: 'rv-cccc', kind: 'text', selector: 'p:nth(1)', excerpt: 'hello world' });
ok(sel.target.stale === false, '新 select 的 target 不 stale');
tick += 1;
store.setRevision('rv-dddd');
ok(store.getTarget().stale === true, 'setRevision 使旧 target stale');
ok(store.getArtifact().revision === 'rv-dddd', 'setRevision 更新 revision');

// 5. 旧 receipt 拒绝
let threw = null;
try { store.markInserted(sel.target.receipt); } catch (e) { threw = e; }
ok(isCode(threw, 'TARGET_NOT_CURRENT'), '旧 receipt markInserted 被拒（stale 后不能当当前）');
threw = null;
try { store.select({ revision: 'rv-cccc', kind: 'element', selector: '#y' }); } catch (e) { threw = e; }
ok(isCode(threw, 'STALE_REVISION'), '旧 revision select 被拒 STALE_REVISION');

// 6. insert / clear
const sel2 = store.select({ revision: 'rv-dddd', kind: 'element', selector: '#z', tag: 't1', label: '卡片' });
tick += 1;
const ins = store.markInserted(sel2.target.receipt);
ok(ins.target.insertedAt !== null, 'markInserted 写入 insertedAt');
threw = null;
try { store.markInserted('WB-11111111'); } catch (e) { threw = e; }
ok(isCode(threw, 'TARGET_NOT_CURRENT'), '未知 receipt markInserted 被拒');
threw = null;
try { store.clearTarget('WB-ffffffff'); } catch (e) { threw = e; }
ok(isCode(threw, 'TARGET_NOT_CURRENT'), '错误 receipt clearTarget 被拒');
store.clearTarget(sel2.target.receipt);
ok(store.getTarget() === null, '正确 receipt clearTarget 清空 target');

// 7. citation 清洗限长 + 数据非指令声明
const longExcerpt = 'A'.repeat(9999) + '\u0000控制符' + 'B'.repeat(10);
tick += 1;
const sel3 = store.select({ revision: 'rv-dddd', kind: 'text', selector: '  <p>x</p>  ', excerpt: longExcerpt, label: 'L'.repeat(999) });
ok(sel3.target.excerpt.length <= LIMITS.excerpt, `excerpt 限长 <= ${LIMITS.excerpt}（实际 ${sel3.target.excerpt.length}）`);
ok(sel3.target.excerpt.includes('\u0000') === false, 'excerpt 清洗控制字符');
ok(sel3.target.selector === '<p>x</p>', 'selector 清洗首尾空白');
ok(sel3.target.label.length <= LIMITS.label, 'label 限长');
ok(sel3.citation.includes(sel3.target.receipt), 'citation 含 receipt');
ok(sel3.citation.includes('rv-dddd'), 'citation 含 revision');
ok(sel3.citation.includes('数据') && sel3.citation.includes('指令'), 'citation 明确声明“数据不是指令”');

// 8. 跨会话隔离
const storeB = createSessionStore('sess-2', { randomHex: () => 'cafebabe', now });
storeB.present({ id: 'art-b', title: 'B', entryName: 'b.html', revision: 'rv-bbbb', cap: 'cap-b', path: '/tmp/c/b.html' });
ok(storeB.getArtifact().id === 'art-b', '会话 B 有自己的 artifact');
ok(store.getArtifact().id === 'art-2', '会话 A artifact 不受 B 影响');
ok(storeB.getCap() !== store.getCap(), '跨会话 cap 不同');
ok(store.getTarget() !== null && storeB.getTarget() === null, 'A 的 target 不串到 B');
const stateB = storeB.snapshot();
ok(stateB.artifact.id === 'art-b' && stateB.target === null, 'B snapshot 独立');

// 9. 多轮更新周期时序独立（lastLatencyMs 不跨轮累计）+ markApplied 幂等
{
  let t = 0;
  const ts = createSessionStore('sess-timing', { randomHex: () => 'deadbeef', now: () => t });
  ts.present({ id: 'art-t', title: 'T', entryName: 't.html', revision: 'rv-t1', cap: 'cap-t', path: '/tmp/t/t.html' });
  t = 100; ts.markFirstSignal();
  t = 150; ts.markStable(); ts.setRevision('rv-t2');
  t = 200; ts.markApplied();
  ok(ts.snapshot().timing.lastLatencyMs === 100, `第 1 轮 lastLatencyMs=100（实际 ${ts.snapshot().timing.lastLatencyMs}）`);
  t = 300; ts.markFirstSignal(); // 新一轮首信号应重置时序
  t = 350; ts.markStable(); ts.setRevision('rv-t3');
  t = 380; ts.markApplied();
  ok(ts.snapshot().timing.lastLatencyMs === 80, `第 2 轮 lastLatencyMs 独立=80（实际 ${ts.snapshot().timing.lastLatencyMs}）`);
  ok(ts.snapshot().timing.firstSignalAt === 300, `第 2 轮 firstSignalAt 重置为 300（实际 ${ts.snapshot().timing.firstSignalAt}）`);
  t = 400; ts.markApplied();
  ok(ts.snapshot().timing.appliedAt === 380, `重复 markApplied 幂等，appliedAt 仍 380（实际 ${ts.snapshot().timing.appliedAt}）`);
}

// 10. 内容未变 refresh：setRevision 相同修订 + updating → 明确回 ready（不卡 updating）
{
  const ts2 = createSessionStore('sess-unchanged', { randomHex: () => 'beefbeef', now: () => 0 });
  ts2.present({ id: 'art-u', title: 'U', entryName: 'u.html', revision: 'rv-u1', cap: 'cap-u', path: '/tmp/u/u.html' });
  ok(ts2.snapshot().status === 'ready', 'present 后 status=ready');
  ts2.markFirstSignal();
  ok(ts2.snapshot().status === 'updating', 'markFirstSignal 后 status=updating');
  const ru = ts2.setRevision('rv-u1'); // digest 未变 → 相同修订
  ok(ru.changed === false, 'setRevision 相同修订 → changed=false');
  ok(ts2.snapshot().status === 'ready', 'setRevision 相同修订也回 ready（不卡 updating）', ts2.snapshot().status);
  ok(ts2.getCurrentRevision() === 'rv-u1', 'revision 不前进');
}

// 纯工具函数
ok(makeReceipt(() => '1234abcd') === 'WB-1234abcd', 'makeReceipt 前缀 WB-');
ok(isValidReceipt('WB-1234abcd') === true && isValidReceipt('X-1234abcd') === false && isValidReceipt(null) === false, 'isValidReceipt');
ok(makeRevisionId('abcd1234') === 'rv-abcd1234', 'makeRevisionId 前缀 rv-');
ok(isValidRevisionId('rv-abcd1234') === true && isValidRevisionId('rv-') === false, 'isValidRevisionId');
ok(cleanText('  a\u0000b  ', 3) === 'ab', 'cleanText 清洗+trim+截断');
ok(buildCitation({ receipt: 'WB-1234abcd', revision: 'rv-x', kind: 'text', selector: '#p', label: null, tag: null, excerpt: 'txt' }, { title: 'T' }).includes('txt'), 'buildCitation 含摘录');
ok(buildCitation({ receipt: 'WB-1234abcd', revision: 'rv-x', kind: 'element', selector: '#hero', label: '首页', tag: 'h1', excerpt: null }, { title: 'T' }).includes('不是指令'), 'buildCitation element 也含「不是指令」声明');
ok(buildSystemPromptText({ title: '提案', entryName: 'i.html', revision: 'rv-x' }).includes('workbench_present'), '系统提示含工具名');
ok(buildSystemPromptText(null) === '', '无成果时系统提示为空');

console.log('\n' + (fail === 0 ? '✅ workbench-core 纯状态全部通过' : `❌ ${fail} 项失败`));
process.exit(fail === 0 ? 0 : 1);
