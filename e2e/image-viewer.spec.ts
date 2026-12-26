import { test, expect, type Locator } from '@playwright/test'
import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

let script: string
test.beforeAll(async () => {
	const result = await build({
		stdin: {
			contents: `
				import { createRoot } from 'react-dom/client'
				import { ImageViewer } from './packages/worker/start/pages/image-viewer.tsx'
				createRoot(document.getElementById('root')).render(
					<>
						<main style={{height:'70vh'}}>
							<ImageViewer src="/image.svg" name="Landscape" download="/image.svg?download=true" />
						</main>
						<button>After viewer</button>
					</>,
				)
			`,
			resolveDir: process.cwd(),
			loader: 'tsx',
		},
		bundle: true,
		write: false,
		platform: 'browser',
		format: 'iife',
		jsx: 'automatic',
		jsxImportSource: '@emotion/react',
		alias: { '#universal': resolve('packages/worker/universal') },
		define: {
			'process.env.NODE_ENV': '"production"',
			'import.meta.env.BASE_URL': '"/"',
		},
	})
	script = result.outputFiles[0]!.text
})

function scrollPosition(viewport: Locator) {
	return viewport.evaluate((element) => ({
		x: element.scrollLeft,
		y: element.scrollTop,
		right: element.scrollWidth - element.clientWidth,
		bottom: element.scrollHeight - element.clientHeight,
	}))
}

for (const { layout, width, height } of [
	{ layout: 'narrow', width: 375, height: 667 },
	{ layout: 'wide', width: 1280, height: 800 },
]) {
	test(`image viewer supports keyboard panning and fullscreen focus in a ${layout} layout`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height })
		await page.route('https://image.test/', (route) =>
			route.fulfill({
				contentType: 'text/html',
				body: '<!doctype html><html><head><link rel="stylesheet" href="/styles.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>',
			}),
		)
		await page.route('https://image.test/styles.css', async (route) =>
			route.fulfill({
				contentType: 'text/css',
				body: await readFile('packages/worker/public/styles.css'),
			}),
		)
		await page.route('https://image.test/app.js', (route) =>
			route.fulfill({ contentType: 'application/javascript', body: script }),
		)
		await page.route('https://image.test/image.svg', (route) =>
			route.fulfill({
				contentType: 'image/svg+xml',
				body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width + 32}" height="1200"><rect width="100%" height="100%" fill="skyblue"/></svg>`,
			}),
		)
		await page.goto('https://image.test/')
		await expect(page.getByRole('button', { name: 'Zoom out' })).toBeEnabled()

		const viewport = page.getByRole('region', { name: 'Image viewer' })
		const fullscreenButton = page.getByRole('button', {
			name: 'Fullscreen',
			exact: true,
		})
		const actualSize = page.getByRole('button', { name: 'Actual size' })
		for (let index = 0; index < 4; index++) await page.keyboard.press('Tab')
		await expect(actualSize).toBeFocused()
		await page.keyboard.press('Enter')
		await expect(page.getByLabel('Zoom level')).toHaveText('100%')
		await page.keyboard.press('Tab')
		await expect(fullscreenButton).toBeFocused()
		await page.keyboard.press('Tab')
		await expect(viewport).toBeFocused()
		await expect(viewport).toHaveCSS('outline-style', 'solid')
		await expect(viewport).toHaveCSS('outline-offset', '-2px')

		const { x, y, right, bottom } = await scrollPosition(viewport)
		expect(right).toBeGreaterThan(x)
		expect(bottom).toBeGreaterThan(y)
		await page.keyboard.press('ArrowRight')
		await expect
			.poll(async () => (await scrollPosition(viewport)).x)
			.toBeGreaterThan(x)
		for (let index = 0; index < 3; index++) {
			await page.keyboard.press('ArrowRight', { delay: 150 })
		}
		await expect
			.poll(async () => (await scrollPosition(viewport)).x)
			.toBe(right)
		for (let index = 0; index < 4; index++) {
			await page.keyboard.press('ArrowLeft', { delay: 150 })
		}
		await expect.poll(async () => (await scrollPosition(viewport)).x).toBe(0)
		await page.keyboard.press('ArrowDown')
		await expect
			.poll(async () => (await scrollPosition(viewport)).y)
			.toBeGreaterThan(y)
		await page.keyboard.press('End')
		await expect
			.poll(async () => (await scrollPosition(viewport)).y)
			.toBe(bottom)
		await page.keyboard.press('Home')
		await expect.poll(async () => (await scrollPosition(viewport)).y).toBe(0)

		await page.keyboard.press('Tab')
		await expect(
			page.getByRole('button', { name: 'After viewer' }),
		).toBeFocused()
		await page.keyboard.press('Shift+Tab')
		await expect(viewport).toBeFocused()
		await page.keyboard.press('Shift+Tab')
		await expect(fullscreenButton).toBeFocused()
		await page.keyboard.press('Enter')
		const dialog = page.getByRole('dialog', { name: 'Image viewer: Landscape' })
		await expect(
			dialog.getByRole('region', { name: 'Image viewer' }),
		).toBeFocused()
		await page.keyboard.press('Escape')
		await expect(dialog).toBeHidden()
		await expect(fullscreenButton).toBeFocused()

		await page.keyboard.press('Tab')
		await expect(viewport).toBeFocused()
		await page.keyboard.press('f')
		// The browser can deliver Escape's close event after the dialog reopens.
		await dialog.dispatchEvent('close', { bubbles: false })
		await expect(
			dialog.getByRole('region', { name: 'Image viewer' }),
		).toBeFocused()
		await page.keyboard.press('f')
		await expect(dialog).toBeHidden()
		await expect(viewport).toBeFocused()
	})
}

test('a broken image offers the original file instead of zoom tools', async ({
	page,
}) => {
	await page.route('https://image.test/', (route) =>
		route.fulfill({
			contentType: 'text/html',
			body: '<!doctype html><html><head><link rel="stylesheet" href="/styles.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>',
		}),
	)
	await page.route('https://image.test/styles.css', async (route) =>
		route.fulfill({
			contentType: 'text/css',
			body: await readFile('packages/worker/public/styles.css'),
		}),
	)
	await page.route('https://image.test/app.js', (route) =>
		route.fulfill({ contentType: 'application/javascript', body: script }),
	)
	let release = () => {}
	const held = new Promise<void>((resolve) => (release = resolve))
	await page.route('https://image.test/image.svg', async (route) => {
		await held
		await route.fulfill({ status: 404 })
	})
	// The page's load event waits for the image, which is held back here.
	await page.goto('https://image.test/', { waitUntil: 'commit' })
	// Nothing is painted before the image has a size.
	await expect(
		page.getByRole('status', { name: 'Loading image' }),
	).toBeVisible()
	release()
	await expect(page.getByText('Could not load this image.')).toBeVisible()
	await expect(
		page.getByRole('link', { name: 'Download', exact: true }),
	).toHaveAttribute('href', '/image.svg?download=true')
	await expect(page.getByRole('button', { name: 'Zoom in' })).toHaveCount(0)
})
