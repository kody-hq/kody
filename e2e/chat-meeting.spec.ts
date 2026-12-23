import { randomUUID } from 'node:crypto'
import { connectAppMcpClient } from '../tools/mcp-oauth-client.ts'
import { readApiResult } from '../tools/control-kody/mcp-tool-result.ts'
import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import {
	observeLayoutShifts,
	waitForAnimationsToSettle,
} from './page-settle.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('a mobile participant can address one bot from its name and a transcriber can bring it into the same live meeting thread', async ({
	page,
	baseURL,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(120_000)
	const username = 'meeting-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	executeE2eD1Command(
		`UPDATE users SET experiments_opt_in=1 WHERE stable_user_id='${seedStableUserIdFromEmail(owner.email)}'`,
	)
	await login({ ...owner, mode: 'login' })
	await page.setViewportSize({ width: 410, height: 757 })
	await page.goto('/@' + username + '/-/chat')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create room', exact: true }).click()
	const dialog = page.getByRole('dialog')
	await dialog.getByLabel('Room name').fill('Morning sync')
	await dialog.getByRole('button', { name: 'Create room' }).click()
	await expect(page).toHaveURL(/\?room=/)
	const room_id = new URL(page.url()).searchParams.get('room')!
	const log = page.getByRole('log', { name: 'Conversation history' })
	const box = page.getByRole('textbox', { name: 'Message', exact: true })
	await using helper = await connectAppMcpClient(baseURL!, owner, {
		clientName: 'Meeting helper',
	})
	await using producer = await connectAppMcpClient(baseURL!, owner, {
		clientName: 'Live captions',
	})
	const api = async (
		connection: typeof helper,
		operationId: string,
		data: Record<string, unknown> = {},
	) =>
		readApiResult(
			await connection.client.callTool({
				name: 'api',
				arguments: { operationId, params: { room_id, ...data } },
			}),
		)
	await api(helper, 'chatJoin', { name: 'Marley' })
	const { self, accountActorId } = (await api(helper, 'chatRead')) as {
		self: { id: string }
		accountActorId: string
	}
	expect(self.id).not.toEqual(accountActorId)
	await api(helper, 'chatSend', { text: 'Ready when you are.' })
	const agent = log
		.getByRole('article')
		.filter({ hasText: 'Ready when you are.' })
	await expect(agent).toBeVisible()
	await expect(agent).not.toContainText(/untrusted/i)
	await box.fill('Please check this')
	await box.evaluate((node: HTMLTextAreaElement) =>
		node.setSelectionRange(7, 7),
	)
	await agent.getByRole('button', { name: 'Mention @marley' }).click()
	await expect(box).toBeFocused()
	await expect(box).toHaveValue('Please @marley check this')
	await expect
		.poll(() =>
			box.evaluate((node: HTMLTextAreaElement) => node.selectionStart),
		)
		.toBe(15)
	// Renaming the selected bot updates its label, never the surrounding
	// timestamps, badge, message or input. Check a name that used to wrap.
	await page.evaluate(() => document.fonts.ready.then(() => null))
	await waitForAnimationsToSettle(page)
	const metadata = () =>
		agent.evaluate((article) =>
			[
				...document.querySelectorAll('[role="log"] time'),
				article.querySelector('[dir=auto]')!,
			].map((node) => {
				const { x, y, width, height } = node.getBoundingClientRect()
				return [x, y, width, height]
			}),
		)
	const before = await metadata()
	const renameShifts = await observeLayoutShifts(page)
	await api(helper, 'chatJoin', { name: 'Marley Cartography and Field Notes' })
	await expect(
		agent.getByRole('button', {
			name: /^Mention @marley-cartography/,
		}),
	).toHaveText('Marley Cartography and Field Notes')
	expect(await metadata()).toEqual(before)
	await api(helper, 'chatJoin', { name: 'Marley Two' })
	await expect(page.getByText('@marley is now @marley-two')).toBeVisible()
	await expect(
		agent.getByRole('button', { name: 'Mention @marley-two' }),
	).toHaveText('Marley Two')
	expect(await renameShifts()).toEqual([])
	await expect(
		page.getByRole('button', { name: 'Send message' }),
	).toBeDisabled()
	await page.getByRole('button', { name: 'Choose again' }).click()
	await expect(box).toBeFocused()
	await expect(box).toHaveValue('Please @marley check this')
	await box.press('Enter')
	await expect(box).toHaveValue('Please @marley-two check this')
	await expect(page.getByRole('button', { name: 'Send message' })).toBeEnabled()
	await box.fill('@mar')
	await page.getByRole('option', { name: /Marley Two.*@marley-two/ }).click()
	await expect(box).toHaveValue('@marley-two ')
	await box.pressSequentially('Take notes')
	const sendShifts = await observeLayoutShifts(page)
	await page.getByRole('button', { name: 'Send message' }).click()
	await expect(
		log.getByRole('article').filter({ hasText: 'Take notes' }),
	).toBeVisible()
	expect(await sendShifts()).toEqual([])
	const target = { handle: 'marley-two', participant_id: self.id }
	expect(
		await api(helper, 'chatRead', { notifications_only: true }),
	).toMatchObject({
		events: [{ botMentions: [target], actor: { id: accountActorId } }],
	})
	expect(
		await api(producer, 'chatRead', { notifications_only: true }),
	).toMatchObject({ events: [] })
	await box.fill('Keep my draft')
	await box.evaluate((node: HTMLTextAreaElement) =>
		node.setSelectionRange(5, 7),
	)
	await page.getByRole('button', { name: 'Show participants' }).click()
	const people = page.getByRole('dialog', { name: 'Participants' })
	await people
		.getByRole('button', { name: 'Mention @' + username, exact: true })
		.click()
	await expect(people).toBeHidden()
	await expect(box).toHaveValue('Keep @' + username + ' draft')
	await expect(box).toBeFocused()
	const stream_id = randomUUID()
	const speak = (index: number, text: string) =>
		api(producer, 'chatStream', {
			stream_id,
			index,
			final: false,
			...(index === 0
				? { voice_targets: [target], title: 'Morning meeting' }
				: {}),
			cues: [
				{
					text,
					speaker: {
						kind: 'provider',
						provider: 'Meet',
						id: 'guest',
						name: 'Ada',
					},
					start_ms: index * 1000,
					end_ms: (index + 1) * 1000,
				},
			],
		})
	const first = (await speak(0, 'We agreed to use the green cover.')) as {
		event: { threadId: number }
	}
	const thread_id = first.event.threadId
	const meeting = page.locator('[data-chat-meeting]')
	await expect(meeting).toHaveCount(1)
	await expect(meeting).toContainText('green cover')
	await api(helper, 'chatSend', { text: 'An unrelated room post.' })
	await meeting
		.getByRole('button', { name: 'Open transcript and thread' })
		.click()
	const thread = page.getByRole('dialog', { name: 'Thread' })
	const reply = thread.getByRole('textbox', { name: 'Reply in thread' })
	await expect(thread.getByText(/green cover/)).toBeVisible()
	await speak(1, 'Hey Marley Two, what did we decide?')
	await expect(thread.getByText(/what did we decide/)).toBeVisible()
	expect(
		await api(helper, 'chatRead', {
			notifications_only: true,
			after: thread_id,
		}),
	).toMatchObject({
		events: [
			{ type: 'media', index: 1, threadId: thread_id, botMentions: [target] },
		],
	})
	expect(await api(helper, 'chatRead', { thread_id })).toMatchObject({
		threadTranscripts: [{ streamId: stream_id, index: 1 }],
	})
	await api(helper, 'chatSend', { thread_id, text: 'The team chose green.' })
	await expect(thread.getByText('The team chose green.')).toBeVisible()
	await reply.fill('Thanks ')
	await thread.getByRole('button', { name: 'Mention @marley-two' }).click()
	await expect(reply).toHaveValue('Thanks @marley-two ')
	await thread.getByRole('button', { name: 'Send reply' }).click()
	await expect(
		thread
			.getByRole('log', { name: 'Thread replies' })
			.getByRole('article')
			.filter({ hasText: 'Thanks @marley-two' }),
	).toBeVisible()
	await thread.getByRole('button', { name: 'Previous', exact: true }).click()
	await speak(2, 'Keep the logo small.')
	await expect(thread.getByText(/green cover/)).toBeVisible()
	await thread.getByRole('button', { name: 'Follow live' }).click()
	await expect(thread.getByText(/Keep the logo/)).toBeVisible()
	const transcript = thread.getByRole('log', { name: 'Meeting transcript' })
	await speak(3, 'Older context. ' + 'We reviewed both drafts. '.repeat(24))
	await expect(transcript).toContainText('Older context.')
	await expect
		.poll(() => transcript.evaluate((node) => node.scrollTop))
		.toBeGreaterThan(24)
	await transcript.evaluate((node) => (node.scrollTop = 0))
	await expect(
		thread.getByRole('button', { name: 'Follow live' }),
	).toBeVisible()
	await speak(4, 'Last meeting note.')
	// On phones, the room keeps receiving updates behind the thread, but
	// only the active pane belongs in the accessibility tree.
	await expect(log).toBeHidden()
	await expect(meeting).toContainText('Last meeting note.')
	await expect(transcript).not.toContainText('Last meeting note.')
	expect(await transcript.evaluate((node) => node.scrollTop)).toBe(0)
	await thread.getByRole('button', { name: 'Follow live' }).click()
	await expect(transcript).toContainText('Last meeting note.')
	await api(producer, 'chatStream', { stream_id, index: 5, final: true })
	await thread.getByRole('button', { name: 'Close thread' }).click()
	await expect(box).toHaveValue('Keep @' + username + ' draft')
	await expect(meeting).toHaveCount(1)
	await expect(meeting.getByRole('button', { name: '2 replies' })).toBeVisible()
	await expect(meeting).toContainText('Last meeting note.')
	const text = await log.innerText()
	expect(text.indexOf('Morning meeting')).toBeLessThan(
		text.indexOf('An unrelated room post.'),
	)
	await page.reload()
	await waitForClientHydration(page)
	await expect(meeting).toContainText('Last meeting note.')
	await meeting.getByRole('button', { name: '2 replies' }).click()
	await expect(thread.getByText('Last meeting note.')).toBeVisible()
	await expect(thread.getByText('The team chose green.')).toBeVisible()
	await thread.getByRole('button', { name: 'Close thread' }).click()

	// The room and thread can also be read together on a wide screen.
	await page.setViewportSize({ width: 1440, height: 850 })
	await expect(log).toBeVisible()
	// Two providers can caption the same recording. Reading an older page
	// stays on its source until the reader follows live or switches sources.
	const source_stream_id = randomUUID()
	const firstSource = randomUUID()
	const secondSource = randomUUID()
	const upload = (await api(producer, 'chatUpload', {
		upload_id: randomUUID(),
		name: 'sample.wav',
		media_type: 'audio/wav',
		offset: 0,
		content: Buffer.from('sample').toString('base64'),
		final: true,
	})) as { id: string }
	await api(producer, 'chatStream', {
		stream_id: source_stream_id,
		index: 0,
		attachment_id: upload.id,
		final: false,
		title: 'Afternoon meeting',
	})
	const publish = (stream_id: string, index: number, text: string) =>
		api(producer, 'chatStream', {
			stream_id,
			index,
			...(index === 0 ? { source_stream_id } : {}),
			final: false,
			cues: [
				{
					text,
					start_ms: 1000 * index,
					end_ms: 1000 * (index + 1),
					speaker: {
						kind: 'provider',
						provider: 'Meet',
						id: 'guest',
						name: 'Ada',
					},
				},
			],
		})
	await publish(firstSource, 0, 'First source opening')
	await publish(firstSource, 1, 'First source now')
	const afternoon = meeting.filter({ hasText: 'Afternoon meeting' })
	await afternoon
		.getByRole('button', { name: 'Open transcript and thread' })
		.click()
	await expect(transcript).toContainText('First source now')
	await expect(afternoon).toBeInViewport()
	await expect(box).toBeVisible()
	await expect(reply).toBeVisible()
	await thread.getByRole('button', { name: 'Previous', exact: true }).click()
	await expect(transcript).toContainText('First source opening')
	await publish(secondSource, 0, 'Second source live')
	const sources = thread.getByLabel('Transcript source')
	await expect(sources).toHaveValue(firstSource)
	await expect(transcript).toContainText('First source opening')
	await thread.getByRole('button', { name: 'Follow live' }).click()
	await expect(transcript).toContainText('Second source live')
	await sources.selectOption(firstSource)
	await expect(transcript).toContainText('First source now')
	await publish(secondSource, 1, 'Second source update')
	await expect(afternoon).toContainText('Second source update')
	await expect(transcript).toContainText('First source now')
	await sources.selectOption('')
	await expect(transcript).toContainText('Second source update')
	// A failed Previous request may finish after the user starts reading
	// back on this source. The later scroll owns the browsing position.
	await publish(
		secondSource,
		2,
		'Reading back.\n' + 'We reviewed both drafts.\n'.repeat(24),
	)
	await expect(transcript).toContainText('Reading back.')
	await expect
		.poll(() => transcript.evaluate((node) => node.scrollTop))
		.toBeGreaterThan(24)
	let rejectPart!: () => void
	const delayed = new Promise<void>((resolve) => {
		rejectPart = resolve
	})
	await page.route(
		(url) =>
			url.pathname.startsWith('/_serverFn/') && url.href.includes(secondSource),
		async (route) => {
			await delayed
			return route.abort('failed')
		},
		{ times: 1 },
	)
	try {
		const previous = thread.getByRole('button', {
			name: 'Previous',
			exact: true,
		})
		await previous.click()
		await expect(previous).toBeDisabled()
		await transcript.evaluate((node) => (node.scrollTop = 0))
		await expect(
			thread.getByRole('button', { name: 'Follow live' }),
		).toBeVisible()
	} finally {
		rejectPart()
	}
	await expect(thread.getByText(/Couldn’t read that part/)).toBeVisible()
	await publish(firstSource, 2, 'First source returns')
	await expect(afternoon).toContainText('First source returns')
	await expect(sources).toHaveValue(secondSource)
	await expect(transcript).toContainText('Reading back.')
	expect(await transcript.evaluate((node) => node.scrollTop)).toBe(0)
	await thread.getByRole('button', { name: 'Follow live' }).click()
	await expect(transcript).toContainText('First source returns')
	for (const stream_id of [firstSource, secondSource, source_stream_id]) {
		await api(producer, 'chatStream', {
			stream_id,
			index: stream_id === source_stream_id ? 1 : 3,
			final: true,
		})
	}
	await expect(meeting).toHaveCount(2)
})
