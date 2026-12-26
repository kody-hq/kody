import { DatabaseSync } from 'node:sqlite'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import type * as PackageAppProfilePublish from '#worker/package-runtime/package-app-profile-publish.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import {
	approvePackageCapabilitySet,
	CapabilityApprovalError,
} from './capability-approval-service.ts'
import { buildCapabilitySet } from './capability-set.ts'
import { emptyDependencySnapshot } from './dependency-snapshot.ts'

const profilePublish = vi.hoisted(() => ({
	applyApprovedPackageAppProfileGrants: vi.fn(async () => ({
		status: 'superseded' as const,
	})),
}))

vi.mock(
	'#worker/package-runtime/package-app-profile-publish.ts',
	async (importOriginal) => ({
		...(await importOriginal<typeof PackageAppProfilePublish>()),
		...profilePublish,
	}),
)

const compute = vi.hoisted(() => ({
	computePackageCapabilitySet: vi.fn(async () => ({
		capabilitySet: await buildCapabilitySet([]),
		declarations: {
			capabilities: [],
			credentials: [],
			storage: [],
			app: null,
			jobs: [],
		},
		dependencySnapshot: emptyDependencySnapshot({
			packageId: 'pkg-1',
			kodyId: 'app',
			sourceId: 'source-1',
			publishedCommit: 'commit-stale',
		}),
		publishedCommit: 'commit-stale',
		servingCommit: 'commit-serving',
	})),
}))

vi.mock('./compute-package-capability-set.ts', () => compute)

test('approvePackageCapabilitySet rejects when profile grants are superseded by a newer publish', async () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const ownerId = ownerIdFromStored('owner-1')
	const packageId = 'pkg-1'
	const sourceId = 'source-1'
	const now = '2026-01-01T00:00:00.000Z'

	sqlite
		.prepare(
			`INSERT INTO entity_sources (
				id, user_id, entity_kind, entity_id, repo_id, published_commit,
				serving_commit, manifest_path, source_root, created_at, updated_at
			) VALUES (?, ?, 'package', ?, 'repo-1', 'commit-stale', 'commit-stale', 'package.json', '', ?, ?)`,
		)
		.run(sourceId, String(ownerId), packageId, now, now)

	const savedPackage = {
		id: packageId,
		userId: ownerId,
		name: '@acme/app',
		kodyId: 'app',
		description: 'App',
		tags: [],
		searchText: null,
		sourceId,
		hasApp: true,
		appTitle: 'App',
		isInternetVisible: false,
		isPublic: false,
		createdAt: now,
		updatedAt: now,
	} as unknown as SavedPackageRecord

	const expectedFingerprint = (await buildCapabilitySet([])).fingerprint
	const env = { APP_DB: db } as unknown as Env

	const err = await approvePackageCapabilitySet({
		env,
		ownerUserId: ownerId,
		actorUserId: 'person-owner',
		savedPackage,
		requestUrl: 'https://kody.codes/approve',
		expectedFingerprint,
	}).catch((error: unknown) => error)
	if (!(err instanceof CapabilityApprovalError)) throw err
	expect(err.message).toMatch(/superseded/i)

	const approvalCount = sqlite
		.prepare(
			`SELECT COUNT(*) AS count FROM package_capability_approvals WHERE package_id = ?`,
		)
		.get(packageId) as { count: number }
	expect(approvalCount.count).toBe(0)
})
