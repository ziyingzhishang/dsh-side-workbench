/* ==========================================================================
 * 共享案台 M1 · Host 半区
 *
 * 目前只有一件事：给探针 2 的页面标签一个同源外框 URL。
 * Client 只拿到 shellUrl；成果 fixture 由外框用相对地址再嵌一层。
 * ========================================================================== */

import { Probe2Server } from './server.js';

export const name = 'dsh-workbench';
export const inject = ['connection'];

const ROUTE = '/api/dsh-workbench/probe2/open';

export function apply(ctx) {
  const server = new Probe2Server();

  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    });

  const open = async () => {
    try {
      const info = await server.open();
      return json({ ok: true, url: info.shellUrl, fixtureUrl: info.fixtureUrl, port: info.port }, 200);
    } catch (err) {
      return json({ ok: false, error: err && err.message ? err.message : String(err) }, 500);
    }
  };

  // 官方约定：register 必须在服务就绪的 effect 内执行；返回的卸载函数先摘路由再关端口。
  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: ROUTE,
      methods: ['POST', 'GET', 'HEAD'],
      fetch: open,
      requestBody: 'buffered',
    });
    return () => {
      try { dispose?.(); } catch { /* 卸载期忽略 */ }
      void server.dispose();
    };
  }, 'dsh-workbench: probe 2 server lifecycle');
}
