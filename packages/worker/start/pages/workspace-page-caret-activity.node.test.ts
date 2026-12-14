import { expect, test } from 'vitest'
import {
	pageCaretLabelIdleMs,
	pageCaretLabelTiming,
} from './workspace-page-caret-activity.ts'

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
