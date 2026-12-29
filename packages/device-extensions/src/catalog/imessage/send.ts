import type { DeviceExtensionHost, OperationReceipt } from '../../contract.ts'
import { native, object } from './core.ts'
import { validateDraft, draftId as parseDraftId } from './review.ts'
import type {
	Receipt,
	MessageDraft,
	NativeReceipt,
	SendReceipt,
} from './types.ts'

export async function send(
	host: DeviceExtensionHost,
	input: unknown,
): Promise<SendReceipt | { sent: false; dryRun: true; draft: MessageDraft }> {
	const p = object(input, ['draft', 'confirmSend'])
	if (p.confirmSend !== undefined && typeof p.confirmSend !== 'boolean')
		throw new Error('confirmSend must be a boolean.')
	const draft = await validateDraft(host, p.draft)
	if (p.confirmSend !== true) return { sent: false, dryRun: true, draft }
	const { draftId } = draft
	let existing: OperationReceipt | null
	try {
		existing = await host.claim(draftId)
	} catch {
		throw new Error(
			'Could not reserve this draft. No send was started by this call. Check its receipt before doing anything else.',
		)
	}
	if (existing) return { ...receiptOf(draftId, existing), duplicate: true }
	let result: NativeReceipt
	try {
		result = await native<NativeReceipt>(host, {
			action: 'send',
			...draft.target,
			service: draft.service,
			text: draft.text,
			thread: draft.thread,
			reviewOnMac: draft.reviewOnMac,
			expiresAt: draft.expiresAt,
		})
		if (
			!result ||
			!['recorded', 'blocked', 'cancelled', 'uncertain'].includes(
				result.status,
			) ||
			result.retrySafe !== false ||
			(result.status === 'recorded' &&
				(!Number.isSafeInteger(result.messageId) ||
					!Number.isSafeInteger(result.chatId) ||
					result.service !== draft.service ||
					result.remoteDeliveryConfirmed !== false))
		)
			throw new Error()
	} catch {
		result = {
			status: 'uncertain',
			retrySafe: false,
			issue:
				'The Mac did not return a reliable receipt. Inspect Messages before sending again.',
		}
	}
	const saved = await host.finish(draftId, result.status).catch(() => false)
	return { ...result, draftId, saved, duplicate: false }
}

function receiptOf(draftId: string, row: OperationReceipt | null): Receipt {
	return {
		draftId,
		status: row ? (row.state as Receipt['status']) : 'not-found',
		updatedAt: row ? new Date(row.updatedAt).toISOString() : null,
		retrySafe: false,
	}
}
export async function receipt(host: DeviceExtensionHost, input: unknown) {
	const id = parseDraftId(object(input, ['draftId']).draftId)
	return receiptOf(id, await host.receipt(id))
}
