/** @jsxImportSource @emotion/react */
import { useCallback, useState, type ReactNode } from 'react'
import { Button } from '../components/button.tsx'
import { ExperimentOptIn } from '../components/experiment-opt-in.tsx'
import { TextLink } from '../components/text-link.tsx'
import { routes } from '#universal/routes.ts'
import { Dialog } from '../components/dialog.tsx'
import { renderIcon } from '../components/icon.tsx'
import { Inline, Stack } from '../components/layout.tsx'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { useResourceLifetime } from '../lib/primitives.ts'
import { readChat } from '#start/server/chat'
import type { ChatRoomSummary, ChatSnapshot } from '#universal/kody-chat.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { accountManagementNarrowMq } from './account-management-link-nav.tsx'
import { Conversation } from './chat/conversation.tsx'
import { ConversationList, RoomDialog } from './chat/rooms.tsx'
import {
	ChatEmpty,
	ChatError,
	narrowChat,
	useChatTask,
} from './chat/shared.tsx'
import type { RecordingRenderer } from './chat/transcript.tsx'

export function ChatExperiment() {
	return (
		<Stack
			gap="md"
			css={{ maxWidth: '34rem', margin: 'auto', padding: spacing.xl }}
		>
			<span css={{ color: colors.warningText }}>Experimental</span>
			<h1 css={{ margin: 0 }}>Kody Chat</h1>
			<p css={{ margin: 0 }}>
				Chat with people and agents, share files and follow live conversations.
				Turning on Chat lets you open rooms you have access to. It won’t invite
				an agent or turn on alerts.
			</p>
			<ExperimentOptIn experiment="chat">Turn on Kody Chat</ExperimentOptIn>
			<p css={{ margin: 0 }}>
				Read the{' '}
				<TextLink href={routes.docDetail.href({ slug: 'chat' })}>
					Chat guide
				</TextLink>{' '}
				or manage your{' '}
				<TextLink href={routes.accountExperiments.href()}>Experiments</TextLink>
				.
			</p>
		</Stack>
	)
}

type ChatPageProps = {
	orgSlug: string
	roomId?: string
	focus?: string
	canCreate: boolean
	canDirect: boolean
	initialRooms: Array<ChatRoomSummary>
	initialSnapshot: ChatSnapshot | null
	selectRoom: (roomId: string | undefined) => void
	liveControls?: (snapshot: ChatSnapshot) => ReactNode
	renderRecording?: RecordingRenderer
}

export function ChatPage(props: ChatPageProps) {
	return <ChatWorkspace key={props.orgSlug} {...props} />
}

// The keyboard can resize or pan the visible part of the page independently
// of 100dvh. Let the workspace grid allocate the space above Chat as usual.
function trackChatViewport(chat: HTMLElement | null) {
	const workspace = chat?.closest<HTMLElement>('[data-workspace-content]')
	const viewport = window.visualViewport
	if (!workspace || !viewport) return
	const update = () => {
		// During a pinch zoom, leave the page at its normal layout size.
		workspace.style.setProperty(
			'--chat-viewport-bottom',
			viewport.scale === 1 && viewport.height > 0
				? `${viewport.offsetTop + viewport.height}px`
				: null,
		)
	}
	update()
	viewport.addEventListener('resize', update)
	viewport.addEventListener('scroll', update)
	window.addEventListener('resize', update)
	return () => {
		viewport.removeEventListener('resize', update)
		viewport.removeEventListener('scroll', update)
		window.removeEventListener('resize', update)
		workspace.style.removeProperty('--chat-viewport-bottom')
	}
}

function ChatWorkspace({
	orgSlug,
	roomId,
	focus,
	canCreate,
	canDirect,
	initialRooms,
	initialSnapshot,
	selectRoom,
	liveControls,
	renderRecording,
}: ChatPageProps) {
	const [listing, setListing] = useState({ initialRooms, rooms: initialRooms })
	const [showRooms, setShowRooms] = useState(false)
	const [creating, setCreating] = useState<ChatRoomSummary['kind'] | null>(null)
	if (creating && !(creating === 'direct' ? canDirect : canCreate))
		setCreating(null)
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
		canDirect,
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
			ref={trackChatViewport}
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
				// Give the guest banner its natural height and let the room fill
				// the remaining panel without making the page grow with the log.
				'[data-workspace-panel]:has(> &)': {
					flexDirection: 'column',
					'& > [data-guest-banner]': { flexShrink: 0, marginBottom: 0 },
				},
				'[data-workspace-panel] > &': {
					height: 'auto',
					flex: '1 1 0px',
				},
				[accountManagementNarrowMq]: {
					// Focus can scroll the document. Anchor the workspace at the
					// visible bottom and allow scrolling up to navigation when the
					// keyboard and a tall draft leave too little room.
					'[data-workspace-content]:has([data-workspace-panel] > &)': {
						position: 'fixed',
						top: 'var(--desktop-toolbar-height, 0px)',
						height:
							'calc(var(--chat-viewport-bottom, 100dvh) - var(--desktop-toolbar-height, 0px))',
						display: 'flex',
						flexDirection: 'column-reverse',
						overflowY: 'auto',
						'& [data-workspace-layout]': { minHeight: '100%', flexShrink: 0 },
						// The decorative texture can extend below a short panel.
						'& [data-workspace-panel]::before': { display: 'none' },
					},
					// Leave room for the header and composer as the log grows.
					'&:has([role="log"])': { minHeight: 'min-content' },
					'& [role="log"]': { contain: 'size', minHeight: '3rem' },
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
					listedActions={listing.rooms
						.find((item) => item.id === room && item.orgSlug === orgSlug)
						?.actions.join()}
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
							!hasRooms && (canCreate || canDirect) ? (
								<>
									{canCreate ? (
										<Button onClick={() => setCreating('room')}>
											{renderIcon('plus')}Create room
										</Button>
									) : null}
									{canDirect ? (
										<Button
											variant={canCreate ? 'secondary' : 'primary'}
											onClick={() => setCreating('direct')}
										>
											New direct message
										</Button>
									) : null}
								</>
							) : null
						}
					>
						{hasRooms
							? 'Choose a room or a direct message to see the latest updates.'
							: canCreate
								? 'Create a shared space for people and agents.'
								: canDirect
									? 'Start a conversation with another Kody user.'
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
	listedActions?: string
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
							'Couldn’t open the room. Check the invitation or try again.'
						}
					/>
					<Inline>
						<Button variant="secondary" onClick={props.onShowRooms}>
							Conversations
						</Button>
						<Button
							pending={task.pending}
							pendingLabel="Opening…"
							onClick={() =>
								void task.run(async () => {
									setLoaded(
										await readChat({ data: { orgSlug, room_id: roomId } }),
									)
								})
							}
						>
							Try again
						</Button>
					</Inline>
				</>
			) : (
				<LoadingIndicator label="Opening conversation" />
			)}
		</Stack>
	)
}
