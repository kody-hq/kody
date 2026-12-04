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
