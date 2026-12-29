/** @jsxImportSource @emotion/react */
import { useQuery } from '@tanstack/react-query'
import { Button } from '../components/button.tsx'
import { Dialog } from '../components/dialog.tsx'
import { useState } from 'react'
import type { FileMetadata } from '#universal/files.ts'
import {
	workspaceDirectoryMediaType,
	workspacePageMediaType,
} from '#universal/workspace-media-types.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { readFileMovePreview } from '#start/server/file-collaboration'
import { Input, Select } from '../components/input.tsx'
import { sortMoveDestinations } from './file-move-destinations.ts'

export function FileActionDialog({
	item,
	action,
	destinations,
	canCreate,
	busy,
	orgSlug,
	onSubmit,
	onClose,
	collaborationEnabled = false,
}: {
	item: FileMetadata
	collaborationEnabled?: boolean
	action: 'rename' | 'move' | 'trash' | 'delete'
	destinations: Array<{ id: string; name: string }>
	canCreate: boolean
	busy: boolean
	orgSlug: string
	onSubmit: (changes: {
		name?: string
		parent_id?: string | null
		access_preview_token?: string
	}) => Promise<boolean | string | undefined>
	onClose: () => void
}) {
	const [name, setName] = useState(item.name)
	const [parent, setParent] = useState(item.parentId ?? '')
	const [previewAttempt, setPreviewAttempt] = useState(0)
	const preview = useQuery({
		queryKey: [
			'file-move-preview',
			orgSlug,
			item.id,
			parent || null,
			previewAttempt,
		],
		queryFn: () =>
			readFileMovePreview({
				data: { orgSlug, fileId: item.id, parentId: parent || null },
			}),
		enabled: action === 'move' && collaborationEnabled,
		staleTime: Infinity,
		gcTime: 0,
		retry: false,
		refetchOnWindowFocus: false,
	})
	const movePreview: { changed: boolean; token: string } | null =
		preview.data ?? null
	const previewError = preview.isError
		? 'Could not check destination access.'
		: ''
	const [message, setMessage] = useState('')
	const title =
		action === 'rename'
			? 'Rename'
			: action === 'move'
				? 'Move to'
				: action === 'delete'
					? 'Delete permanently'
					: 'Move to trash'
	return (
		<Dialog
			open
			aria-label={`${title} ${item.name}`}
			onClose={onClose}
			size="sm"
			// Fields sit beside `lg` buttons here, so they get a little more height
			// than the compact scale gives them.
			css={{ '@media (pointer: fine)': { '--control-padding-y': '0.4375rem' } }}
		>
			<form
				onSubmit={async (event) => {
					event.preventDefault()
					setMessage('')

					const ok = await onSubmit(
						action === 'rename'
							? { name }
							: action === 'move'
								? {
										parent_id: parent || null,
										access_preview_token: movePreview?.token,
									}
								: {},
					)
					if (typeof ok === 'string') setMessage(ok)
					else if (ok) onClose()
					else
						setMessage(
							'Could not update this item. Check the workspace message and try again.',
						)
				}}
				css={{
					display: 'grid',
					gridTemplateColumns: 'minmax(0, 1fr)',
					gap: spacing.md,
				}}
			>
				<div>
					<h2 css={{ margin: 0, fontSize: '1.1rem' }}>{title}</h2>
					{action === 'move' && (
						<p
							css={{
								margin: `${spacing.xs} 0 0`,
								color: colors.textMuted,
								fontSize: 13,
								overflowWrap: 'anywhere',
							}}
						>
							{item.name}
						</p>
					)}
				</div>
				{action === 'rename' ? (
					<Input
						autoFocus
						aria-label="New name"
						// Typing replaces the name and keeps the extension, and a long
						// name shows its start instead of its end.
						onFocus={(event) => {
							const input = event.currentTarget
							const extension = input.value.lastIndexOf('.')
							input.setSelectionRange(
								0,
								extension > 0 ? extension : input.value.length,
								'backward',
							)
							input.scrollLeft = 0
						}}
						value={name}
						maxLength={200}
						onChange={(event) => setName(event.target.value)}
					/>
				) : action === 'move' ? (
					<Select
						autoFocus
						aria-label="Destination"
						css={{ minWidth: 0, textOverflow: 'ellipsis' }}
						value={parent}
						onChange={(event) => {
							setParent(event.target.value)
						}}
					>
						{canCreate && <option value="">Workspace</option>}
						{sortMoveDestinations(destinations).map((option) => (
							<option key={option.id} value={option.id}>
								{option.name}
							</option>
						))}
					</Select>
				) : (
					<p css={{ margin: 0, overflowWrap: 'anywhere' }}>
						{action === 'delete'
							? `Delete “${item.name}” and all its versions for everyone? This can’t be undone.`
							: item.mediaType === workspaceDirectoryMediaType ||
								  item.mediaType === workspacePageMediaType
								? `Move “${item.name}” and everything inside it to trash? You can restore it later.`
								: `Move “${item.name}” to trash? You can restore it later.`}
					</p>
				)}
				{action === 'move' && collaborationEnabled && (
					<div css={{ fontSize: 13, color: colors.textMuted }}>
						{previewError ? (
							<>
								<p role="status" css={{ margin: 0, color: colors.danger }}>
									{previewError}
								</p>
								<Button
									type="button"
									variant="secondary"
									size="lg"
									onClick={() => {
										setPreviewAttempt((attempt) => attempt + 1)
									}}
								>
									Try again
								</Button>
							</>
						) : !movePreview ? (
							<p role="status" css={{ margin: 0 }}>
								Checking destination access…
							</p>
						) : movePreview.changed ? (
							<p
								role="status"
								css={{
									margin: 0,
									padding: `${spacing.sm} ${spacing.sm}`,
									border: `1px solid ${colors.border}`,
									borderRadius: 6,
								}}
							>
								This move changes inherited access. Direct shares stay with this
								item.
							</p>
						) : null}
					</div>
				)}
				{message && (
					<p
						role="status"
						css={{ margin: 0, color: colors.danger, fontSize: 13 }}
					>
						{message}
					</p>
				)}
				<div
					css={{ display: 'flex', gap: spacing.sm, justifyContent: 'flex-end' }}
				>
					<Button type="button" variant="secondary" size="lg" onClick={onClose}>
						Cancel
					</Button>
					<Button
						disabled={
							busy ||
							(action === 'move' &&
								// Nothing to do while the item is already there.
								(parent === (item.parentId ?? '') ||
									(!canCreate && !parent) ||
									(collaborationEnabled && !movePreview))) ||
							(action === 'rename' && !name.trim())
						}
						variant={
							action === 'trash' || action === 'delete' ? 'danger' : 'primary'
						}
						size="lg"
					>
						{action === 'move' ? 'Move' : title}
					</Button>
				</div>
			</form>
		</Dialog>
	)
}
