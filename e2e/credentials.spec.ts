import { buildCredentialApprovalHref } from '../packages/worker/universal/credential-contracts.ts'
import { credentialHostsMax } from '../packages/worker/universal/credential-host-input.ts'
import { connectAppMcpClient } from '../tools/mcp-oauth-client.ts'
import { saveKeyThroughUi } from './account-fixtures.ts'
import { createPreviewPackage } from '../tools/control-kody/package-create.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('both credential setup links let you review and edit a Key allowlist', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 90_000 : 60_000)
	const runId = Date.now()
	const user = await seedE2eUser({
		email: `credential-hosts-${runId}@example.com`,
		username: `credential-hosts-${runId}`,
		password: 'credential-hosts-password',
	})
	await login({ email: user.email, password: user.password, mode: 'login' })
	await page.setViewportSize({ width: 1280, height: 800 })
	await page.goto(
		`/connect/credential?kind=secret&kindMode=required&name=sentryApiToken&provider=sentry&org=${user.username}&allowedHosts=SENTRY.io,kent-c-dodds-tech-llc.sentry.io`,
	)
	await waitForClientHydration(page)
	const hosts = page.getByRole('textbox', { name: 'Allowed hosts' })
	const value = page.getByLabel('Value', { exact: true })
	const save = page.getByTestId('connect-credential-save')
	const advanced = page.getByText('Advanced configuration', { exact: true })
	await expect(value).toBeVisible()
	await expect(save).toBeVisible()
	await expect(hosts).toBeHidden()
	await expect(page.getByLabel('Name', { exact: true })).toBeHidden()
	await advanced.focus()
	await page.keyboard.press('Enter')
	await expect(hosts).toBeVisible()
	await expect(hosts).toHaveValue('SENTRY.io\nkent-c-dodds-tech-llc.sentry.io')
	await value.fill('first-test-key')
	await save.click()
	await page.getByRole('link', { name: 'View credential' }).click()
	const pane = page.getByRole('region', { name: 'sentryApiToken details' })
	await expect(pane.getByText('sentry.io', { exact: true })).toBeVisible()
	await expect(
		pane.getByText('kent-c-dodds-tech-llc.sentry.io', { exact: true }),
	).toBeVisible()

	const prefilledHosts = Array.from(
		{ length: credentialHostsMax - 1 },
		(_, index) => `host-${index}.example.com`,
	).join(',')
	await page.goto(
		`/connect/credential?kind=secret&kindMode=required&name=sentryApiToken&org=${user.username}&allowedHosts=${prefilledHosts}`,
	)
	await waitForClientHydration(page)
	await expect(hosts).toBeHidden()
	await page.getByTestId('connect-credential-replace').check()
	await expect(hosts).toBeVisible()
	await expect(hosts).toHaveAttribute('aria-invalid', 'true')
	await expect(
		page.getByText(
			`A credential can allow at most ${credentialHostsMax} hosts.`,
		),
	).toBeVisible()
	await expect(save).toBeDisabled()
	await hosts.fill('api.example.com')
	await expect(hosts).toBeVisible()
	await expect(save).toBeEnabled()

	await page.goto(
		`/connect/secret-set?kindMode=required&org=${user.username}&name=sentryApiToken&allowedHosts=api.example.com&allowed-host=broken.example.com%2Fpath`,
	)
	await waitForClientHydration(page)
	await expect(hosts).toHaveValue('api.example.com\nbroken.example.com/path')
	await expect(hosts).toHaveAttribute('aria-invalid', 'true')
	await expect(page.getByText(/"broken\.example\.com\/path"/)).toBeVisible()
	await expect(save).toBeDisabled()
	await page.getByTestId('connect-credential-replace').check()
	await expect(hosts).toHaveValue(/kent-c-dodds-tech-llc\.sentry\.io/)
	await hosts.fill('HTTPS://API.Example.com/, api.example.com')
	await expect(hosts).not.toHaveAttribute('aria-invalid', 'true')
	await value.fill('rotated-test-key')
	await save.click()
	await page.getByRole('link', { name: 'View credential' }).click()
	await expect(pane.getByText('api.example.com', { exact: true })).toBeVisible()
	await expect(pane.getByText('sentry.io', { exact: true })).toHaveCount(0)
	await expect(
		pane.getByText('kent-c-dodds-tech-llc.sentry.io', { exact: true }),
	).toHaveCount(0)
})

test('Credentials filters by kind and opens a key without exposing its value or legacy template', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 90_000 : 60_000)
	const runId = Date.now()
	const user = await seedE2eUser({
		email: `credentials-${runId}@example.com`,
		username: `credentials-${runId}`,
		password: 'credentials-password',
	})
	await login({ email: user.email, password: user.password, mode: 'login' })
	const value = `sk-never-shown-${runId}`
	await saveKeyThroughUi(page, {
		name: 'DEMO_API_KEY',
		value,
		description: 'Demo key',
		allowedHosts: ['api.example.com'],
	})

	await page.setViewportSize({ width: 1440, height: 900 })
	await page.goto(`/@${user.username}/-/credentials`)
	await waitForClientHydration(page)
	const table = page.getByRole('region', { name: 'Credentials', exact: true })
	const row = table.getByRole('link', { name: /DEMO_API_KEY/ })
	await expect(row).toBeVisible()
	const addCredential = page.getByRole('link', { name: 'Add credential' })
	await expect(addCredential).toHaveAttribute(
		'href',
		`/@${user.username}/-/credentials/new`,
	)
	await expect(
		page.getByRole('main').getByRole('link', { name: 'Secret providers' }),
	).toHaveAttribute('href', `/@${user.username}/-/secret-providers`)
	await expect(
		page.getByRole('link', { name: 'How credentials work' }),
	).toHaveAttribute('href', '/docs/credentials')

	await expect(
		page.getByRole('combobox', { name: 'Filter credentials by kind' }),
	).toBeHidden()
	await page.getByRole('button', { name: 'Filters', exact: true }).click()
	// A filter changes only the displayed rows. Keep the same mounted list and
	// do not invoke either a page loader or the session verifier.
	const requests: Array<string> = []
	const collectRequest = (request: { url(): string }) => {
		if (request.url().includes('/_serverFn/')) requests.push(request.url())
	}
	page.on('request', collectRequest)
	await table.evaluate((element) =>
		element.setAttribute('data-filter-mount', 'same'),
	)
	await page
		.getByRole('combobox', { name: 'Filter credentials by kind' })
		.fill('OAuth')
	// Repositioning the caret must keep the filtered option list intact.
	await page
		.getByRole('combobox', { name: 'Filter credentials by kind' })
		.click()
	await expect(
		page.getByRole('option', { name: 'API key', exact: true }),
	).toHaveCount(0)
	await page
		.getByRole('combobox', { name: 'Filter credentials by kind' })
		.press('Enter')
	await expect(page).toHaveURL(/\/credentials\?kind=oauth$/)
	await expect(row).toHaveCount(0)
	await page
		.getByRole('combobox', { name: 'Filter credentials by kind' })
		.fill('Key')
	await page
		.getByRole('combobox', { name: 'Filter credentials by kind' })
		.press('Enter')
	await expect(row).toBeVisible()
	// Do not wait for the search navigation before changing another filter.
	await page
		.getByLabel('Search credentials', { exact: true })
		.pressSequentially('DEMO')
	await page
		.getByRole('combobox', { name: 'Filter credentials by kind' })
		.fill('OAuth')
	await page
		.getByRole('combobox', { name: 'Filter credentials by kind' })
		.press('Enter')
	await expect(page).toHaveURL(
		(url) =>
			url.searchParams.get('q') === 'DEMO' &&
			url.searchParams.get('kind') === 'oauth',
	)
	await expect(row).toHaveCount(0)
	await page
		.getByRole('combobox', { name: 'Filter credentials by kind' })
		.fill('Key')
	await page
		.getByRole('combobox', { name: 'Filter credentials by kind' })
		.press('Enter')
	await expect(row).toBeVisible()
	await page.getByLabel('Search credentials', { exact: true }).fill('')
	await expect(page).toHaveURL(/\/credentials\?kind=secret$/)
	await expect(table).toHaveAttribute('data-filter-mount', 'same')
	page.off('request', collectRequest)
	expect(requests).toEqual([])

	// Copy what a package needs without opening the credential.
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
	const clipboard = () => page.evaluate(() => navigator.clipboard.readText())
	await table.getByRole('button', { name: 'Actions for DEMO_API_KEY' }).click()
	await page.getByRole('menuitem', { name: 'Copy name' }).click()
	await expect.poll(clipboard).toBe('DEMO_API_KEY')
	await row.click({ button: 'right' })
	await page.getByRole('menuitem', { name: 'Copy site', exact: true }).click()
	await expect.poll(clipboard).toBe('api.example.com')

	await row.click()
	await expect(page).toHaveURL(
		new RegExp(`/@${user.username}/-/credentials/[^/?]+\\?kind=secret$`),
	)
	const pane = page.getByRole('region', { name: 'DEMO_API_KEY details' })
	await expect(pane.getByText('{{secret:DEMO_API_KEY}}')).toHaveCount(0)
	await expect(pane.getByText('api.example.com')).toBeVisible()
	await expect(table).toHaveCount(0)
	await expect(pane.getByText('Authorization: Bearer {value}')).toBeHidden()
	await pane.getByText('Advanced settings').click()
	await expect(pane.getByText('Authorization: Bearer {value}')).toBeVisible()
	await expect(
		pane.getByRole('button', { name: 'Edit', exact: true }),
	).toBeVisible()
	await expect(page.getByText(value)).toHaveCount(0)

	// Return to the same filtered results.
	await page.getByRole('link', { name: 'Back to credentials' }).click()
	await expect(page).toHaveURL(
		new RegExp(`/@${user.username}/-/credentials\\?kind=secret$`),
	)
	await expect(pane).toHaveCount(0)
	await expect(row).toBeVisible()
	await page.getByRole('button', { name: 'Clear all' }).click()
	await expect(page).toHaveURL(new RegExp(`/@${user.username}/-/credentials$`))

	// The indexes Credentials folds together redirect to it, filtered. The
	// Integrations catalog and Secret providers keep their own pages.
	for (const [section, landing] of [
		['secrets', '/credentials?kind=secret'],
		['integrations', '/integrations'],
		['mcp-servers', '/credentials?kind=mcp'],
		['secret-providers', '/secret-providers'],
	] as const) {
		const response = await page.goto(`/@${user.username}/-/${section}`)
		expect(response?.status(), section).toBe(200)
		expect(page.url(), section).toMatch(
			new RegExp(`/@${user.username}/-${landing.replace('?', '\\?')}$`),
		)
	}

	await page.goto(`/@${user.username}/-/credentials/does-not-exist`)
	await waitForClientHydration(page)
	await expect(
		page
			.getByTestId('credentials-error')
			.getByRole('button', { name: 'Copy prompt for your agent' }),
	).toBeVisible()
})

test('the legacy secret editor loads values on demand and preserves them during metadata saves', async ({
	page,
	browser,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 90_000 : 60_000)
	const runId = Date.now()
	const user = await seedE2eUser({
		email: `legacy-secret-${runId}@example.com`,
		username: `legacy-secret-${runId}`,
		password: 'legacy-secret-password',
	})
	await login({ email: user.email, password: user.password, mode: 'login' })
	await saveKeyThroughUi(page, {
		name: 'EXISTING_KEY',
		value: `existing-${runId}`,
	})
	const document = await page.goto(
		`/@${user.username}/-/secrets/user/EXISTING_KEY`,
	)
	expect(await document!.text()).not.toContain(`existing-${runId}`)
	await waitForClientHydration(page)
	const valueField = page.getByLabel('Secret value', { exact: true })
	await expect(valueField).toHaveValue('')
	const revealResponse = page.waitForResponse((response) => {
		const path = new URL(response.url()).pathname
		return (
			path.startsWith('/_serverFn/') &&
			Buffer.from(path.slice('/_serverFn/'.length), 'base64url')
				.toString()
				.includes('revealAccountSecret')
		)
	})
	await page.getByRole('button', { name: 'Show secret value' }).click()
	await expect(valueField).toHaveValue(`existing-${runId}`)
	const revealed = await revealResponse
	expect(revealed.headers()['cache-control']).toContain('no-store')
	const sent = revealed.request()
	const contentType = sent.headers()['content-type']
	if (!contentType) throw new Error('Missing reveal request content type')
	const signedOut = await browser.newContext()
	try {
		const denied = await signedOut.request.post(sent.url(), {
			data: sent.postDataBuffer()!,
			headers: {
				'content-type': contentType,
				origin: new URL(sent.url()).origin,
				'x-tsr-serverFn': 'true',
			},
			maxRedirects: 0,
		})
		expect(await denied.text()).not.toContain(`existing-${runId}`)
	} finally {
		await signedOut.close()
	}
	await page.getByRole('button', { name: 'Hide secret value' }).click()
	await expect(valueField).toHaveValue('')
	await expect(page.getByRole('table', { name: 'Saved secrets' })).toHaveCount(
		0,
	)
	await page.goto(`/@${user.username}/-/secrets/new?q=NEW&description=Draft`)
	await waitForClientHydration(page)
	await expect(
		page.getByRole('textbox', { name: 'Description', exact: true }),
	).toHaveValue('Draft')
	await expect(
		page.getByRole('heading', { name: 'New secret', exact: true }),
	).toBeVisible()
	await page.getByRole('textbox', { name: 'Name', exact: true }).fill('NEW_KEY')
	await page.getByLabel('Secret value', { exact: true }).fill(`new-${runId}`)
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(page).toHaveURL(
		`/@${user.username}/-/secrets/user/NEW_KEY?q=NEW`,
	)
	await expect(
		page.getByRole('heading', { name: 'NEW_KEY', exact: true }),
	).toBeVisible()
	await expect(page.getByText('Created secret.', { exact: true })).toBeVisible()
	await page.getByRole('button', { name: 'Dismiss notification' }).click()
	await page
		.getByRole('textbox', { name: 'Description', exact: true })
		.fill('Updated legacy description')
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(page.getByText('Saved secret.', { exact: true })).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await expect(
		page.getByRole('textbox', { name: 'Description', exact: true }),
	).toHaveValue('Updated legacy description')
	await expect(valueField).toHaveValue('')
	await page.getByRole('button', { name: 'Show secret value' }).click()
	await expect(valueField).toHaveValue(`new-${runId}`)
	await page.getByRole('link', { name: 'Back to secrets' }).click()
	await expect(
		page.getByRole('searchbox', { name: 'Search credentials' }),
	).toHaveValue('NEW')
	await expect(page.getByRole('link', { name: /NEW_KEY/ })).toBeVisible()
	await expect(valueField).toHaveCount(0)
})

test('the creation link saves Key, URL, and login credentials from their prefill', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 90_000 : 60_000)
	const runId = Date.now()
	const user = await seedE2eUser({
		email: `credential-link-${runId}@example.com`,
		username: `credential-link-${runId}`,
		password: 'credential-link-password',
	})
	await login({ email: user.email, password: user.password, mode: 'login' })
	const value = `re-never-shown-${runId}`

	await page.goto(
		'/connect/credential?kind=secret&kindMode=required&name=DIGEST_KEY&provider=resend&allowedHosts=api.resend.com&forPackage=pr-digest&need=email',
	)
	await waitForClientHydration(page)
	// The org-less link opens the signup org's creation page, query intact.
	await expect(page).toHaveURL(
		new RegExp(
			`/@${user.username}/-/credentials/new\\?kind=secret&kindMode=required&name=DIGEST_KEY&`,
		),
	)
	await expect(page.getByRole('heading', { name: 'Add a key' })).toBeVisible()
	const advancedConfiguration = page.getByText('Advanced configuration', {
		exact: true,
	})
	await expect(page.getByLabel('Value', { exact: true })).toBeVisible()
	await expect(page.getByLabel('Name', { exact: true })).toBeHidden()
	await advancedConfiguration.click()
	await expect(
		page.getByText('This link asks for a Key credential.'),
	).toBeVisible()
	await expect(page.getByTestId('credential-kind-oauth')).toHaveCount(0)
	await expect(page.getByLabel('Name')).toHaveValue('DIGEST_KEY')
	await expect(page.getByLabel(/Allowed hosts/)).toHaveValue('api.resend.com')
	await advancedConfiguration.click()
	await page.getByRole('textbox', { name: 'Value' }).fill(value)
	await page.getByTestId('connect-credential-save').click()
	await expect(page.getByTestId('connect-credential-saved')).toContainText(
		'DIGEST_KEY is saved',
	)
	await expect(page.getByText(value)).toHaveCount(0)
	await expect
		.poll(async () => {
			const href = await page
				.getByTestId('connect-credential-approve')
				.getAttribute('href')
			if (!href) return null
			const url = new URL(href, page.url())
			return {
				origin: url.origin,
				pathname: url.pathname,
				params: [...url.searchParams],
			}
		})
		.toEqual({
			origin: new URL(page.url()).origin,
			pathname: `/@${user.username}/pr-digest/approve-credentials`,
			params: [['mine[email]', expect.stringMatching(/^id:[^&]+$/)]],
		})

	await page.getByRole('link', { name: 'View credential' }).click()
	const pane = page.getByRole('region', { name: 'DIGEST_KEY details' })
	await expect(pane.getByText('api.resend.com')).toBeVisible()
	await expect(pane.getByText('resend', { exact: true })).toBeVisible()

	// A hinted kind can change; OAuth hands the prefill to /connect/oauth.
	await page.goto('/connect/credential?kind=secret&provider=github')
	await waitForClientHydration(page)
	await expect(advancedConfiguration).toHaveCount(0)
	const otherKinds = page.getByTestId('connect-credential-other-kinds')
	await expect(page.getByTestId('credential-kind-secret')).toBeVisible()
	await expect(page.getByTestId('credential-kind-oauth')).toBeHidden()
	await otherKinds.getByText('Use a different kind').focus()
	await page.keyboard.press('Enter')
	await expect(otherKinds).toHaveAttribute('open', '')
	await otherKinds.getByTestId('credential-kind-oauth').click()
	await expect(page).toHaveURL(
		new RegExp(
			`/@${user.username}/-/credentials/new\\?kind=oauth&provider=github$`,
		),
	)
	await expect(page.getByTestId('connect-credential-continue')).toHaveAttribute(
		'href',
		`/connect/oauth?kind=oauth&provider=github&org=${user.username}`,
	)

	// A URL credential takes its hosts; a value off those hosts is refused
	// with a prompt the person can hand their agent.
	await page.goto(
		'/connect/credential?kind=url&kindMode=required&name=BOT_URL&allowedHosts=api.telegram.org',
	)
	await waitForClientHydration(page)
	await expect(
		page.getByRole('heading', { name: 'Add a URL credential' }),
	).toBeVisible()
	await expect(page.getByLabel(/^Hosts/)).toHaveValue('api.telegram.org')
	const urlValue = `https://api.telegram.org/bot${runId}:never-shown/sendMessage`
	await page
		.getByRole('textbox', { name: 'Value' })
		.fill('https://hooks.example.com/elsewhere')
	await page.getByTestId('connect-credential-save').click()
	await expect(page.getByTestId('connect-credential-message')).toContainText(
		'must be one of its hosts',
	)
	await expect(
		page.getByRole('button', { name: 'Copy prompt for your agent' }),
	).toBeVisible()
	await page.getByRole('textbox', { name: 'Value' }).fill(urlValue)
	await page.getByTestId('connect-credential-save').click()
	await expect(page.getByTestId('connect-credential-saved')).toContainText(
		'BOT_URL is saved',
	)
	await page.getByRole('link', { name: 'View credential' }).click()
	const urlPane = page.getByRole('region', { name: 'BOT_URL details' })
	await expect(urlPane.getByText('api.telegram.org')).toBeVisible()
	await expect(page.getByText(urlValue)).toHaveCount(0)
	await urlPane.getByTestId('credential-edit').click()
	const advanced = urlPane.getByTestId('secret-editor-advanced')
	await advanced.locator('summary').click()
	await expect(advanced).toContainText('To change sites, use Add credential')
	await expect(
		advanced.locator('[data-repeat-list="allowed-hosts"]'),
	).toHaveCount(0)
	await expect(advanced.getByRole('button', { name: 'Add site' })).toHaveCount(
		0,
	)
	await urlPane
		.getByRole('textbox', { name: 'Description' })
		.fill('URL metadata update')
	const metadataSave = page.waitForRequest(
		(request) =>
			request.method() === 'POST' &&
			request.url().includes('/_serverFn/') &&
			request.postData()?.includes('URL metadata update') === true,
	)
	await urlPane.getByRole('button', { name: 'Save', exact: true }).click()
	expect((await metadataSave).postData()?.includes('api.telegram.org')).toBe(
		true,
	)
	await expect(urlPane.getByText('URL metadata update')).toBeVisible()
	await page.reload()
	await expect(urlPane.getByText('api.telegram.org')).toBeVisible()
	await expect(urlPane.getByText('URL metadata update')).toBeVisible()

	// A login link carries its exchange, so the person types only the fields
	// the exchange body names.
	const exchange = {
		url: 'https://api.example.com/session',
		bodyFormat: 'json',
		body: { email: '{email}', password: '{password}' },
		tokenPath: 'data.token',
	}
	await page.goto(
		`/connect/credential?kind=login&name=SITE_LOGIN&allowedHosts=api.example.com&loginExchange=${encodeURIComponent(JSON.stringify(exchange))}`,
	)
	await waitForClientHydration(page)
	await expect(
		page.getByTestId('connect-credential-login-exchange'),
	).toContainText('api.example.com')
	await page.getByLabel('Email').fill('me@example.com')
	await page.getByRole('textbox', { name: 'Password' }).fill(`pw-${runId}`)
	await page.getByTestId('connect-credential-save').click()
	await expect(page.getByTestId('connect-credential-saved')).toContainText(
		'SITE_LOGIN is saved',
	)
})

test('a bare create page leads with the agent prompt, and links open the form directly', async ({
	page,
	seedE2eUser,
	login,
	baseURL,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 90_000)
	const runId = Date.now()
	const user = await seedE2eUser({
		email: `cl-${runId}@example.com`,
		username: `cl-${runId}`,
		password: 'credential-landing-password',
	})
	await login({ email: user.email, password: user.password, mode: 'login' })
	const created = await createPreviewPackage({
		origin: baseURL!,
		email: user.email,
		password: user.password,
		kodyId: 'example',
		headAhead: false,
	})

	const isPackageChoicesRequest = (url: string) => {
		const prefix = '/_serverFn/'
		const path = new URL(url).pathname
		return (
			path.startsWith(prefix) &&
			Buffer.from(path.slice(prefix.length), 'base64url')
				.toString()
				.includes('loadCredentialsPackageChoices')
		)
	}
	let packageChoiceRequests = 0
	page.on('request', (request) => {
		if (isPackageChoicesRequest(request.url())) packageChoiceRequests += 1
	})

	// Server HTML already leads with the agent card; the form is not there.
	const html = await (
		await page.request.get(`/@${user.username}/-/credentials/new`)
	).text()
	expect(html).toContain('data-testid="connect-credential-agent-first"')
	expect(html).not.toContain('data-testid="connect-credential-save"')

	await page.goto(`/@${user.username}/-/credentials/new`)
	await waitForClientHydration(page)
	const card = page.getByTestId('connect-credential-agent-first')
	await expect(card).toBeVisible()
	await expect(card.getByRole('button', { name: 'Copy prompt' })).toBeVisible()
	await expect(page.getByTestId('connect-credential-save')).toHaveCount(0)
	await card.getByRole('button', { name: 'Create one manually' }).click()
	await expect(card).toHaveCount(0)
	await expect(
		page.getByRole('region', { name: 'Credential kind' }),
	).toBeFocused()
	expect(await page.evaluate(() => window.scrollY)).toBe(0)
	await expect(page.getByTestId('connect-credential-other-kinds')).toHaveCount(
		0,
	)
	await expect(page.getByTestId('credential-kind-oauth')).toBeVisible()
	await expect(page.getByTestId('credential-kind-signing')).toBeVisible()

	// One org control: any package by default, or a single searchable checkbox list.
	const access = page.getByTestId('connect-credential-package-access')
	await expect(access.getByLabel('Any package in this org')).toBeChecked()
	await expect(access.getByRole('combobox')).toHaveCount(0)
	expect(packageChoiceRequests).toBe(0)
	const packageChoices = page.waitForResponse((response) =>
		isPackageChoicesRequest(response.url()),
	)
	await access.getByLabel('Only selected packages').check()
	expect((await packageChoices).ok()).toBe(true)
	const searchInput = access.getByRole('searchbox', { name: 'Search packages' })
	await searchInput.fill('exam')
	await searchInput.press('Enter')
	await expect(page.getByTestId('connect-credential-saved')).toHaveCount(0)
	await expect(page.getByTestId('connect-credential-message')).toHaveCount(0)
	const selected = access.getByRole('list', { name: 'Allowed packages' })
	await expect(selected).toContainText(created.packageId)
	const exampleCheckbox = selected.getByRole('checkbox', {
		name: /^Select package /,
	})
	await expect(exampleCheckbox).not.toBeChecked()
	await exampleCheckbox.check()
	await expect(
		access.getByTestId('connect-credential-allowed-package-count-badge'),
	).toHaveText('1')
	await exampleCheckbox.uncheck()
	await expect(
		access.getByTestId('connect-credential-allowed-package-count-badge'),
	).toHaveText('0')

	// Without prefilled hosts, show the empty field. Unknown locks stay removable.
	await page.goto(
		`/@${user.username}/-/credentials/new?name=LOCKED_KEY&allowedPackages=pkg_missing`,
	)
	await waitForClientHydration(page)
	await expect(page.getByTestId('connect-credential-agent-first')).toHaveCount(
		0,
	)
	await expect(
		page.getByText('Advanced configuration', { exact: true }),
	).toHaveCount(0)
	const hosts = page.getByRole('textbox', { name: 'Allowed hosts' })
	await expect(hosts).toBeVisible()
	await expect(hosts).toHaveValue('')
	await expect(page.getByLabel('Name')).toHaveValue('LOCKED_KEY')
	await expect(page.getByLabel('Only selected packages')).toBeChecked()
	const missing = page.getByRole('list', { name: 'Allowed packages' })
	await expect(missing).toContainText('not found in this org')
	const missingCheckbox = missing.getByRole('checkbox', {
		name: 'Select package pkg_missing',
	})
	await expect(missingCheckbox).toBeChecked()
	await missingCheckbox.click()
	await expect(missing).not.toContainText('pkg_missing')

	// A link that names a package keeps the package key flow.
	await page.goto(
		`/@${user.username}/-/credentials/new?kind=secret&name=PKG_KEY&scope=package&packageId=${created.packageId}&allowedHosts=api.example.com`,
	)
	await waitForClientHydration(page)
	await expect(page.getByTestId('connect-credential-agent-first')).toHaveCount(
		0,
	)
	await page.getByText('Advanced configuration', { exact: true }).click()
	await expect(
		page.getByTestId('connect-credential-package-key'),
	).toContainText('can read this key')
	await expect(page.getByLabel('Any package in this org')).toHaveCount(0)

	// The package's own Credentials tab opens that same package key flow.
	await page.goto(`/@${user.username}/example/credentials`)
	await waitForClientHydration(page)
	const packageTabs = page.getByRole('navigation', { name: 'Repository' })
	await packageTabs
		.getByRole('link', { name: 'Default mappings', exact: true })
		.click()
	await expect(page.getByTestId('package-mappings')).toBeVisible()
	await expect(page.getByTestId('package-credentials-error')).toHaveCount(0)
	await packageTabs.getByRole('link', { name: 'Triggers', exact: true }).click()
	await expect(page.getByTestId('package-triggers')).toBeVisible()
	await expect(page.getByTestId('package-credentials-error')).toHaveCount(0)
	await packageTabs
		.getByRole('link', { name: 'Credentials', exact: true })
		.click()
	await page.getByTestId('package-credentials-add-key').click()
	await expect(page).toHaveURL(
		new RegExp(`scope=package&packageId=${created.packageId}`),
	)
	await expect(
		page.getByTestId('connect-credential-package-key'),
	).toContainText('can read this key')

	await page.getByLabel('Name', { exact: true }).fill('PKG_KEY')
	await page.getByLabel('Value', { exact: true }).fill(`package-key-${runId}`)
	await page.getByTestId('connect-credential-save').click()
	await expect(page.getByTestId('connect-credential-saved')).toContainText(
		'PKG_KEY is saved',
	)
	const document = await page.goto(
		`/@${user.username}/-/secrets/package/${created.packageId}/PKG_KEY`,
	)
	expect(document!.status()).toBe(200)
	expect(await document!.text()).not.toContain(`package-key-${runId}`)
	await waitForClientHydration(page)
	const packageValue = page.getByLabel('Secret value', { exact: true })
	await expect(packageValue).toHaveValue('')
	await page.getByRole('button', { name: 'Show secret value' }).click()
	await expect(packageValue).toHaveValue(`package-key-${runId}`)
})

test('a package mapping loads its credential choices when Change opens', async ({
	page,
	request,
	seedE2eUser,
	login,
	baseURL,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 90_000)
	const stamp = Date.now()
	const user = await seedE2eUser({
		email: `picker-${stamp}@example.com`,
		username: `picker-${stamp}`,
		password: 'package-mapping-picker-password',
	})
	await login({ email: user.email, password: user.password, mode: 'login' })
	const kodyId = 'mapping-example'
	await using connection = await connectAppMcpClient(baseURL!, user)
	const published = await connection.client.callTool({
		name: 'execute',
		arguments: {
			code: `import { kody } from 'kody:runtime'
export default async function main(input) {
	return await kody.packageSave({ files: input.files })
}`,
			params: {
				files: [
					{
						path: 'package.json',
						content: JSON.stringify({
							name: `@${user.username}/${kodyId}`,
							exports: { '.': './src/index.ts' },
							kody: {
								id: kodyId,
								description: 'Mapping picker browser fixture',
								credentials: {
									mail: {
										kind: 'secret',
										provider: 'resend',
										description: 'Send email',
									},
								},
							},
						}),
					},
					{
						path: 'README.md',
						content:
							'# Mapping example\n\n## Intent\n\nVerify the credential mapping picker.\n',
					},
					{
						path: 'AGENTS.md',
						content: '# Agent notes\n\nOpen the mapping picker.\n',
					},
					{
						path: 'src/index.ts',
						content: 'export default function main() { return { ok: true } }\n',
					},
				],
			},
		},
	})
	expect(published.isError, JSON.stringify(published.content)).not.toBe(true)

	await page.goto(
		`/connect/credential?kind=secret&kindMode=required&name=picker_mail&provider=resend&org=${user.username}`,
	)
	await waitForClientHydration(page)
	await page.getByLabel('Value', { exact: true }).fill('local-fixture-key')
	await page.getByTestId('connect-credential-save').click()
	await expect(page.getByTestId('connect-credential-saved')).toContainText(
		'picker_mail is saved',
	)

	const pickerRequests: Array<string> = []
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (
			url.pathname.startsWith('/_serverFn/') &&
			[...url.searchParams.values()].some((value) =>
				value.includes('"needKey"'),
			)
		) {
			pickerRequests.push(request.url())
		}
	})
	await page.goto(`/@${user.username}/${kodyId}/mappings`)
	await waitForClientHydration(page)
	const change = page.getByRole('button', {
		name: 'Change the org default for mail',
	})
	await expect(change).toBeVisible()
	expect(pickerRequests).toHaveLength(0)
	const editor = page.getByTestId('package-mapping-editor')

	await change.click()
	await expect(editor.getByRole('radio', { name: 'picker_mail' })).toBeVisible()
	expect(pickerRequests).toHaveLength(1)
	await editor.getByRole('button', { name: 'Cancel' }).click()
	await change.click()
	await expect(editor.getByRole('radio', { name: 'picker_mail' })).toBeVisible()
	expect(pickerRequests).toHaveLength(1)
	const signedOut = await request.get(pickerRequests[0]!, { maxRedirects: 0 })
	expect(await signedOut.text()).not.toContain('picker_mail')

	const approval = buildCredentialApprovalHref({
		username: user.username,
		kodyId,
		changes: [
			{
				target: { type: 'default', layer: 'org' },
				needKey: 'mail',
				credentials: [{ name: 'picker_mail', scope: 'org' }],
			},
		],
	})
	const document = await page.goto(approval)
	expect(document?.status()).toBe(200)
	const html = await document!.text()
	expect(html).toContain('data-testid="approval-change-0"')
	expect(html).toContain('picker_mail')
	expect(html).not.toContain('local-fixture-key')
	await expect(page.getByTestId('credential-approval-approve')).toBeEnabled()

	await page.goto(
		`/connect/credential?kind=secret&kindMode=required&name=alternate_mail&provider=resend&org=${user.username}`,
	)
	await waitForClientHydration(page)
	await page.getByLabel('Value', { exact: true }).fill('alternate-fixture-key')
	await page.getByTestId('connect-credential-save').click()
	await expect(page.getByTestId('connect-credential-saved')).toContainText(
		'alternate_mail is saved',
	)
	await page.goto(`/@${user.username}/${kodyId}/mappings`)
	await waitForClientHydration(page)
	const banner = page.getByTestId('package-credentials-incomplete')
	const row = page.getByTestId('package-mapping-mail')
	const picker = row.getByRole('combobox', {
		name: 'Credential for mail in your default',
	})
	const screenshotDir = process.env.KODY_E2E_SCREENSHOT_DIR
	await expect(banner).toContainText('1 mapping needs attention')
	if (screenshotDir)
		await banner.screenshot({ path: `${screenshotDir}/banner.png` })
	await banner.getByRole('link', { name: 'Go to mail mapping' }).click()
	await expect(page).toHaveURL(/#package-mapping-mail$/)
	await expect(picker).toBeInViewport()
	await expect(picker.locator('option')).toHaveCount(3)
	await expect(picker.getByRole('option', { name: 'picker_mail' })).toHaveCount(
		1,
	)
	await expect(
		picker.getByRole('option', { name: 'alternate_mail' }),
	).toHaveCount(1)
	if (screenshotDir)
		await row.screenshot({ path: `${screenshotDir}/before-choice.png` })
	await picker.selectOption({ label: 'picker_mail' })
	await row.getByRole('button', { name: 'Save mapping' }).click()
	await expect(banner).toHaveCount(0)
	await expect(row.locator('dd').last()).toContainText('picker_mail')
	if (screenshotDir)
		await row.screenshot({ path: `${screenshotDir}/after-choice.png` })
	await page.reload()
	await waitForClientHydration(page)
	await expect(banner).toHaveCount(0)
	await expect(row.locator('dd').last()).toContainText('picker_mail')
	await row
		.getByRole('button', { name: 'Change your default for mail' })
		.click()
	await expect(editor.getByRole('radio', { name: 'picker_mail' })).toBeChecked()
	await editor.getByRole('radio', { name: 'alternate_mail' }).check()
	await editor.getByRole('button', { name: 'Save mapping' }).click()
	await expect(row.locator('dd').last()).toContainText('alternate_mail')
})

test('the access summary reflects a save before the credential refresh finishes', async ({
	page,
	seedE2eUser,
	login,
	baseURL,
}) => {
	test.setTimeout(90000)
	const id = Date.now()
	const user = await seedE2eUser({
		email: `access-${id}@example.com`,
		username: `access-${id}`,
		password: 'credential-access-password',
	})
	await login({ ...user, mode: 'login' })
	await createPreviewPackage({
		origin: baseURL!,
		email: user.email,
		password: user.password,
		kodyId: 'example',
		headAhead: false,
	})
	await saveKeyThroughUi(page, {
		name: 'ACCESS_KEY',
		value: 'sample-value',
		allowedHosts: ['api.example.com'],
	})
	await page.getByRole('link', { name: 'View credential' }).click()
	const summary = page
		.locator('summary')
		.filter({ hasText: 'Which packages can use it?' })
	const whoHasAccess = page
		.locator('summary')
		.filter({ hasText: 'Who has access' })
	await whoHasAccess.click()
	await expect(
		page.getByText('No direct grants.', { exact: true }),
	).toBeVisible()
	await expect(
		page.getByText(/Org Owners and Admins have access/),
	).toBeVisible()
	await whoHasAccess.click()
	await summary.click()
	const panel = page.getByTestId('credential-access-panel')
	await panel.getByRole('button', { name: 'Edit access' }).click()
	await expect(panel.getByLabel('Use default access')).toBeChecked()
	await panel.getByLabel('Only selected packages').check()
	await panel.getByRole('searchbox', { name: 'Search packages' }).fill('exam')
	await panel
		.getByRole('list', { name: 'Allowed packages' })
		.getByRole('checkbox', { name: /^Select package / })
		.check()
	await expect(summary).toContainText('Default access')
	let release!: () => void
	const held = new Promise<void>((resolve) => {
		release = resolve
	})
	let refreshing = false
	await page.route('**/_serverFn/**', async (route) => {
		const path = new URL(route.request().url()).pathname
		if (
			Buffer.from(path.slice('/_serverFn/'.length), 'base64url')
				.toString()
				.includes('loadCredentialsPage')
		) {
			refreshing = true
			await held
		}
		await route.continue()
	})
	try {
		await panel.getByRole('button', { name: 'Save access' }).click()
		await expect(panel.getByText('Access saved.')).toBeVisible()
		await expect.poll(() => refreshing).toBe(true)
		await expect(summary).toContainText('1 package')
	} finally {
		release()
		await page.unrouteAll({ behavior: 'wait' })
	}
})
