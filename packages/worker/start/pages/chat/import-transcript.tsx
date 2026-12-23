/** @jsxImportSource @emotion/react */
import { useRef, useState } from 'react'
import type { ChatRoomSummary } from '#universal/kody-chat.ts'
import { Button } from '../../components/button.tsx'
import {
	Dialog,
	DialogActions,
	type DialogProps,
} from '../../components/dialog.tsx'
import { Field } from '../../components/field.tsx'
import { Input } from '../../components/input.tsx'
import { stackCss } from '../../components/layout.tsx'
import { useResourceLifetime } from '../../lib/primitives.ts'
import { uploadChatFile, type LocalFile } from './attachments.tsx'
import { ChatError, muted, useChatTask } from './shared.tsx'
import type { ChatSession } from './session.ts'

/** Keep both IDs stable when an upload or the publish receipt is lost. */
export function ImportTranscript({
	finalFocus,
	room,
	session,
	close,
	onImported,
}: {
	finalFocus?: DialogProps['finalFocus']
	room: ChatRoomSummary
	session: ChatSession
	close: () => void
	onImported: () => void
}) {
	const [title, setTitle] = useState('')
	const [source, setSource] = useState('')
	const [date, setDate] = useState('')
	const [progress, setProgress] = useState(0)
	const [selected, setSelected] = useState<LocalFile & { streamId: string }>()
	const controller = useRef<AbortController | null>(null)
	const input = useRef<HTMLInputElement>(null)
	const task = useChatTask()
	useResourceLifetime(() => () => controller.current?.abort(), [])
	function pick(file?: File) {
		if (!file) return
		task.setError(null)
		setSelected(undefined)
		if (
			!/\.(md|markdown|txt)$/i.test(file.name) ||
			file.name.length > 255 ||
			file.size === 0 ||
			file.size > 2 * 1024 * 1024
		) {
			task.setError(
				'Choose a nonempty .txt or .md file up to 2 MiB with a name up to 255 characters.',
			)
			return
		}
		setSelected({
			file,
			id: crypto.randomUUID(),
			streamId: crypto.randomUUID(),
		})
		setTitle(file.name.replace(/\.[^.]+$/, '').slice(0, 120))
		setProgress(0)
	}
	async function publish() {
		if (!selected || controller.current) return
		const { file, id, streamId } = selected
		const abort = new AbortController()
		controller.current = abort
		try {
			const bytes = await file.arrayBuffer()
			let valid = false
			try {
				const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
				valid = !!text.trim() && !text.includes('\0')
			} catch {
				valid = false
			}
			if (!valid)
				throw new Error('Choose a UTF-8 text file containing a transcript.')
			abort.signal.throwIfAborted()
			const type = /\.txt$/i.test(file.name) ? 'text/plain' : 'text/markdown'
			const upload = { file: new File([bytes], file.name, { type }), id }
			const attachment_id = await uploadChatFile(
				room.orgSlug,
				room.id,
				upload,
				setProgress,
				abort.signal,
			)
			abort.signal.throwIfAborted()
			const result = await session.submit({
				type: 'stream',
				room_id: room.id,
				stream_id: streamId,
				index: 0,
				final: true,
				title: title.trim(),
				archive: { source: source.trim(), ...(date && { date }) },
				attachment_id,
			})
			if (
				!('event' in result) ||
				result.event.type !== 'media' ||
				!result.event.archive
			)
				throw new Error('No import receipt. Retry with the same file.')
			if (!abort.signal.aborted) onImported()
		} finally {
			controller.current = null
		}
	}
	const ready = selected && title.trim() && source.trim()
	return (
		<Dialog
			finalFocus={finalFocus}
			open
			size="md"
			title="Import transcript"
			onClose={() => {
				if (!task.pending) close()
			}}
			description={
				<>
					Share one past conversation with people and agents who can read files
					and streams in <bdi>{room.name}</bdi>. Only import material you have
					permission to share.
				</>
			}
		>
			<form
				css={stackCss('md')}
				onSubmit={(e) => {
					e.preventDefault()
					if (ready) void task.run(publish)
				}}
			>
				<input
					hidden
					aria-label="Transcript file"
					ref={input}
					type="file"
					accept=".txt,.md,.markdown"
					onChange={(e) => {
						pick(e.currentTarget.files?.[0])
						e.currentTarget.value = ''
					}}
				/>
				<Button
					type="button"
					variant="secondary"
					disabled={task.pending}
					onClick={() => input.current?.click()}
				>
					{selected ? 'Change file' : 'Choose transcript'}
				</Button>
				<span css={{ ...muted, overflowWrap: 'anywhere' }}>
					{selected ? (
						<bdi>{selected.file.name}</bdi>
					) : (
						'UTF-8 text or Markdown, up to 2 MiB'
					)}
				</span>
				<Field label="Conversation title">
					<Input
						required
						disabled={task.pending}
						maxLength={120}
						value={title}
						onChange={(e) => setTitle(e.currentTarget.value)}
					/>
				</Field>
				<Field label="Source">
					<Input
						required
						disabled={task.pending}
						maxLength={64}
						placeholder="Google Meet, phone call, field notes…"
						value={source}
						onChange={(e) => setSource(e.currentTarget.value)}
					/>
				</Field>
				<Field label="Original date (optional)">
					<Input
						type="date"
						disabled={task.pending}
						value={date}
						onChange={(e) => setDate(e.currentTarget.value)}
					/>
				</Field>
				<p css={muted}>
					The text stays as written. Old mentions and requests stay quiet.
					Packages and webhooks can subscribe to imports. Files use workspace
					storage and credits.
				</p>
				{task.error && (
					<ChatError message={task.error} dismiss={() => task.setError(null)} />
				)}
				<DialogActions>
					<Button
						type="button"
						variant="ghost"
						disabled={task.pending}
						onClick={close}
					>
						Cancel
					</Button>
					<Button
						type="submit"
						disabled={!ready}
						pending={task.pending}
						pendingLabel={
							selected
								? 'Importing ' +
									Math.round((progress / selected.file.size) * 100) +
									'%'
								: 'Importing…'
						}
					>
						Import conversation
					</Button>
				</DialogActions>
			</form>
		</Dialog>
	)
}
