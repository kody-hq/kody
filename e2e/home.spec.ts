import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('visitors can follow a shared tool from Claude Code to a scheduled digest', async ({
	page,
}) => {
	await page.goto('/')
	await waitForClientHydration(page)
	await page.getByRole('link', { name: 'See how it works' }).click()
	const steps = page.getByRole('group', { name: 'Release tracker steps' })
	await expect(steps).toBeInViewport()
	await expect(
		steps.getByRole('button', { name: 'Build in Claude Code' }),
	).toHaveAttribute('aria-pressed', 'true')
	await expect(
		page.getByText('Package created', { exact: false }),
	).toBeVisible()
	await steps.getByRole('button', { name: 'Hand it to a teammate' }).click()
	await expect(
		page.getByText('2 releases found', { exact: false }),
	).toBeVisible()
	await steps.getByRole('button', { name: 'Close both chats' }).click()
	await expect(page.getByText('Slack · #engineering')).toBeVisible()
	await page.getByRole('button', { name: 'Copy prompt for step 3' }).click()
	await expect(page.getByText('Copied', { exact: true })).toBeVisible()
	await page
		.getByRole('link', { name: 'Connect your agent', exact: true })
		.click()
	await expect(page).toHaveURL(/\/onboarding\/step-1$/)
})

test('the hub keys lead to setup and the longer walkthrough uses the selected agent', async ({
	page,
}) => {
	await page.goto('/')
	await waitForClientHydration(page)
	const hub = page.getByRole('navigation', { name: 'Connection guides' })
	await expect(
		hub.getByRole('link', { name: 'Connect GitHub to Kody' }),
	).toHaveAttribute('href', '/docs/github')
	await page
		.getByText('Choose your agents and see the full walkthrough')
		.click()
	const build = page.getByRole('combobox', { name: 'Build with' })
	const next = build.locator('option:not(:checked)').first()
	const label = await next.innerText()
	await build.selectOption({ label })
	await expect(
		page.getByText('You start on the computer with', { exact: false }),
	).toContainText(label)
	await hub.getByRole('link', { name: 'Connect Claude Code to Kody' }).click()
	await expect(page).toHaveURL(/\/with\/claude-code$/)
})
