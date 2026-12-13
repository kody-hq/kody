import { expect, test } from 'vitest'
import {
	createWorkspaceWorkbook,
	workbookCellNumber,
} from './workspace-workbook.ts'

test('array results fill neighboring cells and can be referenced by other formulas', async () => {
	const { workbookSheetToDelimitedText } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const key = (row: number, column: number) =>
		sheet.rows[row] + ':' + sheet.columns[column]
	sheet.cells[key(0, 0)] = { input: '=SEQUENCE(2,2)' }
	sheet.cells[key(0, 2)] = { input: '=B2*10' }
	sheet.cells[key(0, 3)] = { input: '=TRANSPOSE(A1:B2)' }
	const calculated = await calculateWorkbook(workbook)
	expect(calculated.result(sheet.id, key(0, 0))).toBe(1)
	expect(calculated.result(sheet.id, key(0, 1))).toBe(2)
	expect(calculated.result(sheet.id, key(1, 0))).toBe(3)
	expect(calculated.result(sheet.id, key(1, 1))).toBe(4)
	expect(calculated.result(sheet.id, key(0, 2))).toBe(40)
	expect(calculated.result(sheet.id, key(0, 4))).toBe(3)
	expect(calculated.result(sheet.id, key(1, 3))).toBe(2)
	expect(calculated.result(sheet.id, key(1, 4))).toBe(4)
	expect(
		workbookSheetToDelimitedText(sheet, (key) => calculated(sheet.id, key)),
	).toContain('"1","2","40","1","3"')
	sheet.cells[key(1, 1)] = { input: 'occupied' }
	const blocked = await calculateWorkbook(workbook)
	expect(blocked(sheet.id, key(0, 0))).toMatch(/^#(SPILL|REF)!/)
	expect(blocked.spillRange(sheet.id, key(0, 0))).toBeUndefined()
	expect(blocked.issue(sheet.id, key(0, 0))).toBe(
		'Clear B2 to make room for this result.',
	)
	expect(blocked(sheet.id, key(0, 1))).toBe('')
	expect(blocked(sheet.id, key(1, 1))).toBe('occupied')
})

test('SPLIT spills fragments and supports both optional arguments', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			['=SPLIT("red-:blue:green","-:")', '', ''],
			['=SPLIT("red::blue::::green","::",FALSE,FALSE)', '', '', ''],
			['=SPLIT("1,2",",")', '', '=SUM(A3:B3)'],
			['hello/world', '=SPLIT(A4,"/")', '', '=SPLIT("bad","")'],
		],
		'Sheet',
	)
	const result = await calculateWorkbook({ version: 1, sheets: [sheet] })
	const value = (row: number, column: number) =>
		result(sheet.id, sheet.rows[row] + ':' + sheet.columns[column])
	expect([value(0, 0), value(0, 1), value(0, 2)]).toEqual([
		'red',
		'blue',
		'green',
	])
	expect([value(1, 0), value(1, 1), value(1, 2), value(1, 3)]).toEqual([
		'red',
		'blue',
		'',
		'green',
	])
	expect(value(2, 2)).toBe('3')
	expect([value(3, 1), value(3, 2), value(3, 3)]).toEqual([
		'hello',
		'world',
		'#VALUE!',
	])
})

test('COUNTUNIQUE counts distinct typed values across ranges and arguments', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			['1', 'apple', '=COUNTUNIQUE(A1:B3,1,"apple",TRUE)'],
			['1', 'pear', '=COUNTUNIQUE(A1:A3)'],
			['', 'apple', '=COUNTUNIQUE(1,1/0)'],
		],
		'Sheet',
	)
	const result = await calculateWorkbook({ version: 1, sheets: [sheet] })
	const value = (row: number) =>
		result(sheet.id, sheet.rows[row] + ':' + sheet.columns[2])
	expect([value(0), value(1), value(2)]).toEqual(['4', '1', '#DIV/0!'])
})

test('JOIN combines rows, columns, and scalars while keeping empty fields', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			['red', '/', '=JOIN(B1,A1:A3,{1,2},TRUE)'],
			['', '', '=JOIN(,A1,A3)'],
			['blue', '', '=JOIN(",",A1:B2)'],
			['', '', '=JOIN(",",1/0)'],
		],
		'Sheet',
	)
	const result = await calculateWorkbook({ version: 1, sheets: [sheet] })
	expect(
		sheet.rows.map((row) => result(sheet.id, row + ':' + sheet.columns[2])),
	).toEqual(['red//blue/1/2/TRUE', 'redblue', '#VALUE!', '#DIV/0!'])
})

test('Sheets named operators use the same values and errors as their operator forms', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			['8', '2', '=ADD(A1,B1)', '=A1+B1'],
			['=DIVIDE(A1,B1)', '=DIVIDE(1,0)', '=POW(2,3)', '=ADD(A1:B1,1)'],
			[
				'=EQ(2,2)',
				'=NE(2,3)',
				'=GT(3,2)',
				'=GTE(2,2)',
				'=LT(2,3)',
				'=LTE(2,2)',
			],
			['=REGEXEXTRACT("order AB-123 then CD-456","([A-Z]+)-([0-9]+)")', ''],
			[
				'=UPLUS(A1)',
				'=UMINUS(A1)',
				'=UNARY_PERCENT(A1)',
				'=UPLUS(1/0)',
				'=UMINUS(A1:B1)',
			],
			[
				'=BIN2DEC("1111111111")',
				'=DEC2HEX(255,4)',
				'=BASE(31,16,4)',
				'=DECIMAL("1F",16)',
			],
			[
				'=MINUS(A1,B1)',
				'=MULTIPLY(A1,B1)',
				'=CONCAT(A1,B1)',
				'=MINUS(NA(),1)',
				'=MULTIPLY(1,1/0)',
			],
		],
		'Sheet',
	)
	const values = await calculateWorkbook({ version: 1, sheets: [sheet] })
	const row = (index: number, length: number) =>
		sheet.columns
			.slice(0, length)
			.map((column) =>
				values.result(sheet.id, sheet.rows[index] + ':' + column),
			)
	expect(row(0, 4).slice(2)).toEqual([10, 10])
	expect(row(1, 4)).toEqual([4, '#DIV/0!', 8, '#VALUE!'])
	expect(row(2, 6)).toEqual([true, true, true, true, true, true])
	expect(row(3, 2)).toEqual(['AB', '123'])
	expect(row(4, 5)).toEqual([8, -8, 0.08, '#DIV/0!', '#VALUE!'])
	expect(row(5, 4)).toEqual([-1, '00FF', '001F', 31])
	expect(row(6, 5)).toEqual([6, 16, '82', '#N/A', '#DIV/0!'])
})

test('Sheets regex formulas use RE2 syntax and capture groups', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			['=REGEXMATCH("ORDER 123","(?i)^order [0-9]+$")'],
			['=REGEXMATCH("aaaa","^(a+)+$")'],
			['=REGEXMATCH("bbb","(b)\\1")'],
			['=REGEXEXTRACT("item 123","([a-z]+) ([0-9]+)")', ''],
			['=REGEXEXTRACT("item 123","no-match")'],
			['=REGEXREPLACE("AB-12 CD-34","([A-Z]+)-([0-9]+)","$2:$1")'],
		],
		'Sheet',
	)
	const results = await calculateWorkbook({ version: 1, sheets: [sheet] })
	const value = (row: number, column = 0) =>
		results.result(sheet.id, sheet.rows[row] + ':' + sheet.columns[column])
	expect(sheet.rows.map((_, row) => value(row))).toEqual([
		true,
		true,
		'#VALUE!',
		'item',
		'#N/A',
		'12:AB 34:CD',
	])
	expect(value(3, 1)).toBe('123')
})

test('TO_PURE_NUMBER exposes numeric values and preserves nonnumeric types', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			[{ input: '2026-12-03', format: 'date' }, '=TO_PURE_NUMBER(A1)'],
			[{ input: '3.25', format: 'currency' }, '=TO_PURE_NUMBER(A2)'],
			[
				'',
				'=TO_PURE_NUMBER(TRUE)',
				'=TO_PURE_NUMBER("001")',
				'=TO_PURE_NUMBER(50%)',
			],
		],
		'Sheet',
	)
	const results = await calculateWorkbook({ version: 1, sheets: [sheet] })
	const value = (row: number, column: number) =>
		results.result(sheet.id, sheet.rows[row] + ':' + sheet.columns[column])
	expect(value(0, 1)).toBe(
		workbookCellNumber(sheet.cells[sheet.rows[0] + ':' + sheet.columns[0]]),
	)
	expect(value(1, 1)).toBe(3.25)
	expect(value(2, 1)).toBe(true)
	expect(value(2, 2)).toBe('001')
	expect(value(2, 3)).toBe(0.5)
})

test('ARRAYFORMULA can split a column into rows of unequal width', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			['red|blue|green', '', '=ARRAYFORMULA(SPLIT(A1:A4,"|"))', '', ''],
			['north|south'],
			[],
			['east|west'],
			['', '', '', '', '=SUM(SPLIT("2|3","|"))'],
		],
		'Sheet',
	)
	const result = await calculateWorkbook({ version: 1, sheets: [sheet] })
	expect(
		sheet.rows
			.slice(0, 4)
			.map((row) =>
				sheet.columns
					.slice(2, 5)
					.map((column) => result(sheet.id, row + ':' + column)),
			),
	).toEqual([
		['red', 'blue', 'green'],
		['north', 'south', ''],
		['#VALUE!', '', ''],
		['east', 'west', ''],
	])
	expect(result.result(sheet.id, sheet.rows[4] + ':' + sheet.columns[4])).toBe(
		5,
	)
})

test('ARRAYFORMULA preserves range arithmetic, text transforms, and scalar results', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			[
				'2',
				'3',
				'north',
				'=ARRAYFORMULA(A1:A3*B1:B3)',
				'=ARRAYFORMULA(UPPER(C1:C3))',
			],
			['4', '5', 'west', '', '', '=ARRAYFORMULA(SUM(IF(A1:A3>3,A1:A3,0)))'],
			['6', '7', 'east', '', '', '=ARRAYFORMULA(1/0)'],
		],
		'Sheet',
	)
	const result = await calculateWorkbook({ version: 1, sheets: [sheet] })
	const value = (row: number, column: number) =>
		result.result(sheet.id, sheet.rows[row] + ':' + sheet.columns[column])
	expect([0, 1, 2].map((row) => value(row, 3))).toEqual([6, 20, 42])
	expect([0, 1, 2].map((row) => value(row, 4))).toEqual([
		'NORTH',
		'WEST',
		'EAST',
	])
	expect(value(1, 5)).toBe(10)
	expect(value(2, 5)).toBe('#DIV/0!')
})

test('FLATTEN spills mixed ranges and scalars in row order without dropping blank cells', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[['1', '', '=FLATTEN("start",A1:B2,"end")'], ['3', '4'], [], [], [], []],
		'Sheet',
	)
	const workbook = { version: 1 as const, sheets: [sheet] }
	const results = await calculateWorkbook(workbook)
	expect(
		sheet.rows
			.slice(0, 6)
			.map((row) => results(sheet.id, row + ':' + sheet.columns[2])),
	).toEqual(['start', '1', '', '3', '4', 'end'])
})

test('HSTACK and VSTACK spill unequal ranges and pad missing cells', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			['=HSTACK({1;2},{3})', ''],
			['', ''],
			['=VSTACK({1,2},{3})', ''],
			['', ''],
		],
		'Sheet',
	)
	const results = await calculateWorkbook({ version: 1, sheets: [sheet] })
	expect(
		sheet.rows.map((row) =>
			sheet.columns.map((column) =>
				results.result(sheet.id, row + ':' + column),
			),
		),
	).toEqual([
		[1, 3],
		[2, '#N/A'],
		[1, 2],
		[3, '#N/A'],
	])
})

test('SORTN applies all four tie modes to selected sort columns', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			[
				'Carol',
				'80',
				'=SORTN(A1:A5,3,0,B1:B5,FALSE)',
				'=SORTN(A1:A5,3,1,B1:B5,FALSE)',
				'=SORTN(A1:A5,3,2,B1:B5,FALSE)',
				'=SORTN(A1:A5,3,3,B1:B5,FALSE)',
				'=SORTN(A1:B5,1,0,2,FALSE,1,FALSE)',
				'',
			],
			['Alice', '100'],
			['Eloise', '80'],
			['Devon', '100'],
			['Bob', '75'],
			['=SORTN(A1:B5)', '', '=SORTN(A1:A5,2,0,B1:B4,TRUE)'],
		],
		'Sheet',
	)
	const values = await calculateWorkbook({ version: 1, sheets: [sheet] })
	const value = (row: number, column: number) =>
		values.result(sheet.id, sheet.rows[row] + ':' + sheet.columns[column])
	const column = (index: number, length: number) =>
		Array.from({ length }, (_, row) => value(row, index))
	expect(column(2, 3)).toEqual(['Alice', 'Devon', 'Carol'])
	expect(column(3, 4)).toEqual(['Alice', 'Devon', 'Carol', 'Eloise'])
	expect(column(4, 3)).toEqual(['Alice', 'Carol', 'Bob'])
	expect(column(5, 5)).toEqual(['Alice', 'Devon', 'Carol', 'Eloise', 'Bob'])
	expect([value(0, 6), value(0, 7)]).toEqual(['Devon', 100])
	expect([value(5, 0), value(5, 1), value(5, 2)]).toEqual([
		'Alice',
		100,
		'#VALUE!',
	])
})

test('SUBTOTAL can omit hidden and collapsed rows without double-counting subtotals', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const source = workbookSheetFromRows(
		[['10'], ['20'], ['30'], ['40'], ['=SUBTOTAL(9,A1:A4)']],
		'Data',
	)
	source.hiddenRows = [source.rows[1]!]
	source.lineGroups = [
		{
			id: crypto.randomUUID(),
			axis: 'row',
			first: source.rows[2]!,
			last: source.rows[3]!,
			collapsed: true,
		},
	]
	const output = workbookSheetFromRows(
		[
			[
				'=SUBTOTAL(9,Data!A1:A5)',
				'=SUBTOTAL(109,Data!A1:A5)',
				'=SUM(Data!A1:A4)',
			],
		],
		'Totals',
	)
	const values = await calculateWorkbook({
		version: 1,
		sheets: [source, output],
	})
	expect(
		output.columns.map((column) =>
			values.result(output.id, output.rows[0] + ':' + column),
		),
	).toEqual([100, 10, 100])
	const filtered = await calculateWorkbook(
		{ version: 1, sheets: [source, output] },
		new Map([[source.id, new Set([0, 3])]]),
	)
	expect(
		output.columns.map((column) =>
			filtered.result(output.id, output.rows[0] + ':' + column),
		),
	).toEqual([50, 0, 100])
})

test('TO_TEXT keeps the visible format of a referenced number', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const source = workbookSheetFromRows(
		[
			[{ input: '=2+0.5', format: 'currency' }],
			[{ input: '0.25', format: 'percent' }],
			[{ input: '2026-12-03', format: 'date' }],
			['TRUE'],
			['=TO_DOLLARS(5.5)'],
			[{ input: '=3+0.5', format: 'currency' }],
			['7'],
		],
		'Inputs',
	)
	source.cells[source.rows[5] + ':' + source.columns[0]]!.numberFormatCode =
		'"€"#,##0.00'
	source.cells[source.rows[6] + ':' + source.columns[0]]!.numberFormatCode =
		'"ID "0000'

	const sheet = workbookSheetFromRows(
		[
			['=TO_TEXT(Inputs!A1)', '=ISTEXT(A1)'],
			['=TO_TEXT(Inputs!A2)'],
			['=TO_TEXT(Inputs!A3)'],
			['=TO_TEXT(Inputs!A4)'],
			['=TO_TEXT(24)'],
			['=TO_TEXT(1/0)'],
			['=TO_TEXT(Inputs!A5)'],
			['=TO_TEXT(TO_PERCENT(0.125))'],
			['=TO_TEXT(Inputs!A6)', '=Inputs!A6+1'],
			['=TO_TEXT(Inputs!A7)'],
		],
		'Output',
	)
	const values = await calculateWorkbook({
		version: 1,
		sheets: [source, sheet],
	})
	expect(
		sheet.rows.map((row) =>
			values.result(sheet.id, row + ':' + sheet.columns[0]),
		),
	).toEqual([
		'$2.50',
		'25.00%',
		'Dec 3, 2026',
		true,
		'24',
		'#DIV/0!',
		'$5.50',
		'12.50%',
		'€3.50',
		'ID 0007',
	])
	expect(values.result(sheet.id, sheet.rows[0] + ':' + sheet.columns[1])).toBe(
		true,
	)
	expect(values.result(sheet.id, sheet.rows[8] + ':' + sheet.columns[1])).toBe(
		4.5,
	)
})

test('Sheets number format conversions keep numeric results and their formats', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			[
				'=TO_DATE(46000)',
				'=TO_DOLLARS(12)',
				'=TO_PERCENT(0.25)',
				'=SUM(A1:C1)',
			],
			['=TO_PERCENT("plain")'],
		],
		'Sheet',
	)
	const result = await calculateWorkbook({ version: 1, sheets: [sheet] })
	const key = (row: number, column: number) =>
		sheet.rows[row] + ':' + sheet.columns[column]
	expect(
		sheet.columns.map((_, column) => result.format(sheet.id, key(0, column))),
	).toEqual(['date', 'currency', 'percent', undefined])
	expect(result.result(sheet.id, key(0, 3))).toBe(46012.25)
	expect(result.result(sheet.id, key(1, 0))).toBe('plain')
})

test('COUNTUNIQUEIFS uses native criteria matching across same-sized ranges', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			['apple', 'North', '5', '=COUNTUNIQUEIFS(A1:A5,B1:B5,"n*",C1:C5,">2")'],
			['apple', 'North', '7', '=COUNTUNIQUEIFS(A1:A5,B1:B5,"East")'],
			['pear', 'North', '8', '=COUNTUNIQUEIFS(A1:A5,B1:B4,"*")'],
			['plum', 'South', '9', '=COUNTUNIQUEIFS(A1:A5,C1:C5,">1",C1:C5,"<7")'],
			['cherry', 'North', '1', '=COUNTUNIQUEIFS(A1:A5,B1:B5,B4)'],
		],
		'Sheet',
	)
	const result = await calculateWorkbook({ version: 1, sheets: [sheet] })
	expect(
		sheet.rows.map((row) =>
			result.result(sheet.id, row + ':' + sheet.columns[3]),
		),
	).toEqual([2, 0, '#VALUE!', 1, 1])
})

test('ISBETWEEN includes either boundary by default and accepts independent bounds', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			['1', '=ISBETWEEN(A1,1,2)'],
			['2', '=ISBETWEEN(A2,1,2,TRUE,FALSE)'],
			['1', '=ISBETWEEN(A3,1,2,FALSE)'],
			['1.5', '=ISBETWEEN(A4,1,2,FALSE,FALSE)'],
			['3', '=ISBETWEEN(A5,1,2)'],
			['=NA()', '=ISBETWEEN(A6,1,2)'],
		],
		'Sheet',
	)
	const result = await calculateWorkbook({ version: 1, sheets: [sheet] })
	expect(
		sheet.rows.map((row) =>
			result.result(sheet.id, row + ':' + sheet.columns[1]),
		),
	).toEqual([true, false, false, true, false, '#N/A'])
})

test('ISDATE distinguishes formatted dates from plain serial numbers', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			['25569', '=ISDATE(A1)'],
			['25569', '=ISDATE(A2)'],
			['=25569', '=ISDATE(A3)'],
		],
		'Sheet',
	)
	const key = (row: number, column: number) =>
		sheet.rows[row] + ':' + sheet.columns[column]
	sheet.cells[key(0, 0)]!.format = 'date'
	sheet.cells[key(2, 0)]!.format = 'datetime'
	const result = await calculateWorkbook({ version: 1, sheets: [sheet] })
	expect([0, 1, 2].map((row) => result.result(sheet.id, key(row, 1)))).toEqual([
		true,
		false,
		true,
	])
})

test('EPOCHTODATE uses UTC and converts seconds, milliseconds, and microseconds', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			['1655906710', '=EPOCHTODATE(A1)', '=YEAR(B1)', '=HOUR(B1)'],
			['1655906710000', '=EPOCHTODATE(A2,2)', '=B2=B1'],
			['1655906710000000', '=EPOCHTODATE(A3,3)', '=B3=B1'],
			['-1', '=EPOCHTODATE(A4)'],
		],
		'Sheet',
	)
	const result = await calculateWorkbook({ version: 1, sheets: [sheet] })
	const value = (row: number, column: number) =>
		result.result(sheet.id, sheet.rows[row] + ':' + sheet.columns[column])
	expect(value(0, 2)).toBe(2022)
	expect(value(0, 3)).toBe(14)
	expect(value(1, 2)).toBe(true)
	expect(value(2, 2)).toBe(true)
	expect(value(3, 1)).toBe('#NUM!')
})

test('ISEMAIL and ISURL check the format of referenced cells', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const cases = [
		['person+work@example.xyz', true, false],
		['a..b@example.com', false, false],
		['example.com:8080/review', false, true],
		['https://example.com/a?b=c', false, true],
		['mailto:person@example.com', false, true],
		['ftp://example.com/file', false, true],
		['javascript:alert(1)', false, false],
		['relative/path', false, false],
		['https://example.com/a b', false, false],
		['', false, false],
		['42', false, false],
		['=NA()', '#N/A', '#N/A'],
	] as const
	const sheet = workbookSheetFromRows(
		cases.map(([value], index) => [
			value,
			`=ISEMAIL(A${index + 1})`,
			`=ISURL(A${index + 1})`,
		]),
		'Sheet',
	)
	const result = await calculateWorkbook({ version: 1, sheets: [sheet] })
	expect(
		sheet.rows.map((row) =>
			sheet.columns
				.slice(1, 3)
				.map((column) => result.result(sheet.id, row + ':' + column)),
		),
	).toEqual(cases.map(([, email, url]) => [email, url]))
})

test('HYPERLINK keeps a usable label and exports validated destinations', async () => {
	const { read } = await import('xlsx')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { workbookToXlsx } = await import('./workbook-xlsx.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			['https://example.com/review', '=HYPERLINK(A1,"Review")', '=LEN(B1)'],
			['', '=HYPERLINK("example.com","")'],
			['', '=HYPERLINK("javascript:alert(1)","Unsafe")'],
		],
		'Sheet',
	)
	const workbook = { version: 1 as const, sheets: [sheet] }
	const result = await calculateWorkbook(workbook)
	const key = (row: number, column: number) =>
		sheet.rows[row] + ':' + sheet.columns[column]
	expect(result.result(sheet.id, key(0, 1))).toBe('Review')
	expect(result.result(sheet.id, key(0, 2))).toBe(6)
	expect(result.link(sheet.id, key(0, 1))).toBe('https://example.com/review')
	expect(result.result(sheet.id, key(1, 1))).toBe('')
	expect(result.link(sheet.id, key(1, 1))).toBe('http://example.com')
	expect(result.result(sheet.id, key(2, 1))).toBe('Unsafe')
	expect(result.link(sheet.id, key(2, 1))).toBeUndefined()
	const exported = read(await workbookToXlsx(workbook), { type: 'array' })
		.Sheets.Sheet
	expect(exported?.B1.l?.Target).toBe('https://example.com/review')
	expect(exported?.B3.l).toBeUndefined()
})

test('FILTER combines multiple row or column conditions and keeps Excel fallbacks', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			['apple', '5', '=FILTER(A1:A4,B1:B4>2,A1:A4<>"plum",B1:B4<9)'],
			['pear', '8', ''],
			['plum', '7', '=FILTER(A1:B1,{TRUE,FALSE},{TRUE,TRUE})'],
			['cherry', '1', '=FILTER(A1:A4,B1:B4>10,"empty")'],
			[
				'=FILTER(A1:A4,B1:B4>10)',
				'=FILTER(A1:B4,B1:B4>2,{TRUE,FALSE})',
				'=FILTER(A1,B1>2,FALSE)',
			],
		],
		'Sheet',
	)
	const result = await calculateWorkbook({ version: 1, sheets: [sheet] })
	const value = (row: number, column: number) =>
		result.result(sheet.id, sheet.rows[row] + ':' + sheet.columns[column])
	expect(sheet.rows.map((_, row) => value(row, 2))).toEqual([
		'apple',
		'pear',
		'apple',
		'empty',
		'#N/A',
	])
	expect([value(4, 0), value(4, 1)]).toEqual(['#N/A', '#VALUE!'])
})

test('SORT accepts Sheets sort directions, multiple keys, and external key ranges', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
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
				'=SORT(A1:A4,B1:B3,TRUE)',
			],
			['apple', '8'],
			['plum', '8'],
			['cherry', '2'],
		],
		'Sheet',
	)
	const result = await calculateWorkbook({ version: 1, sheets: [sheet] })
	const column = (index: number) =>
		sheet.rows.map((row) =>
			result.result(sheet.id, row + ':' + sheet.columns[index]),
		)
	expect(column(2)).toEqual(['apple', 'plum', 'pear', 'cherry'])
	expect(column(3)).toEqual(['apple', 'plum', 'pear', 'cherry'])
	expect(column(4)).toEqual([8, 8, 5, 2])
	expect(column(5)).toEqual(['plum', 'pear', 'cherry', 'apple'])
	expect(column(6)[0]).toBe('#VALUE!')
})

test('Sheets lambda helpers calculate inline and spill results for arrays and ranges', async () => {
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const sheet = workbookSheetFromRows(
		[
			['1', '2', '', '=BYROW(A1:B2,LAMBDA(values,SUM(values)))'],
			['3', '4'],
			[],
			['=BYCOL(A1:B2,LAMBDA(values,SUM(values)))'],
			[],
			['=MAP(A1:B2,LAMBDA(value,value*2))'],
			[],
			[],
			['=SCAN(0,A1:B2,LAMBDA(total,value,total+value))'],
			[],
			[],
			[
				'=REDUCE(0,A1:B2,LAMBDA(total,value,total+value))',
				'=LAMBDA(value,value+1)(4)',
			],
			[],
			[
				'=MAKEARRAY(2,2,LAMBDA(row_index,column_index,row_index*10+column_index))',
			],
			['', ''],
		],
		'Lambda',
	)
	const values = await calculateWorkbook({ version: 1, sheets: [sheet] })
	const result = (row: number, column: number) =>
		values.result(sheet.id, sheet.rows[row]! + ':' + sheet.columns[column]!)
	const area = (top: number, left: number, height: number, width: number) =>
		Array.from({ length: height }, (_, row) =>
			Array.from({ length: width }, (_, column) =>
				result(top + row, left + column),
			),
		)
	expect(area(0, 3, 2, 1)).toEqual([[3], [7]])
	expect(area(3, 0, 1, 2)).toEqual([[4, 6]])
	expect(area(5, 0, 2, 2)).toEqual([
		[2, 4],
		[6, 8],
	])
	expect(area(8, 0, 2, 2)).toEqual([
		[1, 3],
		[6, 10],
	])
	expect(area(11, 0, 1, 2)).toEqual([[10, 5]])
	expect(area(13, 0, 2, 2)).toEqual([
		[11, 12],
		[21, 22],
	])
})

test('FORMULATEXT returns original cross-sheet formula text and errors for literal cells', async () => {
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const source = workbookSheetFromRows(
		[['=SEQUENCE(2)', '=SUM(A1#)', '=SUM(ANCHORARRAY(A1))', 'literal']],
		'Annual data',
	)
	source.cells[source.rows[0] + ':' + source.columns[3]] = {
		input: '=SUM(A1#)',
		format: 'text',
	}
	const report = workbookSheetFromRows(
		[
			[
				"=FORMULATEXT('Annual data'!B1:D1)",
				"=FORMULATEXT('Annual data'!C1)",
				"=FORMULATEXT('Annual data'!D1)",
				'=FORMULATEXT("A1")',
				'=FORMULATEXT(F1)',
				'=E1',
				'=FORMULATEXT(G1)',
				'=FORMULATEXT(INDIRECT("F1"))',
				'="FORMULATEXT(F1)"',
			],
		],
		'Report',
	)
	const calculated = await calculateWorkbook({
		version: 1,
		sheets: [source, report],
	})
	const key = (column: number) => report.rows[0] + ':' + report.columns[column]
	expect(calculated.result(report.id, key(0))).toBe('=SUM(A1#)')
	expect(calculated.result(report.id, key(1))).toBe('=SUM(ANCHORARRAY(A1))')
	expect(calculated.error(report.id, key(2))).toBe('#N/A')
	expect(calculated.error(report.id, key(3))).toBe('#N/A')
	expect(calculated.result(report.id, key(4))).toBe('=E1')
	expect(calculated.result(report.id, key(5))).toBe('=E1')
	expect(calculated.result(report.id, key(6))).toBe('=FORMULATEXT(G1)')
	expect(calculated.result(report.id, key(7))).toBe('=E1')
	expect(calculated.result(report.id, key(8))).toBe('FORMULATEXT(F1)')
})

test('arrays can be consumed near the sheet edge but spill only when they fit', async () => {
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const sheet = workbookSheetFromRows(
		[
			['', '', '', ''],
			[
				'=SEQUENCE(2)',
				'=SUM(SEQUENCE(2))',
				'=RANDARRAY(2,1,3,3,TRUE)',
				'=SUM(RANDARRAY(2,1,3,3,TRUE))',
			],
		],
		'Boundary',
	)
	sheet.rows = sheet.rows.slice(0, 2)
	const workbook = { version: 1 as const, sheets: [sheet] }
	const computed = await calculateWorkbook(workbook)
	const key = (column: number) => sheet.rows[1] + ':' + sheet.columns[column]
	for (const column of [0, 2]) {
		expect(computed.error(sheet.id, key(column))).toBe('#SPILL!')
		expect(computed.issue(sheet.id, key(column))).toBe(
			'The result extends past the edge of the sheet.',
		)
		expect(computed.spillRange(sheet.id, key(column))).toBeUndefined()
	}
	expect(computed.result(sheet.id, key(1))).toBe(3)
	expect(computed.result(sheet.id, key(3))).toBe(6)

	const { read } = await import('xlsx')
	const { workbookToXlsx } = await import('./workbook-xlsx.ts')
	const bytes = await workbookToXlsx(workbook)
	const exported = read(bytes, { type: 'array' }).Sheets.Boundary!
	expect(exported.A2).toMatchObject({ v: '#SPILL!' })
	expect(exported.B2).toMatchObject({ t: 'n', v: 3 })
	expect(exported.A2.F).toBeUndefined()
})

test('QUERY filters, groups, labels, and spills results that recalculate with their source', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			[
				'',
				'Team',
				'Sales',
				'',
				"=QUERY(B1:C6,\"select B, sum(C) where C >= 10 group by B order by sum(C) desc label sum(C) 'Total' format sum(C) '#,##0.00'\",1)",
				'',
			],
			['', 'North', '12'],
			['', 'South', '15'],
			['', 'North', '20'],
			[
				'',
				'East',
				'4',
				'',
				'=QUERY(B2:C6,"select C where B starts with \'N\' order by C desc limit 1 offset 1",0)',
			],
			['', 'North', 'pending', '', '=QUERY(B2:C6,"select Z",0)'],
			['', '', '', '', '=QUERY(B2:C6,"select B where C is null",0)'],
			[
				'',
				'',
				'',
				'',
				'=INDEX(QUERY({1,2;3,4},"select Col2 order by Col1 desc",0),1,1)',
			],
		],
		'Sales',
	)
	const key = (row: number, column: number) =>
		sheet.rows[row] + ':' + sheet.columns[column]
	const workbook = { version: 1 as const, sheets: [sheet] }
	const rows = (results: Awaited<ReturnType<typeof calculateWorkbook>>) =>
		[0, 1, 2].map((row) =>
			[4, 5].map((column) => results.result(sheet.id, key(row, column))),
		)
	const result = await calculateWorkbook(workbook)
	expect(rows(result)).toEqual([
		['Team', 'Total'],
		['North', 32],
		['South', 15],
	])
	expect(result.result(sheet.id, key(4, 4))).toBe(12)
	expect(result.numberFormat(sheet.id, key(1, 5))).toBe('#,##0.00')
	expect(result.number(sheet.id, key(1, 5))).toBe(32)
	expect(result.result(sheet.id, key(5, 4))).toBe('#VALUE!')
	expect(result.result(sheet.id, key(6, 4))).toBe('North')
	expect(result.result(sheet.id, key(7, 4))).toBe(4)
	sheet.cells[key(3, 2)]!.input = '2'
	expect(rows(await calculateWorkbook(workbook))).toEqual([
		['Team', 'Total'],
		['South', 15],
		['North', 12],
	])
})

test('QUERY pivots observed column combinations, with blank intersections and separate aggregates', async () => {
	const { runWorkbookQuery } = await import('./workbook-query.ts')
	const rows = [
		['Team', 'Region', 'Quarter', 'Sales'],
		['North', 'East', 'Q1', 3],
		['North', 'East', 'Q1', 2],
		['South', 'East', 'Q2', 4],
		['South', 'West', 'Q1', 8],
	]
	expect(
		runWorkbookQuery(rows, 'select A, sum(D) group by A pivot B, C', 1, 0).rows,
	).toEqual([
		['Team', 'East,Q1', 'East,Q2', 'West,Q1'],
		['North', 5, null, null],
		['South', null, 4, 8],
	])
	expect(
		runWorkbookQuery(
			rows,
			"select sum(D), count(D) pivot B label sum(D) 'Total'",
			1,
			0,
		).rows,
	).toEqual([
		['East Total', 'West Total', 'East count Sales', 'West count Sales'],
		[9, 8, 3, 1],
	])
	expect(() =>
		runWorkbookQuery(rows, 'select B, sum(D) group by B pivot B', 1, 0),
	).toThrow()
})

test('QUERY LIKE matches wildcards and QUERY MATCHES checks the whole value', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			['A.12', '', '=QUERY(A1:A5,"select A where A like \'A.__\'",0)'],
			['A-12'],
			[
				'a.12',
				'',
				'=QUERY(A1:A5,"select A where A matches \'A[.-][0-9]{2}\' order by A",0)',
			],
			['A.1x'],
			[
				'prefix A.12 suffix',
				'',
				'=QUERY(A1:A5,"select A where A matches \'12\'",0)',
			],
			['', '', '=QUERY(A1:A5,"select A where A matches \'[\'",0)'],
		],
		'Sheet',
	)
	const result = await calculateWorkbook({ version: 1, sheets: [sheet] })
	const value = (row: number) =>
		result.result(sheet.id, sheet.rows[row] + ':' + sheet.columns[2])
	expect(value(0)).toBe('A.12')
	expect(value(1)).toBe('A.1x')
	expect(value(2)).toBe('A-12')
	expect(value(3)).toBe('A.12')
	expect(value(4)).toBe('#N/A')
	expect(value(5)).toBe('#VALUE!')
})

test('QUERY groups dates and filters text case-insensitively', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			[
				{ input: '2026-02-03', format: 'date' },
				'NORTH',
				'5',
				`=QUERY(A1:C4,"select month(A), sum(C) where lower(B) = 'north' group by month(A) order by month(A) label month(A) 'Month', sum(C) 'Total'",0)`,
				'',
			],
			[{ input: '2026-01-06', format: 'date' }, 'North', '7'],
			[{ input: '2026-01-09', format: 'date' }, 'north', '2'],
			[{ input: '2026-01-13', format: 'date' }, 'South', '20'],
		],
		'Sheet',
	)
	const result = await calculateWorkbook({ version: 1, sheets: [sheet] })
	const rows = sheet.rows
		.slice(0, 3)
		.map((row) =>
			sheet.columns
				.slice(3, 5)
				.map((column) => result.result(sheet.id, row + ':' + column)),
		)
	expect(rows).toEqual([
		['Month', 'Total'],
		[0, 9],
		[1, 5],
	])
})

test('QUERY filters timestamps and accepts time-of-day literals', async () => {
	const { workbookSheetFromRows } = await import('./workbook-csv.ts')
	const { calculateWorkbook } = await import('./workbook-formulas.ts')
	const sheet = workbookSheetFromRows(
		[
			[
				{ input: '2026-02-03 11:59:59', format: 'datetime' },
				'before',
				`=QUERY(A1:B2,"select B where A >= timestamp '2026-02-03 12:00:00' and hour(timeofday '12:30:00') = 12",0)`,
			],
			[{ input: '2026-02-03 12:00:00', format: 'datetime' }, 'after'],
		],
		'Sheet',
	)
	const result = await calculateWorkbook({ version: 1, sheets: [sheet] })
	expect(result.result(sheet.id, sheet.rows[0] + ':' + sheet.columns[2])).toBe(
		'after',
	)
})

test('QUERY arithmetic filters honor precedence, grouping, and null division', async () => {
	const { runWorkbookQuery } = await import('./workbook-query.ts')
	const rows = [
		['first', 14, 2],
		['second', 20, 4],
		['zero', 20, 0],
		['blank', 20, null],
	]
	expect(
		runWorkbookQuery(
			rows,
			'select A where (B-C*2 = 10 and (B-C)/C >= +6) or C = -1',
			0,
			0,
		).rows,
	).toEqual([['first']])
	expect(
		runWorkbookQuery(rows, 'select A where B/C is null', 0, 0).rows,
	).toEqual([['zero'], ['blank']])
})

test('QUERY calculates, labels, formats, and sorts grouped totals', async () => {
	const { runWorkbookQuery } = await import('./workbook-query.ts')
	const rows = [
		['North', 30, 20],
		['South', 20, 10],
		['South', 12, 3],
	]
	const result = runWorkbookQuery(
		rows,
		"select upper(A), sum(B)-sum(C) group by A order by sum(B)-sum(C) desc label upper(A) 'Team', sum(B)-sum(C) 'Net' format sum(B)-sum(C) '0.00'",
		0,
		0,
	)
	expect(result).toEqual({
		rows: [
			['Team', 'Net'],
			['SOUTH', 19],
			['NORTH', 10],
		],
		formats: [undefined, '0.00'],
	})
	expect(
		runWorkbookQuery(rows, 'select 2*(B-C) order by B-C desc', 0, 0).rows,
	).toEqual([[20], [20], [18]])
	expect(() =>
		runWorkbookQuery(rows, 'select B + sum(C) group by A', 0, 0),
	).toThrow('Invalid workbook query')
})
