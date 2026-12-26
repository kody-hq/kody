import { randomUUID } from 'node:crypto'
import { connectAppMcpClient } from '../tools/mcp-oauth-client.ts'
import { readApiResult } from '../tools/control-kody/mcp-tool-result.ts'
import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import {
	createRequestGate,
	expect,
	test,
	waitForClientHydration,
	type Page,
} from './playwright-utils.ts'

// Plays the phone: the app's user agent, and the bridge that
// packages/mobile/www/kody-mobile.js puts on the page.
test.use({
	userAgent:
		'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 KodyMobile/0',
	viewport: { width: 390, height: 780 },
	hasTouch: true,
})

async function openNotification(page: Page, url: string) {
	const focus = new URL(url).searchParams.get('focus')
	const handled = await page.evaluate(
		(url) =>
			!window.dispatchEvent(
				new CustomEvent('kody:open', { detail: { url }, cancelable: true }),
			),
		url,
	)
	expect(handled).toBe(true)
	await expect(page).toHaveURL(
		(actual) => actual.searchParams.get('focus') === focus,
	)
}

test('the phone app opens on chats, turns on notifications, follows a tapped one and forgets the phone at sign-out', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(120_000)
	const username = 'phone-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	const userId = seedStableUserIdFromEmail(owner.email)
	executeE2eD1Command(
		`UPDATE users SET experiments_opt_in=1 WHERE stable_user_id='${userId}'`,
	)
	const token = randomUUID().replaceAll('-', '').repeat(2)
	await page.addInitScript((token) => {
		const key = 'test-permission'
		Object.defineProperty(window, 'kodyMobile', {
			value: {
				version: 1,
				platform: 'ios',
				push: {
					permission: async () => localStorage.getItem(key) ?? 'prompt',
					register: async () => {
						localStorage.setItem(key, 'granted')
						return {
							app: 'codes.kody.mobile.beta',
							platform: 'ios',
							environment: 'sandbox',
							token,
							label: 'Test iPhone',
						}
					},
					openSettings: async () => {},
					setBadge: async (count: number) => {
						document.documentElement.dataset.badge = String(count)
					},
				},
			},
		})
	}, token)
	await login({ ...owner, mode: 'login' })
	await page.goto('/account/chat')
	await waitForClientHydration(page)
	const tabs = page.getByRole('navigation', { name: 'App' })
	await expect(tabs.getByRole('link', { name: 'Chats' })).toHaveAttribute(
		'aria-current',
		'page',
	)
	await expect(page.locator('html')).toHaveAttribute('data-badge', '0')

	await page.getByRole('button', { name: 'Turn on notifications' }).click()
	await expect(
		page.getByRole('region', { name: 'Turn on notifications' }),
	).toHaveCount(0)
	await page.goto('/account/notifications')
	const phones = page.getByTestId('notifications-phones')
	await expect(
		phones.getByRole('switch', { name: 'Notifications on Test iPhone' }),
	).toBeChecked()

	// An open conversation takes the whole screen. Its back arrow returns here.
	await page.goto(`/@${username}/-/chat`)
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create room', exact: true }).click()
	const dialog = page.getByRole('dialog')
	await dialog.getByLabel('Room name').fill('Field notes')
	await dialog.getByRole('button', { name: 'Create room' }).click()
	await expect(page).toHaveURL(/\?room=/)
	await page.getByRole('button', { name: /Notifications: / }).click()
	await page.getByRole('menuitem', { name: 'Device notifications…' }).click()
	await expect(
		dialog.getByRole('switch', { name: 'Notifications on Test iPhone' }),
	).toBeChecked()
	const other = dialog.getByRole('switch', { name: 'Other messages' })
	await expect(other).toBeChecked()
	await other.click()
	await expect(other).not.toBeChecked()
	await dialog.getByRole('button', { name: 'Done' }).click()
	const room = page.url()
	const message = page.getByRole('textbox', { name: 'Message', exact: true })
	await message.fill('Packed and ready')
	// Enter is a new line on a touch keyboard.
	await page.getByRole('button', { name: 'Send message' }).click()
	const sent = page.getByRole('article').filter({ hasText: 'Packed and ready' })
	await expect(sent).toBeVisible()
	const id = await sent.getAttribute('id')
	await expect(tabs).toBeHidden()
	await message.fill('Half a thought')
	await page.getByRole('button', { name: 'Show conversations' }).click()
	await expect(page).toHaveURL(/\/account\/chat$/)
	await expect(tabs).toBeVisible()
	const row = page.getByRole('link', { name: /Field notes/ })
	await expect(row).toContainText('Packed and ready')

	const receive = async (id: string, url: string, body: string) =>
		page.evaluate(
			(detail) => {
				window.dispatchEvent(new CustomEvent('kody:notification', { detail }))
			},
			{ id, url, body, title: 'Kody' },
		)
	await receive('wrong', '/account?authuser=another', 'Private alert')
	await expect(page.getByText('Private alert')).toHaveCount(0)
	await receive(
		'account',
		'/account/notifications?authuser=' + userId,
		'Account updated',
	)
	await expect(
		page.getByTestId('toast').filter({ hasText: 'Account updated' }),
	).toBeVisible()
	const alertUrl =
		room + '&focus=' + id!.replace('chat-', '') + '&authuser=' + userId
	await receive('chat', alertUrl, 'A new message')
	const banner = page.getByTestId('toast').filter({ hasText: 'A new message' })
	await expect(banner).toBeVisible()
	await banner.getByRole('button', { name: 'Reply' }).tap()
	const quick = page.getByRole('dialog', { name: 'Quick reply' })
	await expect(quick).toContainText('Packed and ready')
	await quick.getByRole('textbox').fill('From a toast')
	await quick.getByRole('button', { name: 'Send' }).tap()
	await expect(quick).toBeHidden()
	await expect(row).toContainText('From a toast')
	await receive('chat', alertUrl, 'A new message')
	await expect(banner).toHaveCount(0)
	await page.getByRole('button', { name: 'Recent alerts' }).tap()
	const recent = page.getByRole('dialog', { name: 'Recent alerts' })
	await expect(recent).toContainText('Account updated')
	await recent.getByRole('button', { name: 'Clear all' }).tap()
	await expect(recent).not.toContainText('Account updated')
	await recent.getByRole('button', { name: 'Done' }).tap()
	await page.getByRole('button', { name: 'Manage Field notes' }).tap()
	await page.getByRole('menuitem', { name: 'Mute conversation' }).tap()
	await expect(row).toContainText('From a toast')
	// Unfinished posts survive the trip to the list and back.
	await row.click()
	await expect(message).toHaveValue('Half a thought')

	// The draft can return before history loads. A notification for a message
	// outside the loaded history opens the Earlier message dialog instead.
	const target = page.locator('#' + id)
	await expect(target).toBeVisible()
	await openNotification(page, alertUrl)
	await expect(target).toBeFocused()
	await receive('visible', alertUrl, 'Already visible')
	await expect(page.getByText('Already visible')).toHaveCount(0)
	const quickMessage = page
		.getByRole('article')
		.filter({ hasText: 'From a toast' })
	await quickMessage.getByRole('button', { name: 'Message actions' }).tap()
	await quickMessage
		.getByRole('button', { name: 'Delete message', exact: true })
		.tap()
	await page
		.getByRole('alertdialog')
		.getByRole('button', { name: 'Delete message' })
		.tap()
	await expect(page.getByText('Message deleted', { exact: true })).toBeVisible()

	await page.goto('/pricing')
	await expect(
		page.getByRole('heading', { name: /available in the app/ }),
	).toBeVisible()

	// Leave first: a request still running on /pricing would come back signed out
	// and reload that page, cancelling the visit to /login.
	await page.goto('about:blank')
	await page.context().clearCookies()
	await page.goto('/login')
	await waitForClientHydration(page)
	await expect
		.poll(() => page.evaluate(() => localStorage.getItem('kody-app-push')))
		.toBeNull()
})

async function createPhoneRoom(page: Page, username: string) {
	await page.goto(`/@${username}/-/chat`)
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Turn on Kody Chat' }).click()
	await page.getByRole('button', { name: 'Create room', exact: true }).click()
	const dialog = page.getByRole('dialog')
	await dialog.getByLabel('Room name').fill('Trail planning')
	await dialog.getByRole('button', { name: 'Create room' }).click()
	await expect(page).toHaveURL(/\?room=/)
	return new URL(page.url()).searchParams.get('room')!
}

test('a phone notification opens the right message before room history catches up', async ({
	page,
	baseURL,
	seedE2eUser,
	login,
}) => {
	const username = 'reader-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	// Deliver the notification before the room receives the same message.
	const history = createRequestGate()
	const text = 'Meet at the south gate'
	await page.routeWebSocket('**/chat-session/**', async (socket) => {
		await history.promise
		socket.connectToServer()
	})
	try {
		const room_id = await createPhoneRoom(page, username)
		await using sender = await connectAppMcpClient(baseURL!, owner, {
			clientName: 'Guide',
		})
		const post = async (operationId: string, params: Record<string, string>) =>
			readApiResult(
				await sender.client.callTool({
					name: 'api',
					arguments: { operationId, params: { room_id, ...params } },
				}),
			)
		await post('chatJoin', { name: 'Guide' })
		const { event } = (await post('chatSend', { text })) as {
			event: { sequence: number }
		}
		const focus = 'message-' + event.sequence
		const target = page.locator('#chat-' + focus)
		await expect(target).toHaveCount(0)
		await openNotification(
			page,
			`${page.url()}&focus=${focus}&authuser=${seedStableUserIdFromEmail(owner.email)}`,
		)
		const earlier = page.getByRole('dialog', { name: 'Earlier message' })
		await expect(earlier.getByRole('article')).toContainText(text)
		await expect(earlier.and(page.locator(':focus-within'))).toBeVisible()
		await expect(target).toHaveCount(0)
		await earlier.getByRole('button', { name: 'Close', exact: true }).tap()
	} finally {
		history.resolve()
	}
	await expect(
		page.getByRole('log', { name: 'Conversation history' }),
	).toContainText(text)
})

test('returning from the phone inbox checks a saved mention before offering a replacement', async ({
	page,
	baseURL,
	seedE2eUser,
	login,
}) => {
	const username = 'writer-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	let resume!: () => void
	const gate = new Promise<void>((resolve) => {
		resume = resolve
	})
	let returning = false
	await page.routeWebSocket('**/chat-session/**', async (socket) => {
		if (returning) await gate
		socket.connectToServer()
	})
	await login({ ...owner, mode: 'login' })
	const room_id = await createPhoneRoom(page, username)
	await using guide = await connectAppMcpClient(baseURL!, owner, {
		clientName: 'Maps',
	})
	const join = async (name: string) =>
		readApiResult(
			await guide.client.callTool({
				name: 'api',
				arguments: { operationId: 'chatJoin', params: { room_id, name } },
			}),
		)
	await join('Finch')
	const box = page.getByRole('textbox', { name: 'Message', exact: true })
	await page.getByRole('button', { name: 'Mention @finch' }).tap()
	await expect(box).toHaveValue('@finch ')
	await page.getByRole('button', { name: 'Show conversations' }).tap()
	await expect(page).toHaveURL(/\/account\/chat$/)
	await join('Field Finch')

	// A quick return can reuse the room page from before Finch joined.
	// Hold the socket and replay until we've checked the restored draft.
	returning = true
	await page.route('**/_serverFn/**', async (route) => {
		if (route.request().url().includes('after')) await gate
		await route.fallback()
	})
	try {
		await page.getByRole('link', { name: /Trail planning/ }).tap()
		await expect(box).toHaveValue('@finch ')
		await expect(
			page.getByRole('button', { name: 'Send message' }),
		).toBeDisabled()
		await expect(page.getByText('Checking @finch…')).toBeVisible()
		await expect(
			page.getByRole('button', { name: 'Choose again' }),
		).toBeHidden()
	} finally {
		resume()
	}
	await page.getByRole('button', { name: 'Choose again' }).tap()
	await expect(
		page.getByRole('option', { selected: true }),
	).toHaveAccessibleName(/^Field Finch · Agent · @field-finch/)
	await box.press('Enter')
	await expect(box).toHaveValue('@field-finch ')
})
