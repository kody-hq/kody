import { DatabaseSync } from 'node:sqlite'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { adminCredentialMappingHistoryRepairCapability } from '#mcp/capabilities/admin/admin-credential-mapping-history-repair.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'

const systemAt = '2026-10-12T00:00:00.000Z'
const ownerAt = '2026-10-11T00:00:00.000Z'
const input = { orgId: 'org', packageId: 'package', needKey: 'need' }
const mappingAction = 'credential.mapping.update'

function fixture() {
	const app = new DatabaseSync(':memory:')
	const auditDb = new DatabaseSync(':memory:')
	applyAllMigrations(app, new URL('../../migrations/', import.meta.url))
	applyAllMigrations(
		auditDb,
		new URL('../../audit-migrations/', import.meta.url),
	)
	app.exec(`
		INSERT INTO orgs (id,slug,created_at,updated_at)
			VALUES ('org','org','${ownerAt}','${ownerAt}');
		INSERT INTO saved_packages (id,user_id,name,kody_id,description,source_id,created_at)
			VALUES ('package','org','@org/package','package','','source','2026-10-10T12:00:00Z');
		INSERT INTO credential_mapping_history_coverage (org_id,cutoff_at,complete_at)
			VALUES ('org','${ownerAt}','${systemAt}');
		INSERT INTO credential_mapping_decisions VALUES
			('org','package','need','changed','["system"]','${systemAt}'),
			('org','package','need','removed','["removed"]','${ownerAt}'),
			('org','package','','declined',NULL,'${ownerAt}');
	`)
	const audit = (
		id: string,
		at: string,
		actor: string | null,
		details: Record<string, unknown>,
	) =>
		auditDb
			.prepare(`
			INSERT INTO org_audit_events (id,org_id,actor_user_id,action,resource_type,resource_id,result,details_json,created_at)
			VALUES (?,'org',?,?,'package','package','success',?,?)`)
			.run(
				id,
				actor,
				mappingAction,
				JSON.stringify({ needKey: 'need', ...details }),
				at,
			)
	audit('system-event', systemAt, null, {
		reason: 'legacy_migration_grandfathered',
		baselineCommit: 'older',
		servingCommit: 'newer',
	})
	const env = {
		APP_DB: createD1FromSqlite(app),
		AUDIT_DB: createD1FromSqlite(auditDb),
	} as Env
	function run(dryRun?: boolean, roles = ['admin']) {
		return adminCredentialMappingHistoryRepairCapability.handler(
			{ ...input, ...(dryRun === undefined ? {} : { dryRun }) },
			{
				env,
				callerContext: createMcpCallerContext({
					source: { kind: 'mcp-oauth' },
					baseUrl: 'https://kody.codes',
					user: {
						userId: personIdFromStored('operator'),
						username: 'operator',
						email: 'operator@example.com',
						displayName: 'Operator',
						roles,
					},
				}),
			},
		)
	}
	const changed = () =>
		app
			.prepare(`
		SELECT decided_at, credential_refs_json
		FROM credential_mapping_decisions WHERE kind = 'changed'`)
			.get()
	const actions = () =>
		app
			.prepare(`
		SELECT json_extract(payload_json, '$.action') AS action FROM org_audit_outbox`)
			.all()
	return { app, auditDb, audit, env, run, changed, actions }
}

test('requires an admin, defaults to dry run, and restores only the latest genuine change', async () => {
	const f = fixture()
	f.audit('earliest', '2026-10-10T00:00:00.000Z', 'owner', {
		afterCredentialIds: ['old'],
	})
	f.audit('owner-event', ownerAt, 'owner', { afterCredentialIds: ['chosen'] })
	f.audit('other-need', systemAt, 'owner', {
		needKey: 'other',
		afterCredentialIds: ['other'],
	})
	await expect(f.run(false, ['user'])).rejects.toThrow(
		'lacks required role "admin"',
	)
	await expect(f.run()).resolves.toEqual({
		dryRun: true,
		repair: 'restore',
		applied: false,
		systemEventId: 'system-event',
		restoredDecisionAt: ownerAt,
	})
	expect(f.changed()?.decided_at).toBe(systemAt)
	expect(f.actions()).toEqual([])
	await expect(f.run(false)).resolves.toMatchObject({
		applied: true,
		repair: 'restore',
	})
	expect(f.changed()).toEqual({
		decided_at: ownerAt,
		credential_refs_json: '["chosen"]',
	})
	expect(
		f.app
			.prepare('SELECT kind FROM credential_mapping_decisions ORDER BY kind')
			.all(),
	).toEqual([{ kind: 'changed' }, { kind: 'declined' }, { kind: 'removed' }])
	expect(f.actions()).toEqual([
		{ action: 'admin.credential_mapping.history_repair' },
	])
	await expect(f.run(false)).rejects.toThrow('not uniquely attributable')
})

test('deletes a system-only changed row without dropping removals or denials', async () => {
	const f = fixture()
	await expect(f.run(false)).resolves.toMatchObject({
		applied: true,
		repair: 'delete',
	})
	expect(f.changed()).toBeUndefined()
	expect(
		f.app
			.prepare('SELECT kind FROM credential_mapping_decisions ORDER BY kind')
			.all(),
	).toEqual([{ kind: 'declined' }, { kind: 'removed' }])
	await expect(f.run(false)).resolves.toMatchObject({
		applied: false,
		repair: 'none',
	})
})

test('refuses incomplete, oversized, unavailable, or ambiguous provenance', async () => {
	const f = fixture()
	f.app.exec(
		'UPDATE credential_mapping_history_coverage SET complete_at = NULL',
	)
	await expect(f.run(false)).rejects.toThrow('Complete and fully delivered')
	f.app
		.prepare('UPDATE credential_mapping_history_coverage SET complete_at = ?')
		.run(systemAt)
	f.audit('ambiguous', systemAt, 'owner', { afterCredentialIds: ['chosen'] })
	await expect(f.run(false)).rejects.toThrow('not uniquely attributable')
	f.auditDb.exec("DELETE FROM org_audit_events WHERE id = 'ambiguous'")
	f.audit('large-event', ownerAt, 'owner', {
		afterCredentialIds: ['x'.repeat(8_192)],
	})
	await expect(f.run(false)).rejects.toThrow('audit details are unavailable')
	f.auditDb.exec("DELETE FROM org_audit_events WHERE id = 'large-event'")
	for (let index = 0; index < 512; index++)
		f.audit('other-' + index, ownerAt, 'owner', {
			needKey: 'other',
			afterCredentialIds: ['other'],
		})
	await expect(f.run(false)).rejects.toThrow('exceeds the repair limit')
	expect(f.changed()?.decided_at).toBe(systemAt)
	expect(f.actions()).toEqual([])
})

test('an owner event enqueued and delivered after the audit read invalidates the apply', async () => {
	const f = fixture()
	const db = f.env.APP_DB
	f.env.APP_DB = {
		...db,
		batch(statements) {
			f.app
				.prepare(`INSERT INTO org_audit_outbox (id,org_id,created_at,payload_json)
				VALUES ('concurrent','org',?,?)`)
				.run(
					ownerAt,
					JSON.stringify({
						action: mappingAction,
						resourceType: 'package',
						resourceId: 'package',
						result: 'success',
						detailsJson: JSON.stringify({
							needKey: 'need',
							afterCredentialIds: ['concurrent'],
						}),
					}),
				)
			f.audit('concurrent', ownerAt, 'owner', {
				afterCredentialIds: ['concurrent'],
			})
			f.app.exec("DELETE FROM org_audit_outbox WHERE id = 'concurrent'")
			return db.batch(statements)
		},
	} as D1Database
	await expect(f.run(false)).rejects.toThrow('changed during repair')
	expect(f.changed()?.decided_at).toBe(systemAt)
	expect(f.actions()).toEqual([])
})

test('the org time scan is capped even when matching package events are sparse', async () => {
	const f = fixture()
	const insert = f.auditDb.prepare(`
		INSERT INTO org_audit_events (id,org_id,action,resource_type,resource_id,result,created_at)
		VALUES (?,'org','credential.mapping.update','package','unrelated','success',?)`)
	for (let index = 0; index < 4_096; index++)
		insert.run(`outside-window-${index}`, '2026-10-09T00:00:00.000Z')
	await expect(f.run()).resolves.toMatchObject({ repair: 'delete' })
	for (let index = 0; index < 4_096; index++)
		insert.run(`within-window-${index}`, ownerAt)
	await expect(f.run(false)).rejects.toThrow('exceeds the repair limit')
	expect(f.changed()?.decided_at).toBe(systemAt)
	expect(f.actions()).toEqual([])
})
