import { expect, test } from './playwright-utils.ts'

test('the nonce-bearing OAuth document retries boot assets with an old page-init.js', async ({
	page,
}) => {
	const callback = '/connect/oauth?code=example&state=example'
	const failedEntry = '/assets/index-aB123456.js'
	const callbackQueries: Array<string> = []
	let entryRequests = 0
	let nonce: string | undefined

	await page.route('**/*', (route) =>
		route.request().resourceType() === 'script'
			? route.abort()
			: route.continue(),
	)
	await page.route('**/page-init.js', (route) =>
		route.fulfill({
			contentType: 'text/javascript',
			body: "document.documentElement.dataset.oldPageInit = 'true'",
		}),
	)
	await page.route(`**${failedEntry}`, (route) =>
		route.fulfill({
			status: ++entryRequests <= 2 ? 404 : 200,
			contentType: 'text/javascript',
			body: '',
		}),
	)
	await page.route(
		(url) => url.pathname === '/connect/oauth',
		async (route) => {
			const request = route.request()
			expect(request.method()).toBe('GET')
			callbackQueries.push(new URL(request.url()).search)
			const response = await route.fetch({ maxRedirects: 0 })
			expect(response.status()).toBe(200)
			const headers = response.headers()
			nonce = headers['content-security-policy']?.match(/'nonce-([^']+)'/)?.[1]
			delete headers['content-length']
			delete headers['content-encoding']
			await route.fulfill({
				response,
				headers,
				body: (await response.text()).replace(
					'</head>',
					`<script type="module" src="${failedEntry}"></script></head>`,
				),
			})
		},
	)

	await page.goto(callback, { waitUntil: 'domcontentloaded' })
	await expect.poll(() => entryRequests, { timeout: 20_000 }).toBe(3)
	await expect(page).toHaveURL(
		new RegExp('/connect/oauth\\?code=example&state=example$'),
	)
	await expect(page.locator('html')).toHaveAttribute(
		'data-old-page-init',
		'true',
	)
	expect(nonce).toBeTruthy()
	expect(
		await page
			.locator('script[data-boot-asset-recovery]')
			.evaluate((element: HTMLScriptElement) => element.nonce),
	).toBe(nonce)
	expect(callbackQueries).toEqual(Array(3).fill('?code=example&state=example'))
})
