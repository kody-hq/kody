import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { outboundCause, r2 } from '@kody-internal/shared/effect/outbound.ts'
import { toJobView } from '@kody-internal/shared/jobs/schedule.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { invalidateCommunityPublicCache } from '#worker/app/data-cache.ts'
import { syncJobManagerAlarm } from '#worker/jobs/manager-client.ts'
import { deleteEntitySourceWithArtifacts } from '#worker/repo/entity-source-cleanup.ts'
import { mcpClientHubTransferStub } from '#worker/mcp-client/hub-transfer.ts'
import type { McpHubConnectResult } from '#worker/mcp-client/types.ts'
import { invalidateInvokeContractFreshness } from '#worker/package-invocations/invoke-contract-cache.ts'
import { refreshPackageSubscriptionTopicMap } from '#worker/package-invocations/subscription-topic-cache.ts'
import { buildSavedPackageEmbedText } from '#worker/package-registry/embed.ts'
import { scheduleSavedPackageSearchIndexUpsert } from '#worker/package-registry/search-index-debt.ts'
import { deleteAllPackageSkillsIndexEntriesForUser } from '#worker/package-registry/skills-index-cache.ts'
import { loadPackageManifestBySourceId } from '#worker/package-registry/source.ts'
import { deleteSavedPackageVector } from '#worker/package-registry/vectorize.ts'
import { deleteRepoSessionsBySourceForUser } from '#worker/repo/repo-sessions.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { deleteStorageBucketInventory } from '#worker/storage-buckets/service.ts'
import { buildJobEmbedText } from '#mcp/jobs-embed.ts'
import { deleteJobVector, upsertJobVector } from '#mcp/jobs-vectorize.ts'
import { countOrgTransferLeftovers } from './batch.ts'
import type { OrgTransferFinding } from './findings.ts'
import type { OrgTransferPlan } from './plan.ts'
import {
	describeOrgTransferMcpConnection,
	type OrgTransferMcpConnection,
	type OrgTransferPostCommitResult,
} from './post-commit-result.ts'
import { clearOwnerStorage } from './storage-copy.ts'

/**
 * Cleanup and reindex after the batch commits. The move itself is already
 * durable, so each step is best-effort: a failure becomes a warning naming
 * the step, never a rollback.
 */
export const runOrgTransferPostCommit = Effect.fn(
	'org-transfer/post-commit.runOrgTransferPostCommit',
)(function* (input: {
	env: Env
	baseUrl: string
	plan: OrgTransferPlan
	cleanupOrphans: boolean
}): Effect.fn.Return<OrgTransferPostCommitResult, unknown> {
	const { env, plan } = input
	const fromId = plan.from.id
	const toId = plan.to.id
	const warnings: Array<OrgTransferFinding> = []
	const step = Effect.fn('org-transfer/post-commit.step')(function* (
		label: string,
		run: () => Effect.Effect<unknown, unknown>,
	) {
		yield* Effect.gen(function* () {
			yield* Effect.suspend(run)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(function () {
					const error = Cause.squash(cause)

					warnings.push({
						code: 'post_commit_step_failed',
						message: `${label}: ${error instanceof Error ? error.message : String(error)}`,
						subject: label,
					})
				}),
			),
		)
	})

	let leftovers: Record<string, number> = {}
	yield* step(
		'leftover check',
		Effect.fnUntraced(function* () {
			leftovers = yield* countOrgTransferLeftovers({ db: env.APP_DB, plan })
		}),
	)

	for (const copy of plan.storageCopies) {
		yield* step(`clear source storage ${copy.storageId}`, () =>
			clearOwnerStorage({ env, userId: fromId, storageId: copy.storageId }),
		)
	}
	const sourceHub = mcpClientHubTransferStub({ env, userId: fromId })
	const targetHub = mcpClientHubTransferStub({ env, userId: toId })
	// Close the source connection before dialing the target, so only one hub
	// can refresh (and rotate) the server's OAuth tokens.
	const mcpConnections: Array<OrgTransferMcpConnection> = []
	for (const row of plan.moves.mcp_server_settings) {
		const serverId = String(row['id'])
		const name = String(row['name'])
		let sourceRemoved = false
		yield* step(
			`remove source MCP server ${name}`,
			Effect.fnUntraced(function* () {
				yield* legacy(
					'org-transfer/post-commit.operation.removeServerForTransfer',
					() => sourceHub.removeServerForTransfer({ serverId }),
				)
				sourceRemoved = true
			}),
		)
		let result: McpHubConnectResult | null = null
		yield* step(
			`connect MCP server ${name}`,
			Effect.fnUntraced(function* () {
				result = yield* legacy(
					'org-transfer/post-commit.operation.connectTransferredServer',
					() => targetHub.connectTransferredServer({ serverId }),
				)
			}),
		)
		mcpConnections.push(
			describeOrgTransferMcpConnection({
				serverId,
				name,
				sourceRemoved,
				result,
				appOrigin: input.baseUrl,
				toSlug: plan.to.slug,
			}),
		)
	}
	for (const copy of plan.logoCopies) {
		yield* step(`delete source logo ${copy.fromKey}`, () =>
			r2('org-transfer/post-commit.delete', () =>
				env.COMMUNITY_ASSETS.delete(copy.fromKey),
			).pipe(Effect.mapError(outboundCause)),
		)
	}
	if (input.cleanupOrphans) {
		for (const orphan of plan.orphans) {
			switch (orphan.cleanup) {
				case 'entity-source':
					yield* step(`delete orphan source ${orphan.key}`, () =>
						legacy(
							'org-transfer/post-commit.deleteEntitySourceWithArtifacts',
							() =>
								deleteEntitySourceWithArtifacts({
									env,
									userId: fromId,
									source: orphan.row as unknown as EntitySourceRow,
								}),
						),
					)
					break
				case 'storage-bucket':
					yield* step(
						`delete orphan storage ${orphan.key}`,
						Effect.fnUntraced(function* () {
							yield* clearOwnerStorage({
								env,
								userId: fromId,
								storageId: orphan.key,
							})
							yield* legacy(
								'org-transfer/post-commit.operation.deleteStorageBucketInventory',
								() =>
									deleteStorageBucketInventory({
										db: env.APP_DB,
										userId: fromId,
										storageId: orphan.key,
									}),
							)
						}),
					)
					break
				// Already handled in the batch.
				case 'soft-delete':
				case 'delete':
					break
				default: {
					const exhaustive: never = orphan.cleanup
					return yield* Effect.fail(
						new Error(`Unknown orphan cleanup: ${String(exhaustive)}`),
					)
				}
			}
		}
	}
	for (const source of plan.moves.entity_sources) {
		yield* step(`discard repo sessions of source ${String(source['id'])}`, () =>
			legacy('org-transfer/post-commit.deleteRepoSessionsBySourceForUser', () =>
				deleteRepoSessionsBySourceForUser(env, {
					userId: fromId,
					sourceId: String(source['id']),
				}),
			),
		)
	}

	for (const row of plan.moves.saved_packages) {
		const packageId = String(row['id'])
		const sourceId = String(row['source_id'])
		yield* step(
			`reindex package ${String(row['kody_id'])}`,
			Effect.fnUntraced(function* () {
				yield* legacy(
					'org-transfer/post-commit.operation.deleteSavedPackageVector',
					() => deleteSavedPackageVector(env, packageId),
				)
				const loaded = yield* legacy(
					'org-transfer/post-commit.operation.loadPackageManifestBySourceId',
					() =>
						loadPackageManifestBySourceId({
							env,
							baseUrl: input.baseUrl,
							userId: toId,
							sourceId,
						}),
				)
				yield* legacy(
					'org-transfer/post-commit.operation.scheduleSavedPackageSearchIndexUpsert',
					() =>
						scheduleSavedPackageSearchIndexUpsert({
							env,
							packageId,
							userId: toId,
							embedText: buildSavedPackageEmbedText(loaded.manifest),
						}),
				)
			}),
		)
		invalidateInvokeContractFreshness({
			userId: fromId,
			packageIdOrKodyIds: [
				packageId,
				String(row['kody_id']),
				`kody:${String(row['name'])}`,
			],
			packageAppSlugs: [String(row['kody_id'])],
			sourceId,
		})
	}
	for (const job of plan.jobs) {
		yield* step(
			`reindex job ${job.record.name}`,
			Effect.fnUntraced(function* () {
				const view = toJobView(job.record)
				yield* legacy(
					'org-transfer/post-commit.operation.deleteJobVector',
					() => deleteJobVector(env, job.id),
				)
				yield* legacy(
					'org-transfer/post-commit.operation.upsertJobVector',
					() =>
						upsertJobVector(env, {
							jobId: job.id,
							userId: toId,
							embedText: buildJobEmbedText({
								name: view.name,
								scheduleSummary: view.scheduleSummary,
								sourceId: view.sourceId,
								publishedCommit: view.publishedCommit,
							}),
						}),
				)
			}),
		)
	}

	yield* step('clear source skills index', () =>
		legacy(
			'org-transfer/post-commit.deleteAllPackageSkillsIndexEntriesForUser',
			() => deleteAllPackageSkillsIndexEntriesForUser({ env, userId: fromId }),
		),
	)
	for (const ownerId of [fromId, toId] satisfies Array<OwnerId>) {
		yield* step(`refresh subscription topics for ${ownerId}`, () =>
			legacy(
				'org-transfer/post-commit.refreshPackageSubscriptionTopicMap',
				() =>
					refreshPackageSubscriptionTopicMap({
						env,
						baseUrl: input.baseUrl,
						userId: ownerId,
					}),
			),
		)
		yield* step(`sync job alarm for ${ownerId}`, () =>
			legacy('org-transfer/post-commit.syncJobManagerAlarm', () =>
				syncJobManagerAlarm({ env, userId: ownerId }),
			),
		)
	}
	invalidateCommunityPublicCache()
	return { leftovers, warnings, mcpConnections }
})
