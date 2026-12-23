/** @jsxImportSource @emotion/react */
import {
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
import { Button } from '../../components/button.tsx'
import { Dialog, DialogActions } from '../../components/dialog.tsx'
import { renderIcon } from '../../components/icon.tsx'
import { Inline, Stack } from '../../components/layout.tsx'
import {
	Menu,
	MenuContent,
	MenuGroup,
	MenuRadioGroup,
	MenuRadioItem,
	MenuRadioItemIndicator,
	MenuTrigger,
} from '../../components/menu.tsx'
import { overlayItemCss } from '../../components/overlay-styles.ts'
import {
	useExternalInstanceSync,
	useResourceLifetime,
} from '../../lib/primitives.ts'
import { ImportTranscript } from './import-transcript.tsx'
import { Composer, type ComposerHandle } from './composer.tsx'
import { writeClipboardText } from '#client/clipboard.ts'
import {
	botPrompt,
	BotDialog,
	InviteDialog,
	Participants,
} from './participants.tsx'
import { DismissOnMention, MentionProvider } from './mention-name.tsx'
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
	useChatTask,
} from './shared.tsx'
import { Transcript, type RecordingRenderer } from './transcript.tsx'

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
	if (!canSubscribe && mode === 'muted') return null
	const options = canSubscribe
		? preferences
		: preferences.filter((item) => item.mode === 'muted')
	const label = preferences.find((item) => item.mode === mode)?.label
	return (
		<Menu>
			<MenuTrigger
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
				{chatIcon('bell')}
			</MenuTrigger>
			<MenuContent align="end" aria-label="Notifications">
				<MenuGroup label="Notifications">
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
			</MenuContent>
		</Menu>
	)
}

export function Conversation({
	initial,
	listedActions,
	focus,
	onShowRooms,
	onExit,
	onUnread,
	liveControls,
	renderRecording,
}: {
	initial: ChatSnapshot
	listedActions?: string
	focus?: string
	onShowRooms: () => void
	onExit: (deleted: boolean) => void
	onUnread: (id: string, unreadCount: number) => void
	liveControls?: (snapshot: ChatSnapshot) => ReactNode
	renderRecording?: RecordingRenderer
}) {
	const [session] = useState(() => new ChatSession(initial))
	const { snapshot, connection } = useSyncExternalStore(
		session.subscribe,
		session.read,
		session.read,
	)
	const [panel, setPanel] = useState(true)
	const [activeDialog, setDialog] = useState<
		'participants' | 'invite' | 'bot' | 'leave' | 'delete' | 'import' | null
	>(null)
	const dialog = import.meta.env.SSR ? null : activeDialog
	const [dropping, setDropping] = useState(false)
	const dragDepth = useRef(0)
	const composer = useRef<ComposerHandle>(null)
	const scrollEnd = useRef<() => void>(null)
	const task = useChatTask()
	const { room, participants, paused, canResume, unreadCount } = snapshot
	const canLeave = participants.some(
		({ actor, stopped }) => actor.id === snapshot.self.id && !stopped,
	)
	if (
		(dialog === 'invite' && !room.canManage) ||
		(dialog === 'import' &&
			(paused ||
				!room.actions.includes('import') ||
				!room.actions.includes('upload'))) ||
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
		canLeave,
		live,
		onExit: setDialog,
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
	const canDrop = room.canWrite && room.actions.includes('upload') && !paused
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
				{/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- The composer file picker provides keyboard access to this drop target. */}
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
					}}
					onDragEnter={(event) => {
						if (!event.dataTransfer.types.includes('Files')) return
						event.preventDefault()
						dragDepth.current++
						if (canDrop) setDropping(true)
					}}
					onDragOver={(event) => {
						if (!event.dataTransfer.types.includes('Files')) return
						event.preventDefault()
						event.stopPropagation()
						event.dataTransfer.dropEffect = canDrop ? 'copy' : 'none'
					}}
					onDragLeave={(event) => {
						if (
							event.dataTransfer.types.includes('Files') &&
							--dragDepth.current <= 0
						) {
							dragDepth.current = 0
							setDropping(false)
						}
					}}
					onDrop={(event) => {
						if (!event.dataTransfer.types.includes('Files')) return
						event.preventDefault()
						event.stopPropagation()
						dragDepth.current = 0
						setDropping(false)
						if (canDrop)
							composer.current?.attach(Array.from(event.dataTransfer.files))
					}}
				>
					<Inline
						as="header"
						wrap={false}
						gap="xs"
						css={{
							...chatHeader,
							...tightToolbar,
							flexShrink: 0,
							[narrowChat]: { paddingInline: spacing.sm },
						}}
					>
						<Button
							variant="ghost"
							iconOnly
							aria-label="Show conversations"
							title="Show conversations"
							onClick={onShowRooms}
							css={{
								display: 'none',
								[narrowChat]: { display: 'inline-flex' },
							}}
						>
							{renderIcon('menu')}
						</Button>
						<span
							css={{
								display: 'flex',
								color: colors.textMuted,
								paddingInlineEnd: spacing.xs,
								[narrowChat]: { display: 'none' },
							}}
						>
							{room.kind === 'room'
								? chatIcon('hash', 23)
								: renderIcon('message', { size: '20px' })}
						</span>
						<Stack gap="xs" css={{ flex: 1, minWidth: 0 }}>
							<h1 css={{ ...heading, ...clipped }} title={room.name}>
								<bdi>{room.name}</bdi>
							</h1>
							<Inline
								gap="xs"
								wrap={false}
								role="status"
								css={{ ...muted, fontSize: typography.fontSize.xs }}
							>
								<span
									css={{
										width: 7,
										height: 7,
										flexShrink: 0,
										borderRadius: radius.full,
										background: live ? colors.primary : colors.warning,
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
						{room.actions.includes('pause') && !paused ? (
							<Button
								variant="ghost"
								iconOnly
								aria-label="Pause conversation"
								title="Pause conversation"
								disabled={task.pending}
								onClick={pause}
							>
								{renderIcon('pause', { size: '16px' })}
							</Button>
						) : null}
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
						{!panel ? (
							<Button
								variant="ghost"
								iconOnly
								aria-label="Show participants"
								title="Show participants"
								onClick={() => setPanel(true)}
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
						ref={scrollEnd}
						focus={focus}
						empty={empty}
						snapshot={snapshot}
						session={session}
						onReply={reply}
						renderRecording={renderRecording}
						onInvite={onInvite}
						onBot={onBot}
					/>
					<Composer
						ref={composer}
						snapshot={snapshot}
						session={session}
						onSent={() => scrollEnd.current?.()}
					/>
					{dropping && canDrop ? (
						<div
							role="status"
							css={{
								position: 'absolute',
								zIndex: 1,
								inset: spacing.sm,
								pointerEvents: 'none',
								display: 'grid',
								placeItems: 'center',
								border: `2px dashed ${colors.primary}`,
								color: colors.primaryText,
								background: `color-mix(in srgb, ${colors.surface} 92%, transparent)`,
								borderRadius: radius.lg,
							}}
						>
							<Inline>{chatIcon('paperclip')}Drop files to attach</Inline>
						</div>
					) : null}
				</section>
				{panel ? (
					<aside
						aria-label="Room participants"
						css={{
							width: 'clamp(15rem, 22%, 18rem)',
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
					<InviteDialog session={session} onClose={close} />
				) : null}
				{dialog === 'bot' ? (
					<BotDialog
						snapshot={snapshot}
						copied={promptCopied}
						onClose={close}
					/>
				) : null}
			</MentionProvider>
		</ChatActorProvider>
	)
}
