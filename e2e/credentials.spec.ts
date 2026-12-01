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
	await expect(hosts).toBeInViewport()
	await expect(hosts).toHaveValue('SENTRY.io\nkent-c-dodds-tech-llc.sentry.io')
	await value.fill('first-test-key')
	await save.click()
	await page.getByRole('link', { name: 'View credential' }).click()
	const pane = page.getByRole('region', { name: 'sentryApiToken details' })
	await expect(pane.getByText('sentry.io', { exact: true })).toBeVisible()
	await expect(
		pane.getByText('kent-c-dodds-tech-llc.sentry.io', { exact: true }),
	).toBeVisible()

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

test('Credentials lists a key, filters by kind, and opens its detail pane without the value', async ({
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
		addCredential
			.locator('xpath=..')
			.getByRole('link', { name: 'Secret providers' }),
	).toHaveAttribute('href', `/@${user.username}/-/secret-providers`)
	await expect(
		page.getByRole('link', { name: 'How credentials work' }),
	).toHaveAttribute('href', '/docs/credentials')

	// A filter changes only the displayed rows. Keep the same mounted table and
	// do not invoke either a page loader or the session verifier.
	const requests: string[] = []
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
		page.getByRole('option', { name: 'Key', exact: true }),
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

	await row.click()
	await expect(page).toHaveURL(
		new RegExp(`/@${user.username}/-/credentials/[^/?]+\\?kind=secret$`),
	)
	const pane = page.getByRole('region', { name: 'DEMO_API_KEY details' })
	await expect(pane.getByText('{{secret:DEMO_API_KEY}}')).toBeVisible()
	await expect(pane.getByText('api.example.com')).toBeVisible()
	await expect(pane.getByText('Authorization: Bearer {value}')).toBeVisible()
	await expect(
		pane.getByRole('button', { name: 'Edit', exact: true }),
	).toBeVisible()
	await expect(page.getByText(value)).toHaveCount(0)

	// The open row collapses back to the list, keeping the filter.
	await row.click()
	await expect(page).toHaveURL(
		new RegExp(`/@${user.username}/-/credentials\\?kind=secret$`),
	)
	await expect(pane).toHaveCount(0)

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

test('the legacy secret editor confirms creations and metadata saves', async ({
	page,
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
	await page.goto(`/@${user.username}/-/secrets/user/EXISTING_KEY`)
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'New secret', exact: true }).click()
	await expect(page).toHaveURL(new RegExp(`/@${user.username}/-/secrets/new$`))
	await expect(
		page.getByRole('heading', { name: 'New secret', exact: true }),
	).toBeVisible()
	await page.getByRole('textbox', { name: 'Name', exact: true }).fill('NEW_KEY')
	await page.getByLabel('Secret value', { exact: true }).fill(`new-${runId}`)
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(page).toHaveURL(
		new RegExp(`/@${user.username}/-/secrets/user/NEW_KEY$`),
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
	await expect(
		page.getByText('This link asks for a Key credential.'),
	).toBeVisible()
	await expect(page.getByTestId('credential-kind-oauth')).toHaveCount(0)
	await expect(page.getByLabel('Name')).toHaveValue('DIGEST_KEY')
	await expect(page.getByLabel(/Allowed hosts/)).toHaveValue('api.resend.com')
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

	// One org control: any package by default, or a searchable lock list.
	const access = page.getByTestId('connect-credential-package-access')
	await expect(access.getByLabel('Any package in this org')).toBeChecked()
	await expect(access.getByRole('combobox')).toHaveCount(0)
	await access.getByLabel('Only selected packages').check()
	await access.getByRole('button', { name: 'Add packages' }).click()
	const picker = access.getByRole('combobox', { name: 'Add allowed package' })
	await picker.fill('exam')
	await page.keyboard.press('ArrowDown')
	await page.keyboard.press('Enter')
	const selected = access.getByRole('list', { name: 'Allowed packages' })
	await expect(selected).toContainText(created.packageId)
	await selected.getByRole('checkbox', { name: /^Select package / }).check()
	await access.getByRole('button', { name: 'Remove (1)' }).click()
	await expect(selected).toHaveCount(0)

	// A lock the org does not have stays listed and removable.
	await page.goto(
		`/@${user.username}/-/credentials/new?name=LOCKED_KEY&allowedPackages=pkg_missing`,
	)
	await waitForClientHydration(page)
	await expect(page.getByTestId('connect-credential-agent-first')).toHaveCount(
		0,
	)
	await expect(page.getByLabel('Name')).toHaveValue('LOCKED_KEY')
	await expect(page.getByLabel('Only selected packages')).toBeChecked()
	const missing = page.getByRole('list', { name: 'Allowed packages' })
	await expect(missing).toContainText('not found in this org')
	await missing
		.getByRole('checkbox', { name: 'Select package pkg_missing' })
		.check()
	await page
		.getByTestId('connect-credential-package-access')
		.getByRole('button', { name: 'Remove (1)' })
		.click()
	await expect(missing).toHaveCount(0)

	// A link that names a package keeps the package key flow.
	await page.goto(
		`/@${user.username}/-/credentials/new?kind=secret&name=PKG_KEY&scope=package&packageId=${created.packageId}`,
	)
	await waitForClientHydration(page)
	await expect(page.getByTestId('connect-credential-agent-first')).toHaveCount(
		0,
	)
	await expect(
		page.getByTestId('connect-credential-package-key'),
	).toContainText('can read this key')
	await expect(page.getByLabel('Any package in this org')).toHaveCount(0)

	// The package's own Credentials tab opens that same package key flow.
	await page.goto(`/@${user.username}/example/credentials`)
	await waitForClientHydration(page)
	await page.getByTestId('package-credentials-add-key').click()
	await expect(page).toHaveURL(
		new RegExp(`scope=package&packageId=${created.packageId}`),
	)
	await expect(
		page.getByTestId('connect-credential-package-key'),
	).toContainText('can read this key')
})
