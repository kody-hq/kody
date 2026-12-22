/** @jsxImportSource @emotion/react */
import { useCallback, useState, type ReactNode } from 'react'
import { Button } from '../components/button.tsx'
import { Dialog } from '../components/dialog.tsx'
import { renderIcon } from '../components/icon.tsx'
import { Inline, Stack } from '../components/layout.tsx'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { useResourceLifetime } from '../lib/primitives.ts'
import { readChat } from '#start/server/chat'
import type { ChatRoomSummary, ChatSnapshot } from '#universal/kody-chat.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { Conversation } from './chat/conversation.tsx'
import { ConversationList, RoomDialog } from './chat/rooms.tsx'
import { performChatAction } from './chat/session.ts'
import {
	ChatEmpty,
	ChatError,
	narrowChat,
	useChatTask,
} from './chat/shared.tsx'
import type { RecordingRenderer } from './chat/transcript.tsx'

type ChatPageProps = {
	orgSlug: string
	roomId?: string
	focus?: string
	canCreate?: boolean
	initialRooms: Array<ChatRoomSummary>
	initialSnapshot: ChatSnapshot | null
	selectRoom: (roomId: string | undefined) => void
	liveControls?: (snapshot: ChatSnapshot) => ReactNode
	renderRecording?: RecordingRenderer
}

export function ChatPage(props: ChatPageProps) {
	return <ChatWorkspace key={props.orgSlug} {...props} />
}

function ChatWorkspace({
	orgSlug,
	roomId,
	focus,
	canCreate = true,
	initialRooms,
	initialSnapshot,
	selectRoom,
	liveControls,
	renderRecording,
}: ChatPageProps) {
	const [listing, setListing] = useState({ initialRooms, rooms: initialRooms })
	const [showRooms, setShowRooms] = useState(false)
	const [creating, setCreating] = useState<ChatRoomSummary['kind'] | null>(null)
	if (initialRooms !== listing.initialRooms)
		setListing({ initialRooms, rooms: initialRooms })
	const room = roomId ?? initialSnapshot?.room.id
	const snapshot =
		initialSnapshot?.room.id === room &&
		initialSnapshot?.room.orgSlug === orgSlug
			? initialSnapshot
			: null
	const unreadChanged = useCallback((id: string, unreadCount: number) => {
		setListing((current) => {
			if (
				!current.rooms.some(
					(item) => item.id === id && item.unreadCount !== unreadCount,
				)
			)
				return current
			return {
				...current,
				rooms: current.rooms.map((item) =>
					item.id === id ? { ...item, unreadCount } : item,
				),
			}
		})
	}, [])
	const navigation = {
		canCreate,
		orgSlug,
		rooms: listing.rooms,
		roomId: room,
		onRefresh: (rooms: Array<ChatRoomSummary>) =>
			setListing({ initialRooms, rooms }),
		onCreate: (kind: ChatRoomSummary['kind']) => {
			setShowRooms(false)
			setCreating(kind)
		},
		onSelect: (id: string) => {
			setShowRooms(false)
			selectRoom(id)
		},
	}
	const showConversations = () => setShowRooms(true)
	const hasRooms = listing.rooms.length > 0
	return (
		<section
			aria-label="Kody Chat"
			css={{
				containerName: 'chat',
				containerType: 'inline-size',
				isolation: 'isolate',
				position: 'relative',
				width: '100%',
				minWidth: 0,
				minHeight: 0,
				height: 'calc(100dvh - var(--desktop-toolbar-height, 0px))',
				// The workspace grid already subtracts mobile navigation and desktop chrome.
				'[data-workspace-panel]:not(:has(> [data-guest-banner])) > &': {
					position: 'absolute',
					inset: 0,
					height: 'auto',
				},
				display: 'flex',
				background: colors.surface,
				color: colors.text,
				overflow: 'hidden',
			}}
		>
			{hasRooms || room ? (
				<div
					css={{
						width: 'clamp(12rem, 20%, 16rem)',
						minWidth: 0,
						flexShrink: 0,
						background: colors.background,
						borderInlineEnd: `1px solid ${colors.borderSubtle}`,
						[narrowChat]:
							room || !hasRooms
								? { display: 'none' }
								: { width: '100%', border: 0 },
					}}
				>
					<ConversationList {...navigation} />
				</div>
			) : null}
			{room ? (
				<Room
					key={room}
					orgSlug={orgSlug}
					roomId={room}
					focus={focus}
					snapshot={snapshot}
					onShowRooms={showConversations}
					onExit={(deleted) => {
						setListing((current) => ({
							...current,
							rooms: deleted
								? current.rooms.filter((item) => item.id !== room)
								: current.rooms.map((item) =>
										item.id === room ? { ...item, unreadCount: 0 } : item,
									),
						}))
						selectRoom(undefined)
					}}
					onUnread={unreadChanged}
					liveControls={liveControls}
					renderRecording={renderRecording}
				/>
			) : (
				<div
					css={{
						display: 'flex',
						flex: 1,
						minWidth: 0,
						overflowY: 'auto',
						[narrowChat]: hasRooms ? { display: 'none' } : {},
					}}
				>
					<ChatEmpty
						pageTitle
						title={
							hasRooms ? 'Pick a conversation' : 'Chat with people and agents'
						}
						icon={renderIcon('message', { size: '1.8rem' })}
						actions={
							!hasRooms && canCreate ? (
								<>
									<Button onClick={() => setCreating('room')}>
										{renderIcon('plus')}Create room
									</Button>
									<Button
										variant="secondary"
										onClick={() => setCreating('direct')}
									>
										New direct message
									</Button>
								</>
							) : null
						}
					>
						{hasRooms
							? 'Choose a room or a direct message to see the latest updates.'
							: canCreate
								? 'Create a room for shared work, or start a direct message with another Kody user.'
								: 'When someone shares a room with you, it will appear here.'}
					</ChatEmpty>
				</div>
			)}
			{!import.meta.env.SSR && showRooms ? (
				<Dialog
					open
					onClose={() => setShowRooms(false)}
					aria-label="Conversations"
					placement="side"
					dismissOnOutsideClick
					flush
				>
					<ConversationList
						{...navigation}
						onClose={() => setShowRooms(false)}
					/>
				</Dialog>
			) : null}
			{!import.meta.env.SSR && creating ? (
				<RoomDialog
					orgSlug={orgSlug}
					kind={creating}
					onClose={() => setCreating(null)}
					onCreated={(created) => {
						setCreating(null)
						setListing((current) => ({
							...current,
							rooms: [
								created,
								...current.rooms.filter((item) => item.id !== created.id),
							],
						}))
						selectRoom(created.id)
					}}
				/>
			) : null}
		</section>
	)
}

function Room({
	orgSlug,
	roomId,
	snapshot,
	...props
}: {
	orgSlug: string
	roomId: string
	snapshot: ChatSnapshot | null
	onShowRooms: () => void
	onExit: (deleted: boolean) => void
	onUnread: (id: string, unreadCount: number) => void
} & Pick<ChatPageProps, 'liveControls' | 'renderRecording' | 'focus'>) {
	const [loaded, setLoaded] = useState<ChatSnapshot | null>(null)
	const [failed, setFailed] = useState(false)
	const task = useChatTask()
	useResourceLifetime(() => {
		let current = true
		if (!snapshot) {
			void readChat({ data: { orgSlug, room_id: roomId } }).then(
				(data: ChatSnapshot) => {
					if (current) setLoaded(data)
				},
				() => {
					if (current) setFailed(true)
				},
			)
		}
		return () => {
			current = false
		}
	}, [orgSlug, roomId, snapshot])
	const initial = snapshot ?? loaded
	if (initial)
		return <Conversation key={initial.self.id} initial={initial} {...props} />
	return (
		<Stack align="center" css={{ margin: 'auto', padding: spacing.md }}>
			{failed ? (
				<>
					<ChatError
						message={
							task.error ??
							'Couldn’t open the room. Check the invitation or try joining again.'
						}
					/>
					<Inline>
						<Button variant="secondary" onClick={props.onShowRooms}>
							Conversations
						</Button>
						<Button
							pending={task.pending}
							pendingLabel="Joining…"
							onClick={() =>
								void task.run(async () => {
									await performChatAction(orgSlug, {
										type: 'join',
										room_id: roomId,
									})
									setLoaded(
										await readChat({ data: { orgSlug, room_id: roomId } }),
									)
								})
							}
						>
							Join room
						</Button>
					</Inline>
				</>
			) : (
				<LoadingIndicator label="Opening conversation" />
			)}
		</Stack>
	)
}
