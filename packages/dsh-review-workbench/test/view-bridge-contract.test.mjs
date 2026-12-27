import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderReviewOutputs } from '../src/build.mjs';

// R1-1：评审壳与成果 iframe 跨源后，评审壳视图不再读写子文档 DOM，
// 只能经 dsh-workbench-m2-bridge 与产物精确 origin 通信。
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const view = readFileSync(resolve(root, 'src/view.js'), 'utf8');
const { assets } = renderReviewOutputs();
const built = assets['review-shell.js'];

test('R1-1：评审视图不再读取/操作产物 iframe 的 DOM', () => {
  assert.doesNotMatch(view, /contentDocument/);
  assert.doesNotMatch(view, /contentWindow\.document/);
  assert.doesNotMatch(view, /getChildDoc|getTarget\s*\(|targetRectInPane|childDoc|childWin/);
  assert.doesNotMatch(built, /contentDocument/);
});

test('R1-1：评审视图向产物发消息必须带精确 targetOrigin，不再使用通配符', () => {
  assert.doesNotMatch(view, /postMessage\([^)]*['"]\*['"]/);
  assert.match(view, /frame\.contentWindow\.postMessage\(message, artifactOrigin\)/);
});

test('R1-3：评审壳↔Host 精确父源，取不到则 fail-closed', () => {
  // 整个构建产物（核心 + 视图）不再有任何 targetOrigin='*' 的 postMessage。
  assert.doesNotMatch(built, /postMessage\([^)]*['"]\*['"]/);
  assert.match(built, /location\.ancestorOrigins\[0\]/);
  assert.match(built, /new URL\(document\.referrer\)\.origin/);
  assert.match(built, /function resolveParentOrigin\(\)/);
  assert.match(built, /const PARENT_ORIGIN = resolveParentOrigin\(\)/);
  assert.match(built, /if \(!PARENT_ORIGIN\) return/);
  assert.ok(built.includes('window.parent.postMessage({ channel: CHANNEL, ...message }, PARENT_ORIGIN)'), '出站必须用 PARENT_ORIGIN');
  // 入站必须同时校验 origin 与 source，且 origin 校验先于读取 event.data。
  const inbound = built.slice(built.indexOf("window.addEventListener('message', (event) => {"));
  assert.match(inbound, /if \(!PARENT_ORIGIN\) return;\s+if \(event\.origin !== PARENT_ORIGIN\) return;\s+if \(event\.source !== window\.parent\) return;\s+const message = event\.data;/);
});

test('R1-1：桥消息监听校验 source / origin / channel 后再分发', () => {
  assert.match(view, /event\.source !== frame\.contentWindow/);
  assert.match(view, /event\.origin !== artifactOrigin/);
  assert.match(view, /message\.channel !== BRIDGE_CHANNEL/);
  for (const type of ['bridge-ready', 'bridge-hover', 'bridge-scroll', 'bridge-selection', 'bridge-annotation-geometry']) {
    assert.ok(view.includes(`case '${type}':`), `缺少 ${type} 处理`);
  }
  for (const type of ['bridge-mode', 'bridge-annotations', 'bridge-scroll-to']) {
    assert.ok(view.includes(`sendBridge('${type}'`), `缺少 ${type} 发送`);
  }
});

test('R1-1：握手只以 bridge-ready 判定成功，超时展示可重试入口', () => {
  assert.match(view, /LOAD_TIMEOUT_MS = 10000/);
  assert.match(view, /function beginBridgeHandshake/);
  assert.match(view, /case 'bridge-ready':/);
  assert.match(view, /showLoadFailure\(\)/);
  assert.match(view, /data-action="retry-artifact-load"/);
  assert.match(view, /case 'retry-artifact-load': retryArtifactLoad\(\)/);
  assert.doesNotMatch(view, /frame\.addEventListener\('load'/);
});
