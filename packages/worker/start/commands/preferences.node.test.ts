import { afterEach, expect, test, vi } from 'vitest'
import {
	clearCommandHistory,
	comparePins,
	historyKeyFor,
	readCommandHistory,
	reorderPinnedCommands,
	updateCommandHistory,
} from './preferences.ts'

afterEach(() => {
	vi.unstubAllGlobals()
})

function browser() {
	const saved = new Map<string, string>()
	vi.stubGlobal('window', new EventTarget())
	vi.stubGlobal('localStorage', {
		getItem: (key: string) => saved.get(key) ?? null,
		setItem: vi.fn((key: string, value: string) => saved.set(key, value)),
	})
	return saved
}

test('a rolled-back Search can read favorites and clears without overwriting the current version', async () => {
	const saved = browser()
	vi.stubGlobal('navigator', {})
	const previousKey = 'kody:commands:v1:migration'
	const key = historyKeyFor('migration')
	const previous = JSON.stringify({
		old: { pinned: true, count: 1, lastUsed: 2 },
	})
	saved.set(previousKey, previous)
	expect(readCommandHistory(key).old?.pinned).toBe(true)
	await updateCommandHistory(key, 'new', 'togglePin')
	expect(JSON.parse(saved.get(previousKey)!)).toMatchObject({
		old: { pinned: true },
		new: { pinned: true },
	})
	saved.set(previousKey, previous)
	expect(readCommandHistory(key)).toMatchObject({
		old: { pinned: true },
		new: { pinned: true },
	})
	await clearCommandHistory(key)
	expect(JSON.parse(saved.get(previousKey)!)).toEqual({})
	saved.set(previousKey, previous)
	expect(readCommandHistory(key)).toEqual({})
})

test('when writes fail, edits belong to one actor and persist with the next successful write', async () => {
	const saved = browser()
	const key = historyKeyFor('one')
	vi.stubGlobal('navigator', {})
	vi.mocked(localStorage.setItem).mockImplementationOnce(() => {
		throw new DOMException('full', 'QuotaExceededError')
	})
	await updateCommandHistory(key, 'work', 'togglePin')
	expect(saved.has(key)).toBe(false)
	expect(readCommandHistory(key).work?.pinned).toBe(true)
	expect(readCommandHistory(historyKeyFor('two'))).toEqual({})
	await updateCommandHistory(key, 'work', 'visit')
	expect(JSON.parse(saved.get(key)!).work).toMatchObject({
		pinned: true,
		count: 1,
	})
	saved.clear()
	expect(readCommandHistory(key)).toEqual({})
})

test('a replaced local edit stays discarded when storage returns to its earlier value', async () => {
	const saved = browser()
	vi.stubGlobal('navigator', {})
	const key = historyKeyFor('replaced')
	vi.mocked(localStorage.setItem).mockImplementationOnce(() => {
		throw new DOMException('full', 'QuotaExceededError')
	})
	await updateCommandHistory(key, 'work', 'togglePin')
	expect(readCommandHistory(key).work?.pinned).toBe(true)
	saved.set(key, '{}')
	expect(readCommandHistory(key)).toEqual({})
	saved.delete(key)
	expect(readCommandHistory(key)).toEqual({})
})

test('a browser that blocks storage and locks can pin, visit and clear in memory', async () => {
	browser()
	const key = historyKeyFor('restricted')
	const deny = () => {
		throw new DOMException('blocked', 'SecurityError')
	}
	vi.stubGlobal('navigator', { locks: { request: deny } })
	vi.stubGlobal('localStorage', { getItem: deny, setItem: deny })
	await updateCommandHistory(key, 'work', 'togglePin')
	await updateCommandHistory(key, 'work', 'visit')
	expect(readCommandHistory(key).work).toMatchObject({ pinned: true, count: 1 })
	await clearCommandHistory(key)
	expect(readCommandHistory(key)).toEqual({})
})

test('a queued visit reads after the other tab writes and a clear uses the same lock', async () => {
	const saved = browser()
	const key = historyKeyFor('other')
	const request = vi.fn(async (_name: string, write: () => void) => {
		await Promise.resolve()
		write()
	})
	vi.stubGlobal('navigator', { locks: { request } })
	const pending = updateCommandHistory(key, 'visited', 'visit')
	saved.set(
		key,
		JSON.stringify({ pin: { pinned: true, count: 0, lastUsed: 0 } }),
	)
	await pending
	expect(readCommandHistory(key)).toMatchObject({
		pin: { pinned: true },
		visited: { count: 1 },
	})
	await clearCommandHistory(key)
	expect(request.mock.calls.map(([name]) => name)).toEqual([key, key])
	expect(readCommandHistory(key)).toEqual({})
})

test('pins keep the order the person chose when items are visited', async () => {
	browser()
	vi.stubGlobal('navigator', {})
	const key = historyKeyFor('order')
	const pinnedOrder = () =>
		Object.entries(readCommandHistory(key))
			.filter(([, usage]) => usage.pinned)
			.sort(comparePins)
			.map(([id]) => id)
	for (const id of ['a', 'b', 'c'])
		await updateCommandHistory(key, id, 'togglePin')
	expect(pinnedOrder()).toEqual(['a', 'b', 'c'])
	await updateCommandHistory(key, 'c', 'visit')
	await updateCommandHistory(key, 'a', 'visit')
	expect(pinnedOrder()).toEqual(['a', 'b', 'c'])
	await reorderPinnedCommands(key, ['c', 'a', 'b'])
	expect(pinnedOrder()).toEqual(['c', 'a', 'b'])
	// Unpinning and pinning again puts the item at the end.
	await updateCommandHistory(key, 'c', 'togglePin')
	await updateCommandHistory(key, 'c', 'togglePin')
	expect(pinnedOrder()).toEqual(['a', 'b', 'c'])
})

test('older pins without a place sort after placed ones, by id', async () => {
	const saved = browser()
	vi.stubGlobal('navigator', {})
	const key = historyKeyFor('legacy')
	saved.set(
		key,
		JSON.stringify({
			z: { pinned: true, count: 1, lastUsed: 9 },
			y: { pinned: true, count: 1, lastUsed: 1 },
		}),
	)
	await updateCommandHistory(key, 'new', 'togglePin')
	const order = () =>
		Object.entries(readCommandHistory(key))
			.filter(([, usage]) => usage.pinned)
			.sort(comparePins)
			.map(([id]) => id)
	expect(order()).toEqual(['new', 'y', 'z'])
	await reorderPinnedCommands(key, ['z', 'new', 'y'])
	expect(order()).toEqual(['z', 'new', 'y'])
})
