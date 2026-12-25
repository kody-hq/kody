import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const script = readFileSync(
	new URL('./boot-asset-recovery.js', import.meta.url),
	'utf8',
)
const origin = 'https://kody.test'
const entry = { tagName: 'SCRIPT', src: '/assets/index-DIMJfQbS.js' }
const preload = {
	tagName: 'LINK',
	rel: 'modulepreload',
	href: '/assets/connect-oauth-BCaJSw6z.js',
}
const flag = 'kody:boot-asset-reload'

type Resource = { tagName: string; src?: string; rel?: string; href?: string }

function openDocument(store = new Map<string, string>(), blocked = false) {
	const handlers = new Map<string, (event: { target: Resource }) => void>()
	const addEventListener = vi.fn(handlers.set.bind(handlers))
	const reload = vi.fn()
	runInNewContext(script, {
		URL,
		location: { href: origin + '/connect/oauth?code=example', origin, reload },
		get sessionStorage() {
			if (blocked) throw new Error('Storage unavailable')
			return {
				getItem: (key: string) => store.get(key) ?? null,
				setItem: (key: string, value: string) => store.set(key, value),
				removeItem: (key: string) => store.delete(key),
			}
		},
		setTimeout,
		clearTimeout,
		addEventListener,
		removeEventListener: handlers.delete.bind(handlers),
	})
	expect(addEventListener).toHaveBeenCalledWith(
		'error',
		expect.any(Function),
		true,
	)
	return {
		reload,
		fail: (target: Resource) => handlers.get('error')?.({ target }),
		boot: () =>
			handlers.get('kody:client-booted')?.({ target: { tagName: '' } }),
	}
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

test('failed entry and multiple simultaneous asset errors trigger one delayed reload', () => {
	const store = new Map<string, string>()
	const page = openDocument(store)
	page.fail(entry)
	page.fail(preload)
	expect(store.get(flag)).toBe('1')
	vi.advanceTimersByTime(1999)
	expect(page.reload).not.toHaveBeenCalled()
	vi.advanceTimersByTime(1)
	expect(page.reload).toHaveBeenCalledOnce()
})

test('failed documents retry with backoff spanning 32 seconds and then stop', () => {
	const store = new Map<string, string>()
	for (const [attempt, delay] of [2000, 4000, 8000, 8000, 10000].entries()) {
		const page = openDocument(store)
		page.fail(attempt === 0 ? preload : entry)
		expect(store.get(flag)).toBe(String(attempt + 1))
		vi.advanceTimersByTime(delay - 1)
		expect(page.reload).not.toHaveBeenCalled()
		vi.advanceTimersByTime(1)
		expect(page.reload).toHaveBeenCalledOnce()
	}

	const exhausted = openDocument(store)
	exhausted.fail(entry)
	vi.runAllTimers()
	expect(exhausted.reload).not.toHaveBeenCalled()
	expect(store.get(flag)).toBe('5')
})

test('unrelated resource failures do not trigger recovery', () => {
	const store = new Map<string, string>()
	const page = openDocument(store)
	page.fail({ tagName: 'IMG', src: entry.src })
	page.fail({ tagName: 'LINK', rel: 'preload', href: entry.src })
	page.fail({ ...preload, href: '/fonts/font.woff2' })
	page.fail({ ...entry, src: 'https://analytics.test' + entry.src })
	page.fail({ ...entry, src: '/analytics-aB123456.js' })
	page.fail({ ...entry, src: '/assets/unhashed.js' })
	page.fail({ ...entry, src: entry.src + '.map' })
	vi.runAllTimers()
	expect(store.has(flag)).toBe(false)
	expect(page.reload).not.toHaveBeenCalled()
})

test('successful boot clears the flag and hands off subsequent failures to the client', () => {
	const store = new Map([[flag, '5']])
	const page = openDocument(store)
	page.boot()
	expect(store.has(flag)).toBe(false)
	page.fail(preload)
	vi.runAllTimers()
	expect(page.reload).not.toHaveBeenCalled()

	const later = openDocument(store)
	later.fail(entry)
	vi.advanceTimersByTime(2000)
	expect(later.reload).toHaveBeenCalledOnce()
})

test('a successful boot cancels recovery scheduled by a failed preload', () => {
	const store = new Map<string, string>()
	const page = openDocument(store)
	page.fail(preload)
	page.boot()
	vi.runAllTimers()
	expect(page.reload).not.toHaveBeenCalled()
	expect(store.has(flag)).toBe(false)
})

test('blocked storage makes recovery a no-op', () => {
	const page = openDocument(new Map(), true)
	page.fail(entry)
	page.boot()
	vi.runAllTimers()
	expect(page.reload).not.toHaveBeenCalled()
})
