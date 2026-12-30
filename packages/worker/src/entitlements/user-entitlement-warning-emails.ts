import { mapWithConcurrency } from '#worker/concurrency.ts'
import { runD1WithRetry } from '#worker/d1-retry.ts'
import { utcDayKey, utcMonthKey } from '@kody-internal/shared/date-keys.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { loadOrgUsageWarningsEnabled } from '#worker/orgs/usage-warnings.ts'
import {
	sendGatedTransactionalEmail,
	skippedByNotificationPreference,
} from '#worker/email/transactional-send-policy.ts'
import {
	buildUserEntitlementWarningEmail,
	type UserEntitlementWarningInclude,
	type UserEntitlementWarningKind,
} from '#app/email/messages.ts'
import { resolveTransactionalEmailConfig } from '#worker/email/sender-config.ts'
import { readAdminEntitlementConsumption } from '#worker/admin/entitlement-consumption.ts'
import { readMonthlyComputeUsage } from '#worker/billing/compute-overage-usage.ts'
import { readCreditWallet } from '#worker/billing/credit-wallet.ts'
import {
	computeMonthlyOverage,
	computeOverageIncludePercent,
	computeOverageUnitLabels,
	computeOverageWarningResourceLabels,
	customerFacingComputeOverageMeters,
	isCustomerFacingComputeMeter,
	resolvePastIncludeStopLimits,
	type ComputeOverageWarningResource,
} from '#universal/compute-overage.ts'
import {
	usesActivityCredits,
	planLimits,
	proCreditsPlanLimits,
	type EntitlementResource,
	type UserEntitlement,
} from '#universal/plans.ts'
import {
	getUserEntitlement,
	resolveUserEntitlementFromRow,
	resolveUserPlanFromRow,
	userEntitlementColumnsSql,
	type UserEntitlementRow,
} from '#worker/entitlements/service.ts'
import {
	joinOrgsOnPersonalOrgIdSql,
	personalOrgIdSql,
} from '#worker/orgs/personal-org-sql.ts'
import { observeOnlyUsageEventTypes } from '#universal/usage-event-types.ts'
import { sendToOrgBillingRecipients } from '#worker/billing/org-billing-emails.ts'
import {
	orgCreditsPath,
	orgSettingsPath,
	orgUsagePath,
} from '#universal/org-pages.ts'

export { type UserEntitlementWarningKind }

const observeOnlyMetricPlaceholders = observeOnlyUsageEventTypes
	.map(() => '?')
	.join(', ')

/**
 * Hourly user-facing entitlement warnings run after accepted rollups
 * in the usage aggregation lane.
 *
 * One email per crossing of 80% or 100% on a specific entitlement or
 * monthly compute include. Include crossings mail for
 * plans with a prepaid credit wallet, whether funded or empty. These notices
 * are separate from low-balance and auto-refill notices.
 * Staying over the same
 * threshold does not mail again. A later drop below that threshold, then a
 * climb back over it, is a new instance. Same-hour crossings of the same
 * kind still batch into one mail. Stock claims expire after 30 days unless
 * an hourly sweep still sees the user over and refreshes the TTL; daily
 * `*_per_day` claims stay scoped to the UTC day. Compute includes use
 * month-qualified stock claims so a July crossing does not suppress August.
 * The call to action opens the organization's credits page (add credits, or switch to Pro
 * first on Free and retired plans).
 *
 * The hosted execute cap does not wait for the sweep: the call that crosses
 * 80% or 100% of the daily limit mails through
 * {@link sendEntitlementWarningNow} on the same claims, and the sweep only
 * backstops a crossing that send missed.
 */

const userEntitlementWarningKvKeyPrefix = 'entitlement-warning-user:v3'
const userEntitlementWarningSweepLimit = 100
const userEntitlementWarningActiveSweepLimit = 80
const userEntitlementWarningStockSweepLimit = 40
const userEntitlementWarningComputeSweepLimit = 40
export const userEntitlementApproachingThreshold = 0.8
const userEntitlementReachedThreshold = 1
const warningSweepConcurrency = 4
const dailyClaimLookbackDays = 3
const userEntitlementWarningDailyClaimTtlSeconds = 36 * 60 * 60
const userEntitlementWarningStockClaimTtlSeconds = 30 * 24 * 60 * 60

const stockPackageThreshold = Math.ceil(planLimits.free.maxSavedPackages * 0.8)
const stockSecretThreshold = Math.ceil(planLimits.free.maxSecrets * 0.8)

type WarningCandidate = UserEntitlementRow & {
	/** Personal or team org that owns the usage and wallet. */
	org_id: OwnerId
	/** Beyond the normal sweep limit, read only monthly compute for CPU candidates. */
	computeOnly?: boolean
}

const candidateColumnsSql = `o.id AS org_id, ${userEntitlementColumnsSql('o')}`
const orgEntitlementJoinSql = `${joinOrgsOnPersonalOrgIdSql}${andLiveDeletedAtSql('o')}`
/** Owner-keyed stock / rollup rows join to the effective personal org id. */
const joinUsersOnOwnerKeyedIdSql = `INNER JOIN users u ON ${personalOrgIdSql} =`

export type UserWarningResource =
	| EntitlementResource
	| ComputeOverageWarningResource

export type UserEntitlementWarning = {
	resource: UserWarningResource
	label: string
	current: number
	limit: number
	percentOfLimit: number
	whatCounts?: string
	howToReduce?: string
	/** Monthly include (not a hard cap); worded as include used, never >100%. */
	include?: UserEntitlementWarningInclude
}

export type UserEntitlementWarningEmailResult =
	| { status: 'skipped'; reason: 'no_kv' | 'no_email_config' }
	| { status: 'no_warnings' }
	| {
			status: 'notified'
			emailedUsers: number
			emailsSent: number
			warnedResources: number
	  }

function isRetiredActivity(resource: UserWarningResource) {
	return (
		resource === 'execute_unique_workers_per_day' ||
		resource === 'job_runs_per_day' ||
		resource === 'automation_invocations_per_day'
	)
}

function isDailyEntitlementResource(resource: UserWarningResource) {
	return resource.endsWith('_per_day')
}

export function userEntitlementWarningKvKey(input: {
	userId: string
	kind: UserEntitlementWarningKind
	resource: UserWarningResource
	day?: string
	month?: string
}) {
	const base = `${userEntitlementWarningKvKeyPrefix}:${input.userId}:${input.kind}:${input.resource}`
	if (isDailyEntitlementResource(input.resource)) {
		if (!input.day) {
			throw new Error(
				`Daily entitlement warning key for ${input.resource} requires a UTC day`,
			)
		}
		return `${base}:${input.day}`
	}
	if (isCustomerFacingComputeMeter(input.resource)) {
		if (!input.month) {
			throw new Error(
				`Compute entitlement warning key for ${input.resource} requires a UTC month`,
			)
		}
		return `${base}:${input.month}`
	}
	return base
}

export async function sendUserEntitlementWarningEmails(input: {
	env: Env
	now?: Date
}): Promise<UserEntitlementWarningEmailResult> {
	const now = input.now ?? new Date()
	if (!input.env.BUNDLE_ARTIFACTS_KV) {
		return { status: 'skipped', reason: 'no_kv' }
	}
	const emailConfig = resolveTransactionalEmailConfig({ env: input.env })
	if (!emailConfig) {
		return { status: 'skipped', reason: 'no_email_config' }
	}

	const candidates = await runD1WithRetry(() =>
		listUsersForEntitlementWarningSweep(input.env.APP_DB, now),
	)
	if (candidates.length === 0) return { status: 'no_warnings' }

	let emailedUsers = 0
	let emailsSent = 0
	let warnedResources = 0
	let failedUsers = 0
	let firstError: unknown
	await mapWithConcurrency(
		candidates,
		warningSweepConcurrency,
		async (user) => {
			try {
				const sent = await warnOneUserIfNeeded({
					env: input.env,
					emailConfig,
					user,
					now,
				})
				if (!sent) return
				emailedUsers += 1
				emailsSent += sent.emailsSent
				warnedResources += sent.warnedResources
			} catch (error) {
				if (failedUsers === 0) firstError = error
				failedUsers += 1
				console.warn('user-entitlement-warning-user-failed', {
					orgId: user.org_id,
					impact: 'skipped entitlement warning check for org in this sweep',
					error: error instanceof Error ? error.message : String(error),
				})
			}
		},
	)

	if (failedUsers === candidates.length) {
		throw firstError
	}
	if (emailedUsers === 0) return { status: 'no_warnings' }
	console.info('user-entitlement-warning-emailed', {
		emailedUsers,
		emailsSent,
		warnedResources,
		...(failedUsers > 0 ? { failedUsers } : {}),
	})
	return { status: 'notified', emailedUsers, emailsSent, warnedResources }
}

async function warnOneUserIfNeeded(input: {
	env: Env
	emailConfig: { appBaseUrl: string; fromEmail: string }
	user: WarningCandidate
	now: Date
}): Promise<{ emailsSent: number; warnedResources: number } | null> {
	const kv = input.env.BUNDLE_ARTIFACTS_KV
	if (!kv) return null

	const ownerId = input.user.org_id
	const { creditsEligible } = resolveUserPlanFromRow(input.user, input.now)
	const balanceMicroUsd = creditsEligible
		? readCreditWallet(input.env.APP_DB, ownerId).then(
				(wallet) => wallet.balanceMicroUsd,
			)
		: 0
	const entitlement = await resolveUserEntitlementFromRow({
		db: input.env.APP_DB,
		stableUserId: ownerId,
		row: input.user,
		now: input.now,
		balanceMicroUsd,
	})
	const creditBilled = usesActivityCredits(entitlement)
	const [consumption, computeWarnings] = await Promise.all([
		input.user.computeOnly
			? []
			: readAdminEntitlementConsumption({
					env: input.env,
					usageUserId: ownerId,
					entitlement,
					now: input.now,
				}),
		readComputeOverageWarnings({
			db: input.env.APP_DB,
			stableUserId: ownerId,
			entitlement,
			balanceMicroUsd,
			now: input.now,
		}),
	])
	const approaching: Array<UserEntitlementWarning> = []
	const reached: Array<UserEntitlementWarning> = []
	for (const item of [...consumption, ...computeWarnings]) {
		if (
			item.resource === 'outbound_fetches_per_day' ||
			item.percentOfLimit == null ||
			(creditBilled && isRetiredActivity(item.resource))
		)
			continue
		const warning = {
			resource: item.resource,
			label: item.label,
			current: item.current,
			limit: item.limit,
			percentOfLimit: item.percentOfLimit,
			...('whatCounts' in item && item.whatCounts
				? { whatCounts: item.whatCounts }
				: {}),
			...('howToReduce' in item && item.howToReduce
				? { howToReduce: item.howToReduce }
				: {}),
			...('include' in item && item.include ? { include: item.include } : {}),
		}
		if (item.percentOfLimit >= userEntitlementReachedThreshold) {
			reached.push(warning)
			continue
		}
		if (item.percentOfLimit >= userEntitlementApproachingThreshold) {
			if (!creditBilled) approaching.push(warning)
			await deleteWarningClaims({
				kv,
				userId: ownerId,
				kind: 'reached',
				resource: item.resource,
				now: input.now,
			})
			continue
		}
		await Promise.all([
			deleteWarningClaims({
				kv,
				userId: ownerId,
				kind: 'approaching',
				resource: item.resource,
				now: input.now,
			}),
			deleteWarningClaims({
				kv,
				userId: ownerId,
				kind: 'reached',
				resource: item.resource,
				now: input.now,
			}),
		])
	}

	const newReached = await unclaimedWarnings({
		kv,
		userId: ownerId,
		kind: 'reached',
		warnings: reached,
		now: input.now,
	})
	const newApproaching = await unclaimedWarnings({
		kv,
		userId: ownerId,
		kind: 'approaching',
		warnings: approaching,
		now: input.now,
	})
	await refreshStillOverStockClaims({
		kv,
		userId: ownerId,
		now: input.now,
		reached,
		approaching,
		newReached,
		newApproaching,
	})
	if (newApproaching.length === 0 && newReached.length === 0) return null

	let emailsSent = 0
	let warnedResources = 0
	// Reached first so a same-hour jump to 100% sends the limit mail
	// even when an 80% send is also due.
	for (const [kind, warnings] of [
		['reached', newReached],
		['approaching', newApproaching],
	] as const) {
		const sent = await sendThresholdEmailIfNeeded({
			env: input.env,
			kv,
			emailConfig: input.emailConfig,
			ownerId,
			kind,
			warnings,
			now: input.now,
		})
		if (!sent) continue
		emailsSent += 1
		warnedResources += warnings.length
	}
	if (emailsSent === 0) return null
	return { emailsSent, warnedResources }
}

/**
 * Mail one entitlement crossing the moment a counted call crosses it rather
 * than on the next hourly sweep. Shares the sweep's per-window instance
 * claims, so whichever side sends first wins and the other skips.
 */
export async function sendEntitlementWarningNow(input: {
	env: Env
	ownerId: OwnerId
	kind: UserEntitlementWarningKind
	warning: UserEntitlementWarning
	now?: Date
}): Promise<boolean> {
	const now = input.now ?? new Date()
	const kv = input.env.BUNDLE_ARTIFACTS_KV
	if (!kv || input.warning.resource === 'outbound_fetches_per_day') return false
	const emailConfig = resolveTransactionalEmailConfig({ env: input.env })
	if (!emailConfig) return false
	const entitlement = await getUserEntitlement(input.env.APP_DB, {
		userId: input.ownerId,
		email: null,
	})
	if (
		usesActivityCredits(entitlement) &&
		(input.kind !== 'reached' ||
			input.warning.percentOfLimit < userEntitlementReachedThreshold ||
			isRetiredActivity(input.warning.resource))
	)
		return false
	const pending = await unclaimedWarnings({
		kv,
		userId: input.ownerId,
		kind: input.kind,
		warnings: [input.warning],
		now,
	})
	if (pending.length === 0) return false
	return await sendThresholdEmailIfNeeded({
		env: input.env,
		kv,
		emailConfig,
		ownerId: input.ownerId,
		kind: input.kind,
		warnings: pending,
		now,
	})
}

async function sendThresholdEmailIfNeeded(input: {
	env: Env
	kv: KVNamespace
	emailConfig: { appBaseUrl: string; fromEmail: string }
	ownerId: string
	kind: UserEntitlementWarningKind
	warnings: Array<UserEntitlementWarning>
	now: Date
}): Promise<boolean> {
	if (input.warnings.length === 0) return false
	if (!(await loadOrgUsageWarningsEnabled(input.env.APP_DB, input.ownerId))) {
		return false
	}

	const { appBaseUrl } = input.emailConfig
	let anySent = false
	try {
		let email: ReturnType<typeof buildUserEntitlementWarningEmail> | undefined
		await sendToOrgBillingRecipients({
			db: input.env.APP_DB,
			orgId: input.ownerId,
			sendOne: async (recipient) => {
				email ??= buildUserEntitlementWarningEmail({
					appBaseUrl,
					creditsUrl: new URL(
						orgCreditsPath(recipient.orgSlug),
						appBaseUrl,
					).toString(),
					usageUrl: new URL(
						orgUsagePath(recipient.orgSlug),
						appBaseUrl,
					).toString(),
					settingsUrl: new URL(
						orgSettingsPath(recipient.orgSlug),
						appBaseUrl,
					).toString(),
					kind: input.kind,
					warnings: input.warnings,
				})
				let sendResult: Awaited<ReturnType<typeof sendGatedTransactionalEmail>>
				try {
					sendResult = await sendGatedTransactionalEmail({
						db: input.env.APP_DB,
						notificationEnv: input.env,
						config: {
							accountId: input.env.CLOUDFLARE_ACCOUNT_ID,
							apiBaseUrl: input.env.CLOUDFLARE_API_BASE_URL,
							apiToken: input.env.CLOUDFLARE_API_TOKEN,
						},
						category: 'holdable',
						kind: 'entitlement_warning',
						message: {
							to: recipient.email,
							from: input.emailConfig.fromEmail,
							subject: email.subject,
							html: email.html,
							text: email.text,
						},
					})
				} catch (error) {
					console.warn('user-entitlement-warning-send-failed', error)
					return
				}
				if (skippedByNotificationPreference(sendResult)) {
					// Email off: the Browser push (if any) still claims this warning.
					anySent = true
					return
				}
				if (!sendResult.ok) {
					console.warn('user-entitlement-warning-send-skipped', {
						reason: sendResult.error ?? 'unconfigured',
					})
					return
				}
				anySent = true
			},
		})
	} catch (error) {
		console.warn('user-entitlement-warning-recipients-failed', error)
		return false
	}
	if (!anySent) return false

	await claimWarningInstance({
		kv: input.kv,
		userId: input.ownerId,
		kind: input.kind,
		warnings: input.warnings,
		now: input.now,
	})
	return true
}

async function unclaimedWarnings(input: {
	kv: KVNamespace
	userId: string
	kind: UserEntitlementWarningKind
	warnings: Array<UserEntitlementWarning>
	now: Date
}) {
	const next: Array<UserEntitlementWarning> = []
	for (const warning of input.warnings) {
		const claimed = await input.kv.get(
			warningInstanceKey({
				userId: input.userId,
				kind: input.kind,
				resource: warning.resource,
				now: input.now,
			}),
		)
		if (claimed) continue
		next.push(warning)
	}
	return next
}

async function claimWarningInstance(input: {
	kv: KVNamespace
	userId: string
	kind: UserEntitlementWarningKind
	warnings: Array<UserEntitlementWarning>
	now: Date
}) {
	const claimedAt = String(input.now.getTime())
	for (const warning of input.warnings) {
		await putWarningClaim({
			kv: input.kv,
			userId: input.userId,
			kind: input.kind,
			resource: warning.resource,
			now: input.now,
			claimedAt,
		})
		if (input.kind !== 'reached') continue
		// Same climb already passed 80%. Claiming approaching here keeps a
		// later drop into the 80–99% band from sending a second mail.
		await putWarningClaim({
			kv: input.kv,
			userId: input.userId,
			kind: 'approaching',
			resource: warning.resource,
			now: input.now,
			claimedAt,
		})
	}
}

async function refreshStillOverStockClaims(input: {
	kv: KVNamespace
	userId: string
	now: Date
	reached: Array<UserEntitlementWarning>
	approaching: Array<UserEntitlementWarning>
	newReached: Array<UserEntitlementWarning>
	newApproaching: Array<UserEntitlementWarning>
}) {
	const claimedAt = String(input.now.getTime())
	const newReachedResources = new Set(
		input.newReached.map((warning) => warning.resource),
	)
	const newApproachingResources = new Set(
		input.newApproaching.map((warning) => warning.resource),
	)
	for (const warning of input.reached) {
		if (isDailyEntitlementResource(warning.resource)) continue
		if (newReachedResources.has(warning.resource)) continue
		await putWarningClaim({
			kv: input.kv,
			userId: input.userId,
			kind: 'reached',
			resource: warning.resource,
			now: input.now,
			claimedAt,
		})
		// Keep the paired approaching claim alive so sitting at a cap does
		// not let the 80% claim expire and rematch on a later drop to 80–99%.
		if (newApproachingResources.has(warning.resource)) continue
		await putWarningClaim({
			kv: input.kv,
			userId: input.userId,
			kind: 'approaching',
			resource: warning.resource,
			now: input.now,
			claimedAt,
		})
	}
	for (const warning of input.approaching) {
		if (isDailyEntitlementResource(warning.resource)) continue
		if (newApproachingResources.has(warning.resource)) continue
		await putWarningClaim({
			kv: input.kv,
			userId: input.userId,
			kind: 'approaching',
			resource: warning.resource,
			now: input.now,
			claimedAt,
		})
	}
}

function warningInstanceKey(input: {
	userId: string
	kind: UserEntitlementWarningKind
	resource: UserWarningResource
	now: Date
}) {
	return userEntitlementWarningKvKey({
		userId: input.userId,
		kind: input.kind,
		resource: input.resource,
		day: isDailyEntitlementResource(input.resource)
			? utcDayKey(input.now)
			: undefined,
		month: isCustomerFacingComputeMeter(input.resource)
			? utcMonthKey(input.now)
			: undefined,
	})
}

async function putWarningClaim(input: {
	kv: KVNamespace
	userId: string
	kind: UserEntitlementWarningKind
	resource: UserWarningResource
	now: Date
	claimedAt: string
}) {
	const key = warningInstanceKey(input)
	const expirationTtl = isDailyEntitlementResource(input.resource)
		? userEntitlementWarningDailyClaimTtlSeconds
		: userEntitlementWarningStockClaimTtlSeconds
	try {
		await input.kv.put(key, input.claimedAt, { expirationTtl })
	} catch (error) {
		console.warn('user-entitlement-warning-claim-failed', {
			kind: input.kind,
			resource: input.resource,
			error,
		})
	}
}

async function deleteWarningClaims(input: {
	kv: KVNamespace
	userId: string
	kind: UserEntitlementWarningKind
	resource: UserWarningResource
	now: Date
}) {
	if (isCustomerFacingComputeMeter(input.resource)) {
		await input.kv.delete(warningInstanceKey(input))
		return
	}
	if (!isDailyEntitlementResource(input.resource)) {
		await input.kv.delete(
			userEntitlementWarningKvKey({
				userId: input.userId,
				kind: input.kind,
				resource: input.resource,
			}),
		)
		return
	}
	await Promise.all(
		recentUtcDayKeys(input.now).map((day) =>
			input.kv.delete(
				userEntitlementWarningKvKey({
					userId: input.userId,
					kind: input.kind,
					resource: input.resource,
					day,
				}),
			),
		),
	)
}

function recentUtcDayKeys(now: Date) {
	const keys: Array<string> = []
	for (let daysAgo = 0; daysAgo < dailyClaimLookbackDays; daysAgo += 1) {
		keys.push(
			utcDayKey(new Date(now.getTime() - daysAgo * 24 * 60 * 60 * 1000)),
		)
	}
	return keys
}

async function readComputeOverageWarnings(input: {
	db: D1Database
	stableUserId: string
	entitlement: UserEntitlement
	balanceMicroUsd: number | Promise<number>
	now: Date
}): Promise<Array<UserEntitlementWarning>> {
	const { plan, ladder, creditWallet } = input.entitlement
	if (creditWallet === 'none') return []
	const usage = await readMonthlyComputeUsage({
		db: input.db,
		stableUserId: input.stableUserId,
		month: utcMonthKey(input.now),
	})
	const { included: includeByResource } = computeMonthlyOverage({
		plan,
		ladder,
		creditWallet,
		usage,
	})
	const stopLimits =
		creditWallet === 'empty'
			? resolvePastIncludeStopLimits({ ...input.entitlement, now: input.now })
			: undefined
	const balanceMicroUsd = await input.balanceMicroUsd
	return customerFacingComputeOverageMeters.map((resource) => {
		const current = usage[resource]
		const limit = includeByResource[resource]
		const percentOfLimit = computeOverageIncludePercent(current, limit) ?? 0
		const stopAt = stopLimits?.[resource] ?? limit
		const unitLabel = computeOverageUnitLabels[resource]
		return {
			resource,
			label: computeOverageWarningResourceLabels[resource],
			current,
			limit,
			percentOfLimit,
			include:
				creditWallet === 'funded'
					? { creditWallet, resource, unitLabel, balanceMicroUsd }
					: {
							creditWallet,
							resource,
							unitLabel,
							adjustedStopLimit: stopAt !== limit ? stopAt : undefined,
						},
		}
	})
}

export async function listUsersForEntitlementWarningSweep(
	db: D1Database,
	now: Date,
) {
	const currentMonth = utcMonthKey(now)
	const sweepHour = Math.floor(now.getTime() / 3_600_000)
	const [active, packages, secrets, computeWorker, computeDorows, computeCpu] =
		await Promise.all([
			db
				.prepare(
					`SELECT ${candidateColumnsSql}
				 FROM (
					SELECT user_id, SUM(event_count) AS event_count
					FROM usage_rollups
					WHERE month = ?
						AND metric NOT IN (${observeOnlyMetricPlaceholders})
					GROUP BY user_id
					ORDER BY event_count DESC
					LIMIT ?
				 ) AS ranked
				 ${joinUsersOnOwnerKeyedIdSql} ranked.user_id
				 ${orgEntitlementJoinSql}
				 WHERE u.deleting_at IS NULL${andLiveDeletedAtSql('u')}
					AND u.email_verified_at IS NOT NULL
				 ORDER BY ranked.event_count DESC`,
				)
				.bind(
					currentMonth,
					...observeOnlyUsageEventTypes,
					userEntitlementWarningActiveSweepLimit,
				)
				.all<WarningCandidate>(),
			db
				.prepare(
					`SELECT ${candidateColumnsSql}
				 FROM (
					SELECT user_id, COUNT(*) AS stock_count
					FROM saved_packages
					WHERE deleted_at IS NULL
					GROUP BY user_id
					HAVING COUNT(*) >= ?
					ORDER BY stock_count DESC
					LIMIT ?
				 ) AS stock
				 ${joinUsersOnOwnerKeyedIdSql} stock.user_id
				 ${orgEntitlementJoinSql}
				 WHERE u.deleting_at IS NULL${andLiveDeletedAtSql('u')}
					AND u.email_verified_at IS NOT NULL`,
				)
				.bind(stockPackageThreshold, userEntitlementWarningStockSweepLimit)
				.all<WarningCandidate>(),
			db
				.prepare(
					`SELECT ${candidateColumnsSql}
				 FROM (
					SELECT sb.user_id, COUNT(*) AS stock_count
					FROM secret_entries se
					JOIN secret_buckets sb ON sb.id = se.bucket_id
					WHERE (sb.expires_at IS NULL OR sb.expires_at > ?)
						AND se.deleted_at IS NULL
						AND sb.deleted_at IS NULL
					GROUP BY sb.user_id
					HAVING COUNT(*) >= ?
					ORDER BY stock_count DESC
					LIMIT ?
				 ) AS stock
				 ${joinUsersOnOwnerKeyedIdSql} stock.user_id
				 ${orgEntitlementJoinSql}
				 WHERE u.deleting_at IS NULL${andLiveDeletedAtSql('u')}
					AND u.email_verified_at IS NOT NULL`,
				)
				.bind(
					now.toISOString(),
					stockSecretThreshold,
					userEntitlementWarningStockSweepLimit,
				)
				.all<WarningCandidate>(),
			db
				.prepare(
					`SELECT ${candidateColumnsSql}
				 FROM (
					SELECT user_id, event_count
					FROM usage_rollups
					WHERE month = ?
						AND metric = 'dynamic_worker_day'
					ORDER BY event_count DESC
					LIMIT ?
				 ) AS ranked
				 ${joinUsersOnOwnerKeyedIdSql} ranked.user_id
				 ${orgEntitlementJoinSql}
				 WHERE u.deleting_at IS NULL${andLiveDeletedAtSql('u')}
					AND u.email_verified_at IS NOT NULL
				 ORDER BY ranked.event_count DESC`,
				)
				.bind(currentMonth, userEntitlementWarningComputeSweepLimit)
				.all<WarningCandidate>(),
			db
				.prepare(
					`SELECT ${candidateColumnsSql}
				 FROM (
					SELECT user_id, event_count
					FROM usage_rollups
					WHERE month = ?
						AND metric = 'durable_object_rows_read'
					ORDER BY event_count DESC
					LIMIT ?
				 ) AS ranked
				 ${joinUsersOnOwnerKeyedIdSql} ranked.user_id
				 ${orgEntitlementJoinSql}
				 WHERE u.deleting_at IS NULL${andLiveDeletedAtSql('u')}
					AND u.email_verified_at IS NOT NULL
				 ORDER BY ranked.event_count DESC`,
				)
				.bind(currentMonth, userEntitlementWarningComputeSweepLimit)
				.all<WarningCandidate>(),
			// Both funded and empty wallets get monthly include warnings.
			// Exclude opt-outs and orgs without credit eligibility before ranking.
			// Rotate the first rank by a page per hour so a full page of teams
			// still above the threshold cannot hide the next team indefinitely.
			// Recheck the effective plan, wallet and overrides before sending.
			db
				.prepare(
					`SELECT ${candidateColumnsSql}
				 FROM usage_rollups r
				 INNER JOIN orgs o ON o.id = r.user_id
					AND o.deleting_at IS NULL${andLiveDeletedAtSql('o')}
				 LEFT JOIN users u ON u.personal_org_id = o.id
					OR (u.stable_user_id = o.id AND NULLIF(TRIM(u.personal_org_id), '') IS NULL)
				 WHERE r.month = ? AND r.metric = 'customer_code_cpu_ms'
					AND r.total_cpu_ms >= ?
					AND o.usage_warnings_enabled = 1
					AND (o.stripe_credits_eligible = 1 OR o.admin_credits_eligible = 1)
					AND (u.stable_user_id IS NULL OR (
						u.deleting_at IS NULL${andLiveDeletedAtSql('u')}
						AND u.email_verified_at IS NOT NULL
					))
				 ORDER BY (ROW_NUMBER() OVER (ORDER BY r.total_cpu_ms DESC, r.user_id) - 1 + ?) % COUNT(*) OVER ()
				 LIMIT ?`,
				)
				.bind(
					currentMonth,
					proCreditsPlanLimits.maxDynamicWorkerCpuMsPerMonth *
						userEntitlementApproachingThreshold,
					sweepHour * userEntitlementWarningComputeSweepLimit,
					userEntitlementWarningComputeSweepLimit,
				)
				.all<WarningCandidate>(),
		])

	const byOrgId = new Map<string, WarningCandidate>()
	for (const row of [
		...(computeWorker.results ?? []),
		...(computeDorows.results ?? []),
		...(active.results ?? []),
		...(packages.results ?? []),
		...(secrets.results ?? []),
	]) {
		if (byOrgId.has(row.org_id)) continue
		byOrgId.set(row.org_id, row)
		if (byOrgId.size >= userEntitlementWarningSweepLimit) break
	}
	// Never displace a regular warning with a CPU check. Extra candidates
	// need only monthly compute, without the full stock and usage scan.
	for (const row of computeCpu.results ?? []) {
		if (!byOrgId.has(row.org_id))
			byOrgId.set(row.org_id, { ...row, computeOnly: true })
	}
	return [...byOrgId.values()]
}
