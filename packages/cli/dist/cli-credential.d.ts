import { deleteStoredApiToken, loadStoredApiToken } from './api-token-store.js';
import { saveCredentials, type SecretBackend, type StoreResolution, type StoredCredentials } from './store.js';
/**
 * Where a command's bearer comes from:
 * - `token-flag`: `--token`
 * - `env`: `KODY_API_TOKEN`
 * - `login`: the one saved CLI credential (`kody login` or `kody auth bootstrap`)
 */
type CliCredentialSource = 'token-flag' | 'env' | 'login';
/**
 * What the command does with the credential (for messages). Every purpose
 * uses the same precedence: `--token`, `KODY_API_TOKEN`, the saved credential.
 */
export type CliCredentialPurpose = 'call' | 'session' | 'mint';
export type CliCredentialCandidate = {
    source: CliCredentialSource;
    /** Bearer for token sources; `login` resolves its bearer when used. */
    token: string | null;
    /** Saved credential (`login` only). */
    login?: StoredCredentials;
};
export type CliCredential = CliCredentialCandidate & {
    purpose: CliCredentialPurpose;
    /** Other credentials that exist but lose to this one, in precedence order. */
    shadowed: Array<CliCredentialCandidate>;
};
export type ResolveCliCredentialInput = {
    tokenValues?: {
        token?: string;
    };
    env?: NodeJS.ProcessEnv;
    apiUrl?: string;
    mcpUrl?: string;
    /** When set, only a login for this org counts. */
    org?: string;
    purpose?: CliCredentialPurpose;
    apiTokenBackend?: SecretBackend;
    apiTokenResolution?: StoreResolution;
    loginBackend?: SecretBackend;
    /** Test seams. `loadApiToken` reads the pre-unification token slot. */
    loadApiToken?: typeof loadStoredApiToken;
    saveLogin?: typeof saveCredentials;
    deleteApiToken?: typeof deleteStoredApiToken;
    loadLogin?: (mcpUrl: string, org?: string) => StoredCredentials | null;
};
/** A `kody_at_…` saved the way `kody login` saves its device token. */
export declare function storedCredentialsFromApiToken(input: {
    mcpUrl: string;
    token: string;
    expiresAt: number | undefined;
    scopes: ReadonlyArray<string>;
    org?: string;
    apiUrl?: string;
    orgBinding?: 'org' | 'user';
}): StoredCredentials;
/**
 * Pick the credential a command uses. Every command goes through this, so
 * `kody whoami` reports the same credential `kody api` and the others send.
 * Returns null when nothing is stored (callers print the not-authenticated
 * guidance). The pick is remembered for error messages in this process.
 */
export declare function resolveCliCredential(input?: ResolveCliCredentialInput): CliCredential | null;
/** The credential the current command resolved last, if any. */
export declare function activeCliCredential(): CliCredential | null;
/** Forget the remembered pick (start of each `runCli`). */
export declare function resetActiveCliCredential(): void;
/** Remember a login bearer resolved after the fact (ensureOpenApiCredentials). */
export declare function noteActiveLoginCredential(input: {
    login: StoredCredentials;
    purpose?: CliCredentialPurpose;
}): void;
/** Short human label, e.g. "saved CLI credential (org acme)". */
export declare function describeCliCredential(candidate: CliCredentialCandidate): string;
/** Commands that use the resolved credential (for whoami/login notices). */
export declare const callPurposeCommands = "api, package, execute, context, daemon, dev, search, cloud execute, and git";
export declare const sessionPurposeCommands = "api, package, execute, context, daemon, dev, search, cloud execute, and git";
/**
 * Sentence for insufficient_scope errors naming the credential that was sent
 * (null when none was resolved in this process).
 */
export declare function credentialUsedNote(input: {
    credential: CliCredential | null;
    mintScopes: ReadonlyArray<string> | null;
    lifetime: 'short' | 'long';
}): string | null;
/** The saved credential expired and has no refresh token. */
export declare class SavedCredentialExpiredError extends Error {
    constructor(login: StoredCredentials);
}
/**
 * Sentence for 401 / rejected-token errors naming the credential that was sent
 * and the matching reauth path (null when none was resolved in this process).
 * Does not clear or switch credentials — only explains which source won.
 */
export declare function credentialRejectedNote(input: {
    credential: CliCredential | null;
    lifetime?: 'short' | 'long';
}): string | null;
export {};
