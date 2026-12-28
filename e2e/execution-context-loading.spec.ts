import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('Execution contexts shows a saved machine and its selected detail', async ({
	page,
	login,
	seedE2eUser,
}, testInfo) => {
	const user = await seedE2eUser()
	const personId = seedStableUserIdFromEmail(user.email)
	const contextId = `ec_audit_${Date.now()}`
	executeE2eD1Command(`
		INSERT INTO feature_flag_user_overrides (flag_key, user_id, enabled)
		SELECT 'execution-contexts', id, 0 FROM users WHERE stable_user_id = '${personId}';
		INSERT INTO execution_contexts
			(id, org_id, operator_user_id, name, public_key_jwk, thumbprint, created_at)
		SELECT '${contextId}', COALESCE(NULLIF(personal_org_id, ''), stable_user_id),
			stable_user_id, 'Audit machine', '{}', '${contextId}', CURRENT_TIMESTAMP
		FROM users WHERE stable_user_id = '${personId}';
		INSERT INTO execution_context_notices
			(context_id, org_id, kind, subject_user_id, fingerprint, detail_json, raised_at, updated_at)
		SELECT id, org_id, 'open_shell', operator_user_id, 'open-shell', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
		FROM execution_contexts WHERE id = '${contextId}';
	`)
	await login({ ...user, mode: 'login' })
	await page.setViewportSize({ width: 1280, height: 300 })
	let auditReads = 0
	let runReads = 0
	let accessReads = 0
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		const prefix = '/_serverFn/'
		if (!path.startsWith(prefix)) return
		const name = Buffer.from(path.slice(prefix.length), 'base64url').toString()
		if (name.includes('loadExecutionContextAudit')) auditReads++
		if (name.includes('loadExecutionContextMachineAccess')) accessReads++
		if (name.includes('loadExecutionContextRuns')) runReads++
	})
	const response = await page.goto(`/@${user.username}/-/execution-contexts`)
	expect(response?.status()).toBe(200)
	await waitForClientHydration(page)
	const railLink = page
		.locator('[data-account-nav]')
		.getByRole('link', { name: 'Execution contexts', exact: true })
	await expect(railLink).toBeVisible()
	await expect(railLink.locator('[data-experiment-badge]')).toHaveCount(0)
	const railLinks = page
		.locator('[data-account-nav] details')
		.filter({
			has: page.getByRole('link', { name: 'Execution contexts', exact: true }),
		})
		.locator('a')
	const railBounds = () =>
		railLinks.evaluateAll((links) =>
			links.map((link) => {
				const { x, y, width, height } = link.getBoundingClientRect()
				return { x, y, width, height }
			}),
		)
	const listRailBounds = await railBounds()
	expect(listRailBounds.length).toBeGreaterThan(1)
	const question = 'What is an execution context?'
	await page.getByRole('button', { name: question }).click()
	const explainer = page.getByRole('dialog', { name: question })
	await expect(
		explainer.getByRole('link', { name: 'Execution contexts' }),
	).toHaveAttribute('href', '/docs/execution-contexts')
	await page.keyboard.press('Escape')
	await page.getByRole('link', { name: 'Audit machine', exact: true }).click()
	await expect(page).toHaveURL(new RegExp(`/execution-contexts/${contextId}$`))
	await expect(
		page.getByRole('heading', { name: 'Audit machine' }),
	).toBeVisible()
	expect(await railBounds()).toEqual(listRailBounds)
	await expect(page.getByTestId('context-open-shell')).toContainText(
		"every saved package it loads belongs to the context's org. This applies to ad hoc code and includes transitive dependencies.",
	)
	expect(auditReads).toBe(0)
	expect(runReads).toBe(0)
	expect(accessReads).toBe(0)
	await page
		.locator('[data-page-section="Machine access"]')
		.scrollIntoViewIfNeeded()
	await expect.poll(() => accessReads).toBe(1)
	await expect(page.getByTestId('context-machine-access')).toBeVisible()
	await page.getByTestId('context-run-history-section').scrollIntoViewIfNeeded()
	await expect.poll(() => runReads).toBe(1)
	expect(auditReads).toBe(0)
	await page.getByText('Audit log', { exact: true }).click()
	await expect.poll(() => auditReads).toBe(1)
	await expect(page.getByTestId('context-audit')).toBeVisible()
	await railLink.screenshot({
		path: testInfo.outputPath('execution-contexts-rail.png'),
	})
})
