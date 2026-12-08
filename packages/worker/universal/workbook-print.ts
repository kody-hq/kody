import {
	workbookSparklineLabel,
	workbookSparklineMarks,
	type WorkbookSparkline,
} from './workbook-sparkline.ts'
import {
	workbookHiddenLineIndexes,
	resolveWorkbookMerges,
	workbookColumnWidth,
	workbookFontFamilyCss,
	workbookRowBandFills,
	type WorkspaceWorkbook,
} from './workspace-workbook.ts'
import {
	workbookColumnLabel,
	workbookContrastTextColor,
} from './workbook-display.ts'

type Sheet = WorkspaceWorkbook['sheets'][number]
type WorkbookPrintConditionalStyle = {
	fill?: string
	textColor?: string
	bold?: true
	italic?: true
	underline?: true
	strikethrough?: true
}
export type WorkbookPrintConditionalStyles = (
	sheet: Sheet,
) => (
	row: number,
	column: number,
	key: string,
) => WorkbookPrintConditionalStyle | undefined

export type WorkbookPrintRange = {
	top: number
	bottom: number
	left: number
	right: number
}
export const workbookPrintMargins = {
	narrow: 6,
	normal: 12,
	wide: 25,
} as const
export const workbookPrintPapers = {
	letter: { label: 'Letter', dimensions: [215.9, 279.4], cssSize: 'Letter' },
	legal: { label: 'Legal', dimensions: [215.9, 355.6], cssSize: 'Legal' },
	tabloid: { label: 'Tabloid', dimensions: [279.4, 431.8] },
	statement: { label: 'Statement', dimensions: [139.7, 215.9] },
	a3: { label: 'A3', dimensions: [297, 420], cssSize: 'A3' },
	a4: { label: 'A4', dimensions: [210, 297], cssSize: 'A4' },
	a5: { label: 'A5', dimensions: [148, 210], cssSize: 'A5' },
	b4: { label: 'B4 (ISO)', dimensions: [250, 353] },
	b5: { label: 'B5 (ISO)', dimensions: [176, 250] },
} as const

export const workbookPrintMarginFields = [
	['top-left', 'Header left'],
	['top-center', 'Header center'],
	['top-right', 'Header right'],
	['bottom-left', 'Footer left'],
	['bottom-center', 'Footer center'],
	['bottom-right', 'Footer right'],
] as const

type PrintMarginField = (typeof workbookPrintMarginFields)[number][0]

export type WorkbookPrintSettings = {
	orientation: 'portrait' | 'landscape'
	paper: keyof typeof workbookPrintPapers
	scale?: 'fit-width' | 'fit-page' | 'actual-size' | 'custom'
	scalePercent?: number
	horizontalAlignment?: 'left' | 'center' | 'right'
	customPaper?: { width: number; height: number }
	margin?: keyof typeof workbookPrintMargins
	customMargins?: { top: number; right: number; bottom: number; left: number }
	marginText?: Partial<Record<PrintMarginField, string>>
	sheetTitles?: boolean
	pageNumbers?: boolean
	workbookTitle?: boolean
	sheetHeader?: boolean
	printDate?: string
	repeatFrozenRows?: boolean
	repeatFrozenColumns?: boolean
	gridlines: boolean
	headings: boolean
}

function html(value: string) {
	return value.replace(/[&<>"']/g, (character) => {
		switch (character) {
			case '&':
				return '&amp;'
			case '<':
				return '&lt;'
			case '>':
				return '&gt;'
			case '"':
				return '&quot;'
			default:
				return '&#39;'
		}
	})
}

function printCssString(value: string) {
	return (
		'"' +
		value.replace(
			/[^ \p{L}\p{N}]/gu,
			(character) => '\\' + character.codePointAt(0)!.toString(16) + ' ',
		) +
		'"'
	)
}

function printSparkline(chart: WorkbookSparkline) {
	const marks = workbookSparklineMarks(chart, '#047857').map(
		({ tag, attributes }) => {
			const props = Object.entries(attributes).map(
				([name, value]) =>
					name.replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase()) +
					'="' +
					html(String(value)) +
					'"',
			)
			return '<' + tag + ' ' + props.join(' ') + '></' + tag + '>'
		},
	)
	return (
		'<svg class="sparkline" role="img" aria-label="' +
		workbookSparklineLabel(chart.kind) +
		'" viewBox="0 0 100 24" preserveAspectRatio="none">' +
		marks.join('') +
		'</svg>'
	)
}

function printCellText(
	text: string,
	rotation: Sheet['cells'][string]['rotation'],
) {
	const escaped = html(text)
	if (!rotation || !text) return escaped
	if (rotation === 'stacked') {
		return '<span class="stacked-text">' + escaped + '</span>'
	}
	// Transforms do not affect layout. Reserve the vertical projection of the
	// text advance so an angled label has room inside the printed row.
	const rise = Math.sin((Math.abs(rotation) * Math.PI) / 180)
	return (
		'<span class="angled-text" style="--angle:' +
		-rotation +
		'deg;--rise:' +
		rise +
		'">' +
		'<span class="angle-height" aria-hidden="true">' +
		escaped +
		'</span>' +
		'<span class="angle-label">' +
		escaped +
		'</span>' +
		'</span>'
	)
}

type WorkbookPrintPage = {
	sheet: Sheet
	range?: WorkbookPrintRange
	filteredRows?: ReadonlySet<number>
	breaks?: { rows: ReadonlyArray<number>; columns: ReadonlyArray<number> }
}

function workbookPrintLayout(
	{ sheet, range, filteredRows }: WorkbookPrintPage,
	display: (sheet: Sheet, key: string) => string,
) {
	const skippedRows = workbookHiddenLineIndexes(sheet, 'row')
	if (skippedRows.size === sheet.rows.length) skippedRows.delete(0)
	for (const row of filteredRows ?? []) skippedRows.add(row)
	const skippedColumns = workbookHiddenLineIndexes(sheet, 'column')
	if (range) return { range, skippedRows, skippedColumns }
	let bottom = 0
	let right = 0
	for (const [r, row] of sheet.rows.entries()) {
		if (skippedRows.has(r)) continue
		for (const [c, column] of sheet.columns.entries()) {
			if (skippedColumns.has(c)) continue
			const key = row + ':' + column
			if (!sheet.cells[key] && !display(sheet, key)) continue
			bottom = Math.max(bottom, r)
			right = Math.max(right, c)
		}
	}
	for (const merge of new Set(resolveWorkbookMerges(sheet).values())) {
		bottom = Math.max(bottom, merge.bottom)
		right = Math.max(right, merge.right)
	}
	return {
		range: { top: 0, left: 0, bottom, right },
		skippedRows,
		skippedColumns,
	}
}

function workbookPrintBands(
	start: number,
	end: number,
	breaks: ReadonlyArray<number>,
	skipped: ReadonlySet<number>,
) {
	const starts = [
		start,
		...[...new Set(breaks)]
			.filter(
				(index) => Number.isInteger(index) && index > start && index <= end,
			)
			.sort((left, right) => left - right),
	]
	return starts.flatMap((first, index) => {
		const last = (starts[index + 1] ?? end + 1) - 1
		for (let line = first; line <= last; line++)
			if (!skipped.has(line)) return [{ first, last }]
		return []
	})
}

export function workbookPrintDocument(
	pages: Array<WorkbookPrintPage>,
	settings: WorkbookPrintSettings,
	display: (sheet: Sheet, key: string) => string,
	title = 'Workbook print preview',
	textColor?: (sheet: Sheet, key: string) => string | undefined,
	sparkline?: (sheet: Sheet, key: string) => WorkbookSparkline | undefined,
	conditionalStyles?: WorkbookPrintConditionalStyles,
) {
	const customPaper = settings.customPaper
	const hasCustomPaper =
		customPaper &&
		Number.isFinite(customPaper.width) &&
		customPaper.width > 0 &&
		Number.isFinite(customPaper.height) &&
		customPaper.height > 0
	const paper = workbookPrintPapers[settings.paper]
	const [paperWidth, paperHeight] = hasCustomPaper
		? [customPaper.width, customPaper.height]
		: paper.dimensions
	const margins = settings.customMargins
	const presetMargin = workbookPrintMargins[settings.margin ?? 'normal']
	const contentWidth = Math.max(
		1,
		(((settings.orientation === 'landscape' ? paperHeight : paperWidth) -
			(margins ? margins.left + margins.right : presetMargin * 2)) *
			96) /
			25.4,
	)
	const contentHeight = Math.max(
		1,
		(((settings.orientation === 'landscape' ? paperWidth : paperHeight) -
			(margins ? margins.top + margins.bottom : presetMargin * 2)) *
			96) /
			25.4,
	)
	const fitPage = settings.scale === 'fit-page'
	const headingWidth = settings.headings ? 44 : 0
	const paginateColumns =
		settings.scale === 'actual-size' || settings.scale === 'custom'
	const percent = settings.scalePercent ?? 100
	const scale =
		settings.scale === 'custom' &&
		Number.isFinite(percent) &&
		percent >= 10 &&
		percent <= 200
			? percent / 100
			: 1
	const tiles = pages.flatMap((page) => {
		const layout = workbookPrintLayout(page, display)
		const { range, skippedRows, skippedColumns } = layout
		const tile = {
			...page,
			...layout,
			repeatFrom: range.top,
			repeatFromColumn: range.left,
		}
		if (!page.breaks && !paginateColumns) return [tile]
		const rows = workbookPrintBands(
			range.top,
			range.bottom,
			page.breaks?.rows ?? [],
			skippedRows,
		)
		const columns = workbookPrintBands(
			range.left,
			range.right,
			page.breaks?.columns ?? [],
			skippedColumns,
		)
		const columnBands = paginateColumns
			? columns.flatMap(({ first, last }) => {
					const { sheet } = page
					const merges = [...new Set(resolveWorkbookMerges(sheet).values())]
					const frozenEnd = settings.repeatFrozenColumns
						? Number(sheet.frozenColumn ?? 0)
						: 0
					const widths = sheet.columns.map((column, index) =>
						skippedColumns.has(index)
							? 0
							: (sheet.columnWidths?.[column] ?? workbookColumnWidth.default),
					)
					const repeatedWidth = (left: number) =>
						widths
							.slice(range.left, Math.min(left, frozenEnd))
							.reduce((sum, width) => sum + width, 0)
					const blockedCuts = new Set<number>()
					for (const merge of merges) {
						if (merge.bottom < range.top || merge.top > range.bottom) continue
						for (let column = merge.left + 1; column <= merge.right; column++)
							blockedCuts.add(column)
					}
					const cuts: Array<number> = []
					let usedWidth = headingWidth + repeatedWidth(first)
					let hasColumns = false
					for (let column = first; column <= last;) {
						const groupStart = column
						let width = 0
						do {
							width += widths[column] ?? 0
							column++
						} while (column <= last && blockedCuts.has(column))
						if (!width) continue
						if (hasColumns && (usedWidth + width) * scale > contentWidth) {
							cuts.push(groupStart)
							usedWidth = headingWidth + repeatedWidth(groupStart)
						}
						usedWidth += width
						hasColumns = true
					}
					return workbookPrintBands(first, last, cuts, skippedColumns)
				})
			: columns
		if (!rows.length || !columnBands.length) return [tile]
		return rows.flatMap(({ first: top, last: bottom }) =>
			columnBands.map(({ first: left, last: right }) => ({
				...tile,
				range: { top, bottom, left, right },
			})),
		)
	})
	const showSheetHeader =
		settings.sheetHeader && !settings.marginText?.['top-right']?.trim()
	const sections = tiles
		.map(
			(
				{
					sheet,
					range,
					skippedRows,
					skippedColumns,
					repeatFrom,
					repeatFromColumn,
				},
				pageIndex,
			) => {
				const bandFill = workbookRowBandFills(sheet)
				const conditionalStyle = conditionalStyles?.(sheet)
				const {
					top: printTop,
					bottom: lastRow,
					left: printLeft,
					right: lastColumn,
				} = range
				const frozenRows = settings.repeatFrozenRows
					? Number(sheet.frozenRow ?? 0)
					: 0
				const repeatedColumnEnd = settings.repeatFrozenColumns
					? Math.min(printLeft, Number(sheet.frozenColumn ?? 0))
					: repeatFromColumn
				const merges = resolveWorkbookMerges(sheet)
				const distinctMerges = new Set(merges.values())
				const visibleMerges = new Set(
					[...distinctMerges].filter(
						({ top, bottom, left, right }) =>
							(top >= printTop ||
								(top >= repeatFrom &&
									bottom < Math.min(printTop, frozenRows))) &&
							bottom <= lastRow &&
							(left >= printLeft ||
								(left >= repeatFromColumn &&
									(right < repeatedColumnEnd ||
										repeatedColumnEnd === printLeft))) &&
							right <= lastColumn &&
							!(top < frozenRows && bottom >= frozenRows) &&
							![...skippedRows].some((row) => row >= top && row <= bottom) &&
							![...skippedColumns].some(
								(column) => column >= left && column <= right,
							),
					),
				)
				const columns = sheet.columns
					.slice(repeatFromColumn, lastColumn + 1)
					.flatMap((column, offset) => {
						const index = offset + repeatFromColumn
						return (index >= repeatedColumnEnd && index < printLeft) ||
							skippedColumns.has(index)
							? []
							: [
									{
										column,
										index,
										width:
											sheet.columnWidths?.[column] ??
											workbookColumnWidth.default,
									},
								]
					})
				const width = columns.reduce(
					(sum, column) => sum + column.width,
					settings.headings ? 44 : 0,
				)
				const colgroup =
					width > 0
						? '<colgroup>' +
							(settings.headings
								? '<col style="width:' + (44 / width) * 100 + '%">'
								: '') +
							columns
								.map(
									({ width: size }) =>
										'<col style="width:' + (size / width) * 100 + '%">',
								)
								.join('') +
							'</colgroup>'
						: ''
				const columnHeadings = settings.headings
					? '<tr><th></th>' +
						columns
							.map(
								({ index }) =>
									'<th scope="col">' + workbookColumnLabel(index) + '</th>',
							)
							.join('') +
						'</tr>'
					: ''
				const repeated: Array<string> = []
				const body: Array<string> = []
				sheet.rows.slice(repeatFrom, lastRow + 1).forEach((row, offset) => {
					const index = offset + repeatFrom
					if (index < printTop && index >= frozenRows) return
					if (skippedRows.has(index)) return
					const cells = columns
						.map(
							({ column, index: columnIndex, width: cellWidth }, position) => {
								const key = row + ':' + column
								const merge = merges.get(key)
								const span =
									merge && visibleMerges.has(merge) ? merge : undefined
								if (span && (span.top !== index || span.left !== columnIndex))
									return ''
								const cell = sheet.cells[key]
								const chart = sparkline?.(sheet, key)
								const raw = display(sheet, key)
								const text = cell?.checkbox ? (raw === 'TRUE' ? '☑' : '☐') : raw
								let left = 0
								let right = 0
								if (
									cell?.overflow &&
									!cell.wrap &&
									!cell.rotation &&
									!cell.checkbox &&
									!chart &&
									!span &&
									text
								) {
									const available = (direction: -1 | 1) => {
										let extra = 0
										for (
											let next = position + direction;
											next >= 0 && next < columns.length;
											next += direction
										) {
											const neighbor = columns[next]!
											const neighborKey = row + ':' + neighbor.column
											const value = sheet.cells[neighborKey]
											if (
												value?.input ||
												value?.checkbox ||
												value?.note ||
												value?.link ||
												merges.has(neighborKey) ||
												display(sheet, neighborKey)
											)
												break
											extra += neighbor.width
										}
										return (100 * extra) / cellWidth
									}
									if (cell.alignment === 'right' || cell.alignment === 'center')
										left = available(-1)
									if (cell.alignment !== 'right') right = available(1)
								}
								const overflow = left > 0 || right > 0
								const content = chart
									? printSparkline(chart)
									: overflow
										? `<span class="overflow-text" style="--left:${left}%;--right:${right}%;--center-offset:${(50 * (left - right)) / (100 + left + right)}%"><span><span>${html(text)}</span></span></span>`
										: printCellText(text, cell?.rotation)
								const conditional = conditionalStyle?.(index, columnIndex, key)
								const baseFill = cell?.fillColor ?? bandFill(index, columnIndex)
								const fill = conditional?.fill ?? baseFill
								const foreground =
									conditional?.textColor ??
									textColor?.(sheet, key) ??
									cell?.textColor ??
									(fill?.startsWith('#')
										? workbookContrastTextColor(fill)
										: undefined)
								const decorations = [
									(conditional?.underline || cell?.underline) && 'underline',
									(conditional?.strikethrough || cell?.strikethrough) &&
										'line-through',
								]
									.filter(Boolean)
									.join(' ')
								const styles = [
									(conditional?.bold || cell?.bold) && 'font-weight:700',
									cell?.fontSize && 'font-size:' + cell.fontSize + 'pt',
									cell?.fontFamily &&
										'font-family:' + workbookFontFamilyCss(cell.fontFamily),
									(conditional?.italic || cell?.italic) && 'font-style:italic',
									decorations && 'text-decoration:' + decorations,
									cell?.alignment && 'text-align:' + cell.alignment,
									cell?.verticalAlignment &&
										'vertical-align:' +
											(cell.verticalAlignment === 'center'
												? 'middle'
												: cell.verticalAlignment),
									fill && 'background:' + fill,
									foreground && 'color:' + foreground,
									...(cell?.borders ?? []).map(
										(side) => 'border-' + side + ':1px solid #374151',
									),
								].filter(Boolean)
								return (
									'<td' +
									(overflow
										? ' class="print-overflow"'
										: cell?.wrap
											? ' class="print-wrap"'
											: '') +
									(span
										? ` rowspan="${span.bottom - span.top + 1}" colspan="${span.right - span.left + 1}"`
										: '') +
									' style="' +
									html(styles.join(';')) +
									'">' +
									content +
									'</td>'
								)
							},
						)
						.join('')
					const rowHeight = sheet.rowHeights?.[row]
					const target = index < frozenRows ? repeated : body
					target.push(
						'<tr' +
							(rowHeight ? ' style="height:' + rowHeight + 'px"' : '') +
							'>' +
							(settings.headings
								? '<th scope="row">' + (index + 1) + '</th>'
								: '') +
							cells +
							'</tr>',
					)
				})
				const headingRows = columnHeadings + repeated.join('')
				const header = headingRows ? '<thead>' + headingRows + '</thead>' : ''
				return (
					'<section' +
					(showSheetHeader ? ` style="page: sheet-${pageIndex}"` : '') +
					(fitPage
						? ` data-fit-width="${contentWidth}" data-fit-height="${contentHeight}"`
						: '') +
					'>' +
					(settings.sheetTitles === false
						? ''
						: '<h1>' + html(sheet.name) + '</h1>') +
					(columns.length && (body.length || repeated.length)
						? (settings.scale
								? `<table style="width:${width}px; zoom:${fitPage ? 1 : Math.min(scale, contentWidth / width)}">`
								: '<table>') +
							colgroup +
							header +
							'<tbody>' +
							body.join('') +
							'</tbody></table>'
						: '<p>No visible cells.</p>') +
					'</section>'
				)
			},
		)
		.join('')
	const { customMargins } = settings
	const margin = customMargins
		? [
				customMargins.top,
				customMargins.right,
				customMargins.bottom,
				customMargins.left,
			]
				.map((side) => side + 'mm')
				.join(' ')
		: workbookPrintMargins[settings.margin ?? 'normal'] + 'mm'
	const defaultMarginContent: Partial<Record<PrintMarginField, string>> = {
		'top-left': settings.workbookTitle ? printCssString(title) : undefined,
		'bottom-left': settings.printDate
			? printCssString(settings.printDate)
			: undefined,
		'bottom-right': settings.pageNumbers
			? 'counter(page) " / " counter(pages)'
			: undefined,
	}
	const pageMargins = workbookPrintMarginFields
		.flatMap(([position]) => {
			const custom = settings.marginText?.[position]?.trim()
			const content = custom
				? printCssString(custom)
				: defaultMarginContent[position]
			return content
				? [
						`@${position} { content: ${content}; font: 9pt system-ui, sans-serif; }`,
					]
				: []
		})
		.join(' ')

	const sheetHeaders = showSheetHeader
		? tiles
				.map(
					({ sheet }, index) =>
						`@page sheet-${index} { @top-right { content: ${printCssString(sheet.name)}; font: 9pt system-ui, sans-serif; } }`,
				)
				.join('\n')
		: ''

	const size =
		!hasCustomPaper && 'cssSize' in paper
			? `${paper.cssSize} ${settings.orientation}`
			: settings.orientation === 'landscape'
				? `${paperHeight}mm ${paperWidth}mm`
				: `${paperWidth}mm ${paperHeight}mm`
	const alignment = settings.horizontalAlignment ?? 'left'
	const tableMargins =
		alignment === 'center'
			? 'auto'
			: alignment === 'right'
				? 'auto 0'
				: '0 auto'
	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${html(title)}</title>
<style>
@page { size: ${size}; margin: ${margin};${pageMargins ? ' ' + pageMargins : ''} }
${sheetHeaders}
section[data-fit-width] h1 { overflow-wrap: anywhere; }
html { color-scheme: light; background: white; color: #111827; }
body { margin: ${margin}; font: 11pt system-ui, sans-serif; }
${fitPage ? `@media screen { body { width: ${contentWidth}px; } }` : ''}
@media print { body { margin: 0; } }
h1 { font-size: 15pt; margin: 0 0 10px; break-after: avoid; text-align: ${alignment}; }
section + section { margin-top: 24px; break-before: page; }
thead { display: table-header-group; }
table { border-collapse: collapse; table-layout: fixed; width: 100%; margin-inline: ${tableMargins}; }
th, td { text-align: start; vertical-align: top; padding: 4px 5px; white-space: pre; }
td:not(.print-overflow), th { overflow: hidden; }
.print-wrap { white-space: pre-wrap; overflow-wrap: anywhere; }
${settings.gridlines ? 'th, td { border: 1px solid #d1d5db; }' : ''}
th { background: #f3f4f6; font-weight: 600; }
tr { break-inside: avoid; }
.overflow-text { position: relative; display: block; white-space: pre; min-height: 1lh; margin-inline: -5px; }
.overflow-text > span { position: absolute; z-index: 1; left: calc(0% - var(--left)); right: calc(0% - var(--right)); overflow: hidden; padding-inline: 5px; }
.overflow-text > span > span { position: relative; }
td[style*="text-align:center"] .overflow-text > span > span { left: var(--center-offset); }
.stacked-text { display: inline-block; writing-mode: vertical-rl; text-orientation: upright; white-space: pre; }
.angled-text { position: relative; display: block; overflow: hidden; min-height: 1lh; padding-block: 0.5lh; }
.angle-height { display: block; visibility: hidden; writing-mode: vertical-rl; text-orientation: sideways; white-space: pre; zoom: var(--rise); }
.angle-label { position: absolute; inset: 50% auto auto 50%; width: max-content; white-space: pre; transform: translate(-50%, -50%) rotate(var(--angle)); }
.sparkline { display: block; width: 100%; height: 18px; overflow: hidden; }
@media print {
	body { margin: 0; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
	section + section { margin-top: 0; }
}
</style></head><body>${sections}</body></html>`
}
