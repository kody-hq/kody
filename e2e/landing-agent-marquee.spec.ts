import { expect, test, waitForClientHydration } from './playwright-utils.ts'

// The drift starts on an aria-hidden copy of the list. A press must not move
// the view to the real list, or mousedown and mouseup hit different links and
// the click never reaches either.
test('clicking a drifting agent mark navigates to its page', async ({
	page,
}) => {
	await page.goto('/')
	await waitForClientHydration(page)
	const marquee = page.getByRole('navigation', {
		name: 'Agents that work with Kody',
	})
	await expect(marquee).toHaveClass(/is-looping/)
	await marquee.scrollIntoViewIfNeeded()
	const box = await marquee.boundingBox()
	if (!box) throw new Error('marquee has no box')
	const x = box.x + box.width / 2
	const y = box.y + box.height / 2
	await page.mouse.move(x, y, { steps: 4 })
	// Hover pauses the drift. Find a mark since the midpoint can be in a gap.
	const target = await marquee.evaluate((row) => {
		const bounds = row.getBoundingClientRect()
		const center = bounds.x + bounds.width / 2
		const links = Array.from(
			row.querySelectorAll<HTMLAnchorElement>('a.landing-agent'),
		)
			.map((link) => {
				const rect = link.getBoundingClientRect()
				return { link, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
			})
			.filter(
				({ link, x, y }) =>
					document.elementFromPoint(x, y)?.closest('a') === link,
			)
			.sort((a, b) => Math.abs(a.x - center) - Math.abs(b.x - center))
		const mark = links[0]
		return mark
			? { x: mark.x, y: mark.y, href: mark.link.getAttribute('href') }
			: null
	})
	if (!target?.href) throw new Error('marquee has no clickable mark')
	expect(target.href).toMatch(/^\/with\//)
	await page.mouse.click(target.x, target.y)
	await expect(page).toHaveURL(new RegExp(`${target.href}$`))
})

test('dragging the agent marks scrolls the row without navigating', async ({
	page,
}) => {
	await page.goto('/')
	await waitForClientHydration(page)
	const marquee = page.getByRole('navigation', {
		name: 'Agents that work with Kody',
	})
	await expect(marquee).toHaveClass(/is-looping/)
	await marquee.scrollIntoViewIfNeeded()
	const box = await marquee.boundingBox()
	if (!box) throw new Error('marquee has no box')
	const y = box.y + box.height / 2
	await page.mouse.move(box.x + box.width / 2, y)
	await page.mouse.down()
	await page.mouse.move(box.x + box.width / 2 - 120, y, { steps: 8 })
	await page.mouse.up()
	await expect(marquee).toHaveClass(/is-manual/)
	expect(new URL(page.url()).pathname).toBe('/')
})
