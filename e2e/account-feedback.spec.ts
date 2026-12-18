import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import {
	clearAuthRateLimitsInE2eDatabase,
	executeE2eD1Command,
} from './d1-utils.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('account feedback opens a deep link and shows only feedback owned by the signed-in user', async ({
	page,
	seedE2eUser,
}) => {
	test.setTimeout(90_000)
	const nonce = crypto.randomUUID()
	const owner = await seedE2eUser({
		email: `feedback-owner-${nonce}@example.com`,
	})
	const other = await seedE2eUser({
		email: `feedback-other-${nonce}@example.com`,
	})
	const ownId = crypto.randomUUID()
	const otherId = crypto.randomUUID()
	const ownPath = `/account/feedback/${ownId}`
	const otherPath = `/account/feedback/${otherId}`
	executeE2eD1Command(`
		INSERT INTO platform_feedback (
			id, submitter_user_id, submitter_username, submitter_email, category,
			summary, details, status, created_at, updated_at, resolution_note, resolution_pr_urls,
			reviewed_by_user_id, admin_note, reopen_history, resolution_history
		) VALUES
			('${ownId}', '${seedStableUserIdFromEmail(owner.email)}', 'fixture-submit-name', 'fixture-hidden@example.com',
			'bug', 'Save button does not respond', '**Steps** to reproduce: press Save. See <em>label</em>.

<form>
  <input value="&amp;">
</form>', 'resolved',
			'2026-01-12T01:02:03.000Z', '2026-01-13T01:02:03.000Z', 'The save action now retries.',
			'["https://example.com/project/pull/1"]', 'fixture-reviewer',
			'Admin-only triage note', 'Private reopen history', 'Private outcome history'),
			('${otherId}', '${seedStableUserIdFromEmail(other.email)}', 'fixture-other', 'fixture-other@example.com',
			'suggestion', 'Somebody else submitted this', 'A different account owns these details.', 'open',
			'2026-01-12T01:02:03.000Z', '2026-01-12T01:02:03.000Z', NULL, NULL, NULL, NULL, NULL, NULL);
	`)
	try {
		for (const path of ['/account/feedback?page=2', ownPath]) {
			const response = await page.request.get(path, { maxRedirects: 0 })
			expect(response.status()).toBe(302)
			const location = new URL(response.headers().location!, response.url())
			expect(location.pathname).toBe('/login')
			expect(location.searchParams.get('redirectTo')).toBe(path)
		}

		clearAuthRateLimitsInE2eDatabase()
		await page.goto(ownPath)
		await waitForClientHydration(page)
		await page.getByLabel('Email', { exact: true }).fill(owner.email)
		await page.getByLabel('Password', { exact: true }).fill(owner.password)
		await page.getByRole('button', { name: 'Sign in', exact: true }).click()
		await expect(page).toHaveURL(new RegExp(`${ownPath}$`))
		const detail = await page.request.get(ownPath, { maxRedirects: 0 })
		expect(detail.status()).toBe(200)
		await expect(
			page.getByRole('heading', {
				name: 'Save button does not respond',
				level: 1,
			}),
		).toBeVisible()
		await expect(
			page.getByRole('heading', { name: 'Details', level: 2 }),
		).toBeVisible()
		await expect(
			page.locator('strong').filter({ hasText: /^Steps$/ }),
		).toBeVisible()
		await expect(page.getByText('See <em>label</em>.')).toBeVisible()
		await expect(page.locator('pre')).toHaveText(
			/^<form>\n  <input value="&amp;">\n<\/form>$/,
		)
		await expect(page.getByText('bug', { exact: true })).toBeVisible()
		await expect(page.getByText('resolved', { exact: true })).toBeVisible()
		await expect(page.getByText('Jan 12, 2026', { exact: true })).toBeVisible()
		await expect(page.getByText('The save action now retries.')).toBeVisible()
		await expect(
			page.getByRole('link', { name: 'https://example.com/project/pull/1' }),
		).toHaveAttribute('href', 'https://example.com/project/pull/1')
		const detailHtml = await detail.text()
		for (const privateText of [
			'fixture-submit-name',
			'fixture-hidden@example.com',
			'fixture-reviewer',
			'Admin-only triage note',
			'Private reopen history',
			'Private outcome history',
		]) {
			expect(detailHtml).not.toContain(privateText)
		}

		await waitForClientHydration(page)
		const railEntry = page
			.locator('[data-account-navigation]')
			.getByRole('link', { name: 'Feedback', exact: true })
		await expect(railEntry).toHaveAttribute('aria-current', 'page')
		await railEntry.click()
		await expect(
			page.getByRole('heading', { name: 'Feedback', level: 1 }),
		).toBeVisible()
		const ownEntry = page.getByRole('link', {
			name: 'Save button does not respond',
		})
		await expect(ownEntry).toHaveAttribute('href', ownPath)
		await expect(page.getByText('Somebody else submitted this')).toHaveCount(0)
		expect(
			await (await page.request.get('/account/feedback')).text(),
		).not.toContain(otherId)
		await ownEntry.click()
		await expect(page).toHaveURL(new RegExp(`${ownPath}$`))
		await expect(
			page.getByRole('heading', {
				name: 'Save button does not respond',
				level: 1,
			}),
		).toBeVisible()

		for (const path of [otherPath, '/account/feedback/unknown']) {
			const response = await page.request.get(path)
			expect(response.status()).toBe(404)
			expect(await response.text()).not.toContain(
				'Somebody else submitted this',
			)
		}
	} finally {
		executeE2eD1Command(
			`DELETE FROM platform_feedback WHERE id IN ('${ownId}', '${otherId}');`,
		)
	}
})
