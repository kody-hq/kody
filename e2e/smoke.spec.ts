import {
	createRequestGate,
	expect,
	test,
	waitForClientHydration,
	type Request,
} from './playwright-utils.ts'
import { ensurePrimaryUserExists, primaryTestUser } from './auth-test-user.ts'
import { clearAuthRateLimitsInE2eDatabase } from './d1-utils.ts'

test('TanStack partner page renders and links to signup with the starter destination', async ({
	page,
}) => {
	const response = await page.goto('/with/tanstack')
	expect(response?.status()).toBe(200)
	await expect(
		page.getByRole('heading', {
			level: 1,
			name: /Build on the TanStack suite/,
		}),
	).toBeVisible()
	await expect(page).toHaveTitle('Kody + TanStack')
	await expect(
		page.getByRole('img', { name: 'TanStack', exact: true }),
	).toBeVisible()
	await expect(
		page.locator('link[rel="stylesheet"][href*="feature-scenes/tanstack.css"]'),
	).toHaveCount(1)
	await expect(page.locator('meta[name="description"]')).toHaveAttribute(
		'content',
		/TanStack Router, Query and Form/,
	)
	await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
		'content',
		/\/og\/with-tanstack\.png(?:\?|$)/,
	)
	await expect(
		page.getByRole('link', { name: 'Sign up and fork the starter' }).first(),
	).toHaveAttribute('href', '/signup?redirectTo=%2F%40kody%2Fapp-starter')
})

test('smoke test covers shell, auth redirect, and login', async ({ page }) => {
	await ensurePrimaryUserExists()
	await page.context().clearCookies()

	await page.goto('/')
	// The redesigned header has no "Home" link — the brand mark is the link
	// home, so this is scoped to the header because the footer carries its own
	// "Kody" brand link. The headline assertion goes with it, so the test
	// covers the landing page rendering and not just the shell mounting.
	await expect(
		page.getByRole('navigation', { name: 'Main' }).getByRole('link', {
			name: 'Kody',
		}),
	).toBeVisible()
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible()

	await page.goto('/account')
	await expect(page).toHaveURL(/\/login\?redirectTo=%2Faccount$/)
	await waitForClientHydration(page)
	await expect(page.getByLabel('Email')).toBeVisible()
	// exact: the Show password toggle's aria-label also contains "password".
	const passwordField = page.getByLabel('Password', { exact: true })
	await expect(passwordField).toBeVisible()
	const showPassword = page.getByRole('button', {
		name: 'Show password',
		exact: true,
	})
	await expect(showPassword).toBeVisible()
	await expect(showPassword).toHaveAttribute('aria-pressed', 'false')
	await expect(passwordField).toHaveAttribute('type', 'password')

	clearAuthRateLimitsInE2eDatabase()
	await page.getByLabel('Email').fill(primaryTestUser.email)
	await passwordField.fill(primaryTestUser.password)
	await showPassword.click()
	await expect(
		page.getByRole('button', { name: 'Hide password', exact: true }),
	).toHaveAttribute('aria-pressed', 'true')
	await expect(passwordField).toHaveAttribute('type', 'text')
	await expect(passwordField).toHaveValue(primaryTestUser.password)
	await page.getByRole('button', { name: 'Hide password', exact: true }).click()
	await expect(passwordField).toHaveAttribute('type', 'password')
	await page.getByRole('button', { name: 'Sign in', exact: true }).click()

	await expect(page).toHaveURL(/\/account$/)
	// The header has only the account menu; the organization switcher heads
	// the workspace rail, a click away from the Profile page.
	await expect(
		page.getByRole('heading', { level: 1, name: 'Account settings' }),
	).toBeVisible()
	await expect(page.getByTestId('account-menu')).toBeVisible()
	await expect(page.getByTestId('org-switcher')).toHaveCount(0)
	await page.goto(`/@${primaryTestUser.username}/-/jobs`)
	await waitForClientHydration(page)
	const workspaceNav = page.getByRole('complementary', {
		name: 'Workspace navigation',
	})
	const workspaceRail = page.getByRole('navigation', {
		name: 'Workspace sections',
	})
	await expect(workspaceNav.getByTestId('org-switcher')).toHaveAccessibleName(
		`@${primaryTestUser.username}: switch organization`,
	)
	await workspaceRail
		.locator('summary')
		.filter({ hasText: 'Connections' })
		.click()
	await expect(
		workspaceRail.getByRole('link', { name: 'Credentials', exact: true }),
	).toBeVisible()

	// SPA-navigate to credentials: the client refetch must hit the same origin
	// (regression: absolute placeholder-origin URLs caused "Failed to fetch").
	await workspaceRail
		.getByRole('link', { name: 'Credentials', exact: true })
		.click()
	await expect(page).toHaveURL(
		new RegExp(`/@${primaryTestUser.username}/-/credentials$`),
	)
	// The list is a named region; it replaced the sidebar heading that used to
	// carry this name, and it is present whether or not the account has rows.
	await expect(
		page.getByRole('region', { name: 'Credentials', exact: true }),
	).toBeVisible()
	await expect(page.getByText('Failed to fetch')).not.toBeVisible()

	// Logging out from the account menu clears the signed-in shell.
	await page.goto('/account')
	await expect(page).toHaveURL(/\/account$/)
	await expect(page.getByRole('region', { name: 'Session' })).toHaveCount(0)
	await waitForClientHydration(page)
	await page.getByTestId('account-menu').click()
	await page
		.getByTestId('account-menu-panel')
		.getByRole('menuitem', { name: 'Log out' })
		.click()
	await expect(page).toHaveURL(/\/login$/)
	// The redesigned login screen renders without the site header, so the
	// logged-out state shows the auth card instead of a header "Log in" link.
	await expect(
		page.getByRole('heading', { name: 'Welcome back' }),
	).toBeVisible()
	await expect(
		page.getByRole('menuitem', { name: 'Log out' }),
	).not.toBeVisible()
	await expect(
		page.getByRole('link', {
			name: `@${primaryTestUser.username}`,
		}),
	).not.toBeVisible()

	await page.goto('/privacy')
	await expect(page.getByRole('heading', { name: 'Privacy' })).toBeVisible()
	await expect(
		page.getByRole('heading', { name: 'Connected accounts' }),
	).toBeVisible()
	await expect(
		page.getByRole('heading', { name: 'Google user data' }),
	).toBeVisible()
	await expect(
		page.getByRole('heading', { name: 'What a deployment admin can see' }),
	).toBeVisible()
	await expect(
		page.getByRole('heading', { name: 'What an admin can never see' }),
	).toBeVisible()

	await page.goto('/pricing')
	await expect(
		page.getByRole('heading', { name: 'Free', exact: true }),
	).toBeVisible()
	await expect(
		page.getByRole('heading', { name: 'Pro', exact: true }),
	).toBeVisible()
	await expect(
		page.getByText(
			'Same factory. More room for jobs, workflows, and daily volume. Create organizations and invite team members.',
			{ exact: true },
		),
	).toBeVisible()
	await expect(
		page.getByRole('heading', { name: 'Standard', exact: true }),
	).toHaveCount(0)
	await expect(
		page.getByRole('heading', { name: 'Prepaid credits', exact: true }),
	).toBeVisible()
	await expect(
		page.getByRole('heading', { name: 'Teams / Enterprise', exact: true }),
	).toHaveCount(0)
})

test('logging out lands on /login when the old page has reads in flight', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = `sign-out-${crypto.randomUUID().slice(0, 8)}`
	const user = await seedE2eUser({
		username,
		email: `${username}@example.test`,
	})
	await login({ ...user, mode: 'login' })
	await page.goto('/account')
	await waitForClientHydration(page)
	await page.getByTestId('account-menu').click()

	// Force the order: the server answers the old page's reads after sign-out
	// and before it answers /login.
	const signedOut = createRequestGate()
	const reads: Array<Request> = []
	await page.route('**/_serverFn/**', async (route) => {
		if (route.request().method() === 'GET') {
			reads.push(route.request())
			await signedOut.promise
		}
		await route.continue()
	})
	await page.route(/\/login$/, async (route) => {
		signedOut.resolve()
		await Promise.all(reads.map((read) => read.response()))
		await route.continue()
	})
	// Returning to a tab checks the session and refreshes the page's data.
	await page.evaluate(() => window.dispatchEvent(new Event('focus')))
	await expect.poll(() => reads.length).toBeGreaterThan(0)
	await page
		.getByTestId('account-menu-panel')
		.getByRole('menuitem', { name: 'Log out' })
		.click()

	await expect(page).toHaveURL(/\/login$/)
	await expect(
		page.getByRole('heading', { name: 'Welcome back' }),
	).toBeVisible()
})
