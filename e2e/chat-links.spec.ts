import { randomUUID } from 'node:crypto'
import { toCrossJSONAsync } from 'seroval'
import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import { waitForAnimationsToSettle } from './page-settle.ts'
import {
	createRequestGate,
	expect,
	test,
	waitForClientHydration,
} from './playwright-utils.ts'
import { requestHasMutationDataFields } from './server-function-requests.ts'

test('mobile Chat unfurls only posted links without shifting the thread or contacting a player before Play', async ({
	page,
	login,
	seedE2eUser,
}) => {
	const username = 'links-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	executeE2eD1Command(
		"UPDATE users SET experiments_opt_in=1 WHERE stable_user_id='" +
			seedStableUserIdFromEmail(owner.email) +
			"'",
	)
	await login({ ...owner, mode: 'login' })
	await page.setViewportSize({ width: 410, height: 757 })
	await page.goto('/@' + username + '/-/chat')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create room', exact: true }).click()
	const dialog = page.getByRole('dialog')
	await dialog.getByLabel('Room name').fill('References')
	await dialog.getByRole('button', { name: 'Create room' }).click()
	await expect(page).toHaveURL(/\?room=/)
	const room_id = new URL(page.url()).searchParams.get('room')!
	const log = page.getByRole('log', { name: 'Conversation history' })
	const box = page.getByRole('textbox', { name: 'Message', exact: true })
	const send = page.getByRole('button', { name: 'Send message' })
	const post = 'https://twitter.com/RoomReader/status/123456789/photo/2?s=19'
	const video = 'https://youtu.be/QA0xYMAMjEg?si=share&t=1m30s'
	const images =
		'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
	const requests: Array<string> = []
	const metadata = createRequestGate()
	const postRequest = createRequestGate()
	const videoPost = createRequestGate()
	let embeds = 0
	await page.route('https://www.youtube-nocookie.com/**', (route) => {
		embeds++
		return route.fulfill({ contentType: 'text/html', body: 'Simulated player' })
	})
	await page.route('**/_serverFn/**', async (route) => {
		const request = route.request()
		const data = request.postData() ?? ''
		if (data.includes('RoomReader')) await postRequest.promise
		if (data.includes('QA0xYMAMjEg')) await videoPost.promise
		if (
			!requestHasMutationDataFields(request, { orgSlug: username, room_id }) ||
			!data.includes('"slot"')
		)
			return route.fallback()
		const index = requests.push(data) - 1
		await metadata.promise
		const result =
			[
				{
					title: 'Ada Reader',
					description: 'People want their agents to join the same room.',
					site: 'X',
				},
				{
					title: 'How rooms work',
					site: 'Field notes',
					image: images,
					description: 'A short guide to working together.',
				},
				{ title: 'Recording demo', site: 'YouTube', image: images },
				null,
				{ title: 'Fix the print margin', site: 'GitHub' },
			][index] ?? null
		return route.fulfill({
			headers: {
				'content-type': 'application/json',
				'x-tss-serialized': 'true',
			},
			body: JSON.stringify(await toCrossJSONAsync({ result })),
		})
	})
	await box.fill(post + '\n\nDiscuss with @' + username)
	// Opening a room slides the organization rail away on mobile. Let the
	// conversation reach its full width before measuring the first post.
	await waitForAnimationsToSettle(page)
	expect(requests).toHaveLength(0)
	const card = log.locator('[data-chat-link=x]')
	let before
	try {
		await send.click()
		const outgoing = log.getByRole('status').filter({ hasText: post })
		await expect(outgoing.locator('[data-chat-link=x]')).toBeVisible()
		await page.evaluate(() => document.fonts.ready.then(() => null))
		before = await card.boundingBox()
		expect(requests).toHaveLength(0)
	} finally {
		postRequest.resolve()
	}
	await expect.poll(() => requests.length).toBe(1)
	await expect(
		log.getByRole('article').locator('[data-chat-link=x]'),
	).toBeVisible()
	expect(await card.boundingBox()).toEqual(before)
	metadata.resolve()
	await expect(card).toContainText('People want their agents')
	await expect(card).toContainText('Ada Reader')
	expect(await card.boundingBox()).toEqual(before)
	await expect(card.getByRole('link')).toHaveAttribute('href', post)
	await expect(card.getByRole('link')).toHaveAttribute('rel', /noreferrer/)
	await expect(log.getByRole('link', { name: post, exact: true })).toHaveText(
		post,
	)
	expect(requests[0]).not.toContain('twitter.com')
	await box.fill(
		'https://example.com/guide. https://example.com/sign-in?token=skip',
	)
	await send.click()
	const web = log.locator('[data-chat-link=web]')
	await expect(web).toContainText('How rooms work')
	await expect(web.locator('img')).toHaveAttribute('src', images)
	await expect(web).toContainText('example.com')
	await box.fill(video)
	const youtube = log.locator('[data-chat-link=youtube]')
	let reserved
	try {
		await send.click()
		// Let Chat scroll the new row into view before comparing its position.
		await expect(youtube).toBeInViewport({ ratio: 0.99 })
		await expect(youtube.getByRole('button')).toHaveCount(0)
		expect(requests).toHaveLength(2)
		reserved = await youtube.boundingBox()
	} finally {
		videoPost.resolve()
	}
	const play = youtube.getByRole('button', { name: 'Play Recording demo' })
	await expect(play).toBeVisible()
	expect(await youtube.boundingBox()).toEqual(reserved)
	expect(embeds).toBe(0)
	await expect(youtube.locator('iframe')).toHaveCount(0)
	const posterHeight = await youtube.evaluate(
		(node) => node.getBoundingClientRect().height,
	)
	await play.press('Enter')
	await expect(youtube.locator('iframe')).toHaveAttribute(
		'src',
		/^https:\/\/www\.youtube-nocookie\.com\/embed\/QA0xYMAMjEg\?/,
	)
	await expect.poll(() => embeds).toBe(1)
	const frame = await youtube.locator('iframe').getAttribute('src')
	expect(new URL(frame!).searchParams.get('start')).toBe('90')
	expect(
		await youtube.evaluate((node) => node.getBoundingClientRect().height),
	).toBe(posterHeight)
	const pull = 'https://github.com/org/example/pull/12'
	await box.fill(pull)
	await send.click()
	const github = log.locator('[data-chat-link=github]')
	await expect(github).toContainText('Pull request #12')
	await expect(github.getByRole('link')).toHaveAttribute('href', pull)
	await expect.poll(() => requests.length).toBe(4)
	await expect(github).not.toHaveAttribute('aria-busy', 'true')
	// A missing preview expires before its successful neighbors. Activation
	// refreshes the visible page after checking the signed-in identity.
	await page.clock.setFixedTime(new Date(Date.now() + 65000))
	await page.evaluate(() => window.dispatchEvent(new Event('focus')))
	await expect(github).toContainText('Fix the print margin')
	expect(requests).toHaveLength(5)
	await page.clock.setFixedTime(new Date())
	expect(
		await log.evaluate((el) => el.scrollWidth - el.clientWidth),
	).toBeLessThanOrEqual(1)
	await page.reload()
	await waitForClientHydration(page)
	await expect(github).toBeVisible()
	await expect(youtube.locator('iframe')).toHaveCount(0)
})
