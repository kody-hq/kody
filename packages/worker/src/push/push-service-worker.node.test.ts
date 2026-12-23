import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, test, vi } from 'vitest'

const origin = 'https://kody.codes'
const hint = 'a'.repeat(64)
const chat = '/@orbit/-/chat?room=one&focus=thread-4'
const url = `${chat}&authuser=${hint}`

type NotificationData = { url: string; action?: string }
type DisplayOptions = {
	data: NotificationData
	actions?: Array<{ action: string; title: string; icon: string }>
	icon: string
	badge: string
}

function setup(
	windows: Array<{
		url: string
		postMessage?: (data: unknown) => void
		navigate?: () => void
		focus?: () => void
	}> = [],
	maxActions = 2,
) {
	const showNotification = vi.fn(
		async (_title: string, _options: DisplayOptions) => {},
	)
	const openWindow = vi.fn()
	const handlers = new Map<string, (event: Record<string, unknown>) => void>()
	runInNewContext(
		readFileSync(new URL('../../public/push-sw.js', import.meta.url), 'utf8'),
		{
			URL,
			URLSearchParams,
			self: {
				addEventListener: handlers.set.bind(handlers),
				location: { origin },
				Notification: { maxActions },
				registration: { showNotification },
				clients: { matchAll: async () => windows, openWindow },
			},
		},
	)
	async function dispatch(name: string, event: Record<string, unknown>) {
		let pending: Promise<unknown> | undefined
		handlers.get(name)!({
			...event,
			waitUntil: (promise: Promise<unknown>) => {
				pending = promise
			},
		})
		await pending
	}
	async function push(payload: Record<string, unknown>) {
		await dispatch('push', { data: { json: () => payload } })
		return showNotification.mock.calls.at(-1)![1]
	}
	async function click(data: NotificationData, action = '') {
		const close = vi.fn()
		await dispatch('notificationclick', {
			notification: { close, data },
			action,
		})
		expect(close).toHaveBeenCalledOnce()
	}
	return { click, push, openWindow, showNotification }
}

test('only Chat tabs receive a content-free invalidation on a chat push', async () => {
	const chatWindow = vi.fn()
	const unrelated = vi.fn()
	const { push } = setup([
		{ url: origin + chat, postMessage: chatWindow },
		{ url: origin + '/settings', postMessage: unrelated },
	])
	await push({ action: 'reply', url })
	await push({ title: 'Other alert' })
	expect(chatWindow.mock.calls).toEqual([
		[{ type: 'chat-notifications-changed' }],
	])
	expect(unrelated).not.toHaveBeenCalled()
})

test.each([
	['review', 'Review approval', '/push-review.png'],
	['answer', 'Answer question', '/push-question.png'],
	['reply', 'Reply in Chat', '/push-reply.png'],
	['open', 'Open chat', '/push-chat.png'],
	['invite', 'View invitation', '/push-invite.png'],
])(
	'%s and the default click open the same scoped link',
	async (action, title, icon) => {
		const { push, click, openWindow, showNotification } = setup()
		const options = await push({
			title: 'Kody Chat',
			body: 'A new alert',
			tag: 'chat_mention:123',
			action,
			url,
			icon: 'https://other.example/icon.png',
			actions: [{ action: 'approve' }],
		})
		expect(showNotification).toHaveBeenCalledWith(
			'Kody Chat',
			expect.objectContaining({
				body: 'A new alert',
				tag: 'chat_mention:123',
				icon,
				badge: '/push-chat.png',
				actions: [
					{ action, title, icon },
					{
						action: 'manage',
						title: 'Manage notifications',
						icon: '/push-bell.png',
					},
				],
			}),
		)
		for (const button of options.actions!) {
			const asset = readFileSync(
				new URL('../../public' + button.icon, import.meta.url),
			)
			expect(asset.toString('ascii', 1, 4)).toBe('PNG')
		}
		await click(options.data)
		await click(options.data, action)
		await click(options.data, 'manage')
		expect(openWindow.mock.calls).toEqual([
			[origin + url],
			[origin + url],
			[`${origin}/account/notifications?authuser=${hint}`],
		])
	},
)

test.each([0, 1])(
	'a browser with %i buttons still has a working default click',
	async (limit) => {
		const { push, click, openWindow } = setup([], limit)
		const options = await push({ url, action: 'review' })
		expect(options.actions?.map(({ action }) => action)).toEqual(
			limit ? ['review'] : [],
		)
		await click(options.data)
		expect(openWindow).toHaveBeenCalledWith(origin + url)
	},
)

test('a matching tab still navigates through the account resolver for Chat and settings', async () => {
	const focus = vi.fn()
	const navigate = vi.fn(async () => ({ focus }))
	const { click, push, openWindow } = setup([
		{ url: origin + chat, navigate },
		{ url: origin + '/account/notifications', navigate },
	])
	const { data } = await push({ url, action: 'answer' })
	await click(data, 'answer')
	await click(data, 'manage')
	expect(navigate.mock.calls).toEqual([
		[origin + url],
		[`${origin}/account/notifications?authuser=${hint}`],
	])
	expect(focus).toHaveBeenCalledTimes(2)
	expect(openWindow).not.toHaveBeenCalled()
})

test('routes a hinted notification through the resolver in the matching tab', async () => {
	const clean = `${origin}/account?x=%20&?authuser=keep`
	const target = `${clean}&authuser=alex-example`
	const focus = vi.fn()
	const navigate = vi.fn(async () => ({ focus }))
	const { click, openWindow } = setup([{ url: clean, navigate }])
	await click({ url: target })
	expect(navigate).toHaveBeenCalledWith(target)
	expect(focus).toHaveBeenCalledOnce()
	expect(openWindow).not.toHaveBeenCalled()
})

test('a stale tab cannot bypass account resolution or strand an invitation', async () => {
	const focus = vi.fn()
	const navigate = vi.fn(async () => {
		throw new Error('Tab closed')
	})
	const target = `${origin}/@orbit/-/chat?room=one&authuser=${hint}`
	const { push, click, openWindow } = setup([{ url: target, focus, navigate }])
	const { data } = await push({ url: target, action: 'invite' })
	await click(data, 'invite')
	expect(navigate).toHaveBeenCalledWith(target)
	expect(focus).not.toHaveBeenCalled()
	expect(openWindow).toHaveBeenCalledWith(target)
})

test('ordinary notifications retain the Kody icon and focus an open page', async () => {
	const focus = vi.fn()
	const { click, push, openWindow } = setup([
		{ url: origin + '/account', focus },
	])
	const options = await push({ title: 'Kody', url: '/account' })
	expect(options.icon).toBe('/android-chrome-192x192.png')
	expect(options.actions).toBeUndefined()
	await click(options.data)
	expect(focus).toHaveBeenCalledOnce()
	expect(openWindow).not.toHaveBeenCalled()
})

test('rejects malformed or unscoped links and unsolicited buttons', async () => {
	const { push, click, openWindow } = setup()
	for (const invalid of [
		'https://[',
		'//other.example' + chat,
		'https://user@kody.codes' + chat,
		'javascript:void(0)',
		'blob:' + origin + '/id',
		'/account',
		'/@orbit/-/chat',
		url + '&room=two',
		url + '&authuser=other',
	]) {
		const { data } = await push({ url: invalid, action: 'review' })
		await click(data)
		await click(data, 'review')
		await click(data, 'manage')
	}
	const { data } = await push({ url, action: 'review' })
	await click(data, 'approve')
	await click({ url: 'https://other.example' })
	expect(openWindow).not.toHaveBeenCalled()
})
