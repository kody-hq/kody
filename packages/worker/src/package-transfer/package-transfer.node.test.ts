import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import {
	insertSavedPackage,
	resolveSavedPackageRef,
} from '#worker/package-registry/repo.ts'
import {
	readPackageOwnerRedirect,
	restorePackageOwnerRedirect,
} from '#worker/community/package-url.ts'
import { narrowOrgTransferSnapshotToPackages } from '#worker/package-transfer/narrow.ts'
import {
	type PackageOwnerRedirectRow,
	type PackageTransferDetails,
	reviewPackageTransfer,
} from '#worker/package-transfer/review.ts'
import { buildPackageTransferStatements } from '#worker/package-transfer/run.ts'
import {
	type OrgTransferScope,
	runOrgResourceTransfer,
} from '#worker/org-transfer/apply.ts'

import {
	createEffects,
	dst,
	dumpOwnedRows,
	now,
	packageJob,
	pkgA,
	pkgB,
	pkgC,
	seed,
	src,
} from '#worker/test-support/org-transfer.ts'

const jobsMock = vi.hoisted(() => ({ jobs: [] as Array<unknown> }))

const memoryVectorMock = vi.hoisted(() => ({
	deleteMemoryVector: vi.fn(async () => {}),
	upsertMemoryVector: vi.fn(async () => {}),
}))

vi.mock('#mcp/memory/memory-vectorize.ts', () => ({
	memoryVectorId: (memoryId: string) => `memory_${memoryId}`,
	deleteMemoryVector: memoryVectorMock.deleteMemoryVector,
	upsertMemoryVector: memoryVectorMock.upsertMemoryVector,
}))

vi.mock('#worker/jobs/jobs-data.ts', () => ({
	jobsData: () => ({
		listJobsForUser: async () => jobsMock.jobs,
	}),
}))

const hubMock = vi.hoisted(() => ({
	serverIds: {} as Record<string, Array<string>>,
}))

vi.mock('#worker/mcp-client/hub-transfer.ts', () => ({
	mcpClientHubTransferStub: ({ userId }: { userId: string }) => ({
		listServerIdsForTransfer: async () => hubMock.serverIds[userId] ?? [],
	}),
}))

beforeEach(() => {
	jobsMock.jobs = []
	hubMock.serverIds = { [src]: ['server-1'] }
	memoryVectorMock.deleteMemoryVector.mockClear()
	memoryVectorMock.upsertMemoryVector.mockClear()
})

function packageScope(input: {
	db: D1Database
	packageIds: Array<string>
	emittedTopics?: Map<string, Array<string>>
	sourceReferences?: Array<{ importerId: string; packageId: string }>
	freezes?: Array<string>
}): OrgTransferScope {
	const packageIds = new Set(input.packageIds)
	return {
		narrow: (snapshot) =>
			narrowOrgTransferSnapshotToPackages(snapshot, packageIds),
		async review({ plan, snapshot }) {
			const { results } = await input.db
				.prepare(
					`SELECT old_owner_id, old_slug, package_id FROM package_owner_redirects
					 WHERE old_owner_id IN (?, ?)`,
				)
				.bind(plan.from.id, plan.to.id)
				.all<PackageOwnerRedirectRow>()
			return reviewPackageTransfer({
				snapshot,
				plan,
				packageIds,
				emittedTopics: input.emittedTopics ?? new Map(),
				...(input.sourceReferences && {
					sourceReferences: input.sourceReferences,
				}),
				firstParty: { from: false, to: false },
				credentialMappings: [],
				ownerRedirects: results ?? [],
				followCounts: new Map(),
				baseUrl: 'https://kody.test',
			})
		},
		cleanupOrphans: true,
		keepInternetVisibility: false,
		statements: ({
			db,
			plan,
			details,
			backupKey,
			actorUserId,
			fingerprint,
			now,
		}) =>
			buildPackageTransferStatements({
				db,
				transferId: `transfer-${plan.from.id}`,
				fromOrgId: plan.from.id,
				toOrgId: plan.to.id,
				actorUserId,
				fingerprint,
				backupKey,
				details: details as PackageTransferDetails,
				now,
			}),
		auditActions: {
			out: 'org.packages_transferred_out',
			in: 'org.packages_transferred_in',
		},
		freezeStorage: {
			freeze: async ({ storageId }) => {
				input.freezes?.push(`freeze:${storageId}`)
			},
			unfreeze: async ({ storageId }) => {
				input.freezes?.push(`unfreeze:${storageId}`)
			},
		},
	}
}

async function transferPackages(input: {
	db: D1Database
	from: OwnerId
	to: OwnerId
	packageIds: Array<string>
	mode: 'dry-run' | 'apply'
	emittedTopics?: Map<string, Array<string>>
	sourceReferences?: Array<{ importerId: string; packageId: string }>
	freezes?: Array<string>
}) {
	return await runOrgResourceTransfer({
		db: input.db,
		effects: createEffects({ db: input.db, calls: [], backups: [] }),
		actorUserId: 'person-admin',
		fromOrgId: input.from,
		toOrgId: input.to,
		mode: input.mode,
		skipOrphans: false,
		scope: packageScope(input),
	})
}

test('package transfer dry-run moves only the selected package and no credentials', async () => {
	const { sqlite, db } = await seed()
	jobsMock.jobs = [
		packageJob(pkgA, 'nightly', 'src-alpha'),
		packageJob(pkgB, 'hourly', 'src-beta'),
	]
	const before = dumpOwnedRows(sqlite)
	const result = await transferPackages({
		db,
		from: src,
		to: dst,
		packageIds: [pkgA],
		mode: 'dry-run',
	})
	expect(dumpOwnedRows(sqlite)).toEqual(before)
	expect(result.outcome).toBe('planned')
	expect(result.refusals).toEqual([])
	expect(result.summary.packages).toEqual([
		{ id: pkgA, from_name: '@bradhave/alpha', to_name: '@haveman/alpha' },
	])
	expect(result.summary.jobs.map((job) => job.name)).toEqual(['nightly'])
	expect(result.summary.secrets).toEqual([])
	expect(result.summary.integrations).toEqual([])
	expect(result.summary.oauth_apps).toEqual([])
	expect(result.summary.mcp_servers).toEqual([])
	expect(result.summary.repos).toEqual([])
	const scope = result.summary.scope as PackageTransferDetails
	expect(scope.redirects_added).toEqual([
		{ old_owner_id: src, old_slug: 'alpha', package_id: pkgA },
	])
	expect(scope.package_secrets.map((entry) => entry.name)).toEqual([
		'PKG_TOKEN',
	])
	expect(result.summary.warnings.map((finding) => finding.code)).toContain(
		'package_secret_not_moved',
	)
})

test('package transfer apply keeps the id, forwards the old name, and leaves secrets', async () => {
	const { sqlite, db } = await seed()
	jobsMock.jobs = [packageJob(pkgA, 'nightly', 'src-alpha')]
	const freezes: Array<string> = []
	const result = await transferPackages({
		db,
		from: src,
		to: dst,
		packageIds: [pkgA],
		mode: 'apply',
		freezes,
	})
	expect(result.outcome).toBe('applied')
	const packages = sqlite
		.prepare('SELECT id, user_id, name FROM saved_packages ORDER BY id')
		.all()
	expect(packages).toEqual([
		{ id: pkgA, user_id: dst, name: '@haveman/alpha' },
		{ id: pkgB, user_id: src, name: '@bradhave/beta' },
		{ id: pkgC, user_id: src, name: '@bradhave/gamma' },
	])
	expect(
		sqlite.prepare('SELECT user_id FROM secret_buckets ORDER BY id').all(),
	).toEqual([{ user_id: src }, { user_id: src }])
	expect(
		sqlite
			.prepare('SELECT user_id FROM webhook_endpoints WHERE id = ?')
			.get('hook-1'),
	).toEqual({ user_id: dst })
	expect(freezes).toContain(`freeze:package:${pkgA}`)
	expect(
		sqlite
			.prepare(
				'SELECT old_owner_id, old_slug, package_id FROM package_owner_redirects',
			)
			.all(),
	).toEqual([{ old_owner_id: src, old_slug: 'alpha', package_id: pkgA }])
	expect(
		sqlite
			.prepare(
				'SELECT from_org_id, to_org_id, package_ids_json FROM package_transfers',
			)
			.all(),
	).toEqual([
		{
			from_org_id: src,
			to_org_id: dst,
			package_ids_json: JSON.stringify([pkgA]),
		},
	])

	const followed = await resolveSavedPackageRef(db, {
		userId: src,
		ref: 'alpha',
		match: 'slug',
		followRedirects: true,
	})
	expect(followed).toMatchObject({ id: pkgA, userId: dst })
	expect(
		await resolveSavedPackageRef(db, {
			userId: src,
			ref: 'alpha',
			match: 'slug',
		}),
	).toBeNull()

	// A new package named alpha in the old org takes the name back.
	const ended = await readPackageOwnerRedirect({
		db,
		userId: src,
		slug: 'alpha',
	})
	expect(ended).toMatchObject({ old_owner_id: src, package_id: pkgA })
	await insertSavedPackage(db, {
		id: 'pkg-alpha-claimer',
		user_id: src,
		name: '@src/alpha',
		description: 'claimer',
		tags_json: '[]',
		search_text: null,
		source_id: 'source-alpha-claimer',
		has_app: 0,
		has_skills: 0,
		hidden: 0,
		is_private: 1,
	})
	expect(
		sqlite.prepare('SELECT COUNT(*) AS n FROM package_owner_redirects').get(),
	).toEqual({ n: 0 })

	// While the claimer is live, a rolled-back save cannot revive the redirect.
	await restorePackageOwnerRedirect(db, ended!)
	expect(
		await readPackageOwnerRedirect({ db, userId: src, slug: 'alpha' }),
	).toBeNull()

	// A claiming save that rolls back puts the redirect back.
	sqlite
		.prepare(`DELETE FROM saved_packages WHERE id = 'pkg-alpha-claimer'`)
		.run()
	await restorePackageOwnerRedirect(db, ended!)
	expect(
		await readPackageOwnerRedirect({ db, userId: src, slug: 'alpha' }),
	).toEqual(ended)
})

test('moving a package back restores its name and drops the redirect', async () => {
	const { sqlite, db } = await seed()
	expect(
		(
			await transferPackages({
				db,
				from: src,
				to: dst,
				packageIds: [pkgA],
				mode: 'apply',
			})
		).outcome,
	).toBe('applied')
	const back = await transferPackages({
		db,
		from: dst,
		to: src,
		packageIds: [pkgA],
		mode: 'apply',
	})
	expect(back.outcome).toBe('applied')
	expect(
		sqlite
			.prepare('SELECT user_id, name FROM saved_packages WHERE id = ?')
			.get(pkgA),
	).toEqual({ user_id: src, name: '@bradhave/alpha' })
	expect(
		sqlite
			.prepare(
				'SELECT old_owner_id, old_slug, package_id FROM package_owner_redirects',
			)
			.all(),
	).toEqual([{ old_owner_id: dst, old_slug: 'alpha', package_id: pkgA }])
})

test('an old-org importer and a broken event edge block the package transfer', async () => {
	const { sqlite, db } = await seed()
	sqlite
		.prepare(
			`INSERT INTO published_bundle_artifacts (
				id, user_id, source_id, published_commit, artifact_kind, entry_point,
				kv_key, dependencies_json, created_at, updated_at
			) VALUES ('artifact-beta', ?, 'src-beta', 'commit-1', 'module', 'index.ts', 'kv-beta', ?, ?, ?)`,
		)
		.run(
			src,
			JSON.stringify([{ sourceId: 'src-alpha', publishedCommit: 'commit-1' }]),
			now,
			now,
		)
	sqlite
		.prepare(
			`INSERT INTO enablements (
				id, org_id, package_id, trigger_kind, trigger_name, instance_id,
				enabler_user_id, state, origin, enabled_at, updated_at
			) VALUES ('sub-1', ?, ?, 'subscription', '@bradhave/alpha.done', '', 'person-brad', 'on', 'enabled', ?, ?)`,
		)
		.run(src, pkgC, now, now)
	const result = await transferPackages({
		db,
		from: src,
		to: dst,
		packageIds: [pkgA],
		mode: 'apply',
		emittedTopics: new Map([[pkgA, ['@bradhave/alpha.done']]]),
	})
	expect(result.outcome).toBe('refused')
	expect(result.refusals.map((finding) => finding.code).sort()).toEqual([
		'event_edge_broken',
		'old_org_importer',
	])
	expect(
		sqlite.prepare('SELECT user_id FROM saved_packages WHERE id = ?').get(pkgA),
	).toEqual({ user_id: src })
	const together = await transferPackages({
		db,
		from: src,
		to: dst,
		packageIds: [pkgA, pkgB, pkgC],
		mode: 'dry-run',
		emittedTopics: new Map([[pkgA, ['@bradhave/alpha.done']]]),
	})
	expect(together.refusals).toEqual([])
})

test('a source reference to a moved package from an old-org package is a warning', async () => {
	const { db } = await seed()
	const result = await transferPackages({
		db,
		from: src,
		to: dst,
		packageIds: [pkgA],
		mode: 'dry-run',
		sourceReferences: [{ importerId: pkgB, packageId: pkgA }],
	})
	expect(result.refusals).toEqual([])
	expect(result.summary.warnings.map((finding) => finding.code)).toContain(
		'old_org_source_reference',
	)
})

test('a named signing secret the target lacks blocks only when no key is stored', async () => {
	const { sqlite, db } = await seed()
	sqlite
		.prepare(
			`UPDATE webhook_endpoints
			SET hmac_secret_name = 'SIGNING', hmac_secret_encrypted = NULL,
				hmac_verification_secret_encrypted = 'snapshot'
			WHERE id = 'hook-1'`,
		)
		.run()
	const missing = await transferPackages({
		db,
		from: src,
		to: dst,
		packageIds: [pkgA],
		mode: 'dry-run',
	})
	expect(missing.refusals.map((finding) => finding.code)).toEqual([
		'webhook_signing_secret_missing',
	])
	sqlite
		.prepare(
			`UPDATE webhook_endpoints SET hmac_secret_encrypted = 'sealed' WHERE id = 'hook-1'`,
		)
		.run()
	const stored = await transferPackages({
		db,
		from: src,
		to: dst,
		packageIds: [pkgA],
		mode: 'dry-run',
	})
	expect(stored.refusals).toEqual([])
})
