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
}
