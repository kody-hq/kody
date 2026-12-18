import { expect, test } from 'vitest'
import { createWorkspaceWorkbook } from '#universal/workspace-workbook.ts'
import {
	loadWorkbookExcelFormulaRewriter,
	loadWorkbookFormulas,
	loadWorkbookFormulaOffsetter,
	loadWorkbookLineInsertionRewriter,
	loadWorkbookLineReferenceRewriter,
	loadWorkbookNumberFormat,
	loadWorkbookRangeMoveReferenceRewriter,
	loadWorkbookSheetReferenceRewriter,
} from '../workbook-engine-load.ts'

test('the deferred headless module calculates, rewrites references and formats numbers without a DOM', async () => {
	const workbook = createWorkspaceWorkbook()
	const sheet = workbook.sheets[0]!
	const [a, b, c] = sheet.columns
	const [row] = sheet.rows
	const cell = (id: string | undefined) => row + ':' + id
	sheet.cells[cell(a)] = { input: '14' }
	sheet.cells[cell(b)] = { input: '=A1*3' }
	sheet.cells[cell(c)] = { input: '=SUM(A1:B1)' }
	const { calculateWorkbook } = await loadWorkbookFormulas()
	const calculated = await calculateWorkbook(workbook)
	expect(calculated.result(sheet.id, cell(b))).toBe(42)
	expect(calculated.result(sheet.id, cell(c))).toBe(56)
	const offset = await loadWorkbookFormulaOffsetter()
	expect(offset('=A1+$B$1', 1, 1)).toBe('=B2+$B$1')
	const format = await loadWorkbookNumberFormat()
	expect(format('0.00', 1.5)).toBe('1.50')
})

test('the Worker module rewrites sheet, range, line and export references', async () => {
	const rename = await loadWorkbookSheetReferenceRewriter()
	expect(rename('=First!A1', new Map([['first', 'Plan B']]))).toBe(
		"='Plan B'!A1",
	)
	const move = await loadWorkbookRangeMoveReferenceRewriter()
	expect(
		move('=A1+C1', 'First', {
			from: { sheet: 'First', top: 0, bottom: 0, left: 0, right: 0 },
			to: { sheet: 'First', row: 1, column: 1 },
		}),
	).toBe('=B2+C1')
	const insert = await loadWorkbookLineInsertionRewriter()
	expect(insert('=A1+B2', 'First', 'First', 'rows', 1, 2)).toBe('=A1+B4')
	const remove = await loadWorkbookLineReferenceRewriter()
	expect(
		remove('=B1', 'First', 'First', 'columns', { deleted: new Set([0]) }),
	).toBe('=A1')
	const excel = await loadWorkbookExcelFormulaRewriter()
	expect(excel('=SORT(A1:A4,1,-1)')).toBe('=_xlfn._xlws.SORT(A1:A4,1,-1)')
})
