import { DatabaseSync } from 'node:sqlite'
import type {
	OwnerId,
	PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	getLiveGrant,
	listLiveGrantsForResource,
	listLiveGrantsForSubject,
} from './grants.ts'
import {
	getLiveOrg,
	getLiveOrgMembershipRecord,
	listLiveOrgMemberships,
	listLiveOrgMembershipsForPerson,
} from './orgs.ts'
import {
	getLiveEntitySource,
	getLiveSavedPackage,
	getLiveSavedPackageWithSource,
	listLiveSavedPackages,
} from './saved-packages.ts'
import {
	getLiveSecretEntryMetadataById,
	listLiveSecretEntryMetadata,
} from './secret-entries.ts'
import { getLiveUserByPersonalOrgId, getLiveUserByPersonId } from './users.ts'

const ownerA = 'a'.repeat(64) as OwnerId
const ownerB = 'b'.repeat(64) as OwnerId
const alice = '1'.repeat(64) as PersonId
const bob = '2'.repeat(64) as PersonId
const now = '2026-06-01T00:00:00.000Z'

let sqlite: DatabaseSync
let db: D1Database

beforeEach(() => {
	sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	db = createD1FromSqlite(sqlite)
	sqlite.exec(`
		INSERT INTO orgs (id, slug, created_at, updated_at)
		VALUES ('${ownerA}', 'org-a', '${now}', '${now}'),
			('${ownerB}', 'org-b', '${now}', '${now}');
		INSERT INTO users (id, username, email, password_hash, stable_user_id, personal_org_id, created_at, updated_at)
		VALUES (1, 'alice', 'alice@example.com', 'x', '${alice}', '${ownerA}', '${now}', '${now}'),
			(2, 'bob', 'bob@example.com', 'x', '${bob}', NULL, '${now}', '${now}');
		UPDATE users SET deleted_at = '${now}' WHERE id = 2;
		INSERT INTO org_memberships (org_id, user_id, role, created_at)
		VALUES ('${ownerA}', '${alice}', 'owner', '2026-01-01'),
			('${ownerB}', '${alice}', 'member', '2026-01-02'),
			('${ownerA}', '${bob}', 'member', '2026-01-03');
		UPDATE org_memberships SET deleted_at = '${now}' WHERE user_id = '${bob}';
		INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, manifest_path, source_root, created_at, updated_at)
		VALUES ('src-1', '${ownerA}', 'package', 'pkg-1', 'repo-1', 'package.json', '/', '${now}', '${now}');
		INSERT INTO saved_packages (id, user_id, name, kody_id, description, tags_json, source_id, has_app, created_at, updated_at)
		VALUES ('pkg-1', '${ownerA}', '@org-a/one', 'one', 'first', '[]', 'src-1', 0, '${now}', '${now}');
		INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type, subject_id, created_by_user_id, created_at, updated_at, origin, expires_at)
		VALUES ('g-live', '${ownerA}', 'package', 'pkg-1', 'user', '${alice}', '${alice}', '${now}', '${now}', 'manual', NULL),
			('g-expired', '${ownerA}', 'package', 'pkg-1', 'user', '${bob}', '${alice}', '${now}', '${now}', 'manual', '2026-01-01T00:00:00.000Z'),
			('g-other-org', '${ownerB}', 'package', 'pkg-1', 'user', '${alice}', '${alice}', '${now}', '${now}', 'manual', NULL);
		INSERT INTO secret_buckets (id, user_id, scope, binding_key, created_at, updated_at)
		VALUES ('bucket-a', '${ownerA}', 'user', '${ownerA}', '${now}', '${now}'),
			('bucket-b', '${ownerB}', 'user', '${ownerB}', '${now}', '${now}');
		INSERT INTO secret_entries (bucket_id, name, id, description, encrypted_value, allowed_hosts, allowed_packages, created_at, updated_at)
		VALUES ('bucket-a', 'API_KEY', 'sec-a', 'key', 'ciphertext', '[]', '[]', '${now}', '${now}'),
			('bucket-a', 'GONE', 'sec-gone', '', 'ciphertext', '[]', '[]', '${now}', '${now}'),
			('bucket-b', 'API_KEY', 'sec-b', '', 'ciphertext', '[]', '[]', '${now}', '${now}');
		UPDATE secret_entries SET deleted_at = '${now}' WHERE id = 'sec-gone';
	`)
})

test('users resolve by person id or personal org and skip soft-deleted rows', async () => {
	await expect(getLiveUserByPersonId(db, alice)).resolves.toMatchObject({
		personId: alice,
		username: 'alice',
		personalOrgId: ownerA,
	})
	await expect(getLiveUserByPersonalOrgId(db, ownerA)).resolves.toMatchObject({
		personId: alice,
	})
	await expect(getLiveUserByPersonId(db, bob)).resolves.toBeNull()
})

test('orgs and memberships are scoped by owner and skip removed members', async () => {
	await expect(getLiveOrg(db, ownerA)).resolves.toMatchObject({
		id: ownerA,
		slug: 'org-a',
	})
	await expect(
		getLiveOrgMembershipRecord(db, ownerA, alice),
	).resolves.toMatchObject({ role: 'owner' })
	await expect(getLiveOrgMembershipRecord(db, ownerA, bob)).resolves.toBeNull()
	expect(
		(await listLiveOrgMemberships(db, ownerA)).map((m) => m.personId),
	).toEqual([alice])
	expect(
		(await listLiveOrgMembershipsForPerson(db, alice)).map((m) => m.orgId),
	).toEqual([ownerA, ownerB])
})

test('saved packages and their sources never resolve across owners', async () => {
	await expect(getLiveSavedPackage(db, ownerA, 'pkg-1')).resolves.toMatchObject(
		{ id: 'pkg-1', sourceId: 'src-1' },
	)
	await expect(getLiveSavedPackage(db, ownerB, 'pkg-1')).resolves.toBeNull()
	await expect(getLiveEntitySource(db, ownerB, 'src-1')).resolves.toBeNull()
	expect((await listLiveSavedPackages(db, ownerA)).map((p) => p.id)).toEqual([
		'pkg-1',
	])
	const joined = await getLiveSavedPackageWithSource(db, ownerA, 'pkg-1')
	expect(joined?.source?.id).toBe('src-1')
})

test('grants are scoped by owner and skip expired rows', async () => {
	const resource = { resourceType: 'package', resourceId: 'pkg-1' }
	expect(
		(await listLiveGrantsForResource(db, ownerA, resource, now)).map(
			(g) => g.id,
		),
	).toEqual(['g-live'])
	expect(
		(
			await listLiveGrantsForSubject(
				db,
				ownerA,
				{ subjectType: 'user', subjectId: bob },
				now,
			)
		).map((g) => g.id),
	).toEqual([])
	await expect(getLiveGrant(db, ownerB, 'g-live', now)).resolves.toBeNull()
})

test('secret entry metadata is scoped by owner and never exposes values', async () => {
	const entries = await listLiveSecretEntryMetadata(db, ownerA, { now })
	expect(entries).toEqual([
		{
			id: 'sec-a',
			bucketId: 'bucket-a',
			scope: 'user',
			bindingKey: ownerA,
			name: 'API_KEY',
			description: 'key',
			expiresAt: null,
			createdAt: now,
			updatedAt: now,
		},
	])
	await expect(
		getLiveSecretEntryMetadataById(db, ownerB, 'sec-a', now),
	).resolves.toBeNull()
	await expect(
		getLiveSecretEntryMetadataById(db, ownerA, 'sec-gone', now),
	).resolves.toBeNull()
})
