import { env, exports } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { RuntimePackageAppVisitSession } from '@kody-internal/shared/runtime-worker.ts'
import {
	createAuthCookie,
	createAuthSessionId,
	setAuthSessionSecret,
} from '#app/auth-session.ts'
import {
	endBrowserAccountActivation,
	revokeRequestAuthSession,
} from '#app/auth-session-revocation.ts'
import { invalidatePackageAppOwnerCache } from '#app/package-app-owner.ts'
import { readPackageAppSession } from '#app/package-app-session.ts'
import { revokeApiToken } from '#worker/api-tokens/service.ts'
import { reservePackagePreview } from '#worker/package-previews/repo.ts'
import {
	consoleWarn,
	silenceExpectedConsoleWarns,
} from '#worker/test-support/console-spies.ts'
import {
	accessFixture,
	packageAppSessionCookieFor,
	seedPackageAppAccessFixture,
	type AccessFixturePerson,
} from '#worker/test-support/package-app-access-fixture.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import {
	memberAccessEpochTtlMs,
	packageRealtimeSessionRpc,
	realtimeAccessRecheckMs,
	type PackageRealtimeConnectOptions,
	type PackageRealtimeSession,
} from './realtime-session.ts'

/**
 * Member sockets are re-authorized with the same decision the next HTTP
 * request from their visit session gets, against real D1 access rows. Only
 * the app hook is stubbed: the fixture apps have no published source.
 */

const mutableEnv = env as unknown as Record<string, unknown>
const { orgId, orgSlug, privateApp } = accessFixture
const privateOrigin = `https://${privateApp.slug}--${orgSlug}.packages.isolated.test`

type TestInstance = {
	env: Env
	webSocketClose: PackageRealtimeSession['webSocketClose']
	broadcast: (input: { data: string }) => Promise<{ deliveredCount: number }>
	resolveRealtimeHookResult: (input: {
		payload: { event: string; facet: string; session: { id: string } }
	}) => Promise<Array<unknown>>
	recordSessionUsage: () => void
	alarm: () => Promise<void>
	stateSnapshot: {
		sessions: Record<
			string,
			{ facet: string; visitSession?: RuntimePackageAppVisitSession | null }
		>
	}
}

beforeEach(async () => {
	mutableEnv.APP_BASE_URL = 'https://app.kody.test:8788'
	mutableEnv.PACKAGE_APP_BASE_URL = 'https://packages.isolated.test'
	mutableEnv.SENTRY_ENVIRONMENT = 'production'
	setAuthSessionSecret(env.COOKIE_SECRET)
	await seedPackageAppAccessFixture()
	// Decisions are cached per access epoch; a test may have removed a grant.
	await bumpAccessEpoch()
	for (const person of Object.values(accessFixture.people)) {
		invalidatePackageAppOwnerCache({
			stableUserId: testStableUserIdFromEmail(person.email),
		})
	}
})

function bumpAccessEpoch() {
	return env.APP_DB.prepare(
		`UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?`,
	)
		.bind(orgId)
		.run()
}

type TestBinding = {
	env: Env
	userId: ReturnType<typeof ownerIdFromStored>
	packageId: string
	kodyId: string
	sourceId: string
	baseUrl: string
	preview?: { id: string; artifactDigest: string; origin: string }
}

function createBinding(): TestBinding {
	return {
		env,
		userId: ownerIdFromStored(orgId),
		packageId: privateApp.id,
		kodyId: privateApp.slug,
		sourceId: `src-${privateApp.id}`,
		baseUrl: 'https://app.kody.test:8788',
	}
}

function getStub(binding: TestBinding) {
	const namespace =
		env.PACKAGE_REALTIME_SESSION as DurableObjectNamespace<PackageRealtimeSession>
	return namespace.get(
		namespace.idFromName(
			JSON.stringify([
				binding.userId,
				binding.preview ? `preview:${binding.preview.id}` : binding.packageId,
			]),
		),
	)
}

function inInstance(
	binding: TestBinding,
	run: (instance: TestInstance, state: DurableObjectState) => Promise<void>,
) {
	return runInDurableObject(getStub(binding), async (instance, state) => {
		await run(instance as unknown as TestInstance, state)
	})
}

async function prepare(binding: TestBinding) {
	await inInstance(binding, async (instance) => {
		instance.resolveRealtimeHookResult = async () => []
		instance.recordSessionUsage = () => undefined
	})
}

function failRevocationLookup(db: D1Database) {
	const original = db.prepare.bind(db)
	return vi.spyOn(db, 'prepare').mockImplementation((sql) => {
		if (sql.includes('FROM revoked_auth_sessions'))
			throw new Error('Read unavailable')
		return original(sql)
	})
}

function visitSessionFor(
	person: AccessFixturePerson,
	overrides: Partial<RuntimePackageAppVisitSession> = {},
): RuntimePackageAppVisitSession {
	return {
		stableUserId: testStableUserIdFromEmail(accessFixture.people[person].email),
		issuedAt: Date.now() - 1_000,
		expiresAt: Date.now() + 60 * 60 * 1000,
		handle: orgSlug,
		kodyId: privateApp.slug,
		...overrides,
	}
}

async function memberFrame(binding: TestBinding) {
	const session = visitSessionFor('member')
	const frame = {
		sessionId: createAuthSessionId(),
		activationId: createAuthSessionId(),
	}
	const cookie = await createAuthCookie(
		{
			stableUserId: session.stableUserId,
			email: accessFixture.people.member.email,
			rememberMe: false,
		},
		true,
		session.issuedAt,
		frame.sessionId,
		frame.activationId,
	)
	const request = new Request(binding.baseUrl, {
		headers: { Cookie: cookie.split(';')[0]! },
	})
	return { request, session, visit: { ...session, frame } }
}

async function connect(
	binding: TestBinding,
	facet: string,
	visitSession: RuntimePackageAppVisitSession | null,
) {
	const options: PackageRealtimeConnectOptions = {
		access: 'member',
		visitor: null,
		visitSession,
	}
	const response = await packageRealtimeSessionRpc(binding).connect(
		new Request(`${privateOrigin}/ws/${facet}`, {
			headers: { Upgrade: 'websocket' },
		}),
		facet,
		options,
	)
	const socket = response.webSocket
	socket?.accept()
	onTestFinished(() => {
		if (socket?.readyState === WebSocket.OPEN) socket.close(1000, 'done')
	})
	const messages: Array<string> = []
	socket?.addEventListener('message', (event) => {
		messages.push(String(event.data))
	})
	let close: { code: number; reason: string } | null = null
	const closed = new Promise<{ code: number; reason: string }>((resolve) => {
		socket?.addEventListener('close', (event) => {
			close = { code: event.code, reason: event.reason }
			resolve(close)
		})
	})
	return { response, socket, closed, messages, isOpen: () => close === null }
}

async function openFacets(binding: TestBinding) {
	const { sessions } = await packageRealtimeSessionRpc(binding).listSessions()
	return sessions.map((session) => session.facet).sort()
}

test('a member connect without the visit session it was opened from is refused', async () => {
	const binding = createBinding()
	await prepare(binding)
	const refused = await connect(binding, 'room', null)
	expect(refused.response.status).toBe(403)
})

test.each(['live', 'switched', 'signed out', 'expired', 'unavailable'])(
	'closing a frame removes its subscription and only calls disconnect for a live visit (%s)',
	async (status) => {
		const binding = createBinding()
		const afterConnect = vi.fn()
		await inInstance(binding, async (instance, state) => {
			instance.recordSessionUsage = () => undefined
			instance.resolveRealtimeHookResult = async ({ payload }) => {
				if (payload.event === 'connect')
					return [{ type: 'subscribe', topic: 'presence' }]
				const id = payload.session.id
				afterConnect({
					event: payload.event,
					id,
					session: instance.stateSnapshot.sessions[id],
					stored: await state.storage.get(`session-state:${id}`),
				})
				return []
			}
		})
		const { request, visit } = await memberFrame(binding)
		const frame = await connect(binding, 'frame', visit)
		const rpc = packageRealtimeSessionRpc(binding)
		const { sessions } = await rpc.listSessions({ topic: 'presence' })
		expect(sessions).toHaveLength(1)
		const id = sessions[0]!.session_id
		if (status === 'switched') await endBrowserAccountActivation(request, env)
		if (status === 'signed out') await revokeRequestAuthSession(request, env)
		if (status === 'unavailable')
			silenceExpectedConsoleWarns(['package-realtime-frame-check-failed'])
		await inInstance(binding, async (instance, state) => {
			const key = `session-state:${id}`
			expect(await state.storage.get(key)).toMatchObject({
				topics: ['presence'],
			})
			if (status === 'expired')
				instance.stateSnapshot.sessions[id]!.visitSession!.expiresAt =
					Date.now() - 1
			const failure =
				status === 'unavailable'
					? failRevocationLookup(instance.env.APP_DB)
					: null
			try {
				// Await the whole close handler, including the visit check after removal.
				const [socket] = state.getWebSockets(`session:${id}`)
				await instance.webSocketClose(socket!, 1000, 'done', true)
			} finally {
				failure?.mockRestore()
			}
			expect(instance.stateSnapshot.sessions[id]).toBeUndefined()
			expect(await state.storage.get(key)).toBeUndefined()
		})
		await expect(frame.closed).resolves.toEqual({ code: 1000, reason: 'done' })
		expect((await rpc.listSessions({ topic: 'presence' })).sessions).toEqual([])
		if (status === 'live') {
			expect(afterConnect).toHaveBeenCalledExactlyOnceWith({
				event: 'disconnect',
				id,
				session: undefined,
				stored: undefined,
			})
		} else {
			expect(afterConnect).not.toHaveBeenCalled()
		}
		if (status === 'unavailable')
			expect(consoleWarn).toHaveBeenCalledWith(
				'package-realtime-frame-check-failed',
				expect.objectContaining({ message: 'Read unavailable' }),
			)
	},
)

test.each([
	{ change: 'account switch', delivery: 'alarm' },
	{ change: 'sign-out', delivery: 'alarm' },
	{ change: 'account switch', delivery: 'message' },
	{ change: 'sign-out', delivery: 'message' },
	{ change: 'account switch', delivery: 'broadcast' },
	{ change: 'sign-out', delivery: 'emit' },
])(
	'Kody $change stops the frame at the next $delivery and leaves a separate browser visit open',
	async ({ change, delivery }) => {
		const binding = createBinding()
		await prepare(binding)
		const { request, session, visit } = await memberFrame(binding)
		const frame = await connect(binding, 'frame', visit)
		const browser = await connect(binding, 'browser', session)
		expect(frame.response.status).toBe(101)
		expect(browser.response.status).toBe(101)
		// Warm both sockets' org access checks. Neither change bumps that epoch.
		const rpc = packageRealtimeSessionRpc(binding)
		await expect(rpc.broadcast({ data: 'before' })).resolves.toMatchObject({
			deliveredCount: 2,
		})
		const hooks: Array<string> = []
		await inInstance(binding, async (instance) => {
			instance.resolveRealtimeHookResult = async ({ payload }) => {
				if (payload.facet === 'frame') hooks.push(payload.event)
				return []
			}
		})
		frame.socket!.send('before')
		await vi.waitFor(() => expect(hooks).toEqual(['message']))
		if (change === 'account switch')
			await endBrowserAccountActivation(request, env)
		else await revokeRequestAuthSession(request, env)
		if (delivery === 'alarm') {
			await inInstance(binding, async (instance) => {
				await instance.alarm()
			})
		} else if (delivery === 'message') {
			frame.socket!.send('after')
			await vi.waitFor(() => expect(frame.isOpen()).toBe(false))
		} else if (delivery === 'broadcast') {
			await expect(rpc.broadcast({ data: 'after' })).resolves.toMatchObject({
				deliveredCount: 1,
			})
			await vi.waitFor(() =>
				expect(browser.messages).toEqual(['before', 'after']),
			)
		} else {
			const { sessions } = await rpc.listSessions({ facet: 'frame' })
			await expect(rpc.emit(sessions[0]!.session_id, 'after')).resolves.toEqual(
				{
					delivered: false,
					reason: 'session_not_connected',
				},
			)
		}
		await expect(frame.closed).resolves.toEqual({
			code: 1008,
			reason: 'access-revoked',
		})
		expect(await openFacets(binding)).toEqual(['browser'])
		expect(frame.messages).toEqual(['before'])
		expect(hooks).toEqual(['message'])
	},
)

test('a broadcast checks all embedded visits in one read and keeps the new visit of a saved account', async () => {
	const binding = createBinding()
	await prepare(binding)
	const { visit, request } = await memberFrame(binding)
	const original = await connect(binding, 'original', visit)
	const otherTab = await connect(binding, 'other-tab', visit)
	const otherSignIn = await memberFrame(binding)
	const signedOut = await connect(binding, 'signed-out', otherSignIn.visit)
	const current = await connect(binding, 'current', {
		...visit,
		frame: { ...visit.frame, activationId: createAuthSessionId() },
	})
	const rpc = packageRealtimeSessionRpc(binding)
	expect((await rpc.broadcast({ data: 'warm' })).deliveredCount).toBe(4)
	await inInstance(binding, async (instance) => {
		const prepare = vi.spyOn(instance.env.APP_DB, 'prepare')
		try {
			expect(
				(await instance.broadcast({ data: 'before' })).deliveredCount,
			).toBe(4)
			expect(
				prepare.mock.calls.filter(([sql]) =>
					sql.includes('FROM revoked_auth_sessions'),
				),
			).toHaveLength(1)
		} finally {
			prepare.mockRestore()
		}
	})
	await endBrowserAccountActivation(request, env)
	await revokeRequestAuthSession(otherSignIn.request, env)
	expect((await rpc.broadcast({ data: 'after' })).deliveredCount).toBe(1)
	for (const client of [original, otherTab, signedOut]) {
		await expect(client.closed).resolves.toEqual({
			code: 1008,
			reason: 'access-revoked',
		})
		expect(client.messages).toEqual(['warm', 'before'])
	}
	await vi.waitFor(() =>
		expect(current.messages).toEqual(['warm', 'before', 'after']),
	)
	const delayed = await connect(binding, 'delayed', visit)
	expect(delayed.response.status).toBe(403)
	expect(await openFacets(binding)).toEqual(['current'])
})

test('a failed visit check blocks embedded delivery without closing an independent browser socket', async () => {
	const binding = createBinding()
	await prepare(binding)
	const { visit, session } = await memberFrame(binding)
	const frame = await connect(binding, 'frame', visit)
	const browser = await connect(binding, 'browser', session)
	silenceExpectedConsoleWarns(['package-realtime-frame-check-failed'])
	await inInstance(binding, async (instance) => {
		await instance.alarm()
		const failure = failRevocationLookup(instance.env.APP_DB)
		try {
			expect((await instance.broadcast({ data: 'hello' })).deliveredCount).toBe(
				1,
			)
		} finally {
			failure.mockRestore()
		}
	})
	await expect(frame.closed).resolves.toEqual({
		code: 1011,
		reason: 'access-check-failed',
	})
	expect(consoleWarn).toHaveBeenCalledWith(
		'package-realtime-frame-check-failed',
		expect.objectContaining({ message: 'Read unavailable' }),
	)
	expect(frame.messages).toEqual([])
	await vi.waitFor(() => expect(browser.messages).toEqual(['hello']))
})

test('removing a grant closes that member socket at the next recheck while the owner stays connected', async () => {
	const binding = createBinding()
	await prepare(binding)
	const member = await connect(binding, 'member', visitSessionFor('member'))
	const owner = await connect(binding, 'owner', visitSessionFor('owner'))
	expect(member.response.status).toBe(101)
	await inInstance(binding, async (instance, state) => {
		const alarm = await state.storage.getAlarm()
		expect(alarm).not.toBeNull()
		expect(alarm ?? Infinity).toBeLessThanOrEqual(
			Date.now() + realtimeAccessRecheckMs,
		)
		await instance.alarm()
	})
	expect(await openFacets(binding)).toEqual(['member', 'owner'])

	await env.APP_DB.prepare(
		`DELETE FROM grants WHERE id = 'grant-cost-member'`,
	).run()
	await bumpAccessEpoch()
	await inInstance(binding, async (instance) => {
		await instance.alarm()
	})
	await expect(member.closed).resolves.toEqual({
		code: 1008,
		reason: 'access-revoked',
	})
	expect(owner.isOpen()).toBe(true)
	expect(await openFacets(binding)).toEqual(['owner'])
	owner.socket?.close(1000, 'done')
})

async function removeMember() {
	const memberId = testStableUserIdFromEmail(accessFixture.people.member.email)
	// The offboarding batch tombstones the membership and bumps the epoch.
	await env.APP_DB.prepare(
		`UPDATE org_memberships SET deleted_at = ? WHERE org_id = ? AND user_id = ?`,
	)
		.bind(new Date().toISOString(), orgId, memberId)
		.run()
	await bumpAccessEpoch()
	invalidatePackageAppOwnerCache({ stableUserId: memberId })
	// Past the cached epoch read: no alarm runs before the broadcast.
	await new Promise((resolve) => setTimeout(resolve, memberAccessEpochTtlMs))
}

async function restoreMember() {
	await env.APP_DB.prepare(
		`UPDATE org_memberships SET deleted_at = NULL WHERE org_id = ?`,
	)
		.bind(orgId)
		.run()
}

async function broadcastAcrossMemberRemoval(binding: TestBinding) {
	await prepare(binding)
	const member = await connect(binding, 'member', visitSessionFor('member'))
	const owner = await connect(binding, 'owner', visitSessionFor('owner'))
	expect(member.response.status).toBe(101)
	const rpc = packageRealtimeSessionRpc(binding)
	await expect(rpc.broadcast({ data: 'before' })).resolves.toMatchObject({
		deliveredCount: 2,
	})

	try {
		await removeMember()
		await expect(rpc.broadcast({ data: 'after' })).resolves.toMatchObject({
			deliveredCount: 1,
		})
		await expect(member.closed).resolves.toEqual({
			code: 1008,
			reason: 'access-revoked',
		})
		await expect(rpc.broadcast({ data: 'again' })).resolves.toMatchObject({
			deliveredCount: 1,
		})
		await vi.waitFor(() =>
			expect(owner.messages).toEqual(['before', 'after', 'again']),
		)
		expect(owner.isOpen()).toBe(true)
		expect(await openFacets(binding)).toEqual(['owner'])
		return member.messages
	} finally {
		owner.socket?.close(1000, 'done')
		await restoreMember()
	}
}

test('a member removed from the org stops receiving app broadcasts before the next recheck', async () => {
	expect(await broadcastAcrossMemberRemoval(createBinding())).toEqual([
		'before',
	])
})

test('a member removed from the org stops receiving preview broadcasts before the next recheck', async () => {
	const id = crypto.randomUUID().replaceAll('-', '')
	const binding = createBinding()
	const preview = await reservePackagePreview({
		db: env.APP_DB,
		id,
		orgId,
		creatorUserId: testStableUserIdFromEmail(accessFixture.people.owner.email),
		sourcePackageId: binding.packageId,
		sourceId: binding.sourceId,
		sourceCommit: 'a'.repeat(40),
		target: 'mock',
	})
	expect(preview).not.toBeNull()
	await env.APP_DB.prepare(
		`UPDATE package_previews SET artifact_digest = 'digest' WHERE id = ?`,
	)
		.bind(id)
		.run()
	const received = await broadcastAcrossMemberRemoval({
		...binding,
		preview: {
			id,
			artifactDigest: 'digest',
			origin: `https://${id}.previews.isolated.test`,
		},
	})
	expect(received).toEqual(['before'])
})

test('a member removed from the org gets no direct emit before the next recheck', async () => {
	const binding = createBinding()
	await prepare(binding)
	const member = await connect(binding, 'member', visitSessionFor('member'))
	const rpc = packageRealtimeSessionRpc(binding)
	const memberSessionId = (await rpc.listSessions()).sessions[0]?.session_id
	expect(memberSessionId).toBeDefined()
	await expect(rpc.emit(memberSessionId ?? '', 'hello')).resolves.toEqual({
		delivered: true,
	})

	try {
		await removeMember()
		await expect(rpc.emit(memberSessionId ?? '', 'gone')).resolves.toEqual({
			delivered: false,
			reason: 'session_not_connected',
		})
		await expect(member.closed).resolves.toEqual({
			code: 1008,
			reason: 'access-revoked',
		})
		expect(member.messages).toEqual(['hello'])
	} finally {
		await restoreMember()
	}
})

test('the alarm shares D1 reads for visits using the same token and closes them all after revocation', async () => {
	const binding = createBinding()
	await prepare(binding)
	const userId = testStableUserIdFromEmail(accessFixture.people.owner.email)
	const tokenId = `realtime-agent-token-${crypto.randomUUID()}`
	await env.APP_DB.prepare(
		`CREATE TABLE IF NOT EXISTS api_tokens (
			id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL, org_id TEXT NOT NULL,
			org_binding TEXT NOT NULL DEFAULT 'org', name TEXT NOT NULL,
			token_hash TEXT NOT NULL, scopes_json TEXT NOT NULL,
			idle_ttl_seconds INTEGER NOT NULL, expires_at TEXT NOT NULL,
			max_expires_at TEXT NOT NULL, created_via TEXT NOT NULL,
			created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_used_at TEXT,
			rotated_at TEXT, revoked_at TEXT, profile_id TEXT, deleted_at TEXT
		)`,
	).run()
	const nowIso = new Date().toISOString()
	const expiresAt = new Date(Date.now() + 3_600_000).toISOString()
	await env.APP_DB.prepare(
		`INSERT INTO api_tokens (
			id, user_id, org_id, name, token_hash, scopes_json, idle_ttl_seconds,
			expires_at, max_expires_at, created_via, created_at, updated_at
		) VALUES (?, ?, ?, 'realtime-agent', 'hash', '["app:execute"]', 3600, ?, ?, 'api', ?, ?)`,
	)
		.bind(tokenId, userId, userId, expiresAt, expiresAt, nowIso, nowIso)
		.run()
	const agents = []
	const issuedAt = Date.now() - 1_000
	for (let index = 0; index < 4; index++) {
		const facet = `agent-${index}`
		const agent = await connect(
			binding,
			facet,
			visitSessionFor('owner', {
				issuedAt: issuedAt - index,
				credential: { kind: 'api-token', id: tokenId, scopes: ['app:execute'] },
			}),
		)
		expect(agent.response.status).toBe(101)
		agents.push(agent)
	}
	const person = await connect(binding, 'person', visitSessionFor('owner'))
	await inInstance(binding, async (instance) => {
		const prepare = vi.spyOn(instance.env.APP_DB, 'prepare')
		try {
			await instance.alarm()
			const queries = prepare.mock.calls.map(([sql]) => sql)
			expect(
				queries.filter((sql) => sql.includes('FROM api_tokens')),
			).toHaveLength(1)
			expect(
				queries.filter((sql) =>
					sql.includes('SELECT personal_org_id, stable_user_id'),
				),
			).toHaveLength(2)
			expect(
				queries.filter((sql) => sql.includes('SELECT access_epoch FROM orgs')),
			).toHaveLength(3)
		} finally {
			prepare.mockRestore()
		}
	})
	expect(await openFacets(binding)).toEqual([
		'agent-0',
		'agent-1',
		'agent-2',
		'agent-3',
		'person',
	])

	await revokeApiToken({ db: env.APP_DB, userId, tokenId })
	await inInstance(binding, async (instance) => {
		await instance.alarm()
	})
	for (const agent of agents) {
		await expect(agent.closed).resolves.toEqual({
			code: 1008,
			reason: 'access-revoked',
		})
	}
	expect(person.isOpen()).toBe(true)
	person.socket?.close(1000, 'done')
})

test('a visit session closes when its cookie expires, on the alarm and before any frame is delivered', async () => {
	const binding = createBinding()
	await prepare(binding)
	const expiresAt = Date.now() + 30_000
	const framed = await connect(
		binding,
		'framed',
		visitSessionFor('owner', { expiresAt }),
	)
	const alarmed = await connect(
		binding,
		'alarmed',
		visitSessionFor('owner', { expiresAt }),
	)
	const live = await connect(binding, 'live', visitSessionFor('owner'))
	const sessionIds: Record<string, string> = {}
	await inInstance(binding, async (instance, state) => {
		// The alarm fires no later than the hard expiry.
		expect(await state.storage.getAlarm()).toBeLessThanOrEqual(expiresAt)
		for (const [id, session] of Object.entries(
			instance.stateSnapshot.sessions,
		)) {
			sessionIds[session.facet] = id
			if (session.facet !== 'live' && session.visitSession) {
				session.visitSession.expiresAt = Date.now() - 1
			}
		}
	})

	const rpc = packageRealtimeSessionRpc(binding)
	await expect(rpc.emit(sessionIds.framed ?? '', 'hello')).resolves.toEqual({
		delivered: false,
		reason: 'session_not_connected',
	})
	await expect(framed.closed).resolves.toEqual({
		code: 1008,
		reason: 'session-expired',
	})

	await inInstance(binding, async (instance) => {
		await instance.alarm()
	})
	await expect(alarmed.closed).resolves.toEqual({
		code: 1008,
		reason: 'session-expired',
	})
	expect(live.isOpen()).toBe(true)
	live.socket?.close(1000, 'done')
})

test('signing out of the app closes the sockets that visit session opened, and only those', async () => {
	const binding = createBinding()
	await prepare(binding)
	const cookie = await packageAppSessionCookieFor('member')
	const parsed = await readPackageAppSession({
		request: new Request(`${privateOrigin}/`, { headers: { Cookie: cookie } }),
		env,
		slug: privateApp.slug,
	})
	if (!parsed) throw new Error('Expected a parsed package-app session.')
	const otherApp = { ...binding, packageId: `package-${crypto.randomUUID()}` }
	await prepare(otherApp)
	const signedIn = await connect(
		otherApp,
		'signed-in',
		visitSessionFor('member', {
			issuedAt: parsed.issuedAt,
			expiresAt: parsed.expiresAt,
		}),
	)
	const onApp = await connect(
		binding,
		'on-app',
		visitSessionFor('member', {
			issuedAt: parsed.issuedAt,
			expiresAt: parsed.expiresAt,
		}),
	)
	const otherOnApp = await connect(
		binding,
		'other-on-app',
		visitSessionFor('member'),
	)

	const response = await exports.default.fetch(
		new Request(`${privateOrigin}/-/auth/logout`, {
			redirect: 'manual',
			headers: { Cookie: cookie },
		}),
	)
	expect(response.status).toBe(302)
	await expect(onApp.closed).resolves.toEqual({
		code: 1008,
		reason: 'signed-out',
	})
	expect(otherOnApp.isOpen()).toBe(true)
	// Another app's sockets are untouched.
	expect(signedIn.isOpen()).toBe(true)
	for (const socket of [signedIn, otherOnApp]) {
		socket.socket?.close(1000, 'done')
	}
})

test("withdrawing an outside collaborator's Run as me approval closes their socket", async () => {
	const binding = createBinding()
	await prepare(binding)
	const collaboratorId = testStableUserIdFromEmail(
		accessFixture.people.collaborator.email,
	)
	await env.APP_DB.prepare(
		`INSERT OR IGNORE INTO package_app_run_consents (person_id, package_id, approved_at)
		 VALUES (?, ?, ?)`,
	)
		.bind(collaboratorId, privateApp.id, new Date().toISOString())
		.run()
	const collaborator = await connect(
		binding,
		'collaborator',
		visitSessionFor('collaborator'),
	)
	await inInstance(binding, async (instance) => {
		await instance.alarm()
	})
	expect(collaborator.isOpen()).toBe(true)

	await env.APP_DB.prepare(
		`DELETE FROM package_app_run_consents WHERE person_id = ? AND package_id = ?`,
	)
		.bind(collaboratorId, privateApp.id)
		.run()
	await inInstance(binding, async (instance) => {
		await instance.alarm()
	})
	await expect(collaborator.closed).resolves.toEqual({
		code: 1008,
		reason: 'access-revoked',
	})
})

test('a socket closes once its session slug names a different app than the one it runs', async () => {
	const binding = {
		...createBinding(),
		packageId: `package-${crypto.randomUUID()}`,
	}
	await prepare(binding)
	const owner = await connect(binding, 'owner', visitSessionFor('owner'))
	await inInstance(binding, async (instance) => {
		await instance.alarm()
	})
	await expect(owner.closed).resolves.toEqual({
		code: 1008,
		reason: 'access-revoked',
	})
})
