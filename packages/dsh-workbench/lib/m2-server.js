// 共享案台 M2a · 稳定 origin 的只读成果服务。
// 固定 loopback 端口；每个成果是独立子域 http://<workbench-id>.localhost:<port>，
// capability 只在 URL 路径里（/<cap>/...），不进查询串、不落盘。仅 GET/HEAD。
//   /<cap>/__wb_shell__/shell.html → 受信外框壳（我方文件）
//   /<cap>/__wb_shell__/<name>    → 内置壳资源，或同进程插件通过 extraShellAssets 注册的受信资源
//   /<cap>/<rel>                  → 当前成果入口与 root 内相对资源

import http from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync, statSync, realpathSync } from 'node:fs';
import { resolve, sep, basename, extname, dirname } from 'node:path';

// 壳只允许这三个固定资源；不把产物目录当静态站点，也不读取调用方给的任意路径。
const SHELL_ASSETS = new Set(['shell.html', 'm3-shell.js', 'm3-shell.css', 'm4-history.css']);
const SHELL_EXTS = new Set(['.html', '.css', '.js']);
// 可选插件（如 @local/dsh-review-workbench）需要与成果同源的外框页面，才能读取
// 内层成果 DOM。插件在 apply 时把“固定文件名 → 包内资源绝对路径”登记到这个
// 进程级注册表；本服务仍只接受安全文件名、白名单扩展名，并在每次请求时对
// 目标文件与所在目录重新做 realpath 边界校验，不暴露任意文件读取。
export const EXTRA_SHELL_ASSETS_KEY = Symbol.for('dsh-workbench.extraShellAssets.v1');
function extraShellAssetPath(name) {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(name)) return null;
  const registry = globalThis[EXTRA_SHELL_ASSETS_KEY];
  if (!registry || typeof registry.get !== 'function') return null;
  const value = registry.get(name);
  return typeof value === 'string' && value ? value : null;
}
const ARTIFACT_EXTS = new Set(['.html', '.htm', '.css', '.js', '.mjs', '.json', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.avif', '.woff', '.woff2', '.ttf', '.otf', '.mp4', '.webm', '.mp3', '.wav']);
const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.ico': 'image/x-icon', '.avif': 'image/avif', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.otf': 'font/otf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
};
// DSH 桌面版的顶层文档是 dsh-app://app，不是回环 HTTP。外壳 iframe 必须允许
// 这个自定义 scheme，否则 Electron 会在加载前按 frame-ancestors 拒绝整个外壳。
// 内层成果 iframe 也有同样要求：frame-ancestors 会检查整条祖先链（壳 → 桌面），
// 所以外壳与成果 HTML 必须使用同一份白名单。
// 与 Probe2 已真机验证过的列表一致；不要放宽为 *。
const FRAME_ANCESTORS =
  "'self' http://127.0.0.1:* http://localhost:* dsh-app: dsh-app://app dsh-app://shell";
const ARTIFACT_CSP = `frame-ancestors ${FRAME_ANCESTORS}`;
// 历史快照是只读的文本/图形：禁止脚本、表单、连接、子框架；样式与图片仍可加载本机依赖。
const HISTORY_CSP = `default-src 'self' data: blob: https: http:; script-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-src 'none'; connect-src 'none'; worker-src 'none'; style-src 'self' 'unsafe-inline' data: https: http:; img-src 'self' data: blob: https: http:; font-src 'self' data: https: http:; media-src 'self' data: blob: https: http:; frame-ancestors ${FRAME_ANCESTORS};`;
const MAX_BYTES = 8 * 1024 * 1024;
const CAP_RE = /^[0-9a-f]{48}$/;
const WORKBENCH_ID_RE = /^wb-[0-9a-f]{4,32}$/;
const REVISION_RE = /^rv-[0-9a-f]{8,64}$/;

function inlineHashes(html) {
  const scripts = [];
  const styles = [];
  const tagRe = /<(script|style)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    const kind = m[1].toLowerCase();
    const attrs = m[2];
    const content = m[3];
    if (kind === 'script' && /\bsrc\s*=/.test(attrs)) continue;
    if (content.trim().length === 0) continue;
    const hash = "'sha256-" + createHash('sha256').update(content).digest('base64').replace(/=+$/, '') + "'";
    if (kind === 'script') scripts.push(hash); else styles.push(hash);
  }
  return { scripts, styles };
}

function shellCsp(html) {
  const { scripts, styles } = inlineHashes(html);
  return `default-src 'self'; script-src 'self'${scripts.length ? ' ' + scripts.join(' ') : ''}; style-src 'self'${styles.length ? ' ' + styles.join(' ') : ''}; img-src 'self' data:; frame-src 'self'; frame-ancestors ${FRAME_ANCESTORS};`;
}

export class M2Server {
  constructor({ manager, shellAssetsDir, port = 45831, host = '127.0.0.1' }) {
    if (!manager) throw new Error('manager required');
    this._manager = manager;
    this._shellRoot = shellAssetsDir;
    this.port = port;
    this._host = host;
    this.server = null;
    this._listening = false;
  }

  baseUrl() { return `http://127.0.0.1:${this.port}`; }

  listen() {
    if (this._listening) return Promise.resolve({ port: this.port });
    return new Promise((resolvePromise, reject) => {
      const server = http.createServer((req, res) => { this._handle(req, res).catch(() => this._send(res, 500, 'Internal Error', 'text/plain; charset=utf-8', {})); });
      const onError = (err) => {
        this.server = null; this._listening = false;
        const e = new Error(err && err.code === 'EADDRINUSE' ? `固定端口 ${this.port} 已被占用` : (err && err.message) || '成果服务启动失败');
        e.code = err && err.code ? err.code : 'LISTEN_FAILED';
        reject(e);
      };
      server.once('error', onError);
      server.listen(this.port, this._host, () => {
        server.removeListener('error', onError);
        server.on('error', () => { /* 运行期错误通过请求失败呈现；状态页可重试 */ });
        const addr = server.address();
        if (addr && typeof addr === 'object') this.port = addr.port;
        this.server = server; this._listening = true;
        resolvePromise({ port: this.port });
      });
    });
  }

  async dispose() {
    if (!this.server) return;
    const server = this.server;
    this.server = null; this._listening = false;
    await new Promise((done) => { server.close(() => done()); server.closeAllConnections?.(); });
  }

  _send(res, status, body, contentType, extra = {}, headOnly = false) {
    if (res.headersSent) { try { res.end(); } catch { /* 忽略 */ } return; }
    const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', ...extra };
    if (contentType) headers['content-type'] = contentType;
    if (body != null) headers['content-length'] = Buffer.byteLength(body);
    res.writeHead(status, headers);
    res.end(headOnly ? undefined : body);
  }

  _hostAllowed(hostHeader) {
    const h = String(hostHeader || '').toLowerCase();
    return h === `127.0.0.1:${this.port}` || h === `localhost:${this.port}`;
  }

  _parseHost(hostHeader) {
    const h = String(hostHeader || '').toLowerCase();
    const suffix = `.localhost:${this.port}`;
    if (!h.endsWith(suffix)) return null;
    const id = h.slice(0, -suffix.length);
    return WORKBENCH_ID_RE.test(id) ? id : null;
  }

  _decodeSegments(segs) {
    const out = [];
    for (const s of segs) {
      if (s === '') throw new Error('empty-segment');
      let d;
      try { d = decodeURIComponent(s); } catch { throw new Error('bad-encoding'); }
      if (d.includes('\u0000')) throw new Error('nul');
      if (d.includes('\\')) throw new Error('backslash');
      if (d === '..' || d === '.') throw new Error('traversal');
      if (d.startsWith('.')) throw new Error('dotfile');
      if (d.includes('/')) throw new Error('encoded-slash');
      if (/[\u0000-\u001f\u007f]/.test(d)) throw new Error('control');
      out.push(d);
    }
    return out;
  }

  _serveFile(res, targetAbs, root, allowedExts, kind, headOnly) {
    let realRoot, realTarget;
    try { realRoot = realpathSync(root); realTarget = realpathSync(targetAbs); }
    catch { return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly); }
    if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) {
      return this._send(res, 403, 'Forbidden', 'text/plain; charset=utf-8', {}, headOnly);
    }
    if (basename(realTarget).startsWith('.')) return this._send(res, 403, 'Forbidden', 'text/plain; charset=utf-8', {}, headOnly);
    const ext = extname(realTarget).toLowerCase();
    if (!allowedExts.has(ext)) return this._send(res, 403, 'Forbidden', 'text/plain; charset=utf-8', {}, headOnly);
    let st;
    try { st = statSync(realTarget); } catch { return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly); }
    if (!st.isFile()) return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly);
    if (st.size > MAX_BYTES) return this._send(res, 413, 'Too Large', 'text/plain; charset=utf-8', {}, headOnly);
    let body;
    try { body = readFileSync(realTarget); } catch { return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly); }
    const contentType = MIME[ext] || 'application/octet-stream';
    const extra = {};
    if (kind === 'shell') extra['content-security-policy'] = shellCsp(body.toString('utf8'));
    else if (contentType.startsWith('text/html')) {
      extra['content-security-policy'] = ARTIFACT_CSP;
      extra['cross-origin-resource-policy'] = 'same-origin';
    }
    return this._send(res, 200, body, contentType, extra, headOnly);
  }

  async _handle(req, res) {
    const method = String(req.method || 'GET').toUpperCase();
    const headOnly = method === 'HEAD';
    if (method !== 'GET' && method !== 'HEAD') {
      return this._send(res, 405, 'Method Not Allowed', 'text/plain; charset=utf-8', { allow: 'GET, HEAD' }, headOnly);
    }
    const hostHeader = req.headers.host;
    const rawUrl = req.url || '';
    if (!rawUrl.startsWith('/')) return this._send(res, 400, 'Bad Request', 'text/plain; charset=utf-8', {}, headOnly);
    const q = rawUrl.indexOf('?');
    const pathPart = q === -1 ? rawUrl : rawUrl.slice(0, q);

    if (pathPart === '/health') {
      if (!this._hostAllowed(hostHeader)) return this._send(res, 421, 'Misdirected Request', 'text/plain; charset=utf-8', {}, headOnly);
      return this._send(res, 200, JSON.stringify({ ok: true, port: this.port }), 'application/json; charset=utf-8', {}, headOnly);
    }

    const hostId = this._parseHost(hostHeader);
    if (!hostId) return this._send(res, 421, 'Misdirected Request', 'text/plain; charset=utf-8', {}, headOnly);

    const rawSegs = pathPart.split('/').slice(1);
    const trailingSlash = rawSegs.length > 0 && rawSegs[rawSegs.length - 1] === '';
    const effectiveRaw = trailingSlash ? rawSegs.slice(0, -1) : rawSegs;
    let segs;
    try { segs = this._decodeSegments(effectiveRaw); } catch { return this._send(res, 403, 'Forbidden', 'text/plain; charset=utf-8', {}, headOnly); }
    if (segs.length === 0) return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly);
    const cap = segs[0];
    if (!CAP_RE.test(cap)) return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly);
    const info = this._manager.resolveCap(cap);
    if (!info) return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly);
    if (info.artifactId !== hostId) return this._send(res, 421, 'Misdirected Request', 'text/plain; charset=utf-8', {}, headOnly);

    const rest = segs.slice(1);

    if (rest[0] === '__wb_shell__') {
      if (rest.length !== 2) return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly);
      if (!SHELL_ASSETS.has(rest[1])) {
        const extraPath = extraShellAssetPath(rest[1]);
        if (!extraPath) return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly);
        const absPath = resolve(extraPath);
        return this._serveFile(res, absPath, dirname(absPath), SHELL_EXTS, 'shell', headOnly);
      }
      return this._serveFile(res, resolve(this._shellRoot, rest[1]), this._shellRoot, SHELL_EXTS, 'shell', headOnly);
    }

    // M4a：只读历史。只有仍在本机历史记录里的完整修订才可读；不接触成果源代码目录。
    if (rest[0] === '__wb_history__') {
      if (rest[1] === 'diff') {
        if (rest.length !== 2) return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly);
        let params;
        try { params = new URLSearchParams(q === -1 ? '' : rawUrl.slice(q + 1)); } catch { return this._send(res, 400, 'Bad Request', 'text/plain; charset=utf-8', {}, headOnly); }
        const from = params.get('from') || '';
        const to = params.get('to') || '';
        if (!REVISION_RE.test(from) || !REVISION_RE.test(to)) {
          return this._send(res, 400, JSON.stringify({ ok: false, error: { code: 'INVALID_ARGUMENT', message: '修订参数不正确' } }), 'application/json; charset=utf-8', {}, headOnly);
        }
        const result = this._manager.historyDiff(hostId, from, to);
        if (!result.ok) return this._send(res, 404, JSON.stringify(result), 'application/json; charset=utf-8', {}, headOnly);
        return this._send(res, 200, JSON.stringify(result), 'application/json; charset=utf-8', {}, headOnly);
      }
      if (rest[1] === 'snapshot' && rest.length >= 3) {
        const revision = rest[2];
        if (!REVISION_RE.test(revision)) return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly);
        let rel = rest.slice(3).join('/');
        if (trailingSlash) rel = '';
        const ext = extname(rel || info.entryName).toLowerCase();
        if (!ARTIFACT_EXTS.has(ext)) return this._send(res, 403, 'Forbidden', 'text/plain; charset=utf-8', {}, headOnly);
        const hit = this._manager.historySnapshotFile(hostId, revision, rel || undefined);
        if (!hit) return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly);
        const contentType = MIME[ext] || 'application/octet-stream';
        const extra = { 'content-security-policy': HISTORY_CSP, 'cross-origin-resource-policy': 'same-origin' };
        return this._send(res, 200, hit.buffer, contentType, extra, headOnly);
      }
      return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly);
    }

    // 每次请求都重新做 realpath 边界校验，不信任登记时的旧路径。
    let cwdReal, rootReal, artifactReal;
    try {
      cwdReal = realpathSync(info.cwd);
      rootReal = realpathSync(info.root);
      artifactReal = realpathSync(info.path);
    } catch { return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly); }
    if (rootReal !== cwdReal && !rootReal.startsWith(cwdReal + sep)) return this._send(res, 403, 'Forbidden', 'text/plain; charset=utf-8', {}, headOnly);
    if (artifactReal !== info.path) return this._send(res, 403, 'Forbidden', 'text/plain; charset=utf-8', {}, headOnly);
    const safeRoot = info.root;
    if (rootReal !== safeRoot) return this._send(res, 403, 'Forbidden', 'text/plain; charset=utf-8', {}, headOnly);

    let relSegs = rest;
    if (relSegs[0] === '__wb_shell__') return this._send(res, 403, 'Forbidden', 'text/plain; charset=utf-8', {}, headOnly);
    let rel = relSegs.join('/');
    if (rel === '') rel = info.entryName;
    else if (trailingSlash) rel += '/index.html';
    if (rel === info.entryName) {
      // 入口必须仍是登记时的真实文件。
      let entryReal;
      try { entryReal = realpathSync(resolve(safeRoot, rel)); } catch { return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly); }
      if (entryReal !== info.path) return this._send(res, 403, 'Forbidden', 'text/plain; charset=utf-8', {}, headOnly);
    }
    const targetAbs = resolve(safeRoot, rel);
    if (targetAbs !== safeRoot && !targetAbs.startsWith(safeRoot + sep)) return this._send(res, 403, 'Forbidden', 'text/plain; charset=utf-8', {}, headOnly);
    return this._serveFile(res, targetAbs, safeRoot, ARTIFACT_EXTS, 'artifact', headOnly);
  }
}
