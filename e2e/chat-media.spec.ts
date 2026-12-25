import { randomUUID } from 'node:crypto'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test.use({
	viewport: { width: 360, height: 740 },
	isMobile: true,
	hasTouch: true,
})

test('a mobile conversation plays private clips on demand and keeps shortcuts local to the focused player', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'clips-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/chat')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Turn on Kody Chat' }).click()
	await page.getByRole('button', { name: 'Create room', exact: true }).click()
	const dialog = page.getByRole('dialog')
	await dialog.getByLabel('Room name').fill('Sound check')
	await dialog.getByRole('button', { name: 'Create room' }).click()

	const requests: Array<string> = []
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (path.startsWith('/chat-assets/')) requests.push(path)
	})
	const message = page.getByRole('textbox', { name: 'Message', exact: true })
	await message.fill('Check the timing.')
	const chooser = page.waitForEvent('filechooser')
	await page.getByRole('button', { name: 'Message tools' }).tap()
	await page.getByRole('menuitem', { name: 'Attach files' }).tap()
	const files = await chooser
	await files.setFiles([
		'e2e/fixtures/files/tone.wav',
		'e2e/fixtures/files/launch.webm',
	])
	for (const [file, player] of [
		['tone.wav', 'Audio player'],
		['launch.webm', 'Video player'],
	] as const) {
		await page.getByRole('button', { name: 'Preview ' + file }).tap()
		await expect(dialog.getByRole('group', { name: player })).toBeVisible()
		await dialog
			.getByRole('button', { name: 'Close', exact: true })
			.last()
			.tap()
		await expect(dialog).toBeHidden()
	}
	await page.getByRole('button', { name: 'Send message' }).tap()

	const history = page.getByRole('log')
	const audio = history.getByRole('group', { name: 'Audio player' })
	const video = history.getByRole('group', { name: 'Video player' })
	const audioTrack = audio.getByRole('slider', { name: 'Audio progress' })
	const videoTrack = video.getByRole('slider', { name: 'Video progress' })
	await expect(audioTrack).toBeDisabled()
	await expect(videoTrack).toBeDisabled()
	const audioDownload = history.getByRole('link', { name: 'Download tone.wav' })
	const videoDownload = history.getByRole('link', {
		name: 'Download launch.webm',
	})
	await expect(audioDownload).toBeVisible()
	await expect(videoDownload).toBeVisible()
	const height = await video.evaluate((el) => el.getBoundingClientRect().height)
	await video.getByRole('button', { name: 'Play' }).press('m')
	await expect(video.getByRole('button', { name: 'Unmute' })).toBeVisible()
	await expect(audio.getByRole('button', { name: 'Mute' })).toBeVisible()
	expect(requests).toEqual([])

	const clip = video.getByLabel('launch.webm')
	await expect(clip).toHaveJSProperty('controls', false)
	await expect(clip).toHaveAttribute('preload', 'none')
	await video.getByRole('button', { name: 'Play' }).tap()
	await expect(videoTrack).toBeEnabled()
	await expect(clip).toHaveJSProperty('ended', true)
	await videoTrack.press('5')
	await expect(videoTrack).toHaveValue('500')
	expect(await video.evaluate((el) => el.getBoundingClientRect().height)).toBe(
		height,
	)
	expect(new Set(requests)).toEqual(
		new Set([await videoDownload.getAttribute('href')]),
	)
	await audio.getByRole('button', { name: 'Mute' }).tap()
	await audio.getByRole('button', { name: 'Play' }).press('k')
	await expect(audioTrack).toBeEnabled()
	await expect.poll(() => audioTrack.inputValue()).not.toBe('0')
	await expect(videoTrack).toHaveValue('500')
	expect(requests).toContain(await audioDownload.getAttribute('href'))
	await page.setViewportSize({ width: 320, height: 440 })
	await message.pressSequentially('mk 5')
	await expect(message).toHaveValue('mk 5')
	await expect(audio.getByRole('button', { name: 'Unmute' })).toBeVisible()
	await expect(videoTrack).toHaveValue('500')
	expect(await history.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
		true,
	)

	// A later message belongs to the same gallery. Audio stays inline.
	await page
		.locator('input[type=file]')
		.setInputFiles('packages/worker/public/images/kody-app-icon.png')
	await page.getByRole('button', { name: 'Send message' }).tap()
	const photo = history.getByRole('button', { name: 'View kody-app-icon.png' })
	// Keep the short clip running until opening the photo pauses it.
	await clip.evaluate(async (node: HTMLVideoElement) => {
		node.loop = true
		node.muted = false
		await node.play()
	})
	await expect(clip).toHaveJSProperty('paused', false)
	await photo.tap()
	await expect(clip).toHaveJSProperty('paused', true)
	const viewer = page.getByRole('dialog', { name: 'Chat media' })
	await expect(viewer).toBeVisible()
	await expect(viewer).toHaveCSS('height', '440px')
	await expect(viewer.getByText('2 / 2')).toBeVisible()
	const zoom = viewer.getByRole('button', { name: 'Zoom in' })
	const counter = viewer.getByText('2 / 2')
	const next = viewer.getByRole('button', { name: 'Next' })
	await expect(counter).toHaveCSS('opacity', '0')
	await expect(next).toHaveCSS('pointer-events', 'none')
	await expect(zoom).toHaveCSS('pointer-events', 'none')
	const image = viewer.getByRole('img', { name: 'kody-app-icon.png' })
	await image.tap()
	await expect(counter).toHaveCSS('opacity', '1')
	await zoom.tap()
	await expect(viewer.getByRole('button', { name: 'Zoom out' })).toBeEnabled()
	await viewer.getByRole('button', { name: 'Zoom out' }).tap()
	await page.keyboard.press('Escape')
	await expect(viewer).toBeHidden()
	await clip.tap()
	await expect(viewer.getByText('1 / 2')).toBeVisible()
	await expect(viewer.locator('video')).toHaveJSProperty('controls', true)
	await expect(clip).toHaveJSProperty('paused', true)
	const activeVideo = viewer.locator('video')
	await expect
		.poll(() =>
			activeVideo.evaluate((node: HTMLVideoElement) => node.readyState),
		)
		.toBeGreaterThan(0)
	await activeVideo.evaluate((node: HTMLVideoElement) => {
		node.pause()
		node.muted = true
		node.playbackRate = 1.5
		node.currentTime = 0.42
	})
	await viewer.getByRole('button', { name: 'Next' }).tap()
	await expect(activeVideo).toHaveCount(0)
	await viewer.getByRole('button', { name: 'Previous' }).tap()
	await expect(activeVideo).toHaveJSProperty('muted', true)
	await expect(activeVideo).toHaveJSProperty('playbackRate', 1.5)
	await expect(activeVideo).toHaveJSProperty('paused', true)
	await expect
		.poll(() =>
			activeVideo.evaluate((node: HTMLVideoElement) => node.currentTime),
		)
		.toBeCloseTo(0.42)
	await activeVideo.tap({ trial: true })
	const expanded = await activeVideo.elementHandle()
	// Swipe across the video, clear of the navigation arrows and scrubber.
	const bounds = await expanded!.boundingBox()
	if (!bounds) throw new Error('The expanded video is not visible')
	const point = (fraction: number) => ({
		x: bounds.x + bounds.width * fraction,
		y: bounds.y + bounds.height / 3,
	})
	const center = point(0.5)
	await page.touchscreen.tap(center.x, center.y)
	await expect(next).toHaveCSS('opacity', '0')
	const touch = await page.context().newCDPSession(page)
	await touch.send('Input.dispatchTouchEvent', {
		type: 'touchStart',
		touchPoints: [point(0.75)],
	})
	for (const x of [0.65, 0.5, 0.35, 0.2]) {
		await touch.send('Input.dispatchTouchEvent', {
			type: 'touchMove',
			touchPoints: [point(x)],
		})
	}
	await touch.send('Input.dispatchTouchEvent', {
		type: 'touchEnd',
		touchPoints: [],
	})
	await touch.detach()
	await expect
		.poll(() =>
			expanded!.evaluate(
				(node) => !node.isConnected && !node.hasAttribute('src'),
			),
		)
		.toBe(true)
	await expect(viewer.getByText('2 / 2')).toBeVisible()
	// The counter changes at the start of the slide animation.
	await expect(
		viewer.getByRole('img', { name: 'kody-app-icon.png' }),
	).toBeInViewport({ ratio: 1 })
	await expect(counter).toHaveCSS('opacity', '0')
	await image.tap()
	await expect(counter).toHaveCSS('opacity', '1')
	await viewer.getByRole('button', { name: 'Close', exact: true }).tap()
	await expect(viewer).toBeHidden()

	// The original element must give up the private response even if the
	// browser keeps it alive after the room disappears.
	const original = await clip.elementHandle()
	await page
		.getByRole('button', { name: 'Conversation options for Sound check' })
		.tap()
	await page.getByRole('menuitem', { name: 'Delete conversation' }).tap()
	await page.getByRole('button', { name: 'Delete for everyone' }).tap()
	await expect
		.poll(() =>
			original!.evaluate((el) => !el.isConnected && !el.hasAttribute('src')),
		)
		.toBe(true)
})
