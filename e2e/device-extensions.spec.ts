import { executionContextListDefaultLimit } from '../packages/worker/universal/execution-contexts.ts'
import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('personal Integrations shows only compatible machines for an opted-in account', async ({
	page,
	login,
	seedE2eUser,
}, testInfo) => {
	const user = await seedE2eUser()
	const personId = seedStableUserIdFromEmail(user.email)
	const id = 'ec_extension_' + crypto.randomUUID().slice(0, 8)
	executeE2eD1Command(`
		INSERT INTO feature_flag_user_overrides (flag_key, user_id, enabled)
		SELECT 'device-extensions', id, 1 FROM users WHERE stable_user_id = '${personId}';
		INSERT INTO execution_contexts (id, org_id, operator_user_id, name, public_key_jwk, thumbprint, created_at,capabilities_json)
		SELECT '${id}',personal_org_id,stable_user_id,'Studio Mac','{}','${id}',CURRENT_TIMESTAMP,'{"os":"darwin"}'
		FROM users WHERE stable_user_id='${personId}';
		INSERT INTO execution_contexts (id, org_id, operator_user_id, name, public_key_jwk, thumbprint, created_at,capabilities_json)
		SELECT '${id}_linux',personal_org_id,stable_user_id,'Linux server','{}','${id}_linux',CURRENT_TIMESTAMP,'{"os":"linux"}'
		FROM users WHERE stable_user_id='${personId}';
	`)
	await login({ ...user, mode: 'login' })
	await page.goto('/@' + user.username + '/-/integrations?q=iMessage')
	await waitForClientHydration(page)
	const section = page.getByRole('region', { name: 'Device extensions' })
	await expect(section.getByRole('heading', { name: 'iMessage' })).toBeVisible()
	await expect(section).toContainText('Studio Mac')
	await expect(section).not.toContainText('Linux server')
	await expect(section).toContainText('Offline')
	await expect(
		section.getByRole('button', { name: /Check .* access/ }),
	).toHaveCount(0)
	await expect(
		section.getByRole('link', { name: 'Manage machines' }),
	).toHaveAttribute('href', '/@' + user.username + '/-/execution-contexts')
	for (const width of [1280, 390]) {
		await page.setViewportSize({ width, height: 844 })
		await expect
			.poll(() => section.evaluate((el) => el.scrollWidth <= el.clientWidth))
			.toBe(true)
		await section.screenshot({
			path: testInfo.outputPath('devices-' + width + '.png'),
		})
	}
	await page
		.getByRole('searchbox', { name: 'Search integrations' })
		.fill('unrelated service')
	await expect(section).toHaveCount(0)
})

test('search can reach a matching Mac after a page of incompatible machines', async ({
	page,
	login,
	seedE2eUser,
}) => {
	const user = await seedE2eUser()
	const personId = seedStableUserIdFromEmail(user.email)
	const id = 'ec_search_' + crypto.randomUUID().slice(0, 8)
	executeE2eD1Command(`
		INSERT INTO feature_flag_user_overrides (flag_key, user_id, enabled)
		SELECT 'device-extensions', id, 1 FROM users WHERE stable_user_id = '${personId}';
		WITH RECURSIVE machines(n) AS (
			SELECT 1 UNION ALL SELECT n + 1 FROM machines WHERE n <= ${executionContextListDefaultLimit}
		)
		INSERT INTO execution_contexts (id, org_id, operator_user_id, name, public_key_jwk, thumbprint, created_at, capabilities_json)
		SELECT '${id}_' || n, personal_org_id, stable_user_id,
			CASE WHEN n = 1 THEN 'Studio Mac' ELSE 'Linux ' || n END,
			'{}', '${id}_' || n, CURRENT_TIMESTAMP,
			CASE WHEN n = 1 THEN '{"os":"darwin"}' ELSE '{"os":"linux"}' END
		FROM users CROSS JOIN machines WHERE stable_user_id = '${personId}';
	`)
	await login({ ...user, mode: 'login' })
	await page.goto('/@' + user.username + '/-/integrations?q=Studio')
	await waitForClientHydration(page)
	const section = page.getByRole('region', { name: 'Device extensions' })
	const more = section.getByRole('button', { name: 'More machines' })
	await expect(more).toBeVisible()
	await expect(section).not.toContainText('Studio Mac')
	await more.click()
	await expect(section).toContainText('Studio Mac')
	await expect(more).toHaveCount(0)
	await page
		.getByRole('searchbox', { name: 'Search integrations' })
		.fill('absent')
	await expect(section).toHaveCount(0)
})

test('an account outside the pilot has no device catalog or device requests', async ({
	page,
	login,
	seedE2eUser,
}) => {
	const user = await seedE2eUser()
	await login({ ...user, mode: 'login' })
	let reads = 0
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (
			path.startsWith('/_serverFn/') &&
			Buffer.from(path.slice('/_serverFn/'.length), 'base64url')
				.toString()
				.includes('loadDeviceExtensions')
		)
			reads++
	})
	await page.goto('/@' + user.username + '/-/integrations')
	await waitForClientHydration(page)
	await expect(
		page.getByRole('region', { name: 'Tools hosted by providers' }),
	).toBeVisible()
	await expect(
		page.getByRole('heading', { name: 'Device extensions' }),
	).toHaveCount(0)
	expect(reads).toBe(0)
})
