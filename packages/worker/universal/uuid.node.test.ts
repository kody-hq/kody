import { expect, test } from 'vitest'
import { z } from 'zod'
import { parseUuid } from './uuid.ts'

test('accepts exactly the IDs the server schemas accept', () => {
	const schema = z.string().uuid()
	const id = 'b2fda105-005a-4e2b-9f22-1513b6752da2'
	for (const value of [
		id,
		id.toUpperCase(),
		'00000000-0000-0000-0000-000000000000',
		'ffffffff-ffff-ffff-ffff-ffffffffffff',
		'FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF',
		'FFFFFFFF-ffff-ffff-ffff-ffffffffffff',
		'b2fda105-005a-0e2b-9f22-1513b6752da2',
		'b2fda105-005a-4e2b-7f22-1513b6752da2',
		` ${id}`,
		`${id}\n`,
		id.replaceAll('-', ''),
		'',
		7,
		null,
		undefined,
		[id],
	])
		expect(parseUuid(value), String(value)).toBe(schema.safeParse(value).data)
	expect(parseUuid(id)).toBe(id)
})
