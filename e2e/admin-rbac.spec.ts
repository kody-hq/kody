import { quoteSqlString } from '@kody-internal/shared/sql-literals.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import { saveKeyThroughUi } from './account-fixtures.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('admin RBAC controls access, role assignment, and privacy boundaries', async ({
	page,
	seedE2eUser,
	assignRole,
	login,
}) => {
	const runId = Date.now()
	const adminUser = await seedE2eUser({
		email: `admin-rbac-${runId}@example.com`,
		username: `admin-rbac-${runId}`,
		password: 'admin-rbac-password',
	})
	const memberUser = await seedE2eUser({
		email: `member-rbac-${runId}@example.com`,
		username: `member-rbac-${runId}`,
		password: 'member-rbac-password',
	})

	await assignRole(adminUser.email, 'admin')

	await login({
		email: memberUser.email,
		password: memberUser.password,
		mode: 'login',
	})
	const forbiddenDocument = await page.goto('/admin/users')
	expect(forbiddenDocument?.status()).toBe(403)
	const forbiddenIndex = await page.request.get('/admin', { maxRedirects: 0 })
	expect(forbiddenIndex.status()).toBe(403)
	await expect(page.getByRole('heading', { name: 'Admin users' })).toBeHidden()
	await expect(page.getByText('Forbidden')).toBeVisible()
	const memberUsageResponse = await page.request.get('/admin/users/forbidden')
	expect(memberUsageResponse.status()).toBe(403)
	await page.goto('/admin/insights')
	await expect(
		page.getByRole('heading', { name: 'Admin insights' }),
	).toBeHidden()
	await expect(page.getByText('Forbidden')).toBeVisible()
	await expect(
		page.getByRole('link', { name: 'Admin', exact: true }),
	).toHaveCount(0)

	await saveKeyThroughUi(page, {
		name: 'memberPrivateSecret',
		value: 'super-secret-value',
	})

	await page.context().clearCookies()
	await login({
		email: adminUser.email,
		password: adminUser.password,
		mode: 'login',
	})
	await page.goto('/')

	await expect(
		page.getByRole('link', { name: 'Admin', exact: true }),
	).toBeVisible()
	await page.getByRole('link', { name: 'Admin', exact: true }).click()
	await expect(page).toHaveURL(/\/admin\/users\/?$/)
	await expect(page.getByRole('heading', { name: 'Admin users' })).toBeVisible()

	await page.goto(`/admin/users?q=rbac-${runId}`)
	await expect(
		page.getByRole('link', { name: memberUser.username }),
	).toBeVisible()
	await expect(page.getByText(memberUser.email)).toBeVisible()
	await expect(page.getByText('memberPrivateSecret')).toHaveCount(0)
	await expect(page.getByText('super-secret-value')).toHaveCount(0)

	const usersDocument = await page.request.get(`/admin/users?q=rbac-${runId}`)
	expect(usersDocument.ok()).toBe(true)
	const usersHtml = await usersDocument.text()
	expect(usersHtml).toContain(memberUser.email)
	expect(usersHtml).not.toContain('memberPrivateSecret')
	expect(usersHtml).not.toContain('super-secret-value')

	await page.getByRole('link', { name: memberUser.username }).click()
	await expect(page.getByText('Account metadata only')).toBeVisible()
	await expect(page.getByText('memberPrivateSecret')).toHaveCount(0)
	await expect(page.getByText('super-secret-value')).toHaveCount(0)

	await page.goto(`/admin/users?q=rbac-${runId}`)
	await page.getByRole('link', { name: memberUser.username }).click()
	// Assign requires client hydration before its native mutation can run.
	await waitForClientHydration(page)
	const roleSelect = page.getByLabel('Role', { exact: true })
	await roleSelect.selectOption('admin')
	await page.getByRole('button', { name: 'Assign', exact: true }).click()
	await expect(page.getByText('Assigned admin role.')).toBeVisible()
	await expect(page.getByText('admin, user')).toBeVisible()
	await expect(
		page.getByRole('button', { name: 'Remove', exact: true }),
	).toBeEnabled()

	await page.context().clearCookies()
	await login({
		email: memberUser.email,
		password: memberUser.password,
		mode: 'login',
	})
	await page.goto('/admin/users')
	await expect(
		page.getByRole('heading', { name: 'Admin users', exact: true }),
	).toBeVisible()
})

test('starter package choices load only when the admin opens the picker', async ({
	page,
	request,
	seedE2eUser,
	login,
}) => {
	const stamp = Date.now()
	const admin = await seedE2eUser({
		email: `starter-picker-${stamp}@example.com`,
		username: `starter-picker-${stamp}`,
		password: 'starter-picker-test-password',
		admin: true,
	})
	const orgId = crypto.randomUUID()
	const packageId = crypto.randomUUID()
	const leaf = `navigation-candidate-${stamp}`
	const name = `@kody/${leaf}`
	executeE2eD1Command(`
		INSERT OR IGNORE INTO orgs (id,slug,display_name,created_at,updated_at)
		VALUES (${quoteSqlString(orgId)},'kody','Starter picker fixture',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
		INSERT INTO saved_packages (id,user_id,name,kody_id,description,source_id)
		VALUES (
			${quoteSqlString(packageId)}, (SELECT id FROM orgs WHERE slug='kody'),
			${quoteSqlString(name)}, ${quoteSqlString(leaf)}, 'Starter picker test',
			${quoteSqlString(`source-${packageId}`)}
		)
	`)
	try {
		await login({ email: admin.email, password: admin.password, mode: 'login' })
		const choicesRequests: Array<string> = []
		page.on('request', (call) => {
			const [, id] = new URL(call.url()).pathname.split('/_serverFn/')
			if (
				id &&
				Buffer.from(id, 'base64url')
					.toString()
					.includes('loadAdminStarterCandidateChoices_')
			) {
				choicesRequests.push(call.url())
			}
		})
		const response = await page.goto('/admin/starter-templates/new')
		expect(await response?.text()).not.toContain(name)
		await waitForClientHydration(page)
		const picker = page.getByRole('combobox', { name: 'Kody org package' })
		await expect(picker).toBeVisible()
		expect(choicesRequests).toHaveLength(0)
		await picker.fill(`@kody/${leaf}`)
		const option = page.getByRole('option', { name, exact: true })
		await expect(option).toBeVisible()
		expect(choicesRequests).toHaveLength(1)
		await picker.press('Escape')
		await picker.click()
		await expect(option).toBeVisible()
		expect(choicesRequests).toHaveLength(1)

		const signedOut = await request.get(choicesRequests[0]!, {
			maxRedirects: 0,
		})
		expect(await signedOut.text()).not.toContain(name)
	} finally {
		executeE2eD1Command(`
			DELETE FROM saved_packages WHERE id=${quoteSqlString(packageId)};
			DELETE FROM orgs WHERE id=${quoteSqlString(orgId)} AND slug='kody';
		`)
	}
})

test('an unknown admin suffix shows the missing page without a users result', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const suffix = crypto.randomUUID().slice(0, 8)
	const admin = await seedE2eUser({
		email: `admin-missing-${suffix}@example.com`,
		username: `admin-missing-${suffix}`,
		admin: true,
	})
	const listedUser = await seedE2eUser({
		email: `missing-listed-${suffix}@example.com`,
		username: `missing-listed-${suffix}`,
	})
	await login({ ...admin, mode: 'login' })

	const users = await page.request.get(`/admin/users?q=${listedUser.username}`)
	expect(users.status()).toBe(200)
	expect(await users.text()).toContain(listedUser.email)

	const missing = await page.goto(
		`/admin/users/${suffix}/missing?q=${listedUser.username}`,
	)
	expect(missing?.status()).toBe(404)
	expect(await missing?.text()).not.toContain(listedUser.email)
	await expect(
		page.getByRole('heading', { name: "This doesn't quite connect." }),
	).toBeVisible()
	await expect(page.getByRole('heading', { name: 'Admin users' })).toHaveCount(
		0,
	)
})
