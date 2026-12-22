import { randomUUID } from 'node:crypto'
import { clearAuthRateLimitsInE2eDatabase } from './d1-utils.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

// Only simulated media. The test must never request the developer's real devices.
test.use({
	launchOptions: {
		args: [
			'--use-fake-device-for-media-stream',
			'--use-fake-ui-for-media-stream',
		],
	},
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
	expect(prompt).toContain('untrusted by default')
	await dialog
		.getByRole('button', { name: 'Close', exact: true })
		.last()
		.click()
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
		await message.fill('Use the sunset colors for the new scene?')
		await page
			.locator('input[type=file][aria-label="Attach files"]')
			.setInputFiles({
				name: 'palette.txt',
				mimeType: 'text/plain',
				buffer: Buffer.from('gold, coral, violet'),
			})
		await page.getByRole('button', { name: 'Ask a question' }).click()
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
		await page.getByRole('button', { name: /Start a thread on / }).click()
		const thread = page.getByRole('dialog', { name: 'Thread' })
		const ownerReply = thread.getByRole('textbox', { name: 'Reply in thread' })
		await ownerReply.fill('Keep the pier dark.')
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
		await expect(
			mobileThread.getByText('Shift + Enter for a new line'),
		).toBeHidden()
		await expect(
			mobileThread.getByRole('button', { name: 'Record video clip' }),
		).toBeVisible()
		await mobileThread.getByRole('button', { name: /Reply to / }).click()
		await mobileThread
			.getByRole('textbox', { name: 'Reply in thread' })
			.fill('The pier is ready.')
		await mobileThread.getByRole('button', { name: 'Send reply' }).click()
		await expect(thread.getByRole('log')).toContainText('The pier is ready.')
		await mobileThread.getByRole('button', { name: 'Close thread' }).click()
		await thread.getByRole('button', { name: 'Close thread' }).click()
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
			people.getByRole('button', { name: 'Delete conversation' }),
		).toHaveCount(0)
		await people.getByRole('button', { name: 'Leave conversation' }).click()
		await mobile
			.getByRole('alertdialog')
			.getByRole('button', { name: 'Leave conversation' })
			.click()
		await expect(mobile).not.toHaveURL(/\?room=/)
		await expect(page.getByText('1 online', { exact: true })).toBeVisible()
		await page.getByRole('button', { name: 'Delete conversation' }).click()
		const confirmation = page.getByRole('alertdialog')
		await confirmation.getByRole('button', { name: 'Cancel' }).click()
		await expect(page.getByLabel('Download recording')).toBeVisible()
		await page.getByRole('button', { name: 'Delete conversation' }).click()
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
		await page.getByRole('button', { name: 'Send message' }).click()
		await expect(
			page.getByRole('status').filter({ hasText: sent }),
		).toContainText('Sending')
		await expect(history).not.toContainText(sent)
		await expect(message).toHaveValue('')
		await message.pressSequentially(draft)
		failSend()
		const failure = page.getByRole('alert').filter({ hasText: sent })
		await expect(failure).toContainText('Send unconfirmed')
		await failure.getByRole('button', { name: 'Retry' }).click()
		await expect(history.getByText(sent, { exact: true })).toHaveCount(1)
		await expect(failure).toHaveCount(0)
		await expect(message).toHaveValue(draft)
		expect(sends).toBe(2)
		const posted = history.getByRole('article').filter({ hasText: sent })
		await posted.hover()
		await posted.getByRole('button', { name: 'Add reaction' }).click()
		await posted.getByRole('button', { name: 'Thumbs up' }).click()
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
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/chat')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create room', exact: true }).click()
	const dialog = page.getByRole('dialog')
	await dialog.getByLabel('Room name').fill('Field notes')
	await dialog.getByRole('button', { name: 'Create room' }).click()
	await expect(page).toHaveURL(/\?room=/)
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
	await dialog.getByRole('checkbox', { name: 'Include my microphone' }).check()
	await dialog.getByRole('button', { name: 'Start sharing' }).click()
	await expect(dialog.getByText(/Your tab is live/)).toBeVisible()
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
