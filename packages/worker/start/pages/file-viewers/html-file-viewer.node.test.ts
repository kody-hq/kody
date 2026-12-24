import { afterEach, expect, test, vi } from 'vitest'
import {
	createHtmlPreviewAssetBudget,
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

test('holds concurrent slots across content resets and releases failed reads', async () => {
	const budget = createHtmlPreviewAssetBudget('original')
	let fail!: (error: Error) => void
	const pending = new Promise<never>((_, reject) => {
		fail = reject
	})
	const read = vi.fn(() => pending)
	const inFlight = Array.from({ length: 16 }, () => budget.read(read))
	budget.setContent('updated')
	expect(await budget.read(read)).toBeNull()
	expect(read).toHaveBeenCalledTimes(16)
	fail(new Error('Asset unavailable'))
	expect(await Promise.all(inFlight)).toEqual(
		Array.from({ length: 16 }, () => null),
	)
	expect(await budget.read(async () => sample)).toBe(sample)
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
