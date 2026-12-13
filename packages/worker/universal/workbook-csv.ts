import {
	detectWorkbookSeparator,
	parseCsvPreview,
	parseDelimitedPreview,
} from './csv-preview.ts'
import {
	appendWorkbookLines,
	applyWorkbookCellUpdate,
	assertWorkbookDropdownValues,
	assertWorkbookMergeUpdates,
	resolveWorkbookMerges,
	type summarizeWorkbookPivot,
	workbookPivotValues,
	workbookEnteredValue,
	workbookPivotRowLabel,
	workbookPivotRowDisplayLabels,
	workbookPivotRowHeadings,
	workbookPivotValueHeading,
	workbookPivotDisplayValue,
	type WorkbookPivot,
	type WorkbookCellUpdate,
	type WorkspaceWorkbook,
} from './workspace-workbook.ts'

type Sheet = WorkspaceWorkbook['sheets'][number]
type CellValue = Pick<Sheet['cells'][string], 'input' | 'format'>

export function isWorkbookIdentifierText(input: string) {
	return /^(?:0[0-9]+|[0-9]{16,})$/.test(input)
}

export function workbookDelimitedCellValue(
	input: string,
	previous?: Pick<Sheet['cells'][string], 'format' | 'numberFormatCode'>,
	options?: { plainText?: boolean; valuesOnly?: boolean },
): CellValue {
	if (
		options?.plainText ||
		(options?.valuesOnly && input.startsWith('=')) ||
		(!previous?.format && isWorkbookIdentifierText(input))
	)
		return { input, format: 'text' }
	return options?.valuesOnly ? { input } : workbookEnteredValue(input, previous)
}

export function splitWorkbookText(
	sheet: Sheet,
	{ top, bottom, left }: { top: number; bottom: number; left: number },
	separator?: string,
	isSpill?: (key: string) => boolean,
): Array<WorkbookCellUpdate> | undefined {
	const sources = sheet.rows.slice(top, bottom + 1).flatMap((row) => {
		const cell = sheet.cells[row + ':' + sheet.columns[left]]
		if (
			!cell?.input ||
			cell.checkbox ||
			(cell.input.startsWith('=') && cell.format !== 'text')
		)
			return []
		return [{ row, input: cell.input }]
	})
	separator ??= detectWorkbookSeparator(sources.map(({ input }) => input))
	if (!separator) return undefined
	const updates: Array<WorkbookCellUpdate> = []
	for (const { row, input: source } of sources) {
		if (!source.includes(separator)) continue
		const parsed = parseDelimitedPreview(source, separator)
		if (!parsed || parsed.length !== 1)
			throw new Error('Each cell needs one row of delimited text.')
		const fields = parsed[0]!
		if (fields.length < 2) continue
		if (left + fields.length > sheet.columns.length)
			throw new Error('Add columns to the right before splitting this text.')
		for (const [offset, input] of fields.entries()) {
			const key = row + ':' + sheet.columns[left + offset]
			if (isSpill?.(key))
				throw new Error('Choose a range without array formula results.')
			if (offset && (sheet.cells[key]?.input || sheet.cells[key]?.checkbox))
				throw new Error(
					'Clear the occupied cells to the right before splitting text.',
				)
			updates.push({
				key,
				input,
				...(input.startsWith('=') ? { format: 'text' } : {}),
			})
		}
	}
	return updates
}

export function workbookSheetFromDelimitedText(
	content: string,
	name: string,
	delimiter: 'auto' | 'comma' | 'tab' | 'semicolon' = 'auto',
): Sheet {
	const values = readWorkbookDelimitedRows(content, delimiter)
	return workbookSheetFromDelimitedRows(values, name)
}

export function readWorkbookDelimitedRows(
	content: string,
	delimiter: 'auto' | 'comma' | 'tab' | 'semicolon' = 'auto',
) {
	let values = parseCsvPreview(
		content,
		delimiter === 'auto' ? 'comma' : delimiter,
	)
	if (delimiter === 'auto' && !hasConsistentColumns(values)) {
		for (const candidate of ['semicolon', 'tab'] as const) {
			const parsed = parseCsvPreview(content, candidate)
			if (!hasConsistentColumns(parsed)) continue
			values = parsed
			break
		}
	}
	if (!values) throw new Error('The file contains an invalid quoted field.')
	return values
}

function hasConsistentColumns(rows: Array<Array<string>> | null): boolean {
	if (!rows) return false
	const nonblank = rows.filter((row) => row.length > 1 || row[0] !== '')
	const width = nonblank[0]?.length ?? 0
	return width > 1 && nonblank.every((row) => row.length === width)
}

export function workbookSheetFromRows(
	values: Array<Array<string | CellValue>>,
	name: string,
	options?: {
		formulaLikeText?: boolean
		lineId?: (axis: 'rows' | 'columns', index: number) => string
		sheetId?: string
	},
): Sheet {
	const width = values.reduce((max, row) => Math.max(max, row.length), 1)
	if (values.length > 1000 || width > 100 || values.length * width > 10000)
		throw new Error('This sheet is too large for the workbook editor.')
	const lineId = options?.lineId ?? (() => crypto.randomUUID())
	const rows = Array.from({ length: Math.max(1, values.length) }, (_, index) =>
		lineId('rows', index),
	)
	const columns = Array.from({ length: width }, (_, index) =>
		lineId('columns', index),
	)
	const cells: Sheet['cells'] = {}
	values.forEach((row, rowIndex) =>
		row.forEach((value, columnIndex) => {
			const { input, format } =
				typeof value === 'string' ? { input: value, format: undefined } : value
			if (input !== '')
				cells[rows[rowIndex] + ':' + columns[columnIndex]] = {
					input,
					...(format
						? { format }
						: options?.formulaLikeText && input.startsWith('=')
							? { format: 'text' }
							: {}),
				}
		}),
	)
	return {
		id: options?.sheetId ?? crypto.randomUUID(),
		name,
		rows,
		columns,
		cells,
	}
}

export function workbookSheetFromDelimitedRows(
	values: Array<Array<string>>,
	name: string,
	options?: NonNullable<Parameters<typeof workbookSheetFromRows>[2]> & {
		plainText?: boolean
	},
) {
	return workbookSheetFromRows(
		values.map((line) =>
			line.map((input) =>
				workbookDelimitedCellValue(input, undefined, options),
			),
		),
		name,
		options,
	)
}

export function workbookSheetToDelimitedText(
	sheet: Sheet,
	display: (key: string) => string,
	delimiter: 'comma' | 'tab' = 'comma',
	range?: { top: number; bottom: number; left: number; right: number },
): string {
	const rows = range
		? sheet.rows.slice(range.top, range.bottom + 1)
		: sheet.rows
	const columns = range
		? sheet.columns.slice(range.left, range.right + 1)
		: sheet.columns
	return workbookRowsToDelimitedText(
		rows.map((row) => columns.map((column) => display(row + ':' + column))),
		delimiter,
	)
}

export function workbookPivotResultsRows(
	pivot: WorkbookPivot,
	result: NonNullable<ReturnType<typeof summarizeWorkbookPivot>>,
	label: (column: string) => string,
): Array<Array<CellValue>> {
	const values = workbookPivotValues(pivot)
	const groupHeadings = workbookPivotRowHeadings(pivot, label)
	const rowHeadings = pivot.compactRows
		? [groupHeadings.join(' · ')]
		: groupHeadings
	const valueHeadings = values.map((value) =>
		workbookPivotValueHeading(value, label),
	)
	const text = (input: string): CellValue => ({ input, format: 'text' })
	const headings = (result.columns ?? []).map(({ key, labels }) => ({
		key,
		label: labels.map((value) => value || '(Blank)').join(' · '),
	}))
	const totals = { key: undefined, label: 'Grand total' }
	const resultColumns = result.columns
		? [...headings, ...(pivot.hideTotalsColumn ? [] : [totals])]
		: [{ ...totals, label: '' }]
	const header = [
		...rowHeadings,
		...resultColumns.flatMap(({ label }) =>
			valueHeadings.map((heading) =>
				label ? label + ' · ' + heading : heading,
			),
		),
	].map(text)
	const rows = [...result.rows, ...(pivot.hideTotalsRow ? [] : [undefined])]
	const matrix = rows.map((row, index) => {
		const labels =
			row && !row.subtotal && !pivot.compactRows
				? workbookPivotRowDisplayLabels(
						row,
						rows[index - 1],
						pivot.hideRepeatedRowLabels,
					)
				: [
						workbookPivotRowLabel(
							row,
							rows[index - 1],
							pivot.hideRepeatedRowLabels,
						),
					]
		const rowTotal = row?.values ?? result.totals
		return [
			...rowHeadings.map((_, index) => text(labels[index] ?? '')),
			...resultColumns.flatMap(({ key }) => {
				const columnTotal = key ? result.columnTotals?.get(key) : result.totals
				const cells =
					key && row ? row.columns?.get(key) : key ? columnTotal : rowTotal
				return values.map(({ showAs }, index): CellValue => {
					const value = workbookPivotDisplayValue(cells?.[index], showAs, {
						row: rowTotal[index],
						column: columnTotal?.[index],
						grand: result.totals[index],
					})
					return {
						input: value === undefined ? '' : String(value),
						format: showAs ? 'percent' : undefined,
					}
				})
			}),
		]
	})
	return [header, ...matrix]
}

export function workbookRowsToDelimitedText(
	rows: ReadonlyArray<ReadonlyArray<string>>,
	delimiter: 'comma' | 'tab',
) {
	return rows
		.map((row) =>
			row
				.map((value) => {
					const safe =
						/^[\s]*[=+@-]/.test(value) && !Number.isFinite(Number(value))
							? "'" + value
							: value
					return '"' + safe.replaceAll('"', '""') + '"'
				})
				.join(delimiter === 'tab' ? '\t' : ','),
		)
		.join('\r\n')
}

export type WorkbookDataImport = {
	sheetId: string
	rowId?: string
	columnId?: string
	placement: 'cell' | 'append' | 'replace'
	values: Array<Array<string>>
	source?: 'paste' | 'paste-values'
	plainText: boolean
}

export function applyWorkbookDataImport(
	workbook: WorkspaceWorkbook,
	{
		sheetId,
		rowId,
		columnId,
		placement,
		values,
		source,
		plainText,
	}: WorkbookDataImport,
	lineId: (axis: 'rows' | 'columns', index: number) => string,
) {
	const sheet = workbook.sheets.find(({ id }) => id === sheetId)
	if (!sheet) throw new Error('The destination sheet is no longer available.')
	let row = rowId ? sheet.rows.indexOf(rowId) : -1
	let column = columnId ? sheet.columns.indexOf(columnId) : -1
	if (placement !== 'cell') {
		row = 0
		column = 0
	}
	if (placement === 'append') {
		const rowIndexes = new Map(sheet.rows.map((id, index) => [id, index]))
		for (const [key, cell] of Object.entries(sheet.cells)) {
			if (!cell.input && !cell.note && !cell.link && !cell.checkbox) continue
			const cellRowId = key.split(':', 1)[0]!
			row = Math.max(row, (rowIndexes.get(cellRowId) ?? -1) + 1)
		}
		for (const merge of resolveWorkbookMerges(sheet).values())
			row = Math.max(row, merge.bottom + 1)
	}
	if (row < 0 || column < 0)
		throw new Error('The destination cell is no longer available.')

	const sizeError =
		(source ? 'Pasting' : 'Importing') +
		' these cells would exceed the workbook size limit.'
	const width = values.reduce((max, line) => Math.max(max, line.length), 0)
	if (!width) throw new Error('This file contains no rows.')
	const heightNeeded = row + values.length
	const widthNeeded = column + width
	if (heightNeeded > 1000 || widthNeeded > 100) throw new Error(sizeError)
	const rows = Array.from(
		{ length: Math.max(0, heightNeeded - sheet.rows.length) },
		(_, index) => lineId('rows', index),
	)
	const columns = Array.from(
		{ length: Math.max(0, widthNeeded - sheet.columns.length) },
		(_, index) => lineId('columns', index),
	)
	if (rows.length)
		appendWorkbookLines(workbook, {
			sheet_id: sheetId,
			axis: 'rows',
			ids: rows,
		})
	if (columns.length)
		appendWorkbookLines(workbook, {
			sheet_id: sheetId,
			axis: 'columns',
			ids: columns,
		})

	const updates = values.flatMap((line, y) =>
		line.map((input, x): WorkbookCellUpdate => {
			const key = sheet.rows[row + y] + ':' + sheet.columns[column + x]
			return {
				key,
				...workbookDelimitedCellValue(input, sheet.cells[key], {
					plainText: plainText || (!source && isWorkbookIdentifierText(input)),
					valuesOnly: source === 'paste-values',
				}),
			}
		}),
	)
	if (placement === 'replace') {
		const imported = new Set(updates.map(({ key }) => key))
		for (const [key, cell] of Object.entries(sheet.cells)) {
			if (cell.input && !imported.has(key)) updates.push({ key, input: '' })
		}
	}
	return {
		rows,
		columns,
		results: prepareWorkbookCellWrites(
			workbook,
			sheet,
			updates,
			source ? 'Pasting' : 'Importing',
		),
	}
}

export function prepareWorkbookCellWrites(
	workbook: WorkspaceWorkbook,
	sheet: Sheet,
	updates: Array<WorkbookCellUpdate>,
	operation: 'Importing' | 'Pasting',
) {
	assertWorkbookMergeUpdates(sheet, updates)
	const nextSheet = { ...sheet, cells: { ...sheet.cells } }
	const results = new Map<string, Sheet['cells'][string] | undefined>()
	for (const update of updates) {
		const next = applyWorkbookCellUpdate(nextSheet.cells[update.key], update)
		if (next === nextSheet.cells[update.key]) continue
		results.set(update.key, next)
		if (next) nextSheet.cells[update.key] = next
		else delete nextSheet.cells[update.key]
	}
	const nextWorkbook = {
		...workbook,
		sheets: workbook.sheets.map((item) =>
			item.id === sheet.id ? nextSheet : item,
		),
	}
	assertWorkbookDropdownValues(
		nextWorkbook,
		nextSheet,
		updates.flatMap(({ key, input }) =>
			input === undefined ? [] : [{ key, input: nextSheet.cells[key]?.input }],
		),
	)
	if (new TextEncoder().encode(JSON.stringify(nextWorkbook)).byteLength > 65536)
		throw new Error(
			operation + ' these cells would exceed the workbook size limit.',
		)

	sheet.cells = nextSheet.cells
	return results
}
