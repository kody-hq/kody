/** @jsxImportSource @emotion/react */
import {
	defaultRangeExtractor,
	observeElementOffset,
	useVirtualizer,
} from '@tanstack/react-virtual'
import { useRef, useState, type ReactNode } from 'react'
import { useLayoutMeasure } from '../lib/primitives.ts'
import { serverWindow } from '../components/virtual-collection.tsx'

/**
 * Workspaces up to this size render every row, so the browser's own find,
 * print, and select all cover the whole list. Larger ones render a window.
 */
const windowThreshold = 300
const rowHeight = 28
const rowGap = 2

type ExplorerRow = { file: { id: string } }
type ExplorerRowsProps<Row extends ExplorerRow> = {
	rows: Array<Row>
	currentId?: string
	/** Returns the keyed `[data-workspace-item]` element, `rowHeight` tall. */
	renderRow: (row: Row) => ReactNode
}

/** File rows of the explorer. Render inside its `nav`, whose parent scrolls. */
export function FilesExplorerRows<Row extends ExplorerRow>({
	fileCount,
	hasMore = false,
	...props
}: ExplorerRowsProps<Row> & { fileCount: number; hasMore?: boolean }) {
	// Decided once, from every file rather than the listed ones. Crossing the
	// threshold later would replace each row and drop focus from the open one.
	const [windowed] = useState(hasMore || fileCount > windowThreshold)
	if (!windowed) return props.rows.map((row) => props.renderRow(row))
	return props.rows.length > 0 && <WindowedRows {...props} />
}

function WindowedRows<Row extends ExplorerRow>({
	rows,
	currentId,
	renderRow,
}: ExplorerRowsProps<Row>) {
	const list = useRef<HTMLDivElement>(null)
	const [listTop, setListTop] = useState(0)
	// The row last focused or pressed. Unmounting it loses focus and the
	// element a closing menu returns to.
	const [heldId, setHeldId] = useState<string>()
	// The rows a drag entered last, newest first. The browser enters the next
	// row before it leaves the previous one, and an unmounted row never gets the
	// leave event the page counts, so both stay.
	const [draggedOver, setDraggedOver] = useState<Array<string | undefined>>([])
	const scroller = () => list.current?.closest('nav')?.parentElement ?? null
	const indexOf = (id: string | undefined) =>
		id ? rows.findIndex((row) => row.file.id === id) : -1
	const held = indexOf(heldId)
	const pinned = [
		// Tab enters the list at its first or last row, and leaves the held row
		// for its neighbors, wherever the list is scrolled.
		0,
		rows.length - 1,
		...(held < 0 ? [] : [held - 1, held, held + 1]),
		// The explorer scrolls to this row on open.
		indexOf(currentId),
		...draggedOver.map(indexOf),
	].filter((index) => index >= 0 && index < rows.length)

	const virtual = useVirtualizer({
		count: rows.length,
		getScrollElement: scroller,
		estimateSize: () => rowHeight,
		gap: rowGap,
		scrollMargin: listTop,
		overscan: 8,
		initialRect: { ...serverWindow, width: 232 },
		// Start from where the reader scrolled before hydration, not the top.
		observeElementOffset: (instance, report) => {
			const stop = observeElementOffset(instance, report)
			report(instance.scrollElement?.scrollTop ?? 0, false)
			return stop
		},
		rangeExtractor: (range) =>
			[...new Set([...defaultRangeExtractor(range), ...pinned])].sort(
				(a, b) => a - b,
			),
	})

	// Apps & Packages sits above the rows and grows when it opens or loads. A
	// search can also move the rows without resizing the nav, so the row count
	// re-measures too.
	useLayoutMeasure(() => {
		const nav = list.current?.closest('nav')
		if (!nav) return
		const measure = () => {
			const box = scroller()
			if (!list.current || !box) return
			setListTop(
				Math.round(
					list.current.getBoundingClientRect().top -
						box.getBoundingClientRect().top +
						box.scrollTop,
				),
			)
		}
		measure()
		const observer = new ResizeObserver(measure)
		observer.observe(nav)
		return () => observer.disconnect()
	}, [rows.length])

	const rowId = (target: EventTarget) =>
		(target as Element).closest<HTMLElement>('[data-workspace-item]')?.dataset
			.workspaceItem
	return (
		<div
			ref={list}
			role="list"
			css={{ position: 'relative', minWidth: 0 }}
			style={{ height: virtual.getTotalSize() }}
			onFocusCapture={(event) => setHeldId(rowId(event.target))}
			onPointerDownCapture={(event) => setHeldId(rowId(event.target))}
			onDragEnterCapture={(event) => {
				const entered = rowId(event.target)
				setDraggedOver(([previous]) => [entered, previous])
			}}
		>
			{virtual.getVirtualItems().map(({ index, start }) => {
				const row = rows[index]
				return (
					row && (
						<div
							key={row.file.id}
							role="listitem"
							aria-setsize={rows.length}
							aria-posinset={index + 1}
							css={{ position: 'absolute', insetInline: 0 }}
							style={{ top: start - listTop }}
						>
							{renderRow(row)}
						</div>
					)
				)
			})}
		</div>
	)
}
