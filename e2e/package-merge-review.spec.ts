import { connectAppMcpClient } from '../tools/mcp-oauth-client.ts'
import { quoteSqlString } from '@kody-internal/shared/sql-literals.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import { expect, test } from './playwright-utils.ts'

test('a published package shows its merge review in the initial document', async ({
	page,
	seedE2eUser,
	login,
	baseURL,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 90_000)
	const stamp = Date.now()
	const user = await seedE2eUser({
		email: `merge-review-${stamp}@example.com`,
		username: `merge-review-${stamp}`,
		password: 'package-mapping-merge-review-password',
	})
	await login({ email: user.email, password: user.password, mode: 'login' })
	const kodyId = 'merge-review-example'
	await using connection = await connectAppMcpClient(baseURL!, user)
	const published = await connection.client.callTool({
		name: 'execute',
		arguments: {
			code: `import { kody } from 'kody:runtime'
export default async function main(input) {
	return await kody.packageSave({ files: input.files })
}`,
			params: {
				files: [
					{
						path: 'package.json',
						content: JSON.stringify({
							name: `@${user.username}/${kodyId}`,
							exports: { '.': './src/index.ts' },
							kody: {
								id: kodyId,
								description: 'Merge review browser fixture',
							},
						}),
					},
					{
						path: 'README.md',
						content:
							'# Merge review example\n\n## Intent\n\nVerify the initial merge review.\n',
					},
					{
						path: 'AGENTS.md',
						content: '# Agent notes\n\nOpen the merge review.\n',
					},
					{
						path: 'src/index.ts',
						content: 'export default function main() { return { ok: true } }\n',
					},
				],
			},
		},
	})
	expect(published.isError, JSON.stringify(published.content)).not.toBe(true)

	const repoHref = `/@${user.username}/${kodyId}`
	const listHref = `${repoHref}/merge-requests`
	const nav = page.getByRole('navigation', { name: 'Repository', exact: true })
	const mergeRequestsTab = nav.getByTestId('package-repo-nav-merge-requests')
	const badge = mergeRequestsTab.getByTestId('package-open-merge-request-count')
	await page.goto(repoHref)
	await expect
		.poll(async () =>
			(await nav.getByRole('link').allTextContents()).slice(0, 5),
		)
		.toEqual([
			'Repo',
			'Files',
			'Merge requests',
			'Credentials',
			'Default mappings',
		])
	await expect(mergeRequestsTab).toHaveAttribute('href', listHref)
	await expect(mergeRequestsTab).toHaveAccessibleName('Merge requests')
	await expect(badge).toHaveCount(0)
	await expect(
		page.getByRole('heading', { name: 'Pending changes' }),
	).toHaveCount(0)
	await expect(
		page.getByRole('link', { name: 'View all merge requests' }),
	).toHaveCount(0)
	await mergeRequestsTab.click()
	await expect(page).toHaveURL(listHref)
	await expect(page.getByTestId('package-merge-requests-empty')).toBeVisible()
	await page.mouse.move(0, 0)

	const requestIds: Array<string> = []
	try {
		for (const count of [1, 2]) {
			const requestId = crypto.randomUUID()
			requestIds.push(requestId)
			executeE2eD1Command(`
				INSERT INTO package_merge_requests (
					id, package_id, owner_user_id, branch, base_commit, head_commit,
					title, description, requested_by_user_id, status, created_at
				)
				SELECT ${quoteSqlString(requestId)}, p.id, p.user_id, 'fixture-review-${count}',
					'fixture-base', 'fixture-head', 'Open fixture request', '',
					u.stable_user_id, 'open', CURRENT_TIMESTAMP
				FROM saved_packages p JOIN users u ON u.personal_org_id = p.user_id
				WHERE u.email = ${quoteSqlString(user.email)} AND p.kody_id = ${quoteSqlString(kodyId)}
			`)
			const response = await page.goto(repoHref)
			expect(response?.status()).toBe(200)
			expect(await response!.text()).toContain(
				'data-testid="package-open-merge-request-count"',
			)
			await expect(badge).toHaveText(String(count))
			const openLabel = `${count} open merge request${count === 1 ? '' : 's'}`
			await expect(badge).toHaveAccessibleName(openLabel)
			await expect(mergeRequestsTab).toHaveAccessibleName(
				`Merge requests ${openLabel}`,
			)
		}
	} finally {
		executeE2eD1Command(
			`DELETE FROM package_merge_requests WHERE id IN (${requestIds.map(quoteSqlString).join(',')})`,
		)
	}

	const id = crypto.randomUUID()
	executeE2eD1Command(`
		INSERT INTO package_merge_requests (
			id, package_id, owner_user_id, branch, base_commit, head_commit, title,
			description, requested_by_user_id, status, created_at, resolved_at
		)
		SELECT ${quoteSqlString(id)}, p.id, p.user_id, 'fixture-review',
			'fixture-base', 'fixture-head', 'Review the published fixture',
			'The first response contains this review.', u.stable_user_id,
			'merged', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
		FROM saved_packages p JOIN users u ON u.personal_org_id = p.user_id
		WHERE u.email = ${quoteSqlString(user.email)} AND p.kody_id = ${quoteSqlString(kodyId)}
	`)
	try {
		const response = await page.goto(
			`/@${user.username}/${kodyId}/merge-requests/${id}`,
		)
		expect(response?.status()).toBe(200)
		expect(await response?.text()).toContain(
			'The first response contains this review.',
		)
		await expect(
			page.getByRole('heading', { name: 'Review the published fixture' }),
		).toBeVisible()
	} finally {
		executeE2eD1Command(
			`DELETE FROM package_merge_requests WHERE id=${quoteSqlString(id)}`,
		)
	}

	const approval = await page.goto(
		`/@${user.username}/${kodyId}/approve-publish`,
	)
	expect(approval?.status()).toBe(200)
	expect(await approval!.text()).toContain(
		'data-testid="approve-publish-empty-state"',
	)
	await expect(
		page.getByRole('heading', {
			name: /Nothing to publish: the public version is up to date/,
		}),
	).toBeVisible()

	// Use the real repository HEAD as a first-publish candidate for this disposable package.
	executeE2eD1Command(`
		UPDATE entity_sources SET published_commit = NULL
		WHERE id IN (
			SELECT p.source_id FROM saved_packages p JOIN users u ON u.personal_org_id = p.user_id
			WHERE u.email = ${quoteSqlString(user.email)} AND p.kody_id = ${quoteSqlString(kodyId)}
		)
	`)
	const pending = await page.reload()
	expect(pending?.status()).toBe(200)
	const html = await pending!.text()
	expect(html).toContain('data-testid="package-approve-publish-card"')
	expect(html).toContain('Publish HEAD')
	expect(html).toContain('README.md')
	await expect(
		page.getByRole('heading', { name: 'Publish HEAD' }),
	).toBeVisible()
})
