// R0 D1 隔离 PoC 的本地服务。只用于证据目录，不是生产实现。
// 三个 origin（同端口、不同 hostname）：
//   host.localhost:port       —— 模拟 DSH Host（受信任）
//   wb-poc.localhost:port     —— 受信任评审壳（带独立 shell capability）
//   a-wb-poc.localhost:port   —— 不可信产物（带独立 artifact capability）
// 不修改真实文件；写回只改变内存中的 mock 状态。

import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(HERE, 'public');
const PUBLIC_FILES = new Map([
  ['host.css', 'text/css; charset=utf-8'],
  ['host.js', 'text/javascript; charset=utf-8'],
  ['shell.css', 'text/css; charset=utf-8'],
  ['shell.js', 'text/javascript; charset=utf-8'],
  ['artifact.css', 'text/css; charset=utf-8'],
  ['demo.js', 'text/javascript; charset=utf-8'],
  ['data.json', 'application/json; charset=utf-8'],
  ['bridge.js', 'text/javascript; charset=utf-8'],
]);

function readPublic(name) {
  const path = join(PUBLIC_DIR, name);
  if (!existsSync(path)) return null;
  return readFileSync(path);
}

function htmlEscape(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function send(res, status, body, headers = {}, headOnly = false) {
  if (res.headersSent) {
    try { res.end(); } catch { /* ignore */ }
    return;
  }
  const out = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ''), 'utf8');
  res.writeHead(status, {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    ...headers,
    'content-length': out.length,
  });
  res.end(headOnly ? undefined : out);
}

function readBody(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limit) {
        reject(new Error('body-too-large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function renderHost(template, state) {
  return template
    .replaceAll('{{HOST_TOKEN}}', htmlEscape(state.hostToken))
    .replaceAll('{{SHELL_URL}}', htmlEscape(state.shellUrl))
    .replaceAll('{{ARTIFACT_URL}}', htmlEscape(state.artifactUrl));
}

function renderShell(template, state) {
  return template.replaceAll('{{HOST_ORIGIN}}', htmlEscape(state.hostOrigin));
}

function injectBridge(html, state) {
  const tag = `<script src="./bridge.js" data-wb-bridge data-parent-origin="${htmlEscape(state.shellOrigin)}"></script>`;
  return html.includes('</body>') ? html.replace('</body>', `${tag}</body>`) : `${html}${tag}`;
}

function artifactCsp(state) {
  return `frame-ancestors ${state.shellOrigin} ${state.hostOrigin}; base-uri 'none'; object-src 'none';`;
}

function shellCsp(state) {
  return `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; frame-src ${state.artifactOrigin}; connect-src 'none'; frame-ancestors ${state.hostOrigin}; base-uri 'none'; form-action 'none'; object-src 'none';`;
}

function hostCsp(state) {
  return `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; frame-src ${state.shellOrigin}; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none';`;
}

function expectedHosts(state) {
  return {
    host: new URL(state.hostOrigin).host,
    shell: new URL(state.shellOrigin).host,
    artifact: new URL(state.artifactOrigin).host,
  };
}

export async function startPocServer() {
  const state = {
    startedAt: new Date().toISOString(),
    hostToken: randomBytes(24).toString('hex'),
    shellCap: randomBytes(12).toString('hex'),
    artifactCap: randomBytes(12).toString('hex'),
    hostOrigin: '',
    shellOrigin: '',
    artifactOrigin: '',
    shellUrl: '',
    artifactUrl: '',
    port: 0,
  };
  const security = {
    hostApiRejected: [],
    hostApiAccepted: 0,
    writeback: { revision: 'rev-poc-1', count: 0, appliedNoteIds: [] },
  };

  const server = http.createServer((req, res) => {
    handle(req, res, state, security).catch((error) => {
      send(res, 500, `poc server error: ${error.message}`, { 'content-type': 'text/plain; charset=utf-8' });
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  Object.assign(state, {
    port,
    hostOrigin: `http://host.localhost:${port}`,
    shellOrigin: `http://wb-poc.localhost:${port}`,
    artifactOrigin: `http://a-wb-poc.localhost:${port}`,
  });
  state.shellUrl = `${state.shellOrigin}/s/${state.shellCap}/shell.html`;
  state.artifactUrl = `${state.artifactOrigin}/a/${state.artifactCap}/entry.html`;

  return {
    server,
    state,
    security,
    port,
    hostOrigin: state.hostOrigin,
    shellOrigin: state.shellOrigin,
    artifactOrigin: state.artifactOrigin,
    shellUrl: state.shellUrl,
    artifactUrl: state.artifactUrl,
    async close() {
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}

async function handle(req, res, state, security) {
  const method = String(req.method || 'GET').toUpperCase();
  const headOnly = method === 'HEAD';
  const host = String(req.headers.host || '');
  const hosts = expectedHosts(state);
  const url = new URL(req.url || '/', `http://${host || 'invalid'}`);
  const pathname = url.pathname;
  const mime = PUBLIC_FILES.get(pathname.split('/').pop() || '');

  if (pathname === '/favicon.ico') return send(res, 204, '', {}, headOnly);

  if (host === hosts.host) {
    if (pathname === '/' || pathname === '/index.html') {
      if (method !== 'GET' && method !== 'HEAD') return send(res, 405, 'Method Not Allowed', { allow: 'GET, HEAD' }, headOnly);
      const html = renderHost(readFileSync(join(PUBLIC_DIR, 'host.html'), 'utf8'), state);
      return send(res, 200, html, {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': hostCsp(state),
        'cross-origin-opener-policy': 'same-origin',
      }, headOnly);
    }
    if (pathname === '/host.css' || pathname === '/host.js') {
      return servePublic(req, res, pathname.slice(1), headOnly, true);
    }
    if (pathname === '/api/apply') {
      return handleApply(req, res, state, security, method, headOnly, hosts);
    }
    return send(res, 404, 'Not Found', { 'content-type': 'text/plain; charset=utf-8' }, headOnly);
  }

  if (host === hosts.shell) {
    const prefix = `/s/${state.shellCap}/`;
    if (!pathname.startsWith(prefix)) return send(res, 404, 'Not Found', { 'content-type': 'text/plain; charset=utf-8' }, headOnly);
    const name = pathname.slice(prefix.length);
    if (name === 'shell.html') {
      if (method !== 'GET' && method !== 'HEAD') return send(res, 405, 'Method Not Allowed', { allow: 'GET, HEAD' }, headOnly);
      const html = renderShell(readFileSync(join(PUBLIC_DIR, 'shell.html'), 'utf8'), state);
      return send(res, 200, html, {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': shellCsp(state),
      }, headOnly);
    }
    if (name === 'shell.css' || name === 'shell.js') return servePublic(req, res, name, headOnly, true);
    return send(res, 404, 'Not Found', { 'content-type': 'text/plain; charset=utf-8' }, headOnly);
  }

  if (host === hosts.artifact) {
    const prefix = `/a/${state.artifactCap}/`;
    if (!pathname.startsWith(prefix)) return send(res, 404, 'Not Found', { 'content-type': 'text/plain; charset=utf-8' }, headOnly);
    const name = pathname.slice(prefix.length);
    if (name === 'entry.html') {
      if (method !== 'GET' && method !== 'HEAD') return send(res, 405, 'Method Not Allowed', { allow: 'GET, HEAD' }, headOnly);
      const html = injectBridge(readFileSync(join(PUBLIC_DIR, 'artifact-entry.html'), 'utf8'), state);
      return send(res, 200, html, {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': artifactCsp(state),
      }, headOnly);
    }
    if (name === 'artifact.css' || name === 'demo.js' || name === 'data.json' || name === 'bridge.js') {
      return servePublic(req, res, name, headOnly, true, mime);
    }
    return send(res, 404, 'Not Found', { 'content-type': 'text/plain; charset=utf-8' }, headOnly);
  }

  return send(res, 421, 'Misdirected Request', { 'content-type': 'text/plain; charset=utf-8' }, headOnly);
}

function servePublic(req, res, name, headOnly, corpSameOrigin, mimeOverride) {
  const method = String(req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return send(res, 405, 'Method Not Allowed', { allow: 'GET, HEAD' }, headOnly);
  const body = readPublic(name);
  if (!body) return send(res, 404, 'Not Found', { 'content-type': 'text/plain; charset=utf-8' }, headOnly);
  const mime = mimeOverride || PUBLIC_FILES.get(name) || 'application/octet-stream';
  return send(res, 200, body, {
    'content-type': mime,
    ...(corpSameOrigin ? { 'cross-origin-resource-policy': 'same-origin' } : {}),
  }, headOnly);
}

async function handleApply(req, res, state, security, method, headOnly, hosts) {
  const origin = String(req.headers.origin || '');
  const token = String(req.headers['x-host-token'] || '');
  const reject = (reason, status = 403) => {
    security.hostApiRejected.push({ at: Date.now(), origin: origin || '(none)', reason, method });
    return send(res, status, JSON.stringify({ ok: false, error: reason }), { 'content-type': 'application/json; charset=utf-8' }, headOnly);
  };
  if (method === 'OPTIONS') return reject('preflight-not-allowed');
  if (method !== 'POST') return send(res, 405, 'Method Not Allowed', { allow: 'POST' }, headOnly);
  if (origin !== state.hostOrigin) return reject('origin');
  if (token !== state.hostToken) return reject('host-token');
  let payload;
  try {
    payload = JSON.parse((await readBody(req)).toString('utf8'));
  } catch {
    return send(res, 400, JSON.stringify({ ok: false, error: 'invalid-json' }), { 'content-type': 'application/json; charset=utf-8' }, headOnly);
  }
  const noteId = typeof payload?.noteId === 'string' ? payload.noteId : '';
  if (!/^n[0-9]+$/.test(noteId)) return send(res, 400, JSON.stringify({ ok: false, error: 'invalid-note-id' }), { 'content-type': 'application/json; charset=utf-8' }, headOnly);
  if (security.writeback.appliedNoteIds.includes(noteId)) {
    return send(res, 409, JSON.stringify({ ok: false, error: 'already-applied' }), { 'content-type': 'application/json; charset=utf-8' }, headOnly);
  }
  security.hostApiAccepted += 1;
  security.writeback = {
    revision: security.writeback.count === 0 ? 'rev-poc-2' : security.writeback.revision,
    count: security.writeback.count + 1,
    appliedNoteIds: [...security.writeback.appliedNoteIds, noteId],
  };
  return send(res, 200, JSON.stringify({
    ok: true,
    noteId,
    revision: security.writeback.revision,
    appliedNoteIds: security.writeback.appliedNoteIds,
    note: 'R0 PoC 的模拟写回，只改内存状态，不修改任何真实文件。',
  }), { 'content-type': 'application/json; charset=utf-8' }, headOnly);
}
