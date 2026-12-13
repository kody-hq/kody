import { expect, test } from 'vitest'
import {
	pageCaretLabelFadeMs,
	pageCaretLabelIdleMs,
	pageCaretLabelTiming,
} from './workspace-page-caret-activity.ts'

test('a remote name fades only after the latest activity becomes idle', () => {
	const idleAt = 100 + pageCaretLabelIdleMs
	const fadedAt = idleAt + pageCaretLabelFadeMs
	expect(
		pageCaretLabelTiming(100, idleAt - 1, false, pageCaretLabelFadeMs),
	).toEqual({ shown: true, fading: false, nextUpdate: idleAt })
	expect(
		pageCaretLabelTiming(100, idleAt, false, pageCaretLabelFadeMs),
	).toEqual({ shown: false, fading: true, nextUpdate: fadedAt })
	expect(
		pageCaretLabelTiming(100, fadedAt, false, pageCaretLabelFadeMs),
	).toEqual({ shown: false, fading: false })
	expect(
		pageCaretLabelTiming(idleAt, fadedAt, false, pageCaretLabelFadeMs),
	).toEqual({
		shown: true,
		fading: false,
		nextUpdate: idleAt + pageCaretLabelIdleMs,
	})
})

test('hover or focus reveals an idle name and reduced motion skips the fade', () => {
	expect(pageCaretLabelTiming(0, pageCaretLabelIdleMs, true, 0)).toEqual({
		shown: true,
		fading: false,
	})
	expect(pageCaretLabelTiming(0, pageCaretLabelIdleMs, false, 0)).toEqual({
		shown: false,
		fading: false,
	})
})
