import { randomUUID } from 'node:crypto'
import { requestLabel } from '../../tools/app-perf/run.ts'
import { expect, test, waitForClientHydration } from '../playwright-utils.ts'

test('Community requests fork workspaces when the picker opens', async ({
	page,
	login,
}) => {
	const id = randomUUID().slice(0, 8)
	await login({
		email: `community-fork-${id}@example.com`,
		username: `community-fork-${id}`,
		password: 'community-fork-e2e-password',
	})
	const isWorkspaceRead = (url: string) =>
		requestLabel(new URL(url)).includes('loadCommunityInstallOrgs')
	const workspaceReads: Array<string> = []
	page.on('request', (request) => {
		if (isWorkspaceRead(request.url())) workspaceReads.push(request.method())
	})

	await page.goto('/community')
	await waitForClientHydration(page)
	const opener = page.getByRole('button', { name: 'Choose fork workspace' })
	await expect(opener).toBeVisible()
	expect(workspaceReads).toEqual([])
	const loaded = page.waitForResponse((response) =>
		isWorkspaceRead(response.url()),
	)
	await opener.click()
	expect((await loaded).ok()).toBe(true)
	await expect(
		page.getByText('No other fork workspaces available.'),
	).toBeVisible()
	expect(workspaceReads).toEqual(['GET'])
})

test('a link from another account keeps its workspace until the viewer chooses a replacement', async ({
	page,
	login,
}) => {
	const id = randomUUID().slice(0, 8)
	const username = `community-fork-${id}`
	await login({
		email: `${username}@example.com`,
		username,
		password: 'community-fork-e2e-password',
	})
	const requested = `other-${id}`
	await page.goto(`/community?org=${requested}`)
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Choose fork workspace' }).click()
	const picker = page.getByTestId('community-install-org')
	await expect(picker).toHaveValue(requested)
	await expect(picker.locator('option:checked')).toHaveJSProperty(
		'disabled',
		true,
	)
	await expect(page.locator('input[name="org"]')).toHaveValue(requested)
	await picker.selectOption(username)
	await expect(page).toHaveURL(/\/community$/)
})
