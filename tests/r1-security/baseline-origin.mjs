import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Cdp, waitFor } from './lib/cdp.mjs';

// R1-6 G1 旧实现对照（F-01 根因）：真实 M2Manager + M2Server + headless Chrome 打开壳，
// 把真实产物 URL 以 iframe 注入壳，产物脚本尝试读取 window.parent.document。
// 用法：
//   node tests/r1-security/baseline-origin.mjs                 # 当前工作树：期望读到 SecurityError（隔离生效）
//   node tests/r1-security/baseline-origin.mjs <旧工作树路径>   # 旧实现：期望 sameOrigin=true（漏洞可复现）
// 退出码：0 = 与期望一致；2 = 与期望不一致。
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');
const worktree = resolve(process.argv[2] || REPO);
const PKG = join(worktree, 'packages/dsh-workbench');
const { M2Manager } = await import(pathToFileURL(join(PKG, 'lib/m2-manager.js')).href);
const { M2Server } = await import(pathToFileURL(join(PKG, 'lib/m2-server.js')).href);
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

function createMemoryFacility() {
  const data = { sessions: new Map(), workbenches: new Map() };
  let opened = false;
  return {
    async open(spec) {
      if (opened) throw Object.assign(new Error('already open'), { code: 'already-open' });
      const tables = {};
      for (const name of Object.keys(spec.tables)) {
        const map = data[name] || (data[name] = new Map());
        for (const [key, value] of [...map.entries()]) {
          try { spec.tables[name].valueSchema.parse(value); }
          catch (err) { throw Object.assign(new Error(`invalid record in ${name}/${key}: ${err.message}`), { code: 'invalid-record', cause: err }); }
        }
        const schema = spec.tables[name].valueSchema;
        tables[name] = {
          get(key) { const v = map.get(key); return v === undefined ? undefined : structuredClone(v); },
          entries() { return [...map.entries()].map(([k, v]) => [k, structuredClone(v)])[Symbol.iterator](); },
          keys() { return map.keys(); },
          get size() { return map.size; },
          async put(key, value) { schema.parse(value); map.set(key, structuredClone(value)); },
          async delete(key) { return map.delete(key); },
          async deleteMany(keys) { let n = 0; for (const k of keys) if (map.delete(k)) n += 1; return n; },
          async update(key, fn) { if (!map.has(key)) throw new Error('missing-key'); const next = fn(structuredClone(map.get(key))); schema.parse(next); map.set(key, structuredClone(next)); return structuredClone(next); },
        };
      }
      opened = true;
      return { name: spec.name, table(name) { return tables[name]; }, async close() { opened = false; } };
    },
  };
}

const SESSION = 'baseline-origin';
const root = mkdtempSync(join(tmpdir(), 'baseline-origin-'));
const historyRoot = mkdtempSync(join(tmpdir(), 'baseline-history-'));
const entry = join(root, 'index.html');
const HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>侧栏成果</title></head><body><h1 id="subject">基线探针</h1><script>
(function(){
  var out={__originProbe:true, href:location.href, origin:location.origin, sameOrigin:false, err:null, shellTitle:null, parentOrigin:null, hasShellGlobal:false, canReadShellDom:false, shellWorkbenchText:null};
  try {
    var d = window.parent.document;
    out.sameOrigin = true;
    out.shellTitle = d.title;
    out.parentOrigin = window.parent.location.origin;
    out.hasShellGlobal = typeof window.parent.__dshM3 !== 'undefined' || typeof window.parent.__dshReviewShell !== 'undefined';
    var w = d.getElementById('workbench');
    out.canReadShellDom = !!w;
    out.shellWorkbenchText = w ? w.tagName : null;
  } catch(e) { out.err = e && e.name || String(e); }
  window.parent.postMessage(out, '*');
})();
</script></body></html>`;
writeFileSync(entry, HTML);

const facility = createMemoryFacility();
const manager = new M2Manager({ storageFacility: facility, port: 0, historyRoot });
await manager.init();
const server = new M2Server({ manager, shellAssetsDir: join(PKG, 'm2-assets') + '/', port: 0 });
const info = await server.listen();
manager.setServerState({ ok: true, port: info.port });
const res = await manager.present({ sessionId: SESSION, cwd: root, path: entry, title: '基线探针成果' });
const st = manager.state(SESSION);
const shellUrl = st.artifactUrl;
const artifactUrl = st.contentUrl || new URL('../' + st.artifact.entryName + '?wb-shell=1', shellUrl).href;
console.log(JSON.stringify({ worktree, presented: res && res.ok, shellOrigin: new URL(shellUrl).origin, artifactOrigin: new URL(artifactUrl).origin, sameOriginAtRest: new URL(shellUrl).origin === new URL(artifactUrl).origin, shellUrl, artifactUrl }));

const profile = mkdtempSync(join(tmpdir(), 'baseline-chrome-'));
const child = spawn(CHROME, ['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--disable-sync','--hide-scrollbars', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--window-size=1200,800', 'about:blank'], { stdio: 'ignore' });
let cdp = null;
try {
  const debugPort = await waitFor(() => { try { const n = Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').trim().split('\n')[0]); return n > 0 ? n : null; } catch { return null; } }, 20000, 'DevTools port', 100);
  const list = await waitFor(async () => { try { const r = await fetch(`http://127.0.0.1:${debugPort}/json/list`); const l = await r.json(); return l.find((t) => t.type === 'page') || null; } catch { return null; } }, 10000, 'page target', 100);
  cdp = await Cdp.open(list.webSocketDebuggerUrl);
  await cdp.enable();
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url: shellUrl });
  await waitFor(async () => { try { return await cdp.eval('document.readyState === "complete"'); } catch { return false; } }, 15000, 'shell page loaded', 100);
  await cdp.eval(`(() => { window.__originProbeResults = []; window.addEventListener('message', (e) => { if (e.data && e.data.__originProbe) window.__originProbeResults.push(e.data); }); const f = document.createElement('iframe'); f.id='probeFrame'; f.src=${JSON.stringify(artifactUrl)}; f.style.cssText='width:400px;height:200px'; document.body.appendChild(f); return 'injected'; })()`);
  const results = await waitFor(async () => { const r = await cdp.eval('JSON.stringify(window.__originProbeResults || [])'); const a = JSON.parse(r); return a.length ? a : null; }, 10000, 'artifact probe message', 100);
  const probe = results[0];
  console.log(JSON.stringify({ probe, verdict: probe.sameOrigin ? 'VULNERABLE(same-origin read succeeds)' : 'ISOLATED(read blocked: ' + probe.err + ')' }, null, 2));
  const passExpected = process.argv[2] ? probe.sameOrigin === true : probe.sameOrigin === false;
  console.log(passExpected ? 'BASELINE_EXPECTATION_MET' : 'BASELINE_EXPECTATION_FAILED');
  process.exitCode = passExpected ? 0 : 2;
} finally {
  try { cdp?.close(); } catch {}
  try { child.kill('SIGKILL'); } catch {}
  try { await server.dispose(); } catch {}
  try { await manager.dispose(); } catch {}
  try { rmSync(root, { recursive: true, force: true }); rmSync(historyRoot, { recursive: true, force: true }); rmSync(profile, { recursive: true, force: true }); } catch {}
}
