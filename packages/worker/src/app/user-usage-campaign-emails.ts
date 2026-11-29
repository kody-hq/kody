import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import {
	buildAdvocateReferralEmail,
	buildConnectAgentEmail,
	buildCoolingHomeEmail,
	buildKeepPackageEmail,
	buildSecondAgentEmail,
} from '#app/email/messages.ts'
import { sendGatedTransactionalEmail } from '#worker/email/transactional-send-policy.ts'
import {
	normalizeReferralCode,
	referralSharePath,
} from '#universal/referral-program.ts'
import { resolveTransactionalEmailConfig } from '#app/email/sender-config.ts'
import { portabilityGuideHref } from '#universal/onboarding-process.ts'
import { orgBillingPath } from '#universal/org-pages.ts'
import {
	evaluateUsageCampaign,
	nextUsageCampaignRow,
	type UsageCampaignDecision,
} from '#worker/usage/campaign-evaluator.ts'
import {
	gatherUsageCampaignSnapshot,
	type UsageCampaignCandidate,
} from '#worker/usage/campaign-inputs.ts'
import {
	campaignRowToPersisted,
	claimUsageCampaignSend,
	readUsageCampaign,
	releaseUsageCampaignSend,
	upsertUsageCampaign,
} from '#worker/usage/campaign-ledger.ts'
import {
	campaignClientLabel,
	isPackagedSingleClientTrialCtaLive,
	usageCampaignSweepConcurrency,
	usageCampaignSweepLimit,
	type UsageCampaignMailTemplate,
} from '#worker/usage/campaign-states.ts'
import {
	isTipsEmailsOptedOut,
	mintTipsUnsubscribeUrl,
	tipsUnsubscribeHeaders,
	tipsUnsubscribeLabel,
} from '#worker/usage/tips-unsubscribe.ts'
import { getOrgById } from '#worker/orgs/repo.ts'

import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
export type UserUsageCampaignEmailResult =
	| { status: 'skipped'; reason: 'no_email_config' }
	| { status: 'no_sends'; evaluatedUsers: number }
	| {
			status: 'notified'
			evaluatedUsers: number
			emailedUsers: number
			emailsSent: number
	  }

export function buildUsageCampaignEmail(input: {
	appBaseUrl: string
	template: UsageCampaignMailTemplate
	clientLabel: string
	trialGiftLive: boolean
	orgSlug?: string
	shareUrl?: string
	unsubscribe?: { label: string; url: string }
}) {
	const onboardingUrl = new URL('/onboarding', input.appBaseUrl).toString()
	const portabilityUrl = new URL(
		portabilityGuideHref,
		input.appBaseUrl,
	).toString()
	const billingUrl =
		input.orgSlug && input.trialGiftLive
			? new URL(orgBillingPath(input.orgSlug), input.appBaseUrl).toString()
			: undefined
	switch (input.template) {
		case 'verified_no_mcp':
			return buildConnectAgentEmail({
				appBaseUrl: input.appBaseUrl,
				onboardingUrl,
				unsubscribe: input.unsubscribe,
			})
		case 'connected_no_package':
			return buildKeepPackageEmail({
				appBaseUrl: input.appBaseUrl,
				onboardingUrl,
				clientLabel: input.clientLabel,
				unsubscribe: input.unsubscribe,
			})
		case 'packaged_single_client':
			return buildSecondAgentEmail({
				appBaseUrl: input.appBaseUrl,
				portabilityUrl,
				trialUrl: billingUrl,
				unsubscribe: input.unsubscribe,
			})
		case 'cooling':
			return buildCoolingHomeEmail({
				appBaseUrl: input.appBaseUrl,
				onboardingUrl,
				unsubscribe: input.unsubscribe,
			})
		case 'advocate_referral_testimonial':
			if (input.shareUrl == null) {
				throw new Error('Advocate campaign mail requires a referral share URL.')
			}
			return buildAdvocateReferralEmail({
				appBaseUrl: input.appBaseUrl,
				shareUrl: input.shareUrl,
				unsubscribe: input.unsubscribe,
			})
		default: {
			const exhaustive: never = input.template
			throw new Error(`Unknown campaign template: ${String(exhaustive)}`)
		}
	}
}

function campaignReferralShareUrl(
	appBaseUrl: string,
	username: string | null | undefined,
) {
	const code = normalizeReferralCode(username)
	if (!code) return null
	return new URL(referralSharePath(code), appBaseUrl).toString()
}

export const sendUserUsageCampaignEmails = Effect.fn(
	'user-usage-campaign-emails.sendUserUsageCampaignEmails',
)(function* (input: {
	env: Env
	now?: Date
}): Effect.fn.Return<UserUsageCampaignEmailResult, unknown> {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const emailConfig = resolveTransactionalEmailConfig({ env: input.env })
	if (!emailConfig) {
		return { status: 'skipped', reason: 'no_email_config' }
	}

	const candidates = yield* listUsersForUsageCampaignSweep(
		input.env.APP_DB,
		usageCampaignSweepLimit,
	)
	if (candidates.length === 0) {
		return { status: 'no_sends', evaluatedUsers: 0 }
	}

	let emailedUsers = 0
	let emailsSent = 0
	yield* Effect.forEach(
		candidates,
		(user: UsageCampaignCandidate) =>
			Effect.gen(function* () {
				const sent = yield* evaluateAndMaybeSendOneUser({
					env: input.env,
					emailConfig,
					user,
					now,
				})
				if (!sent) return
				emailedUsers += 1
				emailsSent += 1
			}),
		{ concurrency: usageCampaignSweepConcurrency },
	)

	if (emailedUsers === 0) {
		return { status: 'no_sends', evaluatedUsers: candidates.length }
	}
	console.info('user-usage-campaign-emailed', {
		evaluatedUsers: candidates.length,
		emailedUsers,
		emailsSent,
	})
	return {
		status: 'notified',
		evaluatedUsers: candidates.length,
		emailedUsers,
		emailsSent,
	}
})

/**
 * Open the VerifiedNoMcp event series without claiming a send. Verify-email
 * uses this so the founder welcome can go out immediately while connect-agent
 * mail waits for the hourly sweep's first-send dwell.
 */
export const openVerifiedNoMcpCampaignEvent = Effect.fn(
	'user-usage-campaign-emails.openVerifiedNoMcpCampaignEvent',
)(function* (input: {
	env: Env
	userId: string
	now?: Date
}): Effect.fn.Return<boolean, unknown> {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	if (!input.env.APP_DB) return false
	return yield* Effect.gen(function* () {
		const existing = yield* legacy('campaign-ledger.readUsageCampaign', () =>
			readUsageCampaign(input.env.APP_DB, input.userId),
		)
		const persisted = campaignRowToPersisted(existing)
		if (persisted.state != null && persisted.state !== 'VerifiedNoMcp') {
			return false
		}
		if (persisted.origin === 'event' && persisted.sendCount > 0) {
			return false
		}
		yield* legacy('campaign-ledger.upsertUsageCampaign', () =>
			upsertUsageCampaign({
				db: input.env.APP_DB,
				userId: input.userId,
				state: 'VerifiedNoMcp',
				enteredAt: persisted.enteredAt ?? now.toISOString(),
				sendCount: persisted.sendCount,
				lastSentAt: persisted.lastSentAt,
				origin: 'event',
				coolingTerminal: persisted.coolingTerminal,
				everActivated: persisted.everActivated,
				now,
			}),
		)
		return true
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
				const error = Cause.squash(cause)
				console.warn('usage-campaign-verify-open-failed', error)
				return false
			}),
		),
	)
})

/**
 * Record VerifiedNoMcp send 1 as event-origin so later hourly nudges can send
 * at most one more mail, then stop.
 */
export const recordVerifiedNoMcpCampaignSend = Effect.fn(
	'user-usage-campaign-emails.recordVerifiedNoMcpCampaignSend',
)(function* (input: {
	env: Env
	userId: string
	now?: Date
}): Effect.fn.Return<boolean, unknown> {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	if (!input.env.APP_DB) return false
	return yield* Effect.gen(function* () {
		const existing = yield* legacy('campaign-ledger.readUsageCampaign', () =>
			readUsageCampaign(input.env.APP_DB, input.userId),
		)
		const persisted = campaignRowToPersisted(existing)
		if (persisted.state != null && persisted.state !== 'VerifiedNoMcp') {
			return false
		}
		const claimed = yield* legacy(
			'campaign-ledger.claimUsageCampaignSend',
			() =>
				claimUsageCampaignSend({
					db: input.env.APP_DB,
					userId: input.userId,
					state: 'VerifiedNoMcp',
					template: 'verified_no_mcp',
					sendIndex: 1,
					now,
				}),
		)
		if (!claimed) return false
		yield* legacy('campaign-ledger.upsertUsageCampaign', () =>
			upsertUsageCampaign({
				db: input.env.APP_DB,
				userId: input.userId,
				state: 'VerifiedNoMcp',
				enteredAt: persisted.enteredAt ?? now.toISOString(),
				sendCount: Math.max(persisted.sendCount, 1),
				lastSentAt: now.toISOString(),
				origin: 'event',
				coolingTerminal: persisted.coolingTerminal,
				everActivated: persisted.everActivated,
				now,
			}),
		)
		return true
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
				const error = Cause.squash(cause)
				console.warn('usage-campaign-verify-record-failed', error)
				return false
			}),
		),
	)
})

export const listUsersForUsageCampaignSweep = Effect.fn(
	'user-usage-campaign-emails.listUsersForUsageCampaignSweep',
)(function* (db: D1Database, limit: number) {
	const result = yield* d1(
		'user-usage-campaign-emails.listUsersForUsageCampaignSweep.all',
		() =>
			db
				.prepare(
					`SELECT u.stable_user_id, u.username, u.email, u.email_verified_at,
			        u.first_mcp_connected_at, u.first_saved_package_at,
			        u.first_execute_at, u.mcp_client_name, u.last_active_at,
			        o.second_agent_standard_gift_granted_at,
			        o.second_agent_standard_gift_expires_at,
			        o.referral_standard_credit_expires_at,
			        o.plan, o.stripe_plan, o.entitlement_ladder, o.stripe_credits_eligible,
			        o.admin_credits_eligible
			 FROM users u
			 INNER JOIN orgs o ON o.id = COALESCE(NULLIF(TRIM(u.personal_org_id), ''), u.stable_user_id)${andLiveDeletedAtSql('o')}
			 LEFT JOIN user_usage_campaigns c ON c.user_id = u.stable_user_id
			 WHERE u.email_verified_at IS NOT NULL
			   AND u.deleting_at IS NULL
			   AND u.suspended_at IS NULL
			   AND o.email_outbound_paused_at IS NULL${andLiveDeletedAtSql('u')}
			 ORDER BY COALESCE(c.last_evaluated_at, '') ASC, u.stable_user_id ASC
			 LIMIT ?`,
				)
				.bind(limit)
				.all<UsageCampaignCandidate>(),
	).pipe(Effect.mapError(outboundCause))
	return result.results ?? []
})

const evaluateAndMaybeSendOneUser = Effect.fn(
	'user-usage-campaign-emails.evaluateAndMaybeSendOneUser',
)(function* (input: {
	env: Env
	emailConfig: { appBaseUrl: string; fromEmail: string }
	user: UsageCampaignCandidate
	now: Date
}): Effect.fn.Return<boolean, unknown> {
	return yield* Effect.gen(function* () {
		const existing = yield* legacy('campaign-ledger.readUsageCampaign', () =>
			readUsageCampaign(input.env.APP_DB, input.user.stable_user_id),
		)
		const persisted = campaignRowToPersisted(existing)
		const snapshot = yield* legacy(
			'campaign-inputs.gatherUsageCampaignSnapshot',
			() =>
				gatherUsageCampaignSnapshot({
					env: input.env,
					user: input.user,
					now: input.now,
				}),
		)
		const decision = evaluateUsageCampaign(snapshot, persisted)
		if (decision.action !== 'send') {
			yield* persistDecision({
				db: input.env.APP_DB,
				userId: input.user.stable_user_id,
				decision,
				persisted,
				now: input.now,
				sent: false,
			})
			return false
		}
		if (
			yield* legacy('tips-unsubscribe.isTipsEmailsOptedOut', () =>
				isTipsEmailsOptedOut({
					db: input.env.APP_DB,
					userId: input.user.stable_user_id,
				}),
			)
		) {
			yield* persistDecision({
				db: input.env.APP_DB,
				userId: input.user.stable_user_id,
				decision,
				persisted,
				now: input.now,
				sent: false,
			})
			return false
		}
		return yield* sendClaimedCampaignEmail({
			env: input.env,
			emailConfig: input.emailConfig,
			user: input.user,
			decision,
			persisted,
			now: input.now,
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
				const error = Cause.squash(cause)
				console.warn('usage-campaign-user-failed', {
					userId: input.user.stable_user_id,
					error,
				})
				return false
			}),
		),
	)
})

const sendClaimedCampaignEmail = Effect.fn(
	'user-usage-campaign-emails.sendClaimedCampaignEmail',
)(function* (input: {
	env: Env
	emailConfig: { appBaseUrl: string; fromEmail: string }
	user: UsageCampaignCandidate
	decision: UsageCampaignDecision
	persisted: ReturnType<typeof campaignRowToPersisted>
	now: Date
}): Effect.fn.Return<boolean, unknown> {
	const template = input.decision.template
	const sendIndex = input.decision.sendIndex
	if (template == null || sendIndex == null) return false

	const claimed = yield* legacy('campaign-ledger.claimUsageCampaignSend', () =>
		claimUsageCampaignSend({
			db: input.env.APP_DB,
			userId: input.user.stable_user_id,
			state: input.decision.state,
			template,
			sendIndex,
			now: input.now,
		}),
	)
	if (!claimed) {
		// Ledger UNIQUE already holds this send (overlapping sweep or a
		// later re-entry after LimitAware). Persist evaluation so
		// last_evaluated_at moves and the sweep can rotate. sent:false
		// plus the upsert MAX/keep rules cannot clobber a concurrent
		// winner's send_count or last_sent_at.
		yield* persistDecision({
			db: input.env.APP_DB,
			userId: input.user.stable_user_id,
			decision: input.decision,
			persisted: input.persisted,
			now: input.now,
			sent: false,
		})
		return false
	}

	const unsubscribe = yield* mintCampaignUnsubscribe({
		env: input.env,
		appBaseUrl: input.emailConfig.appBaseUrl,
		userId: input.user.stable_user_id,
	})
	if (!unsubscribe) {
		yield* legacy('campaign-ledger.releaseUsageCampaignSend', () =>
			releaseUsageCampaignSend({
				db: input.env.APP_DB,
				userId: input.user.stable_user_id,
				state: input.decision.state,
				sendIndex,
			}),
		)
		return false
	}
	const shareUrl = campaignReferralShareUrl(
		input.emailConfig.appBaseUrl,
		input.user.username,
	)
	if (template === 'advocate_referral_testimonial' && shareUrl == null) {
		yield* legacy('campaign-ledger.releaseUsageCampaignSend', () =>
			releaseUsageCampaignSend({
				db: input.env.APP_DB,
				userId: input.user.stable_user_id,
				state: input.decision.state,
				sendIndex,
			}),
		)
		return false
	}
	const org = yield* legacy('repo.getOrgById', () =>
		getOrgById(input.env.APP_DB, input.user.stable_user_id),
	)
	const email = buildUsageCampaignEmail({
		appBaseUrl: input.emailConfig.appBaseUrl,
		orgSlug: org?.slug,
		template,
		clientLabel: campaignClientLabel(input.user.mcp_client_name),
		trialGiftLive: isPackagedSingleClientTrialCtaLive({
			grantedAt: input.user.second_agent_standard_gift_granted_at,
			expiresAt: input.user.second_agent_standard_gift_expires_at,
			now: input.now,
		}),
		shareUrl: shareUrl ?? undefined,
		unsubscribe: unsubscribe?.unsubscribe,
	})
	const campaignKind =
		template === 'verified_no_mcp'
			? 'connect_agent'
			: template === 'connected_no_package'
				? 'keep_package'
				: template === 'packaged_single_client'
					? 'second_agent'
					: template === 'cooling'
						? 'cooling_home'
						: 'advocate_referral'
	let sendResult!: Awaited<ReturnType<typeof sendGatedTransactionalEmail>>
	{
		const outcome4 = yield* Effect.gen(function* () {
			sendResult = yield* legacy(
				'transactional-send-policy.sendGatedTransactionalEmail',
				() =>
					sendGatedTransactionalEmail({
						db: input.env.APP_DB,
						config: {
							accountId: input.env.CLOUDFLARE_ACCOUNT_ID,
							apiBaseUrl: input.env.CLOUDFLARE_API_BASE_URL,
							apiToken: input.env.CLOUDFLARE_API_TOKEN,
						},
						category: 'holdable',
						kind: campaignKind,
						message: {
							to: input.user.email,
							from: input.emailConfig.fromEmail,
							subject: email.subject,
							html: email.html,
							text: email.text,
							headers: unsubscribe?.headers,
						},
					}),
			)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
					const error = Cause.squash(cause)
					console.warn('usage-campaign-send-failed', {
						state: input.decision.state,
						error,
					})
					yield* legacy('campaign-ledger.releaseUsageCampaignSend', () =>
						releaseUsageCampaignSend({
							db: input.env.APP_DB,
							userId: input.user.stable_user_id,
							state: input.decision.state,
							sendIndex,
						}),
					)
					return ['return', false] as const
				}),
			),
		)
		if (outcome4) return outcome4[1]
	}
	if (!sendResult.ok) {
		console.warn('usage-campaign-send-skipped', {
			state: input.decision.state,
			reason: sendResult.error ?? 'unconfigured',
		})
		yield* legacy('campaign-ledger.releaseUsageCampaignSend', () =>
			releaseUsageCampaignSend({
				db: input.env.APP_DB,
				userId: input.user.stable_user_id,
				state: input.decision.state,
				sendIndex,
			}),
		)
		return false
	}

	yield* persistDecision({
		db: input.env.APP_DB,
		userId: input.user.stable_user_id,
		decision: input.decision,
		persisted: input.persisted,
		now: input.now,
		sent: true,
	})
	return true
})

const persistDecision = Effect.fn('user-usage-campaign-emails.persistDecision')(
	function* (input: {
		db: D1Database
		userId: string
		decision: UsageCampaignDecision
		persisted: ReturnType<typeof campaignRowToPersisted>
		now: Date
		sent: boolean
	}) {
		const row = nextUsageCampaignRow({
			decision: input.decision,
			persisted: input.persisted,
			now: input.now,
			sent: input.sent,
		})
		yield* legacy('campaign-ledger.upsertUsageCampaign', () =>
			upsertUsageCampaign({
				db: input.db,
				userId: input.userId,
				state: row.state,
				enteredAt: row.enteredAt,
				sendCount: row.sendCount,
				lastSentAt: row.lastSentAt,
				origin: row.origin,
				coolingTerminal: row.coolingTerminal,
				everActivated: row.everActivated,
				firstActivatedAt: row.firstActivatedAt,
				advocateSentAt: row.advocateSentAt,
				now: input.now,
			}),
		)
	},
)

const mintCampaignUnsubscribe = Effect.fn(
	'user-usage-campaign-emails.mintCampaignUnsubscribe',
)(function* (input: { env: Env; appBaseUrl: string; userId: string }) {
	return yield* Effect.gen(function* () {
		const url = yield* legacy('tips-unsubscribe.mintTipsUnsubscribeUrl', () =>
			mintTipsUnsubscribeUrl({
				env: input.env,
				appBaseUrl: input.appBaseUrl,
				userId: input.userId,
			}),
		)
		return {
			unsubscribe: { label: tipsUnsubscribeLabel, url },
			headers: tipsUnsubscribeHeaders(url),
		}
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
				const error = Cause.squash(cause)
				console.warn('usage-campaign-unsubscribe-mint-failed', error)
				return null
			}),
		),
	)
})
