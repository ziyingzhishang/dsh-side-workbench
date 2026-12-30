import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderReviewOutputs } from '../src/build.mjs';

const reviewRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packageRoot = resolve(reviewRoot, '..');
const readReview = (name) => readFileSync(resolve(reviewRoot, name), 'utf8');
const readPackage = (name) => readFileSync(resolve(packageRoot, name), 'utf8');

test('M6b：主包是唯一插件，不再生成独立评审客户端或独立评审包', () => {
  const outputs = renderReviewOutputs();
  assert.deepEqual(Object.keys(outputs), ['assets']);
  assert.equal(existsSync(resolve(reviewRoot, 'client.js')), false);
  assert.equal(existsSync(resolve(reviewRoot, 'src/client-core.js')), false);
  assert.equal(existsSync(resolve(packageRoot, '../dsh-review-workbench')), false);
  const manifest = JSON.parse(readPackage('package.json'));
  assert.equal(manifest.name, '@local/dsh-workbench');
  assert.equal(manifest.exports['./client'], './client-m2.js');
  assert.ok(manifest.files.includes('review-assets'));
  assert.equal(manifest.dsh.client.platform, 'web');
});

test('提交的同源批注壳资源与当前源文件一致', () => {
  const { assets } = renderReviewOutputs();
  for (const [name, text] of Object.entries(assets)) {
    assert.equal(readFileSync(resolve(packageRoot, 'review-assets', name), 'utf8'), text, name);
  }
  assert.match(assets['review.html'], /<script src="review-shell\.js"><\/script>/);
  assert.doesNotMatch(assets['review.html'], /<script(?![^>]*\bsrc=)[^>]*>/);
});

test('R3-5：review/src/protocol.mjs 是 workbench-core/protocol.js 的逐字副本', () => {
  const canonical = readFileSync(resolve(packageRoot, '../workbench-core/protocol.js'), 'utf8');
  assert.equal(readReview('src/protocol.mjs'), canonical);
});
