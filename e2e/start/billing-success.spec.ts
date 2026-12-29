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
