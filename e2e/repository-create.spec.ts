import { quoteSqlString } from '@kody-internal/shared/sql-literals.ts'
import { createPreviewPackage } from '../tools/control-kody/package-create.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import {
	createRequestGate,
	expect,
	test,
	waitForClientHydration,
} from './playwright-utils.ts'

test('Repositories are usable while job and webhook badges load', async ({
	page,
	baseURL,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 90_000)
	const runId = Date.now()
	const owner = await seedE2eUser({
		email: `repo-badges-${runId}@example.com`,
		username: `repo-badges-${runId}`,
		password: 'repo-badges-password',
	})
	await login({ ...owner, mode: 'login' })
	const kodyId = 'release-notes'
	await createPreviewPackage({
		origin: baseURL!,
		email: owner.email,
		password: owner.password,
		kodyId,
		headAhead: false,
	})

	const isBadgeRead = (url: URL) => {
		const prefix = '/_serverFn/'
		return (
			url.pathname.startsWith(prefix) &&
			Buffer.from(url.pathname.slice(prefix.length), 'base64url')
				.toString()
				.includes('loadOrgRepositoryCounts')
		)
	}
	const badgesRequested = createRequestGate()
	const badgeGate = createRequestGate()
	await page.route(isBadgeRead, async (route) => {
		badgesRequested.resolve()
		await badgeGate.promise
		await route.continue()
	})
	try {
		await page.goto(`/@${owner.username}/-/repositories`)
		await waitForClientHydration(page)
		await badgesRequested.promise
		const card = page.getByRole('link', {
			name: `@${owner.username}/${kodyId}`,
			exact: true,
		})
		await expect(card).toBeVisible()
		const search = page.getByRole('searchbox', { name: 'Search repositories' })
		await search.fill(kodyId)
		await expect(page).toHaveURL(/q=release-notes/)
		await expect(search).toBeFocused()
		await expect(card).toBeVisible()
		const response = page.waitForResponse((result) =>
			isBadgeRead(new URL(result.url())),
		)
		badgeGate.resolve()
		expect((await response).ok()).toBe(true)
	} finally {
		badgeGate.resolve()
	}
})

test('Repositories shows open merge request badges and a cross-package tab', async ({
	page,
	seedE2eUser,
	login,
}, testInfo) => {
	test.setTimeout(process.env.CI ? 120_000 : 90_000)
	const runId = Date.now()
	const owner = await seedE2eUser({
		email: `repo-requests-${runId}@example.com`,
		username: `repo-requests-${runId}`,
		password: 'repo-requests-password',
	})
	await login({ ...owner, mode: 'login' })
	const repoHref = `/@${owner.username}/-/repositories`
	const requestTab = page.getByRole('tab', { name: 'Open Merge Requests' })
	const requestPanel = page.getByRole('tabpanel', {
		name: 'Open Merge Requests',
	})
	const repositoriesTab = page.getByRole('tab', { name: 'Repositories' })
	await page.goto(repoHref)
	await waitForClientHydration(page)
	await requestTab.click()
	await expect(requestPanel).toHaveText(
		'No open merge requests in this workspace.',
	)

	const email = quoteSqlString(owner.email)
	for (const slug of ['notes', 'planner', 'tracker']) {
		executeE2eD1Command(`
			INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
			SELECT 'package-${runId}-${slug}', personal_org_id, '@${owner.username}/${slug}',
				'${slug}', 'Example package', 'source-${runId}-${slug}'
			FROM users WHERE email = ${email}
		`)
	}
	for (const [slug, id, title, status] of [
		['notes', 'note-sorting', 'Improve note sorting', 'open'],
		['notes', 'note-labels', 'Add note labels', 'open'],
		['planner', 'calendar-layout', 'Update calendar layout', 'open'],
		['tracker', 'resolved', 'Resolved request', 'merged'],
	] as const) {
		executeE2eD1Command(`
			INSERT INTO package_merge_requests (
				id, package_id, owner_user_id, branch, base_commit, head_commit,
				title, requested_by_user_id, status, created_at
			)
			SELECT '${runId}-${id}', 'package-${runId}-${slug}', personal_org_id, '${id}',
				'base', 'head', ${quoteSqlString(title)}, stable_user_id, '${status}', CURRENT_TIMESTAMP
			FROM users WHERE email = ${email}
		`)
	}

	await page.goto(repoHref + '?q=notes')
	await waitForClientHydration(page)
	const repositoryPanel = page.getByRole('tabpanel', { name: 'Repositories' })
	await expect(
		repositoryPanel.getByText('2 open merge requests', { exact: true }),
	).toBeVisible()
	await expect(
		repositoryPanel.getByRole('link', { name: `@${owner.username}/planner` }),
	).toHaveCount(0)
	await repositoriesTab.focus()
	await page.keyboard.press('ArrowRight')
	await expect(requestTab).toBeFocused()
	await expect(requestTab).toHaveAttribute('aria-selected', 'true')
	await expect(page).toHaveURL(repoHref + '?q=notes&tab=open-merge-requests')
	await expect(requestPanel.getByRole('link')).toHaveCount(3)
	await expect(
		requestPanel.getByRole('link', { name: /Improve note sorting/ }),
	).toHaveAttribute(
		'href',
		`/@${owner.username}/notes/merge-requests/${runId}-note-sorting`,
	)
	await expect(
		requestPanel.getByRole('link', { name: /Update calendar layout/ }),
	).toHaveAttribute(
		'href',
		`/@${owner.username}/planner/merge-requests/${runId}-calendar-layout`,
	)
	await expect(requestPanel.getByText('Resolved request')).toHaveCount(0)
	await page.reload()
	await expect(requestPanel.getByRole('link')).toHaveCount(3)
	await page.screenshot({
		path: testInfo.outputPath('open-merge-requests.png'),
	})
	await page.goto(repoHref)
	await expect(
		repositoryPanel.getByText('1 open merge request', { exact: true }),
	).toBeVisible()
	const tracker = repositoryPanel
		.getByRole('listitem')
		.filter({ hasText: `@${owner.username}/tracker` })
	await expect(tracker).toBeVisible()
	await expect(tracker.getByText(/open merge requests?/)).toHaveCount(0)
	await page.screenshot({
		path: testInfo.outputPath('repository-tile-badges.png'),
	})
})

test('Repositories page creates a repository and shows the agent start prompt', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 90_000)
	const runId = Date.now()
	const owner = await seedE2eUser({
		email: `repo-create-${runId}@example.com`,
		username: `repo-create-${runId}`,
		password: 'repo-create-password',
	})
	const repoName = `starter-${runId}`

	await login({ email: owner.email, password: owner.password, mode: 'login' })
	await page.goto(`/@${owner.username}/-/repositories`)
	await waitForClientHydration(page)
	await Promise.all([
		page.waitForURL(new RegExp(`/@${owner.username}/-/repositories/new$`)),
		page.getByTestId('repositories-new').click(),
	])

	const form = page.getByTestId('repository-create-form')
	const ownerPicker = form.getByRole('combobox', { name: 'Owner' })
	await expect(ownerPicker).toHaveText(`@${owner.username} (personal)`)
	await ownerPicker.click()
	await page
		.getByRole('option', { name: `@${owner.username} (personal)` })
		.click()
	const name = form.getByRole('textbox', { name: 'Repository name' })
	await name.fill('Bad Name')
	await expect(page.getByTestId('repository-name-error')).toContainText(
		'only use lowercase letters, numbers, and dashes',
	)
	await expect(name).toHaveAttribute('aria-invalid', 'true')

	await name.fill(repoName)
	await expect(page.getByTestId('repository-name-error')).toHaveCount(0)
	await form.getByRole('button', { name: 'Create repository' }).click()

	await expect(
		page.getByRole('heading', { name: 'Repository created' }),
	).toBeVisible()
	const prompt = page.getByTestId('repository-start-prompt')
	await expect(prompt).toContainText(`@${owner.username}/${repoName}`)
	await expect(prompt).toContainText(
		'https://kody.codes/docs/agent-wiki-repository.md',
	)
	await expect(prompt).toContainText(
		`Clone URL: ${new URL(page.url()).origin}/@${owner.username}/${repoName}.git`,
	)
	await expect(
		page.getByRole('link', { name: 'Open repository' }),
	).toHaveAttribute('href', `/@${owner.username}/${repoName}`)

	await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
	await page.getByRole('button', { name: 'Copy prompt' }).click()
	await expect(
		page.getByRole('status').filter({ hasText: 'Copied' }),
	).toHaveCount(1)
	const copiedPrompt = await page.evaluate(() => navigator.clipboard.readText())
	await expect(prompt).toHaveText(copiedPrompt)
	expect(copiedPrompt).not.toMatch(/\r?\n/)
	expect(copiedPrompt).toContain(`--org ${owner.username}`)
	expect(copiedPrompt).toContain(`?org=${owner.username}`)

	await page.getByRole('button', { name: 'Create another' }).click()
	await name.fill(repoName)
	await form.getByRole('button', { name: 'Create repository' }).click()
	await expect(page.getByTestId('repository-name-error')).toContainText(
		'already exists',
	)
})
