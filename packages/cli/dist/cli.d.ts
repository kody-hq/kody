import { deleteStoredApiToken, loadStoredApiToken } from './api-token-store.js';
import { type CredentialCallMapInput } from './credential-call-map.js';
import { type RateLimit } from './rate-limit.js';
export { readApiToken, requireApiToken as resolveApiToken, resolveScopedApiToken, } from './api-token.js';
export { publishCliExitCode, publishRefusalMessage } from './publish-exit.js';
export { resolveLocalExecuteBearer } from './local-execute-auth.js';
export { requestDesktopGrant } from './desktop-auth.js';
export { authBootstrap, authBootstrapWithScopes, bootstrapRedeemRequestBody, cliTokenLifetimeAliases, cliTokenLifetimeMissingError, cliTokenLifetimePolicy, parseCliLifetimeSecondsFlag, parseCliScopesFlag, redeemBootstrapCode, resolveCliTokenLifetime, } from './auth-bootstrap.js';
export type CommandName = 'login' | 'logout' | 'org' | 'account' | 'status' | 'auth' | 'git-credential' | 'whoami' | 'search' | 'api' | 'package' | 'execute' | 'dev' | 'preview' | 'app' | 'chat' | 'billing' | 'install' | 'skill' | 'help' | 'version' | 'context' | 'chain' | 'daemon' | 'connect' | 'update' | 'secret' | 'run';
/** Where one CLI invocation talks to: resolved once and shared by every command. */
export type CliDestination = {
    mcpUrl: string;
    apiUrl: string;
};
export declare function resolveCliDestination(values: {
    'mcp-url'?: unknown;
    'api-url'?: unknown;
}, env?: NodeJS.ProcessEnv): CliDestination;
/**
 * `--api-url`, then `KODY_API_URL`, then the Open API host paired with
 * `mcpUrl` when given (a PR preview's `-api` host), then production.
 */
export declare function apiUrlFrom(values: {
    apiUrl?: string;
}, env?: NodeJS.ProcessEnv, mcpUrl?: string): string;
declare function parseKnown(args: Array<string>): {
    values: {
        [longOption: string]: string | boolean | undefined;
    } & {
        unread?: string | boolean | undefined;
        'audio-layout'?: string | boolean | undefined;
        'original-date'?: string | boolean | undefined;
        'original-source'?: string | boolean | undefined;
        'cues-file'?: string | boolean | undefined;
        'source-stream'?: string | boolean | undefined;
        'voice-target'?: (string | boolean)[] | undefined;
        thread?: string | boolean | undefined;
        sequence?: string | boolean | undefined;
        after?: string | boolean | undefined;
        before?: string | boolean | undefined;
        from?: string | boolean | undefined;
        once?: string | boolean | undefined;
        notifications?: string | boolean | undefined;
        'include-trust'?: string | boolean | undefined;
        'wait-ms'?: string | boolean | undefined;
        'client-id'?: string | boolean | undefined;
        'reply-to'?: string | boolean | undefined;
        attachment?: (string | boolean)[] | undefined;
        'mention-bot'?: (string | boolean)[] | undefined;
        to?: string | boolean | undefined;
        'to-participant'?: string | boolean | undefined;
        choice?: (string | boolean)[] | undefined;
        approval?: string | boolean | undefined;
        final?: string | boolean | undefined;
        remove?: string | boolean | undefined;
        'media-type'?: string | boolean | undefined;
        account?: string | boolean | undefined;
        desktop?: string | boolean | undefined;
        help?: string | boolean | undefined;
        version?: string | boolean | undefined;
        json?: string | boolean | undefined;
        'mcp-url'?: string | boolean | undefined;
        entity?: string | boolean | undefined;
        domain?: string | boolean | undefined;
        limit?: string | boolean | undefined;
        code?: string | boolean | undefined;
        file?: string | boolean | undefined;
        invoke?: string | boolean | undefined;
        params?: string | boolean | undefined;
        'params-file'?: string | boolean | undefined;
        build?: string | boolean | undefined;
        'conversation-id'?: string | boolean | undefined;
        'allow-private-network'?: string | boolean | undefined;
        credential?: (string | boolean)[] | undefined;
        token?: string | boolean | undefined;
        'api-url'?: string | boolean | undefined;
        profile?: string | boolean | undefined;
        'token-env'?: string | boolean | undefined;
        'token-file'?: string | boolean | undefined;
        audience?: string | boolean | undefined;
        lifetime?: string | boolean | undefined;
        'idle-ttl-seconds'?: string | boolean | undefined;
        'max-lifetime-seconds'?: string | boolean | undefined;
        scopes?: string | boolean | undefined;
        project?: string | boolean | undefined;
        'no-browser'?: string | boolean | undefined;
        device?: string | boolean | undefined;
        org?: string | boolean | undefined;
        name?: string | boolean | undefined;
        context?: string | boolean | undefined;
        mode?: string | boolean | undefined;
        'max-concurrent'?: string | boolean | undefined;
        env?: (string | boolean)[] | undefined;
        install?: string | boolean | undefined;
        'no-install'?: string | boolean | undefined;
        'key-storage'?: string | boolean | undefined;
        lines?: string | boolean | undefined;
        'max-age'?: string | boolean | undefined;
        follow?: string | boolean | undefined;
        unregister?: string | boolean | undefined;
        'no-unregister'?: string | boolean | undefined;
        reason?: string | boolean | undefined;
        'cancel-runs'?: string | boolean | undefined;
        remote?: string | boolean | undefined;
        fallback?: string | boolean | undefined;
        requires?: string | boolean | undefined;
        chain?: string | boolean | undefined;
        target?: string | boolean | undefined;
        'reset-storage'?: string | boolean | undefined;
        'dry-run'?: string | boolean | undefined;
        'no-wait'?: string | boolean | undefined;
        offline?: string | boolean | undefined;
        debug?: string | boolean | undefined;
        passthrough?: string | boolean | undefined;
        port?: string | boolean | undefined;
        host?: string | boolean | undefined;
        'expose-prod'?: string | boolean | undefined;
        'app-base-path'?: string | boolean | undefined;
        'no-live-reload'?: string | boolean | undefined;
        'run-jobs'?: string | boolean | undefined;
        'simulate-latency'?: string | boolean | undefined;
        'latency-ms'?: string | boolean | undefined;
        cold?: string | boolean | undefined;
        clock?: string | boolean | undefined;
        'cpu-limit-ms'?: string | boolean | undefined;
        'ready-file'?: string | boolean | undefined;
        out?: string | boolean | undefined;
        'no-attach'?: string | boolean | undefined;
        method?: string | boolean | undefined;
        header?: (string | boolean)[] | undefined;
        synthetic?: string | boolean | undefined;
        redirect?: string | boolean | undefined;
        interval?: string | boolean | undefined;
        'promo-code'?: string | boolean | undefined;
        body?: string | boolean | undefined;
        clients?: string | boolean | undefined;
        yes?: string | boolean | undefined;
        team?: string | boolean | undefined;
        user?: string | boolean | undefined;
        preset?: string | boolean | undefined;
        branch?: string | boolean | undefined;
        title?: string | boolean | undefined;
        description?: string | boolean | undefined;
        grant?: string | boolean | undefined;
        'allow-changes-despite-unmappable-credentials'?: string | boolean | undefined;
        'disallow-changes-despite-unmappable-credentials'?: string | boolean | undefined;
        secret?: (string | boolean)[] | undefined;
        format?: string | boolean | undefined;
        reveal?: string | boolean | undefined;
    };
    positionals: string[];
};
export declare function resolveCommand(argv: Array<string>): {
    command: CommandName;
    positionals: Array<string>;
    values: ReturnType<typeof parseKnown>['values'];
};
export declare function runCli(argv?: Array<string>, io?: {
    stdin?: NodeJS.ReadableStream;
    stdout?: (text: string) => void;
    stderr?: (text: string) => void;
    /** Whether stdout is an interactive terminal (tests override it). */
    isTTY?: boolean;
}): Promise<number>;
/** Peek `--json` without requiring a successful `resolveCommand` parse. */
export declare function argvIncludesJsonFlag(argv: Array<string>): boolean;
type CliErrorJson = RateLimit & {
    error: true;
    message: string;
    status?: number;
    code?: string;
    sent?: false | 'unknown';
    runId?: string;
    idempotencyKey?: string;
};
/**
 * Structured `--json` error body. Additive `sent` when a network hop failed
 * before an HTTP response (`false` = connect phase; `"unknown"` otherwise),
 * and `runId` / `idempotencyKey` only when the API error body includes them.
 */
export declare function formatCliErrorJson(error: Error): CliErrorJson;
/** True when --invoke is set alongside any code source (--code, --file, or positional). */
export declare function executeSourcesConflict(input: {
    invoke?: string;
    hasCodeFlag: boolean;
    hasFileFlag: boolean;
    positionalModule: string;
}): boolean;
/**
 * A lone positional that names a module file is a path, not source text
 * (`kody execute ./tick.ts` behaves like `--file ./tick.ts`).
 */
export declare function positionalModuleFile(positionalModule: string, exists?: (path: string) => boolean): string | undefined;
/**
 * Build MCP `execute` tool args from CLI inputs.
 * Pass either `invoke` or resolved `code` (from --code, --file, or a module string).
 */
export declare function buildExecuteToolArgs(input: {
    invoke?: string;
    code?: string;
    params?: Record<string, unknown>;
    conversationId?: string;
    credentials?: CredentialCallMapInput;
}): Record<string, unknown>;
/**
 * Build `packagePublishExternalPush` params for `kody package publish`.
 * Optional positional is `package_id` when UUID-shaped, otherwise `kody_id`.
 * Without a positional, the package in the working directory is published.
 * Explicit `--params` / `--params-file` keys win over the positional.
 */
export declare function packagePublishParams(input: {
    positional?: string;
    params?: Record<string, unknown>;
    /** Scoped `package.json#name` of the Kody package in the working directory. */
    workingDirectoryPackageName?: string;
}): Record<string, unknown>;
/** Only a Kody package (a `kody` field and a scoped name) names a publish target. */
export declare function readWorkingDirectoryPackageName(cwd?: string): Promise<string | undefined>;
/**
 * The publish route is `POST /v1/packages/{package_id}/external-push`, so a
 * package name (`@owner/leaf` or bare leaf) is resolved to its `package_id`
 * through `packageList` first.
 */
export declare function resolvePackagePublishTarget(params: Record<string, unknown>, call: (operationId: string, params: Record<string, unknown>) => Promise<unknown>): Promise<Record<string, unknown>>;
/**
 * After an explicit `kody login`: delete the token left in the pre-unification
 * slot. The saved login already wins; this only clears the leftover. Desktop logins
 * (`KODY_CREDENTIAL_SOURCE=login`) leave it alone. `--token` /
 * `KODY_API_TOKEN` still outrank the login, so say so when one is set.
 */
export declare function supersedeStoredApiTokenAfterLogin(apiUrl: string, deps?: {
    env?: NodeJS.ProcessEnv;
    loadApiToken?: typeof loadStoredApiToken;
    deleteApiToken?: typeof deleteStoredApiToken;
}): string;
