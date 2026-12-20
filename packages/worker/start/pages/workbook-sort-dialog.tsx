import { css } from '@tokenami/css'
import { Button } from '../components/button.tsx'
import { Checkbox } from '../components/choice-controls.tsx'
import { useId, useState, type RefObject } from 'react'
import { spacing, colors } from '#universal/styles/tokens.ts'
import type { WorkbookSortRule } from '#universal/workspace-workbook.ts'
import { Combobox, type ComboboxOption } from '../components/combobox.tsx'
import { ModalDialog } from '../components/modal-dialog.tsx'

const directions = [
	{ id: 'ascending', label: 'Ascending' },
	{ id: 'descending', label: 'Descending' },
]

export function WorkbookSortDialog(props: {
	address: string
	columns: Array<ComboboxOption>
	headerLabel: (column: string) => string
	onClose: () => void
	returnFocus: RefObject<HTMLButtonElement | null>
	onSort: (options: { rules: Array<WorkbookSortRule>; header: boolean }) => void
}) {
	const id = useId()
	const [header, setHeader] = useState(false)
	const [rules, setRules] = useState<Array<WorkbookSortRule>>([
		{ column: props.columns[0]!.id, direction: 'ascending' },
	])
	const title = `Sort range · ${props.address}`
	const unused = props.columns.filter(
		(column) => !rules.some((rule) => rule.column === column.id),
	)
	const updateRule = (index: number, patch: Partial<WorkbookSortRule>) =>
		setRules((current) =>
			current.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)),
		)
	return (
		<ModalDialog
			label={title}
			onClose={props.onClose}
			finalFocus={props.returnFocus}
			width={520}
		>
			<div
				{...css({
					'--display': 'grid',
					'--gap': `calc(${spacing.xs} * 12 / 4)`,
				})}
			>
				<h2 {...css({ '--margin': 0, '--font-size': '1rem' })}>{title}</h2>
				<label
					{...css({
						'--display': 'flex',
						'--align-items': 'center',
						'--gap': spacing.sm,
					})}
				>
					<Checkbox
						checked={header}
						onChange={(event) => setHeader(event.currentTarget.checked)}
						{...css({ '--accent-color': colors.primary })}
					/>
					First row is a header
				</label>
				{rules.map((rule, index) => (
					<div
						key={index}
						{...css({
							'--display': 'grid',
							'--grid-template-columns': '1fr 1fr auto',
							'--gap': spacing.sm,
							'--align-items': 'end',
						})}
					>
						<Combobox
							id={id + '-column-' + index}
							label={index === 0 ? 'Sort by' : 'Then by'}
							selectOnly
							options={props.columns
								.filter(
									(column) =>
										column.id === rule.column || unused.includes(column),
								)
								.map((column) => {
									const label = header ? props.headerLabel(column.id) : ''
									return label
										? { ...column, label: column.label + ' · ' + label }
										: column
								})}
							value={rule.column}
							onChange={(column) => updateRule(index, { column })}
						/>
						<Combobox
							id={id + '-direction-' + index}
							label="Direction"
							selectOnly
							options={directions}
							value={rule.direction}
							onChange={(direction) => {
								if (direction === 'ascending' || direction === 'descending')
									updateRule(index, { direction })
							}}
						/>
						{rules.length > 1 && (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								aria-label={`Remove sort column ${index + 1}`}
								onClick={() =>
									setRules((current) => current.filter((_, i) => index !== i))
								}
							>
								Remove
							</Button>
						)}
					</div>
				))}
				<div
					{...css({
						'--display': 'flex',
						'--justify-content': 'space-between',
						'--flex-wrap': 'wrap',
						'--gap': spacing.sm,
					})}
				>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						disabled={!unused.length}
						onClick={() => {
							const next = unused[0]
							if (next)
								setRules([
									...rules,
									{ column: next.id, direction: 'ascending' },
								])
						}}
					>
						Add sort column
					</Button>
					<div {...css({ '--display': 'flex', '--gap': spacing.xs })}>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onClick={props.onClose}
						>
							Cancel
						</Button>
						<Button
							type="button"
							variant="primary"
							size="sm"
							onClick={() => props.onSort({ rules, header })}
						>
							Sort
						</Button>
					</div>
				</div>
			</div>
		</ModalDialog>
	)
}
