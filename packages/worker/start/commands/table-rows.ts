/*
 * Row shortcuts for every `RecordTable` on the page. The focused element is the
 * only cursor, so Tab, Enter, and Shift+F10 carry on from the same row.
 */

/** What a row shortcut focuses: the record link, else its menu, else its checkbox. */
function rowControl(row: Element) {
	return (
		row.querySelector<HTMLElement>(':scope > td[data-primary] a[href]') ??
		row.querySelector<HTMLElement>(':scope > td[data-row-actions] button') ??
		row.querySelector<HTMLElement>(':scope > td[data-row-select] input:enabled')
	)
}

function currentRow() {
	const row = document.activeElement?.closest(
		'tr[data-table-row], tr[data-record-row]',
	)
	// An open record sits in a row of its own under the row it belongs to.
	return row?.hasAttribute('data-record-row') ? row.previousElementSibling : row
}

/** A modal dialog covers the tables behind it. */
function tablesCovered() {
	return Boolean(
		document.querySelector('dialog:modal, [data-modal-dialog][data-open]'),
	)
}

function usableRows(root: ParentNode) {
	return [...root.querySelectorAll('tr[data-table-row]')].filter(
		(row) => row.getClientRects().length > 0 && rowControl(row),
	)
}

/** The last row a shortcut used, to resume there if an action removes it. */
let last: { row: Element; table: Element; index: number } | undefined

function remember(row: Element) {
	const table = row.closest('[data-record-table]')
	last = table
		? { row, table, index: usableRows(table).indexOf(row) }
		: undefined
}

/** Where to land with no row focused: a removed row's place, the open record, or the top. */
function entryRow() {
	if (
		last &&
		!last.row.isConnected &&
		last.table.isConnected &&
		document.activeElement === document.body
	) {
		const rows = usableRows(last.table)
		return rows[Math.min(last.index, rows.length - 1)]
	}
	const table = document.activeElement?.closest('[data-record-table]')
	const rows = usableRows(table ?? document)
	return rows.find((row) => row.hasAttribute('data-selected')) ?? rows[0]
}

export function moveTableRow(step: 1 | -1) {
	if (tablesCovered()) return
	const current = currentRow()
	let next: Element | undefined
	if (current) {
		const rows = usableRows(document)
		const index = rows.indexOf(current)
		next = index < 0 ? undefined : rows[index + step]
	} else {
		next = entryRow()
	}
	if (!next) return
	rowControl(next)?.focus({ preventScroll: true })
	next.scrollIntoView({ block: 'nearest', inline: 'nearest' })
	remember(next)
}

export function toggleTableRow() {
	if (tablesCovered()) return
	currentRow()
		?.querySelector<HTMLElement>(':scope > td[data-row-select] input:enabled')
		?.click()
}

export function openTableRowMenu() {
	if (tablesCovered()) return
	const row = currentRow()
	if (!row) return
	remember(row)
	row
		.querySelector<HTMLElement>(':scope > td[data-row-actions] button')
		?.click()
}
