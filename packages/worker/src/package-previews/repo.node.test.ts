import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { readEntitlementResourceUsage } from '#worker/entitlements/service.ts'
import {
	listSavedPackagesByUserId,
	searchSavedPackagesByUserId,
} from '#worker/package-registry/repo.ts'
import { PackageAppRuntimeBridge } from '#worker/package-runtime/package-app.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import {
	loadPackagePreviewArtifact,
	persistPackagePreviewArtifact,
	replacePackagePreviewArtifact,
	type PackagePreviewArtifact,
} from './artifact.ts'
import { purgePackagePreviews } from './purge.ts'
import {
	createPackagePreviewShare,
	decidePackagePreviewGrantReview,
	getActivePackagePreview,
	getSharedPackagePreview,
	listActivePackagePreviews,
	listPackagePreviewsForPurge,
	listPreviewRuns,
	listPackagePreviewShares,
	maxPreviewStorageBuckets,
	recordPreviewRun,
	recordPreviewPromotion,
	registerActivePreviewStorage,
	reservePackagePreview,
	reservePackagePreviewRevision,
	revokePackagePreview,
	revokePackagePreviewShare,
	sealPackagePreview,
	settlePreviewPromotion,
	activatePackagePreviewRevision,
} from './repo.ts'

const now = Date.parse('2026-12-01T00:00:00Z')

function fixture(createdAt = now) {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE orgs (id TEXT PRIMARY KEY, deleted_at TEXT, suspended_at TEXT);
		CREATE TABLE org_memberships (org_id TEXT, user_id TEXT, role TEXT, deleted_at TEXT);
		INSERT INTO org_memberships VALUES ('org-a', 'owner', 'owner', NULL), ('org-a', 'member', 'member', NULL);
		CREATE TABLE saved_packages (
			id TEXT PRIMARY KEY, user_id TEXT, source_id TEXT, deleted_at TEXT, deleting_at TEXT,
			name TEXT, kody_id TEXT, description TEXT, tags_json TEXT DEFAULT '[]',
			search_text TEXT, has_app INTEGER DEFAULT 1, has_skills INTEGER DEFAULT 0,
			hidden INTEGER DEFAULT 0, is_private INTEGER DEFAULT 1, is_internet_visible INTEGER DEFAULT 0,
			locked_at TEXT, codemods_opted_out_at TEXT, redirect_page_to_app INTEGER DEFAULT 0,
			created_at TEXT, updated_at TEXT
		);
		INSERT INTO orgs (id) VALUES ('org-a'), ('org-b');
		INSERT INTO saved_packages (id, user_id, source_id, name, kody_id, description)
			VALUES ('app', 'org-a', 'source-a', '@org-a/app', 'app', 'Live app');
	`)
	sqlite.exec(
		readFileSync(
			new URL('../../migrations/0406-package-previews.sql', import.meta.url),
			'utf8',
		),
	)
	sqlite.exec(
		readFileSync(
			new URL(
				'../../migrations/0407-package-preview-purge-retries.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	const db = createD1FromSqlite(sqlite)
	sqlite.exec(
		readFileSync(
			new URL(
				'../../migrations/0408-package-preview-runs.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	sqlite.exec(
		readFileSync(
			new URL(
				'../../migrations/0409-package-preview-revisions.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	sqlite.exec(
		readFileSync(
			new URL(
				'../../migrations/0410-package-preview-grant-review.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	sqlite.exec(
		readFileSync(
			new URL(
				'../../migrations/0411-package-preview-shares.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	sqlite.exec(
		readFileSync(
			new URL(
				'../../migrations/0412-package-preview-promotion-base.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	sqlite.exec(
		readFileSync(
			new URL(
				'../../migrations/0413-package-preview-promotion-candidate.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	return {
		db,
		sqlite,
		reserve: (id: string, packageId = 'app', ttlSeconds?: number) =>
			reservePackagePreview({
				db,
				id,
				orgId: 'org-a',
				creatorUserId: 'person-a',
				sourcePackageId: packageId,
				sourceId: 'source-a',
				sourceCommit: 'commit-a',
				ttlSeconds,
				now: createdAt,
			}),
		read: (id: string, at = createdAt) =>
			getActivePackagePreview({ db, id, now: at }),
	}
}

test('preview shares bind the bearer to one origin and sealed revision and honor revocation and expiry', async () => {
	const { db, sqlite, reserve } = fixture()
	const previewId = 'preview-share'
	const orgId = 'org-a'
	const artifactDigest = 'sealed'
	const owner = { db, previewId, orgId, now }
	const auth = {
		db,
		id: 'share-a',
		origin: 'https://share.example.test',
		tokenDigest: 'digest-a',
		now,
	}
	try {
		await reserve(previewId, 'app', 60)
		await sealPackagePreview({
			db,
			id: previewId,
			orgId,
			creatorUserId: 'person-a',
			sourceCommit: 'commit-a',
			artifactDigest,
			now,
		})
		expect(
			await createPackagePreviewShare({
				...owner,
				...auth,
				artifactDigest: 'stale',
				expiresAt: new Date(now + 10_000).toISOString(),
			}),
		).toBeNull()
		expect(
			await createPackagePreviewShare({
				...owner,
				...auth,
				artifactDigest,
				expiresAt: new Date(now + 90_000).toISOString(),
			}),
		).toEqual({
			id: auth.id,
			created_at: new Date(now).toISOString(),
			expires_at: new Date(now + 60_000).toISOString(),
		})
		expect(await listPackagePreviewShares(owner)).toEqual([
			{
				id: auth.id,
				created_at: new Date(now).toISOString(),
				expires_at: new Date(now + 60_000).toISOString(),
			},
		])
		expect(
			await listPackagePreviewShares({ ...owner, orgId: 'org-b' }),
		).toEqual([])
		expect(await getSharedPackagePreview(auth)).toMatchObject({ id: previewId })
		expect(
			await getSharedPackagePreview({ ...auth, tokenDigest: 'wrong' }),
		).toBeNull()
		expect(
			await getSharedPackagePreview({
				...auth,
				origin: 'https://other.example.test',
			}),
		).toBeNull()
		expect(
			await getSharedPackagePreview({ ...auth, now: now + 60_000 }),
		).toBeNull()
		expect(
			await revokePackagePreviewShare({
				...owner,
				id: auth.id,
				orgId: 'org-b',
			}),
		).toBeNull()
		expect(await revokePackagePreviewShare({ ...owner, id: auth.id })).toEqual({
			id: auth.id,
		})
		expect(await getSharedPackagePreview(auth)).toBeNull()
		const second = { ...auth, id: 'share-b', tokenDigest: 'digest-b' }
		await createPackagePreviewShare({
			...owner,
			...second,
			artifactDigest,
			expiresAt: new Date(now + 10_000).toISOString(),
		})
		expect(
			await getSharedPackagePreview({ ...second, now: now + 10_000 }),
		).toBeNull()
		sqlite
			.prepare('UPDATE package_previews SET artifact_digest = ? WHERE id = ?')
			.run('updated', previewId)
		expect(await getSharedPackagePreview(second)).toBeNull()
		expect(
			await createPackagePreviewShare({
				...owner,
				...second,
				id: 'share-c',
				artifactDigest: 'updated',
				expiresAt: new Date(now + 10_000).toISOString(),
			}),
		).not.toBeNull()
		await revokePackagePreview({ db, id: previewId, orgId, now })
		expect(
			await getSharedPackagePreview({ ...second, id: 'share-c' }),
		).toBeNull()
	} finally {
		sqlite.close()
	}
})

test('preview logs start at the newest page and continue forward from a cursor', async () => {
	const { db, sqlite, reserve } = fixture(Date.now())
	const id = 'preview-logs'
	const artifactDigest = 'digest'
	try {
		await reserve(id)
		await sealPackagePreview({
			db,
			id,
			orgId: 'org-a',
			creatorUserId: 'person-a',
			sourceCommit: 'commit-a',
			artifactDigest,
		})
		for (let sequence = 1; sequence <= 12; sequence++) {
			await recordPreviewRun({
				db,
				id,
				artifactDigest,
				runId: String(sequence),
				surface: 'invoke',
				status: 'success',
				logs: [],
			})
		}
		const input = { db, id, orgId: 'org-a' }
		const sequences = async (after?: number) =>
			(await listPreviewRuns({ ...input, after })).map((run) => run.sequence)
		expect(await sequences()).toEqual([5, 6, 7, 8, 9, 10, 11, 12])
		expect(await sequences(0)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
		expect(await sequences(8)).toEqual([9, 10, 11, 12])
	} finally {
		sqlite.close()
	}
})

test('prod revisions require their own grant review and clear earlier approval', async () => {
	const { db, sqlite } = fixture(Date.now())
	try {
		const input = {
			db,
			id: 'prod-preview',
			orgId: 'org-a',
			creatorUserId: 'person-a',
			sourcePackageId: 'app',
			sourceId: 'source-a',
			sourceCommit: 'commit-a',
			promotionBaseCommit: 'main-at-creation',
			target: 'prod' as const,
		}
		await reservePackagePreview(input)
		const first = { ...input, artifactDigest: 'digest-a' }
		expect(await sealPackagePreview(first)).toBeNull()
		expect(
			await sealPackagePreview({ ...first, grantReviewJson: '{}' }),
		).toMatchObject({
			target: 'prod',
			source_commit: 'commit-a',
			artifact_digest: 'digest-a',
			grant_review_status: 'pending',
		})
		const decision = { ...first, ownerId: 'owner', profileId: 'profile-a' }
		expect(
			await decidePackagePreviewGrantReview({ ...decision, ownerId: 'member' }),
		).toBeNull()
		expect(
			await decidePackagePreviewGrantReview({
				...decision,
				sourceCommit: 'stale',
			}),
		).toBeNull()
		expect(await decidePackagePreviewGrantReview(decision)).toMatchObject({
			grant_review_status: 'approved',
			preview_profile_id: 'profile-a',
		})
		const update = {
			...input,
			promotionBaseCommit: 'main-at-update',
			expectedArtifactDigest: 'digest-a',
			sourceCommit: 'commit-b',
			artifactKey: 'revision-b',
			artifactDigest: 'digest-b',
			storageGeneration: null,
			grantReviewJson: '{"needs":[]}',
		}
		expect(await reservePackagePreviewRevision(update)).toEqual({
			artifact_key: 'revision-b',
		})
		const promotion = {
			db,
			id: input.id,
			orgId: input.orgId,
			artifactDigest: 'digest-a',
			commit: 'candidate',
		}
		expect(await recordPreviewPromotion(promotion)).toEqual({ id: input.id })
		expect(await activatePackagePreviewRevision(update)).toBeNull()
		await settlePreviewPromotion({ ...promotion, completed: false })
		expect(await activatePackagePreviewRevision(update)).toMatchObject({
			source_commit: 'commit-b',
			promotion_base_commit: 'main-at-creation',
			artifact_digest: 'digest-b',
			grant_review_status: 'pending',
			grant_review_json: update.grantReviewJson,
			grant_reviewed_by: null,
			grant_reviewed_at: null,
			preview_profile_id: null,
		})
		expect(await activatePackagePreviewRevision(update)).toBeNull()
		expect(await decidePackagePreviewGrantReview(decision)).toBeNull()
		expect(
			await decidePackagePreviewGrantReview({
				...update,
				ownerId: 'owner',
				profileId: null,
			}),
		).toMatchObject({
			grant_review_status: 'rejected',
			preview_profile_id: null,
		})
	} finally {
		sqlite.close()
	}
})

test('seals preview artifacts, refuses replacement and tampering, and purges revoked artifacts', async () => {
	const { db, sqlite, reserve } = fixture(Date.now())
	try {
		await reserve('preview')
		const values = new Map<string, string>()
		const purgePreviewRealtime = vi.fn(async () => ({ purged: true }))
		const env = {
			APP_DB: db,
			PACKAGE_REALTIME_SESSION: {
				idFromName: (name: string) => name,
				get: () => ({ purgePreviewRealtime }),
			},
			BUNDLE_ARTIFACTS_KV: {
				put: async (key: string, value: string) => values.set(key, value),
				get: async (key: string) => values.get(key) ?? null,
				delete: async (key: string) => values.delete(key),
			},
		} as unknown as Env
		const binary = Uint8Array.of(0, 97, 115, 109).buffer
		const artifact = {
			manifest: {
				name: '@org-a/app',
				exports: {},
				kody: {
					id: 'app',
					description: 'Preview app',
					app: { entry: 'app.js' },
				},
			},
			sourceFiles: { 'assets/index.html': '<p>preview</p>' },
			exactSourceBytes: {
				'assets/index.html': '77u/PHA+cHJldmlldzwvcD4=',
			},
			mockIntegrationApiBaseUrls: { fixture: 'https://upstream.example/v1' },
			bundle: {
				mainModule: 'app.js',
				modules: { 'app.js': 'export default {}' },
				dependencies: [],
				hydrated: {
					modules: { 'dep.wasm': { wasm: binary } },
					dynamicDependencyPackageIds: ['dependency'],
				},
			},
			client: null,
			mocks: {
				mainModule: 'mock.js',
				modules: { 'mock.js': 'export default {}' },
			},
		} satisfies PackagePreviewArtifact
		const id = 'preview'
		const input = {
			env,
			id,
			artifact,
			orgId: 'org-a',
			creatorUserId: 'person-a',
			sourceCommit: 'commit-a',
		}
		expect(await loadPackagePreviewArtifact({ env, id })).toBeNull()
		const sealed = await persistPackagePreviewArtifact(input)
		expect(sealed?.artifact_digest).toMatch(/^[a-f0-9]{64}$/)
		expect(
			await persistPackagePreviewArtifact({
				...input,
				artifact: { ...artifact, sourceFiles: {} },
			}),
		).toBeNull()
		const loaded = await loadPackagePreviewArtifact({ env, id })
		expect(loaded?.sourceFiles).toEqual(artifact.sourceFiles)
		expect(loaded?.exactSourceBytes).toEqual(artifact.exactSourceBytes)
		expect(loaded?.preview).toEqual({
			id,
			artifactDigest: sealed?.artifact_digest,
			manifest: artifact.manifest,
			mockIntegrationApiBaseUrls: artifact.mockIntegrationApiBaseUrls,
			bundle: artifact.bundle,
			client: null,
			mocks: artifact.mocks,
		})
		const previousDigest = sealed!.artifact_digest!
		const update = {
			...input,
			expectedArtifactDigest: previousDigest,
			sourceCommit: 'commit-b',
			resetStorage: true,
			artifact: {
				...artifact,
				sourceFiles: { 'assets/index.html': 'updated' },
			},
		}
		const revised = await replacePackagePreviewArtifact(update)
		expect(revised).toMatchObject({
			id,
			source_commit: 'commit-b',
			storage_generation: expect.any(String),
		})
		expect(await replacePackagePreviewArtifact(update)).toBeNull()
		expect(
			(await loadPackagePreviewArtifact({ env, id }))?.sourceFiles,
		).toEqual(update.artifact.sourceFiles)
		for (const [key, value] of values) values.set(key, value + ' ')
		expect(await loadPackagePreviewArtifact({ env, id })).toBeNull()
		await revokePackagePreview({ db, id, orgId: input.orgId })
		expect(await loadPackagePreviewArtifact({ env, id })).toBeNull()
		expect(
			await purgePackagePreviews(env, new Date(Date.now() + 6 * 60_000)),
		).toEqual({
			clearedBuckets: 0,
			failures: 0,
		})
		expect(values.size).toBe(0)
		expect(purgePreviewRealtime).toHaveBeenCalledOnce()
	} finally {
		sqlite.close()
	}
})

test('preview bucket registration caps new buckets without disabling existing ones', async () => {
	const { db, sqlite, reserve } = fixture(Date.now())
	try {
		await reserve('bounded')
		await sealPackagePreview({
			db,
			id: 'bounded',
			orgId: 'org-a',
			creatorUserId: 'person-a',
			sourceCommit: 'commit-a',
			artifactDigest: 'digest',
		})
		const register = (index: number) =>
			registerActivePreviewStorage({
				db,
				id: 'bounded',
				orgId: 'org-a',
				artifactDigest: 'digest',
				storageId: `preview:bounded:${index}`,
			})
		for (let i = 0; i < maxPreviewStorageBuckets; i++)
			expect(await register(i)).toEqual({ storage_id: `preview:bounded:${i}` })
		expect(await register(maxPreviewStorageBuckets)).toBeNull()
		expect(await register(0)).toEqual({ storage_id: 'preview:bounded:0' })
	} finally {
		sqlite.close()
	}
})

test('preview registration rejects names too long for StorageRunner to recover at purge', async () => {
	const { db, sqlite, reserve } = fixture(Date.now())
	try {
		await reserve('bounded')
		await sealPackagePreview({
			db,
			id: 'bounded',
			orgId: 'org-a',
			creatorUserId: 'person-a',
			sourceCommit: 'commit-a',
			artifactDigest: 'digest',
		})
		await expect(
			registerActivePreviewStorage({
				db,
				id: 'bounded',
				orgId: 'org-a',
				artifactDigest: 'digest',
				storageId: `preview:bounded:${'é'.repeat(520)}`,
			}),
		).rejects.toThrow('Preview storage ID is too long.')
		expect(
			sqlite.prepare('SELECT storage_id FROM package_preview_storage').all(),
		).toEqual([])
	} finally {
		sqlite.close()
	}
})

test('purge retries failed preview bucket clears and never clears an active preview', async () => {
	consoleWarn.mockImplementation(() => {})
	const { db, sqlite, reserve } = fixture()
	try {
		await reserve('active')
		await reserve('revoked')
		await reserve('expired', 'app', 1)
		sqlite.exec(`
			INSERT INTO package_preview_storage (preview_id, storage_id) VALUES ('revoked', 'preview:revoked:package%3Aapp');
			INSERT INTO package_preview_storage (preview_id, storage_id) VALUES ('active', 'preview:active:package%3Aapp');
		`)
		await revokePackagePreview({ db, id: 'revoked', orgId: 'org-a', now })
		expect(
			await registerActivePreviewStorage({
				db,
				id: 'revoked',
				orgId: 'org-a',
				artifactDigest: 'digest',
				storageId: 'preview:revoked:late',
			}),
		).toBeNull()
		const cleared: Array<string> = []
		let fail = true
		const env = {
			APP_DB: db,
			STORAGE_RUNNER: {
				idFromName: (name: string) => name,
				get: (name: string) => ({
					purgePreviewStorage: async () => {
						if (fail) throw new Error('storage is unavailable')
						cleared.push(name)
						return { purged: true }
					},
				}),
			},
		} as unknown as Env
		const at = new Date(now + 6 * 60_000)
		expect(await purgePackagePreviews(env, at)).toEqual({
			clearedBuckets: 0,
			failures: 1,
		})
		expect(consoleWarn).toHaveBeenCalledWith('package-preview-purge-failed', {
			id: 'revoked',
			error: expect.any(Error),
		})
		expect(
			sqlite.prepare('SELECT id FROM package_previews ORDER BY id').all(),
		).toEqual([{ id: 'active' }, { id: 'revoked' }])
		fail = false
		expect(await purgePackagePreviews(env, at)).toEqual({
			clearedBuckets: 0,
			failures: 0,
		})
		expect(
			await purgePackagePreviews(env, new Date(at.getTime() + 5 * 60_000)),
		).toEqual({
			clearedBuckets: 1,
			failures: 0,
		})
		expect(cleared).toEqual(['["org-a","preview:revoked:package%3Aapp"]'])
		expect(sqlite.prepare('SELECT id FROM package_previews').all()).toEqual([
			{ id: 'active' },
		])
	} finally {
		sqlite.close()
	}
})

test('failed purge candidates yield to an eligible preview beyond the batch limit', async () => {
	consoleWarn.mockImplementation(() => {})
	const { db, sqlite } = fixture()
	try {
		for (let i = 0; i < 11; i++) {
			const id = String(i).padStart(2, '0')
			sqlite
				.prepare(`INSERT INTO package_previews
				(id, org_id, creator_user_id, source_package_id, source_id, source_commit, target, created_at, expires_at)
				VALUES (?, 'org-a', 'person-a', 'app', 'source-a', 'commit-a', 'mock', ?, ?)`)
				.run(
					id,
					new Date(now).toISOString(),
					new Date(now + 1000).toISOString(),
				)
			if (i < 10)
				sqlite
					.prepare(
						'INSERT INTO package_preview_storage (preview_id, storage_id) VALUES (?, ?)',
					)
					.run(id, `preview:${id}:bucket`)
		}
		const at = new Date(now + 6 * 60_000)
		const env = {
			APP_DB: db,
			STORAGE_RUNNER: {
				idFromName: (name: string) => name,
				get: () => ({
					purgePreviewStorage: async () => {
						throw new Error('storage is unavailable')
					},
				}),
			},
		} as unknown as Env
		expect((await purgePackagePreviews(env, at)).failures).toBe(10)
		const next = new Date(at.getTime() + 5 * 60_000)
		expect(
			(
				await listPackagePreviewsForPurge(
					db,
					at.toISOString(),
					next.toISOString(),
				)
			)[0]?.id,
		).toBe('10')
		await purgePackagePreviews(env, next)
		expect(
			sqlite.prepare("SELECT id FROM package_previews WHERE id = '10'").get(),
		).toBeUndefined()
	} finally {
		sqlite.close()
	}
})

test('an active preview is excluded from saved-package listing, search, and quota usage', async () => {
	const { db, sqlite, reserve } = fixture()
	try {
		expect(await reserve('review-build')).not.toBeNull()
		const userId = ownerIdFromStored('org-a')
		const search = (query?: string) =>
			searchSavedPackagesByUserId(db, { userId, query, limit: 20, offset: 0 })
		const [listed, allResults, previewResults, usage] = await Promise.all([
			listSavedPackagesByUserId(db, { userId }),
			search(),
			search('review-build'),
			readEntitlementResourceUsage({
				db,
				userId,
				resource: 'saved_packages',
				now: new Date(now),
			}),
		])
		expect(listed.map((item) => item.id)).toEqual(['app'])
		expect(allResults.total).toBe(1)
		expect(allResults.items.map((item) => item.id)).toEqual(['app'])
		expect(previewResults).toEqual({ items: [], total: 0 })
		expect(usage).toBe(1)
	} finally {
		sqlite.close()
	}
})

test('the storage bridge isolates the app, bound imports and facets, and refuses revoked or mismatched builds', async () => {
	const createdAt = Date.now()
	const { db, sqlite, reserve } = fixture(createdAt)
	try {
		const seal = (id: string, artifactDigest: string) =>
			sealPackagePreview({
				db,
				id,
				orgId: 'org-a',
				creatorUserId: 'person-a',
				sourceCommit: 'commit-a',
				artifactDigest,
				now: createdAt,
			})
		const buckets: Array<string> = []
		const bridgeFor = (id: string, artifactDigest: string) => {
			const bridge = new PackageAppRuntimeBridge(
				{
					props: {
						userId: ownerIdFromStored('org-a'),
						packageId: 'app',
						sourceId: 'source-a',
						publishedCommit: 'commit-a',
						packageStorageGrantIds: ['app', 'dependency'],
						packageBindingToken: 'test-binding-token',
						preview: { id, artifactDigest },
					},
				} as never,
				{ APP_DB: db } as Env,
			)
			Object.assign(bridge, {
				getStorageRunner: (id: string) => ({
					getValue: async () => buckets.push(id),
				}),
			})
			return bridge
		}
		await reserve('first')
		await reserve('second')
		const first = bridgeFor('first', 'digest-a')
		const second = bridgeFor('second', 'digest-a')
		const root = (bridge: PackageAppRuntimeBridge) =>
			bridge.packageStorageGet({ packageId: 'app', key: 'key' })
		const dep = (bridge: PackageAppRuntimeBridge) =>
			bridge.packageBoundCall({
				token: 'test-binding-token',
				packageId: 'dependency',
				op: 'packageStorage',
				name: 'packageStorageGet',
				args: { key: 'key' },
			})
		await expect(root(first)).rejects.toThrow('Preview runtime is unavailable.')
		expect(await seal('first', 'digest-a')).toMatchObject({
			artifact_digest: 'digest-a',
		})
		expect(await seal('first', 'digest-b')).toBeNull()
		await seal('second', 'digest-a')
		for (const storageId of ['package:app', 'preview:second:package%3Aapp']) {
			expect(
				await registerActivePreviewStorage({
					db,
					id: 'first',
					orgId: 'org-a',
					artifactDigest: 'digest-a',
					storageId,
				}),
			).toBeNull()
		}
		expect(
			await first.settle('packageSecretGet', [{ alias: 'TOKEN' }]),
		).toEqual({
			ok: true,
			value: { value: 'kody-dev-mock-secret:TOKEN' },
		})
		expect(await first.settle('callCapability', [{ name: 'example' }])).toEqual(
			{
				ok: false,
				error: new Error('This operation is unavailable in mock previews.'),
			},
		)
		await expect(root(bridgeFor('first', 'digest-b'))).rejects.toThrow(
			'Preview runtime is unavailable.',
		)
		await root(first)
		await dep(first)
		await root(second)
		await dep(second)
		await first.storageGet({ storageId: 'app:facet', key: 'key' })
		expect(buckets).toEqual([
			'preview:first:package%3Aapp',
			'preview:first:package%3Adependency',
			'preview:second:package%3Aapp',
			'preview:second:package%3Adependency',
			'preview:first:app%3Afacet',
		])
		await revokePackagePreview({ db, id: 'first', orgId: 'org-a' })
		expect(
			await first.settle('packageSecretGet', [{ alias: 'TOKEN' }]),
		).toEqual({
			ok: false,
			error: new Error('Preview runtime is unavailable.'),
		})
		await expect(dep(first)).rejects.toThrow('Preview runtime is unavailable.')
		expect(buckets).toHaveLength(5)
	} finally {
		sqlite.close()
	}
})

test('lists by owner and releases capacity on explicit revocation', async () => {
	const { sqlite, db, reserve, read } = fixture()
	try {
		for (let i = 0; i < 5; i++) await reserve('preview-' + i)
		expect(await reserve('extra')).toBeNull()
		const list = (orgId: string) =>
			listActivePackagePreviews({ db, orgId, now })
		const revoke = (orgId: string) =>
			revokePackagePreview({ db, orgId, id: 'preview-0', now })
		expect(await list('org-b')).toEqual([])
		expect(await revoke('org-b')).toBeNull()
		expect(await list('org-a')).toHaveLength(5)
		expect(await revoke('org-a')).toEqual({ id: 'preview-0' })
		expect(await read('preview-0')).toBeNull()
		expect(await revoke('org-a')).toBeNull()
		expect(await list('org-a')).toHaveLength(4)
		expect(await reserve('extra')).not.toBeNull()
	} finally {
		sqlite.close()
	}
})

test('reserves mock previews separately from saved packages and expires on read', async () => {
	const { sqlite, reserve, read } = fixture()
	try {
		expect(await reserve('wrong-source', 'absent')).toBeNull()
		expect(await reserve('preview', 'app', 1)).toMatchObject({
			id: 'preview',
			target: 'mock',
			source_commit: 'commit-a',
			artifact_digest: null,
		})
		expect(await read('preview', now + 999)).not.toBeNull()
		expect(await read('preview', now + 1000)).toBeNull()
		expect(sqlite.prepare('SELECT id FROM saved_packages').all()).toEqual([
			{ id: 'app' },
		])
	} finally {
		sqlite.close()
	}
})

test('an expired finishing promotion can still be retried without renewing preview access', async () => {
	const { db, sqlite, reserve, read } = fixture()
	const id = 'finishing'
	const later = now + 60_000
	const before = new Date(later).toISOString()
	try {
		await reserve(id, 'app', 1)
		sqlite
			.prepare('UPDATE package_previews SET promotion_commit = ? WHERE id = ?')
			.run('candidate', id)
		expect(await read(id, later)).toBeNull()
		expect(
			await getActivePackagePreview({
				db,
				id,
				now: later,
				includeFinishing: true,
			}),
		).toMatchObject({ promotion_commit: 'candidate' })
		expect(await listPackagePreviewsForPurge(db, before, before)).toEqual([])
		expect(
			await revokePackagePreview({ db, id, orgId: 'org-a', now: later }),
		).toBeNull()
		await settlePreviewPromotion({
			db,
			id,
			commit: 'candidate',
			completed: true,
		})
		expect(await listPackagePreviewsForPurge(db, before, before)).toEqual([
			expect.objectContaining({ id, terminal: 1 }),
		])
	} finally {
		sqlite.close()
	}
})

test.each([
	[
		"UPDATE saved_packages SET user_id = 'org-b' WHERE id = 'app'",
		"UPDATE saved_packages SET user_id = 'org-a' WHERE id = 'app'",
	],
	[
		"UPDATE saved_packages SET source_id = 'source-b' WHERE id = 'app'",
		"UPDATE saved_packages SET source_id = 'source-a' WHERE id = 'app'",
	],
	[
		"UPDATE saved_packages SET deleted_at = '2026-12-01' WHERE id = 'app'",
		"UPDATE saved_packages SET deleted_at = NULL WHERE id = 'app'",
	],
	[
		"DELETE FROM saved_packages WHERE id = 'app'",
		"INSERT INTO saved_packages (id, user_id, source_id) VALUES ('app', 'org-a', 'source-a')",
	],
])(
	'revokes a preview permanently on source removal or transfer (%s)',
	async (remove, restore) => {
		const { sqlite, reserve, read } = fixture()
		try {
			await reserve('preview')
			sqlite.exec(remove)
			expect(await read('preview')).toBeNull()
			sqlite.exec(restore)
			expect(await read('preview')).toBeNull()
		} finally {
			sqlite.close()
		}
	},
)

test('enforces independent app and organization caps', async () => {
	const { sqlite, reserve } = fixture()
	try {
		for (let app = 0; app < 4; app++) {
			const packageId = 'app-' + app
			sqlite
				.prepare(
					'INSERT INTO saved_packages (id, user_id, source_id) VALUES (?, ?, ?)',
				)
				.run(packageId, 'org-a', 'source-a')
			for (let i = 0; i < 5; i++) {
				expect(await reserve(packageId + '-' + i, packageId)).not.toBeNull()
			}
			expect(await reserve(packageId + '-excess', packageId)).toBeNull()
		}
		expect(await reserve('org-excess')).toBeNull()
		await expect(reserve('invalid', 'app', 0)).rejects.toThrow(RangeError)
	} finally {
		sqlite.close()
	}
})
