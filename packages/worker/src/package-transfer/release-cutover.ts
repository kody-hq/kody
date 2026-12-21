import { Buffer } from 'node:buffer'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgTransferAuditEvent } from '#worker/org-transfer/apply.ts'
import { logOrgTransferPhase } from '#worker/org-transfer/diagnostics.ts'
import { OrgTransferStagingError } from '#worker/org-transfer/staging-error.ts'
import { orgTransferStagingStartedAt } from '#worker/org-transfer/staging-journal.ts'
import { preparePublishedBundleArtifactPersist } from '#worker/package-runtime/published-bundle-artifact-persist.ts'
import {
	prepareTransferCredentialNeedsCutoverStatement,
	writePublishedBundleArtifact,
	writePublishedSourceSnapshot,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { getStagedJson } from '#worker/repo/chunked-kv-staging.ts'
import { readEntitySourceById } from '#worker/repo/entity-sources.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { verifyStagedPackageTransferCommit } from '#worker/repo/published-source-sync.ts'
import { RemoteRefNotConfirmedError } from '#worker/repo/remote-ref-not-confirmed-error.ts'
import { readStagedCheckBundle } from '#worker/repo/staged-check-bundle.ts'
import type { TransferReleaseReview } from './release-plan.ts'
import {
	fingerprintTransferRelease,
	type TransferStage,
} from './stage-release.ts'
import { requireStagedTransferCredentialNeeds } from './staged-credential-needs.ts'
import {
	readActiveOrgTransferArtifactPlan,
	publishOrgTransferArtifactsStatements,
	saveOrgTransferArtifactBatch,
	type ArtifactPlanIndex,
} from './staged-artifact-journal.ts'
import { transferPayloadWriter } from './staged-artifact-payload.ts'

type PreparedCutover = {
	statements: Array<D1PreparedStatement>
	audit: Array<OrgTransferAuditEvent>
}

async function verifyCutoverSource(input: {
	env: Env
	from: OwnerId
	to: OwnerId
	stage: TransferStage
}) {
	const { env, from, to, stage } = input
	if (stage.expiresAt <= Date.now())
		throw new OrgTransferStagingError('staged_release_expired')
	const needs = await requireStagedTransferCredentialNeeds({
		env,
		...stage,
		raw: true,
	})
	const [source, files] = await Promise.all([
		readEntitySourceById(env.APP_DB, stage.sourceId),
		getStagedJson<Record<string, string>>({
			kv: env.BUNDLE_ARTIFACTS_KV,
			key: stage.filesKey,
		}),
		(async () => {
			try {
				await verifyStagedPackageTransferCommit({
					env,
					...stage,
					contentHash: stage.refHash,
				})
			} catch (error) {
				if (!(error instanceof RemoteRefNotConfirmedError)) throw error
				throw new OrgTransferStagingError('staged_git_ref_unavailable', {
					cause: error,
				})
			}
		})(),
	])
	if (
		!source ||
		!files ||
		source.repo_id !== stage.repoId ||
		source.user_id !== from ||
		source.published_commit !== stage.expectedHead ||
		(stage.requireServingHead &&
			(source.serving_commit ?? source.published_commit) !==
				stage.expectedHead) ||
		(await fingerprintTransferRelease(
			stage.expectedHead,
			files,
			stage.bundles,
		)) !== stage.contentHash
	)
		throw new OrgTransferStagingError('staged_release_changed')
	return {
		published: { ...source, user_id: to, published_commit: stage.commit },
		files,
		needs,
	}
}

async function prepareCutoverBundle(input: {
	env: Env
	to: OwnerId
	published: EntitySourceRow
	packageId: string
	kodyId: string
	entry: TransferStage['bundles'][number]
}) {
	const { env, to, published, packageId, kodyId, entry } = input
	const bundle = await readStagedCheckBundle({
		kv: env.BUNDLE_ARTIFACTS_KV,
		...entry,
	})
	if (!bundle) throw new OrgTransferStagingError('staged_bundle_unavailable')
	const artifact = await preparePublishedBundleArtifactPersist({
		env,
		userId: to,
		source: published,
		...entry.target,
		...bundle,
		packageContext: { packageId, kodyId, sourceId: published.id },
	})
	if (!artifact) throw new OrgTransferStagingError('staged_bundle_unavailable')
	return artifact
}

const transferArtifactBatchSize = 4

async function stageTransferArtifactBatch(input: {
	env: Env
	transferId: string
	sourceId: string
	part: 'snapshot' | 'linked' | 'template' | 'bundle'
	batchIndex: number
}) {
	const { env, transferId, sourceId, part, batchIndex } = input
	const { stage, kodyId, from, to, expiresAt } =
		await readActiveOrgTransferArtifactPlan({
			db: env.APP_DB,
			transferId,
			sourceId,
		})
	const createdAt = orgTransferStagingStartedAt(expiresAt)
	const write = transferPayloadWriter(env, transferId)
	if (part === 'snapshot') {
		const { published, files } = await verifyCutoverSource({
			env,
			from,
			to,
			stage,
		})
		await writePublishedSourceSnapshot({
			env,
			source: published,
			files,
			transfer: { id: transferId, createdAt, write },
		})
		return
	}
	const source = await readEntitySourceById(env.APP_DB, stage.sourceId)
	if (
		!source ||
		source.user_id !== from ||
		source.repo_id !== stage.repoId ||
		source.published_commit !== stage.expectedHead ||
		(stage.requireServingHead &&
			(source.serving_commit ?? source.published_commit) !== stage.expectedHead)
	) {
		throw new OrgTransferStagingError('staged_release_changed')
	}
	const published = { ...source, user_id: to, published_commit: stage.commit }
	const first = batchIndex * transferArtifactBatchSize
	const rows = []
	for (const entry of stage.bundles.slice(
		first,
		first + transferArtifactBatchSize,
	)) {
		if (
			part === 'template' &&
			(entry.target.artifactName != null ||
				(entry.target.kind !== 'app' && entry.target.kind !== 'app-client'))
		)
			continue
		const prepared = await prepareCutoverBundle({
			env,
			to,
			published,
			packageId: stage.packageId,
			kodyId,
			entry,
		})
		const kvKey = await writePublishedBundleArtifact({
			...prepared,
			artifact: { ...prepared.artifact, createdAt },
			transferId,
			stage: { part, write },
		})
		if (part === 'bundle') rows.push({ ...prepared.rowInput, kvKey })
	}
	if (part === 'bundle') {
		await saveOrgTransferArtifactBatch({
			db: env.APP_DB,
			transferId,
			sourceId,
			batchIndex,
			rows,
		})
	}
}

export async function stageOrgTransferArtifacts(input: {
	env: Env
	transferId: string
	plans: ReadonlyArray<ArtifactPlanIndex>
	checkpoint: (label: string, work: () => Promise<boolean>) => Promise<boolean>
}) {
	for (const [index, { sourceId, bundleCount }] of input.plans.entries()) {
		const label = `Stage package artifacts ${index + 1}`
		await input.checkpoint(`${label} snapshot`, async () => {
			await stageTransferArtifactBatch({
				...input,
				sourceId,
				part: 'snapshot',
				batchIndex: 0,
			})
			return true
		})
		for (const part of ['linked', 'template', 'bundle'] as const) {
			for (
				let batchIndex = 0;
				batchIndex * transferArtifactBatchSize < bundleCount;
				batchIndex++
			) {
				await input.checkpoint(
					`${label} ${part} batch ${batchIndex + 1}`,
					async () => {
						await stageTransferArtifactBatch({
							...input,
							sourceId,
							part,
							batchIndex,
						})
						return true
					},
				)
			}
		}
	}
}

export async function prepareTransferReleaseCutover(input: {
	env: Env
	from: OwnerId
	to: OwnerId
	actorUserId: string
	now: string
	review: TransferReleaseReview
	transferId: string
	stagedArtifacts?: true
}): Promise<PreparedCutover> {
	const { env, from, to, review, now } = input
	const db = env.APP_DB
	const statements: PreparedCutover['statements'] = []
	const audit: PreparedCutover['audit'] = []
	let packageIndex = 0
	for (const pkg of review.reviewed) {
		if (!('stage' in pkg.release)) continue
		const { stage } = pkg.release
		packageIndex++
		const snapshotStarted = Date.now()
		logOrgTransferPhase('cutover source snapshot start', { packageIndex })
		const cutover = pkg.cutover
		if (!cutover) throw new Error('The staged release expired.')
		statements.push(
			db
				.prepare(`SELECT CASE WHEN NOT EXISTS (
				SELECT 1 FROM package_transfer_staged_releases WHERE repo_id = ? AND ref = ?
				AND staged_commit = ? AND state = 'staged' AND expires_at > unixepoch('subsec') * 1000
			) THEN json('staged transfer ref expired') END`)
				.bind(stage.repoId, stage.ref, stage.commit),
			db
				.prepare(`UPDATE package_transfer_staged_releases SET transfer_id = ?, state = 'pending'
				WHERE repo_id = ? AND ref = ?`)
				.bind(input.transferId, stage.repoId, stage.ref),
			db
				.prepare(`SELECT CASE WHEN NOT EXISTS (
				SELECT 1 FROM entity_sources WHERE id = ? AND user_id = ? AND published_commit = ?
				AND (? = 0 OR COALESCE(serving_commit, published_commit) = ?)
				AND deleted_at IS NULL
			) THEN json('staged transfer source changed') END`)
				.bind(
					stage.sourceId,
					to,
					stage.expectedHead,
					stage.requireServingHead ? 1 : 0,
					stage.expectedHead,
				),
			db
				.prepare(`UPDATE entity_sources SET published_commit = ?, serving_commit = ?,
				held_commit = NULL, updated_at = ? WHERE id = ? AND user_id = ?
				AND deleted_at IS NULL`)
				.bind(stage.commit, stage.commit, now, stage.sourceId, to),
			db
				.prepare(`UPDATE package_app_authority SET profile_grants_commit = ?
				WHERE package_id = ? AND owner_id = ? AND profile_grants_commit = ?`)
				.bind(stage.commit, pkg.id, to, stage.expectedHead),
			db
				.prepare(
					`DELETE FROM published_bundle_artifacts WHERE source_id = ? AND user_id = ?`,
				)
				.bind(stage.sourceId, to),
		)
		let cutoverNeeds: unknown
		if (input.stagedArtifacts) {
			const [needs] = await Promise.all([
				requireStagedTransferCredentialNeeds({ env, ...stage, raw: true }),
				verifyStagedPackageTransferCommit({
					env,
					...stage,
					contentHash: stage.refHash,
				}),
			])
			cutoverNeeds = needs
			statements.push(
				...publishOrgTransferArtifactsStatements({
					db,
					transferId: input.transferId,
					stage,
					kodyId: cutover.kodyId,
					ownerId: to,
					now,
				}),
			)
		} else {
			const { published, files, needs } = await verifyCutoverSource({
				env,
				from,
				to,
				stage,
			})
			cutoverNeeds = needs
			await writePublishedSourceSnapshot({ env, source: published, files })
			logOrgTransferPhase('cutover source snapshot complete', {
				packageIndex,
				durationMs: Date.now() - snapshotStarted,
				files: Object.keys(files).length,
			})
			const artifactsStarted = Date.now()
			let dependencyMetadataBytes = 0
			logOrgTransferPhase('cutover artifact writes start', {
				packageIndex,
				artifacts: stage.bundles.length,
			})
			for (const entry of stage.bundles) {
				const artifact = await prepareCutoverBundle({
					env,
					to,
					published,
					packageId: pkg.id,
					kodyId: cutover.kodyId,
					entry,
				})
				await writePublishedBundleArtifact(artifact)
				const row = artifact.rowInput
				dependencyMetadataBytes += Buffer.byteLength(row.dependenciesJson)
				statements.push(
					db
						.prepare(`INSERT INTO published_bundle_artifacts (
				id, user_id, source_id, published_commit, artifact_kind, artifact_name,
				entry_point, kv_key, dependencies_json, built_in, built_context_name,
				bundle_sha256, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
						.bind(
							crypto.randomUUID(),
							to,
							stage.sourceId,
							stage.commit,
							row.artifactKind,
							row.artifactName,
							row.entryPoint,
							row.kvKey,
							row.dependenciesJson,
							row.builtIn ?? null,
							row.builtContextName ?? null,
							row.bundleSha256,
							now,
							now,
						),
				)
			}
			logOrgTransferPhase('cutover artifact writes complete', {
				packageIndex,
				durationMs: Date.now() - artifactsStarted,
				artifacts: stage.bundles.length,
				dependencyMetadataBytes,
			})
		}
		const credentialNeedsStatement =
			prepareTransferCredentialNeedsCutoverStatement({
				db,
				orgId: to,
				packageId: pkg.id,
				sourceId: stage.sourceId,
				publishedCommit: stage.commit,
				needs: cutoverNeeds,
			})
		if (credentialNeedsStatement) statements.push(credentialNeedsStatement)
		for (const previous of pkg.approvals.carried) {
			const approval = cutover.approval
			if (!approval)
				throw new Error('The staged capability approval is unavailable.')
			statements.push(
				db
					.prepare(`INSERT INTO package_capability_approvals (
				id, package_id, owner_user_id, published_commit, fingerprint, capability_set_json,
				dependency_snapshot_json, approved_by_user_id, approved_at, created_at, served_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
					.bind(
						String(previous['id']),
						pkg.id,
						to,
						stage.commit,
						approval.capabilitySet.fingerprint,
						JSON.stringify(approval.capabilitySet.entries),
						JSON.stringify(approval.dependencySnapshot),
						input.actorUserId,
						now,
						now,
						pkg.approvals.keepInternetVisible ? now : null,
					),
			)
			audit.push({
				orgId: to,
				packageId: pkg.id,
				action: 'package.capability_approval_carried_by_transfer',
				details: {
					approval_id: String(previous['id']),
					original_approver: String(previous['approved_by_user_id']),
					original_approved_at: String(previous['approved_at']),
					published_commit: stage.commit,
				},
			})
		}
		if (pkg.approvals.keepInternetVisible) {
			statements.push(
				db
					.prepare(`UPDATE saved_packages SET is_internet_visible = 1
				WHERE id = ? AND user_id = ? AND deleted_at IS NULL`)
					.bind(pkg.id, to),
			)
		}
	}
	return { statements, audit }
}
