export type LoginCallbackAccount = {
    /** Prefer display name; fall back to email or username in the renderer. */
    displayName?: string;
    email?: string;
    username?: string;
};
type LoginCallbackSuccess = {
    kind: 'success';
    org?: string;
    account?: LoginCallbackAccount;
};
export type LoginCallbackErrorKind = 'denied' | 'state_mismatch' | 'expired' | 'failed' | 'save_failed';
type LoginCallbackError = {
    kind: 'error';
    error: LoginCallbackErrorKind;
};
export type LoginCallbackPage = LoginCallbackSuccess | LoginCallbackError;
/** Build the localhost callback HTML. Never includes codes or tokens. */
export declare function renderLoginCallbackPage(page: LoginCallbackPage): string;
/** Map OAuth `error` query values to a designed error state. */
export declare function loginCallbackErrorFromOAuthError(error: string): LoginCallbackErrorKind;
export {};
