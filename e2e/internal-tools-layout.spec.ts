import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('internal tools chapters fit and read in order on mobile', async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 })
	await page.emulateMedia({ reducedMotion: 'no-preference' })
	await page.goto('/for/internal-tools')
	await waitForClientHydration(page)

	const hero = page.locator('.it-hero')
	const actions = hero.locator('.it-actions')
	const cue = hero.getByRole('link', { name: 'The story' })
	await expect(actions).toHaveCSS('flex-direction', 'column')
	await expect
		.poll(async () => {
			const buttons = (await actions.boundingBox())!
			const story = (await cue.boundingBox())!
			return story.y - (buttons.y + buttons.height)
		})
		.toBeGreaterThan(16)

	await cue.click()
	const backlog = page.locator('.it-backlog')
	await expect(backlog.getByRole('heading')).toHaveCSS('opacity', '1')
	await expect(backlog.locator('.it-ticket')).toBeInViewport()

	const xray = page.locator('.it-xray')
	const copy = (await xray.locator('.it-xray-copy').boundingBox())!
	const card = (await xray.locator('.it-xray-window').boundingBox())!
	const stats = (await xray.locator('.it-stats').boundingBox())!
	expect(card.y).toBeGreaterThan(copy.y + copy.height)
	expect(stats.y).toBeGreaterThan(card.y + card.height)

	const personas = page.locator('.it-personas')
	const track = (await personas.locator('.it-persona-track').boundingBox())!
	const cards = await personas.locator('.it-persona').evaluateAll((elements) =>
		elements.map((element) => {
			const { left, right, top, bottom } = element.getBoundingClientRect()
			return { left, right, top, bottom }
		}),
	)
	expect(cards.length).toBeGreaterThan(1)
	for (const [index, card] of cards.entries()) {
		const leftGutter = card.left - track.x
		const rightGutter = track.x + track.width - card.right
		expect(Math.abs(leftGutter - rightGutter)).toBeLessThan(1)
		if (index > 0) expect(card.top).toBeGreaterThan(cards[index - 1]!.bottom)
	}
	for (const selector of ['.it-persona-reality', '.it-personas-foot']) {
		await expect(personas.locator(selector).first()).not.toHaveCSS(
			'padding-left',
			'0px',
		)
	}

	await page.getByRole('button', { name: 'Everyone else' }).click()
	await expect(page.locator('.it-two-stage')).toHaveAttribute(
		'data-mode',
		'everyone',
	)
	for (const selector of ['.it-chat-me', '.it-chat-agent']) {
		await expect(page.locator(selector)).not.toHaveCSS('padding-left', '0px')
	}
})

test('internal tools desktop keeps the pinned chapters and padded chat', async ({
	page,
}) => {
	await page.setViewportSize({ width: 1440, height: 900 })
	await page.emulateMedia({ reducedMotion: 'no-preference' })
	await page.goto('/for/internal-tools')
	await waitForClientHydration(page)

	for (const selector of ['.it-backlog', '.it-xray', '.it-personas']) {
		await expect(page.locator(`${selector} .it-stage`)).toHaveCSS(
			'position',
			'sticky',
		)
	}
	await page.getByRole('button', { name: 'Everyone else' }).click()
	await expect(page.locator('.it-chat-me')).toHaveCSS('padding-left', '16px')
})

for (const colorScheme of ['light', 'dark'] as const) {
	test(`the closing agent button keeps its light text in the ${colorScheme} theme`, async ({
		page,
	}) => {
		await page.emulateMedia({ colorScheme })
		await page.goto('/for/internal-tools')
		const button = page.getByRole('button', {
			name: 'Build with your agent, copy setup prompt',
		})
		await expect(button).toHaveCSS('color', 'oklch(0.97 0.004 250)')
		await button.hover()
		await expect(button).toHaveCSS('color', 'oklch(0.97 0.004 250)')
	})

	test(`the audience toggle meets WCAG AA contrast across states in the ${colorScheme} theme`, async ({
		page,
	}) => {
		await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
		await page.goto('/for/internal-tools')
		await waitForClientHydration(page)

		const toggle = page.locator('.it-toggle')
		await toggle.scrollIntoViewIfNeeded()
		const dev = toggle.getByRole('button', { name: 'Developers' })
		const everyone = toggle.getByRole('button', { name: 'Everyone else' })

		const contrastRatio = async (button: typeof dev) =>
			button.evaluate((el) => {
				const toRgba = (color: string) => {
					const canvas = document.createElement('canvas')
					canvas.width = 1
					canvas.height = 1
					const ctx = canvas.getContext('2d')!
					ctx.fillStyle = color
					ctx.fillRect(0, 0, 1, 1)
					const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
					return [r!, g!, b!, a! / 255] as const
				}
				const composite = (
					fg: readonly [number, number, number, number],
					bg: readonly [number, number, number, number],
				) => {
					const a = fg[3]
					return [
						Math.round(fg[0] * a + bg[0] * (1 - a)),
						Math.round(fg[1] * a + bg[1] * (1 - a)),
						Math.round(fg[2] * a + bg[2] * (1 - a)),
						1,
					] as const
				}
				const luminance = ([r, g, b]: readonly [
					number,
					number,
					number,
					number,
				]) => {
					const channel = (v: number) => {
						const s = v / 255
						return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
					}
					return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
				}
				const layers: Array<readonly [number, number, number, number]> = []
				for (let cur: Element | null = el; cur; cur = cur.parentElement) {
					const cs = getComputedStyle(cur)
					if (
						cs.backgroundColor &&
						cs.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
						cs.backgroundColor !== 'transparent'
					) {
						layers.unshift(toRgba(cs.backgroundColor))
					} else if (cs.backgroundImage.startsWith('linear-gradient')) {
						const pageBg = getComputedStyle(document.querySelector('.it-page')!)
							.getPropertyValue('--it-bg-2')
							.trim()
						if (pageBg) layers.unshift(toRgba(pageBg))
					}
				}
				let effBg: readonly [number, number, number, number] = [
					255, 255, 255, 1,
				]
				for (const layer of layers) effBg = composite(layer, effBg)
				const effFg = composite(toRgba(getComputedStyle(el).color), effBg)
				const l1 = luminance(effFg)
				const l2 = luminance(effBg)
				return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
			})

		for (const activeOption of [dev, everyone]) {
			await activeOption.click()
			for (const button of [dev, everyone]) {
				await page.mouse.move(0, 0)
				expect(await contrastRatio(button)).toBeGreaterThanOrEqual(4.5)

				await button.hover()
				expect(await contrastRatio(button)).toBeGreaterThanOrEqual(4.5)

				const box = (await button.boundingBox())!
				await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
				await page.mouse.down()
				expect(await contrastRatio(button)).toBeGreaterThanOrEqual(4.5)
				await page.mouse.up()

				await page.mouse.move(0, 0)
				await button.focus()
				expect(await contrastRatio(button)).toBeGreaterThanOrEqual(4.5)
			}
		}
	})
}
