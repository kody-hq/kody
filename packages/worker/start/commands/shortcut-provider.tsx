import { useState, type ReactNode } from 'react'
import {
	HotkeysProvider,
	validateHotkey,
	type CustomHotkeys,
	type Hotkey,
} from '@tanstack/react-hotkeys'
import { appHotkeys } from './hotkeys.ts'

/** One bad entry discards the saved set, as this device may be out of date. */
function parseSavedShortcuts(saved: unknown): CustomHotkeys {
	if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {}
	const entries = Object.entries(saved)
	return entries.every(([, value]) => value === null || isHotkey(value))
		? Object.fromEntries(entries.filter(([id]) => id in appHotkeys))
		: {}
}

function isHotkey(value: unknown): value is Hotkey {
	return (
		(typeof value === 'string' ||
			(Array.isArray(value) &&
				value.every((item) => typeof item === 'string'))) &&
		validateHotkey(value as Hotkey).valid
	)
}

export function ShortcutProvider({
	actor,
	children,
}: {
	actor: string
	children: ReactNode
}) {
	const key = `kody:shortcuts:v1:${actor}`
	const [custom, setCustom] = useState<CustomHotkeys>(() => {
		try {
			return parseSavedShortcuts(JSON.parse(localStorage.getItem(key) ?? '{}'))
		} catch {
			return {}
		}
	})
	return (
		<HotkeysProvider
			appHotkeys={appHotkeys}
			customHotkeys={custom}
			onCustomHotkeysChange={(next) => {
				setCustom(next)
				try {
					localStorage.setItem(key, JSON.stringify(next))
				} catch {
					/* Shortcuts still work for this session. */
				}
			}}
		>
			{children}
		</HotkeysProvider>
	)
}
