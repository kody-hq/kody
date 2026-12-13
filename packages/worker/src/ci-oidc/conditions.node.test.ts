import { expect, test } from 'vitest'
import { checkTrustConditions, firstUnmatchedCondition } from './conditions.ts'
import { oidcIssuerPresets } from './issuers.ts'

const github = oidcIssuerPresets['github-actions']

test('a rule needs an exact identity condition beyond the issuer', () => {
	expect(
		checkTrustConditions(
			[{ claim: 'ref', op: 'equals', value: 'refs/heads/main' }],
			github,
		),
	).toMatchObject({ message: expect.stringContaining('identity claim') })
	expect(
		checkTrustConditions(
			[{ claim: 'repository_id', op: 'glob', value: '*' }],
			github,
		),
	).toMatchObject({ message: expect.stringContaining('identity claim') })
	expect(
		checkTrustConditions(
			[{ claim: 'repository_id', op: 'equals', value: '1001' }],
			github,
		),
	).toBeNull()
	expect(
		checkTrustConditions(
			[{ claim: 'repository_owner_id', op: 'one_of', values: ['1', '2'] }],
			github,
		),
	).toBeNull()
})

test('a rule cannot condition on claims the exchange checks itself', () => {
	for (const claim of ['iss', 'aud', 'exp', 'iat', 'nbf', 'jti']) {
		expect(
			checkTrustConditions(
				[
					{ claim: 'repository_id', op: 'equals', value: '1001' },
					{ claim, op: 'equals', value: 'x' },
				],
				github,
			),
		).toMatchObject({ message: expect.stringContaining(claim) })
	}
})

test('conditions match claims as strings, all of them, with * globs', () => {
	const claims = {
		repository_id: 1001,
		ref: 'refs/heads/main',
		environment: 'production',
		job_workflow_ref:
			'example/app/.github/workflows/release.yml@refs/heads/main',
	}
	expect(
		firstUnmatchedCondition(
			[
				{ claim: 'repository_id', op: 'equals', value: '1001' },
				{
					claim: 'environment',
					op: 'one_of',
					values: ['staging', 'production'],
				},
				{
					claim: 'job_workflow_ref',
					op: 'glob',
					value: 'example/app/.github/workflows/*@refs/heads/main',
				},
			],
			claims,
		),
	).toBeNull()
	expect(
		firstUnmatchedCondition(
			[
				{ claim: 'repository_id', op: 'equals', value: '1001' },
				{ claim: 'ref', op: 'equals', value: 'refs/heads/release' },
			],
			claims,
		),
	).toMatchObject({ claim: 'ref' })
	expect(
		firstUnmatchedCondition(
			[{ claim: 'environment', op: 'equals', value: 'production' }],
			{},
		),
	).toMatchObject({ claim: 'environment' })
	expect(
		firstUnmatchedCondition(
			[{ claim: 'ref', op: 'glob', value: 'refs/heads/*' }],
			{ ref: 'refs/tags/v1' },
		),
	).toMatchObject({ claim: 'ref' })
})

test('GitHub pull request runs are refused, other events are not', () => {
	expect(github.refuse?.({ event_name: 'pull_request' })).toMatch(/fork/)
	expect(github.refuse?.({ event_name: 'pull_request_target' })).toMatch(/fork/)
	expect(github.refuse?.({ event_name: 'push' })).toBeNull()
	expect(github.refuse?.({ event_name: 'workflow_dispatch' })).toBeNull()
})
