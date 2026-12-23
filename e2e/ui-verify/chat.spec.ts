import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { waitForAnimationsToSettle } from '../page-settle.ts'
import { expect, test, waitForClientHydration } from '../playwright-utils.ts'
import {
	findAxeViolations,
	sweepFocus,
	describeFocusProblems,
} from './checks.ts'
import { uiVerifyPaths, uiVerifyUpdateCommand } from './paths.ts'
import { pinnedBrowserEndpoint } from './pinned-browser.ts'
import { themes, viewports } from './targets.ts'

// Use a separate account per case. Turning on Chat for the shared account
// would change the workspace rail in unrelated visual baselines.
for (const theme of themes) {
	for (const [viewport, size] of Object.entries(viewports)) {
		test(`Chat history (${theme}, ${viewport})`, async ({
			page,
			seedE2eUser,
			login,
		}) => {
			const username = 'chat-' + randomUUID().slice(0, 8)
			const owner = await seedE2eUser({
				username,
				email: username + '@example.com',
			})
			await login({ ...owner, mode: 'login' })
			await page.setViewportSize(size)
			await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
			await page.goto('/@' + username + '/-/chat')
			await waitForClientHydration(page)
			await page.getByRole('button', { name: 'Turn on Kody Chat' }).click()
			await page
				.getByRole('button', { name: 'Create room', exact: true })
				.click()
			const dialog = page.getByRole('dialog')
			await dialog.getByLabel('Room name').fill('Field notes')
			await dialog.getByRole('button', { name: 'Create room' }).click()
			const message = page.getByRole('textbox', {
				name: 'Message',
				exact: true,
			})
			for (const text of [
				'Can we take the ferry tomorrow?',
				'The morning crossing leaves at 9.',
			]) {
				await message.fill(text)
				await message.press('Enter')
				await expect(
					page.getByRole('log').getByText(text, { exact: true }),
				).toBeVisible()
			}
			await page.mouse.move(0, 0)
			await waitForAnimationsToSettle(page)
			await page.evaluate(() => document.fonts.ready)
			mkdirSync(uiVerifyPaths.screenshots, { recursive: true })
			await page.screenshot({
				path: path.join(
					uiVerifyPaths.screenshots,
					`chat-${theme}-${viewport}.png`,
				),
				animations: 'disabled',
				caret: 'hide',
			})
			// Only a signed-in Chat route renders this compact workspace rail.
			// Crop out the room's variable name and message timestamps.
			if (viewport === 'mobile' && pinnedBrowserEndpoint()) {
				const rail = page.locator('[data-compact-mobile-nav]')
				await expect
					.soft(
						rail,
						`visual: compact Chat navigation (${theme}). For intended changes run \`${uiVerifyUpdateCommand}\`.`,
					)
					.toHaveScreenshot(`chat-navigation-${theme}-mobile.png`)
			}
			const within = '[aria-label="Kody Chat"]'
			expect
				.soft(
					await findAxeViolations(page, { include: within }),
					'axe: Chat history',
				)
				.toEqual([])
			expect
				.soft(
					describeFocusProblems(await sweepFocus(page, { within })),
					'keyboard: Chat history',
				)
				.toEqual([])
			const options = page.getByRole('button', {
				name: /Conversation options for/,
			})
			await options.press('Enter')
			await page.getByRole('menuitem', { name: 'Find messages' }).press('Enter')
			await expect(dialog.getByRole('searchbox')).toBeFocused()
			expect
				.soft(
					await findAxeViolations(page, { include: '[role="dialog"]' }),
					'axe: Find messages',
				)
				.toEqual([])
			await page.keyboard.press('Escape')
			await expect(options).toBeFocused()
			const tools = page.getByRole('button', { name: 'Message tools' })
			await tools.press('Enter')
			await page
				.getByRole('menuitem', { name: 'Ask a question' })
				.press('Enter')
			await expect(dialog).toBeVisible()
			await page.keyboard.press('Escape')
			await expect(tools).toBeFocused()
		})
	}
}
