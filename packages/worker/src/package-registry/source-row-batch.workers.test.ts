import { env } from 'cloudflare:workers'
import * as Effect from 'effect/Effect'
import { expect, test } from 'vitest'
import { entitySourcesTableSql } from '#worker/repo/entity-sources-test-schema.ts'
import { createCountingD1 } from '#worker/test-support/counting-d1.ts'
import { loadPackageSourceRowForUser } from './source.ts'

test('source requests batch by database identity even when the binding contains an RPC stub', async () => {
	await env.APP_DB.prepare(entitySourcesTableSql).run()
	const userId = crypto.randomUUID()
	const sourceIds = [crypto.randomUUID(), crypto.randomUUID()] as const
	const now = new Date().toISOString()
	await env.APP_DB.batch(
		sourceIds.map((id) =>
			env.APP_DB.prepare(
				`INSERT INTO entity_sources
				 (id, user_id, entity_kind, entity_id, repo_id, created_at, updated_at)
				 VALUES (?, ?, 'package', ?, ?, ?, ?)`,
			).bind(id, userId, id, id, now, now),
		),
	)

	const counting = createCountingD1(env.APP_DB)
	const APP_DB = Object.assign(counting.db, {
		mailbox: env.MAILBOX.get(env.MAILBOX.newUniqueId()),
	})
	await expect(
		Effect.runPromise(
			loadPackageSourceRowForUser({ env, userId, sourceId: sourceIds[0] }),
		),
	).resolves.toMatchObject({ id: sourceIds[0] })
	const rows = await Effect.runPromise(
		Effect.forEach(
			sourceIds,
			(sourceId) =>
				loadPackageSourceRowForUser({
					env: { ...env, APP_DB },
					userId,
					sourceId,
				}),
			{ concurrency: 'unbounded' },
		),
	)
	expect(rows.map((row) => row.id)).toEqual(sourceIds)
	expect(counting.statements).toEqual([
		'SELECT * FROM entity_sources WHERE id IN (?, ?) AND deleted_at IS NULL',
	])
	// Let the DO process any RPC that the batch may have dispatched.
	await expect(
		APP_DB.mailbox.countMessages({ query: 'check' }),
	).resolves.toEqual({ total: 0 })
})
