/** @jsxImportSource @emotion/react */
import { useChatLeaveGuard } from './chat-link.tsx'
import { chatPaste } from './clipboard.ts'
import { useMessageEdit } from './edit-message.tsx'
import {
	useEffectEvent,
	useImperativeHandle,
	useMemo,
	useRef,
	useState,
	type Ref,
	type RefObject,
	type DragEvent,
} from 'react'
import {
	chatMentions,
	maxBotMentions,
} from '@kody-internal/shared/chat-mentions.ts'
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
	botMentionChange,
	continueNameSearch,
	joinedBots,
	mentionEdit,
	mentionRange,
	type MentionOption,
	mentionSuggestions,
	refreshSuggestions,
	restrictedMention,
} from './mentions.tsx'
import { MentionPicker } from './mention-picker.tsx'
import { ActivityLine, typingSignal } from './activity.tsx'
import type { DraftContents, PendingText } from './drafts.ts'
import type { ChatSession } from './session.ts'
import {
	ReplyPreview,
	ChatError,
	chatIcon,
	clipped,
	handle,
	muted,
	narrowChat,
	useChatTask,
	useMenuDialog,
} from './shared.tsx'

// Center the controls on the last line as the draft grows. Keep their
// touch targets square when the user enlarges the text.
// A mouse gets the 32px controls the rest of the room uses; touch keeps
// the 44px target.
const composerButtonVar = '--chat-composer-button'
const composerButtonSize = `var(${composerButtonVar})`
const composerLine = `max(${composerButtonSize}, 2rem)`

// At large text sizes a one-row toolbar can leave only a few characters
// for the draft. Move its controls below the text without changing focus.
const stackedComposer = '@container composer (max-width: 14rem)'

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
			? 'Mention a person, bot or team'
			: 'Mention a person or bot'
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
	mention: (tag: string, botId: string | null) => void
	reply: (message: ChatMessage) => void
	attach: (files: Array<File>) => void
	editRejected: (item: PendingText) => void
}

// Each edit owns its bindings. Restoring a tab-local draft must preserve
// the original selection even when a new bot now uses the same handle.
function bindDraft(
	bots: ReturnType<typeof joinedBots>,
	text: string,
	previous?: ReadonlyMap<string, string | null>,
	selection?: { tag: string; botId: string | null },
) {
	const bindings = new Map(previous)
	const pinned = bindBotMentions(bots, text, bindings, selection)
	return { text, bindings, pinned }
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
	threadMessages,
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
	threadMessages?: Array<ChatMessage>
	ref: Ref<ComposerHandle>
	onSent: () => void
	threadId?: number
}) {
	const edits = useMessageEdit()
	const hydrated = useHydrated()
	const prefix = threadId ? 'chat-thread' : 'chat'
	const saved = session.drafts.read(snapshot, threadId)
	const bots = useMemo(
		() => joinedBots(snapshot.participants),
		[snapshot.participants],
	)
	const [{ text, bindings, pinned }, setDraft] = useState(() =>
		bindDraft(bots, saved?.text ?? '', saved?.bindings),
	)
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
	const [reply, setReply] = useState<ChatMessage | null>(saved?.reply ?? null)
	const [question, setQuestion] = useState<Question | null>(
		saved?.question ?? null,
	)
	const [editingQuestion, setEditingQuestion] = useState(false)
	const [files, setFiles] = useState<Array<LocalFile>>(saved?.files ?? [])
	const [nextDraft, setNextDraft] = useState(saved?.next)
	const [recording, setRecording] = useState(false)
	useChatLeaveGuard(recording)
	const [progress, setProgress] = useState<number | null>(null)
	const input = useRef<HTMLTextAreaElement>(null)
	const insertedCaret = useRef<number | null>(null)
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
				bindings,
				reply,
				question,
				files,
				retry: retry.current,
				next: nextDraft,
			})
	}, [session, threadId, text, bindings, reply, question, files, nextDraft])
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
		pinned.length > maxBotMentions
			? 'Mention up to eight bots in a message.'
			: changedBot
				? botMentionChange(bots, changedBot)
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
		if (input.current && !CSS.supports('field-sizing: content'))
			fitDraft(input.current)
	}, [text, canCompose])
	useLayoutMeasure(() => {
		const node = input.current
		const position = insertedCaret.current
		insertedCaret.current = null
		if (!node) return
		if (position !== null) {
			node.focus({ preventScroll: true })
			node.setSelectionRange(position, position)
		}
	}, [text, pinned, canCompose])
	useLayoutMeasure(() => {
		const node = input.current
		if (!node || CSS.supports('field-sizing: content')) return
		// Wrapping also changes when a panel opens or the phone rotates.
		let width = node.clientWidth
		const observer = new ResizeObserver(() => {
			if (width === node.clientWidth) return
			width = node.clientWidth
			fitDraft(node)
		})
		observer.observe(node)
		return () => observer.disconnect()
	}, [canCompose])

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
		retry.current.clientId = null
		setDraft(bindDraft(bots, value, bindings, selection))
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
		if (restriction) {
			// A quick return can restore a draft with a cached roster from
			// before the bot joined. Don't offer an unrelated first match.
			if (changedBot && pinned.length <= maxBotMentions) {
				const { connection } = session.read()
				if (connection === 'connecting' || connection === 'reconnecting')
					return {
						type: 'hint' as const,
						text: `Checking @${changedBot.handle}…`,
					}
			}
			return {
				type: 'warning' as const,
				text: restriction,
				review: changedBot && canMention && !busy ? reviewMention : undefined,
			}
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
		if (!canUpload || busy || recording || !incoming.length) return false
		if (files.length + incoming.length > 8) {
			task.setError('Attach up to eight files per message.')
			return false
		}
		if (
			incoming.some((file) => file.size > 1024 ** 3 || file.name.length > 255)
		) {
			task.setError(
				'Choose files up to 1 GiB each with names under 256 characters.',
			)
			return false
		}
		task.setError(null)
		retry.current.clientId = null
		setFiles([
			...files,
			...incoming.map((file) => ({ id: crypto.randomUUID(), file })),
		])
		return true
	}

	function restoreDraft(draft?: DraftContents) {
		retry.current = draft?.retry ?? { clientId: null, offsets: new Map() }
		setDraft(bindDraft(bots, draft?.text ?? '', draft?.bindings))
		setReply(draft?.reply ?? null)
		setQuestion(draft?.question ?? null)
		setFiles(draft?.files ?? [])
		if (draft) insertedCaret.current = draft.text.length
		dismiss(draft?.text.length ?? null)
	}

	function resumeDraft() {
		restoreDraft(nextDraft)
		setNextDraft(nextDraft?.next)
	}

	function editRejected(pending: PendingText) {
		if (
			!pending.edit ||
			locked ||
			!session.outgoing(threadId).includes(pending)
		)
			return
		if (busy || recording) {
			task.setError(
				'Finish the current recording or upload before editing another message.',
			)
			return
		}
		// A second draft can be underway when the room refuses the first.
		// Keep its attachments, question, reply and mention selections together.
		if (text || reply || question || files.length)
			setNextDraft({
				next: nextDraft,
				text,
				bindings,
				reply,
				question,
				files,
				retry: retry.current,
			})
		session.discardText(pending.id)
		task.setError(null)
		restoreDraft({
			...pending.edit,
			files: [],
			question: null,
			retry: { clientId: null, offsets: new Map() },
		})
		input.current?.focus({ preventScroll: true })
	}

	useImperativeHandle(ref, () => ({
		attach,
		editRejected,
		mention: (tag, botId) => pick(tag, mentions?.start, mentions?.end, botId),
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
			{
				id: crypto.randomUUID(),
				text: text.trim(),
				replyTo: reply?.sequence,
				botMentions,
			},
			threadId,
			{ text, bindings, reply },
		)
		resumeDraft()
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
				bot_mentions: botMentions,
				reply_to: reply?.sequence,
				question: question ?? undefined,
				attachments: attachments.length ? attachments : undefined,
			})
			if (controller.signal.aborted) return
			resumeDraft()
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
			{/* Above the previews, so a reply or attachment sits on the editor
			    instead of floating over the idle activity line. */}
			<ActivityLine
				snapshot={snapshot}
				threadId={threadId}
				notice={draftNotice()}
			/>
			<div
				css={{
					...stackCss('sm'),
					overflowY: 'auto',
					minHeight: 0,
					'&:empty': { display: 'none' },
				}}
			>
				{task.error ? (
					<ChatError message={task.error} dismiss={() => task.setError(null)} />
				) : null}
				{nextDraft ? (
					<Inline gap="xs" css={muted}>
						<span>Editing unsent message · Next draft saved</span>
						<Button
							type="button"
							variant="ghost"
							size="xs"
							disabled={busy || recording}
							onClick={() => {
								task.setError(null)
								resumeDraft()
								input.current?.focus({ preventScroll: true })
							}}
						>
							Discard edit
						</Button>
					</Inline>
				) : null}
				{reply ? (
					<Inline wrap={false} css={{ ...muted, paddingInline: spacing.sm }}>
						{chatIcon('reply', 15)}
						<span css={clipped}>Replying to</span>
						<ReplyPreview message={reply} />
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
			<div css={{ position: 'relative', flex: 'none', minWidth: 0 }}>
				{!import.meta.env.SSR && mentions ? (
					<MentionPicker
						prefix={prefix}
						suggestions={mentions}
						selected={selected}
						choose={setSelected}
						pick={accept}
					/>
				) : null}
				<InputGroup
					key="editor"
					onMouseDown={(event) => {
						if (event.target === event.currentTarget) {
							event.preventDefault()
							input.current?.focus({ preventScroll: true })
						}
					}}
					background="canvas"
					css={{
						[composerButtonVar]: '32px',
						'@media (pointer: coarse)': { [composerButtonVar]: '44px' },
						alignItems: 'flex-end',
						'& > button': {
							flex: 'none',
							width: composerButtonSize,
							height: composerButtonSize,
							padding: 0,
							display: 'inline-flex',
							alignItems: 'center',
							justifyContent: 'center',
							minWidth: composerButtonSize,
							minHeight: composerButtonSize,
							marginBlockEnd: `calc((${composerLine} - ${composerButtonSize}) / 2)`,
						},
						[stackedComposer]: {
							'& > button': { marginBlockEnd: 0 },
							display: 'grid',
							gridTemplateColumns: 'auto auto minmax(0, 1fr)',
						},
						padding: spacing.xs,
						borderRadius: radius.lg,
					}}
				>
					{!recording && (canUpload || (questionLabel && !blockedQuestion)) ? (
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
									{questionLabel && !blockedQuestion ? (
										<MenuItem
											onClick={fromMenu(() => setEditingQuestion(true))}
										>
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
					{!recording && mentionLabel ? (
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
							aria-controls={mentions ? `${prefix}-mentions` : undefined}
							onMouseDown={(event) => event.preventDefault()}
							onClick={togglePicker}
						>
							<span css={{ fontSize: '1.05rem' }}>@</span>
						</Button>
					) : null}
					<Textarea
						key="message"
						ref={input}
						id={`${prefix}-composer`}
						aria-label={threadId ? 'Reply in thread' : 'Message'}
						autoComplete="off"
						aria-autocomplete={
							canMention || canMentionTeam ? 'list' : undefined
						}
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
							if (field.value !== text)
								change(field.value, field.selectionStart)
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
							if (import.meta.env.SSR) return
							if (busy) return
							const field = event.currentTarget
							const { selectionStart: start, selectionEnd: end } = field
							const paste = chatPaste(
								event.clipboardData,
								field.maxLength - field.value.length + end - start,
							)
							if (!paste.files.length) return
							event.preventDefault()
							if (!canUpload || recording) {
								task.setError(
									recording
										? 'Finish recording before attaching files.'
										: 'File uploads are restricted in this conversation.',
								)
								return
							}
							if (!attach(paste.files) || !paste.text) return
							insert({
								start,
								end,
								replacement: paste.text,
								position: start + paste.text.length,
								value:
									field.value.slice(0, start) +
									paste.text +
									field.value.slice(end),
							})
						}}
						onKeyDown={(event) => {
							if (
								event.nativeEvent.isComposing ||
								composing ||
								event.keyCode === 229 ||
								busy
							)
								return
							if (
								event.key === 'ArrowUp' &&
								!event.repeat &&
								!event.shiftKey &&
								!event.metaKey &&
								!event.altKey &&
								!event.ctrlKey &&
								!text &&
								!files.length &&
								!question &&
								!reply &&
								!searching &&
								edits &&
								!edits.target
							) {
								const last = (threadMessages ?? snapshot.events).findLast(
									(item) =>
										item.type === 'message' &&
										item.threadId === threadId &&
										item.actor.kind === 'human' &&
										item.actor.id === snapshot.self.id &&
										!item.deleted &&
										!item.question,
								)
								if (last) {
									event.preventDefault()
									edits.start(last.sequence)
								}
								return
							}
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
							fieldSizing: 'content',
							[stackedComposer]: {
								gridColumn: '1 / -1',
								gridRow: 1,
								width: '100%',
							},
							'&::placeholder': {
								whiteSpace: 'nowrap',
								overflow: 'hidden',
								textOverflow: 'ellipsis',
							},
							minHeight: composerLine,
							flex: '1 1 0',
							minWidth: 0,
							'--control-font-size': typography.fontSize.base,
							'@media (pointer: coarse)': { '--control-font-size': '1rem' },
							'--control-line-height': '1.5',
							maxHeight: 'min(22dvh, 12rem)',
							resize: 'none',
							'--control-padding-y': `calc((${composerLine} - 1lh) / 2)`,
							'--control-padding-x': spacing.sm,
						}}
					/>
					{!recording ? (
						<Button
							type="submit"
							iconOnly
							variant={canSend ? 'primary' : 'ghost'}
							css={{ [stackedComposer]: { gridColumn: 3, justifySelf: 'end' } }}
							aria-label={threadId ? 'Send reply' : 'Send message'}
							title={threadId ? 'Send reply' : 'Send message'}
							pending={task.pending}
							disabled={!canSend}
						>
							{chatIcon('send', 21)}
						</Button>
					) : null}
				</InputGroup>
			</div>
			<span id={`${prefix}-compose-help`} css={visuallyHiddenCss}>
				{mentions
					? 'Use the arrow keys to choose, Enter or Tab to insert, Escape to close.'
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
