import { useState } from 'react'
import type { RecordTableOptions } from './record-table-model.ts'
import {
	RecordTable,
	RecordTableSearch,
	type RecordTableColumn,
	type RecordTableRow,
} from './record-table.tsx'

type TableCell = { display: string; number?: number }

export function workbookTableChartData(
	fields: Array<{ id: string; label: string }>,
	records: Array<{ id: string; cells: Array<TableCell> }>,
) {
	const columns: Array<RecordTableColumn> = fields.map(
		({ id, label }, index) => {
			const cells = records.flatMap(({ cells }) =>
				cells[index]?.display ? [cells[index]] : [],
			)
			const numeric =
				cells.length > 0 && cells.every((cell) => cell.number !== undefined)
			return {
				key: id,
				label,
				...(numeric && { sortType: 'number', align: 'end' }),
			}
		},
	)
	const rows: Array<RecordTableRow> = records.map(({ id, cells }) => ({
		id,
		cells: Object.fromEntries(
			fields.map(({ id }, index) => [id, cells[index]?.display ?? '']),
		),
		values: Object.fromEntries(
			columns.map(({ key, sortType }, index) => [
				key,
				sortType === 'number'
					? (cells[index]?.number ?? null)
					: (cells[index]?.display ?? ''),
			]),
		),
	}))
	return { columns, rows }
}

export function WorkbookTableChart({
	columns,
	rows,
	ariaLabel,
	height,
	pageSize,
}: {
	columns: Array<RecordTableColumn>
	rows: Array<RecordTableRow>
	ariaLabel: string
	height: number
	pageSize: number
}) {
	const [state, setState] = useState<RecordTableOptions['state']>({
		sorting: [],
		columnFilters: [],
		globalFilter: '',
		pagination: { pageIndex: 0, pageSize },
	})
	return (
		<RecordTable
			ariaLabel={ariaLabel}
			mode="none"
			surface="plain"
			dense
			columns={columns}
			rows={rows}
			scrollHeight={Math.max(80, height - 78) + 'px'}
			dataControls={{
				state,
				onStateChange: (patch) =>
					setState((previous) => ({ ...previous, ...patch })),
			}}
			toolbar={
				<RecordTableSearch
					label="Search chart rows"
					placeholder="Search rows"
					variant="plain"
					value={state.globalFilter}
					onInput={(globalFilter) =>
						setState((previous) => ({
							...previous,
							globalFilter,
							pagination: { ...previous.pagination, pageIndex: 0 },
						}))
					}
				/>
			}
			emptyLabel="No matching rows"
		/>
	)
}
