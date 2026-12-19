import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import {
	buildEnablementInsertedGuardStatement,
	buildInsertWebhookEnablementStatement,
	getEnablementById,
	pauseEnablement,
} from './repo.ts'

test('a D1 batch admits one approval of a pending webhook and fences a delayed pause after a mapping edit', async () => {
	const db = env.APP_DB
	await applyD1Migrations(
		db,
		(env as Env & { TEST_MIGRATIONS: Array<D1Migration> }).TEST_MIGRATIONS,
	)
	const id = crypto.randomUUID()
	const now = '2026-10-11T09:00:00.000Z'
	const orgId = 'org-' + id
	const key = { db, id, orgId }
	await db
		.prepare(
			`INSERT INTO enablements (
			id, org_id, package_id, trigger_kind, trigger_name, instance_id,
			enabler_user_id, state, origin, enabled_at, updated_at
		) VALUES (?, ?, 'pkg', 'webhook', 'incoming', ?, 'alice', 'off', 'enabled', ?, ?)`,
		)
		.bind(id, orgId, id, now, now)
		.run()
	const approve = (request: string) => {
		const { statement } = buildInsertWebhookEnablementStatement({
			db,
			pendingId: id,
			now,
			enablement: {
				orgId,
				packageId: 'pkg',
				triggerKind: 'webhook',
				triggerName: 'incoming',
				instanceId: id,
				enablerUserId: 'alice',
				origin: 'enabled',
			},
		})
		return [
			statement,
			buildEnablementInsertedGuardStatement({ db, id }),
			db
				.prepare('UPDATE enablements SET approval_json = ? WHERE id = ?')
				.bind(JSON.stringify({ request }), id),
		]
	}
	const first = approve('first')
	const delayed = approve('delayed')
	await db.batch(first)
	await expect(db.batch(delayed)).rejects.toThrow(/malformed JSON/i)
	expect(
		await db
			.prepare('SELECT approval_json FROM enablements WHERE id = ?')
			.bind(id)
			.first('approval_json'),
	).toBe('{"request":"first"}')
	expect(await getEnablementById(key)).toMatchObject({
		state: 'on',
		revision: 1,
	})
	await db
		.prepare(
			`INSERT INTO credential_mappings (
			id, org_id, package_id, need_key, target, person_user_id, enablement_id,
			credential_ids_json, created_at, updated_at
		) VALUES (?, ?, 'pkg', 'mail', 'enablement', 'alice', ?, '["a"]', ?, ?)`,
		)
		.bind(crypto.randomUUID(), orgId, id, now, now)
		.run()
	const pause = (expectedRevision: number) =>
		pauseEnablement({
			...key,
			now,
			expectedRevision,
			pause: {
				reason: 'profile_inactive',
				resourceType: 'profile',
				resourceId: 'p',
			},
		})
	expect(await pause(1)).toBe(false)
	expect(await pause(2)).toBe(true)
	expect(await getEnablementById(key)).toMatchObject({
		state: 'paused',
		revision: 3,
		pause: { reason: 'profile_inactive' },
	})
})
