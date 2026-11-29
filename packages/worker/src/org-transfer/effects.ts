import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	durableObject,
	outboundCause,
	r2,
} from '@kody-internal/shared/effect/outbound.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import {
	createPackageJobCallerContext,
	serializeCallerContext,
} from '#worker/jobs/service.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import { mcpClientHubTransferStub } from '#worker/mcp-client/hub-transfer.ts'
import { orgAuditWriterForPerson } from '#worker/orgs/org-audit.ts'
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
	clearOwnerStorage,
	copyOwnerStorage,
	isOwnerStorageEmpty,
} from './storage-copy.ts'

export function defaultOrgTransferEffects(input: {
	env: Env
	baseUrl: string
	actor: { userId: string; username: string | null }
}): OrgTransferEffects {
	const { env, baseUrl } = input
	return {
		withWriteLease: (ownerId, write) =>
			withAccountWriteLease({
				db: env.APP_DB,
				env,
				stableUserId: ownerId,
				holder: 'admin-org-resource-transfer',
				write,
			}),
		loadSnapshot: ({ from, to }) => loadOrgTransferSnapshot({ env, from, to }),
		reseal: (plan) => resealOrgTransferSecrets({ env, plan }),
		writeBackup: Effect.fn('org-transfer/effects.writeBackup')(function* ({
			key,
			backup,
		}) {
			const bucket = env.OPERATOR_BACKUPS
			if (!bucket) {
				return yield* Effect.fail(
					new Error('OPERATOR_BACKUPS is not bound; refusing to apply.'),
				)
			}
			yield* writeOrgTransferBackup({ bucket, key, backup })
		}),
		copyLogo: Effect.fn('org-transfer/effects.copyLogo')(function* (copy) {
			const object = yield* r2('org-transfer/effects.copyLogo.get', () =>
				env.COMMUNITY_ASSETS.get(copy.fromKey),
			).pipe(Effect.mapError(outboundCause))
			if (!object)
				return yield* Effect.fail(
					new Error(`Logo ${copy.fromKey} was not found.`),
				)
			yield* Effect.gen(function* () {
				const outboundArg1 = yield* r2(
					'org-transfer/effects.copyLogo.arrayBuffer',
					() => object.arrayBuffer(),
				).pipe(Effect.mapError(outboundCause))
				return yield* r2('org-transfer/effects.copyLogo.put', () =>
					env.COMMUNITY_ASSETS.put(copy.toKey, outboundArg1, {
						httpMetadata: object.httpMetadata,
					}),
				).pipe(Effect.mapError(outboundCause))
			})
		}),
		deleteLogo: (key) =>
			r2('org-transfer/effects.deleteLogo', () =>
				env.COMMUNITY_ASSETS.delete(key),
			).pipe(Effect.mapError(outboundCause)),
		isStorageEmpty: ({ userId, storageId }) =>
			isOwnerStorageEmpty({ env, userId, storageId }),
		copyStorage: (copy) => copyOwnerStorage({ env, ...copy }),
		clearStorage: ({ userId, storageId }) =>
			clearOwnerStorage({ env, userId, storageId }),
		exportMcpServer: ({ userId, serverId }) =>
			durableObject('org-transfer/effects.exportMcpServer', () =>
				mcpClientHubTransferStub({ env, userId }).exportServerForTransfer({
					serverId,
				}),
			).pipe(Effect.mapError(outboundCause)),
		importMcpServer: ({ userId, transfer }) =>
			durableObject('org-transfer/effects.importMcpServer', () =>
				mcpClientHubTransferStub({ env, userId }).importServerForTransfer(
					transfer,
				),
			).pipe(Effect.mapError(outboundCause)),
		discardMcpServerImport: ({ userId, serverId }) =>
			durableObject('org-transfer/effects.discardMcpServerImport', () =>
				mcpClientHubTransferStub({ env, userId }).discardTransferredServer({
					serverId,
				}),
			).pipe(Effect.mapError(outboundCause)),
		planPinnedMemberWipes: Effect.fn(
			'org-transfer/effects.planPinnedMemberWipes',
		)(function* ({ orgId, appSlugs }) {
			const connections: Awaited<
				ReturnType<typeof listPinnedConnectionsForOrg>
			> = []
			for (const appSlug of appSlugs) {
				connections.push(
					...(yield* legacy(
						'org-transfer/effects.planPinnedMemberWipes.listPinnedConnectionsForOrg',
						() =>
							listPinnedConnectionsForOrg({
								db: env.APP_DB,
								pinnedOrgId: orgId,
								appSlug,
							}),
					)),
				)
			}
			const plan = yield* legacy(
				'org-transfer/effects.planPinnedMemberWipes.planPinnedConnectionWipes',
				() =>
					planPinnedConnectionWipes({
						env,
						connections,
						reason: 'app_deleted',
						audit: orgAuditWriterForPerson(env, input.actor),
					}),
			)
			return {
				statements: plan.statements,
				afterCommit: () =>
					legacy('org-transfer/effects.afterPinnedMemberWipes', () =>
						plan.afterCommit(),
					),
			}
		}),
		jobCallerContextJson: Effect.fn(
			'org-transfer/effects.jobCallerContextJson',
		)(function* ({ userId, packageId }) {
			return serializeCallerContext(
				yield* legacy(
					'org-transfer/effects.jobCallerContextJson.createPackageJobCallerContext',
					() =>
						createPackageJobCallerContext({
							env,
							db: env.APP_DB,
							baseUrl,
							userId,
							packageId,
						}),
				),
			)
		}),
		transferJobs: (transfer) =>
			legacy('org-transfer/effects.transferJobsOwner', () =>
				jobsData(env).transferJobsOwner(transfer),
			),
		planAudit: Effect.fn('org-transfer/effects.planAudit')(function* (events) {
			const writer = orgAuditWriterForPerson(env, input.actor)
			const plans = yield* Effect.forEach(
				events,
				(event) =>
					planOrgAuditOutbox(writer, {
						orgId: event.orgId,
						action: event.action,
						resourceType: 'org',
						resourceId: event.orgId,
						details: event.details,
					}),
				{ concurrency: 1 },
			)
			return {
				statements: plans.map((plan) =>
					orgAuditOutboxInsertStatement(env.APP_DB, plan),
				),
				deliver: Effect.fn('org-transfer/effects.deliver')(function* () {
					for (const plan of plans) yield* commitOrgAuditOutbox(writer, plan)
				}),
			}
		}),
		afterCommit: ({ plan, cleanupOrphans }) =>
			runOrgTransferPostCommit({ env, baseUrl, plan, cleanupOrphans }),
	}
}
