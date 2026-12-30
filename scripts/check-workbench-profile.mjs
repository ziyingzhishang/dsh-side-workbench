#!/usr/bin/env node
// 共享案台真实 profile 的只读检查。它只读文件并访问本机 /health，不写 profile、
// 不加载插件、不启动服务。用于安装、升级、事故恢复后确认“清单 + 链接 + 资源 +
// pnpm store + 运行态就绪”一致；退出码 1 表示有任一硬性不一致。
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WORKBENCH = { key: 'workbench', name: '@local/dsh-workbench', path: join(repoRoot, 'packages/dsh-workbench') };
const LEGACY_REVIEW = '@local/dsh-review-workbench';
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
let currentDependencies = {};
let currentBundles = [];
if (!packageJson) {
  fail(`无法读取 profile package.json：${packagePath}`);
} else {
  currentDependencies = packageJson.dependencies && typeof packageJson.dependencies === 'object' ? packageJson.dependencies : {};
  currentBundles = packageJson.dsh && packageJson.dsh.profile && Array.isArray(packageJson.dsh.profile.bundles)
    ? packageJson.dsh.profile.bundles : [];
  const linked = join(profileDir, 'node_modules', WORKBENCH.name);
  const linkTarget = existsSync(linked) ? (() => { try { return realpathSync(linked); } catch { return null; } })() : null;
  if (Object.prototype.hasOwnProperty.call(currentDependencies, WORKBENCH.name)) pass(`${WORKBENCH.name} 在 dependencies 中`);
  else fail(`${WORKBENCH.name} 不在 dependencies 中`);
  if (currentBundles.includes(WORKBENCH.name)) pass(`${WORKBENCH.name} 在 dsh.profile.bundles 中`);
  else fail(`${WORKBENCH.name} 不在 dsh.profile.bundles 中`);
  if (linkTarget) pass(`${WORKBENCH.name} 的 node_modules 链接可解析 → ${linkTarget}`);
  else fail(`${WORKBENCH.name} 的 node_modules 链接缺失或不可解析：${linked}`);
  const actualPackage = linkTarget ? readJson(join(linkTarget, 'package.json')) : null;
  if (actualPackage && actualPackage.name === WORKBENCH.name) pass(`${WORKBENCH.name} 链接指向同名包`);
  else if (actualPackage) fail(`${WORKBENCH.name} 链接指向了 ${actualPackage.name || '未知包'}，不是同名包`);

  const legacyListed = Object.prototype.hasOwnProperty.call(currentDependencies, LEGACY_REVIEW)
    || currentBundles.includes(LEGACY_REVIEW);
  if (legacyListed) {
    fail(`旧 ${LEGACY_REVIEW} 仍在 profile 的 dependencies/bundles 中；该包已整体并入 ${WORKBENCH.name}，请移除后完全退出并重开 DSH`);
  } else {
    pass(`profile 不再包含已退役的 ${LEGACY_REVIEW}`);
  }
  const legacyLink = join(profileDir, 'node_modules', '@local', 'dsh-review-workbench');
  let legacyLinkPresent = false;
  try { lstatSync(legacyLink); legacyLinkPresent = true; } catch { /* 残留链接由下一次依赖安装清理 */ }
  if (legacyLinkPresent && !legacyListed) {
    warn(`node_modules 仍残留 ${LEGACY_REVIEW} 链接；建议在 profile 重新安装依赖后清理`);
  }
}

for (const asset of REVIEW_ASSETS) {
  const path = join(WORKBENCH.path, 'review-assets', asset);
  if (existsSync(path)) pass(`批注资源存在：${asset}`);
  else fail(`批注资源缺失：${path}`);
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
  const last = [...operations].reverse().find((row) => row.operation && row.operation.target === WORKBENCH.name);
  if (!last) {
    info(`插件操作日志中没有 ${WORKBENCH.name} 记录`);
  } else {
    const op = last.operation;
    const phase = op.phase || 'unknown';
    const application = op.application || '';
    const summary = `${op.reason || '?'} ${op.stage || '?'} → ${phase}${application ? ' / ' + application : ''}${op.changed ? ' / changed=true' : ''}`;
    if (application === 'failed' && op.changed === true) {
      if (currentBundles.includes(WORKBENCH.name)) warn(`最近一次案台插件操作失败但已改动（${summary}）；当前清单已恢复，需完整重启并确认 /health`);
      else fail(`最近一次案台插件操作失败但仍改动了配置（${summary}），且当前 bundle 缺失`);
    } else if (application === 'failed') {
      warn(`最近一次案台插件操作失败（${summary}）；请确认清单与运行态`);
    } else {
      pass(`最近一次案台插件操作：${summary}`);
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
      else if (health && health.reviewAssets && health.reviewAssets.available === false) fail(`当前运行中的 Host 尚未登记批注资源；请确认 profile 已启用 ${WORKBENCH.name} 并完整重启 DSH`);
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
