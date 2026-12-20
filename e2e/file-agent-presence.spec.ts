import { randomUUID } from 'node:crypto'
import {
	connectAppMcpClient,
	resolveAppMcpAuth,
} from '../tools/mcp-oauth-client.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('an agent edit appears next to the page sync status', async ({
	page,
	baseURL,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(90_000)
	const suffix = randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username: `presence-${suffix}`,
		email: `presence-${suffix}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	await page.goto(`/@${owner.username}/-/files?new=true&page=true`)
	await waitForClientHydration(page)
	const title = page.getByRole('textbox', { name: 'Page title' })
	await title.fill('Project notes')
	await expect(title).toHaveCSS(
		'font',
		await title.evaluate(
			(field) => getComputedStyle(field.parentElement!).font,
		),
	)
	const editor = page.getByLabel('Page content', { exact: true })
	await editor.pressSequentially('Shared notes')
	await expect(page).toHaveURL(/\?file=/)
	const toolbar = page.locator('[data-file-presence]')
	const status = toolbar.getByRole('status')
	await expect(status).toHaveText('Saved')
	const initialStatus = await status.boundingBox()
	const fileId = new URL(page.url()).searchParams.get('file')
	expect(fileId).toBeTruthy()

	const auth = await resolveAppMcpAuth(baseURL!, owner, {
		clientName: 'Generic MCP client',
	})
	await using liveAgent = await connectAppMcpClient(baseURL!, owner, {
		cookieHeader: auth.cookieHeader,
		clientName: 'Claude Code',
	})
	const liveResult = await liveAgent.client.callTool({
		name: 'execute',
		arguments: {
			code: `import { kody } from 'kody:runtime'
export default ({ fileId }) => kody.filePresenceSet({
  file_id: fileId,
  presence: { state: 'working' },
})`,
			params: { fileId },
		},
	})
	expect(liveResult.isError, JSON.stringify(liveResult.content)).not.toBe(true)
	expect(liveResult.structuredContent).toMatchObject({ result: { ok: true } })
	const livePresence = toolbar.getByRole('button', {
		name: /^Claude \(agent\), working now$/,
	})
	await expect(livePresence).toBeVisible()

	await using agent = await connectAppMcpClient(baseURL!, owner, {
		...auth,
		clientName: 'Grok Bot',
	})
	const result = await agent.client.callTool({
		name: 'execute',
		arguments: {
			code: `import { kody } from 'kody:runtime'
export default async function main({ fileId }) {
  const original = await kody.fileGet({ file_id: fileId })
  const content = JSON.parse(original.file.content)
  content.blocks[0].text = 'Shared notes, reviewed'
  return await kody.fileWrite({
    file_id: fileId,
    write_id: crypto.randomUUID(),
    base_revision_id: original.file.headVersion ?? original.file.revisionId,
    content: JSON.stringify(content),
  })
}`,
			params: { fileId },
		},
	})
	expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
	expect(result.structuredContent).toMatchObject({ result: { ok: true } })
	await expect(editor).toContainText('Shared notes, reviewed')
	const presence = toolbar.getByRole('button', { name: /^Grok Bot \(agent\)/ })
	await expect(presence.locator('[data-icon="agent-grok-bot"]')).toBeVisible()
	await expect(presence).toHaveAttribute('title', /^Grok Bot \(agent\)/)
	await expect(livePresence).toBeVisible()
	await expect(status).toHaveText('Saved')
	expect(await status.boundingBox()).toEqual(initialStatus)

	const overflow = toolbar.getByRole('button', { name: 'People and agents' })
	const visibleAvatars = toolbar.locator('[data-presence-avatar]:visible')
	await expect(visibleAvatars).toHaveCount(2)
	await expect(overflow.locator('span:visible')).toHaveText('⋯')
	await page.setViewportSize({ width: 390, height: 844 })
	await expect(visibleAvatars).toHaveCount(1)
	await expect(overflow.locator('span:visible')).toHaveText('+1')
})
