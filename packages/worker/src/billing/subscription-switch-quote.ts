import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { microUsdPerCent } from '#universal/credits.ts'
import {
	resolveSubscriptionPlan,
	selectKodyPlanRetainingSubscriptions,
} from './billing-config.ts'
import { resolveOrgIdFromStripeMetadata } from './org-stripe-metadata.ts'
import {
	listCreditNotesForInvoice,
	listPaidInvoicesForSubscription,
	previewPlanTransferCreditNote,
	type StripeSubscription,
} from './stripe-client.ts'
import {
	computeMaxRefundMinor,
	computeProratedRefundMinor,
	selectRefundableInvoice,
} from './unused-subscription-value.ts'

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

	const invoices = await listPaidInvoicesForSubscription(env, subscription.id)
	const latest = invoices[0]
	if (!latest || latest.id !== subscription.latest_invoice) return null
	const selected = selectRefundableInvoice(invoices, seconds)
	const invoice = selected?.invoice ?? latest
	if (
		(!selected && latest.amount_paid !== 0) ||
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
	const prorated = lines
		.map((line) => ({
			invoiceLineItemId: line.id,
			amount: computeProratedRefundMinor({
				lineAmount: line.amount,
				periodStart: line.period.start,
				periodEnd: line.period.end,
				nowSeconds: seconds,
			}),
		}))
		.filter((line) => line.amount > 0)

	// Upgrade invoices can have a negative proration. Cap even the net
	// preview at the unused fraction of the money actually paid.
	const gross = invoice.lines.data.reduce(
		(sum, line) => sum + Math.max(0, line.amount),
		0,
	)
	const unused = prorated.reduce((sum, line) => sum + line.amount, 0)
	const cap = Math.min(
		computeMaxRefundMinor(invoice, notes),
		gross ? Math.floor((invoice.amount_paid * unused) / gross) : 0,
	)
	let creditCents = 0
	if (cap > 0) {
		const preview = await previewPlanTransferCreditNote(env, {
			invoiceId: invoice.id,
			lines: prorated,
			maxCreditMinor: cap,
		})
		if (preview.outcome !== 'previewed') return null
		creditCents = preview.total
	}
	if (!Number.isSafeInteger(creditCents * microUsdPerCent)) return null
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
