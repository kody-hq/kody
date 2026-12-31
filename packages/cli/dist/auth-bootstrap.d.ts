import type { StoredApiToken } from './api-token-store.js';
import { type SecretBackend, type StoreResolution } from './store.js';
/** ADR 0056 idle / absolute lifetime caps (seconds). */
export declare const cliTokenLifetimePolicy: {
    readonly minIdleTtlSeconds: 60;
    /** Idle timeout at most 14 days. */
    readonly maxIdleTtlSeconds: number;
    /** Absolute lifetime at most 3 months. */
    readonly maxMaxLifetimeSeconds: number;
};
/**
 * Input aliases for required token lifetimes. Sugar only: never stored on the
 * token. `short` suits single-task agents; `long` is the policy maximum.
 */
export declare const cliTokenLifetimeAliases: {
    readonly short: {
        readonly idleTtlSeconds: number;
        readonly maxLifetimeSeconds: number;
    };
    readonly long: {
        readonly idleTtlSeconds: number;
        readonly maxLifetimeSeconds: number;
    };
};
export type CliTokenLifetimeAlias = keyof typeof cliTokenLifetimeAliases;
/**
 * Resolved lifetime for redeem. Alias form keeps the label only for the
 * redeem JSON body (`lifetime`); explicit form sends idle/max seconds.
 * Neither label nor alias is persisted with the stored API token.
 */
export type ResolvedCliTokenLifetime = {
    kind: 'alias';
    lifetime: CliTokenLifetimeAlias;
    idleTtlSeconds: number;
    maxLifetimeSeconds: number;
} | {
    kind: 'explicit';
    idleTtlSeconds: number;
    maxLifetimeSeconds: number;
};
export type BootstrapRedeemResponse = {
    token: string;
    token_type?: string;
    id: string;
    name?: string | null;
    scopes?: Array<string>;
    status?: string;
    idle_ttl_seconds?: number;
    expires_at?: string | null;
    max_expires_at?: string | null;
    created_via?: string;
    login_org?: {
        slug: string;
    } | null;
    user_id?: string;
    org_binding?: 'org' | 'user';
};
type BootstrapRedeemRequestBody = {
    code: string;
} | {
    code: string;
    lifetime: CliTokenLifetimeAlias;
} | {
    code: string;
    idle_ttl_seconds: number;
    max_lifetime_seconds: number;
};
export declare function parseCliBootstrapCode(value: string): {
    codeId: string;
    secret: string;
} | null;
export declare function assertCliBootstrapCode(code: string): string;
/** Exact CLI flag syntax for a missing lifetime (ADR 0056). */
export declare function cliTokenLifetimeMissingError(): string;
/**
 * Resolve a required lifetime choice. Aliases expand to idle/max seconds for
 * validation; the redeem body still sends the alias or explicit seconds only.
 */
export declare function resolveCliTokenLifetime(input: {
    lifetime?: string | null;
    idleTtlSeconds?: number;
    maxLifetimeSeconds?: number;
}): ResolvedCliTokenLifetime;
/** Build the redeem JSON body (alias or explicit seconds — never both). */
export declare function bootstrapRedeemRequestBody(code: string, lifetime: ResolvedCliTokenLifetime): BootstrapRedeemRequestBody;
/** Parse a CLI `--idle-ttl-seconds` / `--max-lifetime-seconds` string flag. */
export declare function parseCliLifetimeSecondsFlag(raw: string | undefined, flag: '--idle-ttl-seconds' | '--max-lifetime-seconds'): number | undefined;
/**
 * Lifetime for redeem after a successful mint. Trusts the server's clamped
 * idle/max seconds (may be below CLI flag mins, or max below the requested
 * idle). Only coerces idle down when max < idle so the pair stays consistent.
 */
export declare function resolveMintedRedeemLifetime(minted: {
    idle_ttl_seconds: number;
    max_lifetime_seconds: number;
}): Extract<ResolvedCliTokenLifetime, {
    kind: 'explicit';
}>;
/**
 * POST /v1/tokens/bootstrap/redeem with JSON `{ code, lifetime }` or
 * `{ code, idle_ttl_seconds, max_lifetime_seconds }` and **no** Authorization
 * header (ADR 0056). Returns the minted `kody_at_…` once.
 *
 * Pass `trustedMintLifetime` after cliCredentialBootstrap so server-clamped
 * seconds are redeemed without re-applying CLI flag mins (max may be below
 * the requested idle or below `--idle-ttl-seconds` minimum).
 */
export declare function redeemBootstrapCode(input: {
    code: string;
    lifetime?: string | null;
    idleTtlSeconds?: number;
    maxLifetimeSeconds?: number;
    trustedMintLifetime?: {
        idle_ttl_seconds: number;
        max_lifetime_seconds: number;
    };
    apiUrl?: string;
    fetchFn?: typeof fetch;
}): Promise<BootstrapRedeemResponse>;
/**
 * Redeem a one-shot `kody_bc_…` and persist the resulting API token for
 * `execute --local`. Never returns the token string to callers that print
 * success output — use `stored.tokenId` / backend kind only.
 */
export declare function authBootstrap(input: {
    code: string;
    lifetime?: string | null;
    idleTtlSeconds?: number;
    maxLifetimeSeconds?: number;
    apiUrl?: string;
    mcpUrl?: string;
    fetchFn?: typeof fetch;
    backend?: SecretBackend;
    resolution?: StoreResolution;
}): Promise<{
    stored: StoredApiToken;
    backendKind: SecretBackend['kind'];
    backendPath?: string;
}>;
export declare const cliCredentialBootstrapOperationId = "cliCredentialBootstrap";
/**
 * Parse `--scopes`. Comma- or space-separated, deduped, order kept. The list
 * replaces cliCredentialBootstrap's default scopes; the server validates names.
 */
export declare function parseCliScopesFlag(raw: string | undefined): Array<string> | undefined;
export declare function bootstrapMintLifetimeFields(lifetime: ResolvedCliTokenLifetime): Record<string, string | number>;
/**
 * Mint a bootstrap code with explicit `scopes` through the caller's current
 * Kody credential, then redeem and store it like `authBootstrap`. Redeems with
 * the minted idle/max seconds because the server may clamp the max lifetime to
 * a parent API token's remaining lifetime — those values must not be
 * re-validated as CLI lifetime flags (which would burn the one-shot code).
 */
export declare function authBootstrapWithScopes(input: {
    scopes: ReadonlyArray<string>;
    lifetime: ResolvedCliTokenLifetime;
    mint: (params: Record<string, unknown>) => Promise<unknown>;
    /** `--org` the mint targeted, if any. */
    org?: string;
    apiUrl?: string;
    mcpUrl?: string;
    fetchFn?: typeof fetch;
    backend?: SecretBackend;
    resolution?: StoreResolution;
}): Promise<Awaited<ReturnType<typeof authBootstrap>>>;
export {};
