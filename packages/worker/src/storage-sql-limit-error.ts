/**
 * Durable Object SQLite reports platform size limits as bare SQLite errors
 * (for example `string or blob too big: SQLITE_TOOBIG`). Name the limit and the
 * fix in front of the original text, which stays at the end so
 * `isUserStorageSqlCallerMessage` still classifies it as a caller error.
 */
const storageLimitExplanations = [
	{
		pattern: /string or blob too big: SQLITE_TOOBIG/,
		explanation:
			'Storage limit exceeded: one string, BLOB, or row (or one key and value together) can be at most 8 MiB. Split large data across rows or keys.',
	},
	{
		pattern: /statement too long: SQLITE_TOOBIG/,
		explanation:
			'Storage limit exceeded: one SQL statement can be at most 100,000 bytes. Pass values as bound parameters or split the write across statements.',
	},
	{
		pattern: /too many SQL variables/,
		explanation:
			'Storage limit exceeded: one SQL statement can bind at most 100 parameters. Split the write across statements, for example with sqlBatch.',
	},
]

export function explainStorageLimitError(error: unknown) {
	if (!(error instanceof Error)) return error
	const match = storageLimitExplanations.find(({ pattern }) =>
		pattern.test(error.message),
	)
	if (!match) return error
	return new Error(`${match.explanation} ${error.message}`, { cause: error })
}
