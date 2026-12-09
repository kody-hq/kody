import { z } from 'zod'
import { htmlPreviewMaxBytes } from './html-preview.ts'

export const presentationSlideLayouts = [
	{ id: 'title', label: 'Title and subtitle' },
	{ id: 'content', label: 'Title and body' },
	{ id: 'two-column', label: 'Two columns' },
] as const

type SlideLayout = (typeof presentationSlideLayouts)[number]['id']

export const nativeSlideLayoutStyle = {
	background: '#111827',
	titleColor: '#f9fafb',
	bodyColor: '#d1d5db',
	fontFamily: 'system-ui,sans-serif',
	padding: 8,
	titleSize: 6,
	bodySize: 3,
	titleGap: 4,
	columnGap: 6,
	titleLineHeight: 1.1,
	bodyLineHeight: 1.4,
} as const

const slideColor = z.string().regex(/^#[a-f0-9]{6}$/)

export function nativeSlideColors(background?: string) {
	if (!background || background === nativeSlideLayoutStyle.background)
		return nativeSlideLayoutStyle
	const rgb = [1, 3, 5].map((start) => {
		const channel =
			Number.parseInt(background.slice(start, start + 2), 16) / 255
		return channel <= 0.04045
			? channel / 12.92
			: ((channel + 0.055) / 1.055) ** 2.4
	})
	const luminance = rgb[0]! * 0.2126 + rgb[1]! * 0.7152 + rgb[2]! * 0.0722
	const foreground =
		luminance > Math.sqrt(0.05 * 1.05) - 0.05 ? '#000000' : '#ffffff'
	return { background, titleColor: foreground, bodyColor: foreground }
}

export const slideTextSizes = [75, 100, 125, 150, 200] as const
export const slideTextAlignments = ['left', 'center', 'right'] as const

const offset = z.object({
	x: z.number().finite().min(-100).max(100),
	y: z.number().finite().min(-100).max(100),
	width: z.number().finite().min(5).max(100).optional(),
	size: z.union(slideTextSizes.map((size) => z.literal(size))).optional(),
	align: z.enum(slideTextAlignments).optional(),
})
const slideOffsets = z.object({
	title: offset.optional(),
	body: offset.optional(),
	secondColumn: offset.optional(),
})
export type SlideTextSlot = keyof z.infer<typeof slideOffsets>
export type SlideTextOffset = z.infer<typeof offset>
const slotSelectors = {
	title: 'main > h1',
	body: 'main > p,.columns > div:first-child',
	secondColumn: '.columns > div:last-child',
} satisfies Record<SlideTextSlot, string>
const offsetMarker = /<meta name="kody-slide-offsets" content="([^"]+)">/

export const slideShapeColor = '#2563eb'
const slideShape = z.object({
	kind: z.enum(['rectangle', 'ellipse']),
	fill: slideColor.optional(),
	height: z.number().finite().min(5).max(100),
})
const slideImage = z.object({
	data: z
		.string()
		.max(htmlPreviewMaxBytes)
		.regex(/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/),
	height: z.number().finite().min(5).max(100),
})
const freeformText = offset.extend({
	x: z.number().finite().min(0).max(95),
	y: z.number().finite().min(0).max(99),
	width: z.number().finite().min(5).max(100),
	text: z.string().max(3000),
	shape: slideShape.optional(),
	image: slideImage.optional(),
})
export type SlideTextBox = z.infer<typeof freeformText>
export const maxSlideTextBoxes = 20
const textBoxesSchema = z.array(freeformText).max(maxSlideTextBoxes)

export type SlideLayoutContent = {
	layout: SlideLayout
	title: string
	body?: string
	secondColumn?: string
	background?: string
	offsets?: z.infer<typeof slideOffsets>
	textBoxes?: Array<SlideTextBox>
}

function escapeText(text: string) {
	return text
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
}

function renderLayout({
	layout,
	title,
	body = '',
	secondColumn = '',
	background,
	offsets,
	textBoxes,
}: SlideLayoutContent) {
	const style = {
		...nativeSlideLayoutStyle,
		...nativeSlideColors(slideColor.optional().parse(background)),
	}
	const text = (value: string) =>
		value ? '<p>' + escapeText(value) + '</p>' : ''
	const content =
		layout === 'two-column'
			? '<div class="columns"><div>' +
				text(body) +
				'</div><div>' +
				text(secondColumn) +
				'</div></div>'
			: text(body)
	const positioned = offsets && slideOffsets.parse(offsets)
	const positionCss = Object.entries(positioned ?? {})
		.map(([slot, { x, y, width, size, align }]) => {
			const selector = slotSelectors[slot as SlideTextSlot]
			const sizeInVw =
				size === undefined
					? undefined
					: ((slot === 'title' ? style.titleSize : style.bodySize) * size) / 100
			return (
				selector +
				`{position:relative;left:${x}vw;top:${y}vh${width === undefined ? '' : `;width:${width}vw`}${align ? `;text-align:${align}` : ''}${sizeInVw === undefined ? '' : `;font-size:${sizeInVw}vw`}}` +
				(sizeInVw !== undefined && slot !== 'title'
					? '.columns > div:' +
						(slot === 'body' ? 'first-child' : 'last-child') +
						' > p{font-size:inherit}'
					: '')
			)
		})
		.join('')
	const marker = positionCss
		? `<meta name="kody-slide-offsets" content="${encodeURIComponent(JSON.stringify(positioned))}">`
		: ''

	const boxes = textBoxesSchema
		.parse(textBoxes ?? [])
		.map(({ x, y, width, text, shape, image, size, align }) => {
			const geometry = `${x}vw;top:${y}vh;width:${width}vw`
			if (shape) {
				const rounding = shape.kind === 'ellipse' ? '50%' : '0'
				return `<div data-shape="${shape.kind}" style="position:absolute;left:${geometry};height:${shape.height}vh;background:${shape.fill ?? slideShapeColor};border-radius:${rounding}"></div>`
			}
			if (image) {
				const alt = escapeText(text).replaceAll('"', '&quot;')
				return `<img alt="${alt}" style="position:absolute;left:${geometry};height:${image.height}vh" src="${image.data}">`
			}
			const sizeAttribute =
				size === undefined ? '' : ` data-text-size="${size}"`
			const textStyle = `text-align:${align ?? 'start'}${size === undefined ? '' : `;font-size:${(style.bodySize * size) / 100}vw`}`
			return `<p${sizeAttribute} style="position:absolute;left:${geometry};${textStyle}">${escapeText(text)}</p>`
		})
		.join('')

	return `<!doctype html><html><head><meta charset="utf-8">${marker}<style>
html,body{margin:0;min-height:100%;background:${style.background};color:${style.titleColor};font-family:${style.fontFamily}}
main{box-sizing:border-box;min-height:100vh;padding:${style.padding}vh ${style.padding}vw;overflow-wrap:anywhere}
main.title{display:grid;align-content:center;text-align:center}
h1{margin:0 0 ${style.titleGap}vh;font-size:clamp(1.5rem,${style.titleSize}vw,7rem);line-height:${style.titleLineHeight}}
p{margin:0;font-size:clamp(1rem,${style.bodySize}vw,3.5rem);line-height:${style.bodyLineHeight};color:${style.bodyColor};white-space:pre-wrap}
.columns{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:${style.columnGap}vw}
${positionCss}</style></head><body><main class="${layout}"><h1>${escapeText(title)}</h1>${content}</main>${boxes}</body></html>`
}

export function presentationSlideFromLayout(
	options: Parameters<typeof renderLayout>[0],
) {
	return {
		id: crypto.randomUUID(),
		title: options.title,
		html: renderLayout(options),
	}
}

export function readPresentationSlideLayout(
	html: string,
): SlideLayoutContent | undefined {
	for (const title of ['Untitled presentation', 'Untitled slide']) {
		if (html === '<h1>' + title + '</h1>')
			return { layout: 'title' as const, title, body: '', secondColumn: '' }
	}
	const match =
		/<main class="(title|content|two-column)"><h1>([^<]*)<\/h1>([\s\S]*?)<\/main>([\s\S]*?)<\/body><\/html>$/.exec(
			html,
		)
	if (!match) return
	const layout = presentationSlideLayouts.find(
		(option) => option.id === match[1],
	)?.id
	if (!layout) return
	const decode = (value: string) =>
		value
			.replaceAll('&lt;', '<')
			.replaceAll('&gt;', '>')
			.replaceAll('&amp;', '&')
	const text = '<p>([^<]*)</p>'
	const sections = new RegExp(
		layout === 'two-column'
			? '^<div class="columns"><div>(?:' +
					text +
					')?</div><div>(?:' +
					text +
					')?</div></div>$'
			: '^(?:' + text + ')?$',
	).exec(match[3]!)
	if (!sections) return
	const marker = offsetMarker.exec(html)?.[1]
	let offsets: SlideLayoutContent['offsets']
	if (marker) {
		try {
			offsets = slideOffsets.parse(JSON.parse(decodeURIComponent(marker)))
		} catch {
			return
		}
	}

	const textBoxes = textBoxesSchema.safeParse(
		Array.from(
			match[4]!.matchAll(
				/<(?:p(?: data-text-size="(?<size>[0-9]+)")?|div data-shape="(?<shape>rectangle|ellipse)"|img alt="(?<alt>[^"]*)") style="position:absolute;left:(?<x>[\d.]+)vw;top:(?<y>[\d.]+)vh;width:(?<width>[\d.]+)vw;(?:text-align:(?<align>start|left|center|right)(?:;font-size:[\d.]+vw)?">(?<text>[^<]*)<\/p>|height:(?<height>[\d.]+)vh(?:;background:(?<fill>#[a-f0-9]{6});border-radius:[^"]*"><\/div>|" src="(?<image>[^"]+)">))/g,
			),
			({ groups }) => ({
				x: Number(groups?.x),
				y: Number(groups?.y),
				width: Number(groups?.width),
				size: groups?.size ? Number(groups.size) : undefined,
				align: groups?.align === 'start' ? undefined : groups?.align,
				text: decode(
					groups?.text ?? groups?.alt?.replaceAll('&quot;', '"') ?? '',
				),
				shape: groups?.shape
					? {
							kind: groups.shape,
							height: Number(groups.height),
							...(groups.fill !== slideShapeColor && { fill: groups.fill }),
						}
					: undefined,
				image: groups?.image
					? { data: groups.image, height: Number(groups.height) }
					: undefined,
			}),
		),
	)
	if (!textBoxes.success) return

	const background =
		/html,body\{margin:0;min-height:100%;background:(#[a-f0-9]{6});/.exec(
			html,
		)?.[1]

	const result = {
		layout,
		title: decode(match[2]!),
		body: decode(sections[1] ?? ''),
		secondColumn: decode(sections[2] ?? ''),
		...(background &&
			background !== nativeSlideLayoutStyle.background && { background }),
		...(offsets && { offsets }),
		...(textBoxes.data.length > 0 && { textBoxes: textBoxes.data }),
	}
	if (renderLayout(result) === html) return result
}
