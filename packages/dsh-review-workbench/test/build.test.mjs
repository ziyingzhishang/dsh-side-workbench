import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderReviewOutputs } from '../src/build.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => readFileSync(resolve(root, name), 'utf8');

test('M6b：评审包不再生成独立 DSH 客户端 bundle', () => {
  const outputs = renderReviewOutputs();
  assert.deepEqual(Object.keys(outputs), ['assets']);
  assert.equal(existsSync(resolve(root, 'client.js')), false);
  assert.equal(existsSync(resolve(root, 'src/client-core.js')), false);
  const manifest = JSON.parse(read('package.json'));
  assert.equal(manifest.exports['./client'], undefined);
  assert.equal(manifest.dsh.client, undefined);
});

test('提交的同源评审壳资源与当前源文件一致', () => {
  const { assets } = renderReviewOutputs();
  for (const [name, text] of Object.entries(assets)) {
    assert.equal(read(`review-assets/${name}`), text, name);
  }
  assert.match(assets['review.html'], /<script src="review-shell\.js"><\/script>/);
  assert.doesNotMatch(assets['review.html'], /<script(?![^>]*\bsrc=)[^>]*>/);
});

test('R3-5：src/protocol.mjs 是 workbench-core/protocol.js 的逐字副本', () => {
  const canonical = readFileSync(resolve(root, '../workbench-core/protocol.js'), 'utf8');
  assert.equal(read('src/protocol.mjs'), canonical);
});
