import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import {
	needsPublicTimelineRedaction,
	projectWorkspacePresentationForAudience,
	type PresentationAudienceData,
} from './workspace-presentation.ts'

export function publicTimelineHtml(html: string) {
	const pending: Array<DefaultTreeAdapterTypes.Node> = [
		parse(html, { sourceCodeLocationInfo: true }),
	]
	const replacements: Array<{ start: number; end: number; json: string }> = []
	while (pending.length) {
		const node = pending.pop()!
		if ('childNodes' in node) pending.push(...node.childNodes)
		if (!('tagName' in node)) continue
		if (node.tagName === 'template' && 'content' in node)
			pending.push((node as DefaultTreeAdapterTypes.Template).content)
		if (
			node.tagName !== 'script' ||
			!node.attrs.some(
				({ name, value }) =>
					name === 'type' &&
					value.trim().toLowerCase() ===
						'application/hyperframes-slideshow+json',
			)
		)
			continue
		const location = node.sourceCodeLocation
		if (!location?.startTag || !location.endTag)
			throw new Error('The presentation timeline manifest is incomplete.')
		const start = location.startTag.endOffset
		const end = location.endTag.startOffset
		const json = JSON.stringify(
			JSON.parse(html.slice(start, end)),
			(key, value: unknown) => (key === 'notes' ? undefined : value),
		).replaceAll('<', '\\u003c')
		replacements.push({ start, end, json })
	}
	for (const { start, end, json } of replacements.sort(
		(a, b) => b.start - a.start,
	))
		html = html.slice(0, start) + json + html.slice(end)
	return html
}

export function publicWorkspacePresentation(
	content: string,
	approvedSnapshots?: PresentationAudienceData,
) {
	const { deck, timelineHtml } = projectWorkspacePresentationForAudience(
		content,
		approvedSnapshots,
	)
	return JSON.stringify({
		...deck,
		timelineHtml: needsPublicTimelineRedaction(timelineHtml)
			? publicTimelineHtml(timelineHtml)
			: timelineHtml,
	})
}
