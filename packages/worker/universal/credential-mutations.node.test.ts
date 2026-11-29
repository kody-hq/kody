import { expect, test } from 'vitest'
import {
	credentialMappingChangesSchema,
	credentialProposalSchema,
	packageCredentialChangesSchema,
} from './credential-mutations.ts'
import { parseCredentialApprovalQuery } from './credential-contracts.ts'

test('typed proposals preserve parsed URL meaning and reject invalid sender identities', () => {
	const parsed = parseCredentialApprovalQuery(
		new URLSearchParams(
			'mine[mail]=resend-prod&enable=webhook:incoming&reason=Digest',
		),
	)
	expect(credentialProposalSchema.parse(parsed)).toEqual(parsed)
	expect(
		credentialProposalSchema.safeParse({
			...parsed,
			sender: { kind: 'member', value: 'not-a-person-id' },
		}).success,
	).toBe(false)
	expect(
		credentialProposalSchema.safeParse({
			...parsed,
			sender: { kind: 'domain', value: '*.example.com' },
		}).success,
	).toBe(false)
})
test('mapping validation distinguishes inheritance from intentionally empty picks and rejects unknown authority fields', () => {
	const change = { target: { type: 'default', layer: 'mine' }, needKey: 'mail' }
	for (const credentials of [null, []]) {
		expect(
			credentialMappingChangesSchema.parse({
				changes: [{ ...change, credentials }],
			}).changes[0]?.credentials,
		).toEqual(credentials)
	}
	expect(
		credentialMappingChangesSchema.safeParse({
			changes: [
				{
					...change,
					credentials: [{ id: 'secret-id', ownerId: 'other-person' }],
				},
			],
		}).success,
	).toBe(false)
	expect(
		credentialMappingChangesSchema.safeParse({ changes: [] }).success,
	).toBe(false)
})

test('typed approval preserves the exact minted endpoint and rejects malformed endpoint refs', () => {
	const parsed = parseCredentialApprovalQuery(
		new URLSearchParams('enable=webhook:incoming:endpoint-staging'),
	)
	expect(credentialProposalSchema.parse(parsed)).toEqual(parsed)
	expect(credentialProposalSchema.parse(parsed).enable).toEqual([
		{ kind: 'webhook', name: 'incoming', endpointId: 'endpoint-staging' },
	])
	for (const ref of [
		{ kind: 'webhook', name: 'incoming', endpointId: '' },
		{ kind: 'cron', name: 'daily', endpointId: 'endpoint-staging' },
		{
			kind: 'webhook',
			name: 'incoming',
			endpointId: 'endpoint-staging',
			ownerId: 'other',
		},
	]) {
		expect(
			credentialProposalSchema.safeParse({ ...parsed, enable: [ref] }).success,
		).toBe(false)
	}
})

test('mapping inputs retain the selected webhook endpoint without accepting caller authority', () => {
	const trigger = {
		kind: 'webhook',
		name: 'incoming',
		endpointId: 'endpoint-staging',
	}
	const changes = [
		{
			target: { type: 'trigger', trigger },
			needKey: 'github',
			credentials: [],
		},
	]
	expect(credentialMappingChangesSchema.parse({ changes })).toEqual({ changes })
	expect(
		credentialMappingChangesSchema.safeParse({
			changes: [
				{
					...changes[0],
					target: {
						type: 'trigger',
						trigger: { ...trigger, ownerId: 'other' },
					},
				},
			],
		}).success,
	).toBe(false)
})

test('narrowing a live email rule accepts only one exact address or hostname', () => {
	const narrow = (kind: 'address' | 'domain', value: string) =>
		packageCredentialChangesSchema.safeParse({
			enablements: [
				{
					trigger: { kind: 'subscription', name: 'email.message.received' },
					state: 'on',
					enablementId: 'rule-a',
					narrowTo: { kind, value },
				},
			],
		})
	const narrowed = (kind: 'address' | 'domain', value: string) =>
		narrow(kind, value).data?.enablements?.[0]?.narrowTo?.value
	expect(narrowed('address', ' Ada@Shop.Example ')).toBe('ada@shop.example')
	expect(narrowed('domain', '@Shop.Example')).toBe('shop.example')
	for (const [kind, value] of [
		['domain', 'https://shop.example/orders'],
		['domain', 'shop.example/orders'],
		['domain', 'shop.example:443'],
		['address', 'ada@shop.example, bob@shop.example'],
		['address', 'Ada <ada@shop.example>'],
		['address', 'shop.example'],
	] as const) {
		expect(narrow(kind, value).success, value).toBe(false)
	}
})
