/** @jsxImportSource @emotion/react */
import { useRef, useState, useSyncExternalStore } from 'react'
import type { ChatMessage, ChatSnapshot } from '#universal/kody-chat.ts'
import { visuallyHiddenUntilFocusedCss } from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { Button } from '../../components/button.tsx'
import { CopyTextButton } from '../../components/copy-text-button.tsx'
import { Dialog } from '../../components/dialog.tsx'
import { renderIcon } from '../../components/icon.tsx'
import { Inline, Stack } from '../../components/layout.tsx'
import { LoadingIndicator } from '../../components/loading-indicator.tsx'
import { useLayoutMeasure, useResourceLifetime } from '../../lib/primitives.ts'
import { Composer, type ComposerHandle } from './composer.tsx'
import { Message } from './message.tsx'
import { bottomPosition, pinToBottom } from './scroll.ts'
import {
	chatIcon,
	ChatError,
	heading,
	muted,
	clipped,
	chatHeader,
} from './shared.tsx'
import type { ChatSession } from './session.ts'
import { ThreadFeed } from './thread-feed.ts'
import type { RecordingRenderer } from './transcript.tsx'

export function ThreadPanel({
	id,
	target,
	session,
	snapshot,
	onClose,
	renderRecording,
	onMissing,
}: {
	id: number
	target?: number
	session: ChatSession
	snapshot: ChatSnapshot
	onClose: () => void
	renderRecording?: RecordingRenderer
	onMissing: (sequence: number) => void
}) {
	const [feed] = useState(() => new ThreadFeed(session, id))
	const { root, messages, earlier, pending, hasMore, failed } =
		useSyncExternalStore(feed.subscribe, feed.read, feed.read)
	useResourceLifetime(() => feed.start(target), [feed, target])
	const composer = useRef<ComposerHandle>(null)
	const list = useRef<HTMLDivElement>(null)
	const content = useRef<HTMLDivElement>(null)
	const anchor = useRef<{ height: number; top: number; first?: number } | null>(
		null,
	)
	const pinnedAt = useRef<number | null>(0)
	const viewHeight = useRef(0)
	const focused = useRef<{ item: HTMLElement; top: number } | null>(null)
	const first = messages[0]?.sequence
	const last = messages.at(-1)?.sequence
	const ready =
		target &&
		(earlier?.sequence === target ||
			messages.some((m) => m.sequence === target))
	const { room, self, paused } = snapshot
	const link = new URL(room.href, location.origin)
	// Sign-in and account switching can only carry the path and query forward.
	link.searchParams.set('focus', 'thread-' + id)

	function end() {
		focused.current = null
		pinnedAt.current = pinToBottom(list.current)
	}
	function reveal(item: HTMLElement) {
		const scroller = list.current
		if (!scroller) return
		// The choices follow the text and attachments, including in tall posts.
		item.scrollIntoView({
			block: item.offsetHeight > scroller.clientHeight ? 'end' : 'center',
		})
		focused.current = { item, top: scroller.scrollTop }
		pinnedAt.current = null
	}
	// Previews and recordings often acquire their dimensions after the message.
	// Keep the latest decision in view unless the reader scrolled back.
	useLayoutMeasure(() => {
		const scroller = list.current
		const inner = content.current
		if (!scroller || !inner) return
		const observer = new ResizeObserver(() => {
			viewHeight.current = scroller.clientHeight
			if (anchor.current) return
			if (focused.current?.item.isConnected) reveal(focused.current.item)
			else if (pinnedAt.current !== null) end()
		})
		observer.observe(inner)
		observer.observe(scroller)
		return () => observer.disconnect()
	}, [root?.sequence])
	useLayoutMeasure(() => {
		const node = list.current
		if (!node) return
		if (anchor.current && first !== anchor.current.first) {
			node.scrollTop =
				anchor.current.top + node.scrollHeight - anchor.current.height
			anchor.current = null
		} else if (pinnedAt.current !== null) end()
	}, [first, last, root?.sequence])
	useLayoutMeasure(() => {
		anchor.current = null
		focused.current = null
		if (!target) return end()
		if (ready) open(target)
	}, [target, ready])

	function older() {
		focused.current = null
		const node = list.current
		if (first && node)
			anchor.current = { height: node.scrollHeight, top: node.scrollTop, first }
		void feed.load()
	}
	function open(sequence: number) {
		const node = list.current?.querySelector<HTMLElement>(
			'#thread-message-' + sequence,
		)
		if (!node) return onMissing(sequence)
		reveal(node)
		node.focus({ preventScroll: true })
	}
	function reply(item: ChatMessage) {
		composer.current?.reply(item)
	}

	function renderMessage(item: ChatMessage, original = false) {
		return (
			<Message
				key={item.sequence}
				inThread
				message={item}
				session={session}
				self={self}
				trusted={snapshot.trustedActorIds.includes(item.actor.id)}
				time={new Date(item.at).toLocaleString(undefined, {
					month: 'short',
					day: 'numeric',
					hour: 'numeric',
					minute: '2-digit',
				})}
				room={room}
				paused={paused}
				original={
					!original && item.replyTo
						? messages.find((m) => m.sequence === item.replyTo)
						: undefined
				}
				onReply={original ? undefined : reply}
				onOpen={original ? undefined : open}
			/>
		)
	}

	return (
		<Dialog
			open
			aria-label="Thread"
			flush
			placement="side"
			size="md"
			onClose={onClose}
			css={{
				// The dialog renders outside the room's composer container.
				containerName: 'chat composer',
				containerType: 'inline-size',
				color: colors.text,
			}}
		>
			<Inline as="header" wrap={false} css={{ ...chatHeader, flexShrink: 0 }}>
				{chatIcon('thread', 22)}
				<Stack gap="xs" css={{ minWidth: 0, flex: 1 }}>
					<h2 css={heading}>Thread</h2>
					<span
						css={{ ...muted, ...clipped, fontSize: typography.fontSize.xs }}
					>
						<bdi>{room.name}</bdi>
					</span>
				</Stack>
				<CopyTextButton
					variant="chip"
					ariaLabel="Copy thread link"
					idleLabel="Copy link"
					value={link.toString()}
				/>
				<Button
					aria-label="Close thread"
					title="Close thread"
					variant="ghost"
					iconOnly
					onClick={onClose}
				>
					{renderIcon('close')}
				</Button>
			</Inline>
			{root && room.actions.includes('thread') ? (
				<a href="#chat-thread-composer" css={visuallyHiddenUntilFocusedCss}>
					Skip to reply field
				</a>
			) : null}
			<div
				ref={list}
				css={{
					flex: 1,
					minHeight: 0,
					overflowY: 'auto',
					overscrollBehavior: 'contain',
					overflowAnchor: 'none',
				}}
				onScroll={(e) => {
					const node = e.currentTarget
					// A phone keyboard or growing composer resized the list. The
					// observer pins it next; the reader didn't scroll away.
					if (
						(focused.current || pinnedAt.current !== null) &&
						node.clientHeight !== viewHeight.current
					)
						return
					if (
						focused.current?.top === node.scrollTop ||
						pinnedAt.current === node.scrollTop
					)
						return
					focused.current = null
					pinnedAt.current = bottomPosition(node)
				}}
			>
				{root ? (
					<div ref={content}>
						<div
							css={{ paddingBlock: spacing.sm, background: colors.background }}
						>
							{root.type === 'message' ? (
								renderMessage(root, true)
							) : (
								<div css={{ padding: spacing.md }}>
									{renderRecording?.(
										root,
										room,
										snapshot.events.findLast(
											(
												event,
											): event is Extract<typeof event, { type: 'media' }> =>
												event.type === 'media' &&
												event.final &&
												event.sourceStreamId === root.streamId,
										),
									) ??
										root.title ??
										'Context stream'}
								</div>
							)}
						</div>
						<Inline
							justify="between"
							css={{
								...muted,
								marginInline: spacing.md,
								paddingBlock: spacing.sm,
								borderBottom: '1px solid ' + colors.borderSubtle,
							}}
						>
							<strong>
								{root.threadCount
									? root.threadCount === 1
										? '1 reply'
										: root.threadCount + ' replies'
									: 'No replies yet'}
							</strong>
							{hasMore && !failed ? (
								<Button
									size="xs"
									variant="ghost"
									pending={pending}
									onClick={older}
								>
									Earlier replies
								</Button>
							) : null}
						</Inline>
						<div role="log" aria-label="Thread replies" aria-live="polite">
							{earlier ? (
								<>
									{renderMessage(earlier)}
									<p
										css={{
											...muted,
											marginInline: spacing.md,
											paddingBlock: spacing.sm,
											borderTop: '1px solid ' + colors.borderSubtle,
										}}
									>
										Recent replies
									</p>
								</>
							) : null}
							{messages.map((message) => renderMessage(message))}
						</div>
						{!messages.length && room.actions.includes('thread') && !paused ? (
							<p css={{ ...muted, padding: spacing.md }}>
								Everyone in this conversation can read replies.
							</p>
						) : null}
					</div>
				) : pending ? (
					<div css={{ padding: spacing.lg }}>
						<LoadingIndicator label="Opening thread" />
					</div>
				) : null}
				{failed ? (
					<Stack gap="sm" css={{ padding: spacing.md }}>
						<ChatError message="Couldn’t load the thread. Check the room and your access." />
						<Inline>
							<Button variant="secondary" onClick={older}>
								Try again
							</Button>
						</Inline>
					</Stack>
				) : null}
			</div>
			{root ? (
				<Composer
					ref={composer}
					snapshot={snapshot}
					session={session}
					threadId={id}
					onSent={end}
				/>
			) : null}
		</Dialog>
	)
}
