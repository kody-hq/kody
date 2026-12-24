import { createElement } from 'react'
import { expect, test } from 'vitest'
import { renderStartPage } from '../test-support/render-start-page.ts'
import { PackageAppOauthConsentPage } from './package-app-oauth-consent.tsx'
import type { PackageAppOauthConsentLoaderData } from '#universal/loader-data.ts'
import { packageAppOauthPaths } from '#universal/package-app-oauth-paths.ts'

const href = `${packageAppOauthPaths.authorize}?client_id=acme%2Fdemo&redirect_uri=https%3A%2F%2Facme.kody.run%2F_kody%2Fauth%2Fcallback&response_type=code&code_challenge=abc&code_challenge_method=S256&scope=email&state=s1`

const loaderData: PackageAppOauthConsentLoaderData = {
	ok: true,
	packageName: 'demo',
	iconUrl: null,
	publisherDisplayName: 'Acme Apps',
	publisherUsername: 'acme',
	appDomain: 'acme.kody.run',
	viewerDisplayName: 'Ada',
	clientId: 'acme/demo',
	kodyId: 'demo',
	redirectUri: 'https://acme.kody.run/_kody/auth/callback',
	scopes: ['profile', 'email'],
	requiredScopes: ['profile'],
	alreadyAllowedScopes: [],
	requiredLabels: [
		'See your name, username, and avatar',
		'See your access level for this app',
	],
	claimLabels: [
		'See your name, username, and avatar',
		'See your access level for this app',
		'See your email address',
	],
	optionalScopes: [{ scope: 'email', label: 'See your email address' }],
	executorNeeds: [],
	alreadyAllowedLabels: [],
	device: null,
	hiddenFields: {
		client_id: 'acme/demo',
		redirect_uri: 'https://acme.kody.run/_kody/auth/callback',
		response_type: 'code',
		code_challenge: 'abc',
		code_challenge_method: 'S256',
		scope: 'profile email',
		state: 's1',
	},
}

test('package-app OAuth consent includes standard scopes without executor credentials', async () => {
	const html = await renderStartPage(
		createElement(PackageAppOauthConsentPage, { data: loaderData }),
		href,
	)
	const renderedForm = new URLSearchParams()
	for (const tag of html.matchAll(/<input\b[^>]*>/g)) {
		const attributes = tag[0]
		const attribute = (name: string) =>
			attributes.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1]
		const name = attribute('name')
		const value = attribute('value')
		const type = attribute('type')
		const checked = /\schecked(?:="")?(?:\s|\/?>)/.test(attributes)
		if (name && value !== undefined && (type === 'hidden' || checked)) {
			renderedForm.append(
				name,
				value
					.replaceAll('&amp;', '&')
					.replaceAll('&quot;', '"')
					.replaceAll('&#x27;', "'")
					.replaceAll('&lt;', '<')
					.replaceAll('&gt;', '>'),
			)
		}
	}

	expect(html).toContain('data-testid="package-app-oauth-consent"')
	expect(html).toContain('Allow demo?')
	const publisherText = html
		.match(/<p\b[^>]*>Published by[\s\S]*?<\/p>/)?.[0]
		.replace(/<!--[\s\S]*?-->|<[^>]+>/g, '')
	expect(publisherText).toBe('Published by Acme Apps (@acme)')
	expect(html).toContain('acme.kody.run')
	expect(html).toContain('See your email address')
	expect(html).toContain('type="checkbox"')
	expect(html).toMatch(/name="selected_scopes"[^>]*value="email"/)
	expect(html).toContain('form="package-app-oauth-consent-form"')
	expect(html).toContain('id="package-app-oauth-consent-form"')
	expect(html).toMatch(/type="checkbox"[^>]*checked/)
	expect(html).toContain('name="selected_scopes" value="profile"')
	expect(html).toContain(
		'Email visibility does not grant permission to send email',
	)
	expect(html).toContain('data-testid="package-app-oauth-approve"')
	expect(html).toContain('>Allow<')
	expect(html).toContain('>Cancel<')
	expect(html).toContain('data-testid="package-app-oauth-consent-details"')
	expect(html).toContain('Client ID')
	const detailsIndex = html.indexOf(
		'data-testid="package-app-oauth-consent-details"',
	)
	expect(detailsIndex).toBeGreaterThan(-1)
	const details = html.slice(detailsIndex)
	expect(details.slice(0, details.indexOf('>'))).not.toContain(' open')
	expect(html.slice(0, detailsIndex)).not.toContain('acme/demo')
	expect(renderedForm.get('scope')).toBe('profile email')
	expect(renderedForm.getAll('selected_scopes')).toEqual(['email', 'profile'])
	expect(html).not.toContain('Required credentials')
	expect(html).not.toContain('package-app-oauth-need-create-')
})

test('package-app OAuth consent recommends one credential and hides alternates initially', async () => {
	const html = await renderStartPage(
		createElement(PackageAppOauthConsentPage, {
			data: {
				...loaderData,
				scopes: ['profile', 'email', 'need:calendar'],
				requiredScopes: ['profile', 'need:calendar'],
				hiddenFields: {
					...loaderData.hiddenFields,
					scope: 'profile email need:calendar',
				},
				executorNeeds: [
					{
						key: 'calendar',
						description: 'Calendar access for this app',
						required: true,
						scope: 'need:calendar',
						credentials: [
							{
								id: 'credential-one',
								name: 'Calendar credentials',
								usedByApps: 2,
								teamSlug: null,
							},
							{
								id: 'credential-two',
								name: 'Work calendar credentials',
								usedByApps: 1,
								teamSlug: 'example-team',
							},
							{
								id: 'credential-three',
								name: 'Personal calendar credentials',
								usedByApps: 0,
								teamSlug: null,
							},
						],
						recommendedCredentialId: 'credential-one',
						createUrl: '/@viewer/-/credentials/new?name=calendar',
						provider: 'google-calendar',
						kindLabel: 'OAuth',
						createDestination: 'viewer',
					},
				],
			},
		}),
		href,
	)

	expect(html).toContain('Required credentials')
	expect(html).toContain('Calendar access for this app')
	const text = html.replace(/<!--[\s\S]*?-->|<[^>]*>/g, '')
	expect(text).toContain('Calendar credentials Used by 2 apps')
	expect(text).toMatch(
		/Work calendar credentials in example-team\. Used by 1 app/,
	)
	expect(text).toContain('Personal calendar credentials Used by 0 apps')
	// Alternates sit in a closed native <details> (works without JavaScript).
	expect(html).toMatch(
		/<details[^>]*>\s*<summary>Choose another credential<\/summary>/,
	)
	expect(html).not.toMatch(/<details[^>]*\bopen\b/)
	expect(text).toContain('Create a google-calendar OAuth credential')
	expect(html).not.toContain('package-app-oauth-need-missing-calendar')
	expect(html).toMatch(
		/<input[^>]*name="credential_need:calendar"[^>]*checked=""[^>]*value="credential-one"/,
	)
	expect(html).toContain('name="selected_scopes" value="need:calendar"')
	expect(html).not.toMatch(
		/<input[^>]*type="checkbox"[^>]*value="need:calendar"/,
	)
	expect(html.replace(/<input\b[^>]*>/g, '')).not.toMatch(
		/credential-(?:one|two|three)/,
	)
})

test('package-app consent names the wanted credential and blocks Allow next to a missing required need', async () => {
	const html = await renderStartPage(
		createElement(PackageAppOauthConsentPage, {
			data: {
				...loaderData,
				executorNeeds: [
					{
						key: 'calendar',
						description: 'Calendar access for this app',
						required: true,
						scope: 'need:calendar',
						credentials: [],
						recommendedCredentialId: null,
						createUrl: '/@viewer/-/credentials/new?name=calendar',
						provider: 'google-calendar',
						kindLabel: 'OAuth',
						createDestination: 'viewer',
					},
				],
			},
		}),
		href,
	)

	const text = html.replace(/<!--[\s\S]*?-->|<[^>]*>/g, '')
	expect(text).toContain('No google-calendar credential yet.')
	expect(text).toContain('Create a google-calendar OAuth credential in @viewer')
	expect(html).toContain('package-app-oauth-need-create-calendar')
	expect(html).not.toContain('type="radio"')
	const approveButton = html.match(
		/<button\b[^>]*data-testid="package-app-oauth-approve"[^>]*>/,
	)?.[0]
	expect(approveButton).toContain('disabled=""')
	expect(approveButton).toContain(
		'aria-describedby="package-app-oauth-allow-blocked"',
	)
	const missing = html.indexOf('package-app-oauth-need-missing-calendar')
	expect(missing).toBeGreaterThan(-1)
	expect(missing).toBeLessThan(html.indexOf('package-app-oauth-approve'))
	expect(text).toContain(
		'Required: create a google-calendar OAuth credential to allow this app.',
	)
})

const optionalChatNeed = {
	key: 'chat',
	description: 'Chat access for this app',
	required: false,
	scope: 'need:chat',
	credentials: [],
	recommendedCredentialId: null,
	createUrl: '/@viewer/-/credentials/new?name=chat',
	provider: 'chat-provider',
	kindLabel: null,
	createDestination: 'viewer',
}

function approveButtonOf(html: string) {
	return html.match(
		/<button\b[^>]*data-testid="package-app-oauth-approve"[^>]*>/,
	)?.[0]
}

test('ambiguous OAuth choices stay visible and require an explicit pick', async () => {
	const html = await renderStartPage(
		createElement(PackageAppOauthConsentPage, {
			data: {
				...loaderData,
				executorNeeds: [
					{
						...optionalChatNeed,
						required: true,
						provider: 'google',
						kindLabel: 'OAuth',
						credentials: ['Drive app', 'Drive MCP'].map((name, i) => ({
							id: 'drive-' + i,
							name,
							usedByApps: i,
							teamSlug: null,
						})),
					},
				],
			},
		}),
		href,
	)
	const body = html.replace(/<!--[\s\S]*?-->|<[^>]*>/g, '')
	expect(body).toContain('Drive app')
	expect(body).toContain('Drive MCP')
	expect(body).toContain('Choose the account you want to share with this app.')
	expect(body).not.toContain('Required: create')
	expect(body).not.toContain('Choose another credential')
	expect(html.match(/<input\b[^>]*type="radio"[^>]*>/g)).toHaveLength(2)
	expect(html).not.toMatch(/<input\b[^>]*type="radio"[^>]*checked/)
	expect(approveButtonOf(html)).not.toContain('disabled=""')
	expect(
		html
			.match(/<input\b[^>]*type="radio"[^>]*>/g)
			?.every(
				(input) =>
					input.includes('required=""') &&
					input.includes('form="package-app-oauth-consent-form"'),
			),
	).toBe(true)
	expect(html.match(/<button\b[^>]*value="deny"[^>]*>/)?.[0]).toMatch(
		/formnovalidate/i,
	)
})

test('package-app consent cannot opt into an optional need with no accounts', async () => {
	const html = await renderStartPage(
		createElement(PackageAppOauthConsentPage, {
			data: {
				...loaderData,
				optionalScopes: [
					...loaderData.optionalScopes,
					{ scope: 'need:chat', label: 'Chat access for this app' },
				],
				executorNeeds: [optionalChatNeed],
			},
		}),
		href,
	)

	expect(html.replace(/<!--.*?-->/g, '')).toContain(
		'No chat-provider credential yet.',
	)
	expect(html).not.toContain('value="need:chat"')
	expect(html).not.toContain('name="allow_credential:chat"')
	expect(approveButtonOf(html)).not.toContain('disabled=""')
})

test.each([null, 'work'])(
	'new optional account access is one native choice even with recommendation %s',
	async (recommendedCredentialId) => {
		const html = await renderStartPage(
			createElement(PackageAppOauthConsentPage, {
				data: {
					...loaderData,
					optionalScopes: [
						...loaderData.optionalScopes,
						{ scope: 'need:chat', label: optionalChatNeed.description },
						{ scope: 'need:theme', label: 'Choose a color' },
					],
					executorNeeds: [
						{
							...optionalChatNeed,
							recommendedCredentialId,
							credentials: ['work', 'personal'].map((id) => ({
								id,
								name: id,
								usedByApps: 0,
								teamSlug: null,
							})),
						},
					],
				},
			}),
			href,
		)
		const radios =
			html.match(/<input\b[^>]*name="allow_credential:chat"[^>]*>/g) ?? []
		expect(radios).toHaveLength(3)
		expect(
			radios.every(
				(tag) =>
					tag.includes('type="radio"') &&
					tag.includes('form="package-app-oauth-consent-form"'),
			),
		).toBe(true)
		expect(radios.filter((tag) => tag.includes('checked=""'))).toEqual([
			expect.stringContaining('value=""'),
		])
		expect(radios.map((tag) => tag.match(/value="([^"]*)"/)?.[1])).toEqual([
			'',
			'work',
			'personal',
		])
		expect(html).not.toContain('value="need:chat"')
		expect(html).not.toContain('name="credential_need:chat"')
		expect(html).toContain('Do not share an account')
		expect(html).toMatch(
			/<input[^>]*name="selected_scopes"[^>]*value="need:theme"/,
		)
		expect(approveButtonOf(html)).not.toContain('disabled=""')
	},
)

test('package-app consent blocks Allow when an already allowed optional need lost its credential', async () => {
	const html = await renderStartPage(
		createElement(PackageAppOauthConsentPage, {
			data: {
				...loaderData,
				alreadyAllowedScopes: ['need:chat'],
				executorNeeds: [optionalChatNeed],
			},
		}),
		href,
	)

	expect(html).not.toContain('Already allowed:')
	expect(approveButtonOf(html)).toContain('disabled=""')
})

test('package-app OAuth consent says who pays for the visit', async () => {
	const outside = await renderStartPage(
		createElement(PackageAppOauthConsentPage, {
			data: {
				...loaderData,
				billing: { payer: 'visitor-org', orgSlug: 'ada' },
			},
		}),
		href,
	)
	expect(outside).toContain('data-testid="package-app-oauth-who-pays"')
	expect(outside).toContain('your org (@ada) pays for the metered work')
	const publisher = await renderStartPage(
		createElement(PackageAppOauthConsentPage, {
			data: { ...loaderData, billing: { payer: 'publisher' } },
		}),
		href,
	)
	expect(publisher).toContain('the publisher pays for what this app runs')
})
