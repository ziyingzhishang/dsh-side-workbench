import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const userDataDir = await mkdtemp(join(tmpdir(), 'dsh-m6d-chrome-debug-'));
const chrome = spawn(chromePath, [
  '--headless=new','--disable-gpu','--no-sandbox','--disable-gpu-sandbox','--no-first-run','--no-default-browser-check',
  '--disable-background-networking','--disable-component-update','--disable-sync','--disable-extensions',
  '--metrics-recording-only','--password-store=basic','--use-mock-keychain',
  '--remote-debugging-port=0', `--user-data-dir=${userDataDir}`, '--window-size=1100,900', 'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });
let stderr = '';
chrome.stderr.on('data', (d) => { stderr += d; });
chrome.stdout.on('data', (d) => { stderr += d; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  let port = null;
  for (let i = 0; i < 100; i++) {
    try { port = Number((await readFile(join(userDataDir, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0]); break; } catch {}
    await sleep(200);
  }
  console.log('PORT', port, 'pid', chrome.pid);
  let list = [];
  for (let i = 0; i < 30; i++) {
    try { list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); break; } catch (e) { console.log('list retry', e.message); }
    await sleep(300);
  }
  console.log('TARGETS', JSON.stringify(list.map((x) => ({ type: x.type, url: x.url, ws: x.webSocketDebuggerUrl })), null, 2));
  const target = list.find((x) => x.type === 'page');
  if (target) {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
    ws.addEventListener('message', (ev) => console.log('MSG', String(ev.data).slice(0, 500)));
    ws.send(JSON.stringify({ id: 1, method: 'Browser.getVersion' }));
    ws.send(JSON.stringify({ id: 2, method: 'Page.enable' }));
    await sleep(5000);
    ws.close();
  }
  console.log('STDERR TAIL', stderr.slice(-3000));
} finally {
  chrome.kill('SIGKILL');
  await rm(userDataDir, { recursive: true, force: true });
}
