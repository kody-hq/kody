import { maxBrowserAccounts } from '../packages/worker/universal/account-switching.ts'
import { setTimeout as delay } from 'node:timers/promises'
import {
	openAccountMenu,
	openAccounts,
	openAddAccount,
} from './account-fixtures.ts'
import {
	cancelNavigation,
	clearBrowserSession,
	createRequestGate,
	expect,
	test,
	waitForClientHydration,
	type APIRequestContext,
	type APIResponse,
	type Page,
} from './playwright-utils.ts'

test('canceling navigation after log out lets a Files draft tab continue to sign in', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const owner = await seedE2eUser({ username: 'draft-' + Date.now() })
	await login({ ...owner, mode: 'login' })
	await page.goto(`/@${owner.username}/-/files?new=true`)
	await waitForClientHydration(page)
	const draft = page.getByLabel('Document text')
	await draft.fill('Unsaved draft')
	const menu = await openAccountMenu(page)
	await cancelNavigation(page, () =>
		menu.getByRole('menuitem', { name: 'Log out' }).click(),
	)
	const resume = page.getByRole('button', { name: 'Continue', exact: true })
	await expect(resume).toBeVisible()
	await expect(draft).toHaveCount(0)
	await expect(page.getByTestId('account-menu')).toHaveCount(0)
	expect(await (await page.request.get('/session')).json()).toMatchObject({
		ok: false,
	})
	await resume.click()
	await expect(page).toHaveURL(/\/login$/)
})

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

test('a completed account change offers sign-in and keeps the current account', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const current = await seedE2eUser({ username: 'current-' + Date.now() })
	await login({ ...current, mode: 'login' })
	const signIn = page.getByRole('button', { name: 'Sign in', exact: true })
	const resume = page.getByRole('button', { name: 'Continue to sign in' })
	const completed = [
		['account_created_sign_in', 'Your account was created.'],
		['account_restored_sign_in', 'Your account was restored.'],
		['account_claimed_sign_in', 'You claimed your account. Sign in to use it.'],
		[
			'password_reset_sign_in',
			'Your password was updated. Sign in with your new password.',
		],
	] as const
	for (const [code, message] of completed) {
		await page.goto('/login?intent=add-account&formError=' + code)
		await waitForClientHydration(page)
		await expect(page.getByText(message, { exact: false })).toBeVisible()
		await expect(page.getByRole('alert')).toHaveCount(0)
		await expect(signIn).toHaveCount(0)
		await expect(page.getByLabel('Email')).toHaveCount(0)
		await expect(resume).toBeEnabled()
	}
	await page.getByRole('button', { name: 'Cancel' }).click()
	await page.waitForURL(/\/account$/, { waitUntil: 'commit' })
	await waitForClientHydration(page)
	await expect(page.getByTestId('account-username')).toContainText(
		current.username,
	)
	await page.goto(
		'/login?intent=add-account&formError=account_restored_sign_in',
	)
	await waitForClientHydration(page)
	await resume.click()
	await expect(signIn).toBeEnabled()
	await expect(resume).toBeHidden()
	await page.goto('/account')
	await waitForClientHydration(page)
	await expect(page.getByTestId('account-username')).toContainText(
		current.username,
	)
	await clearBrowserSession(page)
	for (const [code, message] of completed) {
		await page.goto('/login?intent=add-account&formError=' + code)
		await waitForClientHydration(page)
		await expect(page.getByText(message, { exact: false })).toBeVisible()
		await expect(page.getByRole('alert')).toHaveCount(0)
		await expect(signIn).toBeEnabled()
		await expect(resume).toHaveCount(0)
	}
})

// Deliver the held headers without following a redirect or signing in again.
async function deliverLoginResponse(page: Page, response: APIResponse) {
	await page.route(
		'**/login',
		(route) => route.fulfill({ response, status: 200 }),
		{ times: 1 },
	)
	await page.evaluate(async () => {
		await fetch('/login', { method: 'POST', redirect: 'manual' })
	})
}

async function switchWithoutDelivery(
	request: APIRequestContext,
	origin: string,
	username: string,
) {
	const response = await request.get(origin + '/account?authuser=' + username, {
		headers: {
			'Sec-Fetch-Mode': 'navigate',
			'Sec-Fetch-Dest': 'document',
			'Sec-Fetch-Site': 'same-origin',
		},
		maxRedirects: 0,
	})
	expect(response.status()).toBe(303)
}

for (const [scenario, pendingAction] of [
	[
		'signing out of all accounts ends a pending sign-in before its response arrives',
		'sign-in',
	],
	[
		'signing out of all accounts ends a pending sign-in from the saved list',
		'picker',
	],
	[
		'logging out during a switch ends only the account still shown in the tab',
		'switch',
	],
] as const) {
	test(scenario, async ({ page, browser, seedE2eUser, login }) => {
		test.setTimeout(90_000)
		const saved = await seedE2eUser({ username: 'saved-' + Date.now() })
		const active = await seedE2eUser({ username: 'active-' + Date.now() })
		await page.setViewportSize({ width: 1440, height: 900 })
		await login({ ...saved, mode: 'login' })
		await page.goto('/account')
		await openAddAccount(page)
		await page.locator('input[name=email]').fill(active.email)
		await page.locator('input[name=password]').fill(active.password)
		await page.getByRole('button', { name: 'Sign in', exact: true }).click()
		await expect(page.getByTestId('account-menu')).toHaveAccessibleName(
			new RegExp(active.username),
		)
		// Finish the profile's deferred account read before changing accounts.
		// If it runs during the switch it will correctly reload the old tab.
		await waitForClientHydration(page)
		const onboarding = page.locator(
			'[data-page-section="Get started with Kody"]',
		)
		await onboarding.scrollIntoViewIfNeeded()
		await expect(onboarding).not.toHaveAttribute('aria-busy', 'true')
		const all = pendingAction !== 'switch'
		const panel = all ? await openAccounts(page) : await openAccountMenu(page)
		const signOut = panel.getByRole('menuitem', {
			name: all ? 'Sign out of all accounts' : 'Log out',
		})
		await expect(signOut).toBeEnabled()

		const origin = new URL(page.url()).origin
		const other = await browser.newContext({
			storageState: await page.context().storageState(),
		})
		try {
			if (!all) {
				await switchWithoutDelivery(other.request, origin, saved.username)
				await signOut.click()
				await expect(page).toHaveURL(/\/login$/)
				const switched = await other.newPage()
				await switched.goto(origin + '/account')
				await expect(switched.getByTestId('account-menu')).toHaveAccessibleName(
					new RegExp(saved.username),
				)
				const accounts = await openAccounts(switched)
				await expect(
					accounts.getByRole('menuitem', { name: new RegExp(active.username) }),
				).toContainText('Sign in again')
				return
			}
			if (pendingAction === 'picker') {
				// This sign-in started when only the saved list was present.
				// The tab signing out has both the list and an active visit.
				await other.clearCookies({ name: 'kody_session' })
				expect(
					(await other.cookies(origin)).map((cookie) => cookie.name),
				).toContain('kody_accounts')
			}
			const pending = await seedE2eUser({ username: 'pending-' + Date.now() })
			const response = await other.request.post(origin + '/login', {
				form: { email: pending.email, password: pending.password },
				headers: { Origin: origin },
				maxRedirects: 0,
			})
			expect(response.status()).toBe(303)
			const held = (await other.cookies(origin)).find(
				(cookie) => cookie.name === 'kody_session',
			)
			expect(held).toBeDefined()
			expect(
				await (await other.request.get(origin + '/session')).json(),
			).toMatchObject({ ok: true })
			await signOut.click()
			await expect(page).toHaveURL(/\/login$/)
			await waitForClientHydration(page)
			await deliverLoginResponse(page, response)
			expect(
				(await page.context().cookies(origin)).some(
					(cookie) =>
						cookie.name === held!.name && cookie.value === held!.value,
				),
			).toBe(true)
			expect(await (await page.request.get('/session')).json()).toMatchObject({
				ok: false,
			})
		} finally {
			await other.close()
		}
	})
}

for (const [scenario, expires] of [
	[
		'a lost account change response lets the next sign-in recover without deleting the new account',
		false,
	],
	[
		'a delayed recovery cannot replace a fresh sign-in after the original cookie expires',
		true,
	],
] as const) {
	test(scenario, async ({ page, browser, seedE2eUser, login }) => {
		const first = await seedE2eUser({ username: 'interrupted-' + Date.now() })
		const second = await seedE2eUser({ username: 'replacement-' + Date.now() })
		const third = await seedE2eUser({ username: 'retry-' + Date.now() })
		await login({ ...first, mode: 'login' })
		await page.goto('/account')
		await waitForClientHydration(page)
		// Complete the server-side change but keep its response out of the
		// original browser. That browser still holds the retired visit.
		const other = await browser.newContext({
			storageState: await page.context().storageState(),
		})
		try {
			const origin = new URL(page.url()).origin
			const signIn = (account: typeof second) =>
				other.request.post(origin + '/login', {
					form: { email: account.email, password: account.password },
					headers: { Origin: origin },
					maxRedirects: 0,
				})
			let response = await signIn(second)
			expect(response.status()).toBe(303)
			const late = await page.request.get('/session')
			expect(await late.json()).toMatchObject({ ok: false })
			expect(late.headers()['set-cookie'] ?? '').not.toContain('kody_session=')
			await page.goto('/login?redirectTo=/account')
			await waitForClientHydration(page)
			let current = third
			if (expires) {
				// Let the retry finish on the server while this tab still holds the
				// old cookie. Simulate that cookie expiring before the reply arrives.
				await other.clearCookies()
				await other.addCookies(await page.context().cookies(origin))
				response = await signIn(third)
				expect(response.status()).toBe(303)
				await page.context().clearCookies({ name: 'kody_session' })
				current = await seedE2eUser({ username: 'fresh-' + Date.now() })
			}
			const delayedCookie = (await other.cookies(origin)).find(
				(cookie) =>
					cookie.name === (expires ? 'kody_session_retry_1' : 'kody_session'),
			)
			expect(delayedCookie).toBeDefined()
			await page.getByLabel('Email').fill(current.email)
			await page.getByLabel('Password', { exact: true }).fill(current.password)
			await page.getByRole('button', { name: 'Sign in', exact: true }).click()
			await expect(page.getByTestId('account-username')).toContainText(
				current.username,
			)
			await waitForClientHydration(page)

			// The missing response can still arrive after the next sign-in succeeds.
			await deliverLoginResponse(page, response)
			expect(
				(await page.context().cookies(origin)).some(
					(cookie) =>
						cookie.name === delayedCookie!.name &&
						cookie.value === delayedCookie!.value,
				),
			).toBe(true)
			await page.reload()
			await expect(page.getByTestId('account-username')).toContainText(
				current.username,
			)
			if (!expires) {
				const superseded = await other.request.get(origin + '/session')
				expect(await superseded.json()).toMatchObject({ ok: false })
			}
			const menu = await openAccountMenu(page)
			await menu.getByRole('menuitem', { name: 'Log out' }).click()
			await expect(page).toHaveURL(/\/login$/)
			await waitForClientHydration(page)
			expect(await (await page.request.get('/session')).json()).toMatchObject({
				ok: false,
			})
		} finally {
			await other.close()
		}
	})
}

for (const [scenario, recovered] of [
	[
		'continues as a background account after the active session disappears',
		false,
	],
	[
		'continues as a background account when only its recovery list remains',
		true,
	],
] as const) {
	test(scenario, async ({ page, browser, seedE2eUser, login }) => {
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
		const signInAsActive = async () => {
			await page.locator('input[name=email]').fill(active.email)
			await page.locator('input[name=password]').fill(active.password)
			await page.getByRole('button', { name: 'Sign in', exact: true }).click()
			await expect(page.getByTestId('account-menu')).toHaveAccessibleName(
				new RegExp(active.username),
			)
			await waitForClientHydration(page)
		}
		await openAddAccount(page)
		await signInAsActive()

		if (recovered) {
			// Let an account switch finish without delivering its response, then
			// sign in again in the original browser to recover the saved list.
			const origin = new URL(page.url()).origin
			await page.goto('about:blank')
			const other = await browser.newContext({
				storageState: await page.context().storageState(),
			})
			try {
				await switchWithoutDelivery(other.request, origin, background.username)
			} finally {
				await other.close()
			}
			await page.goto('/login?redirectTo=/account')
			await waitForClientHydration(page)
			await signInAsActive()
			expect(
				(await page.context().cookies(origin)).map((cookie) => cookie.name),
			).toContain('kody_accounts_retry_1')
		}
		await page.goto('about:blank')
		if (recovered) await page.context().clearCookies({ name: 'kody_accounts' })
		await page.context().clearCookies({ name: /^kody_session(?:_|$)/ })
		const continueAs = page.getByRole('button', {
			name: new RegExp(`Continue as ${background.username}`),
		})
		for (const constraint of ['prompt=login%20consent', 'max_age=0']) {
			const redirectTo = `/oauth/authorize?${constraint}`
			await page.goto(`/login?${new URLSearchParams({ redirectTo })}`)
			await waitForClientHydration(page)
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
}
