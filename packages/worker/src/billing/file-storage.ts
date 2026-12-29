import { z } from 'zod'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import {
	McpCallerError,
	isMcpCallerError,
} from '#worker/errors/caller-error.ts'
import { readFileStorageQuota } from '#worker/files/quota.ts'
import { fileStorageBillingOwner } from '#worker/files/storage-settings.ts'
import {
	optionalOrgAuditWriter,
	recordCommittedOrgAuditEvent,
} from '#worker/orgs/org-audit.ts'
import {
	sealFileShareValue,
	openFileShareValue,
} from '#worker/secrets/crypto.ts'
import {
	filePackBytes,
	filePackPriceCents,
	filePackQuantitySchema,
} from '#universal/file-storage.ts'
import { isBillingConfigured, type BillingInterval } from './billing-config.ts'
import { fileStorageSalePrice } from './paid-purchases.ts'
import {
	hasStorageSubscription,
	readStorageBilling,
	refreshStorageBilling,
	saveStorageBilling,
	storageItem,
	subscriptionState,
} from './file-storage-plan.ts'
import {
	StripeApiError,
	createBillingPortalSession,
	createStorageCheckoutSession,
	expireCheckoutSession,
	getStorageRecurringPrice,
	getStripeStorageSubscription,
	previewStripeStorageChange,
	updateStripeStorage,
} from './stripe-client.ts'

const expired = 'This price has expired. Review the change again.'
const changed =
	'Your storage or price changed. Refresh and review the change again.'
const unavailable = 'Extra storage is unavailable for this workspace.'
const quoteSeconds = 300
const nowSeconds = () => Math.floor(Date.now() / 1000)
const quoteSchema = z.object({
	id: z.string().uuid(),
	action: z.enum(['change', 'stop', 'resume']),
	previous: filePackQuantitySchema,
	version: z.string(),
	base: z.number().int().nonnegative(),
	interval: z.enum(['month', 'year']),
	customerId: z.string(),
	subscriptionId: z.string(),
	storageItemId: z.string(),
	priceId: z.string(),
	quantity: filePackQuantitySchema,
	prorationDate: z.number().int(),
	periodEnd: z.number().int(),
	dueCents: z.number().int().nonnegative(),
	totalCents: z.number().int(),
})
type StorageQuote = z.infer<typeof quoteSchema>

async function billingScope(ctx: CapabilityContext, checkCurrent = false) {
	const { request, store, filesAvailable } = await fileStorageBillingOwner(ctx)
	const orgId = request.org.id
	const env = ctx.env
	let row = await readStorageBilling(env.APP_DB, orgId)
	const configured = isBillingConfigured(env)
	// Complete a return from Checkout even when the webhook is still in flight.
	if (
		configured &&
		row &&
		row.locked_until <= nowSeconds() &&
		(row.status === 'checkout' ||
			row.status === 'processing' ||
			(hasStorageSubscription(row) &&
				(checkCurrent ||
					row.status !== 'active' ||
					(row.period_end ?? 0) <= nowSeconds())))
	)
		row = await refreshStorageBilling(env, row)
	const quota = await readFileStorageQuota(
		env.APP_DB,
		Number(env.FILES_INCLUDED_BYTES),
		orgId,
	)
	const custom = quota.overrideBytes !== null || !quota.defaultBytes
	const current = hasStorageSubscription(row) ? row : null
	const intervals = (['month', 'year'] as const).filter((i) =>
		fileStorageSalePrice(env, i),
	)
	const interval = current?.interval ?? intervals[0] ?? 'month'
	const canChange = !!(current && configured && current.status !== 'processing')
	const plan = {
		packs: current?.packs ?? 0,
		interval,
		intervals,
		baseBytes: custom ? quota.includedBytes : quota.defaultBytes,
		custom,
		canceling: !!current?.cancel_at_period_end,
		periodEnd: current?.period_end ?? null,
		processing: row?.status === 'processing',
		awaitingPayment: current?.status === 'awaiting_payment',
		renewing: current?.status === 'awaiting_payment' && quota.packs > 0,
		paid:
			current?.status === 'active' && (current.period_end ?? 0) > nowSeconds(),
		paymentRequired:
			!!current &&
			['past_due', 'unpaid', 'incomplete'].includes(current.status),
		canChange,
		canAdd: !!(
			configured &&
			filesAvailable &&
			!custom &&
			fileStorageSalePrice(env, interval) &&
			(!current ||
				(current.status === 'active' &&
					current.price_id === fileStorageSalePrice(env, interval) &&
					(current.period_end ?? 0) > nowSeconds()))
		),
	}
	return {
		orgId,
		env,
		request,
		store,
		row,
		current,
		plan,
		context: JSON.stringify([orgId, request.actor!.userId]),
		returnUrl: new URL(
			'/@' + request.org.slug + '/-/files',
			ctx.callerContext.baseUrl,
		).toString(),
	}
}
type Scope = Awaited<ReturnType<typeof billingScope>>

export async function readStoragePlan(ctx: CapabilityContext) {
	return (await billingScope(ctx, true)).plan
}

function billingError(error: unknown) {
	if (isMcpCallerError(error)) return error
	if (error instanceof StripeApiError) {
		if (error.status === 402)
			return new McpCallerError(
				'Payment failed. Update your payment method and try again.',
			)
		if (error.status === 409)
			return new McpCallerError(
				'There are other charges on the invoice. Refresh before trying again.',
			)
	}
	return new McpCallerError(
		'We couldn’t verify your storage plan. Refresh and check your storage before trying again.',
	)
}

async function checkPrice(
	s: Scope,
	interval: BillingInterval,
	priceId: string,
	adding: boolean,
) {
	if (adding) {
		if (!s.plan.canAdd || fileStorageSalePrice(s.env, interval) !== priceId)
			throw new McpCallerError(unavailable)
		if ((await s.store.storageStatus(s.orgId)).active)
			throw new McpCallerError(
				'Switch to Kody storage before buying more space.',
			)
	}
	const price = await getStorageRecurringPrice(s.env, priceId)
	if (
		(adding && !price.active) ||
		price.id !== priceId ||
		price.currency !== 'usd' ||
		price.billing_scheme !== 'per_unit' ||
		price.transform_quantity != null ||
		price.unit_amount !== filePackPriceCents[interval] ||
		price.recurring?.interval !== interval ||
		price.recurring.interval_count !== 1 ||
		price.recurring.usage_type !== 'licensed'
	)
		throw new McpCallerError('This storage price is unavailable.')
}

async function prepareStorageCheckout(
	s: Scope,
	quantity: number,
	interval: BillingInterval,
) {
	const { orgId, env, row, returnUrl } = s
	const priceId = fileStorageSalePrice(env, interval)
	if (!quantity || !priceId || s.current) throw new McpCallerError(unavailable)
	await checkPrice(s, interval, priceId, true)
	// A prior tab must no longer be payable before another checkout can be issued.
	// If payment won this race Stripe refuses expiry, and the next read reconciles it.
	let expectedVersion = row?.version ?? null
	if (row?.status === 'checkout') {
		await expireCheckoutSession(env, row.checkout_id)
		// The expiry webhook may have already advanced this row's version.
		const expired = await readStorageBilling(env.APP_DB, orgId)
		if (
			expired?.checkout_id === row.checkout_id &&
			expired.status === 'expired'
		)
			expectedVersion = expired.version
	}
	const version = crypto.randomUUID()
	const checkout = await createStorageCheckoutSession(env, {
		orgId,
		interval,
		priceId,
		quantity,
		customerId: row?.customer_id ?? undefined,
		returnUrl,
		expiresAtUnix: nowSeconds() + 3600,
		idempotencyKey: 'file-storage-checkout:' + version,
	})
	// Publish the checkout link only after it wins the workspace's single slot.
	// When two owners start at once the unused session never reaches a browser.
	const claim = await env.APP_DB.prepare(`INSERT INTO file_storage_billing
		(org_id,checkout_id,customer_id,price_id,interval,packs,status,version)
		SELECT ?,?,?,?,?,?,'checkout',? WHERE EXISTS (
			SELECT 1 FROM orgs WHERE id=? AND deleted_at IS NULL AND deleting_at IS NULL)
		ON CONFLICT(org_id) DO UPDATE SET checkout_id=excluded.checkout_id,subscription_id=NULL,
			price_id=excluded.price_id,interval=excluded.interval,packs=excluded.packs,status='checkout',
			period_end=NULL,cancel_at_period_end=0,renewal_grace_until=NULL,version=excluded.version,locked_until=0
		WHERE version=? AND locked_until<=unixepoch() AND status IN ('checkout','expired','canceled','incomplete_expired')`)
		.bind(
			orgId,
			checkout.id,
			row?.customer_id ?? null,
			priceId,
			interval,
			quantity,
			version,
			orgId,
			expectedVersion,
		)
		.run()
	if (!claim.meta.changes) {
		await expireCheckoutSession(env, checkout.id)
		throw new McpCallerError(changed)
	}
	await recordCommittedOrgAuditEvent(optionalOrgAuditWriter(env, s.request), {
		orgId,
		action: 'billing_file_storage_checkout_started',
		resourceType: 'org_subscription',
		details: { packs: quantity, interval },
	})
	return {
		action: 'checkout' as const,
		url: checkout.url,
		quantity,
		interval,
		includedBytes: s.plan.baseBytes + quantity * filePackBytes,
	}
}

async function buildQuote(s: Scope, quantity: number, prorationDate: number) {
	const { plan, env, current } = s
	if (!current?.subscription_id || !current.customer_id || !plan.canChange)
		throw new McpCallerError(unavailable)
	const sub = await getStripeStorageSubscription(env, current.subscription_id)
	const item = storageItem(current, sub)
	const live = subscriptionState(current, sub)
	if (
		live.packs !== plan.packs ||
		live.status !== current.status ||
		live.period_end !== plan.periodEnd ||
		!!live.cancel_at_period_end !== plan.canceling ||
		!live.period_end ||
		sub.pending_update ||
		sub.schedule
	)
		throw new McpCallerError(changed)
	const action = plan.canceling ? 'resume' : quantity === 0 ? 'stop' : 'change'
	if (
		(action === 'resume' && quantity !== plan.packs) ||
		(action === 'change' && quantity === plan.packs)
	)
		throw new McpCallerError(changed)
	const input = {
		customerId: current.customer_id,
		subscriptionId: current.subscription_id,
		storageItemId: item.id,
		priceId: current.price_id,
		quantity,
		prorationDate,
	}
	let totals = { dueCents: 0, totalCents: 0 }
	if (action !== 'stop') {
		if (
			sub.status !== 'active' ||
			sub.collection_method !== 'charge_automatically' ||
			sub.pause_collection ||
			live.period_end <= nowSeconds()
		)
			throw new McpCallerError(unavailable)
		await checkPrice(
			s,
			current.interval,
			current.price_id,
			action === 'resume' || quantity > plan.packs,
		)
		if (action === 'change') {
			totals = await previewStripeStorageChange(env, input)
			if (
				totals.dueCents < 0 ||
				(quantity < plan.packs &&
					(totals.dueCents > 0 || totals.totalCents > 0))
			)
				throw new McpCallerError(
					'There are other charges on this invoice. Check your payment details before changing storage.',
				)
		}
	}
	return {
		...input,
		...totals,
		action,
		interval: current.interval,
		previous: plan.packs,
		version: current.version,
		base: plan.baseBytes,
		periodEnd: live.period_end,
	} satisfies Omit<StorageQuote, 'id'>
}

export async function quoteStorage(
	ctx: CapabilityContext,
	quantity: number,
	interval?: BillingInterval,
) {
	try {
		const s = await billingScope(ctx)
		filePackQuantitySchema.parse(quantity)
		if (!s.current) {
			return await withAccountWriteLease({
				db: s.env.APP_DB,
				env: s.env,
				ownerId: s.orgId,
				holder: 'file-storage-checkout',
				write: () =>
					prepareStorageCheckout(s, quantity, interval ?? s.plan.interval),
			})
		}
		if (interval && interval !== s.plan.interval)
			throw new McpCallerError(changed)
		const quote = {
			...(await buildQuote(s, quantity, nowSeconds())),
			id: crypto.randomUUID(),
		}
		const token = await sealFileShareValue(
			s.env,
			'file-storage-quote',
			s.context,
			JSON.stringify(quote),
		)
		return {
			action: quote.action,
			token,
			quantity,
			interval: quote.interval,
			dueCents: quote.dueCents,
			totalCents: quote.totalCents,
			periodEnd: quote.periodEnd,
			includedBytes:
				quote.base + (s.plan.custom ? 0 : quantity * filePackBytes),
		}
	} catch (error) {
		throw billingError(error)
	}
}

async function readQuote(s: Scope, token: string) {
	try {
		const value = await openFileShareValue(
			s.env,
			'file-storage-quote',
			s.context,
			token,
		)
		const quote = quoteSchema.parse(JSON.parse(value))
		if (
			quote.prorationDate > nowSeconds() ||
			quote.prorationDate + quoteSeconds <= nowSeconds()
		)
			throw new McpCallerError(expired)
		return quote
	} catch {
		throw new McpCallerError(expired)
	}
}

async function applyQuote(s: Scope, quote: StorageQuote) {
	const { orgId, env, current } = s
	if (!current) throw new McpCallerError(changed)
	if (current.version === quote.id) return
	if (current.version !== quote.version) throw new McpCallerError(changed)
	const db = env.APP_DB
	const lock = crypto.randomUUID()
	const claimed = await db
		.prepare(`UPDATE file_storage_billing SET version=?,locked_until=unixepoch()+120
		WHERE org_id=? AND subscription_id=? AND customer_id=? AND version=? AND locked_until<=unixepoch()
		AND EXISTS (SELECT 1 FROM orgs WHERE id=? AND deleted_at IS NULL AND deleting_at IS NULL)`)
		.bind(
			lock,
			orgId,
			quote.subscriptionId,
			quote.customerId,
			quote.version,
			orgId,
		)
		.run()
	if (!claimed.meta.changes) throw new McpCallerError(changed)
	let committed = false
	try {
		const fresh = await buildQuote(s, quote.quantity, quote.prorationDate)
		for (const key of Object.keys(fresh) as Array<keyof typeof fresh>)
			if (fresh[key] !== quote[key]) throw new McpCallerError(changed)
		if (quote.prorationDate + quoteSeconds <= nowSeconds())
			throw new McpCallerError(expired)
		const result = await updateStripeStorage(
			env,
			quote,
			'file-storage:' + quote.id,
		)
		const next = subscriptionState(current, result)
		if (
			(quote.action !== 'stop' && next.status !== 'active') ||
			result.pending_update ||
			next.packs !== (quote.quantity || quote.previous) ||
			!!next.cancel_at_period_end !== (quote.action === 'stop')
		)
			throw new McpCallerError(changed)
		await saveStorageBilling(db, { ...next, version: lock }, quote.id)
		committed = true
		await recordCommittedOrgAuditEvent(optionalOrgAuditWriter(env, s.request), {
			orgId,
			action: 'billing_file_storage_changed',
			resourceType: 'org_subscription',
			details: {
				change: quote.action,
				previousPacks: quote.previous,
				packs: next.packs,
				interval: quote.interval,
				quotedDueCents: quote.dueCents,
			},
		})
	} finally {
		if (!committed)
			await db
				.prepare(
					'UPDATE file_storage_billing SET version=?,locked_until=0 WHERE org_id=? AND version=?',
				)
				.bind(quote.version, orgId, lock)
				.run()
	}
}

export async function confirmStorage(ctx: CapabilityContext, token: string) {
	try {
		const s = await billingScope(ctx)
		const quote = await readQuote(s, token)
		await withAccountWriteLease({
			db: s.env.APP_DB,
			env: s.env,
			ownerId: s.orgId,
			holder: 'file-storage-purchase',
			write: () => applyQuote(s, quote),
		})
		return { quantity: quote.quantity }
	} catch (error) {
		throw billingError(error)
	}
}

export async function storagePaymentMethod(ctx: CapabilityContext) {
	try {
		const s = await billingScope(ctx)
		if (!s.plan.canChange || !s.current?.customer_id)
			throw new McpCallerError(unavailable)
		return await createBillingPortalSession(s.env, {
			customerId: s.current.customer_id,
			returnUrl: s.returnUrl,
			flowData: { type: 'payment_method_update' },
		})
	} catch (error) {
		throw billingError(error)
	}
}
