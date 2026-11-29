/**
 * Unknown top-level input fields on a capability call. A plain Zod object
 * drops keys it does not know, so a misspelled or camelCase filter looks
 * accepted and never applies (kody-hq/kody#4337). This names each unknown
 * field and the closest known one.
 */
import { isRecord } from '@kody-internal/shared/is-record.ts'
import { z } from 'zod'
import type { CapabilitySchemaDefinition } from './types.ts'

/**
 * The fields of a Zod object schema that drops unknown keys (or of an
 * intersection of such objects), or null for any other schema (strict and
 * passthrough objects decide for themselves).
 */
export function knownInputFields(
	schema: CapabilitySchemaDefinition,
): Array<string> | null {
	if (schema instanceof z.ZodIntersection) {
		const { left, right } = schema._zod.def
		const leftFields = knownInputFields(left as z.ZodType)
		const rightFields = knownInputFields(right as z.ZodType)
		if (!leftFields || !rightFields) return null
		return [...new Set([...leftFields, ...rightFields])]
	}
	if (!(schema instanceof z.ZodObject)) return null
	const { shape, catchall } = schema._zod.def
	if (catchall) return null
	return Object.keys(shape)
}

export function findUnknownInputFields(
	knownFields: ReadonlyArray<string> | null,
	args: unknown,
) {
	if (!knownFields || !isRecord(args)) return []
	const known = new Set(knownFields)
	return Object.keys(args).filter((key) => !known.has(key))
}

/** Lowercase letters and digits only, so `packageId` matches `package_id`. */
function comparableFieldName(name: string) {
	return name.replace(/[^A-Za-z0-9]/g, '').toLowerCase()
}

function editDistance(left: string, right: string) {
	let previous = Array.from({ length: right.length + 1 }, (_, index) => index)
	for (let row = 1; row <= left.length; row += 1) {
		const current = [row]
		for (let column = 1; column <= right.length; column += 1) {
			current[column] = Math.min(
				(previous[column] ?? 0) + 1,
				(current[column - 1] ?? 0) + 1,
				(previous[column - 1] ?? 0) +
					(left[row - 1] === right[column - 1] ? 0 : 1),
			)
		}
		previous = current
	}
	return previous[right.length] ?? 0
}

/**
 * The known field closest to `field`: the same name in another case style,
 * then a known field `field` starts with (or the reverse), then a near
 * spelling. Undefined when nothing is close.
 */
export function closestKnownInputField(
	field: string,
	knownFields: ReadonlyArray<string>,
) {
	const wanted = comparableFieldName(field)
	if (!wanted) return undefined
	const candidates = knownFields.map((name) => ({
		name,
		comparable: comparableFieldName(name),
	}))
	const sameName = candidates.find((entry) => entry.comparable === wanted)
	if (sameName) return sameName.name
	const sharedStart = candidates
		.filter(
			(entry) =>
				entry.comparable.length >= 3 &&
				(wanted.startsWith(entry.comparable) ||
					entry.comparable.startsWith(wanted)),
		)
		.sort((left, right) => right.comparable.length - left.comparable.length)[0]
	if (sharedStart) return sharedStart.name
	let closest: { name: string; distance: number } | undefined
	for (const entry of candidates) {
		const distance = editDistance(wanted, entry.comparable)
		if (!closest || distance < closest.distance) {
			closest = { name: entry.name, distance }
		}
	}
	const maxDistance = Math.max(1, Math.floor(wanted.length / 3))
	return closest && closest.distance <= maxDistance ? closest.name : undefined
}

export function unknownInputFieldsMessage(
	unknownFields: ReadonlyArray<string>,
	knownFields: ReadonlyArray<string>,
) {
	const problems = unknownFields.map((field) => {
		const suggestion = closestKnownInputField(field, knownFields)
		return suggestion
			? `${field} is not a parameter; did you mean ${suggestion}?`
			: `${field} is not a parameter.`
	})
	return [
		...problems,
		knownFields.length > 0
			? `Valid fields: ${knownFields.join(', ')}.`
			: 'This capability takes no fields.',
	].join(' ')
}
