import { DatabaseSync } from 'node:sqlite'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { applyMigrations } from '#worker/test-support/account-export.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createSnapshotFilesWorkspace } from './checks.ts'
import { readEntitySourceById } from './entity-sources.ts'
import { publishFromExternalRef } from './external-publish.ts'

test.each(['team', 'personal'] as const)(
	'external publish refuses a job below the credit-wallet Pro floor before finalize for a %s org',
	async (orgKind) => {
		using sqlite = new DatabaseSync(':memory:')
		applyMigrations(sqlite)
		const userId = ownerIdFromStored('a'.repeat(64))
		sqlite
			.prepare(
				`INSERT INTO orgs (id, slug, stripe_plan, stripe_credits_eligible, created_at, updated_at)
				 VALUES (?, 'publisher', 'pro', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
			)
			.run(userId)
		if (orgKind === 'personal') {
			sqlite
				.prepare(
					`INSERT INTO users (username, email, password_hash, stable_user_id, personal_org_id)
					 VALUES ('publisher', 'publisher@example.com', 'hash', ?, ?)`,
				)
				.run('b'.repeat(64), userId)
		}
		const sourceId = 'source-1'
		sqlite
			.prepare(
				`INSERT INTO entity_sources (
					id, user_id, entity_kind, entity_id, repo_id, published_commit, manifest_path, created_at, updated_at
				 ) VALUES (?, ?, 'package', 'package-1', 'repo-1', 'commit-old', 'package.json', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
			)
			.run(sourceId, userId)
		const db = createD1FromSqlite(sqlite)
		const files = {
			'package.json': JSON.stringify({
				name: '@publisher/demo',
				exports: { '.': './src/index.ts' },
				kody: {
					id: 'demo',
					description: 'Demo',
					jobs: {
						poll: {
							entry: './src/index.ts',
							schedule: { type: 'cron', expression: '*/5 * * * *' },
						},
					},
				},
			}),
		}
		const beforeFinalize = vi.fn()
		const readChanges = () => sqlite.prepare('SELECT total_changes()').get()
		const before = readChanges()
		const result = await publishFromExternalRef({
			env: { APP_DB: db } as Env,
			sourceId,
			userId,
			newCommit: 'commit-new',
			isFastForward: async () => true,
			baseUrl: 'https://kody.test',
			files,
			workspace: createSnapshotFilesWorkspace(files),
			beforeFinalize,
		})

		expect(result).toMatchObject({
			status: 'checks_failed',
			failed_checks: [
				{
					kind: 'manifest',
					ok: false,
					message:
						'kody.jobs.poll.schedule: Your "pro" plan cannot run jobs more often than every 15 minutes. Space this job out.',
				},
			],
		})
		expect(beforeFinalize).not.toHaveBeenCalled()
		expect(await readEntitySourceById(db, sourceId)).toMatchObject({
			published_commit: 'commit-old',
		})
		expect(readChanges()).toEqual(before)
	},
)
