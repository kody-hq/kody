import { expect, test } from 'vitest'
import {
	buildOrgBillingMetadata,
	resolveOrgIdFromStripeMetadata,
} from './org-stripe-metadata.ts'

test('buildOrgBillingMetadata writes only kody_org_id', () => {
	expect(buildOrgBillingMetadata('org-acme')).toEqual({
		kody_org_id: 'org-acme',
	})
})

test('reads only a nonblank kody_org_id from Stripe metadata', () => {
	expect(resolveOrgIdFromStripeMetadata({ kody_org_id: ' org-acme ' })).toBe(
		'org-acme',
	)
	const invalid: Array<Record<string, string> | null | undefined> = [
		{ kody_stable_user_id: 'stable-1' },
		null,
		undefined,
		{},
		{ kody_org_id: '  ' },
	]
	for (const metadata of invalid) {
		expect(resolveOrgIdFromStripeMetadata(metadata)).toBeNull()
	}
})
