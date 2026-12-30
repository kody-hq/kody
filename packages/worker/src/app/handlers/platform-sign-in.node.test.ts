import { afterEach, expect, test, vi } from 'vitest'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { drainOrgAuditOutbox } from '#worker/orgs/org-audit-outbox.ts'
import { updateOrgMemberCreation } from '#worker/orgs/member-creation.ts'
import {
	softDeleteGrant,
	updateOrgMemberRole,
	upsertGrant,
} from '#worker/orgs/access-writes.ts'
import { runWithRequestContext } from '#worker/request-context.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { integrationDeviceConnectStartCapability } from '#mcp/capabilities/integrations/integration-device-connect-start.ts'
import { integrationDeviceConnectPollCapability } from '#mcp/capabilities/integrations/integration-device-connect-poll.ts'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import { upsertPlatformOauthApp } from '#worker/integrations/platform-apps.ts'
import { refreshIntegrationTokens } from '#worker/integrations/token-refresh.ts'
import {
	applyCredentialClient,
	openCredentialClient,
} from '#worker/credentials/credential-client.ts'
import { expandSecretPlaceholders } from '#worker/secrets/legacy-placeholder-gateway.ts'
import {
	resolveIntegrationAccessToken,
	resolveIntegrationRefreshToken,
} from '#worker/integrations/credentials.ts'
import {
	deleteIntegration,
	getIntegration,
} from '#worker/integrations/service.ts'
import { readBrowserCompletion } from '#worker/integrations/browser-completion.ts'
import {
	addPlatformIntegrationRequiredHosts,
	listOrgIntegrationApiBaseUrls,
	readIntegrationConnectTarget,
} from '#worker/integrations/repo.ts'
import { connectOAuthSchema } from '#universal/secret-mutations.ts'
import {
	expectDenied,
	setup,
	type WebsiteUser,
} from './website-integration-access.test-support.ts'
import {
	connectAccountOAuth,
	exchangeAccountOAuthToken,
	pollAccountDeviceConnect,
	startAccountDeviceConnect,
} from './account-secrets.ts'

afterEach(() => vi.unstubAllGlobals())

async function platform(visibility: 'draft' | 'published' = 'draft') {
	const team = await setup()
	const { db, teamId, sqlite } = team
	const env = { ...team.env, OAUTH_KV: createMemoryKvNamespace().kv } as Env
	const app = {
		slug: 'calendar',
		provider: 'planner',
		clientId: 'planner-id',
		flow: 'confidential' as const,
		visibility,
		tokenUrl: 'https://accounts.example.com/token',
		authorizeUrl: 'https://accounts.example.com/authorize',
		deviceAuthorizationUrl: 'https://accounts.example.com/device',
		apiBaseUrl: 'https://api.example.com',
		allowedScopes: ['events.read'],
		usePkce: true,
		preview:
			visibility === 'draft'
				? {
						orgId: teamId,
						expiresAt: new Date(Date.now() + 600000).toISOString(),
					}
				: null,
	}
	const saveApp = () =>
		upsertPlatformOauthApp({
			db,
			env,
			app: { ...app, clientSecret: 'test-shared-secret' },
		})
	await saveApp()
	const provider = 'calendar-one'
	const selected = {
		provider,
		platformAppSlug: app.slug,
		scopes: ['events.read'],
		clientId: app.clientId,
	}
	const grant = {
		code: 'sample-code',
		redirectUri: 'https://kody.local/connect/oauth',
		verifier: 'v'.repeat(64),
	}
	const connect = (
		user: WebsiteUser,
		fields: Record<string, unknown> = { platformCode: grant },
	) =>
		connectAccountOAuth({
			request: new Request('https://kody.local/_serverFn/connect'),
			refresh: {} as never,
			env,
			user,
			fields: connectOAuthSchema.parse({ ...selected, ...fields }),
		})
	const exchange = (user: WebsiteUser) =>
		exchangeAccountOAuthToken({
			user,
			env,
			fields: {
				...selected,
				params: 'grant_type=authorization_code&code=sample-code',
			},
		})
	const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
		if (url === app.deviceAuthorizationUrl)
			return Response.json({
				device_code: 'test-device',
				user_code: 'example',
				verification_uri: 'https://accounts.example.com/verify',
				expires_in: 600,
				interval: 1,
			})
		expect(url).toBe(app.tokenUrl)
		expect(init?.method).toBe('POST')
		return Response.json({
			access_token: 'provider-access',
			refresh_token: 'provider-refresh',
			scope: 'events.read',
		})
	})
	vi.stubGlobal('fetch', fetchMock)
	const setCreation = (credentials: boolean) =>
		updateOrgMemberCreation(db, {
			orgId: teamId,
			credentials,
			audit: createTestOrgAuditWriter({ appDb: db }),
		})
	const member = () => team.userFor('member', { id: teamId, role: 'member' })
	const target = () =>
		readIntegrationConnectTarget({ db, userId: teamId, name: provider })
	const snapshot = () =>
		sqlite
			.prepare('SELECT * FROM user_integrations WHERE user_id=? ORDER BY name')
			.all(teamId)
	return {
		...team,
		env,
		selected,
		app,
		saveApp,
		grant,
		connect,
		exchange,
		fetchMock,
		setCreation,
		turnOffCreation: () => setCreation(false),
		member,
		target,
		snapshot,
	}
}

test.each(['draft', 'published'] as const)(
	'a %s registration does not grant permission to create or replace a team connection',
	async (visibility) => {
		const {
			connect,
			teamOwner,
			turnOffCreation,
			member,
			snapshot,
			fetchMock,
			target,
			grant,
		} = await platform(visibility)
		await turnOffCreation()
		await expectDenied(connect(member()), 'integration:create')
		expect(fetchMock).not.toHaveBeenCalled()
		expect(await target()).toBeNull()
		const created = await connect(teamOwner)
		expect(created.status).toBe(200)
		expect(created.data).toMatchObject({
			ok: true,
			accessTokenSaved: true,
			refreshTokenSaved: true,
			scopeGrant: { granted: ['events.read'] },
		})
		expect(JSON.stringify(created.data)).not.toMatch(
			/provider-access|provider-refresh|test-shared-secret/,
		)
		const sent = new URLSearchParams(String(fetchMock.mock.calls[0]?.[1]?.body))
		expect(Object.fromEntries(sent)).toEqual({
			grant_type: 'authorization_code',
			client_id: 'planner-id',
			client_secret: 'test-shared-secret',
			redirect_uri: grant.redirectUri,
			code: grant.code,
			code_verifier: grant.verifier,
		})
		const before = snapshot()
		expect(fetchMock).toHaveBeenCalledTimes(1)
		await expectDenied(
			connect(member(), { platformCode: grant, provider: ' CALENDAR-ONE ' }),
			'integration:write',
		)
		expect(fetchMock).toHaveBeenCalledTimes(1)
		expect(snapshot()).toEqual(before)
		expect((await connect(teamOwner)).status).toBe(200)
		expect((await target())?.grantVersion).toBe(2)
	},
)

test('a member can reconnect just the credential they were granted, even with creation off', async () => {
	const {
		db,
		teamId,
		member,
		connect,
		teamOwner,
		target,
		grant,
		fetchMock,
		turnOffCreation,
	} = await platform()
	await turnOffCreation()
	expect((await connect(teamOwner)).status).toBe(200)
	const second = { platformCode: grant, provider: 'calendar-two' }
	expect((await connect(teamOwner, second)).status).toBe(200)
	const first = await target()
	if (!first) throw Error('Missing first connection')
	await upsertGrant({
		db,
		orgId: teamId,
		resourceType: 'credential',
		resourceId: first.credentialId,
		family: 'integration',
		subject: { type: 'user', id: member().mcpUser.userId },
		preset: null,
		permissions: ['integration:write'],
		createdByUserId: teamOwner.mcpUser.userId,
		audit: createTestOrgAuditWriter({ appDb: db }),
	})
	expect((await connect(member())).status).toBe(200)
	expect(await target()).toMatchObject({
		credentialId: first.credentialId,
		grantVersion: 2,
	})
	await expectDenied(connect(member(), second), 'integration:write')
	expect(fetchMock).toHaveBeenCalledTimes(3)
})

function duringExchange(
	team: Awaited<ReturnType<typeof platform>>,
	edit: () => Promise<unknown>,
) {
	team.fetchMock.mockImplementationOnce(async () => {
		await edit()
		return Response.json({ access_token: 'new-token', scope: 'events.read' })
	})
}

test.each(['draft', 'published'] as const)(
	'a %s callback rechecks membership and creation access after provider exchange',
	async (visibility) => {
		const t = await platform(visibility)
		const member = t.teamMember
		duringExchange(t, t.turnOffCreation)
		await runWithRequestContext(
			new Request('https://kody.local/connect/oauth'),
			async () => {
				await expectDenied(t.connect(member), 'integration:create')
			},
		)
		await t.setCreation(true)
		duringExchange(t, async () => {
			t.sqlite
				.prepare(
					'UPDATE org_memberships SET deleted_at = ? WHERE org_id = ? AND user_id = ?',
				)
				.run(new Date().toISOString(), t.teamId, member.mcpUser.userId)
		})
		await expectDenied(t.connect(t.member()), 'integration:create')
		expect(t.snapshot()).toEqual([])
		expect(t.fetchMock).toHaveBeenCalledTimes(2)
	},
)

test('a callback cannot use the earlier role or a revoked grant to replace the captured credential', async () => {
	const t = await platform()
	const { db, teamId: orgId, teamAdmin, teamOwner, teamMember } = t
	const audit = createTestOrgAuditWriter({ appDb: db })
	expect((await t.connect(teamOwner)).status).toBe(200)
	const before = t.snapshot()
	duringExchange(t, async () => {
		await updateOrgMemberRole({
			db,
			orgId,
			userId: teamAdmin.mcpUser.userId,
			role: 'member',
			audit,
		})
	})
	await expectDenied(t.connect(teamAdmin), 'integration:write')
	const target = await t.target()
	if (!target) throw Error('Missing test credential')
	const grant = await upsertGrant({
		db,
		orgId,
		resourceType: 'credential',
		resourceId: target.credentialId,
		family: 'integration',
		subject: { type: 'user', id: teamMember.mcpUser.userId },
		preset: null,
		permissions: ['integration:write'],
		createdByUserId: teamOwner.mcpUser.userId,
		audit,
	})
	duringExchange(t, async () => {
		await softDeleteGrant({ db, orgId, grantId: grant.id, audit })
	})
	await runWithRequestContext(
		new Request('https://kody.local/connect/oauth'),
		async () => {
			await expectDenied(t.connect(teamMember), 'integration:write')
		},
	)
	expect(t.snapshot()).toEqual(before)
	expect(t.fetchMock).toHaveBeenCalledTimes(3)
})

test.each([
	{ change: 'epoch', reconnect: false },
	{ change: 'epoch', reconnect: true },
	{ change: 'suspension', reconnect: false },
	{ change: 'removal', reconnect: true },
])(
	'the credential transaction rejects $change after authorization (reconnect $reconnect)',
	async ({ change, reconnect }) => {
		const t = await platform('published')
		if (reconnect) expect((await t.connect(t.teamOwner)).status).toBe(200)
		const before = t.snapshot()
		const batch = t.db.batch.bind(t.db)
		duringExchange(t, async () => {
			vi.spyOn(t.db, 'batch').mockImplementationOnce(async (statements) => {
				if (change === 'removal') {
					t.sqlite
						.prepare(
							'UPDATE org_memberships SET deleted_at = ? WHERE org_id = ? AND user_id = ?',
						)
						.run(new Date().toISOString(), t.teamId, t.teamOwner.mcpUser.userId)
				} else if (change === 'suspension') {
					t.sqlite
						.prepare('UPDATE orgs SET suspended_at = ? WHERE id = ?')
						.run(new Date().toISOString(), t.teamId)
				} else {
					t.sqlite
						.prepare(
							'UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?',
						)
						.run(t.teamId)
				}
				return batch(statements)
			})
		})
		expect(
			(
				await t.connect(t.teamOwner, {
					platformCode: { ...t.grant, attemptId: crypto.randomUUID() },
				})
			).status,
		).toBe(409)
		expect(t.snapshot()).toEqual(before)
		expect(
			t.sqlite.prepare('SELECT * FROM oauth_authorization_code_claims').all(),
		).toEqual([])
	},
)

test.each([false, true])(
	'a submitted callback can confirm a late commit without another exchange (reconnect %s)',
	async (reconnect) => {
		const t = await platform()
		if (reconnect) expect((await t.connect(t.teamOwner)).status).toBe(200)
		const attemptId = crypto.randomUUID()
		const identity = {
			actorId: t.teamOwner.mcpUser.userId,
			orgId: t.teamId,
			name: t.selected.provider,
			platformAppSlug: t.app.slug,
			attemptId,
		}
		const check = (changes: Partial<typeof identity> = {}) =>
			readBrowserCompletion(t.db, { ...identity, ...changes }).then(
				(r) => r.saved,
			)
		const started = Promise.withResolvers<void>()
		const release = Promise.withResolvers<void>()
		duringExchange(t, () => {
			started.resolve()
			return release.promise
		})
		const pending = t.connect(t.teamOwner, {
			platformCode: { ...t.grant, attemptId },
		})
		await started.promise
		try {
			expect(await check()).toBe(false)
		} finally {
			release.resolve()
		}
		expect((await pending).status).toBe(200)
		expect(await check()).toBe(true)
		expect(await check({ actorId: t.teamMember.mcpUser.userId })).toBe(false)
		expect(await check({ orgId: t.memberPersonal.request.org.id })).toBe(false)
		expect(await check({ name: 'other' })).toBe(false)
		expect(await check({ platformAppSlug: 'other' })).toBe(false)
		expect(await check({ attemptId: crypto.randomUUID() })).toBe(false)
		const rows = t.sqlite
			.prepare('SELECT * FROM oauth_authorization_code_claims')
			.all()
		expect(rows).toHaveLength(1)
		expect(JSON.stringify(rows)).not.toMatch(
			/calendar|test-team|sample-code|new-token|secret|fixture/,
		)
		expect(JSON.stringify(rows)).not.toContain(attemptId)
		expect(t.fetchMock).toHaveBeenCalledTimes(reconnect ? 2 : 1)
		t.sqlite.exec(
			"UPDATE oauth_authorization_code_claims SET expires_at='2001-01-01'",
		)
		expect(await check()).toBe(false)
	},
)

test('a required permission must be selected before connecting or reconnecting a built-in', async () => {
	const t = await platform('published')
	await upsertPlatformOauthApp({
		db: t.db,
		env: t.env,
		app: {
			...t.app,
			usePkce: false,
			defaultScopes: ['events.read'],
			tokenOptions: { requireScopeSelection: true },
		},
	})
	const signIn = (scopes?: Array<string>) =>
		t.connect(t.teamOwner, {
			platformCode: { ...t.grant, verifier: undefined },
			scopes,
		})
	for (const scopes of [undefined, [], ['  ']]) {
		expect(await signIn(scopes)).toMatchObject({
			status: 400,
			data: { error: expect.stringMatching(/at least one permission/) },
		})
	}
	expect((await signIn(['events.write'])).status).toBe(400)
	expect((await t.exchange(t.teamOwner)).status).toBe(400)
	expect(
		(await t.connect(t.teamOwner, { tokenPayload: { access_token: 'legacy' } }))
			.status,
	).toBe(400)
	expect(t.fetchMock).not.toHaveBeenCalled()
	expect(t.snapshot()).toEqual([])

	// Selection alone also works when the grant has no scope report.
	t.fetchMock.mockResolvedValueOnce(Response.json({ access_token: 'first' }))
	expect(await signIn(['events.read'])).toMatchObject({
		status: 200,
		data: {
			scopeGrant: { requested: ['events.read'], granted: null, source: null },
		},
	})
	const before = t.snapshot()
	expect((await signIn([])).status).toBe(400)
	expect(t.fetchMock).toHaveBeenCalledTimes(1)
	expect(t.snapshot()).toEqual(before)
	expect((await signIn(['events.read'])).status).toBe(200)
	expect((await t.target())?.grantVersion).toBe(2)
})

test.each([true, false])(
	'optional built-ins accept an empty selection with a scope menu: %s',
	async (withMenu) => {
		const t = await platform('published')
		await upsertPlatformOauthApp({
			db: t.db,
			env: t.env,
			app: {
				...t.app,
				allowedScopes: withMenu ? ['events.read'] : [],
				defaultScopes: withMenu ? ['events.read'] : [],
				tokenOptions: withMenu ? { requireScopeSelection: false } : null,
			},
		})
		t.fetchMock.mockResolvedValueOnce(Response.json({ access_token: 'first' }))
		expect(
			await t.connect(t.teamOwner, { platformCode: t.grant, scopes: [] }),
		).toMatchObject({
			status: 200,
			data: { scopeGrant: { requested: [], granted: null } },
		})
		expect((await t.exchange(t.teamOwner)).status).toBe(200)
	},
)

test('turning off selection does not relax exact grant checks', async () => {
	const t = await platform('published')
	await upsertPlatformOauthApp({
		db: t.db,
		env: t.env,
		app: {
			...t.app,
			tokenOptions: { requireExactScopes: true, requireScopeSelection: false },
		},
	})
	expect(
		(await t.connect(t.teamOwner, { platformCode: t.grant, scopes: [] }))
			.status,
	).toBe(400)
	expect(t.fetchMock).not.toHaveBeenCalled()
	t.fetchMock.mockResolvedValueOnce(Response.json({ access_token: 'first' }))
	expect(await t.connect(t.teamOwner)).toMatchObject({
		status: 400,
		data: { error: expect.stringMatching(/did not confirm exactly/) },
	})
	expect(t.snapshot()).toEqual([])
	expect((await t.connect(t.teamOwner)).status).toBe(200)
})

test('website and MCP device requests enforce the built-in permission selection before starting', async () => {
	const { db, env, app, selected, teamOwner, fetchMock, snapshot } =
		await platform('published')
	await upsertPlatformOauthApp({
		db,
		env,
		app: {
			...app,
			flow: 'device',
			clientSecret: null,
			authorizeUrl: '',
			usePkce: null,
			tokenOptions: { requireScopeSelection: true },
		},
	})
	const fields = { ...selected, scopes: [] }
	expect(
		await startAccountDeviceConnect({ env, user: teamOwner, fields }),
	).toMatchObject({
		status: 400,
		data: { error: expect.stringMatching(/at least one permission/) },
	})
	const ctx = {
		env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://kody.local',
			user: teamOwner.mcpUser,
			orgBinding: { org: teamOwner.request.org, role: 'owner' },
		}),
	}
	const start = integrationDeviceConnectStartCapability.handler
	await expect(start(fields, ctx)).rejects.toThrow(/at least one permission/)
	expect(fetchMock).not.toHaveBeenCalled()
	const { sessionId } = await start(selected, ctx)
	expect(
		new URLSearchParams(String(fetchMock.mock.calls[0]?.[1]?.body)).get(
			'scope',
		),
	).toBe('events.read')
	fetchMock.mockResolvedValueOnce(Response.json({ access_token: 'approved' }))
	await expect(
		integrationDeviceConnectPollCapability.handler({ sessionId }, ctx),
	).resolves.toMatchObject({ ok: true, status: 'approved' })
	const saved = snapshot()
	expect(saved).toMatchObject([
		{ scopes_json: '["events.read"]', granted_scopes_json: null },
	])

	const reconnect = (scopes: Array<string>) =>
		startAccountDeviceConnect({
			env,
			user: teamOwner,
			fields: { ...selected, scopes },
		})
	expect((await reconnect([])).status).toBe(400)
	await expect(start(fields, ctx)).rejects.toThrow(/at least one permission/)
	expect(fetchMock).toHaveBeenCalledTimes(2)
	expect(snapshot()).toEqual(saved)
	const started = await reconnect(selected.scopes)
	if (!('sessionId' in started.data)) throw Error('Session not started')
	fetchMock.mockResolvedValueOnce(Response.json({ access_token: 'renewed' }))
	const result = await pollAccountDeviceConnect({
		env,
		user: teamOwner,
		fields: { sessionId: started.data.sessionId },
	})
	expect(result.data).toMatchObject({ ok: true, status: 'approved' })
	expect(snapshot()).toMatchObject([
		{
			scopes_json: '["events.read"]',
			granted_scopes_json: null,
			oauth_grant_version: 2,
		},
	])
})

const regionalRoute = {
	field: 'region',
	hosts: ['east.example.com', 'west.example.com'],
	path: '/events/v2',
	refreshOnApiHost: true,
}

async function regionalSignIn(route = regionalRoute, exact = false) {
	const t = await platform('published')
	const { db, env, teamId: userId, teamOwner } = t
	const app = {
		...t.app,
		apiBaseUrl: null,
		deviceAuthorizationUrl: null,
		tokenOptions: { apiRoute: route, requireExactScopes: exact },
	}
	await upsertPlatformOauthApp({ db, env, app })
	const name = t.selected.provider
	const target = { env, userId, name }
	const signIn = (payload: Response, provider = name) => {
		t.fetchMock.mockResolvedValueOnce(payload)
		return t.connect(teamOwner, {
			provider,
			platformCode: t.grant,
			apiBaseUrl: 'https://browser.example.com/',
			allowedHosts: ['browser.example.com'],
		})
	}
	return { ...t, app, target, signIn }
}

test('only the combined exchange can select one approved API host for a built-in account', async () => {
	const t = await regionalSignIn()
	const payload = { access_token: 'test-access', region: 'east.example.com' }
	expect((await t.exchange(t.teamOwner)).status).toBe(400)
	expect((await t.connect(t.teamOwner, { tokenPayload: payload })).status).toBe(
		400,
	)
	expect(t.fetchMock).not.toHaveBeenCalled()
	for (const response of [
		Response.json({ access_token: 'test-access' }),
		Response.json({ ...payload, region: 'unknown.example.com' }),
		Response.json({ ...payload, region: 'https://east.example.com/path' }),
		new Response(
			'{"region":"west.example.com","reg\\u0069on":"east.example.com","access_token":"test-access"}',
		),
	]) {
		expect(await t.signIn(response)).toMatchObject({
			status: 400,
			data: { error: expect.stringContaining('approved server') },
		})
	}
	expect(t.snapshot()).toEqual([])
	const result = await t.signIn(Response.json(payload))
	expect(result.data).toMatchObject({
		ok: true,
		allowedHosts: ['east.example.com'],
		scopeGrant: { granted: null },
	})
	expect(JSON.stringify(result.data)).not.toMatch(
		/test-access|browser\.example|test-shared-secret/,
	)
	expect(t.fetchMock.mock.calls.every(([url]) => url === t.app.tokenUrl)).toBe(
		true,
	)
	const before = t.snapshot()
	const move = await t.signIn(
		Response.json({ ...payload, region: 'west.example.com' }),
	)
	expect(move.status).toBe(409)
	expect(t.snapshot()).toEqual(before)
})

test('each account exposes its own base URL and bearer only to its selected host', async () => {
	const t = await regionalSignIn()
	const { db, env, teamOwner, teamId: orgId, target } = t
	const name = target.name
	for (const [provider, region] of [
		[name, 'east'],
		['other', 'west'],
	] as const) {
		const response = await t.signIn(
			Response.json({
				access_token: 'token-' + region,
				region: region + '.example.com',
			}),
			provider,
		)
		expect(response.status).toBe(200)
	}
	// A delayed host backfill for an earlier registration cannot expand this grant.
	await addPlatformIntegrationRequiredHosts({
		db,
		userId: orgId,
		name,
		hosts: ['accounts.example.com'],
	})
	expect(await getIntegration(target)).toMatchObject({
		apiBaseUrl: 'https://east.example.com/events/v2',
		requiredHosts: ['east.example.com'],
	})
	expect(await listOrgIntegrationApiBaseUrls({ db, orgId })).toEqual({
		[name]: 'https://east.example.com/events/v2',
		other: 'https://west.example.com/events/v2',
	})
	const baseUrl = 'https://kody.local'
	const callerContext = createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl,
		user: teamOwner.mcpUser,
		orgBinding: { org: teamOwner.request.org, role: 'owner' },
	})
	const context = {
		env,
		callerContext,
		binding: 'run:regional',
		packageId: null,
	}
	const client = await openCredentialClient(context, { name })
	expect(client.hosts).toEqual(['east.example.com'])
	const apply = (host: string) =>
		applyCredentialClient({
			...context,
			baseUrl,
			request: callerContext.request,
			token: client.handle,
			requestUrl: new URL('https://' + host + '/events/v2/calendar'),
		})
	const legacy = (host: string) =>
		expandSecretPlaceholders({
			env,
			request: new Request('https://' + host + '/events/v2/calendar', {
				headers: { Authorization: 'Bearer {{integration-token:' + name + '}}' },
			}),
			props: {
				baseUrl,
				userId: orgId,
				email: null,
				request: callerContext.request,
				storageContext: null,
			},
		})
	expect((await apply('east.example.com')).placement).toMatchObject({
		name: 'Authorization',
		value: 'Bearer token-east',
	})
	expect(
		(await legacy('east.example.com')).request.headers.get('Authorization'),
	).toBe('Bearer token-east')
	for (const host of [
		'accounts.example.com',
		'west.example.com',
		'browser.example.com',
	]) {
		await expect(apply(host)).rejects.toMatchObject({
			body: { code: 'host_not_allowed' },
		})
		await expect(legacy(host)).rejects.toThrow(/does not allow requests/)
	}
	await expect(resolveIntegrationAccessToken(target)).rejects.toThrow(
		/approved server/,
	)
	await expect(
		resolveIntegrationAccessToken({
			...target,
			requestOrigin: 'https://west.example.com',
		}),
	).rejects.toThrow(/approved server/)
	await expect(apply('east.example.com:8443')).rejects.toThrow(
		/approved server/,
	)
	await expect(legacy('east.example.com:8443')).rejects.toThrow(
		/approved server/,
	)
})

test('disabled or unreadable account routing cannot release a token or fall back to another renewal destination', async () => {
	const t = await regionalSignIn()
	const region = 'east.example.com'
	await t.signIn(
		Response.json({ region, access_token: 'initial', refresh_token: 'renew' }),
	)
	t.fetchMock.mockClear()
	for (const change of [
		'UPDATE platform_oauth_apps SET enabled=0',
		`UPDATE platform_oauth_apps SET token_options_json='{"apiRoute":null}'`,
		`UPDATE user_integrations SET required_hosts_json='["east.example.com","west.example.com"]'`,
		`UPDATE user_integrations SET required_hosts_json='["east.example.com",null]'`,
	]) {
		t.sqlite.exec('SAVEPOINT before_edit')
		t.sqlite.exec(change)
		await expect(
			resolveIntegrationAccessToken({
				...t.target,
				requestOrigin: 'https://' + region,
			}),
		).rejects.toThrow(/approved server|current permissions/)
		await expect(refreshIntegrationTokens(t.target)).rejects.toThrow(
			/approved server|Client secret .* was not found/,
		)
		t.sqlite.exec('ROLLBACK TO before_edit; RELEASE before_edit')
	}
	expect(t.fetchMock).not.toHaveBeenCalled()
	expect(await resolveIntegrationRefreshToken(t.target)).toBe('renew')
})

test('regional renewal keeps both tokens on a rejected move and reports a possible rotation on reconnect', async () => {
	const t = await regionalSignIn()
	const { target, fetchMock } = t
	const region = 'east.example.com'
	expect(
		(
			await t.signIn(
				Response.json({
					region,
					access_token: 'first',
					refresh_token: 'first-renewal',
				}),
			)
		).status,
	).toBe(200)
	fetchMock.mockResolvedValueOnce(
		Response.json({ access_token: 'fresh', refresh_token: 'rotated' }),
	)
	expect(await refreshIntegrationTokens(target)).toMatchObject({
		refreshed: true,
		refreshTokenRotated: true,
	})
	const [url, init] = fetchMock.mock.calls[1]!
	expect(url).toBe('https://east.example.com/token')
	expect(init?.redirect).toBe('manual')
	expect(
		Object.fromEntries(new URLSearchParams(String(init?.body))),
	).toMatchObject({
		refresh_token: 'first-renewal',
		client_secret: 'test-shared-secret',
	})
	for (const response of [
		Response.json({
			region: 'west.example.com',
			access_token: 'wrong-region',
			refresh_token: 'other',
		}),
		new Response(
			'{"region":"west.example.com","region":"east.example.com","access_token":"ambiguous"}',
		),
	]) {
		fetchMock.mockResolvedValueOnce(response)
		await expect(refreshIntegrationTokens(target)).rejects.toThrow(
			/approved server/,
		)
	}
	expect(
		(
			await resolveIntegrationAccessToken({
				...target,
				requestOrigin: 'https://' + region,
			})
		)?.accessToken,
	).toBe('fresh')
	expect(await resolveIntegrationRefreshToken(target)).toBe('rotated')
	const next = await t.signIn(
		Response.json({ region, access_token: 'reconnected' }),
	)
	expect(next.data).toMatchObject({ ok: true, reviewPreviousGrant: true })
	expect(await resolveIntegrationRefreshToken(target)).toBeNull()
})

test('a regional refresh path leaves code exchange and revocation at the issuer', async () => {
	const { app, db, env, target, signIn, fetchMock } = await regionalSignIn()
	await upsertPlatformOauthApp({
		db,
		env,
		app: {
			...app,
			tokenOptions: {
				...app.tokenOptions,
				refresh: { path: '/oauth/renew' },
				revocation: {
					path: '/oauth/revoke',
					clientAuth: 'body',
					token: 'refresh-only',
				},
			},
		},
	})
	const grant = {
		region: 'west.example.com',
		access_token: 'first',
		refresh_token: 'original',
	}
	await signIn(Response.json(grant))
	fetchMock.mockResolvedValueOnce(
		Response.json({
			...grant,
			access_token: 'second',
			refresh_token: 'rotated',
		}),
	)
	await refreshIntegrationTokens(target)
	fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }))
	expect(await deleteIntegration({ ...target, audit: null })).toBe(true)
	expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
		app.tokenUrl,
		'https://west.example.com/oauth/renew',
		'https://accounts.example.com/oauth/revoke',
	])
	const revoke = fetchMock.mock.calls[2]![1]
	expect(new URLSearchParams(String(revoke?.body)).get('token')).toBe('rotated')
	expect(revoke?.redirect).toBe('manual')
})

test('one-label tenant routing keeps the shared secret on the token origin and preserves exact scope checks', async () => {
	const t = await regionalSignIn(
		{
			field: 'api_domain',
			hosts: ['*.tenant.example.com'],
			path: '/v1',
			refreshOnApiHost: false,
		},
		true,
	)
	const grant = {
		api_domain: 'https://north.tenant.example.com/',
		access_token: 'old',
		refresh_token: 'renew',
	}
	expect((await t.signIn(Response.json(grant))).status).toBe(400)
	expect(
		(await t.signIn(Response.json({ ...grant, scope: 'events.read' }))).status,
	).toBe(200)
	t.fetchMock.mockResolvedValueOnce(
		Response.json({ ...grant, access_token: 'fresh' }),
	)
	await refreshIntegrationTokens(t.target)
	expect(t.fetchMock.mock.calls[2]?.[0]).toBe(t.app.tokenUrl)
	expect((await getIntegration(t.target))?.apiBaseUrl).toBe(
		'https://north.tenant.example.com/v1',
	)
	t.fetchMock.mockResolvedValueOnce(
		Response.json({ ...grant, scope: 'events.write' }),
	)
	await expect(refreshIntegrationTokens(t.target)).rejects.toThrow(/exactly/)
	for (const changes of [
		{ tokenOptions: null },
		{ tokenOptions: { ...t.app.tokenOptions, apiRoute: regionalRoute } },
		{ clientId: 'other-client' },
	]) {
		await expect(
			upsertPlatformOauthApp({
				db: t.db,
				env: t.env,
				app: { ...t.app, ...changes },
			}),
		).rejects.toThrow(/fresh consent/)
	}
})

async function exactReconnect() {
	const t = await platform('published')
	await upsertPlatformOauthApp({
		db: t.db,
		env: t.env,
		app: { ...t.app, tokenOptions: { requireExactScopes: true } },
	})
	const first = await t.connect(t.teamOwner)
	expect(first.status).toBe(200)
	expect(first.data).not.toHaveProperty('reviewPreviousGrant', true)
	const attemptId = crypto.randomUUID()
	const reconnect = () =>
		t.connect(t.teamOwner, {
			platformCode: { ...t.grant, attemptId },
		})
	const check = () =>
		readBrowserCompletion(t.db, {
			actorId: t.teamOwner.mcpUser.userId,
			orgId: t.teamId,
			name: t.selected.provider,
			platformAppSlug: t.app.slug,
			attemptId,
		})
	const replacements = async () => {
		const { results } = await t.env.AUDIT_DB.prepare(
			"SELECT details_json FROM org_audit_events WHERE action='credential.value_replaced' AND org_id=?",
		)
			.bind(t.teamId)
			.all<{ details_json: string }>()
		return results.map(
			({ details_json }) => JSON.parse(details_json) as unknown,
		)
	}
	return { ...t, reconnect, check, replacements }
}

const repeatedGrantFields = [
	['scope', '"scope":"events.read events.write"'],
	['escaped scope', '"sc\\u006fpe":"events.write"'],
	['identical scope', '"scope":"events.read"'],
	['access token', '"access_token":"another-access"'],
	['refresh token', '"refresh_token":"another-refresh"'],
] as const

// Use the wire representation. Serializing an object would erase the duplicate.
function repeatedGrant(field: string) {
	return new Response(
		`{${field},"access_token":"private-access","refresh_token":"private-refresh","scope":"events.read"}`,
		{ headers: { 'Content-Type': 'application/json' } },
	)
}

test.each(repeatedGrantFields)(
	'an exact callback refuses a repeated %s field',
	async (_, field) => {
		const t = await exactReconnect()
		const before = t.snapshot()
		t.fetchMock.mockResolvedValueOnce(repeatedGrant(field))
		const saved = await t.reconnect()
		expect(saved.status).toBe(400)
		expect(saved.data).toMatchObject({
			error: expect.stringContaining('exactly'),
		})
		expect(JSON.stringify(saved.data)).not.toMatch(/private-|another-/)
		expect(t.snapshot()).toEqual(before)
		expect(await t.check()).toEqual({
			saved: false,
			reviewPreviousGrant: false,
		})
		expect(await t.replacements()).toEqual([])
	},
)

async function expectRefusedRenewal(response: Response) {
	const t = await exactReconnect()
	const before = t.snapshot()[0]!
	t.fetchMock.mockResolvedValueOnce(response)
	await expect(
		refreshIntegrationTokens({
			env: t.env,
			userId: t.teamOwner.request.org.id,
			name: t.selected.provider,
		}),
	).rejects.toThrow(/exactly/)
	expect(t.snapshot()[0]).toMatchObject({
		access_token_encrypted: before.access_token_encrypted,
		refresh_token_encrypted: before.refresh_token_encrypted,
		granted_scopes_json: before.granted_scopes_json,
		granted_scopes_checked_at: before.granted_scopes_checked_at,
		oauth_grant_version: before.oauth_grant_version,
		token_refresh_lease_id: null,
		refresh_rotation_uncertain: 1,
		auth_failed_reason: 'provider_rejected',
	})
	expect(JSON.stringify(t.snapshot())).not.toMatch(/private-|another-/)
}

test.each(repeatedGrantFields)(
	'an exact renewal refuses a repeated %s field',
	async (_, field) => expectRefusedRenewal(repeatedGrant(field)),
)

test('an interrupted exact renewal response keeps the previous grant and records uncertainty', async () => {
	const interrupted = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.error(new Error('Interrupted token response'))
		},
	})
	await expectRefusedRenewal(new Response(interrupted))
})

test('a reconnect without a new refresh token hands off cleanup of a refused rotation', async () => {
	const t = await exactReconnect()
	const previous = await t.target()
	t.fetchMock.mockResolvedValueOnce(
		Response.json({
			access_token: 'discarded-access',
			refresh_token: 'discarded-refresh',
			scope: 'events.read events.write',
		}),
	)
	await expect(
		refreshIntegrationTokens({
			env: t.env,
			userId: t.teamOwner.request.org.id,
			name: t.selected.provider,
		}),
	).rejects.toThrow(/exactly/)
	expect(t.snapshot()[0]).toMatchObject({ refresh_rotation_uncertain: 1 })
	duringExchange(t, async () => {})
	const saved = await t.reconnect()
	expect(saved.data).toMatchObject({
		ok: true,
		reviewPreviousGrant: true,
		refreshTokenSaved: false,
	})
	expect(t.snapshot()[0]).toMatchObject({
		refresh_rotation_uncertain: 0,
		refresh_token_encrypted: null,
		auth_failed_at: null,
	})
	expect(await t.check()).toEqual({ saved: true, reviewPreviousGrant: true })
	const audits = await t.replacements()
	expect(audits).toEqual([
		expect.objectContaining({
			fields: ['value'],
			previousGrantVersion: previous!.grantVersion,
			previousGrantRevocation: 'unconfirmed',
		}),
	])
	expect(JSON.stringify([saved.data, audits])).not.toMatch(
		/provider-refresh|discarded-|new-token|test-shared-secret/,
	)
	// A clean subsequent replacement leaves the original reminder on its own event.
	expect((await t.connect(t.teamOwner)).data).not.toHaveProperty(
		'reviewPreviousGrant',
		true,
	)
	expect(
		(await t.replacements()).filter((r) =>
			Object.hasOwn(r as object, 'previousGrantRevocation'),
		),
	).toHaveLength(1)
	expect(await t.check()).toEqual({ saved: true, reviewPreviousGrant: true })
})

test.each([
	'refresh_rotation_uncertain=1',
	"token_refresh_lease_id='active'",
	"pending_source_id='pending'",
	'refresh_rotation_uncertain=0',
])(
	'the exact reconnect uses the state at commit when %s during exchange',
	async (change) => {
		const t = await exactReconnect()
		duringExchange(t, async () =>
			t.sqlite.exec(`UPDATE user_integrations SET ${change}`),
		)
		const saved = await t.reconnect()
		const review = change !== 'refresh_rotation_uncertain=0'
		expect(saved.status).toBe(200)
		expect(await t.check()).toEqual({
			saved: true,
			reviewPreviousGrant: review,
		})
		const audits = await t.replacements()
		expect(audits).toHaveLength(1)
		if (review)
			expect(audits[0]).toHaveProperty('previousGrantRevocation', 'unconfirmed')
		else expect(audits[0]).not.toHaveProperty('previousGrantRevocation')
	},
)

test('a lost reconnect acknowledgement preserves the reminder through audit delivery and receipt expiry', async () => {
	const t = await exactReconnect()
	t.sqlite.exec('UPDATE user_integrations SET refresh_rotation_uncertain=1')
	const batch = t.db.batch.bind(t.db)
	vi.spyOn(t.db, 'batch').mockImplementationOnce(async (statements) => {
		await batch(statements)
		throw new Error('batch response unavailable')
	})
	await expect(t.reconnect()).rejects.toThrow('batch response unavailable')
	expect(await t.check()).toEqual({ saved: true, reviewPreviousGrant: true })
	expect(await t.replacements()).toEqual([])
	await expect(drainOrgAuditOutbox({ env: t.env })).resolves.toMatchObject({
		delivered: 1,
		remaining: 0,
	})
	t.sqlite.exec(
		"UPDATE oauth_authorization_code_claims SET expires_at='2001-01-01'",
	)
	expect(await t.check()).toEqual({ saved: false, reviewPreviousGrant: false })
	expect(await t.replacements()).toEqual([
		expect.objectContaining({ previousGrantRevocation: 'unconfirmed' }),
	])
})

test('a stale reconnect cannot enqueue a reminder for a different grant', async () => {
	const t = await exactReconnect()
	t.sqlite.exec('UPDATE user_integrations SET refresh_rotation_uncertain=1')
	const batch = t.db.batch.bind(t.db)
	vi.spyOn(t.db, 'batch').mockImplementationOnce(async (statements) => {
		t.sqlite.exec(
			'UPDATE user_integrations SET oauth_grant_version=oauth_grant_version+1',
		)
		return batch(statements)
	})
	expect((await t.reconnect()).status).toBe(409)
	expect(t.snapshot()[0]).toMatchObject({ refresh_rotation_uncertain: 1 })
	expect(await t.check()).toEqual({ saved: false, reviewPreviousGrant: false })
	expect(await t.replacements()).toEqual([])
	expect(t.sqlite.prepare('SELECT id FROM org_audit_outbox').all()).toEqual([])
})

test.each(['org_audit_outbox', 'oauth_authorization_code_claims'])(
	'a failed insert into %s preserves the previous grant without a receipt or reminder',
	async (table) => {
		const t = await exactReconnect()
		t.sqlite.exec(`UPDATE user_integrations SET refresh_rotation_uncertain=1;
		CREATE TRIGGER stop_cleanup BEFORE INSERT ON ${table}
		BEGIN SELECT RAISE(ABORT,'insert unavailable'); END;`)
		const before = t.snapshot()
		await expect(t.reconnect()).rejects.toThrow('insert unavailable')
		expect(t.snapshot()).toEqual(before)
		expect(await t.check()).toEqual({
			saved: false,
			reviewPreviousGrant: false,
		})
		expect(await t.replacements()).toEqual([])
		expect(t.sqlite.prepare('SELECT id FROM org_audit_outbox').all()).toEqual(
			[],
		)
	},
)

test('a rejected save cannot leave a successful browser receipt', async () => {
	const t = await platform()
	duringExchange(t, t.saveApp)
	const saved = await t.connect(t.teamOwner, {
		platformCode: { ...t.grant, attemptId: crypto.randomUUID() },
	})
	expect(saved.status).toBe(409)
	expect(t.snapshot()).toEqual([])
	expect(
		t.sqlite.prepare('SELECT * FROM oauth_authorization_code_claims').all(),
	).toEqual([])
})

test('a preview rejects a different app at the selected name before exchanging a code', async () => {
	const { db, env, app, connect, teamOwner, grant, snapshot, fetchMock } =
		await platform()
	expect((await connect(teamOwner)).status).toBe(200)
	const before = snapshot()
	await upsertPlatformOauthApp({
		db,
		env,
		app: { ...app, slug: 'another-app', clientSecret: 'other-fixture' },
	})
	const attempt = await connect(teamOwner, {
		platformCode: grant,
		platformAppSlug: 'another-app',
	})
	expect(attempt.status).toBe(409)
	expect(attempt.data).toMatchObject({
		ok: false,
		error: expect.stringMatching(/another name/),
	})
	expect(fetchMock).toHaveBeenCalledTimes(1)
	expect(snapshot()).toEqual(before)
})

test('a preview accepts only a fresh code for the registered client and redirect', async () => {
	const { teamOwner, exchange, connect, fetchMock, grant, snapshot } =
		await platform()
	const tokenPayload = { access_token: 'fixture' }
	expect((await exchange(teamOwner)).status).toBe(409)
	expect((await connect(teamOwner, { tokenPayload })).status).toBe(409)
	for (const fields of [
		{ platformCode: grant, provider: '!!!' },
		{ platformCode: grant, provider: '.._' },
		{ platformCode: grant, tokenPayload },
		{ platformCode: grant, clientSecret: 'untrusted' },
		{ platformCode: grant, clientId: 'other' },
		{
			platformCode: {
				...grant,
				redirectUri: 'https://different.example.com/connect/oauth',
			},
		},
		{ platformCode: { ...grant, verifier: undefined } },
		{ platformCode: grant, scopes: ['other'] },
	]) {
		expect((await connect(teamOwner, fields)).status).toBe(400)
	}
	expect(fetchMock).not.toHaveBeenCalled()
	expect(snapshot()).toEqual([])
})

test('a public built-in follows the operator PKCE setting and its flow default', async () => {
	const { app, db, env, grant, connect, teamOwner, fetchMock } =
		await platform('published')
	const configure = (usePkce: boolean | null) =>
		upsertPlatformOauthApp({
			db,
			env,
			app: { ...app, flow: 'pkce', clientSecret: null, usePkce },
		})
	const fields = { platformCode: { ...grant, verifier: undefined } }
	await configure(null)
	expect((await connect(teamOwner, fields)).status).toBe(400)
	expect(fetchMock).not.toHaveBeenCalled()
	await configure(false)
	expect((await connect(teamOwner, fields)).status).toBe(200)
	const sent = new URLSearchParams(String(fetchMock.mock.calls[0]?.[1]?.body))
	expect(sent.has('code_verifier')).toBe(false)
	expect(sent.has('client_secret')).toBe(false)
})

test('a published registration also checks workspace permission on older browser requests', async () => {
	const {
		turnOffCreation,
		member,
		exchange,
		connect,
		teamOwner,
		fetchMock,
		snapshot,
	} = await platform('published')
	const payload = { tokenPayload: { access_token: 'legacy-token' } }
	await turnOffCreation()
	await expectDenied(exchange(member()), 'integration:create')
	await expectDenied(connect(member(), payload), 'integration:create')
	expect((await connect(teamOwner, payload)).status).toBe(200)
	const before = snapshot()
	await expectDenied(exchange(member()), 'integration:write')
	await expectDenied(connect(member(), payload), 'integration:write')
	expect(snapshot()).toEqual(before)
	expect(fetchMock).not.toHaveBeenCalled()
})

test('a renewed preview during exchange rejects the old response without touching the grant', async () => {
	const { teamOwner, connect, fetchMock, saveApp, snapshot } = await platform()
	expect((await connect(teamOwner)).status).toBe(200)
	const before = snapshot()
	fetchMock.mockImplementationOnce(async () => {
		await saveApp()
		return Response.json({ access_token: 'stale-token', scope: 'events.read' })
	})
	const saved = await connect(teamOwner)
	expect(saved.status).toBe(409)
	expect(saved.data).toMatchObject({ ok: false })
	expect(snapshot()).toEqual(before)
	expect((await connect(teamOwner)).status).toBe(200)
})

test('a member authorized to create cannot replace a grant created during the provider exchange', async () => {
	const { member, teamOwner, connect, fetchMock, target } = await platform()
	fetchMock.mockImplementationOnce(async () => {
		expect((await connect(teamOwner)).status).toBe(200)
		return Response.json({ access_token: 'out-of-date', scope: 'events.read' })
	})
	expect((await connect(member())).status).toBe(409)
	expect((await target())?.grantVersion).toBe(1)
	expect(fetchMock).toHaveBeenCalledTimes(2)
})

test.each(['before poll', 'during exchange'])(
	'website device sign-in checks creation access withdrawn %s',
	async (when) => {
		const t = await platform('published')
		const {
			member,
			otherMember,
			setCreation,
			env,
			selected,
			fetchMock,
			snapshot,
		} = t
		const start = (user: WebsiteUser) =>
			startAccountDeviceConnect({ env, user, fields: selected })
		const started = await start(member())
		if (!('sessionId' in started.data)) throw Error('Session not started')
		const sessionId = started.data.sessionId
		if (when === 'during exchange') duringExchange(t, t.turnOffCreation)
		else await setCreation(false)
		expect(fetchMock).toHaveBeenCalledTimes(1)
		await expectDenied(
			pollAccountDeviceConnect({ env, user: member(), fields: { sessionId } }),
			'integration:create',
		)
		expect(snapshot()).toEqual([])
		await expectDenied(start(member()), 'integration:create')
		await setCreation(true)
		const approved = await pollAccountDeviceConnect({
			env,
			user: member(),
			fields: { sessionId },
		})
		expect(approved.data).toMatchObject({ ok: true, status: 'approved' })
		await expectDenied(start(otherMember), 'integration:write')
		expect(fetchMock).toHaveBeenCalledTimes(2)
	},
)

test.each(['before poll', 'during exchange'])(
	'MCP device sign-in checks creation access withdrawn %s',
	async (when) => {
		const t = await platform('published')
		const { member, setCreation, env, selected, fetchMock, snapshot } = t
		const ctx = () => {
			const user = member()
			return {
				env,
				callerContext: createMcpCallerContext({
					source: { kind: 'mcp-oauth' },
					baseUrl: 'https://kody.local',
					user: user.mcpUser,
					orgBinding: { org: user.request.org, role: 'member' },
				}),
			}
		}
		const { sessionId } = await integrationDeviceConnectStartCapability.handler(
			selected,
			ctx(),
		)
		const poll = () =>
			integrationDeviceConnectPollCapability.handler({ sessionId }, ctx())
		if (when === 'during exchange') duringExchange(t, t.turnOffCreation)
		else await setCreation(false)
		await expect(poll()).rejects.toThrow(AuthorizationError)
		expect(snapshot()).toEqual([])
		await setCreation(true)
		await expect(poll()).resolves.toMatchObject({
			ok: true,
			status: 'approved',
		})
		expect(fetchMock).toHaveBeenCalledTimes(2)
	},
)
