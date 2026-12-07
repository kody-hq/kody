import type { Page } from '@playwright/test'
import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

function connectionCard(page: Page, label: string) {
	return page.getByRole('article', { name: label, exact: true })
}

async function expectManaged(page: Page, label: string) {
	const card = connectionCard(page, label)
	await expect(card).toHaveAttribute('data-managed', 'true')
	await expect(
		card.getByRole('button', { name: `Disconnect ${label}` }),
	).toBeVisible()
	await expect(card.getByRole('link', { name: `Close ${label}` })).toBeVisible()
}

async function expectViewOnly(page: Page, label: string) {
	const card = connectionCard(page, label)
	await expect(card).not.toHaveAttribute('data-managed')
	await expect(
		card.getByRole('link', { name: `Manage connection ${label}` }),
	).toBeVisible()
	await expect(
		card.getByRole('button', { name: `Disconnect ${label}` }),
	).toHaveCount(0)
}

test('manage mode belongs to one connection and never follows the selection', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 90_000 : 60_000)
	const id = crypto.randomUUID().slice(0, 8)
	const app = `svc-${id}`
	const first = `personal-${id}`
	const second = `work-${id}`
	const user = await seedE2eUser({
		email: `manage-mode-${id}@example.com`,
		username: `manage-mode-${id}`,
	})
	const userId = seedStableUserIdFromEmail(user.email)
	executeE2eD1Command(`
		INSERT INTO user_oauth_apps (user_id, slug, provider, client_id, token_url, authorize_url, flow)
		VALUES ('${userId}', '${app}', '${app}', 'client', 'https://provider.example/token', 'https://provider.example/authorize', 'pkce');
		INSERT INTO user_integrations (user_id, name, app_slug, account_label, description, scopes_json, required_hosts_json, connected_at)
		VALUES
			('${userId}', '${first}', '${app}', 'Personal', '', '[]', '["api.provider.example"]', CURRENT_TIMESTAMP),
			('${userId}', '${second}', '${app}', 'Work', '', '[]', '["api.provider.example"]', CURRENT_TIMESTAMP);
	`)
	await login({ ...user, mode: 'login' })
	const credentials = `/@${user.username}/-/credentials?kind=oauth`
	const integrations = `/@${user.username}/-/integrations`

	// Manage connection A from Credentials.
	await page.goto(credentials)
	await waitForClientHydration(page)
	await page.getByRole('link', { name: first }).first().click()
	await page
		.getByRole('region', { name: `${first} details` })
		.getByRole('link', { name: 'Manage connection' })
		.click()
	await expect(page).toHaveURL(`${integrations}/${first}`)
	await waitForClientHydration(page)
	await expectManaged(page, 'Personal')
	await expectViewOnly(page, 'Work')

	// Selecting connection B afterwards opens it in view mode.
	await page.goto(credentials)
	await waitForClientHydration(page)
	await page.getByRole('link', { name: second }).first().click()
	const secondDetail = page.getByRole('region', { name: `${second} details` })
	await expect(
		secondDetail.getByRole('link', { name: 'Manage connection' }),
	).toBeVisible()

	// The integration row opens the app with every connection in view mode.
	await page.goto(`${integrations}/${first}`)
	await waitForClientHydration(page)
	await expectManaged(page, 'Personal')
	await page.getByRole('link', { name: 'Close Personal' }).click()
	await expect(page).toHaveURL(`${integrations}/apps/${app}`)
	await expectViewOnly(page, 'Personal')
	await expectViewOnly(page, 'Work')

	// Explicitly managing B enters manage mode for B only.
	await connectionCard(page, 'Work')
		.getByRole('link', { name: 'Manage connection Work' })
		.click()
	await expect(page).toHaveURL(`${integrations}/${second}`)
	await expectManaged(page, 'Work')
	await expectViewOnly(page, 'Personal')

	// And managing B from Credentials does the same.
	await page.goto(credentials)
	await waitForClientHydration(page)
	await page.getByRole('link', { name: second }).first().click()
	await secondDetail.getByRole('link', { name: 'Manage connection' }).click()
	await expect(page).toHaveURL(`${integrations}/${second}`)
	await expectManaged(page, 'Work')
	await expectViewOnly(page, 'Personal')
})
