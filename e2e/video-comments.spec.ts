import { randomUUID } from 'node:crypto'
import { test, expect, waitForClientHydration } from './playwright-utils.ts'

test('video comments persist and seek from the scrubber and discussion list', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = `video-review-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	await page.goto(`/@${username}/-/files`)
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	const chooser = page.waitForEvent('filechooser')
	await page.getByRole('menuitem', { name: 'Upload files' }).click()
	await (await chooser).setFiles('e2e/fixtures/files/launch.webm')
	await page
		.getByRole('region', { name: 'Uploads' })
		.getByRole('link', { name: 'Open', exact: true })
		.click()

	const scrubber = page.getByRole('slider', { name: 'Video progress' })
	await expect(scrubber).toBeEnabled()

	const video = page.locator('video')
	await video.click({ position: { x: 20, y: 20 } })
	await page.keyboard.press('End')
	await expect(scrubber).toHaveValue('1000')
	await page.keyboard.press('5')
	await expect(scrubber).toHaveValue('500')
	await page.keyboard.press('Home')
	await expect(scrubber).toHaveValue('0')
	await page.keyboard.press('m')
	await expect(page.getByRole('button', { name: 'Unmute' })).toBeVisible()
	await page.keyboard.press('m')
	await page.keyboard.press('Shift+>')
	await expect(page.getByLabel('Playback speed 1.25x')).toBeVisible()
	await page.keyboard.press('Shift+<')
	await expect(page.getByLabel('Playback speed 1.25x')).toHaveCount(0)

	await page.keyboard.press('Shift+?')
	const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
	await expect(
		shortcuts.getByRole('heading', { name: 'Global', exact: true }),
	).toBeVisible()
	await expect(shortcuts.getByText('Go to overview')).toBeVisible()
	await expect(shortcuts.locator('details summary').first()).toContainText(
		'Video and audio player',
	)
	await expect(shortcuts.locator('details[open] summary')).toContainText([
		'Video and audio player',
	])
	await expect(shortcuts.getByText('Comment at the current time')).toBeVisible()
	await page.keyboard.press('5')
	await page.keyboard.press('Escape')
	await expect(shortcuts).not.toBeVisible()
	await expect(scrubber).toHaveValue('0')
	await scrubber.fill('500')
	await page.keyboard.press('c')
	const rail = page.getByRole('complementary', { name: 'File comments' })
	await rail
		.getByRole('combobox', { name: 'New comment', exact: true })
		.fill('Hold this frame a little longer.')
	await rail.getByRole('button', { name: 'Post comment' }).click()
	const posted = rail
		.getByRole('article', { name: /^Comment by / })
		.getByText('Hold this frame a little longer.', { exact: true })
	await expect(posted).toBeVisible()
	await expect(
		rail.getByRole('combobox', { name: 'Reply to discussion' }),
	).toBeFocused()
	await posted.click()
	await page.keyboard.press('Shift+?')
	await expect(shortcuts.locator('details[open] summary')).toContainText([
		'Video and audio player',
		'Comments',
	])
	await page.keyboard.press('Shift+?')
	await expect(shortcuts).not.toBeVisible()

	await page.reload()
	await expect(scrubber).toBeEnabled()
	await page
		.getByRole('button', { name: 'Jump to comment at 0:00.5', exact: true })
		.click()
	await expect(posted).toBeVisible()
	await expect(scrubber).toHaveValue('500')
	await rail.getByRole('button', { name: 'All discussions' }).click()
	await scrubber.press('Home')
	await rail
		.getByRole('button', { name: /Open discussion .* at 0:00\.5/ })
		.click()
	await expect(scrubber).toHaveValue('500')
})
