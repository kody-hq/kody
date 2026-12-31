export declare const defaultMcpUrl = "https://kody.codes/mcp";
/** Kody Open API origin; hosts CapabilityProxy for `execute --local`. */
export declare const defaultApiUrl = "https://api.kody.codes";
export declare const apiTokenEnvVar = "KODY_API_TOKEN";
export declare const defaultScopes: readonly ["openid", "profile", "email"];
/**
 * Scopes `execute --local` of saved packages needs together. Mirrors the
 * worker's `localExecuteOrgPermissions` (a worker test keeps them in sync).
 */
export declare const localExecuteScopes: readonly ["app:execute", "app:read", "email:read", "email:send", "integration:read", "integration:use", "job:execute", "job:read", "memory:read", "org:execute", "package:execute", "package:read", "secret:use"];
export declare const keyringService = "kody.codes";
/** Long enough to create an account and verify email mid-login. */
export declare const loginTimeoutMs: number;
export declare const accessTokenSkewMs = 60000;
export declare const cliName = "@kodycodes/cli";
export declare function cliClientMetadataUrl(mcpUrl: string): string;
export declare function cliRedirectUrl(port?: number): URL;
export declare function onboardingUrl(mcpUrl: string): string;
/** Whether a login OAuth bearer may be sent to this API origin. */
export declare function isPairedApiUrl(apiUrl?: string, mcpUrl?: string): boolean;
export declare function expectedPairedApiOrigin(mcpUrl: string): string;
