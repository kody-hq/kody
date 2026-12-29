import type { Browser, BrowserContext, Page } from '@playwright/test'
import { quoteSqlString } from '@kody-internal/shared/sql-literals.ts'
import { openAccounts } from './account-fixtures.ts'
import {
	clearAuthRateLimitsInE2eDatabase,
	executeE2eD1Command,
} from './d1-utils.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

/**
 * Limited browsers (ADR 0094), for package-app visitors and full Kody
 * accounts: the sign-in and consent pages work as plain HTML with JavaScript
 * off, and "Sign in with another device" finishes from a second, signed-in
 * browser. The limited browser uses an e-reader's Chromium 80 user agent.
 */
const kindleUserAgent =
	'Mozilla/5.0 (X11; Linux armv7l) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/80.0.3987.149 Safari/537.36 Kindle/3.0'

/**
 * Inline package-app serving only allowlists plain-http callbacks on
 * `localhost`, so every browser in these tests uses that host.
 */
function localhostBase(baseURL: string | undefined) {
	return baseURL?.replace('://127.0.0.1', '://localhost')
}

async function limitedBrowser(browser: Browser, baseURL: string | undefined) {
	return browser.newContext({
		baseURL: localhostBase(baseURL),
		javaScriptEnabled: false,
		userAgent: kindleUserAgent,
	})
}

function seedApp(ownerEmail: string, ownerUsername: string, kodyId: string) {
	const now = new Date().toISOString()
	executeE2eD1Command(
		`INSERT INTO saved_packages (
			id, user_id, name, kody_id, description, tags_json, search_text,
			source_id, has_app, hidden, is_private, is_internet_visible,
			created_at, updated_at
		) VALUES (
			${quoteSqlString(crypto.randomUUID())},
			(SELECT stable_user_id FROM users WHERE email = ${quoteSqlString(ownerEmail)}),
			${quoteSqlString(`@${ownerUsername}/${kodyId}`)},
			${quoteSqlString(kodyId)},
			'Limited browser sign-in E2E',
			'[]',
			NULL,
			${quoteSqlString(crypto.randomUUID())},
			1, 0, 0, 0,
			${quoteSqlString(now)},
			${quoteSqlString(now)}
		)`,
	)
}

function appSignInPath(ownerUsername: string, kodyId: string) {
	const params = new URLSearchParams({
		org: ownerUsername,
		app: kodyId,
		return_to: '/',
	})
	return `/-/auth/login?${params.toString()}`
}

async function expectAppSession(context: BrowserContext) {
	await expect
		.poll(async () =>
			(await context.cookies()).some((cookie) =>
				cookie.name.includes('kody_pkg_session'),
			),
		)
		.toBe(true)
}

async function seedPeople(
	seedE2eUser: (options?: {
		email?: string
		username?: string
		password?: string
	}) => Promise<{ email: string; username: string; password: string }>,
) {
	const runId = Date.now()
	const owner = await seedE2eUser({
		email: `limited-owner-${runId}@example.com`,
		username: `limitedowner${runId}`.slice(0, 32),
		password: 'limited-owner-password',
	})
	const visitor = await seedE2eUser({
		email: `limited-visitor-${runId}@example.com`,
		username: `limitedvisitor${runId}`.slice(0, 32),
		password: 'limited-visitor-password',
	})
	const kodyId = `ereader-${runId}`
	seedApp(owner.email, owner.username, kodyId)
	return { owner, visitor, kodyId }
}

async function startDeviceSignIn(page: Page, path: string) {
	await page.goto(path)
	await expect(page).toHaveURL(/\/login\?redirectTo=/)
	await page
		.getByTestId('sign-in-on-another-device')
		.getByRole('button', { name: 'Sign in with another device' })
		.click()
	await expect(page).toHaveURL(/\/oauth\/package-app\/device$/)
	const code = (
		await page.getByTestId('package-app-device-user-code').innerText()
	).trim()
	expect(code).toMatch(/^[B-Z]{4}-[B-Z]{4}$/)
	await expect(page.getByTestId('package-app-device-qr')).toBeVisible()
	return code
}

async function signInPhone(
	context: BrowserContext,
	visitor: { email: string; password: string },
) {
	clearAuthRateLimitsInE2eDatabase()
	const response = await context.request.post('/auth', {
		data: { email: visitor.email, password: visitor.password, mode: 'login' },
		headers: { 'Content-Type': 'application/json' },
	})
	expect(
		response.ok(),
		`phone sign-in failed with ${response.status()}: ${await response.text()}`,
	).toBe(true)
}

test.beforeEach(() => {
	clearAuthRateLimitsInE2eDatabase()
	// Checks of canceled codes count as failed attempts. Keep earlier tests
	// on this shared test IP from using up the next browser's allowance.
	executeE2eD1Command(
		`DELETE FROM _rate_limits
		 WHERE key LIKE 'oauth-device:account-start:ip:%'
		    OR key LIKE 'oauth-device:verify:ip:%'`,
	)
})

test('the device document route negotiates JSON before rendering HTML', async ({
	request,
	baseURL,
}) => {
	const path = '/oauth/package-app/device'
	const json = await request.get(path, {
		headers: {
			Accept: 'application/json',
			Origin: new URL(path, baseURL).origin,
		},
	})
	expect(json.status()).toBe(200)
	expect(json.headers()['content-type']).toBe('application/json; charset=utf-8')
	expect(json.headers()['cache-control']).toBe('private, no-store')
	expect(json.headers()['referrer-policy']).toBe('no-referrer')
	expect(json.headers()['vary']).toContain('Accept')
	expect(await json.json()).toEqual({ status: 'none' })

	const html = await request.get(path, { headers: { Accept: 'text/html' } })
	expect(html.status()).toBe(200)
	expect(html.headers()['content-type']).toContain('text/html')
	expect(await html.text()).toContain('No sign-in in progress')
})

test('with JavaScript off, a visitor signs in with email and password and allows the app', async ({
	browser,
	baseURL,
	seedE2eUser,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 90_000)
	const { owner, visitor, kodyId } = await seedPeople(seedE2eUser)
	const context = await limitedBrowser(browser, baseURL)
	const page = await context.newPage()
	await page.goto(appSignInPath(owner.username, kodyId))
	await expect(page).toHaveURL(/\/login\?redirectTo=/)
	await expect(page.getByTestId('auth-no-javascript-note')).toBeVisible()

	await page.getByLabel('Email').fill(visitor.email)
	await page.getByLabel('Password', { exact: true }).fill('wrong-password')
	await page.getByRole('button', { name: 'Sign in', exact: true }).click()
	await expect(page).toHaveURL(/formError=invalid/)
	await expect(page.getByRole('alert')).toContainText('That did not work.')

	await page.getByLabel('Email').fill(visitor.email)
	await page.getByLabel('Password', { exact: true }).fill(visitor.password)
	await page.getByRole('button', { name: 'Sign in', exact: true }).click()
	await expect(page.getByTestId('package-app-oauth-consent')).toBeVisible()
	await page.getByTestId('package-app-oauth-approve').click()
	await expectAppSession(context)
	await context.close()
})

test('a limited browser signs in on another device, and a denial shares nothing', async ({
	browser,
	baseURL,
	seedE2eUser,
}) => {
	test.setTimeout(process.env.CI ? 150_000 : 120_000)
	const { owner, visitor, kodyId } = await seedPeople(seedE2eUser)
	const limited = await limitedBrowser(browser, baseURL)
	const ereader = await limited.newPage()
	const phone = await browser.newContext({ baseURL: localhostBase(baseURL) })
	await signInPhone(phone, visitor)
	const phonePage = await phone.newPage()

	// Deny first: the e-reader is told, and gets no session.
	const deniedCode = await startDeviceSignIn(
		ereader,
		appSignInPath(owner.username, kodyId),
	)
	await phonePage.goto(`/device?user_code=${deniedCode}`)
	// Exercise the JavaScript decision handler as well as the plain form.
	await waitForClientHydration(phonePage)
	await expect(phonePage.getByTestId('package-app-oauth-device')).toContainText(
		'Kindle browser (Chrome 80)',
	)
	await expect(
		phonePage.getByTestId('package-app-oauth-device-code'),
	).toHaveText(deniedCode)
	await phonePage.getByTestId('package-app-oauth-deny').click()
	await expect(phonePage).toHaveURL(/\/device\?result=denied/)
	await expect(
		phonePage.getByRole('heading', { name: 'Sign-in denied' }),
	).toBeVisible()
	await ereader.getByTestId('package-app-device-check-now').click()
	await expect(
		ereader.getByRole('heading', { name: 'Sign-in was denied' }),
	).toBeVisible()
	expect(
		(await limited.cookies()).some((cookie) =>
			cookie.name.includes('kody_pkg_session'),
		),
	).toBe(false)

	// Then approve: the e-reader continues to the app on its next check.
	const code = await startDeviceSignIn(
		ereader,
		appSignInPath(owner.username, kodyId),
	)
	await phonePage.goto(`/device?user_code=${code}`)
	await waitForClientHydration(phonePage)
	await phonePage.getByTestId('package-app-oauth-approve').click()
	await expect(phonePage).toHaveURL(/\/device\?result=approved/)
	await expect(
		phonePage.getByRole('heading', { name: 'Device approved' }),
	).toBeVisible()
	await ereader.getByTestId('package-app-device-check-now').click()
	await expectAppSession(limited)

	// The code is single use: checking again finds nothing in progress.
	await ereader.goto('/oauth/package-app/device')
	await expect(
		ereader.getByRole('heading', { name: 'No sign-in in progress' }),
	).toBeVisible()
	await limited.close()
	await phone.close()
})

test('a limited browser with JavaScript on gets the plain sign-in page, with no app bundle', async ({
	browser,
	baseURL,
	seedE2eUser,
}) => {
	test.setTimeout(process.env.CI ? 90_000 : 60_000)
	const { owner, kodyId } = await seedPeople(seedE2eUser)
	const context = await browser.newContext({
		baseURL: localhostBase(baseURL),
		userAgent: kindleUserAgent,
	})
	const page = await context.newPage()
	await page.goto(appSignInPath(owner.username, kodyId))
	await expect(page).toHaveURL(/\/login\?.*plain=1/)
	await expect(page.locator('script[type="module"]')).toHaveCount(0)
	await expect(
		page
			.getByTestId('sign-in-on-another-device')
			.getByRole('button', { name: 'Sign in with another device' }),
	).toBeVisible()
	await context.close()
})

test("with JavaScript off, a package app's Open link offers Sign in with another device and lands in the app", async ({
	browser,
	baseURL,
	seedE2eUser,
}) => {
	test.setTimeout(process.env.CI ? 150_000 : 120_000)
	const { owner, visitor, kodyId } = await seedPeople(seedE2eUser)
	const limited = await limitedBrowser(browser, baseURL)
	const ereader = await limited.newPage()
	const phone = await browser.newContext({ baseURL: localhostBase(baseURL) })
	await signInPhone(phone, visitor)
	const phonePage = await phone.newPage()

	await ereader.goto(`/@${owner.username}/packages/${kodyId}/open`)
	await expect(ereader).toHaveURL(/\/login\?/)
	await expect(ereader.getByTestId('auth-no-javascript-note')).toContainText(
		'Sign in with another device',
	)
	await ereader
		.getByTestId('sign-in-on-another-device')
		.getByRole('button', { name: 'Sign in with another device' })
		.click()
	await expect(ereader).toHaveURL(/\/oauth\/package-app\/device$/)
	const code = (
		await ereader.getByTestId('package-app-device-user-code').innerText()
	).trim()
	expect(code).toMatch(/^[B-Z]{4}-[B-Z]{4}$/)

	await phonePage.goto(`/device?user_code=${code}`)
	await phonePage.getByTestId('package-app-oauth-approve').click()
	await expect(phonePage).toHaveURL(/\/device\?result=approved/)
	await ereader.getByTestId('package-app-device-check-now').click()
	await expectAppSession(limited)
	await expect(ereader).toHaveURL(
		// Back on the app's path (local serving may show its package page).
		new RegExp(`/@${owner.username}/(?:packages/)?${kodyId}(?:[/?]|$)`),
	)
	await limited.close()
	await phone.close()
})

test('a limited browser signs in to the full Kody account from another device', async ({
	browser,
	baseURL,
	seedE2eUser,
}) => {
	test.setTimeout(process.env.CI ? 150_000 : 120_000)
	const runId = Date.now()
	const person = await seedE2eUser({
		email: `limited-account-${runId}@example.com`,
		username: `limitedaccount${runId}`.slice(0, 32),
		password: 'limited-account-password',
	})
	const limited = await limitedBrowser(browser, baseURL)
	const ereader = await limited.newPage()
	await ereader.goto('/login?redirectTo=%2Faccount')
	await ereader
		.getByTestId('account-sign-in-on-another-device')
		.getByRole('button', { name: 'Sign in with another device' })
		.click()
	await expect(ereader).toHaveURL(/\/login\/device$/)
	const code = (
		await ereader.getByTestId('account-device-user-code').innerText()
	).trim()
	expect(code).toMatch(/^[B-Z]{4}-[B-Z]{4}$/)
	await expect(ereader.getByTestId('account-device-qr')).toBeVisible()
	// "Keep this browser signed in" lives on the code screen; with JavaScript
	// off it saves through its own Save button.
	const rememberMe = ereader.getByRole('checkbox', {
		name: 'Keep this browser signed in',
	})
	await expect(rememberMe).not.toBeChecked()
	await rememberMe.check()
	await ereader
		.getByTestId('account-device-remember')
		.getByRole('button', { name: 'Save' })
		.click()
	await expect(ereader).toHaveURL(/\/login\/device$/)
	await expect(rememberMe).toBeChecked()

	const phone = await browser.newContext({ baseURL: localhostBase(baseURL) })
	await signInPhone(phone, person)
	const phonePage = await phone.newPage()
	await phonePage.goto(`/device?user_code=${code}`)
	await expect(phonePage.getByTestId('account-device-grant')).toContainText(
		'This gives a browser your full account',
	)
	await expect(phonePage.getByTestId('device-user-code')).toHaveText(code)
	await expect(phonePage.getByTestId('account-device-requester')).toHaveText(
		'Kindle browser (Chrome 80)',
	)
	await expect(phonePage.getByTestId('account-device-location')).toBeVisible()
	await expect(
		phonePage.getByTestId('account-device-requested-at'),
	).toContainText('UTC')
	await phonePage.getByTestId('account-device-confirm').check()
	await phonePage.getByRole('button', { name: 'Sign that browser in' }).click()
	await expect(phonePage).toHaveURL(/\/device\?result=approved&kind=account/)

	await ereader.getByTestId('account-device-check-now').click()
	await expect(ereader).toHaveURL(/\/account(?:[/?]|$)/)

	// Single use: checking again finds nothing in progress.
	await ereader.goto('/login/device')
	await expect(
		ereader.getByRole('heading', { name: 'No sign-in in progress' }),
	).toBeVisible()
	await limited.close()
	await phone.close()
})

test('a new click on the sign-in page recovers a missed sign-out with JavaScript off', async ({
	browser,
	baseURL,
}) => {
	const limited = await limitedBrowser(browser, baseURL)
	try {
		const page = await limited.newPage()
		const path = '/login?redirectTo=%2Faccount%2Fbilling'
		const requestCode = () =>
			page
				.getByTestId('account-sign-in-on-another-device')
				.getByRole('button', { name: 'Sign in with another device' })
				.click()
		const code = page.getByTestId('account-device-user-code')
		await page.goto(path)
		await requestCode()
		const previous = (await code.innerText()).trim()
		await page.goto(path)
		// Sign-out committed while the form was open, but the browser
		// never got the response replacing its device cookies.
		executeE2eD1Command(
			`INSERT INTO revoked_account_device_browsers (browser_id, expires_at)
			 SELECT account_browser_id, unixepoch() + 600 FROM oauth_device_authorizations
			 WHERE kind = 'account' AND user_code = ${quoteSqlString(previous.replace('-', ''))}`,
		)
		await requestCode()
		await expect(page).toHaveURL(
			(url) =>
				url.pathname === '/login' &&
				url.searchParams.get('redirectTo') === '/account/billing' &&
				url.searchParams.get('plain') === '1',
		)
		await expect(code).toHaveCount(0)
		await requestCode()
		await expect(page).toHaveURL(/\/login\/device$/)
		await expect(code).toHaveText(/^[B-Z]{4}-[B-Z]{4}$/)
		await expect(code).not.toHaveText(previous)
	} finally {
		await limited.close()
	}
})

test('two tabs can request their first device codes together with JavaScript off', async ({
	browser,
	baseURL,
}) => {
	const limited = await limitedBrowser(browser, baseURL)
	try {
		const tabs = await Promise.all([limited.newPage(), limited.newPage()])
		let release!: () => void
		const submitted = new Promise<void>((resolve) => {
			release = resolve
		})
		let count = 0
		const url = new URL('/login/device', localhostBase(baseURL)).href
		// Both forms leave the browser before either tab can set a cookie.
		await Promise.all(
			tabs.map(async (tab) => {
				await tab.goto('/login')
				await tab.route(
					url,
					async (route) => {
						if (++count === 2) release()
						await submitted
						await route.continue()
					},
					{ times: 1 },
				)
			}),
		)
		await Promise.all(
			tabs.map(async (tab) => {
				const response = tab.waitForResponse(
					(res) => res.request().method() === 'POST' && res.url() === url,
				)
				await tab
					.getByTestId('account-sign-in-on-another-device')
					.getByRole('button', { name: 'Sign in with another device' })
					.click()
				expect((await response).status()).toBe(307)
				await expect(tab.getByTestId('account-device-user-code')).toBeVisible()
			}),
		)
		const markers = (await limited.cookies()).filter(({ name }) =>
			name.includes('kody_account_device_browser_'),
		)
		expect(markers.length).toBe(2)
		expect(markers.every(({ httpOnly }) => httpOnly)).toBe(true)
	} finally {
		await limited.close()
	}
})

test('signing out of all accounts cancels the latest code and the earlier one open on a phone', async ({
	page,
	browser,
	baseURL,
	isMobile,
	seedE2eUser,
	login,
}) => {
	async function chooseAccountAction(
		name: 'Add account' | 'Sign out of all accounts',
	) {
		if (!isMobile) {
			const accounts = await openAccounts(page)
			await accounts.getByRole('menuitem', { name }).click()
			return
		}
		await page.goto('/')
		await waitForClientHydration(page)
		await page.getByRole('button', { name: 'Menu', exact: true }).click()
		const accounts = page.getByTestId('site-menu-account')
		await accounts.getByTestId('switch-account').click()
		await accounts.getByRole('button', { name }).click()
	}

	async function requestCode() {
		await page.goto('/login')
		await waitForClientHydration(page)
		await page
			.getByTestId('account-sign-in-on-another-device')
			.getByRole('button', { name: 'Sign in with another device' })
			.click()
		await expect(page).toHaveURL(/\/login\/device$/)
		await waitForClientHydration(page)
		const code = (
			await page.getByTestId('account-device-user-code').innerText()
		).trim()
		await page.goto('about:blank')
		return code
	}

	const first = await seedE2eUser({ username: 'first-' + Date.now() })
	const second = await seedE2eUser({ username: 'second-' + Date.now() })
	const code = await requestCode()
	const phone = await browser.newContext({ baseURL })
	try {
		await signInPhone(phone, first)
		const approval = await phone.newPage()
		await approval.goto(`/device?user_code=${code}`)
		await expect(approval.getByTestId('account-device-grant')).toBeVisible()

		await page.bringToFront()
		// Replace the browser's code while the phone still shows the first one.
		const replacement = await requestCode()
		expect(replacement).not.toBe(code)
		await login({ ...first, mode: 'login' })
		if (!isMobile) await page.goto('/account')
		await chooseAccountAction('Add account')
		await expect(page).toHaveURL(/\/login\?intent=add-account/)
		await waitForClientHydration(page)
		await page.locator('input[name=email]').fill(second.email)
		await page.locator('input[name=password]').fill(second.password)
		await page.getByRole('button', { name: 'Sign in', exact: true }).click()
		await expect(page.getByTestId('account-username')).toContainText(
			second.username,
		)
		await waitForClientHydration(page)
		// The browser confirms its first sign-out cookie automatically,
		// using the same POST and one click on the account menu.
		const [confirmed] = await Promise.all([
			page.waitForResponse((response) => {
				const url = new URL(response.url())
				return (
					url.pathname.startsWith('/_serverFn/') &&
					url.searchParams.has('confirmSignOut')
				)
			}),
			chooseAccountAction('Sign out of all accounts'),
		])
		expect(confirmed.ok()).toBe(true)
		expect(confirmed.request().method()).toBe('POST')
		expect(confirmed.request().redirectedFrom()?.method()).toBe('POST')
		await expect(page).toHaveURL(/\/login$/)
		await waitForClientHydration(page)
		await approval.bringToFront()
		await approval.getByTestId('account-device-confirm').check()
		await approval.getByRole('button', { name: 'Sign that browser in' }).click()
		// The error is visible in the server HTML before Firefox finishes
		// following the form redirect. Finish that visit before opening the next code.
		await approval.waitForURL(
			(url) =>
				url.pathname === '/device' &&
				url.searchParams.get('error') === 'not_found',
		)
		await waitForClientHydration(approval)
		await expect(
			approval.getByText(/That code is not valid or has expired/),
		).toBeVisible()
		await approval.goto(`/device?user_code=${replacement}`)
		await expect(
			approval.getByText(/That code is not valid or has expired/),
		).toBeVisible()
		await page.bringToFront()
		await page.goto('/login/device')
		await expect(
			page.getByRole('heading', { name: 'No sign-in in progress' }),
		).toBeVisible()
		await expect(
			page.getByRole('link', { name: 'Go to sign in' }),
		).toHaveAttribute('href', '/login')

		// The same browser can deliberately start again right after sign-out.
		const fresh = await requestCode()
		await approval.bringToFront()
		await approval.goto(`/device?user_code=${fresh}`)
		await approval.getByTestId('account-device-confirm').check()
		await approval.getByRole('button', { name: 'Sign that browser in' }).click()
		await expect(approval).toHaveURL(/\/device\?result=approved&kind=account/)
		await page.bringToFront()
		await page.goto('/login/device')
		await expect(page.getByTestId('account-username')).toContainText(
			first.username,
		)
	} finally {
		await phone.close()
	}
})

test('a sign-in that resumes a package app offers only the app device flow', async ({
	browser,
	baseURL,
	seedE2eUser,
}) => {
	const { owner, kodyId } = await seedPeople(seedE2eUser)
	const context = await limitedBrowser(browser, baseURL)
	const page = await context.newPage()
	await page.goto(appSignInPath(owner.username, kodyId))
	await expect(page.getByTestId('sign-in-on-another-device')).toBeVisible()
	await expect(
		page.getByTestId('account-sign-in-on-another-device'),
	).toHaveCount(0)
	await context.close()
})

test('with JavaScript on, the code screen saves Keep this browser signed in as it changes', async ({
	browser,
	baseURL,
}) => {
	const context = await browser.newContext({
		baseURL: localhostBase(baseURL),
	})
	const page = await context.newPage()
	await page.goto('/login')
	await page
		.getByTestId('account-sign-in-on-another-device')
		.getByRole('button', { name: 'Sign in with another device' })
		.click()
	await expect(page).toHaveURL(/\/login\/device$/)
	const form = page.getByTestId('account-device-remember')
	await expect(form.getByRole('button', { name: 'Save' })).toBeHidden()
	const saved = page.waitForResponse(
		(response) =>
			response.request().method() === 'POST' &&
			new URL(response.url()).pathname === '/login/device',
	)
	await form
		.getByRole('checkbox', { name: 'Keep this browser signed in' })
		.check()
	await saved
	// Read the saved value in a new document. Reloading can restore the
	// browser's own checkbox state or race the code screen's auto-refresh.
	const reopened = await context.newPage()
	await reopened.goto('/login/device')
	await expect(
		reopened.getByRole('checkbox', { name: 'Keep this browser signed in' }),
	).toBeChecked()
	await context.close()
})
