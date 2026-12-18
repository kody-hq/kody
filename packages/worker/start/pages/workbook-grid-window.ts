import { useState, type RefObject } from 'react'
import { useLayoutMeasure } from '../lib/primitives.ts'
import type { WorkspaceWorkbook } from '#universal/workspace-workbook.ts'

// Advance in half-margin steps so scrolling a pixel doesn't rebuild a row.
export function visibleWorkbookLines(
	sizes: ReadonlyArray<number>,
	offset: number,
	extent: number,
	margin: number,
	previous: readonly [number, number],
): readonly [number, number] {
	const step = margin / 2
	const from = Math.floor(offset / step) * step - margin
	const to = Math.ceil((offset + extent) / step) * step + margin
	let first = 0
	let last = 0
	let position = 0
	for (const [index, size] of sizes.entries()) {
		if (position >= to) break
		position += size
		if (position <= from) first = index + 1
		last = index + 1
	}
	return first === previous[0] && last === previous[1]
		? previous
		: [first, last]
}
const initialWindow = {
	rows: [0, 24] as const,
	columns: [0, 14] as const,
}

function setPixels(element: HTMLElement, name: string, value: number) {
	const pixels = value + 'px'
	if (element.style.getPropertyValue(name) !== pixels)
		element.style.setProperty(name, pixels)
}

export function useWorkbookGridWindow(
	tableRef: RefObject<HTMLTableElement | null>,
	scrollerRef: RefObject<HTMLDivElement | null>,
	sheet: WorkspaceWorkbook['sheets'][number] | undefined,
) {
	const [viewport, setViewport] = useState<{
		rows: readonly [number, number]
		columns: readonly [number, number]
	}>(initialWindow)
	const windowed = !!sheet && sheet.rows.length * sheet.columns.length > 640
	useLayoutMeasure(() => {
		const table = tableRef.current
		const panel = scrollerRef.current
		const header = table?.tHead?.rows[0]
		const body = table?.tBodies[0]
		if (!table || !header || !body || !panel || !sheet) return
		const frozenRows = Number(sheet.frozenRow ?? 0)
		const frozenColumns = Number(sheet.frozenColumn ?? 0)
		const columns = Array.from(header.cells)
		let frame: number | undefined
		const measure = () => {
			// Snapshot all dimensions first. A style change followed by a layout
			// read for every column forces the browser to lay out the whole grid.
			// React replaces the row when it enters or leaves the viewport.
			const rows = Array.from(body.rows)
			const headerHeight = header.getBoundingClientRect().height
			const heights = (windowed ? rows : rows.slice(0, frozenRows)).map(
				(row) => row.getBoundingClientRect().height,
			)
			const widths = columns.map(
				(column) => column.getBoundingClientRect().width,
			)
			const { scrollLeft, scrollTop, clientWidth, clientHeight } = panel
			if (windowed && clientWidth && clientHeight) {
				setViewport((previous) => {
					const rows = visibleWorkbookLines(
						heights,
						scrollTop - headerHeight,
						clientHeight,
						144,
						previous.rows,
					)
					const columns = visibleWorkbookLines(
						widths.slice(1),
						scrollLeft - widths[0]!,
						clientWidth,
						224,
						previous.columns,
					)
					return rows === previous.rows && columns === previous.columns
						? previous
						: { rows, columns }
				})
			}
			let top = headerHeight
			for (let i = 0; i < frozenRows && i < rows.length; i++) {
				setPixels(rows[i]!, '--frozen-row-top', top)
				top += heights[i]!
			}
			let left = widths[0] ?? 0
			for (let i = 1; i < widths.length; i++) {
				setPixels(table, '--workbook-column-width-' + (i - 1), widths[i]!)
				if (i <= frozenColumns) {
					setPixels(table, '--frozen-column-' + (i - 1), left)
					left += widths[i]!
				}
			}
			setPixels(table, '--frozen-rows-height', top)
			setPixels(table, '--frozen-columns-width', left)
		}
		const schedule = () => {
			frame ??= requestAnimationFrame(() => {
				frame = undefined
				measure()
			})
		}
		measure()
		const observer = new ResizeObserver(schedule)
		for (const element of [
			panel,
			table,
			header,
			...Array.from(body.rows).slice(0, frozenRows),
			...columns,
		])
			observer.observe(element)
		if (windowed) panel.addEventListener('scroll', schedule)
		return () => {
			observer.disconnect()
			panel.removeEventListener('scroll', schedule)
			if (frame !== undefined) cancelAnimationFrame(frame)
		}
	}, [sheet, windowed])
	return windowed ? viewport : undefined
}
