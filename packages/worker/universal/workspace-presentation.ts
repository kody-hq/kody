import { z } from 'zod'
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import {
	fileContentSchema,
	fileCreateSchema,
	fileMediaTypeSchema,
	filePayloadSchema,
} from './files.ts'
import {
	nativeSlideLayoutStyle,
	presentationSlideFromLayout,
	readPresentationSlideLayout,
} from './presentation-slide-layouts.ts'
import { htmlPreviewMaxBytes, htmlTimelineMaxBytes } from './html-preview.ts'

export const workspacePresentationMediaType =
	'application/vnd.kody.presentation+json'

export function isHyperframesRuntimeUrl(src: string) {
	return /^https:\/\/cdn\.jsdelivr\.net\/npm\/@hyperframes\/core@[^/]+\/dist\/hyperframe\.runtime\.iife\.js$/.test(
		src,
	)
}

export const maxPresentationNotesLength = 65_536

const presentationHtmlSchema = z
	.string()
	.refine(
		(html) => new TextEncoder().encode(html).byteLength <= htmlPreviewMaxBytes,
		'Slide HTML must be 64 KiB or smaller.',
	)
const presentationSlideSchema = z.object({
	id: z.string().uuid(),
	title: z.string().trim().min(1).max(200),
	sceneId: z.string().min(1).max(200).optional(),
	html: presentationHtmlSchema,
	time: z.number().finite().nonnegative().optional(),
	fragments: z
		.array(z.number().finite().nonnegative())
		.min(1)
		.max(100)
		.optional(),
	revealIds: z
		.array(z.union([z.uuid(), z.string().regex(/^(?:[0-9]|[1-9][0-9])$/)]))
		.min(1)
		.max(100)
		.optional(),
	notes: z.string().max(maxPresentationNotesLength).optional(),
})

export const presentationImportDiagnosticSchema = z.object({
	code: z.enum([
		'external-resource',
		'nested-composition',
		'missing-scene',
		'presenter-customization',
		'powerpoint-fidelity',
	]),
	severity: z.enum(['warning', 'error']),
	message: z.string(),
})

const presentationDataKeySchema = z
	.string()
	.regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/)

const presentationDataSourcesSchema = z
	.record(presentationDataKeySchema, z.object({ fileId: z.uuid() }))
	.refine(
		(sources) => Object.keys(sources).length <= 24,
		'A deck can use up to 24 data sources.',
	)

export const presentationSnapshotsSchema = z
	.record(presentationDataKeySchema, z.json())
	.refine(
		(snapshots) =>
			new TextEncoder().encode(JSON.stringify(snapshots)).byteLength <= 32768,
		'Audience data snapshots must fit in 32 KiB.',
	)

export type PresentationAudienceData = z.infer<
	typeof presentationSnapshotsSchema
>

export const workspacePresentationSchema = z
	.object({
		version: z.literal(1),
		dataSources: presentationDataSourcesSchema.optional(),
		audienceData: presentationSnapshotsSchema.optional(),
		liveDataAvailable: z.boolean().optional(),
		viewport: z
			.object({
				width: z.number().int().min(1).max(8192),
				height: z.number().int().min(1).max(8192),
			})
			.optional(),
		timelineHtml: presentationHtmlSchema.optional(),
		timelineFile: z
			.object({ fileId: z.uuid(), revisionId: z.uuid() })
			.optional(),
		slides: z.array(presentationSlideSchema).min(1).max(250),
		importDiagnostics: z
			.array(presentationImportDiagnosticSchema)
			.max(100)
			.optional(),
	})
	.superRefine(({ slides }, ctx) => {
		for (const [index, slide] of slides.entries()) {
			if (
				slide.revealIds &&
				(slide.revealIds.length !== (slide.fragments?.length ?? 1) ||
					new Set(slide.revealIds).size !== slide.revealIds.length)
			) {
				ctx.addIssue({
					code: 'custom',
					path: ['slides', index, 'revealIds'],
					message: 'Each reveal needs a unique ID.',
				})
			}
		}
		if (new Set(slides.map((slide) => slide.id)).size !== slides.length)
			ctx.addIssue({
				code: 'custom',
				path: ['slides'],
				message: 'Slide IDs must be unique.',
			})
	})

export function presentationRevealIds(slide: {
	revealIds?: Array<string>
	fragments?: Array<number>
}) {
	return (
		slide.revealIds ??
		Array.from({ length: slide.fragments?.length ?? 1 }, (_, index) =>
			String(index),
		)
	)
}

export function resolvePresentationReveal(
	slide: { revealIds?: Array<string>; fragments?: Array<number> },
	id: string,
) {
	const index = presentationRevealIds(slide).indexOf(id)
	return { fragment: Math.max(0, index), missing: index === -1 }
}

export function presentationNoteCues(notes: string | undefined) {
	return (notes ?? '').split(/\r?\n[ \t]*\[click\](?:[ \t]|(?=\r?$))/im)
}

export function replacePresentationNoteCue(
	notes: string | undefined,
	fragment: number,
	text: string,
) {
	const cues = presentationNoteCues(notes)
	while (cues.length <= fragment) cues.push('')
	cues[fragment] = text
	while (cues.length > 1 && !cues.at(-1)) cues.pop()
	return cues.join('\n[click] ')
}

export function readWorkspacePresentation(content: string) {
	return workspacePresentationSchema.parse(JSON.parse(content))
}

function publicTimelineHtml(html: string) {
	if (!/application\/hyperframes-slideshow\+json/i.test(html)) return html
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
	approvedSnapshots?: z.infer<typeof presentationSnapshotsSchema>,
) {
	const {
		version,
		slides,
		timelineHtml,
		timelineFile,
		viewport,
		dataSources,
		importDiagnostics,
	} = readWorkspacePresentation(content)
	if (importDiagnostics?.some((issue) => issue.severity === 'error'))
		throw new Error(
			'Resolve the presentation import errors before sharing this deck.',
		)
	return JSON.stringify({
		version,
		liveDataAvailable: Object.keys(dataSources ?? {}).length > 0 || undefined,
		audienceData:
			approvedSnapshots && presentationSnapshotsSchema.parse(approvedSnapshots),
		timelineHtml:
			timelineHtml === undefined ? undefined : publicTimelineHtml(timelineHtml),
		timelineFile,
		viewport,
		slides: slides.map(
			({ id, title, sceneId, html, time, fragments, revealIds }) => ({
				id,
				title,
				sceneId,
				html,
				time,
				fragments,
				revealIds,
			}),
		),
	})
}

export const presentationPatchSchema = z
	.object({
		file_id: z.string().uuid(),
		write_id: z.string().uuid(),
		base_revision_id: z.string().uuid(),
		data_sources: presentationDataSourcesSchema.optional(),
		approve_audience_data: presentationSnapshotsSchema.optional(),
		timeline_html: presentationHtmlSchema.nullable().optional(),
		timeline_file: z
			.object({ fileId: z.uuid(), revisionId: z.uuid() })
			.optional(),
		operations: z
			.array(
				z.discriminatedUnion('kind', [
					z.object({
						kind: z.literal('insert'),
						slide: presentationSlideSchema,
						after_id: z.string().uuid().nullable(),
					}),
					z.object({
						kind: z.literal('update'),
						id: z.string().uuid(),
						changes: presentationSlideSchema.omit({ id: true }).partial(),
					}),
					z.object({ kind: z.literal('remove'), id: z.string().uuid() }),
					z.object({
						kind: z.literal('set-native-background'),
						background: z.string().regex(/^#[a-f0-9]{6}$/),
					}),
					z.object({
						kind: z.literal('move'),
						id: z.string().uuid(),
						after_id: z.string().uuid().nullable(),
					}),
				]),
			)
			.max(100)
			.default([]),
	})
	.refine(
		(input) =>
			input.timeline_html === undefined || input.timeline_file === undefined,
		'Supply one timeline source.',
	)
	.refine(
		(input) =>
			input.operations.length > 0 ||
			input.data_sources !== undefined ||
			input.approve_audience_data !== undefined ||
			input.timeline_html !== undefined ||
			input.timeline_file !== undefined,
		'Supply a timeline or a slide operation.',
	)

export type PresentationSlideOperation = z.infer<
	typeof presentationPatchSchema
>['operations'][number]

export function patchWorkspacePresentation(
	content: string,
	operations: z.infer<typeof presentationPatchSchema>['operations'],
	timelineHtml?: string | null,
) {
	const deck = readWorkspacePresentation(content)
	if (timelineHtml !== undefined) {
		deck.timelineHtml = timelineHtml ?? undefined
		deck.timelineFile = undefined
		deck.importDiagnostics = undefined
	}
	for (const operation of operations) {
		if (operation.kind === 'set-native-background') {
			for (const slide of deck.slides) {
				const layout = readPresentationSlideLayout(slide.html)
				if (!layout) continue
				if (
					(layout.background ?? nativeSlideLayoutStyle.background) ===
					operation.background
				)
					continue
				slide.html = presentationSlideFromLayout({
					...layout,
					background: operation.background,
				}).html
			}
			continue
		}
		if (operation.kind === 'insert' || operation.kind === 'move') {
			let slide
			if (operation.kind === 'insert') slide = operation.slide
			else {
				if (operation.id === operation.after_id)
					throw new Error('A slide cannot be moved after itself.')
				const from = deck.slides.findIndex((item) => item.id === operation.id)
				if (from === -1) throw new Error('The slide no longer exists.')
				slide = deck.slides.splice(from, 1)[0]!
			}
			const after =
				operation.after_id === null
					? -1
					: deck.slides.findIndex((item) => item.id === operation.after_id)
			if (after === -1 && operation.after_id !== null)
				throw new Error('The destination slide no longer exists.')
			deck.slides.splice(after + 1, 0, slide)
			continue
		}
		const index = deck.slides.findIndex((slide) => slide.id === operation.id)
		if (index === -1) throw new Error('The slide no longer exists.')
		if (operation.kind === 'remove') deck.slides.splice(index, 1)
		else {
			const previous = deck.slides[index]!
			const next = { ...previous, ...operation.changes }
			if (
				operation.changes.revealIds &&
				operation.changes.notes === undefined &&
				previous.notes !== undefined
			) {
				const ids = presentationRevealIds(previous)
				const notes = presentationNoteCues(previous.notes)
				next.notes = operation.changes.revealIds
					.map((id) => notes[ids.indexOf(id)] ?? '')
					.join('\n[click] ')
			}
			deck.slides[index] = next
		}
	}
	return JSON.stringify(workspacePresentationSchema.parse(deck))
}

export const powerPointImportSchema = fileCreateSchema
	.pick({ file_id: true, write_id: true, name: true, parent_id: true })
	.extend({
		source_file_id: z.uuid(),
		source_revision_id: z.uuid().optional(),
		timeline_asset: fileCreateSchema
			.pick({ file_id: true, write_id: true })
			.optional(),
	})
	.refine(
		(input) =>
			new Set([
				input.file_id,
				input.source_file_id,
				input.timeline_asset?.file_id,
			]).size === 3,
		'Use distinct IDs for the source, presentation, and timeline asset.',
	)

export const hyperFramesImportSchema = fileCreateSchema
	.pick({ file_id: true, write_id: true, name: true, parent_id: true })
	.extend({
		html: z
			.string()
			.max(htmlTimelineMaxBytes)
			.refine(
				(html) =>
					new TextEncoder().encode(html).byteLength <= htmlTimelineMaxBytes,
				'Timeline HTML must be 16 MiB or smaller.',
			),
		assets: z
			.record(
				z.string().min(1).max(2048),
				z.discriminatedUnion('encoding', [
					z.object({
						encoding: z.literal('utf8'),
						content: z.string().max(htmlTimelineMaxBytes),
					}),
					z.object({
						encoding: z.literal('base64'),
						mediaType: fileMediaTypeSchema,
						content: filePayloadSchema.pipe(z.base64()),
					}),
				]),
			)
			.optional(),
		timeline_asset: fileCreateSchema
			.pick({ file_id: true, write_id: true })
			.optional(),
	})
	.superRefine((input, ctx) => {
		if (input.timeline_asset?.file_id === input.file_id)
			ctx.addIssue({
				code: 'custom',
				path: ['timeline_asset'],
				message: 'The timeline asset needs its own file ID.',
			})
		if (
			!input.timeline_asset &&
			!fileContentSchema.safeParse(input.html).success
		)
			ctx.addIssue({
				code: 'custom',
				path: ['timeline_asset'],
				message: 'Supply a timeline asset ID for HTML larger than 64 KiB.',
			})
	})
