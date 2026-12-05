import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { upsertGrant } from '#worker/orgs/access-writes.ts'
import { insertTestUser } from '#worker/test-support/account-export.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { seedActivatedPermissionCoverage } from '#worker/test-support/activated-permission-coverage.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { provisionPersonalOrgForSqliteUser } from '#worker/test-support/personal-org-seed.ts'
import { insertEnablement, listEnablementsForOrg } from './repo.ts'
import { checkEnablementContinuity, planEnablementRuns } from './run-gate.ts'

test('continuity checks the persisted enabler and exact grants without pausing or resuming', async () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const orgId = ownerIdFromStored('org-enablement')
	const enablerUserId = personIdFromStored('person-enabler')
	insertTestUser(sqlite, {
		id: 1,
		username: 'enabler',
		stableUserId: enablerUserId,
	})
	await provisionPersonalOrgForSqliteUser(sqlite, {
		stableUserId: enablerUserId,
		username: 'enabler',
	})
	sqlite
		.prepare(
			"INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, 'enablement-team', '2026-01-01', '2026-01-01')",
		)
		.run(orgId)
	await seedActivatedPermissionCoverage(db, orgId)
	sqlite
		.prepare(
			"INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, 'member', '2026-01-01')",
		)
		.run(orgId, enablerUserId)
	const packageId = 'target-package'
	const env = { APP_DB: db } as Env
	await insertEnablement({
		db,
		enablement: {
			id: 'enablement',
			orgId,
			packageId,
			triggerKind: 'cron',
			triggerName: 'daily',
			instanceId: 'daily-job',
			enablerUserId,
			origin: 'migrated',
		},
	})
	const report = () => checkEnablementContinuity({ env, orgId })
	const plan = () =>
		planEnablementRuns({
			env,
			orgId,
			packageId,
			trigger: { kind: 'cron', instanceId: 'daily-job' },
		})
	const read = () => listEnablementsForOrg({ db, orgId })
	const readCache = () =>
		sqlite.prepare('SELECT compiled_json FROM access_cache').all()
	const denied = {
		eligible: false,
		pause: {
			reason: 'package_access',
			permission: 'package:execute',
			resourceType: 'package',
			resourceId: packageId,
		},
	}
	expect(await report()).toMatchObject([
		{ ...denied, id: 'enablement', enablerUserId, state: 'on' },
	])
	expect(readCache()).toEqual([])
	expect(await read()).toMatchObject([{ state: 'on', pause: null }])
	expect((await plan()).skipped).toMatchObject([{ reason: 'paused' }])
	expect(await read()).toMatchObject([{ state: 'paused', pause: denied.pause }])

	await upsertGrant({
		db,
		orgId,
		resourceType: 'package',
		resourceId: packageId,
		subject: { type: 'user', id: enablerUserId },
		preset: null,
		permissions: ['package:execute'],
		createdByUserId: enablerUserId,
		audit: createTestOrgAuditWriter(),
	})
	const cacheBeforeReport = readCache()
	expect(await report()).toMatchObject([
		{ eligible: true, enablerUserId, state: 'paused', pause: null },
	])
	expect(readCache()).toEqual(cacheBeforeReport)
	expect(await read()).toMatchObject([{ state: 'paused' }])
	expect((await plan()).runs).toMatchObject([
		{ id: 'enablement', enabler: { userId: enablerUserId } },
	])
	expect(await read()).toMatchObject([{ state: 'on', pause: null }])
})
