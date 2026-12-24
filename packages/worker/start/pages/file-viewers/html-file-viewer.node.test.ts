import { afterEach, expect, test, vi } from 'vitest'
import {
	createHtmlPreviewAssetBudget,
	openHtmlPreviewExternalLink,
	readHtmlPreviewAsset,
} from './html-file-viewer.tsx'

const sample = { bytes: new ArrayBuffer(1), mediaType: 'image/png' }

afterEach(() => vi.unstubAllGlobals())

test('stops after 100 reads and allows reads after the content budget is reset', async () => {
	const budget = createHtmlPreviewAssetBudget('original')
	const read = vi.fn(async () => sample)
	for (let index = 0; index < 100; index++)
		expect(await budget.read(read)).toBe(sample)
	expect(await budget.read(read)).toBeNull()
	expect(read).toHaveBeenCalledTimes(100)
	budget.setContent('original')
	expect(await budget.read(read)).toBeNull()
	budget.setContent('updated')
	expect(await budget.read(read)).toBe(sample)
})

test('queues burst reads above 16 under the concurrency cap without dropping them', async () => {
	const budget = createHtmlPreviewAssetBudget('gallery')
	let active = 0
	let maxActive = 0
	const resolvers: Array<() => void> = []
	const read = vi.fn(
		() =>
			new Promise<typeof sample>((resolve) => {
				active++
				maxActive = Math.max(maxActive, active)
				resolvers.push(() => {
					active--
					resolve(sample)
				})
			}),
	)

	const resultsPromise = Promise.all(
		Array.from({ length: 70 }, () => budget.read(read)),
	)

	expect(read).toHaveBeenCalledTimes(16)
	expect(maxActive).toBe(16)

	while (resolvers.length > 0) {
		const next = resolvers.splice(0)
		for (const finish of next) finish()
		await Promise.resolve()
	}

	const results = await resultsPromise
	expect(read).toHaveBeenCalledTimes(70)
	expect(maxActive).toBe(16)
	expect(results).toEqual(Array.from({ length: 70 }, () => sample))
})

test('still enforces the 100-request total cap on a larger burst', async () => {
	const budget = createHtmlPreviewAssetBudget('huge-gallery')
	let active = 0
	let maxActive = 0
	const resolvers: Array<() => void> = []
	const read = vi.fn(
		() =>
			new Promise<typeof sample>((resolve) => {
				active++
				maxActive = Math.max(maxActive, active)
				resolvers.push(() => {
					active--
					resolve(sample)
				})
			}),
	)

	const resultsPromise = Promise.all(
		Array.from({ length: 120 }, () => budget.read(read)),
	)

	while (resolvers.length > 0) {
		const next = resolvers.splice(0)
		for (const finish of next) finish()
		await Promise.resolve()
	}

	const results = await resultsPromise
	expect(read).toHaveBeenCalledTimes(100)
	expect(maxActive).toBe(16)
	expect(results.slice(0, 100)).toEqual(
		Array.from({ length: 100 }, () => sample),
	)
	expect(results.slice(100)).toEqual(Array.from({ length: 20 }, () => null))
})

test('holds concurrent slots across content resets, cancels stale queued reads, and releases failed reads', async () => {
	const budget = createHtmlPreviewAssetBudget('original')
	let fail!: (error: Error) => void
	const pending = new Promise<never>((_, reject) => {
		fail = reject
	})
	const read = vi.fn(() => pending)
	const inFlight = Array.from({ length: 16 }, () => budget.read(read))
	const staleQueued = budget.read(read)
	budget.setContent('updated')
	expect(await staleQueued).toBeNull()
	const afterReset = budget.read(async () => sample)
	expect(read).toHaveBeenCalledTimes(16)
	fail(new Error('Asset unavailable'))
	expect(await Promise.all(inFlight)).toEqual(
		Array.from({ length: 16 }, () => null),
	)
	expect(await afterReset).toBe(sample)
})

test('cancels queued reads when cleared', async () => {
	const budget = createHtmlPreviewAssetBudget('original')
	let finish!: (value: typeof sample) => void
	const pending = new Promise<typeof sample>((resolve) => {
		finish = resolve
	})
	const inFlight = Array.from({ length: 16 }, () => budget.read(() => pending))
	const queuedRead = vi.fn(async () => sample)
	const queued = budget.read(queuedRead)
	budget.clear()
	expect(await queued).toBeNull()
	expect(queuedRead).not.toHaveBeenCalled()
	finish(sample)
	expect(await Promise.all(inFlight)).toEqual(
		Array.from({ length: 16 }, () => sample),
	)
})

function mockAsset(body: BodyInit | null, contentLength?: string) {
	const headers = new Headers({
		'X-Kody-File-Asset': '1',
		'Content-Type': 'image/png',
	})
	if (contentLength) headers.set('Content-Length', contentLength)
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response(body, { headers })),
	)
}

test('reads permitted asset bytes including empty files', async () => {
	mockAsset(new Uint8Array([1, 2, 3]), '3')
	expect(
		await readHtmlPreviewAsset('/file-assets/team/file', 'same-origin'),
	).toEqual({
		bytes: new Uint8Array([1, 2, 3]).buffer,
		mediaType: 'image/png',
	})
	mockAsset(null, '0')
	expect(
		await readHtmlPreviewAsset('/file-assets/team/file', 'same-origin'),
	).toEqual({
		bytes: new ArrayBuffer(0),
		mediaType: 'image/png',
	})
})

test('rejects a known oversized response and cancels oversized streams', async () => {
	const cancel = vi.fn()
	mockAsset(new ReadableStream({ cancel }), String(25 * 1024 * 1024 + 1))
	expect(
		await readHtmlPreviewAsset('/file-assets/team/file', 'same-origin'),
	).toBeNull()
	expect(cancel).toHaveBeenCalledOnce()

	mockAsset(
		new ReadableStream({
			start(controller) {
				controller.enqueue(new Uint8Array(25 * 1024 * 1024))
				controller.enqueue(new Uint8Array(1))
			},
			cancel,
		}),
	)
	expect(
		await readHtmlPreviewAsset('/file-assets/team/file', 'same-origin'),
	).toBeNull()
	expect(cancel).toHaveBeenCalledTimes(2)
})

test('opens external preview links only with user activation, http(s) URL, and noopener/noreferrer', () => {
	const open = vi.fn()
	expect(
		openHtmlPreviewExternalLink('https://example.com', {
			userActive: false,
			open,
		}),
	).toBe(false)
	expect(
		openHtmlPreviewExternalLink('javascript:alert(1)', {
			userActive: true,
			open,
		}),
	).toBe(false)
	expect(
		openHtmlPreviewExternalLink(42, {
			userActive: true,
			open,
		}),
	).toBe(false)
	expect(open).not.toHaveBeenCalled()

	expect(
		openHtmlPreviewExternalLink('https://example.com/docs', {
			userActive: true,
			open,
		}),
	).toBe(true)
	expect(open).toHaveBeenCalledWith(
		'https://example.com/docs',
		'_blank',
		'noopener,noreferrer',
	)
})
