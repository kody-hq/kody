import type { PackageTransferTimings } from './timings.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { summarizeInvocationError } from '#worker/package-invocations/invocation-error-summary.ts'
import { mapWithConcurrency } from '#worker/concurrency.ts'
import {
	transferredPackageName,
	type OrgTransferPlan,
} from '#worker/org-transfer/plan.ts'
import type { OrgTransferSnapshot } from '#worker/org-transfer/snapshot.ts'
import { getServedPackageCapabilityApproval } from '#worker/package-capabilities/capability-approvals-repo.ts'
import {
	getStagedJson,
	putStagedJson,
} from '#worker/repo/chunked-kv-staging.ts'
import { isolatedArtifactRebuildStagingTtlSeconds } from '#worker/repo/isolated-artifact-rebuild.ts'
import { planTransferredPackageApprovals } from './approval-disposition.ts'
import { reviewStagedTransferCapabilities } from './review-staged-capabilities.ts'
import {
	checkUnstagedTransferDependencies,
	stageRenamedTransferRelease,
	subscriberRevisionRefusal,
	type TransferStage,
	type TransferStageCheckpoint,
	type TransferStageFailure,
} from './stage-release.ts'
import { StagedTransferCredentialNeedsUnavailable } from './staged-credential-needs.ts'
import type { VerifiedSubscriptionRepoint } from './subscription-repoints.ts'
import type { VerifiedDependencyRewrite } from './dependency-rewrites.ts'
import {
	loadStagedTransferPackages,
	type StagedTransferPackageRef,
} from '#worker/package-runtime/staged-transfer-packages.ts'
import { runWithStagedTransferPackages } from '#worker/package-runtime/staged-transfer-overlay.ts'
import {
	orderCoMovingPackages,
	readCoMovingImports,
} from './co-moving-order.ts'

type ReviewSubject = {
	id: string
	release: { stage: TransferStage } | TransferStageFailure
}

type StoredPlan = {
	from: string
	to: string
	actor: string
	packages: Array<ReviewSubject>
}

function transferPlanKey(
	fingerprint: string,
	actorUserId: string,
	jobId?: string,
) {
	const key = `package-transfer:plan:${fingerprint}:${actorUserId}`
	return jobId ? `${key}:${jobId}` : key
}

export async function reviewTransferReleases(input: {
	env: Env
	baseUrl: string
	plan: OrgTransferPlan
	snapshot: OrgTransferSnapshot
	actorUserId: string
	expectedFingerprint?: string
	canStage: boolean
	maxPackages?: number
	signal?: AbortSignal
	checkpoint?: TransferStageCheckpoint
	dryRunJobId?: string
	stagingTtlSeconds?: number
	timings?: PackageTransferTimings
	subscriptionRepoints?: ReadonlyArray<VerifiedSubscriptionRepoint>
	dependencyRewrites?: ReadonlyArray<VerifiedDependencyRewrite>
	mappingsMoved: Parameters<
		typeof reviewStagedTransferCapabilities
	>[0]['mappingsMoved']
}) {
	const { env, plan, snapshot, actorUserId } = input
	input.timings?.setStagingTotal(plan.moves.saved_packages.length)
	const stagingBudgetExceeded =
		input.maxPackages !== undefined &&
		plan.moves.saved_packages.length > input.maxPackages
	const batchRenames = new Map(
		plan.moves.saved_packages.map((row) => [
			String(row['name']),
			transferredPackageName(row, plan.to.slug),
		]),
	)
	const renames = new Map(batchRenames)
	for (const rewrite of input.dependencyRewrites ?? []) {
		renames.set(rewrite.from, rewrite.to)
	}
	const rewriteTargets = new Map(
		input.dependencyRewrites?.map((rewrite) => [rewrite.to, rewrite]),
	)
	const rewriteSources = new Set(
		input.dependencyRewrites?.map((rewrite) => rewrite.from),
	)
	const kv = env.BUNDLE_ARTIFACTS_KV
	const expected = input.expectedFingerprint
	const stored =
		expected && /^[0-9a-f]{64}$/u.test(expected)
			? await getStagedJson<StoredPlan>({
					kv,
					key: transferPlanKey(expected, actorUserId, input.dryRunJobId),
				})
			: null
	const prior =
		stored &&
		stored.from === plan.from.id &&
		stored.to === plan.to.id &&
		stored.actor === actorUserId
			? stored
			: null
	const stageConcurrency =
		!input.checkpoint &&
		input.signal &&
		input.canStage &&
		plan.moves.saved_packages.length > 1
			? 2
			: 1
	const reviewPackage = async (
		row: (typeof plan.moves.saved_packages)[number],
		staging: {
			stagedDependencies?: ReadonlyArray<StagedTransferPackageRef>
			refused?: TransferStageFailure
		} = {},
	) => {
		input.signal?.throwIfAborted()
		const id = String(row['id'])
		const finishStage = input.timings?.start('staging', id)
		const sourceId = String(row['source_id'])
		const repoints = (input.subscriptionRepoints ?? []).filter(
			(row) => row.packageId === id,
		)
		const subscriptions = new Map(
			repoints.map((row) => [row.fromTopic, row.toTopic]),
		)
		const subscriberCommit = repoints[0]?.subscriberCommit
		const requiredEmittedTopics = (input.subscriptionRepoints ?? [])
			.filter((row) => row.movingEmitter && row.emitterPackageId === id)
			.map((row) => row.toTopic)
		const dependencyContext = {
			env,
			sourceId,
			from: plan.from,
			to: plan.to,
			targetName: transferredPackageName(row, plan.to.slug),
			renames,
		}
		let release: ReviewSubject['release'] = staging.refused
			? staging.refused
			: stagingBudgetExceeded
				? {
						failure: 'renamed_build_failed',
						message: `The transfer exceeds the staging budget of ${input.maxPackages} packages. No release was staged.`,
					}
				: (prior?.packages.find((pkg) => pkg.id === id)?.release ??
					(input.canStage
						? await stageRenamedTransferRelease({
								...dependencyContext,
								rewriteTargets,
								baseUrl: input.baseUrl,
								packageId: id,
								subscriptions,
								subscriberCommit,
								requiredEmittedTopics,
								signal: input.signal,
								checkpoint: input.checkpoint,
								dryRunJobId: input.dryRunJobId,
								stagingTtlSeconds: input.stagingTtlSeconds,
								timings: input.timings,
								serialBuildChunks: stageConcurrency > 1,
								stagedDependencies: staging.stagedDependencies,
							})
						: { failure: 'no_published_source' }))
		input.signal?.throwIfAborted()
		if ('stage' in release) input.timings?.packageStaged(id)
		let reviewedCapabilities: Awaited<
			ReturnType<typeof reviewStagedTransferCapabilities>
		> | null = null
		if (
			'stage' in release &&
			subscriberCommit !== undefined &&
			(!release.stage.requireServingHead ||
				release.stage.expectedHead !== subscriberCommit)
		)
			release = subscriberRevisionRefusal(dependencyContext.targetName)
		if ('stage' in release) {
			try {
				if (release.stage.expiresAt <= Date.now())
					throw new Error('Staged transfer release expired.')
				const stage = release.stage
				const stagedDependencies = await loadStagedTransferPackages({
					env,
					toOwnerId: plan.to.id,
					refs: staging.stagedDependencies ?? [],
				})
				reviewedCapabilities = await runWithStagedTransferPackages(
					plan.to.id,
					stagedDependencies,
					() =>
						reviewStagedTransferCapabilities({
							env,
							baseUrl: input.baseUrl,
							plan,
							stage,
							mappingsMoved: input.mappingsMoved,
						}),
				)
			} catch (error) {
				reportHandledError('review-staged-transfer-capabilities', error)
				release =
					error instanceof StagedTransferCredentialNeedsUnavailable
						? {
								failure: 'staged_credential_needs_unavailable',
								message: error.message,
							}
						: {
								failure: 'target_review_unavailable',
								message:
									summarizeInvocationError(error) ??
									`Could not review staged capabilities for ${dependencyContext.targetName}. Run a fresh dry run.`,
							}
			}
		}
		if (
			'failure' in release &&
			!release.message &&
			(subscriptions.size > 0 || requiredEmittedTopics.length > 0)
		) {
			release = {
				...release,
				message: `A staged release for ${dependencyContext.targetName} is required to repoint subscriptions. Fix the release failure and run a fresh dry run.`,
			}
		}
		if (
			'failure' in release &&
			!release.message &&
			release.failure !== 'target_review_unavailable'
		) {
			try {
				if (release.failure === 'published_source_read_failed') {
					release.message = unstagedDependencyEvidenceUnavailable(
						dependencyContext.targetName,
					)
				} else {
					const refusal = await checkUnstagedTransferDependencies({
						...dependencyContext,
						renames: batchRenames,
						rewriteSources,
					})
					if (refusal) release = { ...release, ...refusal }
				}
			} catch {
				reportHandledError(
					'review-unstaged-transfer-dependencies',
					'Could not verify retained bundle dependencies.',
				)
				release.message = unstagedDependencyEvidenceUnavailable(
					dependencyContext.targetName,
				)
			}
		}
		const visible = Number(row['is_internet_visible']) === 1
		const serving =
			visible && reviewedCapabilities
				? await getServedPackageCapabilityApproval(env.APP_DB, {
						packageId: id,
						sourceId,
						ownerUserId: plan.from.id,
					})
				: null
		const approvals = planTransferredPackageApprovals({
			packageId: id,
			internetVisible: visible,
			servingApprovalId: serving?.id,
			targetRole: snapshot.targetMembers.get(actorUserId),
			review:
				'failure' in release
					? { failure: release.failure }
					: { fingerprint: reviewedCapabilities!.capabilitySet.fingerprint },
			orphans: plan.orphans,
		})
		finishStage?.()
		return {
			id,
			release,
			approvals,
			cutover: reviewedCapabilities && {
				kodyId: reviewedCapabilities.dependencySnapshot.root.kodyId,
				approval:
					approvals.carried.length > 0
						? {
								capabilitySet: reviewedCapabilities.capabilitySet,
								dependencySnapshot: reviewedCapabilities.dependencySnapshot,
							}
						: null,
			},
			report: {
				id,
				staging:
					'stage' in release
						? {
								content_hash: release.stage.contentHash,
								commit: release.stage.commit,
								ref: release.stage.ref,
								expires_at: new Date(release.stage.expiresAt).toISOString(),
								capability_fingerprint:
									reviewedCapabilities!.capabilitySet.fingerprint,
							}
						: {
								failure: release.failure,
								...(release.stagingMessage
									? { message: release.stagingMessage }
									: (release.failure === 'pinned_dependency_stays_in_source' ||
											release.failure === 'transfer_dependency_cycle' ||
											release.failure === 'target_review_unavailable') &&
										release.message && { message: release.message }),
								...(release.build_diagnostic && {
									build_diagnostic: release.build_diagnostic,
								}),
							},
				approvals: approvals.dispositions,
			},
		}
	}
	type ReviewedPackage = Awaited<ReturnType<typeof reviewPackage>>
	const rows = plan.moves.saved_packages
	const coMoving =
		!stagingBudgetExceeded && rows.length > 1
			? await readCoMovingImports({
					env,
					packages: rows.map((row) => ({
						id: String(row['id']),
						name: String(row['name']),
						sourceId: String(row['source_id']),
					})),
				})
			: null
	const order = coMoving ? orderCoMovingPackages(coMoving.imports) : null
	const results = new Map<string, ReviewedPackage>()
	if (!order) {
		for (const pkg of await mapWithConcurrency(rows, stageConcurrency, (row) =>
			reviewPackage(row),
		))
			results.set(pkg.id, pkg)
	} else {
		const rowsById = new Map(rows.map((row) => [String(row['id']), row]))
		const targetName = (id: string) =>
			transferredPackageName(rowsById.get(id)!, plan.to.slug)
		const closure = (id: string) => {
			const seen = new Set<string>()
			const stack = [...(order.imports.get(id) ?? [])]
			while (stack.length > 0) {
				const dep = stack.pop()!
				if (seen.has(dep)) continue
				seen.add(dep)
				stack.push(...(order.imports.get(dep) ?? []))
			}
			return [...seen].toSorted()
		}
		for (const level of order.levels) {
			for (const pkg of await mapWithConcurrency(
				level,
				stageConcurrency,
				async (id) => {
					if (coMoving!.unread.has(id))
						return await reviewPackage(rowsById.get(id)!, {
							refused: { failure: 'published_source_read_failed' },
						})
					const deps = closure(id)
					const unstaged = deps.filter(
						(dep) => !('stage' in results.get(dep)!.release),
					)
					if (unstaged.length > 0)
						return await reviewPackage(rowsById.get(id)!, {
							refused: {
								failure: 'renamed_build_failed',
								message: `${targetName(id)} imports ${unstaged.map(targetName).join(', ')}, moving in the same batch, which did not stage. Fix that release failure and run a fresh dry run.`,
							},
						})
					return await reviewPackage(rowsById.get(id)!, {
						stagedDependencies: deps.map((dep) => {
							const { stage } = results.get(dep)!.release as {
								stage: TransferStage
							}
							return {
								packageId: dep,
								fromOwnerId: plan.from.id,
								packageName: targetName(dep),
								sourceId: stage.sourceId,
								commit: stage.commit,
								filesKey: stage.filesKey,
							}
						}),
					})
				},
			))
				results.set(pkg.id, pkg)
		}
		const cycle = order.cycle?.map(targetName).join(' -> ')
		for (const row of rows) {
			const id = String(row['id'])
			if (results.has(id)) continue
			results.set(
				id,
				await reviewPackage(row, {
					refused: {
						failure: 'transfer_dependency_cycle',
						message: `${targetName(id)} cannot stage: packages moving in this batch import each other in a cycle (${cycle} -> ${targetName(order.cycle![0]!)}). Break the cycle or move those packages in separate transfers.`,
					},
				}),
			)
		}
	}
	const reviewed = rows.map((row) => results.get(String(row['id']))!)
	return {
		reviewed,
		reports: reviewed.map((pkg) => pkg.report),
		hasReviewedPlan: prior !== null,
		remember: rememberTransferPlan({
			kv,
			dryRunJobId: input.dryRunJobId,
			expirationTtl:
				input.stagingTtlSeconds ?? isolatedArtifactRebuildStagingTtlSeconds,
			value: {
				from: plan.from.id,
				to: plan.to.id,
				actor: actorUserId,
				packages: reviewed.map(({ id, release }) => ({ id, release })),
			},
		}),
	}
}

function rememberTransferPlan(input: {
	kv: KVNamespace
	dryRunJobId?: string
	expirationTtl: number
	value: StoredPlan
}) {
	return async (fingerprint: string) => {
		await putStagedJson({
			kv: input.kv,
			key: transferPlanKey(fingerprint, input.value.actor, input.dryRunJobId),
			expirationTtl: input.expirationTtl,
			value: input.value,
		})
	}
}

function unstagedDependencyEvidenceUnavailable(targetName: string) {
	return `Could not verify retained bundle dependencies for ${targetName}. Repair the published release or retry the dry run before transferring it.`
}

export type TransferReleaseReview = Awaited<
	ReturnType<typeof reviewTransferReleases>
>
