import { filePackPriceCents, maxFilePacks } from '#universal/file-storage.ts'
import {
	createBillingLinkReference,
	storageOrgKey,
	type BillingInterval,
} from './billing-config.ts'
import {
	getStripeStorageSubscription,
	expireCheckoutSession,
	getCheckoutSession,
	readStripeSubscriptionPeriodEndUnix,
	type StripeSubscription,
	type StripeStorageSubscription,
	type StripeEnv,
} from './stripe-client.ts'

export type StorageBilling = {
	org_id: string
	checkout_id: string
	customer_id: string | null
	subscription_id: string | null
	price_id: string
	interval: BillingInterval
	packs: number
	status: string
	period_end: number | null
	cancel_at_period_end: number
	renewal_grace_until: number | null
	version: string
	locked_until: number
}
type EnvWithBilling = StripeEnv &
	Pick<Env, 'COOKIE_SECRET'> & { APP_DB: D1Database }

export function readStorageBilling(db: D1Database, orgId: string) {
	return db
		.prepare('SELECT * FROM file_storage_billing WHERE org_id=?')
		.bind(orgId)
		.first<StorageBilling>()
}

export function hasStorageSubscription(row: StorageBilling | null) {
	return (
		!!row?.subscription_id &&
		row.status !== 'canceled' &&
		row.status !== 'incomplete_expired'
	)
}

export function storageItem(row: StorageBilling, sub: StripeSubscription) {
	const item = sub.items.data[0]
	if (
		!sub.customer ||
		(row.customer_id && sub.customer !== row.customer_id) ||
		(row.subscription_id && row.subscription_id !== sub.id) ||
		sub.metadata?.[storageOrgKey] !== row.org_id ||
		sub.currency !== 'usd' ||
		sub.items.has_more ||
		sub.items.data.length !== 1 ||
		!item?.id ||
		item.price.id !== row.price_id ||
		!item.quantity ||
		!Number.isSafeInteger(item.quantity) ||
		item.quantity < 1 ||
		item.quantity > maxFilePacks ||
		item.price.unit_amount !== filePackPriceCents[row.interval] ||
		item.price.recurring?.interval !== row.interval ||
		(item.price.recurring.interval_count ?? 1) !== 1
	)
		throw new Error('Unexpected Stripe file storage subscription.')
	return { id: item.id, quantity: item.quantity }
}

// Stripe can leave a renewal in draft for about an hour. Keep only the
// previously paid quantity while automatic collection is pending. The window
// starts at the old paid cutoff, never at the time a retry arrives.
function renewalGrace(
	row: StorageBilling,
	sub: StripeStorageSubscription,
	end: number | null,
	quantity: number,
) {
	const invoice = sub.latest_invoice
	if (
		!end ||
		!row.period_end ||
		sub.status !== 'active' ||
		sub.pause_collection ||
		sub.collection_method !== 'charge_automatically' ||
		invoice?.billing_reason !== 'subscription_cycle' ||
		(invoice.status !== 'draft' && invoice.status !== 'open') ||
		invoice.attempt_count !== 0 ||
		!invoice.auto_advance ||
		row.subscription_id !== sub.id ||
		row.packs !== quantity
	)
		return null
	if (row.status === 'awaiting_payment' && end === row.period_end)
		return row.renewal_grace_until
	if (
		row.status !== 'active' ||
		row.cancel_at_period_end ||
		end <= row.period_end
	)
		return null
	return Math.min(end, row.period_end + 2 * 60 * 60)
}

export function subscriptionState(
	row: StorageBilling,
	sub: StripeStorageSubscription,
) {
	const item = storageItem(row, sub)
	const end = readStripeSubscriptionPeriodEndUnix(sub)
	if (sub.status === 'active' && !end)
		throw new Error('Missing storage renewal date.')
	// Stripe advances the subscription's dates before it collects a renewal.
	// The new period alone cannot confirm payment.
	const awaitingPayment =
		sub.status === 'active' &&
		(sub.latest_invoice?.status !== 'paid' ||
			sub.collection_method !== 'charge_automatically')
	return {
		...row,
		subscription_id: sub.id,
		customer_id: sub.customer!,
		packs: item.quantity,
		status: sub.pause_collection
			? 'paused'
			: awaitingPayment
				? 'awaiting_payment'
				: sub.status,
		period_end: sub.cancel_at && end ? Math.min(sub.cancel_at, end) : end,
		cancel_at_period_end: sub.cancel_at_period_end || sub.cancel_at ? 1 : 0,
		renewal_grace_until: renewalGrace(row, sub, end, item.quantity),
	}
}

class StorageBillingConflict extends Error {}

// One compare-and-set for checkout, webhook reconciliation and owner changes.
// An old Stripe response cannot undo a newer checkout or a confirmed change.
export async function saveStorageBilling(
	db: D1Database,
	row: StorageBilling,
	version: string = crypto.randomUUID(),
) {
	const result = await db
		.prepare(`UPDATE file_storage_billing SET
		customer_id=?,subscription_id=?,packs=?,status=?,period_end=?,cancel_at_period_end=?,renewal_grace_until=?,version=?,locked_until=0
		WHERE org_id=? AND checkout_id=? AND version=?`)
		.bind(
			row.customer_id,
			row.subscription_id,
			row.packs,
			row.status,
			row.period_end,
			row.cancel_at_period_end,
			row.renewal_grace_until,
			version,
			row.org_id,
			row.checkout_id,
			row.version,
		)
		.run()
	if (!result.meta.changes)
		throw new StorageBillingConflict(
			'File storage billing changed during refresh.',
		)
	return { ...row, version, locked_until: 0 }
}

function sameBillingState(a: StorageBilling, b: StorageBilling) {
	return (
		a.checkout_id === b.checkout_id &&
		a.subscription_id === b.subscription_id &&
		a.customer_id === b.customer_id &&
		a.status === b.status &&
		a.period_end === b.period_end &&
		a.packs === b.packs &&
		a.renewal_grace_until === b.renewal_grace_until &&
		a.cancel_at_period_end === b.cancel_at_period_end
	)
}

async function saveRefresh(db: D1Database, row: StorageBilling) {
	try {
		return await saveStorageBilling(db, row)
	} catch (error) {
		if (error instanceof StorageBillingConflict) {
			// Checkout can return in both browser tabs at the same time as the
			// webhook. A newer committed snapshot wins. Never overwrite it.
			const newer = await readStorageBilling(db, row.org_id)
			if (newer && !newer.locked_until && sameBillingState(newer, row))
				return newer
		}
		throw error
	}
}

/** Read Stripe's current state even on replay. Never grant bytes from redirect parameters or an event payload. */
export async function refreshStorageBilling(
	env: EnvWithBilling,
	row: StorageBilling,
) {
	if (row.locked_until > Math.floor(Date.now() / 1000))
		throw new Error('A storage change is in progress.')
	let next: StorageBilling
	if (row.status === 'checkout' || row.status === 'processing') {
		const session = await getCheckoutSession(env, row.checkout_id)
		if (
			session.id !== row.checkout_id ||
			session.metadata?.[storageOrgKey] !== row.org_id ||
			session.client_reference_id !==
				(await createBillingLinkReference(env, 'storage:' + row.org_id))
		)
			throw new Error('Unexpected storage checkout.')
		if (session.status === 'open') return row
		if (session.status === 'expired')
			return saveRefresh(env.APP_DB, { ...row, status: 'expired' })
		if (
			session.status !== 'complete' ||
			!session.subscription ||
			!session.customer ||
			(row.customer_id && row.customer_id !== session.customer)
		)
			throw new Error('Incomplete storage checkout.')
		const sub = await getStripeStorageSubscription(env, session.subscription)
		if (sub.customer !== session.customer)
			throw new Error('Storage customer changed.')
		next = subscriptionState(row, sub)
		if (next.packs !== row.packs)
			throw new Error('Storage quantity changed at checkout.')
		if (
			session.payment_status !== 'paid' &&
			next.status !== 'canceled' &&
			next.status !== 'incomplete_expired'
		)
			next.status = 'processing'
	} else if (hasStorageSubscription(row)) {
		next = subscriptionState(
			row,
			await getStripeStorageSubscription(env, row.subscription_id!),
		)
	} else return row
	if (sameBillingState(next, row)) return row
	return saveRefresh(env.APP_DB, next)
}

/** A link issued before deletion must not create a new bill after the account is gone. */
export async function storageForDeletion(env: EnvWithBilling, orgId: string) {
	const row = await readStorageBilling(env.APP_DB, orgId)
	if (!row || (row.status !== 'checkout' && row.status !== 'processing'))
		return row
	const live = await refreshStorageBilling(env, row)
	if (live.status !== 'checkout') return live
	try {
		await expireCheckoutSession(env, live.checkout_id)
	} catch (error) {
		// Payment or automatic expiry may have won the race.
		const latest = await refreshStorageBilling(env, live)
		if (latest.status === 'checkout') throw error
		return latest
	}
	// The expiry webhook may already have closed this checkout.
	const latest = await readStorageBilling(env.APP_DB, orgId)
	if (!latest || latest.checkout_id !== live.checkout_id)
		throw new Error('File storage checkout changed during deletion.')
	return latest.status === 'checkout'
		? saveRefresh(env.APP_DB, { ...latest, status: 'expired' })
		: latest
}

export async function handleStorageEvent(
	env: EnvWithBilling,
	eventType: string,
	object: Record<string, unknown>,
) {
	const metadata = object.metadata as Record<string, unknown> | undefined
	const orgId = metadata?.[storageOrgKey]
	const session = eventType.startsWith('checkout.session.')
	const subscription = eventType.startsWith('customer.subscription.')
	const invoice =
		eventType === 'invoice.paid' || eventType === 'invoice.payment_failed'
	if (!session && !subscription && !invoice) return false
	if (!invoice && typeof orgId !== 'string') return false
	const row =
		typeof orgId === 'string'
			? await readStorageBilling(env.APP_DB, orgId)
			: typeof object.customer === 'string'
				? await env.APP_DB.prepare(
						'SELECT * FROM file_storage_billing WHERE customer_id=?',
					)
						.bind(object.customer)
						.first<StorageBilling>()
				: null
	if (!row) return typeof orgId === 'string'
	if (session && object.id !== row.checkout_id) return true
	if (subscription && row.subscription_id && row.subscription_id !== object.id)
		return true
	await refreshStorageBilling(env, row)
	return true
}
