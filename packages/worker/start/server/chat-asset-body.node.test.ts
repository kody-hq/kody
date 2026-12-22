import { expect, test, vi } from 'vitest'
import { chatAssetBody } from './chat-asset-body.ts'

type Source = Parameters<typeof chatAssetBody>[0]
type Page = NonNullable<Source['recording']>
const viewer = {} as Source['viewer']
const mediaType = 'video/webm'
const files = ['abcdef', 'ghi', 'jklmno']
const file = (index: number) => ({
	id: String(index),
	name: 'Part ' + index,
	mediaType,
	bytes: files[index]!.length,
})
function page(from: number, final: boolean, hasMore = false): Page {
	return {
		parts: [
			{
				type: 'media',
				index: from,
				attachment: file(from),
				sequence: from + 1,
				streamId: 'recording',
				mediaType,
				final: final && !hasMore,
				at: new Date(0).toISOString(),
				trust: 'untrusted',
				actor: {
					name: 'Artist',
					profile: null,
					source: 'website',
					kind: 'human',
					username: 'artist',
					id: '1',
				},
			},
		],
		bytes: 15,
		mediaType,
		final,
		hasMore,
		next: from + 1,
	}
}

function fixture() {
	const download = vi.fn<Source['room']['download']>(
		async (_, id, offset, count) => {
			// Bound each response below the requested length as happens when a
			// media read crosses the server's cap on R2 chunks per request.
			const s = files[Number(id)]!
			const bytes = s.slice(offset, offset + Math.min(2, count))
			return {
				name: file(Number(id)).name,
				bytes: s.length,
				mediaType,
				content: btoa(bytes),
				nextOffset:
					offset + bytes.length < s.length ? offset + bytes.length : null,
			}
		},
	)
	const streamParts = vi.fn<Source['room']['streamParts']>(
		async (_, _id, from) => page(from, true, from < 2),
	)
	const hasAccess = vi.fn(async () => true)
	function body(overrides: Partial<Source> = {}) {
		return new Response(
			chatAssetBody({
				viewer,
				room: { download, streamParts },
				offset: 0,
				length: 6,
				file: file(0),
				hasAccess,
				...overrides,
			}),
		)
	}
	return { body, download, streamParts, hasAccess }
}

test('a single file uses each short read’s offset and stops exactly at the requested byte', async () => {
	const { body, download } = fixture()
	expect(await body({ offset: 1, length: 4 }).text()).toBe('bcde')
	expect(
		download.mock.calls.map(([, id, start, count]) => [id, start, count]),
	).toEqual([
		['0', 1, 4],
		['0', 3, 2],
	])
})

test('a range can span three recording pages, including a skipped part', async () => {
	const { body, download } = fixture()
	const recording = page(0, true, true)
	expect(await body({ recording, offset: 5, length: 6 }).text()).toBe('fghijk')
	download.mockClear()
	expect(await body({ recording, offset: 8, length: 7 }).text()).toBe('ijklmno')
	expect(download.mock.calls[0]?.slice(1, 3)).toEqual(['1', 2])
})

test('a live recording waits across empty reads and plays through the last part', async () => {
	const { body, streamParts } = fixture()
	streamParts.mockResolvedValueOnce({ ...page(0, false), parts: [] })
	expect(await body({ recording: page(0, false) }).text()).toBe(files.join(''))
	expect(streamParts.mock.calls.map(([, , from]) => from)).toEqual([1, 1, 2])
})

test('a revoked session cannot receive a later live part', async () => {
	const { body, streamParts, download, hasAccess } = fixture()
	const now = vi.spyOn(Date, 'now').mockReturnValue(100)
	try {
		streamParts.mockImplementationOnce(async () => {
			now.mockReturnValue(10_000)
			return page(1, true)
		})
		hasAccess.mockResolvedValue(false)
		await expect(body({ recording: page(0, false) }).text()).rejects.toThrow(
			/expired/,
		)
		expect(download.mock.calls.every(([, id]) => id === '0')).toBe(true)
	} finally {
		now.mockRestore()
	}
})

test('an inconsistent chunk cursor fails the response without returning corrupted media', async () => {
	const { body, download } = fixture()
	download.mockResolvedValueOnce({
		name: 'Bad.webm',
		mediaType,
		bytes: 6,
		content: btoa('ab'),
		nextOffset: 5,
	})
	await expect(body().text()).rejects.toThrow(/incomplete/i)
})
