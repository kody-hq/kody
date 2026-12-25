import { randomUUID } from 'node:crypto'
import { executeE2eD1Command } from './d1-utils.ts'
import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('a Mac receives a live DM and opens the exact message from a foreground alert', async ({
	page,
	login,
	seedE2eUser,
	baseURL,
	browser,
}) => {
	test.setTimeout(120_000)
	const id = randomUUID().slice(0, 8)
	async function account(username: string) {
		const user = await seedE2eUser({
			username,
			email: username + '@example.com',
		})
		executeE2eD1Command(
			`UPDATE users SET experiments_opt_in=1 WHERE stable_user_id='${seedStableUserIdFromEmail(user.email)}'`,
		)
		return user
	}
	const owner = await account('mac-' + id)
	const peer = await account('sender-' + id)
	await page.setExtraHTTPHeaders({
		'x-kody-client': 'desktop',
		'x-kody-client-platform': 'darwin/arm64',
	})
	await page.addInitScript(() => {
		Object.defineProperty(window, 'kodyDesktop', {
			value: {
				version: 1,
				navigation: { getState: async () => null, onChange: () => () => {} },
				alerts: {
					badge: async (_person: string, count: number) => {
						document.documentElement.dataset.badge = String(count)
					},
					show: async (item: { url: string; sound: boolean }) => {
						document.documentElement.dataset.alertUrl = item.url
						document.documentElement.dataset.sound = String(item.sound)
						return 'foreground'
					},
				},
			},
		})
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/account/notifications')
	await waitForClientHydration(page)
	const enabled = page.getByRole('switch', {
		name: 'Notifications on this Mac',
	})
	await expect(enabled).not.toBeChecked()
	const socket = page.waitForEvent('websocket', (ws) =>
		ws.url().includes('/desktop-alerts'),
	)
	await enabled.click()
	const stream = await socket
	await page
		.getByRole('switch', { name: 'Play a sound in Notification Center' })
		.click()
	await expect(
		page.getByRole('switch', { name: 'Play a sound in Notification Center' }),
	).not.toBeChecked()
	expect(stream.isClosed()).toBe(false)
	const other = await browser.newContext({ baseURL })
	try {
		const result = await other.request.post('/auth', {
			data: { email: peer.email, password: peer.password, mode: 'login' },
		})
		expect(result.ok()).toBe(true)
		const sender = await other.newPage()
		await sender.goto('/@' + peer.username + '/-/chat')
		await waitForClientHydration(sender)
		await sender
			.getByRole('button', { name: 'New direct message' })
			.first()
			.click()
		const dialog = sender.getByRole('dialog')
		await dialog.getByLabel('Username').fill(owner.username)
		await dialog.getByRole('button', { name: 'Start conversation' }).click()
		const message = sender.getByRole('textbox', {
			name: 'Message',
			exact: true,
		})
		await message.fill('Meet on the ferry')
		await message.press('Enter')
		await expect(
			sender.getByRole('log').getByText('Meet on the ferry'),
		).toBeVisible()
		const sent = sender
			.locator('article[id^="chat-message-"]')
			.filter({ hasText: 'Meet on the ferry' })
		await expect(sent).toBeVisible()
		const sequence = (await sent.getAttribute('id'))!.slice(
			'chat-message-'.length,
		)
		await page.bringToFront()
		const html = page.locator('html')
		await expect(html).toHaveAttribute(
			'data-alert-url',
			new RegExp(`focus=message-${sequence}&authuser=`),
			{ timeout: 20000 },
		)
		await expect(html).toHaveAttribute('data-sound', 'false')
		await expect(html).toHaveAttribute('data-badge', /^[1-9]/)
		await page.getByText('There’s a new message for you.').click()
		await expect(page).toHaveURL(
			(url) => url.searchParams.get('focus') === 'message-' + sequence,
		)
		await expect(
			page.getByRole('log').getByText('Meet on the ferry'),
		).toBeVisible()
	} finally {
		await other.close()
	}
})
