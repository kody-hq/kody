/**
 * Reads a page-numbered server list from its first page to its last, for
 * `dataControls.exportRows`. A row that changes places while the export runs
 * can repeat on one page and push another row out of view, so a short result
 * is read once more and then refused rather than exported as complete.
 */
export async function readEveryPage<Row>(
	readPage: (page: number) => Promise<{ rows: Array<Row>; total: number }>,
	rowId: (row: Row) => string,
): Promise<Array<Row>> {
	for (let attempt = 0; attempt < 2; attempt++) {
		const found = new Map<string, Row>()
		let read = 0
		for (let page = 1; ; page++) {
			const { rows, total } = await readPage(page)
			for (const row of rows) found.set(rowId(row), row)
			read += rows.length
			if (found.size >= total) return [...found.values()]
			if (rows.length === 0 || read >= total) break
		}
	}
	throw new Error('The list changed during the export. Try again.')
}
