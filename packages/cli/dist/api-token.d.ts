import { loadStoredApiToken, type StoredApiToken } from './api-token-store.js';
import { type CliCredential } from './cli-credential.js';
import { expectedPairedApiOrigin, isPairedApiUrl } from './defaults.js';
export { expectedPairedApiOrigin, isPairedApiUrl };
import type { CliTokenLifetimeAlias } from './auth-bootstrap.js';
import type { SecretBackend, StoreResolution } from './store.js';
export type { CliTokenLifetimeAlias };
export type ResolveScopedApiTokenInput = {
    tokenValues?: {
        token?: string;
    };
    env?: NodeJS.ProcessEnv;
    apiUrl?: string;
    apiTokenBackend?: SecretBackend;
    apiTokenResolution?: StoreResolution;
    /** Test seam. */
    loadApiToken?: typeof loadStoredApiToken;
};
/**
 * Scoped Open API / CapabilityProxy token (`kody_at_…`). Same source for
 * local execute, remote execute, and Open API search/whoami.
 */
export declare function readApiToken(values?: {
    token?: string;
}, env?: NodeJS.ProcessEnv): string | null;
/**
 * Resolve a scoped API token without falling back to `kody login` OAuth.
 * Priority: `--token` / `KODY_API_TOKEN` → stored bootstrap/API token.
 */
export declare function resolveScopedApiToken(input?: ResolveScopedApiTokenInput): string | null;
/** True when the bearer looks like a minted Open API token (not MCP OAuth). */
export declare function isScopedApiToken(token: string): boolean;
/**
 * One generic not-authenticated message for missing or invalid auth (all
 * commands). Optional `purpose` names the command that failed.
 */
export declare function notAuthenticatedMessage(purpose?: string): string;
/**
 * 401 when a scoped `kody_at_…` was rejected. Names the credential this process
 * resolved when known; otherwise falls back to agent-first mint guidance.
 * Does not clear, switch, or broaden credentials — only explains the source.
 */
export declare function rejectedApiTokenMessage(detail?: string, credential?: CliCredential | null | undefined): string;
/**
 * CapabilityProxy refused the token outright (not a missing scope): one line
 * saying so, then one line with the command that fixes it.
 */
export declare function capabilityProxyForbiddenMessage(input: {
    code: string | null;
    serverMessage?: string | null;
}): string;
/**
 * Infer short|long from a stored token's absolute expiry. Tokens that can live
 * longer than the `short` absolute max are treated as `long` so
 * `insufficient_scope` hints remint with the same lifetime class.
 */
export declare function inferCliTokenLifetimeAlias(stored: Pick<StoredApiToken, 'expiresAt' | 'maxExpiresAt'> | null | undefined, nowMs?: number): CliTokenLifetimeAlias;
/** Lifetime hint from the stored API token for `apiUrl`, defaulting to short. */
export declare function currentStoredTokenLifetimeAlias(apiUrl?: string, nowMs?: number, loadApiToken?: typeof loadStoredApiToken): CliTokenLifetimeAlias;
/** 401 when CapabilityProxy rejected a non-`kody_at_` bearer (typically CLI OAuth). */
export declare function rejectedOauthBearerMessage(): string;
/** What an `insufficient_scope` error body says about the missing scope. */
export type InsufficientScopeDetails = {
    requiredScope: string | null;
    /** Full scope list for a replacement token (the caller's scopes plus the missing one). */
    mintScopes: Array<string> | null;
    /** Platform denial code, e.g. `credential_scope` or `missing_permission`. */
    denial: string | null;
};
export declare function readInsufficientScopeDetails(body: unknown): InsufficientScopeDetails;
/** `npx @kodycodes/cli auth bootstrap --lifetime short --scopes a,b` */
export declare function cliBootstrapScopesCommand(scopes: ReadonlyArray<string>, lifetimeFlags?: string | CliTokenLifetimeAlias): string;
/** `cliCredentialBootstrap({ lifetime: "short", scopes: ["a", "b"] })` */
export declare function cliBootstrapMintCall(scopes: ReadonlyArray<string>, lifetime?: Record<string, string | number> | CliTokenLifetimeAlias): string;
/**
 * A profile denial: the token's scopes passed but the profile chain it acts
 * as was not granted the permission. Older servers sent these as
 * `insufficient_scope` with `details.denial`, so both shapes are read. A new
 * token cannot fix it, so there is no mint hint.
 */
export declare function profileDenialMessage(input: {
    code: string | null;
    body: unknown;
    serverMessage?: string | null;
}): string | null;
export declare function insufficientScopeMessage(input: Partial<InsufficientScopeDetails> & {
    /** Scopes the CLI already knows the current token holds. */
    currentScopes?: ReadonlyArray<string> | null;
    /**
     * Lifetime class to preserve in remint hints. Defaults to `short` only
     * when unknown — pass the current token's inferred alias when available.
     */
    currentLifetime?: CliTokenLifetimeAlias | null;
    /** Credential that was sent; defaults to the one this process resolved. */
    credential?: CliCredential | null;
    /**
     * The denial came from local execute: widen the replacement scopes
     * to every local-execute scope so one remint covers the module graph.
     */
    localExecute?: boolean;
}): string;
export declare function featureDisabledMessage(): string;
export declare function requireApiToken(values?: {
    token?: string;
}, env?: NodeJS.ProcessEnv, purpose?: string, options?: Omit<ResolveScopedApiTokenInput, 'tokenValues' | 'env'>): string;
