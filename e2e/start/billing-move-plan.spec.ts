import { randomUUID } from 'node:crypto'
import { seedStableUserIdFromEmail } from '../../tools/seed-sql.ts'
import { executeE2eD1Command } from '../d1-utils.ts'
import { expect, test, waitForClientHydration } from '../playwright-utils.ts'

function sqlString(value: string) {
	return `'${value.replaceAll("'", "''")}'`
}

test('an existing subscriber cannot move a paid plan to a second org', async ({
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
		email: `move-plan-${id}@example.com`,
		username: `move-plan-${id}`,
	})
	const userId = seedStableUserIdFromEmail(user.email)
	const workSlug = `work-${id}`
	const now = new Date().toISOString()
	// The simulator gives `cus_e2e_pro_month_*` one paid month, 10 days in.
	executeE2eD1Command(`
UPDATE orgs SET stripe_customer_id = ${sqlString(`cus_e2e_pro_month_${id}`)}
WHERE id = ${sqlString(userId)};
INSERT INTO orgs (id, slug, display_name, created_by_user_id, created_at, updated_at)
VALUES (${sqlString(`org-work-${id}`)}, ${sqlString(workSlug)}, 'Work', ${sqlString(userId)}, ${sqlString(now)}, ${sqlString(now)});
INSERT INTO org_memberships (org_id, user_id, role, created_at)
VALUES (${sqlString(`org-work-${id}`)}, ${sqlString(userId)}, 'owner', ${sqlString(now)});
`)
	await login({ ...user, mode: 'login' })
	const billing = `/@${user.username}/-/billing`
	await page.goto(billing)
	await waitForClientHydration(page)
	await expect(
		page.getByRole('button', { name: 'Manage subscription', exact: true }),
	).toBeVisible()
	await expect(
		page.getByRole('link', { name: 'Move this plan to another organization' }),
	).toHaveCount(0)
})
