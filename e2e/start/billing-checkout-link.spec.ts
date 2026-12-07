import { randomUUID } from 'node:crypto'
import { expect, test, waitForClientHydration } from '../playwright-utils.ts'

test('a checkout link asks for sign-in, then sends the owner to Stripe at full price', async ({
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
	await expect(
		page.getByRole('heading', { name: 'Check out Pro' }),
	).toBeVisible()
	await page.getByRole('button', { name: 'Continue to Stripe' }).click()
	await expect(
		page.getByRole('heading', { name: 'Test checkout' }),
	).toBeVisible()
	await expect(page.getByText('No discount')).toBeVisible()
})

test('a typed billing promo code reaches Stripe checkout', async ({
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
	await page
		.getByRole('textbox', { name: 'Promo code (optional)' })
		.fill('SAVE20')
	await page
		.getByRole('button', { name: 'Subscribe monthly', exact: true })
		.click()
	await expect(
		page.getByRole('heading', { name: 'Test checkout' }),
	).toBeVisible()
	await expect(page.getByText('Discount: promo_e2e_save20')).toBeVisible()
})
