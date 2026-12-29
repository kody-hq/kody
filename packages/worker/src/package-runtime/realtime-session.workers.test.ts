import { env } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { expect, test, vi } from 'vitest'
import { sessionBroadcastCapability } from '#mcp/capabilities/apps/session-broadcast.ts'
import { sessionEmitCapability } from '#mcp/capabilities/apps/session-emit.ts'
import { sessionListCapability } from '#mcp/capabilities/apps/session-list.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { planGrantUpsert } from '#worker/orgs/access-writes.ts'
import { runWithCurrentSecretAuthority } from '#worker/secrets/secret-authority.ts'
import {
	grantPackageAppProfile,
	seedPackageAppPublisherProfile,
} from '#worker/test-support/package-app-publisher-profile.ts'
import {
	ensurePackageSubscriptionTestSchema,
	seedAccount,
} from '#worker/test-support/workers-seed.ts'
import { ensureSecretBucketsTestSchema } from '#worker/secrets-test-schema.ts'
import { ensureUsersTestSchema } from '#worker/users-test-schema.ts'
import { setupServedPackageApp } from '#worker/test-support/served-package-app.ts'
import {
	packageRealtimeSessionRpc,
	type PackageRealtimeSession,
	realtimeBackpressureLimits,
	resolvePackageAppWorkerBuildInput,
} from './realtime-session.ts'
import {
	forgetPackageAppRunsAs,
	PackageAppRunsAsUnavailableError,
	packageAppRunsAsUnavailableMessages,
} from './package-app-authority.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createPackageRunRealtimeTool } from './package-run-realtime.ts'
import { signLocalExecutePackageBinding } from './local-execute-package-binding.ts'
import { packageRunRealtimeToolName } from '@kody-internal/shared/package-realtime-runtime-source.ts'
import {
	createApiInvocationContext,
	type ApiPrincipal,
} from '#worker/open-api/context.ts'
import { runCapabilityProxyCall } from '#worker/open-api/capability-proxy.ts'
import { servePackageAppRequest } from './package-app-serve.ts'
import { buildPackageAppWorker } from './package-app.ts'
import { endPackageAppVisit } from './package-app-visit-ticket.ts'
import { writePublishedCredentialNeeds } from './published-runtime-artifacts.ts'

import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'

async function seedRealtimePackage() {
	const db = env.APP_DB
	const id = crypto.randomUUID()
	const email = `realtime-${id}@example.com`
	const personId = testStableUserIdFromEmail(email)
	await ensureUsersTestSchema({ db, columns: ['email_verified_at'] })
	await seedAccount({
		db,
		email,
		username: `realtime-${id}`,
		stableUserId: personId,
	})
	await ensurePackageSubscriptionTestSchema(db)
	await ensureSecretBucketsTestSchema(db)
	return {
		db,
		personId,
		email,
		...(await insertRealtimePackage(db, personId, id)),
	}
}

async function insertRealtimePackage(
	db: D1Database,
	orgId: string,
	id = crypto.randomUUID(),
) {
	const packageId = `package-${id}`
	const packageName = `@realtime/${packageId}`
	const now = new Date().toISOString()
	await db
		.prepare(
			`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id, has_app, created_at, updated_at)
		 VALUES (?, ?, ?, ?, 'Realtime test', ?, 1, ?, ?)`,
		)
		.bind(packageId, orgId, packageName, packageId, `source-${id}`, now, now)
		.run()
	return { packageId, packageName }
}

test.each(['inherited', 'executor', 'secret-provider', 'empty', 'missing'])(
	'anonymous HTTP and team-org realtime use the effective credential closure (%s)',
	async (closure) => {
		const app = await setupServedPackageApp({
			teamOrg: true,
			appSource: `export default {
				fetch(request) {
					return new Response((request.headers.get('X-Kody-Visit-Ticket') ?? '').slice(0, 5))
				},
			}`,
		})
		const {
			id: packageId,
			sourceId,
			kodyId,
			publishedCommit,
		} = app.savedPackage
		if (closure !== 'empty') {
			await writePublishedCredentialNeeds({
				env,
				sourceId,
				publishedCommit,
				needs:
					closure === 'missing'
						? null
						: [
								closure === 'secret-provider'
									? {
											key: 'vault',
											kind: 'secret-provider',
											provider: 'vault',
											package: '@example/vault',
											description: 'Read from the vault',
											multiple: false,
										}
									: {
											key: 'calendar',
											provider: 'google',
											description: 'Read the calendar',
											multiple: false,
											from: '@example/dependency',
											...(closure === 'executor'
												? { supplier: 'executor', required: false }
												: {}),
										},
							],
			})
		}
		const userId = ownerIdFromStored(app.appOwnerId)
		const response = await servePackageAppRequest({
			env,
			request: new Request(
				`https://kody.dev/@${app.appSlug}/packages/${kodyId}`,
			),
			owner: {
				userId,
				username: app.appSlug,
				email: 'owner@example.com',
				displayName: 'Team app org',
			},
			visitor: null,
			approvedPublishedCommit: publishedCommit,
			packagePath: {
				username: app.appSlug,
				kodyId,
				restPath: '/',
				mount: 'username-path',
			},
		})
		expect(response.status).toBe(200)
		expect(await response.text()).toBe(closure === 'empty' ? '' : 'kva1.')

		const buildInput = await resolvePackageAppWorkerBuildInput({
			env,
			binding: {
				userId,
				packageId,
				kodyId,
				sourceId,
				baseUrl: 'https://kody.dev',
			},
		})
		const { visit } = await buildPackageAppWorker({
			env,
			...buildInput,
			surface: 'app_realtime',
		})
		try {
			expect(visit.visitor).toBeNull()
			if (closure !== 'empty') {
				expect(visit.ticket).toMatch(/^kva1\./)
				expect(visit.nonce).not.toBeNull()
			} else {
				expect(visit.ticket).toBeNull()
				expect(visit.nonce).toBeNull()
			}
		} finally {
			await endPackageAppVisit(env.APP_DB, visit.nonce)
		}
	},
)

test('package run realtime honors app grants and credential scopes', async () => {
	const { db, personId, email, packageId } = await seedRealtimePackage()
	const profileInput = { db, orgId: personId, packageId, publisherId: personId }
	const profile = await seedPackageAppPublisherProfile(profileInput)
	await grantPackageAppProfile({
		...profileInput,
		grants: [
			{ resourceType: 'app', resourceId: packageId, permissions: ['app:read'] },
			{
				resourceType: 'app',
				resourceId: 'other-package',
				permissions: ['app:execute'],
			},
		],
	})
	const context = {
		baseUrl: 'https://example.com',
		user: {
			userId: personIdFromStored(personId),
			email,
			displayName: 'Realtime test',
		},
		storageContext: {
			appId: packageId,
			packageId,
			storageId: null,
			sessionId: null,
		},
	}
	const withProfile = createPackageRunRealtimeTool({
		env,
		packageId,
		callerContext: createMcpCallerContext({
			...context,
			source: { kind: 'session' },
			profileId: profile.profileId,
		}),
	})
	const scoped = createPackageRunRealtimeTool({
		env,
		packageId,
		callerContext: createMcpCallerContext({
			...context,
			source: { kind: 'api-token', tokenId: 'realtime-test' },
			scopes: ['app:read'],
		}),
	})
	const write = { operation: 'broadcast', data: 'hello' }
	await runWithCurrentSecretAuthority(packageId, async () => {
		await expect(withProfile(write)).rejects.toMatchObject({
			code: 'profile_grant',
			permission: 'app:execute',
		})
		await expect(scoped(write)).rejects.toMatchObject({
			code: 'credential_scope',
			permission: 'app:execute',
		})
		await expect(withProfile({ operation: 'listSessions' })).resolves.toEqual({
			sessions: [],
		})
	})
	await expect(withProfile(write)).rejects.toThrow(
		/verified package app context/,
	)
})

test('session capabilities honor app-specific profile and member grants', async () => {
	const db = env.APP_DB
	const { appOwnerId, appSlug, ownerId, username, packageId } =
		await setupServedPackageApp({
			teamOrg: true,
			appSource: 'export default {}',
		})
	const { packageId: otherPackageId } = await insertRealtimePackage(
		db,
		appOwnerId,
	)
	const profileInput = {
		db,
		orgId: appOwnerId,
		packageId,
		publisherId: ownerId,
	}
	const { profileId } = await seedPackageAppPublisherProfile(profileInput)
	const permissions = ['app:read', 'app:execute'] as const
	await grantPackageAppProfile({
		...profileInput,
		grants: [{ resourceType: 'app', resourceId: packageId, permissions }],
	})

	const memberUsername = `member-${appSlug}`
	const memberEmail = `${memberUsername}@example.com`
	const memberId = testStableUserIdFromEmail(memberEmail)
	await seedAccount({
		db,
		username: memberUsername,
		email: memberEmail,
		stableUserId: memberId,
	})
	await db
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', ?)`,
		)
		.bind(appOwnerId, memberId, new Date().toISOString())
		.run()
	const { statements } = await planGrantUpsert({
		db,
		orgId: appOwnerId,
		resourceType: 'app',
		resourceId: packageId,
		subject: { type: 'user', id: memberId },
		preset: null,
		permissions,
		createdByUserId: ownerId,
	})
	await db.batch(statements)

	const org = { id: ownerIdFromStored(appOwnerId), slug: appSlug }
	const baseUrl = 'https://example.com'
	const appCaller = createMcpCallerContext({
		baseUrl,
		user: {
			userId: personIdFromStored(ownerId),
			email: `${username}@example.com`,
			displayName: username,
		},
		source: { kind: 'package-app' },
		orgBinding: { org, role: 'owner' },
		profileId,
		storageContext: {
			appId: packageId,
			packageId,
			sessionId: null,
			storageId: null,
		},
	})
	const memberCaller = createMcpCallerContext({
		baseUrl,
		user: {
			userId: personIdFromStored(memberId),
			email: memberEmail,
			displayName: memberUsername,
		},
		source: { kind: 'session' },
		orgBinding: { org, role: 'member' },
	})
	const operations = [
		[
			sessionListCapability,
			{},
			'app:read',
			{ package_id: packageId, sessions: [] },
		],
		[
			sessionBroadcastCapability,
			{ data: 'hello' },
			'app:execute',
			{ delivered_count: 0, session_ids: [] },
		],
		[
			sessionEmitCapability,
			{ data: 'hello', session_id: 'missing' },
			'app:execute',
			{ delivered: false, reason: 'session_not_connected' },
		],
	] as const

	for (const [capability, args, permission, expected] of operations) {
		const target = { package_id: otherPackageId, ...args }
		await expect(
			capability.handler(target, { env, callerContext: appCaller }),
		).rejects.toMatchObject({
			code: 'profile_grant',
			permission,
			resource: { type: 'app', id: otherPackageId, orgId: appOwnerId },
		})
		await expect(
			capability.handler(target, { env, callerContext: memberCaller }),
		).rejects.toMatchObject({
			code: 'missing_permission',
			permission,
			resource: { type: 'app', id: otherPackageId, orgId: appOwnerId },
		})
		await expect(
			capability.handler(args, { env, callerContext: appCaller }),
		).resolves.toMatchObject(expected)
		await expect(
			capability.handler(
				{ package_id: packageId, ...args },
				{ env, callerContext: memberCaller },
			),
		).resolves.toMatchObject(expected)
	}
})

test('EC package job and workflow export can broadcast only as their verified entry package', async () => {
	const { db, personId, email, packageId, packageName } =
		await seedRealtimePackage()
	const user = {
		userId: personIdFromStored(personId),
		email,
		displayName: 'Realtime test',
	}
	const ecid = 'ec-realtime'
	const runId = 'run-realtime'
	const callerContext = createMcpCallerContext({
		baseUrl: 'https://example.com',
		user,
		source: { kind: 'execution-context-run', ecid, runId, enablementId: null },
		contextRunByOperator: true,
	})
	const dependencyId = `dep-${packageId}`
	await db
		.prepare(
			`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id, has_app, created_at, updated_at)
		 SELECT ?, user_id, ?, ?, description, ?, has_app, created_at, updated_at
		 FROM saved_packages WHERE user_id = ? AND id = ?`,
		)
		.bind(
			dependencyId,
			`@realtime/${dependencyId}`,
			dependencyId,
			`source-${dependencyId}`,
			personId,
			packageId,
		)
		.run()
	const principal: Extract<ApiPrincipal, { kind: 'execution-context-run' }> = {
		kind: 'execution-context-run',
		ecid,
		runId,
		deadline: Date.now() + 60_000,
		scopes: null,
		runtime: { mode: 'all' },
		byOperator: true,
		automationPackageName: packageName,
		packages: { entries: [packageId], all: [packageId, dependencyId] },
	}
	const createBindingFor = (pkg: string, actor = personId, org = personId) =>
		signLocalExecutePackageBinding({
			env,
			packageId: pkg,
			subject: { org, actor },
		})
	const [binding, dependencyBinding, wrongActor, wrongOrg] = await Promise.all([
		createBindingFor(packageId),
		createBindingFor(dependencyId),
		createBindingFor(packageId, 'another-person'),
		createBindingFor(packageId, personId, 'another-org'),
	])
	const invoke = (
		input: ApiPrincipal,
		stamp: unknown,
		operation = 'broadcast',
		context = callerContext,
	) =>
		runCapabilityProxyCall({
			ctx: createApiInvocationContext({
				env,
				callerContext: { ...context, user },
				principal: input,
			}),
			call: {
				path: ['kody', packageRunRealtimeToolName],
				args: [
					{ operation, data: { type: 'update' } },
					...(stamp === undefined ? [] : [stamp]),
				],
			},
		})

	const jobPrincipal = {
		...principal,
		automationHandler: {
			packageName,
			kind: 'job' as const,
			name: 'poll',
			modulePath: './job.ts',
			specifier: 'kody:job-handler',
		},
	}
	await expect(invoke(jobPrincipal, binding)).resolves.toEqual({
		result: { deliveredCount: 0, sessionIds: [] },
	})
	await expect(invoke(principal, binding)).resolves.toEqual({
		result: { deliveredCount: 0, sessionIds: [] },
	})
	await expect(
		invoke({ kind: 'mcp-oauth', expiresAtUnix: 0, grantScopes: [] }, binding),
	).rejects.toThrow(/unavailable in local execute/)
	await expect(invoke({ ...principal, deadline: 0 }, binding)).rejects.toThrow(
		/requires an active saved-package automation/,
	)
	await expect(
		invoke({ ...principal, automationPackageName: null }, binding),
	).rejects.toThrow(/Ad hoc execute/)
	await expect(
		invoke({ ...principal, automationPackageName: '@realtime/other' }, binding),
	).rejects.toThrow(/verified entry package/)
	await expect(
		invoke(
			{
				...principal,
				packages: { entries: [dependencyId], all: [packageId, dependencyId] },
			},
			binding,
		),
	).rejects.toThrow(/verified entry package/)
	await expect(invoke(jobPrincipal, dependencyBinding)).rejects.toThrow(
		/verified entry package/,
	)
	for (const invalid of [
		undefined,
		packageId,
		'kpb1.bad',
		wrongActor,
		wrongOrg,
	]) {
		await expect(invoke(jobPrincipal, invalid)).rejects.toThrow(
			/execution: \{ context: "cloud" \}/,
		)
	}
	const scoped = createMcpCallerContext({
		baseUrl: callerContext.baseUrl,
		user,
		source: { kind: 'execution-context-run', ecid, runId, enablementId: null },
		contextRunByOperator: true,
		scopes: ['package:execute', 'app:read'],
	})
	await expect(
		invoke(jobPrincipal, binding, 'listSessions', scoped),
	).resolves.toEqual({
		result: { sessions: [] },
	})
	await expect(
		invoke(jobPrincipal, binding, 'broadcast', scoped),
	).rejects.toMatchObject({
		status: 403,
	})
})

const memberConnect = {
	visitSession: {
		stableUserId: 'member-person',
		issuedAt: Date.now(),
		expiresAt: Date.now() + 60 * 60 * 1000,
		handle: 'kentcdodds',
		kodyId: 'example',
	},
}

function createBinding(
	overrides?: Partial<{
		userId: string
		packageId: string
		kodyId: string
		sourceId: string
		baseUrl: string
	}>,
) {
	return {
		env,
		userId: ownerIdFromStored(overrides?.userId ?? 'user-1'),
		packageId: overrides?.packageId ?? 'package-1',
		kodyId: overrides?.kodyId ?? 'example',
		sourceId: overrides?.sourceId ?? 'source-1',
		baseUrl: overrides?.baseUrl ?? 'https://example.com',
	}
}

function bindingState({
	env: _env,
	...state
}: ReturnType<typeof createBinding>) {
	return state
}

function postSession(
	instance: { fetch: (request: Request) => Promise<Response> },
	path: string,
	body: Record<string, unknown>,
	headers: Record<string, string> = {},
) {
	return instance.fetch(
		new Request(`https://package-realtime.invalid/session/${path}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', ...headers },
			body: JSON.stringify(body),
		}),
	)
}

function getStub(binding: ReturnType<typeof createBinding>) {
	const namespace =
		env.PACKAGE_REALTIME_SESSION as DurableObjectNamespace<PackageRealtimeSession>
	return namespace.get(
		namespace.idFromName(JSON.stringify([binding.userId, binding.packageId])),
	)
}

test('package realtime connect upgrades through the real durable object stub and hands the request to the connect hook', async () => {
	const binding = createBinding({
		packageId: `package-${crypto.randomUUID()}`,
	})
	const hookPayloads: Array<{
		event: string
		facet: string
		request?: { url: string; method: string; headers: Record<string, string> }
	}> = []

	await runInDurableObject(
		getStub(binding),
		async (instance: PackageRealtimeSession) => {
			const anyInstance = instance as unknown as {
				resolveRealtimeHookResult: (input: {
					payload: (typeof hookPayloads)[number]
				}) => Promise<Array<unknown>>
				recordSessionUsage: () => void
			}
			anyInstance.resolveRealtimeHookResult = async ({ payload }) => {
				hookPayloads.push(payload)
				return []
			}
			anyInstance.recordSessionUsage = () => undefined
		},
	)

	// A cross-isolate stub.fetch with `Upgrade: websocket` is sent as a
	// WebSocket handshake with no body, so this must go through the real stub
	// rather than calling the instance's fetch in-process.
	const response = await packageRealtimeSessionRpc(binding).connect(
		new Request('https://kentcdodds.kody.run/packages/pr-desk/ws/chat', {
			headers: {
				Upgrade: 'websocket',
				'Sec-WebSocket-Protocol': 'kody',
				'User-Agent': 'Mozilla/5.0 test',
			},
		}),
		'chat',
		memberConnect,
	)

	expect(response.status).toBe(101)
	expect(response.webSocket).toBeTruthy()
	response.webSocket?.accept()
	expect(hookPayloads).toHaveLength(1)
	expect(hookPayloads[0]).toMatchObject({
		event: 'connect',
		facet: 'chat',
		request: {
			url: 'https://kentcdodds.kody.run/packages/pr-desk/ws/chat',
			method: 'GET',
			headers: {
				upgrade: 'websocket',
				'sec-websocket-protocol': 'kody',
				'user-agent': 'Mozilla/5.0 test',
			},
		},
	})
	await expect(
		packageRealtimeSessionRpc(binding).listSessions(),
	).resolves.toMatchObject({ sessions: [{ facet: 'chat' }] })
	response.webSocket?.close(1000, 'test-done')
})

test('realtime message hooks mint and end a visit only when they use a visit capability', async () => {
	const app = await setupServedPackageApp({
		appSource: `
			import { kody } from 'kody:runtime'
			export default { fetch: () => new Response(null) }
			export async function handleRealtimeEvent(payload) {
				if ('__kodyMintVisit' in payload) throw new Error('Internal visit binding leaked')
				if (payload.message.text === 'fail') throw new Error('hook failed')
				if (payload.message.text === 'inspect') {
					const users = await Promise.all([kody.metaGetCurrentUser(), kody.metaGetCurrentUser()])
					return [{ type: 'broadcast', data: users.map(user => user.user_id) }]
				}
				return [{ type: 'broadcast', data: payload.message.text }]
			}
		`,
	})
	const binding = createBinding({
		userId: app.appOwnerId,
		packageId: app.packageId,
		kodyId: app.savedPackage.kodyId,
		sourceId: app.savedPackage.sourceId,
		baseUrl: 'https://kody.dev',
	})
	const db = env.APP_DB
	await db.batch([
		db.prepare(
			'CREATE TABLE realtime_visit_audit (nonce TEXT, deleted INTEGER)',
		),
		db.prepare(`CREATE TRIGGER realtime_visit_insert AFTER INSERT ON package_app_visits
			BEGIN INSERT INTO realtime_visit_audit VALUES (NEW.nonce, 0); END`),
		db.prepare(`CREATE TRIGGER realtime_visit_delete AFTER DELETE ON package_app_visits
			BEGIN UPDATE realtime_visit_audit SET deleted = 1 WHERE nonce = OLD.nonce; END`),
	])
	const visitAudit = async () =>
		(await db.prepare('SELECT deleted FROM realtime_visit_audit').all()).results
	const runHook = (text: string) =>
		runInDurableObject(getStub(binding), async (instance) => {
			const realtime = instance as unknown as {
				resolveRealtimeHookResult(input: object): Promise<unknown>
			}
			return await realtime.resolveRealtimeHookResult({
				binding: bindingState(binding),
				requiredCommit: null,
				payload: {
					event: 'message',
					facet: 'main',
					visitor: null,
					message: { kind: 'text', text, json: null },
				},
			})
		})
	try {
		await expect(runHook('movement')).resolves.toEqual([
			{ type: 'broadcast', data: 'movement' },
		])
		await expect(runHook('fail')).rejects.toThrow('hook failed')
		expect(await visitAudit()).toEqual([])
		await expect(runHook('inspect')).resolves.toEqual([
			{ type: 'broadcast', data: [app.ownerId, app.ownerId] },
		])
		await expect.poll(visitAudit).toEqual([{ deleted: 1 }])
	} finally {
		await db.batch([
			db.prepare('DROP TRIGGER realtime_visit_insert'),
			db.prepare('DROP TRIGGER realtime_visit_delete'),
			db.prepare('DROP TABLE realtime_visit_audit'),
		])
	}
})

test('realtime visit endings share a batch and drain arrivals during a flush', async () => {
	await runInDurableObject(getStub(createBinding()), async (instance) => {
		const realtime = instance as unknown as {
			env: Env
			scheduleVisitEnd(nonce: string): Promise<void>
		}
		const db = realtime.env.APP_DB
		const nonces = Array.from({ length: 3 }, () => crypto.randomUUID())
		await db.batch(
			nonces.map((nonce) =>
				db
					.prepare(
						'INSERT INTO package_app_visits (nonce, live_until) VALUES (?, ?)',
					)
					.bind(nonce, Date.now() + 60_000),
			),
		)
		const started = Promise.withResolvers<void>()
		const release = Promise.withResolvers<void>()
		const executeBatch = db.batch.bind(db)
		const batch = vi
			.spyOn(db, 'batch')
			.mockImplementationOnce(async (statements) => {
				started.resolve()
				await release.promise
				return await executeBatch(statements)
			})
		try {
			const first = realtime.scheduleVisitEnd(nonces[0]!)
			const second = realtime.scheduleVisitEnd(nonces[1]!)
			await started.promise
			const third = realtime.scheduleVisitEnd(nonces[2]!)
			release.resolve()
			await Promise.all([first, second, third])
			expect(batch.mock.calls.map(([statements]) => statements.length)).toEqual(
				[2, 2],
			)
			const remaining = await db
				.prepare(
					'SELECT COUNT(*) AS count FROM package_app_visits WHERE nonce IN (?, ?, ?)',
				)
				.bind(...nonces)
				.first<number>('count')
			expect(remaining).toBe(0)
		} finally {
			release.resolve()
			batch.mockRestore()
		}
	})
})

test('package realtime session broadcast and disconnect paths tolerate partial delivery and socket close errors', async () => {
	const binding = createBinding()
	const stub = getStub(binding)

	await runInDurableObject(stub, async (instance: PackageRealtimeSession) => {
		const anyInstance = instance as unknown as {
			listSessions: (input?: {
				facet?: string | null
				topic?: string | null
			}) => Array<{ session_id: string }>
			sendToSession: (
				sessionId: string,
				message: string,
			) => Promise<{ delivered: boolean }>
			getSocketBySessionId: (sessionId: string) => {
				send: (data: string) => void
				close: () => void
			}
			stateSnapshot: {
				sessions: Record<
					string,
					{ id: string; topics?: Array<string>; visitSession?: unknown }
				>
			}
			broadcast: (input: {
				facet?: string | null
				topic?: string | null
				data: unknown
			}) => Promise<{ deliveredCount: number; sessionIds: Array<string> }>
			applyHookActions: (
				sessionId: string,
				actions: Array<{ type: 'close'; code?: number; reason?: string }>,
			) => Promise<void>
			initializeBinding: (bindingState: unknown) => Promise<void>
			fetch: (request: Request) => Promise<Response>
		}

		const expectPartialBroadcast = () =>
			expect(
				anyInstance.broadcast({ data: { type: 'broadcast' } }),
			).resolves.toEqual({ deliveredCount: 1, sessionIds: ['session-1'] })
		anyInstance.listSessions = () => [
			{ session_id: 'session-1' },
			{ session_id: 'session-2' },
		]
		const realSendToSession = anyInstance.sendToSession.bind(anyInstance)
		anyInstance.sendToSession = async (sessionId) => ({
			delivered: sessionId === 'session-1',
		})

		await expectPartialBroadcast()
		anyInstance.sendToSession = realSendToSession

		anyInstance.stateSnapshot = {
			sessions: {
				'session-1': { id: 'session-1', ...memberConnect },
				'session-2': { id: 'session-2', ...memberConnect },
			},
		}
		anyInstance.getSocketBySessionId = (sessionId) => ({
			send: () => {
				if (sessionId === 'session-2') {
					throw new Error('socket closing')
				}
			},
			close: () => {
				throw new Error('socket already closing')
			},
		})

		await expectPartialBroadcast()

		anyInstance.stateSnapshot = {
			sessions: {
				'session-1': { id: 'session-1', topics: [], ...memberConnect },
			},
		}

		await expect(
			anyInstance.applyHookActions('session-1', [{ type: 'close' }]),
		).resolves.toBeUndefined()

		anyInstance.initializeBinding = async () => undefined

		const response = await postSession(anyInstance, 'disconnect', {
			binding: bindingState(binding),
			sessionId: 'session-1',
		})

		expect(response.status).toBe(200)
		await expect(response.json()).resolves.toEqual({ ok: true })
	})
})

test('realtime closes a slow socket and clears queued state at the hard limit', async () => {
	const binding = createBinding({ packageId: crypto.randomUUID() })
	await runInDurableObject(getStub(binding), async (instance) => {
		const { realtime, socket, sent, closed } =
			installBackpressureSocket(instance)
		await expect(
			realtime.sendToSession('receiver', 'queued', 'pose'),
		).resolves.toEqual({
			delivered: false,
			reason: 'coalesced',
		})
		socket.bufferedAmount =
			realtimeBackpressureLimits.maxOutboundBufferedBytes + 1
		await expect(
			realtime.sendToSession('receiver', 'reliable'),
		).resolves.toEqual({
			delivered: false,
			reason: 'slow_consumer',
		})
		expect(closed).toEqual([[1008, 'slow-consumer']])
		expect(sent).toEqual([])
		expect(realtime.pendingRealtimeMessages.size).toBe(0)
	})
})

test('realtime coalesces opt-in messages and sends reliable messages in order', async () => {
	const binding = createBinding({ packageId: crypto.randomUUID() })
	await runInDurableObject(getStub(binding), async (instance) => {
		const { realtime, socket, sent } = installBackpressureSocket(instance)
		await realtime.sendToSession('receiver', 'old pose', 'pose')
		await realtime.sendToSession('receiver', 'reliable 1')
		await realtime.sendToSession('receiver', 'another key', 'cursor')
		await realtime.sendToSession('receiver', 'new pose', 'pose')
		await realtime.sendToSession('receiver', 'reliable 2')
		expect(sent).toEqual(['reliable 1', 'reliable 2'])
		socket.bufferedAmount = 0
		await expect
			.poll(() => sent)
			.toEqual(['reliable 1', 'reliable 2', 'another key', 'new pose'])
		await expect.poll(() => realtime.pendingRealtimeMessages.size).toBe(0)
	})
})

test.each(['revoked', 'expired'] as const)(
	'realtime discards queued state if the receiver is %s before flush',
	async (refusal) => {
		const binding = createBinding({ packageId: crypto.randomUUID() })
		await runInDurableObject(getStub(binding), async (instance) => {
			const { realtime, socket, sent, closed, session } =
				installBackpressureSocket(instance)
			await realtime.sendToSession('receiver', 'queued', 'pose')
			let checked = false
			realtime.closeRevokedMembers = async (ids) => {
				checked = true
				return new Set(refusal === 'revoked' ? ids : [])
			}
			if (refusal === 'expired') session.visitSession.expiresAt = Date.now() - 1
			socket.bufferedAmount = 0
			await expect.poll(() => realtime.pendingRealtimeMessages.size).toBe(0)
			expect(sent).toEqual([])
			expect(checked).toBe(refusal === 'revoked')
			if (refusal === 'expired')
				expect(closed).toEqual([[1008, 'session-expired']])
		})
	},
)

function installBackpressureSocket(instance: PackageRealtimeSession) {
	const sent: Array<string> = []
	const closed: Array<[number, string]> = []
	const socket = {
		bufferedAmount: realtimeBackpressureLimits.coalesceHighWaterBytes + 1,
		readyState: Number(WebSocket.OPEN),
		send: (data: string) => sent.push(data),
		close(code: number, reason: string) {
			this.readyState = WebSocket.CLOSED
			closed.push([code, reason])
		},
	}
	const session = {
		id: 'receiver',
		visitSession: { ...memberConnect.visitSession },
	}
	const realtime = instance as unknown as {
		sendToSession: (id: string, data: string, key?: string) => Promise<unknown>
		pendingRealtimeMessages: Map<string, unknown>
		getSocketBySessionId: (id: string) => typeof socket | null
		stateSnapshot: { sessions: Record<string, typeof session> }
		closeRevokedMembers: (ids: ReadonlyArray<string>) => Promise<Set<string>>
	}
	realtime.getSocketBySessionId = (id) => (id === session.id ? socket : null)
	realtime.stateSnapshot.sessions[session.id] = session
	return { realtime, session, socket, sent, closed }
}

test('package realtime session closes open sockets without running hooks once the owner is suspended', async () => {
	await ensureUsersTestSchema({
		db: env.APP_DB,
		columns: ['email_verified_at'],
	})
	const email = `realtime-suspended-${crypto.randomUUID()}@example.com`
	const userId = testStableUserIdFromEmail(email)
	await seedAccount({
		db: env.APP_DB,
		email,
		username: `rtsusp-${crypto.randomUUID().slice(0, 8)}`,
		stableUserId: userId,
	})
	await env.APP_DB.prepare(
		`UPDATE users SET suspended_at = ? WHERE stable_user_id = ?`,
	)
		.bind(new Date().toISOString(), userId)
		.run()
	const binding = createBinding({ userId })
	let hookWorkerRequested = false
	const closes: Array<[number, string]> = []
	type SuspendedInstance = {
		stateSnapshot: {
			binding: unknown
			sessions: Record<string, unknown>
		}
		loadSessionId: (ws: WebSocket) => string | null
		getPackageAppWorker: () => Promise<never>
		closeRevokedMembers: () => Promise<Set<string>>
		closeAllSockets: (code: number, reason: string) => void
		handleWebSocketMessage: (ws: WebSocket, message: string) => Promise<void>
		fetch: (request: Request) => Promise<Response>
	}

	await runInDurableObject(
		getStub(binding),
		async (instance: PackageRealtimeSession) => {
			const anyInstance = instance as unknown as SuspendedInstance
			anyInstance.stateSnapshot = {
				binding: bindingState(binding),
				sessions: {
					'session-1': {
						id: 'session-1',
						facet: 'main',
						connectedAt: '2026-09-23T00:00:00.000Z',
						lastSeenAt: '2026-09-23T00:00:00.000Z',
						topics: [],
						...memberConnect,
					},
				},
			}
			anyInstance.loadSessionId = () => 'session-1'
			// The fixture member has no membership row: keep it past the member
			// recheck so the frame reaches the owner suspension check.
			anyInstance.closeRevokedMembers = async () => new Set()
			anyInstance.getPackageAppWorker = async () => {
				hookWorkerRequested = true
				throw new Error('Suspended accounts must not reach package hooks.')
			}
			anyInstance.closeAllSockets = (code, reason) => {
				closes.push([code, reason])
			}

			await expect(
				anyInstance.handleWebSocketMessage({} as WebSocket, 'hello'),
			).resolves.toBeUndefined()
			expect(hookWorkerRequested).toBe(false)
			expect(closes).toEqual([[1008, 'account-suspended']])

			const post = (path: string, body: Record<string, unknown>) =>
				postSession(anyInstance, path, {
					binding: anyInstance.stateSnapshot.binding,
					...body,
				})
			const emitted = await post('emit', {
				sessionId: 'session-1',
				data: { type: 'hello' },
			})
			await expect(emitted.json()).resolves.toEqual({
				delivered: false,
				reason: 'account_suspended',
			})
			const broadcast = await post('broadcast', { data: { type: 'hello' } })
			await expect(broadcast.json()).resolves.toEqual({
				deliveredCount: 0,
				sessionIds: [],
			})
		},
	)

	const connect = await packageRealtimeSessionRpc(binding).connect(
		new Request('https://example.com/packages/example/ws', {
			headers: { Upgrade: 'websocket' },
		}),
		'main',
		memberConnect,
	)
	expect(connect.status).toBe(403)
	await expect(connect.json()).resolves.toMatchObject({
		ok: false,
		error: { code: 'account_suspended' },
	})
	expect(hookWorkerRequested).toBe(false)

	await runInDurableObject(
		getStub(binding),
		async (instance: PackageRealtimeSession) => {
			const anyInstance = instance as unknown as SuspendedInstance
			expect(Object.keys(anyInstance.stateSnapshot.sessions)).toEqual([
				'session-1',
			])
		},
	)
	expect(closes).toEqual(
		Array.from({ length: 4 }, () => [1008, 'account-suspended']),
	)
})

test('package realtime builds a team-org app as its runs-as person and refuses when there is nobody to run as', async () => {
	await ensureUsersTestSchema({
		db: env.APP_DB,
		columns: ['email_verified_at'],
	})
	const email = `realtime-team-${crypto.randomUUID()}@example.com`
	const personId = testStableUserIdFromEmail(email)
	await seedAccount({
		db: env.APP_DB,
		email,
		username: `rtteam-${crypto.randomUUID().slice(0, 8)}`,
		stableUserId: personId,
	})
	const teamOrgId = `org-${crypto.randomUUID()}`
	const now = new Date().toISOString()
	await env.APP_DB.batch([
		env.APP_DB.prepare(
			`INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, ?, ?, ?)`,
		).bind(teamOrgId, `team-${crypto.randomUUID().slice(0, 8)}`, now, now),
		env.APP_DB.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)`,
		).bind(teamOrgId, personId, now),
	])
	const bindingFor = (userId: string) => {
		const { env: _env, ...binding } = createBinding({ userId })
		return binding
	}

	await ensureSecretBucketsTestSchema(env.APP_DB)
	const build = (userId: string) =>
		resolvePackageAppWorkerBuildInput({ env, binding: bindingFor(userId) })
	const { packageId } = bindingFor(teamOrgId)
	const scope = { orgId: ownerIdFromStored(teamOrgId), packageId }

	// No publisher and no chosen person: a team org has nobody to run as.
	await expect(build(teamOrgId)).rejects.toThrow(
		packageAppRunsAsUnavailableMessages['not-set'],
	)

	// With a publisher in the org and its app profile, the build gets past the
	// runs-as check and stops later, at the app lookup.
	await seedPackageAppPublisherProfile({
		db: env.APP_DB,
		orgId: teamOrgId,
		packageId,
		publisherId: personId,
	})
	forgetPackageAppRunsAs(scope)
	const stopped = await build(teamOrgId).catch((error: unknown) => error)
	expect(stopped).toBeInstanceOf(Error)
	expect(stopped).not.toBeInstanceOf(PackageAppRunsAsUnavailableError)

	// The publisher left the org, so HTTP calls would be refused. So is realtime.
	await env.APP_DB.prepare(
		`DELETE FROM org_memberships WHERE org_id = ? AND user_id = ?`,
	)
		.bind(teamOrgId, personId)
		.run()
	forgetPackageAppRunsAs(scope)
	await expect(build(teamOrgId)).rejects.toBeInstanceOf(
		PackageAppRunsAsUnavailableError,
	)
})

test('realtime session completes client-initiated and worker-initiated WebSocket close handshakes cleanly on default and named facets', async () => {
	const binding = createBinding({
		userId: memberConnect.visitSession.stableUserId,
		packageId: `package-${crypto.randomUUID()}`,
	})
	const disconnectEvents: Array<{
		facet: string
		close?: { code: number; reason: string; wasClean: boolean }
	}> = []

	await runInDurableObject(
		getStub(binding),
		async (instance: PackageRealtimeSession) => {
			const anyInstance = instance as unknown as {
				resolveRealtimeHookResult: (input: {
					payload: {
						event: string
						facet: string
						message?: { json?: Record<string, unknown> | null }
						close?: { code: number; reason: string; wasClean: boolean }
					}
				}) => Promise<Array<unknown>>
				closeRevokedMembers: () => Promise<Set<string>>
				recordSessionUsage: () => void
			}
			anyInstance.closeRevokedMembers = async () => new Set()
			anyInstance.resolveRealtimeHookResult = async ({ payload }) => {
				if (payload.event === 'connect') {
					return [{ type: 'send', data: { ready: true, facet: payload.facet } }]
				}
				if (payload.event === 'message') {
					const parsed = payload.message?.json ?? null
					if (parsed?.closeByWorker === true) {
						return [{ type: 'close', code: 1000, reason: 'worker-done' }]
					}
					return [
						{ type: 'send', data: { echo: parsed, facet: payload.facet } },
					]
				}
				if (payload.event === 'disconnect') {
					disconnectEvents.push({
						facet: payload.facet,
						close: payload.close,
					})
				}
				return []
			}
			anyInstance.recordSessionUsage = () => undefined
		},
	)

	const openAndCollect = async (facet: string) => {
		const path = facet === 'main' ? '/ws' : `/ws/${facet}`
		const response = await packageRealtimeSessionRpc(binding).connect(
			new Request(`https://kentcdodds.kody.run${path}`, {
				headers: { Upgrade: 'websocket' },
			}),
			facet,
			memberConnect,
		)
		expect(response.status).toBe(101)
		const socket = response.webSocket
		expect(socket).toBeTruthy()
		const messages: Array<unknown> = []
		let onMessageResolve: (() => void) | null = null
		socket!.addEventListener('message', (event) => {
			messages.push(JSON.parse(String(event.data)))
			onMessageResolve?.()
			onMessageResolve = null
		})
		const closePromise = new Promise<{
			code: number
			reason: string
			wasClean: boolean
		}>((resolve) => {
			socket!.addEventListener('close', (event) => {
				resolve({
					code: event.code,
					reason: event.reason,
					wasClean: event.wasClean,
				})
			})
		})
		socket!.accept()
		const nextMessage = async (label: string) => {
			if (messages.length === 0) {
				await Promise.race([
					new Promise<void>((resolve) => {
						onMessageResolve = resolve
					}),
					new Promise<never>((_, reject) =>
						setTimeout(
							() => reject(new Error(`timed out waiting for ${label}`)),
							5000,
						),
					),
				])
			}
			return messages.shift()
		}
		return { socket: socket!, nextMessage, closePromise }
	}

	for (const facet of ['main', 'watch-sample']) {
		// Client-initiated close with explicit code and reason.
		const client = await openAndCollect(facet)
		expect(await client.nextMessage(`ready (${facet})`)).toEqual({
			ready: true,
			facet,
		})
		client.socket.send(JSON.stringify({ ping: facet }))
		expect(await client.nextMessage(`echo (${facet})`)).toEqual({
			echo: { ping: facet },
			facet,
		})
		client.socket.close(1000, 'done')
		const clientClose = await Promise.race([
			client.closePromise,
			new Promise<never>((_, reject) =>
				setTimeout(() => reject(new Error('client close timed out')), 2000),
			),
		])
		expect(clientClose).toEqual({
			code: 1000,
			reason: 'done',
			wasClean: true,
		})

		// Client-initiated close with no code (1005 on server -> empty close frame).
		const emptyClose = await openAndCollect(facet)
		expect(await emptyClose.nextMessage(`empty ready (${facet})`)).toEqual({
			ready: true,
			facet,
		})
		emptyClose.socket.close()
		const emptyResult = await Promise.race([
			emptyClose.closePromise,
			new Promise<never>((_, reject) =>
				setTimeout(() => reject(new Error('empty close timed out')), 2000),
			),
		])
		expect(emptyResult.wasClean).toBe(true)

		// Worker-initiated close with code 1000.
		const worker = await openAndCollect(facet)
		expect(await worker.nextMessage(`worker ready (${facet})`)).toEqual({
			ready: true,
			facet,
		})
		worker.socket.send(JSON.stringify({ closeByWorker: true }))
		const workerClose = await Promise.race([
			worker.closePromise,
			new Promise<never>((_, reject) =>
				setTimeout(() => reject(new Error('worker close timed out')), 2000),
			),
		])
		expect(workerClose).toEqual({
			code: 1000,
			reason: 'worker-done',
			wasClean: true,
		})
	}

	await expect
		.poll(() =>
			disconnectEvents.filter(
				(entry) =>
					entry.close?.code === 1000 &&
					entry.close?.reason === 'done' &&
					entry.close?.wasClean === true,
			),
		)
		.toHaveLength(2)
})
