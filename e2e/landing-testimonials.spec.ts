import {
	expect,
	test,
	waitForClientHydration,
	type Page,
} from './playwright-utils.ts'

test.use({ viewport: { width: 390, height: 844 } })

async function openTestimonials(
	page: Page,
	reducedMotion: 'no-preference' | 'reduce',
) {
	await page.emulateMedia({ reducedMotion })
	await page.goto('/')
	await waitForClientHydration(page)
	const carousel = page.getByRole('group', { name: 'Testimonials' })
	await carousel.scrollIntoViewIfNeeded()
	return {
		carousel,
		cards: carousel.getByRole('article'),
		previous: carousel.getByRole('button', { name: 'Previous testimonial' }),
		next: carousel.getByRole('button', { name: 'Next testimonial' }),
		pause: carousel.getByRole('button', { name: 'Pause testimonials' }),
		resume: carousel.getByRole('button', { name: 'Resume testimonials' }),
	}
}

test('tabbing through the moving testimonials brings every original link into view and stops rotation', async ({
	page,
}) => {
	const { carousel, cards, next, resume, pause } = await openTestimonials(
		page,
		'no-preference',
	)
	await expect(cards).toHaveCount(8)
	await expect(pause).toBeVisible()
	await next.focus()
	await expect(resume).toBeVisible()
	const links = cards.getByRole('link')
	await expect(links).toHaveCount(12)
	for (const link of await links.all()) {
		await page.keyboard.press('Tab')
		await expect(link).toBeFocused()
		await expect(link).toBeInViewport({ ratio: 1 })
	}
	await page.keyboard.press('Tab')
	await expect(carousel.locator(':focus')).toHaveCount(0)
	await expect(resume).toBeVisible()

	await resume.click()
	await expect(pause).toBeVisible()
	const last = cards.last()
	const transform = () => last.evaluate((card) => card.style.transform)
	const start = await transform()
	await expect.poll(transform).not.toBe(start)
	await pause.click()
	await expect(resume).toBeVisible()
	const stopped = await transform()
	await page.evaluate(
		() =>
			new Promise<void>((resolve) =>
				requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
			),
	)
	expect(await transform()).toBe(stopped)
})

test('keyboard navigation keeps the selected testimonial and focus across motion changes', async ({
	page,
}) => {
	const { carousel, cards, previous, next, resume } = await openTestimonials(
		page,
		'reduce',
	)
	await expect(carousel.getByRole('button')).toHaveCount(2)
	await previous.focus()
	for (let i = 8; i > 0; i--) {
		await page.keyboard.press('Enter')
		await expect(previous).toBeFocused()
		await expect(cards).toHaveAccessibleName(`Testimonial ${i} of 8`)
		await expect(cards.getByRole('link').first()).toBeVisible()
	}
	await next.press('Space')
	await expect(carousel.getByRole('status')).toContainText('Testimonial 2 of 8')
	await page.keyboard.press('Tab')
	const second = carousel
		.getByRole('article', { name: 'Testimonial 2 of 8' })
		.getByRole('link')
		.first()
	await expect(second).toBeFocused()
	await page.emulateMedia({ reducedMotion: 'no-preference' })
	await expect(resume).toBeVisible()
	await expect(second).toBeFocused()
	await expect(second).toBeInViewport({ ratio: 1 })
	await page.keyboard.press('ArrowRight')
	const third = carousel
		.getByRole('article', { name: 'Testimonial 3 of 8' })
		.getByRole('link')
		.first()
	await expect(third).toBeFocused()
	await page.emulateMedia({ reducedMotion: 'reduce' })
	await expect(cards).toHaveCount(1)
	await expect(third).toBeFocused()
	await page.keyboard.press('ArrowLeft')
	await expect(second).toBeFocused()

	await page.emulateMedia({ reducedMotion: 'no-preference' })
	await expect(resume).toBeVisible()
	await next.press('Enter')
	await page.keyboard.press('Tab')
	await expect(third).toBeFocused()
	await previous.press('Enter')
	await resume.focus()
	await page.emulateMedia({ reducedMotion: 'reduce' })
	await expect(previous).toBeFocused()
	await next.press('Enter')
	await expect(cards).toHaveAccessibleName('Testimonial 3 of 8')
})

test('a clipped link keeps its click target and comes into view even after a missed release', async ({
	page,
}) => {
	const { cards, next } = await openTestimonials(page, 'no-preference')
	await next.press('Enter')
	const link = cards.first().getByRole('link').first()
	const box = await link.boundingBox()
	if (!box) throw new Error('Missing testimonial link')
	const clipLink = () =>
		link.dispatchEvent('wheel', { deltaX: box.x + box.width / 2 })
	await link.evaluate((node) => {
		node.addEventListener(
			'mouseup',
			(event) => {
				if (!(event instanceof MouseEvent)) return
				const hit = document.elementFromPoint(event.clientX, event.clientY)
				node.setAttribute('data-hit-on-release', String(node.contains(hit)))
			},
			{ once: true },
		)
		node.addEventListener(
			'click',
			(event) => {
				event.preventDefault()
				node.setAttribute('data-clicked', 'true')
			},
			{ once: true },
		)
	})
	// Move just past the top edge without crossing the drag threshold.
	await clipLink()
	await page.mouse.move(box.width / 4, box.y + 3)
	await page.mouse.down()
	await expect(link).toBeFocused()
	await expect(link).not.toBeInViewport({ ratio: 1 })
	await page.mouse.move(box.width / 4, box.y - 3)
	await page.mouse.up()
	await expect(link).toBeFocused()
	await expect(link).toBeInViewport({ ratio: 1 })
	await expect(link).not.toHaveAttribute('data-clicked', 'true')

	// The second press is on the same link, so it won't fire focusin again.
	await clipLink()
	await expect(link).toBeFocused()
	await page.mouse.move(box.width / 4, box.y + box.height / 2)
	await page.mouse.down()
	await expect(link).toBeFocused()
	await expect(link).not.toBeInViewport({ ratio: 1 })
	await page.mouse.up()
	await expect(link).toHaveAttribute('data-hit-on-release', 'true')
	await expect(link).toHaveAttribute('data-clicked', 'true')
	await expect(link).toBeFocused()
	await expect(link).toBeInViewport({ ratio: 1 })
})

test('testimonials resume after a tap, cancellation, vertical scroll, or lost press', async ({
	page,
}) => {
	const { carousel, cards, resume, pause } = await openTestimonials(
		page,
		'no-preference',
	)
	const strip = carousel.locator('.landing-testimonials-fade')
	const touch = { pointerType: 'touch', pointerId: 7 }
	const transform = () => cards.first().evaluate((card) => card.style.transform)
	for (const end of [
		'pointerup',
		'pointercancel',
		'pointermove',
		'blur',
		'pagehide',
	]) {
		const lostPress = end === 'blur' || end === 'pagehide'
		const pointer = lostPress
			? { pointerType: 'mouse', pointerId: 1, button: 0 }
			: touch
		await strip.dispatchEvent('pointerdown', pointer)
		await expect(resume).toBeVisible()
		await resume.press('Enter')
		await expect(pause).toBeVisible()
		if (lostPress) {
			await page.evaluate((type) => window.dispatchEvent(new Event(type)), end)
		} else {
			await strip.dispatchEvent(end, {
				...pointer,
				clientY: end === 'pointermove' ? 30 : 0,
			})
		}
		const start = await transform()
		await expect.poll(transform).not.toBe(start)
	}
})

test.describe('touch navigation', () => {
	test.use({ hasTouch: true, isMobile: true })

	async function holdPager(page: Page) {
		await page.emulateMedia({ reducedMotion: 'reduce' })
		let release = () => {}
		const held = new Promise<void>((resolve) => {
			release = resolve
		})
		const chunk = /\/landing-testimonials-enhance(?:\.ts|-[^/?]+\.js)(?:\?.*)?$/
		await page.route(chunk, async (route) => {
			await held
			await route.continue()
		})
		return { chunk, release }
	}

	test('the pager waits for all touches on the strip and ignores fingers elsewhere', async ({
		page,
	}) => {
		const { chunk, release } = await holdPager(page)
		const carousel = page.getByRole('group', { name: 'Testimonials' })
		try {
			await page.goto('/', { waitUntil: 'domcontentloaded' })
			await waitForClientHydration(page)
			await carousel.evaluate((node) => {
				const cards = node.querySelectorAll('article')
				const a = new Touch({ identifier: 1, target: cards[0]! })
				const b = new Touch({ identifier: 2, target: cards[1]! })
				const outside = new Touch({ identifier: 3, target: document.body })
				for (const touch of [a, b]) {
					touch.target.dispatchEvent(
						new TouchEvent('touchstart', {
							bubbles: true,
							touches: [a, b, outside],
							changedTouches: [touch],
						}),
					)
				}
				a.target.dispatchEvent(
					new TouchEvent('touchend', {
						bubbles: true,
						touches: [b, outside],
						changedTouches: [a],
					}),
				)
			})
			const loading = page.waitForResponse(chunk)
			release()
			await (await loading).finished()
			await carousel.evaluate((node) => {
				node
					.querySelector('.landing-testimonials-track')!
					.dispatchEvent(new Event('scrollend'))
			})
			await expect(carousel).not.toHaveAttribute('data-mode')
			await carousel.evaluate((node) => {
				const target = node.querySelectorAll('article')[1]!
				target.dispatchEvent(
					new TouchEvent('touchcancel', {
						bubbles: true,
						touches: [new Touch({ identifier: 3, target: document.body })],
						changedTouches: [new Touch({ identifier: 2, target })],
					}),
				)
			})
			await expect(carousel).toHaveAttribute('data-mode', 'manual')
		} finally {
			release()
			await page.unrouteAll({ behavior: 'wait' })
		}
	})

	test('a reduced-motion strip keeps its size and completes a swipe while the pager loads', async ({
		page,
	}) => {
		const { chunk, release } = await holdPager(page)
		const carousel = page.getByRole('group', { name: 'Testimonials' })
		const track = carousel.locator('.landing-testimonials-track')
		const height = () =>
			carousel.evaluate((node) => node.getBoundingClientRect().height)
		const client = await page.context().newCDPSession(page)
		let before = 0
		try {
			await page.goto('/', { waitUntil: 'domcontentloaded' })
			await waitForClientHydration(page)
			await carousel.evaluate(async (node) => {
				await document.fonts.ready
				node.scrollIntoView({ behavior: 'instant', block: 'center' })
			})
			await expect(track).toBeInViewport({ ratio: 0.99 })
			before = await height()
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth),
			).toBe(390)
			const box = await track.boundingBox()
			if (!box) throw Error('Missing native strip')
			async function move(fraction: number, start = false) {
				await client.send('Input.dispatchTouchEvent', {
					type: start ? 'touchStart' : 'touchMove',
					touchPoints: [
						{ x: box!.x + fraction * box!.width, y: box!.y + box!.height / 2 },
					],
				})
			}
			await move(0.92, true)
			for (const step of [0.82, 0.7, 0.6, 0.49]) await move(step)
			await expect
				.poll(() => track.evaluate((node) => node.scrollLeft))
				.toBeGreaterThan(60)
			const loading = page.waitForResponse(chunk)
			release()
			const response = await loading
			await response.finished()
			await page.evaluate(
				() =>
					new Promise<void>((resolve) =>
						requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
					),
			)
			await expect(carousel).not.toHaveAttribute('data-mode')
			for (const step of [0.39, 0.25, 0.12, 0.04]) await move(step)
			await client.send('Input.dispatchTouchEvent', {
				type: 'touchEnd',
				touchPoints: [],
			})
		} finally {
			release()
			await page.unrouteAll({ behavior: 'wait' })
		}
		await expect(carousel).toHaveAttribute('data-mode', 'manual')
		const current = carousel.getByRole('article')
		await expect(current).toHaveCount(1)
		await expect(current).not.toHaveAccessibleName('Testimonial 1 of 8')
		expect(await height()).toBe(before)
		await carousel.getByRole('button', { name: 'Next testimonial' }).tap()
		expect(await height()).toBe(before)
	})

	test('a horizontal swipe leaves Next ready for the first tap', async ({
		page,
	}) => {
		const { carousel, cards, next, resume } = await openTestimonials(
			page,
			'no-preference',
		)
		await next.focus()
		// CDP swipes use viewport coordinates. Keep both the swipe and its
		// follow-up tap on screen before taking those coordinates.
		await carousel.evaluate(async (node) => {
			await document.fonts.ready
			node.scrollIntoView({ behavior: 'instant', block: 'center' })
			await new Promise<void>((resolve) =>
				requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
			)
		})
		const strip = carousel.locator('.landing-testimonials-fade')
		await expect(strip).toBeInViewport({ ratio: 0.99 })
		await expect(next).toBeInViewport({ ratio: 1 })
		const box = await strip.boundingBox()
		if (!box) throw new Error('Missing testimonial strip')
		const positions = () =>
			cards.evaluateAll((items) =>
				items.map((item) => item.getBoundingClientRect().x),
			)
		const start = await positions()
		// Playwright's touchscreen supports taps only. Send a real swipe so the
		// browser also decides whether the following tap should dispatch a click.
		const client = await page.context().newCDPSession(page)
		const point = (fraction: number) => ({
			x: box.x + box.width * fraction,
			y: box.y + box.height / 2,
		})
		await client.send('Input.dispatchTouchEvent', {
			type: 'touchStart',
			touchPoints: [point(0.75)],
		})
		for (const fraction of [0.65, 0.5, 0.35, 0.2]) {
			await client.send('Input.dispatchTouchEvent', {
				type: 'touchMove',
				touchPoints: [point(fraction)],
			})
		}
		await client.send('Input.dispatchTouchEvent', {
			type: 'touchEnd',
			touchPoints: [],
		})
		expect(await positions()).not.toEqual(start)
		await next.tap()
		await expect(carousel.getByRole('status')).toContainText('Testimonial ')
		await expect(resume).toBeVisible()
		await client.detach()
	})
})

for (const interaction of ['scroll', 'focus'] as const) {
	test(`the native strip preserves the selected quote after a pre-hydration ${interaction}`, async ({
		page,
	}) => {
		let release = () => {}
		const held = new Promise<void>((resolve) => {
			release = resolve
		})
		await page.route('**/*', async (route) => {
			const request = route.request()
			if (
				request.resourceType() === 'script' &&
				!/\/(?:page-init|emotion-style-hoist)\.js$/.test(
					new URL(request.url()).pathname,
				)
			)
				await held
			return route.continue()
		})
		const carousel = page.getByRole('group', { name: 'Testimonials' })
		const chosen = carousel.getByRole('article', { name: 'Testimonial 4 of 8' })
		const selectedLink = chosen.getByRole('link').first()
		try {
			await page.goto('/', { waitUntil: 'commit' })
			await expect(page.locator('html')).toHaveClass(/\bjs\b/)
			const links = carousel.getByRole('link')
			await expect(links).toHaveCount(12)
			await expect(carousel.getByRole('button')).toHaveCount(0)
			if (interaction === 'focus') {
				await selectedLink.focus()
			} else {
				await links.first().focus()
				for (const link of (await links.all()).slice(1)) {
					await page.keyboard.press('Tab')
					await expect(link).toBeFocused()
					await expect(link).toBeInViewport({ ratio: 1 })
				}
				await links.last().blur()
				await chosen.evaluate((card) =>
					card.scrollIntoView({
						inline: 'start',
						block: 'nearest',
						behavior: 'instant',
					}),
				)
			}
			// scrollLeft rounds the fractional card width to a device pixel.
			await expect(chosen).toBeInViewport({ ratio: 0.99 })
		} finally {
			release()
		}
		// Keep interception in place while the entry script imports its
		// dependencies. Disabling it mid-import can stall Chromium on
		// /@react-refresh before the client ever reaches hydration.
		await waitForClientHydration(page)
		// The router restores the page's vertical scroll position on startup.
		// Reveal the group without scrolling an individual card into view.
		await carousel.scrollIntoViewIfNeeded()
		if (interaction === 'focus') await expect(selectedLink).toBeFocused()
		await expect(chosen).toBeInViewport({ ratio: 1 })
		await expect(
			carousel.getByRole('button', { name: 'Resume testimonials' }),
		).toBeVisible()
		await page.unrouteAll({ behavior: 'wait' })
		await carousel.getByRole('button', { name: 'Next testimonial' }).focus()
		await expect(carousel.getByRole('article').first()).toHaveAccessibleName(
			'Testimonial 4 of 8',
		)
		await page.keyboard.press('Tab')
		await expect(selectedLink).toBeFocused()
		await selectedLink.blur()
		await page.emulateMedia({ reducedMotion: 'reduce' })
		await expect(carousel.getByRole('article')).toHaveCount(1)
		await expect(carousel.getByRole('article')).toHaveAccessibleName(
			'Testimonial 4 of 8',
		)
	})
}

test.describe('without JavaScript', () => {
	test.use({ javaScriptEnabled: false })
	test('shows the full list of testimonials without inactive controls', async ({
		page,
	}) => {
		await page.goto('/')
		const section = page.getByRole('region', {
			name: 'What early builders say',
		})
		await expect(section.getByRole('button')).toHaveCount(0)
		await expect(section.getByRole('article')).toHaveCount(8)
		await expect(section.getByRole('link')).toHaveCount(12)
		await expect(section.getByRole('article').last()).toBeVisible()
	})
})
