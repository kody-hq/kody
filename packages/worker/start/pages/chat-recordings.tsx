/** @jsxImportSource @emotion/react */
import { useCallback, useRef, useState } from 'react'
import { chatTranscriptType } from '#universal/chat-protocol.ts'
import type { ChatEvent, ChatSnapshot } from '#universal/kody-chat.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { Button } from '../components/button.tsx'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { Checkbox } from '../components/choice-controls.tsx'
import { Dialog, DialogActions } from '../components/dialog.tsx'
import { Inline, Stack } from '../components/layout.tsx'
import {
	useExternalInstanceSync,
	useResourceLifetime,
} from '../lib/primitives.ts'
import { ArchivedConversation } from './chat/archive.tsx'
import { Captions } from './chat/captions.tsx'
import { bindChatPlayer } from './chat/attachments.tsx'
import { ChatBroadcast, type BroadcastSource } from './chat/broadcast.ts'
import {
	chatIcon,
	ChatError,
	actorDetails,
	muted,
	narrowChat,
} from './chat/shared.tsx'

type MediaEvent = Extract<ChatEvent, { type: 'media' }>

export function Recording({
	event,
	transcript,
	room,
}: {
	event: MediaEvent
	transcript?: MediaEvent
	room: ChatSnapshot['room']
}) {
	const { orgSlug, id: roomId } = room
	const [failed, setFailed] = useState(false)
	const player = useRef<HTMLMediaElement | null>(null)
	const bindPlayer = useCallback((node: HTMLMediaElement | null) => {
		player.current = node
		const release = bindChatPlayer(node)
		return () => {
			player.current = null
			release?.()
		}
	}, [])
	const [playError, setPlayError] = useState(false)
	async function playFrom(ms?: number) {
		const media = player.current
		if (!media) return
		try {
			const seconds = ms === undefined ? media.currentTime : ms / 1000
			setPlayError(false)
			if (failed) {
				setFailed(false)
				media.load()
			}
			if (Number.isFinite(seconds)) media.currentTime = seconds
			await media.play()
		} catch {
			setPlayError(true)
		}
	}
	const type = (
		event.mediaType ??
		event.attachment?.mediaType ??
		'application/octet-stream'
	).toLowerCase()
	const canRead = room.actions.includes('read_stream')
	if (event.archive)
		return (
			<ArchivedConversation key={event.streamId} event={event} room={room} />
		)
	if (canRead && type === chatTranscriptType)
		return (
			<Captions
				key={event.streamId}
				event={event}
				orgSlug={orgSlug}
				roomId={roomId}
			/>
		)
	const video = type.startsWith('video/')
	const playable = video || type.startsWith('audio/')
	const canDownload = canRead && room.actions.includes('download')
	const linkedTranscript =
		canRead && transcript?.sourceStreamId === event.streamId
			? transcript
			: undefined
	const url = `/chat-assets/${encodeURIComponent(orgSlug)}/${roomId}/${event.streamId}?stream=1`
	const label = `${event.actor.name}’s ${video ? 'video' : 'audio'} ${event.final ? 'recording' : 'broadcast'}`
	const props = {
		src: url,
		ref: bindPlayer,
		'aria-label': label,
		controls: true,
		hidden: failed,
		preload: 'none' as const,
		onError: () => setFailed(true),
	}
	return (
		<Stack gap="xs" css={{ maxWidth: '100%', overflowWrap: 'anywhere' }}>
			{event.title ? (
				<strong>
					<bdi>{event.title}</bdi>
				</strong>
			) : null}
			<Inline gap="sm" css={{ fontSize: typography.fontSize.sm }}>
				{chatIcon(video ? 'camera' : playable ? 'mic' : 'paperclip', 16)}
				<strong title={actorDetails(event.actor)}>
					<bdi>{event.actor.name}</bdi>
				</strong>
				<span css={muted}>
					{event.actor.kind === 'agent' ? 'Agent' : 'Human'} ·{' '}
					<bdi>{actorDetails(event.actor)}</bdi>
				</span>
				<span css={muted}>
					{!event.final
						? 'Live'
						: event.interrupted
							? 'Interrupted'
							: playable
								? 'Recording'
								: type === chatTranscriptType
									? 'Transcript'
									: 'Context stream'}
				</span>
				{event.audioLayout === 'tab-mic' ? (
					<span css={muted}>Tab + microphone</span>
				) : null}
				{canRead && playable && !linkedTranscript ? (
					<CopyTextButton
						variant="chip"
						idleLabel="Copy recording ID"
						value={event.streamId}
					/>
				) : null}
				{canDownload && event.final ? (
					<Button
						variant="ghost"
						iconOnly
						size="xs"
						href={url}
						download
						aria-label={playable ? 'Download recording' : 'Download stream'}
					>
						{chatIcon('download')}
					</Button>
				) : null}
			</Inline>
			{!canDownload ? (
				<span css={muted}>
					Ask a room manager for {canRead ? 'download' : 'stream'} access.
				</span>
			) : !playable ? (
				<Inline gap="sm" css={muted}>
					<bdi>{type}</bdi>
					<span>
						{event.attachment ? event.index + 1 : event.index}{' '}
						{event.index + Number(!!event.attachment) === 1 ? 'part' : 'parts'}
					</span>
					<CopyTextButton
						variant="chip"
						idleLabel="Copy stream ID"
						value={event.streamId}
					/>
				</Inline>
			) : video ? (
				// oxlint-disable-next-line jsx-a11y/media-has-caption -- The sender's live recording has no caption track.
				<video
					{...props}
					playsInline
					css={{
						width: 'min(100%, 28rem)',
						maxHeight: '40dvh',
						borderRadius: radius.md,
					}}
				/>
			) : (
				// oxlint-disable-next-line jsx-a11y/media-has-caption -- The sender's live recording has no caption track.
				<audio {...props} css={{ width: 'min(100%,28rem)' }} />
			)}
			{canDownload && failed ? (
				<Inline gap="sm" css={muted}>
					<span role="status">
						Couldn’t load this recording. If your session expired, sign in
						again.
					</span>
					<Button size="xs" variant="secondary" onClick={() => void playFrom()}>
						Retry playback
					</Button>
				</Inline>
			) : null}
			{linkedTranscript ? (
				<Captions
					key={linkedTranscript.streamId}
					orgSlug={orgSlug}
					roomId={roomId}
					event={linkedTranscript}
					playFrom={canDownload && playable && !failed ? playFrom : undefined}
				/>
			) : null}
			{canDownload && playError && !failed ? (
				<ChatError message="Couldn’t jump to that time. Try the recording controls." />
			) : null}
		</Stack>
	)
}

export function BroadcastControls({ snapshot }: { snapshot: ChatSnapshot }) {
	const { room, paused } = snapshot
	const canBroadcast =
		!paused &&
		room.actions.includes('stream') &&
		room.actions.includes('upload')
	const current = useRef<ChatBroadcast | null>(null)
	const [dialog, setDialog] = useState(false)
	const [kind, setKind] = useState<BroadcastSource>('audio')
	const [includeMic, setIncludeMic] = useState(false)
	const [state, setState] = useState<
		'idle' | 'requesting' | 'preview' | 'live' | 'finishing'
	>('idle')
	const [error, setError] = useState('')
	const [source, setSource] = useState<MediaStream>()
	const [broadcastId, setBroadcastId] = useState<string>()
	const streams = room.actions.includes('read_stream')
		? (snapshot.activeStreams ?? []).filter(
				(part) =>
					part.streamId !== broadcastId &&
					(part.mediaType === chatTranscriptType ||
						room.actions.includes('download')),
			)
		: []

	function cancel() {
		current.current?.dispose()
		current.current = null
		setState('idle')
		setSource(undefined)
		setIncludeMic(false)
		setBroadcastId(undefined)
	}
	useResourceLifetime(
		() => () => {
			current.current?.dispose()
			current.current = null
		},
		[],
	)
	useExternalInstanceSync(() => {
		if (!canBroadcast) {
			cancel()
			setError('')
		}
	}, [canBroadcast])

	function close() {
		if (state === 'requesting' || state === 'preview') cancel()
		setDialog(false)
	}

	async function start(next: BroadcastSource) {
		if (
			import.meta.env.SSR ||
			!canBroadcast ||
			(current.current && state !== 'preview')
		)
			return
		const preview = next === 'tab' && state !== 'preview'
		setError('')
		setKind(next)
		setState('requesting')
		const broadcast: ChatBroadcast =
			current.current ??
			new ChatBroadcast(room, (message) => {
				if (current.current !== broadcast) return
				cancel()
				setDialog(Boolean(message))
				if (message) setError(message)
			})
		current.current = broadcast
		setBroadcastId(broadcast.id)
		try {
			const stream = preview
				? await broadcast.chooseTab()
				: await broadcast.start(next, includeMic)
			if (current.current !== broadcast || !stream) return
			setSource(stream)
			setState(preview ? 'preview' : 'live')
		} catch (reason) {
			if (current.current !== broadcast) return
			cancel()
			setError(
				reason instanceof DOMException
					? preview
						? 'Choose a tab in the browser to preview it here.'
						: 'Check device permissions, then try again.'
					: reason instanceof Error
						? reason.message
						: 'Could not start the broadcast.',
			)
		}
	}

	function stop() {
		setState('finishing')
		current.current?.stop()
	}
	const working = state === 'requesting' || state === 'finishing'
	const label = !streams.length
		? 'Go live'
		: streams.every((part) => part.mediaType === chatTranscriptType)
			? 'Read live transcripts'
			: 'Watch live broadcasts'
	if (!canBroadcast && !streams.length) {
		if (dialog) setDialog(false)
		return null
	}
	return (
		<>
			{state === 'live' || state === 'finishing' ? (
				<Button
					title="Stop broadcast"
					aria-label="Stop broadcast"
					size="xs"
					variant="danger"
					pending={state === 'finishing'}
					onClick={stop}
				>
					{chatIcon('stop')}
					<span css={{ [narrowChat]: { display: 'none' } }}>End live</span>
				</Button>
			) : (
				<Button
					iconOnly={!streams.length}
					variant={streams.length ? 'secondary' : 'ghost'}
					aria-label={label}
					title={label}
					onClick={() => setDialog(true)}
				>
					{chatIcon('camera')}
					{streams.length ? <span>Live</span> : null}
				</Button>
			)}
			{!import.meta.env.SSR && dialog ? (
				<Dialog
					open
					title={
						state === 'preview'
							? 'Review your tab'
							: state === 'live'
								? 'You’re live'
								: streams.length
									? 'Live in this conversation'
									: 'Go live'
					}
					onClose={close}
					size="md"
				>
					<Stack gap="md">
						{error ? (
							<ChatError message={error} dismiss={() => setError('')} />
						) : null}
						{streams.map((event) => (
							<Recording key={event.streamId} event={event} room={room} />
						))}
						{(state === 'preview' || state === 'live') &&
						source?.getVideoTracks().length ? (
							<video
								muted
								autoPlay
								playsInline
								aria-label={
									kind === 'tab' ? 'Your tab preview' : 'Your camera preview'
								}
								ref={(node) => {
									if (node) node.srcObject = source
								}}
								css={{
									width: '100%',
									maxHeight: '40dvh',
									borderRadius: radius.md,
								}}
							/>
						) : null}
						{state === 'preview' ? (
							<Stack gap="sm">
								<p css={{ ...muted, color: colors.text }}>
									Only you can see this preview.{' '}
									{source?.getAudioTracks().length
										? 'Tab audio is included.'
										: 'Tab audio is off. To include it, choose the tab again and enable audio in the picker.'}
								</p>
								<label
									css={{
										display: 'flex',
										alignItems: 'center',
										gap: spacing.sm,
									}}
								>
									<Checkbox
										checked={includeMic}
										onChange={(event) =>
											setIncludeMic(event.currentTarget.checked)
										}
									/>
									Include my microphone
								</label>
							</Stack>
						) : null}
						{state === 'live' ? (
							<p css={{ ...muted, color: colors.text }}>
								{kind === 'tab'
									? 'Your tab is live.'
									: kind === 'camera'
										? 'Your camera and microphone are live.'
										: 'Your microphone is live.'}{' '}
								You can close this panel and keep chatting.
							</p>
						) : null}
						{state === 'live' &&
						broadcastId &&
						room.actions.includes('read_stream') ? (
							// Reserve the space while the first part uploads. A reader can
							// follow this ID as soon as the room confirms that part.
							<div
								css={{
									visibility: snapshot.activeStreams?.some(
										(part) => part.streamId === broadcastId,
									)
										? 'visible'
										: 'hidden',
								}}
							>
								<CopyTextButton
									variant="chip"
									idleLabel="Copy recording ID"
									value={broadcastId}
								/>
							</div>
						) : null}
						{(state === 'idle' || state === 'preview') && canBroadcast ? (
							<p css={muted}>
								Get everyone’s consent before recording. People and agents with
								playback access to{' '}
								<strong>
									<bdi>{room.name}</bdi>
								</strong>{' '}
								can follow along and replay the recording later. It uses
								workspace storage and credits.
							</p>
						) : null}
						{working ? (
							<span role="status" css={{ ...muted, paddingBlock: spacing.sm }}>
								{state === 'requesting'
									? 'Waiting for device access…'
									: 'Saving the last part…'}
							</span>
						) : null}
					</Stack>
					<DialogActions>
						<Button variant="ghost" onClick={close}>
							{state === 'requesting' || state === 'preview'
								? 'Cancel'
								: 'Close'}
						</Button>
						{state === 'preview' && canBroadcast ? (
							<Button onClick={() => void start('tab')}>Start sharing</Button>
						) : null}
						{state === 'live' ? (
							<Button variant="danger" onClick={stop}>
								End broadcast
							</Button>
						) : null}
						{state === 'idle' && canBroadcast ? (
							<>
								{!import.meta.env.SSR &&
								typeof navigator.mediaDevices?.getDisplayMedia ===
									'function' ? (
									<Button variant="secondary" onClick={() => void start('tab')}>
										{chatIcon('tab')}Share a tab
									</Button>
								) : null}
								<Button variant="secondary" onClick={() => void start('audio')}>
									{chatIcon('mic')}Start audio
								</Button>
								<Button onClick={() => void start('camera')}>
									{chatIcon('camera')}Start video
								</Button>
							</>
						) : null}
					</DialogActions>
				</Dialog>
			) : null}
		</>
	)
}
