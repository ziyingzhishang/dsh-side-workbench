import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { M2Server, EXTRA_SHELL_ASSETS_KEY } from '../../dsh-workbench/lib/m2-server.js';
import { apply, name } from '../index.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const assetsDir = resolve(root, 'review-assets');
const CAP = 'a'.repeat(48);
const ID = 'wb-abcd';

function fakeContext() {
  let dispose = null;
  return {
    ctx: { effect(factory) { dispose = factory(); } },
    dispose() { if (dispose) dispose(); },
  };
}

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

test('Host 插件只登记固定三个同源资源，disposer 精确清理', () => {
  assert.equal(name, 'dsh-review-workbench');
  const original = globalThis[EXTRA_SHELL_ASSETS_KEY];
  const { ctx, dispose } = fakeContext();
  try {
    delete globalThis[EXTRA_SHELL_ASSETS_KEY];
    apply(ctx);
    const registry = globalThis[EXTRA_SHELL_ASSETS_KEY];
    assert.ok(registry instanceof Map);
    assert.deepEqual([...registry.keys()].sort(), ['review-shell.js', 'review.css', 'review.html']);
    for (const value of registry.values()) {
      assert.ok(value.startsWith(assetsDir));
      assert.ok(existsSync(value));
    }
    dispose();
    assert.equal(globalThis[EXTRA_SHELL_ASSETS_KEY], undefined);
  } finally {
    if (original === undefined) delete globalThis[EXTRA_SHELL_ASSETS_KEY];
    else globalThis[EXTRA_SHELL_ASSETS_KEY] = original;
  }
});

test('无 effect 的旧上下文通过 dispose 事件清理登记', () => {
  const original = globalThis[EXTRA_SHELL_ASSETS_KEY];
  let listener = null;
  try {
    delete globalThis[EXTRA_SHELL_ASSETS_KEY];
    apply({ on(event, fn) { if (event === 'dispose') listener = fn; } });
    assert.equal(globalThis[EXTRA_SHELL_ASSETS_KEY].size, 3);
    listener();
    assert.equal(globalThis[EXTRA_SHELL_ASSETS_KEY], undefined);
  } finally {
    if (original === undefined) delete globalThis[EXTRA_SHELL_ASSETS_KEY];
    else globalThis[EXTRA_SHELL_ASSETS_KEY] = original;
  }
});

test('M2Server 能从成果同源 origin 提供已登记的评审壳并保留安全响应头', async () => {
  const original = globalThis[EXTRA_SHELL_ASSETS_KEY];
  const { ctx, dispose } = fakeContext();
  let server = null;
  try {
    delete globalThis[EXTRA_SHELL_ASSETS_KEY];
    apply(ctx);
    server = new M2Server({
      manager: { resolveCap(cap) { return cap === CAP ? { artifactId: ID } : null; } },
      shellAssetsDir: assetsDir,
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

test('登记资源的 realpath 越出所在目录时拒绝读取', async () => {
  const original = globalThis[EXTRA_SHELL_ASSETS_KEY];
  const { ctx, dispose } = fakeContext();
  const tmp = mkdtempSync(join(tmpdir(), 'dsh-review-assets-'));
  let server = null;
  try {
    delete globalThis[EXTRA_SHELL_ASSETS_KEY];
    apply(ctx);
    const trustedDir = join(tmp, 'assets');
    const outsideDir = join(tmp, 'outside');
    mkdirSync(trustedDir);
    mkdirSync(outsideDir);
    const secret = join(outsideDir, 'secret.js');
    writeFileSync(secret, 'window.secret = true;');
    const link = join(trustedDir, 'escape.js');
    symlinkSync(secret, link);
    globalThis[EXTRA_SHELL_ASSETS_KEY].set('escape.js', link);
    server = new M2Server({
      manager: { resolveCap(cap) { return cap === CAP ? { artifactId: ID } : null; } },
      shellAssetsDir: assetsDir,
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
    if (original === undefined) delete globalThis[EXTRA_SHELL_ASSETS_KEY];
    else globalThis[EXTRA_SHELL_ASSETS_KEY] = original;
  }
});
