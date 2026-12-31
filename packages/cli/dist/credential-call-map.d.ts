/**
 * CLI `--credential` picks for ADR 0068 call maps.
 *
 * Flag shapes (repeatable):
 * - `--credential github=id:credential-id`
 * - `--credential github=work`
 * - `--credential x=org:work` / `--credential x=personal:work`
 * - `--credential github=` → none on purpose (`[]`)
 *
 * Empty + named pick for the same key is a local error. Repeated named picks
 * become an array. The map is sent as the CapabilityProxy call's top-level
 * `credentials` field (never inside `args`), or as MCP `execute` `credentials`.
 */
export type CredentialPickInput = string | {
    id: string;
} | {
    name: string;
    scope?: 'org' | 'personal';
};
/** JSON shape accepted by CapabilityProxy / MCP execute `credentials`. */
export type CredentialCallMapInput = Record<string, CredentialPickInput | Array<CredentialPickInput>>;
export type CredentialClientErrorBody = {
    code?: string;
    message?: string;
    retryWith?: Array<unknown>;
    options?: Array<unknown>;
    possibleMatches?: Array<unknown>;
};
export declare function parseCredentialFlag(raw: string): {
    key: string;
    /** Empty array means none on purpose (`key=`). */
    picks: Array<CredentialPickInput>;
    empty: boolean;
};
export declare function parseCredentialFlags(flags: ReadonlyArray<string> | undefined): CredentialCallMapInput | undefined;
export declare function sessionSupportsCredentialCallMap(features: ReadonlyArray<string> | undefined): boolean;
export declare function missingCredentialCallMapFeatureMessage(): string;
/** Format one pick as a CLI `--credential` suggestion. */
export declare function formatCredentialFlagSuggestion(key: string, pick: unknown): string | null;
/**
 * Print code + message, and render `retryWith[].credentials` as `--credential`
 * suggestions (ADR 0068).
 */
export declare function formatCredentialClientError(error: CredentialClientErrorBody): string;
