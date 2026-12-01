import { chunkArray } from '@kody-internal/shared/chunk.ts'

/**
 * Rows for one SELECT per chunk of `ids`, read in a single D1 round trip.
 * D1 caps a statement's bound parameters, so long `IN (...)` lists are split
 * into chunks; `db.batch` sends every chunk together instead of awaiting each.
 */
export async function allInChunks<Row, Id>(
	db: D1Database,
	ids: ReadonlyArray<Id>,
	chunkSize: number,
	statementFor: (chunk: Array<Id>) => D1PreparedStatement,
): Promise<Array<Row>> {
	const statements = chunkArray(ids, chunkSize).map(statementFor)
	if (statements.length === 0) return []
	if (statements.length === 1) {
		return (await statements[0]!.all<Row>()).results ?? []
	}
	const results = await db.batch<Row>(statements)
	return results.flatMap((result) => result.results ?? [])
}
