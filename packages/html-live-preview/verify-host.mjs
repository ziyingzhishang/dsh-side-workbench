// 离线验证 Host 半区：真实启动 LivePreviewServer，验证 token-路径段方案。
import { LivePreviewServer } from './lib/server.js';

const FILE = process.argv[2];
if (!FILE) { console.error('用法: node verify-host.mjs <绝对路径.html>'); process.exit(1); }

const server = new LivePreviewServer();
let fail = 0;
const ok = (c, m) => { console.log((c ? '✅ ' : '❌ ') + m); if (!c) fail++; };

// M0 金断言：逐字锁定当前被 DSH Desktop（dsh-app 协议）和本机回环 GUI
// 嵌入所需的 frame-ancestors。收紧或放宽这条策略都需要有意识地改这里。
const FRAME_ANCESTORS = "frame-ancestors 'self' http://127.0.0.1:* http://localhost:* dsh-app: dsh-app://app dsh-app://shell";

try {
  const r = await server.register(FILE);
  console.log('register →', r.url);
  ok(r && r.ok === true, 'register ok=true');
  ok(/^http:\/\/127\.0\.0\.1:\d+\/m\/[a-f0-9]{16}\/[a-f0-9]{32}\//.test(r.url),
     'URL 形如 /m/<mountId>/<token>/<file>（token 在路径段）');
  // 首选端口被在跑的 GUI 占用时会顺延 —— 这是设计内行为，不应判失败；
  // 顺延时必须给出 stableOrigin=false 的显式信号（origin 变化会丢 localStorage）。
  const onPreferred = r.port === 39417;
  ok(onPreferred || r.stableOrigin === false,
     `端口 ${r.port}${onPreferred ? ' = 首选 39417（origin 跨重启稳定）' : '：首选端口被占用已顺延，且已标记 stableOrigin=false'}`);

  // 主文档
  const res = await fetch(r.url);
  ok(res.ok, `主文档 GET → HTTP ${res.status}`);
  const html = await res.text();
  ok(html.includes('HLP 自检'), '主文档内容正确');
  const csp = res.headers.get('content-security-policy') || '';
  ok(csp === FRAME_ANCESTORS, `frame-ancestors 金断言逐字相符: ${JSON.stringify(csp)}`);
  ok(res.headers.get('x-content-type-options') === 'nosniff', '响应带 X-Content-Type-Options: nosniff');
  ok(res.headers.get('referrer-policy') === 'no-referrer', '响应带 Referrer-Policy: no-referrer');

  // ★ 核心：相对子资源（浏览器解析 ./data.json 会保留 token 路径段）
  const dataUrl = new URL('./data.json', r.url).href;
  const dres = await fetch(dataUrl);
  ok(dres.ok, `相对子资源 ./data.json → HTTP ${dres.status}（token 随路径自动携带）`);
  ok(dataUrl.includes('/' + server.token + '/'), '子资源 URL 自动包含 token 段');
  if (dres.ok) {
    const j = await dres.json();
    ok(j && j.hello === 'hlp', `子资源 JSON 内容正确: ${JSON.stringify(j)}`);
  }

  // ★ ESM 模块（浏览器 import './esm.js' 同样保留 token）
  const esmUrl = new URL('./esm.js', r.url).href;
  const eres = await fetch(esmUrl);
  ok(eres.ok, `ESM 模块 ./esm.js → HTTP ${eres.status}`);
  const ctype = eres.headers.get('content-type') || '';
  ok(ctype.includes('javascript'), `ESM Content-Type 正确: ${ctype}`);

  // 无 token 应拒绝
  const noToken = r.url.replace('/' + server.token, '');
  const nres = await fetch(noToken);
  ok(nres.status === 403, `无 token 拒绝 (HTTP ${nres.status})`);

  // 错误 token 应拒绝
  const badToken = r.url.replace('/' + server.token, '/' + 'f'.repeat(32));
  const bres = await fetch(badToken);
  ok(bres.status === 403, `错误 token 拒绝 (HTTP ${bres.status})`);

  // 目录逃逸应拒绝
  const esc = r.url.replace(/\/[^/]*$/, '/../../../../etc/hosts');
  const ores = await fetch(esc);
  ok(ores.status === 403 || ores.status === 404, `目录逃逸被拒 (HTTP ${ores.status})`);
} catch (e) {
  console.error('❌ 异常:', e && e.message);
  fail++;
} finally {
  await server.dispose();
}

console.log('\n' + (fail === 0 ? '✅ Host 半区全部通过' : `❌ ${fail} 项失败`));
process.exit(fail === 0 ? 0 : 1);
