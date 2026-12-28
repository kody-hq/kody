import type { Page } from '@playwright/test'
import { saveKeyThroughUi } from './account-fixtures.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY))

/** Swapping the in-place editor can nudge scroll anchoring. */
const SCROLL_ANCHOR_NUDGE_PX = 40

async function expectScrollNear(page: Page, expected: number) {
	expect(Math.abs((await scrollY(page)) - expected)).toBeLessThan(
		SCROLL_ANCHOR_NUDGE_PX,
	)
}

async function seedCredentials(page: Page, email: string, runId: number) {
	await saveKeyThroughUi(page, {
		name: 'zz_TARGET_KEY',
		value: `sk-target-${runId}`,
		description: 'Target key',
		allowedHosts: ['api.example.com'],
	})
	const org = `(SELECT personal_org_id FROM users WHERE email = '${email}')`
	const bucket = `(SELECT id FROM secret_buckets WHERE user_id = ${org} AND scope = 'user' AND binding_key = '')`
	const now = new Date().toISOString()
	const rows = Array.from({ length: 30 }, (_, index) => {
		const n = String(index + 1).padStart(2, '0')
		return `('dl-${runId}-${n}', ${bucket}, 'aa_FILLER_${n}', '', 'x', '["api.example.com"]', '[]', '${now}', '${now}', 'null', 'null', 'secret')`
	})
	executeE2eD1Command(
		`INSERT INTO secret_entries (id, bucket_id, name, description, encrypted_value, allowed_hosts, allowed_packages, created_at, updated_at, inject_json, source_json, kind) VALUES ${rows.join(', ')}`,
	)
}

test('a deep link focuses one credential and Edit keeps the URL and scroll', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 90_000)
	const runId = Date.now()
	const user = await seedE2eUser({
		email: `deep-link-${runId}@example.com`,
		username: `deep-link-${runId}`,
		password: 'deep-link-password',
	})
	await login({ email: user.email, password: user.password, mode: 'login' })
	await seedCredentials(page, user.email, runId)
	await page.setViewportSize({ width: 1280, height: 720 })

	await page.goto(`/@${user.username}/-/credentials`)
	await waitForClientHydration(page)
	const table = page.getByRole('region', { name: 'Credentials', exact: true })
	const nameColumn = table.getByRole('columnheader', {
		name: 'Name',
		exact: true,
	})
	await nameColumn.getByRole('button').click()
	await expect(nameColumn).toHaveAttribute('aria-sort', 'ascending')
	const targetLink = table.getByRole('link', { name: /zz_TARGET_KEY/ })
	const deepLink = await targetLink.getAttribute('href')
	expect(deepLink).toBeTruthy()
	await targetLink.scrollIntoViewIfNeeded()
	const listUrl = page.url()
	const listScroll = await scrollY(page)
	expect(listScroll).toBeGreaterThan(0)
	await targetLink.click()
	const heading = page.getByRole('heading', {
		name: 'zz_TARGET_KEY',
		exact: true,
	})
	await expect(heading).toBeInViewport()
	await expect(table).toHaveCount(0)
	await page.getByRole('link', { name: 'Back to credentials' }).click()
	await expect(page).toHaveURL(listUrl)
	await expect(nameColumn).toHaveAttribute('aria-sort', 'ascending')
	await expect(targetLink).toBeInViewport()
	await expect(targetLink).toBeFocused()
	await expect.poll(() => scrollY(page)).toBe(listScroll)
	await page.goForward()
	await expect(heading).toBeInViewport()
	await page.goBack()
	await expect(nameColumn).toHaveAttribute('aria-sort', 'ascending')
	await expect(targetLink).toBeFocused()
	await expect.poll(() => scrollY(page)).toBe(listScroll)
	await targetLink.press('Enter')
	await expect(heading).toBeInViewport()
	await page.reload()
	await waitForClientHydration(page)
	await expect(heading).toBeInViewport()
	// Client navigation uses pushState, which skips native fragment reveal.
	for (const anchor of ['local-reads', 'fill-placement']) {
		await page.evaluate(
			(hash) => window.history.pushState(null, '', hash),
			'#' + anchor,
		)
		const target = page.locator('#' + anchor)
		await expect(target).toBeVisible()
		await expect(target).toBeInViewport()
	}
	await expect(page.locator('#fill-placement form')).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await expect(
		page.getByText('Fill placement', { exact: true }),
	).toBeInViewport()
	await page.goto(deepLink! + '#local-reads')
	await expect(page.getByTestId('local-reads-toggle')).toBeInViewport()
	await page.goto(deepLink!)
	await waitForClientHydration(page)
	const detail = page.getByRole('region', { name: 'zz_TARGET_KEY details' })
	const edit = detail.getByTestId('credential-edit')
	await edit.scrollIntoViewIfNeeded()
	const url = page.url()
	const before = await scrollY(page)
	await edit.click()
	const name = detail.getByRole('textbox', { name: 'Name', exact: true })
	await expect(name).toHaveValue('zz_TARGET_KEY')
	const expiry = detail.getByLabel('Expires (optional)')
	await expect(expiry).toBeVisible()
	expect(await expiry.evaluate((input) => input.clientWidth)).toBeLessThan(320)
	await expect(
		detail.getByText('Advanced settings', { exact: true }),
	).toBeHidden()
	await expect(detail.getByText('Delete', { exact: true })).toBeHidden()
	await expect(detail.getByText('Disconnect or delete')).toBeVisible()
	expect(page.url()).toBe(url)
	await expectScrollNear(page, before)

	await detail.getByRole('button', { name: 'Cancel' }).click()
	await expect(name).toHaveCount(0)
	expect(page.url()).toBe(url)
	await expectScrollNear(page, before)

	await edit.click()
	await detail
		.getByRole('textbox', { name: 'Description', exact: true })
		.fill('Edited in place')
	await detail.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(detail.getByText('Edited in place')).toBeVisible()
	await expect(name).toHaveCount(0)
	expect(page.url()).toBe(url)
	await expectScrollNear(page, before)
})

test('a narrow screen keeps the selected credential and filtered return link in view', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const runId = Date.now()
	const user = await seedE2eUser({
		email: `mobile-cred-${runId}@example.com`,
		username: `mobile-cred-${runId}`,
		password: 'deep-link-password',
	})
	await login({ email: user.email, password: user.password, mode: 'login' })
	await seedCredentials(page, user.email, runId)
	await page.setViewportSize({ width: 390, height: 844 })
	await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
	await page.goto(`/@${user.username}/-/credentials?q=TARGET`)
	await waitForClientHydration(page)
	const stack = page.getByRole('button', { name: 'Stack rows' })
	await stack.click()
	await page.getByRole('link', { name: /zz_TARGET_KEY/ }).click()
	await expect(
		page.getByRole('heading', { name: 'zz_TARGET_KEY' }),
	).toBeInViewport()
	await page.getByTestId('credential-edit').click()
	await expect(page.getByLabel('Expires (optional)')).toBeVisible()
	expect(
		await page.evaluate(() => document.documentElement.scrollWidth),
	).toBeLessThanOrEqual(390)
	await page.getByRole('button', { name: 'Cancel', exact: true }).click()
	const access = page
		.locator('summary')
		.filter({ hasText: 'Which packages can use it?' })
	await access.press('Enter')
	await expect(page.getByTestId('credential-access-summary')).toBeVisible()
	expect(
		await page.evaluate(() => document.documentElement.scrollWidth),
	).toBeLessThanOrEqual(390)
	await page.getByRole('link', { name: 'Back to credentials' }).click()
	await expect(
		page.getByRole('searchbox', { name: 'Search credentials' }),
	).toHaveValue('TARGET')
	await expect(page.getByRole('link', { name: /aa_FILLER/ })).toHaveCount(0)
	await expect(stack).toHaveAttribute('aria-pressed', 'true')
})
