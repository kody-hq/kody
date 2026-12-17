import { readPublishedPayloadStream } from '#worker/package-runtime/published-payload-kv.ts'
import {
	type DeadlineClock,
	DeadlineExceededError,
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { firstPartyOrgIds } from '#worker/first-party-orgs.ts'
import {
	runOrgResourceTransfer,
	type OrgTransferMode,
	type OrgTransferScope,
} from '#worker/org-transfer/apply.ts'
import { defaultOrgTransferEffects } from '#worker/org-transfer/effects.ts'
import { logOrgTransferPhase } from '#worker/org-transfer/diagnostics.ts'
import type { EnablementTransferMode } from '#worker/org-transfer/plan.ts'
import type { OrgTransferFinding } from '#worker/org-transfer/findings.ts'
import {
	reviewSubscriptionRepoints,
	type SubscriptionRepoint,
} from './subscription-repoints.ts'
import type {
	OrgTransferRow,
	OrgTransferSnapshot,
} from '#worker/org-transfer/snapshot.ts'
import { mapWithConcurrency } from '#worker/concurrency.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { listPackageEmittedEvents } from '#worker/package-registry/manifest.ts'
import { loadServingPackageManifestBySourceId } from '#worker/package-registry/source.ts'
import { storageRunnerTransferStub } from '#worker/storage-runner.ts'
import { createIsolatedArtifactRebuildRunner } from '#worker/repo/isolated-artifact-rebuild.ts'
import {
	guardDependencyRewrite,
	reviewDependencyRewrites,
	type DependencyRewrite,
} from './dependency-rewrites.ts'
import { narrowOrgTransferSnapshotToPackages } from './narrow.ts'
import { loadPackageTransferSnapshot } from './snapshot.ts'
import {
	createPackageTransferTimings,
	type PackageTransferTimings,
} from './timings.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { listOrgReachableCredentials } from '#worker/credentials/credential-candidates.ts'
import {
	bumpCredentialMappingGeneration,
	bumpUsableCredentialsGeneration,
} from '#worker/credentials/credential-read-generation.ts'
import {
	callerScopesDeferredReason,
	isCallerScopesDeferral,
	packageTransferCredentialUseBudget,
	scanPackagesCredentialUse,
	workflowCredentialUseBudget,
	workflowCredentialUsePageSize,
} from './credential-use.ts'
import {
	withCallerScopePages,
	type CallerScopeEvidence,
	type CallerScopePaging,
} from './credential-caller-scopes.ts'
import {
	filterTransferMappings,
	type ScanMappingRow,
} from './credential-needs-for-scan.ts'
import {
	buildCredentialTransferStatements,
	credentialSourceUsagePage,
	movedCredentialRows,
	canReadCredentialTransferSource,
	credentialScopeStallPackage,
	driveCredentialSourceUsageScan,
	reviewCredentialTransfer,
	scanCredentialSourceUsage,
} from './credentials.ts'
import {
	reviewPackageTransfer,
	type PackageOwnerRedirectRow,
	type PackageTransferDetails,
} from './review.ts'

/** Long enough for one package's storage copy and the commit. */
const storageFreezeTtlMs = 120_000

async function selectedIdRows<T>(
	db: D1Database,
	sql: string,
	ownerId: string,
	packageIds: Array<string>,
) {
	const { results } = await db
		.prepare(sql)
		.bind(ownerId, JSON.stringify(packageIds))
		.all<T>()
	return results ?? []
}

async function identifySourceEmitters(input: {
	env: Env
	baseUrl: string
	snapshot: OrgTransferSnapshot
	packageIds: ReadonlySet<string>
	emittedTopics: ReadonlyMap<string, ReadonlyArray<string>>
}) {
	const { env, snapshot, packageIds } = input
	const scope = `@${snapshot.from.slug}/`
	const movedTopics = new Set([...input.emittedTopics.values()].flat())
	const topicsByCandidate = new Map<string, Set<string>>()
	for (const row of snapshot.source.enablements) {
		const topic = String(row['trigger_name'])
		if (
			row['trigger_kind'] !== 'subscription' ||
			row['state'] === 'off' ||
			!packageIds.has(String(row['package_id'])) ||
			!topic.startsWith(scope) ||
			movedTopics.has(topic)
		) {
			continue
		}
		// A topic can include the emitter's package name, but only its
		// serving manifest can confirm that it emits the topic.
		const parts = topic.slice(scope.length).split('.')
		for (let end = 1; end <= parts.length; end++) {
			const candidate = scope + parts.slice(0, end).join('.')
			const topics = topicsByCandidate.get(candidate) ?? new Set<string>()
			topics.add(topic)
			topicsByCandidate.set(candidate, topics)
		}
	}
	const sourceEmitters = new Map<string, Array<string>>()
	if (!topicsByCandidate.size) return sourceEmitters
	const candidates = await selectedIdRows<{
		id: string
		name: string
		source_id: string
	}>(
		env.APP_DB,
		`SELECT id, name, source_id FROM saved_packages
		 WHERE user_id = ? AND name IN (SELECT value FROM json_each(?))
		   AND deleted_at IS NULL
		 ORDER BY name`,
		snapshot.from.id,
		[...topicsByCandidate.keys()],
	)
	const verified = await mapWithConcurrency(
		candidates.filter((row) => !packageIds.has(row.id)),
		8,
		async (row) => {
			try {
				const { manifest } = await loadServingPackageManifestBySourceId({
					env,
					baseUrl: input.baseUrl,
					userId: snapshot.from.id,
					sourceId: row.source_id,
				})
				return { name: row.name, topics: listPackageEmittedEvents(manifest) }
			} catch (error) {
				reportHandledError('package-transfer-source-emitter', error)
				return null
			}
		},
	)
	for (const candidate of verified) {
		if (!candidate) continue
		for (const { topic } of candidate.topics) {
			if (!topicsByCandidate.get(candidate.name)?.has(topic)) continue
			const emitters = sourceEmitters.get(topic) ?? []
			emitters.push(candidate.name)
			sourceEmitters.set(topic, emitters)
		}
	}
	return sourceEmitters
}

export function buildPackageTransferStatements(input: {
	db: D1Database
	transferId: string
	fromOrgId: string
	toOrgId: string
	actorUserId: string
	fingerprint: string
	backupKey: string | null
	details: PackageTransferDetails
	now: string
}): Array<D1PreparedStatement> {
	const { db, details, now } = input
	const statements: Array<D1PreparedStatement> = []
	for (const rewrite of details.dependency_rewrites ?? []) {
		statements.push(guardDependencyRewrite(db, input.toOrgId, rewrite))
	}
	for (const row of details.subscription_repoints ?? []) {
		statements.push(
			db
				.prepare(
					`SELECT CASE WHEN NOT EXISTS (
						SELECT 1 FROM saved_packages AS p
						JOIN entity_sources AS s ON s.id = p.source_id AND s.user_id = p.user_id
						WHERE p.id = ? AND p.user_id = ? AND p.deleted_at IS NULL
						  AND COALESCE(s.serving_commit, s.published_commit) = ? AND s.deleted_at IS NULL
					) THEN json('destination emitter changed during transfer') END`,
				)
				.bind(row.emitterPackageId, input.toOrgId, row.emitterCommit),
		)
		if (details.enablements_mode === 'leave') continue
		statements.push(
			db
				.prepare(
					`UPDATE enablements SET trigger_name = ?, updated_at = ?
				 WHERE org_id = ? AND package_id = ? AND trigger_kind = 'subscription' AND trigger_name = ?`,
				)
				.bind(row.toTopic, now, input.toOrgId, row.packageId, row.fromTopic),
		)
	}
	for (const redirect of [
		...details.redirects_restored,
		...details.redirects_ended,
	]) {
		statements.push(
			db
				.prepare(
					`DELETE FROM package_owner_redirects
					 WHERE old_owner_id = ? AND old_slug = ? AND package_id = ?`,
				)
				.bind(redirect.old_owner_id, redirect.old_slug, redirect.package_id),
			db
				.prepare(
					`DELETE FROM package_slug_redirects
					 WHERE user_id = ? AND old_slug = ? AND package_id = ?`,
				)
				.bind(redirect.old_owner_id, redirect.old_slug, redirect.package_id),
		)
	}
	for (const redirect of details.redirects_added) {
		statements.push(
			db
				.prepare(
					`INSERT INTO package_owner_redirects
						(old_owner_id, old_slug, package_id, transfer_id, created_at)
					 VALUES (?, ?, ?, ?, ?)
					 ON CONFLICT (old_owner_id, old_slug) DO UPDATE SET
						package_id = excluded.package_id,
						transfer_id = excluded.transfer_id,
						created_at = excluded.created_at`,
				)
				.bind(
					redirect.old_owner_id,
					redirect.old_slug,
					redirect.package_id,
					input.transferId,
					now,
				),
		)
	}
	statements.push(
		db
			.prepare(
				`INSERT INTO package_transfers (
					id, from_org_id, to_org_id, actor_user_id, package_ids_json,
					redirects_json, fingerprint, backup_key, created_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.bind(
				input.transferId,
				input.fromOrgId,
				input.toOrgId,
				input.actorUserId,
				JSON.stringify(details.package_ids),
				JSON.stringify({
					added: details.redirects_added,
					restored: details.redirects_restored,
					ended: details.redirects_ended,
				}),
				input.fingerprint,
				input.backupKey,
				now,
			),
	)
	return statements
}

type StayingPackageSourceFence = {
	sources: Array<{
		r: number
		id: string
		p: string | null
		s: string | null
	}>
	stayingPackageCount: number
}

const stayingSourceFenceChunkSize = 500

function buildStayingPackageSourceFenceStatements(input: {
	db: D1Database
	fromOrgId: string
	fence: StayingPackageSourceFence
}): Array<D1PreparedStatement> {
	const statements: Array<D1PreparedStatement> = []
	for (
		let offset = 0;
		offset < input.fence.sources.length;
		offset += stayingSourceFenceChunkSize
	) {
		const chunk = input.fence.sources.slice(
			offset,
			offset + stayingSourceFenceChunkSize,
		)
		statements.push(
			input.db
				.prepare(
					`SELECT CASE WHEN EXISTS (
						SELECT 1 FROM json_each(?1) AS expected
						WHERE NOT EXISTS (
							SELECT 1 FROM entity_sources es
							WHERE es.rowid = json_extract(expected.value, '$.r')
								AND es.user_id = ?2
								AND es.id = json_extract(expected.value, '$.id')
								AND es.deleted_at IS NULL
								AND es.published_commit IS json_extract(expected.value, '$.p')
								AND es.serving_commit IS json_extract(expected.value, '$.s')
						)
					) THEN json('staying package source changed during credential transfer') END`,
				)
				.bind(JSON.stringify(chunk), input.fromOrgId),
		)
	}
	statements.push(
		input.db
			.prepare(
				`SELECT CASE WHEN (
					SELECT COUNT(*) FROM saved_packages
					WHERE user_id = ?1 AND deleted_at IS NULL
				) != ?2 THEN json('staying package set changed during credential transfer') END`,
			)
			.bind(input.fromOrgId, input.fence.stayingPackageCount),
	)
	return statements
}

export function packageTransferScope(input: {
	env: Env
	baseUrl: string
	packageIds: Array<string>
	/** Credentials to move in the same batch (adminCredentialTransfer). */
	credentialIds?: Array<string>
	subscriptionRepoints?: ReadonlyArray<SubscriptionRepoint>
	dependencyRewrites?: ReadonlyArray<DependencyRewrite>
	enablements?: EnablementTransferMode
	transferId: string
	nowMs?: () => number
	/** Replaces the whole-source credential-use gate (the apply workflow's recheck). */
	applyGate?: () => Promise<Array<OrgTransferFinding>>
	beforeCommit?: OrgTransferScope['beforeCommit']
}): OrgTransferScope {
	const { env } = input
	const packageIds = new Set(input.packageIds)
	const credentialIds = new Set(input.credentialIds ?? [])
	let stayingSourceFence: StayingPackageSourceFence | null = null
	return {
		enablementMode: input.enablements,
		loadSnapshot: ({ from, to, actorUserId }) =>
			loadPackageTransferSnapshot({
				env,
				from,
				to,
				packageIds,
				credentialIds,
				actorUserId,
			}),
		narrow: (snapshot) =>
			narrowOrgTransferSnapshotToPackages(snapshot, packageIds, credentialIds),
		async review({ plan, snapshot }) {
			const ids = [...packageIds]
			const [credentialMappings, ownerRedirects, follows] = await Promise.all([
				selectedIdRows<Record<string, unknown> & ScanMappingRow>(
					env.APP_DB,
					`SELECT m.package_id, m.need_key, m.credential_ids_json, m.enablement_id,
					    s.id AS source_id, COALESCE(s.serving_commit, s.published_commit) AS needs_commit
					 FROM credential_mappings m
					 LEFT JOIN saved_packages p ON p.id = m.package_id AND p.user_id = m.org_id
					 LEFT JOIN entity_sources s ON s.id = p.source_id AND s.user_id = m.org_id
					 WHERE m.org_id = ? AND m.package_id IN (SELECT value FROM json_each(?))
					 ORDER BY m.package_id, m.need_key`,
					plan.from.id,
					ids,
				),
				// Review only matches target-org redirects by package id or slug.
				env.APP_DB.prepare(
					`SELECT old_owner_id, old_slug, package_id FROM package_owner_redirects
					 WHERE old_owner_id = ?1 AND (
						package_id IN (SELECT value FROM json_each(?2))
						OR old_slug IN (SELECT value FROM json_each(?3))
					 )
					 ORDER BY old_owner_id, old_slug`,
				)
					.bind(
						plan.to.id,
						JSON.stringify(ids),
						JSON.stringify(
							plan.moves.saved_packages.map((row) =>
								String(row['kody_id']).toLowerCase(),
							),
						),
					)
					.all<PackageOwnerRedirectRow>()
					.then((result) => result.results ?? []),
				selectedIdRows<{ target_id: string; count: number }>(
					env.APP_DB,
					`SELECT target_id, COUNT(*) AS count FROM follows
					 WHERE target_owner_id = ? AND target_kind = 'package'
					   AND target_id IN (SELECT value FROM json_each(?))
					 GROUP BY target_id`,
					plan.from.id,
					ids,
				),
			])
			const emittedTopics = new Map(
				await mapWithConcurrency(
					plan.moves.saved_packages.filter(
						(row) => typeof row['source_id'] === 'string' && row['source_id'],
					),
					2,
					async (row) => {
						const loaded = await loadServingPackageManifestBySourceId({
							env,
							baseUrl: input.baseUrl,
							userId: plan.from.id,
							sourceId: String(row['source_id']),
						})
						return [
							String(row['id']),
							listPackageEmittedEvents(loaded.manifest).map(
								(event) => event.topic,
							),
						] as const
					},
				),
			)
			const repoints = input.subscriptionRepoints?.length
				? await reviewSubscriptionRepoints({
						env,
						baseUrl: input.baseUrl,
						plan,
						repoints: input.subscriptionRepoints,
					})
				: null
			const firstParty = new Set(firstPartyOrgIds(env))
			const movedCredentialIds = new Set(
				movedCredentialRows(plan).map((row) => String(row['id'] ?? '')),
			)
			const reviewed = reviewPackageTransfer({
				snapshot: await withSubscriberEdges({
					db: env.APP_DB,
					snapshot,
					packageIds,
					topics: [...emittedTopics.values()].flat(),
				}),
				plan,
				packageIds,
				emittedTopics,
				subscriptionRepoints: repoints?.verified,
				sourceEmitters:
					plan.enablementMode === 'move'
						? await identifySourceEmitters({
								env,
								baseUrl: input.baseUrl,
								snapshot,
								packageIds,
								emittedTopics,
							})
						: undefined,
				firstParty: {
					from: firstParty.has(plan.from.id),
					to: firstParty.has(plan.to.id),
				},
				credentialMappings: await filterTransferMappings({
					env,
					ownerId: plan.from.id,
					mappings: credentialMappings,
				}),
				movedCredentialIds,
				ownerRedirects,
				followCounts: new Map(
					follows.map((row) => [row.target_id, Number(row.count)]),
				),
				baseUrl: input.baseUrl,
			})
			const clashes = [...reviewed.clashes]
			const blockers = [...reviewed.blockers]
			if (repoints) blockers.push(...repoints.blockers)
			if (
				repoints?.verified.length &&
				!createIsolatedArtifactRebuildRunner(env)
			) {
				blockers.push({
					code: 'event_edge_broken',
					message:
						'Repointing subscriptions requires a staged release, but the artifact build runner is unavailable.',
					table: 'enablements',
				})
			}
			const warnings = [...reviewed.warnings]
			const details: PackageTransferDetails = { ...reviewed.details }
			if (input.dependencyRewrites?.length) {
				const rewrites = await reviewDependencyRewrites(
					env.APP_DB,
					plan,
					input.dependencyRewrites,
				)
				details.dependency_rewrites = rewrites.verified
				blockers.push(...rewrites.blockers)
				if (!createIsolatedArtifactRebuildRunner(env)) {
					blockers.push({
						code: 'dependency_rewrite_invalid',
						message: 'Dependency rewrites require the artifact build runner.',
					})
				}
			}
			if (credentialIds.size > 0) {
				const credentialReview = await reviewCredentialTransfer({
					env,
					plan,
					snapshot,
					credentialIds,
					packageIds,
				})
				clashes.push(...credentialReview.clashes)
				blockers.push(...credentialReview.blockers)
				warnings.push(...credentialReview.warnings)
				details.credential_transfer = credentialReview.details
			}
			return { clashes, blockers, warnings, details }
		},
		gate:
			credentialIds.size === 0
				? input.applyGate
				: async ({ plan }) => {
						const now = new Date((input.nowMs ?? Date.now)()).toISOString()
						const refreshing = plan.moves.user_integrations.filter(
							(row) => row['token_refresh_lease_id'] != null,
						)
						if (refreshing.length > 0) {
							return refreshing.map((row) => ({
								code: 'connection_refresh_in_progress',
								message:
									String(row['token_refresh_lease_expires_at'] ?? '') > now
										? `OAuth connection ${String(row['name'])} is refreshing. Try apply again after it finishes.`
										: `OAuth connection ${String(row['name'])} still has an expired refresh lease. Let the refresh finish, or refresh or reconnect in the source org if the lease was abandoned, then dry-run again.`,
								table: 'user_integrations',
								subject: String(row['name']),
							}))
						}
						const excludedSourceIds = [
							...new Set([
								...plan.moves.entity_sources.map((row) => String(row['id'])),
								...plan.orphans
									.filter((orphan) => orphan.table === 'entity_sources')
									.map((orphan) => String(orphan.row['id'])),
							]),
						]
						const excludedPackageIds = [
							...new Set([
								...packageIds,
								...plan.orphans
									.filter((orphan) => orphan.table === 'saved_packages')
									.map((orphan) => String(orphan.row['id'])),
							]),
						]
						const fenceStarted = Date.now()
						logOrgTransferPhase('under-lease scope fence start')
						const [stayingSources, stayingPackages] = await Promise.all([
							env.APP_DB.prepare(
								`SELECT rowid AS r, id, published_commit AS p, serving_commit AS s
								 FROM entity_sources
								 WHERE user_id = ?1 AND deleted_at IS NULL AND entity_kind = 'package'
								   AND id NOT IN (SELECT value FROM json_each(?2))
								 ORDER BY id`,
							)
								.bind(plan.from.id, JSON.stringify(excludedSourceIds))
								.all<{
									r: number
									id: string
									p: string | null
									s: string | null
								}>(),
							env.APP_DB.prepare(
								`SELECT COUNT(*) AS count FROM saved_packages
								 WHERE user_id = ?1 AND deleted_at IS NULL
								   AND id NOT IN (SELECT value FROM json_each(?2))`,
							)
								.bind(plan.from.id, JSON.stringify(excludedPackageIds))
								.first<{ count: number }>(),
						])
						stayingSourceFence = {
							sources: stayingSources.results,
							stayingPackageCount: Number(stayingPackages?.count ?? 0),
						}
						logOrgTransferPhase('under-lease scope fence complete', {
							durationMs: Date.now() - fenceStarted,
							stayingSources: stayingSourceFence.sources.length,
							stayingPackages: stayingSourceFence.stayingPackageCount,
						})
						return (
							input.applyGate?.() ??
							credentialSourceUsageGate({
								env,
								from: plan.from,
								credentialIds,
								packageIds,
								nowMs: input.nowMs,
							})
						)
					},
		fenceIntegrationRefresh: credentialIds.size > 0,
		beforeCommit: input.beforeCommit,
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
		}) => {
			const packageDetails = details as PackageTransferDetails
			const credentialDetails = packageDetails.credential_transfer
			return [
				// A credential-only batch still writes its package_transfers
				// record: the apply workflow's replay check reads it.
				...buildPackageTransferStatements({
					db,
					transferId: input.transferId,
					fromOrgId: plan.from.id,
					toOrgId: plan.to.id,
					actorUserId,
					fingerprint,
					backupKey,
					details:
						packageIds.size > 0
							? packageDetails
							: {
									...packageDetails,
									package_ids: [],
									redirects_added: [],
									redirects_restored: [],
									redirects_ended: [],
								},
					now,
				}),
				...(credentialDetails
					? buildCredentialTransferStatements({
							db,
							plan,
							details: credentialDetails,
							now,
						})
					: []),
				...(stayingSourceFence
					? buildStayingPackageSourceFenceStatements({
							db,
							fromOrgId: plan.from.id,
							fence: stayingSourceFence,
						})
					: []),
			]
		},
		auditActions:
			packageIds.size > 0
				? {
						out: 'org.packages_transferred_out',
						in: 'org.packages_transferred_in',
					}
				: {
						out: 'org.credentials_transferred_out',
						in: 'org.credentials_transferred_in',
					},
		freezeStorage: {
			async freeze({ userId, storageId }) {
				await withDeadline(
					{
						label: 'storageRunner.freezeForTransfer',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() =>
						storageRunnerTransferStub({
							env,
							userId,
							storageId,
						}).freezeForTransfer({
							ttlMs: storageFreezeTtlMs,
						}),
				)
			},
			async unfreeze({ userId, storageId }) {
				await withDeadline(
					{
						label: 'storageRunner.unfreezeForTransfer',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() =>
						storageRunnerTransferStub({
							env,
							userId,
							storageId,
						}).unfreezeForTransfer(),
				)
			},
		},
	}
}

/**
 * Adds the old-org subscriptions to topics a moved package emits, and the
 * subscribers' names, so review sees the event edges the move breaks.
 */
export async function withSubscriberEdges(input: {
	db: D1Database
	snapshot: OrgTransferSnapshot
	packageIds: ReadonlySet<string>
	topics: Array<string>
}): Promise<OrgTransferSnapshot> {
	const { snapshot } = input
	if (input.topics.length === 0) return snapshot
	const packageIdsJson = JSON.stringify([...input.packageIds])
	const { results: subscriptions } = await input.db
		.prepare(
			`SELECT rowid AS __rowid, * FROM enablements
			 WHERE org_id = ?1 AND trigger_kind = 'subscription' AND state != 'off'
			   AND trigger_name IN (SELECT value FROM json_each(?2))
			   AND package_id NOT IN (SELECT value FROM json_each(?3))`,
		)
		.bind(
			snapshot.from.id,
			JSON.stringify([...new Set(input.topics)]),
			packageIdsJson,
		)
		.all<OrgTransferRow>()
	if (!subscriptions?.length) return snapshot
	const known = new Set(
		snapshot.source.saved_packages.map((row) => String(row['id'])),
	)
	const { results: subscribers } = await input.db
		.prepare(
			`SELECT rowid AS __rowid, * FROM saved_packages
			 WHERE user_id = ?1 AND deleted_at IS NULL
			   AND id IN (SELECT value FROM json_each(?2))`,
		)
		.bind(
			snapshot.from.id,
			JSON.stringify([
				...new Set(
					subscriptions
						.map((row) => String(row['package_id']))
						.filter((id) => !known.has(id)),
				),
			]),
		)
		.all<OrgTransferRow>()
	return {
		...snapshot,
		source: {
			...snapshot.source,
			enablements: [...snapshot.source.enablements, ...subscriptions],
			saved_packages: [
				...snapshot.source.saved_packages,
				...(subscribers ?? []),
			],
		},
	}
}

type TransferCheckpoint = NonNullable<
	Parameters<typeof defaultOrgTransferEffects>[0]['stageCheckpoint']
>

type PackageTransferInput = {
	env: Env
	baseUrl: string
	actor: { userId: string; username: string | null }
	fromOrgId: string
	toOrgId: string
	packageIds: Array<string>
	/** Credentials to move in the same batch (adminCredentialTransfer). */
	credentialIds?: Array<string>
	subscriptionRepoints?: ReadonlyArray<SubscriptionRepoint>
	dependencyRewrites?: ReadonlyArray<DependencyRewrite>
	enablements?: EnablementTransferMode
	mode: OrgTransferMode
	expectedFingerprint?: string
	dryRunJobId?: string
	stagingTtlSeconds?: number
	/** `next_cursor` from an earlier dry run's source reference scan. */
	sourceReferenceCursor?: string
	/** `next_cursor` from an earlier dry run's credential source-usage scan. */
	credentialUseCursor?: string
	/** Plan and fingerprint only: skip the advisory dry-run scans. */
	skipScans?: boolean
	deferStorageCheck?: boolean
	/** The dry-run workflow runs the source reference scan in durable pages. */
	deferSourceReferenceScan?: boolean
	applyGate?: () => Promise<Array<OrgTransferFinding>>
	beforeCommit?: OrgTransferScope['beforeCommit']
	addCutoverStatements?: (now: string) => Array<D1PreparedStatement>
	storageApply?: Parameters<typeof runOrgResourceTransfer>[0]['storageApply']
	/** The package_transfers record id; the apply workflow passes its instance id. */
	transferId?: string
	background?: {
		checkpoint: TransferCheckpoint | undefined
		credentialUseCheckpoint?: TransferCheckpoint
		deadline: number
		clock?: DeadlineClock
		timings?: PackageTransferTimings
	}
}

export class PackageTransferPlanningDeadline extends McpCallerError {}

/** Move selected packages between orgs (adminPackageTransfer). */
export async function runPackageTransfer(input: PackageTransferInput) {
	if (input.mode !== 'dry-run')
		return { ...(await runPackageTransferPlan(input)), timings: null }
	const timings = input.background?.timings ?? createPackageTransferTimings()
	const label = 'package_transfer.dry_run'
	try {
		const timeoutMs = input.background
			? input.background.deadline - Date.now()
			: packageTransferDryRunBudgetMs
		const result = await withDeadline(
			{ label, timeoutMs, clock: input.background?.clock },
			(signal) => runPackageTransferPlan(input, signal, timings),
		)
		return { ...result, timings: timings.report() }
	} catch (error) {
		if (!(error instanceof DeadlineExceededError) || error.label !== label)
			throw error
		timings.markPlanningDeadlineExceeded()
		throw new PackageTransferPlanningDeadline(
			`Transfer refused: the dry run did not complete within the ${input.background ? 'background' : `${packageTransferDryRunBudgetMs / 1000}s`} planning budget. No fingerprint was issued. Phase timings: ${JSON.stringify(timings.report())}`,
		)
	}
}

async function runPackageTransferPlan(
	input: PackageTransferInput,
	signal?: AbortSignal,
	timings?: PackageTransferTimings,
) {
	const transferId = input.transferId ?? crypto.randomUUID()
	const startedAt = Date.now()
	const result = await runOrgResourceTransfer({
		db: input.env.APP_DB,
		effects: defaultOrgTransferEffects({
			env: input.env,
			baseUrl: input.baseUrl,
			actor: input.actor,
			planningSignal: signal,
			stageCheckpoint: input.background?.checkpoint,
			dryRunJobId: input.dryRunJobId,
			stagingTtlSeconds: input.stagingTtlSeconds,
			timings,
		}),
		actorUserId: input.actor.userId,
		fromOrgId: input.fromOrgId,
		toOrgId: input.toOrgId,
		mode: input.mode,
		skipOrphans: false,
		expectedFingerprint: input.expectedFingerprint,
		transferId,
		addCutoverStatements: input.addCutoverStatements,
		planningSignal: signal,
		timings,
		deferStorageCheck: input.deferStorageCheck,
		storageApply: input.storageApply,
		scope: packageTransferScope({
			env: input.env,
			baseUrl: input.baseUrl,
			packageIds: input.packageIds,
			credentialIds: input.credentialIds,
			subscriptionRepoints: input.subscriptionRepoints,
			dependencyRewrites: input.dependencyRewrites,
			enablements: input.enablements,
			transferId,
			applyGate: input.applyGate,
			beforeCommit: input.beforeCommit,
		}),
	})
	signal?.throwIfAborted()
	if (result.applied) {
		bumpUsableCredentialsGeneration(input.env.APP_DB)
		bumpCredentialMappingGeneration(input.env.APP_DB)
	}
	const remainingMs = () =>
		Math.max(
			0,
			(input.background?.deadline ??
				startedAt + packageTransferDryRunBudgetMs) - Date.now(),
		)
	const dryRun = input.mode === 'dry-run' && !input.skipScans
	const scope = result.summary.scope as PackageTransferDetails | undefined
	const movedIds = new Set(
		scope?.credential_transfer?.credentials.map(({ id }) => id),
	)
	const measure = <T>(phase: string, call: () => Promise<T>) =>
		timings ? timings.measure(phase, call) : call()
	const checkpoint = input.background?.credentialUseCheckpoint
	const credentialUse =
		dryRun && input.packageIds.length > 0
			? await measure('moved_package_credentials', () =>
					movedPackagesCredentialUse({
						env: input.env,
						fromOrgId: result.summary.from.id,
						actorUserId: input.actor.userId,
						fromSlug: result.summary.from.slug,
						toSlug: result.summary.to.slug,
						baseUrl: input.baseUrl,
						packageIds: new Set(input.packageIds),
						movedCredentialIds: movedIds,
						checkpoint,
						budgetMs: Math.min(
							packageTransferCredentialUseBudget.budgetMs,
							remainingMs() / 3,
						),
						callerScopesBudgetMs: Math.min(
							packageTransferCredentialUseBudget.callerScopesBudgetMs,
							remainingMs() / 3,
						),
						retryUntil: input.background && (() => input.background!.deadline),
					}),
				)
			: null
	signal?.throwIfAborted()
	const credentialUseScan =
		dryRun && (input.credentialIds?.length ?? 0) > 0
			? await measure('source_credential_scan', () => {
					const work = (callerScopePaging?: CallerScopePaging) =>
						scanCredentialSourceUsage({
							env: input.env,
							from: result.summary.from,
							credentialIds: movedIds,
							packageIds: new Set(input.packageIds),
							cursor: input.credentialUseCursor ?? null,
							callerScopePaging,
							maxPackages: checkpoint
								? workflowCredentialUsePageSize
								: undefined,
							budget: checkpoint
								? workflowCredentialUseBudget
								: {
										...packageTransferCredentialUseBudget,
										callerScopesBudgetMs: Math.min(
											packageTransferCredentialUseBudget.callerScopesBudgetMs,
											remainingMs() / 3,
										),
										budgetMs: Math.min(
											packageTransferCredentialUseBudget.budgetMs,
											remainingMs() / 2,
										),
										// The page's first package may run on past that, leaving
										// the source reference scan room inside the route limit.
										leadBudgetMs: Math.min(
											packageTransferCredentialUseBudget.leadBudgetMs,
											remainingMs() - 20_000,
										),
									},
						})
					return checkpoint
						? withCallerScopePages({
								env: input.env,
								name: 'initial credential use page',
								checkpoint,
								retryUntil: () => input.background!.deadline,
								work,
							}).catch(async (error: unknown) => {
								if (
									!(error instanceof Error) ||
									!isCallerScopesDeferral(error.message)
								)
									throw error
								const packageAtCursor = await credentialScopeStallPackage(
									input.env,
									result.summary.from.id,
									input.credentialUseCursor ?? '',
									input.packageIds,
								)
								const names =
									scope?.credential_transfer?.credentials.map(
										({ name }) => name,
									) ?? []
								throw new Error(
									`${callerScopesDeferredReason}: ${packageAtCursor ?? 'remaining source packages'}; credentials under review: ${names.join(', ') || 'undetermined'}.`,
								)
							})
						: work()
				})
			: null
	signal?.throwIfAborted()
	const sourceReferenceScan =
		dryRun && !input.deferSourceReferenceScan && input.packageIds.length > 0
			? await measure('source_reference_scan', () =>
					scanPackageTransferSourceReferences({
						env: input.env,
						fromOrgId: result.summary.from.id,
						fromSlug: result.summary.from.slug,
						packageIds: input.packageIds,
						cursor: input.sourceReferenceCursor ?? null,
						budget: {
							...packageTransferSourceScanBudget,
							budgetMs: Math.max(
								0,
								Math.min(
									packageTransferSourceScanBudget.budgetMs,
									remainingMs() - 1_000,
								),
							),
						},
					}),
				)
			: null
	return { ...result, sourceReferenceScan, credentialUse, credentialUseScan }
}

/**
 * Apply scans credential use in packages that stay, whole, within this
 * budget, and refuses on any use, unknown, or page left unscanned.
 */
export const credentialTransferApplyScanBudgetMs = 40_000

async function credentialSourceUsageGate(input: {
	env: Env
	from: { id: string; slug: string }
	credentialIds: ReadonlySet<string>
	packageIds: ReadonlySet<string>
	nowMs?: () => number
}): Promise<Array<OrgTransferFinding>> {
	const nowMs = input.nowMs ?? Date.now
	const startedAt = nowMs()
	const scanned = await driveCredentialSourceUsageScan({
		from: input.from,
		stop: async (cursor) => {
			const left = credentialTransferApplyScanBudgetMs - (nowMs() - startedAt)
			if (left > 0) return null
			const counts = await input.env.APP_DB.prepare(
				`SELECT COUNT(*) AS total, COALESCE(SUM(id >= ?3), 0) AS remaining
				 FROM saved_packages
				 WHERE user_id = ?1 AND deleted_at IS NULL AND source_id IS NOT NULL
				   AND id NOT IN (SELECT value FROM json_each(?2))`,
			)
				.bind(
					input.from.id,
					JSON.stringify([...input.packageIds]),
					cursor ?? '',
				)
				.first<{ total: number; remaining: number }>()
			const remaining = counts?.remaining ?? 0
			return {
				code: 'credential_use_unscanned',
				message: `Apply could not finish the credential-use scan of @${input.from.slug} within ${credentialTransferApplyScanBudgetMs / 1000}s: ${remaining} of ${counts?.total ?? 0} package(s) staying there had no cached scan result. Run the dry run to completion first, passing credential_use_scan.next_cursor back as credentialUseCursor until it is null (results stay cached for 24h, until a package changes), then apply again with the same expectedFingerprint.`,
				table: 'saved_packages',
				subject: `${remaining} package(s) unscanned`,
			}
		},
		runPage: async (cursor) => {
			const left = credentialTransferApplyScanBudgetMs - (nowMs() - startedAt)
			return credentialSourceUsagePage(
				await scanCredentialSourceUsage({
					...input,
					cursor,
					budget: {
						...packageTransferCredentialUseBudget,
						budgetMs: Math.min(
							packageTransferCredentialUseBudget.budgetMs,
							left,
						),
						leadBudgetMs: Math.max(left, 1),
						callerScopesBudgetMs: Math.max(left, 1),
					},
					nowMs,
				}),
			)
		},
	})
	return scanned.refusals
}

/**
 * Credentials the moved packages use in the source, as advisory dry-run
 * output outside the fingerprint (the scan is budget-bound).
 */
export async function movedPackagesCredentialUse(input: {
	env: Env
	fromOrgId: string
	actorUserId: string
	fromSlug: string
	toSlug: string
	baseUrl: string
	packageIds: ReadonlySet<string>
	movedCredentialIds: ReadonlySet<string>
	budgetMs: number
	callerScopesBudgetMs: number
	checkpoint?: TransferCheckpoint
	retryUntil?: () => number
}) {
	const packages = await input.env.APP_DB.prepare(
		`SELECT id, name, source_id FROM saved_packages
		 WHERE user_id = ?1 AND deleted_at IS NULL
		   AND id IN (SELECT value FROM json_each(?2))
		 ORDER BY id`,
	)
		.bind(input.fromOrgId, JSON.stringify([...input.packageIds]))
		.all<{ id: string; name: string; source_id: string | null }>()
	const credentials = await listOrgReachableCredentials({
		db: input.env.APP_DB,
		orgId: input.fromOrgId as OwnerId,
	})
	const canReadSource = await canReadCredentialTransferSource(
		input.env.APP_DB,
		input.fromOrgId,
		input.actorUserId,
	)
	const visibleIds = new Set(
		credentials
			.filter((row) => canReadSource && row.scope !== 'personal')
			.map((row) => row.id),
	)
	const candidates = packages.results.map((row) => ({
		id: row.id,
		name: row.name,
		sourceId: row.source_id ?? '',
	}))
	const callerScopePackageIds = candidates.map(({ id }) => id)
	const scanPage = async (
		page: typeof candidates,
		callerScopePaging?: CallerScopePaging,
	) => {
		const scanned = await scanPackagesCredentialUse({
			env: input.env,
			ownerId: input.fromOrgId,
			packages: page,
			callerScopePackageIds,
			callerScopePaging,
			credentials,
			budget: input.checkpoint
				? workflowCredentialUseBudget
				: {
						...packageTransferCredentialUseBudget,
						budgetMs: input.budgetMs,
						leadBudgetMs: input.budgetMs,
						callerScopesBudgetMs: input.callerScopesBudgetMs,
					},
		})
		return scanned.map((usage) => ({
			...usage,
			uses: usage.uses.map((use) =>
				!visibleIds.has(use.credential_id)
					? {
							...use,
							credential: 'a private credential',
							ref:
								use.how === 'name' || use.how === 'literal'
									? '(private)'
									: use.ref,
						}
					: use,
			),
		}))
	}
	const uses: Awaited<ReturnType<typeof scanPage>> = []
	if (input.checkpoint) {
		let evidence: CallerScopeEvidence | undefined
		for (const [index, candidate] of candidates.entries()) {
			uses.push(
				...(await withCallerScopePages({
					env: input.env,
					name: `moved credential use page ${index + 1}`,
					checkpoint: input.checkpoint,
					retryUntil: input.retryUntil,
					evidence,
					onEvidence: (value) => {
						evidence = value
					},
					work: (paging) => scanPage([candidate], paging),
				}).catch((error: unknown) => {
					if (
						!(error instanceof Error) ||
						!isCallerScopesDeferral(error.message)
					)
						throw error
					const names = new Set(
						credentials.map(({ id, name }) =>
							visibleIds.has(id) ? name : 'a private credential',
						),
					)
					throw new Error(
						`${callerScopesDeferredReason}: ${candidate.name}; candidate credentials: ${[...names].join(', ') || 'undetermined'}.`,
					)
				})),
			)
		}
	} else uses.push(...(await scanPage(candidates)))
	const connectUrl = `${input.baseUrl}/@${input.toSlug}/settings/connections`
	const warnings: Array<OrgTransferFinding> = []
	for (const usage of uses) {
		for (const use of usage.uses) {
			// Mappings are already listed as credential_reconnect_needed.
			if (use.how === 'mapping' || use.how === 'literal') continue
			if (input.movedCredentialIds.has(use.credential_id)) continue
			const via = use.via ? ` through ${use.via}` : ''
			if (!visibleIds.has(use.credential_id)) {
				warnings.push({
					code: 'credential_stays_behind',
					message: `${usage.package} uses a private credential${via}; its owner should set up access in @${input.toSlug}: ${connectUrl}`,
					table: 'saved_packages',
					subject: usage.package,
				})
				continue
			}
			warnings.push({
				code: 'credential_stays_behind',
				message: `${usage.package} uses ${use.credential}${via} (${use.how === 'auto' ? `need ${use.ref} can auto-resolve to it` : `{{secret:${use.ref}}}`}) in @${input.fromSlug}; it does not move unless you add it to the batch (adminCredentialTransfer credentialIds). Otherwise set it in @${input.toSlug}: ${connectUrl}`,
				table: 'secret_entries',
				subject: `${usage.package} -> ${use.credential}`,
			})
		}
		if (usage.status === 'unknown') {
			warnings.push({
				code: 'credential_use_unknown',
				message: `Could not fully resolve which credentials ${usage.package} uses (${usage.unknown_reason}); treat its credential use as unknown, not none.`,
				table: 'saved_packages',
				subject: usage.package,
			})
		}
	}
	return { uses, warnings }
}

function escapeRegExp(value: string) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * The source reference scan's budget per call. Each call reads at most
 * `maxArtifacts` bundles, `concurrency` at a time, and stops paging after
 * `budgetMs`; the rest resumes from `next_cursor`. Keeps one dry run well
 * inside the 90s request limit however large the source org is.
 */
/**
 * One dry run (plan plus a page of the source reference scan) must finish
 * inside this, well under the 90s request limit; the scan gets what the plan
 * left. The large-org test holds the plan to it.
 */
export const packageTransferDryRunBudgetMs = 60_000

export const packageTransferSourceScanBudget = {
	pageSize: 100,
	concurrency: 8,
	maxArtifacts: 600,
	budgetMs: 30_000,
} as const
const startSourceScanCursor = ':start'

type PackageTransferSourceReference = {
	importer_id: string
	importer: string
	package_id: string
	package: string
}

export type PackageTransferSourceScan = {
	/** Bundles read in this call. */
	scanned: number
	/** Pass back as `sourceReferenceCursor` to scan the rest; null when done. */
	next_cursor: string | null
	references: Array<PackageTransferSourceReference>
	warnings: Array<OrgTransferFinding>
}

async function matchSourceReferences<T extends { pattern: RegExp }>(
	stream: ReadableStream<Uint8Array> | null,
	patterns: ReadonlyArray<T>,
	overlap: number,
	signal: AbortSignal,
) {
	if (!stream) return []
	const reader = stream.getReader()
	// A failed read has already rejected the scan; cancellation is best effort.
	const cancel = () => reader.cancel().catch(() => {})
	signal.addEventListener('abort', cancel, { once: true })
	const decoder = new TextDecoder()
	const hits = new Set<T>()
	let tail = ''
	try {
		while (true) {
			signal.throwIfAborted()
			const part = await reader.read()
			signal.throwIfAborted()
			const text =
				tail +
				(part.done
					? decoder.decode()
					: decoder.decode(part.value, { stream: true }))
			const scanBefore = part.done ? text.length : text.length - overlap
			for (const candidate of patterns) {
				if (hits.has(candidate)) continue
				const match = candidate.pattern.exec(text)
				if (match && match.index < scanBefore) hits.add(candidate)
			}
			if (part.done) break
			tail = text.slice(-overlap)
		}
	} finally {
		signal.removeEventListener('abort', cancel)
		await cancel()
		reader.releaseLock()
	}
	return [...hits]
}

/**
 * Greps the serving bundles of packages that stay in the source org for a
 * moved package's `kody:` specifier, static or dynamic import alike, a page
 * at a time in artifact id order. Advisory: it is outside the fingerprinted
 * plan (recorded dependencies already block), so apply never re-reads code.
 * Specifiers built at runtime stay invisible to it.
 */
export async function scanPackageTransferSourceReferences(input: {
	env: Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV'>
	fromOrgId: string
	fromSlug: string
	packageIds: ReadonlyArray<string>
	cursor: string | null
	budget?: {
		pageSize: number
		concurrency: number
		maxArtifacts: number
		budgetMs: number
	}
	nowMs?: () => number
}): Promise<PackageTransferSourceScan> {
	const budget = input.budget ?? packageTransferSourceScanBudget
	const nowMs = input.nowMs ?? Date.now
	const startedAt = nowMs()
	const db = input.env.APP_DB
	const packageIdsJson = JSON.stringify([...new Set(input.packageIds)])
	const label = 'package_transfer.source_reference_scan'
	const references = new Map<string, PackageTransferSourceReference>()
	let cursor =
		input.cursor === startSourceScanCursor ? '' : (input.cursor ?? '')
	let scanned = 0
	let done = false
	try {
		await withDeadline(
			{ label, timeoutMs: budget.budgetMs },
			async (signal) => {
				const { results: moved } = await db
					.prepare(
						`SELECT id, name FROM saved_packages
			 WHERE user_id = ?1 AND deleted_at IS NULL
			   AND id IN (SELECT value FROM json_each(?2))
			 ORDER BY id`,
					)
					.bind(input.fromOrgId, packageIdsJson)
					.all<{ id: string; name: string }>()
				signal.throwIfAborted()
				const patterns = (moved ?? []).map((row) => ({
					row,
					pattern: new RegExp(`kody:${escapeRegExp(row.name)}(?![\\w-])`, 'i'),
				}))
				const overlap = patterns.reduce(
					(max, { row }) => Math.max(max, 'kody:'.length + row.name.length),
					0,
				)
				done = patterns.length === 0
				while (
					!done &&
					scanned < budget.maxArtifacts &&
					(scanned === 0 || nowMs() - startedAt < budget.budgetMs)
				) {
					const limit = Math.min(budget.pageSize, budget.maxArtifacts - scanned)
					const { results } = await db
						.prepare(
							`SELECT a.id, a.kv_key, p.id AS importer_id, p.name AS importer_name
				 FROM published_bundle_artifacts a
				 JOIN entity_sources s ON s.id = a.source_id AND s.user_id = a.user_id
				 JOIN saved_packages p ON p.id = s.entity_id AND p.user_id = a.user_id
				 WHERE a.user_id = ?1 AND s.entity_kind = 'package'
				   AND p.deleted_at IS NULL
				   AND (s.serving_commit IS NULL OR a.published_commit = s.serving_commit)
				   AND p.id NOT IN (SELECT value FROM json_each(?2))
				   AND a.id > ?3
				 ORDER BY a.id
				 LIMIT ?4`,
						)
						.bind(input.fromOrgId, packageIdsJson, cursor, limit)
						.all<{
							id: string
							kv_key: string
							importer_id: string
							importer_name: string
						}>()
					signal.throwIfAborted()
					const page = results ?? []
					for (
						let offset = 0;
						offset < page.length;
						offset += budget.concurrency
					) {
						if (scanned > 0 && nowMs() - startedAt >= budget.budgetMs) return
						const wave = page.slice(offset, offset + budget.concurrency)
						const hits = new Map<number, Array<(typeof patterns)[number]>>()
						let next = 0
						let timedOut = false
						await Promise.all(
							wave.map(async (artifact, index) => {
								const readLabel = 'bundle_artifacts.get'
								const found = await withDeadline(
									{
										label: readLabel,
										timeoutMs: outboundTimeoutMs.kv,
									},
									async (readSignal) =>
										matchSourceReferences(
											await readPublishedPayloadStream(
												input.env.BUNDLE_ARTIFACTS_KV,
												artifact.kv_key,
											),
											patterns,
											overlap,
											AbortSignal.any([signal, readSignal]),
										),
								).catch((error: unknown) => {
									if (
										!(error instanceof DeadlineExceededError) ||
										error.label !== readLabel
									)
										throw error
									timedOut = true
									return null
								})
								if (!found) return
								signal.throwIfAborted()
								hits.set(index, found)
								while (hits.has(next)) {
									const finished = wave[next]!
									for (const { row } of hits.get(next)!) {
										const key = `${finished.importer_id}\u0000${row.id}`
										if (references.has(key)) continue
										references.set(key, {
											importer_id: finished.importer_id,
											importer: finished.importer_name,
											package_id: row.id,
											package: row.name,
										})
									}
									cursor = finished.id
									scanned += 1
									next += 1
								}
							}),
						)
						if (timedOut) return
					}
					if (page.length < limit) done = true
				}
			},
		)
	} catch (error) {
		if (!(error instanceof DeadlineExceededError) || error.label !== label)
			throw error
	}
	const sorted = [...references.values()].toSorted(
		(a, b) =>
			a.importer.localeCompare(b.importer) ||
			a.package.localeCompare(b.package),
	)
	return {
		scanned,
		next_cursor: done ? null : cursor || startSourceScanCursor,
		references: sorted,
		warnings: sorted.map((reference) => ({
			code: 'old_org_source_reference',
			message: `${reference.importer} stays in @${input.fromSlug} and its code references ${reference.package}; update or move it, since that import will not resolve across orgs.`,
			table: 'published_bundle_artifacts',
			subject: `${reference.importer} -> ${reference.package}`,
		})),
	}
}
