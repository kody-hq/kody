/** The part of a child process the tracker needs. */
export type TrackedChild = {
    kill(signal?: NodeJS.Signals): boolean;
    once(event: 'close' | 'error', listener: () => void): unknown;
};
type SignalTarget = Pick<NodeJS.EventEmitter, 'on' | 'off' | 'listenerCount'>;
/**
 * Children that must not outlive this process. While any is running, SIGINT,
 * SIGTERM, SIGHUP and exit kill them all. A signal nobody else handles is
 * re-raised after that, so the default exit (130/143) still happens.
 */
export declare function createChildTracker(input?: {
    target?: SignalTarget;
    raise?: (signal: NodeJS.Signals) => void;
}): {
    track<Child extends TrackedChild>(child: Child): Child;
    killAll: () => void;
    readonly size: number;
};
export type ChildTracker = ReturnType<typeof createChildTracker>;
/** Process-wide tracker for short-lived helper children (Keychain reads). */
export declare const helperChildren: {
    track<Child extends TrackedChild>(child: Child): Child;
    killAll: () => void;
    readonly size: number;
};
export {};
