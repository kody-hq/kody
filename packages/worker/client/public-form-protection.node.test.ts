import { expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { parse } from 'acorn'
import {
	readPublicFormProtection,
	renderLoginTurnstile,
	renderTurnstileWidgets,
	resetTurnstileWidgets,
} from '#client/public-form-protection.ts'

type FakeContainer = HTMLElement & {
	dataset: DOMStringMap & {
		turnstileRendered?: string
		turnstileWidgetId?: string
	}
	childElementCount: number
	querySelector: ReturnType<typeof vi.fn>
}

function createContainer(options: {
	rendered?: boolean
	childElementCount?: number
	widgetId?: string
}): FakeContainer {
	const dataset: DOMStringMap & {
		turnstileRendered?: string
		turnstileWidgetId?: string
	} = {}
	if (options.rendered) dataset.turnstileRendered = 'true'
	if (options.widgetId) dataset.turnstileWidgetId = options.widgetId
	return {
		dataset,
		childElementCount: options.childElementCount ?? 0,
		querySelector: vi.fn(),
	} as unknown as FakeContainer
}

function createShadowContainer(options: {
	rendered?: boolean
	lightChildElementCount?: number
	mountChildElementCount?: number
	widgetId?: string
}) {
	const container = createContainer({
		rendered: options.rendered,
		childElementCount: options.lightChildElementCount ?? 0,
		widgetId: options.widgetId,
	})
	const mount = {
		childElementCount: options.mountChildElementCount ?? 0,
		querySelector: vi.fn(),
	}
	const shadowRoot = {
		querySelector: (selector: string) =>
			selector === '[data-turnstile-mount]' ? mount : null,
	}
	return Object.assign(container, {
		shadowRoot,
		attachShadow: vi.fn(() => shadowRoot),
		mount,
	})
}

function stubTurnstile(
	containers: Array<unknown>,
	turnstile: Record<string, unknown>,
) {
	vi.stubGlobal('document', { querySelectorAll: vi.fn(() => containers) })
	vi.stubGlobal('window', { turnstile })
	return { [Symbol.dispose]: () => vi.unstubAllGlobals() }
}

const expectedRenderOptions = {
	sitekey: 'site-key',
	'response-field-name': 'turnstileToken',
	'error-callback': expect.any(Function),
}

test('resetTurnstileWidgets clears orphaned hosts instead of throwing', () => {
	const orphan = createContainer({ rendered: true, childElementCount: 0 })
	const live = createContainer({ rendered: true, childElementCount: 2 })
	const zombie = createContainer({ rendered: true, childElementCount: 1 })
	const reset = vi.fn((container: FakeContainer) => {
		if (container === zombie) {
			throw new Error(
				'[Cloudflare Turnstile] Nothing to reset found for provided container.',
			)
		}
	})
	const remove = vi.fn()

	using _globals = stubTurnstile([orphan, live, zombie], { reset, remove })

	expect(() => resetTurnstileWidgets()).not.toThrow()
	expect(orphan.dataset.turnstileRendered).toBeUndefined()
	expect(zombie.dataset.turnstileRendered).toBeUndefined()
	expect(remove).toHaveBeenCalledWith(orphan)
	expect(remove).toHaveBeenCalledWith(zombie)
	expect(reset).toHaveBeenCalledWith(live)
	expect(reset).toHaveBeenCalledWith(zombie)
	expect(live.dataset.turnstileRendered).toBe('true')
})

test('resetTurnstileWidgets resets a live shadow mount after a light-DOM wipe', () => {
	const liveShadow = createShadowContainer({
		rendered: true,
		lightChildElementCount: 0,
		mountChildElementCount: 1,
		widgetId: 'live-widget',
	})
	const reset = vi.fn()
	const remove = vi.fn()

	using _globals = stubTurnstile([liveShadow], { reset, remove })

	expect(() => resetTurnstileWidgets()).not.toThrow()
	expect(reset).toHaveBeenCalledWith(liveShadow.mount)
	expect(remove).not.toHaveBeenCalled()
	expect(liveShadow.dataset.turnstileRendered).toBe('true')
	expect(liveShadow.dataset.turnstileWidgetId).toBe('live-widget')
})

test('renderTurnstileWidgets remounts hosts whose children were wiped by a re-render', async () => {
	const orphan = createContainer({ rendered: true, childElementCount: 0 })
	const live = createContainer({ rendered: true, childElementCount: 1 })
	const fresh = createContainer({ rendered: false, childElementCount: 0 })
	const render = vi.fn(
		(
			container: FakeContainer,
			_options: { 'error-callback': (code: number) => boolean },
		) => {
			container.childElementCount = 1
			return 'widget-id'
		},
	)
	const remove = vi.fn()

	using _globals = stubTurnstile([orphan, live, fresh], { render, remove })

	await renderTurnstileWidgets('site-key')

	expect(remove).toHaveBeenCalledWith(orphan)
	expect(render).toHaveBeenCalledTimes(2)
	expect(render).toHaveBeenCalledWith(orphan, expectedRenderOptions)
	expect(render).toHaveBeenCalledWith(fresh, expectedRenderOptions)
	expect(render).not.toHaveBeenCalledWith(live, expect.anything())
	expect(orphan.dataset.turnstileRendered).toBe('true')
	expect(fresh.dataset.turnstileRendered).toBe('true')
	expect(live.dataset.turnstileRendered).toBe('true')
	expect(render.mock.calls[0]?.[1]['error-callback'](300010)).toBe(true)
	expect(orphan.dataset.turnstileWidgetId).toBe('widget-id')
	expect(fresh.dataset.turnstileWidgetId).toBe('widget-id')
})

test('renderTurnstileWidgets keeps a live shadow mount after a light-DOM wipe', async () => {
	const liveShadow = createShadowContainer({
		rendered: true,
		lightChildElementCount: 0,
		mountChildElementCount: 1,
		widgetId: 'live-widget',
	})
	const wipedShadow = createShadowContainer({
		rendered: true,
		lightChildElementCount: 0,
		mountChildElementCount: 0,
	})
	const render = vi.fn((mount: { childElementCount: number }) => {
		mount.childElementCount = 1
		return 'remounted-widget'
	})
	const remove = vi.fn()

	using _globals = stubTurnstile([liveShadow, wipedShadow], { render, remove })

	await renderTurnstileWidgets('site-key')

	expect(remove).not.toHaveBeenCalledWith(liveShadow)
	expect(remove).not.toHaveBeenCalledWith(liveShadow.mount)
	expect(render).not.toHaveBeenCalledWith(liveShadow, expect.anything())
	expect(render).not.toHaveBeenCalledWith(liveShadow.mount, expect.anything())
	expect(remove).toHaveBeenCalledWith(wipedShadow.mount)
	expect(render).toHaveBeenCalledTimes(1)
	expect(render).toHaveBeenCalledWith(wipedShadow.mount, expectedRenderOptions)
	expect(liveShadow.dataset.turnstileRendered).toBe('true')
	expect(liveShadow.dataset.turnstileWidgetId).toBe('live-widget')
	expect(wipedShadow.dataset.turnstileRendered).toBe('true')
	expect(wipedShadow.dataset.turnstileWidgetId).toBe('remounted-widget')
})

test('readPublicFormProtection falls back to Turnstile getResponse in a form scope', () => {
	const other = createContainer({
		rendered: true,
		widgetId: 'other-widget',
	})
	const target = createContainer({
		rendered: true,
		widgetId: 'target-widget',
	})
	const form = {
		querySelectorAll: vi.fn((selector: string) => {
			expect(selector).toBe('.kody-turnstile')
			return [target]
		}),
	}
	const getResponse = vi.fn((widgetId: string) => {
		if (widgetId === 'target-widget') return 'solved-token'
		if (widgetId === 'other-widget') return 'wrong-token'
		return ''
	})

	using _globals = stubTurnstile([other, target], { getResponse })

	const formData = new FormData()
	formData.set('kody_hp', '')
	expect(
		readPublicFormProtection(formData, form as unknown as ParentNode),
	).toEqual({
		kody_hp: '',
		turnstileToken: 'solved-token',
	})
	expect(getResponse).toHaveBeenCalledWith('target-widget')
	expect(getResponse).not.toHaveBeenCalledWith('other-widget')

	formData.set('turnstileToken', 'field-token')
	expect(
		readPublicFormProtection(formData, form as unknown as ParentNode),
	).toEqual({
		kody_hp: '',
		turnstileToken: 'field-token',
	})
})

test('renderTurnstileWidgets does not leave the rendered marker when render throws', async () => {
	const container = createContainer({ rendered: false, childElementCount: 0 })
	const render = vi.fn(() => {
		throw new Error('render failed')
	})

	using _globals = stubTurnstile([container], { render })

	await expect(renderTurnstileWidgets('site-key')).rejects.toThrow(
		'render failed',
	)
	expect(container.dataset.turnstileRendered).toBeUndefined()
})

test('renderTurnstileWidgets soft-fails when the Turnstile script fails to load', async () => {
	const listeners = new Map<string, EventListener>()
	const script = {
		async: false,
		defer: false,
		src: '',
		dataset: {} as DOMStringMap & { kodyTurnstile?: string },
		addEventListener(type: string, handler: EventListener) {
			listeners.set(type, handler)
		},
		removeEventListener(type: string) {
			listeners.delete(type)
		},
		remove: vi.fn(),
	}

	vi.stubGlobal('window', {})
	vi.stubGlobal('document', {
		querySelector: vi.fn(() => null),
		querySelectorAll: vi.fn(() => []),
		createElement: vi.fn(() => script),
		head: {
			append() {
				listeners.get('error')?.(new Event('error'))
			},
		},
	})

	await expect(renderTurnstileWidgets('site-key')).resolves.toBeUndefined()
	expect(script.remove).toHaveBeenCalled()

	vi.unstubAllGlobals()
})

test('login reports an unsupported widget and can retry in the same form', async () => {
	const container = createContainer({})
	const render = vi.fn(
		(
			_mount: HTMLElement,
			_options: { 'unsupported-callback': () => void; callback: () => void },
		) => 'widget-id',
	)
	const remove = vi.fn()
	const status = vi.fn()
	using _globals = stubTurnstile([container], { render, remove })
	const first = new AbortController()
	await renderLoginTurnstile(container, 'site-key', first.signal, status)
	expect(status).toHaveBeenLastCalledWith('pending')
	const firstOptions = render.mock.calls[0]?.[1]
	firstOptions?.['unsupported-callback']()
	expect(status).toHaveBeenLastCalledWith('error')

	first.abort()
	await renderLoginTurnstile(
		container,
		'site-key',
		new AbortController().signal,
		status,
	)
	expect(remove).toHaveBeenCalledWith('widget-id')
	firstOptions?.callback()
	expect(status).toHaveBeenLastCalledWith('pending')
	const secondOptions = render.mock.calls[1]?.[1]
	secondOptions?.callback()
	expect(status).toHaveBeenLastCalledWith('ready')
})

test('login offers a retry if a challenge takes too long but can still complete', async () => {
	vi.useFakeTimers()
	const container = createContainer({})
	const render = vi.fn(
		(_mount: HTMLElement, _options: { callback: () => void }) => 'widget-id',
	)
	using _globals = stubTurnstile([container], {
		render,
	})
	try {
		const status = vi.fn()
		await renderLoginTurnstile(
			container,
			'site-key',
			new AbortController().signal,
			status,
		)
		await vi.advanceTimersByTimeAsync(15_000)
		expect(status.mock.calls).toEqual([['pending'], ['slow']])
		render.mock.calls[0]?.[1].callback()
		expect(status).toHaveBeenLastCalledWith('ready')
	} finally {
		vi.useRealTimers()
	}
})

test('login lets Turnstile recover from a transient error', async () => {
	vi.useFakeTimers()
	const container = createContainer({})
	const render = vi.fn(
		(
			_mount: HTMLElement,
			_options: {
				'error-callback': (code: number) => boolean
				'before-interactive-callback': () => void
				callback: () => void
			},
		) => 'widget-id',
	)
	using _globals = stubTurnstile([container], { render })
	try {
		const status = vi.fn()
		await renderLoginTurnstile(
			container,
			'site-key',
			new AbortController().signal,
			status,
		)
		const options = render.mock.calls[0]?.[1]
		options?.['before-interactive-callback']()
		expect(options?.['error-callback'](300000)).toBe(true)
		expect(status.mock.calls).toEqual([['pending']])
		await vi.advanceTimersByTimeAsync(8_000)
		options?.callback()
		await vi.advanceTimersByTimeAsync(15_000)
		expect(status.mock.calls).toEqual([['pending'], ['ready']])
	} finally {
		vi.useRealTimers()
	}
})

function readAuthFallback() {
	return readFileSync(
		new URL('../public/auth-fallback.js', import.meta.url),
		'utf8',
	)
}

test('the plain sign-in fallback uses ES5 syntax', () => {
	expect(() => parse(readAuthFallback(), { ecmaVersion: 5 })).not.toThrow()
})

test('the plain sign-in fallback shows help if Turnstile throws before rendering', () => {
	const render = vi.fn(() => {
		throw new Error('widget not available')
	})
	const boxAttributes = new Map([['data-sitekey', 'site-key']])
	const showHelp = vi.fn()
	const listen = vi.fn()
	const listenToForm =
		vi.fn<
			(
				type: string,
				submit: (event: { preventDefault: () => void }) => void,
			) => void
		>()
	const token = { value: '' }
	runInNewContext(readAuthFallback(), {
		window: { turnstile: { render } },
		document: {
			readyState: 'interactive',
			documentElement: { getAttribute: () => null },
			addEventListener: listen,
			querySelector: () => ({
				addEventListener: listenToForm,
				elements: { namedItem: () => token },
			}),
			querySelectorAll: (selector: string) =>
				selector === '[data-human-check-help]'
					? [{ removeAttribute: showHelp }]
					: [
							{
								getAttribute: boxAttributes.get.bind(boxAttributes),
								setAttribute: boxAttributes.set.bind(boxAttributes),
							},
						],
		},
		setTimeout: (fn: () => void) => fn(),
	})
	expect(listen).not.toHaveBeenCalled()
	expect(render).toHaveBeenCalledOnce()
	expect(boxAttributes.has('data-turnstile-rendered')).toBe(false)
	expect(showHelp).toHaveBeenCalledWith('hidden')
	const [eventType, submit] = listenToForm.mock.calls[0]!
	expect(eventType).toBe('submit')
	const preventDefault = vi.fn()
	submit({ preventDefault })
	expect(preventDefault).toHaveBeenCalledOnce()
	token.value = 'verified-token'
	submit({ preventDefault })
	expect(preventDefault).toHaveBeenCalledOnce()
})
