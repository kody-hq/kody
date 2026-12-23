import { expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { parseWorkbookRangeLink } from './workbook-range-link.ts'
import { workbookRangeLinkSchema } from './workbook-range-link-schema.ts'
import {
	collaborativeContent,
	createCollaborativeDocument,
	createWorkbookUndoManager,
	appendCollaborativeWorkbookLine,
	addCollaborativeWorkbookSheets,
	moveCollaborativeWorkbookSheet,
	renameCollaborativeWorkbookSheet,
	setCollaborativeWorkbookSheetHidden,
	setCollaborativeWorkbookSheetTabColor,
	addCollaborativeWorkbookNamedRange,
	setCollaborativeWorkbookFreeze,
	setCollaborativeWorkbookGridlines,
	setCollaborativeWorkbookChart,
	setWorkbookDropdown,
	setCollaborativeWorkbookPivot,
	updateCollaborativeWorkbookCells,
	replaceCollaborativeContent,
} from './collaborative-document.ts'
import {
	readWorkspaceWorkbook,
	patchWorkspaceWorkbook,
	appendWorkbookLines,
	createWorkspaceWorkbook,
	duplicateWorkbookSheet,
	fillWorkbookRange,
	extendWorkbookFill,
	pasteWorkbookRange,
	cycleWorkbookReference,
	summarizeWorkbookPivot,
	workbookPivotDetailRows,
	workbookCellNumber,
	workbookTypedDateFormat,
	workbookTypedFormattedNumber,
	workbookOutlierIndexes,
	convertWorkbookNumericText,
	workbookHistogram,
	setWorkbookChart,
	aggregateWorkbookChartRecords,
	setWorkbookNamedRange,
	workbookPatchSchema,
	sortWorkbookRange,
	randomizeWorkbookRange,
	workspaceWorkbookMediaType,
	type WorkspaceWorkbook,
} from './workspace-workbook.ts'

test('workbook range links carry exactly five UUIDs in sheet and bounds order', () => {
	const [sheetId, firstRow, firstColumn, lastRow, lastColumn] = Array.from(
		{ length: 5 },
		() => crypto.randomUUID(),
	)
	const link = [sheetId, firstRow, firstColumn, lastRow, lastColumn].join(':')
	expect(workbookRangeLinkSchema.parse(link)).toBe(link)
	expect(parseWorkbookRangeLink(link)).toEqual({
		sheetId,
		firstRow,
		firstColumn,
		lastRow,
		lastColumn,
	})
	expect(
		workbookRangeLinkSchema.safeParse(link.replace(sheetId!, 'not-a-uuid'))
			.success,
	).toBe(false)
	expect(parseWorkbookRangeLink(link + ':' + sheetId)).toBeUndefined()
})

test('the surrounding data region stops at blank rows and columns', async () => {
	const { workbookDataRegion } = await import('./workspace-workbook.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const sheet = workbookSheetFromRows(
		[
			['Name', 'Amount', '', 'Separate'],
			['North', '2', '', 'Area'],
			['South', '', '', 'Value'],
			['', '', '', ''],
			['Other', '5', '', ''],
		],
		'Sheet',
	)
	expect(workbookDataRegion(sheet, 1, 1)).toEqual({
		top: 0,
		bottom: 2,
		left: 0,
		right: 1,
	})
	expect(workbookDataRegion(sheet, 3, 0)).toEqual({
		top: 3,
		bottom: 3,
		left: 0,
		right: 0,
	})
})

test('separator detection ignores quoted delimiters and leaves tied candidates open', async () => {
	const { detectWorkbookSeparator } = await import('./csv-preview.ts')
	expect(
		detectWorkbookSeparator(['North|"Ready, reviewed"', 'South|Waiting']),
	).toBe('|')
	expect(
		detectWorkbookSeparator(['North,Needs review', 'South,In progress']),
	).toBe(',')
	expect(detectWorkbookSeparator(['North South'])).toBe(' ')
	expect(detectWorkbookSeparator(['North,South;West'])).toBeUndefined()
	expect(detectWorkbookSeparator(['"North, South"'])).toBeUndefined()
})

test('custom delimiters are literal and preserve quoted fields', async () => {
	const { parseDelimitedPreview } = await import('./csv-preview.ts')
	expect(parseDelimitedPreview('one|"two|three"|', '|')).toEqual([
		['one', 'two|three', ''],
	])
	expect(parseDelimitedPreview('one💠two', '💠')).toEqual([['one', 'two']])
	expect(parseDelimitedPreview('one]two', ']')).toEqual([['one', 'two']])
	expect(parseDelimitedPreview('one', '')).toBeNull()
})

test('pasting a copied range into an exact multiple repeats formatting and shifts formulas for each tile', async () => {
	const sheet = createWorkspaceWorkbook().sheets[0]!
	const clipboard = {
		version: 1 as const,
		row: 0,
		column: 0,
		rows: [[{ input: '=A2+$A$1', bold: true as const }, { input: 'label' }]],
	}
	const updates = await pasteWorkbookRange(sheet, clipboard, 2, 2, {
		height: 2,
		width: 4,
	})
	expect(updates).toHaveLength(8)
	for (const [row, column, input] of [
		[2, 2, '=C4+$A$1'],
		[2, 4, '=E4+$A$1'],
		[3, 2, '=C5+$A$1'],
		[3, 4, '=E5+$A$1'],
	] as const) {
		const key = sheet.rows[row] + ':' + sheet.columns[column]
		expect(updates.find((update) => update.key === key)).toMatchObject({
			input,
			bold: true,
		})
	}
	const oneAxis = await pasteWorkbookRange(sheet, clipboard, 2, 2, {
		height: 2,
		width: 3,
	})
	expect(oneAxis.map(({ input }) => input)).toEqual([
		'=C4+$A$1',
		'label',
		'=C5+$A$1',
		'label',
	])
})

test('transposed paste preserves notes and links and transposes border edges', async () => {
	const sheet = createWorkspaceWorkbook().sheets[0]!
	const updates = await pasteWorkbookRange(
		sheet,
		{
			version: 1,
			row: 0,
			column: 0,
			rows: [
				[
					{
						input: 'Reference',
						note: 'Read first',
						link: 'https://example.com',
						borders: ['top', 'right'],
					},
					null,
				],
			],
		},
		2,
		2,
		undefined,
		'transposed',
	)
	expect(updates).toMatchObject([
		{
			key: sheet.rows[2] + ':' + sheet.columns[2],
			note: 'Read first',
			link: 'https://example.com',
			borders: ['left', 'bottom'],
		},
		{
			key: sheet.rows[3] + ':' + sheet.columns[2],
			note: null,
			link: null,
			borders: null,
		},
	])
})

test('a duplicated sheet is inserted next to its source and keeps its cells', () => {
	const workbook = createWorkspaceWorkbook()
	const original = workbook.sheets[0]!
	original.cells[original.rows[0] + ':' + original.columns[0]] = {
		input: 'Original',
	}
	const following = createWorkspaceWorkbook().sheets[0]!
	following.name = 'Following'
	workbook.sheets.push(following)
	const doc = createCollaborativeDocument(
		JSON.stringify(workbook),
		workspaceWorkbookMediaType,
	)
	const peer = new Y.Doc()
	Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc))
	const duplicate = duplicateWorkbookSheet(original)
	const peerCopy = duplicateWorkbookSheet(original)
	peerCopy.name = 'Peer copy'
	const history = createWorkbookUndoManager(doc)
	addCollaborativeWorkbookSheets(peer, [peerCopy], undefined, original.id)
	addCollaborativeWorkbookSheets(doc, [duplicate], undefined, original.id)
	const updated = JSON.parse(
		collaborativeContent(doc, workspaceWorkbookMediaType),
	) as WorkspaceWorkbook
	expect(updated.sheets.map((sheet) => sheet.id)).toEqual([
		original.id,
		duplicate.id,
		following.id,
	])
	expect(Object.values(updated.sheets[1]!.cells)).toEqual([
		{ input: 'Original' },
	])
	Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer))
	const merged = readWorkspaceWorkbook(
		collaborativeContent(doc, workspaceWorkbookMediaType),
	).sheets
	expect(merged.map(({ id }) => id).slice(1, -1)).toEqual(
		expect.arrayContaining([duplicate.id, peerCopy.id]),
	)
	expect(merged).toHaveLength(4)
	expect(merged[0]?.id).toBe(original.id)
	expect(merged[3]?.id).toBe(following.id)
	history.undo()
	expect(
		readWorkspaceWorkbook(
			collaborativeContent(doc, workspaceWorkbookMediaType),
		).sheets.map(({ id }) => id),
	).toEqual([original.id, peerCopy.id, following.id])
	history.redo()
	expect(
		readWorkspaceWorkbook(
			collaborativeContent(doc, workspaceWorkbookMediaType),
		).sheets.find(({ id }) => id === duplicate.id)?.cells,
	).toEqual(duplicate.cells)
	peer.destroy()
	doc.destroy()
})

test('concurrent workbook edits to different cells survive checkpoint serialization', () => {
	const row = crypto.randomUUID()
	const columns = [crypto.randomUUID(), crypto.randomUUID()]
	const workbook: WorkspaceWorkbook = {
		version: 1,
		sheets: [
			{
				id: crypto.randomUUID(),
				name: 'Sheet 1',
				rows: [row],
				columns,
				cells: {},
			},
		],
	}
	const mediaType = workspaceWorkbookMediaType
	const first = createCollaborativeDocument(JSON.stringify(workbook), mediaType)
	const second = new Y.Doc()
	Y.applyUpdate(second, Y.encodeStateAsUpdate(first))
	for (const [index, doc] of [first, second].entries()) {
		const draft = readWorkspaceWorkbook(collaborativeContent(doc, mediaType))
		draft.sheets[0]!.cells[row + ':' + columns[index]] = {
			input: String(index + 1),
		}
		replaceCollaborativeContent(doc, mediaType, JSON.stringify(draft))
	}
	Y.applyUpdate(first, Y.encodeStateAsUpdate(second))
	Y.applyUpdate(second, Y.encodeStateAsUpdate(first))
	const expected = Object.fromEntries(
		columns.map((column, index) => [
			row + ':' + column,
			{ input: String(index + 1) },
		]),
	)
	for (const doc of [first, second]) {
		expect(
			readWorkspaceWorkbook(collaborativeContent(doc, mediaType)).sheets[0]!
				.cells,
		).toEqual(expected)
		doc.destroy()
	}
})

test('formula display reads references and reports circular dependencies', async () => {
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const row = crypto.randomUUID()
	const columns = Array.from({ length: 6 }, () => crypto.randomUUID())
	const keys = columns.map((column) => row + ':' + column)
	const sheet = {
		id: crypto.randomUUID(),
		name: 'Sheet 1',
		rows: [row],
		columns,
		cells: Object.fromEntries(
			['10', '=A1*2+3', '=D1', '=C1', '=SUM(A1:B1)', '=SUM(C1:D1)'].map(
				(input, index) => [keys[index]!, { input }],
			),
		),
	}
	const calculate = await calculateWorkbook({ version: 1, sheets: [sheet] })
	const display = (key: string) => calculate(sheet.id, key)
	expect(display(keys[1]!)).toBe('23')
	expect(display(keys[2]!)).toBe('#CYCLE!')
	expect(display(keys[4]!)).toBe('33')
	expect(display(keys[5]!)).toBe('#CYCLE!')
})

test('CSV import and export preserve quoted text and export calculated values', async () => {
	const { workbookSheetFromDelimitedText, workbookSheetToDelimitedText } =
		await import('./workbook-csv.ts')
	const sheet = workbookSheetFromDelimitedText(
		'"hello, ""world""",3,=$B$1*2\r\n"two\nlines",,',
		'Imported',
	)
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const calculate = await calculateWorkbook({ version: 1, sheets: [sheet] })
	expect(
		workbookSheetToDelimitedText(sheet, (key) => calculate(sheet.id, key)),
	).toBe('"hello, ""world""","3","6"\r\n"two\nlines","",""')
})

test('Excel export preserves tabs, text, and formula definitions', async () => {
	const { workbookToXlsx, workbookFromXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromDelimitedText } = await import('./workbook-csv.ts')
	const { default: JSZip } = await import('jszip')
	const { default: readXlsxFile } = await import('read-excel-file/universal')
	const source = workbookSheetFromDelimitedText('4,=A1*2,0.25,,', 'Totals')
	const percentKey = source.rows[0] + ':' + source.columns[2]
	source.cells[percentKey] = { input: '0.25', format: 'percent' }
	source.cells[source.rows[0] + ':' + source.columns[3]] = { input: '=A1=4' }
	source.cells[source.rows[0] + ':' + source.columns[4]] = { input: '="Ready"' }

	source.cells[source.rows[0] + ':' + source.columns[1]]!.note =
		'Forecast basis'
	source.cells[source.rows[0] + ':' + source.columns[4]]!.link =
		'https://example.com/review'
	source.columns.push(crypto.randomUUID())
	source.cells[source.rows[0] + ':' + source.columns[5]] = {
		input: '',
		note: 'Blank cell note',
	}
	const bytes = await workbookToXlsx({
		version: 1,
		sheets: [source, workbookSheetFromDelimitedText('"<sample>"', 'Notes')],
	})
	const sheets = await readXlsxFile(bytes)
	expect(sheets.map((sheet) => sheet.sheet)).toEqual(['Totals', 'Notes'])
	expect(sheets[1]?.data).toEqual([['<sample>']])
	const { sheets: imported } = await workbookFromXlsx(bytes)
	const totals = imported[0]!
	expect(totals.cells[totals.rows[0] + ':' + totals.columns[2]]).toEqual({
		input: '0.25',
		format: 'percent',
	})
	expect(totals.cells[totals.rows[0] + ':' + totals.columns[1]]?.input).toBe(
		'=A1*2',
	)
	const { read } = await import('xlsx')
	expect(read(bytes, { type: 'array' }).Sheets.Totals?.B1).toMatchObject({
		t: 'n',
		f: 'A1*2',
		v: 8,
	})

	const exported = read(bytes, { type: 'array' }).Sheets.Totals
	expect(exported?.D1).toMatchObject({ t: 'b', f: 'A1=4', v: true })
	expect(exported?.E1).toMatchObject({ t: 's', f: '"Ready"', v: 'Ready' })

	expect(totals.cells[totals.rows[0] + ':' + totals.columns[1]]?.note).toBe(
		'Forecast basis',
	)
	expect(totals.cells[totals.rows[0] + ':' + totals.columns[5]]?.note).toBe(
		'Blank cell note',
	)
	expect(totals.cells[totals.rows[0] + ':' + totals.columns[4]]?.link).toBe(
		'https://example.com/review',
	)
	const zip = await JSZip.loadAsync(bytes)
	expect(await zip.file('xl/worksheets/sheet1.xml')?.async('string')).toContain(
		'<f>A1*2</f>',
	)
})

test('explicit text cells display formula-like inputs literally', async () => {
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const sheet = workbookSheetFromRows([['=2+2', '5', '', '']], 'Sheet', {
		formulaLikeText: true,
	})
	const keys = sheet.columns.map((column) => sheet.rows[0] + ':' + column)
	sheet.cells[keys[2]!] = { input: '=SUM(A1:B1)' }
	sheet.cells[keys[3]!] = { input: '=A1' }
	const calculate = await calculateWorkbook({ version: 1, sheets: [sheet] })
	expect(keys.map((key) => calculate.number(sheet.id, key))).toEqual([
		undefined,
		5,
		5,
		undefined,
	])
	expect(keys.map((key) => calculate(sheet.id, key))).toEqual([
		'=2+2',
		'5',
		'5',
		'=2+2',
	])
})

test('a duplicated sheet calculates even when the browser has no idle time', async () => {
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const { FFormula } = await import('@univerjs/engine-formula/facade')
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	sheet.cells[sheet.rows[0] + ':' + sheet.columns[0]] = { input: '21' }
	sheet.cells[sheet.rows[0] + ':' + sheet.columns[1]] = { input: '=A1*2' }
	const copied = duplicateWorkbookSheet(sheet)
	workbook.sheets.push(copied)
	const idleCallbacks = vi
		.spyOn(FFormula.prototype, 'calculationResultApplied')
		.mockReturnValue({ dispose() {} })
	try {
		const result = await calculateWorkbook(workbook)
		expect(result(copied.id, copied.rows[0] + ':' + copied.columns[1])).toBe(
			'42',
		)
	} finally {
		idleCallbacks.mockRestore()
	}
})

test('formulas can read values in another sheet', async () => {
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const inputs = workbookSheetFromRows([['21']], 'Budget inputs')
	const report = workbookSheetFromRows(
		[["=IF('Budget inputs'!$A$1>20,'Budget inputs'!A1*2,0)"]],
		'Summary',
	)
	const display = await calculateWorkbook({
		version: 1,
		sheets: [inputs, report],
	})
	expect(display(report.id, report.rows[0] + ':' + report.columns[0])).toBe(
		'42',
	)
})

test('workbook undo preserves remote edits, including newer writes to the same cell', () => {
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const keys = sheet.columns
		.slice(0, 3)
		.map((column) => sheet.rows[0] + ':' + column)
	const [firstKey, secondKey, thirdKey] = keys as [string, string, string]
	const mediaType = workspaceWorkbookMediaType
	const local = createCollaborativeDocument(JSON.stringify(workbook), mediaType)
	const peer = new Y.Doc()
	const undo = createWorkbookUndoManager(local)
	updateCollaborativeWorkbookCells(local, sheet.id, [
		{ key: firstKey, input: 'local' },
		{ key: secondKey, input: 'also local' },
	])
	Y.applyUpdate(peer, Y.encodeStateAsUpdate(local))
	updateCollaborativeWorkbookCells(peer, sheet.id, [
		{ key: secondKey, input: 'peer overwrite' },
		{ key: thirdKey, input: 'peer only' },
	])
	Y.applyUpdate(local, Y.encodeStateAsUpdate(peer), 'remote')
	undo.undo()
	expect(
		readWorkspaceWorkbook(collaborativeContent(local, mediaType)).sheets[0]!
			.cells,
	).toEqual({
		[secondKey]: { input: 'peer overwrite' },
		[thirdKey]: { input: 'peer only' },
	})
	undo.redo()
	expect(
		readWorkspaceWorkbook(collaborativeContent(local, mediaType)).sheets[0]!
			.cells,
	).toEqual({
		[firstKey]: { input: 'local' },
		[secondKey]: { input: 'peer overwrite' },
		[thirdKey]: { input: 'peer only' },
	})
	undo.destroy()
	local.destroy()
	peer.destroy()
})

test('duplicating a workbook sheet remaps cells and preserves formats and formulas', () => {
	const sheet = createWorkspaceWorkbook().sheets[0]!
	const key = sheet.rows[0] + ':' + sheet.columns[1]
	sheet.cells[key] = { input: '=A1/100', format: 'percent' }
	const copy = duplicateWorkbookSheet(sheet)
	const copyKey = copy.rows[0] + ':' + copy.columns[1]
	expect(copy.id).not.toBe(sheet.id)
	expect(copy.rows).not.toContain(sheet.rows[0])
	expect(copy.columns).not.toContain(sheet.columns[1])
	expect(copy.cells[copyKey]).toEqual(sheet.cells[key])
	expect(copy.cells[copyKey]).not.toBe(sheet.cells[key])
})

test('fill right adjusts relative references and copies format without interpreting literal text', async () => {
	const sheet = createWorkspaceWorkbook().sheets[0]!
	const key = (row: number, column: number) =>
		sheet.rows[row] + ':' + sheet.columns[column]
	sheet.cells[key(0, 0)] = {
		input: '=B2+$C$7+$D3+E$4',
		format: 'currency',
		bold: true,
	}
	sheet.cells[key(1, 0)] = { input: '=B2', format: 'text' }
	const changes = await fillWorkbookRange(
		sheet,
		{ top: 0, bottom: 1, left: 0, right: 1 },
		'right',
	)
	expect(changes).toEqual([
		{
			key: key(0, 1),
			input: '=C2+$C$7+$D3+F$4',
			format: 'currency',
			numberFormatCode: null,
			bold: true,
			italic: false,
			underline: false,
			strikethrough: false,
			checkbox: false,
			alignment: null,
			verticalAlignment: null,
			fontSize: null,
			fontFamily: null,
			wrap: false,
			overflow: false,
			rotation: null,
			textColor: null,
			fillColor: null,
			borders: null,
			note: null,
			link: null,
		},
		{
			key: key(1, 1),
			input: '=B2',
			format: 'text',
			numberFormatCode: null,
			bold: false,
			italic: false,
			underline: false,
			strikethrough: false,
			checkbox: false,
			alignment: null,
			verticalAlignment: null,
			fontSize: null,
			fontFamily: null,
			wrap: false,
			overflow: false,
			rotation: null,
			textColor: null,
			fillColor: null,
			borders: null,
			note: null,
			link: null,
		},
	])
})

test('undoing a sheet rename keeps rows appended by a collaborator', async () => {
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const mediaType = workspaceWorkbookMediaType
	const local = createCollaborativeDocument(JSON.stringify(workbook), mediaType)
	const peer = new Y.Doc()
	Y.applyUpdate(peer, Y.encodeStateAsUpdate(local))
	const history = createWorkbookUndoManager(local)
	await renameCollaborativeWorkbookSheet(local, sheet.id, 'Results')
	appendCollaborativeWorkbookLine(peer, sheet.id, 'rows')
	Y.applyUpdate(local, Y.encodeStateAsUpdate(peer))
	history.undo()
	const read = () =>
		readWorkspaceWorkbook(collaborativeContent(local, mediaType)).sheets[0]!
	expect(read().name).toBe(sheet.name)
	expect(read().rows).toHaveLength(sheet.rows.length + 1)
	history.redo()
	expect(read().name).toBe('Results')
	expect(read().rows).toHaveLength(sheet.rows.length + 1)
	local.destroy()
	peer.destroy()
})

test('separate freeze changes merge across collaborators and survive a checkpoint', () => {
	const workbook = createWorkspaceWorkbook()
	const sheetId = workbook.sheets[0]!.id
	const mediaType = workspaceWorkbookMediaType
	const local = createCollaborativeDocument(JSON.stringify(workbook), mediaType)
	const peer = new Y.Doc()
	Y.applyUpdate(peer, Y.encodeStateAsUpdate(local))
	const history = createWorkbookUndoManager(local)
	setCollaborativeWorkbookFreeze(local, sheetId, 'row', 3)
	setCollaborativeWorkbookFreeze(peer, sheetId, 'column', true)
	Y.applyUpdate(local, Y.encodeStateAsUpdate(peer))
	history.undo()
	const undone = readWorkspaceWorkbook(collaborativeContent(local, mediaType))
		.sheets[0]!
	expect(undone.frozenRow).toBeUndefined()
	expect(undone.frozenColumn).toBe(true)
	history.redo()
	setCollaborativeWorkbookGridlines(local, sheetId, false)
	history.undo()
	expect(
		readWorkspaceWorkbook(collaborativeContent(local, mediaType)).sheets[0]
			?.hideGridlines,
	).toBeUndefined()
	history.redo()
	const content = collaborativeContent(local, mediaType)
	expect(readWorkspaceWorkbook(content).sheets[0]).toMatchObject({
		frozenRow: 3,
		frozenColumn: true,
		hideGridlines: true,
	})
	const reopened = createCollaborativeDocument(content, mediaType)
	setCollaborativeWorkbookFreeze(reopened, sheetId, 'row', false)
	const updated = readWorkspaceWorkbook(
		collaborativeContent(reopened, mediaType),
	).sheets[0]!
	expect(updated.frozenRow).toBeUndefined()
	expect(updated.frozenColumn).toBe(true)
	local.destroy()
	peer.destroy()
	reopened.destroy()
})

test('concurrent row additions merge and survive later sheet additions', () => {
	const initial = createWorkspaceWorkbook()
	const sheet = initial.sheets[0]!
	const mediaType = workspaceWorkbookMediaType
	const local = createCollaborativeDocument(JSON.stringify(initial), mediaType)
	const peer = new Y.Doc()
	Y.applyUpdate(peer, Y.encodeStateAsUpdate(local))
	const history = createWorkbookUndoManager(local)
	appendCollaborativeWorkbookLine(local, sheet.id, 'rows')
	appendCollaborativeWorkbookLine(peer, sheet.id, 'rows')
	const localRows = readWorkspaceWorkbook(
		collaborativeContent(local, mediaType),
	).sheets[0]!.rows
	const peerRows = readWorkspaceWorkbook(collaborativeContent(peer, mediaType))
		.sheets[0]!.rows
	Y.applyUpdate(local, Y.encodeStateAsUpdate(peer))
	Y.applyUpdate(peer, Y.encodeStateAsUpdate(local))
	const merged = readWorkspaceWorkbook(collaborativeContent(local, mediaType))
		.sheets[0]!.rows
	expect(merged.slice(0, sheet.rows.length)).toEqual(sheet.rows)
	expect(new Set(merged.slice(sheet.rows.length))).toEqual(
		new Set([localRows.at(-1), peerRows.at(-1)]),
	)
	expect(collaborativeContent(local, mediaType)).toBe(
		collaborativeContent(peer, mediaType),
	)
	history.undo()
	expect(
		readWorkspaceWorkbook(collaborativeContent(local, mediaType)).sheets[0]!
			.rows,
	).toEqual(peerRows)
	history.redo()
	expect(
		readWorkspaceWorkbook(collaborativeContent(local, mediaType)).sheets[0]!
			.rows,
	).toEqual(merged)
	addCollaborativeWorkbookSheets(local, [
		{ ...createWorkspaceWorkbook().sheets[0]!, name: 'New sheet' },
	])
	const key = localRows.at(-1) + ':' + sheet.columns[0]
	updateCollaborativeWorkbookCells(local, sheet.id, [
		{ key, input: 'appended' },
	])
	const updated = readWorkspaceWorkbook(collaborativeContent(local, mediaType))
		.sheets[0]!
	expect(updated.rows).toEqual(merged)
	expect(updated.cells[key]?.input).toBe('appended')
	const fromAgent = readWorkspaceWorkbook(
		collaborativeContent(local, mediaType),
	)
	const agentColumns = [crypto.randomUUID(), crypto.randomUUID()]
	appendWorkbookLines(fromAgent, {
		sheet_id: sheet.id,
		axis: 'columns',
		ids: agentColumns,
	})
	replaceCollaborativeContent(local, mediaType, JSON.stringify(fromAgent))
	expect(
		readWorkspaceWorkbook(collaborativeContent(local, mediaType)).sheets[0]!
			.columns,
	).toEqual([...sheet.columns, ...agentColumns])
	local.destroy()
	peer.destroy()
})

test('checkbox values are booleans in formulas and Excel exports', async () => {
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const key = (column: number) => sheet.rows[0] + ':' + sheet.columns[column]
	sheet.cells[key(0)] = { input: 'TRUE', checkbox: true }
	sheet.cells[key(1)] = { input: '=IF(A1,7,0)' }
	sheet.cells[key(2)] = { input: 'TRUE', format: 'text' }
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const calculate = await calculateWorkbook(workbook)
	expect(calculate(sheet.id, key(1))).toBe('7')
	const { workbookToXlsx, workbookFromXlsx } =
		await import('./workbook-xlsx.ts')
	const { read, utils } = await import('xlsx')
	const bytes = await workbookToXlsx(workbook)
	const source = read(bytes, { type: 'array' }).Sheets[sheet.name]!
	expect(source[utils.encode_cell({ r: 0, c: 0 })]).toMatchObject({
		t: 'b',
		v: true,
	})
	const {
		sheets: [imported],
	} = await workbookFromXlsx(bytes)
	expect(
		imported?.cells[imported.rows[0] + ':' + imported.columns[2]],
	).toMatchObject({ input: 'TRUE', format: 'text' })
})

test('sorting rows keeps their formats and shifts relative formulas', async () => {
	const sheet = createWorkspaceWorkbook().sheets[0]!
	const key = (row: number, column: number) =>
		sheet.rows[row] + ':' + sheet.columns[column]
	sheet.cells[key(0, 0)] = { input: '10' }
	sheet.cells[key(1, 0)] = { input: '2' }
	sheet.cells[key(1, 1)] = { input: '=A2*$D$1', bold: true, format: 'currency' }
	const changes = await sortWorkbookRange(
		sheet,
		{
			top: 0,
			bottom: 2,
			left: 0,
			right: 1,
		},
		{ rules: [{ column: sheet.columns[0]!, direction: 'ascending' }] },
		(key) => (key in sheet.cells ? Number(sheet.cells[key]!.input) : ''),
	)
	expect(changes).toHaveLength(4)
	expect(changes).toContainEqual(
		expect.objectContaining({ key: key(0, 0), input: '2' }),
	)
	expect(changes).toContainEqual(
		expect.objectContaining({
			key: key(0, 1),
			input: '=A1*$D$1',
			bold: true,
			format: 'currency',
		}),
	)
})

test('randomizing a range keeps each row together and adjusts relative formulas', async () => {
	const sheet = createWorkspaceWorkbook().sheets[0]!
	const key = (row: number, column: number) =>
		sheet.rows[row] + ':' + sheet.columns[column]
	for (const [row, input] of ['Alpha', 'Beta', 'Gamma'].entries()) {
		sheet.cells[key(row, 0)] = { input }
		sheet.cells[key(row, 1)] = { input: '=A' + (row + 1), bold: true }
		sheet.cells[key(row, 2)] = { input: 'Outside the range' }
	}
	const updates = await randomizeWorkbookRange(
		sheet,
		{ top: 0, bottom: 2, left: 0, right: 1 },
		() => 0,
	)
	expect(updates.map(({ key, input }) => [key, input])).toEqual([
		[key(0, 0), 'Beta'],
		[key(0, 1), '=A1'],
		[key(1, 0), 'Gamma'],
		[key(1, 1), '=A2'],
		[key(2, 0), 'Alpha'],
		[key(2, 1), '=A3'],
	])
	expect(updates.filter(({ bold }) => bold)).toHaveLength(3)
})

test('a formatting-only workbook patch preserves input and can clear styles independently', () => {
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const rowId = sheet.rows[0]!
	const columnId = sheet.columns[0]!
	const key = rowId + ':' + columnId
	sheet.cells[key] = { input: '=2+2', format: 'number', bold: true }
	const location = { sheet_id: sheet.id, row_id: rowId, column_id: columnId }
	const content = patchWorkspaceWorkbook(JSON.stringify(workbook), [
		{
			...location,
			italic: true,
			underline: true,
			strikethrough: true,
			bold: false,
			format: null,
		},
	])
	expect(readWorkspaceWorkbook(content).sheets[0]!.cells[key]).toEqual({
		input: '=2+2',
		italic: true,
		underline: true,
		strikethrough: true,
	})
	const withCode = patchWorkspaceWorkbook(content, [
		{ ...location, numberFormatCode: '0000' },
	])
	expect(readWorkspaceWorkbook(withCode).sheets[0]!.cells[key]).toMatchObject({
		input: '=2+2',
		numberFormatCode: '0000',
	})
	const cleared = patchWorkspaceWorkbook(withCode, [
		{ ...location, numberFormatCode: null },
	])
	expect(readWorkspaceWorkbook(cleared).sheets[0]!.cells[key]).toEqual(
		readWorkspaceWorkbook(content).sheets[0]!.cells[key],
	)
})

test('chart patches validate range, ID, and bucket size before updating a workbook', () => {
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const chart = {
		id: crypto.randomUUID(),
		kind: 'histogram' as const,
		bucketSize: 5,
		firstRow: sheet.rows[0]!,
		lastRow: sheet.rows[1]!,
		firstColumn: sheet.columns[0]!,
		lastColumn: sheet.columns[1]!,
		header: false,
	}
	const parsed = workbookPatchSchema.parse({
		file_id: crypto.randomUUID(),
		write_id: crypto.randomUUID(),
		base_revision_id: crypto.randomUUID(),
		chart: { sheet_id: sheet.id, chart_id: chart.id, chart },
	}).chart!
	expect(
		setWorkbookChart(workbook, parsed.sheet_id, parsed.chart_id, parsed.chart),
	).toBe(true)
	expect(() =>
		setWorkbookChart(workbook, sheet.id, chart.id, { ...chart, bucketSize: 0 }),
	).toThrow()
	expect(() =>
		setWorkbookChart(workbook, sheet.id, chart.id, {
			...chart,
			id: crypto.randomUUID(),
		}),
	).toThrow()
	expect(() =>
		setWorkbookChart(workbook, sheet.id, chart.id, {
			...chart,
			lastRow: crypto.randomUUID(),
		}),
	).toThrow('Choose a range on this sheet.')
	expect(sheet.charts).toEqual([chart])
	expect(setWorkbookChart(workbook, sheet.id, chart.id, null)).toBe(true)
	expect(sheet.charts).toBeUndefined()
})

test('chart aggregation keeps first appearance order and ignores missing measures', () => {
	const records = [
		{ id: '1', label: 'North', values: [2, undefined] },
		{ id: '2', label: 'South', values: [3, undefined] },
		{ id: '3', label: 'North', values: [4, 10] },
	]
	expect(aggregateWorkbookChartRecords(records, 'sum')).toEqual([
		{ id: '1', label: 'North', values: [6, 10] },
		{ id: '2', label: 'South', values: [3, undefined] },
	])
	expect(aggregateWorkbookChartRecords(records, 'average')[0]?.values).toEqual([
		3, 10,
	])
	expect(aggregateWorkbookChartRecords(records, 'count')[0]?.values).toEqual([
		2, 1,
	])
})

test('charts survive workbook checkpoints and remap when a sheet is duplicated', () => {
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const mediaType = workspaceWorkbookMediaType
	const doc = createCollaborativeDocument(JSON.stringify(workbook), mediaType)
	const chart = {
		id: crypto.randomUUID(),
		kind: 'column' as const,
		firstRow: sheet.rows[0]!,
		lastRow: sheet.rows[1]!,
		firstColumn: sheet.columns[0]!,
		lastColumn: sheet.columns[1]!,
		header: true,
		placement: {
			row: sheet.rows[3]!,
			column: sheet.columns[4]!,
			width: 416,
			height: 236,
		},
	}
	const history = createWorkbookUndoManager(doc)
	setCollaborativeWorkbookChart(doc, sheet.id, chart.id, chart)
	history.undo()
	expect(
		readWorkspaceWorkbook(collaborativeContent(doc, mediaType)).sheets[0]
			?.charts,
	).toBeUndefined()
	history.redo()
	const content = collaborativeContent(doc, mediaType)
	const reopened = createCollaborativeDocument(content, mediaType)
	const restored = readWorkspaceWorkbook(
		collaborativeContent(reopened, mediaType),
	).sheets[0]!
	expect(restored.charts).toEqual([chart])
	const copied = duplicateWorkbookSheet(restored)
	expect(copied.charts?.[0]).toMatchObject({
		firstRow: copied.rows[0],
		lastRow: copied.rows[1],
		firstColumn: copied.columns[0],
		lastColumn: copied.columns[1],
		placement: {
			row: copied.rows[3],
			column: copied.columns[4],
			width: 416,
			height: 236,
		},
	})
	setCollaborativeWorkbookChart(reopened, sheet.id, chart.id, null)
	expect(
		readWorkspaceWorkbook(collaborativeContent(reopened, mediaType)).sheets[0]!
			.charts,
	).toBeUndefined()
	doc.destroy()
	reopened.destroy()
})

test('named ranges calculate across sheets and export as Excel definitions', async () => {
	const workbook = createWorkspaceWorkbook()
	const source = workbook.sheets[0]!
	const target = createWorkspaceWorkbook().sheets[0]!
	target.name = "Recipient's sheet"
	workbook.sheets.push(target)
	const sourceKey = source.rows[0] + ':' + source.columns[0]
	const targetKey = target.rows[0] + ':' + target.columns[0]
	source.cells[sourceKey] = { input: '21' }
	target.cells[targetKey] = { input: '=SUM(Launch_Total)*2' }
	const doc = createCollaborativeDocument(
		JSON.stringify(workbook),
		workspaceWorkbookMediaType,
	)
	addCollaborativeWorkbookNamedRange(doc, {
		name: 'Launch_Total',
		sheetId: source.id,
		firstRow: source.rows[0]!,
		lastRow: source.rows[1]!,
		firstColumn: source.columns[0]!,
		lastColumn: source.columns[0]!,
	})
	const saved = readWorkspaceWorkbook(
		collaborativeContent(doc, workspaceWorkbookMediaType),
	)
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const calculate = await calculateWorkbook(saved)
	expect(calculate(target.id, targetKey)).toBe('42')
	const { workbookToXlsx } = await import('./workbook-xlsx.ts')
	const bytes = await workbookToXlsx(saved)
	const { read } = await import('xlsx')
	expect(read(bytes, { type: 'array' }).Workbook?.Names).toContainEqual(
		expect.objectContaining({
			Name: 'Launch_Total',
			Ref: "'Sheet 1'!$A$1:$A$2",
		}),
	)
	const { workbookFromXlsx } = await import('./workbook-xlsx.ts')
	const imported = await workbookFromXlsx(bytes)
	const [importedSource, importedTarget] = imported.sheets
	expect(imported.namedRanges?.[0]).toMatchObject({
		name: 'Launch_Total',
		sheetId: importedSource!.id,
		lastRow: importedSource!.rows[1],
	})
	const importedKey = importedTarget!.rows[0] + ':' + importedTarget!.columns[0]
	expect(
		(await calculateWorkbook(imported))(importedTarget!.id, importedKey),
	).toBe('42')

	doc.destroy()
})

test('named ranges can be retargeted case insensitively without editing formulas', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows([['2', '7', '=Budget_Total*3']], 'Budget')
	const workbook: WorkspaceWorkbook = { version: 1, sheets: [sheet] }
	const range = {
		sheetId: sheet.id,
		firstRow: sheet.rows[0]!,
		lastRow: sheet.rows[0]!,
		firstColumn: sheet.columns[0]!,
		lastColumn: sheet.columns[0]!,
	}
	const key = sheet.rows[0] + ':' + sheet.columns[2]
	setWorkbookNamedRange(workbook, { name: 'Budget_Total', range })
	expect((await calculateWorkbook(workbook)).result(sheet.id, key)).toBe(6)
	setWorkbookNamedRange(workbook, {
		name: 'budget_total',
		range: {
			...range,
			firstColumn: sheet.columns[1]!,
			lastColumn: sheet.columns[1]!,
		},
	})
	expect(workbook.namedRanges?.map(({ name }) => name)).toEqual([
		'Budget_Total',
	])
	expect((await calculateWorkbook(workbook)).result(sheet.id, key)).toBe(21)
	setWorkbookNamedRange(workbook, { name: 'BUDGET_TOTAL', range: null })
	expect(workbook.namedRanges).toBeUndefined()
	expect((await calculateWorkbook(workbook)).result(sheet.id, key)).toBe(
		'#NAME?',
	)
})

test('dropdown validation rejects a bad batch before changing any cells', () => {
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const mediaType = workspaceWorkbookMediaType
	const doc = createCollaborativeDocument(JSON.stringify(workbook), mediaType)
	const id = crypto.randomUUID()
	const rowId = sheet.rows[0]!
	const columnId = sheet.columns[0]!
	const protectedKey = rowId + ':' + columnId
	const plainKey = rowId + ':' + sheet.columns[1]
	setWorkbookDropdown(doc, sheet.id, id, {
		id,
		firstRow: rowId,
		lastRow: rowId,
		firstColumn: columnId,
		lastColumn: columnId,
		options: ['Ready', 'Waiting'],
		createdAt: new Date().toISOString(),
	})
	updateCollaborativeWorkbookCells(doc, sheet.id, [
		{ key: protectedKey, input: 'Ready' },
	])
	const content = collaborativeContent(doc, mediaType)
	expect(() =>
		updateCollaborativeWorkbookCells(doc, sheet.id, [
			{ key: plainKey, input: 'should stay blank' },
			{ key: protectedKey, input: 'Invalid' },
		]),
	).toThrow(/listed values/)
	expect(collaborativeContent(doc, mediaType)).toBe(content)
	expect(() =>
		patchWorkspaceWorkbook(content, [
			{
				sheet_id: sheet.id,
				row_id: rowId,
				column_id: columnId,
				input: 'Invalid',
			},
		]),
	).toThrow(/listed values/)
	doc.destroy()
})

test('pivot averages use numeric rows and the grand total weights each source row', () => {
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const data = [
		['Team', 'Hours'],
		['North', '2'],
		['North', '4'],
		['South', '12'],
		['South', 'unavailable'],
	]
	for (const [row, values] of data.entries())
		for (const [column, input] of values.entries())
			sheet.cells[sheet.rows[row] + ':' + sheet.columns[column]] = { input }
	const pivot = {
		id: crypto.randomUUID(),
		firstRow: sheet.rows[0]!,
		lastRow: sheet.rows[4]!,
		firstColumn: sheet.columns[0]!,
		lastColumn: sheet.columns[1]!,
		groupColumn: sheet.columns[0]!,
		valueColumn: sheet.columns[1]!,
		operation: 'average' as const,
	}
	const doc = createCollaborativeDocument(
		JSON.stringify(workbook),
		workspaceWorkbookMediaType,
	)
	const history = createWorkbookUndoManager(doc)
	setCollaborativeWorkbookPivot(doc, sheet.id, pivot.id, pivot)
	expect(() =>
		setCollaborativeWorkbookPivot(doc, sheet.id, pivot.id, {
			...pivot,
			groupColumn: crypto.randomUUID(),
		}),
	).toThrow('Choose a valid pivot source range and fields on this sheet.')
	history.undo()
	expect(
		readWorkspaceWorkbook(collaborativeContent(doc, workspaceWorkbookMediaType))
			.sheets[0]?.pivots,
	).toBeUndefined()
	history.redo()
	const restored = readWorkspaceWorkbook(
		collaborativeContent(doc, workspaceWorkbookMediaType),
	).sheets[0]!
	expect(
		summarizeWorkbookPivot(
			restored,
			restored.pivots![0]!,
			(key) => restored.cells[key]?.input ?? '',
			(key) => workbookCellNumber(restored.cells[key]),
		),
	).toEqual({
		rows: [
			{ key: '["North"]', labels: ['North'], values: [3] },
			{ key: '["South"]', labels: ['South'], values: [12] },
		],
		totals: [6],
	})
	doc.destroy()
})

test('advanced sorts preserve the header and sort ties by later columns', async () => {
	const sheet = createWorkspaceWorkbook().sheets[0]!
	const key = (row: number, column: number) =>
		sheet.rows[row] + ':' + sheet.columns[column]
	const data = [
		['Team', 'Hours'],
		['North', '2'],
		['South', '7'],
		['North', '10'],
	]
	for (const [row, values] of data.entries())
		for (const [column, input] of values.entries())
			sheet.cells[key(row, column)] = { input }
	const changes = await sortWorkbookRange(
		sheet,
		{ top: 0, bottom: 3, left: 0, right: 1 },
		{
			header: true,
			rules: [
				{ column: sheet.columns[0]!, direction: 'ascending' },
				{ column: sheet.columns[1]!, direction: 'descending' },
			],
		},
		(key) =>
			workbookCellNumber(sheet.cells[key]) ?? sheet.cells[key]?.input ?? '',
	)
	for (const change of changes)
		sheet.cells[change.key] = { input: change.input }
	expect(
		data.map((_, row) => [
			sheet.cells[key(row, 0)]?.input,
			sheet.cells[key(row, 1)]?.input,
		]),
	).toEqual([
		['Team', 'Hours'],
		['North', '10'],
		['North', '2'],
		['South', '7'],
	])
})

test('date and time entries calculate as serial numbers and round-trip through Excel', async () => {
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const key = (column: number) => sheet.rows[0] + ':' + sheet.columns[column]
	sheet.cells[key(0)] = { input: '2026-12-03', format: 'date' }
	sheet.cells[key(1)] = { input: '13:45', format: 'time' }
	sheet.cells[key(2)] = { input: '=DAY(A1)+HOUR(B1)' }
	sheet.cells[key(3)] = { input: '2026-12-03 13:45', format: 'datetime' }
	sheet.cells[key(4)] = { input: '2026-12-03', format: 'text' }
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const calculate = await calculateWorkbook(workbook)
	expect(calculate(sheet.id, key(2))).toBe('16')
	expect(workbookCellNumber(sheet.cells[key(4)])).toBeUndefined()
	expect(
		workbookCellNumber({ input: '2026-02-31', format: 'date' }),
	).toBeUndefined()
	const { workbookToXlsx, workbookFromXlsx } =
		await import('./workbook-xlsx.ts')
	const {
		sheets: [imported],
	} = await workbookFromXlsx(await workbookToXlsx(workbook))
	for (const column of [0, 1, 3]) {
		const actual =
			imported!.cells[imported!.rows[0] + ':' + imported!.columns[column]]
		expect(actual?.format).toBe(sheet.cells[key(column)]?.format)
		expect(workbookCellNumber(actual)).toBeCloseTo(
			workbookCellNumber(sheet.cells[key(column)])!,
			8,
		)
	}
})

test('delimited import recognizes formatted values and preserves explicitly requested text', async () => {
	const { workbookSheetFromDelimitedRows } = await import('./workbook-csv.ts')
	const rows = [['15%', '$1,250.50', '1:30 PM', '00123']]
	const sheet = workbookSheetFromDelimitedRows(rows, 'Imported')
	expect(Object.values(sheet.cells)).toEqual([
		{ input: '0.15', format: 'percent' },
		{ input: '1250.5', format: 'currency' },
		{ input: '1:30 PM', format: 'time' },
		{ input: '00123', format: 'text' },
	])
	const plain = workbookSheetFromDelimitedRows(rows, 'Imported', {
		plainText: true,
	})
	expect(Object.values(plain.cells)).toEqual(
		rows[0]!.map((input) => ({ input, format: 'text' })),
	)
})

test('typed percentages and dollar amounts become formatted numbers', () => {
	expect(workbookTypedFormattedNumber('15%')).toEqual({
		input: '0.15',
		format: 'percent',
	})
	expect(workbookTypedFormattedNumber('8.2%')).toEqual({
		input: '0.082',
		format: 'percent',
	})
	expect(workbookTypedFormattedNumber('$1,250.50')).toEqual({
		input: '1250.5',
		format: 'currency',
	})
	expect(workbookTypedFormattedNumber('($1,250.50)')).toEqual({
		input: '-1250.5',
		format: 'currency',
	})
	expect(workbookTypedFormattedNumber('$1,25')).toBeUndefined()
	expect(workbookTypedFormattedNumber('=A1%')).toBeUndefined()
})

test('typed dates and times recognize valid ISO dates and clock text', () => {
	expect(workbookTypedDateFormat('1:30 PM')).toBe('time')
	expect(workbookTypedDateFormat('2024-02-29')).toBe('date')
	expect(workbookTypedDateFormat('2024-02-29 1:30 pm')).toBe('datetime')
	expect(workbookTypedDateFormat('2025-02-29')).toBeUndefined()
	expect(workbookTypedDateFormat('13:30 PM')).toBeUndefined()
	expect(workbookCellNumber({ input: '12:00 AM', format: 'time' })).toBe(0)
	expect(workbookCellNumber({ input: '1:30 PM', format: 'time' })).toBe(
		13.5 / 24,
	)
	expect(
		workbookCellNumber({ input: '11:59:59.50 PM', format: 'time' }),
	).toBeCloseTo(86399.5 / 86400, 10)
	expect(
		workbookCellNumber({ input: '1:30 PM', format: 'text' }),
	).toBeUndefined()
})

test('Excel import keeps common number formats and numeric-looking strings', async () => {
	const { utils, write } = await import('xlsx')
	const { workbookFromXlsx } = await import('./workbook-xlsx.ts')
	const source = utils.book_new()
	utils.book_append_sheet(
		source,
		{
			'!ref': 'A1:E1',
			A1: { t: 'n', v: 0.25, z: '0%' },
			B1: { t: 'n', v: 1234.56, z: '$#,##0.00;($#,##0.00)' },
			C1: { t: 'n', v: 1234.56, z: '0.00' },
			D1: { t: 's', v: '00123' },
			E1: { t: 'n', v: 0.5, z: '0"%"' },
		},
		'Formats',
	)
	const {
		sheets: [sheet],
	} = await workbookFromXlsx(write(source, { type: 'array', bookType: 'xlsx' }))
	const cells = sheet!.columns.map(
		(column) => sheet!.cells[sheet!.rows[0] + ':' + column],
	)
	expect(cells).toEqual([
		{ input: '0.25', format: 'percent', numberFormatCode: '0%' },
		{
			input: '1234.56',
			format: 'currency',
			numberFormatCode: '$#,##0.00;($#,##0.00)',
		},
		{ input: '1234.56', format: 'number', numberFormatCode: '0.00' },
		{ input: '00123', format: 'text' },
		{ input: '0.5', numberFormatCode: '0"%"' },
	])
})

test('cycles formula reference locks without touching sheet names, functions, or strings', () => {
	let input = "=LOG10(10)+SUM('June''s plan'!A1:B2)"
	let caret = input.length - 1
	for (const address of ['$A$1:$B$2', 'A$1:B$2', '$A1:$B2', 'A1:B2']) {
		const next = cycleWorkbookReference(input, caret, caret)!
		expect(next.input).toBe(`=LOG10(10)+SUM('June''s plan'!${address})`)
		input = next.input
		caret = next.end
	}
	expect(cycleWorkbookReference('=LOG10(10)', 4, 4)).toBeUndefined()
	expect(cycleWorkbookReference('="A1"', 3, 3)).toBeUndefined()
})

test('Excel export retargets renamed tabs and imports cached formula strings as formulas', async () => {
	const { workbookToXlsx, workbookFromXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const source = workbookSheetFromRows([['3']], 'History')
	const conflicting = workbookSheetFromRows([['4']], 'History_')
	const results = workbookSheetFromRows(
		[["=History!A1+'History_'!A1", '="History!A1"', '="00123"', '="=1+1"']],
		'Totals',
	)
	const bytes = await workbookToXlsx({
		version: 1,
		sheets: [source, conflicting, results],
	})
	const workbook = await workbookFromXlsx(bytes)
	expect(workbook.sheets.map(({ name }) => name)).toEqual([
		'History_',
		'History_ 2',
		'Totals',
	])
	const output = workbook.sheets[2]!
	const keys = output.columns.map((column) => output.rows[0] + ':' + column)
	expect(output.cells[keys[0]!]!.input).toBe("='History_'!A1+'History_ 2'!A1")
	expect(output.cells[keys[1]!]!.input).toBe('="History!A1"')
	const calculate = await calculateWorkbook(workbook)
	expect(keys.map((key) => calculate(output.id, key))).toEqual([
		'7',
		'History!A1',
		'00123',
		'=1+1',
	])
})

test('concurrent moves of different sheet tabs preserve each other', () => {
	const workbook = createWorkspaceWorkbook()
	for (const name of ['B', 'C', 'D']) {
		workbook.sheets.push({ ...createWorkspaceWorkbook().sheets[0]!, name })
	}
	const [a, b, c, d] = workbook.sheets.map(({ id }) => id)
	const local = createCollaborativeDocument(
		JSON.stringify(workbook),
		workspaceWorkbookMediaType,
	)
	const undo = createWorkbookUndoManager(local)
	const peer = new Y.Doc()
	Y.applyUpdate(peer, Y.encodeStateAsUpdate(local))
	moveCollaborativeWorkbookSheet(local, {
		sheet_id: a!,
		anchor_sheet_id: b!,
		position: 'after',
	})
	moveCollaborativeWorkbookSheet(peer, {
		sheet_id: d!,
		anchor_sheet_id: c!,
		position: 'before',
	})
	Y.applyUpdate(local, Y.encodeStateAsUpdate(peer))
	const saved = readWorkspaceWorkbook(
		collaborativeContent(local, workspaceWorkbookMediaType),
	)
	const order = saved.sheets.map(({ id }) => id)
	expect(order[0]).toBe(b)
	expect(order[3]).toBe(c)
	expect(new Set(order.slice(1, 3))).toEqual(new Set([a, d]))
	Y.applyUpdate(peer, Y.encodeStateAsUpdate(local))
	expect(collaborativeContent(peer, workspaceWorkbookMediaType)).toBe(
		collaborativeContent(local, workspaceWorkbookMediaType),
	)
	undo.undo()
	const currentOrder = () =>
		readWorkspaceWorkbook(
			collaborativeContent(local, workspaceWorkbookMediaType),
		).sheets.map(({ id }) => id)
	expect(currentOrder()).toEqual([a, b, d, c])
	undo.redo()
	expect(currentOrder()).toEqual(order)
	undo.destroy()
	local.destroy()
	peer.destroy()
})

test('undoing sheet visibility preserves a peer’s changes to other tabs', () => {
	const workbook = createWorkspaceWorkbook()
	const original = workbook.sheets[0]!
	const second = duplicateWorkbookSheet(original)
	const third = { ...duplicateWorkbookSheet(original), name: 'Third' }
	workbook.sheets.push(second, third)
	const local = createCollaborativeDocument(
		JSON.stringify(workbook),
		workspaceWorkbookMediaType,
	)
	const peer = new Y.Doc()
	Y.applyUpdate(peer, Y.encodeStateAsUpdate(local))
	const undo = createWorkbookUndoManager(local)
	setCollaborativeWorkbookSheetHidden(local, original.id, true)
	setCollaborativeWorkbookSheetHidden(peer, second.id, true)
	Y.applyUpdate(local, Y.encodeStateAsUpdate(peer))
	const hidden = () =>
		readWorkspaceWorkbook(
			collaborativeContent(local, workspaceWorkbookMediaType),
		)
			.sheets.filter((sheet) => sheet.hidden)
			.map((sheet) => sheet.id)
	expect(hidden()).toEqual([original.id, second.id])
	undo.undo()
	expect(hidden()).toEqual([second.id])
	undo.redo()
	expect(hidden()).toEqual([original.id, second.id])
	undo.destroy()
	local.destroy()
	peer.destroy()
})

test('tab color changes sync independently of cell edits and can be undone', () => {
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	sheet.tabColor = '#166534'
	const local = createCollaborativeDocument(
		JSON.stringify(workbook),
		workspaceWorkbookMediaType,
	)
	const peer = new Y.Doc()
	Y.applyUpdate(peer, Y.encodeStateAsUpdate(local))
	const undo = createWorkbookUndoManager(local)
	const key = sheet.rows[0] + ':' + sheet.columns[0]
	setCollaborativeWorkbookSheetTabColor(local, sheet.id, '#1D4ED8')
	updateCollaborativeWorkbookCells(peer, sheet.id, [
		{ key, input: 'Peer edit' },
	])
	Y.applyUpdate(local, Y.encodeStateAsUpdate(peer))
	Y.applyUpdate(peer, Y.encodeStateAsUpdate(local))
	const read = (doc: Y.Doc) =>
		readWorkspaceWorkbook(collaborativeContent(doc, workspaceWorkbookMediaType))
			.sheets[0]!
	expect(read(peer).tabColor).toBe('#1d4ed8')
	expect(read(local).cells[key]?.input).toBe('Peer edit')
	undo.undo()
	expect(read(local).tabColor).toBe('#166534')
	expect(read(local).cells[key]?.input).toBe('Peer edit')
	setCollaborativeWorkbookSheetTabColor(local, sheet.id, null)
	expect(read(local).tabColor).toBeUndefined()
	undo.destroy()
	peer.destroy()
	local.destroy()
})

test('histograms share bucket edges across series and keep boundary values', () => {
	const { buckets, counts } = workbookHistogram(
		[
			[-5, 0, 5, 5],
			[undefined, 0, 4.9],
		],
		5,
	)
	expect(buckets).toEqual([
		{ from: -5, to: 0 },
		{ from: 0, to: 5 },
		{ from: 5, to: 10 },
	])
	expect(counts).toEqual([
		[1, 1, 2],
		[0, 2, 0],
	])
	expect(workbookHistogram([[-2, -2]]).counts).toEqual([[2]])
	expect(() => workbookHistogram([[0, 1000]], 1)).toThrow('up to 100 buckets')
})

test('drag fill extends independent series and repeats relative formulas', async () => {
	const sheet = createWorkspaceWorkbook().sheets[0]!
	const key = (row: number, column: number) =>
		sheet.rows[row] + ':' + sheet.columns[column]
	sheet.cells[key(1, 0)] = { input: '0.1' }
	sheet.cells[key(2, 0)] = { input: '0.2' }
	sheet.cells[key(1, 1)] = { input: '=A2+$A$1', bold: true }
	sheet.cells[key(2, 1)] = { input: '=A3+$A$1', bold: true }
	sheet.cells[key(1, 2)] = { input: '2026-12-01', format: 'date' }
	sheet.cells[key(2, 2)] = { input: '2026-12-03', format: 'date' }
	const source = { top: 1, bottom: 2, left: 0, right: 2 }
	const down = await extendWorkbookFill(sheet, source, 'down', 4)
	expect(down).toHaveLength(6)
	expect(down.find(({ key: id }) => id === key(3, 0))?.input).toBe('0.3')
	expect(down.find(({ key: id }) => id === key(4, 1))).toMatchObject({
		input: '=A5+$A$1',
		bold: true,
	})
	expect(down.find(({ key: id }) => id === key(3, 2))).toMatchObject({
		input: String(workbookCellNumber({ input: '2026-12-05', format: 'date' })),
		format: 'date',
	})
	const up = await extendWorkbookFill(sheet, source, 'up', 0)
	expect(up.find(({ key: id }) => id === key(0, 0))?.input).toBe('0')
	expect(up.find(({ key: id }) => id === key(0, 1))?.input).toBe('=A1+$A$1')
})

test('drag fill continues calendar names and letters while repeating unrelated text', async () => {
	const sheet = createWorkspaceWorkbook().sheets[0]!
	const key = (row: number, column: number) =>
		sheet.rows[row] + ':' + sheet.columns[column]
	for (const [column, [first, second]] of [
		['Sunday', 'Monday'],
		['NOV', 'DEC'],
		['a', 'b'],
		['Open', 'Closed'],
	].entries()) {
		sheet.cells[key(1, column)] = { input: first! }
		sheet.cells[key(2, column)] = { input: second! }
	}
	const source = { top: 1, bottom: 2, left: 0, right: 3 }
	const down = await extendWorkbookFill(sheet, source, 'down', 3)
	expect(down.map(({ input }) => input)).toEqual([
		'Tuesday',
		'JAN',
		'c',
		'Open',
	])
	const up = await extendWorkbookFill(sheet, source, 'up', 0)
	expect(up.map(({ input }) => input)).toEqual([
		'Saturday',
		'OCT',
		'z',
		'Closed',
	])
})

test('drag fill preserves numbered label padding and keeps formulas as formulas', async () => {
	const sheet = createWorkspaceWorkbook().sheets[0]!
	const key = (row: number, column: number) =>
		sheet.rows[row] + ':' + sheet.columns[column]
	for (const [row, values] of [
		['INV-009', 'Batch 9007199254740992 ready', '=A1'],
		['INV-010', 'Batch 9007199254740993 ready', '=A2'],
	].entries()) {
		for (const [column, input] of values.entries())
			sheet.cells[key(row, column)] = { input }
	}
	const updates = await extendWorkbookFill(
		sheet,
		{ top: 0, bottom: 1, left: 0, right: 2 },
		'down',
		2,
	)
	expect(updates.map(({ input }) => input)).toEqual([
		'INV-011',
		'Batch 9007199254740994 ready',
		'=A3',
	])
})

test('drag fill advances calendar months and preserves month-end, leap days, and time', async () => {
	const sheet = createWorkspaceWorkbook().sheets[0]!
	const key = (row: number, column: number) =>
		sheet.rows[row] + ':' + sheet.columns[column]
	const seeds = [
		['2024-01-31', '2024-01-30', '2024-02-29T09:30:00'],
		['2024-02-29', '2024-02-29', '2025-02-28T09:30:00'],
	]
	for (const [row, values] of seeds.entries()) {
		for (const [column, input] of values.entries())
			sheet.cells[key(row + 1, column)] = {
				input,
				format: column === 2 ? 'datetime' : 'date',
			}
	}
	const source = { top: 1, bottom: 2, left: 0, right: 2 }
	const down = await extendWorkbookFill(sheet, source, 'down', 3)
	const up = await extendWorkbookFill(sheet, source, 'up', 0)
	for (const [updates, expected] of [
		[down, ['2024-03-31', '2024-03-30', '2026-02-28T09:30:00']],
		[up, ['2023-12-31', '2023-12-30', '2023-02-28T09:30:00']],
	] as const) {
		for (const [index, update] of updates.entries()) {
			const format = index === 2 ? 'datetime' : 'date'
			expect(update.format).toBe(format)
			expect(Number(update.input)).toBeCloseTo(
				workbookCellNumber({ input: expected[index]!, format })!,
				8,
			)
		}
	}
})

test('number cleanup converts grouped numbers without rounding identifiers or long decimals', () => {
	const sheet = createWorkspaceWorkbook().sheets[0]!
	const keys = [
		'1,250.50',
		'-12.75',
		'00123',
		'12,34',
		'=1+2',
		'1.1234567890123456',
		'0.0001',
	].map((input, index) => {
		const key = sheet.rows[index] + ':' + sheet.columns[0]
		sheet.cells[key] = { input, format: 'text' }
		return key
	})
	expect(convertWorkbookNumericText(sheet, keys)).toEqual([
		{ key: keys[0], input: '1250.5', format: null, numberFormatCode: null },
		{ key: keys[1], input: '-12.75', format: null, numberFormatCode: null },
		{ key: keys[6], input: '0.0001', format: null, numberFormatCode: null },
	])
})

test('column outliers use quartile fences and ignore blank or non-finite samples', () => {
	expect(
		workbookOutlierIndexes([
			undefined,
			-100,
			11,
			10,
			10,
			12,
			13,
			100,
			Infinity,
		]),
	).toEqual([1, 7])
	expect(workbookOutlierIndexes([1, 2, 3, 100])).toEqual([])
	expect(workbookOutlierIndexes([2, 2, 2, 2, 20])).toEqual([4])
})

test('pivot calendar groups use the same labels for summaries and source rows', () => {
	const sheet = createWorkspaceWorkbook().sheets[0]!
	const [date, amount] = sheet.columns as [string, string]
	const dates = ['Date', '2025-01-02', '2025-01-30', '2025-04-01', '2026-01-01']
	for (const [index, input] of dates.entries()) {
		const row = sheet.rows[index]
		sheet.cells[row + ':' + date] = { input }
		sheet.cells[row + ':' + amount] = {
			input: index ? String(index) : 'Amount',
		}
	}
	sheet.pivots = [
		{
			id: crypto.randomUUID(),
			firstRow: sheet.rows[0]!,
			lastRow: sheet.rows[4]!,
			firstColumn: date,
			lastColumn: amount,
			groupColumn: date,
			columnGroupColumns: [date],
			valueColumn: amount,
			operation: 'sum',
			rowDateGroups: { [date]: 'month' },
			columnDateGroups: { [date]: 'quarter' },
		},
	]
	const copy = duplicateWorkbookSheet(sheet)
	const pivot = copy.pivots![0]!
	const display = (key: string) => copy.cells[key]?.input ?? ''
	const number = (key: string) => workbookCellNumber(copy.cells[key])
	const summary = summarizeWorkbookPivot(copy, pivot, display, number)
	expect(summary?.rows.map(({ labels, values }) => [labels, values])).toEqual([
		[['2025-01'], [3]],
		[['2025-04'], [3]],
		[['2026-01'], [4]],
	])
	expect(summary?.columns?.map(({ labels }) => labels)).toEqual([
		['2025 Q1'],
		['2025 Q2'],
		['2026 Q1'],
	])
	expect(
		workbookPivotDetailRows(
			copy,
			pivot,
			display,
			number,
			['2025-01'],
			['2025 Q1'],
		).map((row) => row[0]?.input),
	).toEqual(dates.slice(0, 3))
	const limited = summarizeWorkbookPivot(
		copy,
		{
			...pivot,
			rowOrder: 'value-desc',
			columnOrder: 'value-desc',
			rowLimit: 1,
			columnLimit: 1,
		},
		display,
		number,
	)
	expect(limited?.rows.map(({ labels }) => labels)).toEqual([['2026-01']])
	expect(limited?.columns?.map(({ labels }) => labels)).toEqual([['2026 Q1']])
	expect(limited?.totals).toEqual([10])

	const recurring = {
		...pivot,
		rowDateGroups: { [copy.columns[0]!]: 'monthOfYear' as const },
	}
	expect(
		summarizeWorkbookPivot(copy, recurring, display, number)?.rows.map(
			({ labels, values }) => [labels[0], values[0]],
		),
	).toEqual([
		['January', 7],
		['April', 3],
	])
	expect(
		workbookPivotDetailRows(copy, recurring, display, number, ['January']).map(
			(row) => row[0]?.input,
		),
	).toEqual([dates[0], dates[1], dates[2], dates[4]])

	pivot.filters = [
		{
			column: copy.columns[1]!,
			values: ['1', '2', '3'],
			condition: { mode: 'greater', query: '1' },
		},
	]
	const filtered = summarizeWorkbookPivot(copy, pivot, display, number)
	expect(filtered?.totals).toEqual([5])
	expect(
		workbookPivotDetailRows(copy, pivot, display, number).map(
			(row) => row[0]?.input,
		),
	).toEqual([dates[0], dates[2], dates[3]])
	const cutoff = { row: copy.rows[0]!, column: copy.columns[2]! }
	const cutoffKey = cutoff.row + ':' + cutoff.column
	copy.cells[cutoffKey] = { input: '2' }
	pivot.filters = [
		{
			column: copy.columns[1]!,
			condition: { mode: 'greater', query: '', queryCell: cutoff },
		},
	]
	expect(summarizeWorkbookPivot(copy, pivot, display, number)?.totals).toEqual([
		7,
	])
	copy.cells[cutoffKey] = { input: '3' }
	expect(summarizeWorkbookPivot(copy, pivot, display, number)?.totals).toEqual([
		4,
	])
	const duplicate = duplicateWorkbookSheet(copy)
	expect(duplicate.pivots?.[0]?.filters?.[0]?.condition?.queryCell).toEqual({
		row: duplicate.rows[0],
		column: duplicate.columns[2],
	})

	for (const [index, input] of ['2', '1', '4', '3'].entries())
		copy.cells[copy.rows[index + 1] + ':' + cutoff.column] = { input }
	pivot.filters = [
		{
			column: copy.columns[1]!,
			condition: { mode: 'greater', query: '', queryColumn: cutoff.column },
		},
	]
	expect(summarizeWorkbookPivot(copy, pivot, display, number)?.totals).toEqual([
		6,
	])
	expect(
		workbookPivotDetailRows(copy, pivot, display, number).map(
			(row) => row[0]?.input,
		),
	).toEqual([dates[0], dates[2], dates[4]])
	const columnCopy = duplicateWorkbookSheet(copy)
	expect(columnCopy.pivots?.[0]?.filters?.[0]?.condition?.queryColumn).toBe(
		columnCopy.columns[2],
	)

	const amountId = copy.columns[1]!
	const numericPivot = {
		...pivot,
		groupColumn: amountId,
		filters: undefined,
		columnGroupColumns: undefined,
		rowNumberGroups: { [amountId]: { start: 2, interval: 1, end: 4 } },
	}
	expect(
		summarizeWorkbookPivot(copy, numericPivot, display, number)?.rows.map(
			({ labels, values }) => [labels[0], values[0]],
		),
	).toEqual([
		['< 2', 1],
		['2 to < 3', 2],
		['3 to < 4', 3],
		['≥ 4', 4],
	])
	expect(
		workbookPivotDetailRows(copy, numericPivot, display, number, [
			'3 to < 4',
		]).map((row) => row[0]?.input),
	).toEqual([dates[0], dates[3]])
	const dateId = copy.columns[0]!
	copy.cells[copy.rows[1] + ':' + dateId] = {
		input: '12:45:30',
		format: 'time',
	}
	copy.cells[copy.rows[2] + ':' + dateId] = {
		input: '2025-01-02T12:45:12',
		format: 'datetime',
	}
	copy.cells[copy.rows[3] + ':' + dateId] = { input: '01:30', format: 'time' }
	copy.cells[copy.rows[4] + ':' + dateId] = {
		input: '2025-04-02T12:30:01',
		format: 'datetime',
	}
	const timed = {
		...pivot,
		filters: undefined,
		columnGroupColumns: undefined,
		rowDateGroups: { [dateId]: 'hourMinuteAmPm' as const },
	}
	expect(
		summarizeWorkbookPivot(copy, timed, display, number)?.rows.map(
			({ labels, values }) => [labels[0], values[0]],
		),
	).toEqual([
		['1:30 AM', 3],
		['12:30 PM', 4],
		['12:45 PM', 3],
	])
	expect(
		workbookPivotDetailRows(copy, timed, display, number, ['12:45 PM']),
	).toHaveLength(3)
})
