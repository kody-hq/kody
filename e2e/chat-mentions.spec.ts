import { randomUUID } from 'node:crypto'
import { connectAppMcpClient } from '../tools/mcp-oauth-client.ts'
import { readApiResult } from '../tools/control-kody/mcp-tool-result.ts'
import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import {
	observeLayoutShifts,
	waitForAnimationsToSettle,
} from './page-settle.ts'
import { findAxeViolations } from './ui-verify/checks.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test.use({ hasTouch: true, viewport: { width: 390, height: 720 } })

test('choosing mentions keeps the conversation, keyboard and cursor in place', async ({
	page,
	baseURL,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(60_000)
	const username = 'author-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	const id = seedStableUserIdFromEmail(owner.email)
	executeE2eD1Command(`
		UPDATE users SET experiments_opt_in=1 WHERE stable_user_id='${id}';
		WITH RECURSIVE groups(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM groups WHERE n<48)
		INSERT INTO teams (id, org_id, slug, name, created_at, updated_at)
		SELECT '${id}-'||n, '${id}', printf('trail-%02d',n), 'Trail '||n, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP FROM groups;
	`)
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/chat')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create room', exact: true }).click()
	const dialog = page.getByRole('dialog')
	await dialog.getByLabel('Room name').fill('Trail planning')
	await dialog.getByRole('button', { name: 'Create room' }).click()
	await expect(page).toHaveURL(/\?room=/)
	const room_id = new URL(page.url()).searchParams.get('room')!
	await using map = await connectAppMcpClient(baseURL!, owner, {
		clientName: 'Field guide',
	})
	await using kit = await connectAppMcpClient(baseURL!, owner, {
		clientName: 'Editorial',
	})
	const call = async (
		connection: typeof map,
		operationId: string,
		params: Record<string, unknown>,
	) =>
		readApiResult(
			await connection.client.callTool({
				name: 'api',
				arguments: { operationId, params: { room_id, ...params } },
			}),
		)
	await call(kit, 'chatJoin', { name: 'Marley Notes' })
	await call(map, 'chatJoin', { name: 'Marley' })
	await call(kit, 'chatSend', {
		text: 'The new maps are ready.\nWhich route are we printing on Friday?',
	})
	await call(map, 'chatSend', {
		text: 'I walked Evergreen today. The bridge is open and the trail signs are up.',
	})
	const log = page.getByRole('log', { name: 'Conversation history' })
	await expect(log.getByText(/bridge is open/)).toBeVisible()
	const box = page.getByRole('textbox', { name: 'Message', exact: true })
	const picker = page.getByRole('listbox', { name: 'Mention suggestions' })
	const trigger = page.getByRole('button', { name: /Mention a person/ })
	const send = page.getByRole('button', { name: 'Send message' })
	await box.tap()
	await page.setViewportSize({ width: 390, height: 480 })
	await box.fill('Ask ')
	await page.evaluate(() => document.fonts.ready.then(() => null))
	const positions = () =>
		box.evaluate(async (field) => {
			await new Promise(requestAnimationFrame)
			const form = field.closest('form')!
			const log = document.querySelector('[role=log]')!
			return [
				form,
				field,
				form.querySelector('[type=submit]')!,
				log,
				log.querySelector('article:last-of-type')!,
			].map((node) => {
				const { top, bottom } = node.getBoundingClientRect()
				return [top, bottom]
			})
		})
	// The pre-resize room can also be scrolled to the bottom. Wait for
	// the new visual viewport and then the transcript's scroll anchor.
	await expect
		.poll(() =>
			box.evaluate((field) =>
				Math.round(field.closest('form')!.getBoundingClientRect().bottom),
			),
		)
		.toBe(480)
	await expect
		.poll(() =>
			log.evaluate(
				(node) => node.scrollHeight - node.clientHeight - node.scrollTop,
			),
		)
		.toBeLessThan(1)
	const baseline = await positions()
	const mentionShifts = await observeLayoutShifts(page)
	await trigger.tap()
	await expect(box).toBeFocused()
	await expect(box).toHaveValue('Ask @')
	await expect(picker).toBeInViewport({ ratio: 1 })
	await expect(
		page.getByRole('heading', { name: 'Trail planning' }),
	).toBeInViewport({ ratio: 1 })
	const active = picker.locator('[aria-selected="true"]')
	await expect(active).toHaveAccessibleName(/^Marley · Agent · @marley ·/)
	expect(await positions()).toEqual(baseline)
	await expect(active).toHaveAttribute('aria-setsize', '51')
	expect(await picker.getByRole('option').count()).toBeLessThan(20)
	await box.press('ArrowUp')
	await expect(active).toHaveAccessibleName(/@team\/trail-48/)
	await expect(active).toBeInViewport({ ratio: 1 })
	await box.press('ArrowDown')
	await expect(active).toHaveAccessibleName(/^Marley · Agent/)
	await box.press('ArrowDown')
	await expect(active).toHaveAccessibleName(/^Marley Notes/)
	await expect(box).toHaveAttribute(
		'aria-activedescendant',
		(await active.getAttribute('id'))!,
	)
	await box.press('ArrowUp')
	await box.pressSequentially('ma')
	await expect(picker.getByRole('option')).toHaveCount(2)
	expect(await positions()).toEqual(baseline)
	// Let each character paint so the matched part of a name grows across frames.
	await box.pressSequentially('rley', { delay: 45 })
	expect(await positions()).toEqual(baseline)
	await picker.getByRole('option', { name: /^Marley · Agent/ }).tap()
	await expect(picker).toBeHidden()
	await expect(box).toBeFocused()
	await expect(box).toHaveValue('Ask @marley ')
	expect(await positions()).toEqual(baseline)
	expect(await mentionShifts()).toEqual([])
	await expect(send).toBeEnabled()
	// WebKit groups a completion with preceding typing. Redo must always
	// restore the exact draft, including the prefix and the single space.
	await box.press('ControlOrMeta+z')
	await expect(box).not.toHaveValue('Ask @marley ')
	await box.press('ControlOrMeta+Shift+z')
	await expect(box).toHaveValue('Ask @marley ')
	await expect(box).toBeFocused()
	expect(await positions()).toEqual(baseline)
	// A first name can be a complete handle and part of a longer name.
	// Keep typing to narrow it. After a pick, the same words are prose.
	const nameShifts = await observeLayoutShifts(page)
	await box.fill('Ask @Marley')
	await box.pressSequentially(' ')
	await expect(picker).toBeHidden()
	await box.pressSequentially('No')
	await expect(picker.getByRole('option')).toHaveCount(1)
	await expect(active).toHaveAccessibleName(/^Marley Notes/)
	expect(await positions()).toEqual(baseline)
	await box.press('Enter')
	await expect(box).toHaveValue('Ask @marley-notes ')
	await expect(picker).toBeHidden()
	await box.fill('Ask @mar')
	await picker.getByRole('option', { name: /^Marley · Agent/ }).tap()
	await box.pressSequentially('notes')
	await expect(picker).toBeHidden()
	await expect(box).toHaveValue('Ask @marley notes')
	expect(await positions()).toEqual(baseline)
	expect(await nameShifts()).toEqual([])
	await box.fill('Check  first')
	await box.evaluate((node: HTMLTextAreaElement) =>
		node.setSelectionRange(6, 6),
	)
	await trigger.tap()
	await box.pressSequentially('notes')
	await expect(active).toHaveAccessibleName(/^Marley Notes/)
	await box.press('Tab')
	await expect(box).toHaveValue('Check @marley-notes first')
	await expect(box).toBeFocused()
	await box.pressSequentially('this ')
	await expect(box).toHaveValue('Check @marley-notes this first')
	await box.fill('Thanks @ma!')
	await box.press('ArrowLeft')
	await expect(picker).toBeVisible()
	await box.press('Enter')
	await expect(box).toHaveValue('Thanks @marley!')
	await expect(picker).toBeHidden()
	await box.press('Tab')
	await expect(box).not.toBeFocused()
	await box.fill('Ask @zzznobody')
	await expect(picker).toBeHidden()
	await expect(page.getByText(/No room matches/)).toBeVisible()
	expect(await positions()).toEqual(baseline)
	await box.fill('Ask @')
	await expect(picker).toBeVisible()
	await box.dispatchEvent('compositionstart')
	await expect(picker).toBeHidden()
	// Firefox can commit a composition before dispatching its final input.
	await box.evaluate((field: HTMLTextAreaElement) => {
		field.setRangeText('ma', field.selectionStart, field.selectionEnd, 'end')
		field.dispatchEvent(
			new CompositionEvent('compositionend', { bubbles: true, data: 'ma' }),
		)
	})
	await expect(box).toHaveValue('Ask @ma')
	await expect(picker.getByRole('option')).toHaveCount(2)
	await box.press('Escape')
	await expect(picker).toBeHidden()
	await trigger.tap()
	await expect(box).toHaveValue('Ask @ma')
	await expect(picker).toBeVisible()
	await page
		.getByRole('heading', { name: 'Trail planning' })
		.tap({ timeout: 5000 })
	await expect(picker).toBeHidden()
	const menu = page.getByRole('menu', { name: 'Conversation options' })
	await expect(menu).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(menu).toBeHidden()
	await box.fill('@ma')
	await expect(picker).toBeVisible()
	await call(kit, 'chatSend', { text: 'We have time for one more update.' })
	await expect(log.getByText(/one more update/)).toBeVisible()
	await expect(active).toHaveAccessibleName(/^Marley · Agent/)
	await box.press('Enter')
	await box.pressSequentially('please confirm.')
	await send.tap()
	await expect(
		log.getByRole('article').filter({ hasText: 'please confirm.' }),
	).toBeVisible()
	await expect(box).toBeEmpty()
	await page.setViewportSize({ width: 1280, height: 780 })
	await box.fill('Please @')
	await expect(picker).toBeInViewport({ ratio: 1 })
	await expect(box).toHaveAttribute('aria-controls', 'chat-mentions')
	await box.press('ArrowUp')
	await expect(active).toBeInViewport({ ratio: 1 })
	await box.press('Escape')
	await expect(box).toHaveValue('Please @')
	await box.fill('Notify @trail-48')
	await expect(active).toHaveAccessibleName(/@team\/trail-48/)
	await box.press('Enter')
	await expect(box).toHaveValue('Notify @team/trail-48 ')
	await expect(picker).toBeHidden()

	// Someone disappearing must not move a different recipient under Enter
	// or a fingertip. An explicit arrow or a new search is still allowed.
	await box.fill('Ask @ma')
	await expect(active).toHaveAccessibleName(/^Marley Notes/)
	// Let the workspace finish expanding its sidebar on the desktop viewport.
	await waitForAnimationsToSettle(page)
	expect(
		await findAxeViolations(page, { include: 'form:has(#chat-composer)' }),
	).toEqual([])
	const previous = (await active.boundingBox())!
	await call(kit, 'chatJoin', { name: 'Editorial' })
	await expect(active).toHaveAttribute('aria-disabled', 'true')
	await expect(active).toHaveAccessibleName(/Marley Notes · Unavailable/)
	expect(await active.boundingBox()).toEqual(previous)
	await box.press('Enter')
	await page.touchscreen.tap(
		previous.x + previous.width / 2,
		previous.y + previous.height / 2,
	)
	await expect(box).toHaveValue('Ask @ma')
	await expect(box).toBeFocused()
	await box.press('ArrowDown')
	await expect(active).toHaveAccessibleName(/^Marley · Agent/)
	await box.press('Enter')
	await expect(box).toHaveValue('Ask @marley ')

	// Another bot can take the handle while the sender is in a different
	// room. The restored draft must keep the participant the sender chose.
	await page.getByRole('button', { name: 'Create room', exact: true }).click()
	await dialog.getByLabel('Room name').fill('Other room')
	await dialog.getByRole('button', { name: 'Create room' }).click()
	await expect(box).toHaveAttribute('placeholder', 'Message #Other room')
	await expect(box).toBeEmpty()
	await call(map, 'chatJoin', { name: 'Field Guide' })
	await call(kit, 'chatJoin', { name: 'Marley' })
	const nav = page.getByRole('navigation', { name: 'Conversations' })
	const trail = nav.getByRole('button', { name: 'Trail planning', exact: true })
	await expect(trail).toHaveAccessibleDescription('Unsent draft')
	await trail.click()
	await expect(box).toHaveValue('Ask @marley ')
	await expect(send).toBeDisabled()
	await expect(page.getByText('@marley is now @field-guide')).toBeVisible()
	await expect(
		log.getByRole('button', { name: 'Mention @field-guide' }).first(),
	).toBeVisible()
	await expect(
		log.getByRole('button', { name: 'Mention @marley', exact: true }).first(),
	).toBeVisible()
	// Undo can restore the whole field at once without a fresh selection.
	await box.fill('')
	await box.fill('Ask @marley ')
	await expect(send).toBeDisabled()
	await page.getByRole('button', { name: 'Choose again' }).click()
	await expect(active).toHaveAccessibleName(/^Field Guide · Agent/)
	await box.press('Enter')
	await expect(box).toHaveValue('Ask @field-guide ')
	await expect(send).toBeEnabled()
	await send.click()
	await expect(
		log.getByRole('article').filter({ hasText: 'Ask @field-guide' }),
	).toBeVisible()
	const read = (await call(map, 'chatRead', {})) as {
		self: { id: string }
		events: Array<{ text?: string; botMentions?: unknown }>
	}
	expect(
		read.events.find((event) => event.text === 'Ask @field-guide')?.botMentions,
	).toEqual([{ handle: 'field-guide', participant_id: read.self.id }])

	// A larger default font makes the sidebars and touch targets grow, too.
	// The enlarged buttons must still agree with the virtual scroll offsets.
	await box.fill('')
	await page.evaluate(() => {
		document.documentElement.style.fontSize = '200%'
	})
	await expect(
		page.getByRole('button', { name: 'Show conversations' }),
	).toBeVisible()
	const enlarged = (await box.boundingBox())!
	expect(enlarged.width).toBeGreaterThan(320)
	await box.pressSequentially('@')
	await expect(picker).toBeVisible()
	expect(await box.boundingBox()).toEqual(enlarged)
	const options = picker.getByRole('option')
	await expect(options.nth(1)).toBeVisible()
	const first = (await options.first().boundingBox())!
	const second = (await options.nth(1).boundingBox())!
	expect(second.y - first.y).toBeCloseTo(first.height, 2)
	await page.setViewportSize({ width: 320, height: 562 })
	await expect(send).toBeInViewport({ ratio: 1 })
	await expect(trigger).toBeInViewport({ ratio: 1 })
	// Large type should still leave room to type a name without wrapping
	// the first few characters or hiding the room heading under the picker.
	await box.fill('Ask ')
	const narrow = (await box.boundingBox())!
	await box.pressSequentially('@fi')
	await expect(active).toHaveAccessibleName(/^Field Guide · Agent/)
	expect(await box.boundingBox()).toEqual(narrow)
	const title = (await page
		.getByRole('heading', { name: /Trail planning/ })
		.boundingBox())!
	expect((await picker.boundingBox())!.y).toBeGreaterThanOrEqual(
		title.y + title.height,
	)
	await box.fill('@')
	await box.press('ArrowUp')
	await expect(active).toHaveAccessibleName(/@team\/trail-48/)
	await expect(active).toBeInViewport({ ratio: 1 })
	await box.press('Enter')
	await expect(box).toHaveValue('@team/trail-48 ')
})

test('a bot rename in flight leaves both the rejected reply and the next draft editable', async ({
	page,
	baseURL,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(60_000)
	const username = 'editor-' + randomUUID().slice(0, 8)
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
	await dialog.getByLabel('Room name').fill('Draft recovery')
	await dialog.getByRole('button', { name: 'Create room' }).click()
	await expect(page).toHaveURL(/\?room=/)
	const room_id = new URL(page.url()).searchParams.get('room')!
	await using guide = await connectAppMcpClient(baseURL!, owner, {
		clientName: 'Maps',
	})
	await using other = await connectAppMcpClient(baseURL!, owner, {
		clientName: 'Notes',
	})
	const call = async (client: typeof guide, operationId: string, params = {}) =>
		readApiResult(
			await client.client.callTool({
				name: 'api',
				arguments: { operationId, params: { room_id, ...params } },
			}),
		)
	await call(guide, 'chatJoin', { name: 'Finch' })
	await call(guide, 'chatSend', { text: 'Ready to help.' })
	const box = page.getByRole('textbox', { name: 'Message', exact: true })
	const send = page.getByRole('button', { name: 'Send message' })
	const log = page.getByRole('log', { name: 'Conversation history' })
	const post = log.getByRole('article').filter({ hasText: 'Ready to help.' })
	await post.getByRole('button', { name: 'Message actions' }).tap()
	await page.getByRole('button', { name: 'Reply to Finch' }).tap()
	await box.fill('Please @fi')
	await page.getByRole('option', { name: /^Finch · Agent/ }).tap()
	await box.pressSequentially('check the fieldwork.')
	const before = 'Please @finch check the fieldwork.'
	await expect(box).toHaveValue(before)
	// Delay only the first POST. The server sees the reassignment before
	// it checks the binding, after the composer has accepted another draft.
	let releasePost!: () => void
	const gate = new Promise<void>((resolve) => {
		releasePost = resolve
	})
	let requests = 0
	await page.route('**/_serverFn/**', async (route) => {
		if (route.request().postData()?.includes('fieldwork') && !requests++)
			await gate
		await route.fallback()
	})
	try {
		await page.setViewportSize({ width: 390, height: 480 })
		await send.tap()
		await expect(box).toBeEmpty()
		await box.fill('Next step for tomorrow')
		await call(guide, 'chatJoin', { name: 'Field Finch' })
		await call(other, 'chatJoin', { name: 'Finch' })
	} finally {
		releasePost()
	}
	const failure = page.getByRole('alert').filter({ hasText: before })
	await expect(failure).toContainText('Not sent')
	await expect(failure.getByRole('button', { name: 'Retry' })).toHaveCount(0)
	await failure.getByRole('button', { name: 'Edit message' }).tap()
	await expect(box).toBeFocused()
	await expect(box).toHaveValue(before)
	await expect(send).toBeDisabled()
	const repair = page.getByRole('button', { name: 'Choose again' })
	await expect(repair).toBeInViewport({ ratio: 0.99 })
	const field = await box.boundingBox()
	await repair.tap()
	expect(await box.boundingBox()).toEqual(field)
	await expect(
		page.getByRole('option', { selected: true }),
	).toHaveAccessibleName(/^Field Finch · Agent/)
	await box.press('Enter')
	const corrected = 'Please @field-finch check the fieldwork.'
	await expect(box).toHaveValue(corrected)
	await send.tap()
	await expect(
		log.getByRole('article').filter({ hasText: corrected }),
	).toBeVisible()
	await expect(box).toHaveValue('Next step for tomorrow')
	const read = (await call(guide, 'chatRead')) as {
		self: { id: string }
		events: Array<{
			text?: string
			sequence: number
			replyTo?: number
			botMentions?: unknown
		}>
	}
	expect(
		read.events.filter((event) => event.text?.includes('fieldwork')),
	).toMatchObject([
		{
			text: corrected,
			replyTo: read.events.find((event) => event.text === 'Ready to help.')!
				.sequence,
			botMentions: [{ handle: 'field-finch', participant_id: read.self.id }],
		},
	])
	expect(requests).toBe(2)

	// A live thread also updates the room preview. Keep the
	// excerpt still when its author's name or the reply count changes.
	const thread_id = read.events.find(
		(event) => event.text === corrected,
	)!.sequence
	await call(guide, 'chatSend', { thread_id, text: 'The signs are ready.' })
	await log.getByRole('button', { name: /^1 reply/ }).tap()
	const thread = page.getByRole('dialog', { name: 'Thread' })
	const fieldInThread = thread.getByRole('textbox', { name: 'Reply in thread' })
	await thread.getByRole('button', { name: 'Mention @field-finch' }).tap()
	await expect(fieldInThread).toHaveValue('@field-finch ')
	await waitForAnimationsToSettle(page)
	const moves = await observeLayoutShifts(page)
	await call(guide, 'chatJoin', { name: 'Cedar' })
	await expect(thread.getByText('@field-finch is now @cedar')).toBeVisible()
	await thread.getByRole('button', { name: 'Choose again' }).tap()
	await fieldInThread.press('Enter')
	await expect(fieldInThread).toHaveValue('@cedar ')
	await fieldInThread.pressSequentially('thanks')
	await thread.getByRole('button', { name: 'Send reply' }).tap()
	await expect(
		thread
			.getByRole('log')
			.getByRole('article')
			.filter({ hasText: '@cedar thanks' }),
	).toBeVisible()
	expect(await moves()).toEqual([])
	await thread.getByRole('button', { name: 'Close thread' }).tap()
	await expect(box).toHaveValue('Next step for tomorrow')
	const summary = log.getByRole('button', { name: /^2 replies/ })
	await expect(summary).toBeVisible()

	// A stalled room send must not hold up a thread or move the next
	// message when its own receipt arrives. Both assistants are still here.
	await page.setViewportSize({ width: 1440, height: 800 })
	await summary.click()
	await expect(box).toBeVisible()
	await expect(fieldInThread).toBeVisible()
	await waitForAnimationsToSettle(page)
	const roomText = 'Next step for tomorrow @cedar'
	const second =
		'@finch please review the final map and confirm the new trail markers are visible.'
	const threadText = 'Thread only @cedar'
	let releaseRoom!: () => void
	const hold = new Promise<void>((resolve) => {
		releaseRoom = resolve
	})
	await page.route('**/_serverFn/**', async (route) => {
		if (route.request().postData()?.includes('Next step for tomorrow'))
			await hold
		await route.fallback()
	})
	const pending = log.getByRole('status')
	const body = log.getByText(/please review the final map/)
	let position
	let settle
	try {
		await box.evaluate((node: HTMLTextAreaElement) =>
			node.setSelectionRange(node.value.length, node.value.length),
		)
		await log
			.getByRole('article', { name: /^Cedar, agent/ })
			.getByRole('button', { name: 'Mention @cedar' })
			.click()
		await expect(box).toHaveValue(roomText + ' ')
		await send.click()
		await box.fill(second)
		await send.click()
		await expect(pending).toHaveCount(2)
		await box.fill('Save this for later')
		await fieldInThread.fill('Thread only ')
		await thread.getByRole('button', { name: 'Mention @cedar' }).click()
		await expect(fieldInThread).toHaveValue(threadText + ' ')
		await thread.getByRole('button', { name: 'Send reply' }).click()
		await expect(
			thread
				.getByRole('log')
				.getByRole('article')
				.filter({ hasText: threadText }),
		).toBeVisible()
		await expect(log.getByRole('button', { name: /^3 replies/ })).toBeVisible()
		await expect(pending).toHaveCount(2)
		await expect(box).toHaveValue('Save this for later')
		await waitForAnimationsToSettle(page)
		position = await body.boundingBox()
		settle = await observeLayoutShifts(page)
	} finally {
		releaseRoom()
	}
	await expect(pending).toHaveCount(0)
	await expect(
		log.getByRole('article').filter({ hasText: roomText }),
	).toHaveCount(1)
	await expect(
		log.getByRole('article').filter({ hasText: second }),
	).toHaveCount(1)
	expect(await body.boundingBox()).toEqual(position)
	expect(await settle()).toEqual([])
	await expect(box).toHaveValue('Save this for later')
	const alerts = async (client: typeof guide) => {
		const result = (await call(client, 'chatRead', {
			notifications_only: true,
			after: thread_id,
		})) as { events: Array<{ text?: string }> }
		return result.events.map((event) => event.text)
	}
	expect(await alerts(guide)).toEqual(['@cedar thanks', threadText, roomText])
	expect(await alerts(other)).toEqual([second])
})
