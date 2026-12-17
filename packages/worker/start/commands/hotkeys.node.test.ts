import { findAppHotkeyConflicts } from '@tanstack/react-hotkeys'
import { expect, it } from 'vitest'
import { appHotkeys } from './hotkeys.ts'

it('declares no conflicting default shortcuts on Mac, Windows, or Linux', () => {
	expect(findAppHotkeyConflicts(appHotkeys)).toEqual([])
})
