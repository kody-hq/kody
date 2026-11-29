import { routes } from '#universal/routes.ts'
import {
	normalizeRedirectTo,
	resolvePostAuthLandingPath,
} from '#universal/safe-redirect.ts'
import { buildPendingVerificationPath } from '#client/routes/pending-verification-path.ts'

/**
 * Chooses where password login/signup should land after a successful /auth
 * response. Signup that still needs email verification goes to the dedicated
 * pending page so users are not dropped into MCP connect flow. A safe
 * redirectTo (such as an OAuth authorize URL) is preserved for continue-after-verify.
 * Authorize resumes drop `prompt=login` and `id_token_hint` so the new
 * session can consent without looping on a stale reconnect hint.
 */
export function resolvePasswordAuthRedirect(input: {
	mode: 'login' | 'signup'
	requiresTwoFactor?: boolean
	/** The sign-in was for a deleted account that can still be restored. */
	accountRestoreRequired?: boolean
	emailVerificationRequired?: boolean
	redirectTo?: string | null
}) {
	if (input.accountRestoreRequired) return routes.restoreAccount.href()
	const redirectTo = normalizeRedirectTo(input.redirectTo)
	if (input.requiresTwoFactor) {
		return redirectTo
			? `/verify?redirectTo=${encodeURIComponent(redirectTo)}`
			: '/verify'
	}
	if (input.mode === 'signup' && input.emailVerificationRequired) {
		return buildPendingVerificationPath(redirectTo)
	}
	return resolvePostAuthLandingPath(redirectTo) ?? '/account'
}
