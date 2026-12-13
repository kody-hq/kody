import PptxGenJS from 'pptxgenjs'
import { isPowerPointSlideHtml } from '#universal/powerpoint-slide-html.ts'
import {
	readPresentationSlideLayout,
	nativeSlideColors,
	slideShapeColor,
	type SlideTextSlot,
} from '#universal/presentation-slide-layouts.ts'
import type { readWorkspacePresentation } from '#universal/workspace-presentation.ts'

type Deck = ReturnType<typeof readWorkspacePresentation>

function inertHtml(html: string) {
	const template = document.createElement('template')
	template.innerHTML = html
	return template.content
}

function importedSlideHtml(timeline: string | undefined) {
	const contents = new Map<string, string>()
	if (!timeline) return contents
	const prefix =
		'<script>globalThis.kodyPresentationData=parent.kodyPresentationData;</script>'
	for (const frame of inertHtml(timeline).querySelectorAll(
		'iframe[data-kody-slide][srcdoc]',
	)) {
		const id = frame.getAttribute('data-kody-slide')!
		const html = frame.getAttribute('srcdoc')!
		if (html.startsWith(prefix)) contents.set(id, html.slice(prefix.length))
	}
	return contents
}

function percentage(value: string, extent: number, fallback = 0) {
	if (!/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?%$/i.test(value)) return fallback
	const relative = Number.parseFloat(value)
	return Number.isFinite(relative)
		? (Math.max(-1000, Math.min(1000, relative)) * extent) / 100
		: fallback
}

function color(value: string) {
	const hex = /^#([a-f0-9]{6})$/i.exec(value)?.[1]
	if (hex) return hex
	const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(value)
	return rgb
		?.slice(1)
		.map((part) => Number(part).toString(16).padStart(2, '0'))
		.join('')
}

function editableRuns(
	paragraph: Element,
	width: number,
): Array<PptxGenJS.TextProps> {
	const align = (paragraph as HTMLElement).style.textAlign
	const alignment =
		align === 'center' || align === 'right' || align === 'justify'
			? align
			: 'left'
	return Array.from(paragraph.children, (child) => {
		const style = (child as HTMLElement).style
		return {
			text: child.textContent ?? '',
			options: {
				align: alignment,
				breakLine: child.localName === 'br',
				bold: style.fontWeight === '700' || undefined,
				italic: style.fontStyle === 'italic',
				underline:
					style.textDecoration === 'underline' ? { style: 'sng' } : undefined,
				color: color(style.color),
				fontSize: style.fontSize.endsWith('vw')
					? percentage(style.fontSize.replace(/vw$/, '%'), width * 72) ||
						undefined
					: undefined,
			},
		}
	})
}

function addImportedSlide(
	slide: PptxGenJS.Slide,
	html: string,
	width: number,
	height: number,
) {
	const body = html.indexOf('<body>')
	const background = /margin:0;background:#([a-f0-9]{6});overflow:hidden/i.exec(
		html.slice(0, body),
	)?.[1]
	slide.background = { color: background ?? 'FFFFFF' }
	for (const child of inertHtml(html.slice(body + 6, -7)).children) {
		const style = (child as HTMLElement).style
		const box = {
			x: percentage(style.left, width),
			y: percentage(style.top, height),
			w: percentage(style.width, width, width),
			h: percentage(style.height, height, height * 0.13),
		}
		const rotate = Number(
			/^rotate\((-?[\d.]+)deg\)$/.exec(style.transform)?.[1] ?? 0,
		)
		if (child.localName === 'img') {
			const data = child.getAttribute('src') ?? ''
			if (
				/^data:image\/(?:png|jpeg|gif|webp|avif);base64,[a-z0-9+/=]+$/i.test(
					data,
				)
			)
				slide.addImage({ ...box, data, rotate })
			continue
		}
		if (child.localName !== 'section') continue
		const table = child.querySelector('table')
		if (table) {
			const rows = Array.from(table.rows, (row) =>
				Array.from(row.cells, (cell) => ({
					text: Array.from(cell.children, (p) => p.textContent).join('\n'),
					options: { colspan: cell.colSpan, rowspan: cell.rowSpan },
				})),
			)
			if (rows.length)
				slide.addTable(rows, { ...box, autoPage: false, fontSize: 14 })
			continue
		}
		const runs = Array.from(child.children).flatMap((paragraph, index) => {
			const result = editableRuns(paragraph, width)
			if (index < child.children.length - 1 && result.length)
				result[result.length - 1]!.options!.breakLine = true
			return result
		})
		const fill = color(style.backgroundColor)
		const heading = child.classList.contains('heading')
		if (runs.some((run) => run.text)) {
			slide.addText(runs, {
				...box,
				rotate,
				margin: 4,
				valign: 'top',
				fit: 'shrink',
				fontSize: width * 72 * (heading ? 0.054 : 0.031),
				fontFace: 'Arial',
				color: '15171A',
				bold: heading,
				...(fill && { fill: { color: fill } }),
			})
		} else if (fill) {
			slide.addShape('rect', {
				...box,
				rotate,
				fill: { color: fill },
				line: { type: 'none' },
			})
		}
	}
}

export async function exportPresentationPowerPoint(
	deck: Deck,
	title: string,
	timeline?: string,
	captureFrame?: (slideId: string) => Promise<string>,
) {
	const pptx = new PptxGenJS()
	const viewport = deck.viewport ?? { width: 16, height: 9 }
	const width = 13.3333
	const height = (width * viewport.height) / viewport.width
	pptx.defineLayout({ name: 'Kody', width, height })
	pptx.layout = 'Kody'
	pptx.title = title
	const left = width * 0.08
	const inner = width - left * 2

	const importedSlides = importedSlideHtml(timeline)
	for (const source of deck.slides) {
		const html = source.html || importedSlides.get(source.sceneId ?? '') || ''
		const slide = pptx.addSlide()
		if (source.notes) slide.addNotes(source.notes)
		if (isPowerPointSlideHtml(html)) {
			addImportedSlide(slide, html, width, height)
			continue
		}
		const layout = readPresentationSlideLayout(html)
		if (!layout) {
			if (!captureFrame) throw new Error('This slide uses a custom layout.')
			slide.addImage({
				data: await captureFrame(source.id),
				altText: source.title,
				x: 0,
				y: 0,
				w: width,
				h: height,
			})
			continue
		}
		const box = (slot: SlideTextSlot, x: number, y: number, w: number) => ({
			x: x + ((layout.offsets?.[slot]?.x ?? 0) * width) / 100,
			y: y + ((layout.offsets?.[slot]?.y ?? 0) * height) / 100,
			w:
				layout.offsets?.[slot]?.width === undefined
					? w
					: (layout.offsets[slot].width * width) / 100,
		})
		const palette = nativeSlideColors(layout.background)
		slide.background = { color: palette.background.slice(1) }
		const centered = layout.layout === 'title'
		const titleTop = height * (centered ? 0.32 : 0.08)
		slide.addText(layout.title, {
			...box('title', left, titleTop, inner),
			h: height * 0.18,
			fontFace: 'Arial',
			fontSize: (54 * (layout.offsets?.title?.size ?? 100)) / 100,
			bold: true,
			color: palette.titleColor.slice(1),
			align: layout.offsets?.title?.align ?? (centered ? 'center' : 'left'),
			valign: 'middle',
			margin: 0,
			fit: 'shrink',
		})
		const bodyTop = titleTop + height * 0.22
		const secondColumn = layout.layout === 'two-column'
		const gap = width * 0.06
		const columnWidth = secondColumn ? (inner - gap) / 2 : inner
		for (const [index, text] of [layout.body, layout.secondColumn].entries()) {
			if (!text) continue
			const slot = index ? 'secondColumn' : 'body'
			slide.addText(text, {
				...box(slot, left + index * (columnWidth + gap), bodyTop, columnWidth),
				h: height * 0.92 - bodyTop,
				fontFace: 'Arial',
				fontSize: (27 * (layout.offsets?.[slot]?.size ?? 100)) / 100,
				color: palette.bodyColor.slice(1),
				align: layout.offsets?.[slot]?.align ?? (centered ? 'center' : 'left'),
				valign: 'top',
				margin: 0,
				fit: 'shrink',
			})
		}
		for (const box of layout.textBoxes ?? []) {
			if (box.image) {
				slide.addImage({
					data: box.image.data,
					altText: box.text,
					x: (width * box.x) / 100,
					y: (height * box.y) / 100,
					w: (width * box.width) / 100,
					h: (height * box.image.height) / 100,
				})
				continue
			}
			if (box.shape) {
				slide.addShape(
					box.shape.kind === 'ellipse'
						? pptx.ShapeType.ellipse
						: pptx.ShapeType.rect,
					{
						x: (width * box.x) / 100,
						y: (height * box.y) / 100,
						w: (width * box.width) / 100,
						h: (height * box.shape.height) / 100,
						fill: { color: (box.shape.fill ?? slideShapeColor).slice(1) },
						line: { transparency: 100 },
					},
				)
				continue
			}
			slide.addText(box.text, {
				x: (width * box.x) / 100,
				y: (height * box.y) / 100,
				w: (width * box.width) / 100,
				h: (height * (100 - box.y)) / 100,
				fontFace: 'Arial',
				fontSize: (27 * (box.size ?? 100)) / 100,
				align: box.align ?? 'left',
				color: palette.bodyColor.slice(1),
				valign: 'top',
				margin: 0,
				fit: 'shrink',
			})
		}
	}
	const data = await pptx.write({ outputType: 'blob' })
	if (!(data instanceof Blob))
		throw new Error('Could not write the PowerPoint file.')
	return data
}
