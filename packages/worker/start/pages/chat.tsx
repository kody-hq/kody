/** @jsxImportSource @emotion/react */
import { lazy, Suspense, useCallback, useState, type ReactNode } from 'react'
import {
	defaultRoomSettings,
	emptyChatLayout,
	type ChatLayout,
	type ChatSection,
	type ChatSettingsChange,
} from '#universal/chat-sections.ts'
import { saveChatSettings } from '#start/server/chat-settings'
import type { ChatEditor } from './chat/settings-model.ts'
import { Badge } from '../components/badge.tsx'
import { Button } from '../components/button.tsx'
import { ExperimentOptIn } from '../components/experiment-opt-in.tsx'
import { TextLink } from '../components/text-link.tsx'
import { routes } from '#universal/routes.ts'
import { Dialog, type DialogProps } from '../components/dialog.tsx'
import { renderIcon } from '../components/icon.tsx'
import { Inline, Stack } from '../components/layout.tsx'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { useInMobileApp } from '../use-in-mobile-app.ts'
import { useResourceLifetime } from '../lib/primitives.ts'
import type { ChatRoomSummary, ChatSnapshot } from '#universal/kody-chat.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { accountManagementNarrowMq } from './account-management-link-nav.tsx'
import { ChatFrame, ChatSplitter } from './chat/panels.tsx'
import { ChatLinkDrafts } from './chat/chat-link.tsx'
import { ChatDrafts } from './chat/drafts.ts'
import { Conversation } from './chat/conversation.tsx'
import { readChatPage } from './chat/read.ts'
import { useCollapsedSections, useRoomOrder } from './chat/room-order.tsx'
import { ConversationList, RoomDialog } from './chat/rooms.tsx'
import {
	ChatEmpty,
	ChatError,
	narrowChat,
	useChatTask,
} from './chat/shared.tsx'
import type { RecordingRenderer } from './chat/transcript.tsx'

const ChatSettings = import.meta.env.SSR
	? null
	: lazy(async () => ({
			default: (await import('./chat/settings.tsx')).ChatSettings,
		}))

export function ChatExperiment() {
	return (
		<Stack
			gap="md"
			css={{ maxWidth: '34rem', margin: 'auto', padding: spacing.xl }}
		>
			<Inline>
				<h1 css={{ margin: 0 }}>Kody Chat</h1>
				<Badge tone="warning">Experimental</Badge>
			</Inline>
			<p css={{ margin: 0 }}>
				Chat with people and agents in rooms and direct messages. Turning on
				Chat won’t invite agents or enable alerts.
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
	orderKey?: string | null
	orgSlug: string
	roomId?: string
	opening?: boolean
	focus?: string
	canCreate: boolean
	canDirect: boolean
	initialRooms: Array<ChatRoomSummary>
	initialLayout?: ChatLayout
	refreshDirectory?: () => Promise<void>
	initialSnapshot: ChatSnapshot | null
	/** Drafts that outlive this page. Without them, leaving Chat clears drafts. */
	keptDrafts?: ChatDrafts
	onDirectoryChange?: () => Promise<void>
	selectRoom: (roomId: string | undefined, leftRoom?: string) => void
	liveControls?: (snapshot: ChatSnapshot) => ReactNode
	renderRecording?: RecordingRenderer
}

export function ChatPage(props: ChatPageProps) {
	return <ChatWorkspace key={props.orgSlug} {...props} />
}

function ChatWorkspace({
	orderKey = null,
	orgSlug,
	roomId,
	opening,
	focus,
	canCreate,
	canDirect,
	initialRooms,
	initialLayout: layout = emptyChatLayout,
	refreshDirectory,
	initialSnapshot,
	keptDrafts,
	onDirectoryChange,
	selectRoom,
	liveControls,
	renderRecording,
}: ChatPageProps) {
	const [drafts] = useState(() => keptDrafts ?? new ChatDrafts())
	const inApp = useInMobileApp()
	const [listing, setListing] = useState({
		initialRooms,
		rooms: initialRooms,
	})
	const collapse = useCollapsedSections(orderKey)
	const [settings, setSettings] = useState<{
		editor: ChatEditor
		layout: ChatLayout
	} | null>(null)
	const [createSection, setCreateSection] = useState<ChatSection>()
	const [refreshError, setRefreshError] = useState(false)
	function edit(editor: ChatEditor) {
		setSettings({ editor, layout })
	}
	async function refresh() {
		await refreshDirectory?.()
		setRefreshError(false)
	}
	async function save(change: ChatSettingsChange) {
		const response = await saveChatSettings({ data: { orgSlug, change } })
		if (response.error) throw new Error(response.error)
		if (response.roomId) {
			setCreating(null)
			setShowRooms(false)
			await onDirectoryChange?.()
			selectRoom(response.roomId)
			return
		}
		// A successful write must never look like a failed save if the subsequent read fails.
		try {
			await refresh()
		} catch {
			setRefreshError(true)
		}
	}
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
	const order = useRoomOrder(
		orderKey,
		listing.rooms.filter((item) => item.kind === 'room'),
		layout,
	)
	const current = listing.rooms.find(
		(item) => item.id === room && item.orgSlug === orgSlug,
	)
	const currentSettings = room
		? (layout.rooms[room] ?? defaultRoomSettings)
		: defaultRoomSettings
	const currentSection = layout.sections.find(
		(section) => section.id === currentSettings.sectionId,
	)
	const navigation = {
		order,
		collapse,
		layout,
		edit,
		save,
		refreshError,
		canCreate,
		canDirect,
		orgSlug,
		rooms: [
			...order.rooms,
			...listing.rooms.filter((item) => item.kind === 'direct'),
		],
		hasDraft: (item: ChatRoomSummary) =>
			item.id !== room && drafts.hasDraft(item),
		roomId: room,
		onRefresh: refresh,
		onCreate: (kind: ChatRoomSummary['kind'], section?: ChatSection) => {
			setCreateSection(section)
			setCreating(kind)
		},
		onSelect: (id: string) => {
			setShowRooms(false)
			if (id === room && !matchMedia('(pointer: coarse)').matches) {
				const editor = document.getElementById('chat-composer')
				if (editor instanceof HTMLTextAreaElement && !editor.readOnly)
					editor.focus({ preventScroll: true })
			}
			selectRoom(id)
		},
	}
	// The phone app has one list, over every workspace, on its own page.
	const showConversations = () =>
		inApp ? selectRoom(undefined) : setShowRooms(true)
	// Keep the warning and retry action visible even if the first section
	// saved but we could not fetch it yet.
	const showDirectory =
		refreshError || listing.rooms.length > 0 || layout.sections.length > 0
	// Keep the workspace drafts mounted across automatic room selection.
	if (opening) return <LoadingIndicator label="Opening conversation" />
	return (
		<ChatFrame
			room={room}
			css={{
				containerName: 'chat',
				containerType: 'inline-size',
				isolation: 'isolate',
				'&:has([role="separator"]:focus)': { '--chat-panel-duration': '0ms' },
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
					// Firefox needs a content-based flex basis to include the header
					// and enlarged composer in the workspace's minimum height.
					'&:has([data-chat-scroller])': {
						flexBasis: 'auto',
						minHeight: 'min-content',
					},
					'& [data-chat-scroller]': { contain: 'size', minHeight: '3rem' },
				},
				display: 'flex',
				background: colors.surface,
				color: colors.text,
				overflow: 'hidden',
			}}
		>
			{showDirectory || room ? (
				<div
					css={{
						minWidth: 0,
						flexShrink: 0,
						...(room
							? {
									position: 'relative',
									width: 'var(--chat-rooms, clamp(12.5rem, 20%, 16rem))',
									background: colors.background,
									borderInlineEnd: `1px solid ${colors.borderSubtle}`,
									[narrowChat]: { display: 'none' },
								}
							: {
									width: '100%',
									maxWidth: '40rem',
									marginInline: 'auto',
									paddingBlock: spacing.lg,
									[narrowChat]: { paddingBlock: 0 },
								}),
					}}
				>
					<ConversationList {...navigation} />
					{room ? <ChatSplitter panel="rooms" /> : null}
				</div>
			) : null}
			{room ? (
				<Room
					drafts={drafts}
					key={room}
					orgSlug={orgSlug}
					roomId={room}
					listedActions={current?.actions.join()}
					listedName={current?.name}
					topic={currentSettings.topic}
					invitePreset={
						currentSettings.synced ? currentSection?.invitePreset : undefined
					}
					onSettings={
						current?.kind === 'room'
							? (finalFocus) =>
									edit({ type: 'room', room: current, finalFocus })
							: undefined
					}
					onWorkspaceRooms={inApp ? () => setShowRooms(true) : undefined}
					focus={focus}
					snapshot={snapshot}
					otherUnread={listing.rooms.some(
						(item) => item.id !== room && !!item.unreadCount,
					)}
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
						void onDirectoryChange?.()
						selectRoom(undefined, room)
					}}
					onUnread={unreadChanged}
					liveControls={liveControls}
					renderRecording={renderRecording}
				/>
			) : !showDirectory ? (
				<div
					css={{
						display: 'flex',
						flex: 1,
						minWidth: 0,
						overflowY: 'auto',
					}}
				>
					<ChatEmpty
						pageTitle
						title="Chat with people and agents"
						icon={renderIcon('message', { size: '1.8rem' })}
						actions={
							canCreate || canDirect ? (
								<>
									{canCreate ? (
										<Button onClick={() => setCreating('room')}>
											{renderIcon('plus')}Create room
										</Button>
									) : null}
									{layout.canOrganize ? (
										<Button
											variant="secondary"
											onClick={() => edit({ type: 'section' })}
										>
											{renderIcon('folder')}Create section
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
						<Stack gap="sm" align="center">
							<Badge tone="warning">Experimental</Badge>
							{!canCreate && !canDirect
								? 'Rooms shared with you will appear here.'
								: null}
						</Stack>
					</ChatEmpty>
				</div>
			) : null}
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
					sections={layout.canOrganize ? layout.sections : undefined}
					initialSection={createSection}
					teamNames={layout.teamNames}
					save={save}
					onClose={() => {
						setCreating(null)
						setCreateSection(undefined)
					}}
					onCreated={(created) => {
						setShowRooms(false)
						setCreateSection(undefined)
						setCreating(null)
						setListing((current) => ({
							...current,
							rooms: [
								created,
								...current.rooms.filter((item) => item.id !== created.id),
							],
						}))
						void onDirectoryChange?.()
						selectRoom(created.id)
					}}
				/>
			) : null}
			{ChatSettings && settings ? (
				<Suspense fallback={<LoadingIndicator label="Opening settings" />}>
					<ChatSettings
						rooms={order.rooms}
						orgSlug={orgSlug}
						layout={
							settings.editor.type === 'section' ? layout : settings.layout
						}
						editor={settings.editor}
						save={save}
						close={() => setSettings(null)}
					/>
				</Suspense>
			) : null}
		</ChatFrame>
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
	drafts: ChatDrafts
	listedActions?: string
	listedName?: string
	topic?: string
	invitePreset?: ChatSection['invitePreset']
	onSettings?: (finalFocus: DialogProps['finalFocus']) => void
	onWorkspaceRooms?: () => void
	snapshot: ChatSnapshot | null
	otherUnread: boolean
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
			void readChatPage({ orgSlug, room_id: roomId }).then(
				(data) => {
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
		return (
			<ChatLinkDrafts value={props.drafts}>
				<Conversation key={initial.self.id} initial={initial} {...props} />
			</ChatLinkDrafts>
		)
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
									setLoaded(await readChatPage({ orgSlug, room_id: roomId }))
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
