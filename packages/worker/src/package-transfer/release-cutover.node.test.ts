import { expect, test, vi } from 'vitest'
import { runOrgResourceTransfer } from '#worker/org-transfer/apply.ts'
import { putStagedJson } from '#worker/repo/chunked-kv-staging.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import {
	createEffects,
	dst,
	dumpOwnedRows,
	now,
	pkgA,
	pkgB,
	seed,
	src,
} from '#worker/test-support/org-transfer.ts'
import { prepareTransferReleaseCutover } from './release-cutover.ts'
import { reviewTransferReleases } from './release-plan.ts'
import {
	fingerprintTransferRelease,
	transferSnapshotRepoFiles,
	type TransferStage,
} from './stage-release.ts'
import {
	expireTransferReleases,
	reconcileTransferReleases,
} from './reconcile-releases.ts'
import { rewriteTransferRelease } from './renamed-release.ts'

const git = vi.hoisted(() => ({
	verify: vi.fn(),
	reconcile: vi.fn(),
	delete: vi.fn(),
}))
const approvedCapabilities = [
	{ kind: 'realtime', anonymousRealtime: 'receive' },
]
vi.mock('#worker/jobs/jobs-data.ts', () => ({
	jobsData: () => ({ listJobsForUser: async () => [] }),
}))
vi.mock('#worker/mcp-client/hub-transfer.ts', () => ({
	mcpClientHubTransferStub: ({ userId }: { userId: string }) => ({
		listServerIdsForTransfer: async () => (userId === src ? ['server-1'] : []),
	}),
}))
vi.mock('#worker/repo/published-source-sync.ts', () => ({
	verifyStagedPackageTransferCommit: git.verify,
	reconcileStagedPackageTransferBranch: git.reconcile,
	deleteStagedPackageTransferRef: git.delete,
}))
vi.mock('./stage-release.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('./stage-release.ts')>()),
	stageRenamedTransferRelease: async ({ packageId }: { packageId: string }) =>
		packageId === pkgA ? { stage } : { failure: 'no_published_source' },
}))
vi.mock('./review-staged-capabilities.ts', () => ({
	reviewStagedTransferCapabilities: async () => ({
		capabilitySet: {
			fingerprint: 'approved-capabilities',
			entries: approvedCapabilities,
		},
		dependencySnapshot: { root: { kodyId: 'alpha' } },
	}),
}))

let stage: TransferStage

test('renames literal require specifiers in a source-root snapshot using repository paths', async () => {
	const manifestPath = 'packages/demo/package.json'
	const source = { source_root: 'packages/demo', manifest_path: manifestPath }
	const local = {
		'package.json': JSON.stringify({
			name: '@before/demo',
			version: '0.0.1',
			kody: { id: 'demo', description: 'Fixture package' },
		}),
		'index.ts': "const dep = require('kody:@before/lib/helpers')",
	}
	const files = transferSnapshotRepoFiles(source, local)
	expect(transferSnapshotRepoFiles(source, files)).toBe(files)
	const rewritten = await rewriteTransferRelease({
		files,
		manifestPath,
		targetName: '@after/demo',
		fromSlug: 'before',
		toSlug: 'after',
		renames: new Map([['@before/lib', '@after/lib']]),
	})
	expect(rewritten.edits).toEqual([manifestPath, 'packages/demo/index.ts'])
	expect(rewritten.files['packages/demo/index.ts']).toBe(
		'const dep = require("kody:@after/lib/helpers")',
	)
})

test('expiry gives other staged refs a turn when a batch fails', async () => {
	const { sqlite, db } = await seed()
	for (let index = 0; index < 11; index++) {
		sqlite
			.prepare(
				`INSERT INTO package_transfer_staged_releases
			 (repo_id, ref, source_id, branch, old_commit, staged_commit, expires_at)
			 VALUES ('repo', ?, 'src', 'main', 'old', 'new', ?)`,
			)
			.run(`ref-${index}`, index)
	}
	git.delete.mockImplementation(async ({ ref }) => {
		if (ref !== 'ref-10') throw new Error('Unavailable')
	})
	const env = { APP_DB: db } as Env
	await expireTransferReleases(env, new Date(100))
	expect(git.delete).not.toHaveBeenCalledWith(
		expect.objectContaining({ ref: 'ref-10' }),
	)
	await expireTransferReleases(env, new Date(101))
	expect(git.delete).toHaveBeenCalledWith(
		expect.objectContaining({ ref: 'ref-10' }),
	)
	expect(
		sqlite
			.prepare('SELECT COUNT(*) AS count FROM package_transfer_staged_releases')
			.get(),
	).toEqual({ count: 10 })
})

async function fixture() {
	const { sqlite, db } = await seed()
	const { kv } = createMemoryKvNamespace()
	const env = { APP_DB: db, BUNDLE_ARTIFACTS_KV: kv } as Env
	const files = { 'kody.json': '{"name":"@example/alpha"}' }
	stage = {
		packageId: pkgA,
		sourceId: 'src-alpha',
		repoId: 'repo-alpha',
		expectedHead: 'commit-1',
		commit: 'renamed-commit',
		branch: 'main',
		ref: `refs/kody/staged/${'a'.repeat(64)}`,
		refHash: 'a'.repeat(64),
		filesKey: 'staged-files',
		expiresAt: Date.now() + 60_000,
		contentHash: await fingerprintTransferRelease('commit-1', files, []),
		bundles: [],
	}
	await putStagedJson({
		kv,
		key: stage.filesKey,
		value: files,
		expirationTtl: 60,
	})
	sqlite
		.prepare(`INSERT INTO package_transfer_staged_releases
		(repo_id, ref, source_id, branch, old_commit, staged_commit, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
		.run(
			stage.repoId,
			stage.ref,
			stage.sourceId,
			stage.branch,
			stage.expectedHead,
			stage.commit,
			stage.expiresAt,
		)
	sqlite
		.prepare(
			'UPDATE saved_packages SET is_internet_visible = 1 WHERE id IN (?, ?)',
		)
		.run(pkgA, pkgB)
	for (const [id, packageId] of [
		['approval-a', pkgA],
		['approval-b', pkgB],
	]) {
		sqlite
			.prepare(`INSERT INTO package_capability_approvals
			(id, package_id, owner_user_id, published_commit, fingerprint, capability_set_json,
			approved_by_user_id, approved_at, created_at)
			VALUES (?, ?, ?, 'commit-1', 'approved-capabilities', '{}', 'original', ?, ?)`)
			.run(id!, packageId!, src, now, now)
	}
	const effects = createEffects({
		db,
		calls: [],
		backups: [],
		overrides: {
			reviewReleases: (input) =>
				reviewTransferReleases({
					...input,
					env,
					baseUrl: 'https://example.test',
					mappingsMoved: [],
				}),
			prepareReleaseCutover: (input) =>
				prepareTransferReleaseCutover({ ...input, env }),
		},
	})
	const args = {
		db,
		effects,
		actorUserId: 'person-brad',
		fromOrgId: src,
		toOrgId: dst,
		skipOrphans: true,
		transferId: 'transfer',
	}
	const dry = await runOrgResourceTransfer({ ...args, mode: 'dry-run' })
	expect(dry.refusals).toEqual([])
	return {
		env,
		sqlite,
		dry,
		apply: () =>
			runOrgResourceTransfer({
				...args,
				mode: 'apply',
				expectedFingerprint: dry.fingerprint,
			}),
	}
}

test.each(['fast_forwarded', 'main_moved'] as const)(
	'commits D1 cutover before reconciliation: %s',
	async (outcome) => {
		const { env, sqlite, dry, apply } = await fixture()
		expect(dry.summary.package_releases).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					id: pkgA,
					approvals: expect.arrayContaining([
						expect.objectContaining({ id: 'approval-a', action: 'carry' }),
					]),
				}),
				expect.objectContaining({
					id: pkgB,
					approvals: expect.arrayContaining([
						expect.objectContaining({
							id: 'approval-b',
							action: 'reset',
							staging_failure: 'no_published_source',
						}),
					]),
				}),
			]),
		)
		expect(dry.summary.orphans).toContainEqual({
			table: 'package_capability_approvals',
			key: 'approval-a',
			reason:
				'Source approval is replaced by a carried approval in the target organization.',
		})
		const assertCutover = () => {
			expect(
				sqlite
					.prepare(
						'SELECT user_id, published_commit, serving_commit FROM entity_sources WHERE id = ?',
					)
					.get(stage.sourceId),
			).toEqual({
				user_id: dst,
				published_commit: stage.commit,
				serving_commit: stage.commit,
			})
			expect(
				sqlite
					.prepare(
						'SELECT user_id, is_internet_visible FROM saved_packages WHERE id = ?',
					)
					.get(pkgA),
			).toEqual({ user_id: dst, is_internet_visible: 1 })
		}
		expect(await apply()).toMatchObject({
			outcome: 'applied',
			refusals: [],
			failure: null,
		})
		assertCutover()
		expect(
			sqlite
				.prepare(
					'SELECT user_id, is_internet_visible FROM saved_packages WHERE id = ?',
				)
				.get(pkgB),
		).toEqual({ user_id: dst, is_internet_visible: 0 })
		expect(
			sqlite
				.prepare(
					'SELECT id, approved_by_user_id, published_commit, capability_set_json FROM package_capability_approvals',
				)
				.all(),
		).toEqual([
			{
				id: 'approval-a',
				approved_by_user_id: 'person-brad',
				published_commit: stage.commit,
				capability_set_json: JSON.stringify(approvedCapabilities),
			},
		])
		expect(
			sqlite
				.prepare(
					"SELECT payload_json FROM org_audit_outbox WHERE payload_json LIKE '%carried_by_transfer%'",
				)
				.get()?.['payload_json'],
		).toEqual(expect.stringContaining('original_approved_at'))
		git.reconcile.mockImplementationOnce(async () => {
			assertCutover()
			return outcome
		})
		const parked = await reconcileTransferReleases(env, 'transfer')
		expect(parked).toEqual(
			outcome === 'main_moved'
				? [
						{
							source_id: stage.sourceId,
							reason: expect.stringContaining('compare-and-swap'),
						},
					]
				: [],
		)
		assertCutover()
	},
)

test.each(['hash mismatch', 'expiry'])(
	'refuses %s without touching source rows or Git',
	async (failure) => {
		const { env, sqlite, apply } = await fixture()
		if (failure === 'expiry') {
			vi.spyOn(Date, 'now').mockReturnValue(stage.expiresAt + 1)
		} else {
			await putStagedJson({
				kv: env.BUNDLE_ARTIFACTS_KV,
				key: stage.filesKey,
				value: { 'kody.json': '{}' },
				expirationTtl: 60,
			})
		}
		const before = dumpOwnedRows(sqlite)
		git.reconcile.mockClear()
		try {
			expect(await apply()).toMatchObject({
				outcome: 'refused',
				refusals: expect.arrayContaining([
					expect.objectContaining({
						message: expect.stringContaining('Run a fresh dry run'),
					}),
				]),
			})
			expect(dumpOwnedRows(sqlite)).toEqual(before)
			expect(git.reconcile).not.toHaveBeenCalled()
		} finally {
			vi.restoreAllMocks()
		}
	},
)
