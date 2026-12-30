import { test, expect, type Page } from '@playwright/test'
import {
	renderPacedDrillStatusPage,
	renderRestoreStatusPage,
	renderSealStatusPage,
} from '../packages/backup-control-plane/control-plane-ui.ts'
import {
	renderStatusPage,
	renderStatusUnavailablePage,
} from '../packages/status/status-page.ts'

function publicStatus(recovered: boolean) {
	const incident = {
		id: 12,
		component: 'jobs' as const,
		componentName: 'Jobs',
		startedAt: '2026-09-22T12:00:00.000Z',
		resolvedAt: recovered ? '2026-09-22T12:15:00.000Z' : null,
		detail: 'Progress details',
		retrospective: null,
	}
	return renderStatusPage({
		generatedAt: '2026-09-22T12:20:00.000Z',
		overallStatus: recovered ? 'operational' : 'down',
		components: [
			{
				id: 'jobs',
				name: 'Jobs',
				status: recovered ? 'operational' : 'down',
				latencyMs: recovered ? 123 : null,
				uptimePct: 99.98,
				days: [],
			},
		],
		openIncidents: recovered ? [] : [incident],
		recentIncidents: recovered ? [incident] : [],
		providerIncidents: null,
		productionCommit: null,
		runtimeCommit: null,
		jobsCommit: null,
		executeHealth: {
			status: 'recent',
			source: 'organic',
			lastVerifiedAt: '2026-09-22T12:19:00.000Z',
			freshnessMs: 60_000,
			detail: 'Verified',
		},
	})
}

async function serve(page: Page, initial: string, next: string, status = 200) {
	const requests: Array<string> = []
	await page.route('**/*', async (route) => {
		const request = route.request()
		if (request.resourceType() === 'document')
			return route.fulfill({ contentType: 'text/html', body: initial })
		if (request.resourceType() === 'fetch') {
			requests.push(
				request.method() +
					' ' +
					new URL(request.url()).pathname +
					new URL(request.url()).search,
			)
			return route.fulfill({ status, contentType: 'text/html', body: next })
		}
		return route.abort()
	})
	await page.clock.install()
	await page.goto('https://status.test/')
	return requests
}

test('restore progress refreshes by GET without closing details, stealing focus or scheduling after completion', async ({
	page,
}) => {
	const render = (status: string) =>
		renderRestoreStatusPage({ instanceId: 'test', status })
	const requests = await serve(page, render('queued'), render('complete'))
	await page.getByRole('button', { name: 'Pause updates' }).click()
	await page.clock.fastForward(12_000)
	expect(requests).toEqual([])
	const details = page.locator('details')
	await details.locator('summary').click()
	await page.getByRole('button', { name: 'Resume updates' }).click()
	await expect(page.locator('[data-refresh-summary]')).toHaveText('complete')
	await expect(page.getByRole('status')).toHaveText('complete')
	await expect(details).toHaveAttribute('open', '')
	await expect(page.getByRole('link', { name: 'Refresh' })).toBeFocused()
	await page.clock.fastForward(20_000)
	expect(requests).toEqual(['GET /restore-status?id=test'])
})

test('a terminal seal response can use an error status and keeps the open workflow id and focus', async ({
	page,
}) => {
	const base = { instanceId: 'test', day: '2026-09-22' }
	const requests = await serve(
		page,
		renderSealStatusPage({
			...base,
			view: { kind: 'pending', status: 'queued' },
		}),
		renderSealStatusPage({
			...base,
			view: { kind: 'failed', message: 'Workflow stopped' },
		}),
		500,
	)
	const summary = page.locator('summary')
	await summary.click()
	await page.clock.fastForward(5_100)
	await expect(page.locator('[data-refresh-summary]')).toHaveText(
		'Workflow stopped',
	)
	await expect(page.getByRole('status')).toHaveText('Workflow stopped')
	await expect(summary).toBeFocused()
	await expect(page.locator('details')).toHaveAttribute('open', '')
	await page.clock.fastForward(20_000)
	expect(requests).toEqual(['GET /seal-status?id=test'])
})

test('the paced drill stops refreshing after the verdict', async ({ page }) => {
	const render = (status: 'running' | 'passed') =>
		renderPacedDrillStatusPage({
			runId: 'test',
			day: '2026-09-22',
			status,
			updatedAt: 'now',
			sources: [],
		})
	const requests = await serve(page, render('running'), render('passed'))
	await page.clock.fastForward(5_100)
	await expect(page.getByRole('heading', { name: /PASS/ })).toBeVisible()
	await page.clock.fastForward(15_000)
	expect(requests).toEqual(['GET /paced-drill-status?id=test'])
})

test('a public refresh preserves disclosure state and does not replace an active field', async ({
	page,
}) => {
	const requests = await serve(page, publicStatus(false), publicStatus(true))
	const details = page.locator('#probe-incident-12')
	await details.locator('summary').click()
	await page
		.locator('[data-ops-notifications]')
		.evaluate((element) => element.removeAttribute('hidden'))
	await page.locator('form summary').click()
	const input = page.locator('[data-ops-proof]')
	await input.fill('unsubmitted draft')
	await page.clock.fastForward(60_100)
	await expect(page.locator('body')).toHaveAttribute(
		'data-overall-status',
		'operational',
	)
	await expect(page.locator('link[rel="icon"]')).toHaveAttribute(
		'href',
		/operational/,
	)
	await expect(input).toBeFocused()
	await expect(input).toHaveValue('unsubmitted draft')
	await expect(details).toHaveAttribute('open', '')
	await expect(details).toContainText('resolved')
	expect(requests).toEqual(['GET /'])
})

test('the unavailable view recovers in place and keeps focus on its refresh link', async ({
	page,
}) => {
	const requests = await serve(
		page,
		renderStatusUnavailablePage('No current snapshot'),
		publicStatus(false),
	)
	const link = page.getByRole('link', { name: 'Refresh' })
	await link.focus()
	await page.clock.fastForward(30_100)
	await expect(page.locator('body')).toHaveAttribute(
		'data-overall-status',
		'down',
	)
	await expect(link).toBeFocused()
	await expect(page.locator('#probe-incident-12')).toBeVisible()
	await page.clock.fastForward(31_000)
	expect(requests).toEqual(['GET /'])
})

test('resuming immediately replaces an aborted update without losing the next refresh', async ({
	page,
}) => {
	const failures: Array<string> = []
	page.on('console', (message) => {
		if (message.text().startsWith('status_refresh_failed'))
			failures.push(message.text())
	})
	await serve(page, publicStatus(false), publicStatus(true))
	const link = page.getByRole('link', { name: 'Refresh' })
	await link.focus()
	await link.evaluate((refresh) => {
		if (!(refresh instanceof HTMLAnchorElement))
			throw new Error('Missing refresh link')
		const toggle = refresh.nextElementSibling
		if (!(toggle instanceof HTMLButtonElement))
			throw new Error('Missing pause button')
		refresh.click()
		toggle.click()
		toggle.click()
	})
	await expect(page.locator('body')).toHaveAttribute(
		'data-overall-status',
		'operational',
	)
	await expect(link).toBeFocused()
	await expect(
		page.getByRole('button', { name: 'Pause updates' }),
	).toBeVisible()
	expect(failures).toEqual([])
})

test('a failed manual refresh announces the error and keeps the last readable incident', async ({
	page,
}) => {
	const warning = page.waitForEvent('console', {
		predicate: (message) =>
			message.type() === 'warning' &&
			message.text().startsWith('status_refresh_failed'),
	})
	const requests = await serve(
		page,
		publicStatus(false),
		'<p>Unavailable</p>',
		503,
	)
	const link = page.getByRole('link', { name: 'Refresh' })
	await link.focus()
	await page.keyboard.press('Enter')
	await expect(
		page
			.locator('[aria-live="polite"]')
			.filter({ hasText: 'Could not refresh.' }),
	).toBeVisible()
	await expect(link).toBeFocused()
	await expect(page.locator('#probe-incident-12')).toBeVisible()
	expect((await warning).text()).toBe(
		'status_refresh_failed update Could not refresh. Showing the last available status.',
	)
	expect(requests).toEqual(['GET /'])
})

for (const width of [320, 390, 768, 1280]) {
	test(`public status controls and service list stay put at ${width}px`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 800 })
		await serve(page, publicStatus(false), publicStatus(true))
		const geometry = () =>
			page.evaluate(() => {
				return [
					'[data-refresh-seconds]',
					'.status-controls button',
					'.section-title',
					'.bars',
				].map((selector) => {
					const { x, y, width, height } = document
						.querySelector(selector)!
						.getBoundingClientRect()
					return { x, y, width, height }
				})
			})
		const before = await geometry()
		const refresh = page.getByRole('link', { name: 'Refresh' })
		await page.getByRole('button', { name: 'Pause updates' }).click()
		expect(await geometry()).toEqual(before)
		await refresh.click()
		const notice = page.locator('[data-refresh-notice]')
		await expect(notice).toHaveText('Refreshed. Updates paused.')
		expect(await geometry()).toEqual(before)
		await page.getByRole('button', { name: 'Resume updates' }).click()
		await expect(notice).toHaveText('Refreshed.')
		expect(await geometry()).toEqual(before)
		await page.route('**/', (route) => route.abort())
		await page.clock.fastForward(60_100)
		await expect(notice).toContainText('Could not refresh.')
		expect(await geometry()).toEqual(before)
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBeLessThanOrEqual(width)
	})
}
