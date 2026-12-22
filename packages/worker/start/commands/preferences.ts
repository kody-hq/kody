import { z } from 'zod'
import type { CommandHistory } from './model.ts'
const schema = z.record(
	z.string(),
	z.object({
		count: z.number().finite().nonnegative(),
		lastUsed: z.number().finite().nonnegative(),
		pinned: z.boolean().optional(),
	}),
)
export const historyKeyFor = (username: string | undefined) =>
	'kody:commands:v1:' + (username ?? 'public')
const eventName = 'kody:commands:changed'
export function subscribeCommandHistory(refresh: () => void) {
	window.addEventListener(eventName, refresh)
	window.addEventListener('storage', refresh)
	return () => {
		window.removeEventListener(eventName, refresh)
		window.removeEventListener('storage', refresh)
	}
}

export function commandHistorySnapshot(key: string) {
	try {
		return localStorage.getItem(key)
	} catch {
		return null
	}
}

export function parseCommandHistory(value: string | null): CommandHistory {
	try {
		return schema.parse(JSON.parse(value ?? '{}'))
	} catch {
		return {}
	}
}
export function readCommandHistory(key: string) {
	return parseCommandHistory(commandHistorySnapshot(key))
}

export function saveCommandHistory(key: string, history: CommandHistory) {
	// Only identifiers and usage counts are stored, never resource labels or content.
	const entries = Object.entries(history)
		.sort(
			(a, b) =>
				Number(Boolean(b[1].pinned)) - Number(Boolean(a[1].pinned)) ||
				b[1].lastUsed - a[1].lastUsed,
		)
		.slice(0, 200)
	try {
		localStorage.setItem(key, JSON.stringify(Object.fromEntries(entries)))
		window.dispatchEvent(new Event(eventName))
	} catch {
		/* The menu still works when browser storage is unavailable. */
	}
}

export function readIncludeCommunityPackages(username: string) {
	try {
		return (
			localStorage.getItem(`kody:commands:community:v1:${username}`) !== 'off'
		)
	} catch {
		return true
	}
}

export function saveIncludeCommunityPackages(
	username: string,
	enabled: boolean,
) {
	try {
		localStorage.setItem(
			`kody:commands:community:v1:${username}`,
			enabled ? 'on' : 'off',
		)
	} catch {
		/* The menu still works when browser storage is unavailable. */
	}
}
