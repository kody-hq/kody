import { Buffer } from 'node:buffer'
import { hyperframesSnapshotDocument } from '#universal/hyperframes-presenter.ts'
import {
	hyperframesVendorFiles,
	hyperframesVendorPath,
} from '#universal/hyperframes-vendor.ts'
import { nativePresentationComposition } from '#universal/native-presentation-composition.ts'
import {
	presentationRevealIds,
	type PresentationAudienceData,
	type readWorkspacePresentation,
} from '#universal/workspace-presentation.ts'

async function prepareCompositionForFrame(
	content: string,
	slides: ReturnType<typeof readWorkspacePresentation>['slides'] | undefined,
	runtime: string,
	data: PresentationAudienceData,
) {
	if (
		typeof __KODY_ORIGIN_ENGINE_LOADER__ !== 'undefined' &&
		__KODY_ORIGIN_ENGINE_LOADER__
	) {
		const { presentationEngine } = await import('./origin-engine-loader.ts')
		const result = await presentationEngine().prepareHyperframesComposition(
			content,
			slides,
			runtime,
			data,
		)
		if (!result.ok) throw new Error(result.message)
		return result.value
	}
	const { prepareHyperframesComposition } =
		await import('#universal/hyperframes-composition.ts')
	return prepareHyperframesComposition(content, slides, runtime, data)
}

export async function capturePresentationFrame({
	browser,
	loadAsset,
	deck,
	slideId,
	timeline,
	data,
}: {
	browser: {
		quickAction(
			action: 'screenshot',
			options: BrowserRunScreenshotOptions,
		): Promise<Response>
	}
	loadAsset: (path: string) => Promise<string>
	deck: ReturnType<typeof readWorkspacePresentation>
	slideId: string
	timeline?: string
	data: PresentationAudienceData
}) {
	const slide = deck.slides.find(({ id }) => id === slideId)
	if (!slide) throw new Error('This slide is no longer in the presentation.')
	const [runtime, player, slideshow] = await Promise.all(
		hyperframesVendorFiles.map((name) =>
			loadAsset(hyperframesVendorPath + name),
		),
	)
	if (!runtime || !player || !slideshow)
		throw new Error('The presentation renderer is unavailable.')
	const reveals = presentationRevealIds(slide)
	const html = hyperframesSnapshotDocument({
		composition: await prepareCompositionForFrame(
			timeline ?? nativePresentationComposition({ ...deck, slides: [slide] }),
			timeline ? [slide] : undefined,
			runtime,
			data,
		),
		position: {
			slideId,
			fragment: reveals.length - 1,
			revealId: reveals.at(-1)!,
		},
		scripts: [player, slideshow],
		data,
	})
	const viewport = deck.viewport ?? { width: 1600, height: 900 }
	const scale = 1600 / Math.max(viewport.width, viewport.height)
	const response = await browser.quickAction('screenshot', {
		html,
		viewport: {
			width: Math.max(1, Math.round(viewport.width * scale)),
			height: Math.max(1, Math.round(viewport.height * scale)),
			deviceScaleFactor: 1,
		},
		allowRequestPattern: ['^(?:about:blank|blob:|data:)'],
		cacheTTL: 0,
		actionTimeout: 20_000,
		waitForSelector: {
			selector: 'body[data-frame-ready="true"]',
			timeout: 15_000,
		},
		screenshotOptions: { type: 'png' },
	})
	if (
		!response.ok ||
		response.headers.get('Content-Type')?.split(';')[0] !== 'image/png'
	) {
		await response.body?.cancel()
		throw new Error('Could not render ' + slide.title + ' for PowerPoint.')
	}
	const bytes = Buffer.from(await response.arrayBuffer())
	return 'data:image/png;base64,' + bytes.toString('base64')
}
