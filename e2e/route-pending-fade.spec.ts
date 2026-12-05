import { randomUUID } from 'node:crypto'
import { test, expect, waitForClientHydration } from './playwright-utils.ts'

test.use({ reducedMotion: 'no-preference' })

test('a slow page load keeps the current page on screen, dimmed', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 60_000)
	const username = `pending-fade-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	await page.goto(`/@${username}/-/overview`)
	await waitForClientHydration(page)
	const main = page.locator('main#main')
	const overview = page.getByRole('heading', { name: 'Overview', level: 1 })
	const loader = page.getByRole('status', { name: 'Loading', exact: true })
	await expect(overview).toBeVisible()
	await main.evaluate((node) => node.setAttribute('data-kept', ''))

	let release = () => {}
	const held = new Promise<void>((resolve) => (release = resolve))
	await page.route('**/_serverFn/**', async (route) => {
		await held
		await route.continue()
	})
	await page
		.locator(`a[href="/@${username}/-/apps"]`)
		.first()
		.evaluate((link: HTMLElement) => link.click())

	// The page stays at full opacity until the dimming delay passes.
	await expect(main).toHaveCSS('opacity', '1')
	// @starting-style plus a 400ms fade: the bar can exist a frame before
	// CSSTransitions start, and the fade can finish before a later Playwright
	// round trip. Sample both transitions on the frame they exist.
	const samples = await page.waitForFunction(
		() => {
			const element = document.querySelector('[data-navigation-progress] > div')
			if (!(element instanceof HTMLElement)) return null
			const animations = element.getAnimations()
			const width = animations.find(
				(animation) =>
					animation instanceof CSSTransition &&
					animation.transitionProperty === 'transform',
			)
			const fade = animations.find(
				(animation) =>
					animation instanceof CSSTransition &&
					animation.transitionProperty === 'opacity',
			)
			if (!width || !fade) return null
			const widthTime = width.currentTime
			const fadeTime = fade.currentTime
			try {
				const widths = [0, 1_000, 2_000].map((time) => {
					width.currentTime = time
					return element.getBoundingClientRect().width
				})
				const opacities = [0, 200, 400].map((time) => {
					fade.currentTime = time
					return Number(getComputedStyle(element).opacity)
				})
				return { widths, opacities }
			} finally {
				width.currentTime = widthTime
				fade.currentTime = fadeTime
			}
		},
		undefined,
		{ polling: 'raf' },
	)
	const samplesValue = await samples.jsonValue()
	if (!samplesValue) throw new Error('Expected the loader to grow and fade in')
	const { widths, opacities } = samplesValue
	const [start = 0, middle = 0, end = 0] = widths
	expect(start).toBe(0)
	expect(middle).toBeGreaterThan(start)
	expect(end).toBeGreaterThan(middle)
	expect(middle - start).toBeGreaterThan(end - middle)
	const [transparent, fadingIn = 0, opaque] = opacities
	expect(transparent).toBe(0)
	expect(fadingIn).toBeGreaterThan(0)
	expect(fadingIn).toBeLessThan(1)
	expect(opaque).toBe(1)
	await expect(page.locator('html')).toHaveAttribute('data-route-pending', '')
	await expect(main).toHaveCSS('opacity', '0.6')
	await expect(
		page.getByRole('status').filter({ hasText: /^Loading$/ }),
	).toHaveCount(1)
	// Longer than the router's stock one-second wait before a pending screen.
	await page.waitForTimeout(1_600)
	await expect(overview).toBeVisible()
	await expect(loader).toHaveCount(0)
	await expect(page.locator('main#main[data-kept]')).toHaveCount(1)

	release()
	await expect(
		page.getByRole('heading', { name: 'Apps', level: 1 }),
	).toBeVisible()
	await expect(page.locator('html')).not.toHaveAttribute('data-route-pending')
	await expect(main).toHaveCSS('opacity', '1')
	await expect(loader).toHaveCount(0)
})

test('a quick page load never dims the page', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 60_000)
	const username = `pending-quick-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	await page.goto(`/@${username}/-/overview`)
	await waitForClientHydration(page)
	// The page's clock only moves when told to, so the load below lasts 900 ms
	// however long the server takes.
	await page.clock.install()
	await page.clock.pauseAt(Date.now() + 60_000)
	await page.evaluate(() => {
		const seen = { dimmed: false }
		;(window as { seen?: typeof seen }).seen = seen
		new MutationObserver(() => {
			if (document.documentElement.hasAttribute('data-route-pending'))
				seen.dimmed = true
		}).observe(document.documentElement, { attributes: true })
	})
	let release = () => {}
	const held = new Promise<void>((resolve) => (release = resolve))
	await page.route('**/_serverFn/**', async (route) => {
		await held
		await route.continue()
	})
	await page
		.locator(`a[href="/@${username}/-/apps"]`)
		.first()
		.evaluate((link: HTMLElement) => link.click())
	const progress = page.locator('[data-navigation-progress]')
	await page.clock.runFor(499)
	await expect(progress).toHaveCount(0)
	await page.clock.runFor(401)
	await expect(progress).toHaveCount(1)
	release()
	await expect(
		page.getByRole('heading', { name: 'Apps', level: 1 }),
	).toBeVisible()
	// Apps then settles its view into the URL, a second, unheld load.
	await expect(page).toHaveURL(/\/-\/apps\?view=cards$/)
	await page.waitForLoadState('networkidle')
	await page.clock.runFor(2_000)
	expect(
		await page.evaluate(() => (window as { seen?: { dimmed: boolean } }).seen),
	).toEqual({ dimmed: false })
	await expect(progress).toHaveCount(0)
})

test('a page that arrives just after dimming stays dimmed briefly', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 60_000)
	const username = `pending-hold-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	await page.goto(`/@${username}/-/overview`)
	await waitForClientHydration(page)
	await page.clock.install()
	await page.clock.pauseAt(Date.now() + 60_000)
	const html = page.locator('html')
	let release = () => {}
	const held = new Promise<void>((resolve) => (release = resolve))
	await page.route('**/_serverFn/**', async (route) => {
		await held
		await route.continue()
	})
	await page
		.locator(`a[href="/@${username}/-/apps"]`)
		.first()
		.evaluate((link: HTMLElement) => link.click())
	// Dimmed at one second; the page arrives 100 ms later.
	await page.clock.runFor(1_100)
	await expect(html).toHaveAttribute('data-route-pending', '')
	release()
	await expect(
		page.getByRole('heading', { name: 'Apps', level: 1 }),
	).toBeVisible()
	await expect(page).toHaveURL(/\/-\/apps\?view=cards$/)
	await page.waitForLoadState('networkidle')
	// 250 ms after dimming: still inside the 300 ms minimum.
	await page.clock.runFor(150)
	await expect(html).toHaveAttribute('data-route-pending', '')
	// A load that settles after the last runFor schedules its un-dim timer on
	// the paused clock, where even a 0 ms timeout never fires.
	await page.clock.resume()
	await expect(html).not.toHaveAttribute('data-route-pending')
})
