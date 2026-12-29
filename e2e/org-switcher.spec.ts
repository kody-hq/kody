import { buildSeedTeamOrgSql } from '../tools/seed-sql.ts'
import { saveKeyThroughUi } from './account-fixtures.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'
import { waitForOrgRead } from './server-function-requests.ts'

test('organization tiles sit beside the sidebar at every width', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const owner = await seedE2eUser({ admin: true })
	const member = await seedE2eUser()
	const id = Date.now()
	const alpha = `alpha-${id}`
	const beta = `beta-${id}`
	executeE2eD1Command(
		[alpha, beta]
			.map((slug) =>
				buildSeedTeamOrgSql({
					slug,
					ownerEmail: owner.email,
					memberEmail: member.email,
				}),
			)
			.join('\n'),
	)
	await login({ email: owner.email, password: owner.password, mode: 'login' })
	await page.setViewportSize({ width: 1280, height: 800 })
	await page.goto(`/@${owner.username}/-/library`)
	await waitForClientHydration(page)
	const tiles = page.getByRole('navigation', {
		name: 'Organizations',
		exact: true,
	})
	const switcher = page.getByTestId('org-switcher')
	await expect(tiles).toBeVisible()
	await expect(switcher).toBeHidden()
	const personal = tiles.getByRole('link', { name: /Personal/ })
	const team = tiles.getByRole('link', { name: new RegExp(alpha) })
	await expect(personal).toHaveAttribute('aria-current', 'true')
	// The signup organization shows the person, not a generic icon.
	await expect(personal.locator('[data-icon="user"]')).toHaveCount(0)
	await expect(personal).toContainText(owner.username.charAt(0).toUpperCase())
	await personal.press('ArrowDown')
	await expect(team).toBeFocused()
	await team.press('Enter')
	await expect(page).toHaveURL(`/@${alpha}/-/library`)
	await expect(team).toHaveAttribute('aria-current', 'true')
	await expect(tiles.locator('[aria-current="true"]')).toHaveCount(1)
	await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible()

	await tiles.getByRole('button', { name: 'Add organization' }).click()
	const actions = page.getByRole('menu', { name: 'Organization actions' })
	await expect(
		actions.getByRole('menuitem', { name: 'Create organization' }),
	).toHaveAttribute('href', '/account/organizations/new')
	await expect(
		actions.getByRole('menuitem', { name: 'Invites' }),
	).toHaveAttribute('href', '/account/organizations#invites')
	await page.keyboard.press('Escape')
	await expect(actions).toBeHidden()

	const sidebar = page.getByRole('complementary', {
		name: 'Workspace navigation',
	})
	await sidebar.getByRole('button', { name: 'Hide sidebar' }).click()
	await page.mouse.move(900, 450)
	await expect(sidebar).not.toHaveAttribute('data-rail-expanded', 'true')
	// Search and the account menu sit at the foot of the tiles, not in the sidebar.
	const search = page.getByRole('button', { name: 'Search and commands' })
	const account = page.getByRole('button', { name: /your account$/ })
	await expect(tiles.locator(search)).toBeVisible()
	await expect(tiles.locator(account)).toBeVisible()
	await expect(sidebar.locator(search)).toHaveCount(0)
	await expect
		.poll(() =>
			sidebar.evaluate((node) => {
				const sidebar = node.getBoundingClientRect()
				const center = sidebar.left + sidebar.width / 2
				const icons = node.querySelectorAll(
					'[data-icon="apps"], [data-icon="book"], [data-icon="shield"], [data-icon="sidebar-expand"]',
				)
				return Array.from(icons)
					.filter((icon) => icon.getClientRects().length)
					.map((icon) => {
						const box = icon.getBoundingClientRect()
						return [
							icon.getAttribute('data-icon'),
							box.left + box.width / 2 - center,
						]
					})
					.sort()
			}),
		)
		.toEqual([
			['apps', 0],
			['book', 0], // Library
			['book', 0], // Documentation
			['shield', 0],
			['sidebar-expand', 0],
		])
	const last = tiles.getByRole('link', { name: new RegExp(beta) })
	await last.click()
	await expect(page).toHaveURL(`/@${beta}/-/library`)
	await expect(last).toHaveAttribute('aria-current', 'true')
	await page.setViewportSize({ width: 1280, height: 330 })
	await expect(last).toBeInViewport({ ratio: 1 })
	await expect(
		tiles.getByRole('button', { name: 'Add organization' }),
	).toBeInViewport()
	await sidebar.getByRole('button', { name: 'Expand sidebar' }).click()
	await expect(
		sidebar.getByRole('button', { name: 'Keep sidebar open' }),
	).toHaveAttribute('aria-pressed', 'true')

	// Pages outside an organization keep the tiles, on the signup organization.
	await page.goto('/account')
	await waitForClientHydration(page)
	await expect(tiles).toBeVisible()
	await expect(personal).toHaveAttribute('aria-current', 'true')
	await expect(tiles.locator('[aria-current="true"]')).toHaveCount(1)
	await page.goto(`/@${beta}/-/library`)
	await waitForClientHydration(page)

	// Phones keep a slimmer strip beside the navigation bar and the page.
	await page.setViewportSize({ width: 390, height: 844 })
	await expect(tiles).toBeVisible()
	const widths = () =>
		page.evaluate(() => {
			const width = (selector: string) =>
				document.querySelector(selector)?.getBoundingClientRect().width
			return {
				tiles: width('nav[aria-label="Organizations"]'),
				// What the strip takes from the page, whatever a scrollbar takes.
				left:
					(width('[data-workspace-layout]') ?? 0) -
					(width('[data-workspace-layout] > main') ?? 0),
			}
		})
	expect(await widths()).toEqual({ tiles: 48, left: 48 })
	await expect(tiles.locator(account)).toBeInViewport({ ratio: 1 })
	await tiles.locator(account).click()
	await expect(page.getByTestId('account-menu-panel')).toBeInViewport({
		ratio: 1,
	})
	await page.keyboard.press('Escape')
	await expect(tiles.getByRole('link', { name: new RegExp(beta) })).toHaveCSS(
		'width',
		'32px',
	)
	const drawer = page.locator('[data-account-navigation] > details')
	await drawer.locator(':scope > summary').click()
	await drawer.getByTestId('org-switcher-drawer').click()
	await expect(page.getByTestId(`org-switcher-${alpha}`)).toBeVisible()

	// A screen opened from a section slides the strip away and takes the width.
	await page.goto('/account/organizations/new')
	await waitForClientHydration(page)
	await expect(tiles).toBeHidden()
	await expect.poll(async () => (await widths()).left).toBe(0)
	// Search and the account menu leave with the strip.
	await expect(search).toBeHidden()
	await expect(account).toBeHidden()
	// It comes back with the section, without a new document.
	await page.goBack()
	await expect(tiles).toBeVisible()
	await expect.poll(async () => (await widths()).left).toBe(48)
	// An item opened by a search parameter is such a screen too.
	await page.goto(`/@${beta}/-/library?work=missing`)
	await waitForClientHydration(page)
	await expect(tiles).toBeHidden()
	// Wider windows keep the strip on those screens.
	await page.setViewportSize({ width: 700, height: 800 })
	await page.goto('/account/organizations/new')
	await waitForClientHydration(page)
	await expect(tiles).toBeVisible()
	await expect(switcher).toBeHidden()
})

test('switching orgs from Credentials loads the destination org, not the one you left', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 90_000 : 60_000)
	const runId = Date.now()
	const user = await seedE2eUser({
		email: `org-switch-secrets-${runId}@example.com`,
		username: `org-switch-secrets-${runId}`,
		password: 'org-switch-secrets-password',
	})
	await login({ email: user.email, password: user.password, mode: 'login' })
	await saveKeyThroughUi(page, {
		name: 'personalOnlySecret',
		value: 'personal-secret-value',
		allowedHosts: [],
	})

	await page.setViewportSize({ width: 1440, height: 900 })
	await page.goto('/account/organizations/new')
	await waitForClientHydration(page)
	await page.getByLabel('Name').fill(`Switch ${runId}`)
	await expect(page.getByLabel('Handle')).toHaveValue(`switch-${runId}`)
	await page
		.getByRole('button', { name: 'Create organization', exact: true })
		.click()
	await page.getByRole('button', { name: 'Yes, create organization' }).click()
	await expect(page).toHaveURL(new RegExp(`/@switch-${runId}/-/home$`))
	const teamNav = page.getByRole('navigation', { name: 'Workspace sections' })
	await teamNav.locator('summary').filter({ hasText: 'Workspace' }).click()
	for (const section of [
		'members',
		'teams',
		'collaborators',
		'grants',
		'settings',
		'billing',
		'credits',
		'usage',
	])
		await expect(
			teamNav.locator(`a[href="/@switch-${runId}/-/${section}"]`),
		).toBeVisible()
	await expect(teamNav.getByRole('link', { name: 'Memory' })).toHaveCount(0)
	await expect(
		page.getByRole('link', { name: 'Connect an agent', exact: true }),
	).toHaveAttribute('href', `/@switch-${runId}/-/agents/new`)

	await page.goto(`/@${user.username}/-/credentials`)
	await waitForClientHydration(page)
	await expect(page.getByText('personalOnlySecret')).toBeVisible()

	// The destination travels as server-function input while the current URL
	// still names the personal org. Verify that transport and the returned data.
	const teamLoad = waitForOrgRead(page, `switch-${runId}`)
	const tiles = page.getByRole('navigation', {
		name: 'Organizations',
		exact: true,
	})
	await tiles.getByRole('link', { name: new RegExp(`switch-${runId}`) }).click()
	await expect(page).toHaveURL(new RegExp(`/@switch-${runId}/-/credentials$`))
	const teamResponse = await teamLoad
	expect(teamResponse.ok()).toBe(true)
	expect(await teamResponse.text()).not.toContain('personalOnlySecret')

	await expect(
		page.getByRole('heading', { level: 1, name: 'Credentials' }),
	).toBeVisible()
	const addFirstCredential = page.getByTestId('credentials-empty-add')
	await expect(addFirstCredential).toBeVisible()
	await expect(page.getByText('personalOnlySecret')).toHaveCount(0)
	await tiles.getByRole('link', { name: /Personal/ }).click()
	await expect(page).toHaveURL(new RegExp(`/@${user.username}/-/credentials$`))
	await expect(page.getByText('personalOnlySecret')).toBeVisible()
	await page.goBack()
	await expect(page).toHaveURL(new RegExp(`/@switch-${runId}/-/credentials$`))
	await expect(page.getByText('personalOnlySecret')).toHaveCount(0)
	await expect(addFirstCredential).toBeVisible()
})

test('organization tiles reorder by drag and keyboard, and keep the order', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const owner = await seedE2eUser({ admin: true })
	const member = await seedE2eUser()
	const id = Date.now()
	const slugs = ['alpha', 'beta', 'gamma'].map((name) => `${name}-${id}`)
	executeE2eD1Command(
		slugs
			.map((slug) =>
				buildSeedTeamOrgSql({
					slug,
					ownerEmail: owner.email,
					memberEmail: member.email,
				}),
			)
			.join('\n') +
			// The dragged tile shows a logo: images drag natively.
			`\nUPDATE orgs SET avatar_key = 'org-avatars/x/logo.png' WHERE slug = '${slugs[2]}';`,
	)
	await page.route(/\/logo\.png(\?|$)/, (route) =>
		route.fulfill({
			contentType: 'image/png',
			body: Buffer.from(
				'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
				'base64',
			),
		}),
	)
	await login({ email: owner.email, password: owner.password, mode: 'login' })
	await page.setViewportSize({ width: 1280, height: 800 })
	await page.goto(`/@${owner.username}/-/library`)
	await waitForClientHydration(page)
	const tiles = page.getByRole('navigation', {
		name: 'Organizations',
		exact: true,
	})
	const order = () =>
		tiles
			.locator('[data-reorder-item]')
			.evaluateAll((items) =>
				items.map((item) => item.getAttribute('data-reorder-key')),
			)
	const [alpha, beta, gamma] = slugs as [string, string, string]
	await expect.poll(order).toEqual([alpha, beta, gamma])

	// Mouse: drag the last tile above the first.
	const from = await tiles
		.getByRole('link', { name: new RegExp(gamma) })
		.boundingBox()
	const to = await tiles
		.getByRole('link', { name: new RegExp(alpha) })
		.boundingBox()
	if (!from || !to) throw new Error('Tiles are not laid out.')
	await expect(
		tiles.getByRole('link', { name: new RegExp(gamma) }).locator('img'),
	).toBeVisible()
	await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
	await page.mouse.down()
	await page.mouse.move(from.x + from.width / 2, to.y + 4, { steps: 8 })
	await page.mouse.up()
	await expect.poll(order).toEqual([gamma, alpha, beta])
	// The drop is not a click: the page stays put.
	await expect(page).toHaveURL(`/@${owner.username}/-/library`)

	// Keyboard: Alt+ArrowDown moves the focused tile one place down.
	await tiles.getByRole('link', { name: new RegExp(alpha) }).focus()
	// Saves run one at a time; a reload before this one lands would drop it.
	const saved = page.waitForResponse((response) => {
		const body = response.request().postData() ?? ''
		const at = [gamma, beta, alpha].map((slug) => body.indexOf(slug))
		return (
			response.request().method() === 'POST' &&
			at.every((index, i) => index !== -1 && (i === 0 || index > at[i - 1]!))
		)
	})
	await page.keyboard.press('Alt+ArrowDown')
	await expect.poll(order).toEqual([gamma, beta, alpha])
	await expect(
		tiles.getByRole('link', { name: new RegExp(alpha) }),
	).toBeFocused()

	expect((await saved).ok()).toBe(true)

	// Saved to the account: a fresh document lists the same order, in the
	// tiles and in the phone drawer switcher.
	await expect
		.poll(async () => {
			await page.reload()
			await waitForClientHydration(page)
			return order()
		})
		.toEqual([gamma, beta, alpha])
	await page.setViewportSize({ width: 390, height: 844 })
	const drawer = page.locator('[data-account-navigation] > details')
	await drawer.locator(':scope > summary').click()
	await drawer.getByTestId('org-switcher-drawer').click()
	await expect(page.getByTestId(`org-switcher-${gamma}`)).toBeVisible()
	const listed = await page
		.locator('[data-testid^="org-switcher-"]')
		.evaluateAll((items) =>
			items.map((item) => item.getAttribute('data-testid')),
		)
	expect(
		listed.filter((testId) =>
			slugs.some((slug) => testId === `org-switcher-${slug}`),
		),
	).toEqual([gamma, beta, alpha].map((slug) => `org-switcher-${slug}`))
})
