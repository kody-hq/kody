import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test.use({ viewport: { width: 375, height: 812 } })

for (const dismissed of [false, true]) {
	const label = dismissed ? 'Connect your agent' : 'Continue onboarding'
	test(`account onboarding callout fits a phone with “${label}”`, async ({
		page,
		seedE2eUser,
		login,
	}) => {
		const user = await seedE2eUser()
		if (dismissed) {
			const userId = seedStableUserIdFromEmail(user.email)
			executeE2eD1Command(
				`UPDATE users SET onboarding_checklist_dismissed_at = CURRENT_TIMESTAMP WHERE stable_user_id = '${userId}'`,
			)
		}
		await login({ ...user, mode: 'login' })
		await page.goto('/account')
		await waitForClientHydration(page)
		await page
			.locator('[data-page-section="Get started with Kody"]')
			.scrollIntoViewIfNeeded()
		const banner = page.getByRole('region', { name: 'Get started with Kody' })
		const heading = banner.getByRole('heading', {
			name: 'Connect your AI agent',
		})
		const detail = banner.getByRole('paragraph')
		const cta = banner.getByRole('link', { name: label })
		const mascot = banner.locator('img')
		await expect(heading).toBeVisible()
		await expect(detail).toHaveText(
			dismissed ? /^Kody works through MCP\./ : /^Next up: /,
		)
		await expect(cta).toHaveAttribute('href', '/onboarding')
		await expect(mascot).toBeVisible()
		const [bannerBox, headingBox, detailBox, ctaBox, mascotBox] =
			await Promise.all(
				[banner, heading, detail, cta, mascot].map((item) =>
					item.boundingBox(),
				),
			)
		expect(headingBox!.width).toBeGreaterThan(bannerBox!.width * 0.8)
		expect(detailBox!.y + detailBox!.height).toBeLessThanOrEqual(ctaBox!.y)
		expect(ctaBox!.x + ctaBox!.width).toBeLessThanOrEqual(mascotBox!.x)
		expect(mascotBox!.x + mascotBox!.width).toBeLessThan(
			bannerBox!.x + bannerBox!.width,
		)
	})
}
