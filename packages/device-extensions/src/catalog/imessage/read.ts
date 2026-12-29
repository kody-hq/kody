import type { DeviceExtensionHost } from '../../contract.ts'
import { native, object, integer, text } from './core.ts'
import { address, conversationsInput, messageInput, page } from './filters.ts'
import type {
	Status,
	ConversationPage,
	MessagePage,
	ContactPage,
	ContextPage,
} from './types.ts'
export async function status(host: DeviceExtensionHost, input: unknown) {
	object(input, [])
	const result = await native<Status>(host, { action: 'status' })
	// Summarize each permission independently. A Mac can read history
	// without being able to resolve names or control Messages.
	return {
		...result,
		checks: [
			{ label: 'History', value: result.readable ? 'Readable' : 'No access' },
			{
				label: 'Contacts',
				value:
					result.contacts.authorization === 'limited'
						? 'Limited'
						: result.contacts.readable
							? 'Readable'
							: 'No access',
			},
			{
				label: 'Sending',
				value:
					result.automation === 'authorized'
						? 'Allowed'
						: result.automation === 'denied'
							? 'Blocked'
							: 'Unverified',
			},
		],
	}
}

export async function contacts(
	host: DeviceExtensionHost,
	input: unknown,
): Promise<ContactPage> {
	const p = object(input, ['query', 'handle', 'limit', 'requestAccess'])
	const byHandle = 'handle' in p
	if ('query' in p === byHandle)
		throw new Error(
			'Choose exactly one of query (name) or handle (phone/email).',
		)
	if (p.requestAccess !== undefined && typeof p.requestAccess !== 'boolean')
		throw new Error('requestAccess must be a boolean.')
	if (byHandle && !address(text(p.handle, 'handle', 254).trim()))
		throw new Error('Use a phone number or email for handle.')
	return native<ContactPage>(host, {
		action: 'contacts',
		...(p.query !== undefined
			? { query: text(p.query, 'query', 200) }
			: { handle: text(p.handle, 'handle', 254).trim() }),
		limit: integer(p.limit, 'limit', 20, 50),
		requestAccess: p.requestAccess === true,
	})
}

export async function conversations(
	host: DeviceExtensionHost,
	input: unknown,
): Promise<ConversationPage> {
	return page<ConversationPage>(
		host,
		'conversations',
		conversationsInput(input),
	)
}

export async function latest(
	host: DeviceExtensionHost,
	input: unknown,
): Promise<MessagePage> {
	return page<MessagePage>(host, 'latest', messageInput(input, 'latest'))
}

export async function messages(
	host: DeviceExtensionHost,
	input: unknown,
): Promise<MessagePage> {
	return page<MessagePage>(host, 'messages', messageInput(input, 'messages'))
}

export async function search(
	host: DeviceExtensionHost,
	input: unknown,
): Promise<MessagePage> {
	return page<MessagePage>(host, 'search', messageInput(input, 'search'))
}

export async function context(
	host: DeviceExtensionHost,
	input: unknown,
): Promise<ContextPage> {
	const p = object(input, ['chatId', 'messageId', 'earlier', 'later'])
	const count = (key: string) =>
		p[key] === 0 ? 0 : integer(p[key], key, 2, 15)
	return native<ContextPage>(host, {
		action: 'context',
		chatId: integer(p.chatId, 'chatId'),
		messageId: integer(p.messageId, 'messageId'),
		earlier: count('earlier'),
		later: count('later'),
	})
}
