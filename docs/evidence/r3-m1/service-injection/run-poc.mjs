#!/usr/bin/env node
/**
 * R3-M1 / R3-4 准入：在隔离 DSH profile 中验证 provider ctx.provide 与
 * consumer inject 的真实 Cordis 服务注入。只用临时 DSH_HOME/临时工作区，
 * 不读取或修改真实 ~/.dsh 与真实 profile。
 */
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const DSH_APP = process.env.DSH_APP_BIN ?? '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness';
const DSH_BIN = process.env.DSH_BIN ?? '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js';
const KEEP = process.env.KEEP === '1';
const runRoot = await mkdtemp(join(tmpdir(), 'r3m1-service-poc-'));
const home = join(runRoot, 'home');
const workspace = join(runRoot, 'workspace');
const outFile = join(runRoot, 'consumer-result.json');
await mkdir(home, { recursive: true });
await mkdir(workspace, { recursive: true });

const delay = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
const run = (command, args, options = {}) => new Promise((resolveRun, reject) => {
  const child = spawn(command, args, {
    cwd: options.cwd ?? workspace,
    env: options.env ?? process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} reject(new Error(`timeout: ${command} ${args.join(' ')}`)); }, options.timeout ?? 120_000);
  child.on('error', (error) => { clearTimeout(timer); reject(error); });
  child.on('exit', (code, signal) => {
    clearTimeout(timer);
    if (code === 0) resolveRun({ stdout, stderr });
    else reject(new Error(`command failed (${code}/${signal}): ${command} ${args.join(' ')}\n${stdout.slice(-3000)}\n${stderr.slice(-3000)}`));
  });
});

let child = null;
const baseEnv = { ...process.env, DSH_HOME: home, ELECTRON_RUN_AS_NODE: '1' };
const result = { ok: false, isolatedHome: home, checks: {}, dsh: {} };
try {
  await run(DSH_APP, [DSH_BIN, 'web', '--help'], { env: baseEnv });
  for (const name of ['provider', 'consumer']) {
    await run(DSH_APP, [DSH_BIN, 'plugin', '--profile', 'web', 'add', `link:${join(here, name)}`], { env: baseEnv });
  }
  const profileDir = join(home, 'profiles', 'web');
  const profilePackage = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'));
  result.isolated = profileDir.startsWith(runRoot) && workspace.startsWith(runRoot);
  result.profileDependencies = profilePackage.dependencies;
  result.profileBundles = profilePackage.dsh?.profile?.bundles ?? [];

  const dshLog = { stdout: '', stderr: '' };
  child = spawn(DSH_APP, [DSH_BIN, 'web', '--no-open', '--port', '0'], {
    cwd: workspace,
    env: { ...baseEnv, R3M1_POC_OUT: outFile },
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => { dshLog.stdout += chunk; });
  child.stderr.on('data', (chunk) => { dshLog.stderr += chunk; });

  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline && !existsSync(outFile)) {
    if (child.exitCode !== null) throw new Error(`DSH exited before consumer wrote result (code=${child.exitCode})`);
    await delay(200);
  }
  if (!existsSync(outFile)) throw new Error('consumer did not write result within 90s');
  result.consumer = JSON.parse(await readFile(outFile, 'utf8'));
  result.checks = result.consumer.checks;
  const urlDeadline = Date.now() + 30_000;
  while (Date.now() < urlDeadline && !/dsh web: http:\/\/127\.0\.0\.1:\d+/.test(dshLog.stdout)) {
    if (child.exitCode !== null) break;
    await delay(200);
  }
  const urlSeen = /dsh web: http:\/\/127\.0\.0\.1:\d+/.test(dshLog.stdout);
  result.ok = result.isolated === true
    && urlSeen
    && Array.isArray(result.profileBundles)
    && result.profileBundles.includes('@local/r3m1-provider')
    && result.profileBundles.includes('@local/r3m1-consumer')
    && result.consumer.checks?.ok === true;
  result.dsh = {
    urlSeen,
    stdoutTail: dshLog.stdout.slice(-2000).replace(/token=[^&\s"']+/g, 'token=***'),
    stderrTail: dshLog.stderr.slice(-2000).replace(/token=[^&\s"']+/g, 'token=***'),
  };
} catch (error) {
  result.error = String(error?.stack || error);
} finally {
  if (child && child.exitCode === null) {
    try { process.kill(-child.pid, 'SIGTERM'); } catch {}
    await Promise.race([new Promise((resolveExit) => child.once('exit', resolveExit)), delay(3000)]);
    if (child.exitCode === null) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
  }
  await writeFile(join(here, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, null, 2));
  if (!KEEP) await rm(runRoot, { recursive: true, force: true });
  else console.log(`kept: ${runRoot}`);
}
if (!result.ok) process.exitCode = 1;
