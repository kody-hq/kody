import { randomUUID } from 'node:crypto'
import { executeE2eD1Command } from './d1-utils.ts'
import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import {
	createRequestGate,
	expect,
	test,
	waitForClientHydration,
} from './playwright-utils.ts'

for (const { event, width } of [
	{ event: 'focus', width: 1120 },
	{ event: 'visibilitychange', width: 1120 },
	{ event: 'focus', width: 800 },
]) {
	test(
		'idle sidebar holds its layout on ' + event + ' at width ' + width,
		async ({ page, login, seedE2eUser }, testInfo) => {
			const user = await seedE2eUser({
				username: 'pins-' + randomUUID().slice(0, 5),
			})
			const owner = seedStableUserIdFromEmail(user.email)
			const names = ['calendar', 'tasks', 'notes']
			executeE2eD1Command(
				names
					.map((kodyId) => {
						const id = randomUUID()
						return `INSERT INTO saved_packages
		(id, user_id, name, kody_id, description, source_id, has_app, is_private)
		VALUES ('${id}', '${owner}', '@${user.username}/${kodyId}',
			'${kodyId}', '', 'source-${id}', 1, 1);`
					})
					.join('\n'),
			)
			await login({ ...user, mode: 'login' })
			await page.setViewportSize({ width, height: 780 })
			const base = '/@' + user.username + '/-/'
			await page.goto(base + 'jobs')
			await page.evaluate(
				({ key, slug, names }) =>
					localStorage.setItem(
						key,
						JSON.stringify(
							Object.fromEntries(
								names.map((kodyId, index) => [
									`repository:${slug}:${kodyId}`,
									{
										count: 1,
										lastUsed: 1,
										pinned: index === 0,
										pinOrder: index,
									},
								]),
							),
						),
					),
				{
					key: 'kody:commands:v2:' + user.username,
					slug: user.username,
					names,
				},
			)
			const now = Date.now()
			await page.clock.setFixedTime(now)
			await page.reload()
			await waitForClientHydration(page)
			const rail = page.getByRole('navigation', { name: 'Workspace sections' })
			const recent = rail.getByRole('group', { name: 'Recent' })
			await expect(recent.getByRole('link')).toHaveCount(2)
			await expect(rail.getByRole('group', { name: 'Pinned' })).toBeVisible()
			await page.evaluate(() => document.fonts.ready.then(() => {}))
			const boxes = () =>
				rail.evaluate(async (nav) => {
					await new Promise((resolve) =>
						requestAnimationFrame(() => requestAnimationFrame(resolve)),
					)
					return Array.from(
						nav.querySelectorAll('a, summary, [data-rail-placeholder]'),
						(element) => {
							const { x, y, width, height } = element.getBoundingClientRect()
							return [x, y, width, height]
						},
					)
				})
			// The responsive rail can still be transitioning after hydration.
			await page.evaluate(async () => {
				await Promise.allSettled(
					document
						.getAnimations()
						.filter((animation) => animation instanceof CSSTransition)
						.map((animation) => animation.finished),
				)
			})
			const initial = await boxes()
			const capture = async (name: string) => {
				await testInfo.attach(name, {
					body: await rail.screenshot(),
					contentType: 'image/png',
				})
			}
			await capture('initial')
			const measure = await rail.evaluateHandle((nav) => {
				let shift = 0
				const observer = new PerformanceObserver((list) => {
					for (const entry of list.getEntries()) {
						const { value, sources } = entry as PerformanceEntry & {
							value: number
							sources: Array<{ node: Node | null }>
						}
						if (sources.some((source) => nav.contains(source.node)))
							shift += value
					}
				})
				observer.observe({ type: 'layout-shift' })
				return () => shift
			})
			for (const deleted of [false, true]) {
				if (deleted)
					executeE2eD1Command(
						`UPDATE saved_packages SET deleted_at = '${new Date().toISOString()}' WHERE user_id = '${owner}' AND kody_id = 'notes'`,
					)
				const gate = createRequestGate()
				const pending = createRequestGate()
				await page.route(
					(url) => decodeURIComponent(url.href).includes('packageSlugs'),
					async (route) => {
						pending.resolve()
						await gate.promise
						await route.continue()
					},
					{ times: 1 },
				)
				// Advance wall time without firing the throttled renewal interval.
				if (event === 'visibilitychange')
					await page.evaluate(() => {
						Object.defineProperty(document, 'visibilityState', {
							configurable: true,
							value: 'hidden',
						})
						document.dispatchEvent(new Event('visibilitychange'))
					})
				await page.clock.setFixedTime(now + (deleted ? 240_000 : 120_000))
				await page.evaluate((type) => {
					if (type === 'visibilitychange')
						Reflect.deleteProperty(document, 'visibilityState')
					const target = type === 'focus' ? window : document
					target.dispatchEvent(new Event(type))
				}, event)
				await pending.promise
				try {
					await expect(recent.getByRole('link')).toHaveCount(0)
					await expect(rail.getByText(/^(Calendar|Tasks|Notes)$/)).toHaveCount(
						0,
					)
					const held = await boxes()
					await capture(deleted ? 'pending deletion' : 'pending')
					expect.soft(held).toEqual(initial)
					expect.soft(await measure.evaluate((read) => read())).toBe(0)
				} finally {
					gate.resolve()
				}
				await expect(recent.getByRole('link')).toHaveCount(deleted ? 1 : 2)
				await expect(recent.getByText('Tasks')).toBeVisible()
				if (deleted) {
					await expect(rail.getByText('Notes')).toHaveCount(0)
				} else {
					expect(await boxes()).toEqual(initial)
					await capture('restored')
					const shift = await measure.evaluate((read) => read())
					expect.soft(shift).toBe(0)
				}
			}
		},
	)
}
