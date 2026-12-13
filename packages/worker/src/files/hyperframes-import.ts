import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import { z } from 'zod'
import {
	isHyperframesRuntimeUrl,
	workspacePresentationSchema,
	type presentationImportDiagnosticSchema,
} from '#universal/workspace-presentation.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'

const manifestType = 'application/hyperframes-slideshow+json'
const manifestSchema = z.object({
	slides: z
		.array(
			z.object({
				sceneId: z.string().min(1).max(200),
				fragments: z.array(z.number().finite().nonnegative()).min(1).max(100),
				notes: z.string().optional(),
			}),
		)
		.min(1)
		.max(250),
})

async function slideId(fileId: string, scene: string, index: number) {
	const hash = await sha256Hex(
		new TextEncoder().encode(JSON.stringify([fileId, scene, index])),
	)
	return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`
}

/**
 * Extracts a deck and timeline from one HyperFrames slideshow manifest.
 * See docs/contributing/architecture/hyperframes-import.md for bundle setup.
 */
export async function importHyperFramesPresentation(
	fileId: string,
	html: string,
	requiredSceneIds: Array<string> = [],
) {
	const pending: Array<DefaultTreeAdapterTypes.Node> = [
		parse(html, { sourceCodeLocationInfo: true }),
	]
	const manifests: Array<DefaultTreeAdapterTypes.Element> = []
	const sceneTitles = new Map<string, string>()
	const diagnostics: Array<z.infer<typeof presentationImportDiagnosticSchema>> =
		[]
	function report(issue: (typeof diagnostics)[number]) {
		if (
			diagnostics.length < 100 &&
			!diagnostics.some(
				(item) => item.code === issue.code && item.message === issue.message,
			)
		)
			diagnostics.push(issue)
	}
	let viewport: { width: number; height: number } | undefined
	while (pending.length) {
		const node = pending.pop()!
		if ('childNodes' in node)
			for (const child of node.childNodes.toReversed()) pending.push(child)
		if ('tagName' in node) {
			const sceneId = node.attrs.find(
				(attribute) => attribute.name === 'data-composition-id',
			)?.value
			if (sceneId && !sceneTitles.has(sceneId)) {
				const label = node.attrs
					.find((attribute) => attribute.name === 'data-label')
					?.value.trim()
				sceneTitles.set(sceneId, label?.slice(0, 200) || sceneId)
			}
			for (const { name, value } of node.attrs) {
				if (name === 'data-composition-src') {
					report({
						code: 'nested-composition',
						severity: 'error',
						message: 'Inline nested compositions before sharing.',
					})
				}
				const assetAttribute =
					name === 'src' ||
					name === 'poster' ||
					(name === 'href' && node.tagName === 'link') ||
					(name === 'href' && node.tagName === 'image')
				if (
					assetAttribute &&
					value &&
					!/^(?:data:|blob:|#)/i.test(value) &&
					!(
						node.tagName === 'script' &&
						name === 'src' &&
						isHyperframesRuntimeUrl(value)
					)
				) {
					report({
						code: 'external-resource',
						severity: 'error',
						message: `Bundle the resource ${value.slice(0, 180)} before sharing.`,
					})
				}
			}
		}
		if (
			'value' in node &&
			node.parentNode?.nodeName === 'script' &&
			/data-hf-presenter|presenterStartMs/.test(node.value)
		) {
			report({
				code: 'presenter-customization',
				severity: 'warning',
				message:
					'Kody provides the presenter console. Adapt code that customizes the upstream presenter.',
			})
		}
		if (
			!viewport &&
			'tagName' in node &&
			node.attrs.some((attr) => attr.name === 'data-composition-id')
		) {
			const width = Number(
				node.attrs.find((attr) => attr.name === 'data-width')?.value,
			)
			const height = Number(
				node.attrs.find((attr) => attr.name === 'data-height')?.value,
			)
			if (
				Number.isInteger(width) &&
				Number.isInteger(height) &&
				width > 0 &&
				width <= 8192 &&
				height > 0 &&
				height <= 8192
			)
				viewport = { width, height }
		}
		if (
			'tagName' in node &&
			node.tagName === 'script' &&
			node.attrs.some(
				(attr) =>
					attr.name === 'type' &&
					attr.value.trim().toLowerCase() === manifestType,
			)
		)
			manifests.push(node)
	}
	const location = manifests[0]?.sourceCodeLocation
	if (manifests.length !== 1 || !location?.startTag || !location.endTag)
		throw new Error('The HTML must contain one HyperFrames slideshow manifest.')
	const start = location.startTag.endOffset
	const end = location.endTag.startOffset
	const manifest: unknown = JSON.parse(html.slice(start, end))
	const { slides } = manifestSchema.parse(manifest)
	const declaredSceneIds = new Set(slides.map((slide) => slide.sceneId))
	for (const sceneId of requiredSceneIds)
		if (!declaredSceneIds.has(sceneId))
			report({
				code: 'missing-scene',
				severity: 'error',
				message: `Add "${sceneId}" to the timeline manifest before sharing.`,
			})
	for (const slide of slides)
		if (!sceneTitles.has(slide.sceneId))
			report({
				code: 'missing-scene',
				severity: 'error',
				message: `Add the missing scene "${slide.sceneId}" before sharing.`,
			})
	const publicManifest = JSON.stringify(manifest, (key, value: unknown) =>
		key === 'notes' ? undefined : value,
	).replaceAll('<', '\\u003c')
	const hasPrivateNotes =
		JSON.stringify(manifest).replaceAll('<', '\\u003c') !== publicManifest
	const timelineHtml = html.slice(0, start) + publicManifest + html.slice(end)
	const presentation = workspacePresentationSchema.parse({
		version: 1,
		viewport,
		importDiagnostics: diagnostics.length ? diagnostics : undefined,
		slides: await Promise.all(
			slides.map(async ({ sceneId, fragments, notes }, index) => ({
				id: await slideId(fileId, sceneId, index),
				title: sceneTitles.get(sceneId) ?? sceneId,
				sceneId,
				revealIds: await Promise.all(
					fragments.map((_, reveal) =>
						slideId(fileId, sceneId + ':reveal:' + index, reveal),
					),
				),
				html: '',
				fragments,
				notes,
			})),
		),
	})
	return { presentation, timelineHtml, hasPrivateNotes }
}
