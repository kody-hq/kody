/** @jsxImportSource @emotion/react */
import { memo, useCallback, useRef, useState } from 'react'
import { writeClipboardText } from '#client/clipboard.ts'
import { useResourceLifetime } from '../../lib/primitives.ts'
import { Badge } from '../../components/badge.tsx'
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

function MessageBody({ text }: { text: string }) {
	return (
		<div
			dir="auto"
			css={{
				margin: 0,
				minWidth: 0,
				whiteSpace: 'pre-wrap',
				overflowWrap: 'anywhere',
				lineHeight: 1.55,
				fontSize: '0.965rem',
				fontFamily: typography.fontFamilyBody,
				maxWidth: '84ch',
			}}
		>
			{messageText(text)}
		</div>
	)
}

// Local rows have no server sequence, so cannot receive links or reactions.
export function OutgoingMessage({
	item,
	session,
	snapshot,
	grouped = false,
}: {
	item: PendingText
	session: ChatSession
	snapshot: ChatSnapshot
	grouped?: boolean
}) {
	const { room, self, paused } = snapshot
	const allowed =
		!paused &&
		(item.threadId ? room.actions.includes('thread') : room.canWrite) &&
		!restrictedMention(room, item.text)
	return (
		<div
			role={item.error ? 'alert' : 'status'}
			css={{
				...rowStyle(grouped),
				color: item.error ? colors.text : colors.textMuted,
			}}
		>
			{grouped ? (
				<span aria-hidden="true" css={{ width: 36 }} />
			) : (
				<Avatar actor={self} />
			)}
			<Stack gap="xs">
				{!grouped ? (
					<Inline gap="xs" css={{ overflowWrap: 'anywhere' }}>
						<strong css={{ fontSize: '0.95rem', color: colors.text }}>
							<bdi>{self.name}</bdi>
						</strong>
						<span css={muted}>(you)</span>
						<time css={{ ...muted, fontSize: typography.fontSize.xs }}>
							{new Date(item.at).toLocaleTimeString(undefined, {
								hour: 'numeric',
								minute: '2-digit',
							})}
						</time>
						{item.replyTo ? chatIcon('reply', 15) : null}
					</Inline>
				) : null}
				<div css={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm }}>
					<MessageBody text={item.text} />
					{!item.error ? (
						<span
							css={{
								...muted,
								fontSize: typography.fontSize.xs,
								whiteSpace: 'nowrap',
								'@media (prefers-reduced-motion: no-preference)': {
									transition: 'opacity 120ms 400ms',
									'@starting-style': { opacity: 0 },
								},
							}}
						>
							Sending…
						</span>
					) : null}
				</div>
				{item.error ? (
					<Inline gap="xs" css={{ ...muted, overflowWrap: 'anywhere' }}>
						<strong css={{ color: colors.danger }}>Send unconfirmed</strong>
						<span>
							{/^(failed to fetch|load failed|networkerror)/i.test(item.error)
								? 'Check your connection.'
								: item.error}
						</span>
						<Button
							size="xs"
							variant="secondary"
							disabled={!allowed}
							onClick={() => void session.sendText(item, item.threadId)}
						>
							Retry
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
	trusted,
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
	trusted: boolean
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
	const focusFirstReaction = useCallback((button: HTMLButtonElement | null) => {
		button?.focus()
	}, [])
	const [choosing, setChoosing] = useState(false)
	const [sheet, setSheet] = useState(false)
	const longPress = useLongPress(() => setSheet(true))
	useResourceLifetime(() => {
		if (!showTools && !choosing) return () => {}
		function dismiss(event: Event) {
			if (
				event.target instanceof Node &&
				!article.current?.contains(event.target)
			) {
				setShowTools(false)
				setChoosing(false)
			}
		}
		document.addEventListener('pointerdown', dismiss, true)
		document.addEventListener('focusin', dismiss, true)
		return () => {
			document.removeEventListener('pointerdown', dismiss, true)
			document.removeEventListener('focusin', dismiss, true)
		}
	}, [showTools, choosing])
	const [pendingReaction, setPendingReaction] = useState<{
		emoji: string
		active: boolean
	} | null>(null)
	const reactions = pendingReaction
		? withReaction(message, { ...pendingReaction, actor: self })
		: message.reactions
	const { actor, question, answer, sequence } = message
	const mine = actor.id === self.id
	const agent = actor.kind === 'agent'
	const canReact = !paused && room.actions.includes('react')
	if (choosing && !canReact) setChoosing(false)
	const canThread = !paused && room.actions.includes('thread')
	const canReply = onReply && (inThread ? canThread : !paused && room.canWrite)
	const canStartThread =
		canThread && onThread && !message.threadId && !message.threadCount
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
	const body = message.text ? <MessageBody text={message.text} /> : null
	return (
		<article
			id={
				onOpen
					? `${inThread ? 'thread' : 'chat'}-message-${sequence}`
					: undefined
			}
			tabIndex={-1}
			data-link-target
			{...longPress}
			ref={article}
			aria-label={`${actor.name}, ${actor.kind}${mine ? ', you' : trusted ? ', trusted by you' : ', untrusted'}, ${time}`}
			css={{
				...rowStyle(grouped),
				'&:focus-within, &:target': { background: colors.primarySoftest },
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
					'&:not(:hover):not(:focus-within) [data-message-tools]': {
						opacity: 0,
						pointerEvents: 'none',
					},
				},
			}}
		>
			{grouped ? (
				<span aria-hidden="true" css={{ width: 36 }} />
			) : (
				<Avatar actor={actor} />
			)}
			<Stack gap="xs">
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
						<Inline gap="xs" css={{ overflowWrap: 'anywhere' }}>
							<strong css={{ fontSize: '0.95rem' }}>
								<bdi>{actor.name}</bdi>
							</strong>
							{mine ? <span css={muted}>(you)</span> : null}
							{agent ? (
								<Badge tone="accent" title={actorDetails(actor)}>
									Agent
								</Badge>
							) : null}
							{!mine ? (
								<span
									title={trusted ? 'Trusted by you' : 'Untrusted by default'}
									css={{
										color: trusted ? colors.primaryText : colors.warningText,
										fontSize: typography.fontSize.xs,
										fontWeight: 600,
									}}
								>
									{trusted ? 'Trusted' : 'Untrusted'}
								</span>
							) : null}
							<time
								title={message.at}
								dateTime={message.at}
								css={{ ...muted, fontSize: typography.fontSize.xs }}
							>
								{time}
							</time>
						</Inline>
					)}
					<Button
						ref={toolsTrigger}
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
							[finePointer]: { display: 'none' },
						}}
						onClick={() => {
							setChoosing(false)
							setShowTools(!showTools)
						}}
					>
						{renderIcon('dots-horizontal', { size: '18px' })}
					</Button>
				</Inline>
				<Inline
					data-message-tools=""
					role="group"
					aria-label="Message actions"
					css={{
						display: showTools ? 'flex' : 'none',
						justifySelf: 'end',
						'& button': { minWidth: 40, minHeight: 40 },
						[finePointer]: {
							'& button': { minWidth: 28, minHeight: 28 },
							display: 'flex',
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
					{grouped ? (
						<time
							dateTime={message.at}
							title={message.at}
							css={{
								...muted,
								fontSize: typography.fontSize.xs,
								paddingInline: spacing.xs,
							}}
						>
							{time}
						</time>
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
						<Button
							ref={reactionTrigger}
							variant="ghost"
							size="xs"
							iconOnly
							aria-label="Add reaction"
							title="Add reaction"
							aria-expanded={choosing}
							onClick={() => setChoosing(!choosing)}
						>
							{chatIcon('smile', 17)}
						</Button>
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
						<bdi>{actorDetails(actor)}</bdi>
					</span>
				) : null}
				{message.replyTo ? (
					onOpen ? (
						<Button
							variant="ghost"
							size="xs"
							css={{ justifySelf: 'start', maxWidth: '100%', minWidth: 0 }}
							onClick={() => onOpen(message.replyTo!)}
						>
							{chatIcon('reply', 14)}
							<span css={{ ...clipped, color: colors.textMuted }}>
								{original ? (
									<>
										<bdi>{original.actor.name}</bdi> ·{' '}
										{original.text || original.attachments[0]?.name}
									</>
								) : (
									'View earlier message'
								)}
							</span>
						</Button>
					) : (
						<span css={muted}>
							{chatIcon('reply', 14)} Reply to an earlier message
						</span>
					)
				) : null}
				{!grouped ? body : null}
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
										<bdi>{answer.actor.name}</bdi>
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
							css={{ color: colors.primaryText, minWidth: 0, maxWidth: '100%' }}
							onClick={() => onThread(message.threadId ?? sequence)}
						>
							{chatIcon('thread', 16)}
							{message.threadId
								? 'View thread'
								: message.threadCount === 1
									? '1 reply'
									: `${message.threadCount} replies`}
							{lastReply ? (
								<span css={{ ...clipped, color: colors.textMuted }}>
									· <bdi>{lastReply.actor.name}</bdi> ·{' '}
									{lastReply.text || lastReply.attachments[0]?.name}
								</span>
							) : null}
						</Button>
					</Inline>
				) : null}
				{choosing && canReact ? (
					<Inline
						role="group"
						aria-label="Choose reaction"
						gap="xs"
						onKeyDown={(event) => {
							if (event.key !== 'Escape') return
							event.preventDefault()
							event.stopPropagation()
							setChoosing(false)
							reactionTrigger.current?.focus()
						}}
					>
						{emojiChoices.map(([emoji, label], index) => (
							<Button
								key={emoji}
								ref={index === 0 ? focusFirstReaction : undefined}
								size="sm"
								iconOnly
								variant="ghost"
								title={label}
								aria-label={label}
								aria-pressed={reactions.some(
									(item) => item.emoji === emoji && item.by.includes(self.id),
								)}
								disabled={task.pending}
								onClick={() => {
									react(emoji)
									reactionTrigger.current?.focus()
								}}
							>
								{emoji}
							</Button>
						))}
					</Inline>
				) : null}
				{task.error ? (
					<ChatError message={task.error} dismiss={() => task.setError(null)} />
				) : null}
				{!import.meta.env.SSR && sheet ? (
					<MessageSheet
						author={actor.name}
						text={message.text}
						mine={reactions.flatMap(({ emoji, by }) =>
							by.includes(self.id) ? [emoji] : [],
						)}
						href={() => messageHref(room, message)}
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
