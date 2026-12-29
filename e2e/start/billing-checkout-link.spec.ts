import { randomUUID } from 'node:crypto'
import { expect, test, waitForClientHydration } from '../playwright-utils.ts'

test('a checkout link asks for sign-in but no longer opens Stripe', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.skip(
		Boolean(process.env.PLAYWRIGHT_BASE_URL),
		'Requires the isolated E2E Stripe simulator',
	)
	const id = randomUUID().slice(0, 8)
	const user = await seedE2eUser({
		email: `checkout-link-${id}@example.com`,
		username: `checkout-link-${id}`,
	})
	const link = `/@${user.username}/-/billing/checkout?plan=pro&interval=year`

	await page.goto(link)
	await expect(page).toHaveURL(/\/login\?/)
	expect(new URL(page.url()).searchParams.get('redirectTo')).toBe(link)

	await login({ ...user, mode: 'login' })
	await page.goto(link)
	await waitForClientHydration(page)
	await expect(page.getByText('Checkout is not available')).toBeVisible()
	await expect(
		page.getByRole('button', { name: 'Continue to Stripe' }),
	).toHaveCount(0)
})

test('billing no longer offers promo checkout', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.skip(
		Boolean(process.env.PLAYWRIGHT_BASE_URL),
		'Requires the isolated E2E Stripe simulator',
	)
	const id = randomUUID().slice(0, 8)
	const user = await seedE2eUser({
		email: `checkout-promo-${id}@example.com`,
		username: `checkout-promo-${id}`,
	})
	await login({ ...user, mode: 'login' })
	await page.goto(`/@${user.username}/-/billing`)
	await waitForClientHydration(page)
	await expect(
		page.getByRole('heading', { name: 'Current plan', exact: true }),
	).toBeVisible()
	await expect(
		page.getByRole('textbox', { name: 'Promo code (optional)' }),
	).toHaveCount(0)
	await expect(
		page.getByRole('button', { name: 'Subscribe monthly' }),
	).toHaveCount(0)
})
