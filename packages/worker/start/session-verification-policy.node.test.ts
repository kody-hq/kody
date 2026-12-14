import { expect, test } from 'vitest'
import {
	requiresSessionVerification,
	type SessionVerificationPolicy,
} from './session-verification-policy.ts'
const match = (policy?: SessionVerificationPolicy) => ({
	staticData: { sessionVerification: policy },
})
test.each([
	[[], true],
	[[match()], true],
	[[match('public'), match()], true],
	[[{ ...match('public'), globalNotFound: true }], true],
	[[match('public'), match('required')], true],
	[[match(), match('public')], false],
	[[match('required'), match('page-data')], false],
	[[match('page-data'), match()], true],
] as const)('checks session verification for %j', (route, expected) => {
	expect(requiresSessionVerification(route)).toBe(expected)
})
