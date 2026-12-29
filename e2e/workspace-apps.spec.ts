import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { toCrossJSONAsync } from 'seroval'
import {
	buildSeedFeatureFlagOverrideSql,
	seedStableUserIdFromEmail,
} from '../tools/seed-sql.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import { openAddAccount, openPasswordResetLink } from './account-fixtures.ts'
import {
	buildAuthorizePath,
	callbackRedirectUri,
	createCodeVerifier,
	registerPublicClient,
} from './oauth-authorize-fixtures.ts'
import {
	cancelNavigation,
	createRequestGate,
	expect,
	test,
	waitForClientHydration,
	type Page,
} from './playwright-utils.ts'

function serverFunctionId(url: string) {
	const { pathname } = new URL(url)
	const prefix = '/_serverFn/'
	return pathname.startsWith(prefix)
		? Buffer.from(pathname.slice(prefix.length), 'base64url').toString()
		: ''
}

// The e2e server uses inline package mounts. Give this workspace the hosted
// links and wrapper responses it would get with a separate app domain. Worker
// tests cover issuing and exchanging the real single-use handoff.
async function hostedApps(page: Page, username: string, includeNamed = false) {
	const apps = [
		{ kodyId: 'notes', name: 'Notes', appId: null },
		{ kodyId: 'calendar', name: 'Calendar', appId: null },
		...(includeNamed
			? [{ kodyId: 'notes', name: 'Notes (team)', appId: 'team' }]
			: []),
	].map(({ kodyId, name, appId }) => ({
		kodyId,
		appId,
		name,
		appHref: `/@${username}/packages/${kodyId}${appId ? '%40' + appId : ''}/open`,
		description: '',
		iconUrl: null,
		isPrivate: true,
		tags: [],
		updatedAt: '2026-01-01',
		createdAt: '2026-01-01',
	}))
	await page.route('**/_serverFn/**', async (route) => {
		const id = serverFunctionId(route.request().url())
		const shortcuts =
			id.includes('loadWorkspaceLibrary') &&
			route.request().url().includes('packageSlugs')
		if (!shortcuts && !id.includes('loadOrgApps')) return route.fallback()
		const result = shortcuts
			? {
					items: apps,
					personal: true,
					inventoryUnavailable: false,
					hasAgent: null,
				}
			: { username, apps }
		return route.fulfill({
			headers: {
				'content-type': 'application/json',
				'x-tss-serialized': 'true',
			},
			body: JSON.stringify(await toCrossJSONAsync({ result })),
		})
	})
	await page
		.context()
		.route('**/@' + username + '/packages/*/open*', (route) => {
			const url = new URL(route.request().url())
			const app = apps.find((item) => item.appHref === url.pathname)
			if (!app) return route.fallback()
			return route.fulfill({
				contentType: 'text/html',
				body:
					url.search === '?__kody_embed=1'
						? '<body data-kody-launch="app"><input aria-label="Draft"></body>'
						: '<h1>' + app.name + '</h1>',
			})
		})
	await page.goto('/@' + username + '/-/library')
	await waitForClientHydration(page)
	return page.getByTestId('workspace-apps')
}

function seedNotes(user: { username: string; email: string }) {
	const userId = seedStableUserIdFromEmail(user.email)
	const id = randomUUID()
	executeE2eD1Command(`
		${buildSeedFeatureFlagOverrideSql({ email: user.email, flagKey: 'files-workspace' })}
		INSERT INTO saved_packages
		(id, user_id, name, kody_id, description, source_id, has_app, is_private, app_ids_json)
		VALUES ('${id}', '${userId}', '@${user.username}/notes',
			'notes', '', 'source-${id}', 1, 1, '["team"]')`)
}

test('Files opens an inline app directly on its first click', async ({
	page,
	login,
	seedE2eUser,
}) => {
	const user = await seedE2eUser({
		username: 'files-' + randomUUID().slice(0, 8),
	})
	seedNotes(user)
	await login({ ...user, mode: 'login' })
	const mount = '/@' + user.username + '/packages/notes'
	await page.route(mount, (route) =>
		route.fulfill({ contentType: 'text/html', body: '<main>Notebook</main>' }),
	)
	await page.goto(
		'/@' + user.username + '/-/files?collection=packages&repo=notes',
	)
	await waitForClientHydration(page)
	const open = page.getByRole('link', { name: 'Open app', exact: true })
	await expect(open).toHaveAttribute('href', mount)
	await open.click()
	await expect(page).toHaveURL(mount)
	await expect(page.getByRole('main')).toHaveText('Notebook')
})

test('a named app pinned in Library keeps its own link after a reload', async ({
	page,
	login,
	seedE2eUser,
}) => {
	const user = await seedE2eUser({
		username: 'pins-' + randomUUID().slice(0, 8),
	})
	seedNotes(user)
	await login({ ...user, mode: 'login' })
	const base = '/@' + user.username
	const mount = base + '/packages/notes%40team'
	const main = page.getByRole('main')
	const rail = page.getByRole('navigation', { name: 'Workspace sections' })
	await page.goto(base + '/-/library')
	await waitForClientHydration(page)
	await main.getByRole('link', { name: /Notes \(team\)/ }).click()
	await expect(page).toHaveURL(base + '/-/library?work=notes%40team')
	await expect(
		main.getByRole('heading', { name: 'Notes (team)' }),
	).toBeVisible()
	await expect(main.getByRole('link', { name: 'Open app' })).toHaveAttribute(
		'href',
		mount,
	)
	await main.getByRole('button', { name: 'Pin Notes (team)' }).click()
	const pin = rail.getByRole('group', { name: 'Pinned' }).getByRole('link')
	await expect(pin).toHaveAccessibleName('Notes (team)')
	await rail.getByRole('link', { name: 'Home', exact: true }).click()
	await expect(main.getByRole('heading', { name: 'Pinned' })).toBeVisible()
	await rail.getByRole('link', { name: 'Apps', exact: true }).click()
	await expect(page.getByTestId('workspace-apps')).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await expect(pin).toHaveAttribute('href', mount)
	await expect(
		main.getByRole('link', { name: 'Notes', exact: true }),
	).toHaveAttribute('href', base + '/packages/notes')
	await page.route(mount, (route) =>
		route.fulfill({
			contentType: 'text/html',
			body: '<main>Team notes</main>',
		}),
	)
	await pin.click()
	await expect(page.getByRole('main')).toHaveText('Team notes')
})

test('apps keep work while switching and remember browser choices only when asked', async ({
	page,
	login,
	seedE2eUser,
}) => {
	const user = await seedE2eUser({
		username: 'apps-' + randomUUID().slice(0, 8),
	})
	await login({ ...user, mode: 'login' })
	const grid = await hostedApps(page, user.username)
	await expect(page.locator('[data-app-tabs]')).toHaveCount(0)
	const main = page.locator('main#main')
	const showGrid = () =>
		page
			.getByRole('navigation', { name: 'Workspace sections' })
			.getByRole('link', { name: 'Apps', exact: true })
			.click()
	await showGrid()
	const notes = grid.getByRole('link', { name: 'Notes', exact: true })
	const options = grid.getByRole('button', { name: 'Options for Notes' })
	const back = main.getByRole('button', { name: 'Back to Apps' })
	const draft = main.frameLocator('iframe:visible').getByLabel('Draft')
	await notes.click()
	await draft.fill('Finish later')
	await back.click()
	await grid.getByRole('link', { name: 'Calendar' }).click()
	await expect(draft).toHaveValue('')
	await back.click()
	await notes.click()
	await expect(draft).toHaveValue('Finish later')
	const openTab = async (click: () => Promise<void>) => {
		const [tab] = await Promise.all([page.waitForEvent('popup'), click()])
		await expect(tab.getByRole('heading', { name: 'Notes' })).toBeVisible()
		await expect(tab).toHaveURL('/@' + user.username + '/packages/notes/open')
		await tab.close()
	}
	await openTab(() =>
		main.getByRole('link', { name: 'Open in browser' }).click(),
	)
	await back.click()
	await notes.click()
	await expect(draft).toHaveValue('Finish later')
	await page.getByRole('button', { name: 'Always', exact: true }).click()
	await back.click()
	// Enter from Library again so the client loads the hosted list.
	await page.goto('/@' + user.username + '/-/library')
	await waitForClientHydration(page)
	await showGrid()
	await expect(notes).toHaveAccessibleDescription('Opens in browser')
	await openTab(() => notes.click())
	await grid.getByRole('link', { name: 'Calendar' }).click()
	await expect(draft).toBeVisible()
	await back.click()
	await options.click()
	await page.getByRole('menuitem', { name: 'Open in Kody' }).click()
	await expect(draft).toBeVisible()
	await back.click()
	await options.click()
	await page
		.getByRole('menuitemcheckbox', { name: 'Always open in browser' })
		.click()
	await expect(notes).toHaveAccessibleDescription('')
	await notes.click()
	await expect(draft).toBeVisible()
})

test('two apps in one package keep separate drafts, pins and browser choices', async ({
	page,
	login,
	seedE2eUser,
}) => {
	const user = await seedE2eUser({
		username: 'apps-' + randomUUID().slice(0, 8),
	})
	await login({ ...user, mode: 'login' })
	const grid = await hostedApps(page, user.username, true)
	const rail = page.getByRole('navigation', { name: 'Workspace sections' })
	await rail.getByRole('link', { name: 'Apps', exact: true }).click()
	const primary = grid.getByRole('link', { name: 'Notes', exact: true })
	const team = grid.getByRole('link', { name: 'Notes (team)', exact: true })
	const main = page.locator('main#main')
	const back = main.getByRole('button', { name: 'Back to Apps' })
	const draft = main.frameLocator('iframe:visible').getByLabel('Draft')
	await primary.click()
	await draft.fill('Personal draft')
	await back.click()
	await team.click()
	const teamPath = '/@' + user.username + '/packages/notes%40team/open'
	await expect(main.locator('iframe:visible')).toHaveAttribute(
		'src',
		teamPath + '?__kody_embed=1',
	)
	await expect(draft).toHaveValue('')
	await draft.fill('Team draft')
	await back.click()
	await grid.getByRole('button', { name: 'Options for Notes (team)' }).click()
	await page.getByRole('menuitem', { name: 'Pin', exact: true }).click()
	const pin = rail.getByRole('group', { name: 'Pinned' }).getByRole('link')
	await expect(pin).toHaveAccessibleName('Notes (team)')
	await pin.click()
	await expect(draft).toHaveValue('Team draft')
	const open = async (link: typeof pin) => {
		const [tab] = await Promise.all([page.waitForEvent('popup'), link.click()])
		await expect(tab).toHaveURL(teamPath)
		await expect(tab.getByRole('heading')).toHaveText('Notes (team)')
		await tab.close()
	}
	await open(main.getByRole('link', { name: 'Open in browser' }))
	await page.getByRole('button', { name: 'Always', exact: true }).click()
	await back.click()
	await primary.click()
	await expect(draft).toHaveValue('Personal draft')
	await open(pin)
	await expect(draft).toHaveValue('Personal draft')
})

test('a stale login page keeps the current account until a new sign-in replaces it', async ({
	page,
	login,
	seedE2eUser,
}) => {
	const id = randomUUID().slice(0, 8)
	const first = await seedE2eUser({ username: 'apps-first-' + id })
	const second = await seedE2eUser({ username: 'apps-next-' + id })
	const other = await page.context().newPage()
	const plain = await page.context().newPage()
	try {
		await plain.goto('/login?plain=1&redirectTo=/account')
		await other.goto('/login?redirectTo=/account')
		await waitForClientHydration(other)
		await other.getByLabel('Email').fill(second.email)
		await other.getByLabel('Password', { exact: true }).fill(second.password)
		await login({ ...first, mode: 'login' })
		const grid = await hostedApps(page, first.username)
		await page
			.getByRole('navigation', { name: 'Workspace sections' })
			.getByRole('link', { name: 'Apps', exact: true })
			.click()
		await grid.getByRole('link', { name: 'Notes' }).click()
		await page
			.frameLocator('main iframe:visible')
			.getByLabel('Draft')
			.fill('Private notes')
		const frame = page
			.frames()
			.find((frame) => frame.url().includes('__kody_embed=1'))!
		// The hydrated form is bound to its original signed-out document.
		await other.getByRole('button', { name: 'Sign in', exact: true }).click()
		await expect(other.getByTestId('account-username')).toContainText(
			first.username,
		)
		await waitForClientHydration(other)
		expect(frame.isDetached()).toBe(false)
		// Submit the plain form as a document navigation. The browser follows
		// the redirect and the landing page announces the new account.
		await plain.getByLabel('Email').fill(second.email)
		await plain.getByLabel('Password', { exact: true }).fill(second.password)
		const [response] = await Promise.all([
			plain.waitForResponse(
				(response) =>
					response.request().method() === 'POST' &&
					new URL(response.url()).pathname === '/login',
			),
			plain.getByRole('button', { name: 'Sign in', exact: true }).click(),
		])
		expect(response.status()).toBe(303)
		await waitForClientHydration(plain)
		await expect(plain.getByTestId('account-username')).toContainText(
			second.username,
		)
		await expect.poll(() => frame.isDetached()).toBe(true)
	} finally {
		await plain.close()
		await other.close()
	}
})

test('a plain login closes the previous app while the new account waits for verification', async ({
	page,
	login,
	seedE2eUser,
}) => {
	const id = randomUUID().slice(0, 8)
	const first = await seedE2eUser({ username: 'apps-active-' + id })
	const second = await seedE2eUser({ username: 'apps-verify-' + id })
	executeE2eD1Command(`INSERT INTO verifications (type, target, secret, algorithm, digits, period, char_set)
		SELECT '2fa', CAST(id AS TEXT), 'TESTSECRET', 'SHA-1', 6, 30, '0123456789'
		FROM users WHERE stable_user_id = '${seedStableUserIdFromEmail(second.email)}'`)
	await login({ ...first, mode: 'login' })
	const grid = await hostedApps(page, first.username)
	await page
		.getByRole('navigation', { name: 'Workspace sections' })
		.getByRole('link', { name: 'Apps', exact: true })
		.click()
	await grid.getByRole('link', { name: 'Notes' }).click()
	await page
		.frameLocator('main iframe:visible')
		.getByLabel('Draft')
		.fill('Private notes')
	const frame = page
		.frames()
		.find((frame) => frame.url().includes('__kody_embed=1'))!
	const other = await page.context().newPage()
	try {
		const response = await other.request.post('/login', {
			form: { email: second.email, password: second.password },
			headers: { Origin: new URL(page.url()).origin },
			maxRedirects: 0,
		})
		expect(response.status()).toBe(303)
		expect(response.headers().location).toBe('/verify')
		await other.goto('/verify')
		await expect(other.getByLabel('Verification code')).toBeVisible()
		await expect.poll(() => frame.isDetached()).toBe(true)
	} finally {
		await other.close()
	}
})

async function openActiveAndHiddenApps(page: Page, username: string) {
	const grid = await hostedApps(page, username)
	// The Library tabs stay visible on phones when the workspace rail collapses.
	await page
		.getByRole('navigation', { name: 'Library pages', exact: true })
		.getByRole('link', { name: 'Apps', exact: true })
		.click()
	for (const name of ['Notes', 'Calendar']) {
		await grid.getByRole('link', { name }).click()
		await page
			.frameLocator('main iframe:visible')
			.getByLabel('Draft')
			.fill(name)
		if (name === 'Notes')
			await page.getByRole('button', { name: 'Back to Apps' }).click()
	}
	const frames = page
		.frames()
		.filter((frame) => frame.url().includes('__kody_embed=1'))
	expect(frames).toHaveLength(2)
	return frames
}

async function pauseHydration(page: Page) {
	const hydration = createRequestGate()
	// Let the parser run the head script, but keep the server-rendered
	// controls in place until the test releases the page scripts.
	await page.route('**/*', async (route) => {
		const resource = route.request()
		if (
			resource.resourceType() === 'script' &&
			!new URL(resource.url()).pathname.endsWith('/page-init.js')
		)
			await hydration.promise
		await route.fallback()
	})
	return hydration
}

async function addAccountForLink(
	page: Page,
	active: { email: string; password: string; username: string },
) {
	await page.setViewportSize({ width: 1440, height: 900 })
	await page.goto('/account')
	await openAddAccount(page)
	await page.locator('input[name=email]').fill(active.email)
	await page.locator('input[name=password]').fill(active.password)
	await page.getByRole('button', { name: 'Sign in', exact: true }).click()
	await expect(page.getByTestId('account-username')).toContainText(
		active.username,
	)
	await waitForClientHydration(page)
}

async function followAccountLink(
	other: Page,
	origin: string,
	username: string,
) {
	const outside = 'https://mail.example.test/inbox'
	await other.route(
		outside,
		(route) =>
			route.fulfill({
				contentType: 'text/html',
				body: `<a href="${origin}/account?authuser=${username}&amp;keep=1#details">Account link</a>`,
			}),
		{ times: 1 },
	)
	await other.goto(outside)
	await other.getByRole('link', { name: 'Account link' }).click()
	return other.getByRole('button', { name: `Switch to @${username}` })
}

for (const cancel of [false, true]) {
	const title = cancel
		? 'canceling a stale account reload removes the old choice and offers a retry'
		: 'an account confirmation from an earlier sign-in reloads without repeating the switch'
	test(title, async ({ page, seedE2eUser, login }) => {
		const id = randomUUID().slice(0, 8)
		const saved = await seedE2eUser({ username: 'link-saved-' + id })
		const active = await seedE2eUser({ username: 'link-active-' + id })
		await login({ ...saved, mode: 'login' })
		await addAccountForLink(page, active)
		const other = await page.context().newPage()
		try {
			const change = await followAccountLink(
				other,
				new URL(page.url()).origin,
				saved.username,
			)
			await expect(change).toBeEnabled()
			// A fresh sign-in for the same person passes the document identity check
			// but leaves this confirmation tied to their previous visit.
			await login({ ...active, mode: 'login' })
			let switches = 0
			other.on('request', (request) => {
				if (
					request.method() === 'POST' &&
					serverFunctionId(request.url()).includes('switchAccount')
				)
					switches++
			})
			if (cancel) {
				await cancelNavigation(other, () => change.click())
				const reload = other.getByRole('button', { name: 'Reload page' })
				await expect(reload).toBeVisible()
				await expect(change).toHaveCount(0)
				const [retry] = await Promise.all([
					other.waitForRequest((request) => request.isNavigationRequest()),
					reload.click(),
				])
				expect(new URL(retry.url()).searchParams.has('switchAccount')).toBe(
					false,
				)
			} else {
				await change.click()
			}
			await expect(other).toHaveURL(/\/account\?keep=1#details$/)
			await waitForClientHydration(other)
			await expect(other.getByTestId('account-username')).toContainText(
				active.username,
			)
			expect(switches).toBe(1)
		} finally {
			await other.close()
		}
	})
}

test('an outside link leaves apps open until the user confirms an account switch', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(90_000)
	const id = randomUUID().slice(0, 8)
	const saved = await seedE2eUser({ username: 'workprojectsanddocuments' + id })
	const active = await seedE2eUser({ username: 'work-' + id })
	await login({ ...saved, mode: 'login' })
	await addAccountForLink(page, active)
	const frames = await openActiveAndHiddenApps(page, active.username)
	const other = await page.context().newPage()
	const origin = new URL(page.url()).origin
	const hydration = await pauseHydration(other)
	const keepName = `Keep using @${active.username}`
	try {
		for (const confirm of [false, true]) {
			if (confirm) await other.setViewportSize({ width: 340, height: 780 })
			const change = await followAccountLink(other, origin, saved.username)
			const keep = other.getByRole('link', { name: keepName })
			if (!confirm) {
				await expect(change).toBeDisabled()
				await expect(keep).toHaveCount(0)
				await expect(
					other.getByRole('button', { name: keepName }),
				).toBeDisabled()
				hydration.resolve()
			}
			await waitForClientHydration(other)
			await expect(keep).toHaveAttribute('href', '/account?keep=1#details')
			await expect(change).toBeEnabled()
			expect(
				await other.evaluate(
					() => document.documentElement.scrollWidth <= innerWidth,
				),
			).toBe(true)
			for (const frame of frames) expect(frame.isDetached()).toBe(false)
			if (confirm) await change.click()
			else await keep.click()
			await expect(other).toHaveURL(/\/account\?keep=1#details$/)
			await waitForClientHydration(other)
			await expect(other.getByTestId('account-username')).toContainText(
				confirm ? saved.username : active.username,
			)
		}
		await expect
			.poll(() => frames.every((frame) => frame.isDetached()))
			.toBe(true)
	} finally {
		hydration.resolve()
		await other.close()
	}
})

test('an inline OAuth sign-in closes active and hidden apps without another Kody page', async ({
	page,
	request,
	login,
	seedE2eUser,
}) => {
	const id = randomUUID().slice(0, 8)
	const first = await seedE2eUser({ username: 'apps-owner-' + id })
	const second = await seedE2eUser({ username: 'apps-next-' + id })
	await login({ ...first, mode: 'login' })
	const frames = await openActiveAndHiddenApps(page, first.username)
	const authorize = buildAuthorizePath({
		clientId: await registerPublicClient(request, 'Workspace apps test'),
		verifier: createCodeVerifier(),
		state: id,
		prompt: 'login',
	})
	const other = await page.context().newPage()
	const hydration = await pauseHydration(other)
	try {
		await other.goto(authorize, { waitUntil: 'commit' })
		const email = other.locator('input[name="email"]')
		const password = other.locator('input[name="password"]')
		const submit = other.getByTestId('oauth-authorize-approve')
		await expect(email).toBeDisabled()
		await expect(password).toBeDisabled()
		await expect(submit).toBeDisabled()
		expect(frames.every((frame) => !frame.isDetached())).toBe(true)
		hydration.resolve()
		await waitForClientHydration(other)
		await other.unrouteAll({ behavior: 'wait' })

		// End on the client origin. No subsequent Kody document can announce
		// the account change on behalf of the consent page.
		await other.route(callbackRedirectUri + '**', (route) =>
			route.fulfill({ contentType: 'text/html', body: '<h1>Connected</h1>' }),
		)
		await email.fill(second.email)
		await password.fill(second.password)
		const navigations: Array<string> = []
		other.on('request', (outgoing) => {
			if (
				!outgoing.isNavigationRequest() ||
				outgoing.frame() !== other.mainFrame()
			)
				return
			const { origin, pathname } = new URL(outgoing.url())
			navigations.push(outgoing.method() + ' ' + origin + pathname)
		})
		await submit.click()
		await expect(other).toHaveURL(
			(url) =>
				url.href.startsWith(callbackRedirectUri + '?') &&
				url.searchParams.has('code') &&
				url.searchParams.get('state') === id,
		)
		await expect(
			other.getByRole('heading', { name: 'Connected' }),
		).toBeVisible()
		expect(navigations).toEqual(['GET ' + callbackRedirectUri])
		await expect
			.poll(() => frames.every((frame) => frame.isDetached()))
			.toBe(true)
		await expect(page.locator('iframe[src*="__kody_embed"]')).toHaveCount(0)
		await page.goto('/account')
		await expect(page.getByTestId('account-username')).toContainText(
			second.username,
		)
	} finally {
		hydration.resolve()
		await other.close()
	}
})

test('canceling a reload after sign-out in another tab leaves apps closed and lets the user reload', async ({
	page,
	login,
	seedE2eUser,
}) => {
	const owner = await seedE2eUser({
		username: 'apps-reload-' + randomUUID().slice(0, 8),
	})
	await login({ ...owner, mode: 'login' })
	const frames = await openActiveAndHiddenApps(page, owner.username)
	const appUrl = page.url()
	await page.evaluate(() => {
		window.location.hash = 'agenda'
	})
	const other = await page.context().newPage()
	try {
		await other.goto('/account')
		await waitForClientHydration(other)
		await other.getByTestId('account-menu').click()
		await cancelNavigation(page, () =>
			other
				.getByTestId('org-switcher-logout')
				.filter({ visible: true })
				.click(),
		)
		const reload = page.getByRole('button', { name: 'Reload page' })
		await expect(reload).toBeVisible()
		expect(frames.every((frame) => frame.isDetached())).toBe(true)
		await expect(page.locator('iframe[data-workspace-app-frame]')).toHaveCount(
			0,
		)
		// Visiting the fragment alone would leave the signed-out document in place.
		await Promise.all([
			page.waitForRequest(
				(request) => request.isNavigationRequest() && request.url() === appUrl,
			),
			reload.click(),
		])
		await page.waitForURL(/\/login(?:\?|$)/, { waitUntil: 'commit' })
	} finally {
		await other.close()
	}
})

test('a password reset in another tab closes the previous account’s active and hidden apps', async ({
	page,
	login,
	seedE2eUser,
}) => {
	const first = await seedE2eUser()
	const second = await seedE2eUser()
	await login({ ...first, mode: 'login' })
	const frames = await openActiveAndHiddenApps(page, first.username)
	const other = await page.context().newPage()
	try {
		await openPasswordResetLink(other, second.email)
		expect(frames.every((frame) => !frame.isDetached())).toBe(true)
		await other.getByLabel('New password').fill('new-test-password')
		// Let the apps tab receive the account change and announce it again
		// before the reset tab can finish its redirect.
		const landing = createRequestGate()
		await other.route('**/account', async (route) => {
			await landing.promise
			await route.continue()
		})
		try {
			await Promise.all([
				page.waitForEvent(
					'framenavigated',
					(frame) => frame === page.mainFrame(),
				),
				other
					.getByRole('button', { name: 'Update password' })
					.click({ noWaitAfter: true }),
			])
			await waitForClientHydration(page)
			expect(frames.every((frame) => frame.isDetached())).toBe(true)
		} finally {
			landing.resolve()
		}
		await expect(other).toHaveURL(/\/account$/)
		await expect(other.getByTestId('account-username')).toContainText(
			second.username,
		)
	} finally {
		await other.close()
	}
})

test('signing out in another tab closes both active and hidden apps before the next account signs in', async ({
	page,
	login,
	seedE2eUser,
}) => {
	const id = randomUUID().slice(0, 8)
	const first = await seedE2eUser({ username: 'apps-a-' + id })
	const second = await seedE2eUser({ username: 'apps-b-' + id })
	await login({ ...first, mode: 'login' })
	await page.setViewportSize({ width: 390, height: 780 })
	const frames = await openActiveAndHiddenApps(page, first.username)
	const other = await page.context().newPage()
	try {
		await other.goto('/account')
		await waitForClientHydration(other)
		await other.getByTestId('account-menu').click()
		await other
			.getByTestId('org-switcher-logout')
			.filter({ visible: true })
			.click()
		await other.waitForURL(/\/login(?:\?|$)/, { waitUntil: 'commit' })
		await expect
			.poll(() => frames.every((frame) => frame.isDetached()))
			.toBe(true)
		await page.waitForURL(/\/login(?:\?|$)/, { waitUntil: 'commit' })
		const response = await other.request.post('/auth', {
			data: { email: second.email, password: second.password, mode: 'login' },
		})
		expect(response.ok(), await response.text()).toBe(true)
		await expect(page.locator('iframe[src*="__kody_embed"]')).toHaveCount(0)
		await page.goto('/account')
		await expect(page.getByTestId('account-username')).toContainText(
			second.username,
		)
	} finally {
		await other.close()
	}
})

test('reordering pinned apps keeps their launch preferences', async ({
	page,
	login,
	seedE2eUser,
}) => {
	const user = await seedE2eUser({
		username: 'apps-' + randomUUID().slice(0, 8),
	})
	await login({ ...user, mode: 'login' })
	const grid = await hostedApps(page, user.username)
	const rail = page.getByRole('navigation', { name: 'Workspace sections' })
	await rail.getByRole('link', { name: 'Apps', exact: true }).click()
	const openOptions = async (app: string) => {
		const name = 'Options for ' + app
		await grid.getByRole('button', { name }).click()
		return page.getByRole('menu', { name })
	}
	for (const app of ['Notes', 'Calendar']) {
		const menu = await openOptions(app)
		await menu.getByRole('menuitem', { name: 'Pin', exact: true }).click()
	}
	const notes = await openOptions('Notes')
	await notes
		.getByRole('menuitemcheckbox', { name: 'Always open in browser' })
		.click()
	const pins = rail.getByRole('group', { name: 'Pinned' }).getByRole('link')
	await expect(pins).toHaveCount(2)
	await expect(pins.first()).toHaveAccessibleName('Notes')
	await pins.first().press('Alt+ArrowDown')
	await expect(pins.first()).toHaveAccessibleName('Calendar')
	await pins.first().click()
	await expect(page).toHaveURL(/\/apps\?app=calendar$/)
	await expect(
		page.frameLocator('iframe:visible').getByLabel('Draft'),
	).toBeVisible()
	const [tab] = await Promise.all([
		page.waitForEvent('popup'),
		pins.last().click(),
	])
	await expect(tab).toHaveURL('/@' + user.username + '/packages/notes/open')
	await tab.close()
	await expect(page).toHaveURL(/\/apps\?app=calendar$/)
})

test('approving an app in the browser once keeps the default in Kody', async ({
	page,
	login,
	seedE2eUser,
}) => {
	const user = await seedE2eUser({
		username: 'apps-' + randomUUID().slice(0, 8),
	})
	await login({ ...user, mode: 'login' })
	const grid = await hostedApps(page, user.username)
	const main = page.locator('main#main')
	await page.route(
		/\/packages\/notes\/open\?__kody_embed=1$/,
		(route) =>
			route.fulfill({
				contentType: 'text/html',
				body: '<body data-kody-launch="approval"></body>',
			}),
		{ times: 1 },
	)
	await page
		.getByRole('navigation', { name: 'Workspace sections' })
		.getByRole('link', { name: 'Apps', exact: true })
		.click()
	const notes = grid.getByRole('link', { name: 'Notes' })
	await notes.click()
	await expect(main.getByText(/approve access/)).toBeVisible()
	const [tab] = await Promise.all([
		page.waitForEvent('popup'),
		main.getByRole('link', { name: 'Open in browser' }).click(),
	])
	await expect(tab.getByRole('heading', { name: 'Notes' })).toBeVisible()
	await tab.close()
	await page.getByRole('button', { name: 'Dismiss notification' }).click()
	await main.getByRole('button', { name: 'Reload app' }).click()
	const draft = main.frameLocator('iframe:visible').getByLabel('Draft')
	await draft.fill('Here in Kody')
	await main.getByRole('button', { name: 'Back to Apps' }).click()
	await grid.getByRole('button', { name: 'Options for Notes' }).click()
	await expect(
		page.getByRole('menuitemcheckbox', { name: 'Always open in browser' }),
	).not.toBeChecked()
	const [secondTab] = await Promise.all([
		page.waitForEvent('popup'),
		page
			.getByRole('menuitem', { name: 'Open in browser', exact: true })
			.click(),
	])
	await secondTab.close()
	await expect(page.getByRole('menu')).toBeHidden()
	await expect(
		page.getByRole('button', { name: 'Always', exact: true }),
	).toHaveCount(0)
	await notes.click()
	await expect(draft).toHaveValue('Here in Kody')
})

// Run the shipped script with the two Android bridge shapes. Only WebView's
// message listener supports main-frame checks. Both can open a browser.
async function installPhoneShell(
	page: Page,
	mode: 'ios' | 'android' | 'legacy',
) {
	const script = await readFile('packages/mobile/www/kody-mobile.js', 'utf8')
	const platform = mode === 'ios' ? 'ios' : 'android'
	await page.addInitScript({
		content: `
			window.Capacitor = {
				addListener() {},
				async nativePromise(plugin, method, options) {
					if (plugin === 'KodyShell' && method === 'openAppInBrowser')
						document.body.dataset.opened = options.path
				},
			}
			window.androidBridge = ${mode === 'android' ? '{ postMessage() {}, addEventListener() {} }' : '{ postMessage() {} }'}
			${script.replace('const app = __KODY_APP__', `const app = { platform: '${platform}', origin: location.origin }`)}
		`,
	})
}

test.describe('on a phone', () => {
	test.use({
		userAgent: 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile KodyMobile/0',
		viewport: { width: 390, height: 780 },
		hasTouch: true,
	})
	for (const [mode, title] of [
		[
			'ios',
			'Apps opens full screen and hands the normal link to the phone browser',
		],
		[
			'android',
			'Android can open an app in Kody or the browser with the message listener',
		],
		[
			'legacy',
			'Android opens hosted apps in the browser with the legacy bridge',
		],
	] as const) {
		test(title, async ({ page, login, seedE2eUser }) => {
			const user = await seedE2eUser({
				username: 'phone-' + randomUUID().slice(0, 8),
			})
			await installPhoneShell(page, mode)
			await login({ ...user, mode: 'login' })
			const grid = await hostedApps(page, user.username, true)
			const tabs = page.getByRole('navigation', { name: 'App', exact: true })
			const tiles = page.getByRole('navigation', {
				name: 'Organizations',
				exact: true,
			})
			const apps = tabs.getByRole('link', { name: 'Apps' })
			await apps.click()
			await expect(apps).toHaveAttribute('aria-current', 'page')
			await expect(tiles).toBeVisible()
			await grid.getByRole('link', { name: 'Calendar' }).click()
			const frame = page.locator('iframe[data-workspace-app-frame]')
			if (mode !== 'legacy') {
				await expect(tabs).toBeHidden()
				await expect(tiles).toBeHidden()
				await expect(frame).toBeVisible()
				// Classic scrollbars reserve part of the viewport on Linux.
				const pageWidth = await page.evaluate(() => document.body.clientWidth)
				await expect(frame).toHaveCSS('width', `${pageWidth}px`)
				await page.getByRole('link', { name: 'Open in browser' }).click()
				await expect(
					page.getByText(
						'Always open Calendar in your browser on this device?',
					),
				).toBeVisible()
			}
			await expect(page.locator('body')).toHaveAttribute(
				'data-opened',
				'/@' + user.username + '/packages/calendar/open',
			)
			if (mode === 'legacy') {
				await expect(frame).toHaveCount(0)
				await expect(page.getByText('Always', { exact: true })).toHaveCount(0)
			} else {
				await page.evaluate(() =>
					window.dispatchEvent(new Event('kody:back', { cancelable: true })),
				)
			}
			await expect(grid).toBeVisible()
			await expect(tabs).toBeVisible()
			await expect(tiles).toBeVisible()
			await grid.getByRole('link', { name: 'Notes (team)' }).click()
			if (mode !== 'legacy') {
				await expect(frame.filter({ visible: true })).toHaveAttribute(
					'title',
					'Notes (team)',
				)
				await page.getByRole('link', { name: 'Open in browser' }).click()
				await expect(
					page.getByText(
						'Always open Notes (team) in your browser on this device?',
					),
				).toBeVisible()
			}
			await expect(page.locator('body')).toHaveAttribute(
				'data-opened',
				'/@' + user.username + '/packages/notes%40team/open',
			)
		})
	}
})
