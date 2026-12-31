import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { connectAppMcpClient } from '../tools/mcp-oauth-client.ts'
import { openRehearsalSession } from '../tools/preview-rehearsal/kody-session.ts'
import {
	mintCliToken,
	readRecord,
	readStringAt,
} from '../tools/preview-rehearsal/cli-token.ts'
import { createPreviewPackage } from '../tools/control-kody/package-create.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('Builds checks a saved commit, links to its output and reruns without publishing', async ({
	page,
	baseURL,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 150_000 : 100_000)
	const owner = await seedE2eUser()
	await login({ ...owner, mode: 'login' })
	const repo = 'release-notes'
	await createPreviewPackage({
		origin: baseURL!,
		email: owner.email,
		password: owner.password,
		kodyId: repo,
		headAhead: false,
	})
	const base = '/@' + owner.username + '/-/repositories'
	await page.goto(base)
	await waitForClientHydration(page)
	await page.getByRole('tab', { name: 'Builds' }).click()
	await expect(page).toHaveURL(base + '/builds')
	await expect(page.getByText('No builds yet.')).toBeVisible()
	await page.getByRole('button', { name: 'Run checks' }).click()
	const dialog = page.getByRole('dialog')
	await expect(dialog.getByRole('combobox')).toHaveValue(repo)
	await dialog.getByRole('button', { name: 'Run checks' }).click()
	const report = page.getByRole('article')
	await expect(
		report.getByRole('heading', { name: repo + ' · Check' }),
	).toBeVisible({ timeout: 30_000 })
	await expect(report.getByText('Succeeded', { exact: true })).toBeVisible({
		timeout: 50_000,
	})
	const first = page.url()
	const commit = await report.locator('a[href*="/tree/"]').getAttribute('href')
	expect(commit).toMatch(/\/tree\/[0-9a-f]{40}$/)
	const log = report.getByRole('log')
	await expect(log).toContainText('All checks passed.')
	const timeline = page.getByRole('navigation', { name: 'Pipeline stages' })
	await expect(log).toContainText('SKIP  typecheck')
	const executor = report.getByRole('button', { name: 'Executor', exact: true })
	await executor.click()
	await expect(executor).toHaveAttribute('aria-pressed', 'true')
	await expect(log).toContainText('Validated package.json.')
	await expect(log).not.toContainText('Cloning commit')
	await page.reload()
	await waitForClientHydration(page)
	await expect(executor).toHaveAttribute('aria-pressed', 'true')
	await expect(log).not.toContainText('Cloning commit')
	await executor.click()
	await expect(log).toContainText('Cloning commit')
	await timeline
		.getByRole('link', { name: /^Bundle check,/ })
		.click({ timeout: 5000 })
	await expect(page).toHaveURL(/stage=s/)
	await expect(log).toContainText('Bundled')
	await expect(log).not.toContainText('Cloning commit')
	await report.getByRole('link', { name: 'All stages', exact: true }).click()
	await expect(log).toContainText('Cloning commit')
	const find = report.getByRole('searchbox', { name: 'Search log' })
	await find.fill('CLONING COMMIT')
	await report.getByRole('link', { name: 'Expand log' }).click()
	await expect(timeline).not.toBeVisible()
	await expect(find).toHaveValue('CLONING COMMIT')
	await report.getByRole('link', { name: 'Show pipeline' }).click()
	await expect(timeline).toBeVisible()
	await expect(report.getByText('1 of 1', { exact: true })).toBeVisible()
	const selectedLine = log.locator('a[aria-current="location"]')
	await selectedLine.press('Enter')
	await expect(selectedLine).toBeFocused()
	await expect(page).toHaveURL(/line=\d+/)
	await page.reload()
	await waitForClientHydration(page)
	await expect(log.locator('a[aria-current="location"]')).toBeInViewport()
	const line = Number(new URL(page.url()).searchParams.get('line'))
	await report.getByRole('button', { name: 'Select range' }).click()
	await log
		.getByRole('link', { name: 'Link to line ' + (line + 2), exact: true })
		.click()
	await expect(page).toHaveURL(new RegExp('line=' + line + '-' + (line + 2)))
	await page.reload()
	await waitForClientHydration(page)
	await expect(
		report.getByRole('button', {
			name: 'Copy link to lines ' + line + ' to ' + (line + 2),
		}),
	).toBeVisible()
	await expect(
		report.getByRole('button', { name: 'Copy lines', exact: true }),
	).toBeVisible()
	await log
		.getByRole('link', { name: 'Link to line ' + (line - 1), exact: true })
		.click({ modifiers: ['Shift'] })
	await expect(
		report.getByRole('button', {
			name: 'Copy link to lines ' + (line - 1) + ' to ' + line,
		}),
	).toBeVisible()
	await report.getByRole('link', { name: 'Clear range' }).click()
	await expect(page).toHaveURL(first)
	await page.getByRole('button', { name: 'Rerun checks' }).click()
	const parent = report.getByRole('link', { name: 'Original build' })
	await expect(parent).toBeVisible({ timeout: 30_000 })
	await expect(report.getByText('Succeeded', { exact: true })).toBeVisible({
		timeout: 50_000,
	})
	expect(page.url()).not.toBe(first)
	await report.getByRole('link', { name: 'Compare stages' }).click()
	await expect(timeline.getByText('Change', { exact: true })).toBeVisible()
	await expect(timeline.getByText(/Previous success/)).toBeVisible()
	await report.getByRole('link', { name: 'Hide comparison' }).click()
	await expect(timeline.getByText('Change', { exact: true })).not.toBeVisible()
	await expect(parent).toHaveAttribute('href', new URL(first).pathname)
	await expect(report.locator('a[href*="/tree/"]')).toHaveAttribute(
		'href',
		commit!,
	)
	const rerun = page.url()
	await report.getByRole('link', { name: /^View workflow / }).click()
	await expect(page).toHaveURL(/\/-\/workflows\//)
	await page.getByRole('link', { name: 'View pipeline and logs' }).click()
	await expect(page).toHaveURL(rerun)
	await report
		.getByRole('navigation', { name: 'Build navigation' })
		.getByRole('link', { name: 'Builds', exact: true })
		.click()
	const search = page.getByRole('searchbox', { name: 'Find builds' })
	await search.fill('missing')
	await expect(page.getByText('No builds match these filters.')).toBeVisible()
	await expect(search).toBeFocused()
	await search.fill(commit!.split('/').at(-1)!)
	await expect(
		page.getByRole('link').getByText('Succeeded', { exact: true }),
	).toHaveCount(2)
	await page.getByRole('tab', { name: 'Open Merge Requests' }).click()
	await expect(page).toHaveURL(base + '?tab=open-merge-requests')
})

test('a pushed commit links to its publish stages, artifacts and downloadable manifest', async ({
	page,
	baseURL,
	login,
	seedE2eUser,
}) => {
	test.setTimeout(process.env.CI ? 170_000 : 120_000)
	const owner = await seedE2eUser()
	await login({ ...owner, mode: 'login' })
	const repo = 'release-digest'
	const origin = baseURL!
	await createPreviewPackage({
		origin,
		email: owner.email,
		password: owner.password,
		kodyId: repo,
		headAhead: true,
	})
	const session = await openRehearsalSession(origin, owner, {
		orgSlug: owner.username,
	})
	const token = await mintCliToken(
		session,
		{ api: origin },
		'E2E publish',
		{ idle_ttl_seconds: 120, max_lifetime_seconds: 300 },
		['package:read', 'package:write', 'package:publish'],
	).finally(() => session.close())
	const response = await fetch(origin + '/v1/packages/external-push', {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			authorization: 'Bearer ' + token,
		},
		body: JSON.stringify({
			name: '@' + owner.username + '/' + repo,
			context: 'cloud',
		}),
	})
	expect(response.ok).toBe(true)
	const body = readRecord(await response.json(), 'publish')
	const id = readStringAt(body.data ?? body, ['workflow_id'], 'publish')
	await page.goto('/@' + owner.username + '/-/repositories/builds/' + id)
	await waitForClientHydration(page)
	const report = page.getByRole('article')
	await expect(report.getByText('Succeeded', { exact: true })).toBeVisible({
		timeout: 60_000,
	})
	const timeline = report.getByRole('navigation', { name: 'Pipeline stages' })
	for (const stage of [
		'Resolve commit',
		'Clone',
		'Publish',
		'Build artifacts',
		'Verify commit',
	]) {
		await expect(
			timeline.getByRole('link', { name: new RegExp('^' + stage + ',') }),
		).toBeVisible()
	}
	await expect(report.getByRole('log')).toContainText('artifact targets ready.')
	const commit = (await report
		.locator('a[href*="/tree/"]')
		.first()
		.getAttribute('href'))!
		.split('/')
		.at(-1)
	await report.getByText('Artifacts', { exact: true }).click()
	const manifest = report.getByRole('button', { name: 'Download manifest' })
	await expect(manifest).toBeVisible()
	await expect(
		report.getByRole('button', { name: /Copy SHA-256 for/ }).first(),
	).toBeVisible()
	const [download] = await Promise.all([
		page.waitForEvent('download'),
		manifest.click(),
	])
	const bytes = await download.createReadStream()
	const parts: Array<Buffer> = []
	for await (const chunk of bytes) parts.push(chunk)
	const contents = JSON.parse(Buffer.concat(parts).toString('utf8'))
	expect(contents).toMatchObject({ commit, repo, workflowId: id })
	expect(contents.artifacts[0]).toMatchObject({
		entryPoint: expect.any(String),
		bundleSha256: expect.any(String),
	})
	expect(contents.artifacts[0]).not.toHaveProperty('kvKey')
	const artifact = report.locator('a[href*="/tree/"]').last()
	const source = await artifact.getAttribute('href')
	expect(source).toContain('/tree/' + commit + '/')
	await page.goto(source + '#L1')
	await waitForClientHydration(page)
	await expect(page.locator('[data-source-line="1"]')).toBeInViewport()
})

test('a failed commit links a compiler diagnostic to the matching source line', async ({
	page,
	baseURL,
	login,
	seedE2eUser,
}) => {
	test.setTimeout(process.env.CI ? 170_000 : 120_000)
	const owner = await seedE2eUser()
	await login({ ...owner, mode: 'login' })
	const repo = 'checkout'
	await using connection = await connectAppMcpClient(baseURL!, owner)
	const response = await connection.client.callTool({
		name: 'execute',
		arguments: {
			code: "import { kody } from 'kody:runtime'\nexport default (input) => kody.packageGetGitRemote({ name: input.repo, scope: 'write', create:true })",
			params: { repo },
		},
	})
	expect(response.isError).not.toBe(true)
	const { result: remote } = response.structuredContent as {
		result: {
			remote: string
			git_extra_header: string
			git_author: { name: string; email: string }
		}
	}
	expect(new URL(remote.remote).origin).toBe(new URL(baseURL!).origin)
	const dir = await mkdtemp(join(tmpdir(), 'kody-build-diagnostic-'))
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
			expect(result.status, 'git ' + args[0]).toBe(0)
		}
		git('init')
		git('fetch', remote.remote, 'HEAD')
		git('switch', '-c', 'fixture', 'FETCH_HEAD')
		await writeFile(
			join(dir, 'tsconfig.json'),
			'{"compilerOptions":{"strict":true}}',
		)
		await writeFile(
			join(dir, 'src/index.ts'),
			'// checkout\n'.repeat(97) + 'export const total: string = 42\n',
		)
		git('add', 'tsconfig.json', 'src/index.ts')
		git(
			'-c',
			'user.name=' + remote.git_author.name,
			'-c',
			'user.email=' + remote.git_author.email,
			'commit',
			'-m',
			'Change checkout total',
		)
		git('push', remote.remote, 'HEAD^:refs/heads/feature/checkout')
		const base = '/@' + owner.username + '/-/repositories/builds'
		const project = '/@' + owner.username + '/' + repo
		await page.goto(project)
		await waitForClientHydration(page)
		await page
			.getByRole('navigation', { name: 'Repository', exact: true })
			.getByRole('link', { name: 'Builds' })
			.click()
		await expect(page).toHaveURL(base + '?repo=' + repo)
		await expect(
			page.getByRole('link', { name: repo, exact: true }),
		).toHaveAttribute('href', project)
		await page.getByRole('button', { name: 'Run checks' }).click()
		const dialog = page.getByRole('dialog')
		await dialog.getByRole('button', { name: 'Choose a branch or tag' }).click()
		const chooseBranch = async () => {
			await dialog
				.getByRole('combobox', { name: 'Branch or tag' })
				.fill('checkout')
			await page.getByRole('option', { name: /feature\/checkout/ }).click()
		}
		const run = dialog.getByRole('button', { name: 'Run checks' })
		await expect(run).toBeDisabled()
		await chooseBranch()
		// Push while the picker is open. The selected commit cannot silently change.
		git('push', remote.remote, 'HEAD:refs/heads/feature/checkout')
		await run.click()
		await expect(dialog.getByText(/branch or tag changed/i)).toBeVisible()
		await expect(run).toBeDisabled()
		await chooseBranch()
		await run.click()
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
	const report = page.getByRole('article')
	await expect(report.getByText('Failed', { exact: true })).toBeVisible({
		timeout: 50_000,
	})
	await expect(
		report.getByText('Typecheck failed', { exact: true }),
	).toBeVisible()
	await expect(
		report.getByText('feature/checkout', { exact: true }),
	).toBeVisible()
	const file = report.getByRole('link', { name: 'src/index.ts:98' })
	const commit = await report
		.locator('a[href*="/tree/"]')
		.first()
		.getAttribute('href')
	await expect(file).toHaveAttribute('href', commit + '/src/index.ts#L98')
	await file.click()
	const selected = page.locator('[data-source-line="98"]')
	await expect(selected).toBeInViewport({ timeout: 15000 })
	await expect(selected).toContainText('total: string = 42')
	await page.reload()
	await waitForClientHydration(page)
	await expect(selected).toBeInViewport()
	await page.getByRole('button', { name: 'Preview options' }).click()
	await expect(
		page.getByRole('menuitemcheckbox', { name: 'Wrap lines' }),
	).toBeVisible()
})

test('a local build appears in open history and follows executor output across a pause and a retry', async ({
	page,
	baseURL,
	login,
	seedE2eUser,
}) => {
	test.setTimeout(process.env.CI ? 150_000 : 100_000)
	const owner = await seedE2eUser()
	await login({ ...owner, mode: 'login' })
	const repo = 'local-release'
	const origin = baseURL!
	await createPreviewPackage({
		origin,
		email: owner.email,
		password: owner.password,
		kodyId: repo,
		headAhead: false,
	})
	const session = await openRehearsalSession(origin, owner, {
		orgSlug: owner.username,
	})
	const token = await mintCliToken(
		session,
		{ api: origin },
		'E2E build output',
		{ idle_ttl_seconds: 120, max_lifetime_seconds: 300 },
		['package:read', 'package:write', 'package:publish'],
	).finally(() => session.close())
	const history = '/@' + owner.username + '/-/repositories/builds'
	await page.goto(history)
	await waitForClientHydration(page)
	await expect(page.getByText('No builds yet.')).toBeVisible()
	const created = await fetch(origin + '/v1/packages/publish-builds', {
		method: 'POST',
		headers: {
			authorization: 'Bearer ' + token,
			'content-type': 'application/json',
		},
		body: JSON.stringify({
			name: '@' + owner.username + '/' + repo,
			origin: 'cli',
		}),
	})
	expect(created.ok).toBe(true)
	const response = readRecord(await created.json(), 'build ticket')
	const build = response.data ?? response
	const id = readStringAt(build, ['build_id'], 'build ticket')
	const ticket = readStringAt(build, ['upload_ticket'], 'build ticket')
	async function append(
		offset: number,
		lines: Array<string>,
		details: {
			failed?: true
			upload?: { done: number; total: number; unit?: 'asset' }
		} = {},
	) {
		const sent = await fetch(origin + '/v1/publish-builds/' + id + '/log', {
			method: 'POST',
			headers: {
				authorization: 'Bearer ' + ticket,
				'content-type': 'application/json',
			},
			body: JSON.stringify({ offset, lines, ...details }),
		})
		expect(sent.ok).toBe(true)
	}
	await page
		.locator('a[href$="/' + id + '"]')
		.last()
		.click()
	await waitForClientHydration(page)
	const report = page.getByRole('article')
	const log = report.getByRole('log')
	await report.getByRole('button', { name: 'Executor', exact: true }).click()
	await expect(log).toContainText('Waiting for executor output.')
	await expect(page).toHaveURL(/executor=1/)
	// Both tabs have the same cursor. The second subscription must not
	// queue behind the first until its 20-second renewal.
	const phone = await page.context().newPage()
	try {
		await phone.setViewportSize({ width: 390, height: 844 })
		await phone.goto(page.url())
		await waitForClientHydration(phone)
		const second = phone.getByRole('log')
		await expect(second).toContainText('Waiting for executor output.')
		for (let start = 0; start < 160; start += 32) {
			await append(
				start,
				Array.from(
					{ length: 32 },
					(_, i) => 'Compiling module ' + (start + i + 1),
				),
			)
		}
		await Promise.all(
			[log, second].map((pane) =>
				expect(pane).toContainText('Compiling module 160', { timeout: 8_000 }),
			),
		)
	} finally {
		await phone.close()
	}
	await report.getByRole('button', { name: 'Pause scrolling' }).click()
	const batch = ['Linking modules', '[warn] Unused entry']
	await page.context().setOffline(true)
	try {
		await expect(
			report.getByText('Offline. Live updates will resume when you reconnect.'),
		).toBeVisible()
		await append(160, batch)
		await append(160, batch)
		await expect(report.getByText('Follow log (2 new)')).not.toBeVisible()
	} finally {
		await page.context().setOffline(false)
	}
	await expect(
		report.getByRole('button', { name: 'Follow log (2 new)' }),
	).toBeVisible()
	await report.getByRole('button', { name: 'Follow log (2 new)' }).click()
	await expect(log).toContainText('Unused entry')
	await append(162, ['Uploaded 1 of 2 assets.'], {
		upload: { unit: 'asset', done: 1, total: 2 },
	})
	await expect(
		report.getByRole('progressbar', { name: 'Upload assets' }),
	).toHaveAttribute('value', '1')
	await expect(log).toContainText('Uploaded 1 of 2 assets.')
	await append(163, ['Uploaded 2 of 2 assets.'], {
		upload: { unit: 'asset', done: 2, total: 2 },
	})
	await append(164, ['Uploading 5 chunks.'], { upload: { done: 0, total: 5 } })
	await expect(
		report.getByRole('progressbar', { name: 'Upload', exact: true }),
	).toHaveAttribute('max', '5')
	await append(165, ['[error] src/index.ts:1:1 Failed to link checkout.ts'])
	await expect(
		report.getByRole('link', { name: 'View error in log' }),
	).toHaveAttribute('href', /line=167/)
	await expect(
		report.getByRole('link', { name: 'src/index.ts:1' }),
	).toHaveAttribute('href', /\/src\/index\.ts#L1$/)
	await expect(report.getByRole('heading', { name: 'Live log' })).toBeVisible()
	await append(166, [], { failed: true })
	await expect(report.getByRole('heading', { name: 'Build log' })).toBeVisible()
	await report.getByRole('button', { name: 'Issues', exact: true }).click()
	await expect(log).not.toContainText('Compiling module')
	await expect(log.getByText('Unused entry', { exact: false })).toHaveCount(1)
	await expect(log).toContainText('Failed to link checkout.ts')
})
