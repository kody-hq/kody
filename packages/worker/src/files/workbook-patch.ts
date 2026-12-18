import {
	loadWorkbookFormulas,
	loadWorkbookNumberFormat,
} from '#universal/workbook-engine.ts'
import {
	appendWorkbookLines,
	insertWorkbookLines,
	deleteWorkbookLines,
	patchWorkspaceWorkbook,
	fillWorkbookRange,
	randomizeWorkbookRange,
	removeWorkbookDuplicates,
	sortWorkbookRange,
	workbookCellNumber,
	workbookCellDate,
	workbookCellBoolean,
	type WorkbookCellUpdate,
	trimWorkbookWhitespace,
	clearWorkbookFormatting,
	readWorkspaceWorkbook,
	renameWorkbookSheet,
	deleteWorkbookSheet,
	duplicateWorkbookSheet,
	appendCopiedWorkbookSheet,
	createBlankWorkbookSheet,
	moveWorkbookSheet,
	setWorkbookSheetHidden,
	setWorkbookSheetTabColor,
	setWorkbookChart,
	setWorkbookNamedRange,
	setWorkbookPivot,
	summarizeWorkbookPivot,
	workbookPivotDetailRows,
	setWorkbookConditionalFormatRule,
	setWorkbookFreeze,
	setWorkbookFilterView,
	setWorkbookLineVisibility,
	setWorkbookLineGroup,
	setWorkbookMerges,
	resizeWorkbookColumn,
	resizeWorkbookRow,
	uniqueWorkbookSheetName,
	type workbookPatchSchema,
} from '#universal/workspace-workbook.ts'
import {
	applyWorkbookDataImport,
	splitWorkbookText,
	readWorkbookDelimitedRows,
	workbookSheetFromDelimitedRows,
	workbookSheetFromRows,
	workbookPivotResultsRows,
} from '#universal/workbook-csv.ts'
import {
	formatWorkbookValue,
	workbookColumnLabel,
} from '#universal/workbook-display.ts'
import { workbookFindPattern } from '#universal/workbook-find.ts'
import { parseDelimitedPreview } from '#universal/csv-preview.ts'
import {
	loadWorkbookSheetReferenceRewriter,
	loadWorkbookLineInsertionRewriter,
	loadWorkbookLineReferenceRewriter,
} from '#universal/workbook-sheet-references.ts'
import type { z } from 'zod'
async function workbookWriteIdPrefix(
	operation: string,
	input: { file_id: string; write_id: string },
	sheetId: string | null,
) {
	const { sha256Hex } = await import('@kody-internal/shared/sha256.ts')
	const seed = await sha256Hex(
		new TextEncoder().encode(
			JSON.stringify([operation, input.file_id, input.write_id, sheetId]),
		),
	)
	// Keep UUIDv8 IDs stable when the same write is retried.
	return (
		seed.slice(0, 8) +
		'-' +
		seed.slice(8, 12) +
		'-8' +
		seed.slice(13, 16) +
		'-8' +
		seed.slice(17, 20) +
		'-' +
		seed.slice(20, 24)
	)
}

async function replaceWorkbookText(
	content: string,
	options: NonNullable<z.infer<typeof workbookPatchSchema>['replace_text']>,
) {
	const workbook = readWorkspaceWorkbook(content)
	const sheets =
		options.scope === 'workbook'
			? workbook.sheets.filter(({ hidden }) => !hidden)
			: workbook.sheets.filter(({ id }) => id === options.sheet_id)
	if (!sheets.length) throw new Error('This sheet is no longer available.')
	const engine = options.regex ? (await import('re2js')).RE2JS : undefined
	const pattern = workbookFindPattern(
		options.query,
		{
			regex: options.regex,
			matchCase: options.match_case,
			matchEntireCell: options.match_entire_cell,
			all: true,
		},
		engine,
	)
	if (!pattern) throw new Error('Enter a valid search pattern.')
	const encoder = new TextEncoder()
	let replacementBytes = 0
	const updates = sheets.flatMap((sheet) => {
		let rows = sheet.rows
		let columns = sheet.columns
		if (options.scope === undefined || options.scope === 'range') {
			const top = rows.indexOf(options.first_row_id)
			const bottom = rows.indexOf(options.last_row_id)
			const left = columns.indexOf(options.first_column_id)
			const right = columns.indexOf(options.last_column_id)
			if (top < 0 || bottom < top || left < 0 || right < left)
				throw new Error('Choose a valid range on this sheet.')
			rows = rows.slice(top, bottom + 1)
			columns = columns.slice(left, right + 1)
		}
		const selectedRows = new Set(rows)
		const selectedColumns = new Set(columns)
		return Object.entries(sheet.cells).flatMap(([key, cell]) => {
			const [row_id, column_id] = key.split(':')
			if (
				!row_id ||
				!column_id ||
				!selectedRows.has(row_id) ||
				!selectedColumns.has(column_id)
			)
				return []
			const formula = cell.format !== 'text' && cell.input.startsWith('=')
			if (formula && !options.include_formulas) return []
			const input = pattern.replace(cell.input, options.replacement)
			if (input === cell.input) return []
			if (input.length > 65536)
				throw new Error('Replacement is too long for a cell.')
			replacementBytes += encoder.encode(input).byteLength
			if (replacementBytes > 65536)
				throw new Error('The replacement would exceed the workbook size limit.')
			return [
				{
					sheet_id: sheet.id,
					row_id,
					column_id,
					input,
					...(!formula && input.startsWith('=')
						? { format: 'text' as const }
						: {}),
				},
			]
		})
	})
	return patchWorkspaceWorkbook(content, updates)
}

// Pure transformation. The caller authorizes and reads both exact revisions
// and owns the write. This module receives no credentials or file bindings.
export async function applyWorkbookPatch(
	original: string,
	input: z.infer<typeof workbookPatchSchema>,
	source: string | null,
) {
	let content: string

	let base = original
	if (input.append_lines) {
		const workbook = readWorkspaceWorkbook(base)
		appendWorkbookLines(workbook, input.append_lines)
		base = JSON.stringify(workbook)
	}
	if (input.insert_lines) {
		const workbook = readWorkspaceWorkbook(base)
		const rewrite = await loadWorkbookLineInsertionRewriter()
		insertWorkbookLines(workbook, input.insert_lines, rewrite)
		base = JSON.stringify(workbook)
	}
	if (input.delete_lines) {
		const workbook = readWorkspaceWorkbook(base)
		const rewrite = await loadWorkbookLineReferenceRewriter()
		deleteWorkbookLines(workbook, input.delete_lines, rewrite)
		base = JSON.stringify(workbook)
	}
	if (input.import_data) {
		const data = input.import_data
		if (new TextEncoder().encode(data.text).byteLength > 65536)
			throw new Error('Choose a delimited text file under 64 KiB.')
		const values =
			data.custom_separator === undefined
				? readWorkbookDelimitedRows(data.text, data.delimiter)
				: parseDelimitedPreview(data.text, data.custom_separator)
		if (!values) throw new Error('The file contains an invalid quoted field.')
		if (!values.length) throw new Error('This file contains no rows.')
		const workbook = readWorkspaceWorkbook(base)
		const prefix = await workbookWriteIdPrefix(
			'workbook-import',
			input,
			data.placement === 'new-sheet' ? null : data.sheet_id,
		)
		const lineId = (axis: 'rows' | 'columns', index: number) =>
			prefix +
			(2 * index + Number(axis === 'columns')).toString(16).padStart(8, '0')
		const plainText = Boolean(data.plain_text)
		if (data.placement === 'new-sheet') {
			const taken = new Set(
				workbook.sheets.map(({ name }) => name.toLowerCase()),
			)
			workbook.sheets.push(
				workbookSheetFromDelimitedRows(
					values,
					uniqueWorkbookSheetName(data.sheet_name, taken),
					{ plainText, lineId, sheetId: prefix + 'ffffffff' },
				),
			)
			if (new TextEncoder().encode(JSON.stringify(workbook)).byteLength > 65536)
				throw new Error(
					'Adding this sheet would exceed the workbook size limit.',
				)
		} else {
			applyWorkbookDataImport(
				workbook,
				{
					sheetId: data.sheet_id,
					rowId: data.row_id,
					columnId: data.column_id,
					placement: data.placement,
					values,
					plainText,
				},
				lineId,
			)
		}
		base = JSON.stringify(workbook)
	}
	content =
		input.cells || input.dropdown
			? patchWorkspaceWorkbook(base, input.cells ?? [], input.dropdown)
			: base
	for (const [operation, range] of [
		['randomize', input.randomize_range],
		['trim', input.trim_whitespace],
		['replace', input.replace_text],
		['clear-formatting', input.clear_formatting],
		['deduplicate', input.remove_duplicates],
		['sort', input.sort_range],
		['split', input.split_text],
		['fill', input.fill_range],
	] as const) {
		if (!range) continue
		if (operation === 'replace') {
			content = await replaceWorkbookText(content, range)
			continue
		}
		const workbook = readWorkspaceWorkbook(content)
		const sheet = workbook.sheets.find(({ id }) => id === range.sheet_id)
		if (!sheet) throw new Error('This sheet is no longer available.')
		const top = sheet.rows.indexOf(range.first_row_id)
		const bottom = sheet.rows.indexOf(range.last_row_id)
		const left = sheet.columns.indexOf(range.first_column_id)
		const right = sheet.columns.indexOf(range.last_column_id)
		if (top < 0 || bottom < top || left < 0 || right < left)
			throw new Error('Choose a valid range on this sheet.')
		const bounds = { top, bottom, left, right }
		const columns = sheet.columns.slice(left, right + 1)
		let updates: Array<WorkbookCellUpdate>
		if (operation === 'trim' || operation === 'clear-formatting') {
			const rows = new Set(sheet.rows.slice(top, bottom + 1))
			const selectedColumns = new Set(columns)
			const keys = Object.keys(sheet.cells).filter((key) => {
				const [row, column] = key.split(':')
				return rows.has(row!) && selectedColumns.has(column!)
			})
			updates =
				operation === 'trim'
					? trimWorkbookWhitespace(sheet, keys)
					: clearWorkbookFormatting(sheet, keys)
		} else {
			if (operation === 'randomize' && top === bottom)
				throw new Error('Choose a range with at least two rows on this sheet.')
			if (
				operation === 'deduplicate' &&
				range.columns.some((id) => !columns.includes(id))
			)
				throw new Error('Choose matching columns inside the selected range.')
			if (
				operation === 'sort' &&
				range.rules.some(({ column }) => !columns.includes(column))
			)
				throw new Error('Choose sort columns inside the selected range.')
			const hasFormulas = Object.values(sheet.cells).some(
				(cell) => cell.format !== 'text' && cell.input.startsWith('='),
			)
			const computed = hasFormulas
				? await loadWorkbookFormulas().then(({ calculateWorkbook }) =>
						calculateWorkbook(workbook),
					)
				: undefined
			const isSpill = computed
				? (key: string) =>
						Boolean(
							computed.spillOrigin(sheet.id, key) ||
							computed.spillRange(sheet.id, key),
						)
				: undefined
			if (operation === 'fill') {
				updates = await fillWorkbookRange(
					sheet,
					bounds,
					range.direction,
					isSpill,
				)
			} else if (operation === 'split') {
				const split = splitWorkbookText(sheet, bounds, range.separator, isSpill)
				if (!split)
					throw new Error('Choose a separator to split this selection.')
				if (!split.length)
					throw new Error('No cells in the selection contain that separator.')
				updates = split
			} else if (operation === 'deduplicate') {
				const result = await removeWorkbookDuplicates(
					sheet,
					bounds,
					range,
					(key) =>
						computed?.result(sheet.id, key) ??
						workbookCellNumber(sheet.cells[key]) ??
						workbookCellBoolean(sheet.cells[key]) ??
						computed?.(sheet.id, key) ??
						sheet.cells[key]?.input ??
						'',
					isSpill,
				)
				updates = result.updates
			} else if (operation === 'sort') {
				updates = await sortWorkbookRange(
					sheet,
					bounds,
					range,
					(key) =>
						computed?.number(sheet.id, key) ??
						workbookCellNumber(sheet.cells[key]) ??
						computed?.(sheet.id, key) ??
						sheet.cells[key]?.input ??
						'',
					isSpill,
				)
			} else {
				const { sha256Hex } = await import('@kody-internal/shared/sha256.ts')
				const seed = await sha256Hex(new TextEncoder().encode(input.write_id))
				// Keep retries on the same permutation for the same revision.
				let state = Number.parseInt(seed.slice(0, 8), 16) || 1
				const random = () => {
					state ^= state << 13
					state ^= state >>> 17
					state ^= state << 5
					return (state >>> 0) / 0x100000000
				}
				updates = await randomizeWorkbookRange(sheet, bounds, random, isSpill)
			}
		}
		content = patchWorkspaceWorkbook(
			content,
			updates.map(({ key, ...cell }) => {
				const [row_id, column_id] = key.split(':')
				return {
					...cell,
					sheet_id: sheet.id,
					row_id: row_id!,
					column_id: column_id!,
				}
			}),
		)
	}
	if (input.rename_sheet) {
		const workbook = readWorkspaceWorkbook(content)
		const rewriteReferences = await loadWorkbookSheetReferenceRewriter()
		if (
			renameWorkbookSheet(
				workbook,
				input.rename_sheet.sheet_id,
				input.rename_sheet.name,
				rewriteReferences,
			)
		)
			content = JSON.stringify(workbook)
	}
	if (input.add_sheet) {
		const { name, after_sheet_id } = input.add_sheet
		const workbook = readWorkspaceWorkbook(content)
		const after = after_sheet_id
			? workbook.sheets.findIndex(({ id }) => id === after_sheet_id)
			: workbook.sheets.length - 1
		if (after < 0) throw new Error('This sheet is no longer available.')
		const prefix = await workbookWriteIdPrefix(
			'workbook-add-sheet',
			input,
			after_sheet_id ?? null,
		)
		let next = 0
		const sheet = createBlankWorkbookSheet(
			workbook,
			() => prefix + (next++).toString(16).padStart(8, '0'),
		)
		if (name) {
			const names = new Set(
				workbook.sheets.map(({ name }) => name.toLowerCase()),
			)
			sheet.name = uniqueWorkbookSheetName(name, names)
		}
		workbook.sheets.splice(after + 1, 0, sheet)
		content = JSON.stringify(workbook)
		if (new TextEncoder().encode(content).byteLength > 65536)
			throw new Error('Adding this sheet would exceed the workbook size limit.')
	}
	if (input.duplicate_sheet) {
		const { sheet_id, name } = input.duplicate_sheet
		const workbook = readWorkspaceWorkbook(content)
		const index = workbook.sheets.findIndex(({ id }) => id === sheet_id)
		const source = workbook.sheets[index]
		if (!source) throw new Error('This sheet is no longer available.')
		const prefix = await workbookWriteIdPrefix(
			'workbook-duplicate',
			input,
			sheet_id,
		)
		let next = 0
		const copy = duplicateWorkbookSheet(
			source,
			() => prefix + (next++).toString(16).padStart(8, '0'),
		)
		const names = new Set(workbook.sheets.map(({ name }) => name.toLowerCase()))
		copy.name = uniqueWorkbookSheetName(name ?? copy.name, names)
		workbook.sheets.splice(index + 1, 0, copy)
		content = JSON.stringify(workbook)
		if (new TextEncoder().encode(content).byteLength > 65536)
			throw new Error('Adding this sheet would exceed the workbook size limit.')
	}
	if (input.copy_sheet_from) {
		const { sheet_id } = input.copy_sheet_from

		if (source === null)
			throw new Error('The source item is not a workspace workbook.')
		const prefix = await workbookWriteIdPrefix(
			'workbook-copy-sheet',
			input,
			sheet_id,
		)
		let next = 0
		;({ content } = await appendCopiedWorkbookSheet(
			readWorkspaceWorkbook(content),
			readWorkspaceWorkbook(source),
			sheet_id,
			() => prefix + (next++).toString(16).padStart(8, '0'),
		))
	}
	if (input.move_sheet) {
		const workbook = readWorkspaceWorkbook(content)
		if (moveWorkbookSheet(workbook, input.move_sheet))
			content = JSON.stringify(workbook)
	}
	if (input.sheet_tab_color) {
		const workbook = readWorkspaceWorkbook(content)
		if (
			setWorkbookSheetTabColor(
				workbook,
				input.sheet_tab_color.sheet_id,
				input.sheet_tab_color.color,
			)
		)
			content = JSON.stringify(workbook)
	}
	if (input.sheet_visibility) {
		const workbook = readWorkspaceWorkbook(content)
		if (
			setWorkbookSheetHidden(
				workbook,
				input.sheet_visibility.sheet_id,
				input.sheet_visibility.hidden,
			)
		)
			content = JSON.stringify(workbook)
	}
	if (input.sheet_gridlines) {
		const workbook = readWorkspaceWorkbook(content)
		const { sheet_id, visible } = input.sheet_gridlines
		const sheet = workbook.sheets.find(({ id }) => id === sheet_id)
		if (!sheet) throw new Error('This sheet is no longer available.')
		sheet.hideGridlines = visible ? undefined : true
		content = JSON.stringify(workbook)
	}
	if (input.resize_column) {
		const workbook = readWorkspaceWorkbook(content)
		if (resizeWorkbookColumn(workbook, input.resize_column))
			content = JSON.stringify(workbook)
	}
	if (input.resize_row) {
		const workbook = readWorkspaceWorkbook(content)
		if (resizeWorkbookRow(workbook, input.resize_row))
			content = JSON.stringify(workbook)
	}
	if (input.freeze) {
		const workbook = readWorkspaceWorkbook(content)
		setWorkbookFreeze(workbook, input.freeze)
		content = JSON.stringify(workbook)
	}
	if (input.named_range) {
		const workbook = readWorkspaceWorkbook(content)
		if (setWorkbookNamedRange(workbook, input.named_range))
			content = JSON.stringify(workbook)
	}
	if (input.chart) {
		const workbook = readWorkspaceWorkbook(content)
		if (
			setWorkbookChart(
				workbook,
				input.chart.sheet_id,
				input.chart.chart_id,
				input.chart.chart,
			)
		)
			content = JSON.stringify(workbook)
	}
	if (input.pivot) {
		const workbook = readWorkspaceWorkbook(content)
		if (
			setWorkbookPivot(
				workbook,
				input.pivot.sheet_id,
				input.pivot.pivot_id,
				input.pivot.pivot,
			)
		)
			content = JSON.stringify(workbook)
	}
	for (const [output, selection] of [
		['snapshot', input.pivot_snapshot],
		['details', input.pivot_details],
	] as const) {
		if (!selection) continue
		const { sheet_id, pivot_id, name } = selection
		const workbook = readWorkspaceWorkbook(content)
		const source = workbook.sheets.find(({ id }) => id === sheet_id)
		const pivot = source?.pivots?.find(({ id }) => id === pivot_id)
		if (!source || !pivot) throw new Error('This pivot is no longer available.')
		const hasFormulas = Object.values(source.cells).some(
			(cell) => cell.format !== 'text' && cell.input.startsWith('='),
		)
		const computed = hasFormulas
			? await loadWorkbookFormulas().then(({ calculateWorkbook }) =>
					calculateWorkbook(workbook),
				)
			: undefined
		const numberFormat = Object.values(source.cells).some(
			(cell) => cell.numberFormatCode,
		)
			? await loadWorkbookNumberFormat()
			: undefined
		const number = (key: string) =>
			computed?.number(source.id, key) ?? workbookCellNumber(source.cells[key])
		const display = (key: string) => {
			const cell = source.cells[key]
			return formatWorkbookValue(
				computed?.(source.id, key) ?? cell?.input ?? '',
				cell?.format ?? computed?.format(source.id, key),
				number(key),
				cell?.numberFormatCode,
				numberFormat,
			)
		}
		const date = (key: string, includeTime?: boolean) =>
			workbookCellDate(
				source.cells[key],
				number(key),
				source.cells[key]?.format ?? computed?.format(source.id, key),
				includeTime,
			)
		let rows: Parameters<typeof workbookSheetFromRows>[0]
		if (output === 'details') {
			rows = workbookPivotDetailRows(
				source,
				pivot,
				display,
				number,
				selection.row_labels,
				selection.column_labels,
				date,
			)
			if (rows.length < 2)
				throw new Error('No source rows match this pivot selection.')
		} else {
			const results = summarizeWorkbookPivot(
				source,
				pivot,
				display,
				number,
				date,
			)
			if (!results) throw new Error('Choose a pivot with a valid source range.')
			rows = workbookPivotResultsRows(
				pivot,
				results,
				(column) =>
					display(pivot.firstRow + ':' + column) ||
					'Column ' + workbookColumnLabel(source.columns.indexOf(column)),
			)
		}
		const prefix = await workbookWriteIdPrefix(
			output === 'details'
				? 'workbook-pivot-details'
				: 'workbook-pivot-snapshot',
			input,
			pivot_id,
		)
		const names = new Set(workbook.sheets.map(({ name }) => name.toLowerCase()))
		workbook.sheets.push(
			workbookSheetFromRows(
				rows,
				uniqueWorkbookSheetName(
					name ?? (output === 'details' ? 'Pivot details' : 'Pivot results'),
					names,
				),
				{
					sheetId: prefix + 'ffffffff',
					formulaLikeText: true,
					lineId: (axis, index) =>
						prefix +
						(2 * index + Number(axis === 'columns'))
							.toString(16)
							.padStart(8, '0'),
				},
			),
		)
		content = JSON.stringify(workbook)
		if (new TextEncoder().encode(content).byteLength > 65536)
			throw new Error('Adding this sheet would exceed the workbook size limit.')
	}
	if (input.conditional_format) {
		const workbook = readWorkspaceWorkbook(content)
		const { sheet_id, rule_id, rule, placement } = input.conditional_format
		if (
			setWorkbookConditionalFormatRule(
				workbook,
				sheet_id,
				rule_id,
				rule,
				placement,
			)
		)
			content = JSON.stringify(workbook)
	}
	if (input.filter_view) {
		const workbook = readWorkspaceWorkbook(content)
		setWorkbookFilterView(workbook, input.filter_view)
		content = JSON.stringify(workbook)
	}
	if (input.line_visibility) {
		const workbook = readWorkspaceWorkbook(content)
		setWorkbookLineVisibility(workbook, input.line_visibility)
		content = JSON.stringify(workbook)
	}
	if (input.line_group) {
		const workbook = readWorkspaceWorkbook(content)
		setWorkbookLineGroup(workbook, input.line_group)
		content = JSON.stringify(workbook)
	}
	if (input.merge_cells) {
		const workbook = readWorkspaceWorkbook(content)
		setWorkbookMerges(workbook, input.merge_cells)
		content = JSON.stringify(workbook)
	}
	if (input.delete_sheet) {
		const workbook = readWorkspaceWorkbook(content)
		const rewriteReferences = await loadWorkbookSheetReferenceRewriter()
		deleteWorkbookSheet(
			workbook,
			input.delete_sheet.sheet_id,
			rewriteReferences,
		)
		content = JSON.stringify(workbook)
	}
	return content
}
