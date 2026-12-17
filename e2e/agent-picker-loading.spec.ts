import {
	createRequestGate,
	expect,
	test,
	waitForClientHydration,
} from './playwright-utils.ts'

test('the agent picker works while connection badges are loading', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const user = await seedE2eUser()
	await login({ ...user, mode: 'login' })
	const cursor = page.getByRole('link', { name: 'Cursor', exact: true })
	const gate = createRequestGate()
	const requested = createRequestGate()
	const isConnectionsList = (url: URL) => {
		const prefix = '/_serverFn/'
		return (
			url.pathname.startsWith(prefix) &&
			Buffer.from(url.pathname.slice(prefix.length), 'base64url')
				.toString()
				.includes('loadConnectionsPage') &&
			decodeURIComponent(url.search).includes('"list"')
		)
	}
	await page.route(isConnectionsList, async (route) => {
		requested.resolve()
		await gate.promise
		await route.continue()
	})

	try {
		await page.goto(`/@${user.username}/-/agents/new`)
		await waitForClientHydration(page)
		await requested.promise
		await expect(cursor).toBeVisible()
		await expect(cursor).toBeEnabled()
	} finally {
		gate.resolve()
	}

	await cursor.click()
	await expect(
		page.getByRole('heading', { name: /connect cursor/i }),
	).toBeVisible()
})

test('Agents copies an MCP URL for the org on the page', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const user = await seedE2eUser()
	await login({ ...user, mode: 'login' })
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
	await page.goto(`/@${user.username}/-/agents`)
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Copy MCP URL' }).click()
	await expect(
		page.getByRole('status').filter({ hasText: 'Copied' }),
	).toHaveCount(1)
	const url = new URL(await page.evaluate(() => navigator.clipboard.readText()))
	expect(url.pathname).toBe('/mcp')
	expect(url.searchParams.get('org')).toBe(user.username)
})
