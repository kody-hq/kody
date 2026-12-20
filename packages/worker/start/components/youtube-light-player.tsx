import { css } from '@tokenami/css'
import { publicAsset } from '../public-assets.ts'

import { useState } from 'react'
import {
	youtubeNocookieEmbedUrl,
	youtubeThumbPath,
} from '#universal/youtube-watch.ts'

/**
 * First-party lite YouTube player: poster + play, then the privacy-enhanced
 * embed. Used by the site-wide `/?youtubeId=` overlay, the homepage hero,
 * and docs `[!WATCH]` figures.
 * Playback starts on click so `prefers-reduced-motion` never autoplays; the
 * one exception is `autoplay`, which callers set only after the visitor has
 * already picked a video (a click is the gesture). When `videoId` changes the
 * player re-derives its state for the new video instead of carrying the old
 * one over. The same `videoId` still starts when `autoplay` becomes true so
 * the hero chooser can play the already-selected clip.
 */
function nextLightPlayerPlaying(input: {
	playing: boolean
	renderedVideoId: string
	videoId: string
	autoplay: boolean
}) {
	if (input.videoId !== input.renderedVideoId) {
		return {
			renderedVideoId: input.videoId,
			playing: input.autoplay,
		}
	}
	return {
		renderedVideoId: input.renderedVideoId,
		playing: input.playing || input.autoplay,
	}
}

export function YouTubeLightPlayer(props: {
	videoId: string
	playlistId?: string
	title?: string
	playTestId?: string
	autoplay?: boolean
}) {
	const [state, setState] = useState({
		renderedVideoId: props.videoId,
		playing: props.autoplay === true,
	})
	const next = nextLightPlayerPlaying({
		...state,
		videoId: props.videoId,
		autoplay: props.autoplay === true,
	})
	if (
		next.renderedVideoId !== state.renderedVideoId ||
		next.playing !== state.playing
	)
		setState(next)
	const videoId = props.videoId
	const playing = next.playing
	const title = props.title ?? 'YouTube video'
	const playLabel = props.title ? `Play ${title}` : 'Play video'
	if (playing) {
		return (
			<iframe
				title={title}
				src={youtubeNocookieEmbedUrl(videoId, {
					playlistId: props.playlistId,
				})}
				allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
				allowFullScreen
				className={frameClass}
			/>
		)
	}

	return (
		// oxlint-disable-next-line kody-custom/prefer-shared-button -- video poster overlay hit area
		<button
			type="button"
			data-testid={props.playTestId}
			className={posterButtonClass}
			onClick={() => setState({ renderedVideoId: videoId, playing: true })}
		>
			<img
				src={publicAsset(youtubeThumbPath(videoId))}
				alt=""
				width={1280}
				height={720}
				className={posterImageClass}
			/>
			<span className={playBadgeClass} aria-hidden="true">
				▶
			</span>
			<span className={visuallyHiddenClass}>{playLabel}</span>
		</button>
	)
}

const [frameClass] = css.compose({
	'--width': '100%',
	'--height': '100%',
	'--border': 'none',
})()

const [posterButtonClass] = css.compose({
	'--appearance': 'none',
	'--display': 'block',
	'--width': '100%',
	'--height': '100%',
	'--padding': 0,
	'--border': 'none',
	'--background-color': '#000',
	'--cursor': 'pointer',
	'--position': 'relative',
	'--focus-visible_outline': 'none',
	'--focus-visible_box-shadow': 'inset 0 0 0 3px var(--color_primary)',
})()

const [posterImageClass] = css.compose({
	// Fill the stage. Docs prose also styles `img`; the prose override for
	// `[data-doc-youtube] img` repeats these so a later prose layer cannot
	// push the poster down with margin and leave a black strip.
	'--display': 'block',
	'--width': '100%',
	'--max-width': 'none',
	'--height': '100%',
	'--margin': 0,
	'--border': 'none',
	'--border-radius': '0',
	'--object-fit': 'cover',
})()

const [playBadgeClass] = css.compose({
	'--position': 'absolute',
	'--inset': '0',
	'--margin': 'auto',
	'--width': '4.5rem',
	'--height': '4.5rem',
	'--border-radius': 'var(--radius_full)',
	'--background-color': 'rgba(0, 0, 0, 0.72)',
	'--color': 'var(--color_on-scrim)',
	'--display': 'grid',
	'--place-items': 'center',
	'--font-size': '1.5rem',
	'--line-height': 1,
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
