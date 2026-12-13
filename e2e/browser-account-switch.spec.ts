import { executeE2eD1Command } from './d1-utils.ts'
import { maxBrowserAccounts } from '../packages/worker/universal/account-switching.ts'
import {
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

test('adds a password account, scopes organizations to the active account, and signs out', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(90_000)
	executeE2eD1Command(
		"INSERT INTO feature_flags (key, enabled, updated_at) VALUES ('browser-account-switching', 1, datetime('now')) ON CONFLICT(key) DO UPDATE SET enabled = 1",
	)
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
		const accounts = await openAccounts(page)
		await accounts.getByRole('menuitem', { name: 'Add account' }).click()
		await expect(page).toHaveURL(/\/login\?intent=add-account$/)
		await waitForClientHydration(page)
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
			new RegExp(first.username, 'i'),
		)
		executeE2eD1Command(
			"INSERT INTO feature_flags (key, enabled, updated_at) VALUES ('authuser-links', 1, datetime('now')) ON CONFLICT(key) DO UPDATE SET enabled = 1",
		)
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
	} finally {
		await otherTab.close()
		executeE2eD1Command(
			"DELETE FROM feature_flags WHERE key = 'authuser-links'",
		)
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
	await page.getByTestId('org-switcher').click()
	const rail = page.getByTestId('org-switcher-panel')
	await expect(
		rail.getByTestId(`org-switcher-${second.username}`),
	).toBeVisible()
	await expect(rail.getByTestId(`org-switcher-${first.username}`)).toHaveCount(
		0,
	)
})

test('caps the picker at five accounts and switches from the mobile menu', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(180_000)
	executeE2eD1Command(
		"INSERT INTO feature_flags (key, enabled, updated_at) VALUES ('browser-account-switching', 1, datetime('now')) ON CONFLICT(key) DO UPDATE SET enabled = 1",
	)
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
		const picker = await openAccounts(page)
		await picker.getByRole('menuitem', { name: 'Add account' }).click()
		await expect(page).toHaveURL(/\/login\?intent=add-account$/)
		await waitForClientHydration(page)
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
	executeE2eD1Command(
		"INSERT INTO feature_flags (key, enabled, updated_at) VALUES ('browser-account-switching', 1, datetime('now')) ON CONFLICT(key) DO UPDATE SET enabled = 1",
	)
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
	const picker = await openAccounts(page)
	await picker.getByRole('menuitem', { name: 'Add account' }).click()
	await expect(page).toHaveURL(/\/login\?intent=add-account$/)
	await waitForClientHydration(page)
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
