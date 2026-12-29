import type { DeviceExtensionHost } from '../../contract.ts'
import { fingerprint, integer, native, object, text } from './core.ts'
import { service } from './filters.ts'
import type { MessageDraft, Target, ThreadSnapshot } from './types.ts'

const lifetime = 30 * 60 * 1000
const fields = ['target', 'text', 'service', 'reviewOnMac']

export function draftId(raw: unknown): string {
	if (
		typeof raw !== 'string' ||
		!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
			raw,
		)
	)
		throw new Error('Use the draftId from a prepared draft.')
	return raw
}

function target(raw: unknown): Target {
	const p = object(raw, ['recipient', 'chatId', 'expectedLastMessageId'])
	if ('recipient' in p === 'chatId' in p)
		throw new Error('Choose exactly one target, recipient or chatId.')
	if ('chatId' in p) {
		const chatId = integer(p.chatId, 'chatId')
		return p.expectedLastMessageId === undefined
			? { chatId }
			: {
					chatId,
					expectedLastMessageId: integer(
						p.expectedLastMessageId,
						'expectedLastMessageId',
					),
				}
	}
	if ('expectedLastMessageId' in p)
		throw new Error('expectedLastMessageId needs a chatId.')
	const recipient = text(p.recipient, 'recipient', 254)
	if (
		!/^\+[1-9]\d{6,14}$/.test(recipient) &&
		!/^[a-zA-Z0-9.!#$%&'*+/=?^_{}|~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(
			recipient,
		)
	)
		throw new Error(
			'Use an exact E.164 phone number or an iMessage email address.',
		)
	return { recipient }
}

function details(p: Record<string, unknown>) {
	const to = target(p.target)
	const body = text(p.text, 'text', 8000)
	if (/[\uD800-\uDFFF]/u.test(body))
		throw new Error('The message contains incomplete Unicode text.')
	const via = service(p.service === undefined ? 'iMessage' : p.service)
	if (via !== 'iMessage' && !to.chatId)
		throw new Error(
			'SMS and RCS require an existing chatId with verified participants.',
		)
	if (p.reviewOnMac !== undefined && typeof p.reviewOnMac !== 'boolean')
		throw new Error('reviewOnMac must be a boolean.')
	return {
		target: to,
		text: body,
		service: via,
		reviewOnMac: p.reviewOnMac === true,
	}
}

function snapshot(raw: unknown): ThreadSnapshot {
	const r = object(raw, [
		'guid',
		'kind',
		'participants',
		'lastMessageId',
		'lastMessageGuid',
	])
	if (
		(r.kind !== 'direct' && r.kind !== 'group') ||
		!Array.isArray(r.participants) ||
		(r.kind === 'direct'
			? r.participants.length !== 1
			: r.participants.length < 2) ||
		(r.lastMessageId === null) !== (r.lastMessageGuid === null)
	)
		throw new Error(
			'The participants or last message could not be verified. Check Messages.',
		)
	return {
		guid: text(r.guid, 'guid', 1024),
		kind: r.kind,
		participants: r.participants.map((a) => text(a, 'participant', 254)),
		lastMessageId:
			r.lastMessageId === null
				? null
				: integer(r.lastMessageId, 'lastMessageId'),
		lastMessageGuid:
			r.lastMessageGuid === null
				? null
				: text(r.lastMessageGuid, 'lastMessageGuid', 1024),
	}
}

export async function draft(
	host: DeviceExtensionHost,
	raw: unknown,
): Promise<MessageDraft> {
	const intent = details(object(raw, fields))
	// Only send addressing information to the Mac to preview an existing chat.
	const thread = intent.target.chatId
		? snapshot(
				await native(host, {
					action: 'thread',
					...intent.target,
					service: intent.service,
				}),
			)
		: null
	const review = {
		...intent,
		thread,
		draftId: crypto.randomUUID(),
		expiresAt: new Date(Date.now() + lifetime).toISOString(),
	}
	return { ...review, digest: await host.sign(await fingerprint(review)) }
}

export async function validateDraft(
	host: DeviceExtensionHost,
	raw: unknown,
): Promise<MessageDraft> {
	const p = object(raw, [...fields, 'draftId', 'expiresAt', 'thread', 'digest'])
	const changed = new Error(
		'The draft changed. Prepare and review a new draft before sending.',
	)
	if (p.service === undefined || p.reviewOnMac === undefined) throw changed
	const intent = details(p)
	if (!intent.target.chatId && p.thread !== null) throw changed
	const thread = intent.target.chatId ? snapshot(p.thread) : null
	const review = {
		...intent,
		thread,
		draftId: draftId(p.draftId),
		expiresAt: text(p.expiresAt, 'expiresAt', 30),
	}
	const digest = p.digest
	if (
		typeof digest !== 'string' ||
		!(await host.verify(await fingerprint(review), digest))
	)
		throw changed
	const expires = Date.parse(review.expiresAt)
	if (
		!Number.isFinite(expires) ||
		expires <= Date.now() ||
		expires > Date.now() + lifetime
	)
		throw new Error('The draft expired. Prepare and review a new draft.')
	return { ...review, digest }
}
