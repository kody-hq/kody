import { useListState } from './record-navigation.tsx'
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { useExternalInstanceSync } from '../lib/primitives.ts'
import { useHydrated } from '../components/use-hydrated.ts'
import {
	columnFilteringFeature,
	globalFilteringFeature,
	rowSortingFeature,
	rowPaginationFeature,
	columnVisibilityFeature,
	rowSelectionFeature,
	createFilteredRowModel,
	createSortedRowModel,
	createPaginatedRowModel,
	filterFn_includesString,
	tableFeatures,
	useTable,
	functionalUpdate,
	type ColumnDef,
	type SortingState,
	type ColumnFiltersState,
	type PaginationState,
	type RowSelectionState,
	type ColumnVisibilityState,
} from '@tanstack/react-table'
import type { RecordTableColumn, RecordTableRow } from './record-table.tsx'

export type RecordTableState = {
	sorting: SortingState
	columnFilters: ColumnFiltersState
	globalFilter: string
	pagination: PaginationState
}
/**
 * Turns RecordTable into a datagrid: header sorting, column choice, search,
 * paging, selection, and CSV export, all from TanStack Table.
 *
 * State is partly controlled. Pass a piece in `state` when the screen owns it
 * (a URL search param, a server query); the table keeps every piece you leave
 * out. `dataControls={{}}` is a complete client-side grid.
 */
export type RecordTableOptions = {
	scrollMode?: 'virtual'

	state?: Partial<RecordTableState>
	/** Seeds the pieces the table owns. */
	initialState?: Partial<RecordTableState>
	/** Reports every change, controlled or not. */
	onStateChange?: (patch: Partial<RecordTableState>) => void
	/**
	 * A search box over the searchable columns, for screens that do not render
	 * their own. Ignored while `state.globalFilter` is controlled.
	 */
	search?: { label: string; placeholder?: string }
	/**
	 * Rows per page when the table pages its rows. `false` shows every row,
	 * for lists that load more on demand. Default 25.
	 */
	pageSize?: number | false
	/**
	 * Header sorting. Turn it off where the loaded rows are only part of the
	 * collection, because sorting a partial list misleads.
	 */
	sorting?: boolean
	/** Offers "Export CSV" of the filtered, sorted rows under this file name. */
	exportName?: string
	/**
	 * Reads every matching row for the export when the server holds more than
	 * the table has loaded. Without it the export covers the loaded rows.
	 */
	exportRows?: () => Promise<Array<RecordTableRow>>
	/** Server mode trusts the supplied page and total, without processing it again. */
	manual?: boolean
	rowCount?: number
	/** Visibility preferences are scoped to this stable table identifier. */
	visibilityKey?: string
	defaultHidden?: Array<string>
	selection?: {
		value: RowSelectionState
		onChange: (value: RowSelectionState) => void
		canSelect?: (row: RecordTableRow) => boolean
		/** IDs include selections on unloaded server pages; rows include loaded records only. */
		actions: (
			selected: Array<RecordTableRow>,
			selectedIds: Array<string>,
		) => ReactNode
	}
}
const recordTableFeatures = tableFeatures({
	columnFilteringFeature,
	globalFilteringFeature,
	rowSortingFeature,
	rowPaginationFeature,
	columnVisibilityFeature,
	rowSelectionFeature,
	filteredRowModel: createFilteredRowModel(),
	sortedRowModel: createSortedRowModel(),
	paginatedRowModel: createPaginatedRowModel(),
	filterFns: { includesString: filterFn_includesString },
})
const emptySelection: RowSelectionState = {}
const emptyState: Partial<RecordTableState> = {}
const recordTableDefaultPageSize = 25

export function useRecordTableModel(
	columns: Array<RecordTableColumn>,
	rows: Array<RecordTableRow>,
	options?: RecordTableOptions,
) {
	const [defaultVisibility] = useState<ColumnVisibilityState>(() =>
		Object.fromEntries(
			(options?.defaultHidden ?? []).map((key) => [key, false]),
		),
	)
	const storageKey = options?.visibilityKey
		? `record-table:${options.visibilityKey}:columns`
		: null
	const hydrated = useHydrated()
	const saved = useMemo(
		() => (hydrated && storageKey ? readSavedVisibility(storageKey) : null),
		[hydrated, storageKey],
	)
	const [chosen, setChosen] = useState<{
		key: string | null
		value: ColumnVisibilityState
	} | null>(null)
	const visibility =
		(chosen?.key === storageKey ? chosen.value : null) ??
		saved ??
		defaultVisibility
	function setVisibility(value: ColumnVisibilityState) {
		setChosen({ key: storageKey, value })
	}
	const enabled = Boolean(options)
	const paged = options?.pageSize !== false
	const [owned, setOwned] = useListState<RecordTableState>(
		options?.visibilityKey && `grid:${options.visibilityKey}`,
		() => ({
			sorting: [],
			columnFilters: [],
			globalFilter: '',
			...options?.initialState,
			pagination: {
				pageIndex: 0,
				pageSize:
					typeof options?.pageSize === 'number'
						? options.pageSize
						: recordTableDefaultPageSize,
				...options?.initialState?.pagination,
			},
		}),
	)
	const controlled = options?.state ?? emptyState
	const state: RecordTableState = {
		sorting: controlled.sorting ?? owned.sorting,
		columnFilters: controlled.columnFilters ?? owned.columnFilters,
		globalFilter: controlled.globalFilter ?? owned.globalFilter,
		pagination: controlled.pagination ?? owned.pagination,
	}
	const onStateChange = options?.onStateChange
	const change = useCallback(
		(patch: Partial<RecordTableState>) => {
			setOwned((current) => ({ ...current, ...patch }))
			onStateChange?.(patch)
		},
		[onStateChange, setOwned],
	)
	const defs = useMemo<
		Array<ColumnDef<typeof recordTableFeatures, RecordTableRow>>
	>(
		() =>
			columns.map((column) => ({
				id: column.key,
				accessorFn: (row) => recordTableCellValue(row, column.key),
				enableSorting:
					enabled && options?.sorting !== false && column.sortable !== false,
				sortFn:
					column.sortType === 'number'
						? (a, b, id) => compareRecordNumbers(a.getValue(id), b.getValue(id))
						: (a, b, id) => compareRecordText(a.getValue(id), b.getValue(id)),
				enableHiding: !column.primary && column.hideable !== false,
				enableGlobalFilter: column.searchable !== false,
				filterFn: column.filter
					? (row, id, value) =>
							column.filter!(row.getValue(id), value, row.original)
					: 'includesString',
			})),
		[columns, enabled, options?.sorting],
	)
	const model = useTable({
		features: recordTableFeatures,
		columns: defs,
		data: rows,
		getRowId: (row) => row.id,
		manualPagination:
			!options || options.manual || options.scrollMode === 'virtual' || !paged,
		manualSorting: !options || options.manual,
		manualFiltering: !options || options.manual,
		rowCount: options?.manual ? options.rowCount : undefined,
		autoResetPageIndex: false,
		enableSortingRemoval: false,
		enableRowSelection: options?.selection
			? (row) => options.selection?.canSelect?.(row.original) ?? true
			: false,
		state: {
			...(options ? state : null),
			columnVisibility: {
				...visibility,
				...Object.fromEntries(
					columns
						.filter((column) => column.primary || column.hideable === false)
						.map((column) => [column.key, true]),
				),
			},
			rowSelection: options?.selection?.value ?? emptySelection,
		},
		onSortingChange: (updater) =>
			options &&
			change({
				sorting: functionalUpdate(updater, state.sorting),
				pagination: { ...state.pagination, pageIndex: 0 },
			}),
		onColumnFiltersChange: (updater) =>
			options &&
			change({
				columnFilters: functionalUpdate(updater, state.columnFilters),
				pagination: { ...state.pagination, pageIndex: 0 },
			}),
		onGlobalFilterChange: (updater) =>
			options &&
			change({
				globalFilter: functionalUpdate(updater, state.globalFilter),
				pagination: { ...state.pagination, pageIndex: 0 },
			}),
		onPaginationChange: (updater) =>
			options &&
			change({
				pagination: functionalUpdate(updater, state.pagination),
			}),
		onRowSelectionChange: (updater) =>
			options?.selection?.onChange(
				functionalUpdate(updater, options.selection.value),
			),
		onColumnVisibilityChange: (updater) => {
			const next = functionalUpdate(updater, visibility)
			setVisibility(next)
			if (storageKey) {
				try {
					localStorage.setItem(storageKey, JSON.stringify(next))
				} catch {
					/* Optional preference storage. */
				}
			}
		},
		globalFilterFn: (row, id, value) =>
			String(row.getValue(id) ?? '')
				.toLowerCase()
				.includes(String(value).trim().toLowerCase()),
	})
	// Direct links and deletions can leave a requested page beyond the new final page.
	const lastPage = Math.max(0, model.getPageCount() - 1)
	useExternalInstanceSync(() => {
		if (options && state.pagination.pageIndex > lastPage)
			change({
				pagination: { ...state.pagination, pageIndex: lastPage },
			})
	}, [options, lastPage, state.pagination, change])
	return model
}

/** What a cell sorts, searches, and exports as. */
export function recordTableCellValue(row: RecordTableRow, key: string) {
	const cell = row.cells[key]
	return (
		row.values?.[key] ??
		(typeof cell === 'string' || typeof cell === 'number' ? cell : '')
	)
}

const recordTextCollator = new Intl.Collator(undefined, {
	numeric: true,
	sensitivity: 'base',
})

/**
 * Natural order, as file managers sort names: case does not matter, digits
 * come before letters, and "file2" comes before "file10".
 */
export function compareNaturalText(a: string, b: string) {
	return recordTextCollator.compare(a, b)
}

/** Numbers and booleans compare by value; everything else as natural text. */
export function compareRecordText(a: unknown, b: unknown) {
	if (
		(typeof a === 'number' && typeof b === 'number') ||
		(typeof a === 'boolean' && typeof b === 'boolean')
	)
		return a === b ? 0 : a < b ? -1 : 1
	return compareNaturalText(String(a ?? ''), String(b ?? ''))
}

/** Placeholders such as "n/a" rank together below every number. */
export function compareRecordNumbers(a: unknown, b: unknown) {
	const left = typeof a === 'number' && !Number.isNaN(a) ? a : null
	const right = typeof b === 'number' && !Number.isNaN(b) ? b : null
	if (left === right) return 0
	if (left === null) return -1
	if (right === null) return 1
	return left < right ? -1 : 1
}

function readSavedVisibility(storageKey: string): ColumnVisibilityState | null {
	try {
		const saved: unknown = JSON.parse(
			localStorage.getItem(storageKey) ?? 'null',
		)
		if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return null
		return Object.fromEntries(
			Object.entries(saved).filter(([, value]) => typeof value === 'boolean'),
		)
	} catch {
		/* Storage can be unavailable. The table shows its default columns. */
		return null
	}
}
