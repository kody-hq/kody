/** @jsxImportSource @emotion/react */
import { useListState } from './record-navigation.tsx'
import { useInMobileApp } from '../use-in-mobile-app.ts'
import { showAlerts } from '../mobile-alerts.ts'
import { performChatAction } from './chat/session.ts'
import { toast } from '#client/toast.ts'
import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Badge } from '../components/badge.tsx'
import { Button } from '../components/button.tsx'
import { renderIcon } from '../components/icon.tsx'
import { Input } from '../components/input.tsx'
import { Inline, Stack } from '../components/layout.tsx'
import {
	Menu,
	MenuContent,
	MenuGroup,
	MenuItem,
	MenuTrigger,
} from '../components/menu.tsx'
import { SiteLink } from '../components/site-link.tsx'
import { useHydrated } from '../components/use-hydrated.ts'
import { UserAvatar } from '../components/user-avatar.tsx'
import type {
	ChatInboxData,
	ChatInboxRoom,
	ChatInboxWorkspace,
} from '#universal/chat-inbox.ts'
import type { ChatRoomSummary } from '#universal/kody-chat.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { MobilePushPrompt } from '../components/mobile-push-prompt.tsx'
import { MoveButtons, ReorderButton, useRoomOrder } from './chat/room-order.tsx'
import { RoomDialog } from './chat/rooms.tsx'
import {
	ChatEmpty,
	chatIcon,
	clipped,
	handle,
	muted,
	useChatTask,
} from './chat/shared.tsx'

type Creating = { orgSlug: string; kind: ChatRoomSummary['kind'] }

/** Today shows a time, this week a day, anything older a date. */
function shortTime(iso: string, now = new Date()) {
	const at = new Date(iso)
	if (at.toDateString() === now.toDateString())
		return at.toLocaleTimeString(undefined, {
			hour: 'numeric',
			minute: '2-digit',
		})
	const days = (now.valueOf() - at.valueOf()) / 86_400_000
	return days < 6
		? at.toLocaleDateString(undefined, { weekday: 'short' })
		: at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function InboxTitle() {
	return (
		<h1
			css={{
				margin: 0,
				fontFamily: typography.fontFamilyDisplay,
				fontSize: typography.fontSize.lg,
				letterSpacing: '-0.02em',
			}}
		>
			Chats
		</h1>
	)
}

// Render the public structure only. Room names, previews, and unread counts
// must wait for the inbox loader to verify access.
export function PendingChatInbox() {
	return (
		<section
			aria-label="Chats"
			aria-busy="true"
			data-app-immersive=""
			css={{ width: '100%', maxWidth: '46rem', marginInline: 'auto' }}
		>
			<div css={{ display: 'flex', alignItems: 'center', minHeight: 44 }}>
				<InboxTitle />
			</div>
			{[0, 1, 2, 3].map((row) => (
				<div
					key={row}
					aria-hidden="true"
					css={{
						display: 'flex',
						alignItems: 'center',
						gap: spacing.md,
						minHeight: 68,
						paddingInline: spacing.sm,
					}}
				>
					<span
						css={{
							width: 44,
							height: 44,
							borderRadius: radius.full,
							background: colors.borderSubtle,
						}}
					/>
					<span
						css={{
							width: row % 2 ? '42%' : '55%',
							height: 12,
							borderRadius: radius.md,
							background: colors.borderSubtle,
						}}
					/>
				</div>
			))}
		</section>
	)
}

export function ChatInboxPage({
	orderKey = null,
	inbox,
	refresh,
}: {
	orderKey?: string | null
	inbox: ChatInboxData
	refresh: () => Promise<void>
}) {
	const native = useInMobileApp()
	const [filter, setFilter] = useListState('chat-filter', '')
	const [creating, setCreating] = useState<Creating | null>(null)
	const navigate = useNavigate()
	const task = useChatTask()
	const query = filter.trim().toLowerCase()
	const order = useRoomOrder(orderKey, inbox.rooms)
	const [editing, setEditing] = useState(false)
	const reorderable = !query && inbox.rooms.length > 1
	const rooms = order.rooms.filter((room) =>
		`${room.name} @${room.orgSlug}`.toLowerCase().includes(query),
	)
	const manyWorkspaces = inbox.workspaces.length > 1
	const create = (
		<NewConversation workspaces={inbox.workspaces} onCreate={setCreating} />
	)
	return (
		<section
			aria-label="Chats"
			data-app-immersive=""
			css={{ width: '100%', maxWidth: '46rem', marginInline: 'auto' }}
		>
			<Inline justify="between" wrap={false}>
				<InboxTitle />
				<Inline gap="xs" wrap={false}>
					{native ? (
						<Button
							variant="ghost"
							iconOnly
							aria-label="Recent alerts"
							onClick={() => showAlerts()}
						>
							{chatIcon('bell')}
						</Button>
					) : null}
					<Button
						iconOnly
						variant="ghost"
						aria-label="Refresh"
						pending={task.pending}
						onClick={() => void task.run(refresh)}
					>
						{renderIcon('refresh', { size: '18px' })}
					</Button>
					{reorderable ? (
						<ReorderButton
							label="Reorder conversations"
							active={editing}
							toggle={() => setEditing(!editing)}
						/>
					) : null}
					{create}
				</Inline>
			</Inline>
			<MobilePushPrompt />
			{inbox.rooms.length > 6 || filter ? (
				<Input
					type="search"
					aria-label="Search conversations"
					placeholder="Search"
					value={filter}
					onChange={(event) => setFilter(event.currentTarget.value)}
					css={{ marginTop: spacing.sm }}
				/>
			) : null}
			{rooms.length ? (
				<ul
					css={{
						listStyle: 'none',
						padding: 0,
						margin: `${spacing.sm} calc(-1 * ${spacing.sm}) 0`,
					}}
				>
					{rooms.map((room, index) => (
						<li
							key={room.orgSlug + room.id}
							{...(reorderable && editing ? order.dragProps(index) : {})}
							css={{
								display: 'grid',
								gridTemplateColumns: 'minmax(0,1fr) auto',
								alignItems: 'center',
							}}
						>
							<RoomRow room={room} showWorkspace={manyWorkspaces} />
							{!import.meta.env.SSR && editing && reorderable ? (
								<MoveButtons order={order} index={index} />
							) : !import.meta.env.SSR &&
							  native &&
							  room.notificationMode &&
							  room.actions.includes('subscribe') ? (
								<RoomActions room={room} refresh={refresh} />
							) : null}
						</li>
					))}
				</ul>
			) : query ? (
				<p css={{ ...muted, paddingBlock: spacing.lg }}>
					No conversations match “{filter.trim()}”.
				</p>
			) : (
				<div css={{ display: 'flex', minHeight: '55dvh' }}>
					<ChatEmpty
						title="No conversations yet"
						icon={renderIcon('message', { size: '1.8rem' })}
					>
						Start a room for people and agents, or message someone directly.
					</ChatEmpty>
				</div>
			)}
			{!import.meta.env.SSR && creating ? (
				<RoomDialog
					{...creating}
					onClose={() => setCreating(null)}
					onCreated={(room) => void navigate({ href: room.href })}
				/>
			) : null}
		</section>
	)
}

function RoomRow({
	room,
	showWorkspace,
}: {
	room: ChatInboxRoom
	showWorkspace: boolean
}) {
	const hydrated = useHydrated()
	const { latest, unreadCount = 0 } = room
	const at = latest?.at ?? room.createdAt
	return (
		<SiteLink
			href={room.href}
			css={{
				display: 'grid',
				gridTemplateColumns: 'auto minmax(0, 1fr) auto',
				alignItems: 'center',
				columnGap: spacing.md,
				minHeight: 68,
				boxSizing: 'border-box',
				padding: spacing.sm,
				borderRadius: radius.lg,
				color: colors.text,
				textDecoration: 'none',
				'&:active': { background: colors.primarySoftest },
				'@media (hover: hover)': {
					'&:hover': { background: colors.primarySoftest },
				},
			}}
		>
			{room.kind === 'direct' ? (
				<UserAvatar
					displayName={room.name.replace(/^@/, '')}
					avatarUrl={null}
					size={44}
					variant="well"
				/>
			) : (
				<span
					css={{
						display: 'grid',
						placeItems: 'center',
						width: 44,
						height: 44,
						borderRadius: radius.lg,
						color: colors.primaryText,
						background: colors.primarySoft,
					}}
				>
					{chatIcon('hash', 20)}
				</span>
			)}
			<Stack gap="xs" css={{ rowGap: 2 }}>
				<span css={{ display: 'flex', gap: spacing.xs, minWidth: 0 }}>
					<strong
						css={{
							...clipped,
							fontSize: typography.fontSize.base,
							fontWeight: unreadCount ? 750 : 600,
						}}
					>
						<bdi>{room.name}</bdi>
					</strong>
					{showWorkspace ? (
						<span css={{ ...clipped, ...muted, flexShrink: 2 }}>
							{handle(room.orgSlug)}
						</span>
					) : null}
				</span>
				<span
					css={{
						...muted,
						...clipped,
						color: unreadCount ? colors.text : colors.textMuted,
					}}
				>
					{latest ? (
						<>
							{latest.mine ? (
								'You: '
							) : room.kind === 'room' ? (
								<>
									<bdi>{latest.author}</bdi>:{' '}
								</>
							) : null}
							<bdi>{latest.text}</bdi>
						</>
					) : room.unreadCount === undefined ? null : (
						'No messages yet'
					)}
				</span>
			</Stack>
			<Stack gap="xs" css={{ justifyItems: 'end', alignSelf: 'start' }}>
				<time
					dateTime={at}
					css={{ ...muted, fontSize: typography.fontSize.xs, lineHeight: 1.9 }}
				>
					{hydrated ? shortTime(at) : at.slice(0, 10)}
				</time>
				{unreadCount ? (
					<Badge tone="accent" aria-label={`${unreadCount} unread`}>
						{unreadCount > 99 ? '99+' : unreadCount}
					</Badge>
				) : null}
			</Stack>
		</SiteLink>
	)
}

function NewConversation({
	workspaces,
	onCreate,
}: {
	workspaces: Array<ChatInboxWorkspace>
	onCreate: (creating: Creating) => void
}) {
	const open = workspaces.filter((item) => item.canCreate || item.canDirect)
	if (!open.length) return null
	return (
		<Menu>
			<MenuTrigger
				render={
					<Button
						iconOnly
						variant="primary"
						aria-label="New conversation"
						title="New conversation"
					/>
				}
			>
				{renderIcon('plus', { size: '18px' })}
			</MenuTrigger>
			<MenuContent align="end" aria-label="New conversation">
				{open.map(({ slug, canCreate, canDirect }) => (
					<MenuGroup key={slug} label={handle(slug)}>
						{canCreate ? (
							<MenuItem
								onClick={() => onCreate({ orgSlug: slug, kind: 'room' })}
							>
								{chatIcon('hash', 16)} New room
							</MenuItem>
						) : null}
						{canDirect ? (
							<MenuItem
								onClick={() => onCreate({ orgSlug: slug, kind: 'direct' })}
							>
								{renderIcon('user', { size: '16px' })} New direct message
							</MenuItem>
						) : null}
					</MenuGroup>
				))}
			</MenuContent>
		</Menu>
	)
}

function RoomActions({
	room,
	refresh,
}: {
	room: ChatInboxRoom
	refresh: () => Promise<void>
}) {
	const [busy, setBusy] = useState(false)
	async function update(mode: 'all' | 'muted' | 'mentions' | 'read') {
		if (busy) return
		setBusy(true)
		try {
			if (mode === 'read') {
				if (room.cursor === undefined) return
				await performChatAction(room.orgSlug, {
					type: 'seen',
					room_id: room.id,
					sequence: room.cursor,
				})
			} else
				await performChatAction(room.orgSlug, {
					type: 'subscribe',
					room_id: room.id,
					mode,
				})
			await refresh()
		} catch (error) {
			toast.error(
				error instanceof Error
					? error.message
					: 'Couldn’t update this conversation.',
			)
		} finally {
			setBusy(false)
		}
	}
	return (
		<Menu>
			<MenuTrigger
				render={
					<Button
						variant="ghost"
						iconOnly
						aria-label={'Manage ' + room.name}
						disabled={busy}
						css={{ minWidth: 44, minHeight: 44 }}
					/>
				}
			>
				{room.notificationMode === 'muted'
					? chatIcon('bellOff')
					: renderIcon('dots-horizontal')}
			</MenuTrigger>
			<MenuContent align="end" aria-label={room.name}>
				{room.unreadCount && room.cursor !== undefined ? (
					<MenuItem onClick={() => void update('read')}>Mark as read</MenuItem>
				) : null}
				<MenuGroup label="Notifications">
					{(['all', 'mentions', 'muted'] as const).map((mode) => (
						<MenuItem key={mode} onClick={() => void update(mode)}>
							{mode === 'all'
								? 'All messages'
								: mode === 'mentions'
									? 'Mentions and DMs'
									: 'Mute conversation'}
							{room.notificationMode === mode ? renderIcon('check') : null}
						</MenuItem>
					))}
				</MenuGroup>
			</MenuContent>
		</Menu>
	)
}
