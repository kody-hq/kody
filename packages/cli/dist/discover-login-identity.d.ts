import type { LoginCallbackAccount } from './login-callback-page.js';
export type LoginIdentity = {
    org: string;
    account: LoginCallbackAccount;
    personId?: string;
};
/**
 * Resolve org + harmless account fields for a device `kody_at_` via
 * `GET /v1/me` (`metaGetCurrentUser`).
 */
export declare function discoverLoginIdentity(input: {
    mcpUrl: string;
    accessToken: string;
    apiUrl?: string;
    /** Org the login should bind. Sent as `?org=` so a team login is not the personal org. */
    org?: string;
    fetchFn?: typeof fetch;
}): Promise<LoginIdentity>;
