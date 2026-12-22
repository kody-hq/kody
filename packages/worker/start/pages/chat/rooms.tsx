/** @jsxImportSource @emotion/react */
import { useState } from 'react'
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
import { listChat } from '#start/server/chat'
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
	orgSlug,
	rooms,
	roomId,
	canCreate,
	canDirect,
	onRefresh,
	onCreate,
	onSelect,
	onClose,
}: {
	orgSlug: string
	rooms: Array<ChatRoomSummary>
	roomId?: string
	canCreate: boolean
	canDirect: boolean
	onRefresh: (rooms: Array<ChatRoomSummary>) => void
	onCreate: (kind: Kind) => void
	onSelect: (id: string) => void
	onClose?: () => void
}) {
	const [filter, setFilter] = useState('')
	const task = useChatTask()
	const query = filter.trim().toLowerCase()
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
			<Inline justify="between" wrap={false} css={chatHeader}>
				<Inline gap="sm" css={{ rowGap: spacing.xs }}>
					<span css={{ display: 'flex', color: colors.primaryText }}>
						{renderIcon('message', { size: '1.15rem' })}
					</span>
					<h2 css={heading}>Chat</h2>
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
								onRefresh((await listChat({ data: { orgSlug } })).rooms),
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
			<Stack
				gap="lg"
				css={{
					padding: `${spacing.md} ${spacing.sm}`,
					overflowY: 'auto',
					overscrollBehavior: 'contain',
				}}
			>
				{task.error ? (
					<ChatError message={task.error} dismiss={() => task.setError(null)} />
				) : null}
				{rooms.length > 6 || filter ? (
					<Input
						type="search"
						size="sm"
						aria-label="Filter conversations"
						placeholder="Filter conversations"
						value={filter}
						onChange={(event) => setFilter(event.currentTarget.value)}
					/>
				) : null}
				{(['room', 'direct'] as const).map((kind) => {
					const direct = kind === 'direct'
					const label = direct ? 'New direct message' : 'Create room'
					const group = rooms.filter(
						(room) =>
							room.kind === kind &&
							`${room.name} @${room.orgSlug}`.toLowerCase().includes(query),
					)
					return (
						<Stack as="section" key={kind} gap="xs">
							<Inline
								justify="between"
								wrap={false}
								css={{ paddingInlineStart: spacing.sm }}
							>
								<h3
									css={{
										...heading,
										color: colors.textMuted,
										fontSize: typography.fontSize.sm,
									}}
								>
									{direct ? 'Direct messages' : 'Rooms'}
								</h3>
								{(direct ? canDirect : canCreate) ? (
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
							{group.map((room) => {
								const external = room.orgSlug !== orgSlug
								const selected = !external && room.id === roomId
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
										{room.unreadCount ? (
											<Badge
												tone="accent"
												aria-label={`${room.unreadCount} unread`}
												css={{ marginInlineStart: 'auto' }}
											>
												{room.unreadCount > 99 ? '99+' : room.unreadCount}
											</Badge>
										) : null}
									</>
								)
								const layout = {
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
								return external ? (
									<Button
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
										key={room.id}
										variant="ghost"
										css={layout}
										aria-current={selected ? 'page' : undefined}
										title={room.name}
										onClick={() => onSelect(room.id)}
									>
										{content}
									</Button>
								)
							})}
							{!group.length ? (
								<p
									css={{
										...muted,
										paddingInline: spacing.sm,
										fontSize: '0.8125rem',
									}}
								>
									{query
										? 'No matches'
										: direct
											? 'No direct messages yet'
											: 'No rooms yet'}
								</p>
							) : null}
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
					? 'Start a conversation with another Kody user.'
					: 'Give people and their agents a place to work together.'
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
