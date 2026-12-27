import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import { addMcpServerThroughUi } from './account-fixtures.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('hosted connections stay in the selected org and ask for consent without a token', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = `hosted-${crypto.randomUUID().slice(0, 8)}`
	const user = await seedE2eUser({ username, email: `${username}@example.com` })
	await login({ ...user, mode: 'login' })
	const org = `/@${username}/-`
	await page.setViewportSize({ width: 390, height: 844 })
	await page.goto(`${org}/integrations`)
	await waitForClientHydration(page)
	const tools = page.getByRole('region', { name: 'Tools hosted by providers' })
	const wix = tools.getByRole('link', { name: /Connect Wix/ })
	await expect(wix).toContainText('publish')
	await expect(
		tools.getByRole('link', { name: /Connect Tally/ }),
	).toContainText('deleting data')
	await expect(
		tools.getByRole('link', { name: /Connect RescueTime/ }),
	).toContainText('timers')
	const trello = tools.getByRole('link', { name: /Connect Trello/ })
	await expect(trello).toHaveAttribute(
		'href',
		`${org}/mcp-servers/new?name=trello&url=https%3A%2F%2Fmcp.trello.com%2Fv1&listing=1`,
	)
	await trello.click()
	await expect(
		page.getByRole('heading', { name: 'Connect Trello' }),
	).toBeVisible()
	await expect(
		page.getByText('https://mcp.trello.com/v1', { exact: true }),
	).toBeVisible()
	await expect(page.getByText(/turn off Write/)).toBeVisible()
	await expect(
		page.getByRole('button', { name: 'Add server', exact: true }),
	).toBeVisible()
	await expect(page.locator('input[name="bearerToken"]')).toHaveCount(0)
	await page.getByRole('link', { name: 'Cancel' }).click()
	await expect(page).toHaveURL(new RegExp(`${org}/integrations$`))
	// Only the known combination gets a provider-specific confirmation.
	await page.goto(
		`${org}/mcp-servers/new?name=trello&url=https%3A%2F%2Fother.example%2Fv1`,
	)
	await waitForClientHydration(page)
	await expect(page.getByLabel('Server URL')).toHaveValue(
		'https://other.example/v1',
	)
	await expect(page.locator('input[name="bearerToken"]')).toBeVisible()
})

test('one search finds hosted tools and setup guides and clearing it restores the list', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = `catalog-${crypto.randomUUID().slice(0, 8)}`
	const user = await seedE2eUser({ username, email: `${username}@example.com` })
	await login({ ...user, mode: 'login' })
	await page.goto(`/@${username}/-/integrations?q=trELlo%20read`)
	await waitForClientHydration(page)
	const search = page.getByRole('searchbox', { name: 'Search integrations' })
	const tools = page.getByRole('region', { name: 'Tools hosted by providers' })
	const google = page.getByRole('link', { name: 'Google setup guide' })
	await expect(tools.getByRole('link')).toHaveCount(1)
	await expect(
		tools.getByRole('link', { name: /Connect Trello/ }),
	).toBeVisible()
	await expect(google).toHaveCount(0)
	await search.fill('gmail')
	await expect(google).toBeVisible()
	await expect(tools).toHaveCount(0)
	await search.fill('unlisted service')
	await expect(google).toHaveCount(0)
	await expect(
		page.getByRole('button', { name: 'Copy Something else setup prompt' }),
	).toBeVisible()
	await search.clear()
	await expect(google).toBeVisible()
	await expect(tools.getByRole('link', { name: /Connect Wix/ })).toBeVisible()
	await page.getByText('How connections work', { exact: true }).click()
	await expect(
		page.getByText('Built-in connections', { exact: true }),
	).toBeVisible()
})

test('a name conflict keeps the reviewed provider and leaves the custom server alone', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = `hosted-${crypto.randomUUID().slice(0, 8)}`
	const user = await seedE2eUser({ username, email: `${username}@example.com` })
	await login({ ...user, mode: 'login' })
	const id = await addMcpServerThroughUi(page, username, 'trello')
	const org = `/@${username}/-`
	await page.goto(`${org}/integrations`)
	await waitForClientHydration(page)
	await page.getByRole('link', { name: /Connect Trello/ }).click()
	await expect(page.getByText(/Kody will add .trello-2./)).toBeVisible()
	await expect(page.getByRole('link', { name: 'Open server' })).toHaveCount(0)
	await expect(
		page.getByRole('button', { name: 'Add server', exact: true }),
	).toBeVisible()
	await expect(page.locator('input[name="bearerToken"]')).toHaveCount(0)
	await expect(
		page.getByText('https://mcp.trello.com/v1', { exact: true }),
	).toBeVisible()
	await page.goto(`${org}/mcp-servers/${id}`)
	await expect(
		page.getByText('http://127.0.0.1:9/mcp', { exact: true }).first(),
	).toBeVisible()
})

test('one hosted address can offer independent products and permission levels', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const suffix = crypto.randomUUID().slice(0, 8)
	const username = 'permissions-' + suffix
	const user = await seedE2eUser({ username, email: username + '@example.org' })
	await login({ ...user, mode: 'login' })
	const org = '/@' + username + '/-'
	const url = 'https://suite-' + suffix + '.example.com/mcp'
	const name = 'suite-' + suffix
	const read = name + '-read'
	const id = crypto.randomUUID()
	const customId = crypto.randomUUID()
	const suiteSetup =
		org +
		'/mcp-servers/new?name=' +
		name +
		'&url=' +
		encodeURIComponent(url) +
		'&listing=1'
	executeE2eD1Command(`INSERT INTO platform_hosted_mcp_choices(name,label,url,description,visibility,oauth_scopes,scope_set,tool_set) VALUES
	('${name}', 'Suite ${suffix}', '${url}', 'Choose a workspace and check all permissions.', 'published', NULL, '', ''),
	('${read}', 'Videos ${suffix}', '${url}', 'View your Library folders.', 'published', 'videos:read account', 'account videos:read', 'list_folders');
	INSERT INTO mcp_server_settings(id,user_id,name,provider,url,enabled)
	SELECT '${customId}',id,'${name}','${name}','${url}',0 FROM orgs WHERE slug='${username}';`)
	try {
		await page.setViewportSize({ width: 390, height: 844 })
		await page.goto(org + '/credentials/new')
		await waitForClientHydration(page)
		const picker = page.getByRole('region', { name: 'Choose a service' })
		await picker.getByRole('searchbox', { name: 'Find a service' }).fill(suffix)
		const suite = picker.getByRole('link', {
			name: new RegExp('Connect Suite ' + suffix),
		})
		const videos = picker.getByRole('link', {
			name: new RegExp('Connect Videos ' + suffix),
		})
		await expect(suite).toHaveAttribute('href', suiteSetup)
		await expect(videos).toHaveAttribute(
			'href',
			org +
				'/mcp-servers/new?name=' +
				read +
				'&url=' +
				encodeURIComponent(url) +
				'&listing=1',
		)
		await videos.click()
		await expect(
			page.getByRole('button', { name: 'Add server', exact: true }),
		).toBeVisible()
		await expect(page.getByRole('link', { name: 'Open server' })).toHaveCount(0)
		await page.getByText('Requested permissions', { exact: true }).click()
		await expect(page.getByText('videos:read', { exact: true })).toBeVisible()
		await expect(page.getByText('account', { exact: true })).toBeVisible()
		await page.getByText('Tools allowed in Kody (1)', { exact: true }).click()
		await expect(page.getByText('list_folders', { exact: true })).toBeVisible()
		await expect(page.getByText(/provider may grant more access/)).toBeVisible()
		await expect(page.locator('input[name="bearerToken"]')).toHaveCount(0)
		await expect
			.poll(() =>
				page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
			)
			.toBe(true)
		// An identical custom name, provider, URL and permissions do not prove review.
		await page.goto(suiteSetup)
		await waitForClientHydration(page)
		await expect(
			page.getByText('Authorize ' + name + '-2', { exact: true }),
		).toBeVisible()
		await expect(page.getByRole('link', { name: 'Open server' })).toHaveCount(0)
		await expect(
			page.getByRole('button', { name: 'Add server', exact: true }),
		).toBeVisible()
		executeE2eD1Command(`INSERT INTO mcp_server_settings(id,user_id,name,provider,hosted_listing,url,enabled)
		SELECT '${id}',id,'local-suite','${name}','${name}','${url}',0 FROM orgs WHERE slug='${username}';`)
		await page.reload()
		await waitForClientHydration(page)
		// The listing identity alone does not supply a permission report.
		await expect(page.getByRole('link', { name: 'Open server' })).toHaveCount(0)
		await expect(page.getByText(/Tools allowed in Kody/)).toHaveCount(0)
		await expect(
			page.getByText('Requested permissions', { exact: true }),
		).toHaveCount(0)
		await expect(
			page.getByRole('button', { name: 'Add server', exact: true }),
		).toBeEnabled()
	} finally {
		executeE2eD1Command(`DELETE FROM mcp_server_settings WHERE id IN ('${id}','${customId}');
		DELETE FROM platform_hosted_mcp_choices WHERE name IN ('${name}','${read}');`)
	}
})

test('hosted setup avoids OAuth aliases and never opens a server without a permission report', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'alias-' + crypto.randomUUID().slice(0, 8)
	const user = await seedE2eUser({ username, email: username + '@example.com' })
	const orgId = seedStableUserIdFromEmail(user.email)
	const serverId = crypto.randomUUID()
	executeE2eD1Command(`
		INSERT INTO user_oauth_apps (user_id, slug, provider, client_id, token_url, authorize_url, flow)
		VALUES ('${orgId}', 'boards', 'boards', 'client', 'https://provider.example/token', 'https://provider.example/authorize', 'pkce');
		INSERT INTO user_integrations (user_id, name, app_slug) VALUES
			('${orgId}', 'trello', 'boards'), ('${orgId}', 'trello-2', 'boards');
		INSERT INTO mcp_server_settings (id, user_id, name, url, enabled, hosted_listing)
		VALUES ('${serverId}', '${orgId}', 'trello-3', 'https://mcp.trello.com/v1', 1, 'trello');
	`)
	await login({ ...user, mode: 'login' })
	await page.goto('/@' + username + '/-/integrations')
	await waitForClientHydration(page)
	await page.getByRole('link', { name: /Connect Trello/ }).click()
	await expect(
		page.getByRole('button', { name: 'Add server', exact: true }),
	).toBeEnabled()
	await expect(page.getByText(/Kody will add .trello-4./)).toBeVisible()
	await expect(page.getByRole('link', { name: 'Open server' })).toHaveCount(0)
})

test('published tools are searchable and stale setup cannot add a withdrawn listing', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const suffix = crypto.randomUUID().slice(0, 8)
	const username = `hosted-${suffix}`
	const user = await seedE2eUser({ username, email: `${username}@example.com` })
	await login({ ...user, mode: 'login' })
	const org = `/@${username}/-`
	const name = `planner-${suffix}`
	const url = `https://${name}.example.com/mcp`
	const label = `Planner ${suffix}`
	const notice =
		'Selecting a workspace also grants changes to project deadlines.'
	const setup = `${org}/mcp-servers/new?name=${name}&url=${encodeURIComponent(url)}`
	executeE2eD1Command(`INSERT INTO platform_hosted_mcp_choices (name, label, url, description)
		VALUES ('${name}', '${label}', '${url}', '${notice}')`)
	try {
		await page.goto(setup)
		await waitForClientHydration(page)
		await expect(page.getByLabel('Server URL')).toHaveValue(url)
		executeE2eD1Command(
			`UPDATE platform_hosted_mcp_choices SET visibility='published', revision=revision+1 WHERE name='${name}'`,
		)
		await page.setViewportSize({ width: 390, height: 844 })
		await page.goto(`${org}/integrations?q=${suffix}%20deadlines`)
		await waitForClientHydration(page)
		const listing = page.getByRole('link', {
			name: new RegExp('Connect ' + label),
		})
		await expect(listing).toContainText(notice)
		const reviewed = setup + '&listing=2'
		await expect(listing).toHaveAttribute('href', reviewed)
		await listing.click()
		await expect(
			page.getByRole('heading', { name: 'Connect ' + label }),
		).toBeVisible()
		await expect(page.getByText(notice, { exact: true })).toBeVisible()
		await expect(page.locator('input[name="bearerToken"]')).toHaveCount(0)
		executeE2eD1Command(
			`UPDATE platform_hosted_mcp_choices SET visibility='draft', revision=revision+1 WHERE name='${name}'`,
		)
		await page.getByRole('button', { name: 'Add server', exact: true }).click()
		await expect(page.getByText(/This listing changed/)).toBeVisible()
		await page.goto(`${org}/integrations?q=${suffix}`)
		await waitForClientHydration(page)
		await page.getByRole('searchbox', { name: 'Search integrations' }).clear()
		await expect(
			page.getByRole('link', { name: /Connect Trello/ }),
		).toBeVisible()
		await expect(listing).toHaveCount(0)
		for (const link of [reviewed, setup + '&listing=bad']) {
			await page.goto(link)
			await waitForClientHydration(page)
			await expect(
				page.getByRole('heading', { name: 'Review this connection again' }),
			).toBeVisible()
			await expect(
				page.getByRole('link', { name: 'Back to Integrations' }),
			).toHaveAttribute('href', org + '/integrations')
			await expect(page.locator('input[name="bearerToken"]')).toHaveCount(0)
			await expect(page.getByText(/This is a custom connection/)).toHaveCount(0)
			await expect(
				page.getByRole('button', { name: 'Add server', exact: true }),
			).toHaveCount(0)
		}
		await page.goto(setup)
		await waitForClientHydration(page)
		await expect(page.getByLabel('Server URL')).toHaveValue(url)
		await expect(page.getByText(/This is a custom connection/)).toBeVisible()
	} finally {
		executeE2eD1Command(
			`DELETE FROM platform_hosted_mcp_choices WHERE name='${name}'`,
		)
	}
})

test('credential creation offers direct sign-in first, then hosted tools, without changing pinned setup links', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const suffix = crypto.randomUUID().slice(0, 8)
	const username = 'services-' + suffix
	const user = await seedE2eUser({ username, email: username + '@example.org' })
	await login({ ...user, mode: 'login' })
	const org = '/@' + username + '/-'
	const slug = 'service-' + suffix
	const label = 'Organizer ' + suffix
	const url = 'https://' + slug + '.example.com/mcp'
	const create = org + '/credentials/new'
	const server = org + '/mcp-servers/new'
	const custom = server + '?name=' + slug + '&url=' + encodeURIComponent(url)
	const setup = custom + '&listing=1'
	executeE2eD1Command(`INSERT INTO platform_oauth_apps(slug,provider,label,client_id,token_url,authorize_url,flow,visibility)
 VALUES ('${slug}-platform','${slug}','${label}','app-${suffix}','https://accounts.example.com/token','https://accounts.example.com/authorize','pkce','published')`)
	try {
		executeE2eD1Command(`INSERT INTO platform_hosted_mcp_choices(name,label,url,description,visibility)
 VALUES ('${slug}','${label}','${url}','View events and lists.','published')`)
		await page.setViewportSize({ width: 390, height: 844 })
		const picker = page.getByRole('region', { name: 'Choose a service' })
		const search = picker.getByRole('searchbox', { name: 'Find a service' })
		const links = picker.getByRole('link', {
			name: new RegExp('Connect ' + label),
		})
		await page.goto(create)
		await waitForClientHydration(page)
		await search.fill(suffix)
		await expect(links).toHaveCount(2)
		await expect(links.first()).toHaveAttribute(
			'href',
			'/connect/oauth?provider=' +
				slug +
				'-platform&platform=' +
				slug +
				'-platform&org=' +
				username,
		)
		await expect(links.last()).toHaveAttribute('href', setup)
		await expect(links.last()).toContainText('View events and lists.')
		await expect
			.poll(() =>
				page.evaluate(
					() => document.documentElement.scrollWidth <= window.innerWidth,
				),
			)
			.toBe(true)
		await search.fill('no-such-service-' + suffix)
		await expect(picker.getByRole('status')).toContainText('No services match')
		await search.fill(suffix)
		await links.last().click()
		await expect(page).toHaveURL(
			new RegExp('/mcp-servers/new[?]name=' + slug + '&url='),
		)
		await expect(
			page.getByRole('heading', { name: 'Connect ' + label }),
		).toBeVisible()
		await expect(page.locator('input[name="bearerToken"]')).toHaveCount(0)
		for (const [start, link] of [
			[create + '?kind=mcp', setup],
			[server, setup],
			[
				create + '?kind=oauth&kindMode=required',
				'/connect/oauth?provider=' +
					slug +
					'-platform&platform=' +
					slug +
					'-platform&org=' +
					username,
			],
		] as const) {
			await page.goto(start)
			await waitForClientHydration(page)
			await search.fill(suffix)
			await expect(links).toHaveCount(1)
			await expect(links).toHaveAttribute('href', link)
		}
		await page.goto(
			create +
				'?kind=mcp&kindMode=required&name=' +
				slug +
				'&url=' +
				encodeURIComponent(url) +
				'&forPackage=report&need=lists',
		)
		await waitForClientHydration(page)
		await expect(picker).toHaveCount(0)
		await expect(
			page.getByTestId('connect-credential-continue'),
		).toHaveAttribute('href', custom)
		await page.goto(
			create +
				'?kind=mcp&kindMode=required&name=' +
				slug +
				'&url=' +
				encodeURIComponent(url) +
				'&listing=2&forPackage=report&need=lists',
		)
		await waitForClientHydration(page)
		await page.getByTestId('connect-credential-continue').click()
		await expect(
			page.getByRole('heading', { name: 'Review this connection again' }),
		).toBeVisible()
		await expect(page.locator('input[name="bearerToken"]')).toHaveCount(0)
		await page.goto(create + '?kind=oauth&kindMode=required&provider=' + slug)
		await waitForClientHydration(page)
		await expect(picker).toHaveCount(0)
		await expect(
			page.getByTestId('connect-credential-continue'),
		).toHaveAttribute('href', /^\/connect\/oauth[?]/)
	} finally {
		executeE2eD1Command(
			`DELETE FROM platform_hosted_mcp_choices WHERE name='${slug}'`,
		)
		executeE2eD1Command(
			`DELETE FROM platform_oauth_apps WHERE slug='${slug}-platform'`,
		)
	}
})
