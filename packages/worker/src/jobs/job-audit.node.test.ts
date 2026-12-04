import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import {
	changedJobFields,
	jobAuditActions,
	jobRunAuditAction,
	recordJobAudit,
	recordJobRunAudit,
} from './job-audit.ts'

test('changedJobFields names only the fields that differ', () => {
	const base = {
		schedule: { type: 'cron', expression: '0 8 * * *' },
		timezone: 'America/Denver',
		params: { a: 1 },
		expiresAt: null,
		killSwitchEnabled: false,
	}
	expect(changedJobFields(base, { ...base })).toEqual([])
	expect(
		changedJobFields(base, {
			...base,
			schedule: { type: 'cron', expression: '0 9 * * *' },
			params: { a: 2 },
			killSwitchEnabled: true,
		}),
	).toEqual(['schedule', 'params', 'kill_switch'])
})

test('recording a newly created scheduled job gives its creator a concrete grant', async () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const orgId = 'org-1'
	const personId = 'person-1'
	await db
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id)
			 VALUES ('writer', 'writer@example.com', 'test', ?)`,
		)
		.bind(personId)
		.run()
	await provisionPersonalOrg(db, {
		stableUserId: personId,
		orgId,
		username: 'writer',
	})
	const writer = createTestOrgAuditWriter({ appDb: db, actorUserId: personId })
	await recordJobAudit(
		{ ...writer, env: { APP_DB: db, AUDIT_DB: writer.db } as Env },
		{
			orgId,
			jobId: 'job-1',
			name: 'morning',
			action: jobAuditActions.created,
		},
	)
	const grant = await db
		.prepare(`SELECT g.origin, gp.permission
			FROM grants g JOIN grant_permissions gp ON gp.grant_id = g.id
			WHERE g.org_id = ? AND g.resource_type = 'job' AND g.resource_id = ?
			AND g.subject_type = 'user' AND g.subject_id = ? AND g.deleted_at IS NULL
			ORDER BY gp.permission`)
		.bind(orgId, 'job-1', personId)
		.all()
	expect(grant.results).toEqual(
		['job:execute', 'job:manage_access', 'job:read', 'job:write'].map(
			(permission) => ({ origin: 'created', permission }),
		),
	)
})

test('recordJobAudit writes a job row and skips without a writer', async () => {
	expect(
		await recordJobAudit(null, {
			orgId: 'org-1',
			jobId: 'job-1',
			name: 'morning',
			action: 'job.created',
		}),
	).toBe(false)
	const audit = createTestOrgAuditWriter({ actorUserId: 'person-1' })
	await recordJobAudit(audit, {
		orgId: 'org-1',
		jobId: 'job-1',
		name: 'morning',
		action: 'job.updated',
		fields: ['schedule'],
	})
	const row = await audit.db
		.prepare(
			`SELECT action, resource_type, resource_id, details_json FROM org_audit_events`,
		)
		.first<{
			action: string
			resource_type: string
			resource_id: string
			details_json: string
		}>()
	expect(row).toMatchObject({
		action: 'job.updated',
		resource_type: 'job',
		resource_id: 'job-1',
	})
	expect(JSON.parse(row!.details_json)).toEqual({
		name: 'morning',
		fields: ['schedule'],
	})
})

test('recordJobRunAudit writes a job.ran row with the run outcome', async () => {
	expect(
		await recordJobRunAudit(null, {
			orgId: 'org-1',
			jobId: 'job-1',
			name: 'morning',
			ok: true,
		}),
	).toBe(false)
	const audit = createTestOrgAuditWriter({ actorUserId: 'person-1' })
	await recordJobRunAudit(audit, {
		orgId: 'org-1',
		jobId: 'job-1',
		name: 'morning',
		ok: false,
	})
	const row = await audit.db
		.prepare(
			`SELECT action, resource_type, resource_id, actor_user_id, details_json FROM org_audit_events`,
		)
		.first<{
			action: string
			resource_type: string
			resource_id: string
			actor_user_id: string
			details_json: string
		}>()
	expect(row).toMatchObject({
		action: jobRunAuditAction,
		resource_type: 'job',
		resource_id: 'job-1',
		actor_user_id: 'person-1',
	})
	expect(JSON.parse(row!.details_json)).toEqual({
		name: 'morning',
		trigger: 'manual',
		ok: false,
	})
})
