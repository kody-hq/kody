import { css } from '@tokenami/css'
import { Button } from '../components/button.tsx'
import { Input } from '../components/input.tsx'
import { spacing } from '#universal/styles/tokens.ts'
import { useId, useState } from 'react'

import { workbookColumnLabel } from '#universal/workbook-display.ts'
import {
	resolveWorkbookAddress,
	resolveWorkbookNamedRange,
	type WorkbookNamedRange,
	type WorkspaceWorkbook,
} from '#universal/workspace-workbook.ts'
import { Combobox } from '../components/combobox.tsx'
import { ModalDialog } from '../components/modal-dialog.tsx'

type RangeTarget = Omit<WorkbookNamedRange, 'name'>

export function WorkbookNamedRangesDialog({
	workbook,
	onChange,
	onClose,
}: {
	workbook: WorkspaceWorkbook
	onChange: (name: string, target: RangeTarget | null) => void
	onClose: () => void
}) {
	const id = useId()
	const ranges = workbook.namedRanges ?? []
	const [name, setName] = useState(ranges[0]?.name ?? '')
	const range = ranges.find((range) => range.name === name)

	return (
		<ModalDialog label="Manage named ranges" width={420} onClose={onClose}>
			<div
				{...css({
					'--display': 'grid',
					'--gap': `calc(${spacing.xs} * 12 / 4)`,
				})}
			>
				<h2 {...css({ '--margin': 0, '--font-size': '1rem' })}>
					Manage named ranges
				</h2>
				{ranges.length > 0 ? (
					<Combobox
						id={id}
						label="Named range"
						selectOnly
						value={name}
						options={ranges.map(({ name }) => ({ id: name, label: name }))}
						onChange={setName}
					/>
				) : (
					<p {...css({ '--margin': 0 })}>No named ranges</p>
				)}
				{range && (
					<NamedRangeEditor
						key={range.name}
						workbook={workbook}
						range={range}
						onChange={(target) => {
							onChange(range.name, target)
							onClose()
						}}
					/>
				)}
			</div>
		</ModalDialog>
	)
}

function NamedRangeEditor({
	workbook,
	range,
	onChange,
}: {
	workbook: WorkspaceWorkbook
	range: WorkbookNamedRange
	onChange: (target: RangeTarget | null) => void
}) {
	const id = useId()
	const current = resolveWorkbookNamedRange(workbook, range)
	const [sheetId, setSheetId] = useState(range.sheetId)
	const [address, setAddress] = useState(() => {
		if (!current) return ''
		const first = workbookColumnLabel(current.left) + (current.top + 1)
		const last = workbookColumnLabel(current.right) + (current.bottom + 1)
		return first === last ? first : first + ':' + last
	})
	const [error, setError] = useState('')
	function change(target: RangeTarget | null) {
		try {
			onChange(target)
		} catch (error) {
			setError(error instanceof Error ? error.message : String(error))
		}
	}
	return (
		<form
			{...css({ '--display': 'grid', '--gap': `calc(${spacing.xs} * 12 / 4)` })}
			onSubmit={(event) => {
				event.preventDefault()
				const sheet = workbook.sheets.find((sheet) => sheet.id === sheetId)
				const target = sheet && resolveWorkbookAddress(sheet, address)
				if (!target) {
					setError('Enter a cell or range on the selected sheet.')
					return
				}
				change({ sheetId, ...target.bounds })
			}}
		>
			<Combobox
				id={id}
				label="Sheet"
				selectOnly
				value={sheetId}
				options={workbook.sheets.map(({ id, name }) => ({ id, label: name }))}
				onChange={setSheetId}
			/>
			<label {...css({ '--display': 'grid', '--gap': spacing.xs })}>
				Cell range
				<Input
					value={address}
					onChange={(event) => setAddress(event.currentTarget.value)}
					placeholder="A1:B4"
				/>
			</label>
			{error && (
				<p role="alert" {...css({ '--margin': 0 })}>
					{error}
				</p>
			)}
			<div
				{...css({
					'--display': 'flex',
					'--justify-content': 'space-between',
					'--gap': spacing.sm,
				})}
			>
				<Button
					type="button"
					variant="ghost"
					size="md"
					onClick={() => change(null)}
				>
					Remove range
				</Button>
				<Button type="submit" variant="primary" size="sm">
					Save range
				</Button>
			</div>
		</form>
	)
}
