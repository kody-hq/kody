import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { purgeExpiredPublishBuilds } from '#worker/publish-offload/store.ts'
import { authorizeStaticPreviewPass, issueStaticPreviewPass } from './access.ts'
import { cleanupPackagePreviews } from './cleanup.ts'
import {
	activateStaticPreview,
	adoptStaticPreviewDeployment,
	getActivePackagePreview,
	getStaticPackageDeployment,
	listActivePackagePreviews,
	reservePackagePreview,
	revokePackagePreview,
} from './repo.ts'

const now = Date.parse('2026-12-01T00:00:00.000Z')

test('scheduled cleanup removes revoked and expired previews and only unretained direct builds', async () => {
	const { db, sqlite, create } = setup()
	try {
		sqlite.exec('PRAGMA foreign_keys = ON')
		await create('expired', null, 60)
		await create('revoked', null)
		await create('active', null)
		await revokePackagePreview({
			db,
			orgId: 'org-a',
			previewId: 'revoked',
			now,
		})
		sqlite.exec(`
			INSERT INTO package_preview_passes VALUES ('token-hash', 'expired', 'https://preview.example', '2026-12-01T00:01:00Z', NULL);
			INSERT INTO publish_builds (id, status, expires_at, purpose)
			VALUES ('expired-build', 'sealed', '2026-12-01T00:30:00Z', 'direct_assets'),
				('active-build', 'sealed', '2026-12-01T00:30:00Z', 'direct_assets'),
				('git-build', 'sealed', '2026-12-01T00:30:00Z', 'git');
			UPDATE package_previews SET build_id = 'expired-build' WHERE id = 'expired';
			UPDATE package_previews SET build_id = 'active-build' WHERE id = 'active';
		`)
		const bucket = {
			list: async () => ({ objects: [], truncated: false }),
			delete: async () => {},
		} as unknown as R2Bucket
		const sweep = () =>
			cleanupPackagePreviews({
				env: { APP_DB: db, REPO_SESSION_BLOBS: bucket },
				now: new Date(now + 2 * 86400_000),
			})
		expect(await sweep()).toEqual({ previews: 2, builds: 1 })
		expect(await sweep()).toEqual({ previews: 0, builds: 0 })
		expect(sqlite.prepare('SELECT id FROM package_previews').all()).toEqual([
			{ id: 'active' },
		])
		expect(
			sqlite.prepare('SELECT token_sha256 FROM package_preview_passes').all(),
		).toEqual([])
		expect(
			sqlite.prepare('SELECT id FROM publish_builds ORDER BY id').all(),
		).toEqual([{ id: 'active-build' }, { id: 'git-build' }])
	} finally {
		sqlite.close()
	}
})

test('only the creator can attach the sealed direct build, and its bytes remain retained', async () => {
	const { db, sqlite, create } = setup()
	try {
		await create('preview', 'app')
		const insert = sqlite.prepare(
			`INSERT INTO publish_builds (id, package_id, requester_user_id, org_id, status, expires_at, document_sha256, purpose)
			VALUES (?, ?, 'person', 'org-a', 'sealed', ?, 'digest', ?)`,
		)
		const expiresAt = new Date(now + 60_000).toISOString()
		insert.run('git', 'preview', expiresAt, 'git')
		insert.run('wrong-preview', 'other', expiresAt, 'direct_assets')
		insert.run('direct', 'preview', expiresAt, 'direct_assets')
		const activate = (buildId: string, requesterUserId = 'person') =>
			activateStaticPreview({
				db,
				orgId: 'org-a',
				previewId: 'preview',
				requesterUserId,
				buildId,
				now,
			})
		expect(await activate('git')).toBeNull()
		expect(await activate('wrong-preview')).toBeNull()
		expect(await activate('direct', 'other')).toBeNull()
		expect(await activate('direct')).toMatchObject({
			build_id: 'direct',
			deployment_digest: 'digest',
		})
		const bucket = {
			list: async () => ({ objects: [], truncated: false }),
			delete: async () => {},
		} as unknown as R2Bucket
		expect(
			await purgeExpiredPublishBuilds({ db, bucket, now: now + 2 * 86400_000 }),
		).toBe(2)
		expect(sqlite.prepare('SELECT id FROM publish_builds').all()).toEqual([
			{ id: 'direct' },
		])
	} finally {
		sqlite.close()
	}
})

test('adoption retains the exact build after revocation and fences conflicting publishes', async () => {
	const { db, sqlite, create } = setup()
	try {
		await create('first', 'app')
		await create('stale', 'app')
		sqlite.exec(`
			INSERT INTO publish_builds (id, package_id, requester_user_id, org_id, status, expires_at, document_sha256, purpose)
			VALUES ('build-a', 'first', 'person', 'org-a', 'sealed', '2026-12-01T00:30:00Z', 'digest-a', 'direct_assets'),
			       ('build-b', 'stale', 'person', 'org-a', 'sealed', '2026-12-01T00:30:00Z', 'digest-b', 'direct_assets');
			UPDATE package_previews SET build_id = 'build-a', deployment_digest = 'digest-a' WHERE id = 'first';
			UPDATE package_previews SET build_id = 'build-b', deployment_digest = 'digest-b' WHERE id = 'stale';
		`)
		const adopt = (previewId: string, expectedPublishAttempt = 1) =>
			adoptStaticPreviewDeployment({
				db,
				previewId,
				orgId: 'org-a',
				packageId: 'app',
				sourceId: 'source',
				expectedCommit: 'base',
				expectedPublishAttempt,
				now,
			})
		sqlite.exec("UPDATE saved_packages SET locked_at = 'locked'")
		expect(await adopt('first')).toBeNull()
		sqlite.exec(
			'UPDATE saved_packages SET locked_at = NULL, is_internet_visible = 1',
		)
		expect(await adopt('first')).toBeNull()
		sqlite.exec('UPDATE saved_packages SET is_internet_visible = 0')
		expect(await adopt('first', 0)).toBeNull()
		sqlite.exec('UPDATE entity_sources SET publish_attempt_seq = 2')
		expect(await adopt('first')).toBeNull()
		expect(await adopt('first', 2)).toBeNull()
		sqlite.exec('UPDATE entity_sources SET published_attempt = 2')
		expect(await adopt('first', 2)).toEqual({
			build_id: 'build-a',
			deployment_digest: 'digest-a',
		})
		expect(await adopt('first', 2)).toMatchObject({ build_id: 'build-a' })
		expect(await adopt('stale', 2)).toBeNull()
		await revokePackagePreview({ db, orgId: 'org-a', previewId: 'first', now })
		const loadDeployment = (orgId = 'org-a', sourceId = 'source') =>
			getStaticPackageDeployment({ db, packageId: 'app', orgId, sourceId })
		expect(await loadDeployment()).toEqual({
			build_id: 'build-a',
			deployment_digest: 'digest-a',
		})
		expect(await loadDeployment('org-b')).toBeNull()
		expect(await loadDeployment('org-a', 'other-source')).toBeNull()
		const bucket = {
			list: async () => ({ objects: [], truncated: false }),
			delete: async () => {},
		} as unknown as R2Bucket
		const sweep = () =>
			purgeExpiredPublishBuilds({ db, bucket, now: now + 2 * 86400_000 })
		expect(await sweep()).toBe(0)
		sqlite.exec("UPDATE entity_sources SET published_commit = 'next'")
		expect(await sweep()).toBe(0)
		sqlite.exec("UPDATE entity_sources SET serving_commit = 'next'")
		expect(await loadDeployment()).toBeNull()
		expect(await sweep()).toBe(1)
		expect(await adopt('stale', 2)).toBeNull()
	} finally {
		sqlite.close()
	}
})

test('standalone adoption attaches only to its newly created app and preserves the sealed digest', async () => {
	const { db, sqlite, create } = setup()
	try {
		await create('standalone', null)
		sqlite.exec(`
			INSERT INTO publish_builds (id, package_id, requester_user_id, org_id, status, expires_at, document_sha256, purpose)
			VALUES ('first-build', 'standalone', 'person', 'org-a', 'sealed', '2026-12-01T00:30:00Z', 'first-digest', 'direct_assets');
			UPDATE package_previews SET build_id = 'first-build', deployment_digest = 'first-digest' WHERE id = 'standalone';
			INSERT INTO saved_packages (id, user_id, source_id) VALUES ('new-app', 'org-a', 'new-source');
			INSERT INTO entity_sources VALUES ('new-source', 'org-a', 'package', 'new-app', 'initial', 'initial', NULL, 1, 1, NULL);
		`)
		const adopted = await adoptStaticPreviewDeployment({
			db,
			orgId: 'org-a',
			previewId: 'standalone',
			packageId: 'new-app',
			sourceId: 'new-source',
			expectedCommit: 'initial',
			expectedPublishAttempt: 1,
			now,
		})
		expect(adopted).toEqual({
			build_id: 'first-build',
			deployment_digest: 'first-digest',
		})
		expect(
			await getStaticPackageDeployment({
				db,
				orgId: 'org-a',
				packageId: 'new-app',
				sourceId: 'new-source',
			}),
		).toEqual(adopted)
	} finally {
		sqlite.close()
	}
})

test('scheduled cleanup retries chunk deletion without losing the expired build', async () => {
	const { db, sqlite } = setup()
	try {
		sqlite.exec(`
			INSERT INTO publish_builds (id, status, expires_at, purpose)
			VALUES ('expired-build', 'sealed', '2026-12-01T00:30:00Z', 'direct_assets');
			INSERT INTO publish_build_chunks (build_id) VALUES ('expired-build');
			CREATE TRIGGER refuse_chunk_delete BEFORE DELETE ON publish_build_chunks
			BEGIN SELECT RAISE(ABORT, 'chunk deletion failed'); END;
		`)
		const bucket = {
			list: async () => ({ objects: [], truncated: false }),
		} as unknown as R2Bucket
		const sweep = (elapsedMs = 0) =>
			cleanupPackagePreviews({
				env: { APP_DB: db, REPO_SESSION_BLOBS: bucket },
				now: new Date(now + 2 * 86400_000 + elapsedMs),
			})
		await expect(sweep()).rejects.toThrow('chunk deletion failed')
		expect(sqlite.prepare('SELECT id FROM publish_builds').all()).toEqual([
			{ id: 'expired-build' },
		])

		sqlite.exec('DROP TRIGGER refuse_chunk_delete')
		expect(await sweep()).toEqual({ previews: 0, builds: 0 })
		expect(await sweep(5 * 60_000)).toEqual({ previews: 0, builds: 1 })
		expect(sqlite.prepare('SELECT id FROM publish_builds').all()).toEqual([])
		expect(
			sqlite.prepare('SELECT build_id FROM publish_build_chunks').all(),
		).toEqual([])
	} finally {
		sqlite.close()
	}
})

test('a static preview pass is bound to one exact origin and preview, read-only, and revoked on source transfer', async () => {
	const { db, sqlite, create } = setup()
	try {
		await create('attached', 'app', 60)
		await create('other', null, 60)
		const origin = 'https://p-attached--site--owner.example.com'
		const issue = () =>
			issueStaticPreviewPass({
				db,
				orgId: 'org-a',
				previewId: 'attached',
				origin,
				ttlSeconds: 120,
				now,
			})
		expect(await issue()).toBeNull()
		sqlite.exec("UPDATE package_previews SET deployment_digest = 'digest'")
		const pass = await issue()
		expect(pass?.expiresAt).toBe(new Date(now + 60_000).toISOString())
		const authorize = (
			method: string,
			requestOrigin: string,
			previewId = 'attached',
			at = now,
			token = pass!.token,
		) =>
			authorizeStaticPreviewPass({
				db,
				previewId,
				request: new Request(requestOrigin, { method }),
				token,
				now: at,
			})
		for (const method of ['GET', 'HEAD']) {
			expect(await authorize(method, origin)).toMatchObject({ id: 'attached' })
		}
		expect(await authorize('POST', origin)).toBeNull()
		expect(await authorize('GET', 'https://wrong.example.com')).toBeNull()
		expect(await authorize('GET', origin, 'other')).toBeNull()
		expect(await authorize('GET', origin, 'attached', now, '')).toBeNull()
		expect(await authorize('GET', origin, 'attached', now + 60_000)).toBeNull()
		sqlite.exec(
			"UPDATE package_previews SET kind = 'full_stack' WHERE id = 'attached'",
		)
		expect(await issue()).toBeNull()
		expect(await authorize('GET', origin)).toBeNull()
		sqlite.exec(
			"UPDATE package_previews SET kind = 'static' WHERE id = 'attached'",
		)
		sqlite.exec("UPDATE saved_packages SET user_id = 'org-b'")
		expect(await authorize('GET', origin)).toBeNull()
	} finally {
		sqlite.close()
	}
})

function setup() {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE orgs (id TEXT PRIMARY KEY, deleted_at TEXT, suspended_at TEXT);
		CREATE TABLE saved_packages (
			id TEXT PRIMARY KEY, user_id TEXT, source_id TEXT, deleting_at TEXT, deleted_at TEXT,
			has_app INTEGER NOT NULL DEFAULT 1, locked_at TEXT, is_internet_visible INTEGER NOT NULL DEFAULT 0
		);
		CREATE TABLE entity_sources (
			id TEXT PRIMARY KEY, user_id TEXT, entity_kind TEXT, entity_id TEXT,
			serving_commit TEXT, published_commit TEXT, held_commit TEXT, publish_attempt_seq INTEGER,
			published_attempt INTEGER, deleted_at TEXT
		);
		CREATE TABLE publish_builds (
			id TEXT PRIMARY KEY, package_id TEXT, org_id TEXT, requester_user_id TEXT,
			status TEXT, expires_at TEXT, document_sha256 TEXT
		);
		CREATE TABLE publish_build_chunks (build_id TEXT);
		INSERT INTO orgs (id) VALUES ('org-a'), ('org-b');
		INSERT INTO saved_packages (id, user_id, source_id) VALUES ('app', 'org-a', 'source');
		INSERT INTO entity_sources VALUES ('source', 'org-a', 'package', 'app', 'base', 'base', NULL, 1, 1, NULL);
	`)
	for (const name of [
		'0401-package-previews',
		'0402-package-static-deployments',
	])
		sqlite.exec(
			readFileSync(
				new URL(`../../migrations/${name}.sql`, import.meta.url),
				'utf8',
			),
		)
	const db = createD1FromSqlite(sqlite)
	const create = (id: string, source: 'app' | null, ttlSeconds?: number) =>
		reservePackagePreview({
			db,
			id,
			orgId: 'org-a',
			creatorUserId: 'person',
			hostLabel: `p-${id}--site--owner`,
			destinationLeaf: 'site',
			kind: 'static',
			source: source ? { packageId: source, sourceId: 'source' } : null,
			now,
			ttlSeconds,
		})
	return { db, sqlite, create }
}

test('reservations cap concurrent pending previews per package and org', async () => {
	const { db, sqlite, create } = setup()
	try {
		const attached = await Promise.all(
			Array.from({ length: 6 }, (_, i) => create(`attached-${i}`, 'app')),
		)
		expect(attached.filter(Boolean)).toHaveLength(5)
		const standalone = await Promise.all(
			Array.from({ length: 20 }, (_, i) => create(`standalone-${i}`, null)),
		)
		expect(standalone.filter(Boolean)).toHaveLength(15)
		expect(
			await listActivePackagePreviews({ db, orgId: 'org-a', now }),
		).toHaveLength(20)
		expect(
			await listActivePackagePreviews({ db, orgId: 'org-b', now }),
		).toEqual([])
		expect(sqlite.prepare('SELECT id FROM saved_packages').all()).toEqual([
			{ id: 'app' },
		])
		await expect(create('too-long', null, 30 * 86400 + 1)).rejects.toThrow(
			/30 days/,
		)
	} finally {
		sqlite.close()
	}
})

test.each([
	[
		'transfer and transfer back',
		"UPDATE saved_packages SET user_id = 'org-b'; UPDATE saved_packages SET user_id = 'org-a'",
	],
	['hard delete', 'DELETE FROM saved_packages'],
	[
		'soft delete and restore',
		"UPDATE saved_packages SET deleted_at = 'deleted'; UPDATE saved_packages SET deleted_at = NULL",
	],
])('%s permanently revokes the attached preview', async (_name, mutation) => {
	const { db, sqlite, create } = setup()
	try {
		const preview = await create('attached', 'app')
		expect(preview).not.toBeNull()
		sqlite.exec(mutation)
		expect(
			await getActivePackagePreview({ db, target: { id: 'attached' }, now }),
		).toBeNull()
		expect(
			sqlite
				.prepare('SELECT revoked_at FROM package_previews WHERE id = ?')
				.get('attached'),
		).toMatchObject({
			revoked_at: expect.any(String),
		})
	} finally {
		sqlite.close()
	}
})

test('expired previews and previews explicitly revoked by their org are not active', async () => {
	const { db, sqlite, create } = setup()
	try {
		const preview = await create('short-lived', null, 1)
		expect(
			await getActivePackagePreview({
				db,
				target: { hostLabel: preview!.host_label },
				now,
			}),
		).not.toBeNull()
		expect(
			await getActivePackagePreview({
				db,
				target: { id: 'short-lived' },
				now: now + 1000,
			}),
		).toBeNull()
		expect(
			await revokePackagePreview({
				db,
				orgId: 'org-b',
				previewId: 'short-lived',
				now,
			}),
		).toBe(false)
		expect(
			await revokePackagePreview({
				db,
				orgId: 'org-a',
				previewId: 'short-lived',
				now,
			}),
		).toBe(true)
		expect(
			await getActivePackagePreview({ db, target: { id: 'short-lived' }, now }),
		).toBeNull()
	} finally {
		sqlite.close()
	}
})
