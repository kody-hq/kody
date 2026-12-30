import type * as ModuleArtifactsModule from '#worker/package-invocations/module-artifacts.ts'
import type * as CredentialNeedsClosureModule from '#worker/credentials/credential-needs-closure.ts'
import type * as CredentialCandidatesModule from '#worker/credentials/credential-candidates.ts'
import { env } from 'cloudflare:workers'
import { beforeEach, expect, test, vi } from 'vitest'
import { ensurePackageAppCustomHostnamesTestSchema } from '#worker/test-support/package-app-custom-hostnames-test-schema.ts'
import {
	adminRemovePackageAppCustomHostname,
	deletePackageAppCustomHostname,
} from '#worker/package-app-custom-hostnames/service.ts'
import {
	createAuthCookie,
	readParsedAuthSession,
	setAuthSessionSecret,
} from '#app/auth-session.ts'
import {
	handlePackageAppOauthHostAuth,
	isPackageAppOauthHostAuthPath,
} from '#app/package-app-oauth-host-auth.ts'
import { handlePackageAppOauthAuthorizeRequest } from '#app/package-app-oauth-authorize.ts'
import { consumePackageAppOauthCode } from '#app/package-app-oauth-codes.ts'
import { packageAppOauthPaths } from '#universal/package-app-oauth-paths.ts'
import { createS256CodeChallenge } from '#app/package-app-oauth-pkce-cookie.ts'
import {
	ensurePackageSubscriptionTestSchema,
	ensureRbacTestSchema,
	seedAccount,
} from '#worker/test-support/workers-seed.ts'
import { ensureOrgsTestSchema } from '#worker/orgs/orgs-test-schema.ts'
import { ensureAuditEventsTestSchema } from '#worker/test-support/audit-events-test-schema.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { ensureUsersTestSchema } from '#worker/users-test-schema.ts'

vi.mock(
	'#worker/package-invocations/module-artifacts.ts',
	async (importOriginal) => {
		const actual = await importOriginal<typeof ModuleArtifactsModule>()
		return {
			...actual,
			loadInvokeManifestBySourceId: async () => ({
				manifest: { kody: { app: { visitorNeeds: {} } } },
			}),
		}
	},
)

beforeEach(async () => {
	await ensurePackageAppCustomHostnamesTestSchema()
})

const usableCredentials = vi.hoisted(() =>
	vi.fn(async (): Promise<Array<unknown>> => []),
)
const calendarKind = vi.hoisted(() => vi.fn(() => 'secret'))
const calendarRequired = vi.hoisted(() => vi.fn(() => true))

vi.mock(
	'#worker/credentials/credential-needs-closure.ts',
	async (importOriginal) => {
		const actual = await importOriginal<typeof CredentialNeedsClosureModule>()
		return {
			...actual,
			loadPublishedCredentialNeeds: async () => [
				{
					key: 'calendar',
					kind: calendarKind(),
					provider: 'calendar',
					description: 'Calendar access.',
					multiple: false,
					supplier: 'executor',
					required: calendarRequired(),
				},
			],
		}
	},
)

vi.mock(
	'#worker/credentials/credential-candidates.ts',
	async (importOriginal) => {
		const actual = await importOriginal<typeof CredentialCandidatesModule>()
		return {
			...actual,
			listUsableCredentials: usableCredentials,
		}
	},
)

const appOrigin = 'https://app.kody.test:8788'
const packageAppOrigin = 'https://packages.isolated.test'
const ownerEmail = 'pkg-oauth-owner@example.com'
const ownerUsername = 'pkgoauth'

function configureOrigins() {
	const mutableEnv = env as unknown as Record<string, string | undefined>
	mutableEnv.APP_BASE_URL = appOrigin
	mutableEnv.PACKAGE_APP_BASE_URL = packageAppOrigin
	// The shared protocol test uses the test bindings, not the SSR build entry.
	mutableEnv.SENTRY_ENVIRONMENT = 'test'
}

async function workerFetch(url: string | URL, init: RequestInit = {}) {
	const request = new Request(url, { redirect: 'manual', ...init })
	if (isPackageAppOauthHostAuthPath(new URL(request.url).pathname)) {
		const response = await handlePackageAppOauthHostAuth({
			request,
			env,
			url: new URL(request.url),
		})
		if (!response)
			throw new Error('Expected package app host protocol response')
		return response
	}
	return handlePackageAppOauthAuthorizeRequest(request, env, {
		allowConsentSkip: false,
	})
}

async function ensureOauthGrantSchema() {
	await env.APP_DB.prepare(
		`CREATE TABLE IF NOT EXISTS platform_oauth_apps (
			slug TEXT PRIMARY KEY NOT NULL,
			provider TEXT NOT NULL,
			enabled INTEGER NOT NULL,
			visibility TEXT NOT NULL
		)`,
	).run()
	await env.APP_DB.prepare(
		`CREATE TABLE IF NOT EXISTS package_app_oauth_grants (
			id TEXT PRIMARY KEY NOT NULL,
			person_id TEXT NOT NULL,
			org_username TEXT NOT NULL,
			kody_id TEXT NOT NULL,
			scopes TEXT NOT NULL,
			created_at TEXT NOT NULL,
			revoked_at TEXT,
			last_used_at TEXT
		)`,
	).run()
	await env.APP_DB.prepare(
		`CREATE TABLE IF NOT EXISTS package_app_oauth_codes (
			code_hash TEXT PRIMARY KEY NOT NULL,
			payload TEXT NOT NULL,
			expires_at TEXT NOT NULL,
			created_at TEXT NOT NULL
		)`,
	).run()
	await env.APP_DB.prepare(
		`CREATE TABLE IF NOT EXISTS package_app_grant_credential_mappings (
			grant_id TEXT NOT NULL,
			need_key TEXT NOT NULL,
			credential_ids_json TEXT NOT NULL,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			PRIMARY KEY (grant_id, need_key)
		)`,
	).run()
}

async function seedOwnerPackageApp(
	slug = 'demo',
	{ email = ownerEmail, username = ownerUsername } = {},
) {
	const ownerId = testStableUserIdFromEmail(email)
	const now = '2026-10-16T00:00:00.000Z'
	await env.APP_DB.prepare(
		`INSERT OR REPLACE INTO saved_packages (
			id, user_id, name, kody_id, description, tags_json, search_text,
			source_id, has_app, hidden, is_private, is_internet_visible,
			created_at, updated_at
		) VALUES (?, ?, ?, ?, '', '[]', NULL, ?, 1, 0, 1, 0, ?, ?)`,
	)
		.bind(
			`pkg-oauth-${username}-${slug}`,
			ownerId,
			`@${username}/${slug}`,
			slug,
			`src-oauth-${username}-${slug}`,
			now,
			now,
		)
		.run()
}

async function seedOwnerSessionCookie(secure = true) {
	await ensureAuditEventsTestSchema(env.AUDIT_DB)
	await ensureRbacTestSchema(env.APP_DB)
	await ensureOrgsTestSchema(env.APP_DB)
	await ensurePackageSubscriptionTestSchema(env.APP_DB)
	await ensureOauthGrantSchema()
	await ensureUsersTestSchema({
		db: env.APP_DB,
	})
	for (const statement of [
		`CREATE TABLE IF NOT EXISTS permissions (
			id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
			action TEXT NOT NULL,
			entity TEXT NOT NULL,
			access TEXT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS role_permissions (
			role_id INTEGER NOT NULL,
			permission_id INTEGER NOT NULL,
			PRIMARY KEY (role_id, permission_id)
		)`,
	]) {
		await env.APP_DB.prepare(statement).run()
	}
	await seedAccount({
		db: env.APP_DB,
		email: ownerEmail,
		username: ownerUsername,
	})
	await seedOwnerPackageApp('demo')
	setAuthSessionSecret(env.COOKIE_SECRET)
	const setCookie = await createAuthCookie(
		{
			stableUserId: testStableUserIdFromEmail(ownerEmail),
			email: ownerEmail,
			rememberMe: false,
		},
		secure,
	)
	return setCookie.split(';')[0] ?? ''
}

async function loadExecutorConsent(slug: string) {
	configureOrigins()
	const cookie = await seedOwnerSessionCookie()
	await seedOwnerPackageApp(slug)
	const challenge = await createS256CodeChallenge(
		'oauth-workers-test-verifier-32chars!!',
	)
	const url = new URL(packageAppOauthPaths.authorize, appOrigin)
	url.searchParams.set('response_type', 'code')
	url.searchParams.set('client_id', `${ownerUsername}/${slug}`)
	url.searchParams.set(
		'redirect_uri',
		`https://${ownerUsername}.packages.isolated.test${packageAppOauthPaths.callback}`,
	)
	url.searchParams.set('code_challenge', challenge)
	url.searchParams.set('code_challenge_method', 'S256')
	url.searchParams.set('scope', 'need:calendar')
	const result = await workerFetch(url, { headers: { Cookie: cookie } })
	if (result instanceof Response)
		throw new Error('Expected executor consent data')
	return { consent: result.consent, cookie, url }
}

test('package-app OAuth authorize refuses unallowlisted redirect_uri', async () => {
	configureOrigins()
	const sessionCookie = await seedOwnerSessionCookie()
	const verifier = 'oauth-workers-test-verifier-32chars!!'
	const challenge = await createS256CodeChallenge(verifier)
	const url = new URL(packageAppOauthPaths.authorize, appOrigin)
	url.searchParams.set('response_type', 'code')
	url.searchParams.set('client_id', `${ownerUsername}/demo`)
	url.searchParams.set(
		'redirect_uri',
		'https://evil.example/_kody/auth/callback',
	)
	url.searchParams.set('state', 'state-1')
	url.searchParams.set('code_challenge', challenge)
	url.searchParams.set('code_challenge_method', 'S256')
	url.searchParams.set('scope', 'profile')

	const response = await workerFetch(url, {
		headers: { Cookie: sessionCookie },
	})
	expect(response).toBeInstanceOf(Response)
	if (!(response instanceof Response))
		throw new Error('Expected redirect refusal')
	expect(response.status).toBe(400)
	await expect(response.text()).resolves.toMatch(/redirect_uri/)
})

test.each(['app', 'org'] as const)(
	'package-app OAuth accepts every live verified %s hostname for the client',
	async (bindingKind) => {
		configureOrigins()
		const cookie = await seedOwnerSessionCookie()
		const ownerId = testStableUserIdFromEmail(ownerEmail)
		const foreignEmail = 'pkg-oauth-foreign@example.com'
		if (bindingKind === 'app') {
			await seedOwnerPackageApp('sibling')
		} else {
			await seedAccount({
				db: env.APP_DB,
				email: foreignEmail,
				username: 'oauth-foreign',
			})
			await seedOwnerPackageApp('demo', {
				email: foreignEmail,
				username: 'oauth-foreign',
			})
		}
		const now = '2026-10-16T00:00:00.000Z'
		const hostnameFor = (label: string) => `${label}.${bindingKind}.example`
		const addHostname = (
			label: string,
			hostnameStatus = 'active',
			sslStatus = 'active',
			foreign = false,
		) =>
			env.APP_DB.prepare(
				`INSERT INTO package_app_custom_hostnames (
					id, hostname, binding_kind, package_id, org_id,
					hostname_status, ssl_status, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
				.bind(
					hostnameFor(label),
					hostnameFor(label),
					bindingKind,
					bindingKind === 'app'
						? `pkg-oauth-${ownerUsername}-${foreign ? 'sibling' : 'demo'}`
						: null,
					bindingKind === 'org'
						? foreign
							? testStableUserIdFromEmail(foreignEmail)
							: ownerId
						: null,
					hostnameStatus,
					sslStatus,
					now,
					now,
				)
				.run()
		await addHostname('a-first')
		await addHostname('z-second')
		await addHostname('pending', 'pending', 'active')
		await addHostname('unverified', 'active', 'pending_validation')
		await addHostname('removed')
		await addHostname('taken-down')
		await addHostname('foreign', 'active', 'active', true)

		const authorizeFor = async (label: string, init?: RequestInit) => {
			const url = new URL(packageAppOauthPaths.authorize, appOrigin)
			url.searchParams.set('response_type', 'code')
			url.searchParams.set('client_id', `${ownerUsername}/demo`)
			url.searchParams.set(
				'redirect_uri',
				`https://${hostnameFor(label)}${packageAppOauthPaths.callback}`,
			)
			url.searchParams.set('code_challenge', 'a'.repeat(43))
			url.searchParams.set('code_challenge_method', 'S256')
			return workerFetch(url, init)
		}

		for (const label of ['a-first', 'z-second']) {
			const hostname = hostnameFor(label)
			const hostLogin = new URL(
				packageAppOauthPaths.login,
				`https://${hostname}`,
			)
			if (bindingKind === 'org') hostLogin.searchParams.set('app', 'demo')
			const login = await workerFetch(hostLogin)
			if (!(login instanceof Response)) throw new Error('Expected host login')
			expect(login.status).toBe(302)
			const authorize = new URL(login.headers.get('Location') ?? '', appOrigin)
			expect(authorize.origin).toBe(appOrigin)
			expect(authorize.pathname).toBe(packageAppOauthPaths.authorize)
			expect(authorize.searchParams.get('redirect_uri')).toBe(
				`https://${hostname}${packageAppOauthPaths.callback}`,
			)
			const response = await workerFetch(authorize)
			if (!(response instanceof Response)) throw new Error('Expected sign-in')
			expect(response.status).toBe(302)
			expect(
				new URL(response.headers.get('Location') ?? '', appOrigin).pathname,
			).toBe('/login')
		}

		for (const label of ['removed', 'taken-down']) {
			const response = await authorizeFor(label)
			if (!(response instanceof Response)) throw new Error('Expected sign-in')
			expect(response.status).toBe(302)
		}
		await deletePackageAppCustomHostname({
			env,
			orgId: ownerId,
			hostname: hostnameFor('removed'),
		})
		await adminRemovePackageAppCustomHostname({
			env,
			hostname: hostnameFor('taken-down'),
		})

		for (const label of [
			'pending',
			'unverified',
			'removed',
			'taken-down',
			'foreign',
		]) {
			const response = await authorizeFor(label, {
				headers: { Cookie: cookie },
			})
			if (!(response instanceof Response))
				throw new Error('Expected redirect refusal')
			expect(response.status).toBe(400)
			expect(response.headers.get('Location')).toBeNull()
			await expect(response.text()).resolves.toMatch(/redirect_uri/)
		}
	},
)

test('package-app OAuth authorize returns authenticated consent claims without issuing a code', async () => {
	configureOrigins()
	const sessionCookie = await seedOwnerSessionCookie()
	const verifier = 'oauth-workers-test-verifier-32chars!!'
	const challenge = await createS256CodeChallenge(verifier)
	const redirectUri = `https://${ownerUsername}.packages.isolated.test${packageAppOauthPaths.callback}`
	const url = new URL(packageAppOauthPaths.authorize, appOrigin)
	url.searchParams.set('response_type', 'code')
	url.searchParams.set('client_id', `${ownerUsername}/demo`)
	url.searchParams.set('redirect_uri', redirectUri)
	url.searchParams.set('state', 'state-2')
	url.searchParams.set('code_challenge', challenge)
	url.searchParams.set('code_challenge_method', 'S256')
	url.searchParams.set('scope', 'email')

	const response = await workerFetch(url, {
		headers: { Cookie: sessionCookie },
	})
	expect(response).not.toBeInstanceOf(Response)
	if (response instanceof Response)
		throw new Error('Expected authenticated consent data')
	expect(response.consent).toMatchObject({
		ok: true,
		clientId: `${ownerUsername}/demo`,
		redirectUri,
		publisherUsername: ownerUsername,
		claimLabels: expect.arrayContaining(['See your email address']),
		hiddenFields: {
			state: 'state-2',
			code_challenge: challenge,
			code_challenge_method: 'S256',
			redirect_uri: redirectUri,
			scope: 'profile email',
		},
	})
	expect(response.consent.optionalScopes).toEqual([
		{ scope: 'email', label: 'See your email address' },
	])
})

test('package-app consent does not repeat required scopes in already allowed claims', async () => {
	configureOrigins()
	const cookie = await seedOwnerSessionCookie()
	await env.APP_DB.prepare(
		`INSERT OR REPLACE INTO package_app_oauth_grants (
			id, person_id, org_username, kody_id, scopes, created_at, revoked_at, last_used_at
		) VALUES (?, ?, ?, ?, 'profile', ?, NULL, NULL)`,
	)
		.bind(
			'profile-only-grant',
			testStableUserIdFromEmail(ownerEmail),
			ownerUsername,
			'demo',
			'2026-10-16T00:00:00.000Z',
		)
		.run()
	const challenge = await createS256CodeChallenge(
		'oauth-workers-test-verifier-32chars!!',
	)
	const url = new URL(packageAppOauthPaths.authorize, appOrigin)
	url.searchParams.set('response_type', 'code')
	url.searchParams.set('client_id', `${ownerUsername}/demo`)
	url.searchParams.set(
		'redirect_uri',
		`https://${ownerUsername}.packages.isolated.test${packageAppOauthPaths.callback}`,
	)
	url.searchParams.set('code_challenge', challenge)
	url.searchParams.set('code_challenge_method', 'S256')
	url.searchParams.set('scope', 'email')

	const response = await workerFetch(url, {
		headers: { Cookie: cookie },
	})
	if (response instanceof Response) throw new Error('Expected consent data')
	expect(response.consent.alreadyAllowedScopes).toEqual([])
	expect(response.consent.alreadyAllowedLabels).toEqual([])
	await env.APP_DB.prepare('DELETE FROM package_app_oauth_grants WHERE id = ?')
		.bind('profile-only-grant')
		.run()
})

test('package-app consent rejects chosen scopes that were not requested', async () => {
	configureOrigins()
	const cookie = await seedOwnerSessionCookie()
	const challenge = await createS256CodeChallenge(
		'oauth-workers-test-verifier-32chars!!',
	)
	const authorizeUrl = new URL(packageAppOauthPaths.authorize, appOrigin)
	authorizeUrl.searchParams.set('response_type', 'code')
	authorizeUrl.searchParams.set('client_id', `${ownerUsername}/demo`)
	authorizeUrl.searchParams.set(
		'redirect_uri',
		`https://${ownerUsername}.packages.isolated.test${packageAppOauthPaths.callback}`,
	)
	authorizeUrl.searchParams.set('code_challenge', challenge)
	authorizeUrl.searchParams.set('code_challenge_method', 'S256')
	authorizeUrl.searchParams.set('scope', 'profile')
	const consent = await workerFetch(authorizeUrl, {
		headers: { Cookie: cookie },
	})
	if (consent instanceof Response) throw new Error('Expected consent data')
	const form = new URLSearchParams({
		...consent.consent.hiddenFields,
		selected_scopes: 'profile email',
		decision: 'approve',
	})
	const response = await workerFetch(authorizeUrl, {
		method: 'POST',
		headers: {
			Cookie: cookie,
			Origin: appOrigin,
			'Content-Type': 'application/x-www-form-urlencoded',
		},
		body: form,
	})
	expect(response).toBeInstanceOf(Response)
	if (!(response instanceof Response))
		throw new Error('Expected rejected scope')
	expect(response.status).toBe(403)
})

test.each([
	{ choice: '', expected: 'profile', status: 302 },
	{ choice: 'work', expected: 'need:calendar profile', status: 302 },
	{ choice: 'unavailable', expected: null, status: 400 },
	{ choice: 'unchecked', expected: 'profile', status: 302 },
	{ choice: 'checked', expected: 'need:calendar profile', status: 302 },
	{ choice: 'missing', expected: null, status: 400 },
])(
	'optional account consent uses only an explicit choice ($choice)',
	async ({ choice, expected, status }) => {
		calendarRequired.mockReturnValue(false)
		calendarKind.mockReturnValue('oauth')
		usableCredentials.mockResolvedValue(
			['home', 'work'].map((id) => ({
				id,
				name: id,
				kind: 'oauth',
				provider: 'calendar',
				hosts: [],
				scope: 'personal',
				packageId: null,
				expired: false,
			})),
		)
		const slug = 'optional-calendar-' + (choice || 'declined')
		try {
			const { url, cookie, consent } = await loadExecutorConsent(slug)
			expect(consent.optionalScopes.map((x) => x.scope)).toContain(
				'need:calendar',
			)
			const form = new URLSearchParams({
				...consent.hiddenFields,
				selected_scopes: 'profile',
				decision: 'approve',
			})
			if (choice === 'checked' || choice === 'unchecked') {
				// Previously rendered forms sent the recommended ID either way.
				form.set('credential_need:calendar', 'work')
				if (choice === 'checked')
					form.append('selected_scopes', 'need:calendar')
			} else if (choice === 'missing') {
				form.append('selected_scopes', 'need:calendar')
			} else form.set('allow_credential:calendar', choice)
			// An opt-in outside the requested needs must never become a scope.
			form.set('allow_credential:unrequested', 'home')
			const response = await workerFetch(url, {
				method: 'POST',
				headers: {
					Cookie: cookie,
					Origin: appOrigin,
					'Content-Type': 'application/x-www-form-urlencoded',
				},
				body: form,
			})
			if (!(response instanceof Response))
				throw Error('Expected consent decision')
			expect(response.status).toBe(status)
			if (expected) {
				const location = new URL(response.headers.get('Location') ?? '')
				const code = await consumePackageAppOauthCode({
					env,
					code: location.searchParams.get('code') ?? '',
					redirectUri: consent.redirectUri,
					codeVerifier: 'oauth-workers-test-verifier-32chars!!',
				})
				expect(code?.scopes.sort().join(' ')).toBe(expected)
			}
			const row = await env.APP_DB.prepare(
				`SELECT g.scopes,m.credential_ids_json FROM package_app_oauth_grants g
			LEFT JOIN package_app_grant_credential_mappings m ON m.grant_id=g.id AND m.need_key='calendar'
			WHERE g.kody_id=?`,
			)
				.bind(slug)
				.first<{ scopes: string; credential_ids_json: string | null }>()
			expect(row?.scopes ?? null).toBe(expected)
			expect(JSON.parse(row?.credential_ids_json ?? '[]')).toEqual(
				expected?.includes('need:calendar') ? ['work'] : [],
			)
		} finally {
			calendarRequired.mockReset()
			calendarKind.mockReset()
			usableCredentials.mockReset()
			await env.APP_DB.batch([
				env.APP_DB.prepare(
					'DELETE FROM package_app_grant_credential_mappings WHERE grant_id IN (SELECT id FROM package_app_oauth_grants WHERE kody_id = ?)',
				).bind(slug),
				env.APP_DB.prepare(
					'DELETE FROM package_app_oauth_grants WHERE kody_id = ?',
				).bind(slug),
			])
		}
	},
)

test('package-app consent rejects a forged credential id on approval', async () => {
	const scenario = await loadExecutorConsent('forged-credential')
	const form = new URLSearchParams()
	for (const [name, value] of Object.entries(scenario.consent.hiddenFields))
		form.append(name, value)
	form.append('selected_scopes', 'profile')
	form.append('selected_scopes', 'need:calendar')
	form.set('credential_need:calendar', 'forged-credential-id')
	form.set('decision', 'approve')
	const response = await workerFetch(scenario.url, {
		method: 'POST',
		headers: {
			Cookie: scenario.cookie,
			Origin: appOrigin,
			'Content-Type': 'application/x-www-form-urlencoded',
		},
		body: form,
	})

	expect(response).toBeInstanceOf(Response)
	if (!(response instanceof Response))
		throw new Error('Expected forged credential refusal')
	expect(response.status).toBe(400)
	await expect(response.text()).resolves.toContain(
		'The selected credential for calendar is no longer available',
	)
})

test('package-app consent keeps a required executor scope selected on approval', async () => {
	const scenario = await loadExecutorConsent('required-credential')
	const form = new URLSearchParams()
	for (const [name, value] of Object.entries(scenario.consent.hiddenFields))
		form.append(name, value)
	form.append('selected_scopes', 'profile')
	form.set('decision', 'approve')
	const response = await workerFetch(scenario.url, {
		method: 'POST',
		headers: {
			Cookie: scenario.cookie,
			Origin: appOrigin,
			'Content-Type': 'application/x-www-form-urlencoded',
		},
		body: form,
	})

	expect(response).toBeInstanceOf(Response)
	if (!(response instanceof Response))
		throw new Error('Expected required credential selection response')
	expect(response.status).toBe(400)
	await expect(response.text()).resolves.toContain(
		'Choose a credential for the calendar need',
	)
})

test('package-app consent form submits rendered fields and redirects with a code', async () => {
	configureOrigins()
	const cookie = await seedOwnerSessionCookie()
	const challenge = await createS256CodeChallenge(
		'oauth-workers-test-verifier-32chars!!',
	)
	const authorizeUrl = new URL(packageAppOauthPaths.authorize, appOrigin)
	authorizeUrl.searchParams.set('response_type', 'code')
	authorizeUrl.searchParams.set('client_id', `${ownerUsername}/demo`)
	authorizeUrl.searchParams.set(
		'redirect_uri',
		`https://${ownerUsername}.packages.isolated.test${packageAppOauthPaths.callback}`,
	)
	authorizeUrl.searchParams.set('state', 'rendered-form-state')
	authorizeUrl.searchParams.set('code_challenge', challenge)
	authorizeUrl.searchParams.set('code_challenge_method', 'S256')
	authorizeUrl.searchParams.set('scope', 'email')

	const consent = await workerFetch(authorizeUrl, {
		headers: { Cookie: cookie },
	})
	if (consent instanceof Response) throw new Error('Expected consent data')
	const form = new URLSearchParams()
	for (const [name, value] of Object.entries(consent.consent.hiddenFields))
		form.append(name, value)
	for (const { scope } of consent.consent.optionalScopes)
		form.append('selected_scopes', scope)
	for (const scope of consent.consent.requiredScopes)
		form.append('selected_scopes', scope)
	form.append('decision', 'approve')
	expect(form.get('scope')).toBe('profile email')
	expect(form.getAll('selected_scopes')).toEqual(['email', 'profile'])
	const response = await workerFetch(authorizeUrl, {
		method: 'POST',
		headers: {
			Cookie: cookie,
			Origin: appOrigin,
			'Content-Type': 'application/x-www-form-urlencoded',
		},
		body: form,
	})
	expect(response).toBeInstanceOf(Response)
	if (!(response instanceof Response))
		throw new Error('Expected app callback redirect')
	expect(response.status).toBe(302)
	const location = new URL(response.headers.get('Location') ?? '')
	expect(location.origin).toBe(
		`https://${ownerUsername}.packages.isolated.test`,
	)
	expect(location.pathname).toBe(packageAppOauthPaths.callback)
	expect(location.searchParams.get('code')).toBeTruthy()
	expect(location.searchParams.get('state')).toBe('rendered-form-state')
	await env.APP_DB.prepare(
		`DELETE FROM package_app_oauth_grants
		 WHERE person_id = ? AND org_username = ? AND kody_id = ?`,
	)
		.bind(testStableUserIdFromEmail(ownerEmail), ownerUsername, 'demo')
		.run()
})

test('package-app consent skip can be forced with prompt=consent', async () => {
	configureOrigins()
	const cookie = await seedOwnerSessionCookie()
	const challenge = await createS256CodeChallenge(
		'oauth-workers-test-verifier-32chars!!',
	)
	const authorizeUrl = new URL(packageAppOauthPaths.authorize, appOrigin)
	authorizeUrl.searchParams.set('response_type', 'code')
	authorizeUrl.searchParams.set('client_id', `${ownerUsername}/demo`)
	authorizeUrl.searchParams.set(
		'redirect_uri',
		`https://${ownerUsername}.packages.isolated.test${packageAppOauthPaths.callback}`,
	)
	authorizeUrl.searchParams.set('code_challenge', challenge)
	authorizeUrl.searchParams.set('code_challenge_method', 'S256')
	authorizeUrl.searchParams.set('scope', 'profile')
	const response = await handlePackageAppOauthAuthorizeRequest(
		new Request(authorizeUrl, { headers: { Cookie: cookie } }),
		env,
	)
	expect(response).toBeInstanceOf(Response)
	if (!(response instanceof Response))
		throw new Error('Expected executor consent skip redirect')
	expect(response.status).toBe(302)
	expect(response.headers.get('Location')).toContain('code=')

	authorizeUrl.searchParams.set('prompt', 'consent')
	const result = await handlePackageAppOauthAuthorizeRequest(
		new Request(authorizeUrl, { headers: { Cookie: cookie } }),
		env,
	)

	expect(result).not.toBeInstanceOf(Response)
	expect(result).toHaveProperty('consent')
})

test('authenticated consent decisions reject a foreign origin before creating a grant', async () => {
	configureOrigins()
	const cookie = await seedOwnerSessionCookie()
	const challenge = await createS256CodeChallenge(
		'oauth-workers-test-verifier-32chars!!',
	)
	const response = await workerFetch(
		new URL(packageAppOauthPaths.authorize, appOrigin),
		{
			method: 'POST',
			headers: {
				Cookie: cookie,
				Origin: 'https://evil.example',
				'Content-Type': 'application/x-www-form-urlencoded',
			},
			body: new URLSearchParams({
				response_type: 'code',
				client_id: `${ownerUsername}/demo`,
				redirect_uri: `https://${ownerUsername}.packages.isolated.test${packageAppOauthPaths.callback}`,
				code_challenge: challenge,
				code_challenge_method: 'S256',
				scope: 'email',
				decision: 'approve',
			}),
		},
	)
	expect(response).toBeInstanceOf(Response)
	if (!(response instanceof Response))
		throw new Error('Expected origin refusal')
	expect(response.status).toBe(403)
	const row = await env.APP_DB.prepare(
		'SELECT COUNT(*) AS count FROM package_app_oauth_grants',
	).first<{ count: number }>()
	expect(row?.count).toBe(0)
})

test('package-app OAuth authorize rejects client_id that is not a published package app', async () => {
	configureOrigins()
	const sessionCookie = await seedOwnerSessionCookie()
	const verifier = 'oauth-workers-test-verifier-32chars!!'
	const challenge = await createS256CodeChallenge(verifier)
	const url = new URL(packageAppOauthPaths.authorize, appOrigin)
	url.searchParams.set('response_type', 'code')
	// Bogus subdomain-shaped owner label — no such published package.
	url.searchParams.set('client_id', 'kentcdodds-world-builder/world-builder')
	url.searchParams.set(
		'redirect_uri',
		`https://kentcdodds-world-builder.packages.isolated.test${packageAppOauthPaths.callback}`,
	)
	url.searchParams.set('state', 'state-bogus')
	url.searchParams.set('code_challenge', challenge)
	url.searchParams.set('code_challenge_method', 'S256')
	url.searchParams.set('scope', 'profile')

	const response = await workerFetch(url, {
		headers: { Cookie: sessionCookie },
	})
	if (!(response instanceof Response))
		throw new Error('Expected OAuth protocol response')
	expect(response.status).toBe(400)
	await expect(response.text()).resolves.toMatch(
		/invalid_client|published package app/,
	)
})

test('package-app OAuth login on unverified subdomain label rejects without trusting the host as owner', async () => {
	configureOrigins()
	await seedOwnerSessionCookie()
	const loginUrl = new URL(
		`https://kentcdodds-world-builder.packages.isolated.test${packageAppOauthPaths.login}`,
	)
	loginUrl.searchParams.set('app', 'world-builder')
	const response = await workerFetch(loginUrl)
	if (!(response instanceof Response))
		throw new Error('Expected OAuth protocol response')
	expect(response.status).toBe(400)
	const body = await response.text()
	expect(body).toMatch(/Unknown or unpublished package app/)
	expect(response.headers.get('Location')).toBeNull()
})

test('package-app OAuth login on a real owner subdomain redirects to authorize with that client_id', async () => {
	configureOrigins()
	await seedOwnerSessionCookie()
	const loginUrl = new URL(
		`https://${ownerUsername}.packages.isolated.test${packageAppOauthPaths.login}`,
	)
	loginUrl.searchParams.set('app', 'demo')
	loginUrl.searchParams.set('scope', 'profile need:calendar')
	loginUrl.searchParams.set('prompt', 'consent')
	const response = await workerFetch(loginUrl)
	if (!(response instanceof Response))
		throw new Error('Expected OAuth protocol response')
	expect(response.status).toBe(302)
	const location = response.headers.get('Location')
	expect(location).toBeTruthy()
	const authorize = new URL(location!)
	expect(authorize.origin).toBe(appOrigin)
	expect(authorize.pathname).toBe('/oauth/package-app/authorize')
	expect(authorize.searchParams.get('client_id')).toBe(`${ownerUsername}/demo`)
	expect(authorize.searchParams.get('prompt')).toBe('consent')
})

test('local inline package-app OAuth keeps its request origin through consent', async () => {
	configureOrigins()
	const sessionCookie = await seedOwnerSessionCookie(false)
	const mutableEnv = env as unknown as Record<string, string | undefined>
	const previousLocalDev = mutableEnv.WRANGLER_IS_LOCAL_DEV
	mutableEnv.WRANGLER_IS_LOCAL_DEV = 'true'

	try {
		const localOrigin = 'http://localhost:8788'
		const loginUrl = new URL(packageAppOauthPaths.login, localOrigin)
		loginUrl.searchParams.set('org', ownerUsername)
		loginUrl.searchParams.set('app', 'demo')
		loginUrl.searchParams.set('scope', 'email')
		loginUrl.searchParams.set('return_to', '/packages/demo')

		const login = await workerFetch(loginUrl)
		if (!(login instanceof Response))
			throw new Error('Expected OAuth login redirect')
		expect(login.status).toBe(302)
		const location = login.headers.get('Location')
		expect(location).toBeTruthy()
		const authorizeUrl = new URL(location!)
		expect(authorizeUrl.origin).toBe(localOrigin)
		expect(authorizeUrl.pathname).toBe(packageAppOauthPaths.authorize)

		const consent = await workerFetch(authorizeUrl, {
			headers: { Cookie: sessionCookie },
		})
		if (consent instanceof Response)
			throw new Error('Expected authenticated consent data')
		expect(consent.consent).toMatchObject({
			ok: true,
			clientId: `${ownerUsername}/demo`,
			redirectUri: `${localOrigin}${packageAppOauthPaths.callback}`,
		})
		expect(consent.consent.hiddenFields.scope).toBe('profile email')

		const denied = await workerFetch(authorizeUrl, {
			method: 'POST',
			headers: {
				Cookie: sessionCookie,
				Origin: localOrigin,
				'Content-Type': 'application/x-www-form-urlencoded',
			},
			body: new URLSearchParams({
				...consent.consent.hiddenFields,
				selected_scopes: 'profile',
				decision: 'deny',
			}),
		})
		if (!(denied instanceof Response))
			throw new Error('Expected consent decision redirect')
		expect(denied.status).toBe(302)
		const callback = new URL(denied.headers.get('Location')!)
		expect(callback.origin).toBe(localOrigin)
		expect(callback.pathname).toBe(packageAppOauthPaths.callback)
		expect(callback.searchParams.get('error')).toBe('access_denied')
	} finally {
		mutableEnv.WRANGLER_IS_LOCAL_DEV = previousLocalDev
	}
})

test.each(['secret', 'oauth'])(
	'consent selects the previous %s grant but never guesses between OAuth accounts',
	async (kind) => {
		calendarKind.mockReturnValue(kind)
		const a = kind + '-a'
		const b = kind + '-b'
		const calendarCredential = (id: string) => ({
			id,
			name: id,
			kind,
			provider: 'calendar',
			hosts: [],
			scope: 'personal',
			packageId: null,
			expired: false,
		})
		usableCredentials.mockResolvedValue([
			calendarCredential(a),
			calendarCredential(b),
		])
		try {
			const slug = 'renewed-credential-' + kind
			usableCredentials.mockResolvedValueOnce([calendarCredential(a)])
			const single = await loadExecutorConsent(slug)
			expect(single.consent.executorNeeds[0]?.recommendedCredentialId).toBe(a)
			const first = await loadExecutorConsent(slug)
			expect(first.consent.executorNeeds[0]?.recommendedCredentialId).toBe(
				kind === 'oauth' ? null : a,
			)
			const personId = testStableUserIdFromEmail(ownerEmail)
			await env.APP_DB.prepare(
				"INSERT OR REPLACE INTO credential_provider_defaults(org_id,person_id,provider,credential_id) VALUES (?,?,'calendar',?)",
			)
				.bind(personId, personId, a)
				.run()
			const suggested = await loadExecutorConsent(slug)
			expect(suggested.consent.executorNeeds[0]?.recommendedCredentialId).toBe(
				a,
			)
			const form = new URLSearchParams()
			for (const [name, value] of Object.entries(first.consent.hiddenFields))
				form.append(name, value)
			form.append('selected_scopes', 'profile')
			form.append('selected_scopes', 'need:calendar')
			form.set('credential_need:calendar', b)
			form.set('decision', 'approve')
			const approved = await workerFetch(first.url, {
				method: 'POST',
				headers: {
					Cookie: first.cookie,
					Origin: appOrigin,
					'Content-Type': 'application/x-www-form-urlencoded',
				},
				body: form,
			})
			if (!(approved instanceof Response)) throw new Error('Expected redirect')
			expect(approved.status).toBe(302)

			// Account A ranks first by usage, but the visitor chose B.
			const grant = await env.APP_DB.prepare(
				`SELECT person_id FROM package_app_oauth_grants WHERE kody_id = ?`,
			)
				.bind(slug)
				.first<{ person_id: string }>()
			for (const other of ['other-app-1', 'other-app-2']) {
				await env.APP_DB.prepare(
					`INSERT OR REPLACE INTO package_app_oauth_grants
				 (id, person_id, org_username, kody_id, scopes, created_at)
				 VALUES (?, ?, ?, ?, 'profile need:calendar', '2026-10-16T00:00:00.000Z')`,
				)
					.bind(
						`grant-${kind}-${other}`,
						grant!.person_id,
						ownerUsername,
						kind + other,
					)
					.run()
				await env.APP_DB.prepare(
					`INSERT OR REPLACE INTO package_app_grant_credential_mappings
				 (grant_id, need_key, credential_ids_json, created_at, updated_at)
				 VALUES (?, 'calendar', ?, '2026-10-16T00:00:00.000Z', '2026-10-16T00:00:00.000Z')`,
				)
					.bind(`grant-${kind}-${other}`, JSON.stringify([a]))
					.run()
			}

			const renewed = await loadExecutorConsent(slug)
			const need = renewed.consent.executorNeeds.find(
				(item) => item.key === 'calendar',
			)
			expect(need?.credentials.map(({ id }) => id)).toEqual([a, b])
			expect(need?.recommendedCredentialId).toBe(b)
		} finally {
			await env.APP_DB.prepare(
				"DELETE FROM credential_provider_defaults WHERE provider='calendar' AND person_id=?",
			)
				.bind(testStableUserIdFromEmail(ownerEmail))
				.run()
			calendarKind.mockReset()
			usableCredentials.mockResolvedValue([])
		}
	},
)

async function buildDemoAuthorizeUrl() {
	const authorizeUrl = new URL(packageAppOauthPaths.authorize, appOrigin)
	authorizeUrl.searchParams.set('response_type', 'code')
	authorizeUrl.searchParams.set('client_id', `${ownerUsername}/demo`)
	authorizeUrl.searchParams.set(
		'redirect_uri',
		`https://${ownerUsername}.packages.isolated.test${packageAppOauthPaths.callback}`,
	)
	authorizeUrl.searchParams.set(
		'code_challenge',
		await createS256CodeChallenge('oauth-workers-test-verifier-32chars!!'),
	)
	authorizeUrl.searchParams.set('code_challenge_method', 'S256')
	authorizeUrl.searchParams.set('scope', 'profile')
	return authorizeUrl
}

test('signed-out authorize handles existing and missing clients uniformly', async () => {
	configureOrigins()
	await seedOwnerSessionCookie()
	const authorizeUrl = await buildDemoAuthorizeUrl()

	const first = await workerFetch(authorizeUrl)
	if (!(first instanceof Response)) throw new Error('Expected login redirect')
	expect(first.status).toBe(302)
	const login = new URL(first.headers.get('Location') ?? '')
	expect(login.pathname).toBe('/login')
	const redirectTo = new URL(
		login.searchParams.get('redirectTo') ?? '',
		appOrigin,
	)
	expect(redirectTo.pathname).toBe(packageAppOauthPaths.authorize)
	expect(redirectTo.searchParams.get('login_attempt')).toBe('1')
	expect(redirectTo.searchParams.get('client_id')).toBe(`${ownerUsername}/demo`)

	const second = await workerFetch(redirectTo)
	if (!(second instanceof Response)) throw new Error('Expected error page')
	expect(second.status).toBe(400)
	expect(second.headers.get('Location')).toBeNull()
	expect(second.headers.get('Content-Type')).toContain('text/html')
	const errorPage = await second.text()
	expect(errorPage).toContain('Sign in again from the app to continue.')
	const unknown = new URL(authorizeUrl)
	unknown.searchParams.set('client_id', `${ownerUsername}/missing`)
	const unknownFirst = await workerFetch(unknown)
	if (!(unknownFirst instanceof Response))
		throw new Error('Expected login redirect')
	expect(unknownFirst.status).toBe(first.status)
	const unknownLogin = new URL(unknownFirst.headers.get('Location') ?? '')
	expect(unknownLogin.pathname).toBe(login.pathname)
	const unknownSecond = await workerFetch(
		new URL(unknownLogin.searchParams.get('redirectTo') ?? '', appOrigin),
	)
	if (!(unknownSecond instanceof Response))
		throw new Error('Expected error page')
	expect(unknownSecond.status).toBe(second.status)
	expect(unknownSecond.headers.get('Location')).toBeNull()
	await expect(unknownSecond.text()).resolves.toBe(errorPage)
})

test('authorize clears both cookies when the app gate refuses a remembered session', async () => {
	configureOrigins()
	await seedOwnerSessionCookie()
	const original = await createAuthCookie(
		{
			stableUserId: testStableUserIdFromEmail(ownerEmail),
			email: ownerEmail,
			rememberMe: true,
		},
		true,
		Date.now() - 15 * 86_400_000,
	)
	const primary = original.split(';')[0]!
	const renewed = await readParsedAuthSession(
		new Request(appOrigin, { headers: { Cookie: primary } }),
	)
	const cookie = primary + '; ' + renewed!.setCookie!.split(';')[0]!
	await env.APP_DB.prepare(
		`UPDATE users SET suspended_at = '2026-11-14 00:00:00' WHERE email = ?`,
	)
		.bind(ownerEmail)
		.run()
	try {
		const response = await workerFetch(await buildDemoAuthorizeUrl(), {
			headers: { Cookie: cookie },
		})
		if (!(response instanceof Response)) throw new Error('Expected error page')
		expect(response.status).toBe(400)
		expect(response.headers.get('Location')).toBeNull()
		const expired = response.headers.getSetCookie()
		expect(expired).toContainEqual(
			expect.stringMatching(/^__Host-kody_session=.*Max-Age=0/),
		)
		expect(expired).toContainEqual(
			expect.stringMatching(/^__Host-kody_session_renewal=.*Max-Age=0/),
		)
		expect(await response.text()).toContain(
			'Sign in again from the app to continue.',
		)
	} finally {
		await env.APP_DB.prepare(
			`UPDATE users SET suspended_at = NULL WHERE email = ?`,
		)
			.bind(ownerEmail)
			.run()
	}
})

test('issued codes carry the expiry of the session authorize already accepted', async () => {
	configureOrigins()
	const cookie = await seedOwnerSessionCookie()
	const before = Date.now()
	const response = await handlePackageAppOauthAuthorizeRequest(
		new Request(await buildDemoAuthorizeUrl(), { headers: { Cookie: cookie } }),
		env,
	)
	if (!(response instanceof Response)) throw new Error('Expected code redirect')
	expect(response.status).toBe(302)
	const location = new URL(response.headers.get('Location') ?? '')
	expect(location.searchParams.get('code')).toBeTruthy()
	const rows = await env.APP_DB.prepare(
		'SELECT payload FROM package_app_oauth_codes',
	).all<{ payload: string }>()
	const expiries = rows.results.map(
		(row) =>
			(JSON.parse(row.payload) as { sessionExpiresAt: number })
				.sessionExpiresAt,
	)
	expect(expiries.some((expiresAt) => expiresAt > before)).toBe(true)
	expect(expiries.every((expiresAt) => expiresAt > 0)).toBe(true)
})
