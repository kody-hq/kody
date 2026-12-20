import { css } from '@tokenami/css'
import { Button } from '../components/button.tsx'
import { Checkbox } from '../components/choice-controls.tsx'
import { Input } from '../components/input.tsx'
import { useId, useMemo, useRef, useState } from 'react'

import { spacing, colors } from '#universal/styles/tokens.ts'
import {
	workbookPrintDocument,
	workbookPrintMargins,
	workbookPrintMarginFields,
	workbookPrintPapers,
	type WorkbookPrintRange,
	type WorkbookPrintConditionalStyles,
	type WorkbookPrintSettings,
} from '#universal/workbook-print.ts'
import type { WorkbookSparkline } from '#universal/workbook-sparkline.ts'
import {
	resolveWorkbookMerges,
	type WorkspaceWorkbook,
} from '#universal/workspace-workbook.ts'
import { Combobox } from '../components/combobox.tsx'
import { ModalDialog } from '../components/modal-dialog.tsx'

type Sheet = WorkspaceWorkbook['sheets'][number]
type Scope = 'sheet' | 'selection' | 'workbook'
const scopes = [
	{ id: 'sheet', label: 'Current sheet' },
	{ id: 'selection', label: 'Selected cells' },
	{ id: 'workbook', label: 'Workbook' },
]
const orientations = [
	{ id: 'portrait', label: 'Portrait' },
	{ id: 'landscape', label: 'Landscape' },
]
const paperSizes = [
	...Object.entries(workbookPrintPapers).map(([id, { label }]) => ({
		id,
		label,
	})),
	{ id: 'custom', label: 'Custom size' },
]
const paperSides = [
	['width', 'Paper width (mm)'],
	['height', 'Paper height (mm)'],
] as const
const margins = [
	{ id: 'narrow', label: 'Narrow' },
	{ id: 'normal', label: 'Normal' },
	{ id: 'wide', label: 'Wide' },
	{ id: 'custom', label: 'Custom' },
]

const marginSides = [
	['top', 'Top margin (mm)'],
	['right', 'Right margin (mm)'],
	['bottom', 'Bottom margin (mm)'],
	['left', 'Left margin (mm)'],
] as const
const horizontalAlignments = [
	{ id: 'left', label: 'Left' },
	{ id: 'center', label: 'Center' },
	{ id: 'right', label: 'Right' },
]
const scales = [
	{ id: 'fit-width', label: 'Fit to width' },
	{ id: 'fit-page', label: 'Fit to page' },
	{ id: 'actual-size', label: 'Actual size' },
	{ id: 'custom', label: 'Custom percentage' },
]

function readPrintBreaks(input: string, axis: 'row' | 'column', count: number) {
	const indexes: Array<number> = []
	for (const token of input.trim().split(/[\s,]+/)) {
		if (!token) continue
		const index =
			axis === 'row'
				? /^[1-9]\d*$/.test(token)
					? Number(token) - 1
					: -1
				: /^[a-z]{1,3}$/i.test(token)
					? [...token.toUpperCase()].reduce(
							(index, letter) => index * 26 + letter.charCodeAt(0) - 64,
							0,
						) - 1
					: -1
		if (index < 0 || index >= count) return
		indexes.push(index)
	}
	return indexes
}

function fitPrintPages(document: Document) {
	for (const section of document.querySelectorAll<HTMLElement>(
		'section[data-fit-width][data-fit-height]',
	)) {
		const width = Number(section.dataset.fitWidth)
		const height = Number(section.dataset.fitHeight)
		const table = section.querySelector('table')
		section.style.zoom = '1'
		// Lay out at paper width before measuring wrapped cells and the sheet title.
		const naturalWidth = Math.max(
			width,
			table?.getBoundingClientRect().width ?? 0,
		)
		section.style.width = naturalWidth + 'px'
		const naturalHeight = section.getBoundingClientRect().height
		let zoom = Math.min(
			1,
			(width - 0.5) / naturalWidth,
			(height - 0.5) / Math.max(1, naturalHeight),
		)
		// Let the section fill the page after scaling so alignment uses the full width.
		section.style.width = ''
		// Chromium rounds text and row metrics after applying zoom.
		for (let pass = 0; pass < 4; pass++) {
			section.style.zoom = String(Math.max(0.001, zoom))
			const renderedHeight = section.getBoundingClientRect().height
			if (renderedHeight <= height - 0.5) break
			zoom *= (height - 0.5) / renderedHeight
		}
	}
}

export function WorkbookPrintDialog(props: {
	name: string
	workbook: WorkspaceWorkbook
	sheet: Sheet
	selection?: WorkbookPrintRange
	filters: ReadonlyMap<string, { rows: ReadonlySet<number> }>
	display: (sheet: Sheet, key: string) => string
	textColor?: (sheet: Sheet, key: string) => string | undefined
	sparkline?: (sheet: Sheet, key: string) => WorkbookSparkline | undefined
	conditionalStyles?: WorkbookPrintConditionalStyles
	onClose: () => void
}) {
	const id = useId()
	const frame = useRef<HTMLIFrameElement>(null)
	const [scope, setScope] = useState<Scope>(
		props.selection ? 'selection' : 'sheet',
	)
	const [settings, setSettings] = useState<WorkbookPrintSettings>({
		orientation: 'portrait',
		paper: 'letter',
		scale: 'fit-width',
		margin: 'normal',
		gridlines: true,
		headings: false,
	})
	const [scaleDraft, setScaleDraft] = useState('100')
	const scalePercent = Number(scaleDraft)
	const validScale =
		settings.scale !== 'custom' ||
		(Number.isFinite(scalePercent) && scalePercent >= 10 && scalePercent <= 200)
	const [customPaper, setCustomPaper] = useState(false)
	const [paperDraft, setPaperDraft] = useState({
		width: '215.9',
		height: '279.4',
	})
	const customWidth = Number(paperDraft.width)
	const customHeight = Number(paperDraft.height)
	const validPaper =
		!customPaper ||
		(Number.isFinite(customWidth) &&
			customWidth > 0 &&
			Number.isFinite(customHeight) &&
			customHeight > 0)
	const [custom, setCustom] = useState(false)
	const [marginDraft, setMarginDraft] = useState({
		top: '12',
		right: '12',
		bottom: '12',
		left: '12',
	})
	const [short, long] =
		customPaper && validPaper
			? ([customWidth, customHeight] as const)
			: workbookPrintPapers[settings.paper].dimensions
	const [width, height] =
		settings.orientation === 'portrait' ? [short, long] : [long, short]
	const numericMargins = {
		top: Number(marginDraft.top),
		right: Number(marginDraft.right),
		bottom: Number(marginDraft.bottom),
		left: Number(marginDraft.left),
	}
	const presetMargin = workbookPrintMargins[settings.margin ?? 'normal']
	const validMargins = custom
		? marginSides.every(
				([side]) =>
					marginDraft[side].trim() &&
					Number.isFinite(numericMargins[side]) &&
					numericMargins[side] >= 0,
			) &&
			numericMargins.top + numericMargins.bottom < height &&
			numericMargins.left + numericMargins.right < width
		: presetMargin * 2 < height && presetMargin * 2 < width
	const customMargins = custom && validMargins ? numericMargins : undefined
	const { top, right, bottom, left } = customMargins ?? {}

	const [breakRows, setBreakRows] = useState('')
	const [breakColumns, setBreakColumns] = useState('')
	const printBreaks = useMemo(() => {
		const rows = readPrintBreaks(breakRows, 'row', props.sheet.rows.length)
		const columns = readPrintBreaks(
			breakColumns,
			'column',
			props.sheet.columns.length,
		)
		if (!rows || !columns)
			return { error: 'Enter row numbers and column letters from this sheet.' }
		if (!rows.length && !columns.length) return {}
		const selection = scope === 'selection' ? props.selection : undefined
		for (const merge of new Set(resolveWorkbookMerges(props.sheet).values())) {
			if (
				selection &&
				(merge.top < selection.top ||
					merge.bottom > selection.bottom ||
					merge.left < selection.left ||
					merge.right > selection.right)
			)
				continue
			if (
				rows.some((row) => row > merge.top && row <= merge.bottom) ||
				columns.some((column) => column > merge.left && column <= merge.right)
			)
				return { error: 'Move the page breaks outside merged cells.' }
		}
		return { breaks: { rows, columns } }
	}, [breakRows, breakColumns, props.sheet, props.selection, scope])

	const [loaded, setLoaded] = useState<string>()
	const [error, setError] = useState('')
	const source = useMemo(() => {
		const sheets =
			scope === 'workbook'
				? props.workbook.sheets.filter((sheet) => !sheet.hidden)
				: [props.sheet]
		return workbookPrintDocument(
			sheets.map((sheet) => ({
				sheet,
				range: scope === 'selection' ? props.selection : undefined,
				filteredRows: props.filters.get(sheet.id)?.rows,
				breaks: sheet.id === props.sheet.id ? printBreaks.breaks : undefined,
			})),
			{
				...settings,
				scalePercent: validScale ? scalePercent : undefined,
				customPaper:
					customPaper && validPaper
						? { width: customWidth, height: customHeight }
						: undefined,
				customMargins:
					top !== undefined &&
					right !== undefined &&
					bottom !== undefined &&
					left !== undefined
						? { top, right, bottom, left }
						: undefined,
			},
			props.display,
			props.name,
			props.textColor,
			props.sparkline,
			props.conditionalStyles,
		)
	}, [
		scope,
		settings,
		scalePercent,
		validScale,
		customPaper,
		validPaper,
		printBreaks,
		customWidth,
		customHeight,
		top,
		right,
		bottom,
		left,
		props.workbook,
		props.sheet,
		props.selection,
		props.filters,
		props.display,
		props.name,
		props.textColor,
		props.sparkline,
		props.conditionalStyles,
	])
	const ready =
		loaded === source &&
		validScale &&
		validPaper &&
		validMargins &&
		!printBreaks.error
	function print() {
		if (!ready) return
		try {
			const preview = frame.current?.contentWindow
			if (!preview) throw new Error()
			preview.focus()
			preview.print()
			setError('')
		} catch {
			setError('Could not open the browser print dialog.')
		}
	}
	return (
		<ModalDialog label="Print spreadsheet" onClose={props.onClose} width={920}>
			<div
				{...css({
					'--display': 'grid',
					'--gap': `calc(${spacing.xs} * 12 / 4)`,
				})}
			>
				<h2 {...css({ '--margin': 0, '--font-size': '1rem' })}>
					Print spreadsheet
				</h2>
				<div
					{...css({
						'--display': 'grid',
						'--gap': spacing.sm,
						'--grid-template-columns': 'repeat(auto-fit, minmax(140px, 1fr))',
					})}
				>
					<Combobox
						id={id + '-scope'}
						label="Print range"
						selectOnly
						options={scopes.filter(
							({ id }) => id !== 'selection' || props.selection,
						)}
						value={scope}
						onChange={(scope) => {
							if (
								scope === 'sheet' ||
								scope === 'selection' ||
								scope === 'workbook'
							)
								setScope(scope)
						}}
					/>
					<Combobox
						id={id + '-orientation'}
						label="Orientation"
						selectOnly
						options={orientations}
						value={settings.orientation}
						onChange={(orientation) => {
							if (orientation === 'portrait' || orientation === 'landscape')
								setSettings({ ...settings, orientation })
						}}
					/>
					<Combobox
						id={id + '-paper'}
						label="Paper size"
						selectOnly
						options={paperSizes}
						value={customPaper ? 'custom' : settings.paper}
						onChange={(paper) => {
							if (paper === 'custom') {
								setCustomPaper(true)
								return
							}
							if (Object.hasOwn(workbookPrintPapers, paper)) {
								setCustomPaper(false)
								setSettings({
									...settings,
									paper: paper as WorkbookPrintSettings['paper'],
								})
							}
						}}
					/>
					<Combobox
						id={id + '-scale'}
						label="Scale"
						selectOnly
						options={scales}
						value={settings.scale ?? 'fit-width'}
						onChange={(scale) => {
							if (
								scale === 'fit-width' ||
								scale === 'fit-page' ||
								scale === 'actual-size' ||
								scale === 'custom'
							)
								setSettings((current) => ({ ...current, scale }))
						}}
					/>
					<Combobox
						id={id + '-alignment'}
						label="Horizontal alignment"
						selectOnly
						options={horizontalAlignments}
						value={settings.horizontalAlignment ?? 'left'}
						onChange={(horizontalAlignment) => {
							if (
								horizontalAlignment === 'left' ||
								horizontalAlignment === 'center' ||
								horizontalAlignment === 'right'
							)
								setSettings((current) => ({ ...current, horizontalAlignment }))
						}}
					/>
					<Combobox
						id={id + '-margins'}
						label="Margins"
						selectOnly
						options={margins}
						value={custom ? 'custom' : (settings.margin ?? 'normal')}
						onChange={(margin) => {
							if (margin === 'custom') {
								setCustom(true)
								return
							}
							if (Object.hasOwn(workbookPrintMargins, margin)) {
								setCustom(false)
								setSettings({
									...settings,
									margin: margin as WorkbookPrintSettings['margin'],
								})
							}
						}}
					/>
				</div>
				{settings.scale === 'custom' && (
					<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
						<label
							{...css({
								'--display': 'grid',
								'--gap': spacing.xs,
								'--max-width': '180px',
							})}
						>
							Scale (%)
							<Input
								type="number"
								min={10}
								max={200}
								step="any"
								value={scaleDraft}
								aria-invalid={!validScale}
								onChange={(event) => setScaleDraft(event.currentTarget.value)}
							/>
						</label>
						{!validScale && (
							<p role="alert" {...css({ '--margin': 0 })}>
								Enter a scale from 10% to 200%.
							</p>
						)}
					</div>
				)}
				{customPaper && (
					<div
						{...css({
							'--display': 'grid',
							'--gap': spacing.sm,
							'--grid-template-columns': 'repeat(auto-fit, minmax(120px, 1fr))',
						})}
					>
						{paperSides.map(([side, label]) => (
							<label
								key={side}
								{...css({ '--display': 'grid', '--gap': spacing.xs })}
							>
								{label}
								<Input
									type="number"
									step="any"
									value={paperDraft[side]}
									onChange={(event) =>
										setPaperDraft({
											...paperDraft,
											[side]: event.currentTarget.value,
										})
									}
								/>
							</label>
						))}
						{!validPaper && (
							<p
								role="alert"
								{...css({ '--grid-column': '1 / -1', '--margin': 0 })}
							>
								Enter a width and height greater than zero.
							</p>
						)}
					</div>
				)}
				{!custom && validPaper && !validMargins && (
					<p role="alert" {...css({ '--margin': 0 })}>
						Choose smaller margins or a larger paper size.
					</p>
				)}
				{custom && (
					<div
						{...css({
							'--display': 'grid',
							'--gap': spacing.sm,
							'--grid-template-columns': 'repeat(auto-fit, minmax(120px, 1fr))',
						})}
					>
						{marginSides.map(([side, label]) => (
							<label
								key={side}
								{...css({ '--display': 'grid', '--gap': spacing.xs })}
							>
								{label}
								<Input
									type="number"
									min={0}
									step="any"
									value={marginDraft[side]}
									onChange={(event) =>
										setMarginDraft({
											...marginDraft,
											[side]: event.currentTarget.value,
										})
									}
								/>
							</label>
						))}
						{!validMargins && (
							<p
								role="alert"
								{...css({ '--grid-column': '1 / -1', '--margin': 0 })}
							>
								Enter nonnegative margins that leave room on the page.
							</p>
						)}
					</div>
				)}
				<div
					{...css({
						'--display': 'flex',
						'--flex-wrap': 'wrap',
						'--gap': spacing.md,
					})}
				>
					<label
						{...css({
							'--display': 'flex',
							'--align-items': 'center',
							'--gap': `calc(${spacing.xs} * 6 / 4)`,
						})}
					>
						<Checkbox
							{...css({ '--accent-color': colors.primary })}
							checked={settings.gridlines}
							onChange={(event) =>
								setSettings({
									...settings,
									gridlines: event.currentTarget.checked,
								})
							}
						/>
						Show gridlines
					</label>
					<label
						{...css({
							'--display': 'flex',
							'--align-items': 'center',
							'--gap': `calc(${spacing.xs} * 6 / 4)`,
						})}
					>
						<Checkbox
							{...css({ '--accent-color': colors.primary })}
							checked={settings.sheetTitles !== false}
							onChange={(event) =>
								setSettings({
									...settings,
									sheetTitles: event.currentTarget.checked,
								})
							}
						/>
						Show sheet titles
					</label>
					<label
						{...css({
							'--display': 'flex',
							'--align-items': 'center',
							'--gap': `calc(${spacing.xs} * 6 / 4)`,
						})}
					>
						<Checkbox
							{...css({ '--accent-color': colors.primary })}
							checked={settings.headings}
							onChange={(event) =>
								setSettings({
									...settings,
									headings: event.currentTarget.checked,
								})
							}
						/>
						Show row and column headings
					</label>
					{(scope === 'workbook'
						? props.workbook.sheets.some(
								(sheet) => !sheet.hidden && sheet.frozenRow,
							)
						: props.sheet.frozenRow) && (
						<label
							{...css({
								'--display': 'flex',
								'--align-items': 'center',
								'--gap': `calc(${spacing.xs} * 6 / 4)`,
							})}
						>
							<Checkbox
								{...css({ '--accent-color': colors.primary })}
								checked={Boolean(settings.repeatFrozenRows)}
								onChange={(event) =>
									setSettings({
										...settings,
										repeatFrozenRows: event.currentTarget.checked,
									})
								}
							/>
							Repeat frozen rows
						</label>
					)}
					{(scope === 'workbook'
						? props.workbook.sheets.some(
								(sheet) => !sheet.hidden && sheet.frozenColumn,
							)
						: props.sheet.frozenColumn) && (
						<label
							{...css({
								'--display': 'flex',
								'--align-items': 'center',
								'--gap': `calc(${spacing.xs} * 6 / 4)`,
							})}
						>
							<Checkbox
								{...css({ '--accent-color': colors.primary })}
								checked={Boolean(settings.repeatFrozenColumns)}
								onChange={(event) =>
									setSettings({
										...settings,
										repeatFrozenColumns: event.currentTarget.checked,
									})
								}
							/>
							Repeat frozen columns
						</label>
					)}
				</div>
				<details>
					<summary {...css({ '--cursor': 'pointer' })}>
						Custom page breaks
					</summary>
					<div
						{...css({
							'--display': 'grid',
							'--gap': spacing.sm,
							'--margin-top': spacing.sm,
							'--grid-template-columns': 'repeat(auto-fit, minmax(160px, 1fr))',
						})}
					>
						{scope === 'workbook' && (
							<p
								{...css({
									'--grid-column': '1 / -1',
									'--margin': 0,
									'--color': colors.textMuted,
								})}
							>
								Page breaks for {props.sheet.name}
							</p>
						)}
						<label {...css({ '--display': 'grid', '--gap': spacing.xs })}>
							Break before rows
							<Input
								placeholder="10, 20"
								value={breakRows}
								onChange={(event) => setBreakRows(event.currentTarget.value)}
							/>
						</label>
						<label {...css({ '--display': 'grid', '--gap': spacing.xs })}>
							Break before columns
							<Input
								placeholder="D, H"
								value={breakColumns}
								onChange={(event) => setBreakColumns(event.currentTarget.value)}
							/>
						</label>
						{printBreaks.error && (
							<p
								role="alert"
								{...css({ '--grid-column': '1 / -1', '--margin': 0 })}
							>
								{printBreaks.error}
							</p>
						)}
					</div>
				</details>
				<fieldset
					{...css({
						'--border': '0',
						'--padding': 0,
						'--margin': 0,
						'--display': 'flex',
						'--flex-wrap': 'wrap',
						'--gap': spacing.md,
					})}
				>
					<legend {...css({ '--padding': 0, '--margin-bottom': spacing.xs })}>
						Printed headers and footers
					</legend>
					{(
						[
							['workbookTitle', 'Workbook name'],
							['sheetHeader', 'Sheet name'],
							['pageNumbers', 'Page numbers'],
							['printDate', 'Date'],
						] as const
					).map(([key, label]) => (
						<label
							key={key}
							{...css({
								'--display': 'flex',
								'--align-items': 'center',
								'--gap': `calc(${spacing.xs} * 6 / 4)`,
							})}
						>
							<Checkbox
								{...css({ '--accent-color': colors.primary })}
								checked={Boolean(settings[key])}
								onChange={(event) => {
									const checked = event.currentTarget.checked
									if (key === 'printDate') {
										const printDate = checked
											? new Intl.DateTimeFormat(undefined, {
													dateStyle: 'medium',
												}).format()
											: undefined
										setSettings((current) => ({ ...current, printDate }))
									} else {
										setSettings((current) => ({ ...current, [key]: checked }))
									}
								}}
							/>
							{label}
						</label>
					))}
				</fieldset>
				<details>
					<summary {...css({ '--cursor': 'pointer' })}>
						Custom header and footer text
					</summary>
					<div
						{...css({
							'--display': 'grid',
							'--grid-template-columns': 'repeat(auto-fit, minmax(130px, 1fr))',
							'--gap': spacing.sm,
							'--margin-top': spacing.sm,
						})}
					>
						{workbookPrintMarginFields.map(([position, label]) => (
							<label
								key={position}
								{...css({ '--display': 'grid', '--gap': spacing.xs })}
							>
								{label}
								<Input
									maxLength={120}
									value={settings.marginText?.[position] ?? ''}
									onChange={(event) => {
										const value = event.currentTarget.value
										setSettings((current) => ({
											...current,
											marginText: { ...current.marginText, [position]: value },
										}))
									}}
								/>
							</label>
						))}
					</div>
				</details>
				<iframe
					ref={frame}
					title="Spreadsheet print preview"
					sandbox="allow-same-origin allow-modals"
					srcDoc={source}
					onLoad={(event) => {
						const document = event.currentTarget.contentDocument
						if (document) fitPrintPages(document)
						setLoaded(source)
					}}
					{...css({
						'--width': '100%',
						'--height': 'min(54vh, 560px)',
						'--border': `1px solid ${colors.borderSubtle}`,
						'--border-radius': '6px',
						'--background': '#fff',
					})}
				/>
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
						size="sm"
						onClick={props.onClose}
					>
						Cancel
					</Button>
					<Button
						type="button"
						variant="primary"
						size="sm"
						disabled={!ready}
						onClick={print}
					>
						Print
					</Button>
				</div>
			</div>
		</ModalDialog>
	)
}
