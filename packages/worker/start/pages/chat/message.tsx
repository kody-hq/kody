/** @jsxImportSource @emotion/react */
import { memo, useCallback, useMemo, useRef, useState } from 'react'
import { chatLinks } from '#universal/chat-links.ts'
import { ChatLinkCard } from './link-card.tsx'
import { Badge } from '../../components/badge.tsx'
import { MentionName, MentionDetails } from './mention-name.tsx'
import { Button } from '../../components/button.tsx'
import { renderIcon } from '../../components/icon.tsx'
import { Inline, Stack } from '../../components/layout.tsx'
import type {
	ChatActor,
	ChatMessage,
	ChatRoomSummary,
} from '#universal/kody-chat.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { Attachment } from './attachments.tsx'
import { messageText } from './mentions.tsx'
import { withReaction, type ChatSession } from './session.ts'
import {
	ActorName,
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

const emojiChoices = [
	['👍', 'Thumbs up'],
	['❤️', 'Heart'],
	['🎉', 'Celebrate'],
	['👀', 'Looking'],
	['✅', 'Done'],
	['😂', 'Laugh'],
	['🙏', 'Thanks'],
] as const

export const Message = memo(function Message({
	message,
	original,
	session,
	self,
	time,
	groupTime,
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
	groupTime?: string
	room: ChatRoomSummary
	paused: boolean
	onReply?: (message: ChatMessage) => void
	onThread?: (root: number) => void
	inThread?: boolean
	lastReply?: ChatMessage
	onOpen?: (sequence: number) => void
}) {
	const task = useChatTask()
	const reactionTrigger = useRef<HTMLButtonElement>(null)
	const focusFirstReaction = useCallback((button: HTMLButtonElement | null) => {
		button?.focus()
	}, [])
	const [choosing, setChoosing] = useState(false)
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
	const body = message.text ? (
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
			{messageText(message.text, links)}
		</div>
	) : null
	return (
		<article
			id={
				onOpen
					? `${inThread ? 'thread' : 'chat'}-message-${sequence}`
					: undefined
			}
			tabIndex={-1}
			aria-label={`${actor.name}, ${actor.kind}${mine ? ', you' : ''}, ${time}`}
			css={{
				display: 'grid',
				gridTemplateColumns: 'auto minmax(0, 1fr)',
				gap: spacing.md,
				padding: `${groupTime ? spacing.xs : spacing.sm} ${spacing.lg}`,
				minWidth: 0,
				'&:hover, &:focus-within, &:target': {
					background: colors.primarySoftest,
				},
				'&:focus-visible': { outlineOffset: -2 },
				'@media (hover: hover) and (pointer: fine)': {
					'&:not(:hover):not(:focus-within) [data-message-tools]': {
						opacity: 0,
					},
				},
				[narrowChat]: { gap: spacing.sm, paddingInline: spacing.sm },
			}}
		>
			{groupTime ? (
				<time
					title={message.at}
					dateTime={message.at}
					css={{
						width: 36,
						textAlign: 'center',
						color: colors.textMuted,
						fontSize: typography.fontSize.xs,
						fontVariantNumeric: 'tabular-nums',
						paddingTop: spacing.xs,
					}}
				>
					{groupTime}
				</time>
			) : (
				<Avatar actor={actor} />
			)}
			<Stack gap="xs">
				<Inline align="start" justify="between" wrap={false} gap="xs">
					{groupTime ? (
						body
					) : (
						<Inline gap="xs" css={{ overflowWrap: 'anywhere' }}>
							<strong css={{ fontSize: '0.95rem' }}>
								<MentionName actor={actor} />
							</strong>
							{mine ? <span css={muted}>(you)</span> : null}
							<Badge
								tone={agent ? 'accent' : 'neutral'}
								title={actorDetails(actor)}
							>
								{agent ? 'Agent' : 'Human'}
							</Badge>
							<time
								title={message.at}
								dateTime={message.at}
								css={{ ...muted, fontSize: typography.fontSize.xs }}
							>
								{time}
							</time>
						</Inline>
					)}
					{canReply || canStartThread || canReact ? (
						<Inline
							data-message-tools=""
							css={{ flexShrink: 0 }}
							wrap={false}
							gap="xs"
						>
							{canReply ? (
								<Button
									variant="ghost"
									size="xs"
									iconOnly
									aria-label={`Reply to ${actor.name}`}
									title="Reply"
									onClick={() => onReply(message)}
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
									onClick={() => onThread(sequence)}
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
						</Inline>
					) : null}
				</Inline>
				{agent && !groupTime ? (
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
										<ActorName actor={original.actor} /> ·{' '}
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
				{!groupTime ? body : null}
				{links.previews.map(({ target, href }, slot) => (
					<ChatLinkCard
						key={slot}
						room={room}
						viewer={self.id}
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
									variant={pressed ? 'primary' : 'secondary'}
									aria-pressed={pressed}
									disabled={!canReact || task.pending}
									onClick={() => react(emoji)}
									css={{ maxWidth: '100%' }}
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
									· <ActorName actor={lastReply.actor} /> ·{' '}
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
			</Stack>
		</article>
	)
})
