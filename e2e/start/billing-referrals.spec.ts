import { randomUUID } from 'node:crypto'
import { expect, test, waitForClientHydration } from '../playwright-utils.ts'

test('Billing shows the plan before loading the referral panel', async ({
	page,
	login,
}) => {
	const id = randomUUID().slice(0, 8)
	const user = await login({
		email: `billing-referrals-${id}@example.com`,
		username: `billing-referrals-${id}`,
		password: 'billing-referrals-e2e-password',
	})
	// Short enough that the referral panel starts below the fold.
	await page.setViewportSize({ width: 1280, height: 160 })
	await page.goto(`/@${user.username}/-/billing`)
	await waitForClientHydration(page)

	await expect(
		page.getByRole('heading', { name: 'Current plan' }),
	).toBeVisible()
	const referrals = page.locator('[data-page-section="Referrals"]')
	const referralLink = page.getByRole('textbox', { name: 'Your referral link' })
	await expect(referrals).not.toBeInViewport()
	await expect(referralLink).toHaveCount(0)
	await referrals.scrollIntoViewIfNeeded()
	await expect(referralLink).toBeVisible()
	await expect(referralLink).toHaveValue(
		new RegExp(`[?&]ref=${user.username}(?:&|$)`),
	)
})
