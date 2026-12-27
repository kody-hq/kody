/** @jsxImportSource @emotion/react */
import { Button } from '../components/button.tsx'
import { Input } from '../components/input.tsx'
import { spacing } from '#universal/styles/tokens.ts'
import { useId, useState } from 'react'
import type { FileMetadata } from '#universal/files.ts'
import { workspacePageMediaType } from '#universal/workspace-page.ts'
import { getFieldControlCss } from '#universal/styles/style-primitives.ts'
import { Combobox } from '../components/combobox.tsx'
import { ModalDialog } from '../components/modal-dialog.tsx'
import { workspaceFileAncestors } from './workspace-breadcrumbs.tsx'

export function WorkspacePageTemplateDialog({
	files,
	busy,
	error,
	onClose,
	onCreate,
}: {
	files: Array<FileMetadata>
	busy: boolean
	error: string
	onClose: () => void
	onCreate: (file: FileMetadata, name: string) => void
}) {
	const pickerId = useId()
	const [sourceId, setSourceId] = useState('')
	const [name, setName] = useState('')
	const byId = new Map(files.map((file) => [file.id, file]))
	const source = byId.get(sourceId)
	const options = files
		.filter(
			(file) => file.mediaType === workspacePageMediaType && !file.trashedAt,
		)
		.map((file) => {
			const folders = workspaceFileAncestors(file, byId)
				.slice(0, -1)
				.map(({ name }) => name)
			return {
				id: file.id,
				label: folders.length
					? file.name + ' · ' + folders.join(' / ')
					: file.name,
				keywords: folders,
			}
		})
		.sort((a, b) => a.label.localeCompare(b.label))
	return (
		<ModalDialog
			label="New page from template"
			onClose={() => {
				if (!busy) onClose()
			}}
			width={420}
		>
			<form
				css={{ display: 'grid', gap: `calc(${spacing.xs} * 12 / 4)` }}
				onSubmit={(event) => {
					event.preventDefault()
					if (!busy && source && name.trim()) onCreate(source, name.trim())
				}}
			>
				<Combobox
					id={pickerId}
					label="Template Page"
					placeholder="Search Pages"
					options={options}
					value={sourceId}
					disabled={busy}
					onChange={(id) => {
						setSourceId(id)
						if (
							!name ||
							(source && name === source.name.slice(0, 195).trimEnd() + ' copy')
						) {
							const next = byId.get(id)
							setName(next ? next.name.slice(0, 195).trimEnd() + ' copy' : '')
						}
					}}
				/>
				<label css={{ display: 'grid', gap: spacing.xs }}>
					Page name
					<Input
						css={getFieldControlCss()}
						required
						disabled={busy}
						maxLength={200}
						value={name}
						onChange={(event) => setName(event.target.value)}
					/>
				</label>
				{error && <div role="alert">{error}</div>}
				<div css={{ display: 'flex', justifyContent: 'end', gap: spacing.sm }}>
					<Button
						variant="ghost"
						size="sm"
						type="button"
						disabled={busy}
						onClick={onClose}
					>
						Cancel
					</Button>
					<Button
						variant="primary"
						size="sm"
						type="submit"
						disabled={busy || !source || !name.trim()}
						pending={busy}
						pendingLabel="Creating…"
					>
						Create page
					</Button>
				</div>
			</form>
		</ModalDialog>
	)
}
