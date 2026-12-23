import {
	createRequestGate,
	expect,
	test,
	waitForClientHydration,
} from './playwright-utils.ts'
import { saveKeyThroughUi } from './account-fixtures.ts'
import { executeE2eD1Command } from './d1-utils.ts'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'

test('command menu supports keyboard navigation, favorites, confirmation, and focus return', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(90_000)
	const user = await seedE2eUser({
		email: `commands-${Date.now()}@example.com`,
		username: `commands-${Date.now()}`,
		password: 'command-test-password',
	})
	await login({ email: user.email, password: user.password, mode: 'login' })
	await page.goto('/account')
	await waitForClientHydration(page)
	const trigger = page.getByRole('button', {
		name: 'Search and commands',
		exact: true,
	})
	await expect(trigger).toHaveAttribute('aria-keyshortcuts', `${mod}+K`)
	await trigger.click()
	const dialog = page.getByRole('dialog', { name: 'Search and commands' })
	const search = dialog.getByRole('combobox', {
		name: 'Search Kody',
		exact: true,
	})
	await expect(search).toBeFocused()
	await search.fill('page: security')
	await expect(dialog.getByRole('listbox').getByRole('option')).toHaveCount(1)
	await search.press(`${mod}+p`)
	await expect(dialog.getByLabel('Favorite', { exact: true })).toBeVisible()
	await search.press('Escape')
	await expect(dialog).not.toBeVisible()
	await expect(trigger).toBeFocused()
	await page.keyboard.press(`${mod}+k`)
	await search.fill('security')
	await expect(
		dialog.getByRole('listbox').getByRole('option').first(),
	).toContainText('Security')
	await search.press('Enter')
	await expect(page).toHaveURL(/\/account\/security$/)
	await expect(dialog).not.toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await page.keyboard.press(`${mod}+k`)
	await dialog.getByRole('button', { name: 'Favorites', exact: true }).click()
	await expect(dialog.getByRole('listbox').getByRole('option')).toHaveCount(1)
	await expect(dialog.getByRole('listbox').getByRole('option')).toContainText(
		'Security',
	)
	await dialog.getByRole('button', { name: 'Favorites', exact: true }).click()
	await search.fill('clear command history')
	await search.press('Enter')
	await expect(
		dialog.getByRole('heading', {
			name: 'Clear command history and favorites',
		}),
	).toBeVisible()
	await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
	await expect(search).toBeFocused()
	await expect(dialog.getByRole('heading')).toHaveCount(0)
	const open = dialog.getByRole('button', { name: /^Open\b/ })
	await open.evaluate((button) => {
		button.addEventListener('click', (event) => event.preventDefault(), {
			once: true,
		})
	})
	await open.click()
	await expect(search).toBeVisible()
	await open.click()
	await expect(
		dialog.getByRole('heading', {
			name: 'Clear command history and favorites',
		}),
	).toBeVisible()
	await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
	await page.keyboard.press('Escape')
	await expect(dialog).not.toBeVisible()
})

test('Enter opens the selected command after the command menu reflows on mobile', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(90_000)
	const user = await seedE2eUser({
		email: `commands-mobile-${Date.now()}@example.com`,
	})
	await login({ ...user, mode: 'login' })
	await page.goto('/account')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Search and commands' }).click()
	const dialog = page.getByRole('dialog', { name: 'Search and commands' })
	const search = dialog.getByRole('combobox', { name: 'Search Kody' })
	await search.fill('page: security')
	const result = dialog.getByRole('option', { name: /Security/ })
	await expect(result).toBeVisible()
	await page.setViewportSize({ width: 390, height: 844 })
	await expect(result).toBeVisible()
	await search.focus()
	await search.press(`${mod}+p`)
	await expect(dialog.getByLabel('Favorite', { exact: true })).toBeVisible()
	await expect(result).toHaveAttribute('aria-selected', 'true')
	await search.press('Enter')
	await expect(page).toHaveURL(/\/account\/security$/)
	await expect(dialog).not.toBeVisible()
})

test('favorites still update in this tab if the browser rejects storage writes', async ({
	page,
	login,
	seedE2eUser,
}) => {
	const user = await seedE2eUser()
	await login({ ...user, mode: 'login' })
	await page.goto('/account')
	await waitForClientHydration(page)
	const key = 'kody:commands:v2:' + user.username
	await page.evaluate((key) => {
		localStorage.setItem(key, '{}')
		const setItem = Storage.prototype.setItem
		Storage.prototype.setItem = function (key, value) {
			if (key.startsWith('kody:commands:v2:'))
				throw new DOMException('Storage full', 'QuotaExceededError')
			setItem.call(this, key, value)
		}
	}, key)
	const trigger = page.getByRole('button', { name: 'Search and commands' })
	const dialog = page.getByRole('dialog', { name: 'Search and commands' })
	const search = dialog.getByRole('combobox', { name: 'Search Kody' })
	await trigger.click()
	await search.fill('page: security')
	await expect(dialog.getByRole('option', { name: /Security/ })).toBeVisible()
	await search.press(`${mod}+p`)
	const favorite = dialog.getByLabel('Favorite', { exact: true })
	await expect(favorite).toBeVisible()
	// A storage notification can arrive after this tab has already read its value.
	await page.evaluate((key) => {
		window.dispatchEvent(
			new StorageEvent('storage', {
				key,
				newValue: '{}',
				storageArea: localStorage,
			}),
		)
	}, key)
	await expect(favorite).toBeVisible()
	await search.press('Escape')
	await trigger.click()
	await dialog.getByRole('button', { name: 'Favorites', exact: true }).click()
	const security = dialog.getByRole('option', { name: /Security/ })
	await expect(security).toBeVisible()
	await search.press(`${mod}+p`)
	await expect(security).toHaveCount(0)
})

test('an open Search respects pins and clears from another tab', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const user = await seedE2eUser({
		username: 'pins-' + Date.now(),
		email: 'pins-' + Date.now() + '@example.com',
	})
	await login({ ...user, mode: 'login' })
	await page.goto('/account')
	await waitForClientHydration(page)
	const other = await page.context().newPage()
	await other.goto('/account')
	const key = 'kody:commands:v2:' + user.username
	const id = 'repository:' + user.username + ':receipts'
	await page.getByRole('button', { name: 'Search and commands' }).click()
	const dialog = page.getByRole('dialog', { name: 'Search and commands' })
	const search = dialog.getByRole('combobox', { name: 'Search Kody' })
	await search.fill('page: security')
	await expect(dialog.getByRole('option', { name: /Security/ })).toBeVisible()
	await other.evaluate(
		({ key, id }) =>
			localStorage.setItem(
				key,
				JSON.stringify({ [id]: { pinned: true, count: 1, lastUsed: 1 } }),
			),
		{ key, id },
	)
	await search.press(`${mod}+p`)
	const favorite = dialog.getByLabel('Favorite', { exact: true })
	await expect(favorite).toBeVisible()
	const read = () =>
		other.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '{}'), key)
	expect((await read())[id]?.pinned).toBe(true)
	// A history clear is an empty record. The original key stays readable
	// by an older client without taking precedence over the current one.
	const legacyKey = 'kody:commands:v1:' + user.username
	expect(
		await other.evaluate(
			(key) => JSON.parse(localStorage.getItem(key)!),
			legacyKey,
		),
	).toEqual(await read())
	await other.evaluate((key) => localStorage.setItem(key, '{}'), key)
	await expect(favorite).toHaveCount(0)
	await search.press('Enter')
	await expect(page).toHaveURL(/\/account\/security$/)
	await expect(dialog).not.toBeVisible()
	const history = await read()
	expect(Object.values(history)).toEqual([
		expect.objectContaining({ count: 1 }),
	])
	expect(history[id]).toBeUndefined()
	await other.close()
})

test('two tabs keep both favorites when Web Locks are unavailable', async ({
	page,
	login,
	seedE2eUser,
}) => {
	const user = await seedE2eUser()
	await login({ ...user, mode: 'login' })
	await page.context().addInitScript(() => {
		Object.defineProperty(navigator, 'locks', { value: undefined })
	})
	const other = await page.context().newPage()
	const searches = await Promise.all(
		[page, other].map(async (tab, index) => {
			await tab.goto('/account')
			await waitForClientHydration(tab)
			await tab.getByRole('button', { name: 'Search and commands' }).click()
			const dialog = tab.getByRole('dialog', { name: 'Search and commands' })
			const search = dialog.getByRole('combobox', { name: 'Search Kody' })
			const label = index ? 'Jobs' : 'Security'
			await search.fill('page: ' + label)
			await expect(
				dialog.getByRole('option', { name: new RegExp(label) }).first(),
			).toBeVisible()
			return search
		}),
	)
	await Promise.all(searches.map((search) => search.press(`${mod}+p`)))
	await expect
		.poll(() =>
			page.evaluate((key) => {
				const history = JSON.parse(localStorage.getItem(key) ?? '{}')
				return Object.keys(history).filter((id) => history[id].pinned).length
			}, 'kody:commands:v2:' + user.username),
		)
		.toBe(2)
	await other.close()
})

test('resource search finds a saved credential without exposing its value', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(90_000)
	const user = await seedE2eUser({
		email: `command-key-${Date.now()}@example.com`,
		username: `command-key-${Date.now()}`,
		password: 'command-test-password',
	})
	await login({ email: user.email, password: user.password, mode: 'login' })
	const value = `sk-command-private-${Date.now()}`
	const refresh = createRequestGate()
	const isCredentialRead = (url: URL) => {
		const prefix = '/_serverFn/'
		return (
			url.pathname.startsWith(prefix) &&
			Buffer.from(url.pathname.slice(prefix.length), 'base64url')
				.toString()
				.includes('loadCredentialsPage')
		)
	}
	await page.route(isCredentialRead, async (route) => {
		await refresh.promise
		await route.continue()
	})
	try {
		await saveKeyThroughUi(page, {
			name: `COMMAND_SEARCH_KEY_${'X'.repeat(40)}`,
			value,
			description: 'Command search fixture',
			allowedHosts: ['api.example.com'],
		})
		await expect(
			page.getByRole('link', { name: 'View credential' }),
		).toBeVisible()
		const refreshed = page.waitForResponse((response) =>
			isCredentialRead(new URL(response.url())),
		)
		refresh.resolve()
		expect((await refreshed).ok()).toBe(true)
	} finally {
		refresh.resolve()
		await page.unroute(isCredentialRead)
	}
	await page.goto('/account')
	await waitForClientHydration(page)
	await page.keyboard.press(`${mod}+k`)
	const dialog = page.getByRole('dialog', { name: 'Search and commands' })
	const search = dialog.getByRole('combobox', {
		name: 'Search Kody',
		exact: true,
	})
	await search.fill('credential: COMMAND_SEARCH_KEY')
	const result = dialog
		.getByRole('listbox')
		.getByRole('option')
		.filter({ hasText: 'COMMAND_SEARCH_KEY' })
	await expect(result).toBeVisible()
	await expect(dialog).not.toContainText(value)
	const favorites = dialog.getByRole('button', {
		name: 'Favorites',
		exact: true,
	})
	await favorites.focus()
	await page.keyboard.press('Enter')
	await expect(dialog).toBeVisible()
	await expect(page).toHaveURL(/\/account$/)
	await expect(favorites).toHaveAttribute('aria-pressed', 'true')
	await favorites.click()
	await page.setViewportSize({ width: 390, height: 844 })
	await expect(result).toBeVisible()
	expect(
		await result.evaluate(
			(element) => element.scrollWidth <= element.clientWidth,
		),
	).toBe(true)
	await search.focus()
	await search.press(`${mod}+p`)
	await expect(dialog.getByLabel('Favorite', { exact: true })).toBeVisible()
	await expect(result).toHaveAttribute('aria-selected', 'true')
	const open = dialog.getByRole('button', { name: /^Open\b/ })
	await expect(open).toBeEnabled()
	// Pin-then-Enter after the 390px reflow has left the page on /account
	// when the Open hotkey was bound to the search input. Click the control
	// this assertion already waited for.
	await open.click()
	await expect(page).toHaveURL(new RegExp(`/@${user.username}/-/credentials/`))
	await expect(dialog).not.toBeVisible()
})

test('Community packages follow workspace results and can be hidden across reloads', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(90_000)
	const id = Date.now()
	const user = await seedE2eUser({ email: `finder-${id}@example.com` })
	const publisher = await seedE2eUser({ email: `publisher-${id}@example.com` })
	const term = `example-${id}`
	const ownPackage = `${term}-workspace`
	const listing = `${term}-community`
	executeE2eD1Command(`
		INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id, is_private)
		SELECT '${ownPackage}', id, '@${user.username}/${ownPackage}', '${ownPackage}', '', 'source-${ownPackage}', 1
		FROM orgs WHERE slug = '${user.username}';
		INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id, is_private)
		SELECT '${listing}', id, '@${publisher.username}/${listing}', '${listing}', '', 'source-${listing}', 0
		FROM orgs WHERE slug = '${publisher.username}';
		INSERT INTO community_listings (id, owner_user_id, package_id, source_id, kody_id, name, description, license, pinned_commit)
		SELECT 'listing-${listing}', user_id, id, source_id, kody_id, name, 'Example listing', 'MIT', 'example-commit'
		FROM saved_packages WHERE id = '${listing}';
	`)
	await login({ ...user, mode: 'login' })
	await page.goto('/account')
	await waitForClientHydration(page)
	const trigger = page.getByRole('button', {
		name: 'Search and commands',
		exact: true,
	})
	const dialog = page.getByRole('dialog', { name: 'Search and commands' })
	const search = dialog.getByRole('combobox', { name: 'Search Kody' })
	const toggle = dialog.getByRole('button', { name: 'Community packages' })
	const group = dialog.getByRole('group', { name: 'Community', exact: true })
	const options = dialog.getByRole('listbox').getByRole('option')
	await trigger.click()
	await expect(toggle).toHaveAttribute('aria-pressed', 'true')
	await search.fill(`repo: ${term}`)
	// Community search also finds public packages from earlier tests and runs.
	const result = group.getByRole('option', {
		name: `@${publisher.username}/${listing}`,
	})
	await expect(result).toBeVisible()
	await expect(
		result.getByText(`@${publisher.username}`, { exact: true }),
	).toBeVisible()
	await expect(options.first()).toContainText(ownPackage)

	await toggle.click()
	await expect(group).not.toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await trigger.click()
	await expect(toggle).toHaveAttribute('aria-pressed', 'false')
	await search.fill(`repo: ${term}`)
	await expect(options).toHaveCount(1)
	await expect(group).not.toBeVisible()

	await toggle.click()
	await search.fill(`@${publisher.username}/${listing}`)
	await expect(result).toBeVisible()
	await result.click()
	await expect(page).toHaveURL(
		new RegExp(`/@${publisher.username}/${listing}$`),
	)
	await expect(
		page.getByText('Example listing', { exact: true }).first(),
	).toBeVisible()
})

test('custom shortcuts detect conflicts, survive reload, and work with a narrow menu', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(90_000)
	const user = await seedE2eUser({
		email: `command-shortcuts-${Date.now()}@example.com`,
		username: `shortcuts-${Date.now()}`,
		password: 'command-test-password',
	})
	await login({ email: user.email, password: user.password, mode: 'login' })
	await page.goto('/account')
	await waitForClientHydration(page)
	await page
		.getByRole('button', { name: 'Search and commands', exact: true })
		.click()
	const dialog = page.getByRole('dialog', { name: 'Search and commands' })
	const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
	const custom = page.getByRole('dialog', {
		name: 'Customize keyboard shortcuts',
	})
	await dialog
		.getByRole('button', { name: 'Keyboard shortcuts', exact: true })
		.click()
	await expect(dialog).not.toBeVisible()
	await expect(shortcuts.locator('details[open]')).toHaveCount(0)
	await shortcuts
		.getByRole('button', { name: 'Customize shortcuts', exact: true })
		.click()
	const change = custom.getByRole('button', {
		name: 'Change Go to jobs shortcut',
		exact: true,
	})
	await change.click()
	await change.press(`${mod}+k`)
	await change.press('Enter')
	await expect(custom.getByRole('alert')).toBeVisible()
	await expect(custom.getByRole('alert')).toContainText('Search and commands')
	await change.press('Escape')
	await change.click()
	await change.press(`${mod}+Shift+9`)
	await change.press('Enter')
	await expect(custom.getByRole('alert')).toContainText('Open result 9')
	await change.press('Escape')
	await change.click()
	await change.press('Control+Shift+F9')
	await change.press('Enter')
	await expect(
		custom.getByRole('button', {
			name: 'Reset Go to jobs shortcut',
			exact: true,
		}),
	).toBeVisible()
	await custom
		.getByRole('button', { name: 'Back to shortcuts', exact: true })
		.click()
	await expect(shortcuts.getByText('Go to jobs', { exact: true })).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(shortcuts).not.toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await page
		.getByRole('button', { name: 'Search and commands', exact: true })
		.press('Control+Shift+F9')
	await expect(page).toHaveURL(new RegExp(`/@${user.username}/-/jobs$`))
	await page.keyboard.press(`${mod}+k`)
	await expect(
		dialog.getByRole('combobox', { name: 'Search Kody', exact: true }),
	).toBeFocused()
	await page.setViewportSize({ width: 1280, height: 800 })
	await page.emulateMedia({ colorScheme: 'dark' })
	await expect(dialog.getByText('Searching…', { exact: true })).toHaveCount(0)
	await page.screenshot({ path: '.tmp/command-menu-desktop.png' })
	await page.setViewportSize({ width: 390, height: 844 })
	await page.emulateMedia({ colorScheme: 'light' })
	const box = await dialog.boundingBox()
	expect(box!.x).toBeGreaterThanOrEqual(0)
	expect(box!.x + box!.width).toBeLessThanOrEqual(390)
	expect(
		await dialog.evaluate(
			(element) => element.scrollWidth <= element.clientWidth,
		),
	).toBe(true)
	await expect(
		dialog.getByRole('button', { name: 'Actions', exact: false }),
	).toBeVisible()
	await page.screenshot({ path: '.tmp/command-menu-mobile.png' })
	await page.setViewportSize({ width: 1280, height: 800 })
	await dialog
		.getByRole('button', { name: 'Keyboard shortcuts', exact: true })
		.click()
	await expect(dialog).not.toBeVisible()
	await expect(shortcuts.locator('details[open]')).toHaveCount(0)
	await shortcuts
		.getByRole('button', { name: 'Customize shortcuts', exact: true })
		.click()
	const openShortcut = custom.getByRole('button', {
		name: 'Change Search and commands shortcut',
		exact: true,
	})
	await openShortcut.click()
	await openShortcut.press('Control+Shift+F8')
	await openShortcut.press('Enter')
	const resultShortcut = custom.getByRole('button', {
		name: 'Change Open result 1 shortcut',
		exact: true,
	})
	await resultShortcut.click()
	await resultShortcut.press('Control+Shift+F9')
	await resultShortcut.press('Enter')
	await expect(custom.getByRole('alert')).toContainText('Go to jobs')
	await resultShortcut.press('Escape')
	await resultShortcut.click()
	await resultShortcut.press('Control+Escape')
	await resultShortcut.press('Enter')
	await expect(custom.getByRole('alert')).toContainText(
		'Escape cannot be used in command result shortcuts.',
	)
	await resultShortcut.press('Escape')
	await resultShortcut.click()
	await resultShortcut.press('Control+F8')
	await resultShortcut.press('Enter')
	await change.click()
	await change.press(`${mod}+k`)
	await change.press('Enter')
	await custom
		.getByRole('button', {
			name: 'Reset Search and commands shortcut',
			exact: true,
		})
		.click()
	await expect(custom.getByRole('alert')).toContainText('Go to jobs')
	await custom
		.getByRole('button', { name: 'Reset Go to jobs shortcut', exact: true })
		.click()
	await custom
		.getByRole('button', {
			name: 'Reset Search and commands shortcut',
			exact: true,
		})
		.click()
	await expect(custom.getByRole('alert')).toHaveCount(0)
	await custom
		.getByRole('button', { name: 'Back to shortcuts', exact: true })
		.click()
	await page.keyboard.press('Escape')
	await expect(shortcuts).not.toBeVisible()
	await page.keyboard.press(`${mod}+k`)
	await dialog
		.getByRole('combobox', { name: 'Search Kody', exact: true })
		.fill('page: security')
	const firstResult = dialog.getByRole('listbox').getByRole('option').first()
	await expect(firstResult).toContainText('Security')
	await expect(firstResult.locator('kbd')).toHaveText(
		process.platform === 'darwin' ? '⌃ F8' : 'Ctrl+F8',
	)
	await page.keyboard.press('Control+F8')
	await expect(page).toHaveURL(/\/account\/security$/)
})
