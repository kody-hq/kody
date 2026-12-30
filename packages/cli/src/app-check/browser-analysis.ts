import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page, Browser } from 'playwright'
import { observeApp } from './observe.js'
import { suggest, type Finding, type Suggestions } from './suggestions.js'

type Observation = ReturnType<typeof observeApp>
type Snapshot = ReturnType<Observation['snapshot']>

function recordSnapshot(report: Suggestions, s: Snapshot, variant: string) {
	const add = (check: Finding['check'], selector: string, message: string) =>
		suggest(report, { check, selector, variant, message })
	if (!report.coverage.pages.includes(s.path))
		report.coverage.pages.push(s.path)
	report.coverage.movement.push(...s.movement)
	if (!s.shifts)
		report.coverage.notRun.push('Layout shift observer on ' + variant)
	if (s.maximum > 0.1)
		add(
			'layout-shift',
			s.affected,
			'CLS reached ' +
				s.maximum.toFixed(3) +
				' after ' +
				s.action +
				'. Review unexpected movement.',
		)
	if (
		variant.startsWith('mobile') &&
		s.scrollWidth > s.width + 1 &&
		s.offender !== 'html'
	)
		add(
			'mobile-overflow',
			s.offender,
			'Page width is ' +
				s.scrollWidth +
				' px in a ' +
				s.width +
				' px viewport.',
		)
	for (const flash of s.flashes)
		add(
			'loading-flash',
			flash.selector,
			'Loading indicator observed for about ' +
				flash.duration +
				' ms after a ' +
				flash.delay +
				' ms wait in preview. Check for a flash.',
		)
}

function themes(
	report: Suggestions,
	light: Snapshot,
	dark: Snapshot,
	variant: string,
) {
	if (light.choice || dark.choice)
		report.coverage.notRun.push(
			'Manual theme choices need a scenario on ' + variant,
		)
	else if (light.colors.join() === dark.colors.join())
		suggest(report, {
			check: 'theme-support',
			selector: 'html',
			variant,
			message:
				'Same surface colors in light and dark (' +
				light.colors.slice(0, 4).join(', ') +
				'). Check whether this is intentional.',
		})
	if (!light.scheme.includes('light') || !dark.scheme.includes('dark'))
		suggest(report, {
			check: 'color-scheme',
			selector: 'html',
			variant,
			message:
				'Root color-scheme was ' +
				light.scheme +
				' in light and ' +
				dark.scheme +
				' in dark. Review native controls.',
		})
}

async function snapshot(page: Page) {
	await page.waitForTimeout(450)
	return page.evaluate<Snapshot>('window.__kodyCheck.snapshot()')
}

async function load(
	page: Page,
	url: string,
	report: Suggestions,
	variant: string,
) {
	// Pause media until layout exists. Only report a collapsed box if the
	// resource later loads and the same element occupies space.
	let release!: () => void
	const gate = new Promise<void>((resolve) => {
		release = resolve
	})
	await page.route('**/*', async (route) => {
		const request = route.request()
		if (['image', 'media'].includes(request.resourceType())) await gate
		await route.fallback()
	})
	let media: ReturnType<Observation['media']>
	try {
		await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 8000 })
		await page.waitForTimeout(100)
		media = await page.evaluate('window.__kodyCheck.media()')
	} finally {
		release()
	}
	await page.waitForLoadState('load', { timeout: 5000 })
	const result = await snapshot(page)
	for (const item of media) {
		const size = await page
			.locator('css=' + item.selector)
			.first()
			.boundingBox({ timeout: 300 })
			.catch(() => null)
		if (size && size.height && size.width)
			suggest(report, {
				check: 'unreserved-media',
				selector: item.selector,
				variant,
				message:
					'Media grew from ' +
					item.size +
					' to ' +
					Math.round(size.width) +
					' x ' +
					Math.round(size.height) +
					' px on load. Consider reserving space.',
			})
	}
	return result
}

type Scenario = {
	clicks?: Array<string>
	theme?: { light: string; dark: string; system: string }
}
async function scenarioFor(
	root: string,
	report: Suggestions,
): Promise<Scenario> {
	try {
		const raw = await readFile(join(root, '.kody', 'app-check.json'), 'utf8')
		const data = JSON.parse(raw)
		if (
			data.clicks !== undefined &&
			(!Array.isArray(data.clicks) ||
				!data.clicks.every((v: unknown) => typeof v === 'string'))
		)
			throw new Error('Invalid clicks')
		if (
			data.theme &&
			!['light', 'dark', 'system'].every(
				(key) => typeof data.theme[key] === 'string',
			)
		)
			throw new Error('Invalid theme')
		return data
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
			report.coverage.notRun.push('Invalid mock scenario')
		return {}
	}
}

function tone(color: string) {
	const rgb = color.match(/^rgb\((\d+), (\d+), (\d+)\)$/)
	if (!rgb) return null
	const mean = (Number(rgb[1]) + Number(rgb[2]) + Number(rgb[3])) / 3
	return mean < 75 ? 'dark' : mean > 180 ? 'light' : null
}

async function interact(
	page: Page,
	report: Suggestions,
	scenario: Scenario,
	variant: string,
) {
	const click = async (selector: string) => {
		await page
			.locator('css=' + selector)
			.first()
			.click({ timeout: 1200 })
		report.coverage.interactions.push(variant + ' ' + selector)
		const result = await snapshot(page)
		recordSnapshot(report, result, variant)
		return result
	}
	if (scenario.theme) {
		const theme = scenario.theme
		for (const choice of ['light', 'dark', 'system'] as const) {
			const result = await click(theme[choice])
			const expected = choice === 'system' ? 'light' : choice
			if (tone(result.background) !== expected)
				report.coverage.notRun.push(
					'Could not verify ' + choice + ' theme on ' + variant,
				)
			if (choice === 'dark') {
				await page.reload({ waitUntil: 'load', timeout: 5000 })
				const saved = await snapshot(page)
				if (
					tone(result.background) === 'dark' &&
					tone(saved.firstBackground) === 'light' &&
					tone(saved.background) === 'dark'
				)
					suggest(report, {
						check: 'theme-flash',
						selector: 'body',
						variant,
						message:
							'With dark saved on a light system, early background ' +
							saved.firstBackground +
							' settled to ' +
							saved.background +
							'. Check for a theme flash.',
					})
			}
		}
	}
	const actions =
		scenario.clicks ??
		(await page.evaluate<Array<string>>('window.__kodyCheck.discover()'))
	const limit = scenario.theme ? 2 : 5
	if (actions.length > limit)
		report.coverage.notRun.push(
			'Steps beyond the interaction limit on ' + variant,
		)
	for (const selector of actions.slice(0, limit)) {
		if (report.coverage.pages.length >= 5) {
			report.coverage.notRun.push('Page limit reached')
			break
		}
		const before = page.url()
		try {
			await click(selector)
		} catch {
			report.coverage.notRun.push('Click ' + selector + ' on ' + variant)
		}
		if (!scenario.clicks && before !== page.url()) break
	}
}

export async function observeVariants(
	browser: Browser,
	viewports: Record<'mobile' | 'desktop', object>,
	url: string,
	root: string,
	isolated: boolean,
	report: Suggestions,
) {
	const scenario = isolated ? await scenarioFor(root, report) : {}
	if (!isolated)
		report.coverage.notRun.push('Interactions require an isolated mock preview')
	if (!scenario.theme)
		report.coverage.notRun.push(
			'Manual theme choices and theme flash require a mock theme scenario',
		)
	for (const viewport of ['mobile', 'desktop'] as const) {
		let light: Snapshot | undefined
		for (const colorScheme of ['light', 'dark'] as const) {
			const variant = viewport + '-' + colorScheme
			const context = await browser.newContext({
				...viewports[viewport],
				colorScheme,
				serviceWorkers: 'block',
			})
			try {
				await context.addInitScript(observeApp)
				if (isolated)
					await context.route('**/*', (route) =>
						new URL(route.request().url()).origin === new URL(url).origin
							? route.continue()
							: route.abort(),
					)
				const page = await context.newPage()
				const result = await load(page, url, report, variant)
				recordSnapshot(report, result, variant)
				report.coverage.checks.push(
					variant +
						' media, loading, colors' +
						(result.shifts ? ', CLS' : '') +
						(viewport === 'mobile' ? ', overflow' : ''),
				)
				if (colorScheme === 'light') {
					light = result
					if (isolated) await interact(page, report, scenario, variant)
				} else if (light) themes(report, light, result, viewport)
			} catch {
				report.coverage.notRun.push(
					'Incomplete observation or interaction on ' + variant,
				)
			} finally {
				await context.close()
			}
		}
	}
	if (isolated && !report.coverage.interactions.length)
		report.coverage.notRun.push('No mock interactions completed')
}
