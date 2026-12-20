import { css } from '@tokenami/css'
import { useRef, type KeyboardEvent } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { spacing, colors } from '#universal/styles/tokens.ts'
import {
	type summarizeWorkbookPivot,
	workbookPivotRowLabel,
} from '#universal/workspace-workbook.ts'

type PivotResult = NonNullable<ReturnType<typeof summarizeWorkbookPivot>>
const rowHeight = 34
const headerHeight = 38
const rowLabelWidth = 172
const columnWidth = 144

export function pivotDetailCellProps(open?: () => void) {
	if (!open) return
	return {
		tabIndex: 0,
		title: 'Double-click or press Enter to show source rows',
		onDoubleClick: open,
		onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
			if (event.key === 'Enter' && !event.repeat) {
				event.preventDefault()
				open()
			}
		},
	}
}

export function WorkbookPivotMatrix({
	result,
	rowHeading,
	compactRows,
	hideRepeatedRowLabels,
	valueHeadings,
	showTotalsRow,
	showTotalsColumn,
	number,
	onDetails,
}: {
	result: PivotResult
	rowHeading: string
	compactRows?: boolean
	hideRepeatedRowLabels?: boolean
	valueHeadings: Array<string>
	showTotalsRow: boolean
	showTotalsColumn: boolean
	onDetails?: (rowLabels?: Array<string>, columnLabels?: Array<string>) => void
	number: (
		value: number | undefined,
		index: number,
		row: number | undefined,
		column: number | undefined,
	) => string
}) {
	const scroll = useRef<HTMLDivElement>(null)
	const groups = result.columns ?? []
	const measureCount = valueHeadings.length
	const columnCount = (groups.length + Number(showTotalsColumn)) * measureCount
	const rowCount = result.rows.length + Number(showTotalsRow)
	const groupAt = (index: number) => groups[Math.floor(index / measureCount)]
	const horizontal = useVirtualizer({
		horizontal: true,
		count: columnCount,
		getScrollElement: () => scroll.current,
		estimateSize: () => columnWidth,
		getItemKey: (index) =>
			JSON.stringify([groupAt(index)?.key ?? null, index % measureCount]),
		paddingStart: rowLabelWidth,
		overscan: 3,
		initialRect: { width: 560, height: 360 },
	})
	const vertical = useVirtualizer({
		count: rowCount,
		getScrollElement: () => scroll.current,
		estimateSize: () => rowHeight,
		getItemKey: (index) => result.rows[index]?.key ?? 'Grand total',
		paddingStart: headerHeight,
		overscan: 5,
		initialRect: { width: 560, height: 360 },
	})
	const columns = horizontal.getVirtualItems()
	const width = horizontal.getTotalSize()
	const cellCss = {
		'--box-sizing': 'border-box',
		'--height': '100%',
		'--padding': `calc(${spacing.xs} * 6 / 4) ${spacing.sm}`,
		'--overflow': 'hidden',
		'--text-overflow': 'ellipsis',
		'--white-space': 'nowrap',
		'--border-bottom': `1px solid ${colors.borderSubtle}`,
	} as const
	const labelCss = css(cellCss, {
		'--position': 'sticky',
		'--left': '0',
		'--z-index': 1,
		'--width': `${rowLabelWidth}px`,
		'--border-inline-end': `1px solid ${colors.borderSubtle}`,
	}).style
	return (
		<div
			ref={scroll}
			role="region"
			aria-label="Scrollable pivot results"
			// oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Keyboard users need to scroll the virtualized pivot results.
			tabIndex={0}
			{...css({
				'--overflow': 'auto',
				'--max-height': 'min(45vh, 440px)',
				'--min-width': '0',
			})}
		>
			<div
				role="table"
				aria-label="Pivot results"
				aria-colcount={columnCount + 1}
				aria-rowcount={rowCount + 1}
				{...css(
					{ '--position': 'relative' },
					{
						'--height': `${vertical.getTotalSize()}px`,
						'--width': `${width}px`,
					},
				)}
			>
				<div
					role="row"
					aria-rowindex={1}
					{...css({
						'--position': 'sticky',
						'--top': '0',
						'--z-index': 2,
						'--height': `${headerHeight}px`,
						'--background': colors.surface,
						'--font-weight': 600,
					})}
				>
					<div
						role="columnheader"
						aria-colindex={1}
						{...css(labelCss, { '--background': colors.surface })}
						title={rowHeading}
					>
						{rowHeading}
					</div>
					{columns.map((column) => {
						const group = groupAt(column.index)
						const category = group
							? group.labels.map((label) => label || '(Blank)').join(' · ')
							: 'Grand total'
						const heading =
							category + ' · ' + valueHeadings[column.index % measureCount]
						return (
							<div
								key={column.key}
								role="columnheader"
								aria-colindex={column.index + 2}
								title={heading}
								{...css(
									cellCss,
									{ '--position': 'absolute', '--top': '0' },
									{
										'--left': `${column.start}px`,
										'--width': `${column.size}px`,
									},
								)}
							>
								{heading}
							</div>
						)
					})}
				</div>
				{vertical.getVirtualItems().map((item) => {
					const row = result.rows[item.index]
					const background =
						!row || row.subtotal ? colors.surface : colors.background
					const label = workbookPivotRowLabel(
						row,
						result.rows[item.index - 1],
						hideRepeatedRowLabels,
					)
					return (
						<div
							key={item.key}
							role="row"
							aria-rowindex={item.index + 2}
							{...css(
								{
									'--position': 'absolute',
									'--left': '0',
									'--background': background,
									'--font-weight': !row || row.subtotal ? 600 : undefined,
								},
								{
									'--top': `${item.start}px`,
									'--height': `${item.size}px`,
									'--width': `${width}px`,
								},
							)}
						>
							<div
								role="rowheader"
								aria-colindex={1}
								{...css(
									labelCss,
									{ '--background': background },
									compactRows && row
										? {
												'--padding-inline-start': `${8 + Math.min(row.labels.length - 1, 6) * 12}px`,
											}
										: undefined,
								)}
								title={workbookPivotRowLabel(row)}
								aria-label={workbookPivotRowLabel(row)}
							>
								{label}
							</div>
							{columns.map((column) => {
								const group = groupAt(column.index)
								const index = column.index % measureCount
								const columnTotal = group
									? result.columnTotals?.get(group.key)
									: result.totals
								const rowTotal = row?.values ?? result.totals
								const values =
									group && row
										? row.columns?.get(group.key)
										: group
											? columnTotal
											: rowTotal
								return (
									<div
										key={column.key}
										role="cell"
										aria-colindex={column.index + 2}
										{...pivotDetailCellProps(
											onDetails && values
												? () => onDetails(row?.labels, group?.labels)
												: undefined,
										)}
										{...css(
											cellCss,
											{
												'--position': 'absolute',
												'--top': '0',
												'--text-align': 'end',
												'--font-variant-numeric': 'tabular-nums',
											},
											{
												'--left': `${column.start}px`,
												'--width': `${column.size}px`,
											},
										)}
									>
										{number(
											values?.[index],
											index,
											rowTotal[index],
											columnTotal?.[index],
										)}
									</div>
								)
							})}
						</div>
					)
				})}
			</div>
		</div>
	)
}
