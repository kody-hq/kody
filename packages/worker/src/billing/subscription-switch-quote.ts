import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { microUsdPerCent } from '#universal/credits.ts'
import {
	resolveSubscriptionPlan,
	selectKodyPlanRetainingSubscriptions,
} from './billing-config.ts'
import { resolveOrgIdFromStripeMetadata } from './org-stripe-metadata.ts'
import {
	listCreditNotesForInvoice,
	paidInvoicePageForSubscription,
	type StripeSubscription,
} from './stripe-client.ts'
import { selectRefundableInvoice } from './unused-subscription-value.ts'
import { previewSubscriptionValue } from './subscription-value-preview.ts'

// Recompute at the original quote instant. Even an invoice or seat change
// that happens to round to the same number of cents invalidates consent.
export async function subscriptionSwitchQuote(input: {
	env: Env
	orgId: string
	customerId: string
	subscriptions: Array<StripeSubscription>
	quotedAt: Date
}) {
	const { env, orgId, customerId, quotedAt } = input
	const active = selectKodyPlanRetainingSubscriptions(env, input.subscriptions)
	const subscription = active[0]
	if (!subscription || active.length !== 1 || subscription.status !== 'active')
		return null
	const owner = resolveOrgIdFromStripeMetadata(subscription.metadata)
	const item = subscription.items.data[0]
	const { stripePriceId } = resolveSubscriptionPlan(active, env)
	if (
		subscription.customer !== customerId ||
		(owner && owner !== orgId) ||
		subscription.currency !== 'usd' ||
		!subscription.latest_invoice ||
		subscription.items.has_more ||
		subscription.items.data.length !== 1 ||
		!item?.id ||
		item.price.id !== stripePriceId
	)
		return null

	const renewal = item.current_period_end ?? subscription.current_period_end
	if (!renewal) return null
	const seconds = Math.floor(quotedAt.getTime() / 1000)
	const end = Math.min(
		renewal,
		subscription.cancel_at ?? renewal,
		subscription.current_period_end ?? renewal,
	)
	// Leave a full provider timeout before the subscription can renew.
	const expiresAt = new Date(
		Math.min(quotedAt.getTime() + 300_000, (end - 15) * 1000),
	)
	if (expiresAt <= quotedAt) return null

	const page = await paidInvoicePageForSubscription(env, subscription.id)
	const invoices = page.data
	const latest = invoices[0]
	if (!latest || latest.id !== subscription.latest_invoice) return null
	const selected = selectRefundableInvoice(invoices, seconds)
	const invoice = selected?.invoice ?? latest
	if (
		(!selected && (latest.amount_paid !== 0 || page.has_more !== false)) ||
		[invoice, latest].some(
			(source) =>
				source.customer !== customerId ||
				source.status !== 'paid' ||
				(source.parent?.subscription_details?.subscription ??
					source.subscription) !== subscription.id ||
				source.currency !== 'usd' ||
				source.lines.has_more ||
				!Number.isSafeInteger(source.amount_paid) ||
				source.amount_paid < 0,
		)
	)
		return null
	const notes = await listCreditNotesForInvoice(env, invoice.id)
	if (
		notes.some((note) => note.invoice !== invoice.id || note.currency !== 'usd')
	)
		return null
	const lines = (selected?.lines ?? []).filter(
		(line) =>
			(line.parent?.subscription_item_details?.subscription_item ??
				line.subscription_item) === item.id && line.period.end === renewal,
	)
	if (selected && !lines.length) return null
	const creditCents = await previewSubscriptionValue({
		env,
		invoice,
		notes,
		nowSeconds: seconds,
		eligibleLines: lines,
	})
	if (
		creditCents === null ||
		!Number.isSafeInteger(creditCents * microUsdPerCent)
	)
		return null
	return {
		subscriptionId: subscription.id,
		invoiceId: invoice.id,
		priceId: stripePriceId,
		creditCents,
		expiresAt: expiresAt.toISOString(),
		digest: await sha256Hex(
			JSON.stringify({ subscription, latest, invoice, notes, creditCents }),
		),
	}
}
