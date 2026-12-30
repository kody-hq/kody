import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { toCrossJSONAsync } from 'seroval'
import { connectAppMcpClient } from '../tools/mcp-oauth-client.ts'
import { quoteSqlString } from '@kody-internal/shared/sql-literals.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import {
	clearBrowserSession,
	createRequestGate,
	expect,
	test,
	waitForClientHydration,
	type Route,
} from './playwright-utils.ts'
import { requestHasMutationDataFields } from './server-function-requests.ts'

test('a published package shows its merge review in the initial document', async ({
	page,
	seedE2eUser,
	login,
	baseURL,
}, testInfo) => {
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
	await expect(page.getByTestId('package-merge-requests-empty')).toBeVisible({
		timeout: 15_000,
	})
	await expect(page.getByTestId('package-merge-requests-empty')).toContainText(
		"You're all caught up!",
	)
	const filesTab = nav.getByTestId('package-repo-nav-files')
	await expect(filesTab).toHaveAttribute('href', `${repoHref}/tree/HEAD`)
	await page.goto(`${repoHref}/forks`)
	await expect(filesTab).toHaveAttribute('href', `${repoHref}/tree/HEAD`)
	const installOrgQuery = '?org=example-team'
	await page.goto(repoHref + installOrgQuery)
	await expect(mergeRequestsTab).toHaveAttribute(
		'href',
		listHref + installOrgQuery,
	)
	await mergeRequestsTab.click()
	await expect(page).toHaveURL(listHref + installOrgQuery)
	await expect(page.getByTestId('package-merge-requests-empty')).toBeVisible({
		timeout: 15_000,
	})
	// The Repo tab is the way back, and keeps the install org.
	await expect(nav.getByTestId('package-repo-nav-repo')).toHaveAttribute(
		'href',
		repoHref + installOrgQuery,
	)
	await page.mouse.move(0, 0)

	const originalViewport = page.viewportSize()!
	const appFixture = `UPDATE saved_packages SET has_app = ?
		WHERE user_id = (SELECT personal_org_id FROM users WHERE email = ${quoteSqlString(user.email)})
		AND kody_id = ${quoteSqlString(kodyId)}`
	executeE2eD1Command(appFixture.replace('?', '1'))
	try {
		await page.emulateMedia({ reducedMotion: 'reduce' })
		await page.setViewportSize({ width: 1280, height: 800 })
		await page.goto(repoHref)
		const actions = page.getByRole('group', { name: 'Repository actions' })
		const openApp = actions.getByRole('link', { name: 'Open app' })
		await expect(nav).toHaveCount(1)
		await openApp.focus()
		await page.keyboard.press('Tab')
		await expect(nav.getByRole('link').first()).toBeFocused()

		await page.setViewportSize({ width: 480, height: 800 })
		await expect(nav).toHaveCount(1)
		await nav.getByRole('link').last().focus()
		await page.keyboard.press('Tab')
		await expect(actions.locator(':focus')).toBeVisible()

		const chrome = page.getByTestId('package-repo-chrome')
		const title = chrome.getByRole('heading', { level: 1 })
		const back = chrome.getByTestId('package-repo-back')
		const tabIds = [
			'repo',
			'files',
			'merge-requests',
			'credentials',
			'mappings',
			'triggers',
			'collaborators',
			'connected-people',
			'settings',
		]
		const tabs = tabIds.map((id) => nav.getByTestId(`package-repo-nav-${id}`))
		const follow = actions.getByTestId('package-follow-toggle')
		const fork = actions.getByRole('button', { name: 'Fork', exact: true })
		const panel = page.getByTestId('package-follow-panel')
		const repoFont = await tabs[0]!.evaluate((link) => {
			const { fontFamily, fontSize, fontWeight, lineHeight } =
				getComputedStyle(link)
			return { fontFamily, fontSize, fontWeight, lineHeight }
		})
		const expectSharedHeader = async () => {
			await expect(chrome).toHaveCount(1)
			await expect(follow).toHaveAccessibleName('Follow')
			await expect(fork).toBeEnabled()
			for (const tab of tabs) {
				await expect(tab).toHaveCSS('font-family', repoFont.fontFamily)
				await expect(tab).toHaveCSS('font-size', repoFont.fontSize)
				await expect(tab).toHaveCSS('font-weight', repoFont.fontWeight)
				await expect(tab).toHaveCSS('line-height', repoFont.lineHeight)
			}
		}
		const positions = () =>
			Promise.all(
				[back, title, nav].map((locator) =>
					locator.evaluate(async (element) => {
						await document.fonts.ready
						const { x, y } = element.getBoundingClientRect()
						return { x, y: y + window.scrollY }
					}),
				),
			)
		const repoPositions = await positions()
		for (const [index, tab] of tabs.entries()) {
			if (index !== 0) await tab.click()
			await expect(tab).toHaveAttribute('aria-current', 'page')
			await expect(nav.getByRole('link')).toHaveCount(tabs.length)
			for (const sibling of tabs) await expect(sibling).toBeAttached()
			await expectSharedHeader()
			await expect(title).toContainText(kodyId)
			await expect(back).toHaveText('Repositories')
			await expect(back).toHaveAttribute(
				'href',
				`/@${user.username}/-/repositories`,
			)
			await expect
				.poll(async () =>
					Math.max(
						...(await positions()).flatMap(({ x, y }, position) => [
							Math.abs(x - repoPositions[position]!.x),
							Math.abs(y - repoPositions[position]!.y),
						]),
					),
				)
				.toBeLessThanOrEqual(4)
		}
		await mergeRequestsTab.click()
		await follow.click()
		await expect(panel).toBeVisible()
		await expect(page).toHaveURL(listHref)
		await page.goto(`${repoHref}/forks`)
		await expectSharedHeader()
		await waitForClientHydration(page)
		const forkRequest = page.waitForRequest((request) =>
			requestHasMutationDataFields(request, {
				username: user.username,
				kodyId,
			}),
		)
		await fork.click()
		await forkRequest
	} finally {
		executeE2eD1Command(appFixture.replace('?', '0'))
		await page.setViewportSize(originalViewport)
		await page.emulateMedia({ reducedMotion: null })
	}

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
		await expect(
			page
				.locator('header')
				.getByRole('link', { name: 'Back to merge requests' }),
		).toHaveAttribute('href', listHref)
	} finally {
		executeE2eD1Command(
			`DELETE FROM package_merge_requests WHERE id=${quoteSqlString(id)}`,
		)
	}

	const remoteResult = await connection.client.callTool({
		name: 'execute',
		arguments: {
			code: `import { kody } from 'kody:runtime'
export default (input) => kody.packageGetGitRemote({ name: input.name, scope: 'write' })`,
			params: { name: kodyId },
		},
	})
	expect(remoteResult.isError).not.toBe(true)
	const { result: remote } = remoteResult.structuredContent as {
		result: {
			package_id: string
			remote: string
			git_extra_header: string
			git_author: { name: string; email: string }
		}
	}
	const dir = await mkdtemp(join(tmpdir(), 'merge-review-'))
	const branch = 'browser-review'
	const rejectBranch = 'browser-rejection'
	try {
		const git = (...args: Array<string>) => {
			const result = spawnSync(
				'git',
				['--config-env=http.extraHeader=KODY_TEST_GIT_HEADER', ...args],
				{
					cwd: dir,
					stdio: 'ignore',
					env: {
						...process.env,
						GIT_TERMINAL_PROMPT: '0',
						KODY_TEST_GIT_HEADER: remote.git_extra_header,
					},
				},
			)
			expect(result.status, `git ${args[0]}`).toBe(0)
		}
		const commit = (message: string) =>
			git(
				'-c',
				`user.name=${remote.git_author.name}`,
				'-c',
				`user.email=${remote.git_author.email}`,
				'commit',
				'-m',
				message,
			)
		git('init')
		git('fetch', remote.remote, 'HEAD')
		git('switch', '-c', branch, 'FETCH_HEAD')
		await writeFile(join(dir, 'README.md'), '# Proposed README\n')
		await writeFile(join(dir, 'review-notes.md'), '# Review notes\n')
		git('add', 'README.md', 'review-notes.md')
		commit('docs: propose readme update')
		git('push', remote.remote, `HEAD:refs/heads/${branch}`)
		git('switch', '-c', rejectBranch, 'FETCH_HEAD')
		await writeFile(join(dir, 'rejection-notes.md'), '# Rejection fixture\n')
		git('add', 'rejection-notes.md')
		commit('docs: propose alternate update')
		git('push', remote.remote, `HEAD:refs/heads/${rejectBranch}`)
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
	const visibility = await connection.client.callTool({
		name: 'execute',
		arguments: {
			code: `import { kody } from 'kody:runtime'
export default (input) => kody.packageUpdate({ package_id: input.id, changes: { visibility: 'public' } })`,
			params: { id: remote.package_id },
		},
	})
	expect(visibility.isError).not.toBe(true)
	const outsider = await seedE2eUser({
		email: `merge-review-visitor-${stamp}@example.com`,
		username: `mr-visitor-${stamp}`,
		password: 'package-review-visitor-password',
	})
	await clearBrowserSession(page)
	await login({ ...outsider, mode: 'login' })
	expect((await page.goto(repoHref))?.status()).toBe(200)
	await expect(
		nav.getByRole('link', { name: 'Repo', exact: true }),
	).toBeVisible()
	await expect(mergeRequestsTab).toHaveCount(0)
	expect((await page.goto(listHref))?.status()).toBe(404)

	const grantId = crypto.randomUUID()
	executeE2eD1Command(`
		INSERT INTO grants (
			id, org_id, resource_type, resource_id, subject_type, subject_id,
			preset, created_by_user_id, created_at, updated_at
		)
		SELECT ${quoteSqlString(grantId)}, p.user_id, 'package', p.id, 'user', reader.stable_user_id,
			'use', owner.stable_user_id, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
		FROM saved_packages p JOIN users owner ON owner.personal_org_id = p.user_id
		JOIN users reader ON reader.email = ${quoteSqlString(outsider.email)}
		WHERE p.id = ${quoteSqlString(remote.package_id)} AND owner.email = ${quoteSqlString(user.email)};
		INSERT INTO grant_permissions (grant_id, permission) VALUES (${quoteSqlString(grantId)}, 'package:read');
	`)
	await page.goto(repoHref)
	await expect(mergeRequestsTab).toBeVisible()
	await mergeRequestsTab.click()
	await expect(page.getByTestId('package-merge-requests-list')).toBeVisible()
	await expect(page.getByTestId('package-branch-without-request')).toHaveCount(
		0,
	)

	await clearBrowserSession(page)
	await login({ ...user, mode: 'login' })
	await page.goto(listHref)
	await waitForClientHydration(page)
	await expect(
		page.getByRole('heading', { name: 'Branches without a request' }),
	).toBeVisible()
	const branchForm = page
		.getByTestId('package-branch-without-request')
		.filter({ hasText: branch })
	await branchForm.locator('summary').click()
	await expect(branchForm.getByLabel('Title')).toHaveValue(
		`Changes from ${branch}`,
	)
	await branchForm
		.getByLabel('Description')
		.fill('Submitted from the branch form.')
	await branchForm.getByRole('button', { name: 'Open merge request' }).click()
	await expect(
		page.getByRole('heading', { name: `Changes from ${branch}` }),
	).toBeVisible()
	// The next visit holds the checks request. Finish this one first so the
	// reopened review cannot reuse a request that started before page.route.
	await expect(page.getByTestId('approve-publish-checks-passed')).toBeVisible()
	await page
		.getByTestId('package-merge-request-detail')
		.getByRole('link', { name: 'Back to merge requests' })
		.click()
	const requestLink = page.getByRole('link', { name: `Changes from ${branch}` })
	await expect(requestLink).toBeVisible()
	await expect(
		page
			.getByTestId('package-merge-request-item')
			.filter({ has: requestLink })
			.getByTestId('package-merge-request-check-status-badge'),
	).toHaveText('Checks passed')
	const openWorkspace = page.getByRole('region', { name: 'Open', exact: true })
	await expect(
		openWorkspace.getByRole('link', { name: `Changes from ${branch}` }),
	).toBeVisible()
	await expect(branchForm).toHaveCount(0)

	const headerBack = page
		.locator('header')
		.getByRole('link', { name: 'Back to merge requests' })
	await test.step('shows why Merge waits for publish checks in both themes', async () => {
		const merge = page.getByTestId('package-merge-request-merge')
		const panel = page.getByTestId('package-merge-request-publish-checks')
		const description = page.getByTestId('package-merge-request-description')
		const spinner = panel.getByRole('heading').locator('[aria-hidden="true"]')
		const running = page.getByRole('link', {
			name: 'Publish checks running...',
		})
		const failed = page.getByRole('link', {
			name: 'Branch publish checks failed.',
		})
		const gate = createRequestGate()
		let checksOk = false
		const holdChecks = async (route: Route) => {
			if (
				!requestHasMutationDataFields(
					route.request(),
					{ packageId: remote.package_id },
					['requestId', 'expectedBaseCommit'],
				) ||
				!route.request().postData()?.includes('"commit"')
			) {
				return route.fallback()
			}
			await gate.promise
			await route.fulfill({
				headers: {
					'content-type': 'application/json',
					'x-tss-serialized': 'true',
				},
				body: JSON.stringify(
					await toCrossJSONAsync({
						result: {
							ok: true,
							commit: 'a'.repeat(40),
							checksOk,
							failedChecks: checksOk
								? []
								: [{ kind: 'manifest', message: 'Check the manifest.' }],
						},
					}),
				),
			})
		}
		await page.route('**/_serverFn/**', holdChecks)
		try {
			await requestLink.click()
			await expect(merge).toBeDisabled()
			await expect(merge).toHaveAccessibleDescription(
				'Publish checks running...',
			)
			await expect(running).toHaveAttribute(
				'href',
				'#package-merge-request-publish-checks',
			)
			await expect(panel.getByRole('status')).toContainText(
				'Merge is unavailable while checks run.',
			)
			for (const colorScheme of ['light', 'dark'] as const) {
				await page.emulateMedia({ colorScheme, reducedMotion: 'no-preference' })
				const baseStyle = await description.evaluate((node) => {
					const style = getComputedStyle(node)
					return {
						border: style.borderTopColor,
						background: style.backgroundColor,
					}
				})
				await expect(panel).not.toHaveCSS('border-top-color', baseStyle.border)
				await expect(panel).not.toHaveCSS(
					'background-color',
					baseStyle.background,
				)
				await expect(spinner).toHaveCSS('animation-name', 'inline-spinner-spin')
				await expect(running.locator('[aria-hidden="true"]')).toHaveCSS(
					'animation-name',
					'inline-spinner-spin',
				)
				await panel.screenshot({
					path: testInfo.outputPath(
						`publish-checks-running-${colorScheme}.png`,
					),
				})
				await running
					.locator('..')
					.locator('..')
					.screenshot({
						path: testInfo.outputPath(`merge-checks-hint-${colorScheme}.png`),
					})
			}
			await running.click()
			await expect(page).toHaveURL(/#package-merge-request-publish-checks$/)
			await expect(panel).toBeInViewport()
			gate.resolve()
			await expect(panel.getByRole('alert')).toContainText(
				'Check the manifest.',
			)
			await expect(failed).toBeVisible()
			await expect(merge).toHaveAccessibleDescription(
				'Branch publish checks failed. Merge checks the merge result.',
			)
			await expect(merge).toBeEnabled()
			await expect(spinner).toHaveCount(0)

			checksOk = true
			await page.reload()
			await expect(panel.getByRole('status')).toHaveText(
				'Publish checks passed for this commit.',
			)
			await expect(merge).toBeEnabled()
			await expect(running).toHaveCount(0)
			await expect(failed).toHaveCount(0)
			await expect(spinner).toHaveCount(0)
			await expect(panel).toHaveCSS(
				'border-top-color',
				await description.evaluate(
					(node) => getComputedStyle(node).borderTopColor,
				),
			)
		} finally {
			gate.resolve()
			await page.unroute('**/_serverFn/**', holdChecks)
			await page.emulateMedia({ colorScheme: null, reducedMotion: null })
			await page.goto(listHref)
		}
	})
	await test.step('shows the review controls and reports merge progress and outcomes', async () => {
		await requestLink.click()
		await expect(headerBack).toBeInViewport()
		await expect(headerBack).toHaveAttribute('href', listHref)
		await page.screenshot({
			path: testInfo.outputPath('merge-request-header.png'),
		})
		const merge = page.getByTestId('package-merge-request-merge')
		const diff = page.getByTestId('package-publish-diff')
		await page
			.locator('[data-page-section="Published tree vs merge result"]')
			.scrollIntoViewIfNeeded()
		const files = diff.getByRole('list', { name: 'Changed files' })
		await expect(files.getByRole('listitem')).toHaveCount(2)
		const readme = files
			.getByTestId('package-publish-diff-file')
			.filter({ hasText: 'README.md' })
		const summary = readme.locator('summary')
		const chevron = summary.locator('[data-icon="chevron-right"]')
		await expect(chevron).toBeVisible()
		await expect(chevron).toHaveCSS('transform', 'none')
		await summary.press('Enter')
		await expect(readme.locator('pre')).toBeVisible()
		await expect(chevron).toHaveCSS('transform', 'matrix(0, 1, -1, 0, 0, 0)')
		await page.screenshot({
			path: testInfo.outputPath('merge-request-diff.png'),
		})
		await summary.press('Enter')
		await expect(readme.locator('pre')).toBeHidden()
		await expect(chevron).toHaveCSS('transform', 'none')
		const detail = page.getByTestId('package-merge-request-detail')
		await expect(
			detail.getByRole('button', { name: 'Reject request' }),
		).toBeVisible()
		await expect(
			page.getByRole('textbox', { name: 'Optional reason' }),
		).toBeHidden()
		await merge.scrollIntoViewIfNeeded()
		await page.screenshot({
			path: testInfo.outputPath('merge-request-actions.png'),
		})
		const status = detail
			.getByRole('status')
			.and(page.getByTestId('package-merge-request-status'))
		await expect(status).toBeEmpty()
		const initialStatus = await status.elementHandle()
		const progress = status.filter({ hasText: 'Merging...' })
		const result = page.getByTestId('package-merge-request-result')
		const error = page.getByTestId('package-merge-request-message')
		const isMergeRequest = (route: Route) =>
			requestHasMutationDataFields(route.request(), {
				packageId: remote.package_id,
			}) && route.request().postData()?.includes('expectedBaseCommit')
		const gate = createRequestGate()
		const holdMerge = async (route: Route) => {
			if (!isMergeRequest(route)) return route.fallback()
			await gate.promise
			await route.abort('failed')
		}
		await page.route('**/_serverFn/**', holdMerge)
		try {
			await merge.click()
			await expect(merge).toHaveAccessibleName('Merging...')
			await expect(merge).toBeDisabled()
			await expect(merge.locator('span[aria-hidden="true"]')).toBeVisible()
			await expect(progress).toBeVisible()
			expect(
				await progress.evaluate(
					(node, initial) => node === initial,
					initialStatus,
				),
			).toBe(true)
			await expect(progress.locator('span[aria-hidden="true"]')).toBeVisible()
			await expect(result).toBeHidden()
			await page.screenshot({ path: testInfo.outputPath('merging.png') })
		} finally {
			gate.resolve()
		}

		await expect(error.and(detail.getByRole('alert'))).toBeVisible()
		await page.unroute('**/_serverFn/**', holdMerge)
		await expect(progress).toBeHidden()
		await expect(status).toBeEmpty()
		await expect(merge).toHaveAccessibleName('Merge')
		await expect(merge).toBeEnabled()
		await page.screenshot({ path: testInfo.outputPath('merge-error.png') })

		const failMergeChecks = async (route: Route) => {
			if (!isMergeRequest(route)) return route.fallback()
			await route.fulfill({
				headers: {
					'content-type': 'application/json',
					'x-tss-serialized': 'true',
				},
				body: JSON.stringify(
					await toCrossJSONAsync({
						result: {
							status: 'checks_failed',
							checks: {
								run_id: 'check-run',
								manifest_name: null,
								failed_checks: [
									{ kind: 'manifest', message: 'Check the merged manifest.' },
								],
							},
						},
					}),
				),
			})
		}
		await page.route('**/_serverFn/**', failMergeChecks)
		await merge.click()
		await expect(result).toContainText(
			'Publish checks failed on the merge result.',
		)
		await expect(result).toContainText('Check the merged manifest.')
		await page.unroute('**/_serverFn/**', failMergeChecks)

		const requestFinishPublishing = async (route: Route) => {
			if (!isMergeRequest(route)) return route.fallback()
			await route.fulfill({
				headers: {
					'content-type': 'application/json',
					'x-tss-serialized': 'true',
				},
				body: JSON.stringify(
					await toCrossJSONAsync({
						result: {
							status: 'finish_publishing',
							merged_commit: 'a'.repeat(40),
						},
					}),
				),
			})
		}
		await page.route('**/_serverFn/**', requestFinishPublishing)
		await merge.click()
		const finish = detail.getByTestId('package-merge-request-finish-publishing')
		await expect(finish).toBeEnabled()
		await expect(result).toHaveAttribute('data-status', 'finish_publishing')
		await page.unroute('**/_serverFn/**', requestFinishPublishing)

		const finishGate = createRequestGate()
		const interruptFinish = async (route: Route) => {
			if (!isMergeRequest(route)) return route.fallback()
			await finishGate.promise
			await route.abort('failed')
		}
		await page.route('**/_serverFn/**', interruptFinish)
		try {
			await finish.click()
			await expect(finish).toHaveAccessibleName('Merging...')
			await expect(finish).toBeDisabled()
			await expect(progress).toBeVisible()
			await expect(result).toBeHidden()
		} finally {
			finishGate.resolve()
		}
		await expect(error).toBeVisible()
		await expect(finish).toHaveCount(0)
		await expect(merge).toBeEnabled()
		await page.unroute('**/_serverFn/**', interruptFinish)

		await merge.click()
		await expect(error).toBeHidden()
		await expect(
			status.getByTestId('package-merge-request-result'),
		).toContainText(/Merged as .+ and published\./, { timeout: 20_000 })
		expect(
			await status.evaluate((node, initial) => node === initial, initialStatus),
		).toBe(true)
		await expect(result).toHaveAttribute('data-status', 'merged')
		await expect(progress).toBeHidden()
		await result.scrollIntoViewIfNeeded()
		await page.screenshot({ path: testInfo.outputPath('merge-success.png') })
	})

	await headerBack.click()
	await expect(page).toHaveURL(listHref)
	await page.reload()
	await expect(openWorkspace).toContainText('There are no open merge requests.')
	await expect(openWorkspace.locator('article')).toHaveCount(0)
	const history = page.getByRole('region', { name: 'Recently resolved' })
	await expect(
		history.getByRole('link', { name: `Changes from ${branch}` }),
	).toBeVisible()
	await expect(history.getByText('Merged', { exact: true })).toBeVisible()
	await page.getByTestId('package-merge-requests-list').scrollIntoViewIfNeeded()
	await page.screenshot({ path: testInfo.outputPath('merge-request-list.png') })

	await test.step('confirms rejection, handles failure, and saves the reason on retry', async () => {
		await waitForClientHydration(page)
		const rejectBranchForm = page
			.getByTestId('package-branch-without-request')
			.filter({ hasText: rejectBranch })
		await rejectBranchForm.locator('summary').click()
		await rejectBranchForm
			.getByRole('button', { name: 'Open merge request' })
			.click()
		const title = `Changes from ${rejectBranch}`
		const heading = page.getByRole('heading', { name: title })
		await expect(heading).toBeVisible()

		const detailHref = page.url()
		const requestId = new URL(detailHref).pathname.split('/').at(-1)!
		const trigger = page.getByTestId('package-merge-request-reject')
		const popup = page.getByRole('dialog', { name: 'Reject merge request?' })
		const reason = popup.getByRole('textbox', { name: 'Optional reason' })
		const confirm = popup.getByTestId('package-merge-request-reject-now')
		const reasonText = 'Please revise the proposal.'
		const mutationFields = { packageId: remote.package_id, requestId }
		const gate = createRequestGate()
		let attempts = 0
		const interruptReject = async (route: Route) => {
			if (!requestHasMutationDataFields(route.request(), mutationFields)) {
				return route.fallback()
			}
			attempts++
			await gate.promise
			await route.abort('failed')
		}
		await page.route('**/_serverFn/**', interruptReject)
		try {
			await expect(reason).toBeHidden()
			await trigger.press('Enter')
			await expect(popup).toBeVisible()
			await expect(reason).toBeFocused()
			await expect(confirm).toHaveAccessibleName('Reject now')
			await page.screenshot({ path: testInfo.outputPath('reject-popover.png') })
			await reason.press('Enter')
			await expect(popup).toBeVisible()
			await reason.press('Escape')
			await expect(popup).toBeHidden()
			await expect(trigger).toBeFocused()

			await trigger.click()
			await expect(popup).toBeVisible()
			await page.getByText(title, { exact: true }).click()
			await expect(popup).toBeHidden()
			await expect(trigger).toBeFocused()
			expect(attempts).toBe(0)

			await trigger.click()
			await reason.fill(reasonText)
			const firstAttempt = page.waitForRequest((request) =>
				requestHasMutationDataFields(request, {
					...mutationFields,
					reason: reasonText,
				}),
			)
			await confirm.click()
			await firstAttempt
			await expect(confirm).toHaveAccessibleName('Rejecting...')
			await expect(confirm).toBeDisabled()
			await expect(reason).not.toBeEditable()
			await page.keyboard.press('Escape')
			await expect(popup).toBeVisible()
			await page.screenshot({ path: testInfo.outputPath('reject-pending.png') })
		} finally {
			gate.resolve()
		}

		await expect(popup.getByRole('alert')).toBeVisible()
		await expect(reason).toHaveValue(reasonText)
		await expect(confirm).toBeEnabled()
		await page.screenshot({ path: testInfo.outputPath('reject-error.png') })
		await page.unroute('**/_serverFn/**', interruptReject)
		await confirm.press('Enter')
		await expect(page).toHaveURL(listHref)
		const rejected = history.getByRole('link', { name: title })
		await expect(rejected).toBeVisible()
		await rejected.click()
		await expect(page).toHaveURL(detailHref)
		await expect(
			page.getByTestId('package-merge-request-reject-reason'),
		).toContainText(reasonText)
		await expect(trigger).toBeHidden()
	})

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
