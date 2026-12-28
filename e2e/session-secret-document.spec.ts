import { randomUUID } from 'node:crypto'
import { quoteSqlString } from '@kody-internal/shared/sql-literals.ts'
import { saveKeyThroughUi } from './account-fixtures.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import { expect, test } from './playwright-utils.ts'

test('a session secret URL shows no session secret or other rows', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(90_000)
	const suffix = randomUUID().slice(0, 8)
	const user = await seedE2eUser({
		email: `session-secret-${suffix}@example.com`,
		username: `session-secret-${suffix}`,
	})
	await login({ ...user, mode: 'login' })
	await saveKeyThroughUi(page, {
		name: 'ACCOUNT_FIXTURE_KEY',
		value: 'account-fixture-value',
	})
	const value = `session-fixture-value-${suffix}`
	await saveKeyThroughUi(page, { name: 'SESSION_FIXTURE_KEY', value })
	const bucket = randomUUID()
	const session = randomUUID()
	const owner = `(SELECT personal_org_id FROM users WHERE email = ${quoteSqlString(user.email)})`
	executeE2eD1Command(`
		INSERT INTO secret_buckets (id, user_id, scope, binding_key, expires_at)
		VALUES (${quoteSqlString(bucket)}, ${owner}, 'session', ${quoteSqlString(session)},
			strftime('%Y-%m-%dT%H:%M:%SZ','now','+5 minutes'));
		UPDATE secret_entries SET bucket_id = ${quoteSqlString(bucket)}
		WHERE name = 'SESSION_FIXTURE_KEY' AND bucket_id IN (
			SELECT id FROM secret_buckets WHERE user_id = ${owner} AND scope = 'user'
		);
	`)
	try {
		const document = await page.goto(
			`/@${user.username}/-/secrets/session/${session}/SESSION_FIXTURE_KEY`,
		)
		expect(document?.status()).toBe(200)
		const html = await document!.text()
		await expect(
			page.getByRole('table', { name: 'Saved secrets' }),
		).toHaveCount(0)
		expect(html).not.toContain(value)
		await expect(
			page.getByRole('heading', { name: 'Secret not found', exact: true }),
		).toBeVisible()
		await expect(
			page.getByText('SESSION_FIXTURE_KEY', { exact: true }),
		).toHaveCount(0)
		await expect(
			page.getByRole('button', { name: 'Show secret value' }),
		).toHaveCount(0)
	} finally {
		executeE2eD1Command(`
			DELETE FROM secret_entries WHERE bucket_id = ${quoteSqlString(bucket)};
			DELETE FROM secret_buckets WHERE id = ${quoteSqlString(bucket)};
		`)
	}
})
