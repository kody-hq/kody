/**
 * Pure box math for the UI audit. These functions also run inside the page
 * (their source is injected next to the page checks), so keep them free of
 * imports and closures.
 */
export type Box = { x: number; y: number; width: number; height: number }

export function boxesOverlap(a: Box, b: Box, tolerance: number) {
	const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
	const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
	return width > tolerance && height > tolerance
}

export function sharesColumn(a: Box, b: Box) {
	return Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 0
}

/** True when two stacked boxes in the same column have less than `maxGap` between them. */
export function boxesTouchVertically(a: Box, b: Box, maxGap: number) {
	if (!sharesColumn(a, b)) return false
	const [upper, lower] = a.y <= b.y ? [a, b] : [b, a]
	const gap = lower.y - (upper.y + upper.height)
	return gap > -0.5 && gap < maxGap
}

export function overflowsBy(scrollSize: number, clientSize: number) {
	return Math.max(0, scrollSize - clientSize)
}

export function isUndersizedTarget(box: Box, minSize: number) {
	return box.width < minSize || box.height < minSize
}

/** Grows a box around its center so each side is at least `minSize`. */
export function expandToMinimum(box: Box, minSize: number): Box {
	const width = Math.max(box.width, minSize)
	const height = Math.max(box.height, minSize)
	return {
		x: box.x + box.width / 2 - width / 2,
		y: box.y + box.height / 2 - height / 2,
		width,
		height,
	}
}
