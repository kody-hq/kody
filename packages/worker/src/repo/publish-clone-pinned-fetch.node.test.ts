import { expect, test } from 'vitest'
import {
	buildPinnedCommitUploadPackRequest,
	createPinnedPackReader,
	packChecksumHex,
	PinnedFetchUnsupportedError,
} from './publish-clone-pinned-fetch.ts'

const encoder = new TextEncoder()
const commit = 'c'.repeat(40)

function pkt(payload: string | Uint8Array) {
	const bytes = typeof payload === 'string' ? encoder.encode(payload) : payload
	const out = new Uint8Array(bytes.byteLength + 4)
	out.set(encoder.encode((bytes.byteLength + 4).toString(16).padStart(4, '0')))
	out.set(bytes, 4)
	return out
}

function band(channel: number, data: Uint8Array) {
	const payload = new Uint8Array(data.byteLength + 1)
	payload[0] = channel
	payload.set(data, 1)
	return pkt(payload)
}

function join(parts: Array<Uint8Array>) {
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
	let offset = 0
	for (const part of parts) {
		out.set(part, offset)
		offset += part.length
	}
	return out
}

const pack = join([
	encoder.encode('PACK'),
	new Uint8Array([0, 0, 0, 2, 0, 0, 0, 0]),
	new Uint8Array(20).fill(0xab),
])

test('the request wants only the pinned commit at depth 1', () => {
	const request = new TextDecoder().decode(
		buildPinnedCommitUploadPackRequest({
			commit,
			capabilities: ['side-band-64k', 'ofs-delta'],
		}),
	)
	expect(request).toBe(
		`004awant ${commit} side-band-64k ofs-delta\n000ddeepen 1\n00000009done\n`,
	)
})

test('the reader keeps shallow lines and joins side-band pack data across chunk splits', () => {
	const reader = createPinnedPackReader()
	const response = join([
		pkt(`shallow ${commit}\n`),
		encoder.encode('0000'),
		pkt('NAK\n'),
		band(2, encoder.encode('progress')),
		band(1, pack.subarray(0, 10)),
		band(1, pack.subarray(10)),
		encoder.encode('0000'),
	])
	for (let offset = 0; offset < response.length; offset += 7) {
		reader.push(response.subarray(offset, offset + 7))
	}
	const result = reader.finish()
	expect(result.shallows).toEqual([commit])
	expect(result.pack).toEqual(pack)
	expect(packChecksumHex(result.pack)).toBe('ab'.repeat(20))
})

test.each([
	['a refused want', pkt('ERR upload-pack: not our ref\n'), 'not our ref'],
	[
		'a side-band error',
		join([pkt('NAK\n'), band(3, encoder.encode('fatal: no such object'))]),
		'fatal: no such object',
	],
	['a malformed pkt-line', encoder.encode('zzzzNAK\n'), 'malformed pkt-line'],
])(
	'%s is a pinned fetch the caller falls back from',
	(_label, body, message) => {
		const reader = createPinnedPackReader()
		expect(() => reader.push(body)).toThrow(PinnedFetchUnsupportedError)
		expect(() => createPinnedPackReader().push(body)).toThrow(message)
	},
)

test('a response without a pack is unsupported', () => {
	const reader = createPinnedPackReader()
	reader.push(pkt('NAK\n'))
	expect(() => reader.finish()).toThrow(PinnedFetchUnsupportedError)
})

test('a response cut off inside a pkt-line is unsupported', () => {
	const reader = createPinnedPackReader()
	const response = join([pkt('NAK\n'), band(1, pack)])
	reader.push(response.subarray(0, response.length - 5))
	expect(() => reader.finish()).toThrow('truncated pkt-line')
})

test.each([
	[
		'an ERR packet inside the pack stream',
		join([
			pkt('NAK\n'),
			band(1, pack),
			pkt('ERR upload-pack: aborted\n'),
			encoder.encode('0000'),
		]),
		'unexpected side-band packet',
	],
	[
		'a pack version the indexer cannot read',
		join([
			pkt('NAK\n'),
			band(
				1,
				join([
					encoder.encode('PACK'),
					new Uint8Array([0, 0, 0, 3]),
					pack.subarray(8),
				]),
			),
			encoder.encode('0000'),
		]),
		'unsupported pack version',
	],
	[
		'a response that ends between pkt-lines before the flush',
		join([pkt('NAK\n'), band(1, pack)]),
		'response ended before flush',
	],
])(
	'%s is a pinned fetch the caller falls back from',
	(_label, body, message) => {
		const reader = createPinnedPackReader()
		expect(() => {
			reader.push(body)
			reader.finish()
		}).toThrow(new PinnedFetchUnsupportedError(message))
	},
)
