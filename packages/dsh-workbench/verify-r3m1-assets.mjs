// R3-4 资产注册服务门禁：显式注册表的校验、冲突、归属撤销，以及 M2Server
// 对服务注册表优先/旧 globalThis 符号限期回退的约束。
// 不启动 DSH、不读写真实 profile、不联网。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkbenchAssetRegistry } from './lib/asset-registry.js';
import { M2Server, EXTRA_SHELL_ASSETS_KEY, REVIEW_ASSET_NAMES } from './lib/m2-server.js';

let passed = 0;
const failures = [];
function ok(cond, label, detail) {
  if (cond) {
    passed += 1;
    if (process.env.VERBOSE) console.log('✅ ' + label);
    return;
  }
  failures.push(label);
  console.error('❌ ' + label + (detail ? '\n   ' + detail : ''));
}
function throws(fn, pattern, label) {
  let error = null;
  try { fn(); } catch (err) { error = err; }
  ok(Boolean(error) && pattern.test(String(error && error.message ? error.message : error)), label,
    error ? String(error.message || error) : '未抛出');
}

const tmp = mkdtempSync(join(tmpdir(), 'r3m1-assets-'));
try {
  const dir = join(tmp, 'assets');
  mkdirSync(dir);
  const html = join(dir, 'review.html');
  const css = join(dir, 'review.css');
  const js = join(dir, 'review.js');
  const txt = join(dir, 'note.txt');
  writeFileSync(html, '<!doctype html>');
  writeFileSync(css, 'body {}');
  writeFileSync(js, 'void 0;');
  writeFileSync(txt, 'x');
  const subdir = join(dir, 'dir.html');
  mkdirSync(subdir);

  // ── 注册/查询/列表 ──────────────────────────────────────────────────────
  const registry = new WorkbenchAssetRegistry();
  const disposeHtml = registry.register('review.html', html, 'review-plugin');
  ok(registry.get('review.html') === html, '登记后可查询到绝对路径');
  ok(registry.get('missing.html') === null, '未登记名称返回 null');
  ok(registry.size === 1, 'size 统计正确');
  const listed = registry.list();
  ok(listed.length === 1 && listed[0].name === 'review.html' && listed[0].owner === 'review-plugin', 'list 返回名称与 owner');
  ok(!('absPath' in listed[0]), 'list 不泄露绝对路径');
  registry.register('review.css', css, 'review-plugin');
  registry.register('review.js', js, 'review-plugin');
  ok(registry.size === 3, '可登记多份固定资源');

  // ── 名称/扩展名/owner/路径校验 ──────────────────────────────────────────
  for (const name of ['../x.html', 'Review.html', '-x.html', '.x.html', 'a/b.html', '', 'a'.repeat(61) + '.html']) {
    throws(() => registry.register(name, html, 'p'), /invalid asset name/, `非法名称被拒绝：${JSON.stringify(name.slice(0, 20))}`);
  }
  for (const name of ['x.svg', 'x.json', 'x.txt', 'xhtml', 'x.HTML']) {
    throws(() => registry.register(name, html, 'p'), /unsupported asset extension|invalid asset name/, `非白名单扩展名被拒绝：${name}`);
  }
  for (const owner of ['', '   ', null, undefined, 42, 'o'.repeat(129)]) {
    throws(() => registry.register('new.html', html, owner), /asset owner/, `非法 owner 被拒绝：${String(owner).slice(0, 12)}`);
  }
  throws(() => registry.register('new.html', 'relative.html', 'p'), /must be absolute/, '相对路径被拒绝');
  throws(() => registry.register('new.html', `${dir}/../assets/review.html`, 'p'), /must not contain \.\./, '含 .. 段被拒绝');
  throws(() => registry.register('new.html', join(dir, 'missing.html'), 'p'), /does not exist/, '不存在的文件被拒绝');
  throws(() => registry.register('dir.html', subdir, 'p'), /regular file/, '目录被拒绝');
  throws(() => registry.register('nul.html', `${html}\0`, 'p'), /non-empty absolute path/, 'NUL 字节路径被拒绝');

  // 名称合法的目录或文本文件路径可以登记，读取安全仍由 M2Server 扩展名/预算决定。
  const weird = new WorkbenchAssetRegistry();
  weird.register('note.html', txt, 'p');
  ok(weird.get('note.html') === txt, '登记表不按内容解释文件，只校验登记名与路径');
  const weirdDir = new WorkbenchAssetRegistry();
  throws(() => weirdDir.register('dir.html', subdir, 'p'), /regular file/, '目录路径被拒绝');

  // ── 冲突拒绝与归属撤销 ──────────────────────────────────────────────────
  throws(() => registry.register('review.html', css, 'other-plugin'), /already registered: review\.html/, '重名（不同 owner）被拒绝');
  throws(() => registry.register('review.html', html, 'review-plugin'), /already registered: review\.html/, '重名（相同 owner）被拒绝');
  ok(registry.get('review.html') === html, '重名失败后原有登记不被替换');
  ok(registry.unregister('review.html', 'other-plugin') === false, '非 owner 撤销返回 false');
  ok(registry.get('review.html') === html, '非 owner 撤销不删除条目');
  ok(registry.unregister('review.html', 'review-plugin') === true, 'owner 撤销返回 true');
  ok(registry.get('review.html') === null, '撤销后不可查询');
  ok(registry.unregister('review.html', 'review-plugin') === false, '重复撤销返回 false');

  // disposer 幂等；旧条目的 disposer 不能删除后来同名的新登记。
  disposeHtml();
  disposeHtml();
  ok(registry.get('review.html') === null, 'disposer 幂等');
  const disposeNew = registry.register('review.html', html, 'review-plugin');
  ok(registry.get('review.html') === html, '可重新登记已释放名称');
  disposeHtml();
  ok(registry.get('review.html') === html, '旧 disposer 不误删同名新登记');
  disposeNew();
  ok(registry.get('review.html') === null, '新 disposer 正确撤销');

  // ── M2Server 对服务注册表与限期旧符号回退 ────────────────────────────────
  const original = globalThis[EXTRA_SHELL_ASSETS_KEY];
  try {
    delete globalThis[EXTRA_SHELL_ASSETS_KEY];
    const manager = { resolveCap() { return null; } };
    const server = new M2Server({ manager, shellAssetsDir: dir, assets: registry, port: 0 });
    ok(server._extraShellAssetPath('review.css') === css, 'M2Server 从服务注册表解析资源');
    ok(server._extraShellAssetPath('missing.css') === null, '服务注册表未登记返回 null');

    const legacy = new Map([
      ['review.css', html],
      ['legacy.html', html],
    ]);
    globalThis[EXTRA_SHELL_ASSETS_KEY] = legacy;
    ok(server._extraShellAssetPath('legacy.html') === html, '旧 review 包写 globalThis 时仍可回退读取');
    ok(server._extraShellAssetPath('review.css') === css, '服务注册表优先于旧 globalThis 映射');
    const legacyOnly = new M2Server({ manager, shellAssetsDir: dir, port: 0 });
    ok(legacyOnly._extraShellAssetPath('legacy.html') === html, '未注入服务注册表的旧 Host 仍回退旧符号');
    delete globalThis[EXTRA_SHELL_ASSETS_KEY];

    // ── 批注资源就绪态：三份齐全才 ready，/health 只读暴露 ──────────────────
    ok(REVIEW_ASSET_NAMES.join(',') === 'review.html,review.css,review-shell.js', '批注就绪态检查固定三份资源');
    const readyRegistry = new WorkbenchAssetRegistry();
    const readyServer = new M2Server({ manager, shellAssetsDir: dir, assets: readyRegistry, port: 0 });
    ok(readyServer.reviewAssetsReady() === false, '批注资源未登记时就绪态为 false');
    readyRegistry.register('review.html', html, 'review-plugin');
    readyRegistry.register('review.css', css, 'review-plugin');
    ok(readyServer.reviewAssetsReady() === false, '批注资源缺一份时仍未就绪');
    readyRegistry.register('review-shell.js', js, 'review-plugin');
    ok(readyServer.reviewAssetsReady() === true, '三份批注资源登记后就绪');
    const { port: readyPort } = await readyServer.listen();
    try {
      const health1 = await (await fetch(`http://127.0.0.1:${readyPort}/health`)).json();
      ok(health1.ok === true && health1.reviewAssets && health1.reviewAssets.available === true, '/health 返回批注资源就绪态 true');
      readyRegistry.unregister('review-shell.js', 'review-plugin');
      const health2 = await (await fetch(`http://127.0.0.1:${readyPort}/health`)).json();
      ok(health2.reviewAssets && health2.reviewAssets.available === false, '/health 在缺件时返回就绪态 false');
    } finally {
      await readyServer.dispose();
    }

    throws(() => new M2Server({ manager, shellAssetsDir: dir, assets: {}, port: 0 }), /provide get\(name\)/, '无效 assets 服务对象被拒绝');
    throws(() => new M2Server({ manager, shellAssetsDir: dir, assets: [], port: 0 }), /provide get\(name\)/, '数组不是有效 assets 注册表');
  } finally {
    if (original === undefined) delete globalThis[EXTRA_SHELL_ASSETS_KEY];
    else globalThis[EXTRA_SHELL_ASSETS_KEY] = original;
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log('\n' + (failures.length === 0
  ? `✅ R3-4 资产注册服务全部通过（${passed} 项）`
  : `❌ R3-4 资产注册服务 ${failures.length} 项失败（通过 ${passed} 项）`));
process.exit(failures.length === 0 ? 0 : 1);
