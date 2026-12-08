import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { expect, test } from './playwright-utils.ts'

test('admin documents render their first panel for a signed-in admin', async ({
	page,
	seedE2eUser,
	login,
}, testInfo) => {
	test.setTimeout(90_000)
	const admin = await seedE2eUser({ admin: true })
	await login({ ...admin, mode: 'login' })
	const paths = [
		'/admin/codemods',
		'/admin/community-reports',
		'/admin/feature-flags',
		'/admin/insights',
		'/admin/insights/sessions',
		'/admin/orgs',
		'/admin/platform-feedback',
		'/admin/platform-integrations',
		'/admin/platform-integrations/new',
		'/admin/provider-marks',
		'/admin/reserved-usernames',
		'/admin/roles',
		'/admin/starter-templates',
		'/admin/starter-templates/new',
		'/admin/system-email',
		'/admin/users',
		`/admin/orgs/${admin.username}`,
		`/admin/users/${seedStableUserIdFromEmail(admin.email)}`,
	]
	const results = []
	for (const path of paths) {
		const start = performance.now()
		const response = await page.request.get(path, { maxRedirects: 0 })
		const headers = response.headers()
		const html = await response.text()
		results.push({
			path,
			status: response.status(),
			ms: Math.round(performance.now() - start),
			serverTiming: headers['server-timing'] ?? null,
		})
		expect.soft(response.status(), path).toBe(200)
		expect.soft(html.match(/<h1(?:\s|>)/i), path).not.toBeNull()
	}
	await testInfo.attach('admin-route-evidence', {
		body: JSON.stringify(results, null, 2),
		contentType: 'application/json',
	})
})
