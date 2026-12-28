import type { Page, Request } from '@playwright/test'
import { addMcpServerThroughUi } from './account-fixtures.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

function trackWrites(page: Page) {
	const writes: Array<string> = []
	const origin = new URL(page.url()).origin
	const onRequest = (request: Request) => {
		if (request.method() !== 'GET' && new URL(request.url()).origin === origin)
			writes.push(request.url())
	}
	page.on('request', onRequest)
	return {
		writes,
		stop: () => page.off('request', onRequest),
	}
}

test('manage mode belongs to one server, and Close or Escape leave it without an action', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 90_000)
	const runId = Date.now()
	const user = await seedE2eUser({
		email: `mcp-manage-${runId}@example.com`,
		username: `mcp-manage-${runId}`,
		password: 'mcp-manage-password',
	})
	await login({ email: user.email, password: user.password, mode: 'login' })
	const alphaName = `alpha-${runId}`
	const betaName = `beta-${runId}`
	const alphaId = await addMcpServerThroughUi(page, user.username, alphaName)
	const betaId = await addMcpServerThroughUi(page, user.username, betaName)
	const credentialsPath = `/@${user.username}/-/credentials`

	async function manageAlpha(query = '') {
		await page.goto(`${credentialsPath}/${alphaId}?kind=mcp${query}`)
		await waitForClientHydration(page)
		await page
			.getByRole('region', { name: `${alphaName} details` })
			.getByRole('link', { name: 'Manage server' })
			.click()
		await expect(page).toHaveURL(new RegExp(`/mcp-servers/${alphaId}`))
		const manage = page.getByRole('region', { name: `${alphaName} details` })
		await expect(
			manage.getByRole('button', { name: 'Reconnect' }),
		).toBeVisible()
		return manage
	}

	// Managing one server and then picking another opens the other read-only.
	await manageAlpha()
	await expect(
		page.getByRole('region', { name: 'Connected MCP servers' }),
	).toHaveCount(0)
	await page.getByRole('link', { name: 'Back to MCP servers' }).click()
	await page
		.getByRole('table', { name: 'Credentials', exact: true })
		.getByRole('link', { name: new RegExp(betaName) })
		.click()
	await expect(page).toHaveURL(new RegExp(`/credentials/${betaId}\\?kind=mcp$`))
	const beta = page.getByRole('region', { name: `${betaName} details` })
	await expect(beta.getByRole('link', { name: 'Manage server' })).toBeVisible()
	await expect(beta.getByText('Ready', { exact: true })).toHaveCount(0)
	await expect(beta.getByText(/Open Manage server to check/)).toBeVisible()
	await expect(page.getByRole('button', { name: 'Reconnect' })).toHaveCount(0)
	await expect(page.getByRole('button', { name: 'Remove' })).toHaveCount(0)

	// Close returns to the read-only view and sends no write.
	let manage = await manageAlpha()
	const close = manage.getByRole('link', { name: 'Close' })
	// Close sits in the action row, which renders it in every state.
	await expect(
		close.locator('xpath=..').getByRole('button', { name: 'Reconnect' }),
	).toBeVisible()
	let tracker = trackWrites(page)
	await close.click()
	await expect(page).toHaveURL(
		new RegExp(`/credentials/${alphaId}\\?kind=mcp$`),
	)
	const alphaView = page.getByRole('region', { name: `${alphaName} details` })
	await expect(
		alphaView.getByRole('link', { name: 'Manage server' }),
	).toBeVisible()
	await expect(page.getByRole('button', { name: 'Reconnect' })).toHaveCount(0)
	tracker.stop()
	expect(tracker.writes).toEqual([])

	// Escape returns to the same filtered credential and the control that opened Manage.
	manage = await manageAlpha('&q=alpha')
	tracker = trackWrites(page)
	await manage.getByRole('button', { name: 'Reconnect' }).focus()
	await page.keyboard.press('Escape')
	await expect(page).toHaveURL(
		new RegExp(`/credentials/${alphaId}\\?kind=mcp&q=alpha$`),
	)
	await expect(
		alphaView.getByRole('link', { name: 'Manage server' }),
	).toBeFocused()
	tracker.stop()
	expect(tracker.writes).toEqual([])

	// The server is still there and still enabled.
	manage = await manageAlpha()
	await expect(manage.getByRole('button', { name: 'Disable' })).toBeVisible()
})
