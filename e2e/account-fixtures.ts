import { buildCredentialCreateHref } from '../packages/worker/universal/credential-contracts.ts'
import { listE2eCloudflareMockMessages } from './cloudflare-mock.ts'
import {
	expect,
	waitForClientHydration,
	type Page,
} from './playwright-utils.ts'

export async function openAccountMenu(page: Page) {
	await waitForClientHydration(page)
	await page.getByTestId('account-menu').click()
	return page.getByTestId('account-menu-panel')
}

export async function openAccounts(page: Page) {
	const menu = await openAccountMenu(page)
	await menu.getByTestId('switch-account').click()
	await expect(menu.getByLabel('Accounts', { exact: true })).toBeVisible()
	return menu
}

export async function openAddAccount(page: Page) {
	const picker = await openAccounts(page)
	await picker.getByRole('menuitem', { name: 'Add account' }).click()
	// A server action starts a full document navigation. Wait for that
	// document to commit before checking its hydration marker.
	await page.waitForURL(/\/login\?intent=add-account$/, {
		waitUntil: 'commit',
		timeout: 20_000,
	})
	await waitForClientHydration(page)
}

export async function openPasswordResetLink(page: Page, email: string) {
	await page.goto('/reset-password')
	await waitForClientHydration(page)
	await page.getByLabel('Email', { exact: true }).fill(email)
	await page.getByRole('button', { name: 'Send reset link' }).click()
	await expect(
		page.getByRole('heading', { name: 'Check your inbox' }),
	).toBeVisible()

	let resetPath: string | undefined
	await expect
		.poll(async () => {
			const { messages } = await listE2eCloudflareMockMessages()
			const letter = messages.find(
				(message) =>
					message.subject === 'Reset your Kody password' &&
					message.to_json.includes(email),
			)
			resetPath = letter?.text?.match(/\/reset-password\?token=[a-f0-9]+/i)?.[0]
			return Boolean(resetPath)
		})
		.toBe(true)

	await page.goto(resetPath!)
	await waitForClientHydration(page)
}

export async function saveKeyThroughUi(
	page: Page,
	input: {
		name: string
		value: string
		description?: string
		allowedHosts?: Array<string>
	},
) {
	await page.goto(
		buildCredentialCreateHref({
			kind: 'secret',
			kindMode: 'required',
			name: input.name,
			description: input.description,
			allowedHosts: input.allowedHosts,
		}),
	)
	await waitForClientHydration(page)
	await page.getByLabel('Value', { exact: true }).fill(input.value)
	await page.getByTestId('connect-credential-save').click()
	await expect(page.getByTestId('connect-credential-saved')).toContainText(
		`${input.name} is saved`,
	)
}
export async function addMcpServerThroughUi(
	page: Page,
	orgSlug: string,
	name: string,
	url = 'http://127.0.0.1:9/mcp',
) {
	await page.goto(`/@${orgSlug}/-/mcp-servers/new`)
	await waitForClientHydration(page)
	await page.locator('input[name="name"]').fill(name)
	await page.getByLabel('Server URL').fill(url)
	await page
		.locator('button[type="submit"]')
		.and(page.getByRole('button', { name: 'Add server', exact: true }))
		.click()
	await expect(page).toHaveURL(/\/mcp-servers\/(?!new(?:\?|$))[^/?]+/)
	return new URL(page.url()).pathname.split('/').at(-1)!
}
