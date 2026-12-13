import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { createHmac } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { PackageEventsDispatchQueueMessage } from '#worker/package-events/dispatch-queue-producer.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMswNodeServer } from '#worker/test-support/msw-node-server.ts'
import { sessionRequestLineage } from '#worker/test-support/request-context.ts'
import { mcpEventTeamCandidateLimit } from './constants.ts'
import { fanOutPackageEventToMcpSubscriptions } from './fan-out.ts'
import {
	buildMcpEventSubscriptionId,
	getMcpEventSubscription,
	upsertMcpEventSubscription,
} from './subscriptions-repo.ts'

vi.mock('./constants.ts', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	mcpEventDeliveryRetryDelaysMs: [0, 0],
}))

const liveMcpMocks = vi.hoisted(() => ({
	stillExposes: true as boolean,
}))

vi.mock('#worker/package-registry/repo.ts', async (importOriginal) => {
	const actual =
		await importOriginal<typeof import('#worker/package-registry/repo.ts')>()
	return {
		getSavedPackageById: vi.fn(
			async (db: D1Database, key: { userId: string; packageId: string }) =>
				liveMcpMocks.stillExposes
					? key.userId.startsWith('team-')
						? actual.getSavedPackageById(db, key)
						: {
								id: 'pkg-gateway',
								userId: key.userId,
								sourceId: 'src-1',
								kodyId: 'discord-gateway',
							}
					: null,
		),
	}
})

vi.mock('#worker/package-registry/source.ts', () => ({
	loadPackageManifestBySourceId: vi.fn(async () => ({
		manifest: {
			name: '@kentcdodds/discord-gateway',
			kody: {
				emits: {
					'@kentcdodds/discord.message.created': {
						description: 'Discord message',
						mcp: liveMcpMocks.stillExposes,
					},
				},
			},
		},
	})),
}))

const baseUrl = 'https://kody.example'

const topic = '@kentcdodds/discord.message.created'
const stableUserId = ownerIdFromStored('stable-user-1')
const now = new Date('2026-10-07T12:00:00.000Z')
const emittedAt = '2026-10-07T11:59:59.000Z'
const secret = `whsec_${Buffer.alloc(32, 3).toString('base64')}`

type ReceivedWebhook = {
	url: string
	headers: Record<string, string>
	body: string
}

const received: Array<ReceivedWebhook> = []
let flakyAttempts = 0

async function record(request: Pick<Request, 'url' | 'headers' | 'text'>) {
	received.push({
		url: request.url,
		headers: Object.fromEntries(request.headers),
		body: await request.text(),
	})
}

const network = createMswNodeServer()

beforeEach(() => {
	received.length = 0
	flakyAttempts = 0
	liveMcpMocks.stillExposes = true
	network.use(
		http.post('https://hooks.example.com/ok', async ({ request }) => {
			await record(request)
			return new HttpResponse(null, { status: 204 })
		}),
		http.post('https://hooks.example.com/flaky', async ({ request }) => {
			await record(request)
			flakyAttempts += 1
			return flakyAttempts === 1
				? new HttpResponse('try later', { status: 503 })
				: HttpResponse.json({ ok: true })
		}),
		http.post('https://hooks.example.com/gone', async ({ request }) => {
			await record(request)
			return new HttpResponse('gone', { status: 410 })
		}),
	)
})

afterEach(() => {
	network.resetHandlers()
})

afterAll(() => {
	network.close()
})

function createEnv(options: { flagEnabled?: boolean } = {}) {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../../migrations/', import.meta.url))
	sqlite.exec(`
		INSERT INTO users (id, username, email, stable_user_id, password_hash)
		VALUES (1, 'one', 'one@example.com', '${stableUserId}', 'x');
	`)
	if (options.flagEnabled ?? true) {
		sqlite.exec(`
			INSERT INTO feature_flag_user_overrides (flag_key, user_id, enabled)
			VALUES ('mcp-events-extension', 1, 1);
		`)
	}
	const env = {
		APP_DB: createD1FromSqlite(sqlite),
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	} as unknown as Env
	return { sqlite, env }
}

async function subscribe(
	env: Env,
	input: {
		callbackUrl: string
		oauthClientId?: string
		eventName?: string
		userId?: typeof stableUserId
		teamOrgId?: typeof stableUserId
	},
) {
	const key = {
		userId: input.userId ?? stableUserId,
		teamOrgId: input.teamOrgId,
		oauthClientId: input.oauthClientId ?? 'client-a',
		eventName: input.eventName ?? topic,
		arguments: {},
		callbackUrl: input.callbackUrl,
	}
	const id = await buildMcpEventSubscriptionId(key)
	await upsertMcpEventSubscription({
		db: env.APP_DB,
		env,
		id,
		key,
		secret,
		existing: null,
		refreshBefore: new Date(now.getTime() + 60 * 60 * 1000),
		verifiedAt: now.toISOString(),
		now,
	})
	return id
}

function message(
	overrides: Partial<PackageEventsDispatchQueueMessage> = {},
): PackageEventsDispatchQueueMessage {
	return {
		userId: stableUserId,
		topic,
		idempotencyKey: 'discord:message-create:123',
		payload: { messageId: '123', channelId: '456' },
		source: { packageId: 'pkg-gateway', kodyId: 'discord-gateway' },
		invokeDepth: 1,
		mcp: true,
		emittedAt,
		lineage: sessionRequestLineage('stable-user-1'),
		...overrides,
	}
}

function expectedSignature(webhook: ReceivedWebhook) {
	const key = Buffer.from(secret.slice('whsec_'.length), 'base64')
	return `v1,${createHmac('sha256', key)
		.update(
			`${webhook.headers['webhook-id']}.${webhook.headers['webhook-timestamp']}.${webhook.body}`,
		)
		.digest('base64')}`
}

test('fan-out signs one occurrence per allowed subscription and records outcomes', async () => {
	consoleWarn.mockImplementation(() => {})
	const { env } = createEnv()
	const unlimited = await subscribe(env, {
		callbackUrl: 'https://hooks.example.com/ok',
	})
	const profiled = await subscribe(env, {
		callbackUrl: 'https://hooks.example.com/flaky',
	})
	const gone = await subscribe(env, {
		callbackUrl: 'https://hooks.example.com/gone',
	})
	await subscribe(env, {
		callbackUrl: 'https://hooks.example.com/ok',
		eventName: 'other.topic',
	})

	const result = await fanOutPackageEventToMcpSubscriptions({
		env,
		baseUrl,
		message: message(),
		now,
	})
	expect(result).toEqual({
		status: 'fanned_out',
		delivered: 2,
		failed: 1,
		denied: 0,
	})

	const okWebhooks = received.filter(
		(webhook) => webhook.url === 'https://hooks.example.com/ok',
	)
	expect(okWebhooks).toHaveLength(1)
	const [okWebhook] = okWebhooks
	expect(okWebhook!.headers).toMatchObject({
		'content-type': 'application/json',
		'webhook-id': expect.stringMatching(/^evt_[0-9a-f]{32}$/),
		'webhook-timestamp': expect.stringMatching(/^\d+$/),
		'x-mcp-subscription-id': unlimited,
	})
	expect(okWebhook!.headers['webhook-signature']).toBe(
		expectedSignature(okWebhook!),
	)
	expect(JSON.parse(okWebhook!.body)).toEqual({
		eventId: okWebhook!.headers['webhook-id'],
		name: topic,
		timestamp: emittedAt,
		data: { messageId: '123', channelId: '456' },
		cursor: null,
	})

	// 503 is retried; 410 is not.
	expect(
		received.filter((webhook) => webhook.url.endsWith('/flaky')),
	).toHaveLength(2)
	expect(
		received.filter((webhook) => webhook.url.endsWith('/gone')),
	).toHaveLength(1)
	const eventIds = new Set(
		received.map((webhook) => webhook.headers['webhook-id']),
	)
	expect(eventIds.size).toBe(1)

	const read = (id: string) =>
		getMcpEventSubscription({ db: env.APP_DB, userId: stableUserId, id })
	await expect(read(unlimited)).resolves.toMatchObject({
		lastDeliveryAt: expect.any(String),
		lastError: null,
	})
	await expect(read(profiled)).resolves.toMatchObject({
		lastDeliveryAt: expect.any(String),
		lastError: null,
	})
	await expect(read(gone)).resolves.toMatchObject({
		lastDeliveryAt: null,
		lastError: 'http_4xx',
		active: true,
	})
	expect(consoleWarn).toHaveBeenCalledWith(
		'mcp-event-delivery-failed',
		expect.objectContaining({
			subscriptionId: gone,
			topic,
			error: 'http_4xx',
			attempts: 1,
		}),
	)
})

test('events from distinct personal org IDs reach only their owning person', async () => {
	const { sqlite, env } = createEnv()
	const orgId = ownerIdFromStored('org-personal-1')
	sqlite.exec(`
		INSERT INTO orgs (id, slug, plan, created_at, updated_at)
		VALUES ('${orgId}', 'one-personal', 'free', '${now.toISOString()}', '${now.toISOString()}');
		INSERT INTO org_memberships (org_id, user_id, role, created_at)
		VALUES ('${orgId}', '${stableUserId}', 'owner', '${now.toISOString()}');
		UPDATE users SET personal_org_id = '${orgId}' WHERE id = 1;
	`)
	const id = await subscribe(env, {
		callbackUrl: 'https://hooks.example.com/ok',
	})

	await expect(
		fanOutPackageEventToMcpSubscriptions({
			env,
			baseUrl,
			message: message({ userId: orgId }),
			now,
		}),
	).resolves.toEqual({
		status: 'fanned_out',
		delivered: 1,
		failed: 0,
		denied: 0,
	})
	expect(received).toHaveLength(1)
	expect(received[0]?.headers['x-mcp-subscription-id']).toBe(id)
	await expect(
		getMcpEventSubscription({ db: env.APP_DB, userId: stableUserId, id }),
	).resolves.toMatchObject({
		lastDeliveryAt: expect.any(String),
		lastError: null,
	})

	// A former equal-ID org must no longer reach the person's subscription.
	await expect(
		fanOutPackageEventToMcpSubscriptions({
			env,
			baseUrl,
			message: message(),
			now,
		}),
	).resolves.toMatchObject({ status: 'no_subscriptions' })
	expect(received).toHaveLength(1)
})

function seedTeam(
	sqlite: DatabaseSync,
	orgId: string,
	members: Array<string>,
	packageId: string,
) {
	sqlite
		.prepare(`INSERT INTO orgs (id, slug, created_at, updated_at)
		VALUES (?, ?, ?, ?)`)
		.run(orgId, orgId, emittedAt, emittedAt)
	sqlite
		.prepare(`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
		VALUES (?, ?, ?, 'events', '', ?)`)
		.run(packageId, orgId, `@${orgId}/events`, `source-${packageId}`)
	for (const userId of members) {
		sqlite
			.prepare(`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			VALUES (?, ?, 'member', ?)`)
			.run(orgId, userId, emittedAt)
	}
}

function grantTeamPackageRead(
	sqlite: DatabaseSync,
	orgId: string,
	packageId: string,
	member: string,
) {
	const id = `${orgId}-${member}`
	sqlite
		.prepare(`INSERT INTO grants (
		id, org_id, resource_type, resource_id, subject_type, subject_id,
		preset, created_by_user_id, created_at, updated_at
	) VALUES (?, ?, 'package', ?, 'user', ?, 'read', ?, ?, ?)`)
		.run(id, orgId, packageId, member, stableUserId, emittedAt, emittedAt)
	sqlite
		.prepare(`INSERT INTO grant_permissions (grant_id, permission)
		VALUES (?, 'package:read')`)
		.run(id)
	return id
}

test('team fan-out delivers a private package only to current members with read access and the flag in that org', async () => {
	const { sqlite, env } = createEnv()
	const orgId = ownerIdFromStored('team-events')
	const otherOrgId = ownerIdFromStored('team-other')
	const read = ownerIdFromStored('person-reader')
	const noRead = ownerIdFromStored('person-no-read')
	const removed = ownerIdFromStored('person-removed')
	const flagOff = ownerIdFromStored('person-flag-off')
	const packageId = 'team-source'
	const people = [read, noRead, removed, flagOff]
	for (const person of people) {
		sqlite
			.prepare(`INSERT INTO users (username, email, stable_user_id, password_hash)
			VALUES (?, ?, ?, 'x')`)
			.run(person, `${person}@example.com`, person)
	}
	seedTeam(sqlite, orgId, people, packageId)
	seedTeam(sqlite, otherOrgId, [read], 'other-source')
	sqlite
		.prepare(`INSERT INTO feature_flag_org_overrides (flag_key, org_id, enabled)
		VALUES ('mcp-events-extension', ?, 1), ('mcp-events-extension', ?, 1)`)
		.run(orgId, otherOrgId)
	sqlite
		.prepare(`INSERT INTO feature_flag_user_overrides (flag_key, user_id, enabled)
		SELECT 'mcp-events-extension', id, 0 FROM users WHERE stable_user_id = ?`)
		.run(flagOff)
	const grantId = grantTeamPackageRead(sqlite, orgId, packageId, read)
	grantTeamPackageRead(sqlite, orgId, packageId, removed)
	grantTeamPackageRead(sqlite, orgId, packageId, flagOff)
	grantTeamPackageRead(sqlite, otherOrgId, 'other-source', read)

	const callbackUrl = 'https://hooks.example.com/ok'
	const [readerId] = await Promise.all(
		people.map((userId) =>
			subscribe(env, { callbackUrl, userId, teamOrgId: orgId }),
		),
	)
	const otherId = await subscribe(env, {
		callbackUrl,
		userId: read,
		teamOrgId: otherOrgId,
	})
	await subscribe(env, { callbackUrl, userId: read })
	sqlite
		.prepare(
			`UPDATE org_memberships SET deleted_at = ? WHERE org_id = ? AND user_id = ?`,
		)
		.run(emittedAt, orgId, removed)
	const emit = (userId: typeof orgId, packageId: string) =>
		fanOutPackageEventToMcpSubscriptions({
			env,
			baseUrl,
			now,
			message: message({ userId, source: { packageId, kodyId: 'events' } }),
		})

	await expect(emit(orgId, packageId)).resolves.toMatchObject({
		delivered: 1,
		denied: 2,
	})
	expect(received.map((item) => item.headers['x-mcp-subscription-id'])).toEqual(
		[readerId],
	)
	await expect(emit(otherOrgId, 'other-source')).resolves.toMatchObject({
		delivered: 1,
		denied: 0,
	})
	expect(received.map((item) => item.headers['x-mcp-subscription-id'])).toEqual(
		[readerId, otherId],
	)

	await env.APP_DB.batch([
		env.APP_DB.prepare(`UPDATE grants SET deleted_at = ? WHERE id = ?`).bind(
			emittedAt,
			grantId,
		),
		env.APP_DB.prepare(
			`UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?`,
		).bind(orgId),
	])
	await expect(emit(orgId, packageId)).resolves.toMatchObject({
		delivered: 0,
		denied: 3,
	})
	expect(received).toHaveLength(2)
})

test('team fan-out skips subscriptions removed during authorization', async () => {
	const { sqlite, env } = createEnv()
	const orgId = ownerIdFromStored('team-events')
	const packageId = 'team-source'
	seedTeam(sqlite, orgId, [stableUserId], packageId)
	grantTeamPackageRead(sqlite, orgId, packageId, stableUserId)
	const [removed, kept] = await Promise.all([
		subscribe(env, {
			callbackUrl: 'https://hooks.example.com/ok',
			oauthClientId: 'removed',
			teamOrgId: orgId,
		}),
		subscribe(env, {
			callbackUrl: 'https://hooks.example.com/ok',
			oauthClientId: 'kept',
			teamOrgId: orgId,
		}),
	])
	const db = env.APP_DB
	const racingDb = {
		...db,
		batch: db.batch.bind(db),
		prepare(query: string) {
			if (query.includes('FROM feature_flag_user_overrides')) {
				sqlite
					.prepare('DELETE FROM mcp_event_subscriptions WHERE id = ?')
					.run(removed)
			}
			return db.prepare(query)
		},
	} as D1Database
	await expect(
		fanOutPackageEventToMcpSubscriptions({
			env: { ...env, APP_DB: racingDb },
			baseUrl,
			now,
			message: message({
				userId: orgId,
				source: { packageId, kodyId: 'events' },
			}),
		}),
	).resolves.toEqual({
		status: 'fanned_out',
		delivered: 1,
		failed: 0,
		denied: 1,
	})
	expect(received.map((item) => item.headers['x-mcp-subscription-id'])).toEqual(
		[kept],
	)
})

test('team fan-out pages by subscription id and warns at the per-event candidate limit', async () => {
	consoleWarn.mockImplementation(() => {})
	const { sqlite, env } = createEnv()
	const orgId = ownerIdFromStored('team-limit')
	const packageId = 'team-source'
	seedTeam(sqlite, orgId, [stableUserId], packageId)
	grantTeamPackageRead(sqlite, orgId, packageId, stableUserId)
	const ids = await Promise.all(
		Array.from({ length: mcpEventTeamCandidateLimit + 1 }, (_, i) =>
			subscribe(env, {
				teamOrgId: orgId,
				callbackUrl: `https://hooks.example.com/ok?callback=${i}`,
			}),
		),
	)
	await expect(
		fanOutPackageEventToMcpSubscriptions({
			env,
			baseUrl,
			now,
			message: message({
				userId: orgId,
				source: { packageId, kodyId: 'events' },
			}),
		}),
	).resolves.toMatchObject({ delivered: mcpEventTeamCandidateLimit, failed: 0 })
	expect(
		received.map((item) => item.headers['x-mcp-subscription-id']).sort(),
	).toEqual(ids.sort().slice(0, mcpEventTeamCandidateLimit))
	expect(consoleWarn).toHaveBeenCalledWith('mcp-event-team-fan-out-limit', {
		packageId,
		limit: mcpEventTeamCandidateLimit,
	})
})

test('queue redelivery re-sends with the same webhook-id for receiver dedupe', async () => {
	const { env } = createEnv()
	await subscribe(env, { callbackUrl: 'https://hooks.example.com/ok' })
	await fanOutPackageEventToMcpSubscriptions({
		env,
		baseUrl,
		message: message(),
		now,
	})
	await fanOutPackageEventToMcpSubscriptions({
		env,
		baseUrl,
		message: message(),
		now,
	})
	await fanOutPackageEventToMcpSubscriptions({
		env,
		baseUrl,
		message: message({ idempotencyKey: 'discord:message-create:456' }),
		now,
	})
	const ids = received.map((webhook) => webhook.headers['webhook-id'])
	expect(ids).toHaveLength(3)
	expect(ids[0]).toBe(ids[1])
	expect(ids[2]).not.toBe(ids[0])
})

test('fan-out is a no-op without mcp: true, without subscriptions, or with the flag off', async () => {
	const { env } = createEnv()
	await expect(
		fanOutPackageEventToMcpSubscriptions({
			env,
			baseUrl,
			message: message({ mcp: undefined }),
			now,
		}),
	).resolves.toMatchObject({ status: 'skipped_not_mcp' })
	await expect(
		fanOutPackageEventToMcpSubscriptions({
			env,
			baseUrl,
			message: message(),
			now,
		}),
	).resolves.toMatchObject({ status: 'no_subscriptions' })

	const flagOff = createEnv({ flagEnabled: false }).env
	await subscribe(flagOff, { callbackUrl: 'https://hooks.example.com/ok' })
	await expect(
		fanOutPackageEventToMcpSubscriptions({
			env: flagOff,
			baseUrl,
			message: message(),
			now,
		}),
	).resolves.toEqual({
		status: 'skipped_flag_off',
		delivered: 0,
		failed: 0,
		denied: 0,
	})

	const expiredEnv = createEnv().env
	await subscribe(expiredEnv, { callbackUrl: 'https://hooks.example.com/ok' })
	await expect(
		fanOutPackageEventToMcpSubscriptions({
			env: expiredEnv,
			baseUrl,
			message: message(),
			now: new Date(now.getTime() + 2 * 60 * 60 * 1000),
		}),
	).resolves.toMatchObject({ status: 'no_subscriptions' })
	expect(received).toHaveLength(0)
})

test('fan-out skips when the live package no longer declares mcp: true', async () => {
	const { env } = createEnv()
	await subscribe(env, { callbackUrl: 'https://hooks.example.com/ok' })
	liveMcpMocks.stillExposes = false
	await expect(
		fanOutPackageEventToMcpSubscriptions({
			env,
			baseUrl,
			message: message(),
			now,
		}),
	).resolves.toMatchObject({ status: 'skipped_not_mcp', delivered: 0 })
	expect(received).toHaveLength(0)
})

test('fan-out denies subscriptions whose owned OAuth client was revoked', async () => {
	const { sqlite, env } = createEnv()
	await subscribe(env, { callbackUrl: 'https://hooks.example.com/ok' })
	await subscribe(env, {
		callbackUrl: 'https://hooks.example.com/ok',
		oauthClientId: 'client-revoked',
	})
	sqlite.exec(`
		INSERT INTO user_mcp_oauth_clients
			(id, user_id, client_id, label, redirect_uris_json, created_at, revoked_at)
		VALUES
			('owned-live', 1, 'client-a', 'Live', '[]', '${now.toISOString()}', NULL),
			('owned-revoked', 1, 'client-revoked', 'Revoked', '[]', '${now.toISOString()}', '${now.toISOString()}');
	`)
	await expect(
		fanOutPackageEventToMcpSubscriptions({
			env,
			baseUrl,
			message: message(),
			now,
		}),
	).resolves.toEqual({
		status: 'fanned_out',
		delivered: 1,
		failed: 0,
		denied: 1,
	})
	expect(received).toHaveLength(1)
})

test('fan-out skips subscriptions deleted after earlier delivery chunks started', async () => {
	const { sqlite, env } = createEnv()
	const ids = await Promise.all(
		Array.from({ length: 6 }, (_, index) =>
			subscribe(env, {
				callbackUrl: 'https://hooks.example.com/ok',
				oauthClientId: `client-${index}`,
			}),
		),
	)
	const lastId = [...ids].sort().at(-1)
	network.use(
		http.post('https://hooks.example.com/ok', async ({ request }) => {
			await record(request)
			sqlite
				.prepare(`DELETE FROM mcp_event_subscriptions WHERE id = ?`)
				.run(lastId!)
			return new HttpResponse(null, { status: 204 })
		}),
	)
	await expect(
		fanOutPackageEventToMcpSubscriptions({
			env,
			baseUrl,
			message: message(),
			now,
		}),
	).resolves.toEqual({
		status: 'fanned_out',
		delivered: 5,
		failed: 0,
		denied: 1,
	})
	expect(
		received.map((webhook) => webhook.headers['x-mcp-subscription-id']),
	).not.toContain(lastId)
})

test('a failed liveness read fails only its chunk; later chunks still deliver', async () => {
	const { env } = createEnv()
	consoleWarn.mockImplementation(() => {})
	await Promise.all(
		Array.from({ length: 6 }, (_, index) =>
			subscribe(env, {
				callbackUrl: 'https://hooks.example.com/ok',
				oauthClientId: `client-${index}`,
			}),
		),
	)
	const db = env.APP_DB
	let livenessReads = 0
	const flakyDb = {
		...db,
		batch: db.batch.bind(db),
		prepare(query: string) {
			if (query.includes('AND id IN (') && ++livenessReads === 1) {
				throw new Error('D1 unavailable')
			}
			return db.prepare(query)
		},
	} as D1Database
	await expect(
		fanOutPackageEventToMcpSubscriptions({
			env: { ...env, APP_DB: flakyDb },
			baseUrl,
			message: message(),
			now,
		}),
	).resolves.toEqual({
		status: 'fanned_out',
		delivered: 1,
		failed: 5,
		denied: 0,
	})
	expect(consoleWarn).toHaveBeenCalledWith(
		'mcp-event-delivery-failed',
		expect.objectContaining({ error: expect.any(Error) }),
	)
})
