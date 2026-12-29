import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('Follows shows the list before requesting recent updates', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const user = await seedE2eUser()
	await login({ ...user, mode: 'login' })
	await page.setViewportSize({ width: 1280, height: 200 })
	let warningReads = 0
	let updateReads = 0
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		const prefix = '/_serverFn/'
		if (!path.startsWith(prefix)) return
		const name = Buffer.from(path.slice(prefix.length), 'base64url').toString()
		if (name.includes('loadOrgFollowWarnings')) warningReads++
		if (name.includes('loadOrgFollowUpdates')) updateReads++
	})
	await page.goto(`/@${user.username}/-/follows`)
	await waitForClientHydration(page)
	await expect(page.getByTestId('org-follows-empty')).toBeVisible()
	expect(updateReads).toBe(0)
	expect(warningReads).toBe(0)

	await page
		.locator('[data-page-section="Recent updates"]')
		.scrollIntoViewIfNeeded()
	await expect(
		page.getByText('Nothing yet. Unhandled new versions', { exact: false }),
	).toBeVisible()
	expect(updateReads).toBe(1)
	expect(warningReads).toBe(0)
})

test('a follow opens on its own page and returns to the same row', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const user = await seedE2eUser()
	await login({ ...user, mode: 'login' })
	const owner = seedStableUserIdFromEmail(user.email)
	const id = crypto.randomUUID()
	const name = `@${user.username}/example`
	executeE2eD1Command(`
		INSERT INTO follows
			(id, follower_org_id, creator_user_id, target_kind, target_id, target_owner_id, target_name, created_at, updated_at)
		SELECT '${id}', personal_org_id, stable_user_id, 'repo', '${id}', personal_org_id, '${name}', datetime('now'), datetime('now')
		FROM users WHERE stable_user_id = '${owner}';
	`)
	try {
		await page.goto(`/@${user.username}/-/follows`)
		await waitForClientHydration(page)
		const details = page.getByRole('link', { name: `Details for ${name}` })
		await details.click()
		await expect(page.getByTestId('org-follows')).toHaveCount(0)
		await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
		await expect(page.getByText('Event topics')).toBeVisible()
		await page.getByRole('link', { name: 'Back to follows' }).click()
		await expect(details).toBeFocused()
		await page.goForward()
		await page.getByTestId('org-follow-unfollow').click()
		await page.getByRole('button', { name: 'Confirm unfollow' }).click()
		await expect(page.getByTestId('org-follows-empty')).toBeVisible()
	} finally {
		executeE2eD1Command(`DELETE FROM follows WHERE id = '${id}';`)
	}
})
