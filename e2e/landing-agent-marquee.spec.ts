import { expect, test } from './playwright-utils.ts'

// The marquee drifts with a CSS transform and never scrolls, so tw-fade's
// scroll-driven start fade would stay off unless both edges are pinned on.
test('landing agent marquee fades both edges while it drifts', async ({
	page,
}) => {
	await page.goto('/')
	const marquee = page.getByRole('navigation', {
		name: 'Agents that work with Kody',
	})
	await expect(marquee).toBeVisible()
	await expect
		.poll(() =>
			marquee.evaluate((node) => {
				const style = getComputedStyle(node)
				const start = Number.parseFloat(
					style.getPropertyValue('--tw-fade-opacity-l'),
				)
				const end = Number.parseFloat(
					style.getPropertyValue('--tw-fade-opacity-r'),
				)
				return {
					scrollLeft: node.scrollLeft,
					startOn: start > 0,
					endOn: end > 0,
				}
			}),
		)
		.toEqual({ scrollLeft: 0, startOn: true, endOn: true })
})

// The mark under the pointer usually sits in an aria-hidden loop copy, so a
// press that moved the view into the real copy sent the click to the track.
test('landing agent marquee navigates on a mouse click', async ({ page }) => {
	await page.goto('/')
	const marquee = page.getByRole('navigation', {
		name: 'Agents that work with Kody',
	})
	await expect(marquee).toHaveClass(/\bis-looping\b/)
	const box = await marquee.boundingBox()
	if (!box) throw new Error('marquee has no box')
	const x = box.x + box.width / 2
	const y = box.y + box.height / 2
	await page.mouse.move(x, y)
	const { href, loopCopy } = await page.evaluate(
		({ px, py }) => {
			const link = document.elementFromPoint(px, py)?.closest('a.landing-agent')
			return {
				href: link?.getAttribute('href') ?? null,
				loopCopy: link?.closest('li')?.getAttribute('aria-hidden') ?? null,
			}
		},
		{ px: x, py: y },
	)
	expect(href).toMatch(/^\/with\//)
	// Freshly loaded, the drift is still in the first (aria-hidden) copy.
	expect(loopCopy).toBe('true')
	await page.mouse.down()
	await page.mouse.up()
	await expect(page).toHaveURL(new RegExp(`${href}$`))
})
