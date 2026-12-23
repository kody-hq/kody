import { roomActorId } from './actor-id.ts'
import { DatabaseSync } from 'node:sqlite'
import { http, HttpResponse } from 'msw'
import { expect, test, vi } from 'vitest'
import { createSubscriptionDiscoverySourceMocks } from '#worker/test-support/package-subscription-source-mocks.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { getCapabilityRegistryForContext } from '#mcp/capabilities/registry.ts'
import { listMcpEventSources } from '#mcp/events/list-events.ts'
import { subscribeMcpEvent } from '#mcp/events/subscribe.ts'
import {
	chatNoticeTypes,
	chatTranscriptType,
	type ChatNoticeType,
} from '#universal/chat-protocol.ts'
import {
	insertEnablement,
	type NewEnablement,
} from '#worker/enablements/repo.ts'
import { handlePackageEventsDispatchQueue } from '#worker/package-events/dispatch-queue.ts'
import type * as moduleInvocation from '#worker/package-invocations/idempotent-module-invocation.ts'
import * as moduleExecution from '#worker/package-invocations/module-execution.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { consoleError } from '#worker/test-support/console-spies.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMswNodeServer } from '#worker/test-support/msw-node-server.ts'
import { createDatabase } from '#worker/test-support/package-invocations.ts'
import {
	dispatchChatNotice,
	parseChatNoticeQueueMessage,
} from './notifications.ts'

const mocks = vi.hoisted(() => ({
	invoke: vi.fn<typeof moduleInvocation.invokeSavedPackageModule>(async () => ({
		status: 200,
		body: { ok: true },
	})),
	claim: vi.fn(async () => ({ claimed: true, inFlight: 1 })),
	release: vi.fn(async () => {}),
}))

// Exercise discovery, the queue, live grants and the real enablement gate up
// to the package invocation ledger. Only the artifacts and run log are fake.
vi.mock('#worker/package-invocations/idempotent-module-invocation.ts', () => ({
	invokeSavedPackageModule: mocks.invoke,
}))
vi.mock(import('#worker/run-records/service.ts'), async (original) => ({
	...(await original()),
	claimPackageEventSlot: mocks.claim,
	releasePackageEventSlot: mocks.release,
}))
vi.mock('#worker/package-registry/source.ts', () =>
	createSubscriptionDiscoverySourceMocks(
		vi.fn(async ({ sourceId }: { sourceId: string }) => ({
			manifest: parseAuthoredPackageJson({
				content: JSON.stringify({
					name: `@acme/${sourceId}`,
					exports: { '.': './index.ts' },
					kody: {
						id: sourceId,
						description: 'Room updates',
						subscriptions: Object.fromEntries(
							chatNoticeTypes.map((type) => [
								`chat.${type}`,
								{
									handler: './notify.ts',
									...(sourceId === 'filtered'
										? {
												filters: {
													room_id: otherRoomId,
													...(type === 'transcript' && { has_callout: true }),
													...(type === 'media'
														? { part_index: 0 }
														: type === 'thread'
															? { thread_id: 12 }
															: type === 'stream'
																? {
																		media_type: 'application/x-ndjson',
																		final: true,
																	}
																: {}),
												},
											}
										: {}),
								},
							]),
						),
					},
				}),
			}),
		})),
	),
)

const orgId = ownerIdFromStored('internal-org')
const roomId = crypto.randomUUID()
const otherRoomId = crypto.randomUUID()
const dm = crypto.randomUUID()
const actorId = 'public-participant'
const subscriberPermissions = ['chat:read', 'chat:events'] as const
const notice = {
	orgId,
	roomId,
	sequence: 12,
	type: 'message',
	actorId,
} as const

function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const stopped = new Set<string>()
	const checkRoom = vi.fn(
		async (
			_scope: unknown,
			ids: Array<string>,
			_cursor: number,
			_presence: boolean,
		) => ids.filter((id) => !stopped.has(id)),
	)
	const env = {
		CHAT_ROOM: {
			idFromName: (id: string) => id,
			get: () => ({ noticeRecipients: checkRoom }),
		},
		APP_DB: createD1FromSqlite(sqlite),
		APP_BASE_URL: 'https://kody.example',
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	} as unknown as Env
	const now = new Date().toISOString()
	sqlite
		.prepare(
			'INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, ?, ?, ?)',
		)
		.run(orgId, 'acme', now, now)
	for (const person of ['owner', 'alice', 'bob', 'casey']) {
		sqlite
			.prepare(
				'INSERT INTO users (username, email, stable_user_id, password_hash) VALUES (?, ?, ?, ?)',
			)
			.run(person, `${person}@example.com`, person, 'x')
		sqlite
			.prepare(
				'INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
			)
			.run(orgId, person, person === 'owner' ? 'owner' : 'member', now)
	}
	sqlite.exec('UPDATE users SET experiments_opt_in=1')
	for (const id of [roomId, otherRoomId, dm]) {
		sqlite
			.prepare(`INSERT INTO chat_rooms (org_id, id, name, kind, created_by, direct_user_id, created_at)
			VALUES (?, ?, 'Private room name', ?, 'alice', ?, ?)`)
			.run(
				orgId,
				id,
				id === dm ? 'direct' : 'room',
				id === dm ? 'bob' : null,
				now,
			)
	}
	for (const id of ['listener', 'filtered']) {
		sqlite
			.prepare(`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
			VALUES (?, ?, ?, ?, '', ?)`)
			.run(id, orgId, `@acme/${id}`, id, id)
	}
	function grant(
		person: string,
		id: string,
		permission:
			| 'chat:read'
			| 'chat:events'
			| 'chat:write'
			| 'package:execute'
			| typeof subscriberPermissions,
		subject = 'user',
	) {
		const grantId = crypto.randomUUID()
		const permissions =
			typeof permission === 'string' ? [permission] : permission
		const resource = permissions[0]!.split(':')[0]!
		sqlite
			.prepare(`INSERT INTO ${resource === 'chat' ? 'chat_grants' : 'grants'} (id, org_id, resource_type, resource_id, subject_type, subject_id, created_by_user_id, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, 'owner', ?, ?)`)
			.run(grantId, orgId, resource, id, subject, person, now, now)
		for (const value of permissions)
			sqlite
				.prepare(
					'INSERT INTO grant_permissions (grant_id, permission) VALUES (?, ?)',
				)
				.run(grantId, value)
		sqlite
			.prepare('UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?')
			.run(orgId)
		return grantId
	}
	function enable(
		person: string,
		type: ChatNoticeType,
		options?: Partial<NewEnablement>,
	) {
		return insertEnablement({
			db: env.APP_DB,
			enablement: {
				orgId,
				packageId: 'listener',
				triggerKind: 'subscription',
				triggerName: `chat.${type}`,
				instanceId: 'listener',
				enablerUserId: person,
				origin: 'enabled',
				...options,
			},
		})
	}
	for (const person of ['alice', 'bob', 'casey'])
		grant(person, 'listener', 'package:execute')
	sqlite
		.prepare(`INSERT INTO feature_flag_org_overrides (flag_key, org_id, enabled)
			VALUES ('mcp-events-extension', ?, 1)`)
		.run(orgId)
	return {
		sqlite,
		env,
		grant,
		enable,
		stopped,
		checkRoom,
		[Symbol.dispose]: () => sqlite.close(),
	}
}

function recipients() {
	return mocks.invoke.mock.calls
		.map(([{ actor }]) =>
			actor.request.kind === 'platform-event'
				? actor.request.enablement?.enabler.userId
				: null,
		)
		.sort()
}

test('a team subscription can look up the received cursor with chatRead in its runtime registry', async () => {
	using harness = setup()
	const { env, grant, enable, sqlite } = harness
	sqlite.exec(
		"UPDATE users SET experiments_opt_in=0 WHERE stable_user_id <> 'alice'",
	)
	grant('alice', roomId, subscriberPermissions)
	await enable('alice', 'message')
	await dispatchChatNotice({ env, ...notice })
	expect(recipients()).toEqual(['alice'])
	const { actor } = mocks.invoke.mock.calls[0]![0]
	const callerContext = createMcpCallerContext({
		baseUrl: 'https://kody.example',
		executionOrigin: 'background',
		source: actor.request,
		user: {
			userId: personIdFromStored(actor.orgId as string),
			username: 'acme',
			email: '',
			displayName: 'Acme',
			roles: ['user'],
		},
		orgBinding: { org: { id: orgId, slug: 'acme' }, role: 'owner' },
	})
	expect(callerContext.request?.actor?.userId).toBe('alice')
	const { capabilityMap } = await getCapabilityRegistryForContext({
		env,
		callerContext,
	})
	expect(capabilityMap.chatRead?.name).toBe('chatRead')
})

test('only an on enablement with read and events on this room gets the untrusted cursor, even for a scoped owner', async () => {
	using harness = setup()
	const { env, grant, enable, sqlite } = harness
	const grantId = grant('alice', roomId, subscriberPermissions)
	grant('bob', roomId, 'chat:write')
	grant('casey', otherRoomId, subscriberPermissions)
	const event = {
		env,
		...notice,
		text: 'body',
		files: ['file'],
		question: 'do this',
	}
	await dispatchChatNotice(event)
	expect(mocks.invoke).not.toHaveBeenCalled()
	await enable('owner', 'message', { enablerScopes: ['package:execute'] })
	const alice = await enable('alice', 'message')
	await enable('bob', 'message')
	await enable('casey', 'message')
	await dispatchChatNotice(event)
	expect(recipients()).toEqual(['alice'])
	const call = mocks.invoke.mock.calls[0]![0]
	expect(call.params).toEqual({
		event: 'chat.message',
		room_id: roomId,
		participant_id: actorId,
		sequence: 12,
		trust: 'untrusted',
		instructions: expect.stringMatching(/chatRead.*explicit user opt-in/),
	})
	expect(call).toMatchObject({
		source: 'chat',
		disallowOfflineQueue: true,
		actor: { sourceId: 'internal:chat', resourceEventDepth: 1 },
		moduleSelector: { kind: 'subscription', topic: 'chat.message' },
		idempotencyKey: expect.stringContaining(`:listener:enablement:${alice.id}`),
	})
	sqlite
		.prepare('UPDATE chat_grants SET deleted_at = ? WHERE id = ?')
		.run(new Date().toISOString(), grantId)
	sqlite
		.prepare('UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?')
		.run(orgId)
	await dispatchChatNotice({ ...event, sequence: 13 })
	expect(recipients()).toEqual(['alice'])
})

test.each(['chat:read', 'chat:events', 'room'])(
	'a preceding handler can invalidate the next reader’s %s without editing the enablement',
	async (change) => {
		using harness = setup()
		const { env, grant, enable, sqlite } = harness
		for (const person of ['alice', 'bob']) {
			grant(person, roomId, subscriberPermissions)
			await enable(person, 'reaction')
		}
		mocks.invoke.mockImplementationOnce(async () => {
			const now = new Date().toISOString()
			if (change !== 'room') {
				sqlite
					.prepare('DELETE FROM grant_permissions WHERE permission = ?')
					.run(change)
				sqlite
					.prepare(
						'UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?',
					)
					.run(orgId)
			} else {
				sqlite
					.prepare('UPDATE chat_rooms SET deleted_at = ? WHERE id = ?')
					.run(now, roomId)
			}
			return { status: 200, body: { ok: true } }
		})
		const send = vi.fn<(body: unknown) => Promise<void>>(async () => {})
		Object.assign(env, { PACKAGE_EVENTS_DISPATCH_QUEUE: { send } })
		await dispatchChatNotice({ env, ...notice, type: 'reaction' })
		const queued = queuedNotice(env, send.mock.calls[0]![0])
		await queued.deliver()
		expect(queued.message.ack).toHaveBeenCalledOnce()
		expect(mocks.invoke).toHaveBeenCalledOnce()
		expect(harness.checkRoom).toHaveBeenCalledOnce()
	},
)

test('media subscriptions can wake on the first part and expose only replay coordinates', async () => {
	using harness = setup()
	const { env, enable } = harness
	await enable('owner', 'media', {
		packageId: 'filtered',
		instanceId: 'filtered',
	})
	const stream_id = crypto.randomUUID()
	for (const part_index of [0, 1, 2]) {
		const media = {
			stream_id,
			part_index,
			final: part_index === 2,
			interrupted: false,
			content: 'private',
			file_name: 'file',
		}
		await dispatchChatNotice({
			env,
			...notice,
			roomId: otherRoomId,
			sequence: 12 + part_index,
			type: 'media',
			media,
		})
	}
	expect(mocks.invoke.mock.calls.map(([input]) => input.params)).toEqual([
		expect.objectContaining({ part_index: 0 }),
	])
	expect(mocks.invoke.mock.calls[0]![0].params).toEqual({
		event: 'chat.media',
		room_id: otherRoomId,
		participant_id: actorId,
		sequence: 12,
		stream_id,
		part_index: 0,
		final: false,
		interrupted: false,
		trust: 'untrusted',
		instructions: expect.stringMatching(/chatStreamRead.*chatDownload/),
	})
})

test('read and events allow stream and thread cursors without revealing stream content', async () => {
	using harness = setup()
	using hooks = webhooks()
	const { env, enable, grant } = harness
	grant('alice', otherRoomId, subscriberPermissions)
	grant('alice', 'filtered', 'package:execute')
	for (const type of ['stream', 'thread'] as const)
		await enable('alice', type, {
			packageId: 'filtered',
			instanceId: 'filtered',
		})
	const stream_id = crypto.randomUUID()
	const media = {
		stream_id,
		part_index: 1,
		media_type: 'application/x-ndjson',
		final: true,
		interrupted: false,
		title: 'Secret meeting',
		content: 'private',
	}
	const update = { env, ...notice, roomId: otherRoomId, threadId: 12 }
	await dispatchChatNotice({
		...update,
		type: 'stream',
		media: { ...media, final: false },
	})
	await dispatchChatNotice({
		...update,
		type: 'stream',
		media: { ...media, media_type: 'video/mp4' },
	})
	await dispatchChatNotice({ ...update, type: 'thread', threadId: 11 })
	expect(mocks.invoke).not.toHaveBeenCalled()
	await subscribeMcpEvent(
		webhookPrincipal(env, 'alice'),
		webhook('stream', 'stream', { room_id: otherRoomId }),
	)
	await dispatchChatNotice({ ...update, type: 'stream', media })
	await dispatchChatNotice({ ...update, type: 'thread', sequence: 15 })
	const notices = mocks.invoke.mock.calls.map(([input]) => input.params)
	expect(notices).toMatchObject([
		{
			event: 'chat.stream',
			media_type: media.media_type,
			stream_id,
			thread_id: 12,
			final: true,
		},
		{ event: 'chat.thread', thread_id: 12, sequence: 15 },
	])
	expect(hooks.requests.map(({ body }) => body['data'])).toEqual([notices[0]])
	expect(JSON.stringify(notices)).not.toMatch(/Secret meeting|private/)
})

test('DM notices require the queued and stored parties and exact room access, even for owners', async () => {
	using harness = setup()
	const { env, grant, enable } = harness
	for (const person of ['owner', 'alice', 'bob', 'casey'])
		await enable(person, 'message')
	grant('alice', dm, subscriberPermissions)
	grant('casey', dm, subscriberPermissions)
	const event = { ...notice, env, roomId: dm }
	await dispatchChatNotice(event)
	await dispatchChatNotice({ ...event, directUserIds: ['owner', 'casey'] })
	expect(mocks.invoke).not.toHaveBeenCalled()
	await dispatchChatNotice({ ...event, directUserIds: ['alice', 'bob'] })
	expect(recipients()).toEqual(['alice'])
	grant('bob', dm, subscriberPermissions)
	await dispatchChatNotice({
		...event,
		sequence: 13,
		directUserIds: ['alice', 'bob'],
	})
	expect(recipients()).toEqual(['alice', 'alice', 'bob'])
})

test('mentions narrow both room and DM recipients and never change ordinary message delivery', async () => {
	using harness = setup()
	const { env, grant, enable } = harness
	for (const person of ['owner', 'alice', 'bob', 'casey']) {
		await enable(person, 'mention')
		await enable(person, 'message')
	}
	for (const person of ['alice', 'bob']) {
		grant(person, roomId, subscriberPermissions)
		grant(person, dm, subscriberPermissions)
	}
	const mention = { env, ...notice, type: 'mention' as const }
	await dispatchChatNotice(mention)
	await dispatchChatNotice({ ...mention, recipientUserIds: [] })
	expect(mocks.invoke).not.toHaveBeenCalled()
	await dispatchChatNotice({ ...mention, recipientUserIds: ['bob', 'casey'] })
	expect(recipients()).toEqual(['bob'])
	await dispatchChatNotice({
		...mention,
		roomId: dm,
		directUserIds: ['alice', 'bob'],
		recipientUserIds: ['alice', 'owner'],
	})
	expect(recipients()).toEqual(['alice', 'bob'])
	for (const [call] of mocks.invoke.mock.calls) {
		expect(call.params).toEqual({
			event: 'chat.mention',
			room_id: expect.any(String),
			participant_id: actorId,
			sequence: 12,
			trust: 'untrusted',
			instructions: expect.any(String),
		})
	}
	mocks.invoke.mockClear()
	await dispatchChatNotice({ env, ...notice })
	expect(recipients()).toEqual(['alice', 'bob', 'owner'])
})

test('the invocation key distinguishes topics at the same cursor and simultaneous presence, with loop and room filters', async () => {
	using harness = setup()
	const { env, enable } = harness
	for (const type of ['message', 'reply', 'attachment', 'presence'] as const) {
		await enable('owner', type)
		await enable('owner', type, {
			packageId: 'filtered',
			instanceId: 'filtered',
		})
	}
	await dispatchChatNotice({ env, ...notice, packageId: 'listener' })
	await dispatchChatNotice({
		env,
		...notice,
		packageId: 'another',
		resourceEventDepth: 3,
	})
	expect(mocks.invoke).not.toHaveBeenCalled()
	const event = { env, ...notice, packageId: 'another', resourceEventDepth: 2 }
	await dispatchChatNotice(event)
	await dispatchChatNotice(event)
	await dispatchChatNotice({ ...event, type: 'reply' })
	await dispatchChatNotice({ ...event, type: 'attachment' })
	const presence = { ...event, sequence: Date.now(), type: 'presence' as const }
	await dispatchChatNotice(presence)
	await dispatchChatNotice({ ...presence, actorId: 'another-participant' })
	const keys = mocks.invoke.mock.calls.map(([call]) => call.idempotencyKey)
	expect(keys).toHaveLength(6)
	expect(keys[0]).toBe(keys[1])
	expect(new Set(keys).size).toBe(5)
	expect(mocks.invoke.mock.calls[0]![0].actor.resourceEventDepth).toBe(3)
	expect(mocks.invoke.mock.calls.at(-1)![0].params?.['instructions']).toMatch(
		/timestamp/,
	)
	await dispatchChatNotice({
		...event,
		roomId: otherRoomId,
		packageId: 'listener',
	})
	expect(mocks.invoke.mock.calls.at(-1)![0].savedPackage.id).toBe('filtered')
})

test('a tombstone emits only chat.deleted, and absent rooms never deliver', async () => {
	using harness = setup()
	const { env, enable, sqlite } = harness
	await enable('owner', 'deleted')
	await enable('owner', 'message')
	const event = { env, ...notice, type: 'deleted' as const }
	await dispatchChatNotice(event)
	await dispatchChatNotice({ env, ...notice, roomId: crypto.randomUUID() })
	sqlite
		.prepare('UPDATE chat_rooms SET deleted_at = ? WHERE org_id = ? AND id = ?')
		.run(new Date().toISOString(), orgId, roomId)
	await dispatchChatNotice({ env, ...notice })
	await dispatchChatNotice(event)
	expect(mocks.invoke).toHaveBeenCalledOnce()
	expect(mocks.invoke.mock.calls[0]![0].params).toMatchObject({
		event: 'chat.deleted',
	})
})

function queuedNotice(env: Env, body: unknown) {
	const message = {
		id: crypto.randomUUID(),
		body,
		timestamp: new Date(),
		attempts: 1,
		ack: vi.fn(),
		retry: vi.fn(),
	}
	const deliver = () =>
		handlePackageEventsDispatchQueue(
			{ messages: [message] } as unknown as MessageBatch<unknown>,
			env,
			{ waitUntil: vi.fn() } as unknown as ExecutionContext,
		)
	return { message, deliver }
}

test('queue handoff retries infrastructure problems, preserves the claim key and acknowledges terminal failures', async () => {
	using harness = setup()
	const { env, enable } = harness
	await enable('owner', 'question')
	const send = vi.fn<(body: unknown) => Promise<void>>(async () => {})
	Object.assign(env, { PACKAGE_EVENTS_DISPATCH_QUEUE: { send } })
	const event = {
		env,
		...notice,
		type: 'question' as const,
		text: 'please approve',
		fileName: 'abc',
	}
	send.mockRejectedValueOnce(new Error('Queue offline'))
	await expect(dispatchChatNotice(event)).rejects.toThrow('Queue offline')
	await dispatchChatNotice(event)
	expect(mocks.invoke).not.toHaveBeenCalled()
	const body = send.mock.calls[1]![0]
	expect(body).toEqual({
		kind: 'chat-notice',
		userId: orgId,
		roomId,
		topic: 'chat.question',
		sequence: 12,
		actorId,
		resourceEventDepth: 1,
		emittedAt: expect.any(String),
	})
	const { message, deliver } = queuedNotice(env, body)
	consoleError.mockImplementation(() => {})
	mocks.invoke.mockResolvedValueOnce({
		status: 503,
		body: { error: { code: 'artifact_preparation_failed' } },
	})
	await deliver()
	expect(message.retry).toHaveBeenCalledExactlyOnceWith({ delaySeconds: 30 })
	expect(message.ack).not.toHaveBeenCalled()
	mocks.invoke.mockResolvedValueOnce({
		status: 500,
		body: { error: { code: 'handler_error' } },
	})
	message.attempts++
	await deliver()
	expect(message.ack).toHaveBeenCalledOnce()
	expect(mocks.invoke.mock.calls[1]![0].idempotencyKey).toBe(
		mocks.invoke.mock.calls[0]![0].idempotencyKey,
	)
	expect(mocks.claim).toHaveBeenCalledWith(
		expect.objectContaining({ userId: orgId, id: message.id }),
	)
	expect(mocks.release).toHaveBeenCalledTimes(2)
	expect(consoleError.mock.calls.map(([text]) => text)).toEqual([
		'package-events-dispatch-queue-processing-failed',
		'package-events-dispatch-subscribers-failed',
	])
})

test('owner deferral and busy continuations keep DM mention limits, recheck access and avoid replaying webhooks', async () => {
	using harness = setup()
	using hooks = webhooks()
	const { sqlite, env, enable, grant } = harness
	const send = vi.fn<(body: unknown) => Promise<void>>(async () => {})
	Object.assign(env, { PACKAGE_EVENTS_DISPATCH_QUEUE: { send } })
	for (const person of ['alice', 'bob', 'owner']) {
		if (person !== 'owner') grant(person, dm, subscriberPermissions)
		await enable(person, 'mention')
		await subscribeMcpEvent(
			webhookPrincipal(env, person),
			webhook(person, 'mention'),
		)
	}
	await dispatchChatNotice({
		env,
		...notice,
		type: 'mention',
		roomId: dm,
		directUserIds: ['alice', 'bob'],
		recipientUserIds: ['alice', 'owner'],
	})
	const initial = send.mock.calls[0]![0]
	const first = queuedNotice(env, initial)
	mocks.claim.mockResolvedValueOnce({ claimed: false, inFlight: 4 })
	await first.deliver()
	expect(first.message.ack).toHaveBeenCalledOnce()
	expect(recipients()).toEqual([])
	expect(hooks.paths()).toEqual([])
	const deferred = send.mock.calls[1]![0]
	expect(deferred).toMatchObject({
		deferrals: 1,
		topic: 'chat.mention',
		directUserIds: ['alice', 'bob'],
		recipientUserIds: ['alice', 'owner'],
	})
	mocks.invoke.mockResolvedValueOnce({
		status: 409,
		body: {
			error: {
				code: 'invocation_in_progress',
				details: { reclaimAtMs: Date.now() + 30_000 },
			},
		},
	})
	const second = queuedNotice(env, deferred)
	await second.deliver()
	expect(second.message.ack).toHaveBeenCalledOnce()
	expect(recipients()).toEqual(['alice'])
	expect(hooks.paths()).toEqual(['alice'])
	const continuation = send.mock.calls[2]![0]
	expect(continuation).toEqual({
		kind: 'package-invocation-continuation',
		hops: 1,
		body: deferred,
	})
	const third = queuedNotice(env, continuation)
	await third.deliver()
	expect(third.message.ack).toHaveBeenCalledOnce()
	expect(recipients()).toEqual(['alice', 'alice'])
	expect(hooks.paths()).toEqual(['alice'])
	expect(mocks.invoke.mock.calls[1]![0].idempotencyKey).toBe(
		mocks.invoke.mock.calls[0]![0].idempotencyKey,
	)
	sqlite
		.prepare(
			"UPDATE chat_grants SET deleted_at = ? WHERE subject_id = 'alice' AND resource_type = 'chat'",
		)
		.run(new Date().toISOString())
	sqlite
		.prepare('UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?')
		.run(orgId)
	await queuedNotice(env, initial).deliver()
	expect(recipients()).toEqual(['alice', 'alice'])
	expect(hooks.paths()).toEqual(['alice'])
})

function webhooks(onDelivery?: () => void, failFirst = false) {
	const requests: Array<{
		path: string
		headers: Headers
		body: Record<string, unknown>
	}> = []
	const verifications: Array<string> = []
	const server = createMswNodeServer([
		http.post('https://hooks.example.com/:path', async ({ request }) => {
			const body = (await request.json()) as Record<string, unknown>
			const path = new URL(request.url).pathname.slice(1)
			if (body['type'] === 'verification') {
				verifications.push(path)
				return HttpResponse.json({ challenge: body['challenge'] })
			}
			requests.push({ path, headers: request.headers, body })
			onDelivery?.()
			return new HttpResponse(null, {
				status: failFirst && requests.length === 1 ? 503 : 204,
			})
		}),
	])
	return {
		requests,
		verifications,
		paths: () => requests.map(({ path }) => path).sort(),
		[Symbol.dispose]: () => server.close(),
	}
}

test('new subscriptions skip events committed before opt-in even when delivery was delayed', async () => {
	using harness = setup()
	const { env, enable } = harness
	using hooks = webhooks()
	await enable('owner', 'message')
	await subscribeMcpEvent(
		webhookPrincipal(env, 'owner'),
		webhook('fresh', 'message'),
	)
	await dispatchChatNotice({
		env,
		...notice,
		emittedAt: '2020-01-01T00:00:00.000Z',
	})
	expect(mocks.invoke).not.toHaveBeenCalled()
	expect(hooks.paths()).toEqual([])
	await dispatchChatNotice({ env, ...notice, sequence: notice.sequence + 1 })
	expect(mocks.invoke).toHaveBeenCalledOnce()
	expect(hooks.paths()).toHaveLength(1)
})

test.each([false, true])(
	'cached verification cannot backdate an approval subscription (personal=%s)',
	async (personal) => {
		using harness = setup()
		const { env, sqlite } = harness
		if (personal) setPersonalWorkspace(sqlite)
		using hooks = webhooks()
		const at = Date.now()
		const owner = webhookPrincipal(env, 'owner', { personal })
		await subscribeMcpEvent(
			owner,
			webhook('shared', 'message'),
			new Date(at - 30_000),
		)
		await subscribeMcpEvent(
			owner,
			webhook('shared', 'approval', { room_id: roomId }),
			new Date(at - 10_000),
		)
		expect(hooks.verifications).toEqual(['shared'])
		await dispatchChatNotice({
			env,
			...notice,
			type: 'approval',
			emittedAt: new Date(at - 20_000).toISOString(),
		})
		expect(hooks.paths()).toEqual([])
		await dispatchChatNotice({ env, ...notice, type: 'approval', sequence: 13 })
		expect(hooks.paths()).toEqual(['shared'])
	},
)

test.each([false, true])(
	'continuous approval opt-in survives callback renewal, while a lapse resets it (personal=%s)',
	async (personal) => {
		using harness = setup()
		const { env, sqlite } = harness
		if (personal) setPersonalWorkspace(sqlite)
		using hooks = webhooks()
		const owner = webhookPrincipal(env, 'owner', { personal })
		const hour = 60 * 60 * 1000
		const start = Date.now() - 25 * hour
		const approval = webhook('shared', 'approval', { room_id: roomId })
		for (const elapsed of [0, 12, 25])
			await subscribeMcpEvent(
				owner,
				{ ...approval, ttlMs: 24 * hour },
				new Date(start + elapsed * hour),
			)
		expect(hooks.verifications).toHaveLength(2)
		const emittedAt = new Date(start + 25 * hour - 2000).toISOString()
		await dispatchChatNotice({ env, ...notice, type: 'approval', emittedAt })
		expect(hooks.paths()).toEqual(['shared'])
		sqlite.exec(
			"UPDATE mcp_event_subscriptions SET refresh_before='2000-01-01T00:00:00.000Z' WHERE event_name='chat.approval'",
		)
		await subscribeMcpEvent(owner, approval)
		await dispatchChatNotice({
			env,
			...notice,
			type: 'approval',
			emittedAt,
			sequence: 13,
		})
		expect(hooks.paths()).toEqual(['shared'])
	},
)

test.each([
	{ personal: false, change: 'stop' },
	{ personal: true, change: 'stop' },
	{ personal: false, change: 'revoke' },
	{ personal: true, change: 'revoke' },
	{ personal: false, change: 'delete' },
	{ personal: true, change: 'unsubscribe' },
	{ personal: false, change: 'none' },
])(
	'webhook retries check current access after $change (personal=$personal)',
	async ({ personal, change }) => {
		using harness = setup()
		const { env, sqlite, stopped } = harness
		if (personal) setPersonalWorkspace(sqlite)
		const profileId = setupProfile(harness)
		const owner = webhookPrincipal(env, 'owner', { personal, profileId })
		const subject = await roomActorId({
			orgId,
			roomId,
			userId: 'owner',
			profileId,
			source: 'mcp-oauth',
			id: 'test-client',
		})
		using hooks = webhooks(() => {
			if (change === 'stop') stopped.add(subject)
			if (change === 'unsubscribe')
				sqlite.exec('DELETE FROM mcp_event_subscriptions')
			if (change === 'delete')
				sqlite.exec("UPDATE chat_rooms SET deleted_at='now'")
			if (change === 'revoke')
				sqlite.exec(
					"DELETE FROM grant_permissions WHERE permission='chat:events'",
				)
		}, true)
		await subscribeMcpEvent(owner, webhook('retry', 'message'))
		await dispatchChatNotice({ env, ...notice })
		expect(hooks.paths()).toEqual(
			change === 'none' ? ['retry', 'retry'] : ['retry'],
		)
		if (change === 'none')
			expect(hooks.requests[1]!.body).toEqual(hooks.requests[0]!.body)
	},
)

test('webhooks stop when a room is deleted between delivery batches', async () => {
	using harness = setup()
	const { env, sqlite } = harness
	using hooks = webhooks(() => {
		sqlite
			.prepare('UPDATE chat_rooms SET deleted_at = ? WHERE id = ?')
			.run(new Date().toISOString(), roomId)
	})
	const owner = webhookPrincipal(env, 'owner')
	for (let index = 0; index < 6; index++)
		await subscribeMcpEvent(owner, webhook('endpoint-' + index, 'message'))
	await dispatchChatNotice({ env, ...notice })
	expect(hooks.paths()).toHaveLength(5)
})

function webhookPrincipal(
	env: Env,
	person: string,
	options?: {
		profileId?: string
		personal?: boolean
		scopes?: ReadonlyArray<'chat:read' | 'chat:events'>
	},
) {
	return {
		env,
		oauthClientId: 'test-client',
		oauthGrantId: 'test-grant',
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://kody.example',
			user: {
				userId: personIdFromStored(person),
				email: person + '@example.com',
				displayName: person,
				...(options?.personal ? { personalOrgId: orgId } : {}),
			},
			profileId: options?.profileId,
			scopes: options?.scopes,
			orgBinding: options?.personal
				? undefined
				: {
						org: { id: orgId, slug: 'acme' },
						role: person === 'owner' ? 'owner' : 'member',
					},
		}),
	}
}

function webhook(
	path: string,
	type: ChatNoticeType,
	args: Record<string, unknown> = {},
) {
	return {
		name: 'chat.' + type,
		arguments: args,
		delivery: {
			mode: 'webhook',
			url: 'https://hooks.example.com/' + path,
			secret: 'whsec_' + Buffer.alloc(32, 3).toString('base64'),
		},
	}
}

test('read and events must coincide on one room for discovery, subscription and delivery', async () => {
	using harness = setup()
	using hooks = webhooks()
	const { env, enable, grant } = harness
	grant('alice', roomId, 'chat:read')
	grant('bob', roomId, 'chat:events')
	grant('casey', roomId, 'chat:read')
	grant('casey', otherRoomId, 'chat:events')
	for (const person of ['alice', 'bob', 'casey']) {
		await enable(person, 'message')
		const principal = webhookPrincipal(env, person)
		expect((await listMcpEventSources(principal)).has('chat.message')).toBe(
			false,
		)
		for (const args of [{}, { room_id: roomId }]) {
			await expect(
				subscribeMcpEvent(principal, webhook(person, 'message', args)),
			).rejects.toMatchObject({ code: -32011 })
		}
	}
	expect(hooks.verifications).toEqual([])
	await dispatchChatNotice({ env, ...notice })
	expect(recipients()).toEqual([])
	expect(harness.checkRoom).not.toHaveBeenCalled()
	grant('alice', otherRoomId, subscriberPermissions)
	const alice = webhookPrincipal(env, 'alice')
	expect((await listMcpEventSources(alice)).has('chat.message')).toBe(true)
	await subscribeMcpEvent(alice, webhook('alice', 'message'))
	await dispatchChatNotice({ env, ...notice, sequence: 13 })
	expect(hooks.paths()).toEqual([])
	expect(recipients()).toEqual([])
	await dispatchChatNotice({ env, ...notice, roomId: otherRoomId })
	expect(hooks.paths()).toEqual(['alice'])
	expect(recipients()).toEqual(['alice'])
})

test.each(['chat:read', 'chat:events'] as const)(
	'an owner credential scoped to just %s cannot receive room events',
	async (scope) => {
		using harness = setup()
		using hooks = webhooks()
		const { env, enable } = harness
		await enable('owner', 'message', {
			enablerScopes: ['package:execute', scope],
		})
		const scoped = webhookPrincipal(env, 'owner', { scopes: [scope] })
		expect((await listMcpEventSources(scoped)).has('chat.message')).toBe(false)
		for (const args of [{}, { room_id: roomId }]) {
			await expect(
				subscribeMcpEvent(scoped, webhook('scoped', 'message', args)),
			).rejects.toMatchObject({ code: -32011 })
		}
		expect(hooks.verifications).toEqual([])
		await dispatchChatNotice({ env, ...notice })
		expect(recipients()).toEqual([])
	},
)

test('an experiment opt-out stops packages and webhooks at delivery and prevents new subscriptions', async () => {
	using harness = setup()
	using hooks = webhooks()
	const { env, enable, sqlite } = harness
	const principal = webhookPrincipal(env, 'owner')
	await enable('owner', 'message')
	await subscribeMcpEvent(principal, webhook('before', 'message'))
	sqlite.exec('UPDATE users SET experiments_opt_in=0')
	await dispatchChatNotice({ env, ...notice })
	expect(mocks.invoke).not.toHaveBeenCalled()
	expect(hooks.paths()).toEqual([])
	expect((await listMcpEventSources(principal)).has('chat.message')).toBe(false)
	await expect(
		subscribeMcpEvent(principal, webhook('after', 'message')),
	).rejects.toMatchObject({ code: -32011 })
	sqlite.exec('UPDATE users SET experiments_opt_in=1')
	await dispatchChatNotice({ env, ...notice, sequence: notice.sequence + 1 })
	expect(mocks.invoke).toHaveBeenCalledOnce()
	expect(hooks.paths()).toEqual(['before'])
})

test('every advertised Chat topic delivers the same cursor to an enabled package and a signed webhook', async () => {
	using harness = setup()
	using hooks = webhooks()
	const { env, enable, sqlite } = harness
	const principal = webhookPrincipal(env, 'owner')
	const topics = [
		...chatNoticeTypes.filter((type) => type !== 'deleted'),
		'deleted' as const,
	]
	for (const type of topics) {
		await enable('owner', type)
		await subscribeMcpEvent(
			principal,
			webhook('everything', type, { room_id: roomId }),
		)
		if (type === 'deleted') {
			sqlite
				.prepare('UPDATE chat_rooms SET deleted_at = ? WHERE id = ?')
				.run(new Date().toISOString(), roomId)
		}
		const timestamped = type === 'presence' || type === 'activity'
		const sequence = timestamped ? Date.now() : notice.sequence
		await dispatchChatNotice({
			env,
			...notice,
			type,
			sequence,
			media:
				type === 'media' || type === 'stream' || type === 'imported'
					? {
							stream_id: crypto.randomUUID(),
							media_type: type === 'media' ? 'audio/webm' : 'text/plain',
							part_index: 5,
							final: true,
							interrupted: true,
						}
					: undefined,
			threadId:
				type === 'stream' ||
				type === 'media' ||
				type === 'thread' ||
				type === 'imported'
					? 5
					: undefined,
			recipientUserIds: type === 'mention' ? ['owner'] : undefined,
		})
		const event = 'chat.' + type
		const call = mocks.invoke.mock.calls.at(-1)![0]
		expect(call.moduleSelector).toEqual({ kind: 'subscription', topic: event })
		const body = hooks.requests.at(-1)!.body
		expect(body['name']).toBe(event)
		expect(body['data']).toEqual(call.params)
		if (type === 'imported')
			expect(call.params).toMatchObject({
				instructions: expect.stringMatching(/historical/),
				stream_id: expect.any(String),
			})
		if (timestamped) {
			expect(call.params).toMatchObject({
				sequence,
				instructions: expect.stringMatching(/timestamp/),
			})
			expect(harness.checkRoom).toHaveBeenLastCalledWith(
				{ orgId, roomId },
				expect.any(Array),
				sequence,
				true,
			)
		}
	}
	expect(mocks.invoke).toHaveBeenCalledTimes(topics.length)
	expect(hooks.requests).toHaveLength(topics.length)
	expect(new Set(hooks.requests.map(({ body }) => body['eventId'])).size).toBe(
		topics.length,
	)
})

test('Chat webhook subscriptions authorize room filters before callback verification and recheck read on delivery and refresh', async () => {
	using harness = setup()
	using hooks = webhooks()
	const { env, grant, sqlite } = harness
	const alice = () => webhookPrincipal(env, 'alice')
	const owner = webhookPrincipal(env, 'owner')
	const filtered = webhook('alice-room', 'message', { room_id: roomId })
	expect((await listMcpEventSources(alice())).has('chat.message')).toBe(false)
	await expect(
		subscribeMcpEvent(alice(), webhook('all', 'message')),
	).rejects.toMatchObject({ code: -32011 })
	const grantId = grant('alice', roomId, subscriberPermissions)
	await expect(
		subscribeMcpEvent(
			alice(),
			webhook('other', 'message', { room_id: otherRoomId }),
		),
	).rejects.toMatchObject({ code: -32011 })
	await expect(
		subscribeMcpEvent(owner, webhook('direct', 'message', { room_id: dm })),
	).rejects.toMatchObject({ code: -32011 })
	for (const args of [
		{ room_id: 'not-a-room' },
		{ participant_id: 'someone' },
	]) {
		await expect(
			subscribeMcpEvent(owner, webhook('bad', 'message', args)),
		).rejects.toMatchObject({ code: -32602 })
	}
	expect(hooks.verifications).toEqual([])
	const subscription = await subscribeMcpEvent(alice(), filtered)
	await subscribeMcpEvent(
		owner,
		webhook('other-room', 'message', { room_id: otherRoomId }),
	)
	await subscribeMcpEvent(owner, webhook('all', 'message'))
	await dispatchChatNotice({ env, ...notice })
	expect(hooks.paths()).toEqual(['alice-room', 'all'])
	const first = hooks.requests.find(({ path }) => path === 'alice-room')!
	expect(first.headers.get('x-mcp-subscription-id')).toBe(subscription.id)
	expect(first.headers.get('webhook-signature')).toMatch(/^v1,/)
	expect(first.body).toEqual({
		eventId: first.headers.get('webhook-id'),
		name: 'chat.message',
		timestamp: expect.any(String),
		data: {
			event: 'chat.message',
			room_id: roomId,
			participant_id: actorId,
			sequence: 12,
			trust: 'untrusted',
			instructions: expect.stringMatching(/chatRead.*explicit user opt-in/),
		},
		cursor: null,
	})
	hooks.requests.length = 0
	await dispatchChatNotice({ env, ...notice })
	expect(hooks.requests.map(({ body }) => body['eventId'])).toEqual([
		first.body['eventId'],
		first.body['eventId'],
	])
	hooks.requests.length = 0
	grant('alice', otherRoomId, subscriberPermissions)
	await dispatchChatNotice({ env, ...notice, roomId: otherRoomId })
	expect(hooks.paths()).toEqual(['all', 'other-room'])
	sqlite
		.prepare('UPDATE chat_grants SET deleted_at = ? WHERE id = ?')
		.run(new Date().toISOString(), grantId)
	sqlite
		.prepare('UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?')
		.run(orgId)
	hooks.requests.length = 0
	await dispatchChatNotice({ env, ...notice, sequence: 13 })
	expect(hooks.paths()).toEqual(['all'])
	await expect(subscribeMcpEvent(alice(), filtered)).rejects.toMatchObject({
		code: -32011,
	})
})

test('webhooks for mentions and DMs only reach addressed readers, including participants with broad subscriptions', async () => {
	using harness = setup()
	using hooks = webhooks()
	const { env, grant } = harness
	for (const person of ['owner', 'alice', 'bob', 'casey']) {
		if (person !== 'owner') grant(person, dm, subscriberPermissions)
		if (person === 'alice' || person === 'bob')
			grant(person, roomId, subscriberPermissions)
		const principal = webhookPrincipal(env, person)
		await subscribeMcpEvent(principal, webhook(person, 'mention'))
		await subscribeMcpEvent(principal, webhook(person, 'message'))
	}
	const mention = { env, ...notice, type: 'mention' as const }
	await dispatchChatNotice(mention)
	await dispatchChatNotice({ ...mention, recipientUserIds: [] })
	expect(hooks.paths()).toEqual([])
	await dispatchChatNotice({ ...mention, recipientUserIds: ['alice', 'casey'] })
	expect(hooks.paths()).toEqual(['alice'])
	expect(hooks.requests[0]!.body['data']).toEqual({
		event: 'chat.mention',
		room_id: roomId,
		participant_id: actorId,
		sequence: 12,
		trust: 'untrusted',
		instructions: expect.any(String),
	})
	hooks.requests.length = 0
	const direct = { env, ...notice, roomId: dm, directUserIds: ['alice', 'bob'] }
	await dispatchChatNotice({
		...direct,
		type: 'mention',
		recipientUserIds: ['owner', 'bob', 'casey'],
	})
	expect(hooks.paths()).toEqual(['bob'])
	hooks.requests.length = 0
	await dispatchChatNotice(direct)
	expect(hooks.paths()).toEqual(['alice', 'bob'])
})

function setPersonalWorkspace(sqlite: DatabaseSync) {
	sqlite
		.prepare(
			"UPDATE users SET personal_org_id = ? WHERE stable_user_id = 'owner'",
		)
		.run(orgId)
	sqlite.exec(`INSERT INTO feature_flag_user_overrides (flag_key, user_id, enabled)
		SELECT 'mcp-events-extension', id, 1 FROM users WHERE stable_user_id='owner'`)
}

function setupProfile({ sqlite, grant }: ReturnType<typeof setup>) {
	const profileId = 'restricted-profile'
	const now = new Date().toISOString()
	sqlite
		.prepare(`INSERT INTO profiles
		(id, org_id, acting_user_id, name, depth, created_by_user_id, created_at, updated_at)
		VALUES (?, ?, 'owner', 'limited', 1, 'owner', ?, ?)`)
		.run(profileId, orgId, now, now)
	grant(profileId, 'listener', 'package:execute', 'profile')
	grant(profileId, roomId, subscriberPermissions, 'profile')
	return profileId
}

test('a profile cannot combine read and events grants across rooms, even for an owner', async () => {
	using harness = setup()
	using hooks = webhooks()
	const { env, enable, grant, sqlite } = harness
	const profileId = setupProfile(harness)
	const principal = () => webhookPrincipal(env, 'owner', { profileId })
	await enable('owner', 'message', { enablerProfileId: profileId })
	await subscribeMcpEvent(principal(), webhook('profile', 'message'))
	await dispatchChatNotice({ env, ...notice })
	expect(recipients()).toEqual(['owner'])
	expect(hooks.paths()).toEqual(['profile'])
	sqlite.exec("DELETE FROM grant_permissions WHERE permission = 'chat:events'")
	grant(profileId, otherRoomId, 'chat:events', 'profile')
	expect((await listMcpEventSources(principal())).has('chat.message')).toBe(
		false,
	)
	await expect(
		subscribeMcpEvent(principal(), webhook('profile', 'message')),
	).rejects.toMatchObject({
		code: -32011,
	})
	for (const room_id of [roomId, otherRoomId]) {
		await expect(
			subscribeMcpEvent(principal(), webhook('room', 'message', { room_id })),
		).rejects.toMatchObject({ code: -32011 })
		await dispatchChatNotice({ env, ...notice, roomId: room_id, sequence: 13 })
	}
	expect(recipients()).toEqual(['owner'])
	expect(hooks.paths()).toEqual(['profile'])
	expect(hooks.verifications).toEqual(['profile'])
})

test.each(['chat:read', 'chat:events'] as const)(
	'team webhooks stop between batches and refuse refresh when the room loses %s',
	async (permission) => {
		using harness = setup()
		const { env, grant, sqlite } = harness
		const grantId = grant('alice', roomId, subscriberPermissions)
		grant('alice', otherRoomId, subscriberPermissions)
		const principal = () => webhookPrincipal(env, 'alice')
		using hooks = webhooks(() => {
			sqlite
				.prepare(
					'DELETE FROM grant_permissions WHERE grant_id = ? AND permission = ?',
				)
				.run(grantId, permission)
			sqlite
				.prepare('UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?')
				.run(orgId)
		})
		const filtered = webhook('filtered', 'message', { room_id: roomId })
		await subscribeMcpEvent(principal(), filtered)
		for (let index = 0; index < 5; index++)
			await subscribeMcpEvent(
				principal(),
				webhook('endpoint-' + index, 'message'),
			)
		await dispatchChatNotice({ env, ...notice })
		expect(hooks.paths()).toHaveLength(5)
		await expect(
			subscribeMcpEvent(principal(), filtered),
		).rejects.toMatchObject({
			code: -32011,
		})
		hooks.requests.length = 0
		await dispatchChatNotice({ env, ...notice, sequence: 13 })
		expect(hooks.paths()).toEqual([])
		await dispatchChatNotice({ env, ...notice, roomId: otherRoomId })
		expect(hooks.paths()).toHaveLength(5)
	},
)

test.each(['profile', 'client', 'expiry', 'chat:read', 'chat:events'])(
	'personal callbacks recheck %s between delivery batches',
	async (change) => {
		using harness = setup()
		const { env, sqlite } = harness
		setPersonalWorkspace(sqlite)
		const profileId = setupProfile(harness)
		const owner = webhookPrincipal(env, 'owner', { personal: true, profileId })
		using hooks = webhooks(() => {
			if (change === 'profile') {
				sqlite
					.prepare('UPDATE profiles SET revoked_at = ? WHERE id = ?')
					.run(new Date().toISOString(), profileId)
			} else if (change === 'client') {
				sqlite.exec(`INSERT OR IGNORE INTO user_mcp_oauth_clients
				(id, user_id, client_id, label, redirect_uris_json, created_at, revoked_at)
				SELECT 'owned', id, 'test-client', 'Test', '[]', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
				FROM users WHERE stable_user_id = 'owner'`)
			} else if (change === 'expiry') {
				sqlite.exec(
					"UPDATE mcp_event_subscriptions SET refresh_before = '2000-01-01T00:00:00.000Z'",
				)
			} else {
				sqlite
					.prepare('DELETE FROM grant_permissions WHERE permission = ?')
					.run(change)
			}
		})
		for (let index = 0; index < 6; index++)
			await subscribeMcpEvent(owner, webhook('endpoint-' + index, 'message'))
		await dispatchChatNotice({ env, ...notice })
		expect(hooks.paths()).toHaveLength(5)
	},
)

test('stopping one profile or package blocks only that actor at handoff, even for delayed notices', async () => {
	using harness = setup()
	using hooks = webhooks()
	const { env, enable, stopped, checkRoom } = harness
	const profileId = setupProfile(harness)
	await enable('owner', 'message', { enablerProfileId: profileId })
	const first = webhookPrincipal(env, 'owner', { profileId })
	const second = webhookPrincipal(env, 'owner')
	await subscribeMcpEvent(first, webhook('profile', 'message'))
	await subscribeMcpEvent(second, webhook('plain', 'message'))
	const sender = { orgId, roomId, userId: 'owner', profileId }
	const publisher = await roomActorId({
		...sender,
		source: 'package',
		id: 'listener',
	})
	const profile = await roomActorId({
		...sender,
		source: 'mcp-oauth',
		id: 'test-client',
	})
	const plain = await roomActorId({
		...sender,
		profileId: null,
		source: 'mcp-oauth',
		id: 'test-client',
	})
	expect(new Set([publisher, profile, plain]).size).toBe(3)
	const send = vi.fn<(body: unknown) => Promise<void>>(async () => {})
	Object.assign(env, { PACKAGE_EVENTS_DISPATCH_QUEUE: { send } })
	await dispatchChatNotice({ env, ...notice })
	stopped.add(profile)
	stopped.add(publisher)
	await queuedNotice(env, send.mock.calls[0]![0]).deliver()
	expect(recipients()).toEqual([])
	expect(hooks.paths()).toEqual(['plain'])
	expect(checkRoom).toHaveBeenCalledWith(
		{ orgId, roomId },
		expect.arrayContaining([profile, plain]),
		notice.sequence,
		false,
	)
	expect(checkRoom).toHaveBeenCalledWith(
		{ orgId, roomId },
		[publisher],
		notice.sequence,
		false,
	)
	stopped.clear()
	stopped.add(plain)
	await dispatchChatNotice({ env, ...notice, sequence: 13 })
	await queuedNotice(env, send.mock.calls[1]![0]).deliver()
	expect(recipients()).toEqual(['owner'])
	expect(hooks.paths()).toEqual(['plain', 'profile'])
})

test.each([false, true])(
	'queued bot mentions distinguish package, profile and OAuth actors of one account (personal=%s)',
	async (personal) => {
		using harness = setup()
		using hooks = webhooks()
		const { env, enable, sqlite, stopped } = harness
		if (personal) setPersonalWorkspace(sqlite)
		const profileId = setupProfile(harness)
		await enable('owner', 'mention')
		const profiled = await enable('owner', 'mention', {
			enablerProfileId: profileId,
		})
		await subscribeMcpEvent(
			webhookPrincipal(env, 'owner', { personal, profileId }),
			webhook('profile', 'mention'),
		)
		await subscribeMcpEvent(
			webhookPrincipal(env, 'owner', { personal }),
			webhook('plain', 'mention'),
		)
		const owner = { orgId, roomId, userId: 'owner' }
		const publisher = await roomActorId({
			...owner,
			source: 'package',
			id: 'listener',
			profileId,
		})
		const client = await roomActorId({
			...owner,
			source: 'mcp-oauth',
			id: 'test-client',
		})
		const send = vi.fn<(body: unknown) => Promise<void>>(async () => {})
		Object.assign(env, { PACKAGE_EVENTS_DISPATCH_QUEUE: { send } })
		const mention = {
			env,
			...notice,
			type: 'mention' as const,
			recipientActors: [publisher, client].map((actorId) => ({
				userId: 'owner',
				actorId,
			})),
		}
		await dispatchChatNotice(mention)
		const body = send.mock.calls[0]![0]
		await queuedNotice(env, body).deliver()
		expect(mocks.invoke).toHaveBeenCalledOnce()
		const [call] = mocks.invoke.mock.calls[0]!
		expect(call.idempotencyKey).toContain(`:enablement:${profiled.id}`)
		expect(call.params).toEqual({
			event: 'chat.mention',
			room_id: roomId,
			participant_id: actorId,
			sequence: 12,
			trust: 'untrusted',
			instructions: expect.any(String),
		})
		expect(hooks.paths()).toEqual(['plain'])
		expect(hooks.requests[0]!.body['data']).toEqual(call.params)

		// Delayed handoff must not fall back to another actor of a stopped bot.
		stopped.add(publisher)
		stopped.add(client)
		await queuedNotice(env, body).deliver()
		expect(mocks.invoke).toHaveBeenCalledOnce()
		expect(hooks.paths()).toEqual(['plain'])

		// Naming the account as well reaches each subscription exactly once.
		stopped.clear()
		mocks.invoke.mockClear()
		hooks.requests.length = 0
		await dispatchChatNotice({
			...mention,
			sequence: 13,
			recipientUserIds: ['owner'],
		})
		await queuedNotice(env, send.mock.calls[1]![0]).deliver()
		expect(recipients()).toEqual(['owner', 'owner'])
		expect(hooks.paths()).toEqual(['plain', 'profile'])
	},
)

test('a mixed DM mention preserves the pair, current access and each account’s distinct audience', async () => {
	using harness = setup()
	using hooks = webhooks()
	const { env, grant, enable, sqlite } = harness
	for (const person of ['owner', 'alice', 'bob']) {
		if (person !== 'owner') grant(person, dm, subscriberPermissions)
		await enable(person, 'mention')
		await subscribeMcpEvent(
			webhookPrincipal(env, person),
			webhook(person, 'mention'),
		)
	}
	const recipientActors = await Promise.all(
		['owner', 'bob'].map(async (userId) => ({
			userId,
			actorId: await roomActorId({
				orgId,
				roomId: dm,
				userId,
				source: 'package',
				id: 'listener',
			}),
		})),
	)
	const mention = {
		env,
		...notice,
		type: 'mention' as const,
		roomId: dm,
		recipientUserIds: ['alice'],
		directUserIds: ['alice', 'bob'],
		recipientActors,
	}
	await dispatchChatNotice(mention)
	expect(recipients()).toEqual(['alice', 'bob'])
	expect(hooks.paths()).toEqual(['alice'])
	mocks.invoke.mockClear()
	hooks.requests.length = 0
	sqlite.exec(
		"UPDATE users SET experiments_opt_in=0 WHERE stable_user_id='bob'",
	)
	await dispatchChatNotice({ ...mention, sequence: 13 })
	expect(recipients()).toEqual(['alice'])
	expect(hooks.paths()).toEqual(['alice'])
})

test('the deletion audience preserves actor stops after purge and never includes them in a callback', async () => {
	using harness = setup()
	using hooks = webhooks()
	const { env, sqlite, enable, checkRoom } = harness
	await enable('owner', 'deleted')
	await subscribeMcpEvent(
		webhookPrincipal(env, 'owner'),
		webhook('deleted', 'deleted'),
	)
	const publisher = await roomActorId({
		orgId,
		roomId,
		userId: 'owner',
		source: 'package',
		id: 'listener',
	})
	const mcp = await roomActorId({
		orgId,
		roomId,
		userId: 'owner',
		source: 'mcp-oauth',
		id: 'test-client',
	})
	sqlite
		.prepare('UPDATE chat_rooms SET deleted_at=? WHERE id=?')
		.run(new Date().toISOString(), roomId)
	const data = { env, ...notice, type: 'deleted' as const }
	await dispatchChatNotice({ ...data, stoppedActorIds: [publisher] })
	expect(recipients()).toEqual([])
	expect(hooks.paths()).toEqual(['deleted'])
	await dispatchChatNotice({ ...data, sequence: 13, stoppedActorIds: [mcp] })
	expect(recipients()).toEqual(['owner'])
	expect(hooks.paths()).toEqual(['deleted'])
	expect(mocks.invoke.mock.calls[0]![0].params).not.toHaveProperty(
		'stoppedActorIds',
	)
	expect(checkRoom).not.toHaveBeenCalled()
})

test('a profile limits both an owner enablement and an OAuth subscriber, including after revocation', async () => {
	using harness = setup()
	using hooks = webhooks()
	const { env, sqlite, enable } = harness
	const profileId = setupProfile(harness)
	const now = new Date().toISOString()
	await enable('owner', 'answer', { enablerProfileId: profileId })
	const principal = webhookPrincipal(env, 'owner', { profileId })
	await subscribeMcpEvent(principal, webhook('profile', 'answer'))
	const event = { env, ...notice, type: 'answer' as const }
	await dispatchChatNotice({ ...event, roomId: otherRoomId })
	expect(recipients()).toEqual([])
	expect(hooks.paths()).toEqual([])
	await dispatchChatNotice(event)
	expect(recipients()).toEqual(['owner'])
	expect(hooks.paths()).toEqual(['profile'])
	sqlite
		.prepare('UPDATE profiles SET revoked_at = ? WHERE id = ?')
		.run(now, profileId)
	sqlite
		.prepare('UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?')
		.run(orgId)
	await dispatchChatNotice({ ...event, sequence: 13 })
	expect(recipients()).toEqual(['owner'])
	expect(hooks.paths()).toEqual(['profile'])
})

test('personal webhook delivery respects mention recipients and the filtered room', async () => {
	using harness = setup()
	using hooks = webhooks()
	const { env, sqlite } = harness
	setPersonalWorkspace(sqlite)
	const owner = webhookPrincipal(env, 'owner', { personal: true })
	await subscribeMcpEvent(
		owner,
		webhook('personal', 'mention', { room_id: roomId }),
	)
	const event = {
		env,
		...notice,
		type: 'mention' as const,
		recipientUserIds: ['owner'],
	}
	await dispatchChatNotice({ ...event, roomId: otherRoomId })
	await dispatchChatNotice({ ...event, recipientUserIds: ['alice'] })
	expect(hooks.paths()).toEqual([])
	await dispatchChatNotice(event)
	expect(hooks.paths()).toEqual(['personal'])
})

test('malformed or over-depth queued notices fail closed, including mentions without a bounded audience', () => {
	const queued = {
		kind: 'chat-notice',
		userId: orgId,
		roomId,
		topic: 'chat.mention',
		sequence: 1,
		actorId,
		resourceEventDepth: 1,
		emittedAt: new Date().toISOString(),
	}
	expect(parseChatNoticeQueueMessage(queued)).toBeNull()
	for (const recipientUserIds of [
		[],
		[' '],
		Array<string>(101).fill('alice'),
	]) {
		expect(
			parseChatNoticeQueueMessage({ ...queued, recipientUserIds }),
		).toBeNull()
	}
	const valid = {
		...queued,
		recipientUserIds: Array<string>(100).fill('alice'),
	}
	expect(parseChatNoticeQueueMessage(valid)).toEqual(valid)
	const bot = { actorId: 'a'.repeat(32), userId: 'alice' }
	const exact = { ...queued, recipientActors: [bot] }
	expect(parseChatNoticeQueueMessage(exact)).toEqual(exact)
	for (const invalid of [
		{ recipientActors: [] },
		{ recipientActors: [{ actorId: bot.actorId }] },
		{ recipientActors: [{ userId: bot.userId }] },
		{ recipientActors: [{ ...bot, actorId: 'invalid' }] },
		{ recipientActors: Array(9).fill(bot) },
		{ recipientUserIds: valid.recipientUserIds },
		{ topic: 'chat.message' },
	])
		expect(parseChatNoticeQueueMessage({ ...exact, ...invalid })).toBeNull()
	for (const invalid of [
		{ resourceEventDepth: 4 },
		{ topic: 'chat.message' },
		{ topic: 'chat.unknown' },
		{ sequence: 0 },
		{ roomId: 'invalid' },
	])
		expect(parseChatNoticeQueueMessage({ ...valid, ...invalid })).toBeNull()
})

function markedTranscript() {
	return {
		...notice,
		type: 'transcript' as const,
		threadId: 3,
		media: {
			stream_id: crypto.randomUUID(),
			part_index: 1,
			media_type: chatTranscriptType,
			final: false,
			interrupted: false,
			has_callout: true as const,
		},
	}
}

function setStreamAccess(
	sqlite: DatabaseSync,
	grantId: string,
	allow: boolean,
) {
	sqlite
		.prepare(
			allow
				? "INSERT INTO grant_permissions(grant_id,permission) VALUES(?,'chat:read_stream')"
				: "DELETE FROM grant_permissions WHERE grant_id=? AND permission='chat:read_stream'",
		)
		.run(grantId)
	sqlite
		.prepare('UPDATE orgs SET access_epoch=access_epoch+1 WHERE id=?')
		.run(orgId)
}

test.each([false, true])(
	'an unfinished transcript run recovers once with current stream access (initial access=%s)',
	async (initialAccess) => {
		using harness = setup()
		const { env, sqlite, grant, enable } = harness
		const id = grant('alice', roomId, subscriberPermissions)
		if (initialAccess) setStreamAccess(sqlite, id, true)
		const enablement = await enable('alice', 'transcript')
		const event = {
			env,
			...markedTranscript(),
			emittedAt: new Date().toISOString(),
		}
		const { runLog } = createDatabase()
		Object.assign(env, { RUN_LOG: runLog.namespace })
		const { invokeSavedPackageModule, packageInvocationStaleAfterMs } =
			await vi.importActual<typeof moduleInvocation>(
				'#worker/package-invocations/idempotent-module-invocation.ts',
			)
		mocks.invoke.mockImplementation(invokeSavedPackageModule)
		using run = vi
			.spyOn(moduleExecution, 'runSavedPackageModuleOnce')
			.mockRejectedValueOnce(new Error('Interrupted after claim'))
			.mockResolvedValue({
				kind: 'completed',
				response: { status: 200, body: { ok: true } },
				logs: [],
				result: null,
			})
		await expect(dispatchChatNotice(event)).rejects.toThrow(
			'Chat notice dispatch was incomplete',
		)
		const claim = runLog.ledgerRows[0]!
		expect(claim.idempotencyKey).toContain(`:enablement:${enablement.id}`)
		expect(claim.status).toBe('in_progress')
		expect(run.mock.calls[0]![0].params?.['has_callout']).toBe(
			initialAccess ? true : undefined,
		)
		run.mockClear()
		setStreamAccess(sqlite, id, !initialAccess)
		claim.updatedAt = new Date(
			Date.now() - packageInvocationStaleAfterMs - 1,
		).toISOString()

		// A different part under the same delivery key still conflicts.
		expect(
			await dispatchChatNotice({
				...event,
				media: { ...event.media, part_index: 2 },
			}),
		).toEqual({ delivered: 0, failed: 1 })
		expect(mocks.invoke.mock.settledResults.at(-1)?.value).toMatchObject({
			status: 409,
			body: { error: { code: 'idempotency_mismatch' } },
		})
		expect(run).not.toHaveBeenCalled()
		expect(await dispatchChatNotice(event)).toEqual({ delivered: 1, failed: 0 })
		expect(claim.status).toBe('completed')
		expect(run.mock.calls[0]![0].invocationId).toBe(claim.id)
		const params = run.mock.calls[0]![0].params
		expect(params).toMatchObject({
			stream_id: event.media.stream_id,
			part_index: 1,
		})
		if (initialAccess) expect(params).not.toHaveProperty('has_callout')
		else expect(params).toHaveProperty('has_callout', true)

		setStreamAccess(sqlite, id, initialAccess)
		expect(await dispatchChatNotice(event)).toEqual({ delivered: 1, failed: 0 })
		expect(run).toHaveBeenCalledOnce()
		expect(runLog.ledgerRows).toHaveLength(1)
	},
)

test.each([false, true])(
	'marked transcripts keep a single ordinary cursor for limited profiles (personal=%s)',
	async (personal) => {
		using harness = setup()
		using hooks = webhooks()
		const { env, enable, sqlite } = harness
		if (personal) setPersonalWorkspace(sqlite)
		const profileId = setupProfile(harness)
		const full = await enable('owner', 'transcript')
		const limited = await enable('owner', 'transcript', {
			enablerProfileId: profileId,
		})
		await subscribeMcpEvent(
			webhookPrincipal(env, 'owner', { personal }),
			webhook('full', 'transcript'),
		)
		await subscribeMcpEvent(
			webhookPrincipal(env, 'owner', { personal, profileId }),
			webhook('limited', 'transcript'),
		)
		const part = markedTranscript()
		const send = vi.fn<(body: unknown) => Promise<void>>(async () => {})
		Object.assign(env, { PACKAGE_EVENTS_DISPATCH_QUEUE: { send } })
		await dispatchChatNotice({ env, ...part })
		expect(send).toHaveBeenCalledOnce()
		await queuedNotice(env, send.mock.calls[0]![0]).deliver()
		expect(hooks.paths()).toEqual(['full', 'limited'])
		expect(mocks.invoke).toHaveBeenCalledTimes(2)
		const marked = {
			event: 'chat.transcript',
			room_id: roomId,
			participant_id: actorId,
			thread_id: 3,
			sequence: part.sequence,
			trust: 'untrusted',
			instructions: expect.any(String),
			...part.media,
		}
		const plain: Record<string, unknown> = { ...marked }
		delete plain['has_callout']
		for (const [enablement, path, expected] of [
			[full, 'full', marked],
			[limited, 'limited', plain],
		] as const) {
			expect(
				mocks.invoke.mock.calls.find(([run]) =>
					run.idempotencyKey?.endsWith(enablement.id),
				)?.[0].params,
			).toEqual(expected)
			expect(hooks.requests.find((r) => r.path === path)?.body['data']).toEqual(
				expected,
			)
		}
		expect(hooks.requests[0]!.body['eventId']).toEqual(
			hooks.requests[1]!.body['eventId'],
		)
	},
)

test.each([false, true])(
	'a transcript callback retry can drop but never add a callout flag (initial stream access=%s)',
	async (initialAccess) => {
		using harness = setup()
		const { env, sqlite, grant } = harness
		const id = grant('alice', roomId, subscriberPermissions)
		if (initialAccess) setStreamAccess(sqlite, id, true)
		let first = true
		using hooks = webhooks(() => {
			if (first) setStreamAccess(sqlite, id, !initialAccess)
			first = false
		}, true)
		await subscribeMcpEvent(
			webhookPrincipal(env, 'alice'),
			webhook('retry', 'transcript'),
		)
		await dispatchChatNotice({ env, ...markedTranscript() })
		expect(hooks.paths()).toEqual(['retry', 'retry'])
		const original = structuredClone(hooks.requests[0]!.body)
		if (initialAccess)
			expect(original['data']).toHaveProperty('has_callout', true)
		else expect(original['data']).not.toHaveProperty('has_callout')
		delete (original['data'] as Record<string, unknown>)['has_callout']
		expect(hooks.requests[1]!.body).toEqual(original)
	},
)

test('a transcript router can opt in to only spoken requests and only with live stream access', async () => {
	using harness = setup()
	const { env, grant, enable, sqlite } = harness
	const id = grant('alice', otherRoomId, subscriberPermissions)
	grant('alice', 'filtered', 'package:execute')
	await enable('alice', 'transcript', {
		packageId: 'filtered',
		instanceId: 'filtered',
	})
	const media = {
		stream_id: crypto.randomUUID(),
		part_index: 1,
		media_type: chatTranscriptType,
		final: false,
		interrupted: false,
	}
	const part = {
		env,
		...notice,
		roomId: otherRoomId,
		type: 'transcript' as const,
		threadId: 3,
		media,
	}
	const addressed = {
		...part,
		media: {
			...media,
			has_callout: true as const,
			cues: ['private line'],
			botMentions: [{ handle: 'private' }],
		},
	}
	await dispatchChatNotice(addressed)
	expect(mocks.invoke).not.toHaveBeenCalled()
	setStreamAccess(sqlite, id, true)
	await dispatchChatNotice({ ...part, sequence: 13 })
	expect(mocks.invoke).not.toHaveBeenCalled()
	await dispatchChatNotice({ ...addressed, sequence: 14 })
	expect(mocks.invoke).toHaveBeenCalledOnce()
	expect(mocks.invoke.mock.calls[0]![0].params).toEqual({
		event: 'chat.transcript',
		room_id: otherRoomId,
		sequence: 14,
		thread_id: 3,
		participant_id: actorId,
		trust: 'untrusted',
		instructions: expect.any(String),
		...media,
		has_callout: true,
	})
	setStreamAccess(sqlite, id, false)
	await dispatchChatNotice({ ...addressed, sequence: 14 })
	expect(mocks.invoke).toHaveBeenCalledOnce()
})

test('a spoken callout is an exact actor-only cursor with live stream access for packages and callbacks', async () => {
	using harness = setup()
	using hooks = webhooks()
	const { enable, grant, env, sqlite } = harness
	const id = grant('alice', roomId, subscriberPermissions)
	await enable('alice', 'mention')
	await subscribeMcpEvent(
		webhookPrincipal(env, 'alice'),
		webhook('spoken', 'mention'),
	)
	const actors = await Promise.all([
		roomActorId({
			orgId,
			roomId,
			userId: 'alice',
			source: 'package',
			id: 'listener',
		}),
		roomActorId({
			orgId,
			roomId,
			userId: 'alice',
			source: 'mcp-oauth',
			id: 'test-client',
		}),
	])
	const media = {
		stream_id: crypto.randomUUID(),
		part_index: 4,
		media_type: chatTranscriptType,
		final: false,
		interrupted: false,
	}
	const sampleMedia = { ...media, text: 'private line' }
	const speak = (sequence: number) =>
		dispatchChatNotice({
			env,
			...notice,
			sequence,
			type: 'mention',
			threadId: 3,
			media: sampleMedia,
			recipientActors: actors.map((actorId) => ({ userId: 'alice', actorId })),
		})
	await speak(14)
	expect(mocks.invoke).not.toHaveBeenCalled()
	expect(hooks.paths()).toEqual([])
	setStreamAccess(sqlite, id, true)
	await speak(15)
	expect(mocks.invoke).toHaveBeenCalledOnce()
	expect(hooks.paths()).toEqual(['spoken'])
	const payload = mocks.invoke.mock.calls[0]![0].params
	expect(payload).toEqual({
		event: 'chat.mention',
		room_id: roomId,
		sequence: 15,
		thread_id: 3,
		participant_id: actorId,
		trust: 'untrusted',
		instructions: expect.stringMatching(/chatStreamRead.*voice/),
		...media,
	})
	expect(hooks.requests[0]!.body['data']).toEqual(payload)
	setStreamAccess(sqlite, id, false)
	await speak(16)
	expect(mocks.invoke).toHaveBeenCalledOnce()
	expect(hooks.paths()).toEqual(['spoken'])
})
