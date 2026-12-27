import {
	createRequestGate,
	expect,
	test,
	waitForClientHydration,
} from './playwright-utils.ts'

test('Agent profiles: create a profile and a sub-profile, see the tree', async ({
	page,
	login,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 90_000)
	const runId = Date.now()
	const user = await login({
		email: `profiles-${runId}@example.com`,
		username: `profiles-${runId}`,
		password: 'profiles-e2e-password',
	})
	await page.goto('/account/profiles')
	await expect(page).toHaveURL(new RegExp(`/@${user.username}/-/profiles$`))
	await waitForClientHydration(page)

	await expect(page.getByTestId('profiles-empty')).toBeVisible()

	let tokenGate = createRequestGate()
	await page.route(
		(url) => {
			const prefix = '/_serverFn/'
			return (
				url.pathname.startsWith(prefix) &&
				Buffer.from(url.pathname.slice(prefix.length), 'base64url')
					.toString()
					.includes('loadProfileTokens')
			)
		},
		async (route) => {
			await tokenGate.promise
			await route.continue()
		},
	)
	const form = page.getByTestId('profile-create')
	const tree = page.getByRole('tree', { name: 'Agent profiles hierarchy' })
	const root = tree.getByRole('treeitem', { name: /^release-bot,/ })
	try {
		await page
			.getByRole('button', { name: 'Create your first profile' })
			.click()
		await form.locator('input[name="name"]').fill('release-bot')
		await form.getByRole('checkbox', { name: 'org:read', exact: true }).check()
		await form.getByRole('button', { name: 'Create profile' }).click()
		await expect(root).toBeVisible()
		await expect(
			page.getByTestId('profile-detail').getByRole('heading', {
				name: 'release-bot',
			}),
		).toBeVisible()
		await expect(
			page.getByText('Loading tokens…', { exact: true }),
		).toBeVisible()
	} finally {
		tokenGate.resolve()
	}
	await expect(
		page.getByText('No tokens act as this profile yet.'),
	).toBeVisible()

	const grantForm = page.getByTestId('profile-add-grant')
	await expect(grantForm).toHaveCount(0)
	await page.getByRole('button', { name: 'Give access', exact: true }).click()
	await expect(grantForm).toBeVisible()
	await page.getByRole('button', { name: 'Close grant form' }).click()
	await expect(grantForm).toHaveCount(0)

	await page.getByRole('button', { name: 'Add sub-profile' }).click()
	await expect(
		page.getByRole('heading', { name: 'New sub-profile under release-bot' }),
	).toBeVisible()
	const child = tree.getByRole('treeitem', { name: /^changelog-writer,/ })
	tokenGate = createRequestGate()
	try {
		await form.locator('input[name="name"]').fill('changelog-writer')
		await form.getByRole('button', { name: 'Create sub-profile' }).click()
		await expect(child).toHaveAttribute('aria-level', '2')
		await expect(form).toHaveCount(0)
	} finally {
		tokenGate.resolve()
	}
	await expect(root).toHaveAttribute('aria-expanded', 'true')

	await root.focus()
	await page.keyboard.press('ArrowLeft')
	await expect(root).toHaveAttribute('aria-expanded', 'false')
	await expect(child).toBeHidden()
	await page.keyboard.press('ArrowRight')
	await expect(child).toBeVisible()
})

test('Agent profiles: 390px viewport scrolls wide tables inside the card without clipping', async ({
	page,
	login,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 90_000)
	await page.setViewportSize({ width: 390, height: 844 })
	const runId = Date.now()
	const user = await login({
		email: `profiles-mobile-${runId}@example.com`,
		username: `profiles-mobile-${runId}`,
		password: 'profiles-e2e-password',
	})
	await page.goto('/account/profiles')
	await expect(page).toHaveURL(new RegExp(`/@${user.username}/-/profiles$`))
	await waitForClientHydration(page)

	await page.getByRole('button', { name: 'Create your first profile' }).click()
	const form = page.getByTestId('profile-create')
	await form.locator('input[name="name"]').fill('release-automation-bot')
	await form.getByRole('checkbox', { name: 'org:read', exact: true }).check()
	await form.getByRole('checkbox', { name: 'org:execute', exact: true }).check()
	await form.getByRole('button', { name: 'Create profile' }).click()

	const detail = page.getByTestId('profile-detail')
	await expect(
		detail.getByRole('heading', { name: 'release-automation-bot' }),
	).toBeVisible()
	await expect(
		page.getByText('No tokens act as this profile yet.'),
	).toBeVisible()

	await page.getByRole('button', { name: 'Create profile token' }).click()
	await expect(page.getByTestId('profile-tokens')).toBeVisible()
	await page.getByRole('button', { name: 'Done' }).click()

	const grantsScroller = page.getByRole('region', {
		name: 'What it can reach',
	})
	const tokensScroller = page.getByRole('region', {
		name: 'Tokens',
		exact: true,
	})
	await expect(grantsScroller).toBeVisible()
	await expect(tokensScroller).toBeVisible()

	const initial = await page.evaluate(() => {
		const vw = window.innerWidth
		const detailEl = document.querySelector('[data-testid="profile-detail"]')
		const grantsEl = document.querySelector(
			'section[aria-label="Grants"] [role="region"]',
		)
		const tokensEl = document.querySelector(
			'section[aria-label="Profile tokens"] [role="region"]',
		)
		return {
			vw,
			docScrollWidth: document.documentElement.scrollWidth,
			detailClientWidth: detailEl?.clientWidth ?? 0,
			detailScrollWidth: detailEl?.scrollWidth ?? 0,
			grantsRight: grantsEl?.getBoundingClientRect().right ?? 0,
			grantsClientWidth: grantsEl?.clientWidth ?? 0,
			grantsScrollWidth: grantsEl?.scrollWidth ?? 0,
			grantsOverflowX: grantsEl ? getComputedStyle(grantsEl).overflowX : '',
			tokensRight: tokensEl?.getBoundingClientRect().right ?? 0,
			tokensOverflowX: tokensEl ? getComputedStyle(tokensEl).overflowX : '',
		}
	})

	expect(initial.docScrollWidth).toBeLessThanOrEqual(initial.vw)
	expect(initial.detailScrollWidth).toBeLessThanOrEqual(
		initial.detailClientWidth,
	)
	expect(initial.grantsOverflowX).toBe('auto')
	expect(initial.grantsRight).toBeLessThanOrEqual(initial.vw)
	expect(initial.grantsScrollWidth).toBeGreaterThan(initial.grantsClientWidth)
	expect(initial.tokensOverflowX).toBe('auto')
	expect(initial.tokensRight).toBeLessThanOrEqual(initial.vw)

	// Keyboard users can focus the scroller and reach the trailing Remove button.
	await grantsScroller.focus()
	await expect
		.poll(async () => {
			await page.keyboard.press('ArrowRight')
			return grantsScroller.evaluate((el) => {
				const scrollerRect = el.getBoundingClientRect()
				const removeBtn = el.querySelector('button')
				const btnRect = removeBtn?.getBoundingClientRect()
				return (
					el.scrollLeft > 0 &&
					btnRect !== undefined &&
					btnRect.left >= scrollerRect.left &&
					btnRect.right <= scrollerRect.right + 1
				)
			})
		})
		.toBe(true)

	await page.getByTestId('profiles-agent-hints').locator('summary').click()
	const hintsOverflow = await page
		.getByTestId('profiles-agent-hints')
		.evaluate((el) => ({
			right: el.getBoundingClientRect().right,
			clientWidth: el.clientWidth,
			scrollWidth: el.scrollWidth,
			vw: window.innerWidth,
		}))
	expect(hintsOverflow.right).toBeLessThanOrEqual(hintsOverflow.vw)
	expect(hintsOverflow.scrollWidth).toBeLessThanOrEqual(
		hintsOverflow.clientWidth,
	)
})
