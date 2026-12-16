import { jsx } from 'react/jsx-runtime'
import { renderStartPage as renderToString } from '../../test-support/render-start-page.ts'
import { expect, test } from 'vitest'
import { AccountPackageApproveCapabilitiesRoute } from '../../pages/account-package-approve-capabilities.tsx'
import { Route as capabilityApprovalRoute } from '../../routes/_app.@{$username}_.$kodyId_.approve-capabilities.tsx'
import type { AccountPackageApproveCapabilitiesLoaderData } from '#universal/loader-data.ts'
import { buildPackageSecurityAuditPrompt } from '#universal/package-security-audit-prompt.ts'
import {
	gradePackageSecurityAuditCriteria,
	packageSecurityAuditCriterionIds,
	type PackageSecurityAuditDetailView,
} from '#universal/package-security-audit-rubric.ts'
import {
	PackageSecurityAuditReport,
	PublicPackageSecurityAuditSection,
} from '../../components/package-security-audit-report.tsx'

const approveHref = '/@kody/mau-chart/approve-capabilities'
const packageId = 'ae81fd4e-7c1b-4b8e-9d0a-6f2b1c3d4e5f'
const dependencyPackageId = '0f1e2d3c-4b5a-4968-8776-655443322110'
const credentialId = 'cred_7d3f9a21b4c8'
const publishedCommit = '34f338c19f91c698c3a28edd2992e0ab87dcb4e0'
const fingerprint =
	'9b2c4e6f8a1d3c5e7f9b2d4f6a8c1e3f5a7b9d2c4e6f8a1b3d5f7a9c2e4b6d8f'

function loaderData(
	overrides: Partial<AccountPackageApproveCapabilitiesLoaderData> = {},
): AccountPackageApproveCapabilitiesLoaderData {
	return {
		ok: true,
		pendingApprovals: [],
		review: {
			previousCommit: null,
			isHeld: false,
			declarationsUnavailable: false,
			changes: [],
		},
		goPublicRequestId: null,
		email: 'kody@example.com',
		package: {
			id: packageId,
			name: '@kody/mau-chart',
			kodyId: 'mau-chart',
			sourceId: 'source-1',
			hasApp: true,
			isInternetVisible: false,
		},
		publishedCommit,
		fingerprint,
		entries: [
			{
				kind: 'credential',
				credentialId,
				name: 'FATHOM_API_KEY',
				credentialKind: 'secret',
				hosts: ['api.usefathom.com'],
				placement: null,
				via: ['mau-chart'],
			},
			{
				kind: 'storage',
				storageId: packageId,
				hosts: [],
				via: ['mau-chart'],
			},
			{
				kind: 'storage',
				storageId: dependencyPackageId,
				hosts: [],
				via: ['mau-chart', 'chart-kit'],
			},
		],
		unboundNeeds: [],
		declaredFields: [],
		fingerprintMatchesApproval: false,
		latestApprovedAt: null,
		selfPublishBlocker: null,
		securityAudit: {
			status: 'not_audited',
			prompt: buildPackageSecurityAuditPrompt({
				packageName: '@kody/mau-chart',
				packageId,
				publishedCommit,
				fingerprint,
				approvalUrl: `https://kody.codes${approveHref}`,
			}),
		},
		settingsHref: '/@kody/mau-chart/settings',
		packageHref: '/@kody/mau-chart',
		approveHref,
		...overrides,
	}
}

async function render(data: AccountPackageApproveCapabilitiesLoaderData) {
	return renderToString(
		jsx(AccountPackageApproveCapabilitiesRoute, {
			payload: data,
			username: 'kody',
			kodyId: 'mau-chart',
		}),
		approveHref,
		null,
		undefined,
		capabilityApprovalRoute.options.staticData?.shell,
	)
}

/** Visible page text: everything before Details, minus closed dialogs. */
function beforeDetails(html: string) {
	const index = html.indexOf(
		'data-testid="package-approve-capabilities-details"',
	)
	expect(index).toBeGreaterThan(-1)
	return withoutDialogs(html.slice(0, index))
}

function withoutDialogs(html: string) {
	return html.replace(/<dialog[\s\S]*?<\/dialog>/g, '')
}

function securityAuditField(html: string) {
	const start = html.indexOf('data-testid="package-security-audit"')
	expect(start).toBeGreaterThan(-1)
	return html.slice(start, html.indexOf('</section>', start))
}

test('capability approval hides raw ids in a collapsed Details disclosure and drops the slug', async () => {
	expect(capabilityApprovalRoute.options.staticData?.shell?.mode).toBe(
		'standalone',
	)
	const html = await render(loaderData())
	const main = beforeDetails(html)
	expect(main).toContain('First approval')
	expect(main).toContain(
		'There is no previously approved capability set to compare.',
	)

	for (const id of [
		publishedCommit,
		fingerprint,
		credentialId,
		packageId,
		dependencyPackageId,
	]) {
		expect(main).not.toContain(id)
	}
	expect(html).not.toContain('>Slug<')
	expect(html).not.toContain('package slug')

	const details = html.slice(
		html.indexOf('data-testid="package-approve-capabilities-details"'),
	)
	// Collapsed by default.
	expect(details).toMatch(
		/^data-testid="package-approve-capabilities-details"[^>]*>/,
	)
	expect(details.slice(0, details.indexOf('>'))).not.toContain(' open')
	expect(details).toContain('<summary>Details for support and agents</summary>')
	for (const id of [
		publishedCommit,
		fingerprint,
		credentialId,
		packageId,
		dependencyPackageId,
	]) {
		expect(details).toContain(id)
	}
	expect(details).toContain('aria-label="Copy published commit"')
	expect(details).toContain('aria-label="Copy fingerprint"')
	expect(details).toContain('aria-label="Copy FATHOM_API_KEY credential ID"')
	expect(details).toContain('aria-label="Copy Package storage ID"')
	expect(details).toContain('aria-label="Copy Package storage ID (chart-kit)"')
})

test('an approved capability set offers an agent prompt instead of another approval', async () => {
	const data = loaderData()
	const main = beforeDetails(
		await render(
			loaderData({
				package: { ...data.package, isInternetVisible: true },
				fingerprintMatchesApproval: true,
				review: { ...data.review, previousCommit: publishedCommit },
			}),
		),
	)
	expect(main).toContain('Package capabilities')
	expect(main).toContain('Already approved')
	expect(main).toContain('These capabilities are already approved for ')
	expect(main).toContain('@kody/mau-chart')
	expect(main).toContain('Copy prompt for your agent')
	expect(main).not.toContain('data-testid="package-approve-capabilities"')
})

test('a held publish or pending app access still needs approval with a matching fingerprint', async () => {
	const data = loaderData()
	const approved = loaderData({
		fingerprintMatchesApproval: true,
		review: { ...data.review, previousCommit: publishedCommit },
	})
	const held = await render({
		...approved,
		package: { ...data.package, isInternetVisible: true },
		review: { ...approved.review, isHeld: true },
	})
	expect(held).toContain('Re-approve capability set')
	expect(held).not.toContain('Copy prompt for your agent')
	const appAccess = await render({
		...approved,
		appAccessReview: { status: 'pending', reasons: [] },
	})
	expect(appAccess).toContain('data-testid="package-approve-capabilities"')
	expect(appAccess).toContain('Approve app access')
	expect(appAccess).not.toContain('Copy prompt for your agent')
})

test('denied app access can still be approved with a matching fingerprint', async () => {
	const data = loaderData()
	const main = beforeDetails(
		await render(
			loaderData({
				fingerprintMatchesApproval: true,
				review: { ...data.review, previousCommit: publishedCommit },
				appAccessReview: { status: 'denied', reasons: [] },
			}),
		),
	)
	expect(main).toContain('data-testid="package-approve-capabilities"')
	expect(main).toContain('Re-approve capability set')
	expect(main).not.toContain('Already approved')
	expect(main).not.toContain('Copy prompt for your agent')
})

test('held capability review shows added hosts, changed app access, and removals without showing resource IDs', async () => {
	const data = loaderData()
	const previousCommit = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
	const profileId = 'app-id-not-for-visible-copy'
	const html = await render(
		loaderData({
			package: { ...data.package, isInternetVisible: true },
			entries: [
				...data.entries,
				{
					kind: 'profile-grant',
					profileGrant: {
						resourceType: 'credential',
						resourceId: profileId,
						permissions: ['secret:use'],
					},
					hosts: [],
					via: ['demo'],
				},
			],
			review: {
				previousCommit,
				isHeld: true,
				declarationsUnavailable: false,
				changes: [
					{
						group: 'credential',
						change: 'added',
						label: 'Reporting key',
						row: `credential:${credentialId}`,
					},
					{
						group: 'host',
						change: 'added',
						label: 'api.example.test',
						after: 'Reporting key',
					},
					{
						group: 'app access grant',
						change: 'changed',
						label: 'App access',
						before: 'List packages',
						after: 'Read packages',
					},
					{
						group: 'capability',
						change: 'removed',
						label: 'Package storage',
						before: 'Read and write',
					},
				],
			},
		}),
	)
	const main = beforeDetails(html)
	expect(main).toContain('What changed since you last approved')
	expect(main).toContain(
		'The previous version keeps running until you approve.',
	)
	expect(main).toContain('1 decision waits')
	expect(main).toContain('Publish held')
	expect(main).toContain(
		'The app can use this credential while its publisher has access.',
	)
	expect(main).toContain(
		'1 credential added, 1 host added, 1 app access grant changed, 1 capability removed',
	)
	expect(main).toContain('Before: ')
	expect(main).toContain('Now: ')
	expect(main).toContain('>New<')
	expect(main).not.toContain(profileId)
	expect(main).not.toContain(previousCommit)
	expect(html).toContain(profileId)
	expect(html).toContain(previousCommit)
})

test('pending approvals keep their commit in a Details disclosure', async () => {
	const pendingCommit = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
	const html = await render(
		loaderData({
			pendingApprovals: [
				{
					id: 'req-1',
					reason: 'went_public',
					reasonLabel: 'Went internet-visible',
					pendingCommit,
					createdAt: '2026-10-14T00:00:00.000Z',
					changes: [],
					approveAction: 'approve-went-public',
				},
			],
		}),
	)

	expect(html).toContain('2 decisions wait')
	expect(html).toContain('Approve and make internet-visible')
	expect(beforeDetails(html)).not.toContain(pendingCommit)
	const details = html.slice(
		html.indexOf('data-testid="package-approve-capabilities-details"'),
	)
	expect(details).toContain('Commit waiting to go internet-visible')
	expect(details).toContain(pendingCommit)
})

test('capability approval does not claim a dependency-reached credential is dependency-only', async () => {
	const html = await render(
		loaderData({
			entries: [
				{
					kind: 'credential',
					credentialId,
					name: 'SLACK_WEBHOOK_URL',
					credentialKind: 'url',
					hosts: ['hooks.slack.com'],
					placement: null,
					via: ['mau-chart', 'slack-notify'],
				},
			],
		}),
	)

	expect(html).toContain('URL · reachable through its dependency slack-notify')
	expect(html).not.toContain('used by this package')
})

test('a credential-needs-only approval states the change and never claims public visibility', async () => {
	const pendingCommit = 'e650a38aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
	const html = await render(
		loaderData({
			review: {
				previousCommit: publishedCommit,
				isHeld: false,
				declarationsUnavailable: false,
				changes: [
					{
						group: 'credential need',
						change: 'added',
						label: 'NEXTDNS_API_KEY',
						after: 'Needs a credential · Key from nextdns',
					},
				],
			},
			package: {
				...loaderData().package,
				name: '@kentcdodds/nextdns',
				kodyId: 'nextdns',
				hasApp: false,
				isInternetVisible: false,
			},
			pendingApprovals: [
				{
					id: 'req-cred-1',
					reason: 'credential_needs_changed',
					reasonLabel: 'Credential needs changed',
					pendingCommit,
					createdAt: '2026-10-14T00:00:00.000Z',
					changes: [
						'This version adds a credential need: NEXTDNS_API_KEY Key from nextdns',
					],
					credentialChanges: [
						{
							key: 'NEXTDNS_API_KEY',
							change: 'added',
							after: 'Needs a credential · Key from nextdns',
						},
					],
					approveAction: 'approve-credential-needs',
				},
			],
		}),
	)

	expect(html).toContain('Approve credential needs')
	expect(html).toContain('What changed since you last approved')
	expect(html).toContain(
		'A newer version declared a credential since you last approved.',
	)
	expect(html).toContain('1 credential need added')
	expect(html).toContain('>New<')
	expect(html).toContain('Needs a credential · Key from nextdns')
	expect(beforeDetails(html)).not.toContain(
		'This version adds a credential need:',
	)
	expect(html).toContain(
		'The previously published version keeps running until you approve.',
	)
	expect(html).toContain('Credential values are never shown.')
	expect(html).toContain('Approve credential needs and publish')
	expect(html).toContain('The previously published version can use these.')
	expect(html).not.toContain('Approve capability set')
	expect(html).not.toContain('data-testid="package-approve-capabilities"')

	expect(html).not.toContain('Approve internet-visible capabilities')
	expect(html).not.toContain('public internet')
	expect(html).not.toContain('internet-visible')
	expect(html).not.toContain('Secret values')
	expect(html).not.toContain('Approve and make internet-visible')

	expect(html).toContain('1 decision waits')
	expect(html).toContain('Publish paused')
	expect(html).not.toContain('data-testid="package-pending-approval"')
	expect(beforeDetails(html)).not.toContain(pendingCommit)
	const details = html.slice(
		html.indexOf('data-testid="package-approve-capabilities-details"'),
	)
	expect(details).toContain('Paused commit')
	expect(details).toContain(pendingCommit)
	expect(details).toContain(`>${pendingCommit}</span></code>`)
})

test('review shows partial comparisons and keeps provider package targets in Details', async () => {
	const html = await render(
		loaderData({
			review: {
				previousCommit: publishedCommit,
				isHeld: false,
				declarationsUnavailable: true,
				changes: [
					{
						group: 'credential need',
						label: 'reporting',
						change: 'changed',
						before: 'Needs a credential · secret provider package',
						after: 'Needs a credential · secret provider package',
						beforeProviderPackage: '@example/provider-a',
						afterProviderPackage: '@example/provider-b',
					},
				],
			},
			unboundNeeds: [
				{
					needKey: 'other-need',
					description: 'Read a demo document.',
					secretProviderPackage: '@example/other-provider',
					via: ['demo'],
				},
			],
		}),
	)
	const shown = beforeDetails(html)
	expect(shown).toContain('Declared capabilities could not be compared.')
	expect(shown).toContain('See Details for the credential provider package.')
	expect(shown).toContain('>Changed<')
	expect(shown).not.toContain('@example/provider')
	expect(shown).not.toContain('@example/other-provider')
	const details = html.slice(
		html.indexOf('data-testid="package-approve-capabilities-details"'),
	)
	expect(details).toContain('@example/provider-a')
	expect(details).toContain('@example/provider-b')
	expect(details).toContain('@example/other-provider')
})

test('a later paused publish has its own review and removed grant targets remain in Details', async () => {
	const data = loaderData()
	const html = await render(
		loaderData({
			package: { ...data.package, isInternetVisible: true },
			review: {
				previousCommit: 'prior',
				isHeld: true,
				declarationsUnavailable: false,
				separatePausedChanges: true,
				changes: [
					{
						group: 'app access grant',
						label: 'App access',
						change: 'removed',
						before: 'Can execute a dependency',
						grantTarget: {
							resourceType: 'package',
							resourceId: 'removed-grant-target',
							name: 'Old chart',
						},
					},
				],
			},
			pendingApprovals: [
				{
					id: 'later',
					reason: 'credential_needs_changed',
					reasonLabel: 'Credential needs changed',
					pendingCommit: 'later-version',
					createdAt: '2026-10-14T00:00:00.000Z',
					changes: [],
					credentialChanges: [
						{
							key: 'reporting',
							change: 'added',
							from: '@example/reports',
							after: 'Needs a credential',
						},
					],
					approveAction: 'approve-credential-needs',
				},
			],
		}),
	)
	const shown = beforeDetails(html)
	const decision = shown.indexOf('data-testid="package-approve-decision"')
	expect(shown.slice(0, decision)).toContain('App access: Old chart')
	expect(shown.slice(0, decision)).not.toContain('reporting')
	expect(shown.slice(decision)).toContain(
		'These changes are separate from the capability set above.',
	)
	expect(shown.slice(decision)).toContain('Declared by a dependency.')
	expect(shown).not.toContain('@example/reports')
	expect(shown).not.toContain('removed-grant-target')
	expect(html).toContain('@example/reports')
	expect(html).toContain('removed-grant-target')
})

test('a went_public pending approval still mentions internet visibility', async () => {
	const html = await render(
		loaderData({
			pendingApprovals: [
				{
					id: 'req-1',
					reason: 'went_public',
					reasonLabel: 'Went internet-visible',
					pendingCommit: 'cccccccccccccccccccccccccccccccccccccccc',
					createdAt: '2026-10-14T00:00:00.000Z',
					changes: ['Serve this package on the public internet.'],
					approveAction: 'approve-went-public',
				},
			],
		}),
	)

	expect(html).toContain('Approve package changes')
	expect(html).toContain(
		'Approving turns on internet-visible serving for this package.',
	)
	expect(html).toContain(
		'Internet-visible serving stays off until you approve.',
	)
	expect(html).toContain('Approve and make internet-visible')
	expect(html).toContain('The published version will have this access.')
	expect(html).toContain('Approve capability set')
})

test('credential-needs-only copy wins over an already internet-visible package', async () => {
	const html = await render(
		loaderData({
			package: {
				...loaderData().package,
				isInternetVisible: true,
			},
			fingerprintMatchesApproval: true,
			latestApprovedAt: '2026-10-16T04:36:41Z',
			pendingApprovals: [
				{
					id: 'req-cred-1',
					reason: 'credential_needs_changed',
					reasonLabel: 'Credential needs changed',
					pendingCommit: 'dddddddddddddddddddddddddddddddddddddddd',
					createdAt: '2026-10-14T00:00:00.000Z',
					changes: [
						'This version changes the credential need MAIL: was Key from resend, now OAuth from resend',
					],
					approveAction: 'approve-credential-needs',
				},
			],
		}),
	)

	expect(html).toContain('Approve credential needs')
	expect(html).toContain('The previously published version can use these.')
	expect(html).not.toContain('These capabilities are already approved for ')
	expect(html).not.toContain('Copy prompt for your agent')
	expect(html).not.toContain('2026-10-16T04:36:41Z')
	expect(html).not.toContain(
		'It is internet-visible, so requests from anyone can run code that uses it.',
	)
	expect(html).not.toContain('Approve capability set')
	expect(html).not.toContain('Re-approve capability set')
	expect(html).not.toContain('public internet')
})

test('a declared need with no credential bound is listed, so the page never claims the package uses nothing', async () => {
	const html = await render(
		loaderData({
			entries: [],
			unboundNeeds: [
				{
					needKey: 'resend',
					description: 'Send the weekly digest.',
					provider: 'resend',
					via: ['mau-chart'],
				},
			],
			selfPublishBlocker: {
				blocker: 'declares_credentials',
				message:
					"Source source-1 has 1 credential need(s) (resend) in its published closure. Publisher-supplied needs always need the owner's approval.",
				reasons: [
					{
						kind: 'credential_needs',
						sourceId: 'source-1',
						needCount: 1,
						needs: [{ key: 'resend', description: 'Send the weekly digest.' }],
					},
				],
			},
		}),
	)
	const visible = beforeDetails(html)

	expect(visible).not.toContain('This package uses no credentials')
	expect(visible).not.toContain('package-approve-capabilities-empty')
	const row = visible.slice(
		visible.indexOf('data-testid="package-approve-capabilities-unbound-need"'),
	)
	expect(row).toContain('resend')
	expect(row).toContain('resend credential · declared by this package')
	expect(row).toContain('Send the weekly digest.')
	expect(row).toContain('No credential bound yet')
	const reasons = visible.slice(
		visible.indexOf('data-testid="package-self-publish-blocker-reasons"'),
	)
	expect(reasons).toContain(
		'This package declares a credential need: resend (Send the weekly digest).',
	)
	expect(reasons).not.toMatch(/<code[^>]*>credential_needs</)
	// The agent-facing message names the raw source id; the page lists reasons.
	expect(visible).not.toContain('Source source-1 has')
})

test('a dependency-declared need and manifest capability fields are listed by name', async () => {
	const html = beforeDetails(
		await render(
			loaderData({
				entries: [],
				unboundNeeds: [
					{
						needKey: 'github',
						description: '',
						provider: 'github',
						from: '@kody/chart-kit',
						via: ['mau-chart'],
					},
				],
				declaredFields: [{ field: 'jobs', via: ['mau-chart', 'chart-kit'] }],
			}),
		),
	)

	expect(html).not.toContain('This package uses no credentials')
	expect(html).toContain(
		'github credential · declared by its dependency @kody/chart-kit',
	)
	expect(html).toContain('Scheduled jobs')
	expect(html).toContain('Its dependency chart-kit declares kody.jobs.')
})

test('a package that truly declares nothing still says so', async () => {
	const html = beforeDetails(await render(loaderData({ entries: [] })))

	expect(html).toContain('data-testid="package-approve-capabilities-empty"')
	expect(html).toContain(
		'This package uses no credentials or other capabilities.',
	)
	expect(html).not.toContain('package-approve-capabilities-unbound-need')
})

test('each credential says how this package reaches it', async () => {
	const credential = (
		id: string,
		extra: Partial<
			AccountPackageApproveCapabilitiesLoaderData['entries'][number]
		>,
	) => ({
		kind: 'credential' as const,
		credentialId: id,
		name: id,
		credentialKind: 'secret',
		hosts: ['api.example.com'],
		placement: null,
		via: ['mau-chart'],
		...extra,
	})
	const html = await render(
		loaderData({
			entries: [
				credential('need-cred', {
					source: 'need',
					needKey: 'github',
					credentialKind: 'oauth',
				}),
				credential('mount-cred', { source: 'mount' }),
				credential('grant-cred', { source: 'grant' }),
				credential('package-cred', { source: 'package' }),
			],
		}),
	)

	expect(html).toContain('fills its declared github credential')
	expect(html).toContain('Key · declared by this package')
	expect(html).toContain('Key · you granted this package access')
	expect(html).toContain('Key · saved for this package only')
	expect(html).not.toContain('used by this package')
})

test('a credential shared with app visitors says so in plain language', async () => {
	const roomsDb = {
		kind: 'credential' as const,
		credentialId,
		name: 'ROOMS_DB',
		credentialKind: 'secret',
		hosts: ['db.example.com'],
		placement: null,
		via: ['mau-chart'],
	}
	const html = await render(
		loaderData({
			entries: [
				{
					...roomsDb,
					source: 'need',
					needKey: 'database',
					ownerCredentialForVisitors: true,
				},
				{ ...roomsDb, source: 'grant' },
			],
		}),
	)
	const visible = beforeDetails(html)

	expect(visible).toContain(
		'data-testid="package-approve-capabilities-credential-visitors"',
	)
	expect(visible).toContain(
		'The database need sets ownerCredentialForVisitors, which is deprecated: it is a legacy alias for supplier “publisher”. The app already uses the publisher’s credentials for every visitor.',
	)
	expect(visible.match(/credential-visitors"/g)).toHaveLength(1)
	expect(visible).not.toContain(credentialId)
	expect(visible.toLowerCase()).not.toContain('secret')

	const singleEntry = await render(
		loaderData({ entries: [{ ...roomsDb, source: 'grant' }] }),
	)
	const idMentions = (page: string) => page.split(credentialId).length - 1
	expect(idMentions(singleEntry)).toBeGreaterThan(0)
	expect(idMentions(html)).toBe(idMentions(singleEntry))
})

const gradedAudit: PackageSecurityAuditDetailView = {
	verdict: 'fix_first',
	publishedCommit,
	rubricVersion: 'kody-package-audit-2026-11',
	criteria: gradePackageSecurityAuditCriteria(
		packageSecurityAuditCriterionIds.map((id) =>
			id === 'hosts'
				? {
						id,
						grade: 'fail',
						evidence: 'src/index.ts:12',
						fix: 'Allowlist api.usefathom.com.',
					}
				: { id, grade: id === 'prior-diff' ? 'not_applicable' : 'pass' },
		),
	),
	metadata: {
		publishedCommit,
		packageVersion: 'unknown',
		model: 'claude-opus-4',
		harnessName: 'unknown',
		harnessVersion: 'unknown',
		sourceCoverage: 'full_source',
		reviewerActor: 'agent',
		requestSource: 'mcp',
		startedAt: 'unknown',
		recordedAt: '2026-10-14T15:30:00.000Z',
	},
}

test('the audit report shows the verdict, metadata, and every grade, with evidence behind the row', async () => {
	const html = await renderToString(
		jsx(PackageSecurityAuditReport, { audit: gradedAudit, detail: true }),
	)
	const text = html.replace(/<[^>]*>/g, ' ')
	expect(
		html.match(/data-testid="package-security-audit-criterion"/g),
	).toHaveLength(13)
	expect(html).toContain('data-criterion="hosts" data-grade="fail"')
	expect(html).toMatch(/<details><summary[^>]*>.*Network hosts/)
	expect(text).toContain('src/index.ts:12')
	expect(text).toContain('Allowlist api.usefathom.com.')
	expect(text).toContain('claude-opus-4')
	expect(text).toContain('Full source')
	expect(text).toContain('Agent')
	expect(text).toContain(publishedCommit.slice(0, 12))

	const legacy = await renderToString(
		jsx(PackageSecurityAuditReport, {
			audit: { ...gradedAudit, rubricVersion: null, criteria: null },
		}),
	)
	expect(legacy).toContain('This audit predates the graded rubric')
	expect(legacy).not.toContain('data-testid="package-security-audit-criterion"')
})

test('the public audit section shows grades and metadata without the owner prompt or recorder', async () => {
	const html = await renderToString(
		jsx(PublicPackageSecurityAuditSection, { audit: gradedAudit }),
	)
	expect(html).toContain('>Fix first<')
	expect(
		html.match(/data-testid="package-security-audit-criterion"/g),
	).toHaveLength(13)
	expect(html).not.toContain('package-security-audit-prompt')
	expect(html).not.toContain('Reviewer')
	expect(html).not.toContain('Started')
})

test('security audit shows who audited when, with a link to the summary', async () => {
	const html = await render(
		loaderData({
			securityAudit: {
				status: 'audited',
				...gradedAudit,
				summary: 'FATHOM_API_KEY is only sent to api.usefathom.com.',
				auditor: 'Audit Agent',
				recordedBy: '@kody',
				recordedAt: '2026-10-14T15:30:00.000Z',
				reauditPrompt: null,
			},
		}),
	)
	const field = securityAuditField(html)

	expect(field).toContain('data-audit-status="audited"')
	expect(field.replace(/<[^>]*>/g, '')).toContain(
		'Audited 2026-10-14 by Audit Agent',
	)
	expect(field).toMatch(
		/<time dateTime="2026-10-14T15:30:00.000Z">2026-10-14<\/time>/,
	)
	expect(field).toContain('href="#security-audit"')
	expect(field).toContain('>Fix first<')
	expect(field).not.toContain('role="dialog"')
	expect(field).not.toContain('No security audit performed')
	expect(field).not.toContain(publishedCommit)
})

test('a go-public request folds into the capability Approve as one decision', async () => {
	const wentPublic = {
		id: 'req-went-public',
		reason: 'went_public' as const,
		reasonLabel: 'Went public',
		pendingCommit: publishedCommit,
		createdAt: '2026-10-14T00:00:00.000Z',
		changes: ['Serve this package on the public internet.'],
		approveAction: 'approve-went-public' as const,
	}
	const html = await render(
		loaderData({
			pendingApprovals: [wentPublic],
			goPublicRequestId: wentPublic.id,
		}),
	)

	expect(html).not.toContain('data-testid="package-pending-approvals"')
	expect(html).not.toContain('data-testid="package-pending-approval-approve"')
	expect(html).toContain('Approve internet-visible capabilities')
	expect(html).toContain(
		'That records the capability set and turns on internet-visible serving.',
	)
	expect(html).toContain('1 decision waits')
	expect(html).toContain('Not yet internet-visible')

	const alreadyPinned = await render(
		loaderData({
			pendingApprovals: [wentPublic],
			goPublicRequestId: wentPublic.id,
			fingerprintMatchesApproval: true,
		}),
	)
	expect(alreadyPinned).toContain(
		'Check what this package can use, then approve once. That turns on internet-visible serving.',
	)
	expect(alreadyPinned).toContain('Approve and make internet-visible')
	expect(alreadyPinned).not.toContain('Copy prompt for your agent')
	expect(alreadyPinned).not.toContain('That records the capability set')
	const approve = html.slice(
		html.indexOf('data-testid="package-approve-capabilities"'),
		html.indexOf(
			'</button>',
			html.indexOf('data-testid="package-approve-capabilities"'),
		),
	)
	expect(approve).toContain('Approve and make internet-visible')
	expect(approve).not.toContain('Back to settings')
	const back = html.slice(
		html.indexOf('data-testid="package-approve-capabilities-back"'),
		html.indexOf(
			'</a>',
			html.indexOf('data-testid="package-approve-capabilities-back"'),
		),
	)
	expect(back).toContain('Back to settings')
	expect(
		html.match(/data-testid="package-approve-capabilities"/g),
	).toHaveLength(1)
	expect(html.match(/Approve and make internet-visible/g)).toHaveLength(1)

	const separate = await render(loaderData({ pendingApprovals: [wentPublic] }))
	expect(separate).toContain('2 decisions wait')
	expect(separate).toContain('data-testid="package-pending-approval-approve"')
	expect(separate).toContain('Approve capability set')
})
