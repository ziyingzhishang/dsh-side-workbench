/* ==========================================================================
 * 共享案台 M1 · 探针 2 的专用本地服务
 *
 * 只为一件事存在：让「外框」和「成果」落在同一个真实 origin。
 *
 *   DSH 页面标签（dsh-app origin）
 *     └─ iframe: /probe2/<token>/shell.html   ← 外框
 *          └─ iframe: /probe2/<token>/fixture.html ← 成果
 *
 * 外框与成果来自同一个 http://127.0.0.1:<port>，所以外框脚本能直接读内层
 * document、监听内层手势、用 Range.getClientRects() 取文字矩形。所有描边都
 * 画在外框自己的 overlay 里，不往成果里注入脚本或样式。
 *
 * 这是探针 2 的最小服务，不是 M2 的稳定 origin：
 *   - 每次插件加载都用随机端口和一次性 token；
 *   - 只服务探针的六个固定文件，不读用户工作区；
 *   - 真正的工作台服务应接入 @local/html-live-preview 的挂载与文件能力。
 * ========================================================================== */

import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'probe2');
const LOOPBACK = '127.0.0.1';

/**
 * 允许 DSH 桌面端把外框放进右侧栏页面标签。与 @local/html-live-preview 的
 * M0 断言保持一致；不要把 '*' 加进来。
 */
const FRAME_ANCESTORS =
  "frame-ancestors 'self' http://127.0.0.1:* http://localhost:* dsh-app: dsh-app://app dsh-app://shell";

/** 外框自己的策略（紧的）；成果的 CSP 由 fixture.html 自带，不在这里放行。 */
const SHELL_CSP =
  `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; ` +
  `frame-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; ${FRAME_ANCESTORS}`;

/** 只开放探针需要的六个文件；路径不在表里就 404，不接受目录名或任意后缀。 */
const FILES = new Map([
  ['shell.html', { type: 'text/html; charset=utf-8', csp: SHELL_CSP }],
  ['shell.css', { type: 'text/css; charset=utf-8' }],
  ['shell.js', { type: 'text/javascript; charset=utf-8' }],
  ['fixture.html', { type: 'text/html; charset=utf-8', csp: FRAME_ANCESTORS }],
  ['fixture.css', { type: 'text/css; charset=utf-8' }],
  ['fixture.js', { type: 'text/javascript; charset=utf-8' }],
]);

function securityHeaders(extraCsp) {
  return {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cache-control': 'no-store',
    ...(extraCsp ? { 'content-security-policy': extraCsp } : {}),
  };
}

export class Probe2Server {
  constructor() {
    this.server = null;
    this.port = null;
    this.token = randomBytes(16).toString('hex');
    this.starting = null;
  }

  /** 仅返回给 DSH Host 的路由处理结果；不要把 token 写日志。 */
  info() {
    const baseUrl = `http://${LOOPBACK}:${this.port}`;
    const prefix = `${baseUrl}/probe2/${this.token}`;
    return {
      baseUrl,
      shellUrl: `${prefix}/shell.html`,
      fixtureUrl: `${prefix}/fixture.html`,
      port: this.port,
    };
  }

  async open() {
    if (this.server) return this.info();
    if (!this.starting) {
      this.starting = this.#listen().finally(() => { this.starting = null; });
    }
    await this.starting;
    return this.info();
  }

  async #listen() {
    const server = createServer((req, res) => { void this.#handle(req, res); });
    await new Promise((resolve, reject) => {
      const onError = (err) => { server.off('listening', onListening); reject(err); };
      const onListening = () => { server.off('error', onError); resolve(); };
      server.once('error', onError);
      server.once('listening', onListening);
      // 端口 0：每次加载一个可用端口。探针 2 不验证重启后同源稳定。
      server.listen(0, LOOPBACK);
    });
    this.server = server;
    this.port = server.address().port;
  }

  async #handle(req, res) {
    try {
      const method = (req.method || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { ...securityHeaders(), 'content-type': 'text/plain; charset=utf-8' });
        res.end('method not allowed');
        return;
      }

      const url = new URL(req.url || '/', `http://${LOOPBACK}`);
      if (url.pathname === '/favicon.ico') {
        res.writeHead(204, securityHeaders());
        res.end();
        return;
      }

      if (url.pathname === '/health') {
        res.writeHead(200, {
          ...securityHeaders(),
          'content-type': 'application/json; charset=utf-8',
        });
        res.end(JSON.stringify({ ok: true, probe: 2 }));
        return;
      }

      const match = /^\/probe2\/([a-f0-9]{32})\/([a-z0-9.]+)$/.exec(url.pathname);
      if (!match) {
        res.writeHead(404, { ...securityHeaders(), 'content-type': 'text/plain; charset=utf-8' });
        res.end('not found');
        return;
      }
      if (match[1] !== this.token) {
        res.writeHead(403, { ...securityHeaders(), 'content-type': 'text/plain; charset=utf-8' });
        res.end('forbidden');
        return;
      }
      const file = FILES.get(match[2]);
      if (!file) {
        res.writeHead(404, { ...securityHeaders(), 'content-type': 'text/plain; charset=utf-8' });
        res.end('not found');
        return;
      }

      let body;
      try {
        body = await readFile(join(DIR, match[2]));
      } catch {
        res.writeHead(500, { ...securityHeaders(), 'content-type': 'text/plain; charset=utf-8' });
        res.end('probe file missing');
        return;
      }
      res.writeHead(200, {
        ...securityHeaders(file.csp),
        'content-type': file.type,
        'content-length': String(body.byteLength),
      });
      res.end(method === 'HEAD' ? undefined : body);
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { ...securityHeaders(), 'content-type': 'text/plain; charset=utf-8' });
      }
      res.end('probe server error');
    }
  }

  async dispose() {
    const server = this.server;
    this.server = null;
    this.port = null;
    if (!server) return;
    await new Promise((resolve) => {
      server.close(() => resolve());
      // 探针只在本机使用，没有长连接；closeAllConnections 作为卸载保险。
      server.closeAllConnections?.();
    });
  }
}
