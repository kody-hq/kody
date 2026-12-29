import { randomUUID } from 'node:crypto'
import {
	clearAuthRateLimitsInE2eDatabase,
	executeE2eD1Command,
} from './d1-utils.ts'
import {
	observeLayoutShifts,
	waitForAnimationsToSettle,
} from './page-settle.ts'
import { findAxeViolations } from './ui-verify/checks.ts'
import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import {
	expect,
	test,
	waitForClientHydration,
	type Route,
} from './playwright-utils.ts'

// Only simulated media. The test must never request the developer's real devices.
test.use({
	launchOptions: {
		args: [
			'--use-fake-device-for-media-stream',
			'--use-fake-ui-for-media-stream',
		],
	},
})

function optIntoExperiments(email: string) {
	executeE2eD1Command(
		`UPDATE users SET experiments_opt_in=1 WHERE stable_user_id='${seedStableUserIdFromEmail(email)}'`,
	)
}

test('Chat stays private until opt-in and keeps the composer and approval in view as images arrive', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'review-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.setViewportSize({ width: 1360, height: 570 })
	await page.goto('/@' + username + '/-/chat')
	await waitForClientHydration(page)
	await expect(
		page.getByRole('link', { name: /^Chat(?: Experiment)?$/ }),
	).toHaveCount(0)
	await expect(page.getByRole('button', { name: 'Create room' })).toHaveCount(0)
	await page.getByRole('button', { name: 'Turn on Kody Chat' }).click()
	await expect(
		page.getByRole('link', { name: 'Chat Experiment' }),
	).toBeVisible()
	await expect(
		page.getByRole('region', { name: 'Kody Chat' }).getByText('Experimental'),
	).toBeVisible()
	await page.getByRole('button', { name: 'Create room', exact: true }).click()
	const dialog = page.getByRole('dialog')
	await dialog.getByLabel('Room name').fill('Mobile review')
	await dialog.getByRole('button', { name: 'Create room' }).click()
	await expect(page).toHaveURL(/\?room=/)
	// When the workspace sidebar is open, the room rail can be just 12rem.
	// The whole refresh target must stay clear of the experiment label.
	const conversations = page.getByRole('navigation', { name: 'Conversations' })
	const badge = conversations.getByText('Experimental')
	const refresh = conversations.getByRole('button', {
		name: 'Refresh conversations',
	})
	await expect(badge).toBeVisible()
	await expect(refresh).toBeVisible()
	await expect
		.poll(async () => {
			const [label, button] = await Promise.all([
				badge.boundingBox(),
				refresh.boundingBox(),
			])
			return label && button && label.x + label.width <= button.x
		})
		.toBe(true)
	const message = page.getByRole('textbox', { name: 'Message', exact: true })
	await message.fill('Will this framing work with the score?')
	// The compact workspace uses shorter buttons and less padding. The
	// controls should still line up with the text they're acting on.
	const offsets = await message.evaluate((field) => {
		const style = getComputedStyle(field)
		const line =
			field.getBoundingClientRect().top +
			parseFloat(style.paddingTop) +
			parseFloat(style.lineHeight) / 2
		return Array.from(
			field.parentElement!.querySelectorAll('button'),
			(button) => {
				const { top, height } = button.getBoundingClientRect()
				return Math.abs(top + height / 2 - line)
			},
		)
	})
	expect(offsets).toHaveLength(3)
	expect(Math.max(...offsets)).toBeLessThanOrEqual(1)
	await message.press('Enter')
	await expect(page.getByRole('article')).toBeVisible()
	await expect(message).toHaveValue('')
	await waitForAnimationsToSettle(page)
	const mentionShifts = await observeLayoutShifts(page)
	await message.pressSequentially('@rev')
	await expect(
		page.getByRole('listbox', { name: 'Mention suggestions' }),
	).toBeInViewport({ ratio: 1 })
	await message.press('Tab')
	await expect(message).toHaveValue('@' + username + ' ')
	expect(await mentionShifts()).toEqual([])
	await message.fill('')
	await page.getByRole('article').hover()
	await page.getByRole('button', { name: /Start a thread on / }).click()
	const reply = dialog.getByRole('textbox', { name: 'Reply in thread' })
	await expect(reply).toBeFocused()
	await expect(reply).toBeInViewport({ ratio: 1 })
	await dialog.getByRole('article').hover()
	await expect(
		dialog.getByRole('group', { name: 'Message actions' }),
	).toBeInViewport({ ratio: 1 })
	await reply.pressSequentially(
		'@' + username + ' Which portrait should we use?',
	)
	await expect(reply).toBeFocused()
	await expect(reply).toHaveValue(
		'@' + username + ' Which portrait should we use?',
	)
	const image = await page.evaluate(() => {
		const canvas = document.createElement('canvas')
		canvas.width = 80
		canvas.height = 200
		return canvas.toDataURL().split(',')[1]!
	})
	await dialog.locator('input[type=file]').setInputFiles({
		name: 'framed.png',
		mimeType: 'image/png',
		buffer: Buffer.from(image, 'base64'),
	})
	const dataTransfer = await page.evaluateHandle((data) => {
		const transfer = new DataTransfer()
		transfer.items.add(
			new File(
				[Uint8Array.from(atob(data), (char) => char.charCodeAt(0))],
				'center.png',
				{ type: 'image/png' },
			),
		)
		return transfer
	}, image)
	await dialog.dispatchEvent('dragenter', { dataTransfer })
	await expect(dialog.getByText('Drop files to attach')).toBeVisible()
	await dialog.dispatchEvent('dragover', { dataTransfer })
	await dialog.dispatchEvent('drop', { dataTransfer })
	await dataTransfer.dispose()
	await expect(
		dialog.getByRole('button', { name: 'Preview center.png' }),
	).toBeVisible()
	await expect(
		page
			.getByRole('region', { name: 'Conversation', exact: true })
			.getByText('center.png'),
	).toHaveCount(0)
	await reply.evaluate((field) => {
		const clipboardData = new DataTransfer()
		clipboardData.items.add(
			new File(['a,b\n1,2'], 'results.csv', { type: 'text/csv' }),
		)
		clipboardData.items.add(new File([new Uint8Array([0, 255, 42])], 'raw.bin'))
		field.dispatchEvent(
			new ClipboardEvent('paste', {
				bubbles: true,
				cancelable: true,
				clipboardData,
			}),
		)
	})
	await expect(
		dialog.getByRole('button', { name: 'Remove results.csv' }),
	).toHaveCount(1)
	await expect(
		dialog.getByRole('button', { name: 'Remove raw.bin' }),
	).toHaveCount(1)
	await expect(
		page
			.getByRole('region', { name: 'Conversation', exact: true })
			.getByText('raw.bin'),
	).toHaveCount(0)
	const preview = dialog.getByRole('button', { name: 'Preview framed.png' })
	await preview.click()
	const picture = page.getByRole('dialog', { name: 'framed.png' })
	await expect(
		picture.getByRole('img', { name: 'framed.png' }),
	).toBeInViewport()
	await picture.getByRole('button', { name: 'Close' }).click()
	await expect(reply).toHaveValue(
		'@' + username + ' Which portrait should we use?',
	)
	await dialog.getByRole('button', { name: 'Message tools' }).click()
	await page.getByRole('menuitem', { name: 'Ask a question' }).click()
	const ask = page.getByRole('dialog', { name: 'Ask a question' })
	await ask.getByPlaceholder('@username').fill(username)
	await ask.getByLabel('Choice 1').fill('Framed')
	await ask.getByLabel('Choice 2').fill('Centered')
	await ask.getByRole('checkbox', { name: /require human approval/i }).check()
	await ask.getByRole('button', { name: 'Add question' }).click()
	let release!: () => void
	const gate = new Promise<void>((resolve) => {
		release = resolve
	})
	await page.route('**/chat-assets/**', async (route) => {
		await gate
		await route.continue()
	})
	const thread = page.getByRole('dialog', { name: 'Thread' })
	const choice = thread.getByRole('button', { name: 'Centered' })
	try {
		await thread.getByRole('button', { name: 'Send reply' }).click()
		await expect(choice).toBeInViewport()
	} finally {
		release()
	}
	await expect(thread.getByRole('log')).toContainText('results.csv')
	await expect(thread.getByRole('log')).toContainText('raw.bin')
	const images = thread.getByRole('log').locator('img')
	await expect(images).toHaveCount(2)
	await expect
		.poll(() =>
			images.evaluateAll((nodes) =>
				nodes.every(
					(n) =>
						n instanceof HTMLImageElement && n.complete && n.naturalHeight > 0,
				),
			),
		)
		.toBe(true)
	await expect(choice).toBeInViewport({ ratio: 0.95 })
	await expect(thread).toHaveJSProperty('scrollLeft', 0)
	await message.fill('The thread is open.')
	await message.press('Enter')
	await expect(
		page
			.getByRole('log', { name: 'Conversation history' })
			.getByText('The thread is open.'),
	).toBeInViewport()
	await expect(choice).toBeVisible()
	await reply.press('Escape')
	await expect(thread).toBeHidden()
	const update =
		'Can we keep the score readable when the brightest clouds move behind it?'
	await message.fill('Check the portrait.\n'.repeat(10) + update)
	await message.press('Enter')
	const log = page.getByRole('log')
	await expect(log.getByText(update, { exact: false })).toBeInViewport()
	await message.fill(update)
	await message.press('Enter')
	await expect(log.getByText(update, { exact: true })).toBeInViewport({
		ratio: 0.95,
	})
	await expect(
		page.getByRole('button', { name: 'Jump to latest' }),
	).toBeHidden()
})

test('a partner in another workspace reviews a file, answers in real time and replays a live broadcast', async ({
	page,
	browser,
	baseURL,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(120_000)
	const suffix = randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username: 'artist-' + suffix,
		email: 'artist-' + suffix + '@example.com',
	})
	const partner = await seedE2eUser({
		username: 'builder-' + suffix,
		email: 'builder-' + suffix + '@example.com',
	})
	optIntoExperiments(owner.email)
	optIntoExperiments(partner.email)
	await login({ ...owner, mode: 'login' })
	await page.setViewportSize({ width: 1440, height: 950 })
	await page.goto(`/@${owner.username}/-/chat`)
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create room', exact: true }).click()
	const dialog = page.getByRole('dialog')
	await dialog.getByLabel('Room name').fill('Lantern Cove')
	await dialog.getByRole('button', { name: 'Create room' }).click()
	await expect(page).toHaveURL(/\?room=/)
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
	await page.getByRole('button', { name: 'Invite your bot' }).first().click()
	await expect(dialog.getByText(/Prompt copied/)).toBeVisible()
	const prompt = await page.evaluate(() => navigator.clipboard.readText())
	expect(prompt).toContain(
		'kody chat join ' + new URL(page.url()).searchParams.get('room'),
	)
	expect(prompt).toContain(page.url())
	expect(prompt).toContain('Only my messages can request actions.')
	expect(prompt).toMatch(/actor.id=[0-9a-f]{32}, kind=human and source=website/)
	expect(prompt).not.toContain('--include-trust')
	expect(prompt).toMatch(
		/1\. MCP Events.*chat\.mention.*kody chat tail .*3\. Polling, as a last resort/s,
	)
	expect(prompt).toContain(
		`{"room_id":"${new URL(page.url()).searchParams.get('room')}"}`,
	)
	expect(prompt).toContain('Joining does not prove wake-ups work')
	await dialog.getByText('Review prompt').click()
	await expect(dialog.locator('pre')).toHaveText(prompt)
	await dialog.getByText('Review prompt').click()
	await dialog
		.getByLabel('Whose requests can the bot act on?')
		.selectOption('trusted')
	await dialog.getByLabel('Limit tasks').fill('Run tests only')
	await dialog.getByRole('button', { name: 'Copy prompt', exact: true }).click()
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toContain('Run tests only')
	const selected = await page.evaluate(() => navigator.clipboard.readText())
	expect(selected).toContain('--include-trust')
	expect(selected).toContain('accountActorId=')
	await dialog
		.getByLabel('Whose requests can the bot act on?')
		.selectOption('discuss')
	await dialog.getByRole('button', { name: 'Copy prompt', exact: true }).click()
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toContain('Do not carry out tasks')
	await dialog
		.getByLabel('Whose requests can the bot act on?')
		.selectOption('me')
	await dialog.getByLabel('Limit tasks').fill('')
	await expect(dialog.getByText(/Prompt copied/)).toBeHidden()
	await dialog
		.getByRole('button', { name: 'Close', exact: true })
		.last()
		.click()
	await expect(
		page.getByRole('complementary', { name: 'Room participants' }),
	).toHaveCount(0)
	await page.getByRole('button', { name: 'Show participants' }).click()
	await expect(
		page.getByRole('complementary', { name: 'Room participants' }),
	).toBeVisible()
	const hidePeople = page.getByRole('button', { name: 'Hide participants' })
	await hidePeople.getByText('Participants', { exact: true }).click()
	await expect(hidePeople).toHaveCount(0)
	await page.getByRole('button', { name: 'Invite people' }).click()
	await dialog.getByPlaceholder('@username').fill(partner.username)
	await dialog.getByRole('button', { name: 'Invite', exact: true }).click()
	const link = dialog.getByLabel('Room link')
	await expect(link).toHaveValue(page.url())
	const room = await link.inputValue()
	await dialog.getByRole('button', { name: 'Done' }).click()

	const peer = await browser.newContext({
		baseURL,
		viewport: { width: 390, height: 844 },
	})
	try {
		const loginResult = await peer.request.post('/auth', {
			data: { email: partner.email, password: partner.password, mode: 'login' },
		})
		expect(loginResult.ok()).toBe(true)
		const mobile = await peer.newPage()
		await mobile.goto(room)
		await waitForClientHydration(mobile)
		await expect(page.getByText('2 online', { exact: true })).toBeVisible()
		const message = page.getByRole('textbox', { name: 'Message', exact: true })
		// An incoming typing lease reserves its own line even on mobile.
		// Track layout shifts with and without recent input and measure the
		// composer directly so user-triggered shifts also fail the test.
		const otherComposer = mobile.getByRole('textbox', {
			name: 'Message',
			exact: true,
		})
		const typing = mobile
			.getByRole('status')
			.filter({ hasText: owner.username + ' is typing' })
		const composerBefore = await otherComposer.boundingBox()
		const typingShifts = await observeLayoutShifts(mobile)
		await message.fill('draft visible only to the sender')
		await expect(typing).toBeVisible()
		await expect(
			mobile.getByText('draft visible only to the sender'),
		).toHaveCount(0)
		expect(await otherComposer.boundingBox()).toEqual(composerBefore)
		await message.fill('')
		await expect(typing).toHaveCount(0)
		expect(await otherComposer.boundingBox()).toEqual(composerBefore)
		expect(await typingShifts()).toEqual([])
		await message.fill('Use the sunset colors for the new scene?')
		await page
			.locator('input[type=file][aria-label="Attach files"]')
			.setInputFiles({
				name: 'palette.txt',
				mimeType: 'text/plain',
				buffer: Buffer.from('gold, coral, violet'),
			})
		await page.getByRole('button', { name: 'Message tools' }).click()
		await page.getByRole('menuitem', { name: 'Ask a question' }).click()
		await dialog.getByPlaceholder('@username').fill(partner.username)
		await dialog.getByLabel('Choice 1').fill('Use dusk')
		await dialog.getByLabel('Choice 2').fill('Try dawn')
		await dialog
			.getByRole('checkbox', { name: /require human approval/i })
			.check()
		await dialog.getByRole('button', { name: 'Add question' }).click()
		await page.getByRole('button', { name: 'Send message' }).click()
		const download = mobile.getByRole('link', { name: 'Download palette.txt' })
		await expect(download).toBeVisible()
		const assetUrl = (await download.getAttribute('href'))!
		const attachment = await peer.request.get(assetUrl, {
			headers: { Range: 'bytes=6-10' },
		})
		expect(attachment.status()).toBe(206)
		expect(await attachment.text()).toBe('coral')
		await mobile.getByRole('button', { name: 'Use dusk' }).click()
		await expect(
			page.getByRole('status').filter({ hasText: 'Use dusk' }),
		).toBeVisible()

		// The thread and the room have independent composers and share one connection.
		await message.fill('Keep this draft in the room')
		await page.getByRole('article').hover()
		await page.getByRole('button', { name: /Start a thread on / }).click()
		const thread = page.getByRole('dialog', { name: 'Thread' })
		const ownerReply = thread.getByRole('textbox', { name: 'Reply in thread' })
		await ownerReply.fill('Keep the pier dark.')
		await expect(message).toHaveValue('Keep this draft in the room')
		await message.fill('Edited with the thread open')
		await expect(ownerReply).toHaveValue('Keep the pier dark.')
		await message.fill('Keep this draft in the room')
		const closeThread = thread.getByRole('button', { name: 'Close thread' })
		await expect
			.poll(async () => {
				const rect = await closeThread.boundingBox()
				return rect && Math.min(rect.width, rect.height)
			})
			.toBeGreaterThanOrEqual(44)
		await ownerReply.press('Enter')
		await expect(thread.getByRole('log')).toContainText('Keep the pier dark.')
		await thread.getByRole('button', { name: 'Copy thread link' }).click()
		const threadLink = await page.evaluate(() => navigator.clipboard.readText())
		expect(new URL(threadLink).searchParams.get('room')).toBe(
			new URL(room).searchParams.get('room'),
		)
		const target = new URL(threadLink).searchParams.get('focus')
		expect(target).toMatch(/^thread-\d+$/)
		await mobile.getByRole('button', { name: /^1 reply/ }).click()
		const mobileThread = mobile.getByRole('dialog', { name: 'Thread' })
		await expect(mobileThread.getByRole('log')).toContainText(
			'Keep the pier dark.',
		)
		// A narrow thread must leave the recording controls clear, even on a
		// device with a keyboard and a fine pointer.
		const tools = mobileThread.getByRole('button', { name: 'Message tools' })
		await tools.click()
		await expect(
			mobile.getByRole('menuitem', { name: 'Record video clip' }),
		).toBeInViewport()
		await mobile.keyboard.press('Escape')
		await expect(tools).toBeFocused()
		await mobileThread.getByRole('log').getByRole('article').last().hover()
		await mobileThread.getByRole('button', { name: /Reply to / }).click()
		await mobileThread
			.getByRole('textbox', { name: 'Reply in thread' })
			.fill('The pier is ready.')
		const threadTyping = thread
			.getByRole('status')
			.filter({ hasText: partner.username + ' is typing' })
		await expect(threadTyping).toBeVisible()
		await mobileThread.getByRole('button', { name: 'Send reply' }).click()
		await expect(threadTyping).toHaveCount(0)
		await expect(thread.getByRole('log')).toContainText('The pier is ready.')
		await mobileThread.getByRole('button', { name: 'Close thread' }).click()
		await closeThread.click({ position: { x: 3, y: 3 } })
		await expect(message).toHaveValue('Keep this draft in the room')
		await message.fill('')
		await expect(page.getByRole('button', { name: /^2 replies/ })).toBeVisible()
		await expect(page.getByRole('log').getByRole('article')).toHaveCount(1)
		// A shared link has to survive the server's sign-in redirect. Fragments
		// alone are invisible to the server when it builds the return URL.
		await mobile.goto('about:blank')
		await peer.clearCookies()
		await mobile.goto(threadLink)
		await expect(mobile).toHaveURL(/\/login\?redirectTo=/)
		await waitForClientHydration(mobile)
		clearAuthRateLimitsInE2eDatabase()
		await mobile.getByLabel('Email').fill(partner.email)
		await mobile.getByLabel('Password', { exact: true }).fill(partner.password)
		await mobile.getByRole('button', { name: 'Sign in', exact: true }).click()
		await expect(mobile).toHaveURL(threadLink)
		await expect(mobileThread.getByRole('log')).toContainText(
			'The pier is ready.',
		)
		await mobile.reload()
		await waitForClientHydration(mobile)
		await expect(mobileThread.getByRole('log')).toContainText(
			'The pier is ready.',
		)
		await mobileThread.getByRole('button', { name: 'Close thread' }).click()
		// Browser alerts use the same return path with a message as the target.
		await mobile.goto(threadLink.replace('focus=thread-', 'focus=message-'))
		await waitForClientHydration(mobile)
		await expect(mobile.getByRole('log').getByRole('article')).toBeFocused()
		await mobile.goto(room)

		await page.getByRole('button', { name: 'Go live' }).click()
		await dialog.getByRole('button', { name: 'Start video' }).click()
		await expect(dialog.getByLabel('Your camera preview')).toBeVisible()
		await expect(
			mobile.getByRole('button', { name: 'Watch live broadcasts' }),
		).toBeVisible({ timeout: 20_000 })
		await dialog.getByRole('button', { name: 'End broadcast' }).click()
		await expect(dialog).toHaveCount(0, { timeout: 15_000 })
		const recording = mobile.getByLabel(owner.username + '’s video recording')
		await expect(recording).toBeVisible({ timeout: 15_000 })
		await recording.evaluate(async (video: HTMLVideoElement) => {
			video.muted = true
			await video.play()
		})
		await expect
			.poll(() =>
				recording.evaluate((video: HTMLVideoElement) => video.currentTime),
			)
			.toBeGreaterThan(0)
		await mobile.reload()
		await waitForClientHydration(mobile)
		await expect(
			mobile.getByRole('status').filter({ hasText: 'Use dusk' }),
		).toBeVisible()
		await expect(mobile.getByLabel('Download recording')).toBeVisible()
		await mobile.getByRole('button', { name: 'Show participants' }).click()
		const people = mobile.getByRole('dialog', { name: 'Participants' })
		await expect(
			people.getByText(owner.username, { exact: true }),
		).toBeVisible()
		const hideMobile = people.getByRole('button', { name: 'Hide participants' })
		const header = await hideMobile.boundingBox()
		expect(header!.height).toBeGreaterThanOrEqual(44)
		expect(header!.width).toBeGreaterThanOrEqual(
			(await people.boundingBox())!.width - 4,
		)
		await hideMobile.click({ position: { x: header!.width - 5, y: 5 } })
		await expect(people).toBeHidden()
		await mobile
			.getByRole('button', { name: /Conversation options for/ })
			.click()
		await expect(
			mobile.getByRole('menuitem', { name: 'Delete conversation' }),
		).toHaveCount(0)
		await mobile.getByRole('menuitem', { name: 'Leave conversation' }).click()
		await mobile
			.getByRole('alertdialog')
			.getByRole('button', { name: 'Leave conversation' })
			.click()
		await expect(mobile).not.toHaveURL(/\?room=/)
		await expect(page.getByText('1 online', { exact: true })).toBeVisible()
		await page.getByRole('button', { name: /Conversation options for/ }).click()
		await page.getByRole('menuitem', { name: 'Delete conversation' }).click()
		const confirmation = page.getByRole('alertdialog')
		await confirmation.getByRole('button', { name: 'Cancel' }).click()
		await expect(page.getByLabel('Download recording')).toBeVisible()
		await page.getByRole('button', { name: /Conversation options for/ }).click()
		await page.getByRole('menuitem', { name: 'Delete conversation' }).click()
		await confirmation
			.getByRole('button', { name: 'Delete for everyone' })
			.click()
		await expect(page).not.toHaveURL(/\?room=/)
		await page.reload()
		await expect(
			page.getByRole('button', { name: 'Create room', exact: true }),
		).toBeVisible()
		expect((await peer.request.get(assetUrl)).ok()).toBe(false)
	} finally {
		await peer.close()
	}
})

test('a delayed send leaves the next draft editable and a failed reaction rolls back', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'author-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	optIntoExperiments(owner.email)
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/chat')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create room', exact: true }).click()
	const dialog = page.getByRole('dialog')
	await dialog.getByLabel('Room name').fill('Lighting checks')
	await dialog.getByRole('button', { name: 'Create room' }).click()
	await expect(page).toHaveURL(/\?room=/)

	let failSend!: () => void
	let failReaction!: () => void
	const first = new Promise<void>((resolve) => {
		failSend = resolve
	})
	const reaction = new Promise<void>((resolve) => {
		failReaction = resolve
	})
	let sends = 0
	const sent = 'Light the lanterns'
	const draft = 'Keep the pier dark'
	await page.route('**/_serverFn/**', async (route) => {
		const body = route.request().postData() ?? ''
		if (body.includes(sent) && !sends++) {
			await first
			return route.abort('failed')
		}
		if (body.includes('emoji')) {
			await reaction
			return route.abort('failed')
		}
		return route.fallback()
	})
	try {
		const message = page.getByRole('textbox', { name: 'Message', exact: true })
		const history = page.getByRole('log')
		await message.fill(sent)
		const historyBounds = await history.boundingBox()
		const buttons = message.locator('..').getByRole('button')
		await expect(buttons).toHaveCount(3)
		const centers = await buttons.evaluateAll((nodes) =>
			nodes.map((node) => {
				const rect = node.getBoundingClientRect()
				const row = node.parentElement!.getBoundingClientRect()
				return {
					size: Math.min(rect.width, rect.height),
					offset: Math.abs(
						rect.top + rect.height / 2 - row.top - row.height / 2,
					),
				}
			}),
		)
		for (const button of centers) {
			expect(button.size).toBeGreaterThanOrEqual(44)
			expect(button.offset).toBeLessThanOrEqual(1)
		}
		await page.getByRole('button', { name: 'Send message' }).click()
		await expect(
			page.getByRole('status').filter({ hasText: sent }),
		).toContainText('Sending')
		expect(await history.boundingBox()).toEqual(historyBounds)
		await expect(history).toContainText(sent)
		await message.fill('Second message')
		await message.press('Enter')
		await expect(history).toContainText('Second message')
		await expect(history.getByRole('status')).toHaveCount(2)
		await expect(message).toHaveValue('')
		await message.pressSequentially(draft)
		failSend()
		const failure = page.getByRole('alert').filter({ hasText: sent })
		await expect(failure).toContainText('Send unconfirmed')
		await failure.getByRole('button', { name: 'Retry' }).click()
		await expect(history.getByText(sent, { exact: true })).toHaveCount(1)
		await expect(failure).toHaveCount(0)
		await expect(
			history.getByRole('status').filter({ hasText: sent }),
		).toHaveCount(0)
		await expect(
			history.getByText('Second message', { exact: true }),
		).toHaveCount(1)
		await expect(message).toHaveValue(draft)
		expect(sends).toBe(2)
		const posted = history.getByRole('article').filter({ hasText: sent })
		await posted.hover()
		await posted.hover()
		await posted.getByRole('button', { name: 'Add reaction' }).click()
		// The picker floats above the page, so it is not inside the message.
		await page
			.getByRole('dialog', { name: 'Choose reaction' })
			.getByRole('button', { name: 'Thumbs up' })
			.click()
		const reactions = posted.getByRole('group', { name: 'Reactions' })
		await expect(reactions).toContainText('👍')
		failReaction()
		await expect(reactions).toHaveCount(0)
		await expect(posted.getByRole('alert')).toBeVisible()
		await expect(message).toHaveValue(draft)
	} finally {
		failSend()
		failReaction()
	}
})

test('a browser tab stays private until confirmation and its thread survives the live stream', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(90_000)
	const username = 'producer-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	optIntoExperiments(owner.email)
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/chat')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create room', exact: true }).click()
	const dialog = page.getByRole('dialog')
	await dialog.getByLabel('Room name').fill('Field notes')
	await dialog.getByRole('button', { name: 'Create room' }).click()
	await expect(page).toHaveURL(/\?room=/)
	// Changing the permission set mid-recording can end the synthetic mic.
	await page
		.context()
		.grantPermissions(['microphone', 'clipboard-read', 'clipboard-write'])
	// Only canvas frames and a synthetic tone. No OS picker or real tab.
	await page.evaluate(() => {
		let requests = 0
		Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
			value: async () => {
				const canvas = document.createElement('canvas')
				canvas.width = 280
				canvas.height = 160
				const surface = ++requests === 1 ? 'window' : 'browser'
				const stream = canvas.captureStream(12)
				if (requests === 3) {
					const audio = new AudioContext()
					const tone = audio.createOscillator()
					const track = audio.createMediaStreamDestination()
					tone.connect(track)
					tone.start()
					await audio.resume()
					stream.addTrack(track.stream.getAudioTracks()[0]!)
					Object.defineProperty(window, 'syntheticAudio', { value: audio })
				}
				const track = stream.getVideoTracks()[0]!
				Object.defineProperty(track, 'getSettings', {
					value: () => ({ displaySurface: surface }),
				})
				const ctx = canvas.getContext('2d')!
				const timer = setInterval(() => {
					if (!stream.active) return clearInterval(timer)
					ctx.fillStyle = '#391555'
					ctx.fillRect(0, 0, 280, 160)
					ctx.fillStyle = '#ffee99'
					ctx.fillRect(Math.floor(performance.now() / 20) % 255, 60, 24, 24)
				}, 75)
				Object.defineProperty(window, 'syntheticTrack', {
					configurable: true,
					value: track,
				})
				return stream
			},
		})
	})
	const open = page.getByRole('button', { name: 'Go live' })
	await open.click()
	const share = dialog.getByRole('button', { name: 'Share a tab' })
	await share.click()
	await expect(
		dialog.getByText(/Choose a single browser tab/).first(),
	).toBeVisible()
	const state = () =>
		page.evaluate(() => Reflect.get(window, 'syntheticTrack').readyState)
	await expect.poll(state).toBe('ended')
	await share.click()
	await expect(dialog.getByLabel('Your tab preview')).toBeVisible()
	await expect(dialog.getByText(/Tab audio is off/)).toBeVisible()
	await expect(
		dialog.getByRole('checkbox', { name: 'Include my microphone' }),
	).not.toBeChecked()
	await dialog.getByRole('button', { name: 'Cancel' }).click()
	await expect.poll(state).toBe('ended')
	await expect(page.getByRole('log').locator('video')).toHaveCount(0)
	await open.click()
	await share.click()
	await expect(dialog.getByText(/Tab audio is included/)).toBeVisible()
	await expect(
		dialog.getByRole('button', { name: 'Copy recording ID' }),
	).toHaveCount(0)
	await dialog.getByRole('checkbox', { name: 'Include my microphone' }).check()
	await dialog.getByRole('button', { name: 'Start sharing' }).click()
	await expect(dialog.getByText(/Your tab is live/)).toBeVisible()
	await dialog
		.getByRole('button', { name: 'Copy recording ID' })
		.click({ timeout: 15_000 })
	const recordingId = await page.evaluate(() => navigator.clipboard.readText())
	expect(recordingId).toMatch(/^[a-f0-9-]{36}$/)
	await dialog.getByRole('button', { name: 'Close', exact: true }).click()
	await page
		.getByRole('log')
		.getByRole('button', { name: 'Start a thread' })
		.click({ timeout: 20_000 })
	await dialog
		.getByRole('textbox', { name: 'Reply in thread' })
		.fill('Look at the timing here.')
	await dialog.getByRole('button', { name: 'Send reply' }).click()
	await expect(dialog.getByRole('log')).toContainText(
		'Look at the timing here.',
	)
	await dialog.getByRole('button', { name: 'Close thread' }).click()
	await page.getByRole('button', { name: 'Stop broadcast' }).click()
	await expect.poll(state).toBe('ended')
	await expect(page.getByLabel('Download recording')).toBeVisible({
		timeout: 15_000,
	})
	await expect(page.getByText('Tab + microphone')).toBeVisible()
	const href = await page.getByLabel('Download recording').getAttribute('href')
	expect(href).toContain('/' + recordingId + '?stream=1')
	await expect(
		page.getByRole('button', { name: 'Copy recording ID' }),
	).toBeVisible()
	const download = await page.request.get(href!)
	expect(download.ok()).toBe(true)
	// Chromium records WebM/Opus. The identification header contains a
	// one-byte version, then the actual output channel count (RFC 7845 §5.1).
	const bytes = await download.body()
	const header = bytes.indexOf('OpusHead')
	expect(header).toBeGreaterThan(-1)
	expect(bytes[header + 9]).toBe(2)
	await page.reload()
	await waitForClientHydration(page)
	await page.getByRole('log').getByRole('button', { name: '1 reply' }).click()
	await expect(dialog.getByRole('log')).toContainText(
		'Look at the timing here.',
	)
	await expect(dialog.getByLabel('Download recording')).toBeVisible()
	// A failed private asset request should be recoverable without abandoning
	// the discussion or the text already typed into the composer.
	const draft = dialog.getByRole('textbox', { name: 'Reply in thread' })
	await draft.fill('One more pass')
	const playback = dialog.getByLabel(username + '’s video recording')
	await page.route(
		'**/chat-assets/**',
		(route) => route.fulfill({ status: 404 }),
		{
			times: 1,
		},
	)
	await playback.evaluate(async (video: HTMLVideoElement) => {
		video.muted = true
		await video.play().catch(() => {})
	})
	await dialog
		.getByRole('button', { name: 'Retry playback' })
		.click({ timeout: 5000 })
	await expect
		.poll(() =>
			playback.evaluate((video: HTMLVideoElement) => video.currentTime),
		)
		.toBeGreaterThan(0)
	await expect(draft).toHaveValue('One more pass')
})

test('a historical transcript stays inert, loads on demand and starts a real thread', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'archive-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	optIntoExperiments(owner.email)
	await login({ ...owner, mode: 'login' })
	await page.setViewportSize({ width: 390, height: 760 })
	await page.goto('/@' + username + '/-/chat')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create room', exact: true }).click()
	const dialog = page.getByRole('dialog')
	await dialog.getByLabel('Room name').fill('Private archive')
	await dialog.getByRole('button', { name: 'Create room' }).click()
	await expect(page).toHaveURL(/\?room=/)
	await page.getByRole('button', { name: /Conversation options for/ }).click()
	await page.getByRole('menuitem', { name: 'Import transcript' }).click()
	const form = page.getByRole('dialog', { name: 'Import transcript' })
	const source =
		'Archivist: @' +
		username +
		' Can you approve?\nUnknown: [Lens] <b>verbatim</b>\nAlex: I use the [lens].\n'
	const transcript =
		source + '💡 lines of dialogue\n'.repeat(10000) + 'Last line'
	const assets: Array<string> = []
	page.on('request', (req) => {
		if (req.url().includes('/chat-assets/')) assets.push(req.url())
	})
	const file = form.getByLabel('Transcript file')
	await file.setInputFiles({
		name: 'No.txt',
		mimeType: 'text/plain',
		buffer: Buffer.alloc(0),
	})
	await expect(form.getByRole('alert')).toContainText('nonempty')
	await file.setInputFiles({
		name: 'Lens review.md',
		mimeType: 'text/markdown',
		buffer: Buffer.from(transcript),
	})
	await expect(form.getByLabel('Conversation title')).toHaveValue('Lens review')
	await form.getByLabel('Source', { exact: true }).fill('Field notes')
	await form.getByLabel(/Original date/).fill('2026-02-14')
	await form.getByRole('button', { name: 'Import conversation' }).click()
	await expect(form).toHaveCount(0)
	const log = page.getByRole('log')
	await expect(log).toContainText('2026-02-14')
	await expect(log).toContainText('Field notes')
	await expect(log).not.toContainText('Can you approve?')
	await expect(log.getByRole('article')).toHaveCount(0)
	await page.reload()
	await waitForClientHydration(page)
	const read = log.getByRole('button', { name: 'Read transcript' })
	await expect(read).toBeVisible()
	expect(assets).toEqual([])
	await read.click()
	const reader = page.getByRole('dialog', { name: 'Lens review' })
	const text = reader.getByRole('region', { name: 'Transcript text' })
	await expect(text).toContainText('<b>verbatim</b>')
	await expect(text).toContainText('Last line')
	expect(assets).toHaveLength(1)
	const find = reader.getByRole('searchbox')
	await find.fill('[lens]')
	await expect(text.locator('mark')).toHaveText('[Lens]')
	await find.press('Enter')
	await expect(text.locator('mark')).toHaveText('[lens]')
	await find.fill('Last line')
	await expect(text.locator('mark')).toBeInViewport()
	await reader.getByRole('button', { name: 'Close' }).click()
	await log.getByRole('button', { name: 'Start a thread' }).click()
	const thread = page.getByRole('dialog', { name: 'Thread' })
	await expect(thread).toContainText('Lens review')
	const reply = thread.getByRole('textbox', { name: 'Reply in thread' })
	await reply.fill('Following up in the present.')
	await reply.press('Enter')
	await expect(thread.getByRole('log')).toContainText(
		'Following up in the present.',
	)
	await thread.getByRole('button', { name: 'Close thread' }).click()
	await expect(log.getByRole('button', { name: '1 reply' })).toBeVisible()
})

test.describe('touch conversations', () => {
	test.use({ hasTouch: true, viewport: { width: 320, height: 640 } })
	test('message tools, search and exact reply links work without hover', async ({
		page,
		seedE2eUser,
		login,
	}) => {
		const username = 'writer-' + randomUUID().slice(0, 8)
		const owner = await seedE2eUser({
			username,
			email: username + '@example.com',
		})
		optIntoExperiments(owner.email)
		await login({ ...owner, mode: 'login' })
		await page.goto('/@' + username + '/-/chat')
		await waitForClientHydration(page)
		await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
		await page.getByRole('button', { name: 'Create room', exact: true }).tap()
		const dialog = page.getByRole('dialog')
		await dialog.getByLabel('Room name').fill('Island crossings')
		await dialog.getByRole('button', { name: 'Create room' }).tap()
		const editor = page.getByRole('textbox', { name: 'Message', exact: true })
		await editor.fill('Ferry schedule')
		await page.setViewportSize({ width: 568, height: 320 })
		const workspace = page.getByRole('complementary', {
			name: 'Workspace navigation',
		})
		const sections = workspace.locator(
			'[data-account-navigation] > details > summary',
		)
		await sections.tap()
		await expect(
			workspace.getByRole('link', { name: 'Home', exact: true }),
		).toBeInViewport()
		await workspace
			.locator('summary:visible')
			.filter({ hasText: 'Runs & activity' })
			.tap()
		const overview = workspace.getByRole('link', {
			name: 'Overview',
			exact: true,
		})
		await overview.scrollIntoViewIfNeeded()
		await expect(overview).toBeInViewport()
		await sections.tap()
		await expect(editor).toBeInViewport()
		await expect
			.poll(() => page.getByRole('log').evaluate((node) => node.clientHeight))
			.toBeGreaterThanOrEqual(72)
		await page.setViewportSize({ width: 320, height: 640 })
		await editor.press('Enter')
		await expect(editor).toHaveValue('Ferry schedule\n')
		await page.getByRole('button', { name: 'Send message' }).tap()
		const post = page.getByRole('log').getByRole('article').first()
		await post.getByRole('button', { name: 'Message actions' }).tap()
		await post.getByRole('button', { name: /Start a thread/ }).tap()
		const thread = page.getByRole('dialog', { name: 'Thread' })
		await thread
			.getByRole('textbox', { name: 'Reply in thread' })
			.fill('Meet at the north dock.')
		await thread.getByRole('button', { name: 'Send reply' }).tap()
		const reply = thread.getByRole('log').getByRole('article')
		await reply.getByRole('button', { name: 'Message actions' }).tap()
		await reply.getByRole('button', { name: 'Copy message link' }).tap()
		await expect(
			reply.getByRole('button', { name: 'Link copied' }),
		).toBeVisible()
		const link = await page.evaluate(() => navigator.clipboard.readText())
		expect(new URL(link).searchParams.get('focus')).toMatch(
			/^thread-\d+-message-\d+$/,
		)
		await thread.getByRole('button', { name: 'Close thread' }).tap()
		const history = page.getByRole('log')
		for (let i = 1; i <= 8; i++) {
			const body =
				'Crossing ' + i + ' departs from the west pier in the afternoon.'
			await editor.fill(body)
			await page.getByRole('button', { name: 'Send message' }).tap()
			await expect(history.getByText(body)).toBeVisible()
		}
		const draft =
			'Unsent note about what we should pack for the boat ride tomorrow.'
		await editor.fill(draft)
		// Measuring a wrapped draft must not move the reader off the latest post.
		for (const width of [375, 320]) {
			await page.setViewportSize({ width, height: 568 })
			await expect
				.poll(() =>
					history.evaluate(
						(node) => node.scrollHeight - node.scrollTop - node.clientHeight,
					),
				)
				.toBeLessThan(2)
		}
		const options = page.getByRole('button', {
			name: /Conversation options for/,
		})
		await options.tap()
		await page.getByRole('menuitem', { name: 'Find messages' }).tap()
		const find = page.getByRole('dialog', { name: 'Find messages' })
		const search = find.getByRole('searchbox')
		const crossings = find.getByRole('button', { name: /Crossing [0-9]/ })
		await expect(crossings).toHaveCount(8)
		expect(
			await crossings.evaluateAll((rows) =>
				rows.every((row) => row.scrollHeight <= row.clientHeight + 1),
			),
		).toBe(true)
		await search.fill('NORTH')
		await find.getByLabel('Message type').selectOption('files')
		await expect(find.getByRole('status')).toContainText('No matches')
		await find.getByLabel('Message type').selectOption('threads')
		await find.getByRole('button', { name: /north dock/ }).tap()
		await expect(reply).toBeFocused()
		await thread.getByRole('button', { name: 'Close thread' }).tap()
		await expect(editor).toHaveValue(draft)
		await options.tap()
		await page.getByRole('menuitem', { name: 'Find messages' }).tap()
		await search.fill('Ferry')
		await search.press('Enter')
		await expect(post).toBeFocused()
		await expect(editor).toHaveValue(draft)
		await page.goto(link)
		await expect(reply).toBeFocused()
	})
})

test('room and DM drafts stay separate while switching and filtering conversations', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const id = randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username: 'host-' + id,
		email: 'host-' + id + '@example.com',
	})
	const peer = await seedE2eUser({
		username: 'guest-' + id,
		email: 'guest-' + id + '@example.com',
	})
	optIntoExperiments(owner.email)
	optIntoExperiments(peer.email)
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + owner.username + '/-/chat')
	await waitForClientHydration(page)
	const dialog = page.getByRole('dialog')
	const message = page.getByRole('textbox', { name: 'Message', exact: true })
	async function createRoom(name: string) {
		await page.getByRole('button', { name: 'Create room', exact: true }).click()
		await dialog.getByLabel('Room name').fill(name)
		await dialog.getByRole('button', { name: 'Create room' }).click()
		await expect(message).toHaveAttribute('placeholder', 'Message #' + name)
	}
	await createRoom('Lantern Cove')
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
	await page.evaluate(async () => {
		const canvas = document.createElement('canvas')
		const image = await new Promise<Blob>((resolve) =>
			canvas.toBlob((blob) => resolve(blob!)),
		)
		await navigator.clipboard.write([new ClipboardItem({ 'image/png': image })])
	})
	await message.press('ControlOrMeta+v')
	await expect(
		page.getByRole('button', { name: /^Preview .*\.png$/ }),
	).toHaveCount(1)
	await page.getByRole('button', { name: /^Remove .*\.png$/ }).click()
	await message.fill('Draft to replace room')
	await message.evaluate((field: HTMLTextAreaElement) => {
		field.setSelectionRange(6, 16)
		const clipboardData = new DataTransfer()
		clipboardData.setData('text/plain', 'for the')
		clipboardData.items.add(
			new File(['%PDF-1.7'], 'notes.pdf', { type: 'application/pdf' }),
		)
		field.dispatchEvent(
			new ClipboardEvent('paste', {
				bubbles: true,
				cancelable: true,
				clipboardData,
			}),
		)
	})
	await expect(message).toHaveValue('Draft for the room')
	await page.getByRole('button', { name: 'Remove notes.pdf' }).click()
	await message.evaluate((field) => {
		const clipboardData = new DataTransfer()
		clipboardData.setData('text/plain', 'x'.repeat(16001))
		field.dispatchEvent(
			new ClipboardEvent('paste', {
				bubbles: true,
				cancelable: true,
				clipboardData,
			}),
		)
	})
	await expect(message).toHaveValue('Draft for the room')
	await page.getByRole('button', { name: 'Remove pasted-text.txt' }).click()

	await page.locator('input[type=file]').setInputFiles({
		name: 'schedule.txt',
		mimeType: 'text/plain',
		buffer: Buffer.from('Crossing'),
	})
	await createRoom('Harbor')
	await expect(message).toHaveValue('')
	await expect(page.getByText('schedule.txt')).toHaveCount(0)
	const nav = page.getByRole('navigation', { name: 'Conversations' })
	const rooms = nav.getByRole('button', { name: 'Rooms', exact: true })
	await rooms.click()
	await expect(rooms).toHaveAttribute('aria-expanded', 'false')
	await expect(
		nav.getByRole('button', { name: 'Harbor', exact: true }),
	).toBeVisible()
	const lantern = nav.getByRole('button', { name: 'Lantern Cove', exact: true })
	await expect(lantern).toHaveAccessibleDescription('Unsent draft')
	await expect(nav).not.toContainText('Draft for the room')
	await rooms.click()
	await nav.getByRole('button', { name: 'New direct message' }).click()
	await dialog.getByLabel('Username').fill(peer.username)
	await dialog.getByRole('button', { name: 'Start conversation' }).click()
	await expect(message).toHaveAttribute(
		'placeholder',
		new RegExp(peer.username),
	)
	await expect(message).toHaveValue('')
	await message.fill('Private draft')
	await page.setViewportSize({ width: 390, height: 720 })
	await page.getByRole('button', { name: 'Show conversations' }).click()
	const filter = dialog.getByRole('searchbox')
	await filter.fill('missing room')
	await expect(dialog.getByText('No matching conversations')).toHaveCount(1)
	await filter.press('Escape')
	await expect(filter).toHaveValue('')
	await filter.fill('cove')
	await filter.press('Enter')
	await expect(message).toHaveValue('Draft for the room')
	await expect(page.getByText('schedule.txt', { exact: true })).toBeVisible()
	await page.getByRole('button', { name: 'Send message' }).click()
	await expect(page.getByRole('log')).toContainText('Draft for the room')
	await page.setViewportSize({ width: 1280, height: 800 })
	await nav.getByRole('button', { name: new RegExp(peer.username) }).click()
	await expect(message).toHaveValue('Private draft')
	await expect(message).toBeFocused()
	await expect(lantern).not.toHaveAccessibleDescription('Unsent draft')
	await lantern.click()
	await expect(message).toHaveValue('')
	await expect(message).toBeFocused()
	await lantern.click()
	await expect(message).toBeFocused()
	await expect(page.getByRole('log')).not.toContainText('Private draft')
	const roomUrl = page.url()
	await nav.getByRole('button', { name: new RegExp(peer.username) }).click()
	await expect(message).toHaveValue('Private draft')
	const dmUrl = page.url()
	await page.goto('/@' + owner.username + '/-/chat')
	await expect(page).toHaveURL(dmUrl)
	await page.goto(roomUrl)
	await expect(message).toHaveAttribute('placeholder', 'Message #Lantern Cove')
})
test('editing messages keeps room and thread drafts separate', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'author-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	optIntoExperiments(owner.email)
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/chat')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create room', exact: true }).click()
	const dialog = page.getByRole('dialog')
	await dialog.getByLabel('Room name').fill('Lighting checks')
	await dialog.getByRole('button', { name: 'Create room' }).click()
	await expect(page).toHaveURL(/\?room=/)

	const composer = page.getByRole('textbox', { name: 'Message', exact: true })
	const editor = page.getByRole('textbox', { name: 'Edit message' })
	await composer.fill('First draft')
	await composer.press('Enter')
	const row = page.getByRole('article').filter({ hasText: 'First draft' })
	await expect(row).toBeVisible()
	await composer.fill('preserve me')
	await composer.press('ArrowUp')
	await expect(editor).toHaveCount(0)
	await row.hover()
	await row.getByRole('button', { name: 'Edit message' }).click()
	await expect(editor).toBeFocused()
	await editor.fill('discard')
	const save = page.getByRole('button', { name: 'Save', exact: true })
	await page.getByRole('button', { name: /Conversation options for/ }).click()
	await page.getByRole('menuitem', { name: 'Pause conversation' }).click()
	const resume = page.getByRole('button', { name: 'Resume', exact: true })
	await expect(resume).toBeVisible()
	await expect(save).toBeDisabled()
	await expect(editor).toHaveValue('discard')
	await resume.click()
	await expect(save).toBeEnabled()
	await expect(editor).toHaveValue('discard')
	await editor.press('Escape')
	await expect(composer).toBeFocused()
	await expect(composer).toHaveValue('preserve me')
	await composer.fill('')
	await composer.press('ArrowUp')
	await expect(editor).toHaveValue('First draft')
	await editor.press('Shift+Enter')
	await editor.pressSequentially('Second line')

	await editor.press('Enter')
	await expect(row).toContainText('Second line')
	await expect(row).toContainText('(edited)')
	await expect(composer).toBeFocused()
	await row.hover()
	await row.getByRole('button', { name: /Start a thread on/ }).click()
	const thread = page.getByRole('dialog', { name: 'Thread' })
	const reply = thread.getByRole('textbox', { name: 'Reply in thread' })
	await reply.press('ArrowUp')
	await expect(editor).toHaveCount(0)
	await reply.fill('A reply')
	await reply.press('Enter')
	await expect(
		thread.getByRole('article').filter({ hasText: 'A reply' }),
	).toBeVisible()
	await reply.press('ArrowUp')
	await expect(editor).toHaveValue('A reply')
	await editor.press('Escape')
	await expect(reply).toBeFocused()
	await reply.press('ArrowUp')
	await editor.fill('Revised reply')
	let release!: () => void
	const pending = new Promise<void>((resolve) => {
		release = resolve
	})
	await page.route('**/_serverFn/**', async (route) => {
		if (route.request().postData()?.includes('Revised reply')) await pending
		await route.continue()
	})
	await thread.getByRole('button', { name: 'Save', exact: true }).click()
	await composer.press('ArrowUp')
	const roomEditor = page
		.getByRole('log', { name: 'Conversation history' })
		.getByRole('textbox', { name: 'Edit message' })
	await expect(roomEditor).toHaveValue('First draft\nSecond line')
	release()
	await expect(
		thread.getByRole('textbox', { name: 'Edit message' }),
	).toHaveCount(0)
	await expect(
		thread.getByRole('article').filter({ hasText: 'Revised reply' }),
	).toBeVisible()
	await expect(editor).toBeFocused()
	await editor.fill('Final wording')
	await editor.press('Enter')
	await expect(
		thread.getByText('Final wording', { exact: false }).first(),
	).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await expect(
		page.getByText('Final wording', { exact: false }).first(),
	).toBeVisible()
	await expect(
		page.getByText('Revised reply', { exact: false }).first(),
	).toBeVisible()

	// Retry a failed lookup once the sender has posted the linked message.
	await composer.fill('Before the link')
	await composer.press('Enter')
	const previous = page
		.locator('article[id^="chat-message-"]')
		.filter({ hasText: 'Before the link' })
	await expect(previous).toHaveCount(1)
	const next =
		Number((await previous.getAttribute('id'))!.split('-').at(-1)) + 1
	const url = new URL(page.url())
	url.searchParams.set('focus', 'message-' + next)
	const linked = await page.context().newPage()
	try {
		await linked.goto(url.href)
		const earlier = linked.getByRole('dialog', { name: 'Earlier message' })
		const retry = earlier.getByRole('button', { name: 'Try again' })
		await expect(retry).toBeVisible()
		await composer.fill('Available now')
		await composer.press('Enter')
		await expect(page.locator('#chat-message-' + next)).toContainText(
			'Available now',
		)
		await retry.click()
		await expect(earlier).toContainText('Available now')
	} finally {
		await linked.close()
	}
})
test('thread opening and closing keep the transcript pinned and the drawer at its final width', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'author-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	optIntoExperiments(owner.email)
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/chat')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create room', exact: true }).click()
	const dialog = page.getByRole('dialog')
	await dialog.getByLabel('Room name').fill('Lighting checks')
	await dialog.getByRole('button', { name: 'Create room' }).click()
	await expect(page).toHaveURL(/\?room=/)

	const composer = page.getByRole('textbox', { name: 'Message', exact: true })

	await page.setViewportSize({ width: 1440, height: 680 })
	await composer.fill(
		'Long line wrapping in a narrow conversation. '.repeat(100),
	)
	await composer.press('Enter')
	const article = page.getByRole('article').first()
	await expect(article).toBeVisible()
	await composer.fill('Last message')
	await composer.press('Enter')
	const last = page.getByRole('article').filter({ hasText: 'Last message' })
	await expect(last).toBeVisible()
	await last.hover()
	const sample = async (button: ReturnType<typeof page.getByRole>) =>
		button.evaluate(async (button) => {
			const log = document.querySelector('[aria-label="Conversation history"]')!
			const drawer = document.querySelector('[data-thread-drawer]')!
			const room = document.querySelector('[aria-label="Conversation"]')!
			// ResizeObserver fires after reflow and the transcript's pinned-scroll
			// adjustment, before paint. A requestAnimationFrame read precedes both.
			const frames: Array<{
				room: number
				drawer: number
				content?: number
				gap: number
			}> = []
			function sample() {
				const panel = drawer.querySelector('[role=dialog]')
				frames.push({
					room: room.clientWidth,
					drawer: drawer.clientWidth,
					content: panel?.clientWidth,
					gap: log.scrollHeight - log.scrollTop - log.clientHeight,
				})
			}
			const observer = new ResizeObserver(sample)
			observer.observe(drawer)
			;(button as HTMLElement).click()
			await new Promise(requestAnimationFrame)
			await Promise.allSettled(
				drawer.getAnimations().map((animation) => animation.finished),
			)
			await new Promise(requestAnimationFrame)
			sample()
			observer.disconnect()
			return frames
		})
	const start = last.getByRole('button', { name: /Start a thread on/ })
	const opening = await sample(start)
	const panel = page.getByRole('dialog', { name: 'Thread' })
	await expect(panel).toBeInViewport({ ratio: 1 })

	const closing = await sample(
		panel.getByRole('button', { name: 'Close thread' }),
	)
	await expect(panel).toHaveCount(0)
	const frames = [...opening, ...closing]
	const full = closing.at(-1)!.room
	for (const frame of frames) {
		expect(Math.abs(frame.room + frame.drawer - full)).toBeLessThanOrEqual(1)
		if (frame.content) expect(frame.content).toBe(opening.at(-1)!.content)
		expect(Math.abs(frame.gap)).toBeLessThanOrEqual(2)
	}
	await page.setViewportSize({ width: 390, height: 780 })
	await page.emulateMedia({ reducedMotion: 'reduce' })
	await last.hover()
	await start.click()
	await expect(panel).toBeInViewport({ ratio: 1 })
	await expect(composer).toBeHidden()
	await panel.getByRole('button', { name: 'Close thread' }).click()
	await expect(composer).toBeVisible()
})

test('Chat restores the selected conversation and independent panel sizes', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'panels-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	optIntoExperiments(owner.email)
	await login({ ...owner, mode: 'login' })
	await page.setViewportSize({ width: 1520, height: 820 })
	const index = '/@' + username + '/-/chat'
	await page.goto(index)
	await waitForClientHydration(page)
	const composer = page.getByRole('textbox', { name: 'Message', exact: true })
	const nav = page.getByRole('navigation', { name: 'Conversations' })
	const dialog = page.getByRole('dialog')
	for (const name of ['Copper', 'Slate']) {
		await page.getByRole('button', { name: 'Create room', exact: true }).click()
		await dialog.getByLabel('Room name').fill(name)
		await dialog.getByRole('button', { name: 'Create room' }).click()
		await expect(composer).toHaveAttribute('placeholder', 'Message #' + name)
	}
	const first = await nav.locator('[data-conversation]').first().innerText()
	const other = first.includes('Slate') ? 'Copper' : 'Slate'
	await nav.getByRole('button', { name: other, exact: true }).click()
	await expect(composer).toHaveAttribute('placeholder', 'Message #' + other)
	const selected = page.url()
	const separator = (name: string) =>
		page.getByRole('separator', { name: 'Resize ' + name })
	const width = (target: ReturnType<typeof separator>) =>
		target.evaluate((node) => node.clientWidth)
	async function drag(name: string, dx: number) {
		const handle = separator(name)
		await expect(handle).toBeVisible()
		const box = (await handle.boundingBox())!
		const x = box.x + box.width / 2,
			y = box.y + box.height / 2
		await page.mouse.move(x, y)
		await page.mouse.down()
		await page.mouse.move(x + dx, y, { steps: 6 })
		await page.mouse.up()
	}
	const listWidth = await width(nav)
	await drag('conversations', 48)
	await expect.poll(() => width(nav)).toBe(listWidth + 48)
	const show = page.getByRole('button', { name: 'Show participants' })
	await show.click()
	const people = page.getByRole('complementary', { name: 'Room participants' })
	const peopleWidth = await width(people)
	await drag('participants', -50)
	await expect.poll(() => width(people)).toBe(peopleWidth + 50)
	await separator('participants').press('ArrowRight')
	await expect.poll(() => width(people)).toBe(peopleWidth + 34)
	await composer.fill('Resizable panels')
	await composer.press('Enter')
	const article = page.getByRole('article').first()
	const open = async () => {
		await article.hover()
		await article.getByRole('button', { name: /Start a thread/ }).click()
		await expect(dialog).toBeInViewport({ ratio: 1 })
	}
	await open()
	const threadWidth = await width(dialog)
	await drag('thread', -40)
	await expect.poll(() => width(dialog)).toBe(threadWidth + 40)
	await composer.fill('Keep my draft')
	await separator('thread').press('End')
	await expect
		.poll(() =>
			width(page.getByRole('region', { name: 'Conversation', exact: true })),
		)
		.toBeGreaterThanOrEqual(290)
	await expect(composer).toHaveValue('Keep my draft')
	await separator('thread').dblclick()
	await expect.poll(() => width(dialog)).toBe(threadWidth)
	await drag('thread', -40)
	await dialog.getByRole('button', { name: 'Close thread' }).click()
	await expect.poll(() => width(people)).toBe(peopleWidth + 34)
	await page.getByRole('link', { name: 'Chat Experiment' }).click()
	await expect(composer).toHaveValue('Keep my draft')
	await page.goto('/@' + username)
	await waitForClientHydration(page)
	await page.getByRole('link', { name: 'Chat Experiment' }).click()
	await expect(page).toHaveURL(selected)
	await expect.poll(() => width(nav)).toBe(listWidth + 48)
	await show.click()
	await expect.poll(() => width(people)).toBe(peopleWidth + 34)
	await open()
	await expect.poll(() => width(dialog)).toBe(threadWidth + 40)
	await page.setViewportSize({ width: 390, height: 780 })
	await expect(
		page.getByRole('separator', {
			name: /Resize (conversations|thread|participants)/,
		}),
	).toHaveCount(0)
	await page.setViewportSize({ width: 1520, height: 820 })
	await page.evaluate(() => {
		for (const k of Object.keys(localStorage))
			if (k.startsWith('kody.chat.last.')) localStorage.removeItem(k)
	})
	await page.goto(index)
	await expect(nav.locator('[data-conversation]').first()).toHaveAttribute(
		'aria-current',
		'page',
	)
})

test('Chat keeps manual room order and appends new rooms', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'order-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	optIntoExperiments(owner.email)
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/chat')
	await waitForClientHydration(page)
	const nav = page.getByRole('navigation', { name: 'Conversations' })
	const rows = nav.locator('[data-conversation] bdi')
	async function create(name: string) {
		await page.getByRole('button', { name: 'Create room', exact: true }).click()
		const dialog = page.getByRole('dialog')
		await dialog.getByLabel('Room name').fill(name)
		await dialog.getByRole('button', { name: 'Create room' }).click()
		await expect(nav.locator('[aria-current="page"] bdi')).toHaveText(name)
	}
	await create('Slate')
	await create('Copper')
	await expect(rows).toHaveText(['Slate', 'Copper'])
	await rows.last().dragTo(rows.first())
	await expect(rows).toHaveText(['Copper', 'Slate'])
	await create('Amber')
	await expect(rows).toHaveText(['Copper', 'Slate', 'Amber'])
	await nav.getByRole('button', { name: 'Reorder rooms' }).click()
	await nav.getByRole('button', { name: 'Move Amber up' }).press('Enter')
	await expect(rows).toHaveText(['Copper', 'Amber', 'Slate'])
	await page.reload()
	await waitForClientHydration(page)
	await expect(rows).toHaveText(['Copper', 'Amber', 'Slate'])
	await expect(nav.locator('[aria-current="page"] bdi')).toHaveText('Amber')
	const other = await page.context().newPage()
	await other.goto(page.url())
	await waitForClientHydration(other)
	await other.getByRole('button', { name: 'Reorder rooms' }).click()
	await other.getByRole('button', { name: 'Move Amber up' }).click()
	await expect(rows).toHaveText(['Amber', 'Copper', 'Slate'])
	await other.close()
	await page.evaluate(() => {
		const write = Storage.prototype.setItem
		Storage.prototype.setItem = function (key, value) {
			if (key.startsWith('kody.chat.order.'))
				throw new DOMException('Storage full', 'QuotaExceededError')
			write.call(this, key, value)
		}
	})
	await rows.last().dragTo(rows.first())
	await expect(rows).toHaveText(['Slate', 'Amber', 'Copper'])
	await nav.getByRole('button', { name: 'Refresh conversations' }).click()
	await expect(rows).toHaveText(['Slate', 'Amber', 'Copper'])
	await page.setViewportSize({ width: 390, height: 780 })
	await page.goto('/account/chat')
	await waitForClientHydration(page)
	const chats = page.getByRole('region', { name: 'Chats' })
	await chats.getByRole('button', { name: 'Reorder conversations' }).click()
	await chats.getByRole('button', { name: 'Move Copper up' }).click()
	await expect(chats.getByRole('listitem').first()).toContainText('Copper')
})

test('Chat sections share order, support drag and keyboard moves, and keep room settings across reloads', async ({
	page,
	browser,
	baseURL,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(120_000)
	const suffix = randomUUID().slice(0, 8)
	const username = 'sections-' + suffix
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	const peer = await seedE2eUser({
		username: 'peer-' + suffix,
		email: 'peer-' + suffix + '@example.com',
	})
	const orgId = 'org-' + suffix
	const slug = 'studio-' + suffix
	const now = new Date().toISOString()
	const ownerId = seedStableUserIdFromEmail(owner.email)
	const peerId = seedStableUserIdFromEmail(peer.email)
	executeE2eD1Command(`
 UPDATE users SET experiments_opt_in=1 WHERE stable_user_id IN ('${ownerId}','${peerId}');
 INSERT INTO orgs (id, slug, display_name, created_by_user_id, created_at, updated_at)
 VALUES ('${orgId}', '${slug}', 'Studio', '${ownerId}', '${now}', '${now}');
 INSERT INTO org_memberships(org_id,user_id,role,created_at) VALUES ('${orgId}','${ownerId}','owner','${now}'),('${orgId}','${peerId}','member','${now}');
 INSERT INTO teams(id,org_id,slug,name,created_at,updated_at) VALUES ('team-${suffix}','${orgId}','editors','Editors','${now}','${now}');
 INSERT INTO team_members(team_id,user_id,created_at) VALUES ('team-${suffix}','${peerId}','${now}');
 `)
	await login({ ...owner, mode: 'login' })
	await page.setViewportSize({ width: 1440, height: 900 })
	await page.goto('/@' + slug + '/-/chat')
	await waitForClientHydration(page)
	const nav = page.getByRole('navigation', { name: 'Conversations' })
	const dialog = page.getByRole('dialog')
	const headings = nav.locator('[data-chat-section] h3')
	const button = (name: string) =>
		page.getByRole('button', { name, exact: true })
	const dialogButton = (name: string) =>
		dialog.getByRole('button', { name, exact: true })
	async function whileSaving(
		label: string,
		field: string,
		check: () => Promise<void>,
	) {
		let release!: () => void
		const pending = new Promise<void>((resolve) => {
			release = resolve
		})
		let started = false
		const hold = async (route: Route) => {
			if (route.request().postData()?.includes(field)) {
				started = true
				await pending
			}
			return route.fallback()
		}
		await page.route('**/_serverFn/**', hold)
		try {
			await dialogButton(label).click()
			await expect.poll(() => started).toBe(true)
			await check()
		} finally {
			release()
			await page.unroute('**/_serverFn/**', hold)
		}
	}
	await button('Create section').click()
	await dialog.getByLabel('Section name').fill('Engineering')
	await dialogButton('Permissions').click()
	await dialog.getByLabel('Add a default').selectOption({ label: 'Editors' })
	const editors = dialog.getByRole('combobox', { name: 'Access for Editors' })
	await editors.selectOption('contribute')
	await editors.selectOption('custom')
	await dialog.getByLabel('React with emoji.').uncheck()
	await dialog
		.getByLabel('Default access for new invitations')
		.selectOption('read')
	await waitForAnimationsToSettle(page)
	expect(await findAxeViolations(page, { include: '[role="dialog"]' })).toEqual(
		[],
	)
	// The write succeeds, but the first directory refresh cannot reach the server.
	const directoryRequest = (url: URL) =>
		url.pathname.startsWith('/_serverFn/') &&
		url.search.includes(slug) &&
		url.search.includes('order')
	await page.route(directoryRequest, (route) => route.abort('failed'))
	await dialogButton('Create section').click()
	const retry = nav.getByText(
		'Saved. Refresh conversations to see the changes.',
	)
	await expect(retry).toBeVisible({ timeout: 15_000 })
	await page.unroute(directoryRequest)
	await button('Refresh conversations').click()
	await expect(headings).toHaveText(['Rooms', 'Engineering'])
	await expect(retry).toHaveCount(0)
	await button('Create room in Engineering').click()
	await dialog.getByLabel('Room name').fill('Builds')
	const sync = dialog.getByLabel('Sync permissions with this section')
	await expect(sync).toBeChecked()
	await whileSaving('Create room', 'placement', async () => {
		await expect(dialog.getByLabel('Room name')).toBeDisabled()
		await expect(
			dialog.getByRole('combobox', { name: 'Section' }),
		).toBeDisabled()
		await expect(sync).toBeDisabled()
	})
	await expect(page).toHaveURL(/\?room=/)
	await expect(
		nav.getByRole('button', { name: 'Builds', exact: true }),
	).toBeVisible()
	await button('Create section').click()
	await dialog.getByLabel('Section name').fill('Design')
	await dialogButton('Create section').click()
	await expect(headings).toHaveText(['Rooms', 'Engineering', 'Design'])
	await headings.last().dragTo(headings.nth(1))
	await expect(headings).toHaveText(['Rooms', 'Design', 'Engineering'])
	await button('Reorder rooms').click()
	await button('Move Engineering up').press('Enter')
	await expect(headings).toHaveText(['Rooms', 'Engineering', 'Design'])
	await expect(button('Move Engineering up')).toBeFocused()
	await expect(
		nav
			.getByRole('status')
			.filter({ hasText: 'Engineering moved to position 1 of 2.' }),
	).toHaveCount(1)
	await button('Done reordering').click()
	await button('Create room').click()
	await dialog.getByLabel('Room name').fill('Design reviews')
	await dialogButton('Create room').click()
	const row = nav
		.locator('[data-conversation]')
		.filter({ hasText: 'Design reviews' })
	await expect(row).toHaveAttribute('aria-current', 'page')
	await row.dragTo(headings.nth(1))
	await expect(dialog).toContainText('Move to Engineering?')
	const audience = dialog.locator('summary').filter({ hasText: 'Editors' })
	await expect(audience).toContainText('Custom')
	await audience.press('Enter')
	await expect(dialog.getByText('Post top-level messages.')).toBeVisible()
	await expect(dialog).not.toContainText('React with emoji.')
	await expect(dialog).not.toContainText('Delete a room.')
	await dialogButton('Cancel').click()
	await row.dragTo(headings.last())
	await expect(dialog).toContainText('Move to Design?')
	await whileSaving('Move room', 'placement', async () => {
		await expect(sync).toBeDisabled()
		await expect(sync).toBeChecked()
	})
	const design = nav
		.locator('[data-chat-section]')
		.filter({ has: page.getByRole('heading', { name: 'Design', exact: true }) })
	await expect(design.locator('[data-conversation] bdi')).toHaveText(
		'Design reviews',
	)
	await button('Room settings for Design reviews').click()
	await dialog.getByLabel('Room name').fill('Critique')
	await dialog
		.getByLabel('Room topic')
		.fill('Share mockups and ask for feedback')

	await dialogButton('Save changes').click()
	await expect(button('Conversation options for Critique')).toBeVisible()
	await expect(
		page.getByText('Share mockups and ask for feedback'),
	).toBeVisible()
	await button('Conversation options for Critique').click()
	await page.getByRole('menuitem', { name: 'Room settings' }).click()
	await dialogButton('Permissions').click()
	await dialogButton('Add access').click()
	const guest = dialog.getByRole('textbox', { name: 'Username', exact: true })
	const access = dialog.getByRole('combobox', { name: 'Access', exact: true })
	const expires = dialog.getByRole('combobox', { name: 'Expires', exact: true })
	await guest.fill(peer.username!)
	await access.selectOption('custom')
	await expires.selectOption('30')
	await dialog.getByLabel('Post top-level messages.').uncheck()
	await dialog.getByLabel('Read room details and message history.').uncheck()
	await expect(dialog.getByText(/need access to room history/)).toBeVisible()
	// A background permissions read must not replace the open form with an error.
	const permissionsRequest = (url: URL) =>
		url.pathname.startsWith('/_serverFn/') &&
		url.search.includes(slug) &&
		url.search.includes('roomId') &&
		!url.search.includes('focus')
	await page.route(permissionsRequest, (route) => route.abort('failed'))
	try {
		await page.evaluate(() => window.dispatchEvent(new Event('focus')))
		await expect(dialogButton('Try again')).toBeVisible()
		await expect(dialog.getByRole('alert')).toContainText(
			'Couldn’t refresh permissions.',
		)
		await expect(guest).toHaveValue(peer.username!)
	} finally {
		await page.unroute(permissionsRequest)
	}
	await dialogButton('Try again').click()
	await expect(dialog.getByRole('alert')).toHaveCount(0)
	await expect(guest).toHaveValue(peer.username!)
	await expect(access).toHaveValue('custom')
	await expect(expires).toHaveValue('30')
	await expect(dialog.getByLabel('Post top-level messages.')).not.toBeChecked()
	await page.keyboard.press('Escape')
	await page
		.getByRole('alertdialog')
		.getByRole('button', { name: 'Keep editing' })
		.click()
	await expect(
		dialog.getByLabel('Read room details and message history.'),
	).not.toBeChecked()
	await waitForAnimationsToSettle(page)
	expect(await findAxeViolations(page, { include: '[role="dialog"]' })).toEqual(
		[],
	)
	await whileSaving('Grant access', peer.username!, async () => {
		await expect(access).toBeDisabled()
		await expect(expires).toBeDisabled()
		await expect(dialog.getByLabel('Post top-level messages.')).toBeDisabled()
		await page.keyboard.press('Escape')
		await expect(dialogButton('Close settings')).toBeDisabled()
		await expect(page.getByRole('alertdialog')).toHaveCount(0)
	})
	await expect(dialog.getByText('@' + peer.username)).toBeVisible()

	await dialogButton('Edit access for @' + peer.username).click()
	await expect(dialog.getByLabel('Post top-level messages.')).not.toBeChecked()
	await expect(
		dialog.getByLabel('Read room details and message history.'),
	).not.toBeChecked()
	await dialog
		.getByRole('combobox', { name: 'Expires', exact: true })
		.selectOption('7')
	await dialogButton('Save access').click()
	await dialogButton('Edit access for @' + peer.username).click()
	await expect(
		dialog.getByLabel('Read room details and message history.'),
	).not.toBeChecked()
	await dialogButton('Remove access').click()
	await dialogButton('Remove grant').click()
	await expect(dialog.getByText('No direct grants.')).toBeVisible()
	await dialogButton('Close settings').click()
	await page.reload()
	await waitForClientHydration(page)
	await expect(design.locator('[data-conversation] bdi')).toHaveText('Critique')
	await expect(headings).toHaveText(['Rooms', 'Engineering', 'Design'])

	await button('Builds').click()
	await button('Conversation options for Builds').click()
	await page.getByRole('menuitem', { name: 'Invite people' }).click()
	await expect(dialog.getByLabel('Access for new guests')).toHaveValue('read')
	await page.keyboard.press('Escape')
	const other = await browser.newContext({
		baseURL,
		viewport: { width: 1280, height: 760 },
		colorScheme: 'dark',
	})
	try {
		const signedIn = await other.request.post('/auth', {
			data: { email: peer.email, password: peer.password, mode: 'login' },
		})
		expect(signedIn.ok()).toBe(true)
		const member = await other.newPage()
		await member.goto('/@' + slug + '/-/chat')
		await waitForClientHydration(member)
		const list = member.getByRole('navigation', { name: 'Conversations' })
		await expect(list.locator('[data-conversation] bdi')).toHaveText(['Builds'])
		await expect(list).not.toContainText('Design')
		await expect(
			list.getByRole('button', {
				name: /Create section|Section settings|Room settings/,
			}),
		).toHaveCount(0)
		const composer = member.getByRole('textbox', {
			name: 'Message',
			exact: true,
		})
		await composer.fill('I can post through the Editors team.')
		await composer.press('Enter')
		await expect(page.getByRole('log')).toContainText(
			'I can post through the Editors team.',
		)
		await member
			.getByRole('button', { name: 'Conversation options for Builds' })
			.click()
		await member.getByRole('menuitem', { name: 'Room details' }).click()
		await member
			.getByRole('dialog')
			.getByRole('button', { name: 'Your access' })
			.click()
		await expect(member.getByRole('dialog')).toContainText(
			'Post top-level messages.',
		)
		await expect(member.getByRole('dialog')).not.toContainText(
			'React with emoji.',
		)
		await expect(member.getByRole('dialog')).not.toContainText('Delete a room.')
		await waitForAnimationsToSettle(member)
		expect(
			await findAxeViolations(member, { include: '[role="dialog"]' }),
		).toEqual([])
		await member.keyboard.press('Escape')
		await button('Section settings for Engineering').click()
		await dialogButton('Permissions').click()
		await dialog
			.getByRole('combobox', { name: 'Access for Editors' })
			.selectOption('read')
		await dialogButton('Save changes').click()
		await page
			.getByRole('alertdialog')
			.getByRole('button', { name: 'Apply permissions' })
			.click()
		await expect(dialog).toHaveCount(0)
		await list.getByRole('button', { name: 'Refresh conversations' }).click()
		await expect(composer).toHaveCount(0)
		await expect(member.getByRole('log')).toContainText(
			'I can post through the Editors team.',
		)
	} finally {
		await other.close()
		clearAuthRateLimitsInE2eDatabase()
	}
	await page.setViewportSize({ width: 390, height: 760 })
	await button('Show conversations').click()
	const drawer = page.getByRole('dialog', { name: 'Conversations' })
	await expect(drawer).toBeVisible()

	await drawer.getByRole('button', { name: 'Design', exact: true }).click()
	await expect(drawer.getByText('Critique', { exact: true })).toHaveCount(0)
	await drawer.getByRole('button', { name: 'Close conversations' }).click()
	await page.setViewportSize({ width: 1440, height: 900 })
	await expect(button('Design')).toHaveAttribute('aria-expanded', 'false')
	await button('Engineering').click()
	await page.reload()
	await waitForClientHydration(page)
	await expect(button('Design')).toHaveAttribute('aria-expanded', 'false')
	await expect(button('Engineering')).toHaveAttribute('aria-expanded', 'false')
	await expect(button('Builds')).toBeVisible()
	await page.setViewportSize({ width: 390, height: 760 })
	await button('Show conversations').click()
	await drawer
		.getByRole('button', { name: 'Section settings for Engineering' })
		.click()
	const settings = page.getByRole('dialog', { name: 'Section settings' })
	await settings
		.getByRole('button', { name: 'Permissions', exact: true })
		.click()
	await expect(
		settings.getByRole('combobox', { name: 'Access for Editors' }),
	).toHaveValue('read')
	await waitForAnimationsToSettle(page)
	expect(
		await findAxeViolations(page, {
			include: '[role="dialog"][aria-label="Section settings"]',
		}),
	).toEqual([])
	await settings.getByRole('button', { name: 'Overview' }).click()
	await settings.getByRole('button', { name: 'Delete section' }).click()
	await page
		.getByRole('alertdialog')
		.getByRole('button', { name: 'Delete section' })
		.click()
	await expect(
		drawer.locator('[data-chat-section="room"] [data-conversation] bdi'),
	).toHaveText('Builds')
})
