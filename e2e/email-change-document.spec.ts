import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { quoteSqlString } from '@kody-internal/shared/sql-literals.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import { expect, test } from './playwright-utils.ts'

test('an email change link shows confirmation in its initial document', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const suffix = randomUUID().slice(0, 8)
	const user = await seedE2eUser({
		email: `before-change-${suffix}@example.com`,
		username: `email-change-${suffix}`,
	})
	const newEmail = `after-change-${suffix}@example.com`
	const token = randomBytes(32).toString('hex')
	const hash = createHash('sha256').update(token).digest('hex')
	const path = `/verify-email-change?token=${token}`
	executeE2eD1Command(`
		INSERT INTO pending_email_changes (user_id, new_email, token_hash, expires_at)
		SELECT id, ${quoteSqlString(newEmail)}, ${quoteSqlString(hash)},
			${Date.now() + 300_000}
		FROM users WHERE email = ${quoteSqlString(user.email)}
	`)
	try {
		await login({ ...user, mode: 'login' })
		const head = await page.request.head(path)
		expect(head.status()).toBe(405)
		const document = await page.goto(path)
		expect(document?.status()).toBe(200)
		expect(await document?.text()).toContain('Email changed')
		await expect(
			page.getByRole('heading', { name: 'Email changed' }),
		).toBeVisible()

		const account = await page.request.get('/account', { maxRedirects: 0 })
		expect(account.status()).toBe(200)
		expect(await account.text()).toContain(newEmail)
	} finally {
		executeE2eD1Command(
			`DELETE FROM pending_email_changes WHERE token_hash = ${quoteSqlString(hash)}`,
		)
	}
})
