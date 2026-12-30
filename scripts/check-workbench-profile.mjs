#!/usr/bin/env node
// 共享案台真实 profile 的只读检查。它只读文件并访问本机 /health，不写 profile、
// 不加载插件、不启动服务。用于安装、升级、事故恢复后确认“双清单 + 链接 + 资源 +
// pnpm store + 运行态就绪”一致；退出码 1 表示有任一硬性不一致。
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGES = [
  { key: 'workbench', name: '@local/dsh-workbench', path: join(repoRoot, 'packages/dsh-workbench') },
  { key: 'review', name: '@local/dsh-review-workbench', path: join(repoRoot, 'packages/dsh-review-workbench') },
];
const REVIEW_ASSETS = ['review.html', 'review.css', 'review-shell.js'];

function argValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 && index + 1 < process.argv.length ? process.argv[index + 1] : null;
}
function flag(name) { return process.argv.includes(name); }

const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh');
const profileDir = resolve(argValue('--profile') || join(dshHome, 'profiles', 'desktop'));
const operationsPath = argValue('--operations')
  || join(homedir(), 'Library', 'Application Support', '@deepseek-ai', 'dsh-desktop', 'plugin-operations', 'operations.jsonl');
const port = Number(argValue('--port') || 45831);
const skipHealth = flag('--no-health');

const failures = [];
const warnings = [];
function pass(message) { console.log('✅ ' + message); }
function fail(message) { failures.push(message); console.log('❌ ' + message); }
function warn(message) { warnings.push(message); console.log('⚠️  ' + message); }
function info(message) { console.log('ℹ️  ' + message); }
function readText(path) {
  try { return readFileSync(path, 'utf8'); } catch { return null; }
}
function readJson(path) {
  const text = readText(path);
  if (text === null) return null;
  try { return JSON.parse(text); } catch { return null; }
}
function parseModulesStoreDir(text) {
  const match = text && /^\s*"storeDir":\s*"([^"]+)"\s*,?\s*$/m.exec(text);
  return match ? match[1] : null;
}
function parseWorkspaceStoreDir(text) {
  const match = text && /^\s*storeDir:\s*(\S+)\s*$/m.exec(text);
  return match ? match[1].replace(/^['"]|['"]$/g, '') : null;
}

console.log(`共享案台 profile 检查 — ${profileDir}`);
const packagePath = join(profileDir, 'package.json');
const packageJson = readJson(packagePath);
if (!packageJson) {
  fail(`无法读取 profile package.json：${packagePath}`);
} else {
  const dependencies = packageJson.dependencies && typeof packageJson.dependencies === 'object' ? packageJson.dependencies : {};
  const bundles = packageJson.dsh && packageJson.dsh.profile && Array.isArray(packageJson.dsh.profile.bundles)
    ? packageJson.dsh.profile.bundles : [];
  for (const pkg of PACKAGES) {
    const linked = join(profileDir, 'node_modules', pkg.name);
    const linkTarget = existsSync(linked) ? (() => { try { return realpathSync(linked); } catch { return null; } })() : null;
    if (Object.prototype.hasOwnProperty.call(dependencies, pkg.name)) pass(`${pkg.name} 在 dependencies 中`);
    else fail(`${pkg.name} 不在 dependencies 中`);
    if (bundles.includes(pkg.name)) pass(`${pkg.name} 在 dsh.profile.bundles 中`);
    else fail(`${pkg.name} 不在 dsh.profile.bundles 中`);
    if (linkTarget) pass(`${pkg.name} 的 node_modules 链接可解析 → ${linkTarget}`);
    else fail(`${pkg.name} 的 node_modules 链接缺失或不可解析：${linked}`);
    const actualPackage = linkTarget ? readJson(join(linkTarget, 'package.json')) : null;
    if (actualPackage && actualPackage.name === pkg.name) pass(`${pkg.name} 链接指向同名包`);
    else if (actualPackage) fail(`${pkg.name} 链接指向了 ${actualPackage.name || '未知包'}，不是同名包`);
  }
  const workbenchIndex = bundles.indexOf(PACKAGES[0].name);
  const reviewIndex = bundles.indexOf(PACKAGES[1].name);
  if (workbenchIndex >= 0 && reviewIndex >= 0) {
    if (workbenchIndex < reviewIndex) pass('bundles 顺序：workbench 在 review 之前');
    else warn('bundles 顺序：review 排在 workbench 之前；建议调整为 workbench 在前');
  }
}

const reviewPackageDir = PACKAGES[1].path;
for (const asset of REVIEW_ASSETS) {
  const path = join(reviewPackageDir, 'review-assets', asset);
  if (existsSync(path)) pass(`评审资源存在：${asset}`);
  else fail(`评审资源缺失：${path}`);
}

const modulesYaml = readText(join(profileDir, 'node_modules', '.modules.yaml'));
const workspaceYaml = readText(join(profileDir, 'pnpm-workspace.yaml'));
const modulesStoreDir = parseModulesStoreDir(modulesYaml);
const workspaceStoreDir = parseWorkspaceStoreDir(workspaceYaml);
if (modulesStoreDir) info(`node_modules 当前链接的 pnpm store：${modulesStoreDir}`);
else warn('node_modules/.modules.yaml 未记录 storeDir');
if (workspaceStoreDir) info(`pnpm-workspace.yaml 固定的 storeDir：${workspaceStoreDir}`);
else warn('pnpm-workspace.yaml 未固定 storeDir；DSH 插件管理可能按默认 store 运行，导致安装/移除半失败');
if (modulesStoreDir && workspaceStoreDir && resolve(modulesStoreDir) !== resolve(workspaceStoreDir)) {
  fail('pnpm store 不一致：node_modules 的 storeDir 与 pnpm-workspace.yaml 不同');
} else if (modulesStoreDir && workspaceStoreDir) {
  pass('pnpm store 与 profile 配置一致');
}

let operations = [];
const operationsText = readText(operationsPath);
if (operationsText) {
  operations = operationsText.split(/\r?\n/).map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
}
if (!operationsText) {
  info(`未读到插件操作日志：${operationsPath}`);
} else {
  const last = [...operations].reverse().find((row) => row.operation && row.operation.target === PACKAGES[1].name);
  if (!last) {
    info('插件操作日志中没有 @local/dsh-review-workbench 记录');
  } else {
    const op = last.operation;
    const phase = op.phase || 'unknown';
    const application = op.application || '';
    const summary = `${op.reason || '?'} ${op.stage || '?'} → ${phase}${application ? ' / ' + application : ''}${op.changed ? ' / changed=true' : ''}`;
    if (application === 'failed' && op.changed === true) {
      const bundles = packageJson && packageJson.dsh && packageJson.dsh.profile && Array.isArray(packageJson.dsh.profile.bundles)
        ? packageJson.dsh.profile.bundles : [];
      if (bundles.includes(PACKAGES[1].name)) warn(`最近一次评审插件操作是失败但已改动（${summary}）；当前双清单已恢复，需完整重启并确认 /health`);
      else fail(`最近一次评审插件操作失败但仍改动了配置（${summary}），且当前 bundle 缺失`);
    } else if (application === 'failed') {
      warn(`最近一次评审插件操作失败（${summary}）；请确认双清单与运行态`);
    } else {
      pass(`最近一次评审插件操作：${summary}`);
    }
  }
}

if (skipHealth) {
  info('已跳过 /health 运行态检查（--no-health）');
} else {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1200) });
    if (!response.ok) {
      warn(`/health 返回 HTTP ${response.status}；无法确认当前运行中的批注资源`);
    } else {
      const health = await response.json();
      if (health && health.reviewAssets && health.reviewAssets.available === true) pass('当前运行中的 Host 已登记三份批注资源');
      else if (health && health.reviewAssets && health.reviewAssets.available === false) fail('当前运行中的 Host 尚未登记批注资源；请完全退出并重开 DSH');
      else warn('/health 未返回 reviewAssets 字段；当前 Host 版本可能早于本次诊断加固');
    }
  } catch {
    info(`未访问到运行中的案台服务（127.0.0.1:${port}/health）；可能未运行，跳过运行态判断`);
  }
}

console.log('');
if (failures.length) {
  console.log(`❌ 检查未通过：${failures.length} 项失败${warnings.length ? `，${warnings.length} 项警告` : ''}`);
  process.exitCode = 1;
} else {
  console.log(`✅ profile 检查通过${warnings.length ? `（${warnings.length} 项警告）` : ''}`);
}
