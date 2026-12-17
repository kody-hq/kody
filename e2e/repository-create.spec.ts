import { createPreviewPackage } from '../tools/control-kody/package-create.ts'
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
		`git clone ${new URL(page.url()).origin}/@${owner.username}/${repoName}.git`,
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
	expect(copiedPrompt).toContain(`login --org ${owner.username}`)
	expect(copiedPrompt).toContain(`?org=${owner.username}`)

	await page.getByRole('button', { name: 'Create another' }).click()
	await name.fill(repoName)
	await form.getByRole('button', { name: 'Create repository' }).click()
	await expect(page.getByTestId('repository-name-error')).toContainText(
		'already exists',
	)
})
