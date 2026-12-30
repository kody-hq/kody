/** @jsxImportSource @emotion/react */
import {
	lazy,
	Suspense,
	useCallback,
	useRef,
	useState,
	useSyncExternalStore,
	type ReactNode,
} from 'react'
import type {
	ChatMessage,
	ChatNotificationMode,
	ChatSnapshot,
} from '#universal/kody-chat.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { visuallyHiddenUntilFocusedCss } from '#universal/styles/style-primitives.ts'
import { Alert } from '../../components/alert.tsx'
import { useHydrated } from '../../components/use-hydrated.ts'
import { Button } from '../../components/button.tsx'
import type { InvitePreset } from '#universal/chat-sections.ts'
import {
	Dialog,
	DialogActions,
	type DialogProps,
} from '../../components/dialog.tsx'
import { renderIcon } from '../../components/icon.tsx'
import { Inline, Stack } from '../../components/layout.tsx'
import {
	Menu,
	MenuContent,
	MenuGroup,
	MenuItem,
	MenuSeparator,
	MenuRadioGroup,
	MenuRadioItem,
	MenuRadioItemIndicator,
	MenuTrigger,
} from '../../components/menu.tsx'
import { overlayItemCss } from '../../components/overlay-styles.ts'
import {
	useExternalInstanceSync,
	useResourceLifetime,
	useLayoutMeasure,
} from '../../lib/primitives.ts'
import { ImportTranscript } from './import-transcript.tsx'
import { Composer, useComposerDrop, type ComposerHandle } from './composer.tsx'
import { writeClipboardText } from '#client/clipboard.ts'
import {
	botPrompt,
	BotDialog,
	InviteDialog,
	Participants,
} from './participants.tsx'
import { DismissOnMention, MentionProvider } from './mention-name.tsx'
import type { ChatDrafts } from './drafts.ts'
import { ChatSession } from './session.ts'
import {
	ChatActorProvider,
	ChatError,
	chatHeader,
	chatIcon,
	clipped,
	compactChat,
	heading,
	muted,
	narrowChat,
	tightToolbar,
	singlePaneChat,
	useChatTask,
	useMenuDialog,
} from './shared.tsx'
import { ChatSplitter } from './panels.tsx'
import { ThreadPanel } from './thread-panel.tsx'
import { Transcript, type RecordingRenderer } from './transcript.tsx'

const ChatNotificationSettings = import.meta.env.SSR
	? null
	: lazy(async () => ({
			default: (await import('./notification-settings.tsx'))
				.ChatNotificationSettings,
		}))
const preferences = [
	{
		mode: 'all',
		label: 'All messages',
		detail: 'Every new message in this conversation',
	},
	{
		mode: 'mentions',
		label: 'Mentions',
		detail: 'Mentions, questions and direct messages',
	},
	{ mode: 'muted', label: 'Muted', detail: 'Read on demand without alerts' },
] as const

function NotificationPicker({
	mode,
	canSubscribe,
	disabled,
	onChange,
}: {
	mode: ChatNotificationMode
	canSubscribe: boolean
	disabled: boolean
	onChange: (mode: ChatNotificationMode) => void
}) {
	const hydrated = useHydrated()
	const [open, setOpen] = useState(false)
	const trigger = useRef<HTMLButtonElement>(null)
	if (!canSubscribe && mode === 'muted') return null
	const options = canSubscribe
		? preferences
		: preferences.filter((item) => item.mode === 'muted')
	const label = preferences.find((item) => item.mode === mode)?.label
	return (
		<>
			<Menu>
				<MenuTrigger
					ref={trigger}
					render={
						<Button
							iconOnly
							variant="ghost"
							aria-label={`Notifications: ${label}`}
							title={`Notifications: ${label}`}
							disabled={disabled}
						/>
					}
				>
					{chatIcon(mode === 'muted' ? 'bellOff' : 'bell')}
				</MenuTrigger>
				{!import.meta.env.SSR && hydrated ? (
					<MenuContent align="end" aria-label="Notifications">
						<MenuGroup label="This conversation">
							<MenuRadioGroup
								value={mode}
								onValueChange={(value) => {
									const next = options.find((item) => item.mode === value)
									if (next && next.mode !== mode) onChange(next.mode)
								}}
							>
								{options.map((item) => (
									<MenuRadioItem
										key={item.mode}
										value={item.mode}
										aria-label={item.label}
										closeOnClick
										css={{ ...overlayItemCss, justifyContent: 'space-between' }}
									>
										<Stack gap="xs">
											<strong>{item.label}</strong>
											<span
												css={{
													...muted,
													fontSize: typography.fontSize.xs,
													maxWidth: '24ch',
												}}
											>
												{canSubscribe
													? item.detail
													: 'You’ll need permission to turn alerts back on.'}
											</span>
										</Stack>
										<MenuRadioItemIndicator>
											{renderIcon('check')}
										</MenuRadioItemIndicator>
									</MenuRadioItem>
								))}
							</MenuRadioGroup>
						</MenuGroup>
						<MenuSeparator />
						<MenuItem onClick={() => setOpen(true)}>
							Device notifications…
						</MenuItem>
					</MenuContent>
				) : null}
			</Menu>
			{ChatNotificationSettings && open ? (
				<Dialog
					title="Device notifications"
					open
					onClose={() => setOpen(false)}
					finalFocus={trigger}
					size="sm"
				>
					<Suspense
						fallback={<span role="status">Checking notifications…</span>}
					>
						<ChatNotificationSettings mutedRoom={mode === 'muted'} />
					</Suspense>
					<DialogActions>
						<Button onClick={() => setOpen(false)}>Done</Button>
					</DialogActions>
				</Dialog>
			) : null}
		</>
	)
}

export function Conversation({
	drafts,
	initial,
	listedActions,
	listedName,
	topic,
	invitePreset,
	onSettings,
	onWorkspaceRooms,
	focus,
	otherUnread,
	onShowRooms,
	onExit,
	onUnread,
	liveControls,
	renderRecording,
}: {
	initial: ChatSnapshot
	drafts: ChatDrafts
	listedActions?: string
	listedName?: string
	topic?: string
	invitePreset?: InvitePreset
	onSettings?: (finalFocus: DialogProps['finalFocus']) => void
	onWorkspaceRooms?: () => void
	focus?: string
	otherUnread?: boolean
	onShowRooms: () => void
	onExit: (deleted: boolean) => void
	onUnread: (id: string, unreadCount: number) => void
	liveControls?: (snapshot: ChatSnapshot) => ReactNode
	renderRecording?: RecordingRenderer
}) {
	const hydrated = useHydrated()
	const [session] = useState(() => new ChatSession(initial, drafts))
	const { snapshot: liveSnapshot, connection } = useSyncExternalStore(
		session.subscribe,
		session.read,
		session.read,
	)
	const snapshot =
		listedName && liveSnapshot.room.name !== listedName
			? { ...liveSnapshot, room: { ...liveSnapshot.room, name: listedName } }
			: liveSnapshot
	const [linked, setLinked] = useState<number | null>(null)
	const [thread, setThread] = useState<{
		id: number
		target?: number | null
	} | null>(null)
	const cancelThreadLookup = useRef<() => void>(null)
	const onRoomTarget = useCallback(() => cancelThreadLookup.current?.(), [])
	// Keep the current feed and its fixed-width contents mounted through exit.
	const drawer = useRef<HTMLDivElement>(null)
	const [closing, setClosing] = useState(false)
	const expanded = !!thread && !closing
	const closeThread = useCallback(() => setClosing(true), [])
	useLayoutMeasure(() => {
		if (!closing) return
		const animations = drawer.current?.getAnimations() ?? []
		let active = true
		function finish() {
			if (!active) return
			setThread(null)
			setClosing(false)
		}
		if (animations.length)
			void Promise.allSettled(animations.map((a) => a.finished)).then(finish)
		else finish()
		return () => {
			active = false
		}
	}, [closing])
	const openThread = useCallback((id: number, target?: number) => {
		setLinked(null)
		setClosing(false)
		setThread({ id, target })
	}, [])
	const [panel, setPanel] = useState(false)
	const [activeDialog, setDialog] = useState<
		| 'find'
		| 'participants'
		| 'invite'
		| 'bot'
		| 'leave'
		| 'delete'
		| 'import'
		| null
	>(null)
	const dialog = import.meta.env.SSR ? null : activeDialog
	const {
		trigger: optionsTrigger,
		fromMenu,
		finalFocus,
	} = useMenuDialog(!!dialog)
	const composer = useRef<ComposerHandle>(null)
	const scrollEnd = useRef<() => void>(null)
	const task = useChatTask()
	const { room, participants, paused, canResume, unreadCount } = snapshot
	const canImport =
		!paused &&
		room.actions.includes('import') &&
		room.actions.includes('upload')
	const canPause = !paused && room.actions.includes('pause')
	const canLeave = participants.some(
		({ actor, stopped }) => actor.id === snapshot.self.id && !stopped,
	)
	if (
		(dialog === 'invite' && !room.canManage) ||
		(dialog === 'import' && !canImport) ||
		(dialog === 'leave' && !canLeave) ||
		(dialog === 'delete' && !room.canDelete)
	)
		setDialog(null)
	const empty =
		!snapshot.activeStreams?.length &&
		!snapshot.hasMore &&
		!snapshot.events.some(
			(event) =>
				event.type === 'message' || (event.type === 'media' && event.final),
		)
	const online = participants.filter((person) => person.online).length
	const live = connection === 'live'
	// A reader who can't post isn't counted. A green dot beside "0 online"
	// says two things at once, so a live room with nobody counted says nothing.
	const quiet = live && online === 0
	const onInvite = () => setDialog('invite')
	const [promptCopied, setPromptCopied] = useState(false)
	const onBot = () => {
		if (import.meta.env.SSR) return
		setPromptCopied(false)
		setDialog('bot')
		// Clipboard permission is tied to the click. The dialog also lets people
		// review and manually copy the prompt if clipboard access is blocked.
		void writeClipboardText(botPrompt(snapshot)).then(
			() => setPromptCopied(true),
			() => setPromptCopied(false),
		)
	}
	const close = () => setDialog(null)
	const peopleProps = {
		snapshot,
		session,
		onInvite,
		onBot,
		live,
	}
	const exit = useChatTask()
	const deleting = dialog === 'delete'
	function confirmExit() {
		void exit.run(async () => {
			await session.submit(
				deleting
					? { type: 'delete', room_id: room.id }
					: { type: 'control', action: 'leave', room_id: room.id },
			)
			drafts.clear(snapshot)
			onExit(deleting)
		})
	}
	const reply = useCallback(
		(message: ChatMessage) => composer.current?.reply(message),
		[],
	)
	const roomId = room.id
	useResourceLifetime(() => session.start(), [session])
	// A directory refresh can discover new grants even in a quiet room.
	// Reopen the socket with current permissions without remounting drafts.
	const lastActions = useRef(listedActions)
	useExternalInstanceSync(() => {
		if (lastActions.current === listedActions) return
		lastActions.current = listedActions
		session.reconnect()
	}, [session, listedActions])
	useExternalInstanceSync(() => {
		onUnread(roomId, unreadCount)
	}, [roomId, unreadCount, onUnread])

	const pause = () =>
		void task.run(() =>
			session.submit({
				type: 'control',
				room_id: room.id,
				action: paused ? 'resume' : 'pause',
			}),
		)
	const drop = useComposerDrop(
		composer,
		room.canWrite && room.actions.includes('upload') && !paused,
	)
	if (connection === 'ended')
		return (
			<Stack align="center" css={{ margin: 'auto', padding: spacing.md }}>
				<ChatError message="This chat session ended. Reload to check your room access or open another conversation." />
				<Inline>
					<Button variant="secondary" onClick={onShowRooms}>
						Conversations
					</Button>
					<Button onClick={() => window.location.reload()}>Reload</Button>
				</Inline>
			</Stack>
		)
	return (
		<ChatActorProvider snapshot={snapshot}>
			<MentionProvider snapshot={snapshot} composer={composer}>
				<section
					aria-label="Conversation"
					css={{
						position: 'relative',
						display: 'flex',
						flexDirection: 'column',
						flex: 1,
						minWidth: 0,
						minHeight: 0,
						containerType: 'inline-size',
						containerName: 'composer',
						[singlePaneChat]: expanded
							? {
									visibility: 'hidden',
									pointerEvents: 'none',
									'@media (prefers-reduced-motion: no-preference)': {
										transition: 'visibility 0s 220ms',
									},
								}
							: {},
					}}
					{...drop.handlers}
				>
					<Inline
						as="header"
						wrap={false}
						gap="xs"
						css={{
							...chatHeader,
							...tightToolbar,
							paddingBlock: spacing.xs,
							[narrowChat]: { paddingInline: spacing.xs, gap: 0 },
						}}
					>
						<Button
							variant="ghost"
							iconOnly
							aria-label="Show conversations"
							aria-description={
								otherUnread ? 'Unread conversations' : undefined
							}
							title="Show conversations"
							onClick={onShowRooms}
							css={{
								position: 'relative',
								display: 'none',
								[narrowChat]: { display: 'inline-flex' },
							}}
						>
							{renderIcon('chevron-left')}
							{otherUnread ? (
								<span
									aria-hidden="true"
									css={{
										position: 'absolute',
										insetInlineEnd: 2,
										top: 3,
										width: 8,
										height: 8,
										borderRadius: radius.full,
										background: colors.primary,
									}}
								/>
							) : null}
						</Button>
						<span
							css={{
								display: 'flex',
								color: colors.textMuted,
								[narrowChat]: { display: 'none' },
							}}
						>
							{room.kind === 'room'
								? chatIcon('hash', 23)
								: renderIcon('message', { size: '20px' })}
						</span>
						<Stack
							gap="xs"
							css={{
								flex: 1,
								minWidth: 0,
								alignItems: 'center',
								display: 'flex',
								gap: spacing.sm,
								[narrowChat]: { display: 'grid', gap: 0 },
							}}
						>
							<h1
								css={{
									...heading,
									minWidth: 0,
									display: 'flex',
									flexShrink: 1,
								}}
							>
								<Menu>
									<MenuTrigger
										ref={optionsTrigger}
										render={
											<Button
												variant="ghost"
												size="sm"
												title={room.name}
												aria-label={`Conversation options for ${room.name}`}
												css={{
													minWidth: 0,
													maxWidth: '100%',
													font: 'inherit',
													paddingBlock: 0,
													[narrowChat]: { minHeight: '1.75rem' },
													letterSpacing: 'inherit',
													paddingInline: spacing.xs,
													gap: spacing.xs,
												}}
											/>
										}
									>
										<bdi css={clipped}>{room.name}</bdi>
										{renderIcon('chevron-down', { size: '12px' })}
									</MenuTrigger>
									{!import.meta.env.SSR && hydrated ? (
										<MenuContent
											aria-label="Conversation options"
											align="start"
										>
											<MenuItem onClick={fromMenu(() => setDialog('find'))}>
												{renderIcon('search')}Find messages
											</MenuItem>
											{onSettings ? (
												<MenuItem onClick={() => onSettings(optionsTrigger)}>
													{renderIcon('settings')}
													{room.canManage ? 'Room settings' : 'Room details'}
												</MenuItem>
											) : null}
											{onWorkspaceRooms ? (
												<MenuItem onClick={onWorkspaceRooms}>
													{renderIcon('folder')}Workspace rooms
												</MenuItem>
											) : null}
											<MenuSeparator />
											{room.kind === 'room' && room.canManage ? (
												<MenuItem onClick={fromMenu(onInvite)}>
													{chatIcon('invite', 13)}Invite people
												</MenuItem>
											) : null}
											<MenuItem onClick={fromMenu(onBot)}>
												{renderIcon('robot')}Invite your bot
											</MenuItem>
											{canImport || canPause ? <MenuSeparator /> : null}
											{canImport ? (
												<MenuItem onClick={fromMenu(() => setDialog('import'))}>
													{renderIcon('file')}Import transcript
												</MenuItem>
											) : null}
											{canPause ? (
												<MenuItem disabled={task.pending} onClick={pause}>
													{renderIcon('pause')}Pause conversation
												</MenuItem>
											) : null}
											{canLeave || room.canDelete ? <MenuSeparator /> : null}
											{canLeave ? (
												<MenuItem onClick={fromMenu(() => setDialog('leave'))}>
													{chatIcon('leave', 13)}Leave conversation
												</MenuItem>
											) : null}
											{room.canDelete ? (
												<MenuItem
													tone="danger"
													onClick={fromMenu(() => setDialog('delete'))}
												>
													{chatIcon('trash', 13)}Delete conversation
												</MenuItem>
											) : null}
										</MenuContent>
									) : null}
								</Menu>
							</h1>
							{topic && onSettings ? (
								<Button
									variant="ghost"
									size="xs"
									title={topic}
									aria-label={'Room topic, ' + topic}
									onClick={() => onSettings(undefined)}
									css={{
										...muted,
										...clipped,
										textAlign: 'start',
										borderInlineStart: '1px solid ' + colors.border,
										borderRadius: 0,
										paddingInline: spacing.sm,
										maxWidth: '100%',
										flex: '1 2 8rem',
										[narrowChat]: { display: 'none' },
									}}
								>
									{topic}
								</Button>
							) : null}
							<Inline
								gap="xs"
								wrap={false}
								role="status"
								css={{
									...muted,
									display: quiet ? 'none' : undefined,
									fontSize: typography.fontSize.xs,
									flexShrink: 0,
									[narrowChat]: { paddingInlineStart: spacing.xs },
								}}
							>
								<span
									css={{
										width: 7,
										height: 7,
										flexShrink: 0,
										borderRadius: radius.full,
										background: live
											? colors.primary
											: connection === 'polling'
												? colors.textMuted
												: colors.warning,
									}}
								/>
								<span css={clipped}>
									{live
										? `${online} online`
										: connection === 'connecting'
											? 'Connecting…'
											: connection === 'polling'
												? 'Checking for updates'
												: 'Reconnecting…'}
								</span>
							</Inline>
						</Stack>
						{liveControls?.(snapshot)}
						<NotificationPicker
							mode={snapshot.notificationMode}
							canSubscribe={room.actions.includes('subscribe')}
							disabled={task.pending}
							onChange={(mode) =>
								void task.run(() =>
									session.submit({ type: 'subscribe', room_id: room.id, mode }),
								)
							}
						/>
						<Button
							variant="ghost"
							iconOnly
							aria-label="Show participants"
							title="Show participants"
							onClick={() => setDialog('participants')}
							css={{
								display: 'none',
								[compactChat]: { display: 'inline-flex' },
							}}
						>
							{renderIcon('users', { size: '18px' })}
						</Button>
						{!panel || thread ? (
							<Button
								variant="ghost"
								iconOnly
								aria-label="Show participants"
								title="Show participants"
								onClick={() =>
									thread ? setDialog('participants') : setPanel(true)
								}
								css={{ [compactChat]: { display: 'none' } }}
							>
								{renderIcon('users', { size: '18px' })}
							</Button>
						) : null}
					</Inline>
					{connection === 'reconnecting' ? (
						<Inline
							justify="center"
							css={{
								...muted,
								padding: spacing.xs,
								background: colors.background,
							}}
						>
							Live updates interrupted.{' '}
							<Button variant="secondary" size="xs" onClick={session.reconnect}>
								Reconnect
							</Button>
						</Inline>
					) : null}
					{paused ? (
						<Alert
							tone="warning"
							role="status"
							css={{ margin: spacing.sm, padding: spacing.sm }}
						>
							<Inline justify="between">
								<span>
									Conversation paused. You can still read the history.
								</span>
								{canResume ? (
									<Button size="xs" pending={task.pending} onClick={pause}>
										{renderIcon('play')}Resume
									</Button>
								) : null}
							</Inline>
						</Alert>
					) : null}
					{task.error ? (
						<ChatError
							message={task.error}
							dismiss={() => task.setError(null)}
						/>
					) : null}
					{room.canWrite ? (
						<a href="#chat-composer" css={visuallyHiddenUntilFocusedCss}>
							Skip to message field
						</a>
					) : null}
					<Transcript
						linked={linked}
						setLinked={setLinked}
						thread={expanded}
						onRoomTarget={onRoomTarget}
						openThread={openThread}
						closeThread={closeThread}
						ref={scrollEnd}
						finding={dialog === 'find'}
						findTrigger={finalFocus}
						onCloseFind={close}
						focus={focus}
						empty={empty}
						snapshot={snapshot}
						session={session}
						onReply={reply}
						onEditRejected={(item) => composer.current?.editRejected(item)}
						renderRecording={renderRecording}
						onInvite={onInvite}
						onBot={onBot}
					/>
					<Composer
						focusOnOpen={!focus}
						ref={composer}
						snapshot={snapshot}
						session={session}
						onSent={() => scrollEnd.current?.()}
					/>
					{drop.overlay}
				</section>
				<div
					ref={drawer}
					data-thread-drawer=""
					inert={closing}
					css={{
						// This single moving edge both reserves space and reveals the panel.
						// The panel stays at its final width, even on the first and last frames.
						position: 'relative',
						width: expanded ? 'var(--chat-thread, min(36cqw, 32rem))' : '0px',
						flexShrink: 0,
						minWidth: 0,
						overflow: 'clip',
						display: 'flex',
						[singlePaneChat]: {
							position: 'absolute',
							insetBlock: 0,
							right: 0,
							zIndex: 3,
							width: expanded ? '100cqw' : '0px',
						},
						'@media (prefers-reduced-motion: no-preference)': {
							transition:
								'width var(--chat-panel-duration, 220ms) cubic-bezier(.25,.8,.25,1)',
						},
					}}
				>
					{expanded ? <ChatSplitter panel="thread" /> : null}
					{!import.meta.env.SSR && thread ? (
						<ThreadPanel
							key={thread.id}
							ref={cancelThreadLookup}
							id={thread.id}
							target={thread.target}
							snapshot={snapshot}
							session={session}
							renderRecording={renderRecording}
							// Quoted replies belong to this thread and its own mention composer.
							onTargetChange={(target) => setThread({ id: thread.id, target })}
							onClose={closeThread}
						/>
					) : null}
				</div>
				{panel ? (
					<aside
						aria-label="Room participants"
						inert={expanded}
						css={{
							position: 'relative',
							width: expanded
								? '0px'
								: 'var(--chat-participants, clamp(15rem, 22cqw, 18rem))',
							overflow: 'clip',
							display: 'flex',
							'& > :not([role=separator])': {
								flex: '0 0 var(--chat-participants, clamp(15rem, 22cqw, 18rem))',
								minWidth: 0,
							},
							'@media (prefers-reduced-motion: no-preference)': {
								transition:
									'width var(--chat-panel-duration, 220ms) cubic-bezier(.25,.8,.25,1)',
							},
							flexShrink: 0,
							borderInlineStart: `1px solid ${colors.borderSubtle}`,
							[compactChat]: { display: 'none' },
						}}
					>
						<Participants
							{...peopleProps}
							showInvites={!empty}
							onClose={() => setPanel(false)}
						/>
						{!expanded ? <ChatSplitter panel="participants" /> : null}
					</aside>
				) : null}
				{dialog === 'participants' ? (
					<Dialog
						open
						placement="side"
						aria-label="Participants"
						onClose={close}
						dismissOnOutsideClick
						flush
					>
						<DismissOnMention close={close}>
							<Participants {...peopleProps} onClose={close} />
						</DismissOnMention>
					</Dialog>
				) : null}
				{dialog === 'leave' || deleting ? (
					<Dialog
						open
						role="alertdialog"
						finalFocus={finalFocus}
						title={
							<>
								{deleting ? 'Delete' : 'Leave'} <bdi>{room.name}</bdi>?
							</>
						}
						description={
							deleting
								? 'This permanently deletes the conversation, files and recordings for everyone. You can’t undo it.'
								: room.actions.includes('presence')
									? 'You’ll go offline and mute alerts. People and agents with access can still read the history. Open this conversation again to rejoin.'
									: 'Leaving mutes alerts. You can still read the history. If you post again, you’ll rejoin without an announcement.'
						}
						onClose={() => {
							if (exit.pending) return
							exit.setError(null)
							close()
						}}
					>
						{exit.error ? (
							<ChatError
								message={exit.error}
								dismiss={() => exit.setError(null)}
							/>
						) : null}
						<DialogActions>
							<Button
								variant="secondary"
								disabled={exit.pending}
								onClick={() => {
									exit.setError(null)
									close()
								}}
							>
								Cancel
							</Button>
							<Button
								variant={deleting ? 'danger' : 'primary'}
								pending={exit.pending}
								onClick={confirmExit}
							>
								{deleting ? 'Delete for everyone' : 'Leave conversation'}
							</Button>
						</DialogActions>
					</Dialog>
				) : null}
				{dialog === 'import' ? (
					<ImportTranscript
						finalFocus={finalFocus}
						room={room}
						session={session}
						close={close}
						onImported={() => {
							close()
							scrollEnd.current?.()
						}}
					/>
				) : null}
				{dialog === 'invite' ? (
					<InviteDialog
						initialPreset={invitePreset}
						finalFocus={finalFocus}
						session={session}
						onClose={close}
					/>
				) : null}
				{dialog === 'bot' ? (
					<BotDialog
						finalFocus={finalFocus}
						snapshot={snapshot}
						copied={promptCopied}
						onClose={close}
					/>
				) : null}
			</MentionProvider>
		</ChatActorProvider>
	)
}
