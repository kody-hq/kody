/** @jsxImportSource @emotion/react */
import {
	useEffectEvent,
	useImperativeHandle,
	useMemo,
	useRef,
	useState,
	type Ref,
} from 'react'
import {
	chatMentions,
	maxBotMentions,
} from '@kody-internal/shared/chat-mentions.ts'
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
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import {
	ClipRecorder,
	DraftFile,
	uploadChatFile,
	type LocalFile,
} from './attachments.tsx'
import {
	bindBotMentions,
	continueNameSearch,
	joinedBots,
	mentionEdit,
	mentionRange,
	type MentionOption,
	mentionSuggestions,
	messageText,
	refreshSuggestions,
	restrictedMention,
} from './mentions.tsx'
import { MentionPicker } from './mention-picker.tsx'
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
	tightToolbar,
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
	const [search, setSearch] = useState<{
		caret: number
		recent: ReadonlyMap<string, number>
		firstWord: ReturnType<typeof mentionSuggestions>
		matches: ReturnType<typeof mentionSuggestions>
	} | null>(null)
	const [selected, setSelected] = useState(0)
	const [composing, setComposing] = useState(false)
	const dismissed = useRef<number | null>(null)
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
	const searching =
		!import.meta.env.SSR &&
		!busy &&
		!composing &&
		(canMention || canMentionTeam) &&
		search !== null &&
		// A space can finish an exact handle. Never intercept Enter there.
		!search.matches?.query.endsWith(' ')
	const { participants, teamSlugs } = snapshot
	const mentions = useMemo(
		() =>
			searching
				? refreshSuggestions(search.matches, { room, participants, teamSlugs })
				: null,
		[searching, search, room, participants, teamSlugs],
	)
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
		// Native sizing follows line wrapping on resize without forcing layout
		// on every edit. Older browsers still need a measured multiline draft.
		if (!CSS.supports('field-sizing: content')) {
			node.style.height = 'auto'
			if (node.scrollHeight > node.clientHeight)
				node.style.height = `${node.scrollHeight + 2}px`
		}
		if (position !== null) {
			node.focus({ preventScroll: true })
			node.setSelectionRange(position, position)
		}
	}, [text, pinned, canCompose])

	function dismiss(
		position: number | null = input.current?.selectionStart ?? null,
	) {
		dismissed.current = position
		setSearch(null)
	}
	function suggest(
		value: string,
		position: number | null,
		recent = search?.recent,
	) {
		dismissed.current = null
		if (position === null || (!canMention && !canMentionTeam)) {
			dismiss(position)
			return
		}
		if (!mentionRange(value, position)) {
			const matches =
				search && continueNameSearch(search.firstWord, value, position)
			if (search && matches) {
				setSearch({ ...search, caret: position, matches })
				setSelected(0)
			} else dismiss(position)
			return
		}
		if (!recent) {
			const order = new Map<string, number>()
			if (reply) order.set(reply.actor.id, 0)
			for (const event of snapshot.events.slice(-50).reverse())
				if (event.type === 'message' && !order.has(event.actor.id))
					order.set(event.actor.id, order.size)
			recent = order
		}
		const matches = mentionSuggestions(snapshot, value, position, recent)
		setSearch({ caret: position, recent, firstWord: matches, matches })
		setSelected(0)
	}
	// A collapsed caret move (including a phone's selection handle) can
	// fire selectionchange without a React select event.
	function followCaret(node: HTMLTextAreaElement) {
		if (node.selectionStart !== node.selectionEnd) dismiss(null)
		else if (
			node.selectionStart !== dismissed.current &&
			node.selectionStart !== search?.caret
		)
			suggest(node.value, node.selectionStart)
	}
	const trackCaret = useEffectEvent(() => {
		const node = input.current
		if (node && node === document.activeElement) followCaret(node)
	})
	useResourceLifetime(() => {
		const node = canCompose ? input.current : null
		node?.addEventListener('selectionchange', trackCaret)
		return () => node?.removeEventListener('selectionchange', trackCaret)
	}, [canCompose])
	function change(
		value: string,
		position: number | null = null,
		selection?: { tag: string; botId: string | null },
	) {
		typing?.(!busy && !!value.trim())
		clientId.current = null
		setText(value)
		setPinned(bindBotMentions(bots, value, bindings.current, selection))
		if (selection) dismiss(position)
		else suggest(value, position)
	}
	function insert(
		{
			start,
			end,
			replacement,
			value: next,
			position,
		}: ReturnType<typeof mentionEdit>,
		selection?: { tag: string; botId: string | null },
	) {
		if (next.length > 16_000) {
			dismiss()
			task.setError('Trim this message before adding a mention.')
			return
		}
		// Focus within the gesture for mobile keyboards. Set the caret in
		// the same commit so a later frame can't rewind the next keystroke.
		const field = input.current
		field?.focus({ preventScroll: true })
		// A controlled value change alone can discard the textarea's undo
		// history. Use the native text edit where supported. The controlled
		// update below still applies the edit if the browser declines it.
		if (
			field &&
			field === document.activeElement &&
			field.value === text &&
			next !== text
		) {
			field.setSelectionRange(start, end)
			document.execCommand?.('insertText', false, replacement)
		}
		insertedCaret.current = position
		change(next, position, selection)
	}
	function pick(
		tag: string,
		from?: number,
		to?: number,
		botId: string | null = null,
	) {
		if (busy || !input.current) return
		const edit = mentionEdit(
			text,
			tag,
			from ?? input.current.selectionStart,
			to ?? input.current.selectionEnd,
			from === undefined ? 'name' : 'suggestion',
		)
		insert(edit, { tag, botId })
	}
	function accept(option: MentionOption) {
		if (!mentions || option.unavailable) return
		pick(
			option.tag,
			mentions.start,
			mentions.end,
			option.actor?.kind === 'agent' ? option.actor.id : null,
		)
	}
	function togglePicker() {
		const node = input.current
		if (!node) return
		const { selectionStart: start, selectionEnd: end } = node
		if (start === end && (mentions || mentionRange(text, start))) {
			node.focus({ preventScroll: true })
			if (mentions) dismiss(start)
			else suggest(text, start)
			return
		}
		insert(
			mentionEdit(text, canMention ? '@' : '@team/', start, end, 'trigger'),
		)
	}
	function reviewMention() {
		const node = input.current
		if (!node || !changedBot || busy || !canMention) return
		// Position the caret just after @. Keep the old text until the
		// sender explicitly picks a replacement, including after a rename.
		for (const { team, handle: name, mention, end } of chatMentions(text)) {
			if (team || name !== changedBot.handle) continue
			const position = end - mention.length + 1
			node.focus({ preventScroll: true })
			node.setSelectionRange(position, position)
			suggest(text, position, new Map([[changedBot.participant_id, 0]]))
			break
		}
	}
	function draftNotice() {
		if (restriction)
			return {
				type: 'warning' as const,
				text: restriction,
				review: changedBot && canMention && !busy ? reviewMention : undefined,
			}
		if (searching && !mentions) {
			const team =
				!canMention ||
				mentionRange(text, search.caret)?.query.startsWith('@team/')
			return {
				type: 'hint' as const,
				text: team
					? 'No matching teams.'
					: 'No room matches. You can still type a full @username.',
			}
		}
		if (!botMentions) return
		const textLabel = botMentions
			.map(({ handle: tag }) => {
				const actor = bots.get(tag)!
				return (
					handle(tag) +
					' · ' +
					handle(actor.username) +
					(actor.profile ? ' / ' + actor.profile : '')
				)
			})
			.join(', ')
		return { type: 'agent' as const, text: textLabel }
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
		mention: (tag, botId) => pick(tag, mentions?.start, mentions?.end, botId),
		reply(message) {
			if (busy) return
			clientId.current = null
			setReply(message)
			input.current?.focus()
		},
	}))

	function resetSentDraft() {
		bindings.current.clear()
		change('')
		setReply(null)
	}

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
		resetSentDraft()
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
			resetSentDraft()
			setQuestion(null)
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
				display: 'flex',
				flexDirection: 'column',
				gap: spacing.sm,
				flex: 'none',
				maxHeight: 'min(55dvh, 32rem)',
				padding: `${spacing.sm} ${spacing.lg} max(${spacing.md}, env(safe-area-inset-bottom))`,
				[narrowChat]: {
					paddingInline: spacing.sm,
					paddingBottom: `max(${spacing.sm}, env(safe-area-inset-bottom))`,
				},
			}}
		>
			<div
				css={{
					...stackCss('sm'),
					overflowY: 'auto',
					minHeight: 0,
					'&:empty': { display: 'none' },
				}}
			>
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
			</div>
			<ActivityLine
				snapshot={snapshot}
				threadId={threadId}
				notice={draftNotice()}
			/>
			<div
				css={{
					position: 'relative',
					display: 'grid',
					gridTemplateColumns: 'minmax(0,1fr)',
					flex: 'none',
				}}
			>
				{mentions ? (
					<MentionPicker
						prefix={prefix}
						suggestions={mentions}
						selected={selected}
						choose={setSelected}
						pick={accept}
					/>
				) : null}
				<Textarea
					key="message"
					ref={input}
					id={`${prefix}-composer`}
					aria-label={threadId ? 'Reply in thread' : 'Message'}
					autoComplete="off"
					aria-autocomplete={canMention || canMentionTeam ? 'list' : undefined}
					aria-controls={mentions ? `${prefix}-mentions` : undefined}
					aria-activedescendant={
						mentions
							? `${prefix}-mention-${mentions.options[selected]!.tag}`
							: undefined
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
					onBlur={() => {
						typing?.(false)
						dismiss()
					}}
					onCompositionStart={() => setComposing(true)}
					onCompositionEnd={({ currentTarget: field }) => {
						// Some keyboards commit the value before firing the final input
						// event. Preserve it before React renders the controlled field.
						setComposing(false)
						if (field.value !== text) change(field.value, field.selectionStart)
						else suggest(field.value, field.selectionStart)
					}}
					aria-describedby={`${prefix}-compose-help`}
					onChange={(event) =>
						change(
							event.currentTarget.value,
							event.currentTarget.selectionStart,
						)
					}
					onKeyUp={({ currentTarget, key }) => {
						// Keyup can precede the browser’s batched selectionchange.
						if (/^(ArrowLeft|ArrowRight|Home|End)$/.test(key))
							followCaret(currentTarget)
					}}
					onPaste={(event) => {
						if (canUpload && event.clipboardData.files.length) {
							event.preventDefault()
							attach(Array.from(event.clipboardData.files))
						}
					}}
					onKeyDown={(event) => {
						if (
							event.nativeEvent.isComposing ||
							composing ||
							event.keyCode === 229 ||
							busy
						)
							return
						if (searching && event.key === 'Escape') {
							event.preventDefault()
							event.stopPropagation()
							dismiss()
							return
						}
						if (mentions) {
							const count = mentions.options.length
							if (
								!event.altKey &&
								!event.shiftKey &&
								!event.ctrlKey &&
								!event.metaKey &&
								(event.key === 'ArrowDown' || event.key === 'ArrowUp')
							) {
								event.preventDefault()
								const step = event.key === 'ArrowDown' ? 1 : count - 1
								let index = selected
								do {
									index = (index + step) % count
								} while (
									index !== selected &&
									mentions.options[index]!.unavailable
								)
								setSelected(index)
								return
							}
							if (
								(event.key === 'Enter' ||
									(event.key === 'Tab' &&
										!mentions.options[selected]!.unavailable)) &&
								!event.ctrlKey &&
								!event.metaKey &&
								!event.altKey &&
								!event.shiftKey
							) {
								event.preventDefault()
								accept(mentions.options[selected]!)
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
						fieldSizing: 'content',
						'&::placeholder': {
							whiteSpace: 'nowrap',
							overflow: 'hidden',
							textOverflow: 'ellipsis',
						},
						minHeight: '2.8rem',
						maxHeight: 'min(22dvh, 12rem)',
						resize: 'none',
						'--control-padding-y': spacing.sm,
						'--control-padding-x': spacing.md,
					}}
				/>
			</div>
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
			<Inline
				key="actions"
				justify="between"
				gap="xs"
				wrap={recording}
				css={tightToolbar}
			>
				<Inline gap="xs" wrap={recording} css={tightToolbar}>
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
									aria-haspopup="listbox"
									aria-expanded={!!mentions}
									onMouseDown={(event) => event.preventDefault()}
									onClick={togglePicker}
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
						marginInlineEnd: spacing.sm,
						...clipped,
						flex: 1,
						textAlign: 'end',
						'@container composer (max-width: max(560px, 35rem))': {
							display: 'none',
						},
						'@media (pointer: coarse)': { display: 'none' },
					}}
				>
					Shift + Enter for a new line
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
