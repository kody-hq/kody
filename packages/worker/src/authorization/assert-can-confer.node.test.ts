import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import {
	upsertGrant,
	updateOrgMemberRole,
	insertBackfillGrant,
} from '#worker/orgs/access-writes.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import {
	assertCanConfer,
	conferBatchGuard,
	conferCommitPredicate,
} from './assert-can-confer.ts'

const orgId = ownerIdFromStored('org-a')
const userId = personIdFromStored('person-a')
const resource = { type: 'credential' as const, id: 'credential-a', orgId }

function fixture(role: 'member' | 'admin' | 'owner' = 'member') {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const now = new Date().toISOString()
	sqlite
		.prepare(
			"INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, 'team', ?, ?)",
		)
		.run(orgId, now, now)
	sqlite
		.prepare(
			'INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
		)
		.run(orgId, userId, role, now)
	const db = createD1FromSqlite(sqlite)
	const request = deriveRequestContext({
		source: { kind: 'session' },
		user: { userId, username: 'actor' },
		orgBinding: { org: { id: orgId, slug: 'team' }, role },
	})
	const actor = { env: { APP_DB: db } as Env, request }
	const grant = {
		db,
		orgId,
		resourceType: 'credential' as const,
		resourceId: resource.id,
		family: 'secret' as const,
		subject: { type: 'user' as const, id: userId },
		preset: null,
		createdByUserId: userId,
		audit: createTestOrgAuditWriter(),
	}
	return { sqlite, db, actor, grant }
}

test('owner can confer resource permissions without an explicit grant', async () => {
	const { actor } = fixture('owner')
	await expect(
		assertCanConfer(actor, resource, ['secret:read'], null),
	).resolves.toBeDefined()
})

test.each(['admin', 'member'] as const)(
	'%s cannot confer resource permissions using only their role or Modify',
	async (role) => {
		const { actor, grant } = fixture(role)
		await expect(
			assertCanConfer(actor, resource, ['secret:read'], null),
		).rejects.toThrow(/Missing secret:read/)
		await upsertGrant({ ...grant, permissions: ['secret:manage_access'] })
		await expect(
			assertCanConfer(actor, resource, ['secret:write'], null),
		).rejects.toThrow(/Missing secret:write/)
		const operation = await assertCanConfer(
			actor,
			resource,
			['secret:manage_access'],
			'current',
		)
		await expect(
			upsertGrant({
				...grant,
				permissions: ['secret:manage_access', 'secret:read'],
				authority: { actor, proofs: [operation] },
			}),
		).rejects.toThrow(/Missing secret:read/)
	},
)

test('delegation is capped by the exact resource and the expiry of the permissions used', async () => {
	const { actor, grant } = fixture()
	const expiry = new Date(Date.now() + 100_000).toISOString()
	await upsertGrant({
		...grant,
		permissions: ['secret:use'],
		expiresAt: expiry,
	})
	await expect(
		assertCanConfer(actor, resource, ['secret:use'], expiry),
	).resolves.toBeDefined()
	await expect(
		assertCanConfer(actor, resource, ['secret:use'], null),
	).rejects.toThrow(/longer than you hold/)
	await expect(
		assertCanConfer(
			actor,
			{ ...resource, id: 'another' },
			['secret:use'],
			expiry,
		),
	).rejects.toThrow(/Missing secret:use/)
	await expect(
		assertCanConfer(
			actor,
			{ type: 'org', id: orgId, orgId },
			['secret:use'],
			expiry,
		),
	).rejects.toThrow(/Missing secret:use/)
	await insertBackfillGrant({
		...grant,
		permissions: ['secret:use'],
		backfillSource: 'unified-resource-permissions',
		expectedRole: 'member',
	})
	await expect(
		assertCanConfer(actor, resource, ['secret:use'], null),
	).resolves.toBeDefined()
})

test('a changed epoch blocks a conditional write and rolls back a guarded batch', async () => {
	const { sqlite, db, actor, grant } = fixture()
	await upsertGrant({ ...grant, permissions: ['secret:use'] })
	const proof = await assertCanConfer(actor, resource, ['secret:use'], null)
	const condition = conferCommitPredicate([proof])
	const guard = conferBatchGuard(db, [proof])
	const update = db
		.prepare('UPDATE orgs SET slug = ? WHERE id = ?')
		.bind('changed', orgId)
	sqlite
		.prepare('UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?')
		.run(orgId)
	const result = await db
		.prepare(
			`UPDATE orgs SET slug = 'conditional' WHERE id = ? AND ${condition.sql}`,
		)
		.bind(orgId, ...condition.binds)
		.run()
	expect(result.meta.changes).toBe(0)
	await expect(
		db.batch([...guard.before, update, guard.after]),
	).rejects.toThrow(/confer_authority_changed/)
	expect(
		sqlite.prepare('SELECT slug FROM orgs WHERE id = ?').get(orgId),
	).toEqual({ slug: 'team' })
})

test('role CAS refuses to overwrite the role that won a concurrent write', async () => {
	const { sqlite, db, grant } = fixture('admin')
	await expect(
		updateOrgMemberRole({
			db,
			orgId,
			userId,
			expectedRole: 'member',
			role: 'billing',
			audit: grant.audit,
		}),
	).rejects.toThrow(/Access changed before the write/)
	expect(sqlite.prepare('SELECT role FROM org_memberships').get()).toEqual({
		role: 'admin',
	})
})

test('a profile grant revoked without an epoch bump invalidates the proof', async () => {
	const { sqlite, db, actor, grant } = fixture()
	await upsertGrant({ ...grant, permissions: ['secret:use', 'secret:read'] })
	const now = new Date().toISOString()
	sqlite
		.prepare(`INSERT INTO profiles
		(id, org_id, acting_user_id, name, depth, created_by_user_id, created_at, updated_at)
		VALUES ('profile-a', ?, ?, 'limited', 1, ?, ?, ?)`)
		.run(orgId, userId, userId, now, now)
	sqlite
		.prepare(`INSERT INTO grants
		(id, org_id, resource_type, resource_id, subject_type, subject_id, created_by_user_id, created_at, updated_at)
		VALUES ('profile-grant', ?, 'credential', ?, 'profile', 'profile-a', ?, ?, ?)`)
		.run(orgId, resource.id, userId, now, now)
	sqlite
		.prepare(
			"INSERT INTO grant_permissions (grant_id, permission) VALUES ('profile-grant', 'secret:use')",
		)
		.run()
	const request = deriveRequestContext({
		source: { kind: 'session' },
		user: { userId, username: 'actor' },
		orgBinding: { org: actor.request.org, role: 'member' },
		profileId: 'profile-a',
	})
	const narrowed = { ...actor, request }
	await expect(
		assertCanConfer(narrowed, resource, ['secret:read'], null),
	).rejects.toThrow(/profile/i)
	const proof = await assertCanConfer(narrowed, resource, ['secret:use'], null)
	sqlite
		.prepare("UPDATE grants SET deleted_at = ? WHERE id = 'profile-grant'")
		.run(now)
	const predicate = conferCommitPredicate([proof])
	const result = await db
		.prepare(`UPDATE orgs SET slug = 'changed' WHERE ${predicate.sql}`)
		.bind(...predicate.binds)
		.run()
	expect(result.meta.changes).toBe(0)
})
