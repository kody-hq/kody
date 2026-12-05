import { randomUUID } from 'node:crypto'
import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('Connected apps loads each panel and revoke options when needed', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const user = await seedE2eUser()
	const grantId = randomUUID()
	executeE2eD1Command(`INSERT INTO package_app_oauth_grants
		(id, person_id, org_username, kody_id, scopes, created_at)
		VALUES ('${grantId}', '${seedStableUserIdFromEmail(user.email)}', 'missing-publisher', 'demo-app', 'profile need:calendar', '2026-01-01T00:00:00.000Z');`)
	await login({ ...user, mode: 'login' })
	await page.setViewportSize({ width: 1280, height: 200 })
	const sectionReads: Array<string> = []
	let revokeOptionReads = 0
	page.on('request', (request) => {
		const url = new URL(request.url())
		const prefix = '/_serverFn/'
		if (!url.pathname.startsWith(prefix)) return
		const name = Buffer.from(
			url.pathname.slice(prefix.length),
			'base64url',
		).toString()
		if (name.includes('loadConnectedAppsSection'))
			sectionReads.push(decodeURIComponent(url.search))
		if (name.includes('loadConnectedAppRevokeOptions')) revokeOptionReads++
	})

	await page.goto('/account/connected-apps')
	await waitForClientHydration(page)
	await expect(
		page.getByText('You have no approvals to run apps as you.'),
	).toBeVisible()
	expect(sectionReads).toEqual([])

	await page
		.getByRole('region', { name: 'Apps you signed in to' })
		.scrollIntoViewIfNeeded()
	const row = page.getByTestId('connected-app')
	await expect(row.getByText('demo-app', { exact: true })).toBeVisible()
	expect(revokeOptionReads).toBe(0)
	await row.getByRole('button', { name: 'Revoke demo-app' }).click()
	await expect(
		row.getByRole('button', { name: 'Confirm revoke demo-app' }),
	).toBeEnabled()
	expect(revokeOptionReads).toBe(1)
	await row.getByRole('button', { name: 'Cancel' }).click()
	const calendarScope = 'Use your own data or credentials: calendar'
	await row.getByRole('button', { name: `Revoke ${calendarScope}` }).click()
	await expect(
		row.getByRole('button', { name: `Confirm revoke ${calendarScope}` }),
	).toBeEnabled()
	expect(revokeOptionReads).toBe(2)
	await row.getByRole('button', { name: 'Cancel' }).click()
	expect(sectionReads.filter((read) => read.includes('sign-ins'))).toHaveLength(
		1,
	)

	await page
		.getByRole('region', { name: 'Connected agents' })
		.scrollIntoViewIfNeeded()
	await expect(
		page.getByText('No agents are connected to your Kody account.'),
	).toBeVisible()
	expect(sectionReads.filter((read) => read.includes('agents'))).toHaveLength(1)
})
