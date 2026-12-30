import {
	observeUnusedJobs,
	reviewUnusedJobs,
} from '#worker/jobs/unused-jobs.ts'
import { drainDeviceNotifications } from '#worker/integrations/device-notifications.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { runSessionAnalyticsMaintenance } from '#worker/session-analytics/weekly.ts'
import { runDataBackfillTick } from './data-backfills.ts'
import { pruneExpiredGuestAccounts } from '#worker/guest/guest-account-purge.ts'
import { checkD1StorageAndAlert } from '#worker/app-db-storage-alert.ts'
import { checkD1OverloadAndAlert } from '#worker/d1-overload-alert.ts'
import { checkD1ReplicaReadsAndAlert } from '#worker/d1-replica-read-alert.ts'
import { checkVectorizeAccountsAndAlert } from '#worker/vectorize/vectorize-account-alert.ts'
import { reconcileSecondAgentStandardGifts } from '#worker/entitlements/second-agent-gift-reconciliation.ts'
import { applySecondAgentGiftInvoiceCredits } from '#worker/entitlements/second-agent-gift-invoice-credit.ts'
import * as Sentry from '@sentry/cloudflare'
import {
	applyPacedRestoreDrillSentryScope,
	classifyPacedRestoreDrillFailure,
	pacedRestoreDrillLane,
} from '@kody-internal/shared/backup-d1-paced-drill-alert.ts'
import {
	checkAuthDenialBurstAndNotify,
	checkLoginFailureBurstAndNotify,
} from '#app/auth-denial-alerts.ts'
import { checkEmailDeliveryBurstAndNotify } from '#app/email-delivery-alerts.ts'
import { checkEmailVerificationStallsAndNotify } from '#app/email-verification-stall-alerts.ts'
import { refreshFleetUsersAffectedAndMaybeAlert } from '#app/fleet-users-affected-alerts.ts'
import { refreshPackageOwnerErrorSpikesAndMaybeAlert } from '#app/package-owner-error-spike-alerts.ts'
import { pruneRetention } from '#app/retention.ts'
import { pruneUnverifiedAccounts } from '#worker/account/unverified-account-purge.ts'
import { pruneSoftDeleted } from '#worker/orgs/purge.ts'
import { purgePackagePreviews } from '#worker/package-previews/purge.ts'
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
import { expireTransferReleases } from '#worker/package-transfer/reconcile-releases.ts'
import { sweepOrgTransferStaging } from '#worker/org-transfer/staging-janitor.ts'
import { backfillCommunityListingsBehindPublished } from '#worker/community/listing-behind-backfill.ts'
import { backfillStorageBucketEstimates } from '#worker/storage-buckets/estimate-backfill.ts'
import { refreshAdminInsightsRunLogSnapshot } from '#worker/admin/insights-runlog-snapshot.ts'
import { refreshPlatformExecutionCountsSnapshot } from '#worker/admin/platform-execution-counts-snapshot.ts'
import { refreshFleetPackageErrorRateSnapshot } from '#worker/usage/fleet-package-error-rate.ts'
import { aggregateUsageRollups } from '#worker/usage/aggregate-rollups.ts'
import { recordMonthlySafetyCapCrossings } from '#worker/usage/monthly-safety-cap-crossings.ts'
import { runRecapRollupsLane } from '#worker/usage/recap-lane.ts'
import { aggregateConnectionUsageDaily } from '#worker/usage/connection-usage-rollup.ts'
import { aggregateCreditAttributionDaily } from '#worker/usage/credit-attribution.ts'
import { runDurableObjectDurationAttribution } from '#worker/usage/durable-object-duration-attribution.ts'
import { runCreditDebits } from '#worker/billing/credit-debits.ts'
import { sweepExpiredTemporaryGrants } from '#worker/credentials/temporary-grants.ts'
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
	type ScheduledLaneMessage,
	type ScheduledLaneName,
} from '@kody-internal/shared/jobs/scheduled-lanes.ts'
import {
	isJobsWorkerLocalLane,
	type ScheduledLaneMessage,
	type ScheduledLaneName,
} from '@kody-internal/shared/jobs/scheduled-lanes.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

/**
 * Execute one platform scheduled lane in the main worker. The cron trigger
 * and the scheduled dispatch queue live in the jobs worker (ADR 0016), which
 * forwards every lane it does not own through `JobsHost.runScheduledLane`.
 * Lanes the jobs worker executes locally (job scheduling watchdog) never
 * arrive here.
 */
export async function runScheduledLane(input: {
	env: Env
	lane: ScheduledLaneName
	scheduledAt: Date
}): Promise<unknown> {
	const baseUrl = input.env.APP_BASE_URL ?? 'https://kody.local'
	if (isJobsWorkerLocalLane(input.lane)) {
		throw new Error(
			`Scheduled lane "${input.lane}" is owned by the jobs worker and cannot run in the main worker.`,
		)
	}
	switch (input.lane) {
		case 'reconcile_artifacts_pushes':
			return reconcileArtifactsPushes({
				env: input.env,
				baseUrl,
				now: input.scheduledAt,
			})
		case 'repo_session_cleanup': {
			await expireTransferReleases(input.env, input.scheduledAt)
			const [sweep, cleanup] = await Promise.allSettled([
				sweepOrgTransferStaging(input.env, input.scheduledAt.getTime()),
				cleanupRepoSessionBranches({
					env: input.env,
					now: input.scheduledAt,
				}),
			])
			if (sweep.status === 'rejected' || cleanup.status === 'rejected')
				throw new AggregateError(
					[sweep, cleanup].flatMap((result) =>
						result.status === 'rejected' ? [result.reason] : [],
					),
					'Repository session maintenance failed.',
				)
			return cleanup.value
		}
		case 'reconcile_inbound_deliveries':
			return sweepStaleInboundDeliveries({
				env: input.env,
				now: input.scheduledAt,
			})
		case 'system_email_retention':
			return pruneSystemEmailRetention({
				db: input.env.APP_DB,
				blobs: input.env.EMAIL_BLOBS,
				now: input.scheduledAt,
			})
		case 'storage_bucket_estimate_backfill':
			return backfillStorageBucketEstimates({
				env: input.env,
				now: input.scheduledAt,
			})
		case 'community_listing_behind_backfill':
			return backfillCommunityListingsBehindPublished({
				env: input.env,
			})
		case 'data_backfills':
			return runDataBackfillTick(input.env.APP_DB)
		case 'd1_storage_reconciliation':
			return reconcileD1StorageBytes({
				db: input.env.APP_DB,
				env: input.env,
				jobs: jobsData(input.env),
				now: input.scheduledAt,
			})
		case 'second_agent_gift_reconciliation':
			return reconcileSecondAgentStandardGifts({
				env: input.env,
				now: input.scheduledAt,
			})
		case 'second_agent_gift_invoice_credits':
			if (!input.env.STRIPE_SECRET_KEY?.trim()) return null
			return applySecondAgentGiftInvoiceCredits({
				env: input.env,
				now: input.scheduledAt,
			})
		case 'oauth_purge_expired': {
			const id = input.env.OAUTH_PURGE_COORDINATOR.idFromName('global')
			const stub = input.env.OAUTH_PURGE_COORDINATOR.get(id)
			const [purged] = await Promise.all([
				withDeadline(
					{
						label: 'stub.run',
						timeoutMs: outboundTimeoutMs.durableObjectLongWork,
					},
					() => stub.run({ scheduledAt: input.scheduledAt.getTime() }),
				),
				drainDeviceNotifications(input.env).catch((error: unknown) => {
					reportHandledError('oauth-device-notification-maintenance', error)
				}),
			])
			return purged
		}
		case 'org_audit_outbox':
			// Expired temporary grants queue their audit events in the outbox,
			// so sweep them first. Secret reads settle their own, so a failed
			// sweep delays only the cleanup of secrets nobody reads.
			await sweepExpiredTemporaryGrants(input.env.APP_DB).catch(
				(error: unknown) => {
					reportHandledError('temporary-grants-sweep', error)
				},
			)
			return drainOrgAuditOutbox({
				env: input.env,
				now: input.scheduledAt,
			})
		case 'package_app_custom_hostnames_reconcile':
			return reconcilePackageAppCustomHostnames({
				env: input.env,
				now: input.scheduledAt,
			})
		case 'follow_maintenance':
			return runFollowMaintenance({
				env: input.env,
				now: input.scheduledAt,
			})
		case 'retention':
			return pruneRetention({ env: input.env, now: input.scheduledAt })
		case 'unverified_account_purge': {
			const unverified = await pruneUnverifiedAccounts({
				env: input.env,
				now: input.scheduledAt,
			})
			const guests = await pruneExpiredGuestAccounts({
				env: input.env,
				now: input.scheduledAt,
			})
			return { ...unverified, guests }
		}
		case 'soft_delete_purge':
			return pruneSoftDeleted({
				env: input.env,
				now: input.scheduledAt,
			})
		case 'package_preview_purge':
			return purgePackagePreviews(input.env, input.scheduledAt)
		case 'usage_aggregation': {
			// The lane lease keeps other sweeps from replacing the D1 totals
			// before settlement reads them alongside this sample's budget split.
			// Keep member identities out of the lane result.
			let aggregated: Awaited<ReturnType<typeof aggregateUsageRollups>>
			let aggregationError: unknown
			try {
				aggregated = await aggregateUsageRollups(input.env, input.scheduledAt)
			} catch (error) {
				// Keep going so idle-job review still observes Free packages, then
				// rethrow so this lane still reports the rollup failure.
				console.warn('usage-aggregation-failed', error)
				Sentry.captureException(error)
				aggregationError = error
				aggregated = { skipped: true, reason: 'aggregation_failed' }
			}
			const { budgetUnitsByOrg, debitUsage, ...result } = aggregated
			try {
				// A failed rollup can leave mixed rows, and crossing records are permanent.
				if (!aggregationError) {
					await recordMonthlySafetyCapCrossings({
						db: input.env.APP_DB,
						now: input.scheduledAt,
					})
				}
			} catch (error) {
				console.warn('monthly-safety-cap-crossings-failed', error)
				Sentry.captureException(error)
			}
			try {
				await aggregateCreditAttributionDaily(input.env, input.scheduledAt)
			} catch (error) {
				console.warn('credit-attribution-aggregation-failed', error)
				Sentry.captureException(error)
			}
			let connectionUsageFailed = false
			try {
				await aggregateConnectionUsageDaily(input.env, input.scheduledAt)
			} catch (error) {
				connectionUsageFailed = true
				console.warn('connection-usage-aggregation-failed', error)
			}
			let fleetPackageErrorRate:
				| { status: 'skipped'; reason: string }
				| { status: 'refreshed'; elevated: boolean }
			try {
				const refreshed = await refreshFleetPackageErrorRateSnapshot({
					env: input.env,
					now: input.scheduledAt,
				})
				fleetPackageErrorRate =
					refreshed.status === 'refreshed'
						? { status: 'refreshed', elevated: refreshed.elevation !== null }
						: refreshed
			} catch (error) {
				console.warn('fleet-package-error-rate-lane-failed', error)
				fleetPackageErrorRate = {
					status: 'skipped',
					reason: 'query_failed',
				}
			}
			let packageOwnerErrorSpike: Awaited<
				ReturnType<typeof refreshPackageOwnerErrorSpikesAndMaybeAlert>
			>
			try {
				packageOwnerErrorSpike =
					await refreshPackageOwnerErrorSpikesAndMaybeAlert({
						env: input.env,
						now: input.scheduledAt,
					})
			} catch (error) {
				console.warn('package-owner-error-spike-lane-failed', error)
				packageOwnerErrorSpike = {
					status: 'skipped',
					reason: 'query_failed',
				}
			}
			let sessionAnalytics:
				| Awaited<ReturnType<typeof runSessionAnalyticsMaintenance>>
				| { status: 'failed' }
			try {
				sessionAnalytics = await runSessionAnalyticsMaintenance({
					env: input.env,
					now: input.scheduledAt,
				})
			} catch (error) {
				console.warn('session-analytics-maintenance-failed', error)
				sessionAnalytics = { status: 'failed' }
			}
			let runLogSnapshot: { status: 'ok' | 'failed' }
			try {
				await refreshAdminInsightsRunLogSnapshot({
					env: input.env,
					now: input.scheduledAt,
				})
				runLogSnapshot = { status: 'ok' }
			} catch (error) {
				console.warn('admin-insights-run-log-snapshot-lane-failed', error)
				runLogSnapshot = { status: 'failed' }
			}
			let platformExecutionCountsSnapshot: { status: 'ok' | 'failed' }
			try {
				await refreshPlatformExecutionCountsSnapshot({
					env: input.env,
					now: input.scheduledAt,
				})
				platformExecutionCountsSnapshot = { status: 'ok' }
			} catch (error) {
				console.warn('platform-execution-counts-snapshot-lane-failed', error)
				platformExecutionCountsSnapshot = { status: 'failed' }
			}
			// Both hourly jobs depend on this particular sample. The separate
			// entitlement alert lane can run before aggregation or after a skip.
			let customerUsage
			if (!result.skipped) {
				// Credits debit only right after a successful recompute, so they
				// never read rollups older than this hour.
				let creditDebits:
					| Awaited<ReturnType<typeof runCreditDebits>>
					| { status: 'failed' }
				try {
					creditDebits = await runCreditDebits({
						env: input.env,
						now: input.scheduledAt,
						budgetUnitsByOrg,
						debitUsage,
					})
				} catch (error) {
					console.warn('credit-debits-lane-failed', error)
					creditDebits = { status: 'failed' }
				}
				let userWarnings:
					| Awaited<ReturnType<typeof sendUserEntitlementWarningEmails>>
					| { status: 'failed' }
				try {
					userWarnings = await sendUserEntitlementWarningEmails({
						env: input.env,
						now: input.scheduledAt,
					})
				} catch (error) {
					console.warn('user-entitlement-warning-emails-failed', error)
					userWarnings = { status: 'failed' }
				}
				customerUsage = { creditDebits, userWarnings }
			}
			try {
				// A failed connection rollup can hide recent api-token use, so only
				// record that the package was seen. Do not warn or pause from it.
				if (connectionUsageFailed) await observeUnusedJobs(input.env)
				else await reviewUnusedJobs(input.env)
			} catch (error) {
				console.warn('unused-jobs-review-failed', error)
				Sentry.captureException(error)
			}
			if (aggregationError) throw aggregationError
			return {
				...result,
				fleetPackageErrorRate,
				packageOwnerErrorSpike,
				runLogSnapshot,
				platformExecutionCountsSnapshot,
				sessionAnalytics,
				...customerUsage,
			}
		}
		case 'recap_rollups':
			return runRecapRollupsLane({
				env: input.env,
				now: input.scheduledAt,
			})
		case 'durable_object_duration_attribution':
			return runDurableObjectDurationAttribution({
				env: input.env,
				now: input.scheduledAt,
			})
		case 'auth_denial_alert': {
			// Settled first so an audit-database failure still fails the lane
			// without skipping the other checks.
			const [authDenials, loginFailures] = await Promise.allSettled([
				checkAuthDenialBurstAndNotify({
					env: input.env,
					now: input.scheduledAt,
				}),
				checkLoginFailureBurstAndNotify({
					env: input.env,
					now: input.scheduledAt,
				}),
			])
			let webhookAuthRegressions:
				| Awaited<ReturnType<typeof checkWebhookAuthRegressionsAndAlert>>
				| { status: 'failed' }
			try {
				webhookAuthRegressions = await checkWebhookAuthRegressionsAndAlert({
					env: input.env,
					now: input.scheduledAt,
				})
			} catch (error) {
				console.warn('webhook-auth-regression-lane-failed', error)
				webhookAuthRegressions = { status: 'failed' }
			}
			if (authDenials.status === 'rejected') throw authDenials.reason
			if (loginFailures.status === 'rejected') throw loginFailures.reason
			return {
				...authDenials.value,
				loginFailures: loginFailures.value,
				webhookAuthRegressions,
			}
		}
		case 'email_delivery_alert':
			return checkEmailDeliveryBurstAndNotify({
				env: input.env,
				now: input.scheduledAt,
			})
		case 'email_verification_stall_alert':
			return checkEmailVerificationStallsAndNotify({
				env: input.env,
				now: input.scheduledAt,
			})
		case 'usage_entitlement_alert': {
			let errorRateEmails:
				| Awaited<ReturnType<typeof sendUserErrorRateEmails>>
				| { status: 'failed' }
			try {
				errorRateEmails = await sendUserErrorRateEmails({
					env: input.env,
					now: input.scheduledAt,
				})
			} catch (error) {
				console.warn('user-error-rate-emails-failed', error)
				errorRateEmails = { status: 'failed' }
			}
			let usageCampaign:
				| Awaited<ReturnType<typeof sendUserUsageCampaignEmails>>
				| { status: 'failed' }
			try {
				usageCampaign = await sendUserUsageCampaignEmails({
					env: input.env,
					now: input.scheduledAt,
				})
			} catch (error) {
				console.warn('user-usage-campaign-emails-failed', error)
				usageCampaign = { status: 'failed' }
			}
			const ops = await emitFleetEntitlementCrossingEvents({
				env: input.env,
				now: input.scheduledAt,
			})
			return { ...ops, errorRateEmails, usageCampaign }
		}
		case 'kit_subscriber_sync': {
			try {
				return await reconcileKitSubscribers({
					env: input.env,
					now: input.scheduledAt,
				})
			} catch (error) {
				console.warn('kit-subscriber-sync-failed', error)
				return { status: 'failed' }
			}
		}
		// DR export lanes are dispatched on cadence by the jobs worker without
		// access to DR configuration; both ticks exit cheaply with a
		// `not-configured` result when DR export is disabled.
		case 'dr_export':
			return runDrExportTick({ env: input.env, now: input.scheduledAt })
		case 'dr_export_watchdog':
			return runDrExportWatchdogTick({
				env: input.env,
				now: input.scheduledAt,
			})
		case 'dr_d1_paced_backup':
			return runD1PacedBackupTick({
				env: input.env,
				now: input.scheduledAt,
			})
		case 'dr_d1_paced_backup_watchdog':
			return runD1PacedBackupWatchdogTick({
				env: input.env,
				now: input.scheduledAt,
			})
		case 'dr_d1_paced_freshness':
			return runD1PacedFreshnessTick({
				env: input.env,
				now: input.scheduledAt,
			})
		case 'dr_d1_paced_restore_drill':
			return runD1PacedRestoreDrillTick({
				env: input.env,
				now: input.scheduledAt,
			})
		case 'dlq_depth_alert':
			return checkDlqDepthAndAlert({
				env: input.env,
				now: input.scheduledAt,
			})
		case 'fleet_users_affected_alert':
			return refreshFleetUsersAffectedAndMaybeAlert({
				env: input.env,
				now: input.scheduledAt,
			})
		case 'd1_replica_read_alert': {
			const options = { env: input.env, now: input.scheduledAt }
			const [replica, overload] = await Promise.allSettled([
				checkD1ReplicaReadsAndAlert(options),
				checkD1OverloadAndAlert(options),
			])
			// Keep the replica check independent of the optional log feed.
			// Do not include a failed provider payload in the scheduled result.
			if (overload.status === 'rejected')
				console.warn('d1-overload-alert-failed')
			if (replica.status === 'rejected') throw replica.reason
			return {
				...replica.value,
				overload:
					overload.status === 'fulfilled'
						? overload.value
						: { status: 'skipped', reason: 'overload_alert_failed' },
			}
		}
		case 'app_db_storage_alert': {
			// One database's failure must not cancel the other check.
			const check = (database: 'APP_DB' | 'AUDIT_DB') =>
				checkD1StorageAndAlert({
					env: input.env,
					database,
					now: input.scheduledAt,
				})
			const [app, audit] = await Promise.allSettled([
				check('APP_DB'),
				check('AUDIT_DB'),
			])
			if (app.status === 'rejected') throw app.reason
			if (audit.status === 'rejected') throw audit.reason
			return { ...app.value, audit: audit.value }
		}
		case 'vectorize_account_alert':
			return checkVectorizeAccountsAndAlert({
				env: input.env,
				now: input.scheduledAt,
			})
		default: {
			const exhaustive: never = input.lane
			throw new Error(`Unhandled scheduled lane: ${String(exhaustive)}`)
		}
	}
}

export async function runScheduledLaneWithFailureIsolation(input: {
	env: Env
	message: ScheduledLaneMessage
}): Promise<'completed' | 'd1_lock_contention' | 'failed'> {
	const scheduledAt = new Date(input.message.scheduledTime)
	const lane = input.message.lane
	const leaseMs = scheduledLaneLeaseMs[lane]
	let leaseHolder: string | null = null
	try {
		if (leaseMs !== undefined) {
			const holder = crypto.randomUUID()
			const acquired = await acquireScheduledLaneLease(input.env.APP_DB, {
				lane,
				holder,
				leaseMs,
				now: new Date(),
			})
			if (!acquired) {
				console.warn('scheduled_lane_skipped_overlap', {
					lane,
					scheduledTime: scheduledAt.toISOString(),
				})
				if (lane === 'usage_aggregation') {
					try {
						// The lease holder may not have rolled up connection usage yet.
						await observeUnusedJobs(input.env)
					} catch (error) {
						console.warn('unused-jobs-review-failed', error)
						Sentry.captureException(error)
					}
				}
				return 'completed'
			}
			leaseHolder = holder
		}
		await runScheduledLane({ env: input.env, lane, scheduledAt })
		return 'completed'
	} catch (error) {
		if (isRetryableD1LockError(error)) {
			console.warn(
				`scheduled_lane_d1_lock_contention lane=${input.message.lane}`,
				error,
			)
			return 'd1_lock_contention'
		}
		console.error(
			`scheduled_lane_failed lane=${input.message.lane}`,
			{
				errorName: error instanceof Error ? error.name : 'Unknown',
				errorMessage:
					error instanceof Error ||
					(error !== null &&
						typeof error === 'object' &&
						'message' in error &&
						typeof error.message === 'string')
						? error.message
						: typeof error === 'string'
							? error
							: 'Unknown thrown value',
			},
			error,
		)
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
						error instanceof D1PacedRestoreDrillError ? error.checkpoint : null,
				})
			}
			Sentry.captureException(error)
		})
		return 'failed'
	} finally {
		if (leaseHolder !== null) {
			try {
				await releaseScheduledLaneLease(input.env.APP_DB, {
					lane,
					holder: leaseHolder,
				})
			} catch (releaseError) {
				// The lease expires on its own; the next tick after it lapses runs.
				console.warn('scheduled_lane_lease_release_failed', {
					lane,
					error: releaseError,
				})
			}
		}
	}
}
