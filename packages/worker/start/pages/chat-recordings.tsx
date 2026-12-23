/** @jsxImportSource @emotion/react */
import { useRef, useState } from 'react'
import { toast } from '#client/toast.ts'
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
import { MediaPlayer } from '../components/media-player.tsx'
import {
	useExternalInstanceSync,
	useResourceLifetime,
} from '../lib/primitives.ts'
import {
	MentionDetails,
	MentionName,
	DismissOnMention,
} from './chat/mention-name.tsx'
import { ArchivedConversation } from './chat/archive.tsx'
import { Captions } from './chat/captions.tsx'
import { ChatBroadcast, type BroadcastSource } from './chat/broadcast.ts'
import { LocalCaptionControls } from './chat/local-captions-controls.tsx'
import type { CaptionSettings } from './chat/local-captions.ts'
import { joinedBots } from './chat/mentions.tsx'
import {
	chatIcon,
	ChatError,
	actorDetails,
	useRoomActor,
	muted,
	narrowChat,
} from './chat/shared.tsx'

type MediaEvent = Extract<ChatEvent, { type: 'media' }>

export function Recording({
	compact,
	event,
	transcript,
	room,
}: {
	event: MediaEvent
	compact?: boolean
	transcript?: MediaEvent
	room: ChatSnapshot['room']
}) {
	const { orgSlug, id: roomId } = room
	const actor = useRoomActor(event.actor)
	const playFrom = useRef<(ms: number) => Promise<void>>(null)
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
				compact={compact}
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
	const label = `${actor.name}’s ${video ? 'video' : 'audio'} ${event.final ? 'recording' : 'broadcast'}`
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
					<MentionName actor={event.actor} />
				</strong>
				<span css={muted}>
					{event.actor.kind === 'agent' ? 'Agent' : 'Human'} ·{' '}
					<MentionDetails actor={actor} />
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
			) : (
				<MediaPlayer
					key={url}
					src={url}
					name={label}
					audio={!video}
					live={!event.final}
					playFromRef={playFrom}
				/>
			)}
			{linkedTranscript ? (
				<Captions
					compact={compact}
					key={linkedTranscript.streamId}
					orgSlug={orgSlug}
					roomId={roomId}
					event={linkedTranscript}
					playFrom={
						canDownload && playable && event.final
							? async (ms) => playFrom.current?.(ms)
							: undefined
					}
				/>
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
	const [captions, setCaptions] = useState<CaptionSettings>()
	const [state, setState] = useState<
		'idle' | 'requesting' | 'preview' | 'live' | 'finishing'
	>('idle')
	const [error, setError] = useState('')
	const [source, setSource] = useState<MediaStream>()
	const [broadcastId, setBroadcastId] = useState<string>()
	const canTranscribe = room.actions.includes('transcribe')
	const bots = captions?.voiceTargets.length
		? joinedBots(snapshot.participants)
		: undefined
	const lostMention =
		!!captions?.voiceTargets.length && !room.actions.includes('mention')
	const targetsChanged = captions?.voiceTargets.some(
		({ handle, participant_id }) =>
			!room.actions.includes('mention') ||
			bots?.get(handle)?.id !== participant_id,
	)
	const hasAudio =
		state !== 'preview' || includeMic || !!source?.getAudioTracks().length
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
		setCaptions(undefined)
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
		} else if (!canTranscribe || lostMention) {
			current.current?.revokeCaptions()
			setCaptions(undefined)
		} else if (targetsChanged && captions && bots) {
			current.current?.retainCaptionTargets(bots)
			setCaptions({
				...captions,
				voiceTargets: captions.voiceTargets.filter(
					({ handle, participant_id }) =>
						bots.get(handle)?.id === participant_id,
				),
			})
		}
	}, [canBroadcast, canTranscribe, lostMention, targetsChanged, captions, bots])

	function close() {
		if (state === 'requesting' || state === 'preview') cancel()
		if (state === 'idle') setCaptions(undefined)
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
				setError(message ?? '')
			})
		current.current = broadcast
		setBroadcastId(broadcast.id)
		try {
			const request =
				captions && canTranscribe && !lostMention && hasAudio
					? {
							...captions,
							voiceTargets: captions.voiceTargets.filter(
								({ handle, participant_id }) =>
									bots?.get(handle)?.id === participant_id,
							),
							failed(message: string) {
								if (current.current !== broadcast) return
								setCaptions(undefined)
								const warning = 'Captions stopped. ' + message
								setError(warning)
								// People can close the panel and chat while recording.
								toast.error(warning, { duration: null })
							},
						}
					: undefined
			const stream = preview
				? await broadcast.chooseTab()
				: await broadcast.start(next, includeMic, request, room.actions)
			if (current.current !== broadcast || !stream) return
			if (preview && !stream.getAudioTracks().length) setCaptions(undefined)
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
							<DismissOnMention key={event.streamId} close={close}>
								<Recording
									event={event}
									room={room}
									compact={
										!!broadcastId && event.sourceStreamId === broadcastId
									}
								/>
							</DismissOnMention>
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
										onChange={(event) => {
											setIncludeMic(event.currentTarget.checked)
											if (
												!event.currentTarget.checked &&
												!source?.getAudioTracks().length
											)
												setCaptions(undefined)
										}}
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
								{captions ? 'Sharing on-device captions. ' : null}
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
						{(state === 'idle' || state === 'preview') &&
						canBroadcast &&
						canTranscribe ? (
							hasAudio ? (
								<LocalCaptionControls
									snapshot={snapshot}
									settings={captions}
									onChange={setCaptions}
								/>
							) : (
								<p css={muted}>Captions need tab audio or your microphone.</p>
							)
						) : null}
						{(state === 'idle' || state === 'preview') && canBroadcast ? (
							<p css={muted}>
								Get everyone’s consent before recording
								{captions ? ' and sharing captions' : ''}. People and agents
								with playback access to{' '}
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
