import { createServerFn } from '@tanstack/react-start'
import { redirect } from '@tanstack/react-router'

export const loadRestoreAccountPage = createServerFn({ method: 'GET' }).handler(
	async () => {
		const [
			{ env },
			{ getRequest, setResponseHeader },
			{ getEnv },
			{ setAuthSessionSecret },
			{ loadAccountRecoveryPage },
		] = await Promise.all([
			import('cloudflare:workers'),
			import('@tanstack/react-start/server'),
			import('../../src/app/env.ts'),
			import('../../src/app/auth-session.ts'),
			import('../../src/identity/account-recovery-operations.ts'),
		])
		const appEnv = getEnv(env)
		setAuthSessionSecret(appEnv.COOKIE_SECRET)
		const result = await loadAccountRecoveryPage({
			env: appEnv,
			request: getRequest(),
		})
		if (!result.ok) {
			setResponseHeader('Set-Cookie', result.clearCookie)
			throw redirect({ href: result.redirectTo, statusCode: 302 })
		}
		setResponseHeader('Cache-Control', 'private, no-store')
		return {
			csrf: result.csrf,
			email: result.email,
			username: result.username,
			deletionDate: result.deletionDate,
			canStartNewAccount: result.canStartNewAccount,
		}
	},
)
