/** @jsxImportSource @emotion/react */
import {
	useCallback,
	useImperativeHandle,
	useRef,
	useState,
	useSyncExternalStore,
	type ReactNode,
	type Ref,
	type RefObject,
	type SyntheticEvent,
} from 'react'
import { useHotkeys } from '@tanstack/react-hotkeys'
import { appHotkeys, mediaSeekDigits } from '../commands/hotkeys.ts'
import { ShortcutContext } from '../commands/shortcut-context.tsx'
import { colors, radius, spacing } from '#universal/styles/tokens.ts'
import { videoTime } from '#universal/media-time.ts'
import { Button } from './button.tsx'
import { Inline } from './layout.tsx'

const rates = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]
const frameSeconds = 1 / 30

// A local poster gives on-demand video a visible play target without fetching
// a thumbnail or any of the private media.
const playPoster =
	'data:image/svg+xml,' +
	encodeURIComponent(
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><circle cx="160" cy="90" r="24" fill="white" fill-opacity=".16"/><path d="M154 79l17 11-17 11z" fill="white"/></svg>',
	)

function durationMs(media: HTMLMediaElement) {
	return Number.isFinite(media.duration) ? Math.floor(media.duration * 1000) : 0
}

// Inline players only observe focus in their own subtree. The main player
// also handles shortcuts when no other control on the page has focus.
function usePlayerHasKeyboard(
	player: RefObject<HTMLElement | null>,
	primary: boolean,
) {
	const subscribe = useCallback(
		(notify: () => void) => {
			const target = primary ? document : player.current
			target?.addEventListener('focusin', notify)
			target?.addEventListener('focusout', notify)
			return () => {
				target?.removeEventListener('focusin', notify)
				target?.removeEventListener('focusout', notify)
			}
		},
		[player, primary],
	)
	return useSyncExternalStore(
		subscribe,
		() => {
			const focused = document.activeElement
			return (
				(primary && (!focused || focused === document.body)) ||
				Boolean(player.current?.contains(focused))
			)
		},
		() => false,
	)
}

export function releaseMedia(node: HTMLMediaElement) {
	if (!node.paused) node.pause()
	// Reset the media source on removal to discard the buffer and stop loading.
	// Strict Mode can reattach the very same element before this runs.
	queueMicrotask(() => {
		if (node.isConnected) return
		node.removeAttribute('src')
		node.load()
	})
}

type MediaPlayerProps = {
	src: string
	name: string
	audio?: boolean
	live?: boolean
	/** The page's main player can preload metadata and handle keys on the body. */
	primary?: boolean
	maxVideoHeight?: number | string
	mediaRef?: RefObject<HTMLMediaElement | null>
	onExpand?: (video: HTMLMediaElement) => void
	playFromRef?: Ref<(ms: number) => Promise<void>>
	fallback?: ReactNode
	renderExtras?: (state: {
		time: number
		duration: number
		hasKeyboard: boolean
	}) => {
		markers: ReactNode
		controls: ReactNode
	}
}

export function MediaPlayer({
	src,
	name,
	audio = false,
	live = false,
	primary = false,
	maxVideoHeight = primary ? '65vh' : 'min(40dvh, 360px)',
	mediaRef,
	onExpand,
	playFromRef,
	fallback,
	renderExtras,
}: MediaPlayerProps) {
	const Media = audio ? 'audio' : 'video'
	const player = useRef<HTMLDivElement>(null)
	const media = useRef<HTMLMediaElement>(null)
	const [length, setLength] = useState(0)
	const [bufferedEnd, setBufferedEnd] = useState(0)
	const seekLimit = live ? 0 : length || bufferedEnd
	const [failed, setFailed] = useState(false)
	const bindMedia = useCallback(
		(node: HTMLMediaElement | null) => {
			if (!node) return
			media.current = node
			if (mediaRef) mediaRef.current = node
			// Metadata or an error can arrive in server HTML before hydration.
			setLength(durationMs(node))
			setFailed(Boolean(node.error))
			return () => {
				media.current = null
				if (mediaRef) mediaRef.current = null
				releaseMedia(node)
			}
		},
		[mediaRef],
	)
	const [time, setTime] = useState(0)
	const [playing, setPlaying] = useState(false)
	const [muted, setMuted] = useState(false)
	const [error, setError] = useState('')
	const [rate, setRate] = useState(1)
	const hasKeyboard =
		usePlayerHasKeyboard(player, primary) && !(failed && fallback)

	// MediaRecorder WebM files may report an infinite duration until the end.
	// Allow seeking within the data already available without fetching the rest
	// or presenting this moving boundary as the recording's total length.
	function updateBufferedEnd({
		currentTarget,
	}: SyntheticEvent<HTMLMediaElement>) {
		if (live || currentTarget.duration !== Infinity) return
		const { buffered, seekable } = currentTarget
		if (!buffered.length || !seekable.length) return
		const end = Math.min(
			buffered.end(buffered.length - 1),
			seekable.end(seekable.length - 1),
		)
		if (Number.isFinite(end)) setBufferedEnd(Math.floor(end * 1000))
	}

	async function play(ms?: number) {
		const element = media.current
		if (!element || (live && ms !== undefined)) return
		setError('')
		try {
			if (element.error) {
				setFailed(false)
				element.load()
			}
			// Before metadata, currentTime sets the browser's playback start
			// position. Keep play() within the original user activation.
			if (ms !== undefined) element.currentTime = ms / 1000
			await element.play()
		} catch (reason) {
			if (
				element !== media.current ||
				element.error ||
				(reason instanceof DOMException && reason.name === 'AbortError')
			)
				return
			setError(
				ms === undefined
					? 'Could not start playback.'
					: 'Couldn’t jump to that time. Try the recording controls.',
			)
		}
	}
	useImperativeHandle(playFromRef, () => play)
	function togglePlayback() {
		const element = media.current
		if (!element) return
		if (element.paused || element.error) void play()
		else element.pause()
	}
	function seek(seconds: number) {
		const element = media.current
		if (!element || !seekLimit) return
		const next = Math.max(0, Math.min(seekLimit / 1000, seconds))
		element.currentTime = next
		setTime(Math.round(next * 1000))
	}
	const seekBy = (seconds: number) =>
		seek((media.current?.currentTime ?? 0) + seconds)
	function changeVolume(delta: number) {
		const element = media.current
		if (!element) return
		element.volume = Math.max(0, Math.min(1, element.volume + delta))
		if (delta > 0) element.muted = false
	}
	function toggleMuted() {
		if (media.current) media.current.muted = !media.current.muted
	}
	function changeRate(step: number) {
		const element = media.current
		if (!element) return
		const index = rates.indexOf(element.playbackRate)
		const next = rates[(index < 0 ? rates.indexOf(1) : index) + step]
		if (next) element.playbackRate = next
	}

	async function toggleFullscreen() {
		const host = player.current
		if (!host) return
		setError('')
		try {
			if (document.fullscreenElement === host) await document.exitFullscreen()
			else if (document.fullscreenEnabled) await host.requestFullscreen()
			else {
				// iPhone Safari can fullscreen the video itself only.
				const video = media.current as
					| (HTMLVideoElement & {
							webkitEnterFullscreen?: () => void
					  })
					| null
				if (video?.webkitEnterFullscreen) video.webkitEnterFullscreen()
				else setError('Fullscreen is unavailable in this browser.')
			}
		} catch {
			setError('Could not change fullscreen mode.')
		}
	}
	const extras = !failed
		? renderExtras?.({ time, duration: length, hasKeyboard })
		: undefined
	// A conversation can contain many players. Register shortcuts only for
	// the focused one; keyboard input elsewhere still belongs to the page.
	const ready = seekLimit > 0 && !failed
	const onScrubber = { enabled: ready, ignoreInputs: false }
	useHotkeys(
		hasKeyboard
			? [
					{
						hotkey: appHotkeys['media.toggle'],
						callback: togglePlayback,
					},
					{
						hotkey: appHotkeys['media.toggleSpace'],
						callback: togglePlayback,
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
						options: { ignoreInputs: false },
					},
					{
						hotkey: appHotkeys['media.volumeDown'],
						callback: () => changeVolume(-0.1),
						options: { ignoreInputs: false },
					},
					{
						hotkey: appHotkeys['media.mute'],
						callback: toggleMuted,
					},
					{
						hotkey: appHotkeys['media.fullscreen'],
						callback: toggleFullscreen,
						options: { enabled: !audio },
					},
					...mediaSeekDigits.map((digit) => ({
						hotkey: appHotkeys[`media.seek${digit}`],
						callback: () => seek((seekLimit / 1000) * (digit / 10)),
						options: { enabled: ready },
					})),
					{
						hotkey: appHotkeys['media.start'],
						callback: () => seek(0),
						options: onScrubber,
					},
					{
						hotkey: appHotkeys['media.end'],
						callback: () => seek(seekLimit / 1000),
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
					},
					{
						hotkey: appHotkeys['media.faster'],
						callback: () => changeRate(1),
					},
				]
			: [],
		primary ? undefined : { target: player },
	)

	if (failed && fallback) return fallback
	const playLabel = failed ? 'Retry playback' : playing ? 'Pause' : 'Play'
	const muteLabel = muted ? 'Unmute' : 'Mute'
	return (
		<div
			ref={player}
			role="group"
			aria-label={audio ? 'Audio player' : 'Video player'}
			aria-description={name}
			tabIndex={-1}
			css={{
				outline: 'none',
				minWidth: 0,
				width: '100%',
				boxSizing: 'border-box',
				'&:fullscreen': {
					display: 'flex',
					flexDirection: 'column',
					maxWidth: 'none',
					borderRadius: 0,
					'& video': { flex: 1, minHeight: 0, maxHeight: 'none' },
				},
				...(primary
					? { borderBottom: `1px solid ${colors.border}` }
					: {
							maxWidth: '28rem',
							border: `1px solid ${colors.border}`,
							borderRadius: radius.md,
						}),
				overflow: 'hidden',
				background: colors.surface,
			}}
		>
			{(primary || hasKeyboard) && <ShortcutContext id="media" />}
			<Media
				ref={bindMedia}
				aria-label={name}
				src={src}
				playsInline={!audio}
				preload={primary && !live ? 'metadata' : 'none'}
				poster={!primary && !audio ? playPoster : undefined}
				onClick={
					primary || audio
						? undefined
						: (event) => {
								if (onExpand && !player.current?.matches(':fullscreen'))
									onExpand(event.currentTarget)
								else togglePlayback()
							}
				}
				onError={() => {
					setFailed(true)
					setPlaying(false)
					setLength(0)
					setBufferedEnd(0)
				}}
				onCanPlay={updateBufferedEnd}
				onProgress={updateBufferedEnd}
				onPlay={() => setPlaying(true)}
				onPause={(event) => {
					setPlaying(false)
					updateBufferedEnd(event)
				}}
				onVolumeChange={(event) => setMuted(event.currentTarget.muted)}
				onRateChange={(event) => setRate(event.currentTarget.playbackRate)}
				onTimeUpdate={(event) => {
					setTime(Math.round(event.currentTarget.currentTime * 1000))
					updateBufferedEnd(event)
				}}
				onDurationChange={(event) => setLength(durationMs(event.currentTarget))}
				css={{
					display: audio ? 'none' : 'block',
					cursor: primary ? undefined : 'pointer',
					width: '100%',
					maxHeight: maxVideoHeight,
					aspectRatio: '16 / 9',
					objectFit: 'contain',
					background: '#101114',
				}}
			/>
			<div
				css={{ padding: primary ? `${spacing.sm} ${spacing.md}` : spacing.sm }}
			>
				{!live && (
					<div
						css={{
							position: 'relative',
							display: 'grid',
							gridTemplateColumns: 'minmax(0, 1fr)',
							marginInline: spacing.sm,
							paddingTop: extras ? spacing.lg : 0,
						}}
					>
						<input
							type="range"
							aria-label={audio ? 'Audio progress' : 'Video progress'}
							aria-valuetext={
								!ready
									? 'Duration unavailable'
									: length
										? `${videoTime(time, true)} of ${videoTime(length, true)}`
										: `${videoTime(time, true)}, loaded through ${videoTime(seekLimit, true)}`
							}
							min={0}
							max={seekLimit || 1}
							step={1}
							value={Math.min(time, seekLimit)}
							disabled={!ready}
							onChange={(event) =>
								seek(event.currentTarget.valueAsNumber / 1000)
							}
							css={{
								minWidth: 0,
								width: 'calc(100% + 14px)',
								margin: `0 calc(-1 * ${spacing.sm})`,
								height: primary ? 20 : 24,
								accentColor: colors.primary,
								cursor: ready ? 'pointer' : 'default',
							}}
						/>
						{extras?.markers}
					</div>
				)}
				<Inline gap="xs" css={{ fontSize: 12 }}>
					<Button
						type="button"
						variant="ghost"
						size="xs"
						iconOnly={!failed}
						onClick={togglePlayback}
						aria-label={playLabel}
						title={playLabel}
					>
						{failed ? (
							playLabel
						) : (
							<svg
								aria-hidden="true"
								width="15"
								height="15"
								viewBox="0 0 16 16"
								fill="currentColor"
								css={{ display: 'block' }}
							>
								<path
									d={playing ? 'M4 3h3v10H4zm5 0h3v10H9z' : 'M5 3l8 5-8 5z'}
								/>
							</svg>
						)}
					</Button>
					{!failed && (
						<span
							aria-live="off"
							css={{
								color: colors.textMuted,
								fontVariantNumeric: 'tabular-nums',
							}}
						>
							{videoTime(time)}
							{live ? ' · Live' : ` / ${length ? videoTime(length) : '–:––'}`}
						</span>
					)}
					{rate !== 1 && (
						<span
							aria-label={`Playback speed ${rate}x`}
							css={{ color: colors.textMuted }}
						>
							{rate}x
						</span>
					)}
					<div css={{ flex: 1 }} />
					<Button
						type="button"
						variant="ghost"
						size="xs"
						iconOnly={!primary}
						onClick={toggleMuted}
						aria-label={muteLabel}
						title={muteLabel}
					>
						{primary ? (
							muteLabel
						) : (
							<svg
								aria-hidden="true"
								width="16"
								height="16"
								viewBox="0 0 20 20"
								fill="none"
								stroke="currentColor"
								strokeWidth="1.7"
								strokeLinecap="round"
								strokeLinejoin="round"
							>
								<path d="M2 7h3l5-4v14l-5-4H2z" />
								<path
									d={
										muted
											? 'M14 8l4 4m0-4-4 4'
											: 'M13 7a4 4 0 0 1 0 6m2-9a8 8 0 0 1 0 12'
									}
								/>
							</svg>
						)}
					</Button>
					{extras?.controls}
					{!audio && (
						<Button
							type="button"
							variant="ghost"
							size="xs"
							iconOnly={!primary}
							onClick={toggleFullscreen}
							aria-label="Fullscreen"
							title="Fullscreen"
						>
							{primary ? (
								'Fullscreen'
							) : (
								<svg
									aria-hidden="true"
									width="16"
									height="16"
									viewBox="0 0 20 20"
									fill="none"
									stroke="currentColor"
									strokeWidth="1.8"
									strokeLinecap="round"
									strokeLinejoin="round"
								>
									<path d="M3 7V3h4m6 0h4v4m0 6v4h-4m-6 0H3v-4" />
								</svg>
							)}
						</Button>
					)}
				</Inline>
				{(failed || error) && (
					<p
						role="status"
						css={{
							color: colors.danger,
							margin: `${spacing.sm} ${spacing.sm} 0`,
							fontSize: 12,
						}}
					>
						{failed
							? 'Couldn’t load this media. Check your access or try again.'
							: error}
					</p>
				)}
			</div>
		</div>
	)
}
