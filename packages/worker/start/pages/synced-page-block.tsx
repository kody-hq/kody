import { css } from '@tokenami/css'
import { Button } from '../components/button.tsx'
import { spacing } from '#universal/styles/tokens.ts'
import { lazy, Suspense, useRef, useState } from 'react'
import { patchWorkspacePageBlocks } from '#start/server/files'
import {
	readWorkspacePage,
	writeWorkspacePage,
} from '#universal/workspace-page.ts'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { ModalDialog } from '../components/modal-dialog.tsx'
import { WorkspaceFileStatus } from './workspace-file-status.tsx'

const WorkspacePageEditor = lazy(() =>
	import('./workspace-page-editor.tsx').then(({ WorkspacePageEditor }) => ({
		default: WorkspacePageEditor,
	})),
)

export function SyncedPageBlock({
	content,
	blockId,
	source,
}: {
	content: string
	blockId: string
	source?: {
		orgSlug: string
		connecting: boolean
		fileId: string
		revisionId?: string
		onSaved: () => void
	}
}) {
	const [draft, setDraft] = useState<{
		content: string
		base: string
		original: string
	}>()
	const [message, setMessage] = useState('')
	const [conflict, setConflict] = useState(false)
	const [saving, setSaving] = useState(false)
	const trigger = useRef<HTMLButtonElement>(null)
	const block = readWorkspacePage(content)?.blocks.find(
		(item) => item.id === blockId,
	)
	const preview =
		block && ('text' in block || block.kind === 'table')
			? writeWorkspacePage([block])
			: undefined

	async function save() {
		if (!source || !draft || saving || conflict) return
		const blocks = readWorkspacePage(draft.content)?.blocks
		const next = blocks?.[0]
		if (
			blocks?.length !== 1 ||
			next?.id !== blockId ||
			!('text' in next || next.kind === 'table')
		) {
			setMessage('Keep the edit in one block.')
			return
		}
		setSaving(true)
		setMessage('')
		try {
			const result = await patchWorkspacePageBlocks({
				data: {
					orgSlug: source.orgSlug,
					input: {
						file_id: source.fileId,
						write_id: crypto.randomUUID(),
						base_revision_id: draft.base,
						operations: [{ kind: 'replace', block: next }],
					},
				},
			})
			if (!result.ok) {
				setConflict(true)
				setMessage(
					'The source Page changed. Copy your edits, then reopen the block to edit the latest version.',
				)
				return
			}
			setDraft(undefined)
			source.onSaved()
		} catch (error) {
			setMessage(
				error instanceof Error ? error.message : 'Could not save the block.',
			)
		} finally {
			setSaving(false)
		}
	}

	return (
		<div
			{...css({ '--padding': `${spacing.sm} calc(${spacing.xs} * 12 / 4)` })}
		>
			{source?.revisionId && preview && (
				<div {...css({ '--display': 'flex', '--justify-content': 'end' })}>
					<Button
						type="button"
						ref={trigger}
						variant="ghost"
						size="sm"
						disabled={source.connecting}
						onClick={() => {
							if (!source.revisionId) return
							setConflict(false)
							setMessage('')
							setDraft({
								base: source.revisionId,
								content: preview,
								original: preview,
							})
						}}
					>
						Edit synced block
					</Button>
				</div>
			)}
			{preview ? (
				<Suspense fallback={<LoadingIndicator label="Loading synced block" />}>
					<WorkspacePageEditor
						embedded
						content={preview}
						files={[]}
						renderFile={() => null}
					/>
				</Suspense>
			) : (
				<WorkspaceFileStatus message="Source block unavailable." />
			)}
			{source && draft && (
				<ModalDialog
					label="Edit synced block"
					width={720}
					finalFocus={trigger}
					onClose={() => {
						if (!saving) setDraft(undefined)
					}}
				>
					<Suspense fallback={<LoadingIndicator label="Loading editor" />}>
						<WorkspacePageEditor
							embedded
							content={draft.content}
							onChange={(next) =>
								setDraft((current) =>
									current && current.content === next
										? current
										: current && { ...current, content: next },
								)
							}
							files={[]}
							renderFile={() => null}
						/>
					</Suspense>
					{message && <p role="alert">{message}</p>}
					<div
						{...css({
							'--display': 'flex',
							'--justify-content': 'end',
							'--gap': spacing.sm,
							'--margin-top': `calc(${spacing.xs} * 12 / 4)`,
						})}
					>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							disabled={saving}
							onClick={() => setDraft(undefined)}
						>
							Cancel
						</Button>
						<Button
							type="button"
							variant="primary"
							size="sm"
							disabled={saving || conflict || draft.content === draft.original}
							onClick={() => void save()}
						>
							{saving ? 'Saving…' : 'Save to source'}
						</Button>
					</div>
				</ModalDialog>
			)}
		</div>
	)
}
