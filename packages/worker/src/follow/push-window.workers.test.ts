import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import {
	getFollowPushPending,
	insertFollow,
	listFollowPushRecipients,
	saveFollowPushOutcome,
	setFollowEvents,
	settleFollowPushWindow,
	upsertFollowPushPending,
} from './repo.ts'
import type { FollowPushPending } from './types.ts'

test('D1 retains the next audience and its payload across a leased flush and a delayed edit', async () => {
	const { APP_DB: db, TEST_MIGRATIONS: migrations } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(db, migrations)
	const initialAt = '2026-10-14T12:00:00.000Z'
	const nextAt = '2026-10-14T12:06:00.000Z'
	const target = {
		targetKind: 'package' as const,
		targetId: crypto.randomUUID(),
	}
	const id = crypto.randomUUID()
	await insertFollow(db, {
		...target,
		id,
		followerOrgId: 'reader',
		creatorUserId: 'creator',
		targetOwnerId: 'author',
		targetName: 'demo',
		createdAt: initialAt,
	})
	const first: FollowPushPending = {
		...target,
		windowStartedAt: initialAt,
		beforeCommit: 'a',
		afterCommit: 'b',
		ref: 'refs/heads/main',
		commits: [],
		totalCommitsCount: 1,
		updatedAt: initialAt,
		generation: '',
		revision: 0,
	}
	expect(await upsertFollowPushPending(db, first, null)).toBe(true)
	const pending = (await getFollowPushPending(db, target))!
	const completed = await settleFollowPushWindow(
		db,
		pending,
		async (frozen) => {
			const [recipient] = await listFollowPushRecipients(db, frozen, '', 20)
			expect(recipient?.follow.id).toBe(id)
			const later = {
				...frozen,
				successor: {
					windowStartedAt: nextAt,
					beforeCommit: 'b',
					afterCommit: 'c',
					ref: frozen.ref,
					commits: [],
					totalCommitsCount: 2,
					updatedAt: nextAt,
				},
			}
			expect(await upsertFollowPushPending(db, later, frozen)).toBe(true)
			expect(await upsertFollowPushPending(db, later, frozen)).toBe(false)
			await setFollowEvents(db, {
				id,
				publishedEnabled: false,
				pushedEnabled: true,
				updatedAt: nextAt,
			})
			await saveFollowPushOutcome(db, frozen, recipient!.follow, 'done')
			expect(await listFollowPushRecipients(db, frozen, '', 20)).toEqual([])
			return true
		},
	)
	expect(completed).toBe(true)
	const next = (await getFollowPushPending(db, target))!
	expect(next).toMatchObject({
		afterCommit: 'c',
		windowStartedAt: nextAt,
		totalCommitsCount: 2,
	})
	expect(
		await settleFollowPushWindow(db, next, async (frozen) => {
			const page = await listFollowPushRecipients(db, frozen, '', 20)
			expect(page).toMatchObject([
				{
					follow: { id, publishedEnabled: false },
					pushed: { beforeCommit: 'b', afterCommit: 'c', totalCommitsCount: 2 },
				},
			])
			return true
		}),
	).toBe(true)
	expect(await getFollowPushPending(db, target)).toBeNull()
	expect(
		await db
			.prepare('SELECT 1 FROM follow_push_recipients WHERE follow_id = ?')
			.bind(id)
			.first(),
	).toBeNull()
})
