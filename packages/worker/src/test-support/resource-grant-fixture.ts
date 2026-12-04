import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import type { GrantResourceType } from '#worker/orgs/access-writes.ts'
import { applyAllMigrations } from './apply-all-migrations.ts'
import { createD1FromSqlite } from './create-d1-from-sqlite.ts'

export function insertFixtureGrant(
	sqlite: DatabaseSync,
	input: {
		orgId: string
		personId: string
		resourceType: GrantResourceType
		resourceId: string
		permissions: ReadonlyArray<OrgPermission>
	},
) {
	const id = randomUUID()
	const now = new Date().toISOString()
	sqlite
		.prepare(
			`INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type,
				subject_id, created_by_user_id, created_at, updated_at)
			 VALUES (?, ?, ?, ?, 'user', ?, ?, ?, ?)`,
		)
		.run(
			id,
			input.orgId,
			input.resourceType,
			input.resourceId,
			input.personId,
			input.personId,
			now,
			now,
		)
	const permissionRow = sqlite.prepare(
		'INSERT INTO grant_permissions (grant_id, permission) VALUES (?, ?)',
	)
	for (const permission of input.permissions) permissionRow.run(id, permission)
	sqlite
		.prepare('UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?')
		.run(input.orgId)
}

export function createFixtureGrantDb(
	input:
		| Parameters<typeof insertFixtureGrant>[1]
		| ReadonlyArray<Parameters<typeof insertFixtureGrant>[1]>,
	backingDb?: D1Database,
): D1Database {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const grants = 'orgId' in input ? [input] : input
	for (const orgId of new Set(grants.map((grant) => grant.orgId))) {
		insertFixtureOrg(sqlite, orgId)
	}
	for (const grant of grants) insertFixtureGrant(sqlite, grant)
	const db = createD1FromSqlite(sqlite)
	if (!backingDb) return db
	return {
		...backingDb,
		prepare(query: string) {
			const sql = query.replace(/\s+/g, ' ').trim().toLowerCase()
			if (
				sql.startsWith(
					'select id, access_epoch, members_can_create_packages',
				) ||
				sql.includes(' from access_cache ') ||
				sql.startsWith('insert into access_cache ') ||
				sql.startsWith(
					'select g.org_id as org_id, g.resource_type as resource_type,',
				) ||
				sql.startsWith(
					'select org_id, id as context_id from execution_contexts ',
				) ||
				sql.startsWith('select c.org_id as org_id, mc.id as capability_id ')
			) {
				return db.prepare(query)
			}
			return backingDb.prepare(query)
		},
	} as D1Database
}

export function insertFixtureOrg(sqlite: DatabaseSync, orgId: string) {
	const now = new Date().toISOString()
	sqlite
		.prepare(
			'INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, ?, ?, ?)',
		)
		.run(orgId, orgId, now, now)
}
