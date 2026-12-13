const importedSlideMarker =
	'<meta name="kody-slide-source" content="powerpoint">'
const legacySlideStart =
	'<!doctype html><meta charset="utf-8"><style>\nhtml,body{width:100%;height:100%;margin:0;background:'

export const powerpointSlideHtmlMarker = importedSlideMarker

export function isPowerPointSlideHtml(html: string) {
	return (
		html.startsWith(
			'<!doctype html><meta charset="utf-8">' + importedSlideMarker,
		) || html.startsWith(legacySlideStart)
	)
}

export function hasPowerPointSlideFrames(timeline: string) {
	return (
		timeline.includes('data-kody-slide=') &&
		[importedSlideMarker, legacySlideStart].some((marker) =>
			timeline.includes(
				marker.replaceAll('"', '&quot;').replaceAll('<', '&lt;'),
			),
		)
	)
}
