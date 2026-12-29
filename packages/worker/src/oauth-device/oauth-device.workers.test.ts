import {
	applyD1Migrations,
	createExecutionContext,
	type D1Migration,
	waitOnExecutionContext,
} from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import { createAuthCookie, setAuthSessionSecret } from '#app/auth-session.ts'
import {
	buildCliClientIdMetadataDocument,
	cliOAuthCallbackUrl,
} from '#worker/cli-client-metadata.ts'
import { handleOpenApiRequest } from '#worker/open-api/http-handler.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { seedAccount } from '#worker/test-support/workers-seed.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { insertProfile } from '#worker/profiles/store.ts'
import { authenticateApiRequest } from '#worker/open-api/authenticate.ts'
import {
	checkPermission,
	computeEffectivePermissions,
} from '#worker/authorization/authorize.ts'
import { mintCliLoginDeviceToken } from '#worker/api-tokens/cli-login-device-token.ts'
import { resolveOAuthHelpers } from '#worker/oauth-helpers.ts'
import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider'
import { originWorkerHandler } from '../origin-handler.ts'
import { deviceCodeGrantType } from './device-grant.ts'
import {
	decideDeviceAuthorizationForPerson,
	deviceUserCodeRateLimit,
	lookupDeviceAuthorization,
} from './verification.ts'

vi.mock('../../start/server.ts', async () => ({
	renderNativeDocument: (await import('../../start/server/oauth-protocol.ts'))
		.handleOAuthAuthorizePost,
}))
vi.mock('@tanstack/react-start/server', () => ({ setResponseStatus: vi.fn() }))

const origin = 'https://heykody.dev'
const cliClientId = `${origin}/oauth/cli-client-metadata.json`
const resource = `${origin}/mcp`

const testEnv = env as Env & {
	TEST_MIGRATIONS: Array<D1Migration>
	TEST_AUDIT_MIGRATIONS: Array<D1Migration>
}
const unusedNamespace = {
	idFromName: () => {
		throw new Error('Unexpected Durable Object binding use')
	},
	get: () => {
		throw new Error('Unexpected Durable Object binding use')
	},
} as unknown as DurableObjectNamespace
const browserEnv = {
	...env,
	STORAGE_RUNNER: unusedNamespace,
	PACKAGE_REALTIME_SESSION: unusedNamespace,
	PACKAGE_APP_RATE_LIMIT_BUCKET: unusedNamespace,
	MCP_CLIENT_HUB: unusedNamespace,
} as Env

beforeAll(async () => {
	await applyD1Migrations(testEnv.APP_DB, testEnv.TEST_MIGRATIONS)
	await applyD1Migrations(testEnv.AUDIT_DB, testEnv.TEST_AUDIT_MIGRATIONS)
})

afterEach(() => {
	vi.unstubAllGlobals()
})

/** The provider resolves the CLI CIMD document over fetch; serve it locally. */
function serveCliMetadata() {
	const realFetch = globalThis.fetch
	vi.stubGlobal(
		'fetch',
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(input instanceof Request ? input.url : String(input))
			if (url.href === cliClientId) {
				return Response.json(buildCliClientIdMetadataDocument(origin))
			}
			return realFetch(input, init)
		},
	)
}

async function workerFetch(request: Request, bindings = env) {
	const handleFetch = originWorkerHandler.fetch
	if (!handleFetch) throw new Error('Expected the origin fetch handler.')
	const ctx = createExecutionContext()
	const response = await handleFetch(request, bindings, ctx)
	await waitOnExecutionContext(ctx)
	return response
}

function postForm(
	path: string,
	data: Record<string, string>,
	ip = '203.0.113.9',
) {
	return workerFetch(
		new Request(`${origin}${path}`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/x-www-form-urlencoded',
				'CF-Connecting-IP': ip,
			},
			body: new URLSearchParams(data),
		}),
	)
}

type DeviceStart = {
	device_code: string
	user_code: string
	verification_uri: string
	verification_uri_complete: string
	expires_in: number
	interval: number
}

async function startDevice(
	ip = `198.51.100.${Math.floor(Math.random() * 250)}`,
) {
	const response = await postForm(
		'/oauth/device_authorization',
		{ client_id: cliClientId, scope: 'profile email', resource },
		ip,
	)
	expect(response.status).toBe(200)
	return (await response.json()) as DeviceStart
}

/** Clears the poll clock so the next poll is on time. */
async function allowNextPoll() {
	await env.APP_DB.prepare(
		'UPDATE oauth_device_authorizations SET last_polled_at = NULL',
	).run()
}

async function poll(deviceCode: string, clientId = cliClientId) {
	const response = await postForm('/oauth/token', {
		grant_type: deviceCodeGrantType,
		device_code: deviceCode,
		client_id: clientId,
		resource,
	})
	return {
		status: response.status,
		body: (await response.json()) as Record<string, unknown>,
	}
}

async function seedPerson() {
	const email = `device-${crypto.randomUUID().slice(0, 8)}@example.com`
	await seedAccount({
		db: env.APP_DB,
		email,
		username: `dev${crypto.randomUUID().slice(0, 8)}`,
	})
	return { personId: testStableUserIdFromEmail(email), email }
}

function verificationRequest(ip = '192.0.2.10') {
	return new Request(`${origin}/device`, {
		headers: { 'CF-Connecting-IP': ip },
	})
}

test('discovery advertises the device endpoint and grant type', async () => {
	const response = await workerFetch(
		new Request(`${origin}/.well-known/oauth-authorization-server`),
	)
	const metadata = (await response.json()) as Record<string, unknown>
	expect(metadata.device_authorization_endpoint).toBe(
		`${origin}/oauth/device_authorization`,
	)
	expect(metadata.grant_types_supported).toContain(deviceCodeGrantType)
	expect(metadata.token_endpoint).toBe(`${origin}/oauth/token`)
})

test.each([
	'default',
	'dedicated home',
	'pinned',
	'narrowed',
	'third-party',
	'third-party all',
	'third-party selected',
] as const)(
	'browser CLI login preserves %s workspace access in the Desktop handoff',
	async (mode) => {
		serveCliMetadata()
		const person = await seedPerson()
		const other = await seedPerson()
		const all = mode === 'default' || mode === 'dedicated home'
		const thirdParty = mode.startsWith('third-party')
		const registration = thirdParty
			? await workerFetch(
					new Request(`${origin}/oauth/register`, {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({
							client_name: 'Test MCP client',
							redirect_uris: [cliOAuthCallbackUrl],
							token_endpoint_auth_method: 'none',
							grant_types: ['authorization_code', 'refresh_token'],
							response_types: ['code'],
						}),
					}),
				)
			: null
		if (registration) expect(registration.status).toBe(201)
		const clientId = registration
			? (await registration.json<{ client_id: string }>()).client_id
			: cliClientId
		const dedicatedId =
			mode === 'dedicated home' ? person.personId : other.personId
		await env.APP_DB.batch([
			env.APP_DB.prepare(
				'UPDATE orgs SET require_dedicated_connection = 1 WHERE id = ?',
			).bind(dedicatedId),
			env.APP_DB.prepare(
				"INSERT INTO org_memberships (user_id, org_id, role, created_at) VALUES (?, ?, 'member', ?)",
			).bind(person.personId, other.personId, new Date().toISOString()),
		])
		const dedicated = await env.APP_DB.prepare(
			'SELECT slug FROM orgs WHERE id = ?',
		)
			.bind(dedicatedId)
			.first<string>('slug')
		if (!dedicated) throw new Error('Missing dedicated workspace')
		setAuthSessionSecret(env.COOKIE_SECRET)
		const cookie = (
			await createAuthCookie(
				{
					stableUserId: person.personId,
					email: person.email,
					rememberMe: false,
				},
				true,
			)
		).split(';')[0]!
		const verifier =
			'test-cli-browser-pkce-verifier-with-more-than-43-characters'
		const digest = await crypto.subtle.digest(
			'SHA-256',
			new TextEncoder().encode(verifier),
		)
		const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
			.replaceAll('+', '-')
			.replaceAll('/', '_')
			.replace(/=+$/, '')
		const url = new URL('/oauth/authorize', origin)
		url.search = new URLSearchParams({
			client_id: clientId,
			redirect_uri: cliOAuthCallbackUrl,
			resource,
			response_type: 'code',
			scope: 'openid profile email',
			state: 'cli-browser-test',
			code_challenge: challenge,
			code_challenge_method: 'S256',
			...(mode === 'pinned' ? { org: dedicated } : {}),
		}).toString()
		const infoUrl = new URL(url)
		infoUrl.pathname = '/oauth/authorize-info'
		const info = await workerFetch(
			new Request(infoUrl, { headers: { Cookie: cookie } }),
			browserEnv,
		)
		expect(info.status).toBe(200)
		const data = await info.json<{ workspaceAccess?: unknown }>()
		if (mode === 'pinned') {
			expect(data.workspaceAccess).toBeUndefined()
		} else {
			expect(data.workspaceAccess).toEqual({
				included: [expect.any(String)],
				excluded: [dedicated],
				allowsSelection: thirdParty,
			})
		}
		const approved = await workerFetch(
			new Request(url, {
				method: 'POST',
				headers: {
					Cookie: cookie,
					Accept: 'application/json',
					'Content-Type': 'application/x-www-form-urlencoded',
					...(mode === 'third-party selected'
						? { 'CF-Connecting-IP': '192.0.2.23' }
						: {}),
				},
				body: new URLSearchParams({
					decision: 'approve',
					...(mode === 'narrowed' || mode === 'third-party'
						? { workspace_access: 'single', org: dedicated }
						: mode === 'third-party all'
							? { workspace_access: 'all' }
							: mode === 'third-party selected'
								? {
										workspace_access: 'selected',
										workspace_org: (
											data.workspaceAccess as { included: Array<string> }
										).included[0]!,
									}
								: {}),
				}),
			}),
			browserEnv,
		)
		expect(approved.status).toBe(200)
		const { redirectTo } = await approved.json<{ redirectTo: string }>()
		const code = new URL(redirectTo).searchParams.get('code')!
		const exchanged = await postForm('/oauth/token', {
			grant_type: 'authorization_code',
			client_id: clientId,
			redirect_uri: cliOAuthCallbackUrl,
			code,
			code_verifier: verifier,
			resource,
		})
		expect(exchanged.status).toBe(200)
		const oauth = await exchanged.json<{ access_token: string }>()
		if (thirdParty) {
			const info = await workerFetch(
				new Request(`${origin}/oauth/userinfo`, {
					headers: { Authorization: `Bearer ${oauth.access_token}` },
				}),
			)
			expect(info.status).toBe(200)
			await expect(info.json()).resolves.toMatchObject({
				sub:
					mode === 'third-party'
						? `org:${dedicatedId}:user:${person.personId}`
						: person.personId,
			})
			return
		}
		const ctx = createExecutionContext()
		const deviceTokenPath =
			mode === 'dedicated home'
				? '/v1/tokens/device/?org=unavailable'
				: '/v1/tokens/device'
		const minted = await handleOpenApiRequest({
			env: { ...env, ...createInMemoryUserMeterEnv().env },
			appOrigin: origin,
			waitUntil: (promise) => ctx.waitUntil(promise),
			request: new Request(`https://api.heykody.dev${deviceTokenPath}`, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${oauth.access_token}`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ name: 'kody-cli', lifetime: 'long' }),
			}),
		})
		await waitOnExecutionContext(ctx)
		expect(minted.status).toBe(200)
		const token = await minted.json<{
			org_binding: string
			token: string
			login_org: { slug: string }
		}>()
		expect(token.org_binding).toBe(all ? 'user' : 'org')
		if (!all) expect(token.login_org.slug).toBe(dedicated)
		if (mode === 'dedicated home')
			expect(token.login_org.slug).not.toBe(dedicated)
		const desktop = await workerFetch(
			new Request(`${origin}/desktop/cli-grant`, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${token.token}`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ challenge }),
			}),
		)
		if (all) {
			expect(desktop.status).toBe(200)
			await expect(desktop.json()).resolves.toMatchObject({
				code: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
			})
		} else {
			expect(desktop.status).toBe(401)
		}
	},
	60_000,
)

test('device authorization returns RFC 8628 fields with a readable user code', async () => {
	const started = await startDevice()
	expect(started.user_code).toMatch(
		/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/,
	)
	expect(started.verification_uri).toBe(`${origin}/device`)
	expect(
		new URL(started.verification_uri_complete).searchParams.get('user_code'),
	).toBe(started.user_code)
	expect(started.expires_in).toBe(600)
	expect(started.interval).toBeGreaterThanOrEqual(5)
	const row = await env.APP_DB.prepare(
		'SELECT device_code_hash FROM oauth_device_authorizations WHERE device_code_hash = ?',
	)
		.bind(started.device_code)
		.first()
	expect(row).toBeNull()
})

test('other clients are refused at both endpoints', async () => {
	const start = await postForm('/oauth/device_authorization', {
		client_id: 'https://evil.example/client.json',
	})
	expect(start.status).toBe(400)
	expect(await start.json()).toMatchObject({ error: 'unauthorized_client' })

	const started = await startDevice()
	const wrong = await poll(
		started.device_code,
		'https://evil.example/client.json',
	)
	expect(wrong.body.error).toBe('unauthorized_client')
})

test('pending, slow_down, deny, and expiry', async () => {
	const person = await seedPerson()
	const pending = await startDevice()
	expect((await poll(pending.device_code)).body.error).toBe(
		'authorization_pending',
	)
	const tooFast = await poll(pending.device_code)
	expect(tooFast.body).toMatchObject({ error: 'slow_down', interval: 10 })

	const denied = await startDevice()
	await expect(
		decideDeviceAuthorizationForPerson({
			request: verificationRequest(),
			env,
			user: person,
			userCode: denied.user_code,
			decision: 'deny',
			orgSlug: null,
		}),
	).resolves.toEqual({ kind: 'denied' })
	await allowNextPoll()
	expect((await poll(denied.device_code)).body.error).toBe('access_denied')

	const expired = await startDevice()
	await env.APP_DB.prepare(
		'UPDATE oauth_device_authorizations SET expires_at = ? WHERE user_code = ?',
	)
		.bind(Math.floor(Date.now() / 1000) - 1, expired.user_code.replace('-', ''))
		.run()
	expect((await poll(expired.device_code)).body.error).toBe('expired_token')
	await expect(
		lookupDeviceAuthorization({
			request: verificationRequest(),
			env,
			user: person,
			userCode: expired.user_code,
		}),
	).resolves.toEqual({ kind: 'not_found' })
})

test('approved device gets provider tokens once; a reused device_code is refused', async () => {
	serveCliMetadata()
	const person = await seedPerson()
	const started = await startDevice()
	const lookup = await lookupDeviceAuthorization({
		request: verificationRequest(),
		env,
		user: person,
		userCode: started.user_code.toLowerCase(),
	})
	expect(lookup).toMatchObject({
		kind: 'found',
		request: {
			userCode: started.user_code,
			clientName: '@kodycodes/cli',
			scopes: ['profile', 'email'],
			allOrgCount: 1,
			selectedOrgSlug: null,
		},
	})
	await expect(
		decideDeviceAuthorizationForPerson({
			request: verificationRequest(),
			env,
			user: person,
			userCode: started.user_code,
			decision: 'approve',
			orgSlug: null,
		}),
	).resolves.toEqual({ kind: 'approved' })

	const granted = await poll(started.device_code)
	expect(granted.status).toBe(200)
	expect(granted.body).toMatchObject({ token_type: 'bearer' })
	expect(typeof granted.body.access_token).toBe('string')
	expect(typeof granted.body.refresh_token).toBe('string')
	const approved = await env.APP_DB.prepare(
		'SELECT org_access_json FROM oauth_device_authorizations WHERE user_code = ?',
	)
		.bind(started.user_code.replace('-', ''))
		.first<{ org_access_json: string }>()
	expect(JSON.parse(approved?.org_access_json ?? 'null')).toEqual({
		mode: 'all',
	})

	await allowNextPoll()
	const reused = await poll(started.device_code)
	expect(reused.status).toBe(400)
	expect(reused.body.error).toBe('invalid_grant')
}, 60_000)

test('a workspace requiring a dedicated connection can only be approved singly', async () => {
	const person = await seedPerson()
	const started = await startDevice()
	await env.APP_DB.prepare(
		'UPDATE orgs SET require_dedicated_connection = 1 WHERE id = ?',
	)
		.bind(person.personId)
		.run()
	const input = {
		request: verificationRequest(),
		env,
		user: person,
		userCode: started.user_code,
	}
	const lookup = await lookupDeviceAuthorization(input)
	expect(lookup).toMatchObject({
		kind: 'found',
		request: {
			allOrgCount: 0,
			excludedOrgCount: 1,
			includedOrgSlugs: [],
			excludedOrgSlugs: [expect.any(String)],
		},
	})
	if (lookup.kind !== 'found') throw new Error('Missing device authorization')
	const slug = lookup.request.orgs[0]?.slug
	expect(slug).toBeTruthy()
	await expect(
		decideDeviceAuthorizationForPerson({
			...input,
			decision: 'approve',
			orgSlug: null,
		}),
	).resolves.toMatchObject({ kind: 'org_error' })
	await expect(
		decideDeviceAuthorizationForPerson({
			...input,
			decision: 'approve',
			orgSlug: slug ?? null,
			requireSingleOrg: true,
		}),
	).resolves.toEqual({ kind: 'approved' })
	const approved = await env.APP_DB.prepare(
		'SELECT org_access_json FROM oauth_device_authorizations WHERE user_code = ?',
	)
		.bind(started.user_code.replace('-', ''))
		.first<{ org_access_json: string }>()
	expect(JSON.parse(approved?.org_access_json ?? 'null')).toEqual({
		mode: 'single',
		orgId: person.personId,
	})
})

test('profile approval survives device exchange and refresh, with live authorization on local execute', async () => {
	serveCliMetadata()
	const person = await seedPerson()
	const foreign = await seedPerson()
	const now = new Date().toISOString()
	const rootId = crypto.randomUUID()
	const profileId = crypto.randomUUID()
	const foreignProfileId = crypto.randomUUID()
	const expiredId = crypto.randomUUID()
	const wrongOrgId = crypto.randomUUID()
	async function insert(
		id: string,
		name: string,
		parentId: string | null,
		options: {
			personId?: string
			orgId?: string
			expiresAt?: string
		} = {},
	) {
		const orgId = options.orgId ?? person.personId
		await insertProfile(env.APP_DB, {
			row: {
				id,
				name,
				org_id: orgId,
				owner_kind: 'person',
				acting_user_id: options.personId ?? person.personId,
				parent_profile_id: parentId,
				depth: parentId ? 2 : 1,
				expires_at: options.expiresAt ?? null,
				revoked_at: null,
				revoked_by_user_id: null,
				created_by_user_id: person.personId,
				created_by_profile_id: null,
				created_at: now,
				updated_at: now,
			},
			grants: [
				{
					resourceType: 'org',
					resourceId: orgId,
					permissions: ['org:read', 'org:execute', 'search:read'],
				},
			],
		})
	}
	await insert(rootId, 'automation', null)
	await insert(profileId, 'release', rootId)
	await insert(foreignProfileId, 'foreign', null, {
		personId: foreign.personId,
	})
	await insert(wrongOrgId, 'wrong-org', null, { orgId: foreign.personId })
	await insert(expiredId, 'expired', null, { expiresAt: now })
	const started = await startDevice()
	const input = {
		request: verificationRequest(),
		env,
		user: person,
		userCode: started.user_code,
	}
	expect(await lookupDeviceAuthorization(input)).toMatchObject({
		kind: 'found',
		request: {
			orgs: [
				{
					profiles: [
						{ id: rootId, parentProfileId: null, grantCount: 1 },
						{ id: profileId, parentProfileId: rootId, grantCount: 1 },
					],
				},
			],
		},
	})
	for (const invalid of [foreignProfileId, wrongOrgId, expiredId]) {
		await expect(
			decideDeviceAuthorizationForPerson({
				...input,
				decision: 'approve',
				orgSlug: null,
				profileId: invalid,
			}),
		).resolves.toMatchObject({ kind: 'profile_error' })
	}
	await expect(
		decideDeviceAuthorizationForPerson({
			...input,
			decision: 'approve',
			orgSlug: null,
			profileId,
		}),
	).resolves.toEqual({ kind: 'approved' })
	const issued = await poll(started.device_code)
	expect(issued.status).toBe(200)
	const refreshed = await postForm('/oauth/token', {
		grant_type: 'refresh_token',
		refresh_token: String(issued.body.refresh_token),
		client_id: cliClientId,
		resource,
	})
	expect(refreshed.status).toBe(200)
	const tokens = [
		String(issued.body.access_token),
		String((await refreshed.json<{ access_token: string }>()).access_token),
	]
	const helpers = await resolveOAuthHelpers<OAuthHelpers>(env, {
		requestUrl: origin,
	})
	expect((await helpers?.listUserGrants(person.personId))?.items).toEqual([
		expect.objectContaining({
			metadata: expect.objectContaining({
				orgId: person.personId,
				personId: person.personId,
				profileId,
				orgAccess: { mode: 'single', orgId: person.personId },
			}),
		}),
	])
	const auth = (token: string) =>
		authenticateApiRequest({
			request: new Request(`${origin}/v1/capability-proxy/session`, {
				headers: { Authorization: `Bearer ${token}` },
			}),
			env,
			appOrigin: origin,
			allowMcpOauth: true,
			waitUntil: () => {},
		})
	for (const token of tokens) {
		const ctx = await auth(token)
		expect(ctx.callerContext.request?.credential).toMatchObject({
			profileId,
			profileChain: [rootId, profileId],
		})
		const access = await computeEffectivePermissions({
			env,
			request: ctx.callerContext.request!,
		})
		expect(checkPermission(access, 'search:read').allowed).toBe(true)
		expect(checkPermission(access, 'org:execute').allowed).toBe(true)
		expect(checkPermission(access, 'token:read').allowed).toBe(false)
	}
	const accessToken = tokens[1]!
	const device = await mintCliLoginDeviceToken({
		ctx: await auth(accessToken),
		lifetime: 'short',
	})
	expect(device).toMatchObject({ profile_id: profileId, org_binding: 'org' })
	await env.APP_DB.prepare(
		'UPDATE grants SET deleted_at = ? WHERE subject_id = ?',
	)
		.bind(now, rootId)
		.run()
	const next = await auth(accessToken)
	const nextAccess = await computeEffectivePermissions({
		env,
		request: next.callerContext.request!,
	})
	expect(checkPermission(nextAccess, 'search:read').allowed).toBe(false)
	expect(checkPermission(nextAccess, 'org:execute').allowed).toBe(false)
	await env.APP_DB.prepare('UPDATE profiles SET expires_at = ? WHERE id = ?')
		.bind(now, rootId)
		.run()
	await expect(auth(accessToken)).rejects.toThrow(/"release".*Reconnect/)
	await env.APP_DB.prepare(
		'UPDATE profiles SET expires_at = NULL, revoked_at = ? WHERE id = ?',
	)
		.bind(now, rootId)
		.run()
	await expect(auth(accessToken)).rejects.toThrow(/"release".*Reconnect/)
	await expect(auth(device.token)).rejects.toThrow(/"release".*Reconnect/)
}, 60_000)
test('user code guesses are rate limited per person, and misses keep their slot', async () => {
	const person = await seedPerson()
	const started = await startDevice()
	for (
		let attempt = 0;
		attempt < deviceUserCodeRateLimit.maxRequests;
		attempt += 1
	) {
		await expect(
			lookupDeviceAuthorization({
				request: verificationRequest(`192.0.2.${100 + attempt}`),
				env,
				user: person,
				userCode: 'BBBB-BBBB',
			}),
		).resolves.toEqual({ kind: 'not_found' })
	}
	await expect(
		lookupDeviceAuthorization({
			request: verificationRequest('192.0.2.200'),
			env,
			user: person,
			userCode: started.user_code,
		}),
	).resolves.toMatchObject({ kind: 'rate_limited' })
})

test('a sign-in started for an org the person cannot use offers no org to approve', async () => {
	const person = await seedPerson()
	const response = await postForm('/oauth/device_authorization', {
		client_id: cliClientId,
		scope: 'profile email',
		resource,
		org: 'not-my-organization',
	})
	const started = (await response.json()) as DeviceStart
	await expect(
		lookupDeviceAuthorization({
			request: verificationRequest('192.0.2.77'),
			env,
			user: person,
			userCode: started.user_code,
		}),
	).resolves.toMatchObject({
		kind: 'found',
		request: {
			requestedOrgSlug: 'not-my-organization',
			requestedOrgUnavailable: true,
			orgs: [],
			selectedOrgSlug: null,
		},
	})
})
