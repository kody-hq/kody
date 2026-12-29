import { randomUUID } from 'node:crypto'
import type { Locator } from '@playwright/test'
import { test, expect, waitForClientHydration } from './playwright-utils.ts'

const lines = Array.from({ length: 300 }, (_, index) => `Line ${index + 1}`)

test('a text editor and a CSV table fill the file pane and scroll inside it', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = `pane-fill-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	await page.setViewportSize({ width: 1280, height: 800 })
	await page.goto(`/@${username}/-/files`)
	await waitForClientHydration(page)
	const region = page.getByRole('region', { name: 'Document', exact: true })
	let uploads = 0
	const upload = async (name: string, mimeType: string, content: string) => {
		await page
			.getByRole('button', { name: 'Create', exact: true })
			.last()
			.click()
		const chooser = page.waitForEvent('filechooser')
		await page.getByRole('menuitem', { name: 'Upload files' }).click()
		await (
			await chooser
		).setFiles({ name, mimeType, buffer: Buffer.from(content) })
		// Each finished upload adds its own Open link.
		const open = page
			.getByRole('region', { name: 'Uploads' })
			.getByRole('link', { name: 'Open', exact: true })
		await expect(open).toHaveCount(++uploads)
		await open.last().click()
	}
	// The pane has nothing of its own to scroll, and the box ends near its
	// bottom edge: only the Comment button sits below.
	const expectFilled = async (box: Locator) => {
		await expect
			.poll(() =>
				box.evaluate(
					(element) => element.scrollHeight > element.clientHeight + 100,
				),
			)
			.toBe(true)
		const pane = await region.evaluate((element) => ({
			bottom: element.getBoundingClientRect().bottom,
			scrolls: element.scrollHeight > element.clientHeight + 1,
		}))
		expect(pane.scrolls).toBe(false)
		const bottom = await box.evaluate(
			(element) => element.getBoundingClientRect().bottom,
		)
		expect(pane.bottom - bottom).toBeGreaterThanOrEqual(0)
		expect(pane.bottom - bottom).toBeLessThan(80)
	}

	await upload('Long.txt', 'text/plain', lines.join('\n'))
	const source = region.getByLabel('Document text', { exact: true })
	await expect(source).toHaveValue(/Line 300/)
	await expect(source).toHaveCSS('resize', 'none')
	await expectFilled(source)

	await upload(
		'Long.csv',
		'text/csv',
		'name,score\n' + lines.map((line, index) => `${line},${index}`).join('\n'),
	)
	const table = region.getByRole('table', { name: 'CSV preview', exact: true })
	await expect(table.getByText('Line 300', { exact: true })).toBeAttached()
	await expectFilled(table.locator('xpath=..'))
})
