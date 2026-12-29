/** @jsxImportSource @emotion/react */
import { MessageEditor, useMessageEdit } from './edit-message.tsx'
import { memo, useMemo, useRef, useState, type ReactNode } from 'react'
import { chatLinks } from '#universal/chat-links.ts'
import { visuallyHiddenCss } from '#universal/styles/style-primitives.ts'
import { ChatLinkCard, PreviewCard } from './link-card.tsx'
import { writeClipboardText } from '#client/clipboard.ts'
import { useResourceLifetime } from '../../lib/primitives.ts'
import { useHydrated } from '../../components/use-hydrated.ts'
import { Badge } from '../../components/badge.tsx'
import { MentionName, MentionDetails } from './mention-name.tsx'
import { Dialog, DialogActions } from '../../components/dialog.tsx'
import { Popover } from '@base-ui/react/popover'
import {
	overlayPopupCss,
	overlayPositionerCss,
} from '../../components/overlay-styles.ts'
import { Button } from '../../components/button.tsx'
import { renderIcon } from '../../components/icon.tsx'
import { Inline, Stack } from '../../components/layout.tsx'
import type {
	ChatActor,
	ChatSnapshot,
	ChatMessage,
	ChatRoomSummary,
} from '#universal/kody-chat.ts'
import {
	colors,
	radius,
	shadows,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import type { PendingText } from './drafts.ts'
import { Attachment } from './attachments.tsx'
import { messageText, restrictedMention } from './mentions.tsx'
import {
	emojiChoices,
	MessageSheet,
	touchOnly,
	useLongPress,
} from './message-sheet.tsx'
import { withReaction, type ChatSession } from './session.ts'
import {
	ReplyPreview,
	useRoomActor,
	Avatar,
	ChatError,
	actorDetails,
	chatIcon,
	clipped,
	handle,
	muted,
	narrowChat,
	useChatTask,
} from './shared.tsx'

const finePointer = '@media (hover: hover) and (pointer: fine)'

function messageHref(room: ChatRoomSummary, message: ChatMessage) {
	const link = new URL(room.href, location.origin)
	link.searchParams.set(
		'focus',
		(message.threadId ? 'thread-' + message.threadId + '-' : '') +
			'message-' +
			message.sequence,
	)
	return link.href
}

function MessageLink({
	room,
	message,
}: {
	room: ChatRoomSummary
	message: ChatMessage
}) {
	const [copied, setCopied] = useState<boolean | null>(null)
	useResourceLifetime(() => {
		if (copied === null) return () => {}
		const timer = setTimeout(() => setCopied(null), 2000)
		return () => clearTimeout(timer)
	}, [copied])
	const label =
		copied === null
			? 'Copy message link'
			: copied
				? 'Link copied'
				: 'Copy failed'
	return (
		<Button
			size="xs"
			iconOnly
			variant="ghost"
			title={label}
			aria-label={label}
			onClick={() => {
				void writeClipboardText(messageHref(room, message)).then(
					() => setCopied(true),
					() => setCopied(false),
				)
			}}
		>
			{renderIcon(copied === null ? 'link' : copied ? 'check' : 'close', {
				size: '15px',
			})}
		</Button>
	)
}

function rowStyle(grouped = false) {
	return {
		display: 'grid',
		gridTemplateColumns: 'auto minmax(0, 1fr)',
		position: 'relative' as const,
		gap: spacing.md,
		padding: `${grouped ? '0' : spacing.sm} ${spacing.lg} ${spacing.xs}`,
		minWidth: 0,
		[narrowChat]: { gap: spacing.sm, paddingInline: spacing.sm },
	}
}

function EditedTime({ editedAt }: { editedAt: string }) {
	const hydrated = useHydrated()
	return (
		<time
			dateTime={editedAt}
			title={hydrated ? new Date(editedAt).toLocaleString() : undefined}
			css={{ ...muted, fontSize: typography.fontSize.xs }}
		>
			{' '}
			(edited)
		</time>
	)
}

function MessageBody({
	editedAt,
	text,
	links,
}: {
	text: string
	editedAt?: string
	links: ReturnType<typeof chatLinks>
}) {
	return (
		<div
			dir="auto"
			css={{
				margin: 0,
				minWidth: 0,
				whiteSpace: 'pre-wrap',
				overflowWrap: 'anywhere',
				lineHeight: 1.55,
				fontSize: typography.fontSize.base,
				fontFamily: typography.fontFamilyBody,
				maxWidth: '84ch',
			}}
		>
			{messageText(text, links)}
			{editedAt ? <EditedTime editedAt={editedAt} /> : null}
		</div>
	)
}

// Pending and confirmed rows share the same line breaks, touch toolbar
// clearance and timestamp. A slow acknowledgement must not reflow the log.
function MessageHeading({
	actor,
	mine,
	grouped,
	time,
	at,
	body,
	children,
}: {
	actor: ChatActor
	mine: boolean
	grouped?: boolean
	time: string
	at: string
	body: ReactNode
	children?: ReactNode
}) {
	const agent = actor.kind === 'agent'
	return (
		<Inline
			align="start"
			justify="between"
			wrap={false}
			gap="xs"
			css={{
				position: 'relative',
				paddingInlineEnd: `calc(${spacing.xl} + ${spacing.xs})`,
				minHeight: grouped ? 32 : undefined,
				[finePointer]: { paddingInlineEnd: 0, minHeight: 0 },
			}}
		>
			{grouped ? (
				body
			) : (
				<Inline gap="sm" css={{ width: '100%', overflowWrap: 'anywhere' }}>
					{/* A live alias can change while someone is reading. Give the
					    name the space left by the badge and timestamp. */}
					<Inline as="span" wrap={false} gap="xs" css={{ flex: '1 1 6rem' }}>
						<strong css={{ minWidth: 0, fontSize: typography.fontSize.base }}>
							<MentionName actor={actor} compact />
						</strong>
						{mine ? <span css={{ ...muted, flex: 'none' }}>(you)</span> : null}
					</Inline>
					<Badge
						data-message-meta=""
						tone={agent ? 'accent' : 'neutral'}
						title={actorDetails(actor)}
					>
						{agent ? 'Agent' : 'Human'}
					</Badge>
					<time
						data-message-meta=""
						title={at}
						dateTime={at}
						css={{ ...muted, fontSize: typography.fontSize.xs }}
					>
						{time}
					</time>
				</Inline>
			)}
			{children}
		</Inline>
	)
}

function QuotedReply({
	sequence,
	original,
	onOpen,
}: {
	sequence: number
	original?: ChatMessage
	onOpen: (sequence: number) => void
}) {
	return (
		<Button
			variant="ghost"
			size="xs"
			css={{
				justifySelf: 'start',
				minWidth: 0,
				maxWidth: '100%',
				width: original ? '100%' : undefined,
			}}
			onClick={() => onOpen(sequence)}
		>
			{chatIcon('reply', 14)}
			{original ? (
				<ReplyPreview message={original} />
			) : (
				<span css={{ ...clipped, color: colors.textMuted }}>
					View earlier message
				</span>
			)}
		</Button>
	)
}

// A thread can run for days. A reply on the day the thread began shows only
// its time, since the first message already shows the date.
export function threadTime(at: string | number, rootAt?: string) {
	const date = new Date(at)
	const sameDay =
		!!rootAt && new Date(rootAt).toDateString() === date.toDateString()
	return date.toLocaleString(undefined, {
		...(sameDay ? {} : { month: 'short', day: 'numeric' }),
		hour: 'numeric',
		minute: '2-digit',
	})
}

// Local rows have no server sequence, so cannot receive links or reactions.
export function OutgoingMessage({
	item,
	session,
	snapshot,
	onOpen,
	onEditRejected,
	grouped = false,
	rootAt,
}: {
	/** When the thread's first message was sent. */
	rootAt?: string
	item: PendingText
	onOpen: (sequence: number) => void
	onEditRejected: (item: PendingText) => void
	session: ChatSession
	snapshot: ChatSnapshot
	grouped?: boolean
}) {
	const { room, self, paused } = snapshot
	const canPost =
		!paused && (item.threadId ? room.actions.includes('thread') : room.canWrite)
	const links = useMemo(() => chatLinks(item.text), [item.text])
	const body = <MessageBody text={item.text} links={links} />
	const time = item.threadId
		? threadTime(item.at, rootAt)
		: new Date(item.at).toLocaleTimeString(undefined, {
				hour: 'numeric',
				minute: '2-digit',
			})
	return (
		<div
			role={item.error ? 'alert' : 'status'}
			css={{
				...rowStyle(grouped),
				color: item.error ? colors.text : colors.textMuted,
			}}
		>
			<span css={{ position: 'relative', width: 36, alignSelf: 'start' }}>
				{!grouped ? <Avatar actor={self} /> : null}
				{!item.error ? (
					<span
						title="Sending…"
						css={{
							position: 'absolute',
							display: 'grid',
							placeItems: 'center',
							background: colors.surface,
							borderRadius: radius.full,
							width: 20,
							height: 20,
							top: grouped ? 2 : 18,
							insetInlineEnd: grouped ? 8 : -3,
							'@media (prefers-reduced-motion: no-preference)': {
								transition: 'opacity 120ms 400ms',
								'@starting-style': { opacity: 0 },
							},
						}}
					>
						{renderIcon('clock', { size: '14px' })}
						<span css={visuallyHiddenCss}>Sending…</span>
					</span>
				) : null}
			</span>
			<Stack gap="xs">
				<MessageHeading
					actor={self}
					mine
					grouped={grouped}
					at={new Date(item.at).toISOString()}
					time={time}
					body={body}
				/>
				{item.replyTo ? (
					<QuotedReply
						sequence={item.replyTo}
						original={item.reply}
						onOpen={onOpen}
					/>
				) : null}
				{!grouped ? body : null}
				{links.previews.map(({ target, href }, slot) => (
					<PreviewCard key={slot} target={target} href={href} outgoing />
				))}
				{item.error ? (
					<Inline gap="xs" css={{ ...muted, overflowWrap: 'anywhere' }}>
						<strong css={{ color: colors.danger }}>
							{item.edit ? 'Not sent' : 'Send unconfirmed'}
						</strong>
						<span>
							{/^(failed to fetch|load failed|networkerror)/i.test(item.error)
								? 'Check your connection.'
								: item.error}
						</span>
						<Button
							size="xs"
							variant="secondary"
							disabled={
								!canPost || (!item.edit && !!restrictedMention(room, item.text))
							}
							onClick={
								item.edit
									? () => onEditRejected(item)
									: () => void session.sendText(item, item.threadId)
							}
						>
							{item.edit ? 'Edit message' : 'Retry'}
						</Button>
						<Button
							size="xs"
							variant="ghost"
							onClick={() => session.discardText(item.id)}
						>
							Discard
						</Button>
					</Inline>
				) : null}
			</Stack>
		</div>
	)
}

export const Message = memo(function Message({
	message,
	original,
	session,
	self,
	time,
	grouped,
	room,
	paused,
	onReply,
	onOpen,
	onThread,
	inThread,
	lastReply,
}: {
	message: ChatMessage
	original?: ChatMessage
	session: ChatSession
	self: ChatActor
	time: string
	grouped?: boolean
	room: ChatRoomSummary
	paused: boolean
	onReply?: (message: ChatMessage) => void
	onThread?: (root: number) => void
	inThread?: boolean
	lastReply?: ChatMessage
	onOpen?: (sequence: number) => void
}) {
	const task = useChatTask()
	const article = useRef<HTMLElement>(null)
	const [showTools, setShowTools] = useState(false)
	const toolsTrigger = useRef<HTMLButtonElement>(null)
	const reactionTrigger = useRef<HTMLButtonElement>(null)
	const reactionPicker = useRef<HTMLDivElement>(null)
	const [choosing, setChoosing] = useState(false)
	const [deleting, setDeleting] = useState<ChatMessage | null>(null)
	const [sheet, setSheet] = useState(false)
	const longPress = useLongPress(() => setSheet(true))
	useResourceLifetime(() => {
		if (!showTools) return () => {}
		function dismiss(event: Event) {
			// The reaction picker floats outside the article and closes itself.
			if (
				event.target instanceof Node &&
				!article.current?.contains(event.target) &&
				!reactionPicker.current?.contains(event.target)
			)
				setShowTools(false)
		}
		document.addEventListener('pointerdown', dismiss, true)
		document.addEventListener('focusin', dismiss, true)
		return () => {
			document.removeEventListener('pointerdown', dismiss, true)
			document.removeEventListener('focusin', dismiss, true)
		}
	}, [showTools])
	const [pendingReaction, setPendingReaction] = useState<{
		emoji: string
		active: boolean
	} | null>(null)
	const reactions = pendingReaction
		? withReaction(message, { ...pendingReaction, actor: self })
		: message.reactions
	const { question, answer, sequence } = message
	const actor = useRoomActor(message.actor)
	const links = useMemo(() => chatLinks(message.text), [message.text])
	const mine = actor.id === self.id
	const agent = actor.kind === 'agent'
	const edits = useMessageEdit()
	const canEdit =
		edits &&
		mine &&
		!agent &&
		!message.deleted &&
		!question &&
		!paused &&
		(message.threadId ? room.actions.includes('thread') : room.canWrite)
	const editing = edits && edits.target === sequence
	useResourceLifetime(() => {
		if (editing && message.deleted) edits.close(false)
		return () => {}
	}, [editing, message.deleted, edits])
	if (editing) grouped = false
	const edit =
		canEdit && !edits.target
			? () => {
					setChoosing(false)
					setShowTools(false)
					edits.start(sequence)
				}
			: undefined
	const canReact = !message.deleted && !paused && room.actions.includes('react')
	if (choosing && !canReact) setChoosing(false)
	const canThread = !paused && room.actions.includes('thread')
	const canReply =
		!message.deleted &&
		onReply &&
		(inThread ? canThread : !paused && room.canWrite)
	const canStartThread =
		!message.deleted &&
		canThread &&
		onThread &&
		!message.threadId &&
		!message.threadCount
	const sameHandle =
		question &&
		handle(question.to).toLowerCase() === handle(self.username).toLowerCase()
	const addressed =
		question && self.kind === 'human' && (message.addressedToMe ?? sameHandle)
	const canAnswer =
		addressed &&
		!paused &&
		room.actions.includes(question.approval ? 'approve' : 'answer')

	function react(emoji: string) {
		if (!canReact || task.pending) return
		const active = !message.reactions
			.find((item) => item.emoji === emoji)
			?.by.includes(self.id)
		setChoosing(false)
		setPendingReaction({ emoji, active })
		void task.run(async () => {
			try {
				await session.submit({
					type: 'react',
					room_id: session.roomId,
					sequence,
					emoji,
					active,
				})
			} finally {
				setPendingReaction(null)
			}
		})
	}
	const body = message.deleted ? (
		<span css={muted}>Message deleted</span>
	) : !import.meta.env.SSR && editing ? (
		<MessageEditor
			enabled={!!canEdit}
			message={message}
			session={session}
			close={edits.close}
		/>
	) : message.text ? (
		<MessageBody
			text={message.text}
			links={links}
			editedAt={message.editedAt}
		/>
	) : null
	return (
		<article
			id={
				onOpen
					? `${inThread ? 'thread' : 'chat'}-message-${sequence}`
					: undefined
			}
			tabIndex={-1}
			data-link-target
			data-choosing={choosing ? '' : undefined}
			{...(editing ? {} : longPress)}
			ref={article}
			aria-label={`${actor.name}, ${actor.kind}${mine ? ', you' : ''}, ${time}`}
			css={{
				...rowStyle(grouped),
				'&:focus-within, &:target, &[data-choosing]': {
					background: colors.primarySoftest,
				},
				'@media (hover: hover)': {
					'&:hover': { background: colors.primarySoftest },
				},
				[touchOnly]: {
					// A long press opens the message sheet, which can copy the text.
					WebkitTouchCallout: 'none',
					WebkitUserSelect: 'none',
					userSelect: 'none',
				},
				'&:focus-visible': { outlineOffset: -2 },
				[finePointer]: {
					// The open reaction picker holds focus outside the article.
					'&:not(:hover, :focus-within, [data-choosing]) [data-message-tools]':
						{
							opacity: 0,
							pointerEvents: 'none',
						},
					// The actions float over the end of the heading. They carry
					// the time, so hide the copy and badge they would half cover.
					...(editing
						? {}
						: {
								'&:is(:hover, :focus-within, [data-choosing]) [data-message-meta]':
									{
										visibility: 'hidden',
									},
							}),
				},
			}}
		>
			{grouped ? (
				<span aria-hidden="true" css={{ width: 36 }} />
			) : (
				<Avatar actor={actor} />
			)}
			<Stack gap="xs">
				<MessageHeading
					actor={actor}
					mine={mine}
					grouped={grouped}
					at={message.at}
					time={time}
					body={body}
				>
					<Button
						ref={toolsTrigger}
						hidden={editing}
						iconOnly
						variant="ghost"
						size="sm"
						aria-label="Message actions"
						aria-expanded={showTools}
						css={{
							position: 'absolute',
							insetInlineEnd: 0,
							top: 0,
							minWidth: 36,
							minHeight: 36,
							'&[hidden]': { display: 'none' },
							[finePointer]: { display: 'none' },
						}}
						onClick={() => {
							setChoosing(false)
							setShowTools(!showTools)
						}}
					>
						{renderIcon('dots-horizontal', { size: '18px' })}
					</Button>
				</MessageHeading>
				<Inline
					data-message-tools=""
					role="group"
					aria-label="Message actions"
					css={{
						display: showTools && !editing ? 'flex' : 'none',
						justifySelf: 'end',
						'& button': { minWidth: 40, minHeight: 40 },
						[finePointer]: {
							'& button': { minWidth: 28, minHeight: 28 },
							display: editing ? 'none' : 'flex',
							position: 'absolute',
							top: 0,
							insetInlineEnd: spacing.md,
							transform: 'translateY(-50%)',
							zIndex: 1,
							background: colors.surface,
							border: '1px solid ' + colors.borderSubtle,
							borderRadius: radius.md,
							boxShadow: shadows.sm,
						},
					}}
					onKeyDown={(event) => {
						if (showTools && event.key === 'Escape') {
							event.preventDefault()
							event.stopPropagation()
							setShowTools(false)
							toolsTrigger.current?.focus()
						}
					}}
					gap="xs"
				>
					{/* A touch row keeps the time in its heading. */}
					<time
						dateTime={message.at}
						title={message.at}
						css={{
							...muted,
							display: grouped ? undefined : 'none',
							fontSize: typography.fontSize.xs,
							paddingInline: spacing.xs,
							[finePointer]: { display: 'inline' },
						}}
					>
						{time}
					</time>
					{edit ? (
						<Button
							variant="ghost"
							size="xs"
							iconOnly
							aria-label="Delete message"
							title="Delete message"
							css={{
								color: colors.textMuted,
								'&:hover': { color: colors.danger },
							}}
							onClick={() => {
								setShowTools(false)
								setDeleting(message)
							}}
						>
							{chatIcon('trash', 16)}
						</Button>
					) : null}
					{edit ? (
						<Button
							variant="ghost"
							size="xs"
							iconOnly
							aria-label="Edit message"
							title="Edit message"
							onClick={edit}
						>
							{renderIcon('edit', { size: '16px' })}
						</Button>
					) : null}
					{canReply ? (
						<Button
							variant="ghost"
							size="xs"
							iconOnly
							aria-label={`Reply to ${actor.name}`}
							title="Reply"
							onClick={() => {
								setShowTools(false)
								onReply(message)
							}}
						>
							{chatIcon('reply', 16)}
						</Button>
					) : null}
					{canStartThread ? (
						<Button
							variant="ghost"
							size="xs"
							iconOnly
							aria-label={`Start a thread on ${actor.name}’s message`}
							title="Start a thread"
							onClick={() => {
								onThread(sequence)
							}}
						>
							{chatIcon('thread', 16)}
						</Button>
					) : null}
					{canReact ? (
						<Popover.Root
							open={choosing}
							onOpenChange={(open, details) => {
								// Escape closes only the picker, not the thread around it.
								if (!open && details.reason === 'escape-key')
									details.event.preventDefault()
								setChoosing(open)
							}}
						>
							<Popover.Trigger
								render={
									<Button
										ref={reactionTrigger}
										variant="ghost"
										size="xs"
										iconOnly
										aria-label="Add reaction"
										title="Add reaction"
									/>
								}
							>
								{chatIcon('smile', 17)}
							</Popover.Trigger>
							<Popover.Portal>
								<Popover.Positioner
									side="top"
									align="end"
									sideOffset={6}
									css={overlayPositionerCss}
								>
									<Popover.Popup
										ref={reactionPicker}
										aria-label="Choose reaction"
										// The popup is a React child of the message, so a held
										// choice would otherwise start the message's long press.
										onPointerDown={(event) => event.stopPropagation()}
										css={{
											...overlayPopupCss,
											display: 'flex',
											gap: spacing.xs,
										}}
									>
										{emojiChoices.map(([emoji, label]) => (
											<Button
												key={emoji}
												size="sm"
												iconOnly
												variant="ghost"
												title={label}
												aria-label={label}
												aria-pressed={reactions.some(
													(item) =>
														item.emoji === emoji && item.by.includes(self.id),
												)}
												disabled={task.pending}
												css={{ [touchOnly]: { minWidth: 40, minHeight: 40 } }}
												onClick={() => react(emoji)}
											>
												{emoji}
											</Button>
										))}
									</Popover.Popup>
								</Popover.Positioner>
							</Popover.Portal>
						</Popover.Root>
					) : null}
					<MessageLink room={room} message={message} />
				</Inline>
				{agent && !grouped ? (
					<span
						css={{
							...muted,
							fontSize: typography.fontSize.xs,
							overflowWrap: 'anywhere',
						}}
					>
						<MentionDetails actor={actor} />
					</span>
				) : null}
				{message.replyTo ? (
					onOpen ? (
						<QuotedReply
							sequence={message.replyTo}
							original={original}
							onOpen={onOpen}
						/>
					) : (
						<span css={muted}>
							{chatIcon('reply', 14)} Reply to an earlier message
						</span>
					)
				) : null}
				{!grouped ? body : null}
				{!editing &&
					links.previews.map(({ target, href }, slot) => (
						<ChatLinkCard
							key={slot}
							room={room}
							viewer={self.id}
							revision={message.revision ?? 0}
							sequence={sequence}
							slot={slot}
							target={target}
							href={href}
						/>
					))}
				{message.attachments.length ? (
					<div
						css={{
							display: 'grid',
							gridTemplateColumns:
								message.attachments.length > 1 &&
								message.attachments.every((file) =>
									file.mediaType.startsWith('image/'),
								)
									? 'repeat(2, minmax(0, 1fr))'
									: 'minmax(0, 1fr)',
							gap: spacing.sm,
							alignItems: 'start',
						}}
					>
						{message.attachments.map((attachment) => (
							<Attachment key={attachment.id} file={attachment} room={room} />
						))}
					</div>
				) : null}
				{question ? (
					<Stack
						gap="sm"
						css={{
							marginBlock: spacing.xs,
							background: colors.background,
							borderRadius: radius.md,
							padding: spacing.md,
							overflowWrap: 'anywhere',
						}}
					>
						<Inline>
							{chatIcon('question')}
							<strong>
								{question.approval ? 'Human approval' : 'Question'} for{' '}
								{addressed && !sameHandle ? 'you' : handle(question.to)}
							</strong>
						</Inline>
						{answer ? (
							<Inline role="status">
								{renderIcon('check')}
								<span>
									<strong>
										<MentionName actor={answer.actor} />
									</strong>{' '}
									chose{' '}
									<strong>
										<bdi>{answer.choice}</bdi>
									</strong>
									.
								</span>
							</Inline>
						) : (
							<Inline>
								{question.choices.map((choice, index) => (
									<Button
										key={index}
										variant="secondary"
										disabled={!canAnswer || task.pending}
										css={{
											maxWidth: '100%',
											whiteSpace: 'normal',
											overflowWrap: 'anywhere',
										}}
										onClick={() =>
											void task.run(() =>
												session.submit({
													type: 'answer',
													room_id: session.roomId,
													sequence,
													choice,
												}),
											)
										}
									>
										<bdi>{choice}</bdi>
									</Button>
								))}
							</Inline>
						)}
						{!answer && addressed && !paused && !canAnswer ? (
							<span css={muted}>
								Ask a room manager for permission to{' '}
								{question.approval ? 'review approvals' : 'answer questions'}.
							</span>
						) : question.approval ? (
							<span css={muted}>
								Only a person can answer here. An answer grants no permissions.
							</span>
						) : null}
					</Stack>
				) : null}
				{reactions.length ? (
					<Inline gap="xs" role="group" aria-label="Reactions">
						{reactions.map(({ emoji, by }) => {
							const pressed = by.includes(self.id)
							return (
								<Button
									key={emoji}
									size="xs"
									variant="secondary"
									aria-pressed={pressed}
									disabled={!canReact || task.pending}
									onClick={() => react(emoji)}
									css={{
										maxWidth: '100%',
										background: pressed
											? colors.primarySoft
											: colors.background,
										borderColor: pressed ? colors.primary : colors.borderSubtle,
									}}
								>
									<bdi css={clipped}>{emoji}</bdi> {by.length}
								</Button>
							)
						})}
					</Inline>
				) : null}
				{onThread && (message.threadCount || message.threadId) ? (
					<Inline wrap={false}>
						<Button
							variant="ghost"
							size="xs"
							css={{
								color: colors.primaryText,
								minWidth: 0,
								maxWidth: '100%',
								textAlign: 'start',
								...(lastReply && {
									width: '100%',
									justifyContent: 'start',
									gap: spacing.sm,
								}),
							}}
							onClick={() => onThread(message.threadId ?? sequence)}
						>
							{chatIcon('thread', 16)}
							{/* Reserve the plural count before a second reply arrives. */}
							<span
								css={{
									flex: 'none',
									minWidth: lastReply ? '8ch' : undefined,
									fontVariantNumeric: 'tabular-nums',
								}}
							>
								{message.threadId
									? 'View thread'
									: message.threadCount === 1
										? '1 reply'
										: `${message.threadCount} replies`}
							</span>
							{lastReply ? <ReplyPreview message={lastReply} /> : null}
						</Button>
					</Inline>
				) : null}
				{task.error ? (
					<ChatError message={task.error} dismiss={() => task.setError(null)} />
				) : null}
				{deleting && !message.deleted ? (
					<Dialog
						role="alertdialog"
						open
						title="Delete message?"
						description="This removes the message and its attachments for everyone. Replies stay in the conversation."
						onClose={() => {
							if (!task.pending) setDeleting(null)
						}}
					>
						{task.error ? <ChatError message={task.error} /> : null}
						<DialogActions>
							<Button
								variant="ghost"
								size="sm"
								disabled={task.pending}
								onClick={() => setDeleting(null)}
							>
								Cancel
							</Button>
							<Button
								variant="danger"
								size="sm"
								pending={task.pending}
								onClick={() =>
									void task.run(async () => {
										await session.submit({
											type: 'edit',
											room_id: session.roomId,
											sequence: deleting.sequence,
											thread_id: deleting.threadId,
											revision: deleting.revision ?? 0,
											text: null,
										})
										setDeleting(null)
									})
								}
							>
								Delete message
							</Button>
						</DialogActions>
					</Dialog>
				) : null}
				{!import.meta.env.SSR && sheet ? (
					<MessageSheet
						onDelete={edit ? () => setDeleting(message) : undefined}
						author={actor.name}
						text={message.text}
						mine={reactions.flatMap(({ emoji, by }) =>
							by.includes(self.id) ? [emoji] : [],
						)}
						href={() => messageHref(room, message)}
						onEdit={edit}
						onReact={canReact ? react : undefined}
						onReply={canReply ? () => onReply(message) : undefined}
						onThread={canStartThread ? () => onThread(sequence) : undefined}
						onClose={() => setSheet(false)}
					/>
				) : null}
			</Stack>
		</article>
	)
})
