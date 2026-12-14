import { expect, test } from 'vitest'
import { z } from 'zod'
import {
	closestKnownInputField,
	knownInputFields,
} from './unknown-input-fields.ts'

test('only an object schema that drops unknown keys reports its fields', () => {
	expect(knownInputFields(z.object({ package_id: z.string() }))).toEqual([
		'package_id',
	])
	expect(knownInputFields(z.object({ a: z.string() }).strict())).toBeNull()
	expect(
		knownInputFields(
			z.intersection(
				z.object({ org: z.string() }).refine(() => true),
				z.object({ reason: z.string(), org: z.string() }),
			),
		),
	).toEqual(['org', 'reason'])
	expect(
		knownInputFields(
			z.intersection(z.object({ a: z.string() }), z.looseObject({})),
		),
	).toBeNull()
	expect(knownInputFields(z.looseObject({ a: z.string() }))).toBeNull()
	expect(
		knownInputFields(z.object({ a: z.string() }).catchall(z.string())),
	).toBeNull()
	expect(
		knownInputFields(
			z.union([z.object({ a: z.string() }), z.object({ b: z.string() })]),
		),
	).toBeNull()
})

test('the closest known field covers case style, shared start, and typos', () => {
	const known = ['package_id', 'org', 'orgId', 'status', 'limit']
	expect(closestKnownInputField('packageId', known)).toBe('package_id')
	expect(closestKnownInputField('PACKAGE-ID', known)).toBe('package_id')
	expect(closestKnownInputField('orgSlug', known)).toBe('org')
	expect(closestKnownInputField('stat', known)).toBe('status')
	expect(closestKnownInputField('statsu', known)).toBe('status')
	expect(closestKnownInputField('review_summary', known)).toBeUndefined()
	expect(closestKnownInputField('__', known)).toBeUndefined()
})
