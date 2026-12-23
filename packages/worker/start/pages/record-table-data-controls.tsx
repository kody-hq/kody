/** @jsxImportSource @emotion/react */
import { ControlTooltip } from '../components/control-tooltip.tsx'
import { useState } from 'react'
import { toast } from '#client/toast.ts'
import {
	recordTableCellValue,
	type useRecordTableModel,
	type RecordTableOptions,
} from './record-table-model.ts'
import type { RecordTableColumn, RecordTableRow } from './record-table.tsx'
import {
	Menu,
	MenuCheckboxItem,
	MenuContent,
	MenuTrigger,
} from '../components/menu.tsx'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { inlineSpinnerCss } from '#universal/styles/style-primitives.ts'
import { Select } from '../components/input.tsx'
import { Button } from '../components/button.tsx'
import { Checkbox } from '../components/choice-controls.tsx'
import { recordTableCsvText } from './record-table-csv.ts'
type Model = ReturnType<typeof useRecordTableModel>
export function RecordSelectionCheckbox({
	label,
	checked,
	disabled,
	onChange,
}: {
	label: string
	checked: boolean | 'mixed'
	disabled?: boolean
	onChange: (value: boolean) => void
}) {
	return (
		<Checkbox
			aria-label={label}
			checked={checked}
			disabled={disabled}
			onChange={(event) => onChange(event.target.checked)}
		/>
	)
}
export function RecordTableDataControls({
	model,
	columns,
	options,
	compact = false,
}: {
	model: Model
	/** Smaller buttons, for controls that share a file's title bar. */
	compact?: boolean
	columns: Array<RecordTableColumn>
	options: RecordTableOptions
}) {
	const selectedIds = Object.entries(options.selection?.value ?? {})
		.filter(([, selected]) => selected)
		.map(([id]) => id)
	const selected = model.getSelectedRowModel().rows.map((row) => row.original)
	return (
		<div css={{ display: 'flex', gap: spacing.xs, alignItems: 'center' }}>
			{options.selection && selectedIds.length ? (
				<>
					<span>{selectedIds.length} selected</span>
					{options.selection.actions(selected, selectedIds)}
				</>
			) : null}
			{options.exportName ? (
				<RecordTableExportButton
					model={model}
					columns={columns}
					name={options.exportName}
					readRows={options.exportRows}
					compact={compact}
				/>
			) : null}
			{columns.some((column) => model.getColumn(column.key)!.getCanHide()) ? (
				<Menu>
					<ControlTooltip
						trigger={
							<MenuTrigger
								aria-label="Columns"
								render={
									<Button
										variant="ghost"
										size={compact ? 'xs' : 'sm'}
										iconOnly
										css={{
											'@media (any-pointer: coarse)': compact
												? { minHeight: 28, minWidth: 28 }
												: undefined,
										}}
									/>
								}
							>
								<svg
									aria-hidden="true"
									width="16"
									height="16"
									viewBox="0 0 16 16"
									fill="none"
									stroke="currentColor"
									strokeWidth="1.2"
								>
									<path d="M3 2v12M8 2v12m5-12v12" />
									<path d="M1 5h4M6 10h4m1-5h4" strokeWidth="2.5" />
								</svg>
							</MenuTrigger>
						}
					>
						Choose columns
					</ControlTooltip>
					<MenuContent
						align="end"
						aria-label="Choose columns"
						css={{ width: '13rem' }}
					>
						{columns.map((column) => {
							const modelColumn = model.getColumn(column.key)!
							return (
								<MenuCheckboxItem
									key={column.key}
									checked={modelColumn.getIsVisible()}
									disabled={!modelColumn.getCanHide()}
									onCheckedChange={(checked) =>
										modelColumn.toggleVisibility(checked)
									}
								>
									{column.label}
								</MenuCheckboxItem>
							)
						})}
					</MenuContent>
				</Menu>
			) : null}
		</div>
	)
}
function RecordTableExportButton({
	model,
	columns,
	name,
	readRows,
	compact,
}: {
	model: Model
	columns: Array<RecordTableColumn>
	name: string
	readRows: RecordTableOptions['exportRows']
	compact: boolean
}) {
	const [exporting, setExporting] = useState(false)
	async function exportCsv() {
		if (!readRows) {
			downloadRecordTableCsv(
				recordTableCsv(
					model,
					columns,
					model.getPrePaginatedRowModel().rows.map((row) => row.original),
				),
				name,
			)
			return
		}
		setExporting(true)
		try {
			downloadRecordTableCsv(
				recordTableCsv(model, columns, await readRows()),
				name,
			)
		} catch (error) {
			toast.error('Could not export the table.', {
				description: error instanceof Error ? error.message : undefined,
			})
		} finally {
			setExporting(false)
		}
	}
	return (
		<ControlTooltip
			trigger={
				<Button
					type="button"
					variant="ghost"
					size={compact ? 'xs' : 'sm'}
					iconOnly
					aria-label="Export CSV"
					aria-busy={exporting ? 'true' : undefined}
					disabled={
						exporting || model.getPrePaginatedRowModel().rows.length === 0
					}
					onClick={() => void exportCsv()}
				>
					{exporting ? (
						<span css={inlineSpinnerCss} aria-hidden="true" />
					) : (
						<svg
							aria-hidden="true"
							width="16"
							height="16"
							viewBox="0 0 16 16"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.4"
						>
							<path d="M8 2v8m-3-3 3 3 3-3M3 12v2h10v-2" />
						</svg>
					)}
				</Button>
			}
		>
			{readRows
				? 'Export every matching row as CSV'
				: 'Export the loaded rows that match as CSV'}
		</ControlTooltip>
	)
}

/** The smallest page a reader can choose; a list no longer than it never pages. */
const recordTablePageSizes = [10, 25, 50, 100]

export function RecordTablePagination({
	model,
	hideWhenShort,
	hideWhenEmpty,
}: {
	model: Model
	/** For a table that owns its paging: a list this short never pages. */
	hideWhenShort: boolean
	/** No page toolbar above the grid: an empty list shows no pager. */
	hideWhenEmpty: boolean
}) {
	const { pageIndex, pageSize } = model.state.pagination
	const total = model.getRowCount()
	// An empty first page has nothing to page through, unless a page's own
	// search sits above it: then the pager stays put like the other controls.
	if (hideWhenEmpty && pageIndex === 0 && total === 0) return null
	if (
		hideWhenShort &&
		pageIndex === 0 &&
		total <= Math.min(pageSize, recordTablePageSizes[0]!)
	)
		return null
	return (
		<div
			css={{
				display: 'flex',
				flexWrap: 'wrap',
				alignItems: 'center',
				justifyContent: 'flex-end',
				gap: spacing.sm,
				padding: `${spacing.sm} ${spacing.sm}`,
				fontSize: '0.75rem',
				borderTop: `1px solid ${colors.border}`,
			}}
		>
			<span css={{ marginRight: 'auto' }}>
				{total ? pageIndex * pageSize + 1 : 0}–
				{Math.min(
					pageIndex * pageSize + model.getRowModel().rows.length,
					total,
				)}{' '}
				of {total}
			</span>
			<label
				css={{ display: 'inline-flex', alignItems: 'center', gap: spacing.xs }}
			>
				Rows{' '}
				<Select
					size="sm"
					aria-label="Rows per page"
					css={{ width: 'auto' }}
					value={pageSize}
					onChange={(event) =>
						model.setPagination({
							pageIndex: 0,
							pageSize: Number(event.target.value),
						})
					}
				>
					{recordTablePageSizes.map((size) => (
						<option key={size} value={size}>
							{size}
						</option>
					))}
				</Select>
			</label>
			<div
				css={{
					display: 'flex',
					alignItems: 'center',
					gap: spacing.sm,
					whiteSpace: 'nowrap',
				}}
			>
				<Button
					type="button"
					variant="ghost"
					size="xs"
					iconOnly
					aria-label="Previous page"
					disabled={!model.getCanPreviousPage()}
					onClick={() => model.previousPage()}
				>
					‹
				</Button>
				<span>
					Page {pageIndex + 1} of {Math.max(1, model.getPageCount())}
				</span>
				<Button
					type="button"
					variant="ghost"
					size="xs"
					iconOnly
					aria-label="Next page"
					disabled={!model.getCanNextPage()}
					onClick={() => model.nextPage()}
				>
					›
				</Button>
			</div>
		</div>
	)
}

/**
 * The given rows in the visible columns, plus any marked `exportWhenHidden`.
 * Cells export their sort/filter value:
 * `row.values`, else string and number cells. A column whose cells are
 * elements without a value exports blank.
 */
function recordTableCsv(
	model: Model,
	columns: Array<RecordTableColumn>,
	rows: Array<RecordTableRow>,
) {
	const exported = columns.filter(
		(column) =>
			(column.exportWhenHidden ||
				model.getColumn(column.key)!.getIsVisible()) &&
			// Neither sortable nor searchable: an action column with no data.
			(column.sortable !== false || column.searchable !== false),
	)
	return recordTableCsvText(
		exported.map((column) => column.label),
		rows
			.filter((row) => row.id !== '__new__')
			.map((row) =>
				exported.map((column) => recordTableCellValue(row, column.key)),
			),
	)
}

function downloadRecordTableCsv(csv: string, name: string) {
	const url = URL.createObjectURL(
		new Blob([csv], { type: 'text/csv;charset=utf-8' }),
	)
	const link = document.createElement('a')
	link.href = url
	link.download = `${name}.csv`
	link.click()
	URL.revokeObjectURL(url)
}
