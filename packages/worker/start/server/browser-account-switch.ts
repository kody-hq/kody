import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import {
	normalizeRedirectTo,
	oauthAuthorizeRequiresFreshAuth,
} from '#universal/safe-redirect.ts'

const actor = z
	.string()
	.regex(/^[0-9a-f]{64}$/)
	.nullable()
const index = z.number().int().nonnegative()

function desktopLoginReturn(value: string | null | undefined) {
	const location = normalizeRedirectTo(value)
	return location?.startsWith('/desktop/login?') ? location : null
}

async function accountSwitchContext(mutation: boolean) {
	const [
		{ getRequest, setResponseHeader },
		{ getStartRequestEnv },
		{ isSameOriginFormPost },
		operations,
	] = await Promise.all([
		import('@tanstack/react-start/server'),
		import('./request-env.ts'),
		import('./auth-document-protocol.ts'),
		import('#app/browser-account-switch.ts'),
	])
	const request = getRequest()
	const env = getStartRequestEnv()
	if (mutation && !isSameOriginFormPost(request))
		throw new Error('Cross-origin account changes are not allowed.')
	setResponseHeader('Cache-Control', 'private, no-store')
	const publish = (cookies: Array<string>) =>
		setResponseHeader('Set-Cookie', cookies)
	return { request, env, operations, publish }
}

export const loadAccountPicker = createServerFn({ method: 'GET' }).handler(
	async () => {
		const { request, env, operations } = await accountSwitchContext(false)
		return operations.loadBrowserAccountPicker(request, env)
	},
)

export const switchAccount = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			expectedActor: actor,
			index,
			targetId: actor.unwrap(),
			redirectTo: z.string().nullish(),
			link: z
				.object({ selection: z.string(), destination: z.string() })
				.optional(),
		}),
	)
	.handler(async ({ data }) => {
		const { request, env, operations, publish } =
			await accountSwitchContext(true)
		const location =
			data.expectedActor === null
				? normalizeRedirectTo(data.redirectTo)
				: desktopLoginReturn(data.redirectTo)
		if (oauthAuthorizeRequiresFreshAuth(location))
			throw new Error('Sign in to continue authorization.')
		publish(
			await operations.switchBrowserAccount(
				request,
				env,
				data.expectedActor,
				data.index,
				data.targetId,
				data.link,
			),
		)
		return { location: location ?? '/account' }
	})

export const startAddAccount = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			expectedActor: actor.unwrap(),
			index: index.optional(),
			redirectTo: z.string().nullish(),
		}),
	)
	.handler(async ({ data }) => {
		const { request, env, operations, publish } =
			await accountSwitchContext(true)
		publish([
			await operations.startBrowserAccountAdd(
				request,
				env,
				data.expectedActor,
				data.index,
			),
		])
		const params = new URLSearchParams({ intent: 'add-account' })
		if (data.index !== undefined) params.set('index', String(data.index))
		const returnTo = desktopLoginReturn(data.redirectTo)
		if (returnTo) params.set('redirectTo', returnTo)
		return { location: `/login?${params}` }
	})

export const cancelAddAccount = createServerFn({ method: 'POST' }).handler(
	async () => {
		const [
			{ getRequest, setResponseHeader },
			{ getStartRequestEnv },
			{ clearAddAccountIntent },
			{ isSameOriginFormPost },
		] = await Promise.all([
			import('@tanstack/react-start/server'),
			import('./request-env.ts'),
			import('#app/account-switch-cookies.ts'),
			import('./auth-document-protocol.ts'),
		])
		const request = getRequest()
		if (!isSameOriginFormPost(request))
			throw new Error('Cross-origin account changes are not allowed.')
		setResponseHeader(
			'Set-Cookie',
			await clearAddAccountIntent(request, getStartRequestEnv().COOKIE_SECRET),
		)
		return { location: '/account' }
	},
)

export const signOutAllAccounts = createServerFn({ method: 'POST' })
	.validator(z.object({ expectedActor: actor }))
	.handler(async ({ data }) => {
		const { request, env, operations, publish } =
			await accountSwitchContext(true)
		const { prepareBrowserSignOut } =
			await import('#app/auth-session-revocation.ts')
		const reservation = await prepareBrowserSignOut(request, env)
		if (reservation) {
			// Repeat the same POST with the cookie, including from an older
			// open tab. Never report success or loop if cookies are disabled.
			const url = new URL(request.url)
			if (url.searchParams.has('confirmSignOut'))
				throw new Error('Allow cookies and try signing out again.')
			url.searchParams.set('confirmSignOut', '1')
			throw new Response(null, {
				status: 307,
				headers: {
					Location: url.search,
					'Cache-Control': 'private, no-store',
					'Set-Cookie': reservation,
				},
			})
		}
		const result = await operations.signOutBrowserAccount(
			request,
			env,
			data.expectedActor,
			true,
		)
		publish(result.cookies)
		return { location: result.location }
	})
