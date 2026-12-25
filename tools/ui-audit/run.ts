/**
 * Repeatable UI audit: seeds a large local account, screenshots key routes in
 * light and dark at 1440 and 390 widths, runs layout checks in each page, and
 * compares findings to a committed baseline. See docs/contributing/ui-audit.md.
 */
import { spawnSync } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import {
	chromium,
	type Browser,
	type BrowserContext,
	type Page,
} from 'playwright'
import sharp from 'sharp'
import { readRoutes } from '../app-perf/round-trip-budget.ts'
import { playwrightCookiesFromHeader } from '../control-kody/browse.ts'
import { sessionForOrigin } from '../control-kody/session-cookie.ts'
import { mockupVariants } from '../mockup.ts'
import { isExecutedDirectly } from '../node-runtime.ts'
import { lockedCredentialId, scaleSeed } from '../seed-scale-data.ts'
import {
	buildBaseline,
	diffAgainstBaseline,
	findingFingerprint,
	type AuditBaseline,
} from './baseline.ts'
import { auditChecks, auditConfig } from './config.ts'
import {
	pageAuditScript,
	type PageAuditResult,
	type PageFinding,
} from './page-checks.ts'

const here = path.dirname(new URL(import.meta.url).pathname)
const repoRoot = path.resolve(here, '../..')
const baselineFile = path.join(here, 'baseline.json')

type Account = 'owner' | 'empty'

const accounts: Record<Account, { email: string; cookieFile: string }> = {
	owner: {
		email: scaleSeed.ownerEmail,
		cookieFile: path.join(repoRoot, '.tmp/control-kody-cookie'),
	},
	empty: {
		email: scaleSeed.emptyEmail,
		cookieFile: path.join(repoRoot, '.tmp/ui-audit-empty-cookie'),
	},
}

type AuditRoute = { account: Account; template: string; path: string }

type AuditFinding = PageFinding & {
	route: string
	path: string
	account: Account
	variant: string
	fingerprint: string
	screenshot: string
	crop: string | null
}

type Capture = {
	route: string
	path: string
	account: Account
	variant: string
	status: number | null
	screenshot: string
	scrollHeight: number
	findings: number
	error?: string
}

const routeValues = {
	org: 'jane',
	package: `jane/${scaleSeed.manyVisitorsPackage}`,
	pairPackage: `jane/${scaleSeed.pairPackage}`,
	team: scaleSeed.teamOrgSlug,
	credential: lockedCredentialId(),
	empty: scaleSeed.emptyUsername,
}

const templateValues = Object.fromEntries(
	Object.keys(routeValues).map((key) => [key, `{${key}}`]),
)

async function loadRoutes(): Promise<Array<AuditRoute>> {
	const appPerfFile = path.join(repoRoot, 'tools/app-perf/routes.txt')
	const auditFile = path.join(here, 'routes.txt')
	const routes: Array<AuditRoute> = []
	const perfPaths = await readRoutes(appPerfFile, routeValues)
	const perfTemplates = await readRoutes(appPerfFile, templateValues)
	perfPaths.forEach((route, index) => {
		if (route.anonymous) return
		routes.push({
			account: 'owner',
			template: perfTemplates[index]!.path,
			path: route.path,
		})
	})
	const auditPaths = await readRoutes(auditFile, routeValues)
	const auditTemplates = await readRoutes(auditFile, templateValues)
	auditPaths.forEach((route, index) => {
		const [account, routePath] = route.path.split(/\s+/)
		const [, template] = auditTemplates[index]!.path.split(/\s+/)
		if ((account !== 'owner' && account !== 'empty') || !routePath) {
			throw new Error(`Bad ui-audit route line: ${route.path}`)
		}
		routes.push({ account, template: template!, path: routePath })
	})
	return routes
}

function routeKey(route: { account: Account; template: string }) {
	return `${route.account} ${route.template}`
}

function slug(value: string) {
	return (
		value
			.replace(/[{}@]/g, '')
			.replace(/[^a-z0-9]+/gi, '-')
			.replace(/^-|-$/g, '')
			.toLowerCase() || 'root'
	)
}

function runTool(args: Array<string>) {
	const result = spawnSync(process.execPath, args, {
		cwd: repoRoot,
		stdio: 'inherit',
	})
	if (result.status !== 0) {
		throw new Error(`Command failed: node ${args.join(' ')}`)
	}
}

async function cookieHeaderFor(account: Account, origin: string) {
	const { email, cookieFile } = accounts[account]
	const read = async () =>
		sessionForOrigin(
			await readFile(cookieFile, 'utf8').catch(() => ''),
			origin,
			email,
		)?.cookieHeader ?? null
	let header = await read()
	if (header) {
		const response = await fetch(`${origin}/session`, {
			headers: { cookie: header },
		}).catch(() => null)
		const body = (await response?.json().catch(() => null)) as {
			session?: unknown
		} | null
		if (!body?.session) header = null
	}
	if (!header) {
		runTool([
			'tools/control-kody.ts',
			'login',
			'--origin',
			origin,
			'--email',
			email,
			'--password',
			scaleSeed.password,
			'--cookie-file',
			cookieFile,
		])
		header = await read()
	}
	if (!header) throw new Error(`Could not sign in as ${email}.`)
	return header
}

async function settle(page: Page) {
	await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {})
	await page.evaluate(() => document.fonts.ready).catch(() => {})
	await page.waitForTimeout(300)
}

async function writeCrops(
	screenshotFile: string,
	findings: Array<AuditFinding>,
	outDir: string,
	captureSlug: string,
) {
	const image = sharp(screenshotFile)
	const meta = await image.metadata()
	const width = meta.width ?? 0
	const height = meta.height ?? 0
	const pad = auditConfig.cropPaddingPx
	let index = 0
	for (const finding of findings) {
		if (index >= auditConfig.maxCropsPerCapture) break
		const left = Math.max(0, Math.floor(finding.rect.x - pad))
		const top = Math.max(0, Math.floor(finding.rect.y - pad))
		const right = Math.min(
			width,
			Math.ceil(finding.rect.x + finding.rect.width + pad),
		)
		const bottom = Math.min(
			height,
			Math.ceil(finding.rect.y + Math.min(finding.rect.height, 900) + pad),
		)
		if (right - left < 2 || bottom - top < 2) continue
		index += 1
		const crop = path.join(
			'crops',
			`${captureSlug}-${String(index).padStart(3, '0')}-${finding.check}.png`,
		)
		await sharp(screenshotFile)
			.extract({ left, top, width: right - left, height: bottom - top })
			.toFile(path.join(outDir, crop))
		finding.crop = crop
	}
}

async function auditCapture(input: {
	context: BrowserContext
	origin: string
	route: AuditRoute
	variant: string
	outDir: string
}) {
	const { context, route, variant, outDir } = input
	const key = routeKey(route)
	const captureSlug = `${route.account}-${slug(route.template)}-${variant}`
	const screenshot = path.join('screenshots', `${captureSlug}.png`)
	const capture: Capture = {
		route: key,
		path: route.path,
		account: route.account,
		variant,
		status: null,
		screenshot,
		scrollHeight: 0,
		findings: 0,
	}
	const page = await context.newPage()
	try {
		const response = await page.goto(`${input.origin}${route.path}`, {
			waitUntil: 'load',
			timeout: 60_000,
		})
		capture.status = response?.status() ?? null
		await settle(page)
		const result = (await page.evaluate(
			pageAuditScript(auditConfig),
		)) as PageAuditResult
		capture.scrollHeight = result.scrollHeight
		const viewport = page.viewportSize()!
		const shotHeight = Math.min(
			result.scrollHeight,
			auditConfig.maxScreenshotHeightPx,
		)
		await page.screenshot({
			path: path.join(outDir, screenshot),
			fullPage: shotHeight === result.scrollHeight,
			clip:
				shotHeight === result.scrollHeight
					? undefined
					: { x: 0, y: 0, width: viewport.width, height: shotHeight },
		})
		const findings: Array<AuditFinding> = result.findings.map((finding) => ({
			...finding,
			route: key,
			path: route.path,
			account: route.account,
			variant,
			fingerprint: findingFingerprint({ ...finding, route: key, variant }),
			screenshot,
			crop: null,
		}))
		await writeCrops(
			path.join(outDir, screenshot),
			findings,
			outDir,
			captureSlug,
		)
		capture.findings = findings.length
		return { capture, findings }
	} catch (error) {
		capture.error = error instanceof Error ? error.message : String(error)
		return { capture, findings: [] }
	} finally {
		await page.close()
	}
}

function countBy<T>(items: ReadonlyArray<T>, key: (item: T) => string) {
	const counts = new Map<string, number>()
	for (const item of items)
		counts.set(key(item), (counts.get(key(item)) ?? 0) + 1)
	return counts
}

function renderReport(input: {
	captures: Array<Capture>
	findings: Array<AuditFinding>
	added: Array<{ route: string; fingerprint: string }>
	fixed: Array<{ route: string; fingerprint: string }>
	origin: string
}) {
	const { captures, findings } = input
	const lines: Array<string> = [
		'# UI audit',
		'',
		`Origin: ${input.origin}. Captures: ${captures.length}. Findings: ${findings.length}. New vs baseline: ${input.added.length}. Gone vs baseline: ${input.fixed.length}.`,
		'',
		'## Findings by check',
		'',
		'| Check | Findings |',
		'| --- | --- |',
	]
	const byCheck = countBy(findings, (finding) => finding.check)
	for (const check of auditChecks)
		lines.push(`| ${check} | ${byCheck.get(check) ?? 0} |`)
	lines.push(
		'',
		'## Findings by route',
		'',
		`| Route | ${auditChecks.join(' | ')} | Total |`,
	)
	lines.push(`| --- | ${auditChecks.map(() => '---').join(' | ')} | --- |`)
	const routes = [...new Set(captures.map((capture) => capture.route))]
	for (const route of routes) {
		const routeFindings = findings.filter((finding) => finding.route === route)
		const counts = countBy(routeFindings, (finding) => finding.check)
		lines.push(
			`| \`${route}\` | ${auditChecks.map((check) => counts.get(check) ?? 0).join(' | ')} | ${routeFindings.length} |`,
		)
	}
	const failed = captures.filter(
		(capture) => capture.error || (capture.status ?? 0) >= 400,
	)
	if (failed.length) {
		lines.push('', '## Failed captures', '')
		for (const capture of failed) {
			lines.push(
				`- \`${capture.route}\` ${capture.variant}: ${capture.error ?? `HTTP ${capture.status}`}`,
			)
		}
	}
	if (input.added.length) {
		lines.push('', '## New findings vs baseline', '')
		for (const item of input.added)
			lines.push(`- \`${item.route}\` ${item.fingerprint}`)
	}
	lines.push('', '## Findings', '')
	for (const route of routes) {
		const routeFindings = findings.filter((finding) => finding.route === route)
		if (!routeFindings.length) continue
		lines.push(`### \`${route}\``, '')
		const grouped = new Map<string, Array<AuditFinding>>()
		for (const finding of routeFindings) {
			const groupKey = `${finding.check} ${finding.selector}`
			grouped.set(groupKey, [...(grouped.get(groupKey) ?? []), finding])
		}
		for (const group of grouped.values()) {
			const first = group.find((finding) => finding.crop) ?? group[0]!
			const variants = group.map((finding) => finding.variant).join(', ')
			const text = first.text ? ` "${first.text.replaceAll('|', '/')}"` : ''
			lines.push(
				`- **${first.check}** \`${first.selector}\`${text}: ${first.details} (${variants}) [crop](${first.crop ?? first.screenshot})`,
			)
		}
		lines.push('')
	}
	return `${lines.join('\n')}\n`
}

async function main(argv = process.argv.slice(2)) {
	const { values } = parseArgs({
		args: argv,
		options: {
			origin: { type: 'string', default: 'http://localhost:3742' },
			seed: { type: 'boolean', default: false },
			check: { type: 'boolean', default: false },
			'update-baseline': { type: 'boolean', default: false },
			route: { type: 'string', multiple: true },
			variant: { type: 'string', multiple: true },
			concurrency: { type: 'string', default: '4' },
			out: { type: 'string', default: path.join(repoRoot, '.tmp/ui-audit') },
		},
	})
	const origin = values.origin.replace(/\/$/, '')
	const outDir = path.resolve(values.out)
	const health = await fetch(`${origin}/health`).catch(() => null)
	if (!health?.ok) {
		throw new Error(
			`No app at ${origin}. Start it with: pnpm run control-kody -- dev`,
		)
	}
	if (values.seed) runTool(['tools/seed-scale-data.ts'])

	let routes = await loadRoutes()
	if (values.route?.length) {
		routes = routes.filter((route) =>
			values.route!.some((filter) => routeKey(route).includes(filter)),
		)
	}
	const variants = mockupVariants.filter(
		(variant) => !values.variant?.length || values.variant.includes(variant.id),
	)
	await rm(outDir, { recursive: true, force: true })
	await mkdir(path.join(outDir, 'screenshots'), { recursive: true })
	await mkdir(path.join(outDir, 'crops'), { recursive: true })

	const browser: Browser = await chromium.launch()
	const captures: Array<Capture> = []
	const findings: Array<AuditFinding> = []
	try {
		const cookies = {
			owner: await cookieHeaderFor('owner', origin),
			empty: await cookieHeaderFor('empty', origin),
		}
		for (const variant of variants) {
			const contexts = new Map<Account, BrowserContext>()
			for (const account of ['owner', 'empty'] as const) {
				const context = await browser.newContext({
					viewport: variant.viewport,
					colorScheme: variant.colorScheme,
					deviceScaleFactor: 1,
					isMobile: variant.isMobile,
					hasTouch: variant.isMobile,
					reducedMotion: 'reduce',
				})
				await context.addCookies(
					playwrightCookiesFromHeader(cookies[account], origin),
				)
				contexts.set(account, context)
			}
			const queue = [...routes]
			const workers = Array.from(
				{ length: Number(values.concurrency) },
				async () => {
					for (let route = queue.shift(); route; route = queue.shift()) {
						const result = await auditCapture({
							context: contexts.get(route.account)!,
							origin,
							route,
							variant: variant.id,
							outDir,
						})
						captures.push(result.capture)
						findings.push(...result.findings)
						console.log(
							`${variant.id} ${route.path} ${result.capture.error ? `error: ${result.capture.error}` : `${result.findings.length} findings`}`,
						)
					}
				},
			)
			await Promise.all(workers)
			for (const context of contexts.values()) await context.close()
		}
	} finally {
		await browser.close()
	}

	const order = (value: { route: string; variant: string }) =>
		`${value.route} ${value.variant}`
	captures.sort((a, b) => order(a).localeCompare(order(b)))
	findings.sort(
		(a, b) =>
			order(a).localeCompare(order(b)) || a.check.localeCompare(b.check),
	)

	const current = buildBaseline(findings)
	const baseline = JSON.parse(
		await readFile(baselineFile, 'utf8').catch(() => '{}'),
	) as AuditBaseline
	const auditedRoutes = new Set(captures.map((capture) => capture.route))
	for (const route of auditedRoutes) current[route] ??= []
	const scoped = Object.fromEntries(
		Object.entries(baseline).filter(([route]) => auditedRoutes.has(route)),
	)
	const { added, fixed } = diffAgainstBaseline(current, scoped)

	await writeFile(
		path.join(outDir, 'results.json'),
		`${JSON.stringify({ origin, config: auditConfig, captures, findings, added, fixed }, null, '\t')}\n`,
	)
	await writeFile(
		path.join(outDir, 'report.md'),
		renderReport({ captures, findings, added, fixed, origin }),
	)
	console.log(
		`report ${path.relative(repoRoot, path.join(outDir, 'report.md'))}`,
	)
	console.log(
		`findings ${findings.length}, new ${added.length}, gone ${fixed.length}`,
	)

	if (values['update-baseline']) {
		const next = { ...baseline, ...current }
		const sorted = Object.fromEntries(
			Object.keys(next)
				.sort()
				.map((route) => [route, next[route]!]),
		)
		await writeFile(baselineFile, `${JSON.stringify(sorted, null, '\t')}\n`)
		console.log(`baseline updated ${path.relative(repoRoot, baselineFile)}`)
		return
	}
	const failedCaptures = captures.filter((capture) => capture.error)
	if (added.length || failedCaptures.length) {
		console.error(
			`ui-audit: ${added.length} new finding(s) and ${failedCaptures.length} failed capture(s). See the report, fix them, or run with --update-baseline.`,
		)
		process.exitCode = 1
	}
}

if (isExecutedDirectly(import.meta.url)) await main()
