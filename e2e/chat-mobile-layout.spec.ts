import { randomUUID } from 'node:crypto'
import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import {
	expect,
	test,
	waitForClientHydration,
	type Page,
} from './playwright-utils.ts'

test.use({
	viewport: { width: 410, height: 757 },
	deviceScaleFactor: 2.1875,
	isMobile: true,
	hasTouch: true,
})

async function openRoom(page: Page, username: string) {
	await page.goto(`/@${username}/-/chat`)
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Turn on Kody Chat' }).click()
	await page.getByRole('button', { name: 'Create room', exact: true }).click()
	const dialog = page.getByRole('dialog')
	await dialog.getByLabel('Room name').fill('Mobile layout')
	await dialog.getByRole('button', { name: 'Create room' }).click()

	const message = page.getByRole('textbox', { name: 'Message', exact: true })
	const composerBottom = () =>
		message.evaluate(
			(field) => field.closest('form')!.getBoundingClientRect().bottom,
		)
	await expect.poll(composerBottom).toBe(757)
	// A mouse gets smaller composer controls. Touch keeps the 44px target.
	const targets = await message
		.locator('..')
		.getByRole('button')
		.evaluateAll((nodes) =>
			nodes.map((node) => {
				const rect = node.getBoundingClientRect()
				return Math.min(rect.width, rect.height)
			}),
		)
	expect(targets.length).toBeGreaterThan(0)
	for (const size of targets) expect(size).toBeGreaterThanOrEqual(44)
	return { message, composerBottom }
}

test('the room composer follows the visible bottom as the phone keyboard opens and closes', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'mobile-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	const { message, composerBottom } = await openRoom(page, username)

	// Headless Chromium has no on-screen keyboard. Drive the visible viewport
	// separately from the layout viewport, including a pan without a resize.
	const showViewport = (height: number, offsetTop = 0, scale = 1) =>
		page.evaluate(
			({ height, offsetTop, scale }) => {
				const viewport = window.visualViewport!
				const event = viewport.height === height ? 'scroll' : 'resize'
				Object.defineProperties(viewport, {
					height: { configurable: true, value: height },
					offsetTop: { configurable: true, value: offsetTop },
					scale: { configurable: true, value: scale },
				})
				viewport.dispatchEvent(new Event(event))
			},
			{ height, offsetTop, scale },
		)

	await message.tap()
	await message.fill('Ready to send')
	await showViewport(538)
	await expect.poll(composerBottom).toBe(538)
	await showViewport(538, 64)
	await expect.poll(composerBottom).toBe(602)

	// The layout viewport can shrink as well, or trail the visible height.
	// Focusing the field must not let the page scroll past the composer.
	await showViewport(538)
	await page.setViewportSize({ width: 410, height: 474 })
	await page.evaluate(() => {
		document.body.style.minHeight = '757px'
		window.scrollTo({ top: 64, behavior: 'instant' })
	})
	expect(await page.evaluate(() => window.scrollY)).toBe(64)
	await expect.poll(composerBottom).toBe(538)
	await message.blur()
	await page.setViewportSize({ width: 410, height: 693 })
	await showViewport(757)
	await expect.poll(composerBottom).toBe(757)

	await page.setViewportSize({ width: 410, height: 757 })
	await showViewport(378.5, 0, 2)
	await expect.poll(composerBottom).toBe(757)
	await showViewport(757)
	await page.getByRole('button', { name: 'Send message' }).tap()
	await expect(page.getByRole('log')).toContainText('Ready to send')
	await expect.poll(composerBottom).toBe(757)
	await page.getByRole('button', { name: 'Message actions' }).tap()
	await page.getByRole('button', { name: /Start a thread on/ }).tap()
	const thread = page.getByRole('dialog', { name: 'Thread' })
	const reply = thread.getByRole('textbox', { name: 'Reply in thread' })
	await reply.tap()
	const replyBottom = () =>
		reply.evaluate(
			(field) => field.closest('form')!.getBoundingClientRect().bottom,
		)
	await showViewport(480)
	await expect.poll(replyBottom).toBe(480)
	await showViewport(480, 64)
	await expect.poll(replyBottom).toBe(544)
	await reply.fill('Draft @' + username.slice(0, 5))
	await expect(thread.getByRole('listbox')).toBeVisible()
	await reply.press('Escape')
	await expect(thread.getByRole('listbox')).toBeHidden()
	await expect(reply).toHaveValue('Draft @' + username.slice(0, 5))
	await showViewport(757)
	await expect.poll(replyBottom).toBe(757)
})

test('the guest banner stays above a multiline draft on a short phone', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'guest-' + randomUUID().slice(0, 8)
	const guest = await seedE2eUser({
		username,
		email: username + '@guest.kody.invalid',
	})
	const id = seedStableUserIdFromEmail(guest.email)
	const expires = new Date(Date.now() + 86_400_000).toISOString()
	const deleteAt = new Date(Date.now() + 8 * 86_400_000).toISOString()
	executeE2eD1Command(`
		UPDATE users SET guest_expires_at = '${expires}' WHERE stable_user_id = '${id}';
		INSERT INTO guest_accounts (person_id, personal_org_id, claim_code, guest_slug, expires_at, delete_at, created_at)
		VALUES ('${id}', '${id}', '${randomUUID()}', '${username}', '${expires}', '${deleteAt}', CURRENT_TIMESTAMP);
	`)
	await login({ ...guest, mode: 'login' })
	const { message, composerBottom } = await openRoom(page, username)
	const banner = page.getByRole('region', { name: 'Guest account' })
	await expect(banner).toBeInViewport({ ratio: 0.99 })
	const initial = await banner.boundingBox()
	await message.tap()
	await page.setViewportSize({ width: 410, height: 538 })
	await message.fill('Line one\nLine two\nLine three\nLine four')
	await expect.poll(composerBottom).toBe(538)
	await expect(banner).toBeInViewport({ ratio: 0.99 })
	expect(await banner.boundingBox()).toMatchObject({
		width: 410,
		height: initial!.height,
	})
	await expect(
		page.getByRole('button', { name: 'Send message' }),
	).toBeInViewport({ ratio: 0.99 })
})
