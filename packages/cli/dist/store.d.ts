export { secretServiceKeyringOptions } from './keyring-entry.js';
/**
 * Per-org OAuth credentials used by login / MCP / local-execute Bearer.
 * `org` is the bound organization slug (ADR 0064). Legacy single-org payloads
 * may omit it until silent migration discovers the slug via metaGetCurrentUser.
 * Remove when: the CLI drops support for pre-ADR 0064 credential stores in a major release.
 */
export type StoredCredentials = {
    version: 1;
    mcpUrl: string;
    /** Organization slug this grant is bound to. */
    org?: string;
    resource: string;
    authorizationServerUrl: string;
    clientId: string;
    clientSecret?: string;
    accessToken: string;
    refreshToken?: string;
    tokenType: string;
    expiresAt?: number;
    scope?: string;
    /** API origin a saved `kody_at_…` was minted for (`auth bootstrap --api-url`). */
    apiUrl?: string;
    /** Token org binding (`user` covers any org the user belongs to via `?org=`). */
    orgBinding?: 'org' | 'user';
    /** Saved by `kody auth oidc`: how to exchange again when the token expires. */
    oidc?: StoredOidcExchange;
};
/** A CI OIDC exchange the CLI can repeat instead of using a refresh token. */
export type StoredOidcExchange = {
    profile: string;
    apiUrl: string;
    /** `github-actions` re-requests a GitHub ID token; `manual` cannot. */
    source: 'github-actions' | 'manual';
};
/** On-disk / keychain envelope for one or more org logins (keyed per API host). */
export type MultiOrgCredentialStore = {
    version: 2;
    mcpUrl: string;
    /**
     * Normalized API origin this store belongs to.
     * Permanent: older single-host files omit apiUrl and are treated as production.
     */
    apiUrl?: string;
    /**
     * Active org slug; null while a legacy v1 session awaits slug discovery.
     * Remove when: the CLI drops support for pre-ADR 0064 credential stores in a major release.
     */
    activeOrg: string | null;
    /** Org slug → credentials (without version/mcpUrl envelope fields). */
    orgs: Record<string, OrgCredentialRecord>;
    /**
     * Legacy single-org tokens waiting for an org slug. At most one. Cleared
     * once metaGetCurrentUser (or login --org) promotes them into `orgs`.
     * Remove when: the CLI drops support for pre-ADR 0064 credential stores in a major release.
     */
    pending?: OrgCredentialRecord;
};
type OrgCredentialRecord = {
    org?: string;
    resource: string;
    authorizationServerUrl: string;
    clientId: string;
    clientSecret?: string;
    accessToken: string;
    refreshToken?: string;
    tokenType: string;
    expiresAt?: number;
    scope?: string;
    apiUrl?: string;
    orgBinding?: 'org' | 'user';
    oidc?: StoredOidcExchange;
};
export declare const legacyCredentialAccount = "legacy";
type AccountIdentity = {
    id: string;
    username?: string;
};
export declare function withOwningCredentialAccount<T>(credentials: StoredCredentials, work: () => T): T;
export declare function withCredentialAccount<T>(account: string, work: () => T): T;
export declare function hasCredentialAccountSelection(): boolean;
export type SecretBackend = {
    kind: 'keyring' | 'file';
    path?: string;
    get(): string | null;
    set(value: string): void;
    delete(): boolean;
};
export type StoreResolution = {
    createKeyring?: (mcpUrl: string) => SecretBackend;
    fileStorePath?: (mcpUrl: string) => string;
};
export declare function accountForMcpUrl(mcpUrl: string, apiUrl?: string): string;
export declare function fileStorePath(mcpUrl: string, home?: string, apiUrl?: string): string;
/** The CLI's per-user config directory (credentials, execution-context policy). */
export declare function cliConfigDir(home?: string): string;
export declare function createFileBackend(path: string): SecretBackend;
export declare function createKeyringBackend(mcpUrl: string): SecretBackend;
/**
 * `KODY_CLI_CREDENTIAL_STORE=file` skips the OS keyring. The keyring is per
 * OS user, not per HOME/APPDATA, so CLI tests set this to keep saved
 * credentials inside their temp config dir.
 */
export declare function fileCredentialStoreForced(env?: NodeJS.ProcessEnv): boolean;
export declare function resolveBackend(mcpUrl: string, preferred?: SecretBackend, resolution?: StoreResolution): SecretBackend;
/** Parse v1 single-org or v2 multi-org JSON from the credential backend. */
export declare function parseCredentialStore(raw: string, fallbackMcpUrl?: string, fallbackApiUrl?: string): MultiOrgCredentialStore;
/**
 * Silent offline migration: wrap a v1 single-org payload as a multi-org store.
 * When `org` is already known, it becomes the active org; otherwise tokens sit
 * in `pending` until metaGetCurrentUser (or login) supplies the slug.
 */
export declare function migrateV1ToMultiOrg(credentials: StoredCredentials): MultiOrgCredentialStore;
/** @deprecated Prefer parseCredentialStore; kept for tests and callers that expect v1. */
export declare function parseCredentials(raw: string): StoredCredentials;
export declare function loadCredentialStore(mcpUrl?: string, backend?: SecretBackend, resolution?: StoreResolution, options?: {
    apiUrl?: string;
}): MultiOrgCredentialStore | null;
export type ListedAccount = {
    key: string;
    username?: string;
    active: boolean;
};
export declare function listStoredAccounts(mcpUrl: string, backend?: SecretBackend, resolution?: StoreResolution, options?: {
    apiUrl?: string;
}): Array<ListedAccount>;
export declare function credentialAccountForPerson(mcpUrl: string, apiUrl: string, personId: string): string | undefined;
export declare function credentialAccountKey(mcpUrl: string, apiUrl: string, selector?: string): string;
export declare function setActiveCredentialAccount(mcpUrl: string, apiUrl: string, key: string, resolution?: StoreResolution): void;
/**
 * Resolve one org's credentials. Precedence for which org: explicit `org`
 * option, else the store's active org, else the sole pending legacy session.
 * Remove when: the CLI drops support for pre-ADR 0064 credential stores in a major release.
 */
export declare function loadCredentials(mcpUrl?: string, backend?: SecretBackend, resolution?: StoreResolution, options?: {
    org?: string;
    allowUserOwnedFallback?: boolean;
    apiUrl?: string;
}): StoredCredentials | null;
/**
 * Legacy pending session only (not the active named org).
 * Remove when: the CLI drops support for pre-ADR 0064 credential stores in a major release.
 */
export declare function loadPendingCredentials(mcpUrl?: string, backend?: SecretBackend, resolution?: StoreResolution, options?: {
    apiUrl?: string;
}): StoredCredentials | null;
/**
 * Upsert one org's credentials. Replaces that org's prior tokens when the slug
 * already exists; leaves other orgs untouched.
 *
 * `activate` (default true) makes the saved org active — used by `kody login`.
 * Pass `activate: false` for token refresh so a one-shot `--org` / `KODY_ORG`
 * refresh does not steal the active org from `kody org use`.
 */
export declare function saveCredentials(credentials: StoredCredentials, backend?: SecretBackend, resolution?: StoreResolution, options?: Parameters<typeof saveCredentialsLocked>[3]): {
    backend: SecretBackend;
};
declare function saveCredentialsLocked(credentials: StoredCredentials, backend?: SecretBackend, resolution?: StoreResolution, options?: {
    activate?: boolean;
    apiUrl?: string;
    identity?: AccountIdentity;
    legacyIdentity?: AccountIdentity;
    activateAccount?: boolean;
}): {
    backend: SecretBackend;
};
export declare function saveInteractiveLogin(credentials: StoredCredentials, input: {
    apiUrl: string;
    identity?: AccountIdentity;
    legacyIdentity?: AccountIdentity;
    requireNewAccount?: boolean;
    validateDestination?: (store: MultiOrgCredentialStore | undefined) => void;
    backend?: SecretBackend;
    resolution?: StoreResolution;
}): {
    backend: SecretBackend;
};
/**
 * Promote pending legacy tokens into `orgs[slug]`.
 * Never overwrites an existing named login (a fresh `kody login` wins), and
 * never steals `activeOrg` away from an already-active named org.
 * Remove when: the CLI drops support for pre-ADR 0064 credential stores in a major release.
 */
export declare function promotePendingOrg(mcpUrl: string, org: string, backend?: SecretBackend, resolution?: StoreResolution, options?: {
    apiUrl?: string;
}): MultiOrgCredentialStore | null;
export declare function setActiveOrg(mcpUrl: string, org: string, backend?: SecretBackend, resolution?: StoreResolution, options?: {
    apiUrl?: string;
}): MultiOrgCredentialStore;
export type ListedOrg = {
    slug: string;
    active: boolean;
    /**
     * True when this row is the unresolved legacy session (no slug yet).
     * Remove when: the CLI drops support for pre-ADR 0064 credential stores in a major release.
     */
    pending?: boolean;
};
/** Local-only listing for help / `org list` (no network). */
export declare function listStoredOrgs(mcpUrl?: string, backend?: SecretBackend, resolution?: StoreResolution, options?: {
    apiUrl?: string;
}): Array<ListedOrg>;
export declare function deleteCredentials(mcpUrl?: string, backend?: SecretBackend, resolution?: StoreResolution, options?: {
    org?: string;
    apiUrl?: string;
}): {
    deleted: boolean;
    backend: SecretBackend;
    remaining: number;
};
