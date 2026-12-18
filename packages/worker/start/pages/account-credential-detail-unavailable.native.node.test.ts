import { expect, test } from 'vitest'
import type { CredentialListItem } from '#universal/credential-contracts.ts'
import type {
	AccountCredentialDetail,
	CredentialDirectGrant,
} from '#universal/credentials-list.ts'
import { renderStartPage } from '../test-support/render-start-page.ts'
import { renderCredentialDetail } from './account-credential-detail.tsx'
import { renderVaultCredentialDetail } from './account-credential-vault-detail.tsx'

const credential: CredentialListItem = {
	id: 'cred-1',
	name: 'annToken',
	kind: 'secret',
	scope: 'personal',
	provider: null,
	description: '',
	hosts: [],
	inject: null,
	placement: null,
	placementOrigin: null,
	packageId: null,
	lockedToPackageIds: [],
	expiresAt: null,
	createdAt: '2026-10-11T00:00:00.000Z',
	updatedAt: '2026-10-11T00:00:00.000Z',
	status: 'ok',
	statusMessage: null,
	mcp: null,
}

function detail(
	overrides: Partial<AccountCredentialDetail> = {},
): AccountCredentialDetail {
	return {
		id: credential.id,
		placeholder: null,
		grants: [],
		grantsUnavailable: false,
		usage: [],
		usageTruncated: false,
		usageUnreadable: 0,
		hostSettings: null,
		fillPlacementObservation: null,
		...overrides,
	}
}

function render(input: {
	detail: AccountCredentialDetail
	credential?: CredentialListItem
	directGrants?: Array<CredentialDirectGrant> | null
	localReadsUnavailableFor?: string | null
	rawSigningUnavailableFor?: string | null
}) {
	return renderStartPage(
		renderCredentialDetail({
			credential: input.credential ?? credential,
			detail: input.detail,
			directGrants: input.directGrants,
			manageHref: '/@ann/-/secrets',
			editOrgSlug: 'ann',
			listHref: '/@ann/-/credentials',
			teamOrg: false,
			packagesById: new Map(),
			orgSlug: 'ann',
			localReads: null,
			localReadsUnavailableFor: input.localReadsUnavailableFor ?? null,
			rawSigning: null,
			rawSigningUnavailableFor: input.rawSigningUnavailableFor ?? null,
		}),
	)
}

test('who has access groups direct grants and displays preset and custom levels', async () => {
	const html = await render({
		detail: detail(),
		directGrants: [
			{
				id: '1',
				subjectType: 'user',
				subjectLabel: 'Avery',
				preset: 'use',
				permissions: ['secret:use'],
			},
			{
				id: '2',
				subjectType: 'team',
				subjectLabel: 'Engineering',
				preset: 'contribute',
				permissions: ['secret:use', 'secret:write'],
			},
			{
				id: '3',
				subjectType: 'profile',
				subjectLabel: 'CI agent',
				preset: null,
				permissions: ['secret:use'],
			},
			{
				id: '4',
				subjectType: 'org',
				subjectLabel: 'Everyone in Acme',
				preset: 'manage',
				permissions: ['secret:manage_access'],
			},
		],
	})
	expect(html).toContain('Who has access')
	expect(html).toContain('4 direct grants')
	expect(html).toContain(
		'Org Owners and Admins have access through their roles.',
	)
	expect(html).toMatch(/Individuals.*Avery.*>Use</)
	expect(html).toMatch(/Teams.*Engineering.*>Contribute</)
	expect(html).toMatch(/Agent profiles.*CI agent.*Custom: secret:use/)
	expect(html).toMatch(/Everyone in Acme.*>Manage</)
	const markup = html.replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, '')
	expect(markup).toMatch(/<section[^>]*><div[^>]*><h3[^>]*>Individuals<\/h3>/)
	expect(markup).toMatch(/<section[^>]*><div[^>]*><h3[^>]*>Teams<\/h3>/)
	expect(markup).toMatch(
		/<section[^>]*><div[^>]*><h3[^>]*>Agent profiles<\/h3>/,
	)
	expect(html).toMatch(/<dt>Everyone in Acme<\/dt>/)
})

test('who has access distinguishes no direct grants from a hidden section', async () => {
	const empty = await render({ detail: detail(), directGrants: [] })
	expect(empty).toContain('Who has access')
	expect(empty).toContain('No direct grants.')
	const hidden = await render({ detail: detail(), directGrants: null })
	expect(hidden).not.toContain('Who has access')
})

test('a key without a separate site editor points to the full Edit form', async () => {
	const html = await render({ detail: detail() })
	expect(html).toContain('data-testid="credential-edit"')
	expect(html).toContain('To add a site, select Edit')
	expect(html).toContain('Allowed sites and advanced settings')
	expect(html).not.toContain('data-testid="credential-hosts-edit"')
})

test.each(['url', 'login', 'signing'] as const)(
	'%s requires replacement to change sites',
	async (kind) => {
		const html = await render({
			credential: { ...credential, kind },
			detail: detail(),
		})
		expect(html).toContain('use Add credential and replace')
		expect(html).not.toContain('To add a site, select Edit')
		expect(html).not.toContain('data-testid="credential-hosts-edit"')
	},
)

test('an empty editable key points to the site editor', async () => {
	const html = await render({
		detail: detail({ hostSettings: { hosts: [], fixedHosts: [] } }),
	})
	expect(html).toContain('No sites added yet.')
	expect(html).not.toContain('To add a site, select Edit')
	expect(html).toContain('data-testid="credential-hosts-edit"')
})

test.each(['oauth', 'mcp'] as const)(
	'%s does not point to the secret editor',
	async (kind) => {
		const html = await render({
			credential: { ...credential, kind },
			detail: detail(),
		})
		expect(html).not.toContain('To add a site, select Edit')
		expect(html).not.toContain('data-testid="credential-edit"')
	},
)

test('shared with says unavailable instead of "not granted" when grants failed', async () => {
	const failed = await render({ detail: detail({ grantsUnavailable: true }) })
	expect(failed).toContain('data-testid="shared-with-unavailable"')
	expect(failed).not.toContain(
		'You haven’t shared this credential with any teams.',
	)

	const empty = await render({ detail: detail() })
	expect(empty).toContain('You haven’t shared this credential with any teams.')
	expect(empty).not.toContain('shared-with-unavailable')
})

test('rename stays hidden when the pane could not tell whether a connection is pinned', async () => {
	const oauth = { ...credential, kind: 'oauth' as const }
	const degraded = await render({
		credential: oauth,
		detail: detail({ grantsUnavailable: true, renameUnavailable: true }),
	})
	expect(degraded).not.toContain('<summary>Rename</summary>')

	const loaded = await render({ credential: oauth, detail: detail() })
	expect(loaded).toContain('<summary>Rename</summary>')
})

test('local reads show unavailable only for the credential whose load failed', async () => {
	const failed = await render({
		detail: detail(),
		localReadsUnavailableFor: credential.id,
	})
	expect(failed).toContain('data-testid="local-reads-unavailable"')

	const unsupported = await render({ detail: detail() })
	expect(unsupported).not.toContain('Local reads')

	const stale = await render({
		detail: detail(),
		localReadsUnavailableFor: 'another-credential',
	})
	expect(stale).not.toContain('local-reads-unavailable')
})

test('raw signing shows unavailable when its load failed', async () => {
	const signing = { ...credential, kind: 'signing' as const }
	const failed = await render({
		credential: signing,
		detail: detail(),
		rawSigningUnavailableFor: signing.id,
	})
	expect(failed).toContain('data-testid="raw-signing-unavailable"')

	const unsupported = await render({ credential: signing, detail: detail() })
	expect(unsupported).not.toContain('Raw signing')
})

test('vault detail shows local reads unavailable when its load failed', async () => {
	const html = await renderStartPage(
		renderVaultCredentialDetail({
			binding: {
				id: 'vault-1',
				providerId: 'onepassword',
				provider: '1Password',
				packageId: 'pkg-1',
				doorSecretName: 'OP_TOKEN',
				placement: null,
				updatedAt: '2026-10-11T00:00:00.000Z',
			},
			packageName: 'vault-door',
			orgSlug: 'ann',
			localReads: null,
			localReadsUnavailableFor: 'vault-1',
		}),
	)
	expect(html).toContain('data-testid="local-reads-unavailable"')
})

test('vault detail recommends an individual Key before widening vault fill placement', async () => {
	const html = await renderStartPage(
		renderVaultCredentialDetail({
			binding: {
				id: 'vault-1',
				providerId: 'external-vault',
				provider: null,
				packageId: 'pkg-1',
				doorSecretName: 'VAULT_TOKEN',
				placement: null,
				updatedAt: '2026-10-11T00:00:00.000Z',
			},
			packageName: 'vault-access',
			orgSlug: 'example',
		}),
	)
	expect(html).toContain('id="fill-placement"')
	expect(html).toMatch(
		/<a[^>]*href="\/@example\/-\/secret-providers\?binding=vault-1#create-vault-key"[^>]*>Create a vault-backed Key<\/a>/,
	)
	expect(html.replaceAll('<!-- -->', '')).toContain(
		'Provider connection: The unlock token <strong>VAULT_TOKEN</strong> in vault-access unlocks access to the external vault.',
	)
	expect(html).toContain(
		'<strong>Vault-wide defaults:</strong> Widening fill placement here widens permissions for every value fetched directly from this vault.',
	)
	expect(html).toContain(
		'<strong>Individual vault-backed Keys:</strong> If only one item needs a different placement, such as request body fill, create a Key instead. A Key pins one vault item field to approved hosts and has its own fill placement. Each package also needs a grant for that item field.',
	)
})

test('the credential page shows the local reads state and links to it', async () => {
	const html = await renderStartPage(
		renderCredentialDetail({
			credential,
			detail: detail(),
			manageHref: '/@ann/-/secrets',
			teamOrg: false,
			packagesById: new Map(),
			editOrgSlug: 'ann',
			listHref: '/@ann/-/credentials',
			orgSlug: 'ann',
			localReads: {
				credentialId: credential.id,
				enabled: true,
				canChange: true,
				manageHref: null,
				lastReadAt: null,
				reads: [],
			},
		}),
	)
	expect(html).toMatch(
		/<a[^>]*href="#local-reads"[^>]*data-testid="local-reads-entry"[^>]*>On<\/a>/,
	)
	expect(html).toContain('data-testid="local-reads-toggle"')
})

test('a package secret says why it cannot be read locally and links the fix', async () => {
	const html = await render({
		credential: { ...credential, scope: 'org', packageId: 'pkg-1' },
		detail: detail(),
	})
	expect(html).toMatch(/data-testid="local-reads-entry"[^>]*>Not available</)
	expect(html).toContain('is a package secret')
	expect(html).toContain(
		'href="/@ann/-/credentials/new?kind=secret&amp;name=annToken&amp;allowedPackages=pkg-1"',
	)
	expect(html).toContain('Save as an account secret')
	expect(html).not.toContain('local-reads-toggle')
})

test('a secret URL says only Keys can be read locally', async () => {
	const html = await render({
		credential: { ...credential, kind: 'url' },
		detail: detail(),
	})
	expect(html).toContain('annToken is a secret URL, and only Keys can be read')
})

test('access starts closed and possible mappings share one disclosure', async () => {
	const html = await render({
		detail: detail({
			usage: ['stripe', 'alerts'].map((kodyId) => ({
				kodyId,
				packageId: kodyId,
				needKey: 'token',
				fit: 'possible',
			})),
		}),
	})
	expect(html).toContain('Edit access')
	expect(html).not.toContain('Only selected packages')
	expect(html).toContain('Other mapping options (2)')
	expect(html).toContain('stripe · token')
	expect(html).toContain('alerts · token')
})
