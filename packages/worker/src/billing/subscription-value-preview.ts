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
	const gross = invoice.lines.data.reduce(
		(sum, l) => sum + Math.max(0, l.amount),
		0,
	)
	const lines = eligibleLines
		.filter((l) => l.amount > 0 && l.period.start <= nowSeconds)
		.map((l) => ({
			invoiceLineItemId: l.id,
			amount: computeProratedRefundMinor({
				lineAmount: l.amount,
				periodStart: l.period.start,
				periodEnd: l.period.end,
				nowSeconds,
			}),
		}))
		.filter((l) => l.amount > 0)
	if (!lines.length) return 0
	const unused = lines.reduce((sum, l) => sum + l.amount, 0)
	const maxRefundMinor = Math.min(
		computeMaxRefundMinor(invoice, notes),
		Math.floor((invoice.amount_paid * unused) / gross),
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
