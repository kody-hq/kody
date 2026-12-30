import { randomUUID } from 'node:crypto'
import { seedStableUserIdFromEmail } from '../../tools/seed-sql.ts'
import { executeE2eD1Command } from '../d1-utils.ts'
import { expect, test, waitForClientHydration } from '../playwright-utils.ts'

test('existing subscribers can return from the portal but cannot buy credits', async ({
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
		email: `billing-${id}@example.com`,
		username: `billing-${id}`,
	})
	const userId = seedStableUserIdFromEmail(user.email)
	executeE2eD1Command(
		`UPDATE orgs SET stripe_customer_id = 'cus_e2e_pro_month_${id}' WHERE id = '${userId}'`,
	)
	await login({ ...user, mode: 'login' })
	const billing = `/@${user.username}/-/billing`
	await page.goto(billing)
	await waitForClientHydration(page)
	await page
		.getByRole('button', { name: 'Manage subscription', exact: true })
		.click()
	await expect(
		page.getByRole('heading', { name: 'Test billing portal' }),
	).toBeVisible()
	await page.getByRole('button', { name: 'Return to Kody' }).click()
	await expect(page).toHaveURL(new RegExp(`${billing}$`))
	await page.goto(`/@${user.username}/-/usage`)
	await waitForClientHydration(page)
	await expect(
		page.getByRole('link', { name: 'Manage billing', exact: true }),
	).toHaveAttribute('href', billing)
	await expect(
		page.getByRole('button', { name: '$10', exact: true }),
	).toHaveCount(0)
})

test('a usage organization buys prepaid credits with the simulator and authorizes refill separately', async ({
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
		email: `prepaid-${id}@example.com`,
		username: `prepaid-${id}`,
	})
	await login({ ...user, mode: 'login' })
	const root = `/@${user.username}/-/`
	const credits = root + 'credits'
	for (const area of ['billing', 'usage']) {
		await page.goto(root + area)
		await waitForClientHydration(page)
		await expect(
			page.getByRole('link', {
				name: 'Buy prepaid credits or manage auto-refill',
				exact: true,
			}),
		).toHaveAttribute('href', credits)
		await expect(
			page.getByRole('button', { name: /subscribe|switch to pro/i }),
		).toHaveCount(0)
	}
	await page
		.getByRole('link', {
			name: 'Buy prepaid credits or manage auto-refill',
			exact: true,
		})
		.click()
	await expect(page).toHaveURL(new RegExp(credits + '$'))
	const consent = page.getByRole('checkbox', {
		name: /Authorize automatic charges/,
	})
	const save = page.getByRole('button', { name: 'Save auto-refill' })
	await expect(consent).toBeDisabled()
	const purchase = page.locator('input[name="purchase"]')
	const checkout = page.getByRole('button', { name: 'Continue to Stripe' })
	await purchase.fill('1')
	await checkout.click()
	const purchaseError = page.getByText(/Choose between/)
	await expect(purchaseError).toBeVisible()
	await expect(purchase).toHaveAttribute('aria-invalid', 'true')
	await expect(purchase).toHaveAccessibleDescription(/Choose between/)
	await purchase.fill('25')
	await expect(purchaseError).toHaveCount(0)
	await expect(purchase).not.toHaveAttribute('aria-invalid', 'true')
	await expect(purchase).toHaveAccessibleDescription('')
	await checkout.click()
	await page.getByRole('button', { name: 'Complete test payment' }).click()
	await expect(page).toHaveURL(new RegExp(credits + '$'))
	await waitForClientHydration(page)
	await expect(page.locator('[data-org-credits-balance]')).toHaveText('$25.00')
	await expect(consent).not.toBeChecked()
	await expect(save).toBeDisabled()
	await consent.check()
	const threshold = page.locator('input[name="thresholdCents"]')
	await threshold.fill('0')
	await save.click()
	const refillError = page.getByText(/Enter a positive threshold/)
	await expect(refillError).toBeVisible()
	await purchase.fill('10')
	await expect(refillError).toBeVisible()
	await consent.uncheck()
	await expect(refillError).toHaveCount(0)
	await consent.check()
	await save.click()
	await expect(refillError).toBeVisible()
	await expect(threshold).toHaveAttribute('aria-invalid', 'true')
	await expect(threshold).toHaveAccessibleDescription(
		/Enter a positive threshold/,
	)
	await threshold.fill('25')
	await expect(refillError).toHaveCount(0)
	await expect(threshold).not.toHaveAttribute('aria-invalid', 'true')
	const target = page.locator('input[name="targetCents"]')
	await target.fill('25')
	await save.click()
	await expect(target).toHaveAccessibleDescription(/Set a target/)
	await target.fill('500')
	const cap = page.locator('input[name="monthlyCapCents"]')
	await cap.fill('bad')
	await save.click()
	await expect(cap).toHaveAccessibleDescription(/Set a monthly maximum/)
	await expect(target).toHaveAccessibleDescription('')
	await cap.fill('2500')
	await save.click()
	await expect(
		page.getByText('Auto-refill is on.', { exact: true }),
	).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await expect(consent).toBeChecked()
	await consent.uncheck()
	await save.click()
	await expect(
		page.getByText('Auto-refill is off.', { exact: true }),
	).toBeVisible()
})
