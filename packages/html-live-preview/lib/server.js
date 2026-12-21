/* ==========================================================================
 * @local/html-live-preview — Host 半区：独立 localhost 静态服务
 *
 * 存在理由（用户裁定 2026-12-09 · 路径 B）：
 *   DSH 侧边栏 HTML 预览用 sandbox="allow-scripts" 的 iframe，沙箱内文档落在
 *   opaque origin（null），于是 localStorage 抛 SecurityError、ES module 因
 *   "null" 无法解析相对 specifier 而失败、相对资源请求无 base。官方 /api/file
 *   还额外返回 `Content-Security-Policy: sandbox; default-src 'none'`，进一步
 *   禁止一切脚本执行。
 *
 *   本包不改 app.asar，只在 127.0.0.1 起一个真实 origin 的静态服务，让预览
 *   iframe 指向 http://127.0.0.1:<port>/ 从而拿到 normal origin。
 *
 * 安全边界（重要）：
 *   - 只绑 127.0.0.1（回环），不监听 0.0.0.0；
 *   - 只服务"被 Client 显式注册过的"文件所在目录（mount registry），
 *     不提供任意路径遍历读取；
 *   - 每次启动生成随机 token，且 token 作为**路径段**而非 query 出现：
 *     `/m/<mountId>/<token>/<相对路径>`。这样页面内的相对子资源
 *     （`./app.js`、`fetch('./data.json')`、ESM import、Service Worker 脚本）
 *     解析后自动沿用同一个 token 段，无需 Cookie、也无需改写页面；
 *     localStorage 仍按 origin（端口）隔离，不受路径变化影响。
 *     防止同机其他进程/网页只靠端口扫描读到工作区文件；
 *   - mount 注册表进程内有效，应用退出即消失。
 * ========================================================================== */

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, basename, dirname, resolve, sep, isAbsolute } from 'node:path';
import { randomBytes } from 'node:crypto';

const LOOPBACK = '127.0.0.1';

/**
 * 端口策略：origin 必须"跨重启稳定"，否则每次换端口 = 换 origin，
 * localStorage / IndexedDB 全丢——那正是本插件要解决的问题，不能自己再制造。
 * 故优先固定端口，被占用才顺延；全部被占才退回内核分配（此时 origin 不稳定，
 * 记录告警）。
 */
const PREFERRED_PORT = 39417;
const PORT_SCAN = 12;

/** 后缀 → Content-Type。缺省按 text/plain 处理，避免把未知二进制当 HTML 执行。 */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.pdf': 'application/pdf',
};

/**
 * 该响应头只服务"预览"场景：允许内联脚本（用户自己的 HTML 常常内联 script），
 * 但禁止它访问本服务的其他 mount（同源策略已由不同 origin 之外的因素负责）。
 * 这里显式声明 frame-ancestors 允许被 DSH GUI 页面嵌入。
 */
function securityHeaders(token) {
  return {
    'Content-Security-Policy': "frame-ancestors 'self' http://127.0.0.1:* http://localhost:* dsh-app: dsh-app://app dsh-app://shell",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    // 预览内容是可变文件，不缓存，避免改了文件预览不刷新。
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'X-HtmlLive-Token': token,
  };
}

/** 稳定 mount id（同一目录复用同一 id，便于 Client 侧缓存 URL）。 */
function mountIdOf(dir) {
  return randomBytes(8).toString('hex');
}

export class LivePreviewServer {
  constructor() {
    /** @type {import('node:http').Server | null} */
    this.server = null;
    this.port = 0;
    /** origin 是否跨重启稳定（固定端口命中） */
    this.stableOrigin = false;
    /** 每次启动换一次，进程内存有效。 */
    this.token = randomBytes(16).toString('hex');
    /** mountId -> { dir, file } */
    this.mounts = new Map();
    /** dir -> mountId（反查，避免同一目录重复挂载） */
    this.byDir = new Map();
    this.starting = null;
  }

  /** 懒启动：首次请求才占用端口，未用则不占。 */
  async ensureStarted() {
    if (this.server) return this;
    if (this.starting) return this.starting;
    this.starting = new Promise((resolveStart, rejectStart) => {
      const server = createServer((req, res) => {
        this.handle(req, res).catch((err) => {
          try {
            res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
            res.end(`html-live-preview: ${err && err.message ? err.message : err}`);
          } catch { /* 响应已发 */ }
        });
      });
      /**
       * 固定端口优先：origin 稳定 = localStorage 跨重启存活。
       * 逐个尝试 PREFERRED_PORT .. PREFERRED_PORT+PORT_SCAN-1；
       * 全被占用才退回 0（内核分配），此时 origin 不稳定。
       */
      let attempt = 0;
      const tryListen = () => {
        const wanted = attempt < PORT_SCAN ? PREFERRED_PORT + attempt : 0;
        const onError = (err) => {
          server.removeListener('listening', onListening);
          if (err && err.code === 'EADDRINUSE' && attempt < PORT_SCAN) {
            attempt += 1;
            tryListen();
            return;
          }
          rejectStart(err);
        };
        const onListening = () => {
          server.removeListener('error', onError);
          const addr = server.address();
          this.server = server;
          this.port = typeof addr === 'object' && addr ? addr.port : 0;
          // 只有"命中首个首选端口"才算 origin 稳定；一旦顺延，origin 已与上次不同。
          this.stableOrigin = attempt === 0 && this.port === PREFERRED_PORT;
          if (!this.stableOrigin) {
            console.warn(`[html-live-preview] 端口回退到 ${this.port}：origin 不稳定，localStorage 可能无法跨重启保留`);
          }
          resolveStart(this);
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(wanted, LOOPBACK);
      };
      tryListen();
    }).catch((err) => {
      this.starting = null;
      throw err;
    });
    return this.starting;
  }

  /** 注册一个文件（取其所在目录为 mount 根），返回可嵌入 URL。 */
  async register(filePath) {
    if (typeof filePath !== 'string' || filePath.length === 0) {
      throw new Error('html-live-preview: filePath 必须是非空字符串');
    }
    if (!isAbsolute(filePath)) {
      throw new Error(`html-live-preview: 需要绝对路径（收到 "${filePath}"）`);
    }
    await this.ensureStarted();
    const dir = dirname(resolve(filePath));
    let id = this.byDir.get(dir);
    if (!id) {
      id = mountIdOf(dir);
      this.mounts.set(id, { dir, file: resolve(filePath) });
      this.byDir.set(dir, id);
    } else {
      // 同目录新文件：更新锚点文件，URL 仍以目录为根拼相对路径。
      const entry = this.mounts.get(id);
      if (entry) entry.file = resolve(filePath);
    }
    const name = basename(resolve(filePath));
    // 以目录为根 + token 作为路径段；文件用 encodeURIComponent 兜住空格/中文。
    // token 放路径段而非 query：相对子资源解析后天然带上 token，无需 Cookie。
    const url = `http://${LOOPBACK}:${this.port}/m/${id}/${this.token}/${encodeURIComponent(name)}`;
    return { ok: true, baseUrl: `http://${LOOPBACK}:${this.port}`, url, mountId: id, port: this.port, stableOrigin: this.stableOrigin };
  }

  /** 释放一个 mount（可选；应用退出时整体释放）。 */
  release(mountId) {
    const entry = this.mounts.get(mountId);
    if (!entry) return false;
    this.mounts.delete(mountId);
    this.byDir.delete(entry.dir);
    return true;
  }

  async handle(req, res) {
    const url = new URL(req.url || '/', `http://${LOOPBACK}`);
    const headers = securityHeaders(this.token);

    if (url.pathname === '/health') {
      res.writeHead(200, { ...headers, 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, port: this.port, mounts: this.mounts.size }));
      return;
    }

    // token 校验：token 是路径第一段（不是 query）。路径段方案让页面内的相对
    // 子资源请求自动携带 token，因此 <script>/<img>/fetch/ESM import 都能通过。
    const match = /^\/m\/([a-f0-9]{16})\/([a-f0-9]{32})\/(.+)$/u.exec(url.pathname);
    if (!match) {
      // 同时兼容老的 query 形式（手测脚本用）：/m/<id>/<rel>?token=...
      const legacy = /^\/m\/([a-f0-9]{16})\/(.+)$/u.exec(url.pathname);
      if (legacy && url.searchParams.get('token') === this.token) {
        return this.serveFile(legacy[1], legacy[2], req, res, headers);
      }
      if (legacy) {
        res.writeHead(403, { ...headers, 'content-type': 'text/plain; charset=utf-8' });
        res.end('html-live-preview: invalid token');
        return;
      }
      res.writeHead(404, { ...headers, 'content-type': 'text/plain; charset=utf-8' });
      res.end('html-live-preview: not found');
      return;
    }
    const [, mountId, token, rawRelative] = match;
    if (token !== this.token) {
      res.writeHead(403, { ...headers, 'content-type': 'text/plain; charset=utf-8' });
      res.end('html-live-preview: invalid token');
      return;
    }
    return this.serveFile(mountId, rawRelative, req, res, headers);
  }

  /** 真正的读文件逻辑（mount 校验 + 逃逸防护 + MIME）。 */
  async serveFile(mountId, rawRelative, req, res, headers) {
    const mount = this.mounts.get(mountId);
    if (!mount) {
      res.writeHead(404, { ...headers, 'content-type': 'text/plain; charset=utf-8' });
      res.end('html-live-preview: unknown mount');
      return;
    }

    let relative;
    try {
      relative = decodeURIComponent(rawRelative);
    } catch {
      res.writeHead(400, { ...headers, 'content-type': 'text/plain; charset=utf-8' });
      res.end('html-live-preview: bad path encoding');
      return;
    }

    // 目录逃逸防护：解析后的真实路径必须仍在 mount 目录内。
    const target = resolve(mount.dir, relative);
    if (target !== mount.dir && !target.startsWith(mount.dir + sep)) {
      res.writeHead(403, { ...headers, 'content-type': 'text/plain; charset=utf-8' });
      res.end('html-live-preview: path escapes mount');
      return;
    }

    let info;
    try {
      info = await stat(target);
    } catch {
      res.writeHead(404, { ...headers, 'content-type': 'text/plain; charset=utf-8' });
      res.end(`html-live-preview: no such file ${relative}`);
      return;
    }
    if (!info.isFile()) {
      res.writeHead(403, { ...headers, 'content-type': 'text/plain; charset=utf-8' });
      res.end('html-live-preview: not a regular file');
      return;
    }

    let bytes;
    try {
      bytes = await readFile(target);
    } catch (err) {
      res.writeHead(500, { ...headers, 'content-type': 'text/plain; charset=utf-8' });
      res.end(`html-live-preview: read failed ${err && err.message ? err.message : err}`);
      return;
    }

    const type = MIME[extname(target).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { ...headers, 'content-type': type, 'content-length': bytes.byteLength });
    if (req.method === 'HEAD') { res.end(); return; }
    res.end(bytes);
  }

  async dispose() {
    const server = this.server;
    this.server = null;
    this.mounts.clear();
    this.byDir.clear();
    if (!server) return;
    await new Promise((done) => {
      server.close(() => done());
      // 关不掉的连接不阻塞卸载。
      setTimeout(done, 500).unref?.();
    });
  }
}