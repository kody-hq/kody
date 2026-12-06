import { expect, test } from 'vitest'
import { classifyCredentialCutoverDependency } from './unified-permission-credential-policy.ts'

const dependency = {
	orgId: 'acme',
	automationId: 'daily-job',
	actorUserId: 'admin',
	role: 'admin',
	credentialId: 'api-key',
	ownership: 'organization',
	cadenceMs: 1_000,
} as const
const evidence = {
	orgId: dependency.orgId,
	automationId: dependency.automationId,
	actorUserId: dependency.actorUserId,
	credentialId: dependency.credentialId,
	action: 'credential.resolve',
	result: 'success',
	occurredAtMs: 1_500,
}
const input = {
	dependency,
	evidence: [evidence],
	inventoryVerified: true,
	window: { startMs: 1_000, endMs: 4_000 },
}

test('only successful use attributable to the same automation is observed', () => {
	expect(classifyCredentialCutoverDependency(input)).toBe('observed')
	for (const event of [
		{ ...evidence, result: 'denied' },
		{ ...evidence, automationId: null },
		{ ...evidence, automationId: 'other-job' },
		{ ...evidence, actorUserId: 'other-admin' },
		{ ...evidence, credentialId: 'other-key' },
		{ ...evidence, orgId: 'other-org' },
		{ ...evidence, occurredAtMs: 999 },
	]) {
		expect(
			classifyCredentialCutoverDependency({ ...input, evidence: [event] }),
		).toBe('configured_unobserved')
	}
	expect(classifyCredentialCutoverDependency({ ...input, evidence: [] })).toBe(
		'configured_unobserved',
	)
})

test('a longer cadence remains at risk even when an isolated use was recorded', () => {
	expect(
		classifyCredentialCutoverDependency({
			...input,
			dependency: { ...dependency, cadenceMs: 10_000 },
		}),
	).toBe('configured_unobserved')
})

test('unverified inventory and member credentials cannot be overridden by an evidence policy', () => {
	expect(
		classifyCredentialCutoverDependency(
			{ ...input, inventoryVerified: false },
			() => true,
		),
	).toBe('inventory_unverified')
	expect(
		classifyCredentialCutoverDependency(
			{
				...input,
				dependency: { ...dependency, ownership: 'member' },
			},
			() => true,
		),
	).toBe('member_dependency')
})
