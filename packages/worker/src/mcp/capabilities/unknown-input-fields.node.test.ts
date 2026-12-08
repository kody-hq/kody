import { expect, test } from 'vitest'
import { z } from 'zod'
import {
	closestKnownInputField,
	findUnknownInputFields,
	knownInputFields,
	unknownInputFieldsMessage,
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

test('unknown fields are the keys the schema does not declare', () => {
	const known = ['status', 'limit']
	expect(findUnknownInputFields(known, { status: 'open', Limit: 5 })).toEqual([
		'Limit',
	])
	expect(findUnknownInputFields(known, { status: 'open' })).toEqual([])
	expect(findUnknownInputFields(known, undefined)).toEqual([])
	expect(findUnknownInputFields(null, { anything: 1 })).toEqual([])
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

test('the message names each unknown field, a suggestion, and the valid fields', () => {
	expect(
		unknownInputFieldsMessage(['packageId', 'colour'], ['package_id', 'limit']),
	).toBe(
		'packageId is not a parameter; did you mean package_id? colour is not a parameter. Valid fields: package_id, limit.',
	)
	expect(unknownInputFieldsMessage(['x'], [])).toBe(
		'x is not a parameter. This capability takes no fields.',
	)
})
