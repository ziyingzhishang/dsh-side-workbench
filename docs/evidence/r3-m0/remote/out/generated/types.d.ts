/** Snapshot returned by the unary `poc/state` call. */
export interface PocState {
    /** Monotonic revision of this PoC service. */
    readonly rev: number;
    /** Fixed greeting proving the Host implementation ran. */
    readonly note: string;
}
/** Request for the `poc/watch` stream. */
export interface PocWatchRequest {
    /** First revision the caller wants to observe. */
    readonly since: number;
}
/** One frame of the `poc/watch` stream. */
export interface PocWatchFrame {
    /** Revision of this frame. */
    readonly rev: number;
    /** Fixed frame text. */
    readonly text: string;
}
