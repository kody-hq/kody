import { maxBrowserAccounts } from '../packages/worker/universal/account-switching.ts'
import { setTimeout as delay } from 'node:timers/promises'
import {
	createRequestGate,
	expect,
	test,
	waitForClientHydration,
	type Page,
} from './playwright-utils.ts'

async function openAccountMenu(page: Page) {
	await waitForClientHydration(page)
	await page.getByTestId('account-menu').click()
	return page.getByTestId('account-menu-panel')
}

async function openAccounts(page: Page) {
	const menu = await openAccountMenu(page)
	await menu.getByTestId('switch-account').click()
	await expect(menu.getByLabel('Accounts', { exact: true })).toBeVisible()
	return menu
}

async function openAddAccount(page: Page) {
	const picker = await openAccounts(page)
	await picker.getByRole('menuitem', { name: 'Add account' }).click()
	// A server action starts a full document navigation. Wait for that
	// document to commit before checking its hydration marker.
	await page.waitForURL(/\/login\?intent=add-account$/, {
		waitUntil: 'commit',
		timeout: 20_000,
	})
	await waitForClientHydration(page)
}

test('logging out of the last account wins over a stale account reload', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(60_000)
	const user = await seedE2eUser()
	await login({ email: user.email, password: user.password, mode: 'login' })

	const releaseRead = createRequestGate()
	const readStarted = createRequestGate()
	const readHandled = createRequestGate()
	await page.route(
		'**/login',
		async (route) => {
			await delay(10_500)
			await route.continue()
		},
		{ times: 1 },
	)
	await page.route('**/_serverFn/**', async (route) => {
		const id = new URL(route.request().url()).pathname.slice(
			'/_serverFn/'.length,
		)
		const serverFn = Buffer.from(id, 'base64url').toString()
		if (serverFn.includes('"export":"verifySession_createServerFn_handler"')) {
			readStarted.resolve()
			await releaseRead.promise
			try {
				const response = await route.fetch()
				expect(response.headers().location).toBe('/account')
				await route.fulfill({ response })
			} finally {
				readHandled.resolve()
			}
			return
		}
		if (serverFn.includes('"export":"signOut_createServerFn_handler"')) {
			const response = await route.fetch()
			releaseRead.resolve()
			await readHandled.promise
			await route.fulfill({ response })
			return
		}
		await route.continue()
	})

	await page.goto('/account')

	try {
		const menu = await openAccountMenu(page)
		await page.evaluate(() => window.dispatchEvent(new Event('focus')))
		await readStarted.promise
		await menu.getByRole('menuitem', { name: 'Log out' }).click()
		await expect(page).toHaveURL(/\/login$/, { timeout: 20_000 })
		await expect(
			page.getByRole('heading', { name: 'Welcome back' }),
		).toBeVisible()
	} finally {
		releaseRead.resolve()
	}

	await page.goto('/account')
	await expect(page).toHaveURL(/\/login\?redirectTo=%2Faccount$/)
})

test('adds a password account, scopes organizations to the active account, and signs out', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(90_000)
	const suffix = Date.now()
	const first = await seedE2eUser({
		email: `browser-first-${suffix}@example.test`,
		username: `browser-first-${suffix}`,
		password: 'test-first-password',
	})
	const second = await seedE2eUser({
		email: `browser-second-${suffix}@example.test`,
		username: `browser-second-${suffix}`,
		password: 'test-second-password',
	})
	await page.setViewportSize({ width: 1440, height: 900 })
	await login({ email: first.email, password: first.password, mode: 'login' })
	await page.goto('/account')

	async function addSecond(testRestart = false) {
		await openAddAccount(page)
		await expect(
			page.getByRole('button', { name: 'Sign in with another device' }),
		).toHaveCount(0)
		await page.locator('input[name=email]').fill(second.email)
		if (testRestart) {
			const signIn = page.getByRole('button', { name: 'Sign in', exact: true })
			const restart = page.getByRole('button', { name: 'Start again' })
			await expect(restart).toBeHidden()
			await page.locator('input[name=password]').fill('incorrect-password')
			await signIn.click()
			await expect(restart).toBeVisible()
			await expect(
				page.getByRole('button', { name: 'Sign in with another device' }),
			).toHaveCount(0)
			await expect(page.getByRole('alert')).toContainText(/email or password/i)
			await expect(signIn).toBeDisabled()
			await expect(page.locator('input[name=email]')).toHaveValue(second.email)
			expect(
				(await page.context().cookies()).some(({ name }) =>
					/^(?:__Host-)?kody_add_account$/.test(name),
				),
			).toBe(false)
			await restart.click()
			await expect(restart).toBeHidden()
			await expect(signIn).toBeEnabled()
			await expect(page.locator('input[name=email]')).toHaveValue(second.email)
			expect(
				(await page.context().cookies()).some(({ name }) =>
					/^(?:__Host-)?kody_add_account$/.test(name),
				),
			).toBe(true)
		}
		await page.locator('input[name=password]').fill(second.password)
		await page.getByRole('button', { name: 'Sign in', exact: true }).click()
		await expect(page).toHaveURL(/\/account$/)
	}

	await addSecond(true)
	await addSecond()
	const accounts = await openAccounts(page)
	await expect(
		accounts.getByText(`@${second.username}`, { exact: true }),
	).toHaveCount(1)
	await accounts
		.getByRole('menuitem', { name: new RegExp(first.username) })
		.click()
	await expect(page.getByTestId('account-menu')).toHaveAccessibleName(
		new RegExp(first.username, 'i'),
	)

	const otherTab = await page.context().newPage()
	try {
		await otherTab.goto('/account')
		await waitForClientHydration(otherTab)
		const hinted = `/account?authuser=${second.username}&keep=1#details`
		await page.goto(hinted)
		await expect(page).toHaveURL(/\/account\?keep=1#details$/)
		await expect(page.getByTestId('account-menu')).toHaveAccessibleName(
			new RegExp(second.username, 'i'),
		)
		await expect(otherTab.getByTestId('account-menu')).toHaveAccessibleName(
			new RegExp(second.username, 'i'),
		)
		await page.goto(`/account?authuser=${first.username}`)
		await expect(page.getByTestId('account-menu')).toHaveAccessibleName(
			new RegExp(first.username, 'i'),
		)
		await expect(otherTab.getByTestId('account-menu')).toHaveAccessibleName(
			new RegExp(first.username, 'i'),
		)
		const denied = await page.goto(
			`/@${first.username}/-/files?authuser=${second.username}`,
		)
		expect(denied?.status()).toBe(404)
		await expect(otherTab.getByTestId('account-menu')).toHaveAccessibleName(
			new RegExp(second.username, 'i'),
		)
		await page.goto(`/account?authuser=${first.username}`)
		await expect(page.getByTestId('account-menu')).toHaveAccessibleName(
			new RegExp(first.username, 'i'),
		)
		// The switch reloads the other tab. Closing it as that reload starts can
		// hang until the test times out.
		await expect(otherTab.getByTestId('account-menu')).toHaveAccessibleName(
			new RegExp(first.username, 'i'),
		)
		await waitForClientHydration(otherTab)
	} finally {
		await otherTab.close()
	}

	const menu = await openAccountMenu(page)
	const orgs = menu.getByLabel('Organizations')
	await expect(
		orgs.getByText(`@${first.username}`, { exact: true }),
	).toBeVisible()
	await expect(
		orgs.getByText(`@${second.username}`, { exact: true }),
	).toHaveCount(0)
	await menu.getByRole('menuitem', { name: 'Log out' }).click()
	await expect(page.getByTestId('account-menu')).toHaveAccessibleName(
		new RegExp(second.username, 'i'),
	)

	await page.goto(`/@${second.username}/-/overview`)
	await waitForClientHydration(page)
	const tiles = page.getByRole('navigation', {
		name: 'Organizations',
		exact: true,
	})
	await expect(
		tiles.getByRole('link', { name: new RegExp(second.username) }),
	).toBeVisible()
	await expect(
		tiles.getByRole('link', { name: new RegExp(first.username) }),
	).toHaveCount(0)
})

test('caps the picker at five accounts and switches from the mobile menu', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(180_000)
	const suffix = Date.now()
	const users = []
	for (let index = 0; index < maxBrowserAccounts; index++) {
		const username = `browser-cap-${index}-${suffix}`
		users.push(
			await seedE2eUser({
				username,
				email: `${username}@example.test`,
				password: 'test-browser-cap-password',
			}),
		)
	}
	const [first, ...others] = users
	if (!first) throw new Error('Expected a seeded account')
	await page.setViewportSize({ width: 1440, height: 900 })
	await login({ email: first.email, password: first.password, mode: 'login' })
	await page.goto('/account')
	for (const user of others) {
		await openAddAccount(page)
		await page.locator('input[name=email]').fill(user.email)
		await page.locator('input[name=password]').fill(user.password)
		await page.getByRole('button', { name: 'Sign in', exact: true }).click()
		await expect(page).toHaveURL(/\/account$/)
	}
	await page.setViewportSize({ width: 390, height: 844 })
	await page.goto('/')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Menu', exact: true }).click()
	const menu = page.getByTestId('site-menu-account')
	await menu.getByTestId('switch-account').click()
	await expect(menu.getByRole('button', { name: /Add account/ })).toBeDisabled()
	await expect(menu.getByText('Account limit reached')).toBeVisible()
	await menu.getByRole('button', { name: new RegExp(first.username) }).click()
	await expect(page).toHaveURL(/\/account$/)
	await expect(
		page.getByRole('heading', { name: 'Account settings' }),
	).toBeVisible()
})

test('continues as a background account after the active session disappears', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(90_000)
	const suffix = Date.now()
	const background = await seedE2eUser({
		email: `continue-saved-${suffix}@example.test`,
		username: `continue-saved-${suffix}`,
		password: 'test-background-password',
	})
	const active = await seedE2eUser({
		email: `continue-active-${suffix}@example.test`,
		username: `continue-active-${suffix}`,
		password: 'test-active-password',
	})
	await page.setViewportSize({ width: 1440, height: 900 })
	await login({
		email: background.email,
		password: background.password,
		mode: 'login',
	})
	await page.goto('/account')
	await openAddAccount(page)
	await page.locator('input[name=email]').fill(active.email)
	await page.locator('input[name=password]').fill(active.password)
	await page.getByRole('button', { name: 'Sign in', exact: true }).click()
	await expect(page.getByTestId('account-menu')).toHaveAccessibleName(
		new RegExp(active.username),
	)

	await page.goto('about:blank')
	await page.context().clearCookies({ name: 'kody_session' })
	const continueAs = page.getByRole('button', {
		name: new RegExp(`Continue as ${background.username}`),
	})
	for (const constraint of ['prompt=login%20consent', 'max_age=0']) {
		const redirectTo = `/oauth/authorize?${constraint}`
		await page.goto(`/login?${new URLSearchParams({ redirectTo })}`)
		await expect(
			page.getByRole('button', { name: 'Sign in', exact: true }),
		).toBeVisible()
		await expect(continueAs).toHaveCount(0)
	}
	await page.goto('/login?redirectTo=%2Faccount%2Fsecurity')
	await expect(page).toHaveURL(/\/login\?redirectTo=/)
	await expect(
		page.getByRole('button', { name: 'Sign in', exact: true }),
	).toBeVisible()
	await waitForClientHydration(page)
	await continueAs.click()
	await expect(page).toHaveURL(/\/account\/security$/)
	await expect(page.getByTestId('account-menu')).toHaveAccessibleName(
		new RegExp(background.username),
	)
})
