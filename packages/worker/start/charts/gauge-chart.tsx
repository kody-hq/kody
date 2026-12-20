import { css } from '@tokenami/css'
import { useMemo } from 'react'
import { defineChart, facetChart } from '@tanstack/charts'
import { polar, radialArc, radialText } from '@tanstack/charts/polar'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import {
	chartColor,
	chartEmptyFill,
	formatCompactNumber,
} from '#client/charts/chart-theme.ts'
import { colors } from '#universal/styles/tokens.ts'
import { Chart } from './chart.tsx'

/** One radial gauge per value. See Workbook charts in docs/contributing/ui-components.md. */
export function GaugeChart({
	values,
	range = [0, 100],
	thresholds,
	height,
	ariaLabel,
}: {
	values: Array<{ id: string; label: string; value: number; display: string }>
	range?: [number, number]
	thresholds?: [number, number]
	height: number
	ariaLabel: string
}) {
	const [min, max] = range
	const columns = Math.min(3, Math.max(1, values.length))
	const definition = useMemo(() => {
		const sweep = Math.PI * 0.75
		const angle = (value: number) =>
			-sweep +
			2 * sweep * ((Math.max(min, Math.min(max, value)) - min) / (max - min))
		const labels = new Map(values.map(({ id, label }) => [id, label]))
		return facetChart(values, {
			by: 'id',
			columns,
			gap: 12,
			axes: 'cell',
			label: (id) => labels.get(String(id)) ?? '',
			chart([point]) {
				const [lower, upper] = thresholds ?? []
				const bounded =
					lower !== undefined &&
					upper !== undefined &&
					min < lower &&
					max > upper
				const arcs = bounded
					? [
							{ start: -sweep, end: angle(lower), color: chartColor.rose },
							{
								start: angle(lower),
								end: angle(upper),
								color: chartColor.amber,
							},
							{ start: angle(upper), end: sweep, color: chartColor.emerald },
						]
					: [{ start: -sweep, end: sweep, color: chartEmptyFill }]
				const pointer = angle(point.value)
				return defineChart({
					marks: [
						polar({
							inset: 6,
							scales: {
								angle: { scale: scaleLinear().domain([0, 1]) },
								radius: { scale: scaleLinear().domain([0, 1]) },
							},
							marks: [
								radialArc(arcs, {
									startAngle: 'start',
									endAngle: 'end',
									fill: (arc) => arc.color,
									key: 'start',
									innerRadius: ({ radius }) => radius * 0.76,
								}),
								radialArc([{ start: pointer - 0.026, end: pointer + 0.026 }], {
									startAngle: 'start',
									endAngle: 'end',
									fill: colors.text,
									innerRadius: ({ radius }) => radius * 0.55,
								}),
								radialText([point], {
									angle: () => 0,
									radius: () => 0,
									text: (value) =>
										value.display || formatCompactNumber(value.value),
									fontSize: 17,
									fontWeight: 600,
									fill: colors.text,
								}),
							],
						}),
					],
					scales: { x: null, y: null },
					guides: false,
				})
			},
		})
	}, [values, min, max, thresholds, columns])
	return (
		<div {...css({ '--max-height': `${height}px`, '--overflow': 'auto' })}>
			<Chart
				definition={definition}
				ariaLabel={ariaLabel}
				height={Math.max(height, Math.ceil(values.length / columns) * 130)}
			/>
		</div>
	)
}
