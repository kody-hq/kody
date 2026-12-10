import { randomUUID } from 'node:crypto'
import type { Route } from '@playwright/test'
import {
	createRequestGate,
	expect,
	test,
	waitForClientHydration,
} from './playwright-utils.ts'

test('opening storage settings keeps the Files toolbar and dialog frame steady while loading', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 60_000)
	const username = `storage-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	await page.goto(`/@${username}/-/files`)
	await waitForClientHydration(page)

	const gear = page.getByRole('button', {
		name: 'Storage settings',
		exact: true,
		includeHidden: true,
	})
	await expect(gear).toBeVisible()
	const gearBefore = await gear.boundingBox()

	const gate = createRequestGate()
	const hold = async (route: Route) => {
		await gate.promise
		await route.continue()
	}
	await page.route('**/file-storage-settings.tsx*', hold)
	await page.route('**/_serverFn/**', hold)
	const dialog = page.getByRole('dialog', { name: 'File storage' })
	const loading = page.getByRole('status', { name: 'Opening storage settings' })
	try {
		await gear.click()
		await expect(loading).toBeVisible()
		expect(await gear.boundingBox()).toEqual(gearBefore)
		await expect(dialog).toBeVisible()
		await expect(
			dialog.getByRole('status', { name: 'Opening storage settings' }),
		).toBeVisible()
		const dialogBefore = await dialog.boundingBox()

		gate.resolve()
		await expect(dialog.getByLabel('Bucket', { exact: true })).toBeVisible()
		expect(await dialog.boundingBox()).toEqual(dialogBefore)
		expect(await gear.boundingBox()).toEqual(gearBefore)
	} finally {
		gate.resolve()
	}
})
