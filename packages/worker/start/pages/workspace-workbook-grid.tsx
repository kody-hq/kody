import { css, type TokenamiProperties } from '@tokenami/css'
import {
	useLayoutMeasure,
	useResourceLifetime,
	useExternalInstanceSync,
} from '../lib/primitives.ts'
import { flushSync } from 'react-dom'
import { useWorkbookGridWindow } from './workbook-grid-window.ts'
import { Table } from '../components/table.tsx'
import { Checkbox } from '../components/choice-controls.tsx'
import { Input, Textarea } from '../components/input.tsx'
import { Button, getButtonCss } from '../components/button.tsx'
import { downloadBlob } from '#client/download-blob.ts'
import type {
	WorkbookCellBatch,
	WorkbookCellRangeMove,
	WorkbookRangePaste,
} from '#universal/collaborative-document.ts'
import {
	getWorkbookFormulaArguments,
	workbookFormulaAtCaret,
} from '#universal/workbook-formula-help.ts'
import {
	parseCsvPreview,
	parseDelimitedPreview,
} from '#universal/csv-preview.ts'
import { workbookFindPattern } from '#universal/workbook-find.ts'
import {
	Menu,
	MenuCheckboxItem,
	MenuContent,
	MenuGroup,
	MenuItem,
	MenuRadioGroup,
	MenuRadioItem,
	MenuRadioItemIndicator,
	MenuSeparator,
	MenuTrigger,
} from '../components/menu.tsx'
import { Popover } from '@base-ui/react/popover'
import { WorkbookPlacedChart } from './workbook-placed-chart.tsx'
import { WorkbookFilterValues } from './workbook-filter-values.tsx'
import { z } from 'zod'
import { Autocomplete } from '@base-ui/react/autocomplete'

import {
	detectPlatform,
	HotkeysProvider,
	useHotkeys,
} from '@tanstack/react-hotkeys'
import {
	useCallback,
	useEffectEvent,
	useContext,
	useId,
	useMemo,
	useRef,
	useState,
	type ReactNode,
} from 'react'
import {
	adjustWorkbookDecimalPlaces,
	formatWorkbookValue,
	workbookColumnLabel as columnLabel,
	workbookContrastTextColor,
	workbookCurrencyFormatCode,
	workbookNumberFormatColor,
	workbookNumberPreset,
	workbookNumberPresets,
} from '#universal/workbook-display.ts'
import {
	readWorkbookDelimitedRows,
	type WorkbookDataImport,
	workbookSheetFromDelimitedRows,
	isWorkbookIdentifierText,
	workbookDelimitedCellValue,
	workbookSheetToDelimitedText,
	workbookSheetFromRows,
	splitWorkbookText,
} from '#universal/workbook-csv.ts'
import {
	createBlankWorkbookSheet,
	renameWorkbookSheet,
	uniqueWorkbookSheetName,
	cycleWorkbookReference,
	duplicateWorkbookSheet,
	fillWorkbookRange,
	extendWorkbookFill,
	repeatWorkbookInput,
	type WorkbookFillDirection,
	sortWorkbookRange,
	isWorkbookDateFormat,
	workbookDateEpoch,
	parseWorkbookFilterDate,
	workbookMillisecondsPerDay,
	randomizeWorkbookRange,
	trimWorkbookWhitespace,
	workbookCapitalizationSuggestions,
	convertWorkbookNumericText,
	clearWorkbookFormatting,
	removeWorkbookDuplicates,
	workbookDuplicateValue,
	workbookOutlierIndexes,
	workbookDataRegion,
	pasteWorkbookRange,
	workbookPasteDimensions,
	type WorkbookPasteMode,
	type WorkbookClipboard,
	workbookClipboardMimeType,
	workbookClipboardSchema,
	workbookPasteRepeats,
	workspaceWorkbookSchema,
	workbookCellNumber,
	workbookEnteredValue,
	workbookCellDate,
	workbookCellBoolean,
	workbookStockValues,
	workbookTimelineDate,
	validateWorkbookChartShape,
	workbookCellFormatting,
	workbookColorSchema,
	workbookFontFamilySchema,
	workbookFontSizeSchema,
	workbookTextRotationSchema,
	type WorkbookTextRotation,
	workbookFontFamilies,
	workbookFontFamilyCss,
	workbookRangeBorders,
	type WorkbookBorderPreset,
	type WorkbookDeleteLines,
	workbookNoteMaxLength,
	workbookLinkSchema,
	type WorkspaceWorkbook,
	parseWorkbookAddress,
	resolveWorkbookAddress,
	type WorkbookChart,
	type WorkbookPivot,
	type WorkbookFilterView,
	type WorkbookLineVisibility,
	type WorkbookLineGroup,
	type WorkbookLineGroupChange,
	type WorkbookMergeChange,
	resolveWorkbookMerges,
	workbookLineGroups,
	workbookHiddenLineIndexes,
	isWorkbookNumericFilter,
	isWorkbookDateFilter,
	workbookFilterPredicate,
	workbookCalendarDay,
	workbookDatePeriods,
	type WorkbookFilterCondition as FilterCondition,
	workbookFilterModes as filterModes,
	workbookFilterViewNameSchema,
	type WorkbookSortRule,
	type WorkbookConditionalFormat,
	workbookConditionalKinds,
	compareWorkbookConditionalRules,
	type WorkbookConditionalRulePlacement,
	workbookConditionMatches,
	workbookScalePosition,
	resolveWorkbookScaleBounds,
	type WorkbookDropdown,
	workbookDropdowns,
	workbookDropdownOptions,
	matchesWorkbookValidation,
	workbookValidationMessage,
	workbookValidationLabel,
	dropdownAt,
	type WorkbookNamedRange,
	resolveWorkbookNamedRange,
	workbookRangeNameSchema,
	type WorkbookCellFormat,
	type WorkbookCellAlignment,
	type WorkbookCellVerticalAlignment,
	type WorkbookCellUpdate,
	type WorkbookSheetMove,
	workbookRowBandFills,
	type WorkbookColumnResize,
	workbookColumnWidth,
	workbookRowHeight,
	type WorkbookRowResize,
} from '#universal/workspace-workbook.ts'
import { parseWorkbookRangeLink } from '#universal/workbook-range-link.ts'
import { fieldControlCss } from '../components/field-control-styles.ts'
import { visuallyHiddenCss } from '#universal/styles/style-primitives.ts'
import { spacing, colors } from '#universal/styles/tokens.ts'
import {
	ContextMenuSurface,
	type ContextAction,
} from '../components/context-menu-surface.tsx'
import { ControlTooltip } from '../components/control-tooltip.tsx'
import { CommandContext, PageCommands } from '../commands/context.tsx'
import { renderIcon } from '../components/icon.tsx'
import { Combobox } from '../components/combobox.tsx'
import { ModalDialog } from '../components/modal-dialog.tsx'
import {
	overlayItemCss,
	overlayPopupCss,
	overlayPositionerCss,
} from '../components/overlay-styles.ts'
import { Tab, TabList, TabPanel, Tabs } from '../components/tabs.tsx'
import { WorkbookNamedRangesDialog } from './workbook-named-ranges-dialog.tsx'
import { ShareIcon } from './public-share-actions.tsx'

import {
	WorkbookChartView,
	workbookChartTitle,
} from './workbook-chart-view.tsx'

import {
	WorkbookConditionalFormatDialog,
	conditionalFormatColors,
	workbookScaleFill,
} from './workbook-conditional-format-dialog.tsx'

import { WorkbookResizeHandle } from './workbook-resize-handle.tsx'
import { WorkbookColorMenu } from './workbook-color-menu.tsx'
import { WorkbookDropdownDialog } from './workbook-dropdown-dialog.tsx'

import { FileAnchorContext } from './file-anchor-context.ts'
import { FileAnchorMarker } from './file-anchor-markers.tsx'

import { WorkbookPrintDialog } from './workbook-print-dialog.tsx'
import { WorkbookRotatedText } from './workbook-rotated-text.tsx'
import { WorkbookSparklineView } from './workbook-sparkline.tsx'
import { WorkbookPivotDialog } from './workbook-pivot-dialog.tsx'

import { WorkbookColumnStats } from './workbook-column-stats.tsx'
import { WorkbookRemoveDuplicatesDialog } from './workbook-remove-duplicates-dialog.tsx'
import { WorkbookSortDialog } from './workbook-sort-dialog.tsx'

const formatOptions: Array<{
	value: WorkbookCellFormat | 'automatic'
	label: string
	shortcut?: 1 | 2 | 3 | 4 | 5 | 6
}> = [
	{ value: 'automatic', label: 'Automatic' },
	{ value: 'number', label: 'Number', shortcut: 1 },
	{ value: 'percent', label: 'Percent', shortcut: 5 },
	{ value: 'scientific', label: 'Scientific', shortcut: 6 },
	{ value: 'currency', label: 'Currency (USD)', shortcut: 4 },
	{ value: 'date', label: 'Date', shortcut: 3 },
	{ value: 'time', label: 'Time', shortcut: 2 },
	{ value: 'datetime', label: 'Date & time' },
	{ value: 'duration', label: 'Duration' },
	{ value: 'text', label: 'Plain text' },
]

const dateTimeFormatCodes = [
	'yyyy-mm-dd',
	'm/d/yyyy',
	'd mmm yyyy',
	'mmmm d, yyyy',
	'dddd, mmmm d, yyyy',
	'mmm yyyy',
	'h:mm AM/PM',
	'HH:mm:ss',
	'yyyy-mm-dd HH:mm',
	'mmm d, yyyy h:mm AM/PM',
	'[h]:mm:ss',
]

const exampleDateSerial =
	(Date.UTC(2026, 2, 14, 15, 4, 5) - workbookDateEpoch) /
	workbookMillisecondsPerDay

const summaryLabels = {
	sum: 'Sum',
	average: 'Average',
	minimum: 'Minimum',
	maximum: 'Maximum',
	count: 'Count',
	numericCount: 'Count numbers',
} as const

const summaryNumber = new Intl.NumberFormat('en-US', {
	maximumSignificantDigits: 12,
})

type FilterMode = keyof typeof filterModes
const defaultFilterCondition: FilterCondition = { mode: 'contains', query: '' }

const borderPresets = {
	all: 'All borders',
	outside: 'Outside borders',
	inside: 'Inside borders',
	horizontal: 'Horizontal borders',
	vertical: 'Vertical borders',
	top: 'Top border',
	right: 'Right border',
	bottom: 'Bottom border',
	left: 'Left border',
} satisfies Partial<Record<WorkbookBorderPreset, string>>

const borderShortcuts = [
	['Digit1', 'top', 'Top border'],
	['Digit2', 'right', 'Right border'],
	['Digit3', 'bottom', 'Bottom border'],
	['Digit4', 'left', 'Left border'],
	['Digit6', 'none', 'Clear borders'],
	['Digit7', 'outside', 'Outside borders'],
] as const

const alignmentShortcuts = [
	['L', 'left', 'Align left'],
	['E', 'center', 'Align center'],
	['R', 'right', 'Align right'],
] as const

const timestampActions = [
	{ format: 'date', label: 'Insert current date', modifiers: {}, keys: ';' },
	{
		format: 'time',
		label: 'Insert current time',
		modifiers: { shift: true },
		keys: 'Shift + ;',
	},
	{
		format: 'datetime',
		label: 'Insert current date and time',
		modifiers: { alt: true, shift: true },
		keys: 'Alt / Option + Shift + ;',
	},
] as const

const importSeparators = [
	{ id: 'auto', label: 'Detect automatically' },
	{ id: 'comma', label: 'Comma' },
	{ id: 'tab', label: 'Tab' },
	{ id: 'semicolon', label: 'Semicolon' },
	{ id: 'custom', label: 'Custom separator' },
] as const

const borderOffsets = {
	top: '0 1px',
	right: '-1px 0',
	bottom: '0 -1px',
	left: '1px 0',
}

function WorkbookCurrencyDialog(props: {
	onApply: (code: string) => void
	onClose: () => void
}) {
	const id = useId()
	const [currency, setCurrency] = useState('USD')
	const options = useMemo(() => {
		const labels = new Intl.DisplayNames('en-US', { type: 'currency' })
		return Intl.supportedValuesOf('currency').map((id) => ({
			id,
			label: labels.of(id) + ' · ' + id,
			keywords: [id],
		}))
	}, [])
	return (
		<ModalDialog label="Currency format" onClose={props.onClose} width={380}>
			<form
				onSubmit={(event) => {
					event.preventDefault()
					props.onApply(workbookCurrencyFormatCode(currency))
				}}
			>
				<Combobox
					id={id}
					label="Currency"
					value={currency}
					options={options}
					onChange={setCurrency}
				/>
				<div
					{...css({
						'--display': 'flex',
						'--justify-content': 'flex-end',
						'--margin-top': `calc(${spacing.xs} * 12 / 4)`,
					})}
				>
					<Button type="submit" variant="primary" size="sm">
						Apply
					</Button>
				</div>
			</form>
		</ModalDialog>
	)
}

const rangeFunctions = {
	SUM: 'Sum',
	AVERAGE: 'Average',
	COUNT: 'Count numbers',
	MIN: 'Minimum',
	MAX: 'Maximum',
}

const arrowOffsets = {
	ArrowUp: [-1, 0],
	ArrowDown: [1, 0],
	ArrowLeft: [0, -1],
	ArrowRight: [0, 1],
} as const

const sheetButtonCss: TokenamiProperties = {
	'--display': 'inline-grid',
	'--place-items': 'center',
	'--width': '32px',
	'--height': '32px',
	'--min-height': '32px',
	'--padding': 0,
	'--flex-shrink': 0,
	'--box-shadow': 'none',
}

const sheetTrigger = getButtonCss({ variant: 'ghost' }, css(sheetButtonCss))

function sheetName(name: string) {
	return name.trim().slice(0, 100) || 'Imported sheet'
}

type WorkbookSelection = {
	sheetId: string
	anchor: [row: number, column: number]
	end: [row: number, column: number]
	active?: [row: number, column: number]
}

type WorkbookSelectionSnapshot = {
	range: WorkbookSelection
	rows: ReadonlyArray<string>
	columns: ReadonlyArray<string>
}

function resolveWorkbookSelection(
	snapshot: WorkbookSelectionSnapshot | undefined,
	sheet: WorkspaceWorkbook['sheets'][number],
) {
	if (!snapshot) return
	const { range, rows, columns } = snapshot
	if (rows === sheet.rows && columns === sheet.columns) return range
	const resolveAxis = (
		previous: ReadonlyArray<string>,
		next: ReadonlyArray<string>,
		anchor: number,
		end: number,
		active: number,
	) => {
		const indexes = new Map(next.map((id, index) => [id, index]))
		const mapped = (index: number) => indexes.get(previous[index] ?? '')
		const low = Math.min(anchor, end)
		const high = Math.max(anchor, end)
		let first = Infinity
		let last = -1
		for (let index = low; index <= high; index++) {
			const surviving = mapped(index)
			if (surviving === undefined) continue
			first = Math.min(first, surviving)
			last = Math.max(last, surviving)
		}
		if (last < 0) {
			let nearest: number | undefined
			for (
				let index = high + 1;
				index < previous.length && nearest === undefined;
				index++
			)
				nearest = mapped(index)
			for (let index = low - 1; index >= 0 && nearest === undefined; index--)
				nearest = mapped(index)
			first = last = nearest ?? 0
		} else if (
			previous.length > 1 &&
			low === 0 &&
			high === previous.length - 1
		) {
			first = 0
			last = next.length - 1
		}
		return {
			anchor: anchor <= end ? first : last,
			end: anchor <= end ? last : first,
			active: mapped(active) ?? (anchor <= end ? last : first),
		}
	}
	const active = range.active ?? range.end
	const row = resolveAxis(
		rows,
		sheet.rows,
		range.anchor[0],
		range.end[0],
		active[0],
	)
	const column = resolveAxis(
		columns,
		sheet.columns,
		range.anchor[1],
		range.end[1],
		active[1],
	)
	return {
		sheetId: range.sheetId,
		anchor: [row.anchor, column.anchor],
		end: [row.end, column.end],
		active: [row.active, column.active],
	} satisfies WorkbookSelection
}

type WorkbookFindMatch = { sheetId: string; row: number; column: number }

function savedWorkbookFilter(
	sheet: WorkspaceWorkbook['sheets'][number],
	view: WorkbookFilterView,
) {
	const top = sheet.rows.indexOf(view.firstRow)
	const bottom = sheet.rows.indexOf(view.lastRow)
	const left = sheet.columns.indexOf(view.firstColumn)
	const right = sheet.columns.indexOf(view.lastColumn)
	if (top < 0 || left < 0 || bottom < top || right < left) return
	const conditions = Object.fromEntries(
		Object.entries(view.conditions).flatMap(([column, condition]) => {
			const index = sheet.columns.indexOf(column)
			return index >= left && index <= right ? [[index, condition]] : []
		}),
	)
	return {
		top,
		bottom,
		left,
		right,
		column: left,
		conditions,
		header: view.header,
		viewId: view.id,
	}
}

function readClipboardColor(value: string) {
	const rgb = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/.exec(value)
	if (rgb) {
		const channels = rgb.slice(1).map(Number)
		if (channels.every((channel) => channel <= 255))
			return (
				'#' +
				channels
					.map((channel) => channel.toString(16).padStart(2, '0'))
					.join('')
			)
	}
	return workbookColorSchema.safeParse(value).data
}

function readClipboardCellStyle(
	cell: HTMLTableCellElement,
): Omit<NonNullable<WorkbookClipboard['rows'][number][number]>, 'input'> {
	const style = cell.style
	const { textAlign, verticalAlign, textDecorationLine, whiteSpace } = style
	const size = /^(\d+(?:\.\d+)?)(pt|px)$/.exec(style.fontSize)
	const fontSize = size
		? workbookFontSizeSchema.safeParse(
				Number(size[1]) * (size[2] === 'px' ? 0.75 : 1),
			).data
		: undefined
	const fontFamily = workbookFontFamilySchema.safeParse(
		style.fontFamily
			.split(',')[0]
			?.trim()
			.replace(/^["']|["']$/g, ''),
	).data
	const textColor = readClipboardColor(style.color)
	const fillColor = readClipboardColor(style.backgroundColor)
	return {
		...(textAlign === 'left' || textAlign === 'right' || textAlign === 'center'
			? { alignment: textAlign }
			: {}),
		...(verticalAlign === 'top' ||
		verticalAlign === 'bottom' ||
		verticalAlign === 'middle'
			? {
					verticalAlignment:
						verticalAlign === 'middle' ? ('center' as const) : verticalAlign,
				}
			: {}),
		...(fontSize && { fontSize }),
		...(fontFamily && { fontFamily }),
		...(textColor && { textColor }),
		...(fillColor && { fillColor }),
		...((style.fontWeight === 'bold' ||
			Number(style.fontWeight) >= 700 ||
			cell.querySelector('b,strong')) && { bold: true as const }),
		...((style.fontStyle === 'italic' || cell.querySelector('i,em')) && {
			italic: true as const,
		}),
		...((textDecorationLine.includes('underline') ||
			cell.querySelector('u')) && { underline: true as const }),
		...((textDecorationLine.includes('line-through') ||
			cell.querySelector('s,strike,del')) && { strikethrough: true as const }),
		...((whiteSpace === 'pre-wrap' || whiteSpace === 'break-spaces') && {
			wrap: true as const,
		}),
	}
}

function readWorkbookClipboardHtml(html: string) {
	if (!html || html.length > 2_000_000) return
	const fragment = document.createElement('template')
	fragment.innerHTML = html
	const table = fragment.content.querySelector('table')
	if (!table) return
	const raw = table.getAttribute('data-kody-workbook')
	if (raw) return raw
	const tableRows = Array.from(table.rows)
	if (!tableRows.length || tableRows.length > 1000) return
	type Clipboard = z.infer<typeof workbookClipboardSchema>
	const rows: Array<Array<Clipboard['rows'][number][number] | undefined>> =
		tableRows.map(() => [])
	const merges: NonNullable<Clipboard['merges']> = []
	let width = 0
	let inputLength = 0
	let hasFormatting = false
	for (const [top, row] of tableRows.entries()) {
		let left = 0
		for (const cell of row.cells) {
			while (rows[top]![left] !== undefined) left++
			const right = left + cell.colSpan - 1
			if (right >= 100 || (right + 1) * tableRows.length > 10000) return
			let bottom = top
			while (
				bottom + 1 < tableRows.length &&
				(!cell.rowSpan || bottom - top + 1 < cell.rowSpan) &&
				tableRows[bottom + 1]!.parentElement === row.parentElement
			)
				bottom++
			for (let y = top; y <= bottom; y++)
				for (let x = left; x <= right; x++) {
					if (rows[y]![x] !== undefined) return
					rows[y]![x] = null
				}
			const input = cell.textContent ?? ''
			const formatting = readClipboardCellStyle(cell)
			hasFormatting ||= Object.keys(formatting).length > 0
			inputLength += input.length
			if (inputLength > 262144) return
			rows[top]![left] = {
				...formatting,
				input,
				...(input.startsWith('=') || isWorkbookIdentifierText(input)
					? { format: 'text' }
					: {}),
			}
			if (top !== bottom || left !== right)
				merges.push({ top, bottom, left, right })
			width = Math.max(width, right + 1)
			left = right + 1
		}
	}
	if (!merges.length && !hasFormatting) return
	return JSON.stringify({
		version: 1,
		row: 0,
		column: 0,
		merges,
		rows: rows.map((row) =>
			Array.from({ length: width }, (_, column) => row[column] ?? null),
		),
	} satisfies Clipboard)
}

export function WorkspaceWorkbookGrid(
	props: React.ComponentProps<typeof WorkbookGrid>,
) {
	const scope = useId()
	return (
		<HotkeysProvider scope={'workbook-' + scope}>
			<WorkbookGrid {...props} />
		</HotkeysProvider>
	)
}

function WorkbookFindHotkeys({
	target,
	onClose,
}: {
	target: React.RefObject<HTMLDivElement | null>
	onClose: () => void
}) {
	useHotkeys([{ hotkey: 'Escape', callback: onClose }], {
		target,
		capture: true,
		ignoreInputs: false,
		stopPropagation: true,
	})
	return null
}

type WorkbookFormulaValues = Awaited<
	ReturnType<typeof import('#universal/workbook-formulas.ts').calculateWorkbook>
>
type WorkbookNumberFormatter = (typeof import('@univerjs/core'))['numfmt']

function workbookCellValues(
	currentSheet: WorkspaceWorkbook['sheets'][number] | undefined,
	computed: WorkbookFormulaValues | undefined,
	numberFormatter: WorkbookNumberFormatter | undefined,
) {
	const numbers = new Map<string, number | undefined>()
	const text = new Map<string, string>()
	const cellNumber = (key: string) => {
		if (!currentSheet) return undefined
		const cell = currentSheet.cells[key]
		if (!cell && !computed) return undefined
		if (!numbers.has(key))
			numbers.set(
				key,
				computed?.number(currentSheet.id, key) ?? workbookCellNumber(cell),
			)
		return numbers.get(key)
	}
	function cellDate(key: string, includeTime?: boolean) {
		const cell = currentSheet?.cells[key]
		return workbookCellDate(
			cell,
			cellNumber(key),
			cell?.format ?? (currentSheet && computed?.format(currentSheet.id, key)),
			includeTime,
		)
	}
	function display(key: string) {
		if (!currentSheet) return ''
		const cell = currentSheet.cells[key]
		if (!cell && !computed) return ''
		const previous = text.get(key)
		if (previous !== undefined) return previous
		const value = computed?.(currentSheet.id, key) ?? cell?.input ?? ''
		const format = cell?.format ?? computed?.format(currentSheet.id, key)
		const code =
			cell?.numberFormatCode ??
			(!cell?.format ? computed?.numberFormat(currentSheet.id, key) : undefined)
		const formatted = formatWorkbookValue(
			value,
			format,
			format || code ? cellNumber(key) : undefined,
			code,
			numberFormatter?.format ?? computed?.formatCode,
		)
		text.set(key, formatted)
		return formatted
	}
	return { cellNumber, cellDate, display }
}

function workbookConditionalStyle(
	sheet: WorkspaceWorkbook['sheets'][number],
	orderedRules: Array<WorkbookConditionalFormat>,
	{ cellNumber, cellDate, display }: ReturnType<typeof workbookCellValues>,
	computed: WorkbookFormulaValues | undefined,
	palette: Record<
		keyof typeof conditionalFormatColors,
		string
	> = conditionalFormatColors,
	background: string = colors.background,
) {
	const conditionBounds = (rule: WorkbookConditionalFormat) => ({
		top: sheet.rows.indexOf(rule.firstRow),
		bottom: sheet.rows.indexOf(rule.lastRow),
		left: sheet.columns.indexOf(rule.firstColumn),
		right: sheet.columns.indexOf(rule.lastColumn),
	})
	const rules = orderedRules.flatMap<
		ReturnType<typeof conditionBounds> & {
			rule: WorkbookConditionalFormat
			scale?: ReturnType<typeof resolveWorkbookScaleBounds>
		}
	>((rule) => {
		const bounds = conditionBounds(rule)
		if (bounds.top < 0 || bounds.left < 0) return []
		if (rule.kind !== 'scale') return [{ rule, ...bounds, scale: undefined }]
		const values: Array<number> = []
		const columns = sheet.columns.slice(bounds.left, bounds.right + 1)
		for (const row of sheet.rows.slice(bounds.top, bounds.bottom + 1))
			for (const column of columns) {
				const number = cellNumber(row + ':' + column)
				if (number !== undefined) values.push(number)
			}
		const scale = resolveWorkbookScaleBounds(values, rule)
		return scale ? [{ rule, ...bounds, scale }] : []
	})
	const ruleColor = (color: WorkbookConditionalFormat['color']) =>
		palette[color as keyof typeof palette] ?? color

	function conditionalStyle(row: number, column: number, key: string) {
		for (const { top, bottom, left, right, rule, scale } of rules) {
			if (rule.kind === 'bandedRows') continue
			if (row < top || row > bottom || column < left || column > right) continue
			const lowColor = ruleColor(rule.color)
			if (scale) {
				const value = cellNumber(key)
				if (value === undefined) continue
				const position = workbookScalePosition(
					value,
					scale.minimum,
					scale.maximum,
					scale.midpoint,
				)
				const highColor = ruleColor(rule.upperColor ?? 'green')
				const middle = rule.midpointColor && ruleColor(rule.midpointColor)
				const start = middle && position > 50 ? middle : lowColor
				const end = middle && position <= 50 ? middle : highColor
				const fraction = middle
					? position <= 50
						? position * 2
						: (position - 50) * 2
					: position
				const fill = `color-mix(in srgb, ${start}, ${end} ${fraction}%)`
				return {
					fill: workbookScaleFill(fill, background),
					fillLabel: `Color scale · ${Number(position.toFixed(2))}%`,
				}
			}
			const cell = sheet.cells[key]
			if (
				rule.kind === 'formula'
					? computed?.conditionalMatch(sheet.id, rule.id, key)
					: workbookConditionMatches(rule, {
							blank:
								!cell?.input &&
								!cell?.checkbox &&
								!computed?.spillOrigin(sheet.id, key),
							text: () => display(key),
							number: () => cellNumber(key),
							date: () => cellDate(key),
						})
			)
				return {
					fill: rule.hideFill
						? undefined
						: rule.color.startsWith('#')
							? lowColor
							: `color-mix(in srgb, ${lowColor} 22%, ${background})`,
					bold: rule.bold,
					italic: rule.italic,
					underline: rule.underline,
					strikethrough: rule.strikethrough,
					textColor: rule.textColor,
					fillLabel: rule.hideFill ? undefined : 'Conditional ' + rule.color,
				}
		}
		return undefined
	}
	return conditionalStyle
}

function workbookFormattedCellColor(
	source: WorkspaceWorkbook['sheets'][number],
	key: string,
	computed: WorkbookFormulaValues | undefined,
	numberFormatter: WorkbookNumberFormatter | undefined,
) {
	const cell = source.cells[key]
	if (!cell?.numberFormatCode || !numberFormatter) return undefined
	return workbookNumberFormatColor(
		cell.numberFormatCode,
		computed?.number(source.id, key) ??
			workbookCellNumber(cell) ??
			computed?.(source.id, key) ??
			cell.input,
		cell.format,
		numberFormatter.formatColor,
	)
}

function workbookFilterColors(
	sheet: WorkspaceWorkbook['sheets'][number],
	conditionalStyle: ReturnType<typeof workbookConditionalStyle>,
	computed: WorkbookFormulaValues | undefined,
	numberFormatter: WorkbookNumberFormatter | undefined,
) {
	const bandFill = workbookRowBandFills(sheet)
	function filterCellColor(
		key: string,
		mode: 'fillColor' | 'textColor',
		row: number,
		column: number,
	) {
		const cell = sheet.cells[key]
		if (mode === 'fillColor') {
			const conditional = conditionalStyle(row, column, key)
			if (conditional?.fill)
				return { color: conditional.fill, label: conditional.fillLabel! }
		}
		const color =
			(mode === 'textColor'
				? (conditionalStyle(row, column, key)?.textColor ??
					workbookFormattedCellColor(sheet, key, computed, numberFormatter))
				: undefined) ??
			cell?.[mode] ??
			(mode === 'fillColor' ? bandFill(row, column) : undefined)
		return color
			? { color, label: color.toUpperCase() }
			: {
					color: 'none',
					label: mode === 'fillColor' ? 'No fill' : 'Default text color',
				}
	}
	return filterCellColor
}

type WorkbookCellDraft = {
	key: string
	input?: string
	initialInput?: string
	caret?: number
}

// Formula hints depend on each edit. For plain text only the first change
// affects the grid. Keep subsequent keystrokes in the focused input and
// read its current value when committing, including for IME composition.
function WorkbookCellInput({
	draft,
	onChange,
	value,
	...props
}: React.ComponentProps<typeof Input> & { draft?: WorkbookCellDraft }) {
	const [buffer, setBuffer] = useState<{
		draft: WorkbookCellDraft
		value: string
	}>()
	return (
		<Input
			{...props}
			value={buffer && buffer.draft === draft ? buffer.value : value}
			onChange={(event) => {
				const text = event.currentTarget.value
				if (
					draft?.input !== undefined &&
					!draft.input.startsWith('=') &&
					!text.startsWith('=')
				) {
					setBuffer({ draft, value: text })
				} else onChange?.(event)
			}}
		/>
	)
}

function WorkbookGrid(props: {
	name: string
	content: string
	filterViewId?: string
	rangeLink?: string
	sheetLink?: string
	sheetCopyDestinations?: Array<{ id: string; label: string }>
	onCopySheetToExistingWorkbook?: (
		destination: string,
		content: WorkspaceWorkbook,
	) => Promise<void>
	onCopySheetToWorkbook?: (
		name: string,
		content: WorkspaceWorkbook,
	) => Promise<boolean>
	workbookHref?: string
	embedded?: boolean
	fill?: boolean
	history?: {
		canUndo: boolean
		canRedo: boolean
		undo: () => void
		redo: () => void
	}
	onPasteDropdowns?: (sheetId: string, rules: Array<WorkbookDropdown>) => void
	onDropdownChange?: (
		sheetId: string,
		id: string,
		rule: WorkbookDropdown | null,
	) => void
	onPasteConditionalFormats?: (
		sheetId: string,
		rules: Array<WorkbookConditionalFormat>,
	) => void
	onConditionalFormat?: (
		sheetId: string,
		id: string,
		rule: WorkbookConditionalFormat | null,
		placement?: WorkbookConditionalRulePlacement,
	) => void
	onNameRange?: (range: WorkbookNamedRange) => void
	onChangeNamedRange?: (
		name: string,
		range: Omit<WorkbookNamedRange, 'name'> | null,
	) => void
	onFilterViewChange?: (
		sheetId: string,
		viewId: string,
		view: WorkbookFilterView | null,
	) => void
	onPivotChange?: (
		sheetId: string,
		id: string,
		pivot: WorkbookPivot | null,
	) => void
	onChartChange?: (
		sheetId: string,
		chartId: string,
		chart: WorkbookChart | null,
	) => void
	onDeleteLines?: (change: WorkbookDeleteLines) => Promise<void>
	onInsertLines?: (
		sheetId: string,
		axis: 'rows' | 'columns',
		count: number,
		beforeId?: string,
	) => Promise<void>
	onAppendLine?: (
		sheetId: string,
		axis: 'rows' | 'columns',
		count?: number,
	) => void
	onFreeze?: (sheetId: string, axis: 'row' | 'column', count: number) => void
	onDeleteSheet?: (sheetId: string) => Promise<void>
	onRenameSheet?: (sheetId: string, name: string) => Promise<void>
	onMoveSheet?: (move: WorkbookSheetMove) => void
	onSheetTabColor?: (sheetId: string, color: string | null) => void
	onSheetVisibility?: (sheetId: string, hidden: boolean) => void
	onGridlinesChange?: (sheetId: string, visible: boolean) => void
	onColumnResize?: (changes: Array<WorkbookColumnResize>) => void
	onRowResize?: (changes: Array<WorkbookRowResize>) => void
	onLineVisibility?: (change: WorkbookLineVisibility) => void
	onLineGroup?: (change: WorkbookLineGroupChange) => void
	onMergesChange?: (change: WorkbookMergeChange) => void
	onAddSheets?: (
		sheets: WorkspaceWorkbook['sheets'],
		namedRanges?: Array<WorkbookNamedRange>,
		afterSheetId?: string,
	) => void
	onCellsChange?: (sheetId: string, cells: Array<WorkbookCellUpdate>) => void
	onMoveRange?: (move: WorkbookCellRangeMove) => Promise<void>
	onPasteRange?: (paste: WorkbookRangePaste) => void
	onImportData?: (data: WorkbookDataImport) => void
	onCellBatchesChange?: (batches: Array<WorkbookCellBatch>) => void
}) {
	const [selected, setSelected] = useState(props.sheetLink)
	const appliedSheetLink = useRef(props.sheetLink)
	useLayoutMeasure(() => {
		if (appliedSheetLink.current === props.sheetLink) return
		appliedSheetLink.current = props.sheetLink
		if (props.sheetLink) setSelected(props.sheetLink)
	}, [props.sheetLink])
	const [columnResizePreview, setColumnResizePreview] = useState<{
		ids: Set<string>
		width: number
	}>()

	const [rowResizePreview, setRowResizePreview] = useState<{
		ids: Set<string>
		height: number
	}>()
	const [resizeDraft, setResizeDraft] = useState<{
		sheetId: string
		axis: 'row' | 'column'
		ids: Array<string>
		label: string
		size: string
	}>()

	const [renameDraft, setRenameDraft] = useState<{
		id: string
		name: string
	}>()
	const [renaming, setRenaming] = useState(false)
	const [activeChartId, setActiveChartId] = useState<string>()
	const [printOpen, setPrintOpen] = useState(false)
	const [pivotDraft, setPivotDraft] = useState<WorkbookPivot>()
	const [advancedSort, setAdvancedSort] = useState(false)
	const [splitText, setSplitText] = useState(false)
	const [customSeparator, setCustomSeparator] = useState('')
	const [separatorError, setSeparatorError] = useState('')
	const [duplicatesRange, setDuplicatesRange] = useState<
		ReturnType<typeof workbookDataRegion> & {
			sheetId: string
			initialColumn?: string
		}
	>()
	const [multilineDraft, setMultilineDraft] = useState<{
		sheetId: string
		key: string
		address: string
		input: string
	}>()
	const multilineCaret = useRef<number | undefined>(undefined)
	const focusMultilineInput = useCallback(
		(element: HTMLTextAreaElement | null) => {
			if (!element || multilineCaret.current === undefined) return
			element.focus()
			element.setSelectionRange(multilineCaret.current, multilineCaret.current)
			multilineCaret.current = undefined
		},
		[],
	)

	const [cellDateDraft, setCellDateDraft] = useState<{
		sheetId: string
		key: string
		address: string
		value: string
	}>()

	const [noteDraft, setNoteDraft] = useState<{
		sheetId: string
		key: string
		address: string
		text: string
	}>()
	const [linkDraft, setLinkDraft] = useState<{
		sheetId: string
		key: string
		address: string
		url: string
	}>()

	const [condition, setCondition] = useState<WorkbookConditionalFormat>()
	const [dropdownDraft, setDropdownDraft] = useState<WorkbookDropdown>()
	const [draft, setDraft] = useState<WorkbookCellDraft>()
	const editingInput = useRef<HTMLInputElement>(null)
	const cellFormulaCaret = useRef<
		{ editor: HTMLInputElement; end: number } | undefined
	>(undefined)
	useLayoutMeasure(() => {
		const caret = cellFormulaCaret.current
		if (!caret) return
		cellFormulaCaret.current = undefined
		if (document.activeElement === caret.editor)
			caret.editor.setSelectionRange(caret.end, caret.end)
	}, [draft])
	const [formulaDraft, setFormulaDraft] = useState<{
		sheetId: string
		key: string
		input: string
		reference?: {
			sheetId: string
			start: number
			end: number
			anchor: [number, number]
			target: [number, number]
		}
	}>()
	const [formulaFunctions, setFormulaFunctions] = useState<Array<string>>([])
	const [formulaArguments, setFormulaArguments] = useState<
		Record<string, string>
	>({})
	const [suggestFunctions, setSuggestFunctions] = useState(false)
	const highlightedFunction = useRef<string | undefined>(undefined)
	const [formulaSuggestionCaret, setFormulaSuggestionCaret] = useState<number>()
	const [formulaHintCaret, setFormulaHintCaret] = useState<number>()
	const [formulaHelpVisible, setFormulaHelpVisible] = useState(true)
	const formulaEdit = useRef<{ length: number; end: number } | undefined>(
		undefined,
	)
	const formulaValue = formulaDraft?.input ?? ''
	const formulaStart = formulaSuggestionCaret ?? formulaValue.length
	const beforeCaret = formulaValue.slice(0, formulaStart)
	const formulaToken = formulaValue.startsWith('=')
		? /(?:^=|[=(,+*/^<>&:;-])\s*([a-z][a-z_.0-9]*)$/i.exec(beforeCaret)
		: null
	const formulaPrefix = formulaToken
		? beforeCaret.slice(0, -formulaToken[1]!.length)
		: ''
	const formulaSuffix = formulaValue
		.slice(formulaStart)
		.replace(/^[a-z_.0-9]*/i, '')
	const existingOpenParen = /^\s*\(/.exec(formulaSuffix)?.[0]
	const insideQuotedFormulaText = /["']/.test(
		formulaPrefix.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'/g, ''),
	)
	const functionPrefix =
		!insideQuotedFormulaText && formulaToken?.[1]?.toUpperCase()
	const functionMatches = functionPrefix
		? formulaFunctions
				.filter((name) => name.startsWith(functionPrefix))
				.slice(0, 10)
		: []
	const cellFormula = draft?.input ?? draft?.initialInput ?? ''
	const activeFormula = workbookFormulaAtCaret(
		formulaDraft
			? formulaValue.slice(0, formulaHintCaret ?? formulaStart)
			: cellFormula.slice(0, draft?.caret ?? cellFormula.length),
	)
	const activeArguments =
		activeFormula?.name && formulaArguments[activeFormula.name]
	const showFormulaArguments =
		formulaHelpVisible &&
		activeFormula?.name &&
		activeArguments !== undefined &&
		!(suggestFunctions && functionMatches.length > 0)
	const formulaArgumentsId = useId()
	const needsFormulaFunctions = Boolean(
		(functionPrefix || activeFormula) && !formulaFunctions.length,
	)
	useResourceLifetime(() => {
		if (!needsFormulaFunctions) return () => {}
		let active = true
		void Promise.all([
			import('@univerjs/engine-formula'),
			import('#universal/workbook-formulas.ts'),
		]).then(
			([engine, { workbookExtraFormulaNames }]) => {
				if (!active) return
				const implementations = [
					...engine.functionMath,
					...engine.functionStatistical,
					...engine.functionText,
					...engine.functionLogical,
					...engine.functionLookup,
					...engine.functionDate,
					...engine.functionArray,
					...engine.functionDatabase,
					...engine.functionFinancial,
					...engine.functionEngineering,
					...engine.functionInformation,
					...engine.functionCompatibility,
				]
				setFormulaArguments(getWorkbookFormulaArguments(engine.FUNCTION_LIST))
				setFormulaFunctions(
					[
						...new Set([
							...workbookExtraFormulaNames,
							...implementations
								.flat()
								.filter((value) => typeof value === 'string'),
						]),
					].sort(),
				)
			},
			() => {},
		)
		return () => {
			active = false
		}
	}, [needsFormulaFunctions])

	const formulaInput = useRef<HTMLInputElement>(null)
	const formulaTabSwitch = useRef<
		{ sheetId: string; start: number | null; end: number | null } | undefined
	>(undefined)
	const formulaCaret = useRef<number | undefined>(undefined)
	useLayoutMeasure(() => {
		const end = formulaCaret.current ?? formulaDraft?.reference?.end
		formulaCaret.current = undefined
		if (end !== undefined && document.activeElement === formulaInput.current)
			formulaInput.current?.setSelectionRange(end, end)
	}, [formulaDraft])
	const [sheetSelections, setSheetSelections] = useState<
		Record<string, WorkbookSelectionSnapshot | undefined>
	>({})
	const importInput = useRef<HTMLInputElement>(null)
	const importRangeInput = useRef<HTMLInputElement>(null)
	const importSeparatorId = useId()
	const importPlacementId = useId()
	const [importRangeDraft, setImportRangeDraft] = useState<{
		name: string
		sheetName: string
		address: string
		placement: WorkbookDataImport['placement'] | 'new-sheet'
		text: string
		sheetId: string
		rowId: string
		columnId: string
		separator: (typeof importSeparators)[number]['id']
		customSeparator: string
		plainText: boolean
	}>()
	const {
		text: importText,
		separator: importSeparator,
		customSeparator: importCustomSeparator,
	} = importRangeDraft ?? {}
	const importPreview = useMemo(() => {
		if (importText === undefined) return
		try {
			const rows =
				importSeparator === 'custom'
					? parseDelimitedPreview(importText, importCustomSeparator ?? '')
					: readWorkbookDelimitedRows(importText, importSeparator)
			if (!rows) return { error: 'Check the separator and quoted fields.' }
			if (!rows.length) return { error: 'This file contains no rows.' }
			return {
				rows,
				columns: rows.reduce((max, row) => Math.max(max, row.length), 0),
			}
		} catch (error) {
			return {
				error:
					error instanceof Error
						? error.message
						: 'Could not read the data file.',
			}
		}
	}, [importText, importSeparator, importCustomSeparator])

	const [cutRange, setCutRange] = useState<
		Omit<WorkbookCellRangeMove, 'to'> & { token: string }
	>()
	const dragMove = useRef<Omit<WorkbookCellRangeMove, 'to'> | undefined>(
		undefined,
	)
	const dragFill = useRef<
		| {
				sheetId: string
				source: Parameters<typeof extendWorkbookFill>[1]
		  }
		| undefined
	>(undefined)
	const dragPointer = useRef<
		| {
				clientX: number
				clientY: number
				sheetId: string
				update: () => void
		  }
		| undefined
	>(undefined)
	const dragScrollFrame = useRef<number | undefined>(undefined)
	useResourceLifetime(
		() => () => {
			if (dragScrollFrame.current !== undefined)
				cancelAnimationFrame(dragScrollFrame.current)
		},
		[],
	)
	const [moveTarget, setMoveTarget] = useState<{
		row: number
		column: number
		height: number
		width: number
	}>()
	const movingCut = useRef(false)
	const [copiedFormatting, setCopiedFormatting] = useState<
		Array<Array<ReturnType<typeof workbookCellFormatting>>> | undefined
	>()
	const [paintMode, setPaintMode] = useState<'once' | 'repeat'>()
	const paintAnchor = useRef<[number, number] | undefined>(undefined)
	const selectionPointer = useRef<
		| {
				id: number
				sheetId: string
				anchor: [number, number]
				end?: [number, number]
		  }
		| undefined
	>(undefined)
	const [statsColumn, setStatsColumn] = useState<string>()
	const statsFinalFocus = useRef<HTMLElement>(null)
	const [summaryKind, setSummaryKind] =
		useState<keyof typeof summaryLabels>('sum')
	const tableRef = useRef<HTMLTableElement>(null)
	const [reveal, setReveal] = useState<{
		sheetId: string
		row: number
		column: number
	}>()
	const sheetScroller = useRef<HTMLDivElement>(null)
	const sheetScrollPositions = useRef(
		new Map<string, { left: number; top: number }>(),
	)
	const filterInput = useRef<HTMLInputElement>(null)
	const bindFilterInput = useCallback((element: HTMLInputElement | null) => {
		filterInput.current = element
		element?.focus()
	}, [])
	const filterButton = useRef<HTMLButtonElement>(null)
	const filterConditionButton = useRef<HTMLButtonElement>(null)
	const [filters, setFilters] = useState<
		Record<
			string,
			{
				top: number
				bottom: number
				left: number
				right: number
				column: number
				conditions: Partial<Record<number, FilterCondition>>
				viewId?: string
				header: boolean
			}
		>
	>({})

	const [sheetCopy, setSheetCopy] = useState<{
		id: string
		name: string
		destination?: string
		destinationDirty?: true
		error?: string
	}>()
	const [copyingSheet, setCopyingSheet] = useState(false)
	const [sparklineDraft, setSparklineDraft] = useState<{
		source: string
		destination: string
		kind: string
		empty: string
		error?: string
	}>()
	const [lineGroupsOpen, setLineGroupsOpen] = useState(false)
	const [filterViewDraft, setFilterViewDraft] = useState<{
		id?: string
		name: string
		address: string
		header: boolean
		error?: string
	}>()
	const findInput = useRef<HTMLInputElement>(null)
	const findButton = useRef<HTMLButtonElement>(null)
	const [findOpen, setFindOpen] = useState(false)
	const [findAcrossSheets, setFindAcrossSheets] = useState(false)
	const pendingFindReveal = useRef<WorkbookFindMatch | undefined>(undefined)
	useLayoutMeasure(() => {
		const match = pendingFindReveal.current
		if (!match || match.sheetId !== selected) return
		pendingFindReveal.current = undefined
		tableRef.current?.tBodies[0]?.rows[match.row]?.cells[
			match.column + 1
		]?.scrollIntoView({
			block: 'nearest',
			inline: 'nearest',
		})
	}, [selected])

	const [shortcutsOpen, setShortcutsOpen] = useState(false)
	const [compactControls, setCompactControls] = useState(false)
	const commandMenu = useContext(CommandContext)
	const workbookToolsScope = useId()
	const openWorkbookTools = () =>
		commandMenu?.openScoped(workbookToolsScope, 'Workbook tools')
	const [findQuery, setFindQuery] = useState('')
	const [matchCase, setMatchCase] = useState(false)
	const [findRegex, setFindRegex] = useState(false)
	const [findRegexFailed, setFindRegexFailed] = useState(false)
	const [regexEngine, setRegexEngine] =
		useState<(typeof import('re2js'))['RE2JS']>()
	useResourceLifetime(() => {
		if (!findRegex || regexEngine) return () => {}
		let active = true
		void import('re2js').then(
			({ RE2JS }) => {
				if (active) setRegexEngine(() => RE2JS)
			},
			() => {
				if (active) setFindRegexFailed(true)
			},
		)
		return () => {
			active = false
		}
	}, [findRegex, regexEngine])

	const [includeFormulas, setIncludeFormulas] = useState(false)
	const [findRange, setFindRange] = useState<{
		sheetId: string
		firstRow: string
		lastRow: string
		firstColumn: string
		lastColumn: string
	}>()
	const [findRangeDraft, setFindRangeDraft] = useState<string>()
	const [showFormulas, setShowFormulas] = useState(false)
	const [appendDraft, setAppendDraft] = useState<{
		axis: 'rows' | 'columns'
		count: string
	}>()
	const [matchEntireCell, setMatchEntireCell] = useState(false)
	const [replaceOpen, setReplaceOpen] = useState(false)
	const [replacement, setReplacement] = useState('')
	const [findIndex, setFindIndex] = useState(0)
	const workbookSurface = useRef<HTMLDivElement>(null)
	const workbookActions = useRef<HTMLDivElement>(null)
	const compactControlsButton = useRef<HTMLButtonElement>(null)
	const findSurface = useRef<HTMLDivElement>(null)
	const findScope = useId()
	const editorScope = useId()
	const addressInput = useRef<HTMLInputElement>(null)
	const sortButton = useRef<HTMLButtonElement>(null)
	const sheetListButton = useRef<HTMLButtonElement>(null)
	const draggedSheet = useRef<string | undefined>(undefined)
	const [sheetDrop, setSheetDrop] = useState<{
		id: string
		side: 'before' | 'after'
	}>()
	const summaryButton = useRef<HTMLButtonElement>(null)
	const insertCellsButton = useRef<HTMLButtonElement>(null)
	const editCellsButton = useRef<HTMLButtonElement>(null)
	const exportButton = useRef<HTMLButtonElement>(null)
	const sheetOptionsButton = useRef<HTMLButtonElement>(null)
	function openWorkbookFind(replace = false) {
		setFindOpen(true)
		if (replace) setReplaceOpen(true)
		findInput.current?.focus()
		findInput.current?.select()
	}
	const anchors = useContext(FileAnchorContext)
	function runGridShortcut(event: KeyboardEvent, format: () => void) {
		if (
			event.defaultPrevented ||
			event.isComposing ||
			draft ||
			!(event.target instanceof HTMLInputElement) ||
			!event.target.closest('td[data-workbook-cell]')
		)
			return
		event.preventDefault()
		format()
	}
	const gridFormatHotkeyOptions = {
		enabled: Boolean(props.onCellsChange),
		preventDefault: false,
		stopPropagation: false,
	}
	function toggleCompactControls() {
		if (!compactControls && document.activeElement instanceof HTMLElement) {
			const control = document.activeElement
			if (
				workbookActions.current?.contains(control) &&
				!control.closest('[data-workbook-compact-control]')
			)
				compactControlsButton.current?.focus()
		}
		setCompactControls(!compactControls)
	}

	function cycleWorkbookFocus(event: KeyboardEvent, step: number) {
		if (event.defaultPrevented || event.isComposing || draft || formulaDraft)
			return
		const surface = workbookSurface.current
		const focused = document.activeElement
		if (!surface || !focused || !surface.contains(focused)) return
		const actions = workbookActions.current
		const tab = surface.querySelector<HTMLElement>(
			'[data-workbook-sheet-tab][aria-selected="true"]',
		)
		const toolbarControl = compactControls
			? compactControlsButton.current
			: actions?.querySelector<HTMLElement>(
					'button:not(:disabled):not([aria-disabled="true"]):not([tabindex="-1"])',
				)
		const areas = [
			toolbarControl && {
				contains: actions?.contains(focused),
				focus: () => {
					toolbarControl.focus()
					return true
				},
			},
			tableRef.current && {
				contains: tableRef.current.contains(focused),
				focus: () => focusCell(activeRow, activeColumn),
			},
			tab && {
				contains: tab.parentElement?.contains(focused),
				focus: () => {
					tab.focus()
					return true
				},
			},
		].filter((area) => area !== null && area !== undefined)
		const current = areas.findIndex((area) => area.contains)
		const start = current < 0 && step < 0 ? 0 : current
		for (let offset = 1; offset <= areas.length; offset++) {
			const next = (start + step * offset + areas.length * 2) % areas.length
			if (!areas[next]?.focus()) continue
			event.preventDefault()
			return
		}
	}

	useHotkeys(
		[
			...(
				[
					['KeyE', editCellsButton],
					['KeyF', exportButton],
					['KeyI', insertCellsButton],
					['KeyK', sheetListButton],
					['KeyS', sheetOptionsButton],
					['KeyQ', summaryButton],
				] as const
			).map(([code, trigger]) => ({
				hotkey: { code, alt: true, shift: true },
				callback: (event: KeyboardEvent) => {
					const button = trigger.current
					if (
						event.defaultPrevented ||
						event.isComposing ||
						draft ||
						formulaDraft ||
						!button ||
						!button.getClientRects().length ||
						button.disabled ||
						button.getAttribute('aria-disabled') === 'true'
					)
						return
					event.preventDefault()
					button.focus()
					button.click()
				},
				options: { preventDefault: false, stopPropagation: false },
			})),
			...(['Period', 'Comma'] as const).map((code) => ({
				hotkey: { code, alt: true, mod: true } as const,
				callback: (event: KeyboardEvent) =>
					cycleWorkbookFocus(event, code === 'Period' ? 1 : -1),
				options: { preventDefault: false, stopPropagation: false },
			})),
			{
				hotkey: { code: 'KeyF', mod: true, shift: true },
				callback: (event: KeyboardEvent) => {
					if (
						event.defaultPrevented ||
						event.isComposing ||
						draft ||
						formulaDraft
					)
						return
					event.preventDefault()
					toggleCompactControls()
				},
				options: { preventDefault: false, stopPropagation: false },
			},
			{
				hotkey: { code: 'Slash', alt: true },
				callback: (event: KeyboardEvent) => {
					if (
						event.defaultPrevented ||
						event.isComposing ||
						draft ||
						formulaDraft
					)
						return
					event.preventDefault()
					openWorkbookTools()
				},
				options: {
					enabled: Boolean(commandMenu),
					preventDefault: false,
					stopPropagation: false,
					meta: { name: 'Find workbook tools' },
				},
			},
			{ hotkey: 'Control+F', callback: () => openWorkbookFind() },
			{ hotkey: 'Meta+F', callback: () => openWorkbookFind() },
			{ hotkey: 'Control+/', callback: () => setShortcutsOpen(true) },
			{ hotkey: 'Meta+/', callback: () => setShortcutsOpen(true) },
			...(['Control+H', 'Shift+Meta+H'] as const).map((hotkey) => ({
				hotkey,
				callback: () => openWorkbookFind(true),
				options: { enabled: Boolean(props.onCellsChange) },
			})),
		],
		{ target: workbookSurface, ignoreInputs: false, preventDefault: true },
	)
	useHotkeys(
		[
			...(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'] as const).map(
				(key) => ({
					hotkey: { key, alt: true } as const,
					callback: (event: KeyboardEvent) => {
						if (formulaDraft) return
						if (
							(key === 'ArrowLeft' || key === 'ArrowRight') &&
							detectPlatform() !== 'mac'
						)
							return
						runGridShortcut(event, () => {
							const trigger =
								key === 'ArrowDown' &&
								document.activeElement
									?.closest('td[data-workbook-cell]')
									?.querySelector<HTMLButtonElement>(
										'[data-workbook-dropdown-trigger]',
									)
							if (trigger) {
								trigger.focus()
								trigger.click()
								return
							}
							switchSheet(key === 'ArrowDown' || key === 'ArrowRight' ? 1 : -1)
						})
					},
					options: { preventDefault: false, stopPropagation: false },
				}),
			),
			...(['Control+Shift+V', 'Shift+Meta+V'] as const).map((hotkey) => ({
				hotkey,
				callback: (event: KeyboardEvent) =>
					runGridShortcut(event, () => {
						void pasteClipboardValues(activeRow, activeColumn)
					}),
				options: {
					...gridFormatHotkeyOptions,
					meta: { name: 'Paste values only' },
				},
			})),
			...([{ ctrl: true }, { meta: true }] as const).flatMap((modifier) =>
				(
					[
						[
							'KeyP',
							'Print workbook',
							() => !hasFormulas || Boolean(computed),
							() => setPrintOpen(true),
						],
						[
							'KeyK',
							'Edit cell link',
							() => Boolean(props.onCellsChange),
							() => {
								if (activeKey) openCellLink(activeKey, activeRow, activeColumn)
							},
						],
						[
							'KeyA',
							'Select whole sheet',
							() => true,
							() => selectWholeSheet(activeRow, activeColumn),
						],
						[
							'KeyD',
							'Fill down',
							() => canFill('down'),
							() => {
								void fillSelection('down')
							},
						],
						[
							'KeyR',
							'Fill right',
							() => canFill('right'),
							() => {
								void fillSelection('right')
							},
						],
					] as const
				).map(([code, name, enabled, action]) => ({
					hotkey: { code, ...modifier },
					callback: (event: KeyboardEvent) => {
						if (!enabled()) return
						runGridShortcut(event, () => {
							event.stopPropagation()
							action()
						})
					},
					options: {
						preventDefault: false,
						stopPropagation: false,
						meta: { name },
					},
				})),
			),
			{
				hotkey: { key: 'Enter', mod: true, alt: true },
				callback: (event: KeyboardEvent) => {
					if (draft || formulaDraft) return
					const target = autofillSelectionTarget()
					if (target)
						runGridShortcut(event, () => {
							event.stopPropagation()
							void fillFromHandle(target.source, target.direction, target.end)
						})
				},
				options: {
					...gridFormatHotkeyOptions,
					meta: { name: 'Autofill selection' },
				},
			},

			...(['PageUp', 'PageDown'] as const).flatMap((key) =>
				[false, true].flatMap((alt) =>
					[false, true].map((shift) => ({
						hotkey: { key, alt, shift },
						callback: (event: KeyboardEvent) =>
							runGridShortcut(event, () =>
								movePage(
									alt ? 'column' : 'row',
									key === 'PageUp' ? -1 : 1,
									shift,
								),
							),
						options: { preventDefault: false, stopPropagation: false },
					})),
				),
			),
			{
				hotkey: 'Control+G',
				callback: (event: KeyboardEvent) =>
					runGridShortcut(event, () => addressInput.current?.focus()),
				options: {
					preventDefault: false,
					stopPropagation: false,
					meta: { name: 'Go to a cell or range' },
				},
			},
			{
				hotkey: { code: 'Digit1', alt: true },
				callback: (event: KeyboardEvent) =>
					runGridShortcut(event, () => editSheetName(sheet)),
				options: {
					preventDefault: false,
					stopPropagation: false,
					enabled: Boolean(props.onRenameSheet),
					meta: { name: 'Rename sheet' },
				},
			},
			{
				hotkey: 'Shift+F11',
				callback: (event: KeyboardEvent) =>
					runGridShortcut(event, () => {
						pendingGridFocus.current = addBlankSheet()
					}),
				options: {
					preventDefault: false,
					stopPropagation: false,
					enabled: Boolean(props.onAddSheets),
					meta: { name: 'Add sheet' },
				},
			},
			...(['ArrowRight', 'ArrowLeft'] as const).map((code) => ({
				hotkey: { code, alt: true, shift: true } as const,
				callback: (event: KeyboardEvent) =>
					runGridShortcut(event, () =>
						changeSelectedLineGroup(code === 'ArrowLeft'),
					),
				options: {
					preventDefault: false,
					stopPropagation: false,
					enabled: Boolean(props.onLineGroup),
					meta: {
						name:
							code === 'ArrowRight'
								? 'Group rows or columns'
								: 'Ungroup rows or columns',
					},
				},
			})),
			...(['ArrowUp', 'ArrowDown'] as const).map((code) => ({
				hotkey: { code, alt: true, shift: true } as const,
				callback: (event: KeyboardEvent) =>
					runGridShortcut(event, () =>
						setActiveGroupCollapsed(code === 'ArrowUp'),
					),
				options: {
					preventDefault: false,
					stopPropagation: false,
					enabled: Boolean(props.onLineGroup),
					meta: {
						name: code === 'ArrowUp' ? 'Collapse group' : 'Expand group',
					},
				},
			})),
			...(
				[
					['KeyC', 'Copy cell formatting', copyCellFormatting],
					['KeyV', 'Apply copied formatting', applyCopiedFormatting],
				] as const
			).map(([code, name, action]) => ({
				hotkey: { code, mod: true, alt: true } as const,
				callback: (event: KeyboardEvent) => {
					if (
						!activeKey ||
						formulaDraft ||
						(code === 'KeyV' && !copiedFormatting)
					)
						return
					runGridShortcut(event, action)
				},
				options: { ...gridFormatHotkeyOptions, meta: { name } },
			})),
			...([{ ctrl: true }, { meta: true }] as const).map((modifier) => ({
				hotkey: { code: 'KeyR', alt: true, ...modifier } as const,
				callback: (event: KeyboardEvent) =>
					runGridShortcut(event, () => openFilter(activeColumn)),
				options: {
					preventDefault: false,
					stopPropagation: false,
					meta: { name: 'Filter the active column' },
				},
			})),
			...([{ ctrl: true }, { meta: true }] as const).map((modifier) => ({
				hotkey: { code: 'KeyM', alt: true, ...modifier } as const,
				callback: (event: KeyboardEvent) =>
					runGridShortcut(event, () => commentOnCell(activeRow, activeColumn)),
				options: {
					preventDefault: false,
					stopPropagation: false,
					enabled: Boolean(anchors?.onComment),
					meta: { name: 'Comment on the active cell' },
				},
			})),
			...([{ ctrl: true }, { meta: true }] as const).map((modifier) => ({
				hotkey: { code: 'KeyA', alt: true, shift: true, ...modifier } as const,
				callback: (event: KeyboardEvent) => {
					if (!(event.target instanceof HTMLInputElement)) return
					const marker = event.target
						.closest('td[data-workbook-cell]')
						?.querySelector<HTMLButtonElement>(
							'button[data-file-anchor-thread]',
						)
					if (marker) runGridShortcut(event, () => marker.click())
				},
				options: {
					preventDefault: false,
					stopPropagation: false,
					enabled: Boolean(anchors?.threads.length),
					meta: { name: 'Open the active cell discussion' },
				},
			})),
			...(['Control+Backspace', 'Meta+Backspace'] as const).map((hotkey) => ({
				hotkey,
				callback: (event: KeyboardEvent) =>
					runGridShortcut(event, () => {
						if (event.target instanceof HTMLInputElement) {
							event.target.closest('td')?.scrollIntoView({
								block: 'nearest',
								inline: 'nearest',
							})
						}
					}),
				options: {
					preventDefault: false,
					stopPropagation: false,
					meta: { name: 'Scroll to the active cell' },
				},
			})),
			...([{ ctrl: true }, { meta: true }] as const).flatMap((modifier) =>
				timestampActions.map(({ format, label, modifiers }) => ({
					hotkey: { code: 'Semicolon', ...modifier, ...modifiers } as const,
					callback: (event: KeyboardEvent) =>
						runGridShortcut(event, () => insertTimestamp(format)),
					options: { ...gridFormatHotkeyOptions, meta: { name: label } },
				})),
			),
			...([{ ctrl: true }, { meta: true }] as const).flatMap((modifier) =>
				(
					[
						['Digit9', 'row'],
						['Digit0', 'column'],
					] as const
				).flatMap(([code, axis]) =>
					[true, false].map((hidden) => ({
						hotkey: {
							code,
							...modifier,
							...(hidden ? { alt: true } : { shift: true }),
						} as const,
						callback: (event: KeyboardEvent) =>
							runGridShortcut(event, () =>
								changeSelectedLineVisibility(axis, hidden),
							),
						options: {
							preventDefault: false,
							stopPropagation: false,
							enabled: Boolean(props.onLineVisibility),
							meta: { name: (hidden ? 'Hide ' : 'Unhide ') + axis + 's' },
						},
					})),
				),
			),
			...([{ ctrl: true }, { meta: true }] as const).flatMap((modifier) => [
				{
					hotkey: { code: 'Equal', alt: true, ...modifier } as const,
					callback: (event: KeyboardEvent) => {
						const selected = wholeLineSelection()
						if (selected && props.onInsertLines) {
							runGridShortcut(
								event,
								() =>
									void insertSelectedLines(
										selected.axis,
										selected.ids.length,
										selected.ids[0],
									),
							)
							return
						}
						const button = insertCellsButton.current
						if (!button) return
						runGridShortcut(event, () => {
							button.focus()
							button.click()
						})
					},
					options: {
						preventDefault: false,
						stopPropagation: false,
						enabled: Boolean(props.onAppendLine || props.onInsertLines),
						meta: { name: 'Insert rows or columns' },
					},
				},
				{
					hotkey: { code: 'Minus', alt: true, ...modifier } as const,
					callback: (event: KeyboardEvent) => {
						const selected = wholeLineSelection()
						if (selected)
							runGridShortcut(
								event,
								() => void deleteSelectedLines(selected.axis, selected.ids),
							)
					},
					options: {
						preventDefault: false,
						stopPropagation: false,
						enabled: Boolean(props.onDeleteLines),
						meta: { name: 'Delete selected rows or columns' },
					},
				},
			]),
			...borderShortcuts.map(([code, preset, name]) => ({
				hotkey: { code, alt: true, shift: true } as const,
				callback: (event: KeyboardEvent) =>
					runGridShortcut(event, () => setSelectionBorders(preset)),
				options: { ...gridFormatHotkeyOptions, meta: { name } },
			})),
			...([{ ctrl: true }, { meta: true }] as const).map((modifier) => ({
				hotkey: { code: 'Digit7', shift: true, ...modifier } as const,
				callback: (event: KeyboardEvent) =>
					runGridShortcut(event, () => setSelectionBorders('outside')),
				options: {
					...gridFormatHotkeyOptions,
					meta: { name: 'Outside borders' },
				},
			})),
			...([{ ctrl: true }, { meta: true }] as const).flatMap((modifier) =>
				alignmentShortcuts.map(([key, alignment, name]) => ({
					hotkey: { code: `Key${key}`, shift: true, ...modifier } as const,
					callback: (event: KeyboardEvent) =>
						runGridShortcut(event, () => setHorizontalAlignment(alignment)),
					options: { ...gridFormatHotkeyOptions, meta: { name } },
				})),
			),
			...(
				[
					{ code: 'Digit5', alt: true, shift: true },
					{ code: 'Digit5', meta: true },
					{ code: 'KeyX', meta: true, shift: true },
				] as const
			).map((hotkey) => ({
				hotkey,
				callback: (event: KeyboardEvent) =>
					runGridShortcut(event, () => toggleTextStyle('strikethrough')),
				options: {
					...gridFormatHotkeyOptions,
					meta: { name: 'Strikethrough' },
				},
			})),
			...(['Control', 'Meta'] as const).flatMap((modifier) =>
				(
					[
						['B', 'bold', 'Bold'],
						['I', 'italic', 'Italic'],
						['U', 'underline', 'Underline'],
					] as const
				).map(([key, style, label]) => ({
					hotkey: `${modifier}+${key}` as const,
					callback: (event: KeyboardEvent) =>
						runGridShortcut(event, () => toggleTextStyle(style)),
					options: { ...gridFormatHotkeyOptions, meta: { name: label } },
				})),
			),
			...(
				[
					'Control+Z',
					'Meta+Z',
					'Control+Shift+Z',
					'Shift+Meta+Z',
					'Control+Y',
					'Meta+Y',
				] as const
			).map((hotkey) => {
				const action =
					hotkey === 'Control+Z' || hotkey === 'Meta+Z' ? 'undo' : 'redo'
				return {
					hotkey,
					callback: (event: KeyboardEvent) =>
						runGridShortcut(event, () => props.history?.[action]()),
					options: {
						...gridFormatHotkeyOptions,
						enabled: Boolean(props.history),
						meta: { name: action === 'undo' ? 'Undo' : 'Redo' },
					},
				}
			}),
			...([{ ctrl: true }, { meta: true }] as const).map((modifier) => ({
				hotkey: { code: 'Digit8', shift: true, ...modifier } as const,
				callback: (event: KeyboardEvent) =>
					runGridShortcut(event, selectDataRegion),
				options: {
					preventDefault: false,
					stopPropagation: false,
					meta: { name: 'Select current data region' },
				},
			})),
			{
				hotkey: { code: 'Equal', alt: true },
				callback: (event) =>
					runGridShortcut(event, () => insertRangeFunction('SUM')),
				options: { ...gridFormatHotkeyOptions, meta: { name: 'Insert sum' } },
			},
			{
				hotkey: { code: 'Backquote', ctrl: true },
				callback: (event) =>
					runGridShortcut(event, () => setShowFormulas((current) => !current)),
				options: { preventDefault: false, stopPropagation: false },
			},
			...formatOptions.flatMap(({ shortcut, value, label }) =>
				shortcut
					? [
							{
								hotkey: {
									code: `Digit${shortcut}`,
									ctrl: true,
									shift: true,
								} as const,
								callback: (event: KeyboardEvent) =>
									runGridShortcut(event, () => formatSelection(value)),
								options: { ...gridFormatHotkeyOptions, meta: { name: label } },
							},
						]
					: [],
			),
			{
				hotkey: { code: 'Backslash', ctrl: true },
				callback: (event) => runGridShortcut(event, clearFormatting),
				options: {
					...gridFormatHotkeyOptions,
					meta: { name: 'Clear formatting' },
				},
			},
		],
		{ target: tableRef, ignoreInputs: false },
	)
	useExternalInstanceSync(() => {
		if (findOpen) findInput.current?.focus()
	}, [findOpen])

	const pendingGridFocus = useRef<string | undefined>(undefined)
	const pendingDeletionFocus = useRef<WorkbookDeleteLines | undefined>(
		undefined,
	)
	const [namedRangesOpen, setNamedRangesOpen] = useState(false)
	const [fontSizeDraft, setFontSizeDraft] = useState<string>()
	const [rotationDraft, setRotationDraft] = useState<string>()
	const [addressDraft, setAddressDraft] = useState<string>()
	const [error, setError] = useState('')
	const [numberFormatDraft, setNumberFormatDraft] = useState<string>()
	const [numberFormatMode, setNumberFormatMode] = useState<'number' | 'date'>(
		'number',
	)
	const [currencyFormatOpen, setCurrencyFormatOpen] = useState(false)
	const [numberFormatter, setNumberFormatter] =
		useState<(typeof import('@univerjs/core'))['numfmt']>()
	const workbook = useMemo(() => {
		try {
			return workspaceWorkbookSchema.parse(JSON.parse(props.content))
		} catch {
			return undefined
		}
	}, [props.content])
	const hasCustomNumberFormats = useMemo(
		() =>
			workbook?.sheets.some((sheet) =>
				Object.values(sheet.cells).some((cell) => cell.numberFormatCode),
			),
		[workbook],
	)
	const needsNumberFormatter =
		hasCustomNumberFormats || numberFormatDraft !== undefined
	useResourceLifetime(() => {
		if (!needsNumberFormatter || numberFormatter) return () => {}
		let active = true
		void import('@univerjs/core').then(
			({ numfmt }) => {
				if (active) setNumberFormatter(numfmt)
			},
			() => {},
		)
		return () => {
			active = false
		}
	}, [needsNumberFormatter, numberFormatter])

	const embeddedFilterId = props.embedded ? props.filterViewId : undefined
	const embeddedFilter = useMemo(() => {
		if (!workbook || !embeddedFilterId) return
		for (const sheet of workbook.sheets) {
			if (sheet.hidden) continue
			const view = sheet.filterViews?.find(({ id }) => id === embeddedFilterId)
			if (!view) continue
			const filter = savedWorkbookFilter(sheet, view)
			if (filter) return { sheet, filter }
		}
	}, [embeddedFilterId, workbook])
	const activeFilters = useMemo(
		() =>
			embeddedFilter
				? { ...filters, [embeddedFilter.sheet.id]: embeddedFilter.filter }
				: filters,
		[embeddedFilter, filters],
	)

	const filterFormulaRules = useMemo(() => {
		const rules = new Map<string, Array<WorkbookConditionalFormat>>()
		for (const source of workbook?.sheets ?? []) {
			const filter = activeFilters[source.id]
			if (!filter) continue
			const firstRow = source.rows[filter.top + Number(filter.header)]
			const lastRow = source.rows[filter.bottom]
			if (
				!firstRow ||
				!lastRow ||
				filter.top + Number(filter.header) > filter.bottom
			)
				continue
			const sheetRules = Object.entries(filter.conditions).flatMap(
				([index, condition]): Array<WorkbookConditionalFormat> => {
					const column = source.columns[Number(index)]
					const value = condition?.query.trim()
					if (
						condition?.mode !== 'customFormula' ||
						!column ||
						!value?.startsWith('=') ||
						value.length < 2
					)
						return []
					return [
						{
							id: 'filter:' + column,
							kind: 'formula',
							value,
							firstRow,
							lastRow,
							firstColumn: column,
							lastColumn: column,
							color: 'green',
							createdAt: '',
						},
					]
				},
			)
			if (sheetRules.length) rules.set(source.id, sheetRules)
		}
		return rules
	}, [workbook, activeFilters])
	const hasFormulas =
		Boolean(filterFormulaRules.size) ||
		workbook?.sheets.some(
			(sheet) =>
				sheet.conditionalFormats?.some((rule) => rule.kind === 'formula') ||
				Object.values(sheet.cells).some(
					(cell) => cell.format !== 'text' && cell.input.startsWith('='),
				),
		)
	// Formula results depend on grid geometry, named ranges, and cell values and
	// formats. Comments, column widths, and other presentation changes leave
	// these inputs intact, so the current results can stay available.
	const calculationInput = useMemo(() => {
		if (!hasFormulas || !workbook) return
		const source: WorkspaceWorkbook = {
			version: workbook.version,
			namedRanges: workbook.namedRanges,
			sheets: workbook.sheets.map(
				({
					id,
					name,
					rows,
					columns,
					cells,
					hiddenRows,
					lineGroups,
					conditionalFormats,
				}) => ({
					id,
					name,
					rows,
					columns,
					hiddenRows,
					conditionalFormats: [
						...(conditionalFormats?.filter((rule) => rule.kind === 'formula') ??
							[]),
						...(filterFormulaRules.get(id) ?? []),
					],
					lineGroups: lineGroups?.filter(
						(group) => group.axis === 'row' && group.collapsed,
					),
					cells: Object.fromEntries(
						Object.entries(cells)
							.filter(([, cell]) => cell.input || cell.checkbox || cell.format)
							.sort(([a], [b]) => a.localeCompare(b))
							.map(([key, { input, format, numberFormatCode, checkbox }]) => [
								key,
								{ input, format, numberFormatCode, checkbox },
							]),
					),
				}),
			),
		}
		return JSON.stringify(source)
	}, [hasFormulas, workbook, filterFormulaRules])
	const [calculation, setCalculation] = useState<{
		input: string
		display: Awaited<
			ReturnType<
				typeof import('#universal/workbook-formulas.ts').calculateWorkbook
			>
		>
	}>()
	useResourceLifetime(() => {
		if (!calculationInput) return () => {}
		let active = true
		const source: WorkspaceWorkbook = JSON.parse(calculationInput)
		void import('#universal/workbook-formulas.ts')
			.then(({ calculateWorkbook }) => calculateWorkbook(source))
			.then(
				(display) => {
					if (active) setCalculation({ input: calculationInput, display })
				},
				() => {
					if (active) setError('Could not calculate this workbook.')
				},
			)
		return () => {
			active = false
		}
	}, [calculationInput])
	const baseComputed =
		calculation?.input === calculationInput ? calculation?.display : undefined
	const embeddedRangeLink = props.embedded ? props.rangeLink : undefined
	const embeddedRange = useMemo(() => {
		if (embeddedFilter)
			return { sheet: embeddedFilter.sheet, ...embeddedFilter.filter }
		if (!workbook || !embeddedRangeLink) return
		const range = parseWorkbookRangeLink(embeddedRangeLink)
		if (!range) return
		const bounds = resolveWorkbookNamedRange(workbook, range)
		if (!bounds?.sheet.hidden) return bounds
	}, [embeddedFilter, embeddedRangeLink, workbook])
	const unhiddenSheets = workbook?.sheets.filter((item) => !item.hidden) ?? []
	const visibleSheets = embeddedRange
		? [embeddedRange.sheet]
		: unhiddenSheets.length
			? unhiddenSheets
			: (workbook?.sheets.slice(0, 1) ?? [])
	const currentSheet =
		visibleSheets.find((item) => item.id === selected) ??
		visibleSheets[0] ??
		workbook?.sheets[0]

	const appliedFilterLink = useRef<{ id: string; sheetId: string } | undefined>(
		undefined,
	)
	useExternalInstanceSync(() => {
		const id = props.embedded ? undefined : props.filterViewId
		const previous = appliedFilterLink.current
		if (previous && previous.id === id) return

		if (previous) {
			appliedFilterLink.current = undefined
			setFilters((current) => {
				if (current[previous.sheetId]?.viewId !== previous.id) return current
				const next = { ...current }
				delete next[previous.sheetId]
				return next
			})
		}

		if (!id || !workbook) return
		for (const sheet of workbook.sheets) {
			if (sheet.hidden) continue
			const view = sheet.filterViews?.find((entry) => entry.id === id)
			if (!view) continue
			const filter = savedWorkbookFilter(sheet, view)
			if (!filter) return
			appliedFilterLink.current = { id, sheetId: sheet.id }
			setFilters((current) => ({ ...current, [sheet.id]: filter }))
			setSelected(sheet.id)
			return
		}
	}, [props.embedded, props.filterViewId, workbook])
	const [filterLinkCopied, setFilterLinkCopied] = useState<string>()
	useResourceLifetime(() => {
		if (!filterLinkCopied) return () => {}
		const timer = window.setTimeout(() => setFilterLinkCopied(undefined), 2500)
		return () => window.clearTimeout(timer)
	}, [filterLinkCopied])
	const currentSheetId = currentSheet?.id
	const savedSelection = currentSheetId
		? sheetSelections[currentSheetId]
		: undefined
	const range = useMemo(
		() =>
			currentSheet
				? resolveWorkbookSelection(savedSelection, currentSheet)
				: undefined,
		[savedSelection, currentSheet],
	)
	useLayoutMeasure(() => {
		const position =
			currentSheetId && sheetScrollPositions.current.get(currentSheetId)
		if (position) sheetScroller.current?.scrollTo(position)
	}, [currentSheetId])
	useLayoutMeasure(() => {
		if (!currentSheet) return
		const table = tableRef.current
		const deletion = pendingDeletionFocus.current
		const deleted =
			deletion?.sheet_id === currentSheet.id &&
			deletion.ids.every((id) => !currentSheet[deletion.axis].includes(id))
		const switching = pendingGridFocus.current === currentSheet.id
		if (!switching && !deleted) return
		if (switching) pendingGridFocus.current = undefined
		if (deleted) pendingDeletionFocus.current = undefined
		if (
			!switching &&
			document.activeElement !== document.body &&
			!table?.contains(document.activeElement)
		)
			return
		const coordinates = range?.active ?? range?.end
		if (coordinates) {
			const [row, column] = coordinates
			const cell = table?.tBodies[0]?.rows[row]?.cells[column + 1]
			const input = cell?.querySelector('input')
			if (input && !input.closest('[hidden]')) {
				input.focus({ preventScroll: true })
				cell?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
				return
			}
		}
		table
			?.querySelector<HTMLInputElement>(
				'tbody tr:not([hidden]) > td:not([hidden]) input',
			)
			?.focus()
	}, [currentSheet, range])
	useExternalInstanceSync(() => {
		const pending = formulaTabSwitch.current
		if (!pending || currentSheet?.id !== pending.sheetId) return
		formulaTabSwitch.current = undefined
		const input = formulaInput.current
		input?.focus({ preventScroll: true })
		if (pending.start !== null && pending.end !== null)
			input?.setSelectionRange(pending.start, pending.end)
	}, [currentSheet?.id])
	const activeThread = anchors?.threads.find(
		(thread) =>
			!thread.outdated &&
			thread.id === anchors.activeId &&
			thread.anchor.kind === 'workbook-cell',
	)
	const revealedThread = useRef<string | undefined>(undefined)
	useLayoutMeasure(() => {
		if (!activeThread) {
			revealedThread.current = undefined
			return
		}
		const anchor = activeThread.anchor
		if (
			anchor.kind !== 'workbook-cell' ||
			revealedThread.current === activeThread.id
		)
			return
		if (currentSheet?.id !== anchor.sheetId) {
			if (
				workbook?.sheets.some(
					(sheet) => sheet.id === anchor.sheetId && !sheet.hidden,
				)
			)
				setSelected(anchor.sheetId)
			return
		}
		const row = currentSheet.rows.indexOf(anchor.rowId)
		const column = currentSheet.columns.indexOf(anchor.columnId)
		if (row < 0 || column < 0) return
		const cell = tableRef.current?.tBodies[0]?.rows[row]?.cells[column + 1]
		if (!cell) return
		cell.scrollIntoView({ block: 'nearest', inline: 'nearest' })
		revealedThread.current = activeThread.id
	}, [activeThread, currentSheet, workbook])
	const frozenRows = Number(currentSheet?.frozenRow ?? 0)
	const frozenColumns = Number(currentSheet?.frozenColumn ?? 0)

	const viewport = useWorkbookGridWindow(tableRef, sheetScroller, currentSheet)
	const [sizing, setSizing] = useState<{
		columns?: Set<string>
		rows?: Set<string>
	}>()

	const hasRelativeDateRule =
		Object.values(activeFilters).some((filter) =>
			Object.values(filter?.conditions ?? {}).some(
				(condition) => condition?.mode === 'datePeriod',
			),
		) ||
		Boolean(
			workbook?.sheets.some((sheet) =>
				sheet.conditionalFormats?.some((rule) => rule.kind === 'datePeriod'),
			),
		)
	const [relativeFilterDay, setRelativeFilterDay] =
		useState(workbookCalendarDay)
	useResourceLifetime(() => {
		if (!hasRelativeDateRule) return () => {}
		let timer: number
		function update() {
			window.clearTimeout(timer)
			const now = new Date()
			setRelativeFilterDay(workbookCalendarDay(now))
			const midnight = new Date(
				now.getFullYear(),
				now.getMonth(),
				now.getDate() + 1,
			)
			timer = window.setTimeout(update, midnight.getTime() - now.getTime())
		}
		update()
		document.addEventListener('visibilitychange', update)
		return () => {
			window.clearTimeout(timer)
			document.removeEventListener('visibilitychange', update)
		}
	}, [hasRelativeDateRule])

	const sheetFilters = useMemo(() => {
		const bySheet = new Map<
			string,
			{ rows: Set<number>; columns: Set<number> }
		>()
		for (const source of workbook?.sheets ?? []) {
			const filter = activeFilters[source.id]
			if (!filter) continue
			const values = workbookCellValues(source, baseComputed, numberFormatter)
			const orderedRules = [...(source.conditionalFormats ?? [])].sort(
				compareWorkbookConditionalRules,
			)
			const style = workbookConditionalStyle(
				source,
				orderedRules,
				values,
				baseComputed,
			)
			const color = workbookFilterColors(
				source,
				style,
				baseComputed,
				numberFormatter,
			)
			const predicates = Object.entries(filter.conditions).flatMap(
				([index, condition]) => {
					const column = Number(index)
					if (!condition || !source.columns[column]) return []
					const matches = workbookFilterPredicate(
						condition,
						values.display,
						values.cellNumber,
						values.cellDate,
						relativeFilterDay,
						(key, mode) => {
							const [row] = key.split(':')
							return color(key, mode, source.rows.indexOf(row!), column).color
						},
						baseComputed &&
							condition.mode === 'customFormula' &&
							filterFormulaRules
								.get(source.id)
								?.some(({ id }) => id === 'filter:' + source.columns[column])
							? (key) =>
									baseComputed.conditionalMatch(
										source.id,
										'filter:' + source.columns[column],
										key,
									)
							: undefined,
					)
					return matches ? [{ column, matches }] : []
				},
			)
			if (!predicates.length) continue
			const rows = new Set<number>()
			for (
				let row = filter.top + Number(filter.header);
				row <= filter.bottom;
				row++
			) {
				if (
					source.rows[row] &&
					predicates.some(
						({ column, matches }) =>
							!matches(source.rows[row] + ':' + source.columns[column]),
					)
				)
					rows.add(row)
			}
			bySheet.set(source.id, {
				rows,
				columns: new Set(predicates.map(({ column }) => column)),
			})
		}
		return bySheet
	}, [
		workbook,
		activeFilters,
		baseComputed,
		numberFormatter,
		relativeFilterDay,
		filterFormulaRules,
	])
	const filteredRows = [...sheetFilters].flatMap(([sheetId, { rows }]) =>
		rows.size ? [[sheetId, [...rows]]] : [],
	)
	const filteredCalculationKey =
		calculationInput &&
		baseComputed &&
		filteredRows.length &&
		/\b(?:SUBTOTAL|AGGREGATE)\s*\(/i.test(calculationInput)
			? JSON.stringify(filteredRows)
			: undefined
	const [filteredCalculation, setFilteredCalculation] = useState<{
		input: string
		key: string
		display: WorkbookFormulaValues
	}>()
	useResourceLifetime(() => {
		if (!calculationInput || !filteredCalculationKey) return () => {}
		let active = true
		const data: WorkspaceWorkbook = JSON.parse(calculationInput)
		const rows: Array<[string, Array<number>]> = JSON.parse(
			filteredCalculationKey,
		)
		void import('#universal/workbook-formulas.ts')
			.then(({ calculateWorkbook }) =>
				calculateWorkbook(
					data,
					new Map(rows.map(([sheet, indexes]) => [sheet, new Set(indexes)])),
				),
			)
			.then(
				(display) => {
					if (active)
						setFilteredCalculation({
							input: calculationInput,
							key: filteredCalculationKey,
							display,
						})
				},
				() => {
					if (active) setError('Could not calculate the filtered workbook.')
				},
			)
		return () => {
			active = false
		}
	}, [calculationInput, filteredCalculationKey])
	const computed =
		filteredCalculation?.input === calculationInput &&
		filteredCalculation?.key === filteredCalculationKey
			? filteredCalculation?.display
			: baseComputed
	const { cellNumber, cellDate, display } = useMemo(
		() => workbookCellValues(currentSheet, computed, numberFormatter),
		[currentSheet, computed, numberFormatter],
	)

	const [pendingNamedRange, setPendingNamedRange] =
		useState<WorkbookSelection>()
	const syncNamedRange = useEffectEvent((next: WorkbookSelection) =>
		focusNamedRange(next),
	)
	useExternalInstanceSync(() => {
		if (!pendingNamedRange) return
		setPendingNamedRange(undefined)
		syncNamedRange(pendingNamedRange)
	}, [pendingNamedRange])

	const syncRangeLink = useEffectEvent(
		(range: Omit<WorkbookNamedRange, 'name'>) => goToNamedRange(range),
	)
	const appliedRangeLink = useRef<string | undefined>(undefined)
	useExternalInstanceSync(() => {
		const link = props.embedded ? undefined : props.rangeLink
		if (!link) {
			appliedRangeLink.current = undefined
			return
		}
		if (!workbook || !currentSheet || appliedRangeLink.current === link) return
		const range = parseWorkbookRangeLink(link)
		if (!range) return
		appliedRangeLink.current = link
		syncRangeLink(range)
	}, [props.rangeLink, props.embedded, workbook, currentSheet])

	if (!workbook || !currentSheet) return <p>Workbook content is unavailable.</p>
	const sheet = currentSheet
	// Set each cell edge once. A separate border-color utility can lose
	// to the gridline shorthand in another cascade layer.
	const cellGridline = `1px solid ${sheet.hideGridlines ? 'transparent' : colors.border}`
	function setRange(
		update:
			| WorkbookSelection
			| undefined
			| ((
					current: WorkbookSelection | undefined,
			  ) => WorkbookSelection | undefined),
	) {
		const id = typeof update === 'object' ? update.sheetId : sheet.id
		const destination = workbook?.sheets.find((item) => item.id === id)
		if (!destination) return
		setSheetSelections((current) => {
			const previous = resolveWorkbookSelection(current[id], destination)
			const next = typeof update === 'function' ? update(previous) : update
			if (next === previous) return current
			return {
				...current,
				[id]: next && {
					range: next,
					rows: destination.rows,
					columns: destination.columns,
				},
			}
		})
	}

	function columnWidth(column: string) {
		return columnResizePreview?.ids.has(column)
			? columnResizePreview.width
			: sheet.columnWidths?.[column]
	}

	function resizeColumn(
		column: string | Array<string>,
		width: number | null | ((id: string, index: number) => number | null),
	) {
		try {
			const columns = typeof column === 'string' ? [column] : column
			props.onColumnResize?.(
				columns.map((column_id, index) => ({
					sheet_id: sheet.id,
					column_id,
					width: typeof width === 'function' ? width(column_id, index) : width,
				})),
			)
			setError('')
			return true
		} catch (error) {
			setError(
				error instanceof Error ? error.message : 'Could not resize the column.',
			)
			return false
		}
	}

	function rowHeight(row: string) {
		return rowResizePreview?.ids.has(row)
			? rowResizePreview.height
			: sheet.rowHeights?.[row]
	}

	function resizeRow(
		row: string | Array<string>,
		height: number | null | ((id: string) => number),
	) {
		try {
			const rows = typeof row === 'string' ? [row] : row
			props.onRowResize?.(
				rows.map((row_id) => ({
					sheet_id: sheet.id,
					row_id,
					height: typeof height === 'function' ? height(row_id) : height,
				})),
			)
			setError('')
			return true
		} catch (error) {
			setError(
				error instanceof Error ? error.message : 'Could not resize the row.',
			)
			return false
		}
	}

	function resizeTargets(axis: 'row' | 'column', index: number) {
		const rows = axis === 'row'
		const lines = rows ? sheet.rows : sheet.columns
		if (!selection) return [lines[index]!]
		const { top, bottom, left, right } = selection
		const wholeLines = rows
			? left === 0 && right === sheet.columns.length - 1
			: top === 0 && bottom === sheet.rows.length - 1
		const start = rows ? top : left
		const end = rows ? bottom : right
		if (!wholeLines || index < start || index > end) return [lines[index]!]
		const hidden = rows ? hiddenRows : hiddenColumns
		return lines
			.slice(start, end + 1)
			.filter((_, offset) => !hidden.has(start + offset))
	}

	function fitColumnsToContents(columns: Array<string>) {
		if (viewport) flushSync(() => setSizing({ columns: new Set(columns) }))
		try {
			return measureColumns(columns)
		} finally {
			if (viewport) setSizing(undefined)
		}
	}

	function measureColumns(columns: Array<string>) {
		const table = tableRef.current
		const context = document.createElement('canvas').getContext('2d')
		if (!table || !context) return
		function measure(element: HTMLElement, value: string) {
			const style = getComputedStyle(element)
			context!.font = [
				style.fontStyle,
				style.fontWeight,
				style.fontSize,
				style.fontFamily,
			].join(' ')
			const letterSpacing = Number.parseFloat(style.letterSpacing) || 0
			const padding =
				(Number.parseFloat(style.paddingLeft) || 0) +
				(Number.parseFloat(style.paddingRight) || 0)
			return (
				context!.measureText(value).width +
				Math.max(0, value.length - 1) * letterSpacing +
				padding
			)
		}
		return resizeColumn(columns, (column) => {
			const index = sheet.columns.indexOf(column)
			let width = workbookColumnWidth.min
			for (const [rowIndex, row] of Array.from(
				table.tBodies[0]?.rows ?? [],
			).entries()) {
				const cell = row.querySelector<HTMLTableCellElement>(
					`[data-workbook-cell="${formatAddress(rowIndex, index)}"]`,
				)
				if (row.hidden || !cell || cell.hidden || cell.colSpan > 1) continue
				const input = cell.querySelector('input')
				if (input?.type === 'text' && input.value)
					width = Math.max(width, measure(input, input.value) + 4)
			}
			return Math.min(workbookColumnWidth.max, Math.ceil(width))
		})
	}

	function fitRowsToContents(rows: Array<string>) {
		if (viewport) flushSync(() => setSizing({ rows: new Set(rows) }))
		try {
			return measureRows(rows)
		} finally {
			if (viewport) setSizing(undefined)
		}
	}

	function measureRows(rows: Array<string>) {
		const renderedRows = tableRef.current?.tBodies[0]?.rows
		if (!renderedRows) return
		return resizeRow(rows, (row) => {
			const renderedRow = renderedRows[sheet.rows.indexOf(row)]
			let height = workbookRowHeight.default
			for (const cell of renderedRow?.cells ?? []) {
				if (cell.hidden || cell.rowSpan > 1) continue
				const text = cell.querySelector(
					'[data-workbook-wrapped-content], input[data-workbook-sized-text]',
				)
				if (text)
					height = Math.max(
						height,
						Math.ceil(text.getBoundingClientRect().height) + 1,
					)
			}
			return Math.min(workbookRowHeight.max, height)
		})
	}

	const commentedKeys = new Set(
		anchors?.threads.flatMap((thread) => {
			const anchor = thread.anchor
			return anchor.kind === 'workbook-cell' &&
				anchor.sheetId === sheet.id &&
				!thread.outdated &&
				(!thread.resolvedAt || anchors.activeId === thread.id)
				? [anchor.rowId + ':' + anchor.columnId]
				: []
		}),
	)
	function writeCells(sheetId: string, updates: Array<WorkbookCellUpdate>) {
		try {
			props.onCellsChange?.(sheetId, updates)
			setError('')
			return true
		} catch (error) {
			setError(
				error instanceof Error ? error.message : 'Could not update the cells.',
			)
			return false
		}
	}
	function typedCellUpdate(
		sheet: WorkspaceWorkbook['sheets'][number],
		update: WorkbookCellUpdate,
	): WorkbookCellUpdate {
		if (update.input === undefined) return update
		if (update.input.startsWith("'"))
			return { ...update, input: update.input.slice(1), format: 'text' }
		return {
			...update,
			...workbookEnteredValue(update.input, sheet.cells[update.key]),
		}
	}
	const sheetDropdowns = workbookDropdowns(sheet)
	const dropdownOptions = new Map(
		sheetDropdowns.map(({ rule }) => [
			rule.id,
			workbookDropdownOptions(workbook, rule),
		]),
	)

	function conditionBounds(
		rule: Pick<
			WorkbookConditionalFormat,
			'firstRow' | 'lastRow' | 'firstColumn' | 'lastColumn'
		>,
	) {
		return {
			top: sheet.rows.indexOf(rule.firstRow),
			bottom: sheet.rows.indexOf(rule.lastRow),
			left: sheet.columns.indexOf(rule.firstColumn),
			right: sheet.columns.indexOf(rule.lastColumn),
		}
	}
	function conditionAddress(rule: Parameters<typeof conditionBounds>[0]) {
		const { top, bottom, left, right } = conditionBounds(rule)
		if (top < 0 || left < 0 || bottom < top || right < left)
			return 'Unavailable range'
		const first = formatAddress(top, left)
		const last = formatAddress(bottom, right)
		return first === last ? first : first + ':' + last
	}
	const orderedRules = [...(sheet.conditionalFormats ?? [])].sort(
		compareWorkbookConditionalRules,
	)
	const conditionalStyle = workbookConditionalStyle(
		sheet,
		orderedRules,
		{ cellNumber, cellDate, display },
		computed,
	)

	const filter = filters[sheet.id]
	const sheetsWithFilterViews = visibleSheets.filter(
		(source) => source.filterViews?.length,
	)
	const currentFilterView = sheet.filterViews?.find(
		(view) => view.id === filter?.viewId,
	)
	const conditionForColumn =
		filter?.conditions[filter.column] ?? defaultFilterCondition
	const colorFilterMode =
		conditionForColumn.mode === 'fillColor' ||
		conditionForColumn.mode === 'textColor'
			? conditionForColumn.mode
			: undefined
	const bandFill = workbookRowBandFills(sheet)

	function formattedCellColor(
		source: WorkspaceWorkbook['sheets'][number],
		key: string,
	) {
		return workbookFormattedCellColor(source, key, computed, numberFormatter)
	}

	const filterDisplay =
		computed === baseComputed
			? display
			: workbookCellValues(sheet, baseComputed, numberFormatter).display
	const filterCellColor = workbookFilterColors(
		sheet,
		computed === baseComputed
			? conditionalStyle
			: workbookConditionalStyle(
					sheet,
					orderedRules,
					workbookCellValues(sheet, baseComputed, numberFormatter),
					baseComputed,
				),
		baseComputed,
		numberFormatter,
	)

	function columnFilterColors(mode: 'fillColor' | 'textColor') {
		const result = new Map<string, string>()
		if (filter) {
			for (
				let row = filter.top + Number(filter.header);
				row <= filter.bottom;
				row++
			) {
				const key = sheet.rows[row] + ':' + sheet.columns[filter.column]
				const { color, label } = filterCellColor(key, mode, row, filter.column)
				result.set(color, label)
			}
		}
		return result
	}
	const filterColors = colorFilterMode
		? columnFilterColors(colorFilterMode)
		: new Map<string, string>()
	const sortColors =
		filter && props.onCellsChange
			? [
					{
						mode: 'fillColor' as const,
						label: 'Fill colors',
						colors:
							colorFilterMode === 'fillColor'
								? filterColors
								: columnFilterColors('fillColor'),
					},
					{
						mode: 'textColor' as const,
						label: 'Text colors',
						colors:
							colorFilterMode === 'textColor'
								? filterColors
								: columnFilterColors('textColor'),
					},
				].filter(({ colors }) => colors.size > 1)
			: []
	const filterNeedsText =
		conditionForColumn.mode !== 'blank' &&
		conditionForColumn.mode !== 'nonblank' &&
		conditionForColumn.mode !== 'datePeriod' &&
		!colorFilterMode
	const dateRangeFilter =
		conditionForColumn.mode === 'dateBetween' ||
		conditionForColumn.mode === 'dateNotBetween'
	const numericRangeFilter =
		conditionForColumn.mode === 'between' ||
		conditionForColumn.mode === 'notBetween'
	const numericFilter =
		numericRangeFilter || isWorkbookNumericFilter(conditionForColumn.mode)
	const rangeFilter = numericRangeFilter || dateRangeFilter
	const dateFilter =
		dateRangeFilter || isWorkbookDateFilter(conditionForColumn.mode)
	const filterValueScope = 'workbook-filter-values-' + useId()
	const excludedValues = new Set(conditionForColumn.excludedValues)
	const filterValues = filter
		? [
				...new Set(
					sheet.rows
						.slice(filter.top + Number(filter.header), filter.bottom + 1)
						.map((row) =>
							filterDisplay(row + ':' + sheet.columns[filter.column]),
						),
				),
			].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
		: []

	const rowGroups = workbookLineGroups(sheet, 'row')
	const columnGroups = workbookLineGroups(sheet, 'column')
	const hiddenRows = workbookHiddenLineIndexes(sheet, 'row')
	const hiddenColumns = workbookHiddenLineIndexes(sheet, 'column')
	if (hiddenRows.size === sheet.rows.length) hiddenRows.delete(0)
	if (hiddenColumns.size === sheet.columns.length) hiddenColumns.delete(0)
	for (const row of sheetFilters.get(sheet.id)?.rows ?? []) {
		if (
			activeThread?.anchor.kind === 'workbook-cell' &&
			activeThread.anchor.sheetId === sheet.id &&
			activeThread.anchor.rowId === sheet.rows[row]
		)
			continue
		hiddenRows.add(row)
	}

	const rowOutsideEmbed = (index: number) =>
		!!embeddedRange &&
		(index < embeddedRange.top || index > embeddedRange.bottom)
	const columnOutsideEmbed = (index: number) =>
		!!embeddedRange &&
		(index < embeddedRange.left || index > embeddedRange.right)
	if (embeddedRange) {
		sheet.rows.forEach((_, index) => {
			if (rowOutsideEmbed(index)) hiddenRows.add(index)
		})
		sheet.columns.forEach((_, index) => {
			if (columnOutsideEmbed(index)) hiddenColumns.add(index)
		})
	}

	const cutSource =
		cutRange?.from.sheetId === sheet.id ? cutRange.from : undefined
	const cutBounds = cutSource
		? {
				top: sheet.rows.indexOf(cutSource.rows[0]!),
				bottom: sheet.rows.indexOf(cutSource.rows.at(-1)!),
				left: sheet.columns.indexOf(cutSource.columns[0]!),
				right: sheet.columns.indexOf(cutSource.columns.at(-1)!),
			}
		: undefined
	const mergedCells = resolveWorkbookMerges(sheet)
	const visibleMerges = new Set(mergedCells.values())
	for (const merge of visibleMerges) {
		const { top, bottom, left, right } = merge
		for (let row = top; row <= bottom; row++) {
			if (!hiddenRows.has(row)) continue
			visibleMerges.delete(merge)
			break
		}
		if (!visibleMerges.has(merge)) continue
		for (let column = left; column <= right; column++) {
			if (!hiddenColumns.has(column)) continue
			visibleMerges.delete(merge)
			break
		}
	}
	function visibleMergeAt(row: number, column: number) {
		const merge = mergedCells.get(sheet.rows[row] + ':' + sheet.columns[column])
		return merge && visibleMerges.has(merge) ? merge : undefined
	}
	function setFilterCondition(next: FilterCondition | undefined) {
		if (!filter) return
		setFilters((current) => ({
			...current,
			[sheet.id]: {
				...filter,
				conditions: { ...filter.conditions, [filter.column]: next },
			},
		}))
	}

	function writeLineGroup(group: WorkbookLineGroup, remove = false) {
		if (!props.onLineGroup) return
		try {
			props.onLineGroup({
				sheet_id: sheet.id,
				group_id: group.id,
				group: remove ? null : group,
			})
			setError('')
		} catch (error) {
			setError(
				error instanceof Error ? error.message : 'Could not change the group.',
			)
		}
	}
	function createLineGroup(
		axis: WorkbookLineGroup['axis'],
		endpoints?: [string, string],
	) {
		const rows = axis === 'row'
		const lines = rows ? sheet.rows : sheet.columns
		const first =
			endpoints?.[0] ??
			(selection && lines[rows ? selection.top : selection.left])
		const last =
			endpoints?.[1] ??
			(selection && lines[rows ? selection.bottom : selection.right])
		if (first && last && first !== last)
			writeLineGroup({ id: crypto.randomUUID(), axis, first, last })
	}
	function changeSelectedLineGroup(remove: boolean) {
		if (!selection) return
		const wholeRows =
			selection.left === 0 && selection.right === sheet.columns.length - 1
		const wholeColumns =
			selection.top === 0 && selection.bottom === sheet.rows.length - 1
		if (wholeRows === wholeColumns) return
		const axis = wholeRows ? 'row' : 'column'
		const lines = wholeRows ? sheet.rows : sheet.columns
		const first = lines[wholeRows ? selection.top : selection.left]
		const last = lines[wholeRows ? selection.bottom : selection.right]
		if (!first || !last || first === last) return
		const existing = (wholeRows ? rowGroups : columnGroups).find(
			({ group }) => group.first === first && group.last === last,
		)
		if (remove && existing) writeLineGroup(existing.group, true)
		if (!remove && !existing) createLineGroup(axis, [first, last])
	}

	function groupName(group: WorkbookLineGroup, start: number, end: number) {
		return group.axis === 'row'
			? 'rows ' + (start + 1) + ' to ' + (end + 1)
			: 'columns ' + columnLabel(start) + ' to ' + columnLabel(end)
	}
	function toggleLineGroup(group: WorkbookLineGroup) {
		writeLineGroup({ ...group, collapsed: group.collapsed ? undefined : true })
	}
	function groupAnchors(
		groups: typeof rowGroups,
		hidden: Set<number>,
		length: number,
	) {
		const anchors = new Map<number, (typeof rowGroups)[number]>()
		for (const entry of groups) {
			const { start, end, group } = entry
			if (
				groups.some(
					(parent) =>
						parent.group.id !== group.id &&
						parent.group.collapsed &&
						parent.start <= start &&
						parent.end >= end,
				)
			)
				continue
			let index = group.collapsed ? end + 1 : start
			while (index < length && hidden.has(index)) index++
			if (group.collapsed && index >= length) {
				index = start - 1
				while (index >= 0 && hidden.has(index)) index--
			}
			if (
				index >= 0 &&
				index < length &&
				(group.collapsed || index <= end) &&
				!anchors.has(index)
			)
				anchors.set(index, entry)
		}
		return anchors
	}
	const rowGroupAnchors = props.onLineGroup
		? groupAnchors(rowGroups, hiddenRows, sheet.rows.length)
		: undefined
	const columnGroupAnchors = props.onLineGroup
		? groupAnchors(columnGroups, hiddenColumns, sheet.columns.length)
		: undefined
	function setActiveGroupCollapsed(collapsed: boolean) {
		const rowGroup = rowGroupAnchors?.get(activeRow)
		const columnGroup = columnGroupAnchors?.get(activeColumn)
		const groupAtAnchor = [rowGroup, columnGroup].filter(
			(entry) => entry && Boolean(entry.group.collapsed) !== collapsed,
		)
		const exactGroup =
			selection &&
			[...rowGroups, ...columnGroups].find(
				({ group, start, end }) =>
					Boolean(group.collapsed) !== collapsed &&
					(group.axis === 'row'
						? selection.left === 0 &&
							selection.right === sheet.columns.length - 1 &&
							selection.top === start &&
							selection.bottom === end
						: selection.top === 0 &&
							selection.bottom === sheet.rows.length - 1 &&
							selection.left === start &&
							selection.right === end),
			)
		const entry =
			exactGroup || (groupAtAnchor.length === 1 ? groupAtAnchor[0] : undefined)
		if (!entry) return

		const { group, start, end } = entry
		if (collapsed) {
			const rows = group.axis === 'row'
			const active = rows ? activeRow : activeColumn
			if (active >= start && active <= end) {
				const next = rows ? nextVisibleRow : nextVisibleColumn
				const length = rows ? sheet.rows.length : sheet.columns.length
				const after = next(end + 1, 1)
				const target = after < length ? after : next(start - 1, -1)
				if (target >= 0)
					focusCell(rows ? target : activeRow, rows ? activeColumn : target)
			}
		}
		toggleLineGroup(group)
	}

	function groupToggle(entry: (typeof rowGroups)[number] | undefined) {
		if (!entry) return null
		const { group, start, end } = entry
		const label =
			(group.collapsed ? 'Expand ' : 'Collapse ') + groupName(group, start, end)
		return (
			<span
				{...css({
					'--position': 'absolute',
					'--inset-inline-start': '1px',
					'--top': '50%',
					'--transform': 'translateY(-50%)',
					'--display': 'flex',
					'--z-index': 1,
				})}
			>
				<Button
					variant="ghost"
					type="button"
					aria-label={label}
					title={label}
					aria-expanded={!group.collapsed}
					{...css({
						'--min-width': '0',
						'--width': '14px',
						'--height': '18px',
						'--padding': 0,
						'--font-size': '13px',
					})}
					onClick={() => toggleLineGroup(group)}
				>
					<span aria-hidden="true">{group.collapsed ? '+' : '−'}</span>
				</Button>
			</span>
		)
	}

	function closeFilter() {
		setFilters((current) => {
			const next = { ...current }
			delete next[sheet.id]
			return next
		})
		filterButton.current?.focus()
	}

	function findPattern(query: string, all = false) {
		return workbookFindPattern(
			query,
			{ regex: findRegex, matchCase, matchEntireCell, all },
			regexEngine,
		)
	}

	function isFormula(cell: (typeof sheet.cells)[string]) {
		return cell.format !== 'text' && cell.input.startsWith('=')
	}

	function findMatches(query: string): Array<WorkbookFindMatch> {
		if (!query || invalidFindRange) return []
		const needle = findPattern(query)
		if (!needle) return []
		const matches: Array<WorkbookFindMatch> = []
		const sources = findRange
			? visibleSheets.filter((source) => source.id === findRange.sheetId)
			: findAcrossSheets
				? visibleSheets
				: [sheet]
		for (const source of sources) {
			const top = findRange ? source.rows.indexOf(findRange.firstRow) : 0
			const bottom = findRange
				? source.rows.indexOf(findRange.lastRow)
				: source.rows.length - 1
			const left = findRange ? source.columns.indexOf(findRange.firstColumn) : 0
			const right = findRange
				? source.columns.indexOf(findRange.lastColumn)
				: source.columns.length - 1
			if (top < 0 || bottom < top || left < 0 || right < left) continue
			const excludedRows =
				source.id === sheet.id && !findAcrossSheets
					? hiddenRows
					: workbookHiddenLineIndexes(source, 'row')
			const excludedColumns =
				source.id === sheet.id && !findAcrossSheets
					? hiddenColumns
					: workbookHiddenLineIndexes(source, 'column')
			for (let row = top; row <= bottom; row++) {
				if (excludedRows.has(row)) continue
				for (let column = left; column <= right; column++) {
					if (excludedColumns.has(column)) continue
					const key = source.rows[row] + ':' + source.columns[column]
					const cell = source.cells[key]
					if (!cell && (replaceOpen || !computed?.spillOrigin(source.id, key)))
						continue
					const formula = cell && isFormula(cell)
					if (replaceOpen && formula && !includeFormulas) continue
					const value =
						replaceOpen || (includeFormulas && formula)
							? (cell?.input ?? '')
							: formatWorkbookValue(
									computed?.(source.id, key) ?? cell?.input ?? '',
									cell?.format ?? computed?.format(source.id, key),
									computed?.number(source.id, key) ?? workbookCellNumber(cell),
									cell?.numberFormatCode,
									numberFormatter?.format,
								)
					if (needle.test(value))
						matches.push({ sheetId: source.id, row, column })
				}
			}
		}
		return matches
	}

	function resolveFindRange(value: string) {
		const bounds = resolveWorkbookRangeDraft(value.trim())
		const destination =
			bounds && workbook && resolveWorkbookNamedRange(workbook, bounds)
		return destination && !destination.sheet.hidden ? bounds : undefined
	}

	const invalidFindRange =
		findRangeDraft !== undefined && !resolveFindRange(findRangeDraft)
	const invalidFindPattern =
		findRegex && Boolean(findQuery && regexEngine && !findPattern(findQuery))
	const matches = findOpen ? findMatches(findQuery) : []
	const matchIndex = matches.length ? findIndex % matches.length : 0
	const match = matches[matchIndex]

	function revealMatch(next: WorkbookFindMatch | undefined) {
		if (!next) return
		if (next.sheetId !== sheet.id) {
			setReveal(next)
			pendingFindReveal.current = next
			setSelected(next.sheetId)
			return
		}
		mountCell(next.row, next.column)?.scrollIntoView({
			block: 'nearest',
			inline: 'nearest',
		})
	}

	function stepMatch(direction: number) {
		if (!matches.length) return
		const next = (matchIndex + direction + matches.length) % matches.length
		setFindIndex(next)
		revealMatch(matches[next])
	}

	function replaceMatches(all: boolean) {
		if (!props.onCellsChange || !findQuery || !match) return
		const pattern = findPattern(findQuery, all)
		if (!pattern) return
		try {
			const batches = new Map<string, Array<WorkbookCellUpdate>>()
			for (const { sheetId, row, column } of all ? matches : [match]) {
				const source = visibleSheets.find(({ id }) => id === sheetId)
				if (!source) continue
				const key = source.rows[row] + ':' + source.columns[column]
				const cell = source.cells[key]
				if (!cell) continue
				const formula = isFormula(cell)
				if (formula && !includeFormulas) continue
				const input = pattern.replace(cell.input, replacement)
				if (input !== cell.input) {
					const updates = batches.get(sheetId) ?? []
					updates.push({
						key,
						input,
						format: !formula && input.startsWith('=') ? 'text' : undefined,
					})
					batches.set(sheetId, updates)
				}
			}
			const changes = Array.from(batches, ([sheetId, updates]) => ({
				sheetId,
				updates,
			}))
			if (changes.length === 1)
				writeCells(changes[0]!.sheetId, changes[0]!.updates)
			else if (changes.length > 1) {
				props.onCellBatchesChange?.(changes)
				setError('')
			}
		} catch (error) {
			setError(
				error instanceof Error ? error.message : 'Could not replace the cells.',
			)
		}
		if (all) setFindIndex(0)
	}

	function closeFind() {
		setFindOpen(false)
		setReplaceOpen(false)
		setIncludeFormulas(false)
		setFindRange(undefined)
		setFindRangeDraft(undefined)
		setFindAcrossSheets(false)
		if (
			!match ||
			match.sheetId !== sheet.id ||
			!focusCell(match.row, match.column)
		)
			findButton.current?.focus()
	}

	const selectionLimits = embeddedRange ?? {
		top: 0,
		left: 0,
		bottom: sheet.rows.length - 1,
		right: sheet.columns.length - 1,
	}
	const selection =
		range?.sheetId === sheet.id
			? {
					top: Math.max(
						selectionLimits.top,
						Math.min(range.anchor[0], range.end[0]),
					),
					bottom: Math.min(
						selectionLimits.bottom,
						Math.max(range.anchor[0], range.end[0]),
					),
					left: Math.max(
						selectionLimits.left,
						Math.min(range.anchor[1], range.end[1]),
					),
					right: Math.min(
						selectionLimits.right,
						Math.max(range.anchor[1], range.end[1]),
					),
				}
			: undefined
	const multipleSelected =
		selection &&
		(selection.top !== selection.bottom || selection.left !== selection.right)

	const summary = {
		count: 0,
		sum: 0,
		numericCount: 0,
		minimum: Infinity,
		maximum: -Infinity,
	}
	if (selection && multipleSelected) {
		const columns = sheet.columns.slice(selection.left, selection.right + 1)
		for (const row of sheet.rows.slice(selection.top, selection.bottom + 1)) {
			for (const column of columns) {
				const key = row + ':' + column
				const cell = sheet.cells[key]
				if (
					cell?.input ||
					cell?.checkbox ||
					computed?.result(sheet.id, key) !== undefined
				)
					summary.count++
				const number = cellNumber(key)
				if (number !== undefined) {
					summary.sum += number
					summary.numericCount++
					summary.minimum = Math.min(summary.minimum, number)
					summary.maximum = Math.max(summary.maximum, number)
				}
			}
		}
	}

	const summaryValues = {
		...summary,
		average: summary.sum / summary.numericCount,
	}
	const summaryOptions = (
		Object.keys(summaryLabels) as Array<keyof typeof summaryLabels>
	).filter(
		(kind) =>
			summary.numericCount > 0 || kind === 'count' || kind === 'numericCount',
	)
	const visibleSummary = summaryOptions.includes(summaryKind)
		? summaryKind
		: 'count'

	const [selectedRow, selectedColumn] =
		range?.sheetId === sheet.id ? (range.active ?? range.end) : [0, 0]
	const activeRow = hiddenRows.has(selectedRow)
		? sheet.rows.findIndex((_, index) => !hiddenRows.has(index))
		: selectedRow
	const activeColumn = hiddenColumns.has(selectedColumn)
		? sheet.columns.findIndex((_, index) => !hiddenColumns.has(index))
		: selectedColumn

	// Preserve the logical row and column indexes for keyboard navigation,
	// including hidden lines, without building an editor for every address.
	const retainedRows = new Set<number>([activeRow])
	const retainedCells = new Set<string>()
	function retain(row: number, column: number) {
		retainedRows.add(row)
		retainedCells.add(sheet.rows[row] + ':' + sheet.columns[column])
	}
	if (viewport) {
		retain(activeRow, activeColumn)
		if (reveal?.sheetId === sheet.id) retain(reveal.row, reveal.column)
		if (pendingNamedRange?.sheetId === sheet.id)
			retain(...pendingNamedRange.end)
		if (
			activeThread?.anchor.kind === 'workbook-cell' &&
			activeThread.anchor.sheetId === sheet.id
		)
			retain(
				sheet.rows.indexOf(activeThread.anchor.rowId),
				sheet.columns.indexOf(activeThread.anchor.columnId),
			)
		const rowIndexes = new Map(sheet.rows.map((id, i) => [id, i]))
		// These cells can change the height of a line or overlap a visible cell.
		function retainKey(key: string) {
			const row = rowIndexes.get(key.split(':')[0]!)
			if (row !== undefined) retainedRows.add(row)
			retainedCells.add(key)
		}
		if (draft) retainKey(draft.key)
		for (const [key, cell] of Object.entries(sheet.cells)) {
			if (cell.wrap || cell.rotation || cell.fontSize || cell.overflow)
				retainKey(key)
		}
		for (const chart of sheet.charts ?? []) {
			if (chart.placement)
				retainKey(chart.placement.row + ':' + chart.placement.column)
		}
		for (const merge of visibleMerges) {
			for (let i = merge.top; i <= merge.bottom; i++) retainedRows.add(i)
		}
	}
	function inWindow(rowIndex: number, columnIndex?: number) {
		if (!viewport) return true
		const inRow =
			rowIndex < frozenRows ||
			(rowIndex >= viewport.rows[0] && rowIndex < viewport.rows[1])
		const row = sheet.rows[rowIndex]!
		if (columnIndex === undefined)
			return (
				inRow ||
				retainedRows.has(rowIndex) ||
				sizing?.columns ||
				sizing?.rows?.has(row)
			)
		const column = sheet.columns[columnIndex]!
		if (
			sizing?.columns?.has(column) ||
			sizing?.rows?.has(row) ||
			retainedCells.has(row + ':' + column)
		)
			return true
		return (
			inRow &&
			(columnIndex < frozenColumns ||
				(columnIndex >= viewport.columns[0] &&
					columnIndex < viewport.columns[1]))
		)
	}
	const activeRowId = sheet.rows[activeRow]
	const activeColumnId = sheet.columns[activeColumn]
	const statsColumnIndex = statsColumn ? sheet.columns.indexOf(statsColumn) : -1
	const statsKeys =
		statsColumnIndex >= 0
			? sheet.rows.map((row) => row + ':' + statsColumn)
			: []
	const duplicateReview =
		props.onCellsChange && statsColumnIndex >= 0
			? columnDuplicateReview(statsColumnIndex)
			: undefined
	const statsOutliers = workbookOutlierIndexes(
		statsKeys.map(cellNumber),
	).filter(
		(row) => !hiddenRows.has(row) && !hiddenColumns.has(statsColumnIndex),
	)
	const statsSuggestions = [
		...(props.onCellsChange && statsKeys.length
			? (
					[
						['Trim extra spaces', trimWorkbookWhitespace(sheet, statsKeys)],
						[
							'Convert text to numbers',
							convertWorkbookNumericText(sheet, statsKeys),
						],
					] as const
				).flatMap(([label, updates]) =>
					updates.length
						? [
								{
									label,
									detail:
										updates.length === 1 ? '1 cell' : updates.length + ' cells',
									apply: () => {
										writeCells(sheet.id, updates)
									},
								},
							]
						: [],
				)
			: []),
		...(props.onCellsChange
			? workbookCapitalizationSuggestions(sheet, statsKeys).map(
					({ label, variants, updates }) => ({
						label: 'Use “' + label + '”',
						detail:
							variants.join(', ') +
							' · ' +
							(updates.length === 1 ? '1 cell' : updates.length + ' cells'),
						apply: () => {
							writeCells(sheet.id, updates)
						},
					}),
				)
			: []),
		...(duplicateReview
			? [
					{
						label: 'Review duplicate rows',
						detail:
							duplicateReview.count === 1
								? '1 repeated value'
								: duplicateReview.count + ' repeated values',
						actionLabel: 'Review',
						apply: () => {
							setError('')
							setStatsColumn(undefined)
							setDuplicatesRange({
								...duplicateReview.range,
								sheetId: sheet.id,
								initialColumn: statsColumn,
							})
						},
					},
				]
			: []),
		...statsOutliers.map((row) => ({
			label: 'Unusual value in ' + formatAddress(row, statsColumnIndex),
			detail: display(statsKeys[row]!),
			actionLabel: 'Show cell',
			apply: () => {
				const cell = mountCell(row, statsColumnIndex)
				statsFinalFocus.current = cell?.querySelector('input') ?? null
				cell?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
				setStatsColumn(undefined)
			},
		})),
	]
	const activeKey =
		activeRowId && activeColumnId
			? activeRowId + ':' + activeColumnId
			: undefined

	function formatAddress(row: number, column: number) {
		return columnLabel(column) + (row + 1)
	}

	function toggleFormulaHelp(event: React.KeyboardEvent<HTMLInputElement>) {
		if (
			event.key !== 'F1' ||
			!event.shiftKey ||
			event.altKey ||
			event.ctrlKey ||
			event.metaKey ||
			!(formulaDraft?.input ?? cellFormula).startsWith('=')
		)
			return false
		event.preventDefault()
		setFormulaHelpVisible((visible) => !visible)
		return true
	}

	function arrayFormulaShortcut(
		event: React.KeyboardEvent<HTMLInputElement>,
		input: string | undefined,
	) {
		if (
			event.key !== 'Enter' ||
			!event.shiftKey ||
			!(event.ctrlKey || event.metaKey) ||
			event.altKey ||
			!input?.startsWith('=') ||
			!input.slice(1).trim()
		)
			return undefined
		return /^=\s*ARRAYFORMULA\s*\(/i.test(input)
			? input
			: '=ARRAYFORMULA(' + input.slice(1) + ')'
	}

	function finishFormula(save: boolean, replacement?: string) {
		if (!formulaDraft) return
		setFormulaDraft(undefined)
		const origin = workbook?.sheets.find(
			(item) => item.id === formulaDraft.sheetId,
		)
		if (!origin) return
		if (sheet.id !== origin.id) setSelected(origin.id)
		const input = replacement ?? formulaDraft.input
		if (save && input !== (origin.cells[formulaDraft.key]?.input ?? ''))
			writeCells(origin.id, [
				typedCellUpdate(origin, { key: formulaDraft.key, input }),
			])
	}

	function cycleReferenceAtCaret(editor: HTMLInputElement) {
		const start = editor.selectionStart ?? editor.value.length
		return cycleWorkbookReference(
			editor.value,
			start,
			editor.selectionEnd ?? start,
		)
	}

	function lockCellFormulaReference(key: string, editor: HTMLInputElement) {
		const changed = cycleReferenceAtCaret(editor)
		if (!changed) return false
		cellFormulaCaret.current = { editor, end: changed.end }
		setDraft({ key, input: changed.input })
		return true
	}

	function lockFormulaReference(key: string) {
		const editor = formulaInput.current
		if (!editor || !props.onCellsChange) return false
		const changed = cycleReferenceAtCaret(editor)
		if (!changed) return false
		const previous = formulaDraft?.reference
		formulaCaret.current = changed.end
		setSuggestFunctions(false)
		setFormulaDraft({
			sheetId: formulaDraft?.sheetId ?? sheet.id,
			key: formulaDraft?.key ?? key,
			input: changed.input,
			reference:
				previous?.start === changed.from && previous.end === changed.to
					? { ...previous, end: changed.end }
					: undefined,
		})
		return true
	}

	function pickFormulaReference(row: number, column: number, extend: boolean) {
		const editor = formulaInput.current
		if (
			!editor ||
			document.activeElement !== editor ||
			!formulaDraft?.input.startsWith('=')
		)
			return false
		const start = editor.selectionStart ?? editor.value.length
		const end = editor.selectionEnd ?? start
		const previous = formulaDraft.reference
		const replacePrevious = previous && start === end && start === previous.end
		const from = replacePrevious ? previous.start : start
		const to = replacePrevious ? previous.end : end
		if (
			!replacePrevious &&
			!/[=(,+\-*/^<>&:;]\s*$/.test(editor.value.slice(0, from))
		)
			return false
		const anchor: [number, number] =
			extend && replacePrevious && previous.sheetId === sheet.id
				? previous.anchor
				: [row, column]
		const first = formatAddress(
			Math.min(anchor[0], row),
			Math.min(anchor[1], column),
		)
		const last = formatAddress(
			Math.max(anchor[0], row),
			Math.max(anchor[1], column),
		)
		const address = first === last ? first : first + ':' + last
		const reference =
			formulaDraft.sheetId === sheet.id
				? address
				: "'" + sheet.name.replaceAll("'", "''") + "'!" + address
		setFormulaDraft({
			...formulaDraft,
			input: editor.value.slice(0, from) + reference + editor.value.slice(to),
			reference: {
				sheetId: sheet.id,
				start: from,
				end: from + reference.length,
				anchor,
				target: [row, column],
			},
		})
		return true
	}

	function formulaReferenceIncludes(row: number, column: number) {
		const reference = formulaDraft?.reference
		return Boolean(
			reference?.sheetId === sheet.id &&
			row >= Math.min(reference.anchor[0], reference.target[0]) &&
			row <= Math.max(reference.anchor[0], reference.target[0]) &&
			column >= Math.min(reference.anchor[1], reference.target[1]) &&
			column <= Math.max(reference.anchor[1], reference.target[1]),
		)
	}

	const address =
		selection && multipleSelected
			? formatAddress(selection.top, selection.left) +
				':' +
				formatAddress(selection.bottom, selection.right)
			: formatAddress(activeRow, activeColumn)

	function openFilter(column?: number) {
		if (filter) {
			const targetColumn =
				column !== undefined && column >= filter.left && column <= filter.right
					? column
					: filter.column
			if (targetColumn !== filter.column) {
				setFilters((current) => ({
					...current,
					[sheet.id]: { ...filter, column: targetColumn },
				}))
			}
			const { mode } = filter.conditions[targetColumn] ?? defaultFilterCondition
			const filterControl =
				(mode === 'blank' || mode === 'nonblank'
					? null
					: filterInput.current) ?? filterConditionButton.current
			filterControl?.focus()
			return
		}
		setFilters((current) => ({
			...current,
			[sheet.id]: {
				top: multipleSelected ? selection.top : 0,
				bottom: multipleSelected ? selection.bottom : sheet.rows.length - 1,
				left: multipleSelected ? selection.left : 0,
				right: multipleSelected ? selection.right : sheet.columns.length - 1,
				column: multipleSelected
					? Math.min(
							selection.right,
							Math.max(selection.left, column ?? selection.left),
						)
					: activeColumn,
				conditions: {},
				header: false,
			},
		}))
	}

	function columnFilterControl(index: number) {
		if (!filter || index < filter.left || index > filter.right) return null
		const filtered = sheetFilters.get(sheet.id)?.columns.has(index)
		const label = 'Edit filter for column ' + columnLabel(index)
		return (
			<span
				{...css({
					'--position': 'absolute',
					'--inset-inline-end': '6px',
					'--top': '50%',
					'--transform': 'translateY(-50%)',
					'--display': 'flex',
				})}
			>
				<ControlTooltip
					trigger={
						<Button
							variant="ghost"
							type="button"
							aria-label={filtered ? label + ', filter active' : label}
							{...css({
								'--width': '24px',
								'--height': '24px',
								'--padding': 0,
								'--color': filtered ? colors.primary : colors.textMuted,
								'--background': filtered
									? colors.primarySoftest
									: 'transparent',
							})}
							onClick={() => openFilter(index)}
						>
							{renderIcon('filter', { size: '13px' })}
						</Button>
					}
				>
					{filtered ? 'Filter active' : label}
				</ControlTooltip>
			</span>
		)
	}

	function openSavedFilter(view: WorkbookFilterView, source = sheet) {
		const filter = savedWorkbookFilter(source, view)
		if (!filter) {
			setError('The filter view range is no longer available.')
			return
		}
		setFilters((current) => ({ ...current, [source.id]: filter }))
		if (source.id !== sheet.id) setSelected(source.id)
		setError('')
	}

	async function copyFilterViewLink(view: WorkbookFilterView) {
		if (!props.workbookHref) return
		try {
			const url = new URL(props.workbookHref, window.location.origin)
			url.searchParams.set('filterView', view.id)
			await navigator.clipboard.writeText(url.href)
			setFilterLinkCopied(view.id)
			setError('')
		} catch {
			setError('Could not copy the filter view link.')
		}
	}

	function openFilterViewDraft(view?: WorkbookFilterView) {
		const range = filter ??
			selection ?? {
				top: 0,
				left: 0,
				bottom: sheet.rows.length - 1,
				right: sheet.columns.length - 1,
			}
		const first = formatAddress(range.top, range.left)
		const last = formatAddress(range.bottom, range.right)
		setFilterViewDraft({
			id: view?.id,
			name: view?.name ?? '',
			address: first === last ? first : first + ':' + last,
			header: filter?.header ?? true,
		})
	}

	function saveFilterView() {
		if (!filterViewDraft || !props.onFilterViewChange) return
		const name = workbookFilterViewNameSchema.safeParse(filterViewDraft.name)
		const range = resolveWorkbookAddress(sheet, filterViewDraft.address)
		if (!name.success || !range) return
		const id = filterViewDraft.id ?? crypto.randomUUID()
		const view = {
			id,
			name: name.data,
			...range.bounds,
			header: filterViewDraft.header,
			conditions: Object.fromEntries(
				Object.entries(filter?.conditions ?? {}).flatMap(
					([index, condition]) => {
						const column = Number(index)
						return condition && column >= range.left && column <= range.right
							? [[sheet.columns[column]!, condition]]
							: []
					},
				),
			),
		}
		try {
			props.onFilterViewChange(sheet.id, id, view)
			const saved = savedWorkbookFilter(sheet, view)!
			setFilters((current) => ({
				...current,
				[sheet.id]: {
					...saved,
					column: Math.max(
						range.left,
						Math.min(range.right, filter?.column ?? range.left),
					),
				},
			}))
			setFilterViewDraft(undefined)
			setError('')
		} catch (error) {
			setFilterViewDraft({
				...filterViewDraft,
				error:
					error instanceof Error
						? error.message
						: 'Could not save the filter view.',
			})
		}
	}

	function removeFilterView() {
		if (!currentFilterView || !filter) return
		try {
			props.onFilterViewChange?.(sheet.id, currentFilterView.id, null)
			setFilters((current) => ({
				...current,
				[sheet.id]: { ...filter, viewId: undefined },
			}))
			setError('')
		} catch (error) {
			setError(
				error instanceof Error
					? error.message
					: 'Could not remove the filter view.',
			)
		}
	}

	function nextVisibleRow(row: number, step: number) {
		while (step !== 0 && hiddenRows.has(row)) row += step
		return row
	}

	function nextVisibleColumn(column: number, step: number) {
		while (step !== 0 && hiddenColumns.has(column)) column += step
		return column
	}

	function changeLineVisibility(
		axis: 'row' | 'column',
		hidden: boolean,
		selectedIds?: Array<string>,
	) {
		const rows = axis === 'row'
		const lines = rows ? sheet.rows : sheet.columns
		const ids =
			selectedIds ??
			(hidden
				? lines.slice(
						rows
							? (selection?.top ?? activeRow)
							: (selection?.left ?? activeColumn),
						(rows
							? (selection?.bottom ?? activeRow)
							: (selection?.right ?? activeColumn)) + 1,
					)
				: rows
					? sheet.hiddenRows
					: sheet.hiddenColumns)
		if (!ids?.length || !props.onLineVisibility) return false
		try {
			props.onLineVisibility({ sheet_id: sheet.id, axis, ids, hidden })
			setRange(undefined)
			setError('')
			return true
		} catch (error) {
			setError(
				error instanceof Error ? error.message : 'Could not change visibility.',
			)
			return false
		}
	}

	function changeSelectedLineVisibility(
		axis: 'row' | 'column',
		hidden: boolean,
	) {
		const rows = axis === 'row'
		const lines = rows ? sheet.rows : sheet.columns
		const active = rows ? activeRow : activeColumn
		const start = (rows ? selection?.top : selection?.left) ?? active
		const end = (rows ? selection?.bottom : selection?.right) ?? active
		if (!hidden) {
			const explicitlyHidden = new Set(
				rows ? sheet.hiddenRows : sheet.hiddenColumns,
			)
			changeLineVisibility(
				axis,
				false,
				lines.slice(start, end + 1).filter((id) => explicitlyHidden.has(id)),
			)
			return
		}
		if (!changeLineVisibility(axis, true)) return
		if (active < start || active > end) return
		const next = rows ? nextVisibleRow : nextVisibleColumn
		const after = next(end + 1, 1)
		const target = after < lines.length ? after : next(start - 1, -1)
		if (target >= 0)
			focusCell(rows ? target : activeRow, rows ? activeColumn : target)
	}

	function arrowTarget(
		row: number,
		column: number,
		y: number,
		x: number,
	): [number, number] {
		const merge = visibleMergeAt(row, column)
		const endRow = y > 0 ? (merge?.bottom ?? row) : row
		const endColumn = x > 0 ? (merge?.right ?? column) : column
		return [nextVisibleRow(endRow + y, y), nextVisibleColumn(endColumn + x, x)]
	}

	function movePage(axis: 'row' | 'column', step: -1 | 1, extend: boolean) {
		const table = tableRef.current
		const scroller = sheetScroller.current
		const vertical = axis === 'row'
		const lines = vertical
			? table?.tBodies[0]?.rows
			: table?.tHead?.rows[0]?.cells
		if (!table || !scroller || !lines) return
		const frozenProperty = vertical
			? '--frozen-rows-height'
			: '--frozen-columns-width'
		const frozenSize =
			parseFloat(table.style.getPropertyValue(frozenProperty)) || 0
		const extent = vertical ? scroller.clientHeight : scroller.clientWidth
		const pageSize = Math.max(1, extent - frozenSize)
		const index = vertical ? 0 : 1
		const origin: [number, number] = [activeRow, activeColumn]
		let end = origin
		let distance = 0
		while (distance < pageSize) {
			const next = arrowTarget(...end, vertical ? step : 0, vertical ? 0 : step)
			const limit = vertical ? sheet.rows.length : sheet.columns.length
			if (next[index] < 0 || next[index] >= limit) break
			const first = Math.min(end[index], next[index])
			const last = Math.max(end[index], next[index])
			for (let line = first; line < last; line++) {
				const element = lines[vertical ? line : line + 1]
				distance +=
					(vertical ? element?.offsetHeight : element?.offsetWidth) ?? 0
			}
			end = next
		}
		if (end === origin || !focusCell(...end)) return
		if (extend) {
			setRange({
				sheetId: sheet.id,
				anchor: range?.anchor ?? origin,
				end,
			})
		}
	}

	function gridEdge(
		row: number,
		start: boolean,
		wholeSheet: boolean,
	): [number, number] {
		const step = start ? 1 : -1
		return [
			wholeSheet
				? nextVisibleRow(start ? 0 : sheet.rows.length - 1, step)
				: row,
			nextVisibleColumn(start ? 0 : sheet.columns.length - 1, step),
		]
	}

	function dataEdge(row: number, column: number, y: number, x: number) {
		const step = ([row, column]: [number, number]) =>
			arrowTarget(row, column, y, x)
		const inBounds = ([row, column]: [number, number]) =>
			row >= 0 &&
			row < sheet.rows.length &&
			column >= 0 &&
			column < sheet.columns.length
		const hasData = ([row, column]: [number, number]) => {
			const cell = sheet.cells[sheet.rows[row] + ':' + sheet.columns[column]]
			return Boolean(cell?.input || cell?.checkbox)
		}
		let end: [number, number] = [row, column]
		let next = step(end)
		const inRun = hasData(end) && inBounds(next) && hasData(next)
		while (inBounds(next)) {
			const filled = hasData(next)
			if (inRun && !filled) break
			end = next
			if (!inRun && filled) break
			next = step(end)
		}
		return end
	}

	function mountedCell(row: number, column: number) {
		return tableRef.current?.tBodies[0]?.rows[row]?.cells[column + 1]
	}

	// Keyboard jumps and search may land far beyond the mounted rectangle.
	// Event handlers need the input synchronously so focus and blur still commit
	// edits in their original order.
	function mountCell(row: number, column: number) {
		if (
			viewport &&
			!mountedCell(row, column)?.querySelector('input') &&
			sheet.rows[row] &&
			sheet.columns[column]
		)
			flushSync(() => setReveal({ sheetId: sheet.id, row, column }))
		return mountedCell(row, column)
	}

	function focusCell(row: number, column: number, getCell = mountCell) {
		if (
			row < 0 ||
			column < 0 ||
			hiddenRows.has(row) ||
			hiddenColumns.has(column)
		)
			return false
		const merge = visibleMergeAt(row, column)
		if (merge) {
			row = merge.top
			column = merge.left
		}
		const cell = getCell(row, column)
		const input = cell?.querySelector('input')
		if (!input) return false
		input.focus({ preventScroll: true })
		cell?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
		return true
	}

	function moveWithinSelection(
		row: number,
		column: number,
		key: 'Tab' | 'Enter',
		step: number,
	) {
		if (!range || range.sheetId !== sheet.id || !selection || !multipleSelected)
			return false
		const visibleRows = []
		for (let index = selection.top; index <= selection.bottom; index++)
			if (!hiddenRows.has(index)) visibleRows.push(index)
		const rowOffset = visibleRows.indexOf(row)
		const visibleColumns = []
		for (let index = selection.left; index <= selection.right; index++)
			if (!hiddenColumns.has(index)) visibleColumns.push(index)
		const columnOffset = visibleColumns.indexOf(column)
		const width = visibleColumns.length
		const height = visibleRows.length
		if (rowOffset < 0 || columnOffset < 0 || columnOffset >= width) return false
		const byRow = key === 'Tab'
		const stride = byRow ? width : height
		const index = byRow
			? rowOffset * width + columnOffset
			: columnOffset * height + rowOffset
		const total = width * height
		for (let distance = 1; distance < total; distance++) {
			const next = (index + step * distance + total) % total
			const major = Math.floor(next / stride)
			const minor = next % stride
			const active: [number, number] = [
				visibleRows[byRow ? major : minor]!,
				visibleColumns[byRow ? minor : major]!,
			]
			const merge = visibleMergeAt(...active)
			if (merge && (merge.top !== active[0] || merge.left !== active[1]))
				continue
			if (!focusCell(...active)) return false
			setRange({ ...range, active })
			return true
		}
		return false
	}

	// A render has already retained the destination, including on another sheet.
	// Focus a merged cell like a keyboard jump without flushing a second render.
	function focusNamedRange(next: WorkbookSelection) {
		if (currentSheet?.id !== next.sheetId) {
			setError('That range is no longer available.')
			return
		}
		if (!focusCell(...next.end, mountedCell)) {
			setError('That cell is hidden by the filter.')
			return
		}
		setRange(next)
	}

	function goToNamedRange(range: Omit<WorkbookNamedRange, 'name'>) {
		if (!workbook) return
		const destination = resolveWorkbookNamedRange(workbook, range)
		if (!destination) {
			setError('That range is no longer available.')
			return
		}
		if (destination.sheet.hidden) {
			setError('Show the sheet to open this range.')
			return
		}
		const next = {
			sheetId: destination.sheet.id,
			anchor: [destination.top, destination.left] as [number, number],
			end: [destination.bottom, destination.right] as [number, number],
		}
		if (
			next.sheetId === sheet.id &&
			(hiddenRows.has(next.end[0]) || hiddenColumns.has(next.end[1]))
		) {
			setError('That cell is hidden by the filter.')
			return
		}
		setPendingNamedRange(next)
		if (next.sheetId !== sheet.id) setSelected(next.sheetId)
		setAddressDraft(undefined)
		setError('')
	}

	function nameSelection(name: string) {
		if (!props.onNameRange || !activeKey) return false
		const parsed = workbookRangeNameSchema.safeParse(name)
		if (!parsed.success) return false
		try {
			props.onNameRange({
				name: parsed.data,
				sheetId: sheet.id,
				firstRow: sheet.rows[selection?.top ?? activeRow]!,
				lastRow: sheet.rows[selection?.bottom ?? activeRow]!,
				firstColumn: sheet.columns[selection?.left ?? activeColumn]!,
				lastColumn: sheet.columns[selection?.right ?? activeColumn]!,
			})
			setAddressDraft(undefined)
			setError('')
		} catch (error) {
			setError(
				error instanceof Error ? error.message : 'Could not name the range.',
			)
		}
		return true
	}

	function goToAddress(value: string) {
		const name = value.trim().toLowerCase()
		const named = workbook?.namedRanges?.find(
			(range) => range.name.toLowerCase() === name,
		)
		if (named) {
			goToNamedRange(named)
			return
		}
		const parsed = parseWorkbookAddress(value)
		if (!parsed) {
			if (nameSelection(value)) return
			setError(
				'Enter a cell, range, or a name using letters, numbers, or underscores.',
			)
			return
		}
		const { anchor, end } = parsed
		if (
			[anchor, end].some(
				([row, column]) =>
					row >= sheet.rows.length || column >= sheet.columns.length,
			)
		) {
			setError('That address is outside this sheet.')
			return
		}
		if (hiddenRows.has(end[0]) || hiddenColumns.has(end[1])) {
			setError('That cell is hidden.')
			return
		}
		if (!focusCell(...end)) return
		setRange({ sheetId: sheet.id, anchor, end })
		setAddressDraft(undefined)
		setError('')
	}

	function selectWholeLines(
		axis: 'row' | 'column',
		row: number,
		column: number,
	) {
		const top = selection?.top ?? row
		const bottom = selection?.bottom ?? row
		const left = selection?.left ?? column
		const right = selection?.right ?? column
		setRange({
			sheetId: sheet.id,
			active: [row, column],
			anchor: axis === 'row' ? [top, 0] : [0, left],
			end:
				axis === 'row'
					? [bottom, sheet.columns.length - 1]
					: [sheet.rows.length - 1, right],
		})
	}

	function selectDataRegion() {
		const { top, bottom, left, right } = workbookDataRegion(
			sheet,
			activeRow,
			activeColumn,
		)
		setRange({
			sheetId: sheet.id,
			active: [activeRow, activeColumn],
			anchor: [top, left],
			end: [bottom, right],
		})
	}

	function selectWholeSheet(row: number, column: number) {
		setRange({
			sheetId: sheet.id,
			active: [row, column],
			anchor: [selectionLimits.top, selectionLimits.left],
			end: [selectionLimits.bottom, selectionLimits.right],
		})
	}

	function selectHeading(
		axis: 'row' | 'column',
		index: number,
		extend: boolean,
	) {
		const row = axis === 'row' ? index : nextVisibleRow(activeRow, 1)
		const column = axis === 'column' ? index : activeColumn
		if (!focusCell(row, column)) return
		const origin: [number, number] =
			extend && range?.sheetId === sheet.id ? range.anchor : [row, column]
		setRange({
			sheetId: sheet.id,
			active: [row, column],
			anchor: axis === 'row' ? [origin[0], 0] : [0, origin[1]],
			end:
				axis === 'row'
					? [row, sheet.columns.length - 1]
					: [sheet.rows.length - 1, column],
		})
	}

	async function enterAcrossSelection(input: string, origin: [number, number]) {
		if (!props.onCellsChange || !selection || !multipleSelected) return
		try {
			writeCells(
				sheet.id,
				(await repeatWorkbookInput(sheet, selection, origin, input)).map(
					(update) => typedCellUpdate(sheet, update),
				),
			)
		} catch (error) {
			setError(
				error instanceof Error
					? error.message
					: 'Could not fill the selected cells.',
			)
		}
	}

	function selectedCellKeys() {
		const top = selection?.top ?? activeRow
		const left = selection?.left ?? activeColumn
		const rows = sheet.rows.slice(top, (selection?.bottom ?? activeRow) + 1)
		const columns = sheet.columns.slice(
			left,
			(selection?.right ?? activeColumn) + 1,
		)
		return rows.flatMap((row) => columns.map((column) => row + ':' + column))
	}
	const selectedKeys = selectedCellKeys()
	const wrappingModes = new Set(
		selectedKeys.map((key) => {
			const cell = sheet.cells[key]
			return cell?.wrap ? 'wrap' : cell?.overflow ? 'overflow' : 'clip'
		}),
	)
	const wrappingMode =
		wrappingModes.size === 1 ? wrappingModes.values().next().value : ''
	const rotationModes = new Set(
		selectedKeys.map((key) => String(sheet.cells[key]?.rotation ?? 'none')),
	)
	const rotationMode =
		rotationModes.size === 1 ? rotationModes.values().next().value : ''
	const customRotation = rotationDraft?.trim()
		? workbookTextRotationSchema.safeParse(Number(rotationDraft))
		: undefined
	function setTextRotation(rotation: WorkbookTextRotation | null) {
		writeCells(
			sheet.id,
			selectedKeys.map((key) => ({ key, rotation })),
		)
	}
	const textStyles = (
		[
			{ style: 'bold', label: 'Bold' },
			{ style: 'italic', label: 'Italic' },
			{ style: 'underline', label: 'Underline' },
			{ style: 'strikethrough', label: 'Strikethrough' },
		] as const
	).map(({ style, label }) => ({
		style,
		label,
		active:
			selectedKeys.length > 0 &&
			selectedKeys.every((key) => sheet.cells[key]?.[style]),
	}))

	const checkboxSelected =
		selectedKeys.length > 0 &&
		selectedKeys.every((key) => sheet.cells[key]?.checkbox)
	function toggleCheckboxes() {
		if (
			!checkboxSelected &&
			selectedKeys.some((key) => {
				const raw = sheet.cells[key]?.input
				return raw && workbookCellBoolean({ input: display(key) }) === undefined
			})
		) {
			setError('Choose blank or true/false cells to insert checkboxes.')
			return
		}
		setError('')
		writeCells(
			sheet.id,
			selectedKeys.map((key) => ({
				key,
				checkbox: !checkboxSelected,
				input:
					!checkboxSelected && !sheet.cells[key]?.input ? 'FALSE' : undefined,
				format: !checkboxSelected ? null : undefined,
			})),
		)
	}

	function insertTimestamp(
		format: (typeof timestampActions)[number]['format'],
	) {
		if (!activeKey) return
		const now = new Date()
		const pad = (part: number) => String(part).padStart(2, '0')
		const date = [
			now.getFullYear(),
			pad(now.getMonth() + 1),
			pad(now.getDate()),
		].join('-')
		const time = [now.getHours(), now.getMinutes(), now.getSeconds()]
			.map(pad)
			.join(':')
		const input =
			format === 'date' ? date : format === 'time' ? time : date + 'T' + time
		writeCells(sheet.id, [{ key: activeKey, input, format }])
	}

	function formatSelection(format: WorkbookCellFormat | 'automatic') {
		writeCells(
			sheet.id,
			selectedKeys.map((key) => ({
				key,
				format: format === 'automatic' ? null : format,
			})),
		)
	}

	function decimalFormat(key: string, change: 1 | -1) {
		const cell = sheet.cells[key]
		return adjustWorkbookDecimalPlaces(
			cell?.format ?? computed?.format(sheet.id, key),
			cell?.numberFormatCode,
			cellNumber(key),
			change,
		)
	}

	function changeDecimalPlaces(change: 1 | -1) {
		const updates = selectedKeys.flatMap((key) => {
			const numberFormatCode = decimalFormat(key, change)
			return numberFormatCode ? [{ key, numberFormatCode }] : []
		})
		if (updates.length) writeCells(sheet.id, updates)
	}

	function customNumberFormatType(code: string): WorkbookCellFormat | null {
		if (!numberFormatter) return null
		const date = numberFormatter.getFormatDateInfo(code)
		const hasDate = date.year || date.month || date.day
		const hasTime = date.hours || date.minutes || date.seconds
		return date.isDuration
			? 'duration'
			: hasDate
				? hasTime
					? 'datetime'
					: 'date'
				: hasTime
					? 'time'
					: numberFormatter.isTextFormat(code)
						? 'text'
						: null
	}

	const activeFormat = activeKey
		? (sheet.cells[activeKey]?.format ?? computed?.format(sheet.id, activeKey))
		: undefined
	const formatDraftType = numberFormatDraft
		? customNumberFormatType(numberFormatDraft)
		: null
	const dateTimeDraft = numberFormatMode === 'date'
	const numberFormatSample =
		(activeKey &&
		(!dateTimeDraft ||
			isWorkbookDateFormat(activeFormat) ||
			activeFormat === 'duration')
			? cellNumber(activeKey)
			: undefined) ?? (dateTimeDraft ? exampleDateSerial : 1234.5)
	const validNumberFormatDraft = Boolean(
		numberFormatDraft?.trim() &&
		numberFormatter?.isValidFormat(numberFormatDraft) &&
		(!dateTimeDraft ||
			(formatDraftType &&
				(isWorkbookDateFormat(formatDraftType) ||
					formatDraftType === 'duration'))),
	)
	function previewNumberFormat(code: string, sample: number) {
		return formatWorkbookValue(
			String(sample),
			customNumberFormatType(code) ?? undefined,
			sample,
			code,
			numberFormatter?.format,
		)
	}
	function applyNumberFormatCode(
		code: string,
		format: WorkbookCellFormat | null = null,
	) {
		return writeCells(
			sheet.id,
			selectedKeys.map((key) => {
				const current = sheet.cells[key]?.format
				const keepTemporalValue =
					format &&
					(isWorkbookDateFormat(format) || format === 'duration') &&
					(isWorkbookDateFormat(current) || current === 'duration')
				return {
					key,
					format: keepTemporalValue ? current : format,
					numberFormatCode: code,
				}
			}),
		)
	}

	function applyCustomNumberFormat(code: string) {
		if (!validNumberFormatDraft) return
		const format = customNumberFormatType(code)
		if (applyNumberFormatCode(code, format)) setNumberFormatDraft(undefined)
	}

	function copyCellFormatting() {
		if (!activeKey || !props.onCellsChange) return
		const top = selection?.top ?? activeRow
		const left = selection?.left ?? activeColumn
		const bottom = selection?.bottom ?? activeRow
		const right = selection?.right ?? activeColumn
		setCopiedFormatting(
			sheet.rows
				.slice(top, bottom + 1)
				.map((row) =>
					sheet.columns
						.slice(left, right + 1)
						.map((column) =>
							workbookCellFormatting(sheet.cells[row + ':' + column]),
						),
				),
		)
	}

	function cancelFormatPainter() {
		setCopiedFormatting(undefined)
		setPaintMode(undefined)
		paintAnchor.current = undefined
	}

	function applyCopiedFormatting(destination = selection) {
		if (!activeKey || !props.onCellsChange || !copiedFormatting) return
		const top = destination?.top ?? activeRow
		const left = destination?.left ?? activeColumn
		const bottom = destination?.bottom ?? activeRow
		const right = destination?.right ?? activeColumn
		const height = copiedFormatting.length
		const width = copiedFormatting[0]!.length
		const multiple = bottom !== top || right !== left
		const endRow = multiple ? bottom : top + height - 1
		const endColumn = multiple ? right : left + width - 1
		if (endRow >= sheet.rows.length || endColumn >= sheet.columns.length) {
			setError('The copied formatting does not fit on this sheet.')
			return
		}
		const updates: Array<WorkbookCellUpdate> = []
		for (let row = top; row <= endRow; row++) {
			for (let column = left; column <= endColumn; column++) {
				const key = sheet.rows[row] + ':' + sheet.columns[column]
				const style =
					copiedFormatting[(row - top) % height]![(column - left) % width]!
				const target = sheet.cells[key]
				// Plain text also controls how a cell's input is interpreted.
				const preserveTextMode =
					target?.input &&
					(target.format === 'text' ||
						(style.format === 'text' && target.input.startsWith('=')))
				updates.push({
					...style,
					key,
					...(preserveTextMode && { format: target.format ?? null }),
				})
			}
		}
		if (writeCells(sheet.id, updates) && paintMode !== 'repeat')
			cancelFormatPainter()
	}

	function startFormatPaint(event: React.PointerEvent<HTMLTableElement>) {
		if (
			!paintMode ||
			draft ||
			formulaDraft ||
			event.button !== 0 ||
			!event.isPrimary
		)
			return
		const point = workbookCellAtPointer(event)
		if (!point) return
		event.preventDefault()
		event.stopPropagation()
		focusCell(...point)
		paintAnchor.current = point
		event.currentTarget.setPointerCapture(event.pointerId)
	}

	function updateFormatPaint(
		event: React.PointerEvent<HTMLTableElement>,
		finish = false,
	) {
		if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
		const anchor = paintAnchor.current
		const end = workbookCellAtPointer(event)
		if (finish) {
			paintAnchor.current = undefined
			stopDragScroll()
		} else if (anchor) {
			queueDragScroll(event, () => {
				const cell = workbookCellAtPointer(event)
				if (cell && paintAnchor.current === anchor)
					setRange({ sheetId: sheet.id, anchor, end: cell })
			})
		}
		if (!anchor || !end) return
		setRange({ sheetId: sheet.id, anchor, end })
		if (finish)
			applyCopiedFormatting({
				top: Math.min(anchor[0], end[0]),
				bottom: Math.max(anchor[0], end[0]),
				left: Math.min(anchor[1], end[1]),
				right: Math.max(anchor[1], end[1]),
			})
	}

	function startGridSelection(event: React.PointerEvent<HTMLTableElement>) {
		selectionPointer.current = undefined
		if (paintMode) {
			startFormatPaint(event)
			return
		}
		if (
			event.pointerType !== 'mouse' ||
			!event.isPrimary ||
			event.button !== 0 ||
			event.shiftKey ||
			event.altKey ||
			event.metaKey ||
			event.ctrlKey ||
			draft ||
			formulaDraft ||
			!(event.target instanceof HTMLElement) ||
			!event.target.matches(
				'input:not([type="checkbox"]), td[data-workbook-cell]',
			)
		)
			return
		const anchor = workbookCellAtPointer(event)
		if (anchor)
			selectionPointer.current = {
				id: event.pointerId,
				sheetId: sheet.id,
				anchor,
			}
	}

	function updateGridSelection(
		event: React.PointerEvent<HTMLTableElement>,
		finish = false,
	) {
		if (paintMode) {
			updateFormatPaint(event, finish)
			return
		}
		const pointer = selectionPointer.current
		if (pointer?.id !== event.pointerId || pointer.sheetId !== sheet.id) return
		if (finish || !(event.buttons & 1)) {
			selectionPointer.current = undefined
			stopDragScroll()
		}
		if (!finish && !(event.buttons & 1)) return
		const end = workbookCellAtPointer(event)
		if (!pointer.end) {
			if (
				finish ||
				!end ||
				(end[0] === pointer.anchor[0] && end[1] === pointer.anchor[1])
			)
				return
			event.currentTarget.setPointerCapture(event.pointerId)
			focusCell(...pointer.anchor)
		}
		event.preventDefault()
		updateSelectionEnd(pointer, end)
		if (!finish)
			queueDragScroll(event, () => {
				if (selectionPointer.current === pointer)
					updateSelectionEnd(pointer, workbookCellAtPointer(event))
			})
	}

	function updateSelectionEnd(
		pointer: NonNullable<typeof selectionPointer.current>,
		end: [number, number] | undefined,
	) {
		if (!end || (end[0] === pointer.end?.[0] && end[1] === pointer.end[1]))
			return
		pointer.end = end
		setRange({
			sheetId: sheet.id,
			anchor: pointer.anchor,
			end,
			active: pointer.anchor,
		})
	}

	const mergeScope = selection ?? {
		top: activeRow,
		bottom: activeRow,
		left: activeColumn,
		right: activeColumn,
	}
	const overlappingMerges = [...new Set(mergedCells.values())].filter(
		({ top, bottom, left, right }) =>
			bottom >= mergeScope.top &&
			top <= mergeScope.bottom &&
			right >= mergeScope.left &&
			left <= mergeScope.right,
	)
	function updateMerges(mode: 'all' | 'horizontal' | 'vertical' | 'remove') {
		if (!props.onMergesChange) return
		const { top, bottom, left, right } = mergeScope
		const changes: WorkbookMergeChange['changes'] = []
		function add(top: number, bottom: number, left: number, right: number) {
			const id = crypto.randomUUID()
			changes.push({
				id,
				merge: {
					id,
					firstRow: sheet.rows[top]!,
					lastRow: sheet.rows[bottom]!,
					firstColumn: sheet.columns[left]!,
					lastColumn: sheet.columns[right]!,
				},
			})
		}
		if (mode === 'remove')
			for (const { merge } of overlappingMerges)
				changes.push({ id: merge.id, merge: null })
		else if (mode === 'horizontal')
			for (let row = top; row <= bottom; row++) add(row, row, left, right)
		else if (mode === 'vertical')
			for (let column = left; column <= right; column++)
				add(top, bottom, column, column)
		else add(top, bottom, left, right)
		if (!changes.length) return
		if (mode !== 'remove' && hasFormulas && !computed) {
			setError('Wait for the sheet to finish calculating.')
			return
		}
		if (
			mode !== 'remove' &&
			selectedKeys.some(
				(key) =>
					computed?.spillOrigin(sheet.id, key) ||
					computed?.spillRange(sheet.id, key),
			)
		) {
			setError('Choose a range without array formula results to merge cells.')
			return
		}
		try {
			props.onMergesChange({ sheet_id: sheet.id, changes })
			setError('')
		} catch (error) {
			setError(
				error instanceof Error
					? error.message
					: 'Could not change merged cells.',
			)
		}
	}

	function clearFormatting() {
		const updates = clearWorkbookFormatting(sheet, selectedKeys)
		if (updates.length) writeCells(sheet.id, updates)
	}

	const selectedFontSize = selectedKeys.length
		? sheet.cells[selectedKeys[0]!]?.fontSize
		: undefined
	const mixedFontSizes = selectedKeys.some(
		(key) => sheet.cells[key]?.fontSize !== selectedFontSize,
	)
	const selectedFontFamily = sheet.cells[selectedKeys[0] ?? '']?.fontFamily
	const mixedFontFamilies = selectedKeys.some(
		(key) => sheet.cells[key]?.fontFamily !== selectedFontFamily,
	)
	const fontFamilies = new Set<string>(workbookFontFamilies)
	if (selectedFontFamily) fontFamilies.add(selectedFontFamily)

	function commitFontSize() {
		if (fontSizeDraft === undefined) return
		setFontSizeDraft(undefined)
		const text = fontSizeDraft.trim()
		const size = workbookFontSizeSchema
			.nullable()
			.safeParse(text ? Number(text) : null)
		if (!size.success) {
			setError('Enter a font size between 1 and 409 points.')
			return
		}
		writeCells(
			sheet.id,
			selectedKeys.map((key) => ({ key, fontSize: size.data })),
		)
	}

	function setHorizontalAlignment(alignment: WorkbookCellAlignment | null) {
		writeCells(
			sheet.id,
			selectedKeys.map((key) => ({ key, alignment })),
		)
	}

	function setSelectionBorders(preset: WorkbookBorderPreset) {
		if (!selection) return
		const updates = workbookRangeBorders(sheet, selection, preset)
		if (updates.length) writeCells(sheet.id, updates)
	}

	function workbookRangeLabel(range: Omit<WorkbookNamedRange, 'name'>) {
		const destination = workbook && resolveWorkbookNamedRange(workbook, range)
		if (!destination) return
		const first = formatAddress(destination.top, destination.left)
		const last = formatAddress(destination.bottom, destination.right)
		const qualifier =
			destination.sheet.id === sheet.id
				? ''
				: "'" + destination.sheet.name.replaceAll("'", "''") + "'!"
		return qualifier + (first === last ? first : first + ':' + last)
	}

	function openCellLink(key: string, row: number, column: number) {
		setError('')
		const url = sheet.cells[key]?.link ?? ''
		const range = parseOwnRangeLink(url)
		setLinkDraft({
			sheetId: sheet.id,
			key,
			address: formatAddress(row, column),
			url: (range && workbookRangeLabel(range)) || url,
		})
	}

	function workbookRangeUrl(range: Omit<WorkbookNamedRange, 'name'>) {
		if (!props.workbookHref) return
		const url = new URL(props.workbookHref, window.location.origin)
		url.searchParams.set(
			'workbookRange',
			[
				range.sheetId,
				range.firstRow,
				range.firstColumn,
				range.lastRow,
				range.lastColumn,
			].join(':'),
		)
		return url.href
	}

	function resolveWorkbookRangeDraft(value: string) {
		const named = workbook?.namedRanges?.find(
			(range) => range.name.toLowerCase() === value.toLowerCase(),
		)
		if (named) return named
		const split = value.lastIndexOf('!')
		const sheetName = value
			.slice(0, split)
			.trim()
			.replace(/^'(.*)'$/, '$1')
			.replaceAll("''", "'")
		const destination =
			split < 0
				? sheet
				: workbook?.sheets.find(
						(item) => item.name.toLowerCase() === sheetName.toLowerCase(),
					)
		if (!destination) return
		const address = resolveWorkbookAddress(destination, value.slice(split + 1))
		if (address) return { sheetId: destination.id, ...address.bounds }
	}

	function parseOwnRangeLink(value: string) {
		if (!props.workbookHref || !value) return
		const base = new URL(props.workbookHref, window.location.origin)
		const url = URL.parse(value)
		if (
			!url ||
			url.origin !== base.origin ||
			url.pathname !== base.pathname ||
			!Array.from(base.searchParams).every(
				([key, value]) => url.searchParams.get(key) === value,
			)
		)
			return
		return parseWorkbookRangeLink(url.searchParams.get('workbookRange'))
	}

	function followCellRangeLink(event: React.MouseEvent<HTMLAnchorElement>) {
		if (embeddedRange) return
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
		const range = parseOwnRangeLink(event.currentTarget.href)
		if (!range) return
		event.preventDefault()
		goToNamedRange(range)
	}

	function saveCellLink() {
		if (!linkDraft || !props.onCellsChange) return
		const url = linkDraft.url.trim()
		const range = url && props.workbookHref && resolveWorkbookRangeDraft(url)
		const parsed = url
			? workbookLinkSchema.safeParse(range ? workbookRangeUrl(range) : url)
			: undefined
		if (parsed?.success === false) {
			setError(
				props.workbookHref
					? 'Enter a web address or a valid workbook range.'
					: 'Enter a valid HTTP or HTTPS address.',
			)
			return
		}
		if (
			writeCells(linkDraft.sheetId, [
				{ key: linkDraft.key, link: parsed?.data ?? null },
			])
		)
			setLinkDraft(undefined)
	}

	function openMultilineEditor(
		key: string,
		row: number,
		column: number,
		editor?: HTMLInputElement,
	) {
		const inCell = draft?.key === key
		let input =
			(inCell ? (editingInput.current?.value ?? draft.input) : undefined) ??
			sheet.cells[key]?.input ??
			''
		let caret = input.length
		if (editor) {
			const start = inCell
				? (editor.selectionStart ?? input.length)
				: input.length
			const end = inCell ? (editor.selectionEnd ?? start) : start
			input = input.slice(0, start) + '\n' + input.slice(end)
			caret = start + 1
		}
		multilineCaret.current = caret
		setError('')
		setDraft(undefined)
		setMultilineDraft({
			sheetId: sheet.id,
			key,
			address: formatAddress(row, column),
			input,
		})
	}

	function editableCellDate(key: string) {
		const source = sheet.cells[key]
		if (!props.onCellsChange || (source && isFormula(source))) return undefined
		const serial = cellDate(key)
		if (serial === undefined) return undefined
		const date = new Date(
			workbookDateEpoch + Math.floor(serial) * workbookMillisecondsPerDay,
		)
		if (!Number.isFinite(date.getTime())) return undefined
		const iso = date.toISOString().split('T')[0]
		return iso && parseWorkbookFilterDate(iso) !== undefined ? iso : undefined
	}

	function openCellDate(key: string, address: string) {
		const value = editableCellDate(key)
		if (!value) return false
		setError('')
		setDraft(undefined)
		setCellDateDraft({ sheetId: sheet.id, key, address, value })
		return true
	}

	function saveCellDate() {
		if (!cellDateDraft || cellDateDraft.sheetId !== sheet.id) return
		const { key, value } = cellDateDraft
		const day = parseWorkbookFilterDate(value)
		const originalDate = editableCellDate(key)
		if (day === undefined || !originalDate) return
		if (value === originalDate) {
			setCellDateDraft(undefined)
			return
		}
		const source = sheet.cells[key]
		if (!source) return
		const serial = cellDate(key)!
		const input = /^\d{4}-\d{2}-\d{2}(?:[T ].+)?$/.test(source.input)
			? value + source.input.slice(10)
			: String(day + (serial - Math.floor(serial)))
		if (
			writeCells(sheet.id, [
				{
					key,
					input,
					format: source.format
						? undefined
						: input.length > 10
							? 'datetime'
							: 'date',
					numberFormatCode: source.numberFormatCode,
				},
			])
		)
			setCellDateDraft(undefined)
	}

	function openCellNote(key: string, row: number, column: number) {
		setError('')
		setNoteDraft({
			sheetId: sheet.id,
			key,
			address: formatAddress(row, column),
			text: sheet.cells[key]?.note ?? '',
		})
	}

	function splitTextToColumns(separator?: string) {
		if (!selection || !props.onCellsChange) return
		if (hasFormulas && !computed) {
			setSeparatorError('Wait for the sheet to finish calculating.')
			return
		}
		try {
			const updates = splitWorkbookText(
				sheet,
				selection,
				separator,
				isArrayFormulaCell,
			)
			if (!updates) {
				setSeparatorError('Choose a separator to split this selection.')
				return
			}
			setSplitText(false)
			if (updates.length) writeCells(sheet.id, updates)
			else setError('No cells in the selection contain that separator.')
		} catch (error) {
			setSplitText(false)
			setError(
				error instanceof Error
					? error.message
					: 'Could not split the selected text.',
			)
		}
	}

	function trimWhitespace() {
		const updates = trimWorkbookWhitespace(sheet, selectedKeys)
		if (updates.length) writeCells(sheet.id, updates)
	}

	function toggleTextStyle(style: (typeof textStyles)[number]['style']) {
		const active = textStyles.find((option) => option.style === style)?.active
		writeCells(
			sheet.id,
			selectedKeys.map((key) => ({ key, [style]: !active })),
		)
	}

	function insertRangeFunction(name: keyof typeof rangeFunctions) {
		if (!props.onCellsChange || !activeKey) return
		let top = selection?.top ?? activeRow
		let bottom = selection?.bottom ?? activeRow
		let left = selection?.left ?? activeColumn
		let right = selection?.right ?? activeColumn
		let across = top === bottom && left < right
		if (
			!multipleSelected &&
			!sheet.cells[activeKey]?.input &&
			!sheet.cells[activeKey]?.checkbox &&
			!computed?.spillOrigin(sheet.id, activeKey)
		) {
			bottom = activeRow - 1
			while (
				top > 0 &&
				cellNumber(sheet.rows[top - 1] + ':' + sheet.columns[activeColumn]) !==
					undefined
			)
				top--
			if (top > bottom) {
				top = bottom = activeRow
				right = activeColumn - 1
				across = true
				while (
					left > 0 &&
					cellNumber(sheet.rows[activeRow] + ':' + sheet.columns[left - 1]) !==
						undefined
				)
					left--
				if (left > right) {
					setError('Select a range or choose a cell next to your numbers.')
					return
				}
			}
		}

		const targets = across
			? [{ row: top, column: right + 1 }]
			: sheet.columns
					.slice(left, right + 1)
					.map((_, index) => ({ row: bottom + 1, column: left + index }))
		if (
			targets.some(
				({ row, column }) => !sheet.rows[row] || !sheet.columns[column],
			)
		) {
			setError(
				across
					? 'Add a column to the right for the result.'
					: 'Add a row below the selection for the results.',
			)
			return
		}
		const updates = targets.map(({ row, column }) => {
			const first = formatAddress(top, across ? left : column)
			const last = formatAddress(bottom, across ? right : column)
			return {
				key: sheet.rows[row] + ':' + sheet.columns[column],
				input:
					'=' +
					name +
					'(' +
					(first === last ? first : first + ':' + last) +
					')',
			}
		})
		if (
			updates.some(({ key }, index) => {
				const target = targets[index]!
				const cell = sheet.cells[key]
				return (
					cell?.input ||
					cell?.checkbox ||
					cell?.format === 'text' ||
					computed?.spillOrigin(sheet.id, key) ||
					visibleMergeAt(target.row, target.column)
				)
			})
		) {
			setError('The results need empty cells that can contain formulas.')
			return
		}
		writeCells(sheet.id, updates)
	}

	function canFill(direction: WorkbookFillDirection) {
		return Boolean(
			props.onCellsChange &&
			selection &&
			(direction === 'down' || direction === 'up'
				? selection.top < selection.bottom
				: selection.left < selection.right),
		)
	}

	async function fillSelection(direction: WorkbookFillDirection) {
		if (!selection || !canFill(direction)) return
		if (hasFormulas && !computed) {
			setError('Wait for the sheet to finish calculating.')
			return
		}
		try {
			const updates = await fillWorkbookRange(
				sheet,
				selection,
				direction,
				isArrayFormulaCell,
			)
			writeCells(sheet.id, updates)
		} catch (error) {
			setError(
				error instanceof Error
					? error.message
					: 'Could not fill the selection.',
			)
		}
	}

	const activeChart = sheet.charts?.find((chart) => chart.id === activeChartId)
	const placedCharts = new Map(
		(sheet.charts ?? []).flatMap((chart) =>
			chart.placement
				? [[chart.placement.row + ':' + chart.placement.column, chart] as const]
				: [],
		),
	)
	function placeChart(
		chart: WorkbookChart,
		placement?: WorkbookChart['placement'],
	) {
		try {
			props.onChartChange?.(sheet.id, chart.id, { ...chart, placement })
			setActiveChartId(undefined)
			setError('')
		} catch (error) {
			setError(
				error instanceof Error ? error.message : 'Could not place this chart.',
			)
		}
	}

	function movePlacedChart(
		chart: WorkbookChart,
		target:
			| { point: { x: number; y: number } }
			| { step: { x: number; y: number } },
	) {
		const placement = chart.placement
		if (!placement) return
		let row: string | undefined
		let column: string | undefined
		if ('point' in target) {
			const cell = document
				.elementsFromPoint(target.point.x, target.point.y)
				.find(
					(element): element is HTMLTableCellElement =>
						element instanceof HTMLTableCellElement &&
						element.dataset.workbookSheet === sheet.id &&
						Boolean(element.dataset.workbookCell),
				)
			row = cell?.dataset.workbookRow
			column = cell?.dataset.workbookColumn
		} else {
			const r = sheet.rows.indexOf(placement.row)
			const c = sheet.columns.indexOf(placement.column)
			row =
				sheet.rows[
					target.step.y ? nextVisibleRow(r + target.step.y, target.step.y) : r
				]
			column =
				sheet.columns[
					target.step.x
						? nextVisibleColumn(c + target.step.x, target.step.x)
						: c
				]
		}
		if (
			!row ||
			!column ||
			(row === placement.row && column === placement.column)
		)
			return
		placeChart(chart, { ...placement, row, column })
		if ('step' in target)
			requestAnimationFrame(() =>
				document.getElementById('move-chart-' + chart.id)?.focus(),
			)
	}

	function openSparklineDialog() {
		if (!selection || !props.onCellsChange) return
		const { top, left, bottom, right } = selection
		const target = [
			[top, right + 1],
			[bottom + 1, left],
		].find(([row, column]) => {
			const rowId = sheet.rows[row!]
			const columnId = sheet.columns[column!]
			if (!rowId || !columnId) return false
			const key = rowId + ':' + columnId
			return (
				!sheet.cells[key]?.input &&
				!sheet.cells[key]?.checkbox &&
				!mergedCells.has(key) &&
				!computed?.spillOrigin(sheet.id, key)
			)
		})
		setSparklineDraft({
			source: formatAddress(top, left) + ':' + formatAddress(bottom, right),
			destination: target ? formatAddress(target[0]!, target[1]!) : '',
			kind: 'line',
			empty: 'ignore',
		})
	}

	function insertSparkline() {
		if (!sparklineDraft || !props.onCellsChange) return
		const source = resolveWorkbookAddress(sheet, sparklineDraft.source)
		const destination = resolveWorkbookAddress(
			sheet,
			sparklineDraft.destination,
		)
		if (
			!source ||
			(source.top !== source.bottom && source.left !== source.right)
		) {
			setSparklineDraft({
				...sparklineDraft,
				error: 'Choose a source range in one row or column.',
			})
			return
		}
		if (
			!destination ||
			destination.top !== destination.bottom ||
			destination.left !== destination.right
		) {
			setSparklineDraft({
				...sparklineDraft,
				error: 'Choose one cell for the sparkline.',
			})
			return
		}
		const { top, left, bounds } = destination
		const key = bounds.firstRow + ':' + bounds.firstColumn
		if (
			(top >= source.top &&
				top <= source.bottom &&
				left >= source.left &&
				left <= source.right) ||
			sheet.cells[key]?.input ||
			sheet.cells[key]?.checkbox ||
			mergedCells.has(key) ||
			computed?.spillOrigin(sheet.id, key)
		) {
			setSparklineDraft({
				...sparklineDraft,
				error: 'Choose an empty cell outside the source range.',
			})
			return
		}
		const range =
			formatAddress(source.top, source.left) +
			':' +
			formatAddress(source.bottom, source.right)
		const settings = [
			sparklineDraft.kind !== 'line' && ['charttype', sparklineDraft.kind],
			sparklineDraft.empty !== 'ignore' && ['empty', sparklineDraft.empty],
		].filter((entry): entry is Array<string> => Boolean(entry))
		const options = settings
			.map((row) => row.map((value) => JSON.stringify(value)).join(','))
			.join(';')
		const input =
			'=SPARKLINE(' + range + (options ? ',{' + options + '}' : '') + ')'

		try {
			props.onCellsChange(sheet.id, [typedCellUpdate(sheet, { key, input })])
			setSparklineDraft(undefined)
			setError('')
		} catch (error) {
			setSparklineDraft({
				...sparklineDraft,
				error:
					error instanceof Error
						? error.message
						: 'Could not insert a sparkline.',
			})
		}
	}

	function addChart(kind: WorkbookChart['kind']) {
		if (!selection || !props.onChartChange) return
		const { top, bottom, left, right } = selection
		if (
			(kind === 'doughnut' || kind === 'pie' || kind === 'gauge') &&
			right - left > 1
		) {
			setError('Choose one value column and, optionally, one label column.')
			return
		}
		const sourceRows = sheet.rows.slice(top, bottom + 1)
		const fields = sheet.columns.slice(left, right + 1)
		if (kind === 'org' && fields.length !== 2 && fields.length !== 3) {
			setError(
				'Use two or three columns for an organization chart: name, manager, and optional notes.',
			)
			return
		}
		if (kind === 'treemap' && fields.length !== 3 && fields.length !== 4) {
			setError(
				'Use three or four columns for a treemap: name, parent, size, and optional color.',
			)
			return
		}
		if (kind === 'stock' && fields.length !== 4 && fields.length !== 5) {
			setError(
				'Use four or five columns for a stock chart: label, optional open, high, low, and close.',
			)
			return
		}
		if (kind === 'bubble' && fields.length !== 4 && fields.length !== 5) {
			setError(
				'Use four or five columns for a bubble chart: label, X, Y, optional group, and size.',
			)
			return
		}
		if (kind === 'annotated-timeline') {
			try {
				validateWorkbookChartShape({ kind, header: false }, selection)
			} catch (error) {
				setError(
					error instanceof Error
						? error.message
						: 'Could not add the timeline.',
				)
				return
			}
		}
		const firstRowIsNumeric = fields.every(
			(column) => cellNumber(sourceRows[0] + ':' + column) !== undefined,
		)
		const firstFieldAsLabels =
			fields.length > 1 &&
			kind !== 'histogram' &&
			kind !== 'scorecard' &&
			(kind === 'scatter' ||
				kind === 'bubble' ||
				kind === 'stock' ||
				kind === 'pie' ||
				kind === 'doughnut' ||
				kind === 'gauge' ||
				kind === 'radar' ||
				kind === 'treemap' ||
				(kind === 'box-whisker'
					? sourceRows.every(
							(row) => cellNumber(row + ':' + fields[0]) === undefined,
						)
					: !firstRowIsNumeric))
		const sourceColumns = firstFieldAsLabels ? fields.slice(1) : fields
		const numericRows = sourceRows.map((row) => {
			if (kind === 'table')
				return fields.some(
					(column) => display(row + ':' + column).trim() !== '',
				)
			if (kind === 'org') return Boolean(display(row + ':' + fields[0]).trim())
			if (kind === 'treemap')
				return (cellNumber(row + ':' + fields[2]) ?? 0) > 0
			if (kind === 'stock')
				return Boolean(
					workbookStockValues(
						sourceColumns.map((column) => cellNumber(row + ':' + column)),
					),
				)
			if (kind === 'annotated-timeline') {
				const date = row + ':' + fields[0]
				return (
					workbookTimelineDate(cellNumber(date), display(date)) !== undefined &&
					fields
						.slice(1)
						.some((field) => Number.isFinite(cellNumber(row + ':' + field)))
				)
			}
			if (kind === 'bubble') {
				const [x, y] = sourceColumns
				const size = sourceColumns.at(-1)
				return (
					cellNumber(row + ':' + x) !== undefined &&
					cellNumber(row + ':' + y) !== undefined &&
					(cellNumber(row + ':' + size) ?? 0) > 0
				)
			}
			if (
				kind === 'scatter' &&
				(left === right ||
					cellNumber(row + ':' + sheet.columns[left]) === undefined)
			)
				return false
			return sourceColumns.some(
				(column) => cellNumber(row + ':' + column) !== undefined,
			)
		})
		if (!numericRows.some(Boolean)) {
			setError(
				kind === 'scatter'
					? 'Choose an X column and at least one Y column with numeric values on the same rows.'
					: kind === 'bubble'
						? 'Include numeric X and Y values and a positive size on the same row.'
						: kind === 'stock'
							? 'Include at least one valid set of stock values.'
							: kind === 'annotated-timeline'
								? 'Include a date and a numeric value on the same row.'
								: 'Select a range with numeric values to add a chart.',
			)
			return
		}
		const chart = {
			id: crypto.randomUUID(),
			kind,
			firstRow: sheet.rows[top]!,
			lastRow: sheet.rows[bottom]!,
			firstColumn: sheet.columns[left]!,
			lastColumn: sheet.columns[right]!,
			firstFieldAsLabels: firstFieldAsLabels ? undefined : false,
			header:
				kind === 'table'
					? sourceRows.length > 1 &&
						fields.some((column) => {
							const key = sheet.rows[top] + ':' + column
							return display(key).trim() !== '' && cellNumber(key) === undefined
						})
					: kind === 'org'
						? /^(?:manager|parent|reports to|lead|leads)$/i.test(
								display(sheet.rows[top] + ':' + fields[1]).trim(),
							)
						: kind === 'treemap'
							? Boolean(display(sheet.rows[top] + ':' + fields[1]).trim()) &&
								cellNumber(sheet.rows[top] + ':' + fields[2]) === undefined
							: !numericRows[0] &&
								sourceColumns.some(
									(column) => display(sheet.rows[top] + ':' + column) !== '',
								),
		}
		try {
			props.onChartChange(sheet.id, chart.id, chart)
			setActiveChartId(chart.id)
			setError('')
		} catch (error) {
			setError(
				error instanceof Error ? error.message : 'Could not add the chart.',
			)
		}
	}

	async function sortFilterByColor(
		mode: 'fillColor' | 'textColor',
		color: string,
	) {
		if (!filter || !props.onCellsChange) return
		if (hasFormulas && !computed) {
			setError('Wait for the sheet to finish calculating.')
			return
		}
		const column = sheet.columns[filter.column]
		if (!column) return
		const ranks = new Map<string, number>()
		for (
			let row = filter.top + Number(filter.header);
			row <= filter.bottom;
			row++
		) {
			const key = sheet.rows[row] + ':' + column
			ranks.set(
				key,
				filterCellColor(key, mode, row, filter.column).color === color ? 0 : 1,
			)
		}
		try {
			const updates = await sortWorkbookRange(
				sheet,
				filter,
				{ header: filter.header, rules: [{ column, direction: 'ascending' }] },
				(key) => ranks.get(key) ?? 1,
				isArrayFormulaCell,
			)
			if (updates.length) writeCells(sheet.id, updates)
		} catch (error) {
			setError(
				error instanceof Error ? error.message : 'Could not sort by color.',
			)
		}
	}

	function isArrayFormulaCell(key: string) {
		return Boolean(
			computed?.spillOrigin(sheet.id, key) ||
			computed?.spillRange(sheet.id, key),
		)
	}

	async function randomizeSelection() {
		if (
			!selection ||
			selection.top === selection.bottom ||
			!props.onCellsChange
		)
			return
		if (hasFormulas && !computed) {
			setError('Wait for the sheet to finish calculating.')
			return
		}
		try {
			const updates = await randomizeWorkbookRange(
				sheet,
				selection,
				Math.random,
				isArrayFormulaCell,
			)
			if (updates.length) writeCells(sheet.id, updates)
		} catch (error) {
			setError(
				error instanceof Error
					? error.message
					: 'Could not randomize the range.',
			)
		}
	}

	async function sortSelection(options: {
		rules: Array<WorkbookSortRule>
		header?: boolean
	}) {
		if (
			!selection ||
			selection.top === selection.bottom ||
			!props.onCellsChange
		)
			return
		try {
			if (hasFormulas && !computed) {
				setError('Wait for the sheet to finish calculating.')
				return
			}
			const updates = await sortWorkbookRange(
				sheet,
				selection,
				options,
				(key) =>
					cellNumber(key) ??
					computed?.(sheet.id, key) ??
					sheet.cells[key]?.input ??
					'',
				isArrayFormulaCell,
			)
			if (updates.length) writeCells(sheet.id, updates)
		} catch (error) {
			setError(
				error instanceof Error
					? error.message
					: 'Could not sort the selection.',
			)
		}
	}

	function duplicateCellValue(key: string) {
		return (
			computed?.result(sheet.id, key) ??
			cellNumber(key) ??
			workbookCellBoolean(sheet.cells[key]) ??
			computed?.(sheet.id, key) ??
			sheet.cells[key]?.input ??
			''
		)
	}

	function columnDuplicateReview(column: number) {
		if (hasFormulas && !computed) return
		const id = sheet.columns[column]
		const candidates = new Map<string | number | boolean, number>()
		for (const [row, rowId] of sheet.rows.entries()) {
			const value = workbookDuplicateValue(duplicateCellValue(rowId + ':' + id))
			if (value === '') continue
			const first = candidates.get(value)
			if (first === undefined) {
				candidates.set(value, row)
				continue
			}
			const range = workbookDataRegion(sheet, first, column)
			if (row > range.bottom) {
				candidates.set(value, row)
				continue
			}
			const seen = new Set<string | number | boolean>()
			let count = 0
			for (const rowId of sheet.rows.slice(range.top, range.bottom + 1)) {
				const candidate = workbookDuplicateValue(
					duplicateCellValue(rowId + ':' + id),
				)
				if (candidate === '') continue
				if (seen.has(candidate)) count++
				seen.add(candidate)
			}
			return { range, count }
		}
	}
	async function removeDuplicates(options: {
		columns: Array<string>
		header: boolean
	}) {
		if (duplicatesRange?.sheetId !== sheet.id || !props.onCellsChange) return
		if (hasFormulas && !computed) {
			setError('Wait for the sheet to finish calculating.')
			return
		}
		try {
			const { removed, updates } = await removeWorkbookDuplicates(
				sheet,
				duplicatesRange,
				options,
				duplicateCellValue,
				isArrayFormulaCell,
			)
			if (!updates.length || writeCells(sheet.id, updates)) return removed
		} catch (error) {
			setError(
				error instanceof Error ? error.message : 'Could not remove duplicates.',
			)
		}
	}

	function createPivot() {
		if (
			!selection ||
			selection.bottom <= selection.top ||
			selection.right <= selection.left
		)
			return
		const { top, bottom, left, right } = selection
		setPivotDraft({
			id: crypto.randomUUID(),
			firstRow: sheet.rows[top]!,
			lastRow: sheet.rows[bottom]!,
			firstColumn: sheet.columns[left]!,
			lastColumn: sheet.columns[right]!,
			groupColumn: sheet.columns[left]!,
			valueColumn: sheet.columns[left + 1]!,
			operation: 'sum',
		})
	}

	function createDropdown(
		preset?: 'status' | 'priority' | 'number' | 'date' | 'text',
	) {
		const firstRow = sheet.rows[selection?.top ?? activeRow]
		const lastRow = sheet.rows[selection?.bottom ?? activeRow]
		const firstColumn = sheet.columns[selection?.left ?? activeColumn]
		const lastColumn = sheet.columns[selection?.right ?? activeColumn]
		if (!firstRow || !lastRow || !firstColumn || !lastColumn) return
		const entries =
			preset === 'status'
				? [
						{ option: 'Not started', color: '#e5e7eb' },
						{ option: 'In progress', color: '#bfdbfe' },
						{ option: 'Done', color: '#bbf7d0' },
					]
				: preset === 'priority'
					? [
							{ option: 'High', color: '#fecaca' },
							{ option: 'Medium', color: '#fef3c7' },
							{ option: 'Low', color: '#bbf7d0' },
						]
					: undefined
		setDropdownDraft({
			id: crypto.randomUUID(),
			firstRow,
			lastRow,
			firstColumn,
			lastColumn,
			options: entries?.map(({ option }) => option) ?? [],
			validation:
				preset === 'number' || preset === 'date'
					? { kind: preset, minimum: 0, maximum: 0 }
					: preset === 'text'
						? { kind: 'text', operator: 'contains' }
						: undefined,
			optionColors: entries,
			displayStyle: entries ? 'chip' : undefined,
			createdAt: new Date().toISOString(),
		})
	}

	function createCondition(
		preset: 'greater' | 'bandedRows' | 'duplicates' = 'greater',
	) {
		const firstRow = sheet.rows[selection?.top ?? activeRow]
		const lastRow = sheet.rows[selection?.bottom ?? activeRow]
		const firstColumn = sheet.columns[selection?.left ?? activeColumn]
		const lastColumn = sheet.columns[selection?.right ?? activeColumn]
		if (!firstRow || !lastRow || !firstColumn || !lastColumn) return
		const kind = preset === 'duplicates' ? 'formula' : preset
		let value = ''
		if (preset === 'duplicates' && selection) {
			const { top, left, bottom, right } = selection
			const first = formatAddress(top, left)
			const range = `$${columnLabel(left)}$${top + 1}:$${columnLabel(right)}$${bottom + 1}`
			const escaped = `SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(${first},"~","~~"),"*","~*"),"?","~?")`
			const criteria = `IF(ISTEXT(${first}),"="&${escaped},${first})`
			value = `=AND(${first}<>"",COUNTIF(${range},${criteria})>1)`
		}
		setCondition({
			id: crypto.randomUUID(),
			firstRow,
			lastRow,
			firstColumn,
			lastColumn,
			kind,
			...(kind === 'bandedRows' && {
				bandColors: { first: '#ffffff', second: '#e5e7eb' },
			}),
			value,
			color: 'green',
			createdAt: new Date().toISOString(),
		})
	}

	function clearCells(field: 'input' | 'note' | 'link', keys = selectedKeys) {
		if (!props.onCellsChange || !keys.length) return false
		const updates = keys.flatMap((key) =>
			sheet.cells[key]?.[field]
				? [{ key, [field]: field === 'input' ? '' : null }]
				: [],
		)
		if (updates.length) writeCells(sheet.id, updates)
		return true
	}

	function commentOnCell(row: number, column: number) {
		const rowId = sheet.rows[row]
		const columnId = sheet.columns[column]
		if (!rowId || !columnId) return
		anchors?.onComment?.({
			kind: 'workbook-cell',
			sheetId: sheet.id,
			rowId,
			columnId,
			address: formatAddress(row, column),
		})
	}

	async function copyRangeLink(
		top: number,
		left: number,
		bottom: number,
		right: number,
	) {
		if (!props.workbookHref) return
		try {
			const url = workbookRangeUrl({
				sheetId: sheet.id,
				firstRow: sheet.rows[top]!,
				firstColumn: sheet.columns[left]!,
				lastRow: sheet.rows[bottom]!,
				lastColumn: sheet.columns[right]!,
			})
			if (!url) return
			await navigator.clipboard.writeText(url)
			setError('')
		} catch {
			setError('Could not copy the range link.')
		}
	}

	function cellActions(target: Element): Array<ContextAction> | undefined {
		const cell = target.closest<HTMLElement>('[data-workbook-cell]')
		if (!cell || draft || formulaDraft) return
		const {
			workbookRow: rowId,
			workbookColumn: columnId,
			workbookCell: address,
		} = cell.dataset
		if (!rowId || !columnId || !address) return
		const row = sheet.rows.indexOf(rowId)
		const column = sheet.columns.indexOf(columnId)
		if (row < 0 || column < 0) return
		const key = rowId + ':' + columnId
		const withinSelection =
			selection &&
			row >= selection.top &&
			row <= selection.bottom &&
			column >= selection.left &&
			column <= selection.right
		const keys = withinSelection ? selectedKeys : [key]
		const actions: Array<ContextAction> = props.onCellsChange
			? [
					{
						id: 'note',
						label: sheet.cells[key]?.note ? 'Edit note' : 'Add note',
						run: () => openCellNote(key, row, column),
					},
					{
						id: 'link',
						label: sheet.cells[key]?.link ? 'Edit link' : 'Add link',
						run: () => openCellLink(key, row, column),
					},
					{
						id: 'fill-adjacent',
						label: 'Fill down to adjacent data',
						disabled:
							adjacentFillEnd(
								withinSelection
									? selection
									: { top: row, bottom: row, left: column, right: column },
							) === undefined,
						run: () =>
							fillToAdjacentData(
								withinSelection
									? selection
									: { top: row, bottom: row, left: column, right: column },
							),
					},
					{
						id: 'clear',
						label: 'Clear contents',
						disabled: !keys.some((key) => sheet.cells[key]?.input),
						run: () => {
							clearCells('input', keys)
						},
					},
				]
			: []
		if (editableCellDate(key))
			actions.unshift({
				id: 'change-date',
				label: 'Change date',
				run: () => {
					openCellDate(key, address)
				},
			})
		const bounds = withinSelection
			? selection
			: { top: row, bottom: row, left: column, right: column }
		actions.unshift(
			...(props.onMoveRange
				? [
						{
							id: 'cut',
							label: 'Cut',
							run: () => writeSelectionToClipboard(bounds, true),
						},
					]
				: []),
			{
				id: 'copy',
				label: 'Copy',
				run: () => writeSelectionToClipboard(bounds),
			},
			...(selectionHasHiddenCells(bounds)
				? [
						{
							id: 'copy-visible-values',
							label: 'Copy visible values',
							run: () => copyVisibleValues(bounds),
						},
					]
				: []),

			...(props.onCellsChange
				? [
						{
							id: 'paste',
							label: 'Paste',
							run: () =>
								pasteClipboardRange(
									withinSelection ? activeRow : row,
									withinSelection ? activeColumn : column,
								),
						},
					]
				: []),
		)
		if (props.workbookHref) {
			actions.push({
				id: 'copy-range-link',
				label:
					bounds.top === bounds.bottom && bounds.left === bounds.right
						? 'Copy link to cell'
						: 'Copy link to range',
				run: () =>
					copyRangeLink(bounds.top, bounds.left, bounds.bottom, bounds.right),
			})
		}
		if (anchors?.onComment)
			actions.push({
				id: 'comment',
				label: 'Comment',
				run: () => commentOnCell(row, column),
			})
		return actions.length ? actions : undefined
	}

	function withCellMenu(content: ReactNode) {
		return (
			<ContextMenuSurface
				label={(target) =>
					target.closest('[data-workbook-heading]')
						? 'Row and column actions'
						: 'Cell actions'
				}
				resolve={(target) => headingActions(target) ?? cellActions(target)}
			>
				{content}
			</ContextMenuSurface>
		)
	}

	function wholeLineSelection() {
		if (!selection) return
		const rows =
			selection.left === 0 && selection.right === sheet.columns.length - 1
		const columns =
			selection.top === 0 && selection.bottom === sheet.rows.length - 1
		if (rows === columns) return
		return rows
			? {
					axis: 'rows' as const,
					ids: sheet.rows.slice(selection.top, selection.bottom + 1),
				}
			: {
					axis: 'columns' as const,
					ids: sheet.columns.slice(selection.left, selection.right + 1),
				}
	}

	async function insertSelectedLines(
		axis: 'rows' | 'columns',
		count: number,
		beforeId?: string,
	) {
		try {
			await props.onInsertLines?.(sheet.id, axis, count, beforeId)
			setError('')
		} catch (error) {
			setError(
				error instanceof Error
					? error.message
					: 'Could not insert rows or columns.',
			)
		}
	}

	async function deleteSelectedLines(
		axis: 'rows' | 'columns',
		ids: Array<string>,
	) {
		if (!props.onDeleteLines) return
		const operation = { sheet_id: sheet.id, axis, ids }
		pendingDeletionFocus.current = operation
		try {
			await props.onDeleteLines(operation)
			setError('')
		} catch (error) {
			if (pendingDeletionFocus.current === operation)
				pendingDeletionFocus.current = undefined
			setError(
				error instanceof Error
					? error.message
					: 'Could not delete rows or columns.',
			)
		}
	}

	function headingActions(target: Element): Array<ContextAction> | undefined {
		const heading = target.closest<HTMLElement>('[data-workbook-heading]')
		if (!heading || draft || formulaDraft) return
		const axis = heading.dataset.workbookHeading === 'row' ? 'row' : 'column'
		const rows = axis === 'row'
		const lines = rows ? sheet.rows : sheet.columns
		const id = heading.dataset.workbookLine
		if (!id) return
		const index = lines.indexOf(id)
		if (index < 0) return
		const wholeLines = heading.querySelector('button[aria-pressed="true"]')
		const ids =
			wholeLines && selection
				? lines.slice(
						rows ? selection.top : selection.left,
						(rows ? selection.bottom : selection.right) + 1,
					)
				: [id]
		const name = axis + ' ' + (rows ? index + 1 : columnLabel(index))
		const actions: Array<ContextAction> = []
		if (!rows)
			actions.push({
				id: 'column-stats',
				label: 'Column stats',
				run: () => {
					setError('')
					setStatsColumn(id)
				},
			})
		if (props.onInsertLines) {
			const start = lines.indexOf(ids[0]!)
			const end = lines.indexOf(ids.at(-1)!)
			for (const before of [true, false]) {
				const direction = rows
					? before
						? 'above'
						: 'below'
					: before
						? 'left'
						: 'right'
				actions.push({
					id: 'insert-' + direction,
					label:
						ids.length === 1
							? `Insert ${axis} ${direction}`
							: `Insert ${ids.length} ${axis}s ${direction}`,
					run: () =>
						insertSelectedLines(
							rows ? 'rows' : 'columns',
							ids.length,
							lines[before ? start : end + 1],
						),
				})
			}
		}
		if (props.onDeleteLines) {
			actions.push({
				id: 'delete-lines',
				label:
					ids.length > 1 ? `Delete ${ids.length} ${axis}s` : 'Delete ' + name,
				disabled: ids.length >= lines.length,
				run: () => deleteSelectedLines(rows ? 'rows' : 'columns', ids),
			})
		}
		if (rows ? props.onRowResize : props.onColumnResize) {
			const targets = resizeTargets(axis, index)
			const label =
				targets.length > 1
					? `Resize ${targets.length} ${axis}s`
					: 'Resize ' + name
			const initialSize = rows
				? (rowHeight(id) ?? workbookRowHeight.default)
				: (columnWidth(id) ?? workbookColumnWidth.default)
			actions.push(
				{
					id: 'resize',
					label: label + '…',
					run: () => {
						setError('')
						setResizeDraft({
							sheetId: sheet.id,
							axis,
							ids: targets,
							label,
							size: String(initialSize),
						})
					},
				},
				{
					id: 'fit',
					label: `Fit ${targets.length > 1 ? `${targets.length} ${axis}s` : name} to contents`,
					run: () => {
						if (rows) fitRowsToContents(targets)
						else fitColumnsToContents(targets)
					},
				},
				{
					id: 'reset-size',
					label: rows
						? targets.length > 1
							? 'Reset row heights'
							: 'Reset row height'
						: targets.length > 1
							? 'Reset column widths'
							: 'Reset column width',
					disabled: !targets.some((id) =>
						rows ? sheet.rowHeights?.[id] : sheet.columnWidths?.[id],
					),
					run: () => {
						if (rows) resizeRow(targets, null)
						else resizeColumn(targets, null)
					},
				},
			)
		}
		if (props.onLineVisibility) {
			actions.push({
				id: 'hide',
				label: ids.length > 1 ? `Hide ${ids.length} ${axis}s` : 'Hide ' + name,
				run: () => void changeLineVisibility(axis, true, ids),
			})
			const explicitlyHidden = new Set(
				rows ? sheet.hiddenRows : sheet.hiddenColumns,
			)
			const collapsedGroups = (rows ? rowGroups : columnGroups).filter(
				({ group }) => group.collapsed,
			)
			const lineName = (index: number) =>
				rows ? String(index + 1) : columnLabel(index)
			for (const direction of [-1, 1] as const) {
				const start = index + direction
				let end = start
				while (
					explicitlyHidden.has(lines[end]!) &&
					!collapsedGroups.some(
						({ start, end: groupEnd }) => end >= start && end <= groupEnd,
					)
				)
					end += direction
				if (end === start) continue
				const first = Math.min(start, end - direction)
				const last = Math.max(start, end - direction)
				const hiddenIds = lines.slice(first, last + 1)
				actions.push({
					id: 'show-' + direction,
					label:
						first === last
							? `Show ${axis} ${lineName(first)}`
							: `Show ${axis}s ${lineName(first)} to ${lineName(last)}`,
					run: () => void changeLineVisibility(axis, false, hiddenIds),
				})
			}
		}
		if (props.onLineGroup) {
			const groups = rows ? rowGroups : columnGroups
			const first = ids[0]!
			const last = ids.at(-1)!
			const existing =
				ids.length > 1
					? groups.find(
							({ group }) => group.first === first && group.last === last,
						)
					: ((rows ? rowGroupAnchors : columnGroupAnchors)?.get(index) ??
						groups
							.filter(
								({ start, end, group }) =>
									!group.collapsed && start <= index && end >= index,
							)
							.sort((a, b) => a.end - a.start - (b.end - b.start))[0])
			if (existing) {
				const { group, start, end } = existing
				const label = groupName(group, start, end)
				actions.push(
					{
						id: 'toggle-group',
						label: (group.collapsed ? 'Expand ' : 'Collapse ') + label,
						run: () => toggleLineGroup(group),
					},
					{
						id: 'ungroup',
						label: 'Ungroup ' + label,
						run: () => writeLineGroup(group, true),
					},
				)
			} else if (ids.length > 1) {
				actions.push({
					id: 'group',
					label: `Group ${ids.length} ${axis}s`,
					run: () => createLineGroup(axis, [first, last]),
				})
			}
		}
		return actions
	}

	function copySelection(
		event: React.ClipboardEvent<HTMLTableElement>,
		cut = false,
	) {
		if (!selection || draft) return
		if (!multipleSelected && event.target instanceof HTMLInputElement) {
			const { selectionStart, selectionEnd, value } = event.target
			if (
				selectionStart !== null &&
				selectionEnd !== null &&
				selectionStart !== selectionEnd &&
				(selectionStart > 0 || selectionEnd < value.length)
			)
				return
		}
		if (cut && !props.onMoveRange) {
			event.preventDefault()
			return
		}
		event.preventDefault()
		const payload = buildSelectionClipboard(selection, cut)
		if (!payload) return
		event.clipboardData.setData(workbookClipboardMimeType, payload.rich)
		event.clipboardData.setData('text/html', payload.html)
		event.clipboardData.setData('text/plain', payload.text)
		setCutRange(payload.pendingCut)
	}

	function selectionHasHiddenCells(bounds: NonNullable<typeof selection>) {
		return (
			[...hiddenRows].some(
				(row) => row >= bounds.top && row <= bounds.bottom,
			) ||
			[...hiddenColumns].some(
				(column) => column >= bounds.left && column <= bounds.right,
			)
		)
	}

	async function copyVisibleValues(bounds: NonNullable<typeof selection>) {
		const rows = sheet.rows
			.slice(bounds.top, bounds.bottom + 1)
			.filter((_, index) => !hiddenRows.has(bounds.top + index))
		const columns = sheet.columns
			.slice(bounds.left, bounds.right + 1)
			.filter((_, index) => !hiddenColumns.has(bounds.left + index))
		if (!rows.length || !columns.length) {
			setError('No visible cells to copy.')
			return
		}
		if (hasFormulas && !computed) {
			setError('Wait for the sheet to finish calculating before copying.')
			return
		}
		const cells = rows.map((row) =>
			columns.map((column) => {
				const key = row + ':' + column
				const source = sheet.cells[key]
				const number = cellNumber(key)
				if (number !== undefined) return { input: String(number) }
				const result = computed?.result(sheet.id, key)
				const input = computed?.(sheet.id, key) ?? source?.input ?? ''
				const literalText =
					source?.format === 'text' ||
					input.startsWith('=') ||
					(typeof result === 'string' &&
						(workbookCellNumber({ input }) !== undefined ||
							workbookCellBoolean({ input }) !== undefined))
				if (!input) return null
				return {
					input,
					...(literalText ? { format: 'text' as const } : {}),
				}
			}),
		)
		const rich = JSON.stringify({
			version: 1,
			row: 0,
			column: 0,
			rows: cells,
		} satisfies z.infer<typeof workbookClipboardSchema>)
		const table = document.createElement('table')
		table.dataset.kodyWorkbook = rich
		const values = cells.map((row) => {
			const htmlRow = table.insertRow()
			return row.map((cell) => {
				const input = cell?.input ?? ''
				const text =
					/^[\s]*[=+@-]/.test(input) &&
					(cell?.format === 'text' ||
						workbookCellNumber({ input }) === undefined)
						? "'" + input
						: input
				htmlRow.insertCell().textContent = text
				return text
			})
		})
		await writeWorkbookClipboard({
			rich,
			html: table.outerHTML,
			text: selectionClipboardText(values),
			pendingCut: undefined,
		})
	}

	async function writeSelectionToClipboard(
		bounds: Pick<
			NonNullable<typeof selection>,
			'top' | 'bottom' | 'left' | 'right'
		>,
		cut = false,
	) {
		const payload = buildSelectionClipboard(bounds, cut)
		if (payload) await writeWorkbookClipboard(payload)
	}

	async function writeWorkbookClipboard(
		payload: NonNullable<ReturnType<typeof buildSelectionClipboard>>,
	) {
		try {
			const formats: Record<string, Blob> = {
				'text/html': new Blob([payload.html], { type: 'text/html' }),
				'text/plain': new Blob([payload.text], { type: 'text/plain' }),
			}
			const custom = 'web ' + workbookClipboardMimeType
			if (ClipboardItem.supports?.(custom))
				formats[custom] = new Blob([payload.rich], {
					type: workbookClipboardMimeType,
				})
			await navigator.clipboard.write([new ClipboardItem(formats)])
			setCutRange(payload.pendingCut)
			setError('')
		} catch {
			setError('Allow clipboard access to copy cells.')
		}
	}

	async function pasteClipboardRange(row: number, column: number) {
		try {
			const custom = 'web ' + workbookClipboardMimeType
			for (const item of await navigator.clipboard.read()) {
				const rich = item.types.includes(custom)
					? await (await item.getType(custom)).text()
					: item.types.includes('text/html')
						? readWorkbookClipboardHtml(
								await (await item.getType('text/html')).text(),
							)
						: undefined
				if (rich) {
					await pasteRichCells(rich, row, column)
					return
				}
				if (item.types.includes('text/plain')) {
					pasteTextCells(
						await (await item.getType('text/plain')).text(),
						row,
						column,
					)
					return
				}
			}
		} catch {
			setError('Allow clipboard access to paste cells.')
		}
	}

	function expandSelectionForClipboard(
		bounds: Pick<
			NonNullable<typeof selection>,
			'top' | 'bottom' | 'left' | 'right'
		>,
	) {
		const copiedRange = { ...bounds }
		const includedMerges = new Set<ReturnType<typeof conditionBounds>>()
		const sourceMerges = new Set(mergedCells.values())
		// Expanding for one merge can bring another merge into the copied range.
		let expanded: boolean
		do {
			expanded = false
			for (const merge of sourceMerges) {
				if (
					includedMerges.has(merge) ||
					merge.top > copiedRange.bottom ||
					merge.bottom < copiedRange.top ||
					merge.left > copiedRange.right ||
					merge.right < copiedRange.left
				)
					continue
				includedMerges.add(merge)
				copiedRange.top = Math.min(copiedRange.top, merge.top)
				copiedRange.bottom = Math.max(copiedRange.bottom, merge.bottom)
				copiedRange.left = Math.min(copiedRange.left, merge.left)
				copiedRange.right = Math.max(copiedRange.right, merge.right)
				expanded = true
			}
		} while (expanded)
		return { copiedRange, includedMerges }
	}

	function snapshotMove(
		rows: Array<string>,
		columns: Array<string>,
	): Omit<WorkbookCellRangeMove, 'to'> {
		return {
			from: { sheetId: sheet.id, rows, columns },
			expectedCells: Object.fromEntries(
				rows.flatMap((row) =>
					columns.flatMap((column) => {
						const key = row + ':' + column
						const cell = sheet.cells[key]
						return cell ? [[key, cell] as const] : []
					}),
				),
			),
		}
	}

	function startRangeDrag(
		event: React.PointerEvent<HTMLElement>,
		fill = false,
	) {
		if (
			event.button !== 0 ||
			!selection ||
			!(fill ? props.onCellsChange : props.onMoveRange) ||
			draft ||
			formulaDraft
		)
			return
		event.preventDefault()
		event.stopPropagation()
		if (fill) {
			if (hasFormulas && !computed) {
				setError('Wait for the sheet to finish calculating.')
				return
			}
			dragFill.current = { sheetId: sheet.id, source: selection }
		} else {
			const { copiedRange } = expandSelectionForClipboard(selection)
			dragMove.current = snapshotMove(
				sheet.rows.slice(copiedRange.top, copiedRange.bottom + 1),
				sheet.columns.slice(copiedRange.left, copiedRange.right + 1),
			)
		}
		event.currentTarget.setPointerCapture(event.pointerId)
	}

	function workbookCellAtPointer(event: { clientX: number; clientY: number }) {
		const element = document
			.elementFromPoint(event.clientX, event.clientY)
			?.closest<HTMLElement>('[data-workbook-cell]')
		if (
			element?.dataset.workbookSheet !== sheet.id ||
			!tableRef.current?.contains(element)
		)
			return
		const row = sheet.rows.indexOf(element.dataset.workbookRow ?? '')
		const column = sheet.columns.indexOf(element.dataset.workbookColumn ?? '')
		if (row < 0 || column < 0) return
		return [row, column] as [number, number]
	}

	function rangeDragTarget(event: { clientX: number; clientY: number }) {
		const move = dragMove.current
		const fill = dragFill.current
		if (!move && !fill) return
		const position = workbookCellAtPointer(event)
		if (!position) return
		const [row, column] = position
		if (fill) {
			const { top, bottom, left, right } = fill.source
			const vertical = row < top ? row - top : Math.max(0, row - bottom)
			const horizontal =
				column < left ? column - left : Math.max(0, column - right)
			if (!vertical && !horizontal) return
			const useRows = Math.abs(vertical) >= Math.abs(horizontal)
			const direction: WorkbookFillDirection = useRows
				? vertical < 0
					? 'up'
					: 'down'
				: horizontal < 0
					? 'left'
					: 'right'
			return {
				row: useRows ? (vertical < 0 ? row : bottom + 1) : top,
				column: useRows ? left : horizontal < 0 ? column : right + 1,
				height: useRows ? Math.abs(vertical) : bottom - top + 1,
				width: useRows ? right - left + 1 : Math.abs(horizontal),
				fill: { direction, end: useRows ? row : column },
			}
		}
		if (!move) return
		return {
			row,
			column,
			height: move.from.rows.length,
			width: move.from.columns.length,
		}
	}

	function scrollRangeDrag() {
		dragScrollFrame.current = undefined
		const panel = sheetScroller.current
		const pointer = dragPointer.current
		if (
			!panel ||
			!pointer ||
			pointer.sheetId !== panel.dataset.workbookScrollSheet
		)
			return
		const bounds = panel.getBoundingClientRect()

		function speed(position: number, start: number, length: number) {
			const edge = Math.min(32, length / 4)
			const relative = position - start
			if (relative < edge) return -Math.ceil((1 - relative / edge) * 16)
			if (relative > length - edge)
				return Math.ceil((1 - (length - relative) / edge) * 16)
			return 0
		}

		const { clientX, clientY } = pointer
		if (
			clientX < bounds.left ||
			clientX >= bounds.left + panel.clientWidth ||
			clientY < bounds.top ||
			clientY >= bounds.top + panel.clientHeight
		)
			return
		const left = speed(clientX, bounds.left, panel.clientWidth)
		const top = speed(clientY, bounds.top, panel.clientHeight)
		if (!left && !top) return
		const previousLeft = panel.scrollLeft
		const previousTop = panel.scrollTop
		panel.scrollBy({ left, top, behavior: 'instant' })
		if (panel.scrollLeft === previousLeft && panel.scrollTop === previousTop)
			return
		pointer.update()
		dragScrollFrame.current = requestAnimationFrame(scrollRangeDrag)
	}

	function queueDragScroll(
		event: { clientX: number; clientY: number },
		update: () => void,
	) {
		dragPointer.current = {
			clientX: event.clientX,
			clientY: event.clientY,
			sheetId: sheet.id,
			update,
		}
		dragScrollFrame.current ??= requestAnimationFrame(scrollRangeDrag)
	}

	function updateRangeDrag(event: React.PointerEvent<HTMLElement>) {
		if (!dragMove.current && !dragFill.current) return
		setMoveTarget(rangeDragTarget(event))
		queueDragScroll(event, () => setMoveTarget(rangeDragTarget(event)))
	}

	function stopDragScroll() {
		dragPointer.current = undefined
		if (dragScrollFrame.current !== undefined) {
			cancelAnimationFrame(dragScrollFrame.current)
			dragScrollFrame.current = undefined
		}
	}

	function cancelRangeDrag() {
		dragMove.current = undefined
		dragFill.current = undefined
		stopDragScroll()
		setMoveTarget(undefined)
	}

	function autofillSelectionTarget() {
		if (
			!props.onCellsChange ||
			!selection ||
			!multipleSelected ||
			(hasFormulas && !computed)
		)
			return
		const { top, bottom, left, right } = selection
		const rows = new Set<number>()
		const columns = new Set<number>()
		let lastRow = top
		let lastColumn = left
		for (let row = top; row <= bottom; row++) {
			for (let column = left; column <= right; column++) {
				const key = sheet.rows[row] + ':' + sheet.columns[column]
				const cell = sheet.cells[key]
				if (
					!(
						cell?.input ||
						cell?.checkbox ||
						cell?.note ||
						cell?.link ||
						computed?.spillOrigin(sheet.id, key)
					)
				)
					continue
				rows.add(row)
				columns.add(column)
				lastRow = row
				lastColumn = Math.max(lastColumn, column)
			}
		}
		if (rows.size >= 2 && rows.size === lastRow - top + 1 && lastRow < bottom)
			return {
				source: { ...selection, bottom: lastRow },
				direction: 'down' as const,
				end: bottom,
			}
		if (
			columns.size >= 2 &&
			columns.size === lastColumn - left + 1 &&
			lastColumn < right
		)
			return {
				source: { ...selection, right: lastColumn },
				direction: 'right' as const,
				end: right,
			}
	}

	async function fillFromHandle(
		source: Parameters<typeof extendWorkbookFill>[1],
		direction: WorkbookFillDirection,
		end: number,
	) {
		if (hasFormulas && !computed) {
			setError('Wait for the sheet to finish calculating.')
			return
		}
		try {
			const updates = await extendWorkbookFill(
				sheet,
				source,
				direction,
				end,
				isArrayFormulaCell,
			)
			writeCells(sheet.id, updates)
		} catch (error) {
			setError(
				error instanceof Error
					? error.message
					: 'Could not fill the selection.',
			)
		}
	}

	function adjacentFillEnd(source: Parameters<typeof extendWorkbookFill>[1]) {
		const hasData = (row: number, column: number) => {
			const rowId = sheet.rows[row]
			const columnId = sheet.columns[column]
			if (!rowId || !columnId) return false
			const key = rowId + ':' + columnId
			const cell = sheet.cells[key]
			return Boolean(
				cell?.input || cell?.checkbox || computed?.spillOrigin(sheet.id, key),
			)
		}
		const start = source.bottom + 1
		const adjacent = [source.left - 1, source.right + 1].find(
			(column) => hasData(source.bottom, column) && hasData(start, column),
		)
		if (adjacent === undefined) return
		let row = start
		while (hasData(row, adjacent)) {
			let occupied = false
			for (let column = source.left; column <= source.right; column++) {
				if (hasData(row, column)) {
					occupied = true
					break
				}
			}
			if (occupied) break
			row++
		}
		return row > start ? row - 1 : undefined
	}

	function fillToAdjacentData(
		source: Parameters<typeof extendWorkbookFill>[1],
	) {
		const end = adjacentFillEnd(source)
		if (end !== undefined) void fillFromHandle(source, 'down', end)
	}

	async function finishRangeDrag(event: React.PointerEvent<HTMLElement>) {
		const move = dragMove.current
		const fill = dragFill.current
		const target = rangeDragTarget(event)
		cancelRangeDrag()
		if (fill && target?.fill) {
			await fillFromHandle(fill.source, target.fill.direction, target.fill.end)
			return
		}
		if (!move || !target || !props.onMoveRange) return
		const row = sheet.rows[target.row]!
		const column = sheet.columns[target.column]!
		if (row === move.from.rows[0] && column === move.from.columns[0]) return
		try {
			await props.onMoveRange({
				...move,
				to: { sheetId: sheet.id, row, column },
			})
			focusCell(target.row, target.column)
			setRange({
				sheetId: sheet.id,
				active: [target.row, target.column],
				anchor: [target.row, target.column],
				end: [target.row + target.height - 1, target.column + target.width - 1],
			})
			setError('')
		} catch (error) {
			setError(
				error instanceof Error ? error.message : 'Could not move the cells.',
			)
		}
	}

	function selectionClipboardText(values: Array<Array<string>>) {
		return values
			.map((row) =>
				row
					.map((value) =>
						(values.length > 1 || row.length > 1
							? /["\t\r\n]/
							: /[\t\r\n]/
						).test(value)
							? '"' + value.replaceAll('"', '""') + '"'
							: value,
					)
					.join('\t'),
			)
			.join('\r\n')
	}

	function buildSelectionClipboard(
		bounds: Pick<
			NonNullable<typeof selection>,
			'top' | 'bottom' | 'left' | 'right'
		>,
		cut: boolean,
	) {
		const { copiedRange, includedMerges } = expandSelectionForClipboard(bounds)
		const rows = sheet.rows.slice(copiedRange.top, copiedRange.bottom + 1)
		const columns = sheet.columns.slice(copiedRange.left, copiedRange.right + 1)
		if (
			hasFormulas &&
			!computed &&
			rows.some((row) =>
				columns.some((column) => {
					const value = sheet.cells[row + ':' + column]
					return (
						!value?.input ||
						(value.format !== 'text' && value.input.startsWith('='))
					)
				}),
			)
		) {
			setError('Wait for the sheet to finish calculating before copying.')
			return
		}
		const values = rows.map((row) =>
			columns.map((column) => {
				const key = row + ':' + column
				return (
					cellNumber(key)?.toString() ??
					computed?.(sheet.id, key) ??
					sheet.cells[key]?.input ??
					''
				)
			}),
		)
		const text = selectionClipboardText(values)
		function clipRule<T extends object>(
			payload: T,
			{ top, bottom, left, right }: ReturnType<typeof conditionBounds>,
		) {
			const clippedTop = Math.max(top, copiedRange.top)
			const clippedBottom = Math.min(bottom, copiedRange.bottom)
			const clippedLeft = Math.max(left, copiedRange.left)
			const clippedRight = Math.min(right, copiedRange.right)
			if (
				top < 0 ||
				left < 0 ||
				clippedBottom < clippedTop ||
				clippedRight < clippedLeft
			)
				return []
			return [
				{
					...payload,
					top: clippedTop - copiedRange.top,
					bottom: clippedBottom - copiedRange.top,
					left: clippedLeft - copiedRange.left,
					right: clippedRight - copiedRange.left,
				},
			]
		}
		const cutToken = cut ? crypto.randomUUID() : undefined
		const pendingCut = cutToken
			? { token: cutToken, ...snapshotMove(rows, columns) }
			: undefined
		const rich = {
			version: 1 as const,
			cutToken,
			row: copiedRange.top,
			column: copiedRange.left,
			columnWidths: columns.map(
				(column) => sheet.columnWidths?.[column] ?? null,
			),
			merges: [...includedMerges].flatMap((bounds) => clipRule({}, bounds)),
			dropdowns: sheetDropdowns.flatMap(({ rule, ...bounds }) =>
				clipRule(
					{
						options: (dropdownOptions.get(rule.id) ?? []).slice(0, 30),
						allowInvalid: rule.allowInvalid,
						validation: rule.validation,
						displayStyle: rule.displayStyle,
						optionColors: rule.optionColors,
						source: rule.source,
					},
					bounds,
				),
			),
			conditionalFormats: orderedRules.flatMap((rule) => {
				const bounds = conditionBounds(rule)
				const formulaOrigin =
					rule.kind === 'formula'
						? { row: bounds.top, column: bounds.left }
						: undefined
				return clipRule({ rule, formulaOrigin }, bounds)
			}),
			rows: rows.map((row) =>
				columns.map((column) => {
					const key = row + ':' + column
					const cell = sheet.cells[key]
					const origin = computed?.spillOrigin(sheet.id, key)
					if (
						!origin ||
						(origin.row >= copiedRange.top &&
							origin.row <= copiedRange.bottom &&
							origin.column >= copiedRange.left &&
							origin.column <= copiedRange.right)
					)
						return cell ?? null
					const value = computed?.result(sheet.id, key)
					const input = computed?.(sheet.id, key) ?? ''
					if (input === '') return cell ?? null
					const literalText =
						typeof value === 'string' &&
						(input.startsWith('=') ||
							workbookCellNumber({ input }) !== undefined ||
							workbookCellBoolean({ input }) !== undefined)
					return {
						...cell,
						input,
						...(literalText ? { format: 'text' } : {}),
					}
				}),
			),
		}
		// The Clipboard API exposes standard HTML even when it hides custom MIME types.
		const table = document.createElement('table')
		table.dataset.kodyWorkbook = JSON.stringify({
			...rich,
			rows: rich.rows.map((row) =>
				row.map((cell) => {
					if (!cell) return null
					const { note: _note, link: _link, ...copied } = cell
					return copied
				}),
			),
		})
		for (const [y, row] of values.entries()) {
			const element = table.insertRow()
			for (const x of row.keys()) {
				const key = rows[y] + ':' + columns[x]
				const merge = mergedCells.get(key)
				if (
					merge &&
					(merge.top !== copiedRange.top + y ||
						merge.left !== copiedRange.left + x)
				)
					continue
				const cell = element.insertCell()
				const source = rich.rows[y]?.[x]
				const rowIndex = copiedRange.top + y
				const columnIndex = copiedRange.left + x
				const rule = conditionalStyle(rowIndex, columnIndex, key)
				const fill =
					rule?.fill ?? source?.fillColor ?? bandFill(rowIndex, columnIndex)
				cell.textContent = display(key)
				cell.style.textAlign = source?.alignment ?? ''
				cell.style.verticalAlign =
					source?.verticalAlignment === 'center'
						? 'middle'
						: (source?.verticalAlignment ?? '')
				cell.style.fontFamily = source?.fontFamily
					? workbookFontFamilyCss(source.fontFamily)
					: ''
				cell.style.fontSize = source?.fontSize ? source.fontSize + 'pt' : ''
				cell.style.fontWeight = rule?.bold || source?.bold ? 'bold' : ''
				cell.style.fontStyle = rule?.italic || source?.italic ? 'italic' : ''
				cell.style.textDecorationLine = [
					(rule?.underline || source?.underline) && 'underline',
					(rule?.strikethrough || source?.strikethrough) && 'line-through',
				]
					.filter(Boolean)
					.join(' ')
				cell.style.backgroundColor = fill ?? ''
				cell.style.color =
					rule?.textColor ??
					formattedCellColor(sheet, key) ??
					source?.textColor ??
					(fill?.startsWith('#') ? workbookContrastTextColor(fill) : '')
				cell.style.whiteSpace = source?.wrap ? 'pre-wrap' : ''
				for (const side of source?.borders ?? [])
					cell.style.setProperty('border-' + side, '1px solid currentColor')
				if (merge) {
					cell.rowSpan = merge.bottom - merge.top + 1
					cell.colSpan = merge.right - merge.left + 1
				}
			}
		}
		return {
			rich: JSON.stringify(rich),
			html: table.outerHTML,
			text,
			pendingCut,
		}
	}

	function updateCellFormulaCaret(key: string, editor: HTMLInputElement) {
		if (!editor.value.startsWith('=')) return
		const caret = editor.selectionEnd ?? undefined
		setDraft((current) =>
			current?.key === key && current.caret !== caret
				? { ...current, caret }
				: current,
		)
	}

	function commitCell(key: string, value: string) {
		if (draft?.key !== key) return
		setDraft(undefined)
		if (
			draft.input !== undefined &&
			value !== (sheet.cells[key]?.input ?? '')
		) {
			writeCells(sheet.id, [typedCellUpdate(sheet, { key, input: value })])
		}
	}

	function pasteDestination(row: number, column: number) {
		if (!draft && selection && activeRow === row && activeColumn === column) {
			return {
				row: selection.top,
				column: selection.left,
				height: selection.bottom - selection.top + 1,
				width: selection.right - selection.left + 1,
			}
		}
		return { row, column, height: 1, width: 1 }
	}

	async function pasteRichCells(
		raw: string,
		row: number,
		column: number,
		mode: WorkbookPasteMode = 'all',
	) {
		try {
			if (raw.length > 262144) {
				setError('The pasted range is too large.')
				return
			}
			const clipboard = workbookClipboardSchema.parse(JSON.parse(raw))
			const target = pasteDestination(row, column)
			const pendingCut = cutRange
			if (
				mode === 'all' &&
				pendingCut &&
				clipboard.cutToken === pendingCut.token &&
				props.onMoveRange
			) {
				if (movingCut.current) return
				movingCut.current = true
				try {
					await props.onMoveRange({
						from: pendingCut.from,
						expectedCells: pendingCut.expectedCells,
						to: {
							sheetId: sheet.id,
							row: sheet.rows[target.row]!,
							column: sheet.columns[target.column]!,
						},
					})
					setCutRange((current) =>
						current === pendingCut ? undefined : current,
					)
					setError('')
				} finally {
					movingCut.current = false
				}
				return
			}
			const { width, height, repeats } = workbookPasteDimensions(
				clipboard,
				target,
				mode,
			)
			const requiredRows = target.row + height * repeats.rows
			const requiredColumns = target.column + width * repeats.columns
			const grows =
				requiredRows > sheet.rows.length ||
				requiredColumns > sheet.columns.length
			if (grows && !props.onPasteRange)
				throw new Error('The pasted cells do not fit on this sheet.')
			if (
				grows &&
				(requiredRows > 1000 ||
					requiredColumns > 100 ||
					Math.max(requiredRows, sheet.rows.length) *
						Math.max(requiredColumns, sheet.columns.length) >
						10000)
			)
				throw new Error(
					'Pasting these cells would exceed the workbook size limit.',
				)
			const rows = Array.from(
				{ length: Math.max(0, requiredRows - sheet.rows.length) },
				() => crypto.randomUUID(),
			)
			const columns = Array.from(
				{ length: Math.max(0, requiredColumns - sheet.columns.length) },
				() => crypto.randomUUID(),
			)
			const destination = grows
				? {
						...sheet,
						rows: [...sheet.rows, ...rows],
						columns: [...sheet.columns, ...columns],
					}
				: sheet
			const updates = await pasteWorkbookRange(
				destination,
				clipboard,
				target.row,
				target.column,
				target,
				mode,
			)
			if (mode === 'formulas' && !updates.length) {
				setError('The copied range contains no formulas.')
				return
			}
			const carriesRules =
				(mode === 'all' ||
					mode === 'transposed' ||
					mode === 'except-borders') &&
				Boolean(
					clipboard.dropdowns?.length ||
					clipboard.conditionalFormats?.length ||
					clipboard.merges?.length,
				)
			if (grows || (carriesRules && props.onPasteRange)) {
				const rules = carriesRules
					? await materializeClipboardRules(
							clipboard,
							destination,
							target,
							mode === 'transposed' ? 'transposed' : 'all',
						)
					: undefined
				props.onPasteRange?.({
					sheetId: sheet.id,
					expectedRows: sheet.rows,
					expectedColumns: sheet.columns,
					rows,
					columns,
					updates,
					...rules,
				})
				setError('')
			} else {
				writeCells(sheet.id, updates)
			}
		} catch (error) {
			setError(
				error instanceof Error &&
					!(error instanceof SyntaxError) &&
					!(error instanceof z.ZodError)
					? error.message
					: 'Could not read the pasted cells.',
			)
		}
	}

	async function pasteClipboardSpecial(
		row: number,
		column: number,
		mode:
			| Exclude<WorkbookPasteMode, 'all'>
			| 'column-widths'
			| 'validation'
			| 'conditional-formatting',
	) {
		try {
			for (const item of await navigator.clipboard.read()) {
				if (!item.types.includes('text/html')) continue
				const raw = readWorkbookClipboardHtml(
					await (await item.getType('text/html')).text(),
				)
				if (raw) {
					if (mode === 'column-widths') {
						const clipboard = workbookClipboardSchema.safeParse(JSON.parse(raw))
						const widths = clipboard.data?.columnWidths
						if (!widths) {
							setError('Copy cells again to paste column widths.')
							return
						}
						const target = pasteDestination(row, column)
						const repeats =
							target.width > 0 && target.width % widths.length === 0
								? target.width / widths.length
								: 1
						const count = widths.length * repeats
						if (target.column + count > sheet.columns.length) {
							setError('The copied widths do not fit on this sheet.')
							return
						}
						resizeColumn(
							sheet.columns.slice(target.column, target.column + count),
							(_, index) => widths[index % widths.length]!,
						)
					} else if (
						mode === 'validation' ||
						mode === 'conditional-formatting'
					) {
						await pasteClipboardRules(raw, row, column, mode)
					} else {
						await pasteRichCells(raw, row, column, mode)
					}
					return
				}
			}
			setError('Copy cells from a Kody workbook to use this paste option.')
		} catch {
			setError('Allow clipboard access to paste cells.')
		}
	}

	async function materializeClipboardRules(
		clipboard: z.infer<typeof workbookClipboardSchema>,
		destinationSheet: typeof sheet,
		target: ReturnType<typeof pasteDestination>,
		mode: 'all' | 'transposed' | 'validation' | 'conditional-formatting',
	) {
		const validation =
			mode === 'conditional-formatting' ? [] : (clipboard.dropdowns ?? [])
		const formatting =
			mode === 'validation' ? [] : (clipboard.conditionalFormats ?? [])
		const mergeBounds =
			mode === 'all' || mode === 'transposed' ? (clipboard.merges ?? []) : []
		const source = [
			...validation,
			...formatting,
			...mergeBounds.map((bounds) => ({ ...bounds, merge: true as const })),
		]
		const merges: NonNullable<typeof sheet.merges> = []
		const transposed = mode === 'transposed'
		const { height, width, repeats } = workbookPasteDimensions(
			clipboard,
			target,
			transposed ? 'transposed' : 'all',
		)
		if (
			Math.max(validation.length, formatting.length) *
				repeats.rows *
				repeats.columns >
			50
		)
			throw new Error('Pasting would exceed the sheet’s rule limit.')
		if (mergeBounds.length * repeats.rows * repeats.columns > 1000)
			throw new Error('Pasting would exceed the sheet’s merge limit.')
		const dropdowns: Array<WorkbookDropdown> = []
		const formats: Array<WorkbookConditionalFormat> = []
		const offset = formatting.some(({ rule }) => rule.kind === 'formula')
			? await import('#universal/workbook-sheet-references.ts').then(
					({ loadWorkbookFormulaOffsetter }) => loadWorkbookFormulaOffsetter(),
				)
			: undefined
		const timestamp = Date.now()
		for (let y = 0; y < repeats.rows; y++) {
			for (let x = 0; x < repeats.columns; x++) {
				for (const [index, range] of source.entries()) {
					if (
						range.top > range.bottom ||
						range.left > range.right ||
						range.bottom >= (transposed ? width : height) ||
						range.right >= (transposed ? height : width)
					)
						throw new Error('The copied rule range is invalid.')
					const top = target.row + height * y
					const left = target.column + width * x
					const firstRow = top + (transposed ? range.left : range.top)
					const firstColumn = left + (transposed ? range.top : range.left)
					const lastRow = top + (transposed ? range.right : range.bottom)
					const lastColumn = left + (transposed ? range.bottom : range.right)
					const destination = {
						id: crypto.randomUUID(),
						createdAt: new Date(timestamp - index).toISOString(),
						firstRow: destinationSheet.rows[firstRow]!,
						lastRow: destinationSheet.rows[lastRow]!,
						firstColumn: destinationSheet.columns[firstColumn]!,
						lastColumn: destinationSheet.columns[lastColumn]!,
					}
					if ('merge' in range) {
						const { createdAt: _createdAt, ...merge } = destination
						merges.push(merge)
					} else if ('rule' in range)
						formats.push({
							...range.rule,
							...destination,
							value:
								range.rule.kind === 'formula' && offset
									? offset(
											range.rule.value,
											firstColumn -
												(range.formulaOrigin?.column ??
													clipboard.column + range.left),
											firstRow -
												(range.formulaOrigin?.row ?? clipboard.row + range.top),
										)
									: range.rule.value,
							priority: undefined,
						})
					else {
						const source =
							range.source &&
							workbook &&
							resolveWorkbookNamedRange(workbook, range.source)
								? range.source
								: undefined
						if (!source && !range.options.length && !range.validation) continue
						dropdowns.push({
							...destination,
							options: range.options,
							allowInvalid: range.allowInvalid,
							validation: range.validation,
							displayStyle: range.displayStyle,
							optionColors: range.optionColors,
							source,
						})
					}
				}
			}
		}
		return { dropdowns, conditionalFormats: formats.reverse(), merges }
	}

	async function pasteClipboardRules(
		raw: string,
		row: number,
		column: number,
		mode: 'validation' | 'conditional-formatting',
	) {
		try {
			const clipboard = workbookClipboardSchema.parse(JSON.parse(raw))
			const source =
				mode === 'validation'
					? clipboard.dropdowns
					: clipboard.conditionalFormats
			if (!source?.length)
				throw new Error('The copied cells contain no rules of this type.')
			const target = pasteDestination(row, column)
			const { height, width, repeats } = workbookPasteDimensions(
				clipboard,
				target,
				'all',
			)
			if (
				target.row + height * repeats.rows > sheet.rows.length ||
				target.column + width * repeats.columns > sheet.columns.length
			)
				throw new Error('The copied rules do not fit on this sheet.')
			const { dropdowns, conditionalFormats } = await materializeClipboardRules(
				clipboard,
				sheet,
				target,
				mode,
			)
			if (mode === 'validation') props.onPasteDropdowns?.(sheet.id, dropdowns)
			else props.onPasteConditionalFormats?.(sheet.id, conditionalFormats)
			setError('')
		} catch (error) {
			setError(
				error instanceof Error ? error.message : 'Could not paste rules.',
			)
		}
	}

	function pasteCells(
		event: React.ClipboardEvent<HTMLInputElement>,
		rowIndex: number,
		columnIndex: number,
	) {
		if (!props.onCellsChange) return
		const rich =
			!draft &&
			(event.clipboardData.getData(workbookClipboardMimeType) ||
				readWorkbookClipboardHtml(event.clipboardData.getData('text/html')))
		if (rich) {
			event.preventDefault()
			void pasteRichCells(rich, rowIndex, columnIndex)
			return
		}
		const text = event.clipboardData.getData('text/plain')
		if (!event.clipboardData.types.includes('text/plain')) return
		if (draft && !/[\t\r\n]/.test(text)) return
		event.preventDefault()
		pasteTextCells(text, rowIndex, columnIndex)
	}

	function pasteTextCells(
		text: string,
		rowIndex: number,
		columnIndex: number,
		mode: 'normal' | 'values' | 'transposed' = 'normal',
	) {
		const isRange = /[\t\r\n]/.test(text)
		const source = isRange ? parseCsvPreview(text, 'tab') : [[text]]
		if (!source) {
			setError('Could not read the pasted cells.')
			return
		}
		const width = source.reduce((max, row) => Math.max(max, row.length), 0)
		const transposed = mode === 'transposed'
		const rows = transposed
			? Array.from({ length: width }, (_, column) =>
					source.map((row) => row[column] ?? ''),
				)
			: source
		const height = rows.length
		const sourceWidth = transposed ? source.length : width
		const target = pasteDestination(rowIndex, columnIndex)
		const repeats = workbookPasteRepeats({ height, width: sourceWidth }, target)
		if (
			height * repeats.rows + target.row > sheet.rows.length ||
			sourceWidth * repeats.columns + target.column > sheet.columns.length
		) {
			if (!props.onImportData) {
				setError('The pasted cells do not fit on this sheet.')
				return
			}
			try {
				props.onImportData({
					sheetId: sheet.id,
					rowId: sheet.rows[target.row],
					columnId: sheet.columns[target.column],
					placement: 'cell',
					values: rows,
					plainText: false,
					source: mode === 'normal' ? 'paste' : 'paste-values',
				})
				setDraft(undefined)
				setError('')
			} catch (error) {
				setError(
					error instanceof Error ? error.message : 'Could not paste the cells.',
				)
			}
			return
		}
		const updates: Array<WorkbookCellUpdate> = []
		for (let y = 0; y < height * repeats.rows; y++) {
			const row = rows[y % height]!
			for (let x = 0; x < sourceWidth * repeats.columns; x++) {
				const input = row[x % sourceWidth]
				if (input === undefined) continue
				const key =
					sheet.rows[target.row + y] + ':' + sheet.columns[target.column + x]
				updates.push({
					key,
					...workbookDelimitedCellValue(input, sheet.cells[key], {
						valuesOnly: mode !== 'normal',
					}),
				})
			}
		}
		setDraft(undefined)
		writeCells(sheet.id, updates)
	}

	async function pasteClipboardValues(
		row: number,
		column: number,
		mode: 'values' | 'transposed' = 'values',
	) {
		try {
			const text = await navigator.clipboard.readText()
			if (text) pasteTextCells(text, row, column, mode)
		} catch {
			setError('Allow clipboard access to paste values.')
		}
	}

	function addSheets(
		sheets: WorkspaceWorkbook['sheets'],
		afterSheetId?: string,
	) {
		if (!props.onAddSheets || !workbook) return
		if (!sheets.length) throw new Error('The file contains no sheets.')
		const names = new Set(
			workbook.sheets.map((item) => item.name.toLowerCase()),
		)
		props.onAddSheets(
			sheets.map((item) => {
				const name = uniqueWorkbookSheetName(item.name, names)
				names.add(name.toLowerCase())
				return { ...item, name }
			}),
			undefined,
			afterSheetId,
		)
		setSelected(sheets[0]!.id)
		setError('')
	}

	function exportDelimited(
		extension: 'csv' | 'tsv',
		delimiter: 'comma' | 'tab',
		mediaType: string,
		range?: Parameters<typeof workbookSheetToDelimitedText>[3],
		target = sheet,
	) {
		const targetDisplay =
			target.id === sheet.id
				? display
				: workbookCellValues(target, baseComputed, numberFormatter).display
		const suffix = range
			? ' ' +
				formatAddress(range.top, range.left) +
				'-' +
				formatAddress(range.bottom, range.right)
			: ''
		downloadBlob(
			new Blob(
				[workbookSheetToDelimitedText(target, targetDisplay, delimiter, range)],
				{
					type: mediaType + ';charset=utf-8',
				},
			),
			target.name + suffix + '.' + extension,
		)
	}

	async function prepareDataImport(
		file: File,
		placement: 'cell' | 'new-sheet' = 'cell',
	) {
		if (!activeRowId || !activeColumnId) return
		try {
			if (file.size > 65536)
				throw new Error('Choose a delimited text file under 64 KiB.')
			const text = await file.text()
			setError('')
			setImportRangeDraft({
				name: file.name,
				sheetName: sheet.name,
				address: formatAddress(activeRow, activeColumn),
				placement,
				text,
				sheetId: sheet.id,
				rowId: activeRowId,
				columnId: activeColumnId,
				separator: /\.(tsv|tab)$/i.test(file.name) ? 'tab' : 'auto',
				customSeparator: '',
				plainText: false,
			})
		} catch (error) {
			setError(
				error instanceof Error
					? error.message
					: 'Could not read the data file.',
			)
		}
	}

	function importData() {
		if (!importRangeDraft || !importPreview?.rows) return
		const { sheetId, rowId, columnId, placement, plainText } = importRangeDraft
		const values = importPreview.rows
		try {
			if (placement === 'new-sheet') {
				if (!props.onAddSheets)
					throw new Error('You can no longer add a sheet to this workbook.')
				addSheets([
					workbookSheetFromDelimitedRows(
						values,
						sheetName(
							importRangeDraft.name.replace(/\.(csv|tsv|tab|txt)$/i, ''),
						),
						{ plainText },
					),
				])
			} else {
				if (!props.onImportData)
					throw new Error('You can no longer edit this sheet.')
				props.onImportData({
					sheetId,
					rowId,
					columnId,
					placement,
					values,
					plainText,
				})
			}
			setImportRangeDraft(undefined)
			setError('')
		} catch (error) {
			setError(
				error instanceof Error ? error.message : 'Could not import the data.',
			)
		}
	}

	async function addImportedWorkbook(imported: WorkspaceWorkbook) {
		if (!workbook || !props.onAddSheets) return
		if (!imported.sheets.length) throw new Error('The file contains no sheets.')
		const existingNames = new Set(
			workbook.sheets.map(({ name }) => name.toLowerCase()),
		)
		const reservedNames = new Set([
			...existingNames,
			...imported.sheets.map(({ name }) => name.toLowerCase()),
		])
		const conflicts = imported.sheets.filter(({ name }) =>
			existingNames.has(name.toLowerCase()),
		)
		if (conflicts.length) {
			const { loadWorkbookSheetReferenceRewriter } =
				await import('#universal/workbook-sheet-references.ts')
			const rewriteReferences = await loadWorkbookSheetReferenceRewriter()
			for (const sheet of conflicts) {
				const name = uniqueWorkbookSheetName(sheet.name, reservedNames)
				reservedNames.add(name.toLowerCase())
				renameWorkbookSheet(imported, sheet.id, name, rewriteReferences)
			}
		}
		props.onAddSheets(imported.sheets, imported.namedRanges)
		setSelected(
			(imported.sheets.find((item) => !item.hidden) ?? imported.sheets[0])!.id,
		)
		setError('')
	}

	function addBlankSheet() {
		if (!workbook) return
		const newSheet = createBlankWorkbookSheet(workbook)
		try {
			addSheets([newSheet])
			return newSheet.id
		} catch (error) {
			setError(
				error instanceof Error ? error.message : 'Could not add the sheet.',
			)
		}
	}

	function appendLine(axis: 'rows' | 'columns', count = 1) {
		try {
			props.onAppendLine?.(sheet.id, axis, count)
			setAppendDraft(undefined)
			setError('')
		} catch (error) {
			setError(
				error instanceof Error ? error.message : 'Could not grow the sheet.',
			)
		}
	}

	function editSheetName(item: WorkspaceWorkbook['sheets'][number]) {
		setError('')
		setRenameDraft({ id: item.id, name: item.name })
	}

	async function renameSheet() {
		if (!renameDraft || !props.onRenameSheet || renaming) return
		setRenaming(true)
		try {
			await props.onRenameSheet(renameDraft.id, renameDraft.name)
			setRenameDraft(undefined)
			setError('')
		} catch (error) {
			setError(
				error instanceof Error ? error.message : 'Could not rename the sheet.',
			)
		} finally {
			setRenaming(false)
		}
	}

	const sheetIndex = visibleSheets.findIndex(({ id }) => id === sheet.id)
	function switchSheet(step: number) {
		const next = visibleSheets[sheetIndex + step]
		if (!next) return
		pendingGridFocus.current = next.id
		setSelected(next.id)
		setFindIndex(0)
	}
	function moveSheet(
		item: WorkspaceWorkbook['sheets'][number],
		neighbor: WorkspaceWorkbook['sheets'][number] | undefined,
		position: WorkbookSheetMove['position'],
	) {
		if (!neighbor) return
		try {
			props.onMoveSheet?.({
				sheet_id: item.id,
				anchor_sheet_id: neighbor.id,
				position,
			})
			setError('')
		} catch (error) {
			setError(
				error instanceof Error ? error.message : 'Could not move the sheet.',
			)
		}
	}

	function sheetDropSide(event: React.DragEvent<HTMLButtonElement>) {
		const tab = event.currentTarget
		const bounds = tab.getBoundingClientRect()
		const isLeft = event.clientX < bounds.left + bounds.width / 2
		return isLeft !== (getComputedStyle(tab).direction === 'rtl')
			? 'before'
			: 'after'
	}

	function changeSheetVisibility(
		item: WorkspaceWorkbook['sheets'][number],
		hidden: boolean,
	) {
		try {
			props.onSheetVisibility?.(item.id, hidden)
			if (hidden && item.id === sheet.id)
				setSelected(
					(visibleSheets[sheetIndex + 1] ?? visibleSheets[sheetIndex - 1])?.id,
				)
			else if (!hidden) setSelected(item.id)
			setError('')
		} catch (error) {
			setError(
				error instanceof Error
					? error.message
					: 'Could not change sheet visibility.',
			)
		}
	}

	function duplicateSheet(item: WorkspaceWorkbook['sheets'][number]) {
		try {
			addSheets([duplicateWorkbookSheet(item)], item.id)
		} catch (error) {
			setError(
				error instanceof Error
					? error.message
					: 'Could not duplicate the sheet.',
			)
		}
	}

	async function copySheetToWorkbook() {
		if (!workbook || !sheetCopy || copyingSheet) return
		const target = workbook.sheets.find(({ id }) => id === sheetCopy.id)
		const name = sheetCopy.name.trim()
		if (
			!target ||
			sheetCopy.destinationDirty ||
			(!name && !sheetCopy.destination)
		)
			return
		setCopyingSheet(true)
		try {
			const content: WorkspaceWorkbook = {
				version: workbook.version,
				sheets: [target],
				namedRanges: workbook.namedRanges?.filter(
					({ sheetId }) => sheetId === target.id,
				),
			}
			if (sheetCopy.destination) {
				if (!props.onCopySheetToExistingWorkbook) return
				await props.onCopySheetToExistingWorkbook(
					sheetCopy.destination,
					content,
				)
			} else {
				const ok = await props.onCopySheetToWorkbook?.(name, content)
				if (!ok) throw new Error('Could not create the workbook. Try again.')
			}
			setSheetCopy(undefined)
		} catch (error) {
			setSheetCopy({
				...sheetCopy,
				error:
					error instanceof Error
						? error.message
						: 'Could not create the workbook.',
			})
		} finally {
			setCopyingSheet(false)
		}
	}

	const hiddenSheets = workbook.sheets.filter((item) => item.hidden)
	function sheetActions(item: WorkspaceWorkbook['sheets'][number]) {
		const index = visibleSheets.findIndex(({ id }) => id === item.id)
		const actions: Array<ContextAction> = []
		if (props.onRenameSheet)
			actions.push({
				id: 'rename',
				label: 'Rename sheet',
				run: () => editSheetName(item),
			})
		if (props.onAddSheets)
			actions.push({
				id: 'duplicate',
				label: 'Duplicate sheet',
				run: () => duplicateSheet(item),
			})
		if (props.onCopySheetToWorkbook)
			actions.push({
				id: 'copy-to-workbook',
				label: 'Copy to new workbook',
				run: () => setSheetCopy({ id: item.id, name: item.name }),
			})
		if (
			props.onCopySheetToExistingWorkbook &&
			props.sheetCopyDestinations?.length
		)
			actions.push({
				id: 'copy-to-existing-workbook',
				label: 'Copy to existing workbook',
				run: () =>
					setSheetCopy({ id: item.id, name: item.name, destination: '' }),
			})
		if (props.onMoveSheet)
			actions.push(
				{
					id: 'move-left',
					label: 'Move left',
					disabled: index <= 0,
					run: () => moveSheet(item, visibleSheets[index - 1], 'before'),
				},
				{
					id: 'move-right',
					label: 'Move right',
					disabled: index >= visibleSheets.length - 1,
					run: () => moveSheet(item, visibleSheets[index + 1], 'after'),
				},
			)
		if (props.onSheetVisibility)
			actions.push(
				{
					id: 'hide',
					label: 'Hide sheet',
					disabled: visibleSheets.length <= 1,
					run: () => changeSheetVisibility(item, true),
				},
				...hiddenSheets.map((hidden) => ({
					id: 'show-' + hidden.id,
					label: 'Show ' + hidden.name,
					run: () => changeSheetVisibility(hidden, false),
				})),
			)
		if (props.onDeleteSheet)
			actions.push({
				id: 'delete-sheet',
				label: 'Delete sheet',
				disabled: !item.hidden && visibleSheets.length <= 1,
				run: async () => {
					try {
						await props.onDeleteSheet?.(item.id)
						setError('')
					} catch (error) {
						setError(
							error instanceof Error
								? error.message
								: 'Could not delete the sheet.',
						)
					}
				},
			})
		const workbookHref = props.workbookHref
		if (workbookHref)
			actions.push({
				id: 'copy-sheet-link',
				label: 'Copy link to sheet',
				run: async () => {
					try {
						const url = new URL(workbookHref, window.location.origin)
						url.searchParams.set('workbookSheet', item.id)
						await navigator.clipboard.writeText(url.href)
						setError('')
					} catch {
						setError('Could not copy the sheet link.')
					}
				},
			})
		if (props.onGridlinesChange)
			actions.push({
				id: 'gridlines',
				label: item.hideGridlines ? 'Show gridlines' : 'Hide gridlines',
				run: () =>
					props.onGridlinesChange?.(item.id, Boolean(item.hideGridlines)),
			})
		for (const [extension, delimiter, mediaType] of [
			['csv', 'comma', 'text/csv'],
			['tsv', 'tab', 'text/tab-separated-values'],
		] as const)
			actions.push({
				id: 'export-sheet-' + extension,
				label: 'Export sheet as ' + extension.toUpperCase(),
				disabled:
					hasFormulas && !(item.id === sheet.id ? computed : baseComputed),
				run: () =>
					exportDelimited(extension, delimiter, mediaType, undefined, item),
			})
		return actions
	}

	if (embeddedFilterId && !embeddedFilter)
		return (
			<p {...css({ '--padding-inline': `calc(${spacing.xs} * 12 / 4)` })}>
				This filter view is unavailable.
			</p>
		)
	if (embeddedRangeLink && !embeddedRange)
		return (
			<p {...css({ '--padding-inline': `calc(${spacing.xs} * 12 / 4)` })}>
				This workbook range is unavailable.
			</p>
		)
	if (
		embeddedRange &&
		(hiddenRows.size === sheet.rows.length ||
			hiddenColumns.size === sheet.columns.length)
	)
		return (
			<p {...css({ '--padding-inline': `calc(${spacing.xs} * 12 / 4)` })}>
				The cells in this range are hidden.
			</p>
		)

	return (
		<Tabs
			activeTab={sheet.id}
			onActiveTabChange={(id) => {
				const input = formulaInput.current
				if (id !== sheet.id && input && formulaDraft?.input.startsWith('='))
					formulaTabSwitch.current = {
						sheetId: id,
						start: input.selectionStart,
						end: input.selectionEnd,
					}
				setSelected(id)
				setFindIndex(0)
			}}
			ref={workbookSurface}
			{...css({
				'--{&&}_display': 'flex',
				'--{&&}_flex-direction': 'column',
				'--{&&}_gap': 0,
				'--{&&}_flex': props.fill ? 1 : undefined,
				'--{&&}_min-height': '0',
				'--{&&}_min-width': '0',
				'--{&&}_max-height': props.fill
					? undefined
					: props.embedded
						? 'min(360px, 60dvh)'
						: '75dvh',
				'--{&&}_background': colors.background,
			})}
		>
			<PageCommands
				scope={workbookToolsScope}
				commands={
					!props.embedded && !draft && !formulaDraft
						? [
								{
									id: 'workbook.find',
									title: 'Find in sheet',
									kind: 'action',
									icon: 'search',
									run: () => openWorkbookFind(),
								},
								{
									id: 'workbook.show-formulas',
									title: showFormulas ? 'Hide formulas' : 'Show formulas',
									kind: 'action',
									icon: 'eye',
									run: () => setShowFormulas((current) => !current),
								},
								{
									id: 'workbook.compact-controls',
									title: compactControls
										? 'Show full workbook toolbar'
										: 'Hide workbook toolbar commands',
									keywords: 'compact controls',
									kind: 'action',
									icon: 'chevron-up',
									run: toggleCompactControls,
								},
								...(props.onGridlinesChange
									? [
											{
												id: 'workbook.gridlines',
												title: sheet.hideGridlines
													? 'Show gridlines'
													: 'Hide gridlines',
												kind: 'action' as const,
												icon: 'eye' as const,
												run: () =>
													props.onGridlinesChange?.(
														sheet.id,
														Boolean(sheet.hideGridlines),
													),
											},
										]
									: []),
								...(props.onAddSheets
									? [
											{
												id: 'workbook.add-sheet',
												title: 'Add sheet',
												keywords: 'insert new sheet tab',
												kind: 'action' as const,
												icon: 'plus' as const,
												run: () => {
													pendingGridFocus.current = addBlankSheet()
												},
											},
										]
									: []),
								...(props.onCellsChange
									? timestampActions.map(({ format, label }) => ({
											id: 'workbook.timestamp.' + format,
											title: label,
											kind: 'action' as const,
											icon: 'plus' as const,
											run: () => insertTimestamp(format),
										}))
									: []),
								...(!hasFormulas || computed
									? [
											{
												id: 'workbook.print',
												title: 'Print spreadsheet',
												kind: 'action' as const,
												icon: 'file' as const,
												run: () => setPrintOpen(true),
											},
										]
									: []),
								...(props.onCellsChange && selectedKeys.length
									? [
											{
												id: 'workbook.replace',
												title: 'Find and replace in sheet',
												icon: 'search' as const,
												run: () => openWorkbookFind(true),
											},
											{
												id: 'workbook.trim-whitespace',
												title: 'Trim whitespace',
												icon: 'edit' as const,
												run: trimWhitespace,
											},
											{
												id: 'workbook.clear-formatting',
												title: 'Clear formatting',
												icon: 'edit' as const,
												run: clearFormatting,
											},
											{
												id: 'workbook.copy-formatting',
												title: 'Copy cell formatting',
												icon: 'paint-roller' as const,
												run: copyCellFormatting,
											},
											...(copiedFormatting
												? [
														{
															id: 'workbook.apply-formatting',
															title: 'Apply copied formatting',
															icon: 'paint-roller' as const,
															run: applyCopiedFormatting,
														},
													]
												: []),
											{
												id: 'workbook.checkbox',
												title: checkboxSelected
													? 'Remove checkboxes'
													: 'Insert checkboxes',
												icon: 'two-checkmarks' as const,
												run: toggleCheckboxes,
											},
											...formatOptions.map(({ label, value }) => ({
												id: 'workbook.format.' + value,
												title: 'Format as ' + label,
												icon: 'file' as const,
												run: () => formatSelection(value),
											})),
											...textStyles.map(({ label, style, active }) => ({
												id: 'workbook.style.' + style,
												title: active
													? 'Remove ' + label.toLowerCase()
													: 'Apply ' + label.toLowerCase(),
												icon: 'edit' as const,
												run: () => toggleTextStyle(style),
											})),
											...(['down', 'right', 'up', 'left'] as const)
												.filter(canFill)
												.map((direction) => ({
													id: 'workbook.fill.' + direction,
													title: 'Fill ' + direction,
													icon: 'edit' as const,
													run: () => fillSelection(direction),
												})),
										].map((command) => ({
											...command,
											kind: 'action' as const,
										}))
									: []),
							]
						: []
				}
			/>
			{/* The focused editor handles text input and edit keys locally. */}
			<HotkeysProvider
				scope={'workbook-editor-' + editorScope}
				exclusive
				enabled={Boolean(draft || formulaDraft)}
			>
				{null}
			</HotkeysProvider>
			<div
				role="group"
				aria-label="Workbook actions"
				ref={workbookActions}
				{...css(
					{
						'--display': props.embedded ? 'none' : 'flex',
						'--align-items': 'center',
						'--gap': `calc(${spacing.xs} * 3 / 4)`,
						'--padding': `${spacing.xs} ${spacing.sm}`,
						'--flex-shrink': 0,
						'--background': colors.surface,
						'--border-bottom': `1px solid ${colors.borderSubtle}`,
					},
					compactControls
						? { '--{&>:not([data-workbook-compact-control])}_display': 'none' }
						: {},
				)}
			>
				{props.history &&
					(['undo', 'redo'] as const).map((action) => {
						const label = action === 'undo' ? 'Undo' : 'Redo'
						const enabled =
							action === 'undo'
								? props.history?.canUndo
								: props.history?.canRedo
						return (
							<ControlTooltip
								key={action}
								trigger={
									<Button
										variant="ghost"
										type="button"
										{...css(sheetButtonCss)}
										aria-label={label}
										disabled={!enabled}
										onClick={props.history?.[action]}
									>
										<span
											{...css({
												'--display': 'inline-flex',
												'--transform':
													action === 'undo' ? 'scaleX(-1)' : undefined,
											})}
										>
											{renderIcon('redo', { size: '16px' })}
										</span>
									</Button>
								}
							>
								{label}
							</ControlTooltip>
						)
					})}

				{props.onAddSheets && (
					<>
						<ControlTooltip
							trigger={
								<Button
									variant="ghost"
									type="button"
									aria-label="Import spreadsheet"
									{...css(sheetButtonCss)}
									onClick={() => importInput.current?.click()}
								>
									{renderIcon('inbox', { size: '16px' })}
								</Button>
							}
						>
							Import spreadsheet
						</ControlTooltip>
						<input
							ref={importInput}
							aria-label="Spreadsheet file"
							type="file"
							accept=".csv,.tsv,.tab,.txt,.xlsx"
							hidden
							onChange={async (event) => {
								const file = event.currentTarget.files?.[0]
								event.currentTarget.value = ''
								if (!file) return
								if (!/\.xlsx$/i.test(file.name)) {
									await prepareDataImport(file, 'new-sheet')
									return
								}
								try {
									if (file.size > 1024 * 1024)
										throw new Error('Choose an Excel file under 1 MiB.')
									const { workbookFromXlsx } =
										await import('#universal/workbook-xlsx.ts')
									await addImportedWorkbook(
										await workbookFromXlsx(await file.arrayBuffer()),
									)
								} catch (error) {
									setError(
										error instanceof Error
											? error.message
											: 'Could not import the spreadsheet.',
									)
								}
							}}
						/>
					</>
				)}
				<Menu modal={false}>
					<ControlTooltip
						trigger={
							<MenuTrigger
								{...sheetTrigger}
								aria-label="Export spreadsheet"
								ref={exportButton}
							>
								<ShareIcon kind="download" />
							</MenuTrigger>
						}
					>
						Export spreadsheet
					</ControlTooltip>
					<MenuContent
						scopeHotkeys
						align="start"
						sideOffset={4}
						aria-label="Export spreadsheet"
					>
						{(
							[
								{
									extension: 'csv',
									delimiter: 'comma',
									mediaType: 'text/csv',
								},
								{
									extension: 'tsv',
									delimiter: 'tab',
									mediaType: 'text/tab-separated-values',
								},
							] as const
						).map(({ extension, delimiter, mediaType }) => (
							<MenuItem
								key={extension}
								disabled={Boolean(hasFormulas && !computed)}
								onClick={() => exportDelimited(extension, delimiter, mediaType)}
							>
								Export {extension.toUpperCase()}
							</MenuItem>
						))}
						{multipleSelected && selection && (
							<>
								<MenuSeparator />
								<MenuItem
									disabled={Boolean(hasFormulas && !computed)}
									onClick={() =>
										exportDelimited('csv', 'comma', 'text/csv', selection)
									}
								>
									Export selection as CSV
								</MenuItem>
								<MenuItem
									disabled={Boolean(hasFormulas && !computed)}
									onClick={() =>
										exportDelimited(
											'tsv',
											'tab',
											'text/tab-separated-values',
											selection,
										)
									}
								>
									Export selection as TSV
								</MenuItem>
								<MenuSeparator />
							</>
						)}
						<MenuItem
							onClick={async () => {
								try {
									const { workbookToXlsx } =
										await import('#universal/workbook-xlsx.ts')
									const title =
										props.name.replace(/\.xlsx$/i, '').trim() || 'Workbook'
									const bytes = await workbookToXlsx(workbook, title)
									downloadBlob(
										new Blob([bytes], {
											type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
										}),
										title + '.xlsx',
									)
									setError('')
								} catch (error) {
									setError(
										error instanceof Error
											? error.message
											: 'Could not export the workbook.',
									)
								}
							}}
						>
							Export Excel
						</MenuItem>
						<MenuSeparator />
						<MenuItem
							disabled={Boolean(hasFormulas && !computed)}
							onClick={() => setPrintOpen(true)}
						>
							Print spreadsheet
						</MenuItem>
					</MenuContent>
				</Menu>
				<ControlTooltip
					trigger={
						<Button
							variant="ghost"
							type="button"
							aria-label="Workbook keyboard shortcuts"
							aria-keyshortcuts="Control+/ Meta+/"
							{...css(sheetButtonCss)}
							onClick={() => setShortcutsOpen(true)}
						>
							{renderIcon('information', { size: '16px' })}
						</Button>
					}
				>
					Workbook keyboard shortcuts
				</ControlTooltip>
				<ControlTooltip
					trigger={
						<Button
							variant="ghost"
							ref={findButton}
							type="button"
							{...css(sheetButtonCss)}
							aria-label="Find in sheet"
							aria-expanded={findOpen}
							onClick={() => {
								if (findOpen) findInput.current?.select()
								else setFindOpen(true)
							}}
						>
							{renderIcon('search', { size: '16px' })}
						</Button>
					}
				>
					Find in sheet
				</ControlTooltip>

				{activeKey && props.onCellsChange && (
					<Menu modal={false}>
						<ControlTooltip
							trigger={
								<MenuTrigger {...sheetTrigger} aria-label="Number format">
									123
								</MenuTrigger>
							}
						>
							Number format
						</ControlTooltip>
						<MenuContent
							scopeHotkeys
							align="start"
							sideOffset={4}
							aria-label="Number format"
						>
							<MenuRadioGroup
								value={
									multipleSelected
										? ''
										: sheet.cells[activeKey]?.numberFormatCode
											? (workbookNumberPreset(
													sheet.cells[activeKey]?.numberFormatCode,
												)?.value ?? '')
											: (sheet.cells[activeKey]?.format ?? 'automatic')
								}
								onValueChange={(value) => {
									const option = formatOptions.find(
										(format) => format.value === value,
									)
									if (option) formatSelection(option.value)
									else {
										const preset = workbookNumberPresets.find(
											(item) => item.value === value,
										)
										if (preset) applyNumberFormatCode(preset.code)
									}
								}}
							>
								{formatOptions.map((option) => (
									<MenuRadioItem
										key={option.value}
										value={option.value}
										closeOnClick
										aria-keyshortcuts={
											option.shortcut
												? 'Control+Shift+' + option.shortcut
												: undefined
										}
										{...css(overlayItemCss)}
									>
										{option.label}
										<MenuRadioItemIndicator>
											{renderIcon('check', { size: '14px' })}
										</MenuRadioItemIndicator>
									</MenuRadioItem>
								))}
								{workbookNumberPresets.map(({ value, label }) => (
									<MenuRadioItem
										key={value}
										value={value}
										closeOnClick
										{...css(overlayItemCss)}
									>
										{label}
										<MenuRadioItemIndicator>
											{renderIcon('check', { size: '14px' })}
										</MenuRadioItemIndicator>
									</MenuRadioItem>
								))}
							</MenuRadioGroup>
							<MenuSeparator />
							<MenuItem
								disabled={!multipleSelected && !decimalFormat(activeKey, 1)}
								onClick={() => changeDecimalPlaces(1)}
							>
								Increase decimal places
							</MenuItem>
							<MenuItem
								disabled={!multipleSelected && !decimalFormat(activeKey, -1)}
								onClick={() => changeDecimalPlaces(-1)}
							>
								Decrease decimal places
							</MenuItem>
							<MenuItem onClick={() => setCurrencyFormatOpen(true)}>
								Choose currency
							</MenuItem>
							<MenuItem
								onClick={() => {
									setNumberFormatMode('number')
									setNumberFormatDraft(
										sheet.cells[activeKey]?.numberFormatCode ?? '',
									)
								}}
							>
								Custom number format
							</MenuItem>
							<MenuItem
								onClick={() => {
									setNumberFormatMode('date')
									setNumberFormatDraft(
										activeFormat &&
											(isWorkbookDateFormat(activeFormat) ||
												activeFormat === 'duration')
											? (sheet.cells[activeKey]?.numberFormatCode ??
													'yyyy-mm-dd')
											: 'yyyy-mm-dd',
									)
								}}
							>
								Custom date and time
							</MenuItem>
							<MenuSeparator />
							<MenuItem aria-keyshortcuts="Control+\" onClick={clearFormatting}>
								Clear formatting
							</MenuItem>
						</MenuContent>
					</Menu>
				)}
				{activeKey && props.onCellsChange && (
					<Menu modal={false}>
						<ControlTooltip
							trigger={
								<MenuTrigger
									aria-label="Font"
									{...css(sheetTrigger.style, {
										'--width': 'auto',
										'--max-width': '9rem',
										'--padding-inline': `calc(${spacing.xs} * 6 / 4)`,
										'--gap': spacing.xs,
									})}
								>
									<span
										{...css({
											'--max-width': '7rem',
											'--overflow': 'hidden',
											'--text-overflow': 'ellipsis',
											'--white-space': 'nowrap',
											'--font-family':
												!mixedFontFamilies && selectedFontFamily
													? workbookFontFamilyCss(selectedFontFamily)
													: undefined,
										})}
									>
										{mixedFontFamilies
											? 'Mixed fonts'
											: (selectedFontFamily ?? 'Default font')}
									</span>
									{renderIcon('chevron-down', { size: '12px' })}
								</MenuTrigger>
							}
						>
							Font
						</ControlTooltip>
						<MenuContent
							scopeHotkeys
							align="start"
							sideOffset={4}
							aria-label="Font"
						>
							<MenuRadioGroup
								value={
									mixedFontFamilies ? '' : (selectedFontFamily ?? 'default')
								}
								onValueChange={(value) =>
									writeCells(
										sheet.id,
										selectedKeys.map((key) => ({
											key,
											fontFamily: value === 'default' ? null : value,
										})),
									)
								}
							>
								{['default', ...fontFamilies].map((family) => (
									<MenuRadioItem
										key={family}
										value={family}
										closeOnClick
										{...css(overlayItemCss, {
											'--font-family':
												family === 'default'
													? undefined
													: workbookFontFamilyCss(family),
										})}
									>
										{family === 'default' ? 'Default font' : family}
										<MenuRadioItemIndicator>
											{renderIcon('check', { size: '14px' })}
										</MenuRadioItemIndicator>
									</MenuRadioItem>
								))}
							</MenuRadioGroup>
						</MenuContent>
					</Menu>
				)}
				{activeKey && props.onCellsChange && (
					<ControlTooltip
						trigger={
							<Input
								type="text"
								inputMode="decimal"
								aria-label="Font size (pt)"
								placeholder={mixedFontSizes ? 'Mixed' : 'Default'}
								value={
									fontSizeDraft ??
									(mixedFontSizes ? '' : (selectedFontSize ?? ''))
								}
								{...css({
									'--width': '4.25rem',
									'--height': '28px',
									'--padding': `0 calc(${spacing.xs} * 6 / 4)`,
									'--text-align': 'center',
								})}
								onFocus={(event) => event.currentTarget.select()}
								onChange={(event) =>
									setFontSizeDraft(event.currentTarget.value)
								}
								onBlur={commitFontSize}
								onKeyDown={(event) => {
									if (event.key === 'Enter') {
										event.preventDefault()
										event.stopPropagation()
										commitFontSize()
									} else if (
										event.key === 'Escape' &&
										fontSizeDraft !== undefined
									) {
										event.preventDefault()
										event.stopPropagation()
										setFontSizeDraft(undefined)
									}
								}}
							/>
						}
					>
						Font size (pt)
					</ControlTooltip>
				)}
				{activeKey && props.onCellsChange && (
					<Menu modal={false}>
						<ControlTooltip
							trigger={
								<MenuTrigger
									aria-label="Horizontal alignment"
									{...sheetTrigger}
								>
									{renderIcon('text-align', { size: '16px' })}
								</MenuTrigger>
							}
						>
							Horizontal alignment
						</ControlTooltip>
						<MenuContent
							scopeHotkeys
							align="start"
							sideOffset={4}
							aria-label="Horizontal alignment"
						>
							<MenuRadioGroup
								value={
									multipleSelected
										? ''
										: (sheet.cells[activeKey]?.alignment ?? 'default')
								}
								onValueChange={(value) =>
									setHorizontalAlignment(
										value === 'default'
											? null
											: (value as WorkbookCellAlignment),
									)
								}
							>
								{(['default', 'left', 'center', 'right'] as const).map(
									(value) => (
										<MenuRadioItem
											key={value}
											closeOnClick
											value={value}
											{...css(overlayItemCss)}
										>
											{value === 'default'
												? 'Default'
												: value[0]!.toUpperCase() + value.slice(1)}
											<MenuRadioItemIndicator>
												{renderIcon('check', { size: '14px' })}
											</MenuRadioItemIndicator>
										</MenuRadioItem>
									),
								)}
							</MenuRadioGroup>
						</MenuContent>
					</Menu>
				)}
				{activeKey && props.onCellsChange && (
					<Menu modal={false}>
						<ControlTooltip
							trigger={
								<MenuTrigger aria-label="Vertical alignment" {...sheetTrigger}>
									{
										<span
											{...css({
												'--display': 'flex',
												'--transform': 'rotate(90deg)',
											})}
										>
											{renderIcon('text-align', { size: '16px' })}
										</span>
									}
								</MenuTrigger>
							}
						>
							Vertical alignment
						</ControlTooltip>
						<MenuContent
							scopeHotkeys
							align="start"
							sideOffset={4}
							aria-label="Vertical alignment"
						>
							<MenuRadioGroup
								value={
									multipleSelected
										? ''
										: (sheet.cells[activeKey]?.verticalAlignment ?? 'default')
								}
								onValueChange={(value) =>
									writeCells(
										sheet.id,
										selectedKeys.map((key) => ({
											key,
											verticalAlignment:
												value === 'default'
													? null
													: (value as WorkbookCellVerticalAlignment),
										})),
									)
								}
							>
								{(['default', 'top', 'center', 'bottom'] as const).map(
									(value) => (
										<MenuRadioItem
											key={value}
											closeOnClick
											value={value}
											{...css(overlayItemCss)}
										>
											{value === 'default'
												? 'Default'
												: value[0]!.toUpperCase() + value.slice(1)}
											<MenuRadioItemIndicator>
												{renderIcon('check', { size: '14px' })}
											</MenuRadioItemIndicator>
										</MenuRadioItem>
									),
								)}
							</MenuRadioGroup>
						</MenuContent>
					</Menu>
				)}
				{activeKey && props.onCellsChange && (
					<ControlTooltip
						trigger={
							<Button
								variant="ghost"
								type="button"
								aria-label={
									paintMode
										? 'Cancel format painter'
										: copiedFormatting
											? 'Apply copied formatting'
											: 'Copy cell formatting'
								}
								aria-pressed={Boolean(paintMode)}
								{...css(
									sheetButtonCss,
									copiedFormatting
										? { '--background': colors.primarySoftest }
										: {},
								)}
								onClick={() => {
									if (paintMode) cancelFormatPainter()
									else if (copiedFormatting) applyCopiedFormatting()
									else {
										copyCellFormatting()
										setPaintMode('once')
									}
								}}
								onDoubleClick={() => {
									copyCellFormatting()
									setPaintMode('repeat')
								}}
								aria-keyshortcuts={
									copiedFormatting
										? 'Control+Alt+V Meta+Alt+V'
										: 'Control+Alt+C Meta+Alt+C'
								}
								onKeyDown={(event) => {
									if (event.key === 'Escape') cancelFormatPainter()
								}}
							>
								{renderIcon('paint-roller', { size: '16px' })}
							</Button>
						}
					>
						{paintMode
							? 'Cancel format painter'
							: copiedFormatting
								? 'Apply copied formatting to the selection'
								: 'Copy cell formatting. Double-click to paint multiple ranges.'}
					</ControlTooltip>
				)}
				{activeKey && props.onCellsChange && (
					<Menu>
						<ControlTooltip
							trigger={
								<MenuTrigger aria-label="Text wrapping" {...sheetTrigger}>
									{renderIcon('text-wrap', { size: '16px' })}
								</MenuTrigger>
							}
						>
							Text wrapping
						</ControlTooltip>
						<MenuContent
							scopeHotkeys
							align="start"
							sideOffset={4}
							aria-label="Text wrapping"
						>
							<MenuRadioGroup
								value={wrappingMode}
								onValueChange={(value) =>
									writeCells(
										sheet.id,
										selectedKeys.map((key) => ({
											key,
											wrap: value === 'wrap',
											overflow: value === 'overflow',
										})),
									)
								}
							>
								{(['Overflow', 'Wrap', 'Clip'] as const).map((label) => (
									<MenuRadioItem
										key={label}
										value={label.toLowerCase()}
										closeOnClick
										{...css(overlayItemCss)}
									>
										{label}
										<MenuRadioItemIndicator>
											{renderIcon('check', { size: '14px' })}
										</MenuRadioItemIndicator>
									</MenuRadioItem>
								))}
							</MenuRadioGroup>
						</MenuContent>
					</Menu>
				)}
				{activeKey && props.onCellsChange && (
					<Menu>
						<ControlTooltip
							trigger={
								<MenuTrigger aria-label="Text rotation" {...sheetTrigger}>
									<span
										{...css({
											'--display': 'flex',
											'--transform': 'rotate(-30deg)',
										})}
									>
										{renderIcon('text-align', { size: '16px' })}
									</span>
								</MenuTrigger>
							}
						>
							Text rotation
						</ControlTooltip>
						<MenuContent
							scopeHotkeys
							align="start"
							sideOffset={4}
							aria-label="Text rotation"
						>
							<MenuRadioGroup
								value={rotationMode}
								onValueChange={(value) =>
									setTextRotation(
										value === 'none'
											? null
											: value === 'stacked'
												? 'stacked'
												: Number(value),
									)
								}
							>
								{(
									[
										['None', 'none'],
										['Tilt up', '45'],
										['Tilt down', '-45'],
										['Stack vertically', 'stacked'],
										['Rotate up', '90'],
										['Rotate down', '-90'],
									] as const
								).map(([label, value]) => (
									<MenuRadioItem
										key={value}
										value={value}
										closeOnClick
										{...css(overlayItemCss)}
									>
										{label}
										<MenuRadioItemIndicator>
											{renderIcon('check', { size: '14px' })}
										</MenuRadioItemIndicator>
									</MenuRadioItem>
								))}
							</MenuRadioGroup>
							<MenuItem
								onClick={() => {
									const angle = sheet.cells[activeKey]?.rotation
									setRotationDraft(
										typeof angle === 'number' ? String(angle) : '0',
									)
								}}
							>
								Custom angle
							</MenuItem>
						</MenuContent>
					</Menu>
				)}
				{activeKey &&
					props.onCellsChange &&
					(['text', 'fill'] as const).map((kind) => {
						const property = kind === 'text' ? 'textColor' : 'fillColor'
						return (
							<WorkbookColorMenu
								key={kind}
								kind={kind}
								value={
									multipleSelected ? '' : sheet.cells[activeKey]?.[property]
								}
								buttonCss={sheetTrigger}
								onChange={(color) =>
									writeCells(
										sheet.id,
										selectedKeys.map((key) => ({ key, [property]: color })),
									)
								}
							/>
						)
					})}
				{selection && activeKey && props.onCellsChange && (
					<Menu modal={false}>
						<ControlTooltip
							trigger={
								<MenuTrigger aria-label="Borders" {...sheetTrigger}>
									{renderIcon('cell-borders', { size: '16px' })}
								</MenuTrigger>
							}
						>
							Borders
						</ControlTooltip>
						<MenuContent
							scopeHotkeys
							align="start"
							sideOffset={4}
							aria-label="Borders"
						>
							{(
								Object.keys(borderPresets) as Array<keyof typeof borderPresets>
							).map((preset) => (
								<MenuItem
									key={preset}
									onClick={() => setSelectionBorders(preset)}
								>
									{borderPresets[preset]}
								</MenuItem>
							))}
							<MenuSeparator />
							<MenuItem onClick={() => setSelectionBorders('none')}>
								Clear borders
							</MenuItem>
						</MenuContent>
					</Menu>
				)}
				{activeKey &&
					props.onCellsChange &&
					textStyles.map(({ style, label, active }) => (
						<ControlTooltip
							key={style}
							trigger={
								<Button
									variant="ghost"
									type="button"
									aria-label={label}
									aria-pressed={active}
									{...css(sheetButtonCss, {
										'--background': active ? colors.primarySoftest : undefined,
										'--font-weight': style === 'bold' ? 700 : undefined,
										'--font-style': style === 'italic' ? 'italic' : undefined,
										'--text-decoration':
											style === 'underline'
												? 'underline'
												: style === 'strikethrough'
													? 'line-through'
													: undefined,
									})}
									onClick={() => toggleTextStyle(style)}
								>
									{label[0]}
								</Button>
							}
						>
							{label}
						</ControlTooltip>
					))}
				{props.onCellsChange && (
					<Menu modal={false}>
						<ControlTooltip
							trigger={
								<MenuTrigger
									{...sheetTrigger}
									aria-label="Paste special"
									disabled={!activeKey}
								>
									{renderIcon('clipboard', { size: '16px' })}
								</MenuTrigger>
							}
						>
							Paste special
						</ControlTooltip>
						<MenuContent
							scopeHotkeys
							align="start"
							sideOffset={4}
							aria-label="Paste special"
						>
							<MenuItem
								disabled={!activeKey}
								onClick={() =>
									void pasteClipboardValues(activeRow, activeColumn)
								}
							>
								Paste values only
							</MenuItem>
							<MenuItem
								disabled={!activeKey}
								onClick={() =>
									void pasteClipboardSpecial(
										activeRow,
										activeColumn,
										'formulas',
									)
								}
							>
								Paste formulas only
							</MenuItem>
							<MenuItem
								disabled={!activeKey}
								onClick={() =>
									void pasteClipboardSpecial(
										activeRow,
										activeColumn,
										'formatting',
									)
								}
							>
								Paste formatting only
							</MenuItem>
							<MenuItem
								disabled={!activeKey}
								onClick={() =>
									void pasteClipboardSpecial(
										activeRow,
										activeColumn,
										'except-borders',
									)
								}
							>
								Paste all except borders
							</MenuItem>
							{props.onColumnResize && (
								<MenuItem
									disabled={!activeKey}
									onClick={() =>
										void pasteClipboardSpecial(
											activeRow,
											activeColumn,
											'column-widths',
										)
									}
								>
									Paste column widths only
								</MenuItem>
							)}
							{props.onPasteDropdowns && (
								<MenuItem
									disabled={!activeKey}
									onClick={() =>
										void pasteClipboardSpecial(
											activeRow,
											activeColumn,
											'validation',
										)
									}
								>
									Paste data validation only
								</MenuItem>
							)}
							{props.onPasteConditionalFormats && (
								<MenuItem
									disabled={!activeKey}
									onClick={() =>
										void pasteClipboardSpecial(
											activeRow,
											activeColumn,
											'conditional-formatting',
										)
									}
								>
									Paste conditional formatting only
								</MenuItem>
							)}
							<MenuItem
								disabled={!activeKey}
								onClick={() =>
									void pasteClipboardSpecial(
										activeRow,
										activeColumn,
										'transposed',
									)
								}
							>
								Paste transposed cells
							</MenuItem>
							<MenuItem
								disabled={!activeKey}
								onClick={() =>
									void pasteClipboardValues(
										activeRow,
										activeColumn,
										'transposed',
									)
								}
							>
								Paste transposed values
							</MenuItem>
						</MenuContent>
					</Menu>
				)}
				{props.onCellsChange && (
					<Menu modal={false}>
						<ControlTooltip
							trigger={
								<MenuTrigger
									{...sheetTrigger}
									aria-label="Edit cells"
									ref={editCellsButton}
									disabled={!activeKey}
								>
									{renderIcon('edit', { size: '16px' })}
								</MenuTrigger>
							}
						>
							Edit cells
						</ControlTooltip>
						<MenuContent
							scopeHotkeys
							align="start"
							sideOffset={4}
							aria-label="Edit cells"
						>
							<MenuItem
								aria-keyshortcuts="Control+Shift+8 Meta+Shift+8"
								onClick={selectDataRegion}
							>
								Select current data region
							</MenuItem>
							<MenuSeparator />
							<MenuSeparator />
							{(
								[
									['input', 'Clear contents'],
									['note', 'Clear notes'],
									['link', 'Clear links'],
								] as const
							).map(([field, label]) => (
								<MenuItem
									key={field}
									disabled={
										!selectedKeys.some((key) => sheet.cells[key]?.[field])
									}
									onClick={() => clearCells(field)}
								>
									{label}
								</MenuItem>
							))}
							<MenuSeparator />
							<MenuItem
								aria-keyshortcuts="Control+Alt+Enter Meta+Alt+Enter"
								disabled={!autofillSelectionTarget()}
								onClick={() => {
									const target = autofillSelectionTarget()
									if (target)
										void fillFromHandle(
											target.source,
											target.direction,
											target.end,
										)
								}}
							>
								Autofill selection
							</MenuItem>

							{(['down', 'right', 'up', 'left'] as const).map((direction) => (
								<MenuItem
									key={direction}
									disabled={!canFill(direction)}
									onClick={() => void fillSelection(direction)}
								>
									Fill {direction}
								</MenuItem>
							))}
							<MenuSeparator />
							<MenuItem
								disabled={
									!selection ||
									(!multipleSelected &&
										(!activeKey || !sheet.cells[activeKey]?.input))
								}
								onClick={() => {
									if (!selection) return
									const target = multipleSelected
										? selection
										: workbookDataRegion(sheet, activeRow, activeColumn)
									if (target.top === target.bottom) {
										setError('Select at least two rows to remove duplicates.')
										return
									}
									setError('')
									setDuplicatesRange({ ...target, sheetId: sheet.id })
								}}
							>
								Remove duplicates
							</MenuItem>
							<MenuItem
								disabled={!activeColumnId}
								onClick={() => setStatsColumn(activeColumnId)}
							>
								Column stats
							</MenuItem>
							<MenuItem onClick={trimWhitespace}>Trim whitespace</MenuItem>
							<MenuItem
								disabled={!activeColumnId}
								onClick={() => {
									setError('')
									setStatsColumn(activeColumnId)
								}}
							>
								Cleanup suggestions
							</MenuItem>
							{activeKey &&
								!multipleSelected &&
								!sheet.cells[activeKey]?.checkbox && (
									<MenuItem
										onClick={() =>
											openMultilineEditor(activeKey, activeRow, activeColumn)
										}
									>
										Edit multiline text
									</MenuItem>
								)}
							{activeKey && !multipleSelected && (
								<MenuItem
									onClick={() =>
										openCellNote(activeKey, activeRow, activeColumn)
									}
								>
									{sheet.cells[activeKey]?.note ? 'Edit note' : 'Add note'}
								</MenuItem>
							)}
							{activeKey && !multipleSelected && (
								<MenuItem
									onClick={() =>
										openCellLink(activeKey, activeRow, activeColumn)
									}
								>
									{sheet.cells[activeKey]?.link ? 'Edit link' : 'Add link'}
								</MenuItem>
							)}
							<MenuItem
								disabled={!selection || selection.left !== selection.right}
								onClick={() => {
									setCustomSeparator('')
									setSeparatorError('')
									setSplitText(true)
								}}
							>
								Split text to columns
							</MenuItem>
						</MenuContent>
					</Menu>
				)}

				{activeKey && props.onCellsChange && (
					<ControlTooltip
						trigger={
							<Button
								variant="ghost"
								type="button"
								{...css(sheetButtonCss)}
								aria-label="Checkbox"
								aria-pressed={checkboxSelected}
								onClick={toggleCheckboxes}
							>
								{renderIcon('two-checkmarks', { size: '16px' })}
							</Button>
						}
					>
						Checkbox
					</ControlTooltip>
				)}
				{props.onCellsChange && (
					<Menu modal={false}>
						<ControlTooltip
							trigger={
								<MenuTrigger
									aria-label="Sort range"
									ref={sortButton}
									{...sheetTrigger}
									disabled={!selection || selection.top === selection.bottom}
								>
									{renderIcon('menu', { size: '16px' })}
								</MenuTrigger>
							}
						>
							Sort range
						</ControlTooltip>
						<MenuContent
							scopeHotkeys
							align="start"
							sideOffset={4}
							aria-label="Sort range"
						>
							<MenuGroup
								label={
									<>
										Sort by column{' '}
										{columnLabel(selection?.left ?? activeColumn)}
									</>
								}
							>
								<MenuItem
									onClick={() => {
										const column = selection && sheet.columns[selection.left]
										if (column)
											void sortSelection({
												rules: [{ column, direction: 'ascending' }],
											})
									}}
								>
									Ascending
								</MenuItem>
								<MenuItem
									onClick={() => {
										const column = selection && sheet.columns[selection.left]
										if (column)
											void sortSelection({
												rules: [{ column, direction: 'descending' }],
											})
									}}
								>
									Descending
								</MenuItem>
							</MenuGroup>
							<MenuSeparator />
							<MenuItem onClick={() => setAdvancedSort(true)}>
								Advanced sort
							</MenuItem>
							<MenuItem onClick={() => void randomizeSelection()}>
								Randomize rows
							</MenuItem>
						</MenuContent>
					</Menu>
				)}
				{activeKey && (
					<ControlTooltip
						trigger={
							<Button
								variant="ghost"
								ref={filterButton}
								type="button"
								{...css(sheetButtonCss)}
								aria-label="Filter rows"
								aria-expanded={Boolean(filter)}
								onClick={() => openFilter()}
							>
								{renderIcon('eye', { size: '16px' })}
							</Button>
						}
					>
						Filter rows
					</ControlTooltip>
				)}
				{sheetsWithFilterViews.length || props.onFilterViewChange ? (
					<Menu modal={false}>
						<ControlTooltip
							trigger={
								<MenuTrigger aria-label="Filter views" {...sheetTrigger}>
									{renderIcon(
										filterLinkCopied &&
											filterLinkCopied === currentFilterView?.id
											? 'check'
											: 'filter',
										{ size: '16px' },
									)}
								</MenuTrigger>
							}
						>
							Filter views
						</ControlTooltip>
						<MenuContent
							scopeHotkeys
							align="start"
							sideOffset={4}
							aria-label="Filter views"
						>
							{sheetsWithFilterViews.map((source) => (
								<MenuGroup
									key={source.id}
									aria-label={source.name}
									label={
										sheetsWithFilterViews.length > 1 || source.id !== sheet.id
											? source.name
											: undefined
									}
								>
									{source.filterViews?.map((view) => (
										<MenuItem
											key={view.id}
											onClick={() => openSavedFilter(view, source)}
										>
											{view.name}
											{source.id === sheet.id &&
												view.id === currentFilterView?.id &&
												renderIcon('check', { size: '14px' })}
										</MenuItem>
									))}
								</MenuGroup>
							))}
							{currentFilterView && (
								<MenuItem onClick={closeFilter}>Close filter view</MenuItem>
							)}
							{currentFilterView && props.workbookHref && (
								<MenuItem
									onClick={() => void copyFilterViewLink(currentFilterView)}
								>
									Copy filter view link
								</MenuItem>
							)}
							{props.onFilterViewChange && (
								<>
									{sheetsWithFilterViews.length ? <MenuSeparator /> : null}
									{currentFilterView && (
										<MenuItem
											onClick={() => openFilterViewDraft(currentFilterView)}
										>
											Update filter view
										</MenuItem>
									)}
									<MenuItem onClick={() => openFilterViewDraft()}>
										{filter ? 'Save as filter view' : 'New filter view'}
									</MenuItem>
									{currentFilterView && (
										<MenuItem onClick={removeFilterView}>
											Remove current filter view
										</MenuItem>
									)}
								</>
							)}
						</MenuContent>
					</Menu>
				) : null}
				{props.onChartChange || props.onCellsChange || sheet.charts?.length ? (
					<Menu modal={false}>
						<ControlTooltip
							trigger={
								<MenuTrigger aria-label="Charts" {...sheetTrigger}>
									{renderIcon('chart', { size: '16px' })}
								</MenuTrigger>
							}
						>
							Charts
						</ControlTooltip>
						<MenuContent
							scopeHotkeys
							align="start"
							sideOffset={4}
							aria-label="Charts"
						>
							{props.onCellsChange && (
								<MenuItem disabled={!selection} onClick={openSparklineDialog}>
									Add sparkline
								</MenuItem>
							)}
							{props.onChartChange && (
								<>
									<MenuItem
										disabled={!activeKey}
										onClick={() => addChart('scorecard')}
									>
										Add scorecard
									</MenuItem>
									<MenuItem
										disabled={!multipleSelected}
										onClick={() => addChart('column')}
									>
										Add column chart
									</MenuItem>
									{(
										[
											['grouped-column', 'Add grouped column chart'],
											['bar', 'Add bar chart'],
											['stacked-bar', 'Add stacked bar chart'],
											['percent-bar', 'Add 100% stacked bar chart'],
											['percent-column', 'Add 100% stacked column chart'],
											['stacked-area', 'Add stacked area chart'],
											['percent-area', 'Add 100% stacked area chart'],
											['combo', 'Add combo chart'],
											['bubble', 'Add bubble chart'],
											['waterfall', 'Add waterfall chart'],
											['annotated-timeline', 'Add annotated timeline'],
											['stock', 'Add stock chart'],
											['box-whisker', 'Add box and whisker chart'],
											['gauge', 'Add gauge chart'],
											['radar', 'Add radar chart'],
											['treemap', 'Add treemap'],
											['org', 'Add organization chart'],
											['table', 'Add table chart'],
										] as const
									).map(([kind, label]) => (
										<MenuItem key={kind} onClick={() => addChart(kind)}>
											{label}
										</MenuItem>
									))}
									<MenuItem
										disabled={!multipleSelected}
										onClick={() => addChart('area')}
									>
										Add area chart
									</MenuItem>
									<MenuItem
										disabled={!multipleSelected}
										onClick={() => addChart('line')}
									>
										Add line chart
									</MenuItem>
									<MenuItem
										disabled={!multipleSelected}
										onClick={() => addChart('doughnut')}
									>
										Add doughnut chart
									</MenuItem>
									<MenuItem
										disabled={!multipleSelected}
										onClick={() => addChart('pie')}
									>
										Add pie chart
									</MenuItem>
									<MenuItem
										disabled={!multipleSelected}
										onClick={() => addChart('scatter')}
									>
										Add scatter chart
									</MenuItem>
									<MenuItem
										disabled={!multipleSelected}
										onClick={() => addChart('histogram')}
									>
										Add histogram
									</MenuItem>
								</>
							)}
							{sheet.charts?.map((chart) => (
								<MenuItem
									key={chart.id}
									onClick={() => setActiveChartId(chart.id)}
								>
									{workbookChartTitle(sheet, chart)}
								</MenuItem>
							))}
						</MenuContent>
					</Menu>
				) : null}
				{activeKey && props.onConditionalFormat && (
					<Menu modal={false}>
						<ControlTooltip
							trigger={
								<MenuTrigger
									aria-label="Conditional formatting"
									{...sheetTrigger}
								>
									{renderIcon('target', { size: '16px' })}
								</MenuTrigger>
							}
						>
							Conditional formatting
						</ControlTooltip>
						<MenuContent
							scopeHotkeys
							align="start"
							sideOffset={4}
							aria-label="Conditional formatting"
						>
							<MenuItem onClick={() => createCondition()}>Add rule</MenuItem>
							<MenuItem
								disabled={!multipleSelected}
								onClick={() => createCondition('duplicates')}
							>
								Highlight duplicates
							</MenuItem>
							<MenuItem onClick={() => createCondition('bandedRows')}>
								Alternating colors
							</MenuItem>
							{orderedRules.map((rule) => (
								<MenuItem key={rule.id} onClick={() => setCondition(rule)}>
									{conditionAddress(rule)} ·{' '}
									{workbookConditionalKinds[rule.kind].label}
									{rule.value ? ' ' + rule.value : ''}
									{rule.upper ? ' and ' + rule.upper : ''}
								</MenuItem>
							))}
						</MenuContent>
					</Menu>
				)}
				{activeKey && props.onDropdownChange && (
					<Menu modal={false}>
						<ControlTooltip
							trigger={
								<MenuTrigger aria-label="Data validation" {...sheetTrigger}>
									{renderIcon('chevron-down', { size: '16px' })}
								</MenuTrigger>
							}
						>
							Data validation
						</ControlTooltip>
						<MenuContent
							scopeHotkeys
							align="start"
							sideOffset={4}
							aria-label="Data validation"
						>
							<MenuItem onClick={() => createDropdown()}>Add dropdown</MenuItem>
							<MenuItem onClick={() => createDropdown('status')}>
								Status dropdown
							</MenuItem>
							<MenuItem onClick={() => createDropdown('priority')}>
								Priority dropdown
							</MenuItem>
							<MenuItem onClick={() => createDropdown('number')}>
								Add number validation
							</MenuItem>
							<MenuItem onClick={() => createDropdown('date')}>
								Add date validation
							</MenuItem>
							<MenuItem onClick={() => createDropdown('text')}>
								Add text validation
							</MenuItem>
							{sheet.dropdowns?.map((rule) => (
								<MenuItem key={rule.id} onClick={() => setDropdownDraft(rule)}>
									{conditionAddress(rule)}
									{rule.source
										? ' · ' +
											(workbookRangeLabel(rule.source) ??
												'Missing source range')
										: rule.validation
											? ' · ' + workbookValidationLabel(rule.validation)
											: rule.options[0] && ' · ' + rule.options[0]}
								</MenuItem>
							))}
						</MenuContent>
					</Menu>
				)}
				{props.onPivotChange || sheet.pivots?.length ? (
					<Menu modal={false}>
						<ControlTooltip
							trigger={
								<MenuTrigger aria-label="Pivot tables" {...sheetTrigger}>
									{renderIcon('apps', { size: '16px' })}
								</MenuTrigger>
							}
						>
							Pivot tables
						</ControlTooltip>
						<MenuContent
							scopeHotkeys
							align="start"
							sideOffset={4}
							aria-label="Pivot tables"
						>
							{props.onPivotChange && (
								<MenuItem
									disabled={
										!selection ||
										selection.bottom <= selection.top ||
										selection.right <= selection.left
									}
									onClick={createPivot}
								>
									Add pivot
								</MenuItem>
							)}
							{sheet.pivots?.map((pivot) => (
								<MenuItem key={pivot.id} onClick={() => setPivotDraft(pivot)}>
									Pivot · {conditionAddress(pivot)}
								</MenuItem>
							))}
						</MenuContent>
					</Menu>
				) : null}
				{props.onCellsChange && activeKey && (
					<Menu modal={false}>
						<ControlTooltip
							trigger={
								<MenuTrigger aria-label="Insert function" {...sheetTrigger}>
									<span aria-hidden="true">Σ</span>
								</MenuTrigger>
							}
						>
							Insert function
						</ControlTooltip>
						<MenuContent
							scopeHotkeys
							align="start"
							sideOffset={4}
							aria-label="Insert function"
						>
							{(
								Object.keys(rangeFunctions) as Array<
									keyof typeof rangeFunctions
								>
							).map((name) => (
								<MenuItem key={name} onClick={() => insertRangeFunction(name)}>
									{rangeFunctions[name]}
								</MenuItem>
							))}
						</MenuContent>
					</Menu>
				)}
				{props.onImportData && (
					<input
						ref={importRangeInput}
						type="file"
						aria-label="Import data file"
						accept=".csv,.tsv,.tab,.txt"
						hidden
						onChange={(event) => {
							const file = event.currentTarget.files?.[0]
							event.currentTarget.value = ''
							if (file) void prepareDataImport(file)
						}}
					/>
				)}
				{props.onAppendLine && (
					<Menu modal={false}>
						<ControlTooltip
							trigger={
								<MenuTrigger
									ref={insertCellsButton}
									aria-label="Insert cells"
									{...sheetTrigger}
								>
									{renderIcon('plus', { size: '16px' })}
								</MenuTrigger>
							}
						>
							Insert cells
						</ControlTooltip>
						<MenuContent
							scopeHotkeys
							align="start"
							sideOffset={4}
							aria-label="Insert cells"
						>
							{props.onImportData && (
								<MenuItem
									disabled={!activeKey}
									onClick={() => importRangeInput.current?.click()}
								>
									Import data here…
								</MenuItem>
							)}
							{props.onCellsChange &&
								timestampActions.map(({ format, label }) => (
									<MenuItem
										key={format}
										disabled={!activeKey}
										onClick={() => insertTimestamp(format)}
									>
										{label}
									</MenuItem>
								))}
							<MenuItem onClick={() => appendLine('rows')}>
								Add row at bottom
							</MenuItem>
							<MenuItem onClick={() => appendLine('columns')}>
								Add column at right
							</MenuItem>
							{(['rows', 'columns'] as const).map((axis) => (
								<MenuItem
									key={axis}
									onClick={() => {
										setError('')
										setAppendDraft({ axis, count: '' })
									}}
								>
									{axis === 'rows'
										? 'Add multiple rows…'
										: 'Add multiple columns…'}
								</MenuItem>
							))}
						</MenuContent>
					</Menu>
				)}
				{props.onMergesChange && (
					<Menu modal={false}>
						<ControlTooltip
							trigger={
								<MenuTrigger
									aria-label="Merge cells"
									{...sheetTrigger}
									disabled={!multipleSelected && !overlappingMerges.length}
								>
									{renderIcon('cell-merge', { size: '16px' })}
								</MenuTrigger>
							}
						>
							Merge cells
						</ControlTooltip>
						<MenuContent
							scopeHotkeys
							align="start"
							sideOffset={4}
							aria-label="Merge cells"
						>
							<MenuItem
								disabled={
									!multipleSelected || Boolean(overlappingMerges.length)
								}
								onClick={() => updateMerges('all')}
							>
								Merge all
							</MenuItem>
							<MenuItem
								disabled={
									mergeScope.left === mergeScope.right ||
									Boolean(overlappingMerges.length)
								}
								onClick={() => updateMerges('horizontal')}
							>
								Merge horizontally
							</MenuItem>
							<MenuItem
								disabled={
									mergeScope.top === mergeScope.bottom ||
									Boolean(overlappingMerges.length)
								}
								onClick={() => updateMerges('vertical')}
							>
								Merge vertically
							</MenuItem>
							<MenuItem
								disabled={!overlappingMerges.length}
								onClick={() => updateMerges('remove')}
							>
								Unmerge cells
							</MenuItem>
						</MenuContent>
					</Menu>
				)}
				{props.onLineVisibility && (
					<Menu modal={false}>
						<ControlTooltip
							trigger={
								<MenuTrigger
									aria-label="Row and column visibility"
									{...sheetTrigger}
								>
									{renderIcon('eye-off', { size: '16px' })}
								</MenuTrigger>
							}
						>
							Row and column visibility
						</ControlTooltip>
						<MenuContent
							scopeHotkeys
							align="start"
							sideOffset={4}
							aria-label="Row and column visibility"
						>
							<MenuItem onClick={() => changeLineVisibility('row', true)}>
								Hide selected rows
							</MenuItem>
							<MenuItem onClick={() => changeLineVisibility('column', true)}>
								Hide selected columns
							</MenuItem>
							<MenuSeparator />
							<MenuItem
								disabled={!sheet.hiddenRows?.length}
								onClick={() => changeLineVisibility('row', false)}
							>
								Show all hidden rows
							</MenuItem>
							<MenuItem
								disabled={!sheet.hiddenColumns?.length}
								onClick={() => changeLineVisibility('column', false)}
							>
								Show all hidden columns
							</MenuItem>
							{props.onLineGroup && (
								<>
									<MenuSeparator />
									<MenuItem
										disabled={!selection || selection.top === selection.bottom}
										onClick={() => createLineGroup('row')}
									>
										Group selected rows
									</MenuItem>
									<MenuItem
										disabled={!selection || selection.left === selection.right}
										onClick={() => createLineGroup('column')}
									>
										Group selected columns
									</MenuItem>
									<MenuItem
										disabled={!rowGroups.length && !columnGroups.length}
										onClick={() => {
											setError('')
											setLineGroupsOpen(true)
										}}
									>
										Manage groups
									</MenuItem>
								</>
							)}
						</MenuContent>
					</Menu>
				)}
				{props.onFreeze && (
					<Menu modal={false}>
						<ControlTooltip
							trigger={
								<MenuTrigger
									aria-label="Freeze rows and columns"
									{...sheetTrigger}
								>
									{renderIcon('lock', { size: '16px' })}
								</MenuTrigger>
							}
						>
							Freeze rows and columns
						</ControlTooltip>
						<MenuContent
							scopeHotkeys
							align="start"
							sideOffset={4}
							aria-label="Freeze rows and columns"
						>
							{(['row', 'column'] as const).flatMap((axis) => {
								const isRow = axis === 'row'
								const count = isRow ? frozenRows : frozenColumns
								const size = isRow ? sheet.rows.length : sheet.columns.length
								const selected = (isRow ? activeRow : activeColumn) + 1
								const options = [
									{ value: 0, label: 'No ' + axis + 's' },
									{ value: 1, label: '1 ' + axis },
									{ value: 2, label: '2 ' + axis + 's' },
								]
								if (selected > 2)
									options.push({
										value: selected,
										label:
											'Through ' +
											axis +
											' ' +
											(isRow ? selected : columnLabel(selected - 1)),
									})
								return options
									.filter(({ value }) => value < size)
									.map(({ value, label }) => (
										<MenuCheckboxItem
											key={axis + value}
											checked={value === count}
											onClick={() => props.onFreeze?.(sheet.id, axis, value)}
										>
											{label}
										</MenuCheckboxItem>
									))
							})}
						</MenuContent>
					</Menu>
				)}
				{commandMenu && (
					<ControlTooltip
						trigger={
							<Button
								variant="ghost"
								type="button"
								data-workbook-compact-control
								{...css(sheetButtonCss)}
								aria-label="Find workbook tools"
								aria-keyshortcuts="Alt+/"
								onClick={openWorkbookTools}
							>
								{renderIcon('menu', { size: '16px' })}
							</Button>
						}
					>
						Find workbook tools
					</ControlTooltip>
				)}
				<ControlTooltip
					trigger={
						<Button
							variant="ghost"
							type="button"
							ref={compactControlsButton}
							data-workbook-compact-control
							{...css(sheetButtonCss)}
							aria-label="Compact controls"
							aria-pressed={compactControls}
							aria-keyshortcuts="Control+Shift+F Meta+Shift+F"
							onClick={toggleCompactControls}
						>
							{renderIcon(compactControls ? 'chevron-down' : 'chevron-up', {
								size: '16px',
							})}
						</Button>
					}
				>
					{compactControls ? 'Show full toolbar' : 'Hide toolbar commands'}
				</ControlTooltip>
				{activeKey && (
					<div
						data-workbook-compact-control
						{...css({
							'--display': 'flex',
							'--align-items': 'center',
							'--gap': spacing.sm,
							'--flex': 1,
							'--min-width': '0',
							'--padding-inline-start': spacing.sm,
							'--border-inline-start': `1px solid ${colors.borderSubtle}`,
						})}
					>
						<Input
							ref={addressInput}
							aria-label="Cell address"
							aria-description="Enter a cell or range to navigate, or a new name to label the selection."
							{...css({
								'--width': '12ch',
								'--height': '32px',
								'--padding': `0 calc(${spacing.xs} * 6 / 4)`,
								'--font-size': '0.75rem',
								'--background': 'transparent',
								'--border-color': 'transparent',
							})}
							value={addressDraft ?? address}
							spellCheck={false}
							onFocus={(event) => event.currentTarget.select()}
							onBlur={() => setAddressDraft(undefined)}
							onChange={(event) => setAddressDraft(event.currentTarget.value)}
							onKeyDown={(event) => {
								if (event.nativeEvent.isComposing) return
								if (event.key === 'Enter') {
									event.preventDefault()
									goToAddress(event.currentTarget.value)
								} else if (event.key === 'Escape') {
									event.preventDefault()
									event.stopPropagation()
									setAddressDraft(undefined)
									setError('')
								}
							}}
						/>
						{workbook.namedRanges?.length ? (
							<Menu modal={false}>
								<ControlTooltip
									trigger={
										<MenuTrigger {...sheetTrigger} aria-label="Named ranges">
											{renderIcon('chevron-down', { size: '14px' })}
										</MenuTrigger>
									}
								>
									Named ranges
								</ControlTooltip>
								<MenuContent
									scopeHotkeys
									align="start"
									sideOffset={4}
									aria-label="Named ranges"
								>
									{workbook.namedRanges.map((range) => (
										<MenuItem
											key={range.name}
											onClick={() => goToNamedRange(range)}
										>
											{range.name}
										</MenuItem>
									))}
									{props.onChangeNamedRange && (
										<MenuItem onClick={() => setNamedRangesOpen(true)}>
											Manage named ranges
										</MenuItem>
									)}
								</MenuContent>
							</Menu>
						) : null}
						<ControlTooltip
							trigger={
								<Button
									variant="ghost"
									type="button"
									{...css(sheetButtonCss, {
										'--background': showFormulas
											? colors.primarySoftest
											: undefined,
									})}
									aria-label="Show formulas"
									aria-pressed={showFormulas}
									onClick={() => setShowFormulas((current) => !current)}
								>
									ƒx
								</Button>
							}
						>
							Show formulas
						</ControlTooltip>
						<Autocomplete.Root
							items={functionMatches}
							filter={null}
							open={suggestFunctions && functionMatches.length > 0}
							onOpenChange={(open) => {
								if (!open) setSuggestFunctions(false)
							}}
							onItemHighlighted={(name) => {
								highlightedFunction.current = name
							}}
							value={formulaDraft?.input ?? sheet.cells[activeKey]?.input ?? ''}
							itemToStringValue={(name) =>
								formulaPrefix +
								name +
								(existingOpenParen ? '' : '(') +
								formulaSuffix
							}
							onValueChange={(input, details) => {
								if (
									details.reason !== 'input-change' &&
									details.reason !== 'item-press'
								)
									return
								const typing = details.reason === 'input-change'
								setSuggestFunctions(typing)
								if (typing) {
									setFormulaHintCaret(undefined)
									const edit = formulaEdit.current
									formulaEdit.current = undefined
									setFormulaSuggestionCaret(
										edit
											? Math.max(0, input.length - edit.length + edit.end)
											: undefined,
									)
								} else {
									const name = input
										.slice(formulaPrefix.length)
										.match(/^[a-z_.0-9]+/i)?.[0]
									formulaCaret.current =
										formulaPrefix.length +
										(name?.length ?? 0) +
										(existingOpenParen?.length ?? 1)
									setFormulaHintCaret(formulaCaret.current)
								}
								setFormulaDraft({
									sheetId: formulaDraft?.sheetId ?? sheet.id,
									key: formulaDraft?.key ?? activeKey,
									input,
								})
							}}
						>
							<Autocomplete.Input
								ref={formulaInput}
								aria-label="Cell value or formula"
								aria-describedby={
									formulaDraft && showFormulaArguments
										? formulaArgumentsId
										: undefined
								}
								readOnly={!props.onCellsChange}
								{...css(fieldControlCss, {
									'--height': '32px',
									'--background': 'transparent',
									'--border-color': 'transparent',
									'--padding-block': 0,
								})}
								onBlur={(event) => {
									const intoTab =
										event.relatedTarget instanceof HTMLElement &&
										event.relatedTarget.getAttribute('role') === 'tab'
									if (
										formulaDraft?.input.startsWith('=') &&
										(formulaTabSwitch.current || intoTab)
									)
										return
									finishFormula(true)
								}}
								onClick={(event) =>
									setFormulaHintCaret(
										event.currentTarget.selectionStart ?? undefined,
									)
								}
								onKeyUp={(event) => {
									formulaEdit.current = undefined
									if (event.key === 'F1' || event.key === 'Shift') return
									setFormulaHintCaret(
										event.currentTarget.selectionStart ?? undefined,
									)
								}}
								onKeyDown={(event) => {
									if (event.nativeEvent.isComposing || toggleFormulaHelp(event))
										return
									const editor = event.currentTarget
									formulaEdit.current = {
										length: editor.value.length,
										end: editor.selectionEnd ?? editor.value.length,
									}
									if (event.key === 'F4' && lockFormulaReference(activeKey)) {
										event.preventDefault()
										return
									}
									const arrayInput = arrayFormulaShortcut(
										event,
										formulaDraft?.input,
									)
									if (arrayInput) {
										event.preventDefault()
										finishFormula(true, arrayInput)
										return
									}
									if (event.key === 'Enter') {
										if (
											suggestFunctions &&
											functionMatches.length &&
											highlightedFunction.current &&
											!event.ctrlKey &&
											!event.metaKey
										)
											return
										event.preventDefault()
										if (
											(event.ctrlKey || event.metaKey) &&
											!event.altKey &&
											formulaDraft?.sheetId === sheet.id &&
											multipleSelected
										) {
											setFormulaDraft(undefined)
											void enterAcrossSelection(formulaDraft.input, [
												activeRow,
												activeColumn,
											])
											return
										}
										finishFormula(true)
									} else if (event.key === 'Escape' && formulaDraft) {
										event.preventDefault()
										event.stopPropagation()
										if (suggestFunctions && functionMatches.length) {
											setSuggestFunctions(false)
											return
										}
										finishFormula(false)
									}
								}}
							/>
							<Autocomplete.Portal>
								<Autocomplete.Positioner
									sideOffset={4}
									align="start"
									{...css(overlayPositionerCss)}
								>
									<Autocomplete.Popup {...css(overlayPopupCss)}>
										<Autocomplete.List aria-label="Formula functions">
											{(name: string) => {
												const args = formulaArguments[name]
												return (
													<Autocomplete.Item
														key={name}
														value={name}
														aria-label={name}
														aria-description={
															args !== undefined
																? name + '(' + args + ')'
																: undefined
														}
														{...css(overlayItemCss, {
															'--flex-wrap': 'wrap',
															'--column-gap': spacing.xs,
														})}
													>
														<span>{name}</span>
														{args && (
															<span
																aria-hidden="true"
																{...css({
																	'--color': colors.textMuted,
																	'--font-size': '0.75rem',
																})}
															>
																({args})
															</span>
														)}
													</Autocomplete.Item>
												)
											}}
										</Autocomplete.List>
									</Autocomplete.Popup>
								</Autocomplete.Positioner>
							</Autocomplete.Portal>
						</Autocomplete.Root>
					</div>
				)}
			</div>
			{showFormulaArguments && (
				<div
					id={formulaArgumentsId}
					role="note"
					aria-label="Formula arguments"
					{...css({
						'--flex-shrink': 0,
						'--padding': `${spacing.xs} ${spacing.sm}`,
						'--color': colors.textMuted,
						'--background': colors.surface,
						'--font-size': '0.75rem',
						'--overflow-wrap': 'anywhere',
					})}
				>
					{activeFormula.name}(
					{activeArguments?.split(', ').map((argument, index) => (
						<span key={index}>
							{index > 0 ? ', ' : ''}
							{argument && index === activeFormula.argument ? (
								<strong
									aria-current="true"
									{...css({ '--color': colors.text })}
								>
									{argument}
								</strong>
							) : (
								argument
							)}
						</span>
					))}
					)
				</div>
			)}
			{filter && (
				<div
					role="search"
					aria-label="Filter rows"
					{...css({
						'--display': 'flex',
						'--align-items': 'center',
						'--gap': spacing.sm,
						'--min-width': '0',
						'--padding': `${spacing.xs} ${spacing.sm}`,
						'--background': colors.surface,
						'--flex-shrink': 0,
						'--border-bottom': `1px solid ${colors.borderSubtle}`,
					})}
				>
					{filter.left !== filter.right && (
						<Menu modal={false}>
							<MenuTrigger
								aria-label="Filter column"
								{...getButtonCss({ variant: 'ghost', size: 'sm' })}
							>
								{'Column ' + columnLabel(filter.column)}
								{renderIcon('chevron-down', { size: '14px' })}
							</MenuTrigger>
							<MenuContent
								scopeHotkeys
								align="start"
								sideOffset={4}
								aria-label="Filter column"
							>
								<MenuRadioGroup
									value={String(filter.column)}
									onValueChange={(value) =>
										setFilters((current) => ({
											...current,
											[sheet.id]: { ...filter, column: Number(value) },
										}))
									}
								>
									{sheet.columns
										.slice(filter.left, filter.right + 1)
										.map((id, index) => {
											const column = filter.left + index
											return (
												<MenuRadioItem
													key={id}
													closeOnClick
													value={String(column)}
													{...css(overlayItemCss)}
												>
													{'Column ' + columnLabel(column)}
													{sheetFilters.get(sheet.id)?.columns.has(column) && (
														<span
															aria-hidden="true"
															{...css({ '--color': colors.textMuted })}
														>
															{filter.conditions[column]?.excludedValues?.length
																? 'Filtered'
																: filterModes[filter.conditions[column]!.mode]}
														</span>
													)}
													<MenuRadioItemIndicator>
														{renderIcon('check', { size: '14px' })}
													</MenuRadioItemIndicator>
												</MenuRadioItem>
											)
										})}
								</MenuRadioGroup>
							</MenuContent>
						</Menu>
					)}
					<Menu modal={false}>
						<MenuTrigger
							ref={filterConditionButton}
							aria-label="Filter condition"
							{...getButtonCss({ variant: 'ghost', size: 'sm' })}
						>
							{filter.left === filter.right &&
								'Column ' + columnLabel(filter.column) + ' · '}
							{filterModes[conditionForColumn.mode]}
							{renderIcon('chevron-down', { size: '14px' })}
						</MenuTrigger>
						<MenuContent
							scopeHotkeys
							align="start"
							sideOffset={4}
							aria-label="Filter condition"
						>
							<MenuRadioGroup
								value={conditionForColumn.mode}
								onValueChange={(mode) => {
									if (!Object.hasOwn(filterModes, mode)) return
									setFilterCondition({
										...conditionForColumn,
										mode: mode as FilterMode,
										query:
											mode === conditionForColumn.mode
												? conditionForColumn.query
												: mode === 'datePeriod'
													? 'today'
													: mode === 'fillColor' || mode === 'textColor'
														? ''
														: conditionForColumn.query,
									})
								}}
							>
								{(Object.keys(filterModes) as Array<FilterMode>).map((mode) => (
									<MenuRadioItem
										key={mode}
										closeOnClick
										value={mode}
										{...css(overlayItemCss)}
									>
										{filterModes[mode]}
										<MenuRadioItemIndicator>
											{renderIcon('check', { size: '14px' })}
										</MenuRadioItemIndicator>
									</MenuRadioItem>
								))}
							</MenuRadioGroup>
							<MenuSeparator />
							<MenuItem
								disabled={!filter.conditions[filter.column]}
								onClick={() => setFilterCondition(undefined)}
							>
								Clear column filter
							</MenuItem>
						</MenuContent>
					</Menu>
					{conditionForColumn.mode === 'datePeriod' && (
						<Menu modal={false}>
							<MenuTrigger
								aria-label="Date period"
								{...getButtonCss({ variant: 'ghost', size: 'sm' })}
							>
								{workbookDatePeriods[
									conditionForColumn.query as keyof typeof workbookDatePeriods
								]?.label ?? 'Choose period'}
								{renderIcon('chevron-down', { size: '14px' })}
							</MenuTrigger>
							<MenuContent
								scopeHotkeys
								align="start"
								sideOffset={4}
								aria-label="Date period"
							>
								<MenuRadioGroup
									value={conditionForColumn.query}
									onValueChange={(query) =>
										setFilterCondition({ ...conditionForColumn, query })
									}
								>
									{Object.entries(workbookDatePeriods).map(
										([value, { label }]) => (
											<MenuRadioItem
												key={value}
												value={value}
												closeOnClick
												{...css(overlayItemCss)}
											>
												{label}
												<MenuRadioItemIndicator>
													{renderIcon('check', { size: '14px' })}
												</MenuRadioItemIndicator>
											</MenuRadioItem>
										),
									)}
								</MenuRadioGroup>
							</MenuContent>
						</Menu>
					)}
					{colorFilterMode && (
						<Menu modal={false}>
							<MenuTrigger
								aria-label="Filter color"
								{...getButtonCss({ variant: 'ghost', size: 'sm' })}
							>
								{filterColors.get(conditionForColumn.query) ?? 'Choose color'}
								{renderIcon('chevron-down', { size: '14px' })}
							</MenuTrigger>
							<MenuContent
								scopeHotkeys
								align="start"
								sideOffset={4}
								aria-label="Filter color"
							>
								<MenuRadioGroup
									value={conditionForColumn.query}
									onValueChange={(query) =>
										setFilterCondition({ ...conditionForColumn, query })
									}
								>
									<MenuRadioItem value="" closeOnClick {...css(overlayItemCss)}>
										All colors
									</MenuRadioItem>
									{Array.from(filterColors, ([color, label]) => (
										<MenuRadioItem
											key={color}
											value={color}
											closeOnClick
											{...css(overlayItemCss)}
										>
											<span
												aria-hidden="true"
												{...css({
													'--width': '14px',
													'--height': '14px',
													'--border-radius': '3px',
													'--border': `1px solid ${colors.border}`,
													'--background':
														color === 'none' ? 'transparent' : color,
												})}
											/>
											{label}
											<MenuRadioItemIndicator>
												{renderIcon('check', { size: '14px' })}
											</MenuRadioItemIndicator>
										</MenuRadioItem>
									))}
								</MenuRadioGroup>
							</MenuContent>
						</Menu>
					)}
					{filterNeedsText &&
						(rangeFilter
							? (['query', 'upperQuery'] as const)
							: (['query'] as const)
						).map((field) => (
							<Input
								key={field}
								ref={field === 'query' ? bindFilterInput : undefined}
								type={dateFilter ? 'date' : 'search'}
								aria-label={
									rangeFilter
										? field === 'query'
											? dateRangeFilter
												? 'Start date'
												: 'Minimum'
											: dateRangeFilter
												? 'End date'
												: 'Maximum'
										: dateFilter
											? 'Filter date'
											: conditionForColumn.mode === 'customFormula'
												? 'Filter formula'
												: 'Filter text'
								}
								placeholder={
									conditionForColumn.mode === 'customFormula'
										? '=$B' + (filter.top + Number(filter.header) + 1) + '>0'
										: rangeFilter
											? field === 'query'
												? 'Minimum'
												: 'Maximum'
											: numericFilter
												? 'Enter a number'
												: 'Filter text'
								}
								inputMode={numericFilter ? 'decimal' : undefined}
								{...css({
									'--flex': 1,
									'--min-width': '0',
									'--height': '32px',
									'--padding-block': 0,
								})}
								value={conditionForColumn[field] ?? ''}
								onChange={(event) =>
									setFilterCondition({
										...conditionForColumn,
										[field]: event.currentTarget.value,
									})
								}
								onKeyDown={(event) => {
									if (
										event.key === 'Escape' &&
										!event.nativeEvent.isComposing
									) {
										event.preventDefault()
										event.stopPropagation()
										closeFilter()
									}
								}}
							/>
						))}
					{sortColors.length > 0 && (
						<Menu modal={false}>
							<MenuTrigger
								aria-label="Sort by color"
								{...getButtonCss({ variant: 'ghost', size: 'sm' })}
							>
								Sort by color
								{renderIcon('chevron-down', { size: '14px' })}
							</MenuTrigger>
							<MenuContent
								scopeHotkeys
								align="start"
								sideOffset={4}
								aria-label="Sort by color"
							>
								{sortColors.map(({ mode, label, colors: swatches }) => (
									<MenuGroup key={mode} aria-label={label} label={<>{label}</>}>
										{Array.from(swatches, ([color, name]) => (
											<MenuItem
												key={color}
												onClick={() => void sortFilterByColor(mode, color)}
											>
												<span
													aria-hidden="true"
													{...css({
														'--width': '14px',
														'--height': '14px',
														'--border-radius': '3px',
														'--border': `1px solid ${colors.border}`,
														'--background':
															color === 'none' ? 'transparent' : color,
													})}
												/>
												{name}
											</MenuItem>
										))}
									</MenuGroup>
								))}
							</MenuContent>
						</Menu>
					)}
					<Popover.Root>
						<Popover.Trigger
							aria-label="Filter by value"
							{...getButtonCss({ variant: 'ghost', size: 'sm' })}
							disabled={!filterValues.length}
						>
							{excludedValues.size
								? 'Filter by value (' +
									filterValues.filter((value) => !excludedValues.has(value))
										.length +
									')'
								: 'Filter by value'}
							{renderIcon('chevron-down', { size: '14px' })}
						</Popover.Trigger>
						<Popover.Portal>
							<Popover.Positioner
								align="start"
								sideOffset={4}
								{...css(overlayPositionerCss)}
							>
								<Popover.Popup
									aria-label="Filter by value"
									{...css(overlayPopupCss, {
										'--padding': spacing.sm,
										'--width': '260px',
									})}
									render={(elementProps, { open }) => (
										<div {...elementProps}>
											<HotkeysProvider
												scope={filterValueScope}
												exclusive
												enabled={open}
											>
												<WorkbookFilterValues
													key={sheet.id + ':' + filter.column}
													label={'Column ' + columnLabel(filter.column)}
													choices={filterValues}
													isChecked={(value) => !excludedValues.has(value)}
													selectAllLabel="Select all values"
													clearAllLabel="Deselect all values"
													onToggle={(values, checked) => {
														const next = new Set(values ? excludedValues : [])
														for (const value of values ??
															(checked ? [] : filterValues)) {
															if (checked) next.delete(value)
															else next.add(value)
														}
														setFilterCondition({
															...conditionForColumn,
															excludedValues: next.size ? [...next] : undefined,
														})
													}}
												/>
											</HotkeysProvider>
										</div>
									)}
								/>
							</Popover.Positioner>
						</Popover.Portal>
					</Popover.Root>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						aria-pressed={filter.header}
						onClick={() =>
							setFilters((current) => ({
								...current,
								[sheet.id]: { ...filter, header: !filter.header },
							}))
						}
					>
						Header row
					</Button>
					{currentFilterView && (
						<span
							title={currentFilterView.name}
							{...css({
								'--max-width': '144px',
								'--overflow': 'hidden',
								'--text-overflow': 'ellipsis',
								'--white-space': 'nowrap',
								'--font-size': '0.75rem',
							})}
						>
							{currentFilterView.name}
						</span>
					)}
					{filterLinkCopied === currentFilterView?.id && filterLinkCopied && (
						<span role="status" {...css(visuallyHiddenCss)}>
							Filter view link copied
						</span>
					)}
					<output
						aria-label="Visible rows"
						{...css({
							'--font-size': '0.75rem',
							'--color': colors.textMuted,
							'--white-space': 'nowrap',
						})}
					>
						{
							sheet.rows
								.slice(filter.top, filter.bottom + 1)
								.filter((_, index) => !hiddenRows.has(index + filter.top))
								.length
						}{' '}
						of {filter.bottom - filter.top + 1}
					</output>
					<ControlTooltip
						trigger={
							<Button
								variant="ghost"
								type="button"
								aria-label="Close filter"
								{...css(sheetButtonCss)}
								onClick={closeFilter}
							>
								{renderIcon('close', { size: '16px' })}
							</Button>
						}
					>
						Close filter
					</ControlTooltip>
				</div>
			)}
			{findOpen && (
				<div
					ref={findSurface}
					role="search"
					aria-label="Find in sheet"
					{...css({
						'--display': 'flex',
						'--align-items': 'center',
						'--flex-wrap': 'wrap',
						'--gap': spacing.xs,
						'--min-width': '0',
						'--padding': `${spacing.xs} ${spacing.sm}`,
						'--background': colors.surface,
						'--flex-shrink': 0,
						'--border-bottom': `1px solid ${colors.borderSubtle}`,
					})}
				>
					<HotkeysProvider scope={'workbook-find-' + findScope}>
						<WorkbookFindHotkeys target={findSurface} onClose={closeFind} />
					</HotkeysProvider>
					<Input
						ref={findInput}
						type="search"
						aria-label="Find cells"
						aria-invalid={invalidFindPattern}
						placeholder={replaceOpen ? 'Find cell text' : 'Find cells'}
						{...css({
							'--flex': 1,
							'--height': '32px',
							'--padding-block': 0,
						})}
						value={findQuery}
						onChange={(event) => {
							const query = event.currentTarget.value
							setFindQuery(query)
							setFindIndex(0)
							revealMatch(findMatches(query)[0])
						}}
						onKeyDown={(event) => {
							if (event.nativeEvent.isComposing) return
							if (event.key === 'Enter') {
								event.preventDefault()
								stepMatch(event.shiftKey ? -1 : 1)
							}
						}}
					/>
					<span
						role="status"
						{...css({
							'--color': colors.textMuted,
							'--font-size': '0.75rem',
							'--white-space': 'nowrap',
						})}
					>
						{invalidFindRange
							? 'Enter a valid search range'
							: findRegex && findRegexFailed
								? 'Could not load regular expression search'
								: invalidFindPattern
									? 'Invalid regular expression'
									: findRegex && !regexEngine
										? 'Loading regular expression search…'
										: matches.length
											? `${matchIndex + 1} of ${matches.length}`
											: findQuery
												? 'No matches'
												: ''}
					</span>
					{[
						{
							label: 'Match case',
							glyph: 'Aa',
							active: matchCase,
							set: setMatchCase,
						},
						{
							label: 'Match entire cell',
							glyph: '▣',
							active: matchEntireCell,
							set: setMatchEntireCell,
						},
						{
							label: 'Use regular expressions',
							glyph: '.*',
							active: findRegex,
							set: (enabled: boolean) => {
								setFindRegexFailed(false)
								setFindRegex(enabled)
							},
						},
						...(visibleSheets.length > 1 &&
						(!props.onCellsChange || props.onCellBatchesChange)
							? [
									{
										label: 'Search all sheets',
										glyph: '▤',
										active: findAcrossSheets,
										set: (enabled: boolean) => {
											setFindAcrossSheets(enabled)
											setFindRange(undefined)
											setFindRangeDraft(undefined)
										},
									},
								]
							: []),
						{
							label: 'Search within formulas',
							glyph: 'ƒx',
							active: includeFormulas,
							set: setIncludeFormulas,
						},
					].map(({ label, glyph, active, set }) => (
						<ControlTooltip
							key={label}
							trigger={
								<Button
									variant="ghost"
									type="button"
									aria-label={label}
									aria-pressed={active}
									{...css(sheetButtonCss, {
										'--background': active ? colors.primarySoftest : undefined,
									})}
									onClick={() => {
										set(!active)
										setFindIndex(0)
									}}
								>
									{glyph}
								</Button>
							}
						>
							{label}
						</ControlTooltip>
					))}
					<ControlTooltip
						trigger={
							<Button
								variant="ghost"
								type="button"
								aria-label="Search selected range"
								aria-pressed={Boolean(findRange)}
								disabled={!selection && !findRange}
								{...css(sheetButtonCss, {
									'--background': findRange ? colors.primarySoftest : undefined,
								})}
								onClick={() => {
									setFindRangeDraft(undefined)
									if (findRange) setFindRange(undefined)
									else if (selection) {
										setFindAcrossSheets(false)
										setFindRange({
											sheetId: sheet.id,
											firstRow: sheet.rows[selection.top]!,
											lastRow: sheet.rows[selection.bottom]!,
											firstColumn: sheet.columns[selection.left]!,
											lastColumn: sheet.columns[selection.right]!,
										})
									}
									setFindIndex(0)
								}}
							>
								{renderIcon('target', { size: '16px' })}
							</Button>
						}
					>
						Search selected range
					</ControlTooltip>
					{findRange && (
						<Input
							aria-label="Search range"
							aria-invalid={invalidFindRange}
							placeholder="A1:B10"
							{...css({
								'--width': '116px',
								'--height': '32px',
								'--padding-block': 0,
							})}
							value={findRangeDraft ?? workbookRangeLabel(findRange) ?? ''}
							onChange={(event) => {
								const value = event.currentTarget.value
								const bounds = resolveFindRange(value)
								setFindRangeDraft(value)
								if (bounds) setFindRange(bounds)
								setFindIndex(0)
							}}
							onBlur={() => {
								if (!invalidFindRange) setFindRangeDraft(undefined)
							}}
							onKeyDown={(event) => {
								if (
									event.nativeEvent.isComposing ||
									event.key !== 'Enter' ||
									invalidFindRange
								)
									return
								event.preventDefault()
								revealMatch(matches[0])
								findInput.current?.focus()
							}}
						/>
					)}
					{([-1, 1] as const).map((direction) => {
						const label = direction === 1 ? 'Next match' : 'Previous match'
						return (
							<ControlTooltip
								key={direction}
								trigger={
									<Button
										variant="ghost"
										type="button"
										aria-label={label}
										{...css(sheetButtonCss)}
										disabled={!matches.length}
										onClick={() => stepMatch(direction)}
									>
										{renderIcon(
											direction === 1 ? 'chevron-down' : 'chevron-up',
											{ size: '16px' },
										)}
									</Button>
								}
							>
								{label}
							</ControlTooltip>
						)
					})}
					{props.onCellsChange && (
						<ControlTooltip
							trigger={
								<Button
									variant="ghost"
									type="button"
									{...css(sheetButtonCss)}
									aria-label="Find and replace"
									aria-expanded={replaceOpen}
									onClick={() => {
										setReplaceOpen(!replaceOpen)
										setFindIndex(0)
									}}
								>
									{renderIcon('edit', { size: '16px' })}
								</Button>
							}
						>
							Find and replace
						</ControlTooltip>
					)}
					<ControlTooltip
						trigger={
							<Button
								variant="ghost"
								type="button"
								aria-label="Close find"
								{...css(sheetButtonCss)}
								onClick={closeFind}
							>
								{renderIcon('close', { size: '16px' })}
							</Button>
						}
					>
						Close find
					</ControlTooltip>
					{replaceOpen && props.onCellsChange && (
						<div
							{...css({
								'--display': 'flex',
								'--align-items': 'center',
								'--gap': spacing.xs,
								'--width': '100%',
								'--min-width': '0',
							})}
						>
							<Input
								aria-label="Replace with"
								placeholder="Replace with"
								value={replacement}
								{...css({
									'--flex': 1,
									'--height': '32px',
									'--padding-block': 0,
								})}
								onChange={(event) => setReplacement(event.currentTarget.value)}
								onKeyDown={(event) => {
									if (event.nativeEvent.isComposing) return
									if (event.key === 'Enter') {
										event.preventDefault()
										replaceMatches(false)
									}
								}}
							/>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={!match}
								onClick={() => replaceMatches(false)}
							>
								Replace
							</Button>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={!match}
								onClick={() => replaceMatches(true)}
							>
								Replace all
							</Button>
						</div>
					)}
				</div>
			)}
			{error &&
				!appendDraft &&
				!importRangeDraft &&
				resizeDraft?.sheetId !== sheet.id && <p role="alert">{error}</p>}

			{visibleSheets.map((item) => (
				<TabPanel
					key={item.id}
					name={item.id}
					ref={item.id === sheet.id ? sheetScroller : undefined}
					data-workbook-scroll-sheet={item.id}
					onScroll={(event) => {
						const panel = event.currentTarget
						if (!panel.hidden) {
							sheetScrollPositions.current.set(item.id, {
								left: panel.scrollLeft,
								top: panel.scrollTop,
							})
						}
					}}
					{...css({
						'--flex': '1 1 auto',
						'--min-height': '0',
						'--overflow': 'auto',
					})}
				>
					{item.id === sheet.id &&
						withCellMenu(
							<Table
								ref={tableRef}
								aria-label={sheet.name}
								aria-colcount={viewport ? sheet.columns.length + 1 : undefined}
								aria-rowcount={viewport ? sheet.rows.length + 1 : undefined}
								onPointerDownCapture={startGridSelection}
								onPointerMove={(event) => updateGridSelection(event)}
								onPointerUp={(event) => updateGridSelection(event, true)}
								onLostPointerCapture={(event) => {
									if (event.target !== event.currentTarget) return
									paintAnchor.current = undefined
									selectionPointer.current = undefined
									stopDragScroll()
								}}
								onCopy={(event) => copySelection(event)}
								onCut={(event) => copySelection(event, true)}
								{...css(
									{ '--border-collapse': 'separate', '--border-spacing': '0' },
									paintMode ? { '--{&_td,&_td_input}_cursor': 'cell' } : {},
									{
										'--{&_th}_border-inline-end': `1px solid ${colors.border}`,
										'--{&_th}_border-bottom': `1px solid ${colors.border}`,
										'--{&_td}_border-inline-end': cellGridline,
										'--{&_td}_border-bottom': cellGridline,
										'--{&_th}_position': 'sticky',
										'--{&_th}_padding': `${spacing.xs} ${spacing.sm}`,
										'--{&_th}_background': colors.surface,
										'--{&_th}_z-index': 1,
										'--{&_th>button}_padding': 0,
										'--{&_th>button}_display': 'block',
										'--{&_th>button}_width': '100%',
										'--{&_th>button}_height': '100%',
										'--{&_th>button}_border': '0',
										'--{&_th>button}_background': 'transparent',
										'--{&_th>button}_color': 'currentColor',
										'--{&_th>button}_cursor': 'pointer',
										'--{&_th>button:hover,&_th>button[aria-pressed="true"]}_background':
											colors.primarySoftest,
										'--{&_thead_th}_top': '0',
										'--{&_thead_th}_height': '32px',
										'--{&_thead_th}_padding-block': 0,
										'--{&_thead_th}_box-sizing': 'border-box',
										'--{&_thead_th}_z-index': 5,
										'--{&_th[aria-label="Row_numbers"],&_th[scope="row"]}_inset-inline-start':
											'0',
										'--{&_th[aria-label="Row_numbers"],&_th[scope="row"]}_width':
											'44px',
										'--{&_th[aria-label="Row_numbers"],&_th[scope="row"]}_min-width':
											'44px',
										'--{&_th[aria-label="Row_numbers"],&_th[scope="row"]}_box-sizing':
											'border-box',
										'--{&_th[scope="row"]}_z-index': 4,
										'--{&_th[aria-label="Row_numbers"]}_z-index': 6,
									},
								)}
							>
								<thead>
									<tr>
										<th aria-label="Row numbers">
											<Button
												variant="ghost"
												type="button"
												aria-label={
													embeddedRange
														? 'Select embedded range'
														: 'Select entire sheet'
												}
												aria-pressed={Boolean(
													selection &&
													selection.top === selectionLimits.top &&
													selection.left === selectionLimits.left &&
													selection.bottom === selectionLimits.bottom &&
													selection.right === selectionLimits.right,
												)}
												onClick={() => {
													const row = hiddenRows.has(activeRow)
														? nextVisibleRow(embeddedRange?.top ?? 0, 1)
														: activeRow
													const column = hiddenColumns.has(activeColumn)
														? nextVisibleColumn(embeddedRange?.left ?? 0, 1)
														: activeColumn
													if (focusCell(row, column))
														selectWholeSheet(row, column)
												}}
											>
												<span
													aria-hidden="true"
													{...css({
														'--display': 'inline-block',
														'--width': '0',
														'--height': '0',
														'--border-inline-start': '8px solid transparent',
														'--border-bottom': `8px solid ${colors.textMuted}`,
													})}
												/>
											</Button>
										</th>
										{sheet.columns.map((column, index) => (
											<th
												key={column}
												scope="col"
												data-workbook-heading="column"
												data-workbook-line={column}
												hidden={hiddenColumns.has(index)}
												{...css({
													'--min-width':
														columnWidth(column) === undefined
															? viewport
																? '112px'
																: undefined
															: `${columnWidth(column)}px`,
													'--inset-inline-start':
														index < frozenColumns
															? 'var(--frozen-column-' + index + ')'
															: undefined,
												})}
											>
												<Button
													variant="ghost"
													type="button"
													aria-label={'Select column ' + columnLabel(index)}
													aria-pressed={Boolean(
														selection &&
														selection.top === 0 &&
														selection.bottom === sheet.rows.length - 1 &&
														index >= selection.left &&
														index <= selection.right,
													)}
													onClick={(event) =>
														selectHeading('column', index, event.shiftKey)
													}
												>
													{columnLabel(index)}
												</Button>

												{columnFilterControl(index)}
												{groupToggle(columnGroupAnchors?.get(index))}
												{props.onColumnResize && (
													<WorkbookResizeHandle
														axis="column"
														label={columnLabel(index)}
														size={
															columnWidth(column) ?? workbookColumnWidth.default
														}
														onPreview={(width) =>
															setColumnResizePreview(
																width === undefined
																	? undefined
																	: {
																			ids: new Set(
																				resizeTargets('column', index),
																			),
																			width,
																		},
															)
														}
														onResize={(width) =>
															resizeColumn(
																resizeTargets('column', index),
																width,
															)
														}
														onAutoFit={() =>
															fitColumnsToContents(
																resizeTargets('column', index),
															)
														}
													/>
												)}
											</th>
										))}
									</tr>
								</thead>
								<tbody>
									{sheet.rows.map((row, rowIndex) =>
										hiddenRows.has(rowIndex) ? (
											<tr key={row} hidden />
										) : !inWindow(rowIndex) ? (
											<tr
												key={row}
												aria-hidden="true"
												style={{ height: rowHeight(row) ?? 36 }}
											/>
										) : (
											<tr
												key={row}
												aria-rowindex={viewport ? rowIndex + 2 : undefined}
												{...css({
													'--height':
														rowHeight(row) === undefined
															? undefined
															: `${rowHeight(row)}px`,
												})}
											>
												<th
													scope="row"
													data-workbook-heading="row"
													data-workbook-line={row}
													{...css(
														{
															'--top':
																rowIndex < frozenRows
																	? 'var(--frozen-row-top)'
																	: undefined,
														},
														rowGroupAnchors?.has(rowIndex)
															? {
																	'--padding-inline-start': `calc(${spacing.xs} * 14 / 4)`,
																	'--padding-inline-end': `calc(${spacing.xs} * 3 / 4)`,
																}
															: {},
													)}
												>
													<Button
														variant="ghost"
														type="button"
														aria-label={'Select row ' + (rowIndex + 1)}
														aria-pressed={Boolean(
															selection &&
															selection.left === 0 &&
															selection.right === sheet.columns.length - 1 &&
															rowIndex >= selection.top &&
															rowIndex <= selection.bottom,
														)}
														onClick={(event) =>
															selectHeading('row', rowIndex, event.shiftKey)
														}
													>
														{rowIndex + 1}
													</Button>

													{groupToggle(rowGroupAnchors?.get(rowIndex))}
													{props.onRowResize && (
														<WorkbookResizeHandle
															axis="row"
															label={String(rowIndex + 1)}
															size={rowHeight(row) ?? workbookRowHeight.default}
															onPreview={(height) =>
																setRowResizePreview(
																	height === undefined
																		? undefined
																		: {
																				ids: new Set(
																					resizeTargets('row', rowIndex),
																				),
																				height,
																			},
																)
															}
															onResize={(height) =>
																resizeRow(
																	resizeTargets('row', rowIndex),
																	height,
																)
															}
															onAutoFit={() =>
																fitRowsToContents(
																	resizeTargets('row', rowIndex),
																)
															}
														/>
													)}
												</th>
												{sheet.columns.map((column, columnIndex) => {
													if (hiddenColumns.has(columnIndex))
														return <td key={column} hidden aria-hidden="true" />
													const merge = visibleMergeAt(rowIndex, columnIndex)
													if (!merge && !inWindow(rowIndex, columnIndex))
														return <td key={column} aria-hidden="true" />
													if (
														merge &&
														(merge.top !== rowIndex ||
															merge.left !== columnIndex)
													)
														return <td key={column} hidden aria-hidden="true" />
													const key = row + ':' + column
													const cell = sheet.cells[key]
													const cellLink =
														cell?.link ?? computed?.link(sheet.id, key)
													const hasComment = commentedKeys.has(key)
													const validationRule = dropdownAt(
														sheetDropdowns,
														rowIndex,
														columnIndex,
													)
													const validation = validationRule?.validation
													const dropdown = validation
														? undefined
														: validationRule
													const checkbox =
														!dropdown && cell?.checkbox && draft?.key !== key
													const width = columnWidth(column)
													const issue =
														!showFormulas && draft?.key !== key
															? computed?.issue(sheet.id, key)
															: undefined
													const choices = dropdown
														? (dropdownOptions.get(dropdown.id) ?? [])
														: []
													const invalidDropdown = Boolean(
														(dropdown?.allowInvalid || dropdown?.source) &&
														cell?.input &&
														!choices.includes(cell.input) &&
														draft?.key !== key,
													)
													const warning =
														issue ??
														(validation &&
														cell?.input &&
														draft?.key !== key &&
														!matchesWorkbookValidation(
															validation,
															computed?.(sheet.id, key) ?? cell.input,
															cellNumber(key),
														)
															? workbookValidationMessage(validation)
															: invalidDropdown
																? 'Choose one of the listed values or leave the cell blank.'
																: undefined)
													const normalAccessories =
														Number(Boolean(dropdown)) +
														Number(hasComment) +
														Number(Boolean(cellLink))
													const accessoryCount =
														normalAccessories + Number(Boolean(warning))
													const checked = checkbox
														? (workbookCellBoolean({
																input: display(key),
																checkbox: true,
															}) ?? false)
														: false
													const rotation =
														!checkbox && !dropdown && !showFormulas
															? cell?.rotation
															: undefined
													const wrapped = Boolean(
														cell?.wrap && !checkbox && !rotation,
													)
													const editing = draft?.key === key
													const dropdownChip =
														dropdown?.displayStyle === 'chip' &&
														!editing &&
														!invalidDropdown
													const chipColor = dropdownChip
														? dropdown?.optionColors?.find(
																({ option }) => option === cell?.input,
															)?.color
														: undefined
													const sparkline =
														!editing && !showFormulas
															? computed?.sparkline(sheet.id, key)
															: undefined
													const cellDisplay =
														showFormulas && cell && isFormula(cell)
															? cell.input
															: display(key)
													const rotated = rotation && !sparkline && cellDisplay
													const conditional = conditionalStyle(
														rowIndex,
														columnIndex,
														key,
													)
													const cellTextCss: TokenamiProperties = {
														'--text-align': cell?.alignment,
														'--font-family': cell?.fontFamily
															? workbookFontFamilyCss(cell.fontFamily)
															: undefined,
														'--font-size':
															cell?.fontSize === undefined
																? undefined
																: cell.fontSize + 'pt',
														'--font-weight':
															conditional?.bold || cell?.bold ? 700 : undefined,
														'--font-style':
															conditional?.italic || cell?.italic
																? 'italic'
																: undefined,
														'--text-decoration':
															[
																(conditional?.underline || cell?.underline) &&
																	'underline',
																(conditional?.strikethrough ||
																	cell?.strikethrough) &&
																	'line-through',
															]
																.filter(Boolean)
																.join(' ') || undefined,
														'--padding': `${spacing.xs} calc(${spacing.xs} * 6 / 4)`,
														'--padding-inline-start':
															cell?.note && !checkbox ? 3.75 : undefined,
														'--padding-inline-end': accessoryCount
															? `${4 + accessoryCount * 22}px`
															: undefined,
													}
													const baseFill =
														cell?.fillColor ?? bandFill(rowIndex, columnIndex)
													const fill = conditional?.fill ?? baseFill
													const selectedCell =
														multipleSelected &&
														rowIndex >= selection.top &&
														rowIndex <= selection.bottom &&
														columnIndex >= selection.left &&
														columnIndex <= selection.right
													const shadows = (cell?.borders ?? []).map(
														(side) =>
															`inset ${borderOffsets[side]} 0 ${colors.textMuted}`,
													)
													if (
														formulaReferenceIncludes(rowIndex, columnIndex) ||
														(match?.sheetId === sheet.id &&
															match.row === rowIndex &&
															match.column === columnIndex)
													)
														shadows.unshift(`inset 0 0 0 2px ${colors.primary}`)
													let overflowLeft: Array<string> = []
													let overflowRight: Array<string> = []
													const overflowText =
														cell?.overflow &&
														!wrapped &&
														!rotated &&
														!editing &&
														!checkbox &&
														!dropdown &&
														!sparkline &&
														!merge &&
														!showFormulas &&
														cellDisplay &&
														cellNumber(key) === undefined &&
														workbookCellBoolean(cell) === undefined
													if (overflowText) {
														const available = (direction: -1 | 1) => {
															const space: Array<string> = []
															for (
																let next = columnIndex + direction;
																next >= 0 && next < sheet.columns.length;
																next += direction
															) {
																if (
																	next < frozenColumns !==
																	columnIndex < frozenColumns
																)
																	break
																if (hiddenColumns.has(next)) continue
																const id = sheet.columns[next]!
																const nextKey = row + ':' + id
																const neighbor = sheet.cells[nextKey]
																if (
																	neighbor?.input ||
																	neighbor?.checkbox ||
																	neighbor?.note ||
																	neighbor?.link ||
																	commentedKeys.has(nextKey) ||
																	computed?.spillOrigin(sheet.id, nextKey) ||
																	visibleMergeAt(rowIndex, next) ||
																	dropdownAt(sheetDropdowns, rowIndex, next) ||
																	draft?.key === nextKey
																)
																	break
																space.push(
																	'var(--workbook-column-width-' +
																		next +
																		', ' +
																		(columnWidth(id) ??
																			workbookColumnWidth.default) +
																		'px)',
																)
															}
															return space
														}
														if (
															cell.alignment === 'right' ||
															cell.alignment === 'center'
														)
															overflowLeft = available(-1)
														if (cell.alignment !== 'right')
															overflowRight = available(1)
													}
													const overflowing =
														overflowLeft.length > 0 || overflowRight.length > 0
													const leftOverflow = overflowLeft.join(' + ') || '0px'
													const rightOverflow =
														overflowRight.join(' + ') || '0px'
													const freezeRow = rowIndex < frozenRows
													const freezeColumn = columnIndex < frozenColumns
													const canDragRange = Boolean(
														props.onMoveRange &&
														selection?.top === rowIndex &&
														selection.left === columnIndex,
													)
													const canDragFill =
														selection?.bottom === rowIndex &&
														selection.right === columnIndex &&
														!merge
													const inMoveTarget =
														moveTarget &&
														rowIndex >= moveTarget.row &&
														rowIndex < moveTarget.row + moveTarget.height &&
														columnIndex >= moveTarget.column &&
														columnIndex < moveTarget.column + moveTarget.width
													const inCutRange =
														cutBounds &&
														rowIndex >= cutBounds.top &&
														rowIndex <= cutBounds.bottom &&
														columnIndex >= cutBounds.left &&
														columnIndex <= cutBounds.right
													const cutBorder = `2px dashed ${colors.primary}`
													const cutEdges = inCutRange
														? {
																'--border-block-start':
																	rowIndex === cutBounds.top
																		? cutBorder
																		: undefined,
																'--border-block-end':
																	(merge?.bottom ?? rowIndex) ===
																	cutBounds.bottom
																		? cutBorder
																		: undefined,
																'--border-inline-start':
																	columnIndex === cutBounds.left
																		? cutBorder
																		: undefined,
																'--border-inline-end':
																	(merge?.right ?? columnIndex) ===
																	cutBounds.right
																		? cutBorder
																		: undefined,
															}
														: undefined
													const placedChart = placedCharts.get(key)
													return (
														<td
															key={column}
															aria-colindex={
																viewport ? columnIndex + 2 : undefined
															}
															rowSpan={
																merge ? merge.bottom - merge.top + 1 : undefined
															}
															colSpan={
																merge ? merge.right - merge.left + 1 : undefined
															}
															data-workbook-cell={formatAddress(
																rowIndex,
																columnIndex,
															)}
															data-workbook-move-target={
																inMoveTarget ? '' : undefined
															}
															data-workbook-cut={inCutRange ? '' : undefined}
															data-workbook-dropdown-style={
																dropdown?.displayStyle
															}
															data-workbook-sheet={sheet.id}
															data-workbook-row={row}
															data-workbook-column={column}
															{...css(
																dropdownChip
																	? {
																			'--before_content': '""',
																			'--before_position': 'absolute',
																			'--before_inset-inline-start': cell?.note
																				? '12px'
																				: '3px',
																			'--before_inset-inline-end': `${
																				3 +
																				(accessoryCount -
																					Number(
																						Boolean(
																							dropdown && props.onCellsChange,
																						),
																					)) *
																					22
																			}px`,
																			'--before_inset-block-start': '50%',
																			'--before_height': '22px',
																			'--before_transform': 'translateY(-50%)',
																			'--before_border-radius': '999px',
																			'--before_background':
																				chipColor ?? colors.surface,
																			'--before_border': `1px solid ${colors.borderSubtle}`,
																			'--before_pointer-events': 'none',
																		}
																	: {},
																dropdown?.displayStyle === 'plain'
																	? {
																			'--{&:not(:hover):not(:focus-within)_[data-workbook-dropdown-trigger]:not([aria-expanded="true"])}_opacity': 0,
																		}
																	: {},
																cutEdges
																	? {
																			'--after_content': '""',
																			'--after_position': 'absolute',
																			'--after_inset': '0',
																			'--after_pointer-events': 'none',
																			'--after_z-index': 1,
																			'--after_border-block-start':
																				cutEdges['--border-block-start'],
																			'--after_border-block-end':
																				cutEdges['--border-block-end'],
																			'--after_border-inline-start':
																				cutEdges['--border-inline-start'],
																			'--after_border-inline-end':
																				cutEdges['--border-inline-end'],
																		}
																	: {},
																{
																	'--vertical-align':
																		cell?.verticalAlignment === 'center'
																			? 'middle'
																			: cell?.verticalAlignment,
																	'--position':
																		freezeRow || freezeColumn
																			? 'sticky'
																			: 'relative',
																	'--top': freezeRow
																		? 'var(--frozen-row-top)'
																		: undefined,
																	'--inset-inline-start': freezeColumn
																		? 'var(--frozen-column-' + columnIndex + ')'
																		: undefined,
																	'--z-index':
																		freezeRow && freezeColumn
																			? 3
																			: freezeRow || freezeColumn
																				? 2
																				: undefined,
																	'--scroll-margin-block-start': freezeRow
																		? undefined
																		: 'var(--frozen-rows-height)',
																	'--scroll-margin-inline-start': freezeColumn
																		? undefined
																		: 'var(--frozen-columns-width)',
																	'--box-shadow': shadows.length
																		? shadows.join(', ')
																		: undefined,
																	'--color':
																		(chipColor
																			? workbookContrastTextColor(chipColor)
																			: undefined) ??
																		conditional?.textColor ??
																		(!editing && !showFormulas
																			? formattedCellColor(sheet, key)
																			: undefined) ??
																		cell?.textColor ??
																		(fill?.startsWith('#')
																			? workbookContrastTextColor(fill)
																			: undefined),
																	'--background': inMoveTarget
																		? colors.primarySoft
																		: selectedCell
																			? fill
																				? `color-mix(in srgb, ${fill} 90%, ${colors.primary})`
																				: colors.primarySoftest
																			: (fill ??
																				(freezeRow || freezeColumn
																					? colors.background
																					: undefined)),
																},
															)}
														>
															{props.onMoveRange && (
																<span
																	aria-hidden="true"
																	data-workbook-move-handle={
																		canDragRange ? '' : undefined
																	}
																	hidden={!canDragRange}
																	onPointerDown={(event) =>
																		startRangeDrag(event)
																	}
																	onPointerMove={updateRangeDrag}
																	onPointerUp={(event) =>
																		void finishRangeDrag(event)
																	}
																	onLostPointerCapture={cancelRangeDrag}
																	{...css({
																		'--position': 'absolute',
																		'--inset-inline': '0',
																		'--inset-block-start': '0',
																		'--height': '5px',
																		'--z-index': 2,
																		'--cursor': 'grab',
																		'--pointer-events':
																			draft || formulaDraft ? 'none' : 'auto',
																		'--touch-action': 'none',
																	})}
																/>
															)}
															{props.onCellsChange && (
																<span
																	aria-hidden="true"
																	data-workbook-fill-handle={
																		canDragFill ? '' : undefined
																	}
																	hidden={!canDragFill}
																	onPointerDown={(event) =>
																		startRangeDrag(event, true)
																	}
																	onDoubleClick={(event) => {
																		event.preventDefault()
																		event.stopPropagation()
																		if (selection && !draft && !formulaDraft)
																			fillToAdjacentData(selection)
																	}}
																	onPointerMove={updateRangeDrag}
																	onPointerUp={(event) =>
																		void finishRangeDrag(event)
																	}
																	onLostPointerCapture={cancelRangeDrag}
																	{...css({
																		'--position': 'absolute',
																		'--inset-inline-end': '0',
																		'--inset-block-end': '0',
																		'--width': '8px',
																		'--height': '8px',
																		'--background': colors.primary,
																		'--z-index': 2,
																		'--cursor': 'crosshair',
																		'--touch-action': 'none',
																		'--visibility':
																			draft || formulaDraft
																				? 'hidden'
																				: 'visible',
																	})}
																/>
															)}
															{sparkline && (
																<WorkbookSparklineView
																	chart={sparkline}
																	accessories={accessoryCount}
																/>
															)}
															{overflowing && (
																<span
																	aria-hidden="true"
																	data-workbook-overflow=""
																	{...css(
																		{
																			'--position': 'absolute',
																			'--inset-block': '0',
																			'--display': 'grid',
																			'--grid-template-columns':
																				'minmax(0, 1fr)',
																			'--align-items':
																				cell?.verticalAlignment === 'top'
																					? 'start'
																					: cell?.verticalAlignment === 'bottom'
																						? 'end'
																						: 'center',
																			'--pointer-events': 'none',
																			'--overflow': 'hidden',
																			'--z-index': 1,
																		},
																		{
																			'--left':
																				'calc(0px - (' + leftOverflow + '))',
																			'--right':
																				'calc(0px - (' + rightOverflow + '))',
																		},
																	)}
																>
																	<span
																		{...css(
																			cellTextCss,
																			{
																				'--position': 'relative',
																				'--width': 'max-content',
																				'--white-space': 'pre',
																			},
																			{
																				'--left':
																					cell?.alignment === 'right'
																						? 'calc(100% - (' +
																							rightOverflow +
																							'))'
																						: cell?.alignment === 'center'
																							? 'calc(50% + ((' +
																								leftOverflow +
																								') - (' +
																								rightOverflow +
																								')) / 2)'
																							: 'calc(' + leftOverflow + ')',
																				'--transform':
																					cell?.alignment === 'right'
																						? 'translateX(-100%)'
																						: cell?.alignment === 'center'
																							? 'translateX(-50%)'
																							: undefined,
																			},
																		)}
																	>
																		{cellDisplay}
																	</span>
																</span>
															)}
															{rotated && (
																<WorkbookRotatedText
																	text={cellDisplay}
																	rotation={rotation}
																	width={
																		merge
																			? '100%'
																			: width === undefined
																				? workbookColumnWidth.default
																				: width - 1
																	}
																	textCss={cellTextCss}
																	editing={editing}
																/>
															)}
															{wrapped && (
																<div
																	aria-hidden="true"
																	data-workbook-wrapped-content=""
																	{...css(cellTextCss, {
																		'--box-sizing': 'border-box',
																		'--width': merge
																			? '100%'
																			: width === undefined
																				? `${workbookColumnWidth.default}px`
																				: `${width - 1}px`,
																		'--min-height': '28px',
																		'--white-space': 'pre-wrap',
																		'--overflow-wrap': 'anywhere',
																		'--pointer-events': 'none',
																		'--visibility': editing
																			? 'hidden'
																			: undefined,
																	})}
																>
																	{cellDisplay}
																</div>
															)}
															<WorkbookCellInput
																draft={editing ? draft : undefined}
																ref={editing ? editingInput : undefined}
																type={checkbox ? 'checkbox' : 'text'}
																data-workbook-sized-text={
																	!checkbox && !wrapped && cell?.fontSize
																		? ''
																		: undefined
																}
																data-context-menu-input={
																	draft?.key !== key ? '' : undefined
																}
																checked={checkbox ? checked : undefined}
																aria-readonly={
																	checkbox && !props.onCellsChange
																		? true
																		: undefined
																}
																aria-label={
																	columnLabel(columnIndex) + (rowIndex + 1)
																}
																aria-describedby={
																	!formulaDraft &&
																	draft?.key === key &&
																	showFormulaArguments
																		? formulaArgumentsId
																		: undefined
																}
																aria-description={issue}
																{...css(
																	{
																		'--width': checkbox
																			? '16px'
																			: merge
																				? '100%'
																				: width !== undefined
																					? `${width - 1}px`
																					: accessoryCount
																						? '124px'
																						: '112px',
																		'--box-sizing':
																			merge ||
																			accessoryCount ||
																			width !== undefined
																				? 'border-box'
																				: undefined,
																		'--height': checkbox ? '16px' : undefined,
																		'--display': checkbox ? 'block' : undefined,
																		'--margin': checkbox ? 'auto' : undefined,
																		'--accent-color': checkbox
																			? colors.primary
																			: undefined,
																	},
																	cellTextCss,
																	dropdownChip
																		? {
																				'--position': 'relative',
																				'--padding-inline-start': cell?.note
																					? 4.25
																					: 2.25,
																			}
																		: {},
																	wrapped || rotated
																		? {
																				'--position': 'absolute',
																				'--inset': '0',
																				'--width': '100%',
																				'--height': '100%',
																				'--box-sizing': 'border-box',
																			}
																		: {},
																	{
																		'--border': '0',
																		'--background': 'transparent',
																		'--color':
																			(wrapped || overflowing || rotated) &&
																			!editing
																				? 'transparent'
																				: 'currentColor',
																	},
																)}
																value={
																	checkbox
																		? undefined
																		: draft?.key === key
																			? (draft.input ??
																				sheet.cells[key]?.input ??
																				'')
																			: cellDisplay
																}
																onMouseDown={(event) => {
																	if (
																		event.button === 2 &&
																		!editing &&
																		selection &&
																		rowIndex >= selection.top &&
																		rowIndex <= selection.bottom &&
																		columnIndex >= selection.left &&
																		columnIndex <= selection.right
																	) {
																		event.preventDefault()
																		return
																	}
																	if (
																		event.button === 0 &&
																		pickFormulaReference(
																			rowIndex,
																			columnIndex,
																			event.shiftKey,
																		)
																	) {
																		event.preventDefault()
																		return
																	}
																	if (
																		!event.shiftKey ||
																		range?.sheetId !== sheet.id ||
																		event.button !== 0
																	)
																		return
																	event.preventDefault()
																	event.currentTarget.focus()
																	setRange({
																		...range,
																		active: undefined,
																		end: [rowIndex, columnIndex],
																	})
																}}
																onClick={(event) => {
																	if (
																		formulaDraft?.reference &&
																		document.activeElement ===
																			formulaInput.current
																	) {
																		event.preventDefault()
																		return
																	}
																	if (
																		checkbox &&
																		(event.shiftKey || !props.onCellsChange)
																	)
																		event.preventDefault()
																	if (event.shiftKey) return
																	if (draft?.key === key)
																		updateCellFormulaCaret(
																			key,
																			event.currentTarget,
																		)
																	if (checkbox) {
																		writeCells(sheet.id, [
																			{
																				key,
																				input: event.currentTarget.checked
																					? 'TRUE'
																					: 'FALSE',
																			},
																		])
																	}
																	const cell: [number, number] = [
																		rowIndex,
																		columnIndex,
																	]
																	setRange({
																		sheetId: sheet.id,
																		anchor: cell,
																		end: cell,
																	})
																}}
																onFocus={(event) => {
																	const cell: [number, number] = [
																		rowIndex,
																		columnIndex,
																	]
																	setRange((current) => {
																		const active =
																			current?.active ?? current?.end
																		if (
																			current?.sheetId === sheet.id &&
																			active?.[0] === rowIndex &&
																			active[1] === columnIndex
																		)
																			return current
																		return {
																			sheetId: sheet.id,
																			anchor: cell,
																			end: cell,
																		}
																	})
																	if (!checkbox) event.currentTarget.select()
																}}
																onBlur={(event) =>
																	commitCell(key, event.currentTarget.value)
																}
																onDoubleClick={() => {
																	if (
																		!props.onCellsChange ||
																		document.activeElement ===
																			formulaInput.current
																	)
																		return
																	if (
																		!draft &&
																		openCellDate(
																			key,
																			formatAddress(rowIndex, columnIndex),
																		)
																	)
																		return
																	if (cell?.input.includes('\n'))
																		openMultilineEditor(
																			key,
																			rowIndex,
																			columnIndex,
																		)
																	else
																		setDraft((current) =>
																			current?.key === key
																				? current
																				: { key, initialInput: cell?.input },
																		)
																}}
																onKeyDown={(event) => {
																	if (
																		event.nativeEvent.isComposing ||
																		(draft?.key === key &&
																			toggleFormulaHelp(event))
																	)
																		return
																	if (
																		event.key === 'F4' &&
																		props.onCellsChange &&
																		draft?.key === key &&
																		lockCellFormulaReference(
																			key,
																			event.currentTarget,
																		)
																	) {
																		event.preventDefault()
																		return
																	}
																	if (
																		event.key === ' ' &&
																		draft?.key !== key &&
																		!event.altKey &&
																		!event.metaKey &&
																		event.ctrlKey !== event.shiftKey
																	) {
																		event.preventDefault()
																		selectWholeLines(
																			event.shiftKey ? 'row' : 'column',
																			rowIndex,
																			columnIndex,
																		)
																		return
																	}
																	if (
																		event.key === 'Escape' &&
																		(dragMove.current || dragFill.current)
																	) {
																		event.preventDefault()
																		event.stopPropagation()
																		cancelRangeDrag()
																		return
																	}
																	if (
																		event.key === 'Escape' &&
																		cutRange &&
																		!draft
																	) {
																		event.preventDefault()
																		event.stopPropagation()
																		setCutRange(undefined)
																		return
																	}
																	if (
																		event.key === 'Escape' &&
																		copiedFormatting &&
																		!draft
																	) {
																		event.preventDefault()
																		cancelFormatPainter()
																		return
																	}
																	if (
																		!event.altKey &&
																		draft?.key !== key &&
																		(Object.hasOwn(arrowOffsets, event.key) ||
																			event.key === 'Home' ||
																			event.key === 'End')
																	) {
																		event.preventDefault()
																		const modifier =
																			event.ctrlKey || event.metaKey
																		const offset =
																			arrowOffsets[
																				event.key as keyof typeof arrowOffsets
																			]
																		const end = offset
																			? modifier
																				? dataEdge(
																						rowIndex,
																						columnIndex,
																						offset[0],
																						offset[1],
																					)
																				: arrowTarget(
																						rowIndex,
																						columnIndex,
																						offset[0],
																						offset[1],
																					)
																			: gridEdge(
																					rowIndex,
																					event.key === 'Home',
																					modifier,
																				)
																		if (!focusCell(...end)) return
																		if (
																			event.shiftKey &&
																			range?.sheetId === sheet.id
																		) {
																			setRange({
																				...range,
																				active: undefined,
																				end,
																			})
																		}
																		return
																	}
																	if (
																		event.key === 'F2' &&
																		event.shiftKey &&
																		(props.onCellsChange || cell?.note)
																	) {
																		event.preventDefault()
																		openCellNote(key, rowIndex, columnIndex)
																		return
																	}
																	if (
																		event.key === 'Enter' &&
																		event.altKey &&
																		!event.metaKey &&
																		!event.ctrlKey
																	) {
																		if (
																			cellLink &&
																			draft?.key !== key &&
																			!event.shiftKey
																		) {
																			event.preventDefault()
																			event.currentTarget
																				.closest('td')
																				?.querySelector<HTMLAnchorElement>(
																					'[data-workbook-cell-link]',
																				)
																				?.click()
																			return
																		}
																		if (!checkbox && props.onCellsChange) {
																			event.preventDefault()
																			openMultilineEditor(
																				key,
																				rowIndex,
																				columnIndex,
																				event.currentTarget,
																			)
																			return
																		}
																	}
																	if (
																		event.key === 'F2' &&
																		props.onCellsChange
																	) {
																		event.preventDefault()
																		if (cell?.input.includes('\n'))
																			openMultilineEditor(
																				key,
																				rowIndex,
																				columnIndex,
																			)
																		else
																			setDraft((current) =>
																				current?.key === key
																					? current
																					: { key, initialInput: cell?.input },
																			)
																		return
																	}
																	if (
																		!event.ctrlKey &&
																		!event.metaKey &&
																		(event.key === 'Delete' ||
																			event.key === 'Backspace') &&
																		draft?.key !== key &&
																		multipleSelected &&
																		clearCells('input')
																	) {
																		event.preventDefault()
																		return
																	}
																	if (
																		event.key === 'Escape' &&
																		draft?.key === key
																	) {
																		event.preventDefault()
																		event.stopPropagation()
																		setDraft(undefined)
																		event.currentTarget.select()
																		return
																	}
																	if (
																		event.key === 'Escape' &&
																		multipleSelected
																	) {
																		event.preventDefault()
																		event.stopPropagation()
																		const cell: [number, number] = [
																			rowIndex,
																			columnIndex,
																		]
																		setRange({
																			sheetId: sheet.id,
																			anchor: cell,
																			end: cell,
																		})
																		return
																	}
																	const arrayInput = arrayFormulaShortcut(
																		event,
																		draft?.key === key
																			? draft.input
																			: undefined,
																	)
																	if (arrayInput) {
																		event.preventDefault()
																		setDraft(undefined)
																		writeCells(sheet.id, [
																			{ key, input: arrayInput },
																		])
																		return
																	}
																	if (
																		event.key === 'Enter' &&
																		(event.ctrlKey || event.metaKey) &&
																		!event.altKey &&
																		draft?.key === key &&
																		draft.input !== undefined &&
																		multipleSelected
																	) {
																		event.preventDefault()
																		setDraft(undefined)
																		void enterAcrossSelection(
																			event.currentTarget.value,
																			[rowIndex, columnIndex],
																		)
																		return
																	}
																	if (
																		(event.key === 'Tab' ||
																			event.key === 'Enter') &&
																		!event.ctrlKey &&
																		!event.metaKey &&
																		!event.altKey &&
																		moveWithinSelection(
																			rowIndex,
																			columnIndex,
																			event.key,
																			event.shiftKey ? -1 : 1,
																		)
																	) {
																		event.preventDefault()
																		if (
																			document.activeElement ===
																			event.currentTarget
																		)
																			commitCell(key, event.currentTarget.value)
																		return
																	}
																	if (
																		event.key !== 'Enter' ||
																		event.altKey ||
																		event.ctrlKey ||
																		event.metaKey
																	) {
																		return
																	}
																	event.preventDefault()
																	if (
																		!focusCell(
																			...arrowTarget(
																				rowIndex,
																				columnIndex,
																				event.shiftKey ? -1 : 1,
																				0,
																			),
																		)
																	) {
																		commitCell(key, event.currentTarget.value)
																	}
																}}
																onPaste={(event) =>
																	pasteCells(event, rowIndex, columnIndex)
																}
																readOnly={!checkbox && !props.onCellsChange}
																onKeyUp={(event) =>
																	updateCellFormulaCaret(
																		key,
																		event.currentTarget,
																	)
																}
																onChange={(event) => {
																	if (checkbox) return
																	setDraft({
																		key,
																		input: event.currentTarget.value,
																		caret:
																			event.currentTarget.selectionEnd ??
																			undefined,
																	})
																}}
															/>
															{dropdown && props.onCellsChange && (
																<Menu modal={false}>
																	<MenuTrigger
																		aria-label={`Options for ${formatAddress(rowIndex, columnIndex)}`}
																		data-workbook-dropdown-trigger
																		{...css(sheetTrigger.style, {
																			'--position': 'absolute',
																			'--inset-inline-end': '2px',
																			'--top': '50%',
																			'--transform': 'translateY(-50%)',
																			'--width': '22px',
																			'--height': '22px',
																			'--min-height': '22px',
																		})}
																	>
																		{renderIcon('chevron-down', {
																			size: '12px',
																		})}
																	</MenuTrigger>
																	<MenuContent
																		scopeHotkeys
																		align="end"
																		sideOffset={4}
																		aria-label="Cell options"
																		finalFocus={() => {
																			// Only return focus that is still in this menu. A choice
																			// focuses its cell itself, and focus that moved on (another
																			// cell, another menu) is not pulled back.
																			const focused = document.activeElement
																			if (
																				focused &&
																				focused !== document.body &&
																				!focused.closest(
																					'[aria-label="Cell options"]',
																				)
																			)
																				return false
																			return tableRef.current?.querySelector<HTMLElement>(
																				`[data-workbook-cell="${formatAddress(rowIndex, columnIndex)}"] input`,
																			)
																		}}
																	>
																		{!choices.length && (
																			<MenuItem disabled>
																				No options in the source range
																			</MenuItem>
																		)}
																		{choices.map((option) => {
																			const color = dropdown.optionColors?.find(
																				(item) => item.option === option,
																			)?.color
																			return (
																				<MenuItem
																					key={option}
																					onClick={() => {
																						writeCells(sheet.id, [
																							{ key, input: option },
																						])
																						focusCell(rowIndex, columnIndex)
																					}}
																				>
																					{color && (
																						<span
																							aria-hidden="true"
																							{...css({
																								'--width': '12px',
																								'--height': '12px',
																								'--border-radius': '3px',
																								'--background': color,
																								'--border': `1px solid ${colors.borderSubtle}`,
																							})}
																						/>
																					)}
																					{option}
																				</MenuItem>
																			)
																		})}
																	</MenuContent>
																</Menu>
															)}
															{cellLink && (
																<Button
																	variant="ghost"
																	reloadDocument
																	aria-label={
																		'Open link on ' +
																		formatAddress(rowIndex, columnIndex)
																	}
																	href={cellLink}
																	onClick={followCellRangeLink}
																	data-workbook-cell-link
																	target="_blank"
																	rel="noopener noreferrer"
																	{...css(sheetButtonCss, {
																		'--position': 'absolute',
																		'--inset-inline-end': `${
																			2 +
																			22 *
																				(Number(Boolean(dropdown)) +
																					Number(hasComment))
																		}px`,
																		'--top': '50%',
																		'--transform': 'translateY(-50%)',
																		'--width': '22px',
																		'--height': '22px',
																		'--min-height': '22px',
																	})}
																>
																	{renderIcon('link', { size: '14px' })}
																</Button>
															)}
															{warning && (
																<ControlTooltip
																	trigger={
																		<Button
																			variant="ghost"
																			type="button"
																			aria-label={
																				(issue
																					? 'Formula error on '
																					: validation
																						? 'Validation warning on '
																						: 'Dropdown warning on ') +
																				formatAddress(rowIndex, columnIndex)
																			}
																			{...css(sheetButtonCss, {
																				'--position': 'absolute',
																				'--inset-inline-end': `${2 + normalAccessories * 22}px`,
																				'--top': '50%',
																				'--transform': 'translateY(-50%)',
																				'--width': '22px',
																				'--height': '22px',
																				'--min-height': '22px',
																				'--color': colors.danger,
																			})}
																		>
																			{renderIcon('warning-triangle', {
																				size: '14px',
																			})}
																		</Button>
																	}
																>
																	{warning}
																</ControlTooltip>
															)}
															{cell?.note && (
																<Button
																	variant="ghost"
																	type="button"
																	aria-label={
																		'Open note on ' +
																		formatAddress(rowIndex, columnIndex)
																	}
																	onClick={() =>
																		openCellNote(key, rowIndex, columnIndex)
																	}
																	{...css({
																		'--position': 'absolute',
																		'--inset-inline-start': '0',
																		'--top': '0',
																		'--width': '14px',
																		'--height': '16px',
																		'--padding': 0,
																		'--border': '0',
																		'--background': 'transparent',
																		'--cursor': 'pointer',
																		'--before_content': '""',
																		'--before_position': 'absolute',
																		'--before_top': '2px',
																		'--before_inset-inline-start': '2px',
																		'--before_width': '0',
																		'--before_height': '0',
																		'--before_border-top': `8px solid ${colors.textMuted}`,
																		'--before_border-inline-end':
																			'8px solid transparent',
																	})}
																/>
															)}
															{hasComment && (
																<span
																	{...css({
																		'--display': 'inline-flex',
																		'--position': 'absolute',
																		'--inset-inline-end': dropdown
																			? '24px'
																			: '2px',
																		'--top': '50%',
																		'--transform': 'translateY(-50%)',
																	})}
																>
																	<FileAnchorMarker
																		label={`Open comment on ${formatAddress(rowIndex, columnIndex)}`}
																		matches={(anchor) =>
																			anchor.kind === 'workbook-cell' &&
																			anchor.sheetId === sheet.id &&
																			anchor.rowId === row &&
																			anchor.columnId === column
																		}
																	/>
																</span>
															)}
															{placedChart && (
																<WorkbookPlacedChart
																	sheet={sheet}
																	chart={placedChart}
																	display={display}
																	cellNumber={cellNumber}
																	onOpen={() =>
																		setActiveChartId(placedChart.id)
																	}
																	onMove={
																		props.onChartChange
																			? (target) =>
																					movePlacedChart(placedChart, target)
																			: undefined
																	}
																	onResize={
																		props.onChartChange
																			? (size) => {
																					if (placedChart.placement)
																						placeChart(placedChart, {
																							...placedChart.placement,
																							...size,
																						})
																				}
																			: undefined
																	}
																/>
															)}
														</td>
													)
												})}
											</tr>
										),
									)}
								</tbody>
							</Table>,
						)}
				</TabPanel>
			))}
			<footer
				{...css({
					'--display': 'flex',
					'--align-items': 'center',
					'--min-width': '0',
					'--flex-shrink': 0,
					'--padding-inline': spacing.sm,
					'--gap': spacing.xs,
					'--border-top': `1px solid ${colors.borderSubtle}`,
					'--background': colors.surface,
				})}
			>
				{props.onAddSheets && (
					<ControlTooltip
						trigger={
							<Button
								variant="ghost"
								type="button"
								aria-label="Add sheet"
								{...css(sheetButtonCss)}
								onClick={addBlankSheet}
							>
								{renderIcon('plus', { size: '16px' })}
							</Button>
						}
					>
						Add sheet
					</ControlTooltip>
				)}
				{visibleSheets.length > 1 && (
					<Menu modal={false}>
						<ControlTooltip
							trigger={
								<MenuTrigger
									ref={sheetListButton}
									aria-label="All sheets"
									aria-keyshortcuts="Alt+Shift+K"
									{...sheetTrigger}
								>
									{renderIcon('menu', { size: '16px' })}
								</MenuTrigger>
							}
						>
							All sheets
						</ControlTooltip>
						<MenuContent
							scopeHotkeys
							side="top"
							align="start"
							sideOffset={4}
							aria-label="All sheets"
						>
							<MenuRadioGroup
								value={sheet.id}
								onValueChange={(id) => {
									setSelected(id)
									setFindIndex(0)
								}}
							>
								{visibleSheets.map((item) => (
									<MenuRadioItem
										key={item.id}
										value={item.id}
										closeOnClick
										{...css(overlayItemCss)}
									>
										{item.name}
										<MenuRadioItemIndicator>
											{renderIcon('check', { size: '14px' })}
										</MenuRadioItemIndicator>
									</MenuRadioItem>
								))}
							</MenuRadioGroup>
						</MenuContent>
					</Menu>
				)}
				<ContextMenuSurface
					label="Sheet options"
					resolve={(target) => {
						if (embeddedRange) return
						const id = target.closest<HTMLElement>('[data-workbook-sheet-tab]')
							?.dataset.workbookSheetTab
						const item = visibleSheets.find((item) => item.id === id)
						if (item) return sheetActions(item)
					}}
				>
					<TabList
						aria-label="Sheets"
						{...css({
							'--{&&}_width': 'auto',
							'--{&&}_min-width': '0',
							'--{&&}_padding': 0,
							'--{&&}_gap': 0,
							'--{&&}_background': 'transparent',
							'--{&&}_box-shadow': 'none',
							'--{&&}_border-radius': '0',
							'--{&&_[role="tab"]}_flex-shrink': 0,
							'--{&&_[role="tab"]}_min-height': '32px',
							'--{&&_[role="tab"]}_border-radius': '0',
							'--{&&_[role="tab"]}_box-shadow': 'none',
							'--{&&_[role="tab"]}_border-bottom': '2px solid transparent',
							'--{&&_[role="tab"]}_position': 'relative',
							'--{&&_[role="tab"][data-drop-side]::after}_content': '""',
							'--{&&_[role="tab"][data-drop-side]::after}_position': 'absolute',
							'--{&&_[role="tab"][data-drop-side]::after}_inset-block': '4px',
							'--{&&_[role="tab"][data-drop-side]::after}_width': '2px',
							'--{&&_[role="tab"][data-drop-side]::after}_border-radius': '2px',
							'--{&&_[role="tab"][data-drop-side]::after}_background':
								colors.primary,
							'--{&&_[role="tab"][data-drop-side]::after}_pointer-events':
								'none',
							'--{&&_[role="tab"][data-drop-side="before"]::after}_inset-inline-start':
								'0',
							'--{&&_[role="tab"][data-drop-side="after"]::after}_inset-inline-end':
								'0',
							'--{&&_[role="tab"]}_padding-inline': `calc(${spacing.xs} * 12 / 4)`,
							'--{&&_[aria-selected="true"]}_background': colors.background,
							'--{&&_[aria-selected="true"]}_color': colors.primaryText,
							'--{&&_[aria-selected="true"]}_border-bottom-color':
								colors.primary,
						})}
					>
						{visibleSheets.map((item) => (
							<Tab
								name={item.id}
								key={item.id}
								data-workbook-sheet-tab={item.id}
								draggable={Boolean(
									props.onMoveSheet &&
									visibleSheets.length > 1 &&
									!draft &&
									!formulaDraft,
								)}
								data-drop-side={
									sheetDrop?.id === item.id ? sheetDrop.side : undefined
								}
								onDragStart={(event) => {
									draggedSheet.current = item.id
									event.dataTransfer.effectAllowed = 'move'
									event.dataTransfer.setData(
										'application/x-kody-sheet-tab',
										item.id,
									)
								}}
								onDragOver={(event) => {
									if (
										!props.onMoveSheet ||
										!draggedSheet.current ||
										draggedSheet.current === item.id
									)
										return
									event.preventDefault()
									event.dataTransfer.dropEffect = 'move'
									const side = sheetDropSide(event)
									setSheetDrop((previous) =>
										previous?.id === item.id && previous.side === side
											? previous
											: { id: item.id, side },
									)
								}}
								onDragLeave={(event) => {
									if (
										event.relatedTarget instanceof Node &&
										event.currentTarget.contains(event.relatedTarget)
									)
										return
									setSheetDrop((previous) =>
										previous?.id === item.id ? undefined : previous,
									)
								}}
								onDrop={(event) => {
									const source = visibleSheets.find(
										({ id }) => id === draggedSheet.current,
									)
									if (!source || source.id === item.id || !props.onMoveSheet)
										return
									event.preventDefault()
									const side = sheetDropSide(event)
									draggedSheet.current = undefined
									setSheetDrop(undefined)
									moveSheet(source, item, side)
								}}
								onDragEnd={() => {
									draggedSheet.current = undefined
									setSheetDrop(undefined)
								}}
								style={
									item.tabColor
										? { borderBottomColor: item.tabColor }
										: undefined
								}
								onDoubleClick={
									props.onRenameSheet ? () => editSheetName(item) : undefined
								}
								onPointerDown={(event) => {
									if (event.button === 0 && formulaDraft?.input.startsWith('='))
										event.preventDefault()
								}}
							>
								{item.name}
							</Tab>
						))}
					</TabList>
				</ContextMenuSurface>
				{props.onSheetTabColor && (
					<WorkbookColorMenu
						kind="tab"
						value={sheet.tabColor}
						buttonCss={sheetTrigger}
						onChange={(color) => {
							try {
								props.onSheetTabColor?.(sheet.id, color)
								setError('')
							} catch (error) {
								setError(
									error instanceof Error
										? error.message
										: 'Could not change the tab color.',
								)
							}
						}}
					/>
				)}
				<Menu modal={false}>
					<ControlTooltip
						trigger={
							<MenuTrigger
								ref={sheetOptionsButton}
								aria-label="Sheet options"
								aria-keyshortcuts="Alt+Shift+S"
								{...sheetTrigger}
							>
								{renderIcon('dots-horizontal', { size: '16px' })}
							</MenuTrigger>
						}
					>
						Sheet options
					</ControlTooltip>
					<MenuContent
						scopeHotkeys
						side="top"
						align="start"
						sideOffset={4}
						aria-label="Sheet options"
					>
						{sheetActions(sheet).map((action) => (
							<MenuItem
								key={action.id}
								disabled={action.disabled}
								onClick={() => void action.run()}
							>
								{action.label}
							</MenuItem>
						))}
					</MenuContent>
				</Menu>
				{multipleSelected && (
					<Menu modal={false}>
						<MenuTrigger
							ref={summaryButton}
							aria-label={
								'Selection summary, ' +
								summaryLabels[visibleSummary] +
								' ' +
								summaryNumber.format(summaryValues[visibleSummary])
							}
							{...css(sheetTrigger.style, {
								'--margin-inline-start': 'auto',
								'--min-width': '0',
								'--max-width': '45%',
								'--flex-shrink': 0,
								'--gap': spacing.xs,
								'--font-size': '0.75rem',
								'--font-variant-numeric': 'tabular-nums',
							})}
						>
							<span
								{...css({
									'--overflow': 'hidden',
									'--text-overflow': 'ellipsis',
									'--white-space': 'nowrap',
								})}
							>
								{summaryLabels[visibleSummary]}{' '}
								{summaryNumber.format(summaryValues[visibleSummary])}
							</span>
							{renderIcon('chevron-down', { size: '12px' })}
						</MenuTrigger>
						<MenuContent
							scopeHotkeys
							side="top"
							align="end"
							sideOffset={4}
							aria-label="Selection summary"
						>
							<MenuRadioGroup
								value={visibleSummary}
								onValueChange={(value) =>
									setSummaryKind(value as keyof typeof summaryLabels)
								}
							>
								{summaryOptions.map((kind) => (
									<MenuRadioItem
										key={kind}
										value={kind}
										{...css(overlayItemCss)}
									>
										<span>
											{summaryLabels[kind]}{' '}
											{summaryNumber.format(summaryValues[kind])}
										</span>
										<MenuRadioItemIndicator>
											{renderIcon('check', { size: '14px' })}
										</MenuRadioItemIndicator>
									</MenuRadioItem>
								))}
							</MenuRadioGroup>
						</MenuContent>
					</Menu>
				)}
			</footer>
			{shortcutsOpen && (
				<ModalDialog
					label="Workbook keyboard shortcuts"
					onClose={() => setShortcutsOpen(false)}
					width={460}
				>
					<div
						{...css({
							'--display': 'flex',
							'--align-items': 'center',
							'--justify-content': 'space-between',
							'--gap': `calc(${spacing.xs} * 12 / 4)`,
						})}
					>
						<h2 {...css({ '--margin': 0, '--font-size': '1rem' })}>
							Workbook keyboard shortcuts
						</h2>
						<Button
							variant="ghost"
							type="button"
							aria-label="Close keyboard shortcuts"
							{...css(sheetButtonCss)}
							onClick={() => setShortcutsOpen(false)}
						>
							{renderIcon('close', { size: '16px' })}
						</Button>
					</div>
					<dl
						{...css({
							'--display': 'grid',
							'--grid-template-columns': 'minmax(0, 1fr) auto',
							'--align-items': 'baseline',
							'--gap': `${spacing.sm} calc(${spacing.xs} * 12 / 4)`,
							'--font-size': '0.875rem',
							'--margin-block': `${spacing.md} 0`,
						})}
					>
						{[
							['Find', 'Ctrl / ⌘ + F'],
							['Compact controls', 'Ctrl / ⌘ + Shift + F'],
							...(commandMenu
								? [['Find workbook tools', 'Alt / Option + /']]
								: []),
							['Go to a cell or range', 'Ctrl + G'],
							...(props.onRenameSheet
								? [['Rename sheet', 'Alt / Option + 1']]
								: []),
							['Move one screen of rows', 'Page Up / Page Down'],
							[
								'Move one screen of columns',
								'Alt / Option + Page Up / Page Down',
							],
							['Extend selection one screen', 'Add Shift'],
							['Go to the start or end of a row', 'Home / End'],
							['Go to a sheet corner', 'Ctrl / ⌘ + Home / End'],
							['Scroll to the active cell', 'Ctrl / ⌘ + Backspace'],
							['Select current data region', 'Ctrl / ⌘ + Shift + 8'],
							[
								'Cycle focus between workbook areas',
								'Ctrl / ⌘ + Alt / Option + . or ,',
							],
							['Open a cell dropdown', 'Alt / Option + ↓'],
							['Switch sheets', 'Alt / Option + ↑ / ↓'],
							['Switch sheets on Mac', 'Option + ← / →'],
							['Export spreadsheet', 'Alt / Option + Shift + F'],
							...(props.onCellsChange
								? [['Edit cells', 'Alt / Option + Shift + E']]
								: []),
							...(props.onAppendLine
								? [['Insert cells', 'Alt / Option + Shift + I']]
								: []),
							['Show all sheets', 'Alt / Option + Shift + K'],
							['Show sheet options', 'Alt / Option + Shift + S'],
							['Open selection summary', 'Alt / Option + Shift + Q'],
							['Show formulas', 'Ctrl + `'],
							['Filter the active column', 'Ctrl + Alt + R / ⌘ + Option + R'],
							['Open the selected cell’s link', 'Alt / Option + Enter'],
							['Autofill selection', 'Ctrl + Alt + Enter / ⌘ + Option + Enter'],
							...(anchors?.onComment
								? [
										[
											'Comment on the active cell',
											'Ctrl + Alt + M / ⌘ + Option + M',
										],
									]
								: []),
							...(anchors
								? [
										[
											'Open the active cell discussion',
											'Ctrl + Alt + Shift + A / ⌘ + Option + Shift + A',
										],
									]
								: []),
							...(props.onAddSheets ? [['Add sheet', 'Shift + F11']] : []),
							...(props.onAppendLine
								? [['Insert rows or columns', 'Ctrl / ⌘ + Alt / Option + =']]
								: []),
							...(props.onDeleteLines
								? [
										[
											'Delete selected rows or columns',
											'Ctrl / ⌘ + Alt / Option + −',
										],
									]
								: []),
							...(props.onLineVisibility
								? [
										['Hide selected rows', 'Ctrl / ⌘ + Alt / Option + 9'],
										['Hide selected columns', 'Ctrl / ⌘ + Alt / Option + 0'],
										['Unhide rows in the selection', 'Ctrl / ⌘ + Shift + 9'],
										['Unhide columns in the selection', 'Ctrl / ⌘ + Shift + 0'],
									]
								: []),
							...(props.onLineGroup
								? [
										[
											'Group selected rows or columns',
											'Alt / Option + Shift + →',
										],
										[
											'Ungroup selected rows or columns',
											'Alt / Option + Shift + ←',
										],
										['Collapse group', 'Alt / Option + Shift + ↑'],
										['Expand group', 'Alt / Option + Shift + ↓'],
									]
								: []),
							...(props.onCellsChange
								? [
										['Find and replace', 'Ctrl + H / ⌘ + Shift + H'],
										['Edit the selected cell', 'F2'],
										['Copy cell formatting', 'Ctrl / ⌘ + Alt / Option + C'],
										['Apply copied formatting', 'Ctrl / ⌘ + Alt / Option + V'],
										[
											'Fill the selected range while editing',
											'Ctrl / ⌘ + Enter',
										],
										['Insert sum', 'Alt + ='],
										['Enter as an array formula', 'Ctrl / ⌘ + Shift + Enter'],
										['Cycle a formula reference lock', 'F4'],
										['Show or hide formula hints', 'Shift + F1'],
										...formatOptions.flatMap(({ label, shortcut }) =>
											shortcut ? [[label, 'Ctrl + Shift + ' + shortcut]] : [],
										),
										...timestampActions.map(({ label, keys }) => [
											label,
											'Ctrl / ⌘ + ' + keys,
										]),
										...alignmentShortcuts.map(([key, , label]) => [
											label,
											'Ctrl / ⌘ + Shift + ' + key,
										]),
										['Strikethrough', 'Alt / Option + Shift + 5'],
										...borderShortcuts.map(([code, , label]) => [
											label,
											'Alt / Option + Shift + ' + code.slice('Digit'.length),
										]),
										['Clear formatting', 'Ctrl + \\'],
									]
								: []),
						].map(([action, keys]) => (
							<div key={action} {...css({ '--display': 'contents' })}>
								<dt>{action}</dt>
								<dd {...css({ '--margin': 0, '--color': colors.textMuted })}>
									<kbd>{keys}</kbd>
								</dd>
							</div>
						))}
					</dl>
				</ModalDialog>
			)}
			{currencyFormatOpen && (
				<WorkbookCurrencyDialog
					onClose={() => setCurrencyFormatOpen(false)}
					onApply={(numberFormatCode) => {
						if (
							writeCells(
								sheet.id,
								selectedKeys.map((key) => ({
									key,
									format: 'currency',
									numberFormatCode,
								})),
							)
						)
							setCurrencyFormatOpen(false)
					}}
				/>
			)}
			{rotationDraft !== undefined && (
				<ModalDialog
					label="Custom text angle"
					width={320}
					onClose={() => setRotationDraft(undefined)}
				>
					<form
						{...css({
							'--display': 'grid',
							'--gap': `calc(${spacing.xs} * 12 / 4)`,
						})}
						onSubmit={(event) => {
							event.preventDefault()
							if (!customRotation?.success) return
							setTextRotation(customRotation.data)
							setRotationDraft(undefined)
						}}
					>
						<label
							{...css({
								'--display': 'grid',
								'--gap': `calc(${spacing.xs} * 6 / 4)`,
							})}
						>
							Angle in degrees
							<Input
								type="number"
								min={-90}
								max={90}
								step={1}
								value={rotationDraft}
								onChange={(event) =>
									setRotationDraft(event.currentTarget.value)
								}
							/>
						</label>
						<div
							{...css({
								'--display': 'flex',
								'--justify-content': 'flex-end',
								'--gap': `calc(${spacing.xs} * 6 / 4)`,
							})}
						>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={() => setRotationDraft(undefined)}
							>
								Cancel
							</Button>
							<Button
								type="submit"
								variant="primary"
								size="sm"
								disabled={!customRotation?.success}
							>
								Apply
							</Button>
						</div>
					</form>
				</ModalDialog>
			)}
			{numberFormatDraft !== undefined && (
				<ModalDialog
					label={
						dateTimeDraft ? 'Custom date and time' : 'Custom number format'
					}
					onClose={() => setNumberFormatDraft(undefined)}
					width={380}
				>
					<form
						onSubmit={(event) => {
							event.preventDefault()
							applyCustomNumberFormat(numberFormatDraft)
						}}
					>
						{dateTimeDraft && (
							<div
								{...css({ '--margin-bottom': `calc(${spacing.xs} * 10 / 4)` })}
							>
								<Combobox
									id="workbook-date-time-format"
									label="Date and time format"
									placeholder="Choose a date or time format"
									selectOnly
									disabled={!numberFormatter}
									options={dateTimeFormatCodes.map((code) => ({
										id: code,
										label: numberFormatter
											? previewNumberFormat(code, exampleDateSerial)
											: code,
									}))}
									value={numberFormatDraft}
									onChange={setNumberFormatDraft}
								/>
							</div>
						)}
						<label
							{...css({
								'--display': 'grid',
								'--gap': `calc(${spacing.xs} * 6 / 4)`,
							})}
						>
							Format code
							<Input
								value={numberFormatDraft}
								maxLength={255}
								placeholder="0000"
								onChange={(event) =>
									setNumberFormatDraft(event.currentTarget.value)
								}
							/>
						</label>
						{validNumberFormatDraft ? (
							<div
								{...css({
									'--display': 'flex',
									'--gap': spacing.sm,
									'--margin-top': spacing.sm,
									'--color': colors.textMuted,
								})}
							>
								<span>Preview</span>
								<output
									aria-label="Format preview"
									{...css({
										'--color':
											workbookNumberFormatColor(
												numberFormatDraft,
												numberFormatSample,
												customNumberFormatType(numberFormatDraft) ?? undefined,
												numberFormatter?.formatColor,
											) ?? colors.text,
										'--overflow-wrap': 'anywhere',
									})}
								>
									{previewNumberFormat(numberFormatDraft, numberFormatSample)}
								</output>
							</div>
						) : numberFormatter && numberFormatDraft.trim() ? (
							<p
								role="status"
								{...css({
									'--margin': `${spacing.sm} 0 0`,
									'--color': colors.textMuted,
								})}
							>
								{dateTimeDraft
									? 'Enter a valid date or time format code.'
									: 'Enter a valid number format code.'}
							</p>
						) : null}
						<div
							{...css({
								'--display': 'flex',
								'--justify-content': 'flex-end',
								'--margin-top': `calc(${spacing.xs} * 12 / 4)`,
							})}
						>
							<Button
								type="submit"
								variant="primary"
								size="sm"
								disabled={!validNumberFormatDraft}
							>
								Apply
							</Button>
						</div>
					</form>
				</ModalDialog>
			)}

			{printOpen && (
				<WorkbookPrintDialog
					name={props.name}
					workbook={workbook}
					sheet={sheet}
					selection={multipleSelected ? selection : undefined}
					filters={sheetFilters}
					display={(sheet, key) =>
						formatWorkbookValue(
							computed?.(sheet.id, key) ?? sheet.cells[key]?.input ?? '',
							sheet.cells[key]?.format ?? computed?.format(sheet.id, key),
							computed?.number(sheet.id, key) ??
								workbookCellNumber(sheet.cells[key]),
							sheet.cells[key]?.numberFormatCode,
							numberFormatter?.format,
						)
					}
					conditionalStyles={(source) =>
						workbookConditionalStyle(
							source,
							[...(source.conditionalFormats ?? [])].sort(
								compareWorkbookConditionalRules,
							),
							workbookCellValues(source, computed, numberFormatter),
							computed,
							{ green: '#008819', amber: '#d29a00', red: '#c3292e' },
							'#ffffff',
						)
					}
					textColor={formattedCellColor}
					sparkline={(sheet, key) => computed?.sparkline(sheet.id, key)}
					onClose={() => setPrintOpen(false)}
				/>
			)}
			{namedRangesOpen && props.onChangeNamedRange && (
				<WorkbookNamedRangesDialog
					workbook={workbook}
					onChange={props.onChangeNamedRange}
					onClose={() => setNamedRangesOpen(false)}
				/>
			)}
			{lineGroupsOpen && (
				<ModalDialog
					label="Row and column groups"
					onClose={() => setLineGroupsOpen(false)}
					width={460}
				>
					<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
						<h2 {...css({ '--margin': 0, '--font-size': '1rem' })}>
							Row and column groups
						</h2>
						{[...rowGroups, ...columnGroups].map(({ group, start, end }) => (
							<div
								key={group.id}
								{...css({
									'--display': 'flex',
									'--gap': spacing.xs,
									'--align-items': 'center',
								})}
							>
								<span
									{...css({ '--flex': 1, '--text-transform': 'capitalize' })}
								>
									{groupName(group, start, end)}
								</span>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									aria-label={
										(group.collapsed ? 'Expand ' : 'Collapse ') +
										groupName(group, start, end)
									}
									onClick={() => toggleLineGroup(group)}
								>
									{group.collapsed ? 'Expand' : 'Collapse'}
								</Button>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									aria-label={'Ungroup ' + groupName(group, start, end)}
									onClick={() => writeLineGroup(group, true)}
								>
									Ungroup
								</Button>
							</div>
						))}
						{error && (
							<p role="alert" {...css({ '--margin': 0 })}>
								{error}
							</p>
						)}
						<Button
							variant="ghost"
							type="button"
							{...css({
								'--justify-self': 'end',
							})}
							onClick={() => setLineGroupsOpen(false)}
						>
							Done
						</Button>
					</div>
				</ModalDialog>
			)}
			{sheetCopy && (
				<ModalDialog
					label={
						sheetCopy.destination === undefined
							? 'Copy to new workbook'
							: 'Copy to existing workbook'
					}
					width={400}
					onClose={() => {
						if (!copyingSheet) setSheetCopy(undefined)
					}}
				>
					<h2
						{...css({
							'--margin': `0 0 calc(${spacing.xs} * 12 / 4)`,
							'--font-size': '1rem',
						})}
					>
						{sheetCopy.destination === undefined
							? 'Copy to new workbook'
							: 'Copy to existing workbook'}
					</h2>
					<form
						{...css({
							'--display': 'grid',
							'--gap': `calc(${spacing.xs} * 12 / 4)`,
						})}
						onSubmit={(event) => {
							event.preventDefault()
							void copySheetToWorkbook()
						}}
					>
						{sheetCopy.destination === undefined ? (
							<label {...css({ '--display': 'grid', '--gap': spacing.xs })}>
								Workbook name
								<Input
									required
									maxLength={200}
									disabled={copyingSheet}
									value={sheetCopy.name}
									onChange={(event) =>
										setSheetCopy({
											...sheetCopy,
											name: event.currentTarget.value,
											error: undefined,
										})
									}
								/>
							</label>
						) : (
							<Combobox
								id="workbook-sheet-copy-destination"
								label="Destination workbook"
								disabled={copyingSheet}
								placeholder="Search workbooks"
								onSearchInput={() => {
									if (sheetCopy.destination)
										setSheetCopy({ ...sheetCopy, destinationDirty: true })
								}}
								options={props.sheetCopyDestinations ?? []}
								value={sheetCopy.destination}
								onChange={(destination) =>
									setSheetCopy({
										...sheetCopy,
										destination,
										destinationDirty: undefined,
										error: undefined,
									})
								}
							/>
						)}
						{workbook.sheets.length > 1 && (
							<p
								{...css({
									'--color': colors.textMuted,
									'--font-size': '12px',
									'--margin': 0,
								})}
							>
								Formulas that refer to other tabs may need new references in the
								copy.
							</p>
						)}
						{sheetCopy.error && <div role="alert">{sheetCopy.error}</div>}
						<div
							{...css({
								'--display': 'flex',
								'--justify-content': 'end',
								'--gap': spacing.sm,
							})}
						>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={copyingSheet}
								onClick={() => setSheetCopy(undefined)}
							>
								Cancel
							</Button>
							<Button
								type="submit"
								variant="primary"
								size="sm"
								disabled={
									copyingSheet ||
									sheetCopy.destinationDirty ||
									!(sheetCopy.destination ?? sheetCopy.name.trim())
								}
							>
								{copyingSheet ? 'Copying…' : 'Copy sheet'}
							</Button>
						</div>
					</form>
				</ModalDialog>
			)}

			{sparklineDraft && (
				<ModalDialog
					label="Add sparkline"
					width={380}
					onClose={() => setSparklineDraft(undefined)}
				>
					<h2
						{...css({
							'--margin': `0 0 calc(${spacing.xs} * 12 / 4)`,
							'--font-size': '1rem',
						})}
					>
						Add sparkline
					</h2>
					<form
						{...css({
							'--display': 'grid',
							'--gap': `calc(${spacing.xs} * 12 / 4)`,
						})}
						onSubmit={(event) => {
							event.preventDefault()
							insertSparkline()
						}}
					>
						{(['source', 'destination'] as const).map((field) => (
							<label
								key={field}
								{...css({ '--display': 'grid', '--gap': spacing.xs })}
							>
								{field === 'source' ? 'Data range' : 'Destination cell'}
								<Input
									value={sparklineDraft[field]}
									onChange={(event) =>
										setSparklineDraft({
											...sparklineDraft,
											[field]: event.currentTarget.value,
											error: undefined,
										})
									}
									required
								/>
							</label>
						))}
						<Combobox
							selectOnly
							label="Sparkline type"
							id="workbook-sparkline-type"
							value={sparklineDraft.kind}
							onChange={(kind) => {
								if (kind)
									setSparklineDraft({
										...sparklineDraft,
										kind,
										empty:
											kind === 'bar' && sparklineDraft.empty !== 'zero'
												? 'ignore'
												: sparklineDraft.empty,
										error: undefined,
									})
							}}
							options={[
								{ id: 'line', label: 'Line' },
								{ id: 'column', label: 'Column' },
								{ id: 'bar', label: 'Bar' },
								{ id: 'winloss', label: 'Win/loss' },
							]}
						/>
						<Combobox
							selectOnly
							label="Blank cells"
							id="workbook-sparkline-blanks"
							value={sparklineDraft.empty}
							onChange={(empty) => {
								if (empty)
									setSparklineDraft({
										...sparklineDraft,
										empty,
										error: undefined,
									})
							}}
							options={[
								{ id: 'ignore', label: 'Skip' },
								...(sparklineDraft.kind === 'bar'
									? []
									: [{ id: 'gap', label: 'Leave a gap' }]),
								...(sparklineDraft.kind === 'line'
									? [{ id: 'span', label: 'Connect across the gap' }]
									: []),
								{ id: 'zero', label: 'Plot as zero' },
							]}
						/>
						{sparklineDraft.error && (
							<div role="alert">{sparklineDraft.error}</div>
						)}
						<div
							{...css({
								'--display': 'flex',
								'--justify-content': 'end',
								'--gap': spacing.sm,
							})}
						>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={() => setSparklineDraft(undefined)}
							>
								Cancel
							</Button>
							<Button type="submit" variant="primary" size="sm">
								Insert sparkline
							</Button>
						</div>
					</form>
				</ModalDialog>
			)}

			{filterViewDraft && (
				<ModalDialog
					label="Save filter view"
					onClose={() => setFilterViewDraft(undefined)}
					width={400}
				>
					<form
						{...css({
							'--display': 'grid',
							'--gap': `calc(${spacing.xs} * 12 / 4)`,
						})}
						onSubmit={(event) => {
							event.preventDefault()
							saveFilterView()
						}}
					>
						<h2 {...css({ '--margin': 0, '--font-size': '1rem' })}>
							Save filter view
						</h2>
						<Input
							aria-label="Filter view name"
							maxLength={100}
							value={filterViewDraft.name}
							onChange={(event) =>
								setFilterViewDraft({
									...filterViewDraft,
									name: event.currentTarget.value,
									error: undefined,
								})
							}
						/>
						<label {...css({ '--display': 'grid', '--gap': spacing.xs })}>
							Filter range
							<Input
								value={filterViewDraft.address}
								aria-invalid={
									!resolveWorkbookAddress(sheet, filterViewDraft.address)
								}
								onChange={(event) =>
									setFilterViewDraft({
										...filterViewDraft,
										address: event.currentTarget.value,
										error: undefined,
									})
								}
							/>
						</label>
						<label
							{...css({
								'--display': 'flex',
								'--align-items': 'center',
								'--gap': spacing.sm,
							})}
						>
							<Checkbox
								checked={filterViewDraft.header}
								onChange={(event) =>
									setFilterViewDraft({
										...filterViewDraft,
										header: event.currentTarget.checked,
									})
								}
							/>
							Header row
						</label>
						{filterViewDraft.error && (
							<p role="alert" {...css({ '--margin': 0 })}>
								{filterViewDraft.error}
							</p>
						)}
						<div
							{...css({
								'--display': 'flex',
								'--justify-content': 'end',
								'--gap': spacing.sm,
							})}
						>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={() => setFilterViewDraft(undefined)}
							>
								Cancel
							</Button>
							<Button
								type="submit"
								variant="primary"
								size="sm"
								disabled={
									!filterViewDraft.name.trim() ||
									!resolveWorkbookAddress(sheet, filterViewDraft.address)
								}
							>
								Save
							</Button>
						</div>
					</form>
				</ModalDialog>
			)}
			{duplicatesRange?.sheetId === sheet.id && (
				<WorkbookRemoveDuplicatesDialog
					error={error}
					initialColumn={duplicatesRange.initialColumn}
					address={
						formatAddress(duplicatesRange.top, duplicatesRange.left) +
						':' +
						formatAddress(duplicatesRange.bottom, duplicatesRange.right)
					}
					columns={sheet.columns
						.slice(duplicatesRange.left, duplicatesRange.right + 1)
						.map((id, offset) => ({
							id,
							label: 'Column ' + columnLabel(duplicatesRange.left + offset),
							header: display(sheet.rows[duplicatesRange.top] + ':' + id),
						}))}
					onClose={() => {
						setError('')
						setDuplicatesRange(undefined)
						if (duplicatesRange.initialColumn)
							setStatsColumn(duplicatesRange.initialColumn)
					}}
					onRemove={removeDuplicates}
				/>
			)}
			{dropdownDraft && (
				<WorkbookDropdownDialog
					key={dropdownDraft.id}
					address={conditionAddress(dropdownDraft)}
					rule={dropdownDraft}
					sourceAddress={
						dropdownDraft.source && workbookRangeLabel(dropdownDraft.source)
					}
					resolveSource={resolveWorkbookRangeDraft}
					readSourceOptions={(source) =>
						workbookDropdownOptions(workbook, { ...dropdownDraft, source })
					}
					editing={Boolean(
						sheet.dropdowns?.some((rule) => rule.id === dropdownDraft.id),
					)}
					onClose={() => setDropdownDraft(undefined)}
					onRemove={() => {
						props.onDropdownChange?.(sheet.id, dropdownDraft.id, null)
						setDropdownDraft(undefined)
					}}
					onSave={(rule) => {
						try {
							props.onDropdownChange?.(sheet.id, rule.id, rule)
							setDropdownDraft(undefined)
							setError('')
						} catch (error) {
							setDropdownDraft(undefined)
							setError(
								error instanceof Error
									? error.message
									: 'Could not save the dropdown.',
							)
						}
					}}
				/>
			)}
			{condition && (
				<WorkbookConditionalFormatDialog
					sheet={sheet}
					key={condition.id}
					address={conditionAddress(condition)}
					rule={condition}
					canReorder={orderedRules.length > 1}
					editing={Boolean(
						sheet.conditionalFormats?.some((rule) => rule.id === condition.id),
					)}
					onClose={() => setCondition(undefined)}
					onRemove={() => {
						props.onConditionalFormat?.(sheet.id, condition.id, null)
						setCondition(undefined)
					}}
					onSave={(rule, placement) => {
						try {
							props.onConditionalFormat?.(sheet.id, rule.id, rule, placement)
							setCondition(undefined)
							setError('')
						} catch (error) {
							setCondition(undefined)
							setError(
								error instanceof Error
									? error.message
									: 'Could not save the rule.',
							)
						}
					}}
				/>
			)}
			{resizeDraft?.sheetId === sheet.id && (
				<ModalDialog
					label={resizeDraft.label}
					onClose={() => {
						setResizeDraft(undefined)
						setError('')
					}}
					width={340}
				>
					<h2
						{...css({
							'--margin': `0 0 calc(${spacing.xs} * 12 / 4)`,
							'--font-size': '1rem',
						})}
					>
						{resizeDraft.label}
					</h2>
					<form
						{...css({
							'--display': 'grid',
							'--gap': `calc(${spacing.xs} * 12 / 4)`,
						})}
						onSubmit={(event) => {
							event.preventDefault()
							const size = Number(resizeDraft.size)
							const saved =
								resizeDraft.axis === 'row'
									? resizeRow(resizeDraft.ids, size)
									: resizeColumn(resizeDraft.ids, size)
							if (saved) setResizeDraft(undefined)
						}}
					>
						<label {...css({ '--display': 'grid', '--gap': spacing.xs })}>
							{resizeDraft.axis === 'row'
								? 'Row height in pixels'
								: 'Column width in pixels'}
							<Input
								type="number"
								min={
									resizeDraft.axis === 'row'
										? workbookRowHeight.min
										: workbookColumnWidth.min
								}
								max={
									resizeDraft.axis === 'row'
										? workbookRowHeight.max
										: workbookColumnWidth.max
								}
								step={1}
								required
								value={resizeDraft.size}
								onChange={(event) =>
									setResizeDraft({
										...resizeDraft,
										size: event.currentTarget.value,
									})
								}
							/>
						</label>
						{error && (
							<p role="alert" {...css({ '--margin': 0 })}>
								{error}
							</p>
						)}
						<div
							{...css({
								'--display': 'flex',
								'--justify-content': 'end',
								'--gap': spacing.sm,
							})}
						>
							<Button
								variant="ghost"
								type="button"
								size="md"
								{...css({
									'--margin-inline-end': 'auto',
								})}
								onClick={() => {
									const saved =
										resizeDraft.axis === 'row'
											? fitRowsToContents(resizeDraft.ids)
											: fitColumnsToContents(resizeDraft.ids)
									if (saved) setResizeDraft(undefined)
								}}
							>
								Fit to data
							</Button>
							<Button
								type="button"
								variant="ghost"
								size="md"
								onClick={() => {
									setResizeDraft(undefined)
									setError('')
								}}
							>
								Cancel
							</Button>
							<Button type="submit" variant="primary" size="sm">
								Resize
							</Button>
						</div>
					</form>
				</ModalDialog>
			)}
			{appendDraft && (
				<ModalDialog
					label={
						appendDraft.axis === 'rows'
							? 'Add rows at bottom'
							: 'Add columns at right'
					}
					onClose={() => {
						setAppendDraft(undefined)
						setError('')
					}}
					width={340}
				>
					<form
						{...css({
							'--display': 'grid',
							'--gap': `calc(${spacing.xs} * 12 / 4)`,
						})}
						onSubmit={(event) => {
							event.preventDefault()
							appendLine(appendDraft.axis, Number(appendDraft.count))
						}}
					>
						<label {...css({ '--display': 'grid', '--gap': spacing.xs })}>
							Number of {appendDraft.axis} to add
							<Input
								type="number"
								min={1}
								step={1}
								required
								value={appendDraft.count}
								onChange={(event) =>
									setAppendDraft({
										...appendDraft,
										count: event.currentTarget.value,
									})
								}
							/>
						</label>
						{error && (
							<p role="alert" {...css({ '--margin': 0 })}>
								{error}
							</p>
						)}
						<div
							{...css({
								'--display': 'flex',
								'--justify-content': 'end',
								'--gap': spacing.sm,
							})}
						>
							<Button
								type="button"
								variant="ghost"
								size="md"
								onClick={() => {
									setAppendDraft(undefined)
									setError('')
								}}
							>
								Cancel
							</Button>
							<Button type="submit" variant="primary" size="sm">
								Add {appendDraft.axis}
							</Button>
						</div>
					</form>
				</ModalDialog>
			)}
			{renameDraft && (
				<ModalDialog
					label="Rename sheet"
					onClose={() => {
						if (!renaming) setRenameDraft(undefined)
					}}
					width={380}
				>
					<h2
						{...css({
							'--margin': `0 0 calc(${spacing.xs} * 12 / 4)`,
							'--font-size': '1rem',
						})}
					>
						Rename sheet
					</h2>
					<form
						onSubmit={(event) => {
							event.preventDefault()
							void renameSheet()
						}}
					>
						<Input
							aria-label="Sheet name"
							onFocus={(event) => event.currentTarget.select()}
							value={renameDraft.name}
							maxLength={100}
							{...css({
								'--width': '100%',
								'--box-sizing': 'border-box',
							})}
							onChange={(event) =>
								setRenameDraft({
									...renameDraft,
									name: event.currentTarget.value,
								})
							}
						/>
						{error && <p role="alert">{error}</p>}
						<div
							{...css({
								'--display': 'flex',
								'--justify-content': 'end',
								'--gap': spacing.sm,
								'--margin-top': `calc(${spacing.xs} * 12 / 4)`,
							})}
						>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={renaming}
								onClick={() => setRenameDraft(undefined)}
							>
								Cancel
							</Button>
							<Button
								type="submit"
								variant="ghost"
								size="sm"
								disabled={renaming || !renameDraft.name.trim()}
							>
								Rename
							</Button>
						</div>
					</form>
				</ModalDialog>
			)}
			{statsColumnIndex >= 0 && (
				<WorkbookColumnStats
					label={columnLabel(statsColumnIndex)}
					values={statsKeys.map((key) => ({
						text: display(key),
						number: cellNumber(key),
					}))}
					suggestions={
						props.onCellsChange || statsOutliers.length
							? statsSuggestions
							: undefined
					}
					finalFocus={statsFinalFocus}
					error={error}
					onPrevious={
						statsColumnIndex > 0
							? () => setStatsColumn(sheet.columns[statsColumnIndex - 1])
							: undefined
					}
					onNext={
						statsColumnIndex + 1 < sheet.columns.length
							? () => setStatsColumn(sheet.columns[statsColumnIndex + 1])
							: undefined
					}
					onClose={() => {
						statsFinalFocus.current = null
						setStatsColumn(undefined)
					}}
				/>
			)}
			{linkDraft && (
				<ModalDialog
					label={'Link on ' + linkDraft.address}
					onClose={() => setLinkDraft(undefined)}
					width={440}
				>
					<h2
						{...css({
							'--margin': `0 0 calc(${spacing.xs} * 12 / 4)`,
							'--font-size': '1rem',
						})}
					>
						Link on {linkDraft.address}
					</h2>
					<form
						onSubmit={(event) => {
							event.preventDefault()
							saveCellLink()
						}}
					>
						<Input
							type="text"
							inputMode={props.workbookHref ? 'text' : 'url'}
							aria-label="Link destination"
							placeholder={
								props.workbookHref ? 'URL, A1:B2, or a named range' : 'https://'
							}
							maxLength={2048}
							value={linkDraft.url}
							{...css({
								'--width': '100%',
								'--box-sizing': 'border-box',
							})}
							onChange={(event) =>
								setLinkDraft({ ...linkDraft, url: event.currentTarget.value })
							}
						/>
						{error && <p role="alert">{error}</p>}
						<div
							{...css({
								'--display': 'flex',
								'--justify-content': 'end',
								'--gap': spacing.sm,
								'--margin-top': `calc(${spacing.xs} * 12 / 4)`,
							})}
						>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={() => setLinkDraft(undefined)}
							>
								Cancel
							</Button>
							<Button type="submit" variant="ghost" size="sm">
								{!linkDraft.url.trim() && sheet.cells[linkDraft.key]?.link
									? 'Remove link'
									: 'Save link'}
							</Button>
						</div>
					</form>
				</ModalDialog>
			)}
			{multilineDraft && (
				<ModalDialog
					label={'Edit cell ' + multilineDraft.address}
					onClose={() => setMultilineDraft(undefined)}
					width={460}
				>
					<h2
						{...css({
							'--margin': `0 0 calc(${spacing.xs} * 12 / 4)`,
							'--font-size': '1rem',
						})}
					>
						Edit cell {multilineDraft.address}
					</h2>
					<form
						onSubmit={(event) => {
							event.preventDefault()
							if (
								writeCells(multilineDraft.sheetId, [
									{
										key: multilineDraft.key,
										input: multilineDraft.input,
										wrap: multilineDraft.input.includes('\n')
											? true
											: undefined,
									},
								])
							)
								setMultilineDraft(undefined)
						}}
					>
						<Textarea
							ref={focusMultilineInput}
							aria-label="Cell text"
							value={multilineDraft.input}
							rows={6}
							{...css({
								'--width': '100%',
								'--resize': 'vertical',
								'--box-sizing': 'border-box',
							})}
							onChange={(event) =>
								setMultilineDraft({
									...multilineDraft,
									input: event.currentTarget.value,
								})
							}
						/>
						{error && <p role="alert">{error}</p>}
						<div
							{...css({
								'--display': 'flex',
								'--justify-content': 'end',
								'--gap': spacing.sm,
								'--margin-top': `calc(${spacing.xs} * 12 / 4)`,
							})}
						>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={() => setMultilineDraft(undefined)}
							>
								Cancel
							</Button>
							<Button type="submit" variant="ghost" size="sm">
								Save cell
							</Button>
						</div>
					</form>
				</ModalDialog>
			)}
			{cellDateDraft && (
				<ModalDialog
					label={'Date in ' + cellDateDraft.address}
					onClose={() => setCellDateDraft(undefined)}
					width={320}
				>
					<form
						onSubmit={(event) => {
							event.preventDefault()
							saveCellDate()
						}}
					>
						<label
							{...css({
								'--display': 'grid',
								'--gap': `calc(${spacing.xs} * 6 / 4)`,
							})}
						>
							Date
							<Input
								type="date"
								required
								value={cellDateDraft.value}
								onChange={(event) =>
									setCellDateDraft({
										...cellDateDraft,
										value: event.currentTarget.value,
									})
								}
							/>
						</label>
						{error && <p role="alert">{error}</p>}
						<div
							{...css({
								'--display': 'flex',
								'--justify-content': 'end',
								'--gap': spacing.sm,
								'--margin-top': `calc(${spacing.xs} * 12 / 4)`,
							})}
						>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={() => setCellDateDraft(undefined)}
							>
								Cancel
							</Button>
							<Button
								type="submit"
								variant="primary"
								size="sm"
								disabled={
									parseWorkbookFilterDate(cellDateDraft.value) === undefined
								}
							>
								Apply
							</Button>
						</div>
					</form>
				</ModalDialog>
			)}
			{noteDraft && (
				<ModalDialog
					label={'Note on ' + noteDraft.address}
					onClose={() => setNoteDraft(undefined)}
					width={440}
				>
					<h2
						{...css({
							'--margin': `0 0 calc(${spacing.xs} * 12 / 4)`,
							'--font-size': '1rem',
						})}
					>
						Note on {noteDraft.address}
					</h2>
					{props.onCellsChange ? (
						<form
							onSubmit={(event) => {
								event.preventDefault()
								if (
									writeCells(noteDraft.sheetId, [
										{ key: noteDraft.key, note: noteDraft.text || null },
									])
								)
									setNoteDraft(undefined)
							}}
						>
							<Textarea
								aria-label="Cell note"
								value={noteDraft.text}
								maxLength={workbookNoteMaxLength}
								rows={5}
								{...css({
									'--width': '100%',
									'--resize': 'vertical',
									'--box-sizing': 'border-box',
								})}
								onChange={(event) =>
									setNoteDraft({
										...noteDraft,
										text: event.currentTarget.value,
									})
								}
							/>
							{error && <p role="alert">{error}</p>}
							<div
								{...css({
									'--display': 'flex',
									'--justify-content': 'end',
									'--gap': spacing.sm,
									'--margin-top': `calc(${spacing.xs} * 12 / 4)`,
								})}
							>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									onClick={() => setNoteDraft(undefined)}
								>
									Cancel
								</Button>
								<Button type="submit" variant="ghost" size="sm">
									Save note
								</Button>
							</div>
						</form>
					) : (
						<p
							{...css({
								'--margin': 0,
								'--white-space': 'pre-wrap',
								'--overflow-wrap': 'anywhere',
							})}
						>
							{noteDraft.text}
						</p>
					)}
				</ModalDialog>
			)}
			{importRangeDraft && (
				<ModalDialog
					label="Import data"
					onClose={() => {
						setImportRangeDraft(undefined)
						setError('')
					}}
					width={420}
				>
					<form
						{...css({
							'--display': 'grid',
							'--gap': `calc(${spacing.xs} * 12 / 4)`,
						})}
						onSubmit={(event) => {
							event.preventDefault()
							importData()
						}}
					>
						<h2
							{...css({
								'--margin': 0,
								'--font-size': '1rem',
								'--overflow-wrap': 'anywhere',
							})}
						>
							{importRangeDraft.name}
						</h2>
						{importRangeDraft.placement !== 'new-sheet' && (
							<p
								{...css({
									'--margin': 0,
									'--color': colors.textMuted,
									'--font-size': '0.875rem',
								})}
							>
								Destination: {importRangeDraft.sheetName}
								{importRangeDraft.placement === 'cell'
									? ' · ' + importRangeDraft.address
									: ''}
							</p>
						)}
						<Combobox
							id={importPlacementId}
							label="Placement"
							selectOnly
							options={[
								...(props.onAddSheets
									? [{ id: 'new-sheet', label: 'New sheet' }]
									: []),
								...(props.onImportData
									? [
											{ id: 'cell', label: 'At selected cell' },
											{ id: 'append', label: 'Below existing data' },
											{ id: 'replace', label: 'Replace sheet contents' },
										]
									: []),
							]}
							value={importRangeDraft.placement}
							onChange={(placement) => {
								if (
									placement === 'cell' ||
									placement === 'append' ||
									placement === 'replace' ||
									placement === 'new-sheet'
								) {
									setError('')
									setImportRangeDraft({ ...importRangeDraft, placement })
								}
							}}
						/>
						{importRangeDraft.placement === 'replace' && (
							<p
								{...css({
									'--margin': 0,
									'--color': colors.textMuted,
									'--font-size': '0.875rem',
								})}
							>
								Clears this sheet’s values and formulas, then imports from A1.
								Formatting and notes stay in place.
							</p>
						)}
						<Combobox
							id={importSeparatorId}
							label="Separator"
							selectOnly
							options={[...importSeparators]}
							value={importRangeDraft.separator}
							onChange={(value) => {
								const option = importSeparators.find(({ id }) => id === value)
								if (option) {
									setError('')
									setImportRangeDraft({
										...importRangeDraft,
										separator: option.id,
									})
								}
							}}
						/>
						{importRangeDraft.separator === 'custom' && (
							<label {...css({ '--display': 'grid', '--gap': spacing.xs })}>
								Custom separator
								<Input
									value={importRangeDraft.customSeparator}
									onChange={(event) =>
										setImportRangeDraft({
											...importRangeDraft,
											customSeparator: event.currentTarget.value,
										})
									}
								/>
							</label>
						)}
						<label
							{...css({
								'--display': 'flex',
								'--gap': spacing.sm,
								'--align-items': 'center',
							})}
						>
							<Checkbox
								checked={importRangeDraft.plainText}
								onChange={(event) =>
									setImportRangeDraft({
										...importRangeDraft,
										plainText: event.currentTarget.checked,
									})
								}
							/>
							Import as plain text
						</label>
						{importPreview?.rows && (
							<div
								{...css({
									'--display': 'grid',
									'--min-width': '0',
									'--gap': `calc(${spacing.xs} * 5 / 4)`,
								})}
							>
								<div
									{...css({
										'--color': colors.textMuted,
										'--font-size': '0.75rem',
									})}
								>
									{importPreview.rows.length}{' '}
									{importPreview.rows.length === 1 ? 'row' : 'rows'} ·{' '}
									{importPreview.columns}{' '}
									{importPreview.columns === 1 ? 'column' : 'columns'}
								</div>
								<div
									{...css({
										'--overflow': 'auto',
										'--border': `1px solid ${colors.borderSubtle}`,
										'--border-radius': '6px',
									})}
								>
									<Table
										aria-label="Data preview"
										{...css({
											'--min-width': '100%',
											'--border-collapse': 'collapse',
											'--font-size': '0.75rem',
											'--{&_td}_border-bottom': `1px solid ${colors.borderSubtle}`,
											'--{&_td}_border-inline-end': `1px solid ${colors.borderSubtle}`,
											'--{&_td}_padding': `${spacing.xs} ${spacing.sm}`,
											'--{&_td}_min-width': '5ch',
											'--{&_td}_max-width': '20ch',
											'--{&_td}_overflow': 'hidden',
											'--{&_td}_text-overflow': 'ellipsis',
											'--{&_td}_white-space': 'nowrap',
											'--{&_tr:last-child_td}_border-bottom': '0',
											'--{&_td:last-child}_border-inline-end': '0',
										})}
									>
										<tbody>
											{importPreview.rows.slice(0, 5).map((row, rowIndex) => (
												<tr key={rowIndex}>
													{Array.from(
														{ length: Math.min(importPreview.columns, 6) },
														(_, column) => (
															<td key={column} title={row[column]}>
																{row[column]}
															</td>
														),
													)}
												</tr>
											))}
										</tbody>
									</Table>
								</div>
							</div>
						)}
						{(importPreview?.error || error) && (
							<p role="alert" {...css({ '--margin': 0 })}>
								{importPreview?.error ?? error}
							</p>
						)}
						<div
							{...css({
								'--display': 'flex',
								'--justify-content': 'end',
								'--gap': spacing.sm,
							})}
						>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={() => {
									setImportRangeDraft(undefined)
									setError('')
								}}
							>
								Cancel
							</Button>
							<Button
								type="submit"
								variant="primary"
								size="sm"
								disabled={!importPreview?.rows}
							>
								Import data
							</Button>
						</div>
					</form>
				</ModalDialog>
			)}
			{splitText && (
				<ModalDialog
					label="Split text to columns"
					onClose={() => setSplitText(false)}
					width={380}
				>
					<h2
						{...css({
							'--margin': `0 0 calc(${spacing.xs} * 12 / 4)`,
							'--font-size': '1rem',
						})}
					>
						Split text to columns
					</h2>
					<div
						role="group"
						aria-label="Separator"
						{...css({
							'--display': 'flex',
							'--flex-wrap': 'wrap',
							'--gap': spacing.sm,
						})}
					>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onClick={() => splitTextToColumns()}
						>
							Detect automatically
						</Button>
						{(
							[
								[',', 'Comma'],
								[';', 'Semicolon'],
								['\t', 'Tab'],
								[' ', 'Space'],
							] as const
						).map(([delimiter, label]) => (
							<Button
								key={delimiter}
								type="button"
								variant="ghost"
								size="sm"
								onClick={() => splitTextToColumns(delimiter)}
							>
								{label}
							</Button>
						))}
					</div>
					<form
						{...css({
							'--display': 'flex',
							'--align-items': 'end',
							'--gap': spacing.sm,
							'--margin-top': `calc(${spacing.xs} * 12 / 4)`,
						})}
						onSubmit={(event) => {
							event.preventDefault()
							splitTextToColumns(customSeparator)
						}}
					>
						<label
							{...css({
								'--display': 'grid',
								'--gap': spacing.xs,
								'--flex': 1,
								'--min-width': '0',
							})}
						>
							Custom separator
							<Input
								{...css({ '--width': '100%' })}
								value={customSeparator}
								onChange={(event) =>
									setCustomSeparator(event.currentTarget.value)
								}
							/>
						</label>
						<Button
							type="submit"
							variant="primary"
							size="sm"
							disabled={
								[...customSeparator].length !== 1 ||
								/["\r\n]/.test(customSeparator)
							}
						>
							Split
						</Button>
					</form>
					{separatorError && (
						<p role="alert" {...css({ '--margin': `${spacing.sm} 0 0` })}>
							{separatorError}
						</p>
					)}
				</ModalDialog>
			)}
			{advancedSort && selection && (
				<WorkbookSortDialog
					returnFocus={sortButton}
					address={address}
					columns={sheet.columns
						.slice(selection.left, selection.right + 1)
						.map((column, index) => ({
							id: column,
							label: 'Column ' + columnLabel(selection.left + index),
						}))}
					headerLabel={(column) =>
						display(sheet.rows[selection.top] + ':' + column)
					}
					onClose={() => setAdvancedSort(false)}
					onSort={(options) => {
						setAdvancedSort(false)
						void sortSelection(options)
					}}
				/>
			)}
			{pivotDraft && (
				<WorkbookPivotDialog
					key={pivotDraft.id}
					title={`Pivot · ${conditionAddress(pivotDraft)}`}
					address={conditionAddress(pivotDraft)}
					sheet={sheet}
					pivot={pivotDraft}
					cellDate={cellDate}
					display={display}
					cellNumber={cellNumber}
					editing={Boolean(
						sheet.pivots?.some((item) => item.id === pivotDraft.id),
					)}
					onClose={() => setPivotDraft(undefined)}
					onDetails={
						props.onAddSheets
							? (rows) => {
									addSheets([
										workbookSheetFromRows(rows, 'Pivot details', {
											formulaLikeText: true,
										}),
									])
									setPivotDraft(undefined)
								}
							: undefined
					}
					onResults={
						props.onAddSheets
							? (rows) => {
									addSheets([workbookSheetFromRows(rows, 'Pivot results')])
									setPivotDraft(undefined)
								}
							: undefined
					}
					onRemove={
						props.onPivotChange
							? () => {
									props.onPivotChange?.(sheet.id, pivotDraft.id, null)
									setPivotDraft(undefined)
								}
							: undefined
					}
					onSave={
						props.onPivotChange
							? (pivot) => {
									try {
										props.onPivotChange?.(sheet.id, pivot.id, pivot)
										setError('')
									} catch (error) {
										setError(
											error instanceof Error
												? error.message
												: 'Could not save the pivot.',
										)
									}
									setPivotDraft(undefined)
								}
							: undefined
					}
				/>
			)}
			{activeChart && (
				<WorkbookChartView
					sheet={sheet}
					key={activeChart.id}
					chart={activeChart}
					onEdit={
						props.onChartChange
							? (chart) => props.onChartChange?.(sheet.id, chart.id, chart)
							: undefined
					}
					display={display}
					cellNumber={cellNumber}
					onClose={() => setActiveChartId(undefined)}
					placementAction={
						props.onChartChange &&
						activeRowId &&
						activeColumnId &&
						placedCharts.get(activeKey ?? '')?.id !== activeChart.id
							? {
									label:
										(activeChart.placement
											? 'Move chart to '
											: 'Place chart at ') +
										formatAddress(activeRow, activeColumn),
									run: () =>
										placeChart(activeChart, {
											...activeChart.placement,
											row: activeRowId,
											column: activeColumnId,
										}),
								}
							: undefined
					}
					onUnpin={
						props.onChartChange && activeChart.placement
							? () => placeChart(activeChart)
							: undefined
					}
					onRemove={
						props.onChartChange
							? () => {
									props.onChartChange?.(sheet.id, activeChart.id, null)
									setActiveChartId(undefined)
								}
							: undefined
					}
				/>
			)}
		</Tabs>
	)
}
