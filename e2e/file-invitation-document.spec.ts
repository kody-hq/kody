import { createHash, randomUUID } from 'node:crypto'
import { quoteSqlString } from '@kody-internal/shared/sql-literals.ts'
import { connectAppMcpClient } from '../tools/mcp-oauth-client.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import { expect, test, clearBrowserSession } from './playwright-utils.ts'

test('a file invitation shows the offer in the recipient’s initial document', async ({
	page,
	request,
	baseURL,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(90_000)
	const suffix = randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username: `invite-owner-${suffix}`,
		email: `invite-owner-${suffix}@example.com`,
	})
	const recipient = await seedE2eUser({
		username: `invite-guest-${suffix}`,
		email: `invite-guest-${suffix}@example.com`,
	})
	const fileId = randomUUID()
	const fileName = 'Invitation test document.md'
	await using mcp = await connectAppMcpClient(baseURL!, owner)
	const result = await mcp.client.callTool({
		name: 'execute',
		arguments: {
			code: `import { kody } from 'kody:runtime'
export default async function main(input) { return await kody.fileCreate(input) }`,
			params: {
				file_id: fileId,
				write_id: randomUUID(),
				name: fileName,
				content: 'Local invitation fixture.',
			},
		},
	})
	expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
	expect(result.structuredContent).toMatchObject({ result: { ok: true } })

	const id = randomUUID()
	const token = randomUUID()
	const hash = createHash('sha256').update(token).digest('hex')
	const path = `/files/invites/${token}`
	executeE2eD1Command(`
		INSERT INTO invites (
			id, org_id, kind, resource_type, resource_id, preset, invitee_email,
			token_hash, status, invited_by_user_id, expires_at, created_at
		)
		SELECT ${quoteSqlString(id)}, personal_org_id, 'grant', 'file',
			${quoteSqlString(fileId)}, 'read', ${quoteSqlString(recipient.email)},
			${quoteSqlString(hash)}, 'pending', stable_user_id,
			strftime('%Y-%m-%dT%H:%M:%SZ','now','+5 minutes'), CURRENT_TIMESTAMP
		FROM users WHERE email = ${quoteSqlString(owner.email)}
	`)
	try {
		const anonymous = await request.get(path, { maxRedirects: 0 })
		expect(anonymous.headers().location).toMatch(/^\/login/)
		await login({ ...owner, mode: 'login' })
		await page.goto(path)
		await expect(page.getByRole('heading', { name: fileName })).toHaveCount(0)
		await clearBrowserSession(page)
		await login({ ...recipient, mode: 'login' })
		const document = await page.goto(path)
		expect(document?.status()).toBe(200)
		expect(await document?.text()).toContain(fileName)
		await expect(page.getByRole('heading', { name: fileName })).toBeVisible()
		await expect(
			page.getByRole('button', { name: 'Accept invitation' }),
		).toBeVisible()
	} finally {
		executeE2eD1Command(`DELETE FROM invites WHERE id = ${quoteSqlString(id)}`)
	}
})

test('an invitation that is not for this account says so and offers a way out', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const suffix = randomUUID().slice(0, 8)
	const visitor = await seedE2eUser({
		username: `invite-other-${suffix}`,
		email: `invite-other-${suffix}@example.com`,
	})
	await login({ ...visitor, mode: 'login' })
	const document = await page.goto(`/files/invites/${randomUUID()}`)
	expect(document?.status()).toBe(200)
	await expect(
		page.getByText('This invitation is unavailable for this account.'),
	).toBeVisible()
	await expect(page.getByRole('link', { name: 'Go to Kody' })).toHaveAttribute(
		'href',
		'/',
	)
	await expect(
		page.getByRole('button', { name: 'Accept invitation' }),
	).toHaveCount(0)
})
