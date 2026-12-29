import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	arePaidPurchasesClosed,
	paidPurchasesClosedMessage,
} from '#worker/billing/paid-purchases.ts'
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
	deferAuditEvent,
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
	existingSubscriptionPromoRejection,
	parsePromoCodeInput,
	prepareAttachPromoReservationSession,
	promoClaimMetadata,
	promoClaimedRejection,
	promoRejectedByStripe,
	releasePromoReservation,
	reservePromoClaim,
	resolveCheckoutPromotionCode,
} from '#worker/billing/checkout-promo.ts'
import {
	compareAndSetOrgCheckoutSession,
	expireOrgCheckoutSession,
	readOrgCheckoutState,
} from '#worker/billing/org-checkout-session.ts'
import {
	giftTrialCheckoutMetadataKey,
	giftTrialSingleInvoicePromoMetadataKey,
	resolveGiftTrialCheckout,
} from '#worker/billing/gift-trial-checkout.ts'
import {
	BillingLinkError,
	linkStripeCustomerFromCheckoutSessionAttribution,
} from '#worker/billing/subscription-sync.ts'
import { isOwnerRole } from '#worker/orgs/admin-role-rules.ts'
import {
	hasStorageSubscription,
	readStorageBilling,
} from '#worker/billing/file-storage-plan.ts'
import { enqueuePlatformFeedbackDispatch } from '#worker/platform-feedback/dispatch-queue-producer.ts'
import {
	isPlatformFeedbackDomainError,
	PlatformFeedbackSubmissionRateLimitError,
} from '#worker/platform-feedback/errors.ts'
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
export async function resolveOrgBillingAccess(input: {
	orgSlug?: string
	request: Request
	env: Env
	user: AuthenticatedAppUser
	permission: Extract<OrgPermission, 'billing:read' | 'billing:write'>
}): Promise<OrgBillingAccess> {
	const resolution = input.orgSlug
		? ((await loadOrgBindingForSlug(
				input.env.APP_DB,
				input.user.mcpUser.userId,
				input.orgSlug,
			)) ?? 'denied')
		: await loadRequestOrgResolution(
				input.request,
				input.env,
				input.user.mcpUser.userId,
			)
	if (
		typeof resolution !== 'string' &&
		resolution.org.id !== input.user.request.org.id
	)
		return { ok: false, status: 404, error: 'Organization unavailable.' }
	if (typeof resolution === 'string') {
		return { ok: false, status: 404, error: 'Organization unavailable.' }
	}
	const slug = resolution.org.slug ?? input.user.username
	try {
		await authorize(
			{ env: input.env, request: input.user.request },
			input.permission,
		)
	} catch (error) {
		if (!(error instanceof AuthorizationError)) throw error
		return {
			ok: false,
			status: 403,
			error: `Only owners and billing admins can manage billing for @${slug}.`,
		}
	}
	const record = await getOrgById(input.env.APP_DB, resolution.org.id)
	if (!record) {
		return { ok: false, status: 404, error: 'Organization unavailable.' }
	}
	return {
		ok: true,
		org: {
			id: resolution.org.id,
			slug: record.slug,
			displayName: record.display_name,
			personal:
				resolution.org.id === personalOrgIdForPerson(input.user.mcpUser),
		},
	}
}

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
export async function loadOrgBillingPageData(input: {
	errorCode: string | null
	noticeCode: string | null
	env: Env
	user: AuthenticatedAppUser
	org: BillingPageOrg
}) {
	try {
		const page = await loadAccountBillingData({
			env: input.env,
			userId: input.user.userId,
			org: input.org,
			seats: Math.max(1, await countLiveSeats(input.env.APP_DB, input.org.id)),
			includeReferrals: false,
			errorCode: input.errorCode,
			noticeCode: input.noticeCode,
		})
		const storage = await readStorageBilling(input.env.APP_DB, input.org.id)
		if (storage && hasStorageSubscription(storage)) {
			page.fileStorage = {
				packs: storage.packs,
				interval: storage.interval,
				owner: isOwnerRole(input.user.request.membership?.role),
				endsAt:
					storage.cancel_at_period_end && storage.period_end
						? new Date(storage.period_end * 1000).toISOString()
						: null,
			}
		}
		return page
	} catch (error) {
		if (error instanceof BillingPlanUnavailableError) return null
		throw error
	}
}

export async function openWebsiteBillingPortal(input: {
	env: Env
	request: Request
	user: AuthenticatedAppUser
	orgSlug: string
}) {
	const { env, request, user, orgSlug } = input
	const access = await resolveOrgBillingAccess({
		env,
		request,
		user,
		orgSlug,
		permission: 'billing:write',
	})
	if (!access.ok)
		return operationResult({ ok: false, error: access.error }, access.status)
	const { org } = access
	const errorUrl = (code: string) => {
		const url = orgBillingUrl(request, org.slug)
		url.searchParams.set('error', code)
		return operationResult({ ok: true, url: url.toString() })
	}
	if (!isBillingConfigured(env)) return errorUrl('billing_not_configured')
	const customerId = await readOrgStripeCustomerId(env.APP_DB, org.id)
	if (!customerId) return errorUrl('no_customer')
	try {
		const portal = await createBillingPortalSession(env, {
			customerId,
			returnUrl: orgBillingUrl(request, org.slug).toString(),
			configuration: getBillingPortalConfigurationId(env),
		})
		return operationResult({ ok: true, url: portal.url })
	} catch (error) {
		if (error instanceof BillingNotConfiguredError)
			return errorUrl('billing_not_configured')
		console.error('billing_portal_failed', {
			stableUserId: user.mcpUser.userId,
			error: error instanceof Error ? error.message : String(error),
		})
		return errorUrl('portal_failed')
	}
}

export async function completeOrgBillingCheckout({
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
	const access = await resolveOrgBillingAccess({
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
	try {
		// Link the Stripe customer onto the request-bound org. The member
		// is the authorizing actor only (audit email below).
		const linked = await linkStripeCustomerFromCheckoutSessionAttribution({
			env,
			sessionId,
			orgId: org.id,
		})
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'account',
			action: 'billing_checkout_linked',
			result: 'success',
			email: user.email,
			ip: requestIp,
			path: `${orgBillingPath(orgSlug)}/success`,
		})
		const planTransfer = await advancePlanTransferForCheckoutSession({
			env,
			sessionId,
		})
		if (planTransfer && planTransfer.target_org_id === org.id) {
			return {
				ok: true as const,
				needsOnboarding: false,
				planTransfer: { id: planTransfer.id, status: planTransfer.status },
			}
		}
		const hasMcpClient = await userHasMcpOAuthGrants(
			env,
			personalOrgIdForPerson(user.mcpUser),
		)
		const needsOnboarding = !user.emailVerified || !hasMcpClient
		return {
			ok: true as const,
			needsOnboarding,
			...(linked?.giftTrialFirstChargeAt
				? {
						giftTrialFirstChargeAt: linked.giftTrialFirstChargeAt,
					}
				: {}),
			...(linked?.giftTrialSingleInvoicePromo
				? { giftTrialSingleInvoicePromo: true as const }
				: {}),
		}
	} catch (error) {
		reportHandledError('complete-org-billing-checkout-link', error)
		const code = error instanceof BillingLinkError ? error.code : 'link_failed'
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'account',
			action: 'billing_checkout_linked',
			result: 'failure',
			email: user.email,
			ip: requestIp,
			path: `${orgBillingPath(orgSlug)}/success`,
			reason: code,
		})
		return billingErrorRedirect(request, org.slug, code)
	}
}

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
export async function attachWebsiteReferral(input: {
	env: Env
	request: Request
	user: AuthenticatedAppUser
	orgSlug?: string
	body: unknown
}) {
	const access = await resolveOrgBillingAccess({
		request: input.request,
		env: input.env,
		user: input.user,
		permission: 'billing:write',
		orgSlug: input.orgSlug,
	})
	if (!access.ok) {
		return operationResult({ ok: false, error: access.error }, access.status)
	}
	if (!access.org.personal) {
		return operationResult(
			{
				ok: false,
				error: 'Add a referrer from your personal billing page.',
			},
			400,
		)
	}
	const body = input.body as { referrer?: unknown } | null
	const result = await attributeReferralBeforeFirstPayment({
		db: input.env.APP_DB,
		refereeStableUserId: input.user.mcpUser.userId,
		referrerInput: body?.referrer,
		listPaidInvoices: referralPaidInvoiceLister(input.env),
	})
	if (result.outcome === 'rejected') {
		const rejection = lateReferralRejections[result.reason]
		return operationResult(
			{ ok: false, error: rejection.error },
			rejection.status,
		)
	}
	return operationResult({
		ok: true,
		referrerHandle: result.referrerHandle,
	})
}

export async function startWebsiteCheckout(input: {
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
	const access = await resolveOrgBillingAccess({
		request,
		env,
		user,
		permission: 'billing:write',
		orgSlug: input.orgSlug,
	})
	if (!access.ok) {
		return operationResult({ ok: false, error: access.error }, access.status)
	}
	if (arePaidPurchasesClosed()) {
		return operationResult(
			{ ok: false, error: paidPurchasesClosedMessage },
			409,
		)
	}

	const body = input.body as {
		plan?: unknown
		interval?: unknown
		promoCode?: unknown
	} | null
	const plan = body?.plan === 'pro' ? body.plan : null
	if (!plan) {
		return operationResult({ ok: false, error: 'Choose Pro.' }, 400)
	}
	const interval = parseBillingInterval(body?.interval)
	if (!interval) {
		return operationResult(
			{ ok: false, error: 'Choose monthly or annual billing.' },
			400,
		)
	}
	const promo = parsePromoCodeInput(body?.promoCode)
	if (!promo.ok) {
		return operationResult({ ok: false, error: promo.error }, 400)
	}
	const priceId = getPriceIdForPlan(env, plan, interval)
	if (!isBillingConfigured(env) || !priceId) {
		return operationResult(
			{
				ok: false,
				error: 'Pro checkout is not configured on this deployment.',
			},
			409,
		)
	}

	const { org } = access
	const { customerId, currentId, sessionIds, giftTrialExpiresAt } =
		await readOrgCheckoutState(env.APP_DB, org.id)
	const seatQuantity = Math.max(1, await countLiveSeats(env.APP_DB, org.id))
	const billingUrl = orgBillingUrl(request, org.slug).toString()
	const requestIp = getRequestIp(request) ?? undefined
	const requestPath = new URL(request.url).pathname

	try {
		const terminalSubscriptionIds = new Set<string>()
		if (customerId) {
			// An existing subscriber must change plans on their current
			// subscription. A second Checkout Session would create a second
			// subscription that bills alongside the first (the plan resolver
			// grants the higher tier across all of them), so route switches
			// to Pro through the portal's prorated confirm flow, pinned to
			// the Pro price so a retired price is never offered.
			// Only Kody subscriptions. Never portal-update a shared-account
			// product (for example GratiText Premium) onto a Kody price.
			const subscriptions = await listSubscriptions(env, customerId)
			const planRetaining = selectKodyPlanRetainingSubscriptions(
				env,
				subscriptions,
			)
			for (const subscription of subscriptions) {
				if (
					subscription.status === 'canceled' ||
					subscription.status === 'incomplete_expired'
				) {
					terminalSubscriptionIds.add(subscription.id)
				}
			}
			if (planRetaining.length > 0 && input.newSubscriptionOnly) {
				return operationResult(
					{
						ok: false,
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
					{ ok: false, error: existingSubscriptionPromoRejection },
					409,
				)
			}
			if (planRetaining.length === 1) {
				const subscription = planRetaining[0]!
				if (subscriptionHasPrice(subscription, priceId)) {
					return operationResult(
						{ ok: false, error: 'You are already on that plan.' },
						409,
					)
				}
				const subscriptionItemId = subscription.items.data.find(
					(item) => item.id,
				)?.id
				if (!subscriptionItemId) {
					const portal = await createBillingPortalSession(env, {
						customerId,
						returnUrl: billingUrl,
						configuration: getBillingPortalConfigurationId(env),
					})
					return operationResult({
						ok: true,
						url: portal.url,
						mode: 'portal',
					})
				}
				const updatedUrl = new URL(billingUrl)
				updatedUrl.searchParams.set('billing', 'updated')
				const portal = await createBillingPortalSession(env, {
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
				})
				deferAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'account',
					action: 'billing_plan_change_started',
					result: 'success',
					email: user.email,
					ip: requestIp,
					path: requestPath,
				})
				return operationResult({
					ok: true,
					url: portal.url,
					mode: 'portal_update',
				})
			}
			if (planRetaining.length > 1) {
				// Legacy double subscriptions: the portal update flow targets
				// one subscription, so let the customer sort out which to keep.
				// Permanent: stored data or clients from before this change still exist.
				const portal = await createBillingPortalSession(env, {
					customerId,
					returnUrl: billingUrl,
					configuration: getBillingPortalConfigurationId(env),
				})
				return operationResult({
					ok: true,
					url: portal.url,
					mode: 'portal',
				})
			}
		}

		let promoClaim:
			| { promotionCodeId: string; claimKey: string; singleInvoice: boolean }
			| undefined
		if (promo.code) {
			const resolved = await resolveCheckoutPromotionCode(env, {
				code: promo.code,
				interval,
				now: new Date(),
			})
			if (!resolved.ok) {
				return operationResult({ ok: false, error: resolved.error }, 400)
			}
			promoClaim = {
				promotionCodeId: resolved.id,
				claimKey: resolved.claimKey,
				singleInvoice: resolved.singleInvoice ?? false,
			}
		}
		const retryCheckout = (status: 409 | 502) =>
			operationResult(
				{ ok: false, error: 'Unable to start checkout. Try again shortly.' },
				status,
			)
		try {
			for (const sessionId of sessionIds) {
				if (
					(await expireOrgCheckoutSession({
						env,
						sessionId,
						...(sessionId === currentId ? { terminalSubscriptionIds } : {}),
					})) === 'complete'
				) {
					return operationResult(
						{
							ok: false,
							error: checkoutLinkReasons.alreadySubscribed(
								org.slug,
								billingUrl,
							),
						},
						409,
					)
				}
			}
		} catch (error) {
			console.error('billing_checkout_expiration_failed', {
				orgId: org.id,
				error: error instanceof Error ? error.message : String(error),
			})
			return retryCheckout(502)
		}

		if (promoClaim) {
			const reserved = await reservePromoClaim({
				db: env.APP_DB,
				userId: user.mcpUser.userId,
				...promoClaim,
				orgId: org.id,
				now: new Date(),
			})
			if (!reserved) {
				return operationResult(
					{ ok: false, error: promoClaimedRejection(promoClaim.claimKey) },
					409,
				)
			}
		}

		// Org is the billing subject; the signed-in member only authorizes.
		const clientReferenceId = await createBillingLinkReference(env, org.id)
		const successUrl = `${orgBillingUrl(request, org.slug, 'success').toString()}?session_id={CHECKOUT_SESSION_ID}`
		const giftTrial = resolveGiftTrialCheckout(giftTrialExpiresAt, new Date())
		const createSession = () => {
			const singleInvoicePromo = giftTrial !== null && promoClaim?.singleInvoice
			const trialEndUnix = singleInvoicePromo ? null : giftTrial?.trialEndUnix
			return createCheckoutSession(env, {
				priceId,
				clientReferenceId,
				successUrl,
				cancelUrl: billingUrl,
				quantity: seatQuantity,
				...(customerId ? { customerId } : { customerEmail: user.email }),
				...(promoClaim ? { promotionCodeId: promoClaim.promotionCodeId } : {}),
				...(trialEndUnix ? { trialEndUnix } : {}),
				// Org identity on Stripe objects (ADR 0065). HMAC client_reference_id
				// is also org-backed and verified on link.
				metadata: {
					...buildOrgBillingMetadata(org.id),
					kody_plan: plan,
					...(trialEndUnix && giftTrial
						? { [giftTrialCheckoutMetadataKey]: giftTrial.trialEndsAt }
						: {}),
					...(singleInvoicePromo
						? { [giftTrialSingleInvoicePromoMetadataKey]: 'true' }
						: {}),
					...(promoClaim
						? promoClaimMetadata({
								userId: user.mcpUser.userId,
								...promoClaim,
							})
						: {}),
				},
			})
		}
		let session: { id: string; url: string }
		try {
			session = await createSession()
		} catch (error) {
			if (promoClaim) {
				await releasePromoReservation({
					db: env.APP_DB,
					userId: user.mcpUser.userId,
					claimKey: promoClaim.claimKey,
				})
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
				return operationResult({ ok: false, error: promoRejectedByStripe }, 400)
			}
			throw error
		}
		const userId = user.mcpUser.userId
		const published = await compareAndSetOrgCheckoutSession({
			db: env.APP_DB,
			orgId: org.id,
			previousId: currentId,
			sessionId: session.id,
			promoClaim: promoClaim && { userId, claimKey: promoClaim.claimKey },
		})
		if (!published) {
			if (promoClaim) {
				await prepareAttachPromoReservationSession({
					db: env.APP_DB,
					userId,
					claimKey: promoClaim.claimKey,
					checkoutSessionId: session.id,
				}).run()
			}
			try {
				if (
					(await expireOrgCheckoutSession({ env, sessionId: session.id })) !==
					'expired'
				) {
					throw new Error('An unpublished checkout session completed.')
				}
			} catch (error) {
				console.error('billing_checkout_expiration_failed', {
					orgId: org.id,
					error: error instanceof Error ? error.message : String(error),
				})
				return retryCheckout(502)
			}
			return retryCheckout(409)
		}
		recordCheckoutFunnelEvent(env, {
			stage: 'checkout_started',
			userId: org.id,
			plan,
		})
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'account',
			action: 'billing_checkout_started',
			result: 'success',
			email: user.email,
			ip: requestIp,
			path: requestPath,
		})
		return operationResult({ ok: true, url: session.url, mode: 'checkout' })
	} catch (error) {
		if (error instanceof StripeApiError) {
			console.error('billing_checkout_failed', {
				stableUserId: user.mcpUser.userId,
				error: error.message,
			})
			return operationResult(
				{
					ok: false,
					error: 'Unable to start checkout. Try again shortly.',
				},
				502,
			)
		}
		throw error
	}
}

export async function submitWebsiteCancellationFeedback(input: {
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
			{ ok: false, error: 'Share a sentence or two before sending.' },
			400,
		)
	}
	if (details.length > 8000) {
		return operationResult(
			{ ok: false, error: 'Feedback is limited to 8000 characters.' },
			400,
		)
	}

	const submitterUsername = user.username.trim()
	if (!submitterUsername) {
		return operationResult(
			{ ok: false, error: 'Unable to submit feedback for this account.' },
			409,
		)
	}

	try {
		const feedback = await submitPlatformFeedback({
			db: env.APP_DB,
			submitterUserId: user.mcpUser.userId,
			submitterUsername,
			submitterEmail: user.email,
			category: 'cancellation',
			summary: 'Subscription cancellation feedback',
			details,
		})
		try {
			await enqueuePlatformFeedbackDispatch({
				queue: env.PLATFORM_FEEDBACK_DISPATCH_QUEUE,
				feedbackId: feedback.id,
			})
		} catch (error) {
			console.error('platform-feedback-dispatch-enqueue-failed', error)
		}
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'account',
			action: 'billing_cancellation_feedback',
			result: 'success',
			email: user.email,
			ip: getRequestIp(request) ?? undefined,
			path: new URL(request.url).pathname,
		})
		return operationResult({ ok: true })
	} catch (error) {
		if (error instanceof PlatformFeedbackSubmissionRateLimitError) {
			return operationResult(
				{
					ok: false,
					error: error.message,
					submission_rate_limit: error.limit,
				},
				{
					status: 429,
					headers: {
						'X-RateLimit-Limit': String(error.limit),
						'Retry-After': String(error.retryAfterSeconds),
					},
				},
			)
		}
		if (isPlatformFeedbackDomainError(error)) {
			return operationResult({ ok: false, error: error.message }, 429)
		}
		throw error
	}
}
