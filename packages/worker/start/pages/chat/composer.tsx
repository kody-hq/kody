/** @jsxImportSource @emotion/react */
import {
	useImperativeHandle,
	useMemo,
	useRef,
	useState,
	type Ref,
	type RefObject,
	type DragEvent,
} from 'react'
import { useHydrated } from '../../components/use-hydrated.ts'
import { Button } from '../../components/button.tsx'
import { Checkbox } from '../../components/choice-controls.tsx'
import {
	Dialog,
	DialogActions,
	type DialogProps,
} from '../../components/dialog.tsx'
import { Field } from '../../components/field.tsx'
import { renderIcon } from '../../components/icon.tsx'
import {
	Menu,
	MenuContent,
	MenuItem,
	MenuSeparator,
	MenuTrigger,
} from '../../components/menu.tsx'
import { visuallyHiddenCss } from '#universal/styles/style-primitives.ts'
import { Input, InputGroup, Textarea } from '../../components/input.tsx'
import { Inline, Stack, stackCss } from '../../components/layout.tsx'
import {
	useLayoutMeasure,
	useResourceLifetime,
	useExternalInstanceSync,
} from '../../lib/primitives.ts'
import type { ChatMessage, ChatSnapshot } from '#universal/kody-chat.ts'
import { colors, radius, spacing } from '#universal/styles/tokens.ts'
import {
	ClipRecorder,
	DraftFile,
	uploadChatFile,
	type LocalFile,
} from './attachments.tsx'
import { mentionSuggestions, restrictedMention } from './mentions.tsx'
import { ActivityLine, typingSignal } from './activity.tsx'
import type { ChatSession } from './session.ts'
import {
	ChatError,
	chatIcon,
	clipped,
	handle,
	muted,
	narrowChat,
	useChatTask,
	useMenuDialog,
} from './shared.tsx'

type Question = NonNullable<ChatMessage['question']>

export function composerTools(room: ChatSnapshot['room']) {
	const canUpload = room.actions.includes('upload')
	const canAsk = room.actions.includes('ask')
	const canRequest = room.actions.includes('request_approval')
	const questionLabel = canAsk
		? 'Ask a question'
		: canRequest
			? 'Request human approval'
			: null
	const canMention = room.actions.includes('mention')
	const canMentionTeam = room.actions.includes('mention_team')
	const mentionLabel = canMention
		? canMentionTeam
			? 'Mention a person or team'
			: 'Mention a person'
		: canMentionTeam
			? 'Mention a team'
			: null
	return {
		canUpload,
		canAsk,
		canRequest,
		canMention,
		canMentionTeam,
		mentionLabel,
		questionLabel,
	}
}

function canType({ room, self, paused }: ChatSnapshot) {
	return (
		!paused &&
		self.kind === 'human' &&
		room.actions.includes('presence') &&
		room.actions.includes('activity')
	)
}

function QuestionDialog({
	finalFocus,
	initial,
	snapshot,
	onSave,
	onClose,
}: {
	finalFocus?: DialogProps['finalFocus']
	initial: Question | null
	snapshot: ChatSnapshot
	onSave: (question: Question) => void
	onClose: () => void
}) {
	const participants = new Map<string, string>()
	for (const { actor } of snapshot.participants) {
		if (!participants.has(actor.username) || actor.kind === 'human')
			participants.set(actor.username, actor.id)
	}
	const [to, setTo] = useState(initial?.to ?? '')
	// A live roster update must not move a drafted approval to another account.
	const [participantId, setParticipantId] = useState(initial?.participant_id)
	const [options, setOptions] = useState(initial?.choices ?? ['', ''])
	const canAsk = snapshot.room.actions.includes('ask')
	const canRequest = snapshot.room.actions.includes('request_approval')
	const [requireApproval, setApproval] = useState(initial?.approval ?? !canAsk)
	const approval = !canAsk || requireApproval
	const blocked = approval && !canRequest
	const choices = options.map((item) => item.trim())
	const repeated =
		new Set(choices.filter(Boolean)).size < choices.filter(Boolean).length
	return (
		<Dialog
			finalFocus={finalFocus}
			open
			title={canAsk ? 'Ask a question' : 'Request human approval'}
			onClose={onClose}
			description="Type your question in the message and give the recipient answers to choose from."
		>
			<form
				css={stackCss()}
				onSubmit={(event) => {
					event.preventDefault()
					// Portal form submissions otherwise bubble to the send handler.
					event.stopPropagation()
					if (blocked) return
					onSave({
						to: to.trim().replace(/^@/, ''),
						participant_id: participantId,
						choices,
						approval,
					})
				}}
			>
				<Field label="Ask" description="Enter a Kody username.">
					<Input
						required
						autoComplete="off"
						list="chat-recipients"
						placeholder="@username"
						maxLength={64}
						pattern="@?[A-Za-z0-9_\-]+"
						value={to}
						onChange={(event) => {
							const value = event.currentTarget.value
							setTo(value)
							setParticipantId(
								participants.get(value.trim().replace(/^@/, '').toLowerCase()),
							)
						}}
					/>
				</Field>
				<datalist id="chat-recipients">
					{[...participants.keys()].map((name) => (
						<option key={name} value={handle(name)}>
							{name}
						</option>
					))}
				</datalist>
				<Stack gap="sm">
					{options.map((choice, index) => (
						<Inline key={index} wrap={false}>
							<Input
								required
								aria-label={`Choice ${index + 1}`}
								maxLength={120}
								placeholder={`Choice ${index + 1}`}
								value={choice}
								onChange={(event) =>
									setOptions(
										options.map((item, at) =>
											at === index ? event.currentTarget.value : item,
										),
									)
								}
							/>
							{options.length > 2 ? (
								<Button
									type="button"
									variant="ghost"
									iconOnly
									aria-label={`Remove choice ${index + 1}`}
									onClick={() =>
										setOptions(options.filter((_, at) => at !== index))
									}
								>
									{renderIcon('close')}
								</Button>
							) : null}
						</Inline>
					))}
					{repeated ? (
						<span role="alert" css={{ color: colors.danger }}>
							Give each choice a different label.
						</span>
					) : null}
					{options.length < 8 ? (
						<Inline>
							<Button
								type="button"
								variant="secondary"
								size="xs"
								onClick={() => setOptions([...options, ''])}
							>
								{renderIcon('plus')}Add choice
							</Button>
						</Inline>
					) : null}
				</Stack>
				{canRequest || blocked ? (
					<label
						css={{ display: 'flex', gap: spacing.sm, alignItems: 'center' }}
					>
						<Checkbox
							checked={approval}
							disabled={!canAsk}
							onChange={(event) => setApproval(event.currentTarget.checked)}
						/>
						Require human approval in the browser
					</label>
				) : null}
				{blocked ? (
					<span role="status" css={muted}>
						Approval access changed. Uncheck approval to ask a regular question.
					</span>
				) : null}
				<DialogActions>
					<Button type="button" variant="secondary" onClick={onClose}>
						Cancel
					</Button>
					<Button
						type="submit"
						disabled={
							blocked || !to.trim() || repeated || choices.some((item) => !item)
						}
					>
						{initial ? 'Save choices' : canAsk ? 'Add question' : 'Add request'}
					</Button>
				</DialogActions>
			</form>
		</Dialog>
	)
}

export type ComposerHandle = {
	reply: (message: ChatMessage) => void
	attach: (files: Array<File>) => void
}

export function useComposerDrop(
	composer: RefObject<ComposerHandle | null>,
	canDrop: boolean,
) {
	const [dropping, setDropping] = useState(false)
	const dragDepth = useRef(0)

	const handlers = {
		onDragEnter(event: DragEvent<HTMLElement>) {
			if (!event.dataTransfer.types.includes('Files')) return
			event.preventDefault()
			dragDepth.current++
			if (canDrop) setDropping(true)
		},
		onDragOver(event: DragEvent<HTMLElement>) {
			if (!event.dataTransfer.types.includes('Files')) return
			event.preventDefault()
			event.stopPropagation()
			event.dataTransfer.dropEffect = canDrop ? 'copy' : 'none'
		},
		onDragLeave(event: DragEvent<HTMLElement>) {
			if (
				event.dataTransfer.types.includes('Files') &&
				--dragDepth.current <= 0
			) {
				dragDepth.current = 0
				setDropping(false)
			}
		},
		onDrop(event: DragEvent<HTMLElement>) {
			if (!event.dataTransfer.types.includes('Files')) return
			event.preventDefault()
			event.stopPropagation()
			dragDepth.current = 0
			setDropping(false)
			if (canDrop)
				composer.current?.attach(Array.from(event.dataTransfer.files))
		},
	}
	return {
		handlers,
		overlay:
			dropping && canDrop ? (
				<div
					role="status"
					css={{
						position: 'absolute',
						zIndex: 1,
						inset: spacing.sm,
						pointerEvents: 'none',
						display: 'grid',
						placeItems: 'center',
						border: `2px dashed ${colors.primary}`,
						color: colors.primaryText,
						background: `color-mix(in srgb, ${colors.surface} 92%, transparent)`,
						borderRadius: radius.lg,
					}}
				>
					<Inline>{chatIcon('paperclip')}Drop files to attach</Inline>
				</div>
			) : null,
	}
}

function fitDraft(node: HTMLTextAreaElement) {
	// Hold the row at its current height while measuring. Otherwise a brief
	// collapse clamps the log's scrollTop, as if the reader had scrolled up.
	const row = node.parentElement
	if (!row) return
	const height = row.style.height
	row.style.height = `${row.getBoundingClientRect().height}px`
	node.style.height = 'auto'
	node.style.height = `${node.scrollHeight}px`
	row.style.height = height
}

export function Composer({
	focusOnOpen = false,
	snapshot,
	session,
	ref,
	onSent,
	threadId,
}: {
	snapshot: ChatSnapshot
	session: ChatSession
	focusOnOpen?: boolean
	ref: Ref<ComposerHandle>
	onSent: () => void
	threadId?: number
}) {
	const hydrated = useHydrated()
	const prefix = threadId ? 'chat-thread' : 'chat'
	const saved = session.drafts.read(snapshot, threadId)
	const [text, setText] = useState(saved?.text ?? '')
	const [caret, setCaret] = useState<number | null>(null)
	const [choice, setChoice] = useState(0)
	const [reply, setReply] = useState<ChatMessage | null>(saved?.reply ?? null)
	const [question, setQuestion] = useState<Question | null>(
		saved?.question ?? null,
	)
	const [editingQuestion, setEditingQuestion] = useState(false)
	const [files, setFiles] = useState<Array<LocalFile>>(saved?.files ?? [])
	const [recording, setRecording] = useState(false)
	const [progress, setProgress] = useState<number | null>(null)
	const input = useRef<HTMLTextAreaElement>(null)
	const record = useRef<((video: boolean) => void) | null>(null)
	const {
		trigger: toolsTrigger,
		fromMenu,
		finalFocus,
	} = useMenuDialog(editingQuestion)
	const picker = useRef<HTMLInputElement>(null)
	const sending = useRef<AbortController | null>(null)
	const retry = useRef(
		saved?.retry ?? { clientId: null, offsets: new Map<string, number>() },
	)
	const task = useChatTask()
	const { room } = snapshot
	useExternalInstanceSync(() => {
		const current = session.read()
		if (current.connection !== 'ended')
			session.drafts.save(current.snapshot, threadId, {
				text,
				reply,
				question,
				files,
				retry: retry.current,
			})
	}, [session, threadId, text, reply, question, files])
	const canCompose = threadId ? room.actions.includes('thread') : room.canWrite
	const {
		canUpload,
		canAsk,
		canRequest,
		canMention,
		canMentionTeam,
		mentionLabel,
		questionLabel,
	} = composerTools(room)
	const locked = snapshot.paused || !canCompose
	const busy = locked || task.pending
	useLayoutMeasure(() => {
		if (
			!hydrated ||
			!focusOnOpen ||
			locked ||
			matchMedia('(pointer: coarse)').matches
		)
			return
		const frame = requestAnimationFrame(() => {
			const node = input.current
			if (
				!node ||
				!node.clientWidth ||
				(threadId
					? document.activeElement !== node.closest('[role="dialog"]')
					: document.activeElement?.closest(
							'dialog,[role="dialog"],[role="alertdialog"],input,textarea,[contenteditable="true"]',
						))
			)
				return
			node.focus({ preventScroll: true })
			node.setSelectionRange(node.value.length, node.value.length)
		})
		return () => cancelAnimationFrame(frame)
	}, [hydrated, focusOnOpen, locked, threadId])
	const blockedMention = restrictedMention(room, text)
	const blockedQuestion = question && !(question.approval ? canRequest : canAsk)
	// Keep the draft intact if access changes, especially an approval request.
	const restriction =
		files.length && !canUpload
			? 'File uploads are restricted. Remove the attachments to send.'
			: blockedQuestion
				? 'You no longer have permission to send this question. Remove it to continue.'
				: blockedMention
					? `You can’t notify ${blockedMention} here. Remove the @ to send as plain text.`
					: null
	const allowed = !locked && !restriction
	if (recording && (locked || !canUpload)) setRecording(false)
	if (editingQuestion && (locked || blockedQuestion || !(canAsk || canRequest)))
		setEditingQuestion(false)
	const canSend =
		allowed &&
		!task.pending &&
		!recording &&
		(!!text.trim() || (files.length > 0 && !question))
	const mentions =
		import.meta.env.SSR || busy
			? null
			: mentionSuggestions(snapshot, text, caret)
	const selected = mentions ? choice % mentions.options.length : 0
	const signal = !import.meta.env.SSR && canCompose && canType(snapshot)
	const typing = useMemo(
		() => (signal ? typingSignal(session, threadId) : undefined),
		[session, threadId, signal],
	)

	useResourceLifetime(
		() => () => {
			const { snapshot, connection } = session.read()
			if (connection !== 'ended' && canType(snapshot)) typing?.(false)
		},
		[typing, session],
	)
	useResourceLifetime(
		() => () => {
			if (allowed) sending.current?.abort()
		},
		[allowed],
	)
	useLayoutMeasure(() => {
		if (input.current) fitDraft(input.current)
	}, [text, canCompose])
	// Wrapping also changes when a panel opens or the phone rotates.
	useLayoutMeasure(() => {
		const node = input.current
		if (!node) return
		let width = node.clientWidth
		const observer = new ResizeObserver(() => {
			if (width === node.clientWidth) return
			width = node.clientWidth
			fitDraft(node)
		})
		observer.observe(node)
		return () => observer.disconnect()
	}, [canCompose])

	function change(value: string, position: number | null = null) {
		typing?.(!busy && !!value.trim())
		retry.current.clientId = null
		setText(value)
		setCaret(position)
		setChoice(0)
	}
	function insert(value: string, start: number, end: number) {
		const next = text.slice(0, start) + value + text.slice(end)
		if (next.length > 16_000) {
			setCaret(null)
			task.setError('Trim this message before adding a mention.')
			return
		}
		const position = start + value.length
		change(next, position)
		requestAnimationFrame(() => {
			input.current?.focus()
			input.current?.setSelectionRange(position, position)
		})
	}
	function attach(incoming: Array<File>) {
		if (!canUpload || busy || recording || !incoming.length) return
		if (files.length + incoming.length > 8) {
			task.setError('Attach up to eight files per message.')
			return
		}
		if (
			incoming.some((file) => file.size > 1024 ** 3 || file.name.length > 255)
		) {
			task.setError(
				'Choose files up to 1 GiB each with names under 256 characters.',
			)
			return
		}
		task.setError(null)
		retry.current.clientId = null
		setFiles([
			...files,
			...incoming.map((file) => ({ id: crypto.randomUUID(), file })),
		])
	}

	useImperativeHandle(ref, () => ({
		attach,
		reply(message) {
			if (busy) return
			retry.current.clientId = null
			setReply(message)
			input.current?.focus()
		},
	}))

	function send() {
		if (import.meta.env.SSR || !canSend || sending.current) return
		typing?.(false)
		if (files.length || question) return void task.run(sendWithDetails)
		task.setError(null)
		void session.sendText(
			{ id: crypto.randomUUID(), text: text.trim(), replyTo: reply?.sequence },
			threadId,
		)
		change('')
		setReply(null)
		onSent()
		input.current?.focus()
	}

	async function sendWithDetails() {
		const controller = new AbortController()
		sending.current = controller
		const id = (retry.current.clientId ??= crypto.randomUUID())
		const attachments: Array<string> = []
		const total = files.reduce((sum, { file }) => sum + file.size, 0)
		let loaded = 0
		try {
			for (const file of files) {
				const offset = retry.current.offsets.get(file.id)
				if (offset !== file.file.size) {
					setProgress(total ? (loaded + (offset ?? 0)) / total : 0)
					await uploadChatFile(
						room.orgSlug,
						room.id,
						file,
						(bytes) => {
							retry.current.offsets.set(file.id, bytes)
							setProgress(total ? (loaded + bytes) / total : 1)
						},
						controller.signal,
						offset,
					)
				}
				attachments.push(file.id)
				loaded += file.file.size
			}
			setProgress(null)
			controller.signal.throwIfAborted()
			await session.submit({
				type: 'send',
				room_id: room.id,
				client_id: id,
				thread_id: threadId,
				text: text.trim(),
				reply_to: reply?.sequence,
				question: question ?? undefined,
				attachments: attachments.length ? attachments : undefined,
			})
			if (controller.signal.aborted) return
			change('')
			setQuestion(null)
			setReply(null)
			setFiles([])
			retry.current.offsets.clear()
			onSent()
			requestAnimationFrame(() => input.current?.focus())
		} catch (error) {
			if (!controller.signal.aborted) throw error
		} finally {
			setProgress(null)
			sending.current = null
		}
	}

	if (!canCompose)
		return (
			<Stack
				gap="sm"
				css={{ ...muted, textAlign: 'center', padding: spacing.md }}
			>
				<ActivityLine snapshot={snapshot} threadId={threadId} />
				{threadId
					? 'You can read this thread. Replying requires thread access.'
					: room.actions.includes('thread')
						? 'Open a thread to reply to a message.'
						: 'You can read messages here. Posting requires write access.'}
			</Stack>
		)
	return (
		<form
			onSubmit={(event) => {
				event.preventDefault()
				send()
			}}
			css={{
				...stackCss('sm'),
				flex: 'none',
				maxHeight: 'min(55dvh, 32rem)',
				overflowY: 'auto',
				padding: `${spacing.sm} ${spacing.lg} max(${spacing.md}, env(safe-area-inset-bottom))`,
				[narrowChat]: {
					paddingInline: spacing.sm,
					paddingBottom: `max(${spacing.sm}, env(safe-area-inset-bottom))`,
				},
			}}
		>
			<ActivityLine snapshot={snapshot} threadId={threadId} />
			{task.error ? (
				<ChatError message={task.error} dismiss={() => task.setError(null)} />
			) : null}
			{restriction ? (
				<span role="status" css={muted}>
					{restriction}
				</span>
			) : null}
			{reply ? (
				<Inline wrap={false} css={{ ...muted, paddingInline: spacing.sm }}>
					{chatIcon('reply', 15)}
					<span css={{ ...clipped, flex: 1 }}>
						Replying to{' '}
						<strong>
							<bdi>{reply.actor.name}</bdi>
						</strong>{' '}
						· {reply.text || reply.attachments[0]?.name}
					</span>
					<Button
						type="button"
						variant="ghost"
						size="xs"
						iconOnly
						aria-label="Cancel reply"
						disabled={busy}
						onClick={() => {
							retry.current.clientId = null
							setReply(null)
						}}
					>
						{renderIcon('close')}
					</Button>
				</Inline>
			) : null}
			{question ? (
				<Inline wrap={false}>
					<span css={{ ...clipped, ...muted, flex: 1 }}>
						{question.approval ? 'Approval' : 'Question'} for{' '}
						{handle(question.to)} · {question.choices.join(' / ')}
					</span>
					{!blockedQuestion ? (
						<Button
							type="button"
							variant="secondary"
							size="xs"
							disabled={busy}
							onClick={() => setEditingQuestion(true)}
						>
							Edit
						</Button>
					) : null}
					<Button
						type="button"
						variant="ghost"
						size="xs"
						iconOnly
						disabled={busy}
						aria-label="Remove question"
						onClick={() => {
							retry.current.clientId = null
							setQuestion(null)
						}}
					>
						{renderIcon('close')}
					</Button>
				</Inline>
			) : null}
			{!import.meta.env.SSR && files.length ? (
				<Inline align="start" css={{ maxHeight: '20dvh', overflowY: 'auto' }}>
					{files.map(({ id, file }) => (
						<DraftFile
							key={id}
							file={file}
							disabled={busy || recording}
							remove={() => {
								retry.current.clientId = null
								retry.current.offsets.delete(id)
								setFiles(files.filter((item) => item.id !== id))
							}}
						/>
					))}
				</Inline>
			) : null}
			{progress !== null ? (
				<Inline>
					<progress
						aria-label="Uploading attachments"
						value={progress}
						max={1}
						css={{ flex: 1 }}
					/>
					<span>{Math.round(progress * 100)}%</span>
					<Button
						type="button"
						variant="ghost"
						size="xs"
						onClick={() => sending.current?.abort()}
					>
						Cancel upload
					</Button>
				</Inline>
			) : null}
			{mentions ? (
				<Inline
					gap="xs"
					id={`${prefix}-mentions`}
					role="listbox"
					aria-label="Mention suggestions"
					css={{
						padding: spacing.sm,
						background: colors.background,
						borderRadius: radius.md,
					}}
				>
					{mentions.options.map((option, index) => (
						<Button
							key={option}
							type="button"
							size="xs"
							id={`${prefix}-mention-${index}`}
							role="option"
							tabIndex={-1}
							aria-selected={index === selected}
							variant={index === selected ? 'primary' : 'ghost'}
							onMouseDown={(event) => event.preventDefault()}
							onClick={() => insert(option + ' ', mentions.start, mentions.end)}
						>
							{option}
						</Button>
					))}
				</Inline>
			) : null}
			{canUpload ? (
				<input
					type="file"
					key="files"
					hidden
					multiple
					ref={picker}
					aria-label="Attach files"
					onChange={(event) => {
						attach(Array.from(event.currentTarget.files ?? []))
						event.currentTarget.value = ''
					}}
				/>
			) : null}

			{!import.meta.env.SSR && canUpload && !locked ? (
				<ClipRecorder
					key="recorder"
					ref={record}
					active={recording}
					onActive={setRecording}
					onClip={(file) => attach([file])}
					onError={task.setError}
				/>
			) : null}
			<InputGroup
				key="editor"
				onMouseDown={(event) => {
					if (event.target === event.currentTarget) {
						event.preventDefault()
						input.current?.focus()
					}
				}}
				background="canvas"
				css={{
					alignItems: 'flex-end',
					'& > button': {
						flex: '0 0 2.5rem',
						width: '2.5rem',
						height: '2.5rem',
						padding: 0,
						display: 'inline-flex',
						alignItems: 'center',
						justifyContent: 'center',
					},
					padding: spacing.xs,
					borderRadius: radius.lg,
				}}
			>
				{!recording &&
				(canUpload || mentionLabel || (questionLabel && !blockedQuestion)) ? (
					<Menu>
						<MenuTrigger
							ref={toolsTrigger}
							render={
								<Button
									type="button"
									iconOnly
									variant="ghost"
									aria-label="Message tools"
									title="Message tools"
									disabled={busy}
								/>
							}
						>
							{renderIcon('plus', { size: '21px' })}
						</MenuTrigger>
						{!import.meta.env.SSR && hydrated ? (
							<MenuContent side="top" aria-label="Message tools">
								{canUpload ? (
									<MenuItem
										disabled={files.length >= 8}
										onClick={() => picker.current?.click()}
									>
										{chatIcon('paperclip')}Attach files
									</MenuItem>
								) : null}
								{mentionLabel ? (
									<MenuItem
										onClick={() => {
											const start = input.current?.selectionStart ?? text.length
											insert(
												(start && !/\s/.test(text[start - 1]!) ? ' ' : '') +
													(canMention ? '@' : '@team/'),
												start,
												input.current?.selectionEnd ?? start,
											)
										}}
									>
										<span
											aria-hidden="true"
											css={{ width: 18, textAlign: 'center' }}
										>
											@
										</span>
										{mentionLabel}
									</MenuItem>
								) : null}
								{questionLabel && !blockedQuestion ? (
									<MenuItem onClick={fromMenu(() => setEditingQuestion(true))}>
										{chatIcon('question')}
										{questionLabel}
									</MenuItem>
								) : null}
								{canUpload ? (
									<>
										<MenuSeparator />
										<MenuItem
											disabled={files.length >= 8}
											onClick={() => record.current?.(false)}
										>
											{chatIcon('mic')}Record audio clip
										</MenuItem>
										<MenuItem
											disabled={files.length >= 8}
											onClick={() => record.current?.(true)}
										>
											{chatIcon('camera')}Record video clip
										</MenuItem>
									</>
								) : null}
							</MenuContent>
						) : null}
					</Menu>
				) : null}
				{/* Keep focus when React inserts
			    suggestions, reply context, or upload status ahead of them. */}
				<Textarea
					key="message"
					ref={input}
					id={`${prefix}-composer`}
					aria-label={threadId ? 'Reply in thread' : 'Message'}
					autoComplete="off"
					aria-autocomplete={canMention || canMentionTeam ? 'list' : undefined}
					aria-controls={mentions ? `${prefix}-mentions` : undefined}
					aria-activedescendant={
						mentions ? `${prefix}-mention-${selected}` : undefined
					}
					rows={1}
					maxLength={16_000}
					placeholder={
						locked
							? 'Conversation paused'
							: question
								? 'What would you like to ask?'
								: threadId
									? 'Reply in thread'
									: `Message ${room.kind === 'room' ? '#' : ''}${room.name}`
					}
					value={text}
					readOnly={busy}
					onBlur={() => typing?.(false)}
					aria-describedby={`${prefix}-compose-help`}
					onChange={(event) =>
						change(
							event.currentTarget.value,
							event.currentTarget.selectionStart,
						)
					}
					onSelect={(event) =>
						setCaret(
							event.currentTarget.selectionStart ===
								event.currentTarget.selectionEnd
								? event.currentTarget.selectionStart
								: null,
						)
					}
					onPaste={(event) => {
						if (canUpload && event.clipboardData.files.length) {
							event.preventDefault()
							attach(Array.from(event.clipboardData.files))
						}
					}}
					onKeyDown={(event) => {
						if (event.nativeEvent.isComposing || busy) return
						if (mentions) {
							const count = mentions.options.length
							if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
								event.preventDefault()
								setChoice(
									(selected + (event.key === 'ArrowDown' ? 1 : count - 1)) %
										count,
								)
								return
							}
							if (
								(event.key === 'Enter' || event.key === 'Tab') &&
								!event.ctrlKey &&
								!event.metaKey &&
								!event.shiftKey
							) {
								event.preventDefault()
								insert(
									mentions.options[selected] + ' ',
									mentions.start,
									mentions.end,
								)
								return
							}
							if (event.key === 'Escape') {
								event.preventDefault()
								event.stopPropagation()
								setCaret(null)
								return
							}
						}
						if (event.key === 'Escape' && reply) {
							event.preventDefault()
							event.stopPropagation()
							retry.current.clientId = null
							setReply(null)
						}
						if (
							event.key === 'Enter' &&
							!event.shiftKey &&
							!event.altKey &&
							(event.metaKey ||
								event.ctrlKey ||
								!matchMedia('(pointer: coarse)').matches)
						) {
							event.preventDefault()
							send()
						}
					}}
					css={{
						minHeight: '2.5rem',
						'--control-font-size': '1rem',
						'--control-line-height': '1.5',
						maxHeight: 'min(22dvh, 12rem)',
						resize: 'none',
						'--control-padding-y': '0.5rem',
						'--control-padding-x': spacing.sm,
					}}
				/>

				{!recording ? (
					<Button
						type="submit"
						iconOnly
						variant={canSend ? 'primary' : 'ghost'}
						aria-label={threadId ? 'Send reply' : 'Send message'}
						title={threadId ? 'Send reply' : 'Send message'}
						pending={task.pending}
						disabled={!canSend}
					>
						{chatIcon('send', 21)}
					</Button>
				) : null}
			</InputGroup>
			<span id={`${prefix}-compose-help`} css={visuallyHiddenCss}>
				{mentions
					? '↑↓ to choose · Tab to insert'
					: 'Shift + Enter for a new line'}
			</span>
			{!import.meta.env.SSR && editingQuestion ? (
				<QuestionDialog
					finalFocus={finalFocus}
					initial={question}
					snapshot={snapshot}
					onClose={() => setEditingQuestion(false)}
					onSave={(value) => {
						retry.current.clientId = null
						setQuestion(value)
						setEditingQuestion(false)
						input.current?.focus()
					}}
				/>
			) : null}
		</form>
	)
}
