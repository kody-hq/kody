import { createElement } from 'react'
import { expect, test } from 'vitest'
import type { AccountSecretProvidersLoaderData } from '#universal/loader-data.ts'
import { renderStartPage } from '../test-support/render-start-page.ts'
import { AccountSecretProvidersPage } from './account-secret-providers.tsx'

const approval = {
	provider: 'secondary-vault',
	canonicalRef: 'i/item-1/token',
	packageId: 'pkg-1',
	kodyId: 'example-package',
	alreadyGranted: false,
}
const payload: AccountSecretProvidersLoaderData = {
	ok: true,
	email: 'owner@example.com',
	bindings: ['primary-vault', approval.provider].map((provider, index) => ({
		id: `binding-${index + 1}`,
		provider,
		packageId: 'pkg-2',
		kodyId: 'vault-access',
		doorSecretName: 'VAULT_TOKEN',
		config: {},
		updatedAt: '2026-10-11T00:00:00.000Z',
	})),
	grants: [],
	packages: [],
	doorSecrets: [],
	approval,
}

test.each([
	['binding-2', 'binding-2'],
	['unknown', 'binding-1'],
])(
	'selects the available binding for %s without changing package approval',
	async (binding, selected) => {
		const currentHref = `/@example/-/secret-providers?provider=${approval.provider}&ref=${approval.canonicalRef}&package_id=${approval.packageId}&binding=${binding}#create-vault-key`
		const html = await renderStartPage(
			createElement(AccountSecretProvidersPage, { payload, currentHref }),
			currentHref,
		)
		expect(html).toContain('id="create-vault-key"')
		const select = html.match(
			/<select[^>]*name="binding"[^>]*>.*?<\/select>/,
		)?.[0]
		expect(select).toContain(`<option value="${selected}" selected=""`)
		expect(html).toContain('Allow package access')
		expect(html).toContain(`Provider <strong>${approval.provider}</strong>`)
		expect(html).toContain(`<code>${approval.canonicalRef}</code>`)
	},
)
