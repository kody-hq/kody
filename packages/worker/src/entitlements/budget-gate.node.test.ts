import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import {
	deriveRequestContext,
	requestLineage,
} from '#worker/request-context/request-context.ts'
import { DatabaseSync } from 'node:sqlite'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createCountingD1 } from '#worker/test-support/counting-d1.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	assertWithinOrgBudget,
	orgBudgetForJobExecution,
	shouldMutateBudgetMtdForMonth,
} from './budget-gate.ts'

test('orgBudgetForJobExecution attributes scheduled runs to automation budget', () => {
	expect(
		orgBudgetForJobExecution({
			orgId: ownerIdFromStored('org-1'),
			orgSlug: 'acme',
			source: { kind: 'schedule', jobId: 'job-1' },
		}),
	).toEqual({
		orgId: ownerIdFromStored('org-1'),
		orgSlug: 'acme',
		automationSource: 'schedule',
		actorUserId: null,
	})
})

test('orgBudgetForJobExecution uses inherited actor for run-now lineage', () => {
	const userId = personIdFromStored('user-1')
	expect(
		orgBudgetForJobExecution({
			orgId: ownerIdFromStored('org-1'),
			orgSlug: 'acme',
			source: {
				kind: 'inherited',
				lineage: requestLineage(
					deriveRequestContext({
						user: { userId, username: 'sam' },
						source: { kind: 'session' },
					}),
				),
			},
		}),
	).toEqual({
		orgId: ownerIdFromStored('org-1'),
		orgSlug: 'acme',
		actorUserId: userId,
		actorUsername: 'sam',
	})
})

test('shouldMutateBudgetMtdForMonth allows only the live UTC month', () => {
	const now = new Date('2026-04-10T12:00:00.000Z')
	expect(shouldMutateBudgetMtdForMonth('2026-04', now)).toBe(true)
	expect(shouldMutateBudgetMtdForMonth('2026-03', now)).toBe(false)
})

function createBudgetGate(input: { failReadsOf?: string } = {}) {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	sqlite.exec(
		`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
		 VALUES ('org-1', 'acme', 'free', '2026-04-01', '2026-04-01')`,
	)
	const counting = createCountingD1(createD1FromSqlite(sqlite))
	const db = {
		...counting.db,
		prepare(sql: string) {
			if (input.failReadsOf && sql.includes(`FROM ${input.failReadsOf}`)) {
				throw new Error('D1 unavailable')
			}
			return counting.db.prepare(sql)
		},
	} as D1Database
	const assertBudget = (
		orgId: string,
		actor: { actorUserId: string | null; automationSource: string | null } = {
			actorUserId: 'person-1',
			automationSource: null,
		},
	) =>
		assertWithinOrgBudget({
			db,
			env: {} as never,
			orgId: ownerIdFromStored(orgId),
			...actor,
			estimatedDeltaMicroUsd: 1,
		})
	return { assertBudget, counting }
}

test('assertWithinOrgBudget skips the gate when the org row is missing, even if the user budget read fails', async () => {
	await expect(
		createBudgetGate().assertBudget('missing-org'),
	).resolves.toBeUndefined()
	await expect(
		createBudgetGate({ failReadsOf: 'org_user_budgets' }).assertBudget(
			'missing-org',
		),
	).resolves.toBeUndefined()
})

test.each(['orgs', 'org_user_budgets'])(
	'assertWithinOrgBudget fails closed when the %s read errors',
	async (failReadsOf) => {
		await expect(
			createBudgetGate({ failReadsOf }).assertBudget('org-1'),
		).rejects.toThrow('D1 unavailable')
	},
)

test('assertWithinOrgBudget reads its limits in one D1 wait', async () => {
	const { assertBudget, counting } = createBudgetGate()
	await assertBudget('org-1')
	expect([counting.roundTrips, counting.waits]).toEqual([2, 1])
	counting.reset()
	await assertBudget('org-1', {
		actorUserId: null,
		automationSource: 'schedule',
	})
	expect([counting.roundTrips, counting.waits]).toEqual([1, 1])
})
