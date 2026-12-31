import { type LoginIdentity } from './discover-login-identity.js';
import { type LoginCallbackAccount } from './login-callback-page.js';
import { type SecretBackend, type StoreResolution, type StoredCredentials } from './store.js';
export type LoginOptions = {
    mcpUrl?: string;
    /** Organization slug. Omit to let the server bind the sole or signup org. */
    org?: string;
    openBrowser?: boolean;
    backend?: SecretBackend;
    resolution?: StoreResolution;
    timeoutMs?: number;
    now?: () => number;
    fetchFn?: typeof fetch;
    /**
     * Called with the sign-in URL every time, before the browser is opened, so
     * the CLI can always print it as a fallback.
     */
    onAuthorizationUrl?: (url: URL) => void;
    /**
     * Called after trying to open the browser. `opened` is false when the
     * system opener failed, so the CLI can tell the user to use the printed URL.
     */
    onBrowserOpenResult?: (result: {
        opened: boolean;
    }) => void;
    /** Test seam for opening the browser. Defaults to {@link openUrl}. */
    openUrlFn?: (url: string) => Promise<boolean>;
    /** Test seam: platform used for the fix steps in folder errors. */
    platform?: NodeJS.Platform;
    /**
     * Test seam: resolve org + account after the code exchange so the localhost
     * callback page can show them (and multi-org storage can name the login).
     * Defaults to `metaGetCurrentUser` via {@link discoverLoginIdentity}.
     */
    /** Open API origin that mints the device token. Defaults to the paired API. */
    apiUrl?: string;
    /** Device token lifetime. Defaults to long (interactive login). */
    lifetime?: 'short' | 'long';
    addAccount?: boolean;
    discoverIdentity?: (input: {
        mcpUrl: string;
        accessToken: string;
        apiUrl?: string;
        org?: string;
        fetchFn?: typeof fetch;
    }) => Promise<LoginIdentity>;
};
export declare function isAccessTokenExpired(credentials: StoredCredentials, now?: number): boolean;
export declare function credentialsFromTokens(input: {
    mcpUrl: string;
    resource: string;
    authorizationServerUrl: string;
    client: {
        client_id: string;
        client_secret?: string;
    };
    tokens: {
        access_token: string;
        token_type?: string;
        refresh_token?: string;
        expires_in?: number;
        scope?: string;
    };
    previous?: StoredCredentials;
    org?: string;
    now?: number;
}): StoredCredentials;
export declare function refreshStoredCredentials(input: Parameters<typeof refreshCredentialsForAccount>[0]): Promise<StoredCredentials>;
declare function refreshCredentialsForAccount(input: {
    credentials: StoredCredentials;
    org?: string;
    backend?: SecretBackend;
    resolution?: StoreResolution;
    now?: number;
    fetchFn?: typeof fetch;
    apiUrl?: string;
}): Promise<StoredCredentials>;
/**
 * Finish silent v1→multi-org migration when a pending session has no slug yet.
 * Best-effort: failures leave pending in place so commands still work.
 */
export declare function resolvePendingOrgSlug(input: {
    mcpUrl?: string;
    apiUrl?: string;
    backend?: SecretBackend;
    resolution?: StoreResolution;
    now?: number;
    fetchFn?: typeof fetch;
    discoverOrg?: (input: {
        mcpUrl: string;
        accessToken: string;
        fetchFn?: typeof fetch;
    }) => Promise<string>;
}): Promise<string | null>;
export declare function ensureFreshCredentials(input: {
    mcpUrl?: string;
    apiUrl?: string;
    org?: string;
    allowUserOwnedFallback?: boolean;
    backend?: SecretBackend;
    resolution?: StoreResolution;
    now?: number;
    fetchFn?: typeof fetch;
    discoverOrg?: (input: {
        mcpUrl: string;
        accessToken: string;
        fetchFn?: typeof fetch;
    }) => Promise<string>;
}): Promise<StoredCredentials>;
/**
 * Credentials for Open API calls. A still-valid OAuth access token is exchanged
 * for a device `kody_at_` immediately — Open API routes reject MCP OAuth.
 * Local execute keeps {@link ensureFreshCredentials} so an unexpired OAuth
 * session can still reach the local-execute routes that allow it.
 */
export declare function ensureOpenApiCredentials(input: Parameters<typeof ensureFreshCredentials>[0]): Promise<StoredCredentials>;
export declare function login(options?: LoginOptions): Promise<{
    credentials: StoredCredentials;
    authorizationUrl: URL;
    backendKind: 'keyring' | 'file';
    backendPath?: string;
    org?: string;
    account?: LoginCallbackAccount;
}>;
export type DeviceLoginPrompt = {
    userCode: string;
    verificationUri: string;
    verificationUriComplete?: string;
    expiresIn: number;
};
export type DeviceLoginOptions = Omit<LoginOptions, 'openBrowser' | 'onAuthorizationUrl' | 'onBrowserOpenResult' | 'openUrlFn'> & {
    /** Called once with the code and URLs the person must open elsewhere. */
    onDeviceCode?: (prompt: DeviceLoginPrompt) => void;
    /** Test seam for the poll wait. */
    sleep?: (ms: number) => Promise<void>;
};
/**
 * `kody login --device`: OAuth 2.0 Device Authorization Grant (RFC 8628,
 * ADR 0082) for machines whose browser cannot reach the localhost callback.
 * The result is stored exactly like the browser flow (device API token).
 */
export declare function loginWithDevice(options?: DeviceLoginOptions): Promise<{
    credentials: StoredCredentials;
    backendKind: 'keyring' | 'file';
    backendPath?: string;
    org?: string;
    account?: LoginCallbackAccount;
}>;
/** Names a `kody login` token after this machine so Local reads can say which device read. */
export declare function deviceTokenName(host?: string): string;
export {};
