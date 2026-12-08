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
		const picker = page.getByTestId('account-connections-agent-grid')
		await expect(picker).toBeVisible()
		await expect(picker.getByTestId('onboarding-agent-cursor')).toBeEnabled()
	} finally {
		gate.resolve()
	}

	await page.getByTestId('onboarding-agent-cursor').click()
	await expect(
		page.getByTestId('account-connections-agent-instructions'),
	).toBeVisible()
})
