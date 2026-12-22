/** @jsxImportSource @emotion/react */
import { useRef, useState } from 'react'
import type { ChatEvent, ChatSnapshot } from '#universal/kody-chat.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { Button } from '../components/button.tsx'
import { Dialog, DialogActions } from '../components/dialog.tsx'
import { Inline, Stack } from '../components/layout.tsx'
import {
	useExternalInstanceSync,
	useResourceLifetime,
} from '../lib/primitives.ts'
import { ChatBroadcast } from './chat/broadcast.ts'
import { chatIcon, ChatError, muted, narrowChat } from './chat/shared.tsx'

type MediaEvent = Extract<ChatEvent, { type: 'media' }>

export function Recording({
	event,
	orgSlug,
	roomId,
}: {
	event: MediaEvent
	orgSlug: string
	roomId: string
}) {
	const [failed, setFailed] = useState(false)
	const url = `/chat-assets/${encodeURIComponent(orgSlug)}/${roomId}/${event.streamId}?stream=1`
	const video = (event.mediaType ?? event.attachment?.mediaType)?.startsWith(
		'video/',
	)
	const label = `${event.actor.name}’s ${video ? 'video' : 'audio'} ${event.final ? 'recording' : 'broadcast'}`
	const props = {
		src: url,
		'aria-label': label,
		controls: true,
		preload: 'none' as const,
		onError: () => setFailed(true),
	}
	return (
		<Stack gap="xs" css={{ maxWidth: '100%' }}>
			<Inline gap="sm" css={{ fontSize: typography.fontSize.sm }}>
				{chatIcon(video ? 'camera' : 'mic', 16)}
				<strong>
					<bdi>{event.actor.name}</bdi>
				</strong>
				<span css={muted}>
					{!event.final
						? 'Live'
						: event.interrupted
							? 'Recording interrupted'
							: 'Recording'}
				</span>
				{event.final ? (
					<Button
						variant="ghost"
						iconOnly
						size="xs"
						href={url}
						download
						aria-label="Download recording"
					>
						{chatIcon('download')}
					</Button>
				) : null}
			</Inline>
			{failed ? (
				<span css={muted}>This browser couldn’t play the recording.</span>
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
				<audio {...props} css={{ maxWidth: '100%' }} />
			)}
		</Stack>
	)
}

export function BroadcastControls({ snapshot }: { snapshot: ChatSnapshot }) {
	const { room, paused } = snapshot
	const current = useRef<ChatBroadcast | null>(null)
	const [dialog, setDialog] = useState(false)
	const [state, setState] = useState<
		'idle' | 'requesting' | 'live' | 'finishing'
	>('idle')
	const [error, setError] = useState('')
	const [source, setSource] = useState<MediaStream>()
	const [broadcastId, setBroadcastId] = useState<string>()
	const streams = (snapshot.activeStreams ?? []).filter(
		(part) => part.streamId !== broadcastId,
	)

	function cancel() {
		current.current?.dispose()
		current.current = null
		setState('idle')
		setSource(undefined)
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
		if (paused || !room.canWrite) cancel()
	}, [paused, room.canWrite])

	async function start(video: boolean) {
		if (import.meta.env.SSR || current.current) return
		setError('')
		setState('requesting')
		const broadcast = new ChatBroadcast(room, (message) => {
			if (current.current !== broadcast) return
			cancel()
			setDialog(Boolean(message))
			if (message) setError(message)
		})
		current.current = broadcast
		setBroadcastId(broadcast.id)
		try {
			const stream = await broadcast.start(video)
			if (current.current !== broadcast || !stream) return
			setSource(stream)
			setState('live')
		} catch (reason) {
			if (current.current !== broadcast) return
			cancel()
			setError(
				reason instanceof DOMException
					? 'Check microphone and camera permissions, then try again.'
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
	const label = streams.length ? 'Watch live broadcasts' : 'Go live'
	if ((paused || !room.canWrite) && !streams.length && !error) return null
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
			{dialog ? (
				<Dialog
					open
					title={
						state === 'live'
							? 'You’re live'
							: streams.length
								? 'Live in this conversation'
								: 'Go live'
					}
					onClose={() => {
						if (state === 'requesting') cancel()
						setDialog(false)
					}}
					size="md"
				>
					<Stack gap="md">
						{error ? (
							<ChatError message={error} dismiss={() => setError('')} />
						) : null}
						{streams.map((event) => (
							<Recording
								key={event.streamId}
								event={event}
								orgSlug={room.orgSlug}
								roomId={room.id}
							/>
						))}
						{state === 'live' && source?.getVideoTracks().length ? (
							<video
								muted
								autoPlay
								playsInline
								aria-label="Your camera preview"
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
						{state === 'live' ? (
							<p css={{ ...muted, color: colors.text }}>
								Your{' '}
								{source?.getVideoTracks().length
									? 'camera and microphone are'
									: 'microphone is'}{' '}
								live. You can close this panel and keep chatting.
							</p>
						) : null}
						{state === 'idle' && room.canWrite && !paused ? (
							<p css={muted}>
								People and agents with access to{' '}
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
						<Button
							variant="ghost"
							onClick={() => {
								if (state === 'requesting') cancel()
								setDialog(false)
							}}
						>
							{state === 'requesting' ? 'Cancel' : 'Close'}
						</Button>
						{state === 'live' ? (
							<Button variant="danger" onClick={stop}>
								End broadcast
							</Button>
						) : null}
						{state === 'idle' && room.canWrite && !paused ? (
							<>
								<Button variant="secondary" onClick={() => void start(false)}>
									{chatIcon('mic')}Start audio
								</Button>
								<Button onClick={() => void start(true)}>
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
