/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import { readChatStreamPart } from '#start/server/chat'
import type { ChatCue, ChatEvent } from '#universal/kody-chat.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { Button } from '../../components/button.tsx'
import { CopyTextButton } from '../../components/copy-text-button.tsx'
import { Inline, Stack } from '../../components/layout.tsx'
import { actorDetails, ChatError, muted } from './shared.tsx'

type Part = Extract<ChatEvent, { type: 'media' }>

function elapsed(ms: number) {
	const s = Math.floor(ms / 1000)
	return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0')
}

function speakerLabel(
	speaker: ChatCue['speaker'],
	layout: Part['audioLayout'],
) {
	switch (speaker.kind) {
		case 'unknown':
			return 'Unknown speaker'
		case 'channel':
			if (layout === 'tab-mic' && speaker.channel < 2)
				return speaker.channel === 0 ? 'Tab audio' : 'Microphone'
			return 'Channel ' + (speaker.channel + 1)
		case 'diarized':
			return 'Speaker ' + (speaker.cluster + 1)
		case 'provider':
			return (speaker.name ?? speaker.id) + ' · ' + speaker.provider
	}
}

// Start with the supplied live part. Paging is explicit and keeps one page in
// memory. A subsequent live update must not move a reader off an earlier cue.
export function Captions({
	event,
	playFrom,
	orgSlug,
	roomId,
}: {
	event: Part
	playFrom?: (ms: number) => Promise<void>
	orgSlug: string
	roomId: string
}) {
	const [selected, setSelected] = useState<Part>()
	const [pending, setPending] = useState(false)
	const [failed, setFailed] = useState(false)
	const part = selected ?? event
	const last = event.cues ? event.index : Math.max(0, event.index - 1)
	async function show(from: number) {
		if (pending) return
		setFailed(false)
		if (from === event.index && event.cues) {
			setSelected(undefined)
			return
		}
		setPending(true)
		try {
			const previous = await readChatStreamPart({
				data: { orgSlug, room_id: roomId, stream_id: event.streamId, from },
			})
			if (
				!previous?.cues ||
				previous.streamId !== event.streamId ||
				previous.index !== from
			)
				throw new Error('Transcript part unavailable.')
			setSelected(previous)
		} catch {
			setFailed(true)
		} finally {
			setPending(false)
		}
	}

	return (
		<Stack
			gap="sm"
			css={{ maxWidth: '42rem', minWidth: 0, overflowWrap: 'anywhere' }}
		>
			<Inline gap="sm" css={{ fontSize: typography.fontSize.sm }}>
				<strong>
					<bdi>{event.title ?? 'Transcript'}</bdi>
				</strong>
				<span css={muted}>
					{event.interrupted ? 'Interrupted · ' : event.final ? '' : 'Live · '}
					Published by{' '}
					<bdi title={actorDetails(event.actor)}>{event.actor.name}</bdi>
				</span>
			</Inline>
			{part.cues ? (
				<Stack
					gap="sm"
					css={{
						maxHeight: '40dvh',
						overflowY: 'auto',
						paddingInlineEnd: spacing.xs,
					}}
				>
					{part.cues.map(({ start_ms, end_ms, text, speaker }, i) => (
						<div
							key={part.index + '-' + i}
							css={{
								display: 'grid',
								gridTemplateColumns:
									'minmax(2.75rem, max-content) minmax(0, 1fr)',
								columnGap: spacing.sm,
							}}
						>
							{playFrom ? (
								<Button
									size="xs"
									variant="ghost"
									aria-label={'Play recording from ' + elapsed(start_ms)}
									title={'Play recording from ' + elapsed(start_ms)}
									css={{
										alignSelf: 'start',
										color: colors.primaryText,
										fontVariantNumeric: 'tabular-nums',
									}}
									onClick={() => void playFrom(start_ms)}
								>
									{elapsed(start_ms)}
								</Button>
							) : (
								<span
									title={elapsed(start_ms) + ' – ' + elapsed(end_ms)}
									css={{ ...muted, fontVariantNumeric: 'tabular-nums' }}
								>
									{elapsed(start_ms)}
								</span>
							)}
							<div>
								<strong
									css={{
										fontSize: typography.fontSize.sm,
										color: colors.primaryText,
									}}
									title={speaker.kind === 'provider' ? speaker.id : undefined}
								>
									<bdi>{speakerLabel(speaker, part.audioLayout)}</bdi>
								</strong>
								<div dir="auto" css={{ whiteSpace: 'pre-wrap' }}>
									{text}
								</div>
							</div>
						</div>
					))}
				</Stack>
			) : null}
			<Inline gap="xs">
				{!part.cues ? (
					<Button size="xs" pending={pending} onClick={() => void show(0)}>
						Read transcript
					</Button>
				) : last > 0 ? (
					<>
						{part.index > 1 ? (
							<Button
								size="xs"
								variant="ghost"
								disabled={pending}
								onClick={() => void show(0)}
							>
								First
							</Button>
						) : null}
						<Button
							size="xs"
							variant="ghost"
							disabled={pending || part.index === 0}
							onClick={() => void show(part.index - 1)}
						>
							Previous
						</Button>
						<span css={muted}>
							Part {part.index + 1} of {last + 1}
						</span>
						<Button
							size="xs"
							variant="ghost"
							disabled={pending || part.index >= last}
							onClick={() => void show(part.index + 1)}
						>
							Next
						</Button>
						{part.index < last - 1 ? (
							<Button
								size="xs"
								variant="ghost"
								disabled={pending}
								onClick={() => void show(last)}
							>
								Latest
							</Button>
						) : null}
					</>
				) : null}
				<CopyTextButton
					variant="chip"
					idleLabel="Copy transcript ID"
					value={event.streamId}
				/>
				{event.sourceStreamId ? (
					<CopyTextButton
						variant="chip"
						idleLabel="Copy recording ID"
						value={event.sourceStreamId}
					/>
				) : null}
			</Inline>
			<span css={muted}>Speaker labels are unverified.</span>
			{failed ? (
				<ChatError message="Couldn’t read that part. Check access and try again." />
			) : null}
		</Stack>
	)
}
