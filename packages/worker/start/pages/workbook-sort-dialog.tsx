/** @jsxImportSource @emotion/react */
import { useId, useState, type RefObject } from 'react'
import {
	getGhostButtonCss,
	getPrimaryButtonCss,
} from '#universal/styles/style-primitives.ts'
import { colors } from '#universal/styles/tokens.ts'
import type { WorkbookSortRule } from '#universal/workspace-workbook.ts'
import { Combobox, type ComboboxOption } from '../components/combobox.tsx'
import { ModalDialog } from '../components/modal-dialog.tsx'

const directions = [
	{ id: 'ascending', label: 'Ascending' },
	{ id: 'descending', label: 'Descending' },
]

export function WorkbookSortDialog(props: {
	address: string
	columns: ComboboxOption[]
	headerLabel: (column: string) => string
	onClose: () => void
	returnFocus: RefObject<HTMLButtonElement | null>
	onSort: (options: { rules: WorkbookSortRule[]; header: boolean }) => void
}) {
	const id = useId()
	const [header, setHeader] = useState(false)
	const [rules, setRules] = useState<WorkbookSortRule[]>([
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
			<div css={{ display: 'grid', gap: 12 }}>
				<h2 css={{ margin: 0, fontSize: '1rem' }}>{title}</h2>
				<label css={{ display: 'flex', alignItems: 'center', gap: 8 }}>
					<input
						type="checkbox"
						checked={header}
						onChange={(event) => setHeader(event.currentTarget.checked)}
						css={{ accentColor: colors.primary }}
					/>
					First row is a header
				</label>
				{rules.map((rule, index) => (
					<div
						key={index}
						css={{
							display: 'grid',
							gridTemplateColumns: '1fr 1fr auto',
							gap: 8,
							alignItems: 'end',
						}}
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
							<button
								type="button"
								css={getGhostButtonCss({ size: 'sm' })}
								aria-label={`Remove sort column ${index + 1}`}
								onClick={() =>
									setRules((current) => current.filter((_, i) => index !== i))
								}
							>
								Remove
							</button>
						)}
					</div>
				))}
				<div
					css={{
						display: 'flex',
						justifyContent: 'space-between',
						flexWrap: 'wrap',
						gap: 8,
					}}
				>
					<button
						type="button"
						css={getGhostButtonCss({ size: 'sm' })}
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
					</button>
					<div css={{ display: 'flex', gap: 4 }}>
						<button
							type="button"
							css={getGhostButtonCss({ size: 'sm' })}
							onClick={props.onClose}
						>
							Cancel
						</button>
						<button
							type="button"
							css={getPrimaryButtonCss()}
							onClick={() => props.onSort({ rules, header })}
						>
							Sort
						</button>
					</div>
				</div>
			</div>
		</ModalDialog>
	)
}
