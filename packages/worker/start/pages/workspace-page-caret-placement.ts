type Size = { width: number; height: number }
type LabelRect = Size & { left: number; top: number }

const gap = 2

export function placePageCaretLabel(
	caret: { left: number; top: number; bottom: number },
	label: Size,
	viewport: Size,
	placed: ReadonlyArray<LabelRect>,
): LabelRect {
	const { width, height } = label
	const left = Math.max(0, Math.min(caret.left - gap, viewport.width - width))
	const above = caret.top - height
	const below = caret.bottom
	const maxTop = Math.max(0, viewport.height - height)
	const nearby = placed.filter(
		(rect) =>
			left < rect.left + rect.width + gap && left + width + gap > rect.left,
	)
	const candidates = [
		above,
		below,
		...nearby.flatMap((rect) => [
			rect.top - height - gap,
			rect.top + rect.height + gap,
		]),
	]
	const distance = (top: number) => Math.max(above - top, top - below)
	const top = candidates
		.sort((a, b) => distance(a) - distance(b))
		.find(
			(top) =>
				top >= 0 &&
				top <= maxTop &&
				(top <= above || top >= below) &&
				nearby.every(
					(rect) =>
						top + height + gap <= rect.top ||
						top >= rect.top + rect.height + gap,
				),
		)
	return {
		left,
		top: top ?? Math.max(0, Math.min(above >= 0 ? above : below, maxTop)),
		width,
		height,
	}
}
