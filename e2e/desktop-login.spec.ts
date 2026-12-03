import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('desktop browser sign-in hydrates and hands a code to the desktop callback', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const errors: Array<string> = []
	page.on('pageerror', (error) => errors.push(error.message))
	const runId = Date.now()
	const user = await seedE2eUser({
		email: `desktop-login-${runId}@example.com`,
		username: `desktop-login-${runId}`,
		password: 'desktop-login-password',
	})
	await login({ ...user, mode: 'login' })
	const callback = 'http://127.0.0.1:45678/kody/desktop/callback'
	let callbackUrl: URL | undefined
	await page.route(`${callback}**`, async (route) => {
		callbackUrl = new URL(route.request().url())
		await route.fulfill({ status: 204 })
	})
	const params = new URLSearchParams({
		callback,
		challenge: 'c'.repeat(43),
		state: 's'.repeat(43),
		mode: 'login',
	})
	await page.goto(`/desktop/login?${params}`)
	await waitForClientHydration(page)
	await expect(
		page.getByRole('heading', { name: 'Sign in to Kody desktop' }),
	).toBeVisible()
	await page
		.getByRole('button', { name: 'Continue to Kody desktop', exact: true })
		.click()
	await expect
		.poll(() => callbackUrl?.searchParams.get('state'))
		.toBe('s'.repeat(43))
	expect(callbackUrl?.searchParams.get('code')).toMatch(/^[A-Za-z0-9_-]{43}$/)
	expect(errors).toEqual([])
})
