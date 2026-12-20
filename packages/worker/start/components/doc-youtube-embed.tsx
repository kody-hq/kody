import { css, type TokenamiProperties } from '@tokenami/css'
import { YouTubeLightPlayer } from './youtube-light-player.tsx'
import { docYoutubeWatchUrl } from '#universal/doc-youtube.ts'
import { colors, radius, spacing } from '#universal/styles/tokens.ts'

/**
 * Docs figure for a `[!WATCH]` block: click-to-play lite player (poster
 * first, privacy-enhanced iframe after the click) plus a caption link to
 * the watch page. The iframe title is the real video title. `vertical`
 * renders a centered 9:16 stage for phone-shot video; the 16:9 poster is
 * cover-cropped to its center, where YouTube places a vertical frame.
 */
export function DocYoutubeEmbed({
	videoId,
	title,
	label,
	vertical = false,
}: {
	videoId: string
	title: string
	label: string
	vertical?: boolean
}) {
	return (
		<figure
			data-doc-youtube=""
			data-doc-youtube-vertical={vertical ? '' : undefined}
			{...css(figureCss, vertical ? verticalFigureCss : undefined)}
		>
			<div {...css(stageCss, vertical ? verticalStageCss : undefined)}>
				<YouTubeLightPlayer
					videoId={videoId}
					title={title}
					playTestId="doc-youtube-play"
				/>
			</div>
			<figcaption className={captionClass}>
				<a
					href={docYoutubeWatchUrl(videoId)}
					target="_blank"
					rel="noopener noreferrer"
				>
					{label}
				</a>
			</figcaption>
		</figure>
	)
}

const figureCss = {
	'--margin': `${spacing.md} 0 0`,
} satisfies TokenamiProperties

const stageCss = {
	'--position': 'relative',
	'--width': '100%',
	'--aspect-ratio': '16 / 9',
	'--background-color': '#000',
	'--border-radius': radius.md,
	'--overflow': 'hidden',
	'--border': `1px solid ${colors.border}`,
} satisfies TokenamiProperties

const verticalFigureCss = {
	'--max-width': '22rem',
	'--margin-inline': 'auto',
	'--text-align': 'center',
} satisfies TokenamiProperties

const verticalStageCss = {
	'--aspect-ratio': '9 / 16',
} satisfies TokenamiProperties

const [captionClass] = css.compose({
	'--margin': 'var(--space_sm) 0 0',
	'--max-width': '62ch',
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.95rem',
	'--line-height': 1.45,
	'--{&_a}_color': 'var(--color_primary-text)',
})()
