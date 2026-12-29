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
		await expect(dialog.getByText('Advanced', { exact: true })).toBeVisible()
		await expect(dialog.getByLabel('Bucket', { exact: true })).toHaveCount(0)
		await dialog.getByText('Advanced', { exact: true }).click()
		await expect(dialog.getByLabel('Bucket', { exact: true })).toBeVisible()
		expect(await dialog.boundingBox()).toEqual(dialogBefore)
		expect(await gear.boundingBox()).toEqual(gearBefore)
	} finally {
		gate.resolve()
	}
})

test('Files storage setup prompts target the org whose settings are open', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 60_000)
	const suffix = randomUUID().slice(0, 8)
	const username = `storage-${suffix}`
	const orgSlug = `storage-team-${suffix}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
	await page.goto('/account/organizations/new')
	await waitForClientHydration(page)
	await page.getByLabel('Name').fill(`Storage Team ${suffix}`)
	await expect(page.getByLabel('Handle')).toHaveValue(orgSlug)
	await page
		.getByRole('button', { name: 'Create organization', exact: true })
		.click()
	await page.getByRole('button', { name: 'Yes, create organization' }).click()
	await expect(page).toHaveURL(new RegExp(`/@${orgSlug}/-/home$`))
	await page
		.getByRole('navigation', { name: 'Workspace sections' })
		.locator(`a[href="/@${orgSlug}/-/files"]`)
		.click()
	await expect(page).toHaveURL(new RegExp(`/@${orgSlug}/-/files$`))
	await page
		.getByRole('button', { name: 'Storage settings', exact: true })
		.click()
	const dialog = page.getByRole('dialog', { name: 'File storage' })
	await expect(
		dialog.getByRole('heading', { name: 'Workspace storage', exact: true }),
	).toBeVisible()
	await expect(
		dialog.getByText(/^[\d.,<]+ [KMGT]?B of [\d.,]+ [KMGT]?B used$/),
	).toBeVisible()
	await dialog.getByRole('button', { name: 'Set up automatic cleanup' }).click()
	await expect(dialog.getByText(/Existing items get 30 days/)).toBeVisible()
	await dialog.getByRole('button', { name: 'Turn on 30-day cleanup' }).click()
	await expect(dialog.getByText('30-day cleanup is on')).toBeVisible()
	await dialog.getByRole('button', { name: 'Turn off cleanup' }).click()
	await expect(
		dialog.getByRole('button', { name: 'Set up automatic cleanup' }),
	).toBeVisible()
	await dialog.getByText('Advanced', { exact: true }).click()
	for (const [label, provider] of [
		['R2', 'Cloudflare R2'],
		['S3', 'Amazon S3'],
		['B2', 'Backblaze B2'],
		['Spaces', 'DigitalOcean Spaces'],
	]) {
		await dialog
			.getByRole('button', { name: `Copy ${label} setup prompt` })
			.click()
		await expect(
			dialog.getByText(`${provider} setup prompt copied.`),
		).toBeVisible()
		const prompt = await page.evaluate(() => navigator.clipboard.readText())
		expect(prompt).toContain(`Do this in the Kody org @${orgSlug}.`)
		expect(prompt).toContain(`?org=${orgSlug}`)
		expect(prompt).not.toContain(`?org=${username}`)
		expect(prompt).toContain(provider)
	}
})
