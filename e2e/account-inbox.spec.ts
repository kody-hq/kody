import { randomUUID } from 'node:crypto'
import {
	buildSeedTeamOrgSql,
	seedStableUserIdFromEmail,
} from '../tools/seed-sql.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('the Inbox gathers every workspace on one page', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const owner = await seedE2eUser()
	const member = await seedE2eUser()
	const team = `waiting-${Date.now()}`
	executeE2eD1Command(
		buildSeedTeamOrgSql({
			slug: team,
			ownerEmail: owner.email,
			memberEmail: member.email,
		}),
	)
	const person = seedStableUserIdFromEmail(owner.email)
	const personal = randomUUID()
	const shared = randomUUID()
	const now = new Date().toISOString()
	executeE2eD1Command(`INSERT INTO approval_bundles (id,org_id,person_user_id,note,items_json,created_at) VALUES
		('${personal}','${person}','${person}','Review calendar access','[]','${now}'),
		('${shared}',(SELECT id FROM orgs WHERE slug = '${team}'),'${person}','Review deploy access','[]','${now}')`)
	await login({ email: owner.email, password: owner.password, mode: 'login' })
	// Old links and invite emails still land here.
	await page.goto('/account/waiting')
	await expect(page).toHaveURL('/account/inbox')
	await page.goto('/account')
	await waitForClientHydration(page)
	await page
		.getByRole('navigation', { name: 'Account sections' })
		.getByRole('link', { name: 'Inbox', exact: true })
		.click()
	await expect(page).toHaveURL('/account/inbox')
	await expect(
		page.getByRole('heading', { level: 1, name: 'Inbox' }),
	).toBeVisible()

	const workspaces = page.getByTestId('waiting-workspace')
	const mine = workspaces.filter({ hasText: 'Review calendar access' })
	const theirs = workspaces.filter({ hasText: 'Review deploy access' })
	// Each request opens in the workspace it belongs to.
	await expect(mine.getByRole('heading', { name: 'Personal' })).toBeVisible()
	await expect(
		mine.getByRole('link', { name: /Review approvals from/ }),
	).toHaveAttribute('href', `/@${owner.username}/-/approvals/${personal}`)
	await expect(
		theirs.getByRole('link', { name: /Review approvals from/ }),
	).toHaveAttribute('href', `/@${team}/-/approvals/${shared}`)
	// Getting-started reminders are about the person, so they show once.
	await expect(mine.getByTestId('waiting-item-first-use').first()).toBeVisible()
	await expect(theirs.getByTestId('waiting-item-first-use')).toHaveCount(0)

	await theirs.getByRole('link', { name: /Review approvals from/ }).click()
	await expect(page.getByTestId('approval-bundle-note')).toContainText(
		'Review deploy access',
	)
})
