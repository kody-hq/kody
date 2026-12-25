import { randomUUID } from 'node:crypto'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('a link to a file that is gone opens Files with a notice instead of an error page', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 60_000)
	const username = `missing-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })

	const response = await page.goto(`/@${username}/-/files?file=${randomUUID()}`)
	expect(response?.status()).toBe(200)
	await waitForClientHydration(page)
	await expect(page).toHaveTitle('Files')
	await expect(page.getByRole('alert')).toHaveText(
		'This file is not available. It may have been deleted, or you may not have access to it.',
	)
	// Files itself still works: the person can go on from here.
	await expect(
		page.getByRole('button', { name: 'Create', exact: true }).last(),
	).toBeVisible()

	// A cut-off file ID opens Files too.
	const damaged = await page.goto(`/@${username}/-/files?file=not-an-id`)
	expect(damaged?.status()).toBe(200)
	await expect(page).toHaveTitle('Files')
	await expect(page.getByRole('alert')).toHaveCount(0)
})
