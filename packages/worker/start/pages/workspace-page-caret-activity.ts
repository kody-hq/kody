export const pageCaretLabelIdleMs = 3_000
export const pageCaretLabelFadeMs = 180

export function pageCaretLabelTiming(
	lastActivity: number,
	now: number,
	interacting: boolean,
	fadeMs: number,
) {
	if (interacting) return { shown: true, fading: false }
	const idleAt = lastActivity + pageCaretLabelIdleMs
	if (now < idleAt) return { shown: true, fading: false, nextUpdate: idleAt }
	const fadedAt = idleAt + fadeMs
	if (now < fadedAt) return { shown: false, fading: true, nextUpdate: fadedAt }
	return { shown: false, fading: false }
}
