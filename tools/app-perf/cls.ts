import path from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import {
	normalizePathname,
	sessionWindowMaxCls,
	type LayoutShiftEntry,
} from './analysis.ts'
import { readRoutes } from './round-trip-budget.ts'

const here = path.dirname(fileURLToPath(import.meta.url))

type Dependencies = {
	origin: string
	browser?: Browser
	readCookie: () => string | Promise<string>
	requestLabel: (url: URL) => string
}

type ShiftSource = {
	node: string | null
	from: Array<number>
	to: Array<number>
	resized: boolean
}

type ObservedShift = LayoutShiftEntry & { sources: Array<ShiftSource> }

function observeLayoutShifts(diagnosticStyle?: string) {
	type ObservedWindow = Window & {
		__appPerfShifts: Array<ObservedShift>
		__appPerfResizes: Array<{
			node: string | null
			from: Array<number>
			to: Array<number>
		}>
		__appPerfMainChildResizes: Array<{
			node: string | null
			at: number
			initial: boolean
			from: Array<number>
			to: Array<number>
		}>
		__appPerfLcp: number
	}
	const observed = window as unknown as ObservedWindow
	observed.__appPerfShifts = []
	observed.__appPerfResizes = []
	observed.__appPerfMainChildResizes = []
	observed.__appPerfLcp = 0
	if (diagnosticStyle) {
		const installStyle = () => {
			const parent = document.head ?? document.documentElement
			if (!parent) return false
			const style = document.createElement('style')
			style.textContent = diagnosticStyle
			parent.appendChild(style)
			return true
		}
		if (!installStyle()) {
			const observer = new MutationObserver(() => {
				if (installStyle()) observer.disconnect()
			})
			observer.observe(document, { childList: true, subtree: true })
		}
	}
	const describe = (node: Node | null) => {
		const element = node instanceof Element ? node : node?.parentElement
		if (!element) return null
		const parts: Array<string> = []
		let current: Element | null = element
		for (
			let depth = 0;
			current && depth < 4;
			depth++, current = current.parentElement
		) {
			const attributes = Array.from(current.attributes)
				.filter(
					(attribute) =>
						attribute.name.startsWith('data-') ||
						attribute.name === 'aria-label' ||
						attribute.name === 'aria-labelledby' ||
						attribute.name === 'id' ||
						attribute.name === 'class',
				)
				.map(
					(attribute) =>
						`[${attribute.name}${attribute.value ? `=${attribute.value.slice(0, 30)}` : ''}]`,
				)
				.join('')
			parts.unshift(`${current.tagName.toLowerCase()}${attributes}`)
		}
		return `${parts.join(' > ')} :: ${(element.textContent ?? '').trim().slice(0, 50)}`
	}
	new PerformanceObserver((list) => {
		for (const entry of list.getEntries()) {
			const shift = entry as PerformanceEntry & {
				value: number
				hadRecentInput: boolean
				sources?: Array<{
					node: Node | null
					previousRect: DOMRectReadOnly
					currentRect: DOMRectReadOnly
				}>
			}
			observed.__appPerfShifts.push({
				value: shift.value,
				startTime: shift.startTime,
				hadRecentInput: shift.hadRecentInput,
				sources: (shift.sources ?? []).map((source) => ({
					node: describe(source.node),
					from: [
						source.previousRect.x,
						source.previousRect.y,
						source.previousRect.width,
						source.previousRect.height,
					].map(Math.round),
					to: [
						source.currentRect.x,
						source.currentRect.y,
						source.currentRect.width,
						source.currentRect.height,
					].map(Math.round),
					resized:
						source.previousRect.width !== source.currentRect.width ||
						source.previousRect.height !== source.currentRect.height,
				})),
			})
		}
	}).observe({
		type: 'layout-shift',
		buffered: true,
	} as PerformanceObserverInit)
	new PerformanceObserver((list) => {
		for (const entry of list.getEntries())
			observed.__appPerfLcp = entry.startTime
	}).observe({
		type: 'largest-contentful-paint',
		buffered: true,
	} as PerformanceObserverInit)
	const mainChildSizes = new WeakMap<Element, Array<number>>()
	const observedMainChildren = new WeakSet<Element>()
	const mainChildrenObserver = new ResizeObserver((entries) => {
		for (const entry of entries) {
			const size = [
				Math.round(entry.contentRect.width),
				Math.round(entry.contentRect.height),
			]
			const before = mainChildSizes.get(entry.target)
			if (!before || before[0] !== size[0] || before[1] !== size[1]) {
				observed.__appPerfMainChildResizes.push({
					node: describe(entry.target),
					at: Math.round(performance.now()),
					initial: !before,
					from: before ?? [0, 0],
					to: size,
				})
			}
			mainChildSizes.set(entry.target, size)
		}
	})
	const observeMainChildren = () => {
		for (const child of document.querySelectorAll('main > div > *')) {
			if (observedMainChildren.has(child)) continue
			observedMainChildren.add(child)
			mainChildrenObserver.observe(child)
		}
	}
	new MutationObserver(observeMainChildren).observe(document, {
		childList: true,
		subtree: true,
	})
	observeMainChildren()
	const observeSizes = () => {
		const previous = new WeakMap<Element, [number, number]>()
		const resizeObserver = new ResizeObserver((entries) => {
			for (const entry of entries) {
				const size: [number, number] = [
					Math.round(entry.contentRect.width),
					Math.round(entry.contentRect.height),
				]
				const large =
					entry.target.matches('header, main, section') ||
					(size[0] >= 200 && size[1] >= 100)
				const before = previous.get(entry.target)
				if (
					before &&
					large &&
					(Math.abs(before[0] - size[0]) >= 2 ||
						Math.abs(before[1] - size[1]) >= 2) &&
					observed.__appPerfResizes.length < 200
				) {
					observed.__appPerfResizes.push({
						node: describe(entry.target),
						from: before,
						to: size,
					})
				}
				previous.set(entry.target, size)
			}
		})
		const observeTree = (element: Element) => {
			resizeObserver.observe(element)
			for (const child of element.children) observeTree(child)
		}
		if (!document.documentElement) return
		observeTree(document.documentElement)
		const mutationObserver = new MutationObserver((records) => {
			for (const record of records) {
				for (const node of record.addedNodes) {
					if (node instanceof Element) observeTree(node)
				}
			}
		})
		mutationObserver.observe(document.documentElement, {
			childList: true,
			subtree: true,
		})
	}
	if (document.documentElement) observeSizes()
	else
		document.addEventListener('DOMContentLoaded', observeSizes, { once: true })
}

export async function runCls(argv: Array<string>, dependencies: Dependencies) {
	const { origin } = dependencies
	const { values } = parseArgs({
		args: argv,
		options: {
			org: { type: 'string' },
			package: { type: 'string' },
			routes: { type: 'string', default: path.join(here, 'routes.txt') },
			max: { type: 'string', default: '0.01' },
			stream: { type: 'boolean', default: false },
			'no-js': { type: 'boolean', default: false },
			'block-fonts': { type: 'boolean', default: false },
			'diagnostic-style': { type: 'string' },
			viewport: { type: 'string', default: 'all' },
			'observation-ms': { type: 'string', default: '2500' },
		},
	})
	if (!values.org) throw new Error('cls needs --org <slug>.')
	const max = Number(values.max)
	if (!Number.isFinite(max) || max < 0) {
		throw new Error('--max must be a non-negative number.')
	}
	if (!['all', 'desktop', 'mobile'].includes(values.viewport)) {
		throw new Error('--viewport must be all, desktop, or mobile.')
	}
	const observationMs = Number(values['observation-ms'])
	if (!Number.isFinite(observationMs) || observationMs < 0) {
		throw new Error('--observation-ms must be a non-negative number.')
	}
	const routes = await readRoutes(values.routes, {
		org: values.org,
		package: values.package,
	})
	const cookie = routes.some((route) => !route.anonymous)
		? await dependencies.readCookie()
		: ''
	const browser = dependencies.browser ?? (await chromium.launch())
	let failed = false
	let streamed = false
	try {
		for (const viewport of [
			{ name: 'desktop', width: 1440, height: 3000 },
			{ name: 'mobile', width: 390, height: 5000 },
		].filter(
			(viewport) =>
				values.viewport === 'all' || viewport.name === values.viewport,
		)) {
			for (const routeInfo of routes) {
				await using context = await browser.newContext({
					viewport: { width: viewport.width, height: viewport.height },
					javaScriptEnabled: !values['no-js'],
				})
				if (!routeInfo.anonymous) {
					const { playwrightCookiesFromHeader } =
						await import('../control-kody/browse.ts')
					await context.addCookies(playwrightCookiesFromHeader(cookie, origin))
				}
				const page = await context.newPage()
				await page.addInitScript(
					observeLayoutShifts,
					values['diagnostic-style'],
				)
				let loaded = false
				const postLoadReads: Array<string> = []
				page.on('load', () => {
					loaded = true
				})
				page.on('request', (request) => {
					if (!loaded || !['fetch', 'xhr'].includes(request.resourceType())) {
						return
					}
					const url = new URL(request.url())
					if (url.pathname.startsWith('/_serverFn/')) {
						postLoadReads.push(
							`${request.method()} ${dependencies.requestLabel(url)}`,
						)
					}
				})
				if (values['block-fonts']) {
					await page.route('**/*', (route) =>
						route.request().resourceType() === 'font'
							? route.abort()
							: route.continue(),
					)
				}
				// A fresh page's first request is the document. Intercept just
				// that navigation so Vite's modules load without a trip through Node.
				if (values.stream) {
					await page.route(
						'**/*',
						(route) =>
							route.continue({
								headers: {
									...route.request().headers(),
									'x-kody-perf-stream': '1',
								},
							}),
						{ times: 1 },
					)
				}
				let status = 0
				let finalPath = routeInfo.path
				let failure: string | undefined
				let streamedCount = 0
				let streamedNames: Array<string> = []
				let settled = true
				try {
					const response = await page.goto(origin + routeInfo.path, {
						waitUntil: 'load',
						timeout: 60_000,
					})
					status = response?.status() ?? 0
					finalPath = new URL(page.url()).pathname
					if (
						normalizePathname(finalPath) !== normalizePathname(routeInfo.path)
					) {
						failure = `redirected to ${finalPath}`
					}
					if (values.stream && response) {
						const serverTiming = response.headers()['server-timing'] ?? ''
						streamedCount = [...serverTiming.matchAll(/\bstreamed(?=;|,|$)/gu)]
							.length
						streamedNames = [
							...serverTiming.matchAll(
								/\bstreamed\b[^,]*\bdesc=(?:"([^"]+)"|([^;,\s]+))/gu,
							),
						].map((match) => match[1] ?? match[2] ?? '')
						if (streamedCount > 0) streamed = true
						if (
							streamedCount > 0 &&
							!/<[^>]*(?:data-page-section[^>]*aria-busy="true"|aria-busy="true"[^>]*data-page-section)[^>]*>/u.test(
								await response.text(),
							)
						) {
							failure = 'streamed sections rendered without placeholder'
						}
					}
					await page
						.waitForLoadState('networkidle', { timeout: 20_000 })
						.catch(() => {
							settled = false
							console.log('  network-idle: timed out')
						})
					await page.waitForTimeout(observationMs)
					if (values.stream) {
						const browserFetched = streamedNames.find((name) =>
							// Match the exported function, not another read with the same prefix.
							postLoadReads.some(
								(read) =>
									read.endsWith('#' + name) ||
									read.includes('#' + name + '_createServerFn_'),
							),
						)
						if (browserFetched) {
							failure = [
								failure,
								`streamed section fetched by the browser: ${browserFetched}`,
							]
								.filter(Boolean)
								.join('; ')
						}
					}
				} catch (error) {
					failure = String(error)
				}
				const data = await page.evaluate(() => {
					type PageWindow = Window & {
						__appPerfShifts?: Array<ObservedShift>
						__appPerfResizes?: Array<{
							node: string | null
							from: Array<number>
							to: Array<number>
						}>
						__appPerfMainChildResizes?: Array<{
							node: string | null
							at: number
							initial: boolean
							from: Array<number>
							to: Array<number>
						}>
						__appPerfLcp?: number
					}
					const navigation = performance.getEntriesByType('navigation')[0] as
						| PerformanceNavigationTiming
						| undefined
					const observed = window as PageWindow
					return {
						shifts: observed.__appPerfShifts ?? [],
						resizes: observed.__appPerfResizes ?? [],
						mainChildResizes: observed.__appPerfMainChildResizes ?? [],
						lcp: observed.__appPerfLcp ?? 0,
						ttfb: navigation?.responseStart ?? 0,
						reducedMotion: matchMedia('(prefers-reduced-motion: reduce)')
							.matches,
					}
				})
				const entries = data.shifts as Array<ObservedShift>
				const cls = sessionWindowMaxCls(entries)
				for (const entry of entries) {
					console.log(
						`  shift at=${Math.round(entry.startTime)}ms value=${entry.value.toFixed(4)} input=${entry.hadRecentInput}`,
					)
				}
				const moved = [
					...new Set(
						entries.flatMap((entry) =>
							entry.sources.map(
								(source) =>
									`${source.node ?? 'unknown'} ${source.from.join(',')} → ${source.to.join(',')}${source.resized ? ' (size changed)' : ''}`,
							),
						),
					),
				]
				const key = `${routeInfo.anonymous ? '!' : ''}${routeInfo.path}`
				const result = {
					viewport: viewport.name,
					path: key,
					finalPath,
					status,
					cls: Number(cls.toFixed(4)),
					shifts: entries.length,
					ttfbMs: Math.round(data.ttfb),
					lcpMs: Math.round(data.lcp),
					reducedMotion: data.reducedMotion,
					postLoadReads,
					moved,
					failure,
					streamedCount: values.stream ? streamedCount : undefined,
					settled,
				}
				console.log(
					`${viewport.name} ${key} ${status} cls=${result.cls.toFixed(4)} shifts=${result.shifts} ttfb=${result.ttfbMs}ms lcp=${result.lcpMs}ms motion=${result.reducedMotion ? 'reduce' : 'no-preference'}`,
				)
				console.log(
					`  post-load _serverFn: ${postLoadReads.join(', ') || 'none'}`,
				)
				if (values.stream) {
					console.log(`  streamed sections: ${streamedCount}`)
				}
				for (const element of moved) console.log(`  moved: ${element}`)
				for (const resize of data.resizes) {
					console.log(
						`  resized: ${resize.node ?? 'unknown'} ${resize.from.join(',')} → ${resize.to.join(',')}`,
					)
				}
				for (const resize of data.mainChildResizes) {
					console.log(
						`  main-child-${resize.initial ? 'initial' : 'resized'} at=${resize.at}ms ${resize.node ?? 'unknown'} ${resize.from.join(',')} → ${resize.to.join(',')}`,
					)
				}
				if (failure) console.error(`  failure: ${failure}`)
				if (status < 200 || status >= 400 || cls > max || failure) {
					failed = true
				}
			}
		}
	} finally {
		if (!dependencies.browser) await browser.close()
	}
	return { failed, streamed }
}
