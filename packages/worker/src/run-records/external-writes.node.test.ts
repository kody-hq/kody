import { expect, test } from 'vitest'
import {
	externalWriteCount,
	externalWriteFor,
	listedExternalWrites,
	markNotExternalWrite,
	withExternalWrite,
	withPreservedExternalWrites,
} from './external-writes.ts'

const now = new Date('2026-12-01T00:00:00.000Z')

function request(method: string) {
	return new Request('https://chat.example.test/messages?wait=true', {
		method,
	})
}

test('a non-idempotent request the service accepted is an external write', () => {
	expect(externalWriteFor(request('POST'), new Response('ok'), now)).toEqual({
		method: 'POST',
		target: 'https://chat.example.test/messages',
		status: 200,
		at: '2026-12-01T00:00:00.000Z',
	})
	expect(
		externalWriteFor(request('DELETE'), new Response(null, { status: 404 })),
	).toMatchObject({ method: 'DELETE', status: 404 })
})

test('reads, 429 and 5xx answers, and marked responses are not external writes', () => {
	for (const method of ['GET', 'HEAD', 'OPTIONS']) {
		expect(externalWriteFor(request(method), new Response('ok'))).toBeNull()
	}
	for (const status of [429, 500, 503]) {
		expect(
			externalWriteFor(request('POST'), new Response(null, { status })),
		).toBeNull()
	}
	expect(
		externalWriteFor(request('POST'), markNotExternalWrite(new Response('ok'))),
	).toBeNull()
})

test('recorded writes count every write, list the latest ten, and survive a finish', () => {
	const write = externalWriteFor(request('POST'), new Response('ok'), now)
	if (!write) throw new Error('expected a write')
	let metadata: Record<string, unknown> = { sourceType: 'inline' }
	for (let index = 0; index < 12; index += 1) {
		metadata = withExternalWrite(metadata, write)
	}
	expect(externalWriteCount(metadata)).toBe(12)
	expect(listedExternalWrites(metadata)).toHaveLength(10)
	expect(metadata.sourceType).toBe('inline')

	const finished = withPreservedExternalWrites({ result: 'done' }, metadata)
	expect(finished).toMatchObject({ result: 'done', side_effect_count: 12 })
	expect(withPreservedExternalWrites({ result: 'done' }, {})).toEqual({
		result: 'done',
	})
})
