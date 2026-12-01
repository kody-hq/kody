import type { Page } from '@playwright/test'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

function saved(page: Page) {
	return page.waitForResponse(
		(response) =>
			response.request().method() === 'POST' &&
			response.url().includes('/_serverFn/') &&
			response.ok(),
	)
}

test('notification settings persist cells and category switches, keep locked rows on, and explain labels', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const user = await seedE2eUser()
	await login({ ...user, mode: 'login' })
	await page.goto('/account')
	await waitForClientHydration(page)
	await page.getByRole('link', { name: 'Notifications', exact: true }).click()
	await expect(page).toHaveURL(/\/account\/notifications$/)
	await expect(
		page.getByRole('heading', { level: 1, name: 'Notifications' }),
	).toBeVisible()

	const signInEmail = page.getByRole('switch', {
		name: 'New browser sign-in, Email (required)',
	})
	await expect(signInEmail).toBeChecked()
	await expect(signInEmail).toBeDisabled()

	// The category control is a checkbox while mixed and a switch otherwise.
	const tips = page.locator(
		'[aria-label^="All optional notifications in Tips & news"]',
	)
	await expect(tips).toHaveAttribute('aria-checked', 'mixed')

	const newsletter = page.getByRole('switch', {
		name: 'Kody newsletter, Email',
		exact: true,
	})
	await expect(newsletter).not.toBeChecked()
	await Promise.all([saved(page), newsletter.click()])
	await expect(newsletter).toBeChecked()

	await Promise.all([saved(page), tips.click()])
	await expect(tips).toHaveAttribute('aria-checked', 'true')
	await page.reload()
	await waitForClientHydration(page)
	await expect(tips).toHaveAttribute('aria-checked', 'true')
	await expect(newsletter).toBeChecked()

	await Promise.all([saved(page), tips.click()])
	await expect(tips).toHaveAttribute('aria-checked', 'false')
	await page.reload()
	await waitForClientHydration(page)
	await expect(newsletter).not.toBeChecked()
	await expect(
		page.getByRole('switch', { name: 'Welcome from Kent, Email (required)' }),
	).toBeChecked()

	await page
		.getByRole('button', { name: 'About Machine access warnings' })
		.hover()
	await expect(page.locator('#tip-context_elevation-desktop')).toContainText(
		'Your agent sees this in search and execute results',
	)
	await expect(page.locator('#tip-context_elevation-desktop')).toBeVisible()
})
