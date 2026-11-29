import * as Effect from 'effect/Effect'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import { bytesToBase64 } from '@kody-internal/shared/base64.ts'

const TWEMOJI_SVG_BASE =
	'https://cdn.jsdelivr.net/gh/jdecked/twemoji@15.1.0/assets/svg'
/** Bound the CDN hop so a hung jsDelivr request cannot stall OG rendering. */
const TWEMOJI_FETCH_TIMEOUT_MS = 5_000

const dataUriByEmoji = new Map<string, string>()

/** Test hook: clears the per-isolate Twemoji data-URI cache. */
export function resetTwemojiCache() {
	dataUriByEmoji.clear()
}

/**
 * Twemoji filenames are lowercase hex code points joined with `-`. Variation
 * selector U+FE0F is usually omitted from the file name (`❤️` → `2764.svg`),
 * so callers try the stripped form first and fall back to the raw sequence.
 */
export function emojiToTwemojiCodes(emoji: string): Array<string> {
	const raw = [...emoji]
		.map((char) => char.codePointAt(0)?.toString(16))
		.filter((code): code is string => code !== undefined)
		.join('-')
	if (raw === '') return []

	const stripped = raw.replaceAll('-fe0f', '').replace(/^fe0f-/, '')
	if (stripped === '' || stripped === raw) return [raw]
	return [stripped, raw]
}

export function twemojiSvgUrl(code: string): string {
	return `${TWEMOJI_SVG_BASE}/${code}.svg`
}

function svgToDataUri(svg: string): string {
	return `data:image/svg+xml;base64,${bytesToBase64(new TextEncoder().encode(svg))}`
}

const fetchTwemojiSvg = Effect.fn('og.og-emoji.fetchTwemojiSvg')(function* (
	code: string,
) {
	const response = yield* outbound(
		'og.og-emoji.fetchTwemojiSvg.fetch',
		(signal) => fetch(twemojiSvgUrl(code), { signal }),
		{ timeout: TWEMOJI_FETCH_TIMEOUT_MS },
	)
	if (!response.ok) return null
	const svg = yield* outbound(
		'og.og-emoji.fetchTwemojiSvg.text',
		() => response.text(),
		{ timeout: '30 seconds' },
	)
	return svg.includes('<svg') ? svg : null
})

export const loadTwemojiDataUri = Effect.fn('og.og-emoji.loadTwemojiDataUri')(
	function* (emoji: string) {
		const cached = dataUriByEmoji.get(emoji)
		if (cached !== undefined) return cached

		for (const code of emojiToTwemojiCodes(emoji)) {
			const svg = yield* fetchTwemojiSvg(code).pipe(
				Effect.catchCause(() => Effect.succeed(null)),
			)
			if (!svg) continue
			const dataUri = svgToDataUri(svg)
			dataUriByEmoji.set(emoji, dataUri)
			return dataUri
		}
		return ''
	},
)

/** Satori `loadAdditionalAsset` callback used by every OG render. */
export const loadAdditionalOgAsset = Effect.fn(
	'og.og-emoji.loadAdditionalOgAsset',
)(function* (languageCode: string, segment: string) {
	if (languageCode === 'emoji') {
		return yield* loadTwemojiDataUri(segment)
	}
	return ''
})
