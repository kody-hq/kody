import { randomUUID } from 'node:crypto'
import { requestLabel } from '../../tools/app-perf/run.ts'
import { expect, test, waitForClientHydration } from '../playwright-utils.ts'

test('Usage loads plan limits when their panel comes into view', async ({
	page,
	login,
}) => {
	const id = randomUUID().slice(0, 8)
	const user = await login({
		email: `usage-limits-${id}@example.com`,
		username: `usage-limits-${id}`,
		password: 'usage-limits-e2e-password',
	})
	const isLimitsRead = (url: string) =>
		requestLabel(new URL(url)).includes('loadUsageLimits')
	const reads: Array<string> = []
	page.on('request', (request) => {
		if (isLimitsRead(request.url())) reads.push(request.method())
	})
	await page.setViewportSize({ width: 1280, height: 420 })
	await page.goto(`/@${user.username}/-/usage`)
	await waitForClientHydration(page)
	await expect(
		page.getByRole('heading', { name: 'Plan', exact: true }),
	).toBeVisible()
	const limits = page.locator('[data-page-section="Plan limits"]')
	await expect(limits).not.toBeInViewport()
	expect(reads).toEqual([])

	const loaded = page.waitForResponse((response) =>
		isLimitsRead(response.url()),
	)
	await limits.scrollIntoViewIfNeeded()
	expect((await loaded).ok()).toBe(true)
	await expect(
		limits.getByRole('heading', { name: 'Daily rates' }),
	).toBeVisible()
	expect(reads).toEqual(['GET'])
})
