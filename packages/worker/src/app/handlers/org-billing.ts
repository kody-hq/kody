import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { operationResult } from '../operation-result.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import {
	BillingPlanUnavailableError,
	loadAccountBillingData,
	type BillingPageOrg,
	referralPaidInvoiceLister,
} from '#app/account-billing-data.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import { userHasMcpOAuthGrants } from '#app/onboarding-data.ts'
import { loadRequestOrgResolution } from '#app/org-request-binding.ts'
import {
	authorize,
	AuthorizationError,
} from '#worker/authorization/authorize.ts'
import { orgBillingPath } from '#universal/org-pages.ts'
import {
	createBillingPortalSession,
	createCheckoutSession,
	listSubscriptions,
	BillingNotConfiguredError,
	StripeApiError,
} from '#worker/billing/stripe-client.ts'
import {
	createBillingLinkReference,
	getBillingPortalConfigurationId,
	getPriceIdForPlan,
	isBillingConfigured,
	parseBillingInterval,
	selectKodyPlanRetainingSubscriptions,
	subscriptionHasPrice,
} from '#worker/billing/billing-config.ts'
import {
	checkoutLinkReasons,
	orgBillingPageUrl,
} from '#worker/billing/checkout-link.ts'
import {
	attachPromoReservationSession,
	existingSubscriptionPromoRejection,
	parsePromoCodeInput,
	promoClaimMetadata,
	promoClaimedRejection,
	promoRejectedByStripe,
	releasePromoReservation,
	reservePromoClaim,
	resolveCheckoutPromotionCode,
} from '#worker/billing/checkout-promo.ts'
import {
	BillingLinkError,
	linkStripeCustomerFromCheckoutSessionAttribution,
} from '#worker/billing/subscription-sync.ts'
import { resolveBlackFridayCheckoutPromo } from '../../../start/campaigns/black-friday-2026/server.ts'
import { enqueuePlatformFeedbackDispatch } from '#worker/platform-feedback/dispatch-queue-producer.ts'
import { isPlatformFeedbackDomainError } from '#worker/platform-feedback/errors.ts'
import { submitPlatformFeedback } from '#worker/platform-feedback/service.ts'
import { recordCheckoutFunnelEvent } from '#worker/identity/onboarding-funnel.ts'
import { buildOrgBillingMetadata } from '#worker/billing/org-stripe-metadata.ts'
import { advancePlanTransferForCheckoutSession } from '#worker/billing/plan-transfer.ts'
import {
	countLiveSeats,
	readOrgStripeCustomerId,
} from '#worker/orgs/billing.ts'
import { getOrgById, loadOrgBindingForSlug } from '#worker/orgs/repo.ts'
import {
	attributeReferralBeforeFirstPayment,
	type LateReferralAttributionOutcome,
} from '#worker/entitlements/referral-program.ts'

type OrgBillingAccess =
	| { ok: true; org: BillingPageOrg }
	| { ok: false; status: 403 | 404; error: string }

/**
 * The organization a `/@slug/-/billing...` request acts on, when the person may
 * use `permission` there. The request context binds that organization
 * (org-request-binding.ts), so `authorize` is the same check MCP billing
 * capabilities run. A slug the person cannot reach is a 404, never a silent
 * fall back to their signup organization.
 */
export const resolveOrgBillingAccess = Effect.fn(
	'org-billing.resolveOrgBillingAccess',
)(function* (input: {
	orgSlug?: string
	request: Request
	env: Env
	user: AuthenticatedAppUser
	permission: Extract<OrgPermission, 'billing:read' | 'billing:write'>
}): Effect.fn.Return<OrgBillingAccess, unknown> {
	const resolution = input.orgSlug
		? ((yield* legacy(
				'org-billing.resolveOrgBillingAccess.loadOrgBindingForSlug',
				() =>
					loadOrgBindingForSlug(
						input.env.APP_DB,
						input.user.mcpUser.userId,
						input.orgSlug!,
					),
			)) ?? 'denied')
		: yield* legacy(
				'org-billing.resolveOrgBillingAccess.loadRequestOrgResolution',
				() =>
					loadRequestOrgResolution(
						input.request,
						input.env,
						input.user.mcpUser.userId,
					),
			)
	if (
		typeof resolution !== 'string' &&
		resolution.org.id !== input.user.request.org.id
	)
		return {
			ok: false as const,
			status: 404 as const,
			error: 'Organization unavailable.' as const,
		}
	if (typeof resolution === 'string') {
		return {
			ok: false as const,
			status: 404 as const,
			error: 'Organization unavailable.' as const,
		}
	}
	const slug = resolution.org.slug ?? input.user.username
	const outcome1 = yield* Effect.gen(function* () {
		yield* legacy('org-billing.resolveOrgBillingAccess.authorize', () =>
			authorize(
				{ env: input.env, request: input.user.request },
				input.permission,
			),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				if (!(error instanceof AuthorizationError))
					return yield* Effect.fail(error)
				return {
					value: {
						ok: false as const,
						status: 403 as const,
						error: `Only owners and billing admins can manage billing for @${slug}.`,
					},
				}
			}),
		),
	)
	if (outcome1) return outcome1.value
	const record = yield* legacy(
		'org-billing.resolveOrgBillingAccess.getOrgById',
		() => getOrgById(input.env.APP_DB, resolution.org.id),
	)
	if (!record) {
		return {
			ok: false as const,
			status: 404 as const,
			error: 'Organization unavailable.' as const,
		}
	}
	return {
		ok: true as const,
		org: {
			id: resolution.org.id,
			slug: record.slug,
			displayName: record.display_name,
			personal:
				resolution.org.id === personalOrgIdForPerson(input.user.mcpUser),
		},
	}
})

function orgBillingUrl(request: Request, slug: string, step = '') {
	return new URL(
		step ? `${orgBillingPath(slug)}/${step}` : orgBillingPath(slug),
		request.url,
	)
}

function billingErrorRedirect(
	request: Request,
	slug: string,
	errorCode: string,
) {
	const url = orgBillingUrl(request, slug)
	url.searchParams.set('error', errorCode)
	return Response.redirect(url.toString(), 302)
}

/**
 * Page data for someone who already passed `billing:read`. That permission
 * implies `billing:write`: the billing role preset includes both, and
 * billing permissions cannot be granted. The page has no read-only state.
 */
export const loadOrgBillingPageData = Effect.fn(
	'org-billing.loadOrgBillingPageData',
)(function* (input: {
	errorCode: string | null
	noticeCode: string | null
	env: Env
	user: AuthenticatedAppUser
	org: BillingPageOrg
}) {
	return yield* Effect.gen(function* () {
		return yield* Effect.gen(function* () {
			const argument1 = yield* legacy(
				'org-billing.loadOrgBillingPageData.countLiveSeats',
				() => countLiveSeats(input.env.APP_DB, input.org.id),
			)
			return yield* legacy(
				'org-billing.loadOrgBillingPageData.loadAccountBillingData',
				() =>
					loadAccountBillingData({
						env: input.env,
						userId: input.user.userId,
						org: input.org,
						seats: Math.max(1, argument1),
						errorCode: input.errorCode,
						noticeCode: input.noticeCode,
					}),
			)
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				if (error instanceof BillingPlanUnavailableError) return null
				return yield* Effect.fail(error)
			}),
		),
	)
})

export const openWebsiteBillingPortal = Effect.fn(
	'org-billing.openWebsiteBillingPortal',
)(function* (input: {
	env: Env
	request: Request
	user: AuthenticatedAppUser
	orgSlug: string
}) {
	const { env, request, user, orgSlug } = input
	const access = yield* resolveOrgBillingAccess({
		env,
		request,
		user,
		orgSlug,
		permission: 'billing:write',
	})
	if (!access.ok)
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	const { org } = access
	const errorUrl = (code: string) => {
		const url = orgBillingUrl(request, org.slug)
		url.searchParams.set('error', code)
		return operationResult({ ok: true, url: url.toString() })
	}
	if (!isBillingConfigured(env)) return errorUrl('billing_not_configured')
	const customerId = yield* legacy(
		'org-billing.openWebsiteBillingPortal.readOrgStripeCustomerId',
		() => readOrgStripeCustomerId(env.APP_DB, org.id),
	)
	if (!customerId) return errorUrl('no_customer')
	return yield* Effect.gen(function* () {
		const portal = yield* legacy(
			'org-billing.openWebsiteBillingPortal.createBillingPortalSession',
			() =>
				createBillingPortalSession(env, {
					customerId,
					returnUrl: orgBillingUrl(request, org.slug).toString(),
					configuration: getBillingPortalConfigurationId(env),
				}),
		)
		return operationResult({ ok: true as const, url: portal.url })
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				if (error instanceof BillingNotConfiguredError)
					return errorUrl('billing_not_configured')
				console.error('billing_portal_failed', {
					stableUserId: user.mcpUser.userId,
					error: error instanceof Error ? error.message : String(error),
				})
				return errorUrl('portal_failed')
			}),
		),
	)
})

export const completeOrgBillingCheckout = Effect.fn(
	'org-billing.completeOrgBillingCheckout',
)(function* ({
	request,
	env,
	user,
	orgSlug,
	sessionId,
}: {
	request: Request
	env: Env
	user: AuthenticatedAppUser
	orgSlug: string
	sessionId: string | null
}) {
	const access = yield* resolveOrgBillingAccess({
		request,
		env,
		user,
		permission: 'billing:write',
		orgSlug,
	})
	if (!access.ok) return access
	const { org } = access

	if (!isBillingConfigured(env)) {
		return billingErrorRedirect(request, org.slug, 'billing_not_configured')
	}

	sessionId = sessionId?.trim() ?? ''
	if (!sessionId) {
		return billingErrorRedirect(request, org.slug, 'missing_session')
	}

	const requestIp = getRequestIp(request) ?? undefined
	return yield* Effect.gen(function* () {
		// Link the Stripe customer onto the request-bound org. The member
		// is the authorizing actor only (audit email below).
		yield* legacy(
			'org-billing.completeOrgBillingCheckout.linkStripeCustomerFromCheckoutSessionAttribution',
			() =>
				linkStripeCustomerFromCheckoutSessionAttribution({
					env,
					sessionId,
					orgId: org.id,
				}),
		)
		yield* Effect.forkDetach(
			legacy('org-billing.completeOrgBillingCheckout.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'account',
					action: 'billing_checkout_linked',
					result: 'success',
					email: user.email,
					ip: requestIp,
					path: `${orgBillingPath(orgSlug)}/success`,
				}),
			),
			{ startImmediately: true },
		)
		const planTransfer = yield* legacy(
			'org-billing.completeOrgBillingCheckout.advancePlanTransferForCheckoutSession',
			() =>
				advancePlanTransferForCheckoutSession({
					env,
					sessionId,
				}),
		)
		if (planTransfer && planTransfer.target_org_id === org.id) {
			return {
				ok: true as const,
				needsOnboarding: false,
				planTransfer: { id: planTransfer.id, status: planTransfer.status },
			}
		}
		const hasMcpClient = yield* legacy(
			'org-billing.completeOrgBillingCheckout.userHasMcpOAuthGrants',
			() => userHasMcpOAuthGrants(env, personalOrgIdForPerson(user.mcpUser)),
		)
		const needsOnboarding = !user.emailVerified || !hasMcpClient
		return { ok: true as const, needsOnboarding }
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				const code =
					error instanceof BillingLinkError ? error.code : 'link_failed'
				yield* Effect.forkDetach(
					legacy('org-billing.completeOrgBillingCheckout.logAuditEvent', () =>
						logAuditEvent({
							db: auditDatabaseFromEnv(env),
							category: 'account',
							action: 'billing_checkout_linked',
							result: 'failure',
							email: user.email,
							ip: requestIp,
							path: `${orgBillingPath(orgSlug)}/success`,
							reason: code,
						}),
					),
					{ startImmediately: true },
				)
				return billingErrorRedirect(request, org.slug, code)
			}),
		),
	)
})

const lateReferralRejections: Record<
	Extract<LateReferralAttributionOutcome, { outcome: 'rejected' }>['reason'],
	{ status: number; error: string }
> = {
	invalid_code: {
		status: 400,
		error:
			'Enter a Kody username, organization handle, or referral link, like @alice or kody.codes/?ref=alice.',
	},
	unknown_referrer: {
		status: 404,
		error:
			'No Kody account or organization uses that handle. Check the spelling or their link.',
	},
	self: {
		status: 400,
		error: 'You can’t refer yourself or an organization you belong to.',
	},
	already_attributed: {
		status: 409,
		error: 'A referrer is already recorded for your account.',
	},
	already_paid: {
		status: 409,
		error:
			'A referrer can only be added before your first paid invoice. Referral rewards are not applied retroactively.',
	},
	window_closed: {
		status: 409,
		error:
			'A referrer can only be added within 72 hours of signing up for Kody.',
	},
}

/** Billing-page "Referred by": personal billing only, within 72 hours of signup and before first payment. */
export const attachWebsiteReferral = Effect.fn(
	'org-billing.attachWebsiteReferral',
)(function* (input: {
	env: Env
	request: Request
	user: AuthenticatedAppUser
	orgSlug?: string
	body: unknown
}) {
	const access = yield* resolveOrgBillingAccess({
		request: input.request,
		env: input.env,
		user: input.user,
		permission: 'billing:write',
		orgSlug: input.orgSlug,
	})
	if (!access.ok) {
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	}
	if (!access.org.personal) {
		return operationResult(
			{
				ok: false as const,
				error: 'Add a referrer from your personal billing page.' as const,
			},
			400,
		)
	}
	const body = input.body as { referrer?: unknown } | null
	const result = yield* legacy(
		'org-billing.attachWebsiteReferral.attributeReferralBeforeFirstPayment',
		() =>
			attributeReferralBeforeFirstPayment({
				db: input.env.APP_DB,
				refereeStableUserId: input.user.mcpUser.userId,
				referrerInput: body?.referrer,
				listPaidInvoices: referralPaidInvoiceLister(input.env),
			}),
	)
	if (result.outcome === 'rejected') {
		const rejection = lateReferralRejections[result.reason]
		return operationResult(
			{ ok: false as const, error: rejection.error },
			rejection.status,
		)
	}
	return operationResult({
		ok: true as const,
		referrerHandle: result.referrerHandle,
	})
})

export const startWebsiteCheckout = Effect.fn(
	'org-billing.startWebsiteCheckout',
)(function* (input: {
	env: Env
	request: Request
	user: AuthenticatedAppUser
	orgSlug?: string
	body: unknown
	/**
	 * Refuse an organization that already has a Kody subscription instead of
	 * sending it to the Stripe portal to change plans.
	 */
	newSubscriptionOnly?: boolean
}) {
	const { env, request, user } = input
	const access = yield* resolveOrgBillingAccess({
		request,
		env,
		user,
		permission: 'billing:write',
		orgSlug: input.orgSlug,
	})
	if (!access.ok) {
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	}

	const body = input.body as {
		plan?: unknown
		interval?: unknown
		promoCode?: unknown
	} | null
	const plan = body?.plan === 'pro' ? body.plan : null
	if (!plan) {
		return operationResult(
			{ ok: false as const, error: 'Choose Pro.' as const },
			400,
		)
	}
	const interval = parseBillingInterval(body?.interval)
	if (!interval) {
		return operationResult(
			{
				ok: false as const,
				error: 'Choose monthly or annual billing.' as const,
			},
			400,
		)
	}
	const promo = parsePromoCodeInput(body?.promoCode)
	if (!promo.ok) {
		return operationResult({ ok: false as const, error: promo.error }, 400)
	}
	const priceId = getPriceIdForPlan(env, plan, interval)
	if (!isBillingConfigured(env) || !priceId) {
		return operationResult(
			{
				ok: false as const,
				error: 'Pro checkout is not configured on this deployment.' as const,
			},
			409,
		)
	}

	const { org } = access
	const customerId =
		(yield* legacy(
			'org-billing.startWebsiteCheckout.readOrgStripeCustomerId',
			() => readOrgStripeCustomerId(env.APP_DB, org.id),
		)) || undefined
	const seatQuantity = Math.max(
		1,
		yield* legacy('org-billing.startWebsiteCheckout.countLiveSeats', () =>
			countLiveSeats(env.APP_DB, org.id),
		),
	)
	const billingUrl = orgBillingUrl(request, org.slug).toString()
	const requestIp = getRequestIp(request) ?? undefined
	const requestPath = new URL(request.url).pathname

	return yield* Effect.gen(function* () {
		if (customerId) {
			// An existing subscriber must change plans on their current
			// subscription. A second Checkout Session would create a second
			// subscription that bills alongside the first (the plan resolver
			// grants the higher tier across all of them), so route switches
			// to Pro through the portal's prorated confirm flow, pinned to
			// the Pro price so a retired price is never offered.
			// Only Kody subscriptions. Never portal-update a shared-account
			// product (for example GratiText Premium) onto a Kody price.
			const planRetaining = selectKodyPlanRetainingSubscriptions(
				env,
				yield* legacy(
					'org-billing.startWebsiteCheckout.listSubscriptions',
					() => listSubscriptions(env, customerId),
				),
			)
			if (planRetaining.length > 0 && input.newSubscriptionOnly) {
				return operationResult(
					{
						ok: false as const,
						error: checkoutLinkReasons.alreadySubscribed(
							org.slug,
							orgBillingPageUrl(org.slug, input.request.url),
						),
					},
					409,
				)
			}
			if (planRetaining.length > 0 && promo.code) {
				return operationResult(
					{ ok: false as const, error: existingSubscriptionPromoRejection },
					409,
				)
			}
			if (planRetaining.length === 1) {
				const subscription = planRetaining[0]!
				if (subscriptionHasPrice(subscription, priceId)) {
					return operationResult(
						{
							ok: false as const,
							error: 'You are already on that plan.' as const,
						},
						409,
					)
				}
				const subscriptionItemId = subscription.items.data.find(
					(item) => item.id,
				)?.id
				if (!subscriptionItemId) {
					const portal = yield* legacy(
						'org-billing.startWebsiteCheckout.createBillingPortalSession',
						() =>
							createBillingPortalSession(env, {
								customerId,
								returnUrl: billingUrl,
								configuration: getBillingPortalConfigurationId(env),
							}),
					)
					return operationResult({
						ok: true as const,
						url: portal.url,
						mode: 'portal',
					})
				}
				const updatedUrl = new URL(billingUrl)
				updatedUrl.searchParams.set('billing', 'updated')
				const portal = yield* legacy(
					'org-billing.startWebsiteCheckout.createBillingPortalSession',
					() =>
						createBillingPortalSession(env, {
							customerId,
							returnUrl: billingUrl,
							configuration: getBillingPortalConfigurationId(env),
							flowData: {
								type: 'subscription_update_confirm',
								subscriptionId: subscription.id,
								subscriptionItemId,
								priceId,
								afterCompletionRedirectUrl: updatedUrl.toString(),
								quantity: seatQuantity,
							},
						}),
				)
				yield* Effect.forkDetach(
					legacy('org-billing.startWebsiteCheckout.logAuditEvent', () =>
						logAuditEvent({
							db: auditDatabaseFromEnv(env),
							category: 'account',
							action: 'billing_plan_change_started',
							result: 'success',
							email: user.email,
							ip: requestIp,
							path: requestPath,
						}),
					),
					{ startImmediately: true },
				)
				return operationResult({
					ok: true as const,
					url: portal.url,
					mode: 'portal_update',
				})
			}
			if (planRetaining.length > 1) {
				// Legacy double subscriptions: the portal update flow targets
				// one subscription, so let the customer sort out which to keep.
				// Permanent: stored data or clients from before this change still exist.
				const portal = yield* legacy(
					'org-billing.startWebsiteCheckout.createBillingPortalSession',
					() =>
						createBillingPortalSession(env, {
							customerId,
							returnUrl: billingUrl,
							configuration: getBillingPortalConfigurationId(env),
						}),
				)
				return operationResult({
					ok: true as const,
					url: portal.url,
					mode: 'portal',
				})
			}
		}

		let promoClaim: { promotionCodeId: string; claimKey: string } | undefined
		// A code the person did not type must never fail their checkout.
		// Remove when: the Black Friday 2026 campaign folder is deleted (any
		// time after 2026-12-04); see its README.
		let promoIsOptional = false
		if (promo.code) {
			const resolved = yield* Effect.gen(function* () {
				const argument1 = new Date(yield* Clock.currentTimeMillis)
				return yield* legacy(
					'org-billing.startWebsiteCheckout.resolveCheckoutPromotionCode',
					() =>
						resolveCheckoutPromotionCode(env, {
							code: promo.code!,
							interval,
							now: argument1,
						}),
				)
			})
			if (!resolved.ok) {
				return operationResult(
					{ ok: false as const, error: resolved.error },
					400,
				)
			}
			promoClaim = { promotionCodeId: resolved.id, claimKey: resolved.claimKey }
		} else {
			promoClaim =
				(yield* Effect.gen(function* () {
					const argument1 = new Date(yield* Clock.currentTimeMillis)
					return yield* legacy(
						'org-billing.startWebsiteCheckout.resolveBlackFridayCheckoutPromo',
						() =>
							resolveBlackFridayCheckoutPromo({
								env,
								userId: user.mcpUser.userId,
								orgId: org.id,
								interval,
								now: argument1,
							}),
					)
				})) ?? undefined
			promoIsOptional = promoClaim !== undefined
		}
		if (promoClaim) {
			const claim = promoClaim
			const reserved = yield* Effect.gen(function* () {
				const argument1 = new Date(yield* Clock.currentTimeMillis)
				return yield* legacy(
					'org-billing.startWebsiteCheckout.reservePromoClaim',
					() =>
						reservePromoClaim({
							db: env.APP_DB,
							userId: user.mcpUser.userId,
							...claim,
							orgId: org.id,
							now: argument1,
						}),
				)
			})
			if (!reserved && !promoIsOptional) {
				return operationResult(
					{
						ok: false as const,
						error: promoClaimedRejection(promoClaim.claimKey),
					},
					409,
				)
			}
			if (!reserved) promoClaim = undefined
		}

		// Org is the billing subject; the signed-in member only authorizes.
		const clientReferenceId = yield* legacy(
			'org-billing.startWebsiteCheckout.createBillingLinkReference',
			() => createBillingLinkReference(env, org.id),
		)
		const successUrl = `${orgBillingUrl(request, org.slug, 'success').toString()}?session_id={CHECKOUT_SESSION_ID}`
		const createSession = (claim: typeof promoClaim) =>
			createCheckoutSession(env, {
				priceId,
				clientReferenceId,
				successUrl,
				cancelUrl: billingUrl,
				quantity: seatQuantity,
				...(customerId ? { customerId } : { customerEmail: user.email }),
				...(claim ? { promotionCodeId: claim.promotionCodeId } : {}),
				// Org identity on Stripe objects (ADR 0065). HMAC client_reference_id
				// is also org-backed and verified on link.
				metadata: {
					...buildOrgBillingMetadata(org.id),
					kody_plan: plan,
					...(claim
						? promoClaimMetadata({
								userId: user.mcpUser.userId,
								...claim,
							})
						: {}),
				},
			})
		let session!: { id: string; url: string }
		const outcome6 = yield* Effect.gen(function* () {
			session = yield* legacy(
				'org-billing.startWebsiteCheckout.createSession',
				() => createSession(promoClaim),
			)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					if (promoClaim) {
						yield* legacy(
							'org-billing.startWebsiteCheckout.releasePromoReservation',
							() =>
								releasePromoReservation({
									db: env.APP_DB,
									userId: user.mcpUser.userId,
									claimKey: promoClaim!.claimKey,
								}),
						)
					}
					// The code passed Kody's checks, so a 400 here is Stripe's own
					// coupon rule (product restriction, first-time-only).
					if (
						promoClaim &&
						error instanceof StripeApiError &&
						error.status === 400
					) {
						console.error('billing_checkout_promo_rejected', {
							orgId: org.id,
							code: error.code,
						})
						if (!promoIsOptional) {
							return {
								value: operationResult(
									{ ok: false as const, error: promoRejectedByStripe },
									400,
								),
							}
						}
						promoClaim = undefined
						session = yield* legacy(
							'org-billing.startWebsiteCheckout.createSession',
							() => createSession(undefined),
						)
					} else {
						return yield* Effect.fail(error)
					}
				}),
			),
		)
		if (outcome6) return outcome6.value
		if (promoClaim) {
			yield* legacy(
				'org-billing.startWebsiteCheckout.attachPromoReservationSession',
				() =>
					attachPromoReservationSession({
						db: env.APP_DB,
						userId: user.mcpUser.userId,
						claimKey: promoClaim!.claimKey,
						checkoutSessionId: session.id,
					}),
			)
		}
		recordCheckoutFunnelEvent(env, {
			stage: 'checkout_started',
			userId: org.id,
			plan,
		})
		yield* Effect.forkDetach(
			legacy('org-billing.startWebsiteCheckout.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'account',
					action: 'billing_checkout_started',
					result: 'success',
					email: user.email,
					ip: requestIp,
					path: requestPath,
				}),
			),
			{ startImmediately: true },
		)
		return operationResult({
			ok: true as const,
			url: session.url,
			mode: 'checkout',
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				if (error instanceof StripeApiError) {
					console.error('billing_checkout_failed', {
						stableUserId: user.mcpUser.userId,
						error: error.message,
					})
					return operationResult(
						{
							ok: false as const,
							error: 'Unable to start checkout. Try again shortly.' as const,
						},
						502,
					)
				}
				return yield* Effect.fail(error)
			}),
		),
	)
})

export const submitWebsiteCancellationFeedback = Effect.fn(
	'org-billing.submitWebsiteCancellationFeedback',
)(function* (input: {
	env: Env
	request: Request
	user: AuthenticatedAppUser
	orgSlug?: string
	body: unknown
}) {
	const { env, request, user } = input
	const body = input.body as {
		details?: unknown
	} | null
	const details = typeof body?.details === 'string' ? body.details.trim() : ''
	if (!details) {
		return operationResult(
			{
				ok: false as const,
				error: 'Share a sentence or two before sending.' as const,
			},
			400,
		)
	}
	if (details.length > 8000) {
		return operationResult(
			{
				ok: false as const,
				error: 'Feedback is limited to 8000 characters.' as const,
			},
			400,
		)
	}

	const submitterUsername = user.username.trim()
	if (!submitterUsername) {
		return operationResult(
			{
				ok: false as const,
				error: 'Unable to submit feedback for this account.' as const,
			},
			409,
		)
	}

	return yield* Effect.gen(function* () {
		const feedback = yield* legacy(
			'org-billing.submitWebsiteCancellationFeedback.submitPlatformFeedback',
			() =>
				submitPlatformFeedback({
					db: env.APP_DB,
					submitterUserId: user.mcpUser.userId,
					submitterUsername,
					submitterEmail: user.email,
					category: 'cancellation',
					summary: 'Subscription cancellation feedback',
					details,
				}),
		)
		yield* Effect.gen(function* () {
			yield* legacy(
				'org-billing.submitWebsiteCancellationFeedback.enqueuePlatformFeedbackDispatch',
				() =>
					enqueuePlatformFeedbackDispatch({
						queue: env.PLATFORM_FEEDBACK_DISPATCH_QUEUE,
						feedbackId: feedback.id,
					}),
			)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					console.error('platform-feedback-dispatch-enqueue-failed', error)
				}),
			),
		)
		yield* Effect.forkDetach(
			legacy(
				'org-billing.submitWebsiteCancellationFeedback.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'account',
						action: 'billing_cancellation_feedback',
						result: 'success',
						email: user.email,
						ip: getRequestIp(request) ?? undefined,
						path: new URL(request.url).pathname,
					}),
			),
			{ startImmediately: true },
		)
		return operationResult({ ok: true as const })
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				if (isPlatformFeedbackDomainError(error)) {
					return operationResult(
						{ ok: false as const, error: error.message },
						429,
					)
				}
				return yield* Effect.fail(error)
			}),
		),
	)
})
