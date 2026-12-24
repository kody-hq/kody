import type { Breadcrumb, ErrorEvent, EventHint } from '@sentry/browser'
import { afterEach, expect, test, vi } from 'vitest'

const { init, replayIntegration } = vi.hoisted(() => ({
	init: vi.fn(),
	replayIntegration: vi.fn(() => ({})),
}))
vi.mock('@sentry/browser', () => ({
	init,
	replayIntegration,
	captureException: vi.fn(),
}))

const originalWindow = globalThis.window
const originalSessionStorage = Object.getOwnPropertyDescriptor(
	globalThis,
	'sessionStorage',
)

function restoreGlobals() {
	globalThis.window = originalWindow
	if (originalSessionStorage) {
		Object.defineProperty(globalThis, 'sessionStorage', originalSessionStorage)
	} else {
		Reflect.deleteProperty(globalThis, 'sessionStorage')
	}
}

afterEach(() => {
	restoreGlobals()
	vi.resetModules()
	init.mockClear()
	replayIntegration.mockClear()
})

test('claim pages do not record replay and browser event strings redact bearer links', async () => {
	const href = `https://kody.codes/claim/${'a'.repeat(24)}`
	globalThis.window = { location: new URL(href) } as unknown as Window &
		typeof globalThis
	const { initBrowserSentry } = await import('./sentry-init.ts')
	initBrowserSentry({
		dsn: 'https://key@o1.ingest.sentry.io/2',
		environment: 'production',
		tunnel: '/sentry-tunnel',
	})
	expect(replayIntegration).not.toHaveBeenCalled()
	expect(init).toHaveBeenCalledWith(
		expect.objectContaining({ replaysOnErrorSampleRate: 0 }),
	)
	const beforeSend = init.mock.calls[0]?.[0]?.beforeSend as (
		event: ErrorEvent,
		hint: EventHint,
	) => ErrorEvent | null
	expect(beforeSend({ message: href } as ErrorEvent, {})).toMatchObject({
		message: 'https://kody.codes/claim/[REDACTED]',
	})
})

test('browser Sentry hooks drop payloads that cannot be scrubbed safely', async () => {
	const href = `https://kody.codes/claim/${'a'.repeat(24)}`
	const redacted = 'https://kody.codes/claim/[REDACTED]'
	globalThis.window = {
		location: new URL('https://kody.codes/'),
	} as unknown as Window & typeof globalThis
	const { initBrowserSentry } = await import('./sentry-init.ts')
	initBrowserSentry({
		dsn: 'https://key@o1.ingest.sentry.io/2',
		environment: 'production',
		tunnel: '/sentry-tunnel',
	})
	const { beforeSend, beforeBreadcrumb } = init.mock.calls[0]![0] as {
		beforeSend: (event: ErrorEvent, hint: EventHint) => ErrorEvent | null
		beforeBreadcrumb: (breadcrumb: Breadcrumb) => Breadcrumb | null
	}
	const [{ beforeAddRecordingEvent }] = replayIntegration.mock
		.calls[0] as unknown as [
		{ beforeAddRecordingEvent: (event: unknown) => unknown },
	]
	const frozen = Object.freeze({ href })
	expect(beforeSend({ type: undefined, extra: frozen }, {})).toBeNull()
	expect(beforeSend({ type: undefined, extra: { href } }, {})).toMatchObject({
		extra: { href: redacted },
	})

	const setter = vi.fn(() => {
		throw new Error('read-only accessor')
	})
	const accessor = Object.defineProperty({}, 'href', {
		enumerable: true,
		get: () => href,
		set: setter,
	})
	expect(beforeBreadcrumb({ data: accessor })).toBeNull()
	expect(setter).not.toHaveBeenCalled()

	const unreadable = new Proxy(
		{},
		{
			ownKeys() {
				throw new Error('unreadable payload')
			},
		},
	)
	expect(beforeAddRecordingEvent({ data: unreadable })).toBeNull()
	expect(beforeAddRecordingEvent({ data: { href } })).toEqual({
		data: { href: redacted },
	})
})

test('beforeSend drops only the injected DarkReader reference error with the matching stack', async () => {
	const { initBrowserSentry } = await import('./sentry-init.ts')
	initBrowserSentry({
		dsn: 'https://key@o1.ingest.sentry.io/2',
		environment: 'production',
		tunnel: '/sentry-tunnel',
	})
	const { beforeSend } = init.mock.calls[0]![0] as {
		beforeSend: (event: ErrorEvent, hint: EventHint) => ErrorEvent | null
	}
	const frame = { function: 'global code', lineno: 1 }
	const injected = {
		type: 'ReferenceError',
		value: "Can't find variable: DarkReader",
		stacktrace: { frames: [{ ...frame, filename: '/example/guide' }] },
	}
	const hint = { originalException: new ReferenceError(injected.value) }
	const event = (
		values: NonNullable<ErrorEvent['exception']>['values'],
	): ErrorEvent => ({
		type: undefined,
		exception: { values },
	})

	expect(beforeSend(event([injected]), hint)).toBeNull()
	expect(
		beforeSend(
			event([
				{
					...injected,
					stacktrace: {
						frames: [
							{ ...frame, filename: 'https://kody.codes/example/guide' },
						],
					},
				},
			]),
			hint,
		),
	).toBeNull()
	for (const kept of [
		event([]),
		event([{ type: injected.type, value: injected.value }]),
		event([{ ...injected, type: 'TypeError' }]),
		event([{ ...injected, value: `${injected.value}Config` }]),
		event([
			{
				...injected,
				stacktrace: {
					frames: [{ ...injected.stacktrace.frames[0], lineno: 2 }],
				},
			},
		]),
		event([{ ...injected, stacktrace: { frames: [frame] } }]),
		event([
			{
				...injected,
				stacktrace: {
					frames: [{ ...frame, filename: '  ', abs_path: '<anonymous code>' }],
				},
			},
		]),
		event([
			{
				...injected,
				stacktrace: {
					frames: [
						{
							...frame,
							filename: '/assets/app.js',
							abs_path: '/example/guide',
						},
					],
				},
			},
		]),
		event([
			{
				...injected,
				stacktrace: {
					frames: [{ ...frame, filename: 'https://kody.codes/assets/app.js' }],
				},
			},
		]),
		event([injected, { type: 'Error', value: 'application failure' }]),
		{ ...event([injected]), message: 'application failure' },
	]) {
		expect(beforeSend(kept, hint)).toEqual(kept)
	}
})

function installSessionStorage(store: Map<string, string>) {
	Object.defineProperty(globalThis, 'sessionStorage', {
		configurable: true,
		value: {
			getItem(key: string) {
				return store.has(key) ? store.get(key)! : null
			},
			setItem(key: string, value: string) {
				store.set(key, value)
			},
			removeItem(key: string) {
				store.delete(key)
			},
		},
	})
}

test('beforeSend drops a stale route chunk only when the one-shot reload fires', async () => {
	const store = new Map<string, string>()
	const reload = vi.fn()
	installSessionStorage(store)
	globalThis.window = {
		location: { reload },
	} as unknown as Window & typeof globalThis
	const { initBrowserSentry } = await import('./sentry-init.ts')
	const { resetStaleRouteChunkReloadTriggered } =
		await import('./reload-on-stale-route-chunk.ts')
	const { setNavigationLoadArmed } = await import('./navigation-load.ts')
	resetStaleRouteChunkReloadTriggered()
	setNavigationLoadArmed(true)
	initBrowserSentry({
		dsn: 'https://key@o1.ingest.sentry.io/2',
		environment: 'production',
		tunnel: '/sentry-tunnel',
	})
	const beforeSend = init.mock.calls[0]?.[0]?.beforeSend as (
		event: ErrorEvent,
		hint: EventHint,
	) => ErrorEvent | null
	const message =
		'Failed to fetch dynamically imported module: https://kody.codes/assets/login-CGZThp6w.js'
	const event = {
		exception: { values: [{ type: 'TypeError', value: message }] },
	} as ErrorEvent
	const hint = { originalException: new TypeError(message) } as EventHint

	expect(beforeSend(event, hint)).toBeNull()
	expect(reload).toHaveBeenCalledTimes(1)

	const followOnMessage =
		"undefined is not an object (evaluating 'e[i??`default`]')"
	const followOnEvent = {
		exception: { values: [{ type: 'TypeError', value: followOnMessage }] },
	} as ErrorEvent
	expect(
		beforeSend(followOnEvent, {
			originalException: new TypeError(followOnMessage),
		} as EventHint),
	).toBeNull()

	expect(beforeSend(event, hint)).toBe(event)
	expect(reload).toHaveBeenCalledTimes(1)

	const fetchEvent = {
		exception: { values: [{ type: 'TypeError', value: 'Failed to fetch' }] },
	} as ErrorEvent
	expect(
		beforeSend(fetchEvent, {
			originalException: new TypeError('Failed to fetch'),
		} as EventHint),
	).toBe(fetchEvent)
})

test('beforeSend keeps the undefined-module TypeError when no reload fired', async () => {
	const { initBrowserSentry } = await import('./sentry-init.ts')
	const { resetStaleRouteChunkReloadTriggered } =
		await import('./reload-on-stale-route-chunk.ts')
	const { setNavigationLoadArmed } = await import('./navigation-load.ts')
	resetStaleRouteChunkReloadTriggered()
	setNavigationLoadArmed(false)
	initBrowserSentry({
		dsn: 'https://key@o1.ingest.sentry.io/2',
		environment: 'production',
		tunnel: '/sentry-tunnel',
	})
	const beforeSend = init.mock.calls[0]?.[0]?.beforeSend as (
		event: ErrorEvent,
		hint: EventHint,
	) => ErrorEvent | null
	const followOnMessage =
		"undefined is not an object (evaluating 'e[i??`default`]')"
	const followOnEvent = {
		exception: { values: [{ type: 'TypeError', value: followOnMessage }] },
	} as ErrorEvent
	expect(
		beforeSend(followOnEvent, {
			originalException: new TypeError(followOnMessage),
		} as EventHint),
	).toBe(followOnEvent)
})
