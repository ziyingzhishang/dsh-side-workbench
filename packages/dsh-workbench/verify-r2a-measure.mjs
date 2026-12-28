// 共享案台 R2-2 验证：测量预算/异步缓存 + 只读文件服务流式化。
// 覆盖 ADR-004 D5：单文件 32MiB / 总量 128MiB / 文件 256 / HTTP 8MiB；超限不读内容；
// 部分可用与 skipped；缓存命中/失效；8 成果同目录只重读必要文件；revision 与旧算法兼容；
// 异步不阻塞；HTTP >8MiB 413、合规流式、HEAD/安全头/CSP、入口 HTML 流式注入桥。
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync,
  openSync, ftruncateSync, closeSync, utimesSync, statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { createReadStream } from 'node:fs';
import { performance, monitorEventLoopDelay } from 'node:perf_hooks';
import { M2Manager, M2_HOST_CODES } from './lib/m2-manager.js';
import { M2Server, MAX_FILE_RESPONSE_BYTES } from './lib/m2-server.js';
import { measureArtifact, MeasurementCache, MEASURE_BUDGET, resolveMeasureBudget } from './lib/m2-measure.js';
import { makeRevisionId } from './vendor/workbench-core/revision.js';

const MiB = 1024 * 1024;
let passed = 0;
const ok = (cond, label, detail) => {
  if (!cond) { console.error('❌ ' + label + (detail ? '\n   ' + detail : '')); process.exitCode = 1; throw new Error(label); }
  passed += 1;
  if (process.env.VERBOSE) console.log('✅ ' + label);
};
const eq = (a, b, label) => ok(a === b, label, `期望 ${JSON.stringify(b)} 实际 ${JSON.stringify(a)}`);
const rejects = async (fn, label) => {
  let err = null;
  try { await fn(); } catch (e) { err = e; }
  ok(Boolean(err), label, '未抛错');
  return err;
};

function memoryFacility() {
  const data = { sessions: new Map(), workbenches: new Map() };
  return {
    data,
    async open(spec) {
      const tables = {};
      for (const name of Object.keys(spec.tables)) {
        const map = data[name] || (data[name] = new Map());
        tables[name] = {
          get(k) { return map.get(k); },
          entries() { return [...map.entries()][Symbol.iterator](); },
          keys() { return map.keys(); },
          get size() { return map.size; },
          async put(k, v) { map.set(k, structuredClone(v)); },
          async delete(k) { return map.delete(k); },
          async deleteMany(ks) { let n = 0; for (const k of ks) if (map.delete(k)) n += 1; return n; },
          async update(k, fn) { const next = fn(structuredClone(map.get(k))); map.set(k, structuredClone(next)); return next; },
        };
      }
      return { name: spec.name, table(name) { return tables[name]; }, async close() {} };
    },
  };
}

function sparse(path, size) {
  const fd = openSync(path, 'w');
  try { ftruncateSync(fd, size); } finally { closeSync(fd); }
}
function write(path, text) { writeFileSync(path, text); }
function bump(path, ms = 2000) {
  const t = new Date(Date.now() + ms);
  utimesSync(path, t, t);
}
function request(port, { hostHeader, path, method = 'GET' }) {
  return new Promise((resolveReq, reject) => {
    const started = performance.now();
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: { host: hostHeader } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolveReq({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), elapsedMs: performance.now() - started }));
    });
    req.on('error', reject);
    req.end();
  });
}

const base = realpathSync(mkdtempSync(join(tmpdir(), 'wb-r2a-measure-')));
let activeServer = null;
let activeManager = null;
const managers = [];
try {
  // ============ 0. 预算常量与解析 ============
  eq(MEASURE_BUDGET.maxFileBytes, 32 * MiB, 'D5：单文件预算 32 MiB');
  eq(MEASURE_BUDGET.maxTotalBytes, 128 * MiB, 'D5：总预算 128 MiB');
  eq(MEASURE_BUDGET.maxFiles, 256, 'D5：文件数预算 256');
  eq(MAX_FILE_RESPONSE_BYTES, 8 * MiB, 'D5：HTTP 单文件响应预算 8 MiB');
  eq(resolveMeasureBudget().maxFileBytes, 32 * MiB, '默认预算解析');
  eq(resolveMeasureBudget({ chunkBytes: 4 * MiB }).chunkBytes, 256 * 1024, '读取窗口不得超过 256 KiB');
  eq(resolveMeasureBudget({ maxFiles: -3 }).maxFiles, 256, '非法预算覆盖回退默认');

  const hooks = {
    references: (abs, content) => {
      if (/\.html?$/i.test(abs)) return [...content.toString('utf8').matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
      return [];
    },
    resolveReference: (root, _base, raw) => join(root, raw),
  };
  const countStreams = () => {
    const opens = new Map();
    let opened = 0;
    const factory = (path, opts) => {
      opened += 1;
      opens.set(path, (opens.get(path) || 0) + 1);
      return createReadStream(path, opts);
    };
    return { factory, opens, get opened() { return opened; } };
  };

  // ============ 1. 单文件超限：不读内容，部分可用 ============
  const single = join(base, 'single'); mkdirSync(single);
  write(join(single, 'index.html'), '<!doctype html><img src="big.bin"><p>entry kept</p>');
  sparse(join(single, 'big.bin'), 33 * MiB);
  {
    const streams = countStreams();
    const m = await measureArtifact(join(single, 'index.html'), { ...hooks, streamFactory: streams.factory, cache: new MeasurementCache() });
    eq(m.state, 'partial', '单文件 33MiB：state=partial（入口仍可测量）');
    eq(m.reason, 'file-too-large', '单文件超限原因 file-too-large');
    eq(m.complete, false, '不完整测量 complete=false');
    eq(m.revision, null, '超预算不产生可写回 revision');
    eq(m.digest, null, '超预算 digest=null');
    ok(typeof m.partialDigest === 'string' && /^[0-9a-f]{64}$/.test(m.partialDigest), 'partialDigest 仅诊断用');
    eq(m.files.length, 1, '能测量的入口文件保留');
    eq(m.files[0].rel, 'index.html', '保留文件为入口');
    eq(m.skipped.length, 1, 'skipped 列出未测量文件');
    eq(m.skipped[0].rel, 'big.bin', 'skipped 文件正确');
    eq(m.skipped[0].reason, 'file-too-large', 'skipped 原因正确');
    eq(m.skipped[0].size, 33 * MiB, 'skipped 记录文件大小');
    eq(streams.opened, 1, '超限文件从未打开流（只读了入口）');
    ok(!streams.opens.has(join(single, 'big.bin')), '超限文件无 streamFactory 调用');
    eq(m.stats.bytesRead, m.files[0].content.length, 'bytesRead 只含已读入口');
    ok(typeof m.stats.durationMs === 'number' && m.stats.durationMs >= 0, 'stats 暴露测量耗时');
    ok(m.stats.skippedCount === 1 && m.stats.fileCount === 1, 'stats 暴露文件数与跳过数');
  }
  {
    // 入口自身超 32MiB：too-large 且只 stat 不读
    const hugeEntry = join(single, 'huge.html');
    sparse(hugeEntry, 33 * MiB);
    const streams = countStreams();
    const m = await measureArtifact(hugeEntry, { ...hooks, streamFactory: streams.factory });
    eq(m.state, 'too-large', '入口 >32MiB：state=too-large');
    eq(m.reason, 'file-too-large', '入口超限原因');
    eq(m.files.length, 0, '入口超限不保留文件');
    eq(m.revision, null, '入口超限无 revision');
    eq(streams.opened, 0, '入口超限不读内容（无流打开）');
  }

  // ============ 2. 总量 128 MiB：200MiB 夹具（入口 + 7×28MiB） ============
  const over = join(base, 'over'); mkdirSync(over);
  const overImgs = Array.from({ length: 7 }, (_, i) => `<img src="big-${i}.png">`).join('');
  write(join(over, 'index.html'), `<!doctype html>${overImgs}`);
  for (let i = 0; i < 7; i += 1) sparse(join(over, `big-${i}.png`), 28 * MiB);
  {
    const streams = countStreams();
    let noticeAt = null;
    let notice = null;
    let resolved = false;
    const ticks = [];
    const timer = setInterval(() => ticks.push(performance.now()), 5);
    const t0 = performance.now();
    const cache = new MeasurementCache();
    const p = measureArtifact(join(over, 'index.html'), {
      ...hooks, streamFactory: streams.factory, cache,
      onBudget: (info) => { notice = info; noticeAt = performance.now(); },
    });
    p.then(() => { resolved = true; }, () => {});
    ok(!resolved, '测量入口返回 Promise（不阻塞调用栈）');
    const m = await p;
    clearInterval(timer);
    const elapsed = performance.now() - t0;
    eq(m.state, 'partial', '200MiB 夹具：state=partial');
    eq(m.reason, 'total-budget-exceeded', '200MiB 夹具：总预算超限原因');
    eq(m.revision, null, '总预算超限无 revision');
    eq(m.files.length, 5, '200MiB 夹具：入口+4×28MiB 可测量文件保留');
    eq(m.skipped.length, 3, '200MiB 夹具：其余 3 个文件 skipped');
    ok(m.skipped.every((s) => s.reason === 'total-budget-exceeded'), '200MiB 夹具 skipped 原因均为 total-budget-exceeded');
    ok(m.totalBytes <= 128 * MiB, '测量总字节数不超过 128MiB', String(m.totalBytes));
    eq(m.stats.bytesRead, m.totalBytes, '读取字节数等于预算内已测文件大小');
    ok(m.stats.bytesRead < 128 * MiB, '200MiB 未读全（预算外 84MiB 未读）');
    eq(streams.opened, 5, '仅预算内 5 个文件打开流，3 个大文件未读');
    ok(notice && notice.reason === 'total-budget-exceeded', '主线程收到预算判定通知');
    ok(noticeAt !== null && noticeAt - t0 <= 50, `预算判定 ≤50ms 可见（实际 ${noticeAt === null ? 'N/A' : (noticeAt - t0).toFixed(1)}ms）`);
    ok(noticeAt !== null && elapsed >= noticeAt - t0, '最终测量在预算判定之后异步完成');
    ok(ticks.length >= 2, '读取期间事件循环持续让出（定时器仍触发）', `ticks=${ticks.length}`);
    // 缓存不得包含超限/跳过文件
    const stats = cache.stats();
    ok(stats.contentBytes <= MEASURE_BUDGET.contentCacheBytes, '缓存内容字节数受上限约束');
    ok(cache.get(join(over, 'big-6.png'), 'x') === null, '被 skipped 的超限文件未进入缓存');
  }

  // ============ 3. 文件数 256 ============
  const many = join(base, 'many'); mkdirSync(many);
  write(join(many, 'index.html'), `<!doctype html>${Array.from({ length: 300 }, (_, i) => `<img src="f-${i}.bin">`).join('')}`);
  for (let i = 0; i < 300; i += 1) write(join(many, `f-${i}.bin`), 'x');
  {
    const streams = countStreams();
    const m = await measureArtifact(join(many, 'index.html'), { ...hooks, streamFactory: streams.factory, cache: new MeasurementCache() });
    eq(m.state, 'partial', '300 引用：state=partial');
    eq(m.reason, 'file-count-exceeded', '300 引用：file-count-exceeded');
    eq(m.files.length, 256, '含入口最多测量 256 个文件');
    eq(m.skipped.length, 45, '其余 45 个被跳过');
    ok(m.skipped.every((s) => s.reason === 'file-count-exceeded'), '跳过原因均为 file-count-exceeded');
    eq(streams.opened, 256, '超出数量的文件不打开流');
    eq(m.revision, null, '数量超限无 revision');
  }

  // ============ 4. 28MiB 异步体感 + 事件循环延迟 ============
  const bench = join(base, 'bench'); mkdirSync(bench);
  write(join(bench, 'index.html'), '<!doctype html><img src="r1.bin"><img src="r2.bin"><img src="r3.bin">');
  for (const [name, mb] of [['r1.bin', 16], ['r2.bin', 8], ['r3.bin', 4]]) sparse(join(bench, name), mb * MiB);
  {
    const streams = countStreams();
    const h = monitorEventLoopDelay({ resolution: 10 });
    h.enable();
    const ticks = [];
    const timer = setInterval(() => ticks.push(1), 5);
    const t0 = performance.now();
    const m = await measureArtifact(join(bench, 'index.html'), { ...hooks, streamFactory: streams.factory, cache: new MeasurementCache() });
    const elapsed = performance.now() - t0;
    clearInterval(timer);
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
    h.disable();
    eq(m.state, 'ok', '28MiB 常规夹具测量成功');
    eq(m.revision, makeRevisionId(m.digest), '28MiB revision = rv-+digest');
    eq(m.files.length, 4, '28MiB 夹具含入口+3 资源');
    eq(m.stats.bytesRead, 28 * MiB + statSync(join(bench, 'index.html')).size, '28MiB 夹具读取字节数正确（入口 + 3 资源）');
    eq(streams.opened, 4, '28MiB 夹具每个文件只打开一次流');
    ok(ticks.length >= 2, '28MiB 异步测量期间事件循环让出', `ticks=${ticks.length}`);
    ok(h.count > 0, '事件循环延迟采样有效', `count=${h.count}`);
    ok(h.percentile(95) / 1e6 <= 20, `事件循环延迟 p95 ≤20ms（实际 ${(h.percentile(95) / 1e6).toFixed(1)}ms）`);
    ok(h.max / 1e6 < 50, `事件循环最大阻塞 <50ms（实际 ${(h.max / 1e6).toFixed(1)}ms）`);
    ok(elapsed >= 0, '统计测量耗时');
    if (process.env.VERBOSE) console.log(`   28MiB 测量耗时 ${elapsed.toFixed(1)}ms，事件循环 p95 ${(h.percentile(95) / 1e6).toFixed(1)}ms / max ${(h.max / 1e6).toFixed(1)}ms，ticks=${ticks.length}`);
  }

  // ============ 5. 缓存命中/失效 ============
  {
    const dir = join(base, 'cache'); mkdirSync(dir);
    write(join(dir, 'index.html'), '<!doctype html><link rel="stylesheet" href="site.css"><img src="app.js">');
    write(join(dir, 'site.css'), 'body{color:#111}');
    write(join(dir, 'app.js'), 'window.a=1;');
    const cache = new MeasurementCache();
    const streams = countStreams();
    const entry = join(dir, 'index.html');
    const run = () => measureArtifact(entry, { ...hooks, cache, streamFactory: streams.factory });
    const m1 = await run();
    eq(m1.state, 'ok', '缓存基线测量成功');
    eq(m1.stats.cacheMisses, 3, '首次测量 3 个 cache miss');
    eq(m1.stats.bytesRead, m1.totalBytes, '首次测量读取全部');
    const m2 = await run();
    eq(m2.revision, m1.revision, '缓存命中修订一致');
    eq(m2.stats.cacheHits, 3, '二次测量 3 个 cache hit');
    eq(m2.stats.bytesRead, 0, '缓存命中不重读内容');
    eq(m2.stats.filesRead, 0, '缓存命中 filesRead=0');
    ok(m2.stats.contentCacheHits === 3, '内容缓存命中计数');
    // 修改一个文件 → 仅它失效
    write(join(dir, 'app.js'), 'window.a=2;window.b=3;');
    bump(join(dir, 'app.js'));
    const m3 = await run();
    ok(m3.revision !== m2.revision, '文件变化后修订变化');
    const appRel = 'app.js';
    const newSize = statSync(join(dir, 'app.js')).size;
    eq(m3.stats.bytesRead, newSize, '仅变化的 app.js 被重新读取');
    eq(m3.stats.cacheHits, 2, '未变文件命中缓存');
    eq(m3.stats.cacheMisses, 1, '变化文件 miss');
    // 显式 invalidate
    ok(cache.invalidate(join(dir, 'site.css')), 'invalidate(path) 命中缓存');
    ok(!cache.invalidate(join(dir, 'site.css')), '重复 invalidate 返回 false');
    const m4 = await run();
    eq(m4.revision, m3.revision, '显式失效重读后修订不变');
    eq(m4.stats.bytesRead, statSync(join(dir, 'site.css')).size, 'invalidate 后只重读该文件');
    eq(m4.stats.cacheHits, 2, '其余文件仍命中');
    // 内容缓存淘汰上限
    const tiny = new MeasurementCache({ contentBytes: 4, maxEntries: 2 });
    const smallDir = join(base, 'cache-tiny'); mkdirSync(smallDir);
    write(join(smallDir, 'a.txt'), '12345678');
    const stA = statSync(join(smallDir, 'a.txt'), { bigint: true });
    const ident = `${stA.dev}:${stA.ino}:${stA.size}:${stA.mtimeNs}`;
    tiny.set(join(smallDir, 'a.txt'), { identity: ident, hash: 'h', refs: [], content: Buffer.from('12345678'), size: 8 });
    ok(tiny.get(join(smallDir, 'a.txt'), ident).content === null, '超过内容缓存上限的文件不缓存内容');
    ok(tiny.stats().contentBytes === 0, '内容缓存字节计数正确');
  }

  // ============ 6. manager 生产路径与 revision 兼容 ============
  const normal = join(base, 'normal'); mkdirSync(normal);
  write(join(normal, 'index.html'), '<!doctype html><html><body><h1 id="t">V1</h1><link rel="stylesheet" href="style.css"><img src="img.png"><script src="app.js"></script></body></html>');
  write(join(normal, 'style.css'), 'body{color:#222}');
  write(join(normal, 'app.js'), 'console.log(1);');
  write(join(normal, 'img.png'), 'not-a-real-png');
  sparse(join(normal, 'future.png'), 33 * MiB); // 未被入口引用

  const manager = new M2Manager({ storageFacility: memoryFacility(), port: 0 });
  managers.push(manager);
  await manager.init();
  const entryNormal = join(normal, 'index.html');
  const syncM = manager._measureRevision(entryNormal);
  const asyncM = await manager._measureRevisionAsync(entryNormal);
  eq(asyncM.state, 'ok', 'manager 生产测量成功');
  eq(asyncM.revision, syncM.revision, '新异步测量 revision 与旧同步算法一致');
  eq(asyncM.digest, syncM.digest, '新异步测量 digest 与旧算法一致');
  eq(asyncM.files.map((f) => f.rel).join(','), syncM.files.map((f) => f.rel).join(','), '文件集合与旧算法一致');
  ok(asyncM.files.every((f, i) => f.hash === syncM.files[i].hash && Buffer.isBuffer(f.content) && f.content.equals(syncM.files[i].content)), '文件 hash/内容与旧算法一致');
  {
    const h = await import('node:crypto').then((m) => m.createHash('sha256'));
    for (const f of asyncM.files) h.update(f.rel).update('\u0000').update(f.hash).update('\n');
    eq(asyncM.revision, makeRevisionId(h.digest('hex')), 'revision 严格等于 rv-+digest(rel\\0hash\\n)');
  }
  const p = await manager.present({ sessionId: 's-normal', cwd: base, path: 'normal/index.html', title: 'Normal' });
  const normalArtifactId = p.artifactId;
  eq(p.revision, syncM.revision, 'present 修订等于旧算法');
  let st = manager.state('s-normal');
  eq(st.host.measure.budget.maxFileBytes, 32 * MiB, 'state.host.measure 暴露预算');
  ok(st.host.measure.cache && typeof st.host.measure.cache.entries === 'number', 'state.host.measure 暴露缓存统计');
  ok(st.host.measure.last && st.host.measure.last.stats.filesRead === 0 && st.host.measure.last.stats.cacheHits >= 4, 'present 后 last 显示缓存命中', JSON.stringify(st.host.measure.last));
  eq(st.host.measure.early, null, '成功测量后无残留预算通知');

  // present 超预算：报 READ_FAILED 且诊断可见；不落库伪造 artifact
  {
    const err = await rejects(() => manager.present({ sessionId: 's-over', cwd: base, path: 'over/index.html', title: 'Over' }), '200MiB 呈报被拒');
    eq(err.code, M2_HOST_CODES.READ_FAILED, '超预算呈报错误码 READ_FAILED');
    ok(/测量预算/.test(err.message), '超预算错误消息说明预算原因', err.message);
    const s = manager.state('s-over');
    eq(s.artifacts.length, 0, '超预算成果不产生 artifact');
    eq(s.host.measure.last.state, 'partial', 'state.host.measure.last 记录 partial');
    eq(s.host.measure.last.reason, 'total-budget-exceeded', 'state.host.measure.last 记录原因');
    eq(s.host.measure.last.skipped.filter((x) => x.reason === 'total-budget-exceeded').length, 3, 'state 暴露逐项 skipped');
    ok(s.host.measure.last.stats.durationMs >= 0 && s.host.measure.last.stats.bytesRead < 128 * MiB, 'state 暴露耗时/字节数且未读全 200MiB');
    ok(s.host.measure.early && s.host.measure.early.reason === 'total-budget-exceeded', 'state 暴露提前预算判定通知');
  }
  // 入口超限 present
  {
    const err = await rejects(() => manager.present({ sessionId: 's-too', cwd: base, path: 'single/huge.html', title: 'Huge' }), '入口 >32MiB 呈报被拒');
    eq(err.code, M2_HOST_CODES.READ_FAILED, '入口超限 READ_FAILED');
    ok(/单文件超过 32 MiB/.test(err.message), '入口超限错误说明单文件预算', err.message);
    const s = manager.state('s-too');
    eq(s.host.measure.last.state, 'too-large', 'state.host.measure.last 记录 too-large');
  }
  // refresh 后变超预算：不更新 revision，标记不可用，保留旧可用状态
  {
    const before = manager.state('s-normal');
    const oldRev = before.artifact.revision;
    write(entryNormal, '<!doctype html><html><body><h1 id="t">V1</h1><img src="future.png"></body></html>');
    bump(entryNormal);
    const r = await manager.refreshArtifact('s-normal', normalArtifactId);
    ok(r.unavailable === true && /测量预算/.test(r.error || ''), '刷新遇到超预算返回 unavailable 与预算原因', JSON.stringify(r));
    const after = manager.state('s-normal');
    eq(after.artifact.revision, oldRev, '刷新超预算不改写 revision');
    eq(after.artifacts.find((a) => a.id === normalArtifactId).available, false, '刷新超预算标记不可用');
    eq(after.host.measure.last.state, 'partial', '刷新超预算 state.host.measure.last=partial');
    ok(after.host.measure.last.skipped.some((x) => x.rel === 'future.png' && x.reason === 'file-too-large'), '刷新超预算 skipped 列出 future.png');
    ok(!after.artifactUrl && !after.contentUrl, '不可用后不再暴露 artifactUrl/contentUrl');
    // 写回被预算拒绝且不修改入口
    const bytesBefore = readFileSync(entryNormal);
    const wbErr = await rejects(() => manager.applyWriteback('s-normal', normalArtifactId, {
      baseRevision: oldRev, noteId: 'n-budget', edits: [{ oldText: 'V1', newText: 'V2' }],
    }), '超预算成果写回被拒');
    eq(wbErr.code, M2_HOST_CODES.READ_FAILED, '超预算写回 READ_FAILED');
    ok(/测量预算/.test(wbErr.message || ''), '超预算写回消息说明预算', wbErr.message);
    ok(readFileSync(entryNormal).equals(bytesBefore), '超预算写回不改动入口文件');
    // 修复文件后可恢复
    write(entryNormal, '<!doctype html><html><body><h1 id="t">V1</h1><link rel="stylesheet" href="style.css"><img src="img.png"><script src="app.js"></script></body></html>');
    bump(entryNormal);
    const r2 = await manager.refreshArtifact('s-normal', normalArtifactId);
    ok(r2.error == null, '修复后可恢复刷新', JSON.stringify(r2));
    const recovered = manager.state('s-normal');
    eq(recovered.artifacts.find((a) => a.id === normalArtifactId).available, true, '修复后可用性恢复');
    eq(recovered.artifact.revision, oldRev, '修复回原内容后修订回到旧值');
  }

  // ============ 7. 8 个成果同目录：只重读必要文件 ============
  const iso = join(base, 'iso'); mkdirSync(iso);
  write(join(iso, 'shared.css'), '.shared{color:#123456}');
  for (let i = 0; i < 8; i += 1) {
    write(join(iso, `a${i}.css`), `.a${i}{color:#00${i}00}`);
    write(join(iso, `a${i}.html`), `<!doctype html><html><head><link rel="stylesheet" href="shared.css"><link rel="stylesheet" href="a${i}.css"></head><body><h1>A${i}</h1></body></html>`);
  }
  const isoMgr = new M2Manager({ storageFacility: memoryFacility(), port: 0 });
  managers.push(isoMgr);
  await isoMgr.init();
  const isoArtifacts = [];
  for (let i = 0; i < 8; i += 1) {
    const res = await isoMgr.present({ sessionId: 'iso', cwd: base, path: `iso/a${i}.html`, title: `Iso ${i}` });
    isoArtifacts.push({ id: res.artifactId, revision: res.revision });
  }
  eq(isoArtifacts.length, 8, '同目录 8 个成果均可呈报');
  const isoBefore = isoMgr.state('iso');
  eq(isoBefore.artifacts.length, 8, '8 个成果登记');
  const revBefore = isoArtifacts.map((a) => isoMgr.state('iso').artifacts.find((x) => x.id === a.id).revision);
  // 只改 a3.html
  write(join(iso, 'a3.html'), '<!doctype html><html><head><link rel="stylesheet" href="shared.css"><link rel="stylesheet" href="a3.css"></head><body><h1>A3</h1><p>v2</p></body></html>');
  bump(join(iso, 'a3.html'));
  const a3Size = statSync(join(iso, 'a3.html')).size;
  let totalRead = 0;
  const changedFlags = [];
  for (const a of isoArtifacts) {
    const r = await isoMgr.refreshArtifact('iso', a.id);
    changedFlags.push(Boolean(r.changed));
    totalRead += isoMgr.state('iso').host.measure.last.stats.bytesRead;
  }
  eq(changedFlags.filter(Boolean).length, 1, '仅修改一个成果：8 个中只 1 个 changed');
  eq(changedFlags[3], true, '变更的是 a3 成果');
  eq(totalRead, a3Size, '8 个成果刷新合计只重读变更的 a3.html', `read=${totalRead} expected=${a3Size}`);
  const revAfterEntry = isoArtifacts.map((a) => isoMgr.state('iso').artifacts.find((x) => x.id === a.id).revision);
  for (let i = 0; i < 8; i += 1) {
    if (i === 3) ok(revAfterEntry[i] !== revBefore[i], 'a3 修订变化');
    else eq(revAfterEntry[i], revBefore[i], `a${i} 修订不变`);
  }
  // 改共享 shared.css → 8 个都变化，但只重读 shared.css 一次
  write(join(iso, 'shared.css'), '.shared{color:#654321}');
  bump(join(iso, 'shared.css'));
  const sharedSize = statSync(join(iso, 'shared.css')).size;
  let totalReadShared = 0;
  const sharedFlags = [];
  for (const a of isoArtifacts) {
    const r = await isoMgr.refreshArtifact('iso', a.id);
    sharedFlags.push(Boolean(r.changed));
    totalReadShared += isoMgr.state('iso').host.measure.last.stats.bytesRead;
  }
  ok(sharedFlags.every(Boolean), '共享样式变化：8 个成果都 changed');
  eq(totalReadShared, sharedSize, '共享样式变化：8 次刷新合计只重读 shared.css 一次', `read=${totalReadShared} expected=${sharedSize}`);
  const finalState = isoMgr.state('iso');
  ok(finalState.host.measure.cache.contentBytes <= MEASURE_BUDGET.contentCacheBytes, '缓存内容总量受 64MiB 上限约束');
  ok(finalState.host.measure.cache.hits > 0 && finalState.host.measure.cache.misses > 0, '缓存命中/未命中统计可见');

  // ============ 8. HTTP 只读服务：8MiB 预算、流式、HEAD、安全头 ============
  const httpNormal = join(base, 'http-normal'); mkdirSync(httpNormal);
  const normalHtml = '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><h1>HTTP</h1><script src="app.js"></script></body></html>';
  write(join(httpNormal, 'index.html'), normalHtml);
  write(join(httpNormal, 'style.css'), 'body{color:#abc}');
  write(join(httpNormal, 'app.js'), 'window.httpTest = 1;');
  write(join(httpNormal, 'late.png'), 'small');
  const srvMgr = new M2Manager({ storageFacility: memoryFacility(), port: 0 });
  managers.push(srvMgr);
  await srvMgr.init();
  activeManager = srvMgr;
  const server = new M2Server({ manager: srvMgr, shellAssetsDir: new URL('./m2-assets/', import.meta.url).pathname, port: 0 });
  activeServer = server;
  const { port } = await server.listen();
  srvMgr.setServerState({ ok: true, port });
  const art = await srvMgr.present({ sessionId: 'http', cwd: base, path: 'http-normal/index.html', title: 'HTTP' });
  let hs = srvMgr.state('http');
  const artHost = new URL(hs.contentUrl).host;
  const cap = new URL(hs.contentUrl).pathname.split('/')[1];
  const artUrlPath = (rel) => `/${cap}/${rel}`;
  // 正常 GET：入口流式注入桥
  let res = await request(port, { hostHeader: artHost, path: artUrlPath('index.html') });
  eq(res.status, 200, '入口 HTML GET 200');
  eq(res.headers['content-type'], 'text/html; charset=utf-8', '入口 Content-Type 含 charset');
  ok(res.headers['content-security-policy']?.includes('frame-ancestors'), '入口 200 带 CSP frame-ancestors');
  eq(res.headers['cross-origin-resource-policy'], 'same-origin', '入口 200 带 cross-origin-resource-policy');
  eq(res.headers['cache-control'], 'no-store', '入口 200 no-store');
  eq(res.headers['x-content-type-options'], 'nosniff', '入口 200 nosniff');
  eq(res.headers['referrer-policy'], 'no-referrer', '入口 200 no-referrer');
  ok(res.body.toString('utf8').includes(`/${cap}/__wb_bridge__/wb-bridge.js`), '入口 HTML 含注入桥');
  ok(res.body.toString('utf8').endsWith('</body></html>'), '入口 HTML 流式注入保留尾部结构');
  // HEAD 入口：无正文、content-length=原大小+桥 tag 字节数
  res = await request(port, { hostHeader: artHost, path: artUrlPath('index.html'), method: 'HEAD' });
  eq(res.status, 200, '入口 HEAD 200');
  eq(res.body.length, 0, '入口 HEAD 无正文');
  const tagLen = Buffer.byteLength(`<script src="/${cap}/__wb_bridge__/wb-bridge.js" data-wb-bridge data-parent-origin="http://${art.artifactId}.localhost:${port}"></script>`);
  eq(Number(res.headers['content-length']), Buffer.byteLength(normalHtml) + tagLen, '入口 HEAD content-length 语义正确');
  eq(res.headers['content-type'], 'text/html; charset=utf-8', '入口 HEAD Content-Type 保留');
  // 普通资源 GET/HEAD：流式 + content-length + charset
  res = await request(port, { hostHeader: artHost, path: artUrlPath('app.js') });
  eq(res.status, 200, 'JS GET 200');
  eq(res.body.toString('utf8'), 'window.httpTest = 1;', 'JS 正文正确');
  eq(res.headers['content-type'], 'text/javascript; charset=utf-8', 'JS Content-Type 含 charset');
  eq(Number(res.headers['content-length']), Buffer.byteLength('window.httpTest = 1;'), 'JS content-length 正确');
  eq(res.headers['cache-control'], 'no-store', 'JS no-store');
  eq(res.headers['x-content-type-options'], 'nosniff', 'JS nosniff');
  eq(res.headers['referrer-policy'], 'no-referrer', 'JS no-referrer');
  res = await request(port, { hostHeader: artHost, path: artUrlPath('style.css'), method: 'HEAD' });
  eq(res.status, 200, 'CSS HEAD 200');
  eq(res.body.length, 0, 'CSS HEAD 无正文');
  eq(Number(res.headers['content-length']), Buffer.byteLength('body{color:#abc}'), 'CSS HEAD content-length 正确');
  eq(res.headers['content-type'], 'text/css; charset=utf-8', 'CSS HEAD Content-Type 含 charset');
  // 入口超过 8MiB：413 且不读内容；带 CSP/安全头
  {
    const bigEntry = Buffer.alloc(MAX_FILE_RESPONSE_BYTES + 1, 0x61);
    writeFileSync(join(httpNormal, 'index.html'), bigEntry);
    const t0 = performance.now();
    res = await request(port, { hostHeader: artHost, path: artUrlPath('index.html') });
    eq(res.status, 413, '入口 >8MiB：413');
    ok(performance.now() - t0 < 500, '入口 413 响应快速（未整文件读取）');
    eq(res.body.toString('utf8'), 'Too Large', '入口 413 可读错误正文');
    eq(res.headers['cache-control'], 'no-store', '入口 413 no-store');
    eq(res.headers['x-content-type-options'], 'nosniff', '入口 413 nosniff');
    eq(res.headers['referrer-policy'], 'no-referrer', '入口 413 no-referrer');
    ok(res.headers['content-security-policy']?.includes('frame-ancestors'), '入口 413 保留 CSP');
    eq(res.headers['cross-origin-resource-policy'], 'same-origin', '入口 413 保留 CORP');
    // 恢复小入口供后续使用
    write(join(httpNormal, 'index.html'), normalHtml);
  }
  // 资源超过 8MiB：present 时只有 1KB，随后膨胀为 200MiB 稀疏文件；GET 必须 413 且不读内容
  {
    sparse(join(httpNormal, 'late.png'), 200 * MiB);
    const t0 = performance.now();
    res = await request(port, { hostHeader: artHost, path: artUrlPath('late.png') });
    const ms = performance.now() - t0;
    eq(res.status, 413, '资源 >8MiB（膨胀至 200MiB）：413');
    ok(ms < 50, `资源 413 不读 200MiB 内容（${ms.toFixed(1)}ms）`);
    eq(res.body.toString('utf8'), 'Too Large', '资源 413 可读错误正文');
    eq(res.headers['cache-control'], 'no-store', '资源 413 no-store');
    eq(res.headers['x-content-type-options'], 'nosniff', '资源 413 nosniff');
    eq(res.headers['referrer-policy'], 'no-referrer', '资源 413 no-referrer');
    res = await request(port, { hostHeader: artHost, path: artUrlPath('late.png'), method: 'HEAD' });
    eq(res.status, 413, '资源 HEAD >8MiB 也 413');
    eq(res.body.length, 0, '资源 HEAD 413 无正文');
  }
  // 8MiB 边界：恰好 8MiB 允许，8MiB+1 拒绝
  const http8 = join(base, 'http8'); mkdirSync(http8);
  write(join(http8, 'index.html'), '<!doctype html><img src="exact8.png"><img src="over8.png">');
  sparse(join(http8, 'exact8.png'), 8 * MiB);
  sparse(join(http8, 'over8.png'), 8 * MiB + 1);
  const art8 = await srvMgr.present({ sessionId: 'http8', cwd: base, path: 'http8/index.html', title: 'HTTP8' });
  const hs8 = srvMgr.state('http8');
  const host8 = new URL(hs8.contentUrl).host;
  const cap8 = new URL(hs8.contentUrl).pathname.split('/')[1];
  res = await request(port, { hostHeader: host8, path: `/${cap8}/over8.png` });
  eq(res.status, 413, '恰好 8MiB+1：413');
  res = await request(port, { hostHeader: host8, path: `/${cap8}/exact8.png` });
  eq(res.status, 200, '恰好 8MiB：200 允许');
  eq(Number(res.headers['content-length']), 8 * MiB, '8MiB content-length 正确');
  eq(res.body.length, 8 * MiB, '8MiB 流式响应正文长度正确');
  eq(res.headers['content-type'], 'image/png', '8MiB 资源 Content-Type 正确');
  ok(art8.revision, '8MiB 边界成果可呈报');
  // 入口桥注入长度：无 </body> 的 HTML 也流式追加桥
  const noBody = join(base, 'http-nobody'); mkdirSync(noBody);
  write(join(noBody, 'index.html'), '<!doctype html><h1>Hi</h1>');
  const artNb = await srvMgr.present({ sessionId: 'httnb', cwd: base, path: 'http-nobody/index.html', title: 'NoBody' });
  const nbState = srvMgr.state('httnb');
  res = await request(port, { hostHeader: new URL(nbState.contentUrl).host, path: `/${new URL(nbState.contentUrl).pathname.split('/')[1]}/index.html` });
  eq(res.status, 200, '无 </body> 入口 GET 200');
  ok(res.body.toString('utf8').includes('data-wb-bridge') && res.body.toString('utf8').endsWith('></script>'), '无 </body> 入口也流式追加桥');
  ok(artNb.revision, '无 </body> 成果可呈报');
  // 源码约束：_serveFile 不再整文件 readFileSync；入口 HTML 走流式注入
  const serverSrc = readFileSync(new URL('./lib/m2-server.js', import.meta.url), 'utf8');
  const serveFn = serverSrc.slice(serverSrc.indexOf('async _serveFile('), serverSrc.indexOf('async _handle('));
  ok(!/readFileSync/.test(serveFn), '_serveFile 不再 readFileSync 全量入内存');
  ok(/createReadStream|openReadStream/.test(serveFn) && /_streamResponse/.test(serveFn), '_serveFile 使用流式返回');
  ok(serverSrc.includes('bridgeTransform') && serverSrc.includes('statAsync(targetReal)'), '入口 HTML 走 stat+流式注入桥');

  // ============ 9. 旧 verify 关键语义：跨域 404/HEAD/路径边界未回归（M2 详细回归由 verify-m2 覆盖） ============
  const shellHost = new URL(hs.artifactUrl).host;
  res = await request(port, { hostHeader: shellHost, path: artUrlPath('index.html') });
  eq(res.status, 404, '壳 host 仍拒绝产物入口');
  res = await request(port, { hostHeader: '127.0.0.1:' + port, path: artUrlPath('index.html') });
  eq(res.status, 421, 'host 控制平面仍拒绝产物入口（严格 Host 校验 421）');

  console.log(`✅ R2-2 测量预算/异步缓存/流式文件服务验证通过（${passed} 项）`);
} finally {
  try { if (activeServer) await activeServer.dispose(); } catch { /* 忽略 */ }
  try { if (activeManager) await activeManager.dispose(); } catch { /* 忽略 */ }
  for (const m of managers) { try { await m.dispose(); } catch { /* 忽略 */ } }
  try { rmSync(base, { recursive: true, force: true }); } catch { /* 忽略 */ }
}
