import { expect, test, vi } from 'vitest'
import { runInKeyedLockChain } from './keyed-lock-chain.ts'

const crossRequest = new Error(
	'This promise was created by a request that has since ended, so it can never settle.',
)

function gate() {
	let open = () => {}
	const opened = new Promise<void>((resolve) => {
		open = resolve
	})
	return { open, opened }
}

// The runtime rejects an ended request's pending promise for other requests.
function endedRequestEntrant(): Promise<void> {
	const entrant = Promise.reject(crossRequest)
	entrant.catch(() => {})
	return entrant
}

test('waiters skip an entrant whose request ended and stay serialized', async () => {
	const info = vi.spyOn(console, 'info').mockImplementation(() => {})
	const locks = new Map<string, Set<Promise<void>>>([
		['user:grant', new Set([endedRequestEntrant()])],
	])
	const order: Array<string> = []
	const firstHeld = gate()
	const run = (name: string, held?: Promise<void>) =>
		runInKeyedLockChain({
			locks,
			key: 'user:grant',
			work: async () => {
				order.push(`${name}:start`)
				await held
				order.push(`${name}:end`)
				return name
			},
		})

	const first = run('first', firstHeld.opened)
	const second = run('second')
	await vi.waitFor(() => expect(order).toEqual(['first:start']))
	firstHeld.open()

	await expect(Promise.all([first, second])).resolves.toEqual([
		'first',
		'second',
	])
	expect(order).toEqual([
		'first:start',
		'first:end',
		'second:start',
		'second:end',
	])
	expect(locks.size).toBe(0)
	expect(info).toHaveBeenCalledWith(
		'keyed-lock-chain-entrant-request-ended',
		crossRequest,
	)
	info.mockRestore()
})

test('a waiter whose request ended does not let later waiters pass a live holder', async () => {
	const info = vi.spyOn(console, 'info').mockImplementation(() => {})
	const locks = new Map<string, Set<Promise<void>>>()
	const order: Array<string> = []
	const holderHeld = gate()
	const holderEntered = gate()
	const holder = runInKeyedLockChain({
		locks,
		key: 'user:grant',
		work: async () => {
			holderEntered.open()
			await holderHeld.opened
			order.push('holder:end')
		},
	})
	await holderEntered.opened
	locks.get('user:grant')?.add(endedRequestEntrant())

	const later = runInKeyedLockChain({
		locks,
		key: 'user:grant',
		work: async () => {
			order.push('later')
		},
	})
	await new Promise((resolve) => setTimeout(resolve, 10))
	expect(order).toEqual([])
	holderHeld.open()
	await Promise.all([holder, later])
	expect(order).toEqual(['holder:end', 'later'])
	expect(locks.size).toBe(0)
	info.mockRestore()
})
