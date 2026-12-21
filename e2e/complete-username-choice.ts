import type { Locator } from '@playwright/test'
import {
	type Page,
	expect,
	waitForClientHydration,
} from './playwright-utils.ts'

/**
 * Document layout box unaffected by CSS hover/active transforms (e.g.
 * button `:hover { transform: translateY(-1px) }`).
 */
export async function getElementLayoutBox(locator: Locator) {
	return locator.evaluate((el: HTMLElement) => {
		let top = 0
		let left = 0
		let cur: HTMLElement | null = el
		while (cur) {
			top += cur.offsetTop
			left += cur.offsetLeft
			cur = cur.offsetParent as HTMLElement | null
		}
		return {
			top,
			left,
			width: el.offsetWidth,
			height: el.offsetHeight,
		}
	})
}

/** Finish the shared OAuth/password username chooser after social parking. */
export async function completeUsernameChoice(page: Page, username?: string) {
	await expect(page).toHaveURL(/\/signup\/choose-username/)
	await waitForClientHydration(page)
	const field = page.getByRole('textbox', { name: 'Username' })
	if (username) await field.fill(username)
	const value = (username ?? (await field.inputValue())).trim().toLowerCase()
	await expect(page.locator('[data-status="available"]')).toContainText(
		`${value} is available`,
	)
	const continueButton = page.getByRole('button', {
		name: 'Continue',
		exact: true,
	})
	const buttonBoxBefore = await getElementLayoutBox(continueButton)
	await continueButton.click()
	const confirmButton = page.getByRole('button', {
		name: 'Yes, create account',
		exact: true,
	})
	await expect(confirmButton).toBeVisible()
	const buttonBoxAfter = await getElementLayoutBox(confirmButton)
	expect(buttonBoxAfter).toEqual(buttonBoxBefore)
	await confirmButton.click()
}
