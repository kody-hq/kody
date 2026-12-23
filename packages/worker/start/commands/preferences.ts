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
		pinOrder: z.number().finite().optional(),
	}),
)
// Older Search tabs replace whole snapshots. Import once, then read only the
// current version so an older writer can't undo a pin or a clear.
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
		if (action === 'visit')
			return {
				...current,
				[id]: { ...usage, count: usage.count + 1, lastUsed: Date.now() },
			}
		const { pinOrder: _previous, ...rest } = usage
		// A new pin goes to the end of the list. Visits never move pins.
		const last = Math.max(
			-1,
			...Object.values(current).flatMap((other) =>
				other.pinned && other.pinOrder !== undefined ? [other.pinOrder] : [],
			),
		)
		return {
			...current,
			[id]: usage.pinned
				? { ...rest, pinned: false }
				: { ...rest, pinned: true, pinOrder: last + 1 },
		}
	})
}

/** Save the order the person chose for these pins: first id first. */
export function reorderPinnedCommands(key: string, ids: Array<string>) {
	return editCommandHistory(key, (current) => {
		const next = { ...current }
		// Keep the moved pins in the slots they already used, so pins from other
		// workspaces keep their places.
		const slots = ids
			.map((id) => current[id]?.pinOrder)
			.filter((order) => order !== undefined)
			.sort((a, b) => a - b)
		let fresh = Math.max(
			-1,
			...Object.values(current).flatMap((usage) =>
				usage.pinOrder === undefined ? [] : [usage.pinOrder],
			),
		)
		// Fresh slots are above every existing one, so these stay ascending.
		const orders = ids.map((_id, index) => slots[index] ?? ++fresh)
		ids.forEach((id, index) => {
			const usage = current[id]
			if (usage?.pinned) next[id] = { ...usage, pinOrder: orders[index] }
		})
		return next
	})
}

/** Pins in the order the person chose. Older pins without a place keep their id order. */
export function comparePins(
	[aId, a]: [string, CommandHistory[string]],
	[bId, b]: [string, CommandHistory[string]],
) {
	if (a.pinOrder !== b.pinOrder) {
		if (a.pinOrder === undefined) return 1
		if (b.pinOrder === undefined) return -1
		return a.pinOrder - b.pinOrder
	}
	return aId < bId ? -1 : aId > bId ? 1 : 0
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
	// IndexedDB also serializes overlapping read/write transactions across tabs.
	// Keep the snapshot in localStorage so Search can still read synchronously.
	let started = false
	try {
		await withHistoryTransaction(key, () => {
			started = true
			commit()
		})
	} catch (error) {
		if (started) throw error
		// Both coordination APIs can be blocked in restricted browsing contexts.
		commit()
	}
}

function withHistoryTransaction(key: string, commit: () => void) {
	return new Promise<void>((resolve, reject) => {
		const open = indexedDB.open('kody-command-edits', 1)
		open.onupgradeneeded = () => open.result.createObjectStore('history')
		open.onerror = () => reject(open.error)
		open.onsuccess = () => {
			const db = open.result
			try {
				const tx = db.transaction('history', 'readwrite')
				tx.onabort = () => reject(tx.error)
				// The request fires only once this transaction has exclusive access.
				tx.objectStore('history').getKey(key).onsuccess = () => {
					commit()
					resolve()
				}
			} catch (error) {
				reject(error)
			} finally {
				db.close()
			}
		}
	})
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
			// Remove when: all supported rollback versions of Search read v2.
			// Mirror writes and clears without letting v1 overwrite current edits.
			localStorage.setItem(previousHistoryKey(key), value)
		} catch {
			// The current record was saved successfully.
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
