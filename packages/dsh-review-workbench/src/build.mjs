// 生成三份运行产物：client.js（DSH 客户端 bundle）与 review-assets/*（同源评审壳）。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const read = (name) => readFileSync(resolve(here, name), 'utf8');

/** 只计算运行产物的文本，不写盘；包级测试用它核对源文件与已提交构建产物一致。 */
export function renderReviewOutputs() {
  const protocol = read('protocol.mjs').replace(/^export\s+/gm, '');
  const view = read('view.js');
  const shellCore = read('review-shell-core.js');
  const clientCore = read('client-core.js');
  const css = read('view.css');

  const client = [
    '/* @local/dsh-review-workbench · DSH 客户端（由 src/build.mjs 生成） */',
    'window.__ModuleLoader__.load({',
    '  id: "@local/dsh-review-workbench",',
    '  factory(require) {',
    '    const React = require("react");',
    '    const h = React.createElement;',
    protocol,
    clientCore,
    '  },',
    '});',
    '',
  ].join('\n');

  const assets = {
    'review-shell.js': [
      '/* @local/dsh-review-workbench · 同源评审壳脚本（由 src/build.mjs 生成） */',
      protocol,
      view,
      shellCore,
    ].join('\n'),
    'review.css': css,
    'review.html': [
      '<!doctype html>',
      '<html lang="zh-CN">',
      '<head>',
      '  <meta charset="utf-8">',
      '  <meta name="viewport" content="width=device-width, initial-scale=1">',
      '  <title>共享案台 · 评审工作台</title>',
      '  <link rel="stylesheet" href="review.css">',
      '</head>',
      '<body>',
      '  <div id="reviewRoot"><div class="review-boot">正在载入评审工作台…</div></div>',
      '  <script src="review-shell.js"></script>',
      '</body>',
      '</html>',
      '',
    ].join('\n'),
  };
  return { client, assets };
}

export function writeReviewOutputs() {
  const outputs = renderReviewOutputs();
  writeFileSync(resolve(root, 'client.js'), outputs.client);
  const assetsDir = resolve(root, 'review-assets');
  mkdirSync(assetsDir, { recursive: true });
  for (const [name, text] of Object.entries(outputs.assets)) writeFileSync(resolve(assetsDir, name), text);
  return outputs;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeReviewOutputs();
  console.log('built client.js and review-assets/{review.html,review.css,review-shell.js}');
}
