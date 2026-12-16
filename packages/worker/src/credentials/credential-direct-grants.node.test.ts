import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { expect, test } from 'vitest'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { loadCredentialDirectGrants } from './credential-direct-grants.ts'

function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	sqlite.exec(`
		INSERT INTO orgs (id, slug, display_name, created_at, updated_at)
		VALUES ('acme', 'acme', 'Acme', '2025-01-01', '2025-01-01'),
		       ('other', 'other', 'Other', '2025-01-01', '2025-01-01');
		INSERT INTO users (username, email, password_hash, display_name, stable_user_id)
		VALUES ('avery', 'avery@example.com', 'fixture', 'Avery', 'avery'),
		       ('manager', 'manager@example.com', 'fixture', 'Manager', 'manager'),
		       ('owner', 'owner@example.com', 'fixture', 'Owner', 'owner'),
		       ('admin', 'admin@example.com', 'fixture', 'Admin', 'admin');
		INSERT INTO org_memberships (org_id, user_id, role, created_at)
		VALUES ('acme', 'avery', 'member', '2025-01-01'),
		       ('acme', 'manager', 'member', '2025-01-01'),
		       ('acme', 'owner', 'owner', '2025-01-01'),
		       ('acme', 'admin', 'admin', '2025-01-01'),
		       ('other', 'owner', 'owner', '2025-01-01');
		INSERT INTO credentials (id, org_id, kind, name)
		VALUES ('cred', 'acme', 'secret', 'same-name'),
		       ('other-cred', 'acme', 'integration', 'same-name');
		INSERT INTO teams (id, org_id, slug, name, created_at, updated_at)
		VALUES ('team', 'acme', 'eng', 'Engineering', '2025-01-01', '2025-01-01');
		INSERT INTO profiles (id, org_id, acting_user_id, name, depth, expires_at,
			created_by_user_id, created_at, updated_at)
		VALUES ('ci', 'acme', 'owner', 'CI agent', 1, '2099-01-01', 'owner', '2025-01-01', '2025-01-01'),
		       ('expired-ci', 'acme', 'owner', 'Expired agent', 1, '2025-01-01', 'owner', '2025-01-01', '2025-01-01');
	`)
	const env = {
		APP_DB: createD1FromSqlite(sqlite),
		...createInMemoryUserMeterEnv().env,
	} as unknown as Env
	const grant = (
		id: string,
		type: string,
		subject: string,
		preset: string | null,
		permissions: Array<string>,
		extra: {
			org?: string
			credential?: string
			expires?: string
			deleted?: string
		} = {},
	) => {
		sqlite
			.prepare(
				`
			INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type,
				subject_id, preset, created_by_user_id, created_at, updated_at, expires_at, deleted_at)
			VALUES (?, ?, 'credential', ?, ?, ?, ?, 'owner', '2025-01-01', '2025-01-01', ?, ?)
		`,
			)
			.run(
				id,
				extra.org ?? 'acme',
				extra.credential ?? 'cred',
				type,
				subject,
				preset,
				extra.expires ?? null,
				extra.deleted ?? null,
			)
		for (const permission of permissions) {
			sqlite
				.prepare(
					'INSERT INTO grant_permissions (grant_id, permission) VALUES (?, ?)',
				)
				.run(id, permission)
		}
	}
	const read = (
		person: string,
		role: OrgRole,
		credentialId = 'cred',
		org = 'acme',
	) =>
		loadCredentialDirectGrants({
			env,
			request: deriveRequestContext({
				user: { userId: personIdFromStored(person), username: person },
				orgBinding: { org: { id: ownerIdFromStored(org), slug: org }, role },
				source: { kind: 'session' },
			}),
			credentialId,
		})
	return { sqlite, grant, read }
}

test('reads live direct grant subjects and levels for the selected credential and org', async () => {
	const { grant, read } = setup()
	grant('individual', 'user', 'avery', 'use', ['secret:use'])
	grant('team', 'team', 'team', 'contribute', ['secret:write', 'secret:use'])
	grant('profile', 'profile', 'ci', null, ['secret:write', 'secret:use'])
	grant('everyone', 'org', 'acme', 'manage', ['secret:manage_access'])
	grant('expired', 'user', 'manager', 'use', ['secret:use'], {
		expires: '2025-01-01',
	})
	grant('deleted', 'user', 'admin', 'use', ['secret:use'], {
		deleted: '2025-01-01',
	})
	grant('expired-profile', 'profile', 'expired-ci', null, ['secret:use'])
	grant('wrong-org', 'user', 'owner', 'use', ['secret:use'], { org: 'other' })
	grant('same-name', 'user', 'owner', 'use', ['integration:use'], {
		credential: 'other-cred',
	})
	expect(await read('owner', 'owner')).toEqual([
		{
			id: 'individual',
			subjectType: 'user',
			subjectLabel: 'Avery',
			preset: 'use',
			permissions: ['secret:use'],
		},
		{
			id: 'profile',
			subjectType: 'profile',
			subjectLabel: 'CI agent',
			preset: null,
			permissions: ['secret:use', 'secret:write'],
		},
		{
			id: 'team',
			subjectType: 'team',
			subjectLabel: 'Engineering',
			preset: 'contribute',
			permissions: ['secret:use', 'secret:write'],
		},
		{
			id: 'everyone',
			subjectType: 'org',
			subjectLabel: 'Everyone in Acme',
			preset: 'manage',
			permissions: ['secret:manage_access'],
		},
	])
	expect(await read('owner', 'owner', 'cred', 'other')).toBeNull()
})

test('only credential access managers, Owners and Admins can see direct grants', async () => {
	const { grant, read } = setup()
	grant('use', 'user', 'avery', 'use', ['secret:use'])
	grant('manage', 'user', 'manager', 'manage', ['secret:manage_access'])
	grant('profile', 'profile', 'ci', null, ['secret:use'])
	expect(await read('avery', 'member')).toBeNull()
	const ownerGrants = await read('owner', 'owner')
	expect(ownerGrants).toHaveLength(3)
	expect(await read('manager', 'member')).toEqual(ownerGrants)
	expect(await read('admin', 'admin')).toEqual(ownerGrants)
	expect(await read('owner', 'owner', 'other-cred')).toEqual([])
})

test('only profiles with active ancestors are listed', async () => {
	const { sqlite, grant, read } = setup()
	sqlite.exec(`
		INSERT INTO profiles (id, org_id, acting_user_id, name, depth, revoked_at,
			created_by_user_id, created_at, updated_at)
		VALUES ('revoked-ci', 'acme', 'owner', 'Revoked agent', 1, '2025-01-01',
			'owner', '2025-01-01', '2025-01-01');
		INSERT INTO profiles (id, org_id, acting_user_id, parent_profile_id, name, depth,
			created_by_user_id, created_at, updated_at)
		VALUES ('active-child', 'acme', 'owner', 'ci', 'Active child', 2,
			       'owner', '2025-01-01', '2025-01-01'),
		       ('expired-child', 'acme', 'owner', 'expired-ci', 'Expired parent child', 2,
			       'owner', '2025-01-01', '2025-01-01'),
		       ('revoked-child', 'acme', 'owner', 'revoked-ci', 'Revoked parent child', 2,
			       'owner', '2025-01-01', '2025-01-01'),
		       ('revoked-grandchild', 'acme', 'owner', 'revoked-child', 'Revoked grandparent child', 3,
			       'owner', '2025-01-01', '2025-01-01');
	`)
	for (const profile of [
		'active-child',
		'expired-child',
		'revoked-grandchild',
	]) {
		grant(profile, 'profile', profile, null, ['secret:use'])
	}
	expect((await read('owner', 'owner'))?.map((row) => row.id)).toEqual([
		'active-child',
	])
})
