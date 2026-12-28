/**
 * R3-M0 PoC Host namespace: one unary `state` and one stream `watch`.
 */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { PocState, PocWatchFrame, PocWatchRequest } from './types.js'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host PoC service key. */
    pocService: PocService
  }
}

/** Host service backing the generated `ctx.remote.poc` namespace. */
export class PocService extends TypertRemoteService {
  static inject = ['typert']

  private rev = 7

  /**
   * @param ctx - owning Host context.
   */
  constructor(ctx: Context) {
    super(ctx, 'pocService', { namespace: 'poc' })
  }

  /**
   * Return the current snapshot.
   * @returns the service snapshot.
   */
  @Remote('state')
  state(): PocState {
    return { rev: this.rev, note: 'hello-from-typert-poc' }
  }

  /**
   * Stream frames starting at the requested revision.
   * @param request - requested starting revision.
   * @param signal - cancellation owned by the Remote stream carrier.
   * @returns the frames.
   */
  @Remote({ mode: 'stream' })
  async *watch(request: PocWatchRequest, signal: AbortSignal): AsyncIterable<PocWatchFrame> {
    for (let rev = Math.max(request.since, this.rev); rev <= this.rev + 1; rev += 1) {
      if (signal.aborted) return
      await new Promise(resolve => setTimeout(resolve, 10))
      yield { rev, text: `tick-${rev}` }
    }
  }
}

export default PocService
