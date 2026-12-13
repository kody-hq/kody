import type { ConsoleMessage, Page } from '@playwright/test'
import { readE2eCloudflareMockState } from '../tools/e2e-cloudflare-mock-state.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'
import { observeRehearsalOauthAuthorizations } from './rehearsal-oauth.ts'

// Changing the client ID of an app behind a live connection must ask first:
// replace the app explicitly, or save a separate app + connection.
async function connectRehearsal(input: {
	page: Page
	configuration: URLSearchParams
	clientId: string
	beforeSave?: () => Promise<void>
}) {
	const { page, configuration } = input
	await page.goto(`/connect/oauth?${configuration}`)
	await waitForClientHydration(page)
	// Existing connections land on the connect step. Open setup first.
	const edit = page.getByRole('button', { name: 'Edit app credentials' })
	const clientIdField = page.locator('input[name="oauthClientId"]')
	await expect(edit.or(clientIdField)).toBeVisible()
	if (await edit.isVisible()) await edit.click()
	await expect(clientIdField).toBeVisible()
	await clientIdField.fill(input.clientId)
	// A stored secret is bound to the saved client ID. Changing the ID
	// reveals the secret field; a one-shot isVisible() loses that React
	// render and token exchange then fails with "No saved client secret
	// matches this client ID and token URL."
	const secretField = page.locator('input[name="oauthClientSecret"]')
	await expect(secretField).toBeVisible()
	await secretField.fill('rehearsal-secret')
	await input.beforeSave?.()
	await page.getByRole('button', { name: 'Save and continue' }).click()
}

async function finishConnect(page: Page, name: string) {
	const connected = page.getByText("You're connected.", { exact: true })
	const missingSecret = page.getByText(
		'No saved client secret matches this client ID and token URL',
	)
	const browserErrors: Array<string> = []
	const recordConsole = (message: ConsoleMessage) => {
		if (message.type() === 'error') browserErrors.push(message.text())
	}
	const recordPageError = (error: Error) => browserErrors.push(error.message)
	page.on('console', recordConsole)
	page.on('pageerror', recordPageError)
	try {
		await page.getByRole('button', { name: `Continue to ${name}` }).click()
		await expect(connected.or(missingSecret)).toBeVisible({
			timeout: 20_000,
		})
	} catch (error) {
		// The callback can stop in several places. Name the one it stopped in.
		const shown = await page
			.getByRole('main')
			.innerText({ timeout: 2_000 })
			.catch(() => '(page text unavailable)')
		throw new Error(
			[
				`The OAuth callback for ${name} never finished.`,
				`URL: ${page.url()}`,
				`Page shows: ${shown.replace(/\s+/g, ' ').slice(0, 600)}`,
				`Browser errors: ${browserErrors.join(' | ').slice(0, 1200) || 'none'}`,
			].join('\n'),
			{ cause: error },
		)
	} finally {
		page.off('console', recordConsole)
		page.off('pageerror', recordPageError)
	}
	await expect(missingSecret).toHaveCount(0)
	await expect(connected).toBeVisible()
}

test('a changed client ID on a live connection warns, then saves as a new connection or replaces explicitly', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 90_000 : 60_000)
	const id = crypto.randomUUID().slice(0, 8)
	const user = await seedE2eUser({
		email: `oauth-live-${id}@example.com`,
		username: `oauth-live-${id}`,
	})
	await login({ ...user, mode: 'login' })
	const provider = `rehearsal-${id}`
	const mock = readE2eCloudflareMockState()
	const authorizeUrl = `${mock.origin}/__mocks/rehearsal/oauth/authorize`
	const authorizations = observeRehearsalOauthAuthorizations(page, authorizeUrl)
	const configuration = new URLSearchParams({
		provider,
		authorizeUrl,
		tokenUrl: `${mock.origin}/__mocks/rehearsal/oauth/token`,
		flow: 'confidential',
		allowedHosts: new URL(mock.origin).hostname,
	})

	await connectRehearsal({
		page,
		configuration,
		clientId: 'rehearsal-client',
	})
	await finishConnect(page, provider)

	// Save as a new connection: nothing is saved until a name is chosen.
	await connectRehearsal({
		page,
		configuration,
		clientId: 'rehearsal-client-b',
	})
	const warning = page.getByTestId('connect-live-replace-warning')
	await expect(warning).toBeVisible()
	await expect(warning).toContainText(`${provider} is connected through the`)
	await expect(warning).toContainText('stops working until you reconnect it')
	await warning
		.getByRole('button', { name: 'Save as a new connection' })
		.click()
	const nameField = warning.locator('input[name="newConnectionName"]')
	await expect(nameField).toHaveValue(`${provider}-2`)
	await nameField.fill(provider.toUpperCase())
	await warning.getByRole('button', { name: 'Save as new connection' }).click()
	await expect(warning).toContainText(`Pick a name other than ${provider}.`)
	await nameField.fill(`${provider}-2`)
	await page.locator('input[name="oauthClientSecret"]').fill('rehearsal-secret')
	await warning.getByRole('button', { name: 'Save as new connection' }).click()
	await finishConnect(page, `${provider}-2`)

	await page.goto(`/@${user.username}/-/credentials?kind=oauth`)
	const credentials = page.getByRole('region', {
		name: 'Credentials',
		exact: true,
	})
	await expect(
		credentials.getByRole('link', { name: new RegExp(`^${provider}\\b`) }),
	).toHaveCount(2)

	// Replace this app: explicit, keeps today's in-place behavior.
	await connectRehearsal({
		page,
		configuration,
		clientId: 'rehearsal-client-c',
	})
	await expect(warning).toBeVisible()
	await warning.getByRole('button', { name: 'Replace this app' }).click()
	await expect(warning).toBeHidden()
	await finishConnect(page, provider)
	expect(
		authorizations.map((url) => url.searchParams.get('client_id')),
	).toEqual(['rehearsal-client', 'rehearsal-client-b', 'rehearsal-client-c'])
})
