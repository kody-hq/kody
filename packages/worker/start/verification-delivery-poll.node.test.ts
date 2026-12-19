import { afterEach, expect, test, vi } from 'vitest'
import { createVerificationDeliveryPoll } from './verification-delivery-poll.ts'

afterEach(() => vi.useRealTimers())

test('resend or leaving the page prevents a stale delivery response from applying', async () => {
	const poll = createVerificationDeliveryPoll()
	let resolve!: (value: string) => void
	let signal!: AbortSignal
	const old = poll.read((input) => {
		signal = input
		return new Promise<string>((done) => {
			resolve = done
		})
	})
	poll.invalidate()
	expect(signal.aborted).toBe(true)
	resolve('previous delivery failed')
	expect(await old).toEqual({ current: false })
	expect(await poll.read(async () => 'new delivery accepted')).toEqual({
		current: true,
		value: 'new delivery accepted',
	})
})

test('a transport that ignores abort does not keep the next delivery poll waiting', async () => {
	vi.useFakeTimers()
	const poll = createVerificationDeliveryPoll()
	let resolve!: (value: string) => void
	const read = new Promise<string>((done) => {
		resolve = done
	})
	const settled = vi.fn()
	const pending = poll.read(() => read).then(settled)
	await vi.advanceTimersByTimeAsync(10_000)
	expect(settled).toHaveBeenCalledWith({ current: false })
	await expect(poll.read(async () => 'new')).resolves.toEqual({
		current: true,
		value: 'new',
	})
	resolve('stale')
	await pending
	expect(settled).toHaveBeenCalledOnce()
	expect(vi.getTimerCount()).toBe(0)
})

test('a poll times out at ten seconds and a later poll can still read verification', async () => {
	vi.useFakeTimers()
	const poll = createVerificationDeliveryPoll()
	const timed = poll.read(
		(signal) =>
			new Promise<string>((resolve) =>
				signal.addEventListener('abort', () => resolve('late response')),
			),
	)
	await vi.advanceTimersByTimeAsync(10_000)
	expect(await timed).toEqual({ current: false })
	expect(await poll.read(async () => 'verified')).toEqual({
		current: true,
		value: 'verified',
	})
	expect(vi.getTimerCount()).toBe(0)
})

test('a failed navigation is retried and a completed one stops polling', async () => {
	vi.useFakeTimers()
	const poll = createVerificationDeliveryPoll()
	const read = vi.fn(async () => 'verified')
	const navigate = vi.fn(async () => 'finished' as const)
	navigate.mockRejectedValueOnce(new Error('Navigation interrupted.'))
	const stop = poll.start(read, navigate)
	await vi.advanceTimersByTimeAsync(60_000)
	expect(read).toHaveBeenCalledTimes(2)
	expect(navigate).toHaveBeenCalledTimes(2)
	expect(vi.getTimerCount()).toBe(0)
	stop()
})

test('leaving cancels both the in-flight read and the next timer', async () => {
	vi.useFakeTimers()
	const poll = createVerificationDeliveryPoll()
	const fetch = vi.fn(() => new Promise<string>(() => {}))
	const apply = vi.fn(async () => {})
	const stop = poll.start(fetch, apply)
	await vi.advanceTimersByTimeAsync(15_000)
	stop()
	await vi.advanceTimersByTimeAsync(60_000)
	expect(fetch).toHaveBeenCalledOnce()
	expect(apply).not.toHaveBeenCalled()
	expect(vi.getTimerCount()).toBe(0)
})
