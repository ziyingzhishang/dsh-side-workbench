#!/usr/bin/env node
// R4-Prep 文档链接检查：只检查被传入 Markdown 文件中的相对文件链接。
// 用法（仓库根）：node docs/evidence/r4-prep/check-links.mjs <markdown files...>
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('usage: node check-links.mjs <markdown files...>');
  process.exit(2);
}

let total = 0;
let missing = 0;
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  const re = /!?\[[^\]]*\]\(([^)]+)\)/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    let target = match[1].trim();
    if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1);
    target = target.replace(/\s+"[^"]*"$/, '');
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    target = target.split('#')[0].split('?')[0];
    if (!target) continue;
    total += 1;
    const resolved = resolve(dirname(file), decodeURIComponent(target));
    if (!existsSync(resolved)) {
      missing += 1;
      console.log(`MISSING ${file} -> ${target}`);
    }
  }
}
console.log(`FILES_CHECKED=${files.length} LINKS_CHECKED=${total} MISSING=${missing}`);
process.exit(missing ? 1 : 0);
