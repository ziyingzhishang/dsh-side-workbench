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
import { readFileSync, realpathSync, createReadStream } from 'node:fs';
import { stat as statAsync } from 'node:fs/promises';
import { resolve, sep, basename, extname, dirname } from 'node:path';
import { Transform } from 'node:stream';

// 壳只允许这些固定资源；不把产物目录当静态站点，也不读取调用方给的任意路径。
const SHELL_ASSETS = new Set(['shell.html', 'm3-shell.js', 'm3-shell.css', 'm4-history.css']);
const SHELL_EXTS = new Set(['.html', '.css', '.js']);
// 批注抽屉所需的三份同源资源；只有全部登记时才视为可用。用于 /health 与
// state 的只读诊断，避免把“评审插件未加载”表现成批注栏里的裸 404。
export const REVIEW_ASSET_NAMES = Object.freeze(['review.html', 'review.css', 'review-shell.js']);
// 可选插件（如 @local/dsh-review-workbench）需要与成果同源的外框页面，才能读取
// 内层成果 DOM。R3-4 起，插件通过 Host 提供的 Cordis 服务
// `ctx.workbench.assets` 登记“固定文件名 → 包内资源绝对路径”；M2Server 持有
// 同一个 WorkbenchAssetRegistry。请求时仍只接受安全文件名、白名单扩展名，并
// 在每次请求时对目标文件与所在目录重新做 realpath 边界校验，不暴露任意文件读取。
// 注（R1-1）：跨源后 review shell 与产物不再同源，但它仍是受信壳资产、仍走壳 host。
//
// 兼容层（限期删除）：旧版评审包仍会写入 globalThis[EXTRA_SHELL_ASSETS_KEY]。
// 新 Host 先查服务注册表，再回退读取该旧 Map；删除任务已登记在
// docs/evidence/r3-m1/README.md，计划在两侧包同版本安装一个发布周期后移除。
export const EXTRA_SHELL_ASSETS_KEY = Symbol.for('dsh-workbench.extraShellAssets.v1');
function legacyShellAssetPath(name) {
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
// ADR-004 D5：HTTP 单文件响应预算 8 MiB；先 stat，超限返回 413 且不读取内容。
export const MAX_FILE_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_BYTES = MAX_FILE_RESPONSE_BYTES;
// 流式读取窗口（≤256 KiB，D5）：避免整文件一次性进入内存。
const STREAM_CHUNK_BYTES = 64 * 1024;
const BRIDGE_HOLDBACK_BYTES = 1024;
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

function bridgeTag(cap, shellOrigin) {
  return `<script src="/${cap}/__wb_bridge__/wb-bridge.js" data-wb-bridge data-parent-origin="${shellOrigin}"></script>`;
}

// 流式注入桥：在首个 </body\s*> 前插入脚本（与旧 injectBridge 的替换位置一致），
// 不把整份 HTML 读入内存；同时保留原始字节（不归一化空白），因此长度恒为 原大小+tag 字节数。
function bridgeTransform(cap, shellOrigin) {
  const tag = Buffer.from(bridgeTag(cap, shellOrigin), 'utf8');
  const re = /<\/body\s*>/i;
  let pending = Buffer.alloc(0);
  let injected = false;
  return new Transform({
    transform(chunk, _enc, cb) {
      try {
        if (injected) { this.push(chunk); cb(); return; }
        pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
        const text = pending.toString('latin1');
        const match = re.exec(text);
        if (match) {
          const at = match.index; // latin1 字符串下标 == 字节偏移
          this.push(pending.subarray(0, at));
          this.push(tag);
          this.push(pending.subarray(at));
          pending = Buffer.alloc(0);
          injected = true;
        } else if (pending.length > BRIDGE_HOLDBACK_BYTES) {
          const keep = pending.subarray(pending.length - BRIDGE_HOLDBACK_BYTES);
          this.push(pending.subarray(0, pending.length - BRIDGE_HOLDBACK_BYTES));
          pending = keep;
        }
        cb();
      } catch (err) { cb(err); }
    },
    flush(cb) {
      if (pending.length) this.push(pending);
      if (!injected) this.push(tag);
      cb();
    },
  });
}

function openReadStream(path) {
  return new Promise((resolveStream, reject) => {
    const stream = createReadStream(path, { highWaterMark: STREAM_CHUNK_BYTES });
    const onError = (err) => reject(err);
    stream.once('error', onError);
    stream.once('open', () => {
      stream.removeListener('error', onError);
      resolveStream(stream);
    });
  });
}

export class M2Server {
  constructor({ manager, shellAssetsDir, port = 45831, host = '127.0.0.1', assets = null }) {
    if (!manager) throw new Error('manager required');
    if (assets !== null && (typeof assets !== 'object' || typeof assets.get !== 'function')) {
      throw new Error('assets registry must provide get(name)');
    }
    this._manager = manager;
    this._shellRoot = shellAssetsDir;
    this._assets = assets;
    this.port = port;
    this._host = host;
    this.server = null;
    this._listening = false;
    this._listenPromise = null;
    this._disposePromise = null;
    this._disposed = false;
    this._sockets = new Set();
    this._bridgeSource = null;
    this._bridgeError = null;
  }

  baseUrl() { return `http://127.0.0.1:${this.port}`; }
  _extraShellAssetPath(name) {
    let fromService = null;
    if (this._assets) {
      try { fromService = this._assets.get(name); } catch { fromService = null; }
    }
    if (typeof fromService === 'string' && fromService) return fromService;
    return legacyShellAssetPath(name);
  }
  /** 三份批注壳资源是否都由服务注册表（或旧兼容符号）提供。 */
  reviewAssetsReady() {
    return REVIEW_ASSET_NAMES.every((name) => Boolean(this._extraShellAssetPath(name)));
  }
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
    if (this._disposed) {
      const e = new Error('成果服务已停止');
      e.code = 'DISPOSED';
      return Promise.reject(e);
    }
    if (this._listening && this.server) return Promise.resolve({ port: this.port });
    // 监听进行中重复调用共享同一个 Promise，避免创建第二个监听句柄。
    if (this._listenPromise) return this._listenPromise;

    let resolveAttempt;
    let rejectAttempt;
    const attempt = new Promise((resolvePromise, reject) => { resolveAttempt = resolvePromise; rejectAttempt = reject; });
    this._listenPromise = attempt;
    const server = http.createServer((req, res) => { this._handle(req, res).catch(() => this._send(res, 500, 'Internal Error', 'text/plain; charset=utf-8', {})); });
    const sockets = new Set();
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    });
    let settled = false;
    const onError = (err) => {
      if (settled) return;
      settled = true;
      if (this._listenPromise === attempt) this._listenPromise = null;
      if (this.server === server) { this.server = null; this._listening = false; }
      const e = new Error(err && err.code === 'EADDRINUSE' ? `固定端口 ${this.port} 已被占用` : (err && err.message) || '成果服务启动失败');
      e.code = err && err.code ? err.code : 'LISTEN_FAILED';
      rejectAttempt(e);
    };
    server.once('error', onError);
    server.listen(this.port, this._host, () => {
      if (settled) return;
      settled = true;
      server.removeListener('error', onError);
      server.on('error', () => { /* 运行期错误通过请求失败呈现；状态页可重试 */ });
      const addr = server.address();
      if (addr && typeof addr === 'object') this.port = addr.port;
      if (this._listenPromise === attempt) this._listenPromise = null;
      this.server = server;
      this._listening = true;
      this._sockets = sockets;
      resolveAttempt({ port: this.port });
    });
    return attempt;
  }

  dispose() {
    if (this._disposePromise) return this._disposePromise;
    this._disposed = true;
    this._disposePromise = (async () => {
      // 若 listen 仍在进行中（例如 listening 回调尚未触发），先等它落定，
      // 再关闭赋给 this.server 的句柄；等待期间不会遗留端口。
      const pending = this._listenPromise;
      if (pending) {
        try { await pending; } catch { /* 监听失败：没有可关闭的句柄 */ }
      }
      const server = this.server;
      // 先把字段摘干净，再等 close 回调；重复 dispose 共享同一个 Promise。
      this.server = null;
      this._listening = false;
      const sockets = this._sockets;
      this._sockets = new Set();
      if (!server) return;
      await new Promise((done) => {
        let finished = false;
        const finish = () => { if (finished) return; finished = true; done(); };
        try { server.close(() => finish()); } catch { finish(); }
        // 结束挂起连接（含未发完请求/keep-alive），否则 close 回调可能长期不返回。
        try { server.closeAllConnections?.(); } catch { /* 忽略 */ }
        try { server.closeIdleConnections?.(); } catch { /* 忽略 */ }
        for (const socket of sockets) { try { socket.destroy(); } catch { /* 忽略 */ } }
      });
    })();
    return this._disposePromise;
  }

  _fileHeaders(contentType, extra = {}, contentLength) {
    const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', ...extra };
    if (contentType) headers['content-type'] = contentType;
    if (contentLength != null) headers['content-length'] = String(contentLength);
    return headers;
  }

  _send(res, status, body, contentType, extra = {}, headOnly = false) {
    if (res.headersSent) { try { res.end(); } catch { /* 忽略 */ } return; }
    res.writeHead(status, this._fileHeaders(contentType, extra, body != null ? Buffer.byteLength(body) : null));
    res.end(headOnly ? undefined : body);
  }

  /** 合规文件用 createReadStream 流式返回；不整文件入内存，遵守 backpressure。 */
  _streamResponse(res, stream, status, contentType, extra, contentLength) {
    if (res.headersSent) {
      try { stream.destroy(); } catch { /* 忽略 */ }
      try { res.end(); } catch { /* 忽略 */ }
      return;
    }
    res.writeHead(status, this._fileHeaders(contentType, extra, contentLength));
    // 客户端断开（close/abort）时停止读取，避免继续消耗磁盘/内存。
    res.on('close', () => { if (!stream.destroyed) stream.destroy(); });
    stream.on('error', () => {
      if (!res.writableEnded) { try { res.destroy(); } catch { /* 忽略 */ } }
    });
    stream.pipe(res);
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

  async _serveFile(res, targetAbs, root, allowedExts, kind, headOnly, csp) {
    let realRoot, realTarget;
    try { realRoot = realpathSync(root); realTarget = realpathSync(targetAbs); }
    catch { return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly); }
    if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) {
      return this._send(res, 403, 'Forbidden', 'text/plain; charset=utf-8', {}, headOnly);
    }
    if (basename(realTarget).startsWith('.')) return this._send(res, 403, 'Forbidden', 'text/plain; charset=utf-8', {}, headOnly);
    const ext = extname(realTarget).toLowerCase();
    if (!allowedExts.has(ext)) return this._send(res, 403, 'Forbidden', 'text/plain; charset=utf-8', {}, headOnly);
    // 先 stat：超 HTTP 8 MiB 预算直接 413，不打开/读取内容。
    let st;
    try { st = await statAsync(realTarget); } catch { return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly); }
    if (!st.isFile()) return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly);
    const contentType = MIME[ext] || 'application/octet-stream';
    const extra = {};
    if (kind === 'shell') {
      extra['content-security-policy'] = csp;
    } else if (contentType.startsWith('text/html')) {
      extra['content-security-policy'] = csp;
      extra['cross-origin-resource-policy'] = 'same-origin';
    }
    if (st.size > MAX_BYTES) {
      return this._send(res, 413, 'Too Large', 'text/plain; charset=utf-8', extra, headOnly);
    }
    if (headOnly) {
      res.writeHead(200, this._fileHeaders(contentType, extra, st.size));
      res.end();
      return;
    }
    let stream;
    try { stream = await openReadStream(realTarget); }
    catch { return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly); }
    this._streamResponse(res, stream, 200, contentType, extra, st.size);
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
      return this._send(res, 200, JSON.stringify({
        ok: true,
        port: this.port,
        reviewAssets: { available: this.reviewAssetsReady() },
      }), 'application/json; charset=utf-8', {}, headOnly);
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
          const extraPath = this._extraShellAssetPath(rest[1]);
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
        const ext = extname(targetReal).toLowerCase();
        const contentType = MIME[ext] || 'application/octet-stream';
        const extra = { 'content-security-policy': csp, 'cross-origin-resource-policy': 'same-origin' };
        // 入口 HTML 也走同一 HTTP 8 MiB 预算：先 stat，超限 413 且不读内容。
        let st;
        try { st = await statAsync(targetReal); } catch { return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly); }
        if (!st.isFile()) return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly);
        if (st.size > MAX_BYTES) {
          return this._send(res, 413, 'Too Large', 'text/plain; charset=utf-8', extra, headOnly);
        }
        const injectedLength = st.size + Buffer.byteLength(bridgeTag(cap, shellOrigin));
        if (headOnly) {
          res.writeHead(200, this._fileHeaders(contentType, extra, injectedLength));
          res.end();
          return;
        }
        let stream;
        try { stream = await openReadStream(targetReal); }
        catch { return this._send(res, 404, 'Not Found', 'text/plain; charset=utf-8', {}, headOnly); }
        // 流式注入桥；GET 不声明 content-length（旧文件可能正在变化），由 chunked 传输保证安全。
        const injected = stream.pipe(bridgeTransform(cap, shellOrigin));
        stream.on('error', (err) => { try { injected.destroy(err); } catch { /* 忽略 */ } });
        this._streamResponse(res, injected, 200, contentType, extra, undefined);
        return;
      }
      return this._serveFile(res, targetAbs, safeRoot, ARTIFACT_EXTS, 'artifact', headOnly, csp);
    }

    return this._send(res, 421, 'Misdirected Request', 'text/plain; charset=utf-8', {}, headOnly);
  }
}
