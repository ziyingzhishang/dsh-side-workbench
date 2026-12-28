// R2b 迁移/降级导出验证：使用官方 JsonStorageBackend + DomainFacility（隔离临时目录）。
// 依赖 W0 探针安装的官方包；可用 R2B_DSH_ROOT 覆盖，默认 /tmp/r2b-probe。
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, stat } from 'node:fs/promises';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import {
  StorageMigrator, MigrationError, inspectLegacyFile, listV1Backups,
} from './lib/r2b-migration.js';
import { M2_DOMAIN_SPEC, M2_REPAIR_SPEC } from './lib/r2b-domain.js';
import { CasStore } from './lib/r2b-internal.js';

// 优先使用仓库 devDependencies 中的精确版本官方包；可用 R2B_DSH_ROOT 指向 W0 探针目录，最后回退 /tmp/r2b-probe。
async function loadOfficial() {
  const explicit = process.env.R2B_DSH_ROOT;
  if (!explicit) {
    try {
      const [json, domain] = await Promise.all([
        import('@deepseek-ai/dsh-storage-json'), import('@deepseek-ai/dsh-storage-domain'),
      ]);
      return { JsonStorageBackend: json.JsonStorageBackend, DomainFacility: domain.DomainFacility, domain };
    } catch { /* 回退到 W0 探针目录 */ }
  }
  const dshRoot = explicit || '/tmp/r2b-probe';
  const json = await import(pathToFileURL(join(dshRoot, 'node_modules/@deepseek-ai/dsh-storage-json/lib/index.js')).href);
  const domain = await import(pathToFileURL(join(dshRoot, 'node_modules/@deepseek-ai/dsh-storage-domain/lib/index.js')).href);
  return { JsonStorageBackend: json.JsonStorageBackend, DomainFacility: domain.DomainFacility, domain };
}
const official = await loadOfficial();
const { JsonStorageBackend, DomainFacility } = official;

let pass = 0; let fail = 0;
function check(name, cond, detail) {
  if (cond) { pass += 1; } else { fail += 1; console.error('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 500)); }
}
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function makeLegacyDoc({ large = false } = {}) {
  const before = large ? Buffer.alloc(4 * 1024 * 1024, 0x61) : Buffer.from('<!doctype html><p>old</p>');
  const wb1 = {
    schemaVersion: 1, id: 'wb-000000000001', type: 'html', adapterId: 'html-direct', viewerId: 'html-iframe',
    layout: 'sidebar-right', path: '/tmp/work/a.html', entryName: 'a.html', createdAt: 1700000000000,
    writeback: {
      schemaVersion: 1,
      last: {
        id: 'wbk-' + 'ab'.repeat(12), noteId: 'n-1', status: 'applied',
        fromRevision: 'rv-' + '11'.repeat(32), toRevision: 'rv-' + '22'.repeat(32),
        createdAt: '2026-12-28T00:00:00.000Z', undoneAt: null, entryName: 'a.html', mode: 0o644,
        beforeBytes: before.toString('base64'),
      },
    },
  };
  const wb2 = {
    schemaVersion: 1, id: 'wb-000000000002', type: 'html', adapterId: 'html-direct', viewerId: 'html-iframe',
    layout: 'sidebar-right', path: '/tmp/work/b.html', entryName: 'b.html', createdAt: 1700000000001,
  };
  const wb3 = {
    schemaVersion: 1, id: 'wb-000000000003', type: 'html', adapterId: 'html-direct', viewerId: 'html-iframe',
    layout: 'sidebar-right', path: '/tmp/work/c.html', entryName: 'c.html', createdAt: 1700000000002,
    writeback: { schemaVersion: 1, last: null },
  };
  const s1 = {
    schemaVersion: 1, sessionId: 's1', cwd: '/tmp/work', currentId: 'wb-000000000001', order: ['wb-000000000001'],
    artifacts: { 'wb-000000000001': { id: 'wb-000000000001', type: 'html', adapterId: 'html-direct', viewerId: 'html-iframe', layout: 'sidebar-right', title: 'A', path: '/tmp/work/a.html', entryName: 'a.html', revision: 'rv-' + '11'.repeat(32), viewedRevision: null, revisionChangedAt: 1700000000000, target: null } },
    openSeq: 2, ackedOpenSeq: 1,
  };
  const s2 = {
    schemaVersion: 1, sessionId: 's2', cwd: '/tmp/work2', currentId: null, order: [], artifacts: {}, openSeq: 0, ackedOpenSeq: 0,
  };
  return {
    unit: { name: 'side_workbench', version: 1 }, global: null,
    tables: {
      sessions: { s1, s2 },
      workbenches: { 'wb-000000000001': wb1, 'wb-000000000002': wb2, 'wb-000000000003': wb3 },
    },
  };
}

async function setup({ doc = makeLegacyDoc(), makeFile = true } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'r2b-mig-'));
  const storageRoot = join(home, 'storages');
  const dataRoot = join(home, 'side-workbench');
  await mkdir(storageRoot, { recursive: true });
  const legacyPath = join(storageRoot, 'side_workbench.json');
  if (makeFile) await writeFile(legacyPath, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600 });
  const backend = new JsonStorageBackend(storageRoot);
  const registry = new Map([['json', backend]]);
  const fakeCtx = { storage: { backend: { get: (name) => registry.get(name) } }, logger: { warn() {}, error() {} }, emit() {} };
  const facility = new DomainFacility(fakeCtx, { backend: 'json', routes: {} });
  const openDomain = async () => facility.open(M2_DOMAIN_SPEC);
  const migrator = new StorageMigrator({ home, dataRoot, storageRoot });
  return { home, storageRoot, dataRoot, legacyPath, backend, facility, openDomain, migrator, doc };
}

async function cleanup(env) {
  try { await env.backend.close(); } catch { /* ignore */ }
  try { await rm(env.home, { recursive: true, force: true }); } catch { /* ignore */ }
}

// 1. Valid precheck + full migration (with 4 MiB beforeBytes).
{
  const env = await setup({ doc: makeLegacyDoc({ large: true }) });
  const legacyBytes = await readFile(env.legacyPath);
  const legacyHash = sha256(legacyBytes);
  const pre = env.migrator.precheck();
  check('precheck valid', pre.ok && pre.counts.sessions === 2 && pre.counts.workbenches === 3, pre.errors);
  const legacyInspect = inspectLegacyFile(env.legacyPath);
  check('legacy inspect 4MiB validates', legacyInspect.ok && Buffer.from(legacyInspect.doc.tables.workbenches['wb-000000000001'].writeback.last.beforeBytes, 'base64').length === 4 * 1024 * 1024);
  // inject one crash after first converted record, then resume
  let convertedCalls = 0;
  const mig2 = new StorageMigrator({ home: env.home, dataRoot: env.dataRoot, storageRoot: env.storageRoot, hooks: { beforeConvertRecord: ({ key }) => { convertedCalls += 1; if (key === 'wb-000000000002') throw new Error('injected-crash'); } } });
  let crashed = null;
  try { await mig2.run({ openDomain: env.openDomain }); } catch (err) { crashed = err; }
  check('injected crash fails migration', crashed instanceof MigrationError && crashed.code === 'MIGRATION_FAILED', crashed && crashed.message);
  check('crash leaves no complete marker', !existsSync(join(env.dataRoot, 'migrations/v2/complete.json')));
  const stCrash = JSON.parse(readFileSync(join(env.dataRoot, 'migrations/v2/state.json'), 'utf8'));
  check('crash state failed + phase convert', stCrash.phase === 'failed' && stCrash.error && stCrash.error.code === 'MIGRATION_FAILED', stCrash);
  // resume using original migrator (no hook)
  const res = await env.migrator.run({ openDomain: env.openDomain });
  check('resume completes', res.ok && !res.alreadyComplete);
  const comp = res.complete;
  check('complete shape', comp.schemaVersion === 1 && comp.algorithmVersion === 1 && comp.counts.sessions === 2 && comp.counts.workbenches === 3 && comp.counts.blobs === 1 && comp.warnings.length === 0, comp);
  check('old file untouched', sha256(await readFile(env.legacyPath)) === legacyHash);
  check('backup byte-identical', sha256(await readFile(join(env.dataRoot, comp.backup.path))) === legacyHash && comp.backup.bytes === legacyBytes.length);
  check('backup dir listed', listV1Backups(join(env.dataRoot, 'backups')).length === 1);
  const state = JSON.parse(readFileSync(join(env.dataRoot, 'migrations/v2/state.json'), 'utf8'));
  check('state complete', state.phase === 'complete' && state.backup.path === comp.backup.path, state);
  const domain = res.domain;
  const wb1 = domain.table('workbenches').get('wb-000000000001');
  check('v2 workbench record schemaVersion 2', wb1.schemaVersion === 2 && wb1.writeback.schemaVersion === 2);
  check('v2 no beforeBytes, has before ref', !('beforeBytes' in wb1.writeback.last) && wb1.writeback.last.before.sha256 === sha256(Buffer.alloc(4 * 1024 * 1024, 0x61)));
  const cas = new CasStore({ root: join(env.dataRoot, 'blobs/sha256') });
  const blob = cas.get(wb1.writeback.last.before);
  check('CAS blob 4MiB equal', blob.ok && blob.bytes.length === 4 * 1024 * 1024 && blob.bytes[0] === 0x61);
  check('session converted', domain.table('sessions').get('s2').schemaVersion === 2);
  const wb2 = domain.table('workbenches').get('wb-000000000002');
  check('no-writeback record preserved', JSON.stringify(wb2) === JSON.stringify({ ...env.doc.tables.workbenches['wb-000000000002'], schemaVersion: 2 }));
  const wb3 = domain.table('workbenches').get('wb-000000000003');
  check('null writeback last maintained', wb3.writeback.schemaVersion === 2 && wb3.writeback.last === null);
  // Check per-record files exist, and table dirs only sessions/workbenches.
  const tableDirs = await readdir(join(env.storageRoot, 'side_workbench'));
  check('only two tables materialized', tableDirs.sort().join(',') === 'sessions,workbenches', tableDirs);
  const wbFile = JSON.parse(await readFile(join(env.storageRoot, 'side_workbench/workbenches/wb-000000000001.json'), 'utf8'));
  check('record document envelope version 2', wbFile.version === 2 && wbFile.record.schemaVersion === 2 && !JSON.stringify(wbFile).includes('beforeBytes'));
  // Verify re-run already complete.
  const rerun = await env.migrator.run({ openDomain: env.openDomain });
  check('rerun is idempotent alreadyComplete', rerun.ok && rerun.alreadyComplete === true);
  // light verify ok
  check('verifyCompleteLight ok', env.migrator.verifyCompleteLight().ok === true);

  // 2. downgrade export: add a post-migration v2 writeback with before ref in CAS
  const newBytes = Buffer.from('post-migration content α');
  const ref = cas.ensure(newBytes);
  const wbNew = {
    schemaVersion: 2, id: 'wb-000000000009', type: 'html', adapterId: 'html-direct', viewerId: 'html-iframe', layout: 'sidebar-right',
    path: '/tmp/work/new.html', entryName: 'new.html', createdAt: 1800000000000,
    writeback: { schemaVersion: 2, last: { id: 'wbk-' + 'cd'.repeat(12), noteId: 'n-2', status: 'applied', fromRevision: 'rv-' + '33'.repeat(32), toRevision: 'rv-' + '44'.repeat(32), createdAt: '2026-12-28T01:00:00.000Z', undoneAt: null, entryName: 'new.html', mode: 0o600, before: ref } },
  };
  await domain.table('workbenches').put('wb-000000000009', wbNew);
  const outPath = join(env.home, 'export-v1.json');
  const exported = await env.migrator.exportV1(domain, outPath);
  check('export v1 ok', exported.ok && exported.counts.workbenches === 4 && exported.counts.sessions === 2);
  const exDoc = JSON.parse(await readFile(outPath, 'utf8'));
  check('export unit v1 + 2 tables', exDoc.unit.name === 'side_workbench' && exDoc.unit.version === 1 && Object.keys(exDoc.tables).sort().join(',') === 'sessions,workbenches');
  const exWb9 = exDoc.tables.workbenches['wb-000000000009'];
  check('export beforeBytes restored', exWb9.schemaVersion === 1 && exWb9.writeback.schemaVersion === 1 && !('before' in exWb9.writeback.last) && Buffer.from(exWb9.writeback.last.beforeBytes, 'base64').equals(newBytes));
  check('legacy backup still exists', existsSync(join(env.dataRoot, comp.backup.path)));
  // Open exported file with official v1 single-declaration domain in a separate storage root.
  const v1Root = join(env.home, 'v1-open');
  await mkdir(v1Root, { recursive: true });
  await writeFile(join(v1Root, 'side_workbench.json'), await readFile(outPath), { mode: 0o600 });
  const v1Backend = new JsonStorageBackend(v1Root);
  const v1Registry = new Map([['json', v1Backend]]);
  const v1Ctx = { storage: { backend: { get: (n) => v1Registry.get(n) } }, logger: { warn() {}, error() {} }, emit() {} };
  const v1Facility = new DomainFacility(v1Ctx, { backend: 'json', routes: {} });
  const { z } = await import('zod');
  const { defineDomain, domainTable } = official.domain;
  const v1Spec = defineDomain({ name: 'side_workbench', version: 1, tables: {
    sessions: domainTable(z.object({ schemaVersion: z.literal(1) }).passthrough()),
    workbenches: domainTable(z.object({ schemaVersion: z.literal(1) }).passthrough()),
  } });
  let v1Domain = null;
  try { v1Domain = await v1Facility.open(v1Spec); } catch (err) { v1Domain = null; }
  check('exported file loads in v1 domain', v1Domain && v1Domain.table('workbenches').size === 4 && v1Domain.table('workbenches').get('wb-000000000009').writeback.last.beforeBytes === newBytes.toString('base64'));
  if (v1Domain) await v1Domain.close();
  await v1Backend.close();
  // missing blob export fails without writing output
  rmSync(join(env.dataRoot, 'blobs/sha256', ref.sha256.slice(0, 2), ref.sha256));
  const out2 = join(env.home, 'export-v1-missing.json');
  let expErr = null;
  try { await env.migrator.exportV1(domain, out2); } catch (err) { expErr = err; }
  check('export missing blob fails explicitly', expErr instanceof MigrationError && expErr.code === 'BASE_SNAPSHOT_MISSING' && !existsSync(out2), expErr && expErr.code);
  // backup tamper detected
  await writeFile(join(env.dataRoot, comp.backup.path), 'tampered', { mode: 0o600 });
  const light = env.migrator.verifyCompleteLight();
  check('backup tamper detected by light verify', light.ok === false && light.code === 'MIGRATION_BACKUP_CORRUPT', light);
  await domain.close();
  await cleanup(env);
}

// 3. Precheck negatives: no v2 dirs created.
async function precheckNeg(name, mutate, expectCode) {
  const doc = makeLegacyDoc();
  mutate(doc);
  const env = await setup({ doc });
  const pre = env.migrator.precheck();
  check(`${name}: precheck rejects`, pre.ok === false, pre.errors);
  let err = null;
  try { await env.migrator.run({ openDomain: env.openDomain }); } catch (e) { err = e; }
  check(`${name}: run fails with precheck code`, err instanceof MigrationError && err.code === expectCode, err && err.code);
  let entries = [];
  try { entries = await readdir(join(env.storageRoot, 'side_workbench')); } catch (e) { entries = [e.code]; }
  check(`${name}: no v2 table dirs`, entries.includes('ENOENT'), entries);
  await cleanup(env);
}
await precheckNeg('bad key', (d) => { d.tables.sessions['bad key'] = d.tables.sessions.s1; }, 'MIGRATION_PRECHECK_FAILED');
await precheckNeg('bad schema', (d) => { d.tables.workbenches['wb-000000000002'].type = 'pdf'; }, 'MIGRATION_PRECHECK_FAILED');
await precheckNeg('bad base64', (d) => { d.tables.workbenches['wb-000000000001'].writeback.last.beforeBytes = '***'; }, 'MIGRATION_PRECHECK_FAILED');
await precheckNeg('double before fields', (d) => { d.tables.workbenches['wb-000000000001'].writeback.last.before = { sha256: 'a'.repeat(64), size: 3 }; }, 'MIGRATION_PRECHECK_FAILED');
await precheckNeg('unknown table', (d) => { d.tables.notes = {}; }, 'MIGRATION_PRECHECK_FAILED');
await precheckNeg('unit version', (d) => { d.unit.version = 2; }, 'MIGRATION_PRECHECK_FAILED');

// 4. Fresh install (no old file): migrates empty state and complete marker; no old file created.
{
  const env = await setup({ makeFile: false });
  const pre = env.migrator.precheck();
  check('fresh precheck ok missing', pre.ok && pre.legacyMissing && pre.counts.sessions === 0);
  const res = await env.migrator.run({ openDomain: env.openDomain });
  check('fresh migration completes with warning', res.ok && res.complete.warnings.includes('legacy-missing') && res.complete.counts.sessions === 0);
  check('fresh does not create legacy file', !existsSync(env.legacyPath));
  await env.migrator.verifyOpenDomain(res.domain, { tables: { sessions: {}, workbenches: {} } });
  await res.domain.close();
  await cleanup(env);
}

// 5. Crash after complete marker? complete corrupt / legacy changed.
{
  const env = await setup();
  const res = await env.migrator.run({ openDomain: env.openDomain });
  await res.domain.close();
  await writeFile(join(env.dataRoot, 'migrations/v2/complete.json'), '{bad json', { mode: 0o600 });
  const pre = env.migrator.precheck();
  check('corrupt complete is detectable', pre.completePresent === true && pre.complete === null);
  await cleanup(env);
}

console.log(`${pass} pass / ${fail} fail`);
process.exitCode = fail ? 1 : 0;
