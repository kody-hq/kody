import { randomUUID } from 'node:crypto'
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
