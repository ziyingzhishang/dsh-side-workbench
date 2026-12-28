/**
 * R3-M0 PoC Host namespace: one unary `state` and one stream `watch`.
 */
import type { Context } from '@deepseek-ai/cordis';
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import type { PocState, PocWatchFrame, PocWatchRequest } from './types.js';
declare module '@deepseek-ai/cordis' {
    interface Context {
        /** Host PoC service key. */
        pocService: PocService;
    }
}
/** Host service backing the generated `ctx.remote.poc` namespace. */
export declare class PocService extends TypertRemoteService {
    static inject: string[];
    private rev;
    /**
     * @param ctx - owning Host context.
     */
    constructor(ctx: Context);
    /**
     * Return the current snapshot.
     * @returns the service snapshot.
     */
    state(): PocState;
    /**
     * Stream frames starting at the requested revision.
     * @param request - requested starting revision.
     * @param signal - cancellation owned by the Remote stream carrier.
     * @returns the frames.
     */
    watch(request: PocWatchRequest, signal: AbortSignal): AsyncIterable<PocWatchFrame>;
}
export default PocService;
