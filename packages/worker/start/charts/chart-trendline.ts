import { linearRegressionRowsY } from '@tanstack/charts'
import type { WorkbookChart } from '#universal/workspace-workbook.ts'

type Observation = { x: number; y: number }

function polynomialTrendline(
	observations: Array<Observation>,
	degree: number,
	categorical: boolean,
): Array<Observation> {
	if (new Set(observations.map(({ x }) => x)).size <= degree) return []
	let min = Infinity
	let max = -Infinity
	let yScale = 0
	for (const { x, y } of observations) {
		min = Math.min(min, x)
		max = Math.max(max, x)
		yScale = Math.max(yScale, Math.abs(y))
	}
	const span = max - min
	if (!Number.isFinite(span)) return []
	const normalize = (x: number) => ((x - min) / span) * 2 - 1
	const inputs = observations.map(({ x }) => normalize(x))
	const targets = observations.map(({ y }) => y / (yScale || 1))
	const dot = (left: Array<number>, right: Array<number>) =>
		left.reduce((sum, value, index) => sum + value * right[index]!, 0)

	// Orthogonalize the scaled power basis to avoid squaring its condition number.
	const basis: Array<{ values: Array<number>; coefficients: Array<number> }> =
		[]
	const fitted = Array<number>(degree + 1).fill(0)
	for (let power = 0; power <= degree; power++) {
		const values = inputs.map((x) => x ** power)
		const coefficients = Array<number>(degree + 1).fill(0)
		coefficients[power] = 1
		for (const column of basis) {
			const projection = dot(values, column.values)
			for (const [i, value] of column.values.entries())
				values[i] = values[i]! - projection * value
			for (const [i, value] of column.coefficients.entries())
				coefficients[i] = coefficients[i]! - projection * value
		}
		const norm = Math.sqrt(dot(values, values))
		if (norm <= Number.EPSILON * inputs.length) return []
		const normalizedValues = values.map((value) => value / norm)
		const normalizedCoefficients = coefficients.map((value) => value / norm)
		basis.push({
			values: normalizedValues,
			coefficients: normalizedCoefficients,
		})
		const weight = dot(normalizedValues, targets)
		for (const [i, value] of normalizedCoefficients.entries())
			fitted[i] = fitted[i]! + weight * value
	}

	const positions = categorical
		? observations.map(({ x }) => x)
		: Array.from({ length: 65 }, (_, index) => min + span * (index / 64))
	return positions.flatMap((x) => {
		const t = normalize(x)
		const y =
			fitted.reduceRight((sum, coefficient) => sum * t + coefficient, 0) *
			yScale
		return Number.isFinite(y) ? [{ x, y }] : []
	})
}

export function chartTrendline(
	observations: Array<Observation>,
	movingAveragePeriod?: number,
	model?: WorkbookChart['trendlineModel'],
	categorical = false,
	polynomialDegree = 2,
): Array<Observation> {
	if (movingAveragePeriod !== undefined) {
		const points = observations.toSorted((a, b) => a.x - b.x)
		const fit: Array<Observation> = []
		let average = 0
		for (const [index, point] of points.entries()) {
			const previous = points[index - movingAveragePeriod]
			if (previous) average -= previous.y / movingAveragePeriod
			average += point.y / movingAveragePeriod
			if (index + 1 >= movingAveragePeriod && Number.isFinite(average))
				fit.push({ x: point.x, y: average })
		}
		return fit
	}
	if (model === 'polynomial')
		return polynomialTrendline(observations, polynomialDegree, categorical)
	if (model) {
		const logX = model === 'logarithmic' || model === 'power'
		const logY = model === 'exponential' || model === 'power'
		const valid = observations.filter(
			({ x, y }) => (!logX || x > 0) && (!logY || y > 0),
		)
		const fit = chartTrendline(
			valid.map(({ x, y }) => ({
				x: logX ? Math.log(x) : x,
				y: logY ? Math.log(y) : y,
			})),
		)
		const [start, end] = fit
		if (!start || !end || start.x === end.x) return []
		const first = logX ? Math.exp(start.x) : start.x
		const last = logX ? Math.exp(end.x) : end.x
		const slope = (end.y - start.y) / (end.x - start.x)
		const coords = categorical
			? valid.map(({ x }) => x)
			: Array.from(
					{ length: 65 },
					(_, index) => first + ((last - first) * index) / 64,
				)
		return coords.flatMap((x) => {
			const estimate = start.y + ((logX ? Math.log(x) : x) - start.x) * slope
			const y = logY ? Math.exp(estimate) : estimate
			return Number.isFinite(x) && Number.isFinite(y) ? [{ x, y }] : []
		})
	}
	return linearRegressionRowsY(observations, {
		x: 'x',
		y: 'y',
		ci: 0,
		samples: 2,
	}).filter(({ x, y }) => Number.isFinite(x) && Number.isFinite(y))
}

export function categoryTrendline(
	values: ReadonlyArray<number | undefined>,
	movingAveragePeriod?: number,
	model?: WorkbookChart['trendlineModel'],
	polynomialDegree?: number,
	categorical = true,
) {
	return chartTrendline(
		values.flatMap((value, index) =>
			value !== undefined && Number.isFinite(value)
				? [{ x: index + 1, y: value }]
				: [],
		),
		movingAveragePeriod,
		model,
		categorical,
		polynomialDegree,
	).map(({ x, y }) => ({ x: x - 1, y }))
}
