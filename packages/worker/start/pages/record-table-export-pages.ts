/**
 * Reads a page-numbered server list from its first page to its last, for
 * `dataControls.exportRows`. A row that moves between pages while the export
 * runs is kept once.
 */
export async function readEveryPage<Row>(
	readPage: (page: number) => Promise<{ rows: Array<Row>; total: number }>,
	rowId: (row: Row) => string,
): Promise<Array<Row>> {
	const found = new Map<string, Row>()
	let read = 0
	for (let page = 1; ; page++) {
		const { rows, total } = await readPage(page)
		for (const row of rows) found.set(rowId(row), row)
		read += rows.length
		if (rows.length === 0 || read >= total) return [...found.values()]
	}
}
