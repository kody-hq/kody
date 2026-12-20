import { css } from '@tokenami/css'
import { Table } from '../components/table.tsx'
import { Checkbox } from '../components/choice-controls.tsx'
import { Input } from '../components/input.tsx'
import { Button } from '../components/button.tsx'
import { useId, useState } from 'react'

import { spacing, colors } from '#universal/styles/tokens.ts'
import {
	summarizeWorkbookPivot,
	resolveWorkbookAddress,
	workbookPivotOperations,
	workbookPivotRowOrder,
	workbookPivotDisplayModes,
	workbookPivotDisplayValue,
	workbookPivotValues,
	workbookPivotValueHeading,
	workbookPivotRowLabel,
	workbookPivotRowDisplayLabels,
	workbookPivotRowHeadings,
	workbookPivotDetailRows,
	workbookPivotDateGroups,
	workbookPivotTimeGroups,
	workbookFilterModes,
	workbookDatePeriods,
	type WorkbookPivotDateGroup,
	type WorkbookPivotNumberGroup,
	type WorkbookPivotValue,
	type WorkbookPivotFilter,
	type WorkbookPivot,
	type WorkspaceWorkbook,
} from '#universal/workspace-workbook.ts'
import {
	workbookRowsToDelimitedText,
	workbookPivotResultsRows,
	type workbookSheetFromRows,
} from '#universal/workbook-csv.ts'
import { workbookColumnLabel } from '#universal/workbook-display.ts'
import { renderIcon } from '../components/icon.tsx'
import { Combobox } from '../components/combobox.tsx'
import { WorkbookFilterValues } from './workbook-filter-values.tsx'
import { ModalDialog } from '../components/modal-dialog.tsx'
import {
	pivotDetailCellProps,
	WorkbookPivotMatrix,
} from './workbook-pivot-matrix.tsx'

const rowOrders = Object.entries(workbookPivotRowOrder).map(([id, label]) => ({
	id,
	label,
}))

const operations = Object.entries(workbookPivotOperations).map(
	([id, label]) => ({ id, label }),
)
const displayModes = Object.entries(workbookPivotDisplayModes).map(
	([id, label]) => ({ id, label }),
)
const percent = new Intl.NumberFormat('en-US', {
	style: 'percent',
	maximumFractionDigits: 2,
})
const formatter = new Intl.NumberFormat('en-US', {
	maximumSignificantDigits: 12,
})

export function WorkbookPivotDialog(props: {
	title: string
	address: string
	sheet: WorkspaceWorkbook['sheets'][number]
	pivot: WorkbookPivot
	editing: boolean
	display: (key: string) => string
	cellDate: (key: string, includeTime?: boolean) => number | undefined
	cellNumber: (key: string) => number | undefined
	onClose: () => void
	onSave?: (pivot: WorkbookPivot) => void
	onRemove?: () => void
	onDetails?: (rows: ReturnType<typeof workbookPivotDetailRows>) => void
	onResults?: (rows: Parameters<typeof workbookSheetFromRows>[0]) => void
}) {
	const { sheet, display, cellNumber } = props
	const [settings, setPivot] = useState(props.pivot)
	const [address, setAddress] = useState(props.address)
	const source = resolveWorkbookAddress(sheet, address)
	const validSource =
		source && source.top < source.bottom && source.left < source.right
	const pivot = validSource ? { ...settings, ...source.bounds } : settings
	const [openFilter, setOpenFilter] = useState<string>()
	const id = useId()
	const [detailError, setDetailError] = useState('')
	const [copyStatus, setCopyStatus] = useState('')
	const openDetails = props.onDetails
		? (rowLabels?: Array<string>, columnLabels?: Array<string>) => {
				try {
					props.onDetails?.(
						workbookPivotDetailRows(
							sheet,
							pivot,
							display,
							cellNumber,
							rowLabels,
							columnLabels,
							props.cellDate,
						),
					)
				} catch (error) {
					setDetailError(
						error instanceof Error
							? error.message
							: 'Could not show source rows.',
					)
				}
			}
		: undefined
	const left = sheet.columns.indexOf(pivot.firstColumn)
	const right = sheet.columns.indexOf(pivot.lastColumn)
	const columns = left < 0 ? [] : sheet.columns.slice(left, right + 1)
	const label = (column: string) =>
		display(pivot.firstRow + ':' + column) ||
		'Column ' + workbookColumnLabel(sheet.columns.indexOf(column))
	const options = columns.map((id) => ({ id, label: label(id) }))
	const groups = [pivot.groupColumn, ...(pivot.additionalGroupColumns ?? [])]
	const columnGroups = pivot.columnGroupColumns ?? []
	const rowHeadings = workbookPivotRowHeadings(pivot, label)
	const rowHeading = rowHeadings.join(' · ')
	const rowHeadingCount = pivot.compactRows ? 1 : groups.length
	const dateColumns = new Set(
		[...groups, ...columnGroups].filter(
			(column) =>
				source &&
				sheet.rows
					.slice(source.top + 1, source.bottom + 1)
					.some((row) => props.cellDate(row + ':' + column) !== undefined),
		),
	)
	const timeColumns = new Set(
		[...groups, ...columnGroups].filter(
			(column) =>
				source &&
				!dateColumns.has(column) &&
				sheet.rows
					.slice(source.top + 1, source.bottom + 1)
					.some(
						(row) => props.cellDate(row + ':' + column, true) !== undefined,
					),
		),
	)
	const numberColumns = new Set(
		[...groups, ...columnGroups].filter(
			(column) =>
				source &&
				sheet.rows.slice(source.top + 1, source.bottom + 1).some((row) => {
					const key = row + ':' + column
					return (
						props.cellDate(key, true) === undefined &&
						cellNumber(key) !== undefined
					)
				}),
		),
	)
	function updateNumberGroup(
		axis: 'row' | 'column',
		column: string,
		group?: WorkbookPivotNumberGroup,
	) {
		const field = axis === 'row' ? 'rowNumberGroups' : 'columnNumberGroups'
		const numberGroups = { ...pivot[field] }
		if (group) numberGroups[column] = group
		else delete numberGroups[column]
		setPivot({
			...pivot,
			[field]: Object.keys(numberGroups).length ? numberGroups : undefined,
		})
	}
	function updateDateGroup(
		axis: 'row' | 'column',
		column: string,
		group: string,
	) {
		const field = axis === 'row' ? 'rowDateGroups' : 'columnDateGroups'
		const dateGroups = { ...pivot[field] }
		if (Object.hasOwn(workbookPivotDateGroups, group))
			dateGroups[column] = group as WorkbookPivotDateGroup
		else delete dateGroups[column]
		setPivot({
			...pivot,
			[field]: Object.keys(dateGroups).length ? dateGroups : undefined,
		})
	}
	function updateRowHeading(column: string, heading: string) {
		const rowHeadings = { ...pivot.rowHeadings }
		if (heading.trim()) rowHeadings[column] = heading
		else delete rowHeadings[column]
		setPivot({
			...pivot,
			rowHeadings: Object.keys(rowHeadings).length ? rowHeadings : undefined,
		})
	}
	function updateGroups([groupColumn, ...additional]: Array<string>) {
		if (groupColumn)
			setPivot({
				...pivot,
				groupColumn,
				additionalGroupColumns: additional.length ? additional : undefined,
			})
	}
	const values = workbookPivotValues(pivot)
	const valueHeadings = values.map((value) =>
		workbookPivotValueHeading(value, label),
	)
	const sortValues = valueHeadings.map((heading, index) => ({
		id: String(index),
		label: `${index + 1}. ${heading}`,
	}))
	function sortValuePicker(axis: 'Row' | 'Column') {
		const field = axis === 'Row' ? 'rowSortValue' : 'columnSortValue'
		return (
			<Combobox
				id={id + '-' + field}
				label={axis + ' sort value'}
				selectOnly
				options={sortValues}
				value={String(values[pivot[field] ?? 0] ? (pivot[field] ?? 0) : 0)}
				disabled={!props.onSave}
				onChange={(value) =>
					setPivot({ ...pivot, [field]: Number(value) || undefined })
				}
			/>
		)
	}
	function groupLimit(field: 'rowLimit' | 'columnLimit', label: string) {
		return (
			<label {...css({ '--display': 'grid', '--gap': spacing.xs })}>
				{label}
				<Input
					{...css({ '--width': '112px' })}
					type="number"
					min={1}
					max={1000}
					placeholder="All"
					defaultValue={pivot[field]}
					readOnly={!props.onSave}
					onBlur={(event) => {
						const input = event.currentTarget
						const limit = input.value === '' ? undefined : input.valueAsNumber
						if (
							limit !== undefined &&
							(!Number.isInteger(limit) || limit < 1 || limit > 1000)
						) {
							input.value = pivot[field]?.toString() ?? ''
							return
						}
						if (limit !== pivot[field]) setPivot({ ...pivot, [field]: limit })
					}}
				/>
			</label>
		)
	}
	function removeValue(index: number) {
		const [first, ...additional] = values.filter((_, i) => i !== index)
		if (!first) return
		const adjust = (selected?: number) =>
			selected === undefined || selected === index
				? undefined
				: selected > index
					? selected - 1
					: selected
		setPivot({
			...pivot,
			...first,
			showAs: first.showAs,
			valueHeading: first.valueHeading,
			additionalValues: additional.length ? additional : undefined,
			rowSortValue: adjust(pivot.rowSortValue),
			columnSortValue: adjust(pivot.columnSortValue),
		})
	}
	function updateValues(
		[first, ...additional]: Array<WorkbookPivotValue>,
		sortValues?: Pick<WorkbookPivot, 'rowSortValue' | 'columnSortValue'>,
	) {
		if (first)
			setPivot({
				...pivot,
				...sortValues,
				...first,
				showAs: first.showAs,
				valueHeading: first.valueHeading,
				additionalValues: additional.length ? additional : undefined,
			})
	}
	function moveValue(from: number, to: number) {
		const remap = (index = 0) =>
			index === from ? to : index === to ? from : index
		updateValues(swapPivotFields(values, from, to), {
			rowSortValue: remap(pivot.rowSortValue) || undefined,
			columnSortValue: remap(pivot.columnSortValue) || undefined,
		})
		const direction = to < from ? 'up' : 'down'
		requestAnimationFrame(() =>
			document
				.getElementById(id + '-move-value-' + to + '-' + direction)
				?.focus(),
		)
	}
	function updateValue(index: number, change: Partial<WorkbookPivotValue>) {
		updateValues(
			values.map((value, i) => (i === index ? { ...value, ...change } : value)),
		)
	}
	const filters = pivot.filters ?? []
	const nextFilter = options.find(
		({ id }) => !filters.some(({ column }) => column === id),
	)
	const top = sheet.rows.indexOf(pivot.firstRow)
	const bottom = sheet.rows.indexOf(pivot.lastRow)
	function setFilters(filters: Array<WorkbookPivotFilter>) {
		setPivot({ ...pivot, filters: filters.length ? filters : undefined })
	}
	function setFilterValues(column: string, values: Array<string> | undefined) {
		setFilters(
			filters.map((filter) =>
				filter.column === column ? { ...filter, values } : filter,
			),
		)
	}
	const result = validSource
		? summarizeWorkbookPivot(sheet, pivot, display, cellNumber, props.cellDate)
		: undefined
	const numberValue = (
		value: number | undefined,
		index: number,
		row: number | undefined,
		column: number | undefined,
	) => {
		const showAs = values[index]?.showAs
		return workbookPivotDisplayValue(value, showAs, {
			row,
			column,
			grand: result?.totals[index],
		})
	}
	const number = (...args: Parameters<typeof numberValue>) => {
		const displayed = numberValue(...args)
		const showAs = values[args[1]]?.showAs
		return displayed === undefined
			? ''
			: (showAs ? percent : formatter).format(displayed)
	}

	const resultsRows = () =>
		result ? workbookPivotResultsRows(pivot, result, label) : []

	function createResultsSheet() {
		try {
			props.onResults?.(resultsRows())
		} catch (error) {
			setDetailError(
				error instanceof Error
					? error.message
					: 'Could not create a sheet from the pivot results.',
			)
		}
	}

	async function copyResults() {
		try {
			await navigator.clipboard.writeText(
				workbookRowsToDelimitedText(
					resultsRows().map((row) =>
						row.map(({ input, format }) =>
							format === 'text' || !input
								? input
								: (format === 'percent' ? percent : formatter).format(
										Number(input),
									),
						),
					),
					'tab',
				),
			)
			setCopyStatus('Pivot results copied.')
			setDetailError('')
		} catch {
			setCopyStatus('')
			setDetailError('Could not copy pivot results.')
		}
	}
	return (
		<ModalDialog label={props.title} onClose={props.onClose} width={600}>
			<div {...css({ '--display': 'grid', '--gap': spacing.md })}>
				<h2 {...css({ '--font-size': '1rem', '--margin': 0 })}>
					{props.title}
				</h2>
				<label {...css({ '--display': 'grid', '--gap': spacing.xs })}>
					Source range
					<Input
						value={address}
						readOnly={!props.onSave}
						aria-invalid={!validSource}
						onChange={(event) => setAddress(event.currentTarget.value)}
					/>
				</label>
				<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
					<PivotGroupFields
						id={id + '-rows'}
						axis="row"
						rowHeadings={pivot.rowHeadings}
						onRowHeadingChange={updateRowHeading}
						dateColumns={dateColumns}
						timeColumns={timeColumns}
						dateGroups={pivot.rowDateGroups}
						numberColumns={numberColumns}
						numberGroups={pivot.rowNumberGroups}
						onNumberGroupChange={(column, group) =>
							updateNumberGroup('row', column, group)
						}
						onDateGroupChange={(column, group) =>
							updateDateGroup('row', column, group)
						}
						groups={groups}
						options={options}
						onChange={props.onSave ? updateGroups : undefined}
					/>
					<Combobox
						id={id + '-row-order'}
						label="Row order"
						selectOnly
						options={rowOrders}
						value={pivot.rowOrder ?? 'label-asc'}
						disabled={!props.onSave}
						onChange={(rowOrder) => {
							if (Object.hasOwn(workbookPivotRowOrder, rowOrder))
								setPivot({
									...pivot,
									rowOrder:
										rowOrder === 'label-asc'
											? undefined
											: (rowOrder as keyof typeof workbookPivotRowOrder),
								})
						}}
					/>

					{values.length > 1 &&
						pivot.rowOrder?.startsWith('value-') &&
						sortValuePicker('Row')}
					{groupLimit('rowLimit', 'Row group limit')}
					{(groups.length > 1 || pivot.compactRows) && (
						<label
							{...css({
								'--display': 'flex',
								'--gap': spacing.sm,
								'--align-items': 'center',
							})}
						>
							<Checkbox
								{...css({ '--accent-color': colors.primary })}
								checked={Boolean(pivot.compactRows)}
								disabled={!props.onSave}
								onChange={(event) =>
									setPivot({
										...pivot,
										compactRows: event.currentTarget.checked ? true : undefined,
									})
								}
							/>
							Compact row layout
						</label>
					)}
					{(groups.length > 1 || pivot.hideRepeatedRowLabels) && (
						<label
							{...css({
								'--display': 'flex',
								'--gap': spacing.sm,
								'--align-items': 'center',
							})}
						>
							<Checkbox
								{...css({ '--accent-color': colors.primary })}
								checked={Boolean(pivot.hideRepeatedRowLabels)}
								disabled={!props.onSave}
								onChange={(event) =>
									setPivot({
										...pivot,
										hideRepeatedRowLabels: event.currentTarget.checked
											? true
											: undefined,
									})
								}
							/>
							Hide repeated row headings
						</label>
					)}
					{groups.length > 1 && (
						<label
							{...css({
								'--display': 'flex',
								'--gap': spacing.sm,
								'--align-items': 'center',
							})}
						>
							<Checkbox
								{...css({ '--accent-color': colors.primary })}
								checked={Boolean(pivot.showSubtotals)}
								disabled={!props.onSave}
								onChange={(event) =>
									setPivot({
										...pivot,
										showSubtotals: event.currentTarget.checked
											? true
											: undefined,
									})
								}
							/>
							Show row subtotals
						</label>
					)}
				</div>
				<PivotGroupFields
					id={id + '-columns'}
					axis="column"
					dateColumns={dateColumns}
					timeColumns={timeColumns}
					dateGroups={pivot.columnDateGroups}
					numberColumns={numberColumns}
					numberGroups={pivot.columnNumberGroups}
					onNumberGroupChange={(column, group) =>
						updateNumberGroup('column', column, group)
					}
					onDateGroupChange={(column, group) =>
						updateDateGroup('column', column, group)
					}
					groups={columnGroups}
					options={options}
					onChange={
						props.onSave
							? (columns) =>
									setPivot({
										...pivot,
										columnGroupColumns: columns.length ? columns : undefined,
									})
							: undefined
					}
				/>
				{columnGroups.length > 0 && (
					<Combobox
						id={id + '-column-order'}
						label="Column order"
						selectOnly
						options={rowOrders}
						value={pivot.columnOrder ?? 'label-asc'}
						disabled={!props.onSave}
						onChange={(order) =>
							setPivot({
								...pivot,
								columnOrder:
									order === 'label-desc' ||
									order === 'value-asc' ||
									order === 'value-desc'
										? order
										: undefined,
							})
						}
					/>
				)}

				{columnGroups.length > 0 &&
					values.length > 1 &&
					pivot.columnOrder?.startsWith('value-') &&
					sortValuePicker('Column')}
				{columnGroups.length > 0 &&
					groupLimit('columnLimit', 'Column group limit')}
				{(pivot.rowLimit || (columnGroups.length > 0 && pivot.columnLimit)) && (
					<small {...css({ '--color': colors.textMuted })}>
						Totals include all matching source rows.
					</small>
				)}
				<div
					{...css({
						'--display': 'flex',
						'--flex-wrap': 'wrap',
						'--gap': `${spacing.sm} ${spacing.md}`,
					})}
				>
					{(
						[
							{ field: 'hideTotalsRow', label: 'Show totals row' },
							...(columnGroups.length
								? [
										{
											field: 'hideTotalsColumn',
											label: 'Show totals column',
										} as const,
									]
								: []),
						] as const
					).map(({ field, label }) => (
						<label
							key={field}
							{...css({
								'--display': 'flex',
								'--align-items': 'center',
								'--gap': spacing.sm,
							})}
						>
							<Checkbox
								{...css({ '--accent-color': colors.primary })}
								checked={!pivot[field]}
								disabled={!props.onSave}
								onChange={(event) =>
									setPivot({
										...pivot,
										[field]: event.currentTarget.checked ? undefined : true,
									})
								}
							/>
							{label}
						</label>
					))}
				</div>

				<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
					{values.map(
						({ valueColumn, operation, showAs, valueHeading }, index) => (
							<div
								key={index}
								{...css({
									'--display': 'grid',
									'--grid-template-columns': 'repeat(3, minmax(0, 1fr)) auto',
									'--align-items': 'end',
									'--gap': spacing.sm,
								})}
							>
								<Combobox
									id={id + '-value-' + index}
									label={index === 0 ? 'Value' : 'Value ' + (index + 1)}
									selectOnly
									options={options}
									value={valueColumn}
									disabled={!props.onSave}
									onChange={(valueColumn) =>
										updateValue(index, { valueColumn })
									}
								/>
								<Combobox
									id={id + '-operation-' + index}
									label={
										index === 0
											? 'Summarize by'
											: 'Summarize value ' + (index + 1) + ' by'
									}
									selectOnly
									options={operations}
									value={operation}
									disabled={!props.onSave}
									onChange={(operation) => {
										if (Object.hasOwn(workbookPivotOperations, operation))
											updateValue(index, {
												operation: operation as WorkbookPivotValue['operation'],
											})
									}}
								/>
								<Combobox
									id={id + '-show-' + index}
									label={
										index === 0
											? 'Show as'
											: 'Show value ' + (index + 1) + ' as'
									}
									selectOnly
									options={displayModes}
									value={showAs ?? 'raw'}
									disabled={!props.onSave}
									onChange={(mode) => {
										if (
											mode === 'raw' ||
											mode === 'grand' ||
											mode === 'row' ||
											mode === 'column'
										)
											updateValue(index, {
												showAs: mode === 'raw' ? undefined : mode,
											})
									}}
								/>
								<label
									{...css({
										'--display': 'grid',
										'--grid-column': '1 / 3',
										'--grid-row': 2,
										'--gap': spacing.xs,
									})}
								>
									{index === 0
										? 'Value heading'
										: 'Value ' + (index + 1) + ' heading'}
									<Input
										value={valueHeading ?? ''}
										placeholder={workbookPivotValueHeading(
											{ valueColumn, operation },
											label,
										)}
										maxLength={100}
										readOnly={!props.onSave}
										onChange={(event) => {
											const heading = event.currentTarget.value
											updateValue(index, {
												valueHeading: heading.trim() ? heading : undefined,
											})
										}}
									/>
								</label>

								{values.length > 1 && props.onSave && (
									<div {...css({ '--display': 'flex', '--gap': '2px' })}>
										<PivotMoveButtons
											id={id + '-move-value-' + index}
											label={'value ' + (index + 1)}
											index={index}
											count={values.length}
											onMove={(next) => moveValue(index, next)}
										/>
										<Button
											type="button"
											aria-label={'Remove value ' + (index + 1)}
											variant="ghost"
											size="sm"
											onClick={() => removeValue(index)}
										>
											Remove
										</Button>
									</div>
								)}
							</div>
						),
					)}
					{props.onSave && values.length < 100 && (
						<Button
							variant="ghost"
							type="button"
							{...css({
								'--justify-self': 'start',
							})}
							onClick={() =>
								updateValues([
									...values,
									{ valueColumn: pivot.valueColumn, operation: 'average' },
								])
							}
						>
							Add value
						</Button>
					)}
				</div>
				{(filters.length > 0 || (props.onSave && nextFilter)) && (
					<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
						{filters.map(({ column, values: included, condition }, index) => {
							const open = openFilter === column
							const choices = open
								? Array.from(
										new Set([
											...sheet.rows
												.slice(top + 1, bottom + 1)
												.map((row) => display(row + ':' + column)),
											...(included ?? []),
										]),
									).sort((a, b) => a.localeCompare(b, 'en-US'))
								: []
							return (
								<div
									key={column}
									{...css({ '--display': 'grid', '--gap': spacing.xs })}
								>
									<div
										{...css({
											'--display': 'grid',
											'--grid-template-columns': 'minmax(0, 1fr) auto auto',
											'--gap': spacing.sm,
											'--align-items': 'end',
										})}
									>
										<Combobox
											id={id + '-filter-' + index}
											label={
												index === 0
													? 'Filter by'
													: 'Filter ' + (index + 1) + ' by'
											}
											selectOnly
											options={options.filter(
												({ id }) =>
													id === column ||
													!filters.some((filter) => filter.column === id),
											)}
											value={column}
											disabled={!props.onSave}
											onChange={(next) => {
												if (!next || next === column) return
												setFilters(
													filters.map((filter) =>
														filter.column === column
															? { column: next }
															: filter,
													),
												)
												setOpenFilter(next)
											}}
										/>
										<Button
											type="button"
											variant="ghost"
											size="sm"
											aria-expanded={open}
											aria-label={'Values for ' + label(column)}
											onClick={() => setOpenFilter(open ? undefined : column)}
										>
											{condition
												? 'Filtered'
												: included
													? included.length + ' selected'
													: 'All values'}
										</Button>
										{props.onSave && (
											<Button
												type="button"
												aria-label={'Remove filter ' + label(column)}
												variant="ghost"
												size="sm"
												onClick={() => {
													if (open) setOpenFilter(undefined)
													setFilters(
														filters.filter(
															(filter) => filter.column !== column,
														),
													)
												}}
											>
												Remove
											</Button>
										)}
									</div>
									{open && (
										<div
											{...css({
												'--border': `1px solid ${colors.borderSubtle}`,
												'--border-radius': '6px',
												'--padding': spacing.sm,
											})}
										>
											<PivotFilterCondition
												id={id + '-condition-' + index}
												sheet={sheet}
												columns={options}
												value={condition}
												disabled={!props.onSave}
												onChange={(condition) =>
													setFilters(
														filters.map((filter) =>
															filter.column === column
																? { ...filter, condition }
																: filter,
														),
													)
												}
											/>

											<WorkbookFilterValues
												key={column}
												label={label(column)}
												choices={choices}
												isChecked={(value) =>
													!included || included.includes(value)
												}
												onToggle={
													props.onSave
														? (values, checked) => {
																if (!values) {
																	setFilterValues(
																		column,
																		checked ? undefined : [],
																	)
																	return
																}
																const next = new Set(included ?? choices)
																for (const value of values) {
																	if (checked) next.add(value)
																	else next.delete(value)
																}
																setFilterValues(column, [...next])
															}
														: undefined
												}
											/>
										</div>
									)}
								</div>
							)
						})}
						{props.onSave && nextFilter && (
							<Button
								variant="ghost"
								type="button"
								{...css({
									'--justify-self': 'start',
								})}
								onClick={() => {
									setFilters([...filters, { column: nextFilter.id }])
									setOpenFilter(nextFilter.id)
								}}
							>
								Add filter
							</Button>
						)}
					</div>
				)}
				{detailError && <p role="alert">{detailError}</p>}
				{result?.rows.length ? (
					result.columns ? (
						<WorkbookPivotMatrix
							result={result}
							showTotalsRow={!pivot.hideTotalsRow}
							showTotalsColumn={!pivot.hideTotalsColumn}
							rowHeading={rowHeading}
							compactRows={pivot.compactRows}
							hideRepeatedRowLabels={pivot.hideRepeatedRowLabels}
							valueHeadings={valueHeadings}
							number={number}
							onDetails={openDetails}
						/>
					) : (
						<div
							{...css({
								'--overflow': 'auto',
								'--max-height': 'min(45vh, 440px)',
							})}
						>
							<Table
								aria-label="Pivot results"
								{...css({
									'--width': '100%',
									'--border-collapse': 'collapse',
									'--{&_th,&_td}_padding': `calc(${spacing.xs} * 6 / 4) ${spacing.sm}`,
									'--{&_th,&_td}_text-align': 'start',
									'--{&_th,&_td}_border-bottom': `1px solid ${colors.borderSubtle}`,
									'--{&_td,&_thead_th[data-value]}_text-align': 'end',
									'--{&_td,&_thead_th[data-value]}_font-variant-numeric':
										'tabular-nums',
									'--{&_thead_th}_position': 'sticky',
									'--{&_thead_th}_top': '0',
									'--{&_thead_th}_background': colors.surface,
								})}
							>
								<thead>
									<tr>
										{pivot.compactRows ? (
											<th scope="col">{rowHeading}</th>
										) : (
											groups.map((group, index) => (
												<th key={group} scope="col">
													{rowHeadings[index]}
												</th>
											))
										)}
										{valueHeadings.map((heading, index) => (
											<th key={index} scope="col" data-value="">
												{heading}
											</th>
										))}
									</tr>
								</thead>
								<tbody>
									{result.rows.map((row, rowIndex) => (
										<tr
											key={row.key}
											{...css(
												row.subtotal
													? {
															'--background': colors.surface,
															'--font-weight': 600,
														}
													: undefined,
											)}
										>
											{pivot.compactRows || row.subtotal ? (
												<th
													scope="row"
													colSpan={rowHeadingCount}
													style={
														pivot.compactRows
															? {
																	paddingInlineStart:
																		8 + Math.min(row.labels.length - 1, 6) * 12,
																}
															: undefined
													}
												>
													{workbookPivotRowLabel(
														row,
														result.rows[rowIndex - 1],
														pivot.hideRepeatedRowLabels,
													)}
												</th>
											) : (
												workbookPivotRowDisplayLabels(
													row,
													result.rows[rowIndex - 1],
													pivot.hideRepeatedRowLabels,
												).map((value, index) => (
													<th
														key={groups[index]}
														scope="row"
														aria-label={
															value ? undefined : row.labels[index] || '(Blank)'
														}
													>
														{value}
													</th>
												))
											)}
											{row.values.map((value, index) => (
												<td
													key={index}
													{...pivotDetailCellProps(
														openDetails && (() => openDetails(row.labels)),
													)}
												>
													{number(value, index, value, result.totals[index])}
												</td>
											))}
										</tr>
									))}
								</tbody>
								{!pivot.hideTotalsRow && (
									<tfoot>
										<tr>
											<th scope="row" colSpan={rowHeadingCount}>
												Grand total
											</th>
											{result.totals.map((value, index) => (
												<td
													key={index}
													{...pivotDetailCellProps(
														openDetails && (() => openDetails()),
													)}
												>
													{number(value, index, value, value)}
												</td>
											))}
										</tr>
									</tfoot>
								)}
							</Table>
						</div>
					)
				) : (
					<p>
						{!validSource
							? 'Choose at least two rows and two columns on this sheet.'
							: !result
								? 'Include the columns used by the row groups, column groups, values, and filters.'
								: filters.some(({ values }) => values !== undefined)
									? 'No source rows match the pivot filters.'
									: 'The pivot has no source rows to summarize.'}
					</p>
				)}
				<div
					{...css({
						'--display': 'flex',
						'--flex-wrap': 'wrap',
						'--justify-content': 'flex-end',
						'--gap': spacing.xs,
					})}
				>
					{result && (
						<Button
							variant="ghost"
							type="button"
							{...css({
								'--margin-inline-end': 'auto',
							})}
							onClick={() => void copyResults()}
						>
							Copy results
						</Button>
					)}
					<span
						role="status"
						{...css({
							'--align-self': 'center',
							'--color': colors.textMuted,
							'--font-size': '0.75rem',
						})}
					>
						{copyStatus}
					</span>
					{result && props.onResults && (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onClick={createResultsSheet}
						>
							Create results sheet
						</Button>
					)}
					{props.editing && props.onRemove && (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onClick={props.onRemove}
						>
							Remove pivot
						</Button>
					)}
					<Button
						type="button"
						variant="ghost"
						size="sm"
						onClick={props.onClose}
					>
						Close
					</Button>
					{props.onSave && (
						<Button
							type="button"
							variant="primary"
							size="sm"
							disabled={!result}
							onClick={() => props.onSave?.(pivot)}
						>
							Save pivot
						</Button>
					)}
				</div>
			</div>
		</ModalDialog>
	)
}

const pivotFilterModes = Object.entries(workbookFilterModes).flatMap(
	([id, label]) =>
		id === 'fillColor' || id === 'textColor' || id === 'customFormula'
			? []
			: [{ id, label }],
)

function PivotFilterCondition({
	id,
	sheet,
	columns,
	value,
	disabled,
	onChange,
}: {
	id: string
	sheet: WorkspaceWorkbook['sheets'][number]
	columns: Array<{ id: string; label: string }>
	value: WorkbookPivotFilter['condition']
	disabled: boolean
	onChange: (value: WorkbookPivotFilter['condition']) => void
}) {
	const mode = value?.mode
	const range =
		mode === 'between' ||
		mode === 'notBetween' ||
		mode === 'dateBetween' ||
		mode === 'dateNotBetween'
	return (
		<div
			{...css({
				'--display': 'grid',
				'--gap': `calc(${spacing.xs} * 6 / 4)`,
				'--margin-bottom': spacing.sm,
			})}
		>
			<Combobox
				id={id}
				label="Filter by condition"
				selectOnly
				options={[{ id: 'none', label: 'None' }, ...pivotFilterModes]}
				value={mode ?? 'none'}
				disabled={disabled}
				onChange={(next) =>
					onChange(
						next === 'none'
							? undefined
							: {
									mode: next as NonNullable<
										WorkbookPivotFilter['condition']
									>['mode'],
									query: next === 'datePeriod' ? 'today' : '',
								},
					)
				}
			/>
			{mode === 'datePeriod' && value && (
				<Combobox
					id={id + '-period'}
					label="Date period"
					selectOnly
					options={Object.entries(workbookDatePeriods).map(
						([id, { label }]) => ({ id, label }),
					)}
					value={value.query}
					disabled={disabled}
					onChange={(query) => onChange({ ...value, query })}
				/>
			)}
			{value &&
				mode !== 'datePeriod' &&
				mode !== 'blank' &&
				mode !== 'nonblank' &&
				(range ? (['query', 'upperQuery'] as const) : (['query'] as const)).map(
					(field) => {
						const cellField = field === 'query' ? 'queryCell' : 'upperQueryCell'
						const columnField =
							field === 'query' ? 'queryColumn' : 'upperQueryColumn'
						const sourceColumn = value[columnField]
						const sourceLabel = columns.find(
							({ id }) => id === sourceColumn,
						)?.label
						const reference = value[cellField]
						const row = reference ? sheet.rows.indexOf(reference.row) : -1
						const column = reference
							? sheet.columns.indexOf(reference.column)
							: -1
						const input = sourceColumn
							? '=' + (sourceLabel ?? '#REF!')
							: reference
								? row < 0 || column < 0
									? '=#REF!'
									: '=' + workbookColumnLabel(column) + (row + 1)
								: (value[field] ?? '')
						return (
							<label
								key={field}
								{...css({ '--display': 'grid', '--gap': spacing.xs })}
							>
								{range
									? field === 'query'
										? 'From'
										: 'To'
									: 'Condition value'}
								<Input
									placeholder={
										mode?.startsWith('date')
											? 'YYYY-MM-DD, =A1, or =Column'
											: 'Value, =A1, or =Column'
									}
									value={input}
									aria-invalid={Boolean(
										(sourceColumn && sourceLabel === undefined) ||
										(reference && (row < 0 || column < 0)),
									)}
									readOnly={disabled}
									onChange={(event) => {
										const query = event.currentTarget.value
										const match = /^=([a-z]+[1-9]\d*)$/i.exec(query.trim())
										const cell =
											match && resolveWorkbookAddress(sheet, match[1]!)
										const named =
											query.trim().startsWith('=') && !cell
												? columns.filter(
														({ label }) =>
															label.trim().toLocaleLowerCase() ===
															query.trim().slice(1).trim().toLocaleLowerCase(),
													)
												: []
										const sourceColumn =
											named.length === 1 ? named[0]?.id : undefined

										onChange({
											...value,
											[field]: cell || sourceColumn ? '' : query,
											[columnField]: sourceColumn,
											[cellField]: cell
												? {
														row: cell.bounds.firstRow,
														column: cell.bounds.firstColumn,
													}
												: undefined,
										})
									}}
								/>
							</label>
						)
					},
				)}
		</div>
	)
}

function swapPivotFields<T>(fields: Array<T>, from: number, to: number) {
	return fields.map((field, index) =>
		index === from ? fields[to]! : index === to ? fields[from]! : field,
	)
}

function PivotMoveButtons({
	id,
	label,
	index,
	count,
	onMove,
}: {
	id?: string
	label: string
	index: number
	count: number
	onMove: (next: number) => void
}) {
	return ([-1, 1] as const).map((step) => {
		const next = index + step
		const unavailable = next < 0 || next >= count
		const direction = step < 0 ? 'up' : 'down'
		return (
			<Button
				variant="ghost"
				key={direction}
				id={id && id + '-' + direction}
				type="button"
				{...css({
					'--padding-inline': `calc(${spacing.xs} * 5 / 4)`,
					'--opacity': unavailable ? 0.4 : 1,
				})}
				aria-label={'Move ' + label + ' ' + direction}
				aria-disabled={unavailable}
				onClick={() => {
					if (!unavailable) onMove(next)
				}}
			>
				{renderIcon(step < 0 ? 'chevron-up' : 'chevron-down')}
			</Button>
		)
	})
}

function PivotGroupFields(props: {
	id: string
	axis: 'row' | 'column'
	rowHeadings?: WorkbookPivot['rowHeadings']
	onRowHeadingChange?: (column: string, heading: string) => void
	groups: Array<string>
	options: Array<{ id: string; label: string }>
	dateColumns: Set<string>
	timeColumns: Set<string>
	dateGroups: WorkbookPivot['rowDateGroups']
	numberColumns: Set<string>
	numberGroups: WorkbookPivot['rowNumberGroups']
	onNumberGroupChange: (
		column: string,
		group?: WorkbookPivotNumberGroup,
	) => void
	onDateGroupChange: (column: string, group: string) => void
	onChange?: (groups: Array<string>) => void
}) {
	const { id, axis, groups, options, onChange } = props
	const next = options.find(({ id }) => !groups.includes(id))
	if (!groups.length && !onChange) return null
	return (
		<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
			{groups.map((group, index) => (
				<div
					key={group}
					{...css({
						'--display': 'grid',
						'--grid-template-columns': 'minmax(0, 1fr) auto',
						'--align-items': 'end',
						'--gap': spacing.sm,
					})}
				>
					<Combobox
						id={id + '-' + index}
						label={
							axis === 'row'
								? index === 0
									? 'Group by'
									: 'Then group by'
								: index === 0
									? 'Group columns by'
									: 'Then group columns by'
						}
						selectOnly
						options={options.filter(
							({ id }) => id === group || !groups.includes(id),
						)}
						value={group}
						disabled={!onChange}
						onChange={(column) =>
							onChange?.(
								groups.map((value, i) => (i === index ? column : value)),
							)
						}
					/>
					{onChange && (groups.length > 1 || axis === 'column') && (
						<div {...css({ '--display': 'flex', '--gap': '2px' })}>
							{groups.length > 1 && (
								<PivotMoveButtons
									label={
										axis +
										' group ' +
										options.find(({ id }) => id === group)?.label
									}
									index={index}
									count={groups.length}
									onMove={(next) =>
										onChange(swapPivotFields(groups, index, next))
									}
								/>
							)}
							<Button
								type="button"
								aria-label={
									'Remove ' +
									axis +
									' group ' +
									options.find(({ id }) => id === group)?.label
								}
								variant="ghost"
								size="sm"
								onClick={() => onChange(groups.filter((_, i) => i !== index))}
							>
								Remove
							</Button>
						</div>
					)}
					{props.onRowHeadingChange && (
						<label
							{...css({
								'--display': 'grid',
								'--grid-column': '1 / -1',
								'--gap': spacing.xs,
							})}
						>
							{index === 0 ? 'Row heading' : 'Row ' + (index + 1) + ' heading'}
							<Input
								value={props.rowHeadings?.[group] ?? ''}
								placeholder={options.find(({ id }) => id === group)?.label}
								maxLength={100}
								readOnly={!onChange}
								onChange={(event) =>
									props.onRowHeadingChange?.(group, event.currentTarget.value)
								}
							/>
						</label>
					)}

					{(props.dateColumns.has(group) ||
						props.timeColumns.has(group) ||
						props.dateGroups?.[group]) && (
						<div {...css({ '--grid-column': '1 / -1' })}>
							<Combobox
								id={id + '-date-' + index}
								label={
									'Group ' +
									(options.find(({ id }) => id === group)?.label ?? 'dates') +
									' by'
								}
								selectOnly
								options={[
									{ id: 'none', label: 'No date or time grouping' },
									...Object.entries(workbookPivotDateGroups)
										.filter(
											([id]) =>
												!props.timeColumns.has(group) ||
												Object.hasOwn(workbookPivotTimeGroups, id) ||
												props.dateGroups?.[group] === id,
										)
										.map(([id, label]) => ({ id, label })),
								]}
								value={props.dateGroups?.[group] ?? 'none'}
								disabled={!onChange}
								onChange={(value) => props.onDateGroupChange(group, value)}
							/>
						</div>
					)}
					{(props.numberColumns.has(group) || props.numberGroups?.[group]) && (
						<PivotNumberGrouping
							label={options.find(({ id }) => id === group)?.label ?? 'numbers'}
							group={props.numberGroups?.[group]}
							disabled={!onChange}
							onChange={(value) => props.onNumberGroupChange(group, value)}
						/>
					)}
				</div>
			))}
			{next && onChange && (
				<Button
					variant="ghost"
					type="button"
					{...css({
						'--justify-self': 'start',
					})}
					onClick={() => onChange([...groups, next.id])}
				>
					Add {axis} group
				</Button>
			)}
		</div>
	)
}

function PivotNumberGrouping({
	label,
	group,
	disabled,
	onChange,
}: {
	label: string
	group?: WorkbookPivotNumberGroup
	disabled: boolean
	onChange: (group?: WorkbookPivotNumberGroup) => void
}) {
	return (
		<div
			{...css({
				'--grid-column': '1 / -1',
				'--display': 'grid',
				'--gap': `calc(${spacing.xs} * 6 / 4)`,
			})}
		>
			<label
				{...css({
					'--display': 'flex',
					'--gap': spacing.sm,
					'--align-items': 'center',
				})}
			>
				<Checkbox
					{...css({ '--accent-color': colors.primary })}
					checked={Boolean(group)}
					disabled={disabled}
					onChange={(event) =>
						onChange(event.currentTarget.checked ? { interval: 10 } : undefined)
					}
				/>
				Group {label} by interval
			</label>
			{group && (
				<div
					{...css({
						'--display': 'grid',
						'--grid-template-columns': 'repeat(3, minmax(0, 1fr))',
						'--gap': spacing.sm,
					})}
				>
					{(
						[
							['interval', 'Interval'],
							['start', 'Start (optional)'],
							['end', 'End (optional)'],
						] as const
					).map(([field, title]) => (
						<label
							key={field}
							{...css({ '--display': 'grid', '--gap': spacing.xs })}
						>
							{title}
							<Input
								type="number"
								step="any"
								defaultValue={group[field]}
								readOnly={disabled}
								onBlur={(event) => {
									const input = event.currentTarget
									const value =
										input.value === '' ? undefined : input.valueAsNumber
									const next = { ...group, [field]: value }
									if (
										!next.interval ||
										next.interval < 0 ||
										(value !== undefined && !Number.isFinite(value)) ||
										(next.end !== undefined && next.end <= (next.start ?? 0))
									) {
										input.value = group[field]?.toString() ?? ''
										return
									}
									onChange(next)
								}}
							/>
						</label>
					))}
				</div>
			)}
		</div>
	)
}
