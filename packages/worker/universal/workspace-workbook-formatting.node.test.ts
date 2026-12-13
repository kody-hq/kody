import { expect, test } from 'vitest'
import * as Y from 'yjs'
import {
	collaborativeContent,
	createCollaborativeDocument,
	createWorkbookUndoManager,
	setCollaborativeWorkbookSheetHidden,
	resizeCollaborativeWorkbookColumn,
	resizeCollaborativeWorkbookRow,
} from './collaborative-document.ts'
import {
	readWorkspaceWorkbook,
	createWorkspaceWorkbook,
	workbookRangeBorders,
	workbookDropdownOptions,
	workbookConditionMatches,
	workspaceWorkbookMediaType,
} from './workspace-workbook.ts'

test('XLSX tab colors, frozen panes, and cell layout follow worksheet relationships', async () => {
	const { default: JSZip } = await import('jszip')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const first = workbookSheetFromRows([['First']], 'First')
	const second = workbookSheetFromRows(
		[
			['Second', ''],
			['', ''],
			['', ''],
		],
		'Second',
	)
	second.tabColor = '#1d4ed8'
	second.hideGridlines = true
	second.frozenRow = 2
	second.frozenColumn = true
	const conditionRange = {
		firstRow: second.rows[0]!,
		lastRow: second.rows[2]!,
		firstColumn: second.columns[1]!,
		lastColumn: second.columns[1]!,
		createdAt: '2026-12-04T00:00:00.000Z',
	}
	const textConditions = [
		['contains', 'Waiting? & "review"'],
		['notContains', 'old*'],
		['startsWith', 'abc'],
		['endsWith', 'xyz'],
		['textEquals', '42'],
		['blank', ''],
		['notBlank', ''],
		['dateIs', '2026-12-03'],
		['dateBefore', '2026-12-03'],
		['dateAfter', '2026-12-03'],
		['dateOnOrBefore', '2026-12-03'],
		['dateOnOrAfter', '2026-12-03'],
	] as const
	second.conditionalFormats = [
		{
			...conditionRange,
			id: crypto.randomUUID(),
			kind: 'greater',
			value: '10',
			color: 'red',
			priority: 1,
		},
		{
			...conditionRange,
			id: crypto.randomUUID(),
			kind: 'between',
			value: '2',
			upper: '8',
			color: 'green',
			hideFill: true,
			textColor: '#1d4ed8',
			bold: true,
			italic: true,
			priority: 2,
		},
		...textConditions.map(([kind, value], index) => ({
			...conditionRange,
			id: crypto.randomUUID(),
			kind,
			value,
			wildcards: kind === 'notContains' ? (true as const) : undefined,
			color: 'amber' as const,
			priority: -index,
		})),
	]
	second.dropdowns = [
		{
			id: crypto.randomUUID(),
			firstRow: second.rows[1]!,
			lastRow: second.rows[2]!,
			firstColumn: second.columns[1]!,
			lastColumn: second.columns[1]!,
			options: ['Open', 'Ready & reviewed'],
			createdAt: '2026-12-04T00:00:00.000Z',
		},
	]
	second.cells[second.rows[0] + ':' + second.columns[1]] = {
		input: '1234.5',
		format: 'number',
		alignment: 'center',
		verticalAlignment: 'top',
		fontSize: 16.5,
		fontFamily: 'Courier New',
		wrap: true,
		bold: true,
		italic: true,
		underline: true,
		strikethrough: true,
		textColor: '#1d4ed8',
		fillColor: '#fef3c7',
		borders: ['top', 'right'],
	}
	second.cells[second.rows[2] + ':' + second.columns[0]] = {
		input: '',
		alignment: 'right',
		verticalAlignment: 'bottom',
		fillColor: '#fde68a',
		borders: ['bottom', 'left'],
	}
	const bytes = await workbookToXlsx({ version: 1, sheets: [first, second] })
	const roundTrip = await workbookFromXlsx(bytes)
	expect(roundTrip.sheets.map(({ tabColor }) => tabColor)).toEqual([
		undefined,
		'#1d4ed8',
	])
	expect(roundTrip.sheets[1]?.dropdowns?.[0]?.options).toEqual([
		'Open',
		'Ready & reviewed',
	])

	const archive = await JSZip.loadAsync(bytes)
	const relations = 'xl/_rels/workbook.xml.rels'
	const sheetPath = 'xl/worksheets/sheet2.xml'
	const sheetXml = await archive.file(sheetPath)!.async('string')
	expect(sheetXml).toContain('<sheetView showGridLines="0"')
	expect(sheetXml).toContain('<formula>2</formula><formula>8</formula>')
	expect(sheetXml).toContain(
		'type="containsText" text="Waiting? &amp; &quot;review&quot;"',
	)
	expect(sheetXml).toContain('SEARCH("Waiting~? &amp; ""review""",B1)')
	expect(sheetXml).toContain('SEARCH("old*",B1)')
	expect(sheetXml).toContain('<formula>ISBLANK(B1)</formula>')
	expect(sheetXml).toContain(
		'<formula>AND(ISNUMBER(B1),INT(B1)&lt;=DATE(2026,12,3))</formula>',
	)
	expect(sheetXml.indexOf('<conditionalFormatting')).toBeLessThan(
		sheetXml.indexOf('<dataValidations'),
	)
	expect(sheetXml).toContain('<formula1>"Open,Ready &amp; reviewed"</formula1>')
	expect(sheetXml).toContain('<tabColor rgb="FF1D4ED8"/>')
	expect(sheetXml).toContain(
		'<pane xSplit="1" ySplit="2" topLeftCell="B3" activePane="bottomRight" state="frozen"/>',
	)
	archive.file(
		relations,
		(await archive.file(relations)!.async('string')).replace(
			'worksheets/sheet2.xml',
			'worksheets/custom.xml',
		),
	)
	archive.file(
		'[Content_Types].xml',
		(await archive.file('[Content_Types].xml')!.async('string')).replace(
			sheetPath,
			'xl/worksheets/custom.xml',
		),
	)
	archive.file(
		'xl/worksheets/custom.xml',
		sheetXml
			.replace('rgb="FF1D4ED8"', 'theme="4" tint="0.5"')
			.replace(
				'<formula1>"Open,Ready &amp; reviewed"</formula1>',
				'<formula1>First!$A$1</formula1>',
			),
	)
	archive.remove(sheetPath)
	const stylesPath = 'xl/styles.xml'
	const styleXml = await archive.file(stylesPath)!.async('string')
	expect(styleXml).toContain('<fgColor rgb="FFFDE68A"/>')
	archive.file(
		stylesPath,
		styleXml.replace(
			'<fgColor rgb="FFFDE68A"/>',
			'<fgColor theme="4" tint="0.5"/>',
		),
	)
	const theme = 'xl/theme/theme1.xml'
	archive.file(
		theme,
		(await archive.file(theme)!.async('string')).replace(
			/<a:accent1>[\s\S]*?<\/a:accent1>/,
			'<a:accent1><a:srgbClr val="000000"/></a:accent1>',
		),
	)
	const imported = await workbookFromXlsx(
		await archive.generateAsync({ type: 'arraybuffer' }),
	)
	expect(imported.sheets[1]).toMatchObject({ frozenRow: 2, frozenColumn: true })
	expect(imported.sheets[1]?.rows).toHaveLength(3)
	expect(imported.sheets[1]?.columns).toHaveLength(2)
	const styled = imported.sheets[1]!
	expect(styled.hideGridlines).toBe(true)
	expect(styled.conditionalFormats?.slice(0, 2)).toMatchObject([
		{
			kind: 'between',
			value: '2',
			upper: '8',
			hideFill: true,
			textColor: '#1d4ed8',
			bold: true,
			italic: true,
			priority: 0,
			firstRow: styled.rows[0],
			lastRow: styled.rows[2],
		},
		{ kind: 'greater', value: '10', color: 'red', priority: -1 },
	])
	expect(
		styled.conditionalFormats?.slice(2).map(({ kind, value }) => [kind, value]),
	).toEqual(textConditions)
	expect(
		styled.conditionalFormats?.find(({ kind }) => kind === 'notContains')
			?.wildcards,
	).toBe(true)
	expect(
		styled.conditionalFormats?.find(({ kind }) => kind === 'contains')
			?.wildcards,
	).toBeUndefined()
	expect(styled.dropdowns?.[0]).toMatchObject({
		source: { sheetId: imported.sheets[0]!.id },
		firstRow: styled.rows[1],
		lastRow: styled.rows[2],
		firstColumn: styled.columns[1],
		lastColumn: styled.columns[1],
	})
	expect(workbookDropdownOptions(imported, styled.dropdowns![0]!)).toEqual([
		'First',
	])
	expect(styled.cells[styled.rows[0] + ':' + styled.columns[1]]).toMatchObject({
		input: '1234.5',
		format: 'number',
		alignment: 'center',
		verticalAlignment: 'top',
		fontSize: 16.5,
		fontFamily: 'Courier New',
		wrap: true,
		bold: true,
		italic: true,
		underline: true,
		strikethrough: true,
		textColor: '#1d4ed8',
		fillColor: '#fef3c7',
		borders: ['top', 'right'],
	})
	expect(styled.cells[styled.rows[2] + ':' + styled.columns[0]]).toMatchObject({
		input: '',
		alignment: 'right',
		verticalAlignment: 'bottom',
		fillColor: '#808080',
		borders: ['bottom', 'left'],
	})
	expect(imported.sheets.map(({ name, tabColor }) => [name, tabColor])).toEqual(
		[
			['First', undefined],
			['Second', '#808080'],
		],
	)
})

test('concurrent hides keep one tab available and round-trip hidden tabs through Excel', async () => {
	const workbook = createWorkspaceWorkbook()
	const second = { ...createWorkspaceWorkbook().sheets[0]!, name: 'Reference' }
	workbook.sheets.push(second)
	const first = workbook.sheets[0]!
	const local = createCollaborativeDocument(
		JSON.stringify(workbook),
		workspaceWorkbookMediaType,
	)
	const peer = new Y.Doc()
	Y.applyUpdate(peer, Y.encodeStateAsUpdate(local))
	setCollaborativeWorkbookSheetHidden(local, first.id, true)
	setCollaborativeWorkbookSheetHidden(peer, second.id, true)
	Y.applyUpdate(local, Y.encodeStateAsUpdate(peer))
	const saved = readWorkspaceWorkbook(
		collaborativeContent(local, workspaceWorkbookMediaType),
	)
	expect(
		saved.sheets.filter((sheet) => !sheet.hidden).map(({ id }) => id),
	).toEqual([first.id])
	expect(saved.sheets[1]?.hidden).toBe(true)
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	expect(
		(await workbookFromXlsx(await workbookToXlsx(saved))).sheets.map(
			({ hidden }) => hidden,
		),
	).toEqual([undefined, true])
	local.destroy()
	peer.destroy()
})

test('Excel round trips two- and three-color scales with automatic and fixed stops', async () => {
	const { default: JSZip } = await import('jszip')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const range = {
		kind: 'scale' as const,
		firstRow: sheet.rows[0]!,
		lastRow: sheet.rows[2]!,
		firstColumn: sheet.columns[0]!,
		lastColumn: sheet.columns[0]!,
		color: 'red' as const,
		upperColor: 'green' as const,
		createdAt: '2026-12-04T00:00:00.000Z',
	}
	sheet.conditionalFormats = [
		{ ...range, id: crypto.randomUUID(), value: '', upper: '', priority: 3 },
		{
			...range,
			id: crypto.randomUUID(),
			value: '',
			upper: '',
			midpointColor: 'amber',
			priority: 2,
		},
		{
			...range,
			id: crypto.randomUUID(),
			value: '2',
			upper: '8',
			midpoint: '4',
			midpointColor: 'amber',
			priority: 1,
		},
		{
			...range,
			id: crypto.randomUUID(),
			value: '2',
			upper: '',
			midpointColor: 'amber',
		},
	]
	const bytes = await workbookToXlsx(workbook)
	const zip = await JSZip.loadAsync(bytes)
	const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string')
	expect(xml).toContain('<cfvo type="percent" val="50"/>')
	expect(xml).toContain(
		'<cfvo type="formula" val="AVERAGE(2,MAX($A$1:$A$3))"/>',
	)
	const imported = await workbookFromXlsx(bytes)
	expect(imported.sheets[0]?.conditionalFormats).toMatchObject([
		{ kind: 'scale', value: '', upper: '', color: 'red', upperColor: 'green' },
		{
			kind: 'scale',
			value: '',
			upper: '',
			midpoint: '',
			midpointColor: 'amber',
		},
		{
			kind: 'scale',
			value: '2',
			upper: '8',
			midpoint: '4',
			midpointColor: 'amber',
		},
		{
			kind: 'scale',
			value: '2',
			upper: '',
			midpoint: '',
			midpointColor: 'amber',
		},
	])
})

test('moving a formatting rule one position updates priority in one undo step', async () => {
	const { setWorkbookConditionalFormat } =
		await import('./collaborative-document.ts')
	const { compareWorkbookConditionalRules } =
		await import('./workspace-workbook.ts')
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const rules = ['red', 'amber', 'green'].map((color, index) => ({
		id: crypto.randomUUID(),
		firstRow: sheet.rows[0]!,
		lastRow: sheet.rows[0]!,
		firstColumn: sheet.columns[0]!,
		lastColumn: sheet.columns[0]!,
		kind: 'notBlank' as const,
		value: '',
		color: color as 'red' | 'amber' | 'green',
		createdAt: new Date(2026, 11, index + 1).toISOString(),
	}))
	sheet.conditionalFormats = rules
	const doc = createCollaborativeDocument(
		JSON.stringify(workbook),
		workspaceWorkbookMediaType,
	)
	const undo = createWorkbookUndoManager(doc)
	const order = () =>
		readWorkspaceWorkbook(collaborativeContent(doc, workspaceWorkbookMediaType))
			.sheets[0]!.conditionalFormats!.sort(compareWorkbookConditionalRules)
			.map(({ color }) => color)
	expect(order()).toEqual(['green', 'amber', 'red'])
	setWorkbookConditionalFormat(doc, sheet.id, rules[0]!.id, rules[0]!, 'up')
	expect(order()).toEqual(['green', 'red', 'amber'])
	undo.undo()
	expect(order()).toEqual(['green', 'amber', 'red'])
	setWorkbookConditionalFormat(doc, sheet.id, rules[2]!.id, rules[2]!, 'down')
	expect(order()).toEqual(['amber', 'green', 'red'])
})

test('conditional text wildcards match characters and respect tilde escapes', () => {
	const matches = (
		pattern: string,
		text: string,
		kind: 'contains' | 'notContains' = 'contains',
	) =>
		workbookConditionMatches(
			{ kind, value: pattern, wildcards: true },
			{
				blank: !text,
				text: () => text,
				number: () => undefined,
			},
		)
	expect(matches('a?c*~?', 'Start A😀C 123? End')).toBe(true)
	expect(matches('a?c', 'abbc')).toBe(false)
	expect(matches('a~?c', 'a?c')).toBe(true)
	expect(matches('a~?c', 'abc')).toBe(false)
	expect(matches('[a]*z', 'prefix [A] text Z suffix')).toBe(true)
	expect(matches('old*', 'older', 'notContains')).toBe(false)
})

test('Excel round trips dropdown options that need a backing range', async () => {
	const { default: JSZip } = await import('jszip')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	sheet.name = 'Kody Dropdown Options'
	const options = [
		'Queued, ready for review',
		'Needs "editor approval"',
		'Two\nlines',
		...Array.from(
			{ length: 5 },
			(_, index) => 'Long option ' + index + ' ' + 'x'.repeat(65),
		),
	]
	sheet.dropdowns = [
		{
			id: crypto.randomUUID(),
			firstRow: sheet.rows[0]!,
			lastRow: sheet.rows[2]!,
			firstColumn: sheet.columns[0]!,
			lastColumn: sheet.columns[0]!,
			options,
			allowInvalid: true,
			createdAt: '2026-12-04T00:00:00.000Z',
		},
	]
	const bytes = await workbookToXlsx(workbook)
	const archive = await JSZip.loadAsync(bytes)
	expect(await archive.file('xl/workbook.xml')!.async('string')).toContain(
		'name="Kody Dropdown Options 2" sheetId="2" r:id="rId2" state="veryHidden"',
	)
	expect(
		await archive.file('xl/worksheets/sheet1.xml')!.async('string'),
	).toContain('<formula1>_KodyDropdownOptions_1</formula1>')
	const imported = await workbookFromXlsx(bytes)
	expect(imported.sheets.map(({ name }) => name)).toEqual([sheet.name])
	expect(imported.sheets[0]?.dropdowns?.[0]?.options).toEqual(options)
	expect(imported.sheets[0]?.dropdowns?.[0]?.allowInvalid).toBe(true)
	expect(imported.namedRanges).toEqual([])
})

test('Excel round trips a live dropdown backed by another sheet', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const source = workbookSheetFromRows([['Ready'], ['']], "Team's choices")
	const tasks = workbookSheetFromRows([['Ready']], 'Tasks')
	tasks.dropdowns = [
		{
			id: crypto.randomUUID(),
			firstRow: tasks.rows[0]!,
			lastRow: tasks.rows[0]!,
			firstColumn: tasks.columns[0]!,
			lastColumn: tasks.columns[0]!,
			source: {
				sheetId: source.id,
				firstRow: source.rows[0]!,
				lastRow: source.rows[1]!,
				firstColumn: source.columns[0]!,
				lastColumn: source.columns[0]!,
			},
			options: [],
			allowInvalid: true,
			createdAt: '2026-12-04T00:00:00.000Z',
		},
	]
	const bytes = await workbookToXlsx({ version: 1, sheets: [tasks, source] })
	const imported = await workbookFromXlsx(bytes)
	const choices = imported.sheets[1]!
	const rule = imported.sheets[0]?.dropdowns?.[0]
	expect(rule?.source?.sheetId).toBe(choices.id)
	expect(rule?.allowInvalid).toBe(true)
	expect(imported.namedRanges).toEqual([])
	expect(workbookDropdownOptions(imported, rule!)).toEqual(['Ready'])
	choices.cells[choices.rows[1] + ':' + choices.columns[0]] = {
		input: 'Waiting',
	}
	expect(workbookDropdownOptions(imported, rule!)).toEqual(['Ready', 'Waiting'])
})

test('live dropdown sources follow duplication, cut and paste, and row deletion', async () => {
	const { moveCollaborativeWorkbookRange } =
		await import('./collaborative-document.ts')
	const { duplicateWorkbookSheet, deleteWorkbookLines } =
		await import('./workspace-workbook.ts')
	const { loadWorkbookLineReferenceRewriter } =
		await import('./workbook-sheet-references.ts')
	const workbook = createWorkspaceWorkbook()
	const source = workbook.sheets[0]!
	const destination = createWorkspaceWorkbook().sheets[0]!
	destination.name = 'Choices'
	workbook.sheets.push(destination)
	source.cells[source.rows[0] + ':' + source.columns[0]] = { input: 'Ready' }
	source.cells[source.rows[1] + ':' + source.columns[0]] = { input: 'Waiting' }
	source.cells[source.rows[0] + ':' + source.columns[1]] = { input: 'Ready' }
	source.dropdowns = [
		{
			id: crypto.randomUUID(),
			firstRow: source.rows[0]!,
			lastRow: source.rows[0]!,
			firstColumn: source.columns[1]!,
			lastColumn: source.columns[1]!,
			options: [],
			source: {
				sheetId: source.id,
				firstRow: source.rows[0]!,
				lastRow: source.rows[1]!,
				firstColumn: source.columns[0]!,
				lastColumn: source.columns[0]!,
			},
			createdAt: new Date().toISOString(),
		},
	]
	const copy = duplicateWorkbookSheet(source)
	copy.cells[copy.rows[0] + ':' + copy.columns[0]] = { input: 'Review' }
	expect(
		workbookDropdownOptions(
			{ ...workbook, sheets: [copy] },
			copy.dropdowns![0]!,
		),
	).toEqual(['Review', 'Waiting'])
	const doc = createCollaborativeDocument(
		JSON.stringify(workbook),
		workspaceWorkbookMediaType,
	)
	await moveCollaborativeWorkbookRange(doc, {
		from: {
			sheetId: source.id,
			rows: source.rows.slice(0, 2),
			columns: [source.columns[0]!],
		},
		to: {
			sheetId: destination.id,
			row: destination.rows[2]!,
			column: destination.columns[3]!,
		},
	})
	const moved = readWorkspaceWorkbook(
		collaborativeContent(doc, workspaceWorkbookMediaType),
	)
	const rule = moved.sheets[0]!.dropdowns![0]!
	expect(rule.source?.sheetId).toBe(destination.id)
	expect(workbookDropdownOptions(moved, rule)).toEqual(['Ready', 'Waiting'])
	deleteWorkbookLines(
		moved,
		{ sheet_id: destination.id, axis: 'rows', ids: [destination.rows[2]!] },
		await loadWorkbookLineReferenceRewriter(),
	)
	expect(
		workbookDropdownOptions(moved, moved.sheets[0]!.dropdowns![0]!),
	).toEqual(['Waiting'])
})

test('bulk edits validate live dropdowns against the final source values', async () => {
	const { updateCollaborativeWorkbookCellBatches } =
		await import('./collaborative-document.ts')
	const { patchWorkspaceWorkbook } = await import('./workspace-workbook.ts')
	const workbook = createWorkspaceWorkbook()
	const target = workbook.sheets[0]!
	const source = createWorkspaceWorkbook().sheets[0]!
	source.name = 'Choices'
	workbook.sheets.push(source)
	const sourceKey = source.rows[0] + ':' + source.columns[0]
	const targetKey = target.rows[0] + ':' + target.columns[0]
	source.cells[sourceKey] = { input: 'Ready' }
	target.cells[targetKey] = { input: 'Ready' }
	target.dropdowns = [
		{
			id: crypto.randomUUID(),
			firstRow: target.rows[0]!,
			lastRow: target.rows[0]!,
			firstColumn: target.columns[0]!,
			lastColumn: target.columns[0]!,
			options: [],
			source: {
				sheetId: source.id,
				firstRow: source.rows[0]!,
				lastRow: source.rows[0]!,
				firstColumn: source.columns[0]!,
				lastColumn: source.columns[0]!,
			},
			createdAt: new Date().toISOString(),
		},
	]
	const content = JSON.stringify(workbook)
	const doc = createCollaborativeDocument(content, workspaceWorkbookMediaType)
	const batch = (input: string) => [
		{ sheetId: target.id, updates: [{ key: targetKey, input }] },
		{ sheetId: source.id, updates: [{ key: sourceKey, input: 'Waiting' }] },
	]
	expect(() =>
		updateCollaborativeWorkbookCellBatches(doc, batch('Ready')),
	).toThrow('Choose one of the listed values')
	expect(
		readWorkspaceWorkbook(collaborativeContent(doc, workspaceWorkbookMediaType))
			.sheets[1]?.cells[sourceKey]?.input,
	).toBe('Ready')
	updateCollaborativeWorkbookCellBatches(doc, batch('Waiting'))
	const updated = readWorkspaceWorkbook(
		collaborativeContent(doc, workspaceWorkbookMediaType),
	)
	const patched = readWorkspaceWorkbook(
		patchWorkspaceWorkbook(
			content,
			batch('Waiting').flatMap(({ sheetId, updates }) =>
				updates.map(({ key, input }) => ({
					sheet_id: sheetId,
					row_id: key.split(':')[0]!,
					column_id: key.split(':')[1]!,
					input,
				})),
			),
		),
	)
	expect(updated.sheets[0]?.cells[targetKey]?.input).toBe('Waiting')
	expect(patched.sheets[0]?.cells[targetKey]?.input).toBe('Waiting')
})

test('line sizes merge by stable ID and round-trip through Excel', async () => {
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const [first, second] = sheet.columns
	const local = createCollaborativeDocument(
		JSON.stringify(workbook),
		workspaceWorkbookMediaType,
	)
	const peer = new Y.Doc()
	const history = createWorkbookUndoManager(local)
	Y.applyUpdate(peer, Y.encodeStateAsUpdate(local))
	resizeCollaborativeWorkbookColumn(local, {
		sheet_id: sheet.id,
		column_id: first!,
		width: 188,
	})
	resizeCollaborativeWorkbookColumn(peer, {
		sheet_id: sheet.id,
		column_id: second!,
		width: 216,
	})
	resizeCollaborativeWorkbookRow(local, {
		sheet_id: sheet.id,
		row_id: sheet.rows[1]!,
		height: 88,
	})
	resizeCollaborativeWorkbookRow(peer, {
		sheet_id: sheet.id,
		row_id: sheet.rows[2]!,
		height: 112,
	})
	Y.applyUpdate(local, Y.encodeStateAsUpdate(peer))
	const currentSheet = () =>
		readWorkspaceWorkbook(
			collaborativeContent(local, workspaceWorkbookMediaType),
		).sheets[0]!
	history.undo()
	expect(currentSheet().rowHeights).toEqual({ [sheet.rows[2]!]: 112 })
	history.undo()
	expect(currentSheet().columnWidths).toEqual({ [second!]: 216 })
	history.redo()
	history.redo()
	resizeCollaborativeWorkbookColumn(local, {
		sheet_id: sheet.id,
		column_id: first!,
		width: null,
	})
	expect(currentSheet().columnWidths).toEqual({ [second!]: 216 })
	history.undo()
	const saved = readWorkspaceWorkbook(
		collaborativeContent(local, workspaceWorkbookMediaType),
	)
	expect(saved.sheets[0]?.columnWidths).toEqual({
		[first!]: 188,
		[second!]: 216,
	})
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const imported = (await workbookFromXlsx(await workbookToXlsx(saved)))
		.sheets[0]!
	expect(
		Math.abs(imported.columnWidths![imported.columns[0]!]! - 188),
	).toBeLessThan(8)
	expect(
		Math.abs(imported.columnWidths![imported.columns[1]!]! - 216),
	).toBeLessThan(8)
	expect(saved.sheets[0]?.rowHeights).toEqual({
		[sheet.rows[1]!]: 88,
		[sheet.rows[2]!]: 112,
	})
	expect(imported.rowHeights![imported.rows[1]!]).toBe(88)
	expect(imported.rowHeights![imported.rows[2]!]).toBe(112)

	local.destroy()
	peer.destroy()
})

test('range borders draw a single edge at each interior seam', () => {
	const sheet = createWorkspaceWorkbook().sheets[0]!
	const range = { top: 0, bottom: 1, left: 0, right: 1 }
	const inside = workbookRangeBorders(sheet, range, 'inside')
	expect(inside.map(({ borders }) => borders)).toEqual([
		['right', 'bottom'],
		['bottom'],
		['right'],
	])
	const outside = workbookRangeBorders(sheet, range, 'outside')
	expect(outside.map(({ borders }) => borders)).toEqual([
		['top', 'left'],
		['top', 'right'],
		['bottom', 'left'],
		['right', 'bottom'],
	])
})

test('XLSX exports alternating colors, including fills on empty cells', async () => {
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const sheet = createWorkspaceWorkbook().sheets[0]!
	const key = (row: number, column: number) =>
		sheet.rows[row] + ':' + sheet.columns[column]
	sheet.cells[key(0, 0)] = { input: 'Heading' }
	sheet.cells[key(1, 0)] = { input: '=2+2', fillColor: '#ffaa00' }
	sheet.cells[key(2, 0)] = { input: 'Second band' }
	sheet.conditionalFormats = [
		{
			id: crypto.randomUUID(),
			kind: 'bandedRows',
			value: '',
			color: 'green',
			firstRow: sheet.rows[0]!,
			lastRow: sheet.rows[3]!,
			firstColumn: sheet.columns[0]!,
			lastColumn: sheet.columns[1]!,
			bandColors: {
				first: '#ffffff',
				second: '#eeeeee',
				header: '#ddeeff',
				footer: '#aabbcc',
			},
			createdAt: new Date().toISOString(),
		},
	]
	const bytes = await workbookToXlsx({ version: 1, sheets: [sheet] })
	const restored = (await workbookFromXlsx(bytes)).sheets[0]!
	const at = (row: number, column: number) =>
		restored.cells[restored.rows[row] + ':' + restored.columns[column]]
	expect(at(0, 0)).toMatchObject({ input: 'Heading', fillColor: '#ddeeff' })
	expect(at(1, 0)).toMatchObject({ input: '=2+2', fillColor: '#ffaa00' })
	expect(at(1, 1)).toMatchObject({ input: '', fillColor: '#ffffff' })
	expect(at(2, 0)).toMatchObject({ input: 'Second band', fillColor: '#eeeeee' })
	expect(at(3, 1)).toMatchObject({ input: '', fillColor: '#aabbcc' })
})

test('decimal controls preserve units and leave dates and text alone', async () => {
	const { adjustWorkbookDecimalPlaces, workbookCurrencyFormatCode } =
		await import('./workbook-display.ts')
	expect(workbookCurrencyFormatCode('EUR')).toBe('"€"#,##0.00')
	expect(workbookCurrencyFormatCode('JPY')).toBe('"¥"#,##0')
	expect(workbookCurrencyFormatCode('KWD').endsWith('0.000')).toBe(true)
	expect(
		adjustWorkbookDecimalPlaces(
			'currency',
			workbookCurrencyFormatCode('EUR'),
			1,
			-1,
		),
	).toBe('"€"#,##0.0')
	expect(adjustWorkbookDecimalPlaces('currency', undefined, 5, 1)).toBe(
		'"$"#,##0.000',
	)
	expect(adjustWorkbookDecimalPlaces('percent', '0.0%', 0.5, -1)).toBe('0%')
	expect(adjustWorkbookDecimalPlaces('scientific', undefined, 25, -1)).toBe(
		'0.0E+00',
	)
	expect(adjustWorkbookDecimalPlaces(undefined, undefined, 0.125, -1)).toBe(
		'0.00',
	)
	expect(adjustWorkbookDecimalPlaces(undefined, undefined, 1e-7, 1)).toBe(
		'0.00000000',
	)
	expect(
		adjustWorkbookDecimalPlaces('date', undefined, 46000, 1),
	).toBeUndefined()
	expect(adjustWorkbookDecimalPlaces('text', undefined, 5, 1)).toBeUndefined()
})

test('XLSX retains custom number formats through value edits', async () => {
	const { read, utils, write } = await import('xlsx')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { applyWorkbookCellUpdate, workbookCellFormatting } =
		await import('./workspace-workbook.ts')
	const file = utils.book_new()
	const pattern = '"ID "0000'
	utils.book_append_sheet(
		file,
		{
			'!ref': 'A1',
			A1: { t: 'n', v: 7, z: pattern },
		},
		'Sheet',
	)
	const workbook = await workbookFromXlsx(
		write(file, { type: 'array', bookType: 'xlsx' }),
	)
	const sheet = workbook.sheets[0]!
	const key = sheet.rows[0] + ':' + sheet.columns[0]
	expect(sheet.cells[key]).toMatchObject({
		input: '7',
		numberFormatCode: pattern,
	})
	sheet.cells[key] = applyWorkbookCellUpdate(sheet.cells[key], { input: '8' })!
	expect(workbookCellFormatting(sheet.cells[key]).numberFormatCode).toBe(
		pattern,
	)
	const bytes = await workbookToXlsx(workbook)
	const output = read(bytes, { type: 'array', cellNF: true }).Sheets.Sheet!
	expect(output.A1).toMatchObject({ v: 8, w: 'ID 0008', z: pattern })
	expect(
		applyWorkbookCellUpdate(sheet.cells[key], { format: 'number' })
			?.numberFormatCode,
	).toBeUndefined()
})

test('XLSX preserves number formats on empty cells without adding values', async () => {
	const { read } = await import('xlsx')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const sheet = workbookSheetFromRows(
		[
			['Amount', ''],
			['', ''],
		],
		'Sheet',
	)
	const key = sheet.rows[1] + ':' + sheet.columns[1]
	sheet.cells[key] = { input: '', format: 'currency' }
	const bytes = await workbookToXlsx({ version: 1, sheets: [sheet] })
	const exported = read(bytes, {
		type: 'array',
		cellNF: true,
		sheetStubs: true,
	}).Sheets.Sheet!
	expect(exported.B2).toMatchObject({ t: 'z', z: '"$"#,##0.00' })
	expect(exported.B2.v).toBeUndefined()
	const [restored] = (await workbookFromXlsx(bytes)).sheets
	expect(restored?.cells[restored.rows[1] + ':' + restored.columns[1]]).toEqual(
		{
			input: '',
			format: 'currency',
		},
	)
})

test('SPARKLINE keeps chart data separate from cell text and reads range options', async () => {
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const sheet = workbookSheetFromRows(
		[
			['1', '2', '=SPARKLINE(A1:B1)', '=SPARKLINE(A1:B2,A3:B4)'],
			[
				'3',
				'',
				'=SPARKLINE(A1:B1,{"charttype","winloss"})',
				'=SPARKLINE(A1:B1,{"charttype","bar"})',
			],
			['charttype', 'column'],
			['empty', 'zero'],
		],
		'Trends',
	)
	const values = await calculateWorkbook({ version: 1, sheets: [sheet] })
	const key = (r: number, c: number) => sheet.rows[r] + ':' + sheet.columns[c]
	expect(values.sparkline(sheet.id, key(0, 2))).toMatchObject({
		kind: 'line',
		values: [1, 2],
	})
	expect(values.sparkline(sheet.id, key(0, 3))).toMatchObject({
		kind: 'column',
		values: [1, 2, 3, 0],
	})
	expect(values.sparkline(sheet.id, key(1, 2))?.kind).toBe('winloss')
	expect(values.sparkline(sheet.id, key(1, 3))?.kind).toBe('bar')
	expect(values(sheet.id, key(0, 2))).toBe('')
	expect(values.result(sheet.id, key(0, 2))).toBeUndefined()
})

test('XLSX carries native sparklines and restores their source ranges on import', async () => {
	const { default: JSZip } = await import('jszip')
	const { read } = await import('xlsx')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const { workbookSparklineMarks } = await import('./workbook-sparkline.ts')
	const source = workbookSheetFromRows([['4'], ['-2'], ['7']], 'Sales: 2026')
	const report = workbookSheetFromRows(
		[
			[
				'=SPARKLINE(\'Sales: 2026\'!A1:A3,{"markercolor","#123456";"highcolor","#ff6600";"axis",TRUE})',
				'=SPARKLINE(\'Sales: 2026\'!A1:A3,{"charttype","column";"negcolor","#f00";"axis",TRUE})',
				'=SPARKLINE(\'Sales: 2026\'!A1:A3,{"charttype","winloss"})',
				'=SPARKLINE(\'Sales: 2026\'!A1:A3,{"charttype","bar"})',
			],
		],
		'Report',
	)
	const bytes = await workbookToXlsx({ version: 1, sheets: [source, report] })
	const archive = await JSZip.loadAsync(bytes)
	const xml = await archive.file('xl/worksheets/sheet2.xml')!.async('string')
	expect(xml).toContain('uri="{05C60535-1F16-4FD2-B633-F4F36F0B64E0}"')
	expect(xml).toContain(
		"<xm:f>'Sales_ 2026'!A1:A3</xm:f><xm:sqref>A1</xm:sqref>",
	)
	expect(xml).toContain('<x14:colorMarkers rgb="FF123456"/>')
	expect(xml).toContain('markers="1"')
	expect(xml).toContain('<x14:sparklineGroup type="column"')
	expect(xml).toContain('<x14:sparklineGroup type="stacked"')
	expect(xml).toContain('<x14:colorNegative rgb="FFFF0000"/>')
	expect(xml).not.toContain('<xm:sqref>D1</xm:sqref>')
	const serialized = read(bytes, { type: 'array' }).Sheets.Report!
	expect(serialized.A1?.f).toBeUndefined()
	expect(serialized.D1?.f).toMatch(/^SPARKLINE\(/)
	const imported = await workbookFromXlsx(bytes)
	const restored = imported.sheets[1]!
	const calculated = await calculateWorkbook(imported)
	const key = (column: number) =>
		restored.rows[0] + ':' + restored.columns[column]
	const line = calculated.sparkline(restored.id, key(0))!
	expect(line.values).toEqual([4, -2, 7])
	const marks = workbookSparklineMarks(line, '#000')
	expect(marks.map(({ tag }) => tag)).toEqual([
		'line',
		'polyline',
		'circle',
		'circle',
		'circle',
	])
	expect(
		marks
			.filter(({ tag }) => tag === 'circle')
			.map(({ attributes }) => attributes.fill),
	).toEqual(['#123456', '#123456', '#ff6600'])
	expect(
		workbookSparklineMarks({ ...line, options: {} }, '#000').map(
			({ tag }) => tag,
		),
	).toEqual(['polyline'])
	expect(calculated.sparkline(restored.id, key(1))).toMatchObject({
		kind: 'column',
		options: { negcolor: '#ff0000', axis: true },
	})
	expect(calculated.sparkline(restored.id, key(2))?.kind).toBe('winloss')
	expect(calculated.sparkline(restored.id, key(3))?.kind).toBe('bar')
	archive.file(
		'xl/worksheets/sheet2.xml',
		xml
			.replace('<xm:sqref>A1</xm:sqref>', '<xm:sqref>H4</xm:sqref>')
			.replace(
				'<x14:colorNegative rgb="FFFF0000"/>',
				'<x14:colorNegative theme="4" tint="0.5"/>',
			)
			.replace(
				'<x14:sparklineGroup type="column"',
				'<x14:sparklineGroup type="column" high="1"',
			)
			.replace(
				'<x14:colorNegative theme="4" tint="0.5"/>',
				'<x14:colorNegative theme="4" tint="0.5"/><x14:colorHigh indexed="4"/>',
			),
	)
	const themePath = 'xl/theme/theme1.xml'
	const theme = await archive.file(themePath)!.async('string')
	archive.file(
		themePath,
		theme.replace(
			/<a:accent1>[\s\S]*?<\/a:accent1>/,
			'<a:accent1><a:srgbClr val="204080"/></a:accent1>',
		),
	)
	const outsideUsedRange = await workbookFromXlsx(
		await archive.generateAsync({ type: 'arraybuffer' }),
	)
	const outsideSheet = outsideUsedRange.sheets[1]!
	const recolored = await calculateWorkbook(outsideUsedRange)
	expect(
		recolored.sparkline(
			outsideSheet.id,
			outsideSheet.rows[0] + ':' + outsideSheet.columns[1],
		),
	).toMatchObject({
		options: { negcolor: '#7396dc', highcolor: '#0000ff', axis: true },
	})
	expect(
		outsideSheet.cells[outsideSheet.rows[3] + ':' + outsideSheet.columns[7]]
			?.input,
	).toContain("=SPARKLINE('Sales_ 2026'!A1:A3")
})

test('sparkline blank modes preserve gaps, interpolation, and zeros through XLSX', async () => {
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const { workbookSparklineMarks } = await import('./workbook-sparkline.ts')
	const modes = ['gap', 'span', 'zero'] as const
	const sheet = workbookSheetFromRows(
		[
			[
				'1',
				'2',
				'',
				'4',
				'5',
				...modes.map((mode) => `=SPARKLINE(A1:E1,{"empty","${mode}"})`),
			],
		],
		'Sheet',
	)
	const workbook = await workbookFromXlsx(
		await workbookToXlsx({ version: 1, sheets: [sheet] }),
	)
	const results = await calculateWorkbook(workbook)
	const restored = workbook.sheets[0]!
	for (const [index, mode] of modes.entries()) {
		const sparkline = results.sparkline(
			restored.id,
			restored.rows[0] + ':' + restored.columns[5 + index],
		)!
		expect(sparkline.options.empty).toBe(mode)
		expect(sparkline.values).toEqual([1, 2, mode === 'zero' ? 0 : null, 4, 5])
		const lines = workbookSparklineMarks(sparkline, '#000').filter(
			({ tag }) => tag === 'polyline',
		)
		const positions = lines.map(({ attributes }) =>
			String(attributes.points)
				.split(' ')
				.map((point) => Number(point.split(',')[0])),
		)
		expect(positions).toEqual(
			mode === 'gap'
				? [
						[2, 26],
						[74, 98],
					]
				: mode === 'span'
					? [[2, 26, 74, 98]]
					: [[2, 26, 50, 74, 98]],
		)
	}
})

test('XLSX round-trips upward, downward, and stacked cell text', async () => {
	const { default: JSZip } = await import('jszip')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const sheet = workbookSheetFromRows([['Up', 'Down', 'Stacked']], 'Sheet')
	const keys = sheet.columns.map((column) => sheet.rows[0] + ':' + column)
	const rotations = [45, -30, 'stacked'] as const
	for (const [index, rotation] of rotations.entries()) {
		sheet.cells[keys[index]!]!.rotation = rotation
	}
	const bytes = await workbookToXlsx({ version: 1, sheets: [sheet] })
	const archive = await JSZip.loadAsync(bytes)
	const styles = await archive.file('xl/styles.xml')!.async('string')
	for (const angle of [45, 120, 255]) {
		expect(styles).toContain(`textRotation="${angle}"`)
	}
	const [restored] = (await workbookFromXlsx(bytes)).sheets
	expect(
		restored!.columns.map(
			(column) => restored!.cells[restored!.rows[0] + ':' + column]?.rotation,
		),
	).toEqual(rotations)
})

test('XLSX imports and exports native relative date rules with and without formulas', async () => {
	const { default: JSZip } = await import('jszip')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const sheet = workbookSheetFromRows([['2026-12-02'], ['2026-12-03']], 'Sheet')
	sheet.conditionalFormats = [
		'today',
		'yesterday',
		'tomorrow',
		'last7',
		'last30',
		'thisWeek',
		'nextMonth',
	].map((value, index) => ({
		id: crypto.randomUUID(),
		firstRow: sheet.rows[0]!,
		lastRow: sheet.rows[1]!,
		firstColumn: sheet.columns[0]!,
		lastColumn: sheet.columns[0]!,
		kind: 'datePeriod',
		value,
		color: 'red',
		bold: true,
		priority: -index,
		createdAt: new Date().toISOString(),
	}))
	const bytes = await workbookToXlsx({ version: 1, sheets: [sheet] })
	const zip = await JSZip.loadAsync(bytes)
	const path = 'xl/worksheets/sheet1.xml'
	const xml = await zip.file(path)!.async('string')
	for (const period of [
		'today',
		'yesterday',
		'tomorrow',
		'last7Days',
		'thisWeek',
		'nextMonth',
	]) {
		expect(xml).toContain('type="timePeriod" timePeriod="' + period + '"')
	}
	expect(xml).toContain('type="expression"')
	zip.file(
		path,
		xml.replace(
			/(<cfRule type="timePeriod" timePeriod="today"[^>]+)>.*?<\/cfRule>/,
			'$1/>',
		),
	)
	const restored = await workbookFromXlsx(
		await zip.generateAsync({ type: 'arraybuffer' }),
	)
	expect(
		restored.sheets[0]?.conditionalFormats?.map(
			({ kind, value, color, bold }) => ({ kind, value, color, bold }),
		),
	).toEqual(
		[
			'today',
			'yesterday',
			'tomorrow',
			'last7',
			'last30',
			'thisWeek',
			'nextMonth',
		].map((value) => ({
			kind: 'datePeriod',
			value,
			color: 'red',
			bold: true,
		})),
	)
})

test('XLSX preserves conditional underline and strikethrough without a fill', async () => {
	const { default: JSZip } = await import('jszip')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const sheet = workbookSheetFromRows([['10']], 'Sheet')
	sheet.conditionalFormats = [
		{
			id: crypto.randomUUID(),
			firstRow: sheet.rows[0]!,
			lastRow: sheet.rows[0]!,
			firstColumn: sheet.columns[0]!,
			lastColumn: sheet.columns[0]!,
			kind: 'greater',
			value: '5',
			color: 'green',
			hideFill: true,
			underline: true,
			strikethrough: true,
			createdAt: new Date().toISOString(),
		},
	]
	const bytes = await workbookToXlsx({ version: 1, sheets: [sheet] })
	const zip = await JSZip.loadAsync(bytes)
	const styles = await zip.file('xl/styles.xml')!.async('string')
	expect(styles).toContain('<dxf><font><strike/><u/></font></dxf>')
	zip.file(
		'xl/styles.xml',
		styles.replace(
			'<dxf><font><strike/><u/></font></dxf>',
			'<dxf><font><strike val="1"/><u val="single"/></font></dxf>',
		),
	)
	const restored = await workbookFromXlsx(
		await zip.generateAsync({ type: 'arraybuffer' }),
	)
	expect(restored.sheets[0]?.conditionalFormats?.[0]).toMatchObject({
		hideFill: true,
		underline: true,
		strikethrough: true,
	})
})

test('XLSX preserves custom conditional fills and all three custom color stops', async () => {
	const { default: JSZip } = await import('jszip')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const sheet = workbookSheetFromRows(
		[
			['10', '10'],
			['20', '20'],
		],
		'Sheet',
	)
	const bounds = {
		firstRow: sheet.rows[0]!,
		lastRow: sheet.rows[1]!,
		createdAt: new Date().toISOString(),
	}
	sheet.conditionalFormats = [
		{
			...bounds,
			id: crypto.randomUUID(),
			firstColumn: sheet.columns[0]!,
			lastColumn: sheet.columns[0]!,
			kind: 'greater',
			value: '5',
			color: '#3182ce',
			textColor: '#123456',
		},
		{
			...bounds,
			id: crypto.randomUUID(),
			firstColumn: sheet.columns[1]!,
			lastColumn: sheet.columns[1]!,
			kind: 'scale',
			value: '',
			upper: '',
			color: '#274060',
			midpointColor: '#e3ba22',
			upperColor: '#b4e8cd',
		},
	]
	const restored = await workbookFromXlsx(
		await workbookToXlsx({ version: 1, sheets: [sheet] }),
	)
	expect(restored.sheets[0]?.conditionalFormats).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ kind: 'greater', color: '#3182ce' }),
			expect.objectContaining({
				kind: 'scale',
				color: '#274060',
				midpointColor: '#e3ba22',
				upperColor: '#b4e8cd',
			}),
		]),
	)
	const zip = await JSZip.loadAsync(
		await workbookToXlsx({ version: 1, sheets: [sheet] }),
	)
	const stylesPath = 'xl/styles.xml'
	const styles = await zip.file(stylesPath)!.async('string')
	zip.file(
		stylesPath,
		styles
			.replace('<bgColor rgb="FF3182CE"/>', '<bgColor theme="4" tint="0.5"/>')
			.replace('<color rgb="FF123456"/>', '<color indexed="0"/>')
			.replace(
				'</styleSheet>',
				'<colors><indexedColors><rgbColor rgb="FF123456"/></indexedColors></colors></styleSheet>',
			),
	)
	const sheetPath = 'xl/worksheets/sheet1.xml'
	const xml = await zip.file(sheetPath)!.async('string')
	zip.file(
		sheetPath,
		xml.replace('<color rgb="FF274060"/>', '<color theme="4"/>'),
	)
	const themePath = 'xl/theme/theme1.xml'
	const theme = await zip.file(themePath)!.async('string')
	zip.file(
		themePath,
		theme.replace(
			/<a:accent1>[\s\S]*?<\/a:accent1>/,
			'<a:accent1><a:srgbClr val="000000"/></a:accent1>',
		),
	)
	const imported = await workbookFromXlsx(
		await zip.generateAsync({ type: 'arraybuffer' }),
	)
	const rules = imported.sheets[0]?.conditionalFormats ?? []
	expect(rules.find(({ kind }) => kind === 'greater')).toMatchObject({
		color: '#808080',
		textColor: '#123456',
	})
	expect(rules.find(({ kind }) => kind === 'scale')).toMatchObject({
		color: '#000000',
		midpointColor: '#e3ba22',
		upperColor: '#b4e8cd',
	})
	const standardStyles = (await zip.file(stylesPath)!.async('string'))
		.replace(
			'<colors><indexedColors><rgbColor rgb="FF123456"/></indexedColors></colors>',
			'',
		)
		.replace('<color indexed="0"/>', '<color indexed="2"/>')
	zip.file(stylesPath, standardStyles)
	const standard = await workbookFromXlsx(
		await zip.generateAsync({ type: 'arraybuffer' }),
	)
	expect(
		standard.sheets[0]?.conditionalFormats?.find(
			({ kind }) => kind === 'greater',
		),
	).toMatchObject({ color: '#808080', textColor: '#ff0000' })
})

test('color scales use interpolated percentiles and preserve relative stops in XLSX', async () => {
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { resolveWorkbookScaleBounds, validWorkbookScaleBounds } =
		await import('./workspace-workbook.ts')
	const sheet = workbookSheetFromRows(
		[['0'], ['10'], ['20'], ['1000']],
		'Sheet',
	)
	const rule = {
		id: crypto.randomUUID(),
		firstRow: sheet.rows[0]!,
		lastRow: sheet.rows[3]!,
		firstColumn: sheet.columns[0]!,
		lastColumn: sheet.columns[0]!,
		kind: 'scale' as const,
		value: '10',
		upper: '50',
		midpoint: '90',
		color: 'red',
		midpointColor: 'amber',
		upperColor: 'green',
		scaleTypes: {
			minimum: 'percentile',
			midpoint: 'percentile',
			maximum: 'percent',
		} as const,
		createdAt: new Date().toISOString(),
	}
	expect(
		validWorkbookScaleBounds(
			rule.value,
			rule.upper,
			rule.midpoint,
			rule.scaleTypes,
		),
	).toBe(true)
	expect(
		validWorkbookScaleBounds('101', rule.upper, rule.midpoint, rule.scaleTypes),
	).toBe(false)
	expect(resolveWorkbookScaleBounds([1000, 20, 0, 10], rule)).toEqual({
		minimum: expect.closeTo(3),
		midpoint: expect.closeTo(706),
		maximum: 500,
	})
	sheet.conditionalFormats = [rule]
	const imported = await workbookFromXlsx(
		await workbookToXlsx({ version: 1, sheets: [sheet] }),
	)
	expect(imported.sheets[0]?.conditionalFormats?.[0]).toMatchObject({
		value: '10',
		upper: '50',
		midpoint: '90',
		scaleTypes: rule.scaleTypes,
	})
})

test('relative conditional date rules round-trip in XLSX with a live TODAY expression', async () => {
	const { default: JSZip } = await import('jszip')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { workbookConditionMatches } = await import('./workspace-workbook.ts')
	const sheet = workbookSheetFromRows([['2026-09-15'], ['2026-09-16']], 'Sheet')
	const rule = {
		id: crypto.randomUUID(),
		firstRow: sheet.rows[0]!,
		lastRow: sheet.rows[1]!,
		firstColumn: sheet.columns[0]!,
		lastColumn: sheet.columns[0]!,
		kind: 'datePeriod' as const,
		value: 'last7',
		color: 'green' as const,
		createdAt: new Date().toISOString(),
	}
	const matches = (serial: number | undefined) =>
		workbookConditionMatches(
			rule,
			{
				blank: serial === undefined,
				text: () => '',
				number: () => serial,
				date: () => serial,
			},
			100,
		)
	expect([93.9, 94, 100.9, 101, undefined].map(matches)).toEqual([
		false,
		true,
		true,
		false,
		false,
	])
	sheet.conditionalFormats = [rule]
	const bytes = await workbookToXlsx({ version: 1, sheets: [sheet] })
	const zip = await JSZip.loadAsync(bytes)
	expect(await zip.file('xl/worksheets/sheet1.xml')!.async('string')).toContain(
		'INT(A1)&gt;=TODAY()+(-6),INT(A1)&lt;=TODAY()',
	)
	expect(
		(await workbookFromXlsx(bytes)).sheets[0]?.conditionalFormats?.[0],
	).toMatchObject({ kind: 'datePeriod', value: 'last7' })
})

test('custom conditional formulas evaluate relative references without changing sheet cells', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { insertWorkbookLines } = await import('./workspace-workbook.ts')
	const { loadWorkbookLineInsertionRewriter } =
		await import('./workbook-sheet-references.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			['header', 'header', 'header'],
			['10', 'one', 'two'],
			['2', 'three', 'four'],
		],
		'Sheet',
	)
	const id = crypto.randomUUID()
	sheet.conditionalFormats = [
		{
			id,
			firstRow: sheet.rows[1]!,
			lastRow: sheet.rows[2]!,
			firstColumn: sheet.columns[1]!,
			lastColumn: sheet.columns[2]!,
			kind: 'formula',
			value: '=$A2>5',
			color: 'green',
			createdAt: new Date().toISOString(),
		},
	]
	const computed = await calculateWorkbook({ version: 1, sheets: [sheet] })
	const key = (row: number, column: number) =>
		sheet.rows[row] + ':' + sheet.columns[column]
	expect(computed.conditionalMatch(sheet.id, id, key(1, 1))).toBe(true)
	expect(computed.conditionalMatch(sheet.id, id, key(1, 2))).toBe(true)
	expect(computed.conditionalMatch(sheet.id, id, key(2, 1))).toBe(false)
	expect(computed(sheet.id, key(1, 1))).toBe('one')
	const restored = await workbookFromXlsx(
		await workbookToXlsx({ version: 1, sheets: [sheet] }),
	)
	const imported = restored.sheets[0]!
	const importedId = imported.conditionalFormats![0]!.id
	expect(imported.conditionalFormats?.[0]?.value).toBe('=$A2>5')
	insertWorkbookLines(
		restored,
		{
			sheet_id: imported.id,
			axis: 'rows',
			ids: [crypto.randomUUID()],
			before_id: imported.rows[1]!,
		},
		await loadWorkbookLineInsertionRewriter(),
	)
	const shifted = restored.sheets[0]!
	expect(shifted.conditionalFormats?.[0]?.value).toBe('=$A3>5')
	const afterInsert = await calculateWorkbook(restored)
	expect(
		afterInsert.conditionalMatch(
			shifted.id,
			importedId,
			shifted.rows[2] + ':' + shifted.columns[1],
		),
	).toBe(true)
})

test('XLSX round trips numeric and date validation ranges', async () => {
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { parseWorkbookFilterDate, assertWorkbookDropdownValues } =
		await import('./workspace-workbook.ts')
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const ranges = [
		{ kind: 'number', minimum: 1, maximum: 10 },
		{
			kind: 'date',
			minimum: parseWorkbookFilterDate('2026-05-01')!,
			maximum: parseWorkbookFilterDate('2026-05-31')!,
		},
		{ kind: 'number', operator: 'greater', minimum: 0 },
		{ kind: 'number', wholeNumbers: true, minimum: 1, maximum: 10 },
		{
			kind: 'date',
			operator: 'lessOrEqual',
			minimum: parseWorkbookFilterDate('2026-06-01')!,
		},
		{ kind: 'validDate' },
		{ kind: 'textLength', operator: 'lessOrEqual', minimum: 5 },
	] as const
	sheet.dropdowns = ranges.map((validation, index) => ({
		id: crypto.randomUUID(),
		firstRow: sheet.rows[0]!,
		lastRow: sheet.rows[2]!,
		firstColumn: sheet.columns[index]!,
		lastColumn: sheet.columns[index]!,
		options: [],
		validation,
		createdAt: new Date(2026, 0, 2 - index).toISOString(),
	}))
	const key = sheet.rows[0] + ':' + sheet.columns[0]
	sheet.cells[key] = { input: '5', format: 'text' }
	expect(() =>
		assertWorkbookDropdownValues(workbook, sheet, [{ key, input: '5' }]),
	).toThrow('Enter a number')
	delete sheet.cells[key]
	const roundTrip = await workbookFromXlsx(await workbookToXlsx(workbook))
	expect(
		roundTrip.sheets[0]?.dropdowns?.map(({ validation }) => validation),
	).toEqual(ranges)
})

test('XLSX round trips literal text validation rules and their ranges', async () => {
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const operators = ['contains', 'notContains', 'equal'] as const
	sheet.dropdowns = operators.map((operator, index) => ({
		id: crypto.randomUUID(),
		firstRow: sheet.rows[1]!,
		lastRow: sheet.rows[3]!,
		firstColumn: sheet.columns[index]!,
		lastColumn: sheet.columns[index]!,
		options: [],
		allowInvalid: index === 1 ? true : undefined,
		validation: { kind: 'text', operator, value: 'EU * "ready" & review' },
		createdAt: new Date(2026, 0, 3 - index).toISOString(),
	}))
	const roundTrip = await workbookFromXlsx(await workbookToXlsx(workbook))
	const imported = roundTrip.sheets[0]!
	expect(
		imported.dropdowns?.map((rule) => ({
			validation: rule.validation,
			allowInvalid: rule.allowInvalid,
			top: imported.rows.indexOf(rule.firstRow),
			bottom: imported.rows.indexOf(rule.lastRow),
			column: imported.columns.indexOf(rule.firstColumn),
		})),
	).toEqual(
		sheet.dropdowns.map((rule, column) => ({
			validation: rule.validation,
			allowInvalid: rule.allowInvalid,
			top: 1,
			bottom: 3,
			column,
		})),
	)
})

test('number and date validation comparisons honor inclusive and exclusive bounds', async () => {
	const { matchesWorkbookValidationRange } =
		await import('./workspace-workbook.ts')
	const wholeNumbers = {
		kind: 'number',
		wholeNumbers: true,
		minimum: 1,
		maximum: 10,
	} as const
	expect(matchesWorkbookValidationRange(wholeNumbers, 5)).toBe(true)
	expect(matchesWorkbookValidationRange(wholeNumbers, 5.5)).toBe(false)

	for (const [operator, accepted] of [
		['between', [2, 3]],
		['notBetween', [1, 4]],
		['greater', [3, 4]],
		['greaterOrEqual', [2, 3, 4]],
		['less', [1]],
		['lessOrEqual', [1, 2]],
		['equal', [2]],
		['notEqual', [1, 3, 4]],
	] as const) {
		expect(
			[1, 2, 3, 4].filter((value) =>
				matchesWorkbookValidationRange(
					{ kind: 'number', operator, minimum: 2, maximum: 3 },
					value,
				),
			),
		).toEqual(accepted)
	}
	expect(
		matchesWorkbookValidationRange(
			{ kind: 'date', operator: 'lessOrEqual', minimum: 2 },
			2.75,
		),
	).toBe(true)
})

test('text length counts whitespace and accepts numeric cell text', async () => {
	const { matchesWorkbookValidation } = await import('./workspace-workbook.ts')
	const rule = { kind: 'textLength', operator: 'equal', minimum: 4 } as const
	expect(matchesWorkbookValidation(rule, 'A B ', undefined)).toBe(true)
	expect(matchesWorkbookValidation(rule, '1234', 1234)).toBe(true)
	expect(matchesWorkbookValidation(rule, 'abc', undefined)).toBe(false)
})

test('valid date rules accept dates and reject invalid dates', async () => {
	const {
		matchesWorkbookValidation,
		workbookCellNumber,
		workbookEnteredValue,
	} = await import('./workspace-workbook.ts')
	const rule = { kind: 'validDate' } as const
	for (const input of ['2024-02-29', '2024-02-29T12:00']) {
		expect(
			matchesWorkbookValidation(
				rule,
				input,
				workbookCellNumber(workbookEnteredValue(input)),
			),
		).toBe(true)
	}
	for (const input of ['2026-02-29', 'tomorrow', '99999999']) {
		expect(
			matchesWorkbookValidation(
				rule,
				input,
				workbookCellNumber(workbookEnteredValue(input)),
			),
		).toBe(false)
	}
})

test('text validation checks literal text, emails, and web URLs', async () => {
	const { matchesWorkbookValidation } = await import('./workspace-workbook.ts')
	expect(
		matchesWorkbookValidation(
			{ kind: 'text', operator: 'contains', value: 'Done' },
			'DONE today',
			undefined,
		),
	).toBe(true)
	expect(
		matchesWorkbookValidation(
			{ kind: 'text', operator: 'equal', value: 'Done' },
			'DONE today',
			undefined,
		),
	).toBe(false)
	expect(
		matchesWorkbookValidation(
			{ kind: 'text', operator: 'notContains', value: 'Hold' },
			'Ready',
			undefined,
		),
	).toBe(true)
	expect(
		matchesWorkbookValidation(
			{ kind: 'text', operator: 'email' },
			'owner@example.com',
			undefined,
		),
	).toBe(true)
	expect(
		matchesWorkbookValidation(
			{ kind: 'text', operator: 'email' },
			'owner@example',
			undefined,
		),
	).toBe(false)
	expect(
		matchesWorkbookValidation(
			{ kind: 'text', operator: 'url' },
			'https://example.com/docs',
			undefined,
		),
	).toBe(true)
	expect(
		matchesWorkbookValidation(
			{ kind: 'text', operator: 'url' },
			'mailto:owner@example.com',
			undefined,
		),
	).toBe(false)
})
