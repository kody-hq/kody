import { expect, test, vi } from 'vitest'
import { loadPublishedCredentialNeeds } from '#worker/credentials/credential-needs-closure.ts'
import {
	buildPublishedCredentialNeedsKvKey,
	prepareTransferCredentialNeedsCutoverStatement,
	readPublishedCredentialNeeds,
	writePublishedCredentialNeeds,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { dst, now, pkgA, seed, src } from '#worker/test-support/org-transfer.ts'
import { prepareTransferReleaseCutover } from './release-cutover.ts'
import type { TransferReleaseReview } from './release-plan.ts'
import type { TransferStage } from './stage-release.ts'

const git = vi.hoisted(() => ({
	verify: vi.fn(),
}))

vi.mock('#worker/repo/published-source-sync.ts', () => ({
	verifyStagedPackageTransferCommit: (...args: Parameters<typeof git.verify>) =>
		git.verify(...args),
}))

test('staged cutover atomically publishes credential needs in D1 so readers see them on a KV miss', async () => {
	git.verify.mockResolvedValue(undefined)
	const { sqlite, db } = await seed()
	const { kv } = createMemoryKvNamespace()
	const env = { APP_DB: db, BUNDLE_ARTIFACTS_KV: kv } as unknown as Env
	const sourceId = 'src-alpha'
	const oldCommit = 'commit-1'
	const stagedCommit = 'commit-alpha-renamed'
	const stageRef = 'refs/kody/transfer-stage/test-stage'
	const expiresAt = Date.now() + 60_000
	const closure = [
		{
			key: 'fixture',
			kind: 'secret' as const,
			provider: 'fixture',
			description: 'Fixture secret',
			multiple: false,
			ownerCredentialForVisitors: true as const,
		},
	]
	const closureKey = buildPublishedCredentialNeedsKvKey({
		sourceId,
		publishedCommit: stagedCommit,
	})
	await writePublishedCredentialNeeds({
		env,
		sourceId,
		publishedCommit: stagedCommit,
		needs: closure,
	})

	sqlite
		.prepare(
			`INSERT INTO package_transfer_staged_releases
				(repo_id, ref, source_id, branch, old_commit, staged_commit, expires_at, state)
			VALUES (?, ?, ?, 'main', ?, ?, ?, 'staged')`,
		)
		.run('repo-alpha', stageRef, sourceId, oldCommit, stagedCommit, expiresAt)

	sqlite
		.prepare(
			`INSERT INTO org_transfer_staging
				(transfer_id, source_owner_id, target_owner_id, fingerprint, storage_ids_json, expires_at_ms, state)
			VALUES ('transfer-atomic', ?, ?, 'fp', '[]', ?, 'staging')`,
		)
		.run(src, dst, expiresAt)

	const stage: TransferStage = {
		packageId: pkgA,
		repoId: 'repo-alpha',
		sourceId,
		branch: 'main',
		expectedHead: oldCommit,
		requireServingHead: false,
		ref: stageRef,
		commit: stagedCommit,
		refHash: 'ref-hash',
		contentHash: 'content-hash',
		filesKey: 'package-transfer:files:unused',
		bundles: [],
		expiresAt,
	}
	sqlite
		.prepare(
			`INSERT INTO org_transfer_artifact_plans (transfer_id, source_id, plan_json)
			VALUES ('transfer-atomic', ?, ?)`,
		)
		.run(sourceId, JSON.stringify({ stage, kodyId: 'alpha' }))
	const review: TransferReleaseReview = {
		reports: [],
		hasReviewedPlan: true,
		remember: async () => {},
		reviewed: [
			{
				id: pkgA,
				release: { stage },
				cutover: { kodyId: 'alpha', approval: null },
				approvals: {
					dispositions: [],
					carried: [],
					keepInternetVisible: false,
				},
				report: {} as TransferReleaseReview['reviewed'][number]['report'],
			},
		],
	}

	const cutover = await prepareTransferReleaseCutover({
		env,
		from: src,
		to: dst,
		actorUserId: 'admin-1',
		now,
		review,
		transferId: 'transfer-atomic',
		stagedArtifacts: true,
	})

	// Simulate the org transfer D1 commit batch: ownership updates followed by cutover statements.
	await db.batch([
		db
			.prepare('UPDATE entity_sources SET user_id = ? WHERE id = ?')
			.bind(dst, sourceId),
		db
			.prepare('UPDATE saved_packages SET user_id = ? WHERE id = ?')
			.bind(dst, pkgA),
		...cutover.statements,
	])

	const row = sqlite
		.prepare(
			`SELECT org_id, package_id, source_id, published_commit, complete, payload_json
			FROM package_app_credential_needs
			WHERE source_id = ? AND published_commit = ?`,
		)
		.get(sourceId, stagedCommit) as {
		org_id: string
		package_id: string
		source_id: string
		published_commit: string
		complete: number
		payload_json: string
	} | null
	expect(row).toMatchObject({
		org_id: dst,
		package_id: pkgA,
		source_id: sourceId,
		published_commit: stagedCommit,
		complete: 1,
	})
	expect(row!.payload_json).toBe(JSON.stringify(closure))

	// Simulate cross-region KV lag: the KV key is missing after D1 pointers advance.
	await kv.delete(closureKey)
	expect(
		await readPublishedCredentialNeeds({
			env,
			sourceId,
			publishedCommit: stagedCommit,
		}),
	).toBeNull()

	const needs = await loadPublishedCredentialNeeds({
		env,
		userId: dst,
		sourceId,
		packageAppCache: true,
		loadManifest: async () => ({
			name: '@dst/alpha',
			exports: {},
			kody: { id: 'alpha', description: 'Alpha' },
		}),
	})
	expect(needs).toEqual([
		{
			...closure[0],
			supplier: 'publisher',
		},
	])

	await expect(
		readPublishedCredentialNeeds({
			env,
			sourceId,
			publishedCommit: stagedCommit,
			packageAppCache: true,
		}),
	).resolves.toBeNull()

	// An explicit KV "null" payload must stay missing rather than falling back to D1.
	await writePublishedCredentialNeeds({
		env,
		sourceId,
		publishedCommit: stagedCommit,
		needs: null,
	})
	await expect(
		loadPublishedCredentialNeeds({
			env,
			userId: dst,
			sourceId,
			loadManifest: async () => ({
				name: '@dst/alpha',
				exports: {},
				kody: { id: 'alpha', description: 'Alpha' },
			}),
		}),
	).rejects.toThrow(/Published credential needs are missing/)
})

test('prepareTransferCredentialNeedsCutoverStatement skips payloads over 1 MiB', async () => {
	const { db } = await seed()
	const huge = [{ key: 'big', description: 'x'.repeat(1_048_600) }]
	expect(
		prepareTransferCredentialNeedsCutoverStatement({
			db,
			orgId: dst,
			packageId: pkgA,
			sourceId: 'src-alpha',
			publishedCommit: 'commit-huge',
			needs: huge,
		}),
	).toBeNull()
})
