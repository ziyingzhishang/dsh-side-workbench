#!/usr/bin/env node
// 共享案台 M6a · Host 写回/撤销验收：真实 M2Manager + 临时 storage fake + 真实临时目录。
// 不启动 DSH、不调用模型、不需要 Chrome。覆盖精确写回、全部拒绝不改文件、引用资源冲突、
// 立即版本提交、原子/权限、undo/冲突/二次拒绝/新写回替换旧凭据/重启恢复/存储写失败边界。

import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync, statSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { M2Manager } from './lib/m2-manager.js';
import { ERROR_CODES } from './vendor/workbench-core/index.js';
import {
  WRITEBACK_LIMITS, WRITEBACK_CODES, normalizeWritebackEdits, applyTextEdits,
  encodeUtf8Strict, atomicReplaceEntry, publicWriteback, isValidWritebackId,
} from './lib/m6-writeback.js';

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
const throwsCode = async (fn, code, label) => {
  let err = null;
  try { await fn(); } catch (e) { err = e; }
  ok(Boolean(err), label, '期望抛错但没有');
  eq(err && err.code, code, `${label} 的错误码`);
  return err;
};

// 与 verify-m2 / verify-m4b-core 相同的严格存储 fake；faults.putTable 可注入单表写失败。
function createMemoryFacility() {
  const data = { sessions: new Map(), workbenches: new Map() };
  const faults = { putTable: null, putCallCount: new Map(), failPutWhen: null };
  let opened = false;
  return {
    data,
    faults,
    async open(spec) {
      if (opened) throw Object.assign(new Error('already open'), { code: 'already-open' });
      const tables = {};
      for (const name of Object.keys(spec.tables)) {
        const map = data[name] || (data[name] = new Map());
        for (const [key, value] of [...map.entries()]) {
          try { spec.tables[name].valueSchema.parse(value); }
          catch (err) { throw Object.assign(new Error(`invalid record in ${name}/${key}: ${err.message}`), { code: 'invalid-record', cause: err }); }
        }
        const schema = spec.tables[name].valueSchema;
        tables[name] = {
          get(key) { const v = map.get(key); return v === undefined ? undefined : structuredClone(v); },
          entries() { return [...map.entries()].map(([k, v]) => [k, structuredClone(v)])[Symbol.iterator](); },
          keys() { return map.keys(); },
          get size() { return map.size; },
          async put(key, value) {
            const callNo = (faults.putCallCount.get(name) || 0) + 1;
            faults.putCallCount.set(name, callNo);
            const fail = faults.putTable === name || (typeof faults.failPutWhen === 'function' && faults.failPutWhen(name, callNo));
            if (fail) throw Object.assign(new Error('storage write fault'), { code: 'STORAGE_WRITE' });
            schema.parse(value); map.set(key, structuredClone(value));
          },
          async delete(key) { return map.delete(key); },
        };
      }
      opened = true;
      return { name: spec.name, table(name) { return tables[name]; }, async close() { opened = false; } };
    },
  };
}

const ROOT = mkdtempSync(join(tmpdir(), 'wb-m6-writeback-'));
const SESSION = 'm6-writeback';
const envs = [];

function makeEnv() {
  const dir = mkdtempSync(join(ROOT, 'case-'));
  const env = { dir, historyRoot: join(dir, 'history'), facility: createMemoryFacility(), managers: [] };
  envs.push(env);
  return env;
}

async function startManager(env, { now } = {}) {
  const manager = new M2Manager({
    storageFacility: env.facility, port: 0, historyRoot: env.historyRoot, versionIdleMs: 60000,
    ...(now ? { now } : {}),
  });
  await manager.init();
  env.managers.push(manager);
  return manager;
}

const PAGE = (title) => '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>M6 写回验收</title>'
  + '<link rel="stylesheet" href="app.css"></head><body>'
  + `<h1 id="hero">${title}</h1><p class="a">第一段唯一文本</p><p class="b">第二段</p>`
  + '<script src="app.js"></script></body></html>';

function writePage(env, { title = '标题 A', css = 'body{color:#000;}', js = 'window.__m6=1;' } = {}) {
  writeFileSync(join(env.dir, 'app.css'), css);
  writeFileSync(join(env.dir, 'app.js'), js);
  writeFileSync(join(env.dir, 'index.html'), PAGE(title));
}

async function boot({ now } = {}) {
  const env = makeEnv();
  writePage(env);
  const manager = await startManager(env, { now });
  const presented = await manager.present({ sessionId: SESSION, cwd: env.dir, path: join(env.dir, 'index.html'), title: 'M6 写回验收' });
  const h = { env, manager, artifactId: presented.artifactId, baseRevision: presented.revision };
  h.entry = () => readFileSync(join(env.dir, 'index.html'));
  h.entryText = () => h.entry().toString('utf8');
  h.css = () => readFileSync(join(env.dir, 'app.css')).toString('utf8');
  h.js = () => readFileSync(join(env.dir, 'app.js')).toString('utf8');
  h.state = () => h.manager.state(SESSION);
  h.record = () => h.env.facility.data.workbenches.get(h.artifactId);
  return h;
}

const H1_OLD = '<h1 id="hero">标题 A</h1>';
const H1_NEW = '<h1 id="hero">改后标题</h1>';

// ———————————————————— 1. 纯函数 ————————————————————
function testPureFunctions() {
  eq(WRITEBACK_LIMITS.maxEdits, 8, 'WRITEBACK_LIMITS.maxEdits');
  eq(WRITEBACK_LIMITS.maxEntryBytes, 4 * 1024 * 1024, 'WRITEBACK_LIMITS.maxEntryBytes');

  const n = normalizeWritebackEdits([{ oldText: 'a', newText: 'b' }]);
  eq(n.edits.length, 1, 'normalize 合法单条');
  ok(isValidWritebackId('wbk-' + 'ab'.repeat(12)), 'isValidWritebackId 合法');
  ok(!isValidWritebackId('nope'), 'isValidWritebackId 非法');

  // 非数组/空/超限/形状/空 oldText
  for (const [raw, code] of [
    [null, WRITEBACK_CODES.INVALID_EDITS], [[], WRITEBACK_CODES.INVALID_EDITS],
    [new Array(9).fill({ oldText: 'x', newText: 'y' }), WRITEBACK_CODES.INVALID_EDITS],
    [[{ oldText: 'x' }], WRITEBACK_CODES.INVALID_EDITS],
    [[{ oldText: '', newText: 'x' }], WRITEBACK_CODES.INVALID_EDITS],
  ]) {
    let err = null; try { normalizeWritebackEdits(raw); } catch (e) { err = e; }
    ok(err && err.code === code, 'normalize 拒绝非法 edits');
  }

  eq(applyTextEdits('hello world', [{ oldText: 'world', newText: 'there' }]), 'hello there', 'applyTextEdits 精确替换');
  eq(applyTextEdits('aXc', [{ oldText: 'X', newText: 'b' }]), 'abc', 'applyTextEdits 中间替换');
  eq(applyTextEdits('abc', [{ oldText: 'abc', newText: '' }]), '', 'applyTextEdits 删除为剩余切片');

  let err = null; try { applyTextEdits('aa', [{ oldText: 'a', newText: 'b' }]); } catch (e) { err = e; }
  ok(err && err.code === WRITEBACK_CODES.INVALID_EDITS, 'oldText 不唯一拒绝');
  err = null; try { applyTextEdits('abc', [{ oldText: 'x', newText: 'b' }]); } catch (e) { err = e; }
  ok(err && err.code === WRITEBACK_CODES.INVALID_EDITS, 'oldText 缺失拒绝');
  err = null; try { applyTextEdits('abc', [{ oldText: 'a', newText: 'a' }]); } catch (e) { err = e; }
  ok(err && err.code === WRITEBACK_CODES.INVALID_EDITS, '无变化拒绝');

  ok(encodeUtf8Strict(Buffer.from('中文', 'utf8')).equals(Buffer.from('中文', 'utf8')), 'encodeUtf8Strict 合法 UTF-8 通过');
  err = null; try { encodeUtf8Strict(Buffer.from([0xff, 0xfe, 0x41])); } catch (e) { err = e; }
  ok(err && err.code === WRITEBACK_CODES.UNSUPPORTED_ENCODING, 'encodeUtf8Strict 非法 UTF-8 拒绝');

  // atomicReplaceEntry 原子替换 + 权限保留
  const tdir = mkdtempSync(join(ROOT, 'pure-'));
  const target = join(tdir, 'out.txt');
  writeFileSync(target, 'old', { mode: 0o644 });
  atomicReplaceEntry(target, Buffer.from('new', 'utf8'), 0o644);
  eq(readFileSync(target, 'utf8'), 'new', 'atomicReplaceEntry 写入');
  eq(statSync(target).mode & 0o777, 0o644, 'atomicReplaceEntry 保留权限 644');
  chmodSync(target, 0o600);
  atomicReplaceEntry(target, Buffer.from('x', 'utf8'), 0o600);
  eq(statSync(target).mode & 0o777, 0o600, 'atomicReplaceEntry 保留权限 600');
  rmSync(tdir, { recursive: true, force: true });

  eq(publicWriteback(null).canUndo, false, 'publicWriteback(null) 不可撤销');
  const created = '2026-01-01T00:00:00.000Z';
  const pub = publicWriteback({ schemaVersion: 1, last: { id: 'wbk-' + 'ab'.repeat(12), noteId: 'n-1', status: 'applied', fromRevision: 'rv-1', toRevision: 'rv-2', createdAt: created, undoneAt: null, entryName: 'index.html', mode: 0o644, beforeBytes: 'eA==' } });
  ok(pub.canUndo === true && pub.last.id.startsWith('wbk-') && pub.last.noteId === 'n-1' && pub.last.createdAt === created,
    'publicWriteback 公开形状含 noteId/createdAt');
  ok(!('mode' in pub.last) && !('beforeBytes' in pub.last) && !('entryName' in pub.last), 'publicWriteback 公开形状不含 mode/beforeBytes/entryName');
}

// ———————————————————— 2. 精确写回 ————————————————————
async function testExactWriteback() {
  const h = await boot();
  const { manager, artifactId: id } = h;
  const beforeCss = h.css();
  const beforeJs = h.js();

  const r = await manager.applyWriteback(SESSION, id, {
    baseRevision: h.baseRevision,
    noteId: 'n-1',
    edits: [{ oldText: H1_OLD, newText: H1_NEW }],
  });
  ok(r.ok === true && r.revision !== h.baseRevision, 'applyWriteback 成功且出新修订');
  eq(r.artifactId, id, 'applyWriteback 返回 artifactId');
  ok(isValidWritebackId(r.writeback.last.id), 'applyWriteback 返回可撤销 writebackId');
  eq(r.writeback.canUndo, true, 'apply 后 canUndo=true');
  eq(r.writeback.last.noteId, 'n-1', 'apply 后 writeback.last.noteId 回传');
  eq(typeof r.writeback.last.createdAt, 'string', 'apply 后 createdAt 为 ISO 字符串');
  eq(r.writeback.last.status, 'applied', 'apply 后 status=applied');

  ok(h.entryText().includes('<h1 id="hero">改后标题</h1>'), '入口字节被精确替换');
  ok(!h.entryText().includes('<h1 id="hero">标题 A</h1>'), '旧入口文本被替换');
  eq(h.css(), beforeCss, '引用 CSS 未变');
  eq(h.js(), beforeJs, '引用 JS 未变');

  const s = h.state();
  eq(s.artifact.revision, r.revision, 'state.artifact.revision 更新为写回后修订');
  eq(s.writeback.canUndo, true, 'state.writeback.canUndo');
  eq(s.writeback.last.id, r.writeback.last.id, 'state.writeback.last.id 与返回一致');
  eq(s.writeback.last.noteId, 'n-1', 'state.writeback.last.noteId 与返回一致');
  const rec = h.record();
  eq(rec.versions.pending, null, '写回后版本 pending 立即清空');
  const vers = s.artifact.versions.items;
  ok(vers.length >= 2 && vers[vers.length - 1].revision === r.revision, '新修订立即提交为新版本');
  eq(rec.writeback.schemaVersion, 1, '凭据落盘含 schemaVersion=1');
  eq(rec.writeback.last.status, 'applied', '凭据落盘 last.status=applied');
  eq(typeof rec.writeback.last.createdAt, 'string', '凭据落盘 createdAt 为 ISO 字符串');
}

// ———————————————————— 3. 各类拒绝且不改文件 ————————————————————
async function testRejections() {
  const h = await boot();
  const { manager, artifactId: id } = h;
  const before = h.entryText();

  // oldText 不唯一
  await throwsCode(() => manager.applyWriteback(SESSION, id, {
    baseRevision: h.baseRevision, noteId: 'n-1', edits: [{ oldText: '<p', newText: '<div' }],
  }), WRITEBACK_CODES.INVALID_EDITS, 'oldText 不唯一拒绝');
  // oldText 缺失
  await throwsCode(() => manager.applyWriteback(SESSION, id, {
    baseRevision: h.baseRevision, noteId: 'n-1', edits: [{ oldText: '不存在的片段', newText: 'x' }],
  }), WRITEBACK_CODES.INVALID_EDITS, 'oldText 缺失拒绝');
  // 无变化
  await throwsCode(() => manager.applyWriteback(SESSION, id, {
    baseRevision: h.baseRevision, noteId: 'n-1', edits: [{ oldText: '标题 A', newText: '标题 A' }],
  }), WRITEBACK_CODES.INVALID_EDITS, '无变化拒绝');
  // edits 非法
  await throwsCode(() => manager.applyWriteback(SESSION, id, {
    baseRevision: h.baseRevision, noteId: 'n-1', edits: 'not-array',
  }), WRITEBACK_CODES.INVALID_EDITS, 'edits 非法拒绝');
  // 超限
  await throwsCode(() => manager.applyWriteback(SESSION, id, {
    baseRevision: h.baseRevision, noteId: 'n-1', edits: [{ oldText: '标题 A', newText: 'y'.repeat(WRITEBACK_LIMITS.maxNewChars + 1) }],
  }), WRITEBACK_CODES.INVALID_EDITS, 'newText 超限拒绝');
  // base 与 artifact.revision 不符
  await throwsCode(() => manager.applyWriteback(SESSION, id, {
    baseRevision: 'rv-' + '0'.repeat(64), noteId: 'n-1', edits: [{ oldText: '标题 A', newText: 'x' }],
  }), WRITEBACK_CODES.BASE_STALE, 'baseRevision 与当前修订不符拒绝');
  // 非当前成果
  await throwsCode(() => manager.applyWriteback(SESSION, 'wb-ffffffffffff', {
    baseRevision: h.baseRevision, noteId: 'n-1', edits: [{ oldText: '标题 A', newText: 'x' }],
  }), ERROR_CODES.TARGET_NOT_CURRENT, '非当前成果拒绝');
  // 缺失/空/超长 noteId
  await throwsCode(() => manager.applyWriteback(SESSION, id, {
    baseRevision: h.baseRevision, edits: [{ oldText: '标题 A', newText: 'x' }],
  }), ERROR_CODES.INVALID_ARGUMENT, '缺失 noteId 拒绝');
  await throwsCode(() => manager.applyWriteback(SESSION, id, {
    baseRevision: h.baseRevision, noteId: '', edits: [{ oldText: '标题 A', newText: 'x' }],
  }), ERROR_CODES.INVALID_ARGUMENT, '空 noteId 拒绝');
  await throwsCode(() => manager.applyWriteback(SESSION, id, {
    baseRevision: h.baseRevision, noteId: 'x'.repeat(129), edits: [{ oldText: '标题 A', newText: 'x' }],
  }), ERROR_CODES.INVALID_ARGUMENT, '超长 noteId 拒绝');

  eq(h.entryText(), before, '全部拒绝后入口文件未变');
  eq(h.record().writeback, undefined, '全部拒绝后无凭据落盘');
}

// ———————————————————— 4. 引用资源变化导致 base stale ————————————————————
async function testReferencedResourceConflict() {
  const h = await boot();
  const { manager, artifactId: id } = h;
  // 外部改引用 CSS（不触发 manager 测量），最新真实 revision 与 baseRevision 不符。
  writeFileSync(join(h.env.dir, 'app.css'), 'body{color:#fff;}');
  await throwsCode(() => manager.applyWriteback(SESSION, id, {
    baseRevision: h.baseRevision, noteId: 'n-1', edits: [{ oldText: '标题 A', newText: 'x' }],
  }), WRITEBACK_CODES.BASE_STALE, '引用 CSS 变化致 base stale 拒绝');
  eq(h.record().writeback, undefined, '引用冲突拒绝后无凭据');
}

// ———————————————————— 5. 非法 UTF-8 入口拒绝 ————————————————————
async function testInvalidUtf8() {
  const h = await boot();
  const { manager, artifactId: id } = h;
  const invalidBytes = Buffer.from([0x3c, 0xff, 0xfe, 0x3e]);
  writeFileSync(join(h.env.dir, 'index.html'), invalidBytes);
  // 直接写坏入口后，真实 revision 已变；先用 refresh 让 artifact.revision 对齐，再以坏内容为 base。
  await manager.refreshArtifact(SESSION, id);
  const rev = h.state().artifact.revision;
  await throwsCode(() => manager.applyWriteback(SESSION, id, {
    baseRevision: rev, noteId: 'n-1', edits: [{ oldText: 'x', newText: 'y' }],
  }), WRITEBACK_CODES.UNSUPPORTED_ENCODING, '非法 UTF-8 入口拒绝');
  eq(h.entry().equals(invalidBytes), true, '非法 UTF-8 拒绝后入口字节未变');
}

// ———————————————————— 6. undo 恢复 before bytes ————————————————————
async function testUndoRestores() {
  const h = await boot();
  const { manager, artifactId: id } = h;
  const beforeText = h.entryText();
  const r = await manager.applyWriteback(SESSION, id, {
    baseRevision: h.baseRevision, noteId: 'n-1', edits: [{ oldText: H1_OLD, newText: H1_NEW }],
  });
  const wid = r.writeback.last.id;
  const u = await manager.undoWriteback(SESSION, id, { writebackId: wid });
  ok(u.ok === true, 'undo 成功');
  eq(u.revision, h.baseRevision, 'undo 后修订回到 fromRevision');
  eq(h.entryText(), beforeText, 'undo 恢复 before 入口字节');
  eq(h.record().writeback.last.status, 'undone', 'undo 后凭据 last.status=undone');
  eq(h.record().writeback.last.undoneAt !== null, true, 'undo 后记录 undoneAt');
  eq(typeof h.record().writeback.last.undoneAt, 'string', 'undo 后 undoneAt 为 ISO 字符串');
  const s = h.state();
  eq(s.writeback.canUndo, false, 'undo 后 state.writeback.canUndo=false');
  eq(s.writeback.last.status, 'undone', 'undo 后 state.writeback.last.status=undone');
}

// ———————————————————— 7. undo 冲突/二次/错误 id/缺凭据 ————————————————————
async function testUndoRejections() {
  const h = await boot();
  const { manager, artifactId: id } = h;
  // 无凭据直接撤销
  await throwsCode(() => manager.undoWriteback(SESSION, id, { writebackId: 'wbk-' + 'ab'.repeat(12) }), WRITEBACK_CODES.NO_UNDO, '无凭据撤销拒绝');

  const r = await manager.applyWriteback(SESSION, id, {
    baseRevision: h.baseRevision, noteId: 'n-1', edits: [{ oldText: H1_OLD, newText: H1_NEW }],
  });
  const wid = r.writeback.last.id;
  const afterApply = h.entryText();

  // 错误 writebackId
  await throwsCode(() => manager.undoWriteback(SESSION, id, { writebackId: 'wbk-' + 'cd'.repeat(12) }), WRITEBACK_CODES.NO_UNDO, '错误 writebackId 拒绝');
  // 外部修改入口 → 冲突，不改凭据
  writeFileSync(join(h.env.dir, 'index.html'), PAGE('外部改动了'));
  await throwsCode(() => manager.undoWriteback(SESSION, id, { writebackId: wid }), WRITEBACK_CODES.CONFLICT, '撤销前外部改入口冲突拒绝');
  eq(h.record().writeback.last.status, 'applied', '冲突拒绝后凭据仍为 applied');

  // 恢复正常后 undo，再二次 undo 拒绝
  writeFileSync(join(h.env.dir, 'index.html'), afterApply);
  await manager.refreshArtifact(SESSION, id);
  const u = await manager.undoWriteback(SESSION, id, { writebackId: wid });
  eq(u.ok, true, '恢复后 undo 成功');
  await throwsCode(() => manager.undoWriteback(SESSION, id, { writebackId: wid }), WRITEBACK_CODES.NO_UNDO, '二次 undo 拒绝（已 undone）');
}

// ———————————————————— 8. 新 apply 替换旧凭据 ————————————————————
async function testNewApplyReplacesCredential() {
  const h = await boot();
  const { manager, artifactId: id } = h;
  const r1 = await manager.applyWriteback(SESSION, id, {
    baseRevision: h.baseRevision, noteId: 'n-1', edits: [{ oldText: H1_OLD, newText: '<h1 id="hero">标题 B</h1>' }],
  });
  const r2 = await manager.applyWriteback(SESSION, id, {
    baseRevision: r1.revision, noteId: 'n-2', edits: [{ oldText: '<h1 id="hero">标题 B</h1>', newText: '<h1 id="hero">标题 C</h1>' }],
  });
  ok(r2.ok === true && r2.writeback.last.id !== r1.writeback.last.id, '第二次 apply 成功且换新凭据');
  ok(h.entryText().includes('标题 C'), '第二次写回生效');
  eq(h.record().writeback.last.id, r2.writeback.last.id, '落盘凭据替换为新凭据');
  eq(h.record().writeback.last.noteId, 'n-2', '新凭据 noteId 更新');
  eq(h.record().writeback.last.fromRevision, r1.revision, '新凭据 fromRevision 指向第二次 base');
  // 旧凭据失效
  await throwsCode(() => manager.undoWriteback(SESSION, id, { writebackId: r1.writeback.last.id }), WRITEBACK_CODES.NO_UNDO, '旧凭据已失效拒绝');
}

// ———————————————————— 9. 重新初始化 manager 后凭据仍在且能 undo ————————————————————
async function testRestartPersistence() {
  const h = await boot();
  const { env, manager, artifactId: id } = h;
  const beforeText = h.entryText();
  const r = await manager.applyWriteback(SESSION, id, {
    baseRevision: h.baseRevision, noteId: 'n-1', edits: [{ oldText: H1_OLD, newText: H1_NEW }],
  });
  const wid = r.writeback.last.id;
  await manager.dispose();

  // 用同一个 facility 重新建 manager（模拟重启恢复）
  const manager2 = await startManager(env);
  const h2 = { ...h, manager: manager2 };
  const s = h2.state();
  eq(s.writeback.canUndo, true, '重启后 writeback.canUndo=true');
  eq(s.writeback.last.id, wid, '重启后凭据 id 仍在');
  eq(s.writeback.last.noteId, 'n-1', '重启后凭据 noteId 仍在');
  const u = await manager2.undoWriteback(SESSION, id, { writebackId: wid });
  eq(u.ok, true, '重启后 undo 成功');
  eq(h.entryText(), beforeText, '重启后 undo 恢复 before 字节');
}

// ———————————————————— 10. 存储写失败边界（入口原子替换后 _put 失败 → best-effort 回滚） ————————————————————
async function testPutFailureBoundary() {
  // 10a. workbenches _put 失败：入口回滚到写前、workbench 无凭据、内存未注入。
  {
    const h = await boot();
    const { env, manager, artifactId: id } = h;
    const beforeText = h.entryText();
    env.facility.faults.putTable = 'workbenches';
    let err = null;
    try {
      await manager.applyWriteback(SESSION, id, {
        baseRevision: h.baseRevision, noteId: 'n-1', edits: [{ oldText: H1_OLD, newText: H1_NEW }],
      });
    } catch (e) { err = e; }
    env.facility.faults.putTable = null;

    ok(err && err.code === 'STORAGE_WRITE', 'workbenches 写失败抛 STORAGE_WRITE');
    eq(h.entryText(), beforeText, 'workbenches 写失败后入口回滚到写前字节');
    eq(h.record().writeback, undefined, 'workbenches 写失败后 workbench 无凭据');
    eq(h.state().writeback.canUndo, false, 'workbenches 写失败后 canUndo=false');
    eq(h.state().artifact.revision, h.baseRevision, 'workbenches 写失败后 artifact.revision 仍为写前');
  }

  // 10b. sessions _put 失败（workbenches 已成功落盘）：入口与 workbench 持久化均回滚到写前。
  {
    const h = await boot();
    const { env, manager, artifactId: id } = h;
    const beforeText = h.entryText();
    env.facility.faults.putTable = 'sessions';
    let err = null;
    try {
      await manager.applyWriteback(SESSION, id, {
        baseRevision: h.baseRevision, noteId: 'n-1', edits: [{ oldText: H1_OLD, newText: H1_NEW }],
      });
    } catch (e) { err = e; }
    env.facility.faults.putTable = null;

    ok(err && err.code === 'STORAGE_WRITE', 'sessions 写失败抛 STORAGE_WRITE');
    eq(h.entryText(), beforeText, 'sessions 写失败后入口回滚到写前字节');
    eq(h.record().writeback, undefined, 'sessions 写失败后 workbench 持久化回滚（无凭据）');
    eq(h.record().versions.pending, null, 'sessions 写失败后版本线回到写前（无 pending）');
    eq(h.state().writeback.canUndo, false, 'sessions 写失败后 canUndo=false');
    eq(h.state().artifact.revision, h.baseRevision, 'sessions 写失败后 artifact.revision 仍为写前');
  }

  // 10c. 补偿自身失败（sessions 失败 + workbenches 第 2 次写也失败）：错误明示「补偿失败」，不假称未写。
  {
    const h = await boot();
    const { env, manager, artifactId: id } = h;
    env.facility.faults.putCallCount.clear();
    env.facility.faults.failPutWhen = (table, callNo) => table === 'sessions' || (table === 'workbenches' && callNo >= 2);
    let err = null;
    try {
      await manager.applyWriteback(SESSION, id, {
        baseRevision: h.baseRevision, noteId: 'n-1', edits: [{ oldText: H1_OLD, newText: H1_NEW }],
      });
    } catch (e) { err = e; }
    env.facility.faults.failPutWhen = null;
    env.facility.faults.putCallCount.clear();

    ok(err && err.code === 'STORAGE_WRITE', '补偿失败仍抛 STORAGE_WRITE');
    ok(err && /补偿失败/.test(err.message), '补偿失败时错误消息明示「补偿失败」');
    ok(err && /已变更/.test(err.message), '补偿失败时错误消息标注入口已变更，不假称未写');
  }

  // 10d. undo 的持久化失败：入口回滚到 toRevision（写回后内容），workbench/内存均回到 undo 前。
  {
    const h = await boot();
    const { env, manager, artifactId: id } = h;
    const r = await manager.applyWriteback(SESSION, id, {
      baseRevision: h.baseRevision, noteId: 'n-1', edits: [{ oldText: H1_OLD, newText: H1_NEW }],
    });
    const wid = r.writeback.last.id;
    const afterApplyText = h.entryText();
    env.facility.faults.putTable = 'workbenches';
    let err = null;
    try {
      await manager.undoWriteback(SESSION, id, { writebackId: wid });
    } catch (e) { err = e; }
    env.facility.faults.putTable = null;

    ok(err && err.code === 'STORAGE_WRITE', 'undo workbenches 写失败抛 STORAGE_WRITE');
    eq(h.entryText(), afterApplyText, 'undo 写失败后入口回滚到 toRevision（写回后内容）');
    eq(h.record().writeback.last.status, 'applied', 'undo 写失败后 workbench 凭据仍为 applied');
    eq(h.state().writeback.canUndo, true, 'undo 写失败后 canUndo 仍为 true');
    eq(h.state().artifact.revision, r.revision, 'undo 写失败后 artifact.revision 仍为 toRevision');
  }
}

// ———————————————————— 运行 ————————————————————
try {
  testPureFunctions();
  await testExactWriteback();
  await testRejections();
  await testReferencedResourceConflict();
  await testInvalidUtf8();
  await testUndoRestores();
  await testUndoRejections();
  await testNewApplyReplacesCredential();
  await testRestartPersistence();
  await testPutFailureBoundary();
} finally {
  for (const env of envs) { for (const m of env.managers) { try { await m.dispose(); } catch { /* 忽略 */ } } }
  rmSync(ROOT, { recursive: true, force: true });
}

if (process.exitCode) {
  console.error(`\n❌ M6 写回验收失败（通过 ${passed} 项后失败）`);
} else {
  console.log(`\n✅ M6 Host 写回/撤销验收通过（${passed} 项断言）`);
}
