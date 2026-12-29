/** @jsxImportSource @emotion/react */
import { ControlTooltip } from '../components/control-tooltip.tsx'
import { Button } from '../components/button.tsx'
import { createPortal } from 'react-dom'
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual'
import {
	useRecordTableModel,
	type RecordTableOptions,
} from './record-table-model.ts'
import {
	RecordTableDataControls,
	RecordTablePagination,
	RecordSelectionCheckbox,
} from './record-table-data-controls.tsx'
import { nestedSurfaceDarkCss } from '#universal/styles/surface.ts'
import type { CSSObject } from '@emotion/react'
import { useListState } from './record-navigation.tsx'
import { memo, useRef, useState, type ReactNode, type MouseEvent } from 'react'
import { useLayoutMeasure } from '../lib/primitives.ts'
import { ShortcutContext } from '../commands/shortcut-context.tsx'
import { SiteLink } from '../components/site-link.tsx'
import { serverWindow } from '../components/virtual-collection.tsx'
import { renderIcon } from '../components/icon.tsx'
import {
	ContextMenuButton,
	ContextMenuSurface,
	type ContextAction,
} from '../components/context-menu-surface.tsx'
import { writeClipboardText } from '#client/clipboard.ts'
import { toast } from '#client/toast.ts'
import {
	colors,
	radius,
	spacing,
	transitions,
	typography,
} from '#universal/styles/tokens.ts'
import {
	getSurfaceCardCss,
	hoverMq,
} from '#universal/styles/style-primitives.ts'
import {
	RecordTableSearch,
	visuallyHiddenCss,
} from './record-table-controls.tsx'

export {
	RecordChips,
	RecordDot,
	RecordTableSearch,
	RecordTableSelect,
	recordCellClamp,
	recordStampCss,
} from './record-table-controls.tsx'

/*
 * List rows link to separate record pages.
 * Sizing is answered by container queries, not viewport breakpoints: these
 * tables live inside a 200px-railed shell. Rows scroll horizontally by
 * default; the toolbar offers an explicit stacked layout.
 */

type Slot = ReactNode

export type RecordTableColumn = {
	sortable?: boolean
	sortType?: 'number'
	searchable?: boolean
	hideable?: boolean
	/** Keeps the column in the CSV export while it is hidden. */
	exportWhenHidden?: boolean
	filter?: (value: unknown, filter: unknown, row: RecordTableRow) => boolean
	/** Pairs the column with the value under the same key in `row.cells`. */
	key: string
	label: string
	/** Numeric columns right-align and take tabular figures. */
	align?: 'end'
	/**
	 * The row's heading: carries the link, and is the card's title rather
	 * than a labeled field below 620px. Exactly one column should set it.
	 */
	primary?: boolean
	/**
	 * Column width, for example `'30%'`. The layout is fixed, so columns
	 * without one share what is left evenly. A `rem` width also replaces the
	 * 10rem the column otherwise adds to the table's minimum width, so short
	 * columns (a status, a duration) let a wide table fit without scrolling.
	 */
	width?: string
}

const defaultColumnMinRem = 10

/** Below this the table scrolls sideways instead of squeezing its columns. */
function tableMinWidthRem(columns: Array<Pick<RecordTableColumn, 'width'>>) {
	let total = 0
	for (const column of columns) {
		const rem = /^(\d+(?:\.\d+)?)rem$/.exec(column.width ?? '')
		total += rem ? Number(rem[1]) : defaultColumnMinRem
	}
	return Math.max(24, total)
}

export type RecordTableRow = {
	/** Raw values for sorting/filtering, separate from rendered cells. */
	attributes?: Record<`data-${string}`, string>
	values?: Record<string, string | number | boolean | null>
	selectionLabel?: string
	id: string
	/** Omit for non-navigable rows. */
	href?: string
	/** Keyed by column key; a missing key renders an empty cell. */
	cells: Record<string, Slot>
	/**
	 * Interactive control after the primary name link. RecordTable wraps
	 * the primary cell in `<SiteLink>`; keep buttons out of that link.
	 */
	primaryAccessory?: Slot
}

type RecordTableProps = {
	surface?: 'card' | 'plain'
	toolbarContainer?: HTMLElement | null
	compactToolbar?: boolean
	pointerHover?: boolean
	dataControls?: RecordTableOptions
	rowGroup?: (row: RecordTableRow) => string
	dense?: boolean
	/**
	 * Names both the region and the table for assistive tech; there is no
	 * visible caption. The region carries it too because an empty collection
	 * renders no table, and the toolbar and count would otherwise sit in an
	 * unnamed part of the page.
	 */
	ariaLabel: string
	columns: Array<RecordTableColumn>
	rows: Array<RecordTableRow>
	/**
	 * What a reader can do to one row without opening it. Shows a trailing menu
	 * button, and the same menu on right-click, long press, and Shift+F10. Rows
	 * with an `href` also get "Open in new tab" and "Copy link", because the menu
	 * replaces the browser's own.
	 */
	rowActions?: (row: RecordTableRow) => Array<ContextAction>
	/** Collection controls: search, filters, the sort select. */
	toolbar?: Slot
	countLabel?: string
	/**
	 * A refetch is in flight. Reported in the count slot, which is already on
	 * the page — a page-level "Loading…" line above the table reflowed
	 * everything below it on every keystroke of a search that refetches.
	 */
	busy?: boolean
	emptyLabel?: string
	emptyContent?: ReactNode
	/**
	 * The collection itself has nothing in it: no search, filter, view, or
	 * page is hiding rows. With no rows the toolbar and count are then left
	 * out, because a search box and "0 of 0 shown" over nothing only add
	 * noise. Leave it false when any control could bring rows back.
	 */
	collectionEmpty?: boolean
	/** Actions under the empty copy, e.g. the screen's create link. */
	emptyAction?: Slot
	/** Below the table, inside its pane: the infinite-list "Load more" control. */
	footer?: Slot
	/**
	 * Pre-navigation state resets (clear messages, collapse confirmations) for
	 * the row being opened. Runs only for clicks the router takes as an SPA
	 * navigation; the id lets an editor seed its draft from the new selection
	 * before the loader answers.
	 */
	onNavigate?: (rowId: string) => void
	/** Scroll cap for tables without data controls. */
	scrollHeight?: string
	/**
	 * Stack rows as cards below 620px instead of scrolling sideways, for
	 * tables whose rows carry controls a phone reader must reach.
	 */
	stackWhenNarrow?: boolean
}

const defaultScrollHeight = '22rem'

const numericCss: CSSObject = {
	textAlign: 'right',
	fontVariantNumeric: 'tabular-nums',
}

const shellCss: CSSObject = {
	containerType: 'inline-size',
	display: 'grid',
	gap: spacing.lg,
	minWidth: 0,
}

const paneCss: CSSObject = {
	...getSurfaceCardCss(),
	background: colors.surface,
	boxShadow: `0 2px 8px color-mix(in srgb, ${colors.text} 3%, transparent)`,
	'@media (prefers-color-scheme: dark)': {
		...nestedSurfaceDarkCss,
		boxShadow: `0 2px 8px color-mix(in srgb, ${colors.background} 25%, transparent)`,
	},
	padding: 0,
	minWidth: 0,
	// Clip only the corners; the table scroller owns overflow so wide rows
	// scroll instead of disappearing under the rounded card edge.
	overflow: 'clip',
}

const tableScrollerCss: CSSObject = {
	width: '100%',
	minWidth: 0,
	overflowX: 'auto',
	WebkitOverflowScrolling: 'touch',
}

const toolbarCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.sm,
	flexWrap: 'wrap' as const,
	padding: `${spacing.sm} ${spacing.md}`,
	borderBottom: `1px solid ${colors.borderSubtle}`,
	// Toolbar buttons are `size="sm"`, the height of the dense fields beside
	// them, so a conditional action appearing never grows the row.
	'@container (max-width: 620px)': {
		gap: spacing.xs,
	},
}

const countCss: CSSObject = {
	margin: `0 0 0 auto`,
	fontSize: typography.fontSize.xs,
	color: colors.textMuted,
	whiteSpace: 'nowrap' as const,
	fontVariantNumeric: 'tabular-nums',
	// A refetch dims the count rather than replacing its text. The search field
	// beside it is `flex: 1 1 12rem`, so any width change here resizes the box
	// the reader is typing into.
	transition: `opacity 120ms ${transitions.easeOut}`,
	'&[data-busy]': { opacity: 0.45 },
	'@container (max-width: 620px)': { marginLeft: 0 },
}

const tableCss: CSSObject = {
	width: '100%',
	tableLayout: 'fixed' as const,
	borderCollapse: 'collapse' as const,
	fontSize: typography.fontSize.sm,
}

const headCellCss: CSSObject = {
	position: 'sticky' as const,
	top: 0,
	zIndex: 1,
	textAlign: 'left' as const,
	fontSize: typography.fontSize.xs,
	fontWeight: 700,
	letterSpacing: '0.08em',
	textTransform: 'uppercase' as const,
	color: colors.textMuted,
	padding: `${spacing.xs} ${spacing.md}`,
	borderBottom: `1px solid ${colors.borderSubtle}`,
	whiteSpace: 'nowrap' as const,
	backgroundColor: colors.surface,
}

const cellCss: CSSObject = {
	padding: `${spacing.sm} ${spacing.md}`,
	borderBottom: `1px solid ${colors.borderSubtle}`,
	verticalAlign: 'middle' as const,
	color: colors.text,
	overflow: 'hidden',
	textOverflow: 'ellipsis',
}

/** Stacking is an explicit display choice, independent of container width. */
const cardFallbackCss: CSSObject = {
	'& thead': { display: 'none' },
	'& table, & tbody, & tr, & td': { display: 'block', width: 'auto' },
	'& tbody tr': {
		borderBottom: `1px solid ${colors.borderSubtle}`,
		padding: `${spacing.sm} ${spacing.md}`,
	},
	'& td': {
		textAlign: 'left',
		whiteSpace: 'normal',
		overflowWrap: 'anywhere',
		borderBottom: 0,
		padding: '0.1rem 0',
		display: 'flex',
		gap: spacing.sm,
		alignItems: 'baseline',
	},
	'& td:not([data-label])::before': { content: 'none' },
	// A draft row has a name and nothing else; a label with no value beside
	// it is noise.
	'& td[data-label]:empty': { display: 'none' },
	'& td::before': {
		content: 'attr(data-label)',
		flex: 'none',
		minWidth: '6.5rem',
		fontSize: '0.68rem',
		fontWeight: 700,
		letterSpacing: '0.07em',
		textTransform: 'uppercase',
		color: colors.textMuted,
	},
	'& td[data-primary]': {
		display: 'block',
		fontSize: typography.fontSize.base,
		marginBottom: spacing.xs,
	},
	'& td[data-primary]::before': { content: 'none' },
	'& tbody tr[data-row-menu]': { position: 'relative' },
	'& td[data-row-actions]': {
		position: 'absolute',
		top: spacing.xs,
		right: spacing.xs,
		padding: 0,
	},
	'& tr[data-row-menu] > td[data-primary]': { paddingRight: spacing['2xl'] },
	'& tbody th[scope="rowgroup"]': {
		display: 'block',
		padding: 0,
		borderBottom: 0,
		backgroundColor: 'transparent',
	},
}

const rowCss: CSSObject = {
	'&[data-selected]': {
		backgroundColor: colors.primarySoftest,
		boxShadow: `inset 3px 0 0 ${colors.primary}`,
	},
	// Same offset as `accountSectionCss`: clear the sticky site header when
	// scroll restoration or a row shortcut lands on this row.
	scrollMarginTop: '5.5rem',
	scrollMarginBottom: spacing.lg,
	// The row a keyboard shortcut acts on.
	'&:not([data-selected]):has(:focus-visible)': {
		backgroundColor: colors.background,
		boxShadow: `inset 3px 0 0 ${colors.border}`,
	},
	[hoverMq]: {
		'&:not([data-selected]):hover': { backgroundColor: colors.background },
	},
}

const rowActionsCellCss: CSSObject = {
	...cellCss,
	width: '2.75rem',
	padding: `0 ${spacing.xs}`,
	textAlign: 'right',
}

const rowMenuButtonCss: CSSObject = {
	display: 'inline-grid',
	placeItems: 'center',
	width: '1.75rem',
	height: '1.75rem',
	padding: 0,
	border: 0,
	borderRadius: radius.sm,
	background: 'transparent',
	color: colors.textMuted,
	cursor: 'pointer',
	[hoverMq]: {
		'&:hover': { background: colors.primarySoftest, color: colors.text },
	},
	'&:focus-visible': {
		outline: `2px solid ${colors.primary}`,
		outlineOffset: '-2px',
	},
	'@media (pointer: coarse)': { width: '2.75rem', height: '2.75rem' },
}

const primaryCellCss: CSSObject = {
	...cellCss,
	fontWeight: 620,
	whiteSpace: 'nowrap' as const,
	'@container (max-width: 620px)': {
		whiteSpace: 'normal',
		overflow: 'visible',
		overflowWrap: 'anywhere',
	},
}

const rowLinkCss: CSSObject = {
	display: 'inline-flex',
	alignItems: 'center',
	// Bound the link to its cell so a clamped label inside it ellipsizes
	// instead of painting over the next column.
	maxWidth: '100%',
	minWidth: 0,
	minHeight: '24px',
	color: colors.text,
	textDecoration: 'none',
	'&:hover': { textDecoration: 'underline' },
}

const primaryCellContentCss: CSSObject = {
	display: 'inline-flex',
	alignItems: 'center',
	gap: spacing.xs,
	minWidth: 0,
}

const emptyCss: CSSObject = {
	margin: 0,
	padding: spacing.lg,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
}

const emptyStateCss: CSSObject = {
	...emptyCss,
	display: 'grid',
	gap: spacing.md,
	justifyItems: 'start',
}

const emptyActionsCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
}

/** Shared layout for record pages and editors. */
export const recordBodyCss: CSSObject = {
	gridTemplateColumns: 'minmax(0, 1fr)',
	overflowWrap: 'anywhere',
	'& h1': { margin: 0, fontSize: typography.fontSize['2xl'], lineHeight: 1.2 },
	display: 'grid',
	gap: spacing.lg,
	minWidth: 0,
	maxWidth: '100%',
}

const footerCss: CSSObject = {
	display: 'grid',
	padding: spacing.sm,
	borderTop: `1px solid ${colors.borderSubtle}`,
}

function columnCss(column: RecordTableColumn) {
	return [column.align === 'end' ? numericCss : null]
}

const RecordTableBodyRow = memo(function RecordTableBodyRow(input: {
	row: RecordTableRow
	columns: Array<RecordTableColumn>
	selected: boolean
	virtualIndex?: number
	measureElement?: (element: Element | null) => void
	tabIndex?: number
	onFocusRow?: (id: string) => void
	onNavigate?: RecordTableProps['onNavigate']
	pointerHover?: boolean
	selectionCell?: Slot
	/** Names the row's menu button; omitted when the table has no row menu. */
	menuLabel?: string
}) {
	const {
		row,
		columns,
		selected,
		virtualIndex,
		measureElement,
		tabIndex,
		onFocusRow,
		onNavigate,
		pointerHover,
		selectionCell,
		menuLabel,
	} = input
	const virtualMode = virtualIndex !== undefined
	return (
		<tr
			{...row.attributes}
			data-table-row={virtualMode ? undefined : ''}
			data-row-menu={menuLabel === undefined ? undefined : row.id}
			data-index={virtualIndex}
			ref={measureElement}
			aria-rowindex={virtualIndex === undefined ? undefined : virtualIndex + 2}
			data-selected={selected ? 'true' : undefined}
			css={[
				rowCss,
				virtualMode &&
					pointerHover === false && {
						'&:hover': { background: 'transparent' },
					},
			]}
		>
			{selectionCell}
			{columns.map((column) => {
				const content = row.cells[column.key] ?? null
				const rowHref = row.href
				const primaryLink =
					column.primary && rowHref ? (
						<SiteLink
							href={rowHref}
							data-browser-item={virtualMode ? row.id : undefined}
							data-record-link={virtualMode ? undefined : true}
							tabIndex={tabIndex}
							onFocus={onFocusRow ? () => onFocusRow(row.id) : undefined}
							resetScroll={!virtualMode}
							aria-current={selected ? 'true' : undefined}
							css={[
								rowLinkCss,
								virtualMode && {
									outline: 'none',
									boxShadow: 'none',
									'&:focus-visible': {
										outline: 'none',
										boxShadow: 'none',
									},
								},
							]}
							onClick={(event: MouseEvent<HTMLAnchorElement>) => {
								if (!onNavigate) return
								if (
									!(event.currentTarget instanceof HTMLAnchorElement) ||
									event.button !== 0 ||
									event.metaKey ||
									event.ctrlKey ||
									event.altKey ||
									event.shiftKey ||
									event.defaultPrevented
								) {
									return
								}
								onNavigate(row.id)
							}}
						>
							{content}
						</SiteLink>
					) : null
				return (
					<td
						key={column.key}
						data-label={column.label}
						data-primary={column.primary ? 'true' : undefined}
						css={[
							column.primary ? primaryCellCss : cellCss,
							...columnCss(column),
						]}
					>
						{primaryLink && row.primaryAccessory ? (
							<span css={primaryCellContentCss}>
								{primaryLink}
								{row.primaryAccessory}
							</span>
						) : (
							(primaryLink ?? content)
						)}
					</td>
				)
			})}
			{menuLabel === undefined ? null : (
				<td css={rowActionsCellCss} data-row-actions="">
					<ContextMenuButton label={menuLabel} css={rowMenuButtonCss}>
						{renderIcon('dots-horizontal', { size: '1rem' })}
					</ContextMenuButton>
				</td>
			)}
		</tr>
	)
})

function rowLinkActions(href: string): Array<ContextAction> {
	return [
		{
			id: 'open-in-new-tab',
			label: 'Open in new tab',
			run: () => {
				window.open(href, '_blank', 'noopener')
			},
		},
		{
			id: 'copy-link',
			label: 'Copy link',
			run: async () => {
				try {
					await writeClipboardText(new URL(href, window.location.href).href)
					toast.success('Link copied.')
				} catch {
					toast.error('Could not copy the link.')
				}
			},
		},
	]
}

export function RecordTable(props: RecordTableProps) {
	const listKey = props.dataControls?.visibilityKey
	const [stacked, setStacked] = useListState(
		listKey && `stacked:${listKey}`,
		false,
	)

	{
		const model = useRecordTableModel(
			props.columns,
			props.rows,
			props.dataControls,
		)
		const visibleColumns = props.columns.filter((column) =>
			model.getColumn(column.key)!.getIsVisible(),
		)
		const columns =
			visibleColumns.length === props.columns.length
				? props.columns
				: visibleColumns
		const modelRows = model.getRowModel().rows
		const rows = modelRows.map((row) => row.original)
		const virtualMode = props.dataControls?.scrollMode === 'virtual'
		const scrollElement = useRef<HTMLDivElement>(null)
		const [focusedId, setFocusedId] = useState<string | null>(null)
		const pendingFocus = useRef<string | null>(null)
		const focusedIndex = rows.findIndex((row) => row.id === focusedId)
		const virtual = useVirtualizer({
			count: rows.length,
			enabled: virtualMode,
			getScrollElement: () => scrollElement.current,
			estimateSize: () => (props.dense ? 38 : 48),
			getItemKey: (index) => rows[index]!.id,
			overscan: 8,
			initialRect: serverWindow,
			rangeExtractor: (range) =>
				[
					...new Set([
						...defaultRangeExtractor(range),
						...(focusedIndex >= 0 ? [focusedIndex] : []),
					]),
				].sort((a, b) => a - b),
		})
		const virtualRows = virtual.getVirtualItems()
		const renderedRows = virtualMode
			? virtualRows.map((item) => ({
					row: rows[item.index]!,
					rowIndex: item.index,
				}))
			: rows.map((row, rowIndex) => ({ row, rowIndex }))
		// A group's header cell labels every later row in the same <tbody>, so
		// each group needs a body of its own.
		const rowGroup = props.rowGroup
		const bodies: Array<{ key: string; rows: typeof renderedRows }> = []
		const groupRuns = new Map<string, number>()
		let openGroup: string | undefined
		for (const item of renderedRows) {
			const group = virtualMode ? '' : (rowGroup?.(item.row) ?? '')
			if (group !== openGroup || bodies.length === 0) {
				// Keyed by group, not by row, so filtering out a group's first row
				// keeps open controls in the others. A sort can repeat a group.
				const run = groupRuns.get(group) ?? 0
				groupRuns.set(group, run + 1)
				bodies.push({ key: `${group}:${run}`, rows: [] })
				openGroup = group
			}
			bodies.at(-1)!.rows.push(item)
		}
		if (bodies.length === 0) bodies.push({ key: ':0', rows: [] })
		useLayoutMeasure(() => {
			if (!pendingFocus.current) return
			const link = scrollElement.current?.querySelector<HTMLElement>(
				`[data-browser-item="${CSS.escape(pendingFocus.current)}"]`,
			)
			if (link) {
				pendingFocus.current = null
				link.focus({ preventScroll: true })
			}
		}, [renderedRows])

		const hasSelection = Boolean(props.dataControls?.selection)
		const rowActions = props.rowActions
		const colSpan =
			columns.length + Number(hasSelection) + Number(Boolean(rowActions))
		const primaryKey = props.columns.find((column) => column.primary)?.key
		const rowName = (row: RecordTableRow) => {
			if (row.selectionLabel) return row.selectionLabel
			const value = primaryKey
				? (row.values?.[primaryKey] ?? row.cells[primaryKey])
				: undefined
			return typeof value === 'string' && value ? value : 'this row'
		}
		const actionsForRow = (target: Element) => {
			const rowId =
				target.closest<HTMLElement>('[data-row-menu]')?.dataset.rowMenu
			const row = rows.find((item) => item.id === rowId)
			if (!row || !rowActions) return
			const actions = rowActions(row)
			return [
				...actions.filter((action) => !action.danger),
				...(row.href ? rowLinkActions(row.href) : []),
				...actions.filter((action) => action.danger),
			]
		}
		const table = (
			// oxlint-disable-next-line kody-custom/no-raw-table -- RecordTable owns its responsive card layout, sorting, and row selection.
			<table
				aria-label={props.ariaLabel}
				aria-rowcount={virtualMode ? rows.length + 1 : undefined}
				css={[
					tableCss,
					!stacked && { minWidth: `${tableMinWidthRem(columns)}rem` },
				]}
			>
				<thead>
					<tr>
						{hasSelection ? (
							<th css={headCellCss} scope="col">
								<RecordSelectionCheckbox
									label="Select this page"
									checked={
										model.getIsAllPageRowsSelected()
											? true
											: model.getIsSomePageRowsSelected()
												? 'mixed'
												: false
									}
									onChange={(value) => model.toggleAllPageRowsSelected(value)}
								/>
							</th>
						) : null}
						{columns.map((column) => {
							const header = model.getColumn(column.key)!
							const sortable = header.getCanSort()
							// A sort chosen before sorting became unavailable no longer applies.
							const sorted = sortable && header.getIsSorted()
							return (
								<th
									key={column.key}
									scope="col"
									data-column={column.key}
									aria-sort={
										sorted === 'asc'
											? 'ascending'
											: sorted === 'desc'
												? 'descending'
												: undefined
									}
									css={[
										headCellCss,
										...columnCss(column),
										column.width ? { width: column.width } : null,
									]}
								>
									{sortable ? (
										// oxlint-disable-next-line kody-custom/prefer-shared-button -- column header sort control that inherits the header text style
										<button
											type="button"
											onClick={header.getToggleSortingHandler()}
											css={{
												font: 'inherit',
												letterSpacing: 'inherit',
												textTransform: 'inherit',
												color: 'inherit',
												background: 'none',
												border: 0,
												padding: 0,
												cursor: 'pointer',
											}}
										>
											{column.label}{' '}
											<span
												aria-hidden="true"
												css={{
													// The three arrows differ in width.
													display: 'inline-block',
													inlineSize: '1em',
													textAlign: 'center',
												}}
											>
												{sorted === 'desc' ? '↓' : sorted === 'asc' ? '↑' : '↕'}
											</span>
										</button>
									) : (
										column.label
									)}
								</th>
							)
						})}
						{rowActions ? (
							<th
								css={[headCellCss, { width: rowActionsCellCss.width }]}
								scope="col"
							>
								<span css={visuallyHiddenCss}>Actions</span>
							</th>
						) : null}
					</tr>
				</thead>
				{bodies.map((body) => (
					<tbody key={body.key}>
						{body.rows.flatMap(({ row, rowIndex }) => {
							const selected = virtualMode && row.id === focusedId
							const virtualPosition = virtualRows.findIndex(
								(item) => item.index === rowIndex,
							)
							const gap = virtualMode
								? (virtualRows[virtualPosition]?.start ?? 0) -
									(virtualRows[virtualPosition - 1]?.end ?? 0)
								: 0
							return [
								gap > 0 ? (
									<tr key={`spacer-${row.id}`} aria-hidden="true">
										<td
											colSpan={colSpan}
											style={{ height: gap, padding: 0, border: 0 }}
										/>
									</tr>
								) : null,
								props.rowGroup &&
								(rowIndex === 0 ||
									props.rowGroup(rows[rowIndex - 1]!) !==
										props.rowGroup(row)) ? (
									<tr key={`group-${row.id}`}>
										<th
											colSpan={colSpan}
											scope="rowgroup"
											css={{ ...headCellCss, position: 'static' }}
										>
											{props.rowGroup(row)}
										</th>
									</tr>
								) : null,
								<RecordTableBodyRow
									key={row.id}
									row={row}
									columns={columns}
									selected={selected}
									virtualIndex={virtualMode ? rowIndex : undefined}
									measureElement={
										virtualMode ? virtual.measureElement : undefined
									}
									tabIndex={
										virtualMode
											? row.id === (focusedId ?? rows[0]?.id)
												? 0
												: -1
											: undefined
									}
									onFocusRow={virtualMode ? setFocusedId : undefined}
									pointerHover={props.pointerHover}
									onNavigate={props.onNavigate}
									menuLabel={
										rowActions ? `Actions for ${rowName(row)}` : undefined
									}
									selectionCell={
										hasSelection ? (
											<td css={cellCss} data-row-select="">
												<RecordSelectionCheckbox
													label={`Select ${row.selectionLabel ?? row.id}`}
													checked={modelRows[rowIndex]!.getIsSelected()}
													disabled={!modelRows[rowIndex]!.getCanSelect()}
													onChange={(value) =>
														modelRows[rowIndex]!.toggleSelected(value)
													}
												/>
											</td>
										) : undefined
									}
								/>,
							]
						})}
						{virtualMode && (
							<tr aria-hidden="true">
								<td
									colSpan={colSpan}
									style={{
										height: Math.max(
											0,
											virtual.getTotalSize() - (virtualRows.at(-1)?.end ?? 0),
										),
										padding: 0,
										border: 0,
									}}
								/>
							</tr>
						)}
					</tbody>
				))}
			</table>
		)

		/*
		 * With no rows there is nothing to export, hide, or stack. Without a
		 * page toolbar the controls go; beside a page's own search they keep
		 * their space, so a search with no matches does not widen the box
		 * being typed into. A narrow toolbar with no search box has nothing to
		 * protect, and there the reserved space strands the last filter on a
		 * line of its own, so the controls collapse.
		 */
		const gridEmpty = !virtualMode && props.rows.length === 0
		const emptyControlsCss = gridEmpty
			? { visibility: 'hidden' as const }
			: undefined
		const dataControls =
			gridEmpty && !props.toolbar ? undefined : props.dataControls
		// The count pushes the icons to the right edge. Without one, the first
		// icon control does.
		const iconGroupMargin = props.countLabel ? undefined : 'auto'
		const nothingToControl = Boolean(props.collectionEmpty) && rows.length === 0
		const toolbarControls =
			props.toolbar ||
			props.countLabel ||
			// An empty grid with no toolbar of its own has nothing to control.
			(props.dataControls && (virtualMode || props.rows.length > 0)) ||
			rows.length > 0 ? (
				<div
					key="record-table-toolbar"
					css={[
						toolbarCss,
						props.compactToolbar && {
							padding: 0,
							borderBottom: 0,
							flex: 1,
							flexWrap: 'nowrap',
							minWidth: 0,
						},
						gridEmpty && {
							'@container (max-width: 620px)': {
								'&:not(:has([role="searchbox"])) > [data-empty-hidden]': {
									display: 'none',
								},
							},
						},
					]}
				>
					{props.toolbar}
					{props.dataControls?.search &&
					props.rows.length > 0 &&
					props.dataControls.state?.globalFilter === undefined ? (
						<RecordTableSearch
							label={props.dataControls.search.label}
							placeholder={
								props.dataControls.search.placeholder ??
								props.dataControls.search.label
							}
							value={model.state.globalFilter ?? ''}
							onInput={(value) => model.setGlobalFilter(value)}
						/>
					) : null}

					{props.countLabel ? (
						<p css={countCss} data-busy={props.busy ? 'true' : undefined}>
							{props.countLabel}
						</p>
					) : null}
					{dataControls ? (
						<div
							inert={gridEmpty}
							data-empty-hidden={gridEmpty ? '' : undefined}
							css={[{ marginInlineStart: iconGroupMargin }, emptyControlsCss]}
						>
							<RecordTableDataControls
								model={model}
								compact={props.compactToolbar}
								columns={props.columns}
								options={dataControls}
							/>
						</div>
					) : null}
					<ControlTooltip
						trigger={
							<Button
								hidden={virtualMode || (gridEmpty && !props.toolbar)}
								inert={gridEmpty}
								data-empty-hidden={gridEmpty ? '' : undefined}
								type="button"
								variant="ghost"
								size="sm"
								iconOnly
								data-stack-toggle=""
								aria-label="Stack rows"
								aria-pressed={stacked}
								onClick={() => setStacked((value) => !value)}
								css={{
									marginInlineStart: dataControls ? undefined : iconGroupMargin,
									display:
										virtualMode || (gridEmpty && !props.toolbar)
											? 'none'
											: undefined,
									...emptyControlsCss,
									'&[aria-pressed="true"]': {
										backgroundColor: colors.primarySoftest,
									},
								}}
							>
								<svg
									width="16"
									height="16"
									viewBox="0 0 16 16"
									fill="none"
									stroke="currentColor"
									aria-hidden="true"
								>
									<rect x="1.5" y="2" width="13" height="12" rx="1" />
									<path
										d={
											stacked
												? 'M1.5 6h13M1.5 10h13'
												: 'M1.5 6h13M6 6v8M10.5 6v8'
										}
									/>
								</svg>
							</Button>
						}
					>
						{stacked ? 'Show table rows' : 'Stack rows'}
					</ControlTooltip>
					{/*
					 * Out of flow, so announcing the refetch costs no layout.
					 * Polite because this narrates something the reader started;
					 * assertive would interrupt their own typing.
					 */}
					<span css={visuallyHiddenCss} aria-live="polite">
						{props.busy ? 'Updating…' : ''}
					</span>
				</div>
			) : null

		const controls = nothingToControl ? null : toolbarControls

		return (
			<section
				aria-label={props.ariaLabel}
				data-record-table=""
				aria-busy={props.busy ? 'true' : undefined}
				css={[
					shellCss,
					virtualMode && {
						display: 'flex',
						flexDirection: 'column',
						flex: 1,
						minHeight: 0,
						gap: 0,
					},
				]}
			>
				{/* The Files browser is virtual and moves by arrow keys instead. */}
				{virtualMode || rows.length === 0 ? null : (
					<ShortcutContext id="table" />
				)}
				<div
					data-joined=""
					css={[
						paneCss,
						virtualMode && {
							display: 'flex',
							flexDirection: 'column',
							flex: 1,
							minHeight: 0,
							border: 0,
							borderRadius: 0,
							boxShadow: 'none',
						},
						props.dense && {
							borderRadius: '0.375rem',
							boxShadow: 'none',
							backgroundImage: 'none',
							'& table': { tableLayout: 'auto', fontSize: '0.8rem' },
							'& td, & th': { padding: `${spacing.sm} ${spacing.sm}` },
							'& th': {
								textTransform: 'none',
								letterSpacing: 0,
								fontWeight: 500,
							},
						},
						stacked && cardFallbackCss,
						props.surface === 'plain' && {
							background: 'transparent',
							border: 0,
							borderRadius: 0,
							boxShadow: 'none',
							'& th': { backgroundColor: colors.background },
							'@media (prefers-color-scheme: dark)': {
								background: 'transparent',
								boxShadow: 'none',
							},
						},
						props.stackWhenNarrow &&
							!stacked && {
								'@container (max-width: 620px)': {
									...cardFallbackCss,
									'& table': { minWidth: 0 },
									// The selection checkbox sits beside the card, not on a line of its own.
									'& tbody tr:has(> td[data-primary])': {
										display: 'grid',
										gridTemplateColumns: 'auto minmax(0, 1fr)',
										columnGap: spacing.sm,
										alignItems: 'center',
									},
									'& tbody tr > td': { gridColumn: 2 },
									'& tbody tr > td:not([data-label], [data-row-actions])': {
										gridColumn: 1,
										gridRow: '1 / span 8',
										alignSelf: 'start',
									},
								},
							},
					]}
				>
					{props.toolbarContainer
						? createPortal(controls, props.toolbarContainer)
						: props.compactToolbar
							? null
							: controls}
					{/*
					 * Keep a stable keyed host around the collection so filtering
					 * from some rows to none (or the reverse) replaces only the
					 * inner empty copy / table, not a sibling of the toolbar. An
					 * unkeyed type swap next to the search field remounts it and
					 * drops focus on the keystroke that emptied the list.
					 */}
					<div
						key="record-table-collection"
						css={
							virtualMode
								? {
										flex: 1,
										minHeight: 0,
										display: 'flex',
										flexDirection: 'column',
									}
								: undefined
						}
					>
						{rows.length === 0 ? (
							(props.emptyContent ??
							(props.emptyAction ? (
								<div css={emptyStateCss} data-testid="record-table-empty">
									<p css={{ margin: 0 }}>
										{props.emptyLabel ?? 'Nothing to show yet.'}
									</p>
									<div css={emptyActionsCss}>{props.emptyAction}</div>
								</div>
							) : (
								<p css={emptyCss}>
									{props.dataControls?.search && props.rows.length > 0
										? 'No rows match.'
										: (props.emptyLabel ?? 'Nothing to show yet.')}
								</p>
							)))
						) : (
							<div
								role="region"
								aria-label={`${props.ariaLabel} rows`}
								ref={scrollElement}
								data-scroll-restoration-id={listKey && `table-${listKey}`}
								onKeyDownCapture={(event) => {
									if (
										!virtualMode ||
										event.altKey ||
										event.ctrlKey ||
										event.metaKey ||
										event.shiftKey ||
										(event.target as Element).closest(
											'input,textarea,select,[contenteditable=true]',
										)
									)
										return
									const link = (event.target as Element).closest<HTMLElement>(
										'[data-browser-item]',
									)
									if (
										!link ||
										!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)
									)
										return
									event.preventDefault()
									event.stopPropagation()
									const index = rows.findIndex(
										(row) => row.id === link.dataset.browserItem,
									)
									const next =
										event.key === 'Home'
											? 0
											: event.key === 'End'
												? rows.length - 1
												: Math.max(
														0,
														Math.min(
															rows.length - 1,
															index + (event.key === 'ArrowDown' ? 1 : -1),
														),
													)
									pendingFocus.current = rows[next]!.id
									setFocusedId(rows[next]!.id)
									virtual.scrollToIndex(next, { align: 'auto' })
								}}
								tabIndex={stacked ? undefined : 0}
								css={{
									...tableScrollerCss,
									...(virtualMode
										? { flex: 1, minHeight: 0, overflowY: 'auto' as const }
										: {}),
									...(!props.dataControls
										? {
												maxHeight: props.scrollHeight ?? defaultScrollHeight,
												overflowY: 'auto' as const,
											}
										: null),
								}}
							>
								{rowActions ? (
									<ContextMenuSurface
										label="Row actions"
										live
										resolve={actionsForRow}
									>
										{table}
									</ContextMenuSurface>
								) : (
									table
								)}
							</div>
						)}
					</div>
					{props.dataControls &&
					!virtualMode &&
					props.dataControls.pageSize !== false ? (
						<RecordTablePagination
							model={model}
							hideWhenShort={
								!props.dataControls.manual &&
								!props.dataControls.state?.pagination
							}
							hideWhenEmpty={!props.toolbar || nothingToControl}
						/>
					) : null}
					{props.footer ? <div css={footerCss}>{props.footer}</div> : null}
				</div>
			</section>
		)
	}
}
