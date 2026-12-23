import type { Page } from '@playwright/test'
import { executeE2eD1Command } from './d1-utils.ts'
import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

const viewports = [
	{ name: 'desktop', width: 1440, height: 900 },
	{ name: 'mobile', width: 390, height: 844 },
]

test('Overview loads recent activity when the panel scrolls into view', async ({
	page,
	login,
	seedE2eUser,
}) => {
	const id = Date.now() % 100_000_000
	const user = await seedE2eUser({
		email: `overview-activity-${id}@example.com`,
		username: `overview-activity-${id}`,
		password: 'overview-activity-password',
	})
	const ownerId = seedStableUserIdFromEmail(user.email)
	const grantId = `overview-job-read-${ownerId}`
	executeE2eD1Command(`
		INSERT INTO grants (
			id, org_id, resource_type, resource_id, subject_type, subject_id,
			created_by_user_id, created_at, updated_at
		) VALUES (
			'${grantId}', '${ownerId}', 'org', '${ownerId}', 'user', '${ownerId}',
			'${ownerId}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
		);
		INSERT INTO grant_permissions (grant_id, permission) VALUES ('${grantId}', 'job:read');
		UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = '${ownerId}';
	`)
	await login({ email: user.email, password: user.password, mode: 'login' })
	await page.setViewportSize({ width: 1280, height: 420 })
	await page.goto(`/@${user.username}/-/overview`)
	await waitForClientHydration(page)
	await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible()
	const recent = page.getByRole('region', { name: 'Recent activity' })
	await expect(recent).not.toBeInViewport()
	await expect(
		recent.getByText('No executions in the last 7 days.'),
	).toHaveCount(0)
	await recent.scrollIntoViewIfNeeded()
	await expect(
		recent.getByText('No executions in the last 7 days.'),
	).toBeVisible()
})

async function readScroll(page: Page) {
	return page.evaluate(() => ({
		windowY: window.scrollY,
		rail: document.querySelector('[data-workspace-scroll]')?.scrollTop ?? null,
		main: document.querySelector('main#main')?.scrollTop ?? null,
		mainTop: document.querySelector('main#main')?.getBoundingClientRect().top,
	}))
}

for (const viewport of viewports) {
	test(`Overview first load starts at the top (${viewport.name})`, async ({
		page,
		seedE2eUser,
		login,
	}) => {
		test.setTimeout(process.env.CI ? 90_000 : 60_000)
		await page.setViewportSize(viewport)
		const runId = `${viewport.name[0]}-${Date.now() % 100_000_000}`
		const user = await seedE2eUser({
			email: `ovs-${runId}@example.com`,
			username: `ovs-${runId}`,
			password: 'overview-scroll-password',
		})
		await login({ email: user.email, password: user.password, mode: 'login' })
		const overview = `/@${user.username}/-/overview`

		await page.goto(overview)
		await waitForClientHydration(page)
		await expect(page.locator('main#main')).toBeVisible()
		const cold = await readScroll(page)
		expect(cold).toMatchObject({ windowY: 0, rail: 0, main: 0 })
		expect(cold.mainTop).toBeGreaterThanOrEqual(0)
		expect(cold.mainTop).toBeLessThan(viewport.height / 2)

		const mobileMenu = page.locator('[data-account-navigation] > details')
		if (viewport.name === 'mobile') {
			const toggle = mobileMenu.locator(':scope > summary')
			const active = mobileMenu.getByRole('link', { name: 'Overview' })
			const documentStart = await page.evaluate(() => performance.timeOrigin)
			await toggle.click()
			await expect(active).toHaveAttribute('aria-current', 'page')
			expect(await readScroll(page)).toEqual(cold)
			await active.click()
			await expect(mobileMenu).toHaveJSProperty('open', false)
			await expect(toggle).toBeFocused()
			await expect(page).toHaveURL(overview)
			expect(await page.evaluate(() => performance.timeOrigin)).toBe(
				documentStart,
			)
			expect(await readScroll(page)).toEqual(cold)

			await toggle.click()
			await mobileMenu.getByTestId('org-switcher-drawer').click()
			const switcher = page.getByTestId('org-switcher-drawer-panel')
			const currentOrg = switcher.getByTestId(`org-switcher-${user.username}`)
			await expect(currentOrg).toHaveAttribute('href', overview)
			await currentOrg.click()
			await expect(mobileMenu).toHaveJSProperty('open', false)
			await expect(switcher).toBeHidden()
			await expect(toggle).toBeFocused()
			await expect(page).toHaveURL(overview)
		}

		// Entering Overview from a scrolled workspace page must not keep the offset.
		await page.goto(`/@${user.username}/-/credentials/new?kind=secret`)
		await waitForClientHydration(page)
		await page.evaluate(() =>
			window.scrollTo(0, document.documentElement.scrollHeight),
		)
		await expect
			.poll(() => page.evaluate(() => window.scrollY))
			.toBeGreaterThan(0)
		if (viewport.name === 'mobile') {
			// Narrow layouts navigate through the menu drawer, which closes on click.
			const menu = page
				.locator('details')
				.filter({ has: page.locator(`nav a[href="${overview}"]`) })
				.first()
			await menu.locator(':scope > summary').click()
			await menu
				.locator('summary')
				.filter({ hasText: 'Runs & activity' })
				.click()
			await menu.locator(`nav a[href="${overview}"]`).click()
			await expect(menu).toHaveJSProperty('open', false)
		} else {
			await page
				.locator('[data-account-nav] summary')
				.filter({ hasText: 'Runs & activity' })
				.click()
			await page.locator(`a[href="${overview}"]:visible`).first().click()
		}
		await expect(page).toHaveURL(new RegExp(`${overview}$`))
		await expect
			.poll(() => readScroll(page))
			.toMatchObject({ windowY: 0, rail: 0, main: 0 })
	})
}
