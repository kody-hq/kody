import { expect, test } from 'vitest'
import type { UsableCredential } from './credential-candidates.ts'
import { findNeedNearMisses } from './need-near-misses.ts'

const credential = (
	overrides: Partial<UsableCredential> & Pick<UsableCredential, 'name'>,
): UsableCredential => ({
	id: `id-${overrides.name}`,
	kind: 'secret',
	provider: null,
	hosts: [],
	scope: 'org',
	packageId: null,
	expired: false,
	...overrides,
})

test('only same-named credentials that do not match are near misses, each with its reason', () => {
	const need = { key: 'deploy', kind: 'secret' as const, provider: 'fly' }
	const misses = findNeedNearMisses(need, [
		credential({ name: 'deploy', provider: 'fly' }),
		credential({ name: 'deploy-old' }),
		credential({
			name: 'deploy',
			kind: 'mcp',
			provider: 'fly',
			scope: 'personal',
		}),
		credential({ name: 'deploy', provider: 'render' }),
		credential({ name: 'deploy' }),
	])
	expect(
		misses.map(({ credential: { provider, kind }, reason }) => ({
			provider,
			kind,
			reason,
		})),
	).toEqual([
		{ provider: 'fly', kind: 'mcp', reason: 'kind_mismatch' },
		{ provider: 'render', kind: 'secret', reason: 'provider_mismatch' },
		{ provider: null, kind: 'secret', reason: 'no_provider' },
	])
	expect(misses[0]?.hint).toBe(
		'Credential "deploy" (id id-deploy) is named like this need but is a mcp credential, and this need takes a secret credential. Store a secret credential for provider "fly" to fill it.',
	)
})

test('a need with no kind accepts any fetch-capable credential and names the rest', () => {
	const misses = findNeedNearMisses({ key: 'hook', provider: 'hook' }, [
		credential({ name: 'hook', kind: 'oauth', provider: 'hook' }),
		credential({ name: 'hook', kind: 'url', provider: 'hook' }),
	])
	expect(misses.map((miss) => miss.reason)).toEqual(['kind_mismatch'])
	expect(misses[0]?.hint).toContain(
		'this need takes a fetch-capable credential (secret, oauth, or login)',
	)
})

test('fixes name only what can work: a settable provider, the mapping layer the need takes, and expiry', () => {
	const [personal] = findNeedNearMisses({ key: 'deploy', provider: 'fly' }, [
		credential({ name: 'deploy', scope: 'personal', expired: true }),
	])
	expect(personal?.hint).toBe(
		'Credential "deploy" (id id-deploy) is named like this need but has no provider, and only a Key stored for this package (package scope) matches a need by name. To fill it, set its provider with credentialUpdate { credential_id: "id-deploy", provider: "fly" } from your personal account, or map it to this need with credentialMappingPropose (mine: { "deploy": { id: "id-deploy" } }). It has also expired; store a fresh value or expiry with secretSet before it can fill this need.',
	)

	const [publisher] = findNeedNearMisses(
		{ key: 'mail_token', provider: 'mail_token', supplier: 'publisher' },
		[credential({ name: 'mail_token', provider: 'resend' })],
	)
	const [orgDefault] = findNeedNearMisses(
		{ key: 'deploy', provider: 'fly', supplier: 'publisher' },
		[credential({ name: 'deploy' })],
	)
	expect(orgDefault?.hint).toContain(
		'credentialMappingPropose (defaults: { "deploy": { id: "id-deploy" } })',
	)
	expect(publisher?.reason).toBe('provider_mismatch')
	expect(publisher?.hint).toBe(
		`Credential "mail_token" (id id-mail_token) is named like this need but its provider is "resend", and this need takes provider "mail_token". No credential provider can be "mail_token": set a provider slug (lowercase letters, numbers, and hyphens) on this need in the package's kody.credentials, then the same provider on this credential.`,
	)
	const [inherited] = findNeedNearMisses(
		{ key: 'mail_token', provider: 'mail_token', from: '@acme/mailer' },
		[credential({ name: 'mail_token', provider: 'resend' })],
	)
	expect(inherited?.hint).toContain(
		`on this need in @acme/mailer's kody.credentials, the dependency that declares it, then the same provider`,
	)
})
