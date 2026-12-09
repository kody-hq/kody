import { DOMParser } from '@xmldom/xmldom'
import JSZip from 'jszip'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { encodeCollaborationBytes } from '#universal/file-collaboration.ts'
import { fileContentSchema } from '#universal/files.ts'
import { htmlTimelineMaxBytes } from '#universal/html-preview.ts'
import { nativePresentationComposition } from '#universal/native-presentation-composition.ts'
import {
	maxPresentationNotesLength,
	workspacePresentationSchema,
	type readWorkspacePresentation,
} from '#universal/workspace-presentation.ts'
import { powerpointSlideHtmlMarker } from '#universal/powerpoint-slide-html.ts'
import { zipDirectory } from '#universal/zip-directory.ts'

type Deck = ReturnType<typeof readWorkspacePresentation>
type Slide = Deck['slides'][number]
type Size = { width: number; height: number }
const xmlLimit = 2 * 1024 * 1024
const containerOrigin = 'https://pptx.invalid'
const relationNamespace =
	'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

function elements(node: Document | Element, name: string) {
	return Array.from(node.getElementsByTagNameNS('*', name))
}
function children(node: Node | undefined) {
	return Array.from<Node>(node?.childNodes ?? []).filter(
		(child): child is Element => child.nodeType === 1,
	)
}
function child(node: Node | undefined, name: string) {
	return children(node).find((element) => element.localName === name)
}

function safeText(value: string) {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
}

function number(node: Element | undefined, attribute: string) {
	const value = node?.getAttribute(attribute)
	if (
		value === undefined ||
		value === null ||
		value === '' ||
		!/^-?\d+$/.test(value)
	)
		return
	const parsed = Number(value)
	if (Number.isSafeInteger(parsed) && Math.abs(parsed) <= 1_000_000_000)
		return parsed
}

function color(node: Element | undefined) {
	const hex = child(child(node, 'solidFill'), 'srgbClr')?.getAttribute('val')
	return hex && /^[a-f0-9]{6}$/i.test(hex) ? '#' + hex : undefined
}

function geometry(node: Element | undefined, size: Size) {
	const position = child(node, 'off')
	const extents = child(node, 'ext')
	const x = number(position, 'x')
	const y = number(position, 'y')
	const width = number(extents, 'cx')
	const height = number(extents, 'cy')
	if (
		x === undefined ||
		y === undefined ||
		!width ||
		width < 0 ||
		!height ||
		height < 0
	)
		return
	const rotation = (number(node, 'rot') ?? 0) / 60000
	return `position:absolute;left:${(x / size.width) * 100}%;top:${(y / size.height) * 100}%;width:${(width / size.width) * 100}%;height:${(height / size.height) * 100}%;transform:rotate(${rotation}deg);`
}

function paragraphText(node: Element) {
	return children(node)
		.map((item) =>
			item.localName === 'br' ? '\n' : (child(item, 't')?.textContent ?? ''),
		)
		.join('')
}

function paragraph(node: Element, size: Size) {
	const properties = child(node, 'pPr')
	const alignment = properties?.getAttribute('algn')
	const align =
		alignment === 'ctr'
			? 'center'
			: alignment === 'r'
				? 'right'
				: alignment === 'just'
					? 'justify'
					: 'left'
	const inline = children(node)
		.map((run) => {
			if (run.localName === 'br') return '<br>'
			const text = child(run, 't')?.textContent
			if (!text) return ''
			const style = child(run, 'rPr')
			const fontSize =
				number(style, 'sz') ?? number(child(properties, 'defRPr'), 'sz')
			const faceColor = color(style)
			const css = [
				fontSize && fontSize > 0
					? `font-size:${(fontSize * 12700) / size.width}vw`
					: '',
				style?.getAttribute('b') === '1' ? 'font-weight:700' : '',
				style?.getAttribute('i') === '1' ? 'font-style:italic' : '',
				style?.getAttribute('u') && style.getAttribute('u') !== 'none'
					? 'text-decoration:underline'
					: '',
				faceColor ? 'color:' + faceColor : '',
			]
				.filter(Boolean)
				.join(';')
			return '<span style="' + css + '">' + safeText(text) + '</span>'
		})
		.join('')
	return `<p style="text-align:${align}">${inline || '<br>'}</p>`
}

function table(node: Element, size: Size) {
	return (
		'<table>' +
		children(node)
			.filter((row) => row.localName === 'tr')
			.map(
				(row) =>
					'<tr>' +
					children(row)
						.filter(
							(cell) =>
								cell.localName === 'tc' &&
								cell.getAttribute('hMerge') !== '1' &&
								cell.getAttribute('vMerge') !== '1',
						)
						.map((cell) => {
							const columns = number(cell, 'gridSpan') ?? 1
							const rows = number(cell, 'rowSpan') ?? 1
							return `<td colspan="${Math.max(1, Math.min(250, columns))}" rowspan="${Math.max(1, Math.min(250, rows))}">${elements(
								cell,
								'p',
							)
								.map((p) => paragraph(p, size))
								.join('')}</td>`
						})
						.join('') +
					'</tr>',
			)
			.join('') +
		'</table>'
	)
}

function internalPart(part: string, target: string) {
	try {
		const url = new URL(target, containerOrigin + '/' + part)
		if (url.origin === containerOrigin && !url.search && !url.hash)
			return decodeURIComponent(url.pathname.slice(1))
	} catch {}
}

function relationPath(part: string) {
	const slash = part.lastIndexOf('/')
	return part.slice(0, slash + 1) + '_rels/' + part.slice(slash + 1) + '.rels'
}

async function slideId(fileId: string, part: string) {
	const hash = await sha256Hex(JSON.stringify([fileId, part]))
	return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`
}

function archivePart(file: JSZip.JSZipObject, limit: number) {
	return new Promise<Uint8Array>((resolve, reject) => {
		// JSZip exposes internalStream in browsers and Workers, but its types omit it.
		const stream = (
			file as JSZip.JSZipObject & {
				internalStream(type: 'uint8array'): {
					on(event: 'data', callback: (chunk: Uint8Array) => void): void
					on(event: 'error', callback: (error: Error) => void): void
					on(event: 'end', callback: () => void): void
					pause(): void
					resume(): void
				}
			}
		).internalStream('uint8array')
		const chunks: Array<Uint8Array> = []
		let length = 0
		stream.on('data', (chunk: Uint8Array) => {
			length += chunk.byteLength
			if (length > limit) {
				stream.pause()
				reject(new Error('A PowerPoint part exceeds the import limit.'))
			} else chunks.push(chunk)
		})
		stream.on('error', reject)
		stream.on('end', () => {
			const bytes = new Uint8Array(length)
			let offset = 0
			for (const chunk of chunks) {
				bytes.set(chunk, offset)
				offset += chunk.byteLength
			}
			resolve(bytes)
		})
		stream.resume()
	})
}

export async function importPowerPointPresentation(
	fileId: string,
	bytes: Uint8Array<ArrayBuffer>,
) {
	const entries = zipDirectory(
		bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
	)
	const sizes = new Map(entries.map((entry) => [entry.name, entry.bytes]))
	if (sizes.size !== entries.length)
		throw new Error('The PowerPoint archive contains duplicate parts.')
	const zip = await JSZip.loadAsync(bytes)
	async function part(path: string, limit: number) {
		const file = zip.file(path)
		if (!file || !sizes.has(path))
			throw new Error('A PowerPoint document part is missing.')
		if (sizes.get(path)! > limit)
			throw new Error('A PowerPoint part exceeds the import limit.')
		return archivePart(file, limit)
	}
	async function xml(path: string) {
		const source = new TextDecoder().decode(await part(path, xmlLimit))
		if (/<!DOCTYPE|<!ENTITY/i.test(source))
			throw new Error(
				'A PowerPoint XML part contains an unsupported declaration.',
			)
		let invalid = false
		const doc = new DOMParser({
			errorHandler: {
				warning: () => {},
				error: () => {
					invalid = true
				},
				fatalError: () => {
					invalid = true
				},
			},
		}).parseFromString(source, 'application/xml')
		if (invalid || !doc.documentElement)
			throw new Error('A PowerPoint XML part is invalid.')
		return doc
	}
	async function relations(path: string) {
		const rel = relationPath(path)
		const document = sizes.has(rel) ? await xml(rel) : undefined
		const result = new Map<string, { part: string; type: string }>()
		for (const row of document ? elements(document, 'Relationship') : []) {
			if (row.getAttribute('TargetMode') === 'External') continue
			const id = row.getAttribute('Id')
			const target = row.getAttribute('Target')
			const resolved = target && internalPart(path, target)
			if (id && resolved)
				result.set(id, { part: resolved, type: row.getAttribute('Type') ?? '' })
		}
		return result
	}
	const images = new Map<string, Promise<string | undefined>>()
	function image(path: string) {
		let pending = images.get(path)
		if (!pending) {
			pending = (async () => {
				const extension = /\.(png|jpe?g|gif|webp|avif)$/i
					.exec(path)?.[1]
					?.toLowerCase()
				if (!extension || !path.startsWith('ppt/media/')) return
				const mime = extension === 'jpg' ? 'jpeg' : extension
				return (
					'data:image/' +
					mime +
					';base64,' +
					encodeCollaborationBytes(await part(path, 8 * 1024 * 1024))
				)
			})()
			images.set(path, pending)
		}
		return pending
	}
	const mainPart = 'ppt/presentation.xml'
	const presentation = await xml(mainPart)
	const references = await relations(mainPart)
	const slideList = children(elements(presentation, 'sldIdLst')[0]).filter(
		(entry) => entry.localName === 'sldId',
	)
	if (!slideList.length || slideList.length > 250)
		throw new Error('PowerPoint imports need between 1 and 250 slides.')
	const dimension = elements(presentation, 'sldSz')[0]
	const size: Size = {
		width: number(dimension, 'cx') ?? 12192000,
		height: number(dimension, 'cy') ?? 6858000,
	}
	if (size.width <= 0 || size.height <= 0)
		throw new Error('The PowerPoint slide size is invalid.')
	const scale = 1600 / Math.max(size.width, size.height)
	const viewport = {
		width: Math.max(1, Math.round(size.width * scale)),
		height: Math.max(1, Math.round(size.height * scale)),
	}
	const slides: Array<Slide> = []
	const warnings = new Set<string>()
	let htmlBytes = 0
	for (const [index, entry] of slideList.entries()) {
		const reference =
			entry.getAttributeNS(relationNamespace, 'id') ||
			entry.getAttribute('r:id')
		const related = reference ? references.get(reference) : undefined
		if (!related?.type.endsWith('/slide'))
			throw new Error('The PowerPoint slide list contains a missing slide.')
		const path = related.part
		const source = await xml(path)
		const links = await relations(path)
		const layoutPath = [...links.values()].find(({ type }) =>
			type.endsWith('/slideLayout'),
		)?.part
		const layout = layoutPath ? await xml(layoutPath) : undefined
		const layoutTree = layout && elements(layout, 'spTree')[0]
		const layoutShapes = children(layoutTree)
		const shapes = children(elements(source, 'spTree')[0])
		const contents: Array<string> = []
		let title = ''
		let fallbackTitle = ''
		let position = 12
		for (const shape of shapes) {
			const kind = shape.localName
			if (kind === 'nvGrpSpPr' || kind === 'grpSpPr') continue
			const shapeProperties = child(shape, 'spPr')
			const placeholder = elements(shape, 'ph')[0]
			const placeholderType = placeholder?.getAttribute('type')
			const slot = placeholder?.getAttribute('idx')
			const layoutShape =
				placeholder &&
				layoutShapes.find((candidate) => {
					const target = elements(candidate, 'ph')[0]
					return (
						target &&
						(slot
							? slot === target.getAttribute('idx')
							: placeholderType === target.getAttribute('type'))
					)
				})
			const layoutProperties = child(layoutShape || undefined, 'spPr')
			const transform =
				child(shapeProperties, 'xfrm') ??
				child(shape, 'xfrm') ??
				child(layoutProperties, 'xfrm')
			const css = geometry(transform, size)
			if (kind === 'sp') {
				const body = child(shape, 'txBody')
				const paragraphs = children(body).filter((p) => p.localName === 'p')
				const text = paragraphs.map(paragraphText).join('\n').trim()
				if (text && !fallbackTitle) fallbackTitle = text
				if (
					text &&
					!title &&
					(placeholderType === 'title' || placeholderType === 'ctrTitle')
				)
					title = text
				const fill = color(shapeProperties)
				if (
					elements(shapeProperties ?? shape, 'prstGeom').some(
						(shape) =>
							!['rect', 'roundRect'].includes(shape.getAttribute('prst') ?? ''),
					)
				)
					warnings.add('Some PowerPoint shapes were simplified.')
				if (!css && !text) continue
				const fallback = `position:absolute;left:8%;top:${position}%;width:84%;`
				if (!css) position += Math.max(12, paragraphs.length * 6)
				const role =
					placeholderType === 'title' || placeholderType === 'ctrTitle'
				contents.push(
					`<section class="shape${role ? ' heading' : ''}" style="${css ?? fallback}${fill ? 'background:' + fill : ''}">${paragraphs.map((p) => paragraph(p, size)).join('')}</section>`,
				)
			} else if (kind === 'pic') {
				const embed = elements(shape, 'blip')[0]?.getAttribute('r:embed')
				const asset = embed ? links.get(embed)?.part : undefined
				const url = asset ? await image(asset) : undefined
				if (url && css)
					contents.push(`<img alt="" src="${url}" style="${css}">`)
				else warnings.add('Some images could not be imported.')
				if (elements(shape, 'srcRect').length)
					warnings.add('Image cropping may differ from PowerPoint.')
			} else if (kind === 'graphicFrame' && elements(shape, 'tbl')[0] && css) {
				contents.push(
					`<section class="shape" style="${css}">${table(elements(shape, 'tbl')[0]!, size)}</section>`,
				)
			} else {
				warnings.add(
					'Some groups, charts, or other PowerPoint objects could not be imported.',
				)
			}
		}
		if (
			elements(source, 'timing').length ||
			elements(source, 'transition').length
		)
			warnings.add('PowerPoint animations and transitions were omitted.')
		const background =
			color(elements(source, 'bgPr')[0]) ||
			(layout && color(elements(layout, 'bgPr')[0])) ||
			'#ffffff'
		const html = `<!doctype html><meta charset="utf-8">${powerpointSlideHtmlMarker}<style>
html,body{width:100%;height:100%;margin:0;background:${background};overflow:hidden;color:#15171a;font:3.1vw/1.25 system-ui,sans-serif}
*{box-sizing:border-box}.shape{overflow:hidden;padding:.35em;overflow-wrap:anywhere}.heading{font-size:5.4vw;font-weight:650}
p{margin:0;white-space:pre-wrap}img{object-fit:fill}table{border-collapse:collapse;width:100%;height:100%;font-size:.8em}td{border:1px solid #9ca3af;padding:.2em}
</style><body>${contents.join('')}</body>`
		htmlBytes += new TextEncoder().encode(html).byteLength
		if (htmlBytes > htmlTimelineMaxBytes)
			throw new Error('The imported PowerPoint slides exceed 16 MiB.')
		const notesPath = [...links.values()].find(({ type }) =>
			type.endsWith('/notesSlide'),
		)?.part
		const notesSource = notesPath ? await xml(notesPath) : undefined
		const notes =
			notesSource &&
			elements(notesSource, 'sp')
				.filter(
					(shape) => elements(shape, 'ph')[0]?.getAttribute('type') === 'body',
				)
				.flatMap((shape) => elements(shape, 'p').map(paragraphText))
				.join('\n')
				.trim()
		const slide = {
			id: await slideId(fileId, path),
			title:
				(title || fallbackTitle).split('\n')[0]!.trim().slice(0, 200) ||
				'Slide ' + (index + 1),
			html,
			...(notes ? { notes: notes.slice(0, maxPresentationNotesLength) } : {}),
		}
		slides.push(slide)
	}
	const base = {
		version: 1 as const,
		viewport,
		importDiagnostics: [...warnings].map((message) => ({
			code: 'powerpoint-fidelity' as const,
			severity: 'warning' as const,
			message,
		})),
	}
	if (fileContentSchema.safeParse(JSON.stringify({ ...base, slides })).success)
		return {
			presentation: workspacePresentationSchema.parse({ ...base, slides }),
		}
	const timelineHtml = nativePresentationComposition({ ...base, slides })
	if (new TextEncoder().encode(timelineHtml).byteLength > htmlTimelineMaxBytes)
		throw new Error('The imported PowerPoint timeline exceeds 16 MiB.')
	return {
		presentation: workspacePresentationSchema.parse({
			...base,
			slides: slides.map(({ html: _, ...slide }) => ({
				...slide,
				html: '',
				sceneId: slide.id,
			})),
		}),
		timelineHtml,
	}
}
