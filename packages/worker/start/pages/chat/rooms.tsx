/** @jsxImportSource @emotion/react */
import { useRef, useState } from 'react'
import { useLayoutMeasure } from '../../lib/primitives.ts'
import { Badge } from '../../components/badge.tsx'
import { Button } from '../../components/button.tsx'
import { Dialog, DialogActions } from '../../components/dialog.tsx'
import { Field } from '../../components/field.tsx'
import { renderIcon } from '../../components/icon.tsx'
import { Input } from '../../components/input.tsx'
import { Inline, Stack, stackCss } from '../../components/layout.tsx'
import { UserAvatar } from '../../components/user-avatar.tsx'
import type { ChatRoomSummary } from '#universal/kody-chat.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { workspaceBadgeLimit } from '#universal/chat-order.ts'
import { listChat } from '#start/server/chat'
import { MoveButtons, ReorderButton, type useRoomOrder } from './room-order.tsx'
import { performChatAction } from './session.ts'
import {
	ChatError,
	chatHeader,
	chatIcon,
	clipped,
	handle,
	heading,
	muted,
	useChatTask,
} from './shared.tsx'

type Kind = ChatRoomSummary['kind']

export function ConversationList({
	order,
	orgSlug,
	rooms,
	hasDraft,
	roomId,
	canCreate,
	canDirect,
	onRefresh,
	onCreate,
	onSelect,
	onClose,
}: {
	order: ReturnType<typeof useRoomOrder>
	orgSlug: string
	rooms: Array<ChatRoomSummary>
	hasDraft: (room: ChatRoomSummary) => boolean
	roomId?: string
	canCreate: boolean
	canDirect: boolean
	onRefresh: (rooms: Array<ChatRoomSummary>) => void
	onCreate: (kind: Kind) => void
	onSelect: (id: string) => void
	onClose?: () => void
}) {
	const [editing, setEditing] = useState(false)
	const [onlyUnread, setOnlyUnread] = useState(false)
	const unread = rooms.filter((room) => room.unreadCount)
	const [filter, setFilter] = useState('')
	const [collapsed, setCollapsed] = useState<Partial<Record<Kind, boolean>>>({})
	const list = useRef<HTMLDivElement>(null)
	const standalone = !roomId && !onClose
	const Heading = standalone ? 'h1' : 'h2'
	const task = useChatTask()
	const query = filter.trim().toLowerCase()
	// Reveal the current room when opening the drawer or finishing a search.
	// Directory refreshes must not pull the list back while someone browses.
	useLayoutMeasure(() => {
		if (query) return
		list.current
			?.querySelector('[aria-current="page"]')
			?.scrollIntoView({ block: 'nearest' })
	}, [roomId, query])
	const matches = (onlyUnread ? unread : rooms).filter((room) =>
		`${room.name} @${room.orgSlug}`.toLowerCase().includes(query),
	)
	return (
		<nav
			aria-label="Conversations"
			css={{
				display: 'flex',
				flexDirection: 'column',
				height: '100%',
				minHeight: 0,
			}}
		>
			<Inline
				justify="between"
				wrap={false}
				css={{ ...chatHeader, paddingInline: spacing.sm, gap: spacing.xs }}
			>
				<Inline gap="xs" wrap={false}>
					<Heading
						css={{ ...heading, ...(standalone ? { fontSize: '1.5rem' } : {}) }}
					>
						Chat
					</Heading>
					<Badge tone="warning">Experimental</Badge>
				</Inline>
				<Inline gap="xs" wrap={false} css={{ flexShrink: 0 }}>
					<Button
						iconOnly
						variant="ghost"
						size="xs"
						aria-label="Refresh conversations"
						title="Refresh conversations"
						pending={task.pending}
						onClick={() =>
							void task.run(async () =>
								onRefresh(
									(
										await listChat({
											data: {
												orgSlug,
												order: order.rooms
													.slice(0, workspaceBadgeLimit)
													.map((room) => room.id),
											},
										})
									).rooms,
								),
							)
						}
					>
						{renderIcon('refresh', { size: '14px' })}
					</Button>
					{onClose ? (
						<Button
							iconOnly
							variant="ghost"
							aria-label="Close conversations"
							onClick={onClose}
						>
							{renderIcon('close')}
						</Button>
					) : null}
				</Inline>
			</Inline>
			{task.error ? (
				<ChatError message={task.error} dismiss={() => task.setError(null)} />
			) : null}
			{unread.length || onlyUnread ? (
				<Inline css={{ paddingInline: spacing.sm, paddingTop: spacing.sm }}>
					<Button
						size="xs"
						variant={onlyUnread ? 'secondary' : 'ghost'}
						aria-pressed={onlyUnread}
						onClick={() => setOnlyUnread(!onlyUnread)}
					>
						Unread <Badge tone="accent">{unread.length}</Badge>
						{onlyUnread ? renderIcon('close', { size: '14px' }) : null}
					</Button>
				</Inline>
			) : null}
			{rooms.length > (standalone || onClose ? 1 : 6) || filter ? (
				<div css={{ padding: spacing.sm, paddingBottom: 0 }}>
					<Input
						type="search"
						size="sm"
						aria-label="Filter conversations"
						placeholder="Find a conversation"
						value={filter}
						onChange={(event) => setFilter(event.currentTarget.value)}
						onKeyDown={(event) => {
							if (event.nativeEvent.isComposing) return
							if (event.key === 'Escape' && filter) {
								event.preventDefault()
								event.stopPropagation()
								setFilter('')
							}
							if (event.key === 'Enter' && query) {
								event.preventDefault()
								list.current
									?.querySelector<HTMLElement>('[data-conversation]')
									?.click()
							}
						}}
					/>
				</div>
			) : null}
			<Stack
				ref={list}
				gap="md"
				css={{
					padding: spacing.sm,
					overflowY: 'auto',
					overscrollBehavior: 'contain',
				}}
			>
				{onlyUnread && !unread.length ? (
					<p role="status" css={{ ...muted, padding: spacing.sm }}>
						No unread conversations
					</p>
				) : query && !matches.length ? (
					<p role="status" css={{ ...muted, padding: spacing.sm }}>
						No matching conversations
					</p>
				) : null}
				{(['room', 'direct'] as const).map((kind) => {
					const direct = kind === 'direct'
					const label = direct ? 'New direct message' : 'Create room'
					const group = matches.filter((room) => room.kind === kind)
					const canAdd = direct ? canDirect : canCreate
					const title = direct ? 'Direct messages' : 'Rooms'
					if (!group.length)
						return !query && !onlyUnread && canAdd ? (
							<Button
								key={kind}
								variant="ghost"
								css={{
									justifyContent: 'start',
									paddingInline: spacing.sm,
									color: colors.textMuted,
								}}
								onClick={() => onCreate(kind)}
							>
								{renderIcon('plus', { size: '14px' })}
								{label}
							</Button>
						) : null
					const collapsible = !query && group.length > 1
					const folded = collapsible && collapsed[kind]
					const reorderable = !direct && collapsible && !folded && !onlyUnread
					const visible = folded
						? group.filter(
								(item) =>
									item.id === roomId || item.unreadCount || hasDraft(item),
							)
						: group
					return (
						<Stack as="section" key={kind} gap="xs">
							<Inline
								justify="between"
								wrap={false}
								css={{ paddingInlineStart: collapsible ? 0 : spacing.sm }}
							>
								<h3
									css={{
										...heading,
										color: colors.textMuted,
										fontSize: typography.fontSize.sm,
									}}
								>
									{collapsible ? (
										<Button
											variant="ghost"
											size="xs"
											aria-expanded={!folded}
											onClick={() =>
												setCollapsed((current) => ({
													...current,
													[kind]: !current[kind],
												}))
											}
											css={{
												// Match the heading of a section that cannot fold.
												color: 'inherit',
												font: 'inherit',
												letterSpacing: 'inherit',
												paddingInline: spacing.xs,
											}}
										>
											{renderIcon(folded ? 'chevron-right' : 'chevron-down', {
												size: '10px',
											})}
											{title}
										</Button>
									) : (
										title
									)}
								</h3>
								<Inline gap="xs" wrap={false}>
									{reorderable ? (
										<ReorderButton
											label="Reorder rooms"
											active={editing}
											toggle={() => setEditing(!editing)}
										/>
									) : null}
									{canAdd ? (
										<Button
											variant="ghost"
											size="xs"
											iconOnly
											aria-label={label}
											title={label}
											onClick={() => onCreate(kind)}
										>
											{renderIcon('plus', { size: '14px' })}
										</Button>
									) : null}
								</Inline>
							</Inline>
							{visible.map((room, index) => {
								const external = room.orgSlug !== orgSlug
								const selected = !external && room.id === roomId
								const draft = !external && hasDraft(room)
								const content = (
									<>
										{direct ? (
											<UserAvatar
												displayName={room.name.replace(/^@/, '')}
												avatarUrl={null}
												size={24}
												variant="well"
											/>
										) : (
											chatIcon('hash')
										)}
										<span css={{ ...clipped, textAlign: 'start' }}>
											<bdi>{room.name}</bdi>
											{external ? (
												<span
													css={{
														...clipped,
														color: colors.textMuted,
														fontSize: typography.fontSize.xs,
													}}
												>
													{handle(room.orgSlug)}
												</span>
											) : null}
										</span>
										{draft ? (
											<span
												title="Unsent draft"
												aria-hidden="true"
												css={{
													display: 'inline-flex',
													color: colors.textMuted,
													marginInlineStart: 'auto',
												}}
											>
												{renderIcon('edit', { size: '14px' })}
											</span>
										) : null}
										{room.unreadCount ? (
											<Badge
												tone="accent"
												aria-label={`${room.unreadCount} unread`}
												css={{ marginInlineStart: draft ? 0 : 'auto' }}
											>
												{room.unreadCount > 99 ? '99+' : room.unreadCount}
											</Badge>
										) : null}
									</>
								)
								const layout = {
									fontWeight: room.unreadCount || selected ? 650 : 450,
									color: room.unreadCount ? colors.text : colors.textMuted,
									width: '100%',
									minWidth: 0,
									justifyContent: 'flex-start',
									paddingInline: spacing.sm,
									gap: spacing.sm,
									'&[aria-current=page]': {
										background: colors.primarySoft,
										color: colors.primaryText,
									},
								}
								const row = external ? (
									<Button
										data-conversation=""
										key={room.id}
										href={room.href}
										variant="ghost"
										css={layout}
										title={room.name}
									>
										{content}
									</Button>
								) : (
									<Button
										data-conversation=""
										key={room.id}
										variant="ghost"
										css={layout}
										aria-current={selected ? 'page' : undefined}
										aria-description={draft ? 'Unsent draft' : undefined}
										title={room.name}
										onClick={() => {
											setFilter('')
											onSelect(room.id)
										}}
									>
										{content}
									</Button>
								)
								if (!reorderable) return row
								return (
									<div
										key={room.id}
										{...order.dragProps(index)}
										css={{
											display: 'grid',
											gridTemplateColumns: 'minmax(0,1fr) auto',
											alignItems: 'center',
										}}
									>
										{row}
										{!import.meta.env.SSR && editing ? (
											<MoveButtons order={order} index={index} />
										) : null}
									</div>
								)
							})}
						</Stack>
					)
				})}
			</Stack>
		</nav>
	)
}

export function RoomDialog({
	orgSlug,
	kind,
	onClose,
	onCreated,
}: {
	orgSlug: string
	kind: Kind
	onClose: () => void
	onCreated: (room: ChatRoomSummary) => void
}) {
	const direct = kind === 'direct'
	const [name, setName] = useState('')
	const task = useChatTask()
	return (
		<Dialog
			open
			onClose={() => {
				if (!task.pending) onClose()
			}}
			title={direct ? 'New direct message' : 'Create room'}
			description={
				direct
					? 'Only the two of you and your connected agents can take part.'
					: undefined
			}
		>
			<form
				css={stackCss()}
				onSubmit={(event) => {
					event.preventDefault()
					void task.run(async () => {
						const result = await performChatAction(orgSlug, {
							type: 'create',
							kind,
							...(direct
								? { username: name.trim(), name: handle(name.trim()) }
								: { name: name.trim() }),
						})
						if (!('room' in result))
							throw new Error(
								'Refresh the conversation list to find your new room.',
							)
						onCreated(result.room)
					})
				}}
			>
				<Field label={direct ? 'Username' : 'Room name'}>
					<Input
						required
						autoComplete="off"
						value={name}
						maxLength={direct ? 64 : 80}
						placeholder={direct ? '@username' : 'Project planning'}
						onChange={(event) => setName(event.currentTarget.value)}
					/>
				</Field>
				{task.error ? <ChatError message={task.error} /> : null}
				<DialogActions>
					<Button
						type="button"
						variant="secondary"
						disabled={task.pending}
						onClick={onClose}
					>
						Cancel
					</Button>
					<Button
						type="submit"
						pending={task.pending}
						disabled={!name.trim()}
						pendingLabel={direct ? 'Starting…' : 'Creating…'}
					>
						{direct ? 'Start conversation' : 'Create room'}
					</Button>
				</DialogActions>
			</form>
		</Dialog>
	)
}
