// 离线验证 index.js 的 Cordis 装配：路由注册必须"每 path 唯一"。
// 根因背景：分发层以 path 为键建表，同一 path 再次 register 会让内部 effect
// 抛错并中断整个 effect 队列 —— 表现即路由全没挂上，Client 侧收到 404。
import { apply, inject, name } from './index.js';

let fail = 0;
const ok = (c, m) => { console.log((c ? '✅ ' : '❌ ') + m); if (!c) fail++; };

console.log('plugin.name =', name);
console.log('plugin.inject =', JSON.stringify(inject));

// 假 connection.fetch：复刻"同 path 重复注册即抛错"的分发层语义。
const routes = new Map();
const registered = [];
const connection = {
  fetch: {
    register(entry) {
      const key = entry.path;
      if (routes.has(key)) {
        throw new Error(`duplicated route for path ${key}`);
      }
      routes.set(key, entry);
      registered.push(entry);
      return () => { routes.delete(key); };
    },
  },
};

const ctx = {
  connection,
  effect(fn, label) {
    // 复刻 Cordis：effect 内异常会中断并上报。
    try {
      return fn();
    } catch (err) {
      throw new Error(`effect "${label}" 抛错: ${err.message}`);
    }
  },
};

try {
  apply(ctx);
} catch (err) {
  console.error('❌ apply() 抛错:', err && err.message);
  process.exit(1);
}

ok(registered.length > 0, `注册了 ${registered.length} 条路由`);
const paths = [...routes.keys()];
console.log('routes =', JSON.stringify(paths));

// ★ 核心回归：不允许同一 path 出现两条注册。
ok(new Set(registered.map((r) => r.path)).size === registered.length,
   '每个 path 只注册一次（无重复 path）');

const resolve = routes.get('/api/html-live/resolve');
ok(!!resolve, '/api/html-live/resolve 已挂载');
ok(!!resolve && ['POST', 'GET', 'HEAD'].every((m) => resolve.methods.includes(m)),
   `/resolve 同时接受 POST/GET/HEAD (实际 = ${JSON.stringify(resolve && resolve.methods)})`);
ok(!!resolve && resolve.requestBody === 'buffered',
   `/resolve 声明 requestBody=buffered (实际 = ${JSON.stringify(resolve && resolve.requestBody)})`);

const status = routes.get('/api/html-live/status');
ok(!!status, '/api/html-live/status 已挂载');

// 行为验证：同一 handler 必须能按 method 正确分派。
// POST 走 body 解析，这里只验证"POST 不被当成 GET 处理"。
if (resolve) {
  const postRes = await resolve.fetch(new Request('http://x/api/html-live/resolve', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  }));
  ok(postRes.status === 400, `POST 空 body → HTTP ${postRes.status} (期望 400)`);
  const getRes = await resolve.fetch(new Request('http://x/api/html-live/resolve'));
  ok(getRes.status === 400, `GET 无 path → HTTP ${getRes.status} (期望 400)`);
}

console.log('\n' + (fail === 0 ? '✅ 路由装配全部通过' : `❌ ${fail} 项失败`));
process.exit(fail === 0 ? 0 : 1);
