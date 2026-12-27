import { createServer } from 'node:http';
import { readFileSync, mkdtempSync, mkdirSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '../../../..');
const ASSETS = join(REPO, 'packages/dsh-review-workbench/review-assets');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PROBE = HERE;

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function waitFor(fn, timeout, label, interval = 100) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeout) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(interval);
  }
  throw new Error('waitFor 超时：' + label + (last ? ' / ' + (last.message || last) : ''));
}

let port = 0;
const server = createServer((req, res) => {
  if (process.env.LOG_REQ) console.log("REQ", req.url);
  const url = new URL(req.url, 'http://localhost');
  let body = null;
  let type = 'text/html; charset=utf-8';
  if (url.pathname === '/' || url.pathname === '/harness.html') {
    body = readFileSync(join(PROBE, 'harness.html'), 'utf8').replace('__PORT__', String(port));
  } else if (url.pathname === '/artifact.html') {
    body = readFileSync(join(PROBE, 'artifact.html'));
  } else if (url.pathname === '/cross-host.html' || url.pathname === '/failclosed-host.html') {
    body = readFileSync(join(PROBE, url.pathname.slice(1)), 'utf8').replace('__PORT__', String(port));
  } else if (url.pathname === '/review.html' || url.pathname === '/review.css' || url.pathname === '/review-shell.js') {
    if (url.pathname === '/review.css') type = 'text/css; charset=utf-8';
    if (url.pathname === '/review-shell.js') type = 'text/javascript; charset=utf-8';
    body = readFileSync(join(ASSETS, url.pathname.slice(1)));
  } else if (url.pathname === '/favicon.ico') {
    res.writeHead(204); res.end(); return;
  }
  if (body == null) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
});
await new Promise((resolve) => server.listen(0, '0.0.0.0', resolve));
port = server.address().port;
console.log('server port', port);

const profile = mkdtempSync(join(tmpdir(), 'r11-chrome-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--disable-background-networking', '--disable-component-update', '--disable-sync', '--hide-scrollbars',
  `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--window-size=1440,1000',
  `http://localhost:${port}/harness.html`,
], { stdio: 'ignore' });

let cdp = null;
let exitCode = 0;
try {
  const debugPort = await waitFor(() => {
    try {
      const first = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').trim().split('\n')[0];
      const n = Number(first); return n > 0 ? n : null;
    } catch { return null; }
  }, 20000, 'Chrome DevTools 端口');
  const target = await waitFor(async () => {
    try {
      const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      return list.find((t) => t.type === 'page') || null;
    } catch { return null; }
  }, 10000, 'Chrome 页面目标');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')), { once: true });
  });
  let seq = 0;
  const pending = new Map();
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id && pending.has(message.id)) {
      const p = pending.get(message.id); pending.delete(message.id);
      if (message.error) p.reject(new Error(message.error.message)); else p.resolve(message.result);
    }
  });
  const send = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error('页面求值失败：' + (result.exceptionDetails.exception && result.exceptionDetails.exception.description || result.exceptionDetails.text));
    return result.result.value;
  };
  cdp = { ws, send, evaluate };
  await send('Page.enable');
  const pageResult = async (url, label, timeout) => {
    if (url) {
      await send('Page.navigate', { url });
      await waitFor(async () => { try { return (await evaluate('location.href')) === url; } catch { return false; } }, 15000, label + ' 导航', 100);
    }
    const text = await waitFor(async () => {
      try {
        const t = await evaluate("document.getElementById('result') ? document.getElementById('result').textContent : ''");
        return t && t.length ? t : null;
      } catch { return null; }
    }, timeout, label + ' 结果', 300);
    let logText = '';
    try { logText = await evaluate("document.getElementById('log') ? document.getElementById('log').textContent : ''"); } catch { /* ignore */ }
    console.log('\n===== ' + label + ' =====\n' + logText + '\n---\n' + text);
    return JSON.parse(text);
  };
  const r1 = await pageResult(null, '同源 Host / 桥行为探针', 120000);
  const r2 = await pageResult(`http://127.0.0.1:${port}/cross-host.html`, '跨源 Host 探针', 30000);
  const r3 = await pageResult(`http://localhost:${port}/failclosed-host.html`, 'fail-closed 探针', 20000);
  const failed = r1.failed + r2.failed + r3.failed;
  const total = r1.total + r2.total + r3.total;
  console.log('\n===== 总计 =====\n' + JSON.stringify({ failed, total }));
  exitCode = failed === 0 ? 0 : 1;
} catch (error) {
  console.error('探针运行失败：', error && (error.stack || error.message || error));
  exitCode = 2;
} finally {
  try { cdp && cdp.ws.close(); } catch { /* ignore */ }
  try { chrome.kill('SIGTERM'); } catch { /* ignore */ }
  await new Promise((resolve) => {
    if (chrome.exitCode !== null) return resolve();
    const timer = setTimeout(() => { try { chrome.kill('SIGKILL'); } catch { /* ignore */ } resolve(); }, 3000);
    chrome.once('exit', () => { clearTimeout(timer); resolve(); });
  });
  server.close();
}
process.exit(exitCode);
