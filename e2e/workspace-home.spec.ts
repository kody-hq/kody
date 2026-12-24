import { randomUUID } from 'node:crypto'
import { executeE2eD1Command } from './d1-utils.ts'
import {
	buildSeedTeamOrgSql,
	seedStableUserIdFromEmail,
} from '../tools/seed-sql.ts'
import { createPreviewPackage } from '../tools/control-kody/package-create.ts'
import {
	createRequestGate,
	expect,
	test,
	waitForClientHydration,
} from './playwright-utils.ts'

for (const width of [390, 1280]) {
	test(
		'workspace destinations can be reached without search at width ' + width,
		async ({ page, login, seedE2eUser }, testInfo) => {
			test.setTimeout(90_000)
			const user = await seedE2eUser({
				username: 'sam-' + randomUUID().slice(0, 5),
			})
			await login({ ...user, mode: 'login' })
			const base = '/@' + user.username + '/-/'
			await page.setViewportSize({ width, height: 844 })
			await page.goto(base + 'home')
			await waitForClientHydration(page)
			const mobile = page.locator('[data-account-navigation] > details')
			if (width === 390) {
				await page.screenshot({
					path: testInfo.outputPath('phone.png'),
					fullPage: true,
				})
				await mobile.locator(':scope > summary').click()
			}
			const rail = page.getByRole('navigation', { name: 'Workspace sections' })
			await expect(
				page
					.getByRole('complementary', { name: 'Workspace navigation' })
					.getByRole('link', { name: 'Admin', exact: true }),
			).toHaveCount(0)
			const reveal = async (label: string) =>
				rail.locator('summary').filter({ hasText: label }).click()
			await reveal('Runs & activity')
			if (width === 390)
				await page.screenshot({ path: testInfo.outputPath('menu.png') })
			for (const path of [
				'jobs',
				'activity',
				'workflows',
				'waiting',
				'overview',
			])
				await expect(
					rail.locator('a[href="' + base + path + '"]'),
				).toBeVisible()
			await reveal('Developer tools')
			for (const path of [
				'repositories',
				'webhooks',
				'follows',
				'execution-contexts',
			])
				await expect(
					rail.locator('a[href="' + base + path + '"]'),
				).toBeVisible()
			await reveal('Workspace')
			for (const path of ['credits', 'billing', 'grants', 'usage'])
				await expect(
					rail.locator('a[href="' + base + path + '"]'),
				).toBeVisible()
			await reveal('Connections')
			for (const path of [
				'agents',
				'integrations',
				'credentials',
				'profiles',
				'secret-providers',
			])
				await expect(
					rail.locator('a[href="' + base + path + '"]'),
				).toBeVisible()
			await rail.getByRole('link', { name: 'Credentials', exact: true }).click()
			await expect(page).toHaveURL(new RegExp(base + 'credentials$'))
			if (width === 390) {
				await expect(mobile).toHaveJSProperty('open', false)
				await mobile.locator(':scope > summary').click()
			}
			await expect(
				rail.getByRole('link', { name: 'Credentials', exact: true }),
			).toHaveAttribute('aria-current', 'page')
		},
	)
}

test('platform Admin stays at the bottom of the organization tile rail', async ({
	page,
	login,
	seedE2eUser,
}, testInfo) => {
	test.setTimeout(90_000)
	const id = randomUUID().slice(0, 5)
	const admin = await seedE2eUser({
		admin: true,
		username: 'admin-' + id,
	})
	const member = await seedE2eUser({ username: 'member-' + id })
	executeE2eD1Command(
		['alpha', 'beta']
			.map((name) =>
				buildSeedTeamOrgSql({
					slug: name + '-' + id,
					ownerEmail: admin.email,
					memberEmail: member.email,
				}),
			)
			.join('\n'),
	)
	await login({ ...admin, mode: 'login' })
	const home = '/@' + admin.username + '/-/home'
	await page.setViewportSize({ width: 1280, height: 844 })
	await page.goto(home)
	await waitForClientHydration(page)

	const rail = page.getByRole('navigation', {
		name: 'Organizations',
		exact: true,
	})
	const sidebar = page.getByRole('complementary', {
		name: 'Workspace navigation',
	})
	const link = rail.getByRole('link', { name: 'Admin', exact: true })
	const sidebarAdmin = sidebar.getByRole('link', { name: 'Admin', exact: true })
	const expectRailBottom = async () => {
		await expect(link).toBeVisible()
		await expect
			.poll(() =>
				link.evaluate((node) => {
					const footer = node.parentElement!.getBoundingClientRect()
					return (
						node.closest('nav')!.getBoundingClientRect().bottom - footer.bottom
					)
				}),
			)
			.toBeCloseTo(0, 0)
	}
	await expectRailBottom()
	await expect(sidebarAdmin).toHaveCount(0)
	await expect(link).toHaveAttribute('href', '/admin/users')
	await expect(link).toHaveAttribute('aria-label', 'Admin')
	await expect(link).toHaveText('')
	await expect(link.locator('[data-icon="shield"]')).toBeVisible()
	for (const colorScheme of ['light', 'dark'] as const) {
		await page.emulateMedia({ colorScheme })
		await rail.screenshot({
			path: testInfo.outputPath(`org-rail-admin-${colorScheme}.png`),
		})
	}

	const tooltip = page
		.getByText('Admin', { exact: true })
		.filter({ visible: true })
	await rail.getByRole('button', { name: 'Add organization' }).press('Tab')
	await expect(link).toBeFocused()
	await expect(tooltip).toBeVisible()
	await link.press('Escape')
	await expect(tooltip).toBeHidden()
	await link.hover()
	await expect(tooltip).toBeVisible()
	await link.click()
	await expect(page).toHaveURL('/admin/users')
	await expect(page.getByRole('heading', { name: 'Admin users' })).toBeVisible()
	await expect(link).toHaveAttribute('aria-current', 'page')

	await page.setViewportSize({ width: 800, height: 844 })
	await expect(rail).toBeHidden()
	await expect(sidebarAdmin).toBeVisible()
	await page.setViewportSize({ width: 390, height: 844 })
	await expect(sidebarAdmin).toHaveCount(0)
	const mobile = sidebar.locator('[data-account-navigation] > details')
	await mobile.locator(':scope > summary').click()
	await expect(
		mobile.getByRole('link', { name: 'Admin', exact: true }),
	).toHaveAttribute('aria-current', 'page')

	await page.setViewportSize({ width: 1280, height: 844 })
	await page.addInitScript(() => {
		Object.defineProperty(window, 'kodyDesktop', {
			value: {
				version: 1,
				navigation: { getState: async () => null, onChange: () => () => {} },
			},
		})
	})
	await page.goto(home)
	await expect(
		page.getByRole('navigation', { name: 'App navigation' }),
	).toBeVisible()
	await expectRailBottom()

	await login({ ...member, mode: 'login' })
	await page.goto('/@' + member.username + '/-/home')
	await expect(rail).toBeVisible()
	await expect(link).toHaveCount(0)
	await expect(sidebarAdmin).toHaveCount(0)
})

test('an empty workspace with an agent goes straight to the starter prompts', async ({
	page,
	login,
	seedE2eUser,
}, testInfo) => {
	const user = await seedE2eUser({
		username: 'casey-' + randomUUID().slice(0, 5),
	})
	const id = seedStableUserIdFromEmail(user.email)
	const now = new Date().toISOString()
	const expires = new Date(Date.now() + 3_600_000).toISOString()
	executeE2eD1Command(`INSERT INTO api_tokens
		(id, user_id, org_id, name, token_hash, scopes_json, idle_ttl_seconds, expires_at, max_expires_at, created_via, created_at, updated_at)
		VALUES ('agent-${id}','${id}','${id}','My agent','test-${id}','["org:read"]',3600,'${expires}','${expires}','agent-registration','${now}','${now}')`)
	await login({ ...user, mode: 'login' })
	const base = '/@' + user.username + '/-/'
	await page.setViewportSize({ width: 1120, height: 780 })
	await page.goto(base + 'home')
	await waitForClientHydration(page)
	const main = page.locator('main#main')
	await expect(
		main.getByRole('heading', { name: 'What would you like to make?' }),
	).toBeVisible()
	await expect(
		main.getByRole('link', { name: 'View connected agents' }),
	).toHaveAttribute('href', base + 'agents')
	await expect(
		main.getByRole('link', { name: 'Connect an agent' }),
	).toHaveCount(0)
	await page.screenshot({ path: testInfo.outputPath('connected.png') })
})

test('an approval request can be reopened from the sidebar without the original link', async ({
	page,
	login,
	seedE2eUser,
}) => {
	const user = await seedE2eUser()
	const id = seedStableUserIdFromEmail(user.email)
	const bundleId = randomUUID()
	const newer = Array.from(
		{ length: 10 },
		() =>
			`('${randomUUID()}','${id}','${id}',NULL,'[]','${new Date().toISOString()}')`,
	)
	executeE2eD1Command(`INSERT INTO approval_bundles (id,org_id,person_user_id,note,items_json,created_at) VALUES
		${newer.join(',')},
		('${bundleId}','${id}','${id}','Review calendar access','[]','${new Date(Date.now() - 60_000).toISOString()}')`)
	await login({ ...user, mode: 'login' })
	const base = '/@' + user.username + '/-/'
	await page.goto(base + 'home')
	await waitForClientHydration(page)
	const rail = page.getByRole('navigation', { name: 'Workspace sections' })
	await rail.locator('summary').filter({ hasText: 'Runs & activity' }).click()
	await rail.getByRole('link', { name: 'Waiting', exact: true }).click()
	const links = page.getByRole('link', { name: /Review approvals from/ })
	await expect(links).toHaveCount(10)
	await page.getByRole('button', { name: 'Show older requests' }).click()
	await expect(links).toHaveCount(11)
	await expect(links.last()).toHaveAttribute(
		'href',
		base + 'approvals/' + bundleId,
	)
	await links.last().click()
	await expect(page.getByTestId('approval-bundle-note')).toContainText(
		'Review calendar access',
	)
})

test('a scoped Jobs URL keeps the work ID separate from text search', async ({
	page,
	login,
	seedE2eUser,
}, testInfo) => {
	const user = await seedE2eUser({
		username: 'jobs-' + randomUUID().slice(0, 5),
	})
	await login({ ...user, mode: 'login' })
	const jobs = '/@' + user.username + '/-/jobs?view=all&work='
	const longName = 'a'.repeat(257)
	await page.goto(jobs + longName)
	await waitForClientHydration(page)
	const heading = page.getByRole('heading', { name: 'Jobs for ' + longName })
	await expect(heading).toBeVisible()
	await expect(heading).toBeInViewport({ ratio: 1 })
	await page.goto(jobs + '1e3')
	await waitForClientHydration(page)
	const main = page.locator('main#main')
	await expect(
		main.getByRole('heading', { name: 'Jobs for 1e3' }),
	).toBeVisible()
	await expect(
		main.getByText('No jobs to show for this package.'),
	).toBeVisible()
	const search = main.getByRole('searchbox', { name: 'Search jobs' })
	await expect(search).toHaveValue('')
	await search.fill('receipts')
	await expect(page).toHaveURL(
		(url) =>
			url.searchParams.get('q') === 'receipts' &&
			url.searchParams.get('work') === '1e3',
	)
	await page.screenshot({ path: testInfo.outputPath('scoped-jobs.png') })
	await main.getByRole('link', { name: 'View all jobs' }).click()
	await expect(
		main.getByRole('heading', { name: 'Jobs', exact: true }),
	).toBeVisible()
	await expect(page).toHaveURL(
		(url) =>
			!url.searchParams.has('work') && url.searchParams.get('view') === 'all',
	)
})

test('Open app from Home records a queued first visit and Recent rechecks access on an idle page', async ({
	page,
	login,
	seedE2eUser,
}) => {
	const user = await seedE2eUser({
		username: 'recent-' + randomUUID().slice(0, 5),
	})
	const id = randomUUID()
	executeE2eD1Command(`INSERT INTO saved_packages
		(id, user_id, name, kody_id, description, source_id, has_app, is_private)
		VALUES ('${id}', '${seedStableUserIdFromEmail(user.email)}', '@${user.username}/team-calendar',
			'team-calendar', '', 'source-${id}', 1, 1)`)
	await login({ ...user, mode: 'login' })
	const base = '/@' + user.username + '/-/'
	await page.goto(base + 'home')
	await waitForClientHydration(page)
	await expect(
		page.getByRole('heading', { name: 'Recently updated' }),
	).toBeVisible()
	const open = page.locator('main#main').getByRole('link', { name: 'Open app' })
	const app = new URL((await open.getAttribute('href'))!, page.url()).href
	await page.route(app, (route) =>
		route.fulfill({ contentType: 'text/html', body: '<main>Calendar</main>' }),
	)
	// Hold the same Web Lock as another history writer until after the click.
	await page.evaluate(
		(key) =>
			new Promise<void>((ready) => {
				void navigator.locks.request(
					key,
					() =>
						new Promise<void>((release) => {
							window.addEventListener('release-history', () => release(), {
								once: true,
							})
							ready()
						}),
				)
			}),
		'kody:commands:v2:' + user.username,
	)
	await open.click()
	await expect(page).toHaveURL(base + 'home', { timeout: 1000 })
	await page.evaluate(() => window.dispatchEvent(new Event('release-history')))
	await expect(page).toHaveURL(app)
	await page.clock.install()
	await page.goto(base + 'jobs')
	await waitForClientHydration(page)
	const rail = page.getByRole('navigation', { name: 'Workspace sections' })
	const recent = rail
		.getByRole('group', { name: 'Recent' })
		.getByRole('link', { name: 'Team calendar' })
	await expect(recent).toBeVisible()
	const nextAccessCheck = () =>
		page.waitForResponse(
			(response) => decodeURIComponent(response.url()).includes('packageSlugs'),
			{ timeout: 5000 },
		)
	await recent.focus()
	const stillVisible = nextAccessCheck()
	await page.clock.fastForward(46_000)
	expect((await stillVisible).ok()).toBe(true)
	await expect(recent).toBeFocused()
	executeE2eD1Command(
		`UPDATE saved_packages SET deleted_at = '${new Date().toISOString()}' WHERE id = '${id}'`,
	)
	const refreshed = nextAccessCheck()
	await page.clock.fastForward(46_000)
	expect((await refreshed).ok()).toBe(true)
	await expect(recent).toHaveCount(0)
})

test('a first project leads into a real library, including tools without apps', async ({
	page,
	login,
	seedE2eUser,
	baseURL,
}, testInfo) => {
	test.setTimeout(180_000)
	const user = await seedE2eUser({
		username: 'alex-' + randomUUID().slice(0, 5),
	})
	await login({ ...user, mode: 'login' })
	const base = '/@' + user.username + '/-/'
	await page.setViewportSize({ width: 1120, height: 780 })
	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
	await page.goto(base + 'home')
	await waitForClientHydration(page)
	const rail = page.getByRole('navigation', { name: 'Workspace sections' })
	const main = page.locator('main#main')
	await expect(
		main.getByRole('heading', { name: 'Start with your AI agent' }),
	).toBeVisible()
	await expect(rail.getByText('Pinned')).toHaveCount(0)
	const welcome = main.getByRole('region', { name: 'Meet your new workspace' })
	await expect(welcome).toHaveCount(0)
	await expect(rail.getByText('Recent')).toHaveCount(0)
	await expect(
		main.getByRole('link', { name: 'Connect an agent' }),
	).toHaveAttribute('href', '/onboarding/step-1')
	await page.evaluate(() => document.fonts.ready.then(() => true))
	await page.mouse.move(1000, 730)
	await page.screenshot({ path: testInfo.outputPath('new-user.png') })
	const runs = rail.locator('summary').filter({ hasText: 'Runs & activity' })
	await runs.click()
	await expect(
		rail.getByRole('link', { name: 'Overview', exact: true }),
	).toBeVisible()
	await page.mouse.move(1000, 730)
	await page.screenshot({ path: testInfo.outputPath('navigation.png') })
	await runs.click()
	await main.getByRole('button', { name: 'Receipt matching' }).click()
	await expect(main.getByText(/Help me match receipts/)).toBeVisible()
	await rail.getByRole('link', { name: 'Library' }).click()
	await expect(
		main.getByRole('link', { name: 'Choose a first project' }),
	).toBeVisible()
	await expect(
		main.getByRole('link', { name: 'Browse community' }),
	).toHaveAttribute('href', '/community?org=' + user.username)
	await page.mouse.move(1000, 730)
	await page.screenshot({ path: testInfo.outputPath('library.png') })
	const tabs = main.getByRole('navigation', { name: 'Library pages' })
	for (const label of ['Apps', 'Skills'])
		await expect(tabs.getByRole('link', { name: label })).toHaveAttribute(
			'href',
			base + label.toLowerCase(),
		)
	for (const label of ['Apps', 'Skills', 'All work']) {
		await tabs.getByRole('link', { name: label, exact: true }).click()
		await expect(
			tabs.getByRole('link', { name: label, exact: true }),
		).toHaveAttribute('aria-current', 'page')
	}
	const cookieHeader = (await page.context().cookies(baseURL))
		.map((c) => c.name + '=' + c.value)
		.join('; ')
	const item = await createPreviewPackage({
		origin: baseURL!,
		email: user.email,
		password: user.password,
		kodyId: 'receipt-matching',
		description: 'Match receipts to charges.',
		headAhead: false,
		cookieHeader,
	})
	await page.reload()
	await waitForClientHydration(page)
	const search = main.getByRole('searchbox', { name: 'Search your library' })
	await search.fill('calendar')
	await expect(main.getByText('No matching items.')).toBeVisible()
	await search.fill('charges')
	await main
		.getByRole('link', { name: /receipt matching/i })
		.first()
		.click()
	await expect(page).toHaveURL(base + 'library?work=receipt-matching')
	await expect(
		main.getByRole('heading', { name: 'Receipt matching', exact: true }),
	).toBeVisible()
	await expect(main.getByRole('button', { name: 'Copy prompt' })).toBeVisible()
	await expect(
		rail
			.getByRole('group', { name: 'Recent' })
			.getByRole('link', { name: 'Receipt matching' }),
	).toBeVisible()
	await main.getByRole('button', { name: 'Pin Receipt matching' }).click()
	await rail.getByRole('link', { name: 'Home' }).click()
	await expect(main.getByRole('heading', { name: 'Pinned' })).toBeVisible()
	await welcome.getByRole('button', { name: 'Got it' }).click()
	await expect(welcome).toHaveCount(0)
	await expect(
		main.getByRole('link', { name: 'Connect an agent' }),
	).toHaveCount(0)
	await page.mouse.move(1000, 730)
	await page.screenshot({ path: testInfo.outputPath('populated.png') })
	const sidebar = page.getByRole('complementary', {
		name: 'Workspace navigation',
	})
	const mark = rail
		.getByRole('group', { name: 'Pinned' })
		.getByTestId('identity-icon-mark-rail')
	await expect(mark).toBeVisible()
	await sidebar.getByRole('button', { name: 'Hide sidebar' }).click()
	await page.mouse.move(1000, 730)
	await expect(sidebar).toHaveAttribute('data-rail-compact', 'true')
	await expect(sidebar).not.toHaveAttribute('data-rail-expanded', 'true')
	await expect(mark).toBeInViewport()
	await expect
		.poll(() =>
			mark.evaluate((node) => {
				const icon = node.getBoundingClientRect()
				const rail = node.closest('aside')!.getBoundingClientRect()
				return icon.left + icon.width / 2 - (rail.left + rail.width / 2)
			}),
		)
		.toBe(0)
	await page.screenshot({ path: testInfo.outputPath('compact.png') })
	await page.keyboard.press('Tab')
	await runs.focus()
	await expect(sidebar).toHaveAttribute('data-rail-expanded', 'true')
	await runs.press('Enter')
	const workflows = rail.locator('a[href="' + base + 'workflows"]')
	await expect(workflows).toBeVisible()
	await page.screenshot({ path: testInfo.outputPath('expanded.png') })
	await workflows.press('Enter')
	await expect(page).toHaveURL(base + 'workflows')
	await sidebar.getByRole('button', { name: 'Automatic sidebar' }).click()
	await expect(mark).toBeVisible()
	// A new page rechecks access, but the mounted rail keeps the names the
	// last check allowed in place meanwhile, so it doesn't collapse and grow.
	const gate = createRequestGate()
	let checkingAccess = false
	await page.route('**/_serverFn/**', async (route) => {
		if (decodeURIComponent(route.request().url()).includes('packageSlugs')) {
			checkingAccess = true
			await gate.promise
		}
		await route.continue()
	})
	try {
		await rail.locator('a[href="' + base + 'jobs"]').click()
		await expect(page).toHaveURL(base + 'jobs')
		await expect.poll(() => checkingAccess).toBe(true)
		await expect(mark).toBeVisible()
		await expect(rail.getByText('Receipt matching')).toBeVisible()
	} finally {
		gate.resolve()
	}
	await expect(mark).toBeVisible()
	await page.unrouteAll({ behavior: 'wait' })
	await rail.getByRole('link', { name: 'Home' }).click()
	await expect(main.getByRole('heading', { name: 'Pinned' })).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await rail
		.getByRole('group', { name: 'Pinned' })
		.getByRole('link', { name: 'Receipt matching' })
		.click()
	await expect(main.getByRole('link', { name: 'Share' })).toHaveAttribute(
		'href',
		item.packagePagePath + '/collaborators',
	)
	await page.screenshot({ path: testInfo.outputPath('saved-work.png') })
	await main.getByRole('button', { name: 'Unpin Receipt matching' }).click()
	await expect(rail.getByRole('group', { name: 'Pinned' })).toHaveCount(0)
})

test('pinned sidebar shortcuts reorder by mouse drag, touch hold and keyboard', async ({
	page,
	login,
	seedE2eUser,
}) => {
	const user = await seedE2eUser({
		username: 'pins-' + randomUUID().slice(0, 5),
	})
	const owner = seedStableUserIdFromEmail(user.email)
	const names = ['first-pin', 'second-pin', 'third-pin']
	executeE2eD1Command(
		names
			.map((kodyId) => {
				const id = randomUUID()
				return `INSERT INTO saved_packages
		(id, user_id, name, kody_id, description, source_id, has_app, is_private)
		VALUES ('${id}', '${owner}', '@${user.username}/${kodyId}',
			'${kodyId}', '', 'source-${id}', 1, 1);`
			})
			.join('\n'),
	)
	await login({ ...user, mode: 'login' })
	await page.setViewportSize({ width: 1120, height: 780 })
	const base = '/@' + user.username + '/-/'
	await page.goto(base + 'jobs')
	await page.evaluate(
		({ key, slug, names }) =>
			localStorage.setItem(
				key,
				JSON.stringify(
					Object.fromEntries(
						names.map((kodyId, index) => [
							`repository:${slug}:${kodyId}`,
							{ count: 1, lastUsed: 1, pinned: true, pinOrder: index },
						]),
					),
				),
			),
		{ key: 'kody:commands:v2:' + user.username, slug: user.username, names },
	)
	await page.reload()
	await waitForClientHydration(page)
	const pins = page
		.getByRole('navigation', { name: 'Workspace sections' })
		.getByRole('group', { name: 'Pinned' })
		.getByRole('link')
	await expect(pins).toHaveText([/First pin$/, /Second pin$/, /Third pin$/])
	const from = (await pins.nth(2).boundingBox())!
	const to = (await pins.nth(0).boundingBox())!
	await page.mouse.move(from.x + 20, from.y + from.height / 2)
	await page.mouse.down()
	await page.mouse.move(from.x + 20, from.y + from.height / 2 - 10, {
		steps: 4,
	})
	await page.mouse.move(to.x + 20, to.y + 4, { steps: 8 })
	await page.mouse.up()
	await expect(pins).toHaveText([/Third pin$/, /First pin$/, /Second pin$/])
	// The drop isn't a click: the page stays where it was.
	await expect(page).toHaveURL(base + 'jobs')
	await pins.nth(0).focus()
	await page.keyboard.press('Alt+ArrowDown')
	await expect(pins).toHaveText([/First pin$/, /Third pin$/, /Second pin$/])

	// Touch: a still hold starts the drag, then the finger moves the pin.
	const cdp = await page.context().newCDPSession(page)
	const touch = (
		type: 'touchStart' | 'touchMove' | 'touchEnd',
		x: number,
		y: number,
	) =>
		cdp.send('Input.dispatchTouchEvent', {
			type,
			touchPoints: type === 'touchEnd' ? [] : [{ x, y }],
		})
	const last = (await pins.nth(2).boundingBox())!
	const first = (await pins.nth(0).boundingBox())!
	const x = last.x + 20
	await touch('touchStart', x, last.y + last.height / 2)
	await page.waitForTimeout(500)
	for (const y of [last.y, first.y + last.height, first.y + 4])
		await touch('touchMove', x, y)
	await touch('touchEnd', x, first.y + 4)
	await expect(pins).toHaveText([/Second pin$/, /First pin$/, /Third pin$/])
	await expect(page).toHaveURL(base + 'jobs')
})

for (const width of [390, 800, 1280]) {
	test(
		'the navigation tour follows the live sidebar at width ' + width,
		async ({ page, login, seedE2eUser }, testInfo) => {
			const user = await seedE2eUser({
				username: 'tour-' + randomUUID().slice(0, 8),
			})
			await page.setViewportSize({ width, height: 844 })
			await login({ ...user, mode: 'login' })
			const base = '/@' + user.username + '/-/'
			const first = await page.goto(base + 'overview')
			expect(await first?.text()).toContain(
				'aria-label="Meet your new workspace"',
			)
			await waitForClientHydration(page)
			const welcome = page.getByRole('region', {
				name: 'Meet your new workspace',
			})
			await expect(welcome).toBeVisible()
			await page.screenshot({ path: testInfo.outputPath('welcome.png') })
			await welcome.getByRole('button', { name: 'Show me around' }).click()
			const step = (label: string) =>
				page.getByRole('dialog', { name: label + ' tour step' })
			await expect(step('Home')).toBeInViewport()
			await step('Home').getByRole('button', { name: 'Next' }).click()
			await step('Library').getByRole('button', { name: 'Next' }).click()
			await expect(step('Connections')).toBeInViewport()
			await expect(
				page.getByRole('link', { name: 'Credentials', exact: true }),
			).toBeVisible()
			await page.screenshot({ path: testInfo.outputPath('tour.png') })
			await step('Connections').getByRole('button', { name: 'Back' }).click()
			await step('Library').getByRole('button', { name: 'Next' }).click()
			await step('Connections').getByRole('button', { name: 'Next' }).click()
			await step('Runs & activity')
				.getByRole('button', { name: 'Done' })
				.click()
			await expect(welcome).toHaveCount(0)
			const reload = await page.reload()
			expect(await reload?.text()).not.toContain(
				'aria-label="Meet your new workspace"',
			)
			await waitForClientHydration(page)
			await expect(welcome).toHaveCount(0)
			const drawer = page.locator('[data-account-navigation] > details')
			if (width === 390) await drawer.locator(':scope > summary').click()
			const help = page.getByRole('button', { name: 'Where did things move?' })
			await help.click()
			const reference = page.getByRole('dialog', {
				name: 'Where did things move?',
			})
			await expect(
				reference.getByRole('link', { name: 'Inbox' }),
			).toHaveAttribute('href', base + 'email')
			await expect(
				reference.getByRole('link', { name: 'Give feedback' }),
			).toHaveAttribute('href', '/account/feedback')
			await page.screenshot({ path: testInfo.outputPath('reference.png') })
			await reference.getByRole('button', { name: 'Show me around' }).click()
			if (width === 800) {
				await step('Home').press('Escape')
			} else {
				await step('Home').getByRole('button', { name: 'Skip' }).click()
			}
			await expect(step('Home')).toHaveCount(0)
			if (width === 390) await drawer.locator(':scope > summary').click()
			await help.click()
			await reference.getByRole('link', { name: 'Jobs', exact: true }).click()
			await expect(page).toHaveURL(base + 'jobs')
		},
	)
}
