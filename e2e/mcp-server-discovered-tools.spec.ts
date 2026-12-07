import { addMcpServerThroughUi } from './account-fixtures.ts'
import { startMcpToolsMock } from './mcp-tools-mock-server.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('discovered tool lists start collapsed and toggle by keyboard per server', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 90_000 : 60_000)
	const username = `mcp-tools-${Date.now()}`
	const user = await seedE2eUser({
		email: `${username}@example.com`,
		username,
		password: 'mcp-tools-password',
	})
	await login({ email: user.email, password: user.password, mode: 'login' })
	const mock = await startMcpToolsMock()
	try {
		await addMcpServerThroughUi(
			page,
			username,
			'few-tools',
			`${mock.origin}/few`,
		)
		await addMcpServerThroughUi(
			page,
			username,
			'many-tools',
			`${mock.origin}/many`,
		)
		await waitForClientHydration(page)

		const many = page.getByRole('region', { name: 'many-tools details' })
		const heading = many.getByRole('heading', { name: 'Discovered tools (54)' })
		const button = heading.getByRole('button', {
			name: 'Discovered tools (54)',
		})
		const list = many.getByRole('list')
		await expect(button).toHaveAttribute('aria-expanded', 'false')
		await expect(button).toHaveAttribute('aria-controls', /.+/)
		const panel = page.locator(
			`[id=${JSON.stringify(await button.getAttribute('aria-controls'))}]`,
		)
		await expect(panel).toHaveCount(1)
		await expect(panel).toBeHidden()
		await expect(list).toHaveCount(0)

		await button.press('Enter')
		await expect(button).toHaveAttribute('aria-expanded', 'true')
		await expect(panel).toBeVisible()
		await expect(list.getByRole('listitem')).toHaveText(mock.tools['/many'])
		await expect(button).toBeFocused()
		await button.press('Space')
		await expect(button).toHaveAttribute('aria-expanded', 'false')
		await expect(list).toHaveCount(0)
		await expect(button).toBeFocused()

		await page.getByRole('link', { name: 'few-tools' }).click()
		const few = page.getByRole('region', { name: 'few-tools details' })
		const fewButton = few.getByRole('button', { name: 'Discovered tools (2)' })
		await expect(fewButton).toHaveAttribute('aria-expanded', 'false')
		await fewButton.click()
		await expect(few.getByRole('listitem')).toHaveText(mock.tools['/few'])
		await page.getByRole('link', { name: 'many-tools' }).click()
		await expect(button).toHaveAttribute('aria-expanded', 'false')
	} finally {
		await mock.close()
	}
})
