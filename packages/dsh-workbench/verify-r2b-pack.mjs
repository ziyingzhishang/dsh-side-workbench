// R2b W5-3：tarball 干净安装/导入验证（独立于默认离线门禁，需要 npm registry/cache）。
// 将当前包打包后在全新临时目录安装其运行时依赖，再从包名入口导入；不修改工作树。
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const KEEP = process.argv.includes('--keep');
const tmp = mkdtempSync(join(tmpdir(), 'r2b-pack-'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
let pass = 0; let fail = 0;
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('ok - ' + name); }
  else { fail += 1; console.error('FAIL', name, detail === undefined ? '' : String(detail).slice(0, 500)); }
}
try {
  execFileSync(npm, ['pack', '--pack-destination', tmp, HERE], { stdio: ['ignore', 'pipe', 'pipe'], cwd: tmp });
  const tgz = readdirSync(tmp).find((name) => name.endsWith('.tgz'));
  check('npm pack 生成 tarball', Boolean(tgz), readdirSync(tmp).join(','));
  if (!tgz) throw new Error('tarball 未生成');
  const tgzPath = join(tmp, tgz);
  const files = execFileSync('tar', ['-tzf', tgzPath], { encoding: 'utf8' }).trim().split('\n');
  for (const required of [
    'package/index.js', 'package/lib/m2-manager.js', 'package/lib/r2b-domain.js',
    'package/lib/r2b-lease.js', 'package/lib/r2b-migration.js', 'package/lib/r2b-intent.js',
    'package/lib/r2b-internal.js', 'package/lib/m4-history.js', 'package/package.json',
  ]) check('tarball 包含 ' + required, files.includes(required));
  const packedPkg = JSON.parse(execFileSync('tar', ['-xOf', tgzPath, 'package/package.json'], { encoding: 'utf8' }));
  check('tarball 声明 zod 精确依赖', packedPkg.dependencies && packedPkg.dependencies.zod === '4.6.6', JSON.stringify(packedPkg.dependencies));
  check('tarball 声明 storage-domain 精确 peer', packedPkg.peerDependencies && packedPkg.peerDependencies['@deepseek-ai/dsh-storage-domain'] === '0.4.0-rc.1', JSON.stringify(packedPkg.peerDependencies));

  const proj = join(tmp, 'proj');
  mkdirSync(proj, { recursive: true });
  writeFileSync(join(proj, 'package.json'), JSON.stringify({
    name: 'r2b-pack-probe', private: true, type: 'module',
    dependencies: { '@local/dsh-workbench': 'file:' + tgzPath },
  }, null, 2) + '\n');
  execFileSync(npm, ['install', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: proj, stdio: ['ignore', 'pipe', 'pipe'] });
  const installed = JSON.parse(readFileSync(join(proj, 'node_modules/@local/dsh-workbench/package.json'), 'utf8'));
  check('干净安装包含 @local/dsh-workbench@' + installed.version, installed.version === packedPkg.version, installed.version);
  const probe = execFileSync(process.execPath, ['--input-type=module', '-e',
    "const m=await import('@local/dsh-workbench'); console.log('IMPORT_OK '+Object.keys(m).sort().join(','));"],
  { cwd: proj, encoding: 'utf8' }).trim();
  check('干净目录按包名入口导入成功', probe.startsWith('IMPORT_OK '), probe);
  for (const name of ['M2_ENTRY_SESSION_UNAVAILABLE', 'apply', 'buildM2Prompt', 'inject', 'name', 'resolveM2Entry']) {
    check('导入包含导出 ' + name, probe.split(' ')[1].split(',').includes(name), probe);
  }
} finally {
  if (!KEEP) rmSync(tmp, { recursive: true, force: true });
  else console.log('保留临时目录：' + tmp);
}
console.log(`R2b pack verify: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exitCode = 1;
