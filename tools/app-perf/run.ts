/**
 * Web app performance measurements for a local dev server.
 * See docs/contributing/app-performance.md.
 */
import { readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import type { Request as BrowserRequest } from 'playwright'
import { fileURLToPath } from 'node:url'
import { playwrightCookiesFromHeader } from '../control-kody/browse.ts'
import { sessionForOrigin } from '../control-kody/session-cookie.ts'
import { isExecutedDirectly } from '../node-runtime.ts'
import {
	buildChunkGraph,
	formatComparison,
	gzipBytes,
	measureRoute,
	sessionWindowMaxCls,
	staticClosure,
	type LayoutShiftEntry,
	type ProbeEvent,
	type RouteMeasurement,
} from './analysis.ts'
import {
	describeOverBudget,
	formatDepthTable,
	measureRouteDepths,
	overBudget,
	readRoutes,
} from './round-trip-budget.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const usage = `Usage: npm run app-perf -- <command> [options]

  ssr       Binding round trips, sequential depth, and repeats per document request
            --org <slug> [--package <org>/<name>] [--routes <file>] [--out <file>]
            [--trace <route>]   print every round trip of one route with its caller
  cls       Cumulative layout shift and post-load page reads in Chromium
            --org <slug> [--package <org>/<name>] [--routes <file>] [--max 0.01] [--stream]
  compare   Markdown before/after table from two \`ssr --out\` files
            <before.json> <after.json>
  nav       Requests sent on hover and on click, and click-to-URL time, in Chromium
            <path> <path> [...]   links are followed in order from the first path
            --ready <selector>   time until content is visible on the last destination
            --height <pixels>    override the viewport height
            --click-immediately  click without waiting for a hover preload
  reload    Cache-disabled document reload to visible content in Chromium
            <path> --ready <selector> [--samples <count>]
  budget    Sequential round-trip depth per route against tools/app-perf/round-trip-budget.ts
            --org <slug> [--package <org>/<name>] [--routes <file>]
  payload   HTML, CSS and JS bytes on a fresh page load in Chromium
            <path> [<path> ...] [--signed-in] [--out <file>]  use a local production build
  bundle    Gzip size of what every page downloads, and what a route chunk adds
            [--assets dist/client/assets] [--max-entry-kb <n>] [chunk-name-part ...]

Common: --origin http://localhost:3742  --cookie-file .tmp/control-kody-cookie
ssr needs the dev server started with VITE_KODY_PERF_PROBE=1.`

type Options = {
	origin: string
	cookieFile: string
}

type NavigationShift = LayoutShiftEntry & {
	sources: Array<{
		node: string | null
		from: Array<number>
		to: Array<number>
	}>
}

/** The saved cookie goes only to the origin `control-kody login` saved it for. */
async function readCookie(file: string, origin: string) {
	const session = sessionForOrigin(
		await readFile(file, 'utf8').catch(() => ''),
		origin,
	)
	if (!session?.cookieHeader) {
		throw new Error(
			`No session for ${origin} in ${file}. Run control-kody login against that origin.`,
		)
	}
	return session.cookieHeader
}

async function dumpProbe(origin: string) {
	const response = await fetch(`${origin}/__perf/dump`)
	if (!response.headers.get('content-type')?.includes('application/json')) {
		throw new Error(
			'The binding probe is off. Restart the dev server with VITE_KODY_PERF_PROBE=1.',
		)
	}
	return (await response.json()) as Array<{
		url: string
		events: Array<ProbeEvent>
	}>
}

async function budget(options: Options, argv: Array<string>) {
	const { values } = parseArgs({
		args: argv,
		options: {
			org: { type: 'string' },
			package: { type: 'string' },
			routes: { type: 'string', default: path.join(here, 'routes.txt') },
		},
	})
	if (!values.org) throw new Error('budget needs --org <slug>.')
	const results = await measureRouteDepths({
		origin: options.origin,
		cookie: await readCookie(options.cookieFile, options.origin),
		routes: await readRoutes(values.routes, {
			org: values.org,
			package: values.package,
		}),
	})
	console.log(formatDepthTable(results))
	const over = overBudget(results)
	if (over.length === 0) return
	console.error(describeOverBudget(over))
	process.exitCode = 1
}

async function ssr(options: Options, argv: Array<string>) {
	const { values } = parseArgs({
		args: argv,
		options: {
			org: { type: 'string' },
			package: { type: 'string' },
			routes: { type: 'string', default: path.join(here, 'routes.txt') },
			out: { type: 'string' },
			trace: { type: 'string' },
		},
	})
	const cookie = await readCookie(options.cookieFile, options.origin)
	const routes = await readRoutes(values.routes, {
		org: values.org,
		package: values.package,
	})
	const results: Record<string, RouteMeasurement> = {}
	await dumpProbe(options.origin)
	for (const route of routes) {
		let status = 0
		let ttfbMs = 0
		// The third request is the measured one: the first two warm module
		// initialization and any lazily created rows.
		for (let attempt = 0; attempt < 3; attempt++) {
			const started = performance.now()
			const response = await fetch(options.origin + route.path, {
				headers: route.anonymous ? {} : { cookie },
				redirect: 'manual',
			})
			ttfbMs = performance.now() - started
			status = response.status
			await response.arrayBuffer()
		}
		// Work that outlives the response still belongs to the request.
		await new Promise((done) => setTimeout(done, 150))
		const record = (await dumpProbe(options.origin))
			.filter((entry) => entry.url === options.origin + route.path)
			.at(-1)
		const key = `${route.anonymous ? '!' : ''}${route.path}`
		const result = measureRoute(status, ttfbMs, record?.events ?? [])
		results[key] = result
		const repeats = Object.values(result.duplicates).reduce(
			(sum, count) => sum + count - 1,
			0,
		)
		console.log(
			`${status} ${key.padEnd(52)} ttfb=${String(result.ttfbMs).padStart(4)}ms d1=${String(result.d1).padStart(3)} depth=${String(result.depth).padStart(3)} repeats=${repeats} other=${JSON.stringify(result.other)}`,
		)
	}
	const all = Object.values(results)
	console.log(
		`TOTAL routes=${all.length} d1=${all.reduce((n, r) => n + r.d1, 0)} depth=${all.reduce((n, r) => n + r.depth, 0)}`,
	)
	if (values.trace) {
		const traced = results[values.trace]
		if (!traced) throw new Error(`--trace ${values.trace} was not measured`)
		for (const event of traced.events) {
			console.log(
				`  +${event.at}ms ${event.ms}ms ${event.binding} ${event.op} ${event.detail?.slice(0, 80) ?? ''}\n      ${event.stack?.split(' < ').slice(0, 4).join(' < ') ?? ''}`,
			)
		}
	}
	if (values.out) await writeFile(values.out, JSON.stringify(results, null, 1))
}

async function compare(argv: Array<string>) {
	const [before, after] = argv
	if (!before || !after) throw new Error(usage)
	console.log(
		formatComparison(
			JSON.parse(await readFile(before, 'utf8')),
			JSON.parse(await readFile(after, 'utf8')),
		),
	)
}

export function requestLabel(url: URL) {
	const prefix = '/_serverFn/'
	if (!url.pathname.startsWith(prefix)) return url.pathname
	try {
		const id = JSON.parse(
			Buffer.from(url.pathname.slice(prefix.length), 'base64url').toString(),
		) as { file?: string; export?: string }
		const file = String(id.file).split('/').pop()?.split('?')[0]
		return `fn:${file}#${id.export}`
	} catch {
		return url.pathname.slice(0, 60)
	}
}

async function nav(options: Options, argv: Array<string>) {
	const { values, positionals: paths } = parseArgs({
		args: argv,
		allowPositionals: true,
		options: {
			viewport: { type: 'string', default: 'all' },
			ready: { type: 'string' },
			height: { type: 'string' },
			'click-immediately': { type: 'boolean' },
		},
	})
	if (paths.length < 2) throw new Error(usage)
	if (!['all', 'desktop', 'mobile'].includes(values.viewport ?? 'all')) {
		throw new Error('--viewport must be all, desktop, or mobile.')
	}
	const height = values.height === undefined ? undefined : Number(values.height)
	if (height !== undefined && (!Number.isSafeInteger(height) || height < 1)) {
		throw new Error('--height must be a positive integer.')
	}
	const { chromium } = await import('playwright')
	const browser = await chromium.launch()
	try {
		for (const viewport of [
			{ name: 'desktop', width: 1440, height: 3000 },
			{ name: 'mobile', width: 390, height: 5000 },
		].filter(
			(viewport) =>
				values.viewport === 'all' || values.viewport === viewport.name,
		)) {
			const context = await browser.newContext({
				viewport: { width: viewport.width, height: height ?? viewport.height },
			})
			await context.addCookies(
				playwrightCookiesFromHeader(
					await readCookie(options.cookieFile, options.origin),
					options.origin,
				),
			)
			const page = await context.newPage()
			await page.addInitScript(() => {
				type WindowWithShifts = Window & {
					__appPerfNavShifts?: Array<NavigationShift>
					__appPerfLongTasks?: Array<{ start: number; duration: number }>
				}
				const observed = window as WindowWithShifts
				observed.__appPerfNavShifts = []
				if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
					const tasks: Array<{ start: number; duration: number }> = []
					observed.__appPerfLongTasks = tasks
					new PerformanceObserver((list) => {
						for (const entry of list.getEntries()) {
							tasks.push({
								start: performance.timeOrigin + entry.startTime,
								duration: entry.duration,
							})
						}
					}).observe({ type: 'longtask', buffered: true })
				}
				const describe = (node: Node | null) => {
					if (!(node instanceof Element)) return null
					const identifier = node.id ? `#${node.id}` : ''
					const classes = Array.from(node.classList)
						.slice(0, 3)
						.map((name) => `.${name}`)
						.join('')
					return `${node.tagName.toLowerCase()}${identifier}${classes} :: ${(node.textContent ?? '').trim().slice(0, 50)}`
				}
				new PerformanceObserver((list) => {
					for (const entry of list.getEntries()) {
						const shift = entry as unknown as LayoutShiftEntry & {
							sources?: Array<{
								node: Node | null
								previousRect: DOMRectReadOnly
								currentRect: DOMRectReadOnly
							}>
						}
						if (!shift.hadRecentInput) {
							observed.__appPerfNavShifts?.push({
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
								})),
							})
						}
					}
				}).observe({ type: 'layout-shift', buffered: true })
			})
			let requests: Array<{
				at: number
				label: string
				request: BrowserRequest
			}> = []
			const responses = new WeakMap<
				BrowserRequest,
				{ status: number; serverTiming?: string }
			>()
			page.on('request', (request) => {
				if (!['fetch', 'xhr', 'script'].includes(request.resourceType())) return
				requests.push({
					at: Date.now(),
					label: `${request.method()} ${requestLabel(new URL(request.url()))}`,
					request,
				})
			})
			page.on('response', (response) => {
				const request = response.request()
				const url = new URL(request.url())
				if (
					url.origin !== options.origin ||
					!url.pathname.startsWith('/_serverFn/')
				)
					return
				responses.set(request, {
					status: response.status(),
					serverTiming: response.headers()['server-timing'],
				})
			})
			let unsettled = false
			const settle = async () => {
				for (let seen = -1; seen !== requests.length;) {
					seen = requests.length
					await page.waitForTimeout(300)
					await page
						.waitForLoadState('networkidle', { timeout: 5000 })
						.catch(() => {
							unsettled = true
						})
				}
			}
			await page.goto(options.origin + paths[0])
			await page
				.locator('html[data-hydrated="true"]')
				.waitFor({ state: 'attached' })
			await settle()
			const steps = []
			for (const target of paths.slice(1)) {
				let link = page.locator(`a[href="${target}"]:visible`).first()
				if (!(await link.count())) {
					const mobileMenu = page.locator('[data-account-navigation] > details')
					if (
						viewport.name === 'mobile' &&
						(await mobileMenu.count()) &&
						!(await mobileMenu
							.first()
							.evaluate((element) => element.hasAttribute('open')))
					) {
						await mobileMenu.locator('summary').click()
						await page.waitForTimeout(50)
						link = page.locator(`a[href="${target}"]:visible`).first()
					}
				}
				if (!(await link.count())) {
					steps.push({
						path: target,
						error: 'no link to this path on the page',
					})
					continue
				}
				requests = []
				if (!values['click-immediately']) {
					await link.hover()
					await page.waitForTimeout(600)
					await settle()
				}
				const hoverRequests = requests
				const onHover = hoverRequests.map((request) => request.label)
				requests = []
				await page.evaluate(() => {
					const observed = window as Window & {
						__appPerfNavShifts?: Array<NavigationShift>
						__appPerfClickAt?: number
					}
					observed.__appPerfNavShifts = []
					delete observed.__appPerfClickAt
					window.addEventListener(
						'click',
						(event) => {
							observed.__appPerfClickAt =
								performance.timeOrigin + event.timeStamp
						},
						{ capture: true, once: true },
					)
				})
				const clickCommandAt = Date.now()
				await link.click()
				const destination = new URL(target, options.origin)
				await page.waitForURL(
					(url) =>
						url.pathname === destination.pathname &&
						url.search === destination.search,
					{ timeout: 15_000 },
				)
				const urlObservedAt = Date.now()
				const readyObservedAt =
					values.ready && target === paths.at(-1)
						? await page
								.locator(values.ready)
								.first()
								.waitFor({ state: 'visible', timeout: 15_000 })
								.then(
									() => Date.now(),
									(error: unknown) => {
										if (
											!(error instanceof Error) ||
											error.name !== 'TimeoutError'
										)
											throw error
										return null
									},
								)
						: undefined
				await settle()
				await page.waitForTimeout(5000)
				const { shifts, browserClickAt, longTasks } = await page.evaluate(
					() => {
						const observed = window as Window & {
							__appPerfNavShifts?: Array<NavigationShift>
							__appPerfClickAt?: number
							__appPerfLongTasks?: Array<{ start: number; duration: number }>
						}
						return {
							shifts: observed.__appPerfNavShifts ?? [],
							browserClickAt: observed.__appPerfClickAt,
							longTasks: observed.__appPerfLongTasks ?? [],
						}
					},
				)
				const clickedAt = browserClickAt ?? clickCommandAt
				const clickToUrlMs = Math.round(urlObservedAt - clickedAt)
				const observedUntil = readyObservedAt ?? urlObservedAt
				const clickToReadyMs =
					typeof readyObservedAt === 'number'
						? Math.round(readyObservedAt - clickedAt)
						: readyObservedAt
				const moved = [
					...new Set(
						shifts.flatMap((shift) =>
							shift.sources.map(
								(source) =>
									`${source.node ?? 'unknown'} ${source.from.join(',')} → ${source.to.join(',')}`,
							),
						),
					),
				]
				const scripts = [...hoverRequests, ...requests].flatMap(
					({ request }) => {
						if (request.resourceType() !== 'script') return []
						const { startTime, responseEnd } = request.timing()
						if (startTime <= 0 || responseEnd < 0) return []
						return [
							{
								path: new URL(request.url()).pathname,
								start: startTime,
								end: startTime + responseEnd,
							},
						]
					},
				)
				steps.push({
					path: target,
					onHover,
					clickClock: browserClickAt === undefined ? 'automation' : 'browser',
					automationToClickMs:
						browserClickAt === undefined
							? null
							: Math.round(browserClickAt - clickCommandAt),
					clickToUrlMs,
					clickToReadyMs,
					clientWork: {
						scripts: scripts
							.filter(
								({ start, end }) => start <= observedUntil && end >= clickedAt,
							)
							.map(({ path, start, end }) => ({
								path,
								startMs: Math.round(start - clickedAt),
								endMs: Math.round(end - clickedAt),
							})),
						longTasks: longTasks
							.filter(
								({ start, duration }) =>
									start <= observedUntil && start + duration >= clickedAt,
							)
							.map(({ start, duration }) => ({
								startMs: Math.round(start - clickedAt),
								durationMs: Math.round(duration),
							})),
					},
					cls: Number(sessionWindowMaxCls(shifts).toFixed(4)),
					moved,
					onClick: requests.map(
						(request) =>
							`+${Math.round(request.at - clickedAt)}ms ${request.label}`,
					),
					serverRequests: [
						...hoverRequests.map((entry) => ({ ...entry, phase: 'hover' })),
						...requests.map((entry) => ({ ...entry, phase: 'click' })),
					].flatMap(({ request, label, phase }) => {
						const response = responses.get(request)
						if (!response) return []
						const { startTime, requestStart, responseStart, responseEnd } =
							request.timing()
						const fromClick = (offset: number) =>
							startTime > 0 && offset >= 0
								? Math.round(startTime + offset - clickedAt)
								: null
						return [
							{
								phase,
								request: label,
								...response,
								requestStartFromClickMs: fromClick(requestStart),
								firstByteFromClickMs: fromClick(responseStart),
								responseEndFromClickMs: fromClick(responseEnd),
								waitMs:
									requestStart >= 0 && responseStart >= requestStart
										? Math.round(responseStart - requestStart)
										: null,
								downloadMs:
									responseStart >= 0 && responseEnd >= responseStart
										? Math.round(responseEnd - responseStart)
										: null,
							},
						]
					}),
				})
			}
			console.log(JSON.stringify({ viewport: viewport.name, steps }, null, 1))
			if (unsettled) {
				console.warn(
					'The page never went network-idle within 5 s at least once; request lists may be incomplete.',
				)
			}
			await context.close()
		}
	} finally {
		await browser.close()
	}
}

async function bundle(argv: Array<string>) {
	const { values, positionals } = parseArgs({
		args: argv,
		allowPositionals: true,
		options: {
			assets: { type: 'string', default: 'dist/client/assets' },
			'max-entry-kb': { type: 'string' },
		},
	})
	const sources = new Map<string, string>()
	for (const name of await readdir(values.assets)) {
		if (!name.endsWith('.js')) continue
		sources.set(name, await readFile(path.join(values.assets, name), 'utf8'))
	}
	const graph = buildChunkGraph(sources)
	const entry = [...sources]
		.filter(([name]) => name.startsWith('index-'))
		.sort((a, b) => b[1].length - a[1].length)[0]?.[0]
	if (!entry)
		throw new Error(
			`No index-*.js entry in ${values.assets}. Run npm run build.`,
		)
	const kb = (bytes: number) => (bytes / 1024).toFixed(1).padStart(7)
	const largest = (chunks: Iterable<string>, count: number) =>
		[...chunks]
			.sort((a, b) => graph.get(b)!.gzipBytes - graph.get(a)!.gzipBytes)
			.slice(0, count)
			.map((name) => `  ${kb(graph.get(name)!.gzipBytes)}  ${name}`)
			.join('\n')
	const base = staticClosure(graph, [entry])
	const entryKb = gzipBytes(graph, base) / 1024
	console.log(
		`Every page: ${base.size} chunks, ${entryKb.toFixed(0)} KB gzip (entry ${entry})\n${largest(base, 12)}`,
	)
	for (const part of positionals) {
		for (const name of [...sources.keys()].filter((file) =>
			file.includes(part),
		)) {
			const added = new Set(
				[...staticClosure(graph, [name])].filter((file) => !base.has(file)),
			)
			console.log(
				`\n${name}: +${added.size} chunks, +${(gzipBytes(graph, added) / 1024).toFixed(0)} KB gzip\n${largest(added, 8)}`,
			)
		}
	}
	const max = Number(values['max-entry-kb'])
	if (max && entryKb > max) {
		console.error(
			`Every-page download is ${entryKb.toFixed(0)} KB gzip, over ${max} KB.`,
		)
		process.exitCode = 1
	}
}

async function reload(options: Options, argv: Array<string>) {
	const { values, positionals } = parseArgs({
		args: argv,
		allowPositionals: true,
		options: {
			ready: { type: 'string' },
			samples: { type: 'string', default: '5' },
		},
	})
	const [route] = positionals
	const ready = values.ready
	const samples = Number(values.samples)
	if (
		positionals.length !== 1 ||
		!route ||
		!ready ||
		!Number.isSafeInteger(samples) ||
		samples < 1
	)
		throw new Error(usage)

	const { chromium } = await import('playwright')
	const browser = await chromium.launch()
	try {
		const context = await browser.newContext({
			viewport: { width: 1440, height: 900 },
		})
		await context.addCookies(
			playwrightCookiesFromHeader(
				await readCookie(options.cookieFile, options.origin),
				options.origin,
			),
		)
		const page = await context.newPage()
		const client = await context.newCDPSession(page)
		await client.send('Network.enable')
		await client.send('Network.setCacheDisabled', { cacheDisabled: true })
		const destination = new URL(route, options.origin).href
		await page.goto(destination, { waitUntil: 'domcontentloaded' })
		const results = []
		for (let sample = 0; sample < samples; sample++) {
			const response = await page.reload({ waitUntil: 'commit' })
			if (!response?.ok() || page.url() !== destination)
				throw new Error(
					`Reload did not reach ${destination}: ${response?.status()} ${page.url()}`,
				)
			await page.locator(ready).first().waitFor({ state: 'visible' })
			results.push(
				await page.evaluate(() => {
					const readyMs = performance.now()
					const [navigation] = performance.getEntriesByType(
						'navigation',
					) as Array<PerformanceNavigationTiming>
					if (!navigation) throw new Error('No document navigation recorded')
					return {
						readyMs: Math.round(readyMs),
						firstByteMs: Math.round(navigation.responseStart),
						documentEndMs: Math.round(navigation.responseEnd),
						firstContentfulPaintMs: (() => {
							const [paint] = performance.getEntriesByName(
								'first-contentful-paint',
								'paint',
							)
							return paint ? Math.round(paint.startTime) : null
						})(),
						serverTiming: navigation.serverTiming.map(({ name, duration }) => ({
							name,
							duration,
						})),
					}
				}),
			)
			await page.waitForLoadState('load')
		}
		console.log(JSON.stringify({ route, ready, results }, null, 2))
	} finally {
		await browser.close()
	}
}

export async function main(argv = process.argv.slice(2)) {
	const { values, positionals, tokens } = parseArgs({
		args: argv,
		allowPositionals: true,
		strict: false,
		tokens: true,
		options: {
			origin: { type: 'string', default: 'http://localhost:3742' },
			'cookie-file': { type: 'string', default: '.tmp/control-kody-cookie' },
		},
	})
	const [command] = positionals
	const options = {
		origin: String(values.origin).replace(/\/$/, ''),
		cookieFile: String(values['cookie-file']),
	}
	// Everything except the command and the common options goes to it.
	const common = new Set(['origin', 'cookie-file'])
	const rest: Array<string> = []
	let seenCommand = false
	for (const token of tokens) {
		if (token.kind === 'positional' && !seenCommand) {
			seenCommand = true
		} else if (token.kind === 'positional') {
			rest.push(token.value)
		} else if (token.kind === 'option' && !common.has(token.name)) {
			if (token.inlineValue) rest.push(`${token.rawName}=${token.value}`)
			else
				rest.push(
					token.rawName,
					...(token.value === undefined ? [] : [token.value]),
				)
		}
	}
	if (command === 'ssr') return ssr(options, rest)
	if (command === 'cls') {
		const { runCls } = await import('./cls.ts')
		const { failed } = await runCls(rest, {
			origin: options.origin,
			readCookie: () => readCookie(options.cookieFile, options.origin),
			requestLabel,
		})
		if (failed) process.exitCode = 1
		return
	}
	if (command === 'compare') return compare(rest)
	if (command === 'nav') return nav(options, rest)
	if (command === 'reload') return reload(options, rest)
	if (command === 'payload') {
		const { runPayload } = await import('./payload.ts')
		return runPayload(rest, {
			origin: options.origin,
			readCookie: () => readCookie(options.cookieFile, options.origin),
		})
	}
	if (command === 'bundle') return bundle(rest)
	if (command === 'budget') return budget(options, rest)
	console.log(usage)
	if (command && command !== 'help') process.exitCode = 1
}

if (isExecutedDirectly(import.meta.url)) await main()
