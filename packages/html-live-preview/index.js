/* ==========================================================================
 * @local/html-live-preview — Host 半区入口
 *
 * 职责只有两件：
 *   1. 持有 LivePreviewServer 单例（懒启动，首个注册才占端口）；
 *   2. 通过 ctx.connection.fetch.register 暴露 /api/html-live/resolve，
 *      供 Client 半区把「工作区文件绝对路径」换成「真实 origin 的预览 URL」。
 *
 * 为什么需要 Host 出面：Client 跑在浏览器里，无法自己 listen 端口；而预览
 * 需要真实 origin（见 lib/server.js 头部注释），所以只能由 Host 起服务、
 * 把 URL 交给 Client 塞进 iframe。
 * ========================================================================== */

import { LivePreviewServer } from './lib/server.js';

export const name = 'html-live-preview';

export const inject = ['connection'];

/** 对 Client 暴露的路由前缀（- 分隔而非 / 分段，与 profile 路由约定一致）。 */
const ROUTE_PREFIX = '/api/html-live';

export function apply(ctx) {
  const server = new LivePreviewServer();

  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    });

  /**
   * POST body: { path: string }
   * 返回: { ok, baseUrl, url, mountId, port }
   *
   * `path` 必须是工作区文件的绝对路径（Client 从
   * useResource('file', tab.contentId) 的 WorkspaceFileStat.absolutePath 取），
   * 是本服务唯一可读取的锚点；服务只挂载该文件所在目录。
   */
  const resolveHandler = async (request) => {
    let payload;
    try {
      payload = await request.json();
    } catch {
      return json({ ok: false, error: '请求体必须是 JSON' }, 400);
    }
    const path = payload && typeof payload.path === 'string' ? payload.path : '';
    if (path.length === 0) {
      return json({ ok: false, error: '缺少 path（需工作区文件绝对路径）' }, 400);
    }
    try {
      const result = await server.register(path);
      return json(result, 200);
    } catch (err) {
      return json({ ok: false, error: err && err.message ? err.message : String(err) }, 500);
    }
  };

  /** GET 版：同 resolve，用 ?path= 传参，便于手测与无 body 场景。 */
  const resolveGetHandler = async (request) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const path = url.searchParams.get('path') || '';
    if (path.length === 0) {
      return json({ ok: false, error: '缺少 path 查询参数' }, 400);
    }
    try {
      return json(await server.register(path), 200);
    } catch (err) {
      return json({ ok: false, error: err && err.message ? err.message : String(err) }, 500);
    }
  };

  /** 诊断面：服务状态（不含 token），便于确认端口是否已起。 */
  const statusHandler = async () => json({
    ok: true,
    running: server.server !== null,
    port: server.port,
    mounts: server.mounts.size,
  }, 200);

  /**
   * 同一 path 只能注册一次：分发层以 path 为键建表，第二次 register 同 path
   * 会让内部 effect 抛「duplicated route」并中断整个 effect 队列 —— 表现即
   * 路由只挂了一半（或全没挂），Client 侧只看到 404。
   * 故 POST 与 GET 合并为一条路由，由 handler 内按 method 分派。
   */
  const resolveRoute = async (request) => {
    const method = (request.method || 'GET').toUpperCase();
    return method === 'POST' ? resolveHandler(request) : resolveGetHandler(request);
  };

  /**
   * 路由注册放进 effect：官方约定 —— register 必须在服务就绪的 effect 内执行，
   * 其返回值即卸载函数；顶层裸调会留下无主路由。
   */
  ctx.effect(() => {
    const disposers = [
      ctx.connection.fetch.register({
        path: `${ROUTE_PREFIX}/resolve`,
        methods: ['POST', 'GET', 'HEAD'],
        fetch: resolveRoute,
        // 分发层契约：不声明会在 HTTP 层被 400 拒掉。
        requestBody: 'buffered',
      }),
      ctx.connection.fetch.register({
        path: `${ROUTE_PREFIX}/status`,
        methods: ['GET', 'HEAD'],
        fetch: statusHandler,
      }),
    ];

    // 卸载顺序：先摘路由（Client 不再能注册新 mount），再关端口。
    return () => {
      for (const dispose of disposers) {
        try { dispose?.(); } catch { /* 卸载期忽略 */ }
      }
      void server.dispose();
    };
  }, 'html-live-preview: server lifecycle');
}