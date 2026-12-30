import {
	previewPlanTransferCreditNote,
	type StripePaidInvoice,
	type StripeCreditNote,
	type StripeInvoiceLineItem,
} from './stripe-client.ts'
import {
	computeMaxRefundMinor,
	computeProratedRefundMinor,
} from './unused-subscription-value.ts'

// Shared by the migration dry run and owner quote. Prorate each eligible
// line, then cap the preview by previous credits and the unused fraction
// of the net payment (including any negative upgrade prorations).
export async function previewSubscriptionValue({
	env,
	invoice,
	notes,
	nowSeconds,
	eligibleLines = invoice.lines.data,
}: {
	env: Env
	invoice: StripePaidInvoice
	notes: ReadonlyArray<StripeCreditNote>
	nowSeconds: number
	eligibleLines?: ReadonlyArray<StripeInvoiceLineItem>
}) {
	if (
		notes.some(
			(n) =>
				n.status === 'issued' && n.metadata?.kody_free_plan_migration === '1',
		)
	)
		return 0
	// Weight each line by its own discounts. A free one-off line must
	// not dilute the subscription's share of the payment.
	function netAmount(line: StripeInvoiceLineItem) {
		const discounts =
			line.discount_amounts?.reduce(
				(sum, discount) => sum + discount.amount,
				0,
			) ?? 0
		return Math.max(0, line.amount - discounts)
	}
	const net = invoice.lines.data.reduce((sum, line) => sum + netAmount(line), 0)
	if (!net) return 0
	const lines = []
	let unused = 0
	for (const line of eligibleLines) {
		if (line.amount <= 0 || line.period.start > nowSeconds) continue
		const prorate = (lineAmount: number) =>
			computeProratedRefundMinor({
				lineAmount,
				periodStart: line.period.start,
				periodEnd: line.period.end,
				nowSeconds,
			})
		const amount = prorate(line.amount)
		if (!amount) continue
		lines.push({ invoiceLineItemId: line.id, amount })
		unused += prorate(netAmount(line))
	}
	if (!lines.length) return 0
	// Pre-payment credits already reduced amount_paid. Older notes without
	// a breakdown retain the conservative full-total deduction.
	const paidNotes = notes.map((note) => ({
		...note,
		total:
			note.post_payment_amount ?? note.total - (note.pre_payment_amount ?? 0),
	}))
	const maxRefundMinor = Math.min(
		computeMaxRefundMinor(invoice, paidNotes),
		Math.floor((invoice.amount_paid * unused) / net),
	)
	if (maxRefundMinor <= 0) return 0

	const result = await previewPlanTransferCreditNote(env, {
		invoiceId: invoice.id,
		lines,
		maxCreditMinor: maxRefundMinor,
	})
	if (result.outcome === 'nothing_to_refund') return 0
	return result.outcome === 'previewed' ? result.total : null
}
