import { expect, test } from 'vitest'
import { recordTableCsvText } from './record-table-csv.ts'

test('exports a header and rows, quoting fields that need it', () => {
	expect(
		recordTableCsvText(
			['Name', 'Note', 'Count'],
			[
				['acme', 'says "hi", twice', 3],
				['beta', 'line\nbreak', null],
			],
		),
	).toBe(
		'Name,Note,Count\r\nacme,"says ""hi"", twice",3\r\nbeta,"line\nbreak",',
	)
})

test('neutralizes spreadsheet formulas', () => {
	expect(
		recordTableCsvText(
			['Value'],
			[['=SUM(A1)'], ['-5'], [-5], ['@user'], ['ok']],
		),
	).toBe("Value\r\n'=SUM(A1)\r\n'-5\r\n-5\r\n'@user\r\nok")
})
