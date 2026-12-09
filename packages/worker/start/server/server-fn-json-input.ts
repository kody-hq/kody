import { z } from 'zod'

/**
 * Server-function input is Seroval-deserialized, so a loose `z.unknown()` can
 * carry functions, promises or plugin proxies. A callable `then` on the
 * validator result is invoked by promise assimilation before the handler runs.
 * This schema accepts plain JSON data (plus `undefined`) only. Seroval can also
 * share or cycle object references, so each object may appear once: the walk
 * stays linear in the payload size.
 */
type ServerFnJsonValue =
	| string
	| number
	| boolean
	| null
	| undefined
	| Array<ServerFnJsonValue>
	| { [key: string]: ServerFnJsonValue }

function isPlainContainer(value: object) {
	const prototype = Object.getPrototypeOf(value)
	return Array.isArray(value)
		? prototype === Array.prototype
		: prototype === Object.prototype || prototype === null
}

function isServerFnJsonRecord(
	input: unknown,
): input is Record<string, ServerFnJsonValue> {
	if (typeof input !== 'object' || input === null || Array.isArray(input)) {
		return false
	}
	const seen = new Set<object>()
	const pending: Array<unknown> = [input]
	while (pending.length > 0) {
		const value = pending.pop()
		if (value === null || value === undefined) continue
		switch (typeof value) {
			case 'string':
			case 'boolean':
				continue
			case 'number':
				if (!Number.isFinite(value)) return false
				continue
			case 'object':
				if (seen.has(value) || !isPlainContainer(value)) return false
				seen.add(value)
				pending.push(...Object.values(value))
				continue
			default:
				return false
		}
	}
	return true
}

export const serverFnJsonRecord = z.custom<Record<string, ServerFnJsonValue>>(
	isServerFnJsonRecord,
	'Expected a plain JSON object.',
)
