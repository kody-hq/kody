import type { ensureFreshCredentials } from './auth.js';
import { type ResolveScopedApiTokenInput } from './api-token.js';
import type { SecretBackend } from './store.js';
/**
 * Bearer for CapabilityProxy / package-graph during local execute.
 *
 * Priority:
 * 1. `--token` / `KODY_API_TOKEN`
 * 2. Stored bootstrap/API token from `auth bootstrap --code`
 * 3. Fresh `kody login` OAuth access token (never printed)
 *
 * No under-the-hood `tokenCreate` exchange. Do not scavenge host MCP tokens
 * (ADR 0053).
 */
export declare function resolveLocalExecuteBearer(input: ResolveScopedApiTokenInput & {
    mcpUrl?: string;
    org?: string;
    backend?: SecretBackend;
    fetchFn?: typeof fetch;
    now?: number;
    purpose?: string;
    /** Test seam. */
    ensureCredentials?: typeof ensureFreshCredentials;
}): Promise<string>;
