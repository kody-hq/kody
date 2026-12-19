import { chromium } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'

const [phase, origin = 'http://127.0.0.1:3847'] = process.argv.slice(2)
if (!['emotion', 'tokenami'].includes(phase))
	throw new Error('Pass emotion or tokenami')
const output = `experiments/tokenami/.local/${phase}`
await mkdir(output, { recursive: true })
const routes = ['login', 'pricing', 'community']
const sections = ['button', 'field', 'tabs', 'badge', 'alert']
const ssr = {}
for (const route of routes) {
	const response = await fetch(`${origin}/${route}`, { redirect: 'manual' })
	const html = await response.text()
	ssr[route] = {
		status: response.status,
		bytes: Buffer.byteLength(html),
		emotionTags: [...html.matchAll(/<style\b[^>]*\bdata-emotion=/g)].length,
		hoistScript: html.includes('/emotion-style-hoist.js'),
		tokenamiStylesheet: html.includes('tokenami'),
	}
}
const browser = await chromium.launch()
const hydration = {}
try {
	for (const colorScheme of ['light', 'dark']) {
		for (const width of [390, 800, 1280]) {
			const id = `${colorScheme}-${width}`
			const page = await browser.newPage({
				colorScheme,
				viewport: { width, height: 844 },
				reducedMotion: 'reduce',
			})
			const errors = []
			page.on('pageerror', (error) => errors.push(error.message))
			await page.addInitScript(() => {
				window.experimentCls = 0
				new PerformanceObserver((list) => {
					for (const entry of list.getEntries()) {
						if (!entry.hadRecentInput) window.experimentCls += entry.value
					}
				}).observe({ type: 'layout-shift', buffered: true })
			})
			const screenshot = async (name, locator) => {
				const options = {
					path: `${output}/${name}-${id}.png`,
					animations: 'disabled',
				}
				if (locator) await locator.screenshot(options)
				else await page.screenshot({ ...options, fullPage: true })
			}
			for (const route of routes) {
				errors.length = 0
				const response = await page.goto(`${origin}/${route}`)
				if (response?.status() !== 200)
					throw new Error(`${route}: ${response?.status()}`)
				await page.getByRole('heading', { level: 1 }).first().waitFor()
				await page.evaluate(() => document.fonts.ready)
				await screenshot(route)
				hydration[`${route}-${id}`] = {
					...(await page.evaluate(() => ({
						cls: window.experimentCls,
						headEmotion: document.querySelectorAll('head style[data-emotion]')
							.length,
						bodyEmotion: document.querySelectorAll('body style[data-emotion]')
							.length,
						tokenamiCss: performance
							.getEntriesByType('resource')
							.some(
								(entry) =>
									entry.name.includes('tokenami') &&
									entry.name.includes('.css'),
							),
					}))),
					errors: errors.slice(),
				}
			}
			await page.goto(`${origin}/dev/ui`)
			await page
				.getByRole('heading', { name: 'UI gallery', level: 1 })
				.waitFor()
			await page.waitForFunction(
				() => document.documentElement.dataset.hydrated === 'true',
				undefined,
				{ timeout: 60_000 },
			)
			await page.evaluate(() => document.fonts.ready)
			for (const section of sections) {
				const gallery = page.locator(`[data-ui-gallery-section="${section}"]`)
				await screenshot(`gallery-${section}`, gallery)
				if (section === 'button') {
					await gallery
						.getByRole('button', { name: 'primary md', exact: true })
						.hover()
					await screenshot('gallery-button-hover', gallery)
					await page.mouse.move(0, 0)
				} else if (section === 'field') {
					await gallery.locator('input[name="gallery-default"]').focus()
					await screenshot('gallery-field-focus', gallery)
				} else if (section === 'tabs') {
					await gallery.getByRole('tab', { name: 'Text', exact: true }).click()
					await gallery
						.getByRole('tabpanel', { name: 'Text', exact: true })
						.waitFor()
					await page.mouse.move(0, 0)
					await screenshot('gallery-tabs-selected', gallery)
				}
			}
			await page.close()
			console.log(`Captured ${phase}: ${id}`)
		}
	}
} finally {
	await writeFile(
		`${output}/ssr.json`,
		JSON.stringify({ ssr, hydration }, null, 2) + '\n',
	)
	await browser.close()
}
