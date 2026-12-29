import { businessOnboardingHref } from '../packages/worker/universal/business-onboarding.ts'
import { forAudiences } from '../packages/worker/universal/for-audiences.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('Solutions menu switches categories on desktop', async ({ page }) => {
	// The narrowest width that shows the desktop nav.
	await page.setViewportSize({ width: 821, height: 800 })
	await page.goto('/')
	await waitForClientHydration(page)

	const nav = page.getByRole('navigation', { name: 'Main' })
	expect(
		await nav.evaluate((node) => node.scrollWidth <= node.clientWidth),
	).toBe(true)

	const trigger = nav.getByRole('button', {
		name: 'Solutions menu',
		exact: true,
	})
	await trigger.focus()
	await page.keyboard.press('Enter')
	const business = nav.getByRole('link', { name: 'Business', exact: true })
	const internalTools = nav.getByRole('link', { name: 'Internal tools' })
	await expect(business).toBeVisible()
	await expect(internalTools).toBeHidden()

	await nav.getByRole('button', { name: 'Teams' }).press('Enter')
	await expect(internalTools).toBeVisible()
	await expect(business).toBeHidden()

	await page.keyboard.press('Escape')
	await expect(trigger).toBeFocused()
	await expect(internalTools).toBeHidden()

	await nav.getByRole('link', { name: 'Solutions', exact: true }).hover()
	await expect(business).toBeVisible()
	await nav.getByRole('button', { name: 'Teams' }).hover()
	await internalTools.click()
	await expect(page).toHaveURL(/\/for\/internal-tools$/)
	await expect(internalTools).toBeHidden()
})

test('Solutions menu nests categories on mobile', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 })
	await page.goto('/')
	await waitForClientHydration(page)

	await page.getByRole('button', { name: 'Menu', exact: true }).click()
	const menu = page.locator('#site-menu')
	await menu.getByLabel('Solutions menu', { exact: true }).click()
	const internalTools = menu.getByRole('link', { name: 'Internal tools' })
	await expect(internalTools).toBeHidden()
	await menu.locator('summary', { hasText: 'Teams' }).click()
	await internalTools.click()
	await expect(page).toHaveURL(/\/for\/internal-tools$/)
	await expect(menu).toBeHidden()
	await page.getByRole('button', { name: 'Menu', exact: true }).click()
	await menu.getByLabel('Solutions menu', { exact: true }).click()
	await menu.locator('summary', { hasText: 'Teams' }).click()
	await internalTools.click()
	await expect(menu).toBeHidden()
	await expect(menu.locator('details[open]')).toHaveCount(0)
})

test('every audience page is readable without JavaScript', async ({
	request,
}) => {
	test.setTimeout(180_000)
	for (const audience of forAudiences) {
		const response = await request.get(`/for/${audience.slug}`)
		expect(response.status(), audience.slug).toBe(200)
		const html = await response.text()
		expect(html, audience.slug).toContain('Copy this for your agent')
		// A suspended page streams into a hidden element that only a script
		// reveals.
		expect(html, audience.slug).not.toContain('<div hidden id="S:')
	}
	expect((await request.get('/for/nobody')).status()).toBe(404)
})

test('Business shows the same job in the app and the agent', async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 })
	await page.emulateMedia({ colorScheme: 'dark' })
	await page.goto('/for/business#in-action')
	await waitForClientHydration(page)
	const article = page.locator('article')
	await expect(
		article.locator(`a[href="${businessOnboardingHref}"]`),
	).toHaveCount(2)

	const example = article.locator('#in-action')
	const report = example.getByRole('tabpanel')
	await expect(report).toContainText('Missing PO')
	await expect(async () => {
		await example.getByRole('button', { name: 'Audits' }).click()
		await expect(report).toContainText('No permit', { timeout: 1_000 })
	}).toPass({ timeout: 10_000 })
	await example.getByRole('button', { name: 'Invoicing' }).click()
	await expect(report).toContainText('Missing PO')

	const appTab = example.getByRole('tab', { name: 'App' })
	await appTab.focus()
	await appTab.press('ArrowRight')
	await expect(report).toHaveAccessibleName('AI agent')
	await expect(report).toContainText('waiting for a purchase order')
	await example.getByRole('button', { name: 'Add purchase order' }).click()
	await expect(report).toContainText('matches the $2,600 repair')
	await example.getByRole('tab', { name: 'App' }).click()
	await expect(report).toContainText('$2,600')
	await expect(example.getByRole('status')).toContainText('$14,650')

	await example.getByRole('button', { name: 'Audits' }).click()
	await expect(report).toContainText('No permit')
	await example.getByRole('button', { name: 'Invoicing' }).click()
	await expect(report).toContainText('$2,600')
	await example.getByRole('button', { name: 'Reset example' }).click()
	await expect(report).toContainText('Missing PO')
})

test('the Business handoff changes access for just one client', async ({
	page,
}) => {
	await page.goto('/for/business#client-spaces')
	await waitForClientHydration(page)
	const clients = page.locator('#client-spaces')
	const studio = clients.getByText('Northline Studio', { exact: true })
	await expect(studio).toHaveCount(2)
	await clients.getByRole('button', { name: 'Show the handoff' }).click()
	await expect(clients.getByText('Acme’s own team')).toBeVisible()
	await expect(studio).toHaveCount(1)
	await clients.getByRole('button', { name: 'Reset handoff' }).click()
	await expect(studio).toHaveCount(2)
})

test('copy matches the short prompt preview and links the starter details', async ({
	page,
	context,
	request: http,
}) => {
	await context.grantPermissions(['clipboard-read', 'clipboard-write'])
	await page.goto('/for/landscapers')
	await waitForClientHydration(page)
	const preview = page.getByText('Review the full prompt', { exact: true })
	await preview.click()
	const details = page.locator('article details').filter({ has: preview })
	const expected = await details.locator('p').innerText()
	expect(expected).toContain('/docs/agent-wiki-solutions.md')
	expect(expected).toContain('/for/landscapers.md')
	expect(expected).not.toContain('\n')
	const markdown = await (await http.get('/for/landscapers.md')).text()
	expect(markdown).toContain(expected)
	expect(markdown).toContain('narrow gate')
	await preview.click()
	await page.getByRole('button', { name: 'Copy this for your agent' }).click()
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toBe(expected)
})

test('the homepage leads to the complete Solutions directory without JavaScript', async ({
	browser,
}) => {
	const page = await browser.newPage({ javaScriptEnabled: false })
	try {
		await page.goto('/')
		const links = page.locator('.landing-solutions')
		for (const path of [
			'/for/landscapers',
			'/for/game-developers',
			'/for/software-agencies',
			'/solutions',
		]) {
			await expect(links.locator(`a[href="${path}"]`)).toBeVisible()
		}
		await links.locator('a[href="/solutions"]').click()
		await expect(page).toHaveURL(/\/solutions$/)
		await expect(
			page.locator('link[rel="alternate"][type="text/markdown"]'),
		).toHaveAttribute('href', /\/solutions\.md$/)
		const items = page.locator('article section a')
		expect(
			(
				await items.evaluateAll((nodes) =>
					nodes.map((node) => node.getAttribute('href')),
				)
			).sort(),
		).toEqual(
			[
				'/for/internal-tools',
				...forAudiences.map((a) => '/for/' + a.slug),
			].sort(),
		)
	} finally {
		await page.close()
	}
})

test('agents can follow the Markdown directory to every solution', async ({
	request,
}) => {
	test.setTimeout(180_000)
	const markdown = async (path: string, negotiate = false) => {
		const response = await request.get(path, {
			headers: { Accept: negotiate ? 'text/markdown' : '*/*' },
		})
		expect(response.status(), path).toBe(200)
		expect(response.headers()['content-type'], path).toContain('text/markdown')
		if (negotiate)
			expect(response.headers().vary?.toLowerCase(), path).toContain('accept')
		return response.text()
	}
	expect(await markdown('/', true)).toContain('/solutions.md)')
	const index = await markdown('/solutions.md')
	expect(await markdown('/solutions', true)).toBe(index)
	const llms = await (await request.get('/llms.txt')).text()
	const solutions = llms.split('## Solutions\n')[1]?.split('\n## ')[0]
	expect(solutions).toContain('/solutions.md)')
	const sitemap = await (await request.get('/sitemap.xml')).text()
	expect(sitemap).toContain('/solutions</loc>')
	for (const slug of ['internal-tools', ...forAudiences.map((a) => a.slug)]) {
		const path = '/for/' + slug
		expect(index).toContain(path + '.md)')
		expect(solutions).toContain(path + ')')
		expect(sitemap).toContain(path + '</loc>')
		const text = await markdown(path + '.md')
		expect(await markdown(path, true), path).toBe(text)
		expect(text).toContain('## Example workflows')
		expect(text).toContain('## Tools and integrations')
		expect(text).toContain('## Starter prompt')
		const prompt = text
			.split('## Starter prompt\n\n```text\n')[1]
			?.split('\n```')[0]
		expect(prompt).not.toMatch(/[\n\u2014]/)
		if (slug === 'internal-tools') {
			expect(prompt).toContain('/docs/agent-wiki-build.md')
		} else {
			expect(prompt).toContain('/docs/agent-wiki-solutions.md')
			expect(prompt).toContain(path + '.md')
			expect(text).toContain('## Starter details')
		}
	}
	expect((await request.get('/for/nobody.md')).status()).toBe(404)
})

for (const width of [821, 390]) {
	test(`Solutions comes before Features and both labels navigate at ${width}px`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 844 })
		await page.goto('/')
		await waitForClientHydration(page)
		for (const [name, href] of [
			['Solutions', '/solutions'],
			['Features', '/features'],
		] as const) {
			if (width === 390)
				await page.getByRole('button', { name: 'Menu', exact: true }).click()
			const nav =
				width === 390
					? page.locator('#site-menu')
					: page.getByRole('navigation', { name: 'Main' })
			await expect(
				nav.getByRole('link', { name: /^(Solutions|Features)$/ }),
			).toHaveText(['Solutions', 'Features'])
			const label = nav.getByRole('link', { name, exact: true })
			await expect(label).toHaveAttribute('href', href)
			await label.click()
			await expect(page).toHaveURL(new RegExp(href + '$'))
			await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
			await expect(
				page.locator(
					'#for-navigation:popover-open, #features-navigation:popover-open, #site-menu:popover-open',
				),
			).toHaveCount(0)
		}
	})
}

test('Features arrow opens the dropdown independently of the overview link', async ({
	page,
}) => {
	await page.goto('/')
	await waitForClientHydration(page)
	const nav = page.getByRole('navigation', { name: 'Main' })
	const trigger = nav.getByRole('button', { name: 'Features menu' })
	await trigger.press('Enter')
	const overview = nav.getByRole('link', { name: 'Explore all features' })
	await expect(overview).toBeVisible()
	await trigger.press('Escape')
	await expect(overview).toBeHidden()
	await expect(trigger).toBeFocused()
	await nav.getByRole('link', { name: 'Features', exact: true }).hover()
	await expect(overview).toBeVisible()
})

test('hovering or clicking an already-open desktop nav popover does not call showPopover again', async ({
	page,
}) => {
	// Early Chromium Popover implementations (before Chrome 116) threw
	// InvalidStateError when showPopover ran on an already-open popover.
	await page.addInitScript(() => {
		const original = HTMLElement.prototype.showPopover
		if (typeof original !== 'function') return
		HTMLElement.prototype.showPopover = function showPopover() {
			if (this.matches(':popover-open')) {
				throw new DOMException(
					"Failed to execute 'showPopover' on 'HTMLElement': Invalid on popover elements which aren't hidden",
					'InvalidStateError',
				)
			}
			return original.call(this)
		}
	})
	const pageErrors: Array<Error> = []
	page.on('pageerror', (error) => pageErrors.push(error))

	await page.setViewportSize({ width: 1300, height: 946 })
	await page.goto('/about')
	await waitForClientHydration(page)

	const nav = page.getByRole('navigation', { name: 'Main' })
	const solutionsLink = nav.getByRole('link', {
		name: 'Solutions',
		exact: true,
	})
	const solutionsTrigger = nav.getByRole('button', {
		name: 'Solutions menu',
		exact: true,
	})
	const business = nav.getByRole('link', { name: 'Business', exact: true })

	await solutionsLink.hover()
	await expect(business).toBeVisible()

	await business.hover()
	await expect(business).toBeVisible()

	await solutionsTrigger.click()
	await expect(business).toBeVisible()

	expect(pageErrors).toEqual([])
})

test('shop links open the matching reply on a fresh visit', async ({
	page,
}) => {
	await page.goto('/for/small-business')
	await waitForClientHydration(page)
	await page.locator('a[href="#shop-baker"]').click()
	await expect(page).toHaveURL(/#shop-baker$/)
	const baker = page.locator('#shop-baker')
	await expect
		.poll(() =>
			baker.evaluate((button) => {
				const { left, top, width } = button.getBoundingClientRect()
				return button.contains(
					document.elementFromPoint(left + width / 2, top + 4),
				)
			}),
		)
		.toBe(true)
	await page.reload()
	await waitForClientHydration(page)
	await expect(page.locator('#shop-baker')).toHaveAttribute(
		'aria-pressed',
		'true',
	)
})
