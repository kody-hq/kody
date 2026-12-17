import { expect } from 'vitest'
import { runOrgResourceTransfer } from '#worker/org-transfer/apply.ts'
import {
	commitOrgTransferStagingStatements,
	markOrgTransferStagingVerified,
	startOrgTransferStaging,
} from '#worker/org-transfer/staging-journal.ts'
import type { OrgTransferStorageManifest } from '#worker/org-transfer/stage-storage.ts'
import { pkgA } from '#worker/test-support/org-transfer.ts'
import {
	readPublishedSourceSnapshot,
	buildPublishedBundleArtifactKvKey,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { getStagedJson } from '#worker/repo/chunked-kv-staging.ts'
import { writeStagedCheckBundle } from '#worker/repo/staged-check-bundle.ts'
import { fingerprintTransferRelease } from './stage-release.ts'
import { stageOrgTransferArtifacts } from './release-cutover.ts'
import {
	saveOrgTransferArtifactPlans,
	type ArtifactPlanIndex,
} from './staged-artifact-journal.ts'
import type { TransferReleaseReview } from './release-plan.ts'
import { verifyOrgTransferArtifactPayloads } from './staged-artifact-payload.ts'
import { transferArtifactKey } from '#worker/package-runtime/transfer-artifact-keys.ts'

type Checkpoint = Parameters<typeof stageOrgTransferArtifacts>[0]['checkpoint']
type BeforeCutover = (
	kv: KVNamespace,
	review: TransferReleaseReview,
) => Promise<void>

export async function applyStagedArtifacts(input: {
	env: Env
	args: Omit<Parameters<typeof runOrgResourceTransfer>[0], 'mode'> & {
		transferId: string
	}
	expectedFingerprint: string
	beforeCutover: (review: TransferReleaseReview) => Promise<void>
	checkpoint: Checkpoint
}) {
	const { env, args, beforeCutover, checkpoint, expectedFingerprint } = input
	const { APP_DB: db } = env
	let prepared: {
		manifest: OrgTransferStorageManifest
		plans: Array<ArtifactPlanIndex>
	} | null = null
	await runOrgResourceTransfer({
		...args,
		mode: 'apply',
		expectedFingerprint: expectedFingerprint,
		storageApply: {
			phase: 'stage',
			async start(manifest, review) {
				if (review) await beforeCutover(review)
				await startOrgTransferStaging(db, {
					...manifest,
					transferId: args.transferId,
				})
				const plans = await saveOrgTransferArtifactPlans({
					db,
					transferId: args.transferId,
					review,
				})
				expect(
					await saveOrgTransferArtifactPlans({
						db,
						transferId: args.transferId,
						review,
					}),
				).toEqual(plans)
				await expect(
					saveOrgTransferArtifactPlans({
						db,
						transferId: `${args.transferId}-inactive`,
						review,
					}),
				).rejects.toThrow('Staged artifact plan is no longer active.')
				prepared = { manifest, plans }
			},
		},
	})
	if (prepared === null)
		throw new Error('Fixture could not prepare the transfer.')
	const { manifest, plans } = prepared as {
		manifest: OrgTransferStorageManifest
		plans: Array<ArtifactPlanIndex>
	}
	await stageOrgTransferArtifacts({
		env,
		transferId: args.transferId,
		plans,
		checkpoint,
	})
	return runOrgResourceTransfer({
		...args,
		mode: 'apply',
		expectedFingerprint: expectedFingerprint,
		storageApply: {
			phase: 'commit',
			manifest,
			stagedArtifacts: true,
			async verify() {
				await verifyOrgTransferArtifactPayloads(env, args.transferId)
				await markOrgTransferStagingVerified(db, {
					transferId: args.transferId,
					fingerprint: manifest.fingerprint,
				})
				return []
			},
			statements: () =>
				commitOrgTransferStagingStatements(db, {
					transferId: args.transferId,
					fingerprint: manifest.fingerprint,
				}),
			committed: async () => false,
		},
	})
}

export async function expectDurableArtifactReplay(
	fixture: (beforeCutover: BeforeCutover) => Promise<{
		env: Env
		sqlite: { prepare(sql: string): { all(...args: Array<string>): unknown } }
		applyStaged: (checkpoint: Checkpoint) => Promise<unknown>
	}>,
) {
	const { env, sqlite, applyStaged } = await fixture(async (kv, review) => {
		const release = review.reviewed.find(({ id }) => id === pkgA)!.release
		if (!('stage' in release)) throw new Error('Expected a staged release')
		const reviewedStage = release.stage
		const bundle = await writeStagedCheckBundle({
			kv,
			stagingKey: 'fixture-durable-artifact',
			bundle: {
				mainModule: 'index.ts',
				modules: { 'index.ts': 'export default 1' },
				dependencies: [],
			},
			writes: new Map(),
		})
		const files = (await getStagedJson<Record<string, string>>({
			kv,
			key: reviewedStage.filesKey,
		}))!
		const batches = [
			{
				...bundle,
				target: {
					kind: 'module' as const,
					bundleKind: 'module' as const,
					entryPoint: 'index.ts',
				},
			},
		]
		reviewedStage.bundles = batches
		reviewedStage.contentHash = await fingerprintTransferRelease(
			reviewedStage.expectedHead,
			files,
			batches,
		)
	})
	const identity = {
		env,
		sourceId: 'src-alpha',
		publishedCommit: 'renamed-commit',
	}
	const labels: Array<string> = []
	const bundleKey = transferArtifactKey(
		buildPublishedBundleArtifactKvKey({
			...identity,
			kind: 'module',
			entryPoint: 'index.ts',
		}),
		'transfer',
	)
	const put = env.BUNDLE_ARTIFACTS_KV.put.bind(env.BUNDLE_ARTIFACTS_KV)
	let shouldFail = true
	env.BUNDLE_ARTIFACTS_KV.put = async (key, value, options) => {
		if (key === bundleKey && shouldFail) {
			shouldFail = false
			throw new Error('Fixture artifact write failed')
		}
		await put(key, value, options)
	}
	expect(
		await applyStaged(async (label, work) => {
			labels.push(label)
			if (label === 'Stage package artifacts 1 bundle batch 1')
				await expect(work()).rejects.toThrow('Fixture artifact write failed')
			expect(await work()).toBe(true)
			expect(await work()).toBe(true)
			expect(await readPublishedSourceSnapshot(identity)).toBeNull()
			return true
		}),
	).toMatchObject({ outcome: 'applied' })
	expect(labels).toEqual(
		expect.arrayContaining([
			'Stage package artifacts 1 snapshot',
			'Stage package artifacts 1 linked batch 1',
			'Stage package artifacts 1 template batch 1',
			'Stage package artifacts 1 bundle batch 1',
		]),
	)
	expect(await readPublishedSourceSnapshot(identity)).not.toBeNull()
	expect(
		sqlite
			.prepare(
				'SELECT kv_key FROM published_bundle_artifacts WHERE source_id = ? AND published_commit = ?',
			)
			.all(identity.sourceId, identity.publishedCommit),
	).toEqual([
		{ kv_key: expect.stringMatching(/^org-transfer-artifacts:transfer:/) },
	])
}
