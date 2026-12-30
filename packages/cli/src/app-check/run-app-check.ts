/**
 * `kody app check`: start the package's `kody dev serve` preview, render it in
 * a cached Playwright Chromium at desktop and mobile sizes in light and dark,
 * run axe-core and Lighthouse against it, collect console errors from the
 * browser and the dev server, and write `app-check.md` plus `app-check.json`.
 *
 * Quality findings are reported as pass or fail in those files. The command
 * only fails for real problems: the preview or browser could not start, or the
 * preview is serving its build-error page instead of the app.
 */

import { observeVariants } from './browser-analysis.js'
import { scanSources } from './source-analysis.js'
import { newSuggestions, orderSuggestions } from './suggestions.js'
import type { Browser } from 'playwright'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { devEventServerError, type DevEvent } from '../dev/dev-events.js'
import {
	devStatusPath,
	findRunningDevServer,
	type DevServerError,
	type DevServerStatus,
} from '../dev/dev-registry.js'
import {
	localKodyStateDir,
	localKodyStateDirEnvVar,
} from '../dev/local-kody.js'
import { loadPackageManifest } from '../package-manifest.js'
import { StructuredCliError } from '../structured-error.js'
import type { KodyTarget } from '../target.js'
import {
	loadAppCheckTools,
	type AppCheckTools,
	type PlaywrightBrowser,
	type PlaywrightPage,
} from './browser-tools.js'
import {
	buildAppCheckReport,
	formatAppCheckMarkdown,
	lighthouseCategories,
	type AppCheckColorScheme,
	type AppCheckConsoleEntry,
	type AppCheckLighthouse,
	type AppCheckReport,
	type AppCheckScreenshot,
	type AppCheckVariantAxe,
	type AppCheckViewport,
	type AxeViolation,
	type LighthouseCategory,
} from './report.js'

type AppCheckIo = {
	stdout: (text: string) => void
	stderr: (text: string) => void
}

const viewports: Record<
	AppCheckViewport,
	{
		viewport: { width: number; height: number }
		deviceScaleFactor: number
		isMobile: boolean
		hasTouch: boolean
	}
> = {
	desktop: {
		viewport: { width: 1280, height: 800 },
		deviceScaleFactor: 1,
		isMobile: false,
		hasTouch: false,
	},
	mobile: {
		viewport: { width: 390, height: 844 },
		deviceScaleFactor: 2,
		isMobile: true,
		hasTouch: true,
	},
}

const colorSchemes: ReadonlyArray<AppCheckColorScheme> = ['light', 'dark']
const previewReadyTimeoutMs = 180_000
const pageTimeoutMs = 30_000

/** Default report directory, inside the package and ignored by git. */
function defaultAppCheckOutputDir(packageRoot: string): string {
	return join(packageRoot, '.kody', 'app-check')
}

export async function runAppCheck(input: {
	/** Package directory (defaults to the current directory). */
	packageDir?: string
	guide?: (name: string, appId: string) => Promise<string | undefined>
	outputDir?: string
	target: KodyTarget
	org?: string
	json?: boolean
	io: AppCheckIo
	env?: NodeJS.ProcessEnv
}): Promise<number> {
	const manifest = await loadPackageManifest(
		resolve(input.packageDir ?? process.cwd()),
	)
	if (!manifest.app) {
		throw new StructuredCliError({
			code: 'dev_surface_missing',
			message: `${manifest.name} has no kody.app.entry, so there is no app to check.`,
			where: manifest.root,
			fix: 'Set `"kody": { "app": { "entry": "./app/router.ts" } }` in package.json, then run `kody app check` again.',
		})
	}
	const outputDir = resolve(
		input.outputDir ?? defaultAppCheckOutputDir(manifest.root),
	)
	const ownsOutputDir = input.outputDir === undefined
	const status = (message: string) => input.io.stderr(`${message}\n`)
	const consoleEntries: Array<AppCheckConsoleEntry> = []
	const onServerError = (message: string) =>
		consoleEntries.push({ source: 'server', message })
	const running = await findRunningDevServer({
		root: manifest.root,
		target: input.target,
		appId: manifest.appId ?? 'default',
	})
	let preview: DevPreview
	const attach =
		running &&
		(running.registration.org === input.org ||
			(input.target === 'mock' && input.org === undefined))
	if (attach) {
		status(
			`kody app check: using the running kody dev preview for ${manifest.name} (pid ${running.registration.pid})…`,
		)
		preview = attachDevPreview({
			origin: running.registration.origin,
			status: running.status,
			onServerError,
			onStatus: status,
		})
	} else {
		status(
			`kody app check: starting the kody dev preview for ${manifest.name}…`,
		)
		preview = await startDevPreview({
			packageRoot: manifest.root,
			target: input.target,
			...(input.org ? { org: input.org } : {}),
			...(input.env ? { env: input.env } : {}),
			onServerError,
		})
	}
	let report: AppCheckReport
	const advisory = newSuggestions()
	try {
		const assertAppBuilds = (servedErrorPage = false) =>
			assertPreviewServesApp({
				preview,
				packageName: manifest.name,
				packageRoot: manifest.root,
				servedErrorPage,
			})
		await assertAppBuilds()
		const tools = await loadAppCheckTools({
			...(input.env ? { env: input.env } : {}),
			onStatus: status,
		})
		await mkdir(outputDir, { recursive: true })
		if (ownsOutputDir) await writeFile(join(outputDir, '.gitignore'), '*\n')
		status(`kody app check: rendering ${preview.url}…`)
		const browser = await launchBrowser(tools)
		let screenshots: Array<AppCheckScreenshot>
		let axe: Array<AppCheckVariantAxe>
		try {
			;({ screenshots, axe } = await renderVariants({
				browser,
				tools,
				url: preview.url,
				outputDir,
				consoleEntries,
				onStatus: status,
				onBuildErrorPage: () => assertAppBuilds(true),
			}))
			status('kody app check: running Lighthouse…')
			const lighthouse = await runLighthouse({ tools, url: preview.url })
			await assertAppBuilds()
			await preview.collectServerErrors()
			report = buildAppCheckReport({
				package: { name: manifest.name, root: manifest.root },
				url: preview.url,
				target: input.target,
				checkedAt: new Date().toISOString(),
				outputDir,
				screenshots,
				axe,
				lighthouse,
				consoleEntries: [...consoleEntries],
			})

			// Mock interactions can write state or log server errors. Finish all
			// pass/fail checks before exploring the page.
			await observeVariants(
				browser as unknown as Browser,
				viewports,
				preview.url,
				manifest.root,
				input.target === 'mock' && !attach,
				advisory,
			).catch(() => advisory.coverage.notRun.push('Browser suggestions'))
		} finally {
			await browser
				.close()
				.catch((error: unknown) =>
					status(
						`kody app check: could not close the browser (${errorText(error)}).`,
					),
				)
		}
		await scanSources(manifest.root, tools.parser, advisory).catch(() =>
			advisory.coverage.notRun.push('Source analysis'),
		)
		orderSuggestions(advisory)
		Object.assign(report, advisory)
	} finally {
		await preview.close()
	}

	// Older workers, offline checks and read-only callers can still report quality.
	report.appGuide = await input
		.guide?.(manifest.name, manifest.appId ?? 'default')
		.catch(() => undefined)
	const markdownPath = join(outputDir, 'app-check.md')
	const jsonPath = join(outputDir, 'app-check.json')
	await writeFile(markdownPath, formatAppCheckMarkdown(report))
	await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`)
	if (input.json) {
		input.io.stdout(
			`${JSON.stringify({
				result: report.result,
				summary: report.summary,
				suggestions: report.suggestions,
				coverage: report.coverage,
				appGuide: report.appGuide,
				markdown: markdownPath,
				json: jsonPath,
			})}\n`,
		)
	} else {
		input.io.stdout(
			`${report.summary}\n${report.appGuide ?? ''}\nhttps://kody.codes/docs/agent-wiki-building-apps.md\nReport: ${markdownPath}\nFull results: ${jsonPath}\n`,
		)
	}
	return 0
}

async function freePort(): Promise<number> {
	return await new Promise((resolvePort, reject) => {
		const server = createServer()
		server.once('error', reject)
		server.listen(0, '127.0.0.1', () => {
			const address = server.address()
			const port = typeof address === 'object' && address ? address.port : 0
			server.close(() => resolvePort(port))
		})
	})
}

type DevPreview = {
	url: string
	/** The preview's `kody dev` status endpoint. */
	statusUrl: string
	/** Record server errors that happened during the check, before the report. */
	collectServerErrors: () => Promise<void>
	close: () => Promise<void>
}

/**
 * Render a `kody dev` that is already running for this package instead of
 * starting a second stack. Its server errors stream to that terminal, so the
 * check reads the ones its status recorded while the check ran.
 */
function attachDevPreview(input: {
	origin: string
	status: DevServerStatus
	onServerError: (message: string) => void
	onStatus: (message: string) => void
}): DevPreview {
	const seenSeq = lastSeq(input.status.serverErrors ?? [])
	const statusUrl = new URL(devStatusPath, input.origin).href
	return {
		url: input.status.url,
		statusUrl,
		async collectServerErrors() {
			const status = await readDevStatus(statusUrl)
			if (!status?.serverErrors) {
				input.onStatus(
					'kody app check: could not read server errors from the running kody dev, so the report lists browser errors only. Restart kody dev with this CLI version to include them.',
				)
				return
			}
			const fresh = status.serverErrors.filter((error) => error.seq > seenSeq)
			if (fresh[0] && fresh[0].seq > seenSeq + 1) {
				input.onStatus(
					`kody app check: the running kody dev logged more server errors than it keeps, so the report lists the latest ${fresh.length}.`,
				)
			}
			for (const error of fresh) input.onServerError(error.message)
		},
		async close() {},
	}
}

function lastSeq(errors: Array<DevServerError>): number {
	return errors.at(-1)?.seq ?? 0
}

async function readDevStatus(
	statusUrl: string,
): Promise<DevServerStatus | null> {
	return await fetch(statusUrl, { signal: AbortSignal.timeout(5_000) })
		.then((response) =>
			response.ok ? (response.json() as Promise<DevServerStatus>) : null,
		)
		.catch(() => null)
}

/**
 * While its build is broken, `kody dev` serves a build-error page in place of
 * the app. Auditing that page would report its findings as the app's, so the
 * check stops with the build error instead.
 */
async function assertPreviewServesApp(input: {
	preview: DevPreview
	packageName: string
	packageRoot: string
	/** A rendered page came back as the build-error page. */
	servedErrorPage: boolean
}): Promise<void> {
	const status = await readDevStatus(input.preview.statusUrl)
	if (status?.state !== 'build_error' && !input.servedErrorPage) return
	const buildError =
		status?.lastError?.kind === 'build' ? status.lastError : null
	const detail = buildError
		? `\n${buildError.message.trim().split('\n').slice(0, 12).join('\n')}`
		: ''
	throw new StructuredCliError({
		code: 'app_check_build_error',
		message: `kody dev could not build ${input.packageName}, so the preview at ${input.preview.url} serves its build-error page instead of the app. kody app check did not audit it.${detail}`,
		where: buildError?.file
			? resolve(input.packageRoot, buildError.file)
			: input.packageRoot,
		fix: `Fix the build error (open ${input.preview.url} or see the kody dev output for all of it), then run \`kody app check\` again.`,
	})
}

/**
 * Run this same CLI's `kody dev serve` on a free port, so the check renders
 * exactly the preview `kody dev` serves. Its NDJSON events carry server-side
 * errors into the report.
 */
async function startDevPreview(input: {
	packageRoot: string
	target: KodyTarget
	org?: string
	env?: NodeJS.ProcessEnv
	onServerError: (message: string) => void
}): Promise<DevPreview> {
	const cliEntry = process.argv[1]
	if (!cliEntry) {
		throw new StructuredCliError({
			code: 'app_check_preview_failed',
			message:
				'Could not find the running kody CLI entry to start the preview.',
			fix: 'Run `kody app check` through the `kody` command.',
		})
	}
	const port = await freePort()
	const child = spawn(
		process.execPath,
		[
			...process.execArgv,
			cliEntry,
			'dev',
			'serve',
			'--json',
			'--no-live-reload',
			'--port',
			String(port),
			'--target',
			input.target,
			...(input.org ? ['--org', input.org] : []),
		],
		{
			cwd: input.packageRoot,
			env: appCheckPreviewEnv(input.packageRoot, input.env ?? process.env),
			stdio: ['ignore', 'pipe', 'pipe'],
			windowsHide: true,
		},
	)
	let stderrTail = ''
	child.stderr?.on('data', (chunk: Buffer) => {
		stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-8_000)
	})
	const exitCodes: Partial<Record<NodeJS.Signals, number>> = {
		SIGINT: 130,
		SIGTERM: 143,
		SIGHUP: 129,
	}
	const onSignal = (signal: NodeJS.Signals) => {
		void stopChild(child).finally(() => process.exit(exitCodes[signal] ?? 1))
	}
	for (const signal of Object.keys(exitCodes) as Array<NodeJS.Signals>) {
		process.once(signal, onSignal)
	}
	const close = async () => {
		for (const signal of Object.keys(exitCodes) as Array<NodeJS.Signals>) {
			process.off(signal, onSignal)
		}
		await stopChild(child)
	}
	const ready = new Promise<{ url: string; statusUrl: string }>(
		(resolveReady, reject) => {
			const timer = setTimeout(() => {
				reject(
					previewFailedError(
						`it was not ready after ${previewReadyTimeoutMs / 1000}s`,
						stderrTail,
					),
				)
			}, previewReadyTimeoutMs)
			child.once('error', (error) => {
				clearTimeout(timer)
				reject(previewFailedError(error.message, stderrTail))
			})
			child.once('exit', (code) => {
				clearTimeout(timer)
				reject(
					previewFailedError(`kody dev exited with code ${code}`, stderrTail),
				)
			})
			const lines = createInterface({ input: child.stdout! })
			lines.on('line', (line) => {
				let event: DevEvent | { type: 'ready'; url: string; statusUrl: string }
				try {
					event = JSON.parse(line) as typeof event
				} catch {
					return
				}
				if (event.type === 'ready') {
					clearTimeout(timer)
					resolveReady({ url: event.url, statusUrl: event.statusUrl })
					return
				}
				const message = devEventServerError(event)
				if (message) input.onServerError(message)
			})
		},
	)
	try {
		return {
			...(await ready),
			collectServerErrors: async () => {},
			close,
		}
	} catch (error) {
		await close()
		throw error
	}
}

/**
 * The check's own local Kody state, so its stack never reuses the ports a
 * `kody dev` started later (or with `--port`) holds for the same package.
 */
function appCheckPreviewEnv(
	packageRoot: string,
	env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
	return {
		...env,
		[localKodyStateDirEnvVar]: `${localKodyStateDir(packageRoot, env)}-app-check`,
	}
}

function previewFailedError(
	reason: string,
	stderr: string,
): StructuredCliError {
	const tail = stderr.trim().split('\n').slice(-5).join('\n')
	return new StructuredCliError({
		code: 'app_check_preview_failed',
		message: `The kody dev preview did not start (${reason}).${tail ? `\n${tail}` : ''}`,
		fix: 'Run `kody dev` in the package to see the full error, fix it, then run `kody app check` again.',
	})
}

async function stopChild(child: ChildProcess): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) return
	const exited = new Promise<void>((resolveExit) =>
		child.once('exit', () => resolveExit()),
	)
	child.kill('SIGTERM')
	const timer = setTimeout(() => child.kill('SIGKILL'), 10_000)
	await exited
	clearTimeout(timer)
}

async function launchBrowser(tools: AppCheckTools): Promise<PlaywrightBrowser> {
	try {
		return await tools.chromium.launch({ headless: true, channel: 'chromium' })
	} catch (error) {
		throw new StructuredCliError({
			code: 'browser_launch_failed',
			message: `Could not launch Playwright Chromium (${error instanceof Error ? firstLine(error.message) : String(error)}).`,
			where: tools.chromium.executablePath(),
			fix: 'On Linux, install the browser system libraries with `npx playwright install-deps chromium`, then run `kody app check` again.',
		})
	}
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error)
}

function firstLine(text: string): string {
	return text.split('\n')[0]?.trim() ?? ''
}

async function renderVariants(input: {
	browser: PlaywrightBrowser
	tools: AppCheckTools
	url: string
	outputDir: string
	consoleEntries: Array<AppCheckConsoleEntry>
	onStatus: (message: string) => void
	/** Throws: a variant rendered the `kody dev` build-error page. */
	onBuildErrorPage: () => Promise<void>
}): Promise<{
	screenshots: Array<AppCheckScreenshot>
	axe: Array<AppCheckVariantAxe>
}> {
	const screenshots: Array<AppCheckScreenshot> = []
	const axe: Array<AppCheckVariantAxe> = []
	for (const viewport of ['desktop', 'mobile'] as const) {
		for (const colorScheme of colorSchemes) {
			const context = await input.browser.newContext({
				...viewports[viewport],
				colorScheme,
			})
			try {
				const page = await context.newPage()
				page.on('console', (message: never) => {
					const msg = message as {
						type: () => string
						text: () => string
						location: () => { url?: string }
					}
					if (msg.type() !== 'error') return
					const url = msg.location().url
					input.consoleEntries.push({
						source: 'browser',
						message: msg.text(),
						viewport,
						colorScheme,
						...(url ? { url } : {}),
					})
				})
				page.on('pageerror', (error: never) => {
					const err = error as Error
					input.consoleEntries.push({
						source: 'page',
						message: err.message || String(err),
						viewport,
						colorScheme,
					})
				})
				const variant = `${viewport} ${colorScheme}`
				const response = await page
					.goto(input.url, { waitUntil: 'load', timeout: pageTimeoutMs })
					.catch((error: unknown) => {
						input.consoleEntries.push({
							source: 'page',
							message: `Page did not finish loading: ${firstLine(errorText(error))}`,
							viewport,
							colorScheme,
						})
						return null
					})
				if (response?.headers()['x-kody-dev-error'] === 'build') {
					await input.onBuildErrorPage()
				}
				await page
					.waitForLoadState('networkidle', { timeout: 5_000 })
					.catch(() =>
						input.onStatus(
							`kody app check: ${variant} still had network activity after 5s; capturing it as is.`,
						),
					)
				const path = join(input.outputDir, `${viewport}-${colorScheme}.png`)
				await page.screenshot({ path, fullPage: true })
				screenshots.push({
					viewport,
					colorScheme,
					path,
					status: response ? response.status() : null,
				})
				axe.push({
					viewport,
					colorScheme,
					...(await runAxe(page, input.tools.axeSource)),
				})
			} finally {
				await context
					.close()
					.catch((error: unknown) =>
						input.onStatus(
							`kody app check: could not close the ${viewport} ${colorScheme} page (${errorText(error)}).`,
						),
					)
			}
		}
	}
	return { screenshots, axe }
}

/**
 * Evaluate axe through Playwright rather than adding a script tag: the page's
 * Content-Security-Policy governs script tags (a nonce policy blocks them), but
 * not code the automation channel evaluates.
 */
export async function runAxe(
	page: PlaywrightPage,
	axeSource: string,
): Promise<{ violations: Array<AxeViolation>; error?: string }> {
	try {
		await page.evaluate(axeSource)
		const violations = await page.evaluate(async () => {
			const axe = (
				globalThis as unknown as {
					axe: { run: () => Promise<{ violations: Array<AxeViolation> }> }
				}
			).axe
			const result = await axe.run()
			return result.violations.map((violation) => ({
				id: violation.id,
				impact: violation.impact,
				help: violation.help,
				helpUrl: violation.helpUrl,
				description: violation.description,
				nodes: violation.nodes.map((node) => ({
					target: node.target.map(String),
					html: node.html,
					failureSummary: node.failureSummary,
				})),
			}))
		})
		return { violations }
	} catch (error) {
		return {
			violations: [],
			error: error instanceof Error ? error.message : String(error),
		}
	}
}

async function runLighthouse(input: {
	tools: AppCheckTools
	url: string
}): Promise<AppCheckLighthouse> {
	const empty = Object.fromEntries(
		lighthouseCategories.map((category) => [category, null]),
	) as Record<LighthouseCategory, number | null>
	let chrome: Awaited<ReturnType<AppCheckTools['launchChrome']>> | undefined
	try {
		chrome = await input.tools.launchChrome({
			chromePath: input.tools.chromium.executablePath(),
			chromeFlags: ['--headless=new', '--no-sandbox', '--disable-gpu'],
		})
		const result = await input.tools.lighthouse(input.url, {
			port: chrome.port,
			output: 'json',
			logLevel: 'error',
			onlyCategories: [...lighthouseCategories],
		})
		const lhr = result?.lhr
		if (!lhr) return { scores: empty, error: 'Lighthouse returned no result.' }
		const scores = { ...empty }
		for (const category of lighthouseCategories) {
			const score = lhr.categories[category]?.score
			scores[category] =
				typeof score === 'number' ? Math.round(score * 100) : null
		}
		return {
			scores,
			...(lhr.runtimeError?.message ? { error: lhr.runtimeError.message } : {}),
		}
	} catch (error) {
		return {
			scores: empty,
			error: error instanceof Error ? error.message : String(error),
		}
	} finally {
		await chrome?.kill()
	}
}
