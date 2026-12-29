import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createElement } from 'react'
import { QueryClient } from '@tanstack/react-query'
import { PermissionDeniedError } from '#universal/permission-denied.ts'
import {
	forgetSubmission,
	readSubmissions,
	pendingSubmissions,
} from './platform-submissions.ts'
import { settleCredentialConnectionResources } from './connection-resource-settlement.ts'
import { createOAuthCallbackNavigationScope } from './oauth-callback-navigation.ts'
import { renderToString } from 'react-dom/server'
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterContextProvider,
	redirect,
} from '@tanstack/react-router'
const state = vi.hoisted(() => ({
	social: vi.fn(),
	integration: vi.fn(),
	chooser: vi.fn(),
	saveApp: vi.fn(),
	exchange: vi.fn(),
	connect: vi.fn(),
	session: vi.fn(),
	resend: vi.fn(),
	assign: vi.fn(),
}))
vi.mock('#start/server/auth-mutations', () => ({
	startWebsiteOAuth: state.social,
	readWebsiteAuthProviders: vi.fn(),
	resendWebsiteVerification: state.resend,
}))
vi.mock('#start/server/session-info', () => ({
	readWebsiteSessionInfo: state.session,
}))
vi.mock('#start/server/account-mutations', () => ({
	connectOAuth: state.connect,
	exchangeOAuthToken: state.exchange,
	saveOAuthApp: state.saveApp,
}))
vi.mock('#start/server/connect-integration', () => ({
	readConnectIntegration: state.integration,
	readConnectChooser: state.chooser,
}))
import {
	useConnectOauthOperations,
	readConnectOauthQueryConfig,
} from './pages/connect-oauth-shared.ts'
import { mergeConnectOauthConfig } from '../client/routes/connect-oauth-config.ts'
import { useSocialSignIn } from './social-sign-in.ts'
import { useSessionInfo } from './session-info.ts'
import { useResendVerification } from './pages/email-verification-prompt.tsx'

async function renderAuthHooks(throwOnSessionError = false) {
	const root = createRootRoute()
	const router = createRouter({
		origin: 'https://kody.test',
		isServer: false,
		history: createMemoryHistory({ initialEntries: ['/account/passkeys'] }),
		routeTree: root.addChildren([
			createRoute({ getParentRoute: () => root, path: '/account/passkeys' }),
		]),
	})
	await router.load()
	// Only full document navigation is a mocked browser boundary. React hooks,
	// router context, redirect resolution and Start's useServerFn remain real.
	const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(undefined)
	type AuthOperations = {
		social: ReturnType<typeof useSocialSignIn>
		session: ReturnType<typeof useSessionInfo>
		resend: ReturnType<typeof useResendVerification>
		connection: ReturnType<typeof useConnectOauthOperations>
	}
	const rendered: Array<AuthOperations> = []
	function AuthHooks() {
		const hooks = {
			social: useSocialSignIn(),
			session: useSessionInfo({ throwOnError: throwOnSessionError }),
			resend: useResendVerification(),
			connection: useConnectOauthOperations(),
		}
		rendered.push(hooks)
		return null
	}
	renderToString(
		createElement(RouterContextProvider, {
			router,
			children: createElement(AuthHooks),
		}),
	)
	if (!rendered[0]) throw new Error('Auth hooks did not render')
	return { ...rendered[0], navigate }
}

beforeEach(() => {
	vi.clearAllMocks()
	vi.stubGlobal('window', { location: { assign: state.assign } })
})

afterEach(() => {
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
})

test('imperative auth hooks honor native identity reloads without continuing success work', async () => {
	const hooks = await renderAuthHooks()
	const identityChanged = () =>
		redirect({ href: '/account/passkeys', reloadDocument: true, replace: true })
	state.social.mockRejectedValue(identityChanged())
	state.session.mockRejectedValue(identityChanged())
	state.resend.mockRejectedValue(identityChanged())
	expect(await hooks.social('github', null)).toBeNull()
	expect(await hooks.session()).toBeUndefined()
	expect(await hooks.resend()).toBeUndefined()
	expect(hooks.navigate).toHaveBeenCalledTimes(3)
	expect(hooks.navigate).toHaveBeenCalledWith(
		expect.objectContaining({
			href: '/account/passkeys',
			reloadDocument: true,
			replace: true,
		}),
	)
	expect(state.assign).not.toHaveBeenCalled()
})

test('successful social authorization and resend retain their real result', async () => {
	const hooks = await renderAuthHooks()
	state.social.mockResolvedValue({
		successful: true,
		ok: true,
		authorizeUrl: 'https://github.com/login/oauth/authorize',
	})
	state.resend.mockResolvedValue({
		successful: true,
		ok: true,
		message: 'Sent.',
	})
	expect(await hooks.social('github', '/account')).toBeNull()
	expect(state.assign).toHaveBeenCalledWith(
		'https://github.com/login/oauth/authorize',
	)
	expect(await hooks.resend('/account')).toEqual({
		ok: true,
		message: 'Sent.',
	})
	expect(hooks.navigate).not.toHaveBeenCalled()
})

function oauthConfig() {
	const parsed = readConnectOauthQueryConfig(
		new URL(
			'https://kody.codes/connect/oauth?provider=example&authorizeUrl=https://example.com/authorize&tokenUrl=https://example.com/token&flow=confidential',
		),
	)
	if (!parsed.ok) throw new Error(parsed.error)
	const config = mergeConnectOauthConfig({
		queryConfig: parsed.value,
		storedIntegration: null,
	})
	if (!config) throw new Error('OAuth fixture requires a complete config')
	return {
		...config,
		clientId: 'client-id',
		usePkce: false,
	}
}

test('all imperative connection operations yield to native identity redirects', async () => {
	for (const operation of [
		state.integration,
		state.chooser,
		state.saveApp,
		state.exchange,
		state.connect,
	]) {
		operation.mockRejectedValue(
			redirect({ href: '/connect/oauth', reloadDocument: true, replace: true }),
		)
	}
	const hooks = await renderAuthHooks()
	const operations = hooks.connection
	const config = oauthConfig()
	expect(
		await operations.readIntegration({ data: { name: 'example' } }),
	).toBeUndefined()
	expect(await operations.readChooser({ data: {} })).toBeUndefined()
	expect(await operations.saveApp(config, 'secret')).toBeUndefined()
	expect(
		await operations.exchangeCode(
			config,
			'code',
			'https://kody.codes/connect/oauth',
		),
	).toBeUndefined()
	expect(
		await operations.saveConnection({
			config,
			callbackUrl: 'https://kody.codes/connect/oauth',
			tokenPayload: { access_token: 'token' },
			orgSlug: null,
		}),
	).toBeUndefined()
	expect(hooks.navigate).toHaveBeenCalledTimes(5)
	expect(hooks.navigate).toHaveBeenCalledWith(
		expect.objectContaining({
			href: '/connect/oauth',
			reloadDocument: true,
			replace: true,
		}),
	)
})

test('a built-in sign-in submits the code once to the selected workspace and reads only the saved summary', async () => {
	const verifier = 'v'.repeat(64)
	vi.stubGlobal('sessionStorage', { getItem: vi.fn(() => verifier) })
	state.connect.mockResolvedValue({
		accessTokenSaved: true,
		refreshTokenSaved: true,
		nextSteps: null,
		reviewPreviousGrant: true,
	})
	const { connection } = await renderAuthHooks()
	const config = {
		...oauthConfig(),
		platformAppSlug: 'builtin',
		usePkce: true,
		scopes: ['tasks:read'],
	}
	const redirectUri = 'https://kody.codes/connect/oauth'
	const outcome = await connection.exchangeCode(
		config,
		'example-code',
		redirectUri,
		'team',
	)
	expect(outcome).toEqual({
		ok: true,
		saved: {
			ok: true,
			accessTokenSaved: true,
			refreshTokenSaved: true,
			nextSteps: null,
			reviewPreviousGrant: true,
			scopeGrant: null,
		},
	})
	expect(state.connect).toHaveBeenCalledTimes(1)
	expect(state.connect).toHaveBeenCalledWith({
		data: {
			orgSlug: 'team',
			fields: {
				provider: config.provider,
				platformAppSlug: 'builtin',
				clientId: config.clientId,
				scopes: ['tasks:read'],
				platformCode: { code: 'example-code', redirectUri, verifier },
			},
		},
	})
	expect(state.exchange).not.toHaveBeenCalled()
})

test('a successful built-in save keeps a check until the original view acknowledges it', async () => {
	const { connection } = await renderAuthHooks()
	const scope = { actorKey: 'alex', orgSlug: 'team' }
	const config = { ...oauthConfig(), platformAppSlug: 'builtin', usePkce: true }
	const store = new Map<string, string>()
	vi.stubGlobal('window', new EventTarget())
	vi.stubGlobal('sessionStorage', {
		getItem: (key: string) =>
			key.startsWith('connect-oauth:checks:')
				? (store.get(key) ?? null)
				: 'sample-verifier',
		setItem: (key: string, value: string) => store.set(key, value),
		removeItem: (key: string) => store.delete(key),
	})
	const submit = () =>
		connection.exchangeCode(
			config,
			'example-code',
			'https://kody.codes/connect/oauth',
			'team',
			undefined,
			scope,
		)
	state.connect.mockResolvedValueOnce({
		ok: false,
		status: 409,
		error: 'Reopen the connection.',
	})
	await expect(submit()).resolves.toMatchObject({ ok: false, status: 409 })
	expect(readSubmissions(scope)).toBeNull()
	state.connect.mockRejectedValueOnce(
		new PermissionDeniedError('No longer a member.'),
	)
	await expect(submit()).rejects.toThrow('No longer a member.')
	expect(readSubmissions(scope)).toBeNull()
	state.connect.mockRejectedValueOnce(new TypeError('Failed to fetch'))
	await expect(submit()).rejects.toThrow('Check Credentials')
	const pending = readSubmissions(scope)
	expect(pending).not.toMatch(
		/example-code|sample-verifier|clientId|tokenPayload/,
	)
	expect(pendingSubmissions(pending)).toEqual([
		expect.objectContaining({
			attemptId:
				state.connect.mock.calls[2]?.[0]?.data.fields.platformCode.attemptId,
			name: config.provider,
			platformAppSlug: 'builtin',
		}),
	])
	state.connect.mockResolvedValueOnce({ ok: true, accessTokenSaved: true })
	const result = await submit()
	const attemptId =
		state.connect.mock.calls[3]?.[0]?.data.fields.platformCode.attemptId
	expect(
		pendingSubmissions(readSubmissions(scope)).map((item) => item.attemptId),
	).toEqual([
		state.connect.mock.calls[2]?.[0]?.data.fields.platformCode.attemptId,
		attemptId,
	])
	expect(result).toMatchObject({ ok: true, attemptId })
	forgetSubmission(scope, attemptId)
	expect(readSubmissions(scope)).toBe(pending)
	expect(state.exchange).not.toHaveBeenCalled()
})

test.each([false, true])(
	'a departed callback refreshes only the submitting workspace after a built-in save (lost response %s)',
	async (lost) => {
		const { connection, navigate } = await renderAuthHooks()
		const client = new QueryClient()
		const scope = createOAuthCallbackNavigationScope({
			href: '/connect/oauth?org=team',
			state: { __TSR_index: 0 },
		})
		let finishSave!: () => void
		const pending = new Promise<void>((resolve) => {
			finishSave = resolve
		})
		let saved = false
		state.connect.mockImplementationOnce(async () => {
			await pending
			saved = true
			if (lost) throw new Error('Response lost')
			return { accessTokenSaved: true, refreshTokenSaved: true }
		})
		const key = (orgSlug: string, actor = 'actor') =>
			['page', actor, 'loadCredentialsPage', { orgSlug }] as const
		const refresh = vi.fn(() =>
			settleCredentialConnectionResources(client, 'actor', 'team', []),
		)
		const completion = connection.exchangeCode(
			{ ...oauthConfig(), platformAppSlug: 'builtin' },
			'example-code',
			'https://kody.codes/connect/oauth',
			'team',
			refresh,
		)
		scope.navigate({ href: '/@team/-/credentials', state: { __TSR_index: 1 } })
		expect(scope.isActive()).toBe(false)
		const read = vi.fn(async () => saved)
		for (const queryKey of [key('team'), key('other'), key('team', 'other')]) {
			await client.fetchQuery({ queryKey, queryFn: read })
		}
		expect(refresh).not.toHaveBeenCalled()
		finishSave()
		if (lost) await expect(completion).rejects.toThrow('Response lost')
		else await expect(completion).resolves.toMatchObject({ ok: true })
		expect(refresh).toHaveBeenCalledTimes(1)
		expect(client.getQueryData(key('team'))).toBe(true)
		expect(client.getQueryData(key('other'))).toBe(false)
		expect(client.getQueryData(key('team', 'other'))).toBe(false)
		expect(read).toHaveBeenCalledTimes(4)
		expect(navigate).not.toHaveBeenCalled()
		expect(state.connect).toHaveBeenCalledTimes(1)
		expect(state.exchange).not.toHaveBeenCalled()
		client.clear()
	},
)

test('a failed built-in sign-in never falls back to a browser token exchange', async () => {
	const config = { ...oauthConfig(), platformAppSlug: 'builtin' }
	const redirectUri = 'https://kody.codes/connect/oauth'
	const { connection, navigate } = await renderAuthHooks()
	state.connect.mockRejectedValueOnce(new Error('Review access'))
	await expect(
		connection.exchangeCode(config, 'first', redirectUri),
	).rejects.toThrow('Review access')
	state.connect.mockRejectedValueOnce(
		redirect({ href: '/connect/oauth', reloadDocument: true, replace: true }),
	)
	expect(
		await connection.exchangeCode(config, 'second', redirectUri),
	).toBeUndefined()
	expect(navigate).toHaveBeenCalledTimes(1)
	expect(state.exchange).not.toHaveBeenCalled()
})

test('connection operations retain token results and propagate ordinary failures', async () => {
	state.exchange.mockResolvedValue({ access_token: 'token' })
	state.connect.mockResolvedValue({
		accessTokenSaved: true,
		refreshTokenSaved: false,
		nextSteps: null,
	})
	const hooks = await renderAuthHooks()
	const operations = hooks.connection
	const config = { ...oauthConfig(), appSlug: 'selected-app' }
	const result = await operations.exchangeCode(
		config,
		'code',
		'https://kody.codes/connect/oauth',
	)
	expect(result).toEqual({
		ok: true,
		status: 200,
		data: { access_token: 'token' },
	})
	expect(
		await operations.saveConnection({
			config,
			callbackUrl: 'https://kody.codes/connect/oauth',
			tokenPayload: { access_token: 'token' },
			orgSlug: null,
		}),
	).toEqual({
		ok: true,
		accessTokenSaved: true,
		refreshTokenSaved: false,
		nextSteps: null,
		scopeGrant: null,
	})
	expect(state.connect).toHaveBeenCalledWith(
		expect.objectContaining({
			data: expect.objectContaining({
				fields: expect.objectContaining({ appSlug: config.appSlug }),
			}),
		}),
	)
	state.exchange.mockRejectedValue(new Error('Provider unavailable'))
	await expect(
		operations.exchangeCode(config, 'code', 'https://kody.codes/connect/oauth'),
	).rejects.toThrow('Provider unavailable')
	expect(hooks.navigate).not.toHaveBeenCalled()
})

test('OAuth setup saves link defaults only when creating a separate app from a selected prefill', async () => {
	const { connection } = await renderAuthHooks()
	const original = oauthConfig()
	const url = new URL('https://kody.codes/connect/oauth?provider=example')
	url.searchParams.set(
		'extraAuthorizeParams',
		JSON.stringify({ prompt: 'consent' }),
	)
	const query = readConnectOauthQueryConfig(url)
	if (!query.ok || !original.authorizeUrl)
		throw new Error('Invalid OAuth fixture')
	const config = mergeConnectOauthConfig({
		queryConfig: query.value,
		storedIntegration: {
			...original,
			name: original.provider,
			appSlug: 'selected-app',
			requiredHosts: original.allowedHosts,
			authorization: {
				authorizeUrl: original.authorizeUrl,
				scopes: [],
				scopeSeparator: ' ',
				extraAuthorizeParams: { access_type: 'offline' },
			},
		},
	})
	if (!config) throw new Error('Expected a selected OAuth app')
	state.saveApp.mockResolvedValueOnce({
		app: { clientId: config.clientId, slug: config.appSlug },
	})
	await connection.saveApp(config, 'fixture-secret')
	expect(state.saveApp.mock.calls[0]?.[0].data.fields).toMatchObject({
		appSlug: 'selected-app',
		extraAuthorizeParams: { access_type: 'offline' },
	})
	expect(
		state.saveApp.mock.calls[0]?.[0].data.fields.extraAuthorizeParams,
	).not.toHaveProperty('prompt')

	state.saveApp.mockResolvedValueOnce({
		app: { clientId: config.clientId, slug: 'example-new' },
	})
	const result = await connection.saveApp(
		{ ...config, provider: 'example-new', providerKey: 'example-new' },
		'fixture-secret',
		null,
		{ newConnection: true },
	)
	expect(state.saveApp.mock.calls[1]?.[0].data.fields).toMatchObject({
		appSlug: undefined,
		newConnection: true,
		extraAuthorizeParams: { access_type: 'offline', prompt: 'consent' },
	})
	expect(result).toMatchObject({
		ok: true,
		appSlug: 'example-new',
		extraAuthorizeParams: { access_type: 'offline', prompt: 'consent' },
	})
})

test('verification polling preserves transport failures while retaining native signed-out results', async () => {
	const { session } = await renderAuthHooks(true)
	const failure = new Error('session network failed')
	state.session.mockRejectedValueOnce(failure)
	await expect(session()).rejects.toBe(failure)
	state.session.mockResolvedValueOnce(null)
	expect(await session()).toBeNull()
})
