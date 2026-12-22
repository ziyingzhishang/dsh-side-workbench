// 共享案台 M1 · M1Server：只读成果服务（127.0.0.1，端口 0）。
// 路由：
//   /w/<cap>/shell.html         → shellAssetsDir/shell.html（外框壳，我方文件）
//   /w/<cap>/<rel>              → shellAssetsDir/<rel>（壳自身静态资源）
//   /w/<cap>/artifact/          → 成果入口（<root>/<entryName>）
//   /w/<cap>/artifact/<rel>     → 成果 root 内相对资源
// 安全：仅 GET/HEAD；不列目录；拒 NUL、..、反斜杠、点文件、非白名单扩展名；
//   realpath 后必须仍在对应 root 内（符号链接逃逸拒绝）；请求文件过大拒绝。

import http from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync, statSync, realpathSync } from 'node:fs';
import { resolve, sep, basename, extname } from 'node:path';

const SHELL_EXTS = new Set(['.html', '.css', '.js', '.mjs', '.json', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.avif', '.woff', '.woff2', '.ttf', '.otf']);
const ARTIFACT_EXTS = new Set(['.html', '.htm', '.css', '.js', '.mjs', '.json', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.avif', '.woff', '.woff2', '.ttf', '.otf', '.mp4', '.webm', '.mp3', '.wav']);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

/**
 * 壳 CSP：按实际内联 <script>/<style> 块计算 sha256（内容哈希白名单），
 * 避免 'unsafe-inline' 又不会被 script-src 'self' 阻断内联壳脚本。
 * 外链资源由 'self' 覆盖；favicon 用 data:，需 img-src data:。
 */
function inlineHashes(html) {
  const scripts = [];
  const styles = [];
  const tagRe = /<(script|style)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    const kind = m[1].toLowerCase();
    const attrs = m[2];
    const content = m[3];
    if (kind === 'script' && /\bsrc\s*=/.test(attrs)) continue; // 外链脚本由 'self' 覆盖
    if (content.trim().length === 0) continue;
    // CSP hash 源必须带单引号：'sha256-<base64>'（无 '=' 填充）。
    const hash = "'sha256-" + createHash('sha256').update(content).digest('base64').replace(/=+$/, '') + "'";
    if (kind === 'script') scripts.push(hash);
    else styles.push(hash);
  }
  return { scripts, styles };
}

function shellCsp(html) {
  const { scripts, styles } = inlineHashes(html);
  const scriptSrc = "'self'" + (scripts.length ? ' ' + scripts.join(' ') : '');
  const styleSrc = "'self'" + (styles.length ? ' ' + styles.join(' ') : '');
  return `default-src 'self'; script-src ${scriptSrc}; style-src ${styleSrc}; img-src 'self' data:; frame-src 'self'; frame-ancestors http://127.0.0.1:* http://localhost:*;`;
}

const ARTIFACT_CSP = "frame-ancestors 'self' http://127.0.0.1:* http://localhost:*";

export class M1Server {
  constructor({ manager, shellAssetsDir, maxBytes = 8 * 1024 * 1024 }) {
    this._manager = manager;
    this._shellRoot = resolve(shellAssetsDir);
    this._maxBytes = maxBytes;
    this.server = null;
    this.port = 0;
  }

  async listen() {
    this.server = http.createServer((req, res) => this._handle(req, res));
    await new Promise((done, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => done());
    });
    this.port = this.server.address().port;
    return this.port;
  }

  baseUrl() { return `http://127.0.0.1:${this.port}`; }

  async dispose() {
    if (!this.server) return;
    await new Promise((done) => this.server.close(() => done()));
    this.server = null;
  }

  _send(res, status, body, contentType, extra = {}, headOnly = false) {
    const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', ...extra };
    if (contentType) headers['content-type'] = contentType;
    res.writeHead(status, headers);
    res.end(headOnly ? undefined : body);
  }

  _decodeSegments(segs) {
    const out = [];
    for (const s of segs) {
      let d;
      try { d = decodeURIComponent(s); } catch { throw new Error('bad-encoding'); }
      if (d.includes('\u0000')) throw new Error('nul');
      if (d.includes('\\')) throw new Error('backslash');
      if (d === '..' || d === '.') throw new Error('traversal');
      if (d.startsWith('.')) throw new Error('dotfile');
      if (d.includes('/')) throw new Error('encoded-slash');
      out.push(d);
    }
    return out.join('/');
  }

  _serveFile(res, targetAbs, root, allowedExts, kind, headOnly) {
    let realRoot, realTarget;
    try {
      realRoot = realpathSync(root);
      realTarget = realpathSync(targetAbs);
    } catch {
      return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly);
    }
    if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) {
      return this._send(res, 403, 'Forbidden', 'text/plain; charset=utf-8', {}, headOnly); // 符号链接逃逸
    }
    if (basename(realTarget).startsWith('.')) {
      return this._send(res, 403, 'Forbidden', 'text/plain; charset=utf-8', {}, headOnly); // 点文件
    }
    const ext = extname(realTarget).toLowerCase();
    if (!allowedExts.has(ext)) {
      return this._send(res, 403, 'Forbidden', 'text/plain; charset=utf-8', {}, headOnly); // 非白名单扩展名
    }
    let st;
    try { st = statSync(realTarget); } catch { return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly); }
    if (!st.isFile()) return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly); // 目录不列
    if (st.size > this._maxBytes) return this._send(res, 413, 'Too Large', 'text/plain; charset=utf-8', {}, headOnly);

    const body = readFileSync(realTarget);
    const contentType = MIME[ext] || 'application/octet-stream';
    const extra = {};
    if (contentType.startsWith('text/html')) {
      extra['content-security-policy'] = kind === 'shell' ? shellCsp(body.toString('utf8')) : ARTIFACT_CSP;
    }
    this._send(res, 200, body, contentType, extra, headOnly);
  }

  _handle(req, res) {
    const method = (req.method || 'GET').toUpperCase();
    const headOnly = method === 'HEAD';
    if (method !== 'GET' && method !== 'HEAD') {
      return this._send(res, 405, 'Method Not Allowed', 'text/plain; charset=utf-8', { allow: 'GET, HEAD' }, headOnly);
    }
    const rawPath = (req.url || '').split('?')[0];
    const segs = rawPath.split('/').filter((s) => s.length > 0);
    if (segs.length < 3 || segs[0] !== 'w') return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly);

    let cap;
    try { cap = decodeURIComponent(segs[1]); } catch { return this._send(res, 400, 'Bad Request', 'text/plain; charset=utf-8', {}, headOnly); }
    const info = this._manager.resolveCap(cap);
    if (!info) return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly);

    const rest = segs.slice(2);
    if (rest.length === 0) return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly);

    if (rest[0] === 'artifact') {
      let artRel;
      try { artRel = this._decodeSegments(rest.slice(1)); } catch { return this._send(res, 403, 'Forbidden', 'text/plain; charset=utf-8', {}, headOnly); }
      const target = artRel === '' ? resolve(info.root, info.entryName) : resolve(info.root, artRel);
      return this._serveFile(res, target, info.root, ARTIFACT_EXTS, 'artifact', headOnly);
    }
    let rel;
    try { rel = this._decodeSegments(rest); } catch { return this._send(res, 403, 'Forbidden', 'text/plain; charset=utf-8', {}, headOnly); }
    const target = resolve(this._shellRoot, rel);
    return this._serveFile(res, target, this._shellRoot, SHELL_EXTS, 'shell', headOnly);
  }
}
