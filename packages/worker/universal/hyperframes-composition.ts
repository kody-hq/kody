import { parse } from 'parse5'
import {
	isHyperframesRuntimeUrl,
	type PresentationAudienceData,
	type readWorkspacePresentation,
} from './workspace-presentation.ts'

const manifestType = 'application/hyperframes-slideshow+json'
export function prepareHyperframesComposition(
	content: string,
	slides: ReturnType<typeof readWorkspacePresentation>['slides'] | undefined,
	runtime: string,
	data: PresentationAudienceData,
) {
	const doc = parse(content, { sourceCodeLocationInfo: true })
	const root = doc.childNodes.find(
		(node) => 'tagName' in node && node.tagName === 'html',
	)
	if (!root || !('childNodes' in root)) throw new Error('Deck HTML is missing.')
	const pending = [...root.childNodes]
	let start: number | undefined
	let end: number | undefined
	const replacements: Array<{ start: number; end: number; value: string }> = []
	while (pending.length) {
		const node = pending.pop()!
		if ('childNodes' in node) pending.push(...node.childNodes)
		if ('tagName' in node && node.tagName === 'script') {
			const location = node.sourceCodeLocation
			const src = node.attrs.find((attr) => attr.name === 'src')?.value
			if (src && location && isHyperframesRuntimeUrl(src))
				replacements.push({
					start: location.startOffset,
					end: location.endOffset,
					value: '',
				})
		}
		if (
			start === undefined &&
			'tagName' in node &&
			node.tagName === 'script' &&
			node.attrs.some(
				(attr) =>
					attr.name === 'type' &&
					attr.value.trim().toLowerCase() === manifestType,
			)
		) {
			start = node.sourceCodeLocation?.startTag?.endOffset
			end = node.sourceCodeLocation?.endTag?.startOffset
		}
	}
	if (start === undefined || end === undefined)
		throw new Error('Deck manifest is missing.')
	const island = JSON.stringify(
		JSON.parse(content.slice(start, end)),
		(key, value: unknown) => (key === 'notes' ? undefined : value),
	).replaceAll('<', '\\u003c')
	const authored = JSON.parse(island) as {
		slides: Array<{ sceneId: string; fragments: Array<number> }>
	}
	const manifest = slides
		? {
				...authored,
				slides: slides.map((slide) => {
					const sceneId = slide.sceneId ?? slide.title
					const original = authored.slides.find(
						(entry) => entry.sceneId === sceneId,
					)
					if (!original)
						throw new Error('The slide scene is missing from the timeline.')
					return {
						...original,
						fragments:
							slide.fragments ??
							(slide.time !== undefined ? [slide.time] : original.fragments),
					}
				}),
			}
		: authored
	const runtimeTag =
		'<script>' + runtime.replace(/<\/script/gi, '<\\/script') + '</script>'
	const snapshots = JSON.stringify(data).replaceAll('<', '\\u003c')
	const dataScript =
		'<script>globalThis.kodyPresentationData=' + snapshots + ';</script>'
	replacements.push({ start, end, value: island })
	let document = content
	for (const range of replacements.sort((a, b) => b.start - a.start))
		document =
			document.slice(0, range.start) + range.value + document.slice(range.end)
	const composition = document.replace(
		/<head(?:\s[^>]*)?>/i,
		(head) => head + dataScript,
	)
	const withData =
		composition === document
			? document.replace(
					/^(<!doctype[^>]*>)?/i,
					(doctype) => doctype + dataScript,
				)
			: composition
	return { html: withData + runtimeTag, manifest }
}
