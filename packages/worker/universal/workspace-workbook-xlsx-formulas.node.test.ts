import { expect, test } from 'vitest'
import { createWorkspaceWorkbook } from './workspace-workbook.ts'

test('XLSX export translates Sheets FILTER conditions and preserves Excel fallbacks', async () => {
	const { read } = await import('xlsx')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { workbookToXlsx, workbookFromXlsx } =
		await import('./workbook-xlsx.ts')
	const sheet = workbookSheetFromRows(
		[
			['apple', '5', '=FILTER(A1:A4,B1:B4>2,A1:A4<>"plum",B1:B4<9)'],
			['pear', '8', ''],
			['plum', '7', '=FILTER(A1:A4,B1:B4>10,"empty")'],
			[
				'cherry',
				'1',
				'=INDEX(FILTER(A1:A4,B1:B4>2,{TRUE;FALSE;FALSE;FALSE}),1)',
			],
		],
		'Sheet',
	)
	const bytes = await workbookToXlsx({ version: 1, sheets: [sheet] })
	const exported = read(bytes, {
		type: 'array',
		xlfn: true,
	}).Sheets.Sheet!
	expect(exported.C1.f).toBe(
		'_xlfn._xlws.FILTER(A1:A4,(B1:B4>2)*(A1:A4<>"plum")*(B1:B4<9),NA())',
	)
	expect(exported.C3.f).toBe('_xlfn._xlws.FILTER(A1:A4,B1:B4>10,"empty")')
	expect(exported.C4.f).toContain('INDEX(_xlfn.LET(')
	expect(exported.C4.f).toContain('{TRUE;FALSE;FALSE;FALSE}')
	expect(exported.C4.v).toBe('apple')
	const restored = await workbookFromXlsx(bytes)
	const restoredSheet = restored.sheets[0]!
	const recalculated = await calculateWorkbook(restored)
	expect(
		restoredSheet.rows.map((row) =>
			recalculated.result(
				restoredSheet.id,
				row + ':' + restoredSheet.columns[2],
			),
		),
	).toEqual(['apple', 'pear', 'empty', 'apple'])
})

test('XLSX export translates Sheets SORT keys and preserves Excel sort arguments', async () => {
	const { read } = await import('xlsx')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { workbookToXlsx, workbookFromXlsx } =
		await import('./workbook-xlsx.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			[
				'pear',
				'5',
				'=SORT(A1:A4,B1:B4,FALSE)',
				'=SORT(A1:B4,2,FALSE,1,TRUE)',
				'',
				'=SORT(A1:A4,1,-1)',
			],
			['apple', '8'],
			['plum', '8'],
			['cherry', '2'],
		],
		'Sheet',
	)
	const bytes = await workbookToXlsx({ version: 1, sheets: [sheet] })
	const exported = read(bytes, { type: 'array', xlfn: true }).Sheets.Sheet!
	expect(exported.C1.f).toContain('_xlfn.SORTBY(')
	expect(exported.D1.f).toContain('_xlfn.SORTBY(')
	expect(exported.F1.f).toBe('_xlfn._xlws.SORT(A1:A4,1,-1)')
	const restored = await workbookFromXlsx(bytes)
	const source = restored.sheets[0]!
	const result = await calculateWorkbook(restored)
	const column = (index: number) =>
		source.rows.map((row) =>
			result.result(source.id, row + ':' + source.columns[index]),
		)
	expect(column(2)).toEqual(['apple', 'plum', 'pear', 'cherry'])
	expect(column(3)).toEqual(['apple', 'plum', 'pear', 'cherry'])
	expect(column(4)).toEqual([8, 8, 5, 2])
	expect(column(5)).toEqual(['plum', 'pear', 'cherry', 'apple'])
})

test('XLSX date formulas retain inferred date formats and normalize a 1904 date workbook', async () => {
	const { read, utils, write } = await import('xlsx')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const external = utils.book_new()
	external.Workbook = { WBProps: { date1904: true } }
	utils.book_append_sheet(
		external,
		{
			'!ref': 'A1:E1',
			A1: { t: 'n', v: 0, z: 'yyyy-mm-dd' },
			B1: { t: 'n', f: 'YEAR(A1)' },
			C1: { t: 'n', f: 'DATE(1970,1,1)' },
			D1: { t: 'n', f: 'HSTACK(DATE(1970,1,2),DATE(1970,1,3))' },
		},
		'Sheet',
	)
	const workbook = await workbookFromXlsx(
		write(external, { type: 'array', bookType: 'xlsx' }),
	)
	const sheet = workbook.sheets[0]!
	const calculated = await calculateWorkbook(workbook)
	const key = (column: number) => sheet.rows[0] + ':' + sheet.columns[column]
	expect(calculated.result(sheet.id, key(1))).toBe(1904)
	expect(calculated.format(sheet.id, key(2))).toBe('date')
	const exported = read(await workbookToXlsx(workbook), {
		type: 'array',
		cellNF: true,
	}).Sheets.Sheet!
	expect(exported.A1).toMatchObject({ v: 1462, z: 'yyyy-mm-dd' })
	expect(exported.C1).toMatchObject({
		f: 'DATE(1970,1,1)',
		v: 25569,
		z: 'yyyy-mm-dd',
	})
	expect(exported.E1).toMatchObject({ v: 25571, F: 'D1:E1', z: 'yyyy-mm-dd' })
})

test('XLSX imports fixed error cells without turning their codes into numbers', async () => {
	const { read, utils, write } = await import('xlsx')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const external = utils.book_new()
	utils.book_append_sheet(
		external,
		{
			'!ref': 'A1:C2',
			A1: { t: 'e', v: 0x07 },
			A2: { t: 's', v: '#DIV/0!' },
			B1: { t: 'n', f: 'IFERROR(A1,9)' },
			B2: { t: 's', f: 'IFERROR(A2,9)' },
			C1: { t: 'e', v: 0 },
		},
		'Sheet',
	)
	const workbook = await workbookFromXlsx(
		write(external, { type: 'array', bookType: 'xlsx' }),
	)
	const sheet = workbook.sheets[0]!
	const display = await calculateWorkbook(workbook)
	const value = (row: number, column: number) =>
		display(sheet.id, sheet.rows[row] + ':' + sheet.columns[column])
	expect(value(0, 0)).toBe('#DIV/0!')
	expect(value(0, 1)).toBe('9')
	expect(value(1, 1)).toBe('#DIV/0!')
	expect(value(0, 2)).toBe('#NULL!')
	const exported = read(await workbookToXlsx(workbook), { type: 'array' })
		.Sheets.Sheet!
	expect(exported.A1).toMatchObject({ t: 'e', v: 0x07 })
	expect(exported.A2).toMatchObject({ t: 's', v: '#DIV/0!' })
})

test('XLSX caches formula errors as errors and keeps matching literal strings as text', async () => {
	const { read } = await import('xlsx')
	const { workbookToXlsx } = await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const sheet = workbookSheetFromRows(
		[
			[
				'=1/0',
				'="#DIV/0!"',
				'=IFERROR(A1,9)',
				'=HSTACK({1;2},{3})',
				'',
				'=VSTACK("safe","#N/A")',
			],
			[],
		],
		'Sheet',
	)
	const exported = read(await workbookToXlsx({ version: 1, sheets: [sheet] }), {
		type: 'array',
	}).Sheets.Sheet!
	expect(exported.A1).toMatchObject({ t: 'e', f: '1/0', v: 0x07 })
	expect(exported.B1).toMatchObject({ t: 's', v: '#DIV/0!' })
	expect(exported.C1).toMatchObject({ t: 'n', v: 9 })
	expect(exported.E2).toMatchObject({ t: 'e', F: 'D1:E2', v: 0x2a })
	expect(exported.F2).toMatchObject({ t: 's', F: 'F1:F2', v: '#N/A' })
})

test('XLSX translates named arithmetic and comparison functions with their grouping intact', async () => {
	const { read } = await import('xlsx')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			['3', '=MULTIPLY(ADD(A1,2),DIVIDE(8,4))', '=GT(POW(A1,2),8)'],
			['4', '=UMINUS(A2)^2+UNARY_PERCENT(50)', '="ADD(1,2)"'],
		],
		'Sheet',
	)
	const bytes = await workbookToXlsx({ version: 1, sheets: [sheet] })
	const exported = read(bytes, { type: 'array' }).Sheets.Sheet!
	expect(exported.B1).toMatchObject({ f: '((((A1)+(2)))*(((8)/(4))))', v: 10 })
	expect(exported.C1).toMatchObject({ t: 'b', v: true })
	expect(exported.B2.v).toBe(16.5)
	expect(exported.C2.f).toBe('"ADD(1,2)"')
	const imported = await workbookFromXlsx(bytes)
	const restored = imported.sheets[0]!
	const result = await calculateWorkbook(imported)
	expect(
		result.result(restored.id, restored.rows[0] + ':' + restored.columns[1]),
	).toBe(10)
	expect(
		result.result(restored.id, restored.rows[0] + ':' + restored.columns[2]),
	).toBe(true)
	expect(
		result.result(restored.id, restored.rows[1] + ':' + restored.columns[1]),
	).toBe(16.5)
})

test('XLSX preserves ISO.CEILING formulas and their calculated values', async () => {
	const { read } = await import('xlsx')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const sheet = workbookSheetFromRows(
		[['=ISO.CEILING(2.4)', '=ISO.CEILING(-2.4,-2)', '=ISO.CEILING(5,0)']],
		'Sheet',
	)
	const bytes = await workbookToXlsx({ version: 1, sheets: [sheet] })
	const exported = read(bytes, { type: 'array', xlfn: true }).Sheets.Sheet!
	expect(exported.A1).toMatchObject({ f: 'ISO.CEILING(2.4)', v: 3 })
	expect(exported.B1).toMatchObject({ f: 'ISO.CEILING(-2.4,-2)', v: -2 })
	expect(exported.C1).toMatchObject({ f: 'ISO.CEILING(5,0)', v: 0 })
	const [restored] = (await workbookFromXlsx(bytes)).sheets
	expect(
		restored?.cells[restored.rows[0] + ':' + restored.columns[1]]?.input,
	).toBe('=ISO.CEILING(-2.4,-2)')
})

test('XLSX adds future function prefixes to array and scalar Excel formulas', async () => {
	const { read } = await import('xlsx')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const sheet = workbookSheetFromRows(
		[
			['=VSTACK({1,2},{3,4})', '', '=SUM(HSTACK(2,3))', '=XMATCH(2,{1,2,3})'],
			['', '', '=SUM(WRAPROWS({1,2,3,4},2))', '="HSTACK(2,3)"'],
			['=IFNA(NA(),CEILING.PRECISE(-2.4))', '=TEXTJOIN("-",TRUE,"a","b")'],
		],
		'Sheet',
	)
	const bytes = await workbookToXlsx({ version: 1, sheets: [sheet] })
	const exported = read(bytes, { type: 'array', xlfn: true }).Sheets.Sheet!
	expect(exported.A1).toMatchObject({
		f: '_xlfn.VSTACK({1,2},{3,4})',
		F: 'A1:B2',
	})
	expect(exported.C1).toMatchObject({ f: 'SUM(_xlfn.HSTACK(2,3))', v: 5 })
	expect(exported.C2).toMatchObject({
		f: 'SUM(_xlfn.WRAPROWS({1,2,3,4},2))',
		v: 10,
	})
	expect(exported.D1).toMatchObject({ f: '_xlfn.XMATCH(2,{1,2,3})', v: 2 })
	expect(exported.D2.f).toBe('"HSTACK(2,3)"')
	expect(exported.A3).toMatchObject({
		f: '_xlfn.IFNA(NA(),_xlfn.CEILING.PRECISE(-2.4))',
		v: -2,
	})
	expect(exported.B3).toMatchObject({
		f: '_xlfn.TEXTJOIN("-",TRUE,"a","b")',
		v: 'a-b',
	})
	const restored = (await workbookFromXlsx(bytes)).sheets[0]!
	expect(
		restored.cells[restored.rows[0] + ':' + restored.columns[2]]?.input,
	).toBe('=SUM(HSTACK(2,3))')
	expect(
		restored.cells[restored.rows[2] + ':' + restored.columns[0]]?.input,
	).toBe('=IFNA(NA(),CEILING.PRECISE(-2.4))')
})

test('XLSX exports ARRAYFORMULA expressions as Excel arrays and preserves grouping', async () => {
	const { read } = await import('xlsx')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			['3', '=ARRAYFORMULA(A1:A2+1)*2', '=ARRAYFORMULA("ARRAYFORMULA(1)")'],
			['5'],
		],
		'Sheet',
	)
	const bytes = await workbookToXlsx({ version: 1, sheets: [sheet] })
	const exported = read(bytes, { type: 'array', xlfn: true }).Sheets.Sheet!
	expect(exported.B1).toMatchObject({
		f: '(A1:A2+1)*2',
		F: 'B1:B2',
		D: true,
		v: 8,
	})
	expect(exported.B2).toMatchObject({ F: 'B1:B2', v: 12 })
	expect(exported.C1).toMatchObject({
		f: '("ARRAYFORMULA(1)")',
		v: 'ARRAYFORMULA(1)',
	})
	const imported = await workbookFromXlsx(bytes)
	const restored = imported.sheets[0]!
	const value = await calculateWorkbook(imported)
	expect(
		value.result(restored.id, restored.rows[1] + ':' + restored.columns[1]),
	).toBe(12)
})

test('XLSX round trips dynamic arrays without turning cached results into inputs', async () => {
	const { read } = await import('xlsx')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	sheet.cells[sheet.rows[0] + ':' + sheet.columns[0]] = {
		input: '=SEQUENCE(2,3)',
	}
	const bytes = await workbookToXlsx(workbook)
	const exported = read(bytes, { xlfn: true }).Sheets[sheet.name]!
	expect(exported.A1).toMatchObject({
		f: '_xlfn.SEQUENCE(2,3)',
		F: 'A1:C2',
		D: true,
		v: 1,
	})
	expect(exported.C2).toMatchObject({ F: 'A1:C2', v: 6 })
	const imported = await workbookFromXlsx(bytes)
	const restored = imported.sheets[0]!
	expect(Object.values(restored.cells)).toEqual([{ input: '=SEQUENCE(2,3)' }])
	const calculated = await calculateWorkbook(imported)
	expect(
		calculated.result(
			restored.id,
			restored.rows[1] + ':' + restored.columns[2],
		),
	).toBe(6)
})

test('XLSX import normalizes Excel lambda parameter names without changing quoted text', async () => {
	const { default: XLSX } = await import('xlsx')
	const { workbookFromXlsx } = await import('./workbook-xlsx.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const book = XLSX.utils.book_new()
	const source = XLSX.utils.aoa_to_sheet([[0, '']])
	source.A1 = { t: 'n', v: 0, f: '_xlfn.LAMBDA(_xlpm.temp,_xlpm.temp*2)(21)' }
	source.B1 = {
		t: 's',
		v: '',
		f: '_xlfn.LAMBDA(_xlpm.value,"_xlpm.keep "&_xlpm.value)("me")',
	}
	XLSX.utils.book_append_sheet(book, source, 'Lambda')
	const workbook = await workbookFromXlsx(
		XLSX.write(book, { type: 'array', bookType: 'xlsx' }),
	)
	const sheet = workbook.sheets[0]!
	const key = (column: number) => sheet.rows[0] + ':' + sheet.columns[column]
	expect(sheet.cells[key(0)]?.input).toBe('=LAMBDA(temp,temp*2)(21)')
	expect(sheet.cells[key(1)]?.input).toBe(
		'=LAMBDA(value,"_xlpm.keep "&value)("me")',
	)
	const computed = await calculateWorkbook(workbook)
	expect(computed.result(sheet.id, key(0))).toBe(42)
	expect(computed.result(sheet.id, key(1))).toBe('_xlpm.keep me')
})

test('XLSX export prefixes scoped lambda parameters and preserves formula round trips', async () => {
	const { read } = await import('xlsx')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const formulas = [
		'=LAMBDA(temp,temp*2)(21)',
		'=LAMBDA(value,LAMBDA(value,value+1)(value)+value)(2)',
		'=LAMBDA(value,LET(value,value+1,value+2))(3)',
		'=LAMBDA(word,"word "&WORD)("here")',
		'=MAP({1,2},LAMBDA(value,value+1))',
	]
	const sheet = workbookSheetFromRows(
		formulas.map((formula) => [formula, '']),
		'Lambda',
	)
	const bytes = await workbookToXlsx({ version: 1, sheets: [sheet] })
	const exported = read(bytes, { type: 'array', xlfn: true }).Sheets.Lambda!
	expect(exported.A1).toMatchObject({
		f: '_xlfn.LAMBDA(_xlpm.temp,_xlpm.temp*2)(21)',
		v: 42,
	})
	expect(exported.A2.f).toBe(
		'_xlfn.LAMBDA(_xlpm.value,_xlfn.LAMBDA(_xlpm.value,_xlpm.value+1)(_xlpm.value)+_xlpm.value)(2)',
	)
	expect(exported.A3.f).toBe(
		'_xlfn.LAMBDA(_xlpm.value,_xlfn.LET(value,_xlpm.value+1,value+2))(3)',
	)
	expect(exported.A4.f).toBe(
		'_xlfn.LAMBDA(_xlpm.word,"word "&_xlpm.WORD)("here")',
	)
	expect(exported.A5).toMatchObject({
		f: '_xlfn.MAP({1,2},_xlfn.LAMBDA(_xlpm.value,_xlpm.value+1))',
		F: 'A5:B5',
		v: 2,
	})
	const [restored] = (await workbookFromXlsx(bytes)).sheets
	expect(
		restored!.rows.map(
			(row) => restored!.cells[row + ':' + restored!.columns[0]]?.input,
		),
	).toEqual(formulas)
})

test('XLSX round trips spill references without changing the referenced array', async () => {
	const { read } = await import('xlsx')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const source = workbookSheetFromRows(
		[['=SEQUENCE(3)'], [], []],
		'Annual data',
	)
	const report = workbookSheetFromRows(
		[
			[
				"=SUM('Annual data'!$A$1#)",
				"=SUM(ANCHORARRAY('Annual data'!$A$1))",
				'="A1#"',
				'=B1#',
			],
		],
		'Report',
	)
	const workbook = { version: 1 as const, sheets: [source, report] }
	const calculated = await calculateWorkbook(workbook)
	expect(
		calculated.result(report.id, report.rows[0] + ':' + report.columns[1]),
	).toBe(6)
	expect(
		calculated.result(report.id, report.rows[0] + ':' + report.columns[0]),
	).toBe(6)
	const bytes = await workbookToXlsx(workbook)
	const exported = read(bytes, { type: 'array', xlfn: true }).Sheets.Report!
	expect(exported.A1.f).toBe("SUM(_xlfn.ANCHORARRAY('Annual data'!$A$1))")
	expect(exported.B1.f).toBe(exported.A1.f)
	expect(exported.A1.v).toBe(6)
	expect(exported.B1.v).toBe(6)
	expect(exported.D1).toMatchObject({ t: 'e', w: '#REF!' })
	expect(exported.C1.f).toBe('"A1#"')
	const imported = await workbookFromXlsx(bytes)
	const importedReport = imported.sheets[1]!
	const key = importedReport.rows[0] + ':' + importedReport.columns[0]
	expect(importedReport.cells[key]?.input).toBe("=SUM('Annual data'!$A$1#)")
	expect(
		(await calculateWorkbook(imported)).result(importedReport.id, key),
	).toBe(6)
	const importedSource = imported.sheets[0]!
	importedSource.cells[
		importedSource.rows[0] + ':' + importedSource.columns[0]
	]!.input = '=SEQUENCE(2)'
	expect(
		(await calculateWorkbook(imported)).result(importedReport.id, key),
	).toBe(3)
})

test('XLSX weighted averages remain formulas that recalculate after import', async () => {
	const { read } = await import('xlsx')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			['10', '2', '=AVERAGE.WEIGHTED(A1:A2,B1:B2,40,1)'],
			['20', '1', '=AVERAGE.WEIGHTED(A1:A2,B1:B2,40,-1)'],
		],
		'Sheet',
	)
	const bytes = await workbookToXlsx({ version: 1, sheets: [sheet] })
	const exported = read(bytes, { type: 'array', xlfn: true }).Sheets.Sheet!
	expect(exported.C1.f).toContain('SUMPRODUCT(')
	expect(exported.C1.f).not.toContain('AVERAGE.WEIGHTED')
	expect(exported.C1.v).toBe(20)
	const imported = await workbookFromXlsx(bytes)
	const restored = imported.sheets[0]!
	const key = (row: number, col: number) =>
		restored.rows[row] + ':' + restored.columns[col]
	restored.cells[key(0, 0)]!.input = '30'
	const calculated = await calculateWorkbook(imported)
	expect(calculated.result(restored.id, key(0, 2))).toBe(30)
	expect(calculated.result(restored.id, key(1, 2))).toBe('#VALUE!')
})

test('XLSX JOIN keeps empty fields and recalculates after an edit', async () => {
	const { read } = await import('xlsx')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			['red', '/', '=JOIN(B1,A1:A3,"last")'],
			['', '', '=JOIN(,A1,A3)'],
			['blue', '', '=JOIN(",",A1:B2)'],
		],
		'Sheet',
	)
	const bytes = await workbookToXlsx({ version: 1, sheets: [sheet] })
	const exported = read(bytes, { type: 'array', xlfn: true }).Sheets.Sheet!
	expect(exported.C1.f).toContain('_xlfn.TEXTJOIN(')
	expect(exported.C1.v).toBe('red//blue/last')
	const imported = await workbookFromXlsx(bytes)
	const restored = imported.sheets[0]!
	const key = (row: number, col: number) =>
		restored.rows[row] + ':' + restored.columns[col]
	restored.cells[key(0, 0)]!.input = 'green'
	const calculated = await calculateWorkbook(imported)
	expect(calculated.result(restored.id, key(0, 2))).toBe('green//blue/last')
	expect(calculated.result(restored.id, key(1, 2))).toBe('greenblue')
	expect(calculated.result(restored.id, key(2, 2))).toBe('#VALUE!')
})

test('XLSX format conversions keep date, currency, and percent styles on live formulas', async () => {
	const { read } = await import('xlsx')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const { workbookFormatCodes } = await import('./workbook-display.ts')
	const sheet = workbookSheetFromRows(
		[
			[
				'0.25',
				'=TO_DOLLARS(A1)',
				'=TO_PERCENT(A1)',
				'=TO_PERCENT(A1:A2)',
				'=TO_DATE(46000+A1)',
				'=TO_PURE_NUMBER(E1)',
			],
			[
				'0.5',
				'=TO_DOLLARS("text")',
				'=TO_DATE("text")',
				'=TO_DATE(A1:A2)',
				'=TO_PURE_NUMBER(A1:A2)',
				'=TO_PURE_NUMBER("001")',
			],
		],
		'Sheet',
	)
	const bytes = await workbookToXlsx({ version: 1, sheets: [sheet] })
	const exported = read(bytes, { type: 'array', cellNF: true }).Sheets.Sheet!
	expect(exported.B1).toMatchObject({
		v: 0.25,
		z: workbookFormatCodes.currency,
	})
	expect(exported.C1).toMatchObject({ v: 0.25, z: workbookFormatCodes.percent })
	expect(exported.E1).toMatchObject({
		v: 46000.25,
		z: workbookFormatCodes.date,
	})
	expect(exported.E1.f).not.toContain('TO_DATE')
	expect(exported.F1).toMatchObject({ v: 46000.25, z: 'General' })
	expect(exported.F1.f).not.toContain('TO_PURE_NUMBER')
	expect(exported.B1.f).not.toContain('TO_DOLLARS')
	expect(exported.C1.f).not.toContain('TO_PERCENT')
	const imported = await workbookFromXlsx(bytes)
	const restored = imported.sheets[0]!
	const key = (row: number, col: number) =>
		restored.rows[row] + ':' + restored.columns[col]
	restored.cells[key(0, 0)]!.input = '0.75'
	const calculated = await calculateWorkbook(imported)
	expect(calculated.result(restored.id, key(0, 1))).toBe(0.75)
	expect(calculated.result(restored.id, key(0, 2))).toBe(0.75)
	expect(calculated.result(restored.id, key(0, 3))).toBe('#VALUE!')
	expect(calculated.result(restored.id, key(1, 1))).toBe('text')
	expect(calculated.result(restored.id, key(0, 4))).toBe(46000.75)
	expect(calculated.result(restored.id, key(1, 2))).toBe('text')
	expect(calculated.result(restored.id, key(1, 3))).toBe('#VALUE!')
	expect(calculated.result(restored.id, key(0, 5))).toBe(46000.75)
	expect(calculated.format(restored.id, key(0, 5))).toBeUndefined()
	expect(calculated.result(restored.id, key(1, 4))).toBe('#VALUE!')
	expect(calculated.result(restored.id, key(1, 5))).toBe('001')
})

test('XLSX ARRAY_CONSTRAIN keeps live spill bounds and empty cells', async () => {
	const { read } = await import('xlsx')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			[
				'1',
				'',
				'=ARRAY_CONSTRAIN(A1:B2,4,2)',
				'',
				'=ARRAY_CONSTRAIN(A1:B2,-1,1)',
			],
			['3', '4', '', '', '=ARRAY_CONSTRAIN(A1:B2,0,1)'],
		],
		'Sheet',
	)
	const bytes = await workbookToXlsx({ version: 1, sheets: [sheet] })
	const exported = read(bytes, { type: 'array', xlfn: true }).Sheets.Sheet!
	expect(exported.C1.f).toContain('_xlfn.TAKE(')
	expect(exported.C1.F).toBe('C1:D2')
	const imported = await workbookFromXlsx(bytes)
	const restored = imported.sheets[0]!
	const key = (row: number, col: number) =>
		restored.rows[row] + ':' + restored.columns[col]
	restored.cells[key(1, 0)]!.input = '7'
	const calculated = await calculateWorkbook(imported)
	expect(calculated.result(restored.id, key(1, 2))).toBe(7)
	expect(calculated.result(restored.id, key(0, 3)) ?? '').toBe('')
	expect(calculated.result(restored.id, key(0, 4))).toBe('#NUM!')
	expect(calculated.result(restored.id, key(1, 4))).toBe('#REF!')
})

test('XLSX FLATTEN keeps row order and blank positions after a source change', async () => {
	const { read } = await import('xlsx')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[['1', '', '=FLATTEN("start",A1:B2,"end")'], ['3', '4'], [], [], [], []],
		'Sheet',
	)
	const bytes = await workbookToXlsx({ version: 1, sheets: [sheet] })
	const exported = read(bytes, { type: 'array', xlfn: true }).Sheets.Sheet!
	expect(exported.C1.f).toContain('_xlfn.VSTACK(')
	expect(exported.C1.f).toContain('_xlfn.TOCOL(')
	expect(exported.C1.F).toBe('C1:C6')
	const imported = await workbookFromXlsx(bytes)
	const restored = imported.sheets[0]!
	restored.cells[restored.rows[1] + ':' + restored.columns[0]]!.input = '17'
	const calculated = await calculateWorkbook(imported)
	expect(
		restored.rows
			.slice(0, 6)
			.map((row) => calculated(restored.id, row + ':' + restored.columns[2])),
	).toEqual(['start', '1', '', '17', '4', 'end'])
})

test('XLSX ISBETWEEN keeps independent bounds and recalculates after an edit', async () => {
	const { read } = await import('xlsx')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			['2', '=ISBETWEEN(A1,1,2)', '=ISBETWEEN(A1,1,2,TRUE,FALSE)'],
			['', '=ISBETWEEN(A1,2,1)', '=ISBETWEEN(A1,1,2,"yes")'],
		],
		'Sheet',
	)
	const bytes = await workbookToXlsx({ version: 1, sheets: [sheet] })
	const output = read(bytes, { type: 'array', xlfn: true }).Sheets.Sheet!
	expect(output.B1.f).toContain('_xlfn.LET(')
	expect(output.B1.f).not.toContain('ISBETWEEN')
	expect(output.B1.v).toBe(true)
	expect(output.C1.v).toBe(false)
	const imported = await workbookFromXlsx(bytes)
	const restored = imported.sheets[0]!
	const key = (row: number, column: number) =>
		restored.rows[row] + ':' + restored.columns[column]
	restored.cells[key(0, 0)]!.input = '1'
	const results = await calculateWorkbook(imported)
	expect(results.result(restored.id, key(0, 2))).toBe(true)
	expect(results.result(restored.id, key(1, 1))).toBe('#NUM!')
	expect(results.result(restored.id, key(1, 2))).toBe('#VALUE!')
})

test('XLSX exports compatible regex match and replace formulas as live Excel functions', async () => {
	const { read } = await import('xlsx')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			[
				'order AB-12',
				'=REGEXMATCH(A1,"[A-Z]+-[0-9]+$")',
				'=REGEXREPLACE(A1,"([A-Z]+)-([0-9]+)","$2:$1")',
			],
		],
		'Sheet',
	)
	const bytes = await workbookToXlsx({ version: 1, sheets: [sheet] })
	const output = read(bytes, { type: 'array', xlfn: true }).Sheets.Sheet!
	expect(output.B1).toMatchObject({
		f: '_xlfn.REGEXTEST(A1,"[A-Z]+-[0-9]+$")',
		v: true,
	})
	expect(output.C1).toMatchObject({
		f: '_xlfn.REGEXREPLACE(A1,"([A-Z]+)-([0-9]+)","$2:$1")',
		v: 'order 12:AB',
	})
	const imported = await workbookFromXlsx(bytes)
	const restored = imported.sheets[0]!
	const key = (column: number) =>
		restored.rows[0] + ':' + restored.columns[column]
	restored.cells[key(0)]!.input = 'cancelled'
	const calculated = await calculateWorkbook(imported)
	expect(calculated.result(restored.id, key(1))).toBe(false)
	expect(calculated.result(restored.id, key(2))).toBe('cancelled')
})

test('XLSX EPOCHTODATE retains a live date calculation for all timestamp units', async () => {
	const { read } = await import('xlsx')
	const { workbookFromXlsx, workbookToXlsx } =
		await import('./workbook-xlsx.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const { workbookFormatCodes } = await import('./workbook-display.ts')
	const sheet = workbookSheetFromRows(
		[
			[
				'86400',
				'=EPOCHTODATE(A1)',
				'=EPOCHTODATE(A1*1000,2)',
				'=EPOCHTODATE(A1*1000000,3)',
			],
			['-1', '=EPOCHTODATE(A2)', '=EPOCHTODATE(A1,4)'],
		],
		'Sheet',
	)
	const bytes = await workbookToXlsx({ version: 1, sheets: [sheet] })
	const output = read(bytes, { type: 'array', cellNF: true }).Sheets.Sheet!
	expect(output.B1).toMatchObject({ v: 25570, z: workbookFormatCodes.datetime })
	expect(output.B1.f).toContain('DATE(1970,1,1)')
	expect(output.B1.f).not.toContain('EPOCHTODATE')
	const imported = await workbookFromXlsx(bytes)
	const restored = imported.sheets[0]!
	const key = (row: number, column: number) =>
		restored.rows[row] + ':' + restored.columns[column]
	restored.cells[key(0, 0)]!.input = '172800'
	const results = await calculateWorkbook(imported)
	expect(
		[1, 2, 3].map((column) => results.result(restored.id, key(0, column))),
	).toEqual([25571, 25571, 25571])
	expect(
		[1, 2].map((column) => results.result(restored.id, key(1, column))),
	).toEqual(['#NUM!', '#NUM!'])
})
