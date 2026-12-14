import {
	ownerIdFromStored,
	personIdFromStored,
	brandPersonKeyedOwner,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { entitlementEmailForOwner, ownerIdFromCaller } from './owner-id.ts'

test('entitlement email pairs only with the caller personal org', () => {
	const userId = personIdFromStored('11111111-1111-4111-8111-111111111111')
	const personalOrg = ownerIdFromStored('33333333-3333-4333-8333-333333333333')
	const caller = {
		user: { userId, email: 'alice@example.com', personalOrgId: personalOrg },
	}
	expect(entitlementEmailForOwner(caller, personalOrg)).toBe(
		'alice@example.com',
	)
	const teamOrg = ownerIdFromStored('22222222-2222-4222-8222-222222222222')
	expect(entitlementEmailForOwner(caller, teamOrg)).toBeNull()
	expect(entitlementEmailForOwner({ user: null }, teamOrg)).toBeNull()
})

test('a converted org keyed by its founder person id never gets the founder email', () => {
	// Conversion keeps the founder's person id as the org id. A caller context
	// without a stamped personal org (package app visitors and runs-as
	// contexts) must not pair that org with the founder's email, or the plan
	// lookup lands on the founder's new personal org.
	const founder = personIdFromStored('a'.repeat(64))
	const convertedOrg = brandPersonKeyedOwner(founder)
	expect(
		entitlementEmailForOwner(
			{ user: { userId: founder, email: 'founder@example.com' } },
			convertedOrg,
		),
	).toBeNull()
	expect(
		entitlementEmailForOwner(
			{
				user: {
					userId: founder,
					email: 'founder@example.com',
					personalOrgId: ownerIdFromStored('b'.repeat(64)),
				},
			},
			convertedOrg,
		),
	).toBeNull()
})

test('usage metering keys off the request org, including team orgs', () => {
	const teamOrg = ownerIdFromStored('22222222-2222-4222-8222-222222222222')
	expect(
		ownerIdFromCaller({
			request: { org: { id: teamOrg } },
		}),
	).toBe(teamOrg)
})

test('ownerIdFromCaller uses request.org.id and entitlement email prefers stamped personalOrgId', () => {
	const userId = personIdFromStored('a'.repeat(64))
	const distinctOrg = ownerIdFromStored('b'.repeat(64))
	const caller = {
		request: { org: { id: distinctOrg } },
		user: {
			userId,
			email: 'ada@example.com',
			personalOrgId: distinctOrg,
		},
	}
	expect(ownerIdFromCaller(caller)).toBe(distinctOrg)
	expect(entitlementEmailForOwner(caller, distinctOrg)).toBe('ada@example.com')
	expect(
		entitlementEmailForOwner(caller, brandPersonKeyedOwner(userId)),
	).toBeNull()
})
