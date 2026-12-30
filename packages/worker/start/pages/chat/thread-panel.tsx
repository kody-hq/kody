/** @jsxImportSource @emotion/react */
import {
	useImperativeHandle,
	useRef,
	useState,
	useSyncExternalStore,
	type Ref,
} from 'react'
import type { ChatMessage, ChatSnapshot } from '#universal/kody-chat.ts'
import { visuallyHiddenUntilFocusedCss } from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { Button } from '../../components/button.tsx'
import { CopyTextButton } from '../../components/copy-text-button.tsx'
import { renderIcon } from '../../components/icon.tsx'
import { Select } from '../../components/input.tsx'
import { Inline, Stack } from '../../components/layout.tsx'
import { LoadingIndicator } from '../../components/loading-indicator.tsx'
import {
	useExternalInstanceSync,
	useLayoutMeasure,
	useResourceLifetime,
} from '../../lib/primitives.ts'
import { Composer, useComposerDrop, type ComposerHandle } from './composer.tsx'
import { MediaGallery } from './media-gallery.tsx'
import { MentionProvider } from './mention-name.tsx'
import { Message, OutgoingMessage, threadTime } from './message.tsx'
import { TranscriptBrowsing } from './captions.tsx'
import type { MediaPart } from './meetings.ts'
import {
	bottomPosition,
	historyAnchor,
	observeChatLayout,
	pinToBottom,
	revealMessage,
} from './scroll.ts'
import {
	chatIcon,
	ChatError,
	heading,
	muted,
	clipped,
	chatHeader,
	singlePaneChat,
} from './shared.tsx'
import type { ChatSession } from './session.ts'
import { ThreadFeed } from './thread-feed.ts'
import type { RecordingRenderer } from './transcript.tsx'

export function ThreadPanel({
	ref,
	id,
	target,
	session,
	snapshot,
	onClose,
	renderRecording,
	onTargetChange,
}: {
	ref: Ref<() => void>
	id: number
	// An omitted target opens the latest reply. null cancels a lookup in place.
	target?: number | null
	session: ChatSession
	snapshot: ChatSnapshot
	onClose: () => void
	renderRecording?: RecordingRenderer
	onTargetChange: (sequence: number | null) => void
}) {
	const panel = useRef<HTMLDivElement>(null)
	useLayoutMeasure(() => {
		const opener = document.activeElement
		panel.current?.focus({ preventScroll: true })
		return () => {
			if (
				opener instanceof HTMLElement &&
				panel.current?.contains(document.activeElement)
			) {
				requestAnimationFrame(() => {
					if (document.activeElement === document.body)
						opener.focus({ preventScroll: true })
				})
			}
		}
	}, [])
	const [feed] = useState(() => new ThreadFeed(session, id))
	const [producer, setProducer] = useState<string>()
	const [browsing, setBrowsing] = useState<MediaPart>()
	const {
		root: loaded,
		messages,
		earlier,
		pending,
		hasMore,
		failed,
		transcripts,
	} = useSyncExternalStore(feed.subscribe, feed.read, feed.read)
	// Render the known root and composer immediately while fetching replies.
	const local =
		!loaded && pending
			? snapshot.events.find((event) => event.sequence === id)
			: undefined
	const root = loaded ?? (local?.type === 'message' ? local : undefined)
	useResourceLifetime(() => feed.connect(), [feed])
	useExternalInstanceSync(() => {
		if (target !== null) feed.open(target)
	}, [feed, target])
	const composer = useRef<ComposerHandle>(null)
	const list = useRef<HTMLDivElement>(null)
	const content = useRef<HTMLDivElement>(null)
	const anchor = useRef<ReturnType<typeof historyAnchor> | null>(null)
	const pinnedAt = useRef<number | null>(0)
	const viewHeight = useRef(0)
	const focused = useRef<{ item: HTMLElement; top: number } | null>(null)
	const first = messages[0]?.sequence
	const last = messages.at(-1)?.sequence
	const ready =
		target &&
		(earlier?.sequence === target ||
			messages.some((m) => m.sequence === target))
	useImperativeHandle(
		ref,
		() => () => {
			// Even after a failed lookup, a live reply can still satisfy the target.
			if (target && !ready) {
				// Loading the rest of the thread must not pull a reader away
				// from the root after they have chosen a room message.
				if (!loaded) pinnedAt.current = null
				feed.cancelTarget()
				onTargetChange(null)
			}
		},
		[feed, target, ready, loaded, onTargetChange],
	)
	const { room, self, paused } = snapshot
	const available = room.actions.includes('read_stream') ? transcripts : []
	const held = room.actions.includes('read_stream') ? browsing : undefined
	const selected = available.find(
		(part) => part.streamId === (held?.streamId ?? producer),
	)
	const caption = selected ?? held ?? available.at(-1)
	const drop = useComposerDrop(
		composer,
		!!root &&
			!paused &&
			room.actions.includes('upload') &&
			room.actions.includes('thread'),
	)
	const outgoing = session.outgoing(id)
	const replyCount =
		(root?.threadCount ?? 0) + outgoing.filter((item) => !item.error).length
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
		revealMessage(scroller, item, 'end')
		if (anchor.current) anchor.current = historyAnchor(scroller, first, item)
		focused.current = { item, top: scroller.scrollTop }
		pinnedAt.current = null
	}
	// Previews and recordings often acquire their dimensions after the message.
	// Keep the latest decision in view unless the reader scrolled back.
	useLayoutMeasure(() => {
		const scroller = list.current
		const inner = content.current
		if (!scroller || !inner) return
		return observeChatLayout(scroller, inner, () => {
			viewHeight.current = scroller.clientHeight
			if (anchor.current) return
			if (focused.current?.item.isConnected) reveal(focused.current.item)
			else if (pinnedAt.current !== null) end()
		})
	}, [root?.sequence])
	useLayoutMeasure(() => {
		if (anchor.current && first !== anchor.current.first) {
			anchor.current.restore()
			anchor.current = null
			// Our own scroll event must not cancel tracking for late previews.
			if (focused.current && list.current)
				focused.current.top = list.current.scrollTop
		} else if (pinnedAt.current !== null) end()
	}, [first, last, root?.sequence])
	useLayoutMeasure(() => {
		// A failed or empty page can finish without changing the first reply.
		if (!pending) anchor.current = null
	}, [pending])
	useLayoutMeasure(() => {
		anchor.current = null
		if (target === null) return
		focused.current = null
		if (!target) return end()
		if (ready) open(target)
	}, [target, ready])

	function older() {
		focused.current = null
		const node = list.current
		if (first && node) anchor.current = historyAnchor(node, first)
		void feed.load()
	}
	function open(sequence: number) {
		const node = list.current?.querySelector<HTMLElement>(
			'#thread-message-' + sequence,
		)
		// Changing the target cancels an outstanding lookup, even when this
		// quote is already loaded. Otherwise the older response steals focus.
		if (!node || (target && !ready && target !== sequence)) {
			if (target !== sequence) feed.cancelTarget()
			return onTargetChange(sequence)
		}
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
				time={threadTime(item.at, original ? undefined : root?.at)}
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

	// Keep the same keyed message mounted and focused when an older page
	// catches up to a reply that was fetched separately.
	const replies = messages.map((message) => renderMessage(message))
	if (earlier) {
		replies.unshift(
			renderMessage(earlier),
			<p
				key="recent-replies"
				css={{
					...muted,
					marginInline: spacing.md,
					paddingBlock: spacing.sm,
					borderTop: '1px solid ' + colors.borderSubtle,
				}}
			>
				Recent replies
			</p>,
		)
	}

	const panelContent = (
		<MentionProvider snapshot={snapshot} composer={composer} thread>
			{/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape belongs to this non-modal dialog only while focus is inside. */}
			<div
				ref={panel}
				{...drop.handlers}
				role="dialog"
				aria-label="Thread"
				tabIndex={-1}
				onKeyDown={(event) => {
					if (
						event.key === 'Escape' &&
						!event.defaultPrevented &&
						!event.nativeEvent.isComposing &&
						event.currentTarget.contains(event.target as Node)
					) {
						event.stopPropagation()
						onClose()
					}
				}}
				css={{
					position: 'relative',
					display: 'flex',
					flexDirection: 'column',
					minHeight: 0,
					minWidth: 0,
					boxSizing: 'border-box',
					flex: '0 0 var(--chat-thread, min(36cqw, 32rem))',
					background: colors.surface,
					borderInlineStart: '1px solid ' + colors.borderSubtle,
					[singlePaneChat]: { flex: '0 0 100cqw', borderInlineStart: 0 },
					containerName: 'chat composer',
					containerType: 'inline-size',
					color: colors.text,
				}}
			>
				<Inline
					as="header"
					wrap={false}
					css={{
						...chatHeader,
						paddingBlock: spacing.xs,
						paddingInlineEnd: spacing.xs,
					}}
				>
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
						css={{ width: 44, height: 44, flexShrink: 0 }}
						variant="ghost"
						iconOnly
						onClick={onClose}
					>
						{renderIcon('close', { size: '20px' })}
					</Button>
				</Inline>
				{root && room.actions.includes('thread') ? (
					<a href="#chat-thread-composer" css={visuallyHiddenUntilFocusedCss}>
						Skip to reply field
					</a>
				) : null}
				<div
					ref={list}
					data-chat-scroller=""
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
						anchor.current?.onScroll()
						focused.current = null
						pinnedAt.current = bottomPosition(node)
					}}
				>
					{root ? (
						<div ref={content}>
							<div
								css={{
									// The hover toolbar straddles the first message's top edge.
									paddingBlockStart: 'max(18px, ' + spacing.md + ')',
									paddingBlockEnd: spacing.sm,
									background: colors.background,
								}}
							>
								{root.type === 'message' ? (
									renderMessage(root, true)
								) : (
									<div css={{ padding: spacing.md }}>
										{available.length > 1 ? (
											<Select
												aria-label="Transcript source"
												value={selected?.streamId ?? ''}
												onChange={(event) => {
													setBrowsing(undefined)
													setProducer(event.currentTarget.value)
												}}
											>
												<option value="">Follow latest transcript</option>
												{available.map((part) => (
													<option key={part.streamId} value={part.streamId}>
														{part.title ?? part.actor.name} ·{' '}
														{part.streamId.slice(0, 8)}
													</option>
												))}
											</Select>
										) : null}
										<TranscriptBrowsing value={setBrowsing}>
											{renderRecording?.(
												caption?.streamId === root.streamId
													? { ...caption, interrupted: root.interrupted }
													: root,
												room,
												caption?.sourceStreamId === root.streamId
													? caption
													: undefined,
											) ??
												root.title ??
												'Context stream'}
										</TranscriptBrowsing>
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
									{replyCount === 0
										? 'No replies yet'
										: replyCount === 1
											? '1 reply'
											: replyCount + ' replies'}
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
								{replies}
								{outgoing.map((item) => (
									<OutgoingMessage
										onOpen={open}
										onEditRejected={(item) =>
											composer.current?.editRejected(item)
										}
										key={item.id}
										item={item}
										session={session}
										snapshot={snapshot}
										rootAt={root?.at}
									/>
								))}
							</div>
							{!pending &&
							!messages.length &&
							!outgoing.length &&
							room.actions.includes('thread') &&
							!paused ? (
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
						threadMessages={messages}
						focusOnOpen={target === undefined}
						ref={composer}
						snapshot={snapshot}
						session={session}
						threadId={id}
						onSent={end}
					/>
				) : null}
				{drop.overlay}
			</div>
		</MentionProvider>
	)
	return (
		<MediaGallery
			room={room}
			files={[root, earlier, ...messages].flatMap((item) =>
				item?.type === 'message' ? item.attachments : [],
			)}
		>
			{panelContent}
		</MediaGallery>
	)
}
