/**
 * Exit codes for `kody package publish`, npm-like: success (0) only for a
 * completed publish or true no-op tip; refusals/rejections exit 1. A publish
 * held for capability approval (`held_for_approval`) exits 1 too: its commit
 * is built but not live until the owner approves it.
 *
 * Statuses come from `packagePublishExternalPush` /
 * `RepoExternalPublishResult` (worker repo types + publish-external-push).
 */
/** Exit 0 for a published commit or an accepted publish handoff. */
export declare function publishCliExitCode(result: unknown): 0 | 1;
export declare function publishDeduplicationMessage(result: unknown): string | null;
/**
 * Human error line(s) for stderr on refusal. Prefer the API `message` when
 * present; for `checks_failed`, summarize failed_checks.
 */
export declare function publishRefusalMessage(result: unknown): string;
