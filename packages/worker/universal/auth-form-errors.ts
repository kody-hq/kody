import { deletedAccountAddMessage } from './account-switching.ts'

export function isHumanCheckError(message: unknown) {
	return (
		typeof message === 'string' && /human (?:check|verification)/i.test(message)
	)
}

/**
 * `?formError=` codes the server-rendered `/login` and `/verify` forms show
 * after a plain HTML form POST (ADR 0094). Codes, not server text, travel in
 * the URL so nobody can put their own sentence on Kody's sign-in page.
 */
const completedAccountMessages = {
	account_created_sign_in:
		'Your account was created. Sign in to add it to this browser.',
	account_restored_sign_in: 'Your account was restored. Sign in to use it.',
	account_claimed_sign_in: 'You claimed your account. Sign in to use it.',
	password_reset_sign_in:
		'Your password was updated. Sign in with your new password.',
}

type CompletedAccountCode = keyof typeof completedAccountMessages

export function isCompletedAccountCode(
	value: string | null | undefined,
): value is CompletedAccountCode {
	return !!value && Object.hasOwn(completedAccountMessages, value)
}

export type AuthFormError =
	| 'invalid'
	| 'human_check'
	| 'rate_limited'
	| 'unavailable'
	| 'expired'
	| 'account_deleted'
	| CompletedAccountCode

/** An account change finished in another tab. Keep that account active while
 * offering sign-in after this form's action succeeded. */
export function completedAccountSignInPath(code: CompletedAccountCode) {
	return '/login?intent=add-account&formError=' + code
}

/**
 * The sentence a server-rendered auth form shows for `?formError=`.
 * `deviceSignIn` says whether the page offers "Sign in on another device";
 * the copy never points at an option that is not on the page.
 */
export function authFormErrorMessage(
	value: string | null | undefined,
	options: { deviceSignIn?: boolean } = {},
) {
	if (isCompletedAccountCode(value)) return completedAccountMessages[value]
	switch (value as AuthFormError | null) {
		case 'invalid':
			return 'That did not work. Check what you entered and try again.'
		case 'human_check':
			return options.deviceSignIn
				? 'Complete the human check, then try again. If it does not appear in this browser, use Sign in with another device below.'
				: 'Complete the human check, then try again. If it does not appear in this browser, try a newer browser.'
		case 'rate_limited':
			return 'Too many attempts. Wait a few minutes, then try again.'
		case 'unavailable':
			return 'Sign-in is unavailable right now. Try again in a minute.'
		case 'expired':
			return 'Your sign-in expired. Sign in again.'
		case 'account_deleted':
			return deletedAccountAddMessage
		default:
			return null
	}
}
