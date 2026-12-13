import { createElement, type ComponentProps, type ComponentType } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { categoryTrendline, chartTrendline } from './chart-trendline.ts'
import { AreaChart } from './area-chart.tsx'
import { StackedBarChart } from './stacked-bar-chart.tsx'
import { DonutChart } from './donut-chart.tsx'
import { HeatmapChart } from './heatmap-chart.tsx'
import { FunnelChart } from './funnel-chart.tsx'
import { StatCard } from './stat-card.tsx'
import { waterfallIntervals } from './waterfall-chart.tsx'
import { workbookTreemapHierarchy } from './treemap-chart.tsx'
import { workbookOrgLayout } from './org-chart.tsx'

test('organization charts add missing managers, preserve independent roots, and reject cycles', () => {
	const layout = workbookOrgLayout([
		{ id: 'Alice', parentId: 'Carter', note: 'Engineering' },
		{ id: 'Bert', parentId: 'Alice', note: '' },
		{ id: 'Dana', parentId: null, note: '' },
	])
	expect(layout.nodes.map(({ id }) => id).sort()).toEqual([
		'Alice',
		'Bert',
		'Carter',
		'Dana',
	])
	expect(layout.links.map(({ source, target }) => [source, target])).toEqual([
		['Carter', 'Alice'],
		['Alice', 'Bert'],
	])
	expect(() =>
		workbookOrgLayout([{ id: 'Alice', parentId: 'Alice', note: '' }]),
	).toThrow('circular')
})

test('treemaps count leaf sizes once and reject cycles and missing parents', () => {
	const root = { id: 'Total', parentId: null, size: 100 }
	const leaf = { id: 'Leaf', parentId: 'Total', size: 50 }
	expect(
		workbookTreemapHierarchy([root, leaf]).map(({ branch, value }) => [
			branch,
			value,
		]),
	).toEqual([
		['Total', 0],
		['Leaf', 50],
	])
	expect(() =>
		workbookTreemapHierarchy([root, { ...leaf, parentId: 'Absent' }]),
	).toThrow('Every parent')
	expect(() =>
		workbookTreemapHierarchy([
			root,
			leaf,
			{ id: 'Cycle', parentId: 'Cycle', size: 1 },
		]),
	).toThrow('descendant')
})

test('waterfall calculated subtotals preserve the balance and explicit subtotals reset it', () => {
	const rows = waterfallIntervals([
		{ label: 'Opening', value: 100 },
		{ label: 'Expense', value: -30, subtotal: { label: 'After expenses' } },
		{ label: 'Reported balance', value: 90, subtotal: { useCellValue: true } },
		{ label: 'Adjustment', value: 10 },
	])
	expect(rows?.map(({ label, start, end }) => [label, start, end])).toEqual([
		['Opening', 0, 100],
		['Expense', 100, 70],
		['After expenses', 0, 70],
		['Reported balance', 0, 90],
		['Adjustment', 90, 100],
		['Total', 0, 100],
	])
})

const usageCharts: Array<
	ComponentType<ComponentProps<typeof StackedBarChart>>
> = [AreaChart, StackedBarChart]
for (const Component of usageCharts) {
	test(`${Component.name} renders empty, single, and multiple values without invalid geometry`, () => {
		for (const values of [[], [0], [4], [0, 4, 2]]) {
			const html = renderToStaticMarkup(
				createElement(Component, {
					id: 'test',
					ariaLabel: 'Usage history',
					xLabels: values.map((_, i) => `Day ${i}`),
					series: [
						{ label: 'Compute', color: '#123456', values },
						{ label: 'Storage', color: '#654321', values },
					],
				}),
			)
			expect(html).toContain('Usage history')
			expect(html).not.toMatch(/NaN|Infinity/)
			if (values.some(Boolean)) expect(html).toContain('#123456')
		}
	})
}

test('donuts retain totals, shares, and empty states', () => {
	for (const values of [[], [0], [4], [3, 1]]) {
		const html = renderToStaticMarkup(
			createElement(DonutChart, {
				slices: values.map((value, i) => ({
					label: `Slice ${i}`,
					value,
					color: '#123456',
				})),
				centerLabel: 'Runs',
				ariaLabel: 'Run outcomes',
			}),
		)
		expect(html).not.toMatch(/NaN|Infinity/)
		expect(html).toContain('Run outcomes')
		if (values.some(Boolean)) {
			expect(html).toContain('#123456')
			expect(html).toContain(values.length === 1 ? '100%' : '75%')
		} else expect(html).toContain('No data yet.')
	}
})

test('heatmap includes every UTC hour and weekday even with sparse data', () => {
	const html = renderToStaticMarkup(
		createElement(HeatmapChart, {
			cells: [{ weekday: 1, hour: 0, count: 4 }],
			color: '#123456',
			ariaLabel: 'Activity',
			unitLabel: 'events',
		}),
	)
	expect(html).not.toMatch(/NaN|Infinity/)
	expect(html).toContain('Mon')
	expect(html).toContain('Sun')
	expect(html).toContain('18:00')
	expect(html).toContain('#123456')
})

test('sparklines handle a flat zero series', () => {
	const html = renderToStaticMarkup(
		createElement(StatCard, {
			id: 'runs',
			label: 'Runs',
			value: '0',
			color: '#123456',
			sparkValues: [0, 0],
		}),
	)
	expect(html).not.toMatch(/NaN|Infinity/)
	expect(html).toContain('#123456')
})

test('activation funnels retain counts and signup shares', () => {
	const html = renderToStaticMarkup(
		createElement(FunnelChart, {
			ariaLabel: 'Activation',
			steps: [
				{ key: 'signup', label: 'Signed up', users: 4000, color: '#123456' },
				{ key: 'active', label: 'Activated', users: 1000, color: '#654321' },
			],
		}),
	)
	expect(html).toContain('25% of signups')
	expect(html).toContain('Activated: 1,000 users')
	expect(html).not.toMatch(/NaN|Infinity/)
})

test('area charts and card sparklines keep smooth curves and fading fills', () => {
	const values = [1, 4, 2, 8, 3, 5, 6]
	for (const chart of [
		createElement(AreaChart, {
			id: 'area-parity',
			ariaLabel: 'Usage',
			xLabels: values.map(String),
			series: [{ label: 'Compute', color: '#123456', values }],
		}),
		createElement(StatCard, {
			id: 'spark-parity',
			label: 'Runs',
			value: '29',
			color: '#123456',
			sparkValues: values,
		}),
	]) {
		const html = renderToStaticMarkup(chart)
		expect(html).toContain('<linearGradient')
		expect(html).toMatch(/<stop[^>]*offset="100%"[^>]*stop-opacity="0"/)
		expect(html).toMatch(/<path[^>]*d="[^"]*C/)
		expect(html).toMatch(/fill="url\(#[^)]+\)"[^>]*fill-opacity="1"/)
		expect(html).toContain('<circle')
	}
})

test('workbook line and area charts can connect across missing values', () => {
	for (const variant of ['line', 'area', 'combo'] as const) {
		const paths = (connectMissingValues: boolean) =>
			renderToStaticMarkup(
				createElement(AreaChart, {
					id: 'missing-values',
					ariaLabel: 'Missing values',
					variant,
					connectMissingValues,
					xLabels: ['A', 'B', 'C', 'D', 'E'],
					series: [
						{
							label: 'Sales',
							color: '#123456',
							mark: 'line',
							values: [1, 2, undefined, 4, 5],
						},
					],
				}),
			).match(/<path[^>]*stroke="#123456"/g)
		expect(paths(false)).toHaveLength(2)
		expect(paths(true)).toHaveLength(1)
	}
})

test('draws a trendline through real observations on line, bar, and column charts', () => {
	const props = {
		id: 'category-trendline',
		ariaLabel: 'Category trend',
		xLabels: ['January', 'February', 'March', 'April'],
		series: [
			{ label: 'Sales', color: '#123456', values: [1, undefined, 4, 8] },
		],
		showTrendline: true,
	}
	for (const chart of [
		createElement(AreaChart, { ...props, variant: 'line' }),
		createElement(StackedBarChart, { ...props, orientation: 'horizontal' }),
		createElement(StackedBarChart, { ...props, orientation: 'vertical' }),
	]) {
		const html = renderToStaticMarkup(chart)
		expect(html).toMatch(
			/<path[^>]*stroke-dasharray="5 4"[^>]*d="M[^"]+L[^"]+"/,
		)
		expect(html).not.toMatch(/NaN|Infinity/)
	}
})

test('moving averages keep the category position and skip blank observations', () => {
	expect(categoryTrendline([1, undefined, 4, 8], 2)).toEqual([
		{ x: 2, y: 2.5 },
		{ x: 3, y: 6 },
	])
})

test('fits exponential, logarithmic, and power trendlines using valid observations', () => {
	for (const [model, value] of [
		['exponential', (x: number) => 2 ** x],
		['logarithmic', (x: number) => 1 + 3 * Math.log(x)],
		['power', (x: number) => 4 * x ** 2],
	] as const) {
		const fit = categoryTrendline(
			[value(1), value(2), value(3)],
			undefined,
			model,
		)
		expect(fit.map(({ x }) => x)).toEqual([0, 1, 2])
		for (const { x, y } of fit) expect(y).toBeCloseTo(value(x + 1))
	}
	expect(categoryTrendline([0, 4], undefined, 'exponential')).toEqual([])
})

test('fits a quadratic at large X coordinates and rejects insufficient distinct coordinates', () => {
	const base = 1_000_000_000
	const observations = [0, 1, 2, 3].map((x) => ({
		x: base + x,
		y: (x - 1) ** 2,
	}))
	const fit = chartTrendline(observations, undefined, 'polynomial', false, 2)
	expect(fit).toHaveLength(65)
	for (const { x, y } of fit) expect(y).toBeCloseTo((x - base - 1) ** 2, 6)
	expect(
		chartTrendline(observations, undefined, 'polynomial', false, 4),
	).toEqual([])
})
