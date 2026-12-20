import { css, type TokenamiProperties } from '@tokenami/css'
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

import {
	documentDeepLinkFocus,
	recordHighlightMs,
	revealDeepLinkedRecord,
} from './record-deep-link.ts'
import {
	memo,
	useCallback,
	useId,
	useRef,
	useMemo,
	useState,
	type ReactNode,
	type MouseEvent,
} from 'react'
import { useLayoutMeasure } from '../lib/primitives.ts'
import { SiteLink } from '../components/site-link.tsx'
import {
	colors,
	spacing,
	transitions,
	typography,
} from '#universal/styles/tokens.ts'
import {
	getSurfaceCardCss,
	visuallyHiddenClass,
} from '#universal/styles/style-primitives.ts'

export {
	RecordChips,
	RecordDot,
	RecordTableSearch,
	RecordTableSelect,
	recordCellClamp,
	recordStampCss,
} from './record-table-controls.tsx'

/*
 * The account and admin list/detail screens, as one table.
 *
 * Decision 0010: the record gets the whole content column instead of the
 * 434px right half of a split, and `mode` chooses where it renders rather
 * than which component the screen composes. Rows stay real anchors built
 * from `createListDetailLinks`, so the selected record stays in the URL and
 * scroll-preserving navigation continues to work. The selected row (or the
 * off-window pane) carries `data-record-focus` so a deep link can scroll to
 * it instead of leaving the reader at the top of the list.
 *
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
}

export type RecordTableRow = {
	/** Raw values for sorting/filtering, separate from rendered cells. */
	attributes?: Record<`data-${string}`, string>
	values?: Record<string, string | number | boolean | null>
	selectionLabel?: string
	id: string
	/** Omitted for `mode: 'none'`, and while a mutation is in flight. */
	href?: string
	/** Keyed by column key; a missing key renders an empty cell. */
	cells: Record<string, Slot>
	/**
	 * Interactive control after the primary name link. RecordTable wraps
	 * the primary cell in `<SiteLink>`; keep buttons out of that link.
	 */
	primaryAccessory?: Slot
}

/** Synthetic row id for a `/new` create flow unfolded inside the table. */
const recordTableCreateId = '__new__'

/**
 * A create flow (`/new`) has no real row to expand under. Screens pass this
 * instead of building a one-off placeholder row and selected id.
 *
 * When `createRow` is set it always wins over `selectedId`: the synthetic
 * create row is the selection. Callers pass `createRow` only on `/new`.
 */
type RecordTableCreateRow = {
	href?: string
	label: string
}

function resolveRecordTableSelection({
	columns,
	rows,
	selectedId,
	createRow,
}: {
	columns: Array<RecordTableColumn>
	rows: Array<RecordTableRow>
	selectedId?: string | null
	createRow?: RecordTableCreateRow
}): {
	rows: Array<RecordTableRow>
	selectedId?: string | null
} {
	if (!createRow) {
		return { rows, selectedId }
	}
	const primary = columns.find((column) => column.primary) ?? columns[0]
	return {
		rows: [
			{
				id: recordTableCreateId,
				href: createRow.href,
				cells: primary ? { [primary.key]: createRow.label } : {},
			},
			...rows,
		],
		selectedId: recordTableCreateId,
	}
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
	 * `expand` unfolds the record inside the table under its own row,
	 * `pane` renders it below the table, `none` is a table with no selection.
	 * List/detail screens use `expand`, including editors (decision 0028).
	 * `pane` remains for the off-window selection fallback.
	 */
	mode: 'expand' | 'pane' | 'none'
	/**
	 * Names both the region and the table for assistive tech; there is no
	 * visible caption. The region carries it too because an empty collection
	 * renders no table, and the toolbar and count would otherwise sit in an
	 * unnamed part of the page.
	 */
	ariaLabel: string
	columns: Array<RecordTableColumn>
	rows: Array<RecordTableRow>
	selectedId?: string | null
	/**
	 * When set, prepends a selected create row and unfolds `record` under it.
	 * `/new` has no entity id, so without this the editor has nowhere to go
	 * in `expand` (and an empty collection would hide the table entirely).
	 */
	createRow?: RecordTableCreateRow
	/**
	 * The already-built record for `selectedId`. It is a prop rather than a
	 * `renderRecord(row)` callback because every one of these screens loads
	 * the record separately from the list — the detail is a different payload
	 * than the row, not a richer view of it.
	 */
	record?: Slot
	/** Collection controls: search, filters, the sort select. */
	toolbar?: Slot
	countLabel?: string
	/**
	 * A refetch is in flight. Reported in the count slot, which is already on
	 * the page — a page-level "Loading…" line above the table reflowed
	 * everything below it on every keystroke of a search that refetches.
	 */
	busy?: boolean
	/**
	 * The selected record is still being fetched. Off-window selections have
	 * no row to mark, so this keeps `data-record-focus-pending` until the
	 * pane exists. Not-found results must pass false (or omit it).
	 */
	recordLoading?: boolean
	emptyLabel?: string
	emptyContent?: ReactNode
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
	/**
	 * Scroll cap for `pane` and `none`. `expand` ignores it — see below.
	 */
	scrollHeight?: string
	/**
	 * Stack rows as cards below 620px instead of scrolling sideways, for
	 * tables whose rows carry controls a phone reader must reach.
	 */
	stackWhenNarrow?: boolean
}

const defaultScrollHeight = '22rem'

const numericCss: TokenamiProperties = {
	'--text-align': 'right',
	'--font-variant-numeric': 'tabular-nums',
}

const shellCss: TokenamiProperties = {
	'--container-type': 'inline-size',
	'--display': 'grid',
	'--gap': spacing.lg,
	'--min-width': '0',
}

const paneCss: TokenamiProperties = css(getSurfaceCardCss(), {
	'--background': colors.surface,
	'--box-shadow': `0 2px 8px color-mix(in srgb, ${colors.text} 3%, transparent)`,
	'--dark_background': nestedSurfaceDarkCss['--background'],
	'--dark_border-color': nestedSurfaceDarkCss['--border-color'],
	'--dark_box-shadow': `0 2px 8px color-mix(in srgb, ${colors.background} 25%, transparent)`,
	'--padding': 0,
	'--min-width': '0',

	// Clip only the corners; the table scroller owns overflow so wide rows
	// scroll instead of disappearing under the rounded card edge.
	'--overflow': 'clip',
}).style

const tableScrollerCss: TokenamiProperties = {
	'--width': '100%',
	'--min-width': '0',
	'--overflow-x': 'auto',
}

const toolbarCss: TokenamiProperties = {
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--flex-wrap': 'wrap',
	'--padding': `${spacing.sm} ${spacing.md}`,
	'--border-bottom': `1px solid ${colors.borderSubtle}`,

	// Conditional actions share field sizing so appearing buttons do not grow the row.
	'--{&>button:not([data-stack-toggle])}_border-width': '1px',
	'--{&>button:not([data-stack-toggle])}_font-size':
		'var(--_control-font-size, 1rem)',
	'--{&>button:not([data-stack-toggle])}_line-height':
		'var(--_control-line-height, 1.2)',
	'--{&>button:not([data-stack-toggle])}_padding-block': `var(--_control-padding-y, ${spacing.md})`,
	'--{&>button:not([data-stack-toggle])}_min-height':
		'var(--_control-min-height, auto)',
	'--container-620_gap': spacing.xs,
}

const countCss: TokenamiProperties = {
	'--margin': `0 0 0 auto`,
	'--font-size': typography.fontSize.xs,
	'--color': colors.textMuted,
	'--white-space': 'nowrap',
	'--font-variant-numeric': 'tabular-nums',

	// A refetch dims the count rather than replacing its text. The search field
	// beside it is `flex: 1 1 12rem`, so any width change here resizes the box
	// the reader is typing into.
	'--transition': `opacity 120ms ${transitions.easeOut}`,
	'--{&[data-busy]}_opacity': 0.45,
	'--container-620_margin-left': 0,
}

const tableCss: TokenamiProperties = {
	'--width': '100%',
	'--table-layout': 'fixed',
	'--border-collapse': 'collapse',
	'--font-size': typography.fontSize.sm,
}

const headCellCss: TokenamiProperties = {
	'--position': 'sticky',
	'--top': '0',
	'--z-index': 1,
	'--text-align': 'left',
	'--font-size': '0.7rem',
	'--font-weight': 700,
	'--letter-spacing': '0.08em',
	'--text-transform': 'uppercase',
	'--color': colors.textMuted,
	'--padding': `${spacing.xs} ${spacing.md}`,
	'--border-bottom': `1px solid ${colors.borderSubtle}`,
	'--white-space': 'nowrap',
	'--background-color': colors.surface,
}

const cellCss: TokenamiProperties = {
	'--padding': `${spacing.sm} ${spacing.md}`,
	'--border-bottom': `1px solid ${colors.borderSubtle}`,
	'--vertical-align': 'middle',
	'--color': colors.text,
	'--overflow': 'hidden',
	'--text-overflow': 'ellipsis',
}

/** Stacking is an explicit display choice, independent of container width. */
const cardFallbackCss: TokenamiProperties = {
	'--{&_thead}_display': 'none',
	'--{&_table,&_tbody,&_tr,&_td}_display': 'block',
	'--{&_table,&_tbody,&_tr,&_td}_width': 'auto',
	'--{&_tbody_tr[data-record-row]}_padding': 0,
	'--{&_tbody_tr:not([data-record-row])}_border-bottom': `1px solid ${colors.borderSubtle}`,
	'--{&_tbody_tr:not([data-record-row])}_padding': `${spacing.sm} ${spacing.md}`,
	'--{&_td}_text-align': 'left',
	'--{&_td}_white-space': 'normal',
	'--{&_td}_overflow-wrap': 'anywhere',
	'--{&_td}_border-bottom': '0',
	'--{&_td}_padding': '0.1rem 0',
	'--{&_td}_display': 'flex',
	'--{&_td}_gap': spacing.sm,
	'--{&_td}_align-items': 'baseline',
	'--{&_td:not([data-label])::before}_content': 'none',
	'--{&_td::before}_content': 'attr(data-label)',
	'--{&_td::before}_flex': 'none',
	'--{&_td::before}_min-width': '6.5rem',
	'--{&_td::before}_font-size': '0.68rem',
	'--{&_td::before}_font-weight': 700,
	'--{&_td::before}_letter-spacing': '0.07em',
	'--{&_td::before}_text-transform': 'uppercase',
	'--{&_td::before}_color': colors.textMuted,
	'--{&_td[data-primary]}_display': 'block',
	'--{&_td[data-primary]}_font-size': typography.fontSize.base,
	'--{&_td[data-primary]}_margin-bottom': spacing.xs,
	'--{&_td[data-primary]::before}_content': 'none',
	'--{&_tr[data-record-row]>td}_padding': 0,
	'--{&_tr[data-record-row]>td::before}_content': 'none',
}

/** The brief flash on a record a deep link opened; static under reduced motion. */
const recordHighlightCss: TokenamiProperties = {
	'--animation': `var(--anim_record-highlight) ${recordHighlightMs}ms ease-out`,
	'--reduce-motion_animation': 'none',
	'--reduce-motion_outline': `2px solid ${colors.primary}`,
	'--reduce-motion_outline-offset': '-2px',
}

const rowCss: TokenamiProperties = {
	'--selected-row_background-color': colors.primarySoftest,
	'--selected-row_box-shadow': `inset 3px 0 0 ${colors.primary}`,

	// Same offset as `accountSectionCss`: clear the sticky site header when
	// scroll restoration lands on this row.
	'--{&[data-record-focus]}_scroll-margin-top': '5.5rem',
	'--highlight-row_animation': recordHighlightCss['--animation'],
	'--reduce-motion_highlight-row_animation':
		recordHighlightCss['--reduce-motion_animation'],
	'--reduce-motion_highlight-row_outline':
		recordHighlightCss['--reduce-motion_outline'],
	'--reduce-motion_highlight-row_outline-offset':
		recordHighlightCss['--reduce-motion_outline-offset'],
	'--fine-pointer_{&:not([data-selected]):hover}_background-color':
		colors.background,
}

const primaryCellCss: TokenamiProperties = css(cellCss, {
	'--font-weight': 620,
	'--white-space': 'nowrap',
	'--container-620_white-space': 'normal',
	'--container-620_overflow': 'visible',
	'--container-620_overflow-wrap': 'anywhere',
}).style

const rowLinkCss: TokenamiProperties = {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--min-height': '24px',
	'--color': colors.text,
	'--text-decoration': 'none',
	'--hover_text-decoration': 'underline',
}

const [primaryCellContentClass] = css.compose({
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': 'var(--space_xs)',
	'--min-width': '0',
})()

const [recordRowClass] = css.compose({
	'--{&>td}_padding': 0,
	'--{&>td}_background-color': 'var(--color_background)',
	'--{&>td}_box-shadow': 'inset 3px 0 0 var(--color_primary)',
	'--{&>td}_border-bottom': '1px solid var(--color_border-subtle)',
	// The editor (datetime-local, combobox, long help text) must not
	// contribute min-content width back into the table.
	'--{&>td}_min-width': '0',
})()

const emptyCss: TokenamiProperties = {
	'--margin': 0,
	'--padding': spacing.lg,
	'--color': colors.textMuted,
	'--font-size': typography.fontSize.sm,
}

const emptyStateProps = css(emptyCss, {
	'--display': 'grid',
	'--gap': spacing.md,
	'--justify-items': 'start',
})

const emptyActionsCss: TokenamiProperties = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': spacing.sm,
}

/** Padding and rhythm for whatever a screen renders as its record. */
export const recordBodyCss: TokenamiProperties = {
	'--padding': spacing.lg,
	'--display': 'grid',
	'--gap': spacing.lg,
	'--min-width': '0',
	'--max-width': '100%',
}

const footerCss: TokenamiProperties = {
	'--display': 'grid',
	'--padding': spacing.sm,
	'--border-top': `1px solid ${colors.borderSubtle}`,
}

function columnCss(column: RecordTableColumn) {
	return column.align === 'end' && numericCss
}

const RecordTableBodyRow = memo(function RecordTableBodyRow(input: {
	row: RecordTableRow
	columns: Array<RecordTableColumn>
	mode: RecordTableProps['mode']
	selected: boolean
	expanded: boolean
	recordRowId: string
	virtualIndex?: number
	measureElement?: (element: Element | null) => void
	tabIndex?: number
	onFocusRow?: (id: string) => void
	onNavigate?: RecordTableProps['onNavigate']
	pointerHover?: boolean
	selectionCell?: Slot
}) {
	const {
		row,
		columns,
		mode,
		selected,
		expanded,
		recordRowId,
		virtualIndex,
		measureElement,
		tabIndex,
		onFocusRow,
		onNavigate,
		pointerHover,
		selectionCell,
	} = input
	const virtualMode = virtualIndex !== undefined
	return (
		<tr
			{...row.attributes}
			data-index={virtualIndex}
			ref={measureElement}
			aria-rowindex={virtualIndex === undefined ? undefined : virtualIndex + 2}
			data-selected={selected ? 'true' : undefined}
			data-record-focus={selected ? 'true' : undefined}
			{...css(
				rowCss,
				virtualMode &&
					pointerHover === false && { '--hover_background': 'transparent' },
			)}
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
							tabIndex={tabIndex}
							onFocus={onFocusRow ? () => onFocusRow(row.id) : undefined}
							resetScroll={false}
							aria-current={selected ? 'true' : undefined}
							aria-expanded={
								mode === 'expand' ? (expanded ? 'true' : 'false') : undefined
							}
							aria-controls={expanded ? recordRowId : undefined}
							{...css(
								rowLinkCss,
								virtualMode && {
									'--outline': 'none',
									'--box-shadow': 'none',
									'--focus-visible_outline': 'none',
									'--focus-visible_box-shadow': 'none',
								},
							)}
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
						{...css(
							column.primary ? primaryCellCss : cellCss,
							columnCss(column),
						)}
					>
						{primaryLink && row.primaryAccessory ? (
							<span className={primaryCellContentClass}>
								{primaryLink}
								{row.primaryAccessory}
							</span>
						) : (
							(primaryLink ?? content)
						)}
					</td>
				)
			})}
		</tr>
	)
})

export function RecordTable(props: RecordTableProps) {
	const id = useId()
	const [stacked, setStacked] = useState(false)

	{
		const { mode, onNavigate } = props
		const resolved = useMemo(
			() =>
				resolveRecordTableSelection({
					columns: props.columns,
					rows: props.rows,
					selectedId: props.selectedId,
					createRow: props.createRow,
				}),
			[props.columns, props.rows, props.selectedId, props.createRow],
		)
		const model = useRecordTableModel(
			props.columns,
			resolved.rows,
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
			initialRect: { width: 1000, height: 600 },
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

		const selectedId = resolved.selectedId
		const hasSelection = Boolean(props.dataControls?.selection)
		const colSpan = columns.length + Number(hasSelection)
		const selectable = mode !== 'none'
		// `expand` must not cap the list: the record renders inside the
		// scroller, so a max-height traps it in a nested scroll you have to
		// fight to read. `pane` and `none` keep the cap, which is what keeps
		// the record below reachable without a long scroll first.
		const capped = mode !== 'expand'
		const selectedRowVisible =
			selectedId != null && rows.some((row) => row.id === selectedId)
		// `expand` puts the record inside the row it belongs to, which only works
		// while that row is on screen. A deep link, a filter, paging, or a
		// not-found selection leaves a loaded record with no row to unfold under
		// — so it falls back to a pane below the table rather than disappearing.
		const expandedInTable = Boolean(
			mode === 'expand' && props.record && selectedRowVisible,
		)
		const orphanedRecord = Boolean(
			mode === 'expand' && props.record && !expandedInTable,
		)
		// Retry scroll restoration only while an off-window selection is still
		// loading. An in-list row already carries `data-record-focus`; a
		// not-found id must not keep the restorer spinning.
		const focusPending = Boolean(
			selectable &&
			selectedId != null &&
			!props.record &&
			!selectedRowVisible &&
			(props.recordLoading || props.busy),
		)

		const sectionRef = useCallback(
			(section: HTMLElement | null) => {
				if (!section) return
				const target = section.querySelector<HTMLElement>('[data-record-focus]')
				if (
					documentDeepLinkFocus({
						// A fragment (such as #fill-placement) owns the landing spot.
						spaNavigated:
							document.documentElement.hasAttribute('data-spa-nav') ||
							window.location.hash !== '',
						// A create form (`/new`) is not a record a link points at.
						hasTarget: Boolean(target) && selectedId !== recordTableCreateId,
					}) &&
					target
				) {
					revealDeepLinkedRecord(target)
				}
			},
			// oxlint-disable-next-line react/exhaustive-deps -- re-check the deep link when the record moves in or out of the table
			[selectedId, expandedInTable, orphanedRecord],
		)

		const table = (
			// oxlint-disable-next-line kody-custom/no-raw-table -- RecordTable owns its responsive card layout, sorting, and row selection.
			<table
				aria-label={props.ariaLabel}
				aria-rowcount={virtualMode ? rows.length + 1 : undefined}
				{...css(
					tableCss,
					!stacked && {
						'--min-width': `${Math.max(24, columns.length * 10)}rem`,
					},
				)}
			>
				<thead>
					<tr>
						{hasSelection ? (
							<th {...css(headCellCss)} scope="col">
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
						{columns.map((column) => (
							<th
								key={column.key}
								scope="col"
								aria-sort={
									model.getColumn(column.key)!.getIsSorted() === 'asc'
										? 'ascending'
										: model.getColumn(column.key)!.getIsSorted() === 'desc'
											? 'descending'
											: undefined
								}
								{...css(headCellCss, columnCss(column))}
							>
								{model.getColumn(column.key)!.getCanSort() ? (
									// oxlint-disable-next-line kody-custom/prefer-shared-button -- column header sort control that inherits the header text style
									<button
										type="button"
										onClick={model
											.getColumn(column.key)!
											.getToggleSortingHandler()}
										{...css({
											'--color': 'currentColor',
											'--background': 'none',
											'--border': '0',
											'--padding': 0,
											'--cursor': 'pointer',
										})}
									>
										{column.label}{' '}
										<span aria-hidden="true">
											{model.getColumn(column.key)!.getIsSorted() === 'desc'
												? '↓'
												: model.getColumn(column.key)!.getIsSorted() === 'asc'
													? '↑'
													: '↕'}
										</span>
									</button>
								) : (
									column.label
								)}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{renderedRows.flatMap(({ row, rowIndex }) => {
						const selected = virtualMode
							? row.id === focusedId
							: selectable && row.id === selectedId
						const recordRowId = `${id}-record-${row.id}`
						// A selected row with no record yet (still loading, or the detail
						// 404'd) renders no record row, so the link must not claim an
						// expanded region that is not in the DOM.
						const expanded = Boolean(
							selected && mode === 'expand' && props.record,
						)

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
								props.rowGroup(rows[rowIndex - 1]!) !== props.rowGroup(row)) ? (
								<tr key={`group-${row.id}`}>
									<th
										colSpan={colSpan}
										scope="rowgroup"
										{...css(headCellCss, { '--position': 'static' })}
									>
										{props.rowGroup(row)}
									</th>
								</tr>
							) : null,
							<RecordTableBodyRow
								key={row.id}
								row={row}
								columns={columns}
								mode={mode}
								selected={selected}
								expanded={expanded}
								recordRowId={recordRowId}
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
								onNavigate={onNavigate}
								selectionCell={
									hasSelection ? (
										<td {...css(cellCss)}>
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
							expanded ? (
								<tr
									key={`${row.id}-record`}
									id={recordRowId}
									data-record-row="true"
									className={recordRowClass}
								>
									<td colSpan={colSpan}>{props.record}</td>
								</tr>
							) : null,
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
			</table>
		)

		const controls =
			props.toolbar ||
			props.countLabel ||
			props.dataControls ||
			rows.length > 0 ? (
				<div
					key="record-table-toolbar"
					{...css(
						toolbarCss,
						props.compactToolbar && {
							'--padding': 0,
							'--border-bottom': '0',
							'--flex': 1,
							'--flex-wrap': 'nowrap',
							'--min-width': '0',
						},
					)}
				>
					{props.toolbar}

					{props.dataControls ? (
						<RecordTableDataControls
							model={model}
							iconOnly={props.compactToolbar}
							columns={props.columns}
							options={props.dataControls}
						/>
					) : null}
					{props.countLabel ? (
						<p {...css(countCss)} data-busy={props.busy ? 'true' : undefined}>
							{props.countLabel}
						</p>
					) : null}
					<Button
						hidden={virtualMode}
						type="button"
						variant="secondary"
						size="xs"
						iconOnly
						data-stack-toggle=""
						aria-label="Stack rows"
						aria-pressed={stacked}
						title={stacked ? 'Show table rows' : 'Stack rows'}
						onClick={() => setStacked((value) => !value)}
						{...css({
							'--margin-inline-start': props.countLabel ? undefined : 'auto',
							'--display': virtualMode ? 'none' : undefined,
							'--pressed_background-color': colors.primarySoftest,
						})}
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
								d={stacked ? 'M1.5 6h13M1.5 10h13' : 'M1.5 6h13M6 6v8M10.5 6v8'}
							/>
						</svg>
					</Button>
					{/*
					 * Out of flow, so announcing the refetch costs no layout.
					 * Polite because this narrates something the reader started;
					 * assertive would interrupt their own typing.
					 */}
					<span className={visuallyHiddenClass} aria-live="polite">
						{props.busy ? 'Updating…' : ''}
					</span>
				</div>
			) : null

		return (
			<section
				ref={sectionRef}
				aria-label={props.ariaLabel}
				aria-busy={props.busy ? 'true' : undefined}
				data-record-focus-pending={focusPending ? 'true' : undefined}
				{...css(
					shellCss,
					virtualMode && {
						'--display': 'flex',
						'--flex-direction': 'column',
						'--flex': 1,
						'--min-height': '0',
						'--gap': 0,
					},
				)}
			>
				<div
					data-joined=""
					{...css(
						paneCss,
						virtualMode && {
							'--display': 'flex',
							'--flex-direction': 'column',
							'--flex': 1,
							'--min-height': '0',
							'--border': '0',
							'--border-radius': '0',
							'--box-shadow': 'none',
						},
						props.dense && {
							'--border-radius': '0.375rem',
							'--box-shadow': 'none',
							'--background-image': 'none',
							'--{&_table}_table-layout': 'auto',
							'--{&_table}_font-size': '0.8rem',
							'--{&_td,&_th}_padding': `${spacing.sm} ${spacing.sm}`,
							'--{&_th}_text-transform': 'none',
							'--{&_th}_letter-spacing': '0',
							'--{&_th}_font-weight': 500,
						},
						stacked && cardFallbackCss,
						props.surface === 'plain' && {
							'--background': 'transparent',
							'--border': '0',
							'--border-radius': '0',
							'--box-shadow': 'none',
							'--{&_th}_background-color': colors.background,
							'--dark_background': 'transparent',
							'--dark_box-shadow': 'none',
						},
						props.stackWhenNarrow &&
							!stacked && {
								'--container-620_{&_thead}_display':
									cardFallbackCss['--{&_thead}_display'],
								'--container-620_{&_table,&_tbody,&_tr,&_td}_display':
									cardFallbackCss['--{&_table,&_tbody,&_tr,&_td}_display'],
								'--container-620_{&_table,&_tbody,&_tr,&_td}_width':
									cardFallbackCss['--{&_table,&_tbody,&_tr,&_td}_width'],
								'--container-620_{&_tbody_tr[data-record-row]}_padding':
									cardFallbackCss['--{&_tbody_tr[data-record-row]}_padding'],
								'--container-620_{&_tbody_tr:not([data-record-row])}_border-bottom':
									cardFallbackCss[
										'--{&_tbody_tr:not([data-record-row])}_border-bottom'
									],
								'--container-620_{&_tbody_tr:not([data-record-row])}_padding':
									cardFallbackCss[
										'--{&_tbody_tr:not([data-record-row])}_padding'
									],
								'--container-620_{&_td}_text-align':
									cardFallbackCss['--{&_td}_text-align'],
								'--container-620_{&_td}_white-space':
									cardFallbackCss['--{&_td}_white-space'],
								'--container-620_{&_td}_overflow-wrap':
									cardFallbackCss['--{&_td}_overflow-wrap'],
								'--container-620_{&_td}_border-bottom':
									cardFallbackCss['--{&_td}_border-bottom'],
								'--container-620_{&_td}_padding':
									cardFallbackCss['--{&_td}_padding'],
								'--container-620_{&_td}_display':
									cardFallbackCss['--{&_td}_display'],
								'--container-620_{&_td}_gap': cardFallbackCss['--{&_td}_gap'],
								'--container-620_{&_td}_align-items':
									cardFallbackCss['--{&_td}_align-items'],
								'--container-620_{&_td:not([data-label])::before}_content':
									cardFallbackCss['--{&_td:not([data-label])::before}_content'],
								'--container-620_{&_td::before}_content':
									cardFallbackCss['--{&_td::before}_content'],
								'--container-620_{&_td::before}_flex':
									cardFallbackCss['--{&_td::before}_flex'],
								'--container-620_{&_td::before}_min-width':
									cardFallbackCss['--{&_td::before}_min-width'],
								'--container-620_{&_td::before}_font-size':
									cardFallbackCss['--{&_td::before}_font-size'],
								'--container-620_{&_td::before}_font-weight':
									cardFallbackCss['--{&_td::before}_font-weight'],
								'--container-620_{&_td::before}_letter-spacing':
									cardFallbackCss['--{&_td::before}_letter-spacing'],
								'--container-620_{&_td::before}_text-transform':
									cardFallbackCss['--{&_td::before}_text-transform'],
								'--container-620_{&_td::before}_color':
									cardFallbackCss['--{&_td::before}_color'],
								'--container-620_{&_td[data-primary]}_display':
									cardFallbackCss['--{&_td[data-primary]}_display'],
								'--container-620_{&_td[data-primary]}_font-size':
									cardFallbackCss['--{&_td[data-primary]}_font-size'],
								'--container-620_{&_td[data-primary]}_margin-bottom':
									cardFallbackCss['--{&_td[data-primary]}_margin-bottom'],
								'--container-620_{&_td[data-primary]::before}_content':
									cardFallbackCss['--{&_td[data-primary]::before}_content'],
								'--container-620_{&_tr[data-record-row]>td}_padding':
									cardFallbackCss['--{&_tr[data-record-row]>td}_padding'],
								'--container-620_{&_tr[data-record-row]>td::before}_content':
									cardFallbackCss[
										'--{&_tr[data-record-row]>td::before}_content'
									],
								'--container-620_{&_table}_min-width': '0',

								// The selection checkbox sits beside the card, not on a line of its own.
								'--container-620_{&_tbody_tr:has(>td[data-primary])}_display':
									'grid',
								'--container-620_{&_tbody_tr:has(>td[data-primary])}_grid-template-columns':
									'auto minmax(0, 1fr)',
								'--container-620_{&_tbody_tr:has(>td[data-primary])}_column-gap':
									spacing.sm,
								'--container-620_{&_tbody_tr:has(>td[data-primary])}_align-items':
									'center',
								'--container-620_{&_tbody_tr>td}_grid-column': 2,
								'--container-620_{&_tbody_tr>td:not([data-label])}_grid-column': 1,
								'--container-620_{&_tbody_tr>td:not([data-label])}_grid-row':
									'1 / span 8',
								'--container-620_{&_tbody_tr>td:not([data-label])}_align-self':
									'start',
							},
					)}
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
						{...css(
							virtualMode
								? {
										'--flex': 1,
										'--min-height': '0',
										'--display': 'flex',
										'--flex-direction': 'column',
									}
								: undefined,
						)}
					>
						{rows.length === 0 ? (
							(props.emptyContent ??
							(props.emptyAction ? (
								<div {...emptyStateProps} data-testid="record-table-empty">
									<p {...css({ '--margin': 0 })}>
										{props.emptyLabel ?? 'Nothing to show yet.'}
									</p>
									<div {...css(emptyActionsCss)}>{props.emptyAction}</div>
								</div>
							) : (
								<p {...css(emptyCss)}>
									{props.emptyLabel ?? 'Nothing to show yet.'}
								</p>
							)))
						) : (
							<div
								role="region"
								aria-label={`${props.ariaLabel} rows`}
								ref={scrollElement}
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
								data-table-scroller
								{...css(
									tableScrollerCss,
									virtualMode
										? {
												'--flex': 1,
												'--min-height': '0',
												'--overflow-y': 'auto',
											}
										: {},
									capped && !props.dataControls
										? {
												'--max-height':
													props.scrollHeight ?? defaultScrollHeight,
												'--overflow-y': 'auto',
											}
										: undefined,
								)}
							>
								{table}
							</div>
						)}
					</div>
					{props.dataControls && !virtualMode ? (
						<RecordTablePagination model={model} />
					) : null}
					{props.footer ? <div {...css(footerCss)}>{props.footer}</div> : null}
				</div>
				{(mode === 'pane' || orphanedRecord) && props.record ? (
					<div
						data-record-focus={orphanedRecord ? 'true' : undefined}
						{...css(paneCss, {
							'--scroll-margin-top': '5.5rem',
							'--highlight-row_animation': recordHighlightCss['--animation'],
							'--reduce-motion_highlight-row_animation':
								recordHighlightCss['--reduce-motion_animation'],
							'--reduce-motion_highlight-row_outline':
								recordHighlightCss['--reduce-motion_outline'],
							'--reduce-motion_highlight-row_outline-offset':
								recordHighlightCss['--reduce-motion_outline-offset'],
						})}
					>
						{props.record}
					</div>
				) : null}
			</section>
		)
	}
}
