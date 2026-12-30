/** @jsxImportSource @emotion/react */
import {
	useCallback,
	useImperativeHandle,
	useMemo,
	useRef,
	useState,
	type ReactNode,
	type Ref,
} from 'react'
import { Button } from '../../components/button.tsx'
import {
	Dialog,
	DialogActions,
	type DialogProps,
} from '../../components/dialog.tsx'
import { renderIcon } from '../../components/icon.tsx'
import { Inline } from '../../components/layout.tsx'
import { LoadingIndicator } from '../../components/loading-indicator.tsx'
import { useHydrated } from '../../components/use-hydrated.ts'
import { useLayoutMeasure, useResourceLifetime } from '../../lib/primitives.ts'
import { parseChatFocus } from '#universal/chat-focus.ts'
import type {
	ChatEvent,
	ChatMessage,
	ChatSnapshot,
} from '#universal/kody-chat.ts'
import {
	colors,
	shadows,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import type { PendingText } from './drafts.ts'
import { useLiveTimeline } from './live-room.ts'
import { withLiveChanges, type ChatSession } from './session.ts'
import { DismissOnMention, MentionName } from './mention-name.tsx'
import { isCaption, roomTimeline } from './meetings.ts'
import { MediaGallery } from './media-gallery.tsx'
import { FindMessages } from './find-messages.tsx'
import { MessageEdits } from './edit-message.tsx'
import { Message, OutgoingMessage } from './message.tsx'
import {
	bottomPosition,
	historyAnchor,
	observeChatLayout,
	pinToBottom,
	revealMessage,
} from './scroll.ts'
import {
	ReplyPreview,
	ChatEmpty,
	ChatError,
	chatIcon,
	clipped,
	handle,
	muted,
	useChatTask,
	narrowChat,
} from './shared.tsx'

export type RecordingRenderer = (
	event: Extract<ChatEvent, { type: 'media' }>,
	room: ChatSnapshot['room'],
	transcript?: Extract<ChatEvent, { type: 'media' }>,
	compact?: boolean,
) => ReactNode
type Control = Extract<ChatEvent, { type: 'control' }>

function describeControl(event: Control, snapshot: ChatSnapshot) {
	const target = snapshot.participants.find(
		(item) => item.actor.id === event.participantId,
	)?.actor.name
	switch (event.action) {
		case 'invite':
			return `invited ${event.username ? handle(event.username) : 'a participant'}`
		case 'join':
			return 'joined'
		case 'leave':
			return 'left'
		case 'pause':
			return 'paused the conversation'
		case 'resume':
			if (event.paused)
				return 'lifted one hold. The conversation is still paused'
			return event.actor.source === 'system'
				? 'resumed the conversation because the person who paused it no longer has access'
				: 'resumed the conversation'
		case 'stop':
			return `stopped ${target ?? 'a bot'}`
		case 'allow':
			return event.actor.source === 'system'
				? `allowed ${target ?? 'a bot'} to rejoin because the person who stopped it no longer has access`
				: `lifted their stop on ${target ?? 'a bot'}`
		case 'delete':
			return 'deleted this room'
		case 'create':
			return 'created this room'
	}
}

function Day({ date }: { date: string }) {
	const line = { height: 1, flex: 1, background: colors.borderSubtle }
	return (
		<Inline
			wrap={false}
			css={{
				...muted,
				fontSize: typography.fontSize.xs,
				fontWeight: 600,
				padding: `${spacing.sm} ${spacing.md}`,
			}}
		>
			<span css={line} />
			{date}
			<span css={line} />
		</Inline>
	)
}

// Attach only once the earlier message has loaded, including after a retry.
function focusLinkedMessage(dialog: HTMLDivElement | null) {
	dialog?.querySelector('article')?.focus({ preventScroll: true })
}

function LinkedMessage({
	sequence,
	session,
	snapshot,
	onClose,
	onReply,
	onThread,
}: {
	sequence: number
	session: ChatSession
	snapshot: ChatSnapshot
	onClose: () => void
	onThread: (id: number) => void
	onReply: (message: ChatMessage) => void
}) {
	const [message, setMessage] = useState<ChatMessage | 'failed' | null>(null)
	const failed = message === 'failed'
	// The room trims old events independently of this dialog's lifetime.
	useResourceLifetime(() => {
		if (failed) return () => {}
		let current = true
		let pending: Array<ChatEvent> | undefined = []
		const unsubscribe = session.onEvents((events) => {
			if (pending) pending.push(...events)
			else
				setMessage((previous) =>
					previous && previous !== 'failed'
						? withLiveChanges(previous, events)
						: previous,
				)
		})
		void session.readMessage(sequence).then(
			(result) => {
				if (current && pending) setMessage(withLiveChanges(result, pending))
				pending = undefined
			},
			() => {
				pending = undefined
				if (current) setMessage('failed')
			},
		)
		return () => {
			current = false
			unsubscribe()
		}
	}, [sequence, session, failed])
	return (
		<MessageEdits>
			<DismissOnMention close={onClose}>
				<Dialog
					ref={message && !failed ? focusLinkedMessage : undefined}
					open
					title="Earlier message"
					size="lg"
					dismissOnOutsideClick
					onClose={onClose}
				>
					{message === 'failed' ? (
						<ChatError message="Couldn’t open this message. Check the link and try again." />
					) : message ? (
						<MediaGallery room={snapshot.room} files={message.attachments}>
							<Message
								message={message}
								session={session}
								self={snapshot.self}
								time={new Date(message.at).toLocaleString()}
								room={snapshot.room}
								paused={snapshot.paused}
								onThread={(id) => {
									onClose()
									onThread(id)
								}}
								onReply={
									message.threadId
										? undefined
										: (original) => {
												onClose()
												requestAnimationFrame(() => onReply(original))
											}
								}
							/>
						</MediaGallery>
					) : (
						<LoadingIndicator label="Opening earlier message" />
					)}
					<DialogActions>
						{message === 'failed' ? (
							<Button variant="secondary" onClick={() => setMessage(null)}>
								Try again
							</Button>
						) : null}
						<Button onClick={onClose}>Close</Button>
					</DialogActions>
				</Dialog>
			</DismissOnMention>
		</MessageEdits>
	)
}

export function Transcript({
	linked,
	setLinked,
	thread,
	onRoomTarget,
	openThread,
	closeThread,
	finding,
	findTrigger,
	onCloseFind,
	snapshot,
	focus,
	session,
	onReply,
	onEditRejected,
	onBot,
	onInvite,
	empty,
	renderRecording,
	ref,
}: {
	linked: number | null
	setLinked: (sequence: number | null) => void
	thread: boolean
	onRoomTarget: () => void
	openThread: (id: number, target?: number) => void
	closeThread: () => void
	finding: boolean
	findTrigger?: DialogProps['finalFocus']
	onCloseFind: () => void
	snapshot: ChatSnapshot
	focus?: string
	session: ChatSession
	onReply: (message: ChatMessage) => void
	onEditRejected: (item: PendingText) => void
	onInvite: () => void
	onBot: () => void
	empty: boolean
	renderRecording?: RecordingRenderer
	ref: Ref<() => void>
}) {
	const { cursor, room, self } = snapshot
	const events = useLiveTimeline(session, snapshot.events)
	const task = useChatTask()
	const hydrated = useHydrated()
	const view = useRef<HTMLDivElement>(null)
	const list = useRef<HTMLDivElement>(null)
	const pinnedAt = useRef<number | null>(0)
	const viewHeight = useRef(0)
	const viewWidth = useRef(0)
	const [atEnd, setAtEnd] = useState(true)
	const loadingAnchor = useRef<ReturnType<typeof historyAnchor> | null>(null)
	const first = events[0]?.sequence
	const scrollEnd = useCallback(() => {
		pinnedAt.current = pinToBottom(view.current)
		session.setFollowing(true)
		setAtEnd(true)
	}, [session])
	useImperativeHandle(ref, () => scrollEnd, [scrollEnd])
	const openMessage = useCallback(
		(sequence: number) => {
			const node = view.current
			if (!node) return
			const target = node.querySelector<HTMLElement>(
				`#chat-message-${sequence}`,
			)
			if (!target) {
				const found = session
					.read()
					.snapshot.events.find((e) => e.sequence === sequence)
				if (found?.type === 'message' && found.threadId)
					return openThread(found.threadId, sequence)
				onRoomTarget()
				setLinked(sequence)
				return
			}
			onRoomTarget()
			revealMessage(node, target)
			if (loadingAnchor.current)
				loadingAnchor.current = historyAnchor(node, first, target)
			target.focus({ preventScroll: true })
			pinnedAt.current = bottomPosition(node)
			session.setFollowing(pinnedAt.current !== null)
			setAtEnd(pinnedAt.current !== null)
		},
		[session, openThread, onRoomTarget, setLinked, first],
	)
	useLayoutMeasure(() => {
		if (!hydrated) return
		const target = focus ? parseChatFocus(focus) : undefined
		if (target?.thread) return openThread(target.thread, target.message)
		closeThread()
		setLinked(null)
		const sequence = target?.message
		if (!sequence) return
		if (!thread && !linked) return openMessage(sequence)
		// On same-room navigation the room may still be hidden.
		const frame = requestAnimationFrame(() => openMessage(sequence))
		return () => cancelAnimationFrame(frame)
	}, [focus, hydrated])

	useLayoutMeasure(() => {
		const scroller = view.current
		const content = list.current
		if (!scroller || !content) return
		return observeChatLayout(scroller, content, () => {
			viewWidth.current = scroller.clientWidth
			viewHeight.current = scroller.clientHeight
			if (pinnedAt.current !== null) scrollEnd()
		})
	}, [])

	useLayoutMeasure(() => {
		const anchor = loadingAnchor.current
		if (anchor && first !== anchor.first) {
			anchor.restore()
			loadingAnchor.current = null
		} else if (pinnedAt.current !== null) scrollEnd()
	}, [cursor, first])

	const [seenError, setSeenError] = useState(false)
	// Continuous live media parts must not keep resetting a message's timer.
	const latestMessage = events.findLast(
		(event) =>
			event.type === 'message' ||
			(event.type === 'control' &&
				(event.action === 'invite' || event.action === 'create')),
	)?.sequence
	const hasUnread = snapshot.unreadCount > 0
	useResourceLifetime(() => {
		let timer: ReturnType<typeof setTimeout> | undefined
		function schedule() {
			clearTimeout(timer)
			if (
				(!latestMessage && !hasUnread) ||
				snapshot.notificationMode === 'muted' ||
				linked ||
				!atEnd ||
				document.hidden ||
				!document.hasFocus()
			)
				return
			timer = setTimeout(() => {
				const node = view.current
				if (
					!node?.clientHeight ||
					getComputedStyle(node).visibility === 'hidden' ||
					pinnedAt.current === null ||
					bottomPosition(node) === null ||
					document.hidden ||
					!document.hasFocus() ||
					node.closest('[inert], [aria-hidden="true"]') ||
					document.activeElement?.closest(
						'[role="dialog"], [role="alertdialog"]',
					)
				)
					return
				void session.markSeen().then(
					() => setSeenError(false),
					() => setSeenError(true),
				)
			}, 500)
		}
		schedule()
		document.addEventListener('visibilitychange', schedule)
		document.addEventListener('focusin', schedule)
		window.addEventListener('focus', schedule)
		return () => {
			clearTimeout(timer)
			window.removeEventListener('focus', schedule)
			document.removeEventListener('visibilitychange', schedule)
			document.removeEventListener('focusin', schedule)
		}
	}, [
		session,
		atEnd,
		latestMessage,
		hasUnread,
		snapshot.notificationMode,
		linked,
	])

	async function older() {
		const node = view.current
		if (!node) return
		loadingAnchor.current = historyAnchor(node, first)
		try {
			await session.loadOlder()
		} catch (error) {
			loadingAnchor.current = null
			throw error
		}
	}

	const { messages, visible, latest, transcripts } = useMemo(
		() => roomTimeline(events, snapshot.activeStreams),
		[events, snapshot.activeStreams],
	)
	const dates = useMemo(
		() => ({
			day: new Intl.DateTimeFormat(undefined, {
				weekday: 'short',
				month: 'short',
				day: 'numeric',
				year: 'numeric',
			}),
			time: new Intl.DateTimeFormat(undefined, {
				hour: 'numeric',
				minute: '2-digit',
			}),
		}),
		[],
	)
	const rows: Array<ReactNode> = []
	let previousDate = ''
	let previousRoot: number | undefined
	let group: { actor: string; at: number; count: number } | null = null
	for (const event of visible) {
		if (
			event.type === 'message' &&
			event.threadId &&
			previousRoot === event.threadId
		)
			continue
		previousRoot = event.type === 'message' ? event.sequence : undefined
		const at = new Date(event.at)
		const date = hydrated ? dates.day.format(at) : event.at.slice(0, 10)
		const time = hydrated
			? dates.time.format(at)
			: event.at.slice(11, 16) + ' UTC'
		if (date !== previousDate)
			rows.push(<Day key={date + '-' + event.sequence} date={date} />)
		if (date !== previousDate || event.type !== 'message') group = null
		previousDate = date
		if (event.type === 'message' && event.threadId) {
			const id = event.threadId
			group = null
			rows.push(
				<Inline
					key={'thread-' + id}
					css={{ paddingInline: spacing.md, paddingBlock: spacing.xs }}
				>
					<Button
						size="xs"
						variant="ghost"
						css={{ width: '100%', minWidth: 0 }}
						onClick={() => openThread(id)}
					>
						{chatIcon('thread', 16)}
						<span css={clipped}>Thread reply</span>
						<ReplyPreview message={event} />
					</Button>
				</Inline>,
			)
		} else if (event.type === 'message') {
			// Keep short bursts readable while repeating the identity on replies,
			// approvals, attached media and periodically in long runs.
			const ordinary =
				!event.replyTo &&
				!event.question &&
				!event.attachments.length &&
				!event.threadCount
			const grouped = !!(
				ordinary &&
				group &&
				group.actor === event.actor.id &&
				group.count < 4 &&
				at.valueOf() - group.at < 120_000
			)
			if (grouped && group) group.count++
			else
				group = ordinary
					? { actor: event.actor.id, at: at.valueOf(), count: 1 }
					: null
			rows.push(
				<Message
					key={event.sequence}
					message={event}
					original={event.replyTo ? messages.get(event.replyTo) : undefined}
					session={session}
					self={self}
					time={time}
					grouped={grouped}
					room={room}
					paused={snapshot.paused}
					onReply={onReply}
					onOpen={openMessage}
					onThread={openThread}
					lastReply={latest.get(event.sequence)}
				/>,
			)
		} else if (event.type === 'control') {
			rows.push(
				<p
					key={event.sequence}
					css={{
						...muted,
						// Follow a message row: the same edges, and on touch the
						// same room at the end that a message leaves for its
						// actions button, so the times line up.
						'--notice-edge': spacing.lg,
						'--notice-actions': `calc(${spacing.xl} + ${spacing.xs})`,
						[narrowChat]: { '--notice-edge': spacing.sm },
						'@media (hover: hover) and (pointer: fine)': {
							'--notice-actions': '0px',
						},
						paddingBlock: spacing.xs,
						paddingInlineStart: 'var(--notice-edge)',
						paddingInlineEnd:
							'calc(var(--notice-edge) + var(--notice-actions))',
						display: 'flex',
						alignItems: 'baseline',
						gap: spacing.sm,
						overflowWrap: 'anywhere',
					}}
				>
					<Inline as="span" align="baseline" gap="xs" css={{ flex: 1 }}>
						<strong css={{ minWidth: 0, maxWidth: 'calc(100% - 4rem)' }}>
							<MentionName actor={event.actor} compact />
						</strong>
						{describeControl(event, snapshot)}
					</Inline>
					<time dateTime={event.at} css={{ fontSize: typography.fontSize.xs }}>
						{time}
					</time>
				</p>,
			)
		} else if (event.type === 'media') {
			const id = event.threadId ?? event.sequence
			const captions = event.sourceStreamId ? undefined : transcripts.get(id)
			rows.push(
				<div
					key={'meeting-' + id}
					data-chat-meeting={id}
					css={{
						padding: `${spacing.sm} ${spacing.lg}`,
						overflowWrap: 'anywhere',
					}}
				>
					{renderRecording?.(event, room, captions, true) ?? (
						<span css={muted}>
							<MentionName actor={event.actor} />{' '}
							{event.final ? 'ended a broadcast' : 'is live'} · {time}
						</span>
					)}
					{threadAction(event)}
				</div>,
			)
		}
	}

	const outgoing = session.outgoing()
	for (const item of outgoing) {
		const date = dates.day.format(item.at)
		if (date !== previousDate) {
			rows.push(<Day key={'day-' + item.id} date={date} />)
			group = null
			previousDate = date
		}
		const grouped = !!(
			!item.replyTo &&
			group &&
			group.actor === self.id &&
			group.count < 4 &&
			item.at - group.at < 120000
		)
		if (grouped && group) group.count++
		else group = item.replyTo ? null : { actor: self.id, at: item.at, count: 1 }
		rows.push(
			<OutgoingMessage
				key={item.id}
				item={item}
				onOpen={openMessage}
				onEditRejected={onEditRejected}
				session={session}
				snapshot={snapshot}
				grouped={grouped}
			/>,
		)
	}
	function threadAction(event: Extract<ChatEvent, { type: 'media' }>) {
		const id = event.threadId
		if (!id) return null
		const count = Math.max(
			latest.get(id)?.threadPosition ?? 0,
			event.threadCount ?? 0,
		)
		const captions =
			room.actions.includes('read_stream') &&
			(isCaption(event) || transcripts.has(id))
		if (
			!count &&
			!captions &&
			(snapshot.paused || !room.actions.includes('thread'))
		)
			return null
		return (
			<Button
				variant="ghost"
				size="xs"
				css={{ color: colors.primaryText, marginTop: spacing.xs }}
				onClick={() => openThread(id)}
			>
				{chatIcon('thread', 16)}
				{count
					? count === 1
						? '1 reply'
						: count + ' replies'
					: captions
						? 'Open transcript and thread'
						: 'Start a thread'}
			</Button>
		)
	}

	return (
		<div css={{ flex: 1, position: 'relative', minHeight: 0 }}>
			<div
				ref={view}
				data-chat-scroller=""
				role="log"
				aria-label="Conversation history"
				aria-live="polite"
				aria-relevant="additions"
				// oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Allow keyboard scrolling without tabbing through message actions.
				tabIndex={0}
				css={{
					height: '100%',
					overflowY: 'auto',
					overscrollBehavior: 'contain',
					overflowAnchor: atEnd ? 'none' : 'auto',
					'&:focus-visible': { outlineOffset: -2 },
				}}
				onScroll={(event) => {
					const node = event.currentTarget
					// A phone keyboard or growing composer resized the list. The
					// observer pins it next; the reader didn't scroll away.
					if (
						pinnedAt.current !== null &&
						(node.clientHeight !== viewHeight.current ||
							node.clientWidth !== viewWidth.current)
					)
						return
					if (pinnedAt.current === node.scrollTop) return
					loadingAnchor.current?.onScroll()
					pinnedAt.current = bottomPosition(node)
					session.setFollowing(pinnedAt.current !== null)
					setAtEnd(pinnedAt.current !== null)
				}}
			>
				<div
					ref={list}
					css={{
						display: 'flex',
						flexDirection: 'column',
						minHeight: '100%',
						paddingBlock: spacing.sm,
						boxSizing: 'border-box',
					}}
				>
					{snapshot.hasMore ? (
						<Inline justify="center">
							<Button
								variant="secondary"
								size="xs"
								pending={task.pending}
								pendingLabel="Loading…"
								onClick={() => void task.run(older)}
							>
								Load older messages
							</Button>
						</Inline>
					) : null}
					{task.error ? (
						<ChatError
							message={task.error}
							dismiss={() => task.setError(null)}
						/>
					) : null}
					{empty && !outgoing.length ? (
						<ChatEmpty
							title={room.name}
							icon={
								room.kind === 'room'
									? chatIcon('hash', 25)
									: renderIcon('message', { size: '1.8rem' })
							}
							actions={
								<>
									{room.canManage && room.kind === 'room' ? (
										<Button onClick={onInvite}>
											{chatIcon('invite')}Invite people
										</Button>
									) : null}
									<Button variant="secondary" onClick={onBot}>
										{renderIcon('robot')}Invite your bot
									</Button>
								</>
							}
						>
							{room.kind === 'direct'
								? 'Only the two of you and your connected agents can take part.'
								: room.canManage
									? 'People you invite can read earlier messages and files.'
									: null}
						</ChatEmpty>
					) : null}
					<MediaGallery
						room={room}
						files={visible.flatMap((event) =>
							event.type === 'message' && !event.threadId
								? event.attachments
								: [],
						)}
					>
						{rows}
					</MediaGallery>
					{seenError ? (
						<Inline justify="center" css={muted}>
							Couldn’t mark as read.
							<Button
								size="xs"
								variant="ghost"
								onClick={() =>
									void task.run(async () => {
										await session.markSeen()
										setSeenError(false)
									})
								}
							>
								Try again
							</Button>
						</Inline>
					) : null}
				</div>
			</div>
			{!atEnd ? (
				<div
					css={{
						position: 'absolute',
						bottom: spacing.md,
						left: '50%',
						transform: 'translateX(-50%)',
						boxShadow: shadows.md,
					}}
				>
					<Button size="xs" onClick={scrollEnd}>
						{renderIcon('chevron-down')}Jump to latest
					</Button>
				</div>
			) : null}
			{/* Fragments and user actions open these panels after hydration.
			    The server can render the history without the thread reader. */}
			{!import.meta.env.SSR && finding ? (
				<FindMessages
					finalFocus={findTrigger}
					snapshot={snapshot}
					onClose={onCloseFind}
					onOlder={older}
					onSelect={(sequence) => {
						onCloseFind()
						// Wait for the dialog to release the inert history and restore focus.
						requestAnimationFrame(() => openMessage(sequence))
					}}
				/>
			) : null}
			{!import.meta.env.SSR && linked ? (
				<LinkedMessage
					key={linked}
					session={session}
					snapshot={snapshot}
					sequence={linked}
					onThread={openThread}
					onReply={onReply}
					onClose={() => setLinked(null)}
				/>
			) : null}
		</div>
	)
}
