import { Buffer } from 'node:buffer'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgTransferAuditEvent } from '#worker/org-transfer/apply.ts'
import { logOrgTransferPhase } from '#worker/org-transfer/diagnostics.ts'
import { preparePublishedBundleArtifactPersist } from '#worker/package-runtime/published-bundle-artifact-persist.ts'
import {
	writePublishedBundleArtifact,
	writePublishedSourceSnapshot,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { getStagedJson } from '#worker/repo/chunked-kv-staging.ts'
import { readEntitySourceById } from '#worker/repo/entity-sources.ts'
import { verifyStagedPackageTransferCommit } from '#worker/repo/published-source-sync.ts'
import { readStagedCheckBundle } from '#worker/repo/staged-check-bundle.ts'
import type { TransferReleaseReview } from './release-plan.ts'
import { fingerprintTransferRelease } from './stage-release.ts'
import { requireStagedTransferCredentialNeeds } from './staged-credential-needs.ts'

type PreparedCutover = {
	statements: Array<D1PreparedStatement>
	audit: Array<OrgTransferAuditEvent>
}

export async function prepareTransferReleaseCutover(input: {
	env: Env
	from: OwnerId
	to: OwnerId
	actorUserId: string
	now: string
	review: TransferReleaseReview
	transferId: string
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
		if (!cutover || stage.expiresAt <= Date.now())
			throw new Error('The staged release expired.')
		await requireStagedTransferCredentialNeeds({ env, ...stage })
		const [source, files] = await Promise.all([
			readEntitySourceById(db, stage.sourceId),
			getStagedJson<Record<string, string>>({
				kv: env.BUNDLE_ARTIFACTS_KV,
				key: stage.filesKey,
			}),
			verifyStagedPackageTransferCommit({
				env,
				...stage,
				contentHash: stage.refHash,
			}),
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
		) {
			throw new Error(
				'The staged release no longer matches the reviewed content.',
			)
		}
		const published = { ...source, user_id: to, published_commit: stage.commit }
		// These payloads are keyed by the staged commit. The D1 batch makes
		// them live only after every package's payloads have been written.
		await writePublishedSourceSnapshot({ env, source: published, files })
		logOrgTransferPhase('cutover source snapshot complete', {
			packageIndex,
			durationMs: Date.now() - snapshotStarted,
			files: Object.keys(files).length,
		})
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
		const artifactsStarted = Date.now()
		let dependencyMetadataBytes = 0
		logOrgTransferPhase('cutover artifact writes start', {
			packageIndex,
			artifacts: stage.bundles.length,
		})
		for (const entry of stage.bundles) {
			const bundle = await readStagedCheckBundle({
				kv: env.BUNDLE_ARTIFACTS_KV,
				...entry,
			})
			if (!bundle) throw new Error('A staged bundle expired or changed.')
			const artifact = await preparePublishedBundleArtifactPersist({
				env,
				userId: to,
				source: published,
				...entry.target,
				...bundle,
				packageContext: {
					packageId: pkg.id,
					kodyId: cutover.kodyId,
					sourceId: stage.sourceId,
				},
			})
			if (!artifact) throw new Error('A staged bundle could not be prepared.')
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
