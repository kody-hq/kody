/** @jsxImportSource @emotion/react */
import { useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react'
import { maxBotMentions } from '@kody-internal/shared/chat-mentions.ts'
import { Button } from '../../components/button.tsx'
import { Checkbox } from '../../components/choice-controls.tsx'
import { Dialog, DialogActions } from '../../components/dialog.tsx'
import { Field } from '../../components/field.tsx'
import { renderIcon } from '../../components/icon.tsx'
import { Input, Textarea } from '../../components/input.tsx'
import { Inline, Stack, stackCss } from '../../components/layout.tsx'
import { useLayoutMeasure, useResourceLifetime } from '../../lib/primitives.ts'
import type {
	ChatBotMention,
	ChatMessage,
	ChatSnapshot,
} from '#universal/kody-chat.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import {
	ClipRecorder,
	DraftFile,
	uploadChatFile,
	type LocalFile,
} from './attachments.tsx'
import {
	bindBotMentions,
	joinedBots,
	mentionEdit,
	mentionSuggestions,
	messageText,
	restrictedMention,
} from './mentions.tsx'
import { ActivityLine, typingSignal } from './activity.tsx'
import type { ChatSession } from './session.ts'
import {
	ActorName,
	ChatError,
	chatIcon,
	clipped,
	handle,
	muted,
	narrowChat,
	useChatTask,
} from './shared.tsx'

type Question = NonNullable<ChatMessage['question']>

function canType({ room, self, paused }: ChatSnapshot) {
	return (
		!paused &&
		self.kind === 'human' &&
		room.actions.includes('presence') &&
		room.actions.includes('activity')
	)
}

function QuestionDialog({
	initial,
	snapshot,
	onSave,
	onClose,
}: {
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
	mention: (tag: string, botId: string | null) => void
	reply: (message: ChatMessage) => void
	attach: (files: Array<File>) => void
}

export function Composer({
	snapshot,
	session,
	ref,
	onSent,
	threadId,
}: {
	snapshot: ChatSnapshot
	session: ChatSession
	ref: Ref<ComposerHandle>
	onSent: () => void
	threadId?: number
}) {
	const prefix = threadId ? 'chat-thread' : 'chat'
	const [text, setText] = useState('')
	const bots = useMemo(
		() => joinedBots(snapshot.participants),
		[snapshot.participants],
	)
	const bindings = useRef(new Map<string, string | null>())
	const [pinned, setPinned] = useState<Array<ChatBotMention>>([])
	const botMentions = pinned.length ? pinned : undefined
	const changedBot = pinned.find(
		({ handle, participant_id }) => bots.get(handle)?.id !== participant_id,
	)
	const [caret, setCaret] = useState<number | null>(null)
	const [choice, setChoice] = useState(0)
	const [reply, setReply] = useState<ChatMessage | null>(null)
	const [question, setQuestion] = useState<Question | null>(null)
	const [editingQuestion, setEditingQuestion] = useState(false)
	const [files, setFiles] = useState<Array<LocalFile>>([])
	const [recording, setRecording] = useState(false)
	const [progress, setProgress] = useState<number | null>(null)
	const input = useRef<HTMLTextAreaElement>(null)
	const insertedCaret = useRef<number | null>(null)
	const picker = useRef<HTMLInputElement>(null)
	const sending = useRef<AbortController | null>(null)
	const clientId = useRef<string | null>(null)
	const offsets = useRef(new Map<string, number>())
	const task = useChatTask()
	const { room } = snapshot
	const canCompose = threadId ? room.actions.includes('thread') : room.canWrite
	const canUpload = room.actions.includes('upload')
	const canAsk = room.actions.includes('ask')
	const canRequest = room.actions.includes('request_approval')
	const questionLabel = canAsk ? 'Ask a question' : 'Request human approval'
	const canMention = room.actions.includes('mention')
	const canMentionTeam = room.actions.includes('mention_team')
	const mentionLabel = canMention
		? canMentionTeam
			? 'Mention a person, bot or team'
			: 'Mention a person or bot'
		: 'Mention a team'
	const locked = snapshot.paused || !canCompose
	const busy = locked || task.pending
	const pending = session.pendingText(threadId)
	const blockedMention = restrictedMention(room, text)
	const blockedQuestion = question && !(question.approval ? canRequest : canAsk)
	// Keep the draft intact if access changes, especially an approval request.
	const restriction =
		pinned.length > maxBotMentions
			? 'Mention up to eight bots in a message.'
			: changedBot
				? `@${changedBot.handle} no longer matches the selected bot. Remove the mention or choose the bot again.`
				: files.length && !canUpload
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
		!pending &&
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
		const node = input.current
		const position = insertedCaret.current
		insertedCaret.current = null
		if (!node) return
		node.style.height = 'auto'
		node.style.height = `${node.scrollHeight + 2}px`
		if (position !== null) {
			node.focus({ preventScroll: true })
			node.setSelectionRange(position, position)
		}
	}, [text, pinned, canCompose])

	function change(
		value: string,
		position: number | null = null,
		selection?: { tag: string; botId: string | null },
	) {
		typing?.(!busy && !!value.trim())
		clientId.current = null
		setText(value)
		setPinned(bindBotMentions(bots, value, bindings.current, selection))
		setCaret(position)
		setChoice(0)
	}
	function insert(
		next: string,
		position: number,
		selection?: { tag: string; botId: string | null },
	) {
		if (next.length > 16_000) {
			setCaret(null)
			task.setError('Trim this message before adding a mention.')
			return
		}
		// Focus within the gesture for mobile keyboards. Set the caret in
		// the same commit so a later frame can't rewind the next keystroke.
		insertedCaret.current = position
		input.current?.focus({ preventScroll: true })
		change(next, position, selection)
	}
	function pick(
		tag: string,
		from?: number,
		to?: number,
		botId = bots.get(tag.slice(1))?.id ?? null,
	) {
		if (busy || !input.current) return
		const { value, position } = mentionEdit(
			text,
			tag,
			from ?? input.current.selectionStart,
			to ?? input.current.selectionEnd,
			from !== undefined,
		)
		insert(value, position, { tag, botId })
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
		clientId.current = null
		setFiles([
			...files,
			...incoming.map((file) => ({ id: crypto.randomUUID(), file })),
		])
	}

	useImperativeHandle(ref, () => ({
		attach,
		mention: (tag, botId) => pick(tag, undefined, undefined, botId),
		reply(message) {
			if (busy) return
			clientId.current = null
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
			{
				id: crypto.randomUUID(),
				text: text.trim(),
				replyTo: reply?.sequence,
				botMentions,
			},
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
		const id = (clientId.current ??= crypto.randomUUID())
		const attachments: Array<string> = []
		const total = files.reduce((sum, { file }) => sum + file.size, 0)
		let loaded = 0
		try {
			for (const file of files) {
				const offset = offsets.current.get(file.id)
				if (offset !== file.file.size) {
					setProgress(total ? (loaded + (offset ?? 0)) / total : 0)
					await uploadChatFile(
						room.orgSlug,
						room.id,
						file,
						(bytes) => {
							offsets.current.set(file.id, bytes)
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
				bot_mentions: botMentions,
				reply_to: reply?.sequence,
				question: question ?? undefined,
				attachments: attachments.length ? attachments : undefined,
			})
			if (controller.signal.aborted) return
			change('')
			setQuestion(null)
			setReply(null)
			setFiles([])
			offsets.current.clear()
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
			{!import.meta.env.SSR && pending ? (
				<Stack gap="xs" role={pending.error ? 'alert' : 'status'}>
					<Inline gap="sm" css={muted}>
						<strong>
							<bdi>{snapshot.self.name}</bdi>
						</strong>
						{pending.replyTo ? chatIcon('reply', 15) : null}
						{pending.error ? (
							<>
								<span css={{ color: colors.warningText }}>
									Send unconfirmed
								</span>
								<Button
									type="button"
									size="xs"
									variant="secondary"
									disabled={locked || !!restrictedMention(room, pending.text)}
									onClick={() => void session.sendText(pending, threadId)}
								>
									Retry
								</Button>
								<Button
									type="button"
									size="xs"
									variant="ghost"
									onClick={() => session.discardText(threadId)}
								>
									Discard
								</Button>
							</>
						) : (
							'Sending…'
						)}
					</Inline>
					<div
						dir="auto"
						css={{
							whiteSpace: 'pre-wrap',
							overflowWrap: 'anywhere',
							maxHeight: '12dvh',
							overflowY: 'auto',
						}}
					>
						{messageText(pending.text)}
					</div>
					{pending.error ? (
						<span css={{ ...muted, overflowWrap: 'anywhere' }}>
							{pending.error}
						</span>
					) : null}
				</Stack>
			) : null}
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
							<ActorName actor={reply.actor} />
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
							clientId.current = null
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
							clientId.current = null
							setQuestion(null)
						}}
					>
						{renderIcon('close')}
					</Button>
				</Inline>
			) : null}
			{files.length ? (
				<Inline align="start" css={{ maxHeight: '20dvh', overflowY: 'auto' }}>
					{files.map(({ id, file }) => (
						<DraftFile
							key={id}
							file={file}
							disabled={busy || recording}
							remove={() => {
								clientId.current = null
								offsets.current.delete(id)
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
			{botMentions && !restriction ? (
				<Inline
					gap="sm"
					css={{ ...muted, fontSize: typography.fontSize.xs }}
					role="status"
				>
					{renderIcon('robot', { size: '14px' })}
					{botMentions.map(({ handle: tag }) => {
						const actor = bots.get(tag)!
						return (
							<span key={tag} css={clipped}>
								<bdi>{handle(tag)}</bdi> · <bdi>{handle(actor.username)}</bdi>
								{actor.profile ? ' / ' + actor.profile : ''}
							</span>
						)
					})}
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
					{mentions.options.map((option, index) => {
						const actor = bots.get(option.slice(1))
						return (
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
								title={
									actor
										? actor.name +
											' · ' +
											handle(actor.username) +
											(actor.profile ? ' · ' + actor.profile : '')
										: undefined
								}
								css={{ maxWidth: '100%', minWidth: 0 }}
								onClick={() => pick(option, mentions.start, mentions.end)}
							>
								{actor ? (
									<>
										{renderIcon('robot', { size: '14px' })}
										<span css={clipped}>
											<bdi>{actor.name}</bdi> · {option} ·{' '}
											{handle(actor.username)}
										</span>
									</>
								) : (
									option
								)}
							</Button>
						)
					})}
				</Inline>
			) : null}
			{/* Keep focus and the live recorder mounted when Redact inserts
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
					change(event.currentTarget.value, event.currentTarget.selectionStart)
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
							pick(mentions.options[selected]!, mentions.start, mentions.end)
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
						clientId.current = null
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
					minHeight: '2.8rem',
					maxHeight: 'min(22dvh, 12rem)',
					resize: 'none',
					'--control-padding-y': spacing.sm,
					'--control-padding-x': spacing.md,
				}}
			/>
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
			<Inline key="actions" justify="between" gap="xs" wrap={recording}>
				<Inline gap="xs" wrap={recording}>
					{!recording ? (
						<>
							{canUpload ? (
								<Button
									type="button"
									iconOnly
									variant="ghost"
									aria-label="Attach files"
									title="Attach files"
									disabled={busy || files.length >= 8}
									onClick={() => picker.current?.click()}
								>
									{chatIcon('paperclip')}
								</Button>
							) : null}
							{canMention || canMentionTeam ? (
								<Button
									type="button"
									iconOnly
									variant="ghost"
									aria-label={mentionLabel}
									title={
										canMention && canMentionTeam
											? 'Mention @username, @bot or @team/slug'
											: mentionLabel
									}
									disabled={busy}
									onClick={() => {
										const start = input.current?.selectionStart ?? text.length
										const prefix =
											text.slice(0, start) +
											(start && !/\s/.test(text[start - 1]!) ? ' ' : '') +
											(canMention ? '@' : '@team/')
										insert(
											prefix + text.slice(input.current?.selectionEnd ?? start),
											prefix.length,
										)
									}}
								>
									<span css={{ fontSize: '1.05rem' }}>@</span>
								</Button>
							) : null}
							{(canAsk || canRequest) && !blockedQuestion ? (
								<Button
									type="button"
									iconOnly
									variant="ghost"
									aria-label={questionLabel}
									title={questionLabel}
									disabled={busy}
									onClick={() => setEditingQuestion(true)}
								>
									{chatIcon('question')}
								</Button>
							) : null}
						</>
					) : null}
					{canUpload && !locked ? (
						<ClipRecorder
							key="recorder"
							disabled={busy || files.length >= 8}
							active={recording}
							onActive={setRecording}
							onClip={(file) => attach([file])}
							onError={task.setError}
						/>
					) : null}
				</Inline>
				<span
					id={`${prefix}-compose-help`}
					css={{
						...muted,
						fontSize: typography.fontSize.xs,
						marginInlineStart: 'auto',
						'@container composer (max-width: 560px)': { display: 'none' },
						'@media (pointer: coarse)': { display: 'none' },
					}}
				>
					{mentions
						? '↑↓ to choose · Tab to insert'
						: 'Shift + Enter for a new line'}
				</span>
				{!recording ? (
					<Button
						type="submit"
						aria-label={threadId ? 'Send reply' : 'Send message'}
						title="Send message"
						pending={task.pending}
						disabled={!canSend}
						css={{ [narrowChat]: { paddingInline: spacing.sm } }}
					>
						{chatIcon('send', 16)}
						<span css={{ [narrowChat]: { display: 'none' } }}>
							{task.pending ? 'Sending…' : 'Send'}
						</span>
					</Button>
				) : null}
			</Inline>
			{!import.meta.env.SSR && editingQuestion ? (
				<QuestionDialog
					initial={question}
					snapshot={snapshot}
					onClose={() => setEditingQuestion(false)}
					onSave={(value) => {
						clientId.current = null
						setQuestion(value)
						setEditingQuestion(false)
						input.current?.focus()
					}}
				/>
			) : null}
		</form>
	)
}
