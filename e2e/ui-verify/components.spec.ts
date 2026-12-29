import path from 'node:path'
import { waitForAnimationsToSettle } from '../page-settle.ts'
import { expect, test, waitForClientHydration } from '../playwright-utils.ts'
import { findAxeViolations } from './checks.ts'
import { isolateGallerySection } from './gallery.ts'
import { uiVerifyPaths, uiVerifyUpdateCommand } from './paths.ts'
import { pinnedBrowserEndpoint } from './pinned-browser.ts'
import { themes } from './targets.ts'

test('gallery package headers launch workspace apps and keep public links direct', async ({
	page,
}) => {
	await page.goto('/dev/ui#package-app-links')
	await waitForClientHydration(page)
	const links = page
		.locator('[data-ui-gallery-section="package-app-links"]')
		.getByRole('link', { name: 'Open app' })
	await expect(links).toHaveCount(2)
	await expect(links.first()).toHaveAttribute(
		'href',
		'/@gallery-team/packages/notes/open',
	)
	await expect(links.first()).toHaveAttribute('data-app-launch')
	await expect(links.first()).toHaveAttribute('target', '_blank')
	await expect(links.last()).toHaveAttribute(
		'href',
		'/@gallery-community/packages/notes/open',
	)
	await expect(links.last()).not.toHaveAttribute('data-app-launch')
	await expect(links.last()).not.toHaveAttribute('target')
})

test('the workspace layout gives apps the full phone screen and restores navigation on return', async ({
	page,
}) => {
	await page.goto('/dev/ui#workspace-layout')
	await waitForClientHydration(page)
	const section = page.locator('[data-ui-gallery-section="workspace-layout"]')
	const rail = section.locator('aside[aria-label="Workspace navigation"]')
	const viewer = section.locator('[data-app-immersive="app"]')
	await expect(rail).toBeVisible()
	await expect(viewer).toBeVisible()
	await page.setViewportSize({ width: 390, height: 844 })
	await expect(rail).toBeHidden()
	const layout = section.locator('[data-workspace-layout]')
	await expect(viewer).toHaveCSS(
		'width',
		await layout.evaluate((node) => getComputedStyle(node).width),
	)
	await viewer.getByRole('button', { name: 'Back to Apps' }).press('Enter')
	await expect(rail).toBeVisible()
	await expect(viewer).toHaveCount(0)
	await section.getByRole('button', { name: 'Open Notes' }).press('Enter')
	await expect(viewer).toBeVisible()
	await expect(rail).toBeHidden()
})

test('phone tabs follow workspace membership and the app menu works by keyboard', async ({
	page,
}) => {
	const response = await page.goto('/dev/ui#mobile-app-tabs')
	const html = await response?.text()
	// The gallery previews the native tabs, but the server must not render
	// a selected tab that can go stale before the lazy module hydrates.
	expect(html).toContain('data-ui-gallery-section="mobile-app-tabs"')
	expect(html).not.toMatch(/<nav\b[^>]*\bdata-app-tabs\b/)
	await waitForClientHydration(page)
	const tabs = page.locator(
		'[data-ui-gallery-section="mobile-app-tabs"] [data-app-tabs]',
	)
	await expect(tabs).toHaveCount(2)
	const member = tabs.first()
	await expect(member.getByRole('link')).toHaveText([
		'Chats',
		'Waiting',
		'Apps',
		'Workspace',
		'You',
	])
	const apps = member.getByRole('link', { name: 'Apps' })
	await expect(apps).toHaveAttribute('href', '/@gallery-team/-/apps')
	await expect(apps).toHaveAttribute('aria-current', 'page')
	await expect(tabs.last().getByRole('link')).toHaveText([
		'Chats',
		'Waiting',
		'Workspace',
		'You',
	])
	const section = page.locator('[data-ui-gallery-section="workspace-apps"]')
	const options = section.getByRole('button', { name: 'Options for Notes' })
	await options.press('Enter')
	await expect(
		page.getByRole('menuitem', { name: 'Open in browser', exact: true }),
	).toBeVisible()
	await expect(
		page.getByRole('menuitemcheckbox', { name: 'Always open in browser' }),
	).not.toBeChecked()
	await page.keyboard.press('Escape')
	await expect(options).toBeFocused()
	await section.getByRole('button', { name: 'Back to Apps' }).click()
	await expect(
		section.getByRole('button', { name: 'Show unavailable app' }),
	).toBeVisible()
})

// Keyboard and ARIA behavior of the shared controls, driven through the
// /dev/ui gallery so each component is tested the way pages render it.
test.describe('shared form controls', () => {
	test.beforeEach(async ({ page }) => {
		await page.goto('/dev/ui#choice')
		await waitForClientHydration(page)
		await expect(
			page.getByRole('heading', { name: 'UI gallery', level: 1 }),
		).toBeVisible()
	})

	test('Field labels its control and announces description and error', async ({
		page,
	}) => {
		await expect(
			page.getByLabel('With description'),
		).toHaveAccessibleDescription('Help text, announced with the control.')
		const invalid = page.getByLabel('Invalid')
		await expect(invalid).toHaveAttribute('aria-invalid', 'true')
		await expect(invalid).toHaveAccessibleDescription(
			'Enter a valid email address.',
		)
		await page.getByText('Default', { exact: true }).click()
		await expect(page.getByLabel('Default', { exact: true })).toBeFocused()
	})

	test('Checkbox shows mixed state for a partly selected group', async ({
		page,
	}) => {
		const choice = page.locator('[data-ui-gallery-section="choice"]')
		const all = choice.getByRole('checkbox', { name: 'Select all' })
		await expect(all).toHaveJSProperty('indeterminate', true)
		await all.focus()
		await page.keyboard.press('Space')
		await expect(all).toBeChecked()
		await expect(all).toHaveJSProperty('indeterminate', false)
		await expect(choice.getByRole('checkbox', { name: 'Item 2' })).toBeChecked()
		await choice.getByRole('checkbox', { name: 'Item 1' }).click()
		await expect(all).toHaveJSProperty('indeterminate', true)
	})

	test('Radio group moves selection with arrow keys and skips disabled', async ({
		page,
	}) => {
		const team = page.getByRole('radio', { name: 'Team' })
		await expect(team).toBeChecked()
		await team.focus()
		await page.keyboard.press('ArrowLeft')
		await expect(page.getByRole('radio', { name: 'Free' })).toBeChecked()
		await expect(page.getByRole('radio', { name: 'Free' })).toBeFocused()
		await expect(page.getByRole('radio', { name: 'Enterprise' })).toBeDisabled()
	})

	test('Switch toggles with Space, Enter, and its label', async ({ page }) => {
		const toggle = page.getByRole('switch', { name: 'Email notifications' })
		await expect(toggle).toHaveAttribute('aria-checked', 'true')
		await toggle.focus()
		await page.keyboard.press('Space')
		await expect(toggle).toHaveAttribute('aria-checked', 'false')
		await expect(toggle).toBeFocused()
		await page.keyboard.press('Enter')
		await expect(toggle).toHaveAttribute('aria-checked', 'true')
		await page.getByText('Email notifications', { exact: true }).click()
		await expect(toggle).toHaveAttribute('aria-checked', 'false')
		const disabled = page.getByRole('switch', { name: 'Disabled on' })
		await expect(disabled).toBeDisabled()
		await expect(disabled).toHaveAttribute('aria-checked', 'true')
	})
})

test('gallery document link loads a new page after hydration', async ({
	page,
}) => {
	await page.goto('/dev/ui#text-link')
	await waitForClientHydration(page)
	const section = page.locator('[data-ui-gallery-section="text-link"]')
	const navigation = page.waitForRequest(
		(request) =>
			request.isNavigationRequest() &&
			request.frame() === page.mainFrame() &&
			new URL(request.url()).pathname === '/terms',
	)
	await Promise.all([
		navigation,
		section.getByRole('link', { name: 'terms', exact: true }).click(),
	])
	await expect(page).toHaveURL(/\/terms$/)
})

test('gallery video opens the custom view and keeps native fullscreen available', async ({
	page,
}) => {
	await page.goto('/dev/ui#media-player')
	await waitForClientHydration(page)
	const section = page.locator('[data-ui-gallery-section="media-player"]')
	const player = section.getByRole('group', { name: 'Video player' })
	await player.locator('video').click()
	const dialog = page.getByRole('dialog', { name: 'Launch' })
	await expect(dialog.locator('video')).toBeVisible()
	await dialog.getByRole('button', { name: 'Close', exact: true }).click()
	await expect(dialog).toBeHidden()
	await player.getByRole('button', { name: 'Fullscreen' }).click()
	await expect
		.poll(() => player.evaluate((node) => document.fullscreenElement === node))
		.toBe(true)
	await page.evaluate(() => document.exitFullscreen())
})

test('gallery rail shows every tile and links home to the personal dashboard while a team is selected', async ({
	page,
}) => {
	await page.setViewportSize({ width: 1280, height: 800 })
	await page.goto('/dev/ui#workspace-switcher')
	await waitForClientHydration(page)
	const rail = page.locator('[data-ui-gallery-section="workspace-switcher"]')
	const tiles = rail.locator('[data-org-tiles]')
	await expect(tiles).toBeVisible()
	expect(
		await tiles.evaluate((list) => list.scrollHeight - list.clientHeight),
	).toBe(0)
	await expect(
		rail.getByRole('link', { name: 'Kody home', exact: true }),
	).toHaveAttribute('href', '/@gallery-member/-/home')
})

test('gallery account menus open the sample picker', async ({ page }) => {
	await page.goto('/dev/ui#account-switcher')
	await waitForClientHydration(page)
	const section = page.locator('[data-ui-gallery-section="account-switcher"]')
	const phone = section.getByTestId('site-menu-account')
	await phone.getByTestId('switch-account').click()
	await expect(
		phone.getByRole('button', { name: /Sign in again/ }),
	).toBeVisible()
	await section.getByTestId('account-menu').click()
	const avatar = page.getByTestId('account-menu-panel')
	await avatar.getByTestId('switch-account').click()
	await expect(
		avatar.getByRole('menuitem', { name: /Sign in again/ }),
	).toBeVisible()
})

test('gallery mobile header closes the Features submenu and restores focus', async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 })
	await page.goto('/dev/ui#site-header')
	await waitForClientHydration(page)
	const header = page.locator('[data-ui-gallery-section="site-header"]')
	const toggle = header.getByRole('button', { name: 'Menu', exact: true })
	const panel = header.locator('#site-menu')
	const features = panel.locator('#features-navigation-mobile')
	await toggle.click()
	await features.locator('summary').click()
	const link = features.getByRole('link', { name: 'Explore all features' })
	await expect(link).toBeVisible()
	if (pinnedBrowserEndpoint()) {
		await expect(panel).toHaveScreenshot('gallery-site-header-menu-mobile.png')
	}
	await link.evaluate((element) => {
		element.setAttribute('href', window.location.href)
	})
	await link.click()
	await expect(features).toHaveJSProperty('open', false)
	await expect(panel).toBeHidden()
	await expect(toggle).toBeFocused()
})

test.describe('Dialog', () => {
	test.beforeEach(async ({ page }) => {
		await page.emulateMedia({ reducedMotion: 'reduce' })
		await page.goto('/dev/ui#dialog')
		await waitForClientHydration(page)
	})

	test('moves focus in, traps Tab, ignores outside clicks, and restores focus on Escape', async ({
		page,
	}) => {
		const trigger = page.getByRole('button', { name: 'Rename file' })
		await trigger.click()
		const dialog = page.getByRole('dialog', { name: 'Rename file' })
		await expect(dialog).toHaveAccessibleDescription(
			'Names must be unique in this folder.',
		)
		const name = dialog.getByRole('textbox', { name: 'Name' })
		const save = dialog.getByRole('button', { name: 'Save' })
		await expect(name).toBeFocused()
		await page.keyboard.press('Tab')
		await page.keyboard.press('Tab')
		await expect(save).toBeFocused()
		await page.keyboard.press('Tab')
		await expect(name).toBeFocused()
		await page.keyboard.press('Shift+Tab')
		await expect(save).toBeFocused()
		await page.mouse.click(5, 5)
		await expect(dialog).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(dialog).toBeHidden()
		await expect(trigger).toBeFocused()
	})

	test('dismissOnOutsideClick closes on an outside click and restores focus', async ({
		page,
	}) => {
		const trigger = page.getByRole('button', { name: 'Quick look' })
		await trigger.click()
		const dialog = page.getByRole('dialog', { name: 'Quick look' })
		await expect(dialog).toBeVisible()
		await page.mouse.click(5, 5)
		await expect(dialog).toBeHidden()
		await expect(trigger).toBeFocused()
	})

	test('alertdialog closes only from Escape or its buttons', async ({
		page,
	}) => {
		const trigger = page.getByRole('button', { name: 'Delete file' })
		await trigger.click()
		const dialog = page.getByRole('alertdialog', { name: 'Delete notes.md?' })
		await expect(dialog).toHaveAccessibleDescription("This can't be undone.")
		await page.mouse.click(5, 5)
		await expect(dialog).toBeVisible()
		await dialog.getByRole('button', { name: 'Cancel' }).click()
		await expect(dialog).toBeHidden()
		await expect(trigger).toBeFocused()
	})

	for (const theme of themes) {
		test(`open dialogs pass axe and match baselines (${theme})`, async ({
			page,
		}) => {
			await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
			await isolateGallerySection(page, 'dialog')
			for (const [trigger, role] of [
				['Rename file', 'dialog'],
				['Delete file', 'alertdialog'],
				['Side panel', 'dialog'],
			] as const) {
				await page.getByRole('button', { name: trigger }).click()
				const dialog = page.getByRole(role)
				await expect(dialog).toBeVisible()
				await waitForAnimationsToSettle(page)
				const slug = trigger.toLowerCase().replaceAll(' ', '-')
				await page.screenshot({
					path: path.join(
						uiVerifyPaths.screenshots,
						`gallery-dialog-${slug}-${theme}.png`,
					),
					animations: 'disabled',
					caret: 'hide',
				})
				if (pinnedBrowserEndpoint()) {
					await expect
						.soft(
							page,
							`visual: open "${trigger}" dialog (${theme}) no longer matches its baseline. If the change is intended, run \`${uiVerifyUpdateCommand}\` and commit the files under ${uiVerifyPaths.baselines}/.`,
						)
						.toHaveScreenshot(`gallery-dialog-${slug}-${theme}.png`)
				}
				expect
					.soft(
						await findAxeViolations(page),
						`axe: open "${trigger}" dialog (${theme}) has blocking accessibility violations.`,
					)
					.toEqual([])
				await page.keyboard.press('Escape')
				await expect(dialog).toBeHidden()
			}
		})
	}
})

test.describe('Install package app dialog', () => {
	test.beforeEach(async ({ page }) => {
		await page.goto('/dev/ui#install-app')
		await waitForClientHydration(page)
	})

	for (const theme of themes) {
		test(`confirms, installs, and passes axe (${theme})`, async ({ page }) => {
			await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
			await isolateGallerySection(page, 'install-app')
			const trigger = page.getByRole('button', {
				name: 'Install Weather',
				exact: true,
			})
			await trigger.click()
			const dialog = page.getByRole('dialog', { name: 'Install Weather?' })
			await expect(dialog).toHaveAccessibleDescription(
				'It opens in its own window with a launcher on this computer and always runs the latest published version.',
			)
			for (const step of ['confirm', 'installed'] as const) {
				if (step === 'installed') {
					await dialog.getByRole('button', { name: 'Install' }).click()
					await expect(
						page.getByRole('dialog', { name: 'Weather is installed' }),
					).toBeVisible()
				}
				await waitForAnimationsToSettle(page)
				const name = `gallery-install-app-${step}-${theme}.png`
				await page.screenshot({
					path: path.join(uiVerifyPaths.screenshots, name),
					animations: 'disabled',
					caret: 'hide',
				})
				if (pinnedBrowserEndpoint()) {
					await expect
						.soft(
							page,
							`visual: install dialog ${step} (${theme}) no longer matches its baseline. If the change is intended, run \`${uiVerifyUpdateCommand}\` and commit the files under ${uiVerifyPaths.baselines}/.`,
						)
						.toHaveScreenshot(name)
				}
				expect
					.soft(
						await findAxeViolations(page),
						`axe: install dialog ${step} (${theme}) has blocking accessibility violations.`,
					)
					.toEqual([])
			}
			await page.getByRole('button', { name: 'Done' }).click()
			await expect(trigger).toBeFocused()
		})
	}
})

test.describe('Menu', () => {
	test.beforeEach(async ({ page }) => {
		await page.emulateMedia({ reducedMotion: 'reduce' })
		await page.goto('/dev/ui#menu')
		await waitForClientHydration(page)
	})

	test('opens from the keyboard, announces disabled items, and restores focus', async ({
		page,
	}) => {
		const trigger = page.getByRole('button', { name: 'File actions' })
		await expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
		await trigger.focus()
		await page.keyboard.press('ArrowDown')
		const menu = page.getByRole('menu', { name: 'File actions' })
		await expect(menu).toBeVisible()
		await expect(trigger).toHaveAttribute('aria-expanded', 'true')
		const rename = menu.getByRole('menuitem', { name: 'Rename' })
		await expect(rename).toBeFocused()
		await page.keyboard.press('ArrowDown')
		await page.keyboard.press('ArrowDown')
		const move = menu.getByRole('menuitem', { name: 'Move (no other folders)' })
		await expect(move).toBeFocused()
		await expect(move).toHaveAttribute('aria-disabled', 'true')
		await page.keyboard.press('Enter')
		await expect(menu).toBeVisible()
		await page.keyboard.press('ArrowDown')
		await expect(
			menu.getByRole('menuitemcheckbox', { name: 'Wrap lines' }),
		).toBeFocused()
		await page.keyboard.press('Space')
		await expect(
			menu.getByRole('menuitemcheckbox', { name: 'Wrap lines' }),
		).toHaveAttribute('aria-checked', 'false')
		await page.keyboard.press('Escape')
		await expect(menu).toBeHidden()
		await expect(trigger).toBeFocused()
	})

	test('Enter runs an item and closes the menu', async ({ page }) => {
		const trigger = page.getByRole('button', { name: 'File actions' })
		await trigger.focus()
		await page.keyboard.press('Enter')
		const menu = page.getByRole('menu', { name: 'File actions' })
		await expect(menu.getByRole('menuitem', { name: 'Rename' })).toBeFocused()
		await page.keyboard.press('ArrowDown')
		await page.keyboard.press('Enter')
		await expect(menu).toBeHidden()
		await expect(
			page.getByRole('status').getByText('Duplicated.'),
		).toBeVisible()
		await expect(trigger).toBeFocused()
	})

	for (const theme of themes) {
		test(`open menu passes axe and matches its baseline (${theme})`, async ({
			page,
		}) => {
			await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
			await isolateGallerySection(page, 'menu')
			const trigger = page.getByRole('button', { name: 'File actions' })
			await trigger.click()
			const menu = page.getByRole('menu', { name: 'File actions' })
			await expect(menu).toBeVisible()
			await waitForAnimationsToSettle(page)
			const shot = `gallery-menu-open-${theme}.png`
			await menu.screenshot({
				path: path.join(uiVerifyPaths.screenshots, shot),
				animations: 'disabled',
			})
			if (pinnedBrowserEndpoint()) {
				await expect
					.soft(
						menu,
						`visual: open menu (${theme}) no longer matches its baseline. If the change is intended, run \`${uiVerifyUpdateCommand}\` and commit the files under ${uiVerifyPaths.baselines}/.`,
					)
					.toHaveScreenshot(shot)
			}
			expect
				.soft(
					await findAxeViolations(page),
					`axe: open menu (${theme}) has blocking accessibility violations.`,
				)
				.toEqual([])
		})
	}
})

test.describe('Tooltip', () => {
	test.beforeEach(async ({ page }) => {
		await page.goto('/dev/ui#tooltip')
		await waitForClientHydration(page)
	})

	test('describes its trigger, shows on focus and hover, and Escape hides it', async ({
		page,
	}) => {
		const trigger = page.getByRole('button', { name: 'Above' })
		const tip = page.getByText('Shows on hover and focus.')
		await expect(trigger).toHaveAccessibleDescription(
			'Shows on hover and focus.',
		)
		await expect(tip).toBeHidden()
		await trigger.focus()
		await page.keyboard.press('Shift+Tab')
		await page.keyboard.press('Tab')
		await expect(tip).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(tip).toBeHidden()
		await expect(trigger).toBeFocused()
		await page.keyboard.press('Tab')
		await page.mouse.move(0, 0)
		await trigger.hover()
		await expect(tip).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(tip).toBeHidden()
	})
})

test.describe('Tabs', () => {
	test.beforeEach(async ({ page }) => {
		await page.goto('/dev/ui#tabs')
		await waitForClientHydration(page)
	})

	test('arrow keys, Home, and End select tabs and skip disabled ones', async ({
		page,
	}) => {
		const list = page.getByRole('tablist', { name: 'Email body' })
		const html = list.getByRole('tab', { name: 'HTML' })
		const text = list.getByRole('tab', { name: 'Text' })
		await expect(html).toHaveAttribute('aria-selected', 'true')
		await expect(page.getByRole('tabpanel', { name: 'HTML' })).toHaveText(
			'Rendered HTML body.',
		)
		await html.focus()
		await page.keyboard.press('ArrowRight')
		await expect(text).toBeFocused()
		await expect(text).toHaveAttribute('aria-selected', 'true')
		await expect(page.getByRole('tabpanel', { name: 'Text' })).toBeVisible()
		await expect(page.getByText('Rendered HTML body.')).toBeHidden()
		await page.keyboard.press('ArrowRight')
		await expect(html).toBeFocused()
		await page.keyboard.press('End')
		await expect(text).toBeFocused()
		await page.keyboard.press('Home')
		await expect(html).toBeFocused()
		await expect(list.getByRole('tab', { name: 'Source' })).toBeDisabled()
		await page.keyboard.press('Tab')
		await expect(page.getByRole('tabpanel', { name: 'HTML' })).toBeFocused()
	})

	test('underline tabs select on click', async ({ page }) => {
		const list = page.getByRole('tablist', { name: 'File settings' })
		await list.getByRole('tab', { name: 'Details' }).click()
		await expect(page.getByRole('tabpanel', { name: 'Details' })).toHaveText(
			'Type, modified date, and location.',
		)
	})
})

test('gallery profile picker keeps the focused row in view', async ({
	page,
}) => {
	await page.goto('/dev/ui')
	await waitForClientHydration(page)
	const section = page.locator('[data-ui-gallery-section="profile-picker"]')
	const tree = section.getByRole('tree').last()
	const release = tree.getByRole('treeitem', { name: 'Release' })

	await test.step('inside a branch taller than the list', async () => {
		await release.evaluate((element) => {
			element.style.minHeight = '20rem'
			element.focus({ preventScroll: true })
			const list = element.closest('[role="tree"]')!.parentElement!
			list.scrollTop = element.clientHeight
		})
		await page.keyboard.press('ArrowLeft')
		const parent = tree.getByRole('treeitem', { name: 'CI', exact: true })
		await expect(parent).toBeFocused()
		await expect(parent.getByText('CI', { exact: true })).toBeInViewport({
			ratio: 1,
		})
	})

	await test.step('below the sticky site header', async () => {
		// The gallery page has no header of its own, so use the sample's height.
		await tree.evaluate((element) => {
			window.scrollBy(0, element.getBoundingClientRect().top + 60)
		})
		await page.keyboard.press('Home')
		const first = tree.getByRole('treeitem', { name: 'Automation' })
		await expect(first).toBeFocused()
		const header = await page.locator('.site-header').first().boundingBox()
		const row = await first.boundingBox()
		expect(row!.y).toBeGreaterThanOrEqual(header!.height)
	})
})
