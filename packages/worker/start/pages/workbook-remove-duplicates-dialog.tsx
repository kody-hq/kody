/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import {
	getGhostButtonCss,
	getPrimaryButtonCss,
} from '#universal/styles/style-primitives.ts'
import { colors } from '#universal/styles/tokens.ts'
import { ModalDialog } from '../components/modal-dialog.tsx'

export function WorkbookRemoveDuplicatesDialog(props: {
	address: string
	error: string
	initialColumn?: string
	columns: { id: string; label: string; header: string }[]
	onClose: () => void
	onRemove: (options: {
		columns: string[]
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
				css={{ display: 'grid', gap: 12 }}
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
				<h2 css={{ margin: 0, fontSize: '1rem' }}>{title}</h2>
				{removed === undefined ? (
					<>
						<label css={{ display: 'flex', gap: 8, alignItems: 'center' }}>
							<input
								type="checkbox"
								checked={header}
								onChange={(event) => setHeader(event.currentTarget.checked)}
								css={{ accentColor: colors.primary }}
							/>
							First row is a header
						</label>
						<fieldset
							css={{
								display: 'grid',
								gap: 6,
								margin: 0,
								maxHeight: 240,
								overflow: 'auto',
								border: 0,
								padding: 0,
							}}
						>
							<legend>Columns to compare</legend>
							{props.columns.map(({ id, label, header: heading }) => (
								<label
									key={id}
									css={{ display: 'flex', gap: 8, alignItems: 'center' }}
								>
									<input
										type="checkbox"
										checked={columns.includes(id)}
										onChange={(event) => {
											const checked = event.currentTarget.checked
											setColumns((current) =>
												checked
													? [...current, id]
													: current.filter((column) => column !== id),
											)
										}}
										css={{ accentColor: colors.primary }}
									/>
									{header && heading ? label + ' · ' + heading : label}
								</label>
							))}
						</fieldset>
					</>
				) : (
					<p role="status" css={{ margin: 0 }}>
						{removed === 0
							? 'No duplicate rows found.'
							: 'Removed ' +
								removed +
								(removed === 1 ? ' duplicate row.' : ' duplicate rows.')}
					</p>
				)}
				{props.error && removed === undefined && (
					<p role="alert" css={{ margin: 0, color: colors.textMuted }}>
						{props.error}
					</p>
				)}
				<div css={{ display: 'flex', justifyContent: 'end', gap: 8 }}>
					<button
						type="button"
						css={getGhostButtonCss({ size: 'sm' })}
						disabled={pending}
						onClick={props.onClose}
					>
						{removed === undefined ? 'Cancel' : 'Done'}
					</button>
					{removed === undefined && (
						<button
							type="submit"
							css={getPrimaryButtonCss()}
							disabled={pending || !columns.length}
						>
							Remove duplicates
						</button>
					)}
				</div>
			</form>
		</ModalDialog>
	)
}
