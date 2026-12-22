export const name = 'm2b-preflight-probe'
export const inject = ['sessions', 'connection']
export function apply(ctx) {
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/m2b-preflight/session',
    methods: ['GET', 'HEAD'],
    fetch(request) {
      const url = new URL(request.url, 'http://127.0.0.1')
      const id = url.searchParams.get('id') || ''
      const session = id ? ctx.sessions.get(id) : undefined
      return new Response(JSON.stringify({
        ok: true,
        found: Boolean(session),
        sessionId: session?.id || null,
        cwd: session?.header?.cwd || null,
        headerKeys: session?.header ? Object.keys(session.header) : [],
      }), { status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })
    },
  }), 'm2b-preflight-probe: host route')
}
