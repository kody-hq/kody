import { afterEach, expect, test, vi } from 'vitest'
import {
	announceAccountSwitch,
	listenForAccountChanges,
} from './account-change.ts'

afterEach(() => vi.unstubAllGlobals())

test('a second tab announcing the same switch does not interrupt the next navigation', () => {
	const messages = new EventTarget()
	const postMessage = vi.fn()
	vi.stubGlobal(
		'BroadcastChannel',
		class {
			addEventListener = messages.addEventListener.bind(messages)
			postMessage = postMessage
			close = vi.fn()
		},
	)
	const reload = vi.fn()
	const href = 'https://kody.codes/account'
	vi.stubGlobal('window', { location: { href, reload } })
	const leave = vi.fn()
	const stop = listenForAccountChanges(leave)
	try {
		announceAccountSwitch('first')
		expect(postMessage).toHaveBeenCalledOnce()
		// Both tabs loaded the same switch marker before either cleared it.
		const [notice] = postMessage.mock.calls[0]!
		messages.dispatchEvent(new MessageEvent('message', { data: notice }))
		expect(leave).not.toHaveBeenCalled()
		expect(reload).not.toHaveBeenCalled()

		messages.dispatchEvent(
			new MessageEvent('message', { data: { eventId: 'second' } }),
		)
		expect(leave).toHaveBeenCalledExactlyOnceWith({ kind: 'reload', href })
		expect(reload).toHaveBeenCalledOnce()
	} finally {
		stop()
	}
})
