import { expect, test, vi } from 'vitest'
import { parseMobileAlert } from './mobile-alerts.ts'
vi.mock('./chat-inbox-query.ts', () => ({
	chatInboxQuery: () => ({ queryKey: ['inbox'] }),
}))
const origin = 'https://kody.codes'
const person = 'a'.repeat(64)
const room = crypto.randomUUID()
test('a foreground alert keeps its exact room and thread target without switching accounts', () => {
	const href = '/@acme/-/chat?room=' + room + '&focus=thread-5-message-9'
	const alert = parseMobileAlert(
		{
			url: href + '&authuser=' + person,
			id: 'phone-id',
			title: 'Chat',
			body: 'Message',
		},
		person,
		origin,
	)
	expect(alert).toEqual({
		id: 'phone-id',
		title: 'Chat',
		body: 'Message',
		href,
		chat: { orgSlug: 'acme', room, thread: 5, sequence: 9 },
	})
	expect(
		parseMobileAlert(
			{ url: '/account/notifications?authuser=' + person },
			person,
			origin,
		),
	).toMatchObject({ href: '/account/notifications' })
})
test('invalid, unscoped, cross-account and external alerts stay out of foreground UI', () => {
	for (const url of [
		'/account/chat',
		'/account/chat?authuser=other',
		'//example.org?authuser=' + person,
		'https://kody.codes//example.org?authuser=' + person,
		'https://[',
		'javascript:void(0)',
	]) {
		expect(parseMobileAlert({ url }, person, origin)).toBeUndefined()
	}
})
