import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const { M2Manager } = await import(pathToFileURL(join(repoRoot, 'packages/dsh-workbench/lib/m2-manager.js')).href);
const { HistoryStore } = await import(pathToFileURL(join(repoRoot, 'packages/dsh-workbench/lib/m4-history.js')).href);

const base = mkdtempSync(join(tmpdir(), 'r0-bench-'));
const MiB = 1024 * 1024;
function fill(path, bytes) {
  const buf = Buffer.allocUnsafe(bytes);
  let off = 0; let seed = 0x12345678;
  while (off < bytes) {
    const n = Math.min(bytes - off, 1 << 20);
    for (let i = 0; i < n; i += 4) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; buf.writeUInt32LE(seed, off + i); }
    off += n;
  }
  writeFileSync(path, buf);
}
function stats(a) { const s=[...a].sort((x,y)=>x-y); const q=(p)=>s[Math.min(s.length-1, Math.ceil(p*s.length)-1)]; return { min:+s[0].toFixed(2), p50:+q(0.5).toFixed(2), p95:+q(0.95).toFixed(2), max:+s[s.length-1].toFixed(2), mean:+(a.reduce((x,y)=>x+y,0)/a.length).toFixed(2) }; }

// --- 28 MiB closure, 3 files ---
const dir = join(base, 'artifact-28m'); mkdirSync(dir);
const sizes = [16, 8, 4];
for (let i = 0; i < 3; i++) fill(join(dir, 'r' + (i + 1) + '.bin'), sizes[i] * MiB);
writeFileSync(join(dir, 'index.html'), '<!doctype html><img src="r1.bin"><img src="r2.bin"><img src="r3.bin">');
const manager = new M2Manager({ port: 0 });
const entry = realpathSync(join(dir, 'index.html'));
const first = manager._measureRevision(entry);
const measuredBytes = first.files.reduce((s, f) => s + f.content.length, 0);
for (let i = 0; i < 3; i++) manager._measureRevision(entry);
const tMeasure = [];
for (let i = 0; i < 20; i++) { const t0 = performance.now(); manager._measureRevision(entry); tMeasure.push(performance.now() - t0); }

// --- history capture: 28 MiB is refused by policy; measure 3.5 MiB fixture ---
const hs = new HistoryStore({ root: join(base, 'history') });
const RV28 = 'rv-' + '2'.repeat(8); const RVS = 'rv-' + 'a'.repeat(8);
const c28 = hs.capture({ artifactId: 'wb-aaaaaaa1', revision: RV28, entryName: 'index.html', files: first.files, at: Date.now() });
const sdir = join(base, 'snapshot'); mkdirSync(sdir);
const sA = Buffer.allocUnsafe(Math.floor(2.5 * MiB)); for (let i = 0; i < sA.length; i += 4) sA.writeUInt32LE((i * 2654435761) >>> 0, i);
const sB = Buffer.allocUnsafe(1 * MiB); for (let i = 0; i < sB.length; i += 4) sB.writeUInt32LE((i * 40503 + 7) >>> 0, i);
writeFileSync(join(sdir, 'a.bin'), sA); writeFileSync(join(sdir, 'b.bin'), sB);
writeFileSync(join(sdir, 'index.html'), '<!doctype html><img src="a.bin"><img src="b.bin">');
const sm = manager._measureRevision(realpathSync(join(sdir, 'index.html')));
const snapBytes = sm.files.reduce((s, f) => s + f.content.length, 0);
hs.capture({ artifactId: 'wb-bbbbbbb2', revision: RVS, entryName: 'index.html', files: sm.files, at: Date.now() });
for (let i = 0; i < 2; i++) hs.capture({ artifactId: 'wb-bbbbbbb2', revision: RVS, entryName: 'index.html', files: sm.files, at: Date.now() });
const tCapture = [];
for (let i = 0; i < 10; i++) { const t0 = performance.now(); hs.capture({ artifactId: 'wb-bbbbbbb2', revision: RVS, entryName: 'index.html', files: sm.files, at: Date.now() }); tCapture.push(performance.now() - t0); }

// --- 4 MiB beforeBytes: v1 single-unit JSON vs v2-shaped doc. Fully synthetic fixture (no profile data). ---
// 14 synthetic records (4 sessions, 10 workbenches), each padded with deterministic filler so the
// metadata-only unit is ~20 KB; only the target workbench gets a 4 MiB writeback original.
function syntheticUnit() {
  const sessions = {}, workbenches = {};
  for (let i = 1; i <= 4; i++) {
    const id = 'session-' + String(i).padStart(8, '0');
    sessions[id] = {
      schemaVersion: 1, sessionId: id, cwd: '/synthetic/workspace', currentId: 'wb-' + String(i).padStart(8, '0'),
      order: [], artifacts: {}, openSeq: 0, ackedOpenSeq: 0, syntheticFiller: 's'.repeat(900),
    };
  }
  for (let i = 1; i <= 10; i++) {
    const id = 'wb-' + String(i).padStart(8, '0');
    workbenches[id] = {
      schemaVersion: 1, id, type: 'html', adapterId: 'synthetic', viewerId: 'synthetic', layout: 'split',
      path: '/synthetic/workspace/' + id + '.html', entryName: 'index.html', createdAt: 0, history: {}, versions: [],
      syntheticFiller: 'w'.repeat(900),
    };
  }
  return { unit: { name: 'side_workbench', version: 1 }, global: null, tables: { sessions, workbenches } };
}
const targetKey = 'wb-00000001';
const before = Buffer.allocUnsafe(4 * MiB);
for (let i = 0; i < before.length; i += 4) before.writeUInt32LE((i * 2246822519) >>> 0, i);
const b64 = before.toString('base64');
const v1Doc = syntheticUnit();
v1Doc.tables.workbenches[targetKey].writeback = { schemaVersion: 1, last: { id: 'wbk-' + 'a'.repeat(24), noteId: 'n-synthetic', status: 'applied', fromRevision: 'rv-' + 'a'.repeat(64), toRevision: 'rv-' + 'b'.repeat(64), createdAt: '2026-12-27T00:00:00.000Z', undoneAt: null, entryName: 'index.html', mode: 420, beforeBytes: b64 } };
const v2Doc = structuredClone(v1Doc);
const v2Last = v2Doc.tables.workbenches[targetKey].writeback.last;
delete v2Last.beforeBytes;
v2Last.before = { sha256: createHash('sha256').update(before).digest('hex'), size: before.length };
const tV1 = [], tV2 = [];
for (let i = 0; i < 3; i++) { JSON.stringify(v1Doc); JSON.stringify(v2Doc); }
for (let i = 0; i < 20; i++) { let t0 = performance.now(); const s1 = JSON.stringify(v1Doc); tV1.push(performance.now() - t0); t0 = performance.now(); JSON.stringify(v2Doc); tV2.push(performance.now() - t0); }
const s1 = JSON.stringify(v1Doc), s2 = JSON.stringify(v2Doc);
const recSize = (doc) => Buffer.byteLength(JSON.stringify(doc.tables.workbenches[targetKey]), 'utf8');

const out = {
  env: { node: process.version, platform: process.platform, release: process.release.name, cpus: (await import('node:os')).cpus()[0]?.model },
  fixture: { dir: 'artifact-28m', files: first.files.length, resources: first.files.filter((f) => f.rel !== 'index.html').length, totalBytes: measuredBytes, totalMiB: +(measuredBytes / MiB).toFixed(3), sha256: first.digest.slice(0, 12) + '…' },
  measureRevisionMs: { n: 20, warmup: 3, ...stats(tMeasure) },
  host: (await import('node:os')).release(),
  capture28MiB: { state: c28.state, reason: c28.reason, totalBytes: c28.totalBytes },
  captureSmallMiB: +(snapBytes / MiB).toFixed(3),
  captureMs: { n: 10, warmup: 2, ...stats(tCapture) },
  beforeBytes: { rawBytes: before.length, base64Chars: b64.length, mib: +(b64.length / MiB).toFixed(3) },
  syntheticUnitFixture: { sessions: 4, workbenches: 10, recordFillerBytes: 900, target: targetKey, note: 'fully synthetic; no DSH_HOME or profile data read' },
  unitJson: { beforeRefField: 'before', v1Bytes: Buffer.byteLength(s1), v1MiB: +(Buffer.byteLength(s1) / MiB).toFixed(3), v2Bytes: Buffer.byteLength(s2), v2KiB: +(Buffer.byteLength(s2) / 1024).toFixed(1), v1StringifyMs: stats(tV1), v2StringifyMs: stats(tV2), targetRecordV1Bytes: recSize(v1Doc), targetRecordV2Bytes: recSize(v2Doc) },
  historyDir: { files: (() => { let n = 0; const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) walk(join(d, e.name)); else n++; } }; const root = join(base, 'history'); if (!existsSync(root)) return n; walk(root); return n; })() },
};
console.log(JSON.stringify(out, null, 2));
rmSync(base, { recursive: true, force: true });
