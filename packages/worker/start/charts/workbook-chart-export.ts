import { serializeChartSvg } from '@tanstack/charts/export'
import type { WorkbookChart } from '#universal/workspace-workbook.ts'

type LegendPosition = NonNullable<WorkbookChart['legendPosition']>

type LegendEntry = { label: string; color: string; value?: string }

async function workbookChartImage(
	chart: SVGSVGElement,
	title: string,
	legend: Array<LegendEntry>,
	format: 'svg' | 'png',
	position: LegendPosition,
) {
	const namespace = 'http://www.w3.org/2000/svg'
	const doc = chart.ownerDocument
	const view = doc.defaultView
	const { width, height } = chart.viewBox.baseVal
	if (!view || width <= 0 || height <= 0)
		throw new Error('The chart is still loading.')
	const root = doc.createElementNS(namespace, 'svg')
	const vertical =
		legend.length > 0 && (position === 'left' || position === 'right')
	const sideWidth = vertical ? 216 : 0
	const plotWidth = Math.max(width, 288)
	const widthWithMargin = plotWidth + sideWidth + 32
	const columns = vertical ? 1 : Math.max(1, Math.floor(plotWidth / 200))
	const legendHeight = Math.ceil(legend.length / columns) * 24
	const contentHeight = vertical
		? Math.max(height, legendHeight)
		: height + legendHeight
	const exportHeight = 64 + contentHeight
	const plotX =
		16 +
		(vertical && position === 'left' ? sideWidth : 0) +
		(plotWidth - width) / 2
	const plotY = 40 + (position === 'top' ? legendHeight : 0)
	const legendX = 16 + (vertical && position === 'right' ? plotWidth + 16 : 0)
	const legendY = 55 + (position === 'bottom' ? height : 0)
	root.setAttribute('width', String(widthWithMargin))
	root.setAttribute('height', String(exportHeight))
	root.setAttribute('viewBox', `0 0 ${widthWithMargin} ${exportHeight}`)
	root.setAttribute('role', 'img')
	const accessibleTitle = doc.createElementNS(namespace, 'title')
	accessibleTitle.textContent = title
	root.append(accessibleTitle)

	const style = view.getComputedStyle(chart)
	const dialog = chart.closest('dialog, [role="dialog"]')
	const background = dialog
		? view.getComputedStyle(dialog).backgroundColor
		: '#ffffff'
	const surface = doc.createElementNS(namespace, 'rect')
	surface.setAttribute('width', '100%')
	surface.setAttribute('height', '100%')
	surface.setAttribute('fill', background)
	root.append(surface)
	const textColor = style.color || '#111827'
	const font = style.fontFamily || 'sans-serif'
	const canvas = doc.createElement('canvas')
	const context = canvas.getContext('2d')
	function addText(
		value: string,
		x: number,
		y: number,
		size: number,
		weight: number,
		available: number,
	) {
		const node = doc.createElementNS(namespace, 'text')
		node.setAttribute('x', String(x))
		node.setAttribute('y', String(y))
		node.setAttribute('fill', textColor)
		node.setAttribute('font-family', font)
		node.setAttribute('font-size', String(size))
		node.setAttribute('font-weight', String(weight))
		node.textContent = value
		if (context) {
			context.font = `${weight} ${size}px ${font}`
			if (context.measureText(value).width > available) {
				let start = 0
				let end = value.length
				while (start < end) {
					const middle = Math.ceil((start + end) / 2)
					if (
						context.measureText(value.slice(0, middle) + '…').width <= available
					)
						start = middle
					else end = middle - 1
				}
				node.textContent = value.slice(0, start) + '…'
				const fullText = doc.createElementNS(namespace, 'title')
				fullText.textContent = value
				node.append(fullText)
			}
		}
		root.append(node)
	}
	addText(title, 16, 28, 17, 600, widthWithMargin - 32)

	const parsed = new DOMParser().parseFromString(
		serializeChartSvg(chart),
		'image/svg+xml',
	)
	const plot = doc.importNode(parsed.documentElement, true)
	if (plot.localName !== 'svg') throw new Error('Could not export the chart.')
	plot.setAttribute('x', String(plotX))
	plot.setAttribute('y', String(plotY))
	root.append(plot)
	const columnWidth = vertical ? sideWidth - 16 : plotWidth / columns
	for (const [index, entry] of legend.entries()) {
		const x = legendX + (index % columns) * columnWidth
		const y = legendY + Math.floor(index / columns) * 24
		const swatch = doc.createElementNS(namespace, 'circle')
		swatch.setAttribute('cx', String(x + 5))
		swatch.setAttribute('cy', String(y - 4))
		swatch.setAttribute('r', '5')
		swatch.setAttribute('fill', entry.color)
		root.append(swatch)
		addText(
			entry.value ? entry.label + ' ' + entry.value : entry.label,
			x + 16,
			y,
			12,
			400,
			columnWidth - 24,
		)
	}

	const svg = new Blob([new XMLSerializer().serializeToString(root)], {
		type: 'image/svg+xml;charset=utf-8',
	})
	let result = svg
	if (format === 'png') {
		if (!context) throw new Error('PNG export is unavailable in this browser.')
		const source = URL.createObjectURL(svg)
		try {
			const image = new Image()
			image.src = source
			await image.decode()
			const scale = Math.min(2, 8192 / Math.max(widthWithMargin, exportHeight))
			canvas.width = Math.ceil(widthWithMargin * scale)
			canvas.height = Math.ceil(exportHeight * scale)
			context.drawImage(image, 0, 0, canvas.width, canvas.height)
			result = await new Promise<Blob>((resolve, reject) => {
				canvas.toBlob(
					(blob) =>
						blob
							? resolve(blob)
							: reject(new Error('Could not create the PNG.')),
					'image/png',
				)
			})
		} finally {
			URL.revokeObjectURL(source)
		}
	}
	return result
}

export async function copyWorkbookChartImage(
	chart: SVGSVGElement,
	title: string,
	legend: Array<LegendEntry>,
	position: LegendPosition,
) {
	const clipboard = chart.ownerDocument.defaultView?.navigator.clipboard
	if (
		!clipboard?.write ||
		typeof ClipboardItem === 'undefined' ||
		ClipboardItem.supports?.('image/png') === false
	)
		throw new Error('Copying images is unavailable in this browser.')
	// Start the clipboard write while the click still grants clipboard access.
	await clipboard.write([
		new ClipboardItem({
			'image/png': workbookChartImage(chart, title, legend, 'png', position),
		}),
	])
}

export async function downloadWorkbookChart(
	chart: SVGSVGElement,
	title: string,
	legend: Array<LegendEntry>,
	format: 'svg' | 'png',
	position: LegendPosition,
) {
	const result = await workbookChartImage(
		chart,
		title,
		legend,
		format,
		position,
	)
	const doc = chart.ownerDocument

	const url = URL.createObjectURL(result)
	const link = doc.createElement('a')
	link.href = url
	link.download =
		(Array.from(title, (character) =>
			character.charCodeAt(0) < 32 || /[<>:"/\\|?*]/.test(character)
				? '_'
				: character,
		)
			.join('')
			.trim() || 'Chart') +
		'.' +
		format
	link.click()
	globalThis.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
