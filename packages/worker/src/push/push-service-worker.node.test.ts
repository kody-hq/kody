import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, test, vi } from 'vitest'

test('routes a hinted notification through the resolver in the matching tab', async () => {
	const origin = 'https://kody.codes'
	const clean = `${origin}/account?x=%20&?authuser=keep`
	const target = `${clean}&authuser=alex-example`
	const focus = vi.fn()
	const navigate = vi.fn(async () => ({ focus }))
	const openWindow = vi.fn()
	const handlers = new Map<
		string,
		(event: {
			notification: { close: () => void; data: { url: string } }
			waitUntil: (promise: Promise<unknown>) => void
		}) => void
	>()
	runInNewContext(
		readFileSync(new URL('../../public/push-sw.js', import.meta.url), 'utf8'),
		{
			URL,
			URLSearchParams,
			self: {
				addEventListener: handlers.set.bind(handlers),
				location: { origin },
				clients: {
					matchAll: async () => [{ url: clean, navigate }],
					openWindow,
				},
			},
		},
	)
	let pending: Promise<unknown> | undefined
	handlers.get('notificationclick')!({
		notification: { close: () => {}, data: { url: target } },
		waitUntil: (promise) => {
			pending = promise
		},
	})
	await pending
	expect(navigate).toHaveBeenCalledWith(target)
	expect(focus).toHaveBeenCalledOnce()
	expect(openWindow).not.toHaveBeenCalled()
})
