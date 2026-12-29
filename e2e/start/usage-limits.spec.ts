import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { requestLabel } from '../../tools/app-perf/run.ts'
import { seedStableUserIdFromEmail } from '../../tools/seed-sql.ts'
import { executeE2eD1Command } from '../d1-utils.ts'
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
	await expect(page.getByRole('heading', { name: /^\w+ plan$/ })).toBeVisible()
	const limits = page.locator('[data-page-section="Plan limits"]')
	await expect(limits).not.toBeInViewport()
	expect(reads).toEqual([])

	const loaded = page.waitForResponse((response) =>
		isLimitsRead(response.url()),
	)
	await limits.scrollIntoViewIfNeeded()
	expect((await loaded).ok()).toBe(true)
	await expect(
		limits.getByRole('rowheader', { name: 'Daily rates' }),
	).toBeVisible()
	expect(reads).toEqual(['GET'])

	// A group header labels only its own rows, and its name is searchable.
	const table = limits.getByRole('table', { name: 'Plan limits' })
	await expect(
		table
			.getByRole('rowgroup')
			.filter({ has: page.getByRole('rowheader', { name: 'Daily rates' }) })
			.getByRole('rowheader'),
	).toHaveCount(1)
	// No resource in this group is called "Resource counts".
	await limits
		.getByLabel('Search limits', { exact: true })
		.fill('Resource counts')
	await expect(
		table.getByRole('rowheader', { name: 'Daily rates' }),
	).toHaveCount(0)
	await expect(table.getByText('saved packages')).toBeVisible()
	const download = page.waitForEvent('download')
	await limits.getByRole('button', { name: 'Export CSV' }).click()
	const csv = await readFile(await (await download).path(), 'utf8')
	expect(csv.split('\n')[0]).toContain('Category')
	expect(csv.split('\n')[0]).not.toContain('Progress')
	expect(csv).toContain('saved packages')
	expect(csv).not.toContain('Daily rates')
})

test('Where it went shows included meter units without overflowing the usage page', async ({
	page,
	seedE2eUser,
	login,
}, testInfo) => {
	const id = randomUUID().slice(0, 8)
	const user = await seedE2eUser({
		email: `usage-attribution-${id}@example.com`,
		username: `usage-attribution-${id}`,
	})
	const ownerId = seedStableUserIdFromEmail(user.email)
	const day = new Date().toISOString().slice(0, 10)
	executeE2eD1Command(`
INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
VALUES ('pkg-${id}', '${ownerId}', 'Sample package', 'sample-package', '', 'src-${id}');
INSERT INTO usage_attribution_daily (user_id, day, package_id, meter, units)
VALUES
	('${ownerId}', '${day}', 'pkg-${id}', 'unique_worker_days', 20),
	('${ownerId}', '${day}', 'pkg-${id}', 'durable_object_rows_read', 15000),
	('${ownerId}', '${day}', 'pkg-${id}', 'customer_code_cpu_ms', 1500);
`)
	await login({ ...user, mode: 'login' })
	for (const width of [1280, 390]) {
		await page.setViewportSize({ width, height: 800 })
		if (width === 1280) {
			await page.goto(`/@${user.username}/-/usage#where-it-went`)
		} else {
			await page.reload()
		}
		await waitForClientHydration(page)
		const row = page.locator(`[data-where-it-went-row="pkg-${id}"]`)
		const summary = row.getByRole('link')
		await expect(summary).toContainText('Sample package')
		const section = page.locator('#where-it-went')
		const pageWidths = () =>
			page.evaluate(() => {
				const { scrollWidth, clientWidth } = document.documentElement
				return { scrollWidth, clientWidth }
			})
		const collapsedWidths = await pageWidths()
		expect(collapsedWidths.scrollWidth).toBeLessThanOrEqual(
			collapsedWidths.clientWidth,
		)
		await summary.scrollIntoViewIfNeeded()
		const before = await page.evaluate(() => scrollY)
		await summary.click()
		await expect(section).toHaveCount(0)
		const split = page.locator('[data-where-it-went-split]')
		await expect(split).toBeVisible()
		await expect(split).toContainText('Unique worker-days: 20')
		await expect(split).toContainText('Rows read: 15,000')
		await expect(split).toContainText('CPU time (ms): 1,500')
		const detailWidths = await pageWidths()
		expect(detailWidths.scrollWidth).toBeLessThanOrEqual(
			detailWidths.clientWidth,
		)
		await page.getByRole('link', { name: 'Back to usage', exact: true }).click()
		await expect(summary).toBeFocused()
		await expect(summary).toBeInViewport()
		await expect.poll(() => page.evaluate(() => scrollY)).toBeCloseTo(before, 0)
		expect(
			await section.evaluate(
				(element) => element.scrollWidth - element.clientWidth,
			),
		).toBe(0)
		await section.screenshot({
			path: testInfo.outputPath(`where-it-went-${width}.png`),
		})
	}
})
