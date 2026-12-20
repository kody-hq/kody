import { controlCorners } from './control-corners.ts'
import { css } from '@tokenami/css'
import { useCallback, useId, useRef } from 'react'
import { useNavigate } from '@tanstack/react-router'
import type { YoutubeWatchLoaderData } from '#universal/loader-data.ts'
import {
	parseYoutubeWatchSearch,
	stripYoutubeWatchSearch,
} from '#universal/youtube-watch.ts'
import { YouTubeLightPlayer } from './youtube-light-player.tsx'

export function YouTubeWatchOverlay({
	snapshot,
	location,
}: {
	snapshot?: YoutubeWatchLoaderData
	location: { pathname: string; searchStr: string }
}) {
	const navigate = useNavigate()
	const dialog = useRef<HTMLDialogElement>(null)
	const titleId = useId()
	const videoId = parseYoutubeWatchSearch(location.searchStr)
	const allowed =
		videoId !== null && (snapshot?.allowedVideoIds.includes(videoId) ?? false)
	const dialogRef = useCallback(
		(node: HTMLDialogElement | null) => {
			dialog.current = node
			if (!node || !videoId) return
			if (!node.open) node.showModal()
			return () => {
				dialog.current = null
				node.close()
			}
		},
		[videoId],
	)
	function closeWatch() {
		dialog.current?.close()
		const next = stripYoutubeWatchSearch(location.pathname, location.searchStr)
		if (next !== `${location.pathname}${location.searchStr}`)
			void navigate({ to: next, resetScroll: false })
	}
	if (!videoId || !allowed) return null
	return (
		// oxlint-disable-next-line kody-custom/no-raw-dialog -- full-screen video player owns its own chrome.
		<dialog
			ref={dialogRef}
			aria-labelledby={titleId}
			data-testid="youtube-watch-overlay"
			data-video-id={videoId}
			className={dialogClass}
			onCancel={(event) => {
				event.preventDefault()
				closeWatch()
			}}
			onClick={(event) => {
				if (event.target === event.currentTarget) closeWatch()
			}}
		>
			<div className={stageClass}>
				<h2 id={titleId} className={visuallyHiddenClass}>
					Watch video
				</h2>
				<YouTubeLightPlayer videoId={videoId} playTestId="youtube-watch-play" />
				{/* oxlint-disable-next-line kody-custom/prefer-shared-button -- close control drawn on the video scrim */}
				<button
					type="button"
					aria-label="Close video"
					data-testid="youtube-watch-close"
					{...css(closeCss)}
					onClick={closeWatch}
				>
					×
				</button>
			</div>
		</dialog>
	)
}

const [dialogClass] = css.compose({
	'--width': 'min(96vw, 64rem)',
	'--max-width': '96vw',
	'--padding': 0,
	'--border': 'none',
	'--background-color': 'transparent',
	'--backdrop_background-color': 'rgba(0, 0, 0, 0.82)',
})()

const [stageClass] = css.compose({
	'--position': 'relative',
	'--width': '100%',
	'--aspect-ratio': '16 / 9',
	'--background-color': '#000',
	'--border-radius': 'var(--radius_card)',
	'--overflow': 'hidden',
})()

const [, closeCss] = css.compose({
	includes: [controlCorners],
	'--position': 'absolute',
	'--top': 'var(--space_sm)',
	'--right': 'var(--space_sm)',
	'--width': '2.25rem',
	'--height': '2.25rem',
	'--border': 'none',
	'--background-color': 'rgba(0, 0, 0, 0.72)',
	'--color': 'var(--color_on-scrim)',
	'--font-size': '1.5rem',
	'--line-height': 1,
	'--cursor': 'pointer',
	'--fine-pointer_hover_background-color': 'rgba(0, 0, 0, 0.9)',
})()

const [visuallyHiddenClass] = css.compose({
	'--position': 'absolute',
	'--width': '1px',
	'--height': '1px',
	'--padding': 0,
	'--margin': '-1px',
	'--overflow': 'hidden',
	'--clip': 'rect(0, 0, 0, 0)',
	'--white-space': 'nowrap',
	'--border': '0',
	'--font-family': 'var(--font_body)',
})()
