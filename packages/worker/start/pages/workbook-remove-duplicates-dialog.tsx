import { css } from '@tokenami/css'
import { Button } from '../components/button.tsx'
import { Checkbox } from '../components/choice-controls.tsx'
import { useState } from 'react'
import { spacing, colors } from '#universal/styles/tokens.ts'
import { ModalDialog } from '../components/modal-dialog.tsx'

export function WorkbookRemoveDuplicatesDialog(props: {
	address: string
	error: string
	initialColumn?: string
	columns: Array<{ id: string; label: string; header: string }>
	onClose: () => void
	onRemove: (options: {
		columns: Array<string>
		header: boolean
	}) => Promise<number | undefined>
}) {
	const [header, setHeader] = useState(false)
	const [columns, setColumns] = useState(() =>
		props.initialColumn
			? [props.initialColumn]
			: props.columns.map(({ id }) => id),
	)
	const [pending, setPending] = useState(false)
	const [removed, setRemoved] = useState<number>()
	const title = 'Remove duplicates · ' + props.address
	return (
		<ModalDialog
			label={title}
			onClose={() => {
				if (!pending) props.onClose()
			}}
			width={440}
		>
			<form
				{...css({
					'--display': 'grid',
					'--gap': `calc(${spacing.xs} * 12 / 4)`,
				})}
				onSubmit={async (event) => {
					event.preventDefault()
					if (!columns.length || pending) return
					setPending(true)
					try {
						const count = await props.onRemove({ columns, header })
						if (count !== undefined) setRemoved(count)
					} finally {
						setPending(false)
					}
				}}
			>
				<h2 {...css({ '--margin': 0, '--font-size': '1rem' })}>{title}</h2>
				{removed === undefined ? (
					<>
						<label
							{...css({
								'--display': 'flex',
								'--gap': spacing.sm,
								'--align-items': 'center',
							})}
						>
							<Checkbox
								checked={header}
								onChange={(event) => setHeader(event.currentTarget.checked)}
								{...css({ '--accent-color': colors.primary })}
							/>
							First row is a header
						</label>
						<fieldset
							{...css({
								'--display': 'grid',
								'--gap': `calc(${spacing.xs} * 6 / 4)`,
								'--margin': 0,
								'--max-height': '240px',
								'--overflow': 'auto',
								'--border': '0',
								'--padding': 0,
							})}
						>
							<legend>Columns to compare</legend>
							{props.columns.map(({ id, label, header: heading }) => (
								<label
									key={id}
									{...css({
										'--display': 'flex',
										'--gap': spacing.sm,
										'--align-items': 'center',
									})}
								>
									<Checkbox
										checked={columns.includes(id)}
										onChange={(event) => {
											const checked = event.currentTarget.checked
											setColumns((current) =>
												checked
													? [...current, id]
													: current.filter((column) => column !== id),
											)
										}}
										{...css({ '--accent-color': colors.primary })}
									/>
									{header && heading ? label + ' · ' + heading : label}
								</label>
							))}
						</fieldset>
					</>
				) : (
					<p role="status" {...css({ '--margin': 0 })}>
						{removed === 0
							? 'No duplicate rows found.'
							: 'Removed ' +
								removed +
								(removed === 1 ? ' duplicate row.' : ' duplicate rows.')}
					</p>
				)}
				{props.error && removed === undefined && (
					<p
						role="alert"
						{...css({ '--margin': 0, '--color': colors.textMuted })}
					>
						{props.error}
					</p>
				)}
				<div
					{...css({
						'--display': 'flex',
						'--justify-content': 'end',
						'--gap': spacing.sm,
					})}
				>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						disabled={pending}
						onClick={props.onClose}
					>
						{removed === undefined ? 'Cancel' : 'Done'}
					</Button>
					{removed === undefined && (
						<Button
							type="submit"
							variant="primary"
							size="sm"
							disabled={pending || !columns.length}
						>
							Remove duplicates
						</Button>
					)}
				</div>
			</form>
		</ModalDialog>
	)
}
