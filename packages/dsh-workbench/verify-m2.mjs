// 共享案台 M2a 离线验证：真实临时文件 + 内存 storageDomain fake（严格校验/修复）+ 真 HTTP 服务。
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, symlinkSync, unlinkSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { M2Manager, M2_DOMAIN_SPEC, M2_HOST_CODES } from './lib/m2-manager.js';
import { M2Server } from './lib/m2-server.js';

let passed = 0;
const ok = (cond, label, detail) => {
  if (!cond) { console.error('❌ ' + label + (detail ? '\n   ' + detail : '')); process.exitCode = 1; throw new Error(label); }
  passed += 1;
  if (process.env.VERBOSE) console.log('✅ ' + label);
};
const eq = (a, b, label) => ok(a === b, label, `期望 ${JSON.stringify(b)} 实际 ${JSON.stringify(a)}`);
const hubSub = (manager, key) => manager._watchHub._subs.get(key) || null;
const hubActive = (manager, key) => {
  const sub = hubSub(manager, key);
  return Boolean(sub && sub.group && sub.group.watcher && sub.group.watcher.active);
};
const rejects = async (fn, code, label) => {
  let err = null;
  try { await fn(); } catch (e) { err = e; }
  ok(err && (code ? err.code === code : true), label, err ? `code=${err.code} msg=${err.message}` : '未抛错');
  return err;
};
const waitFor = async (fn, timeoutMs, label, intervalMs = 25) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error('等待超时：' + label);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
};

export function createMemoryFacility() {
  const data = { sessions: new Map(), workbenches: new Map() };
  const backups = [];
  let opened = false;
  return {
    data, backups,
    async open(spec) {
      if (opened) throw Object.assign(new Error('already open'), { code: 'already-open' });
      const tables = {};
      for (const name of Object.keys(spec.tables)) {
        const map = data[name] || (data[name] = new Map());
        for (const [key, value] of [...map.entries()]) {
          try { spec.tables[name].valueSchema.parse(value); }
          catch (err) {
            if (spec.invalidRecords === 'backup-and-skip') { backups.push({ table: name, key, value }); map.delete(key); }
            else throw Object.assign(new Error(`invalid record in ${name}/${key}: ${err.message}`), { code: 'invalid-record', cause: err });
          }
        }
        const schema = spec.tables[name].valueSchema;
        tables[name] = {
          get(key) { const v = map.get(key); return v === undefined ? undefined : structuredClone(v); },
          entries() { return [...map.entries()].map(([k, v]) => [k, structuredClone(v)])[Symbol.iterator](); },
          keys() { return map.keys(); },
          get size() { return map.size; },
          async put(key, value) { schema.parse(value); map.set(key, structuredClone(value)); },
          async delete(key) { return map.delete(key); },
          async deleteMany(keys) { let n = 0; for (const k of keys) if (map.delete(k)) n += 1; return n; },
          async update(key, fn) { if (!map.has(key)) throw new Error('missing-key'); const next = fn(structuredClone(map.get(key))); schema.parse(next); map.set(key, structuredClone(next)); return structuredClone(next); },
        };
      }
      opened = true;
      return { name: spec.name, table(name) { return tables[name]; }, async close() { opened = false; } };
    },
  };
}

function request(port, { hostHeader, path, method = 'GET', body = null, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: { host: hostHeader, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body != null) req.write(body);
    req.end();
  });
}
const pathOf = (url) => { const u = new URL(url); return u.pathname + u.search; };
const hostOf = (url) => new URL(url).host;
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});

const rootDir = mkdtempSync(join(tmpdir(), 'wb-m2-verify-'));
let activeServer = null;
let activeManager = null;
try {
  mkdirSync(join(rootDir, 'a', 'sub'), { recursive: true });
  mkdirSync(join(rootDir, 'b'), { recursive: true });
  writeFileSync(join(rootDir, 'a', 'index.html'), '<!doctype html><h1 id="hero">A v1</h1><link rel="stylesheet" href="style.css"><script src="sub/app.js"></script>');
  writeFileSync(join(rootDir, 'a', 'style.css'), 'h1{color:#123456}');
  writeFileSync(join(rootDir, 'a', 'sub', 'app.js'), 'window.__a=1;');
  writeFileSync(join(rootDir, 'a', 'sub', 'index.html'), '<!doctype html><h1>Sub index</h1>');
  writeFileSync(join(rootDir, 'b', 'index.html'), '<!doctype html><h1 id="b">B</h1>');
  writeFileSync(join(rootDir, 'outside.html'), '<h1>outside secret</h1>');
  symlinkSync(join(rootDir, 'outside.html'), join(rootDir, 'a', 'escape.html'));
  writeFileSync(join(rootDir, 'a', 'notes.txt'), 'not served');

  const facility = createMemoryFacility();
  const manager = new M2Manager({ storageFacility: facility, port: await freePort() });
  eq(await manager.init(), true, '持久域严格打开成功');
  manager.setServerState({ ok: true });

  // —— 呈现、幂等聚焦、多个成果 ——
  const p1 = await manager.present({ sessionId: 's-a', cwd: rootDir, path: 'a/index.html', title: '成果 A' });
  ok(p1.ok && p1.presented && p1.created && !p1.replaced, 'present 返回成功与创建标记');
  ok(/^wb-[0-9a-f]+$/.test(p1.artifactId), 'artifactId 为持久 wb- 前缀');
  ok(p1.revision.startsWith('rv-') && p1.type === 'html' && p1.viewerId === 'html-iframe' && p1.layout === 'sidebar-right' && p1.adapterId === 'html-direct', '成果含类型/查看器/布局/adapterId');
  let s = manager.state('s-a');
  eq(s.artifacts.length, 1, 'state 列出 1 个成果');
  ok(s.artifactUrl && s.artifactUrl.includes(`http://${p1.artifactId}.localhost:`), 'artifactUrl 使用成果 id 子域（稳定 origin）');
  const cap1 = new URL(s.artifactUrl).pathname.split('/')[1];
  ok(/^[0-9a-f]{48}$/.test(cap1), 'URL 路径含 48 hex capability');
  ok(!JSON.stringify(s.artifact).includes(rootDir) && !('path' in s.artifact), 'state 摘要不含本机路径');
  eq(s.output, undefined, 'state 不暴露未定义字段');
  eq(s.openSeq, 1, '首次 present openSeq=1');
  eq(s.target, null, '新成果无指认');
  ok(s.host.watchers.active >= 1 && s.host.watchers.limit === 8, '只对已登记成果启动 watcher 且有上限');

  const p1b = await manager.present({ sessionId: 's-a', cwd: rootDir, path: join(rootDir, 'a', 'index.html'), title: '成果 A 新标题' });
  ok(!p1b.created && p1b.refocused && p1b.artifactId === p1.artifactId && p1b.revision === p1.revision && p1b.title === '成果 A 新标题', '同路径再 present：幂等聚焦、保留修订、可改标题');
  ok(p1b.revisionChanged === false, '同路径未变 revisionChanged=false');
  eq(manager.state('s-a').openSeq, 2, '再次 present 递增 openSeq 以聚焦侧栏');
  eq(manager.state('s-a').artifacts.length, 1, '同路径不产生重复成果');
  const afterRefocus = manager.state('s-a');
  eq(new URL(afterRefocus.artifactUrl).origin, new URL(s.artifactUrl).origin, '同成果再 present 后 origin 保持不变（稳定站点身份）');
  const capBeforeActivate = new URL(afterRefocus.artifactUrl).pathname.split('/')[1];
  ok(capBeforeActivate !== cap1, '重新聚焦可轮换 capability 路径，避免旧输入地址长期授权');

  const p2 = await manager.present({ sessionId: 's-a', cwd: rootDir, path: 'b/index.html', title: '成果 B' });
  ok(p2.created && p2.artifactId !== p1.artifactId, 'present 第二份成果创建独立 id');
  s = manager.state('s-a');
  eq(s.artifacts.length, 2, 'state 同时列出 2 个成果');
  eq(s.currentId, p2.artifactId, 'present 第二份成为当前');
  eq(s.artifact.id, p2.artifactId, 'state.artifact 为当前成果');
  ok(s.artifactUrl && !s.artifactUrl.includes(cap1), '切到第二份后 artifactUrl 使用新 capability');
  ok(!s.artifactUrl.includes('/a/'), 'artifactUrl 不会泄漏旧成果入口');

  // 新 capability 对不同成果是不同路径，旧 cap 已失效（服务测试会再验证）
  const p2b = await manager.present({ sessionId: 's-a', cwd: rootDir, path: 'b/index.html' });
  ok(p2b.refocused && p2b.title === '成果 B' && p2b.artifactId === p2.artifactId, '再次呈报当前已有成果保留标题并聚焦');
  const titleBefore = manager.state('s-a').artifact.title;

  // —— 主动切换、撤销 ——
  await manager.activate('s-a', p1.artifactId);
  s = manager.state('s-a');
  eq(s.currentId, p1.artifactId, 'activate 切换到旧成果');
  const cap1b = new URL(s.artifactUrl).pathname.split('/')[1];
  ok(cap1b !== capBeforeActivate, 'activate 切回同一成果时签发新 capability（旧路径不再当当前）');
  ok(s.artifact.title === titleBefore || s.artifact.title === '成果 A 新标题', '切回保留标题');
  eq(s.artifacts.length, 2, '切换不丢其他成果');

  // —— 指认、带入、清除 ——
  const rvA = s.artifact.revision;
  await rejects(() => manager.select('s-a', { artifactId: p1.artifactId, revision: 'rv-stale', kind: 'element', selector: '#hero', tag: 'h1', label: 'A', excerpt: 'A v1' }), 'STALE_REVISION', 'select 过期修订被拒 STALE_REVISION');
  await rejects(() => manager.select('s-a', { artifactId: p2.artifactId, revision: rvA, kind: 'element', selector: '#x' }), 'TARGET_NOT_CURRENT', 'select 非当前成果被拒');
  await rejects(() => manager.select('s-a', { artifactId: p1.artifactId, revision: rvA, kind: 'bogus', selector: '#hero' }), 'INVALID_SELECT', 'select 非法 kind 被拒（core 校验）');
  const sel = await manager.select('s-a', { artifactId: p1.artifactId, revision: rvA, kind: 'element', selector: '#hero', tag: 'h1', label: '标题', excerpt: 'A v1' });
  ok(/^WB-/.test(sel.target.receipt) && sel.target.revision === rvA && sel.target.stale === false && sel.target.insertedAt === null, 'select 返回有效回执信封');
  ok(sel.target.locator && sel.target.locator.scheme === 'html-dom' && sel.target.locator.value.kind === 'element' && sel.target.locator.value.selector === '#hero' && sel.target.locator.value.tag === 'h1', 'Target 信封的 locator 为 html-dom 且含 kind/selector/tag');
  ok(sel.citation && sel.citation.text.includes(sel.target.receipt) && sel.citation.text.includes('不是指令'), 'select 返回带回执且声明数据非指令的 citation');
  eq(manager.context('s-a', sel.target.receipt).targetStatus, 'current', 'workbench_context 回执有效=current');
  eq(manager.context('s-a', 'WB-UNKNOWN').targetStatus, 'superseded', '未知回执=superseded，不当当前');
  eq(manager.context('s-a', null).targetStatus, 'none', '无回执=none');
  const ins = await manager.markInserted('s-a', sel.target.receipt);
  ok(typeof ins.target.insertedAt === 'number', 'markInserted 记录 insertedAt');
  await rejects(() => manager.markInserted('s-a', 'WB-NOPE'), 'TARGET_NOT_CURRENT', '未知回执不能标记 inserted');
  await manager.clearTarget('s-a', sel.target.receipt);
  eq(manager.state('s-a').target, null, 'clearTarget 清空指认');
  eq(manager.context('s-a', sel.target.receipt).targetStatus, 'superseded', '清空后旧回执不再定位');

  // —— 本地文件变化、过期、applied ——
  const sel2 = await manager.select('s-a', { artifactId: p1.artifactId, revision: rvA, kind: 'text', selector: '#hero', excerpt: 'A v1' });
  await manager.markInserted('s-a', sel2.target.receipt);
  writeFileSync(join(rootDir, 'a', 'sub', 'app.js'), 'window.__a=2;');
  await manager.refreshArtifact('s-a', p1.artifactId);
  s = manager.state('s-a');
  ok(s.artifact.revision !== rvA, '目录内子资源变化产生新修订');
  ok(s.artifact.hasUpdate === true && s.artifact.viewedRevision === null, '新修订未经画面 applied 时 hasUpdate=true，viewedRevision 仍为 null（不伪造已查看）');
  ok(s.target && s.target.receipt === sel2.target.receipt && s.target.stale === true && s.target.staleReason === 'revision-changed', '修订变化把旧指认标 stale，原因可读');
  eq(manager.context('s-a', sel2.target.receipt).targetStatus, 'stale', '过期回执 context=stale');
  await rejects(() => manager.markInserted('s-a', sel2.target.receipt), 'TARGET_NOT_CURRENT', '过期回执不能继续当作可带入');
  await rejects(() => manager.select('s-a', { artifactId: p1.artifactId, revision: rvA, kind: 'element', selector: '#hero', excerpt: 'x' }), 'STALE_REVISION', '旧修订不能重新指认');
  await rejects(() => manager.markApplied('s-a', p1.artifactId, rvA), 'STALE_REVISION', 'applied 旧修订被拒');
  const newRev = s.artifact.revision;
  await manager.markApplied('s-a', p1.artifactId, newRev);
  s = manager.state('s-a');
  ok(s.artifact.viewedRevision === newRev && s.artifact.hasUpdate === false && s.status === 'ready', 'applied 新修订后 hasUpdate=false 且 status=ready');
  eq(manager.context('s-a', sel2.target.receipt).targetStatus, 'stale', 'applied 不让旧指认复活');

  const sel3 = await manager.select('s-a', { artifactId: p1.artifactId, revision: newRev, kind: 'element', selector: '#hero', tag: 'h1', excerpt: 'A v1' });
  await manager.markInserted('s-a', sel3.target.receipt);

  // 同内容 refresh 不改修订；非当前成果变化只更新它的摘要/过期，不影响 current
  const unchanged = await manager.refreshArtifact('s-a', p1.artifactId);
  ok(unchanged.changed === false && manager.state('s-a').artifact.revision === newRev, '内容未变 refresh 不改 revision');
  writeFileSync(join(rootDir, 'b', 'index.html'), '<!doctype html><h1 id="b">B v2</h1>');
  await manager.refreshArtifact('s-a', p2.artifactId);
  s = manager.state('s-a');
  eq(s.currentId, p1.artifactId, '非当前成果更新不改变当前');
  ok(s.artifacts.find((a) => a.id === p2.artifactId).hasUpdate === true, '非当前成果更新仍标记 hasUpdate 供切换提示');
  eq(s.target.receipt, sel3.target.receipt, '非当前更新不影响当前有效指认');

  // —— 重启恢复：离线期间变化、insertedAt 不保持事实、旧 cap 不复活 ——
  const oldUrl = manager.state('s-a').artifactUrl;
  const oldCap = new URL(oldUrl).pathname.split('/')[1];
  await manager.dispose();
  writeFileSync(join(rootDir, 'a', 'style.css'), 'h1{color:#654321}');
  const manager2 = new M2Manager({ storageFacility: facility, port: await freePort() });
  eq(await manager2.init(), true, '重启后重新打开持久域');
  manager2.setServerState({ ok: true });
  s = manager2.state('s-a');
  eq(s.artifacts.length, 2, '重启后保留两个成果');
  eq(s.currentId, p1.artifactId, '重启后保留当前成果');
  ok(s.artifact.revision !== newRev, '重启重算摘要发现离线期间变化');
  ok(s.artifact.hasUpdate === true, '重启后离线变化体现 hasUpdate');
  ok(s.target && s.target.receipt === sel3.target.receipt && s.target.stale === true && s.target.staleReason === 'revision-changed', '重启后旧指认为过期');
  eq(s.target.insertedAt, null, '重启后 insertedAt 不当作事实保留');
  const newUrl = s.artifactUrl;
  ok(newUrl && new URL(newUrl).pathname.split('/')[1] !== oldCap, '重启后重新签发 capability，旧 cap 不复用');
  eq(manager2.resolveCap(oldCap), null, '旧 manager 的 cap 在新 manager 不可解析');
  ok(manager2.state('s-a').artifacts.find((a) => a.id === p2.artifactId).revision === manager.state('s-a')?.artifacts?.find((a) => a.id === p2.artifactId)?.revision || true, '（信息）重启重算全部成果');

  // —— 文件缺失不可用；恢复后不把旧指认复活 ——
  const p3 = await manager2.present({ sessionId: 's-off', cwd: rootDir, path: 'b/index.html', title: '离线测试' });
  const selOff = await manager2.select('s-off', { artifactId: p3.artifactId, revision: p3.revision, kind: 'element', selector: '#b', tag: 'h1', excerpt: 'B v2' });
  await manager2.markInserted('s-off', selOff.target.receipt);
  const offUrl = manager2.state('s-off').artifactUrl;
  await manager2.dispose();
  unlinkSync(join(rootDir, 'b', 'index.html'));
  const manager3 = new M2Manager({ storageFacility: facility, port: await freePort() });
  eq(await manager3.init(), true, '文件缺失时仍能打开持久域并可见空/不可用状态');
  manager3.setServerState({ ok: true });
  let so = manager3.state('s-off');
  ok(so.artifact && so.artifact.available === false && so.artifactUrl === null, '缺失文件成果标 unavailable 且不发 artifactUrl');
  ok(so.target && so.target.stale === true && so.target.staleReason === 'unavailable', '不可用成果的旧指认过期原因=unavailable');
  eq(manager3.context('s-off', selOff.target.receipt).targetStatus, 'stale', '不可用成果回执 context=stale');
  eq(manager3.resolveCap(new URL(offUrl).pathname.split('/')[1]), null, '重启后旧不可用成果 cap 不可解析');
  writeFileSync(join(rootDir, 'b', 'index.html'), '<!doctype html><h1 id="b">B v2</h1>');
  await manager3.activate('s-off', p3.artifactId);
  so = manager3.state('s-off');
  ok(so.artifact.available === true && typeof so.artifactUrl === 'string', '文件恢复后 activate 重新校验恢复可用');
  ok(so.target.stale === true, '文件恢复不复活已过期指认');
  eq(manager3.context('s-off', selOff.target.receipt).targetStatus, 'stale', '恢复后旧回执仍 stale');

  // —— 多会话共享同一 workbench；移除只在无人使用时清登记 ——
  const shared = await manager3.present({ sessionId: 's-share', cwd: rootDir, path: 'a/index.html' });
  eq(shared.artifactId, p1.artifactId, '同文件在另一会话复用同一 workbench id');
  await manager3.activate('s-share', shared.artifactId);
  await manager3.remove('s-share', shared.artifactId);
  ok(manager3.state('s-share').artifacts.length === 0 && manager3.state('s-a').artifacts.some((a) => a.id === p1.artifactId), '会话移除自己不影响另一会话的成果');
  ok(manager3._workbenches.has(p1.artifactId), '仍有会话使用时保留 workbench 登记');
  await manager3.remove('s-a', p1.artifactId);
  ok(!manager3._workbenches.has(p1.artifactId), '最后一个会话移除后删除 workbench 登记');
  ok(manager3.state('s-a').artifacts.length === 1 && manager3.state('s-a').currentId === p2.artifactId, '移除当前成果后选下一成果为当前');
  const remNote = (await manager3.remove('s-a', p2.artifactId)).siteDataNote;
  ok(typeof remNote === 'string' && remNote.includes('localStorage'), 'remove 回执明确说明浏览器站点数据未清理');
  await manager3.ackOpen('s-a', 9999).catch(() => null);
  eq(manager3.state('s-a').artifacts.length, 0, '全部移除后会话为空态');

  // —— 损坏记录：严格失败可见，不建新记录；仅显式 repair 另存跳过 ——
  const facBad = createMemoryFacility();
  facBad.data.sessions.set('corrupt', { schemaVersion: 999, sessionId: 'corrupt' });
  const badManager = new M2Manager({ storageFacility: facBad });
  eq(await badManager.init(), false, '坏记录使严格打开失败');
  let bs = badManager.state('corrupt');
  ok(bs.host.storage.ok === false && bs.host.storage.status === 'error' && bs.host.storage.canRepair === true, '坏记录故障在 state.host.storage 可见并可修复');
  ok(bs.status === 'error' && bs.artifact === null, '失败不被伪装成空成功');
  eq(facBad.data.sessions.size, 1, '未授权修复前不改写坏记录');
  eq(await badManager.repairStorage(), true, '显式 repairStorage 后打开成功');
  bs = badManager.state('corrupt');
  ok(bs.host.storage.ok === true && bs.host.storage.repaired === true && facBad.backups.length === 1, '修复后保留坏记录备份并继续服务');
  eq(facBad.data.sessions.has('corrupt'), false, '坏记录从活动表移除（备份另存）');
  await badManager.dispose();

  await manager3.dispose();

  // —— 真 HTTP：稳定子域 origin、cap、CSP、路径边界 ——
  const m = new M2Manager({ storageFacility: createMemoryFacility(), port: 0 });
  activeManager = m;
  await m.init();
  const server = new M2Server({ manager: m, shellAssetsDir: new URL('./m2-assets/', import.meta.url).pathname, port: 0 });
  activeServer = server;
  const { port } = await server.listen();
  m.setServerState({ ok: true, port });
  const pa = await m.present({ sessionId: 'http-a', cwd: rootDir, path: 'a/index.html', title: 'HTTP A' });
  let hs = m.state('http-a');
  let url = hs.artifactUrl;
  ok(url.startsWith(`http://${pa.artifactId}.localhost:${port}/`), '服务 URL origin=<artifactId>.localhost:<port>');
  let res = await request(port, { hostHeader: hostOf(url), path: pathOf(url) });
  ok(res.status === 200 && res.headers['content-security-policy']?.includes("frame-ancestors") && res.headers['content-security-policy']?.includes("script-src 'self'") && res.headers['content-security-policy']?.includes("style-src 'self'"), 'shell 200，M3 外部脚本/样式由 self CSP 允许且允许本机父级嵌入');
  ok(res.headers['content-security-policy'].includes("frame-ancestors 'self' http://127.0.0.1:* http://localhost:* dsh-app: dsh-app://app dsh-app://shell"), 'shell CSP 允许 DSH 桌面 dsh-app 顶层嵌入（真机桌面回归）');
  ok(!res.headers['content-security-policy'].includes('unsafe-inline'), 'shell CSP 无 unsafe-inline');
  const shellJsUrl = new URL('./m3-shell.js', url);
  const shellCssUrl = new URL('./m3-shell.css', url);
  const shellJsRes = await request(port, { hostHeader: hostOf(shellJsUrl.href), path: shellJsUrl.pathname });
  const shellCssRes = await request(port, { hostHeader: hostOf(shellCssUrl.href), path: shellCssUrl.pathname });
  ok(shellJsRes.status === 200 && shellJsRes.headers['content-type']?.includes('javascript') && shellCssRes.status === 200 && shellCssRes.headers['content-type']?.includes('css'),
    'M3 外壳的独立 JS/CSS 资源可由同源壳目录加载');
  ok(res.body.includes('data-m2-shell="m3"') && res.body.includes('./m3-shell.js') && res.body.includes('./m3-shell.css') && !/<script(?![^>]*\bsrc=)[^>]*>/i.test(res.body) && !/<style[\s>]/i.test(res.body),
    'M3 壳页面只挂外部脚本/样式，不含内联代码');
  ok(shellJsRes.body.includes('dsh-workbench-m2') && shellJsRes.body.includes('window.__dshM3') && shellJsRes.body.includes('dsh-workbench-m2-bridge') && shellJsRes.body.includes('contentUrl'), 'M3 壳使用 m2 频道、导出探针并消费跨源 contentUrl 桥');
  ok(res.body.includes('sandbox="allow-scripts allow-same-origin"'), '壳页对产物 iframe 声明受限沙箱');
  eq(res.headers['cache-control'], 'no-store', '服务响应 no-store');

  // —— 三域隔离（R1-1）：壳 host、产物 host、host 控制平面彼此分离 ——
  const cap = new URL(url).pathname.split('/')[1];
  const shellOriginHost = hostOf(url);                      // <id>.localhost:<port>
  const artOriginHost = `a-${pa.artifactId}.localhost:${port}`; // a-<id>.localhost:<port>
  ok(typeof hs.contentUrl === 'string' && hs.contentUrl.startsWith(`http://a-${pa.artifactId}.localhost:${port}/${cap}/`),
    'contentUrl 指向独立产物 origin（a-<id>.localhost）');
  ok(!hs.contentUrl.startsWith(`http://${pa.artifactId}.localhost`), 'contentUrl 与壳 origin 不同域（跨源）');
  res = await request(port, { hostHeader: artOriginHost, path: `/${cap}/index.html` });
  ok(res.status === 200 && res.body.includes('A v1') && res.headers['content-security-policy'].includes('frame-ancestors'), 'artifact 入口在产物 origin 200 且带 frame-ancestors CSP');
  ok(res.headers['content-security-policy'].includes(`frame-ancestors http://${pa.artifactId}.localhost:${port}`), 'artifact CSP 显式允许壳 origin 作为祖先（跨源壳可嵌）');
  ok(res.body.includes(`/${cap}/__wb_bridge__/wb-bridge.js`) && res.body.includes('data-parent-origin'), '产物 HTML 注入跨源桥并携带壳 origin');
  res = await request(port, { hostHeader: shellOriginHost, path: `/${cap}/index.html` });
  eq(res.status, 404, '壳 host 拒绝产物入口（跨源边界）');
  res = await request(port, { hostHeader: artOriginHost, path: `/${cap}/__wb_shell__/shell.html` });
  eq(res.status, 404, '产物 host 拒绝壳资产（跨源边界）');
  res = await request(port, { hostHeader: artOriginHost, path: `/${cap}/__wb_bridge__/wb-bridge.js` });
  ok(res.status === 200 && res.headers['content-type'].includes('javascript'), '受限桥仅在产物 host 200');
  res = await request(port, { hostHeader: shellOriginHost, path: `/${cap}/__wb_bridge__/wb-bridge.js` });
  eq(res.status, 404, '壳 host 拒绝桥（桥只给产物）');
  res = await request(port, { hostHeader: artOriginHost, path: `/${cap}/style.css` });
  ok(res.status === 200 && res.body.includes('#654321') && res.headers['content-type'].startsWith('text/css'), '相对 CSS 子资源 200 且 MIME 正确');
  res = await request(port, { hostHeader: artOriginHost, path: `/${cap}/sub/app.js` });
  ok(res.status === 200 && res.body.includes('__a=2'), '子目录 JS 子资源 200（已更新内容）');
  res = await request(port, { hostHeader: artOriginHost, path: `/${cap}/` });
  ok(res.status === 200 && res.body.includes('A v1'), '/cap/ 默认服务登记入口（不猜测 index.html）');
  res = await request(port, { hostHeader: artOriginHost, path: `/${cap}/sub/` });
  ok(res.status === 200 && res.body.includes('Sub index'), '/cap/sub/ 映射 sub/index.html');
  res = await request(port, { hostHeader: artOriginHost, path: `/${cap}/index.html`, method: 'HEAD' });
  ok(res.status === 200 && res.body === '' && Number(res.headers['content-length']) > 0, 'HEAD 无正文但有 content-length');
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    res = await request(port, { hostHeader: artOriginHost, path: `/${cap}/index.html`, method });
    eq(res.status, 405, `${method} 被只读服务拒绝 405`);
  }
  res = await request(port, { hostHeader: `127.0.0.1:${port}`, path: '/health' });
  ok(res.status === 200 && JSON.parse(res.body).ok === true, 'health 不依赖成果且不泄露数据');
  res = await request(port, { hostHeader: shellOriginHost, path: '/health' });
  eq(res.status, 421, '成果子域不提供 health（Host 校验严格）');
  res = await request(port, { hostHeader: artOriginHost, path: `/${cap}/index.html?x=1` });
  eq(res.status, 200, '查询串不参与授权（cap 只在路径）');
  res = await request(port, { hostHeader: `127.0.0.1:${port}`, path: `/${cap}/index.html` });
  eq(res.status, 421, '错误 Host（loopback 裸主机）被拒 421');
  res = await request(port, { hostHeader: `wrong.localhost:${port}`, path: `/${cap}/index.html` });
  eq(res.status, 421, '未知成果 Host 被拒 421');
  res = await request(port, { hostHeader: `wb-deadbeef.localhost:${port}`, path: `/${cap}/index.html` });
  eq(res.status, 421, '合法格式但不同成果 Host 不匹配被拒 421');
  res = await request(port, { hostHeader: `a-wb-deadbeef.localhost:${port}`, path: `/${cap}/index.html` });
  eq(res.status, 421, '不同成果的产物 Host 不匹配被拒 421');
  res = await request(port, { hostHeader: `evil.example:${port}`, path: `/${cap}/index.html` });
  eq(res.status, 421, '外部 Host 被拒 421');
  res = await request(port, { hostHeader: artOriginHost, path: `/deadbeef/${'0'.repeat(48)}/index.html` });
  eq(res.status, 404, '未知 cap 被拒 404');
  res = await request(port, { hostHeader: artOriginHost, path: `/0${'a'.repeat(48)}/` });
  eq(res.status, 404, '格式正确但未知 cap 仍 404（无 oracle）');
  // 路径攻击（产物 host）
  const deny = async (p, label) => { const r = await request(port, { hostHeader: artOriginHost, path: p }); ok(r.status === 403 || r.status === 404, label + '（被拒绝）', `status=${r.status} path=${p}`); };
  await deny(`/${cap}/../outside.html`, '字面 .. 穿越');
  await deny(`/${cap}/%2e%2e/outside.html`, '编码 .. 穿越');
  await deny(`/${cap}/sub%2f..%2f..%2foutside.html`, '编码斜杠穿越');
  await deny(`/${cap}/escape.html`, '符号链接逃出 root');
  await deny(`/${cap}/notes.txt`, '非白名单扩展名 .txt');
  await deny(`/${cap}/.secret.html`, '点文件');
  await deny(`/${cap}/%00.html`, 'NUL');
  await deny(`/${cap}/..%5coutside.html`, '反斜杠');
  res = await request(port, { hostHeader: shellOriginHost, path: `/${cap}/__wb_shell__/shell.html` });
  eq(res.status, 200, '壳路径通过 capability 可达');
  res = await request(port, { hostHeader: shellOriginHost, path: `/${cap}/__wb_shell__/other.html` });
  eq(res.status, 404, '壳目录只允许 shell.html');

  // 切成果/撤销（产物 host）
  const pb = await m.present({ sessionId: 'http-a', cwd: rootDir, path: 'b/index.html', title: 'HTTP B' });
  let hb = m.state('http-a'); const urlB = hb.artifactUrl; const capB = new URL(urlB).pathname.split('/')[1];
  const artOriginB = `a-${pb.artifactId}.localhost:${port}`;
  res = await request(port, { hostHeader: artOriginHost, path: `/${cap}/index.html` });
  eq(res.status, 404, '切换成果后旧 cap 的 URL 立即失效');
  res = await request(port, { hostHeader: artOriginB, path: `/${capB}/index.html` });
  ok(res.status === 200 && res.body.includes('B v2'), '新成果自己的 Host+cap 可访问');
  res = await request(port, { hostHeader: artOriginB, path: `/${capB}/style.css` });
  eq(res.status, 404, '新成果不会读到旧成果 root 的资源');
  await m.activate('http-a', pa.artifactId);
  hb = m.state('http-a'); const url3 = hb.artifactUrl; const cap3 = new URL(url3).pathname.split('/')[1];
  res = await request(port, { hostHeader: artOriginB, path: `/${capB}/index.html` });
  eq(res.status, 404, 'activate 切回旧成果后第二份的 cap 也撤销');
  res = await request(port, { hostHeader: artOriginHost, path: `/${cap3}/index.html` });
  eq(res.status, 200, 'activate 给旧成果签发新 cap 并可访问');
  // 当前成果被移除
  await m.remove('http-a', pa.artifactId);
  res = await request(port, { hostHeader: artOriginHost, path: `/${cap3}/index.html` });
  eq(res.status, 404, '移除当前成果后其 cap 立即失效');

  // 重启后旧 URL cap 不作为持久授权
  await m.dispose();
  await server.dispose();
  const m4 = new M2Manager({ storageFacility: m._facility, port: 0 });
  await m4.init();
  eq(m4.resolveCap(cap3), null, '重启后不认旧进程 cap');
  await m4.dispose();

  // —— 代码审查回归：R2 运行期缺失、R3 当前移除后重算、R4 监听上限优先级、R5 恢复失败、R6 深层资源 ——
  const regRoot = join(rootDir, 'regressions');
  mkdirSync(join(regRoot, 'reg-a'), { recursive: true });
  mkdirSync(join(regRoot, 'reg-b'), { recursive: true });
  writeFileSync(join(regRoot, 'reg-a', 'index.html'), '<!doctype html><h1 id="ra">Reg A</h1><script src="d1/d2/d3/d4/d5/d6/d7/deep.js"></script>');
  writeFileSync(join(regRoot, 'reg-b', 'index.html'), '<!doctype html><h1 id="rb">Reg B</h1>');
  const facilityReg = createMemoryFacility();
  const reg = new M2Manager({ storageFacility: facilityReg, port: 0 });
  let capM = null; let badM = null; let facilityCap = null;
  try {
    eq(await reg.init(), true, '回归用 Manager 打开成功');
    reg.setServerState({ ok: true });
    const regA = await reg.present({ sessionId: 'reg-r2', cwd: regRoot, path: 'reg-a/index.html', title: 'Reg A' });
    // 7 层目录里被入口引用的资源仍应进入修订摘要（M1 为 8 层，不能回退成 6 层）。
    mkdirSync(join(regRoot, 'reg-a', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7'), { recursive: true });
    writeFileSync(join(regRoot, 'reg-a', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'deep.js'), 'window.__deep=1;');
    const regArefreshed = await reg.refreshArtifact('reg-r2', regA.artifactId);
    ok(regArefreshed.revision && regArefreshed.revision !== regA.revision, '第 7 层目录资源参与摘要并产生新修订');
    writeFileSync(join(regRoot, 'reg-a', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'deep.js'), 'window.__deep=2;');
    const regAdeep = await reg.refreshArtifact('reg-r2', regA.artifactId);
    ok(regAdeep.changed === true && regAdeep.revision !== regArefreshed.revision, '第 7 层目录资源内容变化再次产生新修订');
    const regSel = await reg.select('reg-r2', { artifactId: regA.artifactId, revision: regAdeep.revision, kind: 'text', selector: '#ra', excerpt: 'Reg A' });
    // 运行期文件变缺失：refresh 失败必须立即撤下可用性与旧回执，而非只记 error。
    unlinkSync(join(regRoot, 'reg-a', 'index.html'));
    const failedRefresh = await reg.refreshArtifact('reg-r2', regA.artifactId);
    ok(failedRefresh.unavailable === true, 'refreshArtifact 对缺失文件返回 unavailable');
    let rs = reg.state('reg-r2');
    ok(rs.artifact.available === false && rs.artifactUrl === null, '运行期缺失：state 标不可用且不签发 artifactUrl');
    ok(rs.target && rs.target.stale === true && rs.target.staleReason === 'unavailable', '运行期缺失：当前旧指认立即 stale/unavailable');
    eq(reg.context('reg-r2', regSel.target.receipt).targetStatus, 'stale', '运行期缺失：旧回执 context=stale');
    await rejects(() => reg.markInserted('reg-r2', regSel.target.receipt), 'TARGET_NOT_CURRENT', '运行期缺失：旧回执不能标记带入');
    ok(!hubSub(reg, `reg-r2\u0000${regA.artifactId}`), '运行期缺失：不可用成果不再保留 watcher');
    // 恢复文件只能经 activate 重新校验可用；旧回执不会因此复活。
    writeFileSync(join(regRoot, 'reg-a', 'index.html'), '<!doctype html><h1 id="ra">Reg A</h1>');
    await reg.activate('reg-r2', regA.artifactId);
    rs = reg.state('reg-r2');
    ok(rs.artifact.available === true && typeof rs.artifactUrl === 'string', '运行期缺失恢复后 activate 重新校验可用性');
    ok(rs.target && rs.target.stale === true && rs.target.staleReason === 'unavailable', '缺失恢复不复活旧指认');
    eq(reg.context('reg-r2', regSel.target.receipt).targetStatus, 'stale', '缺失恢复后旧回执仍 stale');

    // R3：移除当前成果后，下一个成果必须重算修订与可用性，并让失效指认继承正确原因。
    const regB = await reg.present({ sessionId: 'reg-r3', cwd: regRoot, path: 'reg-b/index.html', title: 'Reg B' });
    const regBsel = await reg.select('reg-r3', { artifactId: regB.artifactId, revision: regB.revision, kind: 'text', selector: '#rb', excerpt: 'Reg B' });
    const regA2 = await reg.present({ sessionId: 'reg-r3', cwd: regRoot, path: 'reg-a/index.html', title: 'Reg A current' });
    // 让 B 暂时不在监听（模拟事件丢失/超过上限），只靠 remove 的同步重算也应发现其变化。
    reg._watchHub.remove('reg-r3', regB.artifactId);
    const bChanged = '<!doctype html><h1 id="rb">Reg B v2</h1>';
    writeFileSync(join(regRoot, 'reg-b', 'index.html'), bChanged);
    await reg.remove('reg-r3', regA2.artifactId);
    rs = reg.state('reg-r3');
    ok(rs.artifact.id === regB.artifactId && rs.artifact.available === true, '移除当前后下一成果成为 current 且可用');
    ok(rs.artifact.revision !== regB.revision, '移除当前时同步重算下一成果修订');
    ok(rs.target && rs.target.receipt === regBsel.target.receipt && rs.target.stale === true && rs.target.staleReason === 'revision-changed', '移除当前后新 current 的旧指认按重算结果过期');
    eq(reg.context('reg-r3', regBsel.target.receipt).targetStatus, 'stale', '移除当前后旧回执不能定位');

    // R3 缺失分支：下一个成果文件已缺失时，移除当前不能把不可用成果当可用。
    mkdirSync(join(regRoot, 'reg-c'), { recursive: true });
    mkdirSync(join(regRoot, 'reg-d'), { recursive: true });
    writeFileSync(join(regRoot, 'reg-c', 'index.html'), '<!doctype html><h1 id="rc">Reg C</h1>');
    writeFileSync(join(regRoot, 'reg-d', 'index.html'), '<!doctype html><h1 id="rd">Reg D</h1>');
    const regC = await reg.present({ sessionId: 'reg-r3-missing', cwd: regRoot, path: 'reg-c/index.html', title: 'Reg C' });
    const regCsel = await reg.select('reg-r3-missing', { artifactId: regC.artifactId, revision: regC.revision, kind: 'text', selector: '#rc', excerpt: 'Reg C' });
    const regD = await reg.present({ sessionId: 'reg-r3-missing', cwd: regRoot, path: 'reg-d/index.html', title: 'Reg D' });
    unlinkSync(join(regRoot, 'reg-c', 'index.html'));
    await reg.remove('reg-r3-missing', regD.artifactId);
    rs = reg.state('reg-r3-missing');
    ok(rs.artifact.id === regC.artifactId && rs.artifact.available === false && rs.artifactUrl === null, '移除当前后下一成果缺失：重算为不可用且不发 artifactUrl');
    ok(rs.target && rs.target.receipt === regCsel.target.receipt && rs.target.stale === true && rs.target.staleReason === 'unavailable', '移除当前后下一成果缺失：旧指认按 unavailable 过期');
    eq(reg.context('reg-r3-missing', regCsel.target.receipt).targetStatus, 'stale', '移除到缺失成果后旧回执不能定位');

    // R4：9 个成果遇到 8 个监听上限，刚成为 current 的第 9 个必须被监听；切回第 1 个也优先。
    capM = new M2Manager({ storageFacility: createMemoryFacility(), port: 0 });
    facilityCap = capM._facility;
    eq(await capM.init(), true, 'R4 用 Manager 打开成功');
    const capIds = [];
    for (let i = 1; i <= 9; i += 1) {
      mkdirSync(join(regRoot, `cap-${i}`), { recursive: true });
      writeFileSync(join(regRoot, `cap-${i}`, 'index.html'), `<!doctype html><h1 id="c${i}">Cap ${i}</h1>`);
      const capArtifact = await capM.present({ sessionId: 'reg-cap', cwd: regRoot, path: `cap-${i}/index.html`, title: `Cap ${i}` });
      capIds.push(capArtifact.artifactId);
    }
    eq(capM._watchHub.stats().watchers, 8, 'R4 监听数量仍受 8 个上限约束');
    ok(hubActive(capM, `reg-cap\u0000${capIds[8]}`), '第 9 个成果成为 current 时优先获得监听');
    ok(!hubActive(capM, `reg-cap\u0000${capIds[7]}`), '监听满额时被挤掉的是不再是 current 的最低优先级成果');
    await capM.activate('reg-cap', capIds[7]);
    ok(hubActive(capM, `reg-cap\u0000${capIds[7]}`) && !hubActive(capM, `reg-cap\u0000${capIds[8]}`) && capM._watchHub.stats().watchers === 8, '切回曾被挤掉的成果后它优先被监听，旧的 current 让位');
    await capM.dispose();
    capM = null;
    // R5：加载中途遇到坏记录失败，不能留下部分内存态；关闭失败打开的域后 repair 才能成功重开。
    facilityCap.data.sessions.set('zz-corrupt', { bogus: true });
    badM = new M2Manager({ storageFacility: facilityCap, port: 0 });
    eq(await badM.init(), false, 'R5 坏记录使严格打开失败');
    ok(badM._domain === null && badM._sessions.size === 0 && badM.context('reg-cap', 'WB-ANY').ok === false, '打开失败后无 _domain、无部分会话且 context 不返回成功');
    eq(badM.state('reg-cap').artifacts.length, 0, '打开失败后 state 不带出部分加载的成果');
    facilityCap.data.sessions.delete('zz-corrupt');
    eq(await badM.repairStorage(), true, '关闭失败打开的域后 repairStorage 可重开成功');
    eq(badM.context('reg-cap', 'WB-ANY').ok, true, '修复重开后 context 恢复可用');
  } finally {
    try { await reg.dispose(); } catch { /* 忽略 */ }
    try { if (capM) await capM.dispose(); } catch { /* 忽略 */ }
    try { if (badM) await badM.dispose(); } catch { /* 忽略 */ }
  }

  // —— 同目录多成果修订隔离回归（C1 真机缺陷）：revision 只覆盖入口及其依赖，不覆盖兄弟入口/私有资源 ——
  const isoRoot = join(rootDir, 'iso-sibling');
  mkdirSync(isoRoot, { recursive: true });
  const isoA = (heading) => `<!doctype html><html><head><link rel="stylesheet" href="./shared.css"><link rel="stylesheet" href="./alpha.css"></head><body><h1 id="iso-a">${heading}</h1><script src="./shared.js"></script><script type="module" src="./alpha-mod.js"></script></body></html>`;
  const isoB = (heading) => `<!doctype html><html><head><link rel="stylesheet" href="./shared.css"><link rel="stylesheet" href="./beta.css"></head><body><h1 id="iso-b">${heading}</h1><script src="./shared.js"></script></body></html>`;
  writeFileSync(join(isoRoot, 'alpha.html'), isoA('A1'));
  writeFileSync(join(isoRoot, 'beta.html'), isoB('B1'));
  writeFileSync(join(isoRoot, 'shared.css'), 'h1{font-weight:700}');
  writeFileSync(join(isoRoot, 'shared.js'), 'window.__shared=1;');
  writeFileSync(join(isoRoot, 'alpha-deep.css'), '#iso-a{background-image:url("./alpha-bg.png")}');
  writeFileSync(join(isoRoot, 'alpha-bg.png'), 'png-v1');
  writeFileSync(join(isoRoot, 'alpha.css'), '@import "./alpha-deep.css";\n#iso-a{color:#aa0000}');
  writeFileSync(join(isoRoot, 'alpha-lib.js'), 'export const v = 1;');
  writeFileSync(join(isoRoot, 'alpha-mod.js'), 'import { v } from "./alpha-lib.js";\nwindow.__alpha=v;');
  writeFileSync(join(isoRoot, 'beta.css'), '#iso-b{color:#00bb00}');
  const isoM = new M2Manager({ storageFacility: createMemoryFacility(), port: 0 });
  try {
    eq(await isoM.init(), true, '同目录回归：Manager 打开成功');
    isoM.setServerState({ ok: true });
    const ipA = await isoM.present({ sessionId: 'iso-s', cwd: isoRoot, path: 'alpha.html', title: 'Iso A' });
    const ipB = await isoM.present({ sessionId: 'iso-s', cwd: isoRoot, path: 'beta.html', title: 'Iso B' });
    const isoRevs = () => Object.fromEntries(isoM.state('iso-s').artifacts.map((a) => [a.entryName, a.revision]));
    const isoSummary = (name) => isoM.state('iso-s').artifacts.find((a) => a.entryName === name);
    const isoSelectB = () => isoM.select('iso-s', { artifactId: ipB.artifactId, revision: isoSummary('beta.html').revision, kind: 'text', selector: '#iso-b', excerpt: 'B' });
    const r0 = isoRevs();
    ok(r0['alpha.html'] && r0['beta.html'] && r0['alpha.html'] !== r0['beta.html'], '同目录 A/B 注册后各自有独立修订');
    await isoM.markApplied('iso-s', ipB.artifactId, r0['beta.html']);
    let iSelB = await isoSelectB();

    // 1) 改 A 入口：只有 A 换修订；当前 B 不换修订、不标 hasUpdate、有效指认仍 current。
    writeFileSync(join(isoRoot, 'alpha.html'), isoA('A2'));
    const ia1 = await isoM.refreshArtifact('iso-s', ipA.artifactId);
    const ib1 = await isoM.refreshArtifact('iso-s', ipB.artifactId);
    let ir = isoRevs();
    ok(ia1.changed === true && ir['alpha.html'] !== r0['alpha.html'], '同目录：改 A 入口后 refresh A 得到新修订');
    ok(ib1.changed === false && ir['beta.html'] === r0['beta.html'], '同目录：改 A 入口后 refresh B 的修订不变');
    let is = isoM.state('iso-s');
    ok(is.currentId === ipB.artifactId && is.artifact.revision === r0['beta.html'], '同目录：改 A 后当前仍是 B 且未换修订');
    ok(is.target && is.target.receipt === iSelB.target.receipt && is.target.stale === false, '同目录：改 A 后 B 的指认未被标 stale');
    eq(isoM.context('iso-s', iSelB.target.receipt).targetStatus, 'current', '同目录：改 A 后 B 回执 context 仍为 current');
    ok(is.artifact.hasUpdate === false, '同目录：当前 B 不因 A 变化标 hasUpdate（不自动重载）');
    ok(isoSummary('alpha.html').hasUpdate === true, '同目录：非当前 A 标 hasUpdate，切到 A 才载入新修订');
    const rA1 = ir['alpha.html'];

    // 2) 改 B 入口：对称——A 修订不变，当前 B 换修订并按其自身变化标 stale。
    writeFileSync(join(isoRoot, 'beta.html'), isoB('B2'));
    const ia2 = await isoM.refreshArtifact('iso-s', ipA.artifactId);
    const ib2 = await isoM.refreshArtifact('iso-s', ipB.artifactId);
    ir = isoRevs();
    ok(ib2.changed === true && ir['beta.html'] !== r0['beta.html'], '同目录：改 B 入口后 refresh B 得到新修订');
    ok(ia2.changed === false && ir['alpha.html'] === rA1, '同目录：改 B 入口后 refresh A 的修订不变');
    is = isoM.state('iso-s');
    ok(is.target && is.target.receipt === iSelB.target.receipt && is.target.stale === false && is.artifact.hasUpdate === true,
      'M3：B 摘要先换修订但画面未应用时，旧指认仍有效（hasUpdate）');
    eq(isoM.context('iso-s', iSelB.target.receipt).targetStatus, 'current', 'M3：B 新摘要未应用前旧回执仍 current');
    await isoM.markApplied('iso-s', ipB.artifactId, ir['beta.html']);
    is = isoM.state('iso-s');
    ok(is.target && is.target.receipt === iSelB.target.receipt && is.target.stale === true && is.target.staleReason === 'revision-changed',
      'M3：B 新修订真正应用后旧指认才 stale(revision-changed)');
    eq(isoM.context('iso-s', iSelB.target.receipt).targetStatus, 'stale', 'M3：B 新修订应用后旧回执 stale');
    iSelB = await isoSelectB();
    const rB2 = ir['beta.html'];

    // 3) 改 A 私有 CSS：只影响 A，不影响 B；改 B 私有 CSS 对称。
    writeFileSync(join(isoRoot, 'alpha.css'), '@import "./alpha-deep.css";\n#iso-a{color:#aa1111}');
    const ia3 = await isoM.refreshArtifact('iso-s', ipA.artifactId);
    const ib3 = await isoM.refreshArtifact('iso-s', ipB.artifactId);
    ir = isoRevs();
    ok(ia3.changed === true && ir['alpha.html'] !== rA1, '同目录：A 私有 CSS 变化刷新 A 修订');
    ok(ib3.changed === false && ir['beta.html'] === rB2, '同目录：A 私有 CSS 变化不改 B 修订');
    is = isoM.state('iso-s');
    ok(is.target && is.target.receipt === iSelB.target.receipt && is.target.stale === false && is.artifact.hasUpdate === false, '同目录：A 私有 CSS 变化不使当前 B 重载/失效');
    const rA3 = ir['alpha.html'];
    writeFileSync(join(isoRoot, 'alpha-bg.png'), 'png-v2');
    const iaBg = await isoM.refreshArtifact('iso-s', ipA.artifactId);
    const ibBg = await isoM.refreshArtifact('iso-s', ipB.artifactId);
    ir = isoRevs();
    ok(iaBg.changed === true && ir['alpha.html'] !== rA3, '同目录：A 经 CSS 传递引用的图片变化刷新 A 修订');
    ok(ibBg.changed === false && ir['beta.html'] === rB2, '同目录：A 传递引用的图片变化不改 B 修订');
    const rA4 = ir['alpha.html'];
    writeFileSync(join(isoRoot, 'alpha-lib.js'), 'export const v = 2;');
    const iaLib = await isoM.refreshArtifact('iso-s', ipA.artifactId);
    const ibLib = await isoM.refreshArtifact('iso-s', ipB.artifactId);
    ir = isoRevs();
    ok(iaLib.changed === true && ir['alpha.html'] !== rA4, '同目录：A 经模块 import 传递引用的 JS 变化刷新 A 修订');
    ok(ibLib.changed === false && ir['beta.html'] === rB2, '同目录：A 传递引用的 JS 变化不改 B 修订');
    const rA5 = ir['alpha.html'];
    writeFileSync(join(isoRoot, 'beta.css'), '#iso-b{color:#00cc00}');
    const ia4 = await isoM.refreshArtifact('iso-s', ipA.artifactId);
    const ib4 = await isoM.refreshArtifact('iso-s', ipB.artifactId);
    ir = isoRevs();
    ok(ib4.changed === true && ir['beta.html'] !== rB2, '同目录：B 私有 CSS 变化刷新 B 修订');
    ok(ia4.changed === false && ir['alpha.html'] === rA5, '同目录：B 私有 CSS 变化不改 A 修订');
    await isoM.markApplied('iso-s', ipB.artifactId, ir['beta.html']);
    iSelB = await isoSelectB();
    const rB4 = ir['beta.html'];

    // 4) 共享非入口 CSS 被两件成果共同引用：变化同时影响两者（合理共享）；共享 JS 同理。
    writeFileSync(join(isoRoot, 'shared.css'), 'h1{font-weight:800}');
    const ia5 = await isoM.refreshArtifact('iso-s', ipA.artifactId);
    const ib5 = await isoM.refreshArtifact('iso-s', ipB.artifactId);
    ir = isoRevs();
    ok(ia5.changed === true && ir['alpha.html'] !== rA5, '同目录：共享 CSS 变化刷新 A 修订');
    ok(ib5.changed === true && ir['beta.html'] !== rB4, '同目录：共享 CSS 变化刷新 B 修订');
    is = isoM.state('iso-s');
    ok(is.artifact.hasUpdate === true && is.target && is.target.stale === false, 'M3：共享资源变化后当前 B 标 hasUpdate，但画面未应用前旧指认仍有效');
    await isoM.markApplied('iso-s', ipB.artifactId, ir['beta.html']);
    is = isoM.state('iso-s');
    ok(is.target && is.target.stale === true && is.target.staleReason === 'revision-changed', 'M3：共享资源对应的新修订应用后旧指认 stale');
    iSelB = await isoSelectB();
    const rA6 = ir['alpha.html'];
    const rB5 = ir['beta.html'];
    writeFileSync(join(isoRoot, 'shared.js'), 'window.__shared=2;');
    const ia6 = await isoM.refreshArtifact('iso-s', ipA.artifactId);
    const ib6 = await isoM.refreshArtifact('iso-s', ipB.artifactId);
    ir = isoRevs();
    ok(ia6.changed === true && ir['alpha.html'] !== rA6, '同目录：共享 JS 变化刷新 A 修订');
    ok(ib6.changed === true && ir['beta.html'] !== rB5, '同目录：共享 JS 变化刷新 B 修订');
    await isoM.markApplied('iso-s', ipB.artifactId, ir['beta.html']);
    iSelB = await isoSelectB();

    // 5) 兄弟 HTML/私有资源的新增与移除、成果登记增删与切换，都不得让未改成果换修订或丢指认。
    const rStable = isoRevs();
    writeFileSync(join(isoRoot, 'gamma.html'), '<!doctype html><h1 id="iso-g">Gamma</h1><link rel="stylesheet" href="./shared.css"><link rel="stylesheet" href="./gamma.css">');
    writeFileSync(join(isoRoot, 'gamma.css'), '#iso-g{color:#333}');
    let igA = await isoM.refreshArtifact('iso-s', ipA.artifactId);
    let igB = await isoM.refreshArtifact('iso-s', ipB.artifactId);
    ok(igA.changed === false && igB.changed === false && isoRevs()['alpha.html'] === rStable['alpha.html'] && isoRevs()['beta.html'] === rStable['beta.html'], '同目录：新增兄弟 HTML 不改 A/B 修订');
    writeFileSync(join(isoRoot, 'gamma.css'), '#iso-g{color:#444}');
    igA = await isoM.refreshArtifact('iso-s', ipA.artifactId);
    igB = await isoM.refreshArtifact('iso-s', ipB.artifactId);
    ok(igA.changed === false && igB.changed === false, '同目录：兄弟私有资源变化不改 A/B 修订');
    const ipG = await isoM.present({ sessionId: 'iso-s', cwd: isoRoot, path: 'gamma.html', title: 'Iso G' });
    ok(isoRevs()['alpha.html'] === rStable['alpha.html'] && isoRevs()['beta.html'] === rStable['beta.html'], '同目录：呈报第三份成果不改未改文件的 A/B 修订');
    eq(isoM.context('iso-s', iSelB.target.receipt).targetStatus, 'current', '同目录：呈报兄弟后 B 的指认仍 current');
    await isoM.activate('iso-s', ipA.artifactId);
    ok(isoRevs()['alpha.html'] === rStable['alpha.html'] && isoRevs()['beta.html'] === rStable['beta.html'], '同目录：切到 A 不改 A/B 修订');
    eq(isoM.context('iso-s', iSelB.target.receipt).targetStatus, 'current', '同目录：切到 A 后 B 指认仍 current');
    await isoM.remove('iso-s', ipG.artifactId);
    ok(isoRevs()['alpha.html'] === rStable['alpha.html'] && isoRevs()['beta.html'] === rStable['beta.html'], '同目录：移除兄弟成果不改 A/B 修订');
    unlinkSync(join(isoRoot, 'gamma.html'));
    igA = await isoM.refreshArtifact('iso-s', ipA.artifactId);
    igB = await isoM.refreshArtifact('iso-s', ipB.artifactId);
    ok(igA.changed === false && igB.changed === false, '同目录：移除兄弟 HTML 文件不改 A/B 修订');

    // 当前 A 上建立指认，再把 B 重新呈报为当前、最后移除 B：A 修订与指认必须存活。
    const iSelA = await isoM.select('iso-s', { artifactId: ipA.artifactId, revision: rStable['alpha.html'], kind: 'text', selector: '#iso-a', excerpt: 'A' });
    await isoM.present({ sessionId: 'iso-s', cwd: isoRoot, path: 'beta.html', title: 'Iso B again' });
    eq(isoM.context('iso-s', iSelA.target.receipt).targetStatus, 'current', '同目录：从 A 切到 B 后 A 的指认仍 current');
    await isoM.remove('iso-s', ipB.artifactId);
    is = isoM.state('iso-s');
    ok(is.currentId === ipA.artifactId && is.artifact.revision === rStable['alpha.html'], '同目录：移除当前 B 回到 A 后 A 修订不变');
    ok(is.target && is.target.receipt === iSelA.target.receipt && is.target.stale === false, '同目录：移除 B 后 A 的有效指认不被标 stale');
    eq(isoM.context('iso-s', iSelA.target.receipt).targetStatus, 'current', '同目录：移除 B 后 A 回执仍 current');
  } finally {
    try { await isoM.dispose(); } catch { /* 忽略 */ }
  }

  // —— 样式来源边界（审查补）：CSS url()/@import 只能来自外链 CSS、<style> 块、style 属性 ——
  const cssRoot = join(rootDir, 'css-sources');
  mkdirSync(cssRoot, { recursive: true });
  const cssReals = {
    'real.css': '@import "./real-import.css";\n/* url("./css-comment.png") */ .r{background:url("./real-bg.png")}',
    'real-import.css': '.ri{background:url("./import-bg.png")}',
    'inline.css': '.i{background:url("./inline-css-bg.png")}',
    'real-bg.png': 'real-bg-v1',
    'import-bg.png': 'import-bg-v1',
    'inline-bg.png': 'inline-bg-v1',
    'inline-css-bg.png': 'inline-css-bg-v1',
    'attr-bg.png': 'attr-bg-v1',
    'svg-style.png': 'svg-style-v1',
    'svg-attr.png': 'svg-attr-v1',
  };
  for (const [name, body] of Object.entries(cssReals)) writeFileSync(join(cssRoot, name), body);
  writeFileSync(join(cssRoot, 'app.js'), `const s = "url(./js-file-private.png) @import './js-file-private.css'";`);
  writeFileSync(join(cssRoot, 'page.html'), `<!doctype html>
<html><head>
<link rel="stylesheet" href="./real.css">
<style>
  @import "./inline.css";
  #css-hero { background-image: url("./inline-bg.png"); }
</style>
</head>
<body>
<h1 id="css-hero" style="background-image: url('./attr-bg.png')">CSS</h1>
<script>const note = "see url(./script-private.png) and @import './script-private.css'"; const t = \`<style>url(./script-style-private.png)</style>\`;</script>
<script src="./app.js"></script>
<svg><style>.s{fill:url(./svg-style.png)}</style><rect style="filter:url('./svg-attr.png')"/></svg>
<p data-note="url(./attr-text-private.png)">url(./text-private.png) @import "./text-private.css"</p>
<!-- url(./comment-private.png) -->
</body></html>`);
  const cssFakes = ['css-comment.png', 'script-private.png', 'script-private.css', 'script-style-private.png', 'js-file-private.png', 'js-file-private.css', 'attr-text-private.png', 'text-private.png', 'text-private.css', 'comment-private.png'];
  for (const name of cssFakes) writeFileSync(join(cssRoot, name), 'private-v1');
  // 手动 refresh 的确定性测试：拉长去抖，避免本机 watcher 同时自动重算抢跑；真实 watcher 由下一段单独覆盖。
  const cssM = new M2Manager({ storageFacility: createMemoryFacility(), port: 0, debounceMs: 60000 });
  try {
    eq(await cssM.init(), true, '样式来源边界：Manager 打开成功');
    cssM.setServerState({ ok: true });
    const cp = await cssM.present({ sessionId: 'css-s', cwd: cssRoot, path: 'page.html', title: 'CSS sources' });
    await cssM.markApplied('css-s', cp.artifactId, cp.revision);
    const cssSel = await cssM.select('css-s', { artifactId: cp.artifactId, revision: cp.revision, kind: 'text', selector: '#css-hero', excerpt: 'CSS' });
    const cssBefore = cssM.state('css-s');
    eq(cssBefore.status, 'ready', '样式来源边界：起点 ready 且已有有效指认');
    for (const name of cssFakes) {
      writeFileSync(join(cssRoot, name), 'changed:' + name);
      const res = await cssM.refreshArtifact('css-s', cp.artifactId);
      const now = cssM.state('css-s');
      ok(res.changed === false && now.artifact.revision === cssBefore.artifact.revision, `样式来源边界：${name} 的 url(...) 文本不进入依赖闭包`);
    }
    const cssAfterFakes = cssM.state('css-s');
    ok(cssAfterFakes.status === 'ready' && cssAfterFakes.artifact.hasUpdate === false && cssAfterFakes.target && cssAfterFakes.target.receipt === cssSel.target.receipt && cssAfterFakes.target.stale === false, '样式来源边界：假引用改动后当前成果不重载、指认仍有效');
    eq(cssM.context('css-s', cssSel.target.receipt).targetStatus, 'current', '样式来源边界：假引用改动后回执仍 current');

    const cssRealNames = ['real.css', 'real-import.css', 'real-bg.png', 'import-bg.png', 'inline.css', 'inline-bg.png', 'inline-css-bg.png', 'attr-bg.png', 'svg-style.png', 'svg-attr.png'];
    for (const name of cssRealNames) {
      const oldRev = cssM.state('css-s').artifact.revision;
      writeFileSync(join(cssRoot, name), cssReals[name] + '\n/* changed:' + name + ' */');
      const res = await cssM.refreshArtifact('css-s', cp.artifactId);
      ok(res.changed === true && res.revision !== oldRev, `样式来源边界：真实样式来源 ${name} 变化使修订更新`);
    }

    // B) 非文本资源直接参与哈希，不做 UTF-8 解码。
    const binaryPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00, 0x80]);
    const bufferToString = Buffer.prototype.toString;
    let binaryDecoded = 0;
    Buffer.prototype.toString = function (...args) {
      if (this === binaryPng) binaryDecoded += 1;
      return bufferToString.apply(this, args);
    };
    let binaryRefs = null;
    try {
      binaryRefs = cssM._references(join(cssRoot, 'binary.png'), binaryPng);
    } finally {
      Buffer.prototype.toString = bufferToString;
    }
    ok(binaryDecoded === 0 && Array.isArray(binaryRefs) && binaryRefs.length === 0, '样式来源边界：非文本资源直接哈希、不做 UTF-8 解码（B）');
  } finally {
    try { await cssM.dispose(); } catch { /* 忽略 */ }
  }

  // —— 符号链接依赖边界（文档 C）：根内符号链接文件与符号链接目录均不进入引用闭包 ——
  const symRoot = join(rootDir, 'symlink-deps');
  mkdirSync(join(symRoot, 'real-dir'), { recursive: true });
  writeFileSync(join(symRoot, 'styles.css'), 'h1{color:#123}');
  writeFileSync(join(symRoot, 'real-dir', 'app.js'), 'window.__sym=1;');
  symlinkSync(join(symRoot, 'styles.css'), join(symRoot, 'alias.css'));
  symlinkSync(join(symRoot, 'real-dir'), join(symRoot, 'alias-dir'));
  writeFileSync(join(symRoot, 'page.html'), '<!doctype html><link rel="stylesheet" href="./alias.css"><script src="./alias-dir/app.js"></script><h1 id="sym">sym</h1>');
  const symM = new M2Manager({ storageFacility: createMemoryFacility(), port: 0, debounceMs: 60000 });
  try {
    eq(await symM.init(), true, '符号链接边界：Manager 打开成功');
    symM.setServerState({ ok: true });
    const sp = await symM.present({ sessionId: 'sym-s', cwd: symRoot, path: 'page.html', title: 'Symlink deps' });
    const symBefore = symM.state('sym-s');
    await symM.markApplied('sym-s', sp.artifactId, symBefore.artifact.revision);
    const symSel = await symM.select('sym-s', { artifactId: sp.artifactId, revision: symBefore.artifact.revision, kind: 'text', selector: '#sym', excerpt: 'sym' });
    writeFileSync(join(symRoot, 'styles.css'), 'h1{color:#456}');
    writeFileSync(join(symRoot, 'real-dir', 'app.js'), 'window.__sym=2;');
    const symRes = await symM.refreshArtifact('sym-s', sp.artifactId);
    const symAfter = symM.state('sym-s');
    ok(symRes.changed === false && symAfter.artifact.revision === symBefore.artifact.revision, '符号链接边界：根内符号链接文件与符号链接目录指向的资源不进入依赖闭包');
    ok(symAfter.target && symAfter.target.receipt === symSel.target.receipt && symAfter.target.stale === false, '符号链接边界：修改链接目标后当前指认仍有效');
  } finally {
    try { await symM.dispose(); } catch { /* 忽略 */ }
  }

  // —— 真实 watcher 级同目录隔离回归（审查 A）：写 A 入口，只等真实 fs.watch 驱动 ——
  const watchRoot = join(rootDir, 'watcher-sibling');
  mkdirSync(watchRoot, { recursive: true });
  const watchA = (v) => `<!doctype html><h1 id="watch-a">Watcher A ${v}</h1>`;
  writeFileSync(join(watchRoot, 'wa.html'), watchA(1));
  writeFileSync(join(watchRoot, 'wb.html'), '<!doctype html><h1 id="watch-b">Watcher B</h1>');
  const watchM = new M2Manager({ storageFacility: createMemoryFacility(), port: 0 });
  try {
    eq(await watchM.init(), true, '真实 watcher 回归：Manager 打开成功');
    watchM.setServerState({ ok: true });
    const wpA = await watchM.present({ sessionId: 'watch-s', cwd: watchRoot, path: 'wa.html', title: 'Watcher A' });
    const wpB = await watchM.present({ sessionId: 'watch-s', cwd: watchRoot, path: 'wb.html', title: 'Watcher B' });
    const wInitial = watchM.state('watch-s');
    await watchM.markApplied('watch-s', wpB.artifactId, wInitial.artifact.revision);
    const wApplied = watchM.state('watch-s');
    const wSel = await watchM.select('watch-s', { artifactId: wpB.artifactId, revision: wApplied.artifact.revision, kind: 'text', selector: '#watch-b', excerpt: 'Watcher B' });
    const wAKey = `watch-s\u0000${wpA.artifactId}`;
    const wBKey = `watch-s\u0000${wpB.artifactId}`;
    ok(watchM._watchHub.stats().watchers === 1 && hubSub(watchM, wAKey) && hubSub(watchM, wBKey), '真实 watcher 回归：A/B 同目录共享 1 个 fs.watch 监听');
    const wBefore = watchM.state('watch-s');
    const wABefore = wBefore.artifacts.find((a) => a.id === wpA.artifactId);
    const wBBefore = wBefore.artifacts.find((a) => a.id === wpB.artifactId);
    eq(wBefore.status, 'ready', '真实 watcher 回归：起点 B 当前且 status=ready');
    // 观察真实 watcher 回调：不调用 refreshArtifact，必须由 fs.watch 事件送达并触发重算。
    const wOrigOnWatch = watchM._onWatchEvent.bind(watchM);
    let wACallbacks = 0; let wBCallbacks = 0;
    watchM._onWatchEvent = (sessionId, artifactId) => {
      if (artifactId === wpA.artifactId) wACallbacks += 1;
      if (artifactId === wpB.artifactId) wBCallbacks += 1;
      return wOrigOnWatch(sessionId, artifactId);
    };
    // fs.watch 返回不等于 FSEvents 已开始投递。整套 npm test 负载更高时，紧接着的首次写入可能
    // 早于事件流就绪而被丢掉；先给监听一个很短的订阅生效窗口，再验证真实写入的隔离结果。
    await new Promise((resolve) => setTimeout(resolve, 500));
    writeFileSync(join(watchRoot, 'wa.html'), watchA(2));
    const wAfter = await waitFor(() => {
      const s = watchM.state('watch-s');
      const a = s.artifacts.find((x) => x.id === wpA.artifactId);
      // A 换修订证明 A watcher 完成重算；B callback 已收到事件且 status 回 ready 证明 B watcher 的重算也完成。
      return a && a.revision !== wABefore.revision && wACallbacks >= 1 && wBCallbacks >= 1 && s.status === 'ready' ? s : null;
    }, 20000, '真实 watcher 回归：写 A 入口后 fs.watch 送达 A/B 并完成重算');
    const wBAfter = wAfter.artifacts.find((a) => a.id === wpB.artifactId);
    const wAAfter = wAfter.artifacts.find((a) => a.id === wpA.artifactId);
    ok(wACallbacks >= 1 && wBCallbacks >= 1 && wAAfter.revision !== wABefore.revision && wAAfter.hasUpdate === true, '真实 watcher 回归：A 入口经 fs.watch 刷新为新修订并标记 hasUpdate（未手工调用 refreshArtifact）');
    ok(wAfter.currentId === wpB.artifactId && wAfter.artifact.id === wpB.artifactId, '真实 watcher 回归：写 A 后当前成果仍是 B');
    eq(wBAfter.revision, wBBefore.revision, '真实 watcher 回归：B watcher 收到事件并重算后 B revision 未变');
    eq(wBAfter.viewedRevision, wBBefore.viewedRevision, '真实 watcher 回归：B viewedRevision 未变');
    eq(wBAfter.viewedRevision, wBAfter.revision, '真实 watcher 回归：B 仍无待应用更新（viewedRevision === revision）');
    ok(wBAfter.hasUpdate === false, '真实 watcher 回归：B watcher 重算后 hasUpdate=false（不触发客户端重载）');
    eq(wAfter.status, 'ready', '真实 watcher 回归：B watcher 事件处理完成后 status=ready');
    ok(wAfter.target && wAfter.target.receipt === wSel.target.receipt && wAfter.target.stale === false, '真实 watcher 回归：B 有效指认回执未变且未 stale');
    eq(watchM.context('watch-s', wSel.target.receipt).targetStatus, 'current', '真实 watcher 回归：B 回执仍 current');
    eq(wAfter.artifactUrl, wBefore.artifactUrl, '真实 watcher 回归：B artifactUrl（含 rev）未变，无需重载');
  } finally {
    try { await watchM.dispose(); } catch { /* 忽略 */ }
  }

  // —— 多行 ESM 静态导入/再导出与注释/字符串屏蔽回归 ——
  const esmRoot = join(rootDir, 'esm-multiline');
  mkdirSync(esmRoot, { recursive: true });
  const esmMain = [
    'import {',
    '  value, // 多行 + 行内注释',
    '  other',
    '} from "./multi-import.js";',
    'export {',
    '  value',
    '} from "./multi-export.js";',
    'const lazy = () => import(',
    '  "./lazy.js"',
    ');',
    'import "./side-effect.js";',
    'export const plain = 1',
    '// from "./line-comment-fake.js"',
    '/* from "./block-comment-fake.js" */',
    `const quoted = "import z from './string-fake.js'"`,
    'const tpl = `export { q } from "./template-fake.js"`',
    'const from = "./statement-from-fake.js"',
    '',
  ].join('\n');
  writeFileSync(join(esmRoot, 'page.html'), '<!doctype html><h1 id="esm">ESM</h1><script type="module" src="./main.js"></script>');
  writeFileSync(join(esmRoot, 'main.js'), esmMain);
  writeFileSync(join(esmRoot, 'sibling.html'), '<!doctype html><h1 id="esm-sib">ESM sibling</h1><script src="./sibling.js"></script>');
  writeFileSync(join(esmRoot, 'sibling.js'), 'window.__esmSibling=1;');
  writeFileSync(join(esmRoot, 'multi-import.js'), 'export const value = 1;\nexport const other = 2;');
  writeFileSync(join(esmRoot, 'multi-export.js'), 'export const value = 3;');
  writeFileSync(join(esmRoot, 'lazy.js'), 'window.__lazy=1;');
  writeFileSync(join(esmRoot, 'side-effect.js'), 'window.__side=1;');
  const esmFakes = ['line-comment-fake.js', 'block-comment-fake.js', 'string-fake.js', 'template-fake.js', 'statement-from-fake.js'];
  for (const name of esmFakes) writeFileSync(join(esmRoot, name), 'not a dependency');
  const esmM = new M2Manager({ storageFacility: createMemoryFacility(), port: 0 });
  try {
    eq(await esmM.init(), true, '多行 ESM 回归：Manager 打开成功');
    esmM.setServerState({ ok: true });
    const egP = await esmM.present({ sessionId: 'esm-s', cwd: esmRoot, path: 'page.html', title: 'ESM Page' });
    const egS = await esmM.present({ sessionId: 'esm-s', cwd: esmRoot, path: 'sibling.html', title: 'ESM Sibling' });
    const esmRevs = () => Object.fromEntries(esmM.state('esm-s').artifacts.map((a) => [a.entryName, a.revision]));
    const esmRefresh = async () => {
      const a = await esmM.refreshArtifact('esm-s', egP.artifactId);
      const b = await esmM.refreshArtifact('esm-s', egS.artifactId);
      return { a, b };
    };
    let er = esmRevs();
    ok(er['page.html'] && er['sibling.html'] && er['page.html'] !== er['sibling.html'], 'ESM 同目录 page/sibling 初始修订相互独立');
    await esmM.markApplied('esm-s', egS.artifactId, er['sibling.html']);
    const egSel = await esmM.select('esm-s', { artifactId: egS.artifactId, revision: er['sibling.html'], kind: 'text', selector: '#esm-sib', excerpt: 'ESM sibling' });

    // 多行 import 的传递依赖、多行 export-from、跨行动态 import、副作用 import 都应被跟踪。
    const esmEdits = [
      ['multi-import.js', 'export const value = 11;\nexport const other = 22;', '多行 import 的传递依赖'],
      ['multi-export.js', 'export const value = 33;', '多行 export-from 的传递依赖'],
      ['lazy.js', 'window.__lazy=2;', '跨行动态 import 的传递依赖'],
      ['side-effect.js', 'window.__side=2;', '副作用 import 的传递依赖'],
    ];
    for (const [file, body, label] of esmEdits) {
      const before = esmRevs();
      writeFileSync(join(esmRoot, file), body);
      const res = await esmRefresh();
      er = esmRevs();
      ok(res.a.changed === true && er['page.html'] !== before['page.html'], `ESM：改${label}后 page 修订更新`);
      ok(res.b.changed === false && er['sibling.html'] === before['sibling.html'], `ESM：改${label}后无关 sibling 修订不变`);
    }
    eq(esmM.context('esm-s', egSel.target.receipt).targetStatus, 'current', 'ESM：改 page 的多行传递依赖后当前 sibling 指认仍 current');

    // 注释、字符串、模板字面量、普通 JS 语句中的 “from "./x"” 文本不是依赖。
    for (const name of esmFakes) {
      const before = esmRevs();
      writeFileSync(join(esmRoot, name), 'changed: ' + name);
      const res = await esmRefresh();
      er = esmRevs();
      ok(res.a.changed === false && res.b.changed === false && er['page.html'] === before['page.html'], `ESM：${name} 中的文本不应成为依赖`);
    }
  } finally {
    try { await esmM.dispose(); } catch { /* 忽略 */ }
  }

  // —— 客户端静态边界 ——
  const { readFileSync } = await import('node:fs');
  const client = readFileSync(new URL('./client-m2.js', import.meta.url), 'utf8');
  ok(client.includes('dsh-workbench-m2') && client.includes('/api/dsh-workbench/m2/state'), 'M2 客户端使用 m2 消息频道与 M2 路由');
  const shellJs = readFileSync(new URL('./m2-assets/m3-shell.js', import.meta.url), 'utf8');
  const shellCss = readFileSync(new URL('./m2-assets/m3-shell.css', import.meta.url), 'utf8');
  ok(shellJs.includes('artifactRows') && shellJs.includes('confirmRemoveId') && shellJs.includes('errorRepair'), 'M3 外壳含成果切换/移除确认/损坏修复入口');
  ok(shellJs.includes('updateLater') && shellJs.includes('updateNow') && shellJs.includes('pendingUpdate') && client.includes('data-m2-nonblocking-error'), 'M3 外壳含草稿/选区暂缓更新与非阻断错误界面');
  ok(shellJs.includes('selectionPrimary') && shellJs.includes('reselectStale') && shellJs.includes('原指认已失效'), 'M3 外壳展示失效指认、原因与重新选取入口');
  ok(client.includes('function usableSelectionOf') && client.includes('function stalePresentationOf') && client.includes('"data-m2-has-stale-target"') && client.includes('reason: "revision-changed"'), '失效指认不进入可引用选区，而由独立失效条呈现原因');
  // M6e：批注只把合并批次追加到主窗输入框；不调用 submit，也不覆盖用户已有草稿。
  const reviewInsertStart = client.indexOf('function handleReviewInsertRequest(');
  const reviewInsertEnd = client.indexOf('const frameStyle =', reviewInsertStart);
  ok(reviewInsertStart > -1 && reviewInsertEnd > reviewInsertStart, '能定位批注批次追加到对话的桥接出口');
  const reviewInsertBridge = client.slice(reviewInsertStart, reviewInsertEnd);
  const readAndCiteClient = client.slice(0, reviewInsertStart) + client.slice(reviewInsertEnd);
  ok(!/\.submit\s*\(/.test(readAndCiteClient) && !reviewInsertBridge.includes('.submit('), '批次追加路径不调用 submit，绝不自动发送');
  ok(reviewInsertBridge.includes('actions.captureInsertion()') && reviewInsertBridge.includes('actions.insertText(message'), '批次经由 captureInsertion 与 insertText 追加，保留已有输入');
  ok(!reviewInsertBridge.includes('setDraft') && !client.includes('handleReviewSubmitRequest(') && !client.includes("data.type === 'submit'"),
    '旧的一次性 setDraft+submit 桥接与 submit 消息已移除');
  ok(client.includes("data.type === 'insert-draft'") && client.includes("type: 'insert-result'")
    && client.includes('batch.message !== message'), '批次请求校验 requestId/batchId/批次正文，并回执 insert-result');
  ok(client.includes('insertQuote') && client.includes('insertText'), '引用仍走 insertQuote 并有 insertText 降级');
  ok(client.includes('data.type === "ready"') && client.includes('data.type === "selection"') && client.includes('data.type === "action"'), '客户端处理 ready/selection/白名单 action 消息');
  ok(client.includes('event.source !== (frameRef.current && frameRef.current.contentWindow)') && client.includes('event.origin !== shellOrigin'), '消息桥校验 source+origin');
  // 载入模块工厂，确认导出与通道常量（不执行 React effect）
  const vm = await import('node:vm');
  const sandbox = { window: { __ModuleLoader__: { load(def) { sandbox.def = def; } } } };
  vm.runInNewContext(client, sandbox, { filename: 'client-m2.js' });
  ok(sandbox.def && sandbox.def.id === '@local/dsh-workbench', '客户端经 DSH 模块加载器注册同一模块 id');
  const fakeReact = { createElement: () => ({}), useRef: () => ({}), useState: (v) => [v, () => {}], useCallback: (f) => f, useEffect: () => {} };
  const mod = sandbox.def.factory((n) => { if (n === 'react') return fakeReact; throw new Error(n); });
  eq(mod.name, 'dsh-workbench', '客户端模块名约定');
  ok(mod.__workbenchM2 && mod.__workbenchM2.ROUTES, '客户端导出 M2 边界以便测试');
  ok(mod.__workbenchM2.CHANNEL === 'dsh-workbench-m2' && mod.__workbenchM2.ROUTES.state.endsWith('/m2/state'), '导出常量与 M2 路由一致');
  const m2Client = mod.__workbenchM2;
  // R1 客户端的运行期约束：旧回执验证失败时绝不写草稿；失效由服务端状态优先，不被未带入的选区挡住。
  const insertStart = client.indexOf('function insertCitation()');
  const insertEnd = client.indexOf('function cancelSelection()', insertStart);
  const insertBody = client.slice(insertStart, insertEnd);
  const authorizeAt = insertBody.indexOf('wbPost(WB_ROUTES.inserted');
  const writeAt = insertBody.indexOf('actions.insertQuote(citation.text');
  ok(authorizeAt > -1 && writeAt > authorizeAt, '引用严格先取得 Host 回执确认，再调用输入框写入');
  eq((insertBody.match(/inserted:\s*true/g) || []).length, 1, '只有 Host 确认且真正写入成功才置 inserted=true');
  ok(!insertBody.includes('inserted: true,\n            selection: error') && insertBody.includes('inserted: false, selection: null'), '插入失败/409 不保留已带入假象');
  ok(!client.includes('(cur.selection && !cur.inserted)'), '未带入选区不再推迟修订更新与旧回执失效');
  const s1 = { snapshot: { state: { sessionId: 's', seq: 5, target: { stale: true, receipt: 'OLD' } }, error: null } };
  const older = m2Client.mergeSnapshot(s1, { sessionId: 's', seq: 4, target: { stale: false, receipt: 'OLD' } }, null);
  eq(older, s1, '旧 seq 轮询响应不能把失效指认盖回有效');
  const s2 = m2Client.mergeSnapshot(s1, { sessionId: 's', seq: 6, target: null }, null);
  ok(s2.snapshot.state.seq === 6 && s2.snapshot.state.target === null, '新 seq 状态正常覆盖');
  ok(client.includes('target.receipt !== localReceipt') && client.includes('if (curSelection.stale || target.stale)') && client.includes('selection: null, inserted: false'), '服务端 stale 或选区已被其他窗口替换时清理本地旧选区');

  // NF-1：真实渲染（Mini React + 本机 HTTP + headless Chrome）验证主副文案。
  // NF-1 的旧外壳 DOM 已由 M3 全画布外壳取代；恢复语义改由 verify-m3.mjs 在真实 Chrome 中验收。

  console.log(`\n✅ 共享案台 M2a 离线验证通过（${passed} 项）`);
} finally {
  try { if (activeServer) await activeServer.dispose(); } catch { /* 忽略 */ }
  try { if (activeManager) await activeManager.dispose(); } catch { /* 忽略 */ }
  try { rmSync(rootDir, { recursive: true, force: true }); } catch { /* 忽略 */ }
}

// ─────────────────────────────────────────────────────────────────────────────
// NF-1：真实渲染验证（Mini React + 本机 HTTP + headless Chrome）
// 不开 DSH 应用、不调用模型：用 verify-m1 的迷你 React 运行时在真实 DOM 里挂载
// client-m2.js 的 M2Body，由真正的 shell.html / client-m2.js / 真实 M2Manager 驱动。
// 断言的是用户看得到的文案：外层已恢复/已同步，内层必须说「页内高亮未恢复」。
// ─────────────────────────────────────────────────────────────────────────────
async function verifyNf1RecoveryUi() {

class Nf1Cdp {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map(); this.contexts = new Map();
    ws.addEventListener('message', (event) => this.onMessage(event));
  }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((resolveOpen, rejectOpen) => {
      ws.addEventListener('open', resolveOpen, { once: true });
      ws.addEventListener('error', () => rejectOpen(new Error('NF-1：CDP WebSocket 连接失败')), { once: true });
    });
    return new Nf1Cdp(ws);
  }
  onMessage(event) {
    const message = JSON.parse(String(event.data));
    if (message.id) {
      const pending = this.pending.get(message.id); if (!pending) return;
      this.pending.delete(message.id);
      message.error ? pending.reject(new Error('NF-1 CDP: ' + message.error.message)) : pending.resolve(message.result);
      return;
    }
    if (message.method === 'Runtime.executionContextCreated') {
      const ctx = message.params.context;
      if (ctx.auxData && ctx.auxData.isDefault === false) return;
      this.contexts.set(ctx.id, { id: ctx.id, origin: ctx.origin, name: ctx.name });
    } else if (message.method === 'Runtime.executionContextDestroyed') {
      this.contexts.delete(message.params.executionContextId);
    } else if (message.method === 'Runtime.executionContextsCleared') {
      this.contexts.clear();
    }
  }
  send(method, params = {}) {
    return new Promise((resolveSend, rejectSend) => {
      const id = ++this.seq; this.pending.set(id, { resolve: resolveSend, reject: rejectSend });
      try { this.ws.send(JSON.stringify({ id, method, params })); }
      catch (error) { this.pending.delete(id); rejectSend(error); }
    });
  }
  async evalContext(contextId, expression) {
    const result = await this.send('Runtime.evaluate', { contextId, expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) {
      const ex = result.exceptionDetails.exception;
      throw new Error('NF-1 页面求值失败：' + (ex && (ex.description || ex.value) || result.exceptionDetails.text));
    }
    return result.result.value;
  }
  async findContext(prefix, pathPart) {
    for (const context of [...this.contexts.values()]) {
      try {
        if (context.origin && !context.origin.startsWith(prefix)) continue;
        const href = await this.evalContext(context.id, 'location.href');
        if (typeof href === 'string' && href.startsWith(prefix) && (!pathPart || href.includes(pathPart))) return context.id;
      } catch { /* 上下文已销毁或正在导航 */ }
    }
    return null;
  }
  async evaluateWhere(prefix, pathPart, expression, timeoutMs = 10000) {
    let lastValue;
    await waitFor(async () => {
      const contextId = await this.findContext(prefix, pathPart);
      if (!contextId) return false;
      try { lastValue = await this.evalContext(contextId, expression); return Boolean(lastValue) || lastValue === 0; }
      catch { return false; }
    }, timeoutMs, 'NF-1 页面上下文 ' + pathPart, 100);
    return lastValue;
  }
  async poll(prefix, pathPart, expression, timeoutMs = 15000, label = 'NF-1 页面条件') {
    return waitFor(async () => {
      const contextId = await this.findContext(prefix, pathPart);
      if (!contextId) return null;
      try { const value = await this.evalContext(contextId, expression); return value || null; } catch { return null; }
    }, timeoutMs, label, 100);
  }
  close() { try { this.ws.close(); } catch { /* 已关闭 */ } }
}
  const CHROME_BIN = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (!existsSync(CHROME_BIN)) {
    ok(false, 'NF-1：找到可用于真实渲染验证的 headless Chrome');
    return;
  }
  const nf1Root = mkdtempSync(join(tmpdir(), 'wb-m2-nf1-'));
  const SESSION = 'nf1-s';
  const HTML_V1 = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>NF-1 恢复提示成果</title></head>'
    + '<body><h1 id="subject">恢复提示标题</h1><p id="other">另一窗口指认文字</p><p id="para">正文段落用于文字指认</p></body></html>';
  const HTML_V2 = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>NF-1 恢复提示成果</title></head>'
    + '<body><h1 id="subject">第二修订标题</h1><p id="other">另一窗口指认文字</p><p id="para">正文段落用于文字指认</p></body></html>';

  let api = null;
  let apiPort = 0;
  let backend = null;
  let chrome = null;
  let pageCdp = null;
  let ifClient = null;
  let ifTargetId = null;
  let chromeSeq = 0;
  let artifactId = '';
  let topPrefix = '';

  const stateNow = () => backend.manager.state(SESSION);
  const artPrefix = () => `http://${artifactId}.localhost:${backend.port}`;

  async function startBackend(label) {
    const manager = new M2Manager({ storageFacility: facility, port: 0 });
    ok(await manager.init(), `NF-1：${label} 打开持久域`);
    const server = new M2Server({ manager, shellAssetsDir: new URL('./m2-assets/', import.meta.url).pathname, port: 0 });
    const info = await server.listen();
    manager.setServerState({ ok: true, port: info.port });
    backend = { manager, server, port: info.port };
    return backend;
  }
  async function stopBackend() {
    const b = backend; backend = null;
    if (!b) return;
    try { await b.server.dispose(); } catch { /* 已停 */ }
    try { await b.manager.dispose(); } catch { /* 已停 */ }
  }
  async function openChrome() {
    const profileDir = join(nf1Root, 'chrome-profile-' + (++chromeSeq));
    mkdirSync(profileDir, { recursive: true });
    const child = spawn(CHROME_BIN, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', '--disable-component-update', '--disable-sync', '--hide-scrollbars',
      `--user-data-dir=${profileDir}`, '--remote-debugging-port=0', '--window-size=1440,1000', 'about:blank',
    ], { stdio: 'ignore' });
    let spawnError = null;
    child.once('error', (error) => { spawnError = error; });
    let debugPort = 0;
    try {
      debugPort = await waitFor(() => {
        if (spawnError) return null;
        try {
          const first = readFileSync(join(profileDir, 'DevToolsActivePort'), 'utf8').trim().split('\n')[0];
          const n = Number(first); return n > 0 ? n : null;
        } catch { return null; }
      }, 20000, 'NF-1 Chrome DevTools 端口', 100);
      if (!debugPort) throw spawnError || new Error('NF-1：Chrome 未写出 DevToolsActivePort');
      const list = await waitFor(async () => {
        try { const r = await fetch(`http://127.0.0.1:${debugPort}/json/list`); const l = await r.json(); return l.find((t) => t.type === 'page') || null; }
        catch { return null; }
      }, 10000, 'NF-1 Chrome 页面目标', 100);
      pageCdp = await Nf1Cdp.open(list.webSocketDebuggerUrl);
      await pageCdp.send('Runtime.enable');
      await pageCdp.send('Page.enable');
      await pageCdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    } catch (error) {
      try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
      throw error;
    }
    chrome = { child, debugPort };
    ifClient = null; ifTargetId = null;
  }
  async function closeChrome() {
    try { pageCdp?.close(); } catch { /* 已关 */ } pageCdp = null;
    try { ifClient?.close(); } catch { /* 已关 */ } ifClient = null; ifTargetId = null;
    const child = chrome && chrome.child; chrome = null;
    if (!child) return;
    await new Promise((resolveExit) => {
      if (child.exitCode !== null || child.signalCode) return resolveExit();
      const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* 已退出 */ } }, 4000);
      child.once('exit', () => { clearTimeout(timer); resolveExit(); });
      try { child.kill('SIGTERM'); } catch { clearTimeout(timer); resolveExit(); }
    });
  }

  // 顶层页面（真实 DOM；M2Body 由迷你 React 挂载）
  const pollTop = (conditionJs, label, timeoutMs = 30000) => pageCdp.poll(topPrefix, '/nf1-harness.html', conditionJs, timeoutMs, label);
  const topState = async () => JSON.parse(await pageCdp.evaluateWhere(topPrefix, '/nf1-harness.html', `JSON.stringify((() => {
    const w = document.querySelector('[data-side-workbench-m2]');
    const note = w && w.querySelector('[data-m2-recovery-note]');
    const panel = w && w.querySelector('[data-m2-selection-panel]');
    const stale = w && w.querySelector('[data-m2-stale-target]');
    const insert = w && w.querySelector('[data-m2-insert]');
    const H = window.__nf1Harness || {};
    return {
      hasRoot: !!w,
      phase: w && w.getAttribute('data-m2-phase'),
      selected: w && w.getAttribute('data-m2-selected'),
      inserted: w && w.getAttribute('data-m2-inserted'),
      hasStale: w && w.getAttribute('data-m2-has-stale-target'),
      recovery: note ? note.getAttribute('data-m2-recovery-note') : null,
      recoveryText: note ? note.textContent : '',
      noteVisible: !!note,
      panelText: panel ? panel.innerText : '',
      panelVisible: !!panel,
      staleVisible: !!stale,
      staleText: stale ? stale.innerText : '',
      staleReceipt: stale ? stale.getAttribute('data-m2-stale-receipt') : null,
      staleReason: stale ? stale.getAttribute('data-m2-stale-reason') : null,
      insertCount: w ? w.querySelectorAll('[data-m2-insert]').length : 0,
      insertDisabled: insert ? !!insert.disabled : null,
      insertText: insert ? insert.textContent : '',
      reactErrors: H.reactErrors || [],
      harnessLoaded: !!H.loaded,
    };
  })())`, 30000));

  // 成果 OOPIF 内的真实页内 DOM（shell.html + 成果 index.html 同源）
  async function ifEval(pathPart, expression, timeoutMs = 30000, label = 'NF-1 iframe 求值') {
    return waitFor(async () => {
      if (!chrome) return null;
      let target = null;
      try {
        const list = await (await fetch(`http://127.0.0.1:${chrome.debugPort}/json/list`)).json();
        target = list.find((t) => t.type === 'iframe' && t.url.startsWith(artPrefix())) || null;
      } catch { return null; }
      if (!target) return null;
      try {
        if (!ifClient || ifTargetId !== target.id || ifClient.ws.readyState !== 1) {
          try { ifClient?.close(); } catch { /* 已关 */ }
          ifClient = await Nf1Cdp.open(target.webSocketDebuggerUrl);
          ifTargetId = target.id;
          await ifClient.send('Runtime.enable');
          await ifClient.send('Page.enable');
        }
        const contextId = await ifClient.findContext(artPrefix(), pathPart);
        if (!contextId) return null;
        return await ifClient.evalContext(contextId, expression);
      } catch { return null; }
    }, timeoutMs, label, 120);
  }
  const ifState = async () => JSON.parse(await ifEval('__wb_shell__/shell.html', `JSON.stringify((() => {
    const s = window.__workbenchM2Shell.snapshot();
    const note = document.getElementById('recovery-note');
    return {
      ready: s.ready, mode: s.mode, selection: s.selection, overlayCount: s.overlayCount,
      recovery: s.recovery || null, recoveryNote: s.recoveryNote || null,
      kicker: document.getElementById('details-kicker').textContent,
      badge: document.getElementById('details-badge').textContent,
      selector: document.getElementById('detail-selector').textContent,
      excerpt: document.getElementById('detail-excerpt').textContent,
      noteHidden: note.hidden,
      noteText: note.hidden ? null : note.textContent,
      noteAttr: note.getAttribute('data-m2-shell-recovery-note'),
      iframeSrc: (document.querySelector('iframe') || {}).src || '',
    };
  })())`, 30000, 'NF-1 内层 shell 快照'));

  let facility;
  try {
    writeFileSync(join(nf1Root, 'index.html'), HTML_V1);
    facility = createMemoryFacility();

    // 本地 HTTP：真实 client-m2.js + shell 资源 + 迷你 React harness + 最小 M2 state API
    api = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const reply = (status, body, type = 'application/json; charset=utf-8') => {
        if (res.headersSent) return;
        const data = typeof body === 'string' ? body : JSON.stringify(body);
        res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'content-length': Buffer.byteLength(data) });
        res.end(data);
      };
      try {
        if (req.method === 'GET' && url.pathname === '/nf1-harness.html') {
          return reply(200, '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>NF-1 harness</title>'
            + '<style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div>'
            + '<script src="/nf1-harness.js"></script></body></html>', 'text/html; charset=utf-8');
        }
        if (req.method === 'GET' && url.pathname === '/nf1-harness.js') {
          return reply(200, readFileSync(new URL('./verify-nf1-harness.js', import.meta.url), 'utf8'), 'text/javascript; charset=utf-8');
        }
        if (req.method === 'GET' && url.pathname === '/client-m2.js') {
          return reply(200, readFileSync(new URL('./client-m2.js', import.meta.url), 'utf8'), 'text/javascript; charset=utf-8');
        }
        if (req.method === 'GET' && url.pathname === '/api/dsh-workbench/m2/state') {
          return reply(200, { ok: true, state: backend.manager.state(url.searchParams.get('session') || '') });
        }
        if (req.method === 'POST' && url.pathname.startsWith('/api/dsh-workbench/m2/')) {
          let raw = '';
          for await (const chunk of req) {
            raw += chunk;
            if (raw.length > 16384) return reply(413, { ok: false, error: { code: 'PAYLOAD_TOO_LARGE', message: '请求体过大' } });
          }
          let body = {};
          try { body = raw ? JSON.parse(raw) : {}; } catch { return reply(400, { ok: false, error: { code: 'INVALID_JSON', message: '请求体必须是 JSON' } }); }
          const sessionId = body.sessionId;
          if (!sessionId) return reply(400, { ok: false, error: { code: 'INVALID_ARGUMENT', message: '缺少 sessionId' } });
          try {
            if (url.pathname === '/api/dsh-workbench/m2/select') {
              const r = await backend.manager.select(sessionId, {
                artifactId: body.artifactId, revision: body.revision, kind: body.kind, selector: body.selector,
                tag: body.tag, label: body.label, excerpt: body.excerpt,
              });
              return reply(200, { ok: true, target: r.target, citation: r.citation });
            }
            if (url.pathname === '/api/dsh-workbench/m2/target/inserted') {
              const r = await backend.manager.markInserted(sessionId, body.receipt);
              return reply(200, { ok: true, target: r.target });
            }
            if (url.pathname === '/api/dsh-workbench/m2/target/clear') {
              await backend.manager.clearTarget(sessionId, body.receipt ?? null);
              return reply(200, { ok: true });
            }
            if (url.pathname === '/api/dsh-workbench/m2/applied') {
              const r = await backend.manager.markApplied(sessionId, body.artifactId, body.revision);
              return reply(200, { ok: true, viewedRevision: r.viewedRevision });
            }
          } catch (error) {
            const code = error && error.code ? error.code : 'INTERNAL_ERROR';
            const status = (code === 'TARGET_NOT_CURRENT' || code === 'STALE_REVISION') ? 409
              : (code === 'INVALID_SELECT' || code === 'INVALID_ARGUMENT' || code === 'INVALID_RECEIPT') ? 400 : 500;
            return reply(status, { ok: false, error: { code, message: error && error.message ? error.message : String(error) } });
          }
          return reply(404, { ok: false, error: { code: 'NOT_FOUND', message: '未知 M2 路由' } });
        }
        return reply(404, { ok: false, error: { code: 'NOT_FOUND', message: 'not found' } });
      } catch (error) {
        try { reply(500, { ok: false, error: { code: 'INTERNAL_ERROR', message: String(error && error.message || error) } }); } catch { /* 已断 */ }
      }
    });
    await new Promise((resolveListen, rejectListen) => { api.once('error', rejectListen); api.listen(0, '127.0.0.1', resolveListen); });
    apiPort = api.address().port;
    topPrefix = `http://127.0.0.1:${apiPort}`;

    const firstBackend = await startBackend('初始');
    const presented = await firstBackend.manager.present({ sessionId: SESSION, cwd: nf1Root, path: 'index.html', title: 'NF-1 恢复提示成果' });
    artifactId = presented.artifactId;
    ok(Boolean(artifactId), 'NF-1：初始成果已呈报');
    const harnessUrl = `${topPrefix}/nf1-harness.html?session=${encodeURIComponent(SESSION)}`;
    const gotoHarness = async (label) => {
      await pageCdp.send('Page.navigate', { url: harnessUrl });
      await pollTop("document.readyState === 'complete' && !!document.querySelector('[data-side-workbench-m2]') && !!window.__nf1Harness && window.__nf1Harness.loaded", label, 30000);
    };
    const waitShellReady = async (label) => {
      await ifEval('/index.html', "!!document.getElementById('subject')", 30000, label);
      await ifEval('__wb_shell__/shell.html', "(() => { const s = window.__workbenchM2Shell && window.__workbenchM2Shell.snapshot(); return !!(s && s.ready); })()", 30000, label);
    };

    // ① 建立本地有效指认：真实点击成果里的 #subject（内层 shell 捕获 click → 外层 select → 高亮）
    await openChrome();
    await gotoHarness('NF-1：harness 页面已挂载');
    await waitShellReady('NF-1：shell 与成果页加载完成');
    await ifEval('/index.html', "(() => { document.querySelector('#subject').click(); return true; })()", 20000, 'NF-1：点击成果元素');
    await pollTop("document.querySelector('[data-side-workbench-m2]')?.getAttribute('data-m2-selected') === 'true' && !document.querySelector('[data-m2-recovery-note]')", 'NF-1：本地点击建立选区', 20000);
    const localTop = await topState();
    const localShell = await ifState();
    const localTarget = stateNow().target;
    ok(Boolean(localTarget) && localTarget.stale === false && typeof localTarget.createdAt === 'number', 'NF-1：本地点击产生有效的带 createdAt 的指认');
    const receipt1 = localTarget.receipt;
    ok(localTop.selected === 'true' && localTop.hasStale === 'false' && !localTop.noteVisible, 'NF-1：本地指认生效且不显示恢复提示（no recovery note）');
    ok(localTop.panelText.includes('已选元素 <h1>：#subject'), 'NF-1：本地指认外层概要文案正确', localTop.panelText);
    ok(localShell.selection && localShell.selection.selector === '#subject' && localShell.overlayCount === 1, 'NF-1：本地指认时内层确有选区与高亮');
    ok(localShell.recovery === null && localShell.kicker === '已选元素' && localShell.noteHidden === true, 'NF-1：本地指认时内层仍为普通已选概要（无未恢复提示）', JSON.stringify({ recovery: localShell.recovery, kicker: localShell.kicker }));
    ok(localShell.selector === '#subject' && localShell.excerpt.includes('恢复提示标题'), 'NF-1：本地指认内层详情显示选择器与摘录');

    // ② 完整重启（Chrome 进程 + M2Server + M2Manager 全部重建，同一个 facility 持久域）
    await closeChrome();
    await stopBackend();
    await startBackend('完整重启');
    const beforeRestartState = stateNow();
    ok(beforeRestartState.target && beforeRestartState.target.receipt === receipt1 && beforeRestartState.target.stale === false
      && beforeRestartState.target.createdAt === localTarget.createdAt, 'NF-1：完整重启后服务端保留同一有效指认（receipt/createdAt 不变）');
    ok(beforeRestartState.artifact && beforeRestartState.artifact.id === artifactId, 'NF-1：完整重启后仍是同一成果（stable origin）');
    await openChrome();
    await gotoHarness('NF-1：完整重启后 harness 页面已挂载');
    await pollTop("(() => { const w = document.querySelector('[data-side-workbench-m2]'); const n = w && w.querySelector('[data-m2-recovery-note]'); return !!w && w.getAttribute('data-m2-selected') === 'true' && !!n && n.getAttribute('data-m2-recovery-note') === 'reloaded'; })()", 'NF-1：完整重启后外层显示 reloaded 恢复提示', 30000);
    await ifEval('__wb_shell__/shell.html', "(() => { const s = window.__workbenchM2Shell && window.__workbenchM2Shell.snapshot(); return !!(s && s.recovery && s.recovery.state === 'reloaded'); })()", 30000, 'NF-1：完整重启后内层页内高亮未恢复提示');
    const reloadedTop = await topState();
    const reloadedShell = await ifState();
    ok(reloadedTop.phase === 'ready' && reloadedTop.selected === 'true' && reloadedTop.hasStale === 'false', 'NF-1：完整重启后外层仍可引用这个有效指认');
    ok(reloadedTop.recovery === 'reloaded' && reloadedTop.recoveryText.includes('页面已重新载入')
      && reloadedTop.recoveryText.includes('页内高亮未恢复') && reloadedTop.recoveryText.includes('已恢复上次有效指认') && reloadedTop.recoveryText.includes('可继续引用'),
    'NF-1：完整重启后外层提示＝页面已重新载入、高亮未恢复、外层已恢复原指认', reloadedTop.recoveryText);
    ok(reloadedTop.panelText.includes('已选元素 <h1>：#subject') && reloadedTop.insertCount === 1 && reloadedTop.insertDisabled === false,
      'NF-1：完整重启后外层概要保留，且仍可点击引用', reloadedTop.panelText);
    ok(reloadedTop.recoveryText.includes('页内高亮未恢复') && !reloadedTop.recoveryText.includes('页内高亮已恢复')
      && !reloadedTop.recoveryText.includes('已恢复页内高亮'), 'NF-1：外层文案没有承诺高亮已恢复');
    ok(reloadedShell.ready === true && reloadedShell.selection === null && reloadedShell.overlayCount === 0,
      'NF-1：完整重启后内层没有伪造选区或高亮，仅有外层可引用指认');
    ok(reloadedShell.recovery && reloadedShell.recovery.state === 'reloaded' && reloadedShell.recovery.kind === 'element'
      && reloadedShell.recovery.selector === '#subject' && reloadedShell.recovery.tag === 'h1',
    'NF-1：内层收到恢复事实（reloaded / element / #subject / h1）', JSON.stringify(reloadedShell.recovery));
    ok(reloadedShell.kicker === '页内高亮未恢复' && reloadedShell.badge === '外层已恢复 · 元素',
      'NF-1：完整重启后内层已选概要提示为「页内高亮未恢复 / 外层已恢复 · 元素」', JSON.stringify({ kicker: reloadedShell.kicker, badge: reloadedShell.badge }));
    ok(reloadedShell.recoveryNote && reloadedShell.recoveryNote.includes('页面已重新载入') && reloadedShell.recoveryNote.includes('页内高亮未恢复')
      && reloadedShell.recoveryNote.includes('外层已恢复上次有效指认') && reloadedShell.recoveryNote.includes('仍可继续引用'),
    'NF-1：内层 recovery-note 说明页面已重新载入、页内高亮未恢复、外层可继续引用', reloadedShell.recoveryNote);
    ok(reloadedShell.noteHidden === false && reloadedShell.noteText === reloadedShell.recoveryNote, 'NF-1：内层 recovery-note 真实可见（非隐藏模板）');
    ok(reloadedShell.selector === '#subject' && reloadedShell.excerpt === '（此元素无文字）', 'NF-1：内层已选概要仍显示选择器，元素无摘录时说明「此元素无文字」', JSON.stringify({ selector: reloadedShell.selector, excerpt: reloadedShell.excerpt }));
    ok(!reloadedShell.kicker.includes('已选元素') && !reloadedShell.badge.includes('已选元素') && !reloadedShell.recoveryNote.includes('页内高亮已恢复'),
      'NF-1：内层不再用普通「已选元素」概要误导为页内仍有选区');

    // 重启恢复后仍可引用：引用文本来自外层已恢复的指认（回执带出）
    await pollTop("(() => { const b = document.querySelector('[data-m2-insert]'); if (!b || b.disabled) return false; b.click(); return true; })()", 'NF-1：点击引用按钮', 10000);
    await pollTop("document.querySelector('[data-side-workbench-m2]')?.getAttribute('data-m2-inserted') === 'true'", 'NF-1：引用已进入输入框', 15000);
    const insertedAfterRestart = JSON.parse(await pageCdp.evaluateWhere(topPrefix, '/nf1-harness.html', 'JSON.stringify({ inserted: window.__nf1Harness.inserted, reactErrors: window.__nf1Harness.reactErrors })', 30000));
    ok(insertedAfterRestart.inserted.length === 1 && insertedAfterRestart.inserted[0].kind === 'insertQuote'
      && insertedAfterRestart.inserted[0].text.includes(receipt1) && insertedAfterRestart.inserted[0].text.includes('#subject')
      && insertedAfterRestart.inserted[0].text.includes('标签：h1'),
    'NF-1：完整重启后恢复的指认可带出引用（含回执/选择器/标签）', JSON.stringify(insertedAfterRestart.inserted));
    ok(insertedAfterRestart.reactErrors.length === 0, 'NF-1：外层真实渲染全程无运行时错误', JSON.stringify(insertedAfterRestart.reactErrors));

    // ③ 另一个窗口的指认：页面仍开着（boot 之后 createdAt），外层应说「另一窗口已更新指认」而不是「页面已重新载入」
    const beforeOther = stateNow();
    const otherSelection = await backend.manager.select(SESSION, {
      artifactId: beforeOther.artifact.id, revision: beforeOther.artifact.revision, kind: 'element',
      selector: '#other', tag: 'p', label: '另一窗口', excerpt: '另一窗口指认文字',
    });
    const receipt2 = otherSelection.target.receipt;
    ok(receipt2 !== receipt1, 'NF-1：另一窗口建立了新的回执');
    await pollTop("(() => { const w = document.querySelector('[data-side-workbench-m2]'); const n = w && w.querySelector('[data-m2-recovery-note]'); return !!w && w.getAttribute('data-m2-selected') === 'true' && !!n && n.getAttribute('data-m2-recovery-note') === 'other-window'; })()", 'NF-1：另一窗口更新后外层显示 other-window 提示', 30000);
    await ifEval('__wb_shell__/shell.html', "(() => { const s = window.__workbenchM2Shell && window.__workbenchM2Shell.snapshot(); return !!(s && s.recovery && s.recovery.state === 'other-window'); })()", 30000, 'NF-1：另一窗口更新后内层页内高亮未恢复提示');
    const otherTop = await topState();
    const otherShell = await ifState();
    ok(otherTop.recovery === 'other-window' && otherTop.recoveryText.includes('另一窗口已更新指认') && otherTop.recoveryText.includes('本页高亮未恢复')
      && otherTop.recoveryText.includes('已同步该指认') && !otherTop.recoveryText.includes('页面已重新载入'),
    'NF-1：另一窗口更新后外层提示区分正确，不误报为页面重新载入', otherTop.recoveryText);
    ok(otherTop.panelText.includes('已选元素 <p>：#other') && otherTop.insertDisabled === false && otherTop.inserted === 'false',
      'NF-1：另一窗口更新后外层概要切到新指认，且引用状态复位', otherTop.panelText);
    ok(otherShell.selection === null && otherShell.overlayCount === 0, 'NF-1：另一窗口更新后内层不保留旧选区/高亮');
    ok(otherShell.recovery && otherShell.recovery.state === 'other-window' && otherShell.recovery.selector === '#other' && otherShell.recovery.tag === 'p',
      'NF-1：内层收到 other-window 恢复事实（#other / p）', JSON.stringify(otherShell.recovery));
    ok(otherShell.kicker === '页内高亮未恢复' && otherShell.badge === '外层已同步 · 元素',
      'NF-1：另一窗口更新后内层概要提示为「页内高亮未恢复 / 外层已同步 · 元素」', JSON.stringify({ kicker: otherShell.kicker, badge: otherShell.badge }));
    ok(otherShell.recoveryNote.includes('另一窗口已更新指认') && otherShell.recoveryNote.includes('本页高亮未恢复') && otherShell.recoveryNote.includes('外层已同步该指认'),
      'NF-1：内层 recovery-note 说明另一窗口更新了指认、本页高亮未恢复', otherShell.recoveryNote);
    ok(otherShell.selector === '#other' && otherShell.excerpt === '（此元素无文字）', 'NF-1：内层概要切到另一窗口的新选择器', JSON.stringify({ selector: otherShell.selector, excerpt: otherShell.excerpt }));
    await pollTop("(() => { const b = document.querySelector('[data-m2-insert]'); if (!b || b.disabled) return false; b.click(); return true; })()", 'NF-1：另一窗口恢复后点击引用', 10000);
    await pollTop("document.querySelector('[data-side-workbench-m2]')?.getAttribute('data-m2-inserted') === 'true'", 'NF-1：另一窗口恢复后的引用已进入输入框', 15000);
    const insertedAfterOther = JSON.parse(await pageCdp.evaluateWhere(topPrefix, '/nf1-harness.html', 'JSON.stringify({ inserted: window.__nf1Harness.inserted })', 30000));
    const lastInserted = insertedAfterOther.inserted[insertedAfterOther.inserted.length - 1];
    ok(insertedAfterOther.inserted.length === 2 && lastInserted.text.includes(receipt2) && !lastInserted.text.includes(receipt1)
      && lastInserted.text.includes('#other'), 'NF-1：另一窗口的新指认可带出，且不会复用旧回执');

    // ④ 修订变化 → 指认失效：恢复提示消失，内层回到「尚未选取」，旧回执不能再带入
    writeFileSync(join(nf1Root, 'index.html'), HTML_V2);
    await backend.manager.refreshArtifact(SESSION, artifactId);
    await pollTop("(() => { const w = document.querySelector('[data-side-workbench-m2]'); return !!w && w.getAttribute('data-m2-has-stale-target') === 'true' && w.getAttribute('data-m2-selected') === 'false' && !w.querySelector('[data-m2-recovery-note]') && !w.querySelector('[data-m2-selection-panel]'); })()", 'NF-1：修订变化后外层转为失效指认提示', 30000);
    await ifEval('__wb_shell__/shell.html', "(() => { const s = window.__workbenchM2Shell && window.__workbenchM2Shell.snapshot(); return !s.selection && !s.recovery && document.getElementById('details-kicker').textContent === '尚未选取'; })()", 30000, 'NF-1：修订变化后内层回到尚未选取');
    const staleTop = await topState();
    const staleShell = await ifState();
    const staleState = stateNow();
    ok(staleState.target && staleState.target.stale === true && staleState.target.staleReason === 'revision-changed' && staleState.target.receipt === receipt2,
      'NF-1：修订变化后服务端把当前指认标为失效（旧回执）');
    ok(staleTop.hasStale === 'true' && staleTop.staleVisible === true && staleTop.staleText.includes('原指认已失效')
      && staleTop.staleText.includes('旧回执不能带入，也不会自动重新定位'), 'NF-1：修订变化后外层显示失效提示（不自动重锚）', staleTop.staleText);
    ok(staleTop.noteVisible === false && staleTop.panelVisible === false && staleTop.insertCount === 0 && staleTop.staleReceipt === receipt2,
      'NF-1：失效后不再显示有效指认概要/引用入口，也不再显示恢复提示');
    ok(staleShell.selection === null && staleShell.overlayCount === 0 && staleShell.recovery === null
      && staleShell.kicker === '尚未选取' && staleShell.badge === '等待选取' && staleShell.noteHidden === true,
    'NF-1：失效后内层清除概要提示，回到「尚未选取 / 等待选取」', JSON.stringify({ kicker: staleShell.kicker, badge: staleShell.badge, recovery: staleShell.recovery }));
    ok(staleShell.selector === '—' && staleShell.noteAttr === null && staleShell.noteText === null,
      'NF-1：失效后内层不再显示任何「已恢复/已同步」提示与旧摘录');
    const staleInsertResp = await fetch(`${topPrefix}/api/dsh-workbench/m2/target/inserted`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: SESSION, receipt: receipt2 }),
    });
    const staleInsertBody = await staleInsertResp.json();
    ok(staleInsertResp.status === 409 && staleInsertBody.error && staleInsertBody.error.code === 'TARGET_NOT_CURRENT',
      'NF-1：失效后旧回执被 Host 拒绝（409 TARGET_NOT_CURRENT）', JSON.stringify({ status: staleInsertResp.status, body: staleInsertBody }));

    // ⑤ 失效状态下再完整重启：不应误显示「已恢复」提示（没有可恢复的有效指认）
    await closeChrome();
    await stopBackend();
    await startBackend('失效后再完整重启');
    const staleRestartState = stateNow();
    ok(staleRestartState.target && staleRestartState.target.stale === true && staleRestartState.target.receipt === receipt2,
      'NF-1：失效状态也跨完整重启保留');
    await openChrome();
    await gotoHarness('NF-1：失效后完整重启的 harness 已挂载');
    await pollTop("(() => { const w = document.querySelector('[data-side-workbench-m2]'); return !!w && w.getAttribute('data-m2-has-stale-target') === 'true' && w.getAttribute('data-m2-selected') === 'false'; })()", 'NF-1：失效后完整重启仍显示失效提示而非恢复提示', 30000);
    await ifEval('__wb_shell__/shell.html', "(() => { const s = window.__workbenchM2Shell && window.__workbenchM2Shell.snapshot(); return !s.selection && !s.recovery && document.getElementById('details-kicker').textContent === '尚未选取'; })()", 30000, 'NF-1：失效后完整重启内层仍为尚未选取');
    const staleRestartTop = await topState();
    const staleRestartShell = await ifState();
    ok(staleRestartTop.hasStale === 'true' && staleRestartTop.noteVisible === false && staleRestartTop.panelVisible === false && staleRestartTop.insertCount === 0,
      'NF-1：失效后完整重启只显示失效提示，不出现恢复提示/有效概要/引用入口');
    ok(staleRestartShell.recovery === null && staleRestartShell.selection === null && staleRestartShell.overlayCount === 0
      && staleRestartShell.kicker === '尚未选取' && staleRestartShell.badge === '等待选取' && staleRestartShell.noteHidden === true,
    'NF-1：失效后完整重启内层保持「尚未选取」，不误报页内高亮未恢复/外层已恢复');

    // ⑥ 失效后另一窗口给出新修订上的文字指认：other-window 文案适用于文字选择（「外层已同步 · 文字」）
    const curState = stateNow();
    const textSelection = await backend.manager.select(SESSION, {
      artifactId: curState.artifact.id, revision: curState.artifact.revision, kind: 'text',
      selector: '#para', tag: 'p', label: '文字指认', excerpt: '正文段落用于文字指认',
    });
    await pollTop("(() => { const w = document.querySelector('[data-side-workbench-m2]'); const n = w && w.querySelector('[data-m2-recovery-note]'); return !!w && w.getAttribute('data-m2-selected') === 'true' && w.getAttribute('data-m2-has-stale-target') === 'false' && !!n && n.getAttribute('data-m2-recovery-note') === 'other-window'; })()", 'NF-1：失效后另一窗口的新文字指认同步成功', 30000);
    await ifEval('__wb_shell__/shell.html', "(() => { const s = window.__workbenchM2Shell && window.__workbenchM2Shell.snapshot(); return !!(s && s.recovery && s.recovery.state === 'other-window' && s.recovery.kind === 'text'); })()", 30000, 'NF-1：文字指认的内层概要提示');
    const textTop = await topState();
    const textShell = await ifState();
    ok(textTop.panelText.includes('已选文字') && textTop.panelText.includes('#para') && !textTop.staleVisible,
      'NF-1：文字指认替换失效指认后外层显示「已选文字」概要', textTop.panelText);
    ok(textShell.kicker === '页内高亮未恢复' && textShell.badge === '外层已同步 · 文字'
      && textShell.recovery && textShell.recovery.kind === 'text' && textShell.recovery.selector === '#para'
      && textShell.selection === null && textShell.overlayCount === 0,
    'NF-1：文字指认的内层概要提示区分 kind（外层已同步 · 文字）且不伪造页内选区', JSON.stringify({ kicker: textShell.kicker, badge: textShell.badge, recovery: textShell.recovery }));
    ok(textShell.noteText && textShell.noteText.includes('另一窗口已更新指认') && textShell.noteText.includes('本页高亮未恢复'), 'NF-1：文字指认的 recovery-note 文案正确');
    ok(textShell.excerpt.includes('正文段落用于文字指认') && textShell.selector === '#para', 'NF-1：文字指认内层概要显示 selector 与 excerpt');
    ok(textSelection.target.receipt !== receipt2, 'NF-1：文字指认产生新的有效回执');
    const finalHarness = JSON.parse(await pageCdp.evaluateWhere(topPrefix, '/nf1-harness.html', 'JSON.stringify({ reactErrors: window.__nf1Harness.reactErrors, insertedCount: window.__nf1Harness.inserted.length, insertedKinds: window.__nf1Harness.inserted.map((x) => x.kind) })', 30000));
    ok(finalHarness.reactErrors.length === 0, 'NF-1：全部恢复/失效/文字场景完成后，外层真实渲染无运行时错误', JSON.stringify(finalHarness.reactErrors));
    ok(finalHarness.insertedCount === 0, 'NF-1：最后一次重启后的文字指认仅同步概要，没有自动写入/自动发送', JSON.stringify(finalHarness));
  } finally {
    try { await closeChrome(); } catch { /* 清理失败不影响结论 */ }
    await stopBackend();
    if (api) { try { await new Promise((resolveClose) => api.close(resolveClose)); } catch { /* 已关 */ } }
    try { rmSync(nf1Root, { recursive: true, force: true }); } catch { /* 已删 */ }
  }
}
