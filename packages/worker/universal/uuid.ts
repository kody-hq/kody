/**
 * The same UUIDs Zod's `.uuid()` accepts. Route files run on every page, so
 * their search validation uses this instead of loading Zod.
 */
const uuidPattern =
	/^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|0{8}-0{4}-0{4}-0{4}-0{12}|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i

export function parseUuid(value: unknown) {
	return typeof value === 'string' && uuidPattern.test(value)
		? value
		: undefined
}
