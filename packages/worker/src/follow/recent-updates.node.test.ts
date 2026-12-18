import { DatabaseSync } from 'node:sqlite'
import { expect, onTestFinished, test, vi } from 'vitest'
import * as packageSubscriptions from '#worker/package-invocations/admin-package-subscriptions.ts'
import * as packageInvocations from '#worker/package-invocations/service.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { silenceExpectedConsoleErrors } from '#worker/test-support/console-spies.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { followRecentUpdatesPerFollow } from '#universal/follows.ts'
import * as followAccess from './access.ts'
import { mergeFollowPushWindow } from './coalesce.ts'
import { deliverFollowRecords, type FollowDeliveryHooks } from './deliver.ts'
import { runFollowMaintenance } from './maintenance.ts'
import { recordFollowDefaultBranchPush } from './push-ingress.ts'
import * as followRepo from './repo.ts'
import {
	completeFollowPushPendingIfUnchanged,
	deleteFollowForOrg,
	ensureFollowTables,
	getFollowByTarget,
	getFollowForOrg,
	getFollowPushPending,
	insertFollow,
	insertFollowRecentUpdate,
	listFollowRecentUpdates,
	pauseFollow,
	resumeFollow,
	retargetFollowCreator,
	setFollowEvents,
	upsertFollowPushPending,
} from './repo.ts'
import type { FollowPushPending, FollowRecord } from './types.ts'

const orgA = 'org-a'
const orgB = 'org-b'
const now = new Date('2026-10-15T12:00:00.000Z')

const target = {
	kind: 'package' as const,
	ownerId: 'org-owner',
	id: 'pkg-1',
	name: '@ada/notes',
	isPrivate: false,
}

function record(id: string, followerOrgId: string): FollowRecord {
	return {
		id,
		followerOrgId,
		creatorUserId: `user-${followerOrgId}`,
		creatorProfileId: null,
		targetKind: 'package',
		targetOwnerId: 'org-owner',
		targetId: 'pkg-1',
		targetName: '@ada/notes',
		status: 'active',
		pausedAt: null,
		pausedReason: null,
		publishedEnabled: true,
		pushedEnabled: true,
		lastDeliverySkipReason: null,
		lastDeliverySkipAt: null,
		createdAt: '2026-10-15T00:00:00.000Z',
		updatedAt: '2026-10-15T00:00:00.000Z',
	}
}

async function seed() {
	const db = createD1FromSqlite(new DatabaseSync(':memory:'))
	await ensureFollowTables(db)
	for (const [id, org] of [
		['follow-a', orgA],
		['follow-b', orgB],
	] as const) {
		await insertFollow(db, {
			id,
			followerOrgId: org,
			creatorUserId: `user-${org}`,
			targetKind: 'package',
			targetOwnerId: 'org-owner',
			targetId: 'pkg-1',
			targetName: '@ada/notes',
			createdAt: '2026-10-15T00:00:00.000Z',
		})
	}
	return db
}

const subscriber = {
	savedPackage: { id: 'subscriber-1', userId: orgA } as SavedPackageRecord,
	subscription: {
		topic: 'follow.published',
		handler: './src/on-follow.ts',
		description: null,
		filters: null,
	},
}

function hooks(overrides: Partial<FollowDeliveryHooks> = {}) {
	return {
		loadTarget: async () => target,
		resolveAccess: async () => ({ canCreate: true, canPush: true }),
		loadSubscriptions: async () => [],
		invoke: vi.fn(async () => ({ status: 200, body: { ok: true } })),
		...overrides,
	} satisfies FollowDeliveryHooks
}

const published = {
	previousCommit: 'old0000',
	publishedCommit: 'new1234567890',
	publishedAt: '2026-10-15T11:59:00.000Z',
}

async function deliverPublished(
	db: D1Database,
	deliveryHooks: FollowDeliveryHooks,
	follows = [record('follow-a', orgA)],
) {
	await deliverFollowRecords({
		env: { APP_DB: db } as Env,
		follows,
		now,
		published,
		hooks: deliveryHooks,
	})
}

test('an event no package handles is stored as a recent update', async () => {
	const db = await seed()
	await deliverPublished(db, hooks())
	const updates = await listFollowRecentUpdates(db, {
		followerOrgId: orgA,
		limit: 10,
	})
	expect(updates).toEqual([
		{
			id: expect.any(String),
			followId: 'follow-a',
			targetName: '@ada/notes',
			targetKind: 'package',
			occurredAt: published.publishedAt,
			detail: {
				event: 'published',
				publishedCommit: published.publishedCommit,
				previousCommit: published.previousCommit,
			},
		},
	])
})

test('a handled event keeps today’s delivery and stores no recent update', async () => {
	const db = await seed()
	const deliveryHooks = hooks({ loadSubscriptions: async () => [subscriber] })
	await deliverPublished(db, deliveryHooks)
	expect(deliveryHooks.invoke).toHaveBeenCalledTimes(1)
	expect(
		await listFollowRecentUpdates(db, { followerOrgId: orgA, limit: 10 }),
	).toEqual([])
})

test('a subscription with no on enablement counts as unhandled', async () => {
	const db = await seed()
	await deliverPublished(
		db,
		hooks({
			loadSubscriptions: async () => [subscriber],
			invoke: vi.fn(async () => ({
				status: 202,
				body: { ok: true, skipped: { reason: 'no_enablement_on' } },
			})),
		}),
	)
	expect(
		await listFollowRecentUpdates(db, { followerOrgId: orgA, limit: 10 }),
	).toHaveLength(1)
})

test('zero credits and failed handlers store no recent update', async () => {
	silenceExpectedConsoleErrors([
		'follow-subscription-invoke-failed',
		'follow-subscription-discovery-failed',
	])
	const db = await seed()
	await deliverPublished(
		db,
		hooks({
			loadSubscriptions: async () => [subscriber],
			invoke: vi.fn(async () => ({ status: 429, body: {} })),
		}),
	)
	await deliverPublished(
		db,
		hooks({
			loadSubscriptions: async () => [subscriber],
			invoke: vi.fn(async () => {
				throw new Error('handler crashed')
			}),
		}),
	)
	await deliverPublished(
		db,
		hooks({
			loadSubscriptions: async () => {
				throw new Error('discovery failed')
			},
		}),
	)
	expect(
		await listFollowRecentUpdates(db, { followerOrgId: orgA, limit: 10 }),
	).toEqual([])
	const row = await getFollowByTarget(db, {
		followerOrgId: orgA,
		targetKind: 'package',
		targetId: 'pkg-1',
	})
	expect(row?.lastDeliverySkipReason).toBe('zero_credits')
})

test('incomplete discovery and filtered-out handlers store no recent update', async () => {
	silenceExpectedConsoleErrors(['follow-subscription-discovery-incomplete'])
	const db = await seed()
	const incomplete = hooks({
		loadSubscriptions: async () => ({
			subscriptions: [],
			discoveryErrors: [new Error('manifest unavailable')],
		}),
	})
	await deliverPublished(db, incomplete)
	const filtered = hooks({
		loadSubscriptions: async () => [
			{
				...subscriber,
				subscription: {
					...subscriber.subscription,
					filters: { name: '@someone/else' },
				},
			},
		],
	})
	await deliverPublished(db, filtered)
	expect(filtered.invoke).not.toHaveBeenCalled()
	expect(
		await listFollowRecentUpdates(db, { followerOrgId: orgA, limit: 10 }),
	).toEqual([])
})

test('lost access pauses the follow and records nothing', async () => {
	const db = await seed()
	const loadSubscriptions = vi.fn(async () => [])
	await deliverPublished(
		db,
		hooks({
			resolveAccess: async () => ({ canCreate: false, canPush: false }),
			loadSubscriptions,
		}),
	)
	await deliverPublished(db, hooks({ loadTarget: async () => null }), [
		record('follow-b', orgB),
	])
	expect(loadSubscriptions).not.toHaveBeenCalled()
	for (const org of [orgA, orgB]) {
		expect(
			await listFollowRecentUpdates(db, { followerOrgId: org, limit: 10 }),
		).toEqual([])
		const row = await getFollowByTarget(db, {
			followerOrgId: org,
			targetKind: 'package',
			targetId: 'pkg-1',
		})
		expect(row?.status).toBe('paused')
	}
})

test('an old delivery cannot pause a follow retargeted during the lookup', async () => {
	const db = await seed()
	const follow = record('follow-a', orgA)
	await deliverPublished(
		db,
		hooks({
			resolveAccess: async () => {
				await retargetFollowCreator(db, {
					id: follow.id,
					creatorUserId: 'new-creator',
					creatorProfileId: 'new-profile',
					updatedAt: follow.updatedAt,
				})
				return { canCreate: false, canPush: false }
			},
		}),
	)
	expect(
		await getFollowForOrg(db, { id: follow.id, followerOrgId: orgA }),
	).toMatchObject({
		status: 'active',
		pausedReason: null,
		creatorUserId: 'new-creator',
		creatorProfileId: 'new-profile',
	})
})

test('a delayed missing-target result cannot undo a same-tick pause and resume', async () => {
	const db = await seed()
	const follow = record('follow-a', orgA)
	await deliverPublished(
		db,
		hooks({
			loadTarget: async () => {
				await pauseFollow(db, {
					follow,
					pausedAt: follow.updatedAt,
					reason: 'target_missing',
				})
				const resumed = await resumeFollow(db, follow)
				if (!resumed) throw new Error('Expected the follow to resume')
				return null
			},
		}),
	)
	expect(
		await getFollowForOrg(db, { id: follow.id, followerOrgId: orgA }),
	).toMatchObject({
		status: 'active',
		pausedReason: null,
	})
})

async function pauseAndResume(db: D1Database, follow: FollowRecord) {
	await pauseFollow(db, {
		follow,
		pausedAt: follow.updatedAt,
		reason: 'target_missing',
	})
	if (!(await resumeFollow(db, follow)))
		throw new Error('Expected the follow to resume')
}

test.each([1, 2])(
	'a delayed credit skip with %i registered handlers cannot modify a resumed follow or continue dispatch',
	async (count) => {
		const db = await seed()
		const follow = record('follow-a', orgA)
		const invoke = vi.fn(async () => {
			await pauseAndResume(db, follow)
			return { status: 429, body: {} }
		})
		await deliverPublished(
			db,
			hooks({
				loadSubscriptions: async () =>
					[
						subscriber,
						{
							...subscriber,
							savedPackage: { ...subscriber.savedPackage, id: 'subscriber-2' },
						},
					].slice(0, count),
				invoke,
			}),
		)
		expect(invoke).toHaveBeenCalledOnce()
		expect(await getFollowForOrg(db, follow)).toMatchObject({
			status: 'active',
			lastDeliverySkipReason: null,
			lastDeliverySkipAt: null,
		})
	},
)

function changeEvents(
	db: D1Database,
	publishedEnabled: boolean,
	pushedEnabled: boolean,
) {
	return setFollowEvents(db, {
		id: 'follow-a',
		publishedEnabled,
		pushedEnabled,
		updatedAt: now.toISOString(),
	})
}

test.each(['recent', 'handled', 'zero_credits'])(
	'changing only pushes preserves a publication during discovery (%s)',
	async (result) => {
		const db = await seed()
		const invoke = vi.fn(async () => ({
			status: result === 'zero_credits' ? 429 : 200,
			body: {},
		}))
		await deliverPublished(
			db,
			hooks({
				loadSubscriptions: async () => {
					await changeEvents(db, true, false)
					await changeEvents(db, true, true)
					return result === 'recent' ? [] : [subscriber]
				},
				invoke,
			}),
		)
		expect(invoke).toHaveBeenCalledTimes(result === 'recent' ? 0 : 1)
		expect(
			await listFollowRecentUpdates(db, { followerOrgId: orgA, limit: 10 }),
		).toHaveLength(result === 'recent' ? 1 : 0)
		expect(await getFollowForOrg(db, record('follow-a', orgA))).toMatchObject({
			lastDeliverySkipReason: result === 'zero_credits' ? 'zero_credits' : null,
		})
	},
)

test.each(['pause', 'retarget', 'disable'])(
	'a %s between push edits invalidates an in-flight publication',
	async (change) => {
		const db = await seed()
		await changeEvents(db, true, false)
		const follow = (await getFollowForOrg(db, record('follow-a', orgA)))!
		const deliveryHooks = hooks({
			loadSubscriptions: async () => {
				await changeEvents(db, true, true)
				if (change === 'pause') {
					await pauseAndResume(db, (await getFollowForOrg(db, follow))!)
				} else if (change === 'retarget') {
					await retargetFollowCreator(db, { ...follow, creatorUserId: 'other' })
				} else {
					await changeEvents(db, false, true)
					await changeEvents(db, true, true)
				}
				await changeEvents(db, true, false)
				return [subscriber]
			},
		})
		await deliverPublished(db, deliveryHooks, [follow])
		expect(deliveryHooks.invoke).not.toHaveBeenCalled()
	},
)

test('a Recent write finishing after a pause and resume belongs to the old follow', async () => {
	const db = await seed()
	await deliverPublished(
		db,
		hooks({
			loadSubscriptions: async () => {
				await pauseAndResume(db, record('follow-a', orgA))
				return []
			},
		}),
	)
	expect(
		await listFollowRecentUpdates(db, { followerOrgId: orgA, limit: 10 }),
	).toEqual([])
})

test('a push the follower cannot read is not recorded', async () => {
	const db = await seed()
	await deliverFollowRecords({
		env: { APP_DB: db } as Env,
		follows: [record('follow-a', orgA)],
		now,
		pushed: pushWindow(),
		hooks: hooks({
			resolveAccess: async () => ({ canCreate: true, canPush: false }),
		}),
	})
	expect(
		await listFollowRecentUpdates(db, { followerOrgId: orgA, limit: 10 }),
	).toEqual([])
})

test('recent updates stay inside the follower org', async () => {
	const db = await seed()
	await deliverPublished(db, hooks())
	expect(
		await listFollowRecentUpdates(db, { followerOrgId: orgB, limit: 10 }),
	).toEqual([])
	expect(
		await listFollowRecentUpdates(db, {
			followerOrgId: orgB,
			followId: 'follow-a',
			limit: 10,
		}),
	).toEqual([])
	// A row claiming another org's follow is never stored.
	expect(
		await insertFollowRecentUpdate(db, {
			id: 'forged',
			followerOrgId: orgB,
			followId: 'follow-a',
			dedupeKey: 'published:x',
			detail: {
				event: 'published',
				publishedCommit: 'x',
				previousCommit: null,
			},
			occurredAt: now.toISOString(),
			createdAt: now.toISOString(),
		}),
	).toBe(false)
	expect(
		await listFollowRecentUpdates(db, { followerOrgId: orgA, limit: 10 }),
	).toHaveLength(1)
	// Org B unfollowing by id cannot remove org A's updates.
	await deleteFollowForOrg(db, { followerOrgId: orgB, id: 'follow-a' })
	expect(
		await listFollowRecentUpdates(db, { followerOrgId: orgA, limit: 10 }),
	).toHaveLength(1)
})

test('each follow keeps only its newest recent updates', async () => {
	const db = await seed()
	const extra = 5
	for (let index = 0; index < followRecentUpdatesPerFollow + extra; index++) {
		const at = new Date(now.getTime() + index * 1000).toISOString()
		await insertFollowRecentUpdate(db, {
			id: `update-${index}`,
			followerOrgId: orgA,
			followId: 'follow-a',
			dedupeKey: `published:${index}`,
			detail: {
				event: 'published',
				publishedCommit: `commit-${index}`,
				previousCommit: null,
			},
			occurredAt: at,
			createdAt: at,
		})
	}
	await insertFollowRecentUpdate(db, {
		id: 'update-b',
		followerOrgId: orgB,
		followId: 'follow-b',
		dedupeKey: 'published:b',
		detail: { event: 'published', publishedCommit: 'b', previousCommit: null },
		occurredAt: now.toISOString(),
		createdAt: now.toISOString(),
	})
	const kept = await listFollowRecentUpdates(db, {
		followerOrgId: orgA,
		limit: 100,
	})
	expect(kept).toHaveLength(followRecentUpdatesPerFollow)
	expect(kept[0]?.id).toBe(`update-${followRecentUpdatesPerFollow + extra - 1}`)
	expect(kept.at(-1)?.id).toBe(`update-${extra}`)
	expect(
		await listFollowRecentUpdates(db, { followerOrgId: orgB, limit: 100 }),
	).toHaveLength(1)
})

test('maintenance drops expired updates and updates of deleted follows', async () => {
	const db = await seed()
	const old = '2026-09-01T00:00:00.000Z'
	await insertFollowRecentUpdate(db, {
		id: 'expired',
		followerOrgId: orgA,
		followId: 'follow-a',
		dedupeKey: 'published:old',
		detail: {
			event: 'published',
			publishedCommit: 'old',
			previousCommit: null,
		},
		occurredAt: old,
		createdAt: old,
	})
	await insertFollowRecentUpdate(db, {
		id: 'fresh',
		followerOrgId: orgA,
		followId: 'follow-a',
		dedupeKey: 'published:new',
		detail: {
			event: 'published',
			publishedCommit: 'new',
			previousCommit: null,
		},
		occurredAt: now.toISOString(),
		createdAt: now.toISOString(),
	})
	await insertFollowRecentUpdate(db, {
		id: 'orphan',
		followerOrgId: orgB,
		followId: 'follow-b',
		dedupeKey: 'published:b',
		detail: { event: 'published', publishedCommit: 'b', previousCommit: null },
		occurredAt: now.toISOString(),
		createdAt: now.toISOString(),
	})
	await db.prepare(`DELETE FROM follows WHERE id = 'follow-b'`).run()
	expect(
		await db
			.prepare("SELECT id FROM follow_recent_updates WHERE id='orphan'")
			.first(),
	).toBeNull()
	const result = await runFollowMaintenance({
		env: { APP_DB: db } as Env,
		now,
	})
	expect(result.recentUpdatesDeleted).toBe(1)
	const remaining = await db
		.prepare(`SELECT id FROM follow_recent_updates ORDER BY id`)
		.all<{ id: string }>()
	expect(remaining.results.map((row) => row.id)).toEqual(['fresh'])
})

function pushWindow(): FollowPushPending {
	const pushes = [1, 2, 3].map((index) => ({
		before: `c${index - 1}`,
		after: `c${index}`,
		ref: 'refs/heads/main',
		commits: [
			{
				id: `c${index}`,
				message: `Commit ${index}\n\nbody`,
				message_truncated: false,
				timestamp: `2026-10-15T11:5${index}:00.000Z`,
				author: { name: 'Ada', email: 'ada@example.com' },
				committer: { name: 'Ada', email: 'ada@example.com' },
				parents: [`c${index - 1}`],
			},
		],
		totalCommitsCount: 1,
		at: `2026-10-15T11:5${index}:00.000Z`,
	}))
	let pending: FollowPushPending | null = null
	for (const incoming of pushes) {
		const merged = mergeFollowPushWindow({
			targetKind: 'package',
			targetId: 'pkg-1',
			existing: pending,
			incoming,
			now: new Date(incoming.at),
		})
		pending = merged.pending
	}
	if (!pending) throw new Error('expected a push window')
	return pending
}

test('a coalesced push window is one recent update, even when flushed twice', async () => {
	const db = await seed()
	const pending = pushWindow()
	expect(pending.totalCommitsCount).toBe(3)
	for (let attempt = 0; attempt < 2; attempt++) {
		await deliverFollowRecords({
			env: { APP_DB: db } as Env,
			follows: [record('follow-a', orgA)],
			now,
			pushed: pending,
			hooks: hooks(),
		})
	}
	const updates = await listFollowRecentUpdates(db, {
		followerOrgId: orgA,
		limit: 10,
	})
	expect(updates).toHaveLength(1)
	expect(updates[0]?.detail).toEqual({
		event: 'pushed',
		ref: 'refs/heads/main',
		afterCommit: 'c3',
		totalCommits: 3,
		latestMessage: 'Commit 3\n\nbody',
	})
})

test('a subscription sees the same push payload and key on retry, independent of buffered commits', async () => {
	const db = await seed()
	const pending = pushWindow()
	const calls: Array<{ idempotencyKey: string; params: unknown }> = []
	const deliveryHooks = hooks({
		loadSubscriptions: async () => [
			{
				...subscriber,
				subscription: { ...subscriber.subscription, topic: 'follow.pushed' },
			},
		],
		invoke: async ({ idempotencyKey, params }) => {
			calls.push({ idempotencyKey, params })
			return { status: 200, body: {} }
		},
	})
	const deliver = (pushed: FollowPushPending) =>
		deliverFollowRecords({
			env: { APP_DB: db } as Env,
			follows: [record('follow-a', orgA)],
			now,
			pushed,
			hooks: deliveryHooks,
		})
	const successor = {
		...pending,
		windowStartedAt: now.toISOString(),
		afterCommit: 'c4',
	}
	await deliver(pending)
	await deliver({ ...pending, revision: 1, successor })
	await deliver(successor)
	expect(calls).toHaveLength(3)
	expect(calls[1]).toEqual(calls[0])
	expect(calls[0]?.idempotencyKey).toBe(
		`follow-pushed:follow-a:${pending.windowStartedAt}:c3:subscriber-1`,
	)
	expect(calls[2]?.idempotencyKey).not.toBe(calls[0]?.idempotencyKey)
})

function receivePush(db: D1Database, index: number, received: Date) {
	const timestamp = received.toISOString()
	const before = `c${index - 1}`
	const after = `c${index}`
	return recordFollowDefaultBranchPush({
		env: { APP_DB: db } as Env,
		source: {
			entity_kind: target.kind,
			entity_id: target.id,
		} as EntitySourceRow,
		now: received,
		event: {
			type: 'cf.artifacts.repo.pushed',
			source: { type: 'artifacts', namespace: 'ns', repoName: 'notes' },
			payload: {
				ref: 'refs/heads/main',
				before,
				after,
				commits: [
					{
						id: after,
						message: `Commit ${index}`,
						messageTruncated: false,
						timestamp,
						author: { name: 'Ada', email: 'ada@example.com' },
						committer: { name: 'Ada', email: 'ada@example.com' },
						parents: [before],
					},
				],
				totalCommitsCount: 1,
				commitsTruncated: false,
			},
			metadata: {
				accountId: 'acct',
				eventSubscriptionId: 'sub',
				eventSchemaVersion: 1,
				eventTimestamp: timestamp,
			},
		},
	})
}

async function seedExpiringPush() {
	vi.useFakeTimers({ now, toFake: ['Date'] })
	onTestFinished(() => {
		vi.useRealTimers()
	})
	const db = await seed()
	const pending = pushWindow()
	await upsertFollowPushPending(db, pending, null)
	const targetLookup = vi
		.spyOn(followAccess, 'loadFollowTargetSnapshot')
		.mockResolvedValue(target)
	const deliveryAccess = vi
		.spyOn(followAccess, 'resolveFollowDeliveryAccess')
		.mockResolvedValue({ canCreate: true, canPush: true })
	const subscriptions = vi
		.spyOn(packageSubscriptions, 'loadMatchingPackageSubscriptions')
		.mockResolvedValue({ subscriptions: [], discoveryErrors: [] })
	onTestFinished(() => {
		targetLookup.mockRestore()
		deliveryAccess.mockRestore()
		subscriptions.mockRestore()
	})
	const run = (at = now) =>
		runFollowMaintenance({ env: { APP_DB: db } as Env, now: at })
	return { db, pending, targetLookup, subscriptions, run }
}

test('ingress saves the next push before delivery and keeps a concurrent arrival on promotion', async () => {
	const { db, pending, targetLookup, run } = await seedExpiringPush()
	const observed: Array<string | null | undefined> = []
	targetLookup.mockImplementationOnce(async () => {
		observed.push(
			(await getFollowPushPending(db, pending))?.successor?.afterCommit,
		)
		await receivePush(db, 5, new Date(now.getTime() + 60_000))
		return target
	})
	await receivePush(db, 4, now)
	expect(observed).toEqual(['c4'])
	const queued = await getFollowPushPending(db, pending)
	expect(queued?.afterCommit).toBe('c5')
	expect(queued?.commits.map((c) => c.id)).toEqual(['c4', 'c5'])
	expect(queued?.successor).toBeUndefined()
	expect((await run()).flushed).toBe(0)
	// A quiet rollover promotes immediately without waiting for another tick.
	await receivePush(db, 6, new Date(now.getTime() + 300_000))
	const latest = await getFollowPushPending(db, pending)
	expect(latest?.commits.map((c) => c.id)).toEqual(['c6'])
	expect(latest?.successor).toBeUndefined()
})

test('changing published delivery keeps the open push suffix, in-flight push and buffered successor', async () => {
	const { db, pending, targetLookup, run } = await seedExpiringPush()
	const toggle = (publishedEnabled: boolean) =>
		setFollowEvents(db, {
			id: 'follow-a',
			publishedEnabled,
			pushedEnabled: true,
			updatedAt: now.toISOString(),
		})
	await toggle(false)
	await receivePush(
		db,
		4,
		new Date(Date.parse(pending.windowStartedAt) + 180_000),
	)
	targetLookup.mockImplementationOnce(async () => {
		await receivePush(db, 5, now)
		await toggle(true)
		return target
	})
	expect((await run()).flushed).toBe(1)
	expect((await run(new Date(now.getTime() + 300_000))).flushed).toBe(1)
	const updates = await listFollowRecentUpdates(db, {
		followerOrgId: orgA,
		limit: 10,
	})
	expect(updates.map((row) => row.detail)).toEqual([
		expect.objectContaining({ afterCommit: 'c5', totalCommits: 1 }),
		expect.objectContaining({ afterCommit: 'c4', totalCommits: 4 }),
	])
})

test.each(['resumed', 'replaced'])(
	'a %s follow receives only its own suffix of an open window',
	async (change) => {
		const { db, pending, run } = await seedExpiringPush()
		const first = record('follow-a', orgA)
		if (change === 'resumed') {
			await pauseAndResume(db, first)
		} else {
			await deleteFollowForOrg(db, first)
			await insertFollow(db, record('follow-replacement', orgA))
		}
		await receivePush(
			db,
			4,
			new Date(Date.parse(pending.windowStartedAt) + 180_000),
		)
		expect((await run()).flushed).toBe(1)
		for (const [org, count] of [
			[orgA, 1],
			[orgB, 4],
		] as const) {
			const updates = await listFollowRecentUpdates(db, {
				followerOrgId: org,
				limit: 10,
			})
			expect(updates.map((row) => row.detail)).toEqual([
				expect.objectContaining({ afterCommit: 'c4', totalCommits: count }),
			])
		}
		expect(
			await db
				.prepare('SELECT COUNT(*) AS n FROM follow_push_recipients')
				.first(),
		).toEqual({ n: 0 })
	},
)

test('an overlapping tick cannot dispatch the same window while a successor keeps growing', async () => {
	const { db, pending, run, targetLookup, subscriptions } =
		await seedExpiringPush()
	let nested: number | undefined
	targetLookup.mockImplementationOnce(async () => {
		nested = (await run()).flushed
		await receivePush(db, 4, now)
		await receivePush(db, 5, new Date(now.getTime() + 1))
		return target
	})
	expect((await run()).flushed).toBe(1)
	expect(nested).toBe(0)
	expect(subscriptions).toHaveBeenCalledTimes(2)
	expect(
		(await getFollowPushPending(db, pending))?.commits.map((entry) => entry.id),
	).toEqual(['c4', 'c5'])
})

test.each(['flush', 'merge'])(
	'an old worker window adopts only existing follows on its first %s',
	async (action) => {
		const { db, pending, run } = await seedExpiringPush()
		await db.prepare('DELETE FROM follow_push_pending').run()
		expect(
			await db
				.prepare('SELECT COUNT(*) AS n FROM follow_push_recipients')
				.first(),
		).toEqual({ n: 0 })
		// Older workers write only the target and the commit window.
		await db
			.prepare(`INSERT INTO follow_push_pending (
		target_kind, target_id, window_started_at, before_commit, after_commit,
		ref, commits_json, total_commits_count, updated_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
			.bind(
				pending.targetKind,
				pending.targetId,
				pending.windowStartedAt,
				pending.beforeCommit,
				pending.afterCommit,
				pending.ref,
				JSON.stringify(pending.commits),
				pending.totalCommitsCount,
				pending.updatedAt,
			)
			.run()
		await insertFollow(db, {
			...record('follow-c', 'org-c'),
			createdAt: '2026-10-15T11:53:30.000Z',
		})
		if (action === 'merge')
			await receivePush(db, 4, new Date('2026-10-15T11:54:00.000Z'))
		expect((await run()).flushed).toBe(1)
		const updates = (followerOrgId: string) =>
			listFollowRecentUpdates(db, { followerOrgId, limit: 10 })
		expect((await updates(orgA))[0]?.detail).toMatchObject({
			totalCommits: action === 'merge' ? 4 : 3,
		})
		expect((await updates('org-c')).map((row) => row.detail)).toEqual(
			action === 'merge'
				? [expect.objectContaining({ afterCommit: 'c4', totalCommits: 1 })]
				: [],
		)
	},
)

test('after a lease expires the old worker cannot save a Recent update over the new handler result', async () => {
	const { db, run, subscriptions } = await seedExpiringPush()
	await deleteFollowForOrg(db, record('follow-b', orgB))
	const invoke = vi
		.spyOn(packageInvocations, 'invokePackageSubscription')
		.mockResolvedValue({ status: 200, body: {} })
	onTestFinished(() => {
		invoke.mockRestore()
	})
	let reclaimed: number | undefined
	subscriptions.mockResolvedValue({
		subscriptions: [subscriber],
		discoveryErrors: [],
	})
	subscriptions.mockImplementationOnce(async () => {
		const later = new Date(now.getTime() + 300_001)
		vi.setSystemTime(later)
		reclaimed = (await run(later)).flushed
		return { subscriptions: [], discoveryErrors: [] }
	})
	expect((await run()).flushed).toBe(0)
	expect(reclaimed).toBe(1)
	expect(invoke).toHaveBeenCalledOnce()
	expect(
		await listFollowRecentUpdates(db, { followerOrgId: orgA, limit: 10 }),
	).toEqual([])
})

test('a credit skip on the first window keeps the same follow eligible for the buffered successor', async () => {
	const { db, run, subscriptions } = await seedExpiringPush()
	subscriptions.mockResolvedValueOnce({
		subscriptions: [subscriber],
		discoveryErrors: [],
	})
	const invoke = vi
		.spyOn(packageInvocations, 'invokePackageSubscription')
		.mockResolvedValue({ status: 429, body: {} })
	onTestFinished(() => {
		invoke.mockRestore()
	})
	await receivePush(db, 4, now)
	expect(invoke).toHaveBeenCalledOnce()
	expect((await run(new Date(now.getTime() + 300_000))).flushed).toBe(1)
	const updates = await listFollowRecentUpdates(db, {
		followerOrgId: orgA,
		limit: 10,
	})
	expect(updates.map((row) => row.detail)).toEqual([
		expect.objectContaining({ afterCommit: 'c4', totalCommits: 1 }),
	])
})

test.each([200, 429])(
	'a failed Recent write does not dispatch a completed %i recipient or newly added handlers on retry',
	async (status) => {
		const { db, run, subscriptions } = await seedExpiringPush()
		silenceExpectedConsoleErrors(['follow-recent-update-failed'])
		await db
			.prepare(`CREATE TRIGGER fail_one_recent BEFORE INSERT ON follow_recent_updates
		WHEN NEW.follow_id = 'follow-a'
		BEGIN SELECT RAISE(ABORT, 'temporary write failure'); END`)
			.run()
		const invoke = vi
			.spyOn(packageInvocations, 'invokePackageSubscription')
			.mockResolvedValue({ status, body: {} })
		onTestFinished(() => {
			invoke.mockRestore()
		})
		subscriptions.mockImplementation(async ({ userId }) => ({
			subscriptions: userId === orgB ? [subscriber] : [],
			discoveryErrors: [],
		}))
		expect((await run()).flushed).toBe(0)
		expect(invoke).toHaveBeenCalledOnce()
		if (status === 429) {
			expect(await getFollowForOrg(db, record('follow-b', orgB))).toMatchObject(
				{
					lastDeliverySkipReason: 'zero_credits',
				},
			)
		}
		await db.prepare('DROP TRIGGER fail_one_recent').run()
		await insertFollow(db, record('follow-c', 'org-c'))
		invoke.mockResolvedValue({ status: 200, body: {} })
		subscriptions.mockResolvedValue({
			subscriptions: [subscriber],
			discoveryErrors: [],
		})
		expect((await run()).flushed).toBe(1)
		expect(subscriptions).toHaveBeenCalledTimes(2)
		expect(invoke).toHaveBeenCalledOnce()
		expect(
			await listFollowRecentUpdates(db, { followerOrgId: orgA, limit: 10 }),
		).toHaveLength(1)
	},
)

test.each(['throw', 'incomplete discovery', 'response'] as const)(
	'a push retries %s with a stable key and does not revisit completed recipients',
	async (failure) => {
		const { db, pending, run, subscriptions } = await seedExpiringPush()
		silenceExpectedConsoleErrors([
			'follow-subscription-invoke-failed',
			'follow-subscription-discovery-incomplete',
		])
		let initial = true
		subscriptions.mockImplementation(async ({ userId }) => ({
			subscriptions: userId === orgA ? [subscriber] : [],
			discoveryErrors:
				userId === orgA && initial && failure === 'incomplete discovery'
					? [new Error('manifest temporarily unavailable')]
					: [],
		}))
		const invoke = vi
			.spyOn(packageInvocations, 'invokePackageSubscription')
			.mockResolvedValue({ status: 200, body: {} })
		onTestFinished(() => {
			invoke.mockRestore()
		})
		if (failure === 'throw')
			invoke.mockRejectedValueOnce(new Error('temporarily unavailable'))
		if (failure === 'response')
			invoke.mockResolvedValueOnce({ status: 503, body: {} })
		expect((await run()).flushed).toBe(0)
		expect((await getFollowPushPending(db, pending))?.afterCommit).toBe(
			pending.afterCommit,
		)
		expect(
			await db
				.prepare(
					"SELECT delivery_failures, outcome FROM follow_push_recipients WHERE follow_id = 'follow-a'",
				)
				.first(),
		).toEqual({ delivery_failures: 1, outcome: null })
		initial = false
		expect((await run()).flushed).toBe(1)
		expect(invoke).toHaveBeenCalledTimes(2)
		expect(invoke.mock.calls[1]![0].idempotencyKey).toBe(
			invoke.mock.calls[0]![0].idempotencyKey,
		)
		expect(
			subscriptions.mock.calls.filter(([input]) => input.userId === orgB),
		).toHaveLength(1)
		expect(
			await listFollowRecentUpdates(db, { followerOrgId: orgA, limit: 10 }),
		).toHaveLength(0)
	},
)

test('a persistently failing handler cannot hold the next window indefinitely', async () => {
	const { db, pending, run, subscriptions } = await seedExpiringPush()
	silenceExpectedConsoleErrors(['follow-push-handler-exhausted'])
	subscriptions.mockImplementation(async ({ userId }) => ({
		subscriptions: userId === orgA ? [subscriber] : [],
		discoveryErrors: [],
	}))
	const invoke = vi
		.spyOn(packageInvocations, 'invokePackageSubscription')
		.mockResolvedValue({ status: 503, body: {} })
	onTestFinished(() => {
		invoke.mockRestore()
	})
	await receivePush(db, 4, now)
	expect(invoke).toHaveBeenCalledOnce()
	for (let i = 0; i < 3; i++) expect((await run()).flushed).toBe(0)
	expect((await run()).flushed).toBe(1)
	expect(invoke).toHaveBeenCalledTimes(5)
	expect((await getFollowPushPending(db, pending))?.afterCommit).toBe('c4')
	invoke.mockResolvedValue({ status: 200, body: {} })
	expect((await run(new Date(now.getTime() + 360_000))).flushed).toBe(1)
	expect(invoke).toHaveBeenCalledTimes(6)
})

test('a renamed target keeps the original push payload if the completion write was interrupted', async () => {
	const { db, run, subscriptions, targetLookup } = await seedExpiringPush()
	silenceExpectedConsoleErrors(['follow-push-flush-failed'])
	subscriptions.mockResolvedValue({
		subscriptions: [subscriber],
		discoveryErrors: [],
	})
	const invoke = vi
		.spyOn(packageInvocations, 'invokePackageSubscription')
		.mockResolvedValue({ status: 200, body: {} })
	onTestFinished(() => {
		invoke.mockRestore()
	})
	await db
		.prepare(`CREATE TRIGGER fail_receipt BEFORE UPDATE OF outcome ON follow_push_recipients
		WHEN NEW.outcome = 'done' BEGIN SELECT RAISE(ABORT, 'temporary write failure'); END`)
		.run()
	expect((await run()).flushed).toBe(0)
	await db.prepare('DROP TRIGGER fail_receipt').run()
	targetLookup.mockResolvedValue({ ...target, name: '@ada/renamed' })
	expect((await run()).flushed).toBe(1)
	const [first, retry] = invoke.mock.calls
	expect(first?.[0].params).toMatchObject({ target: { name: '@ada/notes' } })
	expect(retry?.[0].params).toEqual(first?.[0].params)
	expect(retry?.[0].idempotencyKey).toBe(first?.[0].idempotencyKey)
})

test('a storage outage before delivery keeps a frozen window for the missing follower', async () => {
	const { db, pending, run, targetLookup } = await seedExpiringPush()
	silenceExpectedConsoleErrors(['follow-delivery-failed'])
	targetLookup.mockRejectedValueOnce(
		new Error('temporary target lookup failure'),
	)
	expect((await run()).flushed).toBe(0)
	expect((await getFollowPushPending(db, pending))?.deliveryStarted).toBe(true)
	expect((await run()).flushed).toBe(1)
	expect(await getFollowPushPending(db, pending)).toBeNull()
	for (const followerOrgId of [orgA, orgB]) {
		expect(
			await listFollowRecentUpdates(db, { followerOrgId, limit: 10 }),
		).toHaveLength(1)
	}
})

test('a push already in flight when maintenance starts cannot join a partially delivered snapshot', async () => {
	const { db, pending, run } = await seedExpiringPush()
	silenceExpectedConsoleErrors(['follow-recent-update-failed'])
	await db
		.prepare(`CREATE TRIGGER fail_first_recipient BEFORE INSERT ON follow_recent_updates
		WHEN NEW.follow_id = 'follow-a'
		BEGIN SELECT RAISE(ABORT, 'temporary error'); END`)
		.run()
	const write = followRepo.upsertFollowPushPending
	let staleWrite: boolean | null = null
	const interleave = vi
		.spyOn(followRepo, 'upsertFollowPushPending')
		.mockImplementationOnce(async (...args) => {
			// The ingress has read an open row. Maintenance sees the same revision
			// at the cutoff and delivers it to one follower before this write.
			expect((await run()).flushed).toBe(0)
			staleWrite = await write(...args)
			return staleWrite
		})
	try {
		await receivePush(
			db,
			4,
			new Date(Date.parse(pending.windowStartedAt) + 60_000),
		)
	} finally {
		interleave.mockRestore()
	}
	expect(staleWrite).toBe(false)
	const queued = await getFollowPushPending(db, pending)
	expect(queued?.commits).toEqual(pending.commits)
	expect(queued?.successor?.afterCommit).toBe('c4')
	await db.prepare('DROP TRIGGER fail_first_recipient').run()
	expect((await run()).flushed).toBe(1)
	expect((await run(new Date(now.getTime() + 300_000))).flushed).toBe(1)
	for (const followerOrgId of [orgA, orgB]) {
		const updates = await listFollowRecentUpdates(db, {
			followerOrgId,
			limit: 10,
		})
		expect(updates.map((item) => item.detail)).toEqual([
			expect.objectContaining({ afterCommit: 'c3', totalCommits: 3 }),
			expect.objectContaining({ afterCommit: 'c4', totalCommits: 1 }),
		])
	}
})

test('a failed Recent update retries its original window and later arrivals flush separately', async () => {
	const { db, pending, run } = await seedExpiringPush()
	silenceExpectedConsoleErrors(['follow-recent-update-failed'])
	await db
		.prepare(`CREATE TRIGGER fail_one_follow BEFORE INSERT ON follow_recent_updates
		WHEN NEW.follow_id = 'follow-a'
		BEGIN SELECT RAISE(ABORT, 'transient write failure'); END`)
		.run()
	const updates = (followerOrgId: string) =>
		listFollowRecentUpdates(db, { followerOrgId, limit: 10 })
	expect((await run()).flushed).toBe(0)
	expect(await getFollowPushPending(db, pending)).not.toBeNull()
	expect(await updates(orgA)).toHaveLength(0)
	const successful = await updates(orgB)
	expect(successful).toHaveLength(1)

	await receivePush(db, 4, now)
	const stale = await getFollowPushPending(db, pending)
	if (!stale) throw new Error('Expected a retry window')
	expect(stale.successor?.afterCommit).toBe('c4')
	await receivePush(db, 5, new Date(now.getTime() + 60_000))
	// The earlier flush cannot promote its stale successor over c5.
	expect(await completeFollowPushPendingIfUnchanged(db, stale)).toBe(false)
	const queued = await getFollowPushPending(db, pending)
	expect(queued?.commits).toEqual(pending.commits)
	expect(queued?.afterCommit).toBe('c3')
	expect(queued?.successor?.commits.map((c) => c.id)).toEqual(['c4', 'c5'])
	expect(await updates(orgB)).toEqual(successful)

	await db.prepare('DROP TRIGGER fail_one_follow').run()
	expect((await run()).flushed).toBe(1)
	const promoted = await getFollowPushPending(db, pending)
	expect(promoted).toMatchObject({
		beforeCommit: 'c3',
		afterCommit: 'c5',
		totalCommitsCount: 2,
		windowStartedAt: now.toISOString(),
	})
	expect(promoted?.successor).toBeUndefined()
	expect((await updates(orgA)).map((row) => row.detail)).toEqual([
		successful[0]?.detail,
	])
	expect(await updates(orgB)).toEqual(successful)
	expect((await run(new Date(now.getTime() + 299_999))).flushed).toBe(0)
	expect((await run(new Date(now.getTime() + 300_000))).flushed).toBe(1)
	expect(await getFollowPushPending(db, pending)).toBeNull()
	for (const org of [orgA, orgB]) {
		expect((await updates(org)).map((row) => row.detail)).toEqual([
			{
				event: 'pushed',
				ref: pending.ref,
				afterCommit: 'c5',
				totalCommits: 2,
				latestMessage: 'Commit 5',
			},
			successful[0]?.detail,
		])
	}
})
