import type { readWorkspacePresentation } from './workspace-presentation.ts'

type Presentation = ReturnType<typeof readWorkspacePresentation>

const escapeAttribute = (value: string) =>
	value
		.replaceAll('&', '&amp;')
		.replaceAll('"', '&quot;')
		.replaceAll('<', '&lt;')

export function nativePresentationComposition({
	slides,
	viewport = { width: 1600, height: 900 },
}: Presentation) {
	const scenes: Array<string> = []
	let start = 0
	const manifest = slides.map((slide) => {
		const cueCount = slide.fragments?.length ?? 1
		const duration = cueCount + 1
		scenes.push(
			`<div class="clip scene" data-composition-id="${slide.id}" data-track-index="0" data-start="${start}" data-duration="${duration}" data-width="${viewport.width}" data-height="${viewport.height}"><iframe data-kody-slide="${slide.id}" title="${escapeAttribute(slide.title)}" sandbox="allow-scripts allow-same-origin" srcdoc="${escapeAttribute('<script>globalThis.kodyPresentationData=parent.kodyPresentationData;</script>' + slide.html)}"></iframe></div>`,
		)
		const fragments = Array.from(
			{ length: cueCount },
			(_, index) => start + index + 0.25,
		)
		start += duration
		return { sceneId: slide.id, fragments }
	})
	return `<!doctype html><html><head><meta charset="utf-8"><style>
		html,body,.scene,iframe{margin:0;width:100%;height:100%;border:0}
		.scene{position:absolute;inset:0}
	</style></head><body><main data-composition-id="deck" data-width="${viewport.width}" data-height="${viewport.height}" data-start="0" data-duration="${start}">${scenes.join('')}</main><script type="application/hyperframes-slideshow+json">${JSON.stringify({ slides: manifest })}</script></body></html>`
}
