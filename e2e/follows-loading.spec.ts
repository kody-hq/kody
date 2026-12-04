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
