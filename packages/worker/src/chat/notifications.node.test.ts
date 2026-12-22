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
import { listMcpEventSources } from '#mcp/events/list-events.ts'
import { subscribeMcpEvent } from '#mcp/events/subscribe.ts'
import {
	chatNoticeTypes,
	type ChatNoticeType,
} from '#universal/chat-protocol.ts'
import {
	insertEnablement,
	type NewEnablement,
} from '#worker/enablements/repo.ts'
import { handlePackageEventsDispatchQueue } from '#worker/package-events/dispatch-queue.ts'
import type { invokeSavedPackageModule } from '#worker/package-invocations/idempotent-module-invocation.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { consoleError } from '#worker/test-support/console-spies.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMswNodeServer } from '#worker/test-support/msw-node-server.ts'
import {
	dispatchChatNotice,
	parseChatNoticeQueueMessage,
} from './notifications.ts'

const mocks = vi.hoisted(() => ({
	invoke: vi.fn<typeof invokeSavedPackageModule>(async () => ({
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
vi.mock('#worker/run-records/service.ts', () => ({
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
		permission: 'chat:read' | 'chat:write' | 'package:execute',
		subject = 'user',
	) {
		const grantId = crypto.randomUUID()
		sqlite
			.prepare(`INSERT INTO ${permission.startsWith('chat:') ? 'chat_grants' : 'grants'} (id, org_id, resource_type, resource_id, subject_type, subject_id, created_by_user_id, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, 'owner', ?, ?)`)
			.run(
				grantId,
				orgId,
				permission.split(':')[0]!,
				id,
				subject,
				person,
				now,
				now,
			)
		sqlite
			.prepare(
				'INSERT INTO grant_permissions (grant_id, permission) VALUES (?, ?)',
			)
			.run(grantId, permission)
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

test('only an on enablement with read on this room gets the untrusted cursor, even for a scoped owner', async () => {
	using harness = setup()
	const { env, grant, enable, sqlite } = harness
	const grantId = grant('alice', roomId, 'chat:read')
	grant('bob', roomId, 'chat:write')
	grant('casey', otherRoomId, 'chat:read')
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

test.each(['grant', 'room'])(
	'a preceding handler can invalidate the next reader’s %s without editing the enablement',
	async (change) => {
		using harness = setup()
		const { env, grant, enable, sqlite } = harness
		for (const person of ['alice', 'bob']) {
			grant(person, roomId, 'chat:read')
			await enable(person, 'reaction')
		}
		mocks.invoke.mockImplementationOnce(async () => {
			const now = new Date().toISOString()
			if (change === 'grant') {
				sqlite
					.prepare(
						"UPDATE chat_grants SET deleted_at = ? WHERE resource_type='chat'",
					)
					.run(now)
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
		await dispatchChatNotice({ env, ...notice, type: 'reaction' })
		expect(mocks.invoke).toHaveBeenCalledOnce()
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

test('stream and thread handlers can select a format, terminal part and root without revealing content', async () => {
	using harness = setup()
	const { env, enable } = harness
	for (const type of ['stream', 'thread'] as const)
		await enable('owner', type, {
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
	expect(JSON.stringify(notices)).not.toMatch(/Secret meeting|private/)
})

test('DM notices require the queued and stored parties and exact room access, even for owners', async () => {
	using harness = setup()
	const { env, grant, enable } = harness
	for (const person of ['owner', 'alice', 'bob', 'casey'])
		await enable(person, 'message')
	grant('alice', dm, 'chat:read')
	grant('casey', dm, 'chat:read')
	const event = { ...notice, env, roomId: dm }
	await dispatchChatNotice(event)
	await dispatchChatNotice({ ...event, directUserIds: ['owner', 'casey'] })
	expect(mocks.invoke).not.toHaveBeenCalled()
	await dispatchChatNotice({ ...event, directUserIds: ['alice', 'bob'] })
	expect(recipients()).toEqual(['alice'])
	grant('bob', dm, 'chat:read')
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
		grant(person, roomId, 'chat:read')
		grant(person, dm, 'chat:read')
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
		if (person !== 'owner') grant(person, dm, 'chat:read')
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

function webhooks(onDelivery?: () => void) {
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
			return new HttpResponse(null, { status: 204 })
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
	options?: { profileId?: string; personal?: boolean },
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
		await dispatchChatNotice({
			env,
			...notice,
			type,
			sequence: type === 'presence' ? Date.now() : notice.sequence,
			media:
				type === 'media' || type === 'stream'
					? {
							stream_id: crypto.randomUUID(),
							media_type: type === 'media' ? 'audio/webm' : 'text/plain',
							part_index: 5,
							final: true,
							interrupted: true,
						}
					: undefined,
			threadId:
				type === 'stream' || type === 'media' || type === 'thread'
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
	const grantId = grant('alice', roomId, 'chat:read')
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
	grant('alice', otherRoomId, 'chat:read')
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
		if (person !== 'owner') grant(person, dm, 'chat:read')
		if (person === 'alice' || person === 'bob')
			grant(person, roomId, 'chat:read')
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
	grant(profileId, roomId, 'chat:read', 'profile')
	return profileId
}

test.each(['profile', 'client', 'expiry'])(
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
			} else {
				sqlite.exec(
					"UPDATE mcp_event_subscriptions SET refresh_before = '2000-01-01T00:00:00.000Z'",
				)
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
	for (const invalid of [
		{ resourceEventDepth: 4 },
		{ topic: 'chat.message' },
		{ topic: 'chat.unknown' },
		{ sequence: 0 },
		{ roomId: 'invalid' },
	])
		expect(parseChatNoticeQueueMessage({ ...valid, ...invalid })).toBeNull()
})
