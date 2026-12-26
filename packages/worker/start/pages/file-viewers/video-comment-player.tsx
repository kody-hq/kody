/** @jsxImportSource @emotion/react */
import { useState, type RefObject } from 'react'
import { useHotkey } from '@tanstack/react-hotkeys'
import { appHotkeys } from '../../commands/hotkeys.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { videoTime, type FileThread } from '#universal/file-collaboration.ts'
import { Button } from '../../components/button.tsx'
import { MediaPlayer } from '../../components/media-player.tsx'
import { CommentIcon } from '../file-comments.tsx'
import {
	WorkspaceFileStatus,
	WorkspaceFileStatusPane,
} from '../workspace-file-status.tsx'

const markerButtonCss = {
	background: 'transparent',
	border: 0,
	borderRadius: 5,
	padding: `${spacing.xs} ${spacing.sm}`,
	color: 'inherit',
	cursor: 'pointer',
	font: 'inherit',
	minHeight: 28,
	whiteSpace: 'nowrap' as const,
	'&:not(:disabled):hover': { background: colors.borderSubtle },
	'&:focus-visible': { outline: `2px solid ${colors.primary}` },
	'&:disabled': { opacity: 0.45, cursor: 'default' },
}

export function VideoCommentPlayer({
	video,
	audio = false,
	src,
	download,
	name,
	threads,
	activeId,
	onSelect,
	onComment,
}: {
	video: RefObject<HTMLMediaElement | null>
	audio?: boolean
	src: string
	download: string
	name: string
	threads: Array<FileThread>
	activeId: string | null
	onSelect: (thread: FileThread) => void
	onComment?: (timeMs: number) => void
}) {
	const [showMarkers, setShowMarkers] = useState(true)
	return (
		<MediaPlayer
			primary
			mediaRef={video}
			audio={audio}
			src={src}
			name={name}
			fallback={
				<WorkspaceFileStatusPane value>
					<WorkspaceFileStatus
						message="Could not play this file."
						action={{ label: 'Download', href: download }}
					/>
				</WorkspaceFileStatusPane>
			}
			renderExtras={({ time, duration, hasKeyboard }) => {
				function exitFullscreen() {
					if (document.fullscreenElement?.contains(video.current))
						void document.exitFullscreen().catch(() => {})
				}
				function comment() {
					const element = video.current
					if (!element || !onComment) return
					element.pause()
					exitFullscreen()
					onComment(Math.min(duration, Math.round(element.currentTime * 1000)))
				}
				const markers = new Map<number, Array<FileThread>>()
				for (const thread of threads) {
					if (
						!duration ||
						(thread.anchor.kind !== 'video' &&
							thread.anchor.kind !== 'audio') ||
						thread.anchor.timeMs > duration
					)
						continue
					const timeMs = thread.anchor.timeMs
					const group = markers.get(timeMs) ?? []
					group.push(thread)
					markers.set(timeMs, group)
				}

				return {
					markers:
						showMarkers &&
						[...markers.entries()]
							.sort(([a], [b]) => a - b)
							.map(([at, group]) => {
								const index = group.findIndex(
									(thread) => thread.id === activeId,
								)
								const thread = group[(index + 1) % group.length]!
								const label = `Jump to ${group.length === 1 ? 'comment' : `${group.length} comments`} at ${videoTime(at, true)}`
								return (
									// oxlint-disable-next-line kody-custom/prefer-shared-button -- timeline marker positioned over the scrubber
									<button
										key={at}
										type="button"
										aria-label={label}
										aria-pressed={index >= 0}
										title={label}
										onClick={() => {
											exitFullscreen()
											onSelect(thread)
										}}
										css={{
											...markerButtonCss,
											position: 'absolute',
											top: 0,
											left: `${(at / duration) * 100}%`,
											transform: 'translateX(-50%)',
											width: 22,
											height: 20,
											minHeight: 0,
											padding: 0,
											zIndex: index >= 0 ? 1 : undefined,
											'&:hover, &:focus-visible': { zIndex: 2 },
											display: 'grid',
											placeItems: 'center',
											color: index >= 0 ? colors.primary : colors.textMuted,
										}}
									>
										<CommentIcon />
									</button>
								)
							}),
					controls: (
						<>
							{markers.size > 0 && (
								<Button
									type="button"
									variant="ghost"
									size="xs"
									onClick={() => setShowMarkers((value) => !value)}
								>
									{showMarkers ? 'Hide markers' : 'Show markers'}
								</Button>
							)}
							{onComment && (
								<CommentButton
									time={time}
									disabled={!duration}
									hasKeyboard={hasKeyboard}
									comment={comment}
								/>
							)}
						</>
					),
				}
			}}
		/>
	)
}

function CommentButton({
	time,
	disabled,
	hasKeyboard,
	comment,
}: {
	time: number
	disabled: boolean
	hasKeyboard: boolean
	comment: () => void
}) {
	useHotkey(appHotkeys['media.comment'], comment, {
		enabled: hasKeyboard && !disabled,
	})
	return (
		<Button
			type="button"
			size="xs"
			css={{ fontVariantNumeric: 'tabular-nums' }}
			disabled={disabled}
			onClick={comment}
		>
			<CommentIcon /> Comment at {videoTime(time)}
		</Button>
	)
}
