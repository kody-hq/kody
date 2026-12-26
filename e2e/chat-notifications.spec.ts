import { randomUUID } from 'node:crypto'
import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('Chat alerts reveal the exact decision after account routing, reload and same-thread navigation', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(120_000)
	const username = 'review-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	const userId = seedStableUserIdFromEmail(owner.email)
	executeE2eD1Command(
		`UPDATE users SET experiments_opt_in=1 WHERE stable_user_id='${userId}'`,
	)
	await login({ ...owner, mode: 'login' })
	await page.setViewportSize({ width: 390, height: 680 })
	await page.goto(`/@${username}/-/chat`)
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create room', exact: true }).click()
	const dialog = page.getByRole('dialog')
	await dialog.getByLabel('Room name').fill('Field notes')
	await dialog.getByRole('button', { name: 'Create room' }).click()
	await expect(page).toHaveURL(/\?room=/)
	const room = page.url()
	const message = page.getByRole('textbox', { name: 'Message', exact: true })
	await message.fill('Review the cover')
	await message.press('Enter')
	const root = page.getByRole('article').filter({ hasText: 'Review the cover' })
	const rootId = (await root.getAttribute('id'))!.split('-').at(-1)
	await root.hover()
	await root.getByRole('button', { name: /Start a thread on/ }).click()
	const thread = page.getByRole('dialog', { name: 'Thread' })
	const reply = thread.getByRole('textbox', { name: 'Reply in thread' })
	async function ask(text: string, choice: string, approval: boolean) {
		await reply.fill(text)
		await thread.getByRole('button', { name: 'Message tools' }).click()
		await page.getByRole('menuitem', { name: 'Ask a question' }).click()
		const ask = page.getByRole('dialog', { name: 'Ask a question' })
		await ask.getByPlaceholder('@username').fill(username)
		await ask.getByLabel('Choice 1').fill(choice)
		await ask.getByLabel('Choice 2').fill('Wait')
		if (approval)
			await ask
				.getByRole('checkbox', { name: /Require human approval/i })
				.check()
		await ask.getByRole('button', { name: 'Add question' }).click()
		await thread.getByRole('button', { name: 'Send reply' }).click()
		const button = page.getByRole('button', { name: choice })
		const article = thread
			.getByRole('log')
			.getByRole('article')
			.filter({ has: button })
		const sequence = (await article.getAttribute('id'))!.split('-').at(-1)
		return {
			article,
			button,
			url: `${room}&focus=thread-${rootId}-message-${sequence}`,
		}
	}
	const approval = await ask(
		'Publish this edition?\n' + 'Check the cover and spine.\n'.repeat(24),
		'Publish',
		true,
	)
	// The transcript folds replies and the thread itself loads 50 at a time.
	const proofs: Array<string> = []
	for (let index = 1; index <= 51; index++) {
		// A wrapped reply changes the height of the composer twice while sending.
		// A late scroll event must not strand the reader above the latest reply.
		const text =
			index === 51
				? 'The score area needs room for the longer title. Can we use gold for the lettering, or do we need a dark backing?'
				: 'Proof ' + index
		proofs.push(text)
		await reply.fill(text)
		await reply.press('Enter')
		await expect(
			thread.getByRole('log').getByText(text, { exact: true }),
		).toBeInViewport({ ratio: 0.95 })
	}
	// The pending send should keep us at the end. A deliberate scroll back
	// to an earlier reply must still survive a composer resize.
	const first = thread.getByText('Proof 1', { exact: true })
	await first.scrollIntoViewIfNeeded()
	await expect(first).toBeInViewport({ ratio: 0.95 })
	await reply.fill('Draft notes for this proof.\n'.repeat(5))
	await expect(first).toBeInViewport({ ratio: 0.95 })
	// The thread sends replies in order. A pending row is already visible,
	// but the quote below needs the server to confirm the earlier replies.
	const posted = thread.getByRole('log').getByRole('article')
	for (const text of proofs)
		await expect(posted.getByText(text, { exact: true })).toBeAttached()
	// Quote a reply that will fall outside the 50-message window on reload.
	const proofId = await thread
		.getByRole('article')
		.filter({ has: page.getByText('Proof 1', { exact: true }) })
		.getAttribute('id')
	const proof = thread.locator('#' + proofId)
	await proof.hover()
	await proof.getByRole('button', { name: /Reply to / }).click()
	await reply.fill('Use the first proof for comparison.')
	await reply.press('Enter')
	const quote = thread
		.getByRole('article')
		.filter({ hasText: 'Use the first proof for comparison.' })
	await expect(quote).toBeVisible()
	const question = await ask('Which ink?', 'Indigo', false)
	await page.goto(approval.url + '&authuser=' + userId)
	await expect(page).toHaveURL(approval.url)
	await waitForClientHydration(page)
	await expect(approval.article).toBeFocused()
	await expect(approval.button).toBeInViewport({ ratio: 0.95 })
	await expect(approval.button).toBeEnabled()
	await page.reload()
	await waitForClientHydration(page)
	await expect(approval.article).toBeFocused()
	await expect(approval.button).toBeInViewport({ ratio: 0.95 })
	await page.setViewportSize({ width: 1280, height: 540 })
	await expect(approval.button).toBeInViewport({ ratio: 0.95 })

	const navigate = (url: string) =>
		page.evaluate((href) => window.history.pushState(null, '', href), url)
	await reply.fill('Keep this draft')
	await navigate(question.url)
	await expect(question.article).toBeFocused()
	await expect(question.button).toBeInViewport({ ratio: 0.95 })
	await expect(reply).toHaveValue('Keep this draft')
	await page.goBack()
	await expect(approval.article).toBeFocused()
	await expect(approval.button).toBeInViewport({ ratio: 0.95 })
	await expect(reply).toHaveValue('Keep this draft')
	await approval.button.click()
	await expect(
		thread.getByRole('status').filter({ hasText: 'chose Publish' }),
	).toBeVisible()
	await thread.getByRole('button', { name: 'Earlier replies' }).click()
	await expect(proof).toBeVisible()
	await expect(thread.getByText(/Publish this edition\?/)).toHaveCount(1)
	await expect(question.button).toBeEnabled()
	// Older shared thread links still take the reader to the latest reply.
	await navigate(`${room}&focus=thread-${rootId}`)
	await expect(question.button).toBeInViewport({ ratio: 0.95 })
	await expect(reply).toHaveValue('Keep this draft')
	await navigate(`${room}&focus=message-${rootId}`)
	await expect(thread).toBeHidden()
	await expect(root).toBeFocused()

	// Earlier thread authors always address the thread's own composer.
	await page.setViewportSize({ width: 390, height: 680 })
	await message.fill('Keep this separate room draft')
	await navigate(`${room}&focus=thread-${rootId}`)
	await expect(quote).toBeVisible()
	await expect(proof).toHaveCount(0)
	await reply.fill('Please ')
	await quote.getByRole('button', { name: 'View earlier message' }).click()
	await expect(proof).toBeFocused()
	await proof.getByRole('button', { name: 'Mention @' + username }).click()
	await expect(reply).toBeFocused()
	await expect(reply).toHaveValue('Please @' + username + ' ')
	await thread.getByRole('button', { name: 'Close thread' }).click()
	await expect(message).toHaveValue('Keep this separate room draft')
})
