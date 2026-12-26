import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test, expect, waitForClientHydration } from './playwright-utils.ts'

test('a viewer loading mark stays in the middle of the file pane', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = `viewer-loading-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	await page.setViewportSize({ width: 1280, height: 800 })
	await page.goto(`/@${username}/-/files`)
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	const chooser = page.waitForEvent('filechooser')
	await page.getByRole('menuitem', { name: 'Upload files' }).click()
	await (
		await chooser
	).setFiles({
		name: 'launch.zip',
		mimeType: 'application/zip',
		buffer: readFileSync(resolve('e2e/fixtures/files/launch.zip')),
	})
	await page
		.getByRole('region', { name: 'Uploads' })
		.getByRole('link', { name: 'Open', exact: true })
		.click()
	const region = page.getByRole('region', { name: 'Document', exact: true })
	await expect(
		region.getByRole('region', { name: 'Archive contents' }),
	).toBeVisible()

	// Hold the archive's bytes back, so the viewer's own loading state stays up.
	let release: () => void = () => {}
	const held = new Promise<void>((resolve) => (release = resolve))
	await page.route('**/file-assets/**', async (route) => {
		await held
		await route.continue()
	})
	await page.reload()
	const loading = region.getByRole('status', { name: 'Loading archive…' })
	await expect(loading).toBeVisible()
	// The mark's box reaches the bottom of the pane: it is centred in the pane,
	// not in a short strip at its top edge.
	const pane = (await region.boundingBox())!
	const box = (await loading.boundingBox())!
	expect(box.height).toBeGreaterThan(pane.height / 2)
	expect(Math.abs(box.y + box.height - (pane.y + pane.height))).toBeLessThan(2)
	release()
	await expect(
		region.getByRole('region', { name: 'Archive contents' }),
	).toBeVisible()
})
