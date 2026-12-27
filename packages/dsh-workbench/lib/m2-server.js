// 共享案台 M2a · 稳定 origin 的只读成果服务。
// 固定 loopback 端口；每个成果有两个独立子域（同一端口、不同 hostname，浏览器视为不同 origin）：
//   壳   origin = http://<workbench-id>.localhost:<port>
//   产物 origin = http://a-<workbench-id>.localhost:<port>
// capability 只在 URL 路径里（/<cap>/...），不进查询串、不落盘。仅 GET/HEAD。
//
// 三域隔离（R1-1 / ADR-001）：
//   /<cap>/__wb_shell__/shell.html → 受信外框壳（我方文件），仅壳 host 可达
//   /<cap>/__wb_shell__/<name>    → 内置壳资源或同进程插件注册的受信资源，仅壳 host 可达
//   /<cap>/__wb_history__/...     → 只读历史快照，仅壳 host 可达
//   /<cap>/__wb_bridge__/wb-bridge.js → 产物侧受限桥，仅产物 host 可达
//   /<cap>/<rel>                  → 产物入口与 root 内相对资源，仅产物 host 可达
// 壳 host 禁止产物内容；产物 host 禁止壳资产与历史；host 与 info.artifactId 不匹配返回 421。

import http from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync, statSync, realpathSync } from 'node:fs';
import { resolve, sep, basename, extname, dirname } from 'node:path';

// 壳只允许这些固定资源；不把产物目录当静态站点，也不读取调用方给的任意路径。
const SHELL_ASSETS = new Set(['shell.html', 'm3-shell.js', 'm3-shell.css', 'm4-history.css']);
const SHELL_EXTS = new Set(['.html', '.css', '.js']);
// 可选插件（如 @local/dsh-review-workbench）需要与成果同源的外框页面，才能读取
// 内层成果 DOM。插件在 apply 时把“固定文件名 → 包内资源绝对路径”登记到这个
// 进程级注册表；本服务仍只接受安全文件名、白名单扩展名，并在每次请求时对
// 目标文件与所在目录重新做 realpath 边界校验，不暴露任意文件读取。
// 注（R1-1）：跨源后 review shell 与产物不再同源，但它仍是受信壳资产、仍走壳 host。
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
// 产物 iframe 的 frame-ancestors 会检查整条祖先链（产物 → 壳 → 桌面），所以产物 HTML
// 除了允许壳 origin，还必须保留同一份宿主白名单。与 Probe2 已真机验证过的列表一致；不要放宽为 *。
const FRAME_ANCESTORS =
  "'self' http://127.0.0.1:* http://localhost:* dsh-app: dsh-app://app dsh-app://shell";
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

// 壳 CSP：frame-src 精确含产物 origin（嵌入产物 iframe）与 'self'（历史快照 iframe 仍在壳 origin）。
function shellCsp(html, artifactOrigin) {
  const { scripts, styles } = inlineHashes(html);
  const frameSrc = artifactOrigin ? `frame-src 'self' ${artifactOrigin}; ` : `frame-src 'self'; `;
  return `default-src 'self'; script-src 'self'${scripts.length ? ' ' + scripts.join(' ') : ''}; style-src 'self'${styles.length ? ' ' + styles.join(' ') : ''}; img-src 'self' data:; ${frameSrc}frame-ancestors ${FRAME_ANCESTORS}; base-uri 'none'; form-action 'none'; object-src 'none';`;
}

// 产物 CSP：允许壳 origin 与受信任 Host 来源作为祖先（frame-ancestors 检查整条链），
// 加 base-uri/object-src 收紧；不限制产物自身脚本（保持现有 HTML 运行）。
function artifactCsp(shellOrigin) {
  return `frame-ancestors ${shellOrigin} ${FRAME_ANCESTORS}; base-uri 'none'; object-src 'none';`;
}

// 产物 HTML 内存注入桥：不改磁盘；src 用 cap 根绝对路径，避免 entry 位于子目录时相对路径失效。
function injectBridge(html, cap, shellOrigin) {
  const body = Buffer.isBuffer(html) ? html.toString('utf8') : String(html);
  const tag = `<script src="/${cap}/__wb_bridge__/wb-bridge.js" data-wb-bridge data-parent-origin="${shellOrigin}"></script>`;
  // 用户 HTML 的 body 结束标签可能大写/带空白；大小写不敏感地插到真实结束标签前。
  return /<\/body\s*>/i.test(body) ? body.replace(/<\/body\s*>/i, `${tag}</body>`) : `${body}${tag}`;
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
    this._bridgeSource = null;
    this._bridgeError = null;
  }

  baseUrl() { return `http://127.0.0.1:${this.port}`; }
  _shellOrigin(artifactId) { return `http://${artifactId}.localhost:${this.port}`; }
  _artifactOrigin(artifactId) { return `http://a-${artifactId}.localhost:${this.port}`; }

  _bridge() {
    if (this._bridgeSource != null) return this._bridgeSource;
    try {
      this._bridgeSource = readFileSync(resolve(this._shellRoot, 'wb-bridge.js'));
    } catch (error) {
      this._bridgeSource = null;
      this._bridgeError = error;
    }
    return this._bridgeSource;
  }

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
    const raw = h.slice(0, -suffix.length);
    if (raw.startsWith('a-')) {
      const id = raw.slice(2);
      return WORKBENCH_ID_RE.test(id) ? { id, kind: 'artifact' } : null;
    }
    return WORKBENCH_ID_RE.test(raw) ? { id: raw, kind: 'shell' } : null;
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

  _serveFile(res, targetAbs, root, allowedExts, kind, headOnly, csp) {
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
    if (kind === 'shell') {
      extra['content-security-policy'] = csp;
    } else if (contentType.startsWith('text/html')) {
      extra['content-security-policy'] = csp;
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

    const host = this._parseHost(hostHeader);
    if (!host) return this._send(res, 421, 'Misdirected Request', 'text/plain; charset=utf-8', {}, headOnly);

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
    if (info.artifactId !== host.id) return this._send(res, 421, 'Misdirected Request', 'text/plain; charset=utf-8', {}, headOnly);

    const rest = segs.slice(1);
    const shellOrigin = this._shellOrigin(info.artifactId);
    const artifactOrigin = this._artifactOrigin(info.artifactId);

    // —— 壳 host：只服务受信壳资产与历史快照；禁止产物内容 ——
    if (host.kind === 'shell') {
      if (rest[0] === '__wb_shell__') {
        if (rest.length !== 2) return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly);
        if (!SHELL_ASSETS.has(rest[1])) {
          const extraPath = extraShellAssetPath(rest[1]);
          if (!extraPath) return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly);
          const absPath = resolve(extraPath);
          const csp = shellCsp('', artifactOrigin);
          return this._serveFile(res, absPath, dirname(absPath), SHELL_EXTS, 'shell', headOnly, csp);
        }
        const csp = shellCsp(readFileSync(resolve(this._shellRoot, rest[1]), 'utf8'), artifactOrigin);
        return this._serveFile(res, resolve(this._shellRoot, rest[1]), this._shellRoot, SHELL_EXTS, 'shell', headOnly, csp);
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
          const result = this._manager.historyDiff(info.artifactId, from, to);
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
          const hit = this._manager.historySnapshotFile(info.artifactId, revision, rel || undefined);
          if (!hit) return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly);
          const contentType = MIME[ext] || 'application/octet-stream';
          const extra = { 'content-security-policy': HISTORY_CSP, 'cross-origin-resource-policy': 'same-origin' };
          return this._send(res, 200, hit.buffer, contentType, extra, headOnly);
        }
        return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly);
      }

      // 壳 host 上的其它路径（产物内容 / 桥）一律拒绝，不泄露另一域内容。
      return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly);
    }

    // —— 产物 host：只服务产物内容与受限桥；禁止壳资产与历史 ——
    if (host.kind === 'artifact') {
      if (rest[0] === '__wb_shell__' || rest[0] === '__wb_history__') {
        return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly);
      }
      if (rest[0] === '__wb_bridge__' && rest[1] === 'wb-bridge.js' && rest.length === 2) {
        const bridge = this._bridge();
        if (bridge == null) return this._send(res, 500, 'Bridge Unavailable', 'text/plain; charset=utf-8', {}, headOnly);
        return this._send(res, 200, bridge, 'text/javascript; charset=utf-8', {}, headOnly);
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

      const csp = artifactCsp(shellOrigin);
      // 产物 HTML 内存注入桥；非 HTML 资源原样返回。
      const isHtml = /\.html?$/i.test(extname(targetAbs));
      if (isHtml) {
        // 与 _serveFile 同级的 realpath 边界校验：符号链接逃出 root 必须在读盘前拒绝。
        let targetReal;
        try { targetReal = realpathSync(targetAbs); } catch { return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly); }
        if (targetReal !== rootReal && !targetReal.startsWith(rootReal + sep)) return this._send(res, 403, 'Forbidden', 'text/plain; charset=utf-8', {}, headOnly);
        let body;
        try { body = readFileSync(targetReal); } catch { return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly); }
        const ext = extname(targetReal).toLowerCase();
        const contentType = MIME[ext] || 'application/octet-stream';
        const injected = injectBridge(body, cap, shellOrigin);
        return this._send(res, 200, injected, contentType, { 'content-security-policy': csp, 'cross-origin-resource-policy': 'same-origin' }, headOnly);
      }
      return this._serveFile(res, targetAbs, safeRoot, ARTIFACT_EXTS, 'artifact', headOnly, csp);
    }

    return this._send(res, 421, 'Misdirected Request', 'text/plain; charset=utf-8', {}, headOnly);
  }
}
