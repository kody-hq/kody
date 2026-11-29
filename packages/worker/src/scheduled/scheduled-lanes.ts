import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import {
	durableObject,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'

import { runSessionAnalyticsMaintenance } from '#worker/session-analytics/weekly.ts'
import { pruneExpiredGuestAccounts } from '#worker/guest/guest-account-purge.ts'
import { checkD1ReplicaReadsAndAlert } from '#worker/d1-replica-read-alert.ts'
import { runPackageAppHostMigrationReminder } from '#worker/package-codemods/host-migration-reminder.ts'
import { reconcileSecondAgentStandardGifts } from '#worker/entitlements/second-agent-gift-reconciliation.ts'
import * as Sentry from '@sentry/cloudflare'
import {
	applyPacedRestoreDrillSentryScope,
	classifyPacedRestoreDrillFailure,
	pacedRestoreDrillLane,
} from '@kody-internal/shared/backup-d1-paced-drill-alert.ts'
import { checkAuthDenialBurstAndNotify } from '#app/auth-denial-alerts.ts'
import { checkEmailDeliveryBurstAndNotify } from '#app/email-delivery-alerts.ts'
import { checkEmailVerificationStallsAndNotify } from '#app/email-verification-stall-alerts.ts'
import { refreshFleetUsersAffectedAndMaybeAlert } from '#app/fleet-users-affected-alerts.ts'
import { refreshPackageOwnerErrorSpikesAndMaybeAlert } from '#app/package-owner-error-spike-alerts.ts'
import { pruneRetention } from '#app/retention.ts'
import { pruneUnverifiedAccounts } from '#worker/account/unverified-account-purge.ts'
import { pruneSoftDeleted } from '#worker/orgs/purge.ts'
import { reconcileKitSubscribers } from '#worker/kit/subscriber-sync.ts'
import { sendUserEntitlementWarningEmails } from '#worker/entitlements/user-entitlement-warning-emails.ts'
import { sendUserErrorRateEmails } from '#app/user-error-rate-emails.ts'
import { sendUserUsageCampaignEmails } from '#app/user-usage-campaign-emails.ts'
import { emitFleetEntitlementCrossingEvents } from '#app/usage-entitlement-alerts.ts'
import { isRetryableD1LockError } from '#worker/d1-retry.ts'
import {
	runD1PacedBackupTick,
	runD1PacedBackupWatchdogTick,
	runD1PacedFreshnessTick,
} from '#worker/dr/d1-paced-backup.ts'
import {
	D1PacedRestoreDrillError,
	runD1PacedRestoreDrillTick,
} from '#worker/dr/d1-paced-restore-drill.ts'
import {
	runDrExportTick,
	runDrExportWatchdogTick,
} from '#worker/dr/exporter.ts'
import { sweepStaleInboundDeliveries } from '#worker/email/reconcile-inbound-deliveries.ts'
import { pruneSystemEmailRetention } from '#worker/email/system-email.ts'
import { reconcileD1StorageBytes } from '#worker/entitlements/d1-storage-reconciliation.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import { reconcileArtifactsPushes } from '#worker/jobs/reconcile-artifacts-pushes.ts'
import { cleanupRepoSessionBranches } from '#worker/repo/repo-session-cleanup.ts'
import { backfillCommunityListingsBehindPublished } from '#worker/community/listing-behind-backfill.ts'
import { backfillStorageBucketEstimates } from '#worker/storage-buckets/estimate-backfill.ts'
import { refreshAdminInsightsRunLogSnapshot } from '#worker/admin/insights-runlog-snapshot.ts'
import { refreshFleetPackageErrorRateSnapshot } from '#worker/usage/fleet-package-error-rate.ts'
import { aggregateUsageRollups } from '#worker/usage/aggregate-rollups.ts'
import { aggregateConnectionUsageDaily } from '#worker/usage/connection-usage-rollup.ts'
import { aggregateCreditAttributionDaily } from '#worker/usage/credit-attribution.ts'
import { runDurableObjectDurationAttribution } from '#worker/usage/durable-object-duration-attribution.ts'
import { runCreditDebits } from '#worker/billing/credit-debits.ts'
import { drainOrgAuditOutbox } from '#worker/orgs/org-audit-outbox.ts'
import { checkWebhookAuthRegressionsAndAlert } from '#worker/webhooks/auth-regression-alert.ts'
import { reconcilePackageAppCustomHostnames } from '#worker/package-app-custom-hostnames/reconcile.ts'
import { runFollowMaintenance } from '#worker/follow/maintenance.ts'
import { checkDlqDepthAndAlert } from './dlq-depth-alert.ts'
import {
	acquireScheduledLaneLease,
	releaseScheduledLaneLease,
	scheduledLaneLeaseMs,
} from './scheduled-lane-lease.ts'

export {
	isScheduledLaneName,
	parseScheduledLaneMessage,
	scheduledLaneNames,
	type ScheduledLaneMessage,
	type ScheduledLaneName,
} from '@kody-internal/shared/jobs/scheduled-lanes.ts'
import {
	isJobsWorkerLocalLane,
	type ScheduledLaneMessage,
	type ScheduledLaneName,
} from '@kody-internal/shared/jobs/scheduled-lanes.ts'

/**
 * Execute one platform scheduled lane in the main worker. The cron trigger
 * and the scheduled dispatch queue live in the jobs worker (ADR 0016), which
 * forwards every lane it does not own through `JobsHost.runScheduledLane`.
 * Lanes the jobs worker executes locally (job scheduling watchdog) never
 * arrive here.
 */
export const runScheduledLane = Effect.fn('scheduled-lanes.runScheduledLane')(
	function* (input: {
		env: Env
		lane: ScheduledLaneName
		scheduledAt: Date
	}): Effect.fn.Return<unknown, unknown> {
		const baseUrl = input.env.APP_BASE_URL ?? 'https://kody.local'
		if (isJobsWorkerLocalLane(input.lane)) {
			return yield* Effect.fail(
				new Error(
					`Scheduled lane "${input.lane}" is owned by the jobs worker and cannot run in the main worker.`,
				),
			)
		}
		switch (input.lane) {
			case 'reconcile_artifacts_pushes':
				return yield* reconcileArtifactsPushes({
					env: input.env,
					baseUrl,
					now: input.scheduledAt,
				})
			case 'repo_session_cleanup':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.cleanupRepoSessionBranches',
					() =>
						cleanupRepoSessionBranches({
							env: input.env,
							now: input.scheduledAt,
						}),
				)
			case 'reconcile_inbound_deliveries':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.sweepStaleInboundDeliveries',
					() =>
						sweepStaleInboundDeliveries({
							env: input.env,
							now: input.scheduledAt,
						}),
				)
			case 'system_email_retention':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.pruneSystemEmailRetention',
					() =>
						pruneSystemEmailRetention({
							db: input.env.APP_DB,
							blobs: input.env.EMAIL_BLOBS,
							now: input.scheduledAt,
						}),
				)
			case 'storage_bucket_estimate_backfill':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.backfillStorageBucketEstimates',
					() =>
						backfillStorageBucketEstimates({
							env: input.env,
							now: input.scheduledAt,
						}),
				)
			case 'community_listing_behind_backfill':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.backfillCommunityListingsBehindPublished',
					() =>
						backfillCommunityListingsBehindPublished({
							env: input.env,
						}),
				)
			case 'd1_storage_reconciliation':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.reconcileD1StorageBytes',
					() =>
						reconcileD1StorageBytes({
							db: input.env.APP_DB,
							env: input.env,
							jobs: jobsData(input.env),
							now: input.scheduledAt,
						}),
				)
			case 'second_agent_gift_reconciliation':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.reconcileSecondAgentStandardGifts',
					() =>
						reconcileSecondAgentStandardGifts({
							env: input.env,
							now: input.scheduledAt,
						}),
				)
			case 'oauth_purge_expired': {
				const id = input.env.OAUTH_PURGE_COORDINATOR.idFromName('global')
				const stub = input.env.OAUTH_PURGE_COORDINATOR.get(id)
				return yield* durableObject(
					'scheduled-lanes.runScheduledLane.run',
					() => stub.run({ scheduledAt: input.scheduledAt.getTime() }),
				).pipe(Effect.mapError(outboundCause))
			}
			case 'org_audit_outbox':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.drainOrgAuditOutbox',
					() =>
						drainOrgAuditOutbox({
							env: input.env,
							now: input.scheduledAt,
						}),
				)
			case 'package_app_custom_hostnames_reconcile':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.reconcilePackageAppCustomHostnames',
					() =>
						reconcilePackageAppCustomHostnames({
							env: input.env,
							now: input.scheduledAt,
						}),
				)
			case 'package_app_host_migration_reminder':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.runPackageAppHostMigrationReminder',
					() =>
						runPackageAppHostMigrationReminder({
							env: input.env,
							now: input.scheduledAt,
						}),
				)
			case 'follow_maintenance':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.runFollowMaintenance',
					() =>
						runFollowMaintenance({
							env: input.env,
							now: input.scheduledAt,
						}),
				)
			case 'retention':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.pruneRetention',
					() => pruneRetention({ env: input.env, now: input.scheduledAt }),
				)
			case 'unverified_account_purge': {
				const unverified = yield* legacy(
					'scheduled-lanes.runScheduledLane.pruneUnverifiedAccounts',
					() =>
						pruneUnverifiedAccounts({
							env: input.env,
							now: input.scheduledAt,
						}),
				)
				const guests = yield* legacy(
					'scheduled-lanes.runScheduledLane.pruneExpiredGuestAccounts',
					() =>
						pruneExpiredGuestAccounts({
							env: input.env,
							now: input.scheduledAt,
						}),
				)
				return { ...unverified, guests }
			}
			case 'soft_delete_purge':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.pruneSoftDeleted',
					() =>
						pruneSoftDeleted({
							env: input.env,
							now: input.scheduledAt,
						}),
				)
			case 'usage_aggregation': {
				const result = yield* legacy(
					'scheduled-lanes.runScheduledLane.aggregateUsageRollups',
					() => aggregateUsageRollups(input.env, input.scheduledAt),
				)
				{
					const attempt1 = yield* Effect.exit(
						Effect.gen(function* () {
							yield* legacy(
								'scheduled-lanes.runScheduledLane.aggregateCreditAttributionDaily',
								() =>
									aggregateCreditAttributionDaily(input.env, input.scheduledAt),
							)
						}),
					)
					if (Exit.isFailure(attempt1)) {
						const error = Cause.squash(attempt1.cause)

						console.warn('credit-attribution-aggregation-failed', error)
						Sentry.captureException(error)
					}
				}
				{
					const attempt2 = yield* Effect.exit(
						Effect.gen(function* () {
							yield* legacy(
								'scheduled-lanes.runScheduledLane.aggregateConnectionUsageDaily',
								() =>
									aggregateConnectionUsageDaily(input.env, input.scheduledAt),
							)
						}),
					)
					if (Exit.isFailure(attempt2)) {
						const error = Cause.squash(attempt2.cause)

						console.warn('connection-usage-aggregation-failed', error)
					}
				}
				const fleetPackageErrorRate = yield* Effect.catchCause(
					Effect.gen(function* () {
						const refreshed = yield* legacy(
							'scheduled-lanes.runScheduledLane.refreshFleetPackageErrorRateSnapshot',
							() =>
								refreshFleetPackageErrorRateSnapshot({
									env: input.env,
									now: input.scheduledAt,
								}),
						)

						return refreshed.status === 'refreshed'
							? {
									status: 'refreshed',
									elevated: refreshed.elevation !== null,
								}
							: refreshed
					}),
					(cause) =>
						Effect.sync(() => {
							const error = Cause.squash(cause)

							console.warn('fleet-package-error-rate-lane-failed', error)

							return {
								status: 'skipped',
								reason: 'query_failed',
							} as const
						}),
				)
				const packageOwnerErrorSpike = yield* Effect.catchCause(
					legacy(
						'scheduled-lanes.runScheduledLane.refreshPackageOwnerErrorSpikesAndMaybeAlert',
						() =>
							refreshPackageOwnerErrorSpikesAndMaybeAlert({
								env: input.env,
								now: input.scheduledAt,
							}),
					),
					(cause) =>
						Effect.sync(() => {
							const error = Cause.squash(cause)

							console.warn('package-owner-error-spike-lane-failed', error)

							return {
								status: 'skipped',
								reason: 'query_failed',
							} as const
						}),
				)
				const sessionAnalytics = yield* Effect.catchCause(
					legacy(
						'scheduled-lanes.runScheduledLane.runSessionAnalyticsMaintenance',
						() =>
							runSessionAnalyticsMaintenance({
								env: input.env,
								now: input.scheduledAt,
							}),
					),
					(cause) =>
						Effect.sync(() => {
							const error = Cause.squash(cause)

							console.warn('session-analytics-maintenance-failed', error)

							return { status: 'failed' } as const
						}),
				)
				const runLogSnapshot = yield* Effect.catchCause(
					Effect.gen(function* () {
						yield* legacy(
							'scheduled-lanes.runScheduledLane.refreshAdminInsightsRunLogSnapshot',
							() =>
								refreshAdminInsightsRunLogSnapshot({
									env: input.env,
									now: input.scheduledAt,
								}),
						)

						return { status: 'ok' } as const
					}),
					(cause) =>
						Effect.sync(() => {
							const error = Cause.squash(cause)

							console.warn('admin-insights-run-log-snapshot-lane-failed', error)

							return { status: 'failed' } as const
						}),
				)
				// Credits debit only right after a successful recompute, so they
				// never read rollups older than this hour.
				const creditDebits = yield* Effect.catchCause(
					legacy('scheduled-lanes.runScheduledLane.runCreditDebits', () =>
						runCreditDebits({
							env: input.env,
							now: input.scheduledAt,
						}),
					),
					(cause) =>
						Effect.sync(() => {
							const error = Cause.squash(cause)

							console.warn('credit-debits-lane-failed', error)

							return { status: 'failed' } as const
						}),
				)
				return {
					...result,
					fleetPackageErrorRate,
					packageOwnerErrorSpike,
					runLogSnapshot,
					sessionAnalytics,
					creditDebits,
				}
			}
			case 'durable_object_duration_attribution':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.runDurableObjectDurationAttribution',
					() =>
						runDurableObjectDurationAttribution({
							env: input.env,
							now: input.scheduledAt,
						}),
				)
			case 'auth_denial_alert': {
				// Settled first so an audit-database failure still fails the lane
				// without skipping the webhook check.
				const [authDenials] = yield* Effect.all(
					[
						Effect.matchCause(
							legacy(
								'scheduled-lanes.runScheduledLane.checkAuthDenialBurstAndNotify',
								() =>
									checkAuthDenialBurstAndNotify({
										env: input.env,
										now: input.scheduledAt,
									}),
							),
							{
								onSuccess: (value) => ({ status: 'fulfilled' as const, value }),
								onFailure: (cause) => ({
									status: 'rejected' as const,
									reason: Cause.squash(cause),
								}),
							},
						),
					],
					{ concurrency: 'unbounded' },
				)
				const webhookAuthRegressions = yield* Effect.catchCause(
					legacy(
						'scheduled-lanes.runScheduledLane.checkWebhookAuthRegressionsAndAlert',
						() =>
							checkWebhookAuthRegressionsAndAlert({
								env: input.env,
								now: input.scheduledAt,
							}),
					),
					(cause) =>
						Effect.sync(() => {
							const error = Cause.squash(cause)

							console.warn('webhook-auth-regression-lane-failed', error)

							return { status: 'failed' } as const
						}),
				)
				if (authDenials.status === 'rejected')
					return yield* Effect.fail(authDenials.reason)
				return { ...authDenials.value, webhookAuthRegressions }
			}
			case 'email_delivery_alert':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.checkEmailDeliveryBurstAndNotify',
					() =>
						checkEmailDeliveryBurstAndNotify({
							env: input.env,
							now: input.scheduledAt,
						}),
				)
			case 'email_verification_stall_alert':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.checkEmailVerificationStallsAndNotify',
					() =>
						checkEmailVerificationStallsAndNotify({
							env: input.env,
							now: input.scheduledAt,
						}),
				)
			case 'usage_entitlement_alert': {
				const userWarnings = yield* Effect.catchCause(
					legacy(
						'scheduled-lanes.runScheduledLane.sendUserEntitlementWarningEmails',
						() =>
							sendUserEntitlementWarningEmails({
								env: input.env,
								now: input.scheduledAt,
							}),
					),
					(cause) =>
						Effect.sync(() => {
							const error = Cause.squash(cause)

							console.warn('user-entitlement-warning-emails-failed', error)

							return { status: 'failed' } as const
						}),
				)
				const errorRateEmails = yield* Effect.catchCause(
					legacy(
						'scheduled-lanes.runScheduledLane.sendUserErrorRateEmails',
						() =>
							sendUserErrorRateEmails({
								env: input.env,
								now: input.scheduledAt,
							}),
					),
					(cause) =>
						Effect.sync(() => {
							const error = Cause.squash(cause)

							console.warn('user-error-rate-emails-failed', error)

							return { status: 'failed' } as const
						}),
				)
				const usageCampaign = yield* Effect.catchCause(
					legacy(
						'scheduled-lanes.runScheduledLane.sendUserUsageCampaignEmails',
						() =>
							sendUserUsageCampaignEmails({
								env: input.env,
								now: input.scheduledAt,
							}),
					),
					(cause) =>
						Effect.sync(() => {
							const error = Cause.squash(cause)

							console.warn('user-usage-campaign-emails-failed', error)

							return { status: 'failed' } as const
						}),
				)
				const ops = yield* legacy(
					'scheduled-lanes.runScheduledLane.emitFleetEntitlementCrossingEvents',
					() =>
						emitFleetEntitlementCrossingEvents({
							env: input.env,
							now: input.scheduledAt,
						}),
				)
				return { ...ops, userWarnings, errorRateEmails, usageCampaign }
			}
			case 'kit_subscriber_sync': {
				{
					const attempt12 = yield* Effect.exit(
						Effect.gen(function* () {
							return yield* legacy(
								'scheduled-lanes.runScheduledLane.reconcileKitSubscribers',
								() =>
									reconcileKitSubscribers({
										env: input.env,
										now: input.scheduledAt,
									}),
							)
						}),
					)
					if (Exit.isFailure(attempt12)) {
						const error = Cause.squash(attempt12.cause)

						console.warn('kit-subscriber-sync-failed', error)
						return { status: 'failed' }
					}
					return attempt12.value
				}
			}
			// DR export lanes are dispatched on cadence by the jobs worker without
			// access to DR configuration; both ticks exit cheaply with a
			// `not-configured` result when DR export is disabled.
			case 'dr_export':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.runDrExportTick',
					() => runDrExportTick({ env: input.env, now: input.scheduledAt }),
				)
			case 'dr_export_watchdog':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.runDrExportWatchdogTick',
					() =>
						runDrExportWatchdogTick({
							env: input.env,
							now: input.scheduledAt,
						}),
				)
			case 'dr_d1_paced_backup':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.runD1PacedBackupTick',
					() =>
						runD1PacedBackupTick({
							env: input.env,
							now: input.scheduledAt,
						}),
				)
			case 'dr_d1_paced_backup_watchdog':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.runD1PacedBackupWatchdogTick',
					() =>
						runD1PacedBackupWatchdogTick({
							env: input.env,
							now: input.scheduledAt,
						}),
				)
			case 'dr_d1_paced_freshness':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.runD1PacedFreshnessTick',
					() =>
						runD1PacedFreshnessTick({
							env: input.env,
							now: input.scheduledAt,
						}),
				)
			case 'dr_d1_paced_restore_drill':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.runD1PacedRestoreDrillTick',
					() =>
						runD1PacedRestoreDrillTick({
							env: input.env,
							now: input.scheduledAt,
						}),
				)
			case 'dlq_depth_alert':
				return yield* checkDlqDepthAndAlert({
					env: input.env,
					now: input.scheduledAt,
				})
			case 'fleet_users_affected_alert':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.refreshFleetUsersAffectedAndMaybeAlert',
					() =>
						refreshFleetUsersAffectedAndMaybeAlert({
							env: input.env,
							now: input.scheduledAt,
						}),
				)
			case 'd1_replica_read_alert':
				return yield* legacy(
					'scheduled-lanes.runScheduledLane.checkD1ReplicaReadsAndAlert',
					() =>
						checkD1ReplicaReadsAndAlert({
							env: input.env,
							now: input.scheduledAt,
						}),
				)
			default: {
				const exhaustive: never = input.lane
				return yield* Effect.fail(
					new Error(`Unhandled scheduled lane: ${String(exhaustive)}`),
				)
			}
		}
	},
)

export const runScheduledLaneWithFailureIsolation = Effect.fn(
	'scheduled-lanes.runScheduledLaneWithFailureIsolation',
)(function* (input: {
	env: Env
	message: ScheduledLaneMessage
}): Effect.fn.Return<'completed' | 'd1_lock_contention' | 'failed', unknown> {
	const scheduledAt = new Date(input.message.scheduledTime)
	const lane = input.message.lane
	const leaseMs = scheduledLaneLeaseMs[lane]
	let leaseHolder: string | null = null
	{
		const attempt13 = yield* Effect.exit(
			Effect.gen(function* () {
				if (leaseMs !== undefined) {
					const holder = crypto.randomUUID()
					const acquired = yield* Effect.gen(function* () {
						const argument14 = {
							lane,
							holder,
							leaseMs,
							now: new Date(yield* Clock.currentTimeMillis),
						}
						return yield* acquireScheduledLaneLease(
							input.env.APP_DB,
							argument14,
						)
					})
					if (!acquired) {
						console.warn('scheduled_lane_skipped_overlap', {
							lane,
							scheduledTime: scheduledAt.toISOString(),
						})
						return { kind: 'return' as const, value: 'completed' as const }
					}
					leaseHolder = holder
				}
				yield* runScheduledLane({ env: input.env, lane, scheduledAt })
				return { kind: 'return' as const, value: 'completed' as const }
			}),
		)

		const holder = leaseHolder
		if (holder !== null) {
			{
				const attempt15 = yield* Effect.exit(
					Effect.gen(function* () {
						yield* releaseScheduledLaneLease(input.env.APP_DB, {
							lane,
							holder,
						})
					}),
				)
				if (Exit.isFailure(attempt15)) {
					const releaseError = Cause.squash(attempt15.cause)

					// The lease expires on its own; the next tick after it lapses runs.
					console.warn('scheduled_lane_lease_release_failed', {
						lane,
						error: releaseError,
					})
				}
			}
		}

		if (Exit.isFailure(attempt13)) {
			const error = Cause.squash(attempt13.cause)

			if (isRetryableD1LockError(error)) {
				console.warn(
					`scheduled_lane_d1_lock_contention lane=${input.message.lane}`,
					error,
				)
				return 'd1_lock_contention'
			}
			console.error(`scheduled_lane_failed lane=${input.message.lane}`, error)
			Sentry.withScope((scope) => {
				scope.setTag('scheduled.lane', input.message.lane)
				scope.setContext('scheduled', {
					lane: input.message.lane,
					scheduledTime: scheduledAt.toISOString(),
					cron: input.message.cron,
				})
				if (input.message.lane === pacedRestoreDrillLane) {
					applyPacedRestoreDrillSentryScope(scope, {
						kind:
							error instanceof D1PacedRestoreDrillError
								? error.kind
								: classifyPacedRestoreDrillFailure(error),
						checkpoint:
							error instanceof D1PacedRestoreDrillError
								? error.checkpoint
								: null,
					})
				}
				Sentry.captureException(error)
			})
			return 'failed'
		}
		return attempt13.value.value
	}
})
