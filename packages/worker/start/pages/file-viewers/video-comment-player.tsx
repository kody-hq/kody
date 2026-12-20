import { css } from '@tokenami/css'
import { WorkspaceFileStatus } from '../workspace-file-status.tsx'
import { useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { useHotkeys } from '@tanstack/react-hotkeys'
import { appHotkeys, mediaSeekDigits } from '../../commands/hotkeys.ts'
import { ShortcutContext } from '../../commands/shortcut-context.tsx'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { videoTime, type FileThread } from '#universal/file-collaboration.ts'
import { CommentIcon } from '../file-comments.tsx'
import { Button } from '../../components/button.tsx'

const markerButtonCss = {
	'--background': 'transparent',
	'--border': '0',
	'--border-radius': '5px',
	'--padding': `${spacing.xs} ${spacing.sm}`,
	'--color': 'currentColor',
	'--cursor': 'pointer',
	'--min-height': '28px',
	'--white-space': 'nowrap',
	'--enabled-hover_background': colors.borderSubtle,
	'--focus-visible_outline': `2px solid ${colors.primary}`,
	'--disabled_opacity': 0.45,
	'--disabled_cursor': 'default',
}

const rates = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]
const frameSeconds = 1 / 30

function subscribeToFocus(notify: () => void) {
	document.addEventListener('focusin', notify)
	document.addEventListener('focusout', notify)
	return () => {
		document.removeEventListener('focusin', notify)
		document.removeEventListener('focusout', notify)
	}
}

/**
 * The player is the page's primary media, so it has the keyboard while focus
 * is inside it or on nothing at all. Focus in any other control (a comment
 * box, the file list, a menu) gives the keys back to that control.
 */
function usePlayerHasKeyboard(player: RefObject<HTMLElement | null>) {
	return useSyncExternalStore(
		subscribeToFocus,
		() => {
			const focused = document.activeElement
			return (
				!focused ||
				focused === document.body ||
				Boolean(player.current?.contains(focused))
			)
		},
		() => false,
	)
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
	const Media = audio ? 'audio' : 'video'
	const player = useRef<HTMLDivElement>(null)
	const [time, setTime] = useState(0)
	const [duration, setDuration] = useState(0)
	const [showMarkers, setShowMarkers] = useState(true)
	const [playing, setPlaying] = useState(false)
	const [muted, setMuted] = useState(false)
	const [error, setError] = useState('')
	const [failed, setFailed] = useState(false)
	const [rate, setRate] = useState(1)
	const hasKeyboard = usePlayerHasKeyboard(player)
	function seek(seconds: number) {
		const element = video.current
		if (!element || !duration) return
		const next = Math.max(0, Math.min(duration / 1000, seconds))
		element.currentTime = next
		setTime(Math.round(next * 1000))
	}
	const seekBy = (seconds: number) =>
		seek((video.current?.currentTime ?? 0) + seconds)
	function changeVolume(delta: number) {
		const element = video.current
		if (!element) return
		element.volume = Math.max(0, Math.min(1, element.volume + delta))
		if (delta > 0) element.muted = false
	}
	function toggleMuted() {
		if (video.current) video.current.muted = !video.current.muted
	}
	function changeRate(step: number) {
		const element = video.current
		if (!element) return
		const index = rates.indexOf(element.playbackRate)
		const next = rates[(index < 0 ? rates.indexOf(1) : index) + step]
		if (next) element.playbackRate = next
	}
	function toggleFullscreen() {
		const action = document.fullscreenElement
			? document.exitFullscreen()
			: player.current?.requestFullscreen?.()
		void action?.catch(() => setError('Could not change fullscreen mode.'))
	}
	function comment() {
		const element = video.current
		if (!element || !onComment) return
		element.pause()
		if (document.fullscreenElement === player.current)
			void document.exitFullscreen().catch(() => {})
		onComment(Math.min(duration, Math.round(element.currentTime * 1000)))
	}
	const ready = hasKeyboard && duration > 0
	// The scrubber and the Home and End keys belong to the player, not the range input.
	const onScrubber = { enabled: ready, ignoreInputs: false }
	useHotkeys([
		{
			hotkey: appHotkeys['media.toggle'],
			callback: togglePlayback,
			options: { enabled: ready },
		},
		{
			hotkey: appHotkeys['media.toggleSpace'],
			callback: togglePlayback,
			options: { enabled: ready },
		},
		{
			hotkey: appHotkeys['media.back10'],
			callback: () => seekBy(-10),
			options: { enabled: ready },
		},
		{
			hotkey: appHotkeys['media.forward10'],
			callback: () => seekBy(10),
			options: { enabled: ready },
		},
		{
			hotkey: appHotkeys['media.back5'],
			callback: () => seekBy(-5),
			options: onScrubber,
		},
		{
			hotkey: appHotkeys['media.forward5'],
			callback: () => seekBy(5),
			options: onScrubber,
		},
		{
			hotkey: appHotkeys['media.volumeUp'],
			callback: () => changeVolume(0.1),
			options: { enabled: hasKeyboard, ignoreInputs: false },
		},
		{
			hotkey: appHotkeys['media.volumeDown'],
			callback: () => changeVolume(-0.1),
			options: { enabled: hasKeyboard, ignoreInputs: false },
		},
		{
			hotkey: appHotkeys['media.mute'],
			callback: toggleMuted,
			options: { enabled: hasKeyboard },
		},
		{
			hotkey: appHotkeys['media.fullscreen'],
			callback: toggleFullscreen,
			options: { enabled: hasKeyboard && !audio },
		},
		...mediaSeekDigits.map((digit) => ({
			hotkey: appHotkeys[`media.seek${digit}`],
			callback: () => seek((duration / 1000) * (digit / 10)),
			options: { enabled: ready },
		})),
		{
			hotkey: appHotkeys['media.start'],
			callback: () => seek(0),
			options: onScrubber,
		},
		{
			hotkey: appHotkeys['media.end'],
			callback: () => seek(duration / 1000),
			options: onScrubber,
		},
		{
			hotkey: appHotkeys['media.frameBack'],
			callback: () => seekBy(-frameSeconds),
			options: { enabled: ready && !audio && !playing },
		},
		{
			hotkey: appHotkeys['media.frameForward'],
			callback: () => seekBy(frameSeconds),
			options: { enabled: ready && !audio && !playing },
		},
		{
			hotkey: appHotkeys['media.slower'],
			callback: () => changeRate(-1),
			options: { enabled: hasKeyboard },
		},
		{
			hotkey: appHotkeys['media.faster'],
			callback: () => changeRate(1),
			options: { enabled: hasKeyboard },
		},
		{
			hotkey: appHotkeys['media.comment'],
			callback: comment,
			options: { enabled: ready && Boolean(onComment) },
		},
	])
	function togglePlayback() {
		const element = video.current
		if (!element) return
		if (element.paused) {
			setError('')
			void element.play().catch(() => setError('Could not start playback.'))
		} else element.pause()
	}
	const markers = new Map<number, Array<FileThread>>()
	for (const thread of threads) {
		if (
			!duration ||
			(thread.anchor.kind !== 'video' && thread.anchor.kind !== 'audio') ||
			thread.anchor.timeMs > duration
		)
			continue
		const timeMs = thread.anchor.timeMs
		const group = markers.get(timeMs) ?? []
		group.push(thread)
		markers.set(timeMs, group)
	}
	if (failed)
		return (
			<WorkspaceFileStatus
				message="Could not play this file."
				action={{ label: 'Download', href: download }}
			/>
		)
	return (
		<ShortcutContext id="media">
			<div
				ref={player}
				tabIndex={-1}
				{...css({
					'--outline': 'none',
					'--{&:fullscreen}_display': 'flex',
					'--{&:fullscreen}_flex-direction': 'column',
					'--{&:fullscreen_video}_flex': 1,
					'--{&:fullscreen_video}_min-height': '0',
					'--{&:fullscreen_video}_max-height': 'none',
					'--border-bottom': `1px solid ${colors.border}`,
					'--overflow': 'hidden',
					'--background': colors.surface,
				})}
			>
				<Media
					ref={(element) => {
						video.current = element
					}}
					aria-label={name}
					src={src}
					playsInline={!audio}
					preload="metadata"
					onError={() => setFailed(true)}
					onPlay={() => setPlaying(true)}
					onPause={() => setPlaying(false)}
					onVolumeChange={(event) => setMuted(event.currentTarget.muted)}
					onRateChange={(event) => setRate(event.currentTarget.playbackRate)}
					onTimeUpdate={(event) =>
						setTime(Math.round(event.currentTarget.currentTime * 1000))
					}
					onDurationChange={(event) => {
						const seconds = event.currentTarget.duration
						setDuration(
							Number.isFinite(seconds) ? Math.floor(seconds * 1000) : 0,
						)
					}}
					{...css({
						'--display': audio ? 'none' : 'block',
						'--width': '100%',
						'--max-height': '65vh',
						'--aspect-ratio': '16 / 9',
						'--object-fit': 'contain',
						'--background': '#101114',
					})}
				/>
				<div
					{...css({ '--padding': `${spacing.sm} ${spacing.md} ${spacing.sm}` })}
				>
					<div
						{...css({
							'--position': 'relative',
							'--display': 'grid',
							'--margin-inline': spacing.sm,
							'--padding-top': spacing.lg,
						})}
					>
						<input
							type="range"
							aria-label={audio ? 'Audio progress' : 'Video progress'}
							aria-valuetext={`${videoTime(time, true)} of ${videoTime(duration, true)}`}
							min={0}
							max={duration || 1}
							step={1}
							value={Math.min(time, duration)}
							disabled={!duration}
							onChange={(event) => {
								const next = event.currentTarget.valueAsNumber
								if (video.current) video.current.currentTime = next / 1000
								setTime(next)
							}}
							{...css({
								'--width': 'calc(100% + 14px)',
								'--margin': `0 calc(-1 * ${spacing.sm})`,
								'--height': '20px',
								'--accent-color': colors.primary,
								'--cursor': 'pointer',
							})}
						/>
						{showMarkers &&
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
												if (document.fullscreenElement === player.current)
													void document.exitFullscreen().catch(() => {})
												onSelect(thread)
											}}
											{...css(markerButtonCss, {
												'--position': 'absolute',
												'--top': '0',
												'--left': `${(at / duration) * 100}%`,
												'--transform': 'translateX(-50%)',
												'--width': '22px',
												'--height': '20px',
												'--min-height': '0',
												'--padding': 0,
												'--z-index': index >= 0 ? 1 : undefined,
												'--{&:hover,&:focus-visible}_z-index': 2,
												'--display': 'grid',
												'--place-items': 'center',
												'--color':
													index >= 0 ? colors.primary : colors.textMuted,
											})}
										>
											<CommentIcon />
										</button>
									)
								})}
					</div>
					<div
						{...css({
							'--display': 'flex',
							'--align-items': 'center',
							'--gap': spacing.xs,
							'--flex-wrap': 'wrap',
							'--font-size': '12px',
						})}
					>
						<Button
							type="button"
							variant="ghost"
							size="xs"
							iconOnly
							disabled={!duration}
							onClick={togglePlayback}
							aria-label={playing ? 'Pause' : 'Play'}
							title={playing ? 'Pause' : 'Play'}
						>
							<svg
								aria-hidden="true"
								width="15"
								height="15"
								viewBox="0 0 16 16"
								fill="currentColor"
								{...css({ '--display': 'block' })}
							>
								<path
									d={playing ? 'M4 3h3v10H4zm5 0h3v10H9z' : 'M5 3l8 5-8 5z'}
								/>
							</svg>
						</Button>
						<span
							{...css({
								'--color': colors.textMuted,
								'--font-variant-numeric': 'tabular-nums',
							})}
						>
							{videoTime(time)} / {videoTime(duration)}
						</span>
						{rate !== 1 && (
							<span
								aria-label={`Playback speed ${rate}x`}
								{...css({ '--color': colors.textMuted })}
							>
								{rate}x
							</span>
						)}
						<div {...css({ '--flex': 1 })} />
						<Button
							type="button"
							variant="ghost"
							size="xs"
							onClick={toggleMuted}
						>
							{muted ? 'Unmute' : 'Mute'}
						</Button>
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
							<Button
								type="button"
								size="xs"
								{...css({ '--font-variant-numeric': 'tabular-nums' })}
								disabled={!duration}
								onClick={comment}
							>
								<CommentIcon /> Comment at {videoTime(time)}
							</Button>
						)}
						{!audio && (
							<Button
								type="button"
								variant="ghost"
								size="xs"
								onClick={toggleFullscreen}
							>
								Fullscreen
							</Button>
						)}
					</div>
					{error && (
						<p
							role="status"
							{...css({
								'--color': colors.danger,
								'--margin': `${spacing.sm} ${spacing.sm} 0`,
								'--font-size': '12px',
							})}
						>
							{error}
						</p>
					)}
				</div>
			</div>
		</ShortcutContext>
	)
}
