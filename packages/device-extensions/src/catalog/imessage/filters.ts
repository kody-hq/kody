import type { DeviceExtensionHost } from '../../contract.ts'
import { fingerprint, integer, native, object, text } from './core.ts'
import type { Service } from './types.ts'

export function service(value: unknown): Service {
	if (value !== 'iMessage' && value !== 'SMS' && value !== 'RCS')
		throw new Error('service must be iMessage, SMS, or RCS.')
	return value
}

export function address(value: string): boolean {
	return (
		(/^\+?[\d().\- ]+$/.test(value) &&
			/^\d{3,20}$/.test(value.replace(/[()+. -]/g, ''))) ||
		/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(value)
	)
}

function person(value: unknown) {
	const s = text(value, 'person', 254).trim()
	if (address(s)) return { handle: s }
	if (s.includes('@') || !/\p{L}/u.test(s) || /[\r\n]/.test(s))
		throw new Error(
			'Use a contact name, a full phone number, or an email for person.',
		)
	return { name: s }
}

// Preserve all nine digits for Apple's nanosecond dates. Date.parse alone
// accepts calendar overflows and rounds away sub-millisecond differences.
export function appleTime(raw: unknown, field: string): string {
	const s = text(raw, field, 40)
	const parts =
		/^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d)(?:\.(\d{1,9}))?)?(Z|[+-]\d\d:\d\d)$/.exec(
			s,
		)
	const invalid = () =>
		new Error(field + ' must be a valid ISO date with a timezone.')
	if (!parts) throw invalid()
	const [, y, m, d, h, min, sec = '00', fraction = '', zone] = parts
	const date = [y, m, d].join('-')
	const midnight = Date.parse(date + 'T00:00:00Z')
	if (
		!Number.isFinite(midnight) ||
		new Date(midnight).toISOString().slice(0, 10) !== date ||
		Number(h) > 23 ||
		Number(min) > 59 ||
		Number(sec) > 59
	)
		throw invalid()
	const ms = Date.parse(date + 'T' + h + ':' + min + ':' + sec + zone)
	if (!Number.isFinite(ms)) throw invalid()
	const ns =
		BigInt(ms - 978307200000) * 1000000n + BigInt(fraction.padEnd(9, '0'))
	if (ns < -9223372036854775808n || ns > 9223372036854775807n) throw invalid()
	return ns.toString()
}

function shared(
	p: Record<string, unknown>,
	list: boolean,
	defaultLimit: number,
) {
	const out: Record<string, unknown> = {
		limit: integer(p.limit, 'limit', defaultLimit, 50),
	}
	if (p.service !== undefined) out.service = service(p.service)
	if (p.person !== undefined) out.person = person(p.person)
	if (
		p.scope !== undefined &&
		p.scope !== 'all' &&
		p.scope !== 'direct' &&
		p.scope !== 'group'
	)
		throw new Error('scope must be direct, group, or all.')
	out.scope = p.scope ?? (out.person ? 'direct' : 'all')
	const order = p.order === undefined ? (list ? 'activity' : 'time') : p.order
	if (
		list
			? order !== 'activity' && order !== 'created'
			: order !== 'time' && order !== 'stored'
	)
		throw new Error(
			list
				? 'order must be activity or created.'
				: 'order must be time or stored.',
		)
	out.order = order
	const key = list ? 'beforeChatId' : 'beforeMessageId'
	if (p[key] !== undefined) out[key] = integer(p[key], key)
	if (p.cursor !== undefined) {
		if (p[key] !== undefined)
			throw new Error('Use cursor or ' + key + ', not both.')
		const match =
			/^(activity|created|time|stored):(-?\d{1,19}):([1-9]\d{0,15}):(\d{1,16}):([a-f0-9]{64})$/.exec(
				text(p.cursor, 'cursor', 140),
			)
		if (
			!match ||
			match[1] !== order ||
			!Number.isSafeInteger(Number(match[3])) ||
			!Number.isSafeInteger(Number(match[4]))
		)
			throw new Error('Invalid cursor. Keep the same order and filters.')
		out.anchor = {
			at: match[2],
			id: Number(match[3]),
			ceiling: Number(match[4]),
		}
		out.checksum = match[5]
	}
	for (const key of [
		'fromMe',
		'unreadOnly',
		'includeReactions',
		'hasAttachments',
		'lastFromMe',
	]) {
		if (p[key] !== undefined) {
			if (typeof p[key] !== 'boolean')
				throw new Error(key + ' must be a boolean.')
			out[key] = p[key]
		}
	}
	return out
}

const commonKeys = [
	'limit',
	'cursor',
	'service',
	'person',
	'scope',
	'order',
	'unreadOnly',
]
export function conversationsInput(raw: unknown) {
	const p = object(raw, [
		...commonKeys,
		'beforeChatId',
		'participant',
		'title',
		'lastFromMe',
	])
	const out = shared(p, true, 20)
	if (p.participant !== undefined) {
		if (p.person !== undefined) throw new Error('Choose person or participant.')
		const s = text(p.participant, 'participant', 254).trim()
		if (!address(s))
			throw new Error(
				'Use person for a contact name, or participant for a phone or email.',
			)
		out.participant = s
	}
	if (p.title !== undefined) out.title = text(p.title, 'title', 254)
	return out
}
export function messageInput(
	raw: unknown,
	action: 'messages' | 'latest' | 'search',
) {
	const p = object(raw, [
		...commonKeys,
		'chatId',
		'beforeMessageId',
		'fromMe',
		'after',
		'before',
		'hasAttachments',
		'includeReactions',
		...(action === 'messages' ? [] : ['query', 'scanLimit']),
	])
	const out = shared(p, false, action === 'latest' ? 1 : 20)
	if (action === 'messages' || p.chatId !== undefined)
		out.chatId = integer(p.chatId, 'chatId')
	if (action === 'latest') {
		if (out.chatId === undefined && !out.person)
			throw new Error('Choose a person or chatId.')
		if (out.fromMe === undefined) out.fromMe = false
		if (out.includeReactions === undefined) out.includeReactions = false
	}
	if (out.fromMe === true && out.unreadOnly)
		throw new Error('Unread messages are incoming.')
	if (action === 'search' || p.query !== undefined)
		out.query = text(p.query, 'query', 500)
	if (p.after !== undefined) out.afterNs = appleTime(p.after, 'after')
	if (p.before !== undefined) out.beforeNs = appleTime(p.before, 'before')
	if (
		out.afterNs &&
		out.beforeNs &&
		BigInt(String(out.afterNs)) >= BigInt(String(out.beforeNs))
	)
		throw new Error('after must be earlier than before.')
	out.scanLimit =
		out.query || p.scanLimit !== undefined
			? integer(p.scanLimit, 'scanLimit', 100, 200)
			: out.limit
	return out
}

// Bind continuations to the original query. In particular, omitting person
// or chatId on a later page must never turn a narrow read into a global one.
// Page size may change. The checksum detects mistakes, it is not a secret.
export async function page<T extends { nextCursor: string | null }>(
	host: DeviceExtensionHost,
	action: 'conversations' | 'search' | 'messages' | 'latest',
	options: Record<string, unknown>,
): Promise<T> {
	const { checksum, ...input } = options
	// Explicit and default filters can be inserted in different orders.
	const filters = Object.keys(input)
		.filter(
			(k) =>
				![
					'limit',
					'scanLimit',
					'beforeChatId',
					'beforeMessageId',
					'anchor',
				].includes(k),
		)
		.sort()
		.map((key) => [key, input[key]])
	const tag = (position: string) =>
		fingerprint([host.contextId, action, filters, position])
	if (input.anchor) {
		const pos = input.anchor as { at: string; id: number; ceiling: number }
		const position = [input.order, pos.at, pos.id, pos.ceiling].join(':')
		if (checksum !== (await tag(position)))
			throw new Error(
				'The cursor does not match this request. Repeat the original filters.',
			)
	}
	const result = await native<T>(host, {
		action: action === 'latest' ? 'messages' : action,
		...input,
	})
	if (result.nextCursor)
		result.nextCursor += ':' + (await tag(result.nextCursor))
	return result
}
