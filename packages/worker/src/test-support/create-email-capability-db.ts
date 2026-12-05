import { DatabaseSync } from 'node:sqlite'
import { upsertGrant } from '#worker/orgs/access-writes.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'

let templateSqlite: DatabaseSync | null = null

function getMigratedTemplate(): DatabaseSync {
	if (!templateSqlite) {
		templateSqlite = new DatabaseSync(':memory:', {
			enableForeignKeyConstraints: false,
		})
		applyAllMigrations(
			templateSqlite,
			new URL('../../migrations/', import.meta.url),
		)
	}
	return templateSqlite
}

export async function createEmailCapabilityTestDb(input: {
	userId: string
	email?: string
	emailVerifiedAt?: string | null
	orgId?: string
	inboxIds?: ReadonlyArray<string>
	orgWideEmailGrant?: boolean
}): Promise<{ db: D1Database; sqlite: DatabaseSync }> {
	const sqlite = new DatabaseSync(':memory:', {
		enableForeignKeyConstraints: false,
	})
	const template = getMigratedTemplate()
	const schemaRows = template
		.prepare(
			`SELECT sql FROM sqlite_master
			 WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
			 ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'trigger' THEN 2 ELSE 3 END`,
		)
		.all() as Array<{ sql: string }>
	for (const row of schemaRows) {
		sqlite.exec(row.sql)
	}
	const db = createD1FromSqlite(sqlite)
	const now = new Date().toISOString()
	const orgId = input.orgId ?? input.userId
	const email = input.email ?? 'user@example.com'
	sqlite
		.prepare(
			`INSERT OR REPLACE INTO users (
				id, email, username, stable_user_id, password_hash, email_verified_at, created_at, updated_at
			) VALUES (1, ?, ?, ?, 'hash', ?, ?, ?)`,
		)
		.run(
			email,
			input.userId,
			input.userId,
			input.emailVerifiedAt === undefined
				? '2026-01-01T00:00:00.000Z'
				: input.emailVerifiedAt,
			now,
			now,
		)
	await provisionPersonalOrg(db, {
		stableUserId: input.userId,
		username: input.userId,
	})
	if (orgId !== input.userId) {
		sqlite
			.prepare(
				`INSERT OR IGNORE INTO orgs (id, slug, display_name, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?)`,
			)
			.run(orgId, orgId, orgId, now, now)
		sqlite
			.prepare(
				`INSERT OR IGNORE INTO org_memberships (org_id, user_id, role, created_at)
				 VALUES (?, ?, 'owner', ?)`,
			)
			.run(orgId, input.userId, now)
	}
	const audit = createTestOrgAuditWriter({ appDb: db })
	if (input.orgWideEmailGrant !== false) {
		await upsertGrant({
			db,
			orgId,
			resourceType: 'org',
			resourceId: orgId,
			subject: { type: 'user', id: input.userId },
			preset: null,
			permissions: ['email:read'],
			createdByUserId: input.userId,
			audit,
		})
	}
	const inboxes = new Set<string>(['inbox-default', ...(input.inboxIds ?? [])])
	for (const inboxId of inboxes) {
		await upsertGrant({
			db,
			orgId,
			resourceType: 'email',
			resourceId: inboxId,
			subject: { type: 'user', id: input.userId },
			preset: 'manage',
			permissions: null,
			createdByUserId: input.userId,
			audit,
		})
	}
	return { db, sqlite }
}
