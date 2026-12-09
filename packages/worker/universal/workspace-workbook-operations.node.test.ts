import { expect, test } from 'vitest'
import * as Y from 'yjs'
import {
	collaborativeContent,
	createCollaborativeDocument,
	createWorkbookUndoManager,
	moveCollaborativeWorkbookRange,
	workbookRevisionOrigin,
	setWorkbookDropdown,
	updateCollaborativeWorkbookCells,
	replaceCollaborativeContent,
} from './collaborative-document.ts'
import {
	readWorkspaceWorkbook,
	insertWorkbookLines,
	deleteWorkbookLines,
	deleteWorkbookSheet,
	createWorkspaceWorkbook,
	summarizeWorkbookPivot,
	workbookPivotDetailRows,
	workbookCellNumber,
	workspaceWorkbookMediaType,
} from './workspace-workbook.ts'

test('duplicate cleanup keeps the first match and shifts relative references', async () => {
	const { removeWorkbookDuplicates } = await import('./workspace-workbook.ts')
	const sheet = createWorkspaceWorkbook().sheets[0]!
	const key = (r: number, c: number) => sheet.rows[r] + ':' + sheet.columns[c]
	sheet.cells[key(0, 0)] = { input: 'Name' }
	sheet.cells[key(1, 0)] = { input: 'North' }
	sheet.cells[key(2, 0)] = { input: 'north' }
	sheet.cells[key(3, 0)] = { input: 'South' }
	sheet.cells[key(3, 1)] = { input: '=A4&$A$1', bold: true }
	const result = await removeWorkbookDuplicates(
		sheet,
		{ top: 0, bottom: 6, left: 0, right: 1 },
		{ columns: [sheet.columns[0]!], header: true },
		(key) => sheet.cells[key]?.input ?? '',
	)
	expect(result.removed).toBe(1)
	expect(result.updates).toEqual([
		expect.objectContaining({ key: key(2, 0), input: 'South' }),
		expect.objectContaining({ key: key(2, 1), input: '=A3&$A$1', bold: true }),
		expect.objectContaining({ key: key(3, 0), input: '' }),
		expect.objectContaining({ key: key(3, 1), input: '' }),
	])
})

test('row sorting and duplicate cleanup protect merges and spilled results', async () => {
	const { sortWorkbookRange, removeWorkbookDuplicates } =
		await import('./workspace-workbook.ts')
	const sheet = createWorkspaceWorkbook().sheets[0]!
	const [firstRow, secondRow] = sheet.rows
	const [column, adjacentColumn] = sheet.columns
	const range = { top: 0, bottom: 1, left: 0, right: 0 }
	const sort = (isSpill?: (key: string) => boolean) =>
		sortWorkbookRange(
			sheet,
			range,
			{ rules: [{ column: column!, direction: 'descending' }] },
			() => 1,
			isSpill,
		)
	const cleanup = (isSpill?: (key: string) => boolean) =>
		removeWorkbookDuplicates(
			sheet,
			range,
			{ columns: [column!], header: false },
			() => 1,
			isSpill,
		)
	sheet.merges = [
		{
			id: crypto.randomUUID(),
			firstRow: firstRow!,
			lastRow: firstRow!,
			firstColumn: column!,
			lastColumn: adjacentColumn!,
		},
	]
	await expect(sort()).rejects.toThrow('merged cells')
	await expect(cleanup()).rejects.toThrow('merged cells')

	sheet.merges = []
	const isSpill = (key: string) => key === secondRow + ':' + column
	await expect(sort(isSpill)).rejects.toThrow('array formula results')
	await expect(cleanup(isSpill)).rejects.toThrow('array formula results')
})

test('conditional formatting compares numeric boundaries, blanks, and case-insensitive text', async () => {
	const { workbookConditionMatches } = await import('./workspace-workbook.ts')
	const numeric = { blank: false, text: () => '$21.00', number: () => 21 }
	expect(
		workbookConditionMatches(
			{ kind: 'between', value: '20', upper: '21' },
			numeric,
		),
	).toBe(true)
	expect(
		workbookConditionMatches(
			{ kind: 'notBetween', value: '20', upper: '21' },
			numeric,
		),
	).toBe(false)
	expect(
		workbookConditionMatches({ kind: 'greaterOrEqual', value: '21' }, numeric),
	).toBe(true)
	expect(
		workbookConditionMatches({ kind: 'notEqual', value: '21' }, numeric),
	).toBe(false)
	const text = {
		blank: false,
		text: () => 'Ready for review',
		number: () => undefined,
	}
	expect(
		workbookConditionMatches({ kind: 'startsWith', value: 'ready' }, text),
	).toBe(true)
	expect(
		workbookConditionMatches({ kind: 'endsWith', value: 'REVIEW' }, text),
	).toBe(true)
	expect(
		workbookConditionMatches({ kind: 'notContains', value: 'review' }, text),
	).toBe(false)
	expect(
		workbookConditionMatches({ kind: 'notEqual', value: '21' }, text),
	).toBe(false)
	expect(workbookConditionMatches({ kind: 'blank', value: '' }, text)).toBe(
		false,
	)
	expect(
		workbookConditionMatches(
			{ kind: 'blank', value: '' },
			{ ...text, blank: true },
		),
	).toBe(true)
})

test('conditional color scales clamp fixed bounds and handle equal values', async () => {
	const { workbookScalePosition, validWorkbookScaleBounds } =
		await import('./workspace-workbook.ts')
	expect(validWorkbookScaleBounds('', '')).toBe(true)
	expect(validWorkbookScaleBounds('0', '100')).toBe(true)
	expect(validWorkbookScaleBounds('100', '0')).toBe(false)
	expect(validWorkbookScaleBounds('low', '')).toBe(false)
	expect(workbookScalePosition(-1, 0, 100)).toBe(0)
	expect(workbookScalePosition(30, 0, 100)).toBe(30)
	expect(workbookScalePosition(101, 0, 100)).toBe(100)
	expect(workbookScalePosition(2, 2, 2)).toBe(50)
	expect(workbookScalePosition(0, -1e308, 1e308)).toBe(50)
	expect(validWorkbookScaleBounds('0', '100', '101')).toBe(false)
	expect(validWorkbookScaleBounds('0', '100', '25')).toBe(true)
	expect(workbookScalePosition(25, 0, 100, 25)).toBe(50)
	expect(workbookScalePosition(12.5, 0, 100, 25)).toBe(25)
	expect(workbookScalePosition(62.5, 0, 100, 25)).toBe(75)
})

test('pivots group by distinct field tuples and remap those fields on duplication', async () => {
	const { summarizeWorkbookPivot, duplicateWorkbookSheet } =
		await import('./workspace-workbook.ts')
	const sheet = createWorkspaceWorkbook().sheets[0]!
	const data = [
		['Region', 'Team', 'Hours'],
		['North', 'Design', '2'],
		['North', 'Engineering', '4'],
		['North', 'Design', '3'],
		['South', 'Design', '6'],
	]
	for (const [r, row] of data.entries())
		for (const [c, input] of row.entries())
			sheet.cells[sheet.rows[r] + ':' + sheet.columns[c]] = { input }
	sheet.pivots = [
		{
			id: crypto.randomUUID(),
			firstRow: sheet.rows[0]!,
			lastRow: sheet.rows[4]!,
			firstColumn: sheet.columns[0]!,
			lastColumn: sheet.columns[2]!,
			groupColumn: sheet.columns[0]!,
			additionalGroupColumns: [sheet.columns[1]!],
			valueColumn: sheet.columns[2]!,
			operation: 'sum',
			additionalValues: [
				{ valueColumn: sheet.columns[2]!, operation: 'minimum' },
				{ valueColumn: sheet.columns[1]!, operation: 'count' },
			],
		},
	]
	const copy = duplicateWorkbookSheet(sheet)
	expect(copy.pivots?.[0]?.additionalGroupColumns).toEqual([copy.columns[1]])
	expect(
		copy.pivots?.[0]?.additionalValues?.map(({ valueColumn }) => valueColumn),
	).toEqual([copy.columns[2], copy.columns[1]])
	const result = summarizeWorkbookPivot(
		copy,
		copy.pivots![0]!,
		(key) => copy.cells[key]?.input ?? '',
		(key) => workbookCellNumber(copy.cells[key]),
	)
	expect(result?.rows.map(({ labels, values }) => [labels, values])).toEqual([
		[
			['North', 'Design'],
			[5, 2, 2],
		],
		[
			['North', 'Engineering'],
			[4, 4, 1],
		],
		[
			['South', 'Design'],
			[6, 6, 1],
		],
	])
	expect(result?.totals).toEqual([15, 2, 4])
	const pivot = copy.pivots![0]!
	const subtotals = summarizeWorkbookPivot(
		copy,
		{
			...pivot,
			showSubtotals: true,
			additionalValues: [
				{ valueColumn: copy.columns[2]!, operation: 'average' },
			],
		},
		(key) => copy.cells[key]?.input ?? '',
		(key) => workbookCellNumber(copy.cells[key]),
	)
	expect(
		subtotals?.rows.map(({ labels, subtotal }) => [labels, Boolean(subtotal)]),
	).toEqual([
		[['North', 'Design'], false],
		[['North', 'Engineering'], false],
		[['North'], true],
		[['South', 'Design'], false],
		[['South'], true],
	])
	expect(subtotals?.rows[2]?.values).toEqual([9, 3])
	expect(subtotals?.totals).toEqual([15, 3.75])
	pivot.filters = [
		{ column: copy.columns[0]!, values: ['North'] },
		{ column: copy.columns[1]!, values: ['Design'] },
	]
	const filtered = duplicateWorkbookSheet(copy)
	expect(filtered.pivots?.[0]?.filters).toEqual([
		{ column: filtered.columns[0], values: ['North'] },
		{ column: filtered.columns[1], values: ['Design'] },
	])
	const resultWithFilters = summarizeWorkbookPivot(
		filtered,
		filtered.pivots![0]!,
		(key) => filtered.cells[key]?.input ?? '',
		(key) => workbookCellNumber(filtered.cells[key]),
	)
	expect(resultWithFilters?.rows.map(({ labels }) => labels)).toEqual([
		['North', 'Design'],
	])
	expect(resultWithFilters?.totals).toEqual([5, 2, 2])
	const numericKey = filtered.rows[1] + ':' + filtered.columns[2]
	filtered.cells[numericKey] = { input: '2', format: 'currency' }
	const details = workbookPivotDetailRows(
		filtered,
		filtered.pivots![0]!,
		(key) =>
			key === numericKey ? '$2.00' : (filtered.cells[key]?.input ?? ''),
		(key) => workbookCellNumber(filtered.cells[key]),
	)
	expect(details.map((row) => row.map(({ input }) => input))).toEqual([
		data[0],
		data[1],
		data[3],
	])
	expect(details[1]?.[2]).toEqual({ input: '2', format: 'currency' })
	const sourcePivot = sheet.pivots![0]!
	sourcePivot.columnGroupColumns = [sheet.columns[1]!]
	const matrixSheet = duplicateWorkbookSheet(sheet)
	expect(matrixSheet.pivots?.[0]?.columnGroupColumns).toEqual([
		matrixSheet.columns[1],
	])
	const matrix = summarizeWorkbookPivot(
		matrixSheet,
		matrixSheet.pivots![0]!,
		(key) => matrixSheet.cells[key]?.input ?? '',
		(key) => workbookCellNumber(matrixSheet.cells[key]),
	)
	expect(matrix?.columns?.map(({ labels }) => labels)).toEqual([
		['Design'],
		['Engineering'],
	])
	expect(matrix?.columnTotals?.get('["Design"]')).toEqual([11, 2, 3])
	expect(matrix?.columnTotals?.get('["Engineering"]')).toEqual([4, 4, 1])
	expect(matrix?.rows[0]?.columns?.get('["Design"]')).toEqual([5, 2, 2])
	expect(matrix?.rows[0]?.columns?.has('["Engineering"]')).toBe(false)
	const ordered = summarizeWorkbookPivot(
		matrixSheet,
		{
			...matrixSheet.pivots![0]!,
			rowOrder: 'value-asc',
			columnOrder: 'label-desc',
		},
		(key) => matrixSheet.cells[key]?.input ?? '',
		(key) => workbookCellNumber(matrixSheet.cells[key]),
	)
	expect(ordered?.columns?.map(({ labels }) => labels)).toEqual([
		['Engineering'],
		['Design'],
	])
	expect(ordered?.rows.map(({ labels }) => labels)).toEqual([
		['South', 'Design'],
		['North', 'Engineering'],
		['North', 'Design'],
	])
	expect(ordered?.totals).toEqual(matrix?.totals)
})

test('pivot display percentages divide by the selected total', async () => {
	const { workbookPivotDisplayValue } = await import('./workspace-workbook.ts')
	const totals = { grand: 100, row: 25, column: 50 }
	expect(workbookPivotDisplayValue(10, undefined, totals)).toBe(10)
	expect(workbookPivotDisplayValue(10, 'grand', totals)).toBe(0.1)
	expect(workbookPivotDisplayValue(10, 'row', totals)).toBe(0.4)
	expect(workbookPivotDisplayValue(10, 'column', totals)).toBe(0.2)
	expect(workbookPivotDisplayValue(0, 'row', totals)).toBe(0)
	expect(
		workbookPivotDisplayValue(5, 'row', { ...totals, row: 0 }),
	).toBeUndefined()
	expect(workbookPivotDisplayValue(undefined, 'grand', totals)).toBeUndefined()
})

test('named filter views merge independently and remap stable columns when a sheet is copied', async () => {
	const { setCollaborativeWorkbookFilterView } =
		await import('./collaborative-document.ts')
	const { duplicateWorkbookSheet } = await import('./workspace-workbook.ts')
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const mediaType = workspaceWorkbookMediaType
	const local = createCollaborativeDocument(JSON.stringify(workbook), mediaType)
	const peer = new Y.Doc()
	Y.applyUpdate(peer, Y.encodeStateAsUpdate(local))
	const north = {
		id: crypto.randomUUID(),
		name: 'North',
		firstRow: sheet.rows[0]!,
		lastRow: sheet.rows[2]!,
		firstColumn: sheet.columns[0]!,
		lastColumn: sheet.columns[1]!,
		header: true,
		conditions: {
			[sheet.columns[0]!]: { mode: 'exact' as const, query: 'North' },
		},
	}
	const south = { ...north, id: crypto.randomUUID(), name: 'South' }
	setCollaborativeWorkbookFilterView(local, sheet.id, north.id, north)
	setCollaborativeWorkbookFilterView(peer, sheet.id, south.id, south)
	Y.applyUpdate(local, Y.encodeStateAsUpdate(peer))
	const checkpoint = collaborativeContent(local, mediaType)
	const reopened = createCollaborativeDocument(checkpoint, mediaType)
	const restored = readWorkspaceWorkbook(
		collaborativeContent(reopened, mediaType),
	).sheets[0]!
	expect(restored.filterViews?.map(({ name }) => name)).toEqual([
		'North',
		'South',
	])
	const copy = duplicateWorkbookSheet(restored)
	expect(copy.filterViews?.[0]?.conditions[copy.columns[0]!]).toEqual({
		mode: 'exact',
		query: 'North',
	})
	setCollaborativeWorkbookFilterView(reopened, sheet.id, north.id, null)
	expect(
		readWorkspaceWorkbook(
			collaborativeContent(reopened, mediaType),
		).sheets[0]?.filterViews?.map(({ name }) => name),
	).toEqual(['South'])
	local.destroy()
	peer.destroy()
	reopened.destroy()
})

test('hidden rows and columns keep their IDs through collaboration and XLSX round trips', async () => {
	const { setCollaborativeWorkbookLineVisibility } =
		await import('./collaborative-document.ts')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const doc = createCollaborativeDocument(
		JSON.stringify(workbook),
		workspaceWorkbookMediaType,
	)
	const row = sheet.rows[1]!
	const column = sheet.columns[2]!
	const history = createWorkbookUndoManager(doc)
	setCollaborativeWorkbookLineVisibility(doc, {
		sheet_id: sheet.id,
		axis: 'row',
		ids: [row],
		hidden: true,
	})
	setCollaborativeWorkbookLineVisibility(doc, {
		sheet_id: sheet.id,
		axis: 'column',
		ids: [column],
		hidden: true,
	})
	history.undo()
	const undone = readWorkspaceWorkbook(
		collaborativeContent(doc, workspaceWorkbookMediaType),
	).sheets[0]!
	expect(undone.hiddenRows).toEqual([row])
	expect(undone.hiddenColumns ?? []).toEqual([])
	history.redo()
	expect(() =>
		setCollaborativeWorkbookLineVisibility(doc, {
			sheet_id: sheet.id,
			axis: 'column',
			ids: sheet.columns,
			hidden: true,
		}),
	).toThrow('Leave at least one column visible.')
	const restored = readWorkspaceWorkbook(
		collaborativeContent(doc, workspaceWorkbookMediaType),
	)
	expect(restored.sheets[0]?.hiddenRows).toEqual([row])
	expect(restored.sheets[0]?.hiddenColumns).toEqual([column])
	const imported = (await workbookFromXlsx(await workbookToXlsx(restored)))
		.sheets[0]!
	expect(imported.hiddenRows).toEqual([imported.rows[1]])
	expect(imported.hiddenColumns).toEqual([imported.columns[2]])
	doc.destroy()
})

test('collapsing nested line groups preserves explicitly hidden lines on expansion', async () => {
	const { setCollaborativeWorkbookLineGroup } =
		await import('./collaborative-document.ts')
	const { duplicateWorkbookSheet, workbookHiddenLineIndexes } =
		await import('./workspace-workbook.ts')
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	sheet.hiddenRows = [sheet.rows[4]!]
	const doc = createCollaborativeDocument(
		JSON.stringify(workbook),
		workspaceWorkbookMediaType,
	)
	const outer = {
		id: crypto.randomUUID(),
		axis: 'row' as const,
		first: sheet.rows[1]!,
		last: sheet.rows[5]!,
		collapsed: true as const,
	}
	const inner = {
		...outer,
		id: crypto.randomUUID(),
		first: sheet.rows[2]!,
		last: sheet.rows[3]!,
	}
	const save = (group: {
		id: string
		axis: 'row'
		first: string
		last: string
		collapsed?: true
	}) =>
		setCollaborativeWorkbookLineGroup(doc, {
			sheet_id: sheet.id,
			group_id: group.id,
			group,
		})
	const read = () =>
		readWorkspaceWorkbook(collaborativeContent(doc, workspaceWorkbookMediaType))
			.sheets[0]!
	const history = createWorkbookUndoManager(doc)
	save(outer)
	save(inner)
	expect([...workbookHiddenLineIndexes(read(), 'row')].sort()).toEqual([
		1, 2, 3, 4, 5,
	])
	expect(() =>
		save({
			...outer,
			id: crypto.randomUUID(),
			first: sheet.rows[3]!,
			last: sheet.rows[6]!,
		}),
	).toThrow('cannot duplicate or cross')
	save({ ...outer, collapsed: undefined })
	history.undo()
	expect([...workbookHiddenLineIndexes(read(), 'row')].sort()).toEqual([
		1, 2, 3, 4, 5,
	])
	history.redo()
	expect([...workbookHiddenLineIndexes(read(), 'row')].sort()).toEqual([
		2, 3, 4,
	])
	const copy = duplicateWorkbookSheet(read())
	expect([...workbookHiddenLineIndexes(copy, 'row')].sort()).toEqual([2, 3, 4])
	save({ ...inner, collapsed: undefined })
	expect([...workbookHiddenLineIndexes(read(), 'row')]).toEqual([4])
	doc.destroy()
})

test('XLSX carries nested row and column outlines and distinguishes hidden lines outside groups', async () => {
	const { read } = await import('xlsx')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookLineGroups, workbookHiddenLineIndexes } =
		await import('./workspace-workbook.ts')
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	sheet.hiddenRows = [sheet.rows[6]!]
	sheet.rowHeights = { [sheet.rows[2]!]: 60 }
	sheet.columnWidths = { [sheet.columns[2]!]: 184 }
	sheet.lineGroups = [
		{
			id: crypto.randomUUID(),
			axis: 'row',
			first: sheet.rows[1]!,
			last: sheet.rows[4]!,
		},
		{
			id: crypto.randomUUID(),
			axis: 'row',
			first: sheet.rows[2]!,
			last: sheet.rows[3]!,
			collapsed: true,
		},
		{
			id: crypto.randomUUID(),
			axis: 'column',
			first: sheet.columns[1]!,
			last: sheet.columns[3]!,
			collapsed: true,
		},
	]
	const bytes = await workbookToXlsx(workbook)
	const source = read(bytes, { cellStyles: true }).Sheets[sheet.name]!
	expect(source['!rows']?.[1]?.level).toBe(1)
	expect(source['!rows']?.[2]).toMatchObject({
		level: 2,
		hidden: true,
		hpt: 45,
	})
	expect(source['!cols']?.[2]).toMatchObject({ level: 1, hidden: true })
	const copy = (await workbookFromXlsx(bytes)).sheets[0]!
	expect(
		workbookLineGroups(copy, 'row').map(({ start, end, group }) => [
			start,
			end,
			Boolean(group.collapsed),
		]),
	).toEqual([
		[1, 4, false],
		[2, 3, true],
	])
	expect(
		workbookLineGroups(copy, 'column').map(({ start, end, group }) => [
			start,
			end,
			Boolean(group.collapsed),
		]),
	).toEqual([[1, 3, true]])
	expect(copy.hiddenRows).toEqual([copy.rows[6]])
	expect([...workbookHiddenLineIndexes(copy, 'row')].sort()).toEqual([2, 3, 6])
	expect([...workbookHiddenLineIndexes(copy, 'column')].sort()).toEqual([
		1, 2, 3,
	])
	expect(copy.rowHeights?.[copy.rows[2]!]).toBe(60)
	expect(copy.columnWidths?.[copy.columns[2]!]).toBeCloseTo(184, -1)
})

test('print markup scopes the cells, escapes content, and skips hidden lines', async () => {
	const { workbookPrintDocument } = await import('./workbook-print.ts')
	const { formatWorkbookValue } = await import('./workbook-display.ts')
	const sheet = createWorkspaceWorkbook().sheets[0]!
	sheet.name = 'Review <draft>'
	sheet.frozenRow = 2
	const key = (row: number, column: number) =>
		sheet.rows[row] + ':' + sheet.columns[column]
	sheet.cells[key(0, 0)] = { input: '<script>alert(1)</script>&' }
	sheet.cells[key(0, 1)] = {
		input: '0.25',
		format: 'percent',
		bold: true,
		verticalAlignment: 'center',
	}
	sheet.cells[key(0, 2)] = { input: 'outside selection' }
	sheet.cells[key(1, 0)] = { input: 'hidden row' }
	sheet.hiddenRows = [sheet.rows[1]!]
	const markup = workbookPrintDocument(
		[{ sheet, range: { top: 0, bottom: 1, left: 0, right: 1 } }],
		{
			paper: 'a4',
			orientation: 'landscape',
			gridlines: true,
			headings: true,
			repeatFrozenRows: true,
			margin: 'wide',
		},
		(sheet, key) =>
			formatWorkbookValue(
				sheet.cells[key]?.input ?? '',
				sheet.cells[key]?.format,
				workbookCellNumber(sheet.cells[key]),
			),
	)
	expect(markup).toContain('A4 landscape; margin: 25mm')
	expect(markup.split('</thead>')[0]).toContain('25.00%')
	expect(markup.split('</thead>')[1]).toContain('<tbody></tbody>')
	expect(markup).toContain('<h1>Review &lt;draft&gt;</h1>')
	expect(markup).toContain('&lt;script&gt;alert(1)&lt;/script&gt;&amp;')
	expect(markup).toContain(
		'<td style="font-weight:700;vertical-align:middle">25.00%</td>',
	)
	expect(markup).toContain('<th scope="col">B</th>')
	expect(markup).not.toContain('<script>')
	expect(markup).not.toContain('outside selection')
	expect(markup).not.toContain('hidden row')
})

test('print repeats visible frozen columns across horizontal breaks within the selection', async () => {
	const { workbookPrintDocument } = await import('./workbook-print.ts')
	const sheet = createWorkspaceWorkbook().sheets[0]!
	sheet.frozenColumn = 4
	sheet.hiddenColumns = [sheet.columns[2]!]
	const values = [
		'Outside',
		'Label',
		'Hidden',
		'Period one',
		'Period two',
		'Period three',
	]
	for (const [index, input] of values.entries())
		sheet.cells[sheet.rows[0] + ':' + sheet.columns[index]] = { input }
	const print = (repeatFrozenColumns: boolean) =>
		workbookPrintDocument(
			[
				{
					sheet,
					range: { top: 0, bottom: 0, left: 1, right: 5 },
					breaks: { rows: [], columns: [4, 5] },
				},
			],
			{
				paper: 'letter',
				orientation: 'portrait',
				gridlines: true,
				headings: true,
				repeatFrozenColumns,
			},
			(sheet, key) => sheet.cells[key]?.input ?? '',
		).split('</section>')
	const repeated = print(true)
	expect(repeated.slice(0, 3).every((tile) => tile.includes('Label'))).toBe(
		true,
	)
	expect(repeated[2]).toContain('Period one')
	expect(repeated[2]).toContain('Period three')
	expect(repeated[2]).not.toContain('Period two')
	expect(repeated.join('')).not.toMatch(/Outside|Hidden/)
	expect(print(false)[2]).not.toContain('Label')
})

test('print preserves row bands, headers, footers, and manual fills', async () => {
	const { workbookPrintDocument } = await import('./workbook-print.ts')
	const sheet = createWorkspaceWorkbook().sheets[0]!
	const key = (row: number) => sheet.rows[row] + ':' + sheet.columns[0]
	sheet.hiddenRows = [sheet.rows[1]!]
	for (const [index, input] of [
		'Header',
		'Hidden',
		'Second',
		'Manual',
		'Footer',
		'Filtered',
	].entries())
		sheet.cells[key(index)] = { input }
	sheet.cells[key(3)]!.fillColor = '#334455'
	sheet.conditionalFormats = [
		{
			id: crypto.randomUUID(),
			kind: 'bandedRows',
			value: '',
			color: 'green',
			firstRow: sheet.rows[0]!,
			lastRow: sheet.rows[4]!,
			firstColumn: sheet.columns[0]!,
			lastColumn: sheet.columns[0]!,
			bandColors: {
				first: '#dddddd',
				second: '#eeeeee',
				header: '#112233',
				footer: '#223344',
			},
			createdAt: new Date().toISOString(),
		},
	]
	const markup = workbookPrintDocument(
		[{ sheet, filteredRows: new Set([5]) }],
		{
			paper: 'letter',
			orientation: 'portrait',
			gridlines: true,
			headings: false,
		},
		(sheet, key) => sheet.cells[key]?.input ?? '',
	)
	expect(markup).toContain('background:#112233;color:#ffffff">Header')
	expect(markup).toContain('background:#eeeeee;color:#000000">Second')
	expect(markup).toContain('background:#334455;color:#ffffff">Manual')
	expect(markup).toContain('background:#223344;color:#ffffff">Footer')
	expect(markup).not.toContain('>Hidden<')
	expect(markup).not.toContain('>Filtered<')
})

test('merging keeps content and covered styles intact, blocks covered writes, and supports undo', async () => {
	const {
		createWorkbookUndoManager,
		setCollaborativeWorkbookMerges,
		updateCollaborativeWorkbookCells,
	} = await import('./collaborative-document.ts')
	const { resolveWorkbookMerges } = await import('./workspace-workbook.ts')
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const anchor = sheet.rows[0] + ':' + sheet.columns[0]
	const covered = sheet.rows[0] + ':' + sheet.columns[1]
	sheet.cells[anchor] = { input: 'Heading' }
	sheet.cells[covered] = { input: 'Keep me' }
	const doc = createCollaborativeDocument(
		JSON.stringify(workbook),
		workspaceWorkbookMediaType,
	)
	const id = crypto.randomUUID()
	const merge = {
		id,
		firstRow: sheet.rows[0]!,
		lastRow: sheet.rows[1]!,
		firstColumn: sheet.columns[0]!,
		lastColumn: sheet.columns[1]!,
	}
	const save = () =>
		setCollaborativeWorkbookMerges(doc, {
			sheet_id: sheet.id,
			changes: [{ id, merge }],
		})
	const read = () =>
		readWorkspaceWorkbook(collaborativeContent(doc, workspaceWorkbookMediaType))
			.sheets[0]!
	expect(save).toThrow('content outside the first cell')
	expect(read().cells[covered]?.input).toBe('Keep me')
	updateCollaborativeWorkbookCells(doc, sheet.id, [
		{ key: covered, input: '', bold: true },
	])
	const history = createWorkbookUndoManager(doc)
	save()
	expect(resolveWorkbookMerges(read()).get(covered)?.merge.id).toBe(id)
	expect(() =>
		updateCollaborativeWorkbookCells(doc, sheet.id, [
			{ key: covered, input: 'Blocked' },
		]),
	).toThrow('Unmerge')
	history.undo()
	expect(resolveWorkbookMerges(read()).size).toBe(0)
	expect(read().cells[covered]).toEqual({ input: '', bold: true })
	history.redo()
	expect(resolveWorkbookMerges(read()).get(covered)?.merge.id).toBe(id)
	expect(read().cells[anchor]?.input).toBe('Heading')
	const { workbookToXlsx, workbookFromXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookPrintDocument } = await import('./workbook-print.ts')
	const saved = readWorkspaceWorkbook(
		collaborativeContent(doc, workspaceWorkbookMediaType),
	)
	const converted = await workbookFromXlsx(await workbookToXlsx(saved))
	const imported = converted.sheets[0]!
	const range = resolveWorkbookMerges(imported).get(
		imported.rows[0] + ':' + imported.columns[0],
	)
	expect(range).toMatchObject({ top: 0, bottom: 1, left: 0, right: 1 })
	expect(
		workbookPrintDocument(
			[{ sheet: read() }],
			{
				orientation: 'portrait',
				paper: 'letter',
				gridlines: true,
				headings: false,
			},
			(sheet, key) => sheet.cells[key]?.input ?? '',
		),
	).toContain('<td rowspan="2" colspan="2" style="">Heading</td>')

	history.destroy()
	doc.destroy()
})

test('scientific formatting preserves the underlying number through XLSX', async () => {
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { formatWorkbookValue } = await import('./workbook-display.ts')
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	sheet.cells[sheet.rows[0] + ':' + sheet.columns[0]] = {
		input: '-0.0001234',
		format: 'scientific',
	}
	const imported = (await workbookFromXlsx(await workbookToXlsx(workbook)))
		.sheets[0]!
	const cell = imported.cells[imported.rows[0] + ':' + imported.columns[0]]!
	expect(cell).toMatchObject({ input: '-0.0001234', format: 'scientific' })
	expect(formatWorkbookValue(cell.input, cell.format, Number(cell.input))).toBe(
		'-1.23E-04',
	)
})

test('delimited import preserves leading-zero IDs and long integers for formula references', async () => {
	const { workbookSheetFromDelimitedText } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromDelimitedText(
		'00123,12345678901234567,123,=LEN(A1),=LEN(B1),=ISNUMBER(C1)',
		'Codes',
	)
	const result = await calculateWorkbook({ version: 1, sheets: [sheet] })
	const key = (column: number) => sheet.rows[0] + ':' + sheet.columns[column]
	expect(sheet.cells[key(0)]?.format).toBe('text')
	expect(sheet.cells[key(1)]?.format).toBe('text')
	expect(
		[3, 4, 5].map((column) => result.result(sheet.id, key(column))),
	).toEqual([5, 17, true])
})

test('delimited text import detects tabs without a TSV hint', async () => {
	const { workbookSheetFromDelimitedText } = await import('./workbook-csv.ts')
	const sheet = workbookSheetFromDelimitedText(
		'Team\tStatus\r\nDocs\t"Ready, reviewed"',
		'Review',
	)
	expect(sheet.columns).toHaveLength(2)
	expect(sheet.cells[sheet.rows[1] + ':' + sheet.columns[1]]?.input).toBe(
		'Ready, reviewed',
	)
})

test('CSV import detects consistent semicolon delimiters and favors commas when ambiguous', async () => {
	const { workbookSheetFromDelimitedText } = await import('./workbook-csv.ts')
	const sheet = workbookSheetFromDelimitedText(
		'\uFEFFName;Price\r\n"Notes; revised";"1,25"\r\n\r\nOther;2,50',
		'Prices',
	)
	expect(sheet.rows).toHaveLength(4)
	expect(sheet.columns).toHaveLength(2)
	expect(sheet.cells[sheet.rows[1] + ':' + sheet.columns[0]]?.input).toBe(
		'Notes; revised',
	)
	expect(sheet.cells[sheet.rows[1] + ':' + sheet.columns[1]]?.input).toBe(
		'1,25',
	)
	const ambiguous = workbookSheetFromDelimitedText('a;b,c\nd;e,f', 'Ambiguous')
	expect(
		ambiguous.cells[ambiguous.rows[0] + ':' + ambiguous.columns[0]]?.input,
	).toBe('a;b')
})

test('pivots compute statistical summaries per group and across source rows', async () => {
	const { workbookSheetFromDelimitedText } = await import('./workbook-csv.ts')
	const sheet = workbookSheetFromDelimitedText(
		'Team,Score\nNorth,2\nNorth,2\nNorth,5\nNorth,pending\nSouth,0\nSouth,',
		'Scores',
	)
	const valueColumn = sheet.columns[1]!
	const pivot = {
		id: crypto.randomUUID(),
		firstRow: sheet.rows[0]!,
		lastRow: sheet.rows.at(-1)!,
		firstColumn: sheet.columns[0]!,
		lastColumn: valueColumn,
		groupColumn: sheet.columns[0]!,
		valueColumn,
		operation: 'countUnique' as const,
		additionalValues: (
			[
				'median',
				'product',
				'variance',
				'variancePopulation',
				'standardDeviation',
				'standardDeviationPopulation',
			] as const
		).map((operation) => ({ valueColumn, operation })),
	}
	const result = summarizeWorkbookPivot(
		sheet,
		pivot,
		(key) => sheet.cells[key]?.input ?? '',
		(key) => workbookCellNumber(sheet.cells[key]),
	)!
	const north = result.rows.find(({ labels }) => labels[0] === 'North')!.values
	expect(north.slice(0, 5)).toEqual([3, 2, 20, 3, 2])
	expect(north[5]).toBeCloseTo(Math.sqrt(3))
	expect(north[6]).toBeCloseTo(Math.sqrt(2))
	expect(
		result.rows.find(({ labels }) => labels[0] === 'South')?.values,
	).toEqual([1, 0, 0, undefined, 0, undefined, 0])
	expect(result.totals.slice(0, 3)).toEqual([4, 2, 0])
})

test('workbook filters compare displayed text and raw numbers and honor excluded values', async () => {
	const { workbookFilterPredicate } = await import('./workspace-workbook.ts')
	const rows = new Map([
		['a', { text: 'North East' }],
		['b', { text: 'South East' }],
		['c', { text: '$5.00', number: 5 }],
		['d', { text: '$7.00', number: 7 }],
	])
	const filtered = (
		condition: Parameters<typeof workbookFilterPredicate>[0],
	) => {
		const predicate = workbookFilterPredicate(
			condition,
			(key) => rows.get(key)!.text,
			(key) => rows.get(key)!.number,
		)
		return [...rows.keys()].filter((key) => predicate?.(key) ?? true)
	}
	expect(filtered({ mode: 'startsWith', query: 'NORTH' })).toEqual(['a'])
	expect(
		filtered({
			mode: 'endsWith',
			query: 'east',
			excludedValues: ['South East'],
		}),
	).toEqual(['a'])
	expect(filtered({ mode: 'notContains', query: 'east' })).toEqual(['c', 'd'])
	expect(filtered({ mode: 'notExact', query: 'south east' })).toEqual([
		'a',
		'c',
		'd',
	])
	expect(filtered({ mode: 'numberEquals', query: '5' })).toEqual(['c'])
	expect(filtered({ mode: 'numberNotEquals', query: '5' })).toEqual(['d'])
	expect(filtered({ mode: 'greaterOrEqual', query: '5' })).toEqual(['c', 'd'])
	expect(filtered({ mode: 'lessOrEqual', query: '5' })).toEqual(['c'])
	expect(filtered({ mode: 'between', query: '7', upperQuery: '5' })).toEqual([
		'c',
		'd',
	])
	expect(filtered({ mode: 'notBetween', query: '5', upperQuery: '6' })).toEqual(
		['d'],
	)
	expect(filtered({ mode: 'between', query: '5' })).toEqual([...rows.keys()])
	expect(filtered({ mode: 'greaterOrEqual', query: 'invalid' })).toEqual([
		...rows.keys(),
	])
})

test('color filters combine a color match with exclusions', async () => {
	const { workbookFilterPredicate } = await import('./workspace-workbook.ts')
	const matches = workbookFilterPredicate(
		{ mode: 'fillColor', query: '#1d4ed8', excludedValues: ['Excluded'] },
		(key) => key,
		() => undefined,
		undefined,
		undefined,
		(key, mode) =>
			mode === 'fillColor' && key !== 'Default' ? '#1d4ed8' : undefined,
	)
	expect(['Included', 'Excluded', 'Default'].filter(matches!)).toEqual([
		'Included',
	])
})

test('calendar-week and calendar-month rules agree with filters across year boundaries', async () => {
	const {
		workbookFilterPredicate,
		workbookConditionMatches,
		parseWorkbookFilterDate,
	} = await import('./workspace-workbook.ts')
	const today = parseWorkbookFilterDate('2026-12-31')!
	for (const [period, start, end] of [
		['lastWeek', '2026-12-20', '2026-12-26'],
		['thisWeek', '2026-12-27', '2027-01-02'],
		['nextWeek', '2027-01-03', '2027-01-09'],
		['lastMonth', '2026-11-01', '2026-11-30'],
		['thisMonth', '2026-12-01', '2026-12-31'],
		['nextMonth', '2027-01-01', '2027-01-31'],
	] as const) {
		const first = parseWorkbookFilterDate(start)!
		const last = parseWorkbookFilterDate(end)!
		for (const [serial, expected] of [
			[first - 0.1, false],
			[first, true],
			[last + 0.9, true],
			[last + 1, false],
		] as const) {
			const date = () => serial
			const text = () => ''
			const filter = workbookFilterPredicate(
				{ mode: 'datePeriod', query: period },
				text,
				date,
				date,
				today,
			)
			expect(filter?.('cell'), period).toBe(expected)
			expect(
				workbookConditionMatches(
					{ kind: 'datePeriod', value: period },
					{ blank: false, text, number: date, date },
					today,
				),
				period,
			).toBe(expected)
		}
	}
})

test('date filters compare calendar days without treating ordinary numbers as dates', async () => {
	const { workbookFilterPredicate, workbookConditionMatches } =
		await import('./workspace-workbook.ts')
	const serial = workbookCellNumber({ input: '2026-12-03', format: 'date' })!
	const dates = new Map([
		['today', serial + 0.75],
		['yesterday', serial - 0.25],
		['tomorrow', serial + 1],
	])
	const predicate = (
		mode: 'dateIs' | 'dateBefore' | 'dateOnOrAfter',
		query = '2026-12-03',
	) =>
		workbookFilterPredicate(
			{ mode, query },
			() => '',
			() => serial,
			(key) => dates.get(key),
		)
	expect(predicate('dateIs')?.('today')).toBe(true)
	expect(predicate('dateIs')?.('plain-number')).toBe(false)
	expect(predicate('dateBefore')?.('yesterday')).toBe(true)
	expect(predicate('dateOnOrAfter')?.('tomorrow')).toBe(true)
	expect(predicate('dateIs', '2026-02-30')).toBeUndefined()
	const between = workbookFilterPredicate(
		{ mode: 'dateBetween', query: '2026-12-02', upperQuery: '2026-12-03' },
		() => '',
		() => serial,
		(key) => dates.get(key),
	)
	expect([...dates.keys()].filter(between!)).toEqual(['today', 'yesterday'])
	const pastWeek = workbookFilterPredicate(
		{ mode: 'datePeriod', query: 'last7' },
		() => '',
		() => serial,
		(key) => dates.get(key),
		serial,
	)
	expect([...dates.keys()].filter(pastWeek!)).toEqual(['today', 'yesterday'])
	expect(pastWeek?.('plain-number')).toBe(false)
	const sample = {
		blank: false,
		text: () => '',
		number: () => serial,
		date: () => serial + 0.75,
	}
	expect(
		workbookConditionMatches({ kind: 'dateIs', value: '2026-12-03' }, sample),
	).toBe(true)
	expect(
		workbookConditionMatches(
			{ kind: 'dateAfter', value: '2026-12-03' },
			sample,
		),
	).toBe(false)
	expect(
		workbookConditionMatches(
			{ kind: 'dateIs', value: '2026-12-03' },
			{ ...sample, date: undefined },
		),
	).toBe(false)
})

test('multi-sheet cell edits validate every sheet before writing and undo together', async () => {
	const { updateCollaborativeWorkbookCellBatches } =
		await import('./collaborative-document.ts')
	const workbook = createWorkspaceWorkbook()
	const first = workbook.sheets[0]!
	const second = createWorkspaceWorkbook().sheets[0]!
	second.name = 'Sheet 2'
	workbook.sheets.push(second)
	const mediaType = workspaceWorkbookMediaType
	const doc = createCollaborativeDocument(JSON.stringify(workbook), mediaType)
	const dropdownId = crypto.randomUUID()
	setWorkbookDropdown(doc, second.id, dropdownId, {
		id: dropdownId,
		firstRow: second.rows[0]!,
		lastRow: second.rows[0]!,
		firstColumn: second.columns[0]!,
		lastColumn: second.columns[0]!,
		options: ['Ready', 'Waiting'],
		createdAt: new Date().toISOString(),
	})
	const undo = createWorkbookUndoManager(doc)
	const batch = (value: string) =>
		[first, second].map((sheet) => ({
			sheetId: sheet.id,
			updates: [{ key: sheet.rows[0] + ':' + sheet.columns[0], input: value }],
		}))
	const before = collaborativeContent(doc, mediaType)
	expect(() =>
		updateCollaborativeWorkbookCellBatches(doc, batch('Invalid')),
	).toThrow()
	expect(collaborativeContent(doc, mediaType)).toBe(before)
	updateCollaborativeWorkbookCellBatches(doc, batch('Ready'))
	const after = readWorkspaceWorkbook(collaborativeContent(doc, mediaType))
	expect(
		after.sheets.map(({ cells }) => Object.values(cells)[0]?.input),
	).toEqual(['Ready', 'Ready'])
	undo.undo()
	expect(collaborativeContent(doc, mediaType)).toBe(before)
	undo.destroy()
	doc.destroy()
})

test('elapsed durations keep hours above 24 and round trip through XLSX as numbers', async () => {
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { formatWorkbookValue } = await import('./workbook-display.ts')
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	sheet.cells[sheet.rows[0] + ':' + sheet.columns[0]] = {
		input: '-31:20:15',
		format: 'duration',
	}
	const imported = (await workbookFromXlsx(await workbookToXlsx(workbook)))
		.sheets[0]!
	const cell = imported.cells[imported.rows[0] + ':' + imported.columns[0]]!
	expect(cell.format).toBe('duration')
	expect(Number(cell.input)).toBeCloseTo(-112815 / 86400)
	expect(
		formatWorkbookValue(cell.input, cell.format, workbookCellNumber(cell)),
	).toBe('-31:20:15')
})

test('conditional rule priority overrides creation order and survives a collaborative checkpoint', async () => {
	const { compareWorkbookConditionalRules, placeWorkbookConditionalRule } =
		await import('./workspace-workbook.ts')
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const earlier = {
		id: crypto.randomUUID(),
		firstRow: sheet.rows[0]!,
		lastRow: sheet.rows[0]!,
		firstColumn: sheet.columns[0]!,
		lastColumn: sheet.columns[0]!,
		kind: 'notBlank' as const,
		value: '',
		color: 'red' as const,
		createdAt: '2026-01-01T00:00:00Z',
	}
	const later = {
		...earlier,
		id: crypto.randomUUID(),
		createdAt: '2026-01-02T00:00:00Z',
	}
	const rules = [earlier, later]
	expect([...rules].sort(compareWorkbookConditionalRules)).toEqual([
		later,
		earlier,
	])
	const top = placeWorkbookConditionalRule(earlier, rules, 'top')
	sheet.conditionalFormats = [later, top]
	const doc = createCollaborativeDocument(
		JSON.stringify(workbook),
		workspaceWorkbookMediaType,
	)
	const saved = readWorkspaceWorkbook(
		collaborativeContent(doc, workspaceWorkbookMediaType),
	)
	expect(saved.sheets[0]!.conditionalFormats?.map(({ id }) => id)).toEqual([
		earlier.id,
		later.id,
	])
	expect(
		placeWorkbookConditionalRule(top, [top, later], 'bottom').priority,
	).toBe(-1)
	doc.destroy()
})

test('inserting workbook lines shifts direct references and keeps stable cell identities', async () => {
	const { loadWorkbookLineInsertionRewriter } =
		await import('./workbook-sheet-references.ts')
	const rewrite = await loadWorkbookLineInsertionRewriter()
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	sheet.name = "Sales' data"
	sheet.frozenRow = 2
	const second = { ...createWorkspaceWorkbook().sheets[0]!, name: 'Totals' }
	workbook.sheets.push(second)
	const originalRow = sheet.rows[1]!
	const originalColumn = sheet.columns[1]!
	const formulaKey = sheet.rows[0] + ':' + sheet.columns[0]
	const secondKey = second.rows[0] + ':' + second.columns[0]
	sheet.cells[formulaKey] = {
		input: '=SUM($B$2:B3)+SUM(B:B)+SUM(2:3)+N("B2")',
	}
	sheet.cells[originalRow + ':' + originalColumn] = { input: '17' }
	second.cells[secondKey] = { input: "=B2+'Sales'' data'!$B$2" }
	const newRow = crypto.randomUUID()
	insertWorkbookLines(
		workbook,
		{ sheet_id: sheet.id, axis: 'rows', ids: [newRow], before_id: originalRow },
		rewrite,
	)
	const newColumn = crypto.randomUUID()
	insertWorkbookLines(
		workbook,
		{
			sheet_id: sheet.id,
			axis: 'columns',
			ids: [newColumn],
			before_id: originalColumn,
		},
		rewrite,
	)
	const [sales, totals] = workbook.sheets
	expect(sales?.rows.slice(1, 3)).toEqual([newRow, originalRow])
	expect(sales?.columns.slice(1, 3)).toEqual([newColumn, originalColumn])
	expect(sales?.frozenRow).toBe(3)
	expect(sales?.cells[originalRow + ':' + originalColumn]?.input).toBe('17')
	expect(sales?.cells[formulaKey]?.input).toBe(
		'=SUM($C$3:C4)+SUM(C:C)+SUM(3:4)+N("B2")',
	)
	expect(totals?.cells[secondKey]?.input).toBe("=B2+'Sales'' data'!$C$3")
})

test('only the initiating collaborator can undo a server-checked row insertion', async () => {
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const mediaType = workspaceWorkbookMediaType
	const key = sheet.rows[1] + ':' + sheet.columns[0]
	const otherKey = sheet.rows[2] + ':' + sheet.columns[1]
	sheet.cells[key] = { input: '=A1' }
	const author = createCollaborativeDocument(
		JSON.stringify(workbook),
		mediaType,
	)
	const server = new Y.Doc()
	const peer = new Y.Doc()
	const initial = Y.encodeStateAsUpdate(author)
	Y.applyUpdate(server, initial)
	Y.applyUpdate(peer, initial)
	const authorHistory = createWorkbookUndoManager(author)
	const peerHistory = createWorkbookUndoManager(peer)
	const { loadWorkbookLineInsertionRewriter } =
		await import('./workbook-sheet-references.ts')
	const inserted = crypto.randomUUID()
	insertWorkbookLines(
		workbook,
		{
			sheet_id: sheet.id,
			axis: 'rows',
			ids: [inserted],
			before_id: sheet.rows[0]!,
		},
		await loadWorkbookLineInsertionRewriter(),
	)
	replaceCollaborativeContent(server, mediaType, JSON.stringify(workbook))
	const update = Y.encodeStateAsUpdate(server, Y.encodeStateVector(author))
	Y.applyUpdate(author, update, workbookRevisionOrigin)
	Y.applyUpdate(peer, update, 'remote')
	expect(authorHistory.canUndo()).toBe(true)
	expect(peerHistory.canUndo()).toBe(false)
	updateCollaborativeWorkbookCells(peer, sheet.id, [
		{ key: otherKey, input: 'Peer edit' },
	])
	Y.applyUpdate(
		author,
		Y.encodeStateAsUpdate(peer, Y.encodeStateVector(author)),
		'remote',
	)
	authorHistory.undo()
	Y.applyUpdate(
		peer,
		Y.encodeStateAsUpdate(author, Y.encodeStateVector(peer)),
		'remote',
	)
	const read = (doc: Y.Doc) =>
		readWorkspaceWorkbook(collaborativeContent(doc, mediaType))
	expect(read(author)).toEqual(read(peer))
	expect(read(author).sheets[0]?.rows).toEqual(sheet.rows)
	expect(read(author).sheets[0]?.cells[key]?.input).toBe('=A1')
	expect(read(author).sheets[0]?.cells[otherKey]?.input).toBe('Peer edit')
	authorHistory.destroy()
	peerHistory.destroy()
	author.destroy()
	server.destroy()
	peer.destroy()
})

test('deleting rows and columns adjusts formula ranges and stored anchors', async () => {
	const { loadWorkbookLineReferenceRewriter } =
		await import('./workbook-sheet-references.ts')
	const rewrite = await loadWorkbookLineReferenceRewriter()
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const [firstRow, removedRow, survivingRow, fourthRow] = sheet.rows as [
		string,
		string,
		string,
		string,
	]
	const [firstColumn, removedColumn, survivingColumn] = sheet.columns as [
		string,
		string,
		string,
	]
	const key = firstRow + ':' + firstColumn
	sheet.cells[key] = { input: '=SUM($B$2:C4)+B2+C3+SUM(2:4)+SUM(B:C)+N("B2")' }
	sheet.cells[removedRow + ':' + survivingColumn] = {
		input: 'Gone because of row',
	}
	sheet.cells[survivingRow + ':' + removedColumn] = {
		input: 'Gone because of column',
	}
	sheet.cells[survivingRow + ':' + survivingColumn] = { input: 'Kept' }
	sheet.frozenRow = 2
	workbook.namedRanges = [
		{
			name: 'Totals',
			sheetId: sheet.id,
			firstRow: removedRow,
			lastRow: fourthRow,
			firstColumn: removedColumn,
			lastColumn: survivingColumn,
		},
	]
	deleteWorkbookLines(
		workbook,
		{ sheet_id: sheet.id, axis: 'rows', ids: [removedRow] },
		rewrite,
	)
	deleteWorkbookLines(
		workbook,
		{ sheet_id: sheet.id, axis: 'columns', ids: [removedColumn] },
		rewrite,
	)
	const updated = workbook.sheets[0]!
	expect(updated.frozenRow).toBe(true)
	expect(updated.cells[key]?.input).toBe(
		'=SUM($B$2:B3)+#REF!+B2+SUM(2:3)+SUM(B:B)+N("B2")',
	)
	expect(updated.cells[removedRow + ':' + survivingColumn]).toBeUndefined()
	expect(updated.cells[survivingRow + ':' + removedColumn]).toBeUndefined()
	expect(updated.cells[survivingRow + ':' + survivingColumn]?.input).toBe(
		'Kept',
	)
	expect(workbook.namedRanges?.[0]).toMatchObject({
		firstRow: survivingRow,
		firstColumn: survivingColumn,
	})
})

test('deleting a workbook tab leaves a visible sheet and clears only its named ranges', async () => {
	const { loadWorkbookSheetReferenceRewriter } =
		await import('./workbook-sheet-references.ts')
	const rewrite = await loadWorkbookSheetReferenceRewriter()
	const workbook = createWorkspaceWorkbook()
	const first = workbook.sheets[0]!
	const second = {
		...createWorkspaceWorkbook().sheets[0]!,
		name: 'Archive',
		hidden: true as const,
	}
	workbook.sheets.push(second)
	expect(() => deleteWorkbookSheet(workbook, first.id, rewrite)).toThrow(
		'Leave at least one visible sheet',
	)
	const range = (name: string, sheet: typeof first) => ({
		name,
		sheetId: sheet.id,
		firstRow: sheet.rows[0]!,
		lastRow: sheet.rows[0]!,
		firstColumn: sheet.columns[0]!,
		lastColumn: sheet.columns[0]!,
	})
	workbook.namedRanges = [range('Source', first), range('Archive_Data', second)]
	deleteWorkbookSheet(workbook, second.id, rewrite)
	expect(workbook.sheets.map(({ id }) => id)).toEqual([first.id])
	expect(workbook.namedRanges).toEqual([range('Source', first)])
})

test('structural edits and fill keep spill references attached to their anchors', async () => {
	const {
		loadWorkbookLineReferenceRewriter,
		loadWorkbookSheetReferenceRewriter,
	} = await import('./workbook-sheet-references.ts')
	const { repeatWorkbookInput } = await import('./workspace-workbook.ts')
	const editLines = await loadWorkbookLineReferenceRewriter()
	const rename = await loadWorkbookSheetReferenceRewriter()
	const formula = '=SUM(\'Annual data\'!$A2#)+N("A2#")'
	expect(
		editLines(formula, 'Report', 'Annual data', 'rows', { index: 0, count: 1 }),
	).toBe('=SUM(\'Annual data\'!$A3#)+N("A2#")')
	expect(
		editLines(formula, 'Report', 'Annual data', 'rows', {
			deleted: new Set([1]),
		}),
	).toBe('=SUM(#REF!)+N("A2#")')
	expect(rename(formula, new Map([['annual data', "Year's data"]]))).toBe(
		"=SUM('Year''s data'!$A2#)+N(\"A2#\")",
	)
	expect(rename(formula, new Map([['annual data', null]]))).toBe(
		'=SUM(#REF!)+N("A2#")',
	)
	const sheet = createWorkspaceWorkbook().sheets[0]!
	const filled = await repeatWorkbookInput(
		sheet,
		{ top: 1, bottom: 1, left: 2, right: 2 },
		[0, 2],
		'=SUM(A2#)+SUM($A$2#)+N("A2#")',
	)
	expect(filled[0]?.input).toBe('=SUM(A3#)+SUM($A$2#)+N("A2#")')
})

test('wrap, overflow, and clip stay exclusive across updates and formatting copies', async () => {
	const { applyWorkbookCellUpdate, workbookCellFormatting } =
		await import('./workspace-workbook.ts')
	const wrapped = applyWorkbookCellUpdate(
		{ input: 'Long label' },
		{ wrap: true },
	)
	const flowing = applyWorkbookCellUpdate(wrapped, { overflow: true })
	expect(flowing?.input).toBe('Long label')
	expect(flowing?.wrap).toBeUndefined()
	expect(flowing?.overflow).toBe(true)
	const copied = applyWorkbookCellUpdate(
		{ input: 'Different label', wrap: true },
		workbookCellFormatting(flowing),
	)
	expect(copied?.input).toBe('Different label')
	expect(copied?.wrap).toBeUndefined()
	expect(copied?.overflow).toBe(true)
	expect(
		applyWorkbookCellUpdate(copied, { wrap: true })?.overflow,
	).toBeUndefined()
	const clipped = applyWorkbookCellUpdate(copied, {
		wrap: false,
		overflow: false,
	})
	expect(clipped?.wrap).toBeUndefined()
	expect(clipped?.overflow).toBeUndefined()
})

test('moving a workbook range rewrites references to the moved cells', async () => {
	const { loadWorkbookRangeMoveReferenceRewriter } =
		await import('./workbook-sheet-references.ts')
	const rewrite = await loadWorkbookRangeMoveReferenceRewriter()
	const move = {
		from: { sheet: 'Source', top: 1, bottom: 2, left: 1, right: 2 },
		to: { sheet: "O'Brien", row: 4, column: 3 },
	}
	expect(rewrite('=SUM($B2:C$3)+A1+N("B2")', 'Source', move)).toBe(
		"=SUM('O''Brien'!$D5:E$6)+A1+N(\"B2\")",
	)
	expect(rewrite('=Source!B2+B2', 'Other', move)).toBe("='O''Brien'!D5+B2")
	expect(rewrite('=B2+A1+SUM(A:A)+SUM(A1:B2)', 'Source', move, "O'Brien")).toBe(
		"=D5+'Source'!A1+SUM('Source'!A:A)+SUM('Source'!A1:B2)",
	)
	expect(
		rewrite('=B2#+$C$3', 'Source', {
			...move,
			to: { ...move.to, sheet: 'Source' },
		}),
	).toBe('=D5#+$E$6')
	expect(rewrite('=QuarterlyTotal+B2', 'Source', move, "O'Brien")).toBe(
		'=QuarterlyTotal+D5',
	)
})

test('moving a merged range across sheets rewrites dependents and undoes in one step', async () => {
	const workbook = createWorkspaceWorkbook()
	const [source] = workbook.sheets
	const [destination] = createWorkspaceWorkbook().sheets
	source!.name = 'Source'
	destination!.name = 'Destination'
	workbook.sheets.push(destination!)
	const key = (sheet: typeof source, row: number, column: number) =>
		sheet!.rows[row] + ':' + sheet!.columns[column]
	source!.cells[key(source, 0, 0)] = { input: '=C1', note: 'Keep this' }
	source!.cells[key(source, 0, 2)] = { input: '42' }
	source!.cells[key(source, 1, 0)] = { input: '=$A$1' }
	destination!.cells[key(destination, 2, 1)] = { input: 'Overwrite' }
	source!.merges = [
		{
			id: crypto.randomUUID(),
			firstRow: source!.rows[0]!,
			lastRow: source!.rows[0]!,
			firstColumn: source!.columns[0]!,
			lastColumn: source!.columns[1]!,
		},
	]
	workbook.namedRanges = [
		{
			name: 'MovedHeading',
			sheetId: source!.id,
			firstRow: source!.rows[0]!,
			lastRow: source!.rows[0]!,
			firstColumn: source!.columns[0]!,
			lastColumn: source!.columns[1]!,
		},
		{
			name: 'OriginalArea',
			sheetId: source!.id,
			firstRow: source!.rows[0]!,
			lastRow: source!.rows[1]!,
			firstColumn: source!.columns[0]!,
			lastColumn: source!.columns[1]!,
		},
	]
	const doc = createCollaborativeDocument(
		JSON.stringify(workbook),
		workspaceWorkbookMediaType,
	)
	const history = createWorkbookUndoManager(doc)
	const read = () =>
		readWorkspaceWorkbook(collaborativeContent(doc, workspaceWorkbookMediaType))
	const before = read()
	const move = {
		from: {
			sheetId: source!.id,
			rows: source!.rows.slice(0, 1),
			columns: source!.columns.slice(0, 2),
		},
		to: {
			sheetId: destination!.id,
			row: destination!.rows[2]!,
			column: destination!.columns[1]!,
		},
	}
	await expect(
		moveCollaborativeWorkbookRange(doc, {
			...move,
			expectedCells: { [key(source, 0, 0)]: { input: 'Stale clipboard' } },
		}),
	).rejects.toThrow('The cut cells changed.')
	expect(read()).toEqual(before)
	await moveCollaborativeWorkbookRange(doc, move)
	const [first, second] = read().sheets
	expect(first!.cells[key(source, 0, 0)]).toBeUndefined()
	expect(first!.cells[key(source, 1, 0)]?.input).toBe("='Destination'!$B$3")
	expect(first!.merges).toBeUndefined()
	expect(second!.cells[key(destination, 2, 1)]).toMatchObject({
		input: "='Source'!C1",
		note: 'Keep this',
	})
	expect(second!.merges?.[0]?.firstColumn).toBe(destination!.columns[1])
	expect(second!.merges?.[0]?.lastColumn).toBe(destination!.columns[2])
	expect(read().namedRanges).toEqual([
		{
			name: 'MovedHeading',
			sheetId: destination!.id,
			firstRow: destination!.rows[2],
			lastRow: destination!.rows[2],
			firstColumn: destination!.columns[1],
			lastColumn: destination!.columns[2],
		},
		workbook.namedRanges[1],
	])
	history.undo()
	expect(read()).toEqual(before)
	history.destroy()
	doc.destroy()
})

test('cutting part of a rule moves the covered cells and keeps the rest of the rule', async () => {
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const key = (row: number, column: number) =>
		sheet.rows[row] + ':' + sheet.columns[column]
	const range = {
		id: crypto.randomUUID(),
		createdAt: new Date().toISOString(),
		firstRow: sheet.rows[0]!,
		lastRow: sheet.rows[2]!,
		firstColumn: sheet.columns[0]!,
		lastColumn: sheet.columns[0]!,
	}
	sheet.dropdowns = [
		{ ...range, options: ['Ready'] },
		{
			...range,
			id: crypto.randomUUID(),
			firstColumn: sheet.columns[2]!,
			lastColumn: sheet.columns[2]!,
			options: ['Other'],
		},
	]
	sheet.conditionalFormats = [
		{
			...range,
			id: crypto.randomUUID(),
			kind: 'formula',
			color: 'green',
			value: '=A1="Ready"',
			underline: true,
		},
	]
	sheet.cells[key(1, 0)] = { input: 'Ready' }
	sheet.cells[key(1, 2)] = { input: 'Other' }
	const doc = createCollaborativeDocument(
		JSON.stringify(workbook),
		workspaceWorkbookMediaType,
	)
	const history = createWorkbookUndoManager(doc)
	const read = () =>
		readWorkspaceWorkbook(collaborativeContent(doc, workspaceWorkbookMediaType))
			.sheets[0]!
	const before = read()
	await moveCollaborativeWorkbookRange(doc, {
		from: {
			sheetId: sheet.id,
			rows: [sheet.rows[1]!],
			columns: [sheet.columns[0]!],
		},
		to: { sheetId: sheet.id, row: sheet.rows[1]!, column: sheet.columns[2]! },
	})
	const after = read()
	expect(after.cells[key(1, 2)]?.input).toBe('Ready')
	expect(after.dropdowns).toHaveLength(5)
	expect(
		after.dropdowns?.find(({ firstRow }) => firstRow === sheet.rows[1]),
	).toMatchObject({
		firstColumn: sheet.columns[2],
		options: ['Ready'],
	})
	expect(after.conditionalFormats).toHaveLength(3)
	expect(
		after.conditionalFormats?.find(
			({ firstRow }) => firstRow === sheet.rows[1],
		),
	).toMatchObject({
		firstColumn: sheet.columns[2],
		value: '=C2="Ready"',
	})
	expect(
		after.conditionalFormats?.find(({ firstRow }) => firstRow === sheet.rows[2])
			?.value,
	).toBe('=A3="Ready"')
	history.undo()
	expect(read()).toEqual(before)
	history.destroy()
	doc.destroy()
})
