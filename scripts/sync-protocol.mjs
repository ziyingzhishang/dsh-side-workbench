// R3-5：从权威源 packages/workbench-core/protocol.js 同步所有协议副本。
// 生成目标：主包 review/src/protocol.mjs、client-m2.js 内嵌协议块、vendor 副本与 index 导出，
// 并调用主包批注壳 build 重新生成 review-assets/review-shell.js。重复运行结果不变（幂等）。
// 用法：在仓库根执行 `npm run sync:protocol`。
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeReviewOutputs } from '../packages/dsh-workbench/review/src/build.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const path = (rel) => resolve(repoRoot, rel);

const CANONICAL = 'packages/workbench-core/protocol.js';
const CANONICAL_INDEX = 'packages/workbench-core/index.js';
const REVIEW_PROTOCOL = 'packages/dsh-workbench/review/src/protocol.mjs';
const CLIENT = 'packages/dsh-workbench/client-m2.js';
const VENDOR_PROTOCOL = 'packages/dsh-workbench/vendor/workbench-core/protocol.js';
const VENDOR_INDEX = 'packages/dsh-workbench/vendor/workbench-core/index.js';

const CLIENT_BLOCK_START = '// @protocol-block:start (R3-5: generated from packages/workbench-core/protocol.js by `npm run sync:protocol`; do not edit)';
const CLIENT_BLOCK_END = '// @protocol-block:end';

// 与现有 vendor 快照首部说明保持一致；verify-m1-core 比较时会剥掉首部注释。
const VENDOR_PREAMBLE = [
  '// @local/workbench-core 的随包快照（vendor 副本）。',
  '// 为了让 `npm pack` 出的 tarball 在干净目录解包后无需 registry 即可导入，',
  '// 这里复制了一份 workbench-core 纯状态核心源码；发布前请与',
  '// packages/workbench-core 保持同步（该目录是权威来源）。',
  '',
].join('\n');

const stripExports = (source) => source.replace(/^export\s+/gm, '');
const read = (rel) => readFileSync(path(rel), 'utf8');

function writeIfChanged(rel, next) {
  const target = path(rel);
  const prev = existsSync(target) ? readFileSync(target, 'utf8') : null;
  if (prev === next) {
    console.log(`  = ${rel}（已最新）`);
    return;
  }
  writeFileSync(target, next);
  console.log(`  ~ ${rel}（已同步）`);
}

/** 用起止标记定位 client-m2.js 的协议块；标记缺失/重复/顺序错误时抛错退出。 */
function replaceMarkedBlock(source, startMarker, endMarker, body) {
  const count = (marker) => source.split(marker).length - 1;
  if (count(startMarker) !== 1) throw new Error(`client-m2.js 缺少或重复起止标记：${startMarker}`);
  if (count(endMarker) !== 1) throw new Error(`client-m2.js 缺少或重复起止标记：${endMarker}`);
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);
  if (end < 0) throw new Error('client-m2.js 协议块起止标记顺序错误');
  const before = source.slice(0, start);
  const after = source.slice(end + endMarker.length);
  return `${before}${startMarker}\n${body}\n${endMarker}${after}`;
}

function main() {
  const canonical = read(CANONICAL);
  const canonicalIndex = read(CANONICAL_INDEX);
  const clientBody = stripExports(canonical).replace(/\n+$/, '');

  console.log('R3-5 同步协议单一来源：');
  // 1. 主包 review/src/protocol.mjs：逐字副本（保留 export）。
  writeIfChanged(REVIEW_PROTOCOL, canonical);

  // 2. client-m2.js 内嵌协议块：仅去掉 export，块内含全部协议函数/常量。
  const client = read(CLIENT);
  writeIfChanged(CLIENT, replaceMarkedBlock(client, CLIENT_BLOCK_START, CLIENT_BLOCK_END, clientBody));

  // 3. vendor 副本：protocol.js 与 index.js 都加 vendor 首部说明。
  writeIfChanged(VENDOR_PROTOCOL, VENDOR_PREAMBLE + canonical);
  writeIfChanged(VENDOR_INDEX, VENDOR_PREAMBLE + canonicalIndex);

  // 4. 评审壳构建产物（review-assets/review-shell.js 等）。
  writeReviewOutputs();
  console.log('  ~ packages/dsh-workbench/review-assets/*（已由主包批注壳 build 重新生成）');
}

try {
  main();
} catch (err) {
  console.error('❌ sync:protocol 失败：' + (err && err.message ? err.message : String(err)));
  process.exit(1);
}
