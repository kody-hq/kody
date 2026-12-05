import { expect, test } from 'vitest'
import { fleetHealthMatches } from './deploy-worker-fleet.ts'

test('health proves the exact version, not just a matching commit', () => {
	const health = {
		ok: true,
		commitSha: 'same-commit',
		versionId: 'new-version',
	}
	expect(
		fleetHealthMatches('kody-production', health, 'new-version', 'same-commit'),
	).toBe(true)
	expect(
		fleetHealthMatches('kody-production', health, 'old-version', 'same-commit'),
	).toBe(false)
	expect(
		fleetHealthMatches('kody-runtime', health, 'new-version', 'same-commit'),
	).toBe(false)
	expect(
		fleetHealthMatches(
			'kody-runtime',
			{ ...health, status: 'ok' },
			'new-version',
			'same-commit',
		),
	).toBe(true)
})
