import { type SecretBackend, type StoreResolution } from './store.js';
/**
 * Scoped API token stored by `auth bootstrap` (ADR 0056) for
 * `execute --local`, Open API search/whoami, and token-auth cloud execute.
 * Separate from `kody login` OAuth credentials.
 */
export type StoredApiToken = {
    version: 1;
    apiUrl: string;
    token: string;
    tokenId: string;
    name?: string;
    scopes?: Array<string>;
    expiresAt?: string | null;
    maxExpiresAt?: string | null;
    createdVia?: string;
};
export declare function apiTokenFileStorePath(apiUrl: string, home?: string): string;
export declare function parseStoredApiToken(raw: string): StoredApiToken;
export declare function loadStoredApiToken(apiUrl?: string, backend?: SecretBackend, resolution?: StoreResolution): StoredApiToken | null;
export declare function saveStoredApiToken(credentials: StoredApiToken, backend?: SecretBackend, resolution?: StoreResolution): {
    backend: SecretBackend;
};
export declare function deleteStoredApiToken(apiUrl?: string, backend?: SecretBackend, resolution?: StoreResolution): {
    deleted: boolean;
    backend: SecretBackend;
};
