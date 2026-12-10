import { expect, test } from 'vitest'
import { createElement } from 'react'
import { renderStartPage } from './test-support/render-start-page.ts'
import { ConnectSecretsRoute } from './pages/connect-secrets.tsx'
import { ConnectSecretsOrgChooserPage } from './pages/connect-secrets-org-chooser.tsx'
import {
	connectSecretsHrefInput,
	connectSecretsPathOrgSlug,
} from './connect-input.ts'
const email = 'user@example.com'
function userSecret(name: string, allowedHosts: Array<string>) {
	return {
		id: `user:${name}`,
		name,
		scope: 'user' as const,
		description: '',
		packageId: null,
		packageTitle: null,
		allowedHosts,
		allowedPackages: [],
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		expiresAt: null,
		disconnected: false,
		ttlMs: null,
		placement: null,
	}
}

async function renderConnectSecrets(
	query: string,
	secret: ReturnType<typeof userSecret>,
	approval: {
		requestedHosts: Array<string>
		scope?: 'user' | 'package' | 'session'
		storageBoundary?: { id: string; title: string | null }
		rejectedHosts?: Array<{
			host: string
			reason: 'malformed' | 'unknown_suffix'
			message: string
		}>
	},
) {
	const html = await renderStartPage(
		createElement(ConnectSecretsRoute, {
			initialData: {
				ok: true,
				email,
				packageOptions: [],
				packages: [],
				secrets: [secret],
				selectedSecret: null,
				approval: {
					name: secret.name,
					names: [secret.name],
					scope: approval.scope ?? 'user',
					storageBoundary: approval.storageBoundary,
					requestedHost: approval.requestedHosts[0]!,
					requestedHosts: approval.requestedHosts,
					rejectedHosts: approval.rejectedHosts ?? [],
					requestedPackageId: null,
					currentAllowedHosts: secret.allowedHosts,
					currentAllowedPackages: [],
				},
				approvalError: null,
			},
		}),
		`/connect/secrets?${query}`,
	)
	return { html }
}

function missing(html: string, markers: Array<string>) {
	return markers.filter((marker) => !html.includes(marker))
}

test('native Start renders the dedicated connect-secrets approval page', async () => {
	const { html } = await renderConnectSecrets(
		'name=googleAccessToken&hosts=gmail.googleapis.com,oauth2.googleapis.com',
		userSecret('googleAccessToken', ['oauth2.googleapis.com']),
		{ requestedHosts: ['gmail.googleapis.com', 'oauth2.googleapis.com'] },
	)
	expect(
		missing(html, [
			'data-testid="connect-secrets"',
			'User-scoped secret',
			'gmail.googleapis.com',
			'oauth2.googleapis.com',
			'Allow all 2 hosts',
		]),
	).toEqual([])
	expect(html).not.toContain('New secret')
})

test('host approval names the owning package or session before allowing access', async () => {
	for (const [scope, id, title, label] of [
		['package', 'pkg-123', 'Example Tool', 'Package-scoped secret'],
		['session', 'session-123', null, 'Session-scoped secret'],
	] as const) {
		const { html } = await renderConnectSecrets(
			'name=token&hosts=api.example.com',
			userSecret('token', []),
			{
				requestedHosts: ['api.example.com'],
				scope,
				storageBoundary: { id, title },
			},
		)
		expect(html).toContain(label)
		expect(html).toContain(id)
		if (title) expect(html).toContain(title)
		expect(html.indexOf(id)).toBeLessThan(html.indexOf('Allow access'))
	}
})

test('native Start flags invalid connect-secrets hosts instead of offering Allow all', async () => {
	const { html } = await renderConnectSecrets(
		'names=slackWebhookPath,openaiApiKey&hosts=hooks.slack.com,api.ope',
		userSecret('openaiApiKey', []),
		{
			requestedHosts: ['hooks.slack.com'],
			rejectedHosts: [
				{
					host: 'api.ope',
					reason: 'unknown_suffix',
					message:
						"This host doesn't look complete (unknown public suffix). The approval link may have been truncated. Copy it again.",
				},
			],
		},
	)
	expect(
		missing(html, [
			'data-testid="connect-secrets"',
			'hooks.slack.com',
			'api.ope',
			'data-testid="connect-secrets-rejected-hosts"',
			'Allow access',
		]),
	).toEqual([])
	expect(html).not.toContain('Allow all 2 hosts')
})

test('native Start renders a placement approval with hosts and the host-may-store warning', async () => {
	const secret = userSecret('plaidSecret', ['production.plaid.com'])
	const html = (
		await renderStartPage(
			createElement(ConnectSecretsRoute, {
				initialData: {
					ok: true,
					email,
					packageOptions: [],
					packages: [],
					secrets: [{ ...secret, placement: { headers: true } }],
					selectedSecret: null,
					approval: {
						name: 'plaidSecret',
						names: ['plaidSecret'],
						scope: 'user',
						requestedHost: 'production.plaid.com',
						requestedHosts: ['production.plaid.com'],
						rejectedHosts: [],
						requestedPackageId: null,
						currentAllowedHosts: ['production.plaid.com'],
						currentAllowedPackages: [],
					},
					approvalError: null,
					placementApproval: {
						parts: ['body'],
						credentials: [
							{
								name: 'plaidSecret',
								placement: { headers: true },
								pendingParts: ['body'],
								placementAfter: { headers: true, body: true },
							},
						],
						missingNames: [],
					},
					placementApprovalError: null,
				},
			}),
			'/connect/secrets?name=plaidSecret&hosts=production.plaid.com&placement=body',
		)
	).replaceAll('<!-- -->', '')
	expect(
		missing(html, [
			'data-testid="connect-secrets-placement"',
			'Allow plaidSecret in the request body',
			'production.plaid.com',
			'data-testid="connect-secrets-placement-warning"',
			'The host may store this value',
			'Allow body',
			'Decline',
			'headers, body',
		]),
	).toEqual([])
	expect(html).not.toContain('Will be allowed')
	expect(html).not.toContain('data-testid="connect-secrets-card"')
})

test('native Start does not call a placement request allowed while a named credential is missing', async () => {
	const secret = userSecret('plaidSecret', [])
	const html = (
		await renderStartPage(
			createElement(ConnectSecretsRoute, {
				initialData: {
					ok: true,
					email,
					packageOptions: [],
					packages: [],
					secrets: [{ ...secret, placement: { headers: true, body: true } }],
					selectedSecret: null,
					approval: null,
					approvalError: null,
					placementApproval: {
						parts: ['body'],
						credentials: [
							{
								name: 'plaidSecret',
								placement: { headers: true, body: true },
								pendingParts: [],
								placementAfter: null,
							},
						],
						missingNames: ['plaidClientId'],
					},
					placementApprovalError: null,
				},
			}),
			'/connect/secrets?names=plaidSecret,plaidClientId&placement=body',
		)
	).replaceAll('<!-- -->', '')
	expect(html).toContain('Some of this request could not be allowed')
	expect(html).toContain('data-testid="connect-secrets-placement-missing"')
	expect(html).not.toContain('Placement allowed')
})

function sessionWithOrgs() {
	return {
		email,
		emailVerified: true,
		emailVerificationDelivery: null,
		username: 'kent',
		avatarUrl: null,
		roles: [],
		permissions: [],
		featureFlags: {},
		organizations: [
			{ slug: 'kent', displayName: null, role: 'owner', personal: true },
			{ slug: 'kody', displayName: 'Kody', role: 'owner', personal: false },
		],
	} as never
}

async function renderOrgScoped(
	query: string,
	overrides: Partial<Parameters<typeof ConnectSecretsRoute>[0]['initialData']>,
) {
	const secret = userSecret('NX_TOKEN', [])
	return await renderStartPage(
		createElement(ConnectSecretsRoute, {
			initialData: {
				ok: true,
				email,
				packageOptions: [],
				packages: [],
				secrets: [secret],
				selectedSecret: null,
				approval: {
					name: secret.name,
					names: [secret.name],
					scope: 'user',
					requestedHost: 'nx-cache.example.com',
					requestedHosts: ['nx-cache.example.com'],
					rejectedHosts: [],
					requestedPackageId: null,
					currentAllowedHosts: [],
					currentAllowedPackages: [],
				},
				approvalError: null,
				...overrides,
			},
		}),
		`/connect/secrets?${query}`,
		sessionWithOrgs(),
	)
}

test('a missing unscoped Key offers scoped review links without an approval form', async () => {
	const html = await renderOrgScoped('name=exampleKey&hosts=api.example.com', {
		secrets: [],
		approval: null,
		approvalError: 'None of the listed secrets were found.',
		scopedHostApprovalLinks: [
			{
				name: 'exampleKey',
				scope: 'package',
				id: 'package-example',
				title: 'Example package',
				href: '/@test-team/-/connect/secrets?name=exampleKey&hosts=api.example.com&scope=package&packageId=package-example',
			},
			{
				name: 'exampleKey',
				scope: 'session',
				id: 'session-example',
				title: null,
				href: '/@test-team/-/connect/secrets?name=exampleKey&hosts=api.example.com&scope=session&sessionId=session-example',
			},
		],
	})
	expect(html).toContain('Found in this organization')
	expect(html).toContain('Example package')
	expect(html).toContain('scope=package&amp;packageId=package-example')
	expect(html).toContain('scope=session&amp;sessionId=session-example')
	expect(html).not.toContain('None of the listed secrets were found.')
	expect(html).not.toContain('data-testid="connect-secrets-card"')
})

test.each([
	{ oauthHostApprovalUnmatchedNames: undefined },
	{ oauthHostApprovalUnmatchedNames: ['missingKey'] },
])(
	'partial scoped recovery still reports the unresolved Key (OAuth misses: $oauthHostApprovalUnmatchedNames)',
	async ({ oauthHostApprovalUnmatchedNames }) => {
		const html = await renderOrgScoped(
			'names=packageKey,missingKey&hosts=api.example.com',
			{
				secrets: [],
				approval: null,
				approvalError: 'None of the listed secrets were found.',
				scopedHostApprovalLinks: [
					{
						name: 'packageKey',
						scope: 'package',
						id: 'package-example',
						title: 'Example package',
						href: '/@test-team/-/connect/secrets?name=packageKey&hosts=api.example.com&scope=package&packageId=package-example',
					},
				],
				oauthHostApprovalUnmatchedNames,
			},
		)
		expect(html).toContain('scope=package&amp;packageId=package-example')
		expect(html).toContain('No Key was found for: missingKey.')
		expect(html).not.toContain('None of the listed secrets were found.')
	},
)

test('a missing Key that matches an OAuth connection links to its host settings', async () => {
	const href = '/@test-team/-/credentials/test-credential#edit-hosts'
	const html = await renderOrgScoped('names=google&hosts=api.example.com', {
		secrets: [],
		approvalError: 'None of the listed secrets were found.',
		oauthHostApprovalTargets: [
			{ id: 'test-credential', name: 'google', scope: 'personal', href },
		],
	})
	expect(html).toContain('not OAuth connections')
	expect(html).toContain(href)
	expect(html).not.toContain('None of the listed secrets were found.')
})

test('a built-in OAuth match offers support and keeps the error for an unmatched name', async () => {
	const html = await renderOrgScoped(
		'names=google,MISSING&hosts=api.example.com',
		{
			secrets: [],
			approvalError: 'None of the listed secrets were found.',
			oauthHostApprovalTargets: [
				{
					id: 'test-credential',
					name: 'google',
					scope: 'personal',
					href: null,
				},
			],
			oauthHostApprovalUnmatchedNames: ['MISSING'],
		},
	)
	expect(html).toContain('Ask support to add a host.')
	expect(html).not.toMatch(/href="[^"]*#edit-hosts"/)
	expect(html).toContain(
		'No Key or OAuth connection was found in this org for: MISSING.',
	)
})

test('a link that names its org disables the org chooser and says why', async () => {
	const html = await renderOrgScoped(
		'org=kody&name=NX_TOKEN&hosts=nx-cache.example.com',
		{
			approvalOrg: { slug: 'kody', fromLink: true },
		},
	)
	expect(html).toContain('data-testid="connect-secrets-org"')
	expect(html).toMatch(/<select[^>]*disabled/)
	expect(html).toContain(
		'This link names the organization that owns the secret',
	)
	expect(html).not.toContain('connect-secrets-org-picker')
})

test('a link without an org held by several orgs asks which one, preselecting the current org', async () => {
	const html = await renderStartPage(
		createElement(ConnectSecretsOrgChooserPage, {
			orgs: [
				{ slug: 'kent', displayName: null },
				{ slug: 'kody', displayName: 'Kody' },
			],
			preselected: 'kody',
			href: '/connect/secrets?org=stale&name=NX_TOKEN&hosts=nx-cache.example.com',
		}),
		'/connect/secrets?name=NX_TOKEN&hosts=nx-cache.example.com',
		sessionWithOrgs(),
	)
	expect(html).toContain('data-testid="connect-secrets-org-chooser"')
	expect(html).toContain('action="/connect/secrets"')
	expect(html).toMatch(/<option[^>]*value="kody"[^>]*selected/)
	expect(html).toContain('name="hosts" value="nx-cache.example.com"')
	expect(html).not.toContain('value="stale"')
})

test('approval page input reads the org from the path over a stale org param', () => {
	expect(connectSecretsPathOrgSlug('/@kody/-/connect/secrets')).toBe('kody')
	expect(connectSecretsPathOrgSlug('/connect/secrets')).toBeNull()
	const input = connectSecretsHrefInput(
		'/@kody/-/connect/secrets?org=kent&name=NX_TOKEN&hosts=nx-cache.example.com',
	)
	expect(input.orgSlug).toBe('kody')
	expect(input.approval.names).toEqual(['NX_TOKEN'])
	expect(
		connectSecretsHrefInput('/connect/secrets?name=NX_TOKEN').orgSlug,
	).toBe(undefined)
})

test('a secret saved in another org links there instead of saying not found', async () => {
	const html = await renderOrgScoped(
		'name=NX_TOKEN&hosts=nx-cache.example.com',
		{
			approval: null,
			secrets: [],
			approvalError: 'None of the listed secrets were found.',
			approvalOrg: { slug: 'kent', fromLink: false },
			approvalOtherOrgs: [
				{ slug: 'kody', displayName: 'Kody', names: ['NX_TOKEN'] },
			],
		},
	)
	expect(html).toContain('data-testid="connect-secrets-other-org"')
	expect(html).toContain('not saved in')
	expect(html).toContain('<strong>Kody</strong>')
	expect(html).toContain(
		'href="/@kody/-/connect/secrets?hosts=nx-cache.example.com&amp;name=NX_TOKEN"',
	)
	expect(html).not.toContain('None of the listed secrets were found.')
})

test('the other-org link carries only the names the viewer can approve there', async () => {
	const html = await renderOrgScoped(
		'name=NX_TOKEN&name=OTHER_TOKEN&hosts=nx-cache.example.com',
		{
			approval: null,
			secrets: [],
			approvalError: 'None of the listed secrets were found.',
			approvalOrg: { slug: 'kent', fromLink: false },
			approvalOtherOrgs: [
				{ slug: 'kody', displayName: 'Kody', names: ['NX_TOKEN'] },
			],
		},
	)
	expect(html).toContain(
		'href="/@kody/-/connect/secrets?hosts=nx-cache.example.com&amp;name=NX_TOKEN"',
	)
	expect(html).not.toContain('OTHER_TOKEN&amp;')
})

test('a placement approval for a secret saved in another org links there', async () => {
	const html = await renderOrgScoped(
		'name=NX_TOKEN&hosts=nx-cache.example.com&placement=body',
		{
			approval: null,
			secrets: [],
			approvalError: 'None of the listed secrets were found.',
			placementApproval: {
				parts: ['body'],
				credentials: [],
				missingNames: ['NX_TOKEN'],
			},
			placementApprovalError: null,
			approvalOrg: { slug: 'kent', fromLink: false },
			approvalOtherOrgs: [
				{ slug: 'kody', displayName: 'Kody', names: ['NX_TOKEN'] },
			],
		},
	)
	expect(html).toContain('data-testid="connect-secrets-placement"')
	expect(html).toContain('data-testid="connect-secrets-other-org"')
	expect(html).not.toContain('data-testid="connect-secrets-placement-error"')
	expect(html).not.toContain('data-testid="connect-secrets-placement-missing"')
})

test('back to credentials stays in the org the approval wrote', async () => {
	const secret = userSecret('NX_TOKEN', ['nx-cache.example.com'])
	const html = await renderOrgScoped(
		'org=kody&name=NX_TOKEN&hosts=nx-cache.example.com',
		{
			secrets: [secret],
			approval: {
				name: secret.name,
				names: [secret.name],
				scope: 'user',
				requestedHost: 'nx-cache.example.com',
				requestedHosts: ['nx-cache.example.com'],
				rejectedHosts: [],
				requestedPackageId: null,
				currentAllowedHosts: ['nx-cache.example.com'],
				currentAllowedPackages: [],
			},
			approvalOrg: { slug: 'kody', fromLink: true },
		},
	)
	expect(html).toContain('href="/@kody/-/credentials"')
})

test('the other-org link joins several approvable names the way approval links do', async () => {
	const html = await renderOrgScoped(
		'names=NX_TOKEN,OTHER_TOKEN,THIRD_TOKEN&hosts=nx-cache.example.com',
		{
			approval: null,
			secrets: [],
			approvalError: 'None of the listed secrets were found.',
			approvalOrg: { slug: 'kent', fromLink: false },
			approvalOtherOrgs: [
				{
					slug: 'kody',
					displayName: 'Kody',
					names: ['NX_TOKEN', 'OTHER_TOKEN'],
				},
			],
		},
	)
	expect(html).toContain(
		'href="/@kody/-/connect/secrets?hosts=nx-cache.example.com&amp;names=NX_TOKEN%2COTHER_TOKEN"',
	)
})

test('placement approval still lists names saved in no org the viewer can approve', async () => {
	const html = await renderOrgScoped(
		'names=NX_TOKEN,UNSAVED_TOKEN&hosts=nx-cache.example.com&placement=body',
		{
			approval: null,
			secrets: [],
			approvalError: 'None of the listed secrets were found.',
			placementApproval: {
				parts: ['body'],
				credentials: [],
				missingNames: ['NX_TOKEN', 'UNSAVED_TOKEN'],
			},
			placementApprovalError: null,
			approvalOrg: { slug: 'kent', fromLink: false },
			approvalOtherOrgs: [
				{ slug: 'kody', displayName: 'Kody', names: ['NX_TOKEN'] },
			],
		},
	)
	const missing = html.slice(
		html.indexOf('data-testid="connect-secrets-placement-missing"'),
	)
	expect(missing).toContain('<code>UNSAVED_TOKEN</code>')
	expect(missing).not.toContain('<code>NX_TOKEN</code>')
})
