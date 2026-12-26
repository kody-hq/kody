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
	const handlers = new Map<
		string,
		{ listener: (event: { target: Resource }) => void; capture: boolean }
	>()
	const addEventListener = vi.fn(
		(
			type: string,
			listener: (event: { target: Resource }) => void,
			options?: boolean | { capture?: boolean },
		) => {
			const capture =
				typeof options === 'boolean' ? options : Boolean(options?.capture)
			handlers.set(type, { listener, capture })
		},
	)
	const removeEventListener = vi.fn(
		(
			type: string,
			listener: (event: { target: Resource }) => void,
			options?: boolean | { capture?: boolean },
		) => {
			const capture =
				typeof options === 'boolean' ? options : Boolean(options?.capture)
			const current = handlers.get(type)
			if (current?.listener === listener && current.capture === capture) {
				handlers.delete(type)
			}
		},
	)
	const reload = vi.fn()
	const initialUrl = new URL(origin + '/connect/oauth?code=example')
	const location = {
		href: initialUrl.href,
		origin,
		pathname: initialUrl.pathname,
		search: initialUrl.search,
		hash: initialUrl.hash,
		reload,
	}
	runInNewContext(script, {
		URL,
		location,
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
		removeEventListener,
	})
	expect(addEventListener).toHaveBeenCalledWith(
		'error',
		expect.any(Function),
		true,
	)
	const errorHandler = handlers.get('error')?.listener
	return {
		reload,
		errorHandler,
		removeEventListener,
		navigate: (path: string) => {
			const next = new URL(path, origin)
			location.href = next.href
			location.pathname = next.pathname
			location.search = next.search
			location.hash = next.hash
		},
		fail: (target: Resource) => handlers.get('error')?.listener({ target }),
		boot: () =>
			handlers.get('kody:client-booted')?.listener({ target: { tagName: '' } }),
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
	expect(page.removeEventListener).toHaveBeenCalledWith(
		'error',
		page.errorHandler,
		true,
	)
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
	expect(page.removeEventListener).toHaveBeenCalledWith(
		'error',
		page.errorHandler,
		true,
	)
	vi.runAllTimers()
	expect(page.reload).not.toHaveBeenCalled()
	expect(store.has(flag)).toBe(false)
})

test('a scheduled reload does not fire after client-side navigation to another URL', () => {
	const store = new Map<string, string>()
	const page = openDocument(store)
	page.fail(preload)
	page.navigate('/home')
	vi.runAllTimers()
	expect(page.reload).not.toHaveBeenCalled()
})

test('a hash fragment change on the same document still allows scheduled recovery', () => {
	const store = new Map<string, string>()
	const page = openDocument(store)
	page.fail(preload)
	page.navigate('/connect/oauth?code=example#section')
	vi.advanceTimersByTime(2000)
	expect(page.reload).toHaveBeenCalledOnce()
})

test('blocked storage makes recovery a no-op', () => {
	const page = openDocument(new Map(), true)
	page.fail(entry)
	page.boot()
	vi.runAllTimers()
	expect(page.reload).not.toHaveBeenCalled()
})
