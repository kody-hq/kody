import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('team assignment statuses are announced without moving the Teams page', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const runId = Date.now()
	const owner = await seedE2eUser({
		email: `team-status-${runId}@example.com`,
		username: `team-status-${runId}`,
	})
	const ownerId = seedStableUserIdFromEmail(owner.email)
	const orgId = `org-team-status-${runId}`
	const orgSlug = `team-status-org-${runId}`
	const now = new Date().toISOString()
	executeE2eD1Command(`
INSERT INTO orgs (id, slug, display_name, created_by_user_id, created_at, updated_at)
VALUES ('${orgId}', '${orgSlug}', 'Status Org', '${ownerId}', '${now}', '${now}');
INSERT INTO org_memberships (org_id, user_id, role, created_at)
VALUES ('${orgId}', '${ownerId}', 'owner', '${now}');
INSERT INTO teams (id, org_id, slug, name, created_at, updated_at)
VALUES ('team-status-${runId}', '${orgId}', 'writers', 'Writers', '${now}', '${now}');
`)
	await login({ ...owner, mode: 'login' })
	await page.goto(`/@${orgSlug}/-/teams`)
	await waitForClientHydration(page)

	const card = page.getByTestId('org-team')
	const cardTop = () =>
		card.evaluate((el) => el.getBoundingClientRect().top + window.scrollY)
	const initialTop = await cardTop()
	const status = page.getByRole('status')

	await card.getByRole('combobox', { name: 'Add member to Writers' }).click()
	await page.getByRole('option', { name: `@${owner.username}` }).click()
	await card.getByRole('button', { name: 'Add', exact: true }).click()
	await expect(
		status.filter({ hasText: 'Member added to the team.' }),
	).toBeVisible()
	expect(await cardTop()).toBe(initialTop)

	await card.getByRole('button', { name: 'Remove' }).click()
	await card.getByRole('button', { name: 'Confirm remove' }).click()
	await expect(
		status.filter({ hasText: 'Member removed from the team.' }),
	).toBeVisible()
	await expect(card).toContainText('No members on this team.')
	expect(await cardTop()).toBe(initialTop)

	await card.getByTestId('org-team-invite-link-create').click()
	await expect(
		status.filter({ hasText: /Team invite link (copied|created)/ }),
	).toBeVisible()
	expect(await cardTop()).toBe(initialTop)
})
