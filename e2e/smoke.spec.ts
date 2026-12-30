import { expect, test, waitForClientHydration } from './playwright-utils.ts'
import { ensurePrimaryUserExists, primaryTestUser } from './auth-test-user.ts'
import { clearAuthRateLimitsInE2eDatabase } from './d1-utils.ts'
import { observeLayoutShifts } from './page-settle.ts'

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
	// Finish each document's startup before navigating away. Otherwise
	// Firefox reports canceled imports from hydrateStart as page errors.
	await waitForClientHydration(page)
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
	await waitForClientHydration(page)
	await page.goto(`/@${primaryTestUser.username}/-/jobs`)
	await waitForClientHydration(page)
	const workspaceNav = page.getByRole('complementary', {
		name: 'Workspace navigation',
	})
	const workspaceRail = page.getByRole('navigation', {
		name: 'Workspace sections',
	})
	await expect(workspaceNav.getByTestId('org-switcher')).toHaveCount(0)
	await expect(
		page
			.getByRole('navigation', { name: 'Organizations', exact: true })
			.getByRole('link', { name: /Personal/ }),
	).toHaveAttribute('aria-current', 'true')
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
	// Hold the new document so a deferred read on the old account page
	// would have a chance to redirect back to /account after sign-out.
	let releaseLogin!: () => void
	const held = new Promise<void>((resolve) => {
		releaseLogin = resolve
	})
	await page.route(
		'**/login',
		async (route) => {
			await held
			await route.continue()
		},
		{ times: 1 },
	)
	try {
		// Start observing before the click. Locator assertions wait for the
		// pending document navigation to finish.
		await Promise.all([
			page.waitForFunction(
				() =>
					!document.querySelector('[data-testid="account-menu"]') &&
					!!document.querySelector('[role="status"][aria-label="Loading"]'),
				undefined,
				// WebKit pauses animation frames while the login response is held.
				{ polling: 50 },
			),
			page
				.getByTestId('account-menu-panel')
				.getByRole('menuitem', { name: 'Log out' })
				.click({ noWaitAfter: true }),
		])
	} finally {
		releaseLogin()
	}
	await expect(page).toHaveURL(/\/login$/)
	await waitForClientHydration(page)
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
	await waitForClientHydration(page)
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
})

test('pricing shows prepaid usage and monthly limits without layout shifts', async ({
	page,
	browserName,
}) => {
	// Hold the fonts until first paint so a warm cache can't mask a late swap.
	let releaseFonts!: () => void
	const fonts = new Promise<void>((resolve) => {
		releaseFonts = resolve
	})
	await page.route('**/fonts/*.woff2', async (route) => {
		await fonts
		await route.continue()
	})
	try {
		await page.goto('/pricing', { waitUntil: 'domcontentloaded' })
		if (browserName === 'chromium') {
			await page.waitForFunction(
				() => performance.getEntriesByName('first-contentful-paint').length > 0,
			)
		}
	} finally {
		releaseFonts()
	}
	const shifts =
		browserName === 'chromium'
			? await observeLayoutShifts(page, { buffered: true })
			: null
	await waitForClientHydration(page)
	await expect(page.getByRole('heading', { level: 1 })).toHaveText(
		'Free up to $10 a month',
	)
	await expect(
		page.getByText(
			'Each organization gets $10 in free credits each calendar month.',
			{ exact: false },
		),
	).toBeVisible()
	await expect(page.locator('[data-pricing-page]')).toContainText(
		'$0.018 per 1,000 fetches',
	)
	await expect(page.locator('[data-pricing-page]')).not.toContainText(
		/auto-refill|tracked cost|early adopter|\b5x\b/i,
	)
	await expect(
		page.getByText('Unlimited organizations and members. No seat fees.'),
	).toBeVisible()
	for (const name of [
		'Prepaid credits',
		'Runs',
		'Monthly safety cap',
		'Enterprise',
	]) {
		await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
	}
	await expect(page.getByText('$0.02 per 1,000 runs.')).toBeVisible()
	await expect(
		page.getByText(/At \$2,500 in total usage per organization/),
	).toBeVisible()
	await expect(
		page.getByRole('link', { name: 'Contact us', exact: true }),
	).toHaveAttribute('href', '/contact')
	await page.evaluate(() => document.fonts.ready)
	if (shifts) expect(await shifts()).toEqual([])
})
