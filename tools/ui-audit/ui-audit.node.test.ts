import { expect, test } from 'vitest'
import {
	buildBaseline,
	diffAgainstBaseline,
	findingFingerprint,
} from './baseline.ts'
import {
	boxesOverlap,
	boxesTouchVertically,
	expandToMinimum,
	isUndersizedTarget,
	overflowsBy,
} from './geometry.ts'

const box = (x: number, y: number, width: number, height: number) => ({
	x,
	y,
	width,
	height,
})

test('boxesOverlap ignores overlap within the tolerance', () => {
	expect(boxesOverlap(box(0, 0, 10, 10), box(5, 5, 10, 10), 1)).toBe(true)
	expect(boxesOverlap(box(0, 0, 10, 10), box(9.5, 0, 10, 10), 1)).toBe(false)
	expect(boxesOverlap(box(0, 0, 10, 10), box(20, 0, 10, 10), 1)).toBe(false)
})

test('boxesTouchVertically flags stacked boxes closer than the gap', () => {
	expect(boxesTouchVertically(box(0, 0, 10, 10), box(0, 10, 10, 10), 1)).toBe(
		true,
	)
	expect(boxesTouchVertically(box(0, 10, 10, 10), box(0, 0, 10, 10.4), 1)).toBe(
		true,
	)
	expect(boxesTouchVertically(box(0, 0, 10, 10), box(0, 12, 10, 10), 1)).toBe(
		false,
	)
	expect(boxesTouchVertically(box(0, 0, 10, 10), box(20, 10, 10, 10), 1)).toBe(
		false,
	)
	expect(boxesTouchVertically(box(0, 0, 10, 10), box(0, 5, 10, 10), 1)).toBe(
		false,
	)
})

test('overflowsBy, isUndersizedTarget, and expandToMinimum', () => {
	expect(overflowsBy(420, 390)).toBe(30)
	expect(overflowsBy(380, 390)).toBe(0)
	expect(isUndersizedTarget(box(0, 0, 100, 20), 24)).toBe(true)
	expect(isUndersizedTarget(box(0, 0, 24, 24), 24)).toBe(false)
	expect(expandToMinimum(box(10, 10, 16, 16), 24)).toEqual(box(6, 6, 24, 24))
})

test('baseline diff reports only new fingerprints on audited routes', () => {
	const finding = {
		route: 'owner /@{org}/-/jobs',
		variant: 'light-desktop',
		check: 'zero-gap',
		selector: 'section > div',
	}
	const baseline = buildBaseline([finding])
	expect(baseline).toEqual({
		'owner /@{org}/-/jobs': ['light-desktop zero-gap section > div'],
	})
	const current = buildBaseline([
		finding,
		{ ...finding, check: 'overlap', selector: 'a' },
	])
	const { added, fixed } = diffAgainstBaseline(current, baseline)
	expect(added).toEqual([
		{
			route: 'owner /@{org}/-/jobs',
			fingerprint: findingFingerprint({
				...finding,
				check: 'overlap',
				selector: 'a',
			}),
		},
	])
	expect(fixed).toEqual([])
	expect(
		diffAgainstBaseline({ 'owner /@{org}/-/jobs': [] }, baseline).fixed,
	).toHaveLength(1)
})
