/**
 * The same UUIDs Zod's `.uuid()` accepts. Route files run on every page, so
 * their search validation uses this instead of loading Zod.
 */
const uuidPattern =
	/^(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|0{8}-0{4}-0{4}-0{4}-0{12}|f{8}-f{4}-f{4}-f{4}-f{12})$/

export function parseUuid(value: unknown) {
	return typeof value === 'string' && uuidPattern.test(value)
		? value
		: undefined
}
