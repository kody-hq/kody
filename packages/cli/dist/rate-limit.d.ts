/**
 * Machine-readable form of an HTTP 429, so `--json` consumers read when to
 * retry and which limit was hit without parsing the message.
 */
export type RateLimit = {
    retry_after_seconds?: number;
    scope?: string;
    limit?: number;
    window_seconds?: number;
};
/**
 * `undefined` unless the response is a 429 that says something about the limit.
 * Picks named fields only: `error.details` may carry its own `code`.
 */
export declare function readRateLimit(response: {
    status: number;
    headers: Headers;
}, body: unknown): RateLimit | undefined;
/** The rate limit an error was built from, ready to spread into a JSON body. */
export declare function rateLimitOf(error: unknown): RateLimit | undefined;
/** `Retry-After`: delta seconds or an HTTP date. */
export declare function readRetryAfterSeconds(value: string | null): number | null;
export declare function parseJson(text: string): unknown;
