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
