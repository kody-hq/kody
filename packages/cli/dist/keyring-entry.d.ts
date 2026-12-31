import { type ChildTracker, type TrackedChild } from './child-tracker.js';
/** Linux-only: require Secret Service. Ignored on macOS and Windows. */
export declare const secretServiceKeyringOptions: {
    readonly linux: {
        readonly store: "secret-service";
    };
};
/** The subset of `@napi-rs/keyring` `Entry` the CLI uses. */
export type KeyringEntry = {
    getPassword(): string | null;
    setPassword(value: string): void;
    deleteCredential(): boolean;
};
export declare const macSecurityPath = "/usr/bin/security";
/** A Keychain call slower than this is waiting on an approval dialog. */
export declare const keychainNoticeAfterMs = 1500;
/** `KODY_KEYCHAIN_TIMEOUT_MS`, or 2 minutes. */
export declare function keychainTimeoutMs(env?: NodeJS.ProcessEnv): number;
/** `security` was stopped because nobody answered the Keychain dialog. */
export declare class KeychainTimeoutError extends Error {
    constructor(input: {
        service: string;
        account: string;
        timeoutMs: number;
    });
}
type MacSecurityResult = {
    status: number | null;
    stdout: string;
    stderr: string;
};
export type MacSecurityRunner = (args: Array<string>) => MacSecurityResult;
export type MacSecurityAsyncRunner = (args: Array<string>) => Promise<MacSecurityResult>;
/** The part of a spawned `security` process the async runner reads. */
type SecurityChild = TrackedChild & {
    stdout: {
        on(event: 'data', listener: (chunk: Buffer) => void): unknown;
    } | null;
    stderr: {
        on(event: 'data', listener: (chunk: Buffer) => void): unknown;
    } | null;
    once(event: 'close', listener: (code: number | null) => void): unknown;
    once(event: 'error', listener: (error: Error) => void): unknown;
};
export type SpawnSecurity = (command: string, args: Array<string>, options: {
    stdio: ['ignore', 'pipe', 'pipe'];
}) => SecurityChild;
/** Schedules `run` after `ms`; returns a cancel function. */
export type KeychainClock = (run: () => void, ms: number) => () => void;
/**
 * Runs `security` without blocking the event loop, so it can say when it is
 * waiting on a Keychain dialog, give up after a timeout, and be killed when
 * this process is signalled.
 */
export declare function createMacSecurityAsyncRunner(input: {
    service: string;
    account: string;
    spawn?: SpawnSecurity;
    clock?: KeychainClock;
    notice?: (text: string) => void;
    timeoutMs?: number;
    children?: ChildTracker;
}): MacSecurityAsyncRunner;
/**
 * Parse `security find-generic-password -g` stderr: `password: "text"` when
 * every byte is printable ASCII, else `password: 0xHEX  "…"`. Unlike `-w`,
 * this cannot confuse a hex-looking secret with hex output.
 */
export declare function parseMacSecurityPassword(stderr: string): string | null;
/**
 * macOS login keychain through Apple's `/usr/bin/security` instead of an
 * in-process keychain call. The keychain trusts the program that asks, so
 * in-process reads count Kody.app, each node binary (terminal, npx, launchd
 * service) and each ad-hoc-signed node upgrade as a new requester and prompt
 * again. Every Kody process asks through the same Apple-signed `security`, so
 * one "Always Allow" covers all of them. Any process running as this user can
 * read the items through `security` without a prompt, the same as any script
 * run by the node binary that created them before.
 *
 * This blocking form gives up after `KODY_KEYCHAIN_TIMEOUT_MS` but cannot
 * print while it waits; use `createAsyncKeyringEntry` where a prompt is likely.
 */
export declare function createMacSecurityEntry(input: {
    service: string;
    account: string;
    /** Keychain file to use instead of the default search list (tests). */
    keychain?: string;
    run?: MacSecurityRunner;
}): KeyringEntry;
/** A keyring entry whose macOS calls never block the event loop. */
export type AsyncKeyringEntry = {
    getPassword(): Promise<string | null>;
    setPassword(value: string): Promise<void>;
};
export declare function createMacSecurityAsyncEntry(input: {
    service: string;
    account: string;
    keychain?: string;
    run?: MacSecurityAsyncRunner;
}): AsyncKeyringEntry;
/**
 * The OS keyring entry for one CLI secret (`kody.codes` service). On macOS this
 * blocking form gives up after `KODY_KEYCHAIN_TIMEOUT_MS` but cannot print
 * while it waits; machine-key reads use `createAsyncKeyringEntry`.
 */
export declare function createKeyringEntry(account: string, platform?: NodeJS.Platform): KeyringEntry;
/**
 * The OS keyring entry for one CLI secret, for callers that can wait: on
 * macOS it prints a notice while a Keychain dialog is pending, times out, and
 * stops `security` when this process is signalled.
 */
export declare function createAsyncKeyringEntry(account: string, platform?: NodeJS.Platform): AsyncKeyringEntry;
export {};
