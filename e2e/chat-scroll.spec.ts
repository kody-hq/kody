import { randomUUID } from 'node:crypto'
import {
	createRequestGate,
	expect,
	test,
	waitForClientHydration,
	type Locator,
	type Page,
	type Request,
	type Route,
} from './playwright-utils.ts'
import { requestHasDataFields } from './server-function-requests.ts'

test.beforeEach(async ({ page, seedE2eUser, login }) => {
	const username = 'reader-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.setViewportSize({ width: 1440, height: 520 })
	await page.emulateMedia({ reducedMotion: 'reduce' })
	await page.goto('/@' + username + '/-/chat')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Turn on Kody Chat' }).click()
	await page.getByRole('button', { name: 'Create room', exact: true }).click()
	const dialog = page.getByRole('dialog')
	await dialog.getByLabel('Room name').fill('Planning')
	await dialog.getByRole('button', { name: 'Create room' }).click()
	await expect(page).toHaveURL(/\?room=/)
})

test('following a quoted reply scrolls only its own Chat history', async ({
	page,
}) => {
	const chat = page.getByRole('region', { name: 'Kody Chat' })
	const room = page.getByRole('log', { name: 'Conversation history' })
	const roomTop = () => room.evaluate((node) => node.scrollTop)
	await expect(chat).toBeInViewport({ ratio: 1 })
	// Even on a short desktop, the workspace should fit the viewport.
	expect(
		await page.evaluate(
			() => document.documentElement.scrollHeight - innerHeight,
		),
	).toBe(0)
	// Give the document room to scroll independently of each history.
	await page.evaluate(() => {
		document.body.style.minHeight = '150vh'
	})

	async function checkQuote(history: Locator, composer: Locator) {
		const posts = history.getByRole('article')
		const question = 'What happens if the plan changes?'
		const original = posts.filter({ hasText: question }).first()
		const quote = posts.last().getByRole('button', { name: question })

		async function send(text: string) {
			await composer.fill(text)
			await composer.press('Enter')
			await expect(posts.last()).toContainText(text.trim())
		}
		async function reply(text: string) {
			await original.hover()
			await original.getByRole('button', { name: /Reply to / }).click()
			await send(text)
		}

		await send('Background notes\n'.repeat(36))
		await send(question)
		await reply('We can adjust it tomorrow.')
		await expect(original).toBeInViewport({ ratio: 1 })
		const before = await original.boundingBox()
		await quote.click()
		await expect(original).toBeFocused()
		expect(await original.boundingBox()).toEqual(before)
		await expect(chat).toBeInViewport({ ratio: 1 })

		await send('More background notes\n'.repeat(36))
		await reply('The new plan is ready.')
		await expect(original).not.toBeInViewport()
		const previousRoomTop = await roomTop()
		await quote.press('Enter')
		await expect(original).toBeFocused()
		await expect(original).toBeInViewport({ ratio: 1 })
		await expect(chat).toBeInViewport({ ratio: 1 })
		if (history !== room) expect(await roomTop()).toBe(previousRoomTop)
		return original
	}

	const root = await checkQuote(
		room,
		page.getByRole('textbox', { name: 'Message', exact: true }),
	)
	await root.hover()
	await root.getByRole('button', { name: /Start a thread on/ }).click()
	const thread = page.getByRole('dialog', { name: 'Thread' })
	await checkQuote(
		thread.getByRole('log', { name: 'Thread replies' }),
		thread.getByRole('textbox', { name: 'Reply in thread' }),
	)
})

async function messageSequence(post: Locator) {
	return Number((await post.getAttribute('id'))!.split('-').at(-1))
}

// Reload with one quote inside the latest 50 messages and one outside.
async function quotedHistory(page: Page, pane: 'room' | 'thread') {
	const room = page.getByRole('log', { name: 'Conversation history' })
	const message = page.getByRole('textbox', { name: 'Message', exact: true })
	const thread = page.getByRole('dialog', { name: 'Thread' })
	const url = new URL(page.url())
	const inThread = pane === 'thread'
	const container = inThread ? thread : room
	if (inThread) {
		await message.fill('Planning notes')
		await message.press('Enter')
		const root = room.getByRole('article')
		const id = await messageSequence(root)
		await root.hover()
		await root.getByRole('button', { name: /Start a thread on/ }).click()
		url.searchParams.set('focus', 'thread-' + id)
	}
	const composer = inThread
		? thread.getByRole('textbox', { name: 'Reply in thread' })
		: message
	const posts = (inThread ? thread.getByRole('log') : room).getByRole('article')
	const post = (note: string) =>
		posts.filter({ has: page.getByText(note, { exact: true }) }).first()
	for (let i = 1; i <= 50; i++) {
		await composer.fill('Note ' + i)
		await composer.press('Enter')
	}
	await expect(posts).toHaveCount(50)
	for (const [index, note] of ['Note 2', 'Note 26'].entries()) {
		const original = post(note)
		await original.hover()
		await original.getByRole('button', { name: /Reply to / }).click()
		await composer.fill('Can you clarify ' + note + '?')
		await composer.press('Enter')
		await expect(posts).toHaveCount(51 + index)
	}
	const earlierSequence = await messageSequence(post('Note 2'))
	await page.goto(url.href)
	await waitForClientHydration(page)
	await expect(posts).toHaveCount(50)
	return {
		container,
		posts,
		post,
		earlierSequence,
		recent: posts.getByRole('button', { name: 'Note 26' }),
		earlier: posts.getByRole('button', { name: 'View earlier message' }),
	}
}

function historyRequest(page: Page, fields: Record<string, number>) {
	const room_id = new URL(page.url()).searchParams.get('room')!
	return (request: Request) =>
		requestHasDataFields(request, { room_id, ...fields })
}

async function holdHistory(page: Page, fields: Record<string, number>) {
	const matches = historyRequest(page, fields)
	const release = createRequestGate()
	await page.route('**/_serverFn/**', async (route) => {
		if (matches(route.request())) await release.promise
		await route.fallback()
	})
	return { started: page.waitForRequest(matches), release: release.resolve }
}

async function selectDuringLookup(
	page: Page,
	{
		container,
		earlier,
		earlierSequence,
	}: Awaited<ReturnType<typeof quotedHistory>>,
	quote: Locator,
	selected: Locator,
	trigger = earlier,
) {
	const older = container.getByRole('button', { name: 'Earlier replies' })
	// Background refreshes also use an after cursor but request a full page.
	const lookup = await holdHistory(page, {
		after: earlierSequence - 1,
		limit: 1,
	})
	let request: Request
	try {
		await trigger.click()
		request = await lookup.started
		await expect(older).toBeDisabled()
		await quote.click()
		await expect(selected).toBeFocused()
		await expect(older).toBeEnabled()
	} finally {
		lookup.release()
	}
	const response = await request.response()
	expect(response?.ok()).toBe(true)
	await response?.finished()
	await expect(earlier).toBeAttached()
	await expect(selected).toBeFocused()
	await expect(selected).toBeInViewport({ ratio: 1 })
}

async function expectReplyTracksPreview(posts: Locator, selected: Locator) {
	await expect(selected).toBeFocused()
	await expect(selected).toBeInViewport({ ratio: 1 })
	await posts.first().evaluate(async (node) => {
		// Let the browser deliver the previous programmatic scroll first.
		await new Promise(requestAnimationFrame)
		await new Promise(requestAnimationFrame)
		node.style.minHeight =
			node.getBoundingClientRect().height + innerHeight + 'px'
	})
	await expect(selected).toBeInViewport({ ratio: 1 })
	await expect(selected).toBeFocused()
}

test('a slow thread quote cannot take focus back from a later selection', async ({
	page,
}) => {
	const thread = await quotedHistory(page, 'thread')
	await selectDuringLookup(page, thread, thread.recent, thread.post('Note 26'))
})

test('following a room quote while a linked thread opens keeps its first page and draft', async ({
	page,
}) => {
	const room = page.getByRole('log', { name: 'Conversation history' })
	const message = page.getByRole('textbox', { name: 'Message', exact: true })
	await message.fill('Opening notes')
	await message.press('Enter')
	const root = room.getByRole('article').first()
	const id = await messageSequence(root)
	await root.hover()
	await root.getByRole('button', { name: /Reply to / }).click()
	await message.fill('See the notes')
	await message.press('Enter')
	const quote = room.getByRole('button', { name: 'Opening notes' })
	await expect(quote).toBeVisible()
	await root.hover()
	await root.getByRole('button', { name: /Start a thread on/ }).click()
	const thread = page.getByRole('dialog', { name: 'Thread' })
	const draft = thread.getByRole('textbox', { name: 'Reply in thread' })
	const replies = thread.getByRole('log').getByRole('article')
	await draft.fill('Detailed notes\n'.repeat(36))
	await draft.press('Enter')
	const reply = await messageSequence(replies.first())
	const url = new URL(page.url())
	url.searchParams.set('focus', `thread-${id}-message-${reply}`)
	const matches = historyRequest(page, { thread_id: id })
	const requests: Array<Request> = []
	page.on('request', (request) => {
		if (matches(request)) requests.push(request)
	})
	const opening = await holdHistory(page, { thread_id: id })
	const top = () =>
		thread.locator('[data-chat-scroller]').evaluate((node) => node.scrollTop)
	try {
		await page.goto(url.href)
		await opening.started
		await draft.fill('Still editing')
		await quote.click()
		await expect(root).toBeFocused()
		expect(await top()).toBe(0)
	} finally {
		opening.release()
	}
	await expect(replies).toHaveCount(1)
	await expect(root).toBeFocused()
	await expect(draft).toHaveValue('Still editing')
	expect(requests).toHaveLength(1)
	expect(await top()).toBe(0)
})

test('following a room quote cancels a pending thread jump in place', async ({
	page,
}) => {
	const thread = await quotedHistory(page, 'thread')
	const room = page.getByRole('log', { name: 'Conversation history' })
	const composer = page.getByRole('textbox', { name: 'Message', exact: true })
	const question = 'Which room should we use?'
	await composer.fill(question)
	await composer.press('Enter')
	const original = room
		.getByRole('article')
		.filter({ hasText: question })
		.first()
	await original.hover()
	await original.getByRole('button', { name: /Reply to / }).click()
	await composer.fill('The planning room.')
	await composer.press('Enter')
	const quote = room.getByRole('button', { name: question })
	await expect(quote).toBeVisible()

	const draft = thread.container.getByRole('textbox', {
		name: 'Reply in thread',
	})
	await draft.fill('Still editing')
	const top = () =>
		thread.earlier.evaluate((node) => node.getBoundingClientRect().top)
	await thread.earlier.hover()
	const bottom = await top()
	await page.mouse.wheel(0, -32)
	await expect.poll(top).toBeGreaterThan(bottom + 25)
	const before = await top()
	await selectDuringLookup(page, thread, quote, original)
	expect(await top()).toBe(before)
	await expect(draft).toHaveValue('Still editing')

	// A cancelled retry must not leave resize handling paused for the next quote.
	const lookup = historyRequest(page, {
		after: thread.earlierSequence - 1,
		limit: 1,
	})
	const fail = (route: Route) =>
		lookup(route.request()) ? route.abort('failed') : route.fallback()
	await page.route('**/_serverFn/**', fail)
	await thread.earlier.click()
	const retry = thread.container.getByRole('button', { name: 'Try again' })
	await expect(retry).toBeVisible()

	// A failed lookup can still receive its reply live. Drop the old target
	// when the reader chooses a room quote, even before they retry.
	await quote.click()
	await expect(original).toBeFocused()
	await expect(retry).toHaveCount(0)
	await thread.earlier.click()
	await expect(retry).toBeVisible()
	await page.unroute('**/_serverFn/**', fail)
	await selectDuringLookup(page, thread, quote, original, retry)
	await thread.recent.click()
	await expectReplyTracksPreview(thread.posts, thread.post('Note 26'))

	// The same lookup can be requested again after cancellation.
	await thread.earlier.click()
	await expect(thread.post('Note 2')).toBeFocused()
})

test('a thread quote stays visible when a preview grows after pagination', async ({
	page,
}) => {
	const { container, posts, earlier, post } = await quotedHistory(
		page,
		'thread',
	)
	const before = await messageSequence(posts.first())
	const original = post('Note 2')
	await earlier.click()
	await expect(original).toBeFocused()
	const history = await holdHistory(page, { before })
	try {
		await container.getByRole('button', { name: 'Earlier replies' }).click()
		await history.started
		await earlier.click()
		await expect(original).toBeFocused()
	} finally {
		history.release()
	}
	await expect(posts).toHaveCount(52)
	await expectReplyTracksPreview(posts, original)
})

for (const pane of ['room', 'thread'] as const) {
	test(
		'loading older messages preserves focus and position in the ' + pane,
		async ({ page }) => {
			const { container, posts, post, recent, earlier } = await quotedHistory(
				page,
				pane,
			)
			const inThread = pane === 'thread'
			const original = post(inThread ? 'Note 2' : 'Note 26')
			const quote = inThread ? earlier : recent
			// A separately fetched quote appears above the regular history.
			const before = await messageSequence(posts.first())
			if (inThread) {
				await quote.click()
				await expect(original).toBeFocused()
			}

			const history = await holdHistory(page, { before })
			const top = () =>
				original.evaluate((node) => node.getBoundingClientRect().top)
			let selectedTop: number
			try {
				await container
					.getByRole('button', {
						name: inThread ? 'Earlier replies' : 'Load older messages',
					})
					.click()
				await history.started
				await quote.click()
				await expect(original).toBeFocused()
				await expect(original).toBeInViewport({ ratio: 1 })
				// Simulate a preview loading above the quote before the reader scrolls.
				await container
					.getByRole('article')
					.first()
					.evaluate((node) => {
						node.style.minHeight =
							node.getBoundingClientRect().height + 96 + 'px'
					})
				const jumpTop = await top()
				await original.hover()
				await page.mouse.wheel(0, 60)
				await expect.poll(top).toBeLessThan(jumpTop - 50)
				selectedTop = await top()
			} finally {
				history.release()
			}
			await expect(posts).toHaveCount(52)
			await expect(original).toBeFocused()
			await expect(original).toBeInViewport({ ratio: 1 })
			// Grouping consecutive messages may change the number of author headings.
			expect(Math.abs((await top()) - selectedTop)).toBeLessThanOrEqual(1)
		},
	)
}
