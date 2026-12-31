import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { M2Server, EXTRA_SHELL_ASSETS_KEY, REVIEW_ASSET_NAMES } from '../../lib/m2-server.js';
import { WorkbenchAssetRegistry } from '../../lib/asset-registry.js';
import { registerReviewAssets } from '../../lib/review-assets.js';
import { apply as applyPlugin, name as pluginName } from '../../index.js';

const reviewRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packageRoot = resolve(reviewRoot, '..');
const assetsDir = resolve(packageRoot, 'review-assets');
const shellAssetsDir = resolve(packageRoot, 'm2-assets');
const CAP = 'a'.repeat(48);
const ID = 'wb-abcd';
const REVIEW_NAMES = [...REVIEW_ASSET_NAMES].sort();

function request(port, path, { method = 'GET', artifactId = ID } = {}) {
  return new Promise((resolvePromise, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path,
      method,
      headers: { host: `${artifactId}.localhost:${port}` },
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolvePromise({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('registerReviewAssets 登记固定三个同源批注壳资源，owner 归主插件', () => {
  const registry = new WorkbenchAssetRegistry();
  const original = globalThis[EXTRA_SHELL_ASSETS_KEY];
  try {
    delete globalThis[EXTRA_SHELL_ASSETS_KEY];
    const dispose = registerReviewAssets(registry);
    assert.deepEqual(registry.list().map((item) => item.name).sort(), REVIEW_NAMES);
    assert.ok(registry.list().every((item) => item.owner === 'dsh-workbench'));
    for (const assetName of REVIEW_NAMES) {
      const value = registry.get(assetName);
      assert.ok(value.startsWith(assetsDir));
      assert.ok(existsSync(value));
    }
    assert.equal(globalThis[EXTRA_SHELL_ASSETS_KEY], undefined, '主插件不写旧 globalThis 注册表');
    dispose();
    assert.equal(registry.size, 0, '卸载后资源注册全部撤销');
    dispose();
    assert.equal(registry.size, 0, '重复调用 disposer 幂等');
  } finally {
    if (original === undefined) delete globalThis[EXTRA_SHELL_ASSETS_KEY];
    else globalThis[EXTRA_SHELL_ASSETS_KEY] = original;
  }
});

test('主插件 apply 实际登记三份批注壳资源，并通过 ctx.effect 卸载', () => {
  const effects = [];
  let providedService = null;
  const ctx = {
    storageDomain: {},
    tools: { register() {} },
    systemPrompt: { context() {} },
    connection: { fetch: { register() { return () => {}; } } },
    effect(fn, label) { effects.push({ fn, label }); return () => {}; },
    provide(key, value) { if (key === 'workbench') providedService = value; },
  };
  applyPlugin(ctx);
  assert.ok(providedService && providedService.assets, 'apply 应提供 workbench.assets 服务');
  assert.deepEqual(providedService.assets.list().map((item) => item.name).sort(), REVIEW_NAMES);
  assert.ok(providedService.assets.list().every((item) => item.owner === pluginName));
  const assetEffect = effects.find((item) => item.label === 'dsh-workbench: same-origin review assets');
  assert.ok(assetEffect, 'apply 应通过 ctx.effect 注册批注壳卸载');
  const dispose = assetEffect.fn();
  assert.equal(typeof dispose, 'function');
  dispose();
  assert.equal(providedService.assets.size, 0, 'effect 卸载后批注壳资源应清空');
});

test('主插件 apply 在 ctx.effect 登记失败时回滚已登记的批注壳资源', () => {
  const originalRegister = WorkbenchAssetRegistry.prototype.register;
  let created = 0;
  let released = 0;
  let registry = null;
  WorkbenchAssetRegistry.prototype.register = function wrappedRegister(...args) {
    const dispose = originalRegister.apply(this, args);
    created += 1;
    registry = this;
    return () => {
      released += 1;
      return dispose();
    };
  };
  try {
    const ctx = {
      storageDomain: {},
      tools: { register() {} },
      systemPrompt: { context() {} },
      connection: { fetch: { register() { return () => {}; } } },
      effect() { throw new Error('effect registration failed'); },
    };
    assert.throws(() => applyPlugin(ctx), /effect registration failed/);
    assert.equal(created, 3, '失败前确实登记了三份批注壳资源');
    assert.equal(released, 3, 'ctx.effect 抛错后应撤销本次已登记的三份资源');
    assert.equal(registry.size, 0, '回滚后注册表不残留本次登记');
  } finally {
    WorkbenchAssetRegistry.prototype.register = originalRegister;
  }
});

test('缺少 workbench.assets 服务时拒绝加载；重名时回滚本插件已登记条目', () => {
  assert.throws(() => registerReviewAssets({}), /workbench\.assets/);
  const registry = new WorkbenchAssetRegistry();
  registry.register('review.css', resolve(assetsDir, 'review.html'), 'other-plugin');
  assert.throws(() => registerReviewAssets(registry), /already registered: review\.css/);
  assert.deepEqual(registry.list(), [{ name: 'review.css', owner: 'other-plugin' }],
    '失败后只保留其它插件的既有登记');
});

test('M2Server 能从服务注册表提供批注壳并保留安全响应头', async () => {
  const registry = new WorkbenchAssetRegistry();
  const dispose = registerReviewAssets(registry);
  let server = null;
  const original = globalThis[EXTRA_SHELL_ASSETS_KEY];
  try {
    delete globalThis[EXTRA_SHELL_ASSETS_KEY];
    server = new M2Server({
      manager: { resolveCap(cap) { return cap === CAP ? { artifactId: ID } : null; } },
      shellAssetsDir,
      assets: registry,
      port: 0,
    });
    await server.listen();
    const port = server.port;
    const base = `/${CAP}/__wb_shell__`;

    const html = await request(port, `${base}/review.html`);
    assert.equal(html.status, 200);
    assert.equal(html.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(html.headers['cache-control'], 'no-store');
    assert.equal(html.headers['x-content-type-options'], 'nosniff');
    assert.match(html.headers['content-security-policy'], /frame-ancestors 'self'.*dsh-app:\s+dsh-app:\/\/app/);
    assert.equal(html.body, readFileSync(join(assetsDir, 'review.html'), 'utf8'));

    const css = await request(port, `${base}/review.css`);
    assert.equal(css.status, 200);
    assert.equal(css.headers['content-type'], 'text/css; charset=utf-8');
    assert.equal(css.body, readFileSync(join(assetsDir, 'review.css'), 'utf8'));

    const js = await request(port, `${base}/review-shell.js`);
    assert.equal(js.status, 200);
    assert.equal(js.headers['content-type'], 'text/javascript; charset=utf-8');
    assert.equal(js.body, readFileSync(join(assetsDir, 'review-shell.js'), 'utf8'));

    const head = await request(port, `${base}/review.html`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    assert.equal(Number(head.headers['content-length']), Buffer.byteLength(html.body));

    assert.equal((await request(port, `${base}/package.json`)).status, 404, '未登记名称不可读取');
    assert.equal((await request(port, `${base}/%2e%2e/package.json`)).status, 403, '点段穿越被拒绝');
    assert.equal((await request(port, `${base}/review.html`, { artifactId: 'wb-ffff' })).status, 421, '错误成果 Host 被拒绝');

    dispose();
    assert.equal((await request(port, `${base}/review.html`)).status, 404, '卸载后资源不再可读');
  } finally {
    if (server) await server.dispose();
    dispose();
    if (original === undefined) delete globalThis[EXTRA_SHELL_ASSETS_KEY];
    else globalThis[EXTRA_SHELL_ASSETS_KEY] = original;
  }
});

test('登记资源（服务注册表）的 realpath 越出所在目录时拒绝读取', async () => {
  const registry = new WorkbenchAssetRegistry();
  const dispose = registerReviewAssets(registry);
  const tmp = mkdtempSync(join(tmpdir(), 'dsh-review-assets-'));
  let server = null;
  try {
    const trustedDir = join(tmp, 'assets');
    const outsideDir = join(tmp, 'outside');
    mkdirSync(trustedDir);
    mkdirSync(outsideDir);
    const secret = join(outsideDir, 'secret.js');
    writeFileSync(secret, 'window.secret = true;');
    const link = join(trustedDir, 'escape.js');
    symlinkSync(secret, link);
    registry.register('escape.js', link, 'test-owner');
    server = new M2Server({
      manager: { resolveCap(cap) { return cap === CAP ? { artifactId: ID } : null; } },
      shellAssetsDir,
      assets: registry,
      port: 0,
    });
    await server.listen();
    const res = await request(server.port, `/${CAP}/__wb_shell__/escape.js`);
    assert.equal(res.status, 403);
    assert.ok(!res.body.includes('window.secret'));
  } finally {
    if (server) await server.dispose();
    dispose();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('主插件登记后 /health 批注资源就绪，卸载后恢复缺件', async () => {
  const registry = new WorkbenchAssetRegistry();
  const dispose = registerReviewAssets(registry);
  const server = new M2Server({
    manager: { resolveCap() { return null; } },
    shellAssetsDir,
    assets: registry,
    port: 0,
  });
  try {
    await server.listen();
    const ready = await (await fetch(`http://127.0.0.1:${server.port}/health`)).json();
    assert.equal(ready.reviewAssets.available, true);
    dispose();
    const missing = await (await fetch(`http://127.0.0.1:${server.port}/health`)).json();
    assert.equal(missing.reviewAssets.available, false);
  } finally {
    await server.dispose();
    dispose();
  }
});
