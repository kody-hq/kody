import { expect, test, vi } from 'vitest'
import { runInKeyedLockChain } from './keyed-lock-chain.ts'

test('a waiter whose holder request ended proceeds and later waiters stay serialized', async () => {
	const info = vi.spyOn(console, 'info').mockImplementation(() => {})
	const crossRequest = new Error(
		'This promise was created by a request that has since ended, so it can never settle.',
	)
	const endedHolderTail = Promise.reject(crossRequest)
	const locks = new Map<string, Promise<void>>([
		['user:grant', endedHolderTail],
	])
	const order: Array<string> = []
	let openFirst = () => {}
	const firstGate = new Promise<void>((resolve) => {
		openFirst = resolve
	})

	const first = runInKeyedLockChain({
		locks,
		key: 'user:grant',
		work: async () => {
			order.push('first:start')
			await firstGate
			order.push('first:end')
			return 'first'
		},
	})
	const second = runInKeyedLockChain({
		locks,
		key: 'user:grant',
		work: async () => {
			order.push('second')
			return 'second'
		},
	})
	await vi.waitFor(() => expect(order).toEqual(['first:start']))
	openFirst()

	await expect(Promise.all([first, second])).resolves.toEqual([
		'first',
		'second',
	])
	expect(order).toEqual(['first:start', 'first:end', 'second'])
	expect(locks.size).toBe(0)
	expect(info).toHaveBeenCalledWith(
		'keyed-lock-chain-previous-holder-ended',
		crossRequest,
	)
	info.mockRestore()
})
