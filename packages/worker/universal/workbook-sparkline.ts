export type WorkbookSparkline = {
	kind: 'line' | 'bar' | 'column' | 'winloss'
	values: Array<number | null>
	options: Record<string, string | number | boolean>
}

export function workbookSparklineLabel(kind: WorkbookSparkline['kind']) {
	return kind === 'winloss' ? 'Win/loss sparkline' : kind + ' sparkline'
}

type SparklineMark = {
	tag: 'circle' | 'line' | 'polyline' | 'rect'
	attributes: Record<string, string | number>
}

export function workbookSparklineMarks(
	chart: WorkbookSparkline,
	secondBarColor: string,
): Array<SparklineMark> {
	const { values, options, kind } = chart
	const color = (key: string, fallback = 'currentColor') => {
		const value = options[key]
		return typeof value === 'string' &&
			/^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|[a-z]+)$/i.test(value)
			? value
			: fallback
	}
	const numeric = (key: string, fallback: number) => {
		const value = Number(options[key] ?? fallback)
		return Number.isFinite(value) ? value : fallback
	}
	const enabled = (key: string) =>
		options[key] === true || String(options[key]).toLowerCase() === 'true'
	const rtl = enabled('rtl')
	const points = values.flatMap((value, index) =>
		value === null ? [] : [{ value, index }],
	)
	if (!points.length) return []
	const numbers = points.map(({ value }) => value)
	const minimum = Math.min(...numbers)
	const maximum = Math.max(...numbers)
	const yMin =
		kind === 'winloss'
			? -1
			: numeric('ymin', kind === 'line' ? minimum : Math.min(0, minimum))
	const yMax =
		kind === 'winloss'
			? 1
			: numeric('ymax', kind === 'line' ? maximum : Math.max(0, maximum))
	const scale = Math.max(Math.abs(yMin), Math.abs(yMax), 1)
	const spread = yMax / scale - yMin / scale
	const y = (n: number) =>
		spread > 0
			? 22 - 20 * Math.max(0, Math.min(1, (n / scale - yMin / scale) / spread))
			: 12
	const zero = y(0)
	const xMin = numeric('xmin', 0)
	const xMax = numeric('xmax', values.length - 1)
	const x = (index: number) => {
		const position =
			xMax > xMin ? 2 + (96 * (index - xMin)) / (xMax - xMin) : 50
		return rtl ? 100 - position : position
	}
	const barScale = Math.max(...numbers.map(Math.abs), 1)
	const barTotal = numbers.reduce(
		(sum, value) => sum + Math.abs(value) / barScale,
		0,
	)
	const barMaximum = numeric('max', barTotal * barScale) / barScale
	const barWidth =
		barMaximum > 0 && Number.isFinite(barMaximum) ? barMaximum : barTotal
	const specialColor = (value: number, index: number) =>
		index === points[0]?.index && options.firstcolor
			? 'firstcolor'
			: index === points.at(-1)?.index && options.lastcolor
				? 'lastcolor'
				: value === minimum && options.lowcolor
					? 'lowcolor'
					: value === maximum && options.highcolor
						? 'highcolor'
						: value < 0 && options.negcolor
							? 'negcolor'
							: undefined
	const marks: Array<SparklineMark> = enabled('axis')
		? [
				{
					tag: 'line',
					attributes: {
						x1: 0,
						x2: 100,
						y1: zero,
						y2: zero,
						stroke: color('axiscolor'),
						strokeWidth: 0.6,
					},
				},
			]
		: []
	if (kind === 'line') {
		const runs: Array<typeof points> = []
		for (const point of points) {
			const run = runs.at(-1)
			if (
				run &&
				(options.empty !== 'gap' || run.at(-1)!.index + 1 === point.index)
			)
				run.push(point)
			else runs.push([point])
		}
		for (const run of runs) {
			if (run.length > 1)
				marks.push({
					tag: 'polyline',
					attributes: {
						points: run
							.map(({ index, value }) => x(index) + ',' + y(value))
							.join(' '),
						fill: 'none',
						stroke: color('color'),
						strokeWidth: Math.max(0.5, Math.min(6, numeric('linewidth', 1.5))),
						strokeLinejoin: 'round',
						strokeLinecap: 'round',
						vectorEffect: 'non-scaling-stroke',
					},
				})
			for (const { index, value } of run) {
				const highlight = specialColor(value, index)
				if (run.length > 1 && !highlight && !options.markercolor) continue
				marks.push({
					tag: 'circle',
					attributes: {
						cx: x(index),
						cy: y(value),
						r: 1.5,
						fill: color(
							highlight ?? 'markercolor',
							color('markercolor', color('color')),
						),
					},
				})
			}
		}
		return marks
	}
	if (kind === 'bar') {
		let offset = 0
		return numbers.map((value, index) => {
			const width = barWidth
				? (100 * (Math.abs(value) / barScale)) / barWidth
				: 0
			const start = offset
			offset += width
			return {
				tag: 'rect',
				attributes: {
					x: rtl ? 100 - start - width : start,
					y: 4,
					width,
					height: 16,
					fill:
						index % 2 === 0 ? color('color1') : color('color2', secondBarColor),
				},
			}
		})
	}
	const slot = 100 / values.length
	for (const { index, value } of points) {
		const target = y(kind === 'winloss' ? Math.sign(value) : value)
		const special = specialColor(value, index) ?? 'color'
		marks.push({
			tag: 'rect',
			attributes: {
				x: (rtl ? values.length - index - 1 : index) * slot + slot * 0.12,
				y: Math.min(target, zero),
				width: slot * 0.76,
				height: Math.abs(zero - target),
				fill: color(special, color('color')),
			},
		})
	}
	return marks
}
