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
