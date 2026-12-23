/** @jsxImportSource @emotion/react */
import { createContext, useContext, useRef, useState } from 'react'
import type { ChatCue, ChatEvent } from '#universal/kody-chat.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { Button } from '../../components/button.tsx'
import { CopyTextButton } from '../../components/copy-text-button.tsx'
import { Inline, Stack } from '../../components/layout.tsx'
import { useLayoutMeasure } from '../../lib/primitives.ts'
import { MentionName } from './mention-name.tsx'
import { readStreamPart } from './read.ts'
import { bottomPosition } from './scroll.ts'
import { actorDetails, ChatError, clipped, muted } from './shared.tsx'

type Part = Extract<ChatEvent, { type: 'media' }>

// While reading back, keep this source selected even if another publisher
// sends a newer cue for the same recording.
export const TranscriptBrowsing = createContext<
	((part?: Part) => void) | undefined
>(undefined)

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

// The room shows a single live line. The open thread keeps only the last
// few received parts and one explicit page if the reader has scrolled back.
export function Captions({
	compact,
	event,
	playFrom,
	orgSlug,
	roomId,
}: {
	event: Part
	compact?: boolean
	playFrom?: (ms: number) => Promise<void>
	orgSlug: string
	roomId: string
}) {
	const browse = useContext(TranscriptBrowsing)
	const panel = useRef<HTMLDivElement>(null)
	const [selected, setSelected] = useState<Part>()
	const [pending, setPending] = useState(false)
	const [failed, setFailed] = useState(false)
	const scroller = useRef<HTMLDivElement>(null)
	const [recent, setRecent] = useState<Array<Part>>(() =>
		event.cues && !compact ? [event] : [],
	)
	const [reading, setReading] = useState<Array<Part>>()
	if (!compact && event.cues && recent.at(-1)?.sequence !== event.sequence)
		setRecent([...recent.slice(-3), event])
	const part = selected ?? reading?.at(-1) ?? event
	const visible = reading ?? (selected || !recent.length ? [part] : recent)
	useLayoutMeasure(() => {
		const node = scroller.current
		if (node && !reading) node.scrollTop = selected ? 0 : node.scrollHeight
	}, [selected, reading, selected || reading ? null : event.sequence])
	// A scroll during a failed page request can establish a new reading
	// position. Only release the temporary hold if we're still following live.
	useLayoutMeasure(() => {
		if (failed && !selected && !reading) browse?.()
	}, [failed])
	const last = event.cues ? event.index : Math.max(0, event.index - 1)
	async function show(from: number) {
		if (pending) return
		setFailed(false)
		if (from === event.index && event.cues) {
			browse?.()
			setReading(undefined)
			setSelected(undefined)
			return
		}
		browse?.(event)
		setPending(true)
		try {
			const previous = await readStreamPart({
				orgSlug,
				room_id: roomId,
				stream_id: event.streamId,
				from,
			})
			if (
				!previous?.cues ||
				previous.streamId !== event.streamId ||
				previous.index !== from
			)
				throw new Error('Transcript part unavailable.')
			if (!panel.current) return
			setReading(undefined)
			setSelected(previous)
			if (from === last) browse?.()
		} catch {
			if (!panel.current) return
			setFailed(true)
		} finally {
			setPending(false)
		}
	}

	if (compact) {
		const cue = event.cues?.at(-1)
		const preview = cue?.text ?? event.captionPreview
		return (
			<div
				css={{
					minWidth: 0,
					maxWidth: '100%',
					fontSize: typography.fontSize.sm,
				}}
			>
				<Inline gap="xs" wrap={false}>
					<strong css={clipped}>
						<bdi>
							{event.title ?? (event.final ? 'Transcript' : 'Live transcript')}
						</bdi>
					</strong>
					<span css={{ ...muted, ...clipped }}>
						· <MentionName actor={event.actor} />
					</span>
					{cue ? (
						<span
							css={{
								...muted,
								flexShrink: 0,
								fontVariantNumeric: 'tabular-nums',
							}}
						>
							{elapsed(cue.start_ms)}
						</span>
					) : null}
				</Inline>
				{preview ? (
					<div dir="auto" css={clipped}>
						<bdi>{preview}</bdi>
					</div>
				) : null}
			</div>
		)
	}
	return (
		<Stack
			ref={panel}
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
					<span title={actorDetails(event.actor)}>
						<MentionName actor={event.actor} />
					</span>
				</span>
			</Inline>
			{part.cues ? (
				<Stack
					ref={scroller}
					gap="sm"
					aria-label="Meeting transcript"
					role="log"
					aria-live="polite"
					aria-relevant="additions"
					onScroll={(e) => {
						if (selected || (event.final && !reading)) return
						if (bottomPosition(e.currentTarget) !== null) {
							if (reading) browse?.()
							setReading(undefined)
						} else if (!reading) {
							browse?.(event)
							setReading(visible)
						}
					}}
					css={{
						maxHeight: '40dvh',
						overflowY: 'auto',
						paddingInlineEnd: spacing.xs,
					}}
				>
					{visible.flatMap(
						(page) =>
							page.cues?.map(({ start_ms, end_ms, text, speaker }, i) => (
								<div
									key={page.index + '-' + i}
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
											title={
												speaker.kind === 'provider' ? speaker.id : undefined
											}
										>
											<bdi>{speakerLabel(speaker, part.audioLayout)}</bdi>
										</strong>
										<div dir="auto" css={{ whiteSpace: 'pre-wrap' }}>
											{text}
										</div>
									</div>
								</div>
							)) ?? [],
					)}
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
						{(reading || selected) && (part.index < last || !event.final) ? (
							<Button
								size="xs"
								variant="ghost"
								disabled={pending}
								onClick={() => void show(last)}
							>
								{event.final ? 'Latest' : 'Follow live'}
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
