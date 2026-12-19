import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import { reviewTransferReleases } from '#worker/package-transfer/release-plan.ts'
import { prepareTransferReleaseCutover } from '#worker/package-transfer/release-cutover.ts'
import { createIsolatedArtifactRebuildRunner } from '#worker/repo/isolated-artifact-rebuild.ts'
import type { PackageTransferDetails } from '#worker/package-transfer/review.ts'
import type { PackageTransferTimings } from '#worker/package-transfer/timings.ts'
import {
	createPackageJobCallerContext,
	serializeCallerContext,
} from '#worker/jobs/service.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import { mcpClientHubTransferStub } from '#worker/mcp-client/hub-transfer.ts'
import { orgAuditWriterForPerson } from '#worker/orgs/org-audit.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	commitOrgAuditOutbox,
	orgAuditOutboxInsertStatement,
	planOrgAuditOutbox,
} from '#worker/orgs/org-audit-outbox.ts'
import {
	listPinnedConnectionsForOrg,
	planPinnedConnectionWipes,
} from '#worker/integrations/pinned-connections.ts'
import type { OrgTransferEffects } from './apply.ts'
import { writeOrgTransferBackup } from './backup.ts'
import { runOrgTransferPostCommit } from './post-commit.ts'
import { resealOrgTransferSecrets } from './reencrypt.ts'
import { loadOrgTransferSnapshot } from './snapshot.ts'
import {
	stageOrgTransferStorage,
	verifyStagedOrgTransferStorage,
} from './stage-storage.ts'
import {
	cleanupOrgTransferStaging,
	orgTransferCleanupPageSize,
} from './staging-cleanup.ts'
import { isOwnerStorageEmpty } from './storage-copy.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

export function defaultOrgTransferEffects(input: {
	env: Env
	baseUrl: string
	actor: { userId: string; username: string | null }
	planningSignal?: AbortSignal
	stageCheckpoint?: Parameters<typeof reviewTransferReleases>[0]['checkpoint']
	dryRunJobId?: string
	stagingTtlSeconds?: number
	timings?: PackageTransferTimings
}): OrgTransferEffects {
	const { env, baseUrl } = input
	return {
		prepareReleaseCutover: (cutover) =>
			prepareTransferReleaseCutover({ env, ...cutover }),
		...(createIsolatedArtifactRebuildRunner(env)
			? {
					reviewReleases: ({ details, ...review }) =>
						reviewTransferReleases({
							...review,
							env,
							baseUrl,
							signal: input.planningSignal,
							checkpoint: input.stageCheckpoint,
							dryRunJobId: input.dryRunJobId,
							stagingTtlSeconds: input.stagingTtlSeconds,
							timings: input.timings,
							maxPackages: details.transfer === 'packages' ? 16 : undefined,
							subscriptionRepoints: (details as Partial<PackageTransferDetails>)
								.subscription_repoints,
							dependencyRewrites: (details as Partial<PackageTransferDetails>)
								.dependency_rewrites,
							mappingsMoved:
								(details as Partial<PackageTransferDetails>).credential_transfer
									?.mappings_moved ?? [],
						}),
				}
			: {}),
		withWriteLease: (ownerId, write) =>
			withAccountWriteLease({
				db: env.APP_DB,
				env,
				ownerId: ownerId,
				holder: 'admin-org-resource-transfer',
				write,
			}),
		loadSnapshot: ({ from, to }) => loadOrgTransferSnapshot({ env, from, to }),
		reseal: (plan) => resealOrgTransferSecrets({ env, plan }),
		async writeBackup({ key, backup }) {
			const bucket = env.OPERATOR_BACKUPS
			if (!bucket) {
				throw new Error('OPERATOR_BACKUPS is not bound; refusing to apply.')
			}
			await writeOrgTransferBackup({ bucket, key, backup })
		},
		async copyLogo(copy) {
			const object = await withDeadline(
				{ label: 'community_assets.get', timeoutMs: outboundTimeoutMs.r2 },
				() => env.COMMUNITY_ASSETS.get(copy.fromKey),
			)
			// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- internal maintenance path with no caller to blame
			if (!object) throw new Error(`Logo ${copy.fromKey} was not found.`)
			try {
				await withDeadline(
					{ label: 'community_assets.put', timeoutMs: outboundTimeoutMs.r2 },
					() =>
						env.COMMUNITY_ASSETS.put(copy.toKey, object.body, {
							httpMetadata: object.httpMetadata,
						}),
				)
			} finally {
				if (!object.body.locked && !object.bodyUsed)
					await object.body
						.cancel()
						.catch((error: unknown) =>
							reportHandledError('cancel-transfer-logo-copy', error),
						)
			}
		},
		deleteLogo: (key) =>
			withDeadline(
				{ label: 'community_assets.delete', timeoutMs: outboundTimeoutMs.r2 },
				() => env.COMMUNITY_ASSETS.delete(key),
			),
		isStorageEmpty: ({ userId, storageId }) =>
			isOwnerStorageEmpty({ env, userId, storageId }),
		async copyStorage({
			fromUserId,
			toUserId,
			storageId,
			transferId,
			expiresAt,
		}) {
			const bucket = {
				env,
				from: fromUserId,
				to: toUserId,
				storageIds: [storageId],
				transferId,
			}
			await stageOrgTransferStorage({
				...bucket,
				expiresAt,
				checkpoint: (_name, work) => work(),
			})
			return (await verifyStagedOrgTransferStorage(bucket))[0]!
		},
		exportMcpServer: ({ userId, serverId }) =>
			withDeadline(
				{
					label: 'mcp_client_hub_transfer.export_server_for_transfer',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					mcpClientHubTransferStub({ env, userId }).exportServerForTransfer({
						serverId,
					}),
			),
		importMcpServer: ({ userId, transferId, stageId, transfer }) =>
			withDeadline(
				{
					label: 'mcp_client_hub_transfer.import_server_for_transfer',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					mcpClientHubTransferStub({ env, userId }).stageServerForTransfer({
						transferId,
						stageId,
						transfer,
					}),
			),
		discardMcpServerImport: ({ userId, serverId, stageId }) =>
			withDeadline(
				{
					label: 'mcp_client_hub_transfer.discard_transferred_server',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					mcpClientHubTransferStub({ env, userId }).discardServerTransferStage({
						serverId,
						stageId,
					}),
			),
		async planPinnedMemberWipes({ orgId, appSlugs }) {
			const connections = []
			for (const appSlug of appSlugs) {
				connections.push(
					...(await listPinnedConnectionsForOrg({
						db: env.APP_DB,
						pinnedOrgId: orgId,
						appSlug,
					})),
				)
			}
			return planPinnedConnectionWipes({
				env,
				connections,
				reason: 'app_deleted',
				audit: orgAuditWriterForPerson(env, input.actor),
			})
		},
		async jobCallerContextJson({ userId, packageId }) {
			return serializeCallerContext(
				await createPackageJobCallerContext({
					env,
					db: env.APP_DB,
					baseUrl,
					userId,
					packageId,
				}),
			)
		},
		transferJobs: (transfer) =>
			jobsData(env).transferJobsOwnerIfCurrent(transfer),
		async cleanupTransfer({ storageCount, ...transfer }) {
			// Direct transfers have no staged artifacts. Even a move with no
			// buckets needs one pass to finish the journal and any job undo.
			const pages = Math.max(
				1,
				Math.ceil(storageCount / orgTransferCleanupPageSize),
			)
			for (let page = 0; page < pages; page++) {
				await cleanupOrgTransferStaging({ env, now: Date.now(), ...transfer })
			}
		},
		planAudit(events) {
			const writer = orgAuditWriterForPerson(env, input.actor)
			const plans = events.map((event) =>
				planOrgAuditOutbox(writer, {
					orgId: event.orgId,
					action: event.action,
					resourceType: event.credentialId
						? 'credential'
						: event.packageId
							? 'package'
							: 'org',
					resourceId: event.credentialId ?? event.packageId ?? event.orgId,
					details: event.details,
				}),
			)
			return {
				statements: plans.map((plan) =>
					orgAuditOutboxInsertStatement(env.APP_DB, plan),
				),
				async deliver() {
					for (const plan of plans) await commitOrgAuditOutbox(writer, plan)
				},
			}
		},
		afterCommit: ({ plan, cleanupOrphans, scoped }) =>
			runOrgTransferPostCommit({
				env,
				baseUrl,
				plan,
				cleanupOrphans,
				scoped,
			}),
	}
}
