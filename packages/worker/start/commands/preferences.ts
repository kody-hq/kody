import { useMemo, useSyncExternalStore } from 'react'
import { z } from 'zod'
import type { CommandHistory } from './model.ts'

export const historyLimit = 200
const schema = z.record(
	z.string(),
	z.object({
		count: z.number().finite().nonnegative(),
		lastUsed: z.number().finite().nonnegative(),
		pinned: z.boolean().optional(),
	}),
)
// Older Search tabs write whole snapshots. Import their history until the
// first edit, then keep those writers separate, even after a clear.
const historyPrefix = 'kody:commands:v2:'
export const historyKeyFor = (username: string | undefined) =>
	historyPrefix + (username ?? 'public')
const previousHistoryKey = (key: string) =>
	'kody:commands:v1:' + key.slice(historyPrefix.length)
const eventName = 'kody:commands:changed'

// When a browser denies writes, keep this tab usable until the saved value
// changes elsewhere or this tab can persist its next edit.
const localEdits = new Map<string, { base: string | null; value: string }>()

function subscribeCommandHistory(refresh: () => void) {
	function storageChanged(event: StorageEvent) {
		if (event.key === null) localEdits.clear()
		else if (localEdits.get(event.key)?.base !== event.newValue)
			localEdits.delete(event.key)
		refresh()
	}
	window.addEventListener(eventName, refresh)
	window.addEventListener('storage', storageChanged)
	return () => {
		window.removeEventListener(eventName, refresh)
		window.removeEventListener('storage', storageChanged)
	}
}

function storedHistory(key: string) {
	try {
		return (
			localStorage.getItem(key) ?? localStorage.getItem(previousHistoryKey(key))
		)
	} catch {
		return undefined
	}
}

function commandHistorySnapshot(key: string) {
	const stored = storedHistory(key)
	const local = localEdits.get(key)
	if (local) {
		if (stored === undefined || stored === local.base) return local.value
		localEdits.delete(key)
	}
	return stored ?? null
}

function parseCommandHistory(value: string | null): CommandHistory {
	try {
		return schema.parse(JSON.parse(value ?? '{}'))
	} catch {
		return {}
	}
}

export function readCommandHistory(key: string) {
	return parseCommandHistory(commandHistorySnapshot(key))
}

const serverSnapshot = () => null

export function useCommandHistory(key: string) {
	const raw = useSyncExternalStore(
		subscribeCommandHistory,
		() => commandHistorySnapshot(key),
		serverSnapshot,
	)
	return useMemo(() => parseCommandHistory(raw), [raw])
}

export function updateCommandHistory(
	key: string,
	id: string,
	action: 'togglePin' | 'visit',
) {
	return editCommandHistory(key, (current) => {
		const usage = current[id] ?? { count: 0, lastUsed: 0 }
		return {
			...current,
			[id]:
				action === 'togglePin'
					? { ...usage, pinned: !usage.pinned }
					: { ...usage, count: usage.count + 1, lastUsed: Date.now() },
		}
	})
}

export function clearCommandHistory(key: string) {
	return editCommandHistory(key, () => ({}))
}

// Search, Library, and visits in other tabs all update the same record.
async function editCommandHistory(
	key: string,
	edit: (current: CommandHistory) => CommandHistory,
) {
	const commit = () => saveCommandHistory(key, edit(readCommandHistory(key)))
	try {
		if (navigator.locks) {
			await navigator.locks.request(key, commit)
			return
		}
	} catch (error) {
		// Some browser policies deny Web Locks as well as storage.
		if (!(error instanceof DOMException && error.name === 'SecurityError'))
			throw error
	}
	commit()
}

function saveCommandHistory(key: string, history: CommandHistory) {
	// Only identifiers and usage counts are stored, never resource labels or content.
	const entries = Object.entries(history)
		.sort(
			(a, b) =>
				Number(Boolean(b[1].pinned)) - Number(Boolean(a[1].pinned)) ||
				b[1].lastUsed - a[1].lastUsed,
		)
		.slice(0, historyLimit)
	const value = JSON.stringify(Object.fromEntries(entries))
	try {
		localStorage.setItem(key, value)
		localEdits.delete(key)
		try {
			localStorage.removeItem(previousHistoryKey(key))
		} catch {
			// The new record already takes precedence.
		}
	} catch {
		localEdits.set(key, { base: storedHistory(key) ?? null, value })
	}
	window.dispatchEvent(new Event(eventName))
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
