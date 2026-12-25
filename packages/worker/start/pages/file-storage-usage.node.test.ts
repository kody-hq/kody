import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createSettledRefresh } from './file-storage-usage.ts'

vi.mock('#start/server/files', () => ({ readFilesStorageUsage: vi.fn() }))

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

function setup() {
	const document = Object.assign(new EventTarget(), {
		visibilityState: 'visible',
	})
	const reads: Array<number> = []
	const start = Date.now()
	const settled = createSettledRefresh({
		document,
		refresh: () => void reads.push(Date.now() - start),
	})
	const show = (visibilityState: string) => {
		document.visibilityState = visibilityState
		document.dispatchEvent(new Event('visibilitychange'))
	}
	const type = async (edits: number, everyMs: number) => {
		for (let edit = 0; edit < edits; edit++) {
			settled.edited()
			await vi.advanceTimersByTimeAsync(everyMs)
		}
		return Date.now() - start - everyMs
	}
	return { settled, reads, show, type }
}

test('typing reads storage at most once per ten seconds and once more after the last edit settles', async () => {
	const { reads, type } = setup()
	const lastEdit = await type(300, 100)
	await vi.advanceTimersByTimeAsync(60_000)
	expect(reads.length).toBeLessThanOrEqual(4)
	// A room saves an edit about five seconds later, so the final read waits.
	expect(reads.at(-1)! - lastEdit).toBeGreaterThan(5_000)
	const settledReads = reads.length
	await vi.advanceTimersByTimeAsync(600_000)
	expect(reads).toHaveLength(settledReads)
})

test('a hidden page reads nothing until it is shown again', async () => {
	const { reads, show, type } = setup()
	show('hidden')
	await type(300, 100)
	await vi.advanceTimersByTimeAsync(60_000)
	expect(reads).toEqual([])
	show('visible')
	// Catches up at once, then again in case the last edit was still settling.
	expect(reads).toHaveLength(1)
	await vi.advanceTimersByTimeAsync(60_000)
	expect(reads).toHaveLength(2)
	show('hidden')
	show('visible')
	await vi.advanceTimersByTimeAsync(60_000)
	expect(reads).toHaveLength(2)
})

test('leaving the file cancels its pending read', async () => {
	const { settled, reads, show } = setup()
	settled.edited()
	settled.stop()
	show('visible')
	await vi.advanceTimersByTimeAsync(60_000)
	expect(reads).toEqual([])
})
