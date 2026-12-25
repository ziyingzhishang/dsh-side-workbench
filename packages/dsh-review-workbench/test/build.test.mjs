import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderReviewOutputs } from '../src/build.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => readFileSync(resolve(root, name), 'utf8');

test('提交的客户端 bundle 与当前源文件一致', () => {
  const { client } = renderReviewOutputs();
  assert.equal(read('client.js'), client);
  assert.match(client, /id: "@local\/dsh-review-workbench"/);
  assert.match(client, /conversation\.input\.dock/);
});

test('提交的同源评审壳资源与当前源文件一致', () => {
  const { assets } = renderReviewOutputs();
  for (const [name, text] of Object.entries(assets)) {
    assert.equal(read(`review-assets/${name}`), text, name);
  }
  assert.match(assets['review.html'], /<script src="review-shell\.js"><\/script>/);
  assert.doesNotMatch(assets['review.html'], /<script(?![^>]*\bsrc=)[^>]*>/);
});
