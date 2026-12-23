import { randomUUID } from 'node:crypto'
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

test('Chat browser alerts stay off after enabling the experiment until the person chooses them', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'notify-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/account/notifications')
	await waitForClientHydration(page)
	const category = page.getByRole('checkbox', {
		name: /^All optional notifications in Chat/,
	})
	await expect(
		page.getByRole('heading', { level: 1, name: 'Notifications' }),
	).toBeVisible()
	await expect(category).toHaveCount(0)
	await page.goto('/@' + username + '/-/chat')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Turn on Kody Chat' }).click()
	await expect(
		page.getByRole('link', { name: 'Chat Experiment' }),
	).toBeVisible()
	await page.goto('/account/notifications')
	await waitForClientHydration(page)
	const alerts = [
		'Mentions and direct messages',
		'Other messages',
		'Invitations',
	].map((label) =>
		page.getByRole('switch', { name: label + ', Browser', exact: true }),
	)
	// Phones start on, but only reach a phone that allowed Kody's alerts.
	await expect(
		page.getByRole('switch', {
			name: 'Mentions and direct messages, App',
			exact: true,
		}),
	).toBeChecked()
	for (const alert of alerts) await expect(alert).not.toBeChecked()
	// Change the account preferences without prompting to enroll a real device.
	await Promise.all([saved(page), category.click()])
	await page.reload()
	await waitForClientHydration(page)
	for (const alert of alerts) await expect(alert).toBeChecked()
	await Promise.all([saved(page), alerts[1]!.click()])
	await page.reload()
	await waitForClientHydration(page)
	await expect(alerts[0]!).toBeChecked()
	await expect(alerts[1]!).not.toBeChecked()
	await expect(alerts[2]!).toBeChecked()
	// Check room-level and account-level choices separately, without enrolling this browser.
	await page.goto('/@' + username + '/-/chat')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create room', exact: true }).click()
	const dialog = page.getByRole('dialog')
	await dialog.getByLabel('Room name').fill('Signal')
	await dialog.getByRole('button', { name: 'Create room' }).click()
	const bell = page.getByRole('button', { name: /Notifications: / })
	await bell.click()
	await page.getByRole('menuitemradio', { name: 'Muted' }).click()
	await expect(bell).toHaveAccessibleName('Notifications: Muted')
	await page.setViewportSize({ width: 375, height: 740 })
	await bell.click()
	await page.getByRole('menuitem', { name: 'Device notifications…' }).click()
	const other = dialog.getByRole('switch', { name: 'Other messages' })
	await expect(other).not.toBeChecked()
	await expect(
		dialog.getByRole('switch', { name: 'Invitations' }),
	).toBeChecked()
	await expect(dialog.getByText(/stays muted/)).toBeVisible()
	await other.click()
	await expect(other).toBeChecked()
	await dialog.getByRole('button', { name: 'Done' }).click()
	await expect(bell).toHaveAccessibleName('Notifications: Muted')
	await page.goto('/account/notifications')
	await waitForClientHydration(page)
	await expect(alerts[1]!).toBeChecked()
})
